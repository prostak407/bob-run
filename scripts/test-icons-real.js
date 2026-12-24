'use strict';
/**
 * Проверка распознавания предметов по настоящим иконкам каталога без игры
 * (Electron: nativeImage + icon-match + loot-icons).
 *
 * Что проверяем:
 *  1. Загрузка иконок каталога: все 579 предметов с картинкой (включая PNG из items-ow-png),
 *     все 35 ключей и все позиции коллекций попали в разметку «нужных».
 *  2. findTiles находит квадратные и широкие плитки всех цветов редкости.
 *  3. Каждый ключ на своей плитке узнаётся как именно этот ключ, а не ключ другого здания.
 *  4. Все иконки каталога узнаются на нарисованных плитках (масштаб/сдвиг/цвет).
 *     Часть предметов в каталоге использует один и тот же рисунок — такие пары
 *     считаются равнозначными; ключи проверяются строго по id.
 *  5. Пустые плитки без предмета не дают ложных срабатываний.
 *  6. Широкие плитки (2:1) и скорость распознавания.
 *
 * Запуск:  npm run test:icons:real
 *          (electron scripts/test-icons-real.js --no-sandbox)
 */
const { app, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');

const RRIcons = require('../src/renderer/icon-match');
const { loadLootIcons } = require('../src/main/loot-icons');

const ROOT = path.join(__dirname, '..');
const RENDERER = path.join(ROOT, 'src', 'renderer');

function readJson(name) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'data', name), 'utf8'));
}

// Цвета плиток по редкости: сверху тёмный нейтральный (как в игре), снизу — цвет редкости.
const TILE_BG = {
  common: [[29, 30, 33], [84, 96, 114]],
  green: [[29, 31, 31], [45, 110, 72]],
  blue: [[29, 30, 34], [40, 72, 130]],
  purple: [[30, 29, 34], [92, 62, 130]],
  gold: [[31, 30, 30], [150, 118, 42]],
  red: [[31, 29, 29], [138, 52, 46]],
};

function bgFor(item) {
  const c = item.rarityColor || '';
  if (c === '#51cf66') return TILE_BG.green;
  if (c === '#b197fc') return TILE_BG.purple;
  if (c === '#ffd43b') return TILE_BG.gold;
  if (c === '#ff6b6b') return TILE_BG.red;
  if (c === '#9aa7b8') return TILE_BG.common;
  return TILE_BG.blue;
}

// Панель инвентаря вокруг плиток — нейтрально-серая (яркость 52..68), как в игре.
function panelAt(frame, x, y) {
  const p = (y * frame.width + x) * 4;
  const v = 60 + ((x * 7 + y * 13) % 5) - 2;
  frame.data[p] = v; frame.data[p + 1] = v + 1; frame.data[p + 2] = v + 2; frame.data[p + 3] = 255;
}

function makeFrame(w, h) {
  const frame = { data: new Uint8ClampedArray(w * h * 4), width: w, height: h };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) panelAt(frame, x, y);
  return frame;
}

function clearRect(frame, x, y, w, h) {
  for (let yy = Math.max(0, y); yy < Math.min(frame.height, y + h); yy++)
    for (let xx = Math.max(0, x); xx < Math.min(frame.width, x + w); xx++) panelAt(frame, xx, yy);
}

/** Рисует градиент плитки (без предмета). */
function drawTileBg(frame, x, y, w, h, bg) {
  const top = bg[0], bot = bg[1];
  for (let yy = 0; yy < h; yy++) {
    const k = h > 1 ? yy / (h - 1) : 0;
    const r = Math.round(top[0] + (bot[0] - top[0]) * k);
    const g = Math.round(top[1] + (bot[1] - top[1]) * k);
    const b = Math.round(top[2] + (bot[2] - top[2]) * k);
    for (let xx = 0; xx < w; xx++) {
      const px = x + xx, py = y + yy;
      if (px < 0 || py < 0 || px >= frame.width || py >= frame.height) continue;
      const p = (py * frame.width + px) * 4;
      frame.data[p] = r; frame.data[p + 1] = g; frame.data[p + 2] = b; frame.data[p + 3] = 255;
    }
  }
}

