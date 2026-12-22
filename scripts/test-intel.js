'use strict';
// Проверка движка подсказок при наведении (порт hover-info.js из RobRun Companion 1.2.1).
// Карточки ключей, групп ключей, предметов коллекций и каталога на реальных данных data/*.json.
const assert = require('assert');
const path = require('path');

const I = require('../src/renderer/intel-core');
const { itemFields } = require('../src/main/scanner');

const root = path.join(__dirname, '..');
const data = {
  items: require(path.join(root, 'data/items.json')).items,
  locations: require(path.join(root, 'data/locations.json')).locations,
  collections: require(path.join(root, 'data/collections.json')),
};

let passed = 0;
function check(name, fn) {
  try {
    fn();
    passed++;
    console.log('  ok  ' + name);
  } catch (err) {
    console.error('FAIL  ' + name);
    throw err;
  }
}

const res = (text, opts) => I.resolve(text, { data, ...(opts || {}) });

console.log('intel-core:');

check('ключ из тайной комнаты Заправки: место, хаул, лут, инструменты', () => {
  const c = res('Room Key (left hidden room, Gas Station, Downtown)');
  assert.ok(c, 'карточка найдена');
  assert.strictEqual(c.kind, 'key');
  assert.strictEqual(c.id, 'room_key_5');
  assert.strictEqual(c.tag, 'ROOM KEY');
  assert.ok(c.img, 'иконка ключа есть');
  assert.ok(/Заправка/.test(c.place.location));
  assert.ok(/левая тайная комната/.test(c.place.doorRu));
  assert.deepStrictEqual(
    { min: c.place.haul.min, max: c.place.haul.max, netMin: c.place.haul.netMin, netMax: c.place.haul.netMax, cost: c.place.haul.cost },
    { min: 120000, max: 185000, netMin: 102000, netMax: 167000, cost: 18000 },
  );
  assert.strictEqual(c.place.usb, 1);
  assert.ok(c.place.safeLoot && c.place.safeLoot.count === 1 && c.place.safeLoot.min === 80000 && c.place.safeLoot.max === 110000);
  const drill = c.place.bring.find(b => b.id === 'mini_drill_1');
  assert.ok(drill && drill.n === 1 && drill.time === '60 с' && drill.img, 'мини-бур с временем и иконкой');
  assert.ok(c.place.bring.some(b => b.usb === 1 && b.img), 'USB-взломщик с иконкой');
  assert.ok(c.place.loot.length >= 2 && c.place.loot.every(l => l.img && l.sell > 0), 'лут с иконками и ценами');
  assert.ok(c.place.bullets.some(b => /USB/.test(b) && /\+1 очко/.test(b)));
  assert.strictEqual(c.sell, 2700);
  assert.strictEqual(c.buy, 27000);
});

check('OCR с ошибкой в локации всё равно находит ключ', () => {
  const c = res('Room Key (left hidden room, Gas Station, Downt0wn)');
  assert.ok(c);
  assert.strictEqual(c.kind, 'key');
  assert.strictEqual(c.id, 'room_key_5');
});

check('ID-карта: оружейная без оценки и золотая кладовая банка (63 слитка)', () => {
  const armory = res('ID Card (armory, Police Station)');
  assert.ok(armory);
  assert.strictEqual(armory.id, 'vip_key_4');
  assert.strictEqual(armory.place.doorRu, 'Оружейная');
  assert.strictEqual(armory.place.haul, null, 'оружейная без оценки хаула');
  assert.ok(armory.place.loot.length >= 4 && armory.place.loot.every(l => l.img));

  const vault = res('ID Card (gold vault, Bank)');
  assert.ok(vault);
  assert.strictEqual(vault.id, 'vip_key_5');
  assert.strictEqual(vault.place.haul.min, 3276000);
  assert.strictEqual(vault.place.haul.max, 3276000);
  assert.strictEqual(vault.place.haul.cost, 0);
  assert.strictEqual(vault.place.nextKeyName, 'Бур');
  assert.ok(/хранилище/i.test(vault.place.nextNoteRu));
  assert.ok(vault.place.loot.some(l => l.id === 'gold_bar_1' && l.sell === 52000 && l.img));
});

