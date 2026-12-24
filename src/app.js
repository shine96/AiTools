/* global api */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function fmt(bytes) {
  if (bytes == null) return '—';
  if (bytes < 1024) return bytes + ' B';
  const u = ['KB', 'MB', 'GB', 'TB']; let v = bytes, i = -1;
  do { v /= 1024; i++; } while (v >= 1024 && i < u.length - 1);
  return v.toFixed(v >= 100 ? 0 : 1) + ' ' + u[i];
}
const icon = (n) => `<svg class="i"><use href="#i-${n}"/></svg>`;
const shortPath = (p) => p.replace(/^\/Users\/[^/]+/, '~').replace(/^[A-Z]:\\Users\\[^\\]+/i, '~');

let toastTimer;
function toast(msg, ms = 3000) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), ms);
}
// 加载遮罩。收到进度后显示百分比：pct 是已确认的进度；next 是下一阶段完成时的进度，
// 等待期间（拿不到细分进度时）百分比会向 next 缓慢推进，但不会到达它
const busyState = { shown: 0, pct: 0, next: 0, timer: null };
function busy(on, text) {
  $('#busy').hidden = !on;
  if (text) $('#busyText').textContent = text;
  $('#busyCur').textContent = '';
  $('#busyBtns').hidden = true;
  if (on) { $('#busyPctWrap').hidden = true; Object.assign(busyState, { shown: 0, pct: 0, next: 0 }); renderBusyPct(); }
  clearInterval(busyState.timer); busyState.timer = null;
}
function renderBusyPct() {
  const v = Math.max(0, Math.min(100, busyState.shown));
  $('#busyPct').textContent = Math.floor(v);
  $('#busyBar').style.width = v + '%';
}
function busyProgress({ pct, next, text, current }) {
  if ($('#busy').hidden) return;
  $('#busyPctWrap').hidden = false;
  busyState.pct = Math.max(busyState.pct, pct);
  busyState.next = Math.max(busyState.pct, next || busyState.pct);
  busyState.shown = Math.max(busyState.shown, busyState.pct);
  if (text) $('#busyText').textContent = text;
  if (current !== undefined) $('#busyCur').textContent = current ? '‎' + shortPath(current) : '';
  renderBusyPct();
  if (!busyState.timer) busyState.timer = setInterval(() => {
    const cap = busyState.next - 0.5;
    if (busyState.shown < cap) { busyState.shown += (cap - busyState.shown) * 0.04; renderBusyPct(); }
  }, 150);
}

// 通用弹窗：返回 Promise<boolean>
function modal({ title, body, ok = '确定', okClass = 'danger', extra = '', cancel = '取消' }) {
  $('#mTitle').textContent = title;
  $('#mBody').innerHTML = body;
  $('#mExtra').innerHTML = extra;
  $('#mOk').textContent = ok; $('#mOk').className = 'btn ' + okClass; $('#mOk').hidden = !ok; $('#mOk').disabled = false;
  $('#mCancel').textContent = cancel; $('#mCancel').disabled = false;
  $('#modal').hidden = false;
  return new Promise((res) => {
    $('#mOk').onclick = () => res(true);
    $('#mCancel').onclick = () => { $('#modal').hidden = true; res(false); };
  });
}
const closeModal = () => ($('#modal').hidden = true);

// ---------------- 导航 ----------------
$$('.nav').forEach((b) => b.addEventListener('click', () => {
  $$('.nav').forEach((x) => x.classList.toggle('active', x === b));
  $$('.tab').forEach((t) => t.classList.toggle('active', t.id === 'tab-' + b.dataset.tab));
  if (b.dataset.tab === 'apps' && !apps.length) scanApps();
  if (b.dataset.tab === 'mem') memEnter();
  if (b.dataset.tab === 'hw' && !hwCats) scanHardware();
  if (b.dataset.tab === 'pr') prEnter();
  if (b.dataset.tab === 'fix') fixEnter();
}));

let ENV = { platform: 'darwin' };
// 任一弹窗/遮罩显示时，给 body 加 modal-open（用于取消标题栏拖动区域）
const overlays = ['#modal', '#prog', '#busy'].map((s) => $(s));
const syncOverlay = () => document.body.classList.toggle('modal-open', overlays.some((o) => !o.hidden));
new MutationObserver(syncOverlay).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['hidden'] });

api.env().then((e) => {
  ENV = e;
  const isWin = e.platform === 'win32';
  $('#verNo').textContent = `v${e.version}`;
  $('#envInfo').textContent = `AiTools ${isWin ? 'Windows' : e.platform === 'darwin' ? 'macOS' : 'Linux'} 版`;
  const tn = e.platform === 'darwin' ? '废纸篓' : '回收站';
  $('#trashName').textContent = tn; $$('.trashName2').forEach((x) => (x.textContent = tn));
  $('#appSearch').placeholder = isWin ? '搜索名称 / 发行商' : e.platform === 'linux' ? '搜索名称 / 软件包' : '搜索名称 / Bundle ID';
});

api.onProgress((p) => {
  if (p.scope === 'junk-del') { progressUpdate(p); return; }
  if (p.scope === 'update' || p.scope === 'port') return;
  if ($('#busy').hidden) return;
  if (p.scope === 'junk' && p.total) busyProgress({ pct: (100 * p.done) / p.total, next: p.total - p.done <= 6 ? 99 : (100 * (p.done + 1)) / p.total, text: `正在扫描 AI 工具目录 ${p.done}/${p.total}`, current: p.current });
  else if (p.scope === 'hw' && p.total) busyProgress({ pct: (100 * p.done) / p.total, next: (100 * Math.min(p.total, p.done + 1)) / p.total, text: `正在读取硬件信息 ${p.done}/${p.total}` });
  else if (p.scope === 'leftovers') $('#busyText').textContent = '正在查找残留：' + p.name;
  else if (p.scope === 'sysfix') $('#busyText').textContent = p.phase === 'admin'
    ? '正在以管理员身份修复…' + (p.slow ? '（包含系统文件修复，可能需要 10–40 分钟，请不要关机）' : '')
    : '正在修复应用商店和当前用户的设置…';
  else if (p.scope === 'driver') busyProgress({ pct: p.total ? (100 * p.received) / p.total : 0, next: p.total ? Math.min(100, (100 * p.received) / p.total + 2) : 50,
    text: `正在从驱动天空下载驱动 ${fmt(p.received)}${p.total ? ' / ' + fmt(p.total) : ''}` });
  else if (p.pct != null) busyProgress(p);
});

// ================= AI 垃圾清理 =================
let junkGroups = [];

async function scanJunk() {
  busy(true, '正在扫描 AI 工具目录…');
  busyProgress({ pct: 0, next: 5 });
  try {
    const keepDays = Math.max(0, parseInt($('#keepDays').value, 10) || 0);
    const res = await api.scanJunk({ keepDays });
    // 保留之前扫描过的项目目录结果
    junkGroups = [...res, ...junkGroups.filter((g) => g.id.startsWith('proj-'))];
    renderJunk();
    toast(`扫描完成，共发现 ${fmt(junkGroups.reduce((a, g) => a + g.size, 0))}`);
  } catch (e) { toast('扫描失败：' + e.message); }
  busy(false);
}

async function scanProject() {
  const dir = await api.pickProject();
  if (!dir) return;
  busy(true, '正在扫描项目目录…');
  busyProgress({ pct: 0, next: 10 });
  try {
    const res = await api.scanProject(dir);
    junkGroups = [...junkGroups.filter((g) => !res.some((r) => r.id === g.id)), ...res];
    renderJunk();
    toast(res.length ? `在项目目录中发现 ${res.reduce((a, g) => a + g.items.length, 0)} 项` : '该目录下没有发现 AI/开发垃圾');
  } catch (e) { toast('扫描失败：' + e.message); }
  busy(false);
}

function renderJunk() {
  const list = $('#junkList');
  $('#junkEmpty').hidden = junkGroups.length > 0;
  $('#junkBar').hidden = junkGroups.length === 0;
  if (!junkGroups.length) { list.innerHTML = ''; $('#junkEmpty').innerHTML = '<div class="big">' + icon('sparkle') + '</div><div>非常干净，没有发现可清理的文件</div>'; return; }
  const byTool = new Map();
  junkGroups.forEach((g, gi) => { if (!byTool.has(g.tool)) byTool.set(g.tool, []); byTool.get(g.tool).push([g, gi]); });
  let html = '';
  for (const [tool, groups] of byTool) {
    const total = groups.reduce((a, [g]) => a + g.size, 0);
    html += `<div class="tool"><div class="tool-h"><input type="checkbox" class="tool-ck" data-tool="${esc(tool)}" />${esc(tool)}<span class="sz">${fmt(total)}</span></div>`;
    for (const [g, gi] of groups) {
      const def = g.risk === 'safe';
      html += `<div class="rule" data-gi="${gi}">
        <div class="rule-h">
          <input type="checkbox" class="rule-ck" ${def ? 'checked' : ''} />
          <div style="min-width:0"><div class="rule-name">${esc(g.name)} <span style="color:var(--dim);font-weight:400">· ${g.items.length} 项</span></div><div class="rule-desc" title="${esc(g.desc)}">${esc(g.desc)}</div></div>
          <span class="badge ${g.risk}">${def ? '安全' : '谨慎'}</span>
          <div class="r">${fmt(g.size)}</div>
          <span class="caret">${icon('chevron')}</span>
        </div>
        <div class="items">${g.items.map((it, ii) => `
          <div class="item"><input type="checkbox" class="item-ck" data-ii="${ii}" ${def ? 'checked' : ''} />
          <span class="p" title="${esc(it.path)}">‎${esc(shortPath(it.path))}</span><span class="r">${fmt(it.size)}</span>
          <button class="link reveal" data-p="${esc(it.path)}" title="在文件夹中显示">${icon('reveal')}</button></div>`).join('')}
        </div></div>`;
    }
    html += '</div>';
  }
  list.innerHTML = html;
  $$('.tool').forEach(syncToolCk);
  updateJunkSummary();
}

function syncRuleCk(rule) {
  const its = $$('.item-ck', rule); const n = its.filter((x) => x.checked).length;
  const ck = $('.rule-ck', rule); ck.checked = n > 0 && n === its.length; ck.indeterminate = n > 0 && n < its.length;
}
function syncToolCk(tool) {
  const rs = $$('.rule-ck', tool); const all = rs.every((x) => x.checked); const any = rs.some((x) => x.checked || x.indeterminate);
  const ck = $('.tool-ck', tool); ck.checked = all; ck.indeterminate = any && !all;
}
function selectedJunk() {
  const out = [];
  $$('.rule').forEach((r) => {
    const g = junkGroups[+r.dataset.gi];
    $$('.item-ck', r).forEach((c) => { if (c.checked) out.push(g.items[+c.dataset.ii]); });
  });
  return out;
}
function updateJunkSummary() {
  const sel = selectedJunk();
  const total = junkGroups.reduce((a, g) => a + g.size, 0);
  const s = sel.reduce((a, i) => a + i.size, 0);
  $('#junkSummary').innerHTML = `共发现 <b>${fmt(total)}</b>，已选 <b style="color:var(--strong)">${sel.length}</b> 项 / <b style="color:var(--strong)">${fmt(s)}</b>`;
  $('#btnClean').disabled = sel.length === 0;
  $('#btnClean').textContent = `清理选中 (${fmt(s)})`;
}

$('#junkList').addEventListener('click', (e) => {
  const t = e.target;
  if (t.classList.contains('reveal')) { api.reveal(t.dataset.p); return; }
  if (t.matches('input')) return;
  const h = t.closest('.rule-h'); if (h) h.parentElement.classList.toggle('open');
});
$('#junkList').addEventListener('change', (e) => {
  const t = e.target; const tool = t.closest('.tool');
  if (t.classList.contains('tool-ck')) {
    $$('.rule-ck, .item-ck', tool).forEach((c) => { c.checked = t.checked; c.indeterminate = false; });
  } else if (t.classList.contains('rule-ck')) {
    $$('.item-ck', t.closest('.rule')).forEach((c) => (c.checked = t.checked));
    syncToolCk(tool);
  } else if (t.classList.contains('item-ck')) {
    syncRuleCk(t.closest('.rule')); syncToolCk(tool);
  }
  updateJunkSummary();
});

async function cleanJunk() {
  const sel = selectedJunk();
  if (!sel.length) return;
  const permanent = $('#permanent').checked;
  const size = sel.reduce((a, i) => a + i.size, 0);
  const caution = $$('.rule').filter((r) => junkGroups[+r.dataset.gi].risk === 'caution' && $$('.item-ck', r).some((c) => c.checked))
    .map((r) => junkGroups[+r.dataset.gi]);
  const ok = await modal({
    title: permanent ? '彻底删除确认' : '清理确认',
    body: `<p>将${permanent ? '<b style="color:var(--danger)">彻底删除（不可恢复）</b>' : '移到' + $('#trashName').textContent} <b>${sel.length}</b> 项，共 <b>${fmt(size)}</b>。</p>
      ${caution.length ? `<p style="color:var(--warn)">包含「谨慎」类：${caution.map((g) => esc(g.tool + ' · ' + g.name)).join('、')}</p>` : ''}
      <p style="color:var(--dim)">建议先退出相关 AI 工具，避免文件被占用。</p>`,
    ok: permanent ? '彻底删除' : '开始清理',
  });
  closeModal();
  if (!ok) return;
  progressStart(sel, permanent);
  const res = await api.deleteJunk(sel.map((i) => i.path), permanent);
  await progressFinish(res);
  const okSet = new Set(res.ok);
  junkGroups = junkGroups.map((g) => {
    const items = g.items.filter((i) => !okSet.has(i.path));
    return { ...g, items, size: items.reduce((a, b) => a + b.size, 0) };
  }).filter((g) => g.items.length);
  renderJunk();
  const freed = sel.filter((i) => okSet.has(i.path)).reduce((a, i) => a + i.size, 0);
  if (res.failed.length) {
    await modal({ title: `已清理 ${fmt(freed)}，${res.failed.length} 项失败`, ok: '', cancel: '关闭',
      body: res.failed.map((f) => `<div class="item" style="grid-template-columns:1fr"><span class="p" title="${esc(f.path)}">‎${esc(shortPath(f.path))}</span><span style="color:var(--danger)">${esc(f.error)}</span></div>`).join('') });
  } else toast(`清理完成，释放 ${fmt(freed)}`);
}

