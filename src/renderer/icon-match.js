/* Плитки инвентаря и распознавание по иконкам. Картинки: {data: RGBA, width, height}. */
(function (root) {
  'use strict';
  const N = 32; // размер, к которому приводятся и предмет на плитке, и иконка

  // Верх любой ячейки (пустой или с предметом любой редкости) тёмный, зазор и панель светлее.
  // Смотрим на яркость: захват видео размывает цвет соседних плиток в зазор, а яркость — нет.
  function isCell(d, i) {
    const y = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    return y > 22 && y < 51;
  }

  function findTiles(img) {
    const { data, width: W, height: H } = img, S = 2;
    const w = (W / S) | 0, h = (H / S) | 0, m = new Uint8Array(w * h);
    for (let y = Math.floor(h * 0.08); y < h * 0.87; y++)
      for (let x = Math.floor(w * 0.18); x < w - 1; x++) {
        const i = (y * S * W + x * S) * 4;
        m[y * w + x] = isCell(data, i) && isCell(data, i + (W + 1) * 4) ? 1 : 0;
      }
    const comps = [], st = [];
    for (let p = 0; p < m.length; p++) {
      if (!m[p]) continue;
      let x0 = w, y0 = h, x1 = 0, y1 = 0;
      st.push(p); m[p] = 0;
      while (st.length) {
        const q = st.pop(), x = q % w, y = (q / w) | 0;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        for (const k of [x > 0 ? q - 1 : -1, x < w - 1 ? q + 1 : -1, q - w, q + w])
          if (k >= 0 && k < m.length && m[k]) { m[k] = 0; st.push(k); }
      }
      const c = { x: x0 * S, y: y0 * S, w: (x1 - x0 + 1) * S, h: (y1 - y0 + 1) * S };
      if (c.w > H * 0.03 && c.w < H * 0.3) comps.push(c);
    }
    // Размер ячейки берём по квадратным (в основном пустым) ячейкам.
    const sq = comps.filter(c => c.w < H * 0.12 && c.w / c.h > 0.88 && c.w / c.h < 1.14).map(c => c.w).sort((a, b) => a - b);
    const C = sq[sq.length >> 1] || Math.round(H * 0.069);
    const singles = comps.filter(c => Math.abs(c.w - C) < C * 0.1 && c.h > C * 0.18 && c.h < C * 1.15);
    const mean = a => a.reduce((s, v) => s + v, 0) / a.length;
    const dx = [];
    for (const a of singles)
      for (const b of singles) if (b.x - a.x > C && b.x - a.x < C * 1.12 && Math.abs(b.y - a.y) < 4) dx.push(b.x - a.x);
    const P = dx.length ? mean(dx) : C * 1.035;
    // Группируем ячейки в сетки (багажник, сумка, подсумок) и проверяем КАЖДУЮ позицию сетки,
    // даже если её не видно по тёмному верху (золотая плитка, подсветка при наведении).
    const near = d => Math.abs(d - Math.round(d / P) * P) < 7;
    const grids = [];
    const wides = comps.filter(c => Math.abs(c.w - C - P) < C * 0.12 && c.h > C * 0.18 && c.h < C * 1.15);
    for (const c of [...singles, ...wides]) {
      const g = grids.find(g => near(c.x - g.x) && near(c.y - g.y));
      if (g) g.m.push(c);
      else grids.push({ x: c.x, y: c.y, m: [c] });
    }
    // Есть ли в этом месте полоса панели (нейтрально-серая) между ячейками.
    const gap = (x, y, vertical) => {
      for (let o = -1; o <= P - C + 1; o++) {
        let good = 0;
        for (let t = 4; t < 16; t += 2) {
          const i = (Math.round(vertical ? y + t : y + o) * W + Math.round(vertical ? x + o : x + t)) * 4;
          const r = data[i], g = data[i + 1], b = data[i + 2], l = (r + g + b) / 3;
          if (l > 52 && l < 68 && Math.max(r, g, b) - Math.min(r, g, b) < 12) good++;
        }
        if (good >= 5) return true;
      }
      return false;
    };
    const out = [];
    let dark = 0;
    for (const g of grids) {
      if (g.m.length < 3) continue;
      dark += g.m.length;
      const I = g.m.map(c => Math.round((c.x - g.x) / P)), I2 = g.m.map((c, k) => I[k] + (c.w > C * 1.5 ? 1 : 0)), J = g.m.map(c => Math.round((c.y - g.y) / P));
      const ox = mean(g.m.map((c, k) => c.x - I[k] * P)), oy = mean(g.m.map((c, k) => c.y - J[k] * P));
      const used = new Set();
      for (let j = Math.min(...J) - 1; j <= Math.max(...J) + 1; j++)
        for (let i = Math.min(...I) - 1; i <= Math.max(...I2) + 1; i++) {
          const x = Math.round(ox + i * P), y = Math.round(oy + j * P);
          if (used.has(`${i},${j}`) || x < 0 || y < 0 || x + C >= W || y + C > H * 0.84) continue;
          // Склеивать ячейки можно только внутри самой сетки: запасные позиции вокруг не должны «съедать» настоящие.
          const core = i >= Math.min(...I) && i <= Math.max(...I2) && j >= Math.min(...J) && j <= Math.max(...J);
          const wide = core && i + 1 <= Math.max(...I2) && x + C + P < W && !gap(x + C, y, true);
          const tall = core && j + 1 <= Math.max(...J) && !gap(x, y + C, false);
          for (let a = 0; a <= +wide; a++) for (let b = 0; b <= +tall; b++) used.add(`${i + a},${j + b}`);
          out.push({ x, y, w: wide ? Math.round(C + P) : C, h: tall ? Math.round(C + P) : C });
        }
    }
    out.dark = dark;
    return out;
  }

  // Класс редкости по цвету: им различаются предметы с одинаковой картинкой.
  function rarityClass(r, g, b) {
    const mx = Math.max(r, g, b), d = mx - Math.min(r, g, b);
    if (d < mx * 0.25) return 0;
    const h = 60 * (mx === r ? ((g - b) / d + 6) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4);
    return h < 20 || h > 340 ? 6 : h < 70 ? 5 : h < 170 ? 2 : h < 240 ? 3 : 4;
  }

  // Грубая копия 8×8 для быстрого отсева кандидатов.
  function shrink(px) {
    const out = new Float32Array(256);
    for (let y = 0; y < N; y++)
      for (let x = 0; x < N; x++)
        for (let c = 0; c < 4; c++) out[((y >> 2) * 8 + (x >> 2)) * 4 + c] += px[(y * N + x) * 4 + c] / 16;
    return out;
  }

  function rough(cs, rows, ts) {
    let a = 0, b = 0, aa = 0, bb = 0, ab = 0;
    for (let p = 0; p < 64; p++) {
      const al = ts[p * 4 + 3] / 255, bg = rows[(p >> 3) * 4 + 2];
      for (let c = 0; c < 3; c++) {
        const u = cs[p * 4 + c] - bg[c], v = al * (ts[p * 4 + c] - bg[c]);
        a += u; b += v; aa += u * u; bb += v * v; ab += u * v;
      }
    }
    const den = Math.sqrt((aa - (a * a) / 192) * (bb - (b * b) / 192));
    return den > 0 ? (ab - (a * b) / 192) / den : 0;
  }

  const ds = new Float32Array(N * N * 3);

  // Прямоугольник sx,sy,sw,sh -> N×N (усреднение), RGBA.
  function resample(img, sx, sy, sw, sh) {
    const out = new Float32Array(N * N * 4), d = img.data;
    for (let y = 0; y < N; y++)
      for (let x = 0; x < N; x++) {
        const ax = Math.floor(sx + (x * sw) / N), bx = Math.max(ax + 1, Math.floor(sx + ((x + 1) * sw) / N));
        const ay = Math.floor(sy + (y * sh) / N), by = Math.max(ay + 1, Math.floor(sy + ((y + 1) * sh) / N));
        let r = 0, g = 0, b = 0, a = 0, n = 0;
        for (let j = ay; j < by; j++)
          for (let i = ax; i < bx; i++) {
            const p = (j * img.width + i) * 4;
            r += d[p]; g += d[p + 1]; b += d[p + 2]; a += d[p + 3]; n++;
          }
        out.set([r / n, g / n, b / n, a / n], (y * N + x) * 4);
      }
    return out;
  }

  // Предмет на плитке: всё, что отличается от градиента фона. Его рамка не зависит от отступов и масштаба.
  function cut(img, box, strip) {
    const d = img.data, W = img.width, bg = [];
    const mask = new Uint8Array(box.w * box.h);
    for (let y = 0; y < box.h; y++) {
      const c = [0, 0, 0];
      for (const x of [3, 4, box.w - 5, box.w - 4]) {
        const p = ((box.y + y) * W + box.x + x) * 4;
        c[0] += d[p] / 4; c[1] += d[p + 1] / 4; c[2] += d[p + 2] / 4;
      }
      bg.push(c);
      if (y < 3 || y > box.h - 4) continue;
      for (let x = 3; x < box.w - 3; x++) {
        const p = ((box.y + y) * W + box.x + x) * 4;
        if (Math.abs(d[p] - c[0]) + Math.abs(d[p + 1] - c[1]) + Math.abs(d[p + 2] - c[2]) < 40) continue;
        // белые цифры количества/денег в правом нижнем углу не считаем частью предмета
        if (y > box.h * 0.72 && x > box.w * 0.35) {
          const mn = Math.min(d[p], d[p + 1], d[p + 2]);
          if (mn > 195 || (strip && x > box.w * 0.4 && mn > 90 && Math.max(d[p], d[p + 1], d[p + 2]) - mn < 30)) continue;
        }
        mask[y * box.w + x] = 1;
      }
    }
    // Берём крупные пятна: значки в углу, цифры и курсор не растягивают рамку предмета.
    const blobs = [], st = [];
    for (let p = 0; p < mask.length; p++) {
      if (!mask[p]) continue;
      const k = { n: 0, x0: box.w, y0: box.h, x1: 0, y1: 0 };
      st.push(p); mask[p] = 0;
      while (st.length) {
        const q = st.pop(), x = q % box.w, y = (q / box.w) | 0;
        k.n++;
        if (x < k.x0) k.x0 = x; if (x > k.x1) k.x1 = x; if (y < k.y0) k.y0 = y; if (y > k.y1) k.y1 = y;
        for (const v of [q - 1, q + 1, q - box.w, q + box.w]) if (mask[v]) { mask[v] = 0; st.push(v); }
      }
      blobs.push(k);
    }
    const big = Math.max(0, ...blobs.map(k => k.n)), keep = blobs.filter(k => k.n >= big * 0.12);
    const count = keep.reduce((s, k) => s + k.n, 0);
    const x0 = Math.min(...keep.map(k => k.x0)), y0 = Math.min(...keep.map(k => k.y0));
    const x1 = Math.max(...keep.map(k => k.x1)), y1 = Math.max(...keep.map(k => k.y1));
    const w = x1 - x0 + 1, h = y1 - y0 + 1;
    if (!big || count < box.w * box.h * 0.04 || w < 8 || h < 8) return null;
    const px = resample(img, box.x + x0, box.y + y0, w, h);
    const rows = Array.from({ length: N }, (_, y) => bg[Math.min(box.h - 1, y0 + Math.floor((y * h) / N))]);
    const q = ((box.y + box.h - 7) * W + box.x + 6) * 4;
    return { px, rows, aspect: w / h, box: [x0, y0, w, h], cls: rarityClass(d[q], d[q + 1], d[q + 2]) };
  }

  function mirror(cell) {
    const px = new Float32Array(cell.px.length);
    for (let y = 0; y < N; y++)
      for (let x = 0; x < N; x++) px.set(cell.px.subarray((y * N + x) * 4, (y * N + x) * 4 + 4), (y * N + N - 1 - x) * 4);
    return { ...cell, px };
  }

  function prepare(icon) {
    const { data, width, height } = icon;
    let x0 = width, y0 = height, x1 = 0, y1 = 0;
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++)
        if (data[(y * width + x) * 4 + 3] > 150) { // мягкое свечение вокруг иконки отсекаем
          if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        }
    const w = x1 - x0 + 1, h = y1 - y0 + 1;
    if (w < 4 || h < 4) return null;
    return { id: icon.id, r: icon.r, px: resample(icon, x0, y0, w, h), aspect: w / h };
  }

  // Корреляция + средняя разница цвета по самой иконке.
  function compare(cell, t, dx, dy) {
    let a = 0, b = 0, aa = 0, bb = 0, ab = 0, shift = 0, nd = 0;
    for (let y = 0; y < N; y++)
      for (let x = 0; x < N; x++) {
        const p = (y * N + x) * 4;
        const q = (Math.min(N - 1, Math.max(0, y - dy)) * N + Math.min(N - 1, Math.max(0, x - dx))) * 4;
        const al = t.px[q + 3] / 255, bg = cell.rows[y];
        for (let c = 0; c < 3; c++) {
          const u = cell.px[p + c] - bg[c], v = al * (t.px[q + c] - bg[c]);
          a += u; b += v; aa += u * u; bb += v * v; ab += u * v;
          if (al > 0.9) { const e = cell.px[p + c] - t.px[q + c]; shift += e; ds[nd++] = e; }
        }
      }
    const n = N * N * 3, den = Math.sqrt((aa - (a * a) / n) * (bb - (b * b) / n));
    const ncc = den > 0 ? (ab - (a * b) / n) / den : 0;
    // Общий сдвиг яркости (гамма, HDR, сжатие видео) разницей цвета не считаем.
    const off = Math.max(-35, Math.min(35, shift / (nd || 1)));
    let sum = 0;
    for (let k = 0; k < nd; k++) sum += Math.abs(ds[k] - off);
    const d = nd ? sum / nd : 255;
    return { score: ncc - d / 400, ncc, diff: d };
  }

  function createMatcher(icons) {
    const set = icons.map(i => (i.px ? i : prepare(i))).filter(Boolean); // готовые шаблоны или картинки
    for (const t of set) t.small = shrink(t.px);
    function run(cell) {
      let best = { id: null, score: 0, ncc: 0, diff: 255 };
      const cs = shrink(cell.px);
      const near = [];
      for (const t of set)
        if (Math.abs(Math.log(cell.aspect / t.aspect)) < 0.25) near.push({ t, q: rough(cs, cell.rows, t.small) });
      near.sort((a, b) => b.q - a.q);
      const top = near.slice(0, 30).map(c => ({ t: c.t, ...compare(cell, c.t, 0, 0) }));
      top.sort((a, b) => b.score - a.score);
      for (const c of top.slice(0, 5))
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            const r = compare(cell, c.t, dx, dy);
            if (r.score > best.score) best = { id: c.t.id, rar: c.t.r, ...r };
          }
      if (best.id && best.rar !== cell.cls) { // почти равные кандидаты: берём тот, чья редкость совпала с цветом плитки
        const alt = top.find(c => c.t.r === cell.cls && c.score >= best.score - 0.012);
        if (alt) best = { ...best, id: alt.t.id };
      }
      return best;
    }
    return function match(img, box) {
      const cell = cut(img, box);
      if (!cell) return { id: null, score: 0, ncc: 0, diff: 255, empty: true };
      let r = run(cell);
      if (r.ncc < 0.86) { // возможно, мешают цифры количества в углу
        const other = cut(img, box, true);
        const r2 = other && run(other);
        if (r2 && r2.score > r.score) r = r2;
      }
      if (r.ncc < 0.72) { // часть предметов игра рисует зеркально по отношению к иконке из базы
        const r3 = run(mirror(cell));
        if (r3.score > r.score) r = { ...r3, mirrored: true };
      }
      return r;
    };
  }

  const api = { findTiles, createMatcher, prepare, cut, rarityClass };
  if (typeof module !== 'undefined') module.exports = api;
  else root.RRIcons = api;
})(this);
