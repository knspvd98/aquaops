const { contextBridge } = require('electron');

// Expose only immutable, non-sensitive metadata to the web renderer.
contextBridge.exposeInMainWorld('desktop', {
  platform: process.platform,
  versions: Object.freeze({ electron: process.versions.electron })
});
