// 蓝屏诊断（Windows）
//
// 读取（不需要管理员）：
//   系统日志中的蓝屏记录（BugCheck 1001：错误代码、参数、转储文件）、Kernel-Power 41（意外重启，
//   带错误代码的是蓝屏，不带的是死机或断电）、WHEA 硬件错误、硬盘和文件系统错误、Windows 内存诊断的结果、
//   最近安装的驱动、转储设置和虚拟内存、Minidump 文件
// 分析：按错误代码解释原因并归类（显卡、驱动、内存、硬盘、系统文件、硬件），结合硬件 / 硬盘错误给出建议和修复项
// 深度分析：电脑上有 WinDbg（cdb.exe）时，以管理员身份对转储文件运行 !analyze -v，找出导致蓝屏的驱动
// 导出：把转储文件和诊断结果复制到桌面的文件夹，便于发给技术人员
const os = require('os');
const fs = require('fs');
const path = require('path');
const win = require('./winps');
const sysfix = require('./sysfix');

let ps = (...a) => win.ps(...a);
let psElevated = (...a) => win.psElevated(...a);
let isWin = process.platform === 'win32';

// 常见蓝屏代码。cat：gpu 显卡 / driver 驱动 / memory 内存 / disk 硬盘 / system 系统文件 / hardware 硬件 / power 电源和睡眠 / net 网络
const BUGCHECKS = {
  0x0A: ['IRQL_NOT_LESS_OR_EQUAL', 'driver', '驱动程序访问了不该访问的内存，常见原因是驱动有问题，少数是内存故障。'],
  0x19: ['BAD_POOL_HEADER', 'driver', '内核内存池被破坏，通常是驱动程序的问题，也可能是内存故障。'],
  0x1A: ['MEMORY_MANAGEMENT', 'memory', '内存管理出错，常见原因是内存条故障、超频不稳定，也可能是驱动问题。'],
  0x1E: ['KMODE_EXCEPTION_NOT_HANDLED', 'driver', '内核模式程序（通常是驱动）出现了未处理的异常。'],
  0x24: ['NTFS_FILE_SYSTEM', 'disk', 'NTFS 文件系统出错，常见原因是硬盘有坏道或文件系统损坏。'],
  0x2E: ['DATA_BUS_ERROR', 'memory', '数据总线错误，通常是内存故障。'],
  0x3B: ['SYSTEM_SERVICE_EXCEPTION', 'driver', '系统服务执行时出现异常，常见于显卡驱动、杀毒软件或其他驱动的问题。'],
  0x4E: ['PFN_LIST_CORRUPT', 'memory', '内存页表被破坏，常见原因是内存条故障或驱动问题。'],
  0x50: ['PAGE_FAULT_IN_NONPAGED_AREA', 'memory', '访问了无效的内存地址，常见原因是内存故障、驱动问题或杀毒软件。'],
  0x7A: ['KERNEL_DATA_INPAGE_ERROR', 'disk', '无法从硬盘读取需要的数据，常见原因是硬盘坏道、数据线或接口接触不良。'],
  0x7B: ['INACCESSIBLE_BOOT_DEVICE', 'disk', '启动时无法访问系统盘，常见原因是硬盘故障、BIOS 中的硬盘模式（AHCI/RAID）被改动或存储驱动问题。'],
  0x7E: ['SYSTEM_THREAD_EXCEPTION_NOT_HANDLED', 'driver', '系统线程出现未处理的异常，通常是驱动程序的问题。'],
  0x7F: ['UNEXPECTED_KERNEL_MODE_TRAP', 'hardware', 'CPU 出现了内核无法处理的错误，常见原因是硬件故障、内存故障或超频不稳定。'],
  0x80: ['NMI_HARDWARE_FAILURE', 'hardware', '硬件发出了不可屏蔽的错误信号，通常是硬件故障。'],
  0x9C: ['MACHINE_CHECK_EXCEPTION', 'hardware', 'CPU 检测到硬件错误，常见原因是 CPU、主板、电源问题或超频。'],
  0x9F: ['DRIVER_POWER_STATE_FAILURE', 'power', '驱动程序在睡眠、唤醒或关机时没有及时响应，常见于显卡、网卡、USB 设备的驱动。'],
  0xA0: ['INTERNAL_POWER_ERROR', 'power', '电源管理出错，常见于睡眠、休眠时。'],
  0xBE: ['ATTEMPTED_WRITE_TO_READONLY_MEMORY', 'driver', '驱动程序试图写入只读内存。'],
  0xC2: ['BAD_POOL_CALLER', 'driver', '驱动程序错误地使用了内核内存池。'],
  0xC4: ['DRIVER_VERIFIER_DETECTED_VIOLATION', 'driver', '驱动程序验证器发现了有问题的驱动。如果你没有主动开启验证器，请运行 verifier /reset 关闭它。'],
  0xC5: ['DRIVER_CORRUPTED_EXPOOL', 'driver', '驱动程序破坏了内核内存池。'],
  0xD1: ['DRIVER_IRQL_NOT_LESS_OR_EQUAL', 'driver', '驱动程序访问了不该访问的内存，常见于网卡、无线网卡、VPN 和杀毒软件的驱动。'],
  0xD5: ['DRIVER_PAGE_FAULT_IN_FREED_SPECIAL_POOL', 'driver', '驱动程序访问了已经释放的内存。'],
  0xEA: ['THREAD_STUCK_IN_DEVICE_DRIVER', 'gpu', '显卡驱动卡住了，常见原因是显卡驱动问题、显卡过热或供电不足。'],
  0xEF: ['CRITICAL_PROCESS_DIED', 'system', '关键的系统进程意外退出，常见原因是系统文件损坏、硬盘问题或安全软件误杀。'],
  0xF4: ['CRITICAL_OBJECT_TERMINATION', 'disk', '关键的系统进程被终止，常见原因是硬盘故障或系统文件损坏。'],
  0xFC: ['ATTEMPTED_EXECUTE_OF_NOEXECUTE_MEMORY', 'driver', '驱动程序试图执行不可执行的内存。'],
  0x101: ['CLOCK_WATCHDOG_TIMEOUT', 'hardware', 'CPU 核心长时间没有响应，常见原因是 CPU 超频或降压不稳定、BIOS 过旧、CPU 或主板故障。'],
  0x109: ['CRITICAL_STRUCTURE_CORRUPTION', 'driver', '内核关键数据被修改，常见于游戏反作弊、破解补丁、虚拟化软件的驱动，或内存故障。'],
  0x10E: ['VIDEO_MEMORY_MANAGEMENT_INTERNAL', 'gpu', '显卡显存管理出错，通常是显卡驱动问题。'],
  0x113: ['VIDEO_DXGKRNL_FATAL_ERROR', 'gpu', 'DirectX 图形内核出错，通常是显卡驱动问题。'],
  0x116: ['VIDEO_TDR_FAILURE', 'gpu', '显卡长时间没有响应，重置失败。常见原因是显卡驱动问题、显卡过热、超频或供电不足。'],
  0x117: ['VIDEO_TDR_TIMEOUT_DETECTED', 'gpu', '显卡长时间没有响应，常见原因是显卡驱动问题、过热或超频。'],
  0x119: ['VIDEO_SCHEDULER_INTERNAL_ERROR', 'gpu', '显卡任务调度出错，通常是显卡驱动问题。'],
  0x124: ['WHEA_UNCORRECTABLE_ERROR', 'hardware', '硬件报告了无法纠正的错误，常见原因是 CPU / 内存超频、温度过高、电源供电不足或硬件故障。'],
  0x127: ['PAGE_NOT_ZERO', 'memory', '内存页数据异常，通常是内存故障。'],
  0x133: ['DPC_WATCHDOG_VIOLATION', 'driver', '驱动程序占用 CPU 时间过长，常见于硬盘（特别是固态硬盘固件）、存储控制器驱动或其他驱动。'],
  0x139: ['KERNEL_SECURITY_CHECK_FAILURE', 'driver', '内核检测到数据被破坏，常见原因是驱动程序问题，少数是内存故障。'],
  0x13A: ['KERNEL_MODE_HEAP_CORRUPTION', 'driver', '内核堆被破坏，通常是驱动程序的问题（常见于显卡驱动）。'],
  0x141: ['VIDEO_ENGINE_TIMEOUT_DETECTED', 'gpu', '显卡引擎超时没有响应，常见原因是显卡驱动问题。'],
  0x154: ['UNEXPECTED_STORE_EXCEPTION', 'disk', '内存压缩存储出错，常见原因是硬盘问题或杀毒软件。'],
  0x15F: ['CONNECTED_STANDBY_WATCHDOG_TIMEOUT_LIVEDUMP', 'power', '睡眠时有驱动没有及时响应。'],
  0x18B: ['SECURE_KERNEL_ERROR', 'driver', '安全内核出错，常见于虚拟化、内核隔离与不兼容的驱动。'],
  0x1C8: ['MANUALLY_INITIATED_POWER_BUTTON_HOLD', 'power', '长按电源键强制重启触发的记录，通常说明电脑之前卡死了。'],
  0xC000021A: ['STATUS_SYSTEM_PROCESS_TERMINATED', 'system', '关键的系统进程出错，常见原因是系统文件损坏或更新失败。'],
};
// 0x1000007E 等是同一代码带参数的变体
const bugcheckInfo = (code) => BUGCHECKS[code] || BUGCHECKS[code & 0xFFFF] || (code >= 0x10000000 && code < 0x20000000 ? BUGCHECKS[code - 0x10000000] : null);
const hex8 = (n) => '0x' + (Number(n) >>> 0).toString(16).toUpperCase().padStart(8, '0');

