//! 快速更新：只下载程序本体（gzip 压缩），不运行安装包
//!
//!   Windows 安装版（装在当前用户可写的文件夹）：退出后直接替换 AiTools.exe；新版本没能打开界面时自动换回旧文件
//!   Linux（deb / rpm / pacman / AppImage）：新程序放在 <数据目录>/quick/<版本号>/，已安装的程序启动时改为运行它，不需要管理员权限；
//!     连续两次没能打开界面就恢复到上一个可用的版本
//!   macOS 和 Windows 免安装版的完整包本身就只有几 MB 且能自动替换，不使用快速更新
//!
//! 每个 Release 附带 AiTools-<版本>-quick.json（各系统程序包的大小和 SHA-256，带 Ed25519 签名）和对应的 .gz。
//! package.json 的 quickShell 是「外壳编号」：系统依赖、安装包内容有变化时加 1，旧编号的用户会改用完整安装包更新。
use crate::api::user_data;
use crate::updater::{compare_ver, read_json, version, write_json};
use crate::util::*;
use base64::Engine;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

const SHELL: &str = env!("AITOOLS_QUICK_SHELL");
/// 签名公钥（私钥只保存在 GitHub 仓库的 Secrets 中，与 v1.13 的快速更新相同）
const PUBLIC_KEY: &str = "gsYf5gx/ZbBtIkY50kAmE+laqCi04ZKKsVKugw0Qs3A=";
#[cfg(unix)]
const MAX_TRIES: u64 = 2;

fn dir() -> PathBuf { user_data().join("quick") }
fn state_file() -> PathBuf { dir().join("state.json") }
fn state() -> Value { let v = read_json(&state_file()); if v.is_object() { v } else { json!({}) } }
const BIN: &str = if cfg!(windows) { "AiTools.exe" } else { "aitools" };

#[derive(PartialEq)]
enum Mode { Swap, Overlay }
fn mode() -> Option<Mode> {
    if cfg!(target_os = "linux") || (cfg!(debug_assertions) && cfg!(target_os = "macos")) { return Some(Mode::Overlay); }
    if !cfg!(windows) || crate::updater::portable().is_some() { return None; }
    // 装在 Program Files 时替换文件需要管理员权限，改用安装包
    let d = std::env::current_exe().ok()?.parent()?.join(format!(".write-test-{}", std::process::id()));
    std::fs::write(&d, b"").ok()?;
    let _ = std::fs::remove_file(&d);
    Some(Mode::Swap)
}
pub fn supported() -> bool { mode().is_some() }
fn target() -> String { format!("{}-{}", if cfg!(windows) { "win" } else if cfg!(target_os = "macos") { "mac" } else { "linux" }, crate::updater::arch()) }

// ---------------- 签名和校验 ----------------
fn public_key() -> Vec<u8> {
    let b = |x: &str| base64::engine::general_purpose::STANDARD.decode(x).unwrap_or_default();
    #[cfg(debug_assertions)]
    if let Ok(k) = std::env::var("AITOOLS_FAKE_KEY") { return b(&k); }
    b(PUBLIC_KEY)
}
/// 与 scripts/quick.js 的 signedText 相同
fn signed_text(m: &Value) -> String {
    let mut l = vec!["aitools-quick".to_string(), m["format"].to_string(), str_of(m, "version").into(), m["shell"].to_string()];
    for f in m["files"].as_array().into_iter().flatten() { l.push(format!("{} {} {} {} {} {}", str_of(f, "target"), str_of(f, "file"), f["size"], str_of(f, "sha256"), f["binSize"], str_of(f, "binSha256"))); }
    l.join("\n")
}
fn verify(m: &Value) -> bool {
    let sig = base64::engine::general_purpose::STANDARD.decode(str_of(m, "sig")).unwrap_or_default();
    m["format"] == json!(1) && ring::signature::UnparsedPublicKey::new(&ring::signature::ED25519, public_key()).verify(signed_text(m).as_bytes(), &sig).is_ok()
}
fn valid_version(v: &str) -> bool { !v.is_empty() && v.split('.').count() >= 2 && v.split('.').all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit())) }
fn entry(m: &Value) -> Option<Value> { let t = target(); m["files"].as_array()?.iter().find(|f| str_of(f, "target") == t).cloned() }
fn hex(b: &[u8]) -> String { b.iter().map(|x| format!("{x:02x}")).collect() }

