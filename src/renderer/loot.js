/**
 * Живая подсветка предметов коллекций и ключей в оверлее (режим «Подсказки при наведении»).
 *
 * Пока режим включён (главный процесс шлёт loot:enable), оверлей:
 *   1. получает от main список RGBA-иконок каталога (loot:init) и запускает воркер loot-worker.js;
 *   2. раз в ~300 мс снимает кадр экрана через getUserMedia({chromeMediaSource:'desktop'})
 *      и отправляет его воркеру — тот находит плитки инвентаря и узнаёт предметы по иконкам;
 *   3. рисует неоновые рамки (#highlights .neon) и при наведении курсора на плитку
 *      запрашивает готовую карточку (loot:card) и показывает её через renderIntel из overlay.js
 *      (владелец 'loot'); карточка OCR с владельцем 'intel' имеет приоритет и не перетирается.
 *
 * Дополняет OCR-подсказки у курсора (intel-hover.js + intelTick в main.js): те работают
 * по тексту под курсором, а этот слой ловит предметы по картинке и не мигает карточкой
 * от неполных кадров — воркер присылает полный список плиток один раз за кадр.
 * Использует глобальные функции overlay.js (renderIntel, hideIntelCard, showToast, intelCardOwnerNow).
 */
(() => {
  const root = document.getElementById('highlights');
  const video = document.createElement('video');
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let worker = null;
  let timer = null;
  let busy = false; // воркер ещё обрабатывает предыдущий кадр
  let boxes = []; // найденные плитки в координатах окна
  let shown = null; // id предмета, для которого уже показана карточка
  let shownBox = null; // плитка, над которой показана карточка (для допуска при мигании распознавания)
  let cardSeq = 0; // поколение запроса карточки: устаревшие ответы loot:card игнорируются
  let stream = null;
  let starting = false;
  let lastDrawKey = ''; // слепок последних рамок: одинаковые кадры не пересобирают DOM

  /** Рисует рамки найденных плиток; ключи выделяются отдельным классом, «не из коллекций» — приглушённо. */
  function draw(hits) {
    const k = window.innerWidth / canvas.width; // кадр мог быть снят в другом разрешении — масштабируем
    const pill = document.getElementById('intel-pill');
    if (pill) pill.dataset.found = `v3 · найдено: ${hits.length}`;
    // Воркер присылает кадр несколько раз в секунду, но инвентарь обычно не меняется:
    // без этой проверки innerHTML пересобирался бы на каждом кадре и подвешивал оверлей.
    const sig = hits.map(h => `${h.id}:${h.x},${h.y},${h.w},${h.h}`).join('|');
    if (sig === lastDrawKey) return;
    lastDrawKey = sig;
    boxes = hits.map(h => ({ id: h.id, wanted: h.wanted, key: !!h.key, x: h.x * k, y: h.y * k, w: h.w * k, h: h.h * k }));
    root.innerHTML = boxes
      .map(
        b =>
          `<div class="neon ${b.key ? 'key' : ''} ${b.wanted ? '' : 'other'}" style="left:${b.x}px;top:${b.y}px;width:${b.w}px;height:${b.h}px"></div>`,
      )
      .join('');
  }

  /** Снять текущий кадр экрана и отправить его воркеру (если предыдущий уже обработан). */
  function tick() {
    if (busy || !video.videoWidth) return;
    busy = true;
    if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
    }
    ctx.drawImage(video, 0, 0);
    const f = ctx.getImageData(0, 0, canvas.width, canvas.height);
    worker.postMessage({ frame: { data: f.data, width: f.width, height: f.height } }, [f.data.buffer]);
  }

  /** Включить захват экрана и запустить воркер распознавания иконок. */
  async function start() {
    if (timer || starting) return;
    starting = true;
    const init = await window.overlayApi.lootInit();
    worker = new Worker('loot-worker.js');
    worker.onmessage = e => {
      if (e.data.done) busy = false;
      draw(e.data.hits);
    };
    worker.postMessage(init);
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        mandatory: {
          chromeMediaSource: 'desktop',
          chromeMediaSourceId: init.sourceId,
          // Кадр 1920×1080, а не 4K: вчетверо меньше данных на кадр (getImageData и
          // передача в воркер), а плитки ~70px всё равно приводятся к 48/96px в matcher'е.
          maxFrameRate: 5,
          maxWidth: 1920,
          maxHeight: 1080,
        },
      },
    });
    video.srcObject = stream;
    await video.play();
    timer = setInterval(tick, 300);
    starting = false;
  }

  /** Полностью остановить захват, воркер и очистить рамки с карточкой. */
  function stop() {
    clearInterval(timer);
    timer = null;
    busy = false;
    worker?.terminate();
    stream?.getTracks().forEach(t => t.stop());
    boxes = [];
    lastDrawKey = '';
    shown = null;
    shownBox = null;
    cardSeq++;
    root.innerHTML = '';
    hideIntelCard('loot'); // если карточку сейчас держит OCR-подсказка, её не трогаем
  }

  /**
   * Курсор главного процесса (loot:cursor, ~60 раз в секунду): показать/скрыть карточку
   * предмета под курсором. Карточка OCR (владелец 'intel') приоритетнее: пока она на
   * экране, слой подсветки не перетирает её и не гасит; как только OCR её скроет,
   * подсветка снова покажет свою карточку на следующем тике.
   */
  async function hover({ x, y }) {
    const b = boxes.find(b => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h);
    const id = b ? b.id : null;

    if (!id) {
      if (intelCardOwnerNow() === 'intel') {
        // Карточку показывает OCR — своё состояние сбрасываем, чужую карточку не прячем.
        shown = null;
        shownBox = null;
        return;
      }
      // Кадр мог на мгновение не распознать ту же плитку (анимация, перекрытие):
      // пока курсор в пределах её рамки (с запасом 8px), карточку не прячем.
      if (
        shown &&
        shownBox &&
        x >= shownBox.x - 8 &&
        x <= shownBox.x + shownBox.w + 8 &&
        y >= shownBox.y - 8 &&
        y <= shownBox.y + shownBox.h + 8
      ) {
        return;
      }
      if (shown != null) {
        shown = null;
        shownBox = null;
        cardSeq++;
        hideIntelCard('loot'); // скроет, только если карточка принадлежит подсветке
      }
      return;
    }

    if (id === shown) {
      shownBox = b; // курсор всё ещё над той же плиткой — карточку не перерисовываем
      return;
    }
    if (intelCardOwnerNow() === 'intel') {
      shown = null;
      shownBox = null;
      return;
    }

    shown = id;
    shownBox = b;
    const seq = ++cardSeq;
    const card = await window.overlayApi.lootCard(id);
    if (seq !== cardSeq || shown !== id || !card) return; // пока ждали ответ, курсор уже ушёл или карточка не собралась
    const ok = renderIntel({ card, x, y }, 'loot');
    if (!ok) {
      // Карточку перехватил OCR — освобождаем состояние, чтобы позже показать свою.
      if (intelCardOwnerNow() === 'intel') {
        shown = null;
        shownBox = null;
      }
      return;
    }
    // Игровая подсказка стоит слева от ячейки и занимает ~19% ширины экрана: нашу ставим ещё левее.
    const el = document.getElementById('intel-card');
    const W = window.innerWidth;
    const H = window.innerHeight;
    let left = b.x - W * 0.195 - el.offsetWidth * 1.15 - 12;
    let top = b.y - H * 0.06;
    if (left < 8) {
      // Слева не помещается — показываем под игровой подсказкой, в пределах экрана.
      left = Math.max(8, b.x - W * 0.195);
      top = b.y + H * 0.14;
    }
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(Math.max(8, Math.min(top, H - el.offsetHeight * 1.15 - 8)))}px`;
  }

  // Команды из main: включение/выключение захвата и координаты курсора (60 раз в секунду).
  window.overlayApi.on('loot:enable', on =>
    on
      ? start().catch(e => {
          starting = false;
          showToast(`Захват экрана: ${e.message}`);
        })
      : stop(),
  );
  window.overlayApi.on('loot:cursor', hover);
})();
