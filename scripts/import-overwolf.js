'use strict';
/**
 * Импорт данных из установленного Overwolf-приложения RobRun Companion:
 *  - обогащает data/items.json (описания, buy/sell, unlock, ТТХ оружия, тип/группа, иконка webp)
 *  - добавляет в каталог предметы, которых нет в нашей базе
 *  - сохраняет data/locations.json (38 локаций: что внутри, что взять, лут, число сейфов)
 *  - копирует иконки (webp) в src/renderer/assets/items-ow/
 *  - копирует карты локаций (svg) в src/renderer/assets/locations/
 *  - обновляет data/jail.json: список открытий за срок (Shipments) из js/calculators.js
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

/* ---- русские названия/переводы для локаций (в словаре Overwolf их нет) ---- */

const LOC_NAME_RU = {
  'city-gallery': 'Художественная галерея',
  hubbunker: 'Бункер',
  'city-mini-market-east': 'Мини-маркет (Деловой район)',
  'city-mini-market-east-bridge': 'Мини-маркет у моста',
  'city-mini-market-west': 'Мини-маркет (Курортный район)',
  'city-drug-house': 'Коттедж (экзотические растения)',
  'city-house-6': 'Коттедж № 6',
  'city-house-8': 'Коттедж № 8',
  'city-electronics-store-east': 'Магазин электроники: Восток',
  'city-electronics-store-west': 'Магазин электроники: Запад',
  'city-luxury-cottage': 'Элитный коттедж',
  'city-equipment-store-east': 'Магазин снаряжения: Восток',
  'city-equipment-store-west': 'Магазин снаряжения: Запад',
  'city-gas-station': 'Заправка',
  'city-hotel-grand': 'Гранд-отель',
  'city-weapon-shop-east': 'Оружейный магазин: Восток',
  'city-weapon-shop-west': 'Оружейный магазин: Запад',
  settlementhangar: 'Ангар',
  'city-hospital': 'Больница',
  'city-jewelry-store-east': 'Ювелирный магазин: Восток',
  'city-jewelry-store-west': 'Ювелирный магазин: Запад',
  hubbar: 'Логово',
  moveplot: 'Земельный участок',
  drugslab: 'Мотель Ленни',
  'city-bank': 'Банк Лути-Бэй',
  playerplot: 'Моя база',
  'city-mansion': 'Особняк аристократа',
  'city-cafe-pier': 'Кафе «Морской бриз»',
  'city-parking': 'Парковка',
  'city-parking-east': 'Парковка: Восток',
  'city-pharmacy-shop-east': 'Аптека: Восток',
  'city-pharmacy-shop-west': 'Аптека: Запад',
  characterplot: 'Чужой участок',
  'city-police-station': 'Полицейский участок',
  'city-hotel-reef': 'Отель Reef',
  'city-cafe-east': 'Кафе «Rusty Burgers»',
  'city-hotel-seasons': 'Отель Seasons',
  'city-strip-club': 'Стрип-клуб',
};

const LOC_TYPE_RU = {
  'Large Business': 'Крупный бизнес',
  'Medium Business': 'Средний бизнес',
  'Small Business': 'Малый бизнес',
  Building: 'Здание',
  'Building Spot': 'Участок',
};

// Описания локаций без лута (их нет в ru.js Overwolf).
const LOC_DESC_RU = {
  hubbunker: 'Бункер — крупный бизнес-объект в Лути-Бэй.',
  settlementhangar:
    'Магнит для преступников и сорвиголов, которым нечего терять. Здесь кланы устанавливают контроль над районом.',
  'city-hospital': 'Городская больница Лути-Бэй.',
  hubbar:
    'Криминальное сердце штата. Бармен Ленни предлагает массу полезных услуг, а за столом рулетки удобно искать новых союзников.',
  moveplot: 'Земельный участок, подходящий для постройки или переноса базы.',
  drugslab: 'Центр притяжения преступников со всего штата.',
  playerplot:
    'На своей базе можно отмывать деньги, вскрывать груз, пополнять запасы и просто перевести дух.',
  'city-parking': 'Большая общественная парковка. Хорошее место, чтобы спрятаться от преследования.',
  'city-parking-east': 'Большая общественная парковка. Хорошее место, чтобы спрятаться от преследования.',
  characterplot: 'Чужая база. При должных навыках её можно ограбить.',
};

const KEY_WHY_RU = {
  'Optional: opens alarmed locks without setting off the alarm':
    'Необязательно: открывает замки с сигнализацией, не поднимая тревогу',
};

