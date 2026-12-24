/* Живая подсветка предметов коллекций и ключей + карточка при наведении. Использует renderIntel из overlay.js. */
(() => {
  const root = document.getElementById('highlights');
  const video = document.createElement('video');
  let worker = null, timer = null, busy = false, boxes = [], shown = null, stream = null, starting = false, cursor = null, scale = 1;

  function draw(hits) {
    const k = scale;
    const pill = document.getElementById('intel-pill');
    if (pill) pill.dataset.found = `v6 · найдено: ${hits.length}`;
    boxes = hits.map(h => ({ id: h.id, wanted: h.wanted, x: h.x * k, y: h.y * k, w: h.w * k, h: h.h * k }));
    root.innerHTML = boxes
      .map(b => `<div class="neon ${/key/.test(b.id) ? 'key' : ''} ${b.wanted ? '' : 'other'}" style="left:${b.x}px;top:${b.y}px;width:${b.w}px;height:${b.h}px"></div>`)
      .join('');
  }

  let found = 0;
  async function tick() {
    if (!busy && video.videoWidth) {
      busy = true;
      const bitmap = await createImageBitmap(video);
      const k = window.innerWidth / video.videoWidth;
      scale = k;
      worker.postMessage({ bitmap, cursor: cursor && { x: cursor.x / k, y: cursor.y / k } }, [bitmap]);
    }
    // Пока инвентарь закрыт, смотрим реже — меньше нагрузка на игру.
    if (timer) timer = setTimeout(tick, found ? 250 : 700);
  }

  // Alt+F: распознать заново и сохранить кадр, который видит сканер.
  async function rescan() {
    await start();
    if (!video.videoWidth) return;
    worker.postMessage({ reset: true });
    const c = document.createElement('canvas');
    c.width = video.videoWidth;
    c.height = video.videoHeight;
    c.getContext('2d').drawImage(video, 0, 0);
    window.overlayApi.lootSave(c.toDataURL('image/png'));
    setTimeout(() => showToast(`Сканер: найдено ${found}`), 900);
  }

  async function start() {
    if (timer || starting) return;
    starting = true;
    const init = await window.overlayApi.lootInit();
    worker = new Worker('loot-worker.js');
    worker.onmessage = e => { busy = false; found = e.data.hits.length; draw(e.data.hits); };
    worker.postMessage(init);
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: init.sourceId, maxFrameRate: 4, maxWidth: 2560, maxHeight: 1600 } },
    });
    video.srcObject = stream;
    await video.play();
    timer = 1;
    tick();
    starting = false;
  }

  function stop() {
    clearTimeout(timer);
    timer = null;
    busy = false;
    worker?.terminate();
    stream?.getTracks().forEach(t => t.stop());
    boxes = [];
    shown = null;
    root.innerHTML = '';
    hideIntelCard();
  }

  async function hover({ x, y }) {
    cursor = { x, y };
    const b = boxes.find(b => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h);
    const id = b ? b.id : null;
    const at = b ? `${id}@${Math.round(b.x / 20)},${Math.round(b.y / 20)}` : null;
    if (at === shown) return;
    shown = at;
    if (!id) return hideIntelCard();
    const card = await window.overlayApi.lootCard(id);
    if (shown !== at || !card) return;
    renderIntel({ card, x, y, ttlSec: 3600 });
    gameStyle(card);
    // Игровая подсказка стоит слева от ячейки и занимает ~19% ширины экрана: нашу ставим ещё левее.
    const el = document.getElementById('intel-card');
    const W = window.innerWidth, H = window.innerHeight;
    let left = b.x - W * 0.195 - el.offsetWidth * 1.15 - 12, top = b.y - H * 0.06;
    if (left < 8) { left = Math.max(8, Math.min(b.x - W * 0.195, Math.min(...boxes.map(v => v.x)) - el.offsetWidth * 1.15 - 12)); top = b.y + H * 0.14; } // не помещается — под подсказкой
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(Math.max(8, Math.min(top, H - el.offsetHeight * 1.15 - 8)))}px`;
  }

  // Карточка в стиле игровой подсказки: где найти, где применить, коллекции, цена.
  function gameStyle(c) {
    const el = document.getElementById('intel-card');
    const block = (title, list) => (list.length ? `<h4>${title}</h4><p>${list.map(escHtml).join('<br>')}</p>` : '');
    const place = c.place ? [[c.place.location, c.place.doorRu].filter(Boolean).join(', ')] : [];
    const found = (c.foundIn || []).map(v => (typeof v === 'string' ? v : v.location || v.name)).filter(Boolean).slice(0, 5);
    const sets = (c.inSets || c.sets || []).map(v => (v.payout ? `${v.name}: награда $${v.payout.toLocaleString('en-US')}` : v.name));
    const price = c.sell || c.priceAvg;
    el.innerHTML = `<header>${escHtml(c.kind === 'key' ? String(c.name).split(' (')[0] : c.name || '')}</header><div class="body">${
      c.descRu ? `<p>${escHtml(c.descRu)}</p>` : ''}${
      block('Где применить', place)}${block('Где найти', found)}${block('Коллекции', sets)}${
      price ? `<footer>Стоимость ~ $${price.toLocaleString('en-US')}</footer>` : ''}</div>`;
    el.classList.add('game');
  }

  window.overlayApi.on('loot:enable', on => (on ? start().catch(e => { starting = false; showToast(`Захват экрана: ${e.message}`); }) : stop()));
  window.overlayApi.on('loot:cursor', hover);
  window.overlayApi.on('loot:rescan', () => rescan().catch(e => showToast(e.message)));
})();
