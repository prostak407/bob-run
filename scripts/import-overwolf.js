'use strict';
/**
 * Импорт данных из установленного Overwolf-приложения RobRun Companion:
 *  - обогащает data/items.json (описания, buy/sell, unlock, ТТХ оружия, тип/группа, иконка webp)
 *  - добавляет в каталог предметы, которых нет в нашей базе
 *  - сохраняет data/locations.json (38 локаций: что внутри, что взять, лут, число сейфов)
 *  - копирует иконки (webp) в src/renderer/assets/items-ow/
 *  - копирует карты локаций (svg) в src/renderer/assets/locations/
 *
 * Запуск: node scripts/import-overwolf.js [путь к папке версии расширения Overwolf]
 * По умолчанию берётся %LOCALAPPDATA%\Overwolf\Extensions\<id>\<версия>.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const EXT_ROOT = path.join(process.env.LOCALAPPDATA || '', 'Overwolf', 'Extensions', 'mcciaamchfhnjanfjmgjpbhpmnmnncjinemcbpdl');

function findSource() {
  if (process.argv[2]) return path.resolve(process.argv[2]);
  if (!fs.existsSync(EXT_ROOT)) return null;
  const versions = fs
    .readdirSync(EXT_ROOT)
    .map(v => ({ v, full: path.join(EXT_ROOT, v), m: fs.statSync(path.join(EXT_ROOT, v)).mtimeMs }))
    .filter(x => fs.existsSync(path.join(x.full, 'data', 'items.js')) && fs.existsSync(path.join(x.full, 'data', 'locations.js')))
    .sort((a, b) => b.m - a.m);
  return versions.length ? versions[0].full : null;
}

function loadWindowVar(file, name) {
  const src = fs.readFileSync(file, 'utf8');
  const w = {};
  new Function('window', src)(w);
  return w[name];
}

const RARITY_RU = { 1: ['Обычный', '#9aa7b8'], 2: ['Необычный', '#51cf66'], 3: ['Редкий', '#74c0fc'], 4: ['Эпический', '#b197fc'], 5: ['Легендарный', '#ffd43b'], 6: ['Экзотический', '#ff6b6b'] };

const TYPE_RU = {
  'Trade goods': 'Ценности (краденое)',
  Medicine: 'Медицина',
  Item: 'Предметы',
  'Reusable item': 'Многоразовые',
  Tool: 'Инструменты',
  Material: 'Материалы',
  Workbench: 'Верстаки и апгрейды',
  'Workbench upgrade': 'Верстаки и апгрейды',
  Key: 'Ключи',
  Cash: 'Ценности (краденое)',
  Furniture: 'Мебель и объекты',
  Consumable: 'Расходники',
  Backpack: 'Сумки и рюкзаки',
  Belt: 'Сумки и рюкзаки',
  Armor: 'Броня',
  'Armor plate': 'Броня',
  Ammunition: 'Патроны',
  Grenade: 'Гранаты',
  Vehicle: 'Транспорт',
  Helicopter: 'Транспорт',
  'Police badge': 'Полиция',
  'Police radio': 'Полиция',
  'Bill of sale': 'Документы',
  'Video card': 'Ценности (краденое)',
  SMG: 'Оружие',
  Handgun: 'Оружие',
  'Assault rifle': 'Оружие',
  Shotgun: 'Оружие',
};

const GEAR_TYPES = new Set(['Armor', 'Armor plate', 'Belt', 'Backpack', 'Grenade', 'Ammunition']);

const norm = s =>
  String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

function main() {
  const src = findSource();
  if (!src) {
    console.error('Не найдена установленная версия Overwolf-приложения RobRun Companion. Укажите путь аргументом.');
    process.exit(1);
  }
  console.log('Источник:', src);

  const owItems = loadWindowVar(path.join(src, 'data', 'items.js'), 'RR_ITEMS');
  const owCollections = loadWindowVar(path.join(src, 'data', 'collections-data.js'), 'RR_COLLECTIONS');
  const owLocations = loadWindowVar(path.join(src, 'data', 'locations.js'), 'RR_LOCATIONS');

  const iconsSrc = path.join(src, 'data', 'icons');
  const iconsDst = path.join(ROOT, 'src', 'renderer', 'assets', 'items-ow');
  fs.mkdirSync(iconsDst, { recursive: true });
  const iconIds = new Set();
  for (const f of fs.readdirSync(iconsSrc)) {
    if (!/\.webp$/i.test(f)) continue;
    fs.copyFileSync(path.join(iconsSrc, f), path.join(iconsDst, f));
    iconIds.add(f.replace(/\.webp$/i, ''));
  }
  console.log(`Иконок webp скопировано: ${iconIds.size}`);

  const mapsSrc = path.join(src, 'data', 'locations');
  const mapsDst = path.join(ROOT, 'src', 'renderer', 'assets', 'locations');
  fs.mkdirSync(mapsDst, { recursive: true });
  let maps = 0;
  for (const f of fs.readdirSync(mapsSrc)) {
    if (!/\.svg$/i.test(f)) continue;
    fs.copyFileSync(path.join(mapsSrc, f), path.join(mapsDst, f));
    maps++;
  }
  console.log(`Карт локаций svg скопировано: ${maps}`);

  // ---- items ----
  const itemsPath = path.join(ROOT, 'data', 'items.json');
  const ours = JSON.parse(fs.readFileSync(itemsPath, 'utf8'));
  const owById = new Map(owItems.map(x => [x.id, x]));
  const owByName = new Map();
  for (const x of owItems) {
    const k = norm(x.name);
    if (k && !owByName.has(k)) owByName.set(k, x);
  }

  const enrich = (item, ow) => {
    if (!ow) return;
    item.owId = ow.id;
    item.nameEnOw = ow.name;
    item.desc = ow.desc || '';
    item.descRu = '';
    item.buy = ow.buy ?? null;
    item.sell = ow.sell ?? null;
    item.unlock = ow.unlock ?? null;
    item.owType = ow.type || '';
    item.owGroup = ow.group || '';
    item.rarityNum = ow.rarity || null;
    if (ow.rarity && !item.rarity) {
      const r = RARITY_RU[ow.rarity] || ['', ''];
      item.rarity = r[0];
      item.rarityColor = r[1];
    }
    if (ow.group === 'weapons') {
      item.weapon = { type: ow.type || '', rpm: ow.rpm ?? null, dmg: ow.dmg ?? null, head: ow.head ?? null, mag: ow.mag ?? null };
    }
    if (iconIds.has(ow.id)) item.iconOw = `assets/items-ow/${ow.id}.webp`;
  };

  const matchedOw = new Set();
  let enriched = 0;
  for (const item of ours.items) {
    let ow = owById.get(item.id) || null;
    if (!ow && item.nameEn) ow = owByName.get(norm(item.nameEn)) || null;
    if (ow) {
      enrich(item, ow);
      matchedOw.add(ow.id);
      enriched++;
    } else if (!item.iconOw && iconIds.has(item.id)) {
      item.iconOw = `assets/items-ow/${item.id}.webp`;
    }
  }
  console.log(`Обогащено наших предметов: ${enriched} из ${ours.items.length}`);

  let added = 0;
  for (const ow of owItems) {
    if (matchedOw.has(ow.id)) continue;
    const [rarity, rarityColor] = RARITY_RU[ow.rarity] || ['', '#8b97a9'];
    const item = {
      id: ow.id,
      nameRu: ow.name,
      nameEn: ow.name,
      category: TYPE_RU[ow.type] || 'Предметы',
      rarity,
      rarityColor,
      priceMin: ow.sell ?? null,
      priceMax: ow.buy ?? null,
      priceAvg: ow.sell ?? ow.buy ?? 0,
      url: ow.url ? `https://robrunwiki.com${ow.url}` : '',
      icon: '',
    };
    enrich(item, ow);
    item.nameRu = ow.name;
    item.nameEn = ow.name;
    if (!item.rarity) {
      item.rarity = rarity;
      item.rarityColor = rarityColor;
    }
    ours.items.push(item);
    added++;
  }
  ours.count = ours.items.length;
  ours.note =
    'Каталог предметов ROB RUN Wiki (ru/en), дополнен данными из Overwolf-приложения RobRun Companion 1.2.1 (Overstudio): описания, цены покупки/продажи, разблокировка, ТТХ оружия, типы, иконки webp.';
  ours.sources = [
    { name: 'ROB RUN Wiki', url: 'https://robrunwiki.com/data/' },
    { name: 'RobRun Companion (Overwolf)', author: 'Overstudio', version: '1.2.1' },
  ];
  fs.writeFileSync(itemsPath, JSON.stringify(ours, null, 2), 'utf8');
  console.log(`Добавлено новых предметов из Overwolf: ${added}; всего в каталоге: ${ours.items.length}`);

  // ---- collections: слот/редкость сета из Overwolf ----
  const colPath = path.join(ROOT, 'data', 'collections.json');
  const cols = JSON.parse(fs.readFileSync(colPath, 'utf8'));
  let colMeta = 0;
  for (const set of cols.sets) {
    // Overwolf-сеты идут в том же порядке, что и наши (Basic 01.., Special.., Unique..).
    const idx = cols.sets.indexOf(set);
    const ow = owCollections.sets[idx];
    if (ow && Number(ow.crate) === Number(set.payout)) {
      set.owName = ow.name;
      set.slot = ow.slot;
      set.rarityNum = ow.r;
      colMeta++;
    }
  }
  for (const it of cols.items) {
    const ow = owById.get(it.catalogId || it.slug || '');
    if (ow) {
      it.owRarity = ow.rarity || null;
      if (!it.desc) it.desc = ow.desc || '';
    }
  }
  cols.note =
    'Коллекции ROB RUN: 34 сета, 116 позиций (rr-wiki.com/collections) + слоты/редкости сетов и описания предметов из RobRun Companion (Overwolf, Overstudio).';
  fs.writeFileSync(colPath, JSON.stringify(cols, null, 2), 'utf8');
  console.log(`Сетов с метаданными Overwolf: ${colMeta}`);

  // ---- locations ----
  const locs = {
    source: { name: 'RobRun Companion (Overwolf)', author: 'Overstudio', version: '1.2.1', url: 'https://www.overwolf.com/app/overstudio-robrun_companion' },
    note: 'Локации Лути-Бей: что внутри (сейфы, двери, ящики), что взять с собой, лут, число сейфов. Карты — в src/renderer/assets/locations/*.svg.',
    count: owLocations.length,
    locations: owLocations,
  };
  fs.writeFileSync(path.join(ROOT, 'data', 'locations.json'), JSON.stringify(locs, null, 2), 'utf8');
  console.log(`Локаций сохранено: ${owLocations.length}`);
}

main();