check('комната улик: наличка, следующая ID-карта и подсказка про оружейную', () => {
  const c = res('Keycard (locked room, Police Station)');
  assert.ok(c);
  assert.strictEqual(c.id, 'vip_key_2');
  assert.strictEqual(c.place.doorRu, 'Комната улик');
  assert.strictEqual(c.place.haul.min, 350000);
  assert.strictEqual(c.place.haul.max, 530000);
  assert.strictEqual(c.place.nextKey, 'vip_key_4');
  assert.ok(/Оружейная/.test(c.place.nextNoteRu));
  assert.ok(/ID/.test(c.place.nextKeyName));
  assert.ok(c.place.bullets.some(b => /\+2 очка/.test(b)));
});

check('галерея: стеклорез в инструментах и булеты', () => {
  const c = res('Keycard (vault, Gallery)');
  assert.ok(c);
  assert.strictEqual(c.id, 'vip_key_6');
  assert.ok(c.place.bring.some(b => b.id === 'glass_cutter_1' && b.img));
  assert.ok(c.place.bullets.some(b => /стеклорез/i.test(b)));
  assert.ok(c.place.haul && c.place.haul.min === 995000 && c.place.haul.max === 1625000);
});

check('ключ от сейфа открывает сейф напрямую — без бура и оценки инструментов', () => {
  const c = res('Safe Key (Gas Station, Downtown)');
  assert.ok(c);
  assert.strictEqual(c.id, 'safe_key_12');
  assert.strictEqual(c.place.haul.min, 26000);
  assert.strictEqual(c.place.haul.max, 46000);
  assert.strictEqual(c.place.haul.cost, 0);
  assert.ok(!c.place.bring.some(b => b.kind === 'drill'));
  assert.ok(c.place.bullets.some(b => /сейф/i.test(b)));
});

check('ключи-дубли аптек из EXTRA_KEY_SLUG (room_key_8 / safe_key_10)', () => {
  const r = res('Room Key (Pharmacy, Downtown)');
  assert.ok(r && r.kind === 'key' && r.id === 'room_key_8');
  assert.ok(r.place.location && r.place.bring.some(b => b.id === 'mini_drill_1'));
  const s = res('Safe Key (Pharmacy, Downtown)');
  assert.ok(s && s.kind === 'key' && s.id === 'safe_key_10');
  assert.strictEqual(s.place.doorRu, 'Даунтаун');
  const rs = res('Room Key (Pharmacy, Sunny Beach)');
  assert.ok(rs && rs.kind === 'key' && rs.id === 'room_key_9' && rs.place.usb === 1);
});

check('общие названия ключей дают карточку-группу «где использовать»', () => {
  const room = res('Room Key');
  assert.ok(room && room.kind === 'keygroup' && room.group === 'room_key');
  assert.strictEqual(room.count, 13);
  assert.strictEqual(room.rows.length, 14, 'аптека в Санни-Бич даёт два места');
  assert.ok(room.img && room.rows.every(r => r.location && r.haul));
  assert.ok(room.rows.every((r, i, a) => i === 0 || (a[i - 1].haul ? a[i - 1].haul.max : 0) >= (r.haul ? r.haul.max : 0)), 'строки по убыванию хаула');

  const safe = res('Safe Key');
  assert.ok(safe && safe.kind === 'keygroup' && safe.group === 'safe_key');
  assert.strictEqual(safe.count, 14);

  const id = res('ID Card');
  assert.ok(id && id.kind === 'keygroup' && id.group === 'id_card');
  assert.strictEqual(id.count, 2);

  const kc = res('Keycard');
  assert.ok(kc && kc.kind === 'keygroup' && kc.group === 'keycard');
  assert.strictEqual(kc.count, 4);
});

check('конкретный ключ важнее общего названия при любом порядке', () => {
  for (const t of [
    'Room Key (left hidden room, Gas Station, Downtown)',
    'Safe Key (Gas Station, Downtown)',
    'ID Card (gold vault, Bank)',
    'Keycard (locked room, Police Station)',
    'Ключ от комнаты (левая тайная комната, Заправка, Даунтаун)',
  ]) {
    const c = res(t);
    assert.ok(c && c.kind === 'key', t + ' -> ключ, а не группа');
  }
});

