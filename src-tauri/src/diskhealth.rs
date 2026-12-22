//! 硬盘健康检查：NVMe 看健康日志，SATA 固态 / 机械硬盘看 S.M.A.R.T. 属性，都没有时看 Windows 可靠性计数器
//! Windows 快速检查不需要管理员；详细检查弹出一次 UAC。macOS 使用 diskutil 的类型、协议和 S.M.A.R.T. 总体状态
use crate::hardware::{fixed, n, t};
use crate::util::*;
use crate::winps;
use regex::Regex;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::sync::{LazyLock, Mutex};

static ATTR: LazyLock<Value> = LazyLock::new(|| serde_json::from_str(include_str!("../assets/smart_attrs.json")).unwrap());
const BUS: &[(i64, &str)] = &[(1, "SCSI"), (2, "ATAPI"), (3, "ATA"), (4, "1394"), (6, "Fibre Channel"), (7, "USB"), (8, "RAID"), (9, "iSCSI"), (10, "SAS"), (11, "SATA"), (12, "SD"), (13, "MMC"), (15, "虚拟"), (16, "存储空间"), (17, "NVMe"), (18, "SCM"), (19, "UFS")];
/// 表示固态硬盘剩余寿命的属性（取当前值，按优先级）
const LIFE: &[u8] = &[231, 169, 202, 233, 177, 173, 245, 251, 232];
const SSD_HINT: &[u8] = &[169, 170, 171, 172, 173, 174, 177, 179, 180, 181, 182, 202, 231, 232, 233, 241, 249];
const HDD_HINT: &[u8] = &[3, 4, 7, 8, 10, 11, 191, 192, 193, 220, 222, 223, 224, 240];

#[derive(Clone, Debug)]
pub struct Smart { id: u8, name: String, value: u8, worst: u8, thresh: Option<u8>, raw: u64 }
impl Smart {
    fn raw32(&self) -> f64 { (self.raw & 0xffff_ffff) as f64 }
    fn failing(&self) -> bool { self.thresh.is_some_and(|x| x > 0 && self.value > 0 && self.value <= x && x < 254) }
}
#[derive(Clone, Debug)]
pub struct Nvme { critical: u8, temp: Option<i64>, spare: u8, spare_th: u8, used: u8, read: f64, written: f64, cycles: f64, hours: f64, unsafe_: f64, media: f64, log: f64, crit_min: u32 }
#[derive(Default)]
pub struct Disk {
    id: String, name: String, model: String, media: i64, bus: i64, size: f64, health: Option<i64>, op: Vec<i64>, rpm: f64, fw: String, serial: String, pnp: String, status: String, iface: String, letters: Vec<String>,
    events: Vec<i64>, smart: Vec<Smart>, predict: bool, rel: Option<Value>, nvme: Option<Nvme>, nvme_err: Option<String>, mac_smart: String,
}

