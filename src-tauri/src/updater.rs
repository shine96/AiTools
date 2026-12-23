//! 应用内更新：检查 GitHub Releases → 下载完整安装包（带进度、可取消、SHA-256 校验）→ 退出并安装 → 重新打开
//!
//! 安装包的文件名、数据目录和 update-pending.json 的格式都与 Electron 版（v1.13.1 及以前）相同，
//! 旧版可以直接在应用内升级到新版，新版启动后读取旧版写下的记录并提示结果。
//! 各平台安装方式（耗时步骤都在退出前完成并显示进度）：
//!   Windows 安装版：运行新的 NSIS 安装包（--updated），装完自动启动
//!   Windows 免安装版 / Linux AppImage：复制到旧文件旁边 → 改名替换 → 启动
//!   Windows 安装版 / Linux 优先使用快速更新（见 quick.rs）
//!   macOS：zip 解压到 .app 所在文件夹 → 本进程退出 → 改名替换 .app（失败则还原）→ 启动
use crate::api::user_data;
use crate::util::*;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

const REPO: &str = "shine96/AiTools";
const MIRROR: &str = "https://gh-proxy.com/";
const SOURCES: &[&str] = &["auto", "github", "mirror", "custom"];

pub fn version() -> String {
    #[cfg(debug_assertions)]
    if let Ok(v) = std::env::var("AITOOLS_FAKE_VERSION") { return v; }
    env!("AITOOLS_VERSION").into()
}
fn api_url() -> String {
    #[cfg(debug_assertions)]
    if let Ok(v) = std::env::var("AITOOLS_FAKE_API") { return v; }
    format!("https://api.github.com/repos/{REPO}/releases/latest")
}

// ---------------- 更新源设置（userData/update-settings.json） ----------------
fn settings_file() -> PathBuf { user_data().join("update-settings.json") }
pub fn read_json(p: &Path) -> Value { std::fs::read(p).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(Value::Null) }
pub fn write_json(p: &Path, v: &Value) -> Result<(), String> {
    if let Some(d) = p.parent() { std::fs::create_dir_all(d).map_err(|e| e.to_string())?; }
    std::fs::write(p, v.to_string()).map_err(|e| e.to_string())
}
/// 镜像地址：必须是 https:// 开头的网址，统一以 / 结尾
pub fn normalize_mirror(u: &str) -> Option<String> {
    static R: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"(?i)^https://[a-z0-9.-]+(:[0-9]+)?(/\S*)?$").unwrap());
    let v = u.trim();
    if !R.is_match(v) { return None; }
    Some(if v.ends_with('/') { v.into() } else { format!("{v}/") })
}
#[derive(Clone)]
struct Source { source: String, custom: String, mirror: String }
fn source_of(s: &Value) -> Source {
    // 1.6.0 只有一个可修改的镜像地址（mirror 字段）：改过的地址当作自定义镜像站
    let legacy = if s.get("custom").is_none() { normalize_mirror(str_of(s, "mirror")).filter(|m| m != MIRROR) } else { None };
    let custom = normalize_mirror(str_of(s, "custom")).or(legacy.clone()).unwrap_or_default();
    let mut source = SOURCES.iter().find(|x| **x == str_of(s, "source")).unwrap_or(&"auto").to_string();
    if legacy.is_some() && source == "mirror" { source = "custom".into(); }
    if source == "custom" && custom.is_empty() { source = "auto".into(); }
    Source { mirror: if source == "custom" { custom.clone() } else { MIRROR.into() }, source, custom }
}
fn source() -> Source { source_of(&read_json(&settings_file())) }
impl Source {
    fn json(&self) -> Value { json!({ "source": self.source, "custom": self.custom, "mirror": self.mirror, "defaultMirror": MIRROR }) }
    fn always_mirror(&self) -> bool { self.source == "mirror" || self.source == "custom" }
    fn wrap(&self, u: &str) -> String { format!("{}{u}", self.mirror) }
    fn host(&self) -> String { self.mirror.trim_start_matches("https://").split('/').next().unwrap_or("镜像站").into() }
}
pub fn get_source() -> Value { source().json() }
pub fn set_source(v: &Value) -> Value {
    let src = str_of(v, "source");
    if !SOURCES.contains(&src) { return json!({ "error": "未知的更新源" }); }
    let mut custom = source().custom;
    if src == "custom" {
        match normalize_mirror(str_of(v, "custom")) { Some(c) => custom = c, None => return json!({ "error": "请输入以 https:// 开头的镜像地址，例如 https://gh-proxy.com/" }) }
    }
    if let Err(e) = write_json(&settings_file(), &json!({ "source": src, "custom": custom })) { return json!({ "error": format!("保存失败：{e}") }); }
    PREFER_MIRROR.store(false, SeqCst);
    let mut r = get_source();
    r["ok"] = json!(true);
    r
}

