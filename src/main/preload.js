'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const CHANNELS = new Set(['downloads', 'mods-changed', 'toast', 'app-update']);

contextBridge.exposeInMainWorld('api', {
  call: (method, ...args) => ipcRenderer.invoke('api', method, ...args),
  on: (channel, fn) => {
    if (!CHANNELS.has(channel)) throw new Error(`Unknown channel ${channel}`);
    const listener = (_e, data) => fn(data);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
});
