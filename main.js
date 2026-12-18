const { app, BrowserWindow, ipcMain, shell, dialog, nativeImage, nativeTheme, screen, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const junk = require('./src/junk');
const appCategory = require('./src/appcategory');
const appsImpl = process.platform === 'win32' ? require('./src/apps-win') : process.platform === 'linux' ? require('./src/apps-linux') : require('./src/apps-mac');

const tray = require('./src/tray');

let win;
let quitting = false; // 真正退出（托盘菜单「退出」、安装更新、系统关机）时为 true，关闭窗口不再改为隐藏
app.on('before-quit', () => { quitting = true; });

// 显示主窗口（隐藏在托盘、最小化或已关闭时都能找回）
function showWindow() {
  if (!win || win.isDestroyed()) { createWindow(); return; }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// 只允许运行一个 AiTools：再次打开（例如连续双击图标）时不新开窗口，而是把已有窗口调到最前面
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
app.on('second-instance', () => { if (app.isReady()) showWindow(); });
let lastApps = [];          // 最近一次扫描的应用列表（卸载时以此为准，不信任渲染进程传来的数据）
let lastJunkPaths = new Set(); // 最近一次扫描出的可清理路径
const leftoverCache = new Map(); // appId -> 残留路径集合
const leftoverItems = new Map(); // 残留项 id -> 残留项（卸载后扫描的结果；清理时只接受这里面的 id）
const installProfiles = new Map(); // appId -> 卸载前记录的安装目录和 exe 名称（Windows）
const leftoversWin = process.platform === 'win32' ? require('./src/leftovers-win') : null;

function createWindow() {
  win = new BrowserWindow({
    width: 1180, height: 780, minWidth: 960, minHeight: 600,
    title: 'AiTools',
    icon: path.join(__dirname, 'build', 'icon.png'),
    backgroundColor: '#0f1115',
    // 隐藏系统标题栏：macOS 保留红绿灯按钮；Windows/Linux 用与界面同色的标题栏覆盖层绘制最小化/最大化/关闭按钮，
    // 避免默认的白色标题栏与深色界面形成反差
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
    ...(process.platform === 'darwin' ? {} : { titleBarOverlay: { color: '#0f1115', symbolColor: '#c9cfdb', height: 36 } }),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  // 界面成功打开：告诉 boot.js 这一版代码可用（快速更新后连续启动失败会自动改回安装包自带的代码）
  win.webContents.once('did-finish-load', () => { if (global.aitoolsBoot) global.aitoolsBoot.confirm(); });
  // 关闭窗口时隐藏到托盘，应用在后台继续运行（托盘菜单里可以关掉）
  win.on('session-end', () => { quitting = true; }); // Windows 注销或关机：直接退出，不能拦住
  win.on('close', (e) => {
    if (quitting || !tray.shouldHideOnClose()) return;
    e.preventDefault();
    win.hide();
    tray.hintOnce();
  });
}

const send = (ch, data) => win && !win.isDestroyed() && win.webContents.send(ch, data);
const trash = (p) => shell.trashItem(p);

ipcMain.handle('env', () => ({ platform: process.platform, version: app.getVersion(), categories: appCategory.CATEGORIES }));

// ---- AI 垃圾 ----
ipcMain.handle('junk:scan', async (_e, opts) => {
  const res = await junk.scanJunk(opts, (p) => send('progress', { scope: 'junk', ...p }));
  for (const g of res) for (const it of g.items) lastJunkPaths.add(it.path);
  return res;
});
ipcMain.handle('junk:pickProject', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'], title: '选择要扫描的项目目录' });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('junk:scanProject', async (_e, dir) => {
  const res = await junk.scanProjects(dir, {}, (p) => send('progress', { scope: 'junk', ...p }));
  for (const g of res) for (const it of g.items) lastJunkPaths.add(it.path);
  return res;
});
ipcMain.handle('junk:delete', async (_e, { paths, permanent }) => {
  const allowed = paths.filter((p) => lastJunkPaths.has(p)); // 只允许删除扫描结果中的路径
  const res = await junk.deletePaths(allowed, { permanent, trash }, (p) => send('progress', { scope: 'junk-del', ...p }));
  for (const p of res.ok) lastJunkPaths.delete(p);
  return res;
});

// ---- 软件管理 ----
ipcMain.handle('apps:scan', async () => {
  lastApps = await appsImpl.scanApps((p) => send('progress', { scope: 'apps', ...p }));
  for (const a of lastApps) a.category = appCategory.categorize(a);
  return lastApps;
});
ipcMain.handle('apps:sizes', async (_e, ids) => {
  const res = await appsImpl.appSizes(ids, lastApps);
  for (const a of lastApps) if (res[a.id] != null) a.size = res[a.id];
  return res;
});
ipcMain.handle('apps:icon', async (_e, id) => {
  const a = lastApps.find((x) => x.id === id);
  if (!a) return null;
  if (process.platform === 'linux') {
    // Linux：图标是扫描时从图标主题中找到的 png / svg 文件
    if (!a.icon) return null;
    try {
      if (/\.svg$/i.test(a.icon)) {
        const buf = await require('fs').promises.readFile(a.icon);
        return buf.length < 2 * 1024 * 1024 ? 'data:image/svg+xml;base64,' + buf.toString('base64') : null;
      }
      const img = nativeImage.createFromPath(a.icon);
      return img.isEmpty() ? null : img.resize({ width: 64, height: 64, quality: 'best' }).toDataURL();
    } catch { return null; }
  }
  const target = process.platform === 'win32' ? (a.icon || '') : a.location;
  if (!target) return null;
  try {
    // macOS 上 getFileIcon 对 .app 只返回通用图标，改用 QuickLook 缩略图获取真实图标
    const img = process.platform === 'darwin'
      ? await nativeImage.createThumbnailFromPath(target, { width: 64, height: 64 })
      : await app.getFileIcon(target, { size: 'normal' });
    return img.isEmpty() ? null : img.toDataURL();
  } catch { return null; }
});
ipcMain.handle('apps:leftovers', async (_e, id) => {
  const a = lastApps.find((x) => x.id === id);
  if (!a) return [];
  const res = await appsImpl.findLeftovers(a);
  leftoverCache.set(id, new Set(res.map((r) => r.path)));
  return res;
});
ipcMain.handle('apps:uninstall', async (_e, { id, leftovers = [], silent = true }) => {
  const a = lastApps.find((x) => x.id === id);
  if (!a) return { ok: false, error: '未找到该应用，请重新扫描' };
  if (!a.uninstallable) return { ok: false, error: a.blockReason || '该软件不可卸载' };
  const allowed = leftovers.filter((p) => leftoverCache.get(id)?.has(p) && junk.isSafeToDelete(p));
  // 卸载前记下安装目录和其中的 exe（卸载后通常就没有了），用于之后查找残留
  if (leftoversWin) { try { installProfiles.set(id, await leftoversWin.profile(a)); } catch { installProfiles.set(id, { dirs: [], exes: [] }); } }
  try {
    return await appsImpl.uninstall(a, { leftovers: allowed, trash, silent }); // { ok, canceled, log, failed }
  } catch (e) {
    return { ok: false, error: e.message };
  }
});
// 卸载后查找残留：Windows 查注册表、快捷方式、文件、计划任务和服务；macOS / Linux 查数据文件
ipcMain.handle('apps:leftoverScan', async (_e, ids = []) => {
  const removed = new Set(ids);
  const out = {};
  for (const id of ids) {
    const a = lastApps.find((x) => x.id === id);
    if (!a) { out[id] = []; continue; }
    send('progress', { scope: 'leftovers', name: a.name });
    let items = [];
    try {
      if (leftoversWin) items = await leftoversWin.scan(a, installProfiles.get(id) || { dirs: [], exes: [] }, lastApps, removed);
      else items = (await appsImpl.findLeftovers(a)).filter((r) => junk.isSafeToDelete(r.path)).map((r, i) => ({
        id: `${id}#${i}`, type: /\/(autostart)\//.test(r.path) || /\.desktop$/.test(r.path) ? 'shortcut' : /\/Preferences\//.test(r.path) ? 'pref' : 'file',
        path: r.path, label: r.path, size: r.size, conf: 'high', checked: true, admin: false,
        why: /LaunchAgents|autostart/.test(r.path) ? '开机启动项' : /\/Preferences\//.test(r.path) ? '偏好设置' : '软件数据',
      }));
    } catch (e) { items = []; }
    for (const it of items) leftoverItems.set(it.id, { ...it, appId: id });
    out[id] = items;
  }
  return out;
});
ipcMain.handle('apps:leftoverClean', async (_e, itemIds = []) => {
  const items = itemIds.map((i) => leftoverItems.get(i)).filter(Boolean);
  if (!items.length) return { done: [], failed: [] };
  if (leftoversWin) {
    const d = new Date(), p2 = (n) => String(n).padStart(2, '0');
    const backupDir = path.join(app.getPath('userData'), 'registry-backup', `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`);
    try { return await leftoversWin.clean(items, { trash, backupDir }); } catch (e) { return { done: [], failed: items.map((it) => ({ id: it.id, error: e.message })) }; }
  }
  const done = [], failed = [];
  for (const it of items) {
    try {
      if (!junk.isSafeToDelete(it.path)) throw new Error('受保护的位置，已拒绝删除');
      if (fs.existsSync(it.path)) await trash(it.path);
      done.push(it.id);
    } catch (e) { failed.push({ id: it.id, error: e.message }); }
  }
  return { done, failed };
});
ipcMain.handle('apps:openBackup', (_e, dir) => { if (dir && dir.startsWith(path.join(app.getPath('userData'), 'registry-backup'))) shell.openPath(dir); });
ipcMain.handle('reveal', (_e, p) => shell.showItemInFolder(p));

// ---- 内存清理（见 src/memory.js） ----
const memory = require('./src/memory');
ipcMain.handle('mem:stats', () => memory.stats());
ipcMain.handle('mem:procs', () => memory.listProcesses());
ipcMain.handle('mem:kill', (_e, ids) => memory.killGroups(Array.isArray(ids) ? ids : []));
ipcMain.handle('mem:release', async () => { try { return await memory.release(); } catch (e) { return { ok: false, error: e.message }; } });
ipcMain.handle('mem:icon', async (_e, p) => {
  if (!memory.iconAllowed(p)) return null; // 只给最近一次进程列表里的路径取图标
  try {
    const img = p.endsWith('.app')
      ? await nativeImage.createThumbnailFromPath(p, { width: 64, height: 64 })
      : await app.getFileIcon(p, { size: 'normal' });
    return img.isEmpty() ? null : img.toDataURL();
  } catch { return null; }
});

// ---- 硬件信息（见 src/hardware.js） ----
const hardware = require('./src/hardware');
let lastHardware = null;
ipcMain.handle('hw:scan', async () => {
  lastHardware = await hardware.collect((p) => send('progress', { scope: 'hw', ...p }), screen.getAllDisplays());
  return lastHardware;
});
ipcMain.handle('hw:copy', () => { if (lastHardware) clipboard.writeText(hardware.toText(lastHardware)); return !!lastHardware; });

// ---- 网络打印机（见 src/printers.js） ----
const printers = require('./src/printers');
printers.setFetch((url, opts) => require('electron').net.fetch(url, opts)); // 走系统代理设置
let printerScan = null;
ipcMain.handle('pr:ifaces', () => printers.interfaces());
ipcMain.handle('pr:range', (_e, { ip, mask }) => printers.parseRange(ip, mask));
ipcMain.handle('pr:scan', async (_e, opts) => {
  printerScan = new AbortController();
  try { return await printers.scan(opts || {}, (p) => send('progress', { scope: 'printer', ...p }), printerScan.signal); }
  catch (e) { return { error: e.message }; } finally { printerScan = null; }
});
ipcMain.handle('pr:cancelScan', () => { if (printerScan) printerScan.abort(); });
ipcMain.handle('pr:add', async (_e, { id, driver, name }) => { try { return await printers.addPrinter(id, { driver, name }); } catch (e) { return { error: e.message }; } });
ipcMain.handle('pr:findDrivers', async (_e, id) => { try { return await printers.findDrivers(id); } catch (e) { return { error: e.message }; } });
ipcMain.handle('pr:driverChoices', async (_e, id) => { try { return await printers.driverChoices(id); } catch { return []; } });
ipcMain.handle('pr:driverIds', async () => { try { return (await printers.installedDrivers()).map((d) => (typeof d === 'string' ? d : d.ppd)); } catch { return []; } });
ipcMain.handle('pr:download', (_e, down) => printers.downloadDriver(down, (p) => send('progress', { scope: 'driver', ...p })));
ipcMain.handle('pr:cancelDownload', () => printers.cancelDownload());
ipcMain.handle('pr:install', async (_e, { id, before }) => {
  try { return await printers.waitDriverInstall(id, before, (p) => send('progress', { scope: 'driverWait', ...p })); } catch (e) { return { error: e.message }; }
});
ipcMain.handle('pr:installControl', (_e, action) => printers.installControl(action));
ipcMain.handle('pr:driverAfter', async (_e, { id, before, infNames }) => { try { return await printers.driverAfterInstall(id, before, infNames); } catch (e) { return { error: e.message }; } });
ipcMain.handle('pr:openPage', (_e, url) => { if (/^https:\/\/www\.drvsky\.com\//.test(String(url))) shell.openExternal(url); });
// 共享打印机故障检测和修复（Windows）
const prShare = require('./src/printer-share');
ipcMain.handle('prs:meta', () => ({ errors: prShare.ERRORS, supported: prShare.supported() }));
ipcMain.handle('prs:diagnose', async (_e, opts) => { try { return await prShare.diagnose(opts); } catch (e) { return { error: e.message }; } });
ipcMain.handle('prs:repair', async (_e, ids) => { try { return await prShare.repair(Array.isArray(ids) ? ids : []); } catch (e) { return { error: e.message }; } });
ipcMain.handle('prs:connect', async (_e, target) => { try { return await prShare.connect(target); } catch (e) { return { error: e.message }; } });
ipcMain.handle('prs:reconnect', async (_e, name) => { try { return await prShare.reconnect(name); } catch (e) { return { error: e.message }; } });
ipcMain.handle('prs:openHost', (_e, target) => prShare.openHost(target));
// 系统修复（Windows）
const sysfix = require('./src/sysfix');
ipcMain.handle('fix:meta', () => ({ issues: sysfix.ISSUES, supported: sysfix.supported() }));
ipcMain.handle('fix:diagnose', async (_e, opts) => { try { return await sysfix.diagnose(opts); } catch (e) { return { error: e.message }; } });
ipcMain.handle('fix:repair', async (_e, ids) => {
  try { return await sysfix.repair(Array.isArray(ids) ? ids : [], (p) => send('progress', { scope: 'sysfix', ...p })); } catch (e) { return { error: e.message, done: [], failed: {} }; }
});
// 硬盘健康检查
const diskhealth = require('./src/diskhealth');
ipcMain.handle('disk:check', async () => { try { return await diskhealth.check(); } catch (e) { return { error: e.message }; } });
ipcMain.handle('disk:deep', async () => { try { return await diskhealth.deepCheck(); } catch (e) { return { error: e.message }; } });
ipcMain.handle('disk:copy', (_e, res) => { try { clipboard.writeText(diskhealth.toText(res)); return true; } catch { return false; } });

// 蓝屏诊断（Windows）
const bsod = require('./src/bsod');
ipcMain.handle('bsod:diagnose', async () => { try { return await bsod.diagnose(); } catch (e) { return { error: e.message }; } });
ipcMain.handle('bsod:deep', async () => { try { return await bsod.deepAnalyze(); } catch (e) { return { error: e.message }; } });
ipcMain.handle('bsod:export', async (_e, res) => {
  try {
    const r = await bsod.exportDumps(app.getPath('desktop'), res ? bsod.reportText(res) : '');
    if (r.ok) shell.openPath(r.dir);
    return r;
  } catch (e) { return { error: e.message }; }
});
ipcMain.handle('bsod:getWinDbg', () => shell.openExternal('ms-windows-store://pdp/?productid=9PGJGD53TN86'));

// ---- 应用内更新（见 src/updater.js） ----
const updater = require('./src/updater');
ipcMain.handle('update:check', () => updater.check());
ipcMain.handle('update:download', () => updater.download((p) => send('progress', { scope: 'update', ...p })));
ipcMain.handle('update:cancel', () => updater.cancel());
ipcMain.handle('update:install', () => updater.install((p) => send('progress', { scope: 'update', phase: 'install', ...p })));
ipcMain.handle('update:result', () => updater.takeResult());
ipcMain.handle('update:open', (_e, url) => updater.openUrl(url));
// 窗口隐藏在托盘时，用系统通知提示（例如后台检查到新版本）
ipcMain.handle('tray:notify', (_e, { title, body }) => { if (win && !win.isDestroyed() && !win.isVisible()) tray.notify(String(title).slice(0, 80), String(body).slice(0, 200)); });
ipcMain.handle('update:getSource', () => updater.getSource());
ipcMain.handle('update:setSource', (_e, v) => updater.setSource(v));

app.whenReady().then(() => {
  if (!gotLock) return; // 已经有一个 AiTools 在运行，本进程正在退出
  nativeTheme.themeSource = 'dark'; // 系统对话框、右键菜单、滚动条等原生控件也使用深色
  if (process.platform === 'darwin' && app.dock) app.dock.setIcon(path.join(__dirname, 'build', 'icon.png'));
  createWindow();
  tray.setupTray({ iconPath: path.join(__dirname, 'build', 'icon.png'), showWindow, onCheckUpdate: () => send('tray', 'checkUpdate') });
  tray.setNotifyClick(showWindow);
  // macOS / Linux 关机：直接退出
  require('electron').powerMonitor.on('shutdown', () => { quitting = true; app.quit(); });
});
app.on('window-all-closed', () => app.quit());
app.on('activate', () => { if (gotLock) showWindow(); }); // macOS：点程序坞图标时显示隐藏的窗口
