// 内存清理：内存占用统计、释放系统内存、列出 / 结束占用内存的进程（重点标出 AI 工具留下的进程）
//
// 释放内存：
//   macOS：运行系统自带的 purge（清空磁盘缓存），需要管理员密码
//   Windows：整理所有进程的工作集，并清空「备用列表」（Standby List），需要管理员权限（UAC）；
//            用户拒绝 UAC 时，只整理当前用户进程的工作集
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const isWin = process.platform === 'win32';
const isLinux = process.platform === 'linux';
const fs = require('fs');
const win = require('./winps');

const run = (cmd, args, opts = {}) => new Promise((resolve) =>
  execFile(cmd, args, { maxBuffer: 64 * 1024 * 1024, timeout: 60000, ...opts }, (err, stdout, stderr) =>
    resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || '') })));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------- 内存统计 ----------------
// macOS 的口径与「活动监视器」一致：
//   已使用 = App 内存（匿名页 - 可清除页）+ 联动内存 + 被压缩内存
//   缓存   = 文件缓存 + 可清除页
//   空闲   = 总内存 - 已使用 - 缓存
async function statsMac() {
  const [vm, swap] = await Promise.all([run('/usr/bin/vm_stat', []), run('/usr/sbin/sysctl', ['-n', 'vm.swapusage'])]);
  const page = Number((vm.stdout.match(/page size of (\d+)/) || [])[1]) || 4096;
  const pg = (label) => Number((vm.stdout.match(new RegExp(label + ':\\s+(\\d+)')) || [])[1] || 0) * page;
  const total = os.totalmem();
  const app = Math.max(0, pg('Anonymous pages') - pg('Pages purgeable'));
  const wired = pg('Pages wired down');
  const compressed = pg('Pages occupied by compressor');
  const used = Math.min(total, app + wired + compressed);
  const cached = Math.min(total - used, pg('File-backed pages') + pg('Pages purgeable'));
  const m = swap.stdout.match(/used = ([\d.]+)M/);
  return {
    total, used, cached, free: Math.max(0, total - used - cached),
    available: Math.max(0, total - used), // 缓存可以随时让出，算作可用
    app, wired, compressed,
    swapUsed: m ? Math.round(parseFloat(m[1]) * 1024 * 1024) : null,
  };
}

// Windows：os.freemem() 即「可用」（空闲 + 备用缓存）
function statsWin() {
  const total = os.totalmem();
  const available = os.freemem();
  return { total, used: total - available, cached: null, free: available, available, swapUsed: null };
}

// Linux：/proc/meminfo
//   缓存 = Cached + Buffers + SReclaimable - Shmem（共享内存不能随时释放，算作已使用）
//   可用 = MemAvailable（内核估算的、不换出就能用的内存）
function parseMeminfo(text) {
  const kb = (k) => Number((String(text).match(new RegExp('^' + k + ':\\s+(\\d+)', 'm')) || [])[1] || 0) * 1024;
  const total = kb('MemTotal') || os.totalmem();
  const free = kb('MemFree');
  const cached = Math.max(0, kb('Cached') + kb('Buffers') + kb('SReclaimable') - kb('Shmem'));
  const available = kb('MemAvailable') || free + cached;
  const used = Math.max(0, total - free - cached);
  const swapTotal = kb('SwapTotal');
  return { total, used, cached, free, available, swapUsed: swapTotal ? swapTotal - kb('SwapFree') : null };
}
async function statsLinux() {
  try { return parseMeminfo(await fs.promises.readFile('/proc/meminfo', 'utf8')); } catch { return statsWin(); }
}

const stats = () => (isWin ? Promise.resolve(statsWin()) : isLinux ? statsLinux() : statsMac());

// ---------------- 进程列表 ----------------
// AI 工具及其衍生进程（MCP 服务、Agent CLI、本地模型等）
const AI_RE = /claude|codex|gemini|qwen|cursor|windsurf|codeium|copilot|cline|roo-?code|kilo-?code|\btrae\b|kiro|qoder|aider|workbuddy|codebuddy|zcode|deepseek|\bdsh\b|lingma|iflow|kimi|comate|qodercli|opencode|ollama|lm ?studio|llama[.-]?(cpp|server)|\bmcp\b|mcp-|-mcp|modelcontextprotocol|playwright|puppeteer|chrome-devtools/i;
// 解释器 / 包运行器：按「运行的脚本或包」区分，而不是都叫 node
const INTERP_RE = /^(node|node\.exe|bun|bun\.exe|deno|deno\.exe|python[\d.]*|python[\d.]*\.exe|pythonw\.exe|uv|uv\.exe|uvx|uvx\.exe|npx|npm|pnpm|yarn|java|java\.exe|ruby|go)$/i;

