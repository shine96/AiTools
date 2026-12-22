//! 硬件信息：CPU、内存、硬盘、显卡、显示器、网卡、电池、声卡等，具体到型号和参数
//! macOS：system_profiler + sysctl + ioreg；Windows：每一类单独运行一段 PowerShell；Linux：/sys、/proc 和常见命令
//! 返回：[{ id, title, items: [{ title, subtitle, props: [[名称, 值], ...] }] }]
//! 三个平台的整理代码都与平台无关，便于在任何系统上测试
#![allow(dead_code)]
use crate::util::*;
use regex::Regex;
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::LazyLock;

static TABLES: LazyLock<Value> = LazyLock::new(|| serde_json::from_str(include_str!("../assets/hw_tables.json")).unwrap());
fn table(t: &str, k: &str) -> String { TABLES[t][k].as_str().unwrap_or("").into() }
macro_rules! rx { ($s:expr) => {{ static R: LazyLock<Regex> = LazyLock::new(|| Regex::new($s).unwrap()); &*R }}; }

// ---------------- 通用格式化 ----------------
/// 等同 JS 的 String(v)，null 为空字符串
pub fn t(v: &Value) -> String {
    match v { Value::Null => String::new(), Value::String(x) => x.clone(), Value::Number(n) => n.as_f64().filter(|_| !n.is_i64() && !n.is_u64()).map(|f| f.to_string()).unwrap_or_else(|| n.to_string()), v => v.to_string() }
}
/// 等同 JS 的 Number(v) || 0
pub fn n(v: &Value) -> f64 { match v { Value::Number(x) => x.as_f64().unwrap_or(0.0), Value::String(x) => x.trim().parse().unwrap_or(0.0), Value::Bool(b) => *b as u8 as f64, _ => 0.0 } }
pub fn clean(x: &str) -> String { x.split_whitespace().collect::<Vec<_>>().join(" ") }
fn ct(v: &Value) -> String { clean(&t(v)) }
fn truthy(v: &Value) -> bool { match v { Value::Null => false, Value::Bool(b) => *b, Value::Number(x) => x.as_f64() != Some(0.0), Value::String(x) => !x.is_empty(), _ => true } }
/// 第一个非空的值
fn or(xs: &[String]) -> String { xs.iter().find(|x| !x.is_empty()).cloned().unwrap_or_default() }
fn join(xs: &[String], sep: &str) -> String { xs.iter().filter(|x| !x.is_empty()).cloned().collect::<Vec<_>>().join(sep) }
fn suf(x: String, u: &str) -> String { if x.is_empty() { x } else { x + u } }
/// 硬盘容量按厂商口径（1000 进制），内存按 1024 进制
pub fn disk_size(b: f64) -> String {
    if b <= 0.0 { return String::new(); }
    let u = ["B", "KB", "MB", "GB", "TB", "PB"];
    let (mut v, mut i) = (b, 0);
    while v >= 1000.0 && i < 5 { v /= 1000.0; i += 1; }
    let r = if v >= 100.0 { fixed(v, 0) } else if v >= 10.0 { fixed(v, 1) } else { fixed(v, 2) };
    format!("{} {}", rx!(r"\.0+$").replace(&r, ""), u[i])
}
/// 等同 JS 的 toFixed：按精确的二进制值舍入，恰好一半时向上（Rust 是取偶数）
pub fn fixed(v: f64, d: usize) -> String {
    let tie = format!("{v:.60}").split_once('.').is_some_and(|(_, f)| f[d..].starts_with('5') && f[d + 1..].bytes().all(|b| b == b'0'));
    let p = 10f64.powi(d as i32);
    if tie { format!("{:.d$}", (v * p + 0.5).floor() / p) } else { format!("{v:.d$}") }
}
fn mem_size(b: f64) -> String {
    if b <= 0.0 { return String::new(); }
    let g = b / 1073741824.0;
    if g >= 1.0 { format!("{} GB", if g.fract() == 0.0 { g.to_string() } else { fixed(g, 1) }) } else { format!("{} MB", (b / 1048576.0).round()) }
}
fn yes_no(v: &Value) -> String { if v.is_null() { String::new() } else if rx!("(?i)^(yes|true|1|spdisplays_yes|spdisplays_supported|attrib_on)$").is_match(&t(v)) { "是".into() } else { "否".into() } }
fn yes_if(v: &Value) -> String { if truthy(v) { yes_no(v) } else { String::new() } }
fn inch(x: f64) -> String { if x > 0.0 { format!("{} 英寸", fixed(x, 1).trim_end_matches(".0")) } else { String::new() } }
fn pct(a: f64, b: f64) -> String { if a > 0.0 && b > 0.0 { format!("{}%", (a / b * 100.0 + 0.5).floor()) } else { String::new() } }