const CATS = {
  gpu: { title: '显卡驱动或显卡', advice: ['到显卡厂商官网（NVIDIA、AMD、Intel）下载最新驱动；如果是更新驱动后开始蓝屏，在设备管理器中回滚驱动', '可以先用 DDU 等工具彻底卸载旧驱动再安装新驱动', '如果显卡超频过，恢复默认频率；检查显卡温度和机箱散热', '台式机检查显卡的供电线是否插好、电源功率是否足够'] },
  driver: { title: '驱动程序', advice: ['更新或回滚最近安装、更新过的驱动（尤其是显卡、网卡、声卡、主板芯片组驱动）', '暂时卸载杀毒软件、游戏加速器、VPN、虚拟光驱、游戏反作弊等会安装内核驱动的软件，看是否还蓝屏', '用「深度分析」找出导致蓝屏的具体驱动'] },
  memory: { title: '内存', advice: ['运行 Windows 内存诊断检查内存', '如果开启了 XMP / EXPO 或内存超频，先关闭再观察', '台式机可以把内存条拔下来清理金手指后重新插好，或者逐条测试'] },
  disk: { title: '硬盘', advice: ['检查硬盘错误（chkdsk），并用硬盘检测工具查看健康状况', '到硬盘厂商官网更新固态硬盘固件', '台式机检查硬盘数据线和电源线；尽快备份重要文件'] },
  system: { title: '系统文件', advice: ['运行 DISM 和 SFC 修复系统文件', '如果是装了某个更新后开始蓝屏，可以在「设置 → Windows 更新 → 更新历史记录 → 卸载更新」中卸载它'] },
  hardware: { title: '硬件（CPU、主板、电源、散热）', advice: ['如果超频或降压过，恢复 BIOS 默认设置', '检查 CPU 和显卡温度，清理灰尘、检查风扇', '更新主板 BIOS', '电源老化或功率不足也会导致这类错误'] },
  power: { title: '睡眠、唤醒和电源管理', advice: ['更新显卡、网卡、USB 和芯片组驱动', '在设备管理器中对网卡、USB 设备取消勾选「允许计算机关闭此设备以节约电源」', '暂时关闭「快速启动」（控制面板 → 电源选项 → 选择电源按钮的功能）'] },
};

