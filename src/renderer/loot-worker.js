/* Распознавание в отдельном потоке. */
importScripts('icon-match.js');
let match = null, wanted = new Set();
let state = []; // найденные предметы, живут между кадрами
const cache = new Map(); // отпечаток плитки -> {id, empty}
const CACHE_MAX = 3000;

// Отпечаток плитки: размер и 9×9 проб цвета по 3 бита на канал. Разные предметы, наложенные цифры,
// подсветка при наведении и смена фона дают разный отпечаток, а повтор того же кадра — тот же.
function print(img, b) {
  let s = `${b.w}x${b.h}:`;
  const d = img.data, W = img.width;
  for (let j = 1; j < 10; j++) {
    const y = b.y + Math.floor((b.h * j) / 10);
    for (let i = 1; i < 10; i++) {
      const p = (y * W + b.x + Math.floor((b.w * i) / 10)) * 4;
      s += String.fromCharCode(33 + (d[p] >> 5) * 64 + (d[p + 1] >> 5) * 8 + (d[p + 2] >> 5));
    }
  }
  return s;
}

function load({ list, bin }) {
  const px = new Uint8Array(bin);
  match = RRIcons.createMatcher(list.map((t, i) => ({ id: t.id, aspect: t.aspect, px: px.subarray(i * 4096, (i + 1) * 4096) })));
  cache.clear();
}

const canvas = new OffscreenCanvas(2, 2);
const ctx = canvas.getContext('2d', { willReadFrequently: true });

onmessage = e => {
  const m = e.data;
  if (m.templates) { wanted = new Set(m.wanted); load(m.templates); return; }
  if (m.reset) { cache.clear(); state = []; return; }
  if (!match) return;
  if (canvas.width !== m.bitmap.width || canvas.height !== m.bitmap.height) { canvas.width = m.bitmap.width; canvas.height = m.bitmap.height; }
  ctx.drawImage(m.bitmap, 0, 0);
  m.bitmap.close();
  const frame = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const c = m.cursor;
  const cells = RRIcons.findTiles(frame);
  const open = cells.length > 0 && cells.dark >= 6; // инвентарь открыт
  if (!open) {
    state = [];
    postMessage({ hits: [], open: false });
    return;
  }
  const inside = b => c && c.x >= b.x && c.x <= b.x + b.w && c.y >= b.y && c.y <= b.y + b.h;
  const same = (a, b) => Math.abs(a.x - b.x) < 20 && Math.abs(a.y - b.y) < 20;
  // Пока курсор на предмете, игра подсвечивает ячейку и рисует подсказку поверх соседних — ничего не убираем.
  const hovering = state.some(s => inside(s.hit));
  const empty = [];
  for (const b of cells) {
    const sig = print(frame, b);
    let found = cache.get(sig);
    if (!found) {
      const r = match(frame, b);
      const ok = RRIcons.accept(r, b);
      found = { id: ok ? r.id : null, empty: !!r.empty };
      if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
      cache.set(sig, found);
    } else if (found.id) {
      // горячие записи переставляем в конец очереди, чтобы не вытеснялись первыми
      cache.delete(sig);
      cache.set(sig, found);
    }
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
  postMessage({ hits: state.map(s => s.hit), open: true });
};
