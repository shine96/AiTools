// 系统修复（Windows）：检查常见的系统问题并修复
//
// 检测（不需要管理员）：
//   应用商店：是否安装、包状态和依赖包、最近是否崩溃、是否被策略禁用、依赖的服务是否被禁用、
//             系统代理指向本机时应用商店能否使用（回环豁免）、TLS 1.2、hosts 是否屏蔽了微软服务器、
//             能否连接应用商店服务器
//   系统：时间是否准确、是否有更新等待重启、系统盘剩余空间
// 修复：用户勾选后执行。需要管理员的部分一次 UAC 完成；需要以当前用户执行的（重新注册应用商店、
//       清除应用商店缓存、TLS 设置）在普通权限下执行。
const win = require('./winps');

let ps = (...a) => win.ps(...a);
let psElevated = (...a) => win.psElevated(...a);
let isWin = process.platform === 'win32';
let fetchImpl = (...a) => {
  try { const { net } = require('electron'); if (net && net.fetch) return net.fetch(...a); } catch {}
  return fetch(...a);
};

const STORE_FAMILY = 'microsoft.windowsstore_8wekyb3d8bbwe';
// 被禁用后会影响应用商店 / 系统更新的服务，以及修复时恢复的启动类型（2 自动，3 手动）
const SERVICES = {
  wuauserv: { name: 'Windows 更新', start: 3 },
  BITS: { name: '后台智能传送服务（BITS）', start: 3 },
  InstallService: { name: 'Microsoft Store 安装服务', start: 3 },
  ClipSVC: { name: '客户端许可证服务（ClipSVC）', start: 3 },
  AppXSvc: { name: 'AppX 部署服务（AppXSVC）', start: 3 },
  LicenseManager: { name: 'Windows 许可证管理器服务', start: 3 },
  CryptSvc: { name: '加密服务（CryptSvc）', start: 2 },
  Dnscache: { name: 'DNS 客户端（Dnscache）', start: 2 },
  W32Time: { name: 'Windows 时间服务', start: 3 },
};
const STORE_HOSTS = ['https://storeedgefd.dsx.mp.microsoft.com/', 'https://displaycatalog.mp.microsoft.com/'];
const HOSTS_RE = '(?<![A-Za-z0-9-])(microsoft\\.com|windows\\.com|windowsupdate\\.com|msft\\.net|live\\.com|microsoftonline\\.com|s-microsoft\\.com|msftconnecttest\\.com)';

// 「遇到的问题」：选中后推荐对应的修复
const ISSUES = [
  { id: 'store', title: '应用商店打不开或闪退', fixes: ['storeReregister', 'storeReset'] },
  { id: 'storeDownload', title: '应用商店无法下载或更新应用', fixes: ['storeReset', 'flushDns'] },
  { id: 'update', title: 'Windows 更新失败', fixes: ['wuReset', 'dism'] },
  { id: 'network', title: '上不了网、网页打不开', fixes: ['flushDns', 'winsock'] },
  { id: 'system', title: '系统文件损坏、程序经常报错', fixes: ['dism', 'sfc'] },
];