/// 检查说明文件，返回当前系统对应的程序包；不能快速更新时返回原因
pub fn usable(text: &str, ver: &str) -> Result<(Value, Value), String> {
    let m: Value = serde_json::from_str(text).map_err(|_| "快速更新的说明文件无法识别")?;
    if !verify(&m) { return Err("快速更新的签名无效".into()); }
    if str_of(&m, "version") != ver || !valid_version(ver) { return Err("快速更新的版本号不一致".into()); }
    if m["shell"].to_string() != SHELL { return Err("这个版本需要用安装包更新".into()); }
    if str_of(&state(), "failed") == ver { return Err("这个版本快速更新后没能启动，改用安装包".into()); }
    let e = entry(&m).ok_or("没有适合当前系统的快速更新包")?;
    Ok((m, e))
}

// ---------------- 安装 ----------------
fn unpack(gz: &Path, dst: &Path, e: &Value, on: &dyn Fn(f64)) -> Result<(), String> {
    let er = |e: std::io::Error| e.to_string();
    let total = e["binSize"].as_u64().unwrap_or(0);
    // 最多读到声明的大小再多 1 字节，防止异常的压缩包撑满磁盘
    let mut r = flate2::read::GzDecoder::new(std::fs::File::open(gz).map_err(er)?).take(total + 1);
    let mut w = std::fs::File::create(dst).map_err(er)?;
    let (mut b, mut n, mut h) = (vec![0u8; 1 << 20], 0u64, Sha256::new());
    loop {
        let k = r.read(&mut b).map_err(er)?;
        if k == 0 { break; }
        h.update(&b[..k]);
        w.write_all(&b[..k]).map_err(er)?;
        n += k as u64;
        on(n as f64 / total.max(1) as f64 * 100.0);
    }
    w.sync_all().map_err(er)?;
    if n != total || hex(&h.finalize()) != str_of(e, "binSha256") { return Err("解压后的程序校验失败".into()); }
    #[cfg(unix)]
    { use std::os::unix::fs::PermissionsExt; std::fs::set_permissions(dst, std::fs::Permissions::from_mode(0o755)).map_err(er)?; }
    Ok(())
}

pub fn install(gz: &Path, m: &Value, e: &Value, step: &dyn Fn(&str, f64)) -> Result<(), String> {
    let ver = str_of(m, "version");
    let unpacking = |p: f64| step("正在准备新版本…", p);
    match mode().ok_or("当前安装方式不支持快速更新")? {
        Mode::Overlay => {
            let d = dir().join(ver);
            std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
            let tmp = d.join(format!("{BIN}.part"));
            let r = unpack(gz, &tmp, e, &unpacking).and_then(|_| std::fs::rename(&tmp, d.join(BIN)).map_err(|e| e.to_string()));
            if let Err(e) = r { let _ = std::fs::remove_dir_all(&d); return Err(e); }
            let old = state();
            let mut s = json!({ "version": ver, "manifest": m, "ok": false, "tries": 0 });
            // 正在运行的也是快速更新的版本：新版本启动失败时恢复到它
            if running_overlay().is_some_and(|v| v == str_of(&old, "version")) { s["prev"] = json!({ "version": old["version"], "manifest": old["manifest"] }); }
            write_json(&state_file(), &s)?;
            #[cfg(unix)]
            relaunch()?;
        }
        Mode::Swap => {
            #[cfg(windows)]
            swap(gz, ver, e, &unpacking)?;
        }
    }
    step("新版本已准备好", 100.0);
    Ok(())
}

/// 已安装的程序（不是快速更新的那一份）
pub fn shell_exe() -> Option<PathBuf> {
    if running_overlay().is_some() { std::env::var_os("AITOOLS_SHELL_EXE").map(PathBuf::from) } else { std::env::current_exe().ok() }
}
/// 正在运行快速更新的程序时，返回它的版本号
fn running_overlay() -> Option<String> {
    if cfg!(windows) { return None; }
    let exe = std::env::current_exe().ok()?;
    let d = std::fs::canonicalize(dir()).ok()?;
    let rel = std::fs::canonicalize(&exe).unwrap_or(exe).strip_prefix(&d).ok()?.to_path_buf();
    rel.components().next().map(|c| c.as_os_str().to_string_lossy().into_owned())
}
/// 等本进程退出后重新打开；没能打开界面就再启动，直到成功或恢复到旧版本
#[cfg(unix)]
fn relaunch() -> Result<(), String> {
    let exe = std::env::var_os("APPIMAGE").filter(|v| !v.is_empty()).map(PathBuf::from).or_else(shell_exe).ok_or("无法定位应用位置")?;
    let q = |p: &Path| crate::updater::shq(&s(p));
    crate::updater::detached(&format!("while kill -0 {} 2>/dev/null; do sleep 0.2; done\nfor i in 1 2 3; do\n  {} >/dev/null 2>&1 &\n  p=$!\n  while kill -0 $p 2>/dev/null; do\n    grep -qE '\"ok\":true|\"failed\":' {st} && exit 0\n    sleep 0.3\n  done\n  grep -q '\"ok\":true' {st} && exit 0\ndone", std::process::id(), q(&exe), st = q(&state_file())))
}

