// 生成应用图标：一个「Λ」加一个圆点（极简的 A）。所有尺寸都由下面这组坐标直接绘制，不需要其它工具
// 用法：node scripts/icons.js（修改图形或颜色后运行一次，生成的文件要提交）
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const root = path.join(__dirname, '..');
const INK = [24, 24, 27], WHITE = [255, 255, 255], BLACK = [0, 0, 0];
// 坐标以 1024×1024 为准
const G = { apex: [512, 322], left: [334, 690], right: [690, 690], w: 84, dot: [512, 644], r: 50 };

const seg = (x, y, [ax, ay], [bx, by]) => {
  const dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - ax - t * dx, y - ay - t * dy);
};
const glyph = (x, y, w, r) => Math.min(seg(x, y, G.apex, G.left) - w / 2, seg(x, y, G.apex, G.right) - w / 2, Math.hypot(x - G.dot[0], y - G.dot[1]) - r);
const box = (x, y, m, r) => {
  const h = 512 - m - r, dx = Math.abs(x - 512) - h, dy = Math.abs(y - 512) - h;
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - r;
};

// margin：底板四周的留白；zoom：图形相对底板的放大倍数；plate 为 false 时只画图形（macOS 菜单栏用）
function draw(n, { margin = 100, zoom = 1, plate = true, bold = 1, ink = WHITE } = {}) {
  const px = Buffer.alloc(n * n * 4), s = 1024 / n, cover = (d) => Math.max(0, Math.min(1, 0.5 - d / s));
  const k = zoom * (plate ? (1024 - margin * 2) / 824 : 1);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const x = (i + 0.5) * s, y = (j + 0.5) * s;
    const g = cover(glyph((x - 512) / k + 512, (y - 512) / k + 512, G.w * bold, G.r * bold) * k);
    const b = plate ? cover(box(x, y, margin, (1024 - margin * 2) * 0.2245)) : 0;
    const a = plate ? b : g, o = (j * n + i) * 4;
    for (let c = 0; c < 3; c++) px[o + c] = Math.round(plate ? INK[c] * (1 - g) + ink[c] * g : ink[c]);
    px[o + 3] = Math.round(a * 255);
  }
  return px;
}
function png(n, opt) {
  const px = draw(n, opt), raw = Buffer.alloc((n * 4 + 1) * n);
  for (let j = 0; j < n; j++) px.copy(raw, j * (n * 4 + 1) + 1, j * n * 4, (j + 1) * n * 4);
  const chunk = (t, d) => {
    const b = Buffer.concat([Buffer.from(t), d]), len = Buffer.alloc(4), crc = Buffer.alloc(4);
    len.writeUInt32BE(d.length); crc.writeUInt32BE(zlib.crc32(b));
    return Buffer.concat([len, b, crc]);
  };
  const h = Buffer.alloc(13); h.writeUInt32BE(n, 0); h.writeUInt32BE(n, 4); h[8] = 8; h[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', h), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
// Windows / Linux 的图标几乎铺满；尺寸越小线条越粗，16 像素也能看清
const app = (n) => png(n, { margin: n <= 48 ? 0 : 40, zoom: n <= 24 ? 1.3 : n <= 48 ? 1.18 : 1.05, bold: n <= 24 ? 1.2 : n <= 48 ? 1.1 : 1 });
function ico(sizes) {
  const imgs = sizes.map(app), head = Buffer.alloc(6 + 16 * sizes.length);
  head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
  let off = head.length;
  sizes.forEach((n, i) => {
    const o = 6 + 16 * i;
    head[o] = head[o + 1] = n % 256; head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6);
    head.writeUInt32LE(imgs[i].length, o + 8); head.writeUInt32LE(off, o + 12); off += imgs[i].length;
  });
  return Buffer.concat([head, ...imgs]);
}
const hex = (c) => '#' + c.map((x) => x.toString(16).padStart(2, '0')).join('');
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
  <rect x="100" y="100" width="824" height="824" rx="185" fill="${hex(INK)}"/>
  <path d="M${G.left} ${G.apex} ${G.right}" fill="none" stroke="#fff" stroke-width="${G.w}" stroke-linecap="round" stroke-linejoin="round"/>
  <circle cx="${G.dot[0]}" cy="${G.dot[1]}" r="${G.r}" fill="#fff"/>
</svg>
`;
const out = (p, b) => { fs.writeFileSync(path.join(root, p), b); console.log(p, b.length); };
out('packaging/icon.svg', svg);
out('packaging/icon.png', png(1024));
for (const [f, n] of [['32x32', 32], ['128x128', 128], ['256x256', 256], ['icon', 512]]) out(`src-tauri/icons/${f}.png`, app(n));
out('src-tauri/icons/icon.ico', ico([16, 20, 24, 32, 40, 48, 64, 128, 256]));
out('src-tauri/icons/tray.png', app(64));
out('src-tauri/icons/tray-mac.png', png(44, { plate: false, zoom: 1.95, bold: 1.05, ink: BLACK }));