// admin：需要管理员；risk：提醒；slow：耗时较长；reboot：重启后生效
const FIXES = {
  storeReregister: { title: '重新注册应用商店', desc: '为当前用户重新注册 Microsoft Store 及其依赖包，解决打不开、闪退。会先关闭正在运行的应用商店。', admin: false },
  storeReset: { title: '清除应用商店缓存', desc: '运行系统自带的 wsreset，清除应用商店缓存。完成后会自动打开应用商店。', admin: false },
  storeInstall: { title: '重新安装应用商店', desc: '这台电脑上没有找到应用商店。运行 wsreset -i 在后台重新安装，完成后会有系统通知（需要联网，可能要几分钟）。', admin: false },
  services: { title: '恢复被禁用的系统服务', desc: '把被禁用的服务改回默认的启动方式。', admin: true },
  storePolicy: { title: '解除禁用应用商店的策略', desc: '删除组策略中「关闭应用商店」「禁用所有应用」的设置。', admin: true, risk: '如果这是公司电脑，这项设置可能是管理员有意配置的，请先确认。' },
  loopback: { title: '允许应用商店使用本机代理', desc: '系统代理指向本机（例如 Clash、V2Ray 等代理软件）时，应用商店默认无法连接代理，会一直转圈或打不开。添加回环豁免后即可通过代理连接。', admin: true },
  tls: { title: '启用 TLS 1.2', desc: '在 Internet 选项中启用 TLS 1.0、1.1 和 1.2。应用商店需要 TLS 1.2 才能连接服务器。', admin: false },
  hosts: { title: '移除 hosts 中屏蔽微软服务器的条目', desc: '把 hosts 文件中指向微软服务器的条目注释掉（会先备份为 hosts.aitools-bak）。', admin: true, risk: '这些条目可能是其他软件为了屏蔽系统更新或激活检查而添加的。' },
  timeSync: { title: '同步系统时间', desc: '启动 Windows 时间服务并立即同步。默认服务器连不上时改用 time.windows.com 和 ntp.aliyun.com。', admin: true },
  flushDns: { title: '清除 DNS 缓存', desc: '运行 ipconfig /flushdns。', admin: true },
  winsock: { title: '重置网络（Winsock）', desc: '运行 netsh winsock reset，修复被代理、加速器等软件改坏的网络设置。', admin: true, reboot: true },
  wuReset: { title: '重置 Windows 更新组件', desc: '停止更新相关服务，把 SoftwareDistribution 和 catroot2 文件夹改名备份后重新启动服务。已下载的更新会重新下载。', admin: true },
  dism: { title: '修复系统映像（DISM）', desc: '运行 DISM /RestoreHealth，从 Windows 更新下载并替换损坏的系统组件。需要联网，通常需要 10–30 分钟。', admin: true, slow: true },
  sfc: { title: '检查并修复系统文件（SFC）', desc: '运行 sfc /scannow，检查并修复损坏的系统文件，通常需要 10–20 分钟。建议在「修复系统映像」之后执行。', admin: true, slow: true },
  // 蓝屏诊断用到的修复
  enableDump: { title: '开启蓝屏记录', desc: '把「写入调试信息」设为「自动内存转储」；系统没有虚拟内存时改为由系统管理。之后再蓝屏会保存转储文件，可以分析出原因。', admin: true, reboot: true },
  chkdsk: { title: '检查硬盘错误（chkdsk）', desc: '在线扫描系统盘的文件系统错误（chkdsk /scan），不需要重启，通常几分钟。发现错误时会安排在下次重启时自动修复。', admin: true, slow: true },
  memDiag: { title: '检查内存（Windows 内存诊断）', desc: '打开 Windows 内存诊断，选择「立即重新启动并检查问题」后电脑会重启并检查内存，大约 10–20 分钟。结果在重启后显示，回到这里重新诊断也能看到。', admin: true },
};

