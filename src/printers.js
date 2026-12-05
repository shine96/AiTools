// 网络打印机：按 IP + 子网掩码扫描局域网 → 识别型号 → 添加到系统；缺少驱动时从驱动天空（drvsky.com）下载
//
// 识别：TCP 端口 9100（RAW / JetDirect）、631（IPP）、515（LPD）；
//       IPP Get-Printer-Attributes 读取型号和是否支持免驱打印，SNMP（public）作为补充
// 添加：
//   macOS：支持免驱（AirPrint / IPP Everywhere）→ lpadmin -m everywhere；否则用已安装的 PPD；再否则用通用驱动
//   Windows：支持免驱 → Add-Printer -IppURL（Microsoft IPP 类驱动）；否则用已安装 / 系统自带的驱动；
//            再否则从驱动天空下载厂商驱动（下载前后都由用户确认，运行前检查数字签名）
const os = require('os');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const net = require('net');
const http = require('http');
const dgram = require('dgram');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');
const isWin = process.platform === 'win32';
const isMac = process.platform === 'darwin';
// CUPS 命令的位置（macOS 固定在 /usr/bin、/usr/sbin；Linux 发行版各不相同）
function cupsBin(name) {
  for (const d of ['/usr/sbin', '/usr/bin', '/sbin', '/bin', '/usr/local/sbin', '/usr/local/bin']) {
    const p = path.join(d, name);
    if (fs.existsSync(p)) return p;
  }
  return null;
}
const win = require('./winps');

const run = (cmd, args, opts = {}) => new Promise((resolve) =>
  execFile(cmd, args, { maxBuffer: 32 * 1024 * 1024, timeout: 120000, ...opts }, (err, stdout, stderr) =>
    resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || '') })));

// ---------------- 网段 ----------------
const ip2n = (ip) => ip.split('.').reduce((a, b) => (a * 256) + Number(b), 0);
const n2ip = (n) => [24, 16, 8, 0].map((s) => Math.floor(n / 2 ** s) % 256).join('.');
const isIp = (s) => /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.test(s) && s.split('.').every((x) => Number(x) <= 255);
const MAX_HOSTS = 4094; // 最大 /20，避免一次扫描几万个地址

// 子网掩码支持 255.255.255.0、/24、24 三种写法
function parseMask(mask) {
  const m = String(mask || '').trim().replace(/^\//, '');
  if (/^\d{1,2}$/.test(m) && Number(m) <= 32) return Number(m);
  if (!isIp(m)) return null;
  const n = ip2n(m);
  const bits = n.toString(2).padStart(32, '0');
  if (!/^1*0*$/.test(bits)) return null; // 不是连续的 1
  return bits.indexOf('0') < 0 ? 32 : bits.indexOf('0');
}

function parseRange(ip, mask) {
  if (!isIp(String(ip || '').trim())) return { error: 'IP 地址格式不正确' };
  const prefix = parseMask(mask);
  if (prefix == null) return { error: '子网掩码格式不正确，例如 255.255.255.0 或 /24' };
  const size = 2 ** (32 - prefix);
  const network = Math.floor(ip2n(ip.trim()) / size) * size;
  const first = prefix >= 31 ? network : network + 1;
  const last = prefix >= 31 ? network + size - 1 : network + size - 2;
  const hosts = last - first + 1;
  return { prefix, network: n2ip(network), broadcast: n2ip(network + size - 1), first: n2ip(first), last: n2ip(last), hosts,
    tooLarge: hosts > MAX_HOSTS, mask: n2ip(prefix ? (2 ** 32 - 2 ** (32 - prefix)) : 0) };
}

// 本机的内网网卡（IPv4，非回环）
function interfaces() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' && a.family !== 4) continue;
      if (a.internal || a.address.startsWith('169.254.')) continue;
      const r = parseRange(a.address, a.netmask);
      out.push({ name, address: a.address, netmask: a.netmask, prefix: r.prefix, mac: a.mac, range: r });
    }
  }
  // 常见的虚拟网卡（VPN、虚拟机、Docker）排到后面
  const virt = /utun|tun|tap|vmnet|vbox|virtual|docker|bridge|vEthernet|wsl|zerotier|tailscale|hyper-v|loopback/i;
  return out.sort((a, b) => virt.test(a.name) - virt.test(b.name));
}

// ---------------- 端口探测 ----------------
let unreachable = 0; // macOS 未授权「本地网络」时，所有连接都会立即返回 EHOSTUNREACH
function tcpOpen(host, port, timeout = 700) {
  return new Promise((resolve) => {
    const s = new net.Socket();
    let done = false;
    const end = (ok) => { if (done) return; done = true; s.destroy(); resolve(ok); };
    s.setTimeout(timeout);
    s.once('connect', () => end(true));
    s.once('timeout', () => end(false));
    s.once('error', (e) => { if (e && e.code === 'EHOSTUNREACH') unreachable++; end(false); });
    s.connect(port, host);
  });
}

// ---------------- IPP ----------------
const IPP_ATTRS = ['printer-make-and-model', 'printer-device-id', 'printer-name', 'printer-info', 'printer-location', 'document-format-supported',
  'printer-uuid', 'color-supported', 'sides-supported', 'printer-more-info', 'urf-supported', 'printer-state', 'printer-firmware-string-version'];

function ippRequest(uri) {
  const parts = [Buffer.from([0x02, 0x00, 0x00, 0x0b, 0x00, 0x00, 0x00, 0x01, 0x01])]; // IPP 2.0 Get-Printer-Attributes，operation 属性组
  const attr = (tag, name, value) => {
    const n = Buffer.from(name), v = Buffer.from(value);
    const b = Buffer.alloc(1 + 2 + n.length + 2 + v.length);
    b[0] = tag; b.writeUInt16BE(n.length, 1); n.copy(b, 3); b.writeUInt16BE(v.length, 3 + n.length); v.copy(b, 5 + n.length);
    parts.push(b);
  };
  attr(0x47, 'attributes-charset', 'utf-8');
  attr(0x48, 'attributes-natural-language', 'en');
  attr(0x45, 'printer-uri', uri);
  IPP_ATTRS.forEach((a, i) => attr(0x44, i === 0 ? 'requested-attributes' : '', a));
  parts.push(Buffer.from([0x03]));
  return Buffer.concat(parts);
}

