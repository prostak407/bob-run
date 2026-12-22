'use strict';
/**
 * OCR-сканер предметов (главный процесс).
 *
 * Полный скан (Alt+F): снимок основного экрана → Tesseract (английская модель, SPARSE_TEXT) →
 * разбор строк/слов с координатами → нечёткое сопоставление с названиями коллекций и каталога
 * (RU/EN-алиасы, точное вхождение или расстояние Левенштейна ≥ 0.82) → хиты с bbox в DIP-координатах
 * экрана, цветом сета/редкости, иконкой и полями каталога для карточки и Record.
 *
 * Режим подсказок при наведении использует только captureRegion() + recognizeText():
 * вырезает область вокруг курсора и отдаёт текст в intel-core.js (main.js).
 *
 * Приложение не читает память игры и не эмулирует ввод — только скриншот экрана.
 */
const { screen, desktopCapturer } = require('electron');

// tesseract.js тяжёлый и может отсутствовать в урезанной установке — тогда Scanner сообщит об ошибке при старте OCR.
let tesseract = null;
try {
  tesseract = require('tesseract.js');
} catch {
  tesseract = null;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

/** Нормализация названия для сравнения: нижний регистр, ё→е, только буквы и цифры (пробелы и знаки убираются). */
function norm(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^a-zа-я0-9]/g, '');
}

/** Расстояние Левенштейна (минимальное число вставок/удалений/замен) — мера схожести строк OCR и базы. */
function levenshtein(a, b) {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = new Array(n + 1);
  let cur = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[n];
}

/** Объединяющая рамка группы слов (для подсветки всей фразы «Ace's Dominion» целиком). */
function unionBBox(words) {
  const x0 = Math.min(...words.map(w => w.bbox.x0));
  const y0 = Math.min(...words.map(w => w.bbox.y0));
  const x1 = Math.max(...words.map(w => w.bbox.x1));
  const y1 = Math.max(...words.map(w => w.bbox.y1));
  return { x0, y0, x1, y1 };
}

/**
 * Достаёт строки с словами и координатами из результата Tesseract.
 * Разные версии tesseract.js возвращают blocks → paragraphs → lines → words, либо
 * плоские lines/words — поддерживаем оба формата, чтобы сканер не зависел от версии.
 */
function extractLines(data) {
  const lines = [];
  const push = (words, bbox) => {
    const clean = (words || [])
      .map(w => ({
        text: String(w.text || '').trim(),
        bbox: w.bbox,
        confidence: typeof w.confidence === 'number' ? w.confidence : 0,
      }))
      .filter(w => w.text && w.bbox);
    if (clean.length) lines.push({ words: clean, bbox });
  };

  if (Array.isArray(data.blocks)) {
    for (const block of data.blocks) {
      for (const par of block.paragraphs || []) {
        for (const line of par.lines || []) push(line.words, line.bbox);
      }
    }
  }
  if (!lines.length && Array.isArray(data.lines)) {
    for (const line of data.lines) push(line.words, line.bbox);
  }
  if (!lines.length && Array.isArray(data.words)) {
    for (const w of data.words) push([w], w.bbox);
  }
  return lines;
}

/** Все варианты названия предмета для OCR: явные aliases или русское и английское названия, без пустых и дублей. */
function aliasesOf(item) {
  const raw = Array.isArray(item.aliases) && item.aliases.length ? item.aliases : [item.name, item.nameEn];
  return [...new Set(raw.map(s => String(s || '').trim()).filter(Boolean))];
}

/**
 * Сопоставляет распознанные строки с базой предметов.
 * Для каждого предмета перебирает алиасы и окна из 1..N слов строки (N — число слов в алиасе ±1):
 *  - точное совпадение после norm → 1.0;
 *  - вхождение алиаса в склеенное окно слов → 0.94;
 *  - иначе сходство Левенштейна, если ≥ 0.82 (терпит ошибки OCR).
 * Лучшее окно даёт bbox в пикселях снимка; переводим его в DIP-координаты экрана (× dipW/imgW).
 * Дубли одного предмета в одной точке (±24px) схлопываются, остаётся лучший score.
 */