// ---------------- 解析 ----------------
fn hex(x: &str) -> Vec<u8> {
    if x.len() % 2 != 0 || !x.bytes().all(|b| b.is_ascii_hexdigit()) { return vec![]; }
    (0..x.len() / 2).map(|i| u8::from_str_radix(&x[i * 2..i * 2 + 2], 16).unwrap_or(0)).collect()
}
/// VendorSpecific：2 字节版本号 + 30 个 12 字节的属性
fn parse_smart(data: &str, th: &str) -> Vec<Smart> {
    let (d, h) = (hex(data), hex(th));
    let rows = |b: &[u8]| -> Vec<Vec<u8>> { b.get(2..).unwrap_or(&[]).chunks_exact(12).take(30).filter(|c| c[0] != 0).map(|c| c.to_vec()).collect() };
    let ths = rows(&h);
    rows(&d).into_iter().map(|r| Smart { id: r[0], name: ATTR[r[0].to_string()].as_str().unwrap_or("厂商自定义").into(), value: r[3], worst: r[4], thresh: ths.iter().rev().find(|x| x[0] == r[0]).map(|x| x[1]),
        raw: (0..6).rev().fold(0u64, |a, k| a << 8 | r[5 + k] as u64) }).collect()
}
/// NVMe 健康日志（512 字节，Log Page 02h）
fn parse_nvme(x: &str) -> Option<Nvme> {
    let b = hex(x);
    if b.len() < 512 { return None; }
    let u = |o: usize| u128::from_le_bytes(b[o..o + 16].try_into().unwrap()) as f64;
    let k = u16::from_le_bytes([b[1], b[2]]) as i64;
    Some(Nvme { critical: b[0], temp: if k > 0 { Some(k - 273) } else { None }, spare: b[3], spare_th: b[4], used: b[5], read: u(32) * 512000.0, written: u(48) * 512000.0, cycles: u(112), hours: u(128),
        unsafe_: u(144), media: u(160), log: u(176), crit_min: u32::from_le_bytes(b[196..200].try_into().unwrap()) })
}
fn arr(v: &Value) -> Vec<Value> { match v { Value::Array(a) => a.clone(), Value::Null => vec![], v => vec![v.clone()] } }
fn size(mut b: f64) -> String {
    if b <= 0.0 { return String::new(); }
    let u = ["B", "KB", "MB", "GB", "TB", "PB"];
    let mut i = 0;
    while b >= 1000.0 && i < 5 { b /= 1000.0; i += 1; }
    format!("{} {}", if b >= 100.0 || i == 0 { (b + 0.5).floor().to_string() } else { fixed(b, 1) }, u[i])
}
/// 千分位
fn num(x: f64) -> String {
    let d = format!("{:.0}", x);
    let mut o = String::new();
    for (i, c) in d.chars().enumerate() { if i > 0 && (d.len() - i) % 3 == 0 { o.push(','); } o.push(c); }
    o
}
fn hours_text(h: f64) -> String {
    if h <= 0.0 { return String::new(); }
    let d = (h / 24.0).floor();
    if d >= 365.0 { format!("{} 小时（约 {} 年）", num(h), fixed(h / 8766.0, 1)) } else if d >= 1.0 { format!("{} 小时（约 {d} 天）", num(h)) } else { format!("{h} 小时") }
}

struct Kind { kind: &'static str, label: String, bus: String }
fn classify(d: &Disk) -> Kind {
    static NV: LazyLock<Regex> = LazyLock::new(|| Regex::new("(?i)nvme").unwrap());
    static SSD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)(?-u:\b)ssd(?-u:\b)|solid state|固态").unwrap());
    let text = format!("{} {} {}", d.name, d.model, d.pnp);
    let ids: HashSet<u8> = d.smart.iter().map(|a| a.id).collect();
    let nvme = d.bus == 17 || d.nvme.is_some() || NV.is_match(&text);
    let hdd_attr = ids.iter().filter(|i| HDD_HINT.contains(i)).count() >= 3 && !ids.iter().any(|i| [169, 173, 177, 202, 231, 233].contains(i));
    let ssd = nvme || d.media == 4 || d.media == 5 || (d.media != 3 && !hdd_attr && (ids.iter().any(|i| SSD_HINT.contains(i)) || SSD.is_match(&text)));
    let hdd = !ssd && (d.media == 3 || (d.rpm > 0.0 && d.rpm < 100000.0) || hdd_attr);
    let bus = BUS.iter().find(|b| b.0 == d.bus).map(|b| b.1.to_string()).unwrap_or_else(|| d.iface.clone());
    if nvme { return Kind { kind: "nvme", label: "NVMe 固态硬盘".into(), bus: if d.bus == 7 { "USB（NVMe）" } else { "NVMe" }.into() }; }
    // 通过 ATA 读到 S.M.A.R.T. 的（包括 RAID 模式下的 SATA 盘）也算 SATA
    let sata = [3, 11].contains(&d.bus) || ["IDE", "SATA", "ATA"].contains(&d.iface.to_uppercase().as_str()) || (d.bus == 8 && !d.smart.is_empty());
    if ssd { return if sata { Kind { kind: "sata", label: "SATA 固态硬盘".into(), bus: "SATA".into() } } else { Kind { kind: "ssd", label: format!("固态硬盘{}", if bus.is_empty() { String::new() } else { format!("（{bus}）") }), bus } }; }
    if hdd { return Kind { kind: "hdd", label: if sata || bus.is_empty() { "机械硬盘".into() } else { format!("机械硬盘（{bus}）") }, bus: if sata { "SATA".into() } else { bus } }; }
    Kind { kind: "unknown", label: if bus == "USB" { "USB 存储设备" } else { "硬盘" }.into(), bus }
}

