const { contextBridge, ipcRenderer } = require('electron');

// Expose connection controls and encrypted draft commands to the isolated renderer.
contextBridge.exposeInMainWorld('desktop', {
  platform: process.platform,
  versions: Object.freeze({ electron: process.versions.electron }),
  workspace: Object.freeze({
    current: () => ipcRenderer.invoke('aquaops:workspace:current'),
    list: () => ipcRenderer.invoke('aquaops:workspace:list'),
    test: (profile) => ipcRenderer.invoke('aquaops:workspace:test', profile),
    select: (profile) => ipcRenderer.invoke('aquaops:workspace:select', profile)
  }),
  drafts: Object.freeze({
    get: (scope, key) => ipcRenderer.invoke('aquaops:drafts:get', scope, key),
    set: (scope, key, value) => ipcRenderer.invoke('aquaops:drafts:set', scope, key, value),
    delete: (scope, key) => ipcRenderer.invoke('aquaops:drafts:delete', scope, key),
    clearScope: (scope) => ipcRenderer.invoke('aquaops:drafts:clearScope', scope)
  }),
  openAdminConsole: () => ipcRenderer.invoke('aquaops:open-admin'),
  openDispatcherWorkspace: () => ipcRenderer.invoke('aquaops:open-dispatcher')
});
