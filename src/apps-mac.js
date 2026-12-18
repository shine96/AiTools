// macOS：扫描已安装应用（含系统应用）、查找残留、卸载
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');
const { limiter, children, exists } = require('./fsutil');

const run = (cmd, args, opts = {}) => new Promise((resolve) => {
  execFile(cmd, args, { maxBuffer: 64 * 1024 * 1024, timeout: opts.timeout || 60000, ...opts }, (err, stdout, stderr) => {
    resolve({ code: err ? (err.code ?? 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || ''), err });
  });
});
const lim = limiter(8);
const HOME = os.homedir();

const APP_DIRS = [
  { dir: '/Applications', depth: 2 },
  { dir: path.join(HOME, 'Applications'), depth: 2 },
  { dir: '/System/Applications', depth: 2 },
  { dir: '/System/Library/CoreServices', depth: 1 },
  { dir: '/System/Library/CoreServices/Applications', depth: 1 },
];

async function findApps(dir, depth, out) {
  for (const p of await children(dir)) {
    let st;
    try { st = await fsp.lstat(p); } catch { continue; }
    if (st.isSymbolicLink()) continue; // 跳过指向其它应用的快捷方式
    if (p.endsWith('.app')) out.push(p);
    else if (depth > 1 && st.isDirectory()) await findApps(p, depth - 1, out);
  }
}

async function readPlist(appPath) {
  const plist = path.join(appPath, 'Contents', 'Info.plist');
  const r = await lim(() => run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plist]));
  if (r.code) return {};
  try { return JSON.parse(r.stdout); } catch { return {}; }
}

// 读取 SIP 保护标记（restricted 表示系统保护，无法删除）
async function readFlags(paths) {
  const flags = {};
  for (let i = 0; i < paths.length; i += 200) {
    const chunk = paths.slice(i, i + 200);
    const r = await run('/usr/bin/stat', ['-f', '%Sf\t%N', ...chunk]);
    for (const line of r.stdout.split('\n')) {
      const [f, n] = line.split('\t');
      if (n) flags[n] = f;
    }
  }
  return flags;
}

function brewBin() {
  for (const b of ['/opt/homebrew/bin/brew', '/usr/local/bin/brew']) if (fs.existsSync(b)) return b;
  return null;
}

// Homebrew cask 安装的应用 → { 'Foo.app': 'foo' }
async function brewCasks() {
  const brew = brewBin();
  if (!brew) return {};
  const r = await run(brew, ['info', '--cask', '--json=v2', '--installed'], { timeout: 60000, env: { ...process.env, HOMEBREW_NO_AUTO_UPDATE: '1' } });
  const map = {};
  try {
    for (const c of JSON.parse(r.stdout).casks || []) {
      for (const a of c.artifacts || []) {
        for (const x of a.app || []) {
          const name = typeof x === 'string' ? x : (x && x.target) || null;
          if (name) map[path.basename(name)] = c.token;
        }
      }
    }
  } catch {}
  return map;
}

// onProgress({ pct, next, text })：pct 当前进度，next 下一阶段完成时的进度（界面在等待时缓慢推进）
async function scanApps(onProgress = () => {}) {
  const paths = [];
  onProgress({ pct: 0, next: 10, text: '正在查找应用…' });
  for (const { dir, depth } of APP_DIRS) await findApps(dir, depth, paths);
  const uniq = [...new Set(paths)];
  onProgress({ pct: 10, next: 25, text: `找到 ${uniq.length} 个应用，正在读取来源信息…` });
  const [flags, casks] = await Promise.all([readFlags(uniq), brewCasks()]);
  let done = 0;
  onProgress({ pct: 25, text: '正在读取应用信息…' });
  const apps = await Promise.all(uniq.map(async (p) => {
    const info = await readPlist(p);
    done++;
    if (done % 4 === 0 || done === uniq.length) onProgress({ pct: 25 + (75 * done) / uniq.length, text: `正在读取应用信息 ${done}/${uniq.length}`, current: path.basename(p) });
    const isSystemPath = p.startsWith('/System/');
    const restricted = (flags[p] || '').includes('restricted');
    const mas = await exists(path.join(p, 'Contents', '_MASReceipt'));
    const base = path.basename(p);
    const system = isSystemPath || restricted;
    let source = '手动安装';
    if (system) source = '系统';
    else if (mas) source = 'App Store';
    else if (casks[base]) source = 'Homebrew';
    return {
      id: p,
      name: info.CFBundleDisplayName || info.CFBundleName || base.replace(/\.app$/, ''),
      version: info.CFBundleShortVersionString || info.CFBundleVersion || '',
      publisher: info.CFBundleIdentifier || '',
      bundleId: info.CFBundleIdentifier || '',
      catHint: info.LSApplicationCategoryType || '', // 例如 public.app-category.developer-tools
      location: p,
      system,
      source,
      cask: casks[base] || null,
      size: null, // 稍后异步计算
      uninstallable: !system,
      blockReason: system ? 'macOS 系统应用受系统完整性保护（SIP），无法卸载' : '',
    };
  }));
  return apps.sort((a, b) => a.name.localeCompare(b.name, 'zh'));
}

