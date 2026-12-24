'use strict';
/**
 * Офлайн-проверка распознавания предметов по иконкам (src/renderer/icon-match.js) на синтетических кадрах
 * инвентаря: сетка плиток, 579 известных иконок из data/icon-templates.bin с разными пропорциями,
 * фоном, блюром, шумом, зеркалом и цифрами количества + 48 незнакомых фигур (не должны давать ложных срабатываний).
 *
 * Запуск:  npm run test:icons
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { performance } = require('perf_hooks');
const RRIcons = require('../src/renderer/icon-match.js');

const ROOT = path.join(__dirname, '..');
const list = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/icon-templates.json'), 'utf8'));
const bin = new Uint8Array(fs.readFileSync(path.join(ROOT, 'data/icon-templates.bin')));
const tplPixels = (b, i) => b.subarray(i * 4096, (i + 1) * 4096);

/* ---------------------------------------------------------------- синтетический кадр */

// Билинейное увеличение иконки (32×32, straight alpha) с композитом на фон в (dx,dy,dw,dh).
function drawIcon(data, W, H, px, dx, dy, dw, dh, o) {
  o = o || {};
  for (let y = 0; y < dh; y++) {
    for (let x = 0; x < dw; x++) {
      let sx = ((x + 0.5) / dw) * 32 - 0.5, sy = ((y + 0.5) / dh) * 32 - 0.5;
      if (o.mirror) sx = 31 - sx;
      const ix = Math.floor(sx), iy = Math.floor(sy), fx = sx - ix, fy = sy - iy;
      let r = 0, g = 0, b = 0, a = 0;
      for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
        const qx = Math.min(31, Math.max(0, ix + i)), qy = Math.min(31, Math.max(0, iy + j));
        const w = (i ? fx : 1 - fx) * (j ? fy : 1 - fy);
        if (w <= 0) continue;
        const p = (qy * 32 + qx) * 4, al = px[p + 3] / 255;
        r += px[p] * al * w; g += px[p + 1] * al * w; b += px[p + 2] * al * w; a += al * w;
      }
      if (a < 0.01) continue;
      const ox = dx + x, oy = dy + y;
      if (ox < 0 || oy < 0 || ox >= W || oy >= H) continue;
      const p = (oy * W + ox) * 4;
      data[p] = Math.min(255, Math.max(0, data[p] * (1 - a) + r));
      data[p + 1] = Math.min(255, Math.max(0, data[p + 1] * (1 - a) + g));
      data[p + 2] = Math.min(255, Math.max(0, data[p + 2] * (1 - a) + b));
    }
  }
}

const FONT = {
  '0': ['111', '101', '101', '101', '111'], '1': ['010', '110', '010', '010', '111'], '2': ['111', '001', '111', '100', '111'],
  '3': ['111', '001', '111', '001', '111'], '4': ['101', '101', '111', '001', '001'], '5': ['111', '100', '111', '001', '111'],
  '6': ['111', '100', '111', '101', '111'], '7': ['111', '001', '010', '010', '010'], '8': ['111', '101', '111', '101', '111'],
  '9': ['111', '101', '111', '001', '111'], '$': ['011', '110', '010', '011', '110'], 'x': ['000', '101', '010', '101', '000'],
  'k': ['100', '101', '110', '101', '101'],
};
function drawText(data, W, H, text, x, y, px) {
  for (const ch of text) {
    const g = FONT[ch];
    if (g) for (let j = 0; j < 5; j++) for (let i = 0; i < 3; i++) if (g[j][i] === '1') {
      for (let dy = 0; dy < px; dy++) for (let dx = 0; dx < px; dx++) {
        const ox = x + i * px + dx, oy = y + j * px + dy;
        if (ox < 0 || oy < 0 || ox >= W || oy >= H) continue;
        const p = (oy * W + ox) * 4;
        data[p] = 236; data[p + 1] = 238; data[p + 2] = 240;
      }
    }
    x += 4 * px;
  }
}

