// 硬盘健康检查
//
// 区分三类硬盘，按各自的方式判断健康：
//   NVMe 固态硬盘：读取 NVMe 健康日志（Health Information Log）—— 严重警告、剩余备用空间、已用寿命、介质错误、温度、写入量
//   SATA 固态硬盘：读取 S.M.A.R.T. 属性 —— 剩余寿命（磨损指标）、重新分配 / 待映射 / 无法纠正的扇区、温度
//   机械硬盘：读取 S.M.A.R.T. 属性 —— 坏道（重新分配、待映射、无法纠正的扇区）、起旋重试、温度、通电时间
//
// Windows：
//   快速检查（不需要管理员）：硬盘型号、类型、接口、Windows 报告的健康状态、最近 30 天的硬盘错误事件
//   详细检查（管理员，弹出一次 UAC）：S.M.A.R.T. 数据（WMI）、NVMe 健康日志（IOCTL_STORAGE_QUERY_PROPERTY）、
//   Windows 存储可靠性计数器（作为没有 S.M.A.R.T. 时的后备）
// macOS：diskutil 提供的类型、协议和 S.M.A.R.T. 总体状态
const { execFile } = require('child_process');
const win = require('./winps');

let ps = (...a) => win.ps(...a);
let psElevated = (...a) => win.psElevated(...a);
let platform = process.platform;
let run = (cmd, args) => new Promise((resolve) => execFile(cmd, args, { maxBuffer: 32 * 1024 * 1024, timeout: 60000 }, (err, stdout) => resolve(err ? '' : String(stdout || ''))));

const BUS = { 1: 'SCSI', 2: 'ATAPI', 3: 'ATA', 4: '1394', 6: 'Fibre Channel', 7: 'USB', 8: 'RAID', 9: 'iSCSI', 10: 'SAS', 11: 'SATA', 12: 'SD', 13: 'MMC', 15: '虚拟', 16: '存储空间', 17: 'NVMe', 18: 'SCM', 19: 'UFS' };

// 常见 S.M.A.R.T. 属性
const ATTR = {
  1: '读取错误率', 2: '吞吐性能', 3: '起旋时间', 4: '启停次数', 5: '重新分配的扇区数', 7: '寻道错误率', 8: '寻道性能',
  9: '通电时间', 10: '起旋重试次数', 11: '校准重试次数', 12: '通电次数', 13: '软读取错误率',
  160: '无法纠正的扇区数', 161: '可用保留块', 163: '坏块总数', 164: '总擦写次数', 165: '最大擦写次数', 166: '最小擦写次数', 167: '平均坏块数', 168: '最大擦写次数',
  169: '剩余寿命', 170: '可用保留空间', 171: '编程失败次数', 172: '擦除失败次数', 173: '平均擦写次数', 174: '意外断电次数',
  175: '编程失败次数（最差芯片）', 176: '擦除失败次数（芯片）', 177: '磨损均衡次数', 178: '已用保留块（芯片）', 179: '已用保留块总数', 180: '未使用的保留块',
  181: '编程失败总数', 182: '擦除失败总数', 183: '降速 / 运行时坏块', 184: '端到端错误', 187: '无法纠正的错误', 188: '命令超时', 189: '高飞写入',
  190: '气流温度', 191: '震动错误率', 192: '断电磁头收回次数', 193: '磁头加载 / 卸载次数', 194: '温度', 195: '硬件 ECC 恢复', 196: '重新分配事件数',
  197: '待映射扇区数', 198: '无法纠正的扇区数', 199: 'UltraDMA CRC 错误数', 200: '写入错误率', 202: '剩余寿命百分比', 206: '高飞写入', 210: 'RAID 恢复',
  220: '磁盘偏移', 222: '加载时间', 223: '加载重试次数', 224: '加载摩擦', 225: '主机写入量', 226: '加载时间', 230: '磁头幅度 / 写入量',
  231: '剩余寿命', 232: '可用保留空间', 233: '介质磨损指标', 234: '平均 / 最大擦写次数', 235: '有效保留块 / 意外断电', 240: '磁头飞行时间',
  241: '总写入量', 242: '总读取量', 243: '总写入量（高位）', 244: '平均擦写次数', 245: '剩余寿命', 246: '主机写入总量', 247: '主机写入页数', 248: '后台写入页数', 249: 'NAND 写入量', 250: '读取错误重试率', 251: '剩余寿命', 252: '坏块数',
};
// 表示固态硬盘剩余寿命的属性（取当前值，按优先级）
const LIFE_ATTRS = [231, 169, 202, 233, 177, 173, 245, 251, 232];
const SSD_HINT_ATTRS = new Set([169, 170, 171, 172, 173, 174, 177, 179, 180, 181, 182, 202, 231, 232, 233, 241, 249]);
const HDD_HINT_ATTRS = new Set([3, 4, 7, 8, 10, 11, 191, 192, 193, 220, 222, 223, 224, 240]);

