const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  env: () => ipcRenderer.invoke('env'),
  scanJunk: (opts) => ipcRenderer.invoke('junk:scan', opts),
  pickProject: () => ipcRenderer.invoke('junk:pickProject'),
  scanProject: (dir) => ipcRenderer.invoke('junk:scanProject', dir),
  deleteJunk: (paths, permanent) => ipcRenderer.invoke('junk:delete', { paths, permanent }),
  scanApps: () => ipcRenderer.invoke('apps:scan'),
  appSizes: (ids) => ipcRenderer.invoke('apps:sizes', ids),
  appIcon: (id) => ipcRenderer.invoke('apps:icon', id),
  leftovers: (id) => ipcRenderer.invoke('apps:leftovers', id),
  uninstall: (id, leftovers, silent) => ipcRenderer.invoke('apps:uninstall', { id, leftovers, silent }),
  reveal: (p) => ipcRenderer.invoke('reveal', p),
  checkUpdate: () => ipcRenderer.invoke('update:check'),
  openUpdateUrl: (url) => ipcRenderer.invoke('update:open', url),
  downloadUpdate: () => ipcRenderer.invoke('update:download'),
  cancelUpdate: () => ipcRenderer.invoke('update:cancel'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onProgress: (cb) => ipcRenderer.on('progress', (_e, d) => cb(d)),
});
