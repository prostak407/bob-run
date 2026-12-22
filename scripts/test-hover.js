'use strict';
/**
 * Тесты планировщика «Подсказок при наведении» (src/main/intel-hover.js).
 *
 * Проверяют главные причины, по которым карточка «испарялась» при наведении:
 *  - дрожание мыши на пару пикселей сбрасывало ожидание и прятало карточку;
 *  - любой сдвиг во время OCR отменял чтение;
 *  - после серии промахов опрос отключался навсегда (missUntil = Infinity).
 * Часы, курсор и OCR подменяются управляемыми объектами — Electron не нужен.
 */
const assert = require('assert');
const { IntelHover } = require('../src/main/intel-hover');

/** Несколько микротасков подряд: промисы планировщика успевают завершиться. */
const flush = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

/**
 * Создаёт планировщик с поддельными курсором, часами и OCR.
 * Каждый вызов scan() складывается в scans — тест сам решает, когда и чем его завершить.
 */
function rig(overrides = {}) {
  let now = 0;
  const state = {
    cursor: { x: 500, y: 400 },
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    ready: true,
    enabled: true,
    cfg: {
      delayMs: 260,
      ttlSec: 0,
      missMs: 700,
      maxMisses: 4,
      movePx: 8,
      scanPx: 24,
      keepPx: 44,
      ...(overrides.cfg || {}),
    },
  };
  const scans = [];
  const shows = [];
  const hides = [];
  const h = new IntelHover({
    getConfig: () => ({ ...state.cfg, enabled: state.enabled }),
    getCursor: () => ({ ...state.cursor }),
    getBounds: () => ({ ...state.bounds }),
    scan: (point, cfg) => {
      let resolve, reject;
      const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
      });
      scans.push({
        point: { ...point },
        at: now,
        cfg,
        resolve: v => resolve(v === undefined ? 'Room Key' : v),
        reject: e => reject(e),
      });
      return promise;
    },
    resolve: text => (text ? { kind: 'key', name: 'Room Key', text } : null),
    onShow: payload => shows.push({ at: now, ...payload }),
    onHide: () => hides.push(now),
    ready: () => state.ready,
    now: () => now,
  });
  return {
    h,
    state,
    scans,
    shows,
    hides,
    setNow: v => {
      now = v;
    },
    advance: d => {
      now += d;
    },
    setCursor: (x, y) => {
      state.cursor = { x, y };
    },
  };
}

/** Тик + прогон микротасков (scan вызывается планировщиком асинхронно). */
async function tick(r, d = 0) {
  r.advance(d);
  r.h.tick();
  await flush();
}

/** Доводит rig до показанной карточки: тик, ожидание delayMs, тик, успешный OCR. */
async function showCard(r, text = 'Room Key') {
  await tick(r); // запоминаем курсор
  await tick(r, r.state.cfg.delayMs); // курсор постоял — стартует OCR
  assert.strictEqual(r.scans.length, 1, 'OCR должен запуститься после delayMs');
  r.scans[0].resolve(text);
  await flush();
  assert.strictEqual(r.shows.length, 1, 'карточка должна показаться');
}

let passed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ok  ' + name);
  } catch (err) {
    console.error('FAIL  ' + name);
    throw err;
  }
}