// ---------------- 解析（纯函数） ----------------
const hexBuf = (hex) => Buffer.from(/^[0-9a-f]*$/i.test(String(hex || '')) ? String(hex || '') : '', 'hex');

// MSStorageDriver_FailurePredictData / Thresholds 的 VendorSpecific：2 字节版本号 + 30 个 12 字节的属性
function parseSmart(dataHex, threshHex) {
  const d = hexBuf(dataHex), t = hexBuf(threshHex);
  const th = {};
  for (let o = 2; o + 12 <= t.length && o < 2 + 30 * 12; o += 12) if (t[o]) th[t[o]] = t[o + 1];
  const out = [];
  for (let o = 2; o + 12 <= d.length && o < 2 + 30 * 12; o += 12) {
    const id = d[o];
    if (!id) continue;
    let raw = 0;
    for (let k = 5; k >= 0; k--) raw = raw * 256 + d[o + 5 + k];
    out.push({ id, name: ATTR[id] || '厂商自定义', value: d[o + 3], worst: d[o + 4], thresh: th[id] ?? null, raw, raw32: raw % 2 ** 32, raw16: raw % 65536, raw8: d[o + 5] });
  }
  return out;
}

// NVMe 健康日志（512 字节，NVMe 规范 Log Page 02h）
function parseNvme(hex) {
  const b = hexBuf(hex);
  if (b.length < 512) return null;
  const u128 = (o) => Number(b.readBigUInt64LE(o)) + Number(b.readBigUInt64LE(o + 8)) * 2 ** 64;
  const k = b.readUInt16LE(1);
  return {
    critical: b[0], tempC: k ? k - 273 : null, spare: b[3], spareThresh: b[4], used: b[5],
    readBytes: u128(32) * 512000, writtenBytes: u128(48) * 512000, powerCycles: u128(112), hours: u128(128),
    unsafe: u128(144), mediaErrors: u128(160), errLog: u128(176), warnTempMin: b.readUInt32LE(192), critTempMin: b.readUInt32LE(196),
  };
}