// ---------------- 状态 ----------------
static PREFER_MIRROR: AtomicBool = AtomicBool::new(false); // 「自动」模式下本次运行中直连 GitHub 失败过，之后直接用镜像
static CANCEL: AtomicBool = AtomicBool::new(false);
#[derive(Clone)]
struct Asset { name: String, url: String, size: u64, digest: String }
#[derive(Default)]
struct St { latest: Option<(String, Option<Asset>)>, quick: Option<(Value, Value)>, downloaded: Option<(PathBuf, String, String)> } // downloaded: 文件、版本、文件名
static ST: LazyLock<Mutex<St>> = LazyLock::new(Default::default);

/// 走系统代理设置（停顿超时由下载循环自己判断）
pub fn client(connect: u64) -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder().user_agent("AiTools-Updater").connect_timeout(Duration::from_millis(connect)).timeout(None::<Duration>)
        .tcp_keepalive(Duration::from_secs(15)).build().map_err(|e| err_chain(&e))
}
pub fn err_chain(e: &dyn std::error::Error) -> String {
    let mut m = e.to_string();
    let mut c = e.source();
    while let Some(x) = c { m = x.to_string(); c = x.source(); }
    m
}
fn get(url: &str, timeout: u64, api: bool) -> Result<(u16, String), String> {
    let mut r = client(timeout)?.get(url).timeout(Duration::from_millis(timeout));
    if api { r = r.header("Accept", "application/vnd.github+json"); }
    let r = r.send().map_err(|e| if e.is_timeout() { "连接超时".into() } else { err_chain(&e) })?;
    let st = r.status().as_u16();
    Ok((st, r.text().map_err(|e| err_chain(&e))?))
}

fn parse_ver(v: &str) -> Vec<u64> {
    v.trim_start_matches(['v', 'V']).split('-').next().unwrap_or("").split('.').map(|x| x.chars().take_while(|c| c.is_ascii_digit()).collect::<String>().parse().unwrap_or(0)).collect()
}
pub fn compare_ver(a: &str, b: &str) -> std::cmp::Ordering {
    let (x, y) = (parse_ver(a), parse_ver(b));
    (0..x.len().max(y.len())).map(|i| x.get(i).unwrap_or(&0).cmp(y.get(i).unwrap_or(&0))).find(|o| o.is_ne()).unwrap_or(std::cmp::Ordering::Equal)
}

// ---------------- 安装包选择 ----------------
fn env_path(k: &str) -> Option<PathBuf> { std::env::var_os(k).filter(|v| !v.is_empty()).map(PathBuf::from) }
pub fn portable() -> Option<PathBuf> { if cfg!(windows) { env_path("PORTABLE_EXECUTABLE_FILE") } else { None } }
pub fn arch() -> &'static str { if cfg!(target_arch = "aarch64") { "arm64" } else if cfg!(target_arch = "x86") { "ia32" } else { "x64" } }
/// …/AiTools.app/Contents/MacOS/aitools → …/AiTools.app
fn mac_bundle() -> Option<PathBuf> { std::env::current_exe().ok()?.ancestors().nth(3).map(|p| p.to_path_buf()).filter(|p| s(p).ends_with(".app")) }

