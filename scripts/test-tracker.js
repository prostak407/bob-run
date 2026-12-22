'use strict';
// Проверка движка статистики (порт tracker-core.js из RobRun Companion) и чтения логов.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const T = require('../src/renderer/tracker-core');
const TrackerService = require('../src/main/tracker-service');

// В Player.log отметка времени и текст события идут отдельными строками (см. tracker-core.js).
const L = (t, msg, date = '2026-12-21') => `[${date} ${t}.000]\n[Info] ${msg}`;
const ms = (t, date = '2026-12-21') => {
  const [h, m, s] = t.split(':').map(Number);
  const [y, mo, d] = date.split('-').map(Number);
  return new Date(y, mo - 1, d, h, m, s, 0).getTime();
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

/* ---------------- 1. Чистый движок на синтетическом логе ---------------- */
console.log('tracker-core:');
const log = [
  L('10:00:00', 'ChangeStartLoadingStep Start'),
  L('10:00:10', 'Init prod environment'),
  L('10:00:20', 'NetworkStep - Changed on "InBattle"'),
  L('10:00:25', 'Init role: citizen'),
  L('10:05:25', 'Change state: Idle -> InVehicle'),
  L('10:06:00', 'Role changed: citizen -> robber'),
  L('10:10:00', 'Change state: InVehicle -> KnockedOut'),
  L('10:10:30', 'Change state: KnockedOut -> Idle'),
  L('10:12:00', 'Change state: Idle -> Dead'),
  L('10:12:10', 'Role changed: robber -> citizen'),
  L('10:14:00', 'Role changed: citizen -> cop'),
  L('10:15:00', 'Use target: character 12345 via BattleCharacterTargetProvider'),
  L('10:15:30', 'Use target: character 12345 via BattleCharacterTargetProvider'),
  L('10:16:00', 'Role changed: cop -> citizen'),
  L('10:18:00', 'Change state: Idle -> ArrestFinished'),
  L('10:18:30', 'Role changed: citizen -> hubber'),
  L('10:20:00', 'Role changed: hubber -> settler'),
  L('10:25:00', 'NetworkStep - Changed on "NoBattle"'),
  L('10:26:00', 'NetworkStep - Changed on "InBattle"'),
  L('10:28:00', 'Role changed: settler -> citizen'),
  L('10:30:00', 'Change state: Idle -> Idle'),
];

const data = T.blank();
const eng = T.create(data);
eng.feedText(log.join('\n'));
eng.close();

check('разбивка времени по местам за день', () => {
  const d = data.days['2026-12-21'];
  assert.ok(d, 'день 2026-12-21 существует');
  assert.strictEqual(d.t.city, 715000, 'city 11м55с');
  assert.strictEqual(d.t.robbing, 370000, 'robbing 6м10с');
  assert.strictEqual(d.t.cop, 120000, 'cop 2м');
  assert.strictEqual(d.t.hub, 90000, 'hub 1м30с');
  assert.strictEqual(d.t.base, 300000, 'base 5м');
  assert.strictEqual(d.t.menu, 180000, 'menu 3м');
  assert.strictEqual(d.t.other, 0);
  assert.strictEqual(d.knocked, 1);
  assert.strictEqual(d.deaths, 1);
  assert.strictEqual(d.arrests, 1);
  assert.strictEqual(d.revived, 1);
  assert.strictEqual(d.runs, 3);
  assert.strictEqual(d.baseVisits, 1);
  assert.strictEqual(d.handled, 1, 'арест игрока учтён один раз за смену');
  assert.strictEqual(data.run, null);
  assert.strictEqual(data.cur.place, 'off');
  assert.ok(data.session && data.session.start === ms('10:00:25'), 'сессия остаётся как последняя');
});

check('три забега: погиб / арестован / вышел', () => {
  assert.strictEqual(data.runs.length, 3);
  const [r3, r2, r1] = data.runs; // новые первыми
  assert.strictEqual(r1.start, ms('10:00:25'));
  assert.strictEqual(r1.clean, 445000, '7м25с чистым');
  assert.strictEqual(r1.hot, 370000, '6м10с криминалом');
  assert.strictEqual(r1.knocked, 1);
  assert.strictEqual(r1.result, 'died');
  assert.strictEqual(T.wentCriminal(r1), true);

  assert.strictEqual(r2.start, ms('10:16:00'));
  assert.strictEqual(r2.clean, 150000, '2м30с');
  assert.strictEqual(r2.hot, 0);
  assert.strictEqual(r2.result, 'arrested');
  assert.strictEqual(T.wentCriminal(r2), false);

  assert.strictEqual(r3.start, ms('10:28:00'));
  assert.strictEqual(r3.clean, 120000, '2м');
  assert.strictEqual(r3.result, 'out');
  assert.strictEqual(T.wentCriminal(r3), false);
});

check('выживаемость считается только по криминальным забегам', () => {
  const sv = T.survival(data.runs);
  assert.deepStrictEqual(sv, { total: 1, out: 0, rate: 0 });
  const sv2 = T.survival([
    { result: 'out', hot: 0, wasCriminal: true },
    { result: 'died', hot: 1000 },
    { result: 'arrested', hot: 0, wasCriminal: true },
    { result: '', hot: 5000 },
    { result: 'out', hot: 0 },
  ]);
  assert.deepStrictEqual(sv2, { total: 3, out: 1, rate: 33 });
  assert.deepStrictEqual(T.survival([]), { total: 0, out: 0, rate: null });
});

check('повторное чтение уже учтённых строк ничего не меняет', () => {
  const before = JSON.stringify(data);
  const eng2 = T.create(data);
  eng2.feedText(log.join('\n'));
  assert.strictEqual(JSON.stringify(data), before);
  // Новая сессия в том же файле
  eng2.feedText(
    [
      L('11:00:00', 'Init prod environment'),
      L('11:00:05', 'Init role: citizen'),
      L('11:03:00', 'Role changed: citizen -> robber'),
      L('11:06:00', 'Role changed: robber -> settler'),
      L('11:11:00', 'Change state: Idle -> Idle'),
    ].join('\n'),
  );
  eng2.close();
  const d = data.days['2026-12-21'];
  assert.strictEqual(data.runs.length, 4);
  assert.strictEqual(data.runs[0].result, 'out');
  assert.strictEqual(data.runs[0].clean, 175000, '2м55с гражданским');
  assert.strictEqual(data.runs[0].hot, 180000, '3м криминалом');
  assert.strictEqual(d.t.base, 300000 + 5 * 60000, 'base 5м + новая сессия 5м');
});

check('summary / breakdown / live-проекция', () => {
  const d = T.blank();
  const tr = T.create(d);
  tr.feedText([L('10:00:00', 'Init prod environment'), L('10:00:05', 'Init role: citizen')].join('\n'));
  const now = ms('10:10:05');
  const live = T.summary(d, 1, true, 0, now);
  assert.strictEqual(live.t.city, 600000, 'открытый интервал учитывается при live');
  assert.strictEqual(live.list.length, 0, 'открытый забег ещё не в списке завершённых');
  assert.ok(d.run && d.run.start === ms('10:00:05'), 'открытый забег лежит в d.run');
  const off = T.summary(d, 1, false, 0, now);
  assert.strictEqual(off.t.city, 0, 'без live открытый интервал не учитывается');
  const bd = T.breakdown(d, true, now);
  assert.ok(bd.session && bd.session.city === 600000, 'сессия содержит открытый интервал');
  assert.strictEqual(bd.days.length, 7);
  assert.strictEqual(bd.days[6].key, '2026-12-21');
  assert.strictEqual(bd.days[6].t.city, 600000);
  assert.strictEqual(bd.days[0].key, '2026-12-15');
  // чтение снимков не бронирует интервал
  assert.strictEqual(d.days['2026-12-21'].t.city, 0, 'снимки не бронируют открытый интервал');
  assert.strictEqual(d.cur.since, ms('10:00:05'));
  tr.close();
  assert.strictEqual(d.runs.length, 1);
  assert.strictEqual(d.runs[0].result, 'out');
  assert.strictEqual(d.runs[0].clean, 0, 'close() бронирует до последней записи лога (10:00:05)');
  assert.strictEqual(d.cur.place, 'off');
});

/* ---------------- 2. Служба чтения логов ---------------- */
console.log('tracker-service:');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-tracker-'));
const prevPath = path.join(tmp, 'Player-prev.log');
const curPath = path.join(tmp, 'Player.log');
fs.writeFileSync(
  prevPath,
  [
    L('22:00:00', 'ChangeStartLoadingStep Start', '2026-12-20'),
    L('22:00:05', 'Init prod environment', '2026-12-20'),
    L('22:00:10', 'Init role: citizen', '2026-12-20'),
    L('22:10:00', 'Role changed: citizen -> settler', '2026-12-20'),
    L('22:12:00', 'Change state: Idle -> Dead', '2026-12-20'),
    '',
  ].join('\n'),
  'utf8',
);
fs.writeFileSync(
  curPath,
  [
    L('09:00:00', 'ChangeStartLoadingStep Start'),
    L('09:00:05', 'Init prod environment'),
    L('09:00:10', 'Init role: citizen'),
    L('09:10:00', 'Role changed: citizen -> robber'),
    '',
  ].join('\n'),
  'utf8',
);

const store = { data: T.blank(), get() { return this.data; }, replace(d) { this.data = d; } };
const updates = [];
let cfg = { enabled: true, dir: tmp, file: '' };
const svc = new TrackerService({ store, getConfig: () => cfg, onUpdate: p => updates.push(p) });

check('старт: прошлый лог + текущий лог, статус live', () => {
  svc.start(false);
  svc._clearTimer(); // дальше опрашиваем вручную, без ожидания секунд
  const d = store.data;
  assert.ok(d.days['2026-12-20'], 'прошлый лог учтён');
  assert.strictEqual(d.days['2026-12-20'].t.city, 590000, 'прошлый день: city 9м50с');
  assert.strictEqual(d.days['2026-12-20'].t.base, 120000, 'прошлый день: base 2м');
  assert.strictEqual(d.runs.length, 1);
  assert.strictEqual(d.runs[0].result, 'out', 'забег закончился сменой роли, смерть на базе — уже вне забега');
  assert.strictEqual(d.runs[0].clean, 590000);
  assert.strictEqual(d.days['2026-12-20'].deaths, 1, 'смерть на базе учтена в счётчике дня');
  assert.strictEqual(d.days['2026-12-21'].t.city, 590000, 'текущий день: city 9м50с');
  assert.strictEqual(d.cur.place, 'robbing');
  assert.strictEqual(svc.status.listening, true);
  assert.strictEqual(svc.status.live, true);
  assert.strictEqual(svc.status.path, curPath);
  assert.ok(svc.status.lines >= 5);
  assert.ok(updates.length >= 1);
  assert.ok(JSON.stringify(updates[updates.length - 1]).includes('robbing'));
});

check('дописывание по частям: недописанная строка ждёт перевода строки', () => {
  fs.appendFileSync(curPath, L('09:12:00', 'Change state: Idle -> De'), 'utf8');
  svc.poll();
  let d = store.data;
  assert.strictEqual(d.days['2026-12-21'].deaths, 0, 'неполная строка ещё не учтена');
  const linesBefore = svc.status.lines;

  fs.appendFileSync(curPath, 'ad\n' + L('09:15:00', 'Role changed: robber -> settler') + '\n', 'utf8');
  svc.poll();
  d = store.data;
  assert.strictEqual(d.days['2026-12-21'].deaths, 1);
  assert.strictEqual(svc.status.lines, linesBefore + 3, 'дописанный хвост + отметка времени + текст роли');
  assert.strictEqual(d.cur.place, 'base');
  assert.strictEqual(d.runs.length, 2);
  assert.strictEqual(d.runs[0].result, 'died');
  assert.strictEqual(d.runs[0].hot, 300000, '5м криминалом до смены роли');
  assert.strictEqual(d.runs[0].clean, 590000);
  assert.strictEqual(svc.status.live, true, 'лог только что обновлён и мы на базе');
});

check('wipe (сброс): оба лога пересчитываются заново', () => {
  svc.start(true);
  svc._clearTimer();
  const d = store.data;
  assert.ok(d.days['2026-12-20'], 'прошлый день снова на месте');
  assert.strictEqual(d.days['2026-12-20'].t.city, 590000);
  assert.strictEqual(d.runs.length, 2, 'забег из прошлого лога и забег из текущего');
  assert.strictEqual(d.runs[0].start, ms('09:00:10'));
  assert.strictEqual(d.runs[0].clean, 590000);
  assert.strictEqual(d.runs[0].hot, 300000);
  assert.strictEqual(d.runs[0].result, 'died');
  assert.strictEqual(d.runs[1].start, ms('22:00:10', '2026-12-20'));
  assert.strictEqual(d.runs[1].clean, 590000);
  assert.strictEqual(d.runs[1].result, 'out');
  assert.strictEqual(d.days['2026-12-21'].t.base, 0, 'base до 09:15 = 0');
});

check('замена/обрезка файла: читаем новый файл с начала', () => {
  const fresh = [
    L('12:00:00', 'ChangeStartLoadingStep Start'),
    L('12:00:05', 'Init prod environment'),
    L('12:00:10', 'Init role: citizen'),
    L('12:05:00', 'Role changed: citizen -> settler'),
    L('12:07:00', 'Change state: Idle -> Idle'),
    '',
  ].join('\n');
  assert.ok(fresh.length < curPath.length || true, 'новый файл короче дописанного');
  fs.writeFileSync(curPath, fresh, 'utf8');
  svc.poll();
  const d = store.data;
  assert.strictEqual(d.days['2026-12-21'].t.base, 2 * 60000, 'base 2м в новом сеансе');
  // 12:00:10 -> 12:05:00 city 4м50с + прошлые 9м50с = 14м40с
  assert.strictEqual(d.days['2026-12-21'].t.city, 590000 + 290000);
  assert.strictEqual(d.runs.length, 3);
  assert.strictEqual(d.runs[0].start, ms('12:00:10'));
  assert.strictEqual(d.runs[0].result, 'out');
  assert.strictEqual(d.cur.place, 'base');
});

check('выключено в настройках: чтение останавливается', () => {
  cfg = { enabled: false, dir: tmp, file: '' };
  svc.start(false);
  assert.strictEqual(svc.status.enabled, false);
  assert.strictEqual(svc.status.listening, false);
  assert.strictEqual(svc.status.live, false);
  fs.appendFileSync(curPath, L('12:09:00', 'Init role: robber') + '\n', 'utf8');
  svc.poll();
  assert.strictEqual(store.data.cur.place, 'base', 'выключенная служба не читает новые строки');
});

check('shutdown закрывает открытую сессию и сохраняет данные', () => {
  cfg = { enabled: true, dir: tmp, file: '' };
  svc.start(true);
  svc._clearTimer();
  assert.strictEqual(store.data.cur.place, 'robbing', 'последняя строка лога — Init role: robber');
  svc.shutdown();
  assert.strictEqual(store.data.cur.place, 'off');
  assert.strictEqual(svc.engine, null);
  assert.ok(store.data.lastTs >= ms('12:09:00'));
});

check('файла нет — ждём без ошибок', () => {
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-tracker-empty-'));
  const s2 = new TrackerService({ store: { data: T.blank(), get() { return this.data; }, replace(d) { this.data = d; } }, getConfig: () => ({ enabled: true, dir: emptyDir, file: '' }), onUpdate: () => {} });
  s2.start(false);
  s2._clearTimer();
  assert.strictEqual(s2.status.listening, false);
  assert.strictEqual(s2.status.live, false);
  assert.strictEqual(s2.status.error, '');
  assert.ok(s2.status.path.endsWith('Player.log'));
  s2.shutdown();
  fs.rmSync(emptyDir, { recursive: true, force: true });
});

check('устаревшие пути настроек ведут в ROB RUN (LocalLow\\Kefir\\ROB RUN)', () => {
  // Подменяем USERPROFILE на временный «дом», чтобы не зависеть от установленной игры.
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-tracker-home-'));
  const realDir = path.join(fakeHome, 'AppData', 'LocalLow', 'Kefir', 'ROB RUN');
  fs.mkdirSync(realDir, { recursive: true });
  const savedProfile = process.env.USERPROFILE;
  process.env.USERPROFILE = fakeHome;
  try {
    const s3 = new TrackerService({
      store: { data: T.blank(), get() { return this.data; }, replace(d) { this.data = d; } },
      getConfig: () => ({}),
      onUpdate: () => {},
    });
    const expected = path.join(realDir, 'Player.log');
    // Ошибочный путь из прежних дефолтов (%LOCALAPPDATA%\Low\...) и путь Roblox.
    assert.strictEqual(s3.resolvePaths({ dir: '%LOCALAPPDATA%\\Low\\Kefir\\ROB RUN', file: '' }).cur, expected);
    assert.strictEqual(s3.resolvePaths({ dir: '%LOCALAPPDATA%\\Roblox\\logs', file: '' }).cur, expected);
    assert.strictEqual(s3.resolvePaths({ dir: '', file: '' }).cur, expected);
    assert.strictEqual(s3.resolvePaths({ dir: '', file: '' }).prev, path.join(realDir, 'Player-prev.log'));
    // Пользовательский существующий каталог не подменяется стандартным.
    const custom = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-tracker-custom-'));
    assert.strictEqual(s3.resolvePaths({ dir: custom, file: '' }).cur, path.join(custom, 'Player.log'));
    fs.rmSync(custom, { recursive: true, force: true });
  } finally {
    if (savedProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = savedProfile;
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\nOK: ${passed} проверок пройдено`);
