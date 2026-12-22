//! 内存清理：内存占用统计、释放系统内存、列出 / 结束占用内存的进程（重点标出 AI 工具留下的进程）
#![allow(dead_code)]
use crate::util::*;
#[cfg(windows)]
use crate::winps;
use regex::Regex;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

const WIN: bool = cfg!(windows);
const LINUX: bool = cfg!(target_os = "linux");
fn re(x: &str) -> Regex { Regex::new(x).unwrap() }

// ---------------- 内存统计 ----------------
fn vm(total: f64, used: f64, cached: Value, free: f64, available: f64, swap: Value) -> Value {
    json!({ "total": total, "used": used, "cached": cached, "free": free, "available": available, "swapUsed": swap })
}
/// 口径与「活动监视器」一致：已使用 = App 内存 + 联动内存 + 被压缩内存；缓存 = 文件缓存 + 可清除页
#[cfg(target_os = "macos")]
pub fn stats() -> Value {
    let v = run("/usr/bin/vm_stat", &[], 60_000).out();
    let sw = run("/usr/sbin/sysctl", &["-n", "hw.memsize", "vm.swapusage"], 60_000).out();
    let page: f64 = re(r"page size of (\d+)").captures(&v).and_then(|c| c[1].parse().ok()).unwrap_or(4096.0);
    let pg = |l: &str| re(&format!(r#"{l}"?:\s+(\d+)"#)).captures(&v).and_then(|c| c[1].parse::<f64>().ok()).unwrap_or(0.0) * page;
    let total: f64 = sw.lines().next().and_then(|x| x.trim().parse().ok()).unwrap_or(0.0);
    let app = (pg("Anonymous pages") - pg("Pages purgeable")).max(0.0);
    let (wired, comp) = (pg("Pages wired down"), pg("Pages occupied by compressor"));
    let used = total.min(app + wired + comp);
    let cached = (total - used).min(pg("File-backed pages") + pg("Pages purgeable"));
    let swap = re(r"used = ([\d.]+)M").captures(&sw).and_then(|c| c[1].parse::<f64>().ok()).map(|m| json!((m * 1048576.0).round())).unwrap_or(Value::Null);
    let mut r = vm(total, used, json!(cached), (total - used - cached).max(0.0), (total - used).max(0.0), swap);
    r["app"] = json!(app); r["wired"] = json!(wired); r["compressed"] = json!(comp);
    r
}
#[cfg(windows)]
pub fn stats() -> Value {
    #[repr(C)] #[derive(Default)]
    struct M { len: u32, load: u32, total: u64, avail: u64, tp: u64, ap: u64, tv: u64, av: u64, ae: u64 }
    extern "system" { fn GlobalMemoryStatusEx(m: *mut M) -> i32; }
    let mut m = M { len: std::mem::size_of::<M>() as u32, ..Default::default() };
    unsafe { GlobalMemoryStatusEx(&mut m) };
    let (t, a) = (m.total as f64, m.avail as f64);
    vm(t, t - a, Value::Null, a, a, Value::Null)
}
#[cfg(target_os = "linux")]
pub fn stats() -> Value { parse_meminfo(&std::fs::read_to_string("/proc/meminfo").unwrap_or_default()) }
/// 缓存 = Cached + Buffers + SReclaimable - Shmem；可用 = MemAvailable
pub fn parse_meminfo(t: &str) -> Value {
    let kb = |k: &str| t.lines().find_map(|l| l.strip_prefix(k)?.strip_prefix(':')?.split_whitespace().next()?.parse::<f64>().ok()).unwrap_or(0.0) * 1024.0;
    let (total, free) = (kb("MemTotal"), kb("MemFree"));
    let cached = (kb("Cached") + kb("Buffers") + kb("SReclaimable") - kb("Shmem")).max(0.0);
    let av = kb("MemAvailable");
    let st = kb("SwapTotal");
    vm(total, (total - free - cached).max(0.0), json!(cached), free, if av > 0.0 { av } else { free + cached }, if st > 0.0 { json!(st - kb("SwapFree")) } else { Value::Null })
}

// ---------------- 进程列表 ----------------
/// AI 工具及其衍生进程（MCP 服务、Agent CLI、本地模型等）
static AI: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)claude|codex|gemini|qwen|cursor|windsurf|codeium|copilot|cline|roo-?code|kilo-?code|(?-u:\b)trae(?-u:\b)|kiro|qoder|aider|workbuddy|codebuddy|zcode|deepseek|(?-u:\b)dsh(?-u:\b)|lingma|iflow|kimi|comate|qodercli|opencode|ollama|lm ?studio|llama[.-]?(cpp|server)|(?-u:\b)mcp(?-u:\b)|mcp-|-mcp|modelcontextprotocol|playwright|puppeteer|chrome-devtools"));
/// 解释器 / 包运行器：按「运行的脚本或包」区分，而不是都叫 node
static INTERP: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)^(node|node\.exe|bun|bun\.exe|deno|deno\.exe|python[0-9.]*|python[0-9.]*\.exe|pythonw\.exe|uv|uv\.exe|uvx|uvx\.exe|npx|npm|pnpm|yarn|java|java\.exe|ruby|go)$"));
static MAC_SYSTEM: LazyLock<Regex> = LazyLock::new(|| re(r"^/(System|usr/(libexec|sbin|bin)|sbin|bin|Library/Apple)/"));
const WIN_CRITICAL: &[&str] = &["system", "registry", "smss.exe", "csrss.exe", "wininit.exe", "winlogon.exe", "services.exe", "lsass.exe", "lsaiso.exe",
    "svchost.exe", "fontdrvhost.exe", "dwm.exe", "memory compression", "secure system", "system idle process", "spoolsv.exe", "sihost.exe",
    "ctfmon.exe", "explorer.exe", "searchhost.exe", "startmenuexperiencehost.exe", "shellexperiencehost.exe", "runtimebroker.exe",
    "taskhostw.exe", "conhost.exe", "audiodg.exe", "msmpeng.exe", "securityhealthservice.exe", "wudfhost.exe", "dllhost.exe", "lsm.exe"];