// 深度分析找到的驱动 → 说明
const DRIVERS = [
  [/^nvlddmkm|^nvhda|^nvvad/i, 'NVIDIA 显卡驱动', 'gpu'],
  [/^(atikmdag|atikmpag|amdkmdag|amdkmpfd|amdwddmg)/i, 'AMD 显卡驱动', 'gpu'],
  [/^(igdkmd|igdkmdn|igdkmdnd|igfx)/i, 'Intel 核显驱动', 'gpu'],
  [/^(dxgkrnl|dxgmms|watchdog)/i, 'Windows 图形内核（通常由显卡驱动引起）', 'gpu'],
  [/^(rt640x64|rt68cx21|rtwlan|rtkvhd|rtux64w10|rtl8|rtwlane)/i, 'Realtek 网卡或声卡驱动', 'driver'],
  [/^(netwtw|netwbw|e1d|e1r|e2f)/i, 'Intel 网卡驱动', 'driver'],
  [/^(bcmwl|bcm)/i, 'Broadcom 网卡驱动', 'driver'],
  [/^(athw|qcamain|qca)/i, 'Qualcomm / Atheros 无线网卡驱动', 'driver'],
  [/^(tcpip|ndis|netio|afd|fwpkclnt)/i, 'Windows 网络组件（通常由网卡、VPN、加速器或杀毒软件的驱动引起）', 'driver'],
  [/^(storahci|stornvme|storport|iastor|iastora|iastorac|nvme|ataport|classpnp|disk)\.sys/i, '硬盘或存储控制器驱动', 'disk'],
  [/^ntfs\.sys/i, 'NTFS 文件系统（常见于硬盘问题）', 'disk'],
  [/^(vgk|vgc)\.sys/i, 'Valorant Vanguard 反作弊', 'driver'],
  [/^(easyanticheat|eac)/i, 'EasyAntiCheat 反作弊', 'driver'],
  [/^bedaisy/i, 'BattlEye 反作弊', 'driver'],
  [/^(ace-base|ace-game|acebase|tessafe|tp|ts.*flt|tsfltmgr|tsksp|qmudisk|qqprotect)/i, '腾讯游戏反作弊或腾讯安全组件', 'driver'],
  [/^(360|bapidrv|hookport)/i, '360 安全软件', 'driver'],
  [/^(sysdiag|hrwfpdrv|hrdevmon|hrfwdrv)/i, '火绒安全软件', 'driver'],
  [/^(klif|kneps|klflt)/i, '卡巴斯基安全软件', 'driver'],
  [/^(aswsp|aswsnx|aswarpot|avgsp)/i, 'Avast / AVG 安全软件', 'driver'],
  [/^(wintun|tap0901|tapwindows|wireguard|ovpn|npcap|vmnetadapter)/i, 'VPN、加速器或虚拟网卡', 'driver'],
  [/^(vbox|vmx86|vmci|vmmemctl|hvservice)/i, '虚拟机软件', 'driver'],
  [/^(win32k|win32kbase|win32kfull)/i, 'Windows 图形子系统（常见于显卡驱动或系统文件问题）', 'gpu'],
  [/^(memory_corruption|hardware|hardware_ram)/i, '内存或硬件故障', 'memory'],
  [/^(ntoskrnl|ntkrnlmp|hal)\.?/i, 'Windows 内核（只定位到内核，通常是硬件、内存或其他驱动的问题）', 'hardware'],
  [/^(acpi|intelppm|amdppm|pci)\.sys/i, '主板 / 电源管理驱动（更新芯片组驱动和 BIOS）', 'hardware'],
  [/^(usbxhci|ucx01000|usbhub3|usbport|usbccgp)/i, 'USB 控制器或 USB 设备', 'power'],
  [/^(hdaudbus|portcls|ks\.sys|ksthunk)/i, '声卡驱动', 'driver'],
];
function driverInfo(name) {
  if (!name) return null;
  const n = String(name).trim();
  for (const [re, who, cat] of DRIVERS) if (re.test(n)) return { name: n, who, cat };
  return { name: n, who: '第三方驱动', cat: 'driver' };
}

