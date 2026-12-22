//! Windows：卸载后查找并清理软件残留（注册表、快捷方式、文件、计划任务、服务）
//!   1. 卸载前 profile()：记下安装目录和其中的 .exe 名称（卸载后目录通常已被删除，就查不到了）
//!   2. 卸载成功后 scan()：PowerShell 读取注册表、快捷方式等原始数据，analyze() 按名称 / 路径匹配出残留
//!   3. 用户确认后 clean()：注册表先导出备份再删除；文件和快捷方式移到回收站；需要管理员权限的合并为一次 UAC
//! 防误删：
//!   - 名称与其它已安装软件相同的不算残留；厂商级目录 / 注册表项只在没有其它同厂商软件时才清理
//!   - 太常见的名称（update、common、data…）不参与匹配
//!   - is_safe() 只允许删除 Software 下的软件项、Run / App Paths / Uninstall 等指定位置，以及非系统目录中的文件
#![cfg_attr(not(windows), allow(dead_code))]
use crate::apps_win::{reg_root, DEF};
use crate::hardware::{n, t};
use crate::util::*;
use crate::winps::{parse_json, ps, ps_elevated, psq};
use regex::Regex;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::path::Path;
use std::sync::{LazyLock, Mutex};

macro_rules! rx { ($s:expr) => {{ static R: LazyLock<Regex> = LazyLock::new(|| Regex::new($s).unwrap()); &*R }}; }
const GENERIC: &[&str] = &["app", "apps", "application", "bin", "cache", "caches", "client", "common", "common files", "config", "current", "data", "default", "files", "helper", "install", "installer", "launcher", "lib", "local", "logs", "microsoft", "windows", "program", "programs", "program files", "service",
    "services", "setup", "shared", "software", "system", "temp", "tmp", "tool", "tools", "uninstall", "uninst", "update", "updater", "updates", "user", "users", "x64", "x86", "amd64", "win32", "win64", "packages", "intel", "nvidia", "amd", "google", "adobe", "mozilla", "appdata", "roaming", "locallow", "documents",
    "desktop", "downloads", "music", "pictures", "videos", "crashpad", "crashreporter", "resources", "plugins", "runtime", "framework", "drivers", "driver"];
/// 不能删除的注册表项名称（Software 下一级）
const PROTECTED: &[&str] = &["microsoft", "windows", "classes", "policies", "wow6432node", "clients", "registeredapplications", "odbc", "intel", "khronos", "nvidia corporation", "realtek", "partner", "oem", "description", "setup", "appdatalow", "system", "mozillaplugins", "macromedia", "javasoft"];
fn generic_exe(x: &str) -> bool { rx!(r"(?i)^(unins[0-9]*|uninst(all)?|update|updater|setup|install|installer|helper|launcher|crashpad_handler|crashreporter|elevate|elevation_service|notification_helper|repair|service|svc|host|run|start|main|app|server|agent|daemon|cmd|powershell|msiexec|rundll32|regsvr32|explorer|conhost|vc_redist.*|dotnet.*)$").is_match(x) }
fn protected_class(x: &str) -> bool { rx!(r"(?i)^(\*|\.|\{|clsid$|interface$|typelib$|appid$|applications$|directory$|folder$|drive$|allfilesystemobjects$|systemfileassociations$|mime$|protocols$|exefile$|lnkfile$|batfile$|cmdfile$|comfile$|http$|https$|ftp$|mailto$|file$|unknown$|inode$|network$|printers$|local settings$)").is_match(x) }

// ---------------- 环境（测试时可以替换环境变量和目录内容） ----------------
pub static FAKE: Mutex<Option<Value>> = Mutex::new(None);
fn fake() -> Option<Value> { if cfg!(debug_assertions) { FAKE.lock().unwrap().clone() } else { None } }
pub fn env(k: &str) -> String { match fake() { Some(f) => t(&f["env"][k]), None => std::env::var(k).unwrap_or_default() } }
pub fn kids(d: &str) -> Vec<String> { match fake() { Some(f) => strings(&f["fs"][d]), None => children(Path::new(d)).iter().map(|p| s(p)).collect() } }
pub fn there(p: &str) -> bool { match fake() { Some(f) => f["fs"].get(p).is_some(), None => exists(Path::new(p)) } }