function matchItems(lines, items, cap) {
  const sx = cap.dipW / cap.imgW;
  const sy = cap.dipH / cap.imgH;
  const found = [];

  for (const line of lines) {
    const words = line.words.map(w => ({
      raw: w.text,
      norm: norm(w.text),
      bbox: w.bbox,
      conf: w.confidence,
    }));

    for (const item of items) {
      let best = null;

      // Название может быть на русском или английском (иконка/подсказка в игре) — пробуем все варианты.
      for (const alias of aliasesOf(item)) {
        const nameNorm = norm(alias);
        if (nameNorm.length < 3) continue;
        const nWords = Math.max(1, alias.trim().split(/\s+/).length);

        for (let start = 0; start < words.length; start++) {
          for (let w = Math.max(1, nWords - 1); w <= nWords + 1; w++) {
            if (start + w > words.length) continue;
            const slice = words.slice(start, start + w);
            const joined = slice.map(x => x.norm).join('');
            if (!joined) continue;

            let score = 0;
            if (joined === nameNorm) score = 1;
            else if (nameNorm.length >= 5 && joined.includes(nameNorm)) score = 0.94;
            else if (nameNorm.length >= 5 && joined.length >= 5) {
              const sim =
                1 - levenshtein(joined, nameNorm) / Math.max(joined.length, nameNorm.length);
              if (sim >= 0.82) score = sim;
            }
            if (score > 0) {
              const bbox = unionBBox(slice);
              if (!best || score > best.score) {
                best = {
                  alias,
                  score,
                  bbox,
                  text: slice.map(x => x.raw).join(' '),
                  conf: Math.round(slice.reduce((a, x) => a + x.conf, 0) / slice.length),
                };
              }
            }
          }
        }
      }

      if (!best) continue;
      const { x0, y0, x1, y1 } = best.bbox;
      const cx = (x0 + x1) / 2;
      const cy = (y0 + y1) / 2;
      const dup = found.find(
        h =>
          h.itemId === item.id &&
          Math.abs((h.bbox.x + h.bbox.w / 2) - cx * sx) < 24 &&
          Math.abs((h.bbox.y + h.bbox.h / 2) - cy * sy) < 24,
      );
      if (dup) {
        if (best.score > dup.score) {
          Object.assign(dup, itemFields(item), {
            score: Number(best.score.toFixed(2)),
            text: best.text,
            nameMatched: best.alias,
            rarity: item.rarity || '',
            bbox: { x: x0 * sx, y: y0 * sy, w: (x1 - x0) * sx, h: (y1 - y0) * sy },
          });
        }
        continue;
      }

      found.push({
        ...itemFields(item),
        nameMatched: best.alias,
        score: Number(best.score.toFixed(2)),
        conf: best.conf,
        text: best.text,
        bbox: { x: x0 * sx, y: y0 * sy, w: (x1 - x0) * sx, h: (y1 - y0) * sy },
      });
    }
  }

  return found.sort((a, b) => b.score - a.score).slice(0, 60);
}

/**
 * Поля найденного предмета: всё, что нужно карточке хита и таблице учёта
 * (цены коллекции/каталога, ТТХ оружия, описание, признак снаряжения).
 */
function itemFields(item) {
  return {
    itemId: item.id,
    name: item.name,
    nameEn: item.nameEn || '',
    rarity: item.rarity || '',
    setId: item.setId || '',
    qty: Number(item.qty) || 1,
    price: item.price,
    priceSrc: item.priceSrc || '',
    priceAvg: item.priceAvg != null ? item.priceAvg : null,
    priceMin: item.priceMin != null ? item.priceMin : null,
    priceMax: item.priceMax != null ? item.priceMax : null,
    img: item.img || item.iconOw || '',
    iconOw: item.iconOw || '',
    colorHint: item.colorHint || '',
    catalogId: item.catalogId || '',
    category: item.category || '',
    buy: item.buy != null ? item.buy : null,
    sell: item.sell != null ? item.sell : null,
    unlock: item.unlock != null ? item.unlock : null,
    desc: item.desc || '',
    descRu: item.descRu || '',
    weapon: item.weapon || null,
    isGear: !!item.isGear,
    owType: item.owType || '',
    owGroup: item.owGroup || '',
  };
}