/// 当前用户的桌面会话进程（窗口管理器、音频服务等）也算系统进程，不允许结束
static LINUX_SESSION: LazyLock<Regex> = LazyLock::new(|| re(r"^(systemd|dbus-daemon|dbus-broker|gnome-shell|gnome-session[\w-]*|gnome-keyring-daemon|gsd-[\w-]+|xdg-[\w-]+|Xorg|Xwayland|kwin[\w_-]*|plasmashell|ksmserver|kded\d*|kglobalaccel\d*|xfce4-[\w-]+|xfwm4|xfdesktop|lxqt-[\w-]+|cinnamon[\w-]*|mate-[\w-]+|budgie-[\w-]+|pipewire[\w-]*|wireplumber|pulseaudio|at-spi[\w-]*|ibus[\w-]*|fcitx\d*|gvfs[\w-]*|evolution-[\w-]+|tracker-[\w-]+|goa-[\w-]+|gjs|mutter[\w-]*|sd_[\w-]+|ssh-agent|gpg-agent|polkit[\w-]*|nautilus-desktop|dconf-service|obexd|bluetoothd|gdm[\w-]*|lightdm[\w-]*|sddm[\w-]*)$"));
static LINUX_DIR: LazyLock<Regex> = LazyLock::new(|| re(r"^/(usr/(lib|libexec|sbin)|sbin|lib|lib64)/"));

