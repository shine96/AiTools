//! macOS：扫描已安装应用（含系统应用）、查找残留、卸载
use crate::util::*;
use rayon::prelude::*;
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

fn find_apps(dir: &Path, depth: usize, out: &mut Vec<String>) {
    for p in children(dir) {
        let Ok(md) = p.symlink_metadata() else { continue };
        if md.file_type().is_symlink() { continue; } // 跳过指向其它应用的快捷方式
        if s(&p).ends_with(".app") { out.push(s(&p)); } else if depth > 1 && md.is_dir() { find_apps(&p, depth - 1, out); }
    }
}
fn read_plist(app: &str) -> Value {
    let r = run("/usr/bin/plutil", &["-convert", "json", "-o", "-", &format!("{app}/Contents/Info.plist")], 60_000);
    if r.code != 0 { return json!({}); }
    serde_json::from_slice(&r.stdout).unwrap_or_else(|_| json!({}))
}
/// 读取 SIP 保护标记（restricted 表示系统保护，无法删除）
fn read_flags(paths: &[String]) -> HashMap<String, String> {
    let mut m = HashMap::new();
    for chunk in paths.chunks(200) {
        let mut args = vec!["-f", "%Sf\t%N"];
        args.extend(chunk.iter().map(|x| x.as_str()));
        for l in run("/usr/bin/stat", &args, 60_000).out().lines() {
            if let Some((f, n)) = l.split_once('\t') { m.insert(n.to_string(), f.to_string()); }
        }
    }
    m
}
fn brew_bin() -> Option<&'static str> { ["/opt/homebrew/bin/brew", "/usr/local/bin/brew"].into_iter().find(|b| Path::new(b).exists()) }
const BREW_ENV: &[(&str, &str)] = &[("HOMEBREW_NO_AUTO_UPDATE", "1")];
/// Homebrew cask 安装的应用 → { "Foo.app": "foo" }
fn brew_casks() -> HashMap<String, String> {
    let mut m = HashMap::new();
    let Some(b) = brew_bin() else { return m };
    let r = run_env(b, &["info", "--cask", "--json=v2", "--installed"], 60_000, BREW_ENV);
    let j: Value = serde_json::from_slice(&r.stdout).unwrap_or_default();
    for c in j["casks"].as_array().into_iter().flatten() {
        for a in c["artifacts"].as_array().into_iter().flatten() {
            for x in a["app"].as_array().into_iter().flatten() {
                if let (Some(n), Some(t)) = (x.as_str().or_else(|| x["target"].as_str()), c["token"].as_str()) { m.insert(base(n), t.into()); }
            }
        }
    }
    m
}

pub fn scan_apps(on: Progress) -> Vec<Value> {
    on(json!({ "pct": 0, "next": 10, "text": "正在查找应用…" }));
    let mut paths = vec![];
    let dirs: [(PathBuf, usize); 5] = [("/Applications".into(), 2), (home().join("Applications"), 2), ("/System/Applications".into(), 2),
        ("/System/Library/CoreServices".into(), 1), ("/System/Library/CoreServices/Applications".into(), 1)];
    for (d, n) in &dirs { find_apps(d, *n, &mut paths); }
    let mut seen = HashSet::new();
    paths.retain(|p| seen.insert(p.clone()));
    let total = paths.len();
    on(json!({ "pct": 10, "next": 25, "text": format!("找到 {total} 个应用，正在读取来源信息…") }));
    let (flags, casks) = rayon::join(|| read_flags(&paths), brew_casks);
    on(json!({ "pct": 25, "text": "正在读取应用信息…" }));
    let done = AtomicUsize::new(0);
    paths.par_iter().map(|p| {
        let info = read_plist(p);
        let b = base(p);
        let n = done.fetch_add(1, Ordering::SeqCst) + 1;
        if n % 4 == 0 || n == total { on(json!({ "pct": 25.0 + 75.0 * n as f64 / total as f64, "text": format!("正在读取应用信息 {n}/{total}"), "current": b })); }
        let get = |ks: &[&str]| -> String {
            ks.iter().find_map(|k| match &info[*k] { Value::String(x) if !x.is_empty() => Some(x.clone()), Value::Number(x) => Some(x.to_string()), _ => None }).unwrap_or_default()
        };
        let system = p.starts_with("/System/") || flags.get(p).is_some_and(|f| f.contains("restricted"));
        let cask = casks.get(&b);
        let source = if system { "系统" } else if Path::new(p).join("Contents/_MASReceipt").exists() { "App Store" } else if cask.is_some() { "Homebrew" } else { "手动安装" };
        let name = Some(get(&["CFBundleDisplayName", "CFBundleName"])).filter(|x| !x.is_empty()).unwrap_or_else(|| b.trim_end_matches(".app").into());
        let bid = get(&["CFBundleIdentifier"]);
        json!({ "id": p, "name": name, "version": get(&["CFBundleShortVersionString", "CFBundleVersion"]), "publisher": bid, "bundleId": bid,
            "catHint": get(&["LSApplicationCategoryType"]), "location": p, "system": system, "source": source, "cask": cask, "size": null,
            "uninstallable": !system, "blockReason": if system { "macOS 系统应用受系统完整性保护（SIP），无法卸载" } else { "" } })
    }).collect()
}

