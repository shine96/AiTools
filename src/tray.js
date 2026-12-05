// 托盘图标（Windows 任务栏通知区域 / macOS 菜单栏 / Linux 系统托盘）与后台运行
//
// - 关闭窗口时默认隐藏到托盘，应用继续在后台运行；托盘菜单里可以关掉这个行为
// - 第一次隐藏到托盘时发一条通知，告诉用户应用还在运行、在哪里找到它
// - 设置保存在 userData/app-settings.json
const { app, Tray, Menu, nativeImage, Notification } = require('electron');
const fs = require('fs');
const path = require('path');

const settingsFile = () => path.join(app.getPath('userData'), 'app-settings.json');
function loadSettings() {
  let s = {};
  try { s = JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch { /* 还没有设置过 */ }
  return { closeToTray: s.closeToTray !== false, trayHintShown: s.trayHintShown === true };
}
function saveSettings(patch) {
  const s = { ...loadSettings(), ...patch };
  try { fs.mkdirSync(path.dirname(settingsFile()), { recursive: true }); fs.writeFileSync(settingsFile(), JSON.stringify(s)); } catch { /* 保存失败时只影响下次启动 */ }
  return s;
}

// 托盘图标：从应用图标缩放，同时提供 1x 和 2x，高分屏上不模糊
function trayIcon(iconPath) {
  const src = nativeImage.createFromPath(iconPath);
  const size = process.platform === 'darwin' ? 18 : 16; // macOS 菜单栏图标是 18pt
  const img = nativeImage.createEmpty();
  for (const scale of [1, 2]) {
    const r = src.resize({ width: size * scale, height: size * scale, quality: 'best' });
    img.addRepresentation({ scaleFactor: scale, width: size * scale, height: size * scale, buffer: r.toPNG() });
  }
  return img;
}

const WHERE = {
  win32: '任务栏右下角的通知区域（可能在 ^ 里）',
  darwin: '屏幕顶部的菜单栏',
  linux: '系统托盘',
};

let tray = null;
let settings = null;

// opts: { iconPath, showWindow(), onCheckUpdate() }
function setupTray({ iconPath, showWindow, onCheckUpdate }) {
  settings = loadSettings();
  try {
    tray = new Tray(trayIcon(iconPath));
  } catch {
    tray = null; // 系统不支持托盘时，关闭窗口就直接退出（否则窗口无法找回）
    return null;
  }
  tray.setToolTip('AiTools');
  const buildMenu = () => Menu.buildFromTemplate([
    { label: '显示 AiTools', click: showWindow },
    { label: '检查更新', click: () => { showWindow(); onCheckUpdate(); } },
    { type: 'separator' },
    {
      label: '关闭窗口时最小化到托盘', type: 'checkbox', checked: settings.closeToTray,
      click: (item) => { settings = saveSettings({ closeToTray: item.checked }); },
    },
    { type: 'separator' },
    { label: '退出 AiTools', click: () => app.quit() },
  ]);
  tray.setContextMenu(buildMenu());
  // Windows / Linux：单击托盘图标打开窗口（右键是菜单）；macOS 单击就显示菜单
  if (process.platform !== 'darwin') tray.on('click', showWindow);
  tray.on('double-click', showWindow);
  return tray;
}

// 关闭窗口时是否改为隐藏到托盘
const shouldHideOnClose = () => !!tray && !!settings && settings.closeToTray;

// 第一次隐藏到托盘时提示一次
function hintOnce() {
  if (!settings || settings.trayHintShown) return;
  settings = saveSettings({ trayHintShown: true });
  notify('AiTools 仍在后台运行', `可以在${WHERE[process.platform] || '系统托盘'}找到 AiTools，右键图标可以退出。`);
}

let onNotifyClick = null;
function notify(title, body) {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body, silent: true });
  if (onNotifyClick) n.on('click', onNotifyClick);
  n.show();
}

module.exports = {
  setupTray, shouldHideOnClose, hintOnce, notify,
  setNotifyClick: (fn) => { onNotifyClick = fn; },
  _test: { loadSettings, saveSettings },
};
