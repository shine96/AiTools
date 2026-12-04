// 硬件信息：CPU、内存、硬盘、显卡、显示器、网卡、电池、声卡等，具体到型号和参数
//
// macOS：system_profiler（每一类单独运行、并行执行，便于汇报进度）+ sysctl + ioreg
// Windows：每一类单独运行一段 PowerShell（CIM / WMI / Storage 模块），互不影响，某一类失败不影响其它
//
// 返回：[{ id, title, items: [{ title, subtitle, props: [[名称, 值], ...] }] }]
const os = require('os');
const { execFile } = require('child_process');
const isWin = process.platform === 'win32';
const win = require('./winps');

const run = (cmd, args, timeout = 60000) => new Promise((resolve) =>
  execFile(cmd, args, { maxBuffer: 64 * 1024 * 1024, timeout }, (err, stdout) => resolve(err && !stdout ? '' : String(stdout || ''))));

// ---------------- 通用格式化 ----------------
const GiB = 1024 ** 3;
// 硬盘容量按厂商口径（1000 进制），内存按 1024 进制
function diskSize(b) {
  if (!b) return '';
  const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']; let v = Number(b), i = 0;
  while (v >= 1000 && i < u.length - 1) { v /= 1000; i++; }
  return (v >= 100 ? v.toFixed(0) : v.toFixed(v >= 10 ? 1 : 2)).replace(/\.0+$/, '') + ' ' + u[i];
}
function memSize(b) {
  if (!b) return '';
  const g = Number(b) / GiB;
  return g >= 1 ? (Number.isInteger(g) ? g : g.toFixed(1)) + ' GB' : Math.round(Number(b) / 1024 ** 2) + ' MB';
}
const clean = (v) => (v == null ? '' : String(v).replace(/\s+/g, ' ').trim());
// 去掉 null / 空值 / 占位字符串
const P = (...pairs) => pairs.filter(([, v]) => {
  const s = clean(v);
  return s && !/^(unknown|default string|to be filled by o\.e\.m\.|none|n\/a|0x0+|-)$/i.test(s);
}).map(([k, v]) => [k, clean(v)]);
const yesNo = (v) => (v == null ? '' : /^(yes|true|1|spdisplays_yes|spdisplays_supported|attrib_on)$/i.test(String(v)) ? '是' : '否');

// 解析 EDID（显示器自带的身份信息）：厂商、型号名、物理尺寸、生产日期
const PNP_VENDORS = { APP: 'Apple', SAM: 'Samsung', SEC: 'Samsung', GSM: 'LG', LGD: 'LG Display', DEL: 'Dell', HWP: 'HP', ACI: 'ASUS', AUS: 'ASUS', AUO: 'AU Optronics',
  BOE: 'BOE', BNQ: 'BenQ', AOC: 'AOC', PHL: 'Philips', LEN: 'Lenovo', SNY: 'Sony', VSC: 'ViewSonic', MSI: 'MSI', HKC: 'HKC', CMN: 'Chimei Innolux',
  IVO: 'InfoVision', SHP: 'Sharp', NEC: 'NEC', EIZ: 'EIZO', HSD: 'HannStar', GBT: 'Gigabyte', XMI: 'Xiaomi', HUA: 'Huawei', HPN: 'HP', MEI: 'Panasonic', ACR: 'Acer', CSO: 'CSOT', TCL: 'TCL' };
function parseEdid(hex) {
  const h = String(hex || '').replace(/^0x/i, '').replace(/[^0-9a-f]/gi, '');
  if (h.length < 256 || !h.startsWith('00ffffffffffff00')) return null;
  const b = (i) => parseInt(h.substr(i * 2, 2), 16);
  const id = (b(8) << 8) | b(9);
  const code = String.fromCharCode(((id >> 10) & 31) + 64, ((id >> 5) & 31) + 64, (id & 31) + 64);
  const out = { code, vendor: PNP_VENDORS[code] || code, product: ((b(11) << 8) | b(10)).toString(16).toUpperCase().padStart(4, '0') };
  const w = b(21), hcm = b(22);
  if (w && hcm) { out.widthCm = w; out.heightCm = hcm; out.inches = Math.sqrt(w * w + hcm * hcm) / 2.54; }
  if (b(17)) { out.year = b(17) + 1990; out.week = b(16); }
  for (const off of [54, 72, 90, 108]) {
    if (b(off) !== 0 || b(off + 1) !== 0) continue;
    const text = () => { let s = ''; for (let i = 5; i < 18; i++) { const c = b(off + i); if (c === 0x0a) break; s += String.fromCharCode(c); } return s.trim(); };
    if (b(off + 3) === 0xfc) out.name = text();
    if (b(off + 3) === 0xff) out.serial = text();
  }
  return out;
}
const inchStr = (x) => (x ? x.toFixed(1).replace(/\.0$/, '') + ' 英寸' : '');

// ---------------- macOS ----------------
const SP_TYPES = ['SPHardwareDataType', 'SPMemoryDataType', 'SPDisplaysDataType', 'SPNVMeDataType', 'SPSerialATADataType', 'SPStorageDataType',
  'SPNetworkDataType', 'SPEthernetDataType', 'SPAirPortDataType', 'SPBluetoothDataType', 'SPPowerDataType', 'SPAudioDataType'];

