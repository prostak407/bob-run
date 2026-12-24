'use strict';
/**
 * Контроллер дашборда RobRun Companion (главное окно).
 *
 * Здесь живут:
 *  - общие помощники (форматирование, экранирование, тосты, доступ к window.api);
 *  - состояние S (копия данных из main: settings, presets, grow, collections, items, runs…);
 *  - обзор, таймеры, калькулятор Grow Room, коллекции и массовый ввод, вкладка сканера/Record,
 *    ручной трекер забегов, калькуляторы рейда/тюрьмы, редакторы настроек и шаблонов лога;
 *  - делегированные обработчики событий и подписки на IPC-события главного процесса.
 * Вкладки «Статистика», «Локации», «Каталог», «Лаборатория», «Клан» вынесены в tabs/*.js
 * и подключаются через window.RRTabs; общий API для них — window.RR.
 *
 * Данные сохраняются не напрямую в файлы, а через bridge.saveStore(name, data) в main,
 * который пишет %APPDATA%\RobRun Companion\data\<name>.json.
 */

const bridge = window.api;

/* ================================================================ helpers */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const esc = s =>
  String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const num = (v, d = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
};
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const money = n => Math.round(num(n)).toLocaleString('en-US');

function clock(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(sec).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function hm(sec) {
  const s = Math.max(0, Math.round(num(sec)));
  if (s < 60) return `${s} с`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (m < 60) return `${m} мин${r ? ` ${r} с` : ''}`;
  return `${Math.floor(m / 60)} ч ${String(m % 60).padStart(2, '0')} мин`;
}

function pluralYears(n) {
  const a = Math.abs(Math.round(num(n))) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return 'лет';
  if (b === 1) return 'год';
  if (b >= 2 && b <= 4) return 'года';
  return 'лет';
}

function fmtDate(ts) {
  try {
    return new Date(ts).toLocaleString('ru-RU', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

function mergeDeep(base, patch) {
  if (!base || typeof base !== 'object' || Array.isArray(base)) return patch;
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return patch;
  const out = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k]) ? mergeDeep(base[k], v) : v;
  }
  return out;
}

function loadCalc(key) {
  try {
    return JSON.parse(localStorage.getItem('rr.calc.' + key)) || {};
  } catch {
    return {};
  }
}
function saveCalc(key, val) {
  try {
    localStorage.setItem('rr.calc.' + key, JSON.stringify(val));
  } catch {
    /* ignore */
  }
}

let toastTimer = null;
function toast(text, isErr = false) {
  const el = $('#toast');
  el.textContent = text;
  el.className = 'toast' + (isErr ? ' err' : '');
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, 3400);
}

/* ================================================================ state */

const S = {
  settings: null,
  presets: null,
  collections: null,
  items: null,
  grow: null,
  raid: null,
  heists: null,
  jail: null,
  runs: null,
  inventory: null,
  lab: null,
  clan: null,
  locations: null,
  tracker: null,
  trackerStatus: {},
  hotkeys: {},
  timers: [],
  scan: null,
  scanStatus: { state: 'idle' },
  scanProgress: null,
  record: { active: false, counts: {} },
  logStatus: {},
  paths: {},
  version: '',
  activeTab: 'overview',
  colQuery: '',
  heistCat: 'all',
  heistQuery: '',
  _timerCount: -1,
};

const GROUP_NAME = {
  grow: 'Grow-рум',
  cargo: 'Карго',
  cook: 'Готовка',
  lab: 'Лаборатория',
  city: 'Город',
  auto: 'Авто из лога',
  custom: 'Свои таймеры',
};
const gName = g => GROUP_NAME[g] || g || 'Таймеры';

const OUTCOME = {
  survived: { label: 'Выжил', cls: 'ok' },
  died: { label: 'Погиб', cls: 'danger' },
  unknown: { label: 'Не отмечено', cls: 'ghost' },
};

/** Частично обновляет настройки: deep-merge в памяти + сохранение через main (settings.json). */
async function updateSettings(patch) {
  S.settings = mergeDeep(S.settings, patch);
  await bridge.saveStore('settings', S.settings);
}

/* ================================================================ tabs api (src/renderer/tabs/*.js) */

window.RRTabs = window.RRTabs || {};

/** Иконка предмета каталога: сначала PNG с вики, затем запасная из Overwolf/коллекций. */
function itemIcon(it) {
  if (!it) return '';
  return it.iconOw || it.icon || it.img || '';
}

/** Поиск предмета каталога по любому из id (wiki-id, owId, catalogId) — для связей коллекций и локаций. */
function catalogItemById(id) {
  const list = (S.items && S.items.items) || [];
  return list.find(x => x.id === id || x.owId === id || x.catalogId === id) || null;
}

/** Картинка позиции коллекции: своя иконка, иначе — иконка связанного предмета каталога. */
function colItemImg(item) {
  if (!item) return '';
  if (item.img) return item.img;
  const cat = item.catalogId ? catalogItemById(item.catalogId) : null;
  return itemIcon(cat) || '';
}

function tabsEach(fn, ...args) {
  for (const t of Object.values(window.RRTabs || {})) {
    if (t && typeof t[fn] === 'function') {
      try {
        t[fn](...args);
      } catch (err) {
        console.error(`[tab:${fn}]`, err);
      }
    }
  }
}

window.RR = {
  bridge, S, $, $$, esc, num, clamp, money, clock, hm, fmtDate, mergeDeep, loadCalc, saveCalc, toast, updateSettings,
  switchTab, renderAll, itemIcon, catalogItemById, tabsEach,
};

/* ================================================================ init */

async function init() {
  const st = await bridge.getState();
  Object.assign(S, st);
  S.inventory = S.inventory || { owned: {} };
  S.collections = S.collections || { sets: [], items: [] };
  S.collections.sets = S.collections.sets || [];
  S.collections.items = S.collections.items || [];
  S.heists = S.heists || { targets: [], categories: [] };
  S.runs = S.runs || { active: null, items: [] };
  S.presets = S.presets || { timers: [] };
  S.lab = S.lab || {};
  S.clan = S.clan || {};
  S.locations = S.locations || { locations: [] };
  S.tracker = S.tracker || null;
  S.trackerStatus = S.trackerStatus || {};

  const snap = await bridge.timersSnapshot();
  S.timers = (snap && snap.timers) || [];

  initStaticInputs();
  bindEvents();
  tabsEach('init');
  renderAll();
}

function initStaticInputs() {
  // таймеры
  $('#opt-group').checked = !!S.settings.overlay.groupTimers;
  $('#opt-sound').checked = !!S.settings.sound;

  // сканер
  syncScannerControls();

  // grow
  initGrowInputs();

  // рейд / ограбления / тюрьма
  initRaidInputs();
  initJailInputs();

  // настройки — первичное заполнение
  syncSettingsControls();

  updateScanPill();
}

function renderAll() {
  renderHotkeys();
  renderOverviewCards();
  renderOverviewTimers();
  renderOverviewRuns();
  renderOverviewQuick();
  renderPresets();
  renderActiveTimers();
  updateGrowResults();
  renderCollections();
  renderScannerOutputs();
  renderRuns();
  updateRaidResult();
  renderHeists();
  renderJail();
  if (S.activeTab === 'settings') renderSettings();
  tabsEach('render');
}

/* ================================================================ tabs */

function switchTab(tab) {
  S.activeTab = tab;
  $$('#nav button').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  $$('.tab').forEach(sec => sec.classList.toggle('active', sec.id === 'tab-' + tab));
  const titles = {
    overview: 'Обзор',
    timers: 'Таймеры',
    grow: 'Grow Room',
    collections: 'Коллекции',
    scanner: 'Сканер',
    runs: 'Забеги',
    raid: 'Рейд и тюрьма',
    lab: 'Лаборатория',
    clan: 'Бизнесы клана',
    locations: 'Локации',
    catalog: 'Каталог предметов',
    stats: 'Статистика',
    settings: 'Настройки',
  };
  $('#page-title').textContent = titles[tab] || '';
  if (tab === 'settings') renderSettings();
  if (tab === 'scanner') renderScannerOutputs();
  if (tab === 'collections') renderCollections();
  tabsEach('onShow', tab);
}

/* ================================================================ hotkeys / settings sync */

function renderHotkeys() {
  const h = S.hotkeys || {};
  const names = { scan: 'Скан', overlay: 'Таймеры', clear: 'Сброс', intel: 'Подсказки' };
  $('#kb-scan').textContent = (h.scan && h.scan.accelerator) || 'Alt+F';
  $('#hotkey-mini').innerHTML = Object.keys(names)
    .map(k => {
      const s = h[k];
      const ok = s && s.ok;
      return `<div>${names[k]}: <kbd>${esc((s && s.accelerator) || '—')}</kbd>${
        s ? (ok ? '' : ` <span style="color:#ff9b9b">✕</span>`) : ''
      }</div>`;
    })
    .join('');
  $('#btn-overlay').textContent = `Панель таймеров: ${S.settings.overlay.timersVisible ? 'вкл' : 'выкл'}`;

  const box = $('#hk-status');
  if (box) {
    const labels = { scan: 'Сканировать', overlay: 'Показать/скрыть таймеры', clear: 'Убрать подсветку', intel: 'Подсказки при наведении' };
    box.innerHTML = Object.keys(labels)
      .map(k => {
        const s = h[k] || {};
        return `<div class="status ${s.ok ? 'ok' : 'err'}" style="margin:2px 0">${s.ok ? '✓' : '✕'} ${
          labels[k]
        }: <b>${esc(s.accelerator || '—')}</b>${s.ok ? '' : ` — ${esc(s.error || 'не зарегистрирован')}`}</div>`;
      })
      .join('');
  }
}

function syncSettingsControls() {
  const s = S.settings;
  $('#hk-scan').value = (s.hotkeys && s.hotkeys.scan) || '';
  $('#hk-overlay').value = (s.hotkeys && s.hotkeys.overlay) || '';
  $('#hk-clear').value = (s.hotkeys && s.hotkeys.clear) || '';
  $('#hk-intel').value = (s.hotkeys && s.hotkeys.intel) || '';

  $('#ov-corner').value = (s.overlay && s.overlay.corner) || 'top-right';
  $('#ov-scale').value = num(s.overlay && s.overlay.scale, 1);

  const lw = s.logWatcher || {};
  $('#lw-enabled').checked = !!lw.enabled;
  $('#lw-dir').value = lw.dir || '';
  $('#lw-file').value = lw.file || '';
}

function syncScannerControls() {
  const sc = S.settings.scanner || {};
  $('#sc-record').checked = !!sc.record;
  $('#sc-prices').checked = sc.showPrices !== false;
  $('#sc-ttl').value = num(sc.ttlSec, 12);
  $('#sc-conf').value = num(sc.minConfidence, 0.82);
  $('#sc-intel-hover').checked = !!(S.settings.intel && S.settings.intel.hover);
}

/* ================================================================ overview */

function minRemaining(timers) {
  return timers.reduce((m, t) => Math.min(m, t.remainingMs), Infinity);
}

function renderOverviewCards() {
  const timers = S.timers || [];
  const runs = (S.runs && S.runs.items) || [];
  const cols = S.collections || { sets: [], items: [] };
  const ownedMap = (S.inventory && S.inventory.owned) || {};
  const colItems = cols.items || [];
  const owned = colItems.filter(i => ownedMap[i.id]).length;
  const colSets = cols.sets || [];
  let doneSets = 0;
  for (const s of colSets) {
    const inSet = colItems.filter(i => i.setId === s.id);
    if (inSet.length && inSet.every(i => ownedMap[i.id])) doneSets++;
  }
  const surv = runs.filter(r => r.outcome === 'survived').length;
  const died = runs.filter(r => r.outcome === 'died').length;
  const pct = surv + died ? Math.round((surv / (surv + died)) * 100) + '%' : '—';

  const cards = [
    {
      label: 'Активные таймеры',
      value: timers.length,
      sub: timers.length ? 'ближайший через ' + clock(minRemaining(timers)) : 'всё готово',
      accent: true,
    },
    { label: 'Забеги', value: runs.length, sub: `выживаемость: ${pct}` },
    { label: 'Коллекция', value: `${owned}/${colItems.length}`, sub: `сетов собрано ${doneSets} из ${colSets.length}` },
    {
      label: 'Сканер',
      value: S.scan && S.scan.hits ? S.scan.hits.length : '—',
      sub: S.scan ? `последний скан: ${S.scan.hits ? S.scan.hits.length : 0} находок` : 'нажмите Alt+F в игре',
    },
  ];

  $('#ov-cards').innerHTML = cards
    .map(
      c =>
        `<div class="stat ${c.accent ? 'accent' : ''}"><span class="label">${esc(c.label)}</span><span class="value">${esc(
          c.value,
        )}</span><span class="sub">${esc(c.sub)}</span></div>`,
    )
    .join('');
}

function renderOverviewTimers() {
  const timers = S.timers || [];
  const box = $('#ov-timers');
  if (!timers.length) {
    box.innerHTML = '<div class="empty">Нет активных таймеров. Запустите из вкладки «Таймеры» или из пресетов ниже.</div>';
    return;
  }
  box.innerHTML = timers.slice(0, 5).map(timerItemHTML).join('');
}

function renderOverviewRuns() {
  const runs = (S.runs && S.runs.items) || [];
  const active = S.runs && S.runs.active;
  const surv = runs.filter(r => r.outcome === 'survived').length;
  const died = runs.filter(r => r.outcome === 'died').length;
  const total = runs.reduce((a, r) => a + num(r.durationSec), 0);
  const avg = runs.length ? total / runs.length : 0;

  $('#ov-runs').innerHTML = `
    ${
      active
        ? `<div class="run-big active"><span class="dot"></span><div><div class="r-clock" data-run-clock>${clock(
            Date.now() - active.startedAt,
          )}</div><div class="r-label">забег идёт</div></div></div>`
        : ''
    }
    <div class="kpis">
      <div class="kpi"><div class="k-label">Забегов</div><div class="k-value">${runs.length}</div></div>
      <div class="kpi good"><div class="k-label">Выжил</div><div class="k-value">${surv}</div></div>
      <div class="kpi bad"><div class="k-label">Погиб</div><div class="k-value">${died}</div></div>
      <div class="kpi"><div class="k-label">Средний забег</div><div class="k-value">${runs.length ? hm(avg) : '—'}</div></div>
    </div>`;
}