// ---------------- 读取 ----------------
async function collect() {
  const r = await ps(String.raw`
function Ev($f, $max) { try { @(Get-WinEvent -FilterHashtable $f -MaxEvents $max -ErrorAction Stop) } catch { @() } }
function EvData($e) { $h = @{}; try { foreach ($d in ([xml]$e.ToXml()).Event.EventData.Data) { $h[[string]$d.Name] = [string]$d.'#text' } } catch {}; $h }
$r = @{}
$os = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion' -ErrorAction SilentlyContinue
$r.build = [int]$os.CurrentBuildNumber; $r.osName = [string]$os.ProductName; $r.displayVersion = [string]$os.DisplayVersion
$since = (Get-Date).AddDays(-60)
$r.bugchecks = @(Ev @{ LogName = 'System'; Id = 1001; StartTime = $since } 100 | Where-Object { $_.ProviderName -match 'SystemErrorReporting|BugCheck' } | ForEach-Object {
  @{ time = $_.TimeCreated.ToString('o'); text = [string]$_.Properties[0].Value; dump = [string]$_.Properties[1].Value } })
$r.power41 = @(Ev @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-Kernel-Power'; Id = 41; StartTime = $since } 200 | ForEach-Object {
  $d = EvData $_; @{ time = $_.TimeCreated.ToString('o'); code = [string]$d['BugcheckCode']; p1 = [string]$d['BugcheckParameter1']; p2 = [string]$d['BugcheckParameter2']; p3 = [string]$d['BugcheckParameter3']; p4 = [string]$d['BugcheckParameter4']; sleep = [string]$d['SleepInProgress'] } })
$r.whea = @(Ev @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-WHEA-Logger'; StartTime = $since } 500 | ForEach-Object { @{ id = $_.Id; level = [int]$_.Level; time = $_.TimeCreated.ToString('o') } })
$r.diskEvents = @(Ev @{ LogName = 'System'; Level = 1, 2, 3; StartTime = $since } 3000 | Where-Object {
  ($_.ProviderName -eq 'disk' -and $_.Id -in 7, 11, 51, 153) -or ($_.ProviderName -eq 'Ntfs' -and $_.Id -in 55, 98) -or ($_.ProviderName -match '^(storahci|stornvme|iaStor\w*|nvme\w*)$' -and $_.Id -eq 129) } | ForEach-Object { @{ provider = $_.ProviderName; id = $_.Id; time = $_.TimeCreated.ToString('o') } })
$md = @(Ev @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-MemoryDiagnostics-Results' } 1)
if ($md.Count) { $r.memDiag = @{ time = $md[0].TimeCreated.ToString('o'); level = [int]$md[0].Level; id = $md[0].Id } }
$r.drivers = @(Ev @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-UserPnp'; Id = 20001; StartTime = $since } 60 | ForEach-Object {
  $m = [string]$_.Message
  $inf = [regex]::Match($m, '[\w.-]+\.inf', 'IgnoreCase').Value
  $dev = [regex]::Match($m, '(?:PCI|USB|HDAUDIO|ACPI|SWD|BTHENUM|HID|DISPLAY|ROOT|SCSI|STORAGE)\\[^\s,，。）)]+', 'IgnoreCase').Value
  $name = ''
  if ($dev) { try { $name = [string](Get-PnpDevice -InstanceId $dev -ErrorAction Stop).FriendlyName } catch {} }
  @{ time = $_.TimeCreated.ToString('o'); inf = $inf; device = $dev; name = $name } })
$cc = Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\CrashControl' -ErrorAction SilentlyContinue
$cs = Get-CimInstance Win32_ComputerSystem -ErrorAction SilentlyContinue
$r.dumpCfg = @{ enabled = $cc.CrashDumpEnabled; minidumpDir = [string]$cc.MinidumpDir; autoReboot = $cc.AutoReboot
  autoPagefile = [bool]$cs.AutomaticManagedPagefile; pagefiles = @(Get-CimInstance Win32_PageFileUsage -ErrorAction SilentlyContinue).Count }
$mdDir = Join-Path $env:SystemRoot 'Minidump'
try { $r.minidumps = @(Get-ChildItem -LiteralPath $mdDir -Filter *.dmp -ErrorAction Stop | Sort-Object LastWriteTime -Descending | ForEach-Object { @{ path = $_.FullName; size = $_.Length; time = $_.LastWriteTime.ToString('o') } }) }
catch { $r.minidumps = @(); $r.minidumpDenied = [bool](Test-Path -LiteralPath $mdDir -ErrorAction SilentlyContinue) -or ($_.Exception -is [UnauthorizedAccessException]) }
$cdb = @()
foreach ($b in ${'$'}{env:ProgramFiles(x86)}, $env:ProgramFiles) { if ($b) { $cdb += Join-Path $b 'Windows Kits\10\Debuggers\x64\cdb.exe' } }
$wd = Get-AppxPackage -Name Microsoft.WinDbg -ErrorAction SilentlyContinue | Select-Object -First 1
if ($wd) { $cdb = @((Join-Path $wd.InstallLocation 'amd64\cdb.exe'), (Join-Path $wd.InstallLocation 'arm64\cdb.exe')) + $cdb }
$r.cdb = @($cdb | Where-Object { Test-Path -LiteralPath $_ -ErrorAction SilentlyContinue } | Select-Object -First 1)[0]
$r | ConvertTo-Json -Depth 6 -Compress`, 180000);
  try { return JSON.parse(r.stdout.trim()); } catch { return { error: (r.stderr || r.stdout || '').trim().slice(0, 500) || '读取系统日志失败' }; }
}

