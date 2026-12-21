'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args);

function on(channel, cb) {
  const listener = (_e, payload) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const EVENTS = [
  'timers:update',
  'timers:done',
  'scan:result',
  'scan:status',
  'scan:progress',
  'record:update',
  'hotkeys:update',
  'settings:update',
  'presets:update',
  'collections:update',
  'runs:update',
  'log:status',
  'tracker:update',
];

contextBridge.exposeInMainWorld('api', {
  getState: () => invoke('state:get'),
  saveStore: (name, data) => invoke('store:save', name, data),
  resetStore: name => invoke('store:reset', name),

  timersStart: payload => invoke('timers:start', payload),
  timersStop: id => invoke('timers:stop', id),
  timersRestart: id => invoke('timers:restart', id),
  timersAdd: (id, sec) => invoke('timers:add', id, sec),
  timersClearDone: () => invoke('timers:clear-done'),
  timersSnapshot: () => invoke('timers:snapshot'),

  overlayToggle: () => invoke('overlay:toggle'),
  scan: () => invoke('scan:run'),
  scanClear: () => invoke('scan:clear'),
  recordReset: () => invoke('record:reset'),

  runsStart: () => invoke('runs:start'),
  runsEnd: outcome => invoke('runs:end', outcome),
  runsDelete: id => invoke('runs:delete', id),
  runsClear: () => invoke('runs:clear'),

  logTail: () => invoke('log:tail'),
  logRestart: () => invoke('log:restart'),
  trackerReset: () => invoke('tracker:reset'),

  pick: kind => invoke('dialog:pick', kind),
  openPath: p => invoke('shell:open', p),
  openExternal: url => invoke('shell:open-external', url),
  openDataDir: () => invoke('app:open-data-dir'),
  exportJson: (defaultName, data) => invoke('file:export-json', defaultName, data),
  importJson: () => invoke('file:import-json'),

  on,
  EVENTS,
});