#[cfg(windows)]
fn swap(gz: &Path, ver: &str, e: &Value, on: &dyn Fn(f64)) -> Result<(), String> {
    use crate::winps::encode;
    use std::os::windows::process::CommandExt;
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let (new, old) = (PathBuf::from(format!("{}.new", s(&exe))), PathBuf::from(format!("{}.old", s(&exe))));
    if let Err(e) = unpack(gz, &new, e, on) { let _ = std::fs::remove_file(&new); return Err(e); }
    write_json(&state_file(), &json!({ "version": ver, "ok": false }))?;
    let script = swap_script(std::process::id(), &exe, &new, &old, &state_file(), &crate::updater::error_file(), ver);
    std::process::Command::new("powershell.exe").args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-EncodedCommand", &encode(&script)])
        .creation_flags(0x0800_0000 | 0x200).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).spawn().map(|_| ()).map_err(|e| e.to_string())
}
/// 替换脚本：等旧程序退出 → 换文件 → 启动 → 打不开界面就换回来
/// 函数名不能和 PowerShell 的别名相同（如 mv、cp）：别名优先于函数
pub fn swap_script(pid: u32, exe: &Path, new: &Path, old: &Path, state: &Path, err: &Path, ver: &str) -> String {
    use crate::winps::psq;
    let (x, n, o, st, er) = (psq(&s(exe)), psq(&s(new)), psq(&s(old)), psq(&s(state)), psq(&s(err)));
    [
        format!("Wait-Process -Id {pid} -ErrorAction SilentlyContinue"),
        "function Move-WithRetry($a, $b) { for ($i = 0; $i -lt 40; $i++) { try { Move-Item -LiteralPath $a -Destination $b -Force -ErrorAction Stop; return $true } catch { Start-Sleep -Milliseconds 250 } }; return $false }".into(),
        format!("function Test-Good {{ try {{ (Get-Content -LiteralPath {st} -Raw -ErrorAction Stop) -match '\"ok\":true' }} catch {{ $false }} }}"),
        format!("if (-not (Move-WithRetry {x} {o})) {{ Remove-Item -LiteralPath {n} -Force -ErrorAction SilentlyContinue; Set-Content -LiteralPath {er} -Value '旧版本的文件被占用，无法替换' -Encoding UTF8; Start-Process -FilePath {x}; exit }}"),
        format!("if (-not (Move-WithRetry {n} {x})) {{ [void](Move-WithRetry {o} {x}); Set-Content -LiteralPath {er} -Value '无法写入新版本的文件，已保留旧版本' -Encoding UTF8; Start-Process -FilePath {x}; exit }}"),
        format!("$p = $null; try {{ $p = Start-Process -FilePath {x} -PassThru -ErrorAction Stop }} catch {{ }}"),
        // 等界面打开；进程提前退出说明新版本不能用，换回旧文件
        "for ($i = 0; $i -lt 180 -and -not (Test-Good); $i++) { if (-not $p -or $p.HasExited) { break }; Start-Sleep -Milliseconds 500 }".into(),
        format!("if (-not (Test-Good) -and (-not $p -or $p.HasExited)) {{ [void](Move-WithRetry {o} {x}); Set-Content -LiteralPath {st} -Value '{{\"failed\":\"{ver}\"}}' -Encoding ASCII; Set-Content -LiteralPath {er} -Value '新版本没能启动，已恢复到原来的版本' -Encoding UTF8; Start-Process -FilePath {x}; exit }}"),
        format!("if (Test-Good) {{ Remove-Item -LiteralPath {o} -Force -ErrorAction SilentlyContinue"),
        // 「已安装的应用」里显示的版本号
        format!("Get-ChildItem 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall' -ErrorAction SilentlyContinue | ForEach-Object {{ $v = Get-ItemProperty -LiteralPath $_.PSPath; if ($v.DisplayIcon -and $v.DisplayIcon.Trim('\"').StartsWith({x}, 'OrdinalIgnoreCase')) {{ $d = $v.DisplayVersion; Set-ItemProperty -LiteralPath $_.PSPath -Name DisplayVersion -Value '{ver}'; if ($d -and $v.DisplayName) {{ Set-ItemProperty -LiteralPath $_.PSPath -Name DisplayName -Value $v.DisplayName.Replace($d, '{ver}') }} }} }} }}"),
    ].join("\n")
}

