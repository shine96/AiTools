// Windows：卸载后查找并清理软件残留（注册表、快捷方式、文件、计划任务、服务）
//
// 流程：
//   1. 卸载前 profile()：记下安装目录和其中的 .exe 名称（卸载后目录通常已被删除，就查不到了）
//   2. 卸载成功后 scan()：PowerShell 读取注册表、快捷方式、计划任务、服务等原始数据，
//      Node 扫描各数据目录；analyze() 按名称 / 路径匹配出残留（纯函数，便于测试）
//   3. 用户确认后 clean()：注册表先导出备份再删除；文件和快捷方式移到回收站；
//      需要管理员权限的项目合并为一次 UAC
//
// 防误删：
//   - 名称与其它已安装软件相同的不算残留；厂商级目录 / 注册表项只在没有其它同厂商软件时才清理
//   - 太常见的名称（update、common、data…）不参与匹配
//   - isSafeItem() 只允许删除 Software 下的软件项、Run / App Paths / Uninstall 等指定位置，以及非系统目录中的文件
const path = require('path');
const fs = require('fs');
const os = require('os');
let { children, exists, sizeOf } = require('./fsutil'); // 测试时可以替换
const win = require('./winps');

let ps = (...a) => win.ps(...a);
let psElevated = (...a) => win.psElevated(...a);
let env = process.env;
const W = path.win32;

const GENERIC = new Set(['app', 'apps', 'application', 'bin', 'cache', 'caches', 'client', 'common', 'common files', 'config', 'current', 'data', 'default',
  'files', 'helper', 'install', 'installer', 'launcher', 'lib', 'local', 'logs', 'microsoft', 'windows', 'program', 'programs', 'program files', 'service',
  'services', 'setup', 'shared', 'software', 'system', 'temp', 'tmp', 'tool', 'tools', 'uninstall', 'uninst', 'update', 'updater', 'updates', 'user', 'users',
  'x64', 'x86', 'amd64', 'win32', 'win64', 'packages', 'intel', 'nvidia', 'amd', 'google', 'adobe', 'mozilla', 'appdata', 'roaming', 'locallow', 'documents',
  'desktop', 'downloads', 'music', 'pictures', 'videos', 'crashpad', 'crashreporter', 'resources', 'plugins', 'runtime', 'framework', 'drivers', 'driver']);
const GENERIC_EXE = /^(unins\d*|uninst(all)?|update|updater|setup|install|installer|helper|launcher|crashpad_handler|crashreporter|elevate|elevation_service|notification_helper|repair|service|svc|host|run|start|main|app|server|agent|daemon|cmd|powershell|msiexec|rundll32|regsvr32|explorer|conhost|vc_redist.*|dotnet.*)$/i;
// 不能删除的注册表项名称（Software 下一级）
const PROTECTED_KEYS = new Set(['microsoft', 'windows', 'classes', 'policies', 'wow6432node', 'clients', 'registeredapplications', 'odbc', 'intel', 'khronos',
  'nvidia corporation', 'realtek', 'partner', 'oem', 'description', 'setup', 'appdatalow', 'system', 'mozillaplugins', 'wow6432node', 'macromedia', 'javasoft']);
const PROTECTED_CLASSES = /^(\*|\.|\{|clsid$|interface$|typelib$|appid$|applications$|directory$|folder$|drive$|allfilesystemobjects$|systemfileassociations$|mime$|protocols$|exefile$|lnkfile$|batfile$|cmdfile$|comfile$|http$|https$|ftp$|mailto$|file$|unknown$|inode$|network$|printers$|local settings$)/i;

// ---------------- 名称和目录 ----------------
const lower = (s) => String(s || '').toLowerCase();
const trimSlash = (p) => String(p || '').replace(/^"|"$/g, '').replace(/[\\/]+$/, '');
// 去掉版本号、位数等后缀：「Foo Bar 2.1.0 (x64)」→「Foo Bar」
function cleanName(name) {
  return String(name || '').replace(/\s*[\(\[]?\s*(v|version\s*)?\d+(\.\d+)+[^)\]]*[\)\]]?.*$/i, '')
    .replace(/\s*[\(\[](x64|x86|64-bit|32-bit|64 位|32 位|64位|32位|amd64|arm64)[\)\]]/ig, '').replace(/\s+(x64|x86|64-bit|32-bit)$/i, '').trim();
}
function cleanPublisher(p) {
  return String(p || '').replace(/[,，]?\s*(inc|ltd|llc|limited|corporation|corp|co|gmbh|s\.?a|s\.?r\.?l|pty|plc|ag|bv|ab)\.?$/i, '')
    .replace(/[,，]?\s*(co\.?,?\s*ltd|co\.,? ltd)\.?$/i, '').replace(/(有限公司|股份有限公司|有限责任公司|公司)$/, '').replace(/[,，.]+$/, '').trim();
}
const isVersionish = (s) => /^v?\d+(\.\d+)*$/i.test(s) || /^(x64|x86|amd64|bin|app|current|program|uninstall|uninst)$/i.test(s);