/// 从命令行参数中提取脚本 / 包名，用于显示
pub fn script_label(args: &str) -> String {
    static PART: LazyLock<Regex> = LazyLock::new(|| re(r#""[^"]*"|\S+"#));
    static ENTRY: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)^(index|main|cli|server|app)\.(c|m)?(js|ts|py)$"));
    for m in PART.find_iter(args) {
        let a = m.as_str(); let a = a.strip_prefix('"').unwrap_or(a); let a = a.strip_suffix('"').unwrap_or(a);
        if ["-e", "-c", "-p", "--eval", "--print"].contains(&a) || a.contains("\\012") { return String::new(); } // 内联代码，没有脚本名
        if a.is_empty() || a.starts_with('-') { continue; }
        let norm = a.replace('\\', "/");
        if let Some(i) = norm.rfind("node_modules/") {
            let rest: Vec<&str> = norm[i + 13..].split('/').collect();
            if rest[0] == ".bin" { return rest.get(1).filter(|x| !x.is_empty()).unwrap_or(&rest[0]).to_string(); }
            return if rest[0].starts_with('@') { rest.iter().take(2).copied().collect::<Vec<_>>().join("/") } else { rest[0].into() };
        }
        if ["-m", "run", "exec", "x", "dlx"].contains(&a.to_lowercase().as_str()) { continue; }
        let segs: Vec<&str> = norm.split('/').filter(|x| !x.is_empty()).collect();
        let b = segs.last().copied().unwrap_or(a);
        if ENTRY.is_match(b) && segs.len() > 1 { return format!("{}/{b}", segs[segs.len() - 2]); }
        return b.into();
    }
    String::new()
}

#[derive(Clone, Debug, Default)]
pub struct Proc { pub pid: i64, pub ppid: i64, pub mem: f64, pub exe: String, pub name: String, pub args: String, pub system: bool }

fn no_exe(x: &str) -> &str { if x.to_lowercase().ends_with(".exe") { &x[..x.len() - 4] } else { x } }
/// 归组：macOS 的 .app 按应用聚合（含 Helper 进程），解释器按脚本区分，其余按可执行文件名 → (key, name, runner, icon)
fn group_key(p: &Proc) -> (String, String, String, String) {
    let norm = p.exe.replace('\\', "/");
    if !WIN { if let Some(i) = norm.find(".app/").filter(|i| *i > 0) {
        let b = norm[..i + 4].to_string();
        return (format!("app:{b}"), base(&b).trim_end_matches(".app").into(), String::new(), b);
    } }
    let mut b = norm.rsplit('/').next().unwrap_or("").to_string();
    if b.is_empty() { b = if p.name.is_empty() { "?".into() } else { p.name.clone() }; }
    if INTERP.is_match(&b) || INTERP.is_match(&p.name) {
        let label = script_label(&p.args);
        let short = no_exe(&b).to_string();
        if !label.is_empty() { return (format!("script:{short}:{label}"), label, short, p.exe.clone()); }
    }
    (format!("exe:{}", if p.exe.is_empty() { &p.name } else { &p.exe }).to_lowercase(), no_exe(&b).into(), String::new(), p.exe.clone())
}

#[cfg(target_os = "macos")]
fn list_raw() -> Vec<Proc> {
    let (a, b) = rayon::join(|| run("/bin/ps", &["-axww", "-o", "pid=,ppid=,uid=,rss=,comm="], 60_000).out(), || run("/bin/ps", &["-axww", "-o", "pid=,args="], 60_000).out());
    let args: HashMap<i64, &str> = b.lines().filter_map(|l| { let (p, r) = l.trim_start().split_once(char::is_whitespace)?; Some((p.parse().ok()?, r)) }).collect();
    let uid = unsafe { libc::getuid() } as i64;
    let row = re(r"^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s(.*)$");
    a.lines().filter_map(|l| {
        let m = row.captures(l)?;
        let n = |i: usize| m[i].parse::<i64>().unwrap_or(0);
        let exe = m[5].trim().to_string();
        let full = args.get(&n(1)).copied().unwrap_or("");
        let rest = match full.strip_prefix(exe.as_str()) { Some(x) => x.trim().to_string(), None => full.split_whitespace().skip(1).collect::<Vec<_>>().join(" ") };
        Some(Proc { pid: n(1), ppid: n(2), mem: n(4) as f64 * 1024.0, name: base(&exe), args: rest, system: n(3) != uid || MAC_SYSTEM.is_match(&exe), exe })
    }).collect()
}
#[cfg(target_os = "linux")]
fn list_raw() -> Vec<Proc> {
    let uid = unsafe { libc::getuid() } as i64;
    children(std::path::Path::new("/proc")).into_iter().filter_map(|d| {
        let pid: i64 = d.file_name()?.to_str()?.parse().ok()?;
        let status = std::fs::read_to_string(d.join("status")).ok()?;
        let cmd = std::fs::read(d.join("cmdline")).unwrap_or_default();
        let args: Vec<String> = cmd.split(|b| *b == 0).filter(|x| !x.is_empty()).map(|x| String::from_utf8_lossy(x).into_owned()).collect();
        if args.is_empty() { return None; } // 内核线程
        let f = |k: &str| status.lines().find_map(|l| l.strip_prefix(k)?.strip_prefix(':')).unwrap_or("").trim().to_string();
        let first = |k: &str| f(k).split_whitespace().next().and_then(|x| x.parse::<i64>().ok()).unwrap_or(0);
        let exe = std::fs::read_link(d.join("exe")).map(|p| s(&p).trim_end_matches(" (deleted)").to_string()).unwrap_or_else(|_| args[0].clone());
        let (name, b) = (f("Name"), base(&exe));
        let system = first("Uid") != uid || LINUX_DIR.is_match(&exe) || LINUX_SESSION.is_match(&name) || LINUX_SESSION.is_match(&b);
        Some(Proc { pid, ppid: first("PPid"), mem: first("VmRSS") as f64 * 1024.0, name: if b.is_empty() { name } else { b }, args: args[1..].join(" "), system, exe })
    }).collect()
}
#[cfg(windows)]
fn list_raw() -> Vec<Proc> {
    let win = format!("{}\\", std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into()).to_lowercase());
    winps::parse_json(&winps::ps(include_str!("../assets/mem_procs.ps1"), 60_000).stdout).iter().map(|p| {
        let (exe, name, cmd) = (str_of(p, "exe").to_string(), str_of(p, "name").to_string(), str_of(p, "cmd"));
        let args = if let Some(r) = cmd.strip_prefix('"') { r.split_once('"').map(|x| x.1.trim()).unwrap_or("").to_string() }
            else if !exe.is_empty() && cmd.get(..exe.len()).is_some_and(|x| x.eq_ignore_ascii_case(&exe)) { cmd[exe.len()..].trim().into() }
            else { cmd.split_whitespace().skip(1).collect::<Vec<_>>().join(" ") };
        let system = p["mine"].as_bool() != Some(true) || p["session"].as_i64() == Some(0) || exe.is_empty()
            || WIN_CRITICAL.contains(&name.to_lowercase().as_str()) || exe.to_lowercase().starts_with(&win);
        Proc { pid: p["pid"].as_i64().unwrap_or(0), ppid: p["ppid"].as_i64().unwrap_or(0), mem: p["mem"].as_f64().unwrap_or(0.0), exe, name, args, system }
    }).collect()
}

