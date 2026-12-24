//! 网络打印机：按 IP + 子网掩码扫描局域网 → 识别型号 → 添加到系统；缺少驱动时从驱动天空（drvsky.com）下载
//! 识别：TCP 端口 9100、631（IPP）、515（LPD）；IPP Get-Printer-Attributes 读取型号，SNMP（public）作为补充
//! 添加：支持免驱时用 IPP Everywhere / Microsoft IPP 类驱动，否则用已安装的驱动；下载的驱动由用户确认后运行，运行前检查数字签名
use crate::hardware::{clean, n, t};
use crate::util::*;
use crate::winps::{self, ps, ps_elevated, psq};
use regex::Regex;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream, UdpSocket};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering::SeqCst};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

macro_rules! rx { ($s:expr) => {{ static R: LazyLock<Regex> = LazyLock::new(|| Regex::new($s).unwrap()); &*R }}; }
const WIN: bool = cfg!(windows);
const MAC: bool = cfg!(target_os = "macos");
const MAX_HOSTS: u32 = 4094; // 最大 /20，避免一次扫描几万个地址
const PORTS: [u16; 3] = [9100, 631, 515];

/// CUPS 命令的位置（macOS 固定在 /usr/bin、/usr/sbin；Linux 发行版各不相同）
fn cups(name: &str) -> Option<String> { ["/usr/sbin", "/usr/bin", "/sbin", "/bin", "/usr/local/sbin", "/usr/local/bin"].iter().map(|d| format!("{d}/{name}")).find(|p| Path::new(p).exists()) }
fn or(a: String, b: impl FnOnce() -> String) -> String { if a.is_empty() { b() } else { a } }
fn yes(v: &Value) -> bool { v == &json!(true) }

// ---------------- 网段 ----------------
fn ip(x: &str) -> Option<u32> {
    let p: Vec<&str> = x.split('.').collect();
    if p.len() != 4 { return None; }
    p.iter().try_fold(0u32, |a, b| if b.is_empty() || b.len() > 3 || !b.bytes().all(|c| c.is_ascii_digit()) { None } else { b.parse::<u32>().ok().filter(|v| *v <= 255).map(|v| a << 8 | v) })
}
fn show(x: u32) -> String { Ipv4Addr::from(x).to_string() }
/// 子网掩码支持 255.255.255.0、/24、24 三种写法
fn mask_bits(m: &str) -> Option<u32> {
    let m = m.trim();
    let m = m.strip_prefix('/').unwrap_or(m);
    if !m.is_empty() && m.len() <= 2 && m.bytes().all(|b| b.is_ascii_digit()) { if let Some(v) = m.parse().ok().filter(|v| *v <= 32) { return Some(v); } }
    let v = ip(m)?;
    if v.leading_ones() + v.trailing_zeros() >= 32 { Some(v.leading_ones()) } else { None } // 必须是连续的 1
}
struct Range { prefix: u32, network: u32, broadcast: u32, first: u32, last: u32, hosts: u32 }
fn range(a: &str, m: &str) -> Result<Range, &'static str> {
    let a = ip(a.trim()).ok_or("IP 地址格式不正确")?;
    let prefix = mask_bits(m).ok_or("子网掩码格式不正确，例如 255.255.255.0 或 /24")?;
    let mask = if prefix == 0 { 0 } else { u32::MAX << (32 - prefix) };
    let (network, broadcast) = (a & mask, a | !mask);
    let (first, last) = if prefix >= 31 { (network, broadcast) } else { (network + 1, broadcast - 1) };
    Ok(Range { prefix, network, broadcast, first, last, hosts: last - first + 1 })
}
impl Range {
    fn json(&self) -> Value {
        json!({ "prefix": self.prefix, "network": show(self.network), "broadcast": show(self.broadcast), "first": show(self.first), "last": show(self.last), "hosts": self.hosts, "tooLarge": self.hosts > MAX_HOSTS,
            "mask": show(if self.prefix == 0 { 0 } else { u32::MAX << (32 - self.prefix) }) })
    }
}
pub fn parse_range(a: &str, m: &str) -> Value { range(a, m).map(|r| r.json()).unwrap_or_else(|e| json!({ "error": e })) }

/// 本机的内网网卡（IPv4，非回环）
pub fn interfaces() -> Vec<Value> {
    use network_interface::{Addr, NetworkInterface, NetworkInterfaceConfig};
    let mut out = vec![];
    let mut list = NetworkInterface::show().unwrap_or_default();
    if cfg!(unix) { list.sort_by_key(|i| i.index); } // 库返回的顺序不固定，默认选中第一个网卡，所以按系统编号排
    for i in list {
        // Linux：跳过没有连接的网卡（如没有容器在运行的 docker0）
        if cfg!(target_os = "linux") && std::fs::read_to_string(format!("/sys/class/net/{}/operstate", i.name)).is_ok_and(|x| x.trim() == "down") { continue; }
        for a in &i.addr {
            let Addr::V4(a) = a else { continue };
            if a.ip.is_loopback() || a.ip.is_link_local() || a.ip.is_unspecified() { continue; }
            let m = a.netmask.unwrap_or(Ipv4Addr::new(255, 255, 255, 0)).to_string();
            let r = parse_range(&a.ip.to_string(), &m);
            out.push(json!({ "name": i.name, "address": a.ip.to_string(), "netmask": m, "prefix": r["prefix"], "mac": i.mac_addr.clone().unwrap_or_default().to_lowercase(), "range": r }));
        }
    }
    // 常见的虚拟网卡（VPN、虚拟机、Docker）排到后面
    out.sort_by_key(|a| rx!("(?i)utun|tun|tap|vmnet|vbox|virtual|docker|bridge|vEthernet|wsl|zerotier|tailscale|hyper-v|loopback").is_match(str_of(a, "name")));
    out
}

// ---------------- IPP ----------------
const IPP_ATTRS: [&str; 13] = ["printer-make-and-model", "printer-device-id", "printer-name", "printer-info", "printer-location", "document-format-supported",
    "printer-uuid", "color-supported", "sides-supported", "printer-more-info", "urf-supported", "printer-state", "printer-firmware-string-version"];
