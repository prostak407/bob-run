'use strict';
/**
 * Планировщик «Подсказок при наведении» (Alt+V).
 *
 * Держит состояние опроса курсора отдельно от Electron, поэтому его поведение
 * проверяется юнит-тестом scripts/test-hover.js без запуска приложения.
 *
 * Правила (почему карточка больше не «испаряется» при наведении):
 *  - OCR запускается только когда курсор постоял на месте `delayMs`; мелкое
 *    дрожание мыши в пределах `movePx` остановкой не считается и отсчёт не сбрасывает;
 *  - пока OCR читает область, небольшой увод курсора (до `scanPx` от точки
 *    сканирования) не отменяет результат — карточка покажется у актуальной позиции;
 *  - показанная карточка живёт, пока курсор остаётся в радиусе `keepPx` от места
 *    показа: дрожание и микродвижения мыши её не прячут. Карточка скрывается, только
 *    когда курсор ушёл дальше (или истёк необязательный `ttlSec`);
 *  - промах OCR (в области ещё нет игровой подсказки / не распозналось) повторяется
 *    через `missMs`; после `maxMisses` попыток пауза увеличивается, но опрос не
 *    прекращается навсегда — подсказка появится, как только её получится прочитать;
 *  - выключение режима, уход курсора на другой монитор, недоступность оверлея или
 *    старт полного сканирования сбрасывают состояние и скрывают карточку.
 */

const DEFAULTS = {
  delayMs: 260,
  ttlSec: 0,
  intervalMs: 90,
  missMs: 700,
  maxMisses: 4,
  movePx: 8,
  scanPx: 24,
  keepPx: 44,
};

/** Евклидово расстояние между двумя точками курсора (в DIP-пикселях). */
function dist(a, b) {
  const dx = (Number(a && a.x) || 0) - (Number(b && b.x) || 0);
  const dy = (Number(a && a.y) || 0) - (Number(b && b.y) || 0);
  return Math.sqrt(dx * dx + dy * dy);
}

class IntelHover {
  /**
   * @param {object} opts
   * @param {() => object} opts.getConfig  текущие настройки intel (+ enabled)
   * @param {() => {x:number,y:number}} opts.getCursor  позиция курсора в координатах экрана
   * @param {() => {x:number,y:number,width:number,height:number}} opts.getBounds  границы основного дисплея
   * @param {(point:{x:number,y:number}, cfg:object) => Promise<string|{text:string}>} opts.scan  OCR области у точки
   * @param {(text:string, point:{x:number,y:number}) => object|null} opts.resolve  текст → карточка
   * @param {(payload:{card:object,x:number,y:number,ttlSec:number}) => void} opts.onShow
   * @param {() => void} opts.onHide  вызывается только если карточка реально была показана
   * @param {() => boolean} [opts.ready]  можно ли сейчас сканировать и слать события в оверлей
   * @param {() => number} [opts.now]  часы (подменяются в тестах)
   */
  constructor(opts = {}) {
    this.getConfig = opts.getConfig || (() => ({}));
    this.getCursor = opts.getCursor;
    this.getBounds = opts.getBounds;
    this.scan = opts.scan;
    this.resolve = opts.resolve;
    this.onShow = opts.onShow || (() => {});
    this.onHide = opts.onHide || (() => {});
    this.ready = opts.ready || (() => true);
    this.now = opts.now || (() => Date.now());
    this.timer = null;
    this.intervalMs = 0;
    this._resetState();
  }

  /** Нормализует настройки: отсутствующие/некорректные поля заменяются разумными значениями. */
  cfg() {
    const c = this.getConfig() || {};
    const n = (v, d) => {
      const x = Number(v);
      return Number.isFinite(x) ? x : d;
    };
    return {
      ...c,
      enabled: !!(c.enabled != null ? c.enabled : c.hover),
      delayMs: Math.max(0, n(c.delayMs, DEFAULTS.delayMs)),
      ttlSec: Math.max(0, n(c.ttlSec, DEFAULTS.ttlSec)),
      missMs: Math.max(100, n(c.missMs, DEFAULTS.missMs)),
      maxMisses: Math.max(1, Math.round(n(c.maxMisses, DEFAULTS.maxMisses))),
      movePx: Math.max(1, n(c.movePx, DEFAULTS.movePx)),
      scanPx: Math.max(2, n(c.scanPx, DEFAULTS.scanPx)),
      keepPx: Math.max(2, n(c.keepPx, DEFAULTS.keepPx)),
    };
  }

  _resetState() {
    // seq — поколение запроса: ответ OCR с устаревшим seq игнорируется.
    this.seq = 0;
    this.busy = false;
    this.shown = false;
    this.showUntil = 0;
    this.anchor = null; // точка, у которой показана карточка (центр зоны удержания)
    this.lastCursor = null; // последняя позиция для проверки «курсор стоит»
    this.stillSince = 0;
    this.missUntil = 0;
    this.missCount = 0;
    this.scanPoint = null; // точка, вокруг которой идёт OCR
  }

  /** Запускает опрос курсора раз в ms миллисекунд (по умолчанию 90 мс). */
  start(ms) {
    ms = Math.max(30, Math.min(1000, Number(ms) || DEFAULTS.intervalMs));
    if (this.timer && this.intervalMs === ms) return;
    if (this.timer) clearInterval(this.timer);
    this.intervalMs = ms;
    this.timer = setInterval(() => this.tick(), ms);
  }

