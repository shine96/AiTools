//! Windows：扫描已安装软件（注册表 Win32 程序 + 应用商店 / 系统 UWP 应用）、查找残留、卸载
//! 整理数据的代码与平台无关，便于在任何系统上测试
#![cfg_attr(not(windows), allow(dead_code))]
use crate::hardware::{n, t};
use crate::leftovers_win::{base_w, env, kids};
use crate::util::*;
use crate::winps::{parse_json, ps, psq};
use regex::Regex;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::path::Path;
use std::sync::LazyLock;

macro_rules! rx { ($s:expr) => {{ static R: LazyLock<Regex> = LazyLock::new(|| Regex::new($s).unwrap()); &*R }}; }
pub static DEF: LazyLock<Value> = LazyLock::new(|| serde_json::from_str(include_str!("../assets/apps_win.json")).unwrap());

fn is_guid(x: &str) -> bool { rx!(r"(?i)^\{?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}?$").is_match(x) }
fn msi_guid(key: &str, un: &str) -> Option<String> { let r = rx!(r"(?i)\{[0-9A-F-]{36}\}"); r.find(key).or_else(|| r.find(un)).map(|m| m.as_str().into()) }
/// 注册表条目分类：只有 Microsoft 发布的隐藏组件 / Windows 自带组件才算「系统」。返回 (系统, MSI, 不能卸载的原因)
fn classify(r: &Value) -> (bool, bool, &'static str) {
    let ms = rx!("(?i)^Microsoft( Corporation)?$").is_match(t(&r["publisher"]).trim());
    let (un, quiet) = (t(&r["uninstall"]), t(&r["quiet"]));
    let msi = r["msi"] == json!(1) || un.to_lowercase().contains("msiexec");
    let system = ms && (r["sys"] == json!(1) || rx!("(?i)^(Windows |Microsoft Update Health|Update for Windows|Microsoft Windows Desktop Runtime)|PC Health Check|Windows PC 健康状况检查").is_match(&t(&r["name"])));
    let can = !un.is_empty() || !quiet.is_empty() || (msi && msi_guid(&t(&r["key"]), &un).is_some());
    let why = if !can { "没有找到卸载程序，请到软件自带的卸载入口卸载" } else if r["noRemove"] == json!(1) && un.is_empty() && quiet.is_empty() { "该软件禁止卸载" } else { "" };
    (system, msi, why)
}
pub fn parse_registry(rows: &[Value]) -> Vec<Value> {
    let (mut out, mut seen) = (vec![], HashSet::new());
    // 先处理可见条目，再处理隐藏条目：同名同版本时保留可见的那个
    let mut rows: Vec<&Value> = rows.iter().collect();
    rows.sort_by_key(|r| r["sys"] == json!(1));
    for r in rows {
        if !t(&r["parent"]).is_empty() || rx!("(?i)Update|Hotfix").is_match(&t(&r["release"])) { continue; } // 跳过补丁
        let name = t(&r["name"]).trim().to_string();
        if name.is_empty() || is_guid(&name) || !seen.insert(format!("{name}|{}", t(&r["version"])).to_lowercase()) { continue; }
        let (system, msi, why) = classify(r);
        let runtime = rx!(r"(?i)Redistributable|Runtime|\.NET|Windows SDK|WebView2|Visual C\+\+|DirectX|Windows Driver").is_match(&name);
        let size = n(&r["size"]);
        out.push(json!({ "id": format!("{}:{}", t(&r["hive"]), t(&r["key"])), "kind": "win32", "name": name, "version": t(&r["version"]), "publisher": t(&r["publisher"]), "location": t(&r["location"]), "hive": r["hive"], "key": t(&r["key"]),
            "uninstallString": t(&r["uninstall"]), "quietString": t(&r["quiet"]), "msi": msi, "icon": rx!(r#"^"|"?,-?[0-9]+$|"$"#).replace_all(&t(&r["icon"]), ""), "size": if size > 0.0 { json!((size * 1024.0) as u64) } else { Value::Null }, "system": system,
            "source": if system { "系统组件" } else if runtime { "运行库" } else if r["hive"] == "HKCU" { "当前用户" } else { "桌面程序" }, "uninstallable": why.is_empty(), "blockReason": why }));
    }
    out
}
pub fn parse_appx(rows: &[Value]) -> Vec<Value> {
    rows.iter().filter_map(|a| {
        let mut name = t(&a["display"]).trim().to_string();
        if name.is_empty() || name.starts_with("ms-resource:") { name = t(&a["name"]); }
        let (sys, fixed) = (a["sig"] == "System", a["nonRemovable"] == json!(true));
        // 名称解析不出来、又没有可启动界面的系统包是 Windows 内部组件，列出来只会是一串 GUID
        if is_guid(&name) {
            if sys || fixed || a["hasApp"] != json!(true) { return None; }
            let f = t(&a["family"]);
            name = if f.is_empty() { t(&a["name"]) } else { f }.split('_').next().unwrap().into();
        }
        let system = sys || fixed;
        let p = t(&a["publisher"]);
        Some(json!({ "id": format!("appx:{}", t(&a["full"])), "kind": "appx", "name": name, "version": t(&a["version"]), "publisher": rx!("^CN=([^,]+).*$").replace(&p, "$1"), "location": t(&a["location"]), "packageFullName": a["full"], "size": null, "system": system,
            "source": if system { "系统应用" } else if a["sig"] == "Store" { "应用商店" } else { "UWP 应用" }, "uninstallable": !fixed, "blockReason": if fixed { "Windows 不允许卸载这个内置组件" } else { "" } }))
    }).collect()
}
/// PowerShell 运行期间拿不到细分进度，用阶段进度 + 界面缓慢推进
pub fn scan_apps(on: Progress) -> Vec<Value> {
    on(json!({ "pct": 2, "next": 90, "text": "正在读取已安装的桌面程序和应用商店应用…" }));
    let done = std::sync::atomic::AtomicUsize::new(0);
    let get = |k: &str, label: &str| {
        let r = parse_json(&ps(str_of(&DEF, k), 120_000).stdout);
        let d = done.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
        on(json!({ "pct": 5 + d * 45, "next": if d < 2 { 95 } else { 100 }, "text": label }));
        r
    };
    let (reg, appx) = std::thread::scope(|sc| { let h = sc.spawn(|| get("reg", "已读取桌面程序")); let x = get("appx", "已读取应用商店应用"); (h.join().unwrap_or_default(), x) });
    let mut v = parse_registry(&reg);
    v.extend(parse_appx(&appx));
    v
}
pub fn app_sizes(ids: &[String], apps: &[Value]) -> Value {
    let mut o = json!({});
    for id in ids { o[id] = json!(apps.iter().find(|a| str_of(a, "id") == id).map(|a| str_of(a, "location")).filter(|l| !l.is_empty()).map(|l| size_of(Path::new(l))).unwrap_or(0)); }
    o
}

/// 卸载前预览的数据目录
pub fn find_leftovers(a: &Value) -> Vec<Value> {
    let (name, loc) = (t(&a["name"]), t(&a["location"]));
    let local = env("LOCALAPPDATA");
    let mut found: Vec<String> = vec![];
    if a["kind"] == "appx" {
        // UWP 数据目录：%LOCALAPPDATA%\Packages\<PackageFamilyName>
        let fam = t(&a["packageFullName"]).split('_').next().unwrap().to_lowercase();
        if !fam.is_empty() { found = kids(&format!("{local}\\Packages")).into_iter().filter(|p| base_w(p).to_lowercase().starts_with(&(fam.clone() + "_"))).collect(); }
    } else {
        let c = rx!(r"(?i)\s*[\(\[]?v?[0-9]+(\.[0-9]+)+.*$").replace(&name, "").into_owned();
        let c = rx!(r"(?i)\s+(x64|x86|64-bit|32-bit)$").replace(&c, "").trim().to_lowercase();
        let names: HashSet<String> = [c, base_w(&loc).to_lowercase()].into_iter().filter(|x| x.encode_utf16().count() >= 3).collect();
        let publ = t(&a["publisher"]).to_lowercase();
        let short = rx!(r"(?i)[,.]?\s*(inc|ltd|llc|corporation|corp|co)\.?$").replace(&publ, "").trim().to_string();
        for r in [env("APPDATA"), local.clone(), env("ProgramData"), if local.is_empty() { local.clone() } else { format!("{local}\\Programs") }].iter().filter(|r| !r.is_empty()) {
            for p in kids(r) {
                let b = base_w(&p).to_lowercase();
                if names.contains(&b) { found.push(p); }
                else if !publ.is_empty() && b == short { found.extend(kids(&p).into_iter().filter(|c| names.contains(&base_w(c).to_lowercase()))); } // 发行商目录下的同名子目录
            }
        }
        if !loc.is_empty() && crate::leftovers_win::there(&loc) { found.push(loc); }
    }
    let mut seen = HashSet::new();
    found.retain(|p| seen.insert(p.clone()) && !rx!(r"(?i)\\(Microsoft|Windows|Packages|Programs)$").is_match(p));
    let mut r: Vec<Value> = found.iter().map(|p| json!({ "path": p, "size": size_of(Path::new(p)) })).collect();
    r.sort_by_key(|x| std::cmp::Reverse(x["size"].as_u64()));
    r
}

/// 将卸载命令拆分为 exe 与参数
pub fn split_command(c: &str) -> (String, String) {
    let c = c.trim();
    if let Some(r) = c.strip_prefix('"') { return r.split_once('"').map(|(a, b)| (a.into(), b.trim().into())).unwrap_or((r.into(), String::new())); }
    if let Some(m) = rx!(r"(?i)^(.*?\.exe)\s*(.*)$").captures(c) { return (m[1].into(), m[2].into()); }
    c.split_once(' ').map(|(a, b)| (a.into(), b.into())).unwrap_or((c.into(), String::new()))
}
/// 构造卸载命令；silent 时尽量使用静默参数实现“一键卸载”
pub fn build_command(a: &Value, silent: bool) -> (String, String) {
    let (un, quiet) = (str_of(a, "uninstallString"), str_of(a, "quietString"));
    if a["msi"] == json!(true) { if let Some(g) = msi_guid(str_of(a, "key"), un) { return ("msiexec.exe".into(), format!("/x {g} {}", if silent { "/qb /norestart" } else { "" }).trim().into()); } }
    if (silent || un.is_empty()) && !quiet.is_empty() { return split_command(quiet); }
    let (exe, mut args) = split_command(un);
    if silent {
        let b = base_w(&exe).to_lowercase();
        if rx!(r"^unins[0-9]+\.exe$").is_match(&b) && !args.to_uppercase().contains("VERYSILENT") { args += " /VERYSILENT /SUPPRESSMSGBOXES /NORESTART"; } // Inno Setup
        else if rx!(r"^(uninst|uninstall)[^\\]*\.exe$").is_match(&b) && !rx!(r"(^|\s)/S(\s|$)").is_match(&args) { args += " /S"; } // NSIS
    }
    (exe, args.trim().into())
}
pub fn reg_root(hive: &str) -> &'static str {
    match hive { "HKLM" => "HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall", "HKLM32" => "HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall", "HKCU" => "HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall", _ => "" }
}
/// 运行卸载程序并核实结果。不能只看退出码：很多卸载程序点了「取消」也返回 0；NSIS 和 Inno Setup 会把自己复制到临时目录运行，原进程立刻退出。
/// 因此等卸载程序及其临时副本全部结束，再检查注册表里的卸载记录是否已被删除。输出 status = removed | reboot | canceled | failed
pub fn uninstall_script(a: &Value, exe: &str, args: &str) -> String {
    let hive = str_of(a, "hive");
    let arg = format!("{} {}", if args.is_empty() { String::new() } else { format!("-ArgumentList {}", psq(args)) }, if hive == "HKCU" { "" } else { "-Verb RunAs" }); // HKLM 软件需要管理员权限，会弹出 UAC
    str_of(&DEF, "uninstall").replace("__KEY__", &psq(&format!("{}\\{}", reg_root(hive), str_of(a, "key")))).replace("__LOC__", &psq(str_of(a, "location"))).replace("__EXE__", &psq(exe)).replace("__ARGS__", &arg)
}
/// 返回 { ok, canceled, log, failed }；只有确认卸载成功后才清理残留
pub fn uninstall(a: &Value, leftovers: &[String], silent: bool) -> Result<Value, String> {
    let mut log: Vec<String> = vec![];
    if a["kind"] == "appx" {
        let full = str_of(a, "packageFullName");
        let r = ps(&format!("Remove-AppxPackage -Package {} -ErrorAction Stop", psq(full)), 300_000);
        if r.code != 0 {
            if rx!("(?i)0x80073CFA|0x80070032|cannot be uninstalled|无法卸载|part of Windows").is_match(&r.stderr) { return Err("这是 Windows 内置组件，Windows 不允许卸载".into()); }
            if rx!("(?i)0x80073D19|another user").is_match(&r.stderr) { return Err("该应用由其他用户或系统预装，需要管理员权限卸载".into()); }
            return Err(format!("卸载失败：{}", r.first_err()));
        }
        log.push(format!("已移除应用包 {full}"));
    } else {
        let (exe, args) = build_command(a, silent);
        if exe.is_empty() { return Err("缺少卸载命令".into()); }
        log.push(format!("运行：{exe} {args}"));
        let r = ps(&uninstall_script(a, &exe, &args), 65 * 60_000);
        let v = r.last_json().unwrap_or(json!({}));
        let code = v["code"].as_i64();
        match str_of(&v, "status") {
            "canceled" => {
                log.push(if code == Some(1223) { "已在权限确认窗口中取消" } else { "卸载已取消，软件仍然保留" }.into());
                return Ok(json!({ "ok": false, "canceled": true, "log": log, "failed": [] }));
            }
            "reboot" => log.push("卸载程序已完成，需要重启电脑才能彻底移除".into()),
            "removed" => log.push("卸载完成，已确认软件已移除".into()),
            _ => { let m = r.first_err(); return Err(format!("卸载未完成{}{}", code.filter(|c| *c != -1).map(|c| format!("（退出码 {c}）")).unwrap_or_default(), if m.is_empty() { String::new() } else { format!("：{m}") })); }
        }
    }
    let mut failed = vec![];
    for p in leftovers.iter().filter(|p| exists(Path::new(p))) { match trash_path(p) { Ok(()) => log.push(format!("残留已清理：{p}")), Err(e) => failed.push(json!({ "path": p, "error": e })) } }
    Ok(json!({ "ok": true, "log": log, "failed": failed }))
}
