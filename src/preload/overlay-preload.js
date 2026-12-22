'use strict';
/**
 * Preload прозрачного оверлея (окно поверх игры).
 *
 * Оверлей — отдельное окно без рамки, всегда поверх остальных, с contextIsolation.
 * Наружу отдаётся только window.overlayApi: управление кликами «сквозь» окно,
 * кнопки таймеров, карточки подсказок и события от главного процесса.
 */
const { contextBridge, ipcRenderer } = require('electron');

/** Подписка на событие main → overlay; возвращает функцию отписки. */
function on(channel, cb) {
  const listener = (_e, payload) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('overlayApi', {
  // true — окно прозрачно для мыши (клики уходят в игру); false — ловит клики по панели таймеров.
  ignoreMouse: ignore => ipcRenderer.send('overlay:ignore', !!ignore),
  stopTimer: id => ipcRenderer.invoke('timers:stop', id),
  restartTimer: id => ipcRenderer.invoke('timers:restart', id),
  addTime: (id, sec) => ipcRenderer.invoke('timers:add', id, sec),
  clearDone: () => ipcRenderer.invoke('timers:clear-done'),
  // Живая подсветка предметов по иконкам (loot.js): список иконок для сопоставления и карточка предмета.
  lootInit: () => ipcRenderer.invoke('loot:init'),
  lootCard: id => ipcRenderer.invoke('loot:card', id),
  on,
});