// system_profiler 的枚举值（如 spdisplays_internal）转成可读文字
const SP_WORDS = {
  spdisplays_internal: '内置', spdisplays_displayport: 'DisplayPort', spdisplays_hdmi: 'HDMI', spdisplays_thunderbolt: '雷雳 / USB-C',
  'spdisplays_built-in_retinaLCD': '内置 Retina 屏', spdisplays_retinaLCD: 'Retina 屏', spdisplays_builtin: '内置（核显）', spdisplays_pcie_device: 'PCIe 独立显卡',
  spdisplays_metal3: 'Metal 3', spdisplays_metal4: 'Metal 4', spdisplays_metal2: 'Metal 2', sppci_vendor_amd: 'AMD', sppci_vendor_nvidia: 'NVIDIA', sppci_vendor_Apple: 'Apple',
  spethernet_usb_device: 'USB', spethernet_pci_device: 'PCIe', spairport_status_connected: '已连接', spairport_status_disconnected: '未连接', spairport_status_off: '已关闭',
  coreaudio_device_type_builtin: '内置', coreaudio_device_type_usb: 'USB', coreaudio_device_type_bluetooth: '蓝牙', coreaudio_device_type_hdmi: 'HDMI',
  coreaudio_device_type_displayport: 'DisplayPort', coreaudio_device_type_virtual: '虚拟设备', coreaudio_device_type_aggregate: '聚合设备',
  attrib_on: '已打开', attrib_off: '已关闭', ecc_disabled: '不支持', ecc_enabled: '已启用', htt_enabled: '已启用', htt_disabled: '未启用',
};
const word = (v) => {
  if (v == null) return '';
  const s = String(v);
  if (SP_WORDS[s]) return SP_WORDS[s];
  return s.replace(/^(spdisplays|sppci|spairport|spethernet|coreaudio_device_type|coreaudio|sppower|spnvme)_/, '').replace(/_/g, ' ');
};

