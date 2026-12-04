// AI 垃圾扫描与清理
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { sizeOf, mtimeOf, exists } = require('./fsutil');
const { makeCtx, buildRules, PROJECT_PATTERNS, SKIP_DIRS } = require('./junk-rules');

const DAY = 86400000;

// 扫描全局 AI 垃圾；keepDays：受 ageFilter 影响的规则只保留超过 N 天未修改的项
async function scanJunk({ keepDays = 7 } = {}, onProgress) {
  const ctx = makeCtx();
  const rules = buildRules(ctx);
  const cutoff = Date.now() - keepDays * DAY;
  const results = [];
  let done = 0;
  const pending = new Set(rules.map((r) => `${r.tool} · ${r.name}`));
  await Promise.all(rules.map(async (rule) => {
    let paths = [];
    try { paths = await rule.targets(ctx); } catch { paths = []; }
    const items = [];
    for (const p of paths) {
      if (!(await exists(p))) continue;
      const mtime = await mtimeOf(p);
      if (rule.ageFilter && keepDays > 0 && mtime > cutoff) continue;
      items.push({ path: p, mtime });
    }
    await Promise.all(items.map(async (it) => { it.size = await sizeOf(it.path); }));
    const nonEmpty = items.filter((i) => i.size > 0 || rule.risk === 'safe');
    if (nonEmpty.length) {
      nonEmpty.sort((a, b) => b.size - a.size);
      results.push({
        id: rule.id, tool: rule.tool, name: rule.name, desc: rule.desc, risk: rule.risk,
        ageFilter: !!rule.ageFilter, items: nonEmpty, size: nonEmpty.reduce((a, b) => a + b.size, 0),
      });
    }
    done++;
    pending.delete(`${rule.tool} · ${rule.name}`);
    // 最后几项通常是体积很大的目录，显示还在计算哪些，避免看起来像卡住了
    const left = [...pending];
    onProgress && onProgress({ done, total: rules.length,
      current: left.length && left.length <= 6 ? `正在计算：${left.slice(0, 3).join('、')}${left.length > 3 ? ` 等 ${left.length} 项` : ''}` : `${rule.tool} · ${rule.name}` });
  }));
  // 按工具分组排序：先按工具总大小，再按规则大小
  const toolSize = {};
  for (const r of results) toolSize[r.tool] = (toolSize[r.tool] || 0) + r.size;
  results.sort((a, b) => (toolSize[b.tool] - toolSize[a.tool]) || a.tool.localeCompare(b.tool) || (b.size - a.size));
  return results;
}

// 在用户选择的项目目录中递归查找 AI/开发垃圾
async function scanProjects(root, { maxDepth = 8 } = {}, onProgress) {
  const found = new Map(); // patternId -> items
  let visited = 0;
  async function walk(dir, depth) {
    if (depth > maxDepth) return;
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    visited++;
    if (visited % 200 === 0) report(dir);
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      const p = path.join(dir, e.name);
      const isDir = e.isDirectory();
      const pat = PROJECT_PATTERNS.find((x) => (!!x.dir === isDir) && x.test(e.name, p));
      if (pat) {
        if (!found.has(pat.id)) found.set(pat.id, []);
        found.get(pat.id).push({ path: p, mtime: 0 });
        continue; // 匹配到的目录不再深入
      }
      if (isDir && !SKIP_DIRS.has(e.name)) {
        await walk(p, depth + 1);
        if (depth === 0) { topDone++; report(p); }
      }
    }
  }
  // 进度按根目录下要深入扫描的一级子目录计算（每个扫描完算一份），最后 10% 用于计算大小
  let top = [];
  try { top = await fsp.readdir(root, { withFileTypes: true }); } catch {}
  const topCount = top.filter((e) => e.isDirectory() && !e.isSymbolicLink() && !SKIP_DIRS.has(e.name)
    && !PROJECT_PATTERNS.some((x) => x.dir && x.test(e.name, path.join(root, e.name)))).length;
  let topDone = 0;
  const report = (current) => onProgress && onProgress({ pct: topCount ? (90 * topDone) / topCount : 0,
    next: topCount ? (90 * Math.min(topCount, topDone + 1)) / topCount : 90, text: `已扫描 ${visited} 个目录`, current });
  await walk(root, 0);
  const all = [...found.values()].flat();
  let sized = 0;
  onProgress && onProgress({ pct: 90, text: `正在计算 ${all.length} 项的大小…` });
  const results = [];
  for (const pat of PROJECT_PATTERNS) {
    const items = found.get(pat.id);
    if (!items) continue;
    await Promise.all(items.map(async (it) => {
      it.size = await sizeOf(it.path); it.mtime = await mtimeOf(it.path);
      sized++;
      onProgress && onProgress({ pct: 90 + (10 * sized) / Math.max(1, all.length), text: `正在计算大小 ${sized}/${all.length}`, current: it.path });
    }));
    items.sort((a, b) => b.size - a.size);
    results.push({
      id: 'proj-' + pat.id, tool: '项目目录：' + path.basename(root), name: pat.name, risk: pat.risk,
      desc: `在 ${root} 中找到 ${items.length} 项`, items, size: items.reduce((a, b) => a + b.size, 0),
    });
  }
  return results;
}

// 删除：默认移到废纸篓/回收站（可恢复）；permanent=true 时彻底删除
async function deletePaths(paths, { permanent = false, trash } = {}, onProgress) {
  const ok = [], failed = [];
  let i = 0;
  for (const p of paths) {
    i++;
    onProgress && onProgress({ phase: 'start', done: i - 1, total: paths.length, current: p });
    let success = false;
    try {
      if (!isSafeToDelete(p)) throw new Error('受保护路径，已拒绝删除');
      if (permanent || !trash) await fsp.rm(p, { recursive: true, force: true });
      else await trash(p);
      ok.push(p);
      success = true;
    } catch (e) {
      failed.push({ path: p, error: e.message });
    }
    onProgress && onProgress({ phase: 'done', ok: success, done: i, total: paths.length, current: p });
  }
  return { ok, failed };
}

// 安全兜底：永远不删除根目录、用户主目录本身、系统目录等
function isSafeToDelete(p) {
  const os = require('os');
  const abs = path.resolve(p);
  const home = os.homedir();
  const forbidden = [
    '/', home, path.join(home, 'Library'), path.join(home, 'Desktop'), path.join(home, 'Documents'),
    path.join(home, 'Downloads'), '/System', '/Applications', '/usr', '/bin', '/Library',
    // Linux 的用户数据根目录和系统目录
    path.join(home, '.config'), path.join(home, '.local'), path.join(home, '.local', 'share'), path.join(home, '.local', 'state'),
    path.join(home, '.cache'), path.join(home, 'snap'), path.join(home, '.var'), path.join(home, '.var', 'app'), path.join(home, '.local', 'share', 'applications'),
    '/etc', '/opt', '/var', '/home', '/snap', '/usr/share', '/usr/share/applications', '/usr/local', '/usr/local/share/applications',
    'C:\\', 'C:\\Windows', 'C:\\Program Files', 'C:\\Program Files (x86)', process.env.APPDATA, process.env.LOCALAPPDATA,
  ].filter(Boolean).map((x) => path.resolve(x).toLowerCase());
  if (forbidden.includes(abs.toLowerCase())) return false;
  if (abs.split(path.sep).filter(Boolean).length < 3) return false; // 路径层级太浅
  return true;
}

module.exports = { scanJunk, scanProjects, deletePaths, isSafeToDelete };
