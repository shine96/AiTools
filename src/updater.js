// 应用内更新：检查 GitHub Releases → 下载完整安装包（带进度、可取消、SHA-256 校验）→ 退出并安装 → 重新打开
//
// 不使用 electron-updater：macOS 上它要求应用经过付费证书签名，本项目的安装包没有签名。
// 各平台安装方式：
//   Windows 安装版：静默运行新的 NSIS 安装包（/S），装完自动启动（--force-run）
//   Windows 免安装版：等本进程退出 → 用新 exe 覆盖旧 exe → 启动
//   macOS：下载 zip 并解压 → 等本进程退出 → 替换 .app（失败则还原）→ 启动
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

// 退出并安装；成功时应用会退出，新版本安装完成后自动启动
async function install() {
  if (!downloaded || !fs.existsSync(downloaded.file)) return { error: '安装包不存在，请重新下载' };
  const blocker = await autoInstallBlocker();
  if (blocker) return { error: blocker };
  const file = downloaded.file;

  if (process.platform === 'win32' && !isPortable()) {
    // electron-builder 的 NSIS 安装包：/S 静默安装到原位置，--updated 保留快捷方式，--force-run 装完启动
    spawn(file, ['--updated', '/S', '--force-run'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  } else if (process.platform === 'win32') {
    const target = process.env.PORTABLE_EXECUTABLE_FILE;
    const script = [
      `Wait-Process -Id ${process.pid} -ErrorAction SilentlyContinue`,
      'Start-Sleep -Milliseconds 500',
      `for ($i = 0; $i -lt 20; $i++) { try { Copy-Item -LiteralPath ${psq(file)} -Destination ${psq(target)} -Force -ErrorAction Stop; break } catch { Start-Sleep -Milliseconds 500 } }`,
      `Start-Process -FilePath ${psq(target)}`,
    ].join('; ');
    spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
      '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  } else if (process.platform === 'linux') {
    // AppImage：本进程退出后，用新文件替换原 AppImage（先复制到同目录再改名，替换失败时保留原文件），然后重新启动
    const target = process.env.APPIMAGE;
    const tmp = target + '.new-' + Date.now();
    const script = [
      `while kill -0 ${process.pid} 2>/dev/null; do sleep 0.3; done`,
      `if cp ${shq(file)} ${shq(tmp)} && chmod +x ${shq(tmp)} && mv -f ${shq(tmp)} ${shq(target)}; then :; else rm -f ${shq(tmp)}; fi`,
      `nohup ${shq(target)} >/dev/null 2>&1 &`,
    ].join('\n');
    spawn('/bin/bash', ['-c', script], { detached: true, stdio: 'ignore' }).unref();
  } else {
    // macOS：先在临时目录解压并确认新 .app 完整，再交给后台脚本在本进程退出后替换
    const stage = path.join(path.dirname(file), 'stage-' + downloaded.version);
    await fsp.rm(stage, { recursive: true, force: true });
    await fsp.mkdir(stage, { recursive: true });
    try { await run('/usr/bin/ditto', ['-x', '-k', file, stage]); }
    catch (e) { return { error: '解压安装包失败：' + e.message }; }
    const newApp = (await fsp.readdir(stage)).find((n) => n.endsWith('.app'));
    if (!newApp) return { error: '安装包中没有找到应用' };
    const src = path.join(stage, newApp);
    const old = macBundlePath();
    // 应用改名后（如 AI Cleaner.app → AiTools.app）同时改掉 .app 的文件名；目标位置已有同名应用时保持原位置
    const renamed = path.join(path.dirname(old), newApp);
    const dest = renamed !== old && !fs.existsSync(renamed) ? renamed : old;
    const backup = old + '.old-' + Date.now();
    const script = [
      `while kill -0 ${process.pid} 2>/dev/null; do sleep 0.3; done`,
      `if mv ${shq(old)} ${shq(backup)}; then`,
      `  if ditto ${shq(src)} ${shq(dest)}; then rm -rf ${shq(backup)}; else rm -rf ${shq(dest)}; mv ${shq(backup)} ${shq(old)}; fi`,
      'fi',
      `if [ -d ${shq(dest)} ]; then xattr -cr ${shq(dest)} 2>/dev/null; open ${shq(dest)}; else open ${shq(old)}; fi`,
      `rm -rf ${shq(stage)}`,
    ].join('\n');
    spawn('/bin/bash', ['-c', script], { detached: true, stdio: 'ignore' }).unref();
  }
  setTimeout(() => app.quit(), 300);
  return { ok: true };
}

// 只允许打开本项目在 GitHub 上的链接
function openUrl(url) {
  if (typeof url === 'string' && url.toLowerCase().startsWith(`https://github.com/${REPO}/`.toLowerCase())) return shell.openExternal(url);
}

module.exports = { check, download, cancel, install, openUrl, _test: { compareVer, pickAssets } };