// ---- 清理进度条 ----
// 进度按字节计算（大文件占比更大），没有大小信息时按项数计算
let prog = null;
function progressStart(items, permanent) {
  prog = { sizes: new Map(items.map((i) => [i.path, i.size])), total: items.length,
    totalBytes: items.reduce((a, i) => a + i.size, 0), doneBytes: 0, freed: 0, done: 0, fail: 0 };
  $('#progTitle').textContent = permanent ? '正在彻底删除…' : `正在移到${$('#trashName').textContent}…`;
  $('#progBar').classList.remove('done');
  progressRender('');
  $('#prog').hidden = false;
}
function progressUpdate(p) {
  if (!prog) return;
  if (p.phase === 'done') {
    const sz = prog.sizes.get(p.current) || 0;
    prog.done = p.done; prog.doneBytes += sz;
    if (p.ok) prog.freed += sz; else prog.fail++;
  }
  progressRender(p.phase === 'start' ? p.current : '');
}
function progressRender(current) {
  const pct = prog.totalBytes > 0 ? prog.doneBytes / prog.totalBytes : (prog.total ? prog.done / prog.total : 1);
  const v = Math.min(100, Math.floor(pct * 100));
  $('#progPct').textContent = v + '%';
  $('#progBar').style.width = Math.max(v, prog.done ? 2 : 0) + '%';
  $('#progCount').textContent = `${prog.done} / ${prog.total} 项`;
  $('#progFreed').textContent = `已释放 ${fmt(prog.freed)} / ${fmt(prog.totalBytes)}`;
  $('#progFail').textContent = prog.fail ? `${prog.fail} 项失败` : '';
  if (current) $('#progCur').textContent = '\u200E' + shortPath(current);
}
async function progressFinish(res) {
  if (!prog) return;
  prog.done = prog.total; prog.doneBytes = prog.totalBytes; prog.fail = res.failed.length;
  prog.freed = res.ok.reduce((a, p) => a + (prog.sizes.get(p) || 0), 0);
  progressRender('');
  $('#progTitle').textContent = res.failed.length ? '清理完成（部分失败）' : '清理完成';
  $('#progCur').textContent = '';
  $('#progBar').classList.add('done');
  await new Promise((r) => setTimeout(r, 900));
  $('#prog').hidden = true;
  prog = null;
}

$('#btnScanJunk').onclick = scanJunk;
$('#btnScanProject').onclick = scanProject;
$('#btnClean').onclick = cleanJunk;

// ================= 软件管理 =================
let apps = [];
let appFilter = 'all';
const selectedApps = new Set();
const collapsedCats = new Set(JSON.parse(localStorage.getItem('appCollapsed') || '[]')); // 折叠起来的分类
$('#appGroup').value = localStorage.getItem('appGroup') || 'cat';
const catName = (id) => (ENV.categories || []).find((c) => c.id === id)?.name || '其它';
const iconCache = new Map();

async function scanApps() {
  busy(true, '正在扫描已安装的软件…');
  busyProgress({ pct: 0, next: 10 });
  try {
    apps = await api.scanApps();
    selectedApps.clear();
    renderApps();
    toast(`共发现 ${apps.length} 个软件，其中系统应用 ${apps.filter((a) => a.system).length} 个`);
    loadSizes();
  } catch (e) { toast('扫描失败：' + e.message); }
  busy(false);
}

async function loadSizes() {
  const need = apps.filter((a) => a.size == null).map((a) => a.id);
  for (let i = 0; i < need.length; i += 12) {
    const res = await api.appSizes(need.slice(i, i + 12));
    for (const a of apps) if (res[a.id] != null) a.size = res[a.id];
    for (const [id, s] of Object.entries(res)) {
      const el = document.querySelector(`.tr[data-id="${CSS.escape(id)}"] .size`);
      if (el) el.textContent = fmt(s);
    }
    updateGroupState();
  }
  if ($('#appSort').value === 'size') renderApps();
  updateAppsSummary();
}

function visibleApps() {
  const q = $('#appSearch').value.trim().toLowerCase();
  let list = apps.filter((a) => appFilter === 'all' || (appFilter === 'system' ? a.system : !a.system));
  if (q) list = list.filter((a) => [a.name, a.publisher, a.bundleId, a.location, catName(a.category)].some((x) => (x || '').toLowerCase().includes(q)));
  if ($('#appSort').value === 'size') list = [...list].sort((a, b) => (b.size || 0) - (a.size || 0));
  return list;
}

function renderApps() {
  $('#appsEmpty').hidden = apps.length > 0;
  $('#appsTable').hidden = apps.length === 0;
  $('#appsBar').hidden = apps.length === 0;
  $('#cAll').textContent = apps.length;
  $('#cUser').textContent = apps.filter((a) => !a.system).length;
  $('#cSys').textContent = apps.filter((a) => a.system).length;
  const list = visibleApps();
  const row = (a) => `
    <div class="tr ${a.system ? 'sys' : ''}" data-id="${esc(a.id)}" data-cat="${esc(a.category || 'other')}">
      <div><input type="checkbox" class="app-ck" ${a.uninstallable ? '' : `disabled title="${esc(a.blockReason || '不可卸载')}"`} ${selectedApps.has(a.id) ? 'checked' : ''} /></div>
      <div class="app">${iconCache.get(a.id) ? `<img src="${iconCache.get(a.id)}" />` : `<div class="ph">${esc((a.name || '?')[0])}</div>`}
        <div><div class="n" title="${esc(a.name)}">${esc(a.name)}</div><div class="m" title="${esc(a.location || a.publisher)}">${esc(a.publisher || a.location || '')}</div></div></div>
      <div class="ver" title="${esc(a.version)}">${esc(a.version || '—')}</div>
      <div><span class="badge ${a.system ? 'sys' : 'src'}">${esc(a.source)}</span></div>
      <div class="r size">${fmt(a.size)}</div>
      <div class="r">${a.uninstallable ? `<button class="btn sm un">卸载</button>` : `<span class="lock" title="${esc(a.blockReason || '不可卸载')}">不可卸载</span>${a.location ? `<button class="link reveal-app" title="在文件夹中显示">${icon('reveal')}</button>` : ''}`}</div>
    </div>`;
  if ($('#appGroup').value !== 'cat') $('#appRows').innerHTML = list.map(row).join('');
  else {
    // 按类型分组：分类顺序固定，组内沿用当前排序；分组标题可以折叠，勾选框选中组内所有可卸载的软件
    const order = (ENV.categories || []).map((c) => c.id);
    const groups = new Map();
    for (const a of list) { const c = order.includes(a.category) ? a.category : 'other'; if (!groups.has(c)) groups.set(c, []); groups.get(c).push(a); }
    const searching = !!$('#appSearch').value.trim();
    $('#appRows').innerHTML = [...groups.keys()].sort((x, y) => order.indexOf(x) - order.indexOf(y)).map((c) => {
      const g = groups.get(c);
      const open = searching || !collapsedCats.has(c);
      return `<div class="grp ${open ? 'open' : ''}" data-cat="${esc(c)}">
        <div><input type="checkbox" class="grp-ck" title="选中这一组" ${g.some(bulkSelectable) ? '' : 'disabled'} /></div>
        <div class="gn">${icon('chevron')}<b>${esc(catName(c))}</b><i>${g.length}</i></div>
        <div class="r gsize"></div></div>` + (open ? g.map(row).join('') : '');
    }).join('');
    updateGroupState();
  }
  lazyIcons();
  updateAppsSummary();
}

// 只为可见行加载图标
const io = new IntersectionObserver((entries) => {
  for (const en of entries) {
    if (!en.isIntersecting) continue;
    io.unobserve(en.target);
    const id = en.target.dataset.id;
    if (iconCache.has(id)) continue;
    iconCache.set(id, null);
    api.appIcon(id).then((url) => {
      if (!url) return;
      iconCache.set(id, url);
      const ph = en.target.querySelector('.ph');
      if (ph) { const img = new Image(); img.src = url; ph.replaceWith(img); }
    });
  }
}, { root: $('#appsTable') });
function lazyIcons() { $$('#appRows .tr').forEach((r) => { if (!iconCache.get(r.dataset.id)) io.observe(r); }); }

// 全选时不会顺带选中系统应用（除非当前正在看「系统应用」筛选），避免误删
const bulkSelectable = (a) => a.uninstallable && (!a.system || appFilter === 'system');

// 分组标题上的勾选状态和总大小
function updateGroupState() {
  for (const el of $$('#appRows .grp')) {
    const g = visibleApps().filter((a) => (a.category || 'other') === el.dataset.cat || (el.dataset.cat === 'other' && !(ENV.categories || []).some((c) => c.id === a.category)));
    const sel = g.filter(bulkSelectable);
    const ck = $('.grp-ck', el);
    const n = sel.filter((a) => selectedApps.has(a.id)).length;
    ck.checked = sel.length > 0 && n === sel.length;
    ck.indeterminate = n > 0 && n < sel.length;
    const total = g.reduce((s, a) => s + (a.size || 0), 0);
    $('.gsize', el).textContent = total ? fmt(total) : '';
  }
}

function updateAppsSummary() {
  const sel = apps.filter((a) => selectedApps.has(a.id));
  const s = sel.reduce((x, a) => x + (a.size || 0), 0);
  $('#appsSummary').innerHTML = `显示 ${visibleApps().length} / ${apps.length} 个软件` + (sel.length ? `，已选 <b style="color:var(--strong)">${sel.length}</b> 个（${fmt(s)}）` : '');
  $('#btnBatchUninstall').disabled = !sel.length;
  $('#btnBatchUninstall').textContent = sel.length ? `一键卸载选中 (${sel.length})` : '一键卸载选中';
  const vis = visibleApps().filter(bulkSelectable);
  $('#appAll').checked = vis.length > 0 && vis.every((a) => selectedApps.has(a.id));
  updateGroupState();
}

$('#appRows').addEventListener('change', (e) => {
  if (e.target.classList.contains('grp-ck')) {
    const cat = e.target.closest('.grp').dataset.cat;
    for (const a of visibleApps()) {
      if ((a.category || 'other') !== cat || !bulkSelectable(a)) continue;
      e.target.checked ? selectedApps.add(a.id) : selectedApps.delete(a.id);
    }
    renderApps();
    return;
  }
  if (!e.target.classList.contains('app-ck')) return;
  const id = e.target.closest('.tr').dataset.id;
  e.target.checked ? selectedApps.add(id) : selectedApps.delete(id);
  updateAppsSummary();
});
$('#appRows').addEventListener('click', (e) => {
  const grp = e.target.closest('.grp');
  if (grp && !e.target.classList.contains('grp-ck')) {
    const c = grp.dataset.cat;
    if ($('#appSearch').value.trim()) return; // 搜索时总是展开
    collapsedCats.has(c) ? collapsedCats.delete(c) : collapsedCats.add(c);
    localStorage.setItem('appCollapsed', JSON.stringify([...collapsedCats]));
    renderApps();
    return;
  }
  const row = e.target.closest('.tr'); if (!row) return;
  const a = apps.find((x) => x.id === row.dataset.id);
  if (e.target.classList.contains('un')) uninstallFlow([a]);
  else if (e.target.classList.contains('reveal-app') && a.location) api.reveal(a.location);
});
$('#appAll').addEventListener('change', (e) => {
  for (const a of visibleApps()) if (bulkSelectable(a)) e.target.checked ? selectedApps.add(a.id) : selectedApps.delete(a.id);
  renderApps();
});
$$('#appFilter .chip').forEach((c) => c.addEventListener('click', () => {
  appFilter = c.dataset.f; $$('#appFilter .chip').forEach((x) => x.classList.toggle('active', x === c)); renderApps();
}));
$('#appSearch').addEventListener('input', renderApps);
$('#appSort').addEventListener('change', renderApps);
$('#appGroup').addEventListener('change', () => { localStorage.setItem('appGroup', $('#appGroup').value); renderApps(); });
$('#btnScanApps').onclick = scanApps;
$('#btnBatchUninstall').onclick = () => uninstallFlow(apps.filter((a) => selectedApps.has(a.id)));

// 卸载流程：确认 → 逐个卸载 → 卸载成功后查找残留（注册表、快捷方式、文件等）→ 确认后清理
async function uninstallFlow(list) {
  if (!list.length) return;
  const isWin = ENV.platform === 'win32';
  const body = list.map((a) => `
    <div class="u-app" data-id="${esc(a.id)}">
      <div class="h">${iconCache.get(a.id) ? `<img src="${iconCache.get(a.id)}" width="22" height="22" />` : ''}<b>${esc(a.name)}</b>
        <span style="color:var(--dim)">${esc(a.version)}</span> <span class="badge src">${esc(a.source)}</span><span class="st">${fmt(a.size)}</span></div>
      <div class="log"></div>
    </div>`).join('');
  const sysList = list.filter((a) => a.system);
  const warn = sysList.length ? `<div class="sys-warn">${icon('warn')}<div><b>其中 ${sysList.length} 个是系统应用或系统组件</b>：${sysList.map((a) => esc(a.name)).join('、')}。卸载后可能导致相关系统功能无法使用，请确认你知道它的用途。</div></div>` : '';
  const what = isWin ? '注册表、快捷方式、文件、计划任务和服务' : ENV.platform === 'linux' ? '配置、缓存、开机启动项和桌面快捷方式' : '偏好设置、缓存、应用数据和登录项';
  const extra = `<div class="u-opts"><label class="check"><input type="checkbox" id="cleanLeft" checked /> 卸载完成后查找并清理残留（${what}）</label>`
    + (isWin ? '<label class="check"><input type="checkbox" id="silent" checked /> 静默卸载（尽量跳过卸载向导）</label>' : '')
    + (ENV.platform === 'linux' ? '<span style="color:var(--dim);font-size:12px">软件包通过包管理器卸载（需要管理员授权）</span>' : ENV.platform === 'darwin' ? '<span style="color:var(--dim);font-size:12px">应用将移到废纸篓</span>' : '') + '</div>';
  const ok = await modal({ title: `卸载 ${list.length} 个软件`, body: warn + body, extra, ok: list.length > 1 ? '一键卸载全部' : '卸载' });
  if (!ok) return;
  const silent = isWin ? $('#silent').checked : true;
  const cleanLeft = $('#cleanLeft').checked;
  $('#mOk').disabled = true; $('#mCancel').disabled = true;
  $$('#mExtra input').forEach((c) => (c.disabled = true));
  let okCount = 0, cancelCount = 0, failCount = 0;
  const removed = [];
  for (const a of list) {
    const box = $(`.u-app[data-id="${CSS.escape(a.id)}"]`);
    const st = $('.st', box); st.className = 'st run'; st.textContent = '卸载中…';
    box.scrollIntoView({ block: 'nearest' });
    const r = await api.uninstall(a.id, [], silent);
    if (r.ok) {
      okCount++; st.className = 'st ok'; st.innerHTML = icon('check') + ' 已卸载';
      selectedApps.delete(a.id);
      apps = apps.filter((x) => x.id !== a.id);
      removed.push(a);
    } else if (r.canceled) {
      cancelCount++; st.className = 'st warn'; st.innerHTML = icon('x') + ' 已取消';
    } else { failCount++; st.className = 'st err'; st.innerHTML = icon('x') + ' 失败'; }
    $('.log', box).textContent = [...(r.log || []), r.error ? '错误：' + r.error : ''].filter(Boolean).join('\n');
  }
  renderApps();
  const summary = [`卸载完成：成功 ${okCount} 个`, cancelCount && `取消 ${cancelCount} 个`, failCount && `失败 ${failCount} 个`].filter(Boolean).join('，');
  if (cleanLeft && removed.length) {
    // 有失败或取消的软件时，先让用户看完卸载结果，再进入清理残留
    if (cancelCount || failCount) {
      $('#mCancel').disabled = false; $('#mCancel').textContent = '继续清理残留'; $('#mOk').hidden = true;
      await new Promise((res) => { $('#mCancel').onclick = () => { closeModal(); res(); }; });
    } else closeModal();
    await leftoverFlow(removed, summary);
  } else {
    $('#mCancel').disabled = false; $('#mCancel').textContent = '完成'; $('#mOk').hidden = true;
    toast(summary, 4000);
  }
  // Windows 上部分卸载程序会异步运行，稍后自动重新扫描
  if (isWin) setTimeout(() => { if ($('#modal').hidden) scanApps(); }, 8000);
}

