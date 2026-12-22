/**
 * Поиск плиток инвентаря и распознавание предметов по иконкам (без OCR, по картинке).
 * Работает и в основном потоке (тесты), и в веб-воркере loot-worker.js (там через importScripts).
 * Формат картинок: { data: Uint8ClampedArray RGBA, width, height }.
 *
 * Пайплайн:
 *   1. findTiles() — находит квадратные/широкие цветные плитки редкости на кадре (вдвое уменьшенном),
 *      группирует связные области и оставляет плитки одной высоты (отсекает случайные пятна сцены);
 *   2. prepare() — заранее готовит шаблоны каждой иконки (обрезает по альфе, масштабирует в 6 вариантов);
 *   3. foreground() — вычитает градиент фона плитки, оставляя только предмет;
 *   4. ncc() — нормированная корреляция ячейки с иконкой, наложенной на тот же фон; лучшие
 *      кандидаты уточняются сдвигами ±2px, затем отсекаются по средней разнице цвета (diff).
 * Результат match(): { id, score, diff }, где score — корреляция (0..1), diff — средняя разница цвета (0..255).
 */
(function (root) {
  'use strict';

  // Плитка редкости: градиент от почти серого сверху до зелёного/фиолетового/синего снизу.
  function isTile(r, g, b) {
    if (Math.max(r, g, b) < 36 || Math.max(r, g, b) > 150) return false;
    return (g - r >= 3 && g - b >= 3) || (b - g >= 8 && r - g >= 3) || b - r >= 15;
  }

  /**
   * Находит на кадре прямоугольники плиток инвентаря.
   * Кадр прореживается шагом 2px; связные области цвета плитки (заливка стеком) дают
   * ограничивающие рамки. Оставляем только правдоподобные по размеру/форму/заполнению
   * и одной высоты (медиана), чтобы не подсвечивать случайные объекты сцены.
   */
  function findTiles(img) {
    const { data, width: W, height: H } = img, S = 2;
    const w = (W / S) | 0, h = (H / S) | 0, m = new Uint8Array(w * h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = (y * S * W + x * S) * 4;
        m[y * w + x] = isTile(data[i], data[i + 1], data[i + 2]) ? 1 : 0;
      }
    const boxes = [], st = [];
    for (let p = 0; p < m.length; p++) {
      if (!m[p]) continue;
      let x0 = w, y0 = h, x1 = 0, y1 = 0, n = 0;
      st.push(p); m[p] = 0;
      while (st.length) {
        const q = st.pop(), x = q % w, y = (q / w) | 0;
        n++;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        for (const k of [x > 0 ? q - 1 : -1, x < w - 1 ? q + 1 : -1, q - w, q + w])
          if (k >= 0 && k < m.length && m[k]) { m[k] = 0; st.push(k); }
      }
      const bw = (x1 - x0 + 1) * S, bh = (y1 - y0 + 1) * S, ratio = bw / bh;
      const square = ratio > 0.85 && ratio < 1.18, wide = ratio > 1.8 && ratio < 2.3;
      if (bh > H * 0.045 && bh < H * 0.12 && (square || wide) && n * S * S > bw * bh * 0.4 && y1 * S < H * 0.82)
        boxes.push({ x: x0 * S, y: y0 * S, w: bw, h: bh });
    }
    // Плитки инвентаря одной высоты: отсекаем случайные пятна сцены.
    const hs = boxes.map(b => b.h).sort((a, b) => a - b), med = hs[hs.length >> 1];
    return boxes.filter(b => Math.abs(b.h - med) < med * 0.12);
  }

  // Уменьшение области усреднением (box-фильтр): из (sx, sy, sw, sh) получаем dw×dh RGBA float.
  // Нужно, чтобы привести и ячейку экрана, и иконку к одному размеру 48px (H0).
  function resample(img, sx, sy, sw, sh, dw, dh) {
    const out = new Float32Array(dw * dh * 4), d = img.data;
    for (let y = 0; y < dh; y++)
      for (let x = 0; x < dw; x++) {
        const ax = Math.floor(sx + (x * sw) / dw), bx = Math.max(ax + 1, Math.floor(sx + ((x + 1) * sw) / dw));
        const ay = Math.floor(sy + (y * sh) / dh), by = Math.max(ay + 1, Math.floor(sy + ((y + 1) * sh) / dh));
        let n = 0; const s = [0, 0, 0, 0];
        for (let j = ay; j < by; j++)
          for (let i = ax; i < bx; i++) {
            if (i < 0 || j < 0 || i >= img.width || j >= img.height) continue;
            const p = (j * img.width + i) * 4;
            for (let c = 0; c < 4; c++) s[c] += d[p + c];
            n++;
          }
        for (let c = 0; c < 4; c++) out[(y * dw + x) * 4 + c] = n ? s[c] / n : 0;
      }
    return out;
  }

  const H0 = 48;
  const SCALES = [0.72, 0.78, 0.84, 0.9, 0.96, 1.02];

  // Шаблоны для плитки шириной W0: иконка обрезана по непрозрачной альфе (>40) и вписана
  // по центру в 6 масштабах (SCALES), чтобы предмет любого размера нашёл свой шаблон.
  // Возвращает массив Float32Array RGBA (W0×H0) или пустой массив, если иконка прозрачная.
  function prepare(icon, W0) {
    const { data, width, height } = icon;
    let x0 = width, y0 = height, x1 = 0, y1 = 0;
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++)
        if (data[(y * width + x) * 4 + 3] > 40) {
          if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        }
    const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
    if (cw < 2 || ch < 2) return [];
    return SCALES.map(sc => {
      const k = Math.min((W0 * sc) / cw, (H0 * sc) / ch);
      const tw = Math.min(W0, Math.round(cw * k)), th = Math.min(H0, Math.round(ch * k));
      const t = resample(icon, x0, y0, cw, ch, tw, th);
      const ox = (W0 - tw) >> 1, oy = (H0 - th) >> 1;
      const rgba = new Float32Array(W0 * H0 * 4);
      for (let y = 0; y < th; y++) rgba.set(t.subarray(y * tw * 4, (y + 1) * tw * 4), ((y + oy) * W0 + ox) * 4);
      return rgba;
    });
  }

  // Вычитаем градиент плитки: фон каждой строки — среднее цветов у левого и правого краёв
  // ячейки (без крайних 2px рамки), из которого вычитается пиксель. На выходе — только предмет
  // на прозрачном фоне (fg, RGB) и сам фон строк (bg) для обратного наложения шаблона.
  function foreground(cell, W0) {
    const fg = new Float32Array(W0 * H0 * 3), bg = new Float32Array(H0 * 3);
    for (let y = 0; y < H0; y++)
      for (let c = 0; c < 3; c++) {
        const b = (cell[(y * W0 + 2) * 4 + c] + cell[(y * W0 + W0 - 3) * 4 + c]) / 2;
        bg[y * 3 + c] = b;
        // Рамку плитки не сравниваем.
        for (let x = 2; x < W0 - 2; x++) fg[(y * W0 + x) * 3 + c] = y > 1 && y < H0 - 2 ? cell[(y * W0 + x) * 4 + c] - b : 0;
      }
    return { fg, bg };
  }

  /**
   * Нормированная корреляция (NCC) ячейки с шаблоном иконки, наложенным на тот же фон плитки:
   * v = alpha * (цвет иконки − фон строки). Так учитывается не только цвет, но и силуэт
   * предмета. dx/dy — сдвиг шаблона при уточнении; gray — сравнение по яркости (резерв).
   * Возвращает −1..1; 1 — идеальное совпадение.
   */
  function ncc({ fg, bg }, t, W0, dx = 0, dy = 0, gray = false) {
    let a = 0, b = 0, aa = 0, bb = 0, ab = 0;
    for (let y = 2; y < H0 - 2; y++)
      for (let x = 2; x < W0 - 2; x++) {
        const p = y * W0 + x, ty = Math.min(H0 - 1, Math.max(0, y - dy)), q = ty * W0 + Math.min(W0 - 1, Math.max(0, x - dx));
        const al = t[q * 4 + 3] / 255;
        for (let c = 0; c < 3; c++) {
          let u = fg[p * 3 + c], v = al * (t[q * 4 + c] - bg[y * 3 + c]);
          if (gray) {
            u = (fg[p * 3] + fg[p * 3 + 1] + fg[p * 3 + 2]) / 3;
            v = al * ((t[q * 4] + t[q * 4 + 1] + t[q * 4 + 2]) / 3 - (bg[y * 3] + bg[y * 3 + 1] + bg[y * 3 + 2]) / 3);
          }
          a += u; b += v; aa += u * u; bb += v * v; ab += u * v;
        }
      }
    const n = (W0 - 4) * (H0 - 4) * 3;
    const den = Math.sqrt((aa - (a * a) / n) * (bb - (b * b) / n));
    return den > 0 ? (ab - (a * b) / n) / den : 0;
  }

  /**
   * Создаёт функцию match(img, box) для набора иконок [{ id, data, width, height }].
   * Шаблоны готовятся лениво и кэшируются отдельно для квадратных (48×48) и широких (96×48)
   * плиток. Сначала грубый проход по всем шаблонам, затем уточнение 12 лучших сдвигами
   * ±2px с шагом 2 и расчёт diff — средней разницы цвета по непрозрачным пикселям иконки.
   */
  function createMatcher(icons) {
    const cache = {};
    return function match(img, box) {
      const W0 = box.w / box.h > 1.5 ? H0 * 2 : H0;
      const set = cache[W0] || (cache[W0] = icons.map(i => ({ id: i.id, t: prepare(i, W0) })));
      const cell = foreground(resample(img, box.x, box.y, box.w, box.h, W0, H0), W0);
      let id = null, score = 0, best = null;
      for (const e of set)
        for (const t of e.t) {
          const s = ncc(cell, t, W0);
          if (s > score) { score = s; id = e.id; best = t; }
        }
      // Уточняем лучших кандидатов со сдвигом (предмет на плитке может быть смещён на пару пикселей).
      const top = [];
      for (const e of set) for (const t of e.t) top.push({ e, t, s: ncc(cell, t, W0) });
      top.sort((a, b) => b.s - a.s);
      for (const c of top.slice(0, 12))
        for (let dy = -2; dy <= 2; dy += 2)
          for (let dx = -2; dx <= 2; dx += 2) {
            const s = ncc(cell, c.t, W0, dx, dy);
            if (s > score) { score = s; id = c.e.id; best = c.t; }
          }
      // Средняя разница цвета по пикселям самой иконки: отсекает «похожие по форме».
      let diff = 0, n = 0;
      if (best)
        for (let p = 0; p < W0 * H0; p++) {
          if (best[p * 4 + 3] < 230) continue;
          const y = (p / W0) | 0;
          for (let c = 0; c < 3; c++) diff += Math.abs(cell.fg[p * 3 + c] + cell.bg[y * 3 + c] - best[p * 4 + c]);
          n += 3;
        }
      return { id, score, diff: n ? diff / n : 255 };
    };
  }

  const api = { findTiles, createMatcher };
  if (typeof module !== 'undefined') module.exports = api;
  else root.RRIcons = api;
})(this);