/**
 * Обёртка над Tesseract и захватом экрана. Один экземпляр на приложение:
 * worker создаётся лениво (первый запуск скачивает eng-модель в cacheDir) и переиспользуется,
 * а все вызовы recognize идут через очередь enqueueOcr, потому что worker не переносит параллельные задачи.
 */
class Scanner {
  constructor({ getItems, getSets, getSettings, cacheDir, onProgress }) {
    this.getItems = getItems;
    this.getSets = getSets;
    this.getSettings = getSettings;
    this.cacheDir = cacheDir;
    this.onProgress = onProgress || (() => {});
    this.worker = null;
    this.workerPromise = null;
    // Tesseract worker не любит параллельные recognize: и полный скан, и подсказки
    // при наведении идут через одну очередь.
    this.ocrChain = Promise.resolve();
  }

  /** Ставит задачу OCR в последовательную очередь; ошибка одной задачи не ломает следующие. */
  enqueueOcr(task) {
    const run = this.ocrChain.then(task, task);
    this.ocrChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /**
   * Лениво создаёт worker Tesseract (eng, LSTM, режим разреженного текста — удобно для UI игры).
   * Параллельные вызовы ждут один и тот же промис; при ошибке он сбрасывается для повтора.
   */
  async ensureWorker() {
    if (this.worker) return this.worker;
    if (!tesseract) throw new Error('Модуль tesseract.js не установлен — сканер недоступен');
    if (!this.workerPromise) {
      this.workerPromise = tesseract
        .createWorker('eng', tesseract.OEM?.LSTM_ONLY ?? 1, {
          cachePath: this.cacheDir,
          logger: m => {
            if (m && m.status) this.onProgress({ status: m.status, progress: m.progress || 0 });
          },
        })
        .then(async w => {
          try {
            await w.setParameters({
              tessedit_pageseg_mode: tesseract.PSM?.SPARSE_TEXT ?? '11',
              preserve_interword_spaces: '1',
            });
          } catch {
            /* параметры не критичны */
          }
          this.worker = w;
          return w;
        })
        .catch(err => {
          this.workerPromise = null;
          throw err;
        });
    }
    return this.workerPromise;
  }

  /**
   * Полный снимок основного дисплея в физических пикселях (DIP × scaleFactor).
   * Возвращает PNG-буфер и размеры: imgW/imgH — пиксели снимка, dipW/dipH — логические координаты экрана.
   */
  async capture() {
    const display = screen.getPrimaryDisplay();
    const dipW = display.bounds.width;
    const dipH = display.bounds.height;
    const scale = display.scaleFactor || 1;

    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: {
        width: Math.round(dipW * scale),
        height: Math.round(dipH * scale),
      },
      fetchWindowIcons: false,
    });