function ippParse(buf) {
  const out = {};
  if (buf.length < 9) return out;
  out._status = buf.readUInt16BE(2);
  let i = 8, last = null;
  while (i < buf.length) {
    const tag = buf[i++];
    if (tag === 0x03) break;
    if (tag < 0x10) continue; // 属性组分隔
    if (i + 2 > buf.length) break;
    const nl = buf.readUInt16BE(i); i += 2;
    const name = buf.toString('utf8', i, i + nl); i += nl;
    if (i + 2 > buf.length) break;
    const vl = buf.readUInt16BE(i); i += 2;
    const raw = buf.subarray(i, i + vl); i += vl;
    let v;
    if (tag === 0x21 || tag === 0x23) v = vl === 4 ? raw.readInt32BE(0) : null;
    else if (tag === 0x22) v = raw[0] === 1;
    else if (tag >= 0x40) v = raw.toString('utf8');
    else continue;
    const key = name || last;
    if (!key) continue;
    last = key;
    if (name && !(key in out)) out[key] = v;
    else if (Array.isArray(out[key])) out[key].push(v);
    else out[key] = [out[key], v];
  }
  return out;
}

function ippQuery(ip, port = 631, p = '/ipp/print', timeout = 3000) {
  return new Promise((resolve) => {
    const body = ippRequest(`ipp://${ip}:${port}${p}`);
    const req = http.request({ host: ip, port, path: p, method: 'POST', timeout,
      headers: { 'Content-Type': 'application/ipp', 'Content-Length': body.length } }, (res) => {
      const chunks = [];
      res.on('data', (c) => { chunks.push(c); if (chunks.reduce((a, b) => a + b.length, 0) > 512 * 1024) req.destroy(); });
      res.on('end', () => {
        if (res.statusCode !== 200) return resolve(null);
        const a = ippParse(Buffer.concat(chunks));
        resolve(a._status != null && a._status < 0x0400 && a['printer-make-and-model'] ? { ...a, _path: p } : null);
      });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
    req.end(body);
  });
}

async function ippProbe(ip) {
  for (const p of ['/ipp/print', '/ipp', '/ipp/printer', '/printers/']) {
    const r = await ippQuery(ip, 631, p);
    if (r) return r;
  }
  return null;
}

// ---------------- SNMP（v1，community=public）----------------
function berLen(n) { return n < 128 ? Buffer.from([n]) : n < 256 ? Buffer.from([0x81, n]) : Buffer.from([0x82, n >> 8, n & 255]); }
const tlv = (tag, ...bufs) => { const v = Buffer.concat(bufs); return Buffer.concat([Buffer.from([tag]), berLen(v.length), v]); };
function berOid(oid) {
  const p = oid.split('.').map(Number);
  const bytes = [p[0] * 40 + p[1]];
  for (const x of p.slice(2)) {
    const enc = [x & 127]; let y = Math.floor(x / 128);
    while (y) { enc.unshift((y & 127) | 128); y = Math.floor(y / 128); }
    bytes.push(...enc);
  }
  return tlv(0x06, Buffer.from(bytes));
}
function snmpGet(ip, oid, timeout = 1200) {
  return new Promise((resolve) => {
    const id = crypto.randomInt(1, 0x7fffffff);
    const idBuf = Buffer.alloc(4); idBuf.writeInt32BE(id);
    const msg = tlv(0x30, tlv(0x02, Buffer.from([0])), tlv(0x04, Buffer.from('public')),
      tlv(0xa0, tlv(0x02, idBuf), tlv(0x02, Buffer.from([0])), tlv(0x02, Buffer.from([0])), tlv(0x30, tlv(0x30, berOid(oid), Buffer.from([0x05, 0x00])))));
    const sock = dgram.createSocket('udp4');
    const t = setTimeout(() => { sock.close(); resolve(null); }, timeout);
    sock.on('error', () => { clearTimeout(t); try { sock.close(); } catch {} resolve(null); });
    sock.on('message', (m) => {
      clearTimeout(t); sock.close();
      // 取响应里最后一个 OCTET STRING（即变量的值）
      let i = 0, val = null;
      const read = (end) => {
        while (i < end) {
          const tag = m[i++]; let len = m[i++];
          if (len & 0x80) { const nb = len & 0x7f; len = 0; for (let k = 0; k < nb; k++) len = len * 256 + m[i++]; }
          if (tag === 0x30 || (tag & 0xe0) === 0xa0) read(i + len);
          else { if (tag === 0x04) val = m.subarray(i, i + len); i += len; }
        }
      };
      try { read(m.length); } catch {}
      const s = val ? val.toString('utf8').replace(/\0/g, '').trim() : '';
      resolve(s && s.length > 1 && s !== 'public' ? s : null);
    });
    sock.send(msg, 161, ip, () => {});
  });
}

// IEEE 1284 Device ID：MFG:HP;MDL:LaserJet Pro M404dn;CMD:PCL,POSTSCRIPT,PWG;
function parseDeviceId(s) {
  const r = {};
  for (const part of String(s || '').split(';')) {
    const i = part.indexOf(':');
    if (i > 0) r[part.slice(0, i).trim().toUpperCase()] = part.slice(i + 1).trim();
  }
  return { mfg: r.MFG || r.MANUFACTURER || '', mdl: r.MDL || r.MODEL || '', cmd: r.CMD || r['COMMAND SET'] || '' };
}

const VENDORS = [['HP', /^(hp|hewlett[- ]?packard)\b/i], ['Canon', /^canon\b/i], ['Epson', /^epson\b/i], ['Brother', /^brother\b/i], ['Kyocera', /^kyocera\b/i],
  ['Ricoh', /^ricoh\b/i], ['Xerox', /^(fuji ?)?xerox\b/i], ['Fujifilm', /^fuji(film)?\b/i], ['Konica Minolta', /^konica|^minolta/i], ['Lexmark', /^lexmark\b/i],
  ['Samsung', /^samsung\b/i], ['Sharp', /^sharp\b/i], ['Toshiba', /^toshiba\b/i], ['Pantum', /^pantum\b|^奔图/i], ['Lenovo', /^lenovo\b|^联想/i],
  ['Deli', /^deli\b|^得力/i], ['OKI', /^oki\b/i], ['Panasonic', /^panasonic\b/i], ['Develop', /^develop\b/i], ['Sindoh', /^sindoh\b/i]];
function vendorOf(model) { for (const [v, re] of VENDORS) if (re.test(model)) return v; return ''; }

// 探测单台主机：返回打印机信息，不是打印机则返回 null
async function probe(ip, ports) {
  const has = (p) => ports.includes(p);
  const ipp = has(631) ? await ippProbe(ip) : null;
  let model = ipp ? String(ipp['printer-make-and-model'] || '') : '';
  let dev = parseDeviceId(ipp && ipp['printer-device-id']);
  let snmpDesc = null;
  if (!model || !dev.mdl) {
    snmpDesc = (await snmpGet(ip, '1.3.6.1.2.1.25.3.2.1.3.1')) || (await snmpGet(ip, '1.3.6.1.2.1.1.1.0'));
    if (!model && snmpDesc) model = snmpDesc.split(/[;\r\n]/)[0].replace(/\s+/g, ' ').trim();
  }
  // 只有 631 端口、又读不到打印机信息的（例如其它电脑开了打印共享服务）不算
  if (!model && !has(9100) && !has(515)) return null;
  if (!model && has(9100)) model = '未知型号的打印机';
  if (!dev.mdl && model) dev = { ...dev, mdl: model };
  const formats = [].concat(ipp ? ipp['document-format-supported'] || [] : []);
  const driverless = !!ipp && formats.some((f) => /image\/(urf|pwg-raster)|application\/pdf/i.test(f));
  const vendor = dev.mfg ? (vendorOf(dev.mfg) || dev.mfg) : vendorOf(model);
  let name = model;
  if (vendor && !new RegExp('^' + vendor.split(' ')[0], 'i').test(name) && !/^(hp|hewlett)/i.test(name)) name = vendor + ' ' + name;
  return {
    id: ip, ip, name: name.replace(/\s+/g, ' ').trim(), vendor, model: dev.mdl || model,
    location: ipp ? ipp['printer-location'] || '' : '', info: ipp ? ipp['printer-info'] || '' : '',
    color: ipp ? ipp['color-supported'] === true : null,
    duplex: ipp ? [].concat(ipp['sides-supported'] || []).some((s) => /two-sided/.test(s)) : null,
    ports, ippPath: ipp ? ipp._path : null, driverless, formats,
    pdl: (dev.cmd || '').toUpperCase(), uuid: ipp ? ipp['printer-uuid'] || '' : '',
    adminUrl: ipp && ipp['printer-more-info'] ? ipp['printer-more-info'] : '', snmp: snmpDesc || '',
  };
}

// 扫描网段：先并发探测端口，再识别有打印端口的主机
let lastFound = new Map(); // ip -> printer（添加时以扫描结果为准）
async function scan({ ip, mask }, onProgress = () => {}, signal) {
  const r = parseRange(ip, mask);
  if (r.error) return { error: r.error };
  if (r.tooLarge) return { error: `这个网段有 ${r.hosts} 个地址，太大了。请把子网掩码改小一些（最多 ${MAX_HOSTS} 个地址，例如 255.255.240.0 或 /20）` };
  const self = new Set(interfaces().map((x) => x.address));
  const hosts = [];
  for (let n = ip2n(r.first); n <= ip2n(r.last); n++) { const h = n2ip(n); if (!self.has(h)) hosts.push(h); }
  const PORTS = [9100, 631, 515];
  const open = new Map();
  unreachable = 0;
  const t0 = Date.now();
  let done = 0, i = 0;
  const total = hosts.length;
  async function worker() {
    while (i < hosts.length && !(signal && signal.aborted)) {
      const h = hosts[i++];
      const res = await Promise.all(PORTS.map((p) => tcpOpen(h, p)));
      const ports = PORTS.filter((_, k) => res[k]);
      if (ports.length) open.set(h, ports);
      done++;
      if (done % 4 === 0 || done === total) onProgress({ pct: (85 * done) / total, next: (85 * Math.min(total, done + 8)) / total, text: `正在扫描 ${done}/${total}`, current: h, found: open.size });
    }
  }
  await Promise.all(Array.from({ length: Math.min(128, total) }, worker));
  if (signal && signal.aborted) return { canceled: true };
  if (isMac && !open.size && total > 8 && unreachable >= total * PORTS.length * 0.9 && Date.now() - t0 < 5000) {
    return { error: '无法访问局域网：请在「系统设置 → 隐私与安全性 → 本地网络」中允许 AiTools 访问本地网络，然后重新扫描', permission: true };
  }
  onProgress({ pct: 85, next: 99, text: `发现 ${open.size} 台可能的打印机，正在识别型号…` });
  const list = (await Promise.all([...open].map(([h, ports]) => probe(h, ports).catch(() => null)))).filter(Boolean);
  const installed = await installedPrinters();
  for (const p of list) {
    const inst = installed.find((x) => x.host === p.ip);
    p.installed = inst ? inst.name : '';
  }
  list.sort((a, b) => ip2n(a.ip) - ip2n(b.ip));
  lastFound = new Map(list.map((p) => [p.id, p]));
  onProgress({ pct: 100, text: '完成' });
  return { range: r, printers: list };
}

// ---------------- 已安装的打印机 ----------------
async function installedPrinters() {
  if (isWin) {
    const r = await win.ps(`
$ports = @{}; Get-PrinterPort -ErrorAction SilentlyContinue | ForEach-Object { $ports[$_.Name] = $_.PrinterHostAddress }
@(Get-Printer -ErrorAction SilentlyContinue | ForEach-Object { @{ name=$_.Name; port=$_.PortName; host=$ports[$_.PortName]; driver=$_.DriverName } }) | ConvertTo-Json -Compress`, 60000);
    return win.parseJson(r.stdout).map((p) => ({ name: p.name, driver: p.driver,
      host: p.host || ((String(p.port || '').match(/(\d+\.\d+\.\d+\.\d+)/) || [])[1]) || '' }));
  }
  if (!cupsBin('lpstat')) return [];
  const r = await run(cupsBin('lpstat'), ['-v']);
  return r.stdout.split('\n').map((l) => l.match(/^device for (.+?):\s*(\S+)/)).filter(Boolean)
    .map((m) => ({ name: m[1], uri: m[2], host: (m[2].match(/\/\/(?:[^@/]*@)?(\d+\.\d+\.\d+\.\d+)/) || [])[1] || '' }));
}

// ---------------- 驱动匹配 ----------------
const GENERIC_WORDS = new Set(['hp', 'canon', 'epson', 'brother', 'kyocera', 'ricoh', 'xerox', 'fuji', 'fujifilm', 'lexmark', 'samsung', 'sharp', 'toshiba',
  'pantum', 'lenovo', 'konica', 'minolta', 'series', 'printer', 'pcl', 'pcl6', 'pcl5', 'ps', 'xl', 'class', 'driver', 'mfp', 'the', 'inc', 'v4', 'v3',
  'laser', 'color', 'colour', 'universal', 'printing', 'and', 'with', 'gdi', 'xps', 'pdf']);
const tokens = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter((t) => t && !GENERIC_WORDS.has(t));
const codeTokens = (s) => tokens(s).filter((t) => /\d/.test(t));
// 型号代码比较：M404dn 与 M404、M404-M405 视为匹配；LBP2900 与 LBP2900+ 匹配
function codeMatch(a, b) {
  if (a === b) return 2;
  const ra = a.match(/^([a-z]*)(\d+)([a-z]*)$/), rb = b.match(/^([a-z]*)(\d+)([a-z]*)$/);
  if (ra && rb && ra[1] === rb[1] && ra[2] === rb[2]) return 1.5;
  return 0;
}
function matchScore(model, candidate) {
  const mc = codeTokens(model), cc = codeTokens(candidate);
  if (!mc.length) return tokens(candidate).filter((t) => tokens(model).includes(t)).length ? 0.5 : 0;
  let best = 0;
  for (const a of mc) for (const b of cc) best = Math.max(best, codeMatch(a, b));
  if (!best) return 0;
  const mt = tokens(model), ct = tokens(candidate);
  return best + mt.filter((t) => !/\d/.test(t) && ct.includes(t)).length * 0.3;
}

// ---------------- 驱动天空 ----------------
const DRVSKY = 'https://www.drvsky.com';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const decodeHtml = (s) => String(s || '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ');
const stripTags = (s) => decodeHtml(String(s || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

let fetchImpl = null; // 由主进程注入 Electron net.fetch（走系统代理）；测试时用全局 fetch
const doFetch = (url, opts) => (fetchImpl || fetch)(url, opts);

async function drvskySearch(keyword) {
  const r = await doFetch(DRVSKY + '/search', { method: 'POST', headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded', Referer: DRVSKY + '/' },
    body: 'k=' + encodeURIComponent(keyword) });
  if (!r.ok) throw new Error('驱动天空返回 HTTP ' + r.status);
  const html = await r.text();
  const out = [];
  const re = /<a[^>]+href="(\/[a-z0-9_-]+\/[^"]+\.htm)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html))) {
    const title = stripTags(m[2]);
    if (!title || /^\/(sort|brand|index)/.test(m[1]) || out.some((x) => x.url === DRVSKY + m[1])) continue;
    out.push({ url: DRVSKY + m[1], title });
  }
  return out;
}

