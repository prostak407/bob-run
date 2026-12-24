/* Плитки инвентаря и распознавание по иконкам. Картинки: {data: RGBA, width, height}. */
(function (root) {
  'use strict';
  const N = 32; // размер, к которому приводятся и предмет на плитке, и иконка
  const NN = N * N, NN3 = NN * 3;
  const N16 = 16, NN16 = N16 * N16, NN16_3 = NN16 * 3;

  // Верх любой ячейки (пустой или с предметом любой редкости) тёмный, зазор и панель светлее.
  // Смотрим на яркость: захват видео размывает цвет соседних плиток в зазор, а яркость — нет.
  function findTiles(img) {
    const data = img.data, W = img.width, H = img.height, S = 2;
    const w = (W / S) | 0, h = (H / S) | 0, len = w * h;
    // Маска полуразрешения: пара пикселей (2x,2y) и (2x+1,2y+1) — обе тёмные (яркость 22..51).
    const m = new Uint8Array(len);
    const stride = W * 4;
    for (let y = 0; y < h - 1; y++) {
      let p = y * S * stride, o = y * w;
      for (let x = 0; x < w - 1; x++, p += 8, o++) {
        let a = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
        if (a <= 22 || a >= 51) continue;
        const q = p + stride + 4;
        a = 0.299 * data[q] + 0.587 * data[q + 1] + 0.114 * data[q + 2];
        m[o] = a > 22 && a < 51 ? 1 : 0;
      }
    }
    // Связные области тёмных верхушек ячеек.
    const comps = [], st = new Int32Array(len);
    const minW = H * 0.03, maxW = H * 0.3;
    for (let p = 0; p < len; p++) {
      if (!m[p]) continue;
      let x0 = w, y0 = h, x1 = 0, y1 = 0, sp = 0;
      m[p] = 0; st[sp++] = p;
      while (sp) {
        const q = st[--sp], x = q % w, y = (q / w) | 0;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        if (x > 0 && m[q - 1]) { m[q - 1] = 0; st[sp++] = q - 1; }
        if (x < w - 1 && m[q + 1]) { m[q + 1] = 0; st[sp++] = q + 1; }
        if (y > 0 && m[q - w]) { m[q - w] = 0; st[sp++] = q - w; }
        if (y < h - 1 && m[q + w]) { m[q + w] = 0; st[sp++] = q + w; }
      }
      const cw = (x1 - x0 + 1) * S;
      if (cw > minW && cw < maxW) comps.push({ x: x0 * S, y: y0 * S, w: cw, h: (y1 - y0 + 1) * S });
    }
    // Размер ячейки берём по ширине одиночных ячеек: она всегда равна стороне плитки,
    // а высота тёмной верхушки зависит от редкости (у яркого градиента она короче).
    const sq = [];
    for (const c of comps) {
      if (c.w < H * 0.12 && c.h > c.w * 0.15 && c.h < c.w * 1.4) sq.push(c.w);
    }
    sq.sort((a, b) => a - b);
    const C = sq[sq.length >> 1] || Math.round(H * 0.069);
    const singles = comps.filter(c => Math.abs(c.w - C) < C * 0.1 && c.h > C * 0.18 && c.h < C * 1.15);
    let sumDx = 0, nDx = 0;
    for (let i = 0; i < singles.length; i++) {
      const a = singles[i];
      for (let j = 0; j < singles.length; j++) {
        const b = singles[j], d = b.x - a.x;
        if (d > C && d < C * 1.12 && Math.abs(b.y - a.y) < 4) { sumDx += d; nDx++; }
      }
    }
    const P = nDx ? sumDx / nDx : C * 1.035;
    // Группируем ячейки в сетки (багажник, сумка, подсумок) и проверяем КАЖДУЮ позицию сетки,
    // даже если её не видно по тёмному верху (золотая плитка, подсветка при наведении).
    const near = d => Math.abs(d - Math.round(d / P) * P) < 7;
    const grids = [];
    const wideLen = C + P;
    for (const c of comps) {
      const isSingle = Math.abs(c.w - C) < C * 0.1, isWide = Math.abs(c.w - wideLen) < C * 0.12;
      if ((!isSingle && !isWide) || c.h <= C * 0.18 || c.h >= C * 1.15) continue;
      let g = null;
      for (const gg of grids) if (near(c.x - gg.x) && near(c.y - gg.y)) { g = gg; break; }
      if (g) g.m.push(c); else grids.push({ x: c.x, y: c.y, m: [c] });
    }
    // Есть ли в этом месте полоса панели (нейтрально-серая) между ячейками.
    const g0 = Math.max(3, Math.round(C * 0.042)), g1 = Math.max(g0 + 6, Math.round(C * 0.165));
    let gCount = 0;
    for (let t = g0; t <= g1; t += 2) gCount++;
    const gNeed = Math.ceil(gCount * 0.7);
    const gapMax = P - C + 1;
    function gap(x, y, vertical) {
      for (let o = -1; o <= gapMax; o++) {
        let good = 0;
        for (let t = g0; t <= g1; t += 2) {
          const i = (Math.round(vertical ? y + t : y + o) * W + Math.round(vertical ? x + o : x + t)) * 4;
          const r = data[i], g = data[i + 1], b = data[i + 2], l = (r + g + b) / 3;
          if (l > 52 && l < 68 && Math.max(r, g, b) - Math.min(r, g, b) < 12) good++;
        }
        if (good >= gNeed) return true;
      }
      return false;
    }
    const out = [];
    const maxY = H * 0.84;
    let dark = 0;
    for (const g of grids) {
      const m = g.m;
      if (m.length < 3) continue;
      dark += m.length;
      let minI = 1e9, maxI = -1e9, maxI2 = -1e9, minJ = 1e9, maxJ = -1e9;
      let sumI = 0, sumJ = 0;
      for (const c of m) {
        const ii = Math.round((c.x - g.x) / P), jj = Math.round((c.y - g.y) / P);
        const i2 = ii + (c.w > C * 1.5 ? 1 : 0);
        if (ii < minI) minI = ii; if (i2 > maxI2) maxI2 = i2;
        if (jj < minJ) minJ = jj; if (jj > maxJ) maxJ = jj;
        c._i = ii; c._j = jj; c._i2 = i2;
        sumI += c.x - ii * P; sumJ += c.y - jj * P;
      }
      const ox = sumI / m.length, oy = sumJ / m.length;
      const used = new Set();
      const Cr = Math.round(C), CP = Math.round(C + P);
      for (let j = minJ - 1; j <= maxJ + 1; j++)
        for (let i = minI - 1; i <= maxI2 + 1; i++) {
          const x = Math.round(ox + i * P), y = Math.round(oy + j * P);
          const key = i * 4096 + j;
          if (used.has(key) || x < 0 || y < 0 || x + C >= W || y + C > maxY) continue;
          // Склеивать ячейки можно только внутри самой сетки: запасные позиции вокруг не должны «съедать» настоящие.
          const core = i >= minI && i <= maxI2 && j >= minJ && j <= maxJ;
          const wide = core && i + 1 <= maxI2 && x + C + P < W && !gap(x + C, y, true);
          const tall = core && j + 1 <= maxJ && y + C + P <= maxY && !gap(x, y + C, false);
          for (let a = 0; a <= +wide; a++) for (let b = 0; b <= +tall; b++) used.add((i + a) * 4096 + j + b);
          out.push({ x, y, w: wide ? CP : Cr, h: tall ? CP : Cr });
        }
    }
    out.dark = dark;
    return out;
  }

  // Прямоугольник sx,sy,sw,sh -> N×N (усреднение), RGBA.
  function resample(img, sx, sy, sw, sh) {
    const out = new Float32Array(NN * 4), d = img.data, W = img.width;
    const xa = new Int32Array(N), xb = new Int32Array(N);
    for (let x = 0; x < N; x++) {
      const a = Math.floor(sx + (x * sw) / N);
      const b = Math.floor(sx + ((x + 1) * sw) / N);
      xa[x] = a; xb[x] = b > a ? b : a + 1;
    }
    for (let y = 0; y < N; y++) {
      const ay = Math.floor(sy + (y * sh) / N);
      const by0 = Math.floor(sy + ((y + 1) * sh) / N);
      const by = by0 > ay ? by0 : ay + 1;
      for (let x = 0; x < N; x++) {
        const ax = xa[x], bx = xb[x];
        let r = 0, g = 0, b = 0, a = 0, n = 0;
        for (let j = ay; j < by; j++) {
          let p = (j * W + ax) * 4;
          for (let i = ax; i < bx; i++, p += 4) {
            r += d[p]; g += d[p + 1]; b += d[p + 2]; a += d[p + 3]; n++;
          }
        }
        const o = (y * N + x) * 4, k = 1 / n;
        out[o] = r * k; out[o + 1] = g * k; out[o + 2] = b * k; out[o + 3] = a * k;
      }
    }
    return out;
  }

  // Предмет на плитке: всё, что отличается от градиента фона. Его рамка не зависит от отступов и масштаба.
  function cut(img, box, strip) {
    const d = img.data, W = img.width, bx = box.x, by = box.y, bw = box.w, bh = box.h;
    // фон — цвет краёв строки (градиент по вертикали)
    const bg = new Float32Array(bh * 3);
    const c1 = (bx + 3) * 4, c2 = (bx + 4) * 4, c3 = (bx + bw - 5) * 4, c4 = (bx + bw - 4) * 4;
    for (let y = 0; y < bh; y++) {
      const row = (by + y) * W * 4;
      const p1 = row + c1, p2 = row + c2, p3 = row + c3, p4 = row + c4;
      bg[y * 3] = (d[p1] + d[p2] + d[p3] + d[p4]) * 0.25;
      bg[y * 3 + 1] = (d[p1 + 1] + d[p2 + 1] + d[p3 + 1] + d[p4 + 1]) * 0.25;
      bg[y * 3 + 2] = (d[p1 + 2] + d[p2 + 2] + d[p3 + 2] + d[p4 + 2]) * 0.25;
    }
    const mask = new Uint8Array(bw * bh);
    const digFromY = bh * 0.72, digFromX = bw * 0.35, stripFromX = bw * 0.4;
    const yEnd = bh - 3, xEnd = bw - 3;
    for (let y = 3; y < yEnd; y++) {
      const bg0 = bg[y * 3], bg1 = bg[y * 3 + 1], bg2 = bg[y * 3 + 2];
      const row = ((by + y) * W + bx) * 4;
      const digY = y > digFromY;
      for (let x = 3; x < xEnd; x++) {
        const p = row + x * 4, r = d[p], g = d[p + 1], b = d[p + 2];
        if (Math.abs(r - bg0) + Math.abs(g - bg1) + Math.abs(b - bg2) < 40) continue;
        // белые цифры количества/денег в правом нижнем углу не считаем частью предмета
        if (digY && x > digFromX) {
          const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
          if (mn > 195) continue;
          if (strip && x > stripFromX) {
            const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
            if (mn > 90 && mx - mn < 30) continue;
          }
        }
        mask[y * bw + x] = 1;
      }
    }
    // Берём крупные пятна: значки в углу, цифры и курсор не растягивают рамку предмета.
    const st = new Int32Array(bw * bh);
    const bn = [], bX0 = [], bY0 = [], bX1 = [], bY1 = [];
    const len = bw * bh;
    for (let p = 0; p < len; p++) {
      if (!mask[p]) continue;
      let n = 0, x0 = bw, y0 = bh, x1 = 0, y1 = 0, sp = 0;
      mask[p] = 0; st[sp++] = p;
      while (sp) {
        const q = st[--sp], x = q % bw, y = (q / bw) | 0;
        n++;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        if (x > 0 && mask[q - 1]) { mask[q - 1] = 0; st[sp++] = q - 1; }
        if (x < bw - 1 && mask[q + 1]) { mask[q + 1] = 0; st[sp++] = q + 1; }
        if (y > 0 && mask[q - bw]) { mask[q - bw] = 0; st[sp++] = q - bw; }
        if (y < bh - 1 && mask[q + bw]) { mask[q + bw] = 0; st[sp++] = q + bw; }
      }
      bn.push(n); bX0.push(x0); bY0.push(y0); bX1.push(x1); bY1.push(y1);
    }
    if (!bn.length) return null;
    let big = 0;
    for (let k = 0; k < bn.length; k++) if (bn[k] > big) big = bn[k];
    const minN = big * 0.12;
    let count = 0, x0 = bw, y0 = bh, x1 = -1, y1 = -1;
    for (let k = 0; k < bn.length; k++) {
      if (bn[k] < minN) continue;
      count += bn[k];
      if (bX0[k] < x0) x0 = bX0[k];
      if (bY0[k] < y0) y0 = bY0[k];
      if (bX1[k] > x1) x1 = bX1[k];
      if (bY1[k] > y1) y1 = bY1[k];
    }
    const w = x1 - x0 + 1, h = y1 - y0 + 1;
    if (count < bw * bh * 0.04 || w < 8 || h < 8) return null;
    const px = resample(img, bx + x0, by + y0, w, h);
    const rows = new Float32Array(N * 3);
    for (let y = 0; y < N; y++) {
      let sy = y0 + Math.floor((y * h) / N);
      if (sy >= bh) sy = bh - 1;
      const k = sy * 3, o = y * 3;
      rows[o] = bg[k]; rows[o + 1] = bg[k + 1]; rows[o + 2] = bg[k + 2];
    }
    return { px, rows, aspect: w / h, box: [x0, y0, w, h] };
  }

  function mirror(cell) {
    const src = cell.px, px = new Float32Array(src.length);
    for (let y = 0; y < N; y++) {
      const row = y * N;
      for (let x = 0; x < N; x++) {
        const s = (row + x) * 4, dst = (row + N - 1 - x) * 4;
        px[dst] = src[s]; px[dst + 1] = src[s + 1]; px[dst + 2] = src[s + 2]; px[dst + 3] = src[s + 3];
      }
    }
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
    return { id: icon.id, px: resample(icon, x0, y0, w, h), aspect: w / h };
  }

  /* ---------------------------------------------------------------- матчинг */

  // Предрасчёт шаблона: al = альфа, at = al*цвет, и то же в 16×16 для быстрого префильтра.
  function finalize(t) {
    if (t.al) return t;
    const px = t.px;
    const al = new Float32Array(NN), at = new Float32Array(NN3);
    const al16 = new Float32Array(NN16), at16 = new Float32Array(NN16_3);
    const lo = new Uint8Array(N), hi = new Uint8Array(N);
    lo.fill(255);
    for (let y = 0; y < N; y++) {
      const o = y * N, y16 = (y >> 1) * N16;
      for (let x = 0; x < N; x++) {
        const i = o + x, p = i * 4;
        const a = px[p + 3] / 255, i3 = i * 3;
        const r = px[p], g = px[p + 1], b = px[p + 2];
        al[i] = a;
        at[i3] = a * r; at[i3 + 1] = a * g; at[i3 + 2] = a * b;
        if (a > 0) { if (x < lo[y]) lo[y] = x; if (x > hi[y]) hi[y] = x; }
        const j = y16 + (x >> 1), j3 = j * 3;
        al16[j] += a * 0.25;
        at16[j3] += a * r * 0.25; at16[j3 + 1] += a * g * 0.25; at16[j3 + 2] += a * b * 0.25;
      }
    }
    t.al = al; t.at = at; t.al16 = al16; t.at16 = at16; t.lo = lo; t.hi = hi;
    t.logAsp = Math.log(t.aspect);
    return t;
  }

  // Всё, что зависит только от вырезанной плитки: u = цвет − фон строки, суммы и 16×16-копия.
  function view(cell) {
    const px = cell.px, rows = cell.rows, u = new Float32Array(NN3), u16 = new Float32Array(NN16_3);
    const bg16 = new Float32Array(N16 * 3);
    let sa = 0, saa = 0;
    for (let y = 0; y < N; y++) {
      const bg0 = rows[y * 3], bg1 = rows[y * 3 + 1], bg2 = rows[y * 3 + 2];
      const y16 = (y >> 1) * N16;
      for (let x = 0; x < N; x++) {
        const p = (y * N + x) * 4, q = (y * N + x) * 3;
        const u0 = px[p] - bg0, u1 = px[p + 1] - bg1, u2 = px[p + 2] - bg2;
        u[q] = u0; u[q + 1] = u1; u[q + 2] = u2;
        sa += u0 + u1 + u2; saa += u0 * u0 + u1 * u1 + u2 * u2;
        const b3 = (y16 + (x >> 1)) * 3;
        u16[b3] += u0 * 0.25; u16[b3 + 1] += u1 * 0.25; u16[b3 + 2] += u2 * 0.25;
      }
    }
    let saa16 = 0;
    for (let i = 0; i < NN16_3; i++) saa16 += u16[i] * u16[i];
    for (let Y = 0; Y < N16; Y++) {
      const r0 = Y * 2 * 3, r1 = r0 + 3;
      bg16[Y * 3] = (rows[r0] + rows[r1]) * 0.5;
      bg16[Y * 3 + 1] = (rows[r0 + 1] + rows[r1 + 1]) * 0.5;
      bg16[Y * 3 + 2] = (rows[r0 + 2] + rows[r1 + 2]) * 0.5;
    }
    return { px, rows, aspect: cell.aspect, u, u16, bg16, a: sa, aa: saa, a16: sa * 0.25, aa16: saa16 };
  }

  // Быстрая оценка (NCC по 16×16, без сдвигов) — отбирает кандидатов для полного сравнения.
  function prefilter(v, t) {
    const u = v.u16, al = t.al16, at = t.at16, bg = v.bg16;
    let b = 0, bb = 0, ab = 0;
    for (let Y = 0; Y < N16; Y++) {
      const bg0 = bg[Y * 3], bg1 = bg[Y * 3 + 1], bg2 = bg[Y * 3 + 2];
      const ro = Y * N16;
      for (let X = 0; X < N16; X++) {
        const i = ro + X, a = al[i];
        if (a === 0) continue;
        const q = i * 3;
        const v0 = at[q] - a * bg0, v1 = at[q + 1] - a * bg1, v2 = at[q + 2] - a * bg2;
        b += v0 + v1 + v2; bb += v0 * v0 + v1 * v1 + v2 * v2;
        ab += u[q] * v0 + u[q + 1] * v1 + u[q + 2] * v2;
      }
    }
    const n = NN16_3, a = v.a16;
    const den = (v.aa16 - a * a / n) * (bb - b * b / n);
    return den > 0 ? (ab - a * b / n) / Math.sqrt(den) : 0;
  }

  // Корреляция + средняя разница цвета по самой иконке. Сдвиг шаблона dx,dy (с зажимом краёв).
  function compareWithDiff(v, t, dx, dy) {
    const u = v.u, px = v.px, rows = v.rows, alArr = t.al, at = t.at, tpx = t.px, lo = t.lo, hi = t.hi;
    let b = 0, bb = 0, ab = 0, shift = 0, nd = 0;
    let xa, xb, qy, l, hgh;
    for (let y = 0; y < N; y++) {
      qy = y - dy; if (qy < 0) qy = 0; else if (qy > 31) qy = 31;
      l = lo[qy]; if (l > 31) continue;
      hgh = hi[qy];
      if (dx >= 0) { xa = l === 0 ? 0 : l + dx; xb = hgh === 31 ? 31 : hgh + dx; }
      else { xa = l + dx; if (xa < 0) xa = 0; xb = hgh === 31 ? 31 : hgh + dx; }
      if (xb > 31) xb = 31; if (xa > xb) continue;
      const bg0 = rows[y * 3], bg1 = rows[y * 3 + 1], bg2 = rows[y * 3 + 2];
      const rowq = qy * N, rowu = y * N;
      for (let x = xa; x <= xb; x++) {
        let qx = x - dx; if (qx < 0) qx = 0; else if (qx > 31) qx = 31;
        const ti = rowq + qx, t3 = ti * 3, u3 = (rowu + x) * 3;
        const a = alArr[ti];
        const v0 = at[t3] - a * bg0, v1 = at[t3 + 1] - a * bg1, v2 = at[t3 + 2] - a * bg2;
        b += v0 + v1 + v2; bb += v0 * v0 + v1 * v1 + v2 * v2;
        ab += u[u3] * v0 + u[u3 + 1] * v1 + u[u3 + 2] * v2;
        if (a > 0.9) {
          const cp = (rowu + x) * 4, tp = ti * 4;
          shift += (px[cp] - tpx[tp]) + (px[cp + 1] - tpx[tp + 1]) + (px[cp + 2] - tpx[tp + 2]);
          nd += 3;
        }
      }
    }
    const a0 = v.a, aa0 = v.aa;
    const den = (aa0 - a0 * a0 / NN3) * (bb - b * b / NN3);
    const ncc = den > 0 ? (ab - a0 * b / NN3) / Math.sqrt(den) : 0;
    let d = 255;
    if (nd) {
      let off = shift / nd;
      if (off < -35) off = -35; else if (off > 35) off = 35;
      let sum = 0;
      for (let y = 0; y < N; y++) {
        qy = y - dy; if (qy < 0) qy = 0; else if (qy > 31) qy = 31;
        l = lo[qy]; if (l > 31) continue;
        hgh = hi[qy];
        if (dx >= 0) { xa = l === 0 ? 0 : l + dx; xb = hgh === 31 ? 31 : hgh + dx; }
        else { xa = l + dx; if (xa < 0) xa = 0; xb = hgh === 31 ? 31 : hgh + dx; }
        if (xb > 31) xb = 31; if (xa > xb) continue;
        const rowq = qy * N, rowu = y * N;
        for (let x = xa; x <= xb; x++) {
          let qx = x - dx; if (qx < 0) qx = 0; else if (qx > 31) qx = 31;
          const ti = rowq + qx;
          if (alArr[ti] <= 0.9) continue;
          const cp = (rowu + x) * 4, tp = ti * 4;
          sum += Math.abs(px[cp] - tpx[tp] - off) + Math.abs(px[cp + 1] - tpx[tp + 1] - off) + Math.abs(px[cp + 2] - tpx[tp + 2] - off);
        }
      }
      d = sum / nd;
    }
    return { ncc, diff: d };
  }

  // Среднеквадратичная разница двух шаблонов (для отбрасывания одинаковых картинок одного id).
  function tplRms(a, b) {
    const pa = a.px, pb = b.px;
    let s = 0;
    for (let p = 0; p < 4096; p += 4) {
      const aa = pa[p + 3] / 255, ab = pb[p + 3] / 255;
      const d0 = pa[p] * aa - pb[p] * ab, d1 = pa[p + 1] * aa - pb[p + 1] * ab, d2 = pa[p + 2] * aa - pb[p + 2] * ab;
      s += d0 * d0 + d1 * d1 + d2 * d2;
    }
    return Math.sqrt(s / NN3);
  }

  function createMatcher(icons) {
    const groups = new Map(), set = [];
    for (const ic of icons) {
      const t = ic.al ? ic : finalize(ic.px ? ic : prepare(ic));
      if (!t) continue;
      const list = groups.get(t.id) || [];
      let dup = false;
      for (const o of list) if (tplRms(o, t) < 6) { dup = true; break; }
      if (dup) continue;
      list.push(t); groups.set(t.id, list);
      set.push(t);
    }
    const K = 12, nSet = set.length;
    const topIdx = new Int32Array(K), topVal = new Float32Array(K);
    function run(v) {
      // 1) префильтр 16×16 по кандидатам с подходящими пропорциями
      let nTop = 0, minTop = -2;
      const cellLog = Math.log(v.aspect);
      for (let i = 0; i < nSet; i++) {
        const t = set[i];
        if (Math.abs(cellLog - t.logAsp) >= 0.25) continue;
        const s = prefilter(v, t);
        if (nTop < K) {
          let k = nTop++;
          while (k > 0 && topVal[k - 1] < s) { topVal[k] = topVal[k - 1]; topIdx[k] = topIdx[k - 1]; k--; }
          topVal[k] = s; topIdx[k] = i;
          if (nTop === K) minTop = topVal[K - 1];
        } else if (s > minTop) {
          let k = K - 1;
          while (k > 0 && topVal[k - 1] < s) { topVal[k] = topVal[k - 1]; topIdx[k] = topIdx[k - 1]; k--; }
          topVal[k] = s; topIdx[k] = i;
          minTop = topVal[K - 1];
        }
      }
      // 2) полное сравнение лучших K, затем 3×3 сдвигов для лучших 10
      const cand = [];
      for (let k = 0; k < nTop; k++) {
        const t = set[topIdx[k]];
        const r = compareWithDiff(v, t, 0, 0);
        cand.push({ t, score: r.ncc - r.diff / 400, ncc: r.ncc, diff: r.diff });
      }
      cand.sort((a, b) => b.score - a.score);
      let best = { id: null, score: 0, ncc: 0, diff: 255 };
      const M = cand.length < 10 ? cand.length : 10;
      for (let k = 0; k < M; k++) {
        const c = cand[k];
        if (c.score > best.score) best = { id: c.t.id, score: c.score, ncc: c.ncc, diff: c.diff };
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            const r = compareWithDiff(v, c.t, dx, dy);
            const sc = r.ncc - r.diff / 400;
            if (sc > best.score) best = { id: c.t.id, score: sc, ncc: r.ncc, diff: r.diff };
          }
      }
      return best;
    }
    return function match(img, box) {
      const cell = cut(img, box);
      if (!cell) return { id: null, score: 0, ncc: 0, diff: 255, empty: true };
      let r = run(view(cell));
      if (r.ncc < 0.86) { // возможно, мешают цифры количества в углу
        const other = cut(img, box, true);
        if (other) {
          const r2 = run(view(other));
          if (r2.score > r.score) r = r2;
        }
      }
      if (r.ncc < 0.72) { // часть предметов игра рисует зеркально по отношению к иконке из базы
        const r3 = run(view(mirror(cell)));
        if (r3.score > r.score) r = { ...r3, mirrored: true };
      }
      return r;
    };
  }

  function accept(r, box) {
    if (!r || !r.id) return false;
    if (box && box.h > box.w * 1.5) return r.ncc >= 0.6 && r.diff <= 46;
    return (r.ncc >= 0.74 && r.diff <= 42) || (r.ncc >= 0.72 && r.diff <= 32) || (r.ncc >= 0.6 && r.diff <= 28);
  }

  const api = { findTiles, createMatcher, prepare, cut, accept };
  if (typeof module !== 'undefined') module.exports = api;
  else root.RRIcons = api;
})(this);



