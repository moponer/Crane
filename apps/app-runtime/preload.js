// Crane App Runtime — preload：向渲染层暴露受限的宿主能力。
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('craneHost', {
  getManifest: () => ipcRenderer.invoke('crane:manifest'),
  getUiHtml: () => ipcRenderer.invoke('crane:ui-html'),
  rpc: (method, params) => ipcRenderer.invoke('crane:rpc', { method, params }),
  openExternal: (url) => ipcRenderer.invoke('crane:open-external', url),
  fs: (op, args) => ipcRenderer.invoke('crane:fs', { op, ...(args || {}) }),
  dialog: (op, options) => ipcRenderer.invoke('crane:dialog', { op, options }),
  path: (op, args) => ipcRenderer.invoke('crane:path', { op, ...(args || {}) }),
  minimize: () => ipcRenderer.send('window-controls:minimize'),
  maximizeToggle: () => ipcRenderer.send('window-controls:maximize-toggle'),
  close: () => ipcRenderer.send('window-controls:close'),
});
