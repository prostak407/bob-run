'use strict';
/**
 * Проверка LogWatcher без игры:
 *  1) пути ROB RUN — устаревшие настройки (Roblox, %LOCALAPPDATA%\Low\Kefir\ROB RUN, пусто)
 *     должны вести в %USERPROFILE%\AppData\LocalLow\Kefir\ROB RUN, а пользовательский путь — сохраняться;
 *  2) чтение тестового лога: группы regex, именованные группы, старые строки не срабатывают,
 *     ротация на более свежий файл в папке.
 *
 * Запуск:  node scripts/test-logwatcher.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const LogWatcher = require('../src/main/logwatcher');
const { GAME_LOG_DIR, isLegacyLogDir, normalizeLogDir, logDirCandidates } = require('../src/main/game-log');

// --- 1. Пути к логу ROB RUN (без реальной игры, во временном «домашнем» каталоге) ---
const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-home-'));
const fakeLogDir = path.join(fakeHome, 'AppData', 'LocalLow', 'Kefir', 'ROB RUN');
fs.mkdirSync(fakeLogDir, { recursive: true });
const fakePlayer = path.join(fakeLogDir, 'Player.log');
fs.writeFileSync(fakePlayer, 'stale line\n', 'utf8');

const savedProfile = process.env.USERPROFILE;
process.env.USERPROFILE = fakeHome;
const probe = new LogWatcher({ getConfig: () => ({}), onEvent: () => {}, onStatus: () => {} });
const fromRoblox = probe.resolveFile({ dir: '%LOCALAPPDATA%\\Roblox\\logs', file: '' });
const fromBroken = probe.resolveFile({ dir: '%LOCALAPPDATA%\\Low\\Kefir\\ROB RUN', file: '' });
const candidatesCustom = logDirCandidates('D:\\MyLogs').length;
if (savedProfile === undefined) delete process.env.USERPROFILE;
else process.env.USERPROFILE = savedProfile;
fs.rmSync(fakeHome, { recursive: true, force: true });

const pathsOk =
  /Kefir[\\/]+ROB RUN/i.test(GAME_LOG_DIR) &&
  !/roblox/i.test(GAME_LOG_DIR) &&
  isLegacyLogDir('') &&
  isLegacyLogDir('%LOCALAPPDATA%\\Roblox\\logs') &&
  isLegacyLogDir('%LOCALAPPDATA%\\Low\\Kefir\\ROB RUN') &&
  !isLegacyLogDir('D:\\MyLogs') &&
  normalizeLogDir('%LOCALAPPDATA%\\Roblox\\logs') === GAME_LOG_DIR &&
  normalizeLogDir('%LOCALAPPDATA%\\Low\\Kefir\\ROB RUN') === GAME_LOG_DIR &&
  normalizeLogDir('D:\\MyLogs') === 'D:\\MyLogs' &&
  fromRoblox === fakePlayer &&
  fromBroken === fakePlayer &&
  candidatesCustom === 2;
console.log('[log] paths:', pathsOk ? 'OK' : 'FAIL', '| ROB RUN dir:', GAME_LOG_DIR, '| legacy Roblox →', fromRoblox);

// --- 2. Чтение тестового лога ---
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-log-'));
const file = path.join(dir, 'client_2026-12-20.log');
fs.writeFileSync(file, 'old line: harvested in 999s (не должно срабатывать)\n', 'utf8');

const events = [];
const lw = new LogWatcher({
  getConfig: () => ({
    enabled: true,
    dir,
    file: '',
    patterns: [
      { id: 't1', type: 'timer', enabled: true, regex: 'harvested .*?in (?<dur>\\d+)s', label: 'Грядка', group: 'grow' },
      { id: 't2', type: 'timer', enabled: true, regex: 'did a thing', durationSec: 30, label: 'Дело' },
      { id: 'r1', type: 'runStart', enabled: true, regex: 'entered the city' },
      { id: 'r2', type: 'runEnd', enabled: true, regex: 'you (?<outcome>died|extracted)' },
      { id: 'bad', type: 'timer', enabled: true, regex: '([', durationSec: 5 },
      { id: 'off', type: 'timer', enabled: false, regex: 'harvested', durationSec: 5 },
    ],
  }),
  onEvent: e => events.push(e),
  onStatus: () => {},
});

lw.start();
console.log('[log] status after start:', JSON.stringify(lw.status), '| tail:', JSON.stringify(lw.tail(5)));

setTimeout(() => {
  fs.appendFileSync(
    file,
    'INFO Harvested tomatoes in 120s\nrandom noise\nPlayer entered the city\nsomething did a thing now\nyou died\n',
    'utf8',
  );
}, 300);

setTimeout(() => {
  const firstBatch = events.slice();
  console.log('[log] batch #1:', JSON.stringify(firstBatch.map(e => ({ type: e.type, label: e.label, dur: e.durationSec, group: e.group, outcome: e.outcome }))));

  // ротация: в папке появляется более свежий файл
  const file2 = path.join(dir, 'client_newest.log');
  fs.writeFileSync(file2, 'fresh line (не должно срабатывать)\n', 'utf8');
  setTimeout(() => fs.appendFileSync(file2, 'you extracted with loot\n', 'utf8'), 1300);
  setTimeout(() => {
    console.log('[log] after rotate:', JSON.stringify({ total: events.length, last: events[events.length - 1] && { type: events[events.length - 1].type, outcome: events[events.length - 1].outcome }, file: path.basename(lw.file || ''), tail: lw.tail(3) }));
    lw.stop();

    const ok =
      pathsOk &&
      firstBatch.length === 4 &&
      firstBatch[0].type === 'timer' && firstBatch[0].durationSec === 120 && firstBatch[0].group === 'grow' && firstBatch[0].label === 'Грядка' &&
      firstBatch[1].type === 'runStart' &&
      firstBatch[2].type === 'timer' && firstBatch[2].durationSec === 30 && firstBatch[2].label === 'Дело' &&
      firstBatch[3].type === 'runEnd' && firstBatch[3].outcome === 'died' &&
      events.length === 5 &&
      events[4].type === 'runEnd' && events[4].outcome === 'extracted' &&
      path.basename(lw.file || '') === 'client_newest.log';

    console.log('[log] RESULT:', ok ? 'OK' : 'FAIL');
    fs.rmSync(dir, { recursive: true, force: true });
    process.exit(ok ? 0 : 2);
  }, 2300);
}, 1800);