pub fn ipp_request(uri: &str) -> Vec<u8> {
    let mut b = vec![2, 0, 0, 0x0b, 0, 0, 0, 1, 1]; // IPP 2.0 Get-Printer-Attributes，operation 属性组
    let mut attr = |tag: u8, name: &str, v: &str| { b.push(tag); for x in [name, v] { b.extend((x.len() as u16).to_be_bytes()); b.extend(x.as_bytes()); } };
    attr(0x47, "attributes-charset", "utf-8");
    attr(0x48, "attributes-natural-language", "en");
    attr(0x45, "printer-uri", uri);
    for (i, a) in IPP_ATTRS.iter().enumerate() { attr(0x44, if i == 0 { "requested-attributes" } else { "" }, a); }
    b.push(3);
    b
}
pub fn ipp_parse(b: &[u8]) -> Value {
    let mut out = Map::new();
    if b.len() < 9 { return Value::Object(out); }
    out.insert("_status".into(), json!(u16::from_be_bytes([b[2], b[3]])));
    let (mut i, mut last) = (8, String::new());
    let take = |i: &mut usize| -> Option<Vec<u8>> {
        let l = u16::from_be_bytes([*b.get(*i)?, *b.get(*i + 1)?]) as usize;
        let v = b[(*i + 2).min(b.len())..(*i + 2 + l).min(b.len())].to_vec();
        *i += 2 + l;
        Some(v)
    };
    while i < b.len() {
        let tag = b[i];
        i += 1;
        if tag == 3 { break; }
        if tag < 0x10 { continue; } // 属性组分隔
        let (Some(name), Some(raw)) = (take(&mut i), take(&mut i)) else { break };
        let v = match tag {
            0x21 | 0x23 => raw.try_into().map(|x: [u8; 4]| json!(i32::from_be_bytes(x))).unwrap_or(Value::Null),
            0x22 => json!(raw.first() == Some(&1)),
            x if x >= 0x40 => json!(String::from_utf8_lossy(&raw)),
            _ => continue,
        };
        let name = String::from_utf8_lossy(&name).into_owned();
        let fresh = !name.is_empty();
        if fresh { last = name; }
        if last.is_empty() { continue; }
        match out.get_mut(&last) {
            None => { out.insert(last.clone(), v); }
            Some(Value::Array(a)) => a.push(v),
            Some(x) => { let old = x.take(); *x = json!([old, v]); }
        }
    }
    Value::Object(out)
}
static LAN: LazyLock<reqwest::blocking::Client> = LazyLock::new(|| reqwest::blocking::Client::builder().no_proxy().timeout(Duration::from_secs(3)).build().unwrap_or_default());
pub fn ipp_probe(host: &str) -> Option<Value> {
    ["/ipp/print", "/ipp", "/ipp/printer", "/printers/"].iter().find_map(|p| {
        let r = LAN.post(format!("http://{host}:631{p}")).header("Content-Type", "application/ipp").body(ipp_request(&format!("ipp://{host}:631{p}"))).send().ok()?;
        if r.status() != 200 { return None; }
        let mut b = vec![];
        r.take(512 * 1024 + 1).read_to_end(&mut b).ok()?;
        if b.len() > 512 * 1024 { return None; }
        let mut a = ipp_parse(&b);
        if n(&a["_status"]) >= 1024.0 || a["_status"].is_null() || t(&a["printer-make-and-model"]).is_empty() { return None; }
        a["_path"] = json!(p);
        Some(a)
    })
}

// ---------------- SNMP（v1，community=public）----------------
fn tlv(tag: u8, v: &[u8]) -> Vec<u8> {
    let mut o = vec![tag];
    match v.len() { l if l < 128 => o.push(l as u8), l if l < 256 => o.extend([0x81, l as u8]), l => o.extend([0x82, (l >> 8) as u8, l as u8]) }
    o.extend(v);
    o
}
fn ber_oid(oid: &str) -> Vec<u8> {
    let p: Vec<u32> = oid.split('.').filter_map(|x| x.parse().ok()).collect();
    let mut b = vec![(p[0] * 40 + p[1]) as u8];
    for &x in &p[2..] {
        let mut e = vec![(x & 127) as u8];
        let mut y = x >> 7;
        while y > 0 { e.insert(0, (y & 127) as u8 | 128); y >>= 7; }
        b.extend(e);
    }
    tlv(6, &b)
}
pub fn snmp_packet(id: u32, oid: &str) -> Vec<u8> {
    let var = tlv(0x30, &tlv(0x30, &[ber_oid(oid), vec![5, 0]].concat()));
    let pdu = tlv(0xa0, &[tlv(2, &id.to_be_bytes()), tlv(2, &[0]), tlv(2, &[0]), var].concat());
    tlv(0x30, &[tlv(2, &[0]), tlv(4, b"public"), pdu].concat())
}
/// 响应里最后一个 OCTET STRING（即变量的值）
pub fn snmp_value(m: &[u8]) -> Option<String> {
    fn read(m: &[u8], i: &mut usize, end: usize, val: &mut Option<Vec<u8>>) -> Option<()> {
        while *i < end {
            let tag = *m.get(*i)?;
            let mut len = *m.get(*i + 1)? as usize;
            *i += 2;
            if len & 0x80 != 0 { let nb = len & 0x7f; len = 0; for _ in 0..nb { len = len.checked_mul(256)? + *m.get(*i)? as usize; *i += 1; } }
            let e = i.checked_add(len)?;
            if tag == 0x30 || tag & 0xe0 == 0xa0 { read(m, i, e, val)?; } else { if tag == 4 { *val = Some(m.get(*i..e.min(m.len()))?.to_vec()); } *i = e; }
        }
        Some(())
    }
    let mut val = None;
    let _ = read(m, &mut 0, m.len(), &mut val);
    let x = String::from_utf8_lossy(&val?).replace('\0', "").trim().to_string();
    if x.chars().count() > 1 && x != "public" { Some(x) } else { None }
}
fn snmp_get(host: &str, oid: &str) -> Option<String> {
    let s = UdpSocket::bind("0.0.0.0:0").ok()?;
    s.set_read_timeout(Some(Duration::from_millis(1200))).ok()?;
    s.connect((host, 161)).ok()?;
    s.send(&snmp_packet((now_ms() as u64 & 0x7fff_ffff) as u32, oid)).ok()?;
    let mut b = [0u8; 8192];
    let l = s.recv(&mut b).ok()?;
    snmp_value(&b[..l])
}

/// IEEE 1284 Device ID：MFG:HP;MDL:LaserJet Pro M404dn;CMD:PCL,POSTSCRIPT,PWG;  → (厂商, 型号, 命令集)
pub fn device_id(x: &str) -> (String, String, String) {
    let m: Vec<(String, String)> = x.split(';').filter_map(|p| p.split_once(':')).filter(|p| !p.0.is_empty()).map(|(k, v)| (k.trim().to_uppercase(), v.trim().to_string())).collect();
    let g = |ks: [&str; 2]| ks.iter().filter_map(|k| m.iter().rev().find(|x| x.0 == *k)).map(|x| x.1.clone()).find(|x| !x.is_empty()).unwrap_or_default();
    (g(["MFG", "MANUFACTURER"]), g(["MDL", "MODEL"]), g(["CMD", "COMMAND SET"]))
}
static VENDORS: LazyLock<Vec<(&str, Regex)>> = LazyLock::new(|| [("HP", r"^(hp|hewlett[- ]?packard)\b"), ("Canon", r"^canon\b"), ("Epson", r"^epson\b"), ("Brother", r"^brother\b"), ("Kyocera", r"^kyocera\b"),
    ("Ricoh", r"^ricoh\b"), ("Xerox", r"^(fuji ?)?xerox\b"), ("Fujifilm", r"^fuji(film)?\b"), ("Konica Minolta", r"^konica|^minolta"), ("Lexmark", r"^lexmark\b"), ("Samsung", r"^samsung\b"), ("Sharp", r"^sharp\b"),
    ("Toshiba", r"^toshiba\b"), ("Pantum", r"^pantum\b|^奔图"), ("Lenovo", r"^lenovo\b|^联想"), ("Deli", r"^deli\b|^得力"), ("OKI", r"^oki\b"), ("Panasonic", r"^panasonic\b"), ("Develop", r"^develop\b"), ("Sindoh", r"^sindoh\b")]
    .into_iter().map(|(v, r)| (v, Regex::new(&format!("(?i){}", r.replace(r"\b", r"(?-u:\b)"))).unwrap())).collect());
pub fn vendor_of(m: &str) -> &'static str { VENDORS.iter().find(|v| v.1.is_match(m)).map(|v| v.0).unwrap_or("") }