// ---------------- 检测 ----------------
async function collect() {
  const r = await ps(String.raw`
function RegVal($p, $n) { try { $v = (Get-ItemProperty -LiteralPath $p -Name $n -ErrorAction Stop).$n; if ($null -ne $v) { $v } else { $null } } catch { $null } }
$r = @{}
$os = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion' -ErrorAction SilentlyContinue
$r.build = [int]$os.CurrentBuildNumber; $r.osName = [string]$os.ProductName; $r.displayVersion = [string]$os.DisplayVersion
$st = Get-AppxPackage -Name Microsoft.WindowsStore -ErrorAction SilentlyContinue | Select-Object -First 1
if ($st) {
  $r.store = @{ version = [string]$st.Version; status = [string]$st.Status; manifest = [bool]($st.InstallLocation -and (Test-Path -LiteralPath (Join-Path $st.InstallLocation 'AppXManifest.xml')))
    deps = @($st.Dependencies | ForEach-Object { @{ name = [string]$_.Name; status = [string]$_.Status } }) }
}
try {
  $since = (Get-Date).AddDays(-14)
  $r.storeCrashes = @(Get-WinEvent -FilterHashtable @{ LogName = 'Application'; Id = 1000; StartTime = $since } -MaxEvents 500 -ErrorAction Stop | Where-Object { $_.Message -match 'WinStore\.App\.exe' }).Count
} catch { $r.storeCrashes = 0 }
$r.services = @(Get-Service -Name ${Object.keys(SERVICES).join(',')} -ErrorAction SilentlyContinue | ForEach-Object { @{ name = $_.Name; status = [string]$_.Status; start = [string]$_.StartType } })
$is = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'
$r.proxy = @{ enable = RegVal $is 'ProxyEnable'; server = [string](RegVal $is 'ProxyServer'); pac = [string](RegVal $is 'AutoConfigURL') }
$r.secureProtocols = RegVal $is 'SecureProtocols'
$lb = (& CheckNetIsolation.exe LoopbackExempt -s 2>&1 | Out-String)
$r.loopbackExempt = $lb -match '(?i)microsoft\.windowsstore_8wekyb3d8bbwe'
$r.loopbackKnown = $LASTEXITCODE -eq 0
$r.policy = @{
  removeStore = RegVal 'HKLM:\SOFTWARE\Policies\Microsoft\WindowsStore' 'RemoveWindowsStore'
  removeStoreUser = RegVal 'HKCU:\SOFTWARE\Policies\Microsoft\WindowsStore' 'RemoveWindowsStore'
  disableApps = RegVal 'HKLM:\SOFTWARE\Policies\Microsoft\WindowsStore' 'DisableStoreApps'
}
$hp = Join-Path $env:SystemRoot 'System32\drivers\etc\hosts'
$r.hosts = @(try { [IO.File]::ReadAllLines($hp) | Where-Object { $_ -notmatch '^\s*#' -and $_ -match '${HOSTS_RE}' } | Select-Object -First 20 } catch { })
$r.rebootPending = (Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending') -or (Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired')
$d = Get-CimInstance Win32_LogicalDisk -Filter ("DeviceID='" + $env:SystemDrive + "'") -ErrorAction SilentlyContinue
if ($d) { $r.disk = @{ drive = $env:SystemDrive; size = [int64]$d.Size; free = [int64]$d.FreeSpace } }
$r | ConvertTo-Json -Depth 6 -Compress`, 120000);
  try { return JSON.parse(r.stdout.trim()); } catch { return { error: (r.stderr || r.stdout || '').trim().slice(0, 500) || '读取系统信息失败' }; }
}

// 能否连接应用商店服务器，并用服务器时间检查本机时钟（使用和浏览器相同的网络和代理设置）
async function netCheck() {
  const one = async (url) => {
    const t0 = Date.now();
    try {
      const res = await fetchImpl(url, { method: 'HEAD', signal: AbortSignal.timeout(8000), redirect: 'manual' });
      const t1 = Date.now();
      const date = Date.parse(res.headers.get('date') || '');
      // 正数：本机时间快了（秒）。Date 头只精确到秒，取请求的中间时刻比较
      return { url, ok: true, skew: Number.isFinite(date) ? Math.round(((t0 + t1) / 2 - date) / 1000) : null };
    } catch (e) { return { url, ok: false, error: String(e && e.message || e) }; }
  };
  const list = await Promise.all([...STORE_HOSTS, 'https://www.microsoft.com/'].map(one));
  const skews = list.map((x) => x.skew).filter((x) => x != null);
  return { store: list.slice(0, STORE_HOSTS.length), web: list[list.length - 1], skew: skews.length ? skews[0] : null };
}

const arr = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
const gb = (n) => (n / 1024 ** 3).toFixed(1) + ' GB';
const isLoopbackProxy = (p) => p && Number(p.enable) === 1 && /(^|[=;\s])(127\.\d+\.\d+\.\d+|localhost|\[?::1\]?)(:|;|$)/i.test(p.server || '');

