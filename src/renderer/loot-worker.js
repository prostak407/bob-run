/* Распознавание в отдельном потоке. */
importScripts('icon-match.js');
let match = null, wanted = new Set();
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
  match = RRIcons.createMatcher(list.map((t, i) => ({ id: t.id, aspect: t.aspect, px: px.subarray(i * 4096, (i + 1) * 4096) })));
}
const canvas = new OffscreenCanvas(2, 2);
const ctx = canvas.getContext('2d', { willReadFrequently: true });

onmessage = e => {
  const m = e.data;
  if (m.templates) { wanted = new Set(m.wanted); load(m.templates); return; }
  if (m.reset) { cache.clear(); state = []; return; }
  if (canvas.width !== m.bitmap.width || canvas.height !== m.bitmap.height) { canvas.width = m.bitmap.width; canvas.height = m.bitmap.height; }
  ctx.drawImage(m.bitmap, 0, 0);
  m.bitmap.close();
  m.frame = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const c = m.cursor;
  const cells = match ? RRIcons.findTiles(m.frame) : [];
  if (!cells.length || cells.dark < 6) state = []; // инвентарь закрыт
  const inside = b => c && c.x >= b.x && c.x <= b.x + b.w && c.y >= b.y && c.y <= b.y + b.h;
  const same = (a, b) => Math.abs(a.x - b.x) < 20 && Math.abs(a.y - b.y) < 20;
  // Пока курсор на предмете, игра подсвечивает ячейку и рисует подсказку поверх соседних — ничего не убираем.
  const hovering = state.some(s => inside(s.hit));
  const empty = [];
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
  }
  state = state.filter(s => {
    if (s.fresh) { s.fresh = false; return true; }
    if (empty.some(b => same(s.hit, b)) && !inside(s.hit)) return ++s.miss < 2; // предмет забрали
    return hovering || ++s.miss < 5;
  });
  postMessage({ hits: state.map(s => s.hit) });
};