#[derive(Default)]
struct Report { issues: Vec<(&'static str, String, String)>, metrics: Vec<(&'static str, String)> }
impl Report {
    fn add(&mut self, l: &'static str, t: impl Into<String>, d: impl Into<String>) { self.issues.push((l, t.into(), d.into())); }
    fn m(&mut self, k: &'static str, v: String) { if !v.is_empty() { self.metrics.push((k, v)); } }
    fn has(&self, l: &str) -> bool { self.issues.iter().any(|i| i.0 == l) }
}
fn deg(x: Option<i64>) -> String { x.map(|v| format!("{v}°C")).unwrap_or_default() }

pub fn evaluate(d: &Disk) -> Value {
    let c = classify(d);
    let hdd = c.kind == "hdd";
    let mut r = Report::default();
    let (mut life, mut temp, mut hours, mut detailed): (Option<f64>, Option<i64>, Option<f64>, bool) = (None, None, None, false);
    let attr = |id: u8| d.smart.iter().find(|a| a.id == id);
    if let Some(x) = &d.nvme {
        // ---- NVMe 健康日志 ----
        detailed = true;
        let lf = (100.0 - x.used as f64).max(0.0);
        life = Some(lf); temp = x.temp; hours = Some(x.hours);
        if x.critical & 1 != 0 { r.add("bad", "剩余备用空间低于安全阈值", format!("可用备用空间 {}%，阈值 {}%。硬盘的坏块已经用掉了大部分备用空间，随时可能出现数据损坏，请立即备份并更换硬盘。", x.spare, x.spare_th)); }
        if x.critical & 4 != 0 { r.add("bad", "硬盘报告可靠性下降", "硬盘检测到严重的介质错误或内部错误，主控已经认为它不可靠。请立即备份重要数据并更换硬盘。"); }
        if x.critical & 8 != 0 { r.add("bad", "硬盘已进入只读模式", "硬盘为了保护数据停止了写入，通常是寿命耗尽或严重故障。请尽快把数据复制出来。"); }
        if x.critical & 2 != 0 { r.add("warn", "温度超过了警告阈值", "请检查散热：笔记本清理风扇和出风口，台式机给 M.2 硬盘加装散热片或改善机箱风道。"); }
        if x.critical & 16 != 0 { r.add("warn", "断电保护电路故障", "硬盘的掉电保护电容出现问题，突然断电时可能丢失数据。"); }
        if x.critical & 1 == 0 && x.spare < 100 && x.spare as u16 <= x.spare_th as u16 + 10 { r.add("warn", format!("可用备用空间只剩 {}%", x.spare), format!("阈值是 {}%。备用空间用于替换坏块，下降说明坏块在增加，建议备份数据并关注变化。", x.spare_th)); }
        if x.used >= 100 { r.add("warn", "已超过厂商设计的写入寿命", format!("已用寿命 {}%。硬盘还能继续使用，但出错的可能性会增加，建议备份重要数据并考虑更换。", x.used)); }
        else if x.used >= 90 { r.add("warn", format!("剩余寿命只有 {lf}%"), "建议备份重要数据，准备更换硬盘。"); }
        if x.media > 0.0 { r.add("warn", format!("出现过 {} 次数据完整性错误", num(x.media)), "硬盘读写时遇到了无法纠正的数据错误，可能导致文件损坏。如果次数继续增加，请备份数据并更换硬盘。"); }
        if temp.is_some_and(|v| v >= 70) && x.critical & 2 == 0 { r.add("warn", format!("温度偏高（{}）", deg(temp)), "长时间高温会让固态硬盘降速并缩短寿命，请检查散热。"); }
        if x.crit_min > 0 { r.add("info", format!("曾在严重高温下工作 {} 分钟", num(x.crit_min as f64)), "硬盘曾经过热，请检查散热。"); }
        r.m("剩余寿命", format!("{lf}%（已用 {}%）", x.used)); r.m("可用备用空间", format!("{}%（阈值 {}%）", x.spare, x.spare_th));
        r.m("温度", deg(temp)); r.m("通电时间", hours_text(x.hours)); r.m("通电次数", num(x.cycles)); r.m("总写入量", size(x.written)); r.m("总读取量", size(x.read)); r.m("意外断电次数", num(x.unsafe_));
        r.m("数据完整性错误", num(x.media)); r.m("错误日志条目", num(x.log));
        if x.cycles > 0.0 && x.unsafe_ / x.cycles > 0.3 && x.unsafe_ >= 50.0 { r.add("info", format!("意外断电 {} 次", num(x.unsafe_)), "经常直接断电或强制关机会增加数据损坏的风险，请尽量正常关机。"); }
    } else if !d.smart.is_empty() {
        // ---- S.M.A.R.T.（SATA 固态 / 机械硬盘） ----
        detailed = true;
        let bad: Vec<String> = d.smart.iter().filter(|a| a.failing()).map(|a| format!("{}（{}）", a.name, a.id)).collect();
        if d.predict || !bad.is_empty() { r.add("bad", "硬盘的 S.M.A.R.T. 预测即将出现故障", format!("{}请立即备份重要数据并更换硬盘。", if bad.is_empty() { String::new() } else { format!("以下项目已低于厂商设定的阈值：{}。", bad.join("、")) })); }
        let raw = |id: u8| attr(id).map(|a| a.raw32()).unwrap_or(0.0);
        let (r5, r197, r198) = (raw(5), raw(197), raw(198));
        if hdd || c.kind == "unknown" {
            if r197 + r198 >= 10.0 || r5 >= 100.0 { r.add("bad", "硬盘的坏道较多", format!("重新分配的扇区 {} 个，待映射的扇区 {} 个，无法纠正的扇区 {} 个。坏道通常会继续增加，请立即备份重要数据并更换硬盘。", num(r5), num(r197), num(r198))); }
            else if r197 + r198 > 0.0 { r.add("warn", "硬盘有不稳定的扇区（疑似坏道）", format!("待映射的扇区 {} 个，无法纠正的扇区 {} 个。这些扇区读取失败，可能导致文件损坏、卡顿。请备份重要数据，并留意数量是否增加。", num(r197), num(r198))); }
            else if r5 > 0.0 { r.add("warn", format!("硬盘已经替换过 {} 个坏扇区", num(r5)), "硬盘发现了坏扇区并用备用扇区替换了，目前数据没有受影响。数量增加时说明硬盘在老化，建议备份重要数据。"); }
            if raw(10) > 0.0 { r.add("warn", format!("起旋重试 {} 次", num(raw(10))), "硬盘电机启动不顺利，常见原因是供电不足或电机老化。"); }
        } else if r5 + r197 + r198 > 0.0 {
            r.add(if r197 + r198 > 0.0 { "warn" } else { "info" }, "固态硬盘出现了坏块", format!("重新分配 {} 个，待处理 {} 个，无法纠正 {} 个。少量坏块会由备用空间替换；如果持续增加，请备份数据并考虑更换。", num(r5), num(r197), num(r198)));
        }
        if raw(187) > 0.0 { r.add("warn", format!("出现过 {} 次无法纠正的错误", num(raw(187))), "硬盘读取数据时遇到了无法纠正的错误，可能导致文件损坏。请备份重要数据。"); }
        if raw(199) > 0.0 { r.add("info", format!("数据传输错误 {} 次（UltraDMA CRC）", num(raw(199))), "通常不是硬盘本身的问题，而是 SATA 数据线、接口接触不良或主板接口问题。如果数量还在增加，请更换数据线或换一个 SATA 接口。"); }
        if !hdd {
            life = LIFE.iter().filter_map(|i| attr(*i)).find(|a| a.value > 0 && a.value <= 100).map(|a| a.value as f64);
            if let Some(l) = life.filter(|l| *l <= 10.0) { r.add("warn", format!("剩余寿命只有 {l}%"), "固态硬盘的写入寿命快用完了，请备份重要数据并准备更换。"); }
        }
        temp = attr(194).or(attr(190)).map(|a| (a.raw & 0xff) as i64).filter(|v| *v > 0 && *v < 120);
        hours = attr(9).map(|a| a.raw32()).filter(|h| *h <= 1e6);
        if temp.is_some_and(|v| v >= if hdd { 55 } else { 65 }) { r.add("warn", format!("温度偏高（{}）", deg(temp)), if hdd { "机械硬盘长期高于 50°C 会缩短寿命，请改善机箱散热。" } else { "请检查散热。" }); }
        if let Some(h) = hours.filter(|h| hdd && *h >= 40000.0) { r.add("info", format!("已通电约 {} 年", fixed(h / 8766.0, 1)), "机械硬盘用得越久出故障的可能性越大，重要数据请定期备份。"); }
        if let Some(l) = life { r.m("剩余寿命", format!("{l}%")); }
        r.m("温度", deg(temp)); r.m("通电时间", hours_text(hours.unwrap_or(0.0)));
        for (id, k, show) in [(12, "通电次数", attr(12).is_some()), (5, "重新分配的扇区", hdd || r5 > 0.0), (197, "待映射扇区", attr(197).is_some()), (198, "无法纠正的扇区", attr(198).is_some()), (199, "CRC 错误", attr(199).is_some()), (193, "磁头加载 / 卸载", hdd && attr(193).is_some())] {
            if show { r.m(k, num(raw(id))); }
        }
    }
    // ---- Windows 存储可靠性计数器（没有 S.M.A.R.T. / NVMe 日志时作为后备） ----
    if let Some(rel) = &d.rel {
        if !detailed {
            detailed = true;
            let w = n(&rel["wear"]);
            if !rel["wear"].is_null() && (0.0..=100.0).contains(&w) && !hdd { life = Some(100.0 - w); }
            if n(&rel["temp"]) > 0.0 { temp = Some(n(&rel["temp"]) as i64); }
            if n(&rel["hours"]) > 0.0 { hours = Some(n(&rel["hours"])); }
            if let Some(l) = life { r.m("剩余寿命", format!("{l}%")); if l <= 10.0 { r.add("warn", format!("剩余寿命只有 {l}%"), "请备份重要数据并准备更换硬盘。"); } }
            r.m("温度", deg(temp)); r.m("通电时间", hours_text(hours.unwrap_or(0.0)));
            if n(&rel["startStop"]) > 0.0 { r.m("启停次数", num(n(&rel["startStop"]))); }
            if temp.is_some_and(|v| v >= if hdd { 55 } else { 70 }) { r.add("warn", format!("温度偏高（{}）", deg(temp)), "请检查散热。"); }
        }
        let (re, we) = (n(&rel["readErr"]), n(&rel["writeErr"]));
        if re + we > 0.0 && !r.issues.iter().any(|i| i.1.contains("无法纠正")) { r.add("warn", format!("出现过无法纠正的读写错误（读 {} 次，写 {} 次）", num(re), num(we)), "可能导致文件损坏，请备份重要数据。"); }
    }
    // ---- 读不到 NVMe 健康日志的原因 ----
    if let Some(e) = d.nvme_err.as_ref().filter(|_| d.nvme.is_none()) {
        let code = e.trim_start_matches("ERR:");
        let why = match code { "1" | "50" => "当前的 NVMe 驱动不支持读取健康信息（常见于 Intel RST / VMD 或厂商自带的驱动）".into(), "5" => "没有权限访问这块硬盘".into(), "2" => "找不到这块硬盘".into(), "87" => "驱动不接受这个查询".into(), x => format!("错误：{x}") };
        r.add("info", "无法读取 NVMe 健康日志", format!("{why}。{}", if d.rel.is_some() { "已改用 Windows 的可靠性数据。" } else { "" }));
    }
    // ---- Windows 报告的状态 ----
    if d.health == Some(2) || d.status == "Pred Fail" || d.op.contains(&5) {
        if !r.has("bad") { r.add("bad", "Windows 报告这块硬盘不健康", "系统检测到硬盘即将出现故障。请立即备份重要数据并更换硬盘。"); }
    } else if (d.health == Some(1) || d.op.contains(&3)) && !r.has("bad") && !r.has("warn") { r.add("warn", "Windows 报告这块硬盘需要注意", "系统检测到硬盘状态异常，建议读取详细数据查看原因，并备份重要数据。"); }
    // ---- 硬盘错误事件 ----
    if !d.events.is_empty() {
        let cnt = |ids: &[i64]| d.events.iter().filter(|e| ids.contains(e)).count();
        let (bad, retry, ctl) = (cnt(&[7, 51]), cnt(&[153]), cnt(&[11]));
        let parts = [(bad, "坏块或读写失败"), (retry, "读写重试"), (ctl, "控制器错误")].iter().filter(|x| x.0 > 0).map(|x| format!("{} {} 次", x.1, x.0)).collect::<Vec<_>>().join("，");
        r.add(if bad > 0 { "warn" } else { "info" }, "最近 30 天系统记录了这块硬盘的错误", format!("{parts}。{}", if bad > 0 { "读写失败会导致卡顿和文件损坏，请备份重要数据。" } else { "偶尔出现可以忽略；经常出现时检查数据线、供电，或者更新存储驱动。" }));
    }
    if d.mac_smart == "Failing" { r.add("bad", "S.M.A.R.T. 状态：即将故障", "硬盘报告即将出现故障。请立即用「时间机器」或其它方式备份数据，并更换硬盘。"); } else if d.mac_smart == "Verified" { detailed = true; }
    // USB 设备 Windows 也报告「正常」，但没有实际依据
    let status = if r.has("bad") { "bad" } else if r.has("warn") { "warn" } else if detailed || (d.health == Some(0) && d.bus != 7) { "good" } else { "unknown" };
    let first = |xs: [&str; 3]| xs.into_iter().find(|x| !x.is_empty()).unwrap_or("").to_string();
    json!({ "id": d.id, "name": first([&d.name, &d.model, "硬盘"]), "kind": c.kind, "kindLabel": c.label, "bus": c.bus, "size": size(d.size), "letters": d.letters.join(" "), "fw": d.fw, "serial": d.serial, "status": status,
        "life": life, "temp": temp, "hours": hours, "detailed": detailed, "issues": r.issues.iter().map(|i| json!({ "level": i.0, "title": i.1, "detail": i.2 })).collect::<Vec<_>>(), "metrics": r.metrics,
        "smart": d.smart.iter().map(|a| json!({ "id": a.id, "name": a.name, "value": a.value, "worst": a.worst, "thresh": a.thresh, "raw": a.raw, "failing": a.failing() })).collect::<Vec<_>>(),
        "note": if !detailed && c.bus.contains("USB") { "大部分 USB 存储设备（U 盘、移动硬盘盒）不支持读取健康数据。" } else { "" } })
}

// ---------------- Windows ----------------
fn collect_win() -> Value {
    let r = winps::ps(include_str!("../assets/disk_collect.ps1"), 120_000);
    serde_json::from_str(r.stdout.trim()).unwrap_or_else(|_| {
        let e: String = if r.stderr.is_empty() { &r.stdout } else { &r.stderr }.trim().chars().take(500).collect();
        json!({ "error": if e.is_empty() { "读取硬盘信息失败".into() } else { e } })
    })
}
/// 把读取的信息组合成每块硬盘的数据
pub fn merge_win(f: &Value, deep: Option<&Value>) -> Vec<Disk> {
    let (pd, dd, ev) = (arr(&f["pd"]), arr(&f["dd"]), arr(&f["events"]));
    let ids: Vec<i64> = if pd.is_empty() { dd.iter().map(|x| n(&x["idx"]) as i64).collect() } else { pd.iter().map(|x| n(&x["id"]) as i64).collect() };
    let none = json!({});
    ids.into_iter().map(|id| {
        let p = pd.iter().find(|x| n(&x["id"]) as i64 == id).unwrap_or(&none);
        let w = dd.iter().find(|x| n(&x["idx"]) as i64 == id).unwrap_or(&none);
        let or = |a: &Value, b: &Value| Some(t(a)).filter(|x| !x.is_empty()).unwrap_or_else(|| t(b));
        let ints = |v: &Value| arr(v).iter().map(|x| n(x) as i64).collect::<Vec<_>>();
        let mut d = Disk { id: id.to_string(), name: or(&p["name"], &w["model"]).trim().into(), model: or(&p["model"], &w["model"]), media: n(&p["media"]) as i64, bus: n(&p["bus"]) as i64,
            size: Some(n(&p["size"])).filter(|x| *x > 0.0).unwrap_or(n(&w["size"])), health: p["health"].as_i64(), op: ints(&p["op"]), rpm: n(&p["rpm"]), fw: or(&p["fw"], &w["fw"]).trim().into(), serial: or(&p["serial"], &w["serial"]),
            pnp: t(&w["pnp"]), status: t(&w["status"]), iface: t(&w["iface"]), letters: arr(&w["letters"]).iter().map(t).collect(), events: ev.iter().filter(|e| t(&e["disk"]) == id.to_string()).map(|e| n(&e["id"]) as i64).collect(), ..Default::default() };
        if let Some(dp) = deep {
            static TAIL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"_[0-9]+$").unwrap());
            let pnp = d.pnp.to_uppercase();
            if let Some(x) = arr(&dp["smart"]).iter().find(|x| !pnp.is_empty() && TAIL.replace(&t(&x["inst"]).to_uppercase(), "") == pnp) { d.smart = parse_smart(&t(&x["data"]), &t(&x["thresh"])); d.predict = x["predict"] == json!(true); }
            d.rel = arr(&dp["rel"]).into_iter().find(|x| n(&x["id"]) as i64 == id);
            if let Some(x) = arr(&dp["nvme"]).iter().find(|x| n(&x["id"]) as i64 == id) {
                let l = t(&x["log"]);
                if !l.is_empty() && !l.starts_with("ERR") { d.nvme = parse_nvme(&l); } else if !l.is_empty() { d.nvme_err = Some(l); }
            }
        }
        d
    }).collect()
}