/** Границы непрозрачной части иконки (alpha > 40). */
function alphaBox(icon) {
  const { data, width, height } = icon;
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      if (data[(y * width + x) * 4 + 3] > 40) {
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
  return x1 >= x0 ? { x0, y0, x1, y1, cw: x1 - x0 + 1, ch: y1 - y0 + 1 } : null;
}

/**
 * Рисует иконку по центру плитки с масштабом sc (доля меньшей стороны плитки),
 * сдвигом dx/dy в пикселях плитки и необязательным тонированием tint = [kr,kg,kb].
 */
function drawIcon(frame, x, y, w, h, icon, opt = {}) {
  const box = alphaBox(icon);
  if (!box) return;
  const sc = opt.sc || 0.9;
  const dx = opt.dx || 0, dy = opt.dy || 0;
  const tint = opt.tint || [1, 1, 1];
  const k = Math.min((w * sc) / box.cw, (h * sc) / box.ch);
  const dw = Math.max(1, Math.round(box.cw * k)), dh = Math.max(1, Math.round(box.ch * k));
  const ox = Math.round(x + (w - dw) / 2 + dx), oy = Math.round(y + (h - dh) / 2 + dy);
  const { data, width: iw, height: ih } = icon;
  // Билинейная выборка из исходной иконки — как при сглаживании в игре.
  const sample = (fx, fy, c) => {
    const sx = Math.min(iw - 1, Math.max(0, fx)), sy = Math.min(ih - 1, Math.max(0, fy));
    const ix = Math.floor(sx), iy = Math.floor(sy);
    const ax = sx - ix, ay = sy - iy;
    const ix1 = Math.min(iw - 1, ix + 1), iy1 = Math.min(ih - 1, iy + 1);
    const p00 = (iy * iw + ix) * 4, p10 = (iy * iw + ix1) * 4, p01 = (iy1 * iw + ix) * 4, p11 = (iy1 * iw + ix1) * 4;
    const top = data[p00 + c] * (1 - ax) + data[p10 + c] * ax;
    const bot = data[p01 + c] * (1 - ax) + data[p11 + c] * ax;
    return top * (1 - ay) + bot * ay;
  };
  for (let j = 0; j < dh; j++) {
    for (let i = 0; i < dw; i++) {
      const px = ox + i, py = oy + j;
      if (px < 0 || py < 0 || px >= frame.width || py >= frame.height) continue;
      const fx = box.x0 + ((i + 0.5) * box.cw) / dw - 0.5;
      const fy = box.y0 + ((j + 0.5) * box.ch) / dh - 0.5;
      const a = sample(fx, fy, 3) / 255;
      if (a <= 0.01) continue;
      const p = (py * frame.width + px) * 4;
      const fr = Math.min(255, sample(fx, fy, 0) * tint[0]);
      const fg = Math.min(255, sample(fx, fy, 1) * tint[1]);
      const fb = Math.min(255, sample(fx, fy, 2) * tint[2]);
      frame.data[p] = Math.round(frame.data[p] * (1 - a) + fr * a);
      frame.data[p + 1] = Math.round(frame.data[p + 1] * (1 - a) + fg * a);
      frame.data[p + 2] = Math.round(frame.data[p + 2] * (1 - a) + fb * a);
      frame.data[p + 3] = 255;
    }
  }
}

/** Принятый кандидат матчера (наш API: один лучший результат + RRIcons.accept(r, box)). */
function pickAccepted(list, box) {
  for (const r of list || []) if (RRIcons.accept(r, box)) return r;
  return null;
}

// В каталоге один и тот же арт встречается у десятков предметов (например, fan_1/fan_2/fan_3
// или все уровни car_ecu имеют одинаковые байты PNG). Отличить их по картинке невозможно,
// поэтому для не-ключей проверяем визуальную равнозначность: рисуем иконку по центру 48×48
// на чёрном фоне и сравниваем среднюю разницу цвета.
const SAME_ART_MAD = 12;
function artFingerprint(icon) {
  const f = makeFrame(48, 48);
  for (let i = 0; i < f.data.length; i += 4) {
    f.data[i] = 0; f.data[i + 1] = 0; f.data[i + 2] = 0; f.data[i + 3] = 255;
  }
  drawIcon(f, 0, 0, 48, 48, icon, { sc: 0.94 });
  return f.data;
}
function artMad(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i += 4)
    s += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
  return s / (a.length * 0.75);
}

