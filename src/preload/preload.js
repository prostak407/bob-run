'use strict';
/**
 * Preload главного окна (дашборда).
 *
 * contextIsolation включён, поэтому рендерер не имеет прямого доступа к Node/Electron:
 * здесь через contextBridge публикуется узкий API window.api. Каждый метод — либо
 * invoke на фиксированный IPC-канал (список каналов и проверки аргументов — в main.js),
 * либо подписка на события главного процесса. Произвольные каналы из рендерера недоступны.
 */
const { contextBridge, ipcRenderer } = require('electron');

/** Обёртка над ipcRenderer.invoke: промис с ответом главного процесса. */
const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args);

/**
 * Подписка на событие главного процесса. Возвращает функцию отписки, чтобы
 * обработчики можно было снимать при переинициализации вкладок.
 */
function on(channel, cb) {
  const listener = (_e, payload) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

// События, которые главный процесс шлёт в дашборд (используются в app.js для подписок).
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
  // --- Состояние и хранилища (%APPDATA%\RobRun Companion\data\*.json) ---
  getState: () => invoke('state:get'),
  saveStore: (name, data) => invoke('store:save', name, data),
  resetStore: name => invoke('store:reset', name),

  // --- Таймеры (движок в main/timers.js, отображение в дашборде и оверлее) ---
  timersStart: payload => invoke('timers:start', payload),
  timersStop: id => invoke('timers:stop', id),
  timersRestart: id => invoke('timers:restart', id),
  timersAdd: (id, sec) => invoke('timers:add', id, sec),
  timersClearDone: () => invoke('timers:clear-done'),
  timersSnapshot: () => invoke('timers:snapshot'),

  // --- Оверлей, OCR-сканер и режим Record ---
  overlayToggle: () => invoke('overlay:toggle'),
  scan: () => invoke('scan:run'),
  scanClear: () => invoke('scan:clear'),
  recordReset: () => invoke('record:reset'),

  // --- Ручной трекер забегов (старт/финиш/история) ---
  runsStart: () => invoke('runs:start'),
  runsEnd: outcome => invoke('runs:end', outcome),
  runsDelete: id => invoke('runs:delete', id),
  runsClear: () => invoke('runs:clear'),

  // --- Лог ROB RUN: хвост для отладки шаблонов, перезапуск вотчера, сброс статистики ---
  logTail: () => invoke('log:tail'),
  logRestart: () => invoke('log:restart'),
  trackerReset: () => invoke('tracker:reset'),

  // --- Диалоги, внешние ссылки, импорт/экспорт JSON ---
  pick: kind => invoke('dialog:pick', kind),
  openPath: p => invoke('shell:open', p),
  openExternal: url => invoke('shell:open-external', url),
  openDataDir: () => invoke('app:open-data-dir'),
  exportJson: (defaultName, data) => invoke('file:export-json', defaultName, data),
  importJson: () => invoke('file:import-json'),

  on,
  EVENTS,
});
