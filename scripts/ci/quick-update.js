// 快速更新的完整测试：编译 1.90.0 和 1.90.1 两个开发版，用本地的假更新服务器走一遍 检查 → 下载 → 替换 → 重新打开，
// 再测试新版本无法启动时能否恢复、说明文件被篡改时能否拒绝
// 用法：node scripts/ci/quick-update.js [AppImage]   会真的启动应用；Windows 上使用真实的数据目录，只在一次性的测试机上运行
//   Linux 上加 AppImage：把开发版打成 AppImage 再测试（检查新程序用的是 AppImage 自带的界面组件）
const { execFileSync, spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), crypto = require('crypto');
const quick = require('../quick');
const ROOT = path.join(__dirname, '../..'), win = process.platform === 'win32', linux = process.platform === 'linux';
const image = process.argv[2] === 'AppImage';
const target = `${win ? 'win' : linux ? 'linux' : 'mac'}-${process.arch}`;
// Windows 的临时目录可能是短路径（RUNNER~1），换成完整路径才能与进程路径比较
const work = fs.mkdtempSync(path.join(win ? fs.realpathSync.native(os.tmpdir()) : os.tmpdir(), 'aitools-e2e-')), rel = path.join(work, 'rel'), home = path.join(work, 'home');
const data = win ? path.join(process.env.APPDATA, 'AiTools') : linux ? path.join(home, '.config/AiTools') : path.join(home, 'Library/Application Support/AiTools');
fs.mkdirSync(rel); fs.mkdirSync(home);
let bad = 0;
const check = (n, ok, d = '') => { if (!ok) bad++; console.log(ok ? 'OK  ' : 'FAIL', n, d); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, sec) => { for (let i = 0; i < sec * 5; i++) { if (await f()) return true; await sleep(200); } return false; };
const json = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return {}; } };