const LO_GROUPS = [
  ['regkey', '注册表'], ['regvalue', '注册表（开机启动等）'], ['pref', '偏好设置'], ['shortcut', '快捷方式和启动项'],
  ['file', '文件和文件夹'], ['task', '计划任务'], ['service', '服务'],
];
async function leftoverFlow(removed, summary) {
  busy(true, '正在查找残留…');
  let res = {};
  try { res = await api.leftoverScan(removed.map((a) => a.id)); } catch (e) { res = {}; }
  busy(false);
  const total = removed.reduce((n, a) => n + (res[a.id] || []).length, 0);
  if (!total) { toast(summary + '，没有发现残留', 4000); return; }
  const isWin = ENV.platform === 'win32';
  const row = (it) => `
    <label class="item lo-item" data-id="${esc(it.id)}"><input type="checkbox" class="lo-ck" data-id="${esc(it.id)}" ${it.checked ? 'checked' : ''} />
      <span class="lo-t"><span class="p" title="${esc(it.label)}">‎${esc(it.type === 'file' || it.type === 'shortcut' || it.type === 'pref' ? shortPath(it.label) : it.label)}</span>
        <span class="lo-why">${esc(it.why || '')}${it.admin ? '<span class="badge sys">需要管理员</span>' : ''}${it.conf === 'low' ? '<span class="badge caution">可能是你的文件，请确认</span>' : ''}</span></span>
      <span class="r">${it.size ? fmt(it.size) : ''}</span><span class="lo-st"></span></label>`;
  const body = `<div class="lo-sum">${esc(summary)}。发现 <b>${total}</b> 项残留，确认后清理：</div>` + removed.filter((a) => (res[a.id] || []).length).map((a) => {
    const items = res[a.id];
    return `<div class="u-app"><div class="h"><b>${esc(a.name)}</b><span class="st">${items.length} 项</span></div><div class="lo">
      ${LO_GROUPS.map(([t, label]) => { const g = items.filter((x) => x.type === t); return g.length ? `<div class="lo-g">${label}（${g.length}）</div>${g.map(row).join('')}` : ''; }).join('')}
    </div></div>`;
  }).join('');
  const extra = `<span style="color:var(--dim);font-size:12px">${isWin ? '文件和快捷方式移到回收站；注册表删除前会自动备份；部分项目需要管理员授权' : (ENV.platform === 'darwin' ? '残留将移到废纸篓' : '残留将移到回收站')}</span>`;
  const count = () => $$('#mBody .lo-ck:checked').length;
  const pending = modal({ title: '清理残留', body, extra, ok: '清理所选', cancel: '跳过' });
  const refresh = () => { const n = count(); $('#mOk').textContent = `清理所选（${n}）`; $('#mOk').disabled = !n; };
  refresh();
  $('#mBody').onchange = refresh;
  const go = await pending;
  $('#mBody').onchange = null;
  if (!go) return;
  const ids = $$('#mBody .lo-ck:checked').map((c) => c.dataset.id);
  $('#mOk').disabled = true; $('#mCancel').disabled = true;
  $$('#mBody .lo-ck').forEach((c) => (c.disabled = true));
  for (const id of ids) { const s = $(`.lo-item[data-id="${CSS.escape(id)}"] .lo-st`); if (s) { s.className = 'lo-st st run'; s.textContent = '…'; } }
  let r;
  try { r = await api.leftoverClean(ids); } catch (e) { r = { done: [], failed: ids.map((id) => ({ id, error: e.message })) }; }
  const done = new Set(r.done || []);
  for (const id of ids) {
    const s = $(`.lo-item[data-id="${CSS.escape(id)}"] .lo-st`); if (!s) continue;
    const f = (r.failed || []).find((x) => x.id === id);
    if (done.has(id)) { s.className = 'lo-st st ok'; s.innerHTML = icon('check'); }
    else { s.className = 'lo-st st err'; s.innerHTML = icon('x'); s.title = f ? f.error : '没有完成'; s.parentElement.title = f ? f.error : ''; }
  }
  const fails = (r.failed || []).length;
  $('#mExtra').innerHTML = `<span style="font-size:12.5px">已清理 ${done.size} 项${fails ? `，<span style="color:var(--danger)">${fails} 项没有清理</span>（鼠标移到 ✕ 上查看原因）` : ''}${r.canceled ? '，需要管理员授权的项目已取消' : ''}</span>`
    + (r.backupDir ? ' <button class="btn ghost sm" id="btnRegBackup">打开注册表备份</button>' : '');
  if (r.backupDir) $('#btnRegBackup').onclick = () => api.openBackup(r.backupDir);
  $('#mCancel').disabled = false; $('#mCancel').textContent = '完成'; $('#mOk').hidden = true;
}

// ================= 内存清理 =================
let procs = [];
let memFilter = 'mine';
const selectedProcs = new Set();
const procIcons = new Map(); // iconPath -> dataURL | null
let memTimer = null;
let memLoading = false;

const memActive = () => $('#tab-mem').classList.contains('active');

function renderStats(st) {
  if (!st) return;
  const pct = st.total ? Math.round((st.used / st.total) * 100) : 0;
  const ring = $('#memRing');
  ring.style.strokeDashoffset = String(314.16 * (1 - pct / 100));
  ring.classList.toggle('warn', pct >= 70 && pct < 85);
  ring.classList.toggle('high', pct >= 85);
  $('#memPct').textContent = pct + '%';
  $('#memUsedText').innerHTML = `已使用 <b>${fmt(st.used)}</b>`;
  $('#memTotalText').textContent = '共 ' + fmt(st.total);
  $('#segUsed').style.width = (st.used / st.total) * 100 + '%';
  $('#segCached').style.width = st.cached != null ? (st.cached / st.total) * 100 + '%' : '0';
  $('#lgUsed').textContent = fmt(st.used);
  $('#lgCachedBox').hidden = st.cached == null;
  if (st.cached != null) $('#lgCached').textContent = fmt(st.cached);
  $('#lgFreeLabel').textContent = st.cached == null ? '可用' : '空闲';
  $('#lgFree').textContent = fmt(st.cached == null ? st.available : st.free);
  $('#lgSwapBox').hidden = st.swapUsed == null;
  if (st.swapUsed != null) $('#lgSwap').textContent = fmt(st.swapUsed);
  const tip = $('#memTip');
  tip.classList.toggle('warn', pct >= 85);
  tip.textContent = pct >= 85 ? '内存紧张：可以先结束不用的程序，尤其是「可能残留」里的后台进程'
    : st.swapUsed > 1024 ** 3 ? '已使用较多交换空间，结束占用大的程序可以让系统更流畅'
    : '内存充足';
}

async function refreshStats() {
  try { renderStats(await api.memStats()); } catch {}
}

function memEnter() {
  refreshStats();
  if (!procs.length) loadProcs();
  clearInterval(memTimer);
  memTimer = setInterval(() => { if (memActive() && !document.hidden) refreshStats(); else if (!memActive()) clearInterval(memTimer); }, 2000);
}

async function loadProcs() {
  if (memLoading) return;
  memLoading = true;
  $('#btnMemRefresh').disabled = true;
  try {
    procs = await api.memProcs();
    const ids = new Set(procs.map((p) => p.id));
    for (const id of [...selectedProcs]) if (!ids.has(id)) selectedProcs.delete(id);
    renderProcs();
  } finally { memLoading = false; $('#btnMemRefresh').disabled = false; }
}

function visibleProcs() {
  const q = $('#memSearch').value.trim().toLowerCase();
  return procs.filter((p) => (memFilter === 'all' || (memFilter === 'mine' ? !p.system : memFilter === 'ai' ? p.ai : p.orphan))
    && (!q || (p.name + ' ' + p.detail).toLowerCase().includes(q)));
}

function procTags(p) {
  const t = [];
  if (p.orphan) t.push('<span class="badge caution" title="启动它的程序已经退出，它仍在后台运行">可能残留</span>');
  if (p.ai) t.push('<span class="badge src">AI 相关</span>');
  if (p.self) t.push('<span class="badge sys">本应用</span>');
  else if (p.system) t.push('<span class="badge sys">系统</span>');
  if (!t.length) t.push('<span class="badge sys" style="opacity:.6">普通</span>');
  return t.join('');
}

function renderProcs() {
  $('#mAll').textContent = procs.length;
  $('#mMine').textContent = procs.filter((p) => !p.system).length;
  $('#mAi').textContent = procs.filter((p) => p.ai).length;
  $('#mOrphan').textContent = procs.filter((p) => p.orphan).length;
  const list = visibleProcs();
  $('#memRows').innerHTML = list.length ? list.map((p) => `
    <div class="tr mem-tr ${p.killable ? '' : 'sys'}" data-id="${esc(p.id)}" data-icon="${esc(p.iconPath)}">
      <div><input type="checkbox" class="mem-ck" ${p.killable ? '' : `disabled title="${esc(p.blockReason)}"`} ${selectedProcs.has(p.id) ? 'checked' : ''} /></div>
      <div class="app">${procIcons.get(p.iconPath) ? `<img src="${procIcons.get(p.iconPath)}" />` : `<div class="ph">${esc((p.name || '?')[0].toUpperCase())}</div>`}
        <div><div class="n" title="${esc(p.name)}">${esc(p.name)}${p.runner ? ` <span style="color:var(--dim);font-weight:400">· ${esc(p.runner)}</span>` : ''}</div>
        <div class="m" title="${esc(p.detail)}">${esc(shortPath(p.detail))}</div></div></div>
      <div class="r" style="color:var(--dim)">${p.count}</div>
      <div class="tags">${procTags(p)}</div>
      <div class="r mem-k ${p.mem >= 1024 ** 3 ? 'big' : ''}">${fmt(p.mem)}</div>
      <div class="r">${p.killable ? '<button class="btn sm kill">结束</button>' : `<span class="lock" title="${esc(p.blockReason)}">受保护</span>`}</div>
    </div>`).join('') : `<div class="empty" style="padding:40px 0">${memFilter === 'orphan' ? '没有发现残留的后台进程' : '没有匹配的进程'}</div>`;
  $$('#memRows .tr').forEach((r) => { if (r.dataset.icon && !procIcons.has(r.dataset.icon)) memIo.observe(r); });
  updateMemSummary();
}

const memIo = new IntersectionObserver((entries) => {
  for (const en of entries) {
    if (!en.isIntersecting) continue;
    memIo.unobserve(en.target);
    const ip = en.target.dataset.icon;
    if (procIcons.has(ip)) continue;
    procIcons.set(ip, null);
    api.memIcon(ip).then((url) => {
      if (!url) return;
      procIcons.set(ip, url);
      $$(`#memRows .tr[data-icon="${CSS.escape(ip)}"] .ph`).forEach((ph) => { const img = new Image(); img.src = url; ph.replaceWith(img); });
    });
  }
}, { root: $('#memTable') });

// 全选只会选中可以结束的进程（系统进程、本应用受保护）
const procBulk = (p) => p.killable;

function updateMemSummary() {
  const sel = procs.filter((p) => selectedProcs.has(p.id));
  const total = sel.reduce((x, p) => x + p.mem, 0);
  $('#memSummary').innerHTML = `显示 ${visibleProcs().length} / ${procs.length} 组进程` + (sel.length ? `，已选 <b style="color:var(--strong)">${sel.length}</b> 组（约 ${fmt(total)}）` : '');
  $('#btnMemKill').disabled = !sel.length;
  $('#btnMemKill').textContent = sel.length ? `结束选中进程 (${sel.length})` : '结束选中进程';
  const vis = visibleProcs().filter(procBulk);
  $('#memAll').checked = vis.length > 0 && vis.every((p) => selectedProcs.has(p.id));
}

$('#memRows').addEventListener('change', (e) => {
  if (!e.target.classList.contains('mem-ck')) return;
  const id = e.target.closest('.tr').dataset.id;
  e.target.checked ? selectedProcs.add(id) : selectedProcs.delete(id);
  updateMemSummary();
});
$('#memRows').addEventListener('click', (e) => {
  if (!e.target.classList.contains('kill')) return;
  const p = procs.find((x) => x.id === e.target.closest('.tr').dataset.id);
  if (p) killFlow([p]);
});
$('#memAll').addEventListener('change', (e) => {
  for (const p of visibleProcs()) if (procBulk(p)) e.target.checked ? selectedProcs.add(p.id) : selectedProcs.delete(p.id);
  renderProcs();
});
$$('#memFilter .chip').forEach((c) => c.addEventListener('click', () => {
  memFilter = c.dataset.f; $$('#memFilter .chip').forEach((x) => x.classList.toggle('active', x === c)); renderProcs();
}));
$('#memSearch').addEventListener('input', renderProcs);
$('#btnMemRefresh').onclick = () => { refreshStats(); loadProcs(); };
$('#btnMemKill').onclick = () => killFlow(procs.filter((p) => selectedProcs.has(p.id)));