async function drvskyPage(url) {
  if (!url.startsWith(DRVSKY + '/')) throw new Error('只允许访问驱动天空');
  const r = await doFetch(url, { headers: { 'User-Agent': UA, Referer: DRVSKY + '/' } });
  if (!r.ok) throw new Error('驱动天空返回 HTTP ' + r.status);
  const html = await r.text();
  const title = stripTags((html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) || [])[1] || (html.match(/<title>([^<]*)<\/title>/i) || [])[1] || '').replace(/\s*驱动下载.*$/, '');
  const size = stripTags((html.match(/驱动大小<\/strong>\s*[：:]\s*([^<]+)/) || [])[1] || '');
  const entries = [];
  const re = /<div class="dl-item" data-os="([^"]*)">([\s\S]*?)<\/div>\s*<\/div>/g;
  let m;
  while ((m = re.exec(html))) {
    const href = decodeHtml((m[2].match(/href="(\/down\?[^"]+)"/) || [])[1] || '');
    const file = stripTags((m[2].match(/<p class="dl-note">([\s\S]*?)<\/p>/) || [])[1] || '');
    if (href) entries.push({ os: decodeHtml(m[1]), file, down: DRVSKY + href });
  }
  // 旧版页面结构：没有 data-os 时，直接找下载链接
  if (!entries.length) {
    const re2 = /href="(\/down\?add=[^"]+)"/g;
    while ((m = re2.exec(html))) { const href = decodeHtml(m[1]); if (!entries.some((e) => e.down === DRVSKY + href)) entries.push({ os: '', file: path.basename(href.split('&')[0]), down: DRVSKY + href }); }
  }
  return { url, title, size, entries };
}