(async () => {
  console.log('intel-hover:');

  await check('ждёт delayMs и показывает карточку с координатами относительно дисплея', async () => {
    const r = rig();
    await tick(r);
    assert.strictEqual(r.scans.length, 0, 'сразу после появления курсора OCR не запускается');
    await tick(r, 150);
    assert.strictEqual(r.scans.length, 0, 'рано: курсор стоит меньше delayMs');
    await tick(r, 110);
    assert.strictEqual(r.scans.length, 1, 'после delayMs OCR запущен');
    assert.deepStrictEqual(r.scans[0].point, { x: 500, y: 400 });
    r.scans[0].resolve('Room Key');
    await flush();
    assert.strictEqual(r.shows.length, 1);
    assert.strictEqual(r.shows[0].card.name, 'Room Key');
    assert.strictEqual(r.shows[0].x, 500);
    assert.strictEqual(r.shows[0].y, 400);
    assert.strictEqual(r.shows[0].ttlSec, 0);
    assert.strictEqual(r.hides.length, 0);
  });

  await check('дрожание курсора в пределах movePx не сбрасывает ожидание', async () => {
    const r = rig();
    await tick(r); // stillSince = 0
    r.setCursor(504, 403);
    await tick(r, 100); // сдвиг 5px ≤ 8 — отсчёт не сбрасывается
    r.setCursor(500, 398);
    await tick(r, 100); // сдвиг 6.4px ≤ 8
    r.setCursor(503, 399);
    await tick(r, 100); // now = 300 ≥ 260, курсор всё ещё «стоит»
    assert.strictEqual(r.scans.length, 1, 'мелкое дрожание не должно откладывать OCR');
    assert.strictEqual(r.scans[0].at, 300);
  });

  await check('увод курсора больше movePx начинает отсчёт ожидания заново', async () => {
    const r = rig();
    await tick(r);
    r.setCursor(520, 400);
    await tick(r, 100); // сдвиг 20px > 8 → stillSince = 100
    await tick(r, 150); // now = 250, прошло 150 < 260
    assert.strictEqual(r.scans.length, 0);
    await tick(r, 20); // now = 270, прошло 170? нет: stillSince всё ещё 100 → 170 < 260
    assert.strictEqual(r.scans.length, 0, 'после сдвига нужно снова выждать delayMs');
    await tick(r, 100); // now = 370, прошло 270 ≥ 260
    assert.strictEqual(r.scans.length, 1);
    assert.deepStrictEqual(r.scans[0].point, { x: 520, y: 400 });
  });

  await check('небольшой увод во время OCR не отменяет карточку и ставит её у актуального курсора', async () => {
    const r = rig();
    await tick(r);
    await tick(r, 260);
    assert.strictEqual(r.scans.length, 1);
    r.setCursor(512, 406); // 14.4px от точки сканирования < scanPx (24)
    await tick(r, 90);
    assert.strictEqual(r.scans.length, 1, 'второй OCR поверх идущего не запускается');
    r.setCursor(517, 408); // 19.7px < 24
    await tick(r, 90);
    r.scans[0].resolve('Room Key');
    await flush();
    assert.strictEqual(r.shows.length, 1, 'результат принят, хотя курсор чуть сдвинулся');
    assert.strictEqual(r.shows[0].x, 517, 'карточка ставится у актуальной позиции курсора');
    assert.strictEqual(r.shows[0].y, 408);
    assert.strictEqual(r.hides.length, 0);
  });

  await check('явный увод во время OCR отменяет устаревший результат', async () => {
    const r = rig();
    await tick(r);
    await tick(r, 260);
    r.setCursor(540, 400); // 40px > 24
    await tick(r, 90);
    r.scans[0].resolve('Room Key');
    await flush();
    assert.strictEqual(r.shows.length, 0, 'старый результат не показывается в новом месте');
    assert.strictEqual(r.hides.length, 0);
    await tick(r, 260); // курсор постоял на новом месте
    assert.strictEqual(r.scans.length, 2, 'на новом месте запускается новый OCR');
    assert.deepStrictEqual(r.scans[1].point, { x: 540, y: 400 });
  });

  await check('карточка держится при микродвижениях в пределах keepPx и скрывается при уходе', async () => {
    const r = rig();
    await showCard(r); // показана в (500,400), now = 260
    r.setCursor(520, 410); // 22.4px от якоря < keepPx (44)
    await tick(r, 90);
    r.setCursor(535, 418); // 39.7px < 44
    await tick(r, 90);
    assert.strictEqual(r.hides.length, 0, 'дрожание рядом с местом показа не прячет карточку');
    assert.strictEqual(r.scans.length, 1, 'повторный OCR, пока карточка на экране, не нужен');
    r.setCursor(540, 425); // 47.2px > keepPx
    await tick(r, 90);
    assert.strictEqual(r.hides.length, 1, 'карточка скрывается, когда курсор ушёл дальше keepPx');
    assert.strictEqual(r.scans.length, 1);
    r.setCursor(545, 428); // продолжаем двигаться
    await tick(r, 90);
    assert.strictEqual(r.scans.length, 1, 'после ухода нужно снова выждать delayMs');
    await tick(r, 170);
    assert.strictEqual(r.scans.length, 2, 'на новом месте после остановки OCR запускается снова');
    assert.deepStrictEqual(r.scans[1].point, { x: 545, y: 428 });
  });

  await check('ttlSec скрывает карточку по таймеру и не мешает повторному показу', async () => {
    const r = rig({ cfg: { ttlSec: 2 } });
    await showCard(r); // now = 260, скрыть в 2260
    r.setCursor(505, 402); // в пределах keepPx
    await tick(r, 1900); // now = 2160
    assert.strictEqual(r.hides.length, 0);
    await tick(r, 110); // now = 2270 ≥ 2260
    assert.strictEqual(r.hides.length, 1, 'по истечении ttl карточка скрывается');
    await tick(r, 260);
    assert.strictEqual(r.scans.length, 2, 'после ttl можно показать карточку снова');
    r.scans[1].resolve('Room Key');
    await flush();
    assert.strictEqual(r.shows.length, 2);
    assert.strictEqual(r.shows[1].ttlSec, 2);
  });

  await check('серия промахов OCR не отключает подсказки навсегда', async () => {
    const r = rig({ cfg: { missMs: 700, maxMisses: 2 } });
    await tick(r);
    await tick(r, 260);
    r.scans[0].resolve(''); // пусто — игровая подсказка ещё не появилась
    await flush();
    assert.strictEqual(r.shows.length, 0);
    await tick(r, 600); // now = 860 < 960 (пауза missMs)
    assert.strictEqual(r.scans.length, 1);
    await tick(r, 110); // now = 970 ≥ 960
    assert.strictEqual(r.scans.length, 2, 'после промаха OCR повторяется через missMs');
    r.scans[1].resolve('');
    await flush();
    // После maxMisses пауза увеличивается: 970 + max(700*2, 2100) = 3070
    await tick(r, 1000); // 1970
    assert.strictEqual(r.scans.length, 2);
    await tick(r, 1000); // 2970 < 3070
    assert.strictEqual(r.scans.length, 2);
    await tick(r, 100); // 3070
    assert.strictEqual(r.scans.length, 3, 'после длинной паузы OCR снова пробует');
    r.scans[2].resolve('Room Key');
    await flush();
    assert.strictEqual(r.shows.length, 1, 'подсказка появляется, как только текст распознался');
  });

  await check('ошибка OCR считается промахом и не оставляет планировщик занятым', async () => {
    const r = rig();
    await tick(r);
    await tick(r, 260);
    r.scans[0].reject(new Error('tesseract упал'));
    await flush();
    assert.strictEqual(r.h.busy, false);
    assert.strictEqual(r.shows.length, 0);
    await tick(r, 700);
    assert.strictEqual(r.scans.length, 2, 'после ошибки OCR пробует снова');
    r.scans[1].resolve('Room Key');
    await flush();
    assert.strictEqual(r.shows.length, 1);
  });

  await check('выключение режима прячет карточку и сбрасывает состояние', async () => {
    const r = rig();
    await showCard(r);
    r.state.enabled = false;
    await tick(r, 90);
    assert.strictEqual(r.hides.length, 1);
    assert.strictEqual(r.h.shown, false);
    r.state.enabled = true;
    await tick(r, 90); // снова включили: курсор считается только что замеченным
    assert.strictEqual(r.scans.length, 1, 'после включения нужно снова выждать delayMs');
    await tick(r, 260);
    assert.strictEqual(r.scans.length, 2);
  });

  await check('уход курсора на другой монитор прячет карточку', async () => {
    const r = rig();
    await showCard(r);
    r.setCursor(2500, 400);
    await tick(r, 90);
    assert.strictEqual(r.hides.length, 1);
    assert.strictEqual(r.scans.length, 1);
    await tick(r, 500);
    assert.strictEqual(r.scans.length, 1, 'вне основного дисплея OCR не запускается');
  });

  await check('недоступный оверлей (ready=false) прячет карточку и не сканирует', async () => {
    const r = rig();
    await showCard(r);
    r.state.ready = false;
    await tick(r, 90);
    assert.strictEqual(r.hides.length, 1);
    r.setCursor(600, 400);
    await tick(r, 1000);
    assert.strictEqual(r.scans.length, 1, 'пока оверлей недоступен, OCR не запускается');
    r.state.ready = true;
    await tick(r, 90);
    await tick(r, 260);
    assert.strictEqual(r.scans.length, 2, 'после возврата оверлея опрос возобновляется');
  });

  await check('onHide не вызывается, если карточка не была показана', async () => {
    const r = rig();
    await tick(r); // курсор замечен, но карточки нет
    r.state.enabled = false;
    await tick(r, 90);
    assert.strictEqual(r.hides.length, 0, 'сброс без показанной карточки не шлёт лишний hide');
    r.state.enabled = true;
    await tick(r, 90);
    r.state.ready = false;
    await tick(r, 90);
    assert.strictEqual(r.hides.length, 0);
  });

  await check('координаты карточки считаются от bounds основного дисплея', async () => {
    const r = rig();
    r.state.bounds = { x: -1920, y: 100, width: 1920, height: 1080 };
    r.setCursor(-1500, 300);
    await tick(r);
    await tick(r, 260);
    assert.deepStrictEqual(r.scans[0].point, { x: -1500, y: 300 });
    r.scans[0].resolve('Room Key');
    await flush();
    assert.strictEqual(r.shows[0].x, 420, 'x = курсор - bounds.x');
    assert.strictEqual(r.shows[0].y, 200, 'y = курсор - bounds.y');
  });

  await check('start/stop управляют таймером опроса', async () => {
    const r = rig();
    r.h.start(30);
    assert.ok(r.h.timer, 'таймер запущен');
    const t = r.h.timer;
    r.h.start(30);
    assert.strictEqual(r.h.timer, t, 'повторный start с тем же интервалом не пересоздаёт таймер');
    r.h.stop();
    assert.strictEqual(r.h.timer, null, 'stop очищает таймер');
    assert.strictEqual(r.h.intervalMs, 0);
  });

  console.log(`\nOK: ${passed} проверок пройдено`);
})().catch(err => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