function renderOverviewQuick() {
  const presets = (S.presets && S.presets.timers) || [];
  const active = S.runs && S.runs.active;
  $('#ov-quick').innerHTML = [
    `<button class="btn primary" data-quick="scan">Сканировать <kbd>${esc(
      (S.hotkeys.scan && S.hotkeys.scan.accelerator) || 'Alt+F',
    )}</kbd></button>`,
    `<button class="btn ghost" data-quick="overlay">${
      S.settings.overlay.timersVisible ? 'Скрыть' : 'Показать'
    } панель таймеров</button>`,
    `<button class="btn ghost" data-quick="run">${active ? 'Закончить забег (выжил)' : 'Начать забег'}</button>`,
    ...presets
      .slice(0, 4)
      .map(p => `<button class="btn ghost" data-preset="${esc(p.id)}">⏱ ${esc(p.label)} · ${clock(p.durationSec * 1000)}</button>`),
  ].join('');
}

/* ================================================================ timers */

function timerItemHTML(t) {
  const total = Math.max(1, t.durationSec * 1000);
  const elapsed = Math.min(100, Math.max(0, (1 - t.remainingMs / total) * 100));
  return `<div class="timer-item ${t.done ? 'done' : ''}" data-id="${esc(t.id)}">
    <div class="t-progress" style="width:${elapsed.toFixed(1)}%"></div>
    <div class="t-ring">${t.done ? '✓' : '⏱'}</div>
    <div class="t-main">
      <div class="t-name">${esc(t.label)}</div>
      <div class="t-sub">${esc(gName(t.group))} · ${t.kind === 'auto' ? 'из лога' : 'вручную'} · всего ${clock(total)}</div>
    </div>
    <div class="t-clock">${t.done ? 'ГОТОВО' : clock(t.remainingMs)}</div>
    <div class="t-actions">
      <button class="btn ghost small" data-tact="add" title="Добавить минуту">+1м</button>
      <button class="btn ghost small" data-tact="restart" title="Перезапустить">↻</button>
      <button class="btn ghost small danger" data-tact="stop" title="Остановить">✕</button>
    </div>
  </div>`;
}

function renderActiveTimers() {
  const timers = S.timers || [];
  const box = $('#timer-active');
  box.innerHTML = timers.length
    ? timers.map(timerItemHTML).join('')
    : '<div class="empty">Пока ничего не идёт. Нажмите пресет выше или создайте свой таймер.</div>';
}

function renderPresets() {
  const list = (S.presets && S.presets.timers) || [];
  $('#timer-presets').innerHTML =
    list
      .map(
        p => `<button class="preset" data-preset="${esc(p.id)}">
          <span class="p-label">${esc(p.label)}</span>
          <span class="p-time">${clock(p.durationSec * 1000)}</span>
          <span class="p-meta">${esc(gName(p.group))}</span>
        </button>`,
      )
      .join('') || '<div class="empty">Нет пресетов</div>';
}

function startPreset(id) {
  const p = ((S.presets && S.presets.timers) || []).find(x => x.id === id);
  if (!p) return;
  bridge.timersStart({ label: p.label, durationSec: p.durationSec, group: p.group, kind: p.kind || 'manual' });
}

/* ================================================================ grow room */

/**
 * Grow Room по гайду ROB RUN Вики (rr-wiki.com/guides/plantaciya-grow-room):
 * до 6 столов по 6 кустов; стол «заряжает» куст раз в 36 с, 100 делений = 60 мин;
 * вентилятор +12%, насос +14%, УФ-лампа +24% (бонусы складываются, всего +50% → 40 мин);
 * урожай 2–4 пакета с куста; известность даёт +10/20/35/50% к цене у скупщика;
 * водохранилище рядом — 50% шанс +1–2 пакета при сборе.
 */

function growNotorietyLabel(n) {
  return `Ур. ${n.level} — ${num(n.bonusPct) > 0 ? `+${num(n.bonusPct)}%` : 'без надбавки'}`;
}

function fillGrowSelects() {
  const g = S.grow;
  const ps = $('#g-rarity');
  const ns = $('#g-notoriety');
  const fs = $('#g-freq');
  const curP = ps.value;
  const curN = ns.value;
  const curF = fs.value;
  ps.innerHTML = (g.rarities || [])
    .map(r => `<option value="${esc(r.id)}">${esc(r.name)} — $${money(r.packagePrice)}/пакет</option>`)
    .join('');
  ns.innerHTML = (g.notoriety || []).map(n => `<option value="${esc(n.level)}">${esc(growNotorietyLabel(n))}</option>`).join('');
  fs.innerHTML = (g.harvestFrequencies || [{ sec: 0, label: 'Сразу, как созреет' }])
    .map(f => `<option value="${esc(f.sec)}">${esc(f.label)}</option>`)
    .join('');
  if (curP && [...ps.options].some(o => o.value === curP)) ps.value = curP;
  if (curN && [...ns.options].some(o => o.value === curN)) ns.value = curN;
  if (curF && [...fs.options].some(o => o.value === curF)) fs.value = curF;
  renderGrowUpgradeChecks();
}

function renderGrowUpgradeChecks() {
  const g = S.grow;
  const box = $('#g-upgrades');
  const saved = new Set(($$('#g-upgrades input[data-gup]:checked') || []).map(i => i.dataset.gup));
  box.innerHTML = (g.upgrades || [])
    .map(
      u => `<label class="up-check" title="Открытие $${money(u.research)} один раз, покупка $${money(u.buy)} за стол, район ${num(u.district, 1)}">
        <input type="checkbox" data-gup="${esc(u.id)}" ${saved.has(u.id) ? 'checked' : ''} />
        <span><b>${esc(u.name)}</b> +${num(u.speedPct)}%<small>$${money(u.buy)}/стол · открытие $${money(u.research)}</small></span>
      </label>`,
    )
    .join('');
}

function initGrowInputs() {
  const g = S.grow;
  const saved = loadCalc('grow');
  const ok = saved && saved.v === 2 ? saved : {};
  fillGrowSelects();
  $('#g-tables').value = clamp(num(ok.tables, num(g.tablesMax, 6)), 1, num(g.tablesMax, 6));
  $('#g-per').value = clamp(num(ok.per, num(g.plantsPerTable, 6)), 1, num(g.plantsPerTable, 6));
  $('#g-packs').value = String(clamp(num(ok.packs, num(g.harvestAvg, 3)), 2, 4));
  $('#g-hours').value = clamp(num(ok.hours, 24), 1, 720);
  const p = $('#g-rarity');
  const n = $('#g-notoriety');
  const f = $('#g-freq');
  if (ok.rarity && [...p.options].some(o => o.value === ok.rarity)) p.value = ok.rarity;
  if (ok.notoriety && [...n.options].some(o => o.value === String(ok.notoriety))) n.value = String(ok.notoriety);
  if (ok.freq != null && [...f.options].some(o => o.value === String(ok.freq))) f.value = String(ok.freq);
  $('#g-buybush').value = ['no', 'growing', 'ripe'].includes(ok.buyBush) ? ok.buyBush : 'no';
  $('#g-reservoir').checked = !!ok.reservoir;
  $('#g-bought').checked = !!ok.bought;
  const ups = Array.isArray(ok.upgrades) ? ok.upgrades : [];
  $$('#g-upgrades input[data-gup]').forEach(i => {
    i.checked = ups.includes(i.dataset.gup);
  });
  renderGrowEditors();
}

function readGrowInputs() {
  const g = S.grow;
  const rarities = g.rarities || [];
  const tables = clamp(num($('#g-tables').value, 1), 1, num(g.tablesMax, 6));
  const per = clamp(num($('#g-per').value, 1), 1, num(g.plantsPerTable, 6));
  const packs = clamp(num($('#g-packs').value, num(g.harvestAvg, 3)), 1, 8);
  const rarity = rarities.find(r => r.id === $('#g-rarity').value) || rarities[0] || { name: '—', packagePrice: 0 };
  const notoriety = (g.notoriety || []).find(n => String(n.level) === $('#g-notoriety').value) || { level: 1, bonusPct: 0 };
  const freq = Math.max(0, num($('#g-freq').value));
  const hours = Math.max(1, num($('#g-hours').value, 24));
  const reservoir = $('#g-reservoir').checked;
  const bought = $('#g-bought').checked;
  const buyBush = $('#g-buybush').value;
  const activeUpgrades = $$('#g-upgrades input[data-gup]:checked').map(i => i.dataset.gup);
  return { tables, per, packs, rarity, notoriety, freq, hours, reservoir, bought, buyBush, activeUpgrades };
}

function saveGrowCalc() {
  const inp = readGrowInputs();
  saveCalc('grow', {
    v: 2,
    tables: inp.tables,
    per: inp.per,
    packs: inp.packs,
    rarity: inp.rarity.id || '',
    notoriety: inp.notoriety.level,
    freq: inp.freq,
    hours: inp.hours,
    reservoir: inp.reservoir,
    bought: inp.bought,
    buyBush: inp.buyBush,
    upgrades: inp.activeUpgrades,
  });
}

/**
 * Модель Grow Room по данным rr-wiki (grow.json):
 *  - цикл = базовые 60 мин / (1 + суммарный бонус скорости улучшений / 100);
 *  - интервал сбора = max(цикл, частота ручного сбора), т.к. быстрее собрать нельзя;
 *  - урожай = кусты × (пакеты с куста + бонус водохранилища 50% × среднее 1..2);
 *  - цена пакета = цена редкости × (1 + бонус известности / 100);
 *  - дальше доход в час/сутки, вложения на оборудование, окупаемость и прибыль до вайпа.
 * rarityOverride и upgradesOverride нужны для таблицы сравнения редкостей и комбинаций улучшений.
 */
function calcGrowModel(inp, rarityOverride, upgradesOverride) {
  const g = S.grow;
  const rarity = rarityOverride || inp.rarity;
  const upIds = upgradesOverride || inp.activeUpgrades;
  const ups = (g.upgrades || []).filter(u => upIds.includes(u.id));
  const speedPct = ups.reduce((a, u) => a + num(u.speedPct), 0);
  const baseCycleSec = Math.max(1, num(g.baseCycleMin, 60) * 60);
  const cycleSec = baseCycleSec / (1 + speedPct / 100);
  const intervalSec = Math.max(cycleSec, num(inp.freq, 0));
  const bushes = Math.max(0, inp.tables * inp.per);
  const reservoirChance = num(g.reservoirChance, 0.5);
  const reservoirAvg = (num(g.reservoirMin, 1) + num(g.reservoirMax, 2)) / 2;
  const extraPacks = inp.reservoir ? reservoirChance * reservoirAvg : 0;
  const packsPerBush = inp.packs + extraPacks;
  const pricePerPack = num(rarity.packagePrice) * (1 + num(inp.notoriety.bonusPct) / 100);
  const harvestRevenue = bushes * packsPerBush * pricePerPack;
  const revenuePerHour = harvestRevenue * (3600 / intervalSec);
  const revenuePerDay = revenuePerHour * 24;
  const packsPerHour = bushes * packsPerBush * (3600 / intervalSec);
  const harvests = Math.floor((inp.hours * 3600) / intervalSec);
  const revenueTotal = harvests * harvestRevenue;

  let investment = 0;
  let equipCost = 0;
  if (!inp.bought) {
    const plantation = g.plantation || {};
    const table = g.table || {};
    equipCost =
      num(plantation.research) +
      num(plantation.buy) +
      num(table.research) +
      inp.tables * num(table.buy) +
      ups.reduce((a, u) => a + num(u.research) + inp.tables * num(u.buy), 0);
    investment += equipCost;
  }
  let bushCost = 0;
  if (inp.buyBush === 'growing') bushCost = bushes * num(rarity.growingBush);
  else if (inp.buyBush === 'ripe') bushCost = bushes * num(rarity.ripeBush);
  investment += bushCost;

  const profit = revenueTotal - investment;
  const paybackHours = revenuePerHour > 0 ? investment / revenuePerHour : null;
  const paybackHarvests = harvestRevenue > 0 ? investment / harvestRevenue : null;

  return {
    tables: inp.tables,
    per: inp.per,
    bushes,
    rarity,
    ups,
    speedPct,
    cycleSec,
    intervalSec,
    packsPerBush,
    pricePerPack,
    harvestRevenue,
    revenuePerHour,
    revenuePerDay,
    packsPerHour,
    harvests,
    hours: inp.hours,
    investment,
    equipCost,
    bushCost,
    revenueTotal,
    profit,
    paybackHours,
    paybackHarvests,
  };
}