fn pick(assets: &[Asset]) -> (Option<Asset>, Option<Asset>) {
    let a = arch();
    let find = |x: String| assets.iter().find(|v| v.name.ends_with(&x)).cloned();
    if cfg!(windows) {
        let x = find(format!("win-{a}-{}.exe", if portable().is_some() { "portable" } else { "setup" }));
        (x.clone(), x)
    } else if cfg!(target_os = "macos") { (find(format!("mac-{a}.zip")), find(format!("mac-{a}.dmg"))) } else {
        let names: &[&str] = if a == "x64" { &["x64", "x86_64", "amd64"] } else { &["arm64", "aarch64"] };
        let by = |ext: &str| names.iter().find_map(|n| find(format!("linux-{n}.{ext}")));
        let img = by("AppImage");
        (img.clone(), if env_path("APPIMAGE").is_some() { img } else { by(package_kind()).or(img) })
    }
}
/// Linux：当前程序是用哪种软件包安装的（决定下载哪种安装包）
fn package_kind() -> &'static str {
    let exe = crate::quick::shell_exe().map(|p| s(&p)).unwrap_or_default();
    [("deb", "dpkg-query", "-S"), ("rpm", "rpm", "-qf"), ("pacman", "pacman", "-Qo")].iter().find(|(_, c, a)| run(c, &[a, &exe], 10_000).code == 0).map_or("deb", |x| x.0)
}
fn writable(p: &Path) -> bool {
    #[cfg(unix)]
    { use std::os::unix::ffi::OsStrExt; std::ffi::CString::new(p.as_os_str().as_bytes()).is_ok_and(|c| unsafe { libc::access(c.as_ptr(), libc::W_OK) } == 0) }
    #[cfg(not(unix))]
    { p.exists() }
}
/// 能否在应用内直接安装；不能时返回原因（界面改为「前往下载」）
fn blocker() -> Option<String> {
    if cfg!(windows) { return if cfg!(debug_assertions) { Some("开发模式下不支持自动安装".into()) } else { None }; }
    if cfg!(target_os = "linux") {
        let Some(t) = env_path("APPIMAGE") else { return Some(format!("通过软件包（{}）安装的版本请下载新的安装包后安装", package_kind())) };
        return if writable(&t) && t.parent().is_some_and(writable) { None } else { Some("没有权限替换当前的 AppImage 文件".into()) };
    }
    let Some(b) = mac_bundle() else { return Some("开发模式下不支持自动安装".into()) };
    if s(&b).contains("/AppTranslocation/") || b.starts_with("/Volumes") { return Some("应用不在「应用程序」文件夹中运行，请先把它拖到「应用程序」".into()); }
    if b.parent().is_some_and(writable) && writable(&b) { None } else { Some("没有权限替换当前应用".into()) }
}