  /** Останавливает опрос и прячет карточку. */
  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.intervalMs = 0;
    this.reset();
  }

  /** Сбрасывает всё состояние и уведомляет о скрытии, только если карточка была показана. */
  reset() {
    this.seq++;
    const was = this.shown;
    this._resetState();
    if (was) this.onHide();
  }

  _cancelScan() {
    this.seq++;
    this.busy = false;
    this.scanPoint = null;
  }

  _restAt(cur, now) {
    this._cancelScan();
    this.lastCursor = cur ? { x: cur.x, y: cur.y } : null;
    this.stillSince = now;
    this.missUntil = 0;
    this.missCount = 0;
  }

  _hideShown() {
    const was = this.shown;
    this.shown = false;
    this.showUntil = 0;
    this.anchor = null;
    if (was) this.onHide();
  }

  _inPrimary(cur, b) {
    return !!cur && !!b && cur.x >= b.x && cur.x < b.x + b.width && cur.y >= b.y && cur.y < b.y + b.height;
  }

  /** Один тик опроса (вызывается по таймеру или вручную из теста). */
  tick() {
    const cfg = this.cfg();
    if (!this.ready()) {
      // Оверлей недоступен или идёт полное сканирование — не копим устаревшее состояние.
      if (this.shown || this.busy || this.lastCursor) this.reset();
      return;
    }
    if (!cfg.enabled) {
      if (this.shown || this.lastCursor || this.busy) this.reset();
      return;
    }
    const cur = this.getCursor();
    const b = this.getBounds();
    if (!this._inPrimary(cur, b)) {
      if (this.shown || this.lastCursor || this.busy) this.reset();
      return;
    }
    const now = this.now();

    // 1. Карточка уже на экране: держим её, пока курсор рядом с местом показа.
    if (this.shown) {
      if (this.showUntil && now >= this.showUntil) {
        this._hideShown();
        this._restAt(cur, now);
        return;
      }
      if (!this.anchor || dist(cur, this.anchor) > cfg.keepPx) {
        this._hideShown();
        this._restAt(cur, now);
      }
      return;
    }

    // 2. OCR уже идёт: не запускаем второй. Отменяем только при явном уводе курсора.
    if (this.busy) {
      if (this.scanPoint && dist(cur, this.scanPoint) > cfg.scanPx) {
        this._restAt(cur, now);
      }
      return;
    }

    // 3. Ждём остановки курсора: сдвиг больше movePx начинает отсчёт заново.
    if (!this.lastCursor) {
      this._restAt(cur, now);
      return;
    }
    if (dist(cur, this.lastCursor) > cfg.movePx) {
      this.lastCursor = { x: cur.x, y: cur.y };
      this.stillSince = now;
      this.missCount = 0;
      this.missUntil = 0;
      return;
    }
    // Мелкое дрожание в пределах movePx: следуем за курсором, но не сбрасываем покой.
    this.lastCursor = { x: cur.x, y: cur.y };
    if (now - this.stillSince < cfg.delayMs) return;
    if (now < this.missUntil) return;
    this._beginScan(cfg, { x: cur.x, y: cur.y });
  }

  _beginScan(cfg, point) {
    const seq = ++this.seq;
    this.busy = true;
    this.scanPoint = point;
    Promise.resolve()
      .then(() => this.scan(point, cfg))
      .then(
        res => {
          const text = typeof res === 'string' ? res : (res && res.text) || '';
          this._finishScan(seq, point, text);
        },
        () => this._finishScan(seq, point, ''),
      );
  }

  _finishScan(seq, point, text) {
    if (seq !== this.seq) return; // сканирование отменено (сдвиг/выключение/полный скан)
    this.busy = false;
    this.scanPoint = null;
    if (!this.ready()) return;
    const cfg = this.cfg();
    if (!cfg.enabled) {
      this.reset();
      return;
    }
    const now = this.now();
    const cur = this.getCursor();
    const b = this.getBounds();
    if (!this._inPrimary(cur, b) || dist(cur, point) > cfg.scanPx) {
      // Курсор ушёл во время OCR: старую карточку в новом месте не показываем.
      this._restAt(cur, now);
      return;
    }

    let card = null;
    try {
      card = this.resolve(text, { x: cur.x, y: cur.y });
    } catch {
      card = null;
    }

    if (!card) {
      // Возможно, игровая подсказка ещё не отрисовалась: повторяем позже.
      // После серии промахов не сдаёмся навсегда, а лишь увеличиваем паузу.
      this.missCount++;
      const base = cfg.missMs;
      const slow = Math.max(base * cfg.maxMisses, base * 3);
      this.missUntil = now + (this.missCount >= cfg.maxMisses ? slow : base);
      this.lastCursor = { x: cur.x, y: cur.y };
      return;
    }

    this.shown = true;
    this.showUntil = cfg.ttlSec > 0 ? now + cfg.ttlSec * 1000 : 0;
    this.anchor = { x: cur.x, y: cur.y };
    this.lastCursor = { x: cur.x, y: cur.y };
    this.missCount = 0;
    this.missUntil = 0;
    this.onShow({
      card,
      x: cur.x - b.x,
      y: cur.y - b.y,
      ttlSec: cfg.ttlSec,
    });
  }
}

module.exports = { IntelHover, DEFAULTS, dist };
