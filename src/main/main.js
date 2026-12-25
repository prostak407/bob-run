'use strict';
const { app, desktopCapturer, nativeImage, BrowserWindow, globalShortcut, ipcMain, screen, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');

const JsonStore = require('./store');
const TimerEngine = require('./timers');
const LogWatcher = require('./logwatcher');
const Scanner = require('./scanner');
const TrackerService = require('./tracker-service');
const RRIntel = require('../renderer/intel-core');

const ROOT = path.join(__dirname, '..', '..');
const DATA_DIR = path.join(ROOT, 'data');
const RENDERER_DIR = path.join(ROOT, 'src', 'renderer');
const PRELOAD_DIR = path.join(ROOT, 'src', 'preload');
const IS_DEV = process.argv.includes('--dev');

// звук таймеров в оверлее без клика пользователя
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const sleep = ms => new Promise(r => setTimeout(r, ms));

let mainWin = null;
let overlayWin = null;
let overlayReady = false;
let stores = {};
let timers = null;
let logWatcher = null;
let scanner = null;
let trackerSvc = null;
let hotkeyStatus = {};
let scanning = false;
let record = { counts: {} };
let lastLogCfg = null;
let lastTrackerCfg = null;

// Режим подсказок при наведении (OCR области у курсора).
let intelTimer = null;
let intelIntervalMs = 0;
let intelBusy = false;
let intelSeq = 0;
let intelCardOn = false;
let intelSentShown = false;
let intelCardUntil = 0;
let intelLastCursor = null;
let intelStillSince = 0;
let intelMissUntil = 0;
let intelMissCount = 0;

const SAVEABLE = ['settings', 'presets', 'collections', 'grow', 'raid', 'jail', 'inventory', 'runs', 'timers'];
const RESETTABLE = ['settings', 'presets', 'collections', 'items', 'grow', 'raid', 'heists', 'jail', 'inventory', 'lab', 'clan'];

/* ---------------------------------------------------------------- utils */

function initStores() {
  const dir = path.join(app.getPath('userData'), 'data');
  const make = (name, file = name) => new JsonStore(name, path.join(DATA_DIR, `${file}.json`), dir);
  // Справочники, которые пользователь не редактирует: обновляются вместе с приложением.
  const ref = (name, file = name) => new JsonStore(name, path.join(DATA_DIR, `${file}.json`), dir, { fresh: true });
  stores = {
    settings: make('settings'),
    presets: new JsonStore('presets', path.join(DATA_DIR, 'presets.json'), dir, { syncKey: 'timers' }),
    collections: make('collections'),
    items: ref('items'),
    grow: make('grow'),
    raid: make('raid'),
    heists: ref('heists'),
    jail: make('jail'),
    runs: make('runs'),
    inventory: make('inventory'),
    timers: make('timers'),
    lab: ref('lab'),
    clan: ref('clan'),
    locations: ref('locations'),
    tracker: make('tracker'),
  };
}

function sendAll(channel, payload) {
  for (const w of [mainWin, overlayWin]) {
    if (w && !w.isDestroyed() && !w.webContents.isDestroyed()) w.webContents.send(channel, payload);
  }
}

/* ---------------------------------------------------------------- windows */

function createMainWindow() {
  const iconFile = path.join(RENDERER_DIR, 'assets', 'icon.ico');
  mainWin = new BrowserWindow({
    width: 1220,
    height: 840,
    minWidth: 980,
    minHeight: 660,
    backgroundColor: '#0e1116',
    title: 'RobRun Companion',
    icon: fs.existsSync(iconFile) ? iconFile : undefined,
    show: false,
    webPreferences: {
      preload: path.join(PRELOAD_DIR, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  mainWin.setMenuBarVisibility(false);
  mainWin.loadFile(path.join(RENDERER_DIR, 'index.html'));
  // Ссылки на вики открываются в системном браузере, а не внутри окна приложения.
  const wc = mainWin.webContents;
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });
  wc.on('will-navigate', (e, url) => {
    if (url !== wc.getURL()) {
      e.preventDefault();
      if (/^https?:\/\//i.test(url)) shell.openExternal(url).catch(() => {});
    }
  });
  mainWin.once('ready-to-show', () => {
    mainWin.show();
    if (IS_DEV) mainWin.webContents.openDevTools({ mode: 'detach' });
  });
  mainWin.on('closed', () => {
    mainWin = null;
    app.quit();
  });
}

function createOverlayWindow() {
  const display = screen.getPrimaryDisplay();
  const { x, y, width, height } = display.bounds;
  overlayWin = new BrowserWindow({
    x,
    y,
    width,
    height,
    transparent: true,
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    focusable: false,
    show: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(PRELOAD_DIR, 'overlay-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  overlayWin.setAlwaysOnTop(true, 'screen-saver');
  overlayWin.setContentProtection(true); // чтобы рамки и карточка не попадали в захват
  overlayWin.setIgnoreMouseEvents(true, { forward: true });
  try {
    overlayWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  } catch {
    /* windows-only опция, не критично */
  }
  overlayWin.loadFile(path.join(RENDERER_DIR, 'overlay.html'));
  overlayWin.once('ready-to-show', () => {
    if (overlayWin) {
      overlayReady = true;
      overlayWin.showInactive();
      pushOverlayConfig();
      setLoot(intelConfig().hover);
    }
  });
  overlayWin.on('closed', () => {
    overlayReady = false;
    overlayWin = null;
  });
}

function pushOverlayConfig() {
  if (!overlayWin || overlayWin.isDestroyed()) return;
  const s = stores.settings.get();
  overlayWin.webContents.send('overlay:config', {
    overlay: s.overlay,
    scanner: { showPrices: !!s.scanner.showPrices, ttlSec: Number(s.scanner.ttlSec) || 12 },
    intel: {
      hover: !!(s.intel && s.intel.hover),
      hotkey: (s.hotkeys && s.hotkeys.intel) || 'Alt+V',
    },
    sound: !!s.sound,
  });
}

/* ---------------------------------------------------------------- settings */

function registerHotkeys(hotkeys) {
  globalShortcut.unregisterAll();
  hotkeyStatus = {};
  const actions = {
    scan: () => runScan(),
    overlay: () => toggleOverlayPanel(),
    clear: () => clearHighlights(),
    intel: () => toggleIntelHover(),
  };
  for (const [key, fn] of Object.entries(actions)) {
    const acc = (hotkeys || {})[key];
    if (!acc) {
      hotkeyStatus[key] = { accelerator: '', ok: false, error: 'не задано' };
      continue;
    }
    try {
      const ok = globalShortcut.register(acc, fn);
      hotkeyStatus[key] = {
        accelerator: acc,
        ok,
        error: ok ? null : 'хоткей занят другой программой или некорректен',
      };
    } catch (err) {
      hotkeyStatus[key] = { accelerator: acc, ok: false, error: String((err && err.message) || err) };
    }
  }
  sendAll('hotkeys:update', hotkeyStatus);
}

function applySettings() {
  const s = stores.settings.get();
  registerHotkeys(s.hotkeys);
  pushOverlayConfig();

  // Режим подсказок при наведении: интервальный опрос курсора/области вокруг него.
  const ic = intelConfig();
  setLoot(ic.hover);

  const cfgStr = JSON.stringify(s.logWatcher || {});
  if (cfgStr !== lastLogCfg) {
    lastLogCfg = cfgStr;
    logWatcher.start();
  }

  // Трекер статистики: перезапускаем чтение лога, если поменялись настройки (папка/файл/вкл).
  if (trackerSvc) {
    const tStr = JSON.stringify(s.tracker || {});
    if (tStr !== lastTrackerCfg) {
      lastTrackerCfg = tStr;
      trackerSvc.start(false);
    }
  }
}

/* ---------------------------------------------------------------- overlay / scan */

function toggleOverlayPanel() {
  const s = stores.settings.get();
  const next = !s.overlay.timersVisible;
  stores.settings.patch({ overlay: { timersVisible: next } });
  pushOverlayConfig();
  sendAll('settings:update', stores.settings.get());
}

function clearHighlights() {
  if (overlayWin && !overlayWin.isDestroyed()) {
    overlayWin.webContents.send('overlay:highlights', { hits: [], ttlSec: 0, clear: true });
  }
}

/* ---------------------------------------------------------------- intel (подсказки при наведении) */

function intelConfig() {
  const s = stores.settings.get();
  const i = (s && s.intel) || {};
  const n = (v, d) => {
    const x = Number(v);
    return Number.isFinite(x) ? x : d;
  };
  const clampN = (v, lo, hi, d) => Math.min(hi, Math.max(lo, n(v, d)));
  return {
    hover: !!i.hover,
    delayMs: clampN(i.delayMs, 80, 3000, 260),
    ttlSec: clampN(i.ttlSec, 0, 120, 0),
    width: clampN(i.width, 200, 1600, 620),
    height: clampN(i.height, 140, 1200, 420),
    offsetX: clampN(i.offsetX, -800, 400, -80),
    offsetY: clampN(i.offsetY, -600, 400, -60),
    intervalMs: clampN(i.intervalMs, 40, 1000, 90),
    missMs: clampN(i.missMs, 150, 5000, 700),
    maxMisses: Math.round(clampN(i.maxMisses, 1, 10, 4)),
  };
}

function intelData() {
  return {
    items: (stores.items.get() && stores.items.get().items) || [],
    locations: (stores.locations.get() && stores.locations.get().locations) || [],
    collections: stores.collections.get() || { sets: [], items: [] },
  };
}

function intelOwned() {
  const inv = stores.inventory.get() || {};
  return inv.owned || {};
}

function hideIntelCard() {
  intelCardOn = false;
  intelCardUntil = 0;
  if (intelSentShown && overlayWin && !overlayWin.isDestroyed() && !overlayWin.webContents.isDestroyed()) {
    overlayWin.webContents.send('intel:update', { card: null });
  }
  intelSentShown = false;
}

function resetIntelTracking() {
  intelSeq++;
  intelBusy = false;
  intelLastCursor = null;
  intelStillSince = 0;
  intelMissUntil = 0;
  intelMissCount = 0;
  hideIntelCard();
}

function stopIntelLoop() {
  if (intelTimer) {
    clearInterval(intelTimer);
    intelTimer = null;
  }
  intelIntervalMs = 0;
  resetIntelTracking();
}

function startIntelLoop(ms) {
  ms = Math.max(40, Math.min(1000, Number(ms) || 90));
  if (intelTimer && intelIntervalMs === ms) return;
  if (intelTimer) clearInterval(intelTimer);
  intelIntervalMs = ms;
  intelTimer = setInterval(intelTick, ms);
}

function intelTick() {
  if (!overlayReady || !overlayWin || overlayWin.isDestroyed()) return;
  const cfg = intelConfig();
  if (!cfg.hover) {
    if (intelCardOn || intelSentShown || intelLastCursor) resetIntelTracking();
    return;
  }
  const now = Date.now();
  const cur = screen.getCursorScreenPoint();
  const display = screen.getPrimaryDisplay();
  const b = display.bounds;
  const inPrimary = cur.x >= b.x && cur.x < b.x + b.width && cur.y >= b.y && cur.y < b.y + b.height;
  if (!inPrimary) {
    if (intelLastCursor || intelCardOn || intelSentShown) resetIntelTracking();
    return;
  }

  // Сдвиг курсора: прячем карточку и ждём, пока курсор остановится.
  if (!intelLastCursor || Math.abs(cur.x - intelLastCursor.x) > 4 || Math.abs(cur.y - intelLastCursor.y) > 4) {
    intelLastCursor = { x: cur.x, y: cur.y };
    intelStillSince = now;
    intelMissUntil = 0;
    intelMissCount = 0;
    intelSeq++;
    intelBusy = false;
    hideIntelCard();
    return;
  }

  if (intelCardOn) {
    if (intelCardUntil && now >= intelCardUntil) {
      hideIntelCard();
      intelMissCount++;
      intelMissUntil = intelMissCount >= cfg.maxMisses ? Infinity : now + cfg.missMs;
    }
    return;
  }
  if (intelBusy || scanning) return;
  if (now - intelStillSince < cfg.delayMs) return;
  if (now < intelMissUntil) return;

  const width = Math.min(cfg.width, b.width);
  const height = Math.min(cfg.height, b.height);
  const clip = (v, max) => Math.min(max, Math.max(0, v));
  const rx = clip(cur.x - b.x + cfg.offsetX, Math.max(0, b.width - width));
  const ry = clip(cur.y - b.y + cfg.offsetY, Math.max(0, b.height - height));
  const seq = ++intelSeq;
  intelBusy = true;

  (async () => {
    let text = '';
    try {
      const cap = await scanner.captureRegion({ x: rx, y: ry, width, height });
      const rec = await scanner.recognizeText(cap.buffer);
      text = rec.text;
    } catch {
      text = '';
    }
    if (seq !== intelSeq) return; // курсор сдвинулся / режим выключили / начался скан
    intelBusy = false;
    const s = stores.settings.get();
    if (!s.intel || !s.intel.hover) return;
    if (!overlayReady || !overlayWin || overlayWin.isDestroyed()) return;
    const cur2 = screen.getCursorScreenPoint();
    const moved = Math.abs(cur2.x - cur.x) > 4 || Math.abs(cur2.y - cur.y) > 4;
    const in2 = cur2.x >= b.x && cur2.x < b.x + b.width && cur2.y >= b.y && cur2.y < b.y + b.height;
    if (moved || !in2) return;

    let card = null;
    try {
      card = RRIntel.resolve(text, { data: intelData(), owned: intelOwned() });
    } catch {
      card = null;
    }
    if (!card) {
      intelMissCount++;
      intelMissUntil = intelMissCount >= cfg.maxMisses ? Infinity : Date.now() + cfg.missMs;
      return;
    }

    const ttlSec = cfg.ttlSec;
    intelCardOn = true;
    intelCardUntil = ttlSec > 0 ? Date.now() + ttlSec * 1000 : 0;
    intelSentShown = true;
    intelMissUntil = 0;
    overlayWin.webContents.send('intel:update', {
      card,
      x: cur2.x - b.x,
      y: cur2.y - b.y,
      ttlSec,
    });
  })().catch(() => {
    if (seq === intelSeq) intelBusy = false;
  });
}

let lootTimer = null;

function setLoot(on) {
  if (!overlayReady || !overlayWin || overlayWin.isDestroyed()) return;
  clearInterval(lootTimer);
  overlayWin.webContents.send('loot:enable', on);
  if (!on) return;
  lootTimer = setInterval(() => {
    if (!overlayWin || overlayWin.isDestroyed()) return clearInterval(lootTimer);
    const c = screen.getCursorScreenPoint();
    const b = screen.getPrimaryDisplay().bounds;
    overlayWin.webContents.send('loot:cursor', { x: c.x - b.x, y: c.y - b.y });
  }, 60);
}

async function lootInit() {
  const display = screen.getPrimaryDisplay();
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
  const source = sources.find(s => String(s.display_id) === String(display.id)) || sources[0];
  const data = intelData();
  const inSets = new Set(data.collections.items.map(i => i.catalogId || i.id));
  const read = f => require('fs').readFileSync(path.join(RENDERER_DIR, '..', '..', 'data', f));
  const templates = { list: JSON.parse(read('icon-templates.json')), bin: new Uint8Array(read('icon-templates.bin')).buffer };
  const wanted = [];
  for (const it of data.items) {
    if (inSets.has(it.id) || it.owType === 'Key') wanted.push(it.id);
  }
  const colors = {};
  const prices = {};
  for (const set of data.collections.sets) for (const i of data.collections.items) if (i.setId === set.id) colors[i.catalogId] = set.color;
  for (const it of data.items) prices[it.id] = Number(it.sell) || 0;
  return { sourceId: source.id, templates, wanted, colors, prices };
}

function toggleIntelHover() {
  const s = stores.settings.get();
  const next = !(s.intel && s.intel.hover);
  stores.settings.patch({ intel: { hover: next } });
  applySettings();
  sendAll('settings:update', stores.settings.get());
  return next;
}

async function runScan() {
  // Старое OCR-сканирование отключено: тормозило и не видело иконки.
  if (overlayReady && overlayWin && !overlayWin.isDestroyed()) return overlayWin.webContents.send('loot:rescan');
  if (scanning || !overlayWin) return;
  scanning = true;
  resetIntelTracking();
  const s = stores.settings.get();
  const wasVisible = overlayWin.isVisible();

  sendAll('scan:status', { state: 'scanning' });

  try {
    // 1) снимок экрана без нашего оверлея, чтобы он не попал в OCR
    overlayWin.hide();
    await sleep(160);
    let cap;
    try {
      cap = await scanner.capture();
    } finally {
      if (overlayWin && !overlayWin.isDestroyed()) {
        if (wasVisible) overlayWin.showInactive();
        overlayWin.setIgnoreMouseEvents(true, { forward: true });
      }
    }

    // 2) распознавание (оверлей уже на экране)
    const result = await scanner.recognizeCapture(cap);
    const minConf = Number(s.scanner.minConfidence) || 0.8;
    const hits = result.hits.filter(h => h.score >= minConf);

    if (stores.settings.get().scanner.record) {
      for (const h of hits) record.counts[h.name] = (record.counts[h.name] || 0) + 1;
      sendAll('record:update', { active: true, counts: record.counts });
    }

    const payload = { ...result, hits };
    sendAll('scan:result', payload);
    sendAll('scan:status', { state: 'done', ms: result.ms, count: hits.length });

    if (overlayWin && !overlayWin.isDestroyed()) {
      overlayWin.webContents.send('overlay:highlights', {
        hits: hits.map(h => ({ ...h, showPrice: !!s.scanner.showPrices })),
        ttlSec: Number(s.scanner.ttlSec) || 12,
      });
    }
  } catch (err) {
    const message = String((err && err.message) || err);
    sendAll('scan:status', { state: 'error', error: message });
    sendAll('scan:result', { hits: [], ms: 0, error: message, text: '' });
    if (overlayWin && !overlayWin.isDestroyed() && wasVisible && !overlayWin.isVisible()) {
      overlayWin.showInactive();
    }
  } finally {
    scanning = false;
  }
}

/** Снаряжение из каталога: оружие и экипировка — их не продают скупщику, а покупают у торговца. */
const SCANNER_GEAR_TYPES = new Set(['Armor', 'Armor plate', 'Belt', 'Backpack', 'Grenade', 'Ammunition']);

function catalogIsGear(c) {
  return !!c && (c.owGroup === 'weapons' || SCANNER_GEAR_TYPES.has(c.owType || ''));
}

/** Поля каталога, которые переносим в базу сканера (цены, ТТХ, описание, тип). */
function catalogScanExtra(c) {
  if (!c) return {};
  return {
    catalogId: c.id || '',
    category: c.category || '',
    buy: c.buy != null ? Number(c.buy) : null,
    sell: c.sell != null ? Number(c.sell) : null,
    unlock: c.unlock != null ? Number(c.unlock) : null,
    priceAvg: c.priceAvg != null ? Number(c.priceAvg) : null,
    priceMin: c.priceMin != null ? Number(c.priceMin) : null,
    priceMax: c.priceMax != null ? Number(c.priceMax) : null,
    desc: c.desc || '',
    descRu: c.descRu || '',
    weapon: c.weapon || null,
    isGear: catalogIsGear(c),
    owType: c.owType || '',
    owGroup: c.owGroup || '',
    iconOw: c.iconOw || '',
  };
}

/**
 * База для сканера: позиции коллекций (цвет и имя сета, цена коллекции) +
 * остальные предметы из каталога ROB RUN Wiki (английские названия для OCR, средняя цена скупщика).
 * Каждая запись обогащается полями каталога по catalogId: цены торговца/скупщика, открытие,
 * описание, ТТХ оружия и признак снаряжения.
 */
function buildScannerItems() {
  const cols = stores.collections.get();
  const catalog = stores.items.get().items || [];
  const catById = new Map(catalog.map(c => [c.id, c]));
  const out = [];
  const seen = new Set();

  // 1) Позиции коллекций. Один и тот же предмет (напр. «Алкоголь») встречается в нескольких сетах —
  // для сканера оставляем один вариант с самой выгодной ценой, чтобы не плодить дубли подсветки.
  const colByName = new Map();
  for (const it of cols.items || []) {
    const key = (it.name || '').trim().toLowerCase();
    if (!key) continue;
    const prev = colByName.get(key);
    if (!prev || Number(it.price) > Number(prev.price)) colByName.set(key, it);
  }
  for (const it of colByName.values()) {
    const nameEn = it.nameEn || '';
    const cat = catById.get(it.catalogId) || null;
    seen.add(it.name.trim().toLowerCase());
    out.push({
      id: it.id,
      name: it.name,
      nameEn,
      aliases: [...new Set([it.name, nameEn].filter(Boolean))],
      price: Number(it.price) || 0,
      priceSrc: 'col',
      setId: it.setId || '',
      qty: Number(it.qty) || 1,
      img: it.img || (cat && (cat.icon || cat.iconOw)) || '',
      rarity: it.rarity || '',
      colorHint: it.rarityColor || '',
      ...catalogScanExtra(cat),
    });
  }

  // 2) Остальной каталог ROB RUN Wiki — английские названия для OCR, средняя цена скупщика.
  // Каталог тоже чистим от дублей по русскому названию (оставляем первый).
  for (const c of catalog) {
    const key = (c.nameRu || '').trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({
      id: 'cat_' + c.id,
      name: c.nameRu,
      nameEn: c.nameEn,
      aliases: [...new Set([c.nameRu, c.nameEn].filter(Boolean))],
      price: Number(c.priceAvg) || 0,
      priceSrc: 'wiki',
      setId: '',
      qty: 1,
      img: c.icon || c.iconOw || '',
      rarity: c.rarity || '',
      colorHint: c.rarityColor || '',
      ...catalogScanExtra(c),
    });
  }
  return out;
}

/* ---------------------------------------------------------------- runs */

function startRun(source = 'manual') {
  const s = stores.runs.get();
  if (s.active) return s.active;
  s.active = { startedAt: Date.now(), source };
  stores.runs.replace(s);
  sendAll('runs:update', s);
  return s.active;
}

function endRun(outcome = 'unknown', source = 'manual') {
  const s = stores.runs.get();
  if (!s.active) return null;
  const endedAt = Date.now();
  const entry = {
    id: `${endedAt}-${Math.floor(Math.random() * 1e6)}`,
    startedAt: s.active.startedAt,
    endedAt,
    durationSec: Math.max(0, Math.round((endedAt - s.active.startedAt) / 1000)),
    outcome: String(outcome || 'unknown'),
    source: s.active.source || source,
  };
  s.items.unshift(entry);
  if (s.items.length > 500) s.items.length = 500;
  s.active = null;
  stores.runs.replace(s);
  sendAll('runs:update', s);
  return entry;
}

/* ---------------------------------------------------------------- log watcher */

function handleLogEvent(ev) {
  if (!ev) return;
  if (ev.type === 'timer') {
    timers.start({
      label: ev.label,
      durationSec: ev.durationSec,
      group: ev.group,
      kind: 'auto',
    });
  } else if (ev.type === 'runStart') {
    startRun('auto');
  } else if (ev.type === 'runEnd') {
    endRun(ev.outcome || 'unknown', 'auto');
  }
}

// Автотаймеры по Player.log: что использовал в игре -> какой пресет запустить.
const AUTO_TIMERS = { weed: 'grow_base', reactor: 'lab_r1', freezer: 'lab_freezer', cargo: 'cargo_bench', cargoIn: 'cargo_bench', city: 'city_clock' };

function handleGameUse(kind, ts) {
  if (!timers) return;
  if (kind === 'cityOut') return timers.list().filter(t => t.kind === 'auto:city').forEach(t => timers.stop(t.id));
  const cfg = stores.settings.get().autoTimers || {};
  if (cfg.enabled === false) return;
  const preset = (stores.presets.get().timers || []).find(p => p.id === (cfg[kind] || AUTO_TIMERS[kind]));
  if (!preset) return;
  const endsAt = ts + preset.durationSec * 1000;
  if (endsAt - Date.now() < 5000) return; // старое событие из лога: уже готово
  const tag = `auto:${preset.group}`;
  // Несколько грядок подряд (в пределах 1,5 минуты) объединяются в один таймер.
  timers.list().filter(t => t.kind === tag && Math.abs(t.endsAt - endsAt) < 90000).forEach(t => timers.stop(t.id));
  timers.start({ label: preset.label, durationSec: (endsAt - Date.now()) / 1000, group: preset.group, kind: tag });
}

/* ---------------------------------------------------------------- IPC */

function registerIpc() {
  ipcMain.handle('state:get', () => ({
    settings: stores.settings.get(),
    presets: stores.presets.get(),
    collections: stores.collections.get(),
    items: stores.items.get(),
    grow: stores.grow.get(),
    raid: stores.raid.get(),
    heists: stores.heists.get(),
    jail: stores.jail.get(),
    runs: stores.runs.get(),
    inventory: stores.inventory.get(),
    lab: stores.lab.get(),
    clan: stores.clan.get(),
    locations: stores.locations.get(),
    tracker: stores.tracker.get(),
    trackerStatus: trackerSvc ? trackerSvc.getStatus() : {},
    hotkeys: hotkeyStatus,
    record: { active: !!stores.settings.get().scanner.record, counts: record.counts },
    paths: {
      userData: app.getPath('userData'),
      dataDir: path.join(app.getPath('userData'), 'data'),
      bundledData: DATA_DIR,
    },
    version: app.getVersion(),
  }));

  ipcMain.handle('store:save', (_e, name, data) => {
    if (!SAVEABLE.includes(name)) throw new Error('Неизвестное хранилище: ' + name);
    if (data === null || typeof data !== 'object') throw new Error('Некорректные данные');
    stores[name].replace(data);
    if (name === 'settings') applySettings();
    if (name === 'presets') sendAll('presets:update', stores.presets.get());
    if (name === 'collections') sendAll('collections:update', stores.collections.get());
    return true;
  });

  ipcMain.handle('store:reset', (_e, name) => {
    if (!RESETTABLE.includes(name)) throw new Error('Нельзя сбросить: ' + name);
    const data = stores[name].reset();
    if (name === 'settings') applySettings();
    return data;
  });

  ipcMain.handle('timers:start', (_e, payload) => timers.start(payload || {}));
  ipcMain.handle('timers:stop', (_e, id) => timers.stop(id));
  ipcMain.handle('timers:restart', (_e, id) => timers.restart(id));
  ipcMain.handle('timers:add', (_e, id, sec) => timers.add(id, sec));
  ipcMain.handle('timers:clear-done', () => timers.clearDone());
  ipcMain.handle('timers:snapshot', () => timers.snapshot());

  ipcMain.handle('overlay:toggle', () => {
    toggleOverlayPanel();
    return stores.settings.get().overlay.timersVisible;
  });
  ipcMain.on('loot:save', (_e, url) => {
    require('fs').writeFileSync(path.join(app.getPath('pictures'), 'robrun-last-scan.png'), Buffer.from(url.split(',')[1], 'base64'));
  });
  ipcMain.handle('loot:init', () => lootInit());
  ipcMain.handle('loot:card', (_e, id) => {
    const data = intelData();
    const owned = intelOwned();
    const card = RRIntel.card(id, { data, owned });
    // Состав каждой коллекции и что из неё уже есть.
    if (card) card.sets = (card.inSets || []).map(set => ({
      ...set,
      items: data.collections.items.filter(i => i.setId === set.id).map(i => ({ name: i.name, catalogId: i.catalogId, qty: i.qty, have: !!(owned[i.id] || owned[i.catalogId]) })),
    }));
    if (card?.place) { // что взять с собой к этой двери (дрели, отмычки и т. п.)
      const loc = data.locations.find(l => l.slug === card.place.slug);
      card.bring = (loc?.bring || []).filter(b => b.id !== id)
        .map(b => `${b.itemRu || b.item}${b.count > 1 ? ` ×${b.count}` : ''}${b.optional ? ' (по желанию)' : ''}`);
    }
    if (card) { // картинки предметов и мест для карточки
      const byId = new Map(data.items.map(i => [i.id, i]));
      const byName = new Map(data.items.map(i => [i.nameRu, i]));
      const img = i => (i ? i.iconOw || i.icon : '');
      const pic = (key, name) => { const i = byId.get(key) || byName.get(name); return { name: name || i?.nameRu || key, img: img(i) }; };
      const place = slug => {
        const l = data.locations.find(x => x.slug === slug);
        return l && { name: l.nameRu || l.name, img: `assets/locations/${slug}.svg`, inside: (l.inside || []).map(x => x.textRu || x.text) };
      };
      card.img = img(byId.get(id));
      card.where = data.locations.filter(l => (l.loot || []).includes(id)).map(l => place(l.slug));
      for (const set of card.sets) for (const it of set.items) it.img = pic(it.catalogId, it.name).img;
      if (card.place) {
        card.at = place(card.place.slug);
        card.lootPics = (card.place.loot || []).map(l => pic(l.id, l.name));
        const loc = data.locations.find(l => l.slug === card.place.slug);
        card.bringPics = (loc?.bring || []).filter(b => b.id !== id)
          .map(b => ({ name: `${b.itemRu || b.item}${b.count > 1 ? ` ×${b.count}` : ''}${b.optional ? ' (по желанию)' : ''}`, img: img(byId.get(b.id)) }));
      }
    }
    return card;
  });
  // Alt+F: найденное сканером идёт в «Учёт (Record)» и список последнего скана.
  ipcMain.on('loot:found', (_e, ids) => {
    const byId = new Map(intelData().items.map(i => [i.id, i]));
    const hits = ids.map(id => byId.get(id)).filter(Boolean).map(i => ({ name: i.nameRu, score: 1, catalogId: i.id, img: i.iconOw || i.icon, desc: i.desc, rarity: i.rarity, color: i.rarityColor, price: i.sell, setName: intelData().collections.sets.find(s => s.id === intelData().collections.items.find(c => c.catalogId === i.id)?.setId)?.name }));
    if (stores.settings.get().scanner.record) {
      for (const h of hits) record.counts[h.name] = (record.counts[h.name] || 0) + 1;
      sendAll('record:update', { active: true, counts: record.counts });
    }
    sendAll('scan:result', { hits, ms: 0, text: '' });
    sendAll('scan:status', { state: 'done', ms: 0, count: hits.length });
  });
  ipcMain.handle('intel:state', () => {
    const c = intelConfig();
    return {
      hover: c.hover,
      hotkey: (stores.settings.get().hotkeys && stores.settings.get().hotkeys.intel) || '',
      intervalMs: c.intervalMs,
      loop: !!intelTimer,
    };
  });

  ipcMain.handle('scan:run', () => {
    runScan();
    return true;
  });
  ipcMain.handle('scan:clear', () => {
    clearHighlights();
    return true;
  });
  ipcMain.handle('record:reset', () => {
    record.counts = {};
    sendAll('record:update', { active: !!stores.settings.get().scanner.record, counts: record.counts });
    return record.counts;
  });

  ipcMain.handle('runs:start', () => startRun('manual'));
  ipcMain.handle('runs:end', (_e, outcome) => endRun(outcome || 'unknown', 'manual'));
  ipcMain.handle('runs:delete', (_e, id) => {
    const s = stores.runs.get();
    s.items = s.items.filter(r => r.id !== id);
    stores.runs.replace(s);
    sendAll('runs:update', s);
    return true;
  });
  ipcMain.handle('runs:clear', () => {
    const s = stores.runs.get();
    s.items = [];
    stores.runs.replace(s);
    sendAll('runs:update', s);
    return true;
  });

  ipcMain.handle('log:tail', () => logWatcher.tail(120));
  ipcMain.handle('log:restart', () => {
    logWatcher.start();
    return true;
  });

  ipcMain.handle('tracker:reset', () => {
    if (!trackerSvc) return false;
    trackerSvc.start(true); // забыть всё и пересчитать Player-prev.log + Player.log
    return true;
  });

  ipcMain.handle('dialog:pick', async (_e, kind) => {
    const res = await dialog.showOpenDialog(mainWin, {
      title: kind === 'dir' ? 'Выберите папку с логами игры' : 'Выберите файл лога',
      properties: kind === 'dir' ? ['openDirectory'] : ['openFile'],
      filters:
        kind === 'dir'
          ? undefined
          : [
              { name: 'Логи', extensions: ['log', 'txt'] },
              { name: 'Все файлы', extensions: ['*'] },
            ],
    });
    if (res.canceled || !res.filePaths.length) return null;
    return res.filePaths[0];
  });

  ipcMain.handle('shell:open', (_e, p) => {
    if (typeof p !== 'string' || !p) return 'bad path';
    return shell.openPath(p);
  });

  // Внешние ссылки на вики (ROB RUN Wiki / ROB RUN Вики) — только http/https в системном браузере.
  ipcMain.handle('shell:open-external', (_e, url) => {
    try {
      const u = new URL(String(url || ''));
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
      shell.openExternal(u.toString()).catch(() => {});
      return true;
    } catch {
      return false;
    }
  });

  ipcMain.handle('app:open-data-dir', () => {
    const dir = path.join(app.getPath('userData'), 'data');
    fs.mkdirSync(dir, { recursive: true });
    return shell.openPath(dir);
  });

  ipcMain.handle('file:export-json', async (_e, defaultName, data) => {
    const res = await dialog.showSaveDialog(mainWin, {
      title: 'Экспорт JSON',
      defaultPath: defaultName || 'export.json',
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (res.canceled || !res.filePath) return null;
    fs.writeFileSync(res.filePath, JSON.stringify(data, null, 2), 'utf8');
    return res.filePath;
  });

  ipcMain.handle('file:import-json', async () => {
    const res = await dialog.showOpenDialog(mainWin, {
      title: 'Импорт JSON',
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (res.canceled || !res.filePaths.length) return null;
    try {
      const text = fs.readFileSync(res.filePaths[0], 'utf8');
      return { ok: true, path: res.filePaths[0], data: JSON.parse(text) };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    }
  });
}

/* ---------------------------------------------------------------- overlay IPC */

ipcMain.on('overlay:ignore', (event, ignore) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win && win === overlayWin) win.setIgnoreMouseEvents(!!ignore, { forward: true });
});

/* ---------------------------------------------------------------- smoke test (RR_SMOKE=ms) */

function runSmokeTest() {
  const ms = Math.max(1500, Number(process.env.RR_SMOKE) || 5000);
  const hook = (label, w) => {
    if (!w) return;
    w.webContents.on('console-message', (...args) => {
      const d =
        args[1] && typeof args[1] === 'object' && 'message' in args[1]
          ? args[1]
          : { level: args[1], message: args[2], sourceId: args[4], lineNumber: args[3] };
      console.log(`[renderer:${label}] ${d.level || ''}: ${d.message} ${d.sourceId ? `(${d.sourceId}:${d.lineNumber})` : ''}`);
    });
    w.webContents.on('did-fail-load', (_e, code, desc, url) => console.log(`[fail:${label}]`, code, desc, url));
    w.webContents.on('render-process-gone', (_e, details) => console.log(`[gone:${label}]`, JSON.stringify(details)));
    w.webContents.on('preload-error', (_e, p, err) => console.log(`[preload:${label}]`, p, String(err)));
  };
  hook('main', mainWin);
  hook('overlay', overlayWin);

  setTimeout(async () => {
    try {
      // Реальный hover-режим на время smoke не нужен: он бы писал в оверлей поверх тестовых карточек.
      stopIntelLoop();
      // Для проверки рисуем карточки независимо от сохранённых настроек (в файл не пишем).
      if (!stores.settings.get().intel) stores.settings.get().intel = {};
      stores.settings.get().intel.hover = true;
      if (stores.settings.get().hotkeys && !stores.settings.get().hotkeys.intel) {
        stores.settings.get().hotkeys.intel = 'Alt+V';
      }
      pushOverlayConfig();
      // Иконки коллекций подгружаются лениво — открываем вкладку и прокручиваем к таблице.
      await mainWin.webContents.executeJavaScript(`(() => {
        document.querySelector('#nav [data-tab="collections"]').click();
        document.querySelector('#col-table')?.scrollIntoView({ block: 'start' });
      })()`);
      await sleep(1200);
      const info = await mainWin.webContents.executeJavaScript(`(() => ({
        title: document.querySelector('#page-title')?.textContent,
        cards: document.querySelectorAll('#ov-cards .stat').length,
        presets: document.querySelectorAll('#timer-presets .preset').length,
        colSets: document.querySelectorAll('#col-sets .set-card').length,
        colRows: document.querySelectorAll('#col-table tbody tr[data-item-id]').length,
        colIcons: document.querySelectorAll('#col-table tbody tr[data-item-id] img.item-ic').length,
        colIconsLoaded: Array.from(document.querySelectorAll('#col-table tbody tr[data-item-id] img.item-ic')).filter(i => i.complete && i.naturalWidth > 0).length,
        setIcons: document.querySelectorAll('#col-sets .set-ic').length,
        setIconsLoaded: Array.from(document.querySelectorAll('#col-sets .set-ic img')).filter(i => i.complete && i.naturalWidth > 0).length,
        kpis: document.querySelectorAll('#g-kpis .kpi').length,
        compareRows: document.querySelectorAll('#g-compare tbody tr').length,
        upgradeCombos: document.querySelectorAll('#g-upcompare tbody tr').length,
        upgradeChecks: document.querySelectorAll('#g-upgrades input[data-gup]').length,
        raidPlan: document.querySelectorAll('#raid-plan .plan-row').length,
        raidKpis: document.querySelectorAll('#raid-result .kpi').length,
        heistRows: document.querySelectorAll('#heist-table tbody tr[data-heist-id]').length,
        jailKpis: document.querySelectorAll('#jail-result .kpi').length,
        jailTattoos: document.querySelectorAll('#jail-tattoos tbody tr[data-tattoo-years]').length,
        jailUnlocks: document.querySelectorAll('#jail-unlocks tbody tr[data-unlock-years]').length,
        jailNext: document.querySelector('#jail-unlocks-next')?.textContent || '',
        stateTab: document.querySelector('.tab.active')?.id,
        hotkeyMini: document.querySelector('#hotkey-mini')?.innerText.replace(/\\n/g, ' | '),
      }))()`);
      console.log('[smoke:dashboard]', JSON.stringify(info));
      const locInfo = await mainWin.webContents.executeJavaScript(`(async () => {
        document.querySelector('#nav [data-tab="locations"]').click();
        const cards = document.querySelectorAll('#loc-list .loc-card').length;
        document.querySelector('#loc-list .loc-card')?.click();
        await new Promise(r => setTimeout(r, 150));
        const page = {
          open: !!document.querySelector('#loc-detail .loc-page'),
          bring: document.querySelectorAll('#loc-detail .loc-bring-row').length,
          inside: document.querySelectorAll('#loc-detail .inrow').length,
          loot: document.querySelectorAll('#loc-detail .loc-loot-row').length,
          chips: document.querySelectorAll('#loc-detail .loc-chip').length,
        };
        document.querySelector('#loc-detail [data-back]')?.click();
        await new Promise(r => setTimeout(r, 100));
        return { cards, page, backToList: !document.querySelector('#loc-browser').hidden };
      })()`);
      console.log('[smoke:locations]', JSON.stringify(locInfo));
      const catInfo = await mainWin.webContents.executeJavaScript(`(async () => {
        document.querySelector('#nav [data-tab="catalog"]').click();
        const cards = document.querySelectorAll('#cat-list .cat-card').length;
        const summary = document.querySelector('#cat-summary')?.textContent;
        const search = document.querySelector('#cat-search');
        search.value = 'AP Scalar';
        search.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise(r => setTimeout(r, 100));
        const filtered = document.querySelectorAll('#cat-list .cat-card').length;
        document.querySelector('#cat-list .cat-card')?.click();
        await new Promise(r => setTimeout(r, 150));
        const detail = {
          open: !!document.querySelector('#cat-detail .cat-page'),
          prices: document.querySelectorAll('#cat-detail .cat-kpis .kpi').length,
          weapon: document.querySelectorAll('#cat-detail .cat-page > .card .kpis .kpi').length,
          wiki: document.querySelectorAll('#cat-detail a[data-external]').length,
        };
        window.RRTabs.catalog.showItem('vip_key_6');
        await new Promise(r => setTimeout(r, 120));
        const keyIntel = document.querySelectorAll('#cat-detail .keyloc').length;
        document.querySelector('#cat-detail [data-loc-open]')?.click();
        await new Promise(r => setTimeout(r, 150));
        const jumped = document.querySelector('#tab-locations')?.classList.contains('active') && !!document.querySelector('#loc-detail .loc-page');
        search.value = '';
        search.dispatchEvent(new Event('input', { bubbles: true }));
        return { cards, summary, filtered, detail, keyIntel, jumped };
      })()`);
      console.log('[smoke:catalog]', JSON.stringify(catInfo));
      // Трекер/статистика: подсовываем синтетический снимок tracker:update и проверяем отрисовку вкладки и мини-карточку.
      const nowMs = Date.now();
      mainWin.webContents.send('tracker:update', {
        data: {
          v: 1,
          lastTs: nowMs,
          seen: nowMs,
          cur: { place: 'robbing', since: nowMs - 5 * 60000, state: 'Idle', stateSince: nowMs, inBattle: true, role: 'robber' },
          session: { start: nowMs - 20 * 60000, t: { city: 600000, base: 600000 } },
          run: { start: nowMs - 4 * 60000, end: 0, clean: 60000, hot: 180000, knocked: 0, deaths: 0, arrests: 0, result: '', wasCriminal: true },
          days: {},
          runs: [
            { start: nowMs - 3600000, end: nowMs - 3000000, clean: 300000, hot: 300000, knocked: 1, deaths: 0, arrests: 0, result: 'out', wasCriminal: true },
            { start: nowMs - 7200000, end: nowMs - 6600000, clean: 240000, hot: 360000, knocked: 0, deaths: 1, arrests: 0, result: 'died', wasCriminal: true },
          ],
        },
        status: { enabled: true, listening: true, path: 'C:\\Test\\Player.log', lines: 128, error: '', live: true, at: Date.now() },
      });
      const statsInfo = await mainWin.webContents.executeJavaScript(`(async () => {
        const wait = ms => new Promise(r => setTimeout(r, ms));
        document.querySelector('#nav [data-tab="stats"]').click();
        await wait(250);
        const stats = {
          rangeBtns: document.querySelectorAll('#statsRange button').length,
          days: document.querySelectorAll('#statsDays .dcol').length,
          arcs: document.querySelectorAll('#statsSplit svg.donut circle').length,
          legend: document.querySelectorAll('#statsSplit .slegend > div').length,
          kpis: document.querySelectorAll('#statsKey .scell').length,
          bars: document.querySelectorAll('#statsChart .rb').length,
          runs: document.querySelectorAll('#statsRuns details.runrow').length,
          nowCls: document.querySelector('#statsNow')?.className,
          nowText: document.querySelector('#statsNow')?.innerText.replace(/\\n/g, ' '),
          sessionBtn: document.querySelector('#statsSession')?.textContent,
          source: document.querySelector('#statsSource')?.innerText.slice(0, 60),
          opts: !!document.querySelector('#tab-stats #tr-dir') && !!document.querySelector('#tab-stats #stats-save-opts'),
        };
        document.querySelector('#statsRuns details.runrow summary')?.click();
        await wait(120);
        stats.runOpen = !!document.querySelector('#statsRuns details.runrow[open] .rsplit');
        stats.facts = document.querySelectorAll('#statsRuns details.runrow[open] .rfacts > span').length;
        document.querySelector('#statsRange [data-range="7"]')?.click();
        await wait(120);
        stats.rangeOn = document.querySelector('#statsRange button.on')?.dataset.range;
        stats.periodLabel = document.querySelector('#statsPeriod')?.textContent;
        document.querySelector('#statsRange [data-range="1"]')?.click();
        document.querySelector('#nav [data-tab="overview"]').click();
        await wait(200);
        const ov = document.querySelector('#ov-tracker');
        stats.overview = {
          title: ov?.querySelector('h2')?.textContent,
          total: ov?.querySelector('.ovt-total b')?.textContent,
          legs: ov?.querySelectorAll('.ovt-leg').length,
          bar: ov?.querySelectorAll('.ovt-bar i').length,
          runs: !!ov?.querySelector('.ovt-runs'),
        };
        return stats;
      })()`);
      console.log('[smoke:stats]', JSON.stringify(statsInfo));
      // Сканер: синтетический результат с обогащёнными данными каталога + Record.
      const scBase = buildScannerItems();
      const scCol = scBase.find(x => x.priceSrc === 'col' && x.catalogId && x.sell != null);
      const scGear = scBase.find(x => x.isGear && x.weapon);
      const scGoods = scBase.find(
        x => !x.isGear && x.priceSrc === 'wiki' && x.sell != null && x.catalogId && (!scGear || x.catalogId !== scGear.catalogId),
      );
      const scPicked = [scCol, scGear, scGoods].filter(Boolean);
      const scHits = scPicked.map((it, i) => ({
        ...Scanner.itemFields(it),
        setName: it.setId ? 'Тестовый сет' : '',
        color: it.colorHint || '#ff9f1c',
        score: 0.95 - i * 0.05,
        conf: 91,
        text: it.nameEn || it.name,
        nameMatched: it.nameEn || it.name,
        bbox: { x: 10, y: 10 + i * 30, w: 100, h: 20 },
      }));
      const scCounts = {};
      for (const it of scPicked) scCounts[it.name] = (scCounts[it.name] || 0) + 1;
      if (scCol) scCounts[scCol.name] = 2;
      if (scGoods) scCounts[scGoods.name] = 3;
      mainWin.webContents.send('scan:result', { hits: scHits, ms: 120, text: 'TEST SCAN TEXT', size: { width: 1920, height: 1080 } });
      mainWin.webContents.send('record:update', { active: true, counts: scCounts });
      const scannerInfo = await mainWin.webContents.executeJavaScript(`(async () => {
        const wait = ms => new Promise(r => setTimeout(r, ms));
        document.querySelector('#nav [data-tab="scanner"]').click();
        await wait(250);
        const hits = [...document.querySelectorAll('#scan-hits .hit')];
        return {
          hits: hits.length,
          chips: hits.map(h => h.querySelectorAll('.h-chip').length),
          descs: hits.map(h => (h.querySelector('.h-desc')?.textContent || '').slice(0, 40)),
          priceNotes: hits.map(h => h.querySelector('.h-price small')?.textContent || ''),
          prices: hits.map(h => h.querySelector('.h-price')?.firstChild?.textContent || ''),
          hitTexts: hits.map(h => h.querySelector('.h-chip')?.textContent || ''),
          recRows: [...document.querySelectorAll('#rec-table tbody tr')].map(tr =>
            [...tr.children].slice(1).map(td => td.innerText.trim().replace(/\\s+/g, ' ')).join(' | ')),
          recTitles: [...document.querySelectorAll('#rec-table td.num[title]')].map(td => td.title),
          recGearTags: document.querySelectorAll('#rec-table .tag.mini').length,
          recSummary: document.querySelector('#rec-summary')?.textContent || '',
          text: document.querySelector('#scan-text')?.textContent || '',
        };
      })()`);
      console.log('[smoke:scanner]', JSON.stringify({ picked: scPicked.map(x => x.id), ...scannerInfo }));
      const overlayInfo = await overlayWin.webContents.executeJavaScript(
        `(() => ({ panelHidden: document.querySelector('#panel').hidden, panelText: document.querySelector('#panel').innerText.slice(0, 80) }))()`,
      );
      console.log('[smoke:overlay]', JSON.stringify(overlayInfo));

      // Подсказки при наведении: движок -> main -> оверлей (ключ, сет, группа, скрытие).
      const intelQuery = `(() => {
        const c = document.querySelector('#intel-card');
        const imgs = c ? Array.from(c.querySelectorAll('img')) : [];
        return {
          shown: !!c && !c.hidden,
          name: c?.querySelector('.ic-name')?.textContent || '',
          sub: c?.querySelector('.ic-sec-h span')?.textContent || '',
          icon: c?.querySelector('.ic-ico img')?.naturalWidth || 0,
          kpis: c?.querySelectorAll('.ic-kpi').length || 0,
          bullets: c?.querySelectorAll('.ic-bullets li').length || 0,
          bring: c?.querySelectorAll('.ic-bring-row').length || 0,
          loot: c?.querySelectorAll('.ic-loot-row').length || 0,
          tiles: c?.querySelectorAll('.ic-tile').length || 0,
          tilesOn: c?.querySelectorAll('.ic-tile.on').length || 0,
          tilesMe: c?.querySelectorAll('.ic-tile.me').length || 0,
          kgRows: c?.querySelectorAll('.ic-kg-row').length || 0,
          empty: c?.querySelector('.ic-empty')?.textContent || '',
          imgs: imgs.length,
          imgsLoaded: imgs.filter(i => i.complete && i.naturalWidth > 0).length,
          haul: c?.querySelector('.ic-kpi .v')?.textContent || '',
          left: parseInt(c?.style.left || '-1', 10),
          top: parseInt(c?.style.top || '-1', 10),
          pill: !!document.querySelector('#intel-pill') && !document.querySelector('#intel-pill').hidden,
          pillText: (document.querySelector('#intel-pill')?.textContent || '').replace(/\\s+/g, ' ').trim(),
          toast: document.querySelector('#toast')?.hidden ? '' : document.querySelector('#toast')?.textContent || '',
        };
      })()`;

      const intelKey = RRIntel.resolve('Room Key (left hidden room, Gas Station, Downtown)', {
        data: intelData(),
        owned: intelOwned(),
      });
      overlayWin.webContents.send('intel:update', { card: intelKey, x: 520, y: 320, ttlSec: 0 });
      await sleep(500);
      const intelKeyInfo = await overlayWin.webContents.executeJavaScript(intelQuery);

      const intelSet = RRIntel.resolve('Бутылка Black Pirate', {
        data: intelData(),
        owned: { common_1_1: 1, common_1_4: 1 },
      });
      overlayWin.webContents.send('intel:update', { card: intelSet, x: 940, y: 560, ttlSec: 0 });
      await sleep(400);
      const intelSetInfo = await overlayWin.webContents.executeJavaScript(intelQuery);

      const intelGroup = RRIntel.resolve('Safe Key', { data: intelData(), owned: intelOwned() });
      overlayWin.webContents.send('intel:update', { card: intelGroup, x: 300, y: 200, ttlSec: 0 });
      await sleep(400);
      const intelGroupInfo = await overlayWin.webContents.executeJavaScript(intelQuery);

      overlayWin.webContents.send('intel:update', { card: null });
      await sleep(150);
      const intelHidden = await overlayWin.webContents.executeJavaScript(
        `(() => { const c = document.querySelector('#intel-card'); return !!c && c.hidden; })()`,
      );
      console.log(
        '[smoke:intel]',
        JSON.stringify({
          key: intelKeyInfo,
          set: intelSetInfo,
          group: intelGroupInfo,
          hiddenAfterNull: intelHidden,
          ipc: { hover: intelConfig().hover, hotkey: (stores.settings.get().hotkeys || {}).intel || '' },
        }),
      );
    } catch (e) {
      console.log('[smoke:error]', String(e));
    }
    console.log('[smoke:done]');
    app.quit();
  }, ms);
}

/* расширенный сценарий: RR_SMOKE_DEEP=1 */
function runSmokeDeep() {
  const w = mainWin.webContents;
  const ov = code => overlayWin.webContents.executeJavaScript(code);
  const exec = code => w.executeJavaScript(code);
  const wait = ms => new Promise(r => setTimeout(r, ms));
  for (const [label, win] of [
    ['main', mainWin],
    ['overlay', overlayWin],
  ]) {
    win.webContents.on('console-message', (...args) => {
      const d = args[1] && typeof args[1] === 'object' && 'message' in args[1] ? args[1] : { level: args[1], message: args[2] };
      console.log(`[renderer:${label}] ${d.level || ''}: ${d.message}`);
    });
  }
  setTimeout(async () => {
    try {
      // 1. таймер из пресета → должен появиться в окне и в оверлее
      await exec(`document.querySelector('#timer-presets .preset').click()`);
      await wait(900);
      console.log(
        '[deep:timer]',
        JSON.stringify({
          dash: await exec(`document.querySelectorAll('#timer-active .timer-item').length`),
          overlay: await ov(`document.querySelectorAll('#timer-list .timer-row').length`),
          clock: await ov(`document.querySelector('#timer-list .t-rem')?.textContent`),
          panelText: await ov(`document.querySelector('#panel').innerText.replace(/\\n/g, ' / ').slice(0, 120)`),
        }),
      );
      // +1 минута и стоп
      await exec(`document.querySelector('#timer-active [data-tact="add"]')?.click()`);
      await wait(700);
      console.log(
        '[deep:timer-add]',
        JSON.stringify({
          dashClock: await exec(`document.querySelector('#timer-active .t-clock')?.textContent`),
          overlayClock: await ov(`document.querySelector('#timer-list .t-rem')?.textContent`),
        }),
      );
      await exec(`document.querySelector('#timer-active [data-tact="stop"]')?.click()`);
      await wait(700);
      console.log(
        '[deep:timer-stopped]',
        JSON.stringify({
          dash: await exec(`document.querySelectorAll('#timer-active .timer-item').length`),
          overlayRows: await ov(`document.querySelectorAll('#timer-list .timer-row').length`),
          overlayEmpty: await ov(`!!document.querySelector('#timer-list .panel-empty')`),
        }),
      );

      // 2. забег: старт → часы тикают → финиш «выжил»
      await exec(`document.querySelector('[data-run="start"]').click()`);
      await wait(1400);
      console.log(
        '[deep:run-active]',
        JSON.stringify(
          await exec(
            `({ active: !!document.querySelector('#run-active .run-big.active'), clock: document.querySelector('#run-active [data-run-clock]')?.textContent })`,
          ),
        ),
      );
      await exec(`document.querySelector('[data-run="survived"]').click()`);
      await wait(500);
      console.log(
        '[deep:run-done]',
        JSON.stringify(
          await exec(
            `({ rows: document.querySelectorAll('#run-table tbody tr').length, stats: document.querySelector('#run-stats')?.innerText.replace(/\\n/g, ' / ') })`,
          ),
        ),
      );

      // 3. коллекции: отметить первый предмет «есть», проверить прогресс сета, вернуть
      const before = await exec(`document.querySelector('#col-sets [data-set-id="common_1"] .set-meta')?.innerText.replace(/\\n/g, ' ')`);
      await exec(`document.querySelector('#col-table tr[data-item-id="common_1_1"] input[data-item-field="owned"]').click()`);
      await wait(600);
      const after = await exec(`document.querySelector('#col-sets [data-set-id="common_1"] .set-meta')?.innerText.replace(/\\n/g, ' ')`);
      console.log('[deep:collection]', JSON.stringify({ before, after }));
      await exec(`document.querySelector('#col-table tr[data-item-id="common_1_1"] input[data-item-field="owned"]').click()`);
      await wait(400);

      // 3b. массовый ручной ввод + защита от дублей
      await exec(`document.querySelector('#nav [data-tab="collections"]').click()`);
      await wait(300);
      await exec(`document.querySelector('#col-table')?.scrollIntoView({ block: 'start' })`);
      await wait(1000);
      console.log(
        '[deep:col-icons]',
        JSON.stringify(
          await exec(`(() => {
            const imgs = Array.from(document.querySelectorAll('#col-table tbody tr[data-item-id] img.item-ic'));
            return {
              total: imgs.length,
              loaded: imgs.filter(i => i.complete && i.naturalWidth > 0).length,
              broken: imgs.filter(i => i.complete && i.naturalWidth === 0).map(i => i.getAttribute('src')),
              sample: imgs.filter(i => i.complete && i.naturalWidth > 0).slice(0, 3).map(i => i.naturalWidth + 'px ' + i.getAttribute('src').split('/').pop()),
            };
          })()`),
        ),
      );
      await exec(`(() => {
        document.querySelector('#col-bulk').click();
        document.querySelector('#col-bulk-text').value = 'Test Hat | $1,250 | Test Set\\nTest Gloves, 900, Test Set\\nDeity Statue | 4300 | Deity Set\\n# комментарий\\nTest Helm; 2000; test set';
        document.querySelector('#col-bulk-apply').click();
      })()`);
      await wait(700);
      console.log(
        '[deep:bulk]',
        JSON.stringify(
          await exec(`({ items: document.querySelectorAll('#col-table tbody tr[data-item-id]').length, sets: document.querySelectorAll('#col-sets .set-card').length, boxHidden: document.querySelector('#col-bulk-box').hidden, testSet: Array.from(document.querySelectorAll('#col-sets .set-card')).find(c => c.querySelector('[data-set-field="name"]')?.value === 'Test Set')?.innerText.replace(/\\n+/g, ' | ').slice(0, 140) })`),
        ),
      );

      // 4. вкладка настроек + проверка regex + пресеты
      await exec(`document.querySelector('#nav [data-tab="settings"]').click()`);
      await wait(500);
      console.log(
        '[deep:settings]',
        JSON.stringify(
          await exec(`(() => {
            const line = document.querySelector('#lw-test-line');
            line.value = 'harvested in 120s';
            document.querySelector('#lw-test').click();
            return {
              patterns: document.querySelectorAll('#lw-table tbody tr[data-pid]').length,
              presets: document.querySelectorAll('#presets-table tbody tr[data-prid]').length,
              res: document.querySelector('#lw-result').innerText.split('\\n').slice(0, 2).join(' || '),
              tab: document.querySelector('.tab.active')?.id,
            };
          })()`),
        ),
      );

      // 5. расчёты Grow / Рейд / Тюрьма
      console.log(
        '[deep:calc]',
        JSON.stringify(
          await exec(`(() => {
            const t = s => (document.querySelector(s)?.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 260);
            const fire = (sel, ev) => document.querySelector(sel).dispatchEvent(new Event(ev, { bubbles: true }));
            document.querySelector('#raid-building').value = 'small_house'; fire('#raid-building', 'change');
            document.querySelector('#raid-fuses').value = 4; fire('#raid-fuses', 'input');
            document.querySelector('#raid-have-2').value = 2; fire('#raid-have-2', 'input');
            document.querySelector('#jail-money').value = 17300000; fire('#jail-money', 'input');
            document.querySelector('#jail-have').value = 2; fire('#jail-have', 'input');
            document.querySelector('#jail-debt').checked = false; fire('#jail-debt', 'change');
            return {
              grow: t('#g-kpis'),
              compareFirst: t('#g-compare tbody tr'),
              growUp: t('#g-upcompare tbody tr'),
              raid: t('#raid-result'),
              raidPlan: t('#raid-plan'),
              raidTimings: t('#raid-timings'),
              jail: t('#jail-result'),
              jailNext: t('#jail-next'),
              jailTattooCur: t('#jail-tattoos tr.cur'),
              heistRows: document.querySelectorAll('#heist-table tbody tr[data-heist-id]').length,
            };
          })()`),
        ),
      );

      // 6. полный цикл сканера на реальном экране (оверлей прячется, снимок → OCR → результат)
      await exec(`document.querySelector('#btn-scan').click()`);
      let scanText = '';
      for (let i = 0; i < 60; i++) {
        await wait(500);
        scanText = await exec(`document.querySelector('#scan-status')?.textContent || ''`);
        if (/Готово|Ошибка/.test(scanText)) break;
      }
      console.log(
        '[deep:scan]',
        JSON.stringify({
          status: scanText.slice(0, 220),
          pill: await exec(`document.querySelector('#scan-pill')?.textContent`),
          hitNodes: await exec(`document.querySelectorAll('#scan-hits .hit').length`),
          overlayVisibleAfter: overlayWin ? overlayWin.isVisible() : null,
        }),
      );

      // 7. иконка предмета в подписи подсветки оверлея (локальный файл из assets)
      overlayWin.webContents.send('overlay:highlights', {
        hits: [
          {
            bbox: { x: 24, y: 24, w: 120, h: 28 },
            name: 'Вентилятор',
            img: 'assets/items/fan_3.png',
            color: '#ff9f1c',
            price: 1000,
            setName: 'Тест',
            showPrice: true,
          },
        ],
        ttlSec: 0,
      });
      await wait(700);
      console.log(
        '[deep:overlay-icon]',
        JSON.stringify(
          await ov(`(() => {
            const ic = document.querySelector('#highlights img.hl-ic');
            return {
              exists: !!ic,
              loaded: !!ic && ic.complete && ic.naturalWidth > 0,
              width: ic ? ic.naturalWidth : 0,
              label: (document.querySelector('#highlights .hl-label')?.innerText || '').replace(/\\n/g, ' | '),
            };
          })()`),
        ),
      );

      console.log('[deep:files]', fs.readdirSync(path.join(app.getPath('userData'), 'data')).join(', '));
    } catch (e) {
      console.log('[deep:error]', String(e));
    }
    app.quit();
  }, 6000);
}

/* ---------------------------------------------------------------- lifecycle */

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWin) {
      if (mainWin.isMinimized()) mainWin.restore();
      mainWin.focus();
    }
  });

  app.whenReady().then(() => {
    app.setAppUserModelId('com.overstudio.fan.robrun-companion');
    initStores();

    scanner = new Scanner({
      getItems: () => buildScannerItems(),
      getSets: () => stores.collections.get().sets || [],
      getSettings: () => stores.settings.get(),
      cacheDir: path.join(app.getPath('userData'), 'tesseract'),
      onProgress: p => sendAll('scan:progress', p),
    });

    timers = new TimerEngine({
      store: stores.timers,
      onUpdate: payload => sendAll('timers:update', payload),
      onDone: list => sendAll('timers:done', list),
    });

    logWatcher = new LogWatcher({
      getConfig: () => stores.settings.get().logWatcher,
      onEvent: handleLogEvent,
      onStatus: st => sendAll('log:status', st),
    });

    trackerSvc = new TrackerService({
      store: stores.tracker,
      getConfig: () => stores.settings.get().tracker || {},
      onUpdate: payload => sendAll('tracker:update', payload),
      onUse: handleGameUse,
    });

    registerIpc();
    createMainWindow();
    createOverlayWindow();
    applySettings();

    if (process.env.RR_SMOKE) runSmokeTest();
    if (process.env.RR_SMOKE_DEEP) runSmokeDeep();

    screen.on('display-metrics-changed', () => {
      if (overlayWin && !overlayWin.isDestroyed()) {
        const d = screen.getPrimaryDisplay();
        overlayWin.setBounds(d.bounds);
      }
    });
  });

  app.on('window-all-closed', () => {
    app.quit();
  });

  app.on('will-quit', () => {
    if (intelTimer) {
      clearInterval(intelTimer);
      intelTimer = null;
    }
    globalShortcut.unregisterAll();
    if (logWatcher) logWatcher.stop();
    if (scanner) scanner.terminate();
    if (trackerSvc) trackerSvc.shutdown();
  });
}
