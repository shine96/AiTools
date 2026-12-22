//! Linux：扫描已安装的图形应用（.desktop 启动器）、查找残留、卸载
//!   系统软件包（deb / rpm / pacman）：通过包管理器卸载，需要管理员授权（pkexec 弹出密码框）；Flatpak / Snap：用各自的命令
//!   AppImage：把 AppImage 文件和它的启动器移到回收站；其它只在用户目录里的启动器：只移除启动器
#![cfg_attr(not(target_os = "linux"), allow(dead_code))]
use crate::util::*;
use rayon::prelude::*;
use regex::Regex;
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

macro_rules! rx { ($s:expr) => {{ static R: LazyLock<Regex> = LazyLock::new(|| Regex::new($s).unwrap()); &*R }}; }
fn exec(cmd: &str, args: &[&str], ms: u64) -> Output { run_env(cmd, args, ms, &[("LC_ALL", "C")]) }
fn which(bin: &str) -> Option<String> {
    let path = std::env::var("PATH").unwrap_or_default();
    let r = path.split(':').chain(["/usr/bin", "/bin", "/usr/sbin", "/sbin", "/usr/local/bin", "/snap/bin"]).filter(|d| !d.is_empty()).map(|d| format!("{d}/{bin}")).find(|p| Path::new(p).is_file());
    r
}
fn xdg(k: &str, d: &str) -> PathBuf { std::env::var(k).ok().filter(|x| !x.is_empty()).map(PathBuf::from).unwrap_or_else(|| home().join(d)) }
fn user_apps() -> PathBuf { xdg("XDG_DATA_HOME", ".local/share").join("applications") }
fn h(p: &str) -> String { s(&home().join(p)) }

