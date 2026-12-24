/**
 * Поиск плиток инвентаря и распознавание предметов по иконкам (без OCR, по картинке).
 * Работает и в основном потоке (тесты), и в веб-воркере loot-worker.js (там через importScripts).
 * Формат картинок: { data: Uint8ClampedArray RGBA, width, height }.
 *
 * Пайплайн:
 *   1. findTiles() — находит квадратные/широкие цветные плитки редкости на кадре (вдвое уменьшенном),
 *      группирует связные области и оставляет плитки одной высоты (отсекает случайные пятна сцены);
 *   2. prepare() — заранее готовит шаблоны каждой иконки (обрезает по альфе, масштабирует
 *      в 10 вариантов для квадратных плиток и 6 для широких) и их грубые сетки 12×12;
 *   3. foreground() — вычитает градиент фона плитки, оставляя только предмет;
 *   4. coarseCorr() — дешёвая корреляция по 12×12: для каждой иконки берётся лучший масштаб,
 *      из всех иконок отбираются COARSE_ICONS лучших кандидатов;
 *   5. ncc() — точная нормированная корреляция ячейки 48px с иконкой, наложенной на тот же фон
 *      плитки; для лучших SCALE_TOP иконок совместно перебираются три лучших масштаба и сдвиги
 *      ±1px, чтобы не потерять верную иконку при смещении;
 *   6. проверка лучших VERIFY_TOP иконок на 96px (вдвое крупнее): мелкие детали (номера и эмблемы
 *      ключей) на 48px почти неразличимы, и без этого ключ одного здания мог «перескочить»
 *      на ключ другого. Итоговые score и diff считаются на 96px. Для не-ключей с уверенным
 *      лидером на 48px дорогая проверка пропускается — это сильно ускоряет кадр.
 * Результат matchDetailed(): [{ id, score, diff }, …] по убыванию score; match() — лучший вариант.
 */