// 当前系统适合哪个下载项（越大越合适）
function osScore(label) {
  const s = String(label || '').toUpperCase();
  if (isWin) {
    if (/MAC|苹果|LINUX/.test(s)) return -10;
    const rel = Number(os.release().split('.')[2] || 0); // 22000+ 为 Windows 11
    const want = rel >= 22000 ? /WIN ?11/ : /WIN ?10/;
    let sc = 0;
    if (want.test(s)) sc += 5; else if (/WIN ?1[01]/.test(s)) sc += 3; else if (/WIN ?8/.test(s)) sc += 1;
    if (/XP|2000|VISTA/.test(s) && !/WIN ?1[01]/.test(s)) sc -= 3;
    if (process.arch === 'arm64' && /ARM/.test(s)) sc += 2;
    if (/64/.test(s) || /32位\/64位|32\/64/.test(s) || !/32位|32-?BIT|X86/.test(s)) sc += 1;
    return sc;
  }
  if (isMac) return /MAC|苹果|OS ?X/.test(s) ? 5 : -10;
  return /LINUX|UBUNTU|DEBIAN|\.DEB|\.RPM/.test(s) ? 5 : -10;
}

// 按打印机型号在驱动天空查找驱动：返回候选页面及其下载项（按匹配度排序）
async function findDrivers(printerId) {
  const p = lastFound.get(printerId);
  if (!p) return { error: '请重新扫描打印机' };
  const model = p.model || p.name;
  const codes = codeTokens(model);
  const keys = [...new Set([model.replace(/^(hp|canon|epson|brother|kyocera|ricoh|xerox|lexmark|samsung|pantum|lenovo)\s+/i, ''), ...codes].filter(Boolean))];
  const pages = new Map();
  for (const k of keys.slice(0, 3)) {
    let res = [];
    try { res = await drvskySearch(k); } catch (e) { if (!pages.size) return { error: '无法访问驱动天空：' + e.message }; }
    for (const x of res) if (!pages.has(x.url)) pages.set(x.url, { ...x, score: matchScore(model, x.title) + (vendorOf(x.title) === p.vendor ? 0.2 : 0) });
    if ([...pages.values()].some((x) => x.score >= 2)) break;
  }
  const top = [...pages.values()].filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, 4);
  const details = [];
  for (const t of top) {
    try {
      const d = await drvskyPage(t.url);
      d.entries = d.entries.map((e) => ({ ...e, fit: osScore(e.os) })).sort((a, b) => b.fit - a.fit);
      details.push({ ...d, score: t.score });
    } catch {}
  }
  rememberDownloads(details);
  return { model, results: details.filter((d) => d.entries.length) };
}

