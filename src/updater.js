// 应用内更新：检查 GitHub Releases → 下载完整安装包（带进度、可取消、SHA-256 校验）→ 退出并安装 → 重新打开
//
// 快速更新（热更新）：新版本只改了应用代码时，Release 里带有快速更新包（几百 KB），不用重新安装：
//   AiTools-<版本>-hot.json  说明文件（版本、外壳指纹、代码包的 SHA-256），用 Ed25519 签名
//   AiTools-<版本>-hot.gz    代码包
// 签名用安装包里 boot.js 的公钥验证（镜像站改不了），外壳指纹必须和本机安装包一致；
// 下载并校验后解压到 <userData>/hot/<版本>/，重新启动后由 boot.js 加载。不满足条件时照常用安装包更新。
//
// 不使用 electron-updater：macOS 上它要求应用经过付费证书签名，本项目的安装包没有签名。
// 各平台安装方式（耗时步骤都在退出前完成并显示进度，见 install()）：
//   Windows 安装版：运行新的 NSIS 安装包，显示安装进度窗口，装完自动启动
//   Windows 免安装版：复制新 exe 到旧 exe 旁边 → 本进程退出 → 改名替换 → 启动
//   macOS：下载 zip 并解压到 .app 所在文件夹 → 本进程退出 → 改名替换 .app（失败则还原）→ 启动
//   Linux AppImage：复制到同目录并改名替换 → 本进程退出 → 启动
const { app, net, shell } = require('electron');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');

const REPO = 'shine96/AiTools';
const UA = { 'User-Agent': 'AiTools-Updater' };

