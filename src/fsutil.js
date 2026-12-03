// 通用文件系统工具：目录大小统计、子项枚举、安全删除
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

// 简单的并发限制器，避免遍历大目录时打开过多文件句柄
function limiter(max) {
  let active = 0;
  const queue = [];
  const next = () => {
    if (active >= max || !queue.length) return;
    active++;
    const { fn, resolve, reject } = queue.shift();
    fn().then(resolve, reject).finally(() => { active--; next(); });
  };
  return (fn) => new Promise((resolve, reject) => { queue.push({ fn, resolve, reject }); next(); });
}
const limit = limiter(64);

async function exists(p) {
  try { await fsp.lstat(p); return true; } catch { return false; }
}

// 递归计算大小（不跟随符号链接）
async function sizeOf(p) {
  let st;
  try { st = await limit(() => fsp.lstat(p)); } catch { return 0; }
  if (st.isSymbolicLink()) return 0;
  // 使用实际占用磁盘块（稀疏文件如虚拟机镜像的逻辑大小会远大于实际占用）
  if (!st.isDirectory()) return st.blocks != null ? st.blocks * 512 : st.size;
  let entries;
  try { entries = await limit(() => fsp.readdir(p)); } catch { return 0; }
  const sizes = await Promise.all(entries.map((e) => sizeOf(path.join(p, e))));
  return sizes.reduce((a, b) => a + b, 0);
}

async function mtimeOf(p) {
  try { return (await fsp.lstat(p)).mtimeMs; } catch { return 0; }
}

// 列出目录直接子项
async function children(dir) {
  try {
    const names = await fsp.readdir(dir);
    return names.map((n) => path.join(dir, n));
  } catch { return []; }
}

// 列出 depth 层深的子项，可选过滤函数
async function childrenDeep(dir, depth, filter) {
  let level = [dir];
  for (let i = 0; i < depth; i++) {
    const next = [];
    for (const d of level) next.push(...(await children(d)));
    level = next;
  }
  return filter ? level.filter(filter) : level;
}

function formatSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = bytes, i = -1;
  do { v /= 1024; i++; } while (v >= 1024 && i < units.length - 1);
  return v.toFixed(v >= 100 ? 0 : 1) + ' ' + units[i];
}

module.exports = { exists, sizeOf, mtimeOf, children, childrenDeep, formatSize, limiter };