function updateGrowResults() {
  const inp = readGrowInputs();
  const c = calcGrowModel(inp);
  if ($('#g-note')) $('#g-note').textContent = S.grow.note || '';

  const freqSub = inp.freq > c.cycleSec ? `, сбор раз в ${hm(inp.freq)}` : '';
  const paybackText = c.investment <= 0 ? 'сразу' : c.paybackHours === null ? '—' : hm(c.paybackHours * 3600);
  const paybackSub = c.investment <= 0 ? 'вложений нет' : c.paybackHarvests === null ? 'нет дохода' : `${c.paybackHarvests.toFixed(1)} урожаев`;

  $('#g-kpis').innerHTML = `
    <div class="kpi ${c.profit >= 0 ? 'good' : 'bad'}"><div class="k-label">Прибыль до вайпа (${inp.hours} ч)</div><div class="k-value">$${money(c.profit)}</div><div class="k-sub">урожаев: ${c.harvests} · доход $${money(c.revenueTotal)}</div></div>
    <div class="kpi accent"><div class="k-label">Доход в час</div><div class="k-value">$${money(c.revenuePerHour)}</div><div class="k-sub">цикл ${hm(c.cycleSec)}${freqSub}</div></div>
    <div class="kpi"><div class="k-label">Доход за урожай</div><div class="k-value">$${money(c.harvestRevenue)}</div><div class="k-sub">${c.bushes} кустов × ${c.packsPerBush.toFixed(2)} пак. × $${money(c.pricePerPack)}</div></div>
    <div class="kpi"><div class="k-label">Доход в сутки</div><div class="k-value">$${money(c.revenuePerDay)}</div><div class="k-sub">${Math.round(c.packsPerHour)} пакетов/ч</div></div>
    <div class="kpi"><div class="k-label">Вложения</div><div class="k-value">$${money(c.investment)}</div><div class="k-sub">${c.equipCost ? `оборудование $${money(c.equipCost)}` : 'оборудование куплено'}${c.bushCost ? ` · кусты $${money(c.bushCost)}` : ''}</div></div>
    <div class="kpi"><div class="k-label">Окупаемость</div><div class="k-value">${paybackText}</div><div class="k-sub">${paybackSub}</div></div>`;

  $('#g-compare').innerHTML = `
    <thead><tr><th>Редкость</th><th class="num">Пакет</th><th class="num">За урожай</th><th class="num">В час</th><th class="num">Окупаемость</th><th class="num">Прибыль до вайпа</th></tr></thead>
    <tbody>${(S.grow.rarities || [])
      .map(r => {
        const m = calcGrowModel(inp, r);
        const isCur = r.id === inp.rarity.id;
        const pb = m.investment <= 0 ? 'сразу' : m.paybackHours === null ? '—' : hm(m.paybackHours * 3600);
        return `<tr class="${isCur ? 'cur' : 'dim'}">
          <td><span class="dot" style="background:${esc(r.color || '#ff9f1c')}"></span>${esc(r.name)}${isCur ? '<span class="badge-chip">сейчас</span>' : ''}</td>
          <td class="num">$${money(r.packagePrice)}</td>
          <td class="num">$${money(m.harvestRevenue)}</td>
          <td class="num"><b>$${money(m.revenuePerHour)}</b></td>
          <td class="num">${pb}</td>
          <td class="num" style="color:${m.profit >= 0 ? '#86e8a8' : '#ff9b9b'}">$${money(m.profit)}</td>
        </tr>`;
      })
      .join('')}</tbody>`;

  const ups = S.grow.upgrades || [];
  const combos = [];
  for (let mask = 0; mask < 1 << ups.length; mask++) {
    const ids = ups.filter((_, i) => mask & (1 << i)).map(u => u.id);
    combos.push(ids);
  }
  combos.sort((a, b) => {
    const sp = ids => ups.filter(u => ids.includes(u.id)).reduce((s, u) => s + num(u.speedPct), 0);
    return sp(a) - sp(b);
  });
  const activeKey = [...inp.activeUpgrades].sort().join(',');
  $('#g-upcompare').innerHTML = `
    <thead><tr><th>Набор</th><th class="num">Бонус</th><th class="num">Цикл</th><th class="num">В час</th><th class="num">Вложения</th><th class="num">Окупаемость</th></tr></thead>
    <tbody>${combos
      .map(ids => {
        const m = calcGrowModel(inp, null, ids);
        const isCur = [...ids].sort().join(',') === activeKey;
        const label = ids.length ? ups.filter(u => ids.includes(u.id)).map(u => u.name).join(' + ') : 'Без улучшений';
        const pb = m.investment <= 0 ? 'сразу' : m.paybackHours === null ? '—' : hm(m.paybackHours * 3600);
        return `<tr class="${isCur ? 'cur' : 'dim'}">
          <td>${esc(label)}${isCur ? '<span class="badge-chip">сейчас</span>' : ''}</td>
          <td class="num">+${m.speedPct}%</td>
          <td class="num">${hm(m.cycleSec)}</td>
          <td class="num"><b>$${money(m.revenuePerHour)}</b></td>
          <td class="num">$${money(m.investment)}</td>
          <td class="num">${pb}</td>
        </tr>`;
      })
      .join('')}</tbody>`;
}

function renderGrowEditors() {
  const g = S.grow;
  const pl = g.plantation || {};
  const tb = g.table || {};
  $('#g-plant-research').value = num(pl.research);
  $('#g-plant-buy').value = num(pl.buy);
  $('#g-table-research').value = num(tb.research);
  $('#g-table-buy').value = num(tb.buy);
  $('#g-base-cycle').value = num(g.baseCycleMin, 60);

  $('#g-rarity-edit').innerHTML = `<table class="tbl edit"><thead><tr><th>Редкость</th><th class="num">Пакет, $</th><th class="num">Растущий куст, $</th><th class="num">Созревший куст, $</th></tr></thead>
    <tbody>${(g.rarities || [])
      .map(
        r => `<tr data-grid="${esc(r.id)}">
          <td><span class="dot" style="background:${esc(r.color || '#ff9f1c')}"></span><input type="text" data-grf="name" value="${esc(r.name)}"></td>
          <td style="width:96px"><input type="number" data-grf="packagePrice" min="0" step="500" value="${num(r.packagePrice)}"></td>
          <td style="width:104px"><input type="number" data-grf="growingBush" min="0" step="1000" value="${num(r.growingBush)}"></td>
          <td style="width:104px"><input type="number" data-grf="ripeBush" min="0" step="1000" value="${num(r.ripeBush)}"></td>
        </tr>`,
      )
      .join('')}</tbody></table>`;

  $('#g-up-edit').innerHTML = `<table class="tbl edit"><thead><tr><th>Улучшение</th><th class="num">Скорость, %</th><th class="num">Открытие, $</th><th class="num">Покупка/стол, $</th></tr></thead>
    <tbody>${(g.upgrades || [])
      .map(
        u => `<tr data-guid="${esc(u.id)}">
          <td><input type="text" data-guf="name" value="${esc(u.name)}"></td>
          <td style="width:90px"><input type="number" data-guf="speedPct" min="0" max="200" step="1" value="${num(u.speedPct)}"></td>
          <td style="width:104px"><input type="number" data-guf="research" min="0" step="5000" value="${num(u.research)}"></td>
          <td style="width:104px"><input type="number" data-guf="buy" min="0" step="1000" value="${num(u.buy)}"></td>
        </tr>`,
      )
      .join('')}</tbody></table>`;
}

function collectGrowEditors() {
  const g = S.grow;
  g.plantation = g.plantation || {};
  g.plantation.research = Math.max(0, num($('#g-plant-research').value));
  g.plantation.buy = Math.max(0, num($('#g-plant-buy').value));
  g.table = g.table || {};
  g.table.research = Math.max(0, num($('#g-table-research').value));
  g.table.buy = Math.max(0, num($('#g-table-buy').value));
  g.baseCycleMin = Math.max(1, num($('#g-base-cycle').value, 60));

  const rarById = new Map((g.rarities || []).map(r => [r.id, r]));
  $$('#g-rarity-edit tbody tr[data-grid]').forEach(tr => {
    const r = rarById.get(tr.dataset.grid);
    if (!r) return;
    const get = f => $('[data-grf="' + f + '"]', tr);
    r.name = get('name').value.trim() || r.name;
    r.packagePrice = Math.max(0, num(get('packagePrice').value));
    r.growingBush = Math.max(0, num(get('growingBush').value));
    r.ripeBush = Math.max(0, num(get('ripeBush').value));
  });
  const upById = new Map((g.upgrades || []).map(u => [u.id, u]));
  $$('#g-up-edit tbody tr[data-guid]').forEach(tr => {
    const u = upById.get(tr.dataset.guid);
    if (!u) return;
    const get = f => $('[data-guf="' + f + '"]', tr);
    u.name = get('name').value.trim() || u.name;
    u.speedPct = Math.max(0, num(get('speedPct').value));
    u.research = Math.max(0, num(get('research').value));
    u.buy = Math.max(0, num(get('buy').value));
  });
  return g;
}

/* ================================================================ collections */

function colItemsOfSet(setId) {
  return (S.collections.items || []).filter(i => i.setId === setId);
}

function itemMatchesQuery(item, q) {
  if (!q) return true;
  const set = setOf(item.setId);
  return [item.name, item.nameEn, item.rarity, item.category, set.name, set.category]
    .filter(Boolean)
    .some(v => String(v).toLowerCase().includes(q));
}