pub fn base_w(p: &str) -> String { p.trim_end_matches(['\\', '/']).rsplit(['\\', '/']).next().unwrap_or("").into() }
fn dir_w(p: &str) -> String {
    let p = p.trim_end_matches(['\\', '/']);
    match p.rfind(['\\', '/']) { None if p.ends_with(':') => format!("{p}\\"), None => ".".into(), Some(i) if p[..i].ends_with(':') => p[..=i].into(), Some(i) => p[..i].into() }
}
fn low(x: &str) -> String { x.to_lowercase() }
fn len(x: &str) -> usize { x.encode_utf16().count() }
fn trim_slash(p: &str) -> String { let p = p.strip_prefix('"').unwrap_or(p); p.strip_suffix('"').unwrap_or(p).trim_end_matches(['\\', '/']).into() }
fn nospace(x: &str) -> String { x.split_whitespace().collect() }
fn generic(x: &str) -> bool { GENERIC.contains(&low(x).as_str()) }
fn arr(v: &Value) -> Vec<Value> { match v { Value::Array(a) => a.clone(), Value::Null => vec![], v => vec![v.clone()] } }
/// l 等于 d 或在 d 里面
fn under(l: &str, d: &str) -> bool { l.strip_prefix(d).is_some_and(|r| r.starts_with('\\')) }

// ---------------- 名称和目录 ----------------
/// 去掉版本号、位数等后缀：「Foo Bar 2.1.0 (x64)」→「Foo Bar」
pub fn clean_name(x: &str) -> String {
    let a = rx!(r"(?i)\s*[\(\[]?\s*(v|version\s*)?[0-9]+(\.[0-9]+)+[^)\]]*[\)\]]?.*$").replace(x, "");
    let a = rx!(r"(?i)\s*[\(\[](x64|x86|64-bit|32-bit|64 位|32 位|64位|32位|amd64|arm64)[\)\]]").replace_all(&a, "");
    rx!(r"(?i)\s+(x64|x86|64-bit|32-bit)$").replace(&a, "").trim().into()
}
pub fn clean_publisher(x: &str) -> String {
    let a = rx!(r"(?i)[,，]?\s*(inc|ltd|llc|limited|corporation|corp|co|gmbh|s\.?a|s\.?r\.?l|pty|plc|ag|bv|ab)\.?$").replace(x, "");
    let a = rx!(r"(?i)[,，]?\s*(co\.?,?\s*ltd|co\.,? ltd)\.?$").replace(&a, "");
    let a = rx!("(有限公司|股份有限公司|有限责任公司|公司)$").replace(&a, "");
    rx!("[,，.]+$").replace(&a, "").trim().into()
}
fn versionish(x: &str) -> bool { rx!(r"(?i)^v?[0-9]+(\.[0-9]+)*$|^(x64|x86|amd64|bin|app|current|program|uninstall|uninst)$").is_match(x) }

struct Roots { sys: String, pf: String, pf86: String, pd: String, profile: String, public: String }
fn roots() -> Roots {
    let g = |ks: &[&str], d: &str| low(&trim_slash(&ks.iter().map(|k| env(k)).find(|x| !x.is_empty()).unwrap_or_else(|| d.into())));
    Roots { sys: g(&["SystemRoot", "windir"], "C:\\Windows"), pf: g(&["ProgramFiles"], "C:\\Program Files"), pf86: g(&["ProgramFiles(x86)"], "C:\\Program Files (x86)"), pd: g(&["ProgramData"], "C:\\ProgramData"), profile: g(&["USERPROFILE"], ""), public: g(&["PUBLIC"], "C:\\Users\\Public") }
}
fn drive_path(p: &str) -> bool { let b = p.as_bytes(); b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && b[2] == b'\\' }
fn depth(l: &str) -> usize { l.split('\\').filter(|x| !x.is_empty()).count() }

