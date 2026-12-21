'use strict';
/**
 * Собирает данные для приложения из двух вики:
 *   - ROB RUN Wiki (https://robrunwiki.com/) — каталог предметов (CSV) и иконки;
 *   - ROB RUN Вики (https://rr-wiki.com/) — коллекции (сеты, цены, ящики), Grow Room, рейд, срок.
 *
 * Запуск:  node scripts/update-wiki-data.js
 * Файлы data/*.json — стартовые данные для первого запуска (в %APPDATA% они копируются один раз).
 * Иконки сохраняются в src/renderer/assets/items/<id>.png и работают офлайн.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DATA = path.join(ROOT, 'data');
const ICON_DIR = path.join(ROOT, 'src', 'renderer', 'assets', 'items');
const ICON_REL = 'assets/items/';
const ICON_RRW_DIR = path.join(ROOT, 'src', 'renderer', 'assets', 'items-rrw');
const ICON_RRW_REL = 'assets/items-rrw/';
const UA = { 'user-agent': 'Mozilla/5.0 (compatible; RobRunCompanion/0.1; wiki-data-update)' };

const SRC_ROBRUN = { name: 'ROB RUN Wiki', url: 'https://robrunwiki.com/', dataUrl: 'https://robrunwiki.com/data/' };
const SRC_RRW = { name: 'ROB RUN Вики', url: 'https://rr-wiki.com/' };
const src = (url) => ({ name: SRC_RRW.name, url });

const RARITY_COLORS = {
  'Обычный': '#9aa7b8',
  'Необычный': '#51cf66',
  'Эпический': '#b197fc',
  'Легендарный': '#ffd43b',
  'Экзотический': '#ff6b6b',
};
const CATEGORY_STYLE = {
  'Обычные': { prefix: 'common', color: '#4dabf7' },
  'Дополнительные': { prefix: 'extra', color: '#51cf66' },
  'Особые': { prefix: 'special', color: '#b197fc' },
  'Уникальные': { prefix: 'unique', color: '#ffd43b' },
};

async function fetchText(url) {
  const r = await fetch(url, { headers: UA });
  if (!r.ok) throw new Error(`HTTP ${r.status} для ${url}`);
  return r.text();
}

function parseCsv(txt) {
  const rows = [];
  let row = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < txt.length; i++) {
    const c = txt[i];
    if (q) {
      if (c === '"') {
        if (txt[i + 1] === '"') {
          cur += '"';
          i++;
        } else q = false;
      } else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') {
      row.push(cur);
      cur = '';
    } else if (c === '\n') {
      row.push(cur.replace(/\r$/, ''));
      rows.push(row);
      row = [];
      cur = '';
    } else cur += c;
  }
  if (cur || row.length) {
    row.push(cur.replace(/\r$/, ''));
    rows.push(row);
  }
  const clean = rows.filter((r) => r.some((x) => x !== ''));
  const head = clean.shift();
  return clean.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}

function strip(s) {
  return String(s || '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&laquo;/g, '«')
    .replace(/&raquo;/g, '»')
    .replace(/&mdash;/g, '—')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function toInt(v) {
  const s = String(v ?? '').replace(/[^\d-]/g, '');
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function writeJson(name, obj) {
  const file = path.join(DATA, name);
  fs.writeFileSync(file, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  console.log('  записан', path.relative(ROOT, file));
}

/* ------------------------------------------------------------------ items + icons */