// ---------------- 检查 ----------------
pub fn check() -> Value {
    let src = source();
    let api = api_url();
    let (mut res, mut via, mut direct_err) = (None, false, String::new());
    if src.source == "github" || (src.source == "auto" && !PREFER_MIRROR.load(SeqCst)) {
        match get(&api, 8000, true) {
            // GitHub 不可用（网络错误、限流、服务器错误）时才换镜像；404 之类的正常结果不换
            Ok((c, _)) if c == 403 || c == 429 || c >= 500 => direct_err = format!("HTTP {c}"),
            Ok(r) => res = Some(r),
            Err(e) => direct_err = e,
        }
        if res.is_none() && src.source == "github" { return json!({ "error": format!("连不上 GitHub（{direct_err}）。可以在「设置」里把更新源改为「自动」或「镜像站」") }); }
    }
    if res.is_none() {
        match get(&src.wrap(&api), 15000, true) {
            Ok(r) => { via = true; res = Some(r); }
            Err(e) => return json!({ "error": format!("{}：{e}。可以在「设置」里更换更新源", if src.always_mirror() { format!("镜像站 {} 连接失败", src.host()) } else { format!("连不上 GitHub（{direct_err}），镜像站 {} 也连接失败", src.host()) }) }),
        }
        let c = res.as_ref().unwrap().0;
        if !(200..300).contains(&c) { return json!({ "error": format!("镜像站 {} 返回 HTTP {c}，请在「设置」里更换更新源或镜像地址", src.host()) }); }
        if src.source == "auto" { PREFER_MIRROR.store(true, SeqCst); }
    }
    let (code, body) = res.unwrap();
    if code == 404 { return json!({ "error": "还没有发布任何版本" }); }
    if !(200..300).contains(&code) { return json!({ "error": format!("GitHub 返回 HTTP {code}") }); }
    let Ok(d) = serde_json::from_str::<Value>(&body) else { return json!({ "error": if via { format!("镜像站 {} 返回的不是 GitHub 的数据，请检查镜像地址", src.host()) } else { "GitHub 返回的数据无法识别".into() } }) };
    let assets: Vec<Asset> = d["assets"].as_array().into_iter().flatten().map(|a| Asset { name: str_of(a, "name").into(), url: str_of(a, "browser_download_url").into(),
        size: a["size"].as_u64().unwrap_or(0), digest: str_of(a, "digest").trim_start_matches("sha256:").to_lowercase() }).collect();
    let (cur, ver) = (version(), str_of(&d, "tag_name").trim_start_matches(['v', 'V']).to_string());
    let (install, manual) = pick(&assets);
    // 快速更新：说明文件的签名有效、外壳没变时，只下载程序本体
    let (mut quick, mut note) = (None, String::new());
    let has = compare_ver(&ver, &cur).is_gt();
    if let Some(q) = assets.iter().find(|a| a.name == format!("AiTools-{ver}-quick.json")).filter(|_| has && crate::quick::supported()) {
        let direct = if via { None } else { get(&q.url, 8000, false).ok().filter(|r| r.0 == 200) };
        let text = direct.or_else(|| if src.source == "github" { None } else { get(&src.wrap(&q.url), 15000, false).ok().filter(|r| r.0 == 200) });
        match text.ok_or_else(|| "快速更新的说明文件下载失败".to_string()).and_then(|t| crate::quick::usable(&t.1, &ver)) {
            Ok((m, e)) => match assets.iter().find(|a| a.name == str_of(&e, "file")) {
                // 大小和 SHA-256 以带签名的说明文件为准
                Some(a) => quick = Some((Asset { size: e["size"].as_u64().unwrap_or(0), digest: str_of(&e, "sha256").into(), ..a.clone() }, m, e)),
                None => note = "没有找到快速更新包".into(),
            },
            Err(e) => note = e,
        }
    }
    let hot = quick.is_some();
    let (install, quick) = match quick { Some((a, m, e)) => (Some(a), Some((m, e))), None => (install, None) };
    let block = if hot { None } else if install.is_some() { blocker() } else { Some("没有找到适合当前系统的安装包".into()) };
    let page = str_of(&d, "html_url");
    // Release 正文里 <!-- i18n --> 之后是英文和日文日志，<!-- downloads --> 之后是下载说明；界面只显示中文日志
    let notes = str_of(&d, "body").split("<!-- downloads -->").next().unwrap().split("<!-- i18n -->").next().unwrap();
    static CUT: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"(?m)^##\s*(?:下载|Download)\s*$").unwrap());
    static HEAD: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"(?m)^##\s*更新日志\s*$").unwrap());
    let notes = HEAD.replace(CUT.split(notes).next().unwrap_or(""), "").trim().to_string();
    let r = json!({ "hot": hot, "hotNote": note, "current": cur, "latest": ver, "hasUpdate": has, "notes": notes, "publishedAt": d["published_at"], "pageUrl": page,
        "manualUrl": manual.map(|m| if via { src.wrap(&m.url) } else { m.url }).unwrap_or_else(|| page.into()),
        "mirror": if via { json!(src.host()) } else { Value::Null }, "source": src.source,
        "assetName": install.as_ref().map(|a| a.name.clone()), "assetSize": install.as_ref().map(|a| a.size).unwrap_or(0), "canAutoInstall": block.is_none(), "blocker": block });
    { let mut st = ST.lock().unwrap(); st.latest = Some((ver, install)); st.quick = quick; }
    r
}