#[derive(Default)]
struct Last { procs: HashMap<i64, Proc>, groups: HashMap<String, Value>, icons: HashSet<String> }
static LAST: LazyLock<Mutex<Last>> = LazyLock::new(Default::default);

pub fn list_processes() -> Value { let raw = list_raw(); group(raw, std::process::id() as i64) }

fn group(raw: Vec<Proc>, me: i64) -> Value {
    let by: HashMap<i64, &Proc> = raw.iter().map(|p| (p.pid, p)).collect();
    // 本应用自己的进程树，以及启动本应用的父进程链（终端、IDE 等）都不允许结束
    let mut prot = HashSet::from([me]);
    let mut cur = by.get(&me).copied();
    for _ in 0..50 { let Some(p) = cur else { break }; if p.ppid > 1 { prot.insert(p.ppid); } cur = by.get(&p.ppid).copied(); }
    let mut mine = HashSet::from([me]);
    loop { let n = mine.len(); for p in &raw { if mine.contains(&p.ppid) { mine.insert(p.pid); } } if mine.len() == n { break; } }
    prot.extend(mine);
    struct G { name: String, runner: String, icon: String, exe: String, mem: f64, pids: Vec<i64>, user: Vec<i64>, system: bool, own: bool, ai: bool, orphan: bool, detail: String }
    let mut order: Vec<String> = vec![];
    let mut gs: HashMap<String, G> = HashMap::new();
    for p in &raw {
        if p.pid == 0 || (!WIN && p.pid == 1) { continue; }
        let (key, name, runner, icon) = group_key(p);
        let interp = !runner.is_empty();
        let e = gs.entry(key.clone()).or_insert_with(|| { order.push(key); G { name, runner, icon, exe: p.exe.clone(), mem: 0.0, pids: vec![], user: vec![], system: true, own: false, ai: false, orphan: false, detail: String::new() } });
        e.mem += p.mem;
        e.pids.push(p.pid);
        // 组内只要有一个用户进程就不算系统进程；结束时只结束用户进程
        if !p.system { e.system = false; e.user.push(p.pid); }
        if prot.contains(&p.pid) { e.own = true; }
        let ai = AI.is_match(&format!("{} {}", p.exe, p.args));
        if !p.system && ai { e.ai = true; }
        // 父进程已经不在了的 AI 相关脚本进程，多半是工具退出后没清理干净的残留
        let parent = by.get(&p.ppid);
        let gone = if WIN { parent.is_none() } else { p.ppid == 1 || (LINUX && parent.is_some_and(|x| x.name == "systemd")) };
        if interp && gone && ai { e.orphan = true; }
        if e.detail.is_empty() { e.detail = format!("{}{}", if interp { format!("{} ", e.runner) } else { String::new() }, if p.args.is_empty() { &p.exe } else { &p.args }); }
    }
    let mut list: Vec<Value> = order.iter().map(|k| {
        let g = &gs[k];
        let block = if g.own { "本应用或启动本应用的程序" } else if g.system { "系统进程" } else { "" };
        json!({ "id": k, "name": g.name, "runner": g.runner, "iconPath": g.icon, "exe": g.exe, "mem": g.mem, "pids": g.pids, "userPids": g.user, "system": g.system, "self": g.own, "ai": g.ai, "orphan": g.orphan,
            "detail": g.detail.chars().take(400).collect::<String>(), "count": g.pids.len(), "killable": block.is_empty(), "blockReason": block })
    }).collect();
    list.sort_by(|a, b| b["mem"].as_f64().partial_cmp(&a["mem"].as_f64()).unwrap());
    let mut l = LAST.lock().unwrap();
    l.icons = list.iter().map(|g| str_of(g, "iconPath").to_string()).filter(|x| !x.is_empty()).collect();
    l.groups = list.iter().map(|g| (str_of(g, "id").to_string(), g.clone())).collect();
    drop(by);
    l.procs = raw.into_iter().map(|p| (p.pid, p)).collect();
    Value::Array(list)
}
pub fn icon_allowed(p: &str) -> bool { LAST.lock().unwrap().icons.contains(p) }

