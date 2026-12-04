// 应用内更新：检查 GitHub Releases → 下载完整安装包（带进度、可取消、SHA-256 校验）→ 退出并安装 → 重新打开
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

let latest = null;     // 最近一次检查到的版本信息（下载时以此为准，不信任界面传来的地址）
let downloaded = null; // { file, version }
let aborter = null;

async function check() {
  try {
    const r = await net.fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { ...UA, Accept: 'application/vnd.github+json' },
    });
    if (r.status === 404) return { error: '还没有发布任何版本' };
    if (!r.ok) return { error: `GitHub 返回 HTTP ${r.status}` };
    const d = await r.json();
    const current = app.getVersion();
    const version = String(d.tag_name || '').replace(/^v/i, '');
    const { install, manual } = pickAssets(d.assets || []);
    latest = { version, install, pageUrl: d.html_url };
    const blocker = install ? await autoInstallBlocker() : '没有找到适合当前系统的安装包';
    return {
      current, latest: version,
      hasUpdate: compareVer(version, current) > 0,
      // Release 正文里 <!-- i18n --> 之后是英文和日文日志，<!-- downloads --> 之后（或旧版本的「## 下载」之后）是下载说明；界面是中文，只显示中文日志
      notes: String(d.body || '').split('<!-- downloads -->')[0].split('<!-- i18n -->')[0].split(/^##\s*(?:下载|Download)\s*$/m)[0]
        .replace(/^##\s*更新日志\s*$/m, '').trim(),
      publishedAt: d.published_at,
      pageUrl: d.html_url,
      manualUrl: manual ? manual.browser_download_url : d.html_url,
      assetName: install ? install.name : null,
      assetSize: install ? install.size : 0,
      canAutoInstall: !blocker,
      blocker,
    };
  } catch (e) {
    return { error: '网络连接失败：' + e.message };
  }
}

// 下载安装包：流式写入临时目录，边下边算 SHA-256；onProgress({ received, total, speed })
async function download(onProgress) {
  if (!latest || !latest.install) return { error: '请先检查更新' };
  const asset = latest.install;
  if (downloaded && downloaded.version === latest.version && fs.existsSync(downloaded.file)) {
    onProgress({ received: asset.size, total: asset.size, speed: 0 });
    return { ok: true };
  }
  const dir = path.join(os.tmpdir(), 'aitools-update');
  await fsp.mkdir(dir, { recursive: true });
  const file = path.join(dir, asset.name);
  const part = file + '.part';
  aborter = new AbortController();
  let out;
  try {
    const r = await net.fetch(asset.browser_download_url, { headers: UA, signal: aborter.signal });
    if (!r.ok || !r.body) throw new Error(`下载失败：HTTP ${r.status}`);
    const total = Number(r.headers.get('content-length')) || asset.size || 0;
    const hash = crypto.createHash('sha256');
    out = fs.createWriteStream(part);
    const reader = r.body.getReader();
    let received = 0, lastTick = 0, lastBytes = 0, lastTime = Date.now(), speed = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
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
    await new Promise((res, rej) => out.end((err) => (err ? rej(err) : res())));
    out = null;
    if (asset.size && received !== asset.size) throw new Error('下载的文件不完整，请重试');
    // GitHub 为 Release 附件提供 sha256 摘要，校验通过才允许安装
    const expected = String(asset.digest || '').replace(/^sha256:/i, '').toLowerCase();
    const actual = hash.digest('hex');
    if (expected && expected !== actual) throw new Error('文件校验失败（SHA-256 不一致），已放弃安装');
    await fsp.rename(part, file);
    onProgress({ received, total: received, speed: 0 });
    downloaded = { file, version: latest.version };
    return { ok: true, verified: !!expected };
  } catch (e) {
    if (out) out.destroy();
    await fsp.rm(part, { force: true }).catch(() => {});
    if (aborter && aborter.signal.aborted) return { canceled: true };
    return { error: e.message };
  } finally {
    aborter = null;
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

// 启动时调用一次：上次更新是否成功（成功、失败或没有更新过），读完即删除记录
async function takeResult() {
  let p = null, err = '';
  try { p = JSON.parse(await fsp.readFile(pendingFile(), 'utf8')); } catch { return null; }
  try { err = (await fsp.readFile(errorFile(), 'utf8')).trim(); } catch { /* 没有错误记录 */ }
  await fsp.rm(pendingFile(), { force: true }).catch(() => {});
  await fsp.rm(errorFile(), { force: true }).catch(() => {});
  if (!p || !p.to || Date.now() - (p.at || 0) > 24 * 3600 * 1000) return null;
  const now = app.getVersion();
  if (compareVer(now, p.to) >= 0) return { ok: true, from: p.from, version: now };
  return {
    ok: false, from: p.from, to: p.to,
    error: err || '新版本没有安装成功（安装程序可能被取消或关闭）',
    pageUrl: `https://github.com/${REPO}/releases/tag/v${p.to}`,
  };
}

// 只允许打开本项目在 GitHub 上的链接
function openUrl(url) {
  if (typeof url === 'string' && url.toLowerCase().startsWith(`https://github.com/${REPO}/`.toLowerCase())) return shell.openExternal(url);
}

module.exports = { check, download, cancel, install, takeResult, openUrl, _test: { compareVer, pickAssets } };
