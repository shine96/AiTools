// Windows：扫描已安装软件（注册表 Win32 程序 + 应用商店/系统 UWP 应用）、查找残留、卸载
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const { children, exists, sizeOf } = require('./fsutil');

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

const REG_SCRIPT = `
$keys = @(
 @{p='HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'; s='HKLM'},
 @{p='HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'; s='HKLM32'},
 @{p='HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'; s='HKCU'}
)
$out = foreach ($k in $keys) {
  Get-ItemProperty $k.p -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName } | ForEach-Object {
    [pscustomobject]@{
      hive=$k.s; key=$_.PSChildName; name=$_.DisplayName; version=$_.DisplayVersion; publisher=$_.Publisher;
      location=$_.InstallLocation; uninstall=$_.UninstallString; quiet=$_.QuietUninstallString;
      size=$_.EstimatedSize; sys=$_.SystemComponent; msi=$_.WindowsInstaller; parent=$_.ParentKeyName;
      release=$_.ReleaseType; icon=$_.DisplayIcon; date=$_.InstallDate
    }
  }
}
@($out) | ConvertTo-Json -Depth 2 -Compress`;

const APPX_SCRIPT = `
$names = @{}
try { Get-StartApps | ForEach-Object { $f = ($_.AppID -split '!')[0]; if (-not $names.ContainsKey($f)) { $names[$f] = $_.Name } } } catch {}
$out = Get-AppxPackage -ErrorAction SilentlyContinue | Where-Object { -not $_.IsFramework -and -not $_.IsResourcePackage } | ForEach-Object {
  [pscustomobject]@{
    name=$_.Name; display=$names[$_.PackageFamilyName]; full=$_.PackageFullName; version=$_.Version.ToString();
    publisher=$_.Publisher; location=$_.InstallLocation; sig=$_.SignatureKind.ToString(); nonRemovable=[bool]$_.NonRemovable
  }
}
@($out) | ConvertTo-Json -Depth 2 -Compress`;

const RUNTIME_RE = /Redistributable|Runtime|\.NET|Windows SDK|WebView2|Visual C\+\+|DirectX|Windows Driver/i;

