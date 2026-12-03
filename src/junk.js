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
    onProgress && onProgress({ done, total: rules.length, current: `${rule.tool} · ${rule.name}` });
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
    if (visited % 200 === 0) onProgress && onProgress({ current: dir, visited });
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
      if (isDir && !SKIP_DIRS.has(e.name)) await walk(p, depth + 1);
    }
  }
  await walk(root, 0);
  const results = [];
  for (const pat of PROJECT_PATTERNS) {
    const items = found.get(pat.id);
    if (!items) continue;
    await Promise.all(items.map(async (it) => { it.size = await sizeOf(it.path); it.mtime = await mtimeOf(it.path); }));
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
    'C:\\', 'C:\\Windows', 'C:\\Program Files', 'C:\\Program Files (x86)', process.env.APPDATA, process.env.LOCALAPPDATA,
  ].filter(Boolean).map((x) => path.resolve(x).toLowerCase());
  if (forbidden.includes(abs.toLowerCase())) return false;
  if (abs.split(path.sep).filter(Boolean).length < 3) return false; // 路径层级太浅
  return true;
}

module.exports = { scanJunk, scanProjects, deletePaths, isSafeToDelete };