// ---------------- 结束进程 ----------------
#[cfg(unix)]
fn kill(targets: &[(String, Proc)]) -> (HashSet<i64>, String) {
    let alive = |p: i64| unsafe { libc::kill(p as i32, 0) == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM) };
    // 只结束和扫描时一致的进程（PID 可能已被复用）
    let now: HashMap<i64, String> = list_raw().into_iter().map(|p| (p.pid, p.exe)).collect();
    let pids: Vec<i64> = targets.iter().filter(|(_, p)| p.pid > 1 && now.get(&p.pid) == Some(&p.exe)).map(|(_, p)| p.pid).collect();
    for p in &pids { unsafe { libc::kill(*p as i32, libc::SIGTERM); } }
    // 给程序 3 秒正常退出（保存状态），仍未退出的强制结束
    for _ in 0..15 { if !pids.iter().any(|p| alive(*p)) { break; } std::thread::sleep(Duration::from_millis(200)); }
    for p in pids.iter().filter(|p| alive(**p)) { unsafe { libc::kill(*p as i32, libc::SIGKILL); } }
    std::thread::sleep(Duration::from_millis(300));
    (pids.into_iter().filter(|p| alive(*p)).collect(), String::new())
}
#[cfg(windows)]
fn kill(targets: &[(String, Proc)]) -> (HashSet<i64>, String) {
    let list = targets.iter().map(|(_, p)| format!("@{{p={};n={}}}", p.pid, winps::psq(no_exe(&p.name)))).collect::<Vec<_>>().join(",");
    let r = winps::ps(&format!("\n$ended = @(); $failed = @()\nforeach ($t in @({list})) {{\n  $p = Get-Process -Id $t.p -ErrorAction SilentlyContinue\n  if (-not $p -or $p.ProcessName -ne $t.n) {{ continue }}\n  try {{ Stop-Process -Id $t.p -Force -ErrorAction Stop; $ended += $t.p }} catch {{ $failed += $t.p }}\n}}\n@{{ ended = $ended; failed = $failed }} | ConvertTo-Json -Compress"), 60_000);
    match r.last_json() {
        Some(j) => (match &j["failed"] { Value::Array(a) => a.iter().filter_map(|x| x.as_i64()).collect(), v => v.as_i64().into_iter().collect() }, String::new()),
        None => (targets.iter().map(|t| t.1.pid).collect(), r.first_err().into()),
    }
}