// ---------------- macOS ----------------
fn plist(args: &[&str]) -> Value {
    // -plist 必须紧跟在子命令后面；再用 plutil 转成 JSON
    let r = run("/bin/bash", &["-c", &format!("/usr/sbin/diskutil {} -plist {} | /usr/bin/plutil -convert json -o - -", args[0], args[1])], 60_000);
    serde_json::from_slice(&r.stdout).unwrap_or(Value::Null)
}
fn collect_mac() -> Vec<Value> {
    strings(&plist(&["list", "physical"])["WholeDisks"]).iter().filter(|d| d.bytes().all(|b| b.is_ascii_alphanumeric())).map(|d| plist(&["info", d]))
        .filter(|i| i.is_object() && i["VirtualOrPhysical"] != "Virtual" && !str_of(i, "BusProtocol").to_lowercase().contains("disk image")).collect()
}
pub fn merge_mac(i: &Value) -> Disk {
    let p = str_of(i, "BusProtocol").to_string();
    let l = p.to_lowercase();
    let ssd = i["SolidState"] == json!(true);
    let sata = l.contains("sata");
    let nvme = ssd && ["pci", "apple fabric", "nvme"].iter().any(|x| l.contains(x));
    let id = t(&i["DeviceIdentifier"]);
    let name = ["MediaName", "IORegistryEntryName"].iter().map(|k| t(&i[*k])).find(|x| !x.is_empty()).unwrap_or_else(|| id.clone());
    Disk { name, size: Some(n(&i["TotalSize"])).filter(|x| *x > 0.0).unwrap_or(n(&i["Size"])), media: if ssd { 4 } else if i["SolidState"] == json!(false) && (i["Internal"] == json!(true) || sata) { 3 } else { 0 },
        bus: if nvme { 17 } else if sata { 11 } else if l.contains("usb") { 7 } else { 0 }, iface: p, mac_smart: t(&i["SMARTStatus"]), letters: vec![id.clone()], id, ..Default::default() }
}