const PLACE_RU = {
  vault: 'хранилище',
  Gallery: 'Галерея',
  'Convenience Store': 'Мини-маркет',
  'Central Downtown': 'Центральный Даунтаун',
  'Northern Downtown': 'Северный Даунтаун',
  Downtown: 'Даунтаун',
  'Sunny Beach': 'Санни-Бич',
  'one of the Cottages': 'один из коттеджей',
  'Loraine Hills': 'Лорейн-Хиллз',
  'Electronics Store': 'Магазин электроники',
  'Equipment Store': 'Магазин снаряжения',
  'left hidden room': 'левая тайная комната',
  'right hidden room': 'правая тайная комната',
  'Gas Station': 'Заправка',
  'secret warehouse': 'секретный склад',
  'Grand Hotel': 'Гранд-отель',
  'Gun Shop': 'Оружейный магазин',
  'gold vault': 'золотое хранилище',
  Bank: 'Банк',
  Mansion: 'Особняк',
  'Café on the pier': 'Кафе на пирсе',
  Pharmacy: 'Аптека',
  'locked room': 'запертая комната',
  'Police Station': 'Полицейский участок',
  'one of the Hotels': 'один из отелей',
  'Reef Hotel': 'Отель Reef',
  Café: 'Кафе',
  'Seasons Hotel': 'Отель Seasons',
  'VIP room': 'VIP-комната',
  'Strip Club': 'Стрип-клуб',
  armory: 'оружейная',
};

function pluralRu(n, one, few, many) {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b === 1) return one;
  if (b >= 2 && b <= 4) return few;
  return many;
}

// «Keycard (vault, Gallery)» → «Ключ-карта (хранилище, Галерея)» и т.п.
function translateRefs(text) {
  let t = String(text || '').replace(/\(([^)]+)\)/g, (m, inner) => {
    const parts = inner.split(',').map(x => {
      const k = x.trim();
      return PLACE_RU[k] || PLACE_RU[k.toLowerCase()] || k;
    });
    return '(' + parts.join(', ') + ')';
  });
  t = t.replace(/^Safe Key\b/, 'Ключ от сейфа');
  t = t.replace(/^Room Key\b/, 'Ключ от комнаты');
  t = t.replace(/^Keycard\b/, 'Ключ-карта');
  t = t.replace(/^ID Card\b/, 'ID-карта');
  t = t.replace(/^Mini Drill\b/, 'Мини-бур');
  t = t.replace(/^Glass Cutter\b/, 'Стеклорез');
  t = t.replace(/^Lockpick\b/, 'Отмычка');
  t = t.replace(/^Jammer\b/, 'Джеммер');
  t = t.replace(/^Drill\b/, 'Бур');
  return t;
}

function translateTail(tail) {
  if (!tail) return '';
  const t = String(tail)
    .replace(/^break it open or lockpick$/, 'взломать или открыть отмычкой')
    .replace(/^Mini Drill, easy drill (\d+) s$/, 'мини-бур, лёгкое сверление $1 с')
    .replace(/^Mini Drill, hard drill (\d+) s$/, 'мини-бур, сложное сверление $1 с')
    .replace(/^Glass Cutter, 0 s$/, 'стеклорез, 0 с')
    .replace(/^Jammer, 0 s$/, 'джеммер, 0 с')
    .replace(
      /^hack in 5 s to turn the alarm off for a while, no item needed$/,
      'взлом за 5 с временно отключает сигнализацию, предмет не нужен',
    )
    .replace(/^Drill, 5 s to set up, then it opens after 60 s$/, 'бур, 5 с на установку, затем откроется через 60 с');
  return translateRefs(t);
}

// Строка «что внутри»: «3 safes: Mini Drill, easy drill 60 s» → «3 сейфа: мини-бур, лёгкое сверление 60 с».
function translateInside(text) {
  const raw = String(text || '').trim();
  if (/^Vault door:\s*/i.test(raw)) {
    return 'Дверь хранилища: ' + translateTail(raw.replace(/^Vault door:\s*/i, ''));
  }
  const m = raw.match(/^(\d+)\s+([^:]+?)(?::\s*(.*))?$/);
  if (!m) return translateRefs(raw);
  const n = Number(m[1]);
  const whatRaw = m[2].trim();
  const tail = m[3] || '';
  const rest = tail ? ': ' + translateTail(tail) : '';
  if (/^locked doors?$/i.test(whatRaw)) {
    return `${n} ${pluralRu(n, 'запертая дверь', 'запертые двери', 'запертых дверей')}${rest}`;
  }
  if (/^safes?$/i.test(whatRaw)) {
    return `${n} ${pluralRu(n, 'сейф', 'сейфа', 'сейфов')}${rest}`;
  }
  if (/^display cases?$/i.test(whatRaw)) {
    return `${n} ${pluralRu(n, 'витрина', 'витрины', 'витрин')}${rest}`;
  }
  if (/^unlocked cupboards? to search$/i.test(whatRaw)) {
    return `${n} ${pluralRu(n, 'незапертый шкаф', 'незапертых шкафа', 'незапертых шкафов')} на обыск`;
  }
  if (/^security panels?$/i.test(whatRaw)) {
    return `${n} ${pluralRu(n, 'панель сигнализации', 'панели сигнализации', 'панелей сигнализации')}${rest}`;
  }
  if (/^deposit box(es)?$/i.test(whatRaw)) {
    return `${n} ${pluralRu(n, 'банковская ячейка', 'банковские ячейки', 'банковских ячеек')}${rest}`;
  }
  return translateRefs(raw);
}

