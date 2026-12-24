/*
 * Intel-core: что показать в оверлее при наведении на ключ, предмет коллекции или предмет каталога.
 * Портировано из Overwolf RobRun Companion js/hover-info.js (1.2.1) и адаптировано под наши данные:
 *   - items.json        (каталог: owType, sell/buy, icon/iconOw, desc, rarity…)
 *   - locations.json    (bring / inside / loot / safes / doors / vault — английские поля как в Overwolf)
 *   - collections.json  (сеты и позиции коллекций; позиции привязаны к сету через setId)
 *
 * Модуль общий (UMD): в main подключается через require(), в браузере — window.RRIntel.
 * Ничего не знает про экран/мышь/окна: на вход текст, на выход — простые данные для отрисовки.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RRIntel = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ------------------------------------------------------------------ константы Overwolf */

  // Очки взлома USB на защищённом компьютере за ключом от запертой комнаты.
  // Ключи от сейфов открывают только сейф (без ПК) и здесь не перечислены.
  const USB_PTS = {
    vip_key_1: 2, // Grand Hotel (secret warehouse)
    vip_key_2: 2, // Police Station evidence room
    vip_key_3: 2, // Cottage / Drug House (locked room)
    vip_key_6: 2, // Art Gallery (vault)
    room_key_13: 2, // Strip Club (VIP room)
    room_key_1: 1, // Gun Shop: West
    room_key_2: 1, // Equipment Store: West
    room_key_3: 1, // Gun Shop: East
    room_key_4: 1, // Equipment Store: East
    room_key_5: 1, // Gas Station (left hidden room)
    room_key_6: 1, // Gas Station (right hidden room)
    room_key_7: 1, // Cottage (Loraine Hills)
    room_key_8: 1, // Pharmacy (Downtown)
    room_key_9: 1, // Pharmacy (Sunny Beach)
    room_key_10: 1, // Convenience Store (Downtown)
    room_key_11: 1, // Convenience Store (Sunny Beach)
    room_key_12: 1, // Reef Hotel
  };

  // Ключи, чей slug в locations.json совпадает с соседним ключом (данные Overwolf).
  const EXTRA_KEY_SLUG = {
    room_key_8: { slug: 'city-pharmacy-shop-east', door: 'Pharmacy, Downtown' },
    safe_key_10: { slug: 'city-pharmacy-shop-east', door: 'Pharmacy, Downtown' },
  };

  const KIND_BASES = [
    { re: /^vip_key_[45]$/, group: 'id_card', tag: 'ID CARD', ru: 'ID-карта', en: 'ID Card' },
    { re: /^vip_key_/, group: 'keycard', tag: 'KEYCARD', ru: 'Ключ-карта', en: 'Keycard' },
    { re: /^room_key_/, group: 'room_key', tag: 'ROOM KEY', ru: 'Ключ от комнаты', en: 'Room Key' },
    { re: /^safe_key_/, group: 'safe_key', tag: 'SAFE KEY', ru: 'Ключ от сейфа', en: 'Safe Key' },
  ];
  const DEFAULT_BASE = { group: 'key', tag: 'KEY', ru: 'Ключ', en: 'Key' };

  function baseOf(keyId) {
    return KIND_BASES.find(b => b.re.test(keyId || '')) || DEFAULT_BASE;
  }
  function kindTag(keyId) {
    return baseOf(keyId).tag;
  }

  // Некоторые здания объединяют несколько дверей. Каждую комнату считаем отдельно.
  const ROOM_INFO = {
    vip_key_2: {
      door: 'Evidence room',
      doorRu: 'Комната улик',
      loot: ['drugs_bricket_1'],
      tools: ['mini_drill_1'],
      // Совокупная оценка двух куч наличных по подсказке из игры.
      cashPiles: { count: 2, min: 110000, max: 200000 },
      nextKey: 'vip_key_4',
      nextNote: 'The armory requires an ID Card.',
      nextNoteRu: 'Оружейная открывается ID-картой.',
    },
    vip_key_4: {
      door: 'Armory',
      doorRu: 'Оружейная',
      tools: [],
      safes: 0,
      noEstimate: true,
      loot: ['lmg_m2', 'rc556_m3', 'flash_grenade_1', 'frag_grenade_1', 'gas_grenade_1', 'smoke_grenade_1'],
    },
    vip_key_5: {
      // Только золотая кладовая: 7 стопок по 9 слитков (robrunwiki.net/bank-vault).
      door: 'Gold vault',
      doorRu: 'Золотое хранилище',
      loot: ['gold_bar_1'],
      goldBars: 7 * 9,
      tools: [],
      safes: 0,
      boxes: 0,
      vault: false,
      nextKey: 'drill_1',
      nextNote: 'Open the main vault first.',
      nextNoteRu: 'Сначала откройте главное хранилище (нужен бур).',
    },
  };

  // Заправка в Даунтауне: две тайные комнаты и отдельный сейф под ключ.
  const GAS_ROOMS = {
    room_key_5: { drills: 1, cupboards: 3, loot: ['drugs_bricket_1', 'drugs_1'] },
    room_key_6: { drills: 2, cupboards: 1, loot: ['car_spare_parts_1', 'cash_1'] },
    safe_key_12: { drills: 0, cupboards: 0, loot: [] },
  };

  /* ------------------------------------------------------------------ состояние индексов */

  let cat = []; // каталог предметов
  let locs = []; // локации
  let cols = { sets: [], items: [] }; // коллекции
  let byId = new Map(); // catalog id -> item
  let bySlug = new Map(); // slug -> location
  let places = new Map(); // keyId -> [entry] (где ключ используется)
  let keysInfo = new Map(); // keyId -> { id, ru, en, base }
  let setById = new Map();
  let setItems = new Map(); // setId -> [collection item]
  let colItemById = new Map();
  let setsOf = new Map(); // collection item id -> [set]
  let setsByCatalog = new Map(); // catalog id -> [set]
  let lootIn = new Map(); // catalog id -> [{ slug, name, nameEn }]
  let targets = []; // цели для распознавания текста (алиасы)
  let ready = false;

  /* ------------------------------------------------------------------ утилиты */

  function normWords(s) {
    return String(s || '')
      .toLowerCase()
      .replace(/ё/g, 'е')
      .replace(/[^a-zа-я0-9]+/g, ' ')
      .trim()
      .split(/\s+/)
      .filter(Boolean);
  }

  function levenshtein(a, b) {
    const m = a.length;
    const n = b.length;
    if (!m) return n;
    if (!n) return m;
    let prev = new Array(n + 1);
    let cur = new Array(n + 1);
    for (let j = 0; j <= n; j++) prev[j] = j;
    for (let i = 1; i <= m; i++) {
      cur[0] = i;
      for (let j = 1; j <= n; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      }
      [prev, cur] = [cur, prev];
    }
    return prev[n];
  }

  function itemImg(it) {
    // у части предметов (напр. laptop_1..3) icon — не иконка, а картинка-скриншот; надёжнее iconOw
    return (it && (it.iconOw || it.icon || it.img)) || '';
  }

  function dispName(it) {
    if (!it) return '';
    if (it.nameRu && /[А-Яа-яЁё]/.test(it.nameRu)) return it.nameRu;
    return it.nameRu || it.nameEn || it.nameEnOw || it.id || '';
  }

  function sellOf(it) {
    return it ? Number(it.sell) || 0 : 0;
  }

  function fmtMoney(n) {
    return '$' + Math.round(Number(n) || 0).toLocaleString('en-US');
  }

  function uniq(arr) {
    return [...new Set(arr)];
  }

  function toIdSet(v) {
    if (!v) return new Set();
    if (v instanceof Set) return new Set([...v]);
    if (Array.isArray(v)) return new Set(v);
    if (typeof v === 'object') return new Set(Object.keys(v).filter(k => v[k]));
    return new Set();
  }

  /* ------------------------------------------------------------------ оценка и сбор места */

  function safeRange(l, count) {
    const hard = (l.inside || []).some(o => /hard drill|120 s/i.test(o.text || ''));
    return { count, min: count * (hard ? 105000 : 80000), max: count * (hard ? 155000 : 110000) };
  }

  function estimateHaul(l, keyId, bringTools, lootItems) {
    if (l.goldBars) {
      const gold = byId.get('gold_bar_1');
      const total = l.goldBars * sellOf(gold);
      return { min: total, max: total, cost: 0, netMin: total, netMax: total, costLabel: '', gold: true };
    }
    const isSafeKey = /^safe_key_/.test(keyId);
    const topSell = lootItems.length ? sellOf(lootItems[0]) : 0;
    const medSell = lootItems.length >= 3 ? sellOf(lootItems[2]) : topSell;
    let min = 0;
    let max = 0;

    if (isSafeKey) {
      // Ключ от сейфа открывает один сейф напрямую — бур для него не нужен.
      min = Math.max(25000, Math.round((topSell * 0.8 + medSell * 1.4) / 5000) * 5000);
      max = Math.max(min + 20000, Math.round((topSell * 1.5 + medSell * 2.2) / 5000) * 5000);
    } else {
      const miniDrills = bringTools.find(x => x.id === 'mini_drill_1');
      const nMini = miniDrills ? miniDrills.n : 0;
      const hasVault = !!l.vault;
      const hasGlass = bringTools.some(x => x.id === 'glass_cutter_1');
      const hasJammer = bringTools.some(x => x.id === 'auto_flipper_1');

      if (nMini > 0) {
        const safes = safeRange(l, nMini);
        min += safes.min;
        max += safes.max;
      }
      if (hasVault) {
        min += 420000;
        max += 680000;
      }
      if (hasGlass) {
        min += 140000;
        max += 240000;
      }
      if (hasJammer) {
        min += 200000;
        max += 360000;
      }
      if (l.cashPiles) {
        min += l.cashPiles.min;
        max += l.cashPiles.max;
      } else {
        const looseMin = Math.max(40000, Math.round((topSell * 1.2 + 35000) / 5000) * 5000);
        const looseMax = Math.max(looseMin + 35000, Math.round((topSell * 2.0 + 65000) / 5000) * 5000);
        min += looseMin;
        max += looseMax;
      }
    }

    // Округление до $5k (или до $2k для маленьких сейфов).
    const step = min >= 100000 ? 5000 : 2000;
    min = Math.round(min / step) * step;
    max = Math.round(max / step) * step;
    if (max <= min) max = min + step * 2;

    // Стоимость обязательных инструментов (буры, стеклорез, джеммер; без отмычек и USB).
    let toolCost = 0;
    const costParts = [];
    for (const b of bringTools) {
      if (b.opt || b.id === 'usb_1_cumulative') continue;
      const item = byId.get(b.id);
      const unit = item && item.buy ? Number(item.buy) : 0;
      if (unit > 0) {
        toolCost += unit * b.n;
        costParts.push((b.n > 1 ? b.n + ' ' : '') + b.name);
      }
    }
    return {
      min,
      max,
      cost: toolCost,
      netMin: Math.max(0, min - toolCost),
      netMax: Math.max(0, max - toolCost),
      costLabel: costParts.join(' + '),
    };
  }

  function keyLocation(l, keyId) {
    const room = GAS_ROOMS[keyId];
    if (l.slug !== 'city-gas-station' || !room) return l;
    const key = (l.bring || []).find(x => x.id === keyId);
    if (!key) return l;
    const { drills, cupboards, loot } = room;
    const bring = [key];
    const inside = (l.inside || []).filter(o => String(o.text || '').includes(key.item));
    if (drills) {
      const drill = (l.bring || []).find(x => x.id === 'mini_drill_1');
      const safe = (l.inside || []).find(o => /mini drill/i.test(o.text || ''));
      if (drill) bring.push({ ...drill, count: drills });
      if (safe) inside.push({ ...safe, text: safe.text.replace(/^\d+ safes?/, drills + (drills === 1 ? ' safe' : ' safes')) });
      inside.push({ text: cupboards + ' unlocked cupboard' + (cupboards === 1 ? '' : 's') + ' to search', alarmed: false });
    }
    return { ...l, bring, inside, loot, safes: drills || 1, doors: drills ? 1 : 0 };
  }

  const DOOR_RU = [
    [/left hidden room/gi, 'левая тайная комната'],
    [/right hidden room/gi, 'правая тайная комната'],
    [/gold vault/gi, 'золотое хранилище'],
    [/evidence room/gi, 'комната улик'],
    [/armory/gi, 'оружейная'],
    [/vip room/gi, 'VIP-комната'],
    [/hidden room/gi, 'тайная комната'],
    [/locked room/gi, 'запертая комната'],
    [/vault/gi, 'хранилище'],
    [/central downtown/gi, 'Центральный Даунтаун'],
    [/northern downtown/gi, 'Северный Даунтаун'],
    [/downtown/gi, 'Даунтаун'],
    [/sunny beach/gi, 'Санни-Бич'],
    [/loraine hills/gi, 'Лорейн-Хиллз'],
    [/strip club/gi, 'Стрип-клуб'],
    [/gallery/gi, 'Галерея'],
    [/police station/gi, 'Полицейский участок'],
    [/bank/gi, 'Банк'],
    [/pharmacy/gi, 'Аптека'],
  ];

  function doorRuOf(door) {
    let s = String(door || '');
    if (!s) return '';
    for (const [re, ru] of DOOR_RU) s = s.replace(re, ru);
    return s;
  }

  function makeEntry(l, keyId, rawLabel, doorOverride) {
    l = keyLocation(l, keyId);
    const room = ROOM_INFO[keyId];
    if (room) {
      l = { ...l, ...room, type: '', doors: 1, bring: (l.bring || []).filter(x => room.tools.includes(x.id)) };
      doorOverride = room.door;
    }
    const loot = (l.loot || [])
      .map(id => byId.get(id))
      .filter(Boolean)
      .sort((a, b) => sellOf(b) - sellOf(a));
    const isSafeKey = /^safe_key_/.test(keyId);
    let door = doorOverride || (String(rawLabel || '').match(/\(([^)]+)\)/) || [])[1] || '';
    if (door && l.name) {
      const escaped = l.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      door = door
        .split(',')
        .map(x => x.trim())
        .filter(x => x && !/^one of the /i.test(x) && !new RegExp('^' + escaped + '$', 'i').test(x))
        .join(', ');
    }
    if (door) door = door.charAt(0).toUpperCase() + door.slice(1);
    const doorRu = room && room.doorRu ? room.doorRu : doorRuOf(door);

    // Что взять с собой: буры, стеклорез, джеммер, USB-взломщик, необязательные отмычки.
    // Ключ от сейфа открывает сейф напрямую — буры и инструменты для других сейфов не нужны.
    const bring = [];
    for (const x of l.bring || []) {
      const xit = byId.get(x.id);
      if (!xit || xit.owType === 'Key') continue;
      if (isSafeKey && ['mini_drill_1', 'drill_1', 'glass_cutter_1', 'auto_flipper_1'].includes(x.id)) continue;
      const drillMatch = x.id === 'mini_drill_1' ? (l.inside || []).find(o => /mini drill/i.test(o.text || '')) : null;
      const secMatch = drillMatch && String(drillMatch.text || '').match(/(\d+)\s*s\b/);
      const time = secMatch ? secMatch[1] + ' с' : x.id === 'drill_1' ? '60 с' : '';
      bring.push({
        id: x.id,
        n: Number(x.count) || 1,
        opt: !!x.optional,
        name: dispName(xit),
        nameEn: xit.nameEn || xit.nameRu || '',
        img: itemImg(xit),
        buy: Number(xit.buy) || 0,
        time,
        kind: x.id === 'mini_drill_1' || x.id === 'drill_1' ? 'drill' : x.id === 'lockpick_1' ? 'lockpick' : 'tool',
      });
    }
    const usb = USB_PTS[keyId] || 0;
    if (usb > 0) {
      const uit = byId.get('usb_1_cumulative');
      bring.push({
        id: 'usb_1_cumulative',
        n: 1,
        opt: false,
        usb,
        name: uit ? dispName(uit) : 'USB-взломщик',
        nameEn: 'USB Hacking Tool',
        img: itemImg(uit),
        buy: (uit && Number(uit.buy)) || 50000,
        time: '',
        kind: 'usb',
      });
    }
    // Порядок: буры -> спец-инструменты -> USB -> отмычки.
    const ord = { drill: 0, tool: 1, usb: 2, lockpick: 3 };
    bring.sort((a, b) => (ord[a.kind] ?? 9) - (ord[b.kind] ?? 9));

    // Короткие пункты «что внутри».
    const bullets = [];
    const miniB = bring.find(b => b.id === 'mini_drill_1');
    const safeLoot = miniB ? safeRange(l, miniB.n) : null;
    if (!isSafeKey && l.vault) {
      bullets.push('Дверь хранилища банка' + (l.boxes ? ` + ${l.boxes} банковских ячеек` : '') + ' — нужен бур');
    }
    if (bring.some(b => b.id === 'glass_cutter_1')) bullets.push('Витрина с экспонатом (стеклорез)');
    if (bring.some(b => b.id === 'auto_flipper_1')) bullets.push('Витрина с экспонатом (джеммер)');
    if (isSafeKey) bullets.push('1 сейф под ключ (открывается напрямую, без бура)');
    if (loot.some(i => i.id === 'cash_1')) bullets.push('Куча наличных и ценный лут');
    if (loot.some(i => /drugs|bricket|contraband/i.test(i.id))) bullets.push('Контрабанда / наркотики');
    if (usb > 0) bullets.push(`Взлом ПК: +${usb} ${usb > 1 ? 'очка' : 'очко'} (USB-флешка)`);

    const haul = l.noEstimate ? null : estimateHaul(l, keyId, bring, loot);
    const nkId = l.nextKey || '';
    const nkKey = nkId ? keysInfo.get(nkId) : null;
    const nkCat = nkId ? byId.get(nkId) : null;
    return {
      slug: l.slug || '',
      location: l.nameRu || l.name || '',
      locationEn: l.name || '',
      type: l.typeRu || l.type || '',
      door,
      doorRu,
      usb,
      haul,
      safeLoot,
      goldBars: l.goldBars || 0,
      cashPiles: l.cashPiles || null,
      nextKey: nkId,
      nextKeyName: nkKey ? nkKey.ru : nkCat ? dispName(nkCat) : nkId,
      nextKeyEn: nkKey ? nkKey.en : nkCat ? nkCat.nameEn || '' : '',
      nextNote: l.nextNote || '',
      nextNoteRu: l.nextNoteRu || l.nextNote || '',
      best: loot.length ? sellOf(loot[0]) : 0,
      loot: loot.slice(0, 6).map(i => ({
        id: i.id,
        name: dispName(i),
        nameEn: i.nameEn || '',
        r: i.rarityNum || i.owRarity || 1,
        rarity: i.rarity || '',
        color: i.rarityColor || '#ff9f1c',
        sell: sellOf(i),
        img: itemImg(i),
      })),
      more: Math.max(0, loot.length - 6),
      bring,
      bullets,
      safes: l.safes || 0,
      doors: l.doors || 0,
      vault: !!l.vault,
    };
  }

  function enrichPlace(entry, keyId) {
    const ki = keysInfo.get(keyId);
    return {
      ...entry,
      keyId,
      keyName: ki ? ki.ru : keyId,
      keyNameEn: ki ? ki.en : keyId,
    };
  }

  /* ------------------------------------------------------------------ индексация */

  function addPlace(keyId, entry) {
    if (!places.has(keyId)) places.set(keyId, []);
    places.get(keyId).push(entry);
  }

  function itemKeys(ci) {
    const out = [];
    if (ci.catalogId) out.push('c:' + ci.catalogId);
    const n = String(ci.name || '').trim().toLowerCase();
    if (n) out.push('n:' + n);
    return out;
  }

  function colImg(ci) {
    if (!ci) return '';
    if (ci.img) return ci.img;
    const it = ci.catalogId ? byId.get(ci.catalogId) : null;
    return itemImg(it);
  }

  function build(data) {
    data = data || {};
    cat = Array.isArray(data.items) ? data.items : [];
    locs = Array.isArray(data.locations) ? data.locations : [];
    cols = data.collections && typeof data.collections === 'object' ? data.collections : { sets: [], items: [] };
    byId = new Map(cat.map(i => [i.id, i]));
    bySlug = new Map(locs.map(l => [l.slug, l]));
    places = new Map();
    keysInfo = new Map();
    lootIn = new Map();

    // 1) Ключи и их места: из bring локаций, как в Overwolf.
    for (const l of locs) {
      for (const b of l.bring || []) {
        const it = byId.get(b.id);
        if (!it || it.owType !== 'Key') continue;
        if (!keysInfo.has(b.id)) {
          keysInfo.set(b.id, {
            id: b.id,
            ru: b.itemRu || b.item || it.nameRu || it.nameEn || b.id,
            en: b.item || it.nameEn || it.nameRu || b.id,
            base: baseOf(b.id),
          });
        }
        addPlace(b.id, makeEntry(l, b.id, b.item));
      }
      for (const lid of l.loot || []) {
        if (!lootIn.has(lid)) lootIn.set(lid, []);
        if (!lootIn.get(lid).some(x => x.slug === l.slug)) {
          lootIn.get(lid).push({ slug: l.slug, name: l.nameRu || l.name || l.slug, nameEn: l.name || '' });
        }
      }
    }

    // 2) Ключи каталога, не попавшие в bring (например, Code Tablet / Deposit Box Keys).
    for (const it of cat) {
      if (it.owType !== 'Key' || keysInfo.has(it.id)) continue;
      keysInfo.set(it.id, {
        id: it.id,
        ru: it.nameRu || it.nameEn || it.id,
        en: it.nameEn || it.nameRu || it.id,
        base: baseOf(it.id),
      });
    }

    // 3) Дублирующиеся slug'и (Pharmacy) — как в hover-info.js.
    for (const [keyId, info] of Object.entries(EXTRA_KEY_SLUG)) {
      if (places.has(keyId)) continue;
      const l = bySlug.get(info.slug);
      if (l) addPlace(keyId, makeEntry(l, keyId, '', info.door));
    }
    for (const list of places.values()) {
      list.sort((a, b) => ((b.haul ? b.haul.max : b.best) || 0) - ((a.haul ? a.haul.max : a.best) || 0));
    }

    // 4) Коллекции: сеты и позиции (в наших данных связь через item.setId).
    setById = new Map((cols.sets || []).map(s => [s.id, s]));
    colItemById = new Map((cols.items || []).map(i => [i.id, i]));
    setItems = new Map();
    for (const s of cols.sets || []) setItems.set(s.id, []);
    for (const ci of cols.items || []) {
      if (!setItems.has(ci.setId)) setItems.set(ci.setId, []);
      setItems.get(ci.setId).push(ci);
    }
    const setsByKey = new Map();
    const sbcSets = new Map();
    for (const ci of cols.items || []) {
      const s = setById.get(ci.setId);
      if (!s) continue;
      for (const k of itemKeys(ci)) {
        if (!setsByKey.has(k)) setsByKey.set(k, new Set());
        setsByKey.get(k).add(s.id);
      }
      if (ci.catalogId) {
        if (!sbcSets.has(ci.catalogId)) sbcSets.set(ci.catalogId, new Set());
        sbcSets.get(ci.catalogId).add(s.id);
      }
    }
    setsOf = new Map();
    for (const ci of cols.items || []) {
      const ids = new Set();
      for (const k of itemKeys(ci)) for (const sid of setsByKey.get(k) || []) ids.add(sid);
      setsOf.set(ci.id, [...ids].map(sid => setById.get(sid)).filter(Boolean));
    }
    // setsByCatalog: обычный Map catalogId -> [set]
    setsByCatalog = new Map();
    for (const [cid, setIds] of sbcSets) setsByCatalog.set(cid, [...setIds].map(id => setById.get(id)).filter(Boolean));

    // 5) Цели для распознавания текста: ключи (полные названия + общие), позиции коллекций, каталог.
    targets = [];
    const addTarget = (id, kind, group, aliases) => {
      const seen = new Set();
      for (const a of aliases) {
        const text = typeof a === 'string' ? a : a && a.text;
        const generic = typeof a === 'object' && a ? !!a.generic : false;
        const norm = normWords(text).join(' ');
        if (!norm || norm.replace(/ /g, '').length < 4) continue;
        const nk = norm + '|' + (generic ? 'g' : 's');
        if (seen.has(nk)) continue;
        seen.add(nk);
        targets.push({
          id,
          kind,
          group: group || '',
          alias: String(text),
          norm,
          generic,
          weight: norm.replace(/ /g, '').length,
          words: norm.split(' ').length,
        });
      }
    };

    for (const [id, ki] of keysInfo) {
      const it = byId.get(id);
      const hasPlaces = places.has(id);
      const names = new Set([ki.ru, ki.en]);
      if (it) {
        // Для ключей с местами общие каталожные названия («Room Key», «Safe Key») — только
        // generic-алиасы (карточка-группа); конкретными считаем полные названия с уточнением.
        const isGenericCat = s => {
          const n = String(s || '').trim();
          return hasPlaces && n && !n.includes('(');
        };
        for (const n of [it.nameRu, it.nameEn, it.nameEnOw]) {
          if (n && !isGenericCat(n)) names.add(n);
        }
      }
      const aliases = [...names].filter(Boolean).map(text => ({ text, generic: false }));
      if (hasPlaces) {
        aliases.push({ text: ki.base.en, generic: true }, { text: ki.base.ru, generic: true });
      }
      addTarget(id, 'key', ki.base.group, aliases);
    }

    const coveredCatalog = new Set();
    for (const ci of cols.items || []) {
      if (ci.catalogId) coveredCatalog.add(ci.catalogId);
      if (ci.name) coveredCatalog.add('n:' + ci.name.trim().toLowerCase());
      if (ci.nameEn) coveredCatalog.add('e:' + ci.nameEn.trim().toLowerCase());
      addTarget(ci.id, 'setitem', '', [ci.name, ci.nameEn].filter(Boolean));
    }
    for (const it of cat) {
      if (it.owType === 'Key') continue;
      const n = 'n:' + String(it.nameRu || '').trim().toLowerCase();
      const e = 'e:' + String(it.nameEn || '').trim().toLowerCase();
      if (coveredCatalog.has(it.id) || coveredCatalog.has(n) || coveredCatalog.has(e)) continue;
      addTarget(it.id, 'item', '', [it.nameRu, it.nameEn, it.nameEnOw].filter(Boolean));
    }
    ready = true;
  }

  function ensure(data) {
    if (!ready) build(data);
  }

  /* ------------------------------------------------------------------ распознавание текста */

  const MISS = []; // пустой массив-константа (не мутируем)

  /**
   * Ищет в тексте (OCR-вывод вокруг курсора) названия ключей, предметов коллекций и каталога.
   * Возвращает совпадения, отсортированные по уверенности:
   *   { id, kind: 'key'|'setitem'|'item', group, alias, generic, score }
   * Конкретные названия важнее общих («Room Key» без уточнения в скобках).
   */
  function matchText(text, opts) {
    if (opts && opts.data) build(opts.data);
    else ensure();
    const tw = normWords(text);
    if (!tw.length) return [];
    const joined = ' ' + tw.join(' ') + ' ';
    const out = [];

    for (const t of targets) {
      let best = 0;
      if (joined.includes(' ' + t.norm + ' ')) {
        best = 1;
      } else if (t.weight >= 10) {
        const aw = t.words;
        const lens = [aw];
        if (aw >= 2) lens.push(aw - 1, aw + 1);
        const need = t.weight >= 20 ? 0.82 : 0.86;
        for (const L of lens) {
          if (L < 1) continue;
          for (let i = 0; i + L <= tw.length; i++) {
            const cand = tw.slice(i, i + L).join(' ');
            if (Math.abs(cand.length - t.norm.length) > Math.max(4, t.norm.length * 0.22)) continue;
            const sim = 1 - levenshtein(cand, t.norm) / Math.max(cand.length, t.norm.length);
            if (sim >= need && sim > best) best = sim;
          }
        }
      }
      if (best > 0) {
        out.push({
          id: t.id,
          kind: t.kind,
          group: t.group,
          alias: t.alias,
          norm: t.norm,
          words: t.words,
          generic: t.generic,
          score: Number(best.toFixed(3)),
        });
      }
    }

    // Один лучший алиас на цель: конкретный важнее общего.
    const byTarget = new Map();
    for (const m of out) {
      const prev = byTarget.get(m.id);
      const rank = x => x.score + (x.generic ? 0 : 0.03);
      if (!prev || rank(m) > rank(prev)) byTarget.set(m.id, m);
    }
    const list = [...byTarget.values()];
    const specific = list.filter(m => !m.generic && m.kind !== 'none').sort((a, b) => b.score - a.score);
    const generics = list.filter(m => m.generic && m.kind === 'key').sort((a, b) => b.score - a.score);
    if (specific.length) {
      // Короткое имя предмета («Safe» = «Сейф») внутри общего названия ключа
      // («Safe Key») не должно перебивать карточку-группу ключей.
      const top = specific[0];
      if (top.kind !== 'key') {
        const cover = generics.find(
          g =>
            g.score >= top.score - 0.001 &&
            g.words >= top.words &&
            (' ' + g.norm + ' ').includes(' ' + top.norm + ' '),
        );
        if (cover) return [cover, ...generics.filter(g => g !== cover)];
      }
      return specific;
    }
    // Только общие названия ключей — сгруппируем их в карточку «где использовать».
    return generics;
  }

  /* ------------------------------------------------------------------ карточки */

  function keyCard(id, opts) {
    const it = byId.get(id) || null;
    const ki = keysInfo.get(id) || {
      id,
      ru: it ? dispName(it) : id,
      en: it ? it.nameEn || it.nameRu || id : id,
      base: baseOf(id),
    };
    const base = ki.base;
    const list = places.get(id) || [];
    const p = list[0] ? enrichPlace(list[0], id) : null;
    const twins = ((opts && opts.twins) || [])
      .filter(t => t !== id)
      .map(t => (keysInfo.get(t) ? keysInfo.get(t).ru : t))
      .slice(0, 4);
    return {
      kind: 'key',
      tag: base.tag,
      tagRu: base.ru,
      id,
      keyId: id,
      name: ki.ru,
      nameEn: ki.en,
      rarity: it ? it.rarity || '' : '',
      color: (it && it.rarityColor) || '#ff9f1c',
      r: it ? it.rarityNum || it.owRarity || 1 : 1,
      sell: it && it.sell != null ? Number(it.sell) : 0,
      buy: it && it.buy != null ? Number(it.buy) : 0,
      img: itemImg(it),
      desc: it ? it.desc || '' : '',
      descRu: it ? it.descRu || '' : '',
      place: p,
      places: list.map((e, i) => (i === 0 ? p : enrichPlace(e, id))),
      also: uniq(list.slice(1).map(e => e.location)).filter(n => !p || n !== p.location),
      twins,
      foundIn: lootIn.get(id) || [],
    };
  }

  function setCard(id, opts, ownedSet) {
    const ci = colItemById.get(id);
    const ciSets = setsOf.get(id) || [];
    const have = s => (setItems.get(s.id) || []).filter(i => ownedSet.has(i.id)).length;
    const totalOf = s => (setItems.get(s.id) || []).length || 1;
    ciSets.sort(
      (x, y) =>
        have(y) / totalOf(y) - have(x) / totalOf(x) || (Number(y.payout) || 0) - (Number(x.payout) || 0),
    );
    const s = ciSets[0];
    if (!ci || !s) return null;
    const its = setItems.get(s.id) || [];
    const catIt = ci.catalogId ? byId.get(ci.catalogId) : byId.get(ci.id) || null;
    const others = ciSets.slice(1).map(x => ({
      id: x.id,
      name: x.name,
      color: x.color || '#ff9f1c',
      payout: Number(x.payout) || 0,
      have: have(x),
      total: (setItems.get(x.id) || []).length,
    }));
    return {
      kind: 'set',
      id,
      name: ci.name,
      nameEn: ci.nameEn || '',
      rarity: ci.rarity || (catIt && catIt.rarity) || '',
      color: ci.rarityColor || (catIt && catIt.rarityColor) || s.color || '#ff9f1c',
      r: ci.owRarity || (catIt && catIt.rarityNum) || 1,
      price: Number(ci.price) || 0,
      sell: catIt && catIt.sell != null ? Number(catIt.sell) : null,
      buy: catIt && catIt.buy != null ? Number(catIt.buy) : null,
      img: colImg(ci),
      desc: ci.desc || (catIt && catIt.desc) || '',
      descRu: (catIt && catIt.descRu) || '',
      catalogId: ci.catalogId || '',
      set: {
        id: s.id,
        name: s.name,
        category: s.category || '',
        color: s.color || '#ff9f1c',
        payout: Number(s.payout) || 0,
        r: s.rarityNum || 0,
        have: have(s),
        total: its.length,
        items: its.map(i => ({
          id: i.id,
          name: i.name,
          nameEn: i.nameEn || '',
          n: Number(i.qty) || 1,
          price: Number(i.price) || 0,
          r: i.owRarity || 1,
          color: i.rarityColor || '',
          img: colImg(i),
          on: ownedSet.has(i.id),
          me: i.id === id,
        })),
      },
      otherSets: others,
      foundIn: catIt ? lootIn.get(catIt.id) || [] : [],
    };
  }

  function itemCard(it, opts) {
    const ki = it.owType === 'Key' ? keysInfo.get(it.id) : null;
    const base = ki ? ki.base : null;
    const inSets = (setsByCatalog.get(it.id) || []).map(s => ({
      id: s.id,
      name: s.name,
      color: s.color || '#ff9f1c',
      payout: Number(s.payout) || 0,
    }));
    return {
      kind: 'item',
      id: it.id,
      keyNoDoor: it.owType === 'Key',
      tag: base ? base.tag : '',
      tagRu: base ? base.ru : '',
      name: ki ? ki.ru : dispName(it),
      nameEn: it.nameEn || it.nameEnOw || '',
      rarity: it.rarity || '',
      color: it.rarityColor || '#ff9f1c',
      r: it.rarityNum || it.owRarity || 1,
      category: it.category || '',
      owType: it.owType || '',
      sell: it.sell != null ? Number(it.sell) : 0,
      buy: it.buy != null ? Number(it.buy) : null,
      priceAvg: Number(it.priceAvg) || 0,
      unlock: it.unlock != null ? Number(it.unlock) : null,
      img: itemImg(it),
      desc: it.desc || '',
      descRu: it.descRu || '',
      weapon: it.weapon || null,
      foundIn: lootIn.get(it.id) || [],
      inSets,
      note: it.owType === 'Key' ? 'Этот предмет с типом «ключ» не открывает дверь — его можно продать или обменять.' : '',
    };
  }

  function groupCard(group, ids) {
    const base = KIND_BASES.find(b => b.group === group) || { group, tag: 'KEY', ru: 'Ключ', en: 'Key' };
    const rows = [];
    let count = 0;
    let rep = null;
    for (const id of ids) {
      const list = places.get(id) || [];
      const it = byId.get(id);
      if (!list.length) continue;
      count++;
      if (!rep) rep = it;
      for (const e of list) rows.push(enrichPlace(e, id));
    }
    rows.sort((a, b) => ((b.haul ? b.haul.max : b.best) || 0) - ((a.haul ? a.haul.max : a.best) || 0));
    return {
      kind: 'keygroup',
      group,
      tag: base.tag,
      tagRu: base.ru,
      title: base.ru,
      titleEn: base.en,
      img: itemImg(rep),
      count,
      rows,
      note: 'Наведи на конкретный ключ — покажу, что внутри и что взять.',
    };
  }

  /**
   * Карточка по id цели (ключ каталога, позиция коллекции или предмет каталога).
   * opts.found / opts.owned: Set|массив|объект отмеченных предметов коллекции («есть»).
   * opts.twins: массив id других ключей, тоже найденных в тексте.
   * opts.data: { items, locations, collections } — пересобрать индексы под актуальные данные.
   */
  function card(id, opts) {
    opts = opts || {};
    if (opts.data) build(opts.data);
    else ensure();
    if (!id) return null;
    const ownedSet = toIdSet(opts.found || opts.owned);
    if (places.has(id) && keysInfo.has(id)) return keyCard(id, opts);
    if (colItemById.has(id) && setsOf.has(id)) return setCard(id, opts, ownedSet);
    const it = byId.get(id);
    if (it) return itemCard(it, opts);
    const ci = colItemById.get(id);
    if (ci && ci.catalogId) {
      const catIt = byId.get(ci.catalogId);
      if (catIt) return itemCard(catIt, opts);
    }
    return null;
  }

  /**
   * Главная точка входа для оверлея при наведении: текст с экрана -> карточка или null.
   */
  function resolve(text, opts) {
    opts = opts || {};
    const ms = matchText(text, opts.data ? { data: opts.data } : undefined);
    if (!ms.length) return null;
    const top = ms[0];
    if (top.generic) {
      const ids = uniq(ms.filter(m => m.group === top.group && m.kind === 'key').map(m => m.id));
      return groupCard(top.group, ids);
    }
    const twins = ms
      .filter(m => m.id !== top.id && m.kind === top.kind && m.score >= top.score - 0.04)
      .map(m => m.id);
    return card(top.id, { ...opts, twins });
  }

  const api = {
    version: 1,
    USB_PTS,
    EXTRA_KEY_SLUG,
    ROOM_INFO,
    GAS_ROOMS,
    normWords,
    matchText,
    resolve,
    card,
    keyCard,
    estimateHaul,
    keyLocation,
    placesOf: id => places.get(id) || MISS,
    keysInfo: () => keysInfo,
    build,
    fmtMoney,
  };
  return api;
});