/// 去掉空值 / 占位字符串
fn props(v: Vec<(&str, String)>) -> Value {
    json!(v.into_iter().map(|(k, v)| (k, clean(&v))).filter(|(_, v)| !v.is_empty() && !rx!(r"(?i)^(unknown|default string|to be filled by o\.e\.m\.|none|n/a|0x0+|-)$").is_match(v)).map(|(k, v)| json!([k, v])).collect::<Vec<_>>())
}
fn item(title: String, sub: String, p: Vec<(&str, String)>) -> Value { json!({ "title": title, "subtitle": sub, "props": props(p) }) }
fn cat(id: &str, title: &str, items: Vec<Value>) -> Value { json!({ "id": id, "title": title, "items": items }) }
/// JSON 里可能是单个对象、数组或 null
fn arr(v: &Value) -> Vec<Value> { match v { Value::Null => vec![], Value::Array(a) => a.clone(), v => vec![v.clone()] } }
fn ok_status(v: &Value, good: &str) -> String { if v.as_str() == Some(good) { "正常".into() } else { t(v) } }

// ---------------- EDID（显示器自带的身份信息） ----------------
#[derive(Default)]
struct Edid { code: String, vendor: String, product: String, w: u8, h: u8, inches: f64, year: u32, week: u8, name: String, serial: String }
fn edid(hex: &str) -> Option<Edid> {
    let h: String = hex.trim_start_matches("0x").chars().filter(|c| c.is_ascii_hexdigit()).collect::<String>().to_lowercase();
    if h.len() < 256 || !h.starts_with("00ffffffffffff00") { return None; }
    let b: Vec<u8> = (0..h.len() / 2).map(|i| u8::from_str_radix(&h[i * 2..i * 2 + 2], 16).unwrap_or(0)).collect();
    let id = (b[8] as u16) << 8 | b[9] as u16;
    let code: String = [10, 5, 0].iter().map(|s| (((id >> s) & 31) as u8 + 64) as char).collect();
    let mut o = Edid { vendor: or(&[table("PNP_VENDORS", &code), code.clone()]), code, product: format!("{:04X}", (b[11] as u16) << 8 | b[10] as u16), ..Default::default() };
    if b[21] > 0 && b[22] > 0 { o.w = b[21]; o.h = b[22]; o.inches = (b[21] as f64).hypot(b[22] as f64) / 2.54; }
    if b[17] > 0 { o.year = b[17] as u32 + 1990; o.week = b[16]; }
    for off in [54, 72, 90, 108] {
        if b[off] != 0 || b[off + 1] != 0 { continue; }
        let text = || b[off + 5..off + 18].iter().take_while(|c| **c != 0x0a).map(|c| *c as char).collect::<String>().trim().to_string();
        match b[off + 3] { 0xfc => o.name = text(), 0xff => o.serial = text(), _ => {} }
    }
    Some(o)
}
impl Edid {
    fn phys(&self) -> String { if self.w > 0 { format!("{} × {} 厘米", self.w, self.h) } else { String::new() } }
}

