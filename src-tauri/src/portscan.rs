//! 端口服务探测：找出一台设备上开放的 TCP 端口，并识别端口上运行的服务
//! 识别顺序：服务主动发来的欢迎信息 → HTTP → TLS（HTTPS）→ PostgreSQL、远程桌面、SOCKS5、MQTT；都没有回应时按端口号推测
use crate::util::*;
use regex::Regex;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};
use std::io::{ErrorKind, Read, Write};
use std::net::{IpAddr, SocketAddr, TcpStream, ToSocketAddrs};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering::SeqCst};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

macro_rules! rx { ($s:expr) => {{ static R: LazyLock<Regex> = LazyLock::new(|| Regex::new($s).unwrap()); &*R }}; }

/// 常用端口和通常运行的服务
const KNOWN: &[(u16, &str)] = &[(21, "FTP"), (22, "SSH"), (23, "Telnet"), (25, "SMTP 邮件"), (53, "DNS"), (80, "HTTP"), (81, "HTTP"), (88, "Kerberos"), (102, "西门子 S7"), (110, "POP3 邮件"), (111, "RPC"), (135, "Windows RPC"),
    (139, "Windows 文件共享"), (143, "IMAP 邮件"), (389, "LDAP"), (443, "HTTPS"), (445, "Windows 文件共享"), (465, "SMTPS 邮件"), (502, "Modbus"), (515, "LPD 打印"), (548, "AFP 文件共享"), (554, "RTSP 视频"), (587, "SMTP 邮件"),
    (631, "IPP 打印"), (636, "LDAPS"), (873, "rsync"), (993, "IMAPS 邮件"), (995, "POP3S 邮件"), (1080, "SOCKS 代理"), (1194, "OpenVPN"), (1433, "SQL Server"), (1521, "Oracle 数据库"), (1723, "PPTP VPN"), (1880, "Node-RED"),
    (1883, "MQTT"), (2049, "NFS"), (2181, "ZooKeeper"), (2222, "SSH"), (2375, "Docker"), (2376, "Docker"), (2379, "etcd"), (3000, "网页服务"), (3001, "网页服务"), (3128, "HTTP 代理"), (3306, "MySQL"), (3389, "远程桌面 RDP"),
    (3690, "SVN"), (4000, "网页服务"), (4200, "Angular 开发服务"), (4848, "GlassFish"), (5000, "网页服务"), (5001, "网页服务"), (5005, "Java 调试"), (5173, "Vite 开发服务"), (5432, "PostgreSQL"), (5601, "Kibana"), (5666, "飞牛 fnOS"),
    (5672, "RabbitMQ"), (5678, "n8n"), (5900, "VNC"), (5901, "VNC"), (5984, "CouchDB"), (5985, "WinRM"), (6006, "网页服务"), (6379, "Redis"), (6443, "Kubernetes"), (7000, "网页服务"), (7001, "WebLogic"), (7474, "Neo4j"),
    (7860, "Gradio"), (7890, "代理"), (8000, "网页服务"), (8006, "Proxmox"), (8008, "网页服务"), (8009, "AJP"), (8080, "网页服务"), (8081, "网页服务"), (8083, "网页服务"), (8086, "InfluxDB"), (8088, "网页服务"), (8090, "网页服务"),
    (8096, "Jellyfin"), (8123, "Home Assistant"), (8161, "ActiveMQ"), (8188, "ComfyUI"), (8200, "Vault"), (8443, "HTTPS"), (8500, "Consul"), (8848, "Nacos"), (8883, "MQTT（加密）"), (8888, "网页服务"), (9000, "网页服务"),
    (9001, "网页服务"), (9090, "网页服务"), (9092, "Kafka"), (9100, "打印机"), (9200, "Elasticsearch"), (9300, "Elasticsearch"), (9443, "HTTPS"), (9999, "网页服务"), (10000, "Webmin"), (11211, "Memcached"), (11434, "Ollama"),
    (15672, "RabbitMQ 管理页面"), (25565, "Minecraft"), (27017, "MongoDB"), (32400, "Plex"), (50000, "网页服务"), (61616, "ActiveMQ")];