async function killFlow(list) {
  if (!list.length) return;
  const total = list.reduce((x, p) => x + p.mem, 0);
  const body = `
    <div class="sys-warn">${icon('warn')}<div><b>结束进程会直接关闭这些程序</b>，其中没有保存的内容会丢失。AI 工具的后台进程（如 MCP 服务）结束后，下次使用时工具会自动重新启动它们。</div></div>
    ${list.map((p) => `<div class="u-app" data-id="${esc(p.id)}"><div class="h"><b>${esc(p.name)}</b>
      ${p.runner ? `<span style="color:var(--dim)">${esc(p.runner)}</span>` : ''}<span style="color:var(--dim)">${p.count} 个进程</span>
      <span class="tags">${procTags(p)}</span><span class="st">${fmt(p.mem)}</span></div>
      <div class="log" style="padding-top:6px">${esc(p.detail)}</div></div>`).join('')}`;
  const ok = await modal({ title: `结束 ${list.length} 组进程（约 ${fmt(total)}）`, body, ok: '结束进程', extra: '<span style="color:var(--dim);font-size:12px">程序会先被要求正常退出，3 秒后仍未退出的会被强制结束</span>' });
  if (!ok) return;
  $('#mOk').disabled = true; $('#mCancel').disabled = true;
  $$('.u-app .st', $('#mBody')).forEach((st) => { st.className = 'st run'; st.textContent = '正在结束…'; });
  const before = await api.memStats().catch(() => null);
  const r = await api.memKill(list.map((p) => p.id));
  let okN = 0, failN = 0;
  for (const res of r.results || []) {
    const box = $(`.u-app[data-id="${CSS.escape(res.id)}"]`);
    const st = box && $('.st', box);
    if (res.ok) { okN++; selectedProcs.delete(res.id); if (st) { st.className = 'st ok'; st.innerHTML = icon('check') + ' 已结束'; } }
    else { failN++; if (st) { st.className = 'st err'; st.innerHTML = icon('x') + ' 失败'; } if (box) $('.log', box).textContent = res.error || ''; }
  }
  await new Promise((res) => setTimeout(res, 600));
  const after = await api.memStats().catch(() => null);
  $('#mCancel').disabled = false; $('#mCancel').textContent = '完成'; $('#mOk').hidden = true;
  const freed = before && after ? Math.max(0, before.used - after.used) : 0;
  toast([`已结束 ${okN} 组进程`, failN && `失败 ${failN} 组`, freed > 0 && `释放约 ${fmt(freed)} 内存`].filter(Boolean).join('，'), 4000);
  renderStats(after);
  loadProcs();
}

$('#btnMemRelease').onclick = async () => {
  const isWin = ENV.platform === 'win32';
  busy(true, isWin ? '正在释放内存…（会请求管理员权限）' : '正在释放内存…（需要输入管理员密码）');
  let r;
  try { r = await api.memRelease(); } finally { busy(false); }
  if (r.canceled) return toast('已取消释放内存');
  if (!r.ok) return toast('释放内存失败：' + (r.error || '未知错误'), 5000);
  renderStats(r.after);
  const body = `
    <div class="mem-res">
      <div><span>释放的内存</span><b class="ok">${fmt(r.freed)}</b></div>
      <div><span>${r.after.cached != null ? '空闲内存' : '可用内存'}</span><b>${fmt(r.after.cached != null ? r.before.free : r.before.available)} → ${fmt(r.after.cached != null ? r.after.free : r.after.available)}</b></div>
    </div>
    <div style="color:var(--dim);line-height:1.7;margin-bottom:14px">${esc(r.note || '')}。${r.freed < 64 * 1024 * 1024 ? '当前可释放的缓存很少，说明内存状态已经很好。' : ''}系统会根据需要重新建立缓存，这是正常现象。想长期降低占用，可以在下方结束不需要的程序或残留的 AI 后台进程。</div>`;
  await modal({ title: '内存释放完成', body, ok: '', cancel: '好的' });
};

// ================= 硬件信息 =================
let hwCats = null;
const HW_ICON = { system: 'laptop', cpu: 'cpu', memory: 'ram', gpu: 'gpu', display: 'monitor', disk: 'disk', network: 'net', battery: 'battery', audio: 'audio' };

async function scanHardware() {
  busy(true, '正在读取硬件信息…');
  busyProgress({ pct: 0, next: 8 });
  try {
    hwCats = await api.scanHardware();
    renderHardware();
  } catch (e) { toast('读取硬件信息失败：' + e.message, 5000); }
  busy(false);
}

function renderHardware() {
  const cats = hwCats || [];
  $('#hwEmpty').hidden = cats.length > 0;
  $('#btnHwCopy').disabled = !cats.length;
  const cat = (id) => cats.find((c) => c.id === id);
  const first = (id) => (cat(id) && cat(id).items[0]) || null;
  const tiles = [
    ['system', '设备', first('system') && [first('system').title, first('system').subtitle].filter(Boolean).join(' ')],
    ['cpu', '处理器', first('cpu') && first('cpu').title],
    ['memory', '内存', first('memory') && first('memory').title],
    ['gpu', '显卡', cat('gpu') && cat('gpu').items.map((x) => x.title).join(' + ')],
    ['disk', '硬盘', cat('disk') && cat('disk').items.map((x) => `${x.title} ${x.subtitle || ''}`.trim()).join(' + ')],
    ['display', '显示器', cat('display') && cat('display').items.map((x) => x.title).join(' + ')],
  ].filter((t) => t[2]);
  $('#hwSummary').hidden = !tiles.length;
  $('#hwSummary').innerHTML = tiles.map(([id, label, v]) =>
    `<div class="hw-sum" data-go="${id}">${icon(HW_ICON[id])}<div><span>${label}</span><b title="${esc(v)}">${esc(v)}</b></div></div>`).join('');
  $('#hwList').innerHTML = cats.map((c) => `
    <div class="hw-cat" id="hw-${c.id}">
      <h3>${icon(HW_ICON[c.id] || 'chip')}${esc(c.title)} <i>${c.items.length > 1 ? c.items.length + ' 项' : ''}</i></h3>
      ${c.items.map((it) => `
        <div class="hw-item">
          <div class="h"><b>${esc(it.title)}</b>${it.subtitle ? `<span>${esc(it.subtitle)}</span>` : ''}</div>
          ${it.props.length ? `<div class="hw-props">${it.props.map(([k, v]) => `<div><span class="k">${esc(k)}</span><span class="v">${esc(v)}</span></div>`).join('')}</div>` : ''}
        </div>`).join('')}
    </div>`).join('');
}

$('#hwSummary').addEventListener('click', (e) => {
  const t = e.target.closest('.hw-sum'); if (!t) return;
  const el = $('#hw-' + t.dataset.go); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
});
$('#btnHwScan').onclick = scanHardware;
$('#btnHwCopy').onclick = async () => { if (await api.copyHardware()) toast('已复制硬件信息，可以直接粘贴'); };

// ---------------- 硬盘健康 ----------------
let diskLast = null;
$('#hwMode').addEventListener('click', (e) => {
  const b = e.target.closest('.chip'); if (!b) return;
  $$('#hwMode .chip').forEach((c) => c.classList.toggle('active', c === b));
  const disk = b.dataset.m === 'disk';
  $('#hwInfo').hidden = disk; $('#hwDisk').hidden = !disk; $('#hwActions').hidden = disk;
});
$('#btnDiskCheck').onclick = () => diskCheck();
$('#btnDiskDeep').onclick = () => diskDeep();
$('#btnDiskCopy').onclick = async () => { if (diskLast && await api.diskCopy(diskLast)) toast('已复制硬盘健康检查结果'); };

async function diskCheck() {
  busy(true, '正在读取硬盘信息…');
  let r;
  try { r = await api.diskCheck(); } catch (e) { r = { error: e.message }; }
  busy(false);
  if (r.unsupported) { toast('硬盘健康检查目前支持 Windows 和 macOS'); return; }
  if (r.error) { toast(r.error, 5000); return; }
  diskLast = r; diskRender();
}

async function diskDeep() {
  const ok = await modal({ title: '读取 S.M.A.R.T. 详细数据', okClass: 'primary', ok: '继续',
    body: `<div class="pr-note">读取硬盘的剩余寿命、坏道、温度、通电时间等详细数据需要管理员权限。接下来会弹出「用户账户控制」窗口，请点「是」。</div>
      <div class="pr-note">只读取数据，不会对硬盘做任何修改。</div>` });
  if (!ok) return;
  closeModal();
  busy(true, '正在读取 S.M.A.R.T. 数据…');
  let r;
  try { r = await api.diskDeep(); } catch (e) { r = { error: e.message }; }
  busy(false);
  if (r.canceled) { toast('已取消'); return; }
  if (r.error) { await modal({ title: '读取失败', ok: '', cancel: '关闭', body: `<div class="pr-note">${esc(r.error)}</div>` }); return; }
  diskLast = r; diskRender();
}

const DK_ST = { good: '良好', warn: '注意', bad: '危险', unknown: '未知' };
function diskRender() {
  const r = diskLast;
  $('#diskEmpty').hidden = true;
  $('#diskResult').hidden = false;
  $('#btnDiskDeep').hidden = !r.deepAvailable;
  $('#btnDiskDeep').textContent = r.deepDone ? '重新读取详细数据' : '读取 S.M.A.R.T. 详细数据';
  $('#btnDiskCopy').hidden = false;
  const sum = r.bad ? `<b class="bad">${r.bad} 块硬盘有危险</b>` : r.warn ? `<b class="bad">${r.warn} 块硬盘需要注意</b>` : `<b>硬盘状态良好</b>`;
  const parts = [`共 ${r.disks.length} 块硬盘`, r.good && `${r.good} 块良好`, r.warn && r.bad && `${r.warn} 块需要注意`, r.unknown && `${r.unknown} 块无法判断`].filter(Boolean).join('，');
  const lifeLevel = (n) => (n <= 10 ? 'bad' : n <= 30 ? 'warn' : '');
  const card = (d) => `
    <div class="dh-card ${d.status}">
      <div class="dh-head">${icon('disk')}<b>${esc(d.name)}</b><span class="dh-kind ${d.kind}">${esc(d.kindLabel)}</span>
        <span class="meta">${esc([d.size, d.letters].filter(Boolean).join(' · '))}</span><span class="dh-st ${d.status}">${DK_ST[d.status]}</span></div>
      ${d.life != null ? `<div class="dh-life">剩余寿命 <div class="dh-bar"><i class="${lifeLevel(d.life)}" style="width:${Math.max(2, d.life)}%"></i></div><b>${d.life}%</b></div>` : ''}
      ${d.metrics.length || d.fw ? `<div class="hw-props">${[['接口', d.bus], ...d.metrics.filter(([k]) => k !== '剩余寿命' || d.life == null), ['固件版本', d.fw], ['序列号', d.serial]].filter(([, v]) => v).map(([k, v]) => `<div><span class="k">${esc(k)}</span><span class="v">${esc(v)}</span></div>`).join('')}</div>` : ''}
      ${d.issues.length ? `<div class="dh-issues">${d.issues.map((i) => `
        <div class="sh-row"><span class="sh-dot ${i.level === 'bad' ? 'fail' : i.level}"></span><div><div>${esc(i.title)}</div>${i.detail ? `<div class="d">${esc(i.detail)}</div>` : ''}</div><span></span></div>`).join('')}</div>`
        : d.detailed ? `<div class="dh-issues"><div class="sh-row"><span class="sh-dot ok"></span><div><div>没有发现问题</div></div><span></span></div></div>` : ''}
      ${!d.detailed && !d.issues.length ? `<div class="dh-issues"><div class="sh-row"><span class="sh-dot info"></span><div><div>${d.note ? esc(d.note) : r.deepAvailable ? '读取 S.M.A.R.T. 详细数据后可以看到剩余寿命、坏道和温度' : '无法读取这块硬盘的健康数据'}</div></div><span></span></div></div>` : ''}
      ${d.smart.length ? `<details class="dh-smart"><summary>S.M.A.R.T. 详细数据（${d.smart.length} 项）</summary>
        <table><tr><th>ID</th><th>项目</th><th>当前值</th><th>最差值</th><th>阈值</th><th>原始值</th></tr>
        ${d.smart.map((a) => `<tr class="${a.failing ? 'fail' : ''}"><td>${a.id.toString(16).toUpperCase().padStart(2, '0')}</td><td>${esc(a.name)}</td><td>${a.value}</td><td>${a.worst}</td><td>${a.thresh ?? ''}</td><td>${a.raw.toLocaleString('en-US')}</td></tr>`).join('')}</table></details>` : ''}
    </div>`;
  const tip = r.deepAvailable && !r.deepDone
    ? `<div class="sh-box" style="margin-bottom:12px"><div class="sh-row"><span class="sh-dot info"></span><div><div>当前只显示了 Windows 报告的基本状态</div>
        <div class="d">点「读取 S.M.A.R.T. 详细数据」可以查看固态硬盘的剩余寿命、机械硬盘的坏道、温度和通电时间（需要管理员权限，只读取不修改）。</div></div><span></span></div></div>`
    : r.macNote ? `<div class="sh-box" style="margin-bottom:12px"><div class="sh-row"><span class="sh-dot info"></span><div><div>macOS 只提供 S.M.A.R.T. 总体状态</div>
        <div class="d">剩余寿命、温度等详细数据需要安装 smartmontools 等第三方工具查看。</div></div><span></span></div></div>` : '';
  const nvErr = r.nvmeError ? `<div class="pr-note" style="margin-bottom:10px">读取 NVMe 健康日志失败，已改用 Windows 的可靠性数据：${esc(r.nvmeError)}</div>` : '';
  $('#diskResult').innerHTML = `<div class="sh-sum">${sum}<span>${esc(parts)}</span></div>${tip}${nvErr}${r.disks.map(card).join('')}`;
}

// ================= 打印机 =================
let prIfaces = null, prPrinters = [], prScanned = false, prLastPage = null;
const isIpv4 = (s) => /^(\d{1,3}\.){3}\d{1,3}$/.test(s) && s.split('.').every((x) => +x <= 255);