// 只允许下载最近一次查找结果里的地址
let allowedDownloads = new Set();
function rememberDownloads(details) { allowedDownloads = new Set(details.flatMap((d) => d.entries.map((e) => e.down))); }

// 下载驱动：先打开下载页拿到带签名的 HTTPS 地址，再流式下载
let downloadAbort = null;
async function downloadDriver(down, onProgress = () => {}) {
  if (!allowedDownloads.has(down)) return { error: '下载地址无效，请重新查找驱动' };
  downloadAbort = new AbortController();
  try {
    const r = await doFetch(down, { headers: { 'User-Agent': UA, Referer: DRVSKY + '/' }, signal: downloadAbort.signal });
    if (!r.ok) throw new Error('驱动天空返回 HTTP ' + r.status);
    const html = await r.text();
    const links = [...html.matchAll(/class="dlv-btn" href="(https:\/\/[a-z0-9.-]+\.drvsky\.com\/[^"]+)"/gi)].map((m) => decodeHtml(m[1]));
    const url = links[0];
    if (!url) throw new Error('没有找到可用的下载地址（可能需要会员或网盘下载），可以在浏览器中打开驱动页手动下载');
    const u = new URL(url);
    if (u.protocol !== 'https:' || !/(^|\.)drvsky\.com$/i.test(u.hostname)) throw new Error('下载地址不在驱动天空域名下，已停止');
    const fileName = path.basename(decodeURIComponent(u.pathname)).replace(/[^\w.\-()一-龥]+/g, '_') || 'driver.exe';
    const dir = path.join(os.tmpdir(), 'aitools-drivers', crypto.randomBytes(4).toString('hex'));
    await fsp.mkdir(dir, { recursive: true });
    const file = path.join(dir, fileName);
    const res = await doFetch(url, { headers: { 'User-Agent': UA, Referer: DRVSKY + '/' }, signal: downloadAbort.signal });
    if (!res.ok || !res.body) throw new Error('下载失败：HTTP ' + res.status);
    const total = Number(res.headers.get('content-length')) || 0;
    if (total > 2 * 1024 ** 3) throw new Error('文件过大，已停止');
    const out = fs.createWriteStream(file);
    const hash = crypto.createHash('sha256');
    const reader = res.body.getReader();
    let got = 0, tick = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      got += value.length; hash.update(value);
      if (!out.write(value)) await new Promise((ok) => out.once('drain', ok));
      if (Date.now() - tick > 150) { tick = Date.now(); onProgress({ received: got, total }); }
    }
    await new Promise((ok, bad) => out.end((e) => (e ? bad(e) : ok())));
    onProgress({ received: got, total: got });
    const info = { file, name: fileName, size: got, sha256: hash.digest('hex'), source: u.hostname };
    if (isWin && /\.(exe|msi)$/i.test(fileName)) Object.assign(info, await signatureOf(file));
    lastDownload = info;
    return { ok: true, ...info };
  } catch (e) {
    if (downloadAbort && downloadAbort.signal.aborted) return { canceled: true };
    return { error: e.message };
  } finally { downloadAbort = null; }
}
function cancelDownload() { if (downloadAbort) downloadAbort.abort(); }
let lastDownload = null;

// Windows：检查安装包的数字签名（是否由厂商签名、签名是否有效）
async function signatureOf(file) {
  const r = await win.ps(`$s = Get-AuthenticodeSignature -LiteralPath ${win.psq(file)}
@{ status=[string]$s.Status; signer=$(if ($s.SignerCertificate) { $s.SignerCertificate.GetNameInfo([System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false) } else { '' }) } | ConvertTo-Json -Compress`, 60000);
  try { const j = JSON.parse(r.stdout.trim()); return { signStatus: j.status, signer: j.signer }; } catch { return { signStatus: 'Unknown', signer: '' }; }
}