const arr = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
// "0x0000009f (0x0000000000000003, 0xffff..., ...)" → { code, params }
function parseBugcheckText(s) {
  const m = String(s || '').match(/0x([0-9a-f]+)\s*\(([^)]*)\)/i);
  if (!m) return null;
  return { code: parseInt(m[1], 16), params: m[2].split(',').map((x) => x.trim()).filter(Boolean) };
}
const toCode = (s) => { const t = String(s || '').trim(); if (!t) return 0; const n = /^0x/i.test(t) ? parseInt(t, 16) : Number(t); return Number.isFinite(n) ? n >>> 0 : 0; };

// 深度分析的结果（按转储文件路径 + 修改时间缓存），重新诊断时合并进来
const deepCache = new Map();
const dumpKey = (d) => `${String(d.path || '').toLowerCase()}|${d.time || ''}`;

// 根据读取的信息给出结果（纯函数，便于测试）
function analyze(facts, deep = deepCache) {
  // ---- 蓝屏记录：以 1001 为主，Kernel-Power 41 补充没有 1001 的那次 ----
  const crashes = [];
  for (const b of arr(facts.bugchecks)) {
    const p = parseBugcheckText(b.text);
    if (!p) continue;
    crashes.push({ time: b.time, code: p.code, params: p.params, dump: b.dump || '' });
  }
  let unexpected = 0, unexpectedSleep = 0;
  for (const e of arr(facts.power41)) {
    const code = toCode(e.code);
    if (!code) { unexpected++; if (e.sleep === 'true' || e.sleep === '1') unexpectedSleep++; continue; }
    const t = Date.parse(e.time);
    if (crashes.some((c) => c.code === code && Math.abs(Date.parse(c.time) - t) < 15 * 60000)) continue;
    crashes.push({ time: e.time, code, params: [e.p1, e.p2, e.p3, e.p4].filter(Boolean), dump: '' });
  }
  crashes.sort((a, b) => Date.parse(b.time) - Date.parse(a.time));

  // ---- 转储文件 ----
  const dumps = arr(facts.minidumps);
  const deepFor = (c) => {
    const near = dumps.find((d) => Math.abs(Date.parse(d.time) - Date.parse(c.time)) < 30 * 60000)
      || (c.dump ? { path: c.dump, time: '' } : null);
    if (!near) return null;
    for (const [k, v] of deep) if (k.startsWith(String(near.path).toLowerCase() + '|')) return v;
    return null;
  };
  const list = crashes.map((c) => {
    const info = bugcheckInfo(c.code);
    const dr = deepFor(c);
    const drv = dr && driverInfo(dr.image || dr.module);
    return {
      time: c.time, code: hex8(c.code), name: info ? info[0] : (dr && dr.bugcheckStr) || '未知错误',
      cat: (drv && drv.cat !== 'hardware' && drv.cat) || (info ? info[1] : 'driver'), cause: info ? info[2] : '这个错误代码不常见，可以用「深度分析」查看导致蓝屏的驱动。',
      params: c.params, dump: c.dump && !/^\s*$/.test(c.dump) ? path.win32.basename(c.dump) : '',
      driver: drv ? { ...drv, bucket: dr.bucket || '', process: dr.process || '' } : null,
    };
  });

  // ---- 其他检查 ----
  const checks = [];
  const add = (status, title, detail = '') => checks.push({ status, title, detail });
  const rec = new Set();
  const cats = new Map();
  const vote = (cat, n = 1) => cats.set(cat, (cats.get(cat) || 0) + n);
  for (const c of list) vote(c.cat, 2);

  if (unexpected) {
    add('warn', `最近 60 天有 ${unexpected} 次意外关机或重启（没有蓝屏代码）`, (unexpectedSleep ? `其中 ${unexpectedSleep} 次发生在睡眠时。` : '') + '通常是死机后被强制重启、断电，或者电源、散热问题导致的自动重启；也可能是蓝屏时没来得及写入记录。');
    vote('hardware', 1); if (unexpectedSleep) vote('power', 1);
  }
  const whea = arr(facts.whea);
  const wheaFatal = whea.filter((w) => w.level <= 2).length, wheaWarn = whea.length - wheaFatal;
  if (whea.length) {
    const memHits = whea.filter((w) => w.id === 47).length;
    add(wheaFatal ? 'fail' : 'warn', `系统记录了 ${whea.length} 次硬件错误（WHEA）`, `${wheaFatal ? `其中 ${wheaFatal} 次是严重错误。` : '都是已纠正的错误。'}` + (memHits ? '包含内存错误，建议检查内存。' : '常见原因是超频、温度过高、电源或 PCIe 设备问题。'));
    vote(memHits ? 'memory' : 'hardware', wheaFatal ? 3 : 1);
    if (memHits) rec.add('memDiag');
  }
  const de = arr(facts.diskEvents);
  if (de.length) {
    const bad = de.filter((e) => e.provider === 'disk' && (e.id === 7 || e.id === 51)).length;
    const fsErr = de.filter((e) => e.provider === 'Ntfs').length;
    const reset = de.filter((e) => e.id === 129).length;
    const parts = [bad && `坏块或读写错误 ${bad} 次`, fsErr && `文件系统错误 ${fsErr} 次`, reset && `硬盘无响应被重置 ${reset} 次`, de.length - bad - fsErr - reset > 0 && `其他硬盘错误 ${de.length - bad - fsErr - reset} 次`].filter(Boolean);
    add(bad || fsErr ? 'fail' : 'warn', '系统记录了硬盘错误', parts.join('，') + '。硬盘问题会导致蓝屏、卡死和文件损坏，请尽快备份重要文件。');
    vote('disk', bad || fsErr ? 3 : 2);
    rec.add('chkdsk');
  }
  const md = facts.memDiag;
  if (md && md.level && md.level <= 2) { add('fail', 'Windows 内存诊断发现了内存错误', `检测时间：${new Date(md.time).toLocaleString('zh-CN', { hour12: false })}。请更换或逐条测试内存条。`); vote('memory', 4); }
  else if (md) add('ok', 'Windows 内存诊断没有发现错误', `检测时间：${new Date(md.time).toLocaleString('zh-CN', { hour12: false })}`);

  const cfg = facts.dumpCfg || {};
  const dumpOff = Number(cfg.enabled) === 0;
  const noPagefile = cfg.pagefiles === 0 && !cfg.autoPagefile;
  if (dumpOff) { add('warn', '没有开启蓝屏记录', '「写入调试信息」被设为「无」，蓝屏时不会保存转储文件，无法分析原因。'); rec.add('enableDump'); }
  else if (noPagefile) { add('warn', '系统没有虚拟内存（页面文件）', '没有页面文件时，蓝屏时可能无法保存转储文件。'); rec.add('enableDump'); }
  else if (list.length && !dumps.length && !facts.minidumpDenied) add('info', '没有找到蓝屏转储文件', '转储文件可能被清理软件删除了。');

  const drivers = arr(facts.drivers).filter((d) => d.inf || d.device);
  const firstCrash = list.length ? Date.parse(list[list.length - 1].time) : 0;
  const before = firstCrash ? drivers.filter((d) => Date.parse(d.time) <= firstCrash && Date.parse(d.time) > firstCrash - 14 * 86400000) : [];
  if (before.length) {
    add('info', `第一次蓝屏前 14 天内安装或更新了 ${before.length} 个驱动`, before.slice(0, 6).map((d) => `${new Date(d.time).toLocaleDateString('zh-CN')}  ${d.name || d.device || ''}${d.inf ? `（${d.inf}）` : ''}`).join('\n') + '\n如果蓝屏是从这之后开始的，可以在设备管理器中回滚这些驱动。');
    vote('driver', 1);
  }

  // ---- 原因和建议 ----
  for (const c of list) if (c.driver) vote(c.driver.cat, 2);
  const ranked = [...cats.entries()].filter(([k]) => CATS[k]).sort((a, b) => b[1] - a[1]);
  const advice = ranked.slice(0, 3).map(([k], i) => ({ cat: k, title: (i === 0 ? '最可能：' : '其次：') + CATS[k].title, items: CATS[k].advice }));
  const top = new Set(ranked.slice(0, 2).map(([k]) => k));
  if (top.has('memory') || top.has('hardware')) rec.add('memDiag');
  if (top.has('disk')) rec.add('chkdsk');
  if (top.has('system')) { rec.add('dism'); rec.add('sfc'); }

  // 修复项（复用系统修复的执行逻辑）
  const ids = ['enableDump', 'chkdsk', 'dism', 'sfc', 'memDiag'];
  const fixes = ids.filter((id) => sysfix.FIXES[id]).filter((id) => id !== 'enableDump' || dumpOff || noPagefile)
    .map((id) => ({ id, ...sysfix.FIXES[id], recommended: rec.has(id) }))
    .sort((a, b) => b.recommended - a.recommended);

  const analyzed = list.filter((c) => c.driver).length;
  return {
    count: list.length, unexpected, crashes: list, checks, advice, fixes,
    dumps: dumps.length, minidumpDenied: !!facts.minidumpDenied, hasMemoryDump: list.some((c) => /memory\.dmp$/i.test(c.dump)),
    deep: { available: !!facts.cdb, analyzed },
    os: [Number(facts.build) >= 22000 ? String(facts.osName || '').replace('Windows 10', 'Windows 11') : facts.osName, facts.displayVersion].filter(Boolean).join(' '),
  };
}