/// 只看能否连接、不发送任何内容的端口：打印机会把收到的内容直接打印出来，工业控制设备可能被意外的数据影响
const SILENT: &[u16] = &[102, 502, 515, 9100, 9101, 9102, 9103, 9104, 9105, 9106, 9107];
/// 开放的端口超过这个数量，多半是防火墙或代理软件（TUN 模式）在代替设备应答，不再继续扫描
const MAX_OPEN: usize = 300;

fn known(port: u16) -> &'static str { KNOWN.iter().find(|k| k.0 == port).map(|k| k.1).unwrap_or("") }

/// 端口写法：common（常用）、all（全部）或 80,443,8000-9000。常用端口排在最前面，先出结果
pub fn parse_ports(x: &str) -> Result<Vec<u16>, String> {
    let x = x.trim();
    if x == "common" { return Ok(KNOWN.iter().map(|k| k.0).collect()); }
    let mut set = HashSet::new();
    if x == "all" { set.extend(1..=65535u16); } else {
        let x = rx!(r"\s*[-–~～]\s*").replace_all(x, "-");
        for p in x.split([',', '，', '、', ';', '；', ' ']).filter(|p| !p.is_empty()) {
            let (a, b) = p.split_once('-').unwrap_or((p, p));
            let n = |s: &str| s.parse::<u16>().ok().filter(|n| *n > 0).ok_or(format!("端口「{p}」不正确，端口范围是 1–65535，例如 80,443,8000-9000"));
            let (a, b) = (n(a)?, n(b)?);
            set.extend(a.min(b)..=a.max(b));
        }
        if set.is_empty() { return Err("请输入要探测的端口，例如 80,443,8000-9000".into()); }
    }
    let mut v: Vec<u16> = set.into_iter().collect();
    v.sort_by_key(|p| (known(*p).is_empty(), *p));
    Ok(v)
}

/// 可以直接粘贴网址：去掉 http://、路径和端口，只留主机
pub fn parse_host(x: &str) -> Result<String, String> {
    let x = x.trim();
    let x = x.split_once("://").map(|p| p.1).unwrap_or(x);
    let x = x.split(['/', '?', '#']).next().unwrap_or("");
    let h = if let Some(r) = x.strip_prefix('[') { r.split(']').next().unwrap_or("") } else if x.matches(':').count() == 1 { x.split(':').next().unwrap_or("") } else { x };
    if h.is_empty() { return Err("请输入 IP 地址".into()); }
    let digits = h.bytes().all(|b| b.is_ascii_digit() || b == b'.');
    if !rx!(r"^[A-Za-z0-9._:%-]+$").is_match(h) || h.starts_with('-') || (digits && h.parse::<std::net::Ipv4Addr>().is_err()) { return Err("IP 地址格式不正确，例如 192.168.1.10".into()); }
    Ok(h.into())
}
fn is_lan(ip: &IpAddr) -> bool {
    match ip { IpAddr::V4(a) => a.is_private() || a.is_loopback() || a.is_link_local(), IpAddr::V6(a) => a.is_loopback() || (a.segments()[0] & 0xfe00) == 0xfc00 || (a.segments()[0] & 0xffc0) == 0xfe80 }
}

// ---------------- 识别服务 ----------------
#[derive(Default, Debug, PartialEq)]
pub struct Service { pub name: String, pub detail: String, pub url: String, pub sure: bool }
fn svc(name: &str, detail: impl Into<String>) -> Service { Service { name: name.into(), detail: detail.into(), sure: true, ..Default::default() } }

