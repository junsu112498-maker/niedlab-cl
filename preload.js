const { contextBridge, ipcRenderer, webFrame } = require('electron');

contextBridge.exposeInMainWorld('api', {
  load: () => ipcRenderer.invoke('data:load'),
  save: (data) => ipcRenderer.invoke('data:save', data),
  openFolder: () => ipcRenderer.invoke('data:openFolder'),
  setAlwaysOnTop: (flag) => ipcRenderer.invoke('win:setAlwaysOnTop', flag),
  getAlwaysOnTop: () => ipcRenderer.invoke('win:getAlwaysOnTop'),
  winMinimize: () => ipcRenderer.invoke('win:minimize'),
  winToggleMaximize: () => ipcRenderer.invoke('win:toggleMaximize'),
  winClose: () => ipcRenderer.invoke('win:close'),
  winIsMaximized: () => ipcRenderer.invoke('win:isMaximized'),
  onMaximizedChanged: (cb) => ipcRenderer.on('win:maximized-changed', (_e, flag) => cb(flag)),
  exportCalendarPDF: (suggestedName) => ipcRenderer.invoke('calendar:exportPDF', suggestedName),
  backupPreCloud: () => ipcRenderer.invoke('data:backupPreCloud'),
  onDataChanged: (cb) => ipcRenderer.on('data:changed', () => cb()),
  onUpdateReady: (cb) => ipcRenderer.on('update:ready', () => cb()),
  relaunchApp: () => ipcRenderer.invoke('app:relaunch'),
  notify: (title, body) => ipcRenderer.invoke('notify:show', title, body),
  setZoom: (f) => { try { webFrame.setZoomFactor(Number(f) || 1); } catch (e) {} },
  pickExcel: () => ipcRenderer.invoke('excel:pick'),
  pickFolder: () => ipcRenderer.invoke('folder:pick'),
  openFolderPath: (folderPath) => ipcRenderer.invoke('folder:open', folderPath),
  toggleSticky: () => ipcRenderer.invoke('sticky:toggle'),
  isStickyOpen: () => ipcRenderer.invoke('sticky:isOpen'),
  toggleStickyCollapse: () => ipcRenderer.invoke('sticky:toggleCollapse')
});
