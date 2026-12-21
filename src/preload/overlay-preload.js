'use strict';
const { contextBridge, ipcRenderer } = require('electron');

function on(channel, cb) {
  const listener = (_e, payload) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('overlayApi', {
  ignoreMouse: ignore => ipcRenderer.send('overlay:ignore', !!ignore),
  stopTimer: id => ipcRenderer.invoke('timers:stop', id),
  restartTimer: id => ipcRenderer.invoke('timers:restart', id),
  addTime: (id, sec) => ipcRenderer.invoke('timers:add', id, sec),
  clearDone: () => ipcRenderer.invoke('timers:clear-done'),
  on,
});