fn line(b: &[u8]) -> String {
    let x: String = String::from_utf8_lossy(b).trim_start().lines().next().unwrap_or("").chars().filter(|c| !c.is_control() && *c != '\u{fffd}').take(120).collect();
    x.trim().into()
}
/// 从收到的第一段数据判断是什么服务（HTTP 和 TLS 另外处理）
pub fn classify(b: &[u8], port: u16) -> Option<Service> {
    let l = line(b);
    let low = l.to_lowercase();
    let rest = |n: usize| l.get(n..).unwrap_or("").trim().to_string();
    if b.starts_with(b"SSH-") { return Some(svc("SSH", l.splitn(3, '-').nth(2).unwrap_or(""))); }
    if b.starts_with(b"RFB ") { return Some(svc("VNC", l)); }
    if b.starts_with(b"@RSYNCD:") { return Some(svc("rsync", rest(8))); }
    if b.starts_with(b"AMQP") { return Some(svc("RabbitMQ", "AMQP")); }
    if b.starts_with(b"+OK") { return Some(svc("POP3 邮件", rest(3))); }
    if b.starts_with(b"* OK") { return Some(svc("IMAP 邮件", rest(4))); }
    if b.starts_with(b"ERROR\r\n") { return Some(svc("Memcached", "")); }
    if ["-ERR", "-NOAUTH", "-DENIED"].iter().any(|x| b.starts_with(x.as_bytes())) { return Some(svc("Redis", if b.starts_with(b"-DENIED") { "保护模式，只允许本机连接" } else { "" })); }
    if b.starts_with(b"220") {
        let ftp = low.contains("ftp") || (port == 21 && !low.contains("smtp"));
        let mail = low.contains("smtp") || low.contains("mail") || [25, 465, 587].contains(&port);
        return Some(svc(if ftp { "FTP" } else if mail { "SMTP 邮件" } else { "FTP 或 SMTP" }, rest(3).trim_start_matches(['-', ' '])));
    }
    // MySQL 握手包：3 字节长度 + 序号 0 + 协议版本 10 + 版本号；不允许这台电脑连接时返回 0xff 错误包
    if b.len() > 6 && b[2] == 0 && b[3] == 0 && b[4] == 10 {
        let v = String::from_utf8_lossy(b[5..].split(|c| *c == 0).next().unwrap_or(&[])).into_owned();
        if v.starts_with(|c: char| c.is_ascii_digit()) { return Some(svc(if v.contains("MariaDB") { "MariaDB" } else { "MySQL" }, v)); }
    }
    if b.len() > 7 && b[3] == 0 && b[4] == 0xff && String::from_utf8_lossy(b).contains("not allowed to connect") { return Some(svc(if String::from_utf8_lossy(b).contains("MariaDB") { "MariaDB" } else { "MySQL" }, "不允许这台电脑连接")); }
    if b.len() > 2 && b[0] == 0xff && (0xfb..=0xfe).contains(&b[1]) { return Some(svc("Telnet", "")); }
    None
}
fn is_tls(b: &[u8]) -> bool { b.len() > 2 && (b[0] == 0x16 || b[0] == 0x15) && b[1] == 3 }

/// TLS 1.2 ClientHello：只用来判断对方是不是 TLS，不完成握手
pub fn client_hello() -> Vec<u8> {
    let ext: &[u8] = &[0, 10, 0, 8, 0, 6, 0, 29, 0, 23, 0, 24, 0, 11, 0, 2, 1, 0, 0, 13, 0, 14, 0, 12, 4, 3, 8, 4, 4, 1, 5, 3, 8, 5, 5, 1];
    let suites: &[u8] = &[0xc0, 0x2f, 0xc0, 0x2b, 0xc0, 0x30, 0xc0, 0x2c, 0xcc, 0xa8, 0xcc, 0xa9, 0xc0, 0x13, 0xc0, 0x14, 0, 0x9c, 0, 0x9d, 0, 0x2f, 0, 0x35];
    let len = |n: usize| (n as u16).to_be_bytes();
    let mut h = vec![3, 3];
    h.extend((0..32u8).map(|i| i.wrapping_mul(37).wrapping_add(now_ms() as u64 as u8))); // 随机数，不用于加密
    h.push(0);
    h.extend(len(suites.len())); h.extend(suites);
    h.extend([1, 0]);
    h.extend(len(ext.len())); h.extend(ext);
    let mut r = vec![0x16, 3, 1];
    r.extend(len(h.len() + 4)); r.extend([1, 0]); r.extend(len(h.len())); r.extend(h);
    r
}
/// 连接后发送 msg（可以为空），读取对方的第一段回应
fn talk(a: &SocketAddr, msg: &[u8], wait: u64) -> Vec<u8> {
    if STOP.load(SeqCst) { return vec![]; }
    let go = || -> std::io::Result<Vec<u8>> {
        let mut s = TcpStream::connect_timeout(a, Duration::from_millis(1500))?;
        s.set_read_timeout(Some(Duration::from_millis(wait)))?;
        s.set_write_timeout(Some(Duration::from_millis(1000)))?;
        s.write_all(msg)?;
        let mut b = vec![0; 2048];
        let n = s.read(&mut b)?;
        b.truncate(n);
        Ok(b)
    };
    go().unwrap_or_default()
}