async function prEnter() {
  if (prIfaces) return;
  prIfaces = await api.prIfaces();
  $('#prIface').innerHTML = prIfaces.map((f, i) => `<option value="${i}">${esc(f.name)} · ${esc(f.address)}/${f.prefix}</option>`).join('')
    + '<option value="custom">自定义网段</option>';
  if (prIfaces.length) { $('#prIp').value = prIfaces[0].address; $('#prMask').value = prIfaces[0].netmask; } else $('#prIface').value = 'custom';
  prRangeInfo();
}
$('#prIface').onchange = () => {
  const f = prIfaces[$('#prIface').value];
  if (f) { $('#prIp').value = f.address; $('#prMask').value = f.netmask; } else $('#prIp').focus();
  prRangeInfo();
};
let prRangeSeq = 0;
async function prRangeInfo() {
  const ip = $('#prIp').value.trim(), mask = $('#prMask').value.trim();
  const seq = ++prRangeSeq;
  const r = ip && mask ? await api.prRange(ip, mask) : null;
  if (seq !== prRangeSeq) return null;
  $('#prIp').classList.toggle('bad', !!ip && !isIpv4(ip));
  $('#prMask').classList.toggle('bad', !!(r && r.error && /掩码/.test(r.error)));
  const el = $('#prRange');
  el.classList.toggle('err', !!(r && (r.error || r.tooLarge)));
  if (!r) el.textContent = '';
  else if (r.error) el.textContent = r.error;
  else el.textContent = `扫描范围 ${r.first} – ${r.last}（${r.network}/${r.prefix}，共 ${r.hosts} 个地址）` + (r.tooLarge ? '，地址太多，请缩小网段' : '');
  return r;
}
['#prIp', '#prMask'].forEach((s) => $(s).addEventListener('input', () => {
  const ip = $('#prIp').value.trim(), mask = $('#prMask').value.trim();
  const i = (prIfaces || []).findIndex((f) => f.address === ip && f.netmask === mask);
  $('#prIface').value = i >= 0 ? String(i) : 'custom';
  prRangeInfo();
}));
['#prIp', '#prMask'].forEach((s) => $(s).addEventListener('keydown', (e) => { if (e.key === 'Enter') scanPrinters(); }));
$('#btnPrScan').onclick = () => scanPrinters();

async function scanPrinters() {
  const r = await prRangeInfo();
  if (!r || r.error || r.tooLarge) { toast(r ? (r.error || '网段太大，请缩小子网掩码') : '请输入 IP 地址和子网掩码'); return; }
  busy(true, `正在扫描 ${r.first} – ${r.last}…`);
  busyProgress({ pct: 0, next: 3 });
  let res;
  try { res = await api.prScan($('#prIp').value.trim(), $('#prMask').value.trim()); } catch (e) { res = { error: e.message }; }
  busy(false);
  if (res.error) {
    if (res.permission) await modal({ title: '需要「本地网络」权限', body: `<div class="pr-note">${esc(res.error)}</div>`, ok: '', cancel: '好的' });
    else toast(res.error, 5000);
    return;
  }
  prPrinters = res.printers || []; prScanned = true;
  renderPrinters();
  toast(prPrinters.length ? `找到 ${prPrinters.length} 台打印机` : '这个网段里没有找到打印机');
}

function renderPrinters() {
  $('#prEmpty').hidden = prPrinters.length > 0;
  if (!prPrinters.length && prScanned) $('#prEmpty').lastElementChild.textContent = '没有找到打印机。请确认打印机已开机并和这台电脑在同一网段，或者换一个网段再试';
  const proto = (p) => [p.ports.includes(631) && 'IPP', p.ports.includes(9100) && 'RAW 9100', p.ports.includes(515) && 'LPD'].filter(Boolean).join(' / ');
  $('#prList').innerHTML = prPrinters.map((p) => `
    <div class="pr-card" data-id="${esc(p.id)}">
      ${icon('printer')}
      <div>
        <div class="n">${esc(p.name)}
          ${p.driverless ? '<span class="badge safe">支持免驱</span>' : ''}
          ${p.installed ? `<span class="badge sys">已添加：${esc(p.installed)}</span>` : ''}
          ${p.color === true ? '<span class="badge src">彩色</span>' : p.color === false ? '<span class="badge sys">黑白</span>' : ''}
          ${p.duplex ? '<span class="badge sys">双面</span>' : ''}
        </div>
        <div class="m"><span>IP <b>${esc(p.ip)}</b></span><span>协议 <b>${esc(proto(p))}</b></span>
          ${p.location ? `<span>位置 <b>${esc(p.location)}</b></span>` : ''}${p.pdl ? `<span>语言 <b>${esc(p.pdl)}</b></span>` : ''}</div>
      </div>
      <div class="act"><button class="btn ${p.installed ? 'ghost' : 'primary'} sm" data-add>${p.installed ? '再次添加' : '添加'}</button></div>
    </div>`).join('');
}
$('#prList').addEventListener('click', (e) => {
  const b = e.target.closest('[data-add]'); if (!b) return;
  const p = prPrinters.find((x) => x.id === b.closest('.pr-card').dataset.id);
  if (p) addPrinterFlow(p);
});

async function prFinish(p, r) {
  if (r.ok) {
    p.installed = r.name; renderPrinters();
    await modal({ title: '打印机已添加', ok: '', cancel: '好的', body: `<div class="kv"><span>打印机</span><b>${esc(r.name)}</b><span>地址</span><b>${esc(p.ip)}</b><span>方式</span><b>${esc(r.method || '')}</b></div>
      <div class="pr-note">现在可以在任意程序的打印对话框中选择这台打印机。</div>` });
    return true;
  }
  if (r.canceled) { toast('已取消'); return true; }
  if (r.error) { await modal({ title: '添加打印机失败', ok: '', cancel: '关闭', body: `<div class="log" style="padding:0">${esc(r.error)}</div>` }); return true; }
  return false;
}

async function addPrinterFlow(p) {
  const ok = await modal({ title: `添加打印机 ${p.name}`, okClass: 'primary', ok: '添加',
    body: `<div class="kv"><span>名称</span><b><input id="prName" class="search" style="width:100%" value="${esc(p.name)}" spellcheck="false"></b>
      <span>地址</span><b>${esc(p.ip)}</b><span>添加方式</span><b>${p.driverless ? '优先使用免驱方式（无需安装驱动）' : '使用匹配的驱动；电脑上没有时从驱动天空下载'}</b></div>
      ${p.installed ? `<div class="pr-note">这台打印机已经以「${esc(p.installed)}」添加过，再次添加会创建一个新的打印机。</div>` : ''}` });
  const name = ok ? ($('#prName').value.trim() || p.name) : null;
  closeModal();
  if (!ok) return;
  busy(true, '正在添加打印机…');
  const r = await api.prAdd(p.id, 'auto', name);
  busy(false);
  if (await prFinish(p, r)) return;
  if (r.needDriver) await driverFlow(p, name, r.reason);
}

// 缺少驱动：从驱动天空查找 → 用户确认 → 下载 → 再确认 → 运行安装 → 用新驱动添加；或改用已安装的驱动
async function driverFlow(p, name, reason) {
  busy(true, '正在驱动天空查找这台打印机的驱动…');
  const [found, choices] = await Promise.all([api.prFindDrivers(p.id), api.prDriverChoices(p.id)]);
  busy(false);
  const results = (found && found.results) || [];
  const anyFit = results.some((d) => d.entries.some((e) => e.fit > 0));
  let first = true;
  const drvHtml = results.map((d, i) => `
    <div class="pr-drv"><div class="h"><b>${esc(d.title)}</b><span class="os">${esc(d.size || '')}</span><button class="link" data-page="${esc(d.url)}">打开驱动页</button></div>
      ${d.entries.map((e, k) => {
        const checked = first && e.fit > 0 ? (first = false, 'checked') : '';
        return `<label class="${e.fit > 0 ? '' : 'unfit'}"><input type="radio" name="drv" value="${i}:${k}" ${checked}><span>${esc(e.file)}</span><span class="os">${esc(e.os || '')}</span></label>`;
      }).join('')}</div>`).join('');
  const pickHtml = choices.length ? `<div style="margin-top:14px"><label class="check"><input type="radio" name="drv" value="local" ${anyFit ? '' : 'checked'}>改用电脑上已安装的驱动</label>
      <select id="prPick" class="select pr-pick">${choices.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}${c.generic ? '（通用驱动）' : ''}</option>`).join('')}</select></div>` : '';
  const body = `<div class="pr-note">${esc(reason)}。${results.length
      ? (ENV.platform === 'win32' ? '下面是在驱动天空（www.drvsky.com）找到的驱动，选择一个下载安装：' : `驱动天空主要提供 Windows 驱动，下面的驱动大多不适用于 ${ENV.platform === 'linux' ? 'Linux' : 'macOS'}；建议改用已安装的通用驱动，或到打印机厂商官网下载 ${ENV.platform === 'linux' ? 'Linux' : 'macOS'} 驱动。`)
      : (found && found.error ? esc(found.error) : '在驱动天空没有找到这个型号的驱动。')}</div>${drvHtml}${pickHtml}`;
  if (!results.length && !choices.length) { await modal({ title: '没有找到驱动', body, ok: '', cancel: '关闭' }); return; }
  $('#mBody').onclick = (e) => { const b = e.target.closest('[data-page]'); if (b) api.prOpenPage(b.dataset.page); };
  if ($('#prPick')) $('#prPick').onchange = () => { $('input[name=drv][value=local]').checked = true; };
  const ok = await modal({ title: `为 ${p.name} 选择驱动`, body, okClass: 'primary', ok: '继续' });
  const sel = ok ? ($$('input[name=drv]').find((x) => x.checked) || {}).value : null;
  const local = $('#prPick') ? $('#prPick').value : null;
  $('#mBody').onclick = null;
  closeModal();
  if (!ok || !sel) { if (ok) toast('请选择一个驱动'); return; }
  if (sel === 'local') {
    busy(true, '正在添加打印机…');
    const r = await api.prAdd(p.id, local, name);
    busy(false);
    if (!(await prFinish(p, r))) toast('添加失败');
    return;
  }
  const [i, k] = sel.split(':').map(Number);
  const page = results[i], entry = page.entries[k];
  prLastPage = page.url;
  const before = await api.prDriverIds();
  busy(true, '正在从驱动天空获取下载地址…');
  busyProgress({ pct: 0, next: 5 });
  const dl = await api.prDownload(entry.down);
  busy(false);
  if (dl.canceled) return;
  if (dl.error) { await modal({ title: '下载驱动失败', ok: '', cancel: '关闭', body: `<div class="pr-note">${esc(dl.error)}</div><button class="btn ghost sm" id="prOpenPg">在浏览器中打开驱动页</button>` });
    return; }
  const sigOk = dl.signStatus === 'Valid';
  const sigTxt = dl.signStatus == null ? '' : sigOk ? `有效（${dl.signer || '未知签名者'}）` : dl.signStatus === 'NotSigned' ? '没有数字签名' : `无效（${dl.signStatus}）`;
  const run = await modal({ title: '运行驱动安装程序？', okClass: sigOk || dl.signStatus == null ? 'primary' : 'danger', ok: '运行安装程序',
    body: `<div class="kv"><span>驱动</span><b>${esc(page.title)}</b><span>文件</span><b>${esc(dl.name)}</b><span>大小</span><b>${fmt(dl.size)}</b>
      <span>来源</span><b>${esc(dl.source)}（驱动天空）</b>${sigTxt ? `<span>数字签名</span><b class="${sigOk ? 'ok' : 'err'}">${esc(sigTxt)}</b>` : ''}<span>SHA-256</span><b style="font-family:ui-monospace,Menlo,Consolas,monospace;font-size:11px">${esc(dl.sha256)}</b></div>
      <div class="pr-note">${sigOk || dl.signStatus == null ? '' : '<b style="color:var(--danger)">这个安装包没有有效的数字签名，请确认来源可信后再运行。</b><br>'}安装程序可能会请求管理员权限。${/\.zip$/i.test(dl.name) ? '压缩包会被解压，其中的打印机驱动会加入系统驱动库。' : '请在安装向导中完成驱动安装（如果向导要求连接打印机，可以选择只安装驱动），完成后 AiTools 会继续添加打印机。'}</div>` });
  closeModal();
  if (!run) return;
  const isZip = /\.zip$/i.test(dl.name);
  busy(true, isZip ? '正在安装驱动…' : '请在驱动安装向导中完成安装…');
  if (!isZip) {
    $('#busyBtns').hidden = false;
    $('#busyDone').disabled = false;
    $('#busyDone').onclick = () => { $('#busyDone').disabled = true; $('#busyText').textContent = '正在检查驱动…'; api.prInstallControl('done'); };
    $('#busyStop').onclick = () => api.prInstallControl('cancel');
  }
  // 等安装程序（以及它启动的所有子进程）结束、驱动登记到系统后才继续
  const after = await api.prInstall(p.id, before);
  $('#busyBtns').hidden = true;
  if (after.canceled || after.error) { busy(false); if (after.error) toast('安装程序运行失败：' + after.error, 6000); else toast('已取消'); return; }
  if (after.driver) {
    busyProgress({ pct: 90, next: 99, text: `正在使用「${after.driverName || after.driver}」添加打印机…` });
    const r = await api.prAdd(p.id, after.driver, name);
    busy(false);
    if (await prFinish(p, r)) return;
  }
  busy(false);
  // 没能自动识别：让用户从驱动列表里选
  const list = await api.prDriverChoices(p.id);
  const fresh = new Set(after.fresh || []);
  const all = [...list.filter((c) => fresh.has(c.id)), ...list.filter((c) => !fresh.has(c.id))];
  if (!all.length) { await modal({ title: '没有找到新安装的驱动', ok: '', cancel: '关闭', body: '<div class="pr-note">安装程序结束了，但没有找到匹配这台打印机的驱动。如果安装向导还没有完成，请完成后重新点击「添加」。</div>' }); return; }
  const ok2 = await modal({ title: '选择要使用的驱动', okClass: 'primary', ok: '添加打印机',
    body: `<div class="pr-note">没能自动确定新安装的驱动名称，请选择这台打印机使用的驱动：</div><select id="prPick" class="select pr-pick">${all.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}${fresh.has(c.id) ? '（新安装）' : ''}</option>`).join('')}</select>` });
  const drv = ok2 ? $('#prPick').value : null;
  closeModal();
  if (!drv) return;
  busy(true, '正在添加打印机…');
  const r = await api.prAdd(p.id, drv, name);
  busy(false);
  if (!(await prFinish(p, r))) toast('添加失败');
}
document.addEventListener('click', (e) => {
  if (e.target.id === 'prOpenPg' && prLastPage) api.prOpenPage(prLastPage);
});