// 运行下载的驱动安装包（必须是最近一次下载的文件），只负责启动：
//   zip：解压并用 pnputil 加入驱动库（同步完成）→ { mode: 'inf', infNames }
//   Windows 安装程序：启动后立即返回进程号 → { mode: 'exe', pid }
//   macOS / Linux：交给系统默认程序打开 → { mode: 'open' }
async function startDriverInstaller() {
  const d = lastDownload;
  if (!d || !fs.existsSync(d.file)) return { error: '安装包不存在，请重新下载' };
  if (isWin) {
    if (/\.zip$/i.test(d.name)) {
      // 压缩包：解压后用 pnputil 把其中的打印机驱动（.inf）加入系统驱动库
      const dir = d.file.replace(/\.zip$/i, '');
      const r = await win.psElevated(`
Expand-Archive -LiteralPath ${win.psq(d.file)} -DestinationPath ${win.psq(dir)} -Force
$infs = @(Get-ChildItem -LiteralPath ${win.psq(dir)} -Recurse -Filter *.inf | Where-Object { (Get-Content -LiteralPath $_.FullName -Raw -ErrorAction SilentlyContinue) -match 'Class\\s*=\\s*Printer' })
foreach ($i in $infs) { pnputil.exe /add-driver $i.FullName /install | Out-Null }
$names = @(); foreach ($i in $infs) { $names += ([regex]::Matches((Get-Content -LiteralPath $i.FullName -Raw), '"([^"\\r\\n]{4,120})"\\s*=') | ForEach-Object { $_.Groups[1].Value }) }
@{ infs = @($infs | ForEach-Object { $_.FullName }); names = @($names | Select-Object -Unique) }`);
      if (r.canceled) return { canceled: true };
      if (r.error) return { error: r.error };
      return { ok: true, mode: 'inf', infNames: [].concat(r.names || []) };
    }
    // 安装程序：交给厂商安装向导（通常会自己请求管理员权限）。不在这里等待：
    // 很多安装包只是启动器，解压后启动真正的 setup.exe 就退出了，要跟踪整个进程树（见 waitDriverInstall）
    const r = await win.ps(`try { $p = Start-Process -FilePath ${win.psq(d.file)} -PassThru -ErrorAction Stop; @{ pid = $p.Id } | ConvertTo-Json -Compress } catch {
  $e = $_.Exception; $c = $false; while ($e) { if ($e.NativeErrorCode -eq 1223) { $c = $true }; $e = $e.InnerException }
  @{ canceled = $c; error = $_.Exception.Message } | ConvertTo-Json -Compress }`, 120000);
    let j = {}; try { j = JSON.parse(r.stdout.trim().split('\n').pop()); } catch {}
    if (j.canceled) return { canceled: true };
    if (j.error || !j.pid) return { error: j.error || '无法启动安装程序' };
    return { ok: true, mode: 'exe', pid: j.pid };
  }
  // macOS：.pkg 用「安装器」打开，.dmg 挂载后由用户安装；Linux：交给系统默认程序打开
  const r = isMac ? await run('/usr/bin/open', [d.file]) : await run('xdg-open', [d.file]);
  return r.code ? { error: r.stderr.trim() || '无法打开安装包' } : { ok: true, mode: 'open' };
}

// 安装程序的进程树：known 是已确认属于安装程序的进程号（会被补充），procs 是当前所有进程 { pid, ppid, n, t }。
// 父进程在 known 里、且在安装开始之后创建的进程也算（排除进程号被复用的旧进程）。返回仍在运行的安装程序进程。
function trackInstallerTree(known, procs, startMs) {
  for (let changed = true; changed;) {
    changed = false;
    for (const p of procs) {
      if (!known.has(p.pid) && known.has(p.ppid) && (!p.t || p.t >= startMs - 3000)) { known.add(p.pid); changed = true; }
    }
  }
  return procs.filter((p) => known.has(p.pid));
}

// Windows：一次读出所有进程和已安装的打印机驱动
async function winSnapshot() {
  const r = await win.ps(`$ps = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CreationDate -ErrorAction SilentlyContinue | ForEach-Object {
  @{ pid = [int]$_.ProcessId; ppid = [int]$_.ParentProcessId; n = [string]$_.Name; t = $(if ($_.CreationDate) { [DateTimeOffset]::new($_.CreationDate).ToUnixTimeMilliseconds() } else { 0 }) } })
$dr = @(Get-PrinterDriver -ErrorAction SilentlyContinue | ForEach-Object { $_.Name })
@{ procs = $ps; drivers = $dr } | ConvertTo-Json -Depth 4 -Compress`, 60000);
  try { const j = JSON.parse(r.stdout.trim()); return { procs: [].concat(j.procs || []), drivers: [].concat(j.drivers || []).map(String) }; }
  catch { return null; }
}

let installCtl = null; // 正在等待的驱动安装：{ check, cancel }
// 界面上的按钮：'done'（我已完成安装，马上检查）或 'cancel'（停止等待）
function installControl(action) {
  if (!installCtl) return false;
  if (action === 'done') installCtl.check = true;
  if (action === 'cancel') installCtl.cancel = true;
  return true;
}