/// 不复用连接（再次扫描时，旧连接可能已经被对方断开）；只在同一台设备内跟随跳转；设备的 HTTPS 证书大多是自签名的，这里只读取标题，不检查证书
static WEB: LazyLock<reqwest::blocking::Client> = LazyLock::new(|| {
    let same = reqwest::redirect::Policy::custom(|a| if a.previous().len() < 4 && a.previous().first().and_then(|u| u.host_str()) == a.url().host_str() { a.follow() } else { a.stop() });
    reqwest::blocking::Client::builder().no_proxy().pool_max_idle_per_host(0).danger_accept_invalid_certs(true).redirect(same).timeout(Duration::from_secs(4)).build().unwrap_or_default()
});
pub fn page_title(b: &[u8]) -> String {
    let text = match std::str::from_utf8(b) { Ok(x) => x.to_string(), Err(e) if e.valid_up_to() + 4 > b.len() => String::from_utf8_lossy(b).into_owned(), Err(_) => encoding_rs::GBK.decode(b).0.into_owned() };
    let t = rx!(r"(?is)<title[^>]*>(.*?)</title>").captures(&text).map(|c| c[1].to_string()).unwrap_or_default();
    let t = t.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&#39;", "'").replace("&nbsp;", " ").replace("&amp;", "&");
    t.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(100).collect()
}
fn web_url(scheme: &str, host: &str, port: u16) -> String {
    let h = if host.contains(':') { format!("[{host}]") } else { host.to_string() };
    format!("{scheme}://{h}{}", if (scheme, port) == ("http", 80) || (scheme, port) == ("https", 443) { String::new() } else { format!(":{port}") })
}
fn web(scheme: &str, host: &str, port: u16) -> Option<Service> {
    if STOP.load(SeqCst) { return None; }
    let url = web_url(scheme, host, port);
    let r = WEB.get(&url).header("User-Agent", "Mozilla/5.0 AiTools").send().ok()?;
    let code = r.status();
    let head = |k: &str| r.headers().get(k).map(|v| String::from_utf8_lossy(v.as_bytes()).chars().take(80).collect::<String>()).unwrap_or_default();
    let (server, auth, to) = (head("server"), head("www-authenticate"), head("location"));
    let mut b = vec![];
    let _ = r.take(256 * 1024).read_to_end(&mut b);
    let has = |x: &str| b.windows(x.len()).any(|w| w == x.as_bytes());
    if has("access MongoDB over HTTP") { return Some(svc("MongoDB", "")); }
    let mut d = vec![page_title(&b), server];
    if code.is_redirection() && !to.is_empty() { d.push(format!("跳转到 {to}")); }
    if code == 401 || !auth.is_empty() { d.push("需要登录".into()); } else if code.is_client_error() || code.is_server_error() { d.push(format!("状态码 {}", code.as_u16())); }
    d.retain(|x| !x.is_empty());
    let name = if has("You Know, for Search") { "Elasticsearch" } else if has("Ollama is running") { "Ollama" } else if scheme == "https" { "网页服务（HTTPS）" } else { "网页服务（HTTP）" };
    Some(Service { url, ..svc(name, d.join(" · ")) })
}