function blurFrame(data, W, H, r) {
  const src = new Uint8ClampedArray(data), tmp = new Uint8ClampedArray(data.length);
  for (let pass = 0; pass < 2; pass++) {
    const a = pass ? tmp : src, b = pass ? src : tmp;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let r0 = 0, g0 = 0, b0 = 0, n = 0;
      for (let k = -r; k <= r; k++) {
        const xx = x + (pass ? 0 : k), yy = y + (pass ? k : 0);
        if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
        const p = (yy * W + xx) * 4; r0 += a[p]; g0 += a[p + 1]; b0 += a[p + 2]; n++;
      }
      const p = (y * W + x) * 4; b[p] = r0 / n; b[p + 1] = g0 / n; b[p + 2] = b0 / n; b[p + 3] = 255;
    }
  }
  data.set(src);
}

const GRAD = {
  empty: [[28, 30, 32], [36, 38, 41]],
  gray: [[30, 31, 33], [50, 52, 56]],
  green: [[29, 32, 30], [38, 72, 42]],
  purple: [[31, 30, 34], [72, 44, 90]],
  blue: [[29, 31, 35], [40, 58, 86]],
  gold: [[31, 30, 30], [86, 68, 30]],
  hover: [[78, 64, 22], [96, 78, 26]],
};

function makeFrame(spec) {
  const { W, H, x0, y0, cols, rows, C, G = 6, items, unknown, empty, opts } = spec;
  const P = C + G;
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const p = (y * W + x) * 4, v = 60 + ((x * 7 + y * 13) % 5) - 2; // панель — нейтрально-серый шум (лума 52..68)
    data[p] = v; data[p + 1] = v + 1; data[p + 2] = v + 2; data[p + 3] = 255;
  }
  for (let y = 0; y < y0 - 20; y++) for (let x = 0; x < W; x++) { const p = (y * W + x) * 4; data[p] = 20; data[p + 1] = 22; data[p + 2] = 24; }
  const rect = (i, j, sw, sh) => ({ x: x0 + i * P, y: y0 + j * P, w: sw * P - G, h: sh * P - G });
  function paint(r, bg, isEmpty) {
    const [top, bot] = GRAD[bg];
    for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) {
      const t = y / (r.h - 1), p = ((r.y + y) * W + r.x + x) * 4;
      const k = t < 0.25 ? t * 0.3 : 0.075 + (t - 0.25) * 1.03; // верх ячейки тёмный, как в игре
      data[p] = top[0] + (bot[0] - top[0]) * k;
      data[p + 1] = top[1] + (bot[1] - top[1]) * k;
      data[p + 2] = top[2] + (bot[2] - top[2]) * k;
    }
    if (isEmpty) {
      for (let t = 0; t < 24; t++) for (let w = 0; w < 2; w++) {
        const xx = r.x + r.w * 0.38 + t * (r.w * 0.24 / 24), yy = r.y + r.h * 0.46 + t * (r.h * 0.3 / 24);
        for (const s of [-1, 1]) {
          const px = Math.round(xx + s * t * 0.6), py = Math.round(yy + w);
          if (px >= r.x && px < r.x + r.w && py >= r.y && py < r.y + r.h) { const p = (py * W + px) * 4; data[p] = 58; data[p + 1] = 60; data[p + 2] = 62; }
        }
      }
    }
  }
  const truth = [];
  for (const e of empty || []) { paint(rect(e[0], e[1], 1, 1), e[2] || 'empty', true); }
  for (const it of items) {
    const r = rect(it.slot[0], it.slot[1], it.sw || 1, it.sh || 1);
    paint(r, it.bg || 'gray', false);
    const scale = it.scale || 0.8, maxW = r.w - C * 0.12, maxH = r.h - C * 0.12;
    const asp = it.aspect || 1;
    let dw, dh;
    if (asp >= maxW / maxH) { dw = maxW * scale; dh = dw / asp; } else { dh = maxH * scale; dw = dh * asp; }
    dw = Math.round(dw); dh = Math.round(dh);
    drawIcon(data, W, H, tplPixels(bin, it.tpl), r.x + ((r.w - dw) >> 1), r.y + ((r.h - dh) >> 1), dw, dh, { mirror: it.mirror });
    if (it.digits) drawText(data, W, H, it.digits, r.x + Math.round(r.w * 0.58), r.y + Math.round(r.h * 0.78), Math.max(1, Math.round(C / 38)));
    truth.push({ box: { x: r.x, y: r.y, w: r.w, h: r.h }, id: it.id, label: it.label, unknown: false });
  }
  for (const u of unknown || []) {
    const r = rect(u.slot[0], u.slot[1], 1, 1);
    paint(r, u.bg || 'blue', false);
    const cx = r.x + r.w / 2, cy = r.y + r.h / 2, rx = r.w * 0.28, ry = r.h * 0.34;
    for (let y = Math.floor(cy - ry); y <= cy + ry; y++) for (let x = Math.floor(cx - rx); x <= cx + rx; x++) {
      const nx = (x - cx) / rx, ny = (y - cy) / ry;
      const d = u.shape === 'diamond' ? Math.abs(nx) + Math.abs(ny) : nx * nx + ny * ny;
      if (d <= 1) {
        const p = (y * W + x) * 4;
        data[p] = 220 - 120 * Math.abs(nx); data[p + 1] = 40 + 150 * (ny * 0.5 + 0.5); data[p + 2] = 60 + 90 * ny;
      }
    }
    truth.push({ box: { x: r.x, y: r.y, w: r.w, h: r.h }, id: null, label: 'unknown#' + u.slot.join(','), unknown: true });
  }
  if (opts.gain && opts.gain !== 1) for (let p = 0; p < data.length; p += 4) {
    data[p] = Math.min(255, data[p] * opts.gain); data[p + 1] = Math.min(255, data[p + 1] * opts.gain); data[p + 2] = Math.min(255, data[p + 2] * opts.gain);
  }
  if (opts.blur) blurFrame(data, W, H, opts.blur);
  if (opts.noise) {
    let s = 12345;
    const rnd = () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
    for (let p = 0; p < data.length; p += 4) {
      for (let c = 0; c < 3; c++) data[p + c] = Math.min(255, Math.max(0, data[p + c] + (rnd() - 0.5) * 2 * opts.noise));
    }
  }
  return { frame: { data, width: W, height: H }, truth };
}