fn list_of(v: &Value) -> Vec<Value> { match v { Value::Null => vec![], Value::Array(a) => a.clone(), v => vec![v.clone()] } }
/// 探测单台主机：返回打印机信息，不是打印机则返回 None
fn probe(host: &str, ports: &[u16]) -> Option<Value> {
    let ipp = if ports.contains(&631) { ipp_probe(host) } else { None };
    let mut snmp = String::new();
    let has_model = ipp.as_ref().is_some_and(|i| !t(&i["printer-make-and-model"]).is_empty());
    if !has_model || device_id(&t(&ipp.as_ref().unwrap()["printer-device-id"])).1.is_empty() {
        snmp = snmp_get(host, "1.3.6.1.2.1.25.3.2.1.3.1").or_else(|| snmp_get(host, "1.3.6.1.2.1.1.1.0")).unwrap_or_default();
    }
    describe(host, ports, ipp.as_ref(), &snmp)
}
pub fn describe(host: &str, ports: &[u16], ipp: Option<&Value>, snmp: &str) -> Option<Value> {
    let none = json!({});
    let i = ipp.unwrap_or(&none);
    let raw = ports.contains(&9100);
    let mut model = t(&i["printer-make-and-model"]);
    let (mfg, mut mdl, cmd) = device_id(&t(&i["printer-device-id"]));
    if model.is_empty() { model = clean(snmp.split([';', '\r', '\n']).next().unwrap_or("")); }
    // 只有 631 端口、又读不到打印机信息的（例如其它电脑开了打印共享服务）不算
    if model.is_empty() && !raw && !ports.contains(&515) { return None; }
    if model.is_empty() && raw { model = "未知型号的打印机".into(); }
    if mdl.is_empty() { mdl = model.clone(); }
    let formats = list_of(&i["document-format-supported"]);
    let driverless = ipp.is_some() && formats.iter().any(|f| rx!(r"(?i)image/(urf|pwg-raster)|application/pdf").is_match(&t(f)));
    let vendor = if mfg.is_empty() { vendor_of(&model).to_string() } else { or(vendor_of(&mfg).into(), || mfg.clone()) };
    let l = model.to_lowercase();
    let name = if !vendor.is_empty() && !l.starts_with(&vendor.to_lowercase().split(' ').next().unwrap().to_string()) && !l.starts_with("hp") && !l.starts_with("hewlett") { format!("{vendor} {model}") } else { model };
    Some(json!({ "id": host, "ip": host, "name": clean(&name), "vendor": vendor, "model": mdl, "location": t(&i["printer-location"]), "info": t(&i["printer-info"]),
        "color": ipp.map(|_| yes(&i["color-supported"])), "duplex": ipp.map(|_| list_of(&i["sides-supported"]).iter().any(|x| t(x).contains("two-sided"))),
        "ports": ports, "ippPath": ipp.map(|_| i["_path"].clone()), "driverless": driverless, "formats": formats, "pdl": cmd.to_uppercase(), "uuid": t(&i["printer-uuid"]), "adminUrl": t(&i["printer-more-info"]), "snmp": snmp }))
}

// ---------------- 扫描 ----------------
static FOUND: Mutex<Vec<Value>> = Mutex::new(vec![]); // 添加时以扫描结果为准
static STOP: AtomicBool = AtomicBool::new(false);
pub fn set_found(v: Vec<Value>) { *FOUND.lock().unwrap() = v; }
fn found(id: &str) -> Option<Value> { FOUND.lock().unwrap().iter().find(|p| str_of(p, "id") == id).cloned() }
pub fn cancel_scan() { STOP.store(true, SeqCst); }
/// 图形界面程序默认只能打开 256 个文件 / 连接，扫描时不够用
#[cfg(unix)]
pub fn raise_limit() {
    unsafe {
        let mut l: libc::rlimit = std::mem::zeroed();
        if libc::getrlimit(libc::RLIMIT_NOFILE, &mut l) == 0 && l.rlim_cur < 4096 { l.rlim_cur = 4096.min(l.rlim_max); libc::setrlimit(libc::RLIMIT_NOFILE, &l); }
    }
}
#[cfg(not(unix))]
pub fn raise_limit() {}

/// 先并发探测端口，再识别有打印端口的主机
pub fn scan(o: &Value, on: Progress) -> Value {
    let r = match range(str_of(o, "ip"), &t(&o["mask"])) { Ok(r) => r, Err(e) => return json!({ "error": e }) };
    if r.hosts > MAX_HOSTS { return json!({ "error": format!("这个网段有 {} 个地址，太大了。请把子网掩码改小一些（最多 {MAX_HOSTS} 个地址，例如 255.255.240.0 或 /20）", r.hosts) }); }
    STOP.store(false, SeqCst);
    raise_limit();
    let mine: HashSet<String> = interfaces().iter().map(|x| t(&x["address"])).collect();
    let hosts: Vec<String> = (r.first..=r.last).map(show).filter(|h| !mine.contains(h)).collect();
    let total = hosts.len();
    let (next, done, unreach) = (AtomicUsize::new(0), AtomicUsize::new(0), AtomicUsize::new(0));
    let left: Vec<AtomicUsize> = hosts.iter().map(|_| AtomicUsize::new(3)).collect();
    let open: Mutex<BTreeMap<usize, Vec<u16>>> = Mutex::new(BTreeMap::new());
    let t0 = Instant::now();
    std::thread::scope(|sc| {
        for _ in 0..(total * 3).min(384) {
            let _ = std::thread::Builder::new().stack_size(256 * 1024).spawn_scoped(sc, || loop {
                let k = next.fetch_add(1, SeqCst);
                if k >= total * 3 || STOP.load(SeqCst) { break; }
                let (h, port) = (k / 3, PORTS[k % 3]);
                match TcpStream::connect_timeout(&SocketAddr::from((hosts[h].parse::<Ipv4Addr>().unwrap(), port)), Duration::from_millis(700)) {
                    Ok(_) => open.lock().unwrap().entry(h).or_default().push(port),
                    Err(e) => { if e.kind() == std::io::ErrorKind::HostUnreachable { unreach.fetch_add(1, SeqCst); } }
                }
                if left[h].fetch_sub(1, SeqCst) == 1 {
                    let d = done.fetch_add(1, SeqCst) + 1;
                    if d % 4 == 0 || d == total { on(json!({ "pct": 85.0 * d as f64 / total as f64, "next": 85.0 * (d + 8).min(total) as f64 / total as f64, "text": format!("正在扫描 {d}/{total}"), "current": hosts[h], "found": open.lock().unwrap().len() })); }
                }
            });
        }
    });
    if STOP.load(SeqCst) { return json!({ "canceled": true }); }
    let open = open.into_inner().unwrap();
    // macOS 未授权「本地网络」时，所有连接都会立即返回「无法到达主机」
    if MAC && open.is_empty() && total > 8 && unreach.load(SeqCst) as f64 >= (total * 3) as f64 * 0.9 && t0.elapsed().as_secs() < 5 {
        return json!({ "error": "无法访问局域网：请在「系统设置 → 隐私与安全性 → 本地网络」中允许 AiTools 访问本地网络，然后重新扫描", "permission": true });
    }
    on(json!({ "pct": 85, "next": 99, "text": format!("发现 {} 台可能的打印机，正在识别型号…", open.len()) }));
    let mut list: Vec<Value> = std::thread::scope(|sc| {
        let hs: Vec<_> = open.iter().map(|(h, p)| { let host = &hosts[*h]; let ps: Vec<u16> = PORTS.into_iter().filter(|x| p.contains(x)).collect(); sc.spawn(move || probe(host, &ps)) }).collect();
        hs.into_iter().filter_map(|h| h.join().ok().flatten()).collect()
    });
    let inst = installed();
    for p in list.iter_mut() { p["installed"] = json!(inst.iter().find(|x| x["host"] == p["ip"]).map(|x| t(&x["name"])).unwrap_or_default()); }
    set_found(list.clone());
    on(json!({ "pct": 100, "text": "完成" }));
    json!({ "range": r.json(), "printers": list })
}