// 从命令行参数中提取脚本 / 包名，用于显示
function scriptLabel(args) {
  const parts = String(args || '').match(/"[^"]*"|\S+/g) || [];
  for (let raw of parts) {
    const a = raw.replace(/^"|"$/g, '');
    if (/^(-e|-c|-p|--eval|--print)$/.test(a) || a.includes('\\012')) return ''; // 内联代码，没有脚本名
    if (!a || a.startsWith('-')) continue;
    const norm = a.replace(/\\/g, '/');
    const nm = norm.lastIndexOf('node_modules/');
    if (nm >= 0) {
      const rest = norm.slice(nm + 13).split('/');
      if (rest[0] === '.bin') return rest[1] || rest[0];
      return rest[0].startsWith('@') ? rest.slice(0, 2).join('/') : rest[0];
    }
    if (/^(-m|run|exec|x|dlx)$/i.test(a)) continue;
    const base = norm.split('/').filter(Boolean).pop() || a;
    if (/^(index|main|cli|server|app)\.(c|m)?(js|ts|py)$/i.test(base)) {
      const segs = norm.split('/').filter(Boolean);
      return segs.length > 1 ? segs[segs.length - 2] + '/' + base : base;
    }
    return base;
  }
  return '';
}

// 把单个进程归到一组：macOS 的 .app 按应用聚合（含 Helper 进程），解释器按脚本区分，其余按可执行文件名
function groupKey(p) {
  const exe = p.exe || '';
  const norm = exe.replace(/\\/g, '/');
  const appIdx = norm.indexOf('.app/');
  if (!isWin && appIdx > 0) {
    const bundle = norm.slice(0, appIdx + 4);
    return { key: 'app:' + bundle, name: path.basename(bundle, '.app'), iconPath: bundle };
  }
  const base = (isWin ? path.win32.basename(exe) : path.basename(exe)) || p.name || '?';
  if (INTERP_RE.test(base) || INTERP_RE.test(p.name || '')) {
    const label = scriptLabel(p.args);
    const short = base.replace(/\.exe$/i, '');
    if (label) return { key: 'script:' + short + ':' + label, name: `${label}`, runner: short, iconPath: exe };
  }
  return { key: 'exe:' + (exe || p.name).toLowerCase(), name: base.replace(/\.exe$/i, ''), iconPath: exe };
}

const MAC_SYSTEM_RE = /^\/(System|usr\/(libexec|sbin|bin)|sbin|bin|Library\/Apple)\//;
const WIN_CRITICAL = new Set(['system', 'registry', 'smss.exe', 'csrss.exe', 'wininit.exe', 'winlogon.exe', 'services.exe', 'lsass.exe', 'lsaiso.exe',
  'svchost.exe', 'fontdrvhost.exe', 'dwm.exe', 'memory compression', 'secure system', 'system idle process', 'spoolsv.exe', 'sihost.exe',
  'ctfmon.exe', 'explorer.exe', 'searchhost.exe', 'startmenuexperiencehost.exe', 'shellexperiencehost.exe', 'runtimebroker.exe',
  'taskhostw.exe', 'conhost.exe', 'audiodg.exe', 'msmpeng.exe', 'securityhealthservice.exe', 'wudfhost.exe', 'dllhost.exe', 'lsm.exe']);

// Linux：直接读取 /proc（ps 的 comm 只有 15 个字符，路径不完整）
// 当前用户的桌面会话进程（窗口管理器、音频服务等）也算系统进程，不允许结束
const LINUX_SESSION_RE = /^(systemd|dbus-daemon|dbus-broker|gnome-shell|gnome-session[\w-]*|gnome-keyring-daemon|gsd-[\w-]+|xdg-[\w-]+|Xorg|Xwayland|kwin[\w_-]*|plasmashell|ksmserver|kded\d*|kglobalaccel\d*|xfce4-[\w-]+|xfwm4|xfdesktop|lxqt-[\w-]+|cinnamon[\w-]*|mate-[\w-]+|budgie-[\w-]+|pipewire[\w-]*|wireplumber|pulseaudio|at-spi[\w-]*|ibus[\w-]*|fcitx\d*|gvfs[\w-]*|evolution-[\w-]+|tracker-[\w-]+|goa-[\w-]+|gjs|mutter[\w-]*|sd_[\w-]+|ssh-agent|gpg-agent|polkit[\w-]*|nautilus-desktop|dconf-service|obexd|bluetoothd|gdm[\w-]*|lightdm[\w-]*|sddm[\w-]*)$/;
const LINUX_SYSTEM_DIR_RE = /^\/(usr\/(lib|libexec|sbin)|sbin|lib|lib64)\//;