/* ---------------------------------------------------------------- сценарий */

const groups = new Map();
list.forEach((t, i) => { if (!groups.has(t.id)) groups.set(t.id, []); groups.get(t.id).push(i); });
const ids = [...groups.keys()];
const area = i => { let a = 0; const px = tplPixels(bin, i); for (let p = 3; p < 4096; p += 4) if (px[p] > 150) a++; return a; };
const pick = new Map(ids.map(id => [id, groups.get(id).slice().sort((a, b) => area(b) - area(a))[0]]));
const idAspect = new Map(ids.map(id => [id, list[pick.get(id)].aspect]));
const rmsCache = new Map();
function aliasRms(a, b) {
  const key = a < b ? a + '|' + b : b + '|' + a;
  if (rmsCache.has(key)) return rmsCache.get(key);
  let best = 1e9;
  for (const ia of groups.get(a) || []) for (const ib of groups.get(b) || []) {
    const pa = tplPixels(bin, ia), pb = tplPixels(bin, ib);
    let s = 0;
    for (let p = 0; p < 4096; p += 4) for (let c = 0; c < 3; c++) {
      const va = pa[p + c] * pa[p + 3] / 255, vb = pb[p + c] * pb[p + 3] / 255;
      s += (va - vb) * (va - vb);
    }
    const rms = Math.sqrt(s / 3072);
    if (rms < best) best = rms;
  }
  rmsCache.set(key, best);
  return best;
}