function systemRoots() {
  return {
    sysroot: lower(trimSlash(env.SystemRoot || env.windir || 'C:\\Windows')),
    pf: lower(trimSlash(env.ProgramFiles || 'C:\\Program Files')),
    pf86: lower(trimSlash(env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)')),
    pd: lower(trimSlash(env.ProgramData || 'C:\\ProgramData')),
    profile: lower(trimSlash(env.USERPROFILE || '')),
    pub: lower(trimSlash(env.PUBLIC || 'C:\\Users\\Public')),
  };
}

// 可以当作「安装目录」的路径：排除系统目录、安装包缓存、临时目录和根目录
function installDir(p) {
  let d = trimSlash(p);
  if (!d || !/^[a-z]:\\/i.test(d)) return '';
  const r = systemRoots();
  const l = lower(d);
  if (l.startsWith(r.sysroot + '\\') || l === r.sysroot) return '';
  if (/\\(package cache|installer|installshield installation information|temp|tmp)(\\|$)/i.test(d)) return '';
  // 安装目录下的 bin、x64、版本号目录 → 往上一级
  while (W.dirname(d) !== d && (isVersionish(W.basename(d)) || GENERIC.has(lower(W.basename(d))))) d = W.dirname(d);
  const ll = lower(d);
  if ([r.pf, r.pf86, r.pd, r.profile, r.pub].includes(ll)) return '';
  if (ll.split('\\').filter(Boolean).length < 2) return '';
  // AppData 本身不是安装目录
  if (/\\appdata(\\(local|roaming|locallow)(\\programs)?)?$/i.test(d)) return '';
  return d;
}

// 从命令或 DisplayIcon 里取出 exe 路径
function exeOf(s) {
  const t = String(s || '').trim();
  if (!t) return '';
  if (t.startsWith('"')) return t.slice(1, t.indexOf('"', 1) > 0 ? t.indexOf('"', 1) : undefined);
  const m = t.match(/^(.*?\.(exe|ico|dll))\b/i);
  return m ? m[1] : t.replace(/,-?\d+$/, '');
}

function installDirs(app) {
  const cands = [app.location, W.dirname(exeOf(app.icon)), W.dirname(exeOf(app.uninstallString)), W.dirname(exeOf(app.quietString))];
  const out = [];
  for (const c of cands) {
    if (!c || c === '.' || /msiexec/i.test(c)) continue;
    const d = installDir(c);
    if (d && !out.some((x) => lower(x) === lower(d) || lower(d).startsWith(lower(x) + '\\'))) {
      // 已有更深的目录时换成更浅的那个
      for (let i = out.length - 1; i >= 0; i--) if (lower(out[i]).startsWith(lower(d) + '\\')) out.splice(i, 1);
      out.push(d);
    }
  }
  return out;
}

// 匹配用的名称。top：可直接出现在数据目录 / Software 下的名称；underPub：只在厂商目录下使用的名称（可以更短）
function nameSets(app, profile, others = { names: new Set(), publishers: new Set() }) {
  const clean = cleanName(app.name);
  const pub = cleanPublisher(app.publisher);
  const raw = [clean, clean.replace(/\s+/g, ''), clean.replace(/\s+/g, '-'), clean.replace(/\s+/g, '_')];
  for (const d of profile.dirs || []) raw.push(W.basename(d));
  const key = String(app.key || '').replace(/_is1$/i, '');
  if (key && !/^\{?[0-9a-f-]{36}\}?$/i.test(key)) raw.push(key);
  const ok = (s, min) => s && s.length >= min && !GENERIC.has(lower(s)) && !isVersionish(s) && !others.names.has(lower(s));
  const top = new Map();
  for (const s of raw) if (ok(s.trim(), 4)) top.set(lower(s.trim()), s.trim());
  const underPub = new Map(top);
  // 名称以厂商名开头时，厂商目录下常用去掉厂商名的部分：Google Chrome → Google\Chrome
  if (pub) {
    const rest = clean.replace(new RegExp('^' + pub.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s+', 'i'), '').trim();
    if (rest !== clean && ok(rest, 3)) { underPub.set(lower(rest), rest); underPub.set(lower(rest.replace(/\s+/g, '')), rest.replace(/\s+/g, '')); }
  }
  const pubs = new Map();
  if (pub && pub.length >= 2 && !GENERIC.has(lower(pub)) && !/^microsoft/i.test(pub)) {
    pubs.set(lower(pub), pub);
    const first = pub.split(/\s+/)[0];
    if (first.length >= 4 && !GENERIC.has(lower(first))) pubs.set(lower(first), first);
    pubs.set(lower(pub.replace(/\s+/g, '')), pub.replace(/\s+/g, ''));
  }
  const pubShared = [...pubs.keys()].some((p) => others.publishers.has(p));
  return { top, underPub, pubs, pubShared, clean };
}

// 其它已安装软件的名称和厂商（这些不能当成残留）
function othersOf(allApps, removedIds) {
  const names = new Set(), publishers = new Set();
  for (const a of allApps || []) {
    if (removedIds.has(a.id)) continue;
    const c = cleanName(a.name);
    for (const s of [c, c.replace(/\s+/g, ''), a.location && W.basename(trimSlash(a.location))]) if (s) names.add(lower(s));
    const p = cleanPublisher(a.publisher);
    if (p) { publishers.add(lower(p)); publishers.add(lower(p.replace(/\s+/g, ''))); const f = p.split(/\s+/)[0]; if (f.length >= 4) publishers.add(lower(f)); }
  }
  return { names, publishers };
}

// ---------------- 卸载前：记录安装目录里的 exe ----------------
async function profile(app) {
  if (app.kind === 'appx') return { dirs: [], exes: [] };
  const dirs = installDirs(app);
  let exes = [];
  const iconExe = exeOf(app.icon);
  if (/\.exe$/i.test(iconExe)) exes.push(W.basename(iconExe));
  if (dirs.length) {
    const r = await ps(`$n = @(); foreach ($d in @(${dirs.map(win.psq).join(', ')})) { if (Test-Path -LiteralPath $d) { $n += @(Get-ChildItem -LiteralPath $d -Filter *.exe -Recurse -Depth 2 -File -ErrorAction SilentlyContinue | Select-Object -First 300 | ForEach-Object { $_.Name }) } }
@($n | Sort-Object -Unique) | ConvertTo-Json -Compress`, 60000);
    exes.push(...win.parseJson(r.stdout));
  }
  exes = [...new Set(exes.map((e) => String(e)))].filter((e) => /\.exe$/i.test(e) && !GENERIC_EXE.test(e.replace(/\.exe$/i, '')) && e.length >= 6);
  return { dirs, exes };
}

// ---------------- 卸载后：读取原始数据 ----------------
const REG_ROOTS = ['HKCU:\\Software', 'HKLM:\\SOFTWARE', 'HKLM:\\SOFTWARE\\WOW6432Node'];
const UNINSTALL_ROOT = { HKLM: 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall', HKLM32: 'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall', HKCU: 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall' };

// 需要检查是否存在的注册表路径
function regCandidates(app, sets) {
  const out = [];
  for (const root of REG_ROOTS) {
    for (const n of sets.top.values()) out.push({ path: `${root}\\${n}`, kind: 'name' });
    for (const p of sets.pubs.values()) {
      out.push({ path: `${root}\\${p}`, kind: 'pub' });
      for (const n of sets.underPub.values()) out.push({ path: `${root}\\${p}\\${n}`, kind: 'pubname' });
    }
  }
  if (app.hive && app.key && UNINSTALL_ROOT[app.hive]) out.push({ path: `${UNINSTALL_ROOT[app.hive]}\\${app.key}`, kind: 'uninstall' });
  const seen = new Set();
  return out.filter((c) => !seen.has(lower(c.path)) && seen.add(lower(c.path)));
}

function scanScript(input) {
  const json = JSON.stringify(input);
  return String.raw`$ErrorActionPreference = 'SilentlyContinue'
$in = ${win.psq(json)} | ConvertFrom-Json
$dirs = @($in.dirs | ForEach-Object { ([string]$_).TrimEnd('\').ToLower() + '\' })
$exes = @($in.exes | ForEach-Object { '\' + ([string]$_).ToLower() })
function Hit([string]$s) { if (-not $s) { return $false }; $l = $s.ToLower(); foreach ($d in $dirs) { if ($l.Contains($d) -or $l.Contains($d.TrimEnd('\') + '"')) { return $true } }; foreach ($e in $exes) { if ($l.Contains($e)) { return $true } }; return $false }
$r = @{ reg = @(); run = @(); approved = @(); appPaths = @(); classes = @(); services = @(); tasks = @(); lnks = @(); startFolders = @() }
foreach ($c in @($in.reg)) {
  $p = [string]$c.path
  if (Test-Path -LiteralPath $p) { $k = Get-Item -LiteralPath $p; $r.reg += @{ path = $p; kind = [string]$c.kind; subkeys = @(Get-ChildItem -LiteralPath $p | ForEach-Object { $_.PSChildName }); values = @($k.Property).Count } }
}
foreach ($k in @('HKCU:\Software\Microsoft\Windows\CurrentVersion\Run', 'HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce', 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run', 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\RunOnce', 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Run', 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\RunOnce')) {
  $i = Get-Item -LiteralPath $k
  if ($i) { foreach ($n in @($i.Property)) { $r.run += @{ key = $k; name = [string]$n; data = [string]$i.GetValue($n) } } }
}
foreach ($k in @('HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run', 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run32', 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run', 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run32')) {
  $i = Get-Item -LiteralPath $k
  if ($i) { foreach ($n in @($i.Property)) { $r.approved += @{ key = $k; name = [string]$n } } }
}
foreach ($k in @('HKCU:\Software\Microsoft\Windows\CurrentVersion\App Paths', 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths', 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\App Paths')) {
  foreach ($s in @(Get-ChildItem -LiteralPath $k)) { $r.appPaths += @{ key = $k; name = $s.PSChildName; def = [string]$s.GetValue(''); path = [string]$s.GetValue('Path') } }
}
# 文件类型和「打开方式」：只返回打开命令指向安装目录或安装目录里的 exe 的
foreach ($h in @(@{ ps = 'HKCU:\Software\Classes'; key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Software\Classes') }, @{ ps = 'HKLM:\SOFTWARE\Classes'; key = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey('SOFTWARE\Classes') })) {
  if (-not $h.key) { continue }
  foreach ($n in $h.key.GetSubKeyNames()) {
    if ($n.StartsWith('.') -or $n.StartsWith('{')) { continue }
    try { $c = $h.key.OpenSubKey($n + '\shell\open\command'); if ($c) { $cmd = [string]$c.GetValue(''); $c.Close(); if (Hit $cmd) { $r.classes += @{ path = $h.ps + '\' + $n; cmd = $cmd } } } } catch {}
  }
  try { $a = $h.key.OpenSubKey('Applications'); if ($a) { foreach ($n in $a.GetSubKeyNames()) { $cmd = ''; try { $c = $a.OpenSubKey($n + '\shell\open\command'); if ($c) { $cmd = [string]$c.GetValue(''); $c.Close() } } catch {}
    if ((Hit $cmd) -or ($exes -contains ('\' + $n.ToLower()))) { $r.classes += @{ path = $h.ps + '\Applications\' + $n; cmd = $cmd } } } } } catch {}
}
foreach ($s in @(Get-CimInstance Win32_Service)) { if (Hit ([string]$s.PathName)) { $r.services += @{ name = [string]$s.Name; display = [string]$s.DisplayName; path = [string]$s.PathName } } }
$names = @($in.taskNames | ForEach-Object { ([string]$_).ToLower() })
foreach ($t in @(Get-ScheduledTask)) {
  $ex = (@($t.Actions | ForEach-Object { [string]$_.Execute + ' ' + [string]$_.Arguments + ' ' + [string]$_.WorkingDirectory }) -join ' ')
  $byPath = Hit $ex
  $byName = $false; foreach ($n in $names) { if ($t.TaskName.ToLower().Contains($n)) { $byName = $true } }
  if ($byPath -or $byName) { $r.tasks += @{ name = [string]$t.TaskName; tpath = [string]$t.TaskPath; exec = $ex.Trim(); byPath = $byPath } }
}
$sh = New-Object -ComObject WScript.Shell
$places = @(@{ p = [Environment]::GetFolderPath('Programs'); start = $true }, @{ p = [Environment]::GetFolderPath('CommonPrograms'); start = $true },
  @{ p = [Environment]::GetFolderPath('Desktop') }, @{ p = [Environment]::GetFolderPath('CommonDesktopDirectory') },
  @{ p = [Environment]::GetFolderPath('Startup') }, @{ p = [Environment]::GetFolderPath('CommonStartup') },
  @{ p = (Join-Path $env:APPDATA 'Microsoft\Internet Explorer\Quick Launch') })
foreach ($pl in $places) {
  if (-not $pl.p -or -not (Test-Path -LiteralPath $pl.p)) { continue }
  foreach ($f in @(Get-ChildItem -LiteralPath $pl.p -Filter *.lnk -Recurse -Depth 4 -File)) {
    $t = ''; $a = ''; try { $s = $sh.CreateShortcut($f.FullName); $t = [string]$s.TargetPath; $a = [string]$s.Arguments } catch {}
    $r.lnks += @{ path = $f.FullName; target = $t; args = $a; exists = [bool]($t -and (Test-Path -LiteralPath $t)) }
  }
  if ($pl.start) { foreach ($d in @(Get-ChildItem -LiteralPath $pl.p -Directory)) { $r.startFolders += @{ path = $d.FullName; count = @(Get-ChildItem -LiteralPath $d.FullName -Recurse -File).Count } } }
}
$r | ConvertTo-Json -Depth 5 -Compress`;
}

// 数据目录里的文件夹（Node 读取，不需要 PowerShell）
function fileRoots() {
  const e = env;
  const local = e.LOCALAPPDATA, roaming = e.APPDATA, prof = e.USERPROFILE;
  return [
    { dir: roaming, conf: 'high' }, { dir: local, conf: 'high' }, { dir: local && W.join(local, 'Programs'), conf: 'high' },
    { dir: prof && W.join(prof, 'AppData', 'LocalLow'), conf: 'high' }, { dir: e.ProgramData, conf: 'high', admin: true },
    { dir: e.ProgramFiles, conf: 'high', admin: true }, { dir: e['ProgramFiles(x86)'], conf: 'high', admin: true },
    { dir: e.TEMP || (local && W.join(local, 'Temp')), conf: 'high' },
    { dir: prof, conf: 'medium', dot: true }, // 用户目录下的 .名称 文件夹（如 .vscode）
    { dir: prof && W.join(prof, 'Documents'), conf: 'low' }, // 文档里的同名文件夹可能是你自己的文件，默认不勾选
  ].filter((r) => r.dir);
}

async function scanFiles(sets, profileDirs) {
  const hits = [];
  const pubShared = sets.pubShared;
  for (const r of fileRoots()) {
    for (const p of await children(r.dir)) {
      const n = W.basename(p), l = lower(n);
      if (r.dot) { if (l.startsWith('.') && sets.top.has(l.slice(1))) hits.push({ path: p, conf: r.conf, admin: !!r.admin, why: 'name' }); continue; }
      if (sets.top.has(l)) { hits.push({ path: p, conf: r.conf, admin: !!r.admin, why: 'name' }); continue; }
      if (sets.pubs.has(l) && r.conf !== 'low') {
        const kids = await children(p);
        const mine = kids.filter((c) => sets.underPub.has(lower(W.basename(c))));
        // 厂商目录里只剩这个软件的东西、且没有其它同厂商软件 → 整个厂商目录
        if (!pubShared && kids.length && mine.length === kids.length) hits.push({ path: p, conf: r.conf, admin: !!r.admin, why: 'pub' });
        else for (const c of mine) hits.push({ path: c, conf: r.conf, admin: !!r.admin, why: 'pubname' });
      }
    }
  }
  for (const d of profileDirs) if (await exists(d)) hits.push({ path: d, conf: 'high', admin: isAdminPath(d), why: 'installdir' });
  return hits;
}

function isAdminPath(p) {
  const r = systemRoots(), l = lower(p);
  return [r.pf, r.pf86, r.pd, r.pub, r.sysroot].some((x) => x && (l === x || l.startsWith(x + '\\')));
}

// ---------------- 分析（纯函数） ----------------
function analyze(app, prof, raw, files, sets) {
  const items = [];
  const dirs = (prof.dirs || []).map((d) => lower(trimSlash(d)) + '\\');
  const exes = (prof.exes || []).map(lower);
  const inDirs = (s) => { const l = lower(s); return dirs.some((d) => l.includes(d) || l.includes(d.slice(0, -1) + '"')); };
  const exeHit = (s) => { const l = lower(s); return exes.some((e) => l.includes('\\' + e)); };
  const pathHit = (s) => inDirs(s) || exeHit(s);
  const add = (it) => { if (!items.some((x) => x.type === it.type && lower(x.path) === lower(it.path) && (x.value || '') === (it.value || ''))) items.push(it); };
  const nameHit = (s) => sets.top.has(lower(s)) || sets.top.has(lower(String(s).replace(/\s+/g, '')));

  // ---- 注册表项 ----
  const reg = arr(raw.reg);
  const pubKeys = reg.filter((r) => r.kind === 'pub');
  for (const r of reg) {
    if (r.kind === 'uninstall') add({ type: 'regkey', path: r.path, conf: 'high', why: '残留的卸载记录' });
    else if (r.kind === 'name') add({ type: 'regkey', path: r.path, conf: 'high', why: '软件的设置' });
    else if (r.kind === 'pubname') {
      const parent = pubKeys.find((p) => lower(r.path).startsWith(lower(p.path) + '\\'));
      const sub = parent ? arr(parent.subkeys) : [];
      const onlyMine = sub.length && sub.every((s) => sets.underPub.has(lower(s))) && !(parent.values > 0);
      if (parent && onlyMine && !sets.pubShared) add({ type: 'regkey', path: parent.path, conf: 'high', why: '厂商的设置（没有其它同厂商软件）' });
      else add({ type: 'regkey', path: r.path, conf: 'high', why: '软件的设置' });
    }
  }
  // 厂商项下的子项已被整个厂商项覆盖时去掉
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.type === 'regkey' && items.some((o) => o !== it && o.type === 'regkey' && lower(it.path).startsWith(lower(o.path) + '\\'))) items.splice(i, 1);
  }
  // ---- 开机启动 ----
  const runNames = new Set();
  for (const r of arr(raw.run)) {
    if (pathHit(r.data) || (nameHit(r.name) && !fileExists(r.data))) { add({ type: 'regvalue', path: r.key, value: r.name, conf: 'high', why: '开机启动项：' + r.data }); runNames.add(lower(r.name)); }
  }
  for (const a of arr(raw.approved)) if (runNames.has(lower(a.name))) add({ type: 'regvalue', path: a.key, value: a.name, conf: 'high', why: '开机启动项的启用状态' });
  // ---- App Paths ----
  for (const a of arr(raw.appPaths)) {
    if (pathHit(a.def) || pathHit(a.path) || exes.includes(lower(a.name))) add({ type: 'regkey', path: `${a.key}\\${a.name}`, conf: 'high', why: '程序路径：' + (a.def || a.path || a.name) });
  }
  // ---- 文件类型 / 打开方式 ----
  for (const c of arr(raw.classes)) {
    const leaf = c.path.split('\\').pop();
    const isApp = /\\Applications\\[^\\]+$/i.test(c.path);
    if (!isApp && PROTECTED_CLASSES.test(leaf)) continue;
    // 文件类型（ProgID）只删除以这个软件命名的，例如 FooWriter.Document；
    // txtfile 这类系统类型即使被它改了打开方式也不删除（删掉会让该类型的文件无法打开）
    const ll = lower(leaf).replace(/[\s._-]+/g, '');
    const tokens = [...sets.top.keys(), ...exes.map((e) => e.replace(/\.exe$/, ''))].map((t) => t.replace(/[\s._-]+/g, '')).filter((t) => t.length >= 4);
    if (!isApp && !tokens.some((t) => ll.startsWith(t) || ll.includes(t))) continue;
    add({ type: 'regkey', path: c.path, conf: 'medium', why: '文件关联：' + (c.cmd || leaf) });
  }
  // ---- 服务 ----
  for (const s of arr(raw.services)) if (pathHit(s.path)) add({ type: 'service', path: s.name, label: s.display || s.name, conf: 'high', why: '服务：' + s.path, admin: true });
  // ---- 计划任务 ----
  for (const t of arr(raw.tasks)) {
    if (/^\\Microsoft\\/i.test(t.tpath)) continue;
    if (t.byPath || pathHit(t.exec)) add({ type: 'task', path: `${t.tpath}${t.name}`, label: t.name, conf: 'high', why: '计划任务：' + t.exec, admin: true });
    else if ([...sets.top.keys()].some((n) => n.length >= 5 && lower(t.name).includes(n.replace(/\s+/g, '')))) add({ type: 'task', path: `${t.tpath}${t.name}`, label: t.name, conf: 'medium', why: '计划任务：' + t.exec, admin: true });
  }
  // ---- 快捷方式 ----
  const startFolders = arr(raw.startFolders);
  const lnkHits = [];
  for (const k of arr(raw.lnks)) {
    const base = W.basename(k.path).replace(/\.lnk$/i, '');
    const target = k.target || '';
    let conf = null;
    if (target && pathHit(target)) conf = 'high';
    else if (target && !k.exists && (exes.includes(lower(W.basename(target))) || nameHit(cleanName(base)))) conf = 'high';
    else if (!target && nameHit(cleanName(base))) conf = 'medium';
    if (conf) lnkHits.push({ path: k.path, conf, target });
  }
  for (const f of startFolders) {
    const base = W.basename(f.path), lb = lower(base);
    if (!isSafeItem({ type: 'shortcut', path: f.path }) || /^(startup|accessories|administrative tools|maintenance|system tools|windows .*|accessibility|windows powershell|启动|附件)$/i.test(base)) continue;
    const mine = lnkHits.filter((h) => lower(h.path).startsWith(lower(f.path) + '\\'));
    // 开始菜单里以软件命名的文件夹整个删除；以厂商命名的，只有里面都是这个软件的快捷方式、且没有其它同厂商软件时才删除
    const own = nameHit(base) || nameHit(cleanName(base)) || sets.underPub.has(lb);
    const pubAll = sets.pubs.has(lb) && !sets.pubShared && mine.length === f.count && f.count > 0;
    const allMine = mine.length > 0 && mine.length === f.count;
    if (own || pubAll || allMine) { add({ type: 'shortcut', path: f.path, conf: 'high', why: '开始菜单文件夹', dir: true }); for (const h of mine) h.covered = true; }
  }
  for (const h of lnkHits) if (!h.covered) add({ type: 'shortcut', path: h.path, conf: h.conf, why: h.target ? '指向：' + h.target : '快捷方式' });
  // ---- 文件和文件夹 ----
  for (const f of files) {
    if (items.some((o) => o.type === 'shortcut' && o.dir && lower(o.path) === lower(f.path))) continue;
    add({ type: 'file', path: f.path, conf: f.conf, why: { installdir: '安装目录', pub: '厂商文件夹（没有其它同厂商软件）', pubname: '软件数据', name: '软件数据' }[f.why] || '软件数据', admin: f.admin });
  }
  // 被其它项包含的文件 / 文件夹去掉
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if ((it.type === 'file' || it.type === 'shortcut') && items.some((o) => o !== it && (o.type === 'file' || (o.type === 'shortcut' && o.dir)) && lower(it.path).startsWith(lower(o.path) + '\\'))) items.splice(i, 1);
  }
  // 是否需要管理员、默认勾选、编号
  return items.filter(isSafeItem).map((it, i) => ({
    ...it,
    admin: it.admin ?? (/^HKLM:/i.test(it.path) || isAdminPath(it.path)),
    checked: it.conf !== 'low',
    label: it.label || (it.type === 'regvalue' ? `${it.path.replace(/:/, '')}  →  ${it.value}` : it.path.replace(/^(HK\w+):/, '$1')),
    id: `${app.id}#${i}`,
  }));
}
const arr = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
function fileExists(cmd) { try { const e = exeOf(cmd); return !!e && fs.existsSync(e); } catch { return false; } }

