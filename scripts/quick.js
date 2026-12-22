// 快速更新包（说明见 src-tauri/src/quick.rs）
//   node scripts/quick.js sign <版本号> <目录>
//     为目录里的 AiTools-<版本>-quick-*.gz 生成带签名的 AiTools-<版本>-quick.json；签名私钥取自环境变量 HOT_UPDATE_KEY（PEM）
// 程序包本身由 rust-dist.js 在各系统上打包时生成
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

function pack(bin, outDir, version, target) {
  const file = `AiTools-${version}-quick-${target}.gz`;
  fs.writeFileSync(path.join(outDir, file), zlib.gzipSync(fs.readFileSync(bin), { level: 9 }));
  return file;
}
// 与 quick.rs 的 signed_text 相同
const signedText = (m) => ['aitools-quick', m.format, m.version, m.shell, ...m.files.map((f) => [f.target, f.file, f.size, f.sha256, f.binSize, f.binSha256].join(' '))].join('\n');
function sign(version, dir, pem, shell = require('../package.json').quickShell) {
  const pre = `AiTools-${version}-quick-`;
  const files = fs.readdirSync(dir).filter((n) => n.startsWith(pre) && n.endsWith('.gz')).sort().map((file) => {
    const gz = fs.readFileSync(path.join(dir, file)), bin = zlib.gunzipSync(gz);
    return { target: file.slice(pre.length, -3), file, size: gz.length, sha256: sha(gz), binSize: bin.length, binSha256: sha(bin) };
  });
  if (!files.length) throw new Error('没有找到快速更新包');
  const m = { format: 1, version, shell, files };
  m.sig = crypto.sign(null, Buffer.from(signedText(m)), crypto.createPrivateKey(pem)).toString('base64');
  fs.writeFileSync(path.join(dir, `AiTools-${version}-quick.json`), JSON.stringify(m, null, 2));
  return m;
}
module.exports = { pack, sign, signedText };

if (require.main === module) {
  const [cmd, version, dir] = process.argv.slice(2);
  if (cmd !== 'sign' || !version || !dir) { console.error('用法：node scripts/quick.js sign <版本号> <目录>'); process.exit(2); }
  const pem = process.env.HOT_UPDATE_KEY;
  if (!pem || !pem.includes('PRIVATE KEY')) { console.log('::error::没有设置 HOT_UPDATE_KEY，无法为快速更新签名'); process.exit(1); }
  const m = sign(version, dir, pem);
  // 确认私钥与应用内置的公钥是一对，否则用户都无法快速更新
  const pub = crypto.createPublicKey(pem).export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64');
  const want = fs.readFileSync(path.join(__dirname, '../src-tauri/src/quick.rs'), 'utf8').match(/PUBLIC_KEY: &str = "([^"]+)"/)[1];
  if (pub !== want) { console.log('::error::HOT_UPDATE_KEY 与应用内置的公钥不匹配'); process.exit(1); }
  for (const f of m.files) console.log(f.target, (f.size / 1048576).toFixed(1) + ' MB');
}
