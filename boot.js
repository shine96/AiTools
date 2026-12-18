// 启动入口（属于安装包的「外壳」，快速更新不会替换这个文件）
//
// 有已下载、已校验的快速更新时，从 <userData>/hot/<版本号>/ 加载应用代码，否则加载安装包自带的代码。
// 只有同时满足以下条件才加载快速更新：
//   - 打包后的应用（开发模式不加载）
//   - 快速更新的外壳指纹与本安装包一致（Electron 版本、打包配置、本文件都没变）
//   - 快速更新的版本比安装包自带的版本新（装了更新的安装包后自动改回自带代码）
//   - 没有连续两次启动失败（新代码启动后打开窗口才算成功；失败两次自动改回自带代码，并记下这个版本不再使用）
const { app } = require('electron');
const fs = require('fs');
const path = require('path');

// 快速更新包的签名公钥（私钥只保存在 GitHub 仓库的 Secrets 中，用于发版时签名）
const PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAgsYf5gx/ZbBtIkY50kAmE+laqCi04ZKKsVKugw0Qs3A=
-----END PUBLIC KEY-----`;
const MAX_TRIES = 2;

let shell = {};
try { shell = JSON.parse(fs.readFileSync(path.join(__dirname, 'shell.json'), 'utf8')); } catch { /* 开发模式没有 shell.json */ }
const builtinVersion = app.getVersion();
const hotRoot = path.join(app.getPath('userData'), 'hot');
const stateFile = path.join(hotRoot, 'state.json');

const parseVer = (v) => String(v || '').replace(/^v/i, '').split('-')[0].split('.').map((n) => parseInt(n, 10) || 0);
function compareVer(a, b) {
  const x = parseVer(a), y = parseVer(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d > 0 ? 1 : -1; }
  return 0;
}
const readState = () => { try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { return null; } };
const writeState = (s) => { try { fs.mkdirSync(hotRoot, { recursive: true }); fs.writeFileSync(stateFile, JSON.stringify(s)); } catch { /* 写不了就不记录 */ } };

function pick() {
  if (!app.isPackaged || !shell.key) return null;
  const s = readState();
  if (!s || !s.version || !/^\d+(\.\d+){1,3}$/.test(s.version)) return null;
  if (s.shellKey !== shell.key || compareVer(s.version, builtinVersion) <= 0) return null;
  const dir = path.join(hotRoot, s.version);
  if (!fs.existsSync(path.join(dir, 'main.js'))) return null;
  if (!s.ok) {
    // 还没有成功启动过：记一次尝试；连续失败次数到了就放弃这个版本
    if ((s.tries || 0) >= MAX_TRIES) { writeState({ failed: s.version, failedAt: Date.now() }); return null; }
    writeState({ ...s, tries: (s.tries || 0) + 1 });
  }
  return { version: s.version, dir };
}

const hot = pick();

// 给应用代码用的信息（updater 用来判断能否快速更新，main.js 在窗口打开后调用 confirm）
global.aitoolsBoot = {
  shellKey: shell.key || '',
  publicKey: PUBLIC_KEY,
  builtinVersion,
  hotVersion: hot ? hot.version : null,
  hotRoot,
  stateFile,
  readState,
  // 窗口成功打开时调用：快速更新的代码记为可用；然后删除用不到的快速更新目录
  confirm() {
    const s = readState();
    if (hot && s && s.version === hot.version && !s.ok) writeState({ ...s, ok: true, tries: 0 });
    // 保留正在使用的版本，以及已下载、等待重新启动后生效的版本
    const keep = new Set(['state.json', hot && hot.version, s && s.version].filter(Boolean));
    try { for (const n of fs.readdirSync(hotRoot)) if (!keep.has(n)) fs.rmSync(path.join(hotRoot, n), { recursive: true, force: true }); } catch { /* 没有目录或清理失败都不影响使用 */ }
  },
};

if (hot) {
  // 让界面、更新检查等显示快速更新后的版本号
  app.getVersion = () => hot.version;
  try {
    require(path.join(hot.dir, 'main.js'));
  } catch (e) {
    // 新代码一启动就出错：放弃这个版本，重新启动后改用自带代码
    writeState({ failed: hot.version, failedAt: Date.now(), error: String((e && e.stack) || e).slice(0, 2000) });
    const exe = process.env.PORTABLE_EXECUTABLE_FILE || process.env.APPIMAGE;
    app.relaunch(exe ? { execPath: exe } : undefined);
    app.exit(0);
  }
} else {
  require('./main.js');
}
