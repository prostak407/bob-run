/* Распознавание в отдельном потоке. */
importScripts('icon-match.js');
let match = null, wanted = new Set();
let last = null;

// Контрольные точки в ячейках и зазорах: по ним за миллисекунду видно, что инвентарь закрыли.
function probe(img, cells) {
  return cells.flatMap(b => [[b.x + (b.w >> 1), b.y - 2], [b.x - 2, b.y + (b.h >> 1)], [b.x + 6, b.y + 6]]).map(([x, y]) => {
    const i = (Math.max(0, y) * img.width + Math.max(0, x)) * 4;
    return [i, img.data[i], img.data[i + 1], img.data[i + 2]];
  });
}
const unchanged = (img, pts) =>
  pts.filter(([i, r, g, b]) => Math.abs(img.data[i] - r) + Math.abs(img.data[i + 1] - g) + Math.abs(img.data[i + 2] - b) < 20).length / pts.length;
let state = []; // найденные предметы, живут между кадрами
const cache = new Map(); // отпечаток плитки -> предмет или null

function print(img, b) {
  let s = `${b.w}x${b.h}:`;
  for (let j = 1; j < 10; j++)
    for (let i = 1; i < 10; i++) {
      const p = ((b.y + Math.floor((b.h * j) / 10)) * img.width + b.x + Math.floor((b.w * i) / 10)) * 4;
      s += String.fromCharCode(33 + (img.data[p] >> 5) * 64 + (img.data[p + 1] >> 5) * 8 + (img.data[p + 2] >> 5));
    }
  return s;
}

function load({ list, bin }) {
  const px = new Uint8Array(bin);
  match = RRIcons.createMatcher(list.map((t, i) => ({ id: t.id, aspect: t.aspect, r: t.r, px: px.subarray(i * 4096, (i + 1) * 4096) })));
}
const canvas = new OffscreenCanvas(2, 2);
const ctx = canvas.getContext('2d', { willReadFrequently: true });

onmessage = e => {
  const m = e.data;
  if (m.templates) { wanted = new Set(m.wanted); load(m.templates); return; }
  if (m.reset) { cache.clear(); state = []; last = null; return; }
  if (canvas.width !== m.bitmap.width || canvas.height !== m.bitmap.height) { canvas.width = m.bitmap.width; canvas.height = m.bitmap.height; }
  ctx.drawImage(m.bitmap, 0, 0);
  m.bitmap.close();
  m.frame = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const c = m.cursor;
  // Сетка пропала — убираем рамки сразу, не дожидаясь разбора кадра (и даже если курсор на предмете).
  if (last && unchanged(m.frame, last.points) < 0.5) {
    state = [];
    last = null;
    postMessage({ hits: [] });
  }
  // Картинка инвентаря не изменилась — не ищем ячейки заново.
  let cells = null;
  if (last && ++last.age < 8 && last.sigs.filter((s, i) => print(m.frame, last.cells[i]) === s).length >= last.sigs.length * 0.92) cells = last.cells;
  if (!cells) {
    cells = match ? RRIcons.findTiles(m.frame) : [];
    last = cells.dark >= 6 ? { cells, sigs: cells.map(b => print(m.frame, b)), points: probe(m.frame, cells), age: 0 } : null;
  }
  if (!cells.length || cells.dark < 6) state = []; // инвентарь закрыт
  const inside = b => c && c.x >= b.x && c.x <= b.x + b.w && c.y >= b.y && c.y <= b.y + b.h;
  const same = (a, b) => Math.abs(a.x - b.x) < 20 && Math.abs(a.y - b.y) < 20;
  // Пока курсор на предмете, игра подсвечивает ячейку и рисует подсказку поверх соседних — ничего не убираем.
  const hovering = state.some(s => inside(s.hit));
  const empty = [];
  let posted = Date.now();
  for (const b of cells) {
    const sig = print(m.frame, b);
    if (!cache.has(sig)) {
      const r = match(m.frame, b);
      // Высокие предметы (фигурки) в базе нарисованы чуть иначе — порог для них мягче.
      const ok = b.h > b.w * 1.5
        ? r.ncc >= 0.6 && r.diff <= 46
        : (r.ncc >= 0.72 && r.diff <= 32) || (r.ncc >= 0.86 && r.diff <= 40);
      cache.set(sig, { id: ok ? r.id : null, empty: !!r.empty });
      if (cache.size > 1500) cache.delete(cache.keys().next().value);
    }
    const found = cache.get(sig);
    if (found.empty) empty.push(b);
    if (!found.id) continue;
    state = state.filter(s => !same(s.hit, b));
    state.push({ hit: { ...b, id: found.id, wanted: wanted.has(found.id) }, miss: 0, fresh: true });
    // Новые предметы показываем сразу, не дожидаясь всей сумки.
    if (Date.now() - posted > 80) { posted = Date.now(); postMessage({ hits: state.map(s => s.hit) }); }
  }
  state = state.filter(s => {
    if (s.fresh) { s.fresh = false; return true; }
    if (empty.some(b => same(s.hit, b)) && !inside(s.hit)) return ++s.miss < 2; // предмет забрали
    return hovering || ++s.miss < 5;
  });
  postMessage({ hits: state.map(s => s.hit), done: true });
};