// 根据检测信息给出结果和修复建议（纯函数，便于测试）
function analyze(facts, net = {}, { issue = '' } = {}) {
  const checks = [];
  const rec = new Set();
  const avail = new Set(['storeReset', 'flushDns', 'wuReset', 'dism', 'sfc', 'winsock']);
  const add = (status, title, detail = '', extra = {}) => checks.push({ status, title, detail, ...extra });
  const build = Number(facts.build) || 0;
  const svc = Object.fromEntries(arr(facts.services).map((s) => [s.name, s]));

  // ---- 应用商店 ----
  const st = facts.store;
  if (!st) {
    add('fail', '没有找到 Microsoft Store', '应用商店可能被卸载了，或者被精简系统删除了。');
    if (build >= 19044) { rec.add('storeInstall'); avail.add('storeInstall'); }
    avail.delete('storeReset');
  } else {
    avail.add('storeReregister');
    const badDeps = arr(st.deps).filter((d) => d.status && d.status !== 'Ok');
    if (st.status && st.status !== 'Ok') { add('fail', `应用商店的安装包状态异常（${st.status}）`, '安装包损坏或被修改，需要重新注册。'); rec.add('storeReregister'); }
    else if (st.manifest === false) { add('fail', '应用商店的安装文件不完整', '找不到 AppXManifest.xml。'); rec.add('storeReregister'); }
    else add('ok', `Microsoft Store 已安装（${st.version}）`);
    if (badDeps.length) { add('fail', `应用商店依赖的组件异常：${badDeps.map((d) => d.name).join('、')}`, '重新注册时会一并修复。'); rec.add('storeReregister'); }
    if (facts.storeCrashes > 0) { add('warn', `应用商店最近 14 天崩溃了 ${facts.storeCrashes} 次`, '通常是缓存或安装包损坏，重新注册并清除缓存可以解决。'); rec.add('storeReregister'); rec.add('storeReset'); }
  }
  const pol = facts.policy || {};
  if (Number(pol.removeStore) === 1 || Number(pol.removeStoreUser) === 1 || Number(pol.disableApps) === 1) {
    add('fail', '应用商店被组策略禁用了', Number(pol.disableApps) === 1 ? '组策略「禁用所有应用」已启用。' : '组策略「关闭应用商店应用程序」已启用，打开应用商店会提示被管理员阻止。');
    rec.add('storePolicy'); avail.add('storePolicy');
  }

  // ---- 服务 ----
  const disabled = Object.keys(SERVICES).filter((n) => svc[n] && /disabled/i.test(svc[n].start));
  if (disabled.length) {
    add('fail', `这些系统服务被禁用了：${disabled.map((n) => SERVICES[n].name).join('、')}`, '常见于用「禁用 Windows 更新」类工具之后。应用商店下载和更新应用依赖这些服务。');
    rec.add('services'); avail.add('services');
  } else if (Object.keys(svc).length) add('ok', '应用商店和更新依赖的服务都没有被禁用');

  // ---- 网络 ----
  const px = facts.proxy || {};
  if (isLoopbackProxy(px)) {
    if (facts.loopbackExempt) add('ok', `系统代理指向本机（${px.server}），应用商店已允许使用本机代理`);
    else {
      add('fail', `系统代理指向本机（${px.server}），应用商店无法使用`, 'Clash、V2Ray 等代理软件开启「系统代理」后，应用商店这类系统应用默认不能连接本机的代理，会一直转圈、显示「请检查网络连接」或打不开。可以允许应用商店使用本机代理，或者先关闭代理软件的系统代理。');
      rec.add('loopback'); avail.add('loopback');
    }
  } else if (Number(px.enable) === 1 && px.server) add('info', `系统代理：${px.server}`, '应用商店会通过这个代理连接，代理不可用时应用商店也无法联网。');
  const sp = facts.secureProtocols;
  if (sp != null && !(Number(sp) & 0x800)) { add('fail', 'Internet 选项中没有启用 TLS 1.2', '应用商店会提示无法连接（常见错误 0x80072F7D）。'); rec.add('tls'); avail.add('tls'); }
  const hosts = arr(facts.hosts);
  if (hosts.length) {
    add('warn', `hosts 文件中有 ${hosts.length} 条微软服务器的记录`, hosts.slice(0, 5).join('\n') + (hosts.length > 5 ? '\n…' : ''));
    rec.add('hosts'); avail.add('hosts');
  }
  const storeNet = arr(net.store);
  if (storeNet.length) {
    const bad = storeNet.filter((x) => !x.ok);
    if (!bad.length) add('ok', '可以连接应用商店服务器');
    else if (net.web && !net.web.ok) { add('fail', '无法连接微软服务器', '这台电脑可能没有联网，或者代理、DNS 设置有问题。'); rec.add('flushDns'); }
    else { add('fail', '无法连接应用商店服务器', `可以打开 microsoft.com，但连不上应用商店服务器（${bad.map((x) => new URL(x.url).host).join('、')}）。可能是 DNS 或网络屏蔽导致的。`); rec.add('flushDns'); }
  }

  // ---- 系统 ----
  if (net.skew != null && Math.abs(net.skew) > 300) {
    const m = Math.round(Math.abs(net.skew) / 60);
    add('fail', `系统时间${net.skew > 0 ? '快' : '慢'}了约 ${m >= 120 ? Math.round(m / 60) + ' 小时' : m + ' 分钟'}`, '时间不准会导致应用商店、更新和网页的证书校验失败。');
    rec.add('timeSync'); avail.add('timeSync');
  } else if (net.skew != null) add('ok', '系统时间准确');
  else avail.add('timeSync');
  if (facts.rebootPending) add('warn', '有系统更新等待重启', '更新装到一半时，应用商店和更新可能出错。重启电脑后再试。');
  const dk = facts.disk;
  if (dk && dk.size > 0) {
    const pct = dk.free / dk.size;
    if (dk.free < 5 * 1024 ** 3 || pct < 0.05) add('warn', `系统盘 ${dk.drive} 剩余空间不足（剩余 ${gb(dk.free)}）`, '空间不足时应用和更新无法下载安装。可以用「AI 垃圾清理」或 Windows 的「磁盘清理」释放空间。');
    else add('ok', `系统盘 ${dk.drive} 剩余 ${gb(dk.free)}`);
  }

  // ---- 遇到的问题 ----
  const iss = ISSUES.find((x) => x.id === issue);
  if (iss) iss.fixes.forEach((f) => { if (f === 'storeReregister' && !st) return; if (f === 'storeReset' && !st) return; rec.add(f); avail.add(f); });
  for (const f of rec) avail.add(f);
  if (!st) { avail.delete('storeReregister'); rec.delete('storeReregister'); }

  const problems = checks.filter((c) => c.status === 'fail' || c.status === 'warn').length;
  const order = Object.keys(FIXES);
  const fixes = [...avail].filter((id) => FIXES[id]).map((id) => ({ id, ...FIXES[id], recommended: rec.has(id) }))
    .sort((a, b) => (b.recommended - a.recommended) || (!!a.slow - !!b.slow) || (order.indexOf(a.id) - order.indexOf(b.id)));
  if (disabled.length) { const f = fixes.find((x) => x.id === 'services'); if (f) f.desc += `将恢复：${disabled.map((n) => SERVICES[n].name).join('、')}。`; }
  return {
    os: [build >= 22000 ? String(facts.osName || '').replace('Windows 10', 'Windows 11') : facts.osName, facts.displayVersion, build ? `内部版本 ${build}` : ''].filter(Boolean).join(' '),
    checks, fixes, problems,
  };
}