async function scanApps() {
  const [reg, appx] = await Promise.all([ps(REG_SCRIPT), ps(APPX_SCRIPT)]);
  const apps = [];
  const seen = new Set();
  for (const r of parseJson(reg.stdout)) {
    if (r.parent || /Update|Hotfix|Security Update/i.test(r.release || '')) continue; // 跳过补丁
    const dedupe = (r.name + '|' + (r.version || '')).toLowerCase();
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    const system = r.sys === 1 || !r.uninstall;
    apps.push({
      id: `${r.hive}:${r.key}`,
      kind: 'win32',
      name: r.name,
      version: r.version || '',
      publisher: r.publisher || '',
      location: r.location || '',
      hive: r.hive,
      key: r.key,
      uninstallString: r.uninstall || '',
      quietString: r.quiet || '',
      msi: r.msi === 1 || /msiexec/i.test(r.uninstall || ''),
      icon: (r.icon || '').replace(/^"|"?,-?\d+$|"$/g, ''),
      size: r.size ? Number(r.size) * 1024 : null,
      system,
      source: system ? '系统组件' : RUNTIME_RE.test(r.name) ? '运行库' : (r.hive === 'HKCU' ? '当前用户' : '桌面程序'),
      uninstallable: !system,
    });
  }
  for (const a of parseJson(appx.stdout)) {
    const system = a.sig === 'System' || a.nonRemovable;
    apps.push({
      id: 'appx:' + a.full,
      kind: 'appx',
      name: a.display || a.name,
      version: a.version || '',
      publisher: (a.publisher || '').replace(/^CN=([^,]+).*$/, '$1'),
      location: a.location || '',
      packageFullName: a.full,
      size: null,
      system,
      source: system ? '系统应用' : (a.sig === 'Store' ? '应用商店' : 'UWP 应用'),
      uninstallable: !system,
    });
  }
  return apps.sort((a, b) => a.name.localeCompare(b.name, 'zh'));
}

async function appSizes(ids, apps) {
  const out = {};
  for (const id of ids) {
    const a = apps.find((x) => x.id === id);
    out[id] = a && a.location && (await exists(a.location)) ? await sizeOf(a.location) : 0;
  }
  return out;
}

async function findLeftovers(app) {
  const env = process.env;
  const roots = [env.APPDATA, env.LOCALAPPDATA, env.ProgramData, env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs')].filter(Boolean);
  const cleanName = app.name.replace(/\s*[\(\[]?v?\d+(\.\d+)+.*$/i, '').replace(/\s+(x64|x86|64-bit|32-bit)$/i, '').trim().toLowerCase();
  const names = new Set([cleanName, app.location && path.basename(app.location).toLowerCase()].filter((x) => x && x.length >= 3));
  const found = [];
  if (app.kind === 'appx') {
    // UWP 数据目录：%LOCALAPPDATA%\Packages\<PackageFamilyName>
    const fam = (app.packageFullName || '').split('_');
    const prefix = fam[0] ? fam[0].toLowerCase() + '_' : null;
    for (const p of await children(path.join(env.LOCALAPPDATA || '', 'Packages'))) {
      if (prefix && path.basename(p).toLowerCase().startsWith(prefix)) found.push(p);
    }
  } else {
    const pub = (app.publisher || '').toLowerCase();
    for (const r of roots) {
      for (const p of await children(r)) {
        const n = path.basename(p).toLowerCase();
        if (names.has(n)) found.push(p);
        else if (pub && n === pub.replace(/[,.]?\s*(inc|ltd|llc|corporation|corp|co)\.?$/i, '').trim()) {
          // 发行商目录下的同名子目录
          for (const c of await children(p)) if (names.has(path.basename(c).toLowerCase())) found.push(c);
        }
      }
    }
    if (app.location && (await exists(app.location))) found.push(app.location);
  }
  const uniq = [...new Set(found)].filter((p) => !/\\(Microsoft|Windows|Packages|Programs)$/i.test(p));
  const res = await Promise.all(uniq.map(async (p) => ({ path: p, size: await sizeOf(p) })));
  return res.sort((a, b) => b.size - a.size);
}

// 将卸载命令拆分为 exe 与参数
function splitCommand(cmd) {
  cmd = cmd.trim();
  if (cmd.startsWith('"')) {
    const end = cmd.indexOf('"', 1);
    return { exe: cmd.slice(1, end), args: cmd.slice(end + 1).trim() };
  }
  const m = cmd.match(/^(.*?\.exe)\s*(.*)$/i);
  if (m) return { exe: m[1], args: m[2] };
  const sp = cmd.indexOf(' ');
  return sp < 0 ? { exe: cmd, args: '' } : { exe: cmd.slice(0, sp), args: cmd.slice(sp + 1) };
}

// 构造卸载命令；silent=true 时尽量使用静默参数实现“一键卸载”
function buildCommand(app, silent) {
  if (app.msi) {
    const guid = (app.key.match(/\{[0-9A-F-]{36}\}/i) || (app.uninstallString.match(/\{[0-9A-F-]{36}\}/i)) || [])[0];
    if (guid) return { exe: 'msiexec.exe', args: `/x ${guid} ${silent ? '/qb /norestart' : ''}`.trim() };
  }
  if (silent && app.quietString) return splitCommand(app.quietString);
  const c = splitCommand(app.uninstallString);
  if (silent) {
    const exe = path.win32.basename(c.exe).toLowerCase();
    if (/^unins\d+\.exe$/.test(exe) && !/VERYSILENT/i.test(c.args)) c.args += ' /VERYSILENT /SUPPRESSMSGBOXES /NORESTART'; // Inno Setup
    else if (/^(uninst|uninstall)[^\\]*\.exe$/.test(exe) && !/(^|\s)\/S(\s|$)/.test(c.args)) c.args += ' /S'; // NSIS
  }
  c.args = c.args.trim();
  return c;
}

const REG_ROOT = {
  HKLM: 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\',
  HKLM32: 'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\',
  HKCU: 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\',
};

// 运行卸载程序并核实结果。不能只看退出码：
//  - 很多卸载程序点了「取消」也返回 0；
//  - NSIS（Au_.exe / Un_A.exe）和 Inno Setup（_iu*.tmp）会把自己复制到临时目录运行，原进程立刻退出。
// 因此：等卸载程序及其临时副本全部结束，再检查注册表里的卸载记录是否已被删除。
// 输出 JSON：status = removed | reboot | canceled | failed
function uninstallScript(app, exe, args) {
  const key = REG_ROOT[app.hive] + app.key;
  const verb = app.hive === 'HKCU' ? '' : '-Verb RunAs'; // HKLM 软件需要管理员权限，会弹出 UAC
  const argPart = args ? `-ArgumentList ${psq(args)}` : '';
  return `
$key = ${psq(key)}
$loc = ${psq(app.location || '')}
$hadLoc = $loc -and (Test-Path -LiteralPath $loc)
function Done($status, $code) { @{ status = $status; code = $code } | ConvertTo-Json -Compress; exit 0 }
try {
  $p = Start-Process -FilePath ${psq(exe)} ${argPart} ${verb} -PassThru -ErrorAction Stop
} catch {
  $e = $_.Exception; $userCanceled = $false
  while ($e) { if ($e.NativeErrorCode -eq 1223 -or $e.HResult -eq -2147023673) { $userCanceled = $true }; $e = $e.InnerException }
  if ($userCanceled) { Done 'canceled' 1223 }   # UAC 里点了「否」
  [Console]::Error.WriteLine($_.Exception.Message); Done 'failed' -1
}
$p.WaitForExit()
$code = 0; try { $code = $p.ExitCode } catch {}
$pattern = '^(Au_|Un_A|Un_B|Un)\\.exe$|^_iu.*\\.tmp$|^_unins.*\\.tmp$'
$deadline = (Get-Date).AddMinutes(60)
Start-Sleep -Seconds 2
$idle = 0
# 连续 3 秒没有卸载程序的临时副本在运行，才认为卸载流程已结束
while ((Get-Date) -lt $deadline) {
  if (-not (Test-Path -LiteralPath $key)) { break }
  $busy = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.Name -match $pattern })
  if ($busy.Count -eq 0) { $idle++; if ($idle -ge 3) { break } } else { $idle = 0 }
  Start-Sleep -Seconds 1
}
Start-Sleep -Milliseconds 500
$removed = -not (Test-Path -LiteralPath $key)
if (-not $removed -and $hadLoc -and -not (Test-Path -LiteralPath $loc)) { $removed = $true }
if ($removed) { Done 'removed' $code }
if ($code -eq 3010 -or $code -eq 1641) { Done 'reboot' $code }      # 需要重启才能完成
if ($code -eq 0 -or $code -eq 1602 -or $code -eq 1223) { Done 'canceled' $code }  # 卸载记录还在 → 用户取消了
Done 'failed' $code
`;
}

// 返回 { ok, canceled, log, failed }；只有确认卸载成功后才清理残留
async function uninstall(app, { leftovers = [], trash, silent = true }) {
  if (app.system) throw new Error('系统组件不可卸载');
  const log = [];
  if (app.kind === 'appx') {
    const r = await ps(`Remove-AppxPackage -Package ${psq(app.packageFullName)} -ErrorAction Stop`, 300000);
    if (r.code) throw new Error('卸载失败：' + r.stderr.trim().split('\n')[0]);
    log.push('已移除应用包 ' + app.packageFullName);
  } else {
    const { exe, args } = buildCommand(app, silent);
    if (!exe) throw new Error('缺少卸载命令');
    log.push(`运行：${exe} ${args}`);
    const r = await ps(uninstallScript(app, exe, args), 65 * 60000);
    let res = {};
    try { res = JSON.parse(r.stdout.trim().split('\n').pop()); } catch {}
    if (res.status === 'canceled') {
      log.push(res.code === 1223 ? '已在权限确认窗口中取消' : '卸载已取消，软件仍然保留');
      return { ok: false, canceled: true, log, failed: [] };
    }
    if (res.status === 'failed' || !res.status) {
      const msg = r.stderr.trim().split('\n')[0];
      throw new Error(`卸载未完成${res.code != null && res.code !== -1 ? `（退出码 ${res.code}）` : ''}${msg ? '：' + msg : ''}`);
    }
    log.push(res.status === 'reboot' ? '卸载程序已完成，需要重启电脑才能彻底移除' : '卸载完成，已确认软件已移除');
  }
  const failed = [];
  for (const p of leftovers) {
    if (!(await exists(p))) continue;
    try { await trash(p); log.push('残留已清理：' + p); } catch (e) { failed.push({ path: p, error: e.message }); }
  }
  return { ok: true, log, failed };
}

module.exports = { scanApps, appSizes, findLeftovers, uninstall, _test: { splitCommand, buildCommand, uninstallScript } };