async function appSizes(ids) {
  const out = {};
  await Promise.all(ids.map((p) => lim(async () => {
    const r = await run('/usr/bin/du', ['-sk', p], { timeout: 120000 });
    const kb = parseInt(r.stdout, 10);
    out[p] = isNaN(kb) ? 0 : kb * 1024;
  })));
  return out;
}

// 查找应用残留文件
async function findLeftovers(app) {
  const L = path.join(HOME, 'Library');
  const B = app.bundleId;
  const N = path.basename(app.location, '.app');
  const names = new Set([B, N, app.name].filter((x) => x && x.length >= 3));
  const matches = (n) => {
    const clean = n.replace(/\.(plist|savedState|binarycookies)$/, '');
    if (names.has(clean)) return true;
    if (B && (clean.startsWith(B + '.') || clean.endsWith('.' + B))) return true;
    return false;
  };
  const dirs = ['Application Support', 'Caches', 'Preferences', 'Preferences/ByHost', 'Logs', 'Saved Application State',
    'Containers', 'Group Containers', 'HTTPStorages', 'WebKit', 'Cookies', 'LaunchAgents', 'Application Scripts'];
  const found = [];
  for (const d of dirs) {
    for (const p of await children(path.join(L, d))) {
      if (matches(path.basename(p))) found.push(p);
    }
  }
  // Group Containers 通常形如 TEAMID.com.foo，额外按包含关系匹配
  if (B) {
    for (const p of await children(path.join(L, 'Group Containers'))) {
      const n = path.basename(p);
      if (!found.includes(p) && n.includes(B)) found.push(p);
    }
  }
  const { sizeOf } = require('./fsutil');
  const res = await Promise.all([...new Set(found)].map(async (p) => ({ path: p, size: await sizeOf(p) })));
  return res.sort((a, b) => b.size - a.size);
}

async function isRunning(app) {
  const r = await run('/usr/bin/pgrep', ['-f', path.join(app.location, 'Contents', 'MacOS') + '/']);
  return r.code === 0 && r.stdout.trim().length > 0;
}

async function quitApp(app) {
  if (!(await isRunning(app))) return;
  if (app.bundleId) await run('/usr/bin/osascript', ['-e', `tell application id "${app.bundleId.replace(/"/g, '')}" to quit`], { timeout: 15000 });
  for (let i = 0; i < 10 && (await isRunning(app)); i++) await new Promise((r) => setTimeout(r, 500));
  if (await isRunning(app)) throw new Error('应用仍在运行，请先手动退出后再卸载');
}

// 卸载：退出应用 → (Homebrew 卸载 | 移到废纸篓 | Finder 授权删除) → 清理选中的残留
async function uninstall(app, { leftovers = [], trash }) {
  if (!app.uninstallable) throw new Error(app.blockReason || '该应用不可卸载');
  await quitApp(app);
  const log = [];
  let removed = false;
  if (app.cask && brewBin()) {
    const r = await run(brewBin(), ['uninstall', '--cask', app.cask], { timeout: 300000, env: { ...process.env, HOMEBREW_NO_AUTO_UPDATE: '1' } });
    log.push('brew uninstall --cask ' + app.cask + (r.code ? ' 失败：' + r.stderr.trim() : ' 成功'));
    removed = r.code === 0 && !(await exists(app.location));
  }
  if (!removed) {
    try { await trash(app.location); removed = true; log.push('已移到废纸篓：' + app.location); }
    catch (e) {
      // 权限不足（如 root 拥有的应用）→ 通过 Finder 删除，系统会弹出密码框
      const posix = app.location.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      const r = await run('/usr/bin/osascript', ['-e', `tell application "Finder" to delete (POSIX file "${posix}" as alias)`], { timeout: 120000 });
      if (r.code && /-128|User canceled|用户已取消/i.test(r.stderr)) {
        log.push('已在密码确认窗口中取消');
        return { ok: false, canceled: true, log, failed: [] };
      }
      if (r.code) throw new Error('删除失败：' + (r.stderr.trim() || e.message));
      removed = true; log.push('已通过 Finder 移到废纸篓：' + app.location);
    }
  }
  const failed = [];
  for (const p of leftovers) {
    try { await trash(p); log.push('残留已清理：' + p); } catch (e) { failed.push({ path: p, error: e.message }); }
  }
  return { ok: removed, log, failed };
}

module.exports = { scanApps, appSizes, findLeftovers, uninstall };