async function listRawLinux() {
  const uid = process.getuid();
  const out = [];
  let ids = [];
  try { ids = (await fs.promises.readdir('/proc')).filter((n) => /^\d+$/.test(n)); } catch { return out; }
  await Promise.all(ids.map(async (id) => {
    const dir = '/proc/' + id;
    try {
      const [status, cmdline] = await Promise.all([fs.promises.readFile(dir + '/status', 'utf8'), fs.promises.readFile(dir + '/cmdline').catch(() => Buffer.alloc(0))]);
      const field = (k) => ((status.match(new RegExp('^' + k + ':\\s*(.*)$', 'm')) || [])[1] || '').trim();
      const args = cmdline.toString('utf8').split('\0').filter(Boolean);
      if (!args.length) return; // 内核线程
      let exe = '';
      try { exe = (await fs.promises.readlink(dir + '/exe')).replace(/ \(deleted\)$/, ''); } catch {}
      const owner = Number(field('Uid').split(/\s+/)[0]);
      const name = field('Name');
      const rss = Number((field('VmRSS').match(/(\d+)/) || [])[1] || 0) * 1024;
      const exePath = exe || args[0];
      const base = path.basename(exePath);
      out.push({
        pid: Number(id), ppid: Number(field('PPid')), mem: rss, exe: exePath, name: base || name,
        args: args.slice(1).join(' '),
        system: owner !== uid || LINUX_SYSTEM_DIR_RE.test(exePath) || LINUX_SESSION_RE.test(name) || LINUX_SESSION_RE.test(base),
        noAccess: owner !== uid,
      });
    } catch {}
  }));
  return out;
}

async function listRawMac() {
  const [a, b] = await Promise.all([
    run('/bin/ps', ['-axww', '-o', 'pid=,ppid=,uid=,rss=,comm=']),
    run('/bin/ps', ['-axww', '-o', 'pid=,args=']),
  ]);
  const argsOf = new Map();
  for (const line of b.stdout.split('\n')) {
    const m = line.match(/^\s*(\d+)\s(.*)$/);
    if (m) argsOf.set(Number(m[1]), m[2]);
  }
  const uid = process.getuid();
  const out = [];
  for (const line of a.stdout.split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s(.*)$/);
    if (!m) continue;
    const exe = m[5].trim();
    const full = argsOf.get(Number(m[1])) || '';
    out.push({
      pid: Number(m[1]), ppid: Number(m[2]), mem: Number(m[4]) * 1024, exe, name: path.basename(exe),
      args: full.startsWith(exe) ? full.slice(exe.length).trim() : full.split(/\s+/).slice(1).join(' '),
      system: Number(m[3]) !== uid || MAC_SYSTEM_RE.test(exe),
      noAccess: Number(m[3]) !== uid,
    });
  }
  return out;
}

const WIN_PROC_SCRIPT = `
$me = [Diagnostics.Process]::GetCurrentProcess().SessionId
Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | ForEach-Object {
  [pscustomobject]@{ pid=[int]$_.ProcessId; ppid=[int]$_.ParentProcessId; name=$_.Name; exe=$_.ExecutablePath; cmd=$_.CommandLine;
    mem=[int64]$_.WorkingSetSize; session=[int]$_.SessionId; mine=([int]$_.SessionId -eq $me) }
} | ConvertTo-Json -Depth 2 -Compress`;