let lastFacts = null;
async function diagnose() {
  if (!isWin) return { unsupported: true };
  const facts = await collect();
  if (facts.error) return { error: facts.error };
  lastFacts = facts;
  return analyze(facts);
}

// ---------------- 深度分析 ----------------
// 以管理员身份对最近的转储文件运行 cdb !analyze -v，提取导致蓝屏的模块
const FIELDS = ['BUGCHECK_CODE', 'BUGCHECK_STR', 'MODULE_NAME', 'IMAGE_NAME', 'PROCESS_NAME', 'FAILURE_BUCKET_ID', 'SYMBOL_NAME'];
function deepScript(cdb, files, cache) {
  return String.raw`$cdb = ${win.psq(cdb)}; $cache = ${win.psq(cache)}
New-Item -ItemType Directory -Path $cache -Force | Out-Null
$out = @()
foreach ($f in @(${files.map(win.psq).join(', ')})) {
  if (-not (Test-Path -LiteralPath $f)) { continue }
  $h = @{ path = $f; time = (Get-Item -LiteralPath $f).LastWriteTime.ToString('o') }
  try {
    $text = & $cdb -z $f -y ('srv*' + $cache + '*https://msdl.microsoft.com/download/symbols') -c '!analyze -v; q' 2>&1 | Out-String
    foreach ($line in ($text -split '\r?\n')) {
      $m = [regex]::Match($line, '^(${FIELDS.join('|')}):\s*(.+?)\s*$')
      if ($m.Success -and -not $h.ContainsKey($m.Groups[1].Value)) { $h[$m.Groups[1].Value] = $m.Groups[2].Value }
      $p = [regex]::Match($line, '^Probably caused by\s*:\s*(\S+)')
      if ($p.Success -and -not $h.ContainsKey('PROBABLY')) { $h['PROBABLY'] = $p.Groups[1].Value }
    }
  } catch { $h['error'] = $_.Exception.Message }
  $out += $h
}
@{ results = $out }`;
}