// ---------------- 并行采集 ----------------
type Task<'a> = (String, Box<dyn Fn() -> Value + Send + Sync + 'a>);
fn gather(tasks: Vec<Task>, on: Progress) -> Value {
    let (done, total) = (AtomicUsize::new(0), tasks.len());
    let r: Vec<(String, Value)> = std::thread::scope(|sc| {
        let hs: Vec<_> = tasks.iter().map(|(k, f)| { let done = &done; sc.spawn(move || {
            let v = f();
            on(json!({ "done": done.fetch_add(1, Ordering::SeqCst) + 1, "total": total, "current": k.trim_start_matches("sp:SP").trim_end_matches("DataType") }));
            (k.clone(), v)
        }) }).collect();
        hs.into_iter().filter_map(|h| h.join().ok()).collect()
    });
    Value::Object(r.into_iter().collect::<Map<_, _>>())
}
fn cmd(c: &str, a: &[&str], ms: u64) -> Value { json!(run_env(c, a, ms, &[("LC_ALL", "C")]).out()) }

pub fn collect(on: Progress, displays: &[Value]) -> Value {
    let cats = if cfg!(windows) { collect_win(on, displays) } else if cfg!(target_os = "linux") { collect_linux(on, displays) } else { build_mac(&collect_mac(on)) };
    Value::Array(cats.into_iter().filter(|c| c["items"].as_array().is_some_and(|a| !a.is_empty())).collect())
}

// ---------------- macOS ----------------
const SP_TYPES: &[&str] = &["SPHardwareDataType", "SPMemoryDataType", "SPDisplaysDataType", "SPNVMeDataType", "SPSerialATADataType", "SPStorageDataType",
    "SPNetworkDataType", "SPEthernetDataType", "SPAirPortDataType", "SPBluetoothDataType", "SPPowerDataType", "SPAudioDataType"];
/// system_profiler 的枚举值（如 spdisplays_internal）转成可读文字
fn word(v: &Value) -> String {
    let x = t(v);
    let k = table("SP_WORDS", &x);
    if !k.is_empty() { return k; }
    rx!("^(spdisplays|sppci|spairport|spethernet|coreaudio_device_type|coreaudio|sppower|spnvme)_").replace(&x, "").replace('_', " ")
}
pub fn collect_mac(on: Progress) -> Value {
    let mut tasks: Vec<Task> = SP_TYPES.iter().map(|ty| -> Task { (format!("sp:{ty}"), Box::new(move || {
        serde_json::from_slice::<Value>(&run("/usr/sbin/system_profiler", &["-json", "-detailLevel", "full", ty], 90_000).stdout).map(|v| v[*ty].clone()).unwrap_or(json!([]))
    })) }).collect();
    tasks.push(("sysctl".into(), Box::new(|| {
        let o = run("/usr/sbin/sysctl", &["machdep.cpu.brand_string", "hw.physicalcpu", "hw.logicalcpu", "hw.perflevel0.physicalcpu", "hw.perflevel1.physicalcpu", "hw.l1dcachesize", "hw.l2cachesize", "hw.l3cachesize",
            "hw.cpufrequency_max", "hw.cpufrequency", "hw.memsize", "machdep.cpu.leaf7_features"], 60_000).out();
        json!(kv(&o))
    })));
    tasks.push(("ioreg".into(), Box::new(|| cmd("/usr/sbin/ioreg", &["-rn", "AppleSmartBattery"], 60_000))));
    tasks.push(("sw_vers".into(), Box::new(|| cmd("/usr/bin/sw_vers", &[], 60_000))));
    gather(tasks, on)
}
fn kv(x: &str) -> Map<String, Value> { x.lines().filter_map(|l| l.split_once(':').filter(|p| !p.0.is_empty())).map(|(k, v)| (k.trim().to_string(), json!(v.trim()))).collect() }