// ---------------- 共享打印机修复（Windows） ----------------
let shMeta = null, shLast = null;
document.querySelector('#prMode').addEventListener('click', (e) => {
  const b = e.target.closest('.chip'); if (!b) return;
  document.querySelectorAll('#prMode .chip').forEach((c) => c.classList.toggle('active', c === b));
  $('#prNet').hidden = b.dataset.m !== 'net';
  $('#prShare').hidden = b.dataset.m !== 'share';
  if (b.dataset.m === 'share') shEnter();
});
const shHasShare = (s) => /^\s*(?:smb:)?[\\/]{0,2}[A-Za-z0-9._-]+[\\/][^\\/]/.test(s);
async function shEnter() {
  if (shMeta) return;
  shMeta = await api.prsMeta();
  $('#shCode').innerHTML += shMeta.errors.map((e) => `<option value="${esc(e.code)}">${esc(e.title)}</option>`).join('');
  if (!shMeta.supported) {
    ['#shTarget', '#shCode', '#btnShCheck'].forEach((s) => ($(s).disabled = true));
    $('#shHint').textContent = '';
    $('#shEmpty').lastElementChild.textContent = '共享打印机修复用于 Windows 电脑之间共享的打印机，只能在 Windows 上使用';
  }
}
$('#shTarget').addEventListener('input', () => { $('#btnShConnect').hidden = !shHasShare($('#shTarget').value); });
$('#shTarget').addEventListener('keydown', (e) => { if (e.key === 'Enter') shCheck(); });
$('#btnShCheck').onclick = () => shCheck();
$('#btnShConnect').onclick = () => shConnect($('#shTarget').value.trim());

async function shCheck() {
  const target = $('#shTarget').value.trim();
  busy(true, target ? '正在检测这台电脑和主机…' : '正在检测这台电脑…');
  let r;
  try { r = await api.prsDiagnose(target, $('#shCode').value); } catch (e) { r = { error: e.message }; }
  busy(false);
  if (r.unsupported) { toast('共享打印机修复只能在 Windows 上使用'); return; }
  if (r.error) { toast(r.error, 5000); return; }
  shLast = r; shRender();
}

function shRender() {
  const r = shLast;
  const sharePath = (p) => `\\\\${r.host}\\${p.shareName || p.name}`;
  const connected = new Set(r.connections.map((c) => c.name.toLowerCase()));
  const rows = r.checks.map((c, i) => `
    <div class="sh-row"><span class="sh-dot ${c.status}"></span>
      <div><div>${esc(c.title)}</div>${c.detail ? `<div class="d">${esc(c.detail)}</div>` : ''}</div>
      <div class="act">${c.openHost ? '<button class="btn sm" data-openhost>打开主机</button>' : ''}${c.reconnect ? `<button class="btn sm" data-reconnect="${i}">重新连接</button>` : ''}</div>
    </div>`).join('');
  const fixRow = (f) => `
    <label class="sh-row"><input type="checkbox" data-fix="${esc(f.id)}" ${f.recommended ? 'checked' : ''}>
      <div><div class="n">${esc(f.title)}${f.admin ? '<span class="badge sys">需要管理员</span>' : ''}${f.risk ? '<span class="badge caution">降低安全性</span>' : ''}</div>
        <div class="d">${esc(f.desc)}</div>${f.risk ? `<div class="risk">${esc(f.risk)}</div>` : ''}</div><span></span>
    </label>`;
  const rec = r.fixes.filter((f) => f.recommended), other = r.fixes.filter((f) => !f.recommended);
  const hp = r.hostPrinters || [];
  $('#shEmpty').hidden = true;
  $('#shResult').hidden = false;
  $('#shResult').innerHTML = `
    <div class="sh-sum">${r.problems ? `<b class="bad">发现 ${r.problems} 个问题</b>` : '<b>没有发现问题</b>'}<span>${esc(r.os)}</span></div>
    <div class="sh-box">${rows}</div>
    ${hp.length ? `<div class="sh-sec">主机 ${esc(r.host)} 上共享的打印机</div>
      <div class="sh-box">${hp.map((p) => `
        <div class="sh-row"><span class="sh-dot ${/Offline|Error/i.test(p.status) ? 'warn' : 'ok'}"></span>
          <div><div>${esc(sharePath(p))}</div><div class="d">${esc(p.name)}${p.driver ? ' · 驱动 ' + esc(p.driver) : ''}</div></div>
          <div class="act">${connected.has(sharePath(p).toLowerCase()) ? '<span class="badge sys">已连接</span>' : `<button class="btn primary sm" data-connect="${esc(sharePath(p))}">连接</button>`}</div>
        </div>`).join('')}</div>` : ''}
    ${r.fixes.length ? `<div class="sh-sec">${rec.length ? '建议的修复' : '可以尝试的修复'}<button id="btnShFix" class="btn primary sm">修复所选</button></div>
      <div class="sh-box">${(rec.length ? rec : other).map(fixRow).join('')}</div>
      ${rec.length && other.length ? `<div class="sh-sec">其他可选修复</div><div class="sh-box">${other.map(fixRow).join('')}</div>` : ''}` : ''}`;
  shFixCount();
}
function shFixCount() {
  const b = $('#btnShFix'); if (!b) return;
  const n = document.querySelectorAll('#shResult [data-fix]:checked').length;
  b.textContent = n ? `修复所选（${n}）` : '修复所选'; b.disabled = !n;
}
$('#shResult').addEventListener('change', (e) => { if (e.target.matches('[data-fix]')) shFixCount(); });
$('#shResult').addEventListener('click', (e) => {
  const t = e.target;
  if (t.id === 'btnShFix') return shRepair();
  if (t.matches('[data-openhost]')) return shOpenHost();
  if (t.matches('[data-connect]')) return shConnect(t.dataset.connect);
  if (t.matches('[data-reconnect]')) return shConnect(shLast.checks[+t.dataset.reconnect].reconnect, true);
});

async function shOpenHost() {
  const r = await api.prsOpenHost(shLast && shLast.host ? shLast.host : $('#shTarget').value.trim());
  if (r.error) { toast(r.error); return; }
  await modal({ title: '登录主机', ok: '', cancel: '好的', body: `<div class="pr-note">已在资源管理器中打开主机。如果弹出登录窗口，请输入<b>主机上</b>的用户名和密码，并勾选「记住我的凭据」。能看到主机的共享后，回到这里重新检测。</div>` });
}

async function shRepair() {
  const ids = [...document.querySelectorAll('#shResult [data-fix]:checked')].map((x) => x.dataset.fix);
  const fixes = shLast.fixes.filter((f) => ids.includes(f.id));
  if (!fixes.length) return;
  const risky = fixes.filter((f) => f.risk);
  const ok = await modal({ title: `执行 ${fixes.length} 项修复`, okClass: 'primary', ok: '开始修复',
    body: `<div class="pr-note">${fixes.map((f) => '· ' + esc(f.title)).join('<br>')}</div>
      ${risky.length ? `<div class="pr-note" style="color:var(--warn)">${risky.map((f) => `「${esc(f.title)}」${esc(f.risk)}`).join('<br>')}</div>` : ''}
      ${fixes.some((f) => f.admin) ? '<div class="pr-note">需要管理员权限，接下来会弹出「用户账户控制」窗口，请点「是」。</div>' : ''}` });
  if (!ok) return;
  closeModal();
  busy(true, '正在修复…');
  let r;
  try { r = await api.prsRepair(ids); } catch (e) { r = { error: e.message }; }
  busy(false);
  if (r.canceled && !(r.done || []).length) { toast('已取消'); return; }
  const title = (id) => (shLast.fixes.find((f) => f.id === id) || { title: id }).title;
  const failed = Object.entries(r.failed || {});
  const done = r.done || [];
  const path = $('#shTarget').value.trim();
  const again = await modal({ title: r.error ? '修复失败' : failed.length ? '部分修复没有完成' : '修复完成',
    okClass: 'primary', ok: shHasShare(path) && done.length ? '连接打印机' : '', cancel: '好的',
    body: `${done.length ? `<div class="pr-note">已完成：${done.map((id) => esc(title(id))).join('、')}</div>` : ''}
      ${failed.map(([id, m]) => `<div class="pr-note" style="color:var(--danger)">${esc(id === 'restart' ? '重启打印服务' : title(id))}：${esc(m)}</div>`).join('')}
      ${r.error ? `<div class="pr-note" style="color:var(--danger)">${esc(r.error)}</div>` : ''}
      ${done.includes('guest') ? '<div class="pr-note">来宾访问的设置可能需要重启电脑后才生效。</div>' : ''}
      <div class="pr-note">关闭这个窗口后会重新检测。</div>` });
  if (again) { closeModal(); await shConnect(path); return; }
  shCheck();
}

// 连接共享打印机；reconnect：先删除已有的连接
async function shConnect(path, reconnect = false) {
  if (!path) return;
  busy(true, `正在连接 ${path}…（可能会弹出安装驱动的确认窗口）`);
  let r;
  try { r = await (reconnect ? api.prsReconnect(path) : api.prsConnect(path)); } catch (e) { r = { error: e.message }; }
  busy(false);
  if (r.ok) {
    await modal({ title: '共享打印机已连接', ok: '', cancel: '好的', body: `<div class="kv"><span>打印机</span><b>${esc(r.name)}</b></div><div class="pr-note">现在可以在任意程序的打印对话框中选择这台打印机。</div>` });
    if (shLast) shCheck();
    return;
  }
  if (r.error == null) return;
  const known = r.code && shMeta && shMeta.errors.some((e) => e.code === r.code);
  const fix = await modal({ title: '连接共享打印机失败', okClass: 'primary', ok: '检测并修复', cancel: '关闭',
    body: `<div class="kv"><span>打印机</span><b>${esc(path)}</b>${r.code ? `<span>错误代码</span><b>${esc(r.code)}</b>` : ''}</div>
      ${r.why ? `<div class="pr-note">${esc(r.why)}</div>` : ''}<div class="log" style="padding:0">${esc(r.error)}</div>` });
  if (!fix) return;
  closeModal();
  if (!reconnect || !$('#shTarget').value.trim()) $('#shTarget').value = path;
  $('#btnShConnect').hidden = !shHasShare($('#shTarget').value);
  $('#shCode').value = known ? r.code : '';
  shCheck();
}

// ================= 系统修复（Windows） =================
let fixMeta = null, fixLast = null;
async function fixEnter() {
  if (fixMeta) return;
  fixMeta = await api.fixMeta();
  $('#fixIssue').innerHTML += fixMeta.issues.map((x) => `<option value="${esc(x.id)}">${esc(x.title)}</option>`).join('');
  if (!fixMeta.supported) {
    $('#fixIssue').disabled = true; $('#btnFixCheck').disabled = true;
    $('#fixEmpty').lastElementChild.textContent = '系统修复用于 Windows，只能在 Windows 上使用';
  }
}
$('#btnFixCheck').onclick = () => fixCheck();
$('#fixMode').addEventListener('click', (e) => {
  const b = e.target.closest('.chip'); if (!b) return;
  $$('#fixMode .chip').forEach((c) => c.classList.toggle('active', c === b));
  $('#fixCommon').hidden = b.dataset.m !== 'common';
  $('#fixBsod').hidden = b.dataset.m !== 'bsod';
  if (fixMeta && !fixMeta.supported) {
    $('#btnBsodCheck').disabled = true;
    $('#bsodEmpty').lastElementChild.textContent = '蓝屏诊断只能在 Windows 上使用';
  }
});

async function fixCheck() {
  busy(true, '正在检测系统…');
  let r;
  try { r = await api.fixDiagnose($('#fixIssue').value); } catch (e) { r = { error: e.message }; }
  busy(false);
  if (r.unsupported) { toast('系统修复只能在 Windows 上使用'); return; }
  if (r.error) { toast(r.error, 5000); return; }
  fixLast = r; fixRender();
}

function fixRender() {
  const r = fixLast;
  const fixRow = (f) => `
    <label class="sh-row"><input type="checkbox" data-fix="${esc(f.id)}" ${f.recommended ? 'checked' : ''}>
      <div><div class="n">${esc(f.title)}${f.admin ? '<span class="badge sys">需要管理员</span>' : ''}${f.slow ? '<span class="badge sys">耗时较长</span>' : ''}${f.reboot ? '<span class="badge sys">重启后生效</span>' : ''}${f.risk ? '<span class="badge caution">请注意</span>' : ''}</div>
        <div class="d">${esc(f.desc)}</div>${f.risk ? `<div class="risk">${esc(f.risk)}</div>` : ''}</div><span></span>
    </label>`;
  const rec = r.fixes.filter((f) => f.recommended), other = r.fixes.filter((f) => !f.recommended);
  $('#fixEmpty').hidden = true;
  $('#fixResult').hidden = false;
  $('#fixResult').innerHTML = `
    <div class="sh-sum">${r.problems ? `<b class="bad">发现 ${r.problems} 个问题</b>` : '<b>没有发现问题</b>'}<span>${esc(r.os)}</span></div>
    <div class="sh-box">${r.checks.map((c) => `
      <div class="sh-row"><span class="sh-dot ${c.status}"></span>
        <div><div>${esc(c.title)}</div>${c.detail ? `<div class="d" style="white-space:pre-line">${esc(c.detail)}</div>` : ''}</div><span></span>
      </div>`).join('')}</div>
    <div class="sh-sec">${rec.length ? '建议的修复' : '可以尝试的修复'}<button id="btnFixRun" class="btn primary sm">修复所选</button></div>
    <div class="sh-box">${(rec.length ? rec : other).map(fixRow).join('')}</div>
    ${rec.length && other.length ? `<div class="sh-sec">其他可选修复</div><div class="sh-box">${other.map(fixRow).join('')}</div>` : ''}`;
  fixCount();
}
function fixCount() {
  const n = $$('#fixResult [data-fix]:checked').length;
  const b = $('#btnFixRun'); if (!b) return;
  b.textContent = n ? `修复所选（${n}）` : '修复所选'; b.disabled = !n;
}
$('#fixResult').addEventListener('change', (e) => { if (e.target.matches('[data-fix]')) fixCount(); });
$('#fixResult').addEventListener('click', (e) => { if (e.target.id === 'btnFixRun') fixRepair(); });