async function diagnose({ issue = '' } = {}) {
  if (!isWin) return { unsupported: true };
  const [facts, net] = await Promise.all([collect(), netCheck().catch(() => ({}))]);
  if (facts.error) return { error: facts.error };
  return analyze(facts, net, { issue });
}

// ---------------- 修复 ----------------
const USER_SNIPPETS = {
  tls: String.raw`$k = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'
$v = (Get-ItemProperty -LiteralPath $k -Name SecureProtocols -ErrorAction SilentlyContinue).SecureProtocols; if ($null -eq $v) { $v = 0 }
New-ItemProperty -LiteralPath $k -Name SecureProtocols -Value ([int]$v -bor 0xA80) -PropertyType DWord -Force | Out-Null`,
  storePolicy: String.raw`Remove-ItemProperty -LiteralPath 'HKCU:\SOFTWARE\Policies\Microsoft\WindowsStore' -Name RemoveWindowsStore -ErrorAction SilentlyContinue`,
  storeReregister: String.raw`Get-Process -Name WinStore.App -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
$pk = Get-AppxPackage -Name Microsoft.WindowsStore | Select-Object -First 1
if (-not $pk) { throw '没有找到应用商店，请改用「重新安装应用商店」' }
foreach ($d in @($pk.Dependencies)) { if ([string]$d.Status -ne 'Ok') { try { Add-AppxPackage -DisableDevelopmentMode -Register (Join-Path $d.InstallLocation 'AppXManifest.xml') -ErrorAction Stop } catch {} } }
Add-AppxPackage -DisableDevelopmentMode -Register (Join-Path $pk.InstallLocation 'AppXManifest.xml') -ErrorAction Stop`,
  storeReset: String.raw`Get-Process -Name WinStore.App -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
$p = Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\wsreset.exe') -WindowStyle Hidden -PassThru
if (-not $p.WaitForExit(180000)) { throw 'wsreset 运行超时' }`,
  storeInstall: String.raw`Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\wsreset.exe') -ArgumentList '-i' -WindowStyle Hidden`,
};
const ADMIN_SNIPPETS = {
  services: String.raw`$bad = @()
foreach ($s in ${Object.entries(SERVICES).map(([n, v]) => `@('${n}', ${v.start})`).join(', ')}) {
  $k = 'HKLM:\SYSTEM\CurrentControlSet\Services\' + $s[0]
  try { if ((Get-ItemProperty -LiteralPath $k -Name Start -ErrorAction Stop).Start -eq 4) { Set-ItemProperty -LiteralPath $k -Name Start -Value $s[1] -Type DWord -ErrorAction Stop } } catch { if (Test-Path -LiteralPath $k) { $bad += $s[0] } }
}
if ($bad.Count) { throw ('无法修改这些服务：' + ($bad -join '、')) }`,
  storePolicy: String.raw`foreach ($n in 'RemoveWindowsStore', 'DisableStoreApps') { Remove-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Policies\Microsoft\WindowsStore' -Name $n -ErrorAction SilentlyContinue }`,
  loopback: String.raw`& CheckNetIsolation.exe LoopbackExempt -a ('-n=' + '${STORE_FAMILY}') | Out-Null
if ($LASTEXITCODE) { throw ('CheckNetIsolation 失败（' + $LASTEXITCODE + '）') }`,
  hosts: String.raw`$hp = Join-Path $env:SystemRoot 'System32\drivers\etc\hosts'
Copy-Item -LiteralPath $hp -Destination ($hp + '.aitools-bak') -Force
# 按 Latin-1 读写，逐字节保留原文件（注释可能是 GBK 或 UTF-8）
$enc = [Text.Encoding]::GetEncoding(28591)
$lines = [IO.File]::ReadAllLines($hp, $enc)
$out = foreach ($l in $lines) { if ($l -notmatch '^\s*#' -and $l -match '${HOSTS_RE}') { '# disabled by AiTools: ' + $l } else { $l } }
[IO.File]::WriteAllLines($hp, [string[]]$out, $enc)
& ipconfig.exe /flushdns | Out-Null`,
  timeSync: String.raw`Set-Service -Name W32Time -StartupType Manual -ErrorAction SilentlyContinue
Start-Service -Name W32Time
& w32tm.exe /resync /force | Out-Null
if ($LASTEXITCODE) {
  & w32tm.exe /config '/manualpeerlist:time.windows.com,0x9 ntp.aliyun.com,0x9' /syncfromflags:manual /update | Out-Null
  Start-Sleep -Seconds 2
  & w32tm.exe /resync /force | Out-Null
  if ($LASTEXITCODE) { throw '时间同步失败，请检查网络后重试' }
}`,
  flushDns: String.raw`& ipconfig.exe /flushdns | Out-Null`,
  winsock: String.raw`& netsh.exe winsock reset | Out-Null
if ($LASTEXITCODE) { throw ('netsh winsock reset 失败（' + $LASTEXITCODE + '）') }`,
  wuReset: String.raw`foreach ($s in 'wuauserv', 'BITS', 'CryptSvc', 'msiserver', 'UsoSvc') { Stop-Service -Name $s -Force -ErrorAction SilentlyContinue }
$t = Get-Date -Format 'yyyyMMddHHmmss'
foreach ($d in (Join-Path $env:SystemRoot 'SoftwareDistribution'), (Join-Path $env:SystemRoot 'System32\catroot2')) {
  if (Test-Path -LiteralPath $d) { Rename-Item -LiteralPath $d -NewName ((Split-Path $d -Leaf) + '.bak' + $t) -ErrorAction Stop }
}
foreach ($s in 'CryptSvc', 'BITS', 'wuauserv') { Start-Service -Name $s -ErrorAction SilentlyContinue }`,
  dism: String.raw`& DISM.exe /Online /Cleanup-Image /RestoreHealth /NoRestart | Out-Null
if ($LASTEXITCODE -and $LASTEXITCODE -ne 3010) { throw ('DISM 失败（错误 ' + $LASTEXITCODE + '），日志在 C:\Windows\Logs\DISM\dism.log') }`,
  sfc: String.raw`& sfc.exe /scannow | Out-Null`,
  enableDump: String.raw`$cc = 'HKLM:\SYSTEM\CurrentControlSet\Control\CrashControl'
Set-ItemProperty -LiteralPath $cc -Name CrashDumpEnabled -Value 7 -Type DWord
$cs = Get-CimInstance Win32_ComputerSystem
if (-not $cs.AutomaticManagedPagefile -and -not @(Get-CimInstance Win32_PageFileSetting -ErrorAction SilentlyContinue).Count) {
  Set-CimInstance -InputObject $cs -Property @{ AutomaticManagedPagefile = $true }
}`,
  chkdsk: String.raw`& chkdsk.exe $env:SystemDrive /scan | Out-Null
if ($LASTEXITCODE -ge 3) {
  & cmd.exe /c ('echo Y| chkdsk ' + $env:SystemDrive + ' /f') | Out-Null
  throw '发现文件系统错误，已安排在下次重启时自动修复，请重启电脑'
}`,
  memDiag: String.raw`Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\mdsched.exe')`,
};
const ADMIN_ORDER = ['services', 'storePolicy', 'hosts', 'loopback', 'timeSync', 'flushDns', 'winsock', 'wuReset', 'enableDump', 'chkdsk', 'dism', 'sfc', 'memDiag'];
const USER_ORDER = ['tls', 'storePolicy', 'storeInstall', 'storeReregister', 'storeReset'];