// ---------------- 已安装的打印机 ----------------
pub fn installed() -> Vec<Value> {
    if WIN {
        let r = ps("\n$ports = @{}; Get-PrinterPort -ErrorAction SilentlyContinue | ForEach-Object { $ports[$_.Name] = $_.PrinterHostAddress }\n@(Get-Printer -ErrorAction SilentlyContinue | ForEach-Object { @{ name=$_.Name; port=$_.PortName; host=$ports[$_.PortName]; driver=$_.DriverName } }) | ConvertTo-Json -Compress", 60_000);
        return winps::parse_json(&r.stdout).iter().map(|p| json!({ "name": p["name"], "driver": p["driver"], "host": or(t(&p["host"]), || rx!(r"[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+").find(&t(&p["port"])).map(|m| m.as_str().into()).unwrap_or_default()) })).collect();
    }
    let Some(b) = cups("lpstat") else { return vec![] };
    run(&b, &["-v"], 120_000).out().lines().filter_map(|l| rx!(r"^device for (.+?):\s*(\S+)").captures(l)).map(|m| json!({ "name": &m[1], "uri": &m[2], "host": rx!(r"//(?:[^@/]*@)?([0-9]+\.[0-9]+\.[0-9]+\.[0-9]+)").captures(&m[2]).map(|x| x[1].to_string()).unwrap_or_default() })).collect()
}

// ---------------- 驱动匹配 ----------------
const GENERIC: &[&str] = &["hp", "canon", "epson", "brother", "kyocera", "ricoh", "xerox", "fuji", "fujifilm", "lexmark", "samsung", "sharp", "toshiba", "pantum", "lenovo", "konica", "minolta", "series", "printer", "pcl", "pcl6", "pcl5", "ps", "xl", "class", "driver", "mfp", "the", "inc", "v4", "v3",
    "laser", "color", "colour", "universal", "printing", "and", "with", "gdi", "xps", "pdf"];
fn tokens(x: &str) -> Vec<String> { x.to_lowercase().split(|c: char| !c.is_ascii_alphanumeric()).filter(|w| !w.is_empty() && !GENERIC.contains(w)).map(String::from).collect() }
fn digit(x: &str) -> bool { x.bytes().any(|b| b.is_ascii_digit()) }
/// 型号代码比较：M404dn 与 M404、M404-M405 视为匹配；LBP2900 与 LBP2900+ 匹配
fn code_match(a: &str, b: &str) -> f64 {
    if a == b { return 2.0; }
    let r = rx!("^([a-z]*)([0-9]+)([a-z]*)$");
    match (r.captures(a), r.captures(b)) { (Some(x), Some(y)) if x[1] == y[1] && x[2] == y[2] => 1.5, _ => 0.0 }
}
pub fn match_score(model: &str, cand: &str) -> f64 {
    let (mt, ct) = (tokens(model), tokens(cand));
    let mc: Vec<&String> = mt.iter().filter(|x| digit(x)).collect();
    if mc.is_empty() { return if ct.iter().any(|x| mt.contains(x)) { 0.5 } else { 0.0 }; }
    let best = mc.iter().flat_map(|a| ct.iter().filter(|x| digit(x)).map(move |b| code_match(a, b))).fold(0.0, f64::max);
    if best == 0.0 { return 0.0; }
    best + mt.iter().filter(|x| !digit(x) && ct.contains(x)).count() as f64 * 0.3
}
fn by_score(v: &mut [(f64, Value)]) { v.sort_by(|a, b| b.0.total_cmp(&a.0)); }