let fixSource = 'common';
async function fixRepair(source = 'common') {
  fixSource = source;
  const box = source === 'bsod' ? '#bsodResult' : '#fixResult';
  const all = source === 'bsod' ? bsodLast.fixes : fixLast.fixes;
  const ids = $$(box + ' [data-fix]:checked').map((x) => x.dataset.fix);
  const fixes = all.filter((f) => ids.includes(f.id));
  if (!fixes.length) return;
  const risky = fixes.filter((f) => f.risk), slow = fixes.filter((f) => f.slow);
  const ok = await modal({ title: `执行 ${fixes.length} 项修复`, okClass: 'primary', ok: '开始修复',
    body: `<div class="pr-note">${fixes.map((f) => '· ' + esc(f.title)).join('<br>')}</div>
      ${risky.length ? `<div class="pr-note" style="color:var(--warn)">${risky.map((f) => `「${esc(f.title)}」${esc(f.risk)}`).join('<br>')}</div>` : ''}
      ${slow.length ? `<div class="pr-note">${slow.map((f) => esc(f.title)).join('、')}需要较长时间，期间请不要关机。</div>` : ''}
      ${fixes.some((f) => f.admin) ? '<div class="pr-note">需要管理员权限，接下来会弹出「用户账户控制」窗口，请点「是」。</div>' : ''}` });
  if (!ok) return;
  closeModal();
  busy(true, '正在修复…');
  let r;
  try { r = await api.fixRepair(ids); } catch (e) { r = { error: e.message, done: [], failed: {} }; }
  busy(false);
  const title = (id) => (all.find((f) => f.id === id) || { title: id }).title;
  const done = r.done || [], failed = Object.entries(r.failed || {});
  const skipped = r.canceled ? fixes.filter((f) => f.admin && !done.includes(f.id)).map((f) => f.title) : [];
  const reboot = fixes.some((f) => f.reboot && done.includes(f.id)) || done.includes('dism') || done.includes('sfc');
  const memNote = done.includes('memDiag') ? '<div class="pr-note">已打开 Windows 内存诊断，请在它的窗口中选择「立即重新启动并检查问题」。</div>' : '';
  await modal({ title: r.error ? '修复失败' : failed.length || skipped.length ? '部分修复没有完成' : '修复完成', ok: '', cancel: '好的',
    body: `${done.length ? `<div class="pr-note">已完成：${done.map((id) => esc(title(id))).join('、')}</div>` : ''}
      ${failed.map(([id, m]) => `<div class="pr-note" style="color:var(--danger)">${esc(title(id))}：${esc(m)}</div>`).join('')}
      ${skipped.length ? `<div class="pr-note" style="color:var(--warn)">没有获得管理员权限，这些修复没有执行：${skipped.map(esc).join('、')}</div>` : ''}
      ${r.error ? `<div class="pr-note" style="color:var(--danger)">${esc(r.error)}</div>` : ''}
      ${done.includes('storeInstall') ? '<div class="pr-note">应用商店正在后台安装，完成后会有系统通知。</div>' : ''}
      ${done.includes('sfc') ? '<div class="pr-note">系统文件检查的详细结果记录在 C:\\Windows\\Logs\\CBS\\CBS.log。</div>' : ''}
      ${reboot ? '<div class="pr-note">建议重启电脑，让修复完全生效。</div>' : ''}
      ${memNote}
      <div class="pr-note">关闭这个窗口后会重新检测。</div>` });
  if (fixSource === 'bsod') bsodCheck(); else fixCheck();
}

// ---------------- 蓝屏诊断 ----------------
let bsodLast = null;
const fmtTime = (s) => new Date(s).toLocaleString('zh-CN', { hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
$('#btnBsodCheck').onclick = () => bsodCheck();
$('#btnBsodDeep').onclick = () => bsodDeep();
$('#btnBsodExport').onclick = () => bsodExport();

async function bsodCheck() {
  busy(true, '正在读取蓝屏记录和系统日志…');
  let r;
  try { r = await api.bsodDiagnose(); } catch (e) { r = { error: e.message }; }
  busy(false);
  if (r.unsupported) { toast('蓝屏诊断只能在 Windows 上使用'); return; }
  if (r.error) { toast(r.error, 5000); return; }
  bsodLast = r; bsodRender();
}

function bsodRender() {
  const r = bsodLast;
  const hasDumps = r.dumps > 0 || r.minidumpDenied || r.crashes.some((c) => c.dump);
  $('#btnBsodDeep').hidden = !r.count || !hasDumps;
  $('#btnBsodDeep').textContent = r.deep.available ? (r.deep.analyzed ? '重新深度分析' : '深度分析') : '安装 WinDbg 以深度分析';
  $('#btnBsodExport').hidden = !hasDumps;
  const fixRow = (f) => `
    <label class="sh-row"><input type="checkbox" data-fix="${esc(f.id)}" ${f.recommended ? 'checked' : ''}>
      <div><div class="n">${esc(f.title)}${f.admin ? '<span class="badge sys">需要管理员</span>' : ''}${f.slow ? '<span class="badge sys">耗时较长</span>' : ''}${f.reboot ? '<span class="badge sys">重启后生效</span>' : ''}</div>
        <div class="d">${esc(f.desc)}</div></div><span></span>
    </label>`;
  const crashRow = (c) => `
    <div class="sh-row"><span class="sh-dot fail"></span>
      <div><div>${esc(fmtTime(c.time))}　<span class="bsod-code">${esc(c.code)}</span>　${esc(c.name)}</div>
        <div class="d">${esc(c.cause)}</div>
        ${c.driver ? `<div class="bsod-drv">导致蓝屏的驱动：${esc(c.driver.name)}（${esc(c.driver.who)}）${c.driver.process ? `　进程：${esc(c.driver.process)}` : ''}</div>` : ''}
        ${c.dump ? `<div class="d">转储文件：${esc(c.dump)}</div>` : ''}</div><span></span>
    </div>`;
  const deepTip = r.count && hasDumps && !r.deep.analyzed
    ? `<div class="sh-row"><span class="sh-dot info"></span><div><div>${r.deep.available ? '可以用「深度分析」找出导致蓝屏的驱动' : '安装 WinDbg 后可以找出导致蓝屏的具体驱动'}</div>
        <div class="d">${r.deep.available ? '会以管理员身份分析最近 5 个蓝屏转储文件。第一次分析需要从微软下载符号文件，可能需要几分钟。' : 'WinDbg 是微软官方的免费调试工具，可以在 Microsoft Store 安装。安装后回到这里点「深度分析」。'}</div></div><span></span></div>` : '';
  $('#bsodEmpty').hidden = true;
  $('#bsodResult').hidden = false;
  $('#bsodResult').innerHTML = `
    <div class="sh-sum">${r.count ? `<b class="bad">最近 60 天蓝屏 ${r.count} 次</b><span>最近一次 ${esc(fmtTime(r.crashes[0].time))}</span>` : `<b>最近 60 天没有蓝屏记录</b>`}<span>${esc(r.os)}</span></div>
    ${r.count ? `<div class="sh-box">${r.crashes.slice(0, 20).map(crashRow).join('')}${deepTip}</div>` : ''}
    ${r.checks.length ? `<div class="sh-sec">其他检查</div><div class="sh-box">${r.checks.map((c) => `
      <div class="sh-row"><span class="sh-dot ${c.status}"></span><div><div>${esc(c.title)}</div>${c.detail ? `<div class="d" style="white-space:pre-line">${esc(c.detail)}</div>` : ''}</div><span></span></div>`).join('')}</div>` : ''}
    ${r.advice.length ? `<div class="sh-sec">可能的原因和建议</div><div class="sh-box">${r.advice.map((a, i) => `
      <div class="sh-row bsod-adv"><span class="sh-dot ${i ? 'info' : 'warn'}"></span><div><div>${esc(a.title)}</div><ul>${a.items.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div><span></span></div>`).join('')}</div>` : ''}
    ${r.fixes.length ? `<div class="sh-sec">${r.fixes.some((f) => f.recommended) ? '建议的检查和修复' : '可以尝试的检查和修复'}<button id="btnBsodFix" class="btn primary sm">执行所选</button></div>
      <div class="sh-box">${r.fixes.map(fixRow).join('')}</div>` : ''}`;
  bsodFixCount();
}
function bsodFixCount() {
  const b = $('#btnBsodFix'); if (!b) return;
  const n = $$('#bsodResult [data-fix]:checked').length;
  b.textContent = n ? `执行所选（${n}）` : '执行所选'; b.disabled = !n;
}
$('#bsodResult').addEventListener('change', (e) => { if (e.target.matches('[data-fix]')) bsodFixCount(); });
$('#bsodResult').addEventListener('click', (e) => { if (e.target.id === 'btnBsodFix') fixRepair('bsod'); });

async function bsodDeep() {
  if (!bsodLast.deep.available) { api.bsodGetWinDbg(); toast('已打开 Microsoft Store 中的 WinDbg，安装后重新诊断', 5000); return; }
  const ok = await modal({ title: '深度分析蓝屏文件', okClass: 'primary', ok: '开始分析',
    body: `<div class="pr-note">用 WinDbg 分析最近 5 个蓝屏转储文件，找出导致蓝屏的驱动。</div>
      <div class="pr-note">转储文件只有管理员可以读取，接下来会弹出「用户账户控制」窗口，请点「是」。第一次分析需要从微软服务器下载符号文件，可能需要几分钟。</div>` });
  if (!ok) return;
  closeModal();
  busy(true, '正在分析蓝屏转储文件…（第一次需要下载符号文件，可能需要几分钟）');
  let r;
  try { r = await api.bsodDeep(); } catch (e) { r = { error: e.message }; }
  busy(false);
  if (r.canceled) { toast('已取消'); return; }
  if (r.error) { await modal({ title: '深度分析失败', ok: '', cancel: '关闭', body: `<div class="pr-note">${esc(r.error)}</div>` }); return; }
  bsodLast = r; bsodRender();
  const found = r.crashes.filter((c) => c.driver).map((c) => c.driver.name);
  toast(found.length ? `分析了 ${r.analyzedNow} 个转储文件，找到的驱动：${[...new Set(found)].join('、')}` : `分析了 ${r.analyzedNow} 个转储文件，没有定位到具体驱动`, 6000);
}

async function bsodExport() {
  busy(true, '正在导出蓝屏文件…');
  let r;
  try { r = await api.bsodExport(bsodLast); } catch (e) { r = { error: e.message }; }
  busy(false);
  if (r.canceled) { toast('已取消'); return; }
  if (r.error) { toast(r.error, 5000); return; }
  toast(`已导出 ${r.copied} 个转储文件和诊断结果到桌面`, 5000);
}

// ================= 检查更新 =================
let updateInfo = null;

// 极简 Markdown 渲染（先转义，再处理标题、列表、粗体、代码、链接）
function mdToHtml(md) {
  const inline = (t) => esc(t)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/\[([^\]]+)\]\((https:\/\/[^)\s]+)\)/g, (_m, t, u) => `<a data-href="${u}">${t}</a>`);
  let html = '', inList = false;
  for (const raw of md.replace(/\r/g, '').split('\n')) {
    const line = raw.trimEnd();
    if (/^\s*\|/.test(line) || /^\s*<!--/.test(line)) continue; // 跳过表格和注释
    const li = line.match(/^\s*(?:[-*]|\d+\.)\s+(.*)$/);
    if (li) { if (!inList) { html += '<ul>'; inList = true; } html += `<li>${inline(li[1])}</li>`; continue; }
    if (inList) { html += '</ul>'; inList = false; }
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    if (h) html += h[1].length <= 2 ? `<h3>${inline(h[2])}</h3>` : `<h4>${inline(h[2])}</h4>`;
    else if (line.trim()) html += `<p>${inline(line)}</p>`;
  }
  if (inList) html += '</ul>';
  return html || '<p style="color:var(--dim)">这个版本没有填写更新日志。</p>';
}

async function checkUpdate(manual) {
  const btn = $('#btnUpdate');
  btn.disabled = true; btn.textContent = '检查中…';
  const info = await api.checkUpdate();
  btn.disabled = false; btn.textContent = '检查更新';
  if (info.error) { if (manual) toast('检查更新失败：' + info.error, 4000); return; }
  if (!info.hasUpdate) { if (manual) toast(`已是最新版本 v${info.current}`); return; }
  const isNew = !updateInfo || updateInfo.latest !== info.latest;
  updateInfo = info;
  $('#updPillText').textContent = `新版本 v${info.latest}`;
  // 窗口隐藏在托盘时（后台检查），用系统通知提示一次
  if (document.hidden && isNew) api.trayNotify(`AiTools 有新版本 v${info.latest}`, '点击打开 AiTools 查看更新内容并更新。');
  if (document.hidden) { $('#updPill').hidden = false; return; } // 打开窗口后点左下角「新版本」即可更新
  showUpdateDialog();
}

