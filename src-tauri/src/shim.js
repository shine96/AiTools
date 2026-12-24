// 界面（src/app.js）使用的 window.api：把每个方法转成对后端 api 命令的调用
(() => {
  const T = window.__TAURI_INTERNALS__;
  const call = async (channel, args = null) => {
    try { return await T.invoke('api', { channel, args }); } catch (e) { throw e instanceof Error ? e : new Error(String(e)); }
  };
  const listeners = { progress: [], tray: [] };
  window.__aitoolsEmit = (ch, d) => { for (const f of listeners[ch] || []) f(d); };
  // 名称按拼音排序，和原来一致
  const byName = (l) => l.sort((a, b) => a.name.localeCompare(b.name, 'zh'));
  window.api = {
    env: () => call('env'),
    scanJunk: (o) => call('junk:scan', o),
    pickProject: () => call('junk:pickProject'),
    scanProject: (dir) => call('junk:scanProject', dir),
    deleteJunk: (paths, permanent) => call('junk:delete', { paths, permanent }),
    scanApps: async () => byName(await call('apps:scan')),
    appSizes: (ids) => call('apps:sizes', ids),
    appIcon: (id) => call('apps:icon', id),
    leftovers: (id) => call('apps:leftovers', id),
    uninstall: (id, leftovers, silent) => call('apps:uninstall', { id, leftovers, silent }),
    leftoverScan: (ids) => call('apps:leftoverScan', ids),
    leftoverClean: (ids) => call('apps:leftoverClean', ids),
    openBackup: (dir) => call('apps:openBackup', dir),
    memStats: () => call('mem:stats'),
    memProcs: () => call('mem:procs'),
    memKill: (ids) => call('mem:kill', ids),
    memRelease: () => call('mem:release'),
    memIcon: (p) => call('mem:icon', p),
    scanHardware: () => call('hw:scan'),
    copyHardware: () => call('hw:copy'),
    prIfaces: () => call('pr:ifaces'),
    prRange: (ip, mask) => call('pr:range', { ip, mask }),
    prScan: (ip, mask) => call('pr:scan', { ip, mask }),
    prCancelScan: () => call('pr:cancelScan'),
    prAdd: (id, driver, name) => call('pr:add', { id, driver, name }),
    prFindDrivers: (id) => call('pr:findDrivers', id),
    prDriverChoices: (id) => call('pr:driverChoices', id),
    prDriverIds: () => call('pr:driverIds'),
    prDownload: (down) => call('pr:download', down),
    prCancelDownload: () => call('pr:cancelDownload'),
    prInstall: (id, before) => call('pr:install', { id, before }),
    prInstallControl: (action) => call('pr:installControl', action),
    prDriverAfter: (id, before, infNames) => call('pr:driverAfter', { id, before, infNames }),
    prOpenPage: (url) => call('pr:openPage', url),
    prsMeta: () => call('prs:meta'),
    prsDiagnose: (target, code) => call('prs:diagnose', { target, code }),
    prsRepair: (ids) => call('prs:repair', ids),
    prsConnect: (target) => call('prs:connect', target),
    prsReconnect: (name) => call('prs:reconnect', name),
    prsOpenHost: (target) => call('prs:openHost', target),
    netScan: (host, ports) => call('net:scan', { host, ports }),
    netCancel: () => call('net:cancel'),
    netOpen: (url) => call('net:open', url),
    netCopy: (text) => call('net:copy', text),
    fixMeta: () => call('fix:meta'),
    fixDiagnose: (issue) => call('fix:diagnose', { issue }),
    fixRepair: (ids) => call('fix:repair', ids),
    diskCheck: () => call('disk:check'),
    diskDeep: () => call('disk:deep'),
    diskCopy: (res) => call('disk:copy', res),
    bsodDiagnose: () => call('bsod:diagnose'),
    bsodDeep: () => call('bsod:deep'),
    bsodExport: (res) => call('bsod:export', res),
    bsodGetWinDbg: () => call('bsod:getWinDbg'),
    reveal: (p) => call('reveal', p),
    checkUpdate: () => call('update:check'),
    openUpdateUrl: (url) => call('update:open', url),
    downloadUpdate: () => call('update:download'),
    cancelUpdate: () => call('update:cancel'),
    installUpdate: () => call('update:install'),
    updateResult: () => call('update:result'),
    getUpdateSource: () => call('update:getSource'),
    setUpdateSource: (v) => call('update:setSource', v),
    onProgress: (cb) => listeners.progress.push(cb),
    onTray: (cb) => listeners.tray.push(cb),
    setTheme: (theme, base) => call('ui:theme', { theme, base }),
    trayNotify: (title, body) => call('tray:notify', { title, body }),
  };
  // WebView 不支持 -webkit-app-region：顶栏空白处按下鼠标时拖动窗口，双击最大化
  addEventListener('mousedown', (e) => {
    if (e.button !== 0 || document.body.classList.contains('modal-open')) return;
    if (!(e.target.closest('.drag, .brand') || e.target.matches('.top'))) return;
    e.preventDefault();
    call(e.detail === 2 ? 'win:toggleMaximize' : 'win:drag').catch(() => {});
  });
  // 正式版不显示浏览器自带的右键菜单（刷新、检查等），输入框除外
  addEventListener('contextmenu', (e) => { if (!e.target.closest('input, textarea')) e.preventDefault(); });
})();
