// 共享打印机（\\主机\打印机）故障检测和修复，只用于 Windows
//
// 检测（不需要管理员）：打印服务和网络共享相关服务、主机能否解析和连通（445 / 135 端口）、
//   能否访问主机的共享（net view 的错误代码）、主机上共享了哪些打印机、已连接的共享打印机状态、
//   常见错误代码相关的系统设置（RPC 连接方式、驱动安装限制、来宾访问、SMB 签名等），
//   以及这台电脑自己共享打印机时的防火墙、网络类型。
// 修复：用户勾选后一次执行，需要管理员权限的部分只弹一次 UAC。
// 连接：用当前用户添加共享打印机连接（WScript.Network），失败时返回 Win32 错误代码，界面据此给出修复建议。
const win = require('./winps');

let ps = (...a) => win.ps(...a);
let psElevated = (...a) => win.psElevated(...a);
let isWin = process.platform === 'win32';

const hex = (n) => '0x' + (Number(n) >>> 0).toString(16).padStart(8, '0');

// 用户可以选择遇到的错误代码；也用于解释「连接」失败时的代码
const ERRORS = [
  { code: '0x0000011b', title: '0x0000011b', why: '2021 年 9 月以后的 Windows 更新提高了打印 RPC 的安全要求，主机和这台电脑的设置不一致。', fixes: ['namedPipe'], hostFixes: ['rpcPrivacy'] },
  { code: '0x00000709', title: '0x00000709', why: 'Windows 11 22H2 以后默认通过 RPC over TCP 连接共享打印机，主机的 135 端口不通或主机版本较旧时会失败；「设为默认打印机」失败也是这个代码。', fixes: ['namedPipe', 'defaultPrinter'] },
  { code: '0x00000bcb', title: '0x00000bcb', why: '无法从主机安装打印机驱动：系统默认只允许管理员通过共享安装驱动。也可以先在这台电脑上安装和主机相同型号的驱动。', fixes: ['pointAndPrint', 'spooler'] },
  { code: '0x0000007e', title: '0x0000007e', why: '驱动不兼容或有残留，常见于主机和这台电脑一个是 32 位、一个是 64 位。建议先在这台电脑上安装同型号的 64 位驱动。', fixes: ['spooler', 'pointAndPrint'] },
  { code: '0x00000002', title: '0x00000002', why: '找不到驱动文件，驱动安装不完整。', fixes: ['spooler', 'pointAndPrint'] },
  { code: '0x00000057', title: '0x00000057', why: '驱动参数错误，通常是本机的同名驱动损坏。', fixes: ['spooler'] },
  { code: '0x000003e3', title: '0x000003e3', why: '操作被中止，通常是打印服务异常或队列卡住。', fixes: ['spooler', 'clearQueue'] },
  { code: '0x00000040', title: '0x00000040', why: '网络名不再可用：和主机的连接中断了。', fixes: ['services'] },
  { code: '0x80070035', title: '0x80070035（找不到网络路径）', why: '主机不可达、主机没有开启文件和打印机共享，或者这台电脑阻止了来宾访问。', fixes: ['services'] },
  { code: '0x0000052e', title: '0x0000052e（用户名或密码不正确）', why: '主机要求登录：需要用主机上的账户和密码访问。', fixes: [], openHost: true },
  { code: '0x00000005', title: '0x00000005（拒绝访问）', why: '没有访问主机共享的权限：需要用主机上的账户登录，或者在主机上给这台打印机的共享加上 Everyone 的打印权限。', fixes: [], openHost: true },
  { code: 'stuck', title: '打印任务卡住、删不掉', why: '打印队列里的任务出错后会一直卡住，后面的任务也打印不出来。', fixes: ['clearQueue', 'spooler'] },
];
const errorInfo = (code) => ERRORS.find((e) => e.code === code) || null;
// Win32 错误代码 → 界面上的错误代码
function codeOf(n) {
  if (n == null || n === '') return null;
  const v = Number(n) >>> 0;
  if (v === 53 || v === 0x80070035) return '0x80070035';
  if (v === 1326 || v === 86) return '0x0000052e';
  const h = hex(v);
  if ((v >>> 16) === 0x8007) return hex(v & 0xffff);
  return h;
}

