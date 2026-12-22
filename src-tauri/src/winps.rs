//! Windows：运行 PowerShell 脚本的公共方法
use crate::util::{run, Output};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use regex::Regex;
use serde_json::{json, Value};
use std::path::Path;
use std::sync::LazyLock;

/// 32 位版本在 64 位 Windows 上会被重定向到 32 位 PowerShell（读不到 64 位软件的注册表），通过 Sysnative 调用 64 位版本
pub static POWERSHELL: LazyLock<String> = LazyLock::new(|| {
    let win = std::env::var("SystemRoot").or_else(|_| std::env::var("windir")).unwrap_or_else(|_| "C:\\Windows".into());
    let p = format!("{win}\\Sysnative\\WindowsPowerShell\\v1.0\\powershell.exe");
    if cfg!(target_arch = "x86") && Path::new(&p).exists() { p } else { "powershell.exe".into() }
});

/// PowerShell 的 -EncodedCommand 格式（UTF-16LE + Base64）
pub fn encode(script: &str) -> String { B64.encode(script.encode_utf16().flat_map(|u| u.to_le_bytes()).collect::<Vec<u8>>()) }

pub struct PsOut { pub code: i32, pub stdout: String, pub stderr: String }
impl PsOut {
    pub fn last_line(&self) -> &str { self.stdout.trim().lines().last().unwrap_or("").trim() }
    pub fn first_err(&self) -> &str { self.stderr.trim().lines().next().unwrap_or("").trim() }
    pub fn last_json(&self) -> Option<Value> { serde_json::from_str(self.last_line()).ok() }
}

pub fn ps(script: &str, timeout_ms: u64) -> PsOut {
    let enc = encode(&format!("[Console]::OutputEncoding=[Text.Encoding]::UTF8;$ProgressPreference=\"SilentlyContinue\";{script}"));
    let Output { code, stdout, stderr } = run(&POWERSHELL, &["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", &enc], timeout_ms);
    PsOut { code, stdout: decode(&stdout), stderr: err_text(&decode(&stderr)) }
}

/// 脚本有语法错误时，开头设置 UTF-8 输出的语句不会执行，错误信息是系统代码页（中文系统是 GBK）
pub fn decode(b: &[u8]) -> String {
    let b = b.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(b);
    match std::str::from_utf8(b) { Ok(x) => x.into(), Err(_) => legacy().decode(b).0.into_owned() }
}
#[cfg(windows)]
fn legacy() -> &'static encoding_rs::Encoding {
    extern "system" { fn GetACP() -> u32; }
    match unsafe { GetACP() } { 932 => encoding_rs::SHIFT_JIS, 950 => encoding_rs::BIG5, 949 => encoding_rs::EUC_KR, 1252 => encoding_rs::WINDOWS_1252, _ => encoding_rs::GBK }
}
#[cfg(not(windows))]
fn legacy() -> &'static encoding_rs::Encoding { encoding_rs::GBK }

/// PowerShell 把错误以 CLIXML 格式写到 stderr：取出其中的错误文字
pub fn err_text(t: &str) -> String {
    static ERR: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"(?s)<S S="Error">(.*?)</S>"#).unwrap());
    static HEX: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"_x([0-9A-Fa-f]{4})_").unwrap());
    static TAG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"<[^>]+>").unwrap());
    static NL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\n{2,}").unwrap());
    if !t.starts_with("#< CLIXML") { return t.into(); }
    let joined: String = ERR.captures_iter(t).map(|c| c[1].to_string()).collect();
    if joined.is_empty() { return TAG.replace_all(t.trim_start_matches("#< CLIXML").trim_start(), " ").trim().into(); }
    let x = HEX.replace_all(&joined, |c: &regex::Captures| char::from_u32(u32::from_str_radix(&c[1], 16).unwrap_or(32)).unwrap_or(' ').to_string());
    let x = x.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&amp;", "&").replace("\r\n", "\n").replace('\r', "\n");
    NL.replace_all(&x, "\n").trim().into()
}
pub fn psq(x: &str) -> String { format!("'{}'", x.replace('\'', "''")) }
/// 解析 ConvertTo-Json 的输出，统一成数组
pub fn parse_json(x: &str) -> Vec<Value> {
    match serde_json::from_str(x.trim()) { Ok(Value::Array(a)) => a, Ok(v) => vec![v], Err(_) => vec![] }
}

/// 以管理员身份运行脚本（弹出 UAC）。脚本最后输出一个哈希表作为结果，通过临时文件传回。
/// 返回：结果对象（带 ok: true）、{ canceled: true } 或 { error }
pub fn ps_elevated(script: &str, timeout_ms: u64) -> Value {
    let out = std::env::temp_dir().join(format!("aitools-ps-{}-{:x}.json", std::process::id(), crate::util::now_ms() as u64));
    let outs = crate::util::s(&out);
    let inner = format!("[Console]::OutputEncoding=[Text.Encoding]::UTF8;$ProgressPreference='SilentlyContinue'\n\
$res = try {{ $o = & {{ {script} }}; $h = @($o | Where-Object {{ $_ -is [hashtable] }})[-1]; if (-not $h) {{ $h = @{{}} }}; $h['ok'] = $true; $h }} catch {{ @{{ error = $_.Exception.Message }} }}\n\
$res | ConvertTo-Json -Depth 5 -Compress | Set-Content -LiteralPath {} -Encoding UTF8", psq(&outs));
    let r = ps(&format!("\n$argv = @('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-WindowStyle','Hidden','-EncodedCommand','{}')\n\
try {{ $p = Start-Process -FilePath {} -ArgumentList $argv -Verb RunAs -WindowStyle Hidden -PassThru -Wait -ErrorAction Stop; 'done' }} catch {{\n\
  $e = $_.Exception; $c = $false\n\
  while ($e) {{ if ($e.NativeErrorCode -eq 1223 -or $e.HResult -eq -2147023673) {{ $c = $true }}; $e = $e.InnerException }}\n\
  if ($c) {{ 'canceled' }} else {{ 'error:' + $_.Exception.Message }} }}", encode(&inner), psq(&POWERSHELL)), timeout_ms);
    let res = match r.last_line() {
        "canceled" => json!({ "canceled": true }),
        l if l.starts_with("error:") => json!({ "error": &l[6..] }),
        _ => std::fs::read(&out).ok().and_then(|b| serde_json::from_str(&decode(&b)).ok())
            .unwrap_or_else(|| json!({ "error": if r.stderr.trim().is_empty() { "管理员命令没有返回结果" } else { r.stderr.trim() } })),
    };
    let _ = std::fs::remove_file(&out);
    res
}