function parseDeep(h) {
  const image = h.IMAGE_NAME || h.PROBABLY || (h.MODULE_NAME ? h.MODULE_NAME + '.sys' : '');
  return { image: /^(unknown|nt)$/i.test(image) ? (h.MODULE_NAME || image) : image, module: h.MODULE_NAME || '', bucket: h.FAILURE_BUCKET_ID || '', process: h.PROCESS_NAME || '', bugcheckStr: h.BUGCHECK_STR || '', error: h.error || '' };
}

async function deepAnalyze() {
  if (!isWin) return { unsupported: true };
  const facts = lastFacts || await collect();
  if (facts.error) return { error: facts.error };
  if (!facts.cdb) return { error: '没有找到 WinDbg，请先安装 WinDbg' };
  // 最近 5 个转储文件；没有 Minidump 时用 1001 记录的转储路径（可能是 MEMORY.DMP）
  const files = arr(facts.minidumps).slice(0, 5).map((d) => d.path);
  if (!files.length) for (const b of arr(facts.bugchecks)) if (b.dump && !files.includes(b.dump)) files.push(b.dump);
  if (!files.length) {
    // Minidump 目录普通用户无法读取时，按默认位置让管理员脚本去找
    files.push(path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'Minidump', '*'));
  }
  const glob = files.length === 1 && files[0].endsWith('*');
  const script = glob
    ? deepScript(facts.cdb, [], path.join(os.tmpdir(), 'aitools-symbols')).replace('foreach ($f in @())', `foreach ($f in @(Get-ChildItem -LiteralPath ${win.psq(path.win32.dirname(files[0]))} -Filter *.dmp -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 5 | ForEach-Object { $_.FullName }))`)
    : deepScript(facts.cdb, files.slice(0, 5), path.join(os.tmpdir(), 'aitools-symbols'));
  const r = await psElevated(script, 40 * 60000);
  if (r.canceled) return { canceled: true };
  if (r.error) return { error: r.error };
  const results = arr(r.results);
  if (!results.length) return { error: '没有找到可以分析的蓝屏转储文件' };
  for (const h of results) deepCache.set(dumpKey({ path: h.path, time: h.time }), parseDeep(h));
  // 普通用户读不到 Minidump 时，让分析结果也能对应到蓝屏记录
  if (!arr(facts.minidumps).length) facts.minidumps = results.map((h) => ({ path: h.path, time: h.time, size: 0 }));
  lastFacts = facts;
  return { ...analyze(facts), analyzedNow: results.length, failedNow: results.filter((h) => h.error || !(h.IMAGE_NAME || h.MODULE_NAME || h.PROBABLY)).length };
}