async function showUpdateDialog() {
  const info = updateInfo;
  if (!info || !$('#modal').hidden || !$('#prog').hidden) return; // 其它弹窗打开时不打断
  $('#updPill').hidden = true;
  const date = info.publishedAt ? new Date(info.publishedAt).toLocaleDateString('zh-CN') : '';
  const tip = info.hot
    ? `这是一次<b>快速更新</b>：只需下载 ${fmt(info.assetSize)}，不用重新安装，下载后应用会自动重启。`
    : info.canAutoInstall
    ? `点击「立即更新」将自动下载 <code>${esc(info.assetName)}</code>（${fmt(info.assetSize)}），下载完成后自动安装并重新打开，安装过程会显示进度。`
    : `暂时无法自动安装：${esc(info.blocker || '未知原因')}。点击「前往下载」在浏览器中下载新版本。`;
  $('#mTitle').textContent = `发现新版本 v${info.latest}`;
  const mirrorNote = !info.mirror ? '' : `<p class="upd-tip" style="margin-top:0">${info.source === 'auto' ? '连不上 GitHub，已改用镜像站' : '正在使用镜像站'} <b>${esc(info.mirror)}</b> 检查和下载更新（可在「设置」的「更新源」中更改）。</p>`;
  $('#mBody').innerHTML = `${mirrorNote}<div class="upd-head"><span>当前 <b>v${esc(info.current)}</b></span><span class="arrow">→</span><span>最新 <b>v${esc(info.latest)}</b></span>${date ? `<span>发布于 ${esc(date)}</span>` : ''}</div>
    <div style="font-weight:600;margin-bottom:6px">更新日志</div>
    <div class="notes">${mdToHtml(info.notes || '')}</div>
    <p class="upd-tip">${tip}</p>
    <div id="updDl" hidden>
      <div class="prog-top"><span id="updPct" class="prog-pct">0%</span><span id="updSpeed" class="prog-count"></span></div>
      <div class="bar-track"><div id="updBar" class="bar-fill"></div></div>
      <div class="prog-stats"><span id="updBytes"></span><span id="updState"></span></div>
    </div>`;
  $('#mExtra').innerHTML = '';
  const ok = $('#mOk'), cancel = $('#mCancel');
  ok.hidden = false; ok.disabled = false; ok.className = 'btn primary';
  ok.textContent = info.canAutoInstall ? '立即更新' : '前往下载';
  cancel.disabled = false; cancel.textContent = '稍后';
  $('#modal').hidden = false;

  let downloading = false;
  const finish = () => { $('#modal').hidden = true; $('#updPill').hidden = false; };
  cancel.onclick = async () => {
    if (downloading) { await api.cancelUpdate(); return; } // 下载循环会收到取消结果并收尾
    finish();
  };
  ok.onclick = async () => {
    if (!info.canAutoInstall) { await api.openUpdateUrl(info.manualUrl); toast('已在浏览器中打开下载', 3000); finish(); return; }
    // 1. 下载
    downloading = true;
    $('.upd-tip', $('#mBody')).hidden = true;
    $('#updDl').hidden = false; $('#updBar').classList.remove('done');
    ok.disabled = true; ok.textContent = '正在下载…'; cancel.textContent = '取消下载';
    const r = await api.downloadUpdate();
    downloading = false;
    if (r.canceled) { toast('已取消下载'); finish(); return; }
    if (r.error) {
      $('#updState').textContent = r.error; $('#updState').style.color = 'var(--danger)';
      ok.disabled = false; ok.textContent = '前往下载'; cancel.textContent = '关闭';
      ok.onclick = async () => { await api.openUpdateUrl(info.manualUrl); finish(); };
      return;
    }
    // 2. 安装：解压或复制新版本（显示进度）→ 退出并替换 → 自动打开新版本
    $('#updBar').classList.add('done');
    $('#updPct').textContent = '100%'; $('#updSpeed').textContent = '';
    $('#updState').style.color = ''; $('#updState').textContent = (info.hot ? '下载完成，已通过签名和 SHA-256 校验' : r.verified ? '下载完成，已通过 SHA-256 校验' : '下载完成') + (r.mirror ? `（通过镜像站 ${r.mirror} 下载）` : '');
    ok.textContent = '正在安装…'; cancel.disabled = true;
    await new Promise((res) => setTimeout(res, 600));
    $('#mTitle').textContent = info.hot ? `正在更新到 v${info.latest}…` : `正在安装 v${info.latest}…`;
    $('#updBar').classList.remove('done'); $('#updBar').style.width = '0%';
    $('#updPct').textContent = '0%'; $('#updBytes').textContent = '正在准备安装…'; $('#updState').textContent = '';
    const ins = await api.installUpdate();
    if (ins.error) {
      $('#updState').textContent = '安装失败：' + ins.error; $('#updState').style.color = 'var(--danger)';
      ok.disabled = false; ok.textContent = '前往下载'; cancel.disabled = false; cancel.textContent = '关闭';
      ok.onclick = async () => { await api.openUpdateUrl(info.manualUrl); finish(); };
      return;
    }
    $('#updBar').classList.add('done'); $('#updBar').style.width = '100%'; $('#updPct').textContent = '100%';
    $('#mTitle').textContent = '正在重新启动…';
    ok.textContent = '正在重新启动…';
    $('#updBytes').textContent = ins.external ? '安装程序会显示安装进度' : '新版本已准备好';
    $('#updState').textContent = ins.external ? '应用即将退出，安装完成后会自动打开新版本' : '应用即将退出并自动打开新版本';
  };
}

// 上次更新的结果：新版本启动后提示「已更新」；没装上时说明原因并给出手动下载
async function showUpdateResult() {
  const r = await api.updateResult();
  if (!r) return;
  if (r.ok) { toast(r.hot ? `已快速更新到 v${r.version}` : `已更新到 v${r.version}`, 4000); return; }
  if (!$('#modal').hidden) { toast('更新没有完成：' + r.error, 6000); return; }
  $('#mTitle').textContent = `更新到 v${r.to} 没有完成`;
  $('#mBody').innerHTML = `<p>${esc(r.error)}</p><p style="color:var(--dim)">当前是 v${esc(r.current || r.from)}。可以稍后在「设置」里点「检查更新」重试，或在浏览器中下载新版本手动安装。</p>`;
  $('#mExtra').innerHTML = '';
  const ok = $('#mOk'), cancel = $('#mCancel');
  ok.hidden = false; ok.disabled = false; ok.className = 'btn primary'; ok.textContent = '前往下载';
  cancel.disabled = false; cancel.textContent = '关闭';
  $('#modal').hidden = false;
  ok.onclick = async () => { await api.openUpdateUrl(r.pageUrl); $('#modal').hidden = true; };
  cancel.onclick = () => { $('#modal').hidden = true; };
}

// ================= 网络增强：端口服务探测 =================
let netRows = new Map(), netHost = '', netRunning = false, netStopping = false;
const NET_HINT = $('#netState').textContent;
function netState(text, err) { $('#netState').textContent = text; $('#netState').classList.toggle('err', !!err); }
const netAddr = (port) => (netHost.includes(':') ? `[${netHost}]` : netHost) + ':' + port;
function renderNet() {
  const rows = [...netRows.values()].sort((a, b) => a.port - b.port);
  $('#netEmpty').hidden = rows.length > 0; $('#netList').hidden = !rows.length;
  $('#netList').innerHTML = rows.map((r) => `
    <div class="net-row" data-port="${r.port}">
      <b class="net-port">${r.port}</b>
      <div class="net-svc"><div class="n">${esc(r.service || '未知服务')}${r.pending ? '<span class="badge">正在识别…</span>' : r.sure || r.service === '未知服务' ? '' : '<span class="badge" title="端口开放，但服务没有表明身份，这里按端口号推测">按端口号推测</span>'}</div>
        ${r.detail ? `<div class="m" title="${esc(r.detail)}">${esc(r.detail)}</div>` : ''}</div>
      <div class="act">${r.url ? `<button class="btn sm" data-open="${esc(r.url)}">打开</button>` : ''}<button class="btn ghost sm" data-copy>复制地址</button></div>
    </div>`).join('');
}
api.onProgress((p) => {
  if (p.scope !== 'port' || !netRunning) return;
  if (p.row) { netRows.set(p.row.port, p.row); renderNet(); return; }
  $('#netFill').style.width = p.pct + '%';
  if (!netStopping) netState(`${p.again ? '正在重试没有回应的端口' : '正在探测'} ${p.done} / ${p.total}，已发现 ${netRows.size} 个开放的端口`);
});
async function scanPorts() {
  if (netRunning) { netStopping = true; $('#btnNetScan').disabled = true; netState('正在停止…'); api.netCancel(); return; }
  const host = $('#netHost').value.trim(), range = $('#netRange').value;
  if (!host) { toast('请输入 IP 地址'); $('#netHost').focus(); return; }
  netRunning = true; netStopping = false; netRows = new Map(); netHost = host.replace(/^\w+:\/\//, '').replace(/[/?#].*$/, '').replace(/^([^:]+):\d*$/, '$1').replace(/^\[(.*)\].*$/, '$1');
  renderNet();
  $('#netEmpty').lastElementChild.textContent = '正在探测，发现开放的端口后会立即显示在这里';
  $('#btnNetScan').textContent = '停止'; $('#btnNetScan').classList.remove('primary');
  $('#netTrack').hidden = false; $('#netFill').style.width = '0';
  netState('正在探测…');
  let r;
  try { r = await api.netScan(host, range === 'custom' ? $('#netPorts').value : range); } catch (e) { r = { error: e.message }; }
  netRunning = false;
  $('#btnNetScan').textContent = '开始探测'; $('#btnNetScan').classList.add('primary'); $('#btnNetScan').disabled = false;
  $('#netTrack').hidden = true;
  if (r.error) { renderNet(); netState(r.error, true); $('#netEmpty').lastElementChild.textContent = '输入 IP 地址，点击「开始探测」'; return; }
  netHost = r.host; netRows = new Map(r.open.map((x) => [x.port, x]));
  renderNet();
  const n = r.open.length, sec = Math.max(1, Math.round(r.ms / 1000)), who = r.host === r.ip ? r.host : `${r.host}（${r.ip}）`;
  if (r.many) {
    netState(`${who} 的端口几乎都能连接，多半是代理软件（TUN 模式）或防火墙在代替设备应答，已停止探测。${n ? '下面只列出识别出来的服务' : ''}`, true);
    $('#netEmpty').lastElementChild.textContent = '请先关闭代理软件的 TUN 模式或 VPN，再重新探测';
    return;
  }
  netState(`${r.canceled ? '已停止，' : ''}${who} 上发现 ${n} 个开放的端口，用时 ${sec} 秒`);
  if (!n) $('#netEmpty').lastElementChild.textContent = r.canceled ? '已停止，还没有发现开放的端口'
    : (r.online ? '设备在线，但这些端口都没有开放。' : '没有发现开放的端口。请确认 IP 正确、设备已开机。') + '服务可能没有启动、只允许本机访问，或者被防火墙拦截' + (range === 'all' ? '' : '；也可以改为探测全部端口');
}
$('#btnNetScan').onclick = scanPorts;
$('#btnNetLocal').onclick = () => { $('#netHost').value = '127.0.0.1'; };
$('#netRange').onchange = () => { const c = $('#netRange').value === 'custom'; $('#netPortsF').hidden = !c; if (c) $('#netPorts').focus(); };
['#netHost', '#netPorts'].forEach((s) => $(s).addEventListener('keydown', (e) => { if (e.key === 'Enter' && !netRunning) scanPorts(); }));
$('#netHost').addEventListener('input', () => { if (!netRunning && $('#netState').classList.contains('err')) netState(NET_HINT); });
$('#netList').addEventListener('click', async (e) => {
  const o = e.target.closest('[data-open]'), c = e.target.closest('[data-copy]');
  if (o) api.netOpen(o.dataset.open);
  if (c) { const a = netAddr(c.closest('.net-row').dataset.port); if (await api.netCopy(a)) toast(`已复制 ${a}`); }
});

// 等待驱动安装时的状态
const fmtWait = (sec) => (sec >= 60 ? `${Math.floor(sec / 60)} 分 ${sec % 60} 秒` : `${sec} 秒`);
api.onProgress((p) => {
  if (p.scope !== 'driverWait' || $('#busy').hidden) return;
  const done = $('#busyDone');
  if (p.stage === 'installer') {
    $('#busyText').textContent = '请在驱动安装向导中完成安装，装完后会自动添加打印机…';
    $('#busyCur').textContent = `\u200e安装程序运行中：${p.running.slice(0, 4).join('、')} · 已等待 ${fmtWait(p.elapsed)}`;
  } else if (p.stage === 'found') {
    $('#busyText').textContent = `已检测到新驱动「${p.driverName}」，等待安装程序结束…`;
    $('#busyCur').textContent = `\u200e已等待 ${fmtWait(p.elapsed)}`;
  } else if (p.stage === 'register') {
    $('#busyText').textContent = '安装程序已结束，正在等待系统登记驱动…';
    $('#busyCur').textContent = `\u200e最多再等 ${p.left} 秒`;
  } else if (p.stage === 'manual') {
    $('#busyText').textContent = '请在安装程序中完成安装，完成后点击「我已完成安装」';
    $('#busyCur').textContent = `\u200e已等待 ${fmtWait(p.elapsed)}`;
  }
  if (done && done.disabled) $('#busyText').textContent = '正在检查驱动…';
});

// 下载进度
api.onProgress((p) => {
  if (p.scope !== 'update' || $('#updDl') == null) return;
  if (p.phase === 'install') {
    $('#updPct').textContent = p.percent + '%';
    $('#updBar').style.width = p.percent + '%';
    $('#updBytes').textContent = p.step || '';
    $('#updSpeed').textContent = '';
    return;
  }
  const pct = p.total ? Math.min(100, Math.floor((p.received / p.total) * 100)) : 0;
  $('#updPct').textContent = pct + '%';
  $('#updBar').style.width = pct + '%';
  $('#updBytes').textContent = `${fmt(p.received)} / ${fmt(p.total)}`;
  $('#updSpeed').textContent = p.speed ? fmt(p.speed) + '/s' : '';
  $('#updState').textContent = p.mirror ? `正在通过镜像站 ${p.mirror} 下载` : '';
});

$('#mBody').addEventListener('click', (e) => {
  const a = e.target.closest('a[data-href]');
  if (a) api.openUpdateUrl(a.dataset.href);
});
$('#btnUpdate').onclick = () => checkUpdate(true);

// ================= 更新源（设置页下拉框） =================
// 自动 / 仅 GitHub / 镜像站（gh-proxy.com）/ 自定义镜像站（在下方输入地址）
const SRC_LABEL = { auto: '自动', github: '仅 GitHub', mirror: '镜像站', custom: '自定义镜像站' };
let srcSaved = null; // 最近一次保存的设置
function srcMsg(text, err) { $('#srcMsg').textContent = text || ''; $('#srcMsg').classList.toggle('err', !!err); }
function showSource(s) {
  srcSaved = s;
  $('#srcSel').value = s.source;
  $('#srcSel').title = s.source === 'github' ? '只从 GitHub 检查和下载更新'
    : s.source === 'auto' ? `先连接 GitHub，连不上时改用镜像站 ${s.defaultMirror}`
    : `通过 ${s.mirror} 检查和下载更新`;
  $('#srcCustom').hidden = s.source !== 'custom';
  if (s.source === 'custom') { $('#srcUrl').value = s.custom; srcMsg('镜像地址会加在 GitHub 链接前面使用'); }
}
async function saveSource(source) {
  const r = await api.setUpdateSource({ source, custom: $('#srcUrl').value });
  if (r.error) { srcMsg(r.error, true); return false; }
  showSource(r);
  toast(source === 'custom' ? `已改用自定义镜像站 ${new URL(r.mirror).host}` : `更新源已改为「${SRC_LABEL[source]}」`);
  return true;
}
$('#srcSel').onchange = () => {
  const v = $('#srcSel').value;
  if (v !== 'custom') { saveSource(v); return; }
  // 自定义：先填地址，点「保存」或回车后才生效
  $('#srcCustom').hidden = false;
  $('#srcUrl').value = (srcSaved && srcSaved.custom) || '';
  srcMsg('输入镜像地址，例如 https://gh-proxy.com/，然后点「保存」');
  $('#srcUrl').focus();
};
$('#srcSave').onclick = () => saveSource('custom');
$('#srcUrl').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') saveSource('custom');
  if (e.key === 'Escape' && srcSaved) showSource(srcSaved); // 放弃修改，恢复原来的选择
});
api.getUpdateSource().then(showSource);
$('#updPill').onclick = showUpdateDialog;
showUpdateResult();
setTimeout(() => checkUpdate(false), 2500); // 启动后自动检查一次（失败时不打扰）
// 在托盘后台运行时每 6 小时检查一次；托盘菜单「检查更新」手动检查
setInterval(() => checkUpdate(false), 6 * 3600 * 1000);
api.onTray((cmd) => { if (cmd === 'checkUpdate') checkUpdate(true); });