    if (!sources.length) throw new Error('Не удалось получить изображение экрана');
    const source =
      sources.find(s => String(s.display_id) === String(display.id)) || sources[0];
    const image = source.thumbnail;
    if (!image || image.isEmpty()) throw new Error('Снимок экрана пустой');
    const size = image.getSize();
    return {
      buffer: image.toPNG(),
      imgW: size.width,
      imgH: size.height,
      dipW,
      dipH,
    };
  }

  /**
   * Снимок небольшой области основного экрана (в DIP-координатах относительно его bounds).
   * Возвращает PNG-буфер вырезанного куска — OCR получает только окрестность курсора.
   */
  async captureRegion(rect) {
    const display = screen.getPrimaryDisplay();
    const bounds = display.bounds;
    const fullW = Math.max(1, bounds.width);
    const fullH = Math.max(1, bounds.height);
    const r = rect || {};
    const x = Math.min(Math.max(0, Math.round(Number(r.x) || 0)), fullW - 1);
    const y = Math.min(Math.max(0, Math.round(Number(r.y) || 0)), fullH - 1);
    const w = Math.min(Math.max(1, Math.round(Number(r.width) || 0) || fullW - x), fullW - x);
    const h = Math.min(Math.max(1, Math.round(Number(r.height) || 0) || fullH - y), fullH - y);
    const scale = display.scaleFactor || 1;

    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: {
        width: Math.round(fullW * scale),
        height: Math.round(fullH * scale),
      },
      fetchWindowIcons: false,
    });
    if (!sources.length) throw new Error('Не удалось получить изображение экрана');
    const source = sources.find(s => String(s.display_id) === String(display.id)) || sources[0];
    const image = source.thumbnail;
    if (!image || image.isEmpty()) throw new Error('Снимок экрана пустой');
    const size = image.getSize();
    const sx = size.width / fullW;
    const sy = size.height / fullH;
    const px = Math.min(size.width - 1, Math.max(0, Math.round(x * sx)));
    const py = Math.min(size.height - 1, Math.max(0, Math.round(y * sy)));
    const pw = Math.min(size.width - px, Math.max(1, Math.round(w * sx)));
    const ph = Math.min(size.height - py, Math.max(1, Math.round(h * sy)));
    const cropped = image.crop({ x: px, y: py, width: pw, height: ph });
    if (!cropped || cropped.isEmpty()) throw new Error('Не удалось вырезать область экрана');
    const csize = cropped.getSize();
    return {
      buffer: cropped.toPNG(),
      imgW: csize.width,
      imgH: csize.height,
      dipW: w,
      dipH: h,
      x,
      y,
      width: w,
      height: h,
    };
  }

  /** Распознать готовый PNG-буфер (например, вырезку вокруг курсора). */
  async recognizeText(buffer) {
    const t0 = Date.now();
    await this.ensureWorker();
    const res = await this.enqueueOcr(() => this.worker.recognize(buffer, {}, { text: true }));
    return {
      text: String((res && res.data && res.data.text) || '').slice(0, 6000),
      ms: Date.now() - t0,
    };
  }

  /** Полный цикл: снимок экрана + OCR + сопоставление. */
  async scan() {
    const cap = await this.capture();
    return this.recognizeCapture(cap);
  }

  /**
   * Распознаёт готовый снимок: Tesseract с блоками (нужны координаты слов) → matchItems →
   * каждому хиту добавляет название сета и цвет: цвет сета для коллекций, иначе цвет редкости
   * (colorHint из каталога), иначе оранжевый по умолчанию.
   */
  async recognizeCapture(cap) {
    const t0 = Date.now();
    await this.ensureWorker();
    const { data } = await this.enqueueOcr(() =>
      this.worker.recognize(cap.buffer, {}, { text: true, blocks: true }),
    );

    const items = this.getItems();
    const sets = this.getSets();
    const hits = matchItems(extractLines(data), items, cap).map(h => {
      const set = sets.find(s => s.id === h.setId);
      // Цвет сета для коллекционных предметов; для остальных — цвет редкости из каталога.
      return { ...h, setName: set ? set.name : '', color: (set && set.color) || h.colorHint || '#ff9f1c' };
    });

    return {
      hits,
      ms: Date.now() - t0,
      text: String(data.text || '').slice(0, 6000),
      size: { width: cap.dipW, height: cap.dipH },
    };
  }

  /** Корректно останавливает worker Tesseract при выходе из приложения. */
  async terminate() {
    if (this.worker) {
      try {
        await this.worker.terminate();
      } catch {
        /* ignore */
      }
      this.worker = null;
      this.workerPromise = null;
    }
  }
}

module.exports = Scanner;
module.exports.matchItems = matchItems;
module.exports.itemFields = itemFields;
module.exports.norm = norm;
module.exports.aliasesOf = aliasesOf;