// ---------------- 导出 ----------------
// 把 Minidump 和诊断结果复制到桌面的文件夹（Minidump 需要管理员权限才能读取）
async function exportDumps(desktop, reportText) {
  if (!isWin) return { unsupported: true };
  const d = new Date(), p2 = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}`;
  const dir = path.win32.join(desktop, `AiTools-蓝屏诊断-${stamp}`);
  const r = await psElevated(String.raw`$dst = ${win.psq(dir)}
New-Item -ItemType Directory -Path $dst -Force | Out-Null
$n = 0
$src = Join-Path $env:SystemRoot 'Minidump'
if (Test-Path -LiteralPath $src) { Get-ChildItem -LiteralPath $src -Filter *.dmp | Sort-Object LastWriteTime -Descending | Select-Object -First 20 | ForEach-Object { Copy-Item -LiteralPath $_.FullName -Destination $dst; $n++ } }
@{ copied = $n }`, 300000);
  if (r.canceled) return { canceled: true };
  if (r.error) return { error: r.error };
  try { fs.writeFileSync(path.join(dir, '诊断结果.txt'), '\ufeff' + reportText.replace(/\n/g, '\r\n'), 'utf8'); } catch {}
  return { ok: true, dir, copied: Number(r.copied) || 0 };
}

// 诊断结果的文字版（导出时附带）
function reportText(res) {
  const t = (s) => new Date(s).toLocaleString('zh-CN', { hour12: false });
  const lines = [`AiTools 蓝屏诊断  ${t(new Date())}`, res.os || '', '', `最近 60 天蓝屏 ${res.count} 次，意外关机或重启 ${res.unexpected} 次`, ''];
  for (const c of res.crashes) {
    lines.push(`${t(c.time)}  ${c.code} ${c.name}`, `  参数：${c.params.join(', ')}`, `  ${c.cause}`);
    if (c.driver) lines.push(`  导致蓝屏的驱动：${c.driver.name}（${c.driver.who}）${c.driver.bucket ? '  ' + c.driver.bucket : ''}`);
    if (c.dump) lines.push(`  转储文件：${c.dump}`);
    lines.push('');
  }
  for (const c of res.checks) lines.push(`[${{ ok: '正常', warn: '注意', fail: '问题', info: '信息' }[c.status] || c.status}] ${c.title}`, ...(c.detail ? c.detail.split('\n').map((x) => '  ' + x) : []));
  lines.push('');
  for (const a of res.advice) lines.push(a.title, ...a.items.map((x) => '  · ' + x));
  return lines.join('\n');
}

module.exports = {
  supported: () => isWin, analyze, diagnose, deepAnalyze, exportDumps, reportText,
  _test: { parseBugcheckText, bugcheckInfo, driverInfo, deepScript, parseDeep, deepCache,
    setPs: (fn, elevated) => { ps = fn; if (elevated) psElevated = elevated; }, setWin: (v) => { isWin = v; }, setFacts: (f) => { lastFacts = f; } },
};
