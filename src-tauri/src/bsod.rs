//! 蓝屏诊断（Windows）：读取系统日志和转储文件的信息，按错误代码解释原因并归类，给出建议和修复项
//! 深度分析：电脑上有 WinDbg（cdb.exe）时，以管理员身份对转储文件运行 !analyze -v，找出导致蓝屏的驱动
//! 错误代码表、驱动表和脚本在 assets/bsod.json
use crate::hardware::{n, t};
use crate::sysfix::{self, arr};
use crate::util::*;
use crate::winps::{ps, ps_elevated, psq};
use chrono::{DateTime, Local};
use regex::Regex;
use serde_json::{json, Map, Value};
use std::sync::{LazyLock, Mutex};

static DEF: LazyLock<Value> = LazyLock::new(|| serde_json::from_str(include_str!("../assets/bsod.json")).unwrap());
static DRIVERS: LazyLock<Vec<(Regex, String, String)>> = LazyLock::new(|| DEF["drivers"].as_array().unwrap().iter().map(|d| (Regex::new(&format!("(?i){}", t(&d[0]))).unwrap(), t(&d[1]), t(&d[2]))).collect());

/// 0x1000007E 等是同一代码带参数的变体
fn code_info(c: u32) -> Option<&'static Value> {
    let g = |c: u32| DEF["codes"].get(c.to_string());
    g(c).or_else(|| g(c & 0xFFFF)).or_else(|| if (0x1000_0000..0x2000_0000).contains(&c) { g(c - 0x1000_0000) } else { None })
}
pub fn driver_info(name: &str) -> Option<Value> {
    let x = name.trim();
    if name.is_empty() { return None; }
    Some(DRIVERS.iter().find(|d| d.0.is_match(x)).map(|d| json!({ "name": x, "who": d.1, "cat": d.2 })).unwrap_or_else(|| json!({ "name": x, "who": "第三方驱动", "cat": "driver" })))
}
/// "0x0000009f (0x0000000000000003, 0xffff..., ...)" → (代码, 参数)
fn parse_text(x: &str) -> Option<(u32, Vec<String>)> {
    static R: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)0x([0-9a-f]+)\s*\(([^)]*)\)").unwrap());
    let m = R.captures(x)?;
    Some((u64::from_str_radix(&m[1], 16).ok()? as u32, m[2].split(',').map(|x| x.trim().to_string()).filter(|x| !x.is_empty()).collect()))
}
fn to_code(x: &str) -> u32 {
    let x = x.trim();
    if let Some(h) = x.strip_prefix("0x").or(x.strip_prefix("0X")) { return u64::from_str_radix(h, 16).unwrap_or(0) as u32; }
    x.parse::<f64>().map(|v| v as i64 as u32).unwrap_or(0)
}
fn dt(x: &str) -> Option<DateTime<Local>> { DateTime::parse_from_rfc3339(x).ok().map(|d| d.with_timezone(&Local)) }
fn ms(v: &Value) -> i64 { dt(v.as_str().unwrap_or("")).map(|d| d.timestamp_millis()).unwrap_or(i64::MIN / 4) }
fn when(v: &Value) -> String { dt(v.as_str().unwrap_or("")).map(|d| d.format("%Y/%-m/%-d %H:%M:%S").to_string()).unwrap_or_else(|| "Invalid Date".into()) }
fn day(v: &Value) -> String { dt(v.as_str().unwrap_or("")).map(|d| d.format("%Y/%-m/%-d").to_string()).unwrap_or_else(|| "Invalid Date".into()) }
fn yes(v: &Value) -> bool { v == &json!(true) }

/// 按票数排名的原因分类（保持第一次出现的顺序）
#[derive(Default)]
struct Votes(Vec<(String, i32)>);
impl Votes { fn add(&mut self, c: &str, k: i32) { match self.0.iter_mut().find(|x| x.0 == c) { Some(x) => x.1 += k, None => self.0.push((c.into(), k)) } } }