async function buildItems() {
  console.log('Читаю каталог предметов robrunwiki.com/data/items.csv …');
  const rows = parseCsv(await fetchText('https://robrunwiki.com/data/items.csv'));
  const items = rows.map((r) => {
    const min = toInt(r.fence_price_min_usd);
    const max = toInt(r.fence_price_max_usd);
    const rarity = (r.rarity || '').trim();
    return {
      id: String(r.id || '').trim(),
      nameRu: String(r.name_ru || '').trim(),
      nameEn: String(r.name_en || '').trim(),
      category: String(r.category_ru || '').trim(),
      rarity,
      rarityColor: RARITY_COLORS[rarity] || '#8b97a9',
      priceMin: min,
      priceMax: max,
      priceAvg: min != null && max != null ? Math.round((min + max) / 2) : (max ?? min ?? null),
      url: String(r.url || '').trim(),
      icon: '',
    };
  }).filter((i) => i.id && i.nameRu);

  // Иконки: /icons/<id>.png (128×128). Уже скачанные не трогаем.
  fs.mkdirSync(ICON_DIR, { recursive: true });
  let have = 0;
  let downloaded = 0;
  const missing = [];
  const queue = items.slice();
  const worker = async () => {
    while (queue.length) {
      const it = queue.shift();
      const safe = it.id.replace(/[^a-zA-Z0-9_.-]/g, '_');
      const file = path.join(ICON_DIR, safe + '.png');
      let ok = false;
      if (fs.existsSync(file)) {
        const buf = fs.readFileSync(file);
        ok = buf.length > 300 && buf.slice(0, 4).toString('hex') === '89504e47';
      }
      if (!ok) {
        try {
          const r = await fetch('https://robrunwiki.com/icons/' + encodeURIComponent(it.id) + '.png', { headers: UA });
          if (r.ok) {
            const buf = Buffer.from(await r.arrayBuffer());
            if (buf.length > 300 && buf.slice(0, 4).toString('hex') === '89504e47') {
              fs.writeFileSync(file, buf);
              ok = true;
              downloaded++;
            }
          }
        } catch {
          /* нет иконки — останется заглушка */
        }
      }
      if (ok) {
        it.icon = ICON_REL + safe + '.png';
        have++;
      } else {
        missing.push(it.id);
      }
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  console.log(`  предметов: ${items.length}, иконок: ${have} (скачано ${downloaded}), без иконки: ${missing.length}`);
  if (missing.length) console.log('  без иконки:', missing.join(', '));

  writeJson('items.json', {
    source: SRC_ROBRUN,
    note: 'Каталог предметов ROB RUN из открытых данных ROB RUN Wiki (items.csv): название RU/EN, категория, редкость, цена скупщика, иконка. Источник: ROB RUN Wiki, https://robrunwiki.com/data/',
    count: items.length,
    items,
  });
  return items;
}

/* ------------------------------------------------------------------ collections */

function parseCollections(html) {
  const start = html.indexOf('<h1>Коллекции</h1>');
  const end = html.indexOf('</main>');
  if (start < 0 || end < 0) throw new Error('Не найден блок коллекций на rr-wiki.com/collections');
  const main = html.slice(start, end);
  const re = /<h2>([\s\S]*?)<\/h2>|<h3>([\s\S]*?)<\/h3><p>([\s\S]*?)<\/p><ul>([\s\S]*?)<\/ul>/g;
  const sets = [];
  let category = '';
  let m;
  while ((m = re.exec(main))) {
    if (m[1]) {
      category = strip(m[1]);
      continue;
    }
    const name = strip(m[2]);
    const nums = [...strip(m[3]).matchAll(/([\d\s\u00a0]+)\s*\$/g)].map((x) => Number(x[1].replace(/\D/g, '')));
    const items = [];
    const liRe = /<li><a href="([^"]+)">([\s\S]*?)<\/a>\s*×\s*(\d+)\s*—\s*([\d\s\u00a0]+)\s*\$/g;
    let lm;
    while ((lm = liRe.exec(m[4]))) {
      items.push({
        slug: lm[1].replace(/^\/items\//, '').replace(/\/$/, ''),
        name: strip(lm[2]),
        qty: Number(lm[3]),
        price: Number(lm[4].replace(/\D/g, '')),
      });
    }
    sets.push({ category, name, sumItems: nums[0], payout: nums[1], profit: nums[2], items });
  }
  return sets;
}

/** Для предметов без иконки на robrunwiki берём игровой рендер с rr-wiki: /assets/items/<slug>.webp */
async function downloadRrwFallbacks(slugs) {
  fs.mkdirSync(ICON_RRW_DIR, { recursive: true });
  const map = new Map();
  const queue = [...new Set(slugs.filter(Boolean))];
  const worker = async () => {
    while (queue.length) {
      const slug = queue.shift().replace(/[^a-zA-Z0-9_.-]/g, '_');
      const file = path.join(ICON_RRW_DIR, slug + '.webp');
      let ok = false;
      if (fs.existsSync(file)) {
        const buf = fs.readFileSync(file);
        ok = buf.length > 300 && buf.slice(0, 4).toString('ascii') === 'RIFF';
      }
      if (!ok) {
        try {
          const r = await fetch('https://rr-wiki.com/assets/items/' + encodeURIComponent(slug) + '.webp', { headers: { ...UA, referer: 'https://rr-wiki.com/collections' } });
          if (r.ok) {
            const buf = Buffer.from(await r.arrayBuffer());
            if (buf.length > 300 && buf.slice(0, 4).toString('ascii') === 'RIFF') {
              fs.writeFileSync(file, buf);
              ok = true;
            }
          }
        } catch {
          /* останется заглушка */
        }
      }
      if (ok) map.set(slug, ICON_RRW_REL + slug + '.webp');
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  return map;
}

function buildCollections(rawSets, catalog, rrwFallbacks) {
  console.log('Собираю коллекции rr-wiki.com/collections …');
  const byRu = new Map();
  for (const c of catalog) if (!byRu.has(c.nameRu)) byRu.set(c.nameRu, c);
  const byId = new Map(catalog.map((c) => [c.id, c]));
  const counters = {};
  const sets = [];
  const items = [];
  let missingCatalog = 0;

  rawSets.forEach((raw) => {
    const style = CATEGORY_STYLE[raw.category] || { prefix: 'set', color: '#ff9f1c' };
    counters[style.prefix] = (counters[style.prefix] || 0) + 1;
    const setId = `${style.prefix}_${counters[style.prefix]}`;

    // Проверяем сумму по позициям (цена × количество).
    const calcSum = raw.items.reduce((a, it) => a + it.price * it.qty, 0);
    if (raw.sumItems != null && calcSum !== raw.sumItems) {
      console.warn(`  ! ${raw.name}: сумма позиций ${calcSum} ≠ сумме с вики ${raw.sumItems}`);
    }

    sets.push({
      id: setId,
      name: raw.name,
      category: raw.category,
      color: style.color,
      payout: raw.payout ?? 0,
      sumItems: raw.sumItems ?? calcSum,
      profit: raw.profit ?? (raw.payout ?? 0) - calcSum,
      source: 'https://rr-wiki.com/collections',
    });

    raw.items.forEach((it, idx) => {
      const c = byRu.get(it.name) || byId.get(it.slug) || null;
      if (!c) missingCatalog++;
      items.push({
        id: `${setId}_${idx + 1}`,
        name: it.name,
        nameEn: c ? c.nameEn : '',
        setId,
        qty: it.qty,
        price: it.price,
        catalogId: c ? c.id : '',
        category: c ? c.category : '',
        rarity: c ? c.rarity : '',
        rarityColor: c ? c.rarityColor : '#ff9f1c',
        img: (c && c.icon) || rrwFallbacks.get(it.slug) || '',
        slug: it.slug,
        source: 'https://rr-wiki.com/collections',
      });
    });
  });

  console.log(`  сетов: ${sets.length}, позиций: ${items.length}, без карточки в каталоге: ${missingCatalog}`);
  writeJson('collections.json', {
    source: { name: SRC_RRW.name, url: 'https://rr-wiki.com/collections', catalog: SRC_ROBRUN },
    note: 'Коллекции ROB RUN из ROB RUN Вики (rr-wiki.com/collections): 34 набора, состав, количество, цена за штуку и выплата за ящик. Английские названия, редкость и иконки — из каталога ROB RUN Wiki (robrunwiki.com/data/).',
    sets,
    items,
  });
  return { sets, items };
}

/* ------------------------------------------------------------------ grow */

function buildGrow() {
  console.log('Записываю Grow Room (rr-wiki.com/guides/plantaciya-grow-room) …');
  const data = {
    source: src('https://rr-wiki.com/guides/plantaciya-grow-room'),
    note: 'Плантация (Grow Room): до 6 столов по 6 кустов, базовый цикл 60 мин, улучшения ускоряют рост (бонусы складываются), урожай 2–4 пакета. Цены и проценты — из ROB RUN Вики (гайд «Плантация (Grow Room)»).',
    tablesMax: 6,
    plantsPerTable: 6,
    baseCycleMin: 60,
    harvestMin: 2,
    harvestMax: 4,
    harvestAvg: 3,
    harvestFrequencies: [
      { sec: 0, label: 'Сразу, как созреет' },
      { sec: 3600, label: 'Раз в 1 час' },
      { sec: 7200, label: 'Раз в 2 часа' },
      { sec: 14400, label: 'Раз в 4 часа' },
      { sec: 28800, label: 'Раз в 8 часов' },
    ],
    plantation: { research: 150000, buy: 100000, resale: 40000 },
    table: { research: 30000, buy: 40000, resale: 16000 },
    upgrades: [
      { id: 'fan', name: 'Вентилятор', speedPct: 12, research: 100000, buy: 25000, resale: 10000, district: 1 },
      { id: 'pump', name: 'Водяной насос', speedPct: 14, research: 200000, buy: 70000, resale: 28000, district: 2 },
      { id: 'uv', name: 'УФ-лампа', speedPct: 24, research: 500000, buy: 250000, resale: 100000, district: 3 },
    ],
    rarities: [
      { id: 'uncommon', name: 'Необычный (зелёный)', packagePrice: 4000, packageBase: 10000, growingBush: 20000, ripeBush: 30000, color: '#51cf66' },
      { id: 'epic', name: 'Эпический (фиолетовый)', packagePrice: 6000, packageBase: 15000, growingBush: 30000, ripeBush: 45000, color: '#b197fc' },
      { id: 'legendary', name: 'Легендарный (золотой)', packagePrice: 8000, packageBase: 20000, growingBush: 40000, ripeBush: 60000, color: '#ffd43b' },
    ],
    notoriety: [
      { level: 1, bonusPct: 0 },
      { level: 2, bonusPct: 10 },
      { level: 3, bonusPct: 20 },
      { level: 4, bonusPct: 35 },
      { level: 5, bonusPct: 50 },
    ],
    reservoirChance: 0.5,
    reservoirMin: 1,
    reservoirMax: 2,
  };
  writeJson('grow.json', data);
}

/* ------------------------------------------------------------------ raid */

function buildRaid() {
  console.log('Записываю рейд (rr-wiki.com/raid-calculator) …');
  const B = (id, name, baseDefense, fuseSlots, price, dec3Min, dec3Max, group) => ({
    id, name, baseDefense, fuseSlots, price, dec3Min, dec3Max, maxDefense: baseDefense + fuseSlots * 5, group, source: 'https://rr-wiki.com/raid-calculator',
  });
  const data = {
    source: src('https://rr-wiki.com/raid-calculator'),
    note: 'Защита = базовая защита постройки + предохранители в слотах (+3 за бункер в соседнем поселении). Декодер ур. 1/2/3 снимает 1/3/5 очков и ставится 12 с; лишние очки последнего декодера сгорают. Пролом держится 8 мин. Данные — из ROB RUN Вики (калькулятор рейда).',
    bunkerBonus: 3,
    installSec: 12,
    breachSec: 480,
    repairSec: 3,
    alarmTriggerSec: 10,
    alarmSoundSec: 60,
    trunkSec: 5,
    masterKeyPrice: 55000,
    alarmPrices: [30000, 60000, 200000],
    decoderPriceNote:
      'Цены декодеров — с калькулятора рейда rr-wiki.com/raid-calculator (1 000 / 5 000 / 40 000 $). На странице rr-wiki.com/base указаны другие цены (2 500 / 12 500 / 100 000 $) — расхождение в самой вики.',
    decoders: [
      { level: 1, power: 1, installSec: 12, price: 1000, priceAlt: 2500 },
      { level: 2, power: 3, installSec: 12, price: 5000, priceAlt: 12500 },
      { level: 3, power: 5, installSec: 12, price: 40000, priceAlt: 100000 },
    ],
    fuses: [
      { level: 1, power: 1, price: 20000, research: 10000 },
      { level: 2, power: 3, price: 100000, research: 150000 },
      { level: 3, power: 5, price: 250000, research: 500000 },
    ],
    buildings: [
      B('trailer', 'Трейлер', 5, 9, 0, 1, 10, 'Дом'),
      B('small_house', 'Небольшой дом', 15, 27, 600000, 3, 30, 'Дом'),
      B('mansion', 'Особняк', 30, 42, 1500000, 6, 48, 'Дом'),
      B('chain_fence', 'Сетчатый забор', 2, 3, 15000, 1, 4, 'Забор'),
      B('metal_fence', 'Металлический забор', 5, 6, 50000, 1, 7, 'Забор'),
      B('concrete_fence', 'Бетонный забор', 10, 9, 500000, 2, 11, 'Забор'),
      B('autogarage', 'Автогараж', 4, 6, 25000, 1, 7, 'Пристройка'),
      B('big_autogarage', 'Большой автогараж', 6, 12, 70000, 2, 14, 'Пристройка'),
      B('chem_lab', 'Химическая лаборатория', 3, 6, 110000, 1, 7, 'Пристройка'),
      B('plantation', 'Плантация', 5, 9, 100000, 1, 10, 'Пристройка'),
      B('warehouse', 'Склад', 10, 15, 100000, 2, 17, 'Пристройка'),
      B('workshop', 'Мастерская', 5, 9, 75000, 1, 10, 'Пристройка'),
    ],
  };
  writeJson('raid.json', data);
}

/* ------------------------------------------------------------------ heists */

function parseOpenSec(text) {
  const m = /(\d+)\s*мин/.exec(text);
  const s = /(\d+)\s*с/.exec(text);
  const sec = (m ? Number(m[1]) * 60 : 0) + (s ? Number(s[1]) : 0);
  return sec || null;
}

async function buildHeists() {
  console.log('Читаю планировщик ограблений rr-wiki.com/heists …');
  const html = await fetchText('https://rr-wiki.com/heists');
  const start = html.indexOf('<h1>Планировщик ограблений</h1>');
  const end = html.indexOf('</main>');
  const main = start >= 0 ? html.slice(start, end) : html;
  const sections = main.split(/<section>/).slice(1);
  const NUM = '[\\d\\s\\u00a0]+';
  const targets = [];
  for (const sec of sections) {
    const hm = /<h2>([\s\S]*?)<\/h2>/.exec(sec);
    if (!hm) continue;
    const category = strip(hm[1]).replace(/\s*—\s*\d+\s*$/, '');
    const liRe = /<li><a href="([^"]+)">([\s\S]*?)<\/a>\s*—\s*([\s\S]*?)<\/li>/g;
    let m;
    while ((m = liRe.exec(sec))) {
      const href = m[1];
      const name = strip(m[2]);
      const body = strip(m[3]);
      const parts = body.split(/\s*;\s*/);
      const type = parts.shift() || '';
      const get = (re) => {
        for (const p of parts) {
          const x = re.exec(p);
          if (x) return x;
        }
        return null;
      };
      const maxM = get(new RegExp(`до\\s*(${NUM})\\s*\\$`));
      const fixM = get(new RegExp(`фиксированная добыча\\s*(${NUM})\\s*\\$\\s*[–-]\\s*(${NUM})\\s*\\$`));
      const openM = get(/вскрытие\s+([^;]+)/);
      const gearM = get(/снаряжение:\s*(\d+)\s*предмет/);
      const gearCostM = get(new RegExp(`снаряжение:[^;]*?на\\s*(${NUM})\\s*\\$`));
      const needM = get(/нужно:\s*([^;]+)/);
      const openText = openM ? openM[1].trim() : '';
      const gearCount = gearM ? Number(gearM[1]) : /без снаряжения/.test(body) ? 0 : null;
      const gearCost = gearCostM ? Number(gearCostM[1].replace(/\D/g, '')) : gearCount === 0 ? 0 : null;
      targets.push({
        id: 'heist_' + targets.length,
        name,
        category,
        type,
        maxLoot: maxM ? Number(maxM[1].replace(/\D/g, '')) : null,
        fixedMin: fixM ? Number(fixM[1].replace(/\D/g, '')) : null,
        fixedMax: fixM ? Number(fixM[2].replace(/\D/g, '')) : null,
        openText,
        openSec: openText ? parseOpenSec(openText) : null,
        gearCount,
        gearCost,
        needsText: needM ? needM[1].trim() : '',
        url: 'https://rr-wiki.com' + href,
      });
    }
  }
  if (!targets.length) throw new Error('Цели ограблений не распарсились');
  const categories = [...new Set(targets.map((t) => t.category))];
  console.log(`  целей: ${targets.length}, категорий: ${categories.length}`);
  writeJson('heists.json', {
    source: src('https://rr-wiki.com/heists'),
    note: 'Все цели ограблений Лути-Бей из ROB RUN Вики (rr-wiki.com/heists): категория, максимальная добыча, фиксированная добыча, время вскрытия, снаряжение и что нужно взять. Банк указан без времени вскрытия — на странице вики его нет.',
    categories,
    targets,
  });
}

/* ------------------------------------------------------------------ jail */

function buildJail() {
  console.log('Записываю срок (rr-wiki.com/jail-time) …');
  const tattoos = [
    [1, 'Chance'], [5, 'Fearlessness'], [15, 'Joy'], [40, 'Criminality'], [60, 'Eagle'], [80, 'Sorrow'],
    [100, 'Flame'], [120, 'Eagle'], [140, 'Heart'], [160, 'Trust'], [180, 'Risk'], [200, 'Path'],
    [240, 'Death'], [320, 'Defiance'], [360, 'Bandit'], [400, 'Vine'], [440, 'Diamond'], [480, 'O.G.'],
    [520, 'Crown'], [560, 'Freedom'], [600, 'Life Is A Game'], [700, 'Power'], [800, 'Revolvers'],
  ].map(([years, name]) => ({ years, name }));
  writeJson('jail.json', {
    source: { name: SRC_RRW.name, url: 'https://rr-wiki.com/jail-time', guide: 'https://rr-wiki.com/guides/tyurma-srok-i-avtoritet-2' },
    note: 'Срок — постоянный счётчик (его не отбывают): 1 год за каждые полные 500 000 $ конфискованного имущества, округление вниз. Потолки: 40 лет за штат, 40 лет за 24 часа, 1200 лет всего. +10 лет за первое погашение долга Ленни идут сверх суточного потолка. Данные — из ROB RUN Вики (калькулятор срока и гайд «Тюрьма, срок и авторитет»).',
    perYear: 500000,
    stateMaxYears: 40,
    dailyMaxYears: 40,
    totalMaxYears: 1200,
    debtBonusYears: 10,
    tattoos,
    tattoosSource: 'https://rr-wiki.com/guides/tyurma-srok-i-avtoritet-2',
  });
}

/* ------------------------------------------------------------------ presets */

function buildPresets() {
  console.log('Записываю пресеты таймеров …');
  const P = (id, label, kind, group, durationSec) => ({ id, label, kind, group, durationSec });
  writeJson('presets.json', {
    source: {
      grow: 'https://rr-wiki.com/guides/plantaciya-grow-room',
      lab: 'https://rr-wiki.com/guides/himicheskaya-laboratoriya',
      cargo: 'https://rr-wiki.com/cargo',
    },
    note: 'Время из ROB RUN Вики: цикл куста 60 мин без улучшений и 40 мин со всеми тремя (бонусы складываются: вентилятор +12%, насос +14%, УФ-лампа +24%); реактор I/II/III — цикл 900 / 530 / 337 с; фризер — около 30 мин; вскрытие груза на верстаке — 30 мин, ящика с коллекцией — 15 мин. Свои таймеры можно менять в настройках.',
    timers: [
      P('grow_base', 'Куст: без улучшений', 'grow', 'grow', 3600),
      P('grow_fan', 'Куст: вентилятор (+12%)', 'grow', 'grow', 3214),
      P('grow_pump', 'Куст: водяной насос (+14%)', 'grow', 'grow', 3158),
      P('grow_uv', 'Куст: УФ-лампа (+24%)', 'grow', 'grow', 2903),
      P('grow_all', 'Куст: все три улучшения (+50%)', 'grow', 'grow', 2400),
      P('lab_r1', 'Реактор I: цикл (900 с)', 'lab', 'lab', 900),
      P('lab_r2', 'Реактор II: цикл (530 с)', 'lab', 'lab', 530),
      P('lab_r3', 'Реактор III: цикл (337 с)', 'lab', 'lab', 337),
      P('lab_freezer', 'Фризер: заморозка (~30 мин)', 'lab', 'lab', 1800),
      P('cargo_crate', 'Вскрытие ящика с коллекцией (15 мин)', 'cargo', 'cargo', 900),
      P('cargo_bench', 'Вскрытие груза на верстаке (30 мин)', 'cargo', 'cargo', 1800),
    ],
  });
}

/* ------------------------------------------------------------------ main */

async function main() {
  fs.mkdirSync(DATA, { recursive: true });
  const catalog = await buildItems();
  const html = await fetchText('https://rr-wiki.com/collections');
  const rawSets = parseCollections(html);
  if (!rawSets.length) throw new Error('Коллекции не распарсились');
  // Какие slug коллекций остались без иконки robrunwiki — докачиваем рендеры с rr-wiki.
  const byRu0 = new Map(catalog.map((c) => [c.nameRu, c]));
  const needFallback = [];
  for (const s of rawSets) for (const it of s.items) if (!(byRu0.get(it.name) && byRu0.get(it.name).icon)) needFallback.push(it.slug);
  const fallbacks = await downloadRrwFallbacks(needFallback);
  console.log(`  запасных рендеров с rr-wiki: ${fallbacks.size} из ${new Set(needFallback).size}`);
  buildCollections(rawSets, catalog, fallbacks);
  buildGrow();
  buildRaid();
  await buildHeists();
  buildJail();
  buildPresets();
  console.log('Готово. Источники: ROB RUN Wiki (https://robrunwiki.com/), ROB RUN Вики (https://rr-wiki.com/).');
}

main().catch((e) => {
  console.error('Ошибка обновления данных:', e);
  process.exit(1);
});