pub fn build_mac(d: &Value) -> Vec<Value> {
    let g = |ty: &str| arr(&d[format!("sp:{ty}")]);
    let first = |ty: &str| g(ty).into_iter().next().unwrap_or(json!({}));
    let hw = first("SPHardwareDataType");
    let sc = &d["sysctl"];
    let sw = kv(d["sw_vers"].as_str().unwrap_or(""));
    let arm = std::env::consts::ARCH == "aarch64";
    let mut cats = vec![];
    let lock = t(&hw["activation_lock_status"]);
    cats.push(cat("system", "设备", vec![item(or(&[t(&hw["machine_name"]), "Mac".into()]), t(&hw["machine_model"]), vec![
        ("型号标识", t(&hw["machine_model"])), ("型号编号", t(&hw["model_number"])), ("芯片", t(&hw["chip_type"])), ("序列号", t(&hw["serial_number"])),
        ("系统版本", format!("macOS {} ({})", sw.get("ProductVersion").map(t).unwrap_or_default(), sw.get("BuildVersion").map(t).unwrap_or_default())),
        ("固件版本", t(&hw["boot_rom_version"])), ("系统固件", t(&hw["os_loader_version"])),
        ("激活锁", if lock.is_empty() { lock } else if lock.contains("enabled") { "已启用".into() } else { "未启用".into() })])]));

    // CPU
    let brand = or(&[t(&sc["machdep.cpu.brand_string"]), t(&hw["chip_type"]), t(&hw["cpu_type"])]);
    let procs = t(&hw["number_processors"]);
    let m = rx!(r"proc (\d+):(\d+):(\d+)").captures(&procs); // Apple 芯片：总核心:性能核:能效核
    let e1 = t(&sc["hw.perflevel1.physicalcpu"]);
    let p_cores = m.as_ref().map(|m| m[2].to_string()).unwrap_or_else(|| if e1.is_empty() { String::new() } else { t(&sc["hw.perflevel0.physicalcpu"]) });
    let e_cores = m.as_ref().map(|m| m[3].to_string()).unwrap_or(e1);
    let freq = [n(&sc["hw.cpufrequency_max"]), n(&sc["hw.cpufrequency"])].into_iter().find(|x| *x > 0.0).unwrap_or(0.0);
    let kb = |v: &Value| { let x = n(v); if x == 0.0 { String::new() } else if x >= 1048576.0 { format!("{} MB", x / 1048576.0) } else { format!("{} KB", x / 1024.0) } };
    let leaf7 = t(&sc["machdep.cpu.leaf7_features"]);
    let cpu_type = t(&hw["cpu_type"]);
    cats.push(cat("cpu", "处理器", vec![item(brand.clone(), if cpu_type != brand { cpu_type } else { String::new() }, vec![
        ("架构", if arm { "Apple 芯片（arm64）" } else { "Intel（x86_64）" }.into()),
        ("物理核心", or(&[t(&sc["hw.physicalcpu"]), m.as_ref().map(|m| m[1].to_string()).unwrap_or(procs.clone())])), ("逻辑处理器（线程）", t(&sc["hw.logicalcpu"])),
        ("性能核心", if e_cores.is_empty() { String::new() } else { p_cores }), ("能效核心", e_cores),
        ("主频", or(&[t(&hw["current_processor_speed"]), if freq > 0.0 { format!("{} GHz", fixed(freq / 1e9, 2)) } else { String::new() }])),
        ("处理器数量", t(&hw["packages"])), ("超线程", word(&hw["platform_cpu_htt"])), ("一级数据缓存", kb(&sc["hw.l1dcachesize"])),
        ("二级缓存", or(&[suf(t(&hw["l2_cache_core"]), "（每核心）"), kb(&sc["hw.l2cachesize"])])), ("三级缓存", or(&[t(&hw["l3_cache"]), kb(&sc["hw.l3cachesize"])])),
        ("指令集", if leaf7.contains("AVX2") { format!("SSE4.2, AVX, AVX2{}", if leaf7.contains("AVX512") { ", AVX-512" } else { "" }) } else if arm { "ARMv8 / NEON".into() } else { String::new() })])]));

    // 内存
    let root = first("SPMemoryDataType");
    let dimms = arr(&root["_items"]);
    let total = mem_size(n(&sc["hw.memsize"]));
    let d0 = dimms.first().map(|x| t(&x["dimm_type"])).unwrap_or_default();
    let mut items = vec![item(format!("{total} {}", if dimms.is_empty() { t(&root["dimm_type"]) } else { d0.clone() }), "总内存".into(), vec![
        ("总容量", total.clone()), ("类型", or(&[t(&root["dimm_type"]), d0])), ("制造商", t(&root["dimm_manufacturer"])), ("插槽数", if dimms.is_empty() { String::new() } else { dimms.len().to_string() }),
        ("可升级", yes_if(&root["is_memory_upgradeable"])), ("ECC", word(&root["global_ecc_state"]))])];
    for x in &dimms {
        let f = |k: &str| Some(t(&x[k])).filter(|v| v != "-").unwrap_or_default();
        items.push(item(t(&x["_name"]), join(&[f("dimm_manufacturer"), f("dimm_part_number")], " "), vec![("容量", t(&x["dimm_size"])), ("类型", t(&x["dimm_type"])), ("频率", t(&x["dimm_speed"])),
            ("制造商", t(&x["dimm_manufacturer"])), ("型号", t(&x["dimm_part_number"])), ("序列号", t(&x["dimm_serial_number"])), ("状态", ok_status(&x["dimm_status"], "ok"))]));
    }
    cats.push(cat("memory", "内存", items));

    // 显卡 + 显示器
    let (mut gpus, mut mons) = (vec![], vec![]);
    for x in g("SPDisplaysDataType") {
        gpus.push(item(or(&[t(&x["sppci_model"]), t(&x["_name"])]), word(&x["spdisplays_vendor"]), vec![("厂商", word(&x["spdisplays_vendor"])), ("类型", word(&x["sppci_bus"])), ("GPU 核心数", t(&x["sppci_cores"])),
            ("显存", or(&[t(&x["spdisplays_vram"]), t(&x["_spdisplays_vram"]), suf(t(&x["spdisplays_vram_shared"]), "（共享）"), if x["sppci_bus"] == "spdisplays_builtin" { "与内存共享".into() } else { String::new() }])),
            ("PCIe 通道", t(&x["spdisplays_pcie_width"])), ("Metal", or(&[word(&x["spdisplays_mtlgpufamilysupport"]), word(&x["spdisplays_metal"])])), ("设备 ID", t(&x["spdisplays_device-id"])),
            ("修订版本", t(&x["spdisplays_revision-id"])), ("VBIOS 版本", t(&x["spdisplays_vbios-version"])), ("自动切换显卡", yes_if(&x["spdisplays_automatic_graphics_switching"]))]));
        for v in arr(&x["spdisplays_ndrvs"]) {
            let e = edid(v["_spdisplays_edid"].as_str().unwrap_or("")).unwrap_or_default();
            let nm = t(&v["_name"]);
            let title = if !e.name.is_empty() && e.name != nm { format!("{nm}（{}）", e.name) } else { nm };
            let depth = t(&v["spdisplays_depth"]);
            let ty = word(&v["spdisplays_display_type"]);
            let yr = t(&v["_spdisplays_display-year"]);
            mons.push(item(title, join(&[e.vendor.clone(), ty.clone()], " · "), vec![("厂商", or(&[e.vendor.clone(), t(&v["_spdisplays_display-vendor-id"])])), ("屏幕尺寸", inch(e.inches)), ("物理尺寸", e.phys()),
                ("面板分辨率", or(&[t(&v["_spdisplays_pixels"]), word(&v["spdisplays_pixelresolution"])])), ("当前显示", t(&v["_spdisplays_resolution"])), ("类型", ty),
                ("连接方式", word(&v["spdisplays_connection_type"])), ("连接到", t(&x["sppci_model"])), ("DisplayPort 带宽", ct(&v["_spdisplays_displayport_device"]["spdisplays_displayport_current_bandwidth"])),
                ("色深", if depth.contains("Thirty") { "10 位（30 位色）" } else if depth.contains("Twenty") { "8 位（24 位色）" } else { "" }.into()), ("主显示器", yes_if(&v["spdisplays_main"])), ("自动亮度", yes_if(&v["spdisplays_ambient_brightness"])),
                ("生产日期", if !yr.is_empty() { format!("{yr} 年第 {} 周", t(&v["_spdisplays_display-week"])) } else if e.year > 0 { format!("{} 年第 {} 周", e.year, e.week) } else { String::new() }),
                ("产品 ID", or(&[t(&v["_spdisplays_display-product-id"]), e.product])), ("序列号", e.serial)]));
        }
    }
    cats.push(cat("gpu", "显卡", gpus));
    cats.push(cat("display", "显示器", mons));

    // 硬盘：物理硬盘 + 卷
    let stor = g("SPStorageDataType");
    let vol_text = |name: &str| stor.iter().filter(|v| v["physical_drive"]["device_name"].as_str() == Some(name) && { let m = str_of(v, "mount_point"); m == "/System/Volumes/Data" || m.starts_with("/Volumes/") })
        .map(|v| format!("{}：可用 {} / {}（{}）", t(&v["_name"]), disk_size(n(&v["free_space_in_bytes"])), disk_size(n(&v["size_in_bytes"])), t(&v["file_system"]))).collect::<Vec<_>>().join("；");
    let (mut disks, mut seen) = (vec![], HashSet::new());
    for ctrl in g("SPNVMeDataType").into_iter().chain(g("SPSerialATADataType")) {
        for x in arr(&ctrl["_items"]) {
            let name = or(&[t(&x["device_model"]), t(&x["_name"])]);
            seen.insert(name.clone());
            let size = or(&[disk_size(n(&x["size_in_bytes"])), t(&x["size"])]);
            let lw = t(&x["spnvme_linkwidth"]);
            let trim = if truthy(&x["spnvme_trim_support"]) { &x["spnvme_trim_support"] } else { &x["spsata_trim_support"] };
            disks.push(item(name.clone(), size.clone(), vec![("容量", size), ("接口", if lw.is_empty() { t(&ctrl["_name"]) } else { format!("NVMe · PCIe {} {lw}", t(&x["spnvme_linkspeed"])) }),
                ("类型", or(&[t(&x["spsata_medium_type"]), if !lw.is_empty() || name.to_uppercase().contains("SSD") { "SSD".into() } else { String::new() }])), ("固件版本", t(&x["device_revision"])), ("序列号", t(&x["device_serial"])),
                ("SMART 状态", ok_status(&x["smart_status"], "Verified")), ("TRIM", yes_if(trim).replace('是', "支持").replace('否', "不支持")), ("可移除", yes_no(&x["removable_media"])), ("卷", vol_text(&name))]));
        }
    }
    // 其它（USB / 雷雳外接硬盘等）只能从卷信息里看到的物理硬盘
    for v in &stor {
        let pd = &v["physical_drive"];
        let name = t(&pd["device_name"]);
        if name.is_empty() || !seen.insert(name.clone()) { continue; }
        let inner: String = if pd["is_internal_disk"] == "yes" { "内置" } else { "外接" }.into();
        disks.push(item(name.clone(), inner.clone(), vec![("接口", t(&pd["protocol"])), ("类型", match str_of(pd, "medium_type") { "ssd" => "SSD".into(), "rotational" => "机械硬盘".into(), x => x.to_string() }),
            ("位置", inner), ("SMART 状态", ok_status(&pd["smart_status"], "Verified")), ("卷", vol_text(&name))]));
    }
    cats.push(cat("disk", "硬盘", disks));

    // 网卡
    let by_if: HashMap<String, Value> = g("SPNetworkDataType").into_iter().map(|x| (t(&x["interface"]), x)).collect();
    let ips = |i: &str| by_if.get(i).map(|x| strings(&x["ip_address"]).join(", ")).unwrap_or_default();
    let mut nets = vec![];
    for root in g("SPAirPortDataType") {
        for a in arr(&root["spairport_airport_interfaces"]) {
            if !truthy(&a["spairport_wireless_card_type"]) && !truthy(&a["spairport_supported_phymodes"]) { continue; }
            let cur = &a["spairport_current_network_information"];
            let card = t(&a["spairport_wireless_card_type"]);
            let vid = rx!(r"(?i)\((0x[0-9A-F]+),\s*(0x[0-9A-F]+)\)").captures(&card);
            let vendor = match vid.as_ref().map(|c| c[1].to_uppercase()).as_deref() { Some("0X14E4") => "Broadcom", Some("0X8086") => "Intel", Some("0X106B") => "Apple", _ => "" };
            let fw = t(&a["spairport_wireless_firmware_version"]);
            let fw = rx!(r"(?i)^.*version\s+").replace(&fw, "").into_owned();
            nets.push(item(format!("Wi-Fi{}", if vendor.is_empty() { String::new() } else { format!("（{vendor}）") }), t(&a["_name"]), vec![("类型", "无线网卡".into()),
                ("芯片", if vendor.is_empty() { card.trim_start_matches("spairport_wireless_card_type_").into() } else { format!("{vendor} {}", vid.map(|c| c[2].to_string()).unwrap_or_default()) }),
                ("支持协议", t(&a["spairport_supported_phymodes"])), ("状态", word(&a["spairport_status_information"])), ("当前协议", t(&cur["spairport_network_phymode"])), ("当前信道", t(&cur["spairport_network_channel"])),
                ("连接速率", if truthy(&cur["spairport_network_rate"]) { t(&cur["spairport_network_rate"]) + " Mbps" } else { String::new() }), ("信号 / 噪声", t(&cur["spairport_signal_noise"])),
                ("MAC 地址", t(&a["spairport_wireless_mac_address"])), ("IP 地址", ips(&t(&a["_name"]))), ("固件版本", rx!(r"(?i)\s+FWID.*$").replace(&fw, "").into()), ("国家 / 地区代码", t(&a["spairport_wireless_country_code"]))]));
        }
    }
    for e in g("SPEthernetDataType") {
        let nm = t(&e["_name"]);
        if nm.contains("T2 Controller") || nm.contains("iBridge") { continue; } // 内部通信用的虚拟网卡
        let bsd = t(&e["spethernet_BSD_Device_Name"]);
        let sp = t(&e["spethernet_max_link_speed"]).trim_start_matches("ethernet_speed_").to_string();
        let sn: f64 = sp.parse().unwrap_or(0.0);
        nets.push(item(or(&[t(&e["spethernet_product_name"]), nm]), bsd.clone(), vec![("类型", "有线网卡".into()), ("厂商", t(&e["spethernet_vendor_name"])), ("接口", word(&e["spethernet_bus"])),
            ("最大速率", if sp.is_empty() { sp } else if sn >= 1000.0 { format!("{} Gbps", sn / 1000.0) } else { sp + " Mbps" }), ("当前链路", by_if.get(&bsd).map(|x| t(&x["Ethernet"]["MediaSubType"])).unwrap_or_default()),
            ("MAC 地址", t(&e["spethernet_mac_address"])), ("IP 地址", ips(&bsd)), ("驱动", t(&e["spethernet_driver"])), ("厂商 ID", t(&e["spethernet_vendor-id"])), ("产品 ID", t(&e["spethernet_product-id"]))]));
    }
    let bt = first("SPBluetoothDataType")["controller_properties"].clone();
    if truthy(&bt) {
        nets.push(item("蓝牙".into(), t(&bt["controller_chipset"]), vec![("类型", "蓝牙".into()), ("芯片", t(&bt["controller_chipset"])), ("厂商", t(&bt["controller_vendorID"])), ("固件版本", t(&bt["controller_firmwareVersion"])),
            ("状态", word(&bt["controller_state"])), ("传输方式", t(&bt["controller_transport"])), ("地址", t(&bt["controller_address"]))]));
    }
    cats.push(cat("network", "网卡", nets));

    // 电池
    if let Some(b) = g("SPPowerDataType").into_iter().find(|x| x["_name"] == "spbattery_information") {
        let (ch, hl, mi) = (&b["sppower_battery_charge_info"], &b["sppower_battery_health_info"], &b["sppower_battery_model_info"]);
        let io = d["ioreg"].as_str().unwrap_or("");
        let num = |k: &str| Regex::new(&format!("\"{k}\" = (\\d+)")).unwrap().captures(io).and_then(|c| c[1].parse::<f64>().ok()).unwrap_or(0.0);
        let design = num("DesignCapacity");
        let full = [num("AppleRawMaxCapacity"), num("NominalChargeCapacity"), n(&ch["sppower_battery_max_capacity"])].into_iter().find(|x| *x > 0.0).unwrap_or(0.0);
        let health = t(&hl["sppower_battery_health"]);
        let mah = |x: f64| if x > 0.0 { format!("{x} mAh") } else { String::new() };
        cats.push(cat("battery", "电池", vec![item(or(&[join(&[t(&mi["sppower_battery_manufacturer"]), t(&mi["sppower_battery_device_name"])], " "), "电池".into()]), if health == "Good" { "健康".into() } else { health.clone() }, vec![
            ("当前电量", suf(t(&ch["sppower_battery_state_of_charge"]), "%")), ("健康状况", if health == "Good" { "良好".into() } else { health }),
            ("最大容量", or(&[t(&hl["sppower_battery_health_maximum_capacity"]), pct(full, design)])), ("设计容量", mah(design)), ("满充容量", mah(full)), ("循环次数", t(&hl["sppower_battery_cycle_count"])),
            ("正在充电", yes_if(&ch["sppower_battery_is_charging"])), ("制造商", t(&mi["sppower_battery_manufacturer"])), ("型号", t(&mi["sppower_battery_device_name"])), ("固件版本", t(&mi["sppower_battery_firmware_version"])), ("序列号", t(&mi["sppower_battery_serial_number"]))])]));
    }
    // 声音
    let audio = g("SPAudioDataType").iter().flat_map(|r| arr(&r["_items"])).map(|a| {
        let rate = n(&a["coreaudio_device_srate"]);
        let yes = |k: &str| if truthy(&a[k]) { "是".to_string() } else { String::new() };
        item(t(&a["_name"]), word(&a["coreaudio_device_transport"]), vec![("制造商", t(&a["coreaudio_device_manufacturer"])), ("连接方式", word(&a["coreaudio_device_transport"])), ("输入声道", t(&a["coreaudio_device_input"])),
            ("输出声道", t(&a["coreaudio_device_output"])), ("采样率", if rate > 0.0 { format!("{} kHz", rate / 1000.0) } else { String::new() }), ("默认输入", yes("coreaudio_default_audio_input_device")), ("默认输出", yes("coreaudio_default_audio_output_device"))])
    }).collect();
    cats.push(cat("audio", "声音", audio));
    cats
}

/// 导出为纯文本，方便复制到 Issue 或发给别人
pub fn to_text(cats: &Value) -> String {
    let mut l: Vec<String> = vec![];
    for c in arr(cats) {
        l.push(format!("## {}", t(&c["title"])));
        for it in arr(&c["items"]) {
            let sub = t(&it["subtitle"]);
            l.push(format!("- {}{}", t(&it["title"]), if sub.is_empty() { sub } else { format!("（{sub}）") }));
            for p in arr(&it["props"]) { l.push(format!("    {}：{}", t(&p[0]), t(&p[1]))); }
        }
        l.push(String::new());
    }
    l.join("\n")
}

include!("hardware_win.rs");
include!("hardware_linux.rs");