fn identify(host: &str, a: &SocketAddr) -> Service {
    let port = a.port();
    let guess = |detail: String| Service { name: if known(port).is_empty() { "未知服务".into() } else { known(port).into() }, detail, ..Default::default() };
    if SILENT.contains(&port) { return guess(String::new()); }
    let hello = talk(a, b"", 700);
    if let Some(s) = classify(&hello, port) { return s; }
    if !hello.is_empty() { return guess(line(&hello)); }
    let r = talk(a, format!("GET / HTTP/1.1\r\nHost: {host}\r\nUser-Agent: Mozilla/5.0 AiTools\r\nAccept: */*\r\nConnection: close\r\n\r\n").as_bytes(), 2000);
    let http = r.starts_with(b"HTTP/");
    if !http { if let Some(s) = classify(&r, port) { return s; } }
    // HTTPS 端口收到 HTTP 请求时，有的不回应，有的返回 400
    if (!http || r.get(9..12) == Some(b"400")) && (is_tls(&r) || is_tls(&talk(a, &client_hello(), 1500))) {
        return web("https", host, port).unwrap_or_else(|| Service { name: if known(port).is_empty() { "TLS 加密服务".into() } else { known(port).into() }, detail: "TLS 加密连接".into(), sure: known(port).is_empty(), url: String::new() });
    }
    if http { return web("http", host, port).unwrap_or_else(|| Service { url: web_url("http", host, port), ..svc("网页服务（HTTP）", "") }); }
    type Probe = (&'static str, &'static [u8], fn(&[u8]) -> bool);
    let probes: [Probe; 4] = [
        ("PostgreSQL", &[0, 0, 0, 8, 4, 210, 22, 47], |b| b == b"S" || b == b"N"),
        ("远程桌面 RDP", &[3, 0, 0, 19, 14, 224, 0, 0, 0, 0, 0, 1, 0, 8, 0, 3, 0, 0, 0], |b| b.starts_with(&[3, 0, 0]) && b.get(5) == Some(&0xd0)),
        ("SOCKS5 代理", &[5, 1, 0], |b| b.len() == 2 && b[0] == 5),
        ("MQTT", &[16, 15, 0, 4, b'M', b'Q', b'T', b'T', 4, 2, 0, 10, 0, 3, b'a', b'i', b't'], |b| b.starts_with(&[32, 2])),
    ];
    for (name, msg, ok) in probes { if ok(&talk(a, msg, 800)) { return svc(name, ""); } }
    guess(line(&r))
}

// ---------------- 扫描 ----------------
static STOP: AtomicBool = AtomicBool::new(false);
static URLS: Mutex<Vec<String>> = Mutex::new(vec![]); // 只允许打开扫描到的网页
pub fn cancel() { STOP.store(true, SeqCst); }
pub fn url_allowed(u: &str) -> bool { URLS.lock().unwrap().iter().any(|x| x == u) }

#[derive(PartialEq)]
enum Hit { Open, Closed, Timeout, Unreachable }
fn knock(a: &SocketAddr, ms: u64) -> Hit {
    for _ in 0..20 {
        match TcpStream::connect_timeout(a, Duration::from_millis(ms)) {
            // 连接本机时，系统分配的临时端口可能正好等于目标端口，变成自己连自己
            Ok(s) => return if s.local_addr().ok() == s.peer_addr().ok() { Hit::Closed } else { Hit::Open },
            // 连接数用完了，等一会儿再试
            Err(e) if matches!(e.raw_os_error(), Some(23 | 24 | 10024 | 10055)) || e.kind() == ErrorKind::AddrNotAvailable => std::thread::sleep(Duration::from_millis(100)),
            Err(e) => return match e.kind() {
                ErrorKind::TimedOut | ErrorKind::WouldBlock => Hit::Timeout,
                ErrorKind::HostUnreachable | ErrorKind::NetworkUnreachable => Hit::Unreachable,
                _ if cfg!(target_os = "macos") && e.raw_os_error() == Some(64) => Hit::Unreachable, // EHOSTDOWN
                _ => Hit::Closed,
            },
        }
    }
    Hit::Timeout
}