// 运行驱动安装程序并等到驱动真正装好，再找出要用的驱动。
// 安装程序（包括它启动的子进程、提权后的进程）全部结束后，再等系统登记驱动最多 60 秒；
// 安装过程中已经出现匹配的新驱动时，等安装程序结束（或 20 秒内没有新变化）就继续。
// onProgress({ stage: 'installer' | 'found' | 'register' | 'manual', running, elapsed, driverName })
// 返回 { driver, driverName, fresh, all } / { canceled } / { error }
async function waitDriverInstall(printerId, before, onProgress = () => {}) {
  const p = lastFound.get(printerId);
  if (!p) return { error: '请重新扫描打印机' };
  const start = Date.now();
  const st = await hooks.start();
  if (!st.ok) return st;
  if (st.mode === 'inf') return driverAfterInstall(printerId, before, st.infNames || []);

  const ctl = installCtl = { check: false, cancel: false };
  const model = p.model || p.name;
  const old = new Set(before || []);
  const known = new Set([st.pid]);
  let found = null, foundAt = 0, foundCount = 0, exitedAt = 0, lastDrivers = null;
  const sleep = async (ms) => { for (const end = Date.now() + ms; Date.now() < end && !ctl.check && !ctl.cancel;) await new Promise((r) => setTimeout(r, 200)); };
  try {
    while (Date.now() - start < 60 * 60000) {
      if (ctl.cancel) return { canceled: true };
      let running = [], drivers = null;
      // （drivers 为本次读到的驱动列表，结束时直接用它选驱动）
      if (st.mode === 'exe') {
        const snap = await hooks.snapshot();
        if (!snap) { await sleep(2000); continue; } // 读取失败时不改变状态，下次再试
        { running = trackInstallerTree(known, snap.procs, start); drivers = snap.drivers.map((n) => ({ name: n, id: n })); }
      } else {
        drivers = (await installedDrivers()).map((d) => ({ name: d.name, id: d.ppd }));
      }
      if (drivers) lastDrivers = drivers;
      const fresh = (drivers || []).filter((d) => !old.has(d.id) && matchScore(model, d.name) > 0);
      if (fresh.length) {
        if (!found || fresh.length !== foundCount) { foundAt = Date.now(); foundCount = fresh.length; }
        found = fresh.sort((a, b) => matchScore(model, b.name) - matchScore(model, a.name))[0];
      }
      const elapsed = Math.round((Date.now() - start) / 1000);
      const names = [...new Set(running.map((x) => x.n))];
      if (ctl.check) break;
      if (st.mode === 'exe') {
        if (!running.length && !exitedAt) exitedAt = Date.now();
        if (running.length) exitedAt = 0;
        if (found && (!running.length || Date.now() - foundAt > 20000)) break;
        if (exitedAt && Date.now() - exitedAt > 60000) break;
        onProgress(found ? { stage: 'found', running: names, elapsed, driverName: found.name }
          : running.length ? { stage: 'installer', running: names, elapsed } : { stage: 'register', elapsed, left: Math.max(0, 60 - Math.round((Date.now() - exitedAt) / 1000)) });
        await sleep(2000);
      } else {
        if (found && Date.now() - foundAt > 5000) break;
        onProgress(found ? { stage: 'found', elapsed, driverName: found.name } : { stage: 'manual', elapsed });
        await sleep(4000);
      }
    }
    if (ctl.cancel) return { canceled: true };
    // 「我已完成安装」时重新读一次，其它情况用最后一次读到的列表
    return driverAfterInstall(printerId, before, [], ctl.check ? null : lastDrivers);
  } finally {
    if (installCtl === ctl) installCtl = null;
  }
}

// 测试时可以替换启动安装程序和读取进程的方法
const hooks = { start: () => startDriverInstaller(), snapshot: () => winSnapshot() };

// 兼容旧接口：只启动安装程序
const runDriverInstaller = startDriverInstaller;

// ---------------- 驱动列表 ----------------
async function installedDrivers() {
  if (isWin) {
    const r = await win.ps('@(Get-PrinterDriver -ErrorAction SilentlyContinue | ForEach-Object { $_.Name }) | ConvertTo-Json -Compress', 60000);
    return win.parseJson(r.stdout).map(String);
  }
  if (!cupsBin('lpinfo')) return [];
  const r = await run(cupsBin('lpinfo'), ['-m'], { timeout: 120000 });
  return r.stdout.split('\n').map((l) => { const i = l.indexOf(' '); return i > 0 ? { ppd: l.slice(0, i), name: l.slice(i + 1).trim() } : null; }).filter(Boolean);
}

// 为打印机找最合适的已安装驱动
async function suggestDriver(p) {
  const list = await installedDrivers();
  const model = p.model || p.name;
  const named = list.map((d) => (typeof d === 'string' ? { name: d, id: d } : { name: d.name, id: d.ppd }));
  const scored = named.map((d) => ({ ...d, score: matchScore(model, d.name) })).filter((d) => d.score >= 1.5).sort((a, b) => b.score - a.score);
  return { best: scored[0] || null, all: named };
}

// 给用户手动选择的驱动：型号相近的在前，再加上系统自带的通用驱动
async function driverChoices(printerId) {
  const p = lastFound.get(printerId);
  if (!p) return [];
  const { all } = await suggestDriver(p);
  const model = p.model || p.name;
  const near = all.map((d) => ({ ...d, score: matchScore(model, d.name) + (p.vendor && d.name.toLowerCase().startsWith(p.vendor.toLowerCase()) ? 0.1 : 0) }))
    .filter((d) => d.score > 0).sort((a, b) => b.score - a.score).slice(0, 30);
  const genericRe = isWin ? /^Microsoft (PS|PCL6|XPS) Class Driver$|^Generic \/ Text Only$|^Microsoft IPP Class Driver$/i : /^drv:\/\/\/sample\.drv\/(generic|generpcl)\.ppd$|^everywhere$|^drv:\/\/\/cupsfilters\.drv\/pwgrast\.ppd$|Generic-PostScript_Printer-Postscript\.ppd|Generic-PCL_6_PCL_XL_Printer-pxlcolor\.ppd/;
  const generic = all.filter((d) => genericRe.test(isWin ? d.name : d.id) && !near.some((n) => n.id === d.id)).map((d) => ({ ...d, generic: true }));
  return [...near, ...generic];
}