/// ids：进程组 id；只接受最近一次列表中可结束的组
pub fn kill_groups(ids: &[String]) -> Value {
    let (mut targets, mut results): (Vec<(String, Proc)>, Vec<Value>) = (vec![], vec![]);
    let mut ok_ids = vec![];
    {
        let l = LAST.lock().unwrap();
        for id in ids {
            match l.groups.get(id) {
                Some(g) if g["killable"] == json!(true) => {
                    ok_ids.push(id.clone());
                    for pid in g["userPids"].as_array().into_iter().flatten().filter_map(|x| x.as_i64()) { if let Some(p) = l.procs.get(&pid) { targets.push((id.clone(), p.clone())); } }
                }
                g => results.push(json!({ "id": id, "ok": false, "error": g.map(|g| str_of(g, "blockReason")).unwrap_or("请先刷新进程列表") })),
            }
        }
    }
    if targets.is_empty() { return json!({ "results": results }); }
    let (failed, err) = kill(&targets);
    for id in ok_ids {
        let bad = targets.iter().filter(|t| t.0 == id && failed.contains(&t.1.pid)).count();
        results.push(if bad > 0 { json!({ "id": id, "ok": false, "error": format!("{bad} 个进程无法结束{}", if err.is_empty() { "（可能需要更高权限）".into() } else { format!("：{err}") }) }) } else { json!({ "id": id, "ok": true }) });
    }
    json!({ "results": results })
}

// ---------------- 释放内存 ----------------
fn done(mode: &str, before: Value, key: &str, wait: u64, note: &str) -> Value {
    std::thread::sleep(Duration::from_millis(wait));
    let after = stats();
    let freed = (after[key].as_f64().unwrap_or(0.0) - before[key].as_f64().unwrap_or(0.0)).max(0.0);
    json!({ "ok": true, "mode": mode, "before": before, "after": after, "freed": freed, "note": note })
}
fn or_default(x: &str) -> &str { if x.trim().is_empty() { "释放内存失败" } else { x.trim() } }

#[cfg(windows)]
pub fn release() -> Value {
    let before = stats();
    let inner = winps::encode(&format!("$ProgressPreference=\"SilentlyContinue\";{}", include_str!("../assets/mem_deep.ps1")));
    let r = winps::ps(&include_str!("../assets/mem_release.ps1").replace("__EXE__", &winps::psq(&winps::POWERSHELL)).replace("__INNER__", &inner), 180_000);
    let j = r.last_json().unwrap_or_default();
    match str_of(&j, "mode") {
        "deep" => done("deep", before, "available", 800, if j["code"] == json!(5) { "已整理所有进程的内存，但系统拒绝清空备用列表" } else { "已整理所有进程的内存，并清空了系统备用缓存" }),
        "basic" => done("basic", before, "available", 800, if j["canceled"] == json!(true) { "没有获得管理员权限，只整理了当前用户进程的内存" } else { "无法获得管理员权限，只整理了当前用户进程的内存" }),
        _ => json!({ "ok": false, "error": or_default(r.first_err()) }),
    }
}
/// Linux：清空页缓存；pkexec 弹出管理员授权窗口（126 = 取消）
#[cfg(target_os = "linux")]
pub fn release() -> Value {
    let before = stats();
    let Some(pk) = ["/usr/bin/pkexec", "/bin/pkexec"].into_iter().find(|x| std::path::Path::new(x).exists()) else { return json!({ "ok": false, "error": "没有找到 pkexec，无法获取管理员权限" }) };
    let r = run(pk, &["/bin/sh", "-c", "sync; echo 3 > /proc/sys/vm/drop_caches"], 180_000);
    if r.code == 126 { return json!({ "ok": false, "canceled": true }); }
    if r.code != 0 { return json!({ "ok": false, "error": or_default(&r.err()) }); }
    done("drop_caches", before, "free", 500, "已清空系统的文件缓存")
}
/// macOS：purge 需要管理员权限，由系统弹出密码框
#[cfg(target_os = "macos")]
pub fn release() -> Value {
    let before = stats();
    let r = run("/usr/bin/osascript", &["-e", "do shell script \"/usr/sbin/purge\" with administrator privileges"], 180_000);
    if r.code != 0 { return if r.err().contains("-128") { json!({ "ok": false, "canceled": true }) } else { json!({ "ok": false, "error": or_default(&r.err()) }) }; }
    done("purge", before, "free", 500, "已清空系统磁盘缓存")
}