/// 解析 .desktop 文件的 [Desktop Entry] 段
pub fn parse_desktop(x: &str) -> HashMap<String, String> {
    let (mut out, mut main) = (HashMap::new(), false);
    for l in x.split('\n').map(str::trim) {
        if l.starts_with('[') { main = l == "[Desktop Entry]"; continue; }
        if !main || l.starts_with('#') { continue; }
        if let Some((k, v)) = l.split_once('=').filter(|p| !p.0.is_empty()) { out.entry(k.trim().to_string()).or_insert(v.trim().to_string()); }
    }
    out
}
/// 优先使用中文名称
pub fn local_name(e: &HashMap<String, String>) -> String {
    let lang = ["LANGUAGE", "LC_ALL", "LC_MESSAGES", "LANG"].iter().filter_map(|k| std::env::var(k).ok()).find(|x| !x.is_empty()).unwrap_or_default();
    let lang = lang.split(':').next().unwrap().split('.').next().unwrap();
    let mut c = vec![];
    if !lang.is_empty() { c.push(format!("Name[{lang}]")); c.push(format!("Name[{}]", lang.split('_').next().unwrap())); }
    c.extend(["Name[zh_CN]", "Name[zh]", "Name"].map(String::from));
    c.iter().filter_map(|k| e.get(k)).find(|x| !x.is_empty()).cloned().unwrap_or_default()
}
/// Exec 行里的程序路径（去掉 env、引号和 %U 之类的占位符）
pub fn exec_target(x: &str) -> String {
    let parts: Vec<&str> = rx!(r#""[^"]*"|\S+"#).find_iter(x).map(|m| { let p = m.as_str(); let p = p.strip_prefix('"').unwrap_or(p); p.strip_suffix('"').unwrap_or(p) }).collect();
    let var = |p: &&str| rx!("^[A-Za-z_][A-Za-z0-9_]*=").is_match(p);
    let mut it = parts.iter().copied().skip(if parts.first() == Some(&"env") { 1 } else { 0 }).skip_while(var);
    it.next().unwrap_or("").into()
}
/// 桌面环境的核心组件：卸载后可能导致系统无法正常使用
pub fn is_core(p: &str) -> bool {
    rx!("(?i)^(gnome-(shell|control-center|session|settings-daemon|terminal|system-monitor|disk-utility|software|initial-setup|keyring)|nautilus|kde|plasma|systemsettings|dolphin|konsole|kwin|xfce4|xfwm4|thunar|lxqt|lxde|cinnamon|nemo|mate-|caja|budgie|ubuntu-|yelp|software-properties|update-manager|update-notifier|ibus|fcitx|xdg-|desktop-file|policykit|polkit|network-manager|nm-|pulseaudio|pipewire|wireplumber|bluez|blueman|gdm|lightdm|sddm|apport|snap-store|snapd|firmware|language-selector|deepin-|dde-|ukui-|gsettings|dconf|libreoffice-common|systemd|dbus|xorg|xserver|x11-|gparted|synaptic|plymouth|cups|system-config-|yast|pamac|discover)").is_match(p)
}

/// 批量查询文件属于哪个软件包
fn owners(files: &[String]) -> (HashMap<String, String>, Option<&'static str>) {
    let mut o = HashMap::new();
    if files.is_empty() { return (o, None); }
    let batch = |bin: &str, flag: &str| -> String { files.chunks(200).map(|c| { let mut a = vec![flag]; a.extend(c.iter().map(String::as_str)); exec(bin, &a, 60_000).out() }).collect() };
    if let Some(b) = which("dpkg-query") {
        for m in batch(&b, "-S").lines().filter_map(|l| rx!("^(.+?): (/.+)$").captures(l)) { o.insert(m[2].to_string(), rx!(":[a-z0-9]+$").replace(m[1].split(',').next().unwrap().trim(), "").into_owned()); }
        return (o, Some("apt"));
    }
    if let Some(b) = which("rpm") {
        o = files.par_iter().filter_map(|f| { let r = exec(&b, &["-qf", "--qf", "%{NAME}\\n", f], 60_000); let n = r.out().trim().lines().next().unwrap_or("").to_string(); if r.code == 0 && !n.is_empty() && !n.contains("not owned") { Some((f.clone(), n)) } else { None } }).collect();
        return (o, Some(if which("dnf").is_some() { "dnf" } else if which("zypper").is_some() { "zypper" } else { "rpm" }));
    }
    if let Some(b) = which("pacman") {
        for m in batch(&b, "-Qo").lines().filter_map(|l| rx!(r"^(/.+?) is owned by (\S+) ").captures(l)) { o.insert(m[1].to_string(), m[2].to_string()); }
        return (o, Some("pacman"));
    }
    (o, None)
}
#[derive(Default, Clone, Debug, PartialEq)]
pub struct Pkg { pub version: String, pub size: u64, pub essential: bool }
/// 软件包的版本、大小、优先级
fn package_info(pkgs: &[String], manager: &str) -> HashMap<String, Pkg> {
    if pkgs.is_empty() { return HashMap::new(); }
    let (bin, args): (&str, &[&str]) = match manager {
        "apt" => ("dpkg-query", &["-W", "-f", "${Package}\\t${Version}\\t${Installed-Size}\\t${Priority}\\t${Essential}\\n"]),
        "pacman" => ("pacman", &["-Qi"]),
        _ => ("rpm", &["-q", "--qf", "%{NAME}\\t%{VERSION}-%{RELEASE}\\t%{SIZE}\\n"]),
    };
    let Some(b) = which(bin) else { return HashMap::new() };
    let mut a = args.to_vec();
    a.extend(pkgs.iter().map(String::as_str));
    parse_info(&exec(&b, &a, 60_000).out(), manager)
}
pub fn parse_info(x: &str, manager: &str) -> HashMap<String, Pkg> {
    if manager == "pacman" {
        return rx!(r"\n\n+").split(x).filter_map(|b| {
            let g = |k: &str| b.lines().filter_map(|l| l.split_once(':')).find(|p| p.0.trim_end() == k).map(|p| p.1.trim().to_string()).unwrap_or_default();
            let size = rx!(r"([0-9.]+)\s*(B|KiB|MiB|GiB)").captures(&g("Installed Size")).map(|m| (m[1].parse::<f64>().unwrap_or(0.0) * match &m[2] { "KiB" => 1024.0, "MiB" => 1048576.0, "GiB" => 1073741824.0, _ => 1.0 }).round() as u64).unwrap_or(0);
            Some((g("Name"), Pkg { version: g("Version"), size, essential: false })).filter(|p| !p.0.is_empty())
        }).collect();
    }
    let apt = manager == "apt";
    x.lines().filter_map(|l| {
        let f: Vec<&str> = l.split('\t').collect();
        if f.len() < 3 || f[0].is_empty() { return None; }
        let g = |i: usize| f.get(i).copied().unwrap_or("");
        Some((f[0].to_string(), Pkg { version: f[1].into(), size: f[2].parse::<u64>().unwrap_or(0) * if apt { 1024 } else { 1 }, essential: apt && (g(4) == "yes" || matches!(g(3), "required" | "important")) }))
    }).collect()
}

/// 查找图标文件
fn find_icon(name: &str, extra: &[String]) -> String {
    if name.is_empty() { return String::new(); }
    if name.starts_with('/') { return if Path::new(name).exists() { name.into() } else { String::new() }; }
    let dirs = ["/usr/share/icons/hicolor".to_string(), "/usr/local/share/icons/hicolor".into(), h(".local/share/icons/hicolor"), "/var/lib/flatpak/exports/share/icons/hicolor".into(), h(".local/share/flatpak/exports/share/icons/hicolor")];
    for b in extra.iter().chain(&dirs) {
        for z in ["256x256", "128x128", "96x96", "64x64", "48x48", "scalable", "512x512", "32x32"] { for e in ["png", "svg"] { let p = format!("{b}/{z}/apps/{name}.{e}"); if Path::new(&p).exists() { return p; } } }
    }
    ["png", "svg", "xpm"].iter().map(|e| format!("/usr/share/pixmaps/{name}.{e}")).find(|p| Path::new(p).exists()).unwrap_or_default()
}

struct Entry { file: String, id: String, kind: &'static str, e: HashMap<String, String> }
fn read_entries() -> Vec<Entry> {
    let dirs: [(String, &'static str); 6] = [("/usr/share/applications".into(), "system"), ("/usr/local/share/applications".into(), "local"), ("/var/lib/flatpak/exports/share/applications".into(), "flatpak-system"),
        (h(".local/share/flatpak/exports/share/applications"), "flatpak-user"), ("/var/lib/snapd/desktop/applications".into(), "snap"), (s(&user_apps()), "user")];
    let (mut out, mut seen) = (vec![], HashSet::new());
    // 用户目录里的同名启动器会覆盖系统的，先读用户目录
    for (dir, kind) in dirs.into_iter().rev() {
        let mut files = children(Path::new(&dir));
        files.sort();
        for f in files {
            let file = s(&f);
            let id = base(&file);
            if !id.ends_with(".desktop") || seen.contains(&id) { continue; }
            let Ok(b) = std::fs::read(&f) else { continue };
            let e = parse_desktop(&String::from_utf8_lossy(&b));
            seen.insert(id.clone());
            let g = |k: &str| e.get(k).map(String::as_str).unwrap_or("");
            if !matches!(g("Type"), "" | "Application") || g("NoDisplay").eq_ignore_ascii_case("true") || g("Hidden").eq_ignore_ascii_case("true") || g("Name").is_empty() { continue; }
            out.push(Entry { file, id, kind, e });
        }
    }
    out
}

static SIZES: LazyLock<Mutex<HashMap<String, u64>>> = LazyLock::new(Default::default);
pub fn scan_apps(on: Progress) -> Vec<Value> {
    on(json!({ "pct": 0, "next": 15, "text": "正在查找应用…" }));
    let entries = read_entries();
    on(json!({ "pct": 15, "next": 60, "text": format!("找到 {} 个应用，正在查询软件包…", entries.len()) }));
    let files: Vec<String> = entries.iter().filter(|x| x.kind == "system" || x.kind == "local").map(|x| x.file.clone()).collect();
    let (own, manager) = owners(&files);
    on(json!({ "pct": 60, "next": 85, "text": "正在读取软件包信息…" }));
    let pkgs: Vec<String> = own.values().cloned().collect::<HashSet<_>>().into_iter().collect();
    let info = package_info(&pkgs, manager.unwrap_or(""));
    on(json!({ "pct": 85, "next": 99, "text": "正在整理应用列表…" }));
    let mut sizes = HashMap::new();
    let (mut out, mut seen): (Vec<Value>, HashMap<String, usize>) = (vec![], HashMap::new());
    for x in &entries {
        let g = |k: &str| x.e.get(k).cloned().unwrap_or_default();
        let or = |a: String, b: String| if a.is_empty() { b } else { a };
        let stem = x.id.trim_end_matches(".desktop").to_string();
        let target = exec_target(&or(g("Exec"), g("TryExec")));
        let ai = target.to_lowercase().ends_with(".appimage");
        let (mut source, mut version, mut system, mut why, mut location) = ("手动安装", String::new(), false, "", x.file.clone());
        let (mut flatpak, mut snap, mut appimage, mut pkg, mut scope) = (None, None, None, None, None);
        if x.kind.starts_with("flatpak") || !g("X-Flatpak").is_empty() {
            let f = or(g("X-Flatpak"), stem.clone());
            let user = x.kind == "flatpak-user";
            scope = Some(if user { "user" } else { "system" });
            source = "Flatpak";
            location = if user { h(&format!(".local/share/flatpak/app/{f}")) } else { format!("/var/lib/flatpak/app/{f}") };
            flatpak = Some(f);
        } else if x.kind == "snap" || !g("X-SnapInstanceName").is_empty() {
            let f = or(g("X-SnapInstanceName"), x.id.split('_').next().unwrap().into());
            source = "Snap";
            location = format!("/snap/{f}");
            snap = Some(f);
        } else if ai || !g("X-AppImage-Version").is_empty() {
            source = "AppImage";
            version = g("X-AppImage-Version");
            if ai { appimage = Some(target.clone()); location = target.clone(); }
        } else if let Some(p) = own.get(&x.file) {
            let i = info.get(p).cloned().unwrap_or_default();
            version = i.version;
            source = match manager { Some("apt") => "deb 软件包", Some("pacman") => "pacman 软件包", _ => "rpm 软件包" };
            if i.size > 0 { sizes.insert(x.file.clone(), i.size); }
            if i.essential || is_core(p) { system = true; why = "桌面环境或系统的核心组件，卸载可能导致系统无法正常使用"; }
            pkg = Some(p.clone());
        } // 其它的不属于任何软件包（手动复制到系统目录的）：只能移除启动器
        // 同一个软件包有多个启动器（如 LibreOffice 的各个组件）时只保留一条
        let name = or(local_name(&x.e), g("Name"));
        let key = if let Some(p) = &pkg { format!("pkg:{p}") } else if let Some(p) = &flatpak { format!("fp:{p}") } else if let Some(p) = &snap { format!("snap:{p}") } else { format!("file:{}", x.file) };
        if let Some(i) = seen.get(&key) { let mut l = strings(&out[*i]["alsoNames"]); l.push(name); out[*i]["alsoNames"] = json!(l); continue; }
        seen.insert(key, out.len());
        let extra = if flatpak.is_some() { vec![format!("{location}/current/active/export/share/icons/hicolor")] } else if let Some(f) = &snap { vec![format!("/snap/{f}/current/meta/gui")] } else { vec![] };
        let ic = g("Icon");
        let mut icon = find_icon(&ic, &extra);
        if let (true, Some(f)) = (icon.is_empty() && !ic.is_empty(), &snap) { icon = find_icon(&rx!(r"^\$\{?SNAP\}?").replace(&ic, regex::NoExpand(&format!("/snap/{f}/current"))), &[]); }
        let who = pkg.clone().or(flatpak.clone()).or(snap.clone());
        out.push(json!({ "id": x.file, "name": name, "version": version, "publisher": who.clone().unwrap_or_default(), "bundleId": flatpak.clone().or(snap.clone()).or(pkg.clone()).unwrap_or(stem), "location": location, "desktopFile": x.file, "desktopKind": x.kind,
            "catHint": g("Categories"), "exec": target, "icon": icon, "system": system, "source": source, "manager": pkg.as_ref().and(manager), "pkg": pkg, "flatpak": flatpak, "flatpakScope": scope, "snap": snap, "appimage": appimage, "size": null, "uninstallable": why.is_empty(), "blockReason": why }));
    }
    *SIZES.lock().unwrap() = sizes;
    on(json!({ "pct": 100, "text": "完成" }));
    out
}
pub fn app_sizes(ids: &[String], apps: &[Value]) -> Value {
    let known = SIZES.lock().unwrap().clone();
    Value::Object(ids.par_iter().map(|id| {
        if let Some(n) = known.get(id) { return (id.clone(), json!(n)); }
        let p = apps.iter().find(|a| str_of(a, "id") == id).map(|a| if !str_of(a, "appimage").is_empty() { str_of(a, "appimage") } else if a["flatpak"].is_string() || a["snap"].is_string() { str_of(a, "location") } else { "" }).unwrap_or("");
        let kb: u64 = if p.is_empty() { 0 } else { exec("du", &["-sk", p], 120_000).out().split_whitespace().next().and_then(|x| x.parse().ok()).unwrap_or(0) };
        (id.clone(), json!(kb * 1024))
    }).collect::<Vec<_>>().into_iter().collect::<Map<_, _>>())
}

/// 查找残留：~/.config、~/.local/share、~/.cache、~/.var/app（Flatpak）、~/snap（Snap）
pub fn find_leftovers(a: &Value) -> Vec<Value> {
    let g = |k: &str| str_of(a, k).to_string();
    let (exec_, name, file, fp, sn) = (g("exec"), g("name"), g("desktopFile"), g("flatpak"), g("snap"));
    let mut names = HashSet::new();
    let bin = base(&exec_);
    let bl = bin.to_lowercase();
    for x in [g("pkg"), sn.clone(), fp.clone(), name.split_whitespace().collect(), name, base(&file).trim_end_matches(".desktop").into(), fp.rsplit('.').next().unwrap_or("").into(), if bl.ends_with(".appimage") { bin[..bin.len() - 9].into() } else { bin.clone() }] {
        if x.encode_utf16().count() >= 3 { names.insert(x.to_lowercase()); names.insert(x); }
    }
    for bad in ["common", "data", "share", "config", "cache", "desktop", "linux", "user", "applications", "app", "apps"] { names.remove(bad); } // 太常见的名字容易误伤
    let hit = |x: &str| names.contains(x) || names.contains(&x.to_lowercase());
    let cfg = xdg("XDG_CONFIG_HOME", ".config");
    let mut found: Vec<PathBuf> = vec![];
    for d in [cfg.clone(), xdg("XDG_DATA_HOME", ".local/share"), xdg("XDG_CACHE_HOME", ".cache"), home().join(".local/state")] { found.extend(children(&d).into_iter().filter(|p| hit(&base(&s(p))))); }
    if !fp.is_empty() { found.push(home().join(".var/app").join(&fp)); }
    if !sn.is_empty() { found.push(home().join("snap").join(&sn)); }
    // 开机自启动项和桌面上的快捷方式：文件名匹配，或者 Exec 指向这个应用
    for d in [cfg.join("autostart"), home().join("Desktop"), home().join("桌面")] {
        for p in children(&d) {
            let b = base(&s(&p));
            let Some(stem) = b.strip_suffix(".desktop") else { continue };
            let same = || std::fs::read(&p).ok().and_then(|x| parse_desktop(&String::from_utf8_lossy(&x)).get("Exec").map(|e| base(&exec_target(e)))).is_some_and(|x| x == bin);
            if hit(stem) || (bin.len() >= 3 && same()) { found.push(p); }
        }
    }
    // 用户自己的启动器（应用本身之外的副本）
    if g("desktopKind") != "user" && !file.is_empty() { found.push(user_apps().join(base(&file))); }
    let mut seen = HashSet::new();
    found.retain(|p| exists(p) && seen.insert(p.clone()));
    let mut r: Vec<Value> = found.iter().map(|p| json!({ "path": s(p), "size": size_of(p) })).collect();
    r.sort_by_key(|x| std::cmp::Reverse(x["size"].as_u64()));
    r
}

fn is_running(a: &Value) -> bool {
    let ex = str_of(a, "exec");
    let target = if !str_of(a, "appimage").is_empty() { str_of(a, "appimage") } else if ex.starts_with('/') { ex } else { return false };
    #[cfg(unix)]
    let uid = unsafe { libc::getuid() }.to_string();
    #[cfg(not(unix))]
    let uid = String::new();
    let me = std::process::id().to_string();
    exec("pgrep", &["-f", "-u", &uid, target], 60_000).out().lines().any(|l| !l.trim().is_empty() && l.trim() != me)
}
/// 以管理员身份运行（pkexec 会弹出系统的密码框）。Ok((成功, 输出))；Err(true) = 用户取消，Err(false) = 没有 pkexec
fn as_root(cmd: &str, args: &[&str]) -> Result<(bool, String), bool> {
    let Some(pk) = which("pkexec") else { return Err(false) };
    let mut a = vec![cmd];
    a.extend(args);
    let r = exec(&pk, &a, 600_000);
    if r.code == 126 { return Err(true); }
    let e = if r.err().trim().is_empty() { r.out() } else { r.err() }.trim().to_string();
    Ok((r.code == 0, if r.code == 127 && e.is_empty() { "没有获得管理员授权".into() } else { e }))
}
fn remove_command(a: &Value) -> Option<Vec<String>> {
    let p = str_of(a, "pkg");
    let v: Vec<String> = match str_of(a, "manager") {
        "apt" => vec!["/usr/bin/env".into(), "DEBIAN_FRONTEND=noninteractive".into(), which("apt-get").unwrap_or("apt-get".into()), "-y".into(), "remove".into(), p.into()],
        "dnf" => vec![which("dnf")?, "-y".into(), "remove".into(), p.into()],
        "zypper" => vec![which("zypper")?, "--non-interactive".into(), "remove".into(), p.into()],
        "rpm" => vec![which("rpm")?, "-e".into(), p.into()],
        "pacman" => vec![which("pacman")?, "-R".into(), "--noconfirm".into(), p.into()],
        _ => return None,
    };
    Some(v)
}
/// 卸载：退出检查 → 包管理器 / flatpak / snap 卸载，或移到回收站 → 清理选中的残留
pub fn uninstall(a: &Value, leftovers: &[String], _silent: bool) -> Result<Value, String> {
    if is_running(a) { return Err("应用仍在运行，请先退出后再卸载".into()); }
    const NO_PK: &str = "没有找到 pkexec，无法获取管理员权限";
    let mut log: Vec<String> = vec![];
    let canceled = |mut log: Vec<String>| { log.push("已在授权窗口中取消".into()); Ok(json!({ "ok": false, "canceled": true, "log": log, "failed": [] })) };
    let mut removed = false;
    let (fp, sn) = (str_of(a, "flatpak"), str_of(a, "snap"));
    if a["pkg"].is_string() {
        let c = remove_command(a).ok_or("没有找到可用的包管理器")?;
        let args: Vec<&str> = c[1..].iter().map(String::as_str).collect();
        let shown = if c[0] == "/usr/bin/env" { &c[2..] } else { &c[..] };
        let text = format!("{} {}", base(&shown[0]), shown[1..].join(" "));
        match as_root(&c[0], &args) {
            Err(true) => return canceled(log),
            Err(false) => log.push(format!("{text} 失败：{NO_PK}")),
            Ok((ok, e)) => { removed = ok; let l: Vec<&str> = e.lines().collect(); log.push(if ok { format!("{text} 成功") } else { format!("{text} 失败：{}", l[l.len().saturating_sub(3)..].join(" ")) }); }
        }
    } else if !fp.is_empty() {
        let b = which("flatpak").ok_or("没有找到 flatpak 命令")?;
        let r = exec(&b, &["uninstall", "-y", "--noninteractive", if str_of(a, "flatpakScope") == "user" { "--user" } else { "--system" }, fp], 600_000);
        removed = r.code == 0;
        log.push(format!("flatpak uninstall {fp}{}", if removed { " 成功".into() } else { format!(" 失败：{}", r.err().trim()) }));
        if !removed && rx!("(?i)not allowed|cancel|dismissed").is_match(&r.err()) { return Ok(json!({ "ok": false, "canceled": true, "log": log, "failed": [] })); }
    } else if !sn.is_empty() {
        match as_root(&which("snap").unwrap_or("/usr/bin/snap".into()), &["remove", sn]) {
            Err(true) => return canceled(log),
            Err(false) => log.push(format!("snap remove {sn} 失败：{NO_PK}")),
            Ok((ok, e)) => { removed = ok; log.push(format!("snap remove {sn}{}", if ok { " 成功".into() } else { format!(" 失败：{e}") })); }
        }
    } else {
        // AppImage 和手动安装的启动器：移到回收站
        for p in [str_of(a, "appimage"), str_of(a, "desktopFile")].into_iter().filter(|p| !p.is_empty() && exists(Path::new(p))) {
            match trash_path(p) {
                Ok(()) => log.push(format!("已移到回收站：{p}")),
                Err(e) if Path::new(p).starts_with(home()) => return Err(format!("删除失败：{e}")),
                Err(e) => match as_root("/bin/rm", &["-f", "--", p]) {
                    Err(true) => return canceled(log),
                    Ok((true, _)) => log.push(format!("已删除：{p}")),
                    Ok((_, m)) if !m.is_empty() => return Err(format!("删除失败：{m}")),
                    _ => return Err(format!("删除失败：{e}")),
                },
            }
            removed = true;
        }
    }
    if !removed { return Err(log.last().cloned().unwrap_or_else(|| "卸载失败".into())); }
    let mut failed = vec![];
    for p in leftovers { match trash_path(p) { Ok(()) => log.push(format!("残留已清理：{p}")), Err(e) => failed.push(json!({ "path": p, "error": e })) } }
    Ok(json!({ "ok": true, "log": log, "failed": failed }))
}