// ---------------- 下载 ----------------
pub fn cancel() { CANCEL.store(true, SeqCst); }
pub fn download(on: Progress) -> Value {
    let Some((ver, Some(asset))) = ST.lock().unwrap().latest.clone() else { return json!({ "error": "请先检查更新" }) };
    if ST.lock().unwrap().downloaded.as_ref().is_some_and(|d| d.1 == ver && d.2 == asset.name && d.0.exists()) {
        on(json!({ "received": asset.size, "total": asset.size, "speed": 0 }));
        return json!({ "ok": true });
    }
    // 文件名来自网络：只取安全的文件名部分
    if asset.name.contains(['/', '\\']) || asset.name.starts_with('.') { return json!({ "error": "安装包文件名无效" }); }
    let dir = std::env::temp_dir().join("aitools-update");
    if let Err(e) = std::fs::create_dir_all(&dir) { return json!({ "error": e.to_string() }); }
    let (file, part) = (dir.join(&asset.name), dir.join(format!("{}.part", asset.name)));
    CANCEL.store(false, SeqCst);
    let src = source();
    let tries: &[bool] = if src.always_mirror() { &[true] } else if src.source == "github" { &[false] } else if PREFER_MIRROR.load(SeqCst) { &[true] } else { &[false, true] };
    let mut last = String::new();
    for &m in tries {
        let host = if m { json!(src.host()) } else { Value::Null };
        let r = download_once(&if m { src.wrap(&asset.url) } else { asset.url.clone() }, &part, &asset, &|mut p| { p["mirror"] = host.clone(); on(p) });
        if CANCEL.load(SeqCst) { let _ = std::fs::remove_file(&part); return json!({ "canceled": true }); }
        match r {
            Ok(sha) => {
                // GitHub 为 Release 附件提供 sha256 摘要，校验通过才允许安装
                if !asset.digest.is_empty() && asset.digest != sha { let _ = std::fs::remove_file(&part); return json!({ "error": "文件校验失败（SHA-256 不一致），已放弃安装" }); }
                if let Err(e) = std::fs::rename(&part, &file) { return json!({ "error": e.to_string() }); }
                on(json!({ "received": asset.size, "total": asset.size, "speed": 0, "mirror": host }));
                if m && src.source == "auto" { PREFER_MIRROR.store(true, SeqCst); }
                ST.lock().unwrap().downloaded = Some((file, ver, asset.name));
                return json!({ "ok": true, "verified": !asset.digest.is_empty(), "mirror": host });
            }
            Err(e) => last = if m { format!("镜像站 {}：{e}", src.host()) } else { e },
        }
    }
    let _ = std::fs::remove_file(&part);
    json!({ "error": format!("{last}{}", if src.source == "github" { "。可以在「设置」里把更新源改为「自动」或「镜像站」" } else { "" }) })
}
fn download_once(url: &str, part: &Path, asset: &Asset, on: Progress) -> Result<String, String> {
    let resp = client(20_000)?.get(url).send().map_err(|e| if e.is_timeout() { "连接超时".into() } else { err_chain(&e) })?;
    if !resp.status().is_success() { return Err(format!("下载失败：HTTP {}", resp.status().as_u16())); }
    let total = resp.content_length().filter(|x| *x > 0).unwrap_or(asset.size);
    // 读取放在单独的线程：30 秒没有收到数据就放弃，取消也能立即生效
    let (tx, rx) = std::sync::mpsc::sync_channel::<Result<Vec<u8>, String>>(16);
    std::thread::spawn(move || {
        let mut r = resp;
        let mut b = vec![0u8; 128 * 1024];
        loop {
            match r.read(&mut b) { Ok(0) => break, Ok(n) => if tx.send(Ok(b[..n].to_vec())).is_err() { break }, Err(e) => { let _ = tx.send(Err(err_chain(&e))); return; } }
        }
        let _ = tx.send(Ok(vec![]));
    });
    let mut out = std::fs::File::create(part).map_err(|e| e.to_string())?;
    let mut h = Sha256::new();
    let (mut got, mut tick, mut t0, mut b0, mut speed) = (0u64, Instant::now(), Instant::now(), 0u64, 0.0);
    let mut last_data = Instant::now();
    on(json!({ "received": 0, "total": total, "speed": 0 }));
    loop {
        if CANCEL.load(SeqCst) { return Err("已取消".into()); }
        let c = match rx.recv_timeout(Duration::from_millis(200)) {
            Ok(c) => c.map_err(|e| format!("下载中断：{e}"))?,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => { if last_data.elapsed() > Duration::from_secs(30) { return Err("下载中断（30 秒没有收到数据）".into()); } continue; }
            Err(_) => return Err("下载中断".into()),
        };
        if c.is_empty() { break; }
        last_data = Instant::now();
        h.update(&c);
        out.write_all(&c).map_err(|e| e.to_string())?;
        got += c.len() as u64;
        if tick.elapsed() > Duration::from_millis(150) {
            let e = t0.elapsed().as_secs_f64();
            if e >= 0.5 { speed = (got - b0) as f64 / e; b0 = got; t0 = Instant::now(); }
            on(json!({ "received": got, "total": total, "speed": speed }));
            tick = Instant::now();
        }
    }
    out.sync_all().map_err(|e| e.to_string())?;
    if asset.size > 0 && got != asset.size { return Err("下载的文件不完整".into()); }
    Ok(h.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

// ---------------- 安装 ----------------
fn pending_file() -> PathBuf { user_data().join("update-pending.json") }
pub fn error_file() -> PathBuf { user_data().join("update-error.txt") }
#[cfg(unix)]
pub fn shq(x: &str) -> String { format!("'{}'", x.replace('\'', "'\\''")) }

#[cfg(any(windows, target_os = "linux"))]
fn copy_progress(src: &Path, dst: &Path, on: &dyn Fn(f64)) -> Result<(), String> {
    let e = |e: std::io::Error| e.to_string();
    let total = src.metadata().map_err(e)?.len().max(1) as f64;
    let (mut r, mut w) = (std::fs::File::open(src).map_err(e)?, std::fs::File::create(dst).map_err(e)?);
    let (mut b, mut n, mut t) = (vec![0u8; 1 << 20], 0usize, Instant::now());
    loop {
        let k = r.read(&mut b).map_err(e)?;
        if k == 0 { break; }
        w.write_all(&b[..k]).map_err(e)?;
        n += k;
        if t.elapsed() > Duration::from_millis(120) { t = Instant::now(); on(n as f64 / total * 100.0); }
    }
    w.sync_all().map_err(e)?;
    on(100.0);
    Ok(())
}
#[cfg(unix)]
pub fn detached(script: &str) -> Result<(), String> {
    use std::os::unix::process::CommandExt;
    Command::new("/bin/bash").args(["-c", script]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).process_group(0).spawn().map(|_| ()).map_err(|e| e.to_string())
}

/// 返回结果；ok 为 true 时调用方应在 0.8 秒后退出应用
pub fn install(on: Progress) -> Value {
    let Some((file, ver, name)) = ST.lock().unwrap().downloaded.clone().filter(|d| d.0.exists()) else { return json!({ "error": "安装包不存在，请重新下载" }) };
    // 下载的是快速更新包时，用对应的说明安装
    let quick = ST.lock().unwrap().quick.clone().filter(|q| str_of(&q.1, "file") == name && str_of(&q.0, "version") == ver);
    if let Some(b) = blocker().filter(|_| quick.is_none()) { return json!({ "error": b }); }
    let _ = std::fs::remove_file(error_file());
    let step = |n: &str, p: f64| on(json!({ "step": n, "percent": p.clamp(0.0, 100.0).round() }));
    if let Err(e) = write_json(&pending_file(), &json!({ "from": version(), "to": ver, "at": now_ms() as u64, "hot": quick.is_some() })) { return json!({ "error": e }); }
    let r = match &quick { Some((m, e)) => crate::quick::install(&file, m, e, &step).map(|_| false), None => install_platform(&file, &ver, &step) };
    match r { Ok(external) => json!({ "ok": true, "external": external }), Err(e) => { let _ = std::fs::remove_file(pending_file()); json!({ "error": e }) } }
}

#[cfg(windows)]
fn install_platform(file: &Path, _ver: &str, step: &dyn Fn(&str, f64)) -> Result<bool, String> {
    use std::os::windows::process::CommandExt;
    const DETACHED: u32 = 0x0000_0008 | 0x0000_0200;
    let Some(target) = portable() else {
        step("正在启动安装程序…", 100.0);
        // 装在 Program Files 下时是「所有用户」安装，否则是「仅当前用户」
        let exe = std::env::current_exe().map(|p| s(&p).to_lowercase()).unwrap_or_default();
        let all = ["ProgramFiles", "ProgramFiles(x86)", "ProgramW6432"].iter().filter_map(|k| std::env::var(k).ok()).any(|p| exe.starts_with(&format!("{}\\", p.to_lowercase().trim_end_matches('\\'))));
        Command::new(file).args(["--updated", "--force-run", if all { "/allusers" } else { "/currentuser" }]).creation_flags(DETACHED).spawn().map_err(|e| e.to_string())?;
        return Ok(true);
    };
    use crate::winps::{encode, psq};
    let staged = PathBuf::from(format!("{}.new", s(&target)));
    if let Err(e) = copy_progress(file, &staged, &|p| step("正在复制新版本…", p)) { let _ = std::fs::remove_file(&staged); return Err(format!("复制新版本失败：{e}")); }
    let (st, tg) = (psq(&s(&staged)), psq(&s(&target)));
    let script = [format!("Wait-Process -Id {} -ErrorAction SilentlyContinue", std::process::id()), "$ok = $false".into(),
        format!("for ($i = 0; $i -lt 40; $i++) {{ try {{ Move-Item -LiteralPath {st} -Destination {tg} -Force -ErrorAction Stop; $ok = $true; break }} catch {{ Start-Sleep -Milliseconds 250 }} }}"),
        format!("if (-not $ok) {{ Remove-Item -LiteralPath {st} -Force -ErrorAction SilentlyContinue; Set-Content -LiteralPath {} -Value '旧版本的文件被占用，无法替换' -Encoding UTF8 }}", psq(&s(&error_file()))),
        format!("Start-Process -FilePath {tg}")].join("; ");
    Command::new("powershell.exe").args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-EncodedCommand", &encode(&script)])
        .creation_flags(0x0800_0000 | 0x200).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().map_err(|e| e.to_string())?;
    Ok(false)
}
#[cfg(target_os = "linux")]
fn install_platform(file: &Path, _ver: &str, step: &dyn Fn(&str, f64)) -> Result<bool, String> {
    use std::os::unix::fs::PermissionsExt;
    let target = env_path("APPIMAGE").ok_or("无法定位 AppImage 文件")?;
    let staged = PathBuf::from(format!("{}.new-{}", s(&target), now_ms() as u64));
    let r = copy_progress(file, &staged, &|p| step("正在复制新版本…", p))
        .and_then(|_| std::fs::set_permissions(&staged, std::fs::Permissions::from_mode(0o755)).map_err(|e| e.to_string()))
        .and_then(|_| { step("正在替换旧版本…", 100.0); std::fs::rename(&staged, &target).map_err(|e| e.to_string()) });
    if let Err(e) = r { let _ = std::fs::remove_file(&staged); return Err(format!("替换 AppImage 失败：{e}")); }
    detached(&format!("while kill -0 {} 2>/dev/null; do sleep 0.2; done\nnohup {} >/dev/null 2>&1 &", std::process::id(), shq(&s(&target))))?;
    Ok(false)
}
#[cfg(target_os = "macos")]
fn install_platform(file: &Path, ver: &str, step: &dyn Fn(&str, f64)) -> Result<bool, String> {
    let old = mac_bundle().ok_or("无法定位应用位置")?;
    let parent = old.parent().ok_or("无法定位应用位置")?;
    let stage = parent.join(format!(".aitools-update-{}", ver.replace(['/', '.'], "-")));
    let _ = std::fs::remove_dir_all(&stage);
    std::fs::create_dir_all(&stage).map_err(|e| format!("无法写入应用所在的文件夹：{e}"))?;
    let fail = |m: String| { let _ = std::fs::remove_dir_all(&stage); Err(m) };
    step("正在解压新版本…", 0.0);
    let r = run("/usr/bin/ditto", &["-x", "-k", &s(file), &s(&stage)], 600_000);
    if r.code != 0 { return fail(format!("解压安装包失败：{}", r.err().trim())); }
    let Some(src) = children(&stage).into_iter().find(|p| s(p).ends_with(".app") && p.join("Contents/MacOS").exists()) else { return fail("安装包中没有找到完整的应用".into()) };
    step("正在准备新版本…", 98.0);
    run("/usr/bin/xattr", &["-cr", &s(&src)], 60_000);
    step("新版本已准备好", 100.0);
    let renamed = parent.join(src.file_name().unwrap());
    let dest = if renamed != old && !renamed.exists() { renamed } else { old.clone() };
    let q = |p: &Path| shq(&s(p));
    let (o, d, sr, bk, er) = (q(&old), q(&dest), q(&src), shq(&format!("{}.old-{}", s(&old), now_ms() as u64)), q(&error_file()));
    if let Err(e) = detached(&format!("while kill -0 {} 2>/dev/null; do sleep 0.2; done\nif mv {o} {bk}; then\n  if mv {sr} {d}; then rm -rf {bk}\n  else mv {bk} {o}; echo '替换应用失败，已保留旧版本' > {er}; fi\nelse echo '无法移动旧版本的应用（可能没有权限）' > {er}; fi\nif [ -d {d} ]; then open {d}; else open {o}; fi\nrm -rf {}", std::process::id(), q(&stage))) { return fail(e); }
    Ok(false)
}

/// 启动时调用一次：上次更新是否成功（包括从 Electron 版升级上来的记录），读完即删除
pub fn take_result() -> Value {
    crate::quick::confirm();
    let p = read_json(&pending_file());
    if p.is_null() { return Value::Null; }
    let err = std::fs::read_to_string(error_file()).unwrap_or_default().trim_start_matches('\u{feff}').trim().to_string();
    let _ = std::fs::remove_file(pending_file());
    let _ = std::fs::remove_file(error_file());
    let to = str_of(&p, "to");
    if to.is_empty() || now_ms() - p["at"].as_f64().unwrap_or(0.0) > 24.0 * 3_600_000.0 { return Value::Null; }
    let now = version();
    if compare_ver(&now, to).is_ge() {
        clean_electron_files();
        return json!({ "ok": true, "from": p["from"], "version": now, "hot": p["hot"] == json!(true) });
    }
    json!({ "ok": false, "from": p["from"], "to": to, "current": now, "error": if !err.is_empty() { err } else if p["hot"] == json!(true) && crate::quick::failed(to) { "新版本没能启动，已恢复到原来的版本。再次更新时会改用安装包".into() } else { "新版本没有安装成功（安装程序可能被取消或关闭）".into() }, "pageUrl": format!("https://github.com/{REPO}/releases/tag/v{to}") })
}

/// 更新成功后，删除 Electron 版留在数据目录里的浏览器缓存和快速更新文件（设置文件保留）
fn clean_electron_files() {
    let d = user_data();
    for n in ["hot", "Cache", "Code Cache", "GPUCache", "DawnCache", "DawnGraphiteCache", "DawnWebGPUCache", "blob_storage", "Session Storage", "Shared Dictionary", "Network", "Crashpad"] { let _ = std::fs::remove_dir_all(d.join(n)); }
}

/// 只允许打开本项目在 GitHub 上的链接
pub fn url_allowed(url: &str) -> bool {
    let g = format!("https://github.com/{REPO}/");
    let u = url.to_lowercase();
    [g.clone(), source().wrap(&g)].iter().any(|p| u.starts_with(&p.to_lowercase()))
}
