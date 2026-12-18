// Linux：扫描已安装的图形应用（.desktop 启动器）、查找残留、卸载
//
// 应用来源：
//   系统软件包（deb / rpm / pacman）：通过包管理器卸载，需要管理员授权（pkexec 弹出密码框）
//   Flatpak / Snap：通过 flatpak / snap 卸载
//   AppImage：把 AppImage 文件和它的启动器移到回收站
//   其它只在用户目录里的启动器：只移除启动器
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');
const { limiter, children, exists, sizeOf } = require('./fsutil');

const run = (cmd, args, opts = {}) => new Promise((resolve) => {
  execFile(cmd, args, { maxBuffer: 64 * 1024 * 1024, timeout: opts.timeout || 60000, env: { ...process.env, LC_ALL: 'C', ...(opts.env || {}) } },
    (err, stdout, stderr) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || '') }));
});
const HOME = os.homedir();
const lim = limiter(6);

const which = (() => {
  const cache = new Map();
  return (bin) => {
    if (cache.has(bin)) return cache.get(bin);
    let found = null;
    for (const d of (process.env.PATH || '').split(':').concat(['/usr/bin', '/bin', '/usr/sbin', '/sbin', '/usr/local/bin', '/snap/bin'])) {
      if (!d) continue;
      const p = path.join(d, bin);
      try { fs.accessSync(p, fs.constants.X_OK); found = p; break; } catch {}
    }
    cache.set(bin, found);
    return found;
  };
})();

const USER_APPS = path.join(process.env.XDG_DATA_HOME || path.join(HOME, '.local', 'share'), 'applications');
const DESKTOP_DIRS = [
  { dir: '/usr/share/applications', kind: 'system' },
  { dir: '/usr/local/share/applications', kind: 'local' },
  { dir: '/var/lib/flatpak/exports/share/applications', kind: 'flatpak-system' },
  { dir: path.join(HOME, '.local/share/flatpak/exports/share/applications'), kind: 'flatpak-user' },
  { dir: '/var/lib/snapd/desktop/applications', kind: 'snap' },
  { dir: USER_APPS, kind: 'user' },
];

// 解析 .desktop 文件的 [Desktop Entry] 段
function parseDesktop(text) {
  const out = {};
  let inMain = false;
  for (const raw of String(text).split('\n')) {
    const line = raw.trim();
    if (line.startsWith('[')) { inMain = line === '[Desktop Entry]'; continue; }
    if (!inMain || !line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i > 0) { const k = line.slice(0, i).trim(); if (!(k in out)) out[k] = line.slice(i + 1).trim(); }
  }
  return out;
}

// 优先使用中文名称
function localName(e, key = 'Name') {
  const lang = (process.env.LANGUAGE || process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || '').split(':')[0].split('.')[0];
  const cands = [lang && `${key}[${lang}]`, lang && `${key}[${lang.split('_')[0]}]`, `${key}[zh_CN]`, `${key}[zh]`, key].filter(Boolean);
  for (const c of cands) if (e[c]) return e[c];
  return '';
}