// 修复项。admin：需要管理员权限；risk：会降低安全性，界面上提示；restart：执行后需要重启打印服务
const FIXES = {
  spooler: { title: '重启打印服务', desc: '重新启动 Print Spooler，并设为自动启动。', admin: true },
  clearQueue: { title: '清空卡住的打印任务', desc: '停止打印服务，删除队列里的所有任务文件，再启动打印服务。正在排队的打印任务会被删除。', admin: true },
  namedPipe: { title: '改用命名管道连接共享打印机', desc: '解决 Windows 11 22H2 及以后版本连接共享打印机报 0x0000011b / 0x00000709 的问题（通过 445 端口连接，不再需要 135 端口）。', admin: true, restart: true },
  defaultPrinter: { title: '修复无法设为默认打印机', desc: '关闭「让 Windows 管理默认打印机」，解决设为默认打印机时报 0x00000709。', admin: false },
  pointAndPrint: { title: '允许从主机安装打印机驱动', desc: '允许普通用户连接共享打印机时自动安装主机提供的驱动（解决 0x00000bcb 等驱动错误）。', admin: true, risk: '会放宽 2021 年「PrintNightmare」漏洞修复后的限制，只在信任的内部网络中使用；也可以改为先在这台电脑上安装同型号驱动。' },
  guest: { title: '允许以来宾方式访问共享', desc: '允许不输入密码访问主机的共享，并关闭 SMB 签名要求（Windows 11 24H2 默认阻止来宾访问）。可能需要重启电脑后生效。', admin: true, risk: '会降低文件共享的安全性，只在信任的内部网络中使用。更安全的做法是用主机上的账户和密码登录。' },
  services: { title: '启动网络共享相关服务', desc: '启动「工作站」「服务器」「功能发现资源发布」「功能发现提供程序主机」服务，并设为自动启动。', admin: true },
  firewall: { title: '允许「文件和打印机共享」通过防火墙', desc: '启用 Windows 防火墙中「文件和打印机共享」的入站规则（专用网络和域网络），其他电脑才能连接这台电脑共享的打印机。', admin: true },
  privateNetwork: { title: '把当前网络设为「专用网络」', desc: '「公用网络」下其他电脑无法发现和连接这台电脑的共享。', admin: true, risk: '只在家庭、办公室等信任的网络中这样设置。' },
  rpcPrivacy: { title: '关闭打印 RPC 加密要求（主机）', desc: '在共享打印机的主机上执行：允许旧版本的 Windows 连接（解决其他电脑连接本机共享打印机时报 0x0000011b）。较新的 Windows 更新可能已经不允许关闭，这时请改为在连接的电脑上「改用命名管道连接共享打印机」。', admin: true, restart: true, risk: '会降低打印服务的安全性（CVE-2021-1678），只在其他电脑无法更新时使用。' },
};