// 只允许删除这些位置
function isSafeItem(it) {
  const p = String(it.path || '');
  if (it.type === 'regkey' || it.type === 'regvalue') {
    const m = p.match(/^(HKCU:\\Software|HKLM:\\SOFTWARE)(\\WOW6432Node)?\\(.+)$/i);
    if (!m) return false;
    const parts = m[3].split('\\');
    if (it.type === 'regvalue') return /^Microsoft\\Windows\\CurrentVersion\\(Run|RunOnce|Explorer\\StartupApproved\\Run(32)?)$/i.test(m[3]);
    if (/^Microsoft\\Windows\\CurrentVersion\\(App Paths|Uninstall)\\[^\\]+$/i.test(m[3])) return true;
    if (/^Classes\\/i.test(m[3])) {
      const leaf = parts[1] || '';
      if (parts.length === 3 && /^Applications$/i.test(parts[1])) return true;
      return parts.length === 2 && !PROTECTED_CLASSES.test(leaf);
    }
    if (PROTECTED_KEYS.has(lower(parts[0]))) return false;
    return parts.length >= 1 && parts.length <= 2;
  }
  if (it.type === 'service') return /^[\w .-]+$/.test(p) && !/^(wuauserv|bits|cryptsvc|trustedinstaller|windefend|mpssvc|eventlog|rpcss|dcomlaunch|lanmanserver|lanmanworkstation)$/i.test(p);
  if (it.type === 'task') return /^\\/.test(p) && !/^\\Microsoft\\/i.test(p);
  if (it.type === 'file' || it.type === 'shortcut') {
    if (!/^[a-z]:\\/i.test(p)) return false;
    const r = systemRoots(), l = lower(trimSlash(p));
    if (l === r.sysroot || l.startsWith(r.sysroot + '\\')) return false;
    const forbidden = [r.pf, r.pf86, r.pd, r.profile, r.pub, lower(trimSlash(env.APPDATA)), lower(trimSlash(env.LOCALAPPDATA)), lower(trimSlash(env.TEMP))];
    if (forbidden.includes(l)) return false;
    if (/\\(desktop|documents|downloads|start menu|start menu\\programs|programs|startup|appdata|appdata\\local|appdata\\roaming|appdata\\locallow|microsoft|microsoft\\windows)$/i.test(l) && it.type !== 'shortcut') return false;
    if (/\\start menu\\programs$|\\start menu$|\\startup$|\\desktop$|\\quick launch$/i.test(l)) return false;
    return l.split('\\').filter(Boolean).length >= 3;
  }
  return false;
}