async function sp(type) {
  const out = await run('/usr/sbin/system_profiler', ['-json', '-detailLevel', 'full', type], 90000);
  try { return JSON.parse(out)[type] || []; } catch { return []; }
}
async function sysctl(names) {
  const out = await run('/usr/sbin/sysctl', names);
  const r = {};
  for (const line of out.split('\n')) { const i = line.indexOf(':'); if (i > 0) r[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
  return r;
}

async function collectMac(onProgress) {
  const tasks = [
    ...SP_TYPES.map((t) => ['sp:' + t, () => sp(t)]),
    ['sysctl', () => sysctl(['machdep.cpu.brand_string', 'hw.physicalcpu', 'hw.logicalcpu', 'hw.perflevel0.physicalcpu', 'hw.perflevel1.physicalcpu',
      'hw.perflevel0.name', 'hw.perflevel1.name', 'hw.l1dcachesize', 'hw.l2cachesize', 'hw.l3cachesize', 'hw.cpufrequency_max', 'hw.cpufrequency',
      'machdep.cpu.core_count', 'machdep.cpu.thread_count', 'hw.memsize', 'machdep.cpu.features', 'machdep.cpu.leaf7_features'])],
    ['ioreg', () => run('/usr/sbin/ioreg', ['-rn', 'AppleSmartBattery'])],
    ['sw_vers', () => run('/usr/bin/sw_vers', [])],
  ];
  const data = {};
  let done = 0;
  await Promise.all(tasks.map(async ([k, fn]) => {
    try { data[k] = await fn(); } catch { data[k] = null; }
    done++;
    onProgress && onProgress({ done, total: tasks.length, current: k.replace(/^sp:SP|DataType$/g, '') });
  }));
  return buildMac(data);
}

function buildMac(d) {
  const g = (t) => d['sp:' + t] || [];
  const hw = g('SPHardwareDataType')[0] || {};
  const sc = d.sysctl || {};
  const sw = String(d.sw_vers || '');
  const swv = (k) => (sw.match(new RegExp(k + ':\\s*(.+)')) || [])[1] || '';
  const cats = [];

  // 设备
  cats.push({ id: 'system', title: '设备', items: [{
    title: hw.machine_name || 'Mac', subtitle: hw.machine_model || '',
    props: P(['型号标识', hw.machine_model], ['型号编号', hw.model_number], ['芯片', hw.chip_type], ['序列号', hw.serial_number],
      ['系统版本', `macOS ${swv('ProductVersion')} (${swv('BuildVersion')})`], ['固件版本', hw.boot_rom_version], ['系统固件', hw.os_loader_version],
      ['激活锁', hw.activation_lock_status ? (/enabled/.test(hw.activation_lock_status) ? '已启用' : '未启用') : '']),
  }] });

  // CPU
  const brand = sc['machdep.cpu.brand_string'] || hw.chip_type || hw.cpu_type || '';
  const procs = String(hw.number_processors || '');
  const m = procs.match(/proc (\d+):(\d+):(\d+)/); // Apple 芯片：总核心:性能核:能效核
  const pCores = m ? m[2] : sc['hw.perflevel1.physicalcpu'] ? sc['hw.perflevel0.physicalcpu'] : '';
  const eCores = m ? m[3] : sc['hw.perflevel1.physicalcpu'] || '';
  const freq = Number(sc['hw.cpufrequency_max'] || sc['hw.cpufrequency'] || 0);
  const kb = (v) => (v ? (Number(v) >= 1048576 ? Number(v) / 1048576 + ' MB' : Number(v) / 1024 + ' KB') : '');
  cats.push({ id: 'cpu', title: '处理器', items: [{
    title: brand, subtitle: hw.cpu_type && hw.cpu_type !== brand ? hw.cpu_type : '',
    props: P(['架构', os.arch() === 'arm64' ? 'Apple 芯片（arm64）' : 'Intel（x86_64）'],
      ['物理核心', sc['hw.physicalcpu'] || (m ? m[1] : procs)], ['逻辑处理器（线程）', sc['hw.logicalcpu']],
      ['性能核心', eCores ? pCores : ''], ['能效核心', eCores],
      ['主频', hw.current_processor_speed || (freq ? (freq / 1e9).toFixed(2) + ' GHz' : '')],
      ['处理器数量', hw.packages], ['超线程', word(hw.platform_cpu_htt)],
      ['一级数据缓存', kb(sc['hw.l1dcachesize'])], ['二级缓存', hw.l2_cache_core ? hw.l2_cache_core + '（每核心）' : kb(sc['hw.l2cachesize'])],
      ['三级缓存', hw.l3_cache || kb(sc['hw.l3cachesize'])],
      ['指令集', /AVX2/.test(sc['machdep.cpu.leaf7_features'] || '') ? 'SSE4.2, AVX, AVX2' + (/AVX512/.test(sc['machdep.cpu.leaf7_features']) ? ', AVX-512' : '') : (os.arch() === 'arm64' ? 'ARMv8 / NEON' : '')]),
  }] });

  // 内存
  const memRoot = g('SPMemoryDataType')[0] || {};
  const dimms = memRoot._items || [];
  const memItems = [{
    title: memSize(Number(sc['hw.memsize']) || os.totalmem()) + ' ' + (dimms[0] ? dimms[0].dimm_type || '' : memRoot.dimm_type || ''),
    subtitle: '总内存',
    props: P(['总容量', memSize(Number(sc['hw.memsize']) || os.totalmem())], ['类型', memRoot.dimm_type || (dimms[0] && dimms[0].dimm_type)],
      ['制造商', memRoot.dimm_manufacturer], ['插槽数', dimms.length || ''], ['可升级', memRoot.is_memory_upgradeable ? yesNo(memRoot.is_memory_upgradeable) : ''],
      ['ECC', word(memRoot.global_ecc_state)]),
  }];
  for (const x of dimms) {
    memItems.push({ title: x._name, subtitle: [x.dimm_manufacturer, x.dimm_part_number].filter((v) => v && v !== '-').join(' '),
      props: P(['容量', x.dimm_size], ['类型', x.dimm_type], ['频率', x.dimm_speed], ['制造商', x.dimm_manufacturer], ['型号', x.dimm_part_number],
        ['序列号', x.dimm_serial_number], ['状态', x.dimm_status === 'ok' ? '正常' : x.dimm_status]) });
  }
  cats.push({ id: 'memory', title: '内存', items: memItems });

  // 显卡 + 显示器
  const gpus = []; const mons = [];
  for (const x of g('SPDisplaysDataType')) {
    gpus.push({ title: x.sppci_model || x._name, subtitle: word(x.spdisplays_vendor),
      props: P(['厂商', word(x.spdisplays_vendor)], ['类型', word(x.sppci_bus)], ['GPU 核心数', x.sppci_cores],
        ['显存', x.spdisplays_vram || x._spdisplays_vram || (x.spdisplays_vram_shared ? x.spdisplays_vram_shared + '（共享）' : '') || (x.sppci_bus === 'spdisplays_builtin' ? '与内存共享' : '')],
        ['PCIe 通道', x.spdisplays_pcie_width], ['Metal', word(x.spdisplays_mtlgpufamilysupport || x.spdisplays_metal)],
        ['设备 ID', x['spdisplays_device-id']], ['修订版本', x['spdisplays_revision-id']], ['VBIOS 版本', x['spdisplays_vbios-version']],
        ['自动切换显卡', x.spdisplays_automatic_graphics_switching ? yesNo(x.spdisplays_automatic_graphics_switching) : '']) });
    for (const n of x.spdisplays_ndrvs || []) {
      const e = parseEdid(n._spdisplays_edid) || {};
      const dp = n._spdisplays_displayport_device || {};
      const name = e.name && e.name !== n._name ? `${n._name}（${e.name}）` : n._name;
      mons.push({ title: name, subtitle: [e.vendor, word(n.spdisplays_display_type)].filter(Boolean).join(' · '),
        props: P(['厂商', e.vendor || n['_spdisplays_display-vendor-id']], ['屏幕尺寸', inchStr(e.inches)],
          ['物理尺寸', e.widthCm ? `${e.widthCm} × ${e.heightCm} 厘米` : ''],
          ['面板分辨率', n._spdisplays_pixels || word(n.spdisplays_pixelresolution)], ['当前显示', n._spdisplays_resolution],
          ['类型', word(n.spdisplays_display_type)], ['连接方式', word(n.spdisplays_connection_type)], ['连接到', x.sppci_model],
          ['DisplayPort 带宽', clean(dp.spdisplays_displayport_current_bandwidth)], ['色深', /Thirty/.test(n.spdisplays_depth || '') ? '10 位（30 位色）' : /Twenty/.test(n.spdisplays_depth || '') ? '8 位（24 位色）' : ''],
          ['主显示器', n.spdisplays_main ? yesNo(n.spdisplays_main) : ''], ['自动亮度', n.spdisplays_ambient_brightness ? yesNo(n.spdisplays_ambient_brightness) : ''],
          ['生产日期', n['_spdisplays_display-year'] ? `${n['_spdisplays_display-year']} 年第 ${n['_spdisplays_display-week']} 周` : e.year ? `${e.year} 年第 ${e.week} 周` : ''],
          ['产品 ID', n['_spdisplays_display-product-id'] || e.product], ['序列号', e.serial]) });
    }
  }
  cats.push({ id: 'gpu', title: '显卡', items: gpus });
  cats.push({ id: 'display', title: '显示器', items: mons });

  // 硬盘：物理硬盘 + 卷
  const disks = []; const seen = new Set();
  const volumesOf = (name) => g('SPStorageDataType').filter((v) => v.physical_drive && v.physical_drive.device_name === name
    && (v.mount_point === '/' || v.mount_point === '/System/Volumes/Data' || String(v.mount_point || '').startsWith('/Volumes/')));
  const volText = (name) => volumesOf(name).filter((v) => v.mount_point !== '/').map((v) => `${v._name}：可用 ${diskSize(v.free_space_in_bytes)} / ${diskSize(v.size_in_bytes)}（${v.file_system}）`).join('；');
  for (const ctrl of [...g('SPNVMeDataType'), ...g('SPSerialATADataType')]) {
    for (const x of ctrl._items || []) {
      const name = x.device_model || x._name;
      seen.add(name);
      disks.push({ title: name, subtitle: diskSize(x.size_in_bytes) || x.size,
        props: P(['容量', diskSize(x.size_in_bytes) || x.size], ['接口', x.spnvme_linkwidth ? `NVMe · PCIe ${x.spnvme_linkspeed} ${x.spnvme_linkwidth}` : ctrl._name],
          ['类型', x.spsata_medium_type || (x.spnvme_linkwidth || /SSD/i.test(name) ? 'SSD' : '')], ['固件版本', x.device_revision], ['序列号', x.device_serial],
          ['SMART 状态', x.smart_status === 'Verified' ? '正常' : x.smart_status], ['TRIM', (x.spnvme_trim_support || x.spsata_trim_support) ? yesNo(x.spnvme_trim_support || x.spsata_trim_support).replace('是', '支持').replace('否', '不支持') : ''],
          ['可移除', yesNo(x.removable_media)], ['卷', volText(name)]) });
    }
  }
  // 其它（USB / 雷雳外接硬盘等）只能从卷信息里看到的物理硬盘
  for (const v of g('SPStorageDataType')) {
    const pd = v.physical_drive || {};
    if (!pd.device_name || seen.has(pd.device_name)) continue;
    seen.add(pd.device_name);
    disks.push({ title: pd.device_name, subtitle: pd.is_internal_disk === 'yes' ? '内置' : '外接',
      props: P(['接口', pd.protocol], ['类型', pd.medium_type === 'ssd' ? 'SSD' : pd.medium_type === 'rotational' ? '机械硬盘' : pd.medium_type],
        ['位置', pd.is_internal_disk === 'yes' ? '内置' : '外接'], ['SMART 状态', pd.smart_status === 'Verified' ? '正常' : pd.smart_status], ['卷', volText(pd.device_name)]) });
  }
  cats.push({ id: 'disk', title: '硬盘', items: disks });

  // 网卡
  const nets = [];
  const netByIf = new Map(g('SPNetworkDataType').map((n) => [n.interface, n]));
  for (const root of g('SPAirPortDataType')) {
    for (const a of root.spairport_airport_interfaces || []) {
      if (!a.spairport_wireless_card_type && !a.spairport_supported_phymodes) continue;
      const cur = a.spairport_current_network_information || {};
      const n = netByIf.get(a._name) || {};
      const card = String(a.spairport_wireless_card_type || '');
      const vid = (card.match(/\((0x[0-9A-F]+),\s*(0x[0-9A-F]+)\)/i) || []);
      const vendor = { '0x14E4': 'Broadcom', '0x8086': 'Intel', '0x106B': 'Apple' }[String(vid[1] || '').toUpperCase().replace('0X', '0x')] || '';
      nets.push({ title: 'Wi-Fi' + (vendor ? `（${vendor}）` : ''), subtitle: a._name,
        props: P(['类型', '无线网卡'], ['芯片', vendor ? `${vendor} ${vid[2] || ''}` : card.replace(/^spairport_wireless_card_type_/, '')],
          ['支持协议', a.spairport_supported_phymodes], ['状态', word(a.spairport_status_information)],
          ['当前协议', cur.spairport_network_phymode], ['当前信道', cur.spairport_network_channel], ['连接速率', cur.spairport_network_rate ? cur.spairport_network_rate + ' Mbps' : ''],
          ['信号 / 噪声', cur.spairport_signal_noise], ['MAC 地址', a.spairport_wireless_mac_address], ['IP 地址', (n.ip_address || []).join(', ')],
          ['固件版本', String(a.spairport_wireless_firmware_version || '').replace(/^.*version\s+/i, '').replace(/\s+FWID.*$/, '')],
          ['国家 / 地区代码', a.spairport_wireless_country_code]) });
    }
  }
  for (const e of g('SPEthernetDataType')) {
    const n = netByIf.get(e.spethernet_BSD_Device_Name) || {};
    if (/T2 Controller|iBridge/i.test(e._name)) continue; // 内部通信用的虚拟网卡
    const speed = String(e.spethernet_max_link_speed || '').replace(/^ethernet_speed_/, '');
    nets.push({ title: e.spethernet_product_name || e._name, subtitle: e.spethernet_BSD_Device_Name,
      props: P(['类型', '有线网卡'], ['厂商', e.spethernet_vendor_name], ['接口', word(e.spethernet_bus)],
        ['最大速率', speed ? (Number(speed) >= 1000 ? Number(speed) / 1000 + ' Gbps' : speed + ' Mbps') : ''],
        ['当前链路', n.Ethernet && n.Ethernet.MediaSubType], ['MAC 地址', e.spethernet_mac_address], ['IP 地址', (n.ip_address || []).join(', ')],
        ['驱动', e.spethernet_driver], ['厂商 ID', e['spethernet_vendor-id']], ['产品 ID', e['spethernet_product-id']]) });
  }
  const bt = (g('SPBluetoothDataType')[0] || {}).controller_properties;
  if (bt) {
    nets.push({ title: '蓝牙', subtitle: bt.controller_chipset || '',
      props: P(['类型', '蓝牙'], ['芯片', bt.controller_chipset], ['厂商', bt.controller_vendorID], ['固件版本', bt.controller_firmwareVersion],
        ['状态', word(bt.controller_state)], ['传输方式', bt.controller_transport], ['地址', bt.controller_address]) });
  }
  cats.push({ id: 'network', title: '网卡', items: nets });

  // 电池
  const pw = g('SPPowerDataType');
  const batt = pw.find((x) => x._name === 'spbattery_information');
  if (batt) {
    const ch = batt.sppower_battery_charge_info || {}; const hl = batt.sppower_battery_health_info || {}; const mi = batt.sppower_battery_model_info || {};
    const io = String(d.ioreg || '');
    const ioNum = (k) => Number((io.match(new RegExp('"' + k + '" = (\\d+)')) || [])[1] || 0);
    const design = ioNum('DesignCapacity');
    const full = ioNum('AppleRawMaxCapacity') || ioNum('NominalChargeCapacity') || Number(ch.sppower_battery_max_capacity) || 0;
    cats.push({ id: 'battery', title: '电池', items: [{
      title: [mi.sppower_battery_manufacturer, mi.sppower_battery_device_name].filter(Boolean).join(' ') || '电池', subtitle: hl.sppower_battery_health === 'Good' ? '健康' : hl.sppower_battery_health,
      props: P(['当前电量', ch.sppower_battery_state_of_charge != null ? ch.sppower_battery_state_of_charge + '%' : ''],
        ['健康状况', hl.sppower_battery_health === 'Good' ? '良好' : hl.sppower_battery_health],
        ['最大容量', hl.sppower_battery_health_maximum_capacity || (design && full ? Math.round((full / design) * 100) + '%' : '')],
        ['设计容量', design ? design + ' mAh' : ''], ['满充容量', full ? full + ' mAh' : ''], ['循环次数', hl.sppower_battery_cycle_count],
        ['正在充电', ch.sppower_battery_is_charging ? yesNo(ch.sppower_battery_is_charging) : ''], ['制造商', mi.sppower_battery_manufacturer],
        ['型号', mi.sppower_battery_device_name], ['固件版本', mi.sppower_battery_firmware_version], ['序列号', mi.sppower_battery_serial_number]),
    }] });
  }

  // 声音
  const audio = [];
  for (const root of g('SPAudioDataType')) {
    for (const a of root._items || []) {
      audio.push({ title: a._name, subtitle: word(a.coreaudio_device_transport),
        props: P(['制造商', a.coreaudio_device_manufacturer], ['连接方式', word(a.coreaudio_device_transport)],
          ['输入声道', a.coreaudio_device_input], ['输出声道', a.coreaudio_device_output], ['采样率', a.coreaudio_device_srate ? a.coreaudio_device_srate / 1000 + ' kHz' : ''],
          ['默认输入', a.coreaudio_default_audio_input_device ? '是' : ''], ['默认输出', a.coreaudio_default_audio_output_device ? '是' : '']) });
    }
  }
  cats.push({ id: 'audio', title: '声音', items: audio });
  return cats;
}

// ---------------- Windows ----------------
const W = {
  system: `
$cs = Get-CimInstance Win32_ComputerSystem; $bb = Get-CimInstance Win32_BaseBoard; $bios = Get-CimInstance Win32_BIOS
$os = Get-CimInstance Win32_OperatingSystem; $prod = Get-CimInstance Win32_ComputerSystemProduct
@{ maker=$cs.Manufacturer; model=$cs.Model; family=$cs.SystemFamily; sku=$cs.SystemSKUNumber; type=$cs.PCSystemType
   bbMaker=$bb.Manufacturer; bbProduct=$bb.Product; bbVersion=$bb.Version
   biosMaker=$bios.Manufacturer; biosVer=$bios.SMBIOSBIOSVersion; biosDate=$(if ($bios.ReleaseDate) { $bios.ReleaseDate.ToString('yyyy-MM-dd') }); serial=$bios.SerialNumber
   os=$os.Caption; osVer=$os.Version; build=$os.BuildNumber; osArch=$os.OSArchitecture; prodVer=$prod.Version
   secureBoot=$(try { [string](Confirm-SecureBootUEFI -ErrorAction Stop) } catch { '' })
   tpm=$(try { $t = Get-CimInstance -Namespace root\\cimv2\\Security\\MicrosoftTpm -ClassName Win32_Tpm -ErrorAction Stop; $t.SpecVersion } catch { '' }) } | ConvertTo-Json -Compress`,
  cpu: `
@(Get-CimInstance Win32_Processor | ForEach-Object { @{ name=$_.Name; maker=$_.Manufacturer; cores=$_.NumberOfCores; threads=$_.NumberOfLogicalProcessors
  maxMhz=$_.MaxClockSpeed; curMhz=$_.CurrentClockSpeed; l2=$_.L2CacheSize; l3=$_.L3CacheSize; socket=$_.SocketDesignation; arch=$_.Architecture
  family=$_.Caption; virt=$_.VirtualizationFirmwareEnabled; id=$_.ProcessorId } }) | ConvertTo-Json -Compress`,
  memory: `
$arr = Get-CimInstance Win32_PhysicalMemoryArray | Select-Object -First 1
@{ slots=$arr.MemoryDevices; maxKb=$arr.MaxCapacityEx; total=(Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory
   dimms=@(Get-CimInstance Win32_PhysicalMemory | ForEach-Object { @{ maker=$_.Manufacturer; part=$_.PartNumber; cap=$_.Capacity; speed=$_.Speed
     conf=$_.ConfiguredClockSpeed; type=$_.SMBIOSMemoryType; form=$_.FormFactor; loc=$_.DeviceLocator; bank=$_.BankLabel; volt=$_.ConfiguredVoltage; serial=$_.SerialNumber } }) } | ConvertTo-Json -Depth 4 -Compress`,
  gpu: `
$mem = @{}
Get-ChildItem 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}' -ErrorAction SilentlyContinue | ForEach-Object {
  $p = Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue
  if ($p.DriverDesc -and $p.'HardwareInformation.qwMemorySize') { $mem[$p.DriverDesc] = [int64]$p.'HardwareInformation.qwMemorySize' }
  elseif ($p.DriverDesc -and $p.'HardwareInformation.MemorySize' -is [int64]) { $mem[$p.DriverDesc] = $p.'HardwareInformation.MemorySize' }
}
@(Get-CimInstance Win32_VideoController | ForEach-Object { @{ name=$_.Name; maker=$_.AdapterCompatibility; proc=$_.VideoProcessor; ram=$_.AdapterRAM; vram=$mem[$_.Name]
  driver=$_.DriverVersion; driverDate=$(if ($_.DriverDate) { $_.DriverDate.ToString('yyyy-MM-dd') }); w=$_.CurrentHorizontalResolution; h=$_.CurrentVerticalResolution
  hz=$_.CurrentRefreshRate; bits=$_.CurrentBitsPerPixel; pnp=$_.PNPDeviceID; status=$_.Status } }) | ConvertTo-Json -Compress`,
  display: `
function Str($a) { if ($a) { (($a | Where-Object { $_ -ne 0 }) | ForEach-Object { [char]$_ }) -join '' } else { '' } }
$size = @{}; Get-CimInstance -Namespace root\\wmi -ClassName WmiMonitorBasicDisplayParams -ErrorAction SilentlyContinue | ForEach-Object { $size[$_.InstanceName] = @($_.MaxHorizontalImageSize, $_.MaxVerticalImageSize) }
$conn = @{}; Get-CimInstance -Namespace root\\wmi -ClassName WmiMonitorConnectionParams -ErrorAction SilentlyContinue | ForEach-Object { $conn[$_.InstanceName] = [int64]$_.VideoOutputTechnology }
@(Get-CimInstance -Namespace root\\wmi -ClassName WmiMonitorID -ErrorAction SilentlyContinue | ForEach-Object { @{ inst=$_.InstanceName; maker=(Str $_.ManufacturerName)
  name=(Str $_.UserFriendlyName); code=(Str $_.ProductCodeID); serial=(Str $_.SerialNumberID); year=$_.YearOfManufacture; week=$_.WeekOfManufacture
  w=$size[$_.InstanceName][0]; h=$size[$_.InstanceName][1]; conn=$conn[$_.InstanceName]; active=$_.Active } }) | ConvertTo-Json -Compress`,
  disk: `
$pd = @(); try { $pd = @(Get-CimInstance -Namespace root\\Microsoft\\Windows\\Storage -ClassName MSFT_PhysicalDisk -ErrorAction Stop | ForEach-Object { @{ id=$_.DeviceId; name=$_.FriendlyName
  model=$_.Model; media=$_.MediaType; bus=$_.BusType; size=$_.Size; health=$_.HealthStatus; fw=$_.FirmwareVersion; serial=$_.SerialNumber; rpm=$_.SpindleSpeed } }) } catch {}
$dd = @(Get-CimInstance Win32_DiskDrive | ForEach-Object { @{ idx=$_.Index; model=$_.Model; size=$_.Size; iface=$_.InterfaceType; media=$_.MediaType; fw=$_.FirmwareRevision; serial=$_.SerialNumber; parts=$_.Partitions } })
$map = @{}
foreach ($d in Get-CimInstance Win32_DiskDrive) {
  foreach ($p in (Get-CimAssociatedInstance -InputObject $d -ResultClassName Win32_DiskPartition -ErrorAction SilentlyContinue)) {
    foreach ($l in (Get-CimAssociatedInstance -InputObject $p -ResultClassName Win32_LogicalDisk -ErrorAction SilentlyContinue)) {
      $map[[string]$l.DeviceID] = [int]$d.Index
    }
  }
}
$vols = @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object { @{ id=$_.DeviceID; label=$_.VolumeName; fs=$_.FileSystem; size=$_.Size; free=$_.FreeSpace; disk=$map[[string]$_.DeviceID] } })
@{ pd=$pd; dd=$dd; vols=$vols } | ConvertTo-Json -Depth 4 -Compress`,
  network: `
$ips = @{}; try { Get-NetIPAddress -AddressFamily IPv4 -ErrorAction Stop | ForEach-Object { $ips[[int]$_.InterfaceIndex] = $_.IPAddress } } catch {}
$out = @()
try {
  $out = @(Get-NetAdapter -Physical -ErrorAction Stop | ForEach-Object { @{ name=$_.Name; desc=$_.InterfaceDescription; mac=$_.MacAddress; speed=$_.LinkSpeed; status=[string]$_.Status
    media=$_.PhysicalMediaType; ndis=$_.NdisPhysicalMedium; driver=$_.DriverVersion; provider=$_.DriverProvider; driverDate=$_.DriverDate; ip=$ips[[int]$_.ifIndex] } })
} catch {
  $out = @(Get-CimInstance Win32_NetworkAdapter -Filter 'PhysicalAdapter=True' | ForEach-Object { @{ name=$_.NetConnectionID; desc=$_.Name; mac=$_.MACAddress; speed=$_.Speed; status=[string]$_.NetConnectionStatus; maker=$_.Manufacturer } })
}
$bt = @(Get-CimInstance Win32_PnPEntity -Filter "PNPClass='Bluetooth'" -ErrorAction SilentlyContinue | Where-Object { $_.Name -match 'Bluetooth|蓝牙|藍牙' -and $_.Name -notmatch 'Enumerator|LE Generic|Service|服务|RFCOMM|Device \\(|设备' } | Select-Object -First 3 | ForEach-Object { @{ name=$_.Name; maker=$_.Manufacturer; status=$_.Status } })
@{ nics=$out; bt=$bt } | ConvertTo-Json -Depth 4 -Compress`,
  battery: `
$b = @(Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue)
if (-not $b.Count) { 'null'; exit }
$st = Get-CimInstance -Namespace root\\wmi -ClassName BatteryStaticData -ErrorAction SilentlyContinue | Select-Object -First 1
$fc = Get-CimInstance -Namespace root\\wmi -ClassName BatteryFullChargedCapacity -ErrorAction SilentlyContinue | Select-Object -First 1
$cc = Get-CimInstance -Namespace root\\wmi -ClassName BatteryCycleCount -ErrorAction SilentlyContinue | Select-Object -First 1
@{ name=$b[0].Name; charge=$b[0].EstimatedChargeRemaining; status=$b[0].BatteryStatus; chem=$b[0].Chemistry
   design=$st.DesignedCapacity; maker=$st.ManufactureName; device=$st.DeviceName; serial=$st.SerialNumber; full=$fc.FullChargedCapacity; cycles=$cc.CycleCount } | ConvertTo-Json -Compress`,
  audio: `
@(Get-CimInstance Win32_SoundDevice -ErrorAction SilentlyContinue | ForEach-Object { @{ name=$_.Name; maker=$_.Manufacturer; status=$_.Status } }) | ConvertTo-Json -Compress`,
};

const MEM_TYPES = { 18: 'DDR', 19: 'DDR2', 20: 'DDR', 21: 'DDR2', 24: 'DDR3', 26: 'DDR4', 27: 'LPDDR', 28: 'LPDDR2', 29: 'LPDDR3', 30: 'LPDDR4', 34: 'DDR5', 35: 'LPDDR5' };
const FORM = { 8: 'DIMM（台式机）', 12: 'SO-DIMM（笔记本）', 13: 'SO-DIMM' };
const BUS = { 1: 'SCSI', 2: 'ATAPI', 3: 'ATA', 4: 'IEEE 1394', 6: 'Fibre Channel', 7: 'USB', 8: 'RAID', 9: 'iSCSI', 10: 'SAS', 11: 'SATA', 12: 'SD 卡', 13: 'MMC', 15: '文件备份虚拟盘', 16: '存储空间', 17: 'NVMe' };
const MEDIA = { 3: '机械硬盘（HDD）', 4: '固态硬盘（SSD）', 5: 'SCM' };
const HEALTH = { 0: '正常', 1: '警告', 2: '异常', 5: '未知' };
const VOT = { '-1': '其它', 0: 'VGA', 1: 'S-Video', 2: '复合视频', 3: '分量视频', 4: 'DVI', 5: 'HDMI', 6: 'LVDS（内置）', 8: 'D-Jpn', 9: 'SDI',
  10: 'DisplayPort', 11: 'DisplayPort（内置 eDP）', 12: 'UDI', 13: 'UDI（内置）', 14: 'SDTV', 15: 'Miracast（无线）', 16: '间接有线', 2147483648: '内置屏' };
const CPU_ARCH = { 0: 'x86', 5: 'ARM', 9: 'x64', 12: 'ARM64' };

const asArr = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);
const parseOne = (s) => { try { return JSON.parse(String(s || '').trim() || 'null'); } catch { return null; } };

async function collectWin(onProgress, displays) {
  const keys = Object.keys(W);
  const data = {};
  let done = 0;
  await Promise.all(keys.map(async (k) => {
    const r = await win.ps(W[k], 120000);
    data[k] = parseOne(r.stdout);
    done++;
    onProgress && onProgress({ done, total: keys.length, current: k });
  }));
  return buildWin(data, displays || []);
}

function buildWin(d, displays) {
  const cats = [];
  const s = d.system || {};
  cats.push({ id: 'system', title: '设备', items: [{
    title: [s.maker, s.model].filter(Boolean).join(' ') || '电脑', subtitle: s.family || '',
    props: P(['制造商', s.maker], ['型号', s.model], ['系列', s.family], ['产品版本', s.prodVer], ['SKU', s.sku], ['序列号', s.serial],
      ['主板', [s.bbMaker, s.bbProduct, s.bbVersion].filter(Boolean).join(' ')], ['BIOS', [s.biosMaker, s.biosVer].filter(Boolean).join(' ')],
      ['BIOS 日期', s.biosDate], ['系统', [s.os, s.osArch].filter(Boolean).join(' ')], ['系统版本', s.osVer ? `${s.osVer}（内部版本 ${s.build}）` : ''],
      ['安全启动', s.secureBoot === 'True' ? '已开启' : s.secureBoot === 'False' ? '未开启' : ''], ['TPM', s.tpm ? 'TPM ' + String(s.tpm).split(',')[0] : '']),
  }] });

  const CPU_MAKER = { GenuineIntel: 'Intel', AuthenticAMD: 'AMD', 'Qualcomm Technologies Inc': 'Qualcomm' };
  cats.push({ id: 'cpu', title: '处理器', items: asArr(d.cpu).map((c) => ({
    title: clean(c.name), subtitle: CPU_MAKER[c.maker] || c.maker,
    props: P(['制造商', CPU_MAKER[c.maker] || c.maker], ['架构', CPU_ARCH[c.arch]], ['物理核心', c.cores], ['逻辑处理器（线程）', c.threads],
      ['基础频率', c.maxMhz ? (c.maxMhz / 1000).toFixed(2) + ' GHz' : ''], ['当前频率', c.curMhz ? (c.curMhz / 1000).toFixed(2) + ' GHz' : ''],
      ['二级缓存', c.l2 ? (c.l2 >= 1024 ? c.l2 / 1024 + ' MB' : c.l2 + ' KB') : ''], ['三级缓存', c.l3 ? (c.l3 >= 1024 ? c.l3 / 1024 + ' MB' : c.l3 + ' KB') : ''],
      ['插槽', c.socket], ['虚拟化', c.virt === true ? '已开启' : c.virt === false ? '未开启' : ''], ['标识', c.family]),
  })) });

  const m = d.memory || {};
  const dimms = asArr(m.dimms);
  const memItems = [{
    title: memSize(m.total) + (dimms[0] && MEM_TYPES[dimms[0].type] ? ' ' + MEM_TYPES[dimms[0].type] : ''), subtitle: '总内存',
    props: P(['总容量', memSize(m.total)], ['已用插槽', m.slots ? `${dimms.length} / ${m.slots}` : dimms.length],
      ['最大支持', m.maxKb ? memSize(m.maxKb * 1024) : '']),
  }];
  for (const x of dimms) {
    memItems.push({ title: [x.loc, x.bank].filter(Boolean).join(' · ') || '内存条', subtitle: [clean(x.maker), clean(x.part)].filter(Boolean).join(' '),
      props: P(['容量', memSize(x.cap)], ['类型', MEM_TYPES[x.type]], ['规格', FORM[x.form]], ['标称频率', x.speed ? x.speed + ' MT/s' : ''],
        ['当前频率', x.conf ? x.conf + ' MT/s' : ''], ['制造商', x.maker], ['型号', x.part], ['电压', x.volt ? x.volt / 1000 + ' V' : ''], ['序列号', x.serial]) });
  }
  cats.push({ id: 'memory', title: '内存', items: memItems });

  cats.push({ id: 'gpu', title: '显卡', items: asArr(d.gpu).map((x) => {
    const vram = Number(x.vram) || (Number(x.ram) > 0 ? Number(x.ram) : 0);
    return { title: x.name, subtitle: x.maker,
      props: P(['厂商', x.maker], ['显存', vram ? memSize(vram) + (!x.vram && Number(x.ram) >= 4294967295 ? '+' : '') : ''], ['GPU', x.proc],
        ['当前分辨率', x.w ? `${x.w} × ${x.h}` : ''], ['刷新率', x.hz ? x.hz + ' Hz' : ''], ['色深', x.bits ? x.bits + ' 位' : ''],
        ['驱动版本', x.driver], ['驱动日期', x.driverDate], ['设备 ID', (String(x.pnp || '').match(/VEN_[0-9A-F]+&DEV_[0-9A-F]+/i) || [])[0]],
        ['状态', x.status === 'OK' ? '正常' : x.status]) };
  }) });

  // 显示器：型号、尺寸来自 EDID（WMI），分辨率 / 刷新率 / 缩放来自系统（Electron screen）
  const mons = asArr(d.display);
  const items = mons.map((x, i) => {
    const vendor = PNP_VENDORS[x.maker] || x.maker;
    const inches = x.w && x.h ? Math.sqrt(x.w * x.w + x.h * x.h) / 2.54 : 0;
    const scr = mons.length === displays.length ? displays[i] : null;
    return { title: x.name || `${vendor} ${x.code}`, subtitle: [vendor, inchStr(inches)].filter(Boolean).join(' · '),
      props: P(['厂商', vendor], ['型号', x.name], ['产品代码', x.code], ['屏幕尺寸', inchStr(inches)], ['物理尺寸', x.w ? `${x.w} × ${x.h} 厘米` : ''],
        ['连接方式', VOT[String(x.conn)] || ''], ...(scr ? screenProps(scr) : []),
        ['生产日期', x.year ? `${x.year} 年${x.week ? `第 ${x.week} 周` : ''}` : ''], ['序列号', x.serial]) };
  });
  if (!items.length || mons.length !== displays.length) {
    displays.forEach((scr, i) => items.push({ title: `屏幕 ${i + 1}${scr.internal ? '（内置）' : ''}`, subtitle: scr.label || '', props: P(...screenProps(scr)) }));
  }
  cats.push({ id: 'display', title: '显示器', items });

  const dk = d.disk || {};
  const pd = asArr(dk.pd); const dd = asArr(dk.dd); const vols = asArr(dk.vols);
  const diskItems = (pd.length ? pd : dd).map((x) => {
    const idx = pd.length ? Number(x.id) : x.idx;
    const w = dd.find((y) => y.idx === idx) || {};
    const myVols = vols.filter((v) => v.disk === idx).map((v) => `${v.id}${v.label ? ' ' + v.label : ''}：可用 ${diskSize(v.free)} / ${diskSize(v.size)}（${v.fs}）`).join('；');
    const name = clean(x.name || x.model || w.model);
    return { title: name, subtitle: diskSize(x.size || w.size),
      props: P(['容量', diskSize(x.size || w.size)], ['类型', MEDIA[x.media] || (x.rpm > 0 ? '机械硬盘（HDD）' : '')], ['接口', BUS[x.bus] || w.iface],
        ['转速', x.rpm > 0 && x.rpm < 4294967295 ? x.rpm + ' RPM' : ''], ['健康状态', HEALTH[x.health]], ['固件版本', x.fw || w.fw],
        ['序列号', x.serial || w.serial], ['分区', myVols]) };
  });
  cats.push({ id: 'disk', title: '硬盘', items: diskItems });

  const nw = d.network || {};
  const nets = asArr(nw.nics).map((x) => {
    const wifi = /wireless|wi-?fi|802\.11|wlan|无线/i.test(`${x.name} ${x.desc} ${x.media}`) || x.ndis === 9;
    return { title: x.desc || x.name, subtitle: x.name,
      props: P(['类型', wifi ? '无线网卡' : /bluetooth/i.test(x.desc) ? '蓝牙网卡' : '有线网卡'], ['连接名称', x.name], ['厂商', x.provider || x.maker],
        ['状态', /^up$/i.test(x.status) ? '已连接' : /^(disconnected|down)$/i.test(x.status) ? '未连接' : x.status],
        ['当前速率', typeof x.speed === 'number' ? (x.speed >= 1e9 ? x.speed / 1e9 + ' Gbps' : x.speed / 1e6 + ' Mbps') : x.speed],
        ['MAC 地址', x.mac], ['IP 地址', x.ip], ['驱动版本', x.driver], ['驱动日期', x.driverDate ? String(x.driverDate).slice(0, 10) : '']) };
  });
  for (const b of asArr(nw.bt)) nets.push({ title: b.name, subtitle: '蓝牙', props: P(['类型', '蓝牙'], ['厂商', b.maker], ['状态', b.status === 'OK' ? '正常' : b.status]) });
  cats.push({ id: 'network', title: '网卡', items: nets });

  const b = d.battery;
  if (b && (b.name || b.design)) {
    cats.push({ id: 'battery', title: '电池', items: [{
      title: [b.maker, b.device || b.name].filter(Boolean).join(' ') || '电池', subtitle: b.charge != null ? b.charge + '%' : '',
      props: P(['当前电量', b.charge != null ? b.charge + '%' : ''], ['设计容量', b.design ? b.design + ' mWh' : ''], ['满充容量', b.full ? b.full + ' mWh' : ''],
        ['健康度', b.design && b.full ? Math.round((b.full / b.design) * 100) + '%' : ''], ['循环次数', b.cycles], ['制造商', b.maker],
        ['型号', b.device || b.name], ['序列号', b.serial]),
    }] });
  }

  cats.push({ id: 'audio', title: '声音', items: asArr(d.audio).map((a) => ({ title: a.name, subtitle: a.maker,
    props: P(['制造商', a.maker], ['状态', a.status === 'OK' ? '正常' : a.status]) })) });
  return cats;
}

function screenProps(scr) {
  const w = Math.round(scr.size.width * scr.scaleFactor), h = Math.round(scr.size.height * scr.scaleFactor);
  return [['当前分辨率', `${w} × ${h}`], ['刷新率', scr.displayFrequency ? Math.round(scr.displayFrequency) + ' Hz' : ''],
    ['缩放', Math.round(scr.scaleFactor * 100) + '%'], ['色深', scr.colorDepth ? scr.colorDepth + ' 位' : ''], ['内置屏', scr.internal ? '是' : '']];
}

// displays：Electron screen.getAllDisplays()（主进程传入）
async function collect(onProgress, displays) {
  const cats = isWin ? await collectWin(onProgress, displays) : await collectMac(onProgress);
  return cats.filter((c) => c.items.length);
}

// 导出为纯文本，方便复制到 Issue 或发给别人
function toText(cats) {
  const lines = [];
  for (const c of cats) {
    lines.push(`## ${c.title}`);
    for (const it of c.items) {
      lines.push(`- ${it.title}${it.subtitle ? `（${it.subtitle}）` : ''}`);
      for (const [k, v] of it.props) lines.push(`    ${k}：${v}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

module.exports = { collect, toText, _test: { parseEdid, buildMac, buildWin, W } };