check('предмет коллекции: сет, прогресс «есть», иконки всех позиций и другие сеты', () => {
  const owned = { common_1_1: 1, common_1_4: 1 };
  const c = res('Бутылка Black Pirate', { owned });
  assert.ok(c);
  assert.strictEqual(c.kind, 'set');
  assert.strictEqual(c.id, 'common_1_1');
  assert.strictEqual(c.set.name, 'Обычные № 1');
  assert.strictEqual(c.set.payout, 50000);
  assert.strictEqual(c.set.have, 2);
  assert.strictEqual(c.set.total, 4);
  assert.ok(c.img, 'иконка предмета');
  assert.ok(c.set.items.every(i => i.img), 'иконки у всех позиций сета');
  assert.strictEqual(c.set.items.filter(i => i.on).length, 2);
  assert.strictEqual(c.set.items.filter(i => i.me).length, 1);
  assert.ok(c.set.items.find(i => i.me).on, 'текущий предмет отмечен как имеющийся');
  assert.strictEqual(c.sell, 306);
  assert.strictEqual(c.buy, 765);
  assert.ok(c.foundIn.length >= 4, 'где найти предмет');

  const en = res('Black Pirate Bottle', { owned });
  assert.ok(en && en.kind === 'set' && en.id === 'common_1_1');

  const alco = res('Alcohol', { owned });
  assert.ok(alco && alco.kind === 'set' && alco.id === 'common_1_4');
  assert.ok(alco.otherSets.some(s => /Дополнительные/.test(s.name) && s.total === 4), 'то же имя есть в другом сете');
});

check('предмет каталога: цены, где найти, и «ключ» без двери', () => {
  const g = res('Gold Bar');
  assert.ok(g && g.kind === 'item' && g.id === 'gold_bar_1');
  assert.strictEqual(g.sell, 52000);
  assert.ok(g.img);
  assert.ok(g.foundIn.some(x => x.slug === 'city-bank'));

  const t = res('Code Tablet');
  assert.ok(t && t.kind === 'item' && t.id === 'tablet_1_full');
  assert.strictEqual(t.keyNoDoor, true);
  assert.ok(/не открывает дверь/.test(t.note));
  assert.ok(t.img);
});

check('все ключи и все позиции коллекций имеют непустую иконку', () => {
  const keys = [...I.keysInfo().keys()];
  assert.strictEqual(keys.length, 35);
  const noKeyImg = keys.filter(id => !(I.card(id, { data }) || {}).img);
  assert.deepStrictEqual(noKeyImg, [], 'у ключей нет иконок');

  let n = 0;
  const bad = [];
  for (const ci of data.collections.items) {
    const c = I.card(ci.id, { data });
    n++;
    if (!c || c.kind !== 'set' || !c.img || c.set.items.some(i => !i.img)) bad.push(ci.id);
  }
  assert.strictEqual(n, 116);
  assert.deepStrictEqual(bad, [], 'у позиций коллекций или их сетов нет иконок');
});

check('шум и пустой текст не дают ложной карточки', () => {
  assert.strictEqual(res('Нажмите E чтобы открыть инвентарь'), null);
  assert.strictEqual(res(''), null);
  assert.strictEqual(res('   \n\t '), null);
  assert.strictEqual(I.card('нет-такого-id', { data }), null);
});

check('Scanner.itemFields: fallback img на iconOw', () => {
  const f = itemFields({ id: 'k', name: 'Ключ', iconOw: 'assets/items-ow/k.webp' });
  assert.strictEqual(f.img, 'assets/items-ow/k.webp');
  assert.strictEqual(f.iconOw, 'assets/items-ow/k.webp');
  const f2 = itemFields({ id: 'k', name: 'Ключ', img: 'assets/items/k.png', iconOw: 'assets/items-ow/k.webp' });
  assert.strictEqual(f2.img, 'assets/items/k.png');
});

console.log(`\nOK: ${passed} проверок пройдено`);