const W = 1400, H = 1000, cols = 11, rows = 7, C = 98, G = 6, x0 = 100, y0 = 60;
const optsCycle = [
  { gain: 1.0, blur: 0, noise: 0 }, { gain: 0.93, blur: 0, noise: 0 }, { gain: 1.0, blur: 1, noise: 0 },
  { gain: 0.97, blur: 0, noise: 5 }, { gain: 1.04, blur: 1, noise: 3 }, { gain: 0.9, blur: 1, noise: 4 },
];
const frames = [];
let cursor = 0, frameNo = 0, seed = 777;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
while (cursor < ids.length) {
  const used = new Uint8Array(cols * rows), items = [], unknown = [], empty = [];
  const free = () => { let n = 0; for (let k = 0; k < used.length; k++) if (!used[k]) n++; return n; };
  for (let j = 0; j < rows && cursor < ids.length; j++) for (let i = 0; i < cols && cursor < ids.length; i++) {
    if (used[j * cols + i] || free() <= 4 + 6 + 2) continue;
    const id = ids[cursor];
    const wide = idAspect.get(id) > 1.32 && i + 1 < cols && !used[j * cols + i + 1];
    used[j * cols + i] = 1;
    if (wide) used[j * cols + i + 1] = 1;
    const roll = rnd();
    const bg = roll < 0.22 ? 'green' : roll < 0.36 ? 'purple' : roll < 0.42 ? 'blue' : roll < 0.47 ? 'gold' : 'gray';
    const digits = rnd() < 0.25 ? ['x3', '$783', '12k', 'x10', '$1.2k'][Math.floor(rnd() * 5)] : null;
    items.push({ id, tpl: pick.get(id), aspect: idAspect.get(id), slot: [i, j], sw: wide ? 2 : 1, bg, mirror: rnd() < 0.08, digits, scale: 0.72 + rnd() * 0.2, label: `f${frameNo}` });
    cursor++;
  }
  let u = 0, e = 0;
  for (let j = rows - 1; j >= 0; j--) for (let i = cols - 1; i >= 0; i--) {
    if (used[j * cols + i]) continue;
    if (u < 4) { unknown.push({ slot: [i, j], shape: u % 2 ? 'diamond' : 'ellipse', bg: u % 2 ? 'blue' : 'purple' }); u++; }
    else if (e < 6) { empty.push([i, j, 'empty']); e++; }
    used[j * cols + i] = 1;
  }
  const hoverIdx = frameNo % 3 === 0 ? items.findIndex(s => s.sw === 1 && s.slot[1] === 0) : -1;
  if (hoverIdx >= 0) items[hoverIdx].bg = 'hover';
  frames.push(makeFrame({ W, H, x0, y0, cols, rows, C, G, items, unknown, empty, opts: optsCycle[frameNo % optsCycle.length] }));
  frameNo++;
}

const tInit0 = performance.now();
assert.strictEqual(typeof RRIcons.findTiles, 'function', 'findTiles экспортируется');
assert.strictEqual(typeof RRIcons.createMatcher, 'function', 'createMatcher экспортируется');
assert.strictEqual(typeof RRIcons.accept, 'function', 'accept экспортируется');
const match = RRIcons.createMatcher(list.map((t, i) => ({ id: t.id, aspect: t.aspect, px: tplPixels(bin, i) })));
const tInit = performance.now() - tInit0;

// прогрев
RRIcons.findTiles(frames[0].frame);
for (const t of frames[0].truth.slice(0, 8)) if (!t.unknown) match(frames[0].frame, t.box);

