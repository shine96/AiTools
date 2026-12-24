// 在当前电脑上运行各项只读功能，检查能否正常返回数据（不删除、不修改任何东西）
// 用法：node scripts/ci/smoke.js <call 程序的路径>（先运行 cargo build --example call）
const { execFile } = require('child_process');
const bin = process.argv[2], win = process.platform === 'win32', linux = process.platform === 'linux';
const call = (cmd, arg) => new Promise((res, rej) => execFile(bin, [cmd, JSON.stringify(arg ?? null)], { maxBuffer: 1 << 28 }, (e, out, err) => {
  if (e) return rej(new Error(err.trim().slice(-800) || e.message));
  try { res(JSON.parse(out)); } catch { rej(new Error('输出不是 JSON：' + out.slice(0, 200))); }
}));
let bad = 0;
// fn 返回 [是否正常, 说明]
async function step(name, fn) {
  const t = Date.now();
  let r; try { r = await fn(); } catch (e) { r = [false, e.message]; }
  if (!r[0]) bad++;
  console.log(r[0] ? 'OK  ' : 'FAIL', name, r[1], `(${Date.now() - t} ms)`);
}
(async () => {
  let list = [];
  await step('软件列表', async () => { list = await call('apps'); return [list.length > 0 && list.every((a) => a.id && a.name && a.category), `${list.length} 个`]; });
  await step('软件残留', async () => { const r = await call('leftovers', list.filter((a) => !a.system).slice(0, 8)); return [Array.isArray(r) && r.flat().every((x) => x.path), `${r.flat().length} 项`]; });
  await step('软件大小', async () => { const a = list.find((x) => !x.system) || list[0]; const n = await call('appsize', a); return [typeof n === 'number' || n === null, `${a.name} ${n}`]; });
  await step('垃圾扫描', async () => { const r = await call('junk', 7); return [Array.isArray(r) && r.every((g) => g.id && g.risk && g.items), `${r.length} 组`]; });
  await step('硬件信息', async () => { const r = await call('hw'); const has = (id) => r.some((c) => c.id === id && c.items.length); return [has('cpu') && has('memory'), r.map((c) => `${c.id}:${c.items.length}`).join(' ')]; });
  await step('硬盘健康', async () => { const r = await call('disk'); return [!!r, linux ? '' : JSON.stringify(r).slice(0, 100)]; });
  await step('内存', async () => { const m = await call('memstats'), p = await call('procs'); const n = (p.groups || p).length; return [m.total > 0 && n > 0, `${(m.total / 2 ** 30).toFixed(1)} GB，${n} 组进程`]; });
  await step('网卡', async () => { const r = await call('ifaces'); return [Array.isArray(r) && r.every((x) => x.address), r.map((x) => x.name).join(' ')]; });
  await step('打印机', async () => { const r = await call('prinst'); return [Array.isArray(r[0]) && Array.isArray(r[1]), `${r[0].length} 台，驱动 ${r[1].length} 个`]; });
  // 在本机开几个测试服务，检查能否找到端口并识别；打印机端口不应该收到任何内容
  await step('端口探测', async () => {
    const http = require('http'), net = require('net');
    const open = (srv, port) => new Promise((ok, no) => { srv.on('error', no); srv.listen(port, '127.0.0.1', () => ok(srv.address().port)); });
    let printed = 0;
    const web = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end('<title>smoke</title>'); });
    const ssh = net.createServer((c) => { c.on('error', () => {}); c.write('SSH-2.0-Smoke\r\n'); });
    const prn = net.createServer((c) => { c.on('error', () => {}); c.on('data', (d) => (printed += d.length)); });
    const p = [await open(web, 0), await open(ssh, 0)], hasPrn = await open(prn, 9107).then(() => true, () => false);
    const r = await call('ports', { host: '127.0.0.1', ports: `${p.join(',')},9107,1-40` });
    for (const x of [web, ssh, prn]) x.close();
    if (r.error) return [false, r.error];
    const at = (n) => r.open.find((x) => x.port === n) || {};
    return [at(p[0]).detail === 'smoke' && !!at(p[0]).url && at(p[1]).service === 'SSH' && (!hasPrn || (!!at(9107).port && !printed)), `${r.open.map((x) => `${x.port}:${x.service}`).join(' ')}，用时 ${r.ms} ms`];
  });
  if (win) {
    const obj = (r) => [r && typeof r === 'object' && !r.error, JSON.stringify(r).slice(0, 120)];
    await step('系统修复诊断', async () => obj(await call('fixdiag', { issue: '' })));
    await step('共享打印机诊断', async () => obj(await call('prsdiag', { target: '', code: '' })));
    await step('蓝屏诊断', async () => obj(await call('bsoddiag')));
  }
  await step('检查更新', async () => { const r = await call('webget'); return [!r.error && !!r.assetName, r.error || `${r.current} → ${r.latest} ${r.assetName}`]; });
  console.log(`\n${bad} 项失败`);
  process.exit(bad ? 1 : 0);
})();