// ---------------- 入口 ----------------
static LAST: Mutex<(Option<Value>, Option<Value>)> = Mutex::new((None, None)); // 快速检查、详细检查的原始数据
fn summarize(disks: Vec<Value>, extra: Value) -> Value {
    if disks.is_empty() { return json!({ "error": "没有读取到硬盘信息" }); }
    let c = |s: &str| disks.iter().filter(|d| d["status"] == s).count();
    let mut r = json!({ "platform": if cfg!(windows) { "win32" } else { "darwin" }, "bad": c("bad"), "warn": c("warn"), "good": c("good"), "unknown": c("unknown"), "disks": disks });
    for (k, v) in extra.as_object().unwrap() { r[k] = v.clone(); }
    r
}
pub fn check() -> Value {
    if cfg!(windows) {
        let f = collect_win();
        if f.get("error").is_some() { return f; }
        let mut l = LAST.lock().unwrap();
        let d = merge_win(&f, l.1.as_ref()).iter().map(evaluate).collect();
        l.0 = Some(f);
        summarize(d, json!({ "deepAvailable": true, "deepDone": l.1.is_some() }))
    } else if cfg!(target_os = "macos") {
        summarize(collect_mac().iter().map(|i| evaluate(&merge_mac(i))).collect(), json!({ "deepAvailable": false, "macNote": true }))
    } else { json!({ "unsupported": true }) }
}
pub fn deep_check() -> Value {
    if !cfg!(windows) { return json!({ "unsupported": true }); }
    let last = LAST.lock().unwrap().0.clone();
    let f = last.unwrap_or_else(collect_win);
    if f.get("error").is_some() { return f; }
    let ids = arr(&f["pd"]).iter().filter(|p| n(&p["bus"]) == 17.0).map(|p| (n(&p["id"]) as u32).to_string()).collect::<Vec<_>>().join(", ");
    let r = winps::ps_elevated(&include_str!("../assets/disk_deep.ps1").replace("__IDS__", &ids), 180_000);
    if r.get("canceled").is_some() || r.get("error").is_some() { return r; }
    let d = merge_win(&f, Some(&r)).iter().map(evaluate).collect();
    let e = t(&r["nvmeError"]);
    *LAST.lock().unwrap() = (Some(f), Some(r));
    summarize(d, json!({ "deepAvailable": true, "deepDone": true, "nvmeError": e }))
}
/// 文字版（复制结果用）
pub fn to_text(res: &Value) -> String {
    let st = |k: &Value| match k.as_str() { Some("good") => "良好", Some("warn") => "注意", Some("bad") => "危险", Some("unknown") => "未知", _ => "信息" };
    let mut l = vec!["硬盘健康检查".to_string(), String::new()];
    for d in arr(&res["disks"]) {
        let le = t(&d["letters"]);
        l.push(format!("{}  {}  {}{}", t(&d["name"]), t(&d["size"]), t(&d["kindLabel"]), if le.is_empty() { le } else { format!("  {le}") }));
        l.push(format!("  健康状态：{}{}", st(&d["status"]), if d["life"].is_null() { String::new() } else { format!("（剩余寿命 {}%）", n(&d["life"])) }));
        for m in arr(&d["metrics"]) { l.push(format!("  {}：{}", t(&m[0]), t(&m[1]))); }
        for i in arr(&d["issues"]) { let e = t(&i["detail"]); l.push(format!("  [{}] {}{}", st(&i["level"]), t(&i["title"]), if e.is_empty() { e } else { format!("：{e}") })); }
        l.push(String::new());
    }
    l.join("\n")
}