async function scan(app, prof, allApps, removedIds) {
  const others = othersOf(allApps, removedIds || new Set([app.id]));
  if (app.kind === 'appx') {
    const fam = String(app.packageFullName || '').split('_')[0];
    const items = [];
    if (fam) for (const p of await children(W.join(env.LOCALAPPDATA || '', 'Packages'))) {
      if (lower(W.basename(p)).startsWith(lower(fam) + '_')) items.push({ type: 'file', path: p, conf: 'high', why: '应用数据', admin: false });
    }
    return withSizes(items.filter(isSafeItem).map((it, i) => ({ ...it, checked: true, label: it.path, id: `${app.id}#${i}` })));
  }
  const sets = nameSets(app, prof, others);
  const taskNames = [...sets.top.keys()].filter((n) => n.length >= 5).map((n) => n.replace(/\s+/g, ''));
  const input = { reg: regCandidates(app, sets), dirs: prof.dirs, exes: prof.exes, taskNames };
  const r = await ps(scanScript(input), 180000);
  let raw = {};
  try { raw = JSON.parse(r.stdout.trim() || '{}'); } catch { raw = {}; }
  const files = await scanFiles(sets, prof.dirs || []);
  return withSizes(analyze(app, prof, raw, files, sets));
}

async function withSizes(items) {
  for (const it of items) if (it.type === 'file' || it.type === 'shortcut') it.size = await sizeOf(it.path).catch(() => 0);
  return items;
}

