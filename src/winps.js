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

module.exports = { POWERSHELL, ps, psq, parseJson };