pub fn scan(o: &Value, on: Progress) -> Value {
    let (host, ports) = match parse_host(str_of(o, "host")).and_then(|h| Ok((h, parse_ports(str_of(o, "ports"))?))) { Ok(x) => x, Err(e) => return json!({ "error": e }) };
    let addrs: Vec<SocketAddr> = (host.as_str(), 0).to_socket_addrs().map(|i| i.collect()).unwrap_or_default();
    let Some(ip) = addrs.iter().find(|a| a.is_ipv4()).or(addrs.first()).copied() else { return json!({ "error": format!("找不到主机「{host}」，请检查名称，或者直接输入 IP 地址") }) };
    STOP.store(false, SeqCst);
    URLS.lock().unwrap().clear();
    crate::printers::raise_limit();
    // 局域网延迟低，可以更快；外网要等久一些，同时减少并发，避免占满路由器的连接数
    let lan = is_lan(&ip.ip());
    let (workers, wait) = if lan { (400, 400) } else { (256, 900) };
    let flood = AtomicBool::new(false);
    let (refused, unreach, last) = (AtomicUsize::new(0), AtomicUsize::new(0), Mutex::new(Instant::now()));
    let found: Mutex<BTreeMap<u16, Value>> = Mutex::new(BTreeMap::new());
    let t0 = Instant::now();
    let pass = |list: &[u16], workers: usize, wait: u64, base: f64, span: f64, again: bool| -> Vec<u16> {
        let (next, done, slow) = (AtomicUsize::new(0), AtomicUsize::new(0), Mutex::new(vec![]));
        std::thread::scope(|sc| {
            for _ in 0..workers.min(list.len()) {
                let _ = std::thread::Builder::new().stack_size(512 * 1024).spawn_scoped(sc, || loop {
                    let k = next.fetch_add(1, SeqCst);
                    if k >= list.len() || STOP.load(SeqCst) || flood.load(SeqCst) { break; }
                    let port = list[k];
                    let a = SocketAddr::new(ip.ip(), port);
                    let a = if let (SocketAddr::V6(mut x), SocketAddr::V6(y)) = (a, ip) { x.set_scope_id(y.scope_id()); SocketAddr::V6(x) } else { a };
                    match knock(&a, wait) {
                        Hit::Open => {
                            let wait_row = json!({ "port": port, "service": known(port), "pending": true });
                            { let mut f = found.lock().unwrap(); f.insert(port, wait_row.clone()); if f.len() > MAX_OPEN { flood.store(true, SeqCst); } }
                            if !flood.load(SeqCst) {
                                on(json!({ "row": wait_row }));
                                let s = identify(&host, &a);
                                if !s.url.is_empty() { URLS.lock().unwrap().push(s.url.clone()); }
                                let row = json!({ "port": port, "service": s.name, "detail": s.detail, "url": s.url, "sure": s.sure });
                                found.lock().unwrap().insert(port, row.clone());
                                on(json!({ "row": row }));
                            }
                        }
                        Hit::Closed => { refused.fetch_add(1, SeqCst); }
                        Hit::Unreachable => { unreach.fetch_add(1, SeqCst); }
                        Hit::Timeout => slow.lock().unwrap().push(port),
                    }
                    let d = done.fetch_add(1, SeqCst) + 1;
                    let mut l = last.lock().unwrap();
                    if l.elapsed().as_millis() > 150 || d == list.len() {
                        *l = Instant::now();
                        drop(l);
                        on(json!({ "pct": base + span * d as f64 / list.len() as f64, "done": d, "total": list.len(), "again": again }));
                    }
                });
            }
        });
        slow.into_inner().unwrap()
    };
    let slow = pass(&ports, workers, wait, 0.0, 95.0, false);
    // 没有回应的端口可能只是丢包：数量不多时全部再试一次，数量多时（被防火墙拦截）只重试常用端口
    let retry: Vec<u16> = if slow.len() <= 1000 { slow } else { slow.into_iter().filter(|p| !known(*p).is_empty()).collect() };
    if !retry.is_empty() && !STOP.load(SeqCst) && !flood.load(SeqCst) { pass(&retry, 128, wait * 3, 95.0, 5.0, true); }
    let canceled = STOP.load(SeqCst);
    let mut open: Vec<Value> = found.into_inner().unwrap().into_values().collect();
    for r in &mut open { if r["pending"] == json!(true) { r["pending"] = json!(false); r["sure"] = json!(false); if str_of(r, "service").is_empty() { r["service"] = json!("未知服务"); } } }
    if !canceled && open.is_empty() && refused.load(SeqCst) == 0 && unreach.load(SeqCst) * 10 >= ports.len() * 9 {
        let mac = cfg!(target_os = "macos") && lan && !ip.ip().is_loopback();
        return json!({ "error": format!("无法到达 {host}。请确认 IP 正确、设备已开机，并且和这台电脑的网络相通{}", if mac { "；如果确认没有问题，请在「系统设置 → 隐私与安全性 → 本地网络」中允许 AiTools 访问本地网络，再重新探测" } else { "" }), "unreachable": true });
    }
    // 被代替应答时，只有识别出服务的端口才可信
    let many = flood.load(SeqCst);
    if many { open.retain(|r| r["sure"] == json!(true)); }
    json!({ "host": host, "ip": ip.ip().to_string(), "total": ports.len(), "open": open, "many": many, "online": refused.load(SeqCst) > 0, "canceled": canceled, "ms": t0.elapsed().as_millis() as u64 })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn hosts() {
        for (a, b) in [("192.168.1.5", "192.168.1.5"), (" http://192.168.1.5:8080/x?y ", "192.168.1.5"), ("nas.local:5000", "nas.local"), ("[::1]:80", "::1"), ("fe80::1", "fe80::1")] { assert_eq!(parse_host(a).unwrap(), b); }
        for a in ["", "192.168.1", "192.168.1.256", "a b", "-x", "http://"] { assert!(parse_host(a).is_err(), "{a}"); }
    }
    #[test]
    fn ports() {
        assert_eq!(parse_ports("8000 - 8002，80、9").unwrap(), [80, 8000, 9, 8001, 8002]);
        let all = parse_ports("all").unwrap();
        assert_eq!((all.len(), all[0]), (65535, 21));
        assert_eq!(parse_ports("common").unwrap().iter().collect::<HashSet<_>>().len(), KNOWN.len());
        for a in ["", "0", "65536", "a", "80-", "1-2-3"] { assert!(parse_ports(a).is_err(), "{a}"); }
    }
    #[test]
    fn banners() {
        let f = |b: &[u8], p| classify(b, p).map(|s| (s.name, s.detail)).unwrap_or_default();
        let e = |a: &str, b: &str| (a.to_string(), b.to_string());
        assert_eq!(f(b"SSH-2.0-OpenSSH_9.6p1 Ubuntu-3\r\n", 2200), e("SSH", "OpenSSH_9.6p1 Ubuntu-3"));
        assert_eq!(f(b"J\0\0\0\x0a8.0.36\0abc", 13306), e("MySQL", "8.0.36"));
        assert_eq!(f(b"J\0\0\0\x0a5.5.5-10.11.6-MariaDB\0abc", 1), e("MariaDB", "5.5.5-10.11.6-MariaDB"));
        assert_eq!(f(b"220 (vsFTPd 3.0.5)\r\n", 2121), e("FTP", "(vsFTPd 3.0.5)"));
        assert_eq!(f(b"220 mx.example.com ESMTP Postfix\r\n", 25), e("SMTP 邮件", "mx.example.com ESMTP Postfix"));
        assert_eq!(f(b"-NOAUTH Authentication required.\r\n", 1), e("Redis", ""));
        assert_eq!(classify(b"hello", 1), None);
        assert_eq!(page_title("<html><TITLE id=a>\n 路由器 &amp; 管理 </title>".as_bytes()), "路由器 & 管理");
        assert_eq!(page_title(&encoding_rs::GBK.encode("<title>监控系统</title>").0), "监控系统");
    }
}
