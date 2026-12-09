// Ponte entre o EcoCAD (página) e o Windows: salvar e abrir arquivos direto no disco.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('ecocadDesktop', {
  version: () => ipcRenderer.invoke('version'),
  info: () => ipcRenderer.invoke('info'),
  updateNow: () => ipcRenderer.invoke('update-now'),
  installShell: () => ipcRenderer.invoke('install-shell'),
  save: (name, data, opts) => ipcRenderer.invoke('save', { name, data, opts }),
  openProject: () => ipcRenderer.invoke('open-project'),
  recentList: () => ipcRenderer.invoke('recent-list'),
  recentOpen: p => ipcRenderer.invoke('recent-open', p),
  recentThumb: dataUrl => ipcRenderer.invoke('recent-thumb', dataUrl),
  recentRemove: p => ipcRenderer.invoke('recent-remove', p),
  onOpenFile: cb => ipcRenderer.on('open-file', (_e, f) => cb(f)),
  tempSave: text => ipcRenderer.invoke('temp-save', text),
  tempLoad: () => ipcRenderer.invoke('temp-load'),
  tempClear: () => ipcRenderer.invoke('temp-clear'),
  newProject: () => ipcRenderer.invoke('new-project'),
  closeNow: () => ipcRenderer.invoke('close-now'),
  onCloseRequest: cb => { ipcRenderer.on('close-request', () => cb()); ipcRenderer.invoke('close-guard'); },
});