const st = { tp: 0, alias: 0, wrong: 0, rejected: 0, known: 0, unknownOk: 0, fp: 0, missed: 0, findMs: 0, matchMs: 0 };
const tBegin = performance.now();
for (const fr of frames) {
  const t0 = performance.now();
  const cells = RRIcons.findTiles(fr.frame);
  st.findMs += performance.now() - t0;
  assert.ok(Array.isArray(cells) && typeof cells.dark === 'number', 'findTiles возвращает список плиток с .dark');
  const claimed = new Set();
  for (const t of fr.truth) {
    const cx = t.box.x + t.box.w / 2, cy = t.box.y + t.box.h / 2;
    const idx = cells.findIndex((b, i) => !claimed.has(i) && cx >= b.x && cx <= b.x + b.w && cy >= b.y && cy <= b.y + b.h);
    if (idx < 0) { st.missed++; continue; }
    claimed.add(idx);
    const b = cells[idx];
    const t1 = performance.now();
    const r = match(fr.frame, b);
    st.matchMs += performance.now() - t1;
    const ok = RRIcons.accept(r, b);
    const id = ok ? r.id : null;
    if (t.unknown) { if (id === null) st.unknownOk++; else { st.fp++; console.log('  FALSE POSITIVE:', id, t.label, 'box', b.w + 'x' + b.h); } continue; }
    st.known++;
    if (id === t.id) st.tp++;
    else if (id === null) st.rejected++;
    else if (aliasRms(t.id, id) < 18) st.alias++;
    else { st.wrong++; console.log('  WRONG:', t.id, '->', id, 'box', b.w + 'x' + b.h, t.label); }
  }
  // у ячеек с большим полем обзора (запасные позиции вокруг сетки) не должно быть распознанных предметов
}
const total = performance.now() - tBegin;
const correct = st.tp + st.alias;
const pct = 100 * correct / st.known;

console.log(`icon-match.js: ${frames.length} кадров, ${st.known} известных + ${st.unknownOk + st.fp} неизвестных`);
console.log(`  инициализация ${tInit.toFixed(1)} мс, findTiles ${(st.findMs / frames.length).toFixed(1)} мс/кадр, сопоставление ${(st.matchMs / st.known).toFixed(2)} мс/ячейка`);
console.log(`  известно: точный id ${st.tp}/${st.known} (${(100 * st.tp / st.known).toFixed(1)}%), +иконки-двойники ${st.alias} => ${pct.toFixed(1)}%, мимо ${st.wrong}, отклонено ${st.rejected}`);
console.log(`  неизвестно: отклонено ${st.unknownOk}, ложных ${st.fp}; пропущено плиток ${st.missed}`);

let passed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log('  ok  ' + name); }
  catch (e) { console.error('FAIL  ' + name); throw e; }
}
console.log('test-icons:');
check('все плитки с предметами найдены', () => assert.strictEqual(st.missed, 0));
check('незнакомые предметы не дают ложных срабатываний', () => assert.strictEqual(st.fp, 0));
check('точность распознавания не ниже 82%', () => assert.ok(pct >= 82, `точность ${pct.toFixed(1)}%`));
check('доля точных id не ниже 68%', () => assert.ok(st.tp / st.known >= 0.68, `точных ${(100 * st.tp / st.known).toFixed(1)}%`));
check('скорость: сопоставление быстрее 8 мс/ячейка, поиск плиток быстрее 25 мс/кадр', () => {
  assert.ok(st.matchMs / st.known < 8, `${(st.matchMs / st.known).toFixed(2)} мс/ячейка`);
  assert.ok(st.findMs / frames.length < 25, `${(st.findMs / frames.length).toFixed(1)} мс/кадр`);
});
check('пустая однотонная ячейка не распознаётся', () => {
  const empty = { data: new Uint8ClampedArray(98 * 98 * 4).fill(60), width: 98, height: 98 };
  assert.strictEqual(RRIcons.cut(empty, { x: 0, y: 0, w: 98, h: 98 }), null, 'cut пустой области — null');
  const r = match(empty, { x: 0, y: 0, w: 98, h: 98 });
  assert.strictEqual(r.id, null);
  assert.strictEqual(RRIcons.accept(r, { w: 98, h: 98 }), false);
});
console.log(`\nOK: ${passed} проверок пройдено (${(total / 1000).toFixed(1)} с)`);