function translateBringItem(text) {
  return translateRefs(text);
}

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
  let owRu = {};
  try {
    owRu = loadWindowVar(path.join(src, 'js', 'i18n', 'ru.js'), 'RRI18N').ru || {};
  } catch (e) {
    console.warn('Не удалось загрузить js/i18n/ru.js:', e.message);
  }
  const untranslated = [];
  let ruDesc = 0;
  let ruInside = 0;
  let ruBring = 0;
  const locsRu = owLocations.map(l => {
    const descRu = owRu[l.desc] || LOC_DESC_RU[l.slug] || l.desc;
    if (descRu !== l.desc) ruDesc++;
    else untranslated.push('desc:' + l.slug);
    const inside = (l.inside || []).map(o => {
      const textRu = translateInside(o.text);
      if (textRu !== o.text) ruInside++;
      else untranslated.push('inside:' + l.slug + ':' + o.text);
      return Object.assign({}, o, { textRu });
    });
    const bring = (l.bring || []).map(b => {
      const itemRu = translateBringItem(b.item);
      const whyRu = owRu[b.why] || KEY_WHY_RU[b.why] || b.why;
      if (itemRu !== b.item) ruBring++;
      else untranslated.push('bring:' + l.slug + ':' + b.item);
      return Object.assign({}, b, { itemRu, whyRu });
    });
    return Object.assign({}, l, {
      nameRu: LOC_NAME_RU[l.slug] || l.name,
      typeRu: LOC_TYPE_RU[l.type] || l.type,
      descRu,
      inside,
      bring,
    });
  });
  const locs = {
    source: { name: 'RobRun Companion (Overwolf)', author: 'Overstudio', version: '1.2.1', url: 'https://www.overwolf.com/app/overstudio-robrun_companion' },
    note: 'Локации Лути-Бэй (RU/EN): что внутри (сейфы, двери, ящики), что взять с собой, лут, число сейфов, принадлежность к бизнесам клана. Карты — в src/renderer/assets/locations/*.svg.',
    count: locsRu.length,
    locations: locsRu,
  };
  fs.writeFileSync(path.join(ROOT, 'data', 'locations.json'), JSON.stringify(locs, null, 2), 'utf8');
  console.log(`Локаций сохранено: ${locsRu.length}; переводов: описаний ${ruDesc}, «внутри» ${ruInside}, «взять с собой» ${ruBring}`);
  if (untranslated.length) console.log('Без перевода:', JSON.stringify(untranslated));

  // ---- jail unlocks: что открывается в магазине поставок за накопленные годы ----
  try {
    const calcSrc = fs.readFileSync(path.join(src, 'js', 'calculators.js'), 'utf8');
    const m = calcSrc.match(/const UNLOCKS = \[([\s\S]*?)\];/);
    if (!m) throw new Error('в js/calculators.js не найден список UNLOCKS');
    const UNLOCK_RU = {
      'Steel Plate Legendary': 'Стальная пластина (легендарная)',
      'Police Radio Car Module': 'Полицейская рация в машину',
      'Laboratory Scales': 'Лабораторные весы',
      'Cargo Sheet': 'Cargo Sheet',
    };
    const catById = new Map((ours.items || []).map(x => [x.id, x]));
    const jailPath = path.join(ROOT, 'data', 'jail.json');
    const jail = JSON.parse(fs.readFileSync(jailPath, 'utf8'));
    jail.unlocksNote =
      'Что открывается в магазине поставок (Shipments) за накопленные годы. Список подтверждён игроками 9 декабря 2026 года (RobRun Companion, Overwolf).';
    jail.unlocksSource = { name: 'RobRun Companion (Overwolf)', author: 'Overstudio', version: '1.2.1', file: 'js/calculators.js' };
    jail.unlocks = [...m[1].matchAll(/\['([^']+)',\s*(\d+),\s*'([^']+)'\]/g)].map(x => {
      const item = catById.get(x[3]);
      const catRu = item && /[А-Яа-яЁё]/.test(item.nameRu || '') ? item.nameRu : '';
      return {
        name: x[1],
        nameRu: UNLOCK_RU[x[1]] || catRu || x[1],
        years: Number(x[2]),
        itemId: x[3],
        rarity: (item && item.rarity) || '',
        confirmed: true,
      };
    });
    fs.writeFileSync(jailPath, JSON.stringify(jail, null, 2) + '\n', 'utf8');
    console.log(`Открытий за срок сохранено: ${jail.unlocks.length}`);
  } catch (e) {
    console.warn('Не удалось прочитать открытия за срок из js/calculators.js:', e.message);
  }
}

main();