/// 可以当作「安装目录」的路径：排除系统目录、安装包缓存、临时目录和根目录
pub fn install_dir(p: &str) -> String {
    let mut d = trim_slash(p);
    if !drive_path(&d) { return String::new(); }
    let r = roots();
    if low(&d) == r.sys || under(&low(&d), &r.sys) || rx!(r"(?i)\\(package cache|installer|installshield installation information|temp|tmp)(\\|$)").is_match(&d) { return String::new(); }
    // 安装目录下的 bin、x64、版本号目录 → 往上一级
    while dir_w(&d) != d && (versionish(&base_w(&d)) || generic(&base_w(&d))) { d = dir_w(&d); }
    let l = low(&d);
    if [&r.pf, &r.pf86, &r.pd, &r.profile, &r.public].contains(&&l) || depth(&l) < 2 { return String::new(); }
    if rx!(r"\\appdata(\\(local|roaming|locallow)(\\programs)?)?$").is_match(&l) { return String::new(); } // AppData 本身不是安装目录
    d
}
/// 从命令或 DisplayIcon 里取出 exe 路径
pub fn exe_of(x: &str) -> String {
    let x = x.trim();
    if let Some(r) = x.strip_prefix('"') { return match r.find('"') { Some(i) => r[..i].into(), None => r.into() }; }
    rx!(r"(?i)^(.*?\.(exe|ico|dll))(?-u:\b)").captures(x).map(|m| m[1].to_string()).unwrap_or_else(|| rx!(r",-?[0-9]+$").replace(x, "").into())
}
pub fn install_dirs(a: &Value) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    let of = |k: &str| dir_w(&exe_of(&t(&a[k])));
    for c in [t(&a["location"]), of("icon"), of("uninstallString"), of("quietString")] {
        if c.is_empty() || c == "." || low(&c).contains("msiexec") { continue; }
        let d = install_dir(&c);
        let l = low(&d);
        if d.is_empty() || out.iter().any(|x| low(x) == l || under(&l, &low(x))) { continue; }
        out.retain(|x| !under(&low(x), &l)); // 已有更深的目录时换成更浅的那个
        out.push(d);
    }
    out
}

/// 匹配用的名称（小写 → 原文，保持顺序）
#[derive(Default)]
struct Names(Vec<(String, String)>);
impl Names {
    fn set(&mut self, x: &str) { let l = low(x); match self.0.iter_mut().find(|e| e.0 == l) { Some(e) => e.1 = x.into(), None => self.0.push((l, x.into())) } }
    fn has(&self, l: &str) -> bool { self.0.iter().any(|e| e.0 == l) }
}
/// top：可直接出现在数据目录 / Software 下的名称；under_pub：只在厂商目录下使用的名称（可以更短）
pub struct Sets { top: Names, under_pub: Names, pubs: Names, shared: bool }
fn first_word(x: &str) -> &str { x.split_whitespace().next().unwrap_or("") }

/// 其它已安装软件的名称和厂商（这些不能当成残留）
fn others(all: &[Value], removed: &HashSet<String>) -> (HashSet<String>, HashSet<String>) {
    let (mut names, mut pubs) = (HashSet::new(), HashSet::new());
    for a in all.iter().filter(|a| !removed.contains(str_of(a, "id"))) {
        let c = clean_name(str_of(a, "name"));
        for x in [nospace(&c), c, base_w(&trim_slash(str_of(a, "location")))] { if !x.is_empty() { names.insert(low(&x)); } }
        let p = clean_publisher(str_of(a, "publisher"));
        if !p.is_empty() { pubs.insert(low(&p)); pubs.insert(low(&nospace(&p))); if len(first_word(&p)) >= 4 { pubs.insert(low(first_word(&p))); } }
    }
    (names, pubs)
}
fn sets(a: &Value, dirs: &[String], all: &[Value], removed: &HashSet<String>) -> Sets {
    let (onames, opubs) = others(all, removed);
    let (clean, publ) = (clean_name(str_of(a, "name")), clean_publisher(str_of(a, "publisher")));
    let join = |sep: &str| rx!(r"\s+").replace_all(&clean, sep).into_owned();
    let mut raw = vec![clean.clone(), join(""), join("-"), join("_")];
    raw.extend(dirs.iter().map(|d| base_w(d)));
    let key = rx!("(?i)_is1$").replace(str_of(a, "key"), "").into_owned();
    if !key.is_empty() && !rx!(r"(?i)^\{?[0-9a-f-]{36}\}?$").is_match(&key) { raw.push(key); }
    let ok = |x: &str, min: usize| !x.is_empty() && len(x) >= min && !generic(x) && !versionish(x) && !onames.contains(&low(x));
    let (mut top, mut up, mut pubs) = (Names::default(), Names::default(), Names::default());
    for x in &raw { if ok(x.trim(), 4) { top.set(x.trim()); up.set(x.trim()); } }
    // 名称以厂商名开头时，厂商目录下常用去掉厂商名的部分：Google Chrome → Google\Chrome
    if !publ.is_empty() {
        let rest = Regex::new(&format!(r"(?i)^{}\s+", regex::escape(&publ))).map(|r| r.replace(&clean, "").trim().to_string()).unwrap_or_else(|_| clean.clone());
        if rest != clean && ok(&rest, 3) { up.set(&rest); up.set(&nospace(&rest)); }
    }
    if len(&publ) >= 2 && !generic(&publ) && !low(&publ).starts_with("microsoft") {
        pubs.set(&publ);
        let f = first_word(&publ);
        if len(f) >= 4 && !generic(f) { pubs.set(f); }
        pubs.set(&nospace(&publ));
    }
    let shared = pubs.0.iter().any(|p| opubs.contains(&p.0));
    Sets { top, under_pub: up, pubs, shared }
}