// 解析用户输入：\\host\share、\\host、host、host\share、//host/share、smb://host/share
function parseTarget(s) {
  let t = String(s || '').trim().replace(/^smb:/i, '').replace(/\//g, '\\');
  if (!t) return { host: '', share: '' };
  t = t.replace(/^\\+/, '');
  const i = t.indexOf('\\');
  const host = (i < 0 ? t : t.slice(0, i)).trim();
  const share = (i < 0 ? '' : t.slice(i + 1)).replace(/\\+$/, '').trim();
  if (!/^[A-Za-z0-9._-]{1,253}$/.test(host)) return { error: '主机名或 IP 地址不正确。请输入例如 \\\\192.168.1.5\\HP 或 192.168.1.5' };
  if (share && /[\\"]/.test(share)) return { error: '共享打印机名称不正确' };
  return { host, share };
}

const PS_HELPERS = String.raw`
function RegVal($p, $n) { try { $v = (Get-ItemProperty -LiteralPath $p -Name $n -ErrorAction Stop).$n; if ($null -ne $v) { [int64]$v } else { $null } } catch { $null } }
function ErrCode($err) {
  try { $v = $err.Exception.ErrorData.CimInstanceProperties['error_Code'].Value; if ($v) { return [int64]$v } } catch {}
  $e = $err.Exception
  while ($e) { $h = [int64]$e.HResult; if ((($h -shr 16) -band 0xFFFF) -eq 0x8007) { return ($h -band 0xFFFF) }; $e = $e.InnerException }
  $m = [regex]::Match([string]$err.Exception.Message, '0x[0-9A-Fa-f]{8}'); if ($m.Success) { return [Convert]::ToInt64($m.Value.Substring(2), 16) }
  return $null
}`;

// 读取检测需要的信息（不需要管理员）。host 为空时只检查本机
async function collect(host) {
  const r = await ps(`${PS_HELPERS}
$r = @{}
$os = Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion' -ErrorAction SilentlyContinue
$r.build = [int]$os.CurrentBuildNumber; $r.osName = [string]$os.ProductName; $r.displayVersion = [string]$os.DisplayVersion
$r.reg = @{
  namedPipe = RegVal 'HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows NT\\Printers\\RPC' 'RpcUseNamedPipeProtocol'
  privacy = RegVal 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Print' 'RpcAuthnLevelPrivacyEnabled'
  restrictDriver = RegVal 'HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows NT\\Printers\\PointAndPrint' 'RestrictDriverInstallationToAdministrators'
  guest = RegVal 'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\LanmanWorkstation\\Parameters' 'AllowInsecureGuestAuth'
  guestPolicy = RegVal 'HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows\\LanmanWorkstation' 'AllowInsecureGuestAuth'
  signing = RegVal 'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\LanmanWorkstation\\Parameters' 'RequireSecuritySignature'
  legacyDefault = RegVal 'HKCU:\\Software\\Microsoft\\Windows NT\\CurrentVersion\\Windows' 'LegacyDefaultPrinterMode'
}
$r.services = @(Get-Service -Name Spooler,LanmanWorkstation,LanmanServer,FDResPub,fdPHost -ErrorAction SilentlyContinue | ForEach-Object { @{ name = $_.Name; status = [string]$_.Status; start = [string]$_.StartType } })
$r.printers = @(Get-Printer -ErrorAction SilentlyContinue | ForEach-Object { @{ name = $_.Name; type = [string]$_.Type; shared = [bool]$_.Shared; shareName = [string]$_.ShareName; computer = [string]$_.ComputerName; status = [string]$_.PrinterStatus; jobs = [int]$_.JobCount } })
$r.networks = @(Get-NetConnectionProfile -ErrorAction SilentlyContinue | ForEach-Object { @{ name = [string]$_.Name; alias = [string]$_.InterfaceAlias; category = [string]$_.NetworkCategory } })
$fw = @(Get-NetFirewallRule -Group '@FirewallAPI.dll,-28502' -Direction Inbound -ErrorAction SilentlyContinue)
$r.firewall = @{ total = $fw.Count; enabled = @($fw | Where-Object { [string]$_.Enabled -eq 'True' -and [string]$_.Profile -match 'Private|Domain|Any' }).Count }
$h = ${win.psq(host || '')}
if ($h) {
  $x = @{ name = $h; addrs = @(); ports = @{} }
  try { $x.addrs = @([System.Net.Dns]::GetHostAddresses($h) | Where-Object { $_.AddressFamily -eq 'InterNetwork' } | ForEach-Object { $_.IPAddressToString }) } catch { $x.resolveError = $_.Exception.Message }
  if ($x.addrs.Count) {
    foreach ($port in 445, 135) {
      $c = New-Object System.Net.Sockets.TcpClient
      $ok = $false
      try { $ok = $c.ConnectAsync($x.addrs[0], $port).Wait(2500) -and $c.Connected } catch { $ok = $false } finally { $c.Close() }
      $x.ports['p' + $port] = [bool]$ok
    }
  }
  if ($x.ports['p445']) {
    $o = (& net.exe view ('\\\\' + $h) /all 2>&1 | Out-String)
    $x.netViewExit = $LASTEXITCODE
    if ($LASTEXITCODE) {
      $m = [regex]::Match($o, '(?:error|错误)\\D{0,3}(\\d+)')
      if (-not $m.Success) { $m = [regex]::Match($o, '(\\d+)') }
      if ($m.Success) { $x.netViewError = [int64]$m.Groups[1].Value }
    }
  }
  if ($x.ports['p445'] -or $x.ports['p135']) {
    try {
      $x.printers = @(Get-Printer -ComputerName $h -ErrorAction Stop | Where-Object { $_.Shared } | ForEach-Object { @{ name = [string]$_.Name; shareName = [string]$_.ShareName; driver = [string]$_.DriverName; status = [string]$_.PrinterStatus } })
      $x.rpcOk = $true
    } catch { $x.rpcOk = $false; $x.rpcError = [string]$_.Exception.Message; $x.rpcCode = ErrCode $_ }
  }
  $r.host = $x
}
$r | ConvertTo-Json -Depth 6 -Compress`, 120000);
  try { return JSON.parse(r.stdout.trim()); } catch { return { error: (r.stderr || r.stdout || '').trim().slice(0, 500) || '读取系统信息失败' }; }
}

const arr = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
const running = (s) => s && /^running$/i.test(s.status);
const nameOfSvc = { Spooler: '打印服务（Print Spooler）', LanmanWorkstation: '工作站（LanmanWorkstation）', LanmanServer: '服务器（LanmanServer）', FDResPub: '功能发现资源发布（FDResPub）', fdPHost: '功能发现提供程序主机（fdPHost）' };
const STATUS_ZH = { Normal: '正常', Offline: '脱机', Error: '错误', PaperJam: '卡纸', PaperOut: '缺纸', PaperProblem: '纸张问题', Paused: '已暂停', TonerLow: '碳粉不足', NoToner: '没有碳粉', DoorOpen: '机盖打开', NotAvailable: '不可用', UserIntervention: '需要处理', PendingDeletion: '正在删除', Busy: '忙', Printing: '正在打印', Waiting: '等待中', Processing: '处理中', Initializing: '初始化中', WarmingUp: '预热中', OutputBinFull: '出纸盒已满', IOActive: '正在传输', ManualFeed: '需要手动进纸', OutOfMemory: '内存不足', PowerSave: '节能模式', ServerUnknown: '主机未知', Unknown: '未知' };
const statusText = (s) => String(s || '').split(/,\s*/).filter(Boolean).map((x) => STATUS_ZH[x] || x).join('、') || '未知';
const isBadStatus = (s) => /Offline|Error|NotAvailable|ServerUnknown|UserIntervention|PaperJam|NoToner|PaperOut|DoorOpen/i.test(String(s || ''));

// 根据读取的信息给出检测结果和修复建议（纯函数，便于测试）
// facts：collect() 的结果；opts：{ host, share, code }
function analyze(facts, { host = '', share = '', code = '' } = {}) {
  const checks = [];
  const rec = new Set();
  const avail = new Set(['spooler', 'clearQueue']);
  const add = (status, title, detail = '', extra = {}) => checks.push({ status, title, detail, ...extra });
  const build = Number(facts.build) || 0;
  const reg = facts.reg || {};
  const svc = Object.fromEntries(arr(facts.services).map((s) => [s.name, s]));
  const printers = arr(facts.printers);
  const sharedHere = printers.filter((p) => p.shared && p.type !== 'Connection');
  const conns = printers.filter((p) => p.type === 'Connection');
  const err = code ? errorInfo(code) : null;
  const pipeAvail = build >= 22000 && reg.namedPipe !== 1;
  if (pipeAvail) avail.add('namedPipe');

  // ---- 本机服务 ----
  const sp = svc.Spooler;
  if (!sp) add('fail', '没有找到打印服务（Print Spooler）', '系统的打印组件可能被精简或损坏。');
  else if (!running(sp)) { add('fail', '打印服务（Print Spooler）没有运行', sp.start === 'Disabled' ? '打印服务被禁用了，打印机都无法使用。' : '打印服务停止后，所有打印机都无法使用。'); rec.add('spooler'); }
  else add('ok', '打印服务正常运行');
  if (svc.LanmanWorkstation && !running(svc.LanmanWorkstation)) { add('fail', '「工作站」服务没有运行', '这个服务停止后无法访问其他电脑的共享。'); rec.add('services'); avail.add('services'); }

  // ---- 打印队列 ----
  const stuck = printers.filter((p) => p.jobs > 0 && isBadStatus(p.status));
  if (stuck.length) { add('warn', `有打印任务卡在队列中：${stuck.map((p) => p.name).join('、')}`, '打印机出错时任务会一直卡在队列里，后面的任务也打印不出来。'); rec.add('clearQueue'); }

  // ---- 已连接的共享打印机 ----
  for (const p of conns) {
    const bad = isBadStatus(p.status);
    add(bad ? 'warn' : 'ok', `已连接的共享打印机 ${p.name}：${statusText(p.status)}`,
      bad ? '可以点「重新连接」删除这个连接后重新添加；如果主机关机了，请先打开主机。' : '', { reconnect: p.name });
  }

  // ---- 主机 ----
  let hostPrinters = null;
  const hx = facts.host;
  if (host && hx) {
    const ports = hx.ports || {};
    const addrs = arr(hx.addrs);
    if (!addrs.length) {
      add('fail', `找不到主机 ${host}`, '请检查主机名是否正确，或者直接输入主机的 IP 地址（在主机上打开命令提示符运行 ipconfig 查看）。');
    } else if (!ports.p445 && !ports.p135) {
      add('fail', `无法连接到主机 ${host}${addrs[0] !== host ? `（${addrs[0]}）` : ''}`, '主机可能没有开机、和这台电脑不在同一个网络，或者主机的防火墙拦截了「文件和打印机共享」。请在主机上运行 AiTools 的「共享打印机修复」，修复防火墙和网络类型。');
    } else {
      if (!ports.p445) add('fail', '主机的文件共享端口（445）无法连接', '共享打印机需要通过 445 端口连接。请在主机上打开「文件和打印机共享」，并在防火墙中放行（可以在主机上运行 AiTools 修复）。');
      else if (!ports.p135) {
        add('warn', '主机的 RPC 端口（135）无法连接', 'Windows 11 22H2 以后默认通过 135 端口连接共享打印机，端口不通时会报 0x00000709 或 0x0000011b。改用命名管道连接（445 端口）可以解决。');
        if (pipeAvail) rec.add('namedPipe');
      }
      const nv = hx.netViewError;
      if (ports.p445 && hx.netViewExit === 0) add('ok', `可以访问主机 ${host} 的共享`);
      else if (ports.p445 && nv != null) {
        const n = Number(nv) >>> 0;
        if (n === 5) add('fail', '主机拒绝访问（错误 5）', '需要用主机上的账户登录：点「打开主机」，在弹出的窗口中输入主机的用户名和密码，并勾选「记住我的凭据」，然后再检测一次。', { openHost: true });
        else if (n === 1326 || n === 86) add('fail', '用户名或密码不正确', '点「打开主机」，用主机上的账户和密码重新登录，并勾选「记住我的凭据」。', { openHost: true });
        else if (n === 1272 || n === 3227320323 || n === 2148073478) {
          add('fail', n === 1272 ? '这台电脑阻止了来宾访问（错误 1272）' : '主机不支持 SMB 签名，连接被拒绝', '主机的共享不需要密码（来宾访问），但这台电脑的安全策略阻止了这种访问。可以「允许以来宾方式访问共享」，或者在主机上设置账户和密码后用密码登录。', { openHost: true });
          rec.add('guest'); avail.add('guest');
        } else if (n === 53) add('fail', '找不到主机的共享（错误 53）', '主机可能没有开启「文件和打印机共享」，或者「服务器」服务没有运行。');
        else if (n === 67) add('fail', '找不到主机上的共享名（错误 67）');
        else if (n === 1219) add('warn', '已经用另一个账户连接了这台主机（错误 1219）', '在命令提示符中运行 net use * /delete 断开原来的连接后再试。');
        else add('warn', `访问主机的共享失败（错误 ${n}）`);
      }
      if (hx.rpcOk) {
        hostPrinters = arr(hx.printers);
        if (!hostPrinters.length) add('warn', `主机 ${host} 上没有共享的打印机`, '在主机上打开「设置 → 打印机和扫描仪 → 打印机属性 → 共享」，勾选「共享这台打印机」。');
        else {
          add('ok', `主机上有 ${hostPrinters.length} 台共享打印机`);
          if (share && !hostPrinters.some((p) => [p.shareName, p.name].some((n) => String(n || '').toLowerCase() === share.toLowerCase()))) {
            add('warn', `主机上没有名为「${share}」的共享打印机`, `主机共享的打印机：${hostPrinters.map((p) => p.shareName || p.name).join('、')}`);
          }
        }
      } else if (hx.rpcOk === false) {
        const c = codeOf(hx.rpcCode);
        const info = c && errorInfo(c);
        add('warn', `无法读取主机上的打印机${c ? `（${c}）` : ''}`, info ? info.why : (hx.rpcError || ''));
        if (info) info.fixes.forEach((f) => { rec.add(f); avail.add(f); });
        if (Number(hx.rpcCode) === 1722 && pipeAvail) rec.add('namedPipe');
      }
    }
  }

  // ---- 遇到的错误代码 ----
  if (err) {
    add('info', `错误 ${err.title} 的常见原因`, err.why, { openHost: !!err.openHost && !!host });
    err.fixes.forEach((f) => { avail.add(f); rec.add(f); });
  }
  // ---- 系统设置 ----
  if (reg.restrictDriver !== 0) avail.add('pointAndPrint');
  const signingOn = reg.signing === 1;
  if (reg.guest !== 1 || reg.guestPolicy === 0 || signingOn) avail.add('guest');
  if (reg.legacyDefault !== 1) avail.add('defaultPrinter');
  if (code === '0x80070035' && host && facts.host && (facts.host.ports || {}).p445) { rec.add('guest'); avail.add('guest'); }

  // ---- 这台电脑共享的打印机（本机是主机） ----
  if (sharedHere.length) {
    add('info', `这台电脑共享了打印机：${sharedHere.map((p) => p.shareName || p.name).join('、')}`, '下面同时检查了其他电脑连接这台电脑时需要的设置。');
    avail.add('services');
    if (svc.LanmanServer && !running(svc.LanmanServer)) { add('fail', '「服务器」服务没有运行', '这个服务停止后，其他电脑无法连接这台电脑共享的打印机。'); rec.add('services'); }
    if (svc.FDResPub && !running(svc.FDResPub)) { add('warn', '「功能发现资源发布」服务没有运行', '其他电脑在「网络」中看不到这台电脑（直接输入地址仍可以连接）。'); rec.add('services'); }
    const fw = facts.firewall || {};
    if (fw.total > 0 && !fw.enabled) { add('fail', '防火墙没有放行「文件和打印机共享」', '其他电脑连接这台电脑的共享打印机时会被拦截。'); rec.add('firewall'); avail.add('firewall'); }
    const pub = arr(facts.networks).filter((n) => /public/i.test(n.category));
    if (pub.length) { add('warn', `当前网络「${pub.map((n) => n.name || n.alias).join('、')}」是公用网络`, '公用网络下其他电脑可能无法连接这台电脑的共享。'); rec.add('privateNetwork'); avail.add('privateNetwork'); }
    if (reg.privacy !== 0) {
      avail.add('rpcPrivacy');
      if (err && (err.hostFixes || []).includes('rpcPrivacy')) rec.add('rpcPrivacy');
    }
  }

  // 已经设置好的项目不再推荐
  if (reg.namedPipe === 1) { rec.delete('namedPipe'); avail.delete('namedPipe'); }
  if (reg.restrictDriver === 0) { rec.delete('pointAndPrint'); avail.delete('pointAndPrint'); }
  if (reg.legacyDefault === 1) { rec.delete('defaultPrinter'); avail.delete('defaultPrinter'); }
  if (build && build < 22000) rec.delete('namedPipe');
  for (const f of rec) avail.add(f);

  const problems = checks.filter((c) => c.status === 'fail' || c.status === 'warn').length;
  const fixes = [...avail].filter((id) => FIXES[id]).map((id) => ({ id, ...FIXES[id], recommended: rec.has(id) }))
    .sort((a, b) => (b.recommended - a.recommended) || (!!a.risk - !!b.risk));
  return {
    // Windows 11 的 ProductName 仍然是「Windows 10 …」
    os: [build >= 22000 ? String(facts.osName || '').replace('Windows 10', 'Windows 11') : facts.osName, facts.displayVersion, build ? `内部版本 ${build}` : ''].filter(Boolean).join(' '),
    checks, fixes, problems, hostPrinters, host, share,
    connections: conns.map((p) => ({ name: p.name, status: statusText(p.status), bad: isBadStatus(p.status) })),
  };
}

async function diagnose({ target = '', code = '' } = {}) {
  if (!isWin) return { unsupported: true };
  const t = parseTarget(target);
  if (t.error) return { error: t.error };
  const facts = await collect(t.host);
  if (facts.error) return { error: facts.error };
  return analyze(facts, { host: t.host, share: t.share, code });
}

// ---- 修复 ----
const SNIPPETS = {
  namedPipe: String.raw`SetDword 'HKLM:\SOFTWARE\Policies\Microsoft\Windows NT\Printers\RPC' 'RpcUseNamedPipeProtocol' 1
SetDword 'HKLM:\SOFTWARE\Policies\Microsoft\Windows NT\Printers\RPC' 'RpcProtocols' 7
SetDword 'HKLM:\SOFTWARE\Policies\Microsoft\Windows NT\Printers\RPC' 'ForceKerberosForRpc' 0`,
  pointAndPrint: String.raw`SetDword 'HKLM:\SOFTWARE\Policies\Microsoft\Windows NT\Printers\PointAndPrint' 'RestrictDriverInstallationToAdministrators' 0`,
  rpcPrivacy: String.raw`SetDword 'HKLM:\SYSTEM\CurrentControlSet\Control\Print' 'RpcAuthnLevelPrivacyEnabled' 0`,
  guest: String.raw`SetDword 'HKLM:\SYSTEM\CurrentControlSet\Services\LanmanWorkstation\Parameters' 'AllowInsecureGuestAuth' 1
SetDword 'HKLM:\SYSTEM\CurrentControlSet\Services\LanmanWorkstation\Parameters' 'RequireSecuritySignature' 0
SetDword 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\LanmanWorkstation' 'AllowInsecureGuestAuth' 1
try { Set-SmbClientConfiguration -RequireSecuritySignature $false -Force -ErrorAction Stop } catch {}
try { Set-SmbClientConfiguration -EnableInsecureGuestLogons $true -Force -ErrorAction Stop } catch {}`,
  services: String.raw`foreach ($n in 'LanmanWorkstation','LanmanServer','FDResPub','fdPHost') {
  $s = Get-Service -Name $n -ErrorAction SilentlyContinue
  if ($s) { Set-Service -Name $n -StartupType Automatic -ErrorAction Stop; if ($s.Status -ne 'Running') { Start-Service -Name $n -ErrorAction Stop } }
}`,
  firewall: String.raw`$rules = @(Get-NetFirewallRule -Group '@FirewallAPI.dll,-28502' -ErrorAction Stop | Where-Object { [string]$_.Profile -match 'Private|Domain|Any' })
if (-not $rules.Count) { throw '没有找到「文件和打印机共享」的防火墙规则' }
$rules | Enable-NetFirewallRule -ErrorAction Stop`,
  privateNetwork: String.raw`Get-NetConnectionProfile -ErrorAction Stop | Where-Object { [string]$_.NetworkCategory -eq 'Public' } | Set-NetConnectionProfile -NetworkCategory Private -ErrorAction Stop`,
  clearQueue: String.raw`Stop-Service -Name Spooler -Force -ErrorAction Stop
Get-ChildItem -LiteralPath (Join-Path $env:SystemRoot 'System32\spool\PRINTERS') -File -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
Set-Service -Name Spooler -StartupType Automatic -ErrorAction SilentlyContinue
Start-Service -Name Spooler -ErrorAction Stop`,
  spooler: String.raw`Set-Service -Name Spooler -StartupType Automatic -ErrorAction Stop
Restart-Service -Name Spooler -Force -ErrorAction Stop`,
};
const ORDER = ['namedPipe', 'pointAndPrint', 'rpcPrivacy', 'guest', 'services', 'firewall', 'privateNetwork', 'clearQueue', 'spooler'];

function repairScript(ids) {
  const list = ORDER.filter((id) => ids.includes(id));
  const needRestart = list.some((id) => FIXES[id].restart) && !list.includes('spooler') && !list.includes('clearQueue');
  return String.raw`$ErrorActionPreference = 'Stop'; $done = @(); $failed = @{}
function SetDword($p, $n, $v) { if (-not (Test-Path -LiteralPath $p)) { New-Item -Path $p -Force -ErrorAction Stop | Out-Null }; New-ItemProperty -LiteralPath $p -Name $n -Value $v -PropertyType DWord -Force -ErrorAction Stop | Out-Null }
` + list.map((id) => `try {\n${SNIPPETS[id]}\n$done += '${id}' } catch { $failed['${id}'] = $_.Exception.Message }`).join('\n')
    + (needRestart ? `\ntry { Restart-Service -Name Spooler -Force -ErrorAction Stop } catch { $failed['restart'] = $_.Exception.Message }` : '')
    + `\n@{ done = @($done); failed = $failed }`;
}

// ids：要执行的修复项。返回 { done: [id], failed: { id: 消息 } } 或 { canceled } / { error }
async function repair(ids = []) {
  if (!isWin) return { unsupported: true };
  ids = ids.filter((id) => FIXES[id]);
  const done = [], failed = {};
  if (ids.includes('defaultPrinter')) {
    const r = await ps(String.raw`try { New-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows NT\CurrentVersion\Windows' -Name LegacyDefaultPrinterMode -Value 1 -PropertyType DWord -Force -ErrorAction Stop | Out-Null; 'ok' } catch { 'error:' + $_.Exception.Message }`, 30000);
    const line = r.stdout.trim();
    if (line === 'ok') done.push('defaultPrinter'); else failed.defaultPrinter = line.replace(/^error:/, '') || r.stderr.trim() || '设置失败';
  }
  const admin = ids.filter((id) => FIXES[id].admin);
  if (admin.length) {
    const r = await psElevated(repairScript(admin));
    if (r.canceled) return done.length ? { done, failed, canceled: true } : { canceled: true };
    if (r.error) return { error: r.error, done, failed };
    done.push(...arr(r.done));
    Object.assign(failed, r.failed || {});
  }
  return { done, failed };
}

// ---- 连接 ----
// 用当前用户添加共享打印机连接；失败时返回 { error, code }
async function connect(target) {
  if (!isWin) return { unsupported: true };
  const t = parseTarget(target);
  if (t.error) return { error: t.error };
  if (!t.share) return { error: '请输入完整的共享打印机地址，例如 \\\\192.168.1.5\\HP' };
  const path = `\\\\${t.host}\\${t.share}`;
  return runConnect(path, '');
}
// 删除已有的连接后重新添加
async function reconnect(name) {
  if (!isWin) return { unsupported: true };
  const m = String(name || '').match(/^\\\\([^\\]+)\\(.+)$/);
  if (!m) return { error: '这不是共享打印机连接' };
  const t = parseTarget(name);
  if (t.error) return { error: t.error };
  return runConnect(`\\\\${t.host}\\${t.share}`, name);
}
async function runConnect(path, removeFirst) {
  const r = await ps(`${PS_HELPERS}
$path = ${win.psq(path)}; $old = ${win.psq(removeFirst || '')}
if ($old) { try { Remove-Printer -Name $old -ErrorAction Stop } catch { try { (New-Object -ComObject WScript.Network).RemovePrinterConnection($old, $true, $true) } catch {} } }
try { (New-Object -ComObject WScript.Network).AddWindowsPrinterConnection($path) | Out-Null; @{ ok = $true } | ConvertTo-Json -Compress }
catch { @{ ok = $false; code = (ErrCode $_); message = [string]$_.Exception.Message } | ConvertTo-Json -Compress }`, 300000);
  let res;
  try { res = JSON.parse(r.stdout.trim().split(/\r?\n/).pop()); } catch { return { error: (r.stderr || '').trim() || '连接失败' }; }
  if (res.ok) return { ok: true, name: path };
  const code = codeOf(res.code);
  const info = code && errorInfo(code);
  return { error: String(res.message || '连接失败').trim(), code, why: info ? info.why : '', fixes: info ? info.fixes : [] };
}

// 在资源管理器中打开 \\host，让用户输入主机的账户和密码
function openHost(target) {
  if (!isWin) return { unsupported: true };
  const t = parseTarget(target);
  if (t.error || !t.host) return { error: t.error || '请先输入主机地址' };
  require('child_process').spawn('explorer.exe', [`\\\\${t.host}`], { detached: true, stdio: 'ignore' }).unref();
  return { ok: true };
}

module.exports = {
  ERRORS: ERRORS.map(({ code, title }) => ({ code, title })), FIXES, supported: () => isWin, parseTarget, analyze, diagnose, repair, connect, reconnect, openHost,
  _test: { codeOf, repairScript, setPs: (fn, elevated) => { ps = fn; if (elevated) psElevated = elevated; }, setWin: (v) => { isWin = v; } },
};
