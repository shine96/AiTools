// 开发用：在当前电脑上分别运行 JS 版和 Rust 版的只读功能，比较结果
// 用法：node scripts/rust-compare.js <call 程序的路径>
const { execFile } = require('child_process');
const bin = process.argv[2];
const M = (n) => require('../src/' + n);
const apps = M(process.platform === 'win32' ? 'apps-win' : process.platform === 'darwin' ? 'apps-mac' : 'apps-linux');
const rust = (cmd, arg) => new Promise((res, rej) => execFile(bin, [cmd, JSON.stringify(arg ?? null)], { maxBuffer: 1 << 28 }, (e, out, err) => {
  if (e) return rej(new Error(`${cmd}: ${err || e.message}`));
  try { res(JSON.parse(out)); } catch { rej(new Error(`${cmd}: 输出不是 JSON：${out.slice(0, 200)}`)); }
}));
const sort = (v) => (Array.isArray(v) ? v.map(sort) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, sort(x)])) : v);
const J = (v) => JSON.stringify(sort(JSON.parse(JSON.stringify(v ?? null))));
let bad = 0;
function same(name, a, b, note = '') {
  if (J(a) === J(b)) return console.log('OK   ' + name, note);
  bad++;
  console.log('DIFF ' + name, note);
  const list = Array.isArray(a) && Array.isArray(b) ? Array.from({ length: Math.max(a.length, b.length) }, (_, i) => [a[i], b[i]]) : [[a, b]];
  let shown = 0;
  for (const [x, y] of list) {
    const p = J(x), q = J(y);
    if (p === q || shown++ >= 6) continue;
    let k = 0; while (k < p.length && p[k] === q[k]) k++;
    console.log('   js …' + p.slice(Math.max(0, k - 120), k + 160) + '\n   rs …' + q.slice(Math.max(0, k - 120), k + 160));
  }
}
const by = (list, key) => [...list].sort((a, b) => (a[key] < b[key] ? -1 : 1));
async function step(name, fn) { const t = Date.now(); try { await fn(); } catch (e) { bad++; console.log('FAIL ' + name, e.message); } console.log(`     ${name}：${Date.now() - t} ms`); }

(async () => {
  let list = [];
  await step('软件列表', async () => {
    list = by(await apps.scanApps(), 'id');
    for (const a of list) a.category = M('appcategory').categorize(a);
    same('软件列表', list, by(await rust('apps'), 'id'), `${list.length} 个`);
  });
  await step('软件大小和残留', async () => {
    const some = list.filter((a) => !a.system).slice(0, 12);
    const r = await rust('leftovers', some);
    const mine = []; for (const a of some) mine.push((await apps.findLeftovers(a)).map((x) => x.path).sort());
    same('残留', mine, r.map((x) => x.map((y) => y.path).sort()));
    if (process.platform !== 'linux') {
      const a = await apps.appSizes(some.map((x) => x.id), list), b = Object.fromEntries(await Promise.all(some.map(async (a) => [a.id, process.platform === 'darwin' ? (await rust('sizes', [a.id]))[a.id] : (await rust('appsize', a))])));
      // Windows：JS 版按磁盘簇取整，Rust 版用文件大小，允许相差 2%
      if (process.platform === 'win32') for (const k in b) if (Math.abs(a[k] - b[k]) <= a[k] * 0.02) b[k] = a[k];
      same('大小', a, b);
    }
  });
  await step('垃圾扫描', async () => {
    const norm = (g) => by(g.map((x) => ({ id: x.id, name: x.name, risk: x.risk, items: x.items.map((i) => i.path).sort() })), 'id');
    same('垃圾扫描', norm(await M('junk').scanJunk({ keepDays: 7 })), norm(await rust('junk', 7)));
  });
  await step('硬件信息', async () => {
    // 频率、剩余空间、电量等会随时间变化，只比较名称和字段
    const shape = (c) => c.map((x) => [x.id, x.items.map((i) => [i.title, i.props.filter(([k]) => !/频率|可用|已用|剩余|电量|使用|信号|速率|运行/.test(k))])]);
    const a = await M('hardware').collect(() => {}, []), b = await rust('hw');
    // Linux：JS 版解析网卡的设备路径有误，读不到型号，所以不比较网卡
    const skip = (c) => c.filter((x) => process.platform !== 'linux' || x.id !== 'network');
    same('硬件信息', shape(skip(a)), shape(skip(b)), a.map((x) => `${x.id}:${x.items.length}`).join(' '));
  });
  await step('硬盘健康', async () => { if (process.platform !== 'linux') same('硬盘健康', await M('diskhealth').check(), await rust('disk')); });
  await step('内存', async () => {
    const a = await M('memory').stats(), b = await rust('memstats');
    same('内存（总量和字段）', [a.total, Object.keys(a).sort()], [b.total, Object.keys(b).sort()]);
    const names = (r) => new Set((r.groups || r).map((g) => g.name));
    const p = names(await M('memory').listProcesses()), q = names(await rust('procs'));
    const only = [...p].filter((n) => !q.has(n)), only2 = [...q].filter((n) => !p.has(n));
    console.log(`     进程 js ${p.size} 组，rust ${q.size} 组；只在 js：${only.slice(0, 8).join('、') || '无'}；只在 rust：${only2.slice(0, 8).join('、') || '无'}`);
    if (only.length > p.size * 0.15 + 3 || !q.size) { bad++; console.log('DIFF 进程列表差别过大'); }
  });
  await step('网卡', async () => same('网卡', by(M('printers').interfaces(), 'address'), by(await rust('ifaces'), 'address')));
  await step('已装打印机', async () => { const r = await rust('prinst'); console.log('     打印机', JSON.stringify(r[0]).slice(0, 200), '驱动', r[1].length, '个'); });
  if (process.platform === 'win32') {
    const strip = (r) => JSON.parse(JSON.stringify(r, (k, v) => (/time|at|ms|date/i.test(k) && typeof v === 'number' ? undefined : v)));
    await step('系统修复诊断', async () => same('系统修复诊断', strip(await M('sysfix').diagnose({ issue: '' })), strip(await rust('fixdiag', { issue: '' }))));
    await step('共享打印机诊断', async () => same('共享打印机诊断', strip(await M('printer-share').diagnose({ target: '', code: '' })), strip(await rust('prsdiag', { target: '', code: '' }))));
    await step('蓝屏诊断', async () => same('蓝屏诊断', strip(await M('bsod').diagnose()), strip(await rust('bsoddiag'))));
  }
  await step('检查更新', async () => { const r = await rust('webget'); console.log('     ', JSON.stringify({ ...r, notes: (r.notes || '').length })); if (!r.assetName) { bad++; console.log('DIFF 没有选到安装包'); } });
  console.log(bad ? `\n${bad} 项不一致` : '\n全部一致');
  process.exit(bad ? 1 : 0);
})();