// ---------------- 卸载前：记录安装目录里的 exe ----------------
pub fn profile(a: &Value) -> Value {
    if a["kind"] == "appx" { return json!({ "dirs": [], "exes": [] }); }
    let dirs = install_dirs(a);
    let mut exes = vec![base_w(&exe_of(str_of(a, "icon")))];
    if !dirs.is_empty() {
        let r = ps(&format!("$n = @(); foreach ($d in @({})) {{ if (Test-Path -LiteralPath $d) {{ $n += @(Get-ChildItem -LiteralPath $d -Filter *.exe -Recurse -Depth 2 -File -ErrorAction SilentlyContinue | Select-Object -First 300 | ForEach-Object {{ $_.Name }}) }} }}\n@($n | Sort-Object -Unique) | ConvertTo-Json -Compress", dirs.iter().map(|d| psq(d)).collect::<Vec<_>>().join(", ")), 60_000);
        exes.extend(parse_json(&r.stdout).iter().map(t));
    }
    let mut seen = HashSet::new();
    exes.retain(|e| { let l = low(e); l.ends_with(".exe") && !generic_exe(&e[..e.len() - 4]) && len(e) >= 6 && seen.insert(e.clone()) });
    json!({ "dirs": dirs, "exes": exes })
}

// ---------------- 卸载后：读取原始数据 ----------------
/// 需要检查是否存在的注册表路径
fn reg_candidates(a: &Value, st: &Sets) -> Vec<Value> {
    let mut out = vec![];
    for root in ["HKCU:\\Software", "HKLM:\\SOFTWARE", "HKLM:\\SOFTWARE\\WOW6432Node"] {
        for (_, x) in &st.top.0 { out.push((format!("{root}\\{x}"), "name")); }
        for (_, p) in &st.pubs.0 {
            out.push((format!("{root}\\{p}"), "pub"));
            for (_, x) in &st.under_pub.0 { out.push((format!("{root}\\{p}\\{x}"), "pubname")); }
        }
    }
    let (hive, key) = (str_of(a, "hive"), str_of(a, "key"));
    if !key.is_empty() && !reg_root(hive).is_empty() { out.push((format!("{}\\{key}", reg_root(hive)), "uninstall")); }
    let mut seen = HashSet::new();
    out.into_iter().filter(|c| seen.insert(low(&c.0))).map(|(p, k)| json!({ "path": p, "kind": k })).collect()
}
fn scan_input(a: &Value, prof: &Value, st: &Sets) -> Value {
    json!({ "reg": reg_candidates(a, st), "dirs": prof["dirs"], "exes": prof["exes"], "taskNames": st.top.0.iter().filter(|x| len(&x.0) >= 5).map(|x| nospace(&x.0)).collect::<Vec<_>>() })
}

#[derive(Clone, Default, Debug)]
struct Item { typ: &'static str, path: String, value: String, label: String, conf: &'static str, why: String, admin: Option<bool>, dir: bool }

fn is_admin_path(p: &str) -> bool { let (r, l) = (roots(), low(p)); [&r.pf, &r.pf86, &r.pd, &r.public, &r.sys].iter().any(|x| !x.is_empty() && (l == **x || under(&l, x))) }
/// 数据目录里的文件夹：(路径, 可信度, 需要管理员, 原因)
fn scan_files(st: &Sets, dirs: &[String]) -> Vec<(String, &'static str, bool, &'static str)> {
    let (local, prof) = (env("LOCALAPPDATA"), env("USERPROFILE"));
    let sub = |b: &str, x: &str| if b.is_empty() { String::new() } else { format!("{b}\\{x}") };
    let temp = Some(env("TEMP")).filter(|x| !x.is_empty()).unwrap_or_else(|| sub(&local, "Temp"));
    let list = [(env("APPDATA"), "high", false), (local.clone(), "high", false), (sub(&local, "Programs"), "high", false), (sub(&prof, "AppData\\LocalLow"), "high", false), (env("ProgramData"), "high", true),
        (env("ProgramFiles"), "high", true), (env("ProgramFiles(x86)"), "high", true), (temp, "high", false),
        (prof.clone(), "medium", false), // 用户目录下的 .名称 文件夹（如 .vscode）
        (sub(&prof, "Documents"), "low", false)]; // 文档里的同名文件夹可能是你自己的文件，默认不勾选
    let mut hits = vec![];
    for (dir, conf, admin) in list.into_iter().filter(|r| !r.0.is_empty()) {
        for p in kids(&dir) {
            let l = low(&base_w(&p));
            if conf == "medium" { if l.strip_prefix('.').is_some_and(|x| st.top.has(x)) { hits.push((p, conf, admin, "name")); } continue; }
            if st.top.has(&l) { hits.push((p, conf, admin, "name")); continue; }
            if st.pubs.has(&l) && conf != "low" {
                let ks = kids(&p);
                let mine: Vec<String> = ks.iter().filter(|c| st.under_pub.has(&low(&base_w(c)))).cloned().collect();
                // 厂商目录里只剩这个软件的东西、且没有其它同厂商软件 → 整个厂商目录
                if !st.shared && !ks.is_empty() && mine.len() == ks.len() { hits.push((p, conf, admin, "pub")); } else { hits.extend(mine.into_iter().map(|c| (c, conf, admin, "pubname"))); }
            }
        }
    }
    for d in dirs.iter().filter(|d| there(d)) { hits.push((d.clone(), "high", is_admin_path(d), "installdir")); }
    hits
}