app.commandLine.appendSwitch('disable-gpu');
app.whenReady().then(async () => {
  let code = 1;
  try {
    const cols = readJson('collections.json');
    const catalog = readJson('items.json').items || [];
    const inSets = new Set(cols.items.map(i => i.catalogId || i.id));
    const tLoad = Date.now();
    const { icons, wanted, missing } = loadLootIcons(
      nativeImage,
      RENDERER,
      catalog,
      it => inSets.has(it.id) || it.owType === 'Key',
    );
    const loadMs = Date.now() - tLoad;
    const byId = new Map(icons.map(i => [i.id, i]));
    const art = new Map(icons.map(i => [i.id, artFingerprint(i)]));
    const sameArt = (a, b) => a === b || (art.has(a) && art.has(b) && artMad(art.get(a), art.get(b)) < SAME_ART_MAD);
    const keyItems = catalog.filter(i => i.owType === 'Key');
    const keySet = new Set(keyItems.map(i => i.id));
    const keysLoaded = keyItems.filter(i => byId.has(i.id));
    const colIcons = cols.items.filter(ci => byId.has(ci.catalogId || ci.id));
    const wantSet = new Set(wanted);
    const keyWanted = keysLoaded.filter(i => wantSet.has(i.id));
    const colWanted = cols.items.filter(ci => wantSet.has(ci.catalogId || ci.id));
    console.log(
      `[icons] иконок: ${icons.length}/${catalog.length}, пропущено без картинки: ${missing.length}, ключей: ${keysLoaded.length}/${keyItems.length}, ` +
        `коллекций: ${colIcons.length}/${cols.items.length}, загрузка ${loadMs} мс`,
    );
    let failures = 0;
    const check = (name, cond, detail = '') => {
      console.log(`  ${cond ? 'ok  ' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
      if (!cond) failures++;
    };
    check('загружены все 579 предметов с иконками', icons.length === 579, `получено ${icons.length}`);
    check('все 35 ключей имеют иконку', keysLoaded.length === keyItems.length, `${keysLoaded.length}/${keyItems.length}`);
    check('все ключи в списке «нужных»', keyWanted.length === keyItems.length, `${keyWanted.length}/${keyItems.length}`);
    check('все 116 позиций коллекций в списке «нужных»', colWanted.length === cols.items.length, `${colWanted.length}/${cols.items.length}`);

    const tMatchInit = Date.now();
    const templates = icons.map(i => RRIcons.prepare(i)).filter(Boolean);
    const match = RRIcons.createMatcher(templates);
    const detailed = (frame, box) => [match(frame, box)];
    const initMs = Date.now() - tMatchInit;

    // 2. findTiles: сетка 3×2 из плиток всех цветов редкости и широкие плитки 2:1.
    {
      // Сетка как в инвентаре: шаг C + 6 (между плитками серая панель), сторона C.
      const C = 70, G = 6, pitch = C + G;
      const frame = makeFrame(800, 600);
      const names = Object.keys(TILE_BG);
      const rects = [];
      for (let i = 0; i < names.length; i++) {
        const x = 100 + (i % 3) * pitch, y = 80 + Math.floor(i / 3) * pitch;
        drawTileBg(frame, x, y, C, C, TILE_BG[names[i]]);
        rects.push({ x, y, w: C, h: C });
      }
      const boxes = RRIcons.findTiles(frame);
      const missTiles = rects.filter(r => !boxes.some(b => Math.abs(b.x - r.x) < 8 && Math.abs(b.y - r.y) < 8 && Math.abs(b.w - r.w) < 8 && Math.abs(b.h - r.h) < 8));
      const found = rects.filter(r => !missTiles.includes(r));
      check('findTiles находит плитки всех 6 цветов редкости', found.length === rects.length, `${found.length}/${rects.length}${missTiles.length ? `; не найдены цвета: ${missTiles.map(r => names[rects.indexOf(r)])}` : ''}; рамки: ${JSON.stringify(boxes)}`);

      // Широкая плитка (2:1) занимает две позиции сетки: шаг 2*pitch, плюс одиночная снизу.
      const wideFrame = makeFrame(800, 600);
      const P = Math.round(C * 1.035);
      drawTileBg(wideFrame, 100, 100, C + P, C, TILE_BG.blue);
      drawTileBg(wideFrame, 100 + 2 * P, 100, C + P, C, TILE_BG.gold);
      drawTileBg(wideFrame, 100, 100 + P, C, C, TILE_BG.green);
      const wb = RRIcons.findTiles(wideFrame);
      const wides = wb.filter(b => b.w > b.h * 1.5);
      const single = wb.some(b => Math.abs(b.x - 100) < 8 && Math.abs(b.y - (100 + P)) < 8 && Math.abs(b.w - C) < 8 && Math.abs(b.h - C) < 8);
      check('findTiles находит широкие плитки 2:1', wides.length === 2 && single, `широких: ${wides.length}, одиночная: ${single}, всего рамок: ${wb.length}`);
    }

    // 3. Все ключи на плитках: правильный id, без путаницы с другими зданиями.
    const KEY_TILE = 96;
    const frame = makeFrame(420, 900);
    const tileAt = (x, y, w, h, item, opt) => {
      clearRect(frame, x - 2, y - 2, w + 4, h + 4);
      drawTileBg(frame, x, y, w, h, bgFor(item));
      drawIcon(frame, x, y, w, h, byId.get(item.id), opt);
    };
    const scales = [0.8, 0.86, 0.92, 0.98, 0.72, 1.0];
    const shifts = [0, -1, 1, 0, 1, -1];
    {
      let ok = 0, wrong = [], rejected = [];
      keyItems.forEach((it, i) => {
        const x = 30, y = 30;
        tileAt(x, y, KEY_TILE, KEY_TILE, it, { sc: scales[i % scales.length], dx: shifts[i % shifts.length], dy: shifts[(i + 2) % shifts.length] });
        // Сначала проверяем весь путь: findTiles → match.
        const boxes = RRIcons.findTiles(frame);
        const box = boxes[0] || { x, y, w: KEY_TILE, h: KEY_TILE };
        const list = detailed(frame, box);
        const picked = pickAccepted(list, box);
        if (picked && picked.id === it.id) ok++;
        else if (!picked) rejected.push(`${it.id} (top ${list[0] && list[0].id}:${list[0] && list[0].ncc.toFixed(2)}/${list[0] && list[0].diff.toFixed(0)})`);
        else wrong.push(`${it.id} → ${picked.id} (${picked.ncc.toFixed(2)}/${picked.diff.toFixed(0)})`);
      });
      check(
        `все 35 ключей узнаются правильно (${ok}/35)`,
        ok === keyItems.length,
        wrong.length || rejected.length ? `неверно: ${wrong.join('; ') || '—'}; не распознано: ${rejected.join('; ') || '—'}` : '',
      );
    }

    // 3b. Ключи с лёгким перекрашиванием (в игре они отличаются по цвету от вики-иконок).
    {
      const tints = [[1, 0.88, 0.8], [0.86, 1, 0.9], [0.9, 0.9, 1.08], [1.06, 0.96, 0.86]];
      let ok = 0, wrong = [], rejected = [];
      keyItems.forEach((it, i) => {
        const x = 30, y = 30;
        const box = { x, y, w: KEY_TILE, h: KEY_TILE };
        tileAt(x, y, KEY_TILE, KEY_TILE, it, { sc: scales[i % scales.length], dx: shifts[i % shifts.length], dy: shifts[(i + 2) % shifts.length], tint: tints[i % tints.length] });
        const list = detailed(frame, box);
        const picked = pickAccepted(list, box);
        if (picked && picked.id === it.id) ok++;
        else if (!picked) rejected.push(`${it.id} (top ${list[0] && list[0].id}:${list[0] && list[0].ncc.toFixed(2)}/${list[0] && list[0].diff.toFixed(0)})`);
        else wrong.push(`${it.id} → ${picked.id}`);
      });
      check(`ключи с лёгким тонированием: ${ok}/35`, ok >= 30, `неверно: ${wrong.slice(0, 5).join('; ') || '—'}; не распознано: ${rejected.slice(0, 5).join('; ') || '—'}`);
    }

    // 4. Все иконки каталога на квадратных плитках.
    {
      const scalesAll = [0.78, 0.84, 0.9, 0.96, 1.0];
      const shiftsAll = [0, -1, 1, -2, 2];
      let ok = 0, same = 0, wrong = [], rejected = [];
      const t0 = Date.now();
      let calls = 0;
      const box = { x: 30, y: 30, w: KEY_TILE, h: KEY_TILE };
      catalog.forEach((it, i) => {
        const icon = byId.get(it.id);
        if (!icon) return;
        tileAt(box.x, box.y, KEY_TILE, KEY_TILE, it, { sc: scalesAll[i % scalesAll.length], dx: shiftsAll[i % shiftsAll.length], dy: shiftsAll[(i + 2) % shiftsAll.length] });
        const list = detailed(frame, box);
        calls++;
        const picked = pickAccepted(list, box);
        if (picked && picked.id === it.id) ok++;
        else if (!picked) rejected.push(`${it.id} (top ${list[0] && list[0].id}:${list[0] && list[0].ncc.toFixed(2)}/${list[0] && list[0].diff.toFixed(0)})`);
        else if (!keySet.has(it.id) && sameArt(it.id, picked.id)) { ok++; same++; }
        else wrong.push(`${it.id} → ${picked.id} (${picked.ncc.toFixed(2)}/${picked.diff.toFixed(0)})`);
      });
      const msPer = (Date.now() - t0) / Math.max(1, calls);
      const strictOk = calls - rejected.length - wrong.length;
      check(
        `узнавание иконок каталога: ${ok}/${calls} (${Math.round((ok / calls) * 1000) / 10}%)`,
        ok >= calls - 13 && wrong.length <= 3 && rejected.length <= 10,
        `верно по id ${strictOk}, тот же арт у ${same}, неверно ${wrong.length}: ${wrong.join('; ') || '—'}; не распознано ${rejected.length}: ${rejected.join('; ') || '—'}`,
      );
      console.log(`[icons] среднее время распознавания плитки: ${msPer.toFixed(2)} мс (подготовка ${templates.length} шаблонов и матчера: ${initMs} мс)`);
      check('распознавание плитки быстрее 25 мс (без лагов)', msPer < 25, `${msPer.toFixed(2)} мс`);
    }

    // 5. Пустые плитки без предмета не должны давать ложных срабатываний.
    {
      let falsePos = 0;
      const bgNames = Object.keys(TILE_BG);
      for (let i = 0; i < 36; i++) {
        const x = 30, y = 30;
        const box = { x, y, w: KEY_TILE, h: KEY_TILE };
        clearRect(frame, x - 2, y - 2, KEY_TILE + 4, KEY_TILE + 4);
        drawTileBg(frame, x, y, KEY_TILE, KEY_TILE, TILE_BG[bgNames[i % bgNames.length]]);
        const list = detailed(frame, box);
        if (pickAccepted(list, box)) falsePos++;
      }
      check('пустые плитки: 0 ложных срабатываний', falsePos === 0, `ложных: ${falsePos}/36`);
    }

    // 6. Широкие плитки (2:1): выборка из 60 предметов.
    {
      let ok = 0, same = 0, wrong = [], rejected = [];
      const sample = catalog.filter(it => byId.has(it.id)).filter((_, i) => i % 9 === 0).slice(0, 60);
      for (const [idx, it] of sample.entries()) {
        const box = { x: 20, y: 30, w: 180, h: 90 };
        clearRect(frame, box.x - 2, box.y - 2, box.w + 4, box.h + 4);
        drawTileBg(frame, box.x, box.y, box.w, box.h, bgFor(it));
        drawIcon(frame, box.x, box.y, box.w, box.h, byId.get(it.id), { sc: [0.82, 0.9, 0.98][idx % 3] });
        const list = detailed(frame, box);
        const picked = pickAccepted(list, box);
        if (picked && picked.id === it.id) ok++;
        else if (!picked) rejected.push(it.id);
        else if (!keySet.has(it.id) && sameArt(it.id, picked.id)) { ok++; same++; }
        else wrong.push(`${it.id} → ${picked.id}`);
      }
      check(
        `широкие плитки 2:1: ${ok}/${sample.length}`,
        ok >= sample.length - 6 && wrong.length <= 1,
        `неверно ${wrong.length}${wrong.length ? `: ${wrong.slice(0, 4).join('; ')}` : ''}, не распознано ${rejected.length}${rejected.length ? `: ${rejected.slice(0, 6).join('; ')}` : ''}` + (same ? `, тот же арт у ${same}` : ''),
      );
    }

    console.log(failures ? `\nFAIL: ${failures} проверок не пройдено` : '\nOK: все проверки иконок пройдены');
    code = failures ? 2 : 0;
  } catch (e) {
    console.error('[icons] ошибка:', e);
    code = 1;
  }
  app.exit(code);
});
