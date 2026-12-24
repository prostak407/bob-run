'use strict';
/**
 * Движок таймеров (живёт в главном процессе).
 *
 * Таймеры хранятся не как «осталось секунд», а как абсолютная метка endsAt (мс Unix):
 * поэтому отсчёт не сбивается при перезапуске приложения и не зависит от частоты тиков.
 * Каждые 500 мс tick():
 *   - находит только что истёкшие таймеры (endsAt <= now и ещё не notified) и один раз
 *     отправляет их в onDone — рендерер показывает тост и проигрывает звук;
 *   - удаляет завершённые таймеры старше DONE_KEEP_MS (готовые висят в списке 5 минут);
 *   - рассылает снимок состояния в окна через onUpdate.
 */
const { randomUUID } = require('crypto');

const DONE_KEEP_MS = 5 * 60 * 1000;

class TimerEngine {
  constructor({ store, onUpdate, onDone }) {
    this.store = store;
    this.onUpdate = onUpdate;
    this.onDone = onDone;
    this.state = store.get();
    if (!Array.isArray(this.state.active)) this.state.active = [];
    this.iv = setInterval(() => this.tick(), 500);
    this.push();
  }

  save() {
    this.store.replace(this.state);
  }

  /** Список таймеров для UI: остаток в мс, флаг «готово», сортировка по времени окончания. */
  list() {
    const now = Date.now();
    return this.state.active
      .map(t => ({
        ...t,
        remainingMs: Math.max(0, t.endsAt - now),
        done: t.endsAt <= now,
      }))
      .sort((a, b) => a.endsAt - b.endsAt);
  }

  /** Снимок для отправки в окна: общее «сейчас», чтобы рендерер считал остаток без рассинхрона часов. */
  snapshot() {
    return { now: Date.now(), timers: this.list() };
  }

  push() {
    this.onUpdate(this.snapshot());
  }

  /** Запуск нового таймера; sound=false отключает звук по его завершении. */
  start({ label, durationSec, group, kind, sound } = {}) {
    const dur = Math.max(1, Math.round(Number(durationSec) || 0));
    const timer = {
      id: randomUUID(),
      label: String(label || 'Таймер').slice(0, 60),
      group: String(group || 'custom'),
      kind: String(kind || 'manual'),
      durationSec: dur,
      endsAt: Date.now() + dur * 1000,
      createdAt: Date.now(),
      notified: false,
      sound: sound !== false,
    };
    this.state.active.push(timer);
    this.save();
    this.push();
    return timer;
  }

  /** Удалить таймер по id. */
  stop(id) {
    this.state.active = this.state.active.filter(t => t.id !== id);
    this.save();
    this.push();
  }

  /** Перезапустить отсчёт с полной длительности и снова разрешить уведомление. */
  restart(id) {
    const t = this.state.active.find(x => x.id === id);
    if (!t) return;
    t.endsAt = Date.now() + t.durationSec * 1000;
    t.notified = false;
    this.save();
    this.push();
  }

  /** Добавить (или убавить) секунды к остатку; прошедший таймер не уходит в прошлое. */
  add(id, seconds) {
    const t = this.state.active.find(x => x.id === id);
    if (!t) return;
    t.endsAt = Math.max(Date.now(), t.endsAt + Number(seconds || 0) * 1000);
    if (t.endsAt > Date.now()) t.notified = false;
    this.save();
    this.push();
  }

  /** Убрать все завершённые таймеры, не дожидаясь автоочистки через 5 минут. */
  clearDone() {
    const now = Date.now();
    this.state.active = this.state.active.filter(t => t.endsAt > now);
    this.save();
    this.push();
  }

  /** Периодический тик: уведомления о завершении, очистка старых готовых, рассылка состояния. */
  tick() {
    const now = Date.now();
    const finished = this.state.active.filter(t => t.endsAt <= now && !t.notified);
    let changed = false;

    for (const t of finished) {
      t.notified = true;
      changed = true;
    }

    // Подчищаем давно завершённые таймеры (старше DONE_KEEP_MS), чтобы файл не рос бесконечно.
    const before = this.state.active.length;
    this.state.active = this.state.active.filter(t => t.endsAt > now - DONE_KEEP_MS);
    if (this.state.active.length !== before) changed = true;

    if (changed) this.save();
    if (finished.length) this.onDone(finished.map(t => ({ id: t.id, label: t.label, sound: t.sound })));
    this.push();
  }
}

module.exports = TimerEngine;