function buildScript(ids, snippets, order, json) {
  const list = order.filter((id) => ids.includes(id) && snippets[id]);
  return `$ErrorActionPreference = 'Stop'; $done = @(); $failed = @{}\n`
    + list.map((id) => `try {\n${snippets[id]}\n$done += '${id}' } catch { $failed['${id}'] = [string]$_.Exception.Message }`).join('\n')
    + `\n$res = @{ done = @($done); failed = $failed }\n` + (json ? '$res | ConvertTo-Json -Depth 4 -Compress' : '$res');
}

// 返回 { done: [id], failed: { id: 消息 }, canceled?, error? }
async function repair(ids = [], onStep = () => {}) {
  if (!isWin) return { unsupported: true };
  ids = ids.filter((id) => FIXES[id]);
  const done = [], failed = {};
  let canceled = false, error = null;
  const admin = ids.filter((id) => FIXES[id].admin);
  if (admin.length) {
    onStep({ phase: 'admin', slow: admin.some((id) => FIXES[id].slow) });
    const r = await psElevated(buildScript(admin, ADMIN_SNIPPETS, ADMIN_ORDER, false), admin.some((id) => FIXES[id].slow) ? 3 * 3600000 : 900000);
    if (r.canceled) canceled = true;
    else if (r.error) error = r.error;
    else { done.push(...arr(r.done)); Object.assign(failed, r.failed || {}); }
  }
  // 以当前用户执行的修复（storePolicy 两边都有：HKLM 需要管理员，HKCU 在这里）
  const user = ids.filter((id) => USER_SNIPPETS[id] && (!FIXES[id].admin || id === 'storePolicy'));
  if (user.length) {
    onStep({ phase: 'user' });
    const r = await ps(buildScript(user, USER_SNIPPETS, USER_ORDER, true), 600000);
    let res = null;
    try { res = JSON.parse(r.stdout.trim().split(/\r?\n/).pop()); } catch {}
    if (!res) { for (const id of user) if (!FIXES[id].admin) failed[id] = (r.stderr || '').trim() || '执行失败'; } else {
      for (const id of arr(res.done)) if (!FIXES[id].admin) done.push(id);
      for (const [id, m] of Object.entries(res.failed || {})) if (!FIXES[id].admin || !done.includes(id)) failed[id] = m;
    }
  }
  return { done: [...new Set(done)], failed, canceled, error };
}

module.exports = {
  ISSUES: ISSUES.map(({ id, title }) => ({ id, title })), FIXES, supported: () => isWin, analyze, diagnose, repair,
  _test: { buildScript, ADMIN_SNIPPETS, USER_SNIPPETS, ADMIN_ORDER, USER_ORDER, netCheck, isLoopbackProxy,
    setPs: (fn, elevated) => { ps = fn; if (elevated) psElevated = elevated; }, setWin: (v) => { isWin = v; }, setFetch: (f) => { fetchImpl = f; } },
};
