/**
 * Живая подсветка предметов коллекций и ключей в оверлее (режим «Подсказки при наведении»).
 *
 * Пока режим включён (главный процесс шлёт loot:enable), оверлей:
 *   1. получает от main список RGBA-иконок каталога (loot:init) и запускает воркер loot-worker.js;
 *   2. раз в ~300 мс снимает кадр экрана через getUserMedia({chromeMediaSource:'desktop'})
 *      и отправляет его воркеру — тот находит плитки инвентаря и узнаёт предметы по иконкам;
 *   3. рисует неоновые рамки (#highlights .neon) и при наведении курсора на плитку
 *      запрашивает готовую карточку (loot:card) и показывает её через renderIntel из overlay.js.
 *
 * Дополняет OCR-подсказки у курсора (intelTick в main.js): те работают по тексту под
 * курсором и не требуют захвата экрана, а этот слой ловит предметы по картинке.
 * Использует глобальные функции overlay.js (renderIntel, hideIntelCard, showToast).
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
  let stream = null;
  let starting = false;

  /** Рисует рамки найденных плиток; ключи выделяются отдельным классом, «не из коллекций» — приглушённо. */
  function draw(hits) {
    const k = window.innerWidth / canvas.width; // кадр мог быть снят в другом разрешении — масштабируем
    const pill = document.getElementById('intel-pill');
    if (pill) pill.dataset.found = `v3 · найдено: ${hits.length}`;
    boxes = hits.map(h => ({ id: h.id, wanted: h.wanted, x: h.x * k, y: h.y * k, w: h.w * k, h: h.h * k }));
    root.innerHTML = boxes
      .map(
        b =>
          `<div class="neon ${/key/.test(b.id) ? 'key' : ''} ${b.wanted ? '' : 'other'}" style="left:${b.x}px;top:${b.y}px;width:${b.w}px;height:${b.h}px"></div>`,
      )
      .join('');
  }

  /** Снять текущий кадр экрана и отправить его воркеру (если предыдущий уже обработан). */
  function tick() {
    if (busy || !video.videoWidth) return;
    busy = true;
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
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
          maxFrameRate: 5,
          maxWidth: 3840,
          maxHeight: 2160,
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
    shown = null;
    root.innerHTML = '';
    hideIntelCard();
  }

  /** Курсор главного процесса (loot:cursor): показать/скрыть карточку предмета под курсором. */
  async function hover({ x, y }) {
    const b = boxes.find(b => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h);
    const id = b ? b.id : null;
    if (id === shown) return; // курсор всё ещё над тем же предметом — карточку не перерисовываем
    shown = id;
    if (!id) return hideIntelCard();
    const card = await window.overlayApi.lootCard(id);
    if (shown !== id || !card) return; // пока ждали ответ, курсор уже ушёл или карточка не собралась
    renderIntel({ card, x, y });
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