// ---------------- 驱动天空 ----------------
const SKY: &str = "https://www.drvsky.com";
const UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";
fn unhtml(x: &str) -> String { x.replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&#39;", "'").replace("&nbsp;", " ") }
fn strip(x: &str) -> String { clean(&unhtml(&rx!("<[^>]*>").replace_all(x, " "))) }
fn cap(r: &Regex, x: &str) -> String { r.captures(x).map(|c| c[1].to_string()).unwrap_or_default() }
/// 使用系统代理设置；只限制连接时间，下载大文件不设总时间
fn client() -> Result<reqwest::blocking::Client, String> { reqwest::blocking::Client::builder().user_agent(UA).connect_timeout(Duration::from_secs(30)).timeout(None::<Duration>).build().map_err(|e| e.to_string()) }
fn text(r: reqwest::blocking::RequestBuilder) -> Result<String, String> {
    let r = r.header("Referer", format!("{SKY}/")).timeout(Duration::from_secs(60)).send().map_err(|e| e.to_string())?;
    if !r.status().is_success() { return Err(format!("驱动天空返回 HTTP {}", r.status().as_u16())); }
    r.text().map_err(|e| e.to_string())
}
fn enc(x: &str) -> String { x.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect() }
fn dec(x: &str) -> String {
    let (b, mut o, mut i) = (x.as_bytes(), vec![], 0);
    while i < b.len() { match (b[i], x.get(i + 1..i + 3).and_then(|h| u8::from_str_radix(h, 16).ok())) { (b'%', Some(v)) => { o.push(v); i += 3; } (c, _) => { o.push(c); i += 1; } } }
    String::from_utf8_lossy(&o).into_owned()
}
pub fn parse_search(html: &str) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = vec![];
    for m in rx!(r#"(?is)<a[^>]+href="(/[a-z0-9_-]+/[^"]+\.htm)"[^>]*>(.*?)</a>"#).captures_iter(html) {
        let (url, title) = (format!("{SKY}{}", &m[1]), strip(&m[2]));
        if title.is_empty() || ["/sort", "/brand", "/index"].iter().any(|p| m[1].starts_with(p)) || out.iter().any(|x| x.0 == url) { continue; }
        out.push((url, title));
    }
    out
}
pub fn parse_page(url: &str, html: &str) -> Value {
    let title = strip(&or(cap(rx!("(?is)<h1[^>]*>(.*?)</h1>"), html), || cap(rx!("(?i)<title>([^<]*)</title>"), html)));
    let title = rx!(r"\s*驱动下载.*$").replace(&title, "").into_owned();
    let size = strip(&cap(rx!(r"驱动大小</strong>\s*[：:]\s*([^<]+)"), html));
    let mut e: Vec<Value> = vec![];
    for m in rx!(r#"(?s)<div class="dl-item" data-os="([^"]*)">(.*?)</div>\s*</div>"#).captures_iter(html) {
        let href = unhtml(&cap(rx!(r#"href="(/down\?[^"]+)""#), &m[2]));
        if !href.is_empty() { e.push(json!({ "os": unhtml(&m[1]), "file": strip(&cap(rx!(r#"(?s)<p class="dl-note">(.*?)</p>"#), &m[2])), "down": format!("{SKY}{href}") })); }
    }
    // 旧版页面结构：没有 data-os 时，直接找下载链接
    if e.is_empty() {
        for m in rx!(r#"href="(/down\?add=[^"]+)""#).captures_iter(html) {
            let href = unhtml(&m[1]);
            let down = format!("{SKY}{href}");
            if !e.iter().any(|x| x["down"] == down) { e.push(json!({ "os": "", "file": href.split('&').next().unwrap().trim_end_matches('/').rsplit('/').next().unwrap(), "down": down })); }
        }
    }
    json!({ "url": url, "title": title, "size": size, "entries": e })
}
#[cfg(windows)]
fn win_build() -> u32 {
    #[repr(C)]
    struct V { size: u32, major: u32, minor: u32, build: u32, platform: u32, csd: [u16; 128] }
    #[link(name = "ntdll")]
    extern "system" { fn RtlGetVersion(v: *mut V) -> i32; }
    let mut v = V { size: std::mem::size_of::<V>() as u32, major: 0, minor: 0, build: 0, platform: 0, csd: [0; 128] };
    unsafe { RtlGetVersion(&mut v) };
    v.build
}
#[cfg(not(windows))]
fn win_build() -> u32 { 0 }
/// 当前系统适合哪个下载项（越大越合适）
fn os_score(label: &str) -> i32 {
    let l = label.to_uppercase();
    let has = |xs: &[&str]| xs.iter().any(|x| l.contains(x));
    if WIN { return win_score(label, win_build(), cfg!(target_arch = "aarch64")); }
    if MAC { return if has(&["MAC", "苹果", "OSX", "OS X"]) { 5 } else { -10 }; }
    if has(&["LINUX", "UBUNTU", "DEBIAN", ".DEB", ".RPM"]) { 5 } else { -10 }
}
pub fn win_score(label: &str, build: u32, arm: bool) -> i32 {
    let l = label.to_uppercase();
    let has = |xs: &[&str]| xs.iter().any(|x| l.contains(x));
    if has(&["MAC", "苹果", "LINUX"]) { return -10; }
    let (w10, w11) = (has(&["WIN10", "WIN 10"]), has(&["WIN11", "WIN 11"]));
    let mut sc = if if build >= 22000 { w11 } else { w10 } { 5 } else if w10 || w11 { 3 } else if has(&["WIN8", "WIN 8"]) { 1 } else { 0 };
    if has(&["XP", "2000", "VISTA"]) && !w10 && !w11 { sc -= 3; }
    if arm && l.contains("ARM") { sc += 2; }
    if l.contains("64") || !has(&["32位", "32BIT", "32-BIT", "X86"]) { sc += 1; }
    sc
}

static ALLOWED: Mutex<Vec<String>> = Mutex::new(vec![]); // 只允许下载最近一次查找结果里的地址
/// 按打印机型号在驱动天空查找驱动：返回候选页面及其下载项（按匹配度排序）
pub fn find_drivers(id: &str) -> Value {
    let Some(p) = found(id) else { return json!({ "error": "请重新扫描打印机" }) };
    let c = match client() { Ok(c) => c, Err(e) => return json!({ "error": e }) };
    let model = or(t(&p["model"]), || t(&p["name"]));
    let mut keys = vec![rx!(r"(?i)^(hp|canon|epson|brother|kyocera|ricoh|xerox|lexmark|samsung|pantum|lenovo)\s+").replace(&model, "").into_owned()];
    keys.extend(tokens(&model).into_iter().filter(|x| digit(x)));
    let mut seen = HashSet::new();
    keys.retain(|k| !k.is_empty() && seen.insert(k.clone()));
    let mut pages: Vec<(f64, Value)> = vec![];
    for k in keys.iter().take(3) {
        match text(c.post(format!("{SKY}/search")).header("Content-Type", "application/x-www-form-urlencoded").body(format!("k={}", enc(k)))) {
            Err(e) => if pages.is_empty() { return json!({ "error": format!("无法访问驱动天空：{e}") }); },
            Ok(h) => for (url, title) in parse_search(&h) {
                if pages.iter().any(|x| x.1 == json!(url)) { continue; }
                pages.push((match_score(&model, &title) + if vendor_of(&title) == str_of(&p, "vendor") { 0.2 } else { 0.0 }, json!(url)));
            },
        }
        if pages.iter().any(|x| x.0 >= 2.0) { break; }
    }
    pages.retain(|x| x.0 > 0.0);
    by_score(&mut pages);
    let mut res = vec![];
    for (sc, url) in pages.iter().take(4) {
        let u = url.as_str().unwrap();
        let Ok(h) = text(c.get(u)) else { continue };
        let mut d = parse_page(u, &h);
        let mut e = list_of(&d["entries"]);
        for x in e.iter_mut() { x["fit"] = json!(os_score(str_of(x, "os"))); }
        e.sort_by_key(|x| -x["fit"].as_i64().unwrap_or(0));
        if e.is_empty() { continue; }
        d["entries"] = json!(e);
        d["score"] = json!(sc);
        res.push(d);
    }
    *ALLOWED.lock().unwrap() = res.iter().flat_map(|d| list_of(&d["entries"])).map(|e| t(&e["down"])).collect();
    json!({ "model": model, "results": res })
}

static DL_STOP: AtomicBool = AtomicBool::new(false);
static LAST_DL: Mutex<Option<(PathBuf, String)>> = Mutex::new(None);
pub fn cancel_download() { DL_STOP.store(true, SeqCst); }
/// 下载驱动：先打开下载页拿到带签名的 HTTPS 地址，再流式下载
pub fn download(down: &str, on: Progress) -> Value {
    if !ALLOWED.lock().unwrap().iter().any(|x| x == down) { return json!({ "error": "下载地址无效，请重新查找驱动" }); }
    DL_STOP.store(false, SeqCst);
    match download_inner(down, on) { Ok(v) => v, Err(_) if DL_STOP.load(SeqCst) => json!({ "canceled": true }), Err(e) => json!({ "error": e }) }
}
pub fn file_name(path: &str) -> String {
    let d = dec(path);
    let f = rx!(r"[^A-Za-z0-9_.\-()一-龥]+").replace_all(d.trim_end_matches('/').rsplit('/').next().unwrap_or(""), "_").into_owned();
    if f.trim_matches('.').is_empty() { "driver.exe".into() } else { f }
}
pub fn download_link(html: &str) -> Option<String> { rx!(r#"(?i)class="dlv-btn" href="(https://[a-z0-9.-]+\.drvsky\.com/[^"]+)""#).captures(html).map(|m| unhtml(&m[1])) }
fn download_inner(down: &str, on: Progress) -> Result<Value, String> {
    let c = client()?;
    let url = download_link(&text(c.get(down))?).ok_or("没有找到可用的下载地址（可能需要会员或网盘下载），可以在浏览器中打开驱动页手动下载")?;
    let u = reqwest::Url::parse(&url).map_err(|e| e.to_string())?;
    let host = u.host_str().unwrap_or("").to_lowercase();
    if u.scheme() != "https" || !(host == "drvsky.com" || host.ends_with(".drvsky.com")) { return Err("下载地址不在驱动天空域名下，已停止".into()); }
    let name = file_name(u.path());
    if DL_STOP.load(SeqCst) { return Err(String::new()); }
    let mut r = c.get(u).header("Referer", format!("{SKY}/")).send().map_err(|e| e.to_string())?;
    if !r.status().is_success() { return Err(format!("下载失败：HTTP {}", r.status().as_u16())); }
    let total = r.content_length().unwrap_or(0);
    if total > 2 << 30 { return Err("文件过大，已停止".into()); }
    let dir = std::env::temp_dir().join("aitools-drivers").join(format!("{:x}", now_ms() as u64));
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let file = dir.join(&name);
    let mut f = std::fs::File::create(&file).map_err(|e| e.to_string())?;
    let (mut hash, mut got, mut buf, mut tick) = (Sha256::new(), 0u64, vec![0u8; 128 * 1024], Instant::now());
    loop {
        if DL_STOP.load(SeqCst) { return Err(String::new()); }
        let k = r.read(&mut buf).map_err(|e| e.to_string())?;
        if k == 0 { break; }
        got += k as u64;
        if got > 2 << 30 { return Err("文件过大，已停止".into()); }
        hash.update(&buf[..k]);
        f.write_all(&buf[..k]).map_err(|e| e.to_string())?;
        if tick.elapsed().as_millis() > 150 { tick = Instant::now(); on(json!({ "received": got, "total": total })); }
    }
    drop(f);
    if total > 0 && got != total { return Err("下载不完整，请重试".into()); }
    on(json!({ "received": got, "total": got }));
    let sha: String = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
    let mut info = json!({ "ok": true, "file": s(&file), "name": name, "size": got, "sha256": sha, "source": host });
    let l = name.to_lowercase();
    if WIN && (l.ends_with(".exe") || l.ends_with(".msi")) {
        // 检查安装包的数字签名（是否由厂商签名、签名是否有效）
        let r = ps(&format!("$s = Get-AuthenticodeSignature -LiteralPath {}\n@{{ status=[string]$s.Status; signer=$(if ($s.SignerCertificate) {{ $s.SignerCertificate.GetNameInfo([System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false) }} else {{ '' }}) }} | ConvertTo-Json -Compress", psq(&s(&file))), 60_000);
        let j = r.last_json().unwrap_or(json!({ "status": "Unknown", "signer": "" }));
        info["signStatus"] = j["status"].clone();
        info["signer"] = j["signer"].clone();
    }
    *LAST_DL.lock().unwrap() = Some((file, name));
    Ok(info)
}

// ---------------- 安装下载的驱动 ----------------
/// 运行下载的驱动安装包（必须是最近一次下载的文件），只负责启动：
///   zip：解压并用 pnputil 加入驱动库 → { mode: inf, infNames }；Windows 安装程序 → { mode: exe, pid }；macOS / Linux：交给系统打开 → { mode: open }
fn start_installer() -> Value {
    let last = LAST_DL.lock().unwrap().clone();
    let Some((file, name)) = last.filter(|x| x.0.exists()) else { return json!({ "error": "安装包不存在，请重新下载" }) };
    let f = s(&file);
    if !WIN {
        let r = run(if MAC { "/usr/bin/open" } else { "xdg-open" }, &[&f], 120_000);
        let e = String::from_utf8_lossy(&r.stderr).trim().to_string();
        return if r.code != 0 { json!({ "error": or(e, || "无法打开安装包".into()) }) } else { json!({ "ok": true, "mode": "open" }) };
    }
    if name.to_lowercase().ends_with(".zip") {
        let (q, d) = (psq(&f), psq(&f[..f.len() - 4]));
        let r = ps_elevated(&format!(r#"
Expand-Archive -LiteralPath {q} -DestinationPath {d} -Force
$infs = @(Get-ChildItem -LiteralPath {d} -Recurse -Filter *.inf | Where-Object {{ (Get-Content -LiteralPath $_.FullName -Raw -ErrorAction SilentlyContinue) -match 'Class\s*=\s*Printer' }})
foreach ($i in $infs) {{ pnputil.exe /add-driver $i.FullName /install | Out-Null }}
$names = @(); foreach ($i in $infs) {{ $names += ([regex]::Matches((Get-Content -LiteralPath $i.FullName -Raw), '"([^"\r\n]{{4,120}})"\s*=') | ForEach-Object {{ $_.Groups[1].Value }}) }}
@{{ infs = @($infs | ForEach-Object {{ $_.FullName }}); names = @($names | Select-Object -Unique) }}"#), 300_000);
        if yes(&r["canceled"]) || !r["error"].is_null() { return r; }
        return json!({ "ok": true, "mode": "inf", "infNames": list_of(&r["names"]) });
    }
    // 交给厂商安装向导。不在这里等待：很多安装包只是启动器，要跟踪整个进程树（见 wait_install）
    let r = ps(&format!("try {{ $p = Start-Process -FilePath {} -PassThru -ErrorAction Stop; @{{ pid = $p.Id }} | ConvertTo-Json -Compress }} catch {{\n  $e = $_.Exception; $c = $false; while ($e) {{ if ($e.NativeErrorCode -eq 1223) {{ $c = $true }}; $e = $e.InnerException }}\n  @{{ canceled = $c; error = $_.Exception.Message }} | ConvertTo-Json -Compress }}", psq(&f)), 120_000);
    let j = r.last_json().unwrap_or(json!({}));
    if yes(&j["canceled"]) { return json!({ "canceled": true }); }
    if n(&j["pid"]) == 0.0 { return json!({ "error": or(t(&j["error"]), || "无法启动安装程序".into()) }); }
    json!({ "ok": true, "mode": "exe", "pid": j["pid"] })
}
/// 安装程序的进程树：known 是已确认属于安装程序的进程号（会被补充），procs 是当前所有进程 { pid, ppid, n, t }。
/// 父进程在 known 里、且在安装开始之后创建的进程也算（排除进程号被复用的旧进程）。返回仍在运行的安装程序进程名
pub fn track_tree(known: &mut HashSet<i64>, procs: &[Value], start: f64) -> Vec<String> {
    let id = |p: &Value, k: &str| n(&p[k]) as i64;
    loop {
        let add: Vec<i64> = procs.iter().filter(|p| !known.contains(&id(p, "pid")) && known.contains(&id(p, "ppid")) && (n(&p["t"]) == 0.0 || n(&p["t"]) >= start - 3000.0)).map(|p| id(p, "pid")).collect();
        if add.is_empty() { break; }
        known.extend(add);
    }
    procs.iter().filter(|p| known.contains(&id(p, "pid"))).map(|p| t(&p["n"])).collect()
}
/// 一次读出所有进程和已安装的打印机驱动
fn snapshot() -> Option<(Vec<Value>, Vec<Drv>)> {
    let r = ps("$ps = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CreationDate -ErrorAction SilentlyContinue | ForEach-Object {\n  @{ pid = [int]$_.ProcessId; ppid = [int]$_.ParentProcessId; n = [string]$_.Name; t = $(if ($_.CreationDate) { [DateTimeOffset]::new($_.CreationDate).ToUnixTimeMilliseconds() } else { 0 }) } })\n$dr = @(Get-PrinterDriver -ErrorAction SilentlyContinue | ForEach-Object { $_.Name })\n@{ procs = $ps; drivers = $dr } | ConvertTo-Json -Depth 4 -Compress", 60_000);
    let j: Value = serde_json::from_str(r.stdout.trim()).ok()?;
    Some((list_of(&j["procs"]), list_of(&j["drivers"]).iter().map(|x| Drv { name: t(x), id: t(x) }).collect()))
}

static CTL: Mutex<Option<&'static str>> = Mutex::new(None); // 等待安装时界面上的按钮：""（等待中）、done（马上检查）、cancel（停止等待）
pub fn install_control(action: &str) -> bool {
    let mut c = CTL.lock().unwrap();
    if c.is_none() { return false; }
    match action { "done" => *c = Some("done"), "cancel" => *c = Some("cancel"), _ => {} }
    true
}
fn ctl() -> &'static str { CTL.lock().unwrap().unwrap_or("cancel") }
fn nap(ms: u64) { let e = Instant::now(); while e.elapsed().as_millis() < ms as u128 && ctl().is_empty() { std::thread::sleep(Duration::from_millis(200)); } }

/// 运行驱动安装程序并等到驱动真正装好，再找出要用的驱动。
/// 安装程序（包括它启动的子进程、提权后的进程）全部结束后，再等系统登记驱动最多 60 秒；
/// 安装过程中已经出现匹配的新驱动时，等安装程序结束（或 20 秒内没有新变化）就继续
pub fn wait_install(id: &str, before: &[String], on: Progress) -> Value {
    let Some(p) = found(id) else { return json!({ "error": "请重新扫描打印机" }) };
    let start = now_ms() as f64;
    let st = start_installer();
    if !yes(&st["ok"]) { return st; }
    if st["mode"] == "inf" { return driver_after(id, before, &strings(&st["infNames"]), None); }
    *CTL.lock().unwrap() = Some("");
    let r = wait_loop(&p, id, before, &st, start, on);
    *CTL.lock().unwrap() = None;
    r
}
fn wait_loop(p: &Value, id: &str, before: &[String], st: &Value, start: f64, on: Progress) -> Value {
    let exe = st["mode"] == "exe";
    let model = or(t(&p["model"]), || t(&p["name"]));
    let mut known = HashSet::from([n(&st["pid"]) as i64]);
    let t0 = Instant::now();
    let mut found: Option<(String, Instant, usize)> = None;
    let mut exited: Option<Instant> = None;
    let mut last = None;
    while t0.elapsed().as_secs() < 3600 {
        if ctl() == "cancel" { return json!({ "canceled": true }); }
        let (names, drivers) = if exe {
            let Some((procs, d)) = snapshot() else { nap(2000); continue }; // 读取失败时不改变状态，下次再试
            let mut n = track_tree(&mut known, &procs, start);
            let mut seen = HashSet::new();
            n.retain(|x| seen.insert(x.clone()));
            (n, d)
        } else { (vec![], drivers()) };
        let mut fresh: Vec<&Drv> = drivers.iter().filter(|d| !before.contains(&d.id) && match_score(&model, &d.name) > 0.0).collect();
        fresh.sort_by(|a, b| match_score(&model, &b.name).total_cmp(&match_score(&model, &a.name)));
        if let Some(f) = fresh.first() {
            let at = found.as_ref().filter(|x| x.2 == fresh.len()).map(|x| x.1).unwrap_or_else(Instant::now);
            found = Some((f.name.clone(), at, fresh.len()));
        }
        last = Some(drivers);
        if !ctl().is_empty() { break; }
        let el = t0.elapsed().as_secs();
        if exe {
            if names.is_empty() { exited.get_or_insert_with(Instant::now); } else { exited = None; }
            if found.as_ref().is_some_and(|x| names.is_empty() || x.1.elapsed().as_secs() > 20) || exited.is_some_and(|x| x.elapsed().as_secs() >= 60) { break; }
            on(match (&found, exited) {
                (Some(f), _) => json!({ "stage": "found", "running": names, "elapsed": el, "driverName": f.0 }),
                (_, Some(x)) => json!({ "stage": "register", "elapsed": el, "left": 60 - x.elapsed().as_secs().min(60) }),
                _ => json!({ "stage": "installer", "running": names, "elapsed": el }),
            });
            nap(2000);
        } else {
            if found.as_ref().is_some_and(|x| x.1.elapsed().as_secs() >= 5) { break; }
            on(found.as_ref().map(|f| json!({ "stage": "found", "elapsed": el, "driverName": f.0 })).unwrap_or_else(|| json!({ "stage": "manual", "elapsed": el })));
            nap(4000);
        }
    }
    match ctl() { "cancel" => json!({ "canceled": true }), "done" => driver_after(id, before, &[], None), _ => driver_after(id, before, &[], last) } // 「我已完成安装」时重新读一次
}

// ---------------- 驱动列表 ----------------
#[derive(Clone)]
pub struct Drv { pub name: String, pub id: String }
pub fn drivers() -> Vec<Drv> {
    if WIN {
        let r = ps("@(Get-PrinterDriver -ErrorAction SilentlyContinue | ForEach-Object { $_.Name }) | ConvertTo-Json -Compress", 60_000);
        return winps::parse_json(&r.stdout).iter().map(|x| Drv { name: t(x), id: t(x) }).collect();
    }
    let Some(b) = cups("lpinfo") else { return vec![] };
    run(&b, &["-m"], 120_000).out().lines().filter_map(|l| l.split_once(' ')).filter(|x| !x.0.is_empty()).map(|(i, x)| Drv { id: i.into(), name: x.trim().into() }).collect()
}
fn scored(model: &str, l: &[Drv], min: f64) -> Vec<(f64, Value)> {
    let mut v: Vec<(f64, Value)> = l.iter().map(|d| (match_score(model, &d.name), json!({ "name": d.name, "id": d.id }))).filter(|x| x.0 >= min).collect();
    by_score(&mut v);
    v
}
fn suggest(p: &Value) -> Option<String> { scored(&or(t(&p["model"]), || t(&p["name"])), &drivers(), 1.5).first().map(|x| t(&x.1["id"])) }
/// 给用户手动选择的驱动：型号相近的在前，再加上系统自带的通用驱动
pub fn choices(id: &str) -> Value {
    let Some(p) = found(id) else { return json!([]) };
    let all = drivers();
    let model = or(t(&p["model"]), || t(&p["name"]));
    let v = str_of(&p, "vendor").to_lowercase();
    let mut near: Vec<(f64, Value)> = all.iter().map(|d| (match_score(&model, &d.name) + if !v.is_empty() && d.name.to_lowercase().starts_with(&v) { 0.1 } else { 0.0 }, d)).filter(|x| x.0 > 0.0).map(|(k, d)| (k, json!({ "name": d.name, "id": d.id, "score": k }))).collect();
    by_score(&mut near);
    near.truncate(30);
    let mut out: Vec<Value> = near.into_iter().map(|x| x.1).collect();
    let re = if WIN { rx!(r"(?i)^Microsoft (PS|PCL6|XPS) Class Driver$|^Generic / Text Only$|^Microsoft IPP Class Driver$") } else { rx!(r"^drv:///sample\.drv/(generic|generpcl)\.ppd$|^everywhere$|^drv:///cupsfilters\.drv/pwgrast\.ppd$|Generic-PostScript_Printer-Postscript\.ppd|Generic-PCL_6_PCL_XL_Printer-pxlcolor\.ppd") };
    let more: Vec<Value> = all.iter().filter(|d| re.is_match(if WIN { &d.name } else { &d.id }) && !out.iter().any(|x| x["id"] == d.id)).map(|d| json!({ "name": d.name, "id": d.id, "generic": true })).collect();
    out.extend(more);
    json!(out)
}
/// 安装驱动后：找出新出现的、和打印机型号最匹配的驱动。list：已经读到的驱动列表（不传则重新读取）
pub fn driver_after(id: &str, before: &[String], inf: &[String], list: Option<Vec<Drv>>) -> Value {
    let Some(p) = found(id) else { return json!({ "error": "请重新扫描打印机" }) };
    let model = or(t(&p["model"]), || t(&p["name"]));
    if WIN && !inf.is_empty() {
        let v: Vec<Drv> = inf.iter().map(|x| Drv { name: x.clone(), id: x.clone() }).collect();
        if let Some(b) = scored(&model, &v, 1.5).first() { return json!({ "driver": b.1["id"] }); }
    }
    let all = list.unwrap_or_else(drivers);
    let fresh: Vec<Drv> = all.iter().filter(|d| !before.contains(&d.id)).cloned().collect();
    let best = scored(&model, &fresh, f64::MIN_POSITIVE).into_iter().next().or_else(|| scored(&model, &all, 1.5).into_iter().next()).map(|x| x.1).unwrap_or(json!({}));
    json!({ "driver": best["id"], "driverName": best["name"], "fresh": fresh.iter().map(|d| &d.id).collect::<Vec<_>>(), "all": all.iter().map(|d| json!({ "name": d.name, "id": d.id })).collect::<Vec<_>>() })
}

// ---------------- 添加打印机 ----------------
pub fn cups_name(x: &str) -> String {
    let r = rx!("[^A-Za-z0-9_.-]+").replace_all(x, "_").trim_matches('_').chars().take(120).collect::<String>();
    or(r, || "Printer".into())
}
/// options: { driver: auto | driverless | <驱动名 / PPD>, name }
pub fn add(id: &str, driver: &str, name: &str) -> Value {
    let Some(p) = found(id) else { return json!({ "error": "请重新扫描打印机" }) };
    let show = or(or(name.into(), || t(&p["name"])), || t(&p["ip"])).trim().to_string();
    let driver = if driver.is_empty() { "auto" } else { driver };
    if WIN { add_win(&p, &show, driver) } else { add_cups(&p, &show, driver) }
}
fn need_driver(p: &Value) -> Value { json!({ "needDriver": true, "reason": if yes(&p["driverless"]) { "免驱方式添加失败，也没有找到匹配的驱动" } else { "这台打印机不支持免驱打印，电脑上也没有匹配的驱动" } }) }
fn ipp_path(p: &Value) -> String { or(t(&p["ippPath"]), || "/ipp/print".into()) }
fn has_port(p: &Value, x: u16) -> bool { list_of(&p["ports"]).contains(&json!(x)) }

fn lpadmin(args: &[&str]) -> Value {
    let Some(bin) = cups("lpadmin") else { return json!({ "error": "没有找到 CUPS 打印服务（lpadmin）。请先安装 cups，例如：sudo apt install cups" }) };
    let mut r = run(&bin, args, 120_000);
    let err = |r: &Output| String::from_utf8_lossy(&r.stderr).into_owned();
    if r.code != 0 && rx!("(?i)forbidden|not authorized|权限|Unauthorized|lpadmin group").is_match(&err(&r)) {
        // 当前用户没有管理打印机的权限，改为请求管理员授权
        if MAC {
            let c = std::iter::once(bin.as_str()).chain(args.iter().copied()).map(|a| format!("'{}'", a.replace('\'', "'\\''"))).collect::<Vec<_>>().join(" ");
            r = run("/usr/bin/osascript", &["-e", &format!("do shell script {} with administrator privileges", json!(c))], 180_000);
            if r.code != 0 && err(&r).contains("-128") { return json!({ "canceled": true }); }
        } else {
            let Some(pk) = ["/usr/bin/pkexec", "/bin/pkexec"].into_iter().find(|x| Path::new(x).exists()) else { return json!({ "error": "没有权限管理打印机，也没有找到 pkexec。请把当前用户加入 lpadmin 组后重试" }) };
            r = run(pk, &[&[bin.as_str()], args].concat(), 180_000);
            if r.code == 126 { return json!({ "canceled": true }); }
        }
    }
    if r.code == 0 { return json!({ "ok": true }); }
    json!({ "error": or(or(err(&r), || r.out()).trim().to_string(), || "lpadmin 失败".into()) })
}
fn add_cups(p: &Value, show: &str, driver: &str) -> Value {
    let (q, host) = (cups_name(show), t(&p["ip"]));
    let loc = or(t(&p["location"]), || host.clone());
    let lp = |uri: &str, m: &str| lpadmin(&["-p", &q, "-E", "-D", show, "-L", &loc, "-o", "printer-is-shared=false", "-v", uri, "-m", m]);
    let ipp = format!("ipp://{host}{}", ipp_path(p));
    let auto = driver == "auto" || driver == "driverless";
    if auto && yes(&p["driverless"]) {
        let r = lp(&ipp, "everywhere");
        if yes(&r["ok"]) { return json!({ "ok": true, "name": show, "method": "免驱（AirPrint / IPP Everywhere）" }); }
        if yes(&r["canceled"]) || driver == "driverless" { return r; }
    }
    let Some(ppd) = (if auto { suggest(p) } else { Some(driver.to_string()) }) else { return need_driver(p) };
    let uri = if has_port(p, 9100) { format!("socket://{host}:9100") } else if has_port(p, 631) { ipp } else { format!("lpd://{host}/queue") };
    let r = lp(&uri, &ppd);
    if yes(&r["ok"]) { json!({ "ok": true, "name": show, "method": format!("驱动：{}", ppd.rsplit('/').next().unwrap()) }) } else { r }
}
fn add_win(p: &Value, show: &str, driver: &str) -> Value {
    let (q, host) = (psq(show), t(&p["ip"]));
    let auto = driver == "auto" || driver == "driverless";
    let fail = |r: &Value| if yes(&r["canceled"]) { json!({ "canceled": true }) } else { json!({ "error": or(t(&r["error"]), || "添加失败".into()) }) };
    if auto && yes(&p["driverless"]) {
        let r = ps_elevated(&format!("Add-Printer -Name {q} -IppURL {} -ErrorAction Stop; @{{ ok = $true }}", psq(&format!("http://{host}:631{}", ipp_path(p)))), 300_000);
        if yes(&r["ok"]) { return json!({ "ok": true, "name": show, "method": "免驱（Microsoft IPP 类驱动）" }); }
        if yes(&r["canceled"]) || driver == "driverless" { return fail(&r); }
    }
    let Some(drv) = (if auto { suggest(p) } else { Some(driver.to_string()) }) else { return need_driver(p) };
    let r = ps_elevated(&add_script(&drv, &host, show, has_port(p, 9100)), 300_000);
    if yes(&r["ok"]) { json!({ "ok": true, "name": show, "method": format!("驱动：{drv}") }) } else { fail(&r) }
}
pub fn add_script(drv: &str, host: &str, show: &str, raw: bool) -> String {
    let (d, port, h) = (psq(drv), psq(&format!("IP_{host}")), psq(host));
    let mk = if raw { format!("-PrinterHostAddress {h} -PortNumber 9100") } else { format!("-LprHostAddress {h} -LprQueueName 'lp'") };
    format!("
if (-not (Get-PrinterDriver -Name {d} -ErrorAction SilentlyContinue)) {{ Add-PrinterDriver -Name {d} -ErrorAction Stop }}
if (-not (Get-PrinterPort -Name {port} -ErrorAction SilentlyContinue)) {{
  Add-PrinterPort -Name {port} {mk} -ErrorAction Stop
}}
Add-Printer -Name {} -DriverName {d} -PortName {port} -ErrorAction Stop
@{{ ok = $true }}", psq(show))
}