async function listRawWin() {
  const r = await win.ps(WIN_PROC_SCRIPT, 60000);
  const winDir = (process.env.SystemRoot || 'C:\\Windows').toLowerCase();
  return win.parseJson(r.stdout).map((p) => {
    const exe = p.exe || '';
    let args = String(p.cmd || '');
    if (args.startsWith('"')) args = args.slice(args.indexOf('"', 1) + 1).trim();
    else if (exe && args.toLowerCase().startsWith(exe.toLowerCase())) args = args.slice(exe.length).trim();
    else args = args.split(/\s+/).slice(1).join(' ');
    const lname = String(p.name || '').toLowerCase();
    const system = !p.mine || p.session === 0 || !exe || WIN_CRITICAL.has(lname) || exe.toLowerCase().startsWith(winDir + '\\');
    return { pid: p.pid, ppid: p.ppid, mem: Number(p.mem) || 0, exe, name: p.name || '', args, system, noAccess: !exe };
  });
}

let lastProcs = new Map(); // pid -> { name, exe }，结束进程时用来核对（防止 PID 被复用）
let lastIcons = new Set();

async function listProcesses() {
  const raw = isWin ? await listRawWin() : isLinux ? await listRawLinux() : await listRawMac();
  const byPid = new Map(raw.map((p) => [p.pid, p]));
  // 本应用自己的进程树，以及启动本应用的父进程链（终端、IDE 等）都不允许结束
  const protectedPids = new Set([process.pid]);
  for (let p = byPid.get(process.pid), i = 0; p && i < 50; p = byPid.get(p.ppid), i++) if (p.ppid > 1) protectedPids.add(p.ppid);
  const mine = new Set([process.pid]);
  for (let grew = true; grew;) {
    grew = false;
    for (const p of raw) if (!mine.has(p.pid) && mine.has(p.ppid)) { mine.add(p.pid); grew = true; }
  }
  for (const pid of mine) protectedPids.add(pid);
  const groups = new Map();
  for (const p of raw) {
    if (p.pid === 0 || (!isWin && p.pid === 1)) continue;
    const g = groupKey(p);
    let e = groups.get(g.key);
    if (!e) {
      e = { id: g.key, name: g.name, runner: g.runner || '', iconPath: g.iconPath || '', exe: p.exe, mem: 0, pids: [], userPids: [], system: true,
        self: false, ai: false, orphan: false, detail: '' };
      groups.set(g.key, e);
    }
    e.mem += p.mem;
    e.pids.push(p.pid);
    // 组内只要有一个用户进程就不算系统进程；结束时只结束用户进程
    if (!p.system) { e.system = false; e.userPids.push(p.pid); }
    if (protectedPids.has(p.pid)) e.self = true;
    const text = `${p.exe} ${p.args}`;
    if (!p.system && AI_RE.test(text)) e.ai = true;
    // 父进程已经不在了（macOS 上被 launchd 收养，Windows 上父进程 ID 已不存在）的 AI 相关脚本进程，多半是工具退出后没清理干净的残留
    // Linux 上孤儿进程会被 systemd（PID 1 或用户的 systemd --user）收养
    const parent = byPid.get(p.ppid);
    const parentGone = isWin ? !parent : p.ppid === 1 || (isLinux && !!parent && parent.name === 'systemd');
    if (g.runner && parentGone && AI_RE.test(text)) e.orphan = true;
    if (!e.detail) e.detail = (g.runner ? g.runner + ' ' : '') + (p.args ? p.args : p.exe);
  }
  const list = [...groups.values()].map((g) => {
    const blockReason = g.self ? '本应用或启动本应用的程序' : g.system ? '系统进程' : '';
    return { ...g, count: g.pids.length, killable: !blockReason, blockReason, detail: g.detail.slice(0, 400) };
  }).sort((a, b) => b.mem - a.mem);
  lastProcs = new Map(raw.map((p) => [p.pid, { name: p.name, exe: p.exe }]));
  lastIcons = new Set(list.map((g) => g.iconPath).filter(Boolean));
  lastGroups = new Map(list.map((g) => [g.id, g]));
  return list;
}
let lastGroups = new Map();

const iconAllowed = (p) => lastIcons.has(p);

// ---------------- 结束进程 ----------------
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

async function killMac(targets) {
  // 只结束和扫描时一致的进程（PID 可能已被复用）
  const cur = isLinux ? await listRawLinux() : await listRawMac();
  const now = new Map(cur.map((p) => [p.pid, p]));
  const pids = targets.filter((t) => now.get(t.pid) && now.get(t.pid).exe === t.exe).map((t) => t.pid);
  for (const pid of pids) { try { process.kill(pid, 'SIGTERM'); } catch {} }
  // 给程序 3 秒正常退出（保存状态），仍未退出的强制结束
  for (let i = 0; i < 15 && pids.some(alive); i++) await sleep(200);
  for (const pid of pids.filter(alive)) { try { process.kill(pid, 'SIGKILL'); } catch {} }
  await sleep(300);
  return { ended: pids.filter((p) => !alive(p)), failed: pids.filter(alive) };
}