// ---------------- 添加打印机 ----------------
const cupsName = (s) => String(s).replace(/[^A-Za-z0-9_.-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 120) || 'Printer';

// options: { driver: 'auto' | 'driverless' | <驱动名 / PPD>, name }
async function addPrinter(printerId, { driver = 'auto', name } = {}) {
  const p = lastFound.get(printerId);
  if (!p) return { error: '请重新扫描打印机' };
  const display = (name || p.name || p.ip).trim();
  if (isWin) return addWin(p, display, driver);
  return addMac(p, display, driver);
}

async function addMac(p, display, driver) {
  const qname = cupsName(display);
  const lp = async (args) => {
    const lpadmin = cupsBin('lpadmin');
    if (!lpadmin) return { error: '没有找到 CUPS 打印服务（lpadmin）。请先安装 cups，例如：sudo apt install cups' };
    let r = await run(lpadmin, args, { timeout: 120000 });
    if (r.code && /forbidden|not authorized|权限|Unauthorized|lpadmin group/i.test(r.stderr)) {
      // 当前用户没有管理打印机的权限，改为请求管理员授权
      if (isMac) {
        const cmd = [lpadmin, ...args].map((a) => "'" + a.replace(/'/g, "'\\''") + "'").join(' ');
        r = await run('/usr/bin/osascript', ['-e', `do shell script ${JSON.stringify(cmd)} with administrator privileges`], { timeout: 180000 });
        if (r.code && /-128/.test(r.stderr)) return { canceled: true };
      } else {
        const pk = ['/usr/bin/pkexec', '/bin/pkexec'].find((x) => fs.existsSync(x));
        if (!pk) return { error: '没有权限管理打印机，也没有找到 pkexec。请把当前用户加入 lpadmin 组后重试' };
        r = await run(pk, [lpadmin, ...args], { timeout: 180000 });
        if (r.code === 126) return { canceled: true };
      }
    }
    return r.code ? { error: (r.stderr || r.stdout).trim() || 'lpadmin 失败' } : { ok: true };
  };
  const base = ['-p', qname, '-E', '-D', display, '-L', p.location || p.ip, '-o', 'printer-is-shared=false'];
  if ((driver === 'auto' || driver === 'driverless') && p.driverless) {
    const r = await lp([...base, '-v', `ipp://${p.ip}${p.ippPath || '/ipp/print'}`, '-m', 'everywhere']);
    if (r.ok || r.canceled || driver === 'driverless') return r.ok ? { ok: true, name: display, method: '免驱（AirPrint / IPP Everywhere）' } : r;
  }
  let ppd = driver !== 'auto' && driver !== 'driverless' ? driver : null;
  if (!ppd) { const s = await suggestDriver(p); if (s.best) ppd = s.best.id; }
  if (!ppd) return { needDriver: true, reason: p.driverless ? '免驱方式添加失败，也没有找到匹配的驱动' : '这台打印机不支持免驱打印，电脑上也没有匹配的驱动' };
  const uri = p.ports.includes(9100) ? `socket://${p.ip}:9100` : p.ports.includes(631) ? `ipp://${p.ip}${p.ippPath || '/ipp/print'}` : `lpd://${p.ip}/queue`;
  const r = await lp([...base, '-v', uri, '-m', ppd]);
  return r.ok ? { ok: true, name: display, method: '驱动：' + ppd.split('/').pop() } : r;
}

async function addWin(p, display, driver) {
  const nameQ = win.psq(display);
  if ((driver === 'auto' || driver === 'driverless') && p.driverless) {
    const r = await win.psElevated(`Add-Printer -Name ${nameQ} -IppURL ${win.psq(`http://${p.ip}:631${p.ippPath || '/ipp/print'}`)} -ErrorAction Stop; @{ ok = $true }`);
    if (r.canceled) return { canceled: true };
    if (r.ok) return { ok: true, name: display, method: '免驱（Microsoft IPP 类驱动）' };
    if (driver === 'driverless') return { error: r.error || '添加失败' };
  }
  let drv = driver !== 'auto' && driver !== 'driverless' ? driver : null;
  if (!drv) { const s = await suggestDriver(p); if (s.best) drv = s.best.id; }
  if (!drv) return { needDriver: true, reason: p.driverless ? '免驱方式添加失败，也没有找到匹配的驱动' : '这台打印机不支持免驱打印，电脑上也没有匹配的驱动' };
  const port = `IP_${p.ip}`;
  const r = await win.psElevated(`
if (-not (Get-PrinterDriver -Name ${win.psq(drv)} -ErrorAction SilentlyContinue)) { Add-PrinterDriver -Name ${win.psq(drv)} -ErrorAction Stop }
if (-not (Get-PrinterPort -Name ${win.psq(port)} -ErrorAction SilentlyContinue)) {
  ${p.ports.includes(9100) ? `Add-PrinterPort -Name ${win.psq(port)} -PrinterHostAddress ${win.psq(p.ip)} -PortNumber 9100 -ErrorAction Stop`
    : `Add-PrinterPort -Name ${win.psq(port)} -LprHostAddress ${win.psq(p.ip)} -LprQueueName 'lp' -ErrorAction Stop`}
}
Add-Printer -Name ${nameQ} -DriverName ${win.psq(drv)} -PortName ${win.psq(port)} -ErrorAction Stop
@{ ok = $true }`);
  if (r.canceled) return { canceled: true };
  return r.ok ? { ok: true, name: display, method: '驱动：' + drv } : { error: r.error || '添加失败' };
}

// 安装驱动后：找出新出现的、和打印机型号最匹配的驱动
// list：已经读到的驱动列表 [{ name, id }]（不传则重新读取）
async function driverAfterInstall(printerId, before, infNames = [], list = null) {
  const p = lastFound.get(printerId);
  if (!p) return { error: '请重新扫描打印机' };
  const model = p.model || p.name;
  if (isWin && infNames.length) {
    const best = infNames.map((n) => ({ n, s: matchScore(model, n) })).filter((x) => x.s >= 1.5).sort((a, b) => b.s - a.s)[0];
    if (best) return { driver: best.n };
  }
  const all = list || (await suggestDriver(p)).all;
  const old = new Set(before || []);
  const fresh = all.filter((d) => !old.has(d.id));
  const pick = (arr) => arr.map((d) => ({ ...d, s: matchScore(model, d.name) })).sort((a, b) => b.s - a.s)[0];
  const best = pick(fresh.filter((d) => matchScore(model, d.name) > 0)) || pick(all.filter((d) => matchScore(model, d.name) >= 1.5));
  return { driver: best ? best.id : null, driverName: best ? best.name : null, fresh: fresh.map((d) => d.id), all };
}

module.exports = {
  interfaces, parseRange, scan, addPrinter, findDrivers, downloadDriver, cancelDownload, runDriverInstaller,
  waitDriverInstall, installControl, installedDrivers, driverAfterInstall, driverChoices, setFetch: (f) => { fetchImpl = f; },
  _test: { trackInstallerTree, hooks, setFound: (list) => { lastFound = new Map(list.map((p) => [p.id, p])); }, ippRequest, ippParse, ippProbe, snmpGet, parseDeviceId, matchScore, drvskySearch, drvskyPage, osScore, probe, parseMask, lastFound: () => lastFound },
};