// ---------------- 清理 ----------------
function cleanScript(items, backupDir, elevated) {
  const list = JSON.stringify(items.map((it) => ({ id: it.id, type: it.type, path: it.path, value: it.value || '' })));
  return String.raw`$ErrorActionPreference = 'Stop'
$items = ${win.psq(list)} | ConvertFrom-Json
$bk = ${win.psq(backupDir)}
$done = @(); $failed = @{}; $n = 0
${elevated ? "Add-Type -AssemblyName Microsoft.VisualBasic" : ''}
function RegName([string]$p) { $p -replace '^HKCU:', 'HKCU' -replace '^HKLM:', 'HKLM' }
function Backup([string]$p) {
  if (-not (Test-Path -LiteralPath $bk)) { New-Item -ItemType Directory -Path $bk -Force | Out-Null }
  $script:n++
  $f = Join-Path $bk ('{0:D3}.reg' -f $script:n)
  & reg.exe export (RegName $p) $f /y 2>&1 | Out-Null
  if ($LASTEXITCODE -ne 0) { throw '无法备份注册表，已跳过删除' }
}
foreach ($it in $items) {
  try {
    switch ($it.type) {
      'regkey' { if (Test-Path -LiteralPath $it.path) { Backup $it.path; Remove-Item -LiteralPath $it.path -Recurse -Force } }
      'regvalue' { $k = Get-Item -LiteralPath $it.path -ErrorAction SilentlyContinue; if ($k -and (@($k.Property) -contains $it.value)) { Backup $it.path; Remove-ItemProperty -LiteralPath $it.path -Name $it.value -Force } }
      'service' { $s = Get-Service -Name $it.path -ErrorAction SilentlyContinue; if ($s) { if ($s.Status -ne 'Stopped') { Stop-Service -Name $it.path -Force -ErrorAction SilentlyContinue }; & sc.exe delete $it.path | Out-Null; if ($LASTEXITCODE -ne 0 -and $LASTEXITCODE -ne 1072) { throw ('删除服务失败（' + $LASTEXITCODE + '）') } } }
      'task' { $tp = $it.path.Substring(0, $it.path.LastIndexOf('\') + 1); $tn = $it.path.Substring($it.path.LastIndexOf('\') + 1); $t = Get-ScheduledTask -TaskPath $tp -TaskName $tn -ErrorAction SilentlyContinue; if ($t) { Unregister-ScheduledTask -TaskPath $tp -TaskName $tn -Confirm:$false } }
      default {
        if (Test-Path -LiteralPath $it.path) {
          if ((Get-Item -LiteralPath $it.path -Force).PSIsContainer) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($it.path, 'OnlyErrorDialogs', 'SendToRecycleBin') }
          else { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($it.path, 'OnlyErrorDialogs', 'SendToRecycleBin') }
        }
      }
    }
    $done += $it.id
  } catch { $failed[$it.id] = $_.Exception.Message }
}
${elevated ? '@{ done = $done; failed = $failed }' : '@{ done = $done; failed = $failed } | ConvertTo-Json -Depth 4 -Compress'}`;
}