function renderCollections() {
  const cols = S.collections;
  const owned = S.inventory.owned || {};
  const items = cols.items || [];
  const sets = cols.sets || [];
  const q = S.colQuery.trim().toLowerCase();

  // Сеты с заголовками категорий (Обычные, Дополнительные, Особые, Уникальные…)
  let setsHtml = '';
  let lastCat = null;
  for (const set of sets) {
    const cat = set.category || 'Без категории';
    if (cat !== lastCat) {
      const n = sets.filter(s => (s.category || 'Без категории') === cat).length;
      setsHtml += `<div class="set-group"><b>${esc(cat)}</b><span>${n} ${n === 1 ? 'сет' : n < 5 ? 'сета' : 'сетов'}</span></div>`;
      lastCat = cat;
    }
    setsHtml += setCardHTML(set);
  }
  $('#col-sets').innerHTML = setsHtml || '<div class="empty">Нет сетов. Нажмите «+ сет».</div>';

  const totalQty = items.reduce((a, i) => a + Math.max(1, num(i.qty, 1)), 0);
  const ownedItems = items.filter(i => owned[i.id]);
  const ownedQty = ownedItems.reduce((a, i) => a + Math.max(1, num(i.qty, 1)), 0);
  const summary = $('#col-summary');
  if (summary) {
    summary.innerHTML = `<span>Сетов: <b>${sets.length}</b></span><span>Позиций: <b>${items.length}</b></span><span>Всего предметов: <b>${money(totalQty)}</b></span><span>Отмечено «есть»: <b>${ownedItems.length}</b> поз. · <b>${money(ownedQty)}</b> шт.</span>`;
  }

  const filtered = items.filter(i => itemMatchesQuery(i, q));
  const cnt = $('#col-count');
  if (cnt) cnt.textContent = q ? `Найдено: ${filtered.length} из ${items.length}` : `Позиций: ${items.length}`;

  $('#col-table').innerHTML = `
    <thead><tr>
      <th style="width:36px" title="Есть в наличии">Есть</th>
      <th style="width:44px" title="Иконка с ROB RUN Wiki">Фото</th>
      <th style="min-width:190px">Название</th>
      <th style="min-width:150px" title="Английское название — по нему работает OCR-сканер">English (OCR)</th>
      <th class="num" style="width:68px" title="Сколько нужно для сета">Кол-во</th>
      <th class="num" style="width:98px">Цена за шт., $</th>
      <th class="num" style="width:96px">Сумма, $</th>
      <th style="min-width:150px">Сет</th>
      <th style="width:40px"></th>
    </tr></thead>
    <tbody>${
      filtered
        .map(item => {
          const isOwned = !!owned[item.id];
          const qty = Math.max(1, num(item.qty, 1));
          const imgSrc = colItemImg(item);
          const img = imgSrc
            ? `<img class="item-ic" src="${esc(imgSrc)}" alt="" loading="lazy" title="${esc(
                [item.rarity, item.category].filter(Boolean).join(' · ') || item.name,
              )}">`
            : `<span class="item-ic no-ic">${esc((item.name || '?').slice(0, 1).toUpperCase())}</span>`;
          return `<tr data-item-id="${esc(item.id)}" class="${isOwned ? '' : 'dim'}">
            <td><input type="checkbox" data-item-field="owned" ${isOwned ? 'checked' : ''}></td>
            <td class="ic-cell">${img}</td>
            <td><input type="text" data-item-field="name" value="${esc(item.name)}"></td>
            <td><input type="text" data-item-field="nameEn" value="${esc(item.nameEn || '')}" placeholder="English для OCR"></td>
            <td><input type="number" data-item-field="qty" min="1" step="1" value="${qty}"></td>
            <td><input type="number" data-item-field="price" min="0" step="50" value="${num(item.price)}"></td>
            <td class="num sum-cell">$${money(num(item.price) * qty)}</td>
            <td><select data-item-field="setId"><option value="" ${!item.setId ? 'selected' : ''}>— без сета —</option>${sets
              .map(s => `<option value="${esc(s.id)}" ${s.id === item.setId ? 'selected' : ''}>${esc(s.name)}</option>`)
              .join('')}</select></td>
            <td><button class="icon-btn" data-item-del title="Удалить предмет">✕</button></td>
          </tr>`;
        })
        .join('') || `<tr><td colspan="9" class="empty">${q ? 'Ничего не найдено по запросу.' : 'База пуста. Нажмите «+ предмет» или «Массовый ввод».'}</td></tr>`
    }</tbody>`;
}

function setOf(setId) {
  return (
    (S.collections.sets || []).find(s => s.id === setId) || {
      name: '—',
      color: '#ff9f1c',
      payout: 0,
      category: '',
    }
  );
}

function setCardHTML(set) {
  const all = colItemsOfSet(set.id);
  const ownedMap = S.inventory.owned || {};
  const owned = all.filter(i => ownedMap[i.id]);
  const missing = all.filter(i => !ownedMap[i.id]);
  const lineSum = i => num(i.price) * Math.max(1, num(i.qty, 1));
  const sumAll = all.reduce((a, i) => a + lineSum(i), 0);
  const sumOwned = owned.reduce((a, i) => a + lineSum(i), 0);
  const totalQty = all.reduce((a, i) => a + Math.max(1, num(i.qty, 1)), 0);
  const payout = num(set.payout);
  const diff = payout - sumAll;
  const complete = all.length > 0 && missing.length === 0;
  const pct = all.length ? Math.round((owned.length / all.length) * 100) : 0;

  return `<div class="set-card ${complete ? 'complete' : ''}" style="--c:${esc(set.color || '#ff9f1c')}" data-set-id="${esc(set.id)}">
    <div class="set-top">
      <input type="color" data-set-field="color" value="${esc(set.color || '#ff9f1c')}" title="Цвет подсветки">
      <input type="text" data-set-field="name" value="${esc(set.name)}" title="Название сета">
      <input type="number" class="payout" data-set-field="payout" min="0" step="1000" value="${payout}" title="Выплата за ящик, $">
      <button class="icon-btn" data-set-del title="Удалить сет">✕</button>
    </div>
    <div class="set-progress"><div style="width:${pct}%"></div></div>
    ${
      all.length
        ? `<div class="set-icons">${all
            .map(i => {
              const ic = colItemImg(i);
              const has = !!ownedMap[i.id];
              const q = Math.max(1, num(i.qty, 1));
              const tip = `${i.name}${q > 1 ? ` ×${q}` : ''} · $${money(num(i.price) * q)}${has ? ' · есть' : ' · нет'}`;
              return `<span class="set-ic${has ? '' : ' miss'}" data-col-ic="${esc(i.id)}" title="${esc(tip)}">${
                ic ? `<img src="${esc(ic)}" alt="">` : `<b>${esc((i.name || '?').slice(0, 1).toUpperCase())}</b>`
              }</span>`;
            })
            .join('')}</div>`
        : ''
    }
    <div class="set-meta"><span><span class="set-cat">${esc(set.category || 'Без категории')}</span> Собрано <b>${owned.length}</b> из <b>${all.length}</b> поз.${totalQty !== all.length ? ` · <b>${money(totalQty)}</b> шт.` : ''}</span><span>Ящик: <b>$${money(payout)}</b></span></div>
    <div class="set-meta">
      <span>Частями: <b>$${money(sumAll)}</b>${owned.length ? ` <span class="ok-text">(есть на $${money(sumOwned)})</span>` : ''}</span>
      <span class="set-verdict ${diff < 0 ? 'bad' : ''}">${
        all.length === 0 ? '' : diff >= 0 ? `Ящик выгоднее на $${money(diff)}` : `По частям выгоднее на $${money(-diff)}`
      }</span>
    </div>
    <div class="set-missing">${
      !all.length
        ? 'В сете пока нет предметов'
        : missing.length
          ? 'Не хватает: ' +
            missing
              .map(m => `<span class="tag" title="$${money(m.price)} за шт.">${esc(m.name)}${Math.max(1, num(m.qty, 1)) > 1 ? ` ×${num(m.qty, 1)}` : ''}</span>`)
              .join('')
          : 'Сет собран — можно сдавать ящик'
    }</div>
  </div>`;
}

async function saveCollections() {
  await bridge.saveStore('collections', S.collections);
}
async function saveInventory() {
  await bridge.saveStore('inventory', S.inventory);
}

const SET_COLORS = ['#ff9f1c', '#4dabf7', '#51cf66', '#f06595', '#748ffc', '#ffd43b', '#20c997', '#e599f7', '#ff6b6b'];

/**
 * Массовый ручной ввод: по строке на предмет «Название | Цена | Сет | Кол-во | English».
 * Разделитель — |, табуляция, ; или запятая. Строки с # — комментарии.
 * Кол-во и English необязательны. Несуществующие сеты создаются автоматически,
 * строки, чьё название уже есть в базе, пропускаются.
 */
function parseBulkLine(line) {
  const sepPipe = /[|\t;]/.test(line);
  const parts = (sepPipe ? line.split(/\s*[|\t;]\s*/) : line.split(/\s*,\s*/)).map(s => s.trim());
  const name = parts[0] || '';
  if (!name) return null;
  const price = num(String(parts[1] || '').replace(/[^\d]/g, ''));
  let rest = parts.slice(2);
  let qty = 1;
  let nameEn = '';
  if (sepPipe) {
    if (rest.length >= 3) {
      qty = Math.max(1, num(rest[rest.length - 2], 1));
      nameEn = rest[rest.length - 1] || '';
      rest = rest.slice(0, -2);
    } else if (rest.length === 2 && /^\d+$/.test(rest[1])) {
      qty = Math.max(1, num(rest[1], 1));
      rest = [rest[0]];
    }
  } else if (parts.length >= 5) {
    qty = Math.max(1, num(parts[3], 1));
    nameEn = parts.slice(4).join(', ');
    rest = [parts[2]];
  } else if (rest.length === 2 && /^\d+$/.test(rest[1])) {
    qty = Math.max(1, num(rest[1], 1));
    rest = [rest[0]];
  }
  const setName = rest.join(sepPipe ? ' | ' : ', ').trim();
  return { name, price, qty, nameEn, setName };
}

/**
 * Применяет массовый ввод к коллекциям: добавляет новые предметы (и при необходимости сеты)
 * в S.collections, дубликаты по RU-названию пропускает, затем сохраняет и перерисовывает
 * вкладку. Возвращает { added, newSets, skipped }, чтобы показать итог пользователю.
 */
function applyBulkCollections(text) {
  const cols = S.collections;
  cols.sets = cols.sets || [];
  cols.items = cols.items || [];
  const existingNames = new Set(cols.items.map(i => i.name.trim().toLowerCase()));
  const setByName = new Map(cols.sets.map(s => [s.name.trim().toLowerCase(), s]));
  const stamp = Date.now().toString(36);
  let added = 0;
  let newSets = 0;
  let skipped = 0;

  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const p = parseBulkLine(line);
    if (!p) continue;
    const key = p.name.toLowerCase();
    if (existingNames.has(key)) {
      skipped++;
      continue;
    }

    let setId = '';
    if (p.setName) {
      const sk = p.setName.toLowerCase();
      let set = setByName.get(sk);
      if (!set) {
        set = {
          id: `set_${stamp}_${cols.sets.length + 1}`,
          name: p.setName,
          category: 'Свои сеты',
          color: SET_COLORS[cols.sets.length % SET_COLORS.length],
          payout: 0,
        };
        cols.sets.push(set);
        setByName.set(sk, set);
        newSets++;
      }
      setId = set.id;
    }

    cols.items.push({
      id: `item_${stamp}_${cols.items.length + 1}`,
      name: p.name,
      nameEn: p.nameEn || (/[A-Za-z]/.test(p.name) ? p.name : ''),
      setId,
      qty: p.qty || 1,
      price: p.price,
      img: '',
      rarity: '',
      rarityColor: '',
    });
    existingNames.add(key);
    added++;
  }
  return { added, newSets, skipped };
}

/* ================================================================ scanner */

function updateScanPill() {
  const pill = $('#scan-pill');
  let text = 'Сканер готов';
  let cls = '';
  const st = S.scanStatus || {};
  if (st.state === 'scanning') {
    cls = 'busy';
    const p = S.scanProgress;
    text = p && p.status ? `OCR: ${p.status} ${Math.round((p.progress || 0) * 100)}%` : 'Сканирую экран…';
  } else if (st.state === 'done') {
    cls = 'ok';
    text = `Найдено: ${st.count} · ${st.ms} мс`;
  } else if (st.state === 'error') {
    cls = 'bad';
    text = 'Ошибка: ' + st.error;
  }
  pill.textContent = text;
  pill.className = 'pill ' + cls;

  const status = $('#scan-status');
  if (status) {
    if (st.state === 'scanning') {
      status.className = 'status';
      const p = S.scanProgress;
      status.textContent = p && p.status ? `Распознаю текст… (${p.status}, ${Math.round((p.progress || 0) * 100)}%)` : 'Распознаю текст…';
    } else if (st.state === 'done') {
      status.className = 'status ok';
      status.textContent = `Готово: ${st.count} совпадений за ${st.ms} мс. Подсветка в оверлее исчезнет сама или по Alt+X.`;
    } else if (st.state === 'error') {
      status.className = 'status err';
      status.textContent = 'Ошибка: ' + st.error;
    } else {
      status.className = 'status';
      status.textContent = 'Готов к сканированию. Нажмите кнопку или Alt+F, находясь в игре.';
    }
  }
}

/** Снаряжение из каталога: оружие и экипировка — их не продают скупщику, а покупают у торговца. */
const CATALOG_GEAR_TYPES = new Set(['Armor', 'Armor plate', 'Belt', 'Backpack', 'Grenade', 'Ammunition']);
const WEAPON_TYPE_RU = {
  SMG: 'Пистолет-пулемёт',
  Handgun: 'Пистолет',
  'Assault rifle': 'Автомат',
  Shotgun: 'Дробовик',
};

function catalogIsGear(c) {
  return !!c && (c.owGroup === 'weapons' || CATALOG_GEAR_TYPES.has(c.owType || ''));
}

/** Подпись под ценой предмета в Record: откуда взята цена. */
function recordPrice(it, cat) {
  if (it) return { price: num(it.price), basis: 'цена коллекции' };
  if (!cat) return { price: 0, basis: '' };
  const avg = cat.priceAvg != null ? cat.priceAvg : null;
  if (catalogIsGear(cat)) {
    if (cat.buy != null) return { price: num(cat.buy), basis: 'цена покупки у торговца' };
    if (cat.sell != null) return { price: num(cat.sell), basis: 'цена продажи скупщику' };
    return { price: num(avg), basis: avg != null ? 'средняя цена на вики' : '' };
  }
  if (cat.sell != null) return { price: num(cat.sell), basis: 'цена продажи скупщику' };
  if (cat.buy != null) return { price: num(cat.buy), basis: 'цена покупки у торговца' };
  return { price: num(avg), basis: avg != null ? 'средняя цена на вики' : '' };
}

/** Чипы с ценами, ТТХ оружия и признаком снаряжения для найденного предмета. */
function scanChips(h) {
  const out = [];
  if (h.isGear) out.push({ cls: 'gear', text: 'Снаряжение — не продавать' });
  if (h.sell != null) out.push({ cls: 'sell', text: `прод. $${money(h.sell)}` });
  if (h.buy != null) out.push({ cls: 'buy', text: `куп. $${money(h.buy)}` });
  if (h.unlock != null) out.push({ cls: 'unlock', text: `открытие $${money(h.unlock)}` });
  const w = h.weapon;
  if (w && typeof w === 'object') {
    const type = WEAPON_TYPE_RU[w.type] || w.type || '';
    if (type) out.push({ cls: 'weapon', text: type });
    if (w.dmg != null) {
      out.push({ cls: 'weapon', text: `урон ${num(w.dmg)}${w.head != null ? ` (в голову ${num(w.head)})` : ''}` });
    }
    if (w.rpm != null) out.push({ cls: 'weapon', text: `${num(w.rpm)} в/мин` });
    if (w.mag != null) out.push({ cls: 'weapon', text: `маг. ${num(w.mag)}` });
  }
  return out;
}

function renderScannerOutputs() {
  const scan = S.scan;
  const hits = (scan && scan.hits) || [];

  $('#scan-hits').innerHTML =
    hits
      .map(h => {
        const img = h.img || h.iconOw || '';
        const desc = h.descRu && /[А-Яа-яЁё]/.test(h.descRu) ? h.descRu : h.desc || '';
        const chips = scanChips(h)
          .map(c => `<span class="h-chip${c.cls ? ' ' + c.cls : ''}">${esc(c.text)}</span>`)
          .join('');
        const priceNote = h.priceSrc === 'col' ? 'цена коллекции' : h.priceSrc === 'wiki' ? 'средняя на вики' : '';
        return `<div class="hit" style="--c:${esc(h.color || '#ff9f1c')}">
          <div class="swatch"></div>
          ${img ? `<img class="hit-ic" src="${esc(img)}" alt="" loading="lazy">` : ''}
          <div class="h-body">
            <div class="h-name">${esc(h.name)}</div>
            <div class="h-meta">${esc(
              h.setName || 'каталог (вне коллекций)',
            )}${h.rarity ? ` · ${esc(h.rarity)}` : ''} · ${Math.round(h.score * 100)}%${
              h.text ? ` · «${esc(h.text)}»` : ''
            }</div>
            ${chips ? `<div class="h-chips">${chips}</div>` : ''}
            ${desc ? `<div class="h-desc">${esc(desc)}</div>` : ''}
          </div>
          <div class="h-price">${num(h.price) > 0 ? '$' + money(h.price) : '—'}${
            num(h.price) > 0 && priceNote ? `<small>${priceNote}</small>` : ''
          }</div>
        </div>`;
      })
      .join('') ||
    `<div class="empty">${
      scan && scan.error ? 'Скан не удался: ' + esc(scan.error) : scan ? 'Совпадений нет. Проверьте EN-названия предметов в базе или снизьте мин. уверенность.' : 'Здесь появятся найденные предметы.'
    }</div>`;

  $('#scan-text').textContent = (scan && scan.text) || '— пока нет данных —';

  const counts = (S.record && S.record.counts) || {};
  const entries = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  const total = entries.reduce((a, [, n]) => a + n, 0);
  const colItems = (S.collections && S.collections.items) || [];
  const catalog = (S.items && S.items.items) || [];

  const rows = entries.map(([name, n]) => {
    const it = colItems.find(i => i.name === name) || null;
    const cat = it
      ? catalog.find(c => c.id === it.catalogId) || catalog.find(c => c.nameRu === name || c.nameEn === name) || null
      : catalog.find(c => c.nameRu === name || c.nameEn === name) || null;
    const gear = !it && catalogIsGear(cat);
    const set = it ? setOf(it.setId) : { name: gear ? 'снаряжение' : 'каталог' };
    const { price, basis } = recordPrice(it, cat);
    const img = it ? it.img || '' : cat ? itemIcon(cat) : '';
    const icon = img
      ? `<img class="rec-ic" src="${esc(img)}" alt="" loading="lazy">`
      : '<span class="rec-ic no-ic"></span>';
    return {
      html: `<tr><td>${icon}</td><td>${esc(name)}${gear ? ' <span class="tag mini">снаряжение</span>' : ''}</td><td>${esc(
        set.name,
      )}</td><td class="num"${basis ? ` title="${esc(basis)}"` : ''}>$${money(price)}</td><td class="num"><b>${n}</b></td><td class="num"><b>$${money(
        price * n,
      )}</b></td></tr>`,
      sum: price * n,
    };
  });
  const totalValue = rows.reduce((a, r) => a + r.sum, 0);

  $('#rec-summary').textContent =
    `Уникальных предметов: ${entries.length} · всего насчитано: ${total} шт.` +
    (totalValue > 0 ? ` · оценка: $${money(totalValue)}` : '');

  $('#rec-table').innerHTML = rows.length
    ? `<thead><tr><th></th><th>Предмет</th><th>Сет</th><th class="num">Цена</th><th class="num">Штук</th><th class="num">Сумма</th></tr></thead><tbody>${rows
        .map(r => r.html)
        .join('')}</tbody>`
    : '<tbody><tr><td class="empty">Счётчики пусты. Включите «Режим Record» и сканируйте сундуки по очереди.</td></tr></tbody>';
}

/* ================================================================ runs */

function outcomeOf(o) {
  return OUTCOME[o] || { label: o || '—', cls: 'ghost' };
}

function renderRuns() {
  const runs = S.runs || { active: null, items: [] };
  const active = runs.active;

  $('#run-active').innerHTML = active
    ? `<div class="run-big active"><span class="dot"></span><div><div class="r-clock" data-run-clock>${clock(
        Date.now() - active.startedAt,
      )}</div><div class="r-label">Забег идёт · старт ${fmtDate(active.startedAt)}</div></div><span class="r-src">${
        active.source === 'auto' ? 'авто из лога' : 'вручную'
      }</span></div>`
    : `<div class="run-big"><span class="dot"></span><div><div class="r-clock">00:00</div><div class="r-label">Забег не запущен</div></div></div>`;

  $('#run-buttons').innerHTML = active
    ? `<button class="btn ok" data-run="survived">Выжил / вышел</button>
       <button class="btn danger" data-run="died">Погиб</button>
       <button class="btn ghost" data-run="cancel">Отменить забег</button>`
    : `<button class="btn primary" data-run="start">Начать забег</button>`;

  const items = runs.items || [];
  const surv = items.filter(r => r.outcome === 'survived').length;
  const died = items.filter(r => r.outcome === 'died').length;
  const known = surv + died;
  const totalSec = items.reduce((a, r) => a + num(r.durationSec), 0);
  const avg = items.length ? totalSec / items.length : 0;
  const best = items.reduce((m, r) => Math.max(m, num(r.durationSec)), 0);

  $('#run-stats').innerHTML = `
    <div class="kpi"><div class="k-label">Забегов</div><div class="k-value">${items.length}</div></div>
    <div class="kpi good"><div class="k-label">Выживаемость</div><div class="k-value">${known ? Math.round((surv / known) * 100) + '%' : '—'}</div><div class="k-sub">${surv} выжил · ${died} погиб</div></div>
    <div class="kpi"><div class="k-label">Время в игре</div><div class="k-value">${hm(totalSec)}</div></div>
    <div class="kpi"><div class="k-label">Средний забег</div><div class="k-value">${items.length ? hm(avg) : '—'}</div><div class="k-sub">лучший: ${items.length ? hm(best) : '—'}</div></div>`;

  $('#run-table').innerHTML = items.length
    ? `<thead><tr><th>Когда</th><th>Длительность</th><th>Итог</th><th>Источник</th><th></th></tr></thead><tbody>${items
        .map(r => {
          const o = outcomeOf(r.outcome);
          return `<tr>
            <td>${fmtDate(r.startedAt)}</td>
            <td><b>${hm(r.durationSec)}</b></td>
            <td><span class="badge-chip">${esc(o.label)}</span></td>
            <td class="muted small">${r.source === 'auto' ? 'авто из лога' : 'вручную'}</td>
            <td style="width:36px"><button class="icon-btn" data-run-del="${esc(r.id)}">✕</button></td>
          </tr>`;
        })
        .join('')}</tbody>`
    : '<tbody><tr><td class="empty">История пуста. Начните забег кнопкой выше.</td></tr></tbody>';
}

function tickRunClocks() {
  const active = S.runs && S.runs.active;
  if (!active) return;
  const text = clock(Date.now() - active.startedAt);
  $$('[data-run-clock]').forEach(el => {
    el.textContent = text;
  });
}

/* ================================================================ raid */

function currentRaidBuilding() {
  const list = S.raid.buildings || [];
  return (
    list.find(b => b.id === $('#raid-building').value) || list[0] || {
      id: '',
      name: '—',
      baseDefense: 0,
      fuseSlots: 0,
      price: 0,
      dec3Min: 0,
      dec3Max: 0,
      maxDefense: 0,
      group: '',
    }
  );
}

function initRaidInputs() {
  const r = S.raid;
  const bSel = $('#raid-building');
  const groups = [];
  for (const b of r.buildings || []) {
    const g = b.group || 'Постройки';
    let grp = groups.find(x => x.name === g);
    if (!grp) groups.push((grp = { name: g, items: [] }));
    grp.items.push(b);
  }
  bSel.innerHTML = groups
    .map(
      g =>
        `<optgroup label="${esc(g.name)}">${g.items
          .map(
            b =>
              `<option value="${esc(b.id)}">${esc(b.name)} — защита ${num(b.baseDefense)}</option>`,
          )
          .join('')}</optgroup>`,
    )
    .join('');

  const fSel = $('#raid-fuse-level');
  fSel.innerHTML = (r.fuses || [])
    .map(
      f =>
        `<option value="${num(f.level)}">Ур. ${num(f.level)} (+${num(f.power)} очк.) — $${money(f.price)}</option>`,
    )
    .join('');

  const saved = loadCalc('raid');
  const ok = saved && saved.v === 2 ? saved : {};
  const buildings = r.buildings || [];
  if (ok.building && buildings.some(b => b.id === ok.building)) bSel.value = ok.building;
  else {
    const def = buildings.find(b => b.id === 'small_house') || buildings[0];
    if (def) bSel.value = def.id;
  }
  const fuseLevel = clamp(num(ok.fuseLevel, 1), 1, 3);
  if ([...fSel.options].some(o => o.value === String(fuseLevel))) fSel.value = String(fuseLevel);
  const b = currentRaidBuilding();
  $('#raid-fuses').max = String(num(b.fuseSlots));
  $('#raid-fuses').value = clamp(num(ok.fuses, 0), 0, num(b.fuseSlots));
  $('#raid-bunker').checked = !!ok.bunker;
  const have = Array.isArray(ok.have) ? ok.have : [];
  [1, 2, 3].forEach((lvl, i) => {
    $('#raid-have-' + lvl).value = Math.max(0, num(have[i], 0));
  });
  syncRaidSlots();
}

function syncRaidSlots() {
  const b = currentRaidBuilding();
  const el = $('#raid-fuse-slots');
  if (el) el.value = `${num(b.fuseSlots)} слотов`;
  const inp = $('#raid-fuses');
  if (inp) {
    inp.max = String(num(b.fuseSlots));
    const v = clamp(num(inp.value, 0), 0, num(b.fuseSlots));
    if (String(v) !== String(inp.value)) inp.value = String(v);
  }
}

function saveRaidCalc() {
  saveCalc('raid', {
    v: 2,
    building: $('#raid-building').value,
    fuseLevel: num($('#raid-fuse-level').value, 1),
    fuses: num($('#raid-fuses').value, 0),
    bunker: $('#raid-bunker').checked,
    have: [1, 2, 3].map(lvl => Math.max(0, num($('#raid-have-' + lvl).value, 0))),
  });
}

/**
 * Набор декодеров, снимающий хотя бы need очков защиты.
 * mode = 'cost' — минимальная стоимость, 'count' — минимум декодеров (быстрее установка).
 * Возвращает { items:[{level,power,price,count}], cost, count, power, timeSec }.
 */
function bestDecoderMix(need, decoders, mode) {
  const n = Math.max(0, Math.round(need));
  const list = (decoders || []).filter(d => num(d.power) > 0);
  if (!n || !list.length) return { items: [], cost: 0, count: 0, power: 0, timeSec: 0 };
  const dp = new Array(n + 1).fill(null);
  dp[0] = { val: 0, pick: null };
  for (let s = 1; s <= n; s++) {
    let best = null;
    for (const d of list) {
      const prev = dp[Math.max(0, s - num(d.power))];
      if (!prev) continue;
      const cand = prev.val + (mode === 'count' ? 1 : num(d.price));
      if (!best || cand < best.val) best = { val: cand, pick: d };
    }
    if (best) dp[s] = best;
  }
  const counts = new Map();
  let s = n;
  let guard = 0;
  while (s > 0 && guard++ < 1000) {
    const pick = dp[s] && dp[s].pick;
    if (!pick) break;
    counts.set(pick, (counts.get(pick) || 0) + 1);
    s = Math.max(0, s - num(pick.power));
  }
  const items = [...counts.entries()].map(([d, count]) => ({
    level: num(d.level),
    power: num(d.power),
    price: num(d.price),
    count,
  }));
  const power = items.reduce((a, it) => a + it.power * it.count, 0);
  const cost = items.reduce((a, it) => a + it.price * it.count, 0);
  const count = items.reduce((a, it) => a + it.count, 0);
  return { items, cost, count, power, timeSec: count * num(S.raid.installSec, 12) };
}

function mixLabel(mix) {
  return mix.items.length
    ? mix.items.map(it => `ур. ${it.level} ×${it.count}`).join(' + ')
    : 'декомеры не нужны';
}

function updateRaidResult() {
  const r = S.raid;
  syncRaidSlots();
  const b = currentRaidBuilding();
  const decoders = r.decoders || [];
  const fuses = r.fuses || [];
  const fuse =
    fuses.find(f => num(f.level) === num($('#raid-fuse-level').value)) ||
    fuses[0] || { level: 1, power: 0, price: 0 };
  const fuseCount = clamp(num($('#raid-fuses').value, 0), 0, num(b.fuseSlots));
  const bunker = $('#raid-bunker').checked;
  const have = [1, 2, 3].map(lvl => Math.max(0, num($('#raid-have-' + lvl).value, 0)));

  const base = num(b.baseDefense);
  const fromFuses = fuseCount * num(fuse.power);
  const fromBunker = bunker ? num(r.bunkerBonus, 3) : 0;
  const defense = base + fromFuses + fromBunker;
  const fuseInvest = fuseCount * num(fuse.price);
  const installSec = num(r.installSec, 12);

  // «В лоб» одним типом декодеров — для сравнения.
  const perLevel = decoders.map(d => {
    const power = Math.max(1, num(d.power));
    const count = Math.ceil(defense / power);
    const totalPower = count * power;
    return {
      level: num(d.level),
      power,
      price: num(d.price),
      count,
      totalPower,
      cost: count * num(d.price),
      timeSec: count * installSec,
      overkill: totalPower - defense,
    };
  });

  const cheapest = bestDecoderMix(defense, decoders, 'cost');
  const fastest = bestDecoderMix(defense, decoders, 'count');

  const haveCount = have.reduce((a, n) => a + n, 0);
  const havePower = have.reduce((a, n, i) => a + n * num((decoders[i] || {}).power, i + 1), 0);
  const haveTime = haveCount * installSec;
  const enough = havePower >= defense;

  $('#raid-result').innerHTML = `
    <div class="kpi accent"><div class="k-label">Защита постройки</div><div class="k-value">${defense}</div><div class="k-sub">база ${base}${fromFuses ? ` + предохранители ${fromFuses}` : ''}${fromBunker ? ` + бункер ${fromBunker}` : ''}</div></div>
    <div class="kpi"><div class="k-label">Дешевле всего</div><div class="k-value">$${money(cheapest.cost)}</div><div class="k-sub">${esc(mixLabel(cheapest))} · ${cheapest.count} шт. · ${cheapest.timeSec} с · перебор +${cheapest.power - defense}</div></div>
    <div class="kpi"><div class="k-label">Быстрее всего</div><div class="k-value">${fastest.timeSec} с</div><div class="k-sub">${esc(mixLabel(fastest))} · $${money(fastest.cost)} · ${fastest.count} шт. · перебор +${fastest.power - defense}</div></div>
    <div class="kpi ${enough ? 'good' : 'bad'}"><div class="k-label">С вашими декодерами</div><div class="k-value">${havePower} / ${defense}</div><div class="k-sub">${
      haveCount === 0
        ? 'укажите, что взяли с собой'
        : enough
          ? `хватит: ${haveCount} шт., установка ${haveTime} с, перебор +${havePower - defense}`
          : `не хватает ${defense - havePower} очк. — ${haveCount} шт. снимут только ${havePower}`
    }</div></div>`;

  $('#raid-note').textContent = [r.note, r.decoderPriceNote].filter(Boolean).join(' ');

  $('#raid-plan').innerHTML = `
    <div class="plan-row"><span class="plan-n">1</span><div><b>${esc(b.name)}</b><div class="muted small">Цена постройки $${money(b.price)} · база ${base} · слотов под предохранители ${num(b.fuseSlots)} · максимум защиты ${num(b.maxDefense)} · только ур. 3: ${num(b.dec3Min)}–${num(b.dec3Max)} декодеров</div></div></div>
    ${perLevel
      .map(
        d =>
          `<div class="plan-row"><span class="plan-n">${d.level}</span><div><b>Только ур. ${d.level}: ${d.count} шт.</b><div class="muted small">${d.totalPower} очк. при защите ${defense} (перебор +${d.overkill}) · $${money(d.cost)} · установка ${d.timeSec} с</div></div></div>`,
      )
      .join('')}
    <div class="plan-row"><span class="plan-n">↯</span><div><b>Смешанный набор: ${esc(mixLabel(cheapest))}</b><div class="muted small">$${money(cheapest.cost)} · ${cheapest.timeSec} с · ${cheapest.power} очк. (перебор +${cheapest.power - defense})</div></div></div>
    ${
      fuseInvest
        ? `<div class="plan-row"><span class="plan-n">+</span><div><b>Предохранители: ${fuseCount} × ур. ${num(fuse.level)}</b><div class="muted small">+${fromFuses} к защите · вложения $${money(fuseInvest)}${bunker ? ` · бункер рядом +${fromBunker}` : ''}</div></div></div>`
        : ''
    }`;

  const timings = [
    ['Установка декодера', `${installSec} с`, 'каждого, по очереди'],
    ['Пролом открыт', `${num(r.breachSec, 480)} с`, '8 минут'],
    ['Ремонт панели', `${num(r.repairSec, 3)} с`, 'после снятия'],
    ['Срабатывание тревоги', `${num(r.alarmTriggerSec, 10)} с`, 'после взлома'],
    ['Сигнал тревоги', `${num(r.alarmSoundSec, 60)} с`, 'звучит'],
    ['Обыск багажника', `${num(r.trunkSec, 5)} с`, 'на машину'],
    ['Мастер-ключ', `$${money(r.masterKeyPrice)}`, 'в магазине'],
    ['Сигнализации', (r.alarmPrices || []).map(p => `$${money(p)}`).join(' / '), 'три уровня'],
  ];
  $('#raid-timings').innerHTML = timings
    .map(
      ([label, value, sub]) =>
        `<div class="kpi"><div class="k-label">${esc(label)}</div><div class="k-value sm">${esc(String(value))}</div><div class="k-sub">${esc(sub)}</div></div>`,
    )
    .join('');
}

/* ================================================================ heists */

function renderHeists() {
  const h = S.heists || { categories: [], targets: [] };
  const targets = h.targets || [];
  const catSel = $('#heist-cat');
  const cats = h.categories || [];
  if (catSel && !catSel.options.length) {
    catSel.innerHTML =
      `<option value="all">Все категории (${targets.length})</option>` +
      cats
        .map(
          c =>
            `<option value="${esc(c)}">${esc(c)} (${targets.filter(t => t.category === c).length})</option>`,
        )
        .join('');
  }
  if (catSel && [...catSel.options].some(o => o.value === S.heistCat)) catSel.value = S.heistCat;
  const search = $('#heist-search');
  if (search && search.value !== S.heistQuery) search.value = S.heistQuery;

  const q = S.heistQuery.trim().toLowerCase();
  const filtered = targets.filter(t => {
    if (S.heistCat !== 'all' && t.category !== S.heistCat) return false;
    if (!q) return true;
    return [t.name, t.type, t.category, t.needsText]
      .filter(Boolean)
      .some(v => String(v).toLowerCase().includes(q));
  });

  $('#heist-note').textContent = h.note || '';
  $('#heist-table').innerHTML = `
    <thead><tr><th>Цель</th><th>Тип</th><th class="num">Макс. добыча</th><th class="num">Фиксированная добыча</th><th class="num">Вскрытие</th><th class="num">Снаряжение</th><th>Что нужно</th></tr></thead>
    <tbody>${
      filtered.length
        ? filtered
            .map(
              t => `<tr data-heist-id="${esc(t.id)}">
          <td><a href="${esc(t.url)}" data-external title="Открыть планировщик на ROB RUN Вики">${esc(t.name)}</a><div class="muted small">${esc(t.category)}</div></td>
          <td>${esc(t.type || '')}</td>
          <td class="num"><b>$${money(t.maxLoot)}</b></td>
          <td class="num">${t.fixedMin != null ? `$${money(t.fixedMin)}–$${money(t.fixedMax)}` : '—'}</td>
          <td class="num">${esc(t.openText || '—')}</td>
          <td class="num">${
            t.gearCount
              ? `${num(t.gearCount)} предм.<br><span class="muted small">$${money(t.gearCost || 0)}</span>`
              : t.gearCount === 0
                ? '<span class="muted">без снаряжения</span>'
                : '—'
          }</td>
          <td>${esc(t.needsText || '—')}</td>
        </tr>`,
            )
            .join('')
        : `<tr><td colspan="7" class="empty">${
            targets.length ? 'Ничего не найдено по фильтру.' : 'Нет данных — запустите scripts/update-wiki-data.js'
          }</td></tr>`
    }</tbody>`;
}

/* ================================================================ jail */

function initJailInputs() {
  const saved = loadCalc('jail');
  const ok = saved && saved.v === 2 ? saved : {};
  $('#jail-money').value = Math.max(0, num(ok.money, 1000000));
  $('#jail-have').value = Math.max(0, num(ok.have, 0));
  $('#jail-debt').checked = !!ok.debt;
}

function saveJailCalc() {
  saveCalc('jail', {
    v: 2,
    money: Math.max(0, num($('#jail-money').value)),
    have: Math.max(0, num($('#jail-have').value)),
    debt: $('#jail-debt').checked,
  });
}

/**
 * Расчёт тюремного срока по правилам rr-wiki (jail.json):
 *  - 1 год = $500 000 конфискованного имущества, но не больше потолка штата (40 лет);
 *  - к сроку добавляются накопленные годы (за прошлые сроки) и +10 лет за долг Ленни;
 *  - общий срок ограничен 1 200 годами; отдельно считаем, сколько денег осталось до
 *    следующего года, до потолка штата и до общего потолка (для таблицы «что открывается»).
 */
function calcJail() {
  const j = S.jail || {};
  const perYear = Math.max(1, num(j.perYear, 500000));
  const stateMax = Math.max(1, num(j.stateMaxYears, 40));
  const totalMax = Math.max(1, num(j.totalMaxYears, 1200));
  const debtBonus = Math.max(0, num(j.debtBonusYears, 10));
  const money = Math.max(0, num($('#jail-money').value));
  const acc = Math.max(0, Math.floor(num($('#jail-have').value)));
  const debt = $('#jail-debt').checked;

  const rawYears = Math.floor(money / perYear);
  const yearsFromMoney = Math.min(stateMax, rawYears);
  const rawTotal = acc + yearsFromMoney + (debt ? debtBonus : 0);
  const total = Math.min(totalMax, rawTotal);
  const stateCapCost = stateMax * perYear;
  const toStateCap = Math.max(0, stateCapCost - money);
  const nextYearCost = rawYears < stateMax ? (rawYears + 1) * perYear - money : null;
  return {
    perYear,
    stateMax,
    totalMax,
    debtBonus,
    money,
    acc,
    debt,
    rawYears,
    yearsFromMoney,
    rawTotal,
    total,
    capped: rawTotal > totalMax,
    stateCapCost,
    toStateCap,
    nextYearCost,
  };
}

function renderJail() {
  const j = S.jail || {};
  const c = calcJail();
  const tattoos = [...(j.tattoos || [])].sort((a, b) => num(a.years) - num(b.years));
  const unlocked = tattoos.filter(t => num(t.years) <= c.total);
  const next = tattoos.find(t => num(t.years) > c.total) || null;

  $('#jail-result').innerHTML = `
    <div class="kpi accent"><div class="k-label">Лет за это имущество</div><div class="k-value">${c.yearsFromMoney} ${pluralYears(c.yearsFromMoney)}</div><div class="k-sub">$${money(c.money)} ÷ $${money(c.perYear)} = ${c.rawYears}${c.rawYears > c.stateMax ? ` → потолок штата ${c.stateMax}` : ''}</div></div>
    <div class="kpi"><div class="k-label">Всего лет</div><div class="k-value">${c.total}</div><div class="k-sub">${c.acc} накоплено + ${c.yearsFromMoney} за имущество${c.debt ? ` + ${c.debtBonus} за долг Ленни` : ''}${c.capped ? ` · обрезано потолком ${c.totalMax}` : ''}</div></div>
    <div class="kpi"><div class="k-label">До следующего года</div><div class="k-value">${c.nextYearCost === null ? '—' : '$' + money(c.nextYearCost)}</div><div class="k-sub">${c.nextYearCost === null ? `потолок штата ${c.stateMax} лет достигнут` : `ещё столько конфисковать до ${c.rawYears + 1}-го года`}</div></div>
    <div class="kpi"><div class="k-label">До потолка штата (${c.stateMax} лет)</div><div class="k-value">${c.toStateCap > 0 ? '$' + money(c.toStateCap) : 'достигнут'}</div><div class="k-sub">${c.stateMax} лет = $${money(c.stateCapCost)}${c.toStateCap > 0 ? ` · уже $${money(c.money)}` : ''}</div></div>`;

  $('#jail-note').textContent =
    (j.note || '') +
    ` Потолок за последние 24 часа — ${num(j.dailyMaxYears, 40)} лет, общий потолок — ${money(c.totalMax)} лет.`;

  const nextEl = $('#jail-next');
  if (nextEl) {
    nextEl.textContent = next
      ? `Открыто ${unlocked.length} из ${tattoos.length} · следующая «${next.name}» на ${num(next.years)} г. — через ${num(next.years) - c.total} ${pluralYears(num(next.years) - c.total)}`
      : tattoos.length
        ? `Все наколки открыты (${tattoos.length})`
        : '';
  }

  $('#jail-tattoos').innerHTML = `
    <thead><tr><th class="num" style="width:90px">Порог, лет</th><th>Наколка</th><th style="width:130px">Статус</th></tr></thead>
    <tbody>${
      tattoos.length
        ? tattoos
            .map(t => {
              const y = num(t.years);
              const done = c.total >= y;
              const isNext = next && t === next;
              const left = y - c.total;
              return `<tr class="${isNext ? 'cur' : done ? '' : 'dim'}" data-tattoo-years="${y}">
                <td class="num"><b>${y}</b></td>
                <td>${esc(t.name)}${isNext ? '<span class="badge-chip">следующая</span>' : ''}</td>
                <td>${done ? '<span class="ok-text">✓ есть</span>' : `<span class="muted">ещё ${left} ${pluralYears(left)}</span>`}</td>
              </tr>`;
            })
            .join('')
        : '<tr><td colspan="3" class="empty">Нет данных о наколках — запустите scripts/update-wiki-data.js</td></tr>'
    }</tbody>`;

  // Что открывается за накопленные годы (список из RobRun Companion, Overwolf).
  const unlocks = [...(j.unlocks || [])].sort((a, b) => num(a.years) - num(b.years));
  const uDone = unlocks.filter(u => num(u.years) <= c.total);
  const uNext = unlocks.find(u => num(u.years) > c.total) || null;
  const uNoteEl = $('#jail-unlocks-note');
  if (uNoteEl) uNoteEl.textContent = j.unlocksNote || '';
  const uNextEl = $('#jail-unlocks-next');
  if (uNextEl) {
    const uName = uNext ? uNext.nameRu || uNext.name : '';
    const uLeft = uNext ? num(uNext.years) - c.total : 0;
    uNextEl.textContent = unlocks.length
      ? uNext
        ? `Открыто ${uDone.length} из ${unlocks.length} · следующее «${uName}» на ${num(uNext.years)} г. — через ${uLeft} ${pluralYears(uLeft)}`
        : `Всё открыто (${unlocks.length})`
      : '';
  }
  const uTable = $('#jail-unlocks');
  if (uTable) {
    uTable.innerHTML = `
      <thead><tr><th class="num" style="width:90px">Порог, лет</th><th>Предмет</th><th style="width:190px">Статус</th></tr></thead>
      <tbody>${
        unlocks.length
          ? unlocks
              .map(u => {
                const y = num(u.years);
                const done = c.total >= y;
                const isNext = uNext && u === uNext;
                const item = catalogItemById(u.itemId);
                const icon = item ? itemIcon(item) : '';
                const title = u.nameRu || u.name;
                const en = u.name && u.name !== title ? `<small class="muted">${esc(u.name)}</small>` : '';
                return `<tr class="${isNext ? 'cur' : done ? '' : 'dim'}" data-unlock-years="${y}">
                  <td class="num"><b>${y}</b></td>
                  <td><span class="jail-unlock">${
                    icon ? `<img src="${esc(icon)}" alt="" loading="lazy">` : ''
                  }<span><b>${esc(title)}</b>${en}${
                    u.rarity ? ` <span class="tag mini">${esc(u.rarity)}</span>` : ''
                  }</span></span></td>
                  <td>${
                    done
                      ? '<span class="ok-text">✓ открыто</span>'
                      : `<span class="muted">ещё ${y - c.total} ${pluralYears(y - c.total)}</span>`
                  }${isNext ? ' <span class="badge-chip">следующее</span>' : ''}</td>
                </tr>`;
              })
              .join('')
          : '<tr><td colspan="3" class="empty">Нет данных — запустите npm run import:overwolf</td></tr>'
      }</tbody>`;
  }
}

/* ================================================================ settings */


function renderSettings() {
  syncSettingsControls();

  const lw = S.settings.logWatcher || {};
  const patterns = lw.patterns || [];
  const types = [
    ['timer', 'Таймер'],
    ['runStart', 'Старт забега'],
    ['runEnd', 'Конец забега'],
  ];
  $('#lw-table').innerHTML = `
    <thead><tr><th style="width:28px" title="Вкл">Вкл</th><th style="width:150px">Название</th><th style="width:120px">Тип</th><th>Регулярное выражение</th><th style="width:74px">Сек</th><th style="width:130px">Подпись таймера</th><th style="width:34px"></th></tr></thead>
    <tbody>${
      patterns
        .map(
          p => `<tr data-pid="${esc(p.id)}" data-group="${esc(p.group || 'auto')}" data-outcome="${esc(p.outcome || '')}">
            <td><input type="checkbox" data-pf="enabled" ${p.enabled ? 'checked' : ''}></td>
            <td><input type="text" data-pf="name" value="${esc(p.name || '')}"></td>
            <td><select data-pf="type">${types
              .map(([v, l]) => `<option value="${v}" ${p.type === v ? 'selected' : ''}>${l}</option>`)
              .join('')}</select></td>
            <td><input type="text" class="rgx" data-pf="regex" value="${esc(p.regex || '')}"></td>
            <td><input type="number" data-pf="durationSec" min="1" value="${num(p.durationSec, 60)}"></td>
            <td><input type="text" data-pf="label" value="${esc(p.label || '')}"></td>
            <td><button class="icon-btn" data-p-del>✕</button></td>
          </tr>`,
        )
        .join('') || '<tr><td colspan="7" class="empty">Шаблонов нет — добавьте первый.</td></tr>'
    }</tbody>`;

  renderLogStatus();
  renderPresetsEditor();

  const p = S.paths || {};
  $('#paths').innerHTML = `
    <div class="path-row"><b>Данные:</b><code>${esc(p.dataDir || '')}</code></div>
    <div class="path-row"><b>Примеры (в комплекте):</b><code>${esc(p.bundledData || '')}</code></div>`;
  $('#about-line').textContent = `RobRun Companion v${S.version || '0.1.0'} · фанатский проект · работает офлайн, данные не покидают компьютер`;
}

/** Статус лог-вотчера из main (log:status): выключен / следит за файлом / ждёт файл / ошибка. */
function renderLogStatus() {
  const el = $('#lw-status');
  if (!el) return;
  const st = S.logStatus || {};
  const map = {
    disabled: ['', 'Авточтение лога выключено.'],
    watching: ['ok', `Слежу за файлом: ${st.file}`],
    waiting: ['', `Ожидание файла: ${st.error || 'не найден'}`],
    error: ['err', `Ошибка чтения лога: ${st.error || 'неизвестно'}`],
  };
  const [cls, text] = map[st.state] || ['', 'Статус: ' + (st.state || 'нет данных')];
  el.className = 'status ' + cls;
  el.textContent = text;
}

function renderPresetsEditor() {
  const list = (S.presets && S.presets.timers) || [];
  const groups = [
    ['grow', 'Grow'],
    ['cargo', 'Карго'],
    ['cook', 'Готовка'],
    ['lab', 'Лаборатория'],
    ['city', 'Город'],
    ['custom', 'Свои'],
  ];
  $('#presets-table').innerHTML = `
    <thead><tr><th>Название</th><th class="num" style="width:100px">Минут</th><th style="width:140px">Группа</th><th style="width:34px"></th></tr></thead>
    <tbody>${list
      .map(
        p => `<tr data-prid="${esc(p.id)}" data-kind="${esc(p.kind || p.group || 'manual')}">
          <td><input type="text" data-prf="label" value="${esc(p.label)}"></td>
          <td><input type="number" data-prf="min" min="0.1" step="0.5" value="${+(num(p.durationSec, 60) / 60).toFixed(2)}"></td>
          <td><select data-prf="group">${groups
            .map(([v, l]) => `<option value="${v}" ${p.group === v ? 'selected' : ''}>${l}</option>`)
            .join('')}</select></td>
          <td><button class="icon-btn" data-pr-del>✕</button></td>
        </tr>`,
      )
      .join('')}</tbody>`;
}

/* ================================================================ events */

function bindEvents() {
  // вкладки
  $('#nav').addEventListener('click', e => {
    const b = e.target.closest('button[data-tab]');
    if (b) switchTab(b.dataset.tab);
  });

  // топбар
  $('#btn-scan').addEventListener('click', () => bridge.scan());

  // оверлей
  $('#btn-overlay').addEventListener('click', () => bridge.overlayToggle());

  // ---- обзор: быстрые действия
  $('#ov-quick').addEventListener('click', e => {
    const q = e.target.closest('[data-quick]');
    const p = e.target.closest('[data-preset]');
    if (p) return startPreset(p.dataset.preset);
    if (!q) return;
    if (q.dataset.quick === 'scan') bridge.scan();
    else if (q.dataset.quick === 'overlay') bridge.overlayToggle();
    else if (q.dataset.quick === 'run') {
      if (S.runs && S.runs.active) bridge.runsEnd('survived');
      else bridge.runsStart();
    }
  });

  // ---- таймеры
  document.addEventListener('click', e => {
    const preset = e.target.closest('[data-preset]');
    if (preset) return startPreset(preset.dataset.preset);
    const tact = e.target.closest('[data-tact]');
    if (tact) {
      const row = tact.closest('[data-id]');
      if (!row) return;
      const id = row.dataset.id;
      if (tact.dataset.tact === 'add') bridge.timersAdd(id, 60);
      else if (tact.dataset.tact === 'restart') bridge.timersRestart(id);
      else if (tact.dataset.tact === 'stop') bridge.timersStop(id);
    }
  });

  $('#custom-timer-form').addEventListener('submit', e => {
    e.preventDefault();
    const label = $('#ct-label').value.trim() || 'Таймер';
    const minutes = Math.max(0.05, num($('#ct-min').value, 5));
    bridge.timersStart({
      label,
      durationSec: Math.round(minutes * 60),
      group: $('#ct-group').value,
      kind: 'manual',
    });
    $('#ct-label').value = '';
  });

  $('#btn-clear-done').addEventListener('click', () => bridge.timersClearDone());

  $('#opt-group').addEventListener('change', async e => {
    await updateSettings({ overlay: { groupTimers: e.target.checked } });
  });
  $('#opt-sound').addEventListener('change', async e => {
    await updateSettings({ sound: e.target.checked });
  });

  // ---- grow room
  const growTab = $('#tab-grow');
  // Поля внутри справочника (#g-reference) сохраняются отдельно кнопкой «Сохранить справочник».
  growTab.addEventListener('input', e => {
    if (e.target.closest('#g-reference')) return;
    saveGrowCalc();
    updateGrowResults();
  });
  growTab.addEventListener('change', e => {
    if (e.target.closest('#g-reference')) return;
    saveGrowCalc();
    updateGrowResults();
  });

  $('#g-save').addEventListener('click', async () => {
    collectGrowEditors();
    await bridge.saveStore('grow', S.grow);
    fillGrowSelects();
    renderGrowEditors();
    updateGrowResults();
    toast('Справочник Grow Room сохранён');
  });

  // ---- коллекции
  $('#col-search').addEventListener('input', e => {
    S.colQuery = e.target.value;
    renderCollections();
  });

  $('#col-add-set').addEventListener('click', async () => {
    const n = (S.collections.sets || []).length;
    S.collections.sets.push({
      id: 'set_' + Date.now().toString(36),
      name: 'Новый сет ' + (n + 1),
      category: 'Свои сеты',
      color: SET_COLORS[n % SET_COLORS.length],
      payout: 0,
    });
    await saveCollections();
    renderCollections();
  });

  $('#col-add-item').addEventListener('click', async () => {
    const firstSet = (S.collections.sets || [])[0];
    S.collections.items.unshift({
      id: 'item_' + Date.now().toString(36),
      name: '',
      nameEn: '',
      setId: firstSet ? firstSet.id : '',
      qty: 1,
      price: 0,
      img: '',
      category: '',
      rarity: '',
      rarityColor: '',
    });
    await saveCollections();
    renderCollections();
  });

  $('#col-reset-owned').addEventListener('click', async () => {
    S.inventory.owned = {};
    await saveInventory();
    renderCollections();
    toast('Отметки «есть» сброшены');
  });

  $('#col-bulk').addEventListener('click', () => {
    const box = $('#col-bulk-box');
    box.hidden = !box.hidden;
    if (!box.hidden) $('#col-bulk-text').focus();
  });

  $('#col-bulk-cancel').addEventListener('click', () => {
    $('#col-bulk-box').hidden = true;
  });

  $('#col-bulk-apply').addEventListener('click', async () => {
    const res = applyBulkCollections($('#col-bulk-text').value);
    if (!res.added) {
      if (res.skipped) toast(`Все ${res.skipped} строк уже есть в базе`);
      else toast('Нечего добавить: вставьте строки вида «Название | Цена | Сет»', true);
      return;
    }
    await saveCollections();
    renderCollections();
    renderScannerOutputs();
    $('#col-bulk-box').hidden = true;
    $('#col-bulk-text').value = '';
    toast(
      `Добавлено предметов: ${res.added}, новых сетов: ${res.newSets}${res.skipped ? `, пропущено дублей: ${res.skipped}` : ''}`,
    );
  });

  $('#col-clear').addEventListener('click', async () => {
    if (!confirm('Очистить базу коллекций полностью (все сеты и предметы)? Отметки «есть» тоже будут сброшены.')) return;
    S.collections = { note: '', sets: [], items: [] };
    S.inventory = { owned: {} };
    await saveCollections();
    await saveInventory();
    renderCollections();
    renderScannerOutputs();
    renderOverviewCards();
    toast('База коллекций очищена — можно вводить свои данные');
  });

  $('#col-export').addEventListener('click', async () => {
    const path = await bridge.exportJson('robrun-collections.json', S.collections);
    if (path) toast('Экспортировано: ' + path);
  });

  $('#col-import').addEventListener('click', async () => {
    const res = await bridge.importJson();
    if (!res) return;
    if (!res.ok) return toast('Ошибка импорта: ' + res.error, true);
    const d = res.data;
    if (!d || !Array.isArray(d.sets) || !Array.isArray(d.items)) {
      return toast('Неверный формат: нужны массивы sets и items', true);
    }
    const src = d.source && typeof d.source === 'object' ? d.source : null;
    S.collections = {
      ...(src ? { source: src } : {}),
      note: d.note || '',
      sets: d.sets.map((s, i) => ({
        id: String(s.id || 'set_' + i),
        name: String(s.name || 'Сет ' + (i + 1)),
        category: String(s.category || 'Импорт'),
        color: /^#[0-9a-f]{6}$/i.test(String(s.color || '')) ? s.color : SET_COLORS[i % SET_COLORS.length],
        payout: num(s.payout),
      })),
      items: d.items.map((it, i) => ({
        id: String(it.id || 'item_' + i),
        name: String(it.name || 'Предмет ' + (i + 1)),
        nameEn: String(it.nameEn || ''),
        setId: it.setId ? String(it.setId) : '',
        qty: Math.max(1, Math.round(num(it.qty, 1))),
        price: num(it.price),
        img: /^assets\/[a-z0-9/_.-]+$/i.test(String(it.img || '')) ? String(it.img) : '',
        category: String(it.category || ''),
        rarity: String(it.rarity || ''),
        rarityColor: /^#[0-9a-f]{6}$/i.test(String(it.rarityColor || '')) ? it.rarityColor : '',
      })),
    };
    await saveCollections();
    renderCollections();
    renderScannerOutputs();
    toast(`Импортировано: ${S.collections.items.length} предметов, ${S.collections.sets.length} сетов`);
  });

  $('#col-sets').addEventListener('change', async e => {
    const card = e.target.closest('[data-set-id]');
    const field = e.target.dataset && e.target.dataset.setField;
    if (!card || !field) return;
    const set = (S.collections.sets || []).find(s => s.id === card.dataset.setId);
    if (!set) return;
    if (field === 'name') set.name = e.target.value.trim() || set.name;
    else if (field === 'category') set.category = e.target.value.trim() || 'Без категории';
    else if (field === 'color') set.color = e.target.value;
    else if (field === 'payout') set.payout = Math.max(0, num(e.target.value));
    await saveCollections();
    renderCollections();
  });

  $('#col-sets').addEventListener('click', async e => {
    const del = e.target.closest('[data-set-del]');
    if (!del) return;
    const card = del.closest('[data-set-id]');
    if (!card) return;
    const set = (S.collections.sets || []).find(s => s.id === card.dataset.setId);
    if (!set) return;
    if (!confirm(`Удалить сет «${set.name}»? Предметы останутся без сета.`)) return;
    S.collections.sets = S.collections.sets.filter(s => s.id !== set.id);
    for (const it of S.collections.items) if (it.setId === set.id) it.setId = '';
    await saveCollections();
    renderCollections();
  });

  $('#col-table').addEventListener('change', async e => {
    const tr = e.target.closest('tr[data-item-id]');
    const field = e.target.dataset && e.target.dataset.itemField;
    if (!tr || !field) return;
    const item = (S.collections.items || []).find(i => i.id === tr.dataset.itemId);
    if (!item) return;

    if (field === 'owned') {
      S.inventory.owned = S.inventory.owned || {};
      if (e.target.checked) S.inventory.owned[item.id] = true;
      else delete S.inventory.owned[item.id];
      await saveInventory();
      renderCollections();
      return;
    }
    if (field === 'name') item.name = e.target.value.trim() || item.name;
    else if (field === 'nameEn') item.nameEn = e.target.value.trim();
    else if (field === 'qty') item.qty = Math.max(1, Math.round(num(e.target.value, 1)));
    else if (field === 'setId') item.setId = e.target.value;
    else if (field === 'price') item.price = Math.max(0, num(e.target.value));
    await saveCollections();
    renderCollections();
  });

  $('#col-table').addEventListener('click', async e => {
    const del = e.target.closest('[data-item-del]');
    if (!del) return;
    const tr = del.closest('tr[data-item-id]');
    if (!tr) return;
    const id = tr.dataset.itemId;
    S.collections.items = S.collections.items.filter(i => i.id !== id);
    if (S.inventory.owned) delete S.inventory.owned[id];
    await saveCollections();
    await saveInventory();
    renderCollections();
  });

  // ---- внешние ссылки на вики — в системный браузер
  document.addEventListener('click', e => {
    const a = e.target.closest('a[data-external]');
    if (!a) return;
    e.preventDefault();
    const href = a.getAttribute('href') || '';
    if (/^https?:\/\//i.test(href)) bridge.openExternal(href);
  });

  // ---- сканер
  $('#btn-scan2').addEventListener('click', () => bridge.scan());
  $('#btn-scan-clear').addEventListener('click', () => bridge.scanClear());
  $('#rec-reset').addEventListener('click', () => bridge.recordReset());

  $('#sc-record').addEventListener('change', async e => {
    await updateSettings({ scanner: { record: e.target.checked } });
  });
  $('#sc-prices').addEventListener('change', async e => {
    await updateSettings({ scanner: { showPrices: e.target.checked } });
  });
  $('#sc-ttl').addEventListener('change', async e => {
    await updateSettings({ scanner: { ttlSec: Math.max(2, num(e.target.value, 12)) } });
  });
  $('#sc-conf').addEventListener('change', async e => {
    await updateSettings({ scanner: { minConfidence: Math.min(0.99, Math.max(0.5, num(e.target.value, 0.82))) } });
  });
  $('#sc-intel-hover').addEventListener('change', async e => {
    await updateSettings({ intel: { hover: e.target.checked } });
    toast(e.target.checked ? 'Подсказки при наведении включены' : 'Подсказки при наведении выключены');
  });

  // ---- забеги
  $('#run-buttons').addEventListener('click', e => {
    const b = e.target.closest('[data-run]');
    if (!b) return;
    const act = b.dataset.run;
    if (act === 'start') bridge.runsStart();
    else if (act === 'survived' || act === 'died') bridge.runsEnd(act);
    else if (act === 'cancel') bridge.runsEnd('unknown');
  });
  $('#run-table').addEventListener('click', e => {
    const b = e.target.closest('[data-run-del]');
    if (b) bridge.runsDelete(b.dataset.runDel);
  });
  $('#run-clear').addEventListener('click', async () => {
    if (!confirm('Очистить всю историю забегов?')) return;
    await bridge.runsClear();
    toast('История забегов очищена');
  });

  // ---- рейд и ограбления
  [
    '#raid-building',
    '#raid-fuse-level',
    '#raid-fuses',
    '#raid-bunker',
    '#raid-have-1',
    '#raid-have-2',
    '#raid-have-3',
  ].forEach(sel => {
    const onChange = () => {
      saveRaidCalc();
      updateRaidResult();
    };
    $(sel).addEventListener('input', onChange);
    $(sel).addEventListener('change', onChange);
  });

  $('#heist-cat').addEventListener('change', e => {
    S.heistCat = e.target.value || 'all';
    renderHeists();
  });
  $('#heist-search').addEventListener('input', e => {
    S.heistQuery = e.target.value;
    renderHeists();
  });

  // ---- тюрьма
  ['#jail-money', '#jail-have', '#jail-debt'].forEach(sel => {
    const onChange = () => {
      saveJailCalc();
      renderJail();
    };
    $(sel).addEventListener('input', onChange);
    $(sel).addEventListener('change', onChange);
  });

  // ---- настройки
  $('#hk-save').addEventListener('click', async () => {
    await updateSettings({
      hotkeys: {
        scan: $('#hk-scan').value.trim(),
        overlay: $('#hk-overlay').value.trim(),
        clear: $('#hk-clear').value.trim(),
        intel: $('#hk-intel').value.trim(),
      },
    });
    toast('Хоткеи применены');
  });

  $('#ov-save').addEventListener('click', async () => {
    await updateSettings({
      overlay: {
        corner: $('#ov-corner').value,
        scale: Math.min(2, Math.max(0.6, num($('#ov-scale').value, 1))),
      },
    });
    toast('Настройки оверлея сохранены');
  });

  $('#lw-enabled').addEventListener('change', e => saveLogConfig({ enabled: e.target.checked }));
  $('#lw-dir').addEventListener('change', e => saveLogConfig({ dir: e.target.value.trim() }));
  $('#lw-file').addEventListener('change', e => saveLogConfig({ file: e.target.value.trim() }));

  $('#lw-dir-pick').addEventListener('click', async () => {
    const p = await bridge.pick('dir');
    if (!p) return;
    $('#lw-dir').value = p;
    saveLogConfig({ dir: p });
  });
  $('#lw-file-pick').addEventListener('click', async () => {
    const p = await bridge.pick('file');
    if (!p) return;
    $('#lw-file').value = p;
    saveLogConfig({ file: p });
  });

  $('#lw-add').addEventListener('click', async () => {
    const patterns = collectPatterns();
    patterns.push({
      id: 'p_' + Date.now().toString(36),
      name: 'Новый шаблон',
      type: 'timer',
      enabled: false,
      regex: '',
      durationSec: 60,
      label: 'Таймер',
      group: 'auto',
    });
    await savePatterns(patterns);
    renderSettings();
  });

  $('#lw-table').addEventListener('change', () => savePatterns(collectPatterns()));
  $('#lw-table').addEventListener('click', async e => {
    const del = e.target.closest('[data-p-del]');
    if (!del) return;
    const tr = del.closest('tr[data-pid]');
    if (!tr) return;
    const patterns = collectPatterns().filter(p => p.id !== tr.dataset.pid);
    await savePatterns(patterns);
    renderSettings();
  });

  $('#lw-test').addEventListener('click', () => {
    const line = $('#lw-test-line').value;
    const out = $('#lw-result');
    out.hidden = false;
    if (!line.trim()) {
      out.textContent = 'Введите строку лога для проверки.';
      return;
    }
    const patterns = collectPatterns();
    const results = [];
    for (const p of patterns) {
      if (!p.regex) continue;
      let re;
      try {
        re = new RegExp(p.regex, 'i');
      } catch (err) {
        results.push(`✕ «${p.name}» — ошибка в regex: ${err.message}`);
        continue;
      }
      const m = re.exec(line);
      if (!m) {
        results.push(`— «${p.name}»: не совпало`);
        continue;
      }
      const groups = m.groups ? Object.entries(m.groups).map(([k, v]) => `${k}=${v}`).join(', ') : '';
      results.push(`✓ «${p.name}» [${p.type}]${p.enabled ? '' : ' (выключен)'}: совпало${groups ? ' · ' + groups : ''}`);
    }
    out.textContent = results.join('\n') || 'Шаблонов с regex нет.';
  });

  $('#lw-tail-refresh').addEventListener('click', loadLogTail);

  $('#presets-add').addEventListener('click', () => {
    collectPresets();
    S.presets.timers.push({
      id: 'preset_' + Date.now().toString(36),
      label: 'Новый таймер',
      kind: 'manual',
      group: 'custom',
      durationSec: 300,
    });
    renderPresetsEditor();
  });
  $('#presets-table').addEventListener('click', e => {
    const del = e.target.closest('[data-pr-del]');
    if (!del) return;
    collectPresets();
    const id = del.closest('tr').dataset.prid;
    S.presets.timers = S.presets.timers.filter(p => p.id !== id);
    renderPresetsEditor();
  });
  $('#presets-save').addEventListener('click', async () => {
    collectPresets();
    S.presets.timers = S.presets.timers.filter(p => num(p.durationSec) > 0);
    await bridge.saveStore('presets', S.presets);
    renderPresets();
    renderOverviewQuick();
    toast('Пресеты сохранены');
  });

  $('#btn-open-data').addEventListener('click', () => bridge.openDataDir());
  $('#btn-reset-collections').addEventListener('click', async () => {
    if (!confirm('Сбросить базу коллекций к данным с вики? Ваши правки в коллекциях будут потеряны.')) return;
    S.collections = await bridge.resetStore('collections');
    renderCollections();
    renderScannerOutputs();
    renderOverviewCards();
    toast('Коллекции сброшены к данным с вики');
  });
  $('#btn-reset-grow').addEventListener('click', async () => {
    if (!confirm('Сбросить справочник Grow Room к данным с вики?')) return;
    S.grow = await bridge.resetStore('grow');
    initGrowInputs();
    updateGrowResults();
    toast('Справочник Grow Room сброшен к данным с вики');
  });
  $('#btn-reset-raid').addEventListener('click', async () => {
    if (!confirm('Сбросить рейд и ограбления к данным с вики?')) return;
    S.raid = await bridge.resetStore('raid');
    S.heists = await bridge.resetStore('heists');
    initRaidInputs();
    updateRaidResult();
    renderHeists();
    toast('Рейд и ограбления сброшены к данным с вики');
  });
  $('#btn-reset-jail').addEventListener('click', async () => {
    if (!confirm('Сбросить тюрьму к данным с вики?')) return;
    S.jail = await bridge.resetStore('jail');
    initJailInputs();
    renderJail();
    toast('Тюрьма сброшена к данным с вики');
  });
  $('#btn-reset-presets').addEventListener('click', async () => {
    if (!confirm('Сбросить пресеты таймеров к данным с вики?')) return;
    S.presets = await bridge.resetStore('presets');
    renderPresets();
    renderPresetsEditor();
    renderOverviewQuick();
    toast('Пресеты сброшены');
  });
  $('#btn-reset-settings').addEventListener('click', async () => {
    if (!confirm('Сбросить все настройки (хоткеи, лог, сканер, оверлей) к значениям по умолчанию?')) return;
    S.settings = await bridge.resetStore('settings');
    syncSettingsControls();
    syncScannerControls();
    $('#opt-group').checked = !!S.settings.overlay.groupTimers;
    $('#opt-sound').checked = !!S.settings.sound;
    renderSettings();
    toast('Настройки сброшены');
  });
}

function collectPatterns() {
  const old = (S.settings.logWatcher && S.settings.logWatcher.patterns) || [];
  return $$('#lw-table tbody tr[data-pid]').map(tr => {
    const get = f => $(`[data-pf="${f}"]`, tr);
    const prev = old.find(p => p.id === tr.dataset.pid) || {};
    const type = get('type').value;
    const p = {
      id: tr.dataset.pid,
      enabled: get('enabled').checked,
      name: get('name').value.trim() || 'Шаблон',
      type,
      regex: get('regex').value,
      durationSec: Math.max(1, num(get('durationSec').value, 60)),
      label: get('label').value.trim() || 'Таймер',
      group: prev.group || tr.dataset.group || 'auto',
    };
    if (type === 'runEnd') p.outcome = prev.outcome || tr.dataset.outcome || '';
    return p;
  });
}

async function savePatterns(patterns) {
  S.settings = mergeDeep(S.settings, { logWatcher: { patterns } });
  await bridge.saveStore('settings', S.settings);
}

async function saveLogConfig(patch) {
  await updateSettings({ logWatcher: patch });
  toast('Настройки лога сохранены');
}

function collectPresets() {
  S.presets.timers = $$('#presets-table tbody tr[data-prid]').map(tr => {
    const id = tr.dataset.prid;
    const prev = (S.presets.timers || []).find(p => p.id === id) || {};
    const group = $('[data-prf="group"]', tr).value;
    const sec = Math.max(1, Math.round(num($('[data-prf="min"]', tr).value, 5) * 60));
    return {
      id,
      label: $('[data-prf="label"]', tr).value.trim() || 'Таймер',
      kind: group,
      group,
      durationSec: sec,
    };
  });
}

/** Загружает последние строки лога ROB RUN для просмотрщика хвоста в настройках шаблонов. */
async function loadLogTail() {
  const lines = (await bridge.logTail()) || [];
  const pre = $('#lw-tail');
  if (!pre) return;
  pre.textContent = lines.length ? lines.join('\n') : '— лог пуст или ещё не читался. Включите чтение лога и выберите папку/файл. —';
  pre.scrollTop = pre.scrollHeight;
}

/* ================================================================ IPC events */

function bindApiEvents() {
  bridge.on('timers:update', payload => {
    const list = (payload && payload.timers) || [];
    const n = list.length;
    S.timers = list;
    renderActiveTimers();
    renderOverviewTimers();
    if (n !== S._timerCount) {
      S._timerCount = n;
      renderOverviewCards();
    }
  });

  bridge.on('timers:done', list => {
    const names = (list || []).map(t => t.label).join(', ');
    if (names) toast('⏰ Готово: ' + names);
  });

  bridge.on('settings:update', s => {
    const prevHover = !!(S.settings && S.settings.intel && S.settings.intel.hover);
    S.settings = s;
    $optGroupSync();
    renderHotkeys();
    renderOverviewQuick();
    syncScannerControls();
    const hover = !!(S.settings.intel && S.settings.intel.hover);
    if (hover !== prevHover) toast(hover ? 'Подсказки при наведении включены' : 'Подсказки при наведении выключены');
  });

  bridge.on('hotkeys:update', h => {
    S.hotkeys = h || {};
    renderHotkeys();
  });

  bridge.on('scan:status', st => {
    S.scanStatus = st || { state: 'idle' };
    updateScanPill();
  });

  bridge.on('scan:progress', p => {
    S.scanProgress = p;
    if (S.scanStatus && S.scanStatus.state === 'scanning') updateScanPill();
  });

  bridge.on('scan:result', res => {
    S.scan = res;
    renderScannerOutputs();
    renderOverviewCards();
  });

  bridge.on('record:update', r => {
    S.record = { active: !!(r && r.active), counts: (r && r.counts) || {} };
    renderScannerOutputs();
  });

  bridge.on('runs:update', r => {
    S.runs = r;
    renderRuns();
    renderOverviewRuns();
    renderOverviewCards();
    renderOverviewQuick();
  });

  bridge.on('log:status', st => {
    S.logStatus = st || {};
    renderLogStatus();
  });

  bridge.on('presets:update', p => {
    S.presets = p;
    renderPresets();
    renderOverviewQuick();
  });

  bridge.on('collections:update', c => {
    S.collections = c;
    renderCollections();
  });

  bridge.on('tracker:update', payload => {
    if (payload && payload.data) S.tracker = payload.data;
    if (payload && payload.status) S.trackerStatus = payload.status;
    tabsEach('onTracker', payload);
  });
}

function $optGroupSync() {
  const g = $('#opt-group');
  const s = $('#opt-sound');
  if (g) g.checked = !!(S.settings.overlay && S.settings.overlay.groupTimers);
  if (s) s.checked = !!S.settings.sound;
}

/* ================================================================ boot */

// клики по пресетам и таймерам — один делегированный обработчик в bindEvents

bindApiEvents();

init().catch(err => {
  console.error(err);
  const el = $('#toast');
  if (el) {
    el.textContent = 'Ошибка запуска: ' + ((err && err.message) || err);
    el.className = 'toast err';
    el.hidden = false;
  }
});

setInterval(tickRunClocks, 1000);
