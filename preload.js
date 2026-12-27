const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('studio', {
  platform: process.platform,
  openDialog: () => ipcRenderer.invoke('dialog:open'),
  pickPdf: () => ipcRenderer.invoke('dialog:pick-pdf'),
  pickImage: () => ipcRenderer.invoke('dialog:pick-image'),
  save: (opts) => ipcRenderer.invoke('file:save', opts),
  exportPdf: (opts) => ipcRenderer.invoke('file:export', opts),
  readFile: (p) => ipcRenderer.invoke('file:read', p),
  pathForFile: (file) => { try { return webUtils.getPathForFile(file); } catch { return null; } },
  userName: () => ipcRenderer.invoke('app:user'),
  ocr: {
    start: () => ipcRenderer.invoke('ocr:start'),
    run: (job) => ipcRenderer.send('ocr:run', job),
    stop: () => ipcRenderer.send('ocr:stop'),
    onMessage: (cb) => ipcRenderer.on('ocr:message', (_e, m) => cb(m)),
  },
  koreanFont: () => ipcRenderer.invoke('font:korean'),
  setDirty: (d) => ipcRenderer.send('state:dirty', d),
  forceClose: () => ipcRenderer.send('window:force-close'),
  newWindow: () => ipcRenderer.send('window:new'),
  openInNewWindow: (p) => ipcRenderer.send('window:open-path', p),
  toggleMaximize: () => ipcRenderer.send('window:toggle-maximize'),
  closeWindow: () => ipcRenderer.send('window:close'),
  toggleFullscreen: () => ipcRenderer.send('window:fullscreen'),
  onOpenFile: (cb) => ipcRenderer.on('open-file', (e, payload) => cb(payload)),
  onMenu: (cb) => ipcRenderer.on('menu', (e, cmd) => cb(cmd)),
});