// ---------------- 启动 ----------------
/// 程序一启动就调用：有可用的快速更新时，改为运行它（成功时不返回）
#[cfg(unix)]
pub fn boot() {
    use std::os::unix::process::CommandExt;
    if mode() != Some(Mode::Overlay) { return; }
    if running_overlay().is_some() {
        // 还原启动前的库路径，避免影响之后运行的系统命令
        if let Some(v) = std::env::var_os("AITOOLS_OLD_LD") {
            if v.is_empty() { std::env::remove_var("LD_LIBRARY_PATH") } else { std::env::set_var("LD_LIBRARY_PATH", v) }
            std::env::remove_var("AITOOLS_OLD_LD");
        }
        return;
    }
    for _ in 0..2 {
        let mut st = state();
        let ver = str_of(&st, "version").to_string();
        if !valid_version(&ver) || compare_ver(&ver, &version()).is_le() { return; }
        let bin = dir().join(&ver).join(BIN);
        let good = verify(&st["manifest"]) && str_of(&st["manifest"], "version") == ver && st["manifest"]["shell"].to_string() == SHELL
            && entry(&st["manifest"]).is_some_and(|e| std::fs::read(&bin).is_ok_and(|b| hex(&Sha256::digest(&b)) == str_of(&e, "binSha256")));
        let tries = st["tries"].as_u64().unwrap_or(0);
        if !good || (st["ok"] != json!(true) && tries >= MAX_TRIES) { give_up(&st, &ver); continue; }
        // 记不下尝试次数就不冒险运行没有验证过的版本
        if st["ok"] != json!(true) { st["tries"] = json!(tries + 1); if write_json(&state_file(), &st).is_err() { return; } }
        let mut c = std::process::Command::new(&bin);
        c.args(std::env::args_os().skip(1));
        if let Ok(e) = std::env::current_exe() { c.env("AITOOLS_SHELL_EXE", e); }
        if let Some(a) = std::env::var_os("APPDIR").filter(|v| !v.is_empty() && std::env::var_os("APPIMAGE").is_some()).map(PathBuf::from) {
            // AppImage 自带的库在挂载目录里，原来的程序靠相对路径查找
            let old = std::env::var_os("LD_LIBRARY_PATH").unwrap_or_default();
            let mut l: Vec<PathBuf> = ["usr/lib", "usr/lib/x86_64-linux-gnu", "usr/lib/aarch64-linux-gnu", "usr/lib64"].iter().map(|x| a.join(x)).filter(|p| p.is_dir()).collect();
            l.extend(std::env::split_paths(&old).filter(|p| !p.as_os_str().is_empty()));
            if let Ok(v) = std::env::join_paths(l) { c.env("LD_LIBRARY_PATH", v).env("AITOOLS_OLD_LD", old); }
        }
        let _ = c.exec(); // 成功时不会执行到下一行
        give_up(&st, &ver);
    }
}
/// 放弃这个版本：恢复到上一个可用的快速更新版本，没有就用安装的版本
#[cfg(unix)]
fn give_up(st: &Value, ver: &str) {
    let mut n = json!({ "failed": ver });
    if st["prev"].is_object() { n["version"] = st["prev"]["version"].clone(); n["manifest"] = st["prev"]["manifest"].clone(); n["ok"] = json!(true); }
    let _ = write_json(&state_file(), &n);
}

/// 界面打开后调用：把正在运行的版本记为可用，删除用不到的文件
pub fn confirm() {
    let mut st = state();
    let ver = str_of(&st, "version").to_string();
    let run = running_overlay();
    let current = if cfg!(windows) { ver == version() } else { run.as_deref() == Some(&ver) };
    if !ver.is_empty() && current && st["ok"] != json!(true) {
        st["ok"] = json!(true);
        if let Some(o) = st.as_object_mut() { o.remove("prev"); o.remove("tries"); }
        let _ = write_json(&state_file(), &st);
    }
    if cfg!(windows) { return; } // 旧文件由替换脚本删除
    let pending = compare_ver(&ver, &version()).is_gt();
    for p in children(&dir()) {
        let n = p.file_name().map(|x| x.to_string_lossy().into_owned()).unwrap_or_default();
        let prev = pending && str_of(&st["prev"], "version") == n;
        if n != "state.json" && Some(&n) != run.as_ref() && !(pending && n == ver) && !prev { let _ = std::fs::remove_dir_all(&p); }
    }
}
/// 上次快速更新失败的版本
pub fn failed(ver: &str) -> bool { str_of(&state(), "failed") == ver }