// items：来自 scan() 的项目；trash：把文件移到回收站（Electron shell.trashItem）
async function clean(items, { trash, backupDir }) {
  const safe = items.filter(isSafeItem);
  const done = [], failed = [];
  for (const it of items) if (!safe.includes(it)) failed.push({ id: it.id, error: '受保护的位置，已拒绝删除' });
  const userFiles = safe.filter((it) => (it.type === 'file' || it.type === 'shortcut') && !it.admin);
  const userReg = safe.filter((it) => (it.type === 'regkey' || it.type === 'regvalue') && !it.admin);
  const admin = safe.filter((it) => it.admin || it.type === 'service' || it.type === 'task');
  for (const it of userFiles) {
    try { if (await exists(it.path)) await trash(it.path); done.push(it.id); } catch (e) { failed.push({ id: it.id, error: e.message }); }
  }
  const collect = (r, group) => {
    const ok = new Set(arr(r.done).map(String));
    for (const it of group) {
      if (ok.has(it.id)) done.push(it.id);
      else failed.push({ id: it.id, error: (r.failed && r.failed[it.id]) || r.error || '没有完成' });
    }
  };
  if (userReg.length) {
    const r = await ps(cleanScript(userReg, backupDir, false), 120000);
    let res = {};
    try { res = JSON.parse(r.stdout.trim().split('\n').pop()); } catch { res = { error: (r.stderr || '').trim().split('\n')[0] || '清理失败' }; }
    collect(res, userReg);
  }
  let canceled = false;
  if (admin.length) {
    const r = await psElevated(cleanScript(admin, backupDir, true), 600000);
    if (r.canceled) { canceled = true; for (const it of admin) failed.push({ id: it.id, error: '已取消管理员授权' }); }
    else collect(r, admin);
  }
  const usedBackup = [...userReg, ...admin].some((it) => (it.type === 'regkey' || it.type === 'regvalue') && done.includes(it.id));
  return { done, failed, canceled, backupDir: usedBackup ? backupDir : '' };
}

module.exports = {
  profile, scan, clean, isSafeItem,
  _test: { cleanName, cleanPublisher, installDir, installDirs, exeOf, nameSets, othersOf, regCandidates, scanScript, scanFiles, analyze, cleanScript,
    setPs: (fn, el) => { ps = fn; if (el) psElevated = el; }, setEnv: (e) => { env = e; }, setFs: (f) => { ({ children, exists, sizeOf } = f); } },
};
