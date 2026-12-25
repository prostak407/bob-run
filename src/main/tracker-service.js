'use strict';
const fs = require('fs');
const path = require('path');
const T = require('../renderer/tracker-core');

const DEFAULT_DIR = '%USERPROFILE%\\AppData\\LocalLow\\Kefir\\ROB RUN';
const LIVE_WINDOW_MS = 30000;

/**
 * Читает лог игры ROB RUN (Player.log / Player-prev.log) и кормит движок трекера
 * (src/renderer/tracker-core.js) — порт фонового ридера RobRun Companion.
 *
 * - при старте сначала дочитывает Player-prev.log (прошлая сессия, если приложение
 *   было закрыто), затем читает Player.log с начала: строки до lastTs движок пропускает;
 * - дальше раз в секунду дочитывает только новые байты;
 * - если файл заменили или обрезали — читает с начала (новый файл), движок продолжает
 *   по временным меткам;
 * - данные сохраняются в JsonStore('tracker') и транслируются в окна событием tracker:update.
 */
class TrackerService {
  constructor({ store, getConfig, onUpdate, onUse }) {
    this.onUse = onUse; // использовал в игре грядку, верстак, вошёл в город
    this.store = store;
    this.getConfig = getConfig;
    this.onUpdate = onUpdate || (() => {});
    this.engine = null;
    this.iv = null;
    this.file = '';
    this.ident = '';
    this.offset = 0;
    this.pending = Buffer.alloc(0);
    this.status = { enabled: true, listening: false, path: '', lines: 0, error: '', live: false, at: 0 };
    this._key = '';
  }

  expand(p) {
    if (!p) return '';
    return String(p)
      .replace(/%([^%]+)%/g, (m, k) => process.env[k] || m)
      .replace(/\//g, path.sep);
  }

  resolvePaths(cfg) {
    // В старых сохранённых настройках остался неверный путь Local\Low — не используем его.
    const own = /%LOCALAPPDATA%[\\/]+Low[\\/]/i.test(cfg.dir || '') ? '' : cfg.dir;
    const dir = this.expand(own || DEFAULT_DIR) || this.expand(DEFAULT_DIR);
    const cur = cfg.file ? this.expand(cfg.file) : path.join(dir, 'Player.log');
    const prev = path.join(path.dirname(cur), path.basename(cur).replace(/\.log$/i, '') + '-prev.log');
    return { cur, prev };
  }

  _clearTimer() {
    if (this.iv) clearInterval(this.iv);
    this.iv = null;
  }

  getStatus() {
    return { ...this.status };
  }

  getData() {
    return (this.engine && this.engine.data) || this.store.get();
  }

  emit(force) {
    const s = this.status;
    const key = JSON.stringify([s.enabled, s.listening, s.path, s.lines, s.error, s.live]);
    if (!force && key === this._key) return;
    this._key = key;
    this.onUpdate({ data: this.getData(), status: { ...s } });
  }

  /** (Пере)запуск чтения. wipe=true — забыть всё и пересчитать оба лога заново. */
  start(wipe = false) {
    this._clearTimer();
    const cfg = this.getConfig() || {};
    const enabled = cfg.enabled !== false;
    const paths = this.resolvePaths(cfg);
    this.status = { enabled, listening: false, path: paths.cur, lines: 0, error: '', live: false, at: Date.now() };
    this.file = '';
    this.ident = '';
    this.offset = 0;
    this.pending = Buffer.alloc(0);
    this._key = '';

    if (!enabled) {
      this.engine = null;
      this.emit(true);
      return;
    }

    const saved = this.store.get();
    const data = wipe ? T.blank() : saved && saved.v === 1 ? saved : T.blank();

    // Прошлая сессия: её лог читаем первым, чтобы ничего не потерять, пока приложение было закрыто.
    // Закрываем сессию, только если в логе реально нашлось что-то новое.
    try {
      if (fs.existsSync(paths.prev)) {
        const prev = fs.readFileSync(paths.prev, 'utf8');
        const before = Number(data.lastTs) || 0;
        const old = T.create(data, { onUse: this.onUse });
        old.feedText(prev);
        if ((Number(data.lastTs) || 0) !== before) old.close();
      }
    } catch (err) {
      this.status.error = 'Player-prev.log: ' + String((err && err.message) || err);
    }

    this.engine = T.create(data, { onUse: this.onUse });
    this.store.replace(data);
    this.emit(true);
    this.poll();
    this.iv = setInterval(() => this.poll(), 1000);
  }

  poll() {
    if (!this.engine) return;
    try {
      this._poll();
    } catch (err) {
      this.status.error = String((err && err.message) || err);
      this.status.listening = false;
      this.status.live = false;
      this.status.at = Date.now();
      this.emit(false);
    }
  }

  _poll() {
    const cfg = this.getConfig() || {};
    const paths = this.resolvePaths(cfg);
    const now = Date.now();
    this.status.path = paths.cur;

    let st = null;
    try {
      st = fs.statSync(paths.cur);
    } catch {
      st = null;
    }
    if (!st || !st.isFile()) {
      // Игра ещё не запускалась (или лог переложили) — ждём файл.
      this.file = '';
      this.ident = '';
      this.offset = 0;
      this.pending = Buffer.alloc(0);
      this.status.listening = false;
      this.status.live = false;
      this.status.at = now;
      this.emit(false);
      return;
    }

    const ident = `${st.ino || 0}:${st.dev || 0}:${Math.round(st.birthtimeMs || 0)}`;
    if (this.file !== paths.cur || this.ident !== ident || st.size < this.offset) {
      // Новый или обрезанный файл — читаем с начала; старое движок отсеет по lastTs.
      this.file = paths.cur;
      this.ident = ident;
      this.offset = 0;
      this.pending = Buffer.alloc(0);
    }

    let got = false;
    if (st.size > this.offset) {
      const len = st.size - this.offset;
      const buf = Buffer.alloc(len);
      const fd = fs.openSync(paths.cur, 'r');
      try {
        fs.readSync(fd, buf, 0, len, this.offset);
      } finally {
        fs.closeSync(fd);
      }
      this.offset += len;
      const chunk = this.pending.length ? Buffer.concat([this.pending, buf]) : buf;
      const nl = chunk.lastIndexOf(0x0a);
      if (nl >= 0) {
        let text = chunk.subarray(0, nl + 1).toString('utf8');
        if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
        this.pending = Buffer.from(chunk.subarray(nl + 1));
        const lines = text.split(/\r?\n/);
        if (lines.length && lines[lines.length - 1] === '') lines.pop();
        if (lines.length) {
          for (const line of lines) this.engine.feed(line);
          this.status.lines += lines.length;
          got = true;
        }
      } else {
        this.pending = Buffer.from(chunk);
      }
    }

    const d = this.engine.data;
    if (got) this.store.replace(d);
    this.status.listening = true;
    this.status.error = '';
    this.status.live = !!(now - st.mtimeMs < LIVE_WINDOW_MS && d.cur && d.cur.place !== 'off');
    this.status.at = now;
    // Пока идёт игра — шлём обновление каждую секунду (свежий at и открытый интервал),
    // в покое — только когда что-то изменилось.
    this.emit(this.status.live || got);
  }

  /** Закрыть текущую сессию по последней записи лога (выход из приложения). */
  shutdown() {
    this._clearTimer();
    if (!this.engine) return;
    try {
      this.engine.close();
    } catch {
      /* ignore */
    }
    this.store.replace(this.engine.data);
    this.engine = null;
    this.status.listening = false;
    this.status.live = false;
  }
}

module.exports = TrackerService;