pub fn app_sizes(ids: &[String], _apps: &[Value]) -> Value {
    let v: Vec<(String, Value)> = ids.par_iter().map(|p| {
        let r = run("/usr/bin/du", &["-sk", p], 120_000).out();
        (p.clone(), json!(r.split_whitespace().next().and_then(|x| x.parse::<u64>().ok()).unwrap_or(0) * 1024))
    }).collect();
    Value::Object(v.into_iter().collect::<Map<_, _>>())
}

/// 查找应用残留文件
pub fn find_leftovers(app: &Value) -> Vec<Value> {
    let lib = home().join("Library");
    let b = str_of(app, "bundleId");
    let n = base(str_of(app, "location"));
    let names: Vec<&str> = [b, n.trim_end_matches(".app"), str_of(app, "name")].into_iter().filter(|x| x.encode_utf16().count() >= 3).collect();
    let matches = |n: &str| {
        let c = [".plist", ".savedState", ".binarycookies"].iter().find_map(|x| n.strip_suffix(x)).unwrap_or(n);
        names.contains(&c) || (!b.is_empty() && (c.starts_with(&format!("{b}.")) || c.ends_with(&format!(".{b}"))))
    };
    let mut found: Vec<PathBuf> = vec![];
    for d in ["Application Support", "Caches", "Preferences", "Preferences/ByHost", "Logs", "Saved Application State", "Containers", "Group Containers", "HTTPStorages", "WebKit", "Cookies", "LaunchAgents", "Application Scripts"] {
        for p in children(&lib.join(d)) { if matches(&base(&s(&p))) { found.push(p); } }
    }
    // Group Containers 通常形如 TEAMID.com.foo，额外按包含关系匹配
    if !b.is_empty() {
        for p in children(&lib.join("Group Containers")) { if !found.contains(&p) && base(&s(&p)).contains(b) { found.push(p); } }
    }
    let mut r: Vec<(String, u64)> = found.par_iter().map(|p| (s(p), size_of(p))).collect();
    r.sort_by(|a, b| b.1.cmp(&a.1));
    r.into_iter().map(|(p, z)| json!({ "path": p, "size": z })).collect()
}

fn is_running(app: &Value) -> bool {
    let r = run("/usr/bin/pgrep", &["-f", &format!("{}/Contents/MacOS/", str_of(app, "location"))], 60_000);
    r.code == 0 && !r.out().trim().is_empty()
}
fn quit_app(app: &Value) -> Result<(), String> {
    if !is_running(app) { return Ok(()); }
    let b = str_of(app, "bundleId").replace('"', "");
    if !b.is_empty() { run("/usr/bin/osascript", &["-e", &format!("tell application id \"{b}\" to quit")], 15_000); }
    for _ in 0..10 { if !is_running(app) { return Ok(()); } std::thread::sleep(Duration::from_millis(500)); }
    if is_running(app) { Err("应用仍在运行，请先手动退出后再卸载".into()) } else { Ok(()) }
}

/// 卸载：退出应用 → (Homebrew 卸载 | 移到废纸篓 | Finder 授权删除) → 清理选中的残留
pub fn uninstall(app: &Value, leftovers: &[String], _silent: bool) -> Result<Value, String> {
    if app["uninstallable"].as_bool() != Some(true) { return Err(Some(str_of(app, "blockReason")).filter(|x| !x.is_empty()).unwrap_or("该应用不可卸载").into()); }
    quit_app(app)?;
    let loc = str_of(app, "location");
    let mut log: Vec<String> = vec![];
    let mut removed = false;
    if let (Some(cask), Some(b)) = (app["cask"].as_str(), brew_bin()) {
        let r = run_env(b, &["uninstall", "--cask", cask], 300_000, BREW_ENV);
        log.push(format!("brew uninstall --cask {cask}{}", if r.code != 0 { format!(" 失败：{}", r.err().trim()) } else { " 成功".into() }));
        removed = r.code == 0 && !exists(Path::new(loc));
    }
    if !removed {
        match trash_path(loc) {
            Ok(()) => log.push(format!("已移到废纸篓：{loc}")),
            Err(e) => {
                // 权限不足（如 root 拥有的应用）→ 通过 Finder 删除，系统会弹出密码框
                let posix = loc.replace('\\', "\\\\").replace('"', "\\\"");
                let r = run("/usr/bin/osascript", &["-e", &format!("tell application \"Finder\" to delete (POSIX file \"{posix}\" as alias)")], 120_000);
                let err = r.err();
                if r.code != 0 && (err.contains("-128") || err.to_lowercase().contains("user canceled") || err.contains("用户已取消")) {
                    log.push("已在密码确认窗口中取消".into());
                    return Ok(json!({ "ok": false, "canceled": true, "log": log, "failed": [] }));
                }
                if r.code != 0 { return Err(format!("删除失败：{}", if err.trim().is_empty() { &e } else { err.trim() })); }
                log.push(format!("已通过 Finder 移到废纸篓：{loc}"));
            }
        }
    }
    let mut failed = vec![];
    for p in leftovers {
        match trash_path(p) { Ok(()) => log.push(format!("残留已清理：{p}")), Err(e) => failed.push(json!({ "path": p, "error": e })) }
    }
    Ok(json!({ "ok": true, "log": log, "failed": failed }))
}