// 更新源（在应用左下角的下拉框选择，保存在 userData/update-settings.json）：
//   auto   先连 GitHub，连不上时改用默认镜像站（默认）
//   github 只用 GitHub
//   mirror 始终用默认镜像站 gh-proxy.com
//   custom 始终用用户填写的镜像站
// 镜像站的用法是把镜像地址加在 GitHub 链接前面，例如 https://gh-proxy.com/https://github.com/…
const DEFAULT_MIRROR = 'https://gh-proxy.com/';
const SOURCES = ['auto', 'github', 'mirror', 'custom'];
const settingsFile = () => path.join(app.getPath('userData'), 'update-settings.json');
// 镜像地址：必须是 https:// 开头的网址，统一以 / 结尾；不合法时返回 null
function normalizeMirror(u) {
  const v = String(u || '').trim();
  if (!/^https:\/\/[a-z0-9.-]+(:\d+)?(\/\S*)?$/i.test(v)) return null;
  return v.endsWith('/') ? v : v + '/';
}
// { source, custom（自定义镜像地址，可能为空）, mirror（实际使用的镜像地址）, defaultMirror }
function getSource() {
  let s = {};
  try { s = JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch { /* 还没有设置过 */ }
  // 1.6.0 只有一个可修改的镜像地址（mirror 字段）：改过的地址当作自定义镜像站
  const old = normalizeMirror(s.mirror);
  const legacy = s.custom === undefined && old && old !== DEFAULT_MIRROR ? old : '';
  const custom = normalizeMirror(s.custom) || legacy;
  let source = SOURCES.includes(s.source) ? s.source : 'auto';
  if (legacy && source === 'mirror') source = 'custom';
  if (source === 'custom' && !custom) source = 'auto';
  return { source, custom, mirror: source === 'custom' ? custom : DEFAULT_MIRROR, defaultMirror: DEFAULT_MIRROR };
}
function setSource({ source, custom } = {}) {
  if (!SOURCES.includes(source)) return { error: '未知的更新源' };
  const prev = getSource();
  let c = prev.custom;
  if (source === 'custom') {
    c = normalizeMirror(custom);
    if (!c) return { error: '请输入以 https:// 开头的镜像地址，例如 https://gh-proxy.com/' };
  }
  try { fs.mkdirSync(path.dirname(settingsFile()), { recursive: true }); fs.writeFileSync(settingsFile(), JSON.stringify({ source, custom: c })); }
  catch (e) { return { error: '保存失败：' + e.message }; }
  preferMirror = false;
  return { ok: true, ...getSource() };
}
const alwaysMirror = (source) => source === 'mirror' || source === 'custom';
const mirrored = (url) => getSource().mirror + url;
const mirrorHost = () => { try { return new URL(getSource().mirror).host; } catch { return '镜像站'; } };
let preferMirror = false; // 「自动」模式下本次运行中直连 GitHub 失败过，之后直接用镜像

// 请求一个地址：timeout 毫秒内没有收到响应就放弃；signal 用来中途取消（包括读取内容）
async function fetchWithTimeout(url, { timeout = 10000, signal, headers = UA } = {}) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeout);
  const onAbort = () => ac.abort();
  if (signal) { if (signal.aborted) ac.abort(); else signal.addEventListener('abort', onAbort, { once: true }); }
  try {
    const r = await net.fetch(url, { headers, signal: ac.signal });
    return { r, ac };
  } catch (e) {
    if (ac.signal.aborted && !(signal && signal.aborted)) throw new Error('连接超时');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

// GitHub 不可用（网络错误、超时、限流、服务器错误）时才换镜像；404 之类的正常结果不换
const shouldFallback = (status) => status === 403 || status === 429 || status >= 500;

const parseVer = (v) => String(v || '').replace(/^v/i, '').split('-')[0].split('.').map((n) => parseInt(n, 10) || 0);
function compareVer(a, b) {
  const x = parseVer(a), y = parseVer(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

const isPortable = () => process.platform === 'win32' && !!process.env.PORTABLE_EXECUTABLE_FILE;
// macOS 当前 .app 的路径（…/AiTools.app/Contents/MacOS/AiTools → …/AiTools.app）
const macBundlePath = () => path.resolve(process.execPath, '..', '..', '..');

// 自动安装用的安装包；浏览器下载用的安装包（macOS 自动安装用 zip，手动下载用 dmg）
function pickAssets(assets) {
  const arch = process.arch; // x64 / ia32 / arm64
  const find = (suffix) => assets.find((a) => a.name.endsWith(suffix)) || null;
  if (process.platform === 'win32') {
    const a = find(isPortable() ? `win-${arch}-portable.exe` : `win-${arch}-setup.exe`);
    return { install: a, manual: a };
  }
  if (process.platform === 'darwin') return { install: find(`mac-${arch}.zip`), manual: find(`mac-${arch}.dmg`) };
  if (process.platform === 'linux') {
    // 打包工具对架构的叫法不统一（x64 / x86_64 / amd64，arm64 / aarch64），都认
    const names = arch === 'x64' ? ['x64', 'x86_64', 'amd64'] : arch === 'arm64' ? ['arm64', 'aarch64'] : [arch];
    const pick = (ext) => names.map((n) => find(`linux-${n}.${ext}`)).find(Boolean) || null;
    const appImage = pick('AppImage');
    const deb = pick('deb');
    // AppImage 版本可以自动替换；deb 安装的版本给出新的 deb 包手动安装
    return { install: appImage, manual: process.env.APPIMAGE ? appImage : deb || appImage };
  }
  return { install: null, manual: null };
}

// 能否在应用内直接安装；不能时返回原因（界面改为「前往下载」）
async function autoInstallBlocker() {
  if (!app.isPackaged) return '开发模式下不支持自动安装';
  if (process.platform === 'win32') return null;
  if (process.platform === 'linux') {
    const target = process.env.APPIMAGE;
    if (!target) return '通过软件包（deb）安装的版本请下载新的安装包后安装';
    try { await fsp.access(target, fs.constants.W_OK); await fsp.access(path.dirname(target), fs.constants.W_OK); }
    catch { return '没有权限替换当前的 AppImage 文件'; }
    return null;
  }
  if (process.platform !== 'darwin') return '当前系统不支持自动安装';
  const bundle = macBundlePath();
  if (!bundle.endsWith('.app')) return '无法定位应用位置';
  if (bundle.includes('/AppTranslocation/') || bundle.startsWith('/Volumes/')) {
    return '应用不在「应用程序」文件夹中运行，请先把它拖到「应用程序」';
  }
  try { await fsp.access(path.dirname(bundle), fs.constants.W_OK); await fsp.access(bundle, fs.constants.W_OK); }
  catch { return '没有权限替换当前应用'; }
  return null;
}

// ---- 快速更新 ----
const HOT_FORMAT = 1;
const boot = () => global.aitoolsBoot || null;
// 签名的内容，与 scripts/hot.js 的 signedText 保持一致
const hotSignedText = (m) => ['aitools-hot', m.format, m.version, m.shellKey, m.file, m.size, m.sha256].join('\n');
// 说明文件可用时返回 null，否则返回原因
function hotProblem(m, version, b = boot()) {
  if (!b || !b.shellKey) return '当前安装包不支持快速更新';
  if (!m || m.format !== HOT_FORMAT || m.version !== version) return '快速更新包的版本不对';
  if (m.file !== `AiTools-${version}-hot.gz` || !/^[0-9a-f]{64}$/.test(String(m.sha256)) || !(m.size > 0)) return '快速更新包的说明文件无效';
  let ok = false;
  try { ok = crypto.verify(null, Buffer.from(hotSignedText(m)), crypto.createPublicKey(b.publicKey), Buffer.from(String(m.sig || ''), 'base64')); } catch { ok = false; }
  if (!ok) return '快速更新包的签名无效';
  if (m.shellKey !== b.shellKey) return '新版本更换了程序外壳，需要用安装包更新';
  const st = b.readState ? b.readState() : null;
  if (st && st.failed === version) return '这个版本的快速更新上次启动失败';
  return null;
}
// 读取说明文件（很小）：按更新源直连或走镜像
async function fetchHotManifest(asset, viaMirror) {
  const tries = viaMirror ? [true] : [false, ...(getSource().source === 'github' ? [] : [true])];
  for (const m of tries) {
    try {
      const { r } = await fetchWithTimeout(m ? mirrored(asset.browser_download_url) : asset.browser_download_url, { timeout: 15000 });
      if (r.ok) return JSON.parse(await r.text());
    } catch { /* 换下一个来源 */ }
  }
  return null;
}
// 代码包里允许的文件
const HOT_PATH = /^(main\.js|preload\.js|build\/icon\.png|(src|renderer)\/[A-Za-z0-9._\-\/]+)$/;
// 解压代码包到 <hotRoot>/<版本>/ 并登记，下次启动时生效；返回写入的文件数
async function applyHot(file, m, b = boot(), onProgress = () => {}) {
  const buf = await fsp.readFile(file);
  if (crypto.createHash('sha256').update(buf).digest('hex') !== m.sha256) throw new Error('快速更新包校验失败（SHA-256 不一致）');
  let pkg;
  try { pkg = JSON.parse(require('zlib').gunzipSync(buf).toString('utf8')); } catch { throw new Error('快速更新包已损坏'); }
  if (!pkg || pkg.format !== HOT_FORMAT || pkg.version !== m.version || pkg.shellKey !== m.shellKey || !pkg.files) throw new Error('快速更新包与说明文件不一致');
  const names = Object.keys(pkg.files);
  for (const need of ['main.js', 'preload.js', 'renderer/index.html']) if (!names.includes(need)) throw new Error('快速更新包缺少 ' + need);
  for (const n of names) if (!HOT_PATH.test(n) || n.split('/').some((x) => x === '..' || x === '.' || x === '')) throw new Error('快速更新包含有不允许的文件：' + n);
  const dest = path.join(b.hotRoot, m.version);
  const tmp = `${dest}.tmp-${process.pid}`;
  await fsp.rm(tmp, { recursive: true, force: true });
  let i = 0;
  for (const n of names) {
    const out = path.join(tmp, ...n.split('/'));
    await fsp.mkdir(path.dirname(out), { recursive: true });
    await fsp.writeFile(out, Buffer.from(pkg.files[n], 'base64'));
    if (++i % 10 === 0) onProgress((i / names.length) * 100);
  }
  await fsp.rm(dest, { recursive: true, force: true });
  await fsp.rename(tmp, dest);
  await fsp.writeFile(b.stateFile, JSON.stringify({ version: m.version, shellKey: m.shellKey, tries: 0, ok: false, at: Date.now() }));
  return names.length;
}

let latest = null;     // 最近一次检查到的版本信息（下载时以此为准，不信任界面传来的地址）
let downloaded = null; // { file, version }
let aborter = null;

async function check() {
  try {
    const api = `https://api.github.com/repos/${REPO}/releases/latest`;
    const headers = { ...UA, Accept: 'application/vnd.github+json' };
    const { source } = getSource();
    let r = null, viaMirror = false, directError = '';
    if (source === 'github' || (source === 'auto' && !preferMirror)) {
      try { ({ r } = await fetchWithTimeout(api, { timeout: 8000, headers })); if (shouldFallback(r.status)) { directError = `HTTP ${r.status}`; r = null; } }
      catch (e) { directError = e.message; }
      if (!r && source === 'github') return { error: `连不上 GitHub（${directError}）。可以在左下角把更新源改为「自动」或「镜像站」` };
    }
    if (!r) {
      try { ({ r } = await fetchWithTimeout(mirrored(api), { timeout: 15000, headers })); viaMirror = true; }
      catch (e) {
        return { error: (alwaysMirror(source) ? `镜像站 ${mirrorHost()} 连接失败` : `连不上 GitHub（${directError}），镜像站 ${mirrorHost()} 也连接失败`) + `：${e.message}。可以在左下角更换更新源` };
      }
      // 本项目已有发布的版本，镜像返回 404 等错误说明镜像地址不对
      if (!r.ok) return { error: `镜像站 ${mirrorHost()} 返回 HTTP ${r.status}，请在左下角更换更新源或镜像地址` };
      if (source === 'auto') preferMirror = true;
    }
    if (r.status === 404) return { error: '还没有发布任何版本' };
    if (!r.ok) return { error: `GitHub 返回 HTTP ${r.status}` };
    let d;
    try { d = JSON.parse(await r.text()); } catch { return { error: viaMirror ? `镜像站 ${mirrorHost()} 返回的不是 GitHub 的数据，请检查镜像地址` : 'GitHub 返回的数据无法识别' }; }
    const current = app.getVersion();
    const version = String(d.tag_name || '').replace(/^v/i, '');
    const { install, manual } = pickAssets(d.assets || []);
    latest = { version, install, pageUrl: d.html_url, hot: null };
    const hasUpdate = compareVer(version, current) > 0;
    // 有快速更新包、签名有效、外壳没变时，用快速更新
    let hotNote = '';
    if (hasUpdate && app.isPackaged && boot() && boot().shellKey) {
      const ma = (d.assets || []).find((a) => a.name === `AiTools-${version}-hot.json`);
      const ba = (d.assets || []).find((a) => a.name === `AiTools-${version}-hot.gz`);
      if (ma && ba) {
        const m = await fetchHotManifest(ma, viaMirror);
        const why = m ? hotProblem(m, version) : '读取快速更新包的说明文件失败';
        if (!why && ba.size === m.size) latest.hot = { manifest: m, asset: ba };
        else hotNote = why || '快速更新包大小不一致';
      }
    }
    const hot = !!latest.hot;
    const blocker = hot ? null : install ? await autoInstallBlocker() : '没有找到适合当前系统的安装包';
    return {
      hot, hotNote,
      current, latest: version,
      hasUpdate,
      // Release 正文里 <!-- i18n --> 之后是英文和日文日志，<!-- downloads --> 之后（或旧版本的「## 下载」之后）是下载说明；界面是中文，只显示中文日志
      notes: String(d.body || '').split('<!-- downloads -->')[0].split('<!-- i18n -->')[0].split(/^##\s*(?:下载|Download)\s*$/m)[0]
        .replace(/^##\s*更新日志\s*$/m, '').trim(),
      publishedAt: d.published_at,
      pageUrl: d.html_url,
      // 用镜像检查到的更新，「前往下载」也给镜像地址（浏览器多半同样连不上 GitHub）
      manualUrl: manual ? (viaMirror ? mirrored(manual.browser_download_url) : manual.browser_download_url) : d.html_url,
      mirror: viaMirror ? mirrorHost() : null,
      source,
      assetName: hot ? latest.hot.asset.name : install ? install.name : null,
      assetSize: hot ? latest.hot.asset.size : install ? install.size : 0,
      canAutoInstall: !blocker,
      blocker,
    };
  } catch (e) {
    return { error: '网络连接失败：' + e.message };
  }
}

// 下载安装包：流式写入临时目录，边下边算 SHA-256；onProgress({ received, total, speed, mirror })
// 按更新源下载：「自动」先直连 GitHub，连不上、超时或中途卡住 30 秒时从头改用镜像；SHA-256 与 Release 公布的摘要比对
async function download(onProgress) {
  if (!latest || !(latest.hot || latest.install)) return { error: '请先检查更新' };
  const hot = latest.hot;
  const asset = hot ? hot.asset : latest.install;
  if (downloaded && downloaded.version === latest.version && downloaded.name === asset.name && fs.existsSync(downloaded.file)) {
    onProgress({ received: asset.size, total: asset.size, speed: 0 });
    return { ok: true };
  }
  const dir = path.join(os.tmpdir(), 'aitools-update');
  await fsp.mkdir(dir, { recursive: true });
  const file = path.join(dir, asset.name);
  const part = file + '.part';
  const user = (aborter = new AbortController());
  const { source } = getSource();
  const sources = alwaysMirror(source) ? [true] : source === 'github' ? [false] : preferMirror ? [true] : [false, true];
  let lastError = '';
  try {
    for (const viaMirror of sources) {
      const url = viaMirror ? mirrored(asset.browser_download_url) : asset.browser_download_url;
      const r = await downloadOnce(url, part, asset, user.signal, (p) => onProgress({ ...p, mirror: viaMirror ? mirrorHost() : null }));
      if (user.signal.aborted) return { canceled: true };
      if (r.ok) {
        // GitHub 为 Release 附件提供 sha256 摘要，校验通过才允许安装；快速更新包以签过名的说明文件为准
        const expected = hot ? hot.manifest.sha256 : String(asset.digest || '').replace(/^sha256:/i, '').toLowerCase();
        if (expected && expected !== r.sha256) { await fsp.rm(part, { force: true }); return { error: '文件校验失败（SHA-256 不一致），已放弃安装' }; }
        await fsp.rename(part, file);
        onProgress({ received: r.received, total: r.received, speed: 0, mirror: viaMirror ? mirrorHost() : null });
        downloaded = { file, version: latest.version, name: asset.name, hot: hot ? hot.manifest : null };
        if (viaMirror && source === 'auto') preferMirror = true;
        return { ok: true, verified: !!expected, mirror: viaMirror ? mirrorHost() : null };
      }
      lastError = viaMirror ? `镜像站 ${mirrorHost()}：${r.error}` : r.error;
      if (!r.retry) break;
    }
    return { error: (lastError || '下载失败') + (source === 'github' ? '。可以在左下角把更新源改为「自动」或「镜像站」' : '') };
  } finally {
    await fsp.rm(part, { force: true }).catch(() => {});
    aborter = null;
  }
}

// 下载一次：返回 { ok, received, sha256 } 或 { error, retry }（retry 表示可以换镜像再试）
async function downloadOnce(url, part, asset, signal, onProgress) {
  let out = null, ac = null, stall = null;
  try {
    let r;
    ({ r, ac } = await fetchWithTimeout(url, { timeout: 20000, signal }));
    if (!r.ok || !r.body) return { error: `下载失败：HTTP ${r.status}`, retry: true };
    const total = Number(r.headers.get('content-length')) || asset.size || 0;
    const hash = crypto.createHash('sha256');
    out = fs.createWriteStream(part);
    const reader = r.body.getReader();
    let stalled = false;
    const kick = () => { clearTimeout(stall); stall = setTimeout(() => { stalled = true; ac.abort(); }, 30000); };
    kick();
    let received = 0, lastTick = 0, lastBytes = 0, lastTime = Date.now(), speed = 0;
    onProgress({ received: 0, total, speed: 0 });
    for (;;) {
      let chunk;
      try { chunk = await reader.read(); }
      catch (e) { if (signal.aborted) return { error: '已取消' }; return { error: stalled ? '下载中断（30 秒没有收到数据）' : '下载中断：' + e.message, retry: true }; }
      if (chunk.done) break;
      kick();
      const value = chunk.value;
      hash.update(value);
      received += value.length;
      if (!out.write(value)) await new Promise((res) => out.once('drain', res));
      const now = Date.now();
      if (now - lastTick > 150) {
        if (now - lastTime >= 500) { speed = ((received - lastBytes) * 1000) / (now - lastTime); lastBytes = received; lastTime = now; }
        onProgress({ received, total, speed });
        lastTick = now;
      }
    }
    clearTimeout(stall);
    await new Promise((res, rej) => out.end((err) => (err ? rej(err) : res())));
    out = null;
    if (asset.size && received !== asset.size) return { error: '下载的文件不完整', retry: true };
    return { ok: true, received, sha256: hash.digest('hex') };
  } catch (e) {
    if (signal.aborted) return { error: '已取消' };
    return { error: e.message, retry: true };
  } finally {
    clearTimeout(stall);
    if (out) { const o = out; await new Promise((res) => { o.once('close', res); o.destroy(); }); }
  }
}

function cancel() { if (aborter) aborter.abort(); }

const run = (cmd, args) => new Promise((resolve, reject) =>
  execFile(cmd, args, { maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => (err ? reject(err) : resolve(stdout))));
const shq = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";
const psq = (s) => "'" + String(s).replace(/'/g, "''") + "'";

// 更新结果记录：退出前写入，新版本（或安装失败后重新打开的旧版本）启动时读取并提示
const pendingFile = () => path.join(app.getPath('userData'), 'update-pending.json');
const errorFile = () => path.join(app.getPath('userData'), 'update-error.txt');

// 目录占用的字节数（用 du，解压时用来估算进度）
async function dirBytes(dir) {
  try { return parseInt(await run('/usr/bin/du', ['-sk', dir]), 10) * 1024 || 0; } catch { return 0; }
}

// 复制文件并报告进度（0–100）
async function copyWithProgress(src, dest, onPct) {
  const total = (await fsp.stat(src)).size || 1;
  let done = 0, last = 0;
  await new Promise((resolve, reject) => {
    const r = fs.createReadStream(src);
    const w = fs.createWriteStream(dest, { mode: 0o755 });
    r.on('data', (c) => {
      done += c.length;
      const now = Date.now();
      if (now - last > 120) { last = now; onPct((done / total) * 100); }
    });
    r.on('error', reject); w.on('error', reject); w.on('finish', resolve);
    r.pipe(w);
  });
  onPct(100);
}

// Windows 安装版装在 Program Files 下时是「所有用户」安装，否则是「仅当前用户」
function winInstallModeFlag() {
  const exe = process.execPath.toLowerCase();
  const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.ProgramW6432]
    .filter(Boolean).map((p) => p.toLowerCase().replace(/\\+$/, '') + '\\');
  return roots.some((r) => exe.startsWith(r)) ? '/allusers' : '/currentuser';
}

// 安装：耗时的步骤（解压、复制）在应用退出前完成并显示进度；退出后只剩替换文件（改名，瞬间完成）和重新打开
// Windows 安装版交给 NSIS 安装程序，显示它自己的安装进度窗口，装完自动打开新版本
// onProgress({ step, percent })
async function install(onProgress = () => {}) {
  if (!downloaded || !fs.existsSync(downloaded.file)) return { error: '安装包不存在，请重新下载' };
  if (downloaded.hot) return installHot(onProgress);
  const blocker = await autoInstallBlocker();
  if (blocker) return { error: blocker };
  const file = downloaded.file;
  const version = downloaded.version;
  const step = (name, percent) => onProgress({ step: name, percent: Math.max(0, Math.min(100, Math.round(percent))) });
  await fsp.rm(errorFile(), { force: true }).catch(() => {});
  let launch; // 退出后执行的命令

  if (process.platform === 'win32' && !isPortable()) {
    step('正在启动安装程序…', 100);
    // 不带 /S：显示安装进度窗口；--updated 跳过选择目录等页面并保留快捷方式；
    // build/installer.nsh 让安装程序在 --updated 时装完自动关闭并打开新版本
    launch = () => spawn(file, ['--updated', '--force-run', winInstallModeFlag()], { detached: true, stdio: 'ignore' }).unref();
  } else if (process.platform === 'win32') {
    // 免安装版：先把新 exe 复制到旧 exe 旁边（显示进度），退出后改名替换
    const target = process.env.PORTABLE_EXECUTABLE_FILE;
    const staged = target + '.new';
    try { await copyWithProgress(file, staged, (p) => step('正在复制新版本…', p)); }
    catch (e) { await fsp.rm(staged, { force: true }).catch(() => {}); return { error: '复制新版本失败：' + e.message }; }
    const script = [
      `Wait-Process -Id ${process.pid} -ErrorAction SilentlyContinue`,
      '$ok = $false',
      `for ($i = 0; $i -lt 40; $i++) { try { Move-Item -LiteralPath ${psq(staged)} -Destination ${psq(target)} -Force -ErrorAction Stop; $ok = $true; break } catch { Start-Sleep -Milliseconds 250 } }`,
      `if (-not $ok) { Remove-Item -LiteralPath ${psq(staged)} -Force -ErrorAction SilentlyContinue; Set-Content -LiteralPath ${psq(errorFile())} -Value '旧版本的文件被占用，无法替换' -Encoding UTF8 }`,
      `Start-Process -FilePath ${psq(target)}`,
    ].join('; ');
    launch = () => spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
      '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  } else if (process.platform === 'linux') {
    // AppImage：复制到同目录（显示进度）后直接改名替换；正在运行的程序不受影响，退出后打开新文件
    const target = process.env.APPIMAGE;
    const staged = target + '.new-' + Date.now();
    try {
      await copyWithProgress(file, staged, (p) => step('正在复制新版本…', p));
      await fsp.chmod(staged, 0o755);
      step('正在替换旧版本…', 100);
      await fsp.rename(staged, target);
    } catch (e) {
      await fsp.rm(staged, { force: true }).catch(() => {});
      return { error: '替换 AppImage 失败：' + e.message };
    }
    const script = [
      `while kill -0 ${process.pid} 2>/dev/null; do sleep 0.2; done`,
      `nohup ${shq(target)} >/dev/null 2>&1 &`,
    ].join('\n');
    launch = () => spawn('/bin/bash', ['-c', script], { detached: true, stdio: 'ignore' }).unref();
  } else {
    // macOS：直接解压到旧应用所在的文件夹（同一磁盘，退出后改名即可替换），解压时显示进度
    const old = macBundlePath();
    const parent = path.dirname(old);
    const stage = path.join(parent, `.aitools-update-${version}`);
    await fsp.rm(stage, { recursive: true, force: true });
    try { await fsp.mkdir(stage, { recursive: true }); }
    catch (e) { return { error: '无法写入应用所在的文件夹：' + e.message }; }
    let total = 0;
    try { const m = (await run('/usr/bin/unzip', ['-Zt', file])).match(/([\d,]+) bytes uncompressed/); if (m) total = parseInt(m[1].replace(/,/g, ''), 10); }
    catch { /* 拿不到大小时只显示步骤 */ }
    step('正在解压新版本…', 0);
    let unzipping = true;
    const poll = (async () => {
      while (unzipping) {
        await new Promise((r) => setTimeout(r, 400));
        if (unzipping && total) step('正在解压新版本…', Math.min(97, ((await dirBytes(stage)) / total) * 100));
      }
    })();
    try { await run('/usr/bin/ditto', ['-x', '-k', file, stage]); }
    catch (e) { unzipping = false; await fsp.rm(stage, { recursive: true, force: true }); return { error: '解压安装包失败：' + e.message }; }
    unzipping = false; await poll;
    const newApp = (await fsp.readdir(stage)).find((n) => n.endsWith('.app'));
    if (!newApp || !fs.existsSync(path.join(stage, newApp, 'Contents', 'MacOS'))) {
      await fsp.rm(stage, { recursive: true, force: true });
      return { error: '安装包中没有找到完整的应用' };
    }
    step('正在准备新版本…', 98);
    const src = path.join(stage, newApp);
    await run('/usr/bin/xattr', ['-cr', src]).catch(() => {});
    step('新版本已准备好', 100);
    // 应用改名后（如 AI Cleaner.app → AiTools.app）同时改掉 .app 的文件名；目标位置已有同名应用时保持原位置
    const renamed = path.join(parent, newApp);
    const dest = renamed !== old && !fs.existsSync(renamed) ? renamed : old;
    const backup = old + '.old-' + Date.now();
    const err = errorFile();
    const script = [
      `while kill -0 ${process.pid} 2>/dev/null; do sleep 0.2; done`,
      `if mv ${shq(old)} ${shq(backup)}; then`,
      `  if mv ${shq(src)} ${shq(dest)}; then rm -rf ${shq(backup)}`,
      `  else mv ${shq(backup)} ${shq(old)}; echo '替换应用失败，已保留旧版本' > ${shq(err)}; fi`,
      `else echo '无法移动旧版本的应用（可能没有权限）' > ${shq(err)}; fi`,
      `if [ -d ${shq(dest)} ]; then open ${shq(dest)}; else open ${shq(old)}; fi`,
      `rm -rf ${shq(stage)}`,
    ].join('\n');
    launch = () => spawn('/bin/bash', ['-c', script], { detached: true, stdio: 'ignore' }).unref();
  }

  await fsp.writeFile(pendingFile(), JSON.stringify({ from: app.getVersion(), to: version, at: Date.now() })).catch(() => {});
  launch();
  setTimeout(() => app.quit(), 800);
  return { ok: true, external: process.platform === 'win32' && !isPortable() };
}

// 快速更新：解压代码 → 记录更新 → 重新启动
async function installHot(onProgress) {
  const m = downloaded.hot;
  try {
    onProgress({ step: '正在解压新版本…', percent: 0 });
    await applyHot(downloaded.file, m, boot(), (pct) => onProgress({ step: '正在解压新版本…', percent: Math.round(pct) }));
  } catch (e) {
    return { error: e.message };
  }
  onProgress({ step: '新版本已准备好', percent: 100 });
  await fsp.writeFile(pendingFile(), JSON.stringify({ from: app.getVersion(), to: m.version, at: Date.now(), hot: true })).catch(() => {});
  await fsp.rm(downloaded.file, { force: true }).catch(() => {});
  downloaded = null;
  // 免安装版和 AppImage 要重新启动原来的文件，而不是解压出来的临时程序
  const exe = process.env.PORTABLE_EXECUTABLE_FILE || process.env.APPIMAGE;
  setTimeout(() => { app.relaunch(exe ? { execPath: exe } : undefined); app.quit(); }, 800);
  return { ok: true, external: false, hot: true };
}

// 启动时调用一次：上次更新是否成功（成功、失败或没有更新过），读完即删除记录
async function takeResult() {
  let p = null, err = '';
  try { p = JSON.parse(await fsp.readFile(pendingFile(), 'utf8')); } catch { return null; }
  try { err = (await fsp.readFile(errorFile(), 'utf8')).trim(); } catch { /* 没有错误记录 */ }
  await fsp.rm(pendingFile(), { force: true }).catch(() => {});
  await fsp.rm(errorFile(), { force: true }).catch(() => {});
  if (!p || !p.to || Date.now() - (p.at || 0) > 24 * 3600 * 1000) return null;
  const now = app.getVersion();
  if (compareVer(now, p.to) >= 0) return { ok: true, from: p.from, version: now, hot: !!p.hot };
  const st = boot() && boot().readState ? boot().readState() : null;
  if (p.hot && st && st.failed === p.to) {
    return { ok: false, from: p.from, to: p.to, current: now, error: `快速更新到 v${p.to} 后程序没能正常启动，已自动恢复到 v${now}。再点「检查更新」会改用安装包更新。`, pageUrl: `https://github.com/${REPO}/releases/tag/v${p.to}` };
  }
  return {
    ok: false, from: p.from, to: p.to, current: now,
    error: err || '新版本没有安装成功（安装程序可能被取消或关闭）',
    pageUrl: `https://github.com/${REPO}/releases/tag/v${p.to}`,
  };
}

// 只允许打开本项目在 GitHub 上的链接
function openUrl(url) {
  if (typeof url !== 'string') return;
  const u = url.toLowerCase();
  const ok = [`https://github.com/${REPO}/`, mirrored(`https://github.com/${REPO}/`)].some((p) => u.startsWith(p.toLowerCase()));
  if (ok) return shell.openExternal(url);
}

module.exports = { check, download, cancel, install, takeResult, openUrl, getSource, setSource, _test: { compareVer, pickAssets, mirrored, normalizeMirror, hotProblem, hotSignedText, applyHot, HOT_PATH } };