const arr = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
const size = (b) => { b = Number(b) || 0; if (!b) return ''; const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']; let i = 0; while (b >= 1000 && i < u.length - 1) { b /= 1000; i++; } return `${b >= 100 || i === 0 ? Math.round(b) : b.toFixed(1)} ${u[i]}`; };
const hoursText = (h) => { h = Number(h) || 0; if (!h) return ''; const d = Math.floor(h / 24); return d >= 365 ? `${h.toLocaleString('en-US')} 小时（约 ${(h / 8766).toFixed(1)} 年）` : d >= 1 ? `${h.toLocaleString('en-US')} 小时（约 ${d} 天）` : `${h} 小时`; };
const num = (n) => Number(n).toLocaleString('en-US');

// 判断硬盘种类：nvme / sata（SATA 固态）/ ssd（其它接口的固态，如 USB）/ hdd / unknown
function classify(d) {
  const text = `${d.name || ''} ${d.model || ''} ${d.pnp || ''}`;
  const ids = new Set((d.smart || []).map((a) => a.id));
  const nvme = d.bus === 17 || !!d.nvme || /nvme/i.test(text);
  const hddByAttr = [...ids].filter((i) => HDD_HINT_ATTRS.has(i)).length >= 3 && ![...ids].some((i) => [169, 173, 177, 202, 231, 233].includes(i));
  const ssd = nvme || d.media === 4 || d.media === 5 || (d.media !== 3 && !hddByAttr && ([...ids].some((i) => SSD_HINT_ATTRS.has(i)) || /\bssd\b|solid state|固态/i.test(text)));
  const hdd = !ssd && (d.media === 3 || (d.rpm > 0 && d.rpm < 100000) || hddByAttr);
  const bus = BUS[d.bus] || d.iface || '';
  if (nvme) return { kind: 'nvme', label: 'NVMe 固态硬盘', bus: d.bus === 7 ? 'USB（NVMe）' : 'NVMe' };
  // 通过 ATA 读到 S.M.A.R.T. 的（包括 RAID 模式下的 SATA 盘）也算 SATA
  const sata = [3, 11].includes(d.bus) || /^(IDE|SATA|ATA)$/i.test(d.iface || '') || (d.bus === 8 && (d.smart || []).length > 0);
  if (ssd) return sata ? { kind: 'sata', label: 'SATA 固态硬盘', bus: 'SATA' } : { kind: 'ssd', label: `固态硬盘${bus ? `（${bus}）` : ''}`, bus };
  if (hdd) return { kind: 'hdd', label: sata || !bus ? '机械硬盘' : `机械硬盘（${bus}）`, bus: sata ? 'SATA' : bus };
  return { kind: 'unknown', label: bus === 'USB' ? 'USB 存储设备' : '硬盘', bus };
}

// 评估一块硬盘
function evaluate(d) {
  const c = classify(d);
  const issues = [];
  const add = (level, title, detail = '') => issues.push({ level, title, detail });
  const metrics = [];
  const m = (k, v) => { if (v !== '' && v != null) metrics.push([k, String(v)]); };
  let life = null, temp = null, hours = null, detailed = false;
  const attr = (id) => (d.smart || []).find((a) => a.id === id);

  if (d.nvmeLog) {
    // ---- NVMe 健康日志 ----
    const n = d.nvmeLog; detailed = true;
    life = Math.max(0, 100 - n.used); temp = n.tempC; hours = n.hours;
    if (n.critical & 1) add('bad', '剩余备用空间低于安全阈值', `可用备用空间 ${n.spare}%，阈值 ${n.spareThresh}%。硬盘的坏块已经用掉了大部分备用空间，随时可能出现数据损坏，请立即备份并更换硬盘。`);
    if (n.critical & 4) add('bad', '硬盘报告可靠性下降', '硬盘检测到严重的介质错误或内部错误，主控已经认为它不可靠。请立即备份重要数据并更换硬盘。');
    if (n.critical & 8) add('bad', '硬盘已进入只读模式', '硬盘为了保护数据停止了写入，通常是寿命耗尽或严重故障。请尽快把数据复制出来。');
    if (n.critical & 2) add('warn', '温度超过了警告阈值', '请检查散热：笔记本清理风扇和出风口，台式机给 M.2 硬盘加装散热片或改善机箱风道。');
    if (n.critical & 16) add('warn', '断电保护电路故障', '硬盘的掉电保护电容出现问题，突然断电时可能丢失数据。');
    if (!(n.critical & 1) && n.spare < 100 && n.spare <= n.spareThresh + 10) add('warn', `可用备用空间只剩 ${n.spare}%`, `阈值是 ${n.spareThresh}%。备用空间用于替换坏块，下降说明坏块在增加，建议备份数据并关注变化。`);
    if (n.used >= 100) add('warn', '已超过厂商设计的写入寿命', `已用寿命 ${n.used}%。硬盘还能继续使用，但出错的可能性会增加，建议备份重要数据并考虑更换。`);
    else if (n.used >= 90) add('warn', `剩余寿命只有 ${life}%`, '建议备份重要数据，准备更换硬盘。');
    if (n.mediaErrors > 0) add('warn', `出现过 ${num(n.mediaErrors)} 次数据完整性错误`, '硬盘读写时遇到了无法纠正的数据错误，可能导致文件损坏。如果次数继续增加，请备份数据并更换硬盘。');
    if (temp != null && temp >= 70 && !(n.critical & 2)) add('warn', `温度偏高（${temp}°C）`, '长时间高温会让固态硬盘降速并缩短寿命，请检查散热。');
    if (n.critTempMin > 0) add('info', `曾在严重高温下工作 ${num(n.critTempMin)} 分钟`, '硬盘曾经过热，请检查散热。');
    m('剩余寿命', `${life}%（已用 ${n.used}%）`); m('可用备用空间', `${n.spare}%（阈值 ${n.spareThresh}%）`);
    m('温度', temp != null ? `${temp}°C` : ''); m('通电时间', hoursText(n.hours)); m('通电次数', num(n.powerCycles));
    m('总写入量', size(n.writtenBytes)); m('总读取量', size(n.readBytes)); m('意外断电次数', num(n.unsafe));
    m('数据完整性错误', num(n.mediaErrors)); m('错误日志条目', num(n.errLog));
    if (n.unsafe > 0 && n.powerCycles > 0 && n.unsafe / n.powerCycles > 0.3 && n.unsafe >= 50) add('info', `意外断电 ${num(n.unsafe)} 次`, '经常直接断电或强制关机会增加数据损坏的风险，请尽量正常关机。');
  } else if ((d.smart || []).length) {
    // ---- S.M.A.R.T.（SATA 固态 / 机械硬盘） ----
    detailed = true;
    const failing = d.smart.filter((a) => a.thresh > 0 && a.value > 0 && a.value <= a.thresh && a.thresh < 254);
    if (d.predict || failing.length) add('bad', '硬盘的 S.M.A.R.T. 预测即将出现故障', (failing.length ? `以下项目已低于厂商设定的阈值：${failing.map((a) => `${a.name}（${a.id}）`).join('、')}。` : '') + '请立即备份重要数据并更换硬盘。');
    const realloc = attr(5), pending = attr(197), uncorr = attr(198), rep = attr(187), crc = attr(199), spin = attr(10);
    const r5 = realloc ? realloc.raw32 : 0, r197 = pending ? pending.raw32 : 0, r198 = uncorr ? uncorr.raw32 : 0;
    if (c.kind === 'hdd' || c.kind === 'unknown') {
      if (r197 + r198 >= 10 || r5 >= 100) add('bad', '硬盘的坏道较多', `重新分配的扇区 ${num(r5)} 个，待映射的扇区 ${num(r197)} 个，无法纠正的扇区 ${num(r198)} 个。坏道通常会继续增加，请立即备份重要数据并更换硬盘。`);
      else if (r197 + r198 > 0) add('warn', '硬盘有不稳定的扇区（疑似坏道）', `待映射的扇区 ${num(r197)} 个，无法纠正的扇区 ${num(r198)} 个。这些扇区读取失败，可能导致文件损坏、卡顿。请备份重要数据，并留意数量是否增加。`);
      else if (r5 > 0) add('warn', `硬盘已经替换过 ${num(r5)} 个坏扇区`, '硬盘发现了坏扇区并用备用扇区替换了，目前数据没有受影响。数量增加时说明硬盘在老化，建议备份重要数据。');
      if (spin && spin.raw32 > 0) add('warn', `起旋重试 ${num(spin.raw32)} 次`, '硬盘电机启动不顺利，常见原因是供电不足或电机老化。');
    } else {
      if (r5 + r197 + r198 > 0) add(r197 + r198 > 0 ? 'warn' : 'info', '固态硬盘出现了坏块', `重新分配 ${num(r5)} 个，待处理 ${num(r197)} 个，无法纠正 ${num(r198)} 个。少量坏块会由备用空间替换；如果持续增加，请备份数据并考虑更换。`);
    }
    if (rep && rep.raw32 > 0) add('warn', `出现过 ${num(rep.raw32)} 次无法纠正的错误`, '硬盘读取数据时遇到了无法纠正的错误，可能导致文件损坏。请备份重要数据。');
    if (crc && crc.raw32 > 0) add('info', `数据传输错误 ${num(crc.raw32)} 次（UltraDMA CRC）`, '通常不是硬盘本身的问题，而是 SATA 数据线、接口接触不良或主板接口问题。如果数量还在增加，请更换数据线或换一个 SATA 接口。');
    if (c.kind !== 'hdd') {
      for (const id of LIFE_ATTRS) { const a = attr(id); if (a && a.value > 0 && a.value <= 100) { life = a.value; break; } }
      if (life != null && life <= 10) add('warn', `剩余寿命只有 ${life}%`, '固态硬盘的写入寿命快用完了，请备份重要数据并准备更换。');
    }
    const t = attr(194) || attr(190);
    if (t) { const v = t.raw8; if (v > 0 && v < 120) temp = v; }
    const h = attr(9); if (h) hours = h.raw32 > 1e6 ? null : h.raw32;
    if (temp != null && temp >= (c.kind === 'hdd' ? 55 : 65)) add('warn', `温度偏高（${temp}°C）`, c.kind === 'hdd' ? '机械硬盘长期高于 50°C 会缩短寿命，请改善机箱散热。' : '请检查散热。');
    if (c.kind === 'hdd' && hours >= 40000) add('info', `已通电约 ${(hours / 8766).toFixed(1)} 年`, '机械硬盘用得越久出故障的可能性越大，重要数据请定期备份。');
    if (life != null) m('剩余寿命', `${life}%`);
    m('温度', temp != null ? `${temp}°C` : ''); m('通电时间', hoursText(hours)); m('通电次数', attr(12) ? num(attr(12).raw32) : '');
    if (c.kind === 'hdd' || r5) m('重新分配的扇区', num(r5));
    if (pending) m('待映射扇区', num(r197));
    if (uncorr) m('无法纠正的扇区', num(r198));
    if (crc) m('CRC 错误', num(crc.raw32));
    if (c.kind === 'hdd' && attr(193)) m('磁头加载 / 卸载', num(attr(193).raw32));
  }

  // ---- Windows 存储可靠性计数器（没有 S.M.A.R.T. / NVMe 日志时作为后备） ----
  const rel = d.rel;
  if (rel) {
    if (!detailed) {
      detailed = true;
      if (rel.wear != null && Number(rel.wear) >= 0 && Number(rel.wear) <= 100 && (c.kind !== 'hdd')) life = 100 - Number(rel.wear);
      if (rel.temp > 0) temp = Number(rel.temp);
      if (rel.hours > 0) hours = Number(rel.hours);
      if (life != null) { m('剩余寿命', `${life}%`); if (life <= 10) add('warn', `剩余寿命只有 ${life}%`, '请备份重要数据并准备更换硬盘。'); }
      m('温度', temp != null ? `${temp}°C` : ''); m('通电时间', hoursText(hours));
      if (rel.startStop > 0) m('启停次数', num(rel.startStop));
      if (temp != null && temp >= (c.kind === 'hdd' ? 55 : 70)) add('warn', `温度偏高（${temp}°C）`, '请检查散热。');
    }
    const re = Number(rel.readErr) || 0, we = Number(rel.writeErr) || 0;
    if (re + we > 0 && !issues.some((i) => /无法纠正/.test(i.title))) add('warn', `出现过无法纠正的读写错误（读 ${num(re)} 次，写 ${num(we)} 次）`, '可能导致文件损坏，请备份重要数据。');
  }

  // ---- 读不到 NVMe 健康日志的原因 ----
  if (d.nvmeErr && !d.nvmeLog) {
    const code = String(d.nvmeErr).replace(/^ERR:/, '');
    const why = { 1: '当前的 NVMe 驱动不支持读取健康信息（常见于 Intel RST / VMD 或厂商自带的驱动）', 50: '当前的 NVMe 驱动不支持读取健康信息（常见于 Intel RST / VMD 或厂商自带的驱动）', 5: '没有权限访问这块硬盘', 2: '找不到这块硬盘', 87: '驱动不接受这个查询' }[code];
    add('info', '无法读取 NVMe 健康日志', `${why || '错误：' + code}。${rel ? '已改用 Windows 的可靠性数据。' : ''}`);
  }
  // ---- Windows 报告的状态 ----
  if (d.health === 2 || d.status === 'Pred Fail' || arr(d.op).includes(5)) {
    if (!issues.some((i) => i.level === 'bad')) add('bad', 'Windows 报告这块硬盘不健康', '系统检测到硬盘即将出现故障。请立即备份重要数据并更换硬盘。');
  } else if (d.health === 1 || arr(d.op).includes(3)) {
    if (!issues.some((i) => i.level !== 'info')) add('warn', 'Windows 报告这块硬盘需要注意', '系统检测到硬盘状态异常，建议读取详细数据查看原因，并备份重要数据。');
  }
  // ---- 硬盘错误事件 ----
  const ev = arr(d.events);
  if (ev.length) {
    const bad = ev.filter((e) => e.id === 7 || e.id === 51).length, retry = ev.filter((e) => e.id === 153).length, ctl = ev.filter((e) => e.id === 11).length;
    const parts = [bad && `坏块或读写失败 ${bad} 次`, retry && `读写重试 ${retry} 次`, ctl && `控制器错误 ${ctl} 次`].filter(Boolean).join('，');
    add(bad ? 'warn' : 'info', '最近 30 天系统记录了这块硬盘的错误', parts + '。' + (bad ? '读写失败会导致卡顿和文件损坏，请备份重要数据。' : '偶尔出现可以忽略；经常出现时检查数据线、供电，或者更新存储驱动。'));
  }
  // macOS
  if (d.macSmart) {
    if (d.macSmart === 'Failing') add('bad', 'S.M.A.R.T. 状态：即将故障', '硬盘报告即将出现故障。请立即用「时间机器」或其它方式备份数据，并更换硬盘。');
    else if (d.macSmart === 'Verified') detailed = true;
  }

  const status = issues.some((i) => i.level === 'bad') ? 'bad' : issues.some((i) => i.level === 'warn') ? 'warn'
    : detailed || (d.health === 0 && d.bus !== 7) ? 'good' : 'unknown'; // USB 设备 Windows 也报告「正常」，但没有实际依据
  return {
    id: String(d.id ?? ''), name: d.name || d.model || '硬盘', kind: c.kind, kindLabel: c.label, bus: c.bus, size: size(d.size),
    letters: arr(d.letters).join(' '), fw: d.fw || '', serial: d.serial || '', status, life, temp, hours, detailed,
    issues, metrics,
    smart: (d.smart || []).map((a) => ({ id: a.id, name: a.name, value: a.value, worst: a.worst, thresh: a.thresh, raw: a.raw, failing: a.thresh > 0 && a.value > 0 && a.value <= a.thresh && a.thresh < 254 })),
    note: !detailed && /USB/.test(c.bus) ? '大部分 USB 存储设备（U 盘、移动硬盘盒）不支持读取健康数据。' : '',
  };
}

// ---------------- Windows ----------------
async function collectWin() {
  const r = await ps(String.raw`
$r = @{}
$r.pd = @(); try { $r.pd = @(Get-CimInstance -Namespace root\Microsoft\Windows\Storage -ClassName MSFT_PhysicalDisk -ErrorAction Stop | ForEach-Object {
  @{ id = [string]$_.DeviceId; name = [string]$_.FriendlyName; model = [string]$_.Model; media = [int]$_.MediaType; bus = [int]$_.BusType; size = [double]$_.Size
     health = [int]$_.HealthStatus; op = @($_.OperationalStatus | ForEach-Object { [int]$_ }); rpm = [double]$_.SpindleSpeed; fw = [string]$_.FirmwareVersion; serial = ([string]$_.SerialNumber).Trim() } }) } catch {}
$r.dd = @(Get-CimInstance Win32_DiskDrive -ErrorAction SilentlyContinue | ForEach-Object {
  $d = $_; $letters = @()
  foreach ($p in @(Get-CimAssociatedInstance -InputObject $d -ResultClassName Win32_DiskPartition -ErrorAction SilentlyContinue)) {
    foreach ($l in @(Get-CimAssociatedInstance -InputObject $p -ResultClassName Win32_LogicalDisk -ErrorAction SilentlyContinue)) { $letters += [string]$l.DeviceID } }
  @{ idx = [int]$d.Index; model = [string]$d.Model; pnp = [string]$d.PNPDeviceID; status = [string]$d.Status; iface = [string]$d.InterfaceType; size = [double]$d.Size
     fw = [string]$d.FirmwareRevision; serial = ([string]$d.SerialNumber).Trim(); letters = @($letters | Sort-Object) } })
$r.events = @()
try { $r.events = @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; ProviderName = 'disk'; Id = 7, 11, 51, 153; StartTime = (Get-Date).AddDays(-30) } -MaxEvents 500 -ErrorAction Stop | ForEach-Object {
  @{ id = $_.Id; disk = [regex]::Match(([string]$_.Properties[0].Value + ' ' + [string]$_.Message), 'Harddisk(\d+)').Groups[1].Value } }) } catch {}
$r | ConvertTo-Json -Depth 5 -Compress`, 120000);
  try { return JSON.parse(r.stdout.trim()); } catch { return { error: (r.stderr || r.stdout || '').trim().slice(0, 500) || '读取硬盘信息失败' }; }
}

// 管理员：S.M.A.R.T.、NVMe 健康日志、存储可靠性计数器
const NVME_CS = String.raw`
using System;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class AiToolsNvme {
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern SafeFileHandle CreateFile(string name, uint access, uint share, IntPtr sa, uint disposition, uint flags, IntPtr template);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool DeviceIoControl(SafeFileHandle h, uint code, byte[] inBuf, int inSize, byte[] outBuf, int outSize, out int returned, IntPtr overlapped);
  // 读取 NVMe 健康日志（Log Page 02h），返回 512 字节的十六进制，失败返回 ERR:错误码
  public static string Health(int disk) {
    using (SafeFileHandle h = CreateFile(@"\\.\PhysicalDrive" + disk, 0xC0000000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero)) {
      if (h.IsInvalid) return "ERR:" + Marshal.GetLastWin32Error();
      byte[] q = new byte[48 + 512];
      BitConverter.GetBytes(50).CopyTo(q, 0);   // StorageDeviceProtocolSpecificProperty
      BitConverter.GetBytes(0).CopyTo(q, 4);    // PropertyStandardQuery
      BitConverter.GetBytes(3).CopyTo(q, 8);    // ProtocolTypeNvme
      BitConverter.GetBytes(2).CopyTo(q, 12);   // NVMeDataTypeLogPage
      BitConverter.GetBytes(2).CopyTo(q, 16);   // NVME_LOG_PAGE_HEALTH_INFO
      BitConverter.GetBytes(40).CopyTo(q, 24);  // ProtocolDataOffset
      BitConverter.GetBytes(512).CopyTo(q, 28); // ProtocolDataLength
      byte[] o = new byte[q.Length];
      int n;
      if (!DeviceIoControl(h, 0x2D1400, q, q.Length, o, o.Length, out n, IntPtr.Zero)) return "ERR:" + Marshal.GetLastWin32Error();
      int off = BitConverter.ToInt32(o, 24), len = BitConverter.ToInt32(o, 28);
      if (len < 512 || 8 + off + 512 > o.Length) return "ERR:short";
      return BitConverter.ToString(o, 8 + off, 512).Replace("-", "");
    }
  }
}`;

// nvmeIds：快速检查（CIM 的 BusType = 17）认出的 NVMe 硬盘编号。
// 不在脚本里用 Get-PhysicalDisk 的 BusType 判断：它返回的是文字 "NVMe"，转成数字会出错。
// 每一部分单独 try，一部分失败不影响其它部分。
function deepScript(nvmeIds = []) {
  const ids = nvmeIds.map(Number).filter((n) => Number.isInteger(n) && n >= 0);
  return String.raw`$out = @{ smart = @(); rel = @(); nvme = @() }
$hex = { param($b) if ($b) { [BitConverter]::ToString([byte[]]$b) -replace '-', '' } else { '' } }
$st = @{}; try { Get-CimInstance -Namespace root\wmi -ClassName MSStorageDriver_FailurePredictStatus -ErrorAction Stop | ForEach-Object { $st[[string]$_.InstanceName] = [bool]$_.PredictFailure } } catch {}
$th = @{}; try { Get-CimInstance -Namespace root\wmi -ClassName MSStorageDriver_FailurePredictThresholds -ErrorAction Stop | ForEach-Object { $th[[string]$_.InstanceName] = & $hex $_.VendorSpecific } } catch {}
try { Get-CimInstance -Namespace root\wmi -ClassName MSStorageDriver_FailurePredictData -ErrorAction Stop | ForEach-Object {
  $n = [string]$_.InstanceName; $out.smart += @{ inst = $n; data = (& $hex $_.VendorSpecific); thresh = $th[$n]; predict = [bool]$st[$n] } } } catch {}
try { foreach ($k in @($st.Keys)) { if (-not ($out.smart | Where-Object { $_.inst -eq $k })) { $out.smart += @{ inst = $k; data = ''; thresh = ''; predict = [bool]$st[$k] } } } } catch {}
$disks = @(); try { $disks = @(Get-PhysicalDisk -ErrorAction Stop) } catch {}
foreach ($p in $disks) {
  try { $c = $p | Get-StorageReliabilityCounter -ErrorAction Stop
    $out.rel += @{ id = [string]$p.DeviceId; temp = $c.Temperature; tempMax = $c.TemperatureMax; wear = $c.Wear; readErr = $c.ReadErrorsUncorrected; writeErr = $c.WriteErrorsUncorrected
      hours = $c.PowerOnHours; startStop = $c.StartStopCycleCount; loadUnload = $c.LoadUnloadCycleCount } } catch {}
}
$nv = @(${ids.join(', ')})
if ($nv.Count) {
  $cs = @'
${NVME_CS}
'@
  $ok = $true
  try { Add-Type -TypeDefinition $cs -ErrorAction Stop } catch { $ok = $false; $out.nvmeError = $_.Exception.Message }
  if ($ok) { foreach ($i in $nv) { try { $out.nvme += @{ id = [string]$i; log = [AiToolsNvme]::Health([int]$i) } } catch { $out.nvme += @{ id = [string]$i; log = 'ERR:' + $_.Exception.Message } } } }
}
$out`;
}

// 把读取的信息组合成每块硬盘的数据
function mergeWin(facts, deep) {
  const pd = arr(facts.pd), dd = arr(facts.dd), events = arr(facts.events);
  const ids = pd.length ? pd.map((p) => Number(p.id)) : dd.map((x) => x.idx);
  return ids.map((idx) => {
    const p = pd.find((x) => Number(x.id) === idx) || {};
    const w = dd.find((x) => x.idx === idx) || {};
    const d = {
      id: idx, name: (p.name || w.model || '').trim(), model: p.model || w.model, media: p.media ?? 0, bus: p.bus ?? 0, size: p.size || w.size,
      health: p.health ?? null, op: p.op, rpm: p.rpm || 0, fw: (p.fw || w.fw || '').trim(), serial: p.serial || w.serial || '',
      pnp: w.pnp || '', status: w.status || '', iface: w.iface || '', letters: w.letters,
      events: events.filter((e) => String(e.disk) === String(idx)),
    };
    if (deep) {
      const pnp = String(w.pnp || '').toUpperCase();
      const s = arr(deep.smart).find((x) => pnp && String(x.inst || '').toUpperCase().replace(/_\d+$/, '') === pnp);
      if (s) { d.smart = parseSmart(s.data, s.thresh); d.predict = !!s.predict; }
      const r = arr(deep.rel).find((x) => Number(x.id) === idx);
      if (r) d.rel = r;
      const n = arr(deep.nvme).find((x) => Number(x.id) === idx);
      if (n && n.log && !/^ERR/.test(n.log)) { d.nvmeLog = parseNvme(n.log); d.nvme = true; }
      else if (n) d.nvmeErr = n.log;
    }
    return d;
  });
}

// ---------------- macOS ----------------
async function plist(args) {
  const xml = await run('diskutil', [args[0], '-plist', ...args.slice(1)]); // -plist 必须紧跟在子命令后面
  if (!xml) return null;
  return new Promise((resolve) => {
    const p = execFile('plutil', ['-convert', 'json', '-o', '-', '-'], { maxBuffer: 32 * 1024 * 1024 }, (err, out) => { try { resolve(err ? null : JSON.parse(out)); } catch { resolve(null); } });
    p.stdin.end(xml);
  });
}
async function collectMac() {
  const list = await plist(['list', 'physical']);
  const out = [];
  for (const id of arr(list && list.WholeDisks)) {
    const i = await plist(['info', id]);
    if (!i || i.VirtualOrPhysical === 'Virtual' || /disk image/i.test(i.BusProtocol || '')) continue;
    out.push(i);
  }
  return out;
}
function mergeMac(infos) {
  return infos.map((i) => {
    const proto = String(i.BusProtocol || '');
    const nvme = i.SolidState && /PCI|Apple Fabric|NVMe/i.test(proto);
    const sata = /SATA/i.test(proto);
    return {
      id: i.DeviceIdentifier, name: i.MediaName || i.IORegistryEntryName || i.DeviceIdentifier, size: i.TotalSize || i.Size,
      media: i.SolidState ? 4 : (i.SolidState === false && (i.Internal || sata) ? 3 : 0), bus: nvme ? 17 : sata ? 11 : /USB/i.test(proto) ? 7 : 0,
      iface: proto === 'Apple Fabric' ? 'Apple Fabric' : proto, macSmart: i.SMARTStatus, letters: [i.DeviceIdentifier],
    };
  });
}

// ---------------- 入口 ----------------
let lastFacts = null, lastDeep = null;
function summarize(disks, extra = {}) {
  const count = (s) => disks.filter((d) => d.status === s).length;
  return { platform, disks, bad: count('bad'), warn: count('warn'), good: count('good'), unknown: count('unknown'), ...extra };
}

async function check() {
  if (platform === 'win32') {
    const facts = await collectWin();
    if (facts.error) return { error: facts.error };
    lastFacts = facts;
    const disks = mergeWin(facts, lastDeep).map(evaluate);
    if (!disks.length) return { error: '没有读取到硬盘信息' };
    return summarize(disks, { deepAvailable: true, deepDone: !!lastDeep });
  }
  if (platform === 'darwin') {
    const disks = mergeMac(await collectMac()).map(evaluate);
    if (!disks.length) return { error: '没有读取到硬盘信息' };
    return summarize(disks, { deepAvailable: false, macNote: true });
  }
  return { unsupported: true };
}

async function deepCheck() {
  if (platform !== 'win32') return { unsupported: true };
  const facts = lastFacts || await collectWin();
  if (facts.error) return { error: facts.error };
  const nvmeIds = arr(facts.pd).filter((p) => Number(p.bus) === 17).map((p) => Number(p.id));
  const r = await psElevated(deepScript(nvmeIds), 180000);
  if (r.canceled) return { canceled: true };
  if (r.error) return { error: r.error };
  lastFacts = facts; lastDeep = r;
  const disks = mergeWin(facts, r).map(evaluate);
  return summarize(disks, { deepAvailable: true, deepDone: true, nvmeError: r.nvmeError || '' });
}

// 文字版（复制结果用）
function toText(res) {
  const st = { good: '良好', warn: '注意', bad: '危险', unknown: '未知' };
  const lines = ['硬盘健康检查', ''];
  for (const d of res.disks) {
    lines.push(`${d.name}  ${d.size}  ${d.kindLabel}${d.letters ? '  ' + d.letters : ''}`, `  健康状态：${st[d.status]}${d.life != null ? `（剩余寿命 ${d.life}%）` : ''}`);
    for (const [k, v] of d.metrics) lines.push(`  ${k}：${v}`);
    for (const i of d.issues) lines.push(`  [${st[i.level] || '信息'}] ${i.title}${i.detail ? '：' + i.detail : ''}`);
    lines.push('');
  }
  return lines.join('\n');
}

module.exports = {
  supported: () => platform === 'win32' || platform === 'darwin', check, deepCheck, toText,
  _test: { parseSmart, parseNvme, classify, evaluate, mergeWin, mergeMac, deepScript, NVME_CS,
    setPlatform: (p) => { platform = p; }, setPs: (fn, el) => { ps = fn; if (el) psElevated = el; }, setRun: (fn) => { run = fn; }, reset: () => { lastFacts = null; lastDeep = null; } },
};
