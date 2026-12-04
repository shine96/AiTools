// Windows：运行 PowerShell 脚本的公共方法
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');

// 32 位版本运行在 64 位 Windows 上时，powershell.exe 会被重定向成 32 位版本，读到的注册表视图不对（64 位软件会丢失）。
// 通过 Sysnative 调用 64 位 PowerShell。
const POWERSHELL = (() => {
  const win = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  const sysnative = path.join(win, 'Sysnative', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  try { if (process.arch === 'ia32' && fs.existsSync(sysnative)) return sysnative; } catch {}
  return 'powershell.exe';
})();

// 用 -EncodedCommand 传脚本，避免引号/中文转义问题
function ps(script, timeout = 120000) {
  const full = '[Console]::OutputEncoding=[Text.Encoding]::UTF8;$ProgressPreference="SilentlyContinue";' + script;
  const encoded = Buffer.from(full, 'utf16le').toString('base64');
  return new Promise((resolve) => {
    execFile(POWERSHELL, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { maxBuffer: 128 * 1024 * 1024, timeout, windowsHide: true, encoding: 'utf8' },
      (err, stdout, stderr) => resolve({ code: err ? (err.code ?? 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || '') }));
  });
}
const psq = (s) => "'" + String(s).replace(/'/g, "''") + "'";
const parseJson = (s) => { try { const v = JSON.parse(s.trim() || '[]'); return Array.isArray(v) ? v : [v]; } catch { return []; } };


// 以管理员身份运行脚本（弹出 UAC）。脚本最后输出一个哈希表作为结果，通过临时文件传回。
// 返回：脚本的结果对象（自动加上 ok: true）、{ canceled: true } 或 { error }
async function psElevated(script, timeout = 600000) {
  const os = require('os');
  const crypto = require('crypto');
  const out = path.join(os.tmpdir(), 'aitools-ps-' + crypto.randomBytes(6).toString('hex') + '.json');
  const inner = `[Console]::OutputEncoding=[Text.Encoding]::UTF8;$ProgressPreference='SilentlyContinue'
$res = try { $o = & { ${script} }; $h = @($o | Where-Object { $_ -is [hashtable] })[-1]; if (-not $h) { $h = @{} }; $h['ok'] = $true; $h } catch { @{ error = $_.Exception.Message } }
$res | ConvertTo-Json -Depth 5 -Compress | Set-Content -LiteralPath ${psq(out)} -Encoding UTF8`;
  const enc = Buffer.from(inner, 'utf16le').toString('base64');
  const r = await ps(`
$argv = @('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-WindowStyle','Hidden','-EncodedCommand','${enc}')
try { $p = Start-Process -FilePath ${psq(POWERSHELL)} -ArgumentList $argv -Verb RunAs -WindowStyle Hidden -PassThru -Wait -ErrorAction Stop; 'done' } catch {
  $e = $_.Exception; $c = $false
  while ($e) { if ($e.NativeErrorCode -eq 1223 -or $e.HResult -eq -2147023673) { $c = $true }; $e = $e.InnerException }
  if ($c) { 'canceled' } else { 'error:' + $_.Exception.Message } }`, timeout);
  const line = r.stdout.trim().split(/\r?\n/).pop() || '';
  try {
    if (line === 'canceled') return { canceled: true };
    if (line.startsWith('error:')) return { error: line.slice(6) };
    const txt = fs.readFileSync(out, 'utf8').replace(/^﻿/, '');
    return JSON.parse(txt);
  } catch { return { error: (r.stderr || '').trim() || '管理员命令没有返回结果' }; } finally { try { fs.unlinkSync(out); } catch {} }
}

module.exports = { POWERSHELL, ps, psq, parseJson, psElevated };
