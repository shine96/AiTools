//! 通用工具：运行命令、目录大小统计、子项枚举
use rayon::prelude::*;
use serde_json::Value;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

pub type Progress<'a> = &'a (dyn Fn(Value) + Send + Sync);

#[derive(Debug, Default, Clone)]
pub struct Output { pub code: i32, pub stdout: Vec<u8>, pub stderr: Vec<u8> }
impl Output {
    pub fn out(&self) -> String { String::from_utf8_lossy(&self.stdout).into_owned() }
    pub fn err(&self) -> String { String::from_utf8_lossy(&self.stderr).into_owned() }
}

/// 运行命令并收集输出；超时后结束进程。命令不存在等错误返回 code = 1
pub fn run(cmd: &str, args: &[&str], timeout_ms: u64) -> Output { run_env(cmd, args, timeout_ms, &[]) }

pub fn run_env(cmd: &str, args: &[&str], timeout_ms: u64, env: &[(&str, &str)]) -> Output {
    let mut c = Command::new(cmd);
    c.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    for (k, v) in env { c.env(k, v); }
    #[cfg(windows)]
    { use std::os::windows::process::CommandExt; c.creation_flags(0x0800_0000); } // CREATE_NO_WINDOW
    let mut child = match c.spawn() {
        Ok(c) => c,
        Err(e) => return Output { code: 1, stdout: vec![], stderr: e.to_string().into_bytes() },
    };
    let (mut so, mut se) = (child.stdout.take().unwrap(), child.stderr.take().unwrap());
    let to = std::thread::spawn(move || { let mut b = vec![]; let _ = so.read_to_end(&mut b); b });
    let te = std::thread::spawn(move || { let mut b = vec![]; let _ = se.read_to_end(&mut b); b });
    let start = Instant::now();
    let mut wait = 1;
    let code = loop {
        match child.try_wait() {
            Ok(Some(s)) => break s.code().unwrap_or(1),
            Ok(None) if start.elapsed() > Duration::from_millis(timeout_ms) => { let _ = child.kill(); let _ = child.wait(); break 1; }
            Ok(None) => { std::thread::sleep(Duration::from_millis(wait)); wait = (wait * 2).min(20); }
            Err(_) => break 1,
        }
    };
    Output { code, stdout: to.join().unwrap_or_default(), stderr: te.join().unwrap_or_default() }
}

pub fn home() -> PathBuf { dirs::home_dir().unwrap_or_else(|| PathBuf::from("/")) }
pub fn s(p: &Path) -> String { p.to_string_lossy().into_owned() }
pub fn base(p: &str) -> String { Path::new(p).file_name().map(|x| x.to_string_lossy().into_owned()).unwrap_or_default() }
pub fn exists(p: &Path) -> bool { p.symlink_metadata().is_ok() }

/// 递归计算实际占用的磁盘空间（不跟随符号链接）
pub fn size_of(p: &Path) -> u64 {
    let Ok(md) = p.symlink_metadata() else { return 0 };
    if md.file_type().is_symlink() { return 0; }
    if !md.is_dir() { return file_size(p, &md); }
    let Ok(rd) = std::fs::read_dir(p) else { return 0 };
    let kids: Vec<PathBuf> = rd.flatten().map(|e| e.path()).collect();
    kids.par_iter().map(|k| size_of(k)).sum()
}
#[cfg(unix)]
fn file_size(_p: &Path, md: &std::fs::Metadata) -> u64 { use std::os::unix::fs::MetadataExt; md.blocks() * 512 }
/// 稀疏、压缩和只在云端的文件（OneDrive 等）实际占用的空间比文件大小小得多，要另外查询
#[cfg(windows)]
fn file_size(p: &Path, md: &std::fs::Metadata) -> u64 {
    use std::os::windows::{ffi::OsStrExt, fs::MetadataExt};
    const SPECIAL: u32 = 0x200 | 0x800 | 0x1000 | 0x40_0000; // SPARSE_FILE | COMPRESSED | OFFLINE | RECALL_ON_DATA_ACCESS
    if md.file_attributes() & SPECIAL == 0 { return md.len(); }
    let w: Vec<u16> = p.as_os_str().encode_wide().chain([0]).collect();
    let mut high = 0u32;
    let low = unsafe { windows_sys::Win32::Storage::FileSystem::GetCompressedFileSizeW(w.as_ptr(), &mut high) };
    let n = (high as u64) << 32 | low as u64;
    if low == u32::MAX { md.len() } else { n.min(md.len()) }
}

/// 修改时间（毫秒）
pub fn mtime_of(p: &Path) -> f64 {
    p.symlink_metadata().and_then(|m| m.modified()).ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs_f64() * 1000.0).unwrap_or(0.0)
}
pub fn now_ms() -> f64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs_f64() * 1000.0).unwrap_or(0.0)
}

pub fn children(dir: &Path) -> Vec<PathBuf> {
    std::fs::read_dir(dir).map(|rd| rd.flatten().map(|e| e.path()).collect()).unwrap_or_default()
}
pub fn children_deep(dir: &Path, depth: usize) -> Vec<PathBuf> {
    let mut level = vec![dir.to_path_buf()];
    for _ in 0..depth { level = level.iter().flat_map(|d| children(d)).collect(); }
    level
}

/// 移到废纸篓 / 回收站
pub fn trash_path(p: &str) -> Result<(), String> { trash::delete(p).map_err(|e| e.to_string()) }

pub fn str_of<'a>(v: &'a Value, k: &str) -> &'a str { v.get(k).and_then(|x| x.as_str()).unwrap_or("") }
pub fn strings(v: &Value) -> Vec<String> {
    v.as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default()
}
