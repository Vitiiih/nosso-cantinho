const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('picker', {
  get: () => ipcRenderer.invoke('picker:get'),
  choose: v => ipcRenderer.send('picker:choose', v),
});
