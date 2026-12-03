// 不启动界面，直接在 Node 中运行扫描逻辑做自检（只读，不删除任何文件）
const { scanJunk } = require('../src/junk');
const { formatSize } = require('../src/fsutil');
const apps = process.platform === 'win32' ? require('../src/apps-win') : require('../src/apps-mac');
(async () => {
  console.time('junk');
  const j = await scanJunk({ keepDays: 7 });
  console.timeEnd('junk');
  for (const g of j) console.log(`  [${g.risk}] ${g.tool} · ${g.name}: ${g.items.length} 项, ${formatSize(g.size)}`);
  console.time('apps');
  const a = await apps.scanApps();
  console.timeEnd('apps');
  console.log(`  apps: ${a.length}, system: ${a.filter((x) => x.system).length}`);
  console.log(a.slice(0, 5).map((x) => `  ${x.name} ${x.version} [${x.source}]`).join('\n'));
  const user = a.find((x) => !x.system);
  if (user) console.log('  leftovers for', user.name, (await apps.findLeftovers(user)).map((l) => l.path));
})();
