const { contextBridge, ipcRenderer } = require('electron');

// Expose only immutable metadata and narrowly scoped encrypted draft IPC to the web renderer.
contextBridge.exposeInMainWorld('desktop', {
  platform: process.platform,
  versions: Object.freeze({ electron: process.versions.electron }),
  drafts: Object.freeze({
    get: (scope, key) => ipcRenderer.invoke('aquaops:drafts:get', scope, key),
    set: (scope, key, value) => ipcRenderer.invoke('aquaops:drafts:set', scope, key, value),
    delete: (scope, key) => ipcRenderer.invoke('aquaops:drafts:delete', scope, key),
    clearScope: (scope) => ipcRenderer.invoke('aquaops:drafts:clearScope', scope)
  })
});