// ---------------- 分析 ----------------
fn analyze(a: &Value, prof: &Value, raw: &Value, files: &[(String, &'static str, bool, &'static str)], st: &Sets) -> Vec<Value> {
    let dirs: Vec<String> = strings(&prof["dirs"]).iter().map(|d| low(&trim_slash(d)) + "\\").collect();
    let exes: Vec<String> = strings(&prof["exes"]).iter().map(|e| low(e)).collect();
    let hit = |x: &str| { let l = low(x); dirs.iter().any(|d| l.contains(d) || l.contains(&(d[..d.len() - 1].to_string() + "\""))) || exes.iter().any(|e| l.contains(&format!("\\{e}"))) };
    let name_hit = |x: &str| st.top.has(&low(x)) || st.top.has(&low(&nospace(x)));
    let mut items: Vec<Item> = vec![];
    fn add(v: &mut Vec<Item>, i: Item) { if !v.iter().any(|x| x.typ == i.typ && low(&x.path) == low(&i.path) && x.value == i.value) { v.push(i); } }
    let key = |path: String, conf: &'static str, why: String| Item { typ: "regkey", path, conf, why, ..Default::default() };
    let g = |v: &Value, k: &str| t(&v[k]);

    // ---- 注册表项 ----
    let reg = arr(&raw["reg"]);
    for r in &reg {
        let p = g(r, "path");
        match str_of(r, "kind") {
            "uninstall" => add(&mut items, key(p, "high", "残留的卸载记录".into())),
            "name" => add(&mut items, key(p, "high", "软件的设置".into())),
            "pubname" => {
                let parent = reg.iter().find(|x| x["kind"] == "pub" && under(&low(&p), &low(str_of(x, "path"))));
                let sub: Vec<String> = parent.map(|x| arr(&x["subkeys"]).iter().map(t).collect()).unwrap_or_default();
                let mine = !sub.is_empty() && sub.iter().all(|x| st.under_pub.has(&low(x))) && n(&parent.unwrap()["values"]) <= 0.0;
                if mine && !st.shared { add(&mut items, key(g(parent.unwrap(), "path"), "high", "厂商的设置（没有其它同厂商软件）".into())); } else { add(&mut items, key(p, "high", "软件的设置".into())); }
            }
            _ => {}
        }
    }
    // 厂商项下的子项已被整个厂商项覆盖时去掉
    let all = items.clone();
    items.retain(|i| !all.iter().any(|o| under(&low(&i.path), &low(&o.path))));
    // ---- 开机启动 ----
    let mut run = HashSet::new();
    for r in arr(&raw["run"]) {
        let (nm, data) = (g(&r, "name"), g(&r, "data"));
        if hit(&data) || (name_hit(&nm) && { let e = exe_of(&data); e.is_empty() || !Path::new(&e).exists() }) {
            run.insert(low(&nm));
            add(&mut items, Item { typ: "regvalue", path: g(&r, "key"), value: nm, conf: "high", why: format!("开机启动项：{data}"), ..Default::default() });
        }
    }
    for r in arr(&raw["approved"]) { if run.contains(&low(str_of(&r, "name"))) { add(&mut items, Item { typ: "regvalue", path: g(&r, "key"), value: g(&r, "name"), conf: "high", why: "开机启动项的启用状态".into(), ..Default::default() }); } }
    // ---- App Paths ----
    for r in arr(&raw["appPaths"]) {
        let (nm, def, p) = (g(&r, "name"), g(&r, "def"), g(&r, "path"));
        if hit(&def) || hit(&p) || exes.contains(&low(&nm)) { let w = [&def, &p, &nm].into_iter().find(|x| !x.is_empty()).cloned().unwrap_or_default(); add(&mut items, key(format!("{}\\{nm}", g(&r, "key")), "high", format!("程序路径：{w}"))); }
    }
    // ---- 文件类型 / 打开方式 ----
    let squash = |x: &str| rx!(r"[\s._-]+").replace_all(x, "").into_owned();
    let tokens: Vec<String> = st.top.0.iter().map(|x| x.0.clone()).chain(exes.iter().map(|e| e.strip_suffix(".exe").unwrap_or(e).to_string())).map(|x| squash(&x)).filter(|x| len(x) >= 4).collect();
    for c in arr(&raw["classes"]) {
        let (p, cmd) = (g(&c, "path"), g(&c, "cmd"));
        let leaf = p.rsplit('\\').next().unwrap().to_string();
        let app = rx!(r"(?i)\\Applications\\[^\\]+$").is_match(&p);
        // 文件类型（ProgID）只删除以这个软件命名的，例如 FooWriter.Document；
        // txtfile 这类系统类型即使被它改了打开方式也不删除（删掉会让该类型的文件无法打开）
        if !app && (protected_class(&leaf) || !tokens.iter().any(|x| squash(&low(&leaf)).contains(x))) { continue; }
        add(&mut items, key(p, "medium", format!("文件关联：{}", if cmd.is_empty() { leaf } else { cmd })));
    }
    // ---- 服务、计划任务 ----
    for x in arr(&raw["services"]) {
        let (nm, d, p) = (g(&x, "name"), g(&x, "display"), g(&x, "path"));
        if hit(&p) { add(&mut items, Item { typ: "service", label: if d.is_empty() { nm.clone() } else { d }, path: nm, conf: "high", why: format!("服务：{p}"), admin: Some(true), ..Default::default() }); }
    }
    for x in arr(&raw["tasks"]) {
        let (nm, tp, ex) = (g(&x, "name"), g(&x, "tpath"), g(&x, "exec"));
        if low(&tp).starts_with("\\microsoft\\") { continue; }
        let conf = if x["byPath"] == json!(true) || hit(&ex) { "high" } else if st.top.0.iter().any(|y| len(&y.0) >= 5 && low(&nm).contains(&nospace(&y.0))) { "medium" } else { continue };
        add(&mut items, Item { typ: "task", path: format!("{tp}{nm}"), label: nm, conf, why: format!("计划任务：{ex}"), admin: Some(true), ..Default::default() });
    }
    // ---- 快捷方式 ----
    let mut lnks: Vec<(String, &'static str, String, bool)> = vec![];
    for k in arr(&raw["lnks"]) {
        let (p, target) = (g(&k, "path"), g(&k, "target"));
        let b = base_w(&p);
        let b = clean_name(if low(&b).ends_with(".lnk") { &b[..b.len() - 4] } else { &b });
        let conf = if !target.is_empty() && hit(&target) { "high" } else if !target.is_empty() && k["exists"] != json!(true) && (exes.contains(&low(&base_w(&target))) || name_hit(&b)) { "high" } else if target.is_empty() && name_hit(&b) { "medium" } else { continue };
        lnks.push((p, conf, target, false));
    }
    for f in arr(&raw["startFolders"]) {
        let p = g(&f, "path");
        let b = base_w(&p);
        let lb = low(&b);
        if !is_safe("shortcut", &p) || rx!("(?i)^(startup|accessories|administrative tools|maintenance|system tools|windows .*|accessibility|windows powershell|启动|附件)$").is_match(&b) { continue; }
        let mine = lnks.iter().filter(|h| under(&low(&h.0), &low(&p))).count();
        // 以软件命名的文件夹整个删除；其它的只有里面都是这个软件的快捷方式时才删除
        let own = name_hit(&b) || name_hit(&clean_name(&b)) || st.under_pub.has(&lb);
        if own || (mine > 0 && mine as f64 == n(&f["count"])) {
            for h in lnks.iter_mut().filter(|h| under(&low(&h.0), &low(&p))) { h.3 = true; }
            add(&mut items, Item { typ: "shortcut", path: p, conf: "high", why: "开始菜单文件夹".into(), dir: true, ..Default::default() });
        }
    }
    for (p, conf, target, covered) in lnks { if !covered { add(&mut items, Item { typ: "shortcut", path: p, conf, why: if target.is_empty() { "快捷方式".into() } else { format!("指向：{target}") }, ..Default::default() }); } }
    // ---- 文件和文件夹 ----
    for (p, conf, admin, why) in files {
        if items.iter().any(|o| o.dir && low(&o.path) == low(p)) { continue; }
        add(&mut items, Item { typ: "file", path: p.clone(), conf, admin: Some(*admin), why: match *why { "installdir" => "安装目录", "pub" => "厂商文件夹（没有其它同厂商软件）", _ => "软件数据" }.into(), ..Default::default() });
    }
    // 被其它项包含的文件 / 文件夹去掉
    let all = items.clone();
    items.retain(|i| !(i.typ == "file" || i.typ == "shortcut") || !all.iter().any(|o| (o.typ == "file" || o.dir) && under(&low(&i.path), &low(&o.path))));
    // 是否需要管理员、默认勾选、编号
    items.into_iter().filter(|i| is_safe(i.typ, &i.path)).enumerate().map(|(k, i)| {
        let short = rx!(r"^(HK[A-Za-z0-9_]+):").replace(&i.path, "$1").into_owned();
        let label = if !i.label.is_empty() { i.label } else if i.typ == "regvalue" { format!("{}  →  {}", i.path.replacen(':', "", 1), i.value) } else { short };
        let mut o = json!({ "type": i.typ, "path": i.path, "conf": i.conf, "why": i.why, "admin": i.admin.unwrap_or_else(|| low(&i.path).starts_with("hklm:") || is_admin_path(&i.path)), "checked": i.conf != "low", "label": label, "id": format!("{}#{k}", str_of(a, "id")) });
        if i.typ == "regvalue" { o["value"] = json!(i.value); }
        if i.dir { o["dir"] = json!(true); }
        o
    }).collect()
}

/// 只允许删除这些位置
pub fn is_safe(typ: &str, p: &str) -> bool {
    match typ {
        "regkey" | "regvalue" => {
            let Some(m) = rx!(r"(?i)^(HKCU:\\Software|HKLM:\\SOFTWARE)(\\WOW6432Node)?\\(.+)$").captures(p) else { return false };
            let rest = &m[3];
            let parts: Vec<&str> = rest.split('\\').collect();
            if typ == "regvalue" { return rx!(r"(?i)^Microsoft\\Windows\\CurrentVersion\\(Run|RunOnce|Explorer\\StartupApproved\\Run(32)?)$").is_match(rest); }
            if parts.iter().any(|x| x.trim().is_empty()) { return false; }
            if rx!(r"(?i)^Microsoft\\Windows\\CurrentVersion\\(App Paths|Uninstall)\\[^\\]+$").is_match(rest) { return true; }
            if low(rest).starts_with("classes\\") { return if parts.len() == 3 { parts[1].eq_ignore_ascii_case("applications") } else { parts.len() == 2 && !protected_class(parts[1]) }; }
            !PROTECTED.contains(&low(parts[0]).as_str()) && parts.len() <= 2
        }
        "service" => rx!("^[A-Za-z0-9_ .-]+$").is_match(p) && !["wuauserv", "bits", "cryptsvc", "trustedinstaller", "windefend", "mpssvc", "eventlog", "rpcss", "dcomlaunch", "lanmanserver", "lanmanworkstation"].contains(&low(p).as_str()),
        "task" => p.starts_with('\\') && !low(p).starts_with("\\microsoft\\"),
        "file" | "shortcut" => {
            if !drive_path(p) || p.split(['\\', '/']).any(|x| x == "..") { return false; }
            let (r, l) = (roots(), low(&trim_slash(p)));
            if l == r.sys || under(&l, &r.sys) { return false; }
            if [r.pf, r.pf86, r.pd, r.profile, r.public].into_iter().chain(["APPDATA", "LOCALAPPDATA", "TEMP"].iter().map(|k| low(&trim_slash(&env(k))))).any(|x| x == l) { return false; }
            if typ == "file" && rx!(r"\\(desktop|documents|downloads|start menu|start menu\\programs|programs|startup|appdata|appdata\\local|appdata\\roaming|appdata\\locallow|microsoft|microsoft\\windows)$").is_match(&l) { return false; }
            if rx!(r"\\start menu\\programs$|\\start menu$|\\startup$|\\desktop$|\\quick launch$").is_match(&l) { return false; }
            depth(&l) >= 3
        }
        _ => false,
    }
}

pub fn scan(a: &Value, prof: &Value, all: &[Value], removed: &HashSet<String>) -> Vec<Value> {
    let mut items = if a["kind"] == "appx" {
        let fam = low(t(&a["packageFullName"]).split('_').next().unwrap());
        if fam.is_empty() { return vec![]; }
        kids(&format!("{}\\Packages", env("LOCALAPPDATA"))).into_iter().filter(|p| low(&base_w(p)).starts_with(&format!("{fam}_")) && is_safe("file", p)).enumerate()
            .map(|(i, p)| json!({ "type": "file", "path": p, "conf": "high", "why": "应用数据", "admin": false, "checked": true, "label": p, "id": format!("{}#{i}", str_of(a, "id")) })).collect()
    } else {
        let dirs = strings(&prof["dirs"]);
        let st = sets(a, &dirs, all, removed);
        let r = ps(&str_of(&DEF, "scan").replace("__INPUT__", &psq(&scan_input(a, prof, &st).to_string())), 180_000);
        analyze(a, prof, &serde_json::from_str(r.stdout.trim()).unwrap_or(json!({})), &scan_files(&st, &dirs), &st)
    };
    for i in items.iter_mut().filter(|i| i["type"] == "file" || i["type"] == "shortcut") { i["size"] = json!(size_of(Path::new(str_of(i, "path")))); }
    items
}
/// 仅用于和旧版本比较
pub fn debug_scan(c: &Value) -> Value {
    let removed: HashSet<String> = [t(&c["app"]["id"])].into();
    let all = arr(&c["all"]);
    let dirs = strings(&c["prof"]["dirs"]);
    let st = sets(&c["app"], &dirs, &all, &removed);
    json!({ "input": scan_input(&c["app"], &c["prof"], &st), "items": analyze(&c["app"], &c["prof"], &c["raw"], &scan_files(&st, &dirs), &st), "dirs": install_dirs(&c["app"]) })
}

// ---------------- 清理 ----------------
pub fn clean_script(items: &[&Value], backup: &str, elevated: bool) -> String {
    let l: Vec<Value> = items.iter().map(|i| json!({ "id": i["id"], "type": i["type"], "path": i["path"], "value": t(&i["value"]) })).collect();
    str_of(&DEF, if elevated { "cleanAdmin" } else { "clean" }).replace("__BK__", &psq(backup)).replace("__ITEMS__", &psq(&json!(l).to_string()))
}
/// items：来自 scan() 的项目
pub fn clean(items: &[Value], backup: &str) -> Value {
    let (mut done, mut failed): (Vec<Value>, Vec<Value>) = (vec![], vec![]);
    let mut fail = |i: &Value, e: &str| failed.push(json!({ "id": i["id"], "error": e }));
    let (mut reg, mut admin): (Vec<&Value>, Vec<&Value>) = (vec![], vec![]);
    for i in items {
        let ty = str_of(i, "type");
        let p = str_of(i, "path");
        if !is_safe(ty, p) { fail(i, "受保护的位置，已拒绝删除"); }
        else if i["admin"] == json!(true) || ty == "service" || ty == "task" { admin.push(i); }
        else if ty.starts_with("reg") { reg.push(i); }
        else { match if exists(Path::new(p)) { trash_path(p) } else { Ok(()) } { Ok(()) => done.push(i["id"].clone()), Err(e) => fail(i, &e) } }
    }
    let mut collect = |r: &Value, group: &[&Value]| {
        let ok = arr(&r["done"]);
        for i in group {
            if ok.contains(&i["id"]) { done.push(i["id"].clone()); continue; }
            let e = [t(&r["failed"][str_of(i, "id")]), t(&r["error"])].into_iter().find(|x| !x.is_empty()).unwrap_or_else(|| "没有完成".into());
            fail(i, &e);
        }
    };
    if !reg.is_empty() {
        let r = ps(&clean_script(&reg, backup, false), 120_000);
        let v = r.last_json().unwrap_or_else(|| json!({ "error": if r.first_err().is_empty() { "清理失败" } else { r.first_err() } }));
        collect(&v, &reg);
    }
    let mut canceled = false;
    if !admin.is_empty() {
        let r = ps_elevated(&clean_script(&admin, backup, true), 600_000);
        canceled = r["canceled"] == json!(true);
        collect(&if canceled { json!({ "error": "已取消管理员授权" }) } else { r }, &admin);
    }
    let used = reg.iter().chain(&admin).any(|i| str_of(i, "type").starts_with("reg") && done.contains(&i["id"]));
    json!({ "done": done, "failed": failed, "canceled": canceled, "backupDir": if used { backup } else { "" } })
}