// Exec 行里的程序路径（去掉 env、引号和 %U 之类的占位符）
function execTarget(exec) {
  const parts = (String(exec || '').match(/"[^"]*"|\S+/g) || []).map((s) => s.replace(/^"|"$/g, ''));
  let i = 0;
  if (parts[i] === 'env') { i++; while (parts[i] && /^[A-Za-z_][A-Za-z0-9_]*=/.test(parts[i])) i++; }
  while (parts[i] && /^[A-Za-z_][A-Za-z0-9_]*=/.test(parts[i])) i++;
  return parts[i] || '';
}

// 桌面环境的核心组件：卸载后可能导致系统无法正常使用
const CORE_RE = /^(gnome-(shell|control-center|session|settings-daemon|terminal|system-monitor|disk-utility|software|initial-setup|keyring)|nautilus|kde|plasma|systemsettings|dolphin|konsole|kwin|xfce4|xfwm4|thunar|lxqt|lxde|cinnamon|nemo|mate-|caja|budgie|ubuntu-|yelp|software-properties|update-manager|update-notifier|ibus|fcitx|xdg-|desktop-file|policykit|polkit|network-manager|nm-|pulseaudio|pipewire|wireplumber|bluez|blueman|gdm|lightdm|sddm|apport|snap-store|snapd|firmware|language-selector|deepin-|dde-|ukui-|gsettings|dconf|libreoffice-common|systemd|dbus|xorg|xserver|x11-|gparted|synaptic|plymouth|cups|system-config-|yast|pamac|discover)/i;

// 批量查询文件属于哪个软件包
async function packageOwners(files) {
  const owners = {};
  if (!files.length) return { owners, manager: null };
  if (which('dpkg-query')) {
    for (let i = 0; i < files.length; i += 200) {
      const r = await run(which('dpkg-query'), ['-S', ...files.slice(i, i + 200)]);
      for (const line of r.stdout.split('\n')) {
        const m = line.match(/^(.+?): (\/.+)$/);
        if (m) owners[m[2]] = m[1].split(',')[0].trim().replace(/:[a-z0-9]+$/, '');
      }
    }
    return { owners, manager: 'apt' };
  }
  if (which('rpm')) {
    for (const f of files) {
      const r = await lim(() => run(which('rpm'), ['-qf', '--qf', '%{NAME}\n', f]));
      const n = r.stdout.trim().split('\n')[0];
      if (!r.code && n && !/not owned/.test(n)) owners[f] = n;
    }
    return { owners, manager: which('dnf') ? 'dnf' : which('zypper') ? 'zypper' : 'rpm' };
  }
  if (which('pacman')) {
    for (let i = 0; i < files.length; i += 200) {
      const r = await run(which('pacman'), ['-Qo', ...files.slice(i, i + 200)]);
      for (const line of r.stdout.split('\n')) {
        const m = line.match(/^(\/.+?) is owned by (\S+) /);
        if (m) owners[m[1]] = m[2];
      }
    }
    return { owners, manager: 'pacman' };
  }
  return { owners, manager: null };
}

// 软件包的版本、大小、优先级
async function packageInfo(pkgs, manager) {
  const info = {};
  if (!pkgs.length) return info;
  if (manager === 'apt') {
    const r = await run(which('dpkg-query'), ['-W', '-f', '${Package}\t${Version}\t${Installed-Size}\t${Priority}\t${Essential}\n', ...pkgs]);
    for (const line of r.stdout.split('\n')) {
      const [n, v, kb, pri, ess] = line.split('\t');
      if (n) info[n] = { version: v, size: Number(kb) * 1024 || null, essential: ess === 'yes' || /^(required|important)$/.test(pri) };
    }
  } else if (manager === 'dnf' || manager === 'zypper' || manager === 'rpm') {
    const r = await run(which('rpm'), ['-q', '--qf', '%{NAME}\t%{VERSION}-%{RELEASE}\t%{SIZE}\n', ...pkgs]);
    for (const line of r.stdout.split('\n')) {
      const [n, v, b] = line.split('\t');
      if (n && v) info[n] = { version: v, size: Number(b) || null };
    }
  } else if (manager === 'pacman') {
    const r = await run(which('pacman'), ['-Qi', ...pkgs]);
    for (const block of r.stdout.split(/\n\n+/)) {
      const g = (k) => ((block.match(new RegExp('^' + k + '\\s*:\\s*(.*)$', 'm')) || [])[1] || '').trim();
      const n = g('Name');
      if (!n) continue;
      const sz = g('Installed Size').match(/([\d.]+)\s*(B|KiB|MiB|GiB)/);
      const mult = sz ? { B: 1, KiB: 1024, MiB: 1024 ** 2, GiB: 1024 ** 3 }[sz[2]] : 0;
      info[n] = { version: g('Version'), size: sz ? Math.round(parseFloat(sz[1]) * mult) : null };
    }
  }
  return info;
}

// 查找图标文件
const ICON_DIRS = ['/usr/share/icons/hicolor', '/usr/local/share/icons/hicolor', path.join(HOME, '.local/share/icons/hicolor'),
  '/var/lib/flatpak/exports/share/icons/hicolor', path.join(HOME, '.local/share/flatpak/exports/share/icons/hicolor')];
const ICON_SIZES = ['256x256', '128x128', '96x96', '64x64', '48x48', 'scalable', '512x512', '32x32'];
function findIcon(name, extraDirs = []) {
  if (!name) return '';
  if (name.startsWith('/')) return fs.existsSync(name) ? name : '';
  for (const base of [...extraDirs, ...ICON_DIRS]) {
    for (const s of ICON_SIZES) {
      for (const ext of ['.png', '.svg']) {
        const p = path.join(base, s, 'apps', name + ext);
        if (fs.existsSync(p)) return p;
      }
    }
  }
  for (const ext of ['.png', '.svg', '.xpm']) {
    const p = path.join('/usr/share/pixmaps', name + ext);
    if (fs.existsSync(p)) return p;
  }
  return '';
}

async function readEntries() {
  const entries = [];
  const seenIds = new Set();
  // 用户目录里的同名启动器会覆盖系统的，先读用户目录
  for (const { dir, kind } of [...DESKTOP_DIRS].reverse()) {
    for (const file of await children(dir)) {
      if (!file.endsWith('.desktop')) continue;
      const id = path.basename(file);
      if (seenIds.has(id)) continue;
      let text;
      try { text = await fsp.readFile(file, 'utf8'); } catch { continue; }
      const e = parseDesktop(text);
      seenIds.add(id);
      if (e.Type && e.Type !== 'Application') continue;
      if (/^true$/i.test(e.NoDisplay || '') || /^true$/i.test(e.Hidden || '')) continue;
      if (!e.Name) continue;
      entries.push({ file, id, kind, e });
    }
  }
  return entries;
}

let pkgSizes = {};
let managerName = null;

async function scanApps(onProgress = () => {}) {
  onProgress({ pct: 0, next: 15, text: '正在查找应用…' });
  const entries = await readEntries();
  onProgress({ pct: 15, next: 60, text: `找到 ${entries.length} 个应用，正在查询软件包…` });
  const sysFiles = entries.filter((x) => x.kind === 'system' || x.kind === 'local').map((x) => x.file);
  const { owners, manager } = await packageOwners(sysFiles);
  managerName = manager;
  const pkgs = [...new Set(Object.values(owners))];
  onProgress({ pct: 60, next: 85, text: '正在读取软件包信息…' });
  const info = await packageInfo(pkgs, manager);
  onProgress({ pct: 85, next: 99, text: '正在整理应用列表…' });
  pkgSizes = {};
  const apps = [];
  for (const x of entries) {
    const e = x.e;
    const name = localName(e) || e.Name;
    const target = execTarget(e.Exec || e.TryExec);
    let source = '手动安装', pkg = null, version = '', system = false, uninstallable = true, blockReason = '', location = x.file;
    let flatpak = null, snap = null, appimage = null, scope = null;
    if (x.kind.startsWith('flatpak') || e['X-Flatpak']) {
      flatpak = e['X-Flatpak'] || x.id.replace(/\.desktop$/, '');
      scope = x.kind === 'flatpak-user' ? 'user' : 'system';
      source = 'Flatpak';
      location = x.kind === 'flatpak-user' ? path.join(HOME, '.local/share/flatpak/app', flatpak) : path.join('/var/lib/flatpak/app', flatpak);
    } else if (x.kind === 'snap' || e['X-SnapInstanceName']) {
      snap = e['X-SnapInstanceName'] || x.id.split('_')[0];
      source = 'Snap';
      location = path.join('/snap', snap);
    } else if (/\.appimage$/i.test(target) || e['X-AppImage-Version']) {
      appimage = /\.appimage$/i.test(target) ? target : null;
      source = 'AppImage';
      version = e['X-AppImage-Version'] || '';
      if (appimage) location = appimage;
    } else if (owners[x.file]) {
      pkg = owners[x.file];
      const pi = info[pkg] || {};
      version = pi.version || '';
      source = { apt: 'deb 软件包', dnf: 'rpm 软件包', zypper: 'rpm 软件包', rpm: 'rpm 软件包', pacman: 'pacman 软件包' }[manager] || '软件包';
      system = !!pi.essential || CORE_RE.test(pkg);
      if (pi.size) pkgSizes[x.file] = pi.size;
      if (!manager || (manager === 'rpm' && !which('rpm'))) { uninstallable = false; blockReason = '没有找到可用的包管理器'; }
      if (system) { uninstallable = false; blockReason = '桌面环境或系统的核心组件，卸载可能导致系统无法正常使用'; }
    } else if (x.kind === 'system' || x.kind === 'local') {
      // 不属于任何软件包（手动复制到系统目录的）：只能移除启动器，需要管理员权限
      source = '手动安装';
    }
    const extraIcons = flatpak ? [path.join(location, 'current/active/export/share/icons/hicolor')] : snap ? [path.join('/snap', snap, 'current/meta/gui')] : [];
    let icon = findIcon(e.Icon, extraIcons);
    if (!icon && snap && e.Icon) icon = findIcon(e.Icon.replace(/^\$\{?SNAP\}?/, path.join('/snap', snap, 'current')));
    apps.push({
      id: x.file,
      name,
      version,
      publisher: pkg || flatpak || snap || '',
      bundleId: flatpak || snap || pkg || x.id.replace(/\.desktop$/, ''),
      location,
      desktopFile: x.file,
      desktopKind: x.kind,
      catHint: e.Categories || '', // 例如 Development;IDE;
      exec: target,
      icon,
      system,
      source,
      pkg, manager: pkg ? manager : null, flatpak, flatpakScope: scope, snap, appimage,
      size: null,
      uninstallable,
      blockReason,
    });
  }
  // 同一个软件包有多个启动器（如 LibreOffice 的各个组件）时只保留一条
  const seen = new Map();
  const out = [];
  for (const a of apps) {
    const key = a.pkg ? 'pkg:' + a.pkg : a.flatpak ? 'fp:' + a.flatpak : a.snap ? 'snap:' + a.snap : 'file:' + a.id;
    const prev = seen.get(key);
    if (prev) { prev.alsoNames = [...(prev.alsoNames || []), a.name]; continue; }
    seen.set(key, a);
    out.push(a);
  }
  onProgress({ pct: 100, text: '完成' });
  return out.sort((a, b) => a.name.localeCompare(b.name, 'zh'));
}

async function appSizes(ids, apps = []) {
  const out = {};
  await Promise.all(ids.map((id) => lim(async () => {
    if (pkgSizes[id] != null) { out[id] = pkgSizes[id]; return; }
    const a = apps.find((x) => x.id === id);
    const p = a ? (a.appimage || (a.flatpak || a.snap ? a.location : null)) : null;
    if (!p) { out[id] = 0; return; }
    const r = await run('du', ['-sk', p], { timeout: 120000 });
    const kb = parseInt(r.stdout, 10);
    out[id] = isNaN(kb) ? 0 : kb * 1024;
  })));
  return out;
}

// 查找残留：~/.config、~/.local/share、~/.cache、~/.var/app（Flatpak）、~/snap（Snap）
async function findLeftovers(app) {
  const names = new Set();
  const add = (s) => { if (s && s.length >= 3) { names.add(s); names.add(s.toLowerCase()); } };
  add(app.pkg); add(app.snap); add(app.flatpak); add(app.name); add(app.name.replace(/\s+/g, ''));
  add(path.basename(app.desktopFile || '', '.desktop'));
  if (app.flatpak) add(app.flatpak.split('.').pop());
  if (app.exec) add(path.basename(app.exec).replace(/\.appimage$/i, ''));
  // 太常见的名字容易误伤
  for (const bad of ['common', 'data', 'share', 'config', 'cache', 'desktop', 'linux', 'user', 'applications', 'app', 'apps']) names.delete(bad);
  const xdgConfig = process.env.XDG_CONFIG_HOME || path.join(HOME, '.config');
  const xdgData = process.env.XDG_DATA_HOME || path.join(HOME, '.local', 'share');
  const xdgCache = process.env.XDG_CACHE_HOME || path.join(HOME, '.cache');
  const dirs = [xdgConfig, xdgData, xdgCache, path.join(HOME, '.local', 'state')];
  const found = [];
  for (const d of dirs) {
    for (const p of await children(d)) {
      const n = path.basename(p);
      if (names.has(n) || names.has(n.toLowerCase())) found.push(p);
    }
  }
  if (app.flatpak) { const p = path.join(HOME, '.var', 'app', app.flatpak); if (await exists(p)) found.push(p); }
  if (app.snap) { const p = path.join(HOME, 'snap', app.snap); if (await exists(p)) found.push(p); }
  // 开机自启动项和桌面上的快捷方式：文件名匹配，或者 Exec 指向这个应用
  const appBin = app.exec ? path.basename(app.exec) : '';
  for (const d of [path.join(xdgConfig, 'autostart'), path.join(HOME, 'Desktop'), path.join(HOME, '桌面')]) {
    for (const p of await children(d)) {
      if (!p.endsWith('.desktop')) continue;
      const n = path.basename(p, '.desktop');
      if (names.has(n) || names.has(n.toLowerCase())) { found.push(p); continue; }
      try {
        const t = execTarget(parseDesktop(await fsp.readFile(p, 'utf8')).Exec || '');
        if (appBin && appBin.length >= 3 && path.basename(t) === appBin) found.push(p);
      } catch {}
    }
  }
  // 用户自己的启动器（应用本身之外的副本）
  if (app.desktopKind !== 'user') {
    const p = path.join(USER_APPS, path.basename(app.desktopFile || ''));
    if (app.desktopFile && await exists(p)) found.push(p);
  }
  const res = await Promise.all([...new Set(found)].map(async (p) => ({ path: p, size: await sizeOf(p) })));
  return res.sort((a, b) => b.size - a.size);
}

async function isRunning(app) {
  const target = app.appimage || (app.exec && app.exec.startsWith('/') ? app.exec : null);
  if (!target) return false;
  const r = await run('pgrep', ['-f', '-u', String(process.getuid()), target]);
  return r.code === 0 && r.stdout.trim().length > 0;
}

// 以管理员身份运行（pkexec 会弹出系统的密码框）；126 = 用户取消，127 = 未获授权
async function asRoot(cmd, args, timeout = 600000) {
  const pk = which('pkexec');
  if (!pk) return { code: 1, stderr: '没有找到 pkexec，无法获取管理员权限' };
  const r = await run(pk, [cmd, ...args], { timeout });
  if (r.code === 126) return { ...r, canceled: true };
  if (r.code === 127 && !r.stderr.trim()) return { ...r, stderr: '没有获得管理员授权' };
  return r;
}

function removeCommand(app) {
  const p = app.pkg;
  switch (app.manager) {
    case 'apt': return [which('apt-get') || 'apt-get', ['-y', 'remove', p], { env: 'DEBIAN_FRONTEND=noninteractive' }];
    case 'dnf': return [which('dnf'), ['-y', 'remove', p]];
    case 'zypper': return [which('zypper'), ['--non-interactive', 'remove', p]];
    case 'rpm': return [which('rpm'), ['-e', p]];
    case 'pacman': return [which('pacman'), ['-R', '--noconfirm', p]];
    default: return null;
  }
}

// 卸载：退出检查 → 包管理器 / flatpak / snap 卸载，或移到回收站 → 清理选中的残留
async function uninstall(app, { leftovers = [], trash }) {
  if (!app.uninstallable) throw new Error(app.blockReason || '该应用不可卸载');
  if (await isRunning(app)) throw new Error('应用仍在运行，请先退出后再卸载');
  const log = [];
  let removed = false;
  if (app.pkg) {
    const c = removeCommand(app);
    if (!c || !c[0]) throw new Error('没有找到可用的包管理器');
    const [cmd, args, extra] = c;
    const r = extra && extra.env ? await asRoot('/usr/bin/env', [extra.env, cmd, ...args]) : await asRoot(cmd, args);
    if (r.canceled) { log.push('已在授权窗口中取消'); return { ok: false, canceled: true, log, failed: [] }; }
    log.push(`${path.basename(cmd)} ${args.join(' ')}` + (r.code ? ' 失败：' + (r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ') : ' 成功'));
    removed = r.code === 0;
  } else if (app.flatpak) {
    const fp = which('flatpak');
    if (!fp) throw new Error('没有找到 flatpak 命令');
    const r = await run(fp, ['uninstall', '-y', '--noninteractive', app.flatpakScope === 'user' ? '--user' : '--system', app.flatpak], { timeout: 600000 });
    log.push('flatpak uninstall ' + app.flatpak + (r.code ? ' 失败：' + r.stderr.trim() : ' 成功'));
    if (r.code && /not allowed|cancel|dismissed/i.test(r.stderr)) return { ok: false, canceled: true, log, failed: [] };
    removed = r.code === 0;
  } else if (app.snap) {
    const r = await asRoot(which('snap') || '/usr/bin/snap', ['remove', app.snap]);
    if (r.canceled) { log.push('已在授权窗口中取消'); return { ok: false, canceled: true, log, failed: [] }; }
    log.push('snap remove ' + app.snap + (r.code ? ' 失败：' + (r.stderr || r.stdout).trim() : ' 成功'));
    removed = r.code === 0;
  } else {
    // AppImage 和手动安装的启动器：移到回收站
    const targets = [app.appimage, app.desktopFile].filter(Boolean);
    for (const t of targets) {
      try { await trash(t); log.push('已移到回收站：' + t); removed = true; }
      catch (e) {
        if (!t.startsWith(HOME + '/')) {
          const r = await asRoot('/bin/rm', ['-f', '--', t]);
          if (r.canceled) { log.push('已在授权窗口中取消'); return { ok: false, canceled: true, log, failed: [] }; }
          if (r.code) throw new Error('删除失败：' + (r.stderr.trim() || e.message));
          log.push('已删除：' + t); removed = true;
        } else throw new Error('删除失败：' + e.message);
      }
    }
  }
  const failed = [];
  for (const p of leftovers) {
    try { await trash(p); log.push('残留已清理：' + p); } catch (e) { failed.push({ path: p, error: e.message }); }
  }
  return { ok: removed, log, failed };
}

module.exports = { scanApps, appSizes, findLeftovers, uninstall, _test: { parseDesktop, execTarget, localName, CORE_RE } };