async function killWin(targets) {
  const list = targets.map((t) => `@{p=${t.pid};n=${win.psq(String(t.name).replace(/\.exe$/i, ''))}}`).join(',');
  const r = await win.ps(`
$ended = @(); $failed = @()
foreach ($t in @(${list})) {
  $p = Get-Process -Id $t.p -ErrorAction SilentlyContinue
  if (-not $p -or $p.ProcessName -ne $t.n) { continue }
  try { Stop-Process -Id $t.p -Force -ErrorAction Stop; $ended += $t.p } catch { $failed += $t.p }
}
@{ ended = $ended; failed = $failed } | ConvertTo-Json -Compress`, 60000);
  try { const j = JSON.parse(r.stdout.trim().split('\n').pop()); return { ended: [].concat(j.ended || []), failed: [].concat(j.failed || []) }; }
  catch { return { ended: [], failed: targets.map((t) => t.pid), error: r.stderr.trim().split('\n')[0] }; }
}

// ids：进程组 id；只接受最近一次列表中可结束的组
async function killGroups(ids) {
  const targets = [];
  const results = [];
  for (const id of ids) {
    const g = lastGroups.get(id);
    if (!g || !g.killable) { results.push({ id, ok: false, error: g ? g.blockReason : '请先刷新进程列表' }); continue; }
    for (const pid of g.userPids) { const p = lastProcs.get(pid); if (p) targets.push({ pid, id, ...p }); }
  }
  if (!targets.length) return { results };
  const r = isWin ? await killWin(targets) : await killMac(targets);
  const failed = new Set(r.failed);
  for (const id of ids) {
    if (results.some((x) => x.id === id)) continue;
    const mine = targets.filter((t) => t.id === id).map((t) => t.pid);
    const bad = mine.filter((p) => failed.has(p));
    results.push(bad.length ? { id, ok: false, error: `${bad.length} 个进程无法结束${r.error ? '：' + r.error : '（可能需要更高权限）'}` } : { id, ok: true });
  }
  return { results };
}

// ---------------- 释放内存 ----------------
const WIN_MEM_CS = `
using System; using System.Diagnostics; using System.Runtime.InteropServices;
public static class AiToolsMem {
  [DllImport("ntdll.dll")] static extern int NtSetSystemInformation(int cls, ref int info, int len);
  [DllImport("psapi.dll")] static extern bool EmptyWorkingSet(IntPtr h);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr h, uint acc, out IntPtr tok);
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool LookupPrivilegeValue(string sys, string name, out long luid);
  [StructLayout(LayoutKind.Sequential, Pack = 4)] struct TP { public int Count; public long Luid; public int Attr; }
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool AdjustTokenPrivileges(IntPtr tok, bool dis, ref TP n, int len, IntPtr p, IntPtr r);
  public static bool Enable(string name) {
    IntPtr t; if (!OpenProcessToken(GetCurrentProcess(), 0x28, out t)) return false;
    TP tp = new TP(); tp.Count = 1; tp.Attr = 2;
    if (!LookupPrivilegeValue(null, name, out tp.Luid)) return false;
    return AdjustTokenPrivileges(t, false, ref tp, 0, IntPtr.Zero, IntPtr.Zero) && Marshal.GetLastWin32Error() == 0;
  }
  // 2 = 清空所有工作集，3 = 写回已修改页，4 = 清空备用列表
  public static int Cmd(int c) { int v = c; return NtSetSystemInformation(80, ref v, 4); }
  public static int TrimAll() {
    int n = 0;
    foreach (Process p in Process.GetProcesses()) { try { if (EmptyWorkingSet(p.Handle)) n++; } catch { } finally { p.Dispose(); } }
    return n;
  }
}`;

