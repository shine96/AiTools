// 快速更新（热更新）打包工具
//
//   node scripts/hot.js shell
//     生成 shell.json（打进安装包）：记录「外壳指纹」。外壳指 Electron 版本、打包配置和启动入口 boot.js，
//     这些变了就不能只换代码，必须用安装包更新。
//
//   node scripts/hot.js bundle <版本号> <输出目录>
//     把应用代码（main.js、preload.js、src/、renderer/、build/icon.png）打成
//       AiTools-<版本号>-hot.gz    代码包（gzip 压缩的 JSON）
//       AiTools-<版本号>-hot.json  说明文件：版本号、外壳指纹、代码包的大小和 SHA-256，以及签名
//     签名用环境变量 HOT_UPDATE_KEY 里的 Ed25519 私钥（PEM）；没有私钥时不生成，打包照常进行。
//
//   node scripts/hot.js keygen <私钥文件>
//     生成一对新的签名密钥：私钥写入文件（放进 GitHub 仓库的 Secrets，名为 HOT_UPDATE_KEY），
//     公钥打印出来，填到 boot.js 的 PUBLIC_KEY。
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const FORMAT = 1;

// 外壳指纹：Electron 实际版本、依赖、打包配置和 boot.js 的内容
function shellKey(root = ROOT) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  let electron = (pkg.devDependencies || {}).electron || '';
  try {
    const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
    electron = (lock.packages && lock.packages['node_modules/electron'] && lock.packages['node_modules/electron'].version) || electron;
  } catch { /* 没有 lock 文件时用 package.json 里的版本范围 */ }
  const stable = (v) => (Array.isArray(v) ? v.map(stable) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, stable(v[k])])) : v);
  const input = JSON.stringify(stable({
    format: FORMAT, electron, main: pkg.main, dependencies: pkg.dependencies || {}, build: pkg.build || {},
    boot: fs.readFileSync(path.join(root, 'boot.js'), 'utf8').replace(/\r\n/g, '\n'),
  }));
  return crypto.createHash('sha256').update(input).digest('hex').slice(0, 32);
}

// 代码包里的文件
const INCLUDE = ['main.js', 'preload.js', 'src', 'renderer', 'build/icon.png'];
function listFiles(root = ROOT) {
  const out = [];
  const walk = (rel) => {
    const abs = path.join(root, rel);
    const st = fs.statSync(abs);
    if (st.isDirectory()) for (const n of fs.readdirSync(abs).sort()) { if (!n.startsWith('.')) walk(rel + '/' + n); }
    else out.push(rel);
  };
  for (const r of INCLUDE) walk(r);
  return out;
}

// 签名的内容：说明文件里除签名以外的关键字段
const signedText = (m) => ['aitools-hot', m.format, m.version, m.shellKey, m.file, m.size, m.sha256].join('\n');

function bundle(version, outDir, keyPem, root = ROOT) {
  const files = {};
  for (const rel of listFiles(root)) files[rel] = fs.readFileSync(path.join(root, rel)).toString('base64');
  const key = shellKey(root);
  const gz = zlib.gzipSync(Buffer.from(JSON.stringify({ format: FORMAT, version, shellKey: key, files })), { level: 9 });
  const name = `AiTools-${version}-hot.gz`;
  const m = { format: FORMAT, version, shellKey: key, file: name, size: gz.length, sha256: crypto.createHash('sha256').update(gz).digest('hex') };
  m.sig = crypto.sign(null, Buffer.from(signedText(m)), crypto.createPrivateKey(keyPem)).toString('base64');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, name), gz);
  fs.writeFileSync(path.join(outDir, `AiTools-${version}-hot.json`), JSON.stringify(m, null, 2));
  return { manifest: m, count: Object.keys(files).length };
}

module.exports = { shellKey, listFiles, bundle, signedText, FORMAT };

if (require.main === module) {
  const [cmd, a, b] = process.argv.slice(2);
  if (cmd === 'shell') {
    const key = shellKey();
    fs.writeFileSync(path.join(ROOT, 'shell.json'), JSON.stringify({ key }) + '\n');
    console.log('shell.json: ' + key);
  } else if (cmd === 'bundle') {
    if (!a || !b) { console.error('用法：node scripts/hot.js bundle <版本号> <输出目录>'); process.exit(2); }
    const pem = process.env.HOT_UPDATE_KEY;
    if (!pem || !pem.includes('PRIVATE KEY')) {
      console.log('::warning::没有设置 HOT_UPDATE_KEY，本次不生成快速更新包（用户仍可通过安装包更新）');
      process.exit(0);
    }
    const r = bundle(a.replace(/^v/i, ''), b, pem);
    console.log(`快速更新包：${r.manifest.file}，${r.count} 个文件，${r.manifest.size} 字节，外壳指纹 ${r.manifest.shellKey}`);
  } else if (cmd === 'keygen') {
    if (!a) { console.error('用法：node scripts/hot.js keygen <私钥文件>'); process.exit(2); }
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
    fs.writeFileSync(a, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    console.log(publicKey.export({ type: 'spki', format: 'pem' }));
  } else {
    console.error('用法：node scripts/hot.js shell | bundle <版本号> <输出目录> | keygen <私钥文件>');
    process.exit(2);
  }
}