pub fn analyze(f: &Value, deep: &Map<String, Value>) -> Value {
    // ---- 蓝屏记录：以 1001 为主，Kernel-Power 41 补充没有 1001 的那次 ----
    struct Crash { time: Value, code: u32, params: Vec<String>, dump: String }
    let mut cr: Vec<Crash> = arr(&f["bugchecks"]).iter().filter_map(|b| parse_text(&t(&b["text"])).map(|(code, params)| Crash { time: b["time"].clone(), code, params, dump: t(&b["dump"]) })).collect();
    let (mut unexpected, mut asleep) = (0, 0);
    for e in arr(&f["power41"]) {
        let code = to_code(&t(&e["code"]));
        if code == 0 { unexpected += 1; if matches!(t(&e["sleep"]).as_str(), "true" | "1") { asleep += 1; } continue; }
        if cr.iter().any(|c| c.code == code && (ms(&c.time) - ms(&e["time"])).abs() < 900_000) { continue; }
        cr.push(Crash { time: e["time"].clone(), code, params: ["p1", "p2", "p3", "p4"].iter().map(|k| t(&e[*k])).filter(|x| !x.is_empty()).collect(), dump: String::new() });
    }
    cr.sort_by_key(|c| std::cmp::Reverse(ms(&c.time)));

    // ---- 转储文件 ----
    let dumps = arr(&f["minidumps"]);
    let deep_for = |c: &Crash| -> Option<&Value> {
        let p = dumps.iter().find(|d| (ms(&d["time"]) - ms(&c.time)).abs() < 1_800_000).map(|d| t(&d["path"])).or_else(|| Some(c.dump.clone()).filter(|x| !x.is_empty()))?;
        let k = p.to_lowercase() + "|";
        deep.iter().find(|x| x.0.starts_with(&k)).map(|x| x.1)
    };
    let list: Vec<Value> = cr.iter().map(|c| {
        let info = code_info(c.code);
        let dr = deep_for(c);
        let drv = dr.and_then(|d| driver_info(&Some(t(&d["image"])).filter(|x| !x.is_empty()).unwrap_or_else(|| t(&d["module"]))));
        let name = info.map(|i| t(&i[0])).or_else(|| dr.map(|d| t(&d["bugcheckStr"])).filter(|x| !x.is_empty())).unwrap_or_else(|| "未知错误".into());
        let cat = drv.as_ref().map(|d| t(&d["cat"])).filter(|x| x != "hardware").unwrap_or_else(|| info.map(|i| t(&i[1])).unwrap_or_else(|| "driver".into()));
        json!({ "time": c.time, "code": format!("0x{:08X}", c.code), "name": name, "cat": cat, "cause": info.map(|i| t(&i[2])).unwrap_or_else(|| "这个错误代码不常见，可以用「深度分析」查看导致蓝屏的驱动。".into()),
            "params": c.params, "dump": if c.dump.trim().is_empty() { "" } else { c.dump.rsplit(['\\', '/']).next().unwrap() },
            "driver": drv.map(|mut d| { d["bucket"] = json!(t(&dr.unwrap()["bucket"])); d["process"] = json!(t(&dr.unwrap()["process"])); d }) })
    }).collect();

    // ---- 其他检查 ----
    let mut checks: Vec<Value> = vec![];
    let mut add = |st: &str, title: String, detail: String| checks.push(json!({ "status": st, "title": title, "detail": detail }));
    let mut rec: Vec<&str> = vec![];
    let mut v = Votes::default();
    for c in &list { v.add(str_of(c, "cat"), 2); }
    if unexpected > 0 {
        add("warn", format!("最近 60 天有 {unexpected} 次意外关机或重启（没有蓝屏代码）"), format!("{}通常是死机后被强制重启、断电，或者电源、散热问题导致的自动重启；也可能是蓝屏时没来得及写入记录。", if asleep > 0 { format!("其中 {asleep} 次发生在睡眠时。") } else { String::new() }));
        v.add("hardware", 1);
        if asleep > 0 { v.add("power", 1); }
    }
    let whea = arr(&f["whea"]);
    if !whea.is_empty() {
        let fatal = whea.iter().filter(|w| n(&w["level"]) <= 2.0).count();
        let mem = whea.iter().any(|w| n(&w["id"]) == 47.0);
        add(if fatal > 0 { "fail" } else { "warn" }, format!("系统记录了 {} 次硬件错误（WHEA）", whea.len()), format!("{}{}", if fatal > 0 { format!("其中 {fatal} 次是严重错误。") } else { "都是已纠正的错误。".into() }, if mem { "包含内存错误，建议检查内存。" } else { "常见原因是超频、温度过高、电源或 PCIe 设备问题。" }));
        v.add(if mem { "memory" } else { "hardware" }, if fatal > 0 { 3 } else { 1 });
        if mem { rec.push("memDiag"); }
    }
    let de = arr(&f["diskEvents"]);
    if !de.is_empty() {
        let cnt = |p: &dyn Fn(&str, i64) -> bool| de.iter().filter(|e| p(str_of(e, "provider"), n(&e["id"]) as i64)).count();
        let bad = cnt(&|p, i| p == "disk" && (i == 7 || i == 51));
        let fs = cnt(&|p, _| p == "Ntfs");
        let reset = cnt(&|_, i| i == 129);
        let other = de.len().saturating_sub(bad + fs + reset);
        let parts = [(bad, "坏块或读写错误"), (fs, "文件系统错误"), (reset, "硬盘无响应被重置"), (other, "其他硬盘错误")].iter().filter(|x| x.0 > 0).map(|x| format!("{} {} 次", x.1, x.0)).collect::<Vec<_>>().join("，");
        add(if bad + fs > 0 { "fail" } else { "warn" }, "系统记录了硬盘错误".into(), format!("{parts}。硬盘问题会导致蓝屏、卡死和文件损坏，请尽快备份重要文件。"));
        v.add("disk", if bad + fs > 0 { 3 } else { 2 });
        rec.push("chkdsk");
    }
    let md = &f["memDiag"];
    if md.is_object() {
        let l = n(&md["level"]);
        if l > 0.0 && l <= 2.0 { add("fail", "Windows 内存诊断发现了内存错误".into(), format!("检测时间：{}。请更换或逐条测试内存条。", when(&md["time"]))); v.add("memory", 4); }
        else { add("ok", "Windows 内存诊断没有发现错误".into(), format!("检测时间：{}", when(&md["time"]))); }
    }
    let cfg = &f["dumpCfg"];
    let denied = yes(&f["minidumpDenied"]);
    let dump_off = cfg.get("enabled").is_some_and(|x| n(x) == 0.0); // null（没有这个设置）也算关闭
    let no_page = cfg["pagefiles"].as_f64() == Some(0.0) && !yes(&cfg["autoPagefile"]);
    if dump_off { add("warn", "没有开启蓝屏记录".into(), "「写入调试信息」被设为「无」，蓝屏时不会保存转储文件，无法分析原因。".into()); rec.push("enableDump"); }
    else if no_page { add("warn", "系统没有虚拟内存（页面文件）".into(), "没有页面文件时，蓝屏时可能无法保存转储文件。".into()); rec.push("enableDump"); }
    else if !list.is_empty() && dumps.is_empty() && !denied { add("info", "没有找到蓝屏转储文件".into(), "转储文件可能被清理软件删除了。".into()); }

    if let Some(first) = list.last().map(|c| ms(&c["time"])) {
        let before: Vec<Value> = arr(&f["drivers"]).into_iter().filter(|d| !t(&d["inf"]).is_empty() || !t(&d["device"]).is_empty()).filter(|d| { let x = ms(&d["time"]); x <= first && x > first - 14 * 86_400_000 }).collect();
        if !before.is_empty() {
            let rows = before.iter().take(6).map(|d| { let (nm, inf) = (t(&d["name"]), t(&d["inf"])); format!("{}  {}{}", day(&d["time"]), if nm.is_empty() { t(&d["device"]) } else { nm }, if inf.is_empty() { inf } else { format!("（{inf}）") }) }).collect::<Vec<_>>().join("\n");
            add("info", format!("第一次蓝屏前 14 天内安装或更新了 {} 个驱动", before.len()), rows + "\n如果蓝屏是从这之后开始的，可以在设备管理器中回滚这些驱动。");
            v.add("driver", 1);
        }
    }

    // ---- 原因和建议 ----
    for c in &list { if c["driver"].is_object() { v.add(str_of(&c["driver"], "cat"), 2); } }
    let mut ranked: Vec<_> = v.0.into_iter().filter(|x| DEF["cats"].get(&x.0).is_some()).collect();
    ranked.sort_by_key(|x| std::cmp::Reverse(x.1));
    let advice: Vec<Value> = ranked.iter().take(3).enumerate().map(|(i, (k, _))| json!({ "cat": k, "title": format!("{}{}", if i == 0 { "最可能：" } else { "其次：" }, t(&DEF["cats"][k]["title"])), "items": DEF["cats"][k]["advice"] })).collect();
    for (k, _) in ranked.iter().take(2) { match k.as_str() { "memory" | "hardware" => rec.push("memDiag"), "disk" => rec.push("chkdsk"), "system" => rec.extend(["dism", "sfc"]), _ => {} } }
    // 修复项（复用系统修复的执行逻辑）
    let mut fixes: Vec<Value> = ["enableDump", "chkdsk", "dism", "sfc", "memDiag"].iter().filter(|x| **x != "enableDump" || dump_off || no_page).filter_map(|x| sysfix::fixes().get(*x).map(|f| sysfix::fix_item(x, f, rec.contains(x)))).collect();
    fixes.sort_by_key(|x| !yes(&x["recommended"]));
    let os = [sysfix::os_name(f), t(&f["displayVersion"])].into_iter().filter(|x| !x.is_empty()).collect::<Vec<_>>().join(" ");
    json!({ "count": list.len(), "unexpected": unexpected, "checks": checks, "advice": advice, "fixes": fixes, "dumps": dumps.len(), "minidumpDenied": denied,
        "hasMemoryDump": list.iter().any(|c| str_of(c, "dump").to_lowercase().ends_with("memory.dmp")), "deep": { "available": !t(&f["cdb"]).is_empty(), "analyzed": list.iter().filter(|c| c["driver"].is_object()).count() },
        "crashes": list, "os": os })
}