// AITOOLS_E2E_BIN：把编译好的程序放在这个目录，连续测试两次时（Linux 的 AppImage）不用重新编译
function build(version) {
  const keep = process.env.AITOOLS_E2E_BIN && path.join(process.env.AITOOLS_E2E_BIN, `${version}${win ? '.exe' : ''}`);
  if (keep && fs.existsSync(keep)) return keep;
  const env = { ...process.env, AITOOLS_BUILD_VERSION: version };
  execFileSync('cargo', ['build', '--bin', 'aitools', '--features', 'tauri/custom-protocol'], { cwd: path.join(ROOT, 'src-tauri'), env, stdio: 'inherit' });
  const out = keep || path.join(work, `${version}${win ? '.exe' : ''}`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'src-tauri/target/debug', win ? 'aitools.exe' : 'aitools'), out);
  return out;
}
const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
let latest;
const server = http.createServer((q, r) => {
  if (q.url === '/latest') return r.end(JSON.stringify(latest));
  const f = path.join(rel, path.basename(q.url));
  if (fs.existsSync(f)) fs.createReadStream(f).pipe(r); else { r.statusCode = 404; r.end(); }
});
function publish(version, bin, tamper) {
  quick.pack(bin, rel, version, target);
  quick.sign(version, rel, pem);
  const mf = path.join(rel, `AiTools-${version}-quick.json`);
  if (tamper) { const m = json(mf); m.files[0].binSize++; fs.writeFileSync(mf, JSON.stringify(m)); }
  latest = { tag_name: 'v' + version, html_url: 'https://github.com/shine96/AiTools', body: '', assets: fs.readdirSync(rel).filter((n) => n.includes(version)).map((name) => ({ name, size: fs.statSync(path.join(rel, name)).size, browser_download_url: `http://127.0.0.1:${server.address().port}/${name}` })) };
}
// 页面里自动执行的脚本：记下版本号；还没到目标版本就检查并更新
const js = path.join(work, 'drive.js');
fs.writeFileSync(js, `const e=await window.api.env();out('RUN '+e.version);const c=await window.api.checkUpdate();out('CHECK '+c.hot+' '+c.hasUpdate+' '+c.canAutoInstall+' '+c.hotNote);
if(c.hasUpdate&&c.hot){const d=await window.api.downloadUpdate();out('DOWNLOAD '+JSON.stringify(d));const i=await window.api.installUpdate();out('INSTALL '+JSON.stringify(i));}`);
const env = { ...process.env, HOME: home, CFFIXED_USER_HOME: home, XDG_CONFIG_HOME: '', AITOOLS_TEST_JS: js, AITOOLS_FAKE_KEY: publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64') };
if (win) { delete env.HOME; delete env.CFFIXED_USER_HOME; }
delete env.XDG_CONFIG_HOME;
const running = () => {
  if (win) return execFileSync('powershell', ['-NoProfile', '-Command', `Get-Process AiTools -ErrorAction SilentlyContinue | ForEach-Object { "$($_.Id) $($_.Path)" }; exit 0`]).toString().split(/\r?\n/).filter((l) => l.includes(work));
  return execFileSync('ps', ['-axww', '-o', 'pid=,command=']).toString().split('\n').filter((l) => l.includes(work) && /aitools|AiTools/.test(l.replace(work, '')) && !/bash -c|node /.test(l)).map((l) => l.trim());
};
const stop = async () => { for (const l of running()) try { process.kill(Number(l.split(' ')[0])); } catch { /* 已退出 */ } await until(() => !running().length, 10); };
const log = path.join(work, 'app.log');
const start = (exe) => { fs.writeFileSync(log, ''); const fd = fs.openSync(log, 'a'); spawn(exe, [], { env, detached: true, stdio: ['ignore', fd, fd] }).unref(); fs.closeSync(fd); };
const said = (x) => fs.readFileSync(log, 'utf8').includes(x);
const state = () => json(path.join(data, 'quick/state.json'));

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  env.AITOOLS_FAKE_API = `http://127.0.0.1:${server.address().port}/latest`;
  const v1 = build('1.90.1'), v0 = build('1.90.0');
  const app = path.join(work, 'app'); fs.mkdirSync(app);
  let exe = path.join(app, win ? 'AiTools.exe' : 'aitools');
  if (image) {
    const d = path.join(ROOT, 'src-tauri/target/debug/bundle/appimage');
    fs.rmSync(d, { recursive: true, force: true });
    fs.copyFileSync(v0, path.join(ROOT, 'src-tauri/target/debug/aitools')); // 用 1.90.0 打包
    execFileSync('npx', ['--yes', '@tauri-apps/cli@2', 'bundle', '--debug', '--bundles', 'appimage'], { cwd: ROOT, stdio: 'inherit', env: { ...process.env, AITOOLS_BUILD_VERSION: '1.90.0', NO_STRIP: 'true', APPIMAGE_EXTRACT_AND_RUN: '1' } });
    exe = path.join(app, 'AiTools.AppImage');
    fs.copyFileSync(path.join(d, fs.readdirSync(d).find((n) => n.endsWith('.AppImage'))), exe);
    fs.chmodSync(exe, 0o755);
    env.APPIMAGE_EXTRACT_AND_RUN = '1'; env.APPIMAGE = exe; env.TMPDIR = work;
  } else fs.copyFileSync(v0, exe);
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(path.join(data, 'update-settings.json'), '{"source":"github","custom":""}');

  // 1. 正常更新
  publish('1.90.1', v1);
  start(exe);
  const ok = await until(() => state().version === '1.90.1' && state().ok === true && running().length, 60);
  check('快速更新后新版本打开了界面', ok, JSON.stringify({ ...state(), manifest: undefined }));
  check('首次运行的是 1.90.0，并识别为快速更新', said('RUN 1.90.0') && said('CHECK true true true'));
  check('升级记录已读取', await until(() => !fs.existsSync(path.join(data, 'update-pending.json')), 10));
  check('设置保留', json(path.join(data, 'update-settings.json')).source === 'github');
  if (win) check('旧文件已删除', await until(() => !fs.existsSync(exe + '.old') && !fs.existsSync(exe + '.new'), 15));
  else check('运行的是新程序', running().some((l) => l.includes('quick/1.90.1')), running().join(' | '));
  if (image) {
    const pid = running().find((l) => l.includes('quick/1.90.1'))?.split(' ')[0];
    const libs = [...new Set(fs.readFileSync(`/proc/${pid}/maps`, 'utf8').split('\n').filter((l) => /libwebkit2gtk|libgtk-3/.test(l)).map((l) => l.replace(/^.*?\//, '/')))];
    check('使用 AppImage 自带的界面组件', libs.length && libs.every((l) => l.startsWith(work)), libs.join(' '));
    // /proc/<pid>/environ 只反映启动时的环境，所以检查它启动的子进程（如 WebKitWebProcess）
    const kids = execFileSync('ps', ['-o', 'pid=', '--ppid', pid]).toString().trim().split(/\s+/).filter(Boolean);
    const envs = kids.map((k) => { try { return fs.readFileSync(`/proc/${k}/environ`, 'utf8'); } catch { return ''; } }).filter(Boolean);
    check('库路径没有传给子进程', envs.length > 0 && envs.every((e) => !e.includes('AITOOLS_OLD_LD=')), `${envs.length} 个子进程`);
  }
  await stop();

  // 2. 再次打开直接是新版本
  start(exe);
  check('再次打开仍是 1.90.1', await until(() => said('RUN 1.90.1'), 40)); await sleep(1500);
  await stop();

  // 3. 说明文件被篡改：拒绝快速更新
  publish('1.90.2', v1, true);
  start(exe);
  check('篡改后的说明文件被拒绝', await until(() => said('CHECK false true') && said('签名无效'), 40)); await sleep(500);
  await stop();

  // 4. 新版本一启动就退出：自动恢复到 1.90.1
  const broken = path.join(work, 'broken' + (win ? '.exe' : ''));
  if (win) fs.copyFileSync(path.join(process.env.SystemRoot, 'System32/where.exe'), broken); else fs.writeFileSync(broken, '#!/bin/sh\nexit 1\n');
  for (const n of fs.readdirSync(rel)) fs.rmSync(path.join(rel, n));
  publish('1.90.3', broken);
  start(exe);
  check('坏版本已放弃', await until(() => state().failed === '1.90.3', 90), JSON.stringify({ ...state(), manifest: undefined }));
  check('自动恢复并重新打开', await until(() => running().length && !fs.existsSync(path.join(data, 'update-pending.json')), 40), running().join(' | '));
  await sleep(1500); await stop();
  start(exe);
  check('恢复到 1.90.1，且不再快速更新到坏版本', await until(() => said('RUN 1.90.1') && said('CHECK false true'), 40)); await sleep(500);
  await stop();
  if (bad) console.log('---- 日志\n' + fs.readFileSync(log, 'utf8').slice(-3000));
  console.log(`\n${bad} 项失败`);
  server.close();
  fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  process.exit(bad ? 1 : 0);
})().catch(async (e) => { console.error(e); await stop(); process.exit(1); });
