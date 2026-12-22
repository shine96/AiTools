// 检查发布文件是否齐全：已发布的旧版本按这些文件名查找更新，缺一个或改了名，对应系统的用户就收不到更新
// 用法：node scripts/check-assets.js <版本> <目录> [signed]   signed：还要有快速更新的签名文件
const fs = require('fs');
const path = require('path');
const [version, dir, signed] = process.argv.slice(2);
const want = [
  ...['x64', 'ia32', 'arm64'].flatMap((a) => [`win-${a}-setup.exe`, `win-${a}-portable.exe`]),
  ...['x64', 'arm64'].flatMap((a) => [`mac-${a}.dmg`, `mac-${a}.zip`]),
  'linux-x86_64.AppImage', 'linux-arm64.AppImage', 'linux-amd64.deb', 'linux-arm64.deb',
  'linux-x86_64.rpm', 'linux-aarch64.rpm', 'linux-x86_64.pacman',
  ...['win-x64', 'win-ia32', 'win-arm64', 'linux-x64', 'linux-arm64'].map((t) => `quick-${t}.gz`),
  ...(signed ? ['quick.json'] : []),
].map((n) => `AiTools-${version}-${n}`);
const have = fs.readdirSync(dir);
const size = (n) => fs.statSync(path.join(dir, n)).size;
const bad = [
  ...want.filter((n) => !have.includes(n)).map((n) => '缺少 ' + n),
  ...have.filter((n) => !want.includes(n)).map((n) => '多出 ' + n),
  ...want.filter((n) => have.includes(n) && !n.endsWith('.json') && size(n) < 1024 * 1024).map((n) => '文件过小 ' + n),
];
for (const n of want) if (have.includes(n)) console.log(n, (size(n) / 1048576).toFixed(1) + ' MB');
if (bad.length) { for (const b of bad) console.log('::error::' + b); process.exit(1); }
console.log(`共 ${want.length} 个文件，齐全`);