const WIN_DEEP = `
Add-Type -TypeDefinition @'
${WIN_MEM_CS}
'@
[AiToolsMem]::Enable('SeProfileSingleProcessPrivilege') | Out-Null
[AiToolsMem]::Enable('SeIncreaseQuotaPrivilege') | Out-Null
[AiToolsMem]::TrimAll() | Out-Null
[AiToolsMem]::Cmd(2) | Out-Null
[AiToolsMem]::Cmd(3) | Out-Null
$r = [AiToolsMem]::Cmd(4)
if ($r -ne 0) { exit 5 }
exit 0`;

function winReleaseScript() {
  const inner = Buffer.from('$ProgressPreference="SilentlyContinue";' + WIN_DEEP, 'utf16le').toString('base64');
  return `
$exe = ${win.psq(win.POWERSHELL)}
$argv = @('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand','${inner}')
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
function Basic {
  Add-Type -TypeDefinition @'
${WIN_MEM_CS}
'@
  [AiToolsMem]::TrimAll() | Out-Null
}
if ($isAdmin) {
  $p = Start-Process -FilePath $exe -ArgumentList $argv -WindowStyle Hidden -PassThru -Wait
  @{ mode = 'deep'; code = $p.ExitCode } | ConvertTo-Json -Compress; exit 0
}
try {
  $p = Start-Process -FilePath $exe -ArgumentList $argv -Verb RunAs -WindowStyle Hidden -PassThru -Wait -ErrorAction Stop
  @{ mode = 'deep'; code = $p.ExitCode } | ConvertTo-Json -Compress; exit 0
} catch {
  $e = $_.Exception; $userCanceled = $false
  while ($e) { if ($e.NativeErrorCode -eq 1223 -or $e.HResult -eq -2147023673) { $userCanceled = $true }; $e = $e.InnerException }
  Basic
  @{ mode = 'basic'; canceled = $userCanceled } | ConvertTo-Json -Compress
}`;
}

// 返回 { ok, canceled, mode, before, after, freed, note }
async function release() {
  const before = await stats();
  if (isWin) {
    const r = await win.ps(winReleaseScript(), 180000);
    let j = {};
    try { j = JSON.parse(r.stdout.trim().split('\n').pop()); } catch {}
    await sleep(800);
    const after = await stats();
    const freed = Math.max(0, after.available - before.available);
    if (j.mode === 'deep') {
      return { ok: true, mode: 'deep', before, after, freed,
        note: j.code === 5 ? '已整理所有进程的内存，但系统拒绝清空备用列表' : '已整理所有进程的内存，并清空了系统备用缓存' };
    }
    if (j.mode === 'basic') {
      return { ok: true, mode: 'basic', before, after, freed,
        note: j.canceled ? '没有获得管理员权限，只整理了当前用户进程的内存' : '无法获得管理员权限，只整理了当前用户进程的内存' };
    }
    return { ok: false, error: r.stderr.trim().split('\n')[0] || '释放内存失败' };
  }
  if (isLinux) {
    // Linux：写回脏页并清空页缓存、目录项和 inode 缓存；pkexec 弹出管理员授权窗口（126 = 取消）
    const pk = ['/usr/bin/pkexec', '/bin/pkexec'].find((x) => fs.existsSync(x));
    if (!pk) return { ok: false, error: '没有找到 pkexec，无法获取管理员权限' };
    const r = await run(pk, ['/bin/sh', '-c', 'sync; echo 3 > /proc/sys/vm/drop_caches'], { timeout: 180000 });
    if (r.code === 126) return { ok: false, canceled: true };
    if (r.code) return { ok: false, error: r.stderr.trim() || '释放内存失败' };
    await sleep(500);
    const after = await stats();
    return { ok: true, mode: 'drop_caches', before, after, freed: Math.max(0, after.free - before.free), note: '已清空系统的文件缓存' };
  }
  // macOS：purge 需要管理员权限，由系统弹出密码框
  const r = await run('/usr/bin/osascript', ['-e', 'do shell script "/usr/sbin/purge" with administrator privileges'], { timeout: 180000 });
  if (r.code) {
    if (/-128/.test(r.stderr)) return { ok: false, canceled: true };
    return { ok: false, error: r.stderr.trim() || '释放内存失败' };
  }
  await sleep(500);
  const after = await stats();
  return { ok: true, mode: 'purge', before, after, freed: Math.max(0, after.free - before.free), note: '已清空系统磁盘缓存' };
}

module.exports = { stats, listProcesses, killGroups, release, iconAllowed, _test: { parseMeminfo, listRawLinux, scriptLabel, groupKey, winReleaseScript, AI_RE } };