(function (root) {
  'use strict';

  // Плитка редкости: градиент от почти серого сверху до цветного (редкость) снизу.
  // Поддерживаем зелёные, фиолетовые, синие/серо-голубые, золотые и красные плитки:
  // раньше золотые (легендарные) и красные (экзотические) вообще не попадали в маску.
  function isTile(r, g, b) {
    const mx = Math.max(r, g, b);
    if (mx < 36 || mx > 170) return false;
    if (g - r >= 3 && g - b >= 3) return true; // зелёная (необычная)
    if (b - g >= 8 && r - g >= 3) return true; // фиолетовая (эпическая)
    if (b - r >= 15) return true; // синяя (редкая) / серо-голубая (обычная)
    if (r - b >= 25 && g - b >= 15 && r - g <= 55) return true; // золотая (легендарная)
    if (r - g >= 30 && r - b >= 30) return true; // красная (экзотическая)
    return false;
  }

  /**
   * Находит на кадре прямоугольники плиток инвентаря.
   * Кадр прореживается шагом 2px; связные области цвета плитки (заливка стеком) дают
   * ограничивающие рамки. Оставляем только правдоподобные по размеру/форме/заполнению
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
    const minH = H * 0.045, maxH = H * 0.12, bottomLimit = H * 0.82;
    // Цветная часть градиента не доходит до верхнего серого края плитки, поэтому
    // рамку восстанавливаем по ширине: квадратная плитка имеет высоту width,
    // широкая (2:1) — width/2. Иначе золотые/красные/серые плитки отсекались
    // как «не квадратные», а у остальных обрезалась верхняя часть иконки.
    const fits = (h, bottom) => h > minH && h < maxH && bottom - h >= 0;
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
      const bw = (x1 - x0 + 1) * S, bh = (y1 - y0 + 1) * S;
      const bottom = (y1 + 1) * S;
      if (y1 * S >= bottomLimit) continue;
      const squareH = bw, wideH = Math.round(bw / 2);
      const sqOk = fits(squareH, bottom), wdOk = fits(wideH, bottom);
      if (!sqOk && !wdOk) continue;
      // Если по размерам подходят оба варианта — смотрим на долю цветной части:
      // у квадратной плитки она обычно > 0.55 ширины (даже у серой обычной),
      // у широкой 2:1 — не больше половины.
      const hh = sqOk && wdOk ? (bh > bw * 0.52 ? squareH : wideH) : sqOk ? squareH : wideH;
      // Цветная область должна помещаться в восстановленную плитку и быть достаточно плотной.
      if (bh > hh * 1.08 || n * S * S <= bw * hh * 0.25) continue;
      boxes.push({ x: x0 * S, y: bottom - hh, w: bw, h: hh });
    }
    // Плитки инвентаря одной высоты: отсекаем случайные пятна сцены.
    const hs = boxes.map(b => b.h).sort((a, b) => a - b), med = hs[hs.length >> 1];
    return boxes.filter(b => Math.abs(b.h - med) < med * 0.12);
  }

  // Уменьшение области усреднением (box-фильтр): из (sx, sy, sw, sh) получаем dw×dh RGBA float.
  // Нужно, чтобы привести и ячейку экрана, и иконку к одному размеру (48px или 96px).
  // Цвет усредняется с весом по альфе: иначе прозрачные пиксели (0,0,0,0) вокруг иконки
  // подмешивали чёрный и у тонких предметов (цепочки ожерелий, ключи) края темнели,
  // и шаблон переставал совпадать с нарисованной на плитке иконкой.
  function resample(img, sx, sy, sw, sh, dw, dh) {
    const out = new Float32Array(dw * dh * 4), d = img.data;
    for (let y = 0; y < dh; y++)
      for (let x = 0; x < dw; x++) {
        const ax = Math.floor(sx + (x * sw) / dw), bx = Math.max(ax + 1, Math.floor(sx + ((x + 1) * sw) / dw));
        const ay = Math.floor(sy + (y * sh) / dh), by = Math.max(ay + 1, Math.floor(sy + ((y + 1) * sh) / dh));
        let n = 0, sr = 0, sg = 0, sb = 0, sa = 0;
        for (let j = ay; j < by; j++)
          for (let i = ax; i < bx; i++) {
            if (i < 0 || j < 0 || i >= img.width || j >= img.height) continue;
            const p = (j * img.width + i) * 4, a = d[p + 3];
            sr += d[p] * a; sg += d[p + 1] * a; sb += d[p + 2] * a; sa += a;
            n++;
          }
        const q = (y * dw + x) * 4;
        if (sa > 0) { out[q] = sr / sa; out[q + 1] = sg / sa; out[q + 2] = sb / sa; out[q + 3] = sa / n; }
        else if (n) { out[q] = out[q + 1] = out[q + 2] = out[q + 3] = 0; }
      }
    return out;
  }

  const H0 = 48;
  // Блок усреднения для грубого представления: 48/4 = 12 (сетка 12×12 или 24×12).
  // Сетка 8×8 (B=6) плохо различала тонкие иконки: у ожерелья верный шаблон был лишь
  // 62-м по грубой корреляции и не попадал в отбор.
  const B = 4;
  // Плотная сетка масштабов: шаг 0.035, максимальная ошибка ~1.7%. Раньше шаг был 0.06,
  // и ключи, нарисованные между шаблонами, «перескакивали» на ключ другого здания.
  const SCALES = [0.72, 0.755, 0.79, 0.825, 0.86, 0.895, 0.93, 0.965, 1.0, 1.035];
  // Широкие плитки 2:1 встречаются редко, поэтому для них хватает шести масштабов
  // (шаблоны 96×48 вчетверо тяжелее квадратных).
  const WIDE_SCALES = [0.72, 0.78, 0.84, 0.9, 0.96, 1.02];
  const COARSE_ICONS = 32; // сколько иконок проходит грубый отбор на точную NCC
  const SCALE_TOP = 8; // сколько лучших иконок получают совместный поиск масштаба и сдвига
  const SCALES_PER_TOP = 3; // сколько лучших масштабов каждой иконки перебирается со сдвигами
  const VERIFY_TOP = 4; // сколько лучших проходит полное уточнение масштаба и сдвига на 96px
  const HI_CACHE_MAX = 480; // потолок кэша шаблонов 96px (штук)
  // Уверенного лидера на 48px перепроверять на 96px не нужно; проверка включается
  // для ключей (их мелкие цифры и эмблемы на 48px неразличимы) и при близких баллах.
  const AMBIG_MARGIN = 0.1; // разница баллов лидера и второго, ниже которой плитка спорная
  const AMBIG_SCORE = 0.8; // балл лидера ниже этого тоже считается спорным

  /** Границы непрозрачной части иконки (alpha > 40) или null, если картинка пустая. */
  function alphaBox(icon) {
    const { data, width, height } = icon;
    let x0 = width, y0 = height, x1 = -1, y1 = -1;
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++)
        if (data[(y * width + x) * 4 + 3] > 40) {
          if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        }
    if (x1 < x0) return null;
    return { x0, y0, cw: x1 - x0 + 1, ch: y1 - y0 + 1 };
  }

  /**
   * Строит грубое представление шаблона: для каждого блока B×B хранит
   * alpha*цвет (три канала, 0..255) и alpha (0..1), а также заранее считает
   * построчные суммы по каналам. Эти суммы не зависят от ячейки плитки, поэтому
   * в coarseCorr() суммы для формул корреляции собираются по строкам, а не по
   * всем блокам каждый раз — так грубый отбор всех 579 иконок стал вдвое быстрее.
   */
  function makeTemplate(rgba, W0, H1, sc) {
    const cw = W0 / B, ch = H1 / B;
    const coarse = new Float32Array(cw * ch * 4);
    const inv = 1 / (B * B), invA = inv / 255;
    // Пиксели шаблона уже предумножены на альфу: [a, r·a, g·a, b·a] (байты 0..255).
    for (let cy = 0; cy < ch; cy++)
      for (let cx = 0; cx < cw; cx++) {
        let sr = 0, sg = 0, sb = 0, sa = 0;
        for (let y = cy * B; y < (cy + 1) * B; y++)
          for (let x = cx * B; x < (cx + 1) * B; x++) {
            const p = (y * W0 + x) * 4;
            sa += rgba[p]; sr += rgba[p + 1]; sg += rgba[p + 2]; sb += rgba[p + 3];
          }
        const q = (cy * cw + cx) * 4;
        coarse[q] = sr * inv; coarse[q + 1] = sg * inv; coarse[q + 2] = sb * inv; coarse[q + 3] = sa * invA;
      }
    // row[cy*11 + k]: 0 — Σa, 1 — Σa², 2..4 — Σr, 5..7 — Σr², 8..10 — Σ(r·a).
    const row = new Float32Array(ch * 11);
    const totR = new Float32Array(3), totR2 = new Float32Array(3);
    for (let cy = 0; cy < ch; cy++) {
      const o = cy * 11;
      for (let cx = 0; cx < cw; cx++) {
        const q = (cy * cw + cx) * 4, a = coarse[q + 3];
        row[o] += a; row[o + 1] += a * a;
        for (let c = 0; c < 3; c++) {
          const v = coarse[q + c];
          row[o + 2 + c] += v; row[o + 5 + c] += v * v; row[o + 8 + c] += v * a;
        }
      }
      for (let c = 0; c < 3; c++) { totR[c] += row[o + 2 + c]; totR2[c] += row[o + 5 + c]; }
    }
    return { rgba, coarse, row, totR, totR2, cw, ch, sc };
  }

  /**
   * Один шаблон иконки заданного масштаба sc в поле W0×H1 (иконка по центру).
   * Кроме пикселей возвращает прямоугольник x0..x1, y0..y1, где шаблон ненулевой:
   * NCC и colorDiff считают только по нему, не тратя время на пустой фон вокруг.
   */
  function prepareAt(icon, box, W0, H1, sc, withCoarse) {
    const { data, width, height } = icon;
    const { x0, y0, cw, ch } = box;
    const k = Math.min((W0 * sc) / cw, (H1 * sc) / ch);
    const tw = Math.max(1, Math.min(W0, Math.round(cw * k)));
    const th = Math.max(1, Math.min(H1, Math.round(ch * k)));
    const t = resample(icon, x0, y0, cw, ch, tw, th);
    const ox = (W0 - tw) >> 1, oy = (H1 - th) >> 1;
    // Uint8ClampedArray вместо Float32: в 4 раза меньше памяти (шаблоны всех 579 иконок
    // занимали ~130 МБ и вызывали паузы сборщика мусора). Пиксели хранятся предумноженными
    // на альфу: [a, r·a, g·a, b·a] — так NCC не делит на 255 внутри самого горячего цикла.
    const rgba = new Uint8ClampedArray(W0 * H1 * 4);
    for (let y = 0; y < th; y++)
      for (let x = 0; x < tw; x++) {
        const s = (y * tw + x) * 4, d = ((y + oy) * W0 + (x + ox)) * 4;
        const a = t[s + 3], k = a / 255;
        rgba[d] = a; rgba[d + 1] = t[s] * k; rgba[d + 2] = t[s + 1] * k; rgba[d + 3] = t[s + 2] * k;
      }
    const rect = { x0: ox, y0: oy, x1: ox + tw - 1, y1: oy + th - 1 };
    if (!withCoarse) return { rgba, sc, ...rect };
    return { ...makeTemplate(rgba, W0, H1, sc), ...rect };
  }

  /**
   * Шаблон иконки с билинейной выборкой из исходника (без промежуточного буфера).
   * Нужен для проверки на увеличенном размере: плитка в игре и в тесте получается именно
   * билинейным растяжением иконки, поэтому при совпадении масштаба шаблон почти пиксель
   * в пиксель совпадает с плиткой, а готовится в разы быстрее усреднения по блокам.
   */
  function prepareBilinear(icon, box, W0, H1, sc) {
    const { data, width, height } = icon;
    const { x0, y0, cw, ch } = box;
    const k = Math.min((W0 * sc) / cw, (H1 * sc) / ch);
    const tw = Math.max(1, Math.min(W0, Math.round(cw * k)));
    const th = Math.max(1, Math.min(H1, Math.round(ch * k)));
    const ox = (W0 - tw) >> 1, oy = (H1 - th) >> 1;
    const rgba = new Uint8ClampedArray(W0 * H1 * 4);
    const xMax = x0 + cw - 1, yMax = y0 + ch - 1;
    const sxStep = cw / tw, syStep = ch / th;
    for (let y = 0; y < th; y++) {
      let fy = y0 + (y + 0.5) * syStep - 0.5;
      let iy = Math.floor(fy);
      if (iy < y0) { iy = y0; fy = y0; } else if (iy > yMax) { iy = yMax; fy = yMax; }
      const iy1 = Math.min(yMax, iy + 1), ay = fy - iy;
      const row0 = iy * width, row1 = iy1 * width;
      for (let x = 0; x < tw; x++) {
        let fx = x0 + (x + 0.5) * sxStep - 0.5;
        let ix = Math.floor(fx);
        if (ix < x0) { ix = x0; fx = x0; } else if (ix > xMax) { ix = xMax; fx = xMax; }
        const ix1 = Math.min(xMax, ix + 1), ax = fx - ix;
        const p00 = (row0 + ix) * 4, p10 = (row0 + ix1) * 4, p01 = (row1 + ix) * 4, p11 = (row1 + ix1) * 4;
        const w00 = (1 - ax) * (1 - ay), w10 = ax * (1 - ay), w01 = (1 - ax) * ay, w11 = ax * ay;
        const a = data[p00 + 3] * w00 + data[p10 + 3] * w10 + data[p01 + 3] * w01 + data[p11 + 3] * w11;
        const r = data[p00] * w00 + data[p10] * w10 + data[p01] * w01 + data[p11] * w11;
        const g = data[p00 + 1] * w00 + data[p10 + 1] * w10 + data[p01 + 1] * w01 + data[p11 + 1] * w11;
        const b = data[p00 + 2] * w00 + data[p10 + 2] * w10 + data[p01 + 2] * w01 + data[p11 + 2] * w11;
        const d = ((y + oy) * W0 + x + ox) * 4, k2 = a / 255;
        rgba[d] = a; rgba[d + 1] = r * k2; rgba[d + 2] = g * k2; rgba[d + 3] = b * k2;
      }
    }
    return { rgba, sc, x0: ox, y0: oy, x1: ox + tw - 1, y1: oy + th - 1 };
  }

  /**
   * Шаблоны для плитки шириной W0: иконка обрезана по непрозрачной альфе (>40) и вписана
   * по центру в набор масштабов (SCALES для квадратных, WIDE_SCALES для широких плиток),
   * чтобы предмет любого размера нашёл свой шаблон.
   */
  function prepare(icon, W0, scales) {
    const box = alphaBox(icon);
    if (!box) return [];
    return (scales || (W0 > H0 ? WIDE_SCALES : SCALES)).map(sc => prepareAt(icon, box, W0, H0, sc, true));
  }

  /**
   * Вычитает градиент плитки: фон каждой строки — среднее цветов у левого и правого краёв
   * ячейки (без крайних 2px рамки), из которого вычитается пиксель. На выходе — только предмет
   * на прозрачном фоне (fg, RGB), фон строк (bg) и их грубые сетки (cfg, cbg).
   */
  function foreground(cell, W0, H1) {
    const fg = new Float32Array(W0 * H1 * 3), bg = new Float32Array(H1 * 3);
    for (let y = 0; y < H1; y++)
      for (let c = 0; c < 3; c++) {
        const b = (cell[(y * W0 + 2) * 4 + c] + cell[(y * W0 + W0 - 3) * 4 + c]) / 2;
        bg[y * 3 + c] = b;
        // Рамку плитки не сравниваем.
        for (let x = 2; x < W0 - 2; x++) fg[(y * W0 + x) * 3 + c] = y > 1 && y < H1 - 2 ? cell[(y * W0 + x) * 4 + c] - b : 0;
      }
    const cw = W0 / B, ch = H1 / B;
    const cfg = new Float32Array(cw * ch * 3), cbg = new Float32Array(ch * 3);
    const invBlock = 1 / (B * B);
    for (let cy = 0; cy < ch; cy++) {
      for (let c = 0; c < 3; c++) {
        let s = 0;
        for (let y = cy * B; y < (cy + 1) * B; y++) s += bg[y * 3 + c];
        cbg[cy * 3 + c] = s / B;
      }
      for (let cx = 0; cx < cw; cx++)
        for (let c = 0; c < 3; c++) {
          let s = 0;
          for (let y = cy * B; y < (cy + 1) * B; y++)
            for (let x = cx * B; x < (cx + 1) * B; x++) s += fg[(y * W0 + x) * 3 + c];
          cfg[(cy * cw + cx) * 3 + c] = s * invBlock;
        }
    }
    let sf = 0, sff = 0;
    for (let i = 0; i < cfg.length; i++) { const v = cfg[i]; sf += v; sff += v * v; }
    return { fg, bg, cfg, cbg, cw, ch, sf, sff };
  }

  // Грубая корреляция 12×12 (24×12): предсказанный вклад шаблона = alpha*цвет − alpha*фон.
  // В ~100 раз дешевле полной NCC и надёжно отбирает кандидатов для точной проверки.
  // Суммы по блокам для sb/sbb собираются из заранее посчитанных построчных сумм шаблона,
  // в цикле по блокам остаётся только скалярное произведение с ячейкой (sfb).
  function coarseCorr(cell, t) {
    const co = t.coarse, row = t.row, cw = cell.cw, ch = cell.ch, cbg = cell.cbg, cfg = cell.cfg;
    const totR = t.totR, totR2 = t.totR2;
    let sb = 0, sbb = 0, sfb = 0;
    for (let c = 0; c < 3; c++) {
      let sr = 0, sra = 0, saa = 0;
      for (let cy = 0; cy < ch; cy++) {
        const b = cbg[cy * 3 + c], o = cy * 11;
        sr += b * row[o];
        sra += b * row[o + 8 + c];
        saa += b * b * row[o + 1];
      }
      sb += totR[c] - sr;
      sbb += totR2[c] - 2 * sra + saa;
    }
    for (let cy = 0; cy < ch; cy++) {
      const br = cbg[cy * 3], bgc = cbg[cy * 3 + 1], bb = cbg[cy * 3 + 2];
      for (let cx = 0; cx < cw; cx++) {
        const p = (cy * cw + cx) * 4, q = (cy * cw + cx) * 3, a = co[p + 3];
        sfb += cfg[q] * (co[p] - a * br) + cfg[q + 1] * (co[p + 1] - a * bgc) + cfg[q + 2] * (co[p + 2] - a * bb);
      }
    }
    const n = cw * ch * 3;
    const va = cell.sff - (cell.sf * cell.sf) / n;
    const vb2 = sbb - (sb * sb) / n;
    if (va <= 0 || vb2 <= 0) return 0;
    return (sfb - (cell.sf * sb) / n) / Math.sqrt(va * vb2);
  }

  /**
   * Нормированная корреляция (NCC) ячейки с шаблоном иконки, наложенным на тот же фон плитки:
   * v = alpha * (цвет иконки − фон строки). Учитывает и цвет, и силуэт предмета.
   * dx/dy — сдвиг шаблона в пикселях ячейки; выходящие за край пиксели не учитываются.
   * Считается только по прямоугольнику шаблона (t.x0..x1, t.y0..y1): пустой фон вокруг
   * иконки не размывает корреляцию и не тратит время.
   * Возвращает −1..1; 1 — идеальное совпадение.
   */
  // 1/255 для перевода фона строки в 0..1 — считается один раз на строку, не на пиксель.
  const INV255 = 1 / 255;

  function ncc(cell, t, W0, dx, dy, H1) {
    const fg = cell.fg, bg = cell.bg, tr = t.rgba;
    // Рамка 2px не сравнивается; шаблон должен оставаться в пределах 0..W0-1 / 0..H1-1.
    let xa = t.x0 + dx, xb = t.x1 + dx, ya = t.y0 + dy, yb = t.y1 + dy;
    if (xa < 2) xa = 2;
    if (xb > W0 - 3) xb = W0 - 3;
    if (ya < 2) ya = 2;
    if (yb > H1 - 3) yb = H1 - 3;
    let a = 0, b = 0, aa = 0, bb = 0, ab = 0;
    for (let y = ya; y <= yb; y++) {
      const br = bg[y * 3] * INV255, bgc = bg[y * 3 + 1] * INV255, bbv = bg[y * 3 + 2] * INV255;
      const ty = y - dy;
      for (let x = xa; x <= xb; x++) {
        const tx = x - dx;
        const p = (y * W0 + x) * 3, q = (ty * W0 + tx) * 4;
        // tr[q] — альфа 0..255, tr[q+1..3] — цвет, уже умноженный на альфу.
        const al = tr[q];
        let u = fg[p], v = tr[q + 1] - al * br;
        a += u; b += v; aa += u * u; bb += v * v; ab += u * v;
        u = fg[p + 1]; v = tr[q + 2] - al * bgc;
        a += u; b += v; aa += u * u; bb += v * v; ab += u * v;
        u = fg[p + 2]; v = tr[q + 3] - al * bbv;
        a += u; b += v; aa += u * u; bb += v * v; ab += u * v;
      }
    }
    const n = (xb - xa + 1) * (yb - ya + 1) * 3;
    if (n <= 0) return 0;
    const den = (aa - (a * a) / n) * (bb - (b * b) / n);
    return den > 0 ? (ab - (a * b) / n) / Math.sqrt(den) : 0;
  }

  // Средняя разница цвета по непрозрачным пикселям иконки (с учётом её сдвига dx/dy):
  // отсекает «похожие по форме, но другого цвета» иконки. Тоже только по прямоугольнику шаблона.
  function colorDiff(cell, t, W0, dx, dy, H1) {
    const fg = cell.fg, bg = cell.bg, tr = t.rgba;
    let diff = 0, n = 0;
    let xa = t.x0 + dx, xb = t.x1 + dx, ya = t.y0 + dy, yb = t.y1 + dy;
    if (xa < 0) xa = 0;
    if (xb >= W0) xb = W0 - 1;
    if (ya < 0) ya = 0;
    if (yb >= H1) yb = H1 - 1;
    for (let y = ya; y <= yb; y++) {
      const ty = y - dy, br = bg[y * 3] * INV255, bgc = bg[y * 3 + 1] * INV255, bbv = bg[y * 3 + 2] * INV255;
      for (let x = xa; x <= xb; x++) {
        const tx = x - dx;
        const q = (ty * W0 + tx) * 4;
        const al = tr[q];
        if (al < 230) continue;
        // Ожидаемый вклад предмета = цвет·альфа − альфа·фон = (tr[q+1] − al·фон).
        const p = (y * W0 + x) * 3;
        diff += Math.abs(fg[p] - (tr[q + 1] - al * br)) + Math.abs(fg[p + 1] - (tr[q + 2] - al * bgc)) + Math.abs(fg[p + 2] - (tr[q + 3] - al * bbv));
        n += 3;
      }
    }
    return n ? diff / n : 255;
  }

  /**
   * Создаёт функцию matchDetailed(img, box) для набора иконок [{ id, data, width, height }].
   * Шаблоны 48px готовятся лениво и кэшируются отдельно для квадратных (48×48) и широких
   * (96×48) плиток; шаблоны 96px для проверки лучших создаются по требованию и кэшируются.
   * Возвращает до REFINE_TOP кандидатов [{ id, score, diff }] по убыванию score.
   */
  function createDetailedMatcher(icons) {
    const cache = {};
    const iconById = new Map();
    const hiCache = new Map(); // ключ «W0:id@масштаб» → шаблон 96px

    function templateSet(W0) {
      if (cache[W0]) return cache[W0];
      const groups = [];
      for (const icon of icons) {
        const box = alphaBox(icon);
        if (!box) continue;
        iconById.set(icon.id, { icon, box });
        const list = prepare(icon, W0);
        if (!list.length) continue;
        for (const t of list) t.id = icon.id;
        groups.push({ id: icon.id, key: !!icon.key, list });
      }
      // Буферы для отбора создаются один раз на форму плитки и переиспользуются между кадрами.
      const set = {
        groups,
        cs: new Float32Array(COARSE_ICONS), // лучший грубый балл иконки
        cg: new Int32Array(COARSE_ICONS), // номер группы (иконки)
        fs: new Float32Array(COARSE_ICONS), // точная NCC без сдвига (лучший масштаб)
        t3i: new Int32Array(COARSE_ICONS * SCALES_PER_TOP), // лучшие масштабы без сдвига (индексы в list)
      };
      cache[W0] = set;
      return set;
    }

    /** Шаблон иконки на 96px (или 192×96 для широких плиток) для проверки кандидата. */
    function hiTemplate(grp, sc, W0) {
      const key = `${W0}:${grp.id}@${sc.toFixed(4)}`;
      let t = hiCache.get(key);
      if (t) return t;
      const src = iconById.get(grp.id);
      t = prepareBilinear(src.icon, src.box, W0 * 2, H0 * 2, sc);
      if (hiCache.size >= HI_CACHE_MAX) hiCache.delete(hiCache.keys().next().value);
      hiCache.set(key, t);
      return t;
    }

    return function matchDetailed(img, box) {
      const W0 = box.w / box.h > 1.5 ? H0 * 2 : H0;
      const set = templateSet(W0);
      const groups = set.groups, G = groups.length;
      const cell = foreground(resample(img, box.x, box.y, box.w, box.h, W0, H0), W0, H0);

      // 1. Грубый отбор по иконкам (12×12): у каждой иконки берём лучший по корреляции
      //    масштаб и держим COARSE_ICONS иконок с наибольшим баллом. Шаблоны отбираются
      //    с группировкой по иконке: иначе десять масштабов пары «похожих» иконок
      //    вытесняли из топа остальные, и тонкие иконки (ожерелье, ключи) не доходили до NCC.
      let nC = 0, worstIdx = 0, worstVal = -2;
      for (let g = 0; g < G; g++) {
        const list = groups[g].list;
        let s1 = -2;
        for (let j = 0; j < list.length; j++) {
          const s = coarseCorr(cell, list[j]);
          if (s > s1) s1 = s;
        }
        if (nC < COARSE_ICONS) {
          set.cs[nC] = s1; set.cg[nC] = g;
          nC++;
          if (nC === COARSE_ICONS) {
            worstIdx = 0; worstVal = set.cs[0];
            for (let j = 1; j < COARSE_ICONS; j++) if (set.cs[j] < worstVal) { worstVal = set.cs[j]; worstIdx = j; }
          }
        } else if (s1 > worstVal) {
          set.cs[worstIdx] = s1; set.cg[worstIdx] = g;
          worstIdx = 0; worstVal = set.cs[0];
          for (let j = 1; j < COARSE_ICONS; j++) if (set.cs[j] < worstVal) { worstVal = set.cs[j]; worstIdx = j; }
        }
      }

      // 2. Точная NCC без сдвига по всем масштабам каждой отобранной иконки. Раньше
      //    брались только два лучших по грубой сетке масштаба, но у тонких ключей
      //    12×12 путала масштабы, и верный ключ получал заниженный балл и не попадал
      //    в число SCALE_TOP. Полный перебор масштабов на 48px стоит доли миллисекунды.
      //    Запоминаем три лучших масштаба: со сдвигами на шаге 3 хватит их.
      for (let k = 0; k < nC; k++) {
        const list = groups[set.cg[k]].list;
        let s1 = -2, s2 = -2, s3 = -2, i1 = 0, i2 = 0, i3 = 0;
        for (let j = 0; j < list.length; j++) {
          const s = ncc(cell, list[j], W0, 0, 0, H0);
          if (s > s1) { s3 = s2; i3 = i2; s2 = s1; i2 = i1; s1 = s; i1 = j; }
          else if (s > s2) { s3 = s2; i3 = i2; s2 = s; i2 = j; }
          else if (s > s3) { s3 = s; i3 = j; }
        }
        set.fs[k] = s1;
        const o = k * SCALES_PER_TOP;
        set.t3i[o] = i1; set.t3i[o + 1] = i2; set.t3i[o + 2] = i3;
      }
      const order = [];
      for (let k = 0; k < nC; k++) order.push(k);
      order.sort((a, b) => set.fs[b] - set.fs[a]);

      // 3. Совместный перебор масштаба и сдвига на 48px для лучших SCALE_TOP иконок:
      //    три лучших по шагу 2 масштаба × сдвиги −1..1 (сдвиг на 96px до ±2px
      //    соответствует ±1px на 48px). Раздельно искать нельзя: при смещении иконки
      //    «выигрывал» соседний масштаб, и верная иконка (ключ или тонкое ожерелье)
      //    получала заниженный балл. Перебор трёх масштабов вместо всех десяти даёт
      //    тот же глобальный максимум втрое дешевле.
      const refined = [];
      const scaleN = Math.min(SCALE_TOP, nC);
      for (let r = 0; r < scaleN; r++) {
        const k = order[r];
        const grp = groups[set.cg[k]];
        const list = grp.list;
        const o = k * SCALES_PER_TOP;
        let si = 0, bx = 0, by = 0, score = -2;
        for (let q = 0; q < SCALES_PER_TOP; q++) {
          const j = set.t3i[o + q];
          if (q && j === set.t3i[o + q - 1]) continue; // у широких плиток масштабов меньше
          const t = list[j];
          for (let dy = -1; dy <= 1; dy++)
            for (let dx = -1; dx <= 1; dx++) {
              const s = ncc(cell, t, W0, dx, dy, H0);
              if (s > score) { score = s; si = j; bx = dx; by = dy; }
            }
        }
        refined.push({ grp, i: si, score, bx, by });
      }
      refined.sort((a, b) => b.score - a.score);

      // 4. Если лидер на 48px уверенно оторвался и это не ключ, хватает 48px-оценки:
      //    перепроверка на 96px дорогая и нужна только для ключей (мелкие цифры и эмблемы)
      //    и спорных плиток, где несколько иконок идут вплотную.
      const topIsKey = !!(refined[0] && refined[0].grp.key);
      const secondIsKey = !!(refined[1] && refined[1].grp.key && refined[0].score - refined[1].score < 0.2);
      const needHi = refined.length > 0 && (
        topIsKey || secondIsKey ||
        (refined[1] && refined[0].score - refined[1].score < AMBIG_MARGIN) ||
        refined[0].score < AMBIG_SCORE
      );
      if (!needHi) {
        const pass = refined.map(c => ({
          id: c.grp.id,
          score: c.score,
          diff: colorDiff(cell, c.grp.list[c.i], W0, c.bx, c.by, H0),
          sc: c.grp.list[c.i].sc,
          sx: c.bx,
          sy: c.by,
        }));
        pass.sort((a, b) => b.score - a.score);
        return pass.map(p => ({ id: p.id, score: p.score, diff: p.diff }));
      }

      // 4b. Проверка на 96px: там видны мелкие детали (номера и эмблемы ключей), которые
      //    на 48px почти неразличимы. Для каждого из лучших VERIFY_TOP кандидатов перебираем
      //    мелкую сетку масштабов вокруг лучшего шага 48px и сдвиги ±1px вокруг удвоенного
      //    сдвига 48px (при уменьшении вдвое сдвиг округляется, и истинная позиция может
      //    отличаться на 1px в любую сторону).
      const hiW = W0 * 2, hiH = H0 * 2;
      let hiCell = null;
      const pass = [];
      const verifyN = Math.min(VERIFY_TOP, refined.length);
      for (let r = 0; r < verifyN; r++) {
        const c = refined[r];
        if (!hiCell) hiCell = foreground(resample(img, box.x, box.y, box.w, box.h, hiW, hiH), hiW, hiH);
        const list = c.grp.list;
        const cx = c.bx * 2, cy = c.by * 2;
        // Масштаб на 96px перебираем с шагом вчетверо мельче сетки 48px в пределах ±0.035
        // (для широких плиток — ±0.06): 48px из-за целочисленной отрисовки может выбрать
        // соседний масштаб (ошибка до одного шага сетки), а на 96px размер чувствуется
        // гораздо сильнее. Шаг grid/4 при этом не перескакивает через максимум.
        const grid = c.i + 1 < list.length ? list[c.i + 1].sc - list[c.i].sc : (W0 > H0 ? 0.06 : 0.035);
        const hstep = grid / 4;
        const base = list[c.i].sc;
        let t = null, sc = base, sx = cx, sy = cy, score = -2;
        for (let k = -4; k <= 4; k++) {
          const s = base + k * hstep;
          if (s < 0.5 || s > 1.5) continue;
          const tj = hiTemplate(c.grp, s, W0);
          for (let dy = -1; dy <= 1; dy++)
            for (let dx = -1; dx <= 1; dx++) {
              const v = ncc(hiCell, tj, hiW, cx + dx, cy + dy, hiH);
              if (v > score) { score = v; t = tj; sc = s; sx = cx + dx; sy = cy + dy; }
            }
        }
        pass.push({ id: c.grp.id, score, diff: colorDiff(hiCell, t, hiW, sx, sy, hiH), sc, sx, sy });
      }
      // Остальные уточнённые кандидаты получают быструю оценку на 96px (без доводки):
      // нужны лишь для полноты списка и как запасные, если лучший не прошёл порог цвета.
      if (hiCell) {
        for (let r = verifyN; r < refined.length; r++) {
          const c = refined[r];
          const t = hiTemplate(c.grp, c.grp.list[c.i].sc, W0);
          const sx = c.bx * 2, sy = c.by * 2;
          pass.push({ id: c.grp.id, score: ncc(hiCell, t, hiW, sx, sy, hiH), diff: colorDiff(hiCell, t, hiW, sx, sy, hiH), sc: c.grp.list[c.i].sc, sx, sy });
        }
      }
      pass.sort((a, b) => b.score - a.score);
      return pass.map(p => ({ id: p.id, score: p.score, diff: p.diff }));
    };
  }

  // Совместимый API: лучший кандидат (или пустой результат).
  function createMatcher(icons) {
    const detailed = createDetailedMatcher(icons);
    return function match(img, box) {
      const list = detailed(img, box);
      return list[0] || { id: null, score: 0, diff: 255 };
    };
  }

  /**
   * Порог принятия кандидата. Ключи в игре перекрашены относительно базовых иконок,
   * поэтому для них порог ниже; для остальных предметов дополнительно ограничиваем
   * среднюю разницу цвета (diff). Проверять кандидатов нужно по порядку score:
   * если лучший по форме не прошёл по цвету, берётся следующий.
   */
  function acceptMatch(r, isKey) {
    if (!r || !r.id) return false;
    if (isKey) return r.score >= 0.35 && r.diff < 60;
    return r.score >= 0.6 && r.diff < (r.score >= 0.75 ? 55 : 48);
  }

  const api = { findTiles, createMatcher, createMatcherDetailed: createDetailedMatcher, acceptMatch };
  if (typeof module !== 'undefined') module.exports = api;
  else root.RRIcons = api;
})(this);