// ---------------- 入口 ----------------
/// 最近一次读取的信息；深度分析的结果（按转储文件路径 + 修改时间缓存），重新诊断时合并进来
static LAST: LazyLock<Mutex<(Option<Value>, Map<String, Value>)>> = LazyLock::new(Default::default);
fn collect() -> Value { sysfix::facts(ps(str_of(&DEF, "collect"), 180_000), "读取系统日志失败") }
pub fn diagnose() -> Value {
    if !cfg!(windows) { return json!({ "unsupported": true }); }
    let f = collect();
    if !f["error"].is_null() { return json!({ "error": f["error"] }); }
    let mut l = LAST.lock().unwrap();
    let r = analyze(&f, &l.1);
    l.0 = Some(f);
    r
}
pub fn deep_script(cdb: &str, files: &str, cache: &str) -> String { t(&DEF["deep"]).replace("__CDB__", &psq(cdb)).replace("__CACHE__", &psq(cache)).replace("__FILES__", files) }
pub fn parse_deep(h: &Value) -> Value {
    let (m, img, prob) = (t(&h["MODULE_NAME"]), t(&h["IMAGE_NAME"]), t(&h["PROBABLY"]));
    let mut image = if !img.is_empty() { img } else if !prob.is_empty() { prob } else if !m.is_empty() { format!("{m}.sys") } else { String::new() };
    if ["unknown", "nt"].contains(&image.to_lowercase().as_str()) && !m.is_empty() { image = m.clone(); }
    json!({ "image": image, "module": m, "bucket": t(&h["FAILURE_BUCKET_ID"]), "process": t(&h["PROCESS_NAME"]), "bugcheckStr": t(&h["BUGCHECK_STR"]), "error": t(&h["error"]) })
}
pub fn deep_analyze() -> Value {
    if !cfg!(windows) { return json!({ "unsupported": true }); }
    let last = LAST.lock().unwrap().0.clone();
    let mut f = last.unwrap_or_else(collect);
    if !f["error"].is_null() { return json!({ "error": f["error"] }); }
    let cdb = t(&f["cdb"]);
    if cdb.is_empty() { return json!({ "error": "没有找到 WinDbg，请先安装 WinDbg" }); }
    // 最近 5 个转储文件；没有 Minidump 时用 1001 记录的转储路径（可能是 MEMORY.DMP）
    let mut files: Vec<String> = arr(&f["minidumps"]).iter().map(|d| t(&d["path"])).collect();
    if files.is_empty() { for b in arr(&f["bugchecks"]) { let d = t(&b["dump"]); if !d.is_empty() && !files.contains(&d) { files.push(d); } } }
    files.truncate(5);
    // Minidump 目录普通用户无法读取时，按默认位置让管理员脚本去找
    let expr = if files.is_empty() { "Get-ChildItem -LiteralPath (Join-Path $env:SystemRoot 'Minidump') -Filter *.dmp -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 5 | ForEach-Object { $_.FullName }".into() } else { files.iter().map(|x| psq(x)).collect::<Vec<_>>().join(", ") };
    let r = ps_elevated(&deep_script(&cdb, &expr, &s(&std::env::temp_dir().join("aitools-symbols"))), 40 * 60_000);
    if yes(&r["canceled"]) { return json!({ "canceled": true }); }
    if !r["error"].is_null() { return json!({ "error": r["error"] }); }
    let res = arr(&r["results"]);
    if res.is_empty() { return json!({ "error": "没有找到可以分析的蓝屏转储文件" }); }
    let mut l = LAST.lock().unwrap();
    for h in &res { l.1.insert(format!("{}|{}", t(&h["path"]).to_lowercase(), t(&h["time"])), parse_deep(h)); }
    // 普通用户读不到 Minidump 时，让分析结果也能对应到蓝屏记录
    if arr(&f["minidumps"]).is_empty() { f["minidumps"] = res.iter().map(|h| json!({ "path": h["path"], "time": h["time"], "size": 0 })).collect(); }
    let mut o = analyze(&f, &l.1);
    o["analyzedNow"] = json!(res.len());
    o["failedNow"] = json!(res.iter().filter(|h| !t(&h["error"]).is_empty() || ["IMAGE_NAME", "MODULE_NAME", "PROBABLY"].iter().all(|k| t(&h[*k]).is_empty())).count());
    l.0 = Some(f);
    o
}
/// 把 Minidump 和诊断结果复制到桌面的文件夹（Minidump 需要管理员权限才能读取）
pub fn export(desktop: &str, report: &str) -> Value {
    if !cfg!(windows) { return json!({ "unsupported": true }); }
    let dir = format!("{desktop}\\AiTools-蓝屏诊断-{}", Local::now().format("%Y%m%d-%H%M"));
    let r = ps_elevated(&t(&DEF["export"]).replace("__DST__", &psq(&dir)), 300_000);
    if yes(&r["canceled"]) { return json!({ "canceled": true }); }
    if !r["error"].is_null() { return json!({ "error": r["error"] }); }
    let _ = std::fs::write(std::path::Path::new(&dir).join("诊断结果.txt"), format!("\u{feff}{}", report.replace('\n', "\r\n")));
    json!({ "ok": true, "dir": dir, "copied": n(&r["copied"]) as i64 })
}
/// 诊断结果的文字版（导出时附带）
pub fn report_text(r: &Value) -> String {
    let mut l = vec![format!("AiTools 蓝屏诊断  {}", Local::now().format("%Y/%-m/%-d %H:%M:%S")), t(&r["os"]), String::new(), format!("最近 60 天蓝屏 {} 次，意外关机或重启 {} 次", t(&r["count"]), t(&r["unexpected"])), String::new()];
    for c in arr(&r["crashes"]) {
        l.push(format!("{}  {} {}", when(&c["time"]), t(&c["code"]), t(&c["name"])));
        l.push(format!("  参数：{}", strings(&c["params"]).join(", ")));
        l.push(format!("  {}", t(&c["cause"])));
        let d = &c["driver"];
        if d.is_object() { let b = t(&d["bucket"]); l.push(format!("  导致蓝屏的驱动：{}（{}）{}", t(&d["name"]), t(&d["who"]), if b.is_empty() { b } else { format!("  {b}") })); }
        if !t(&c["dump"]).is_empty() { l.push(format!("  转储文件：{}", t(&c["dump"]))); }
        l.push(String::new());
    }
    for c in arr(&r["checks"]) {
        l.push(format!("[{}] {}", match str_of(&c, "status") { "ok" => "正常", "warn" => "注意", "fail" => "问题", "info" => "信息", x => x }, t(&c["title"])));
        let d = t(&c["detail"]);
        if !d.is_empty() { l.extend(d.split('\n').map(|x| format!("  {x}"))); }
    }
    l.push(String::new());
    for a in arr(&r["advice"]) { l.push(t(&a["title"])); l.extend(strings(&a["items"]).iter().map(|x| format!("  · {x}"))); }
    l.join("\n")
}
