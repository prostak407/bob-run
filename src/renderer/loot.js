/* Живая подсветка предметов коллекций и ключей + карточка при наведении. Использует renderIntel из overlay.js. */
(() => {
  const root = document.getElementById('highlights');
  const video = document.createElement('video');
  let worker = null, timer = null, busy = false, boxes = [], shown = null, stream = null, starting = false, cursor = null, scale = 1;
  let running = false, open = false, found = 0, scanDone = null, scaleSeen = 1;
  const nodes = new Map(); // геометрия рамки -> DOM-элемент (переиспользуем, чтобы не пересоздавать каждый кадр)
  const isKeyId = id => /(^|_)(key|lockpick)(_|$)/i.test(id);

  function draw(hits, isOpen) {
    const k = scale;
    const pill = document.getElementById('intel-pill');
    if (pill) pill.dataset.found = isOpen ? `v6 · найдено: ${hits.length}` : 'v6 · жду инвентарь';
    boxes = hits.map(h => ({ id: h.id, wanted: h.wanted, x: h.x * k, y: h.y * k, w: h.w * k, h: h.h * k }));
    if (k !== scaleSeen) { // окно изменило размер — старые рамки пересоздадим
      scaleSeen = k;
      root.textContent = '';
      nodes.clear();
    }
    const seen = new Set();
    for (const h of hits) {
      const key = `${h.x},${h.y},${h.w},${h.h}`;
      const cls = `neon${isKeyId(h.id) ? ' key' : ''}${h.wanted ? '' : ' other'}`;
      let n = nodes.get(key);
      if (!n) {
        const el = document.createElement('div');
        el.className = cls;
        el.style.left = `${h.x * k}px`;
        el.style.top = `${h.y * k}px`;
        el.style.width = `${h.w * k}px`;
        el.style.height = `${h.h * k}px`;
        root.appendChild(el);
        n = { el, cls, id: h.id, wanted: h.wanted };
        nodes.set(key, n);
      } else if (n.cls !== cls || n.id !== h.id || n.wanted !== h.wanted) {
        n.el.className = cls;
        n.cls = cls; n.id = h.id; n.wanted = h.wanted;
      }
      seen.add(key);
    }
    for (const [key, n] of nodes) {
      if (!seen.has(key)) { n.el.remove(); nodes.delete(key); }
    }
  }

  function schedule() {
    if (!running) return;
    clearTimeout(timer);
    // Пока инвентарь открыт, смотрим часто; закрыт — редко, чтобы не грузить игру.
    timer = setTimeout(tick, open ? (found ? 250 : 300) : 600);
  }

  async function tick() {
    timer = null;
    if (!running) return;
    if (!busy && video.videoWidth) {
      busy = true;
      let bitmap = null;
      try { bitmap = await createImageBitmap(video); } catch { bitmap = null; }
      if (!running || !worker) { busy = false; return; }
      if (!bitmap) { busy = false; schedule(); return; }
      const k = window.innerWidth / video.videoWidth;
      scale = k;
      worker.postMessage({ bitmap, cursor: cursor && { x: cursor.x / k, y: cursor.y / k } }, [bitmap]);
      return; // следующий тик запланирует ответ воркера
    }
    schedule();
  }

  function onWorkerMessage(e) {
    busy = false;
    if (!running) return;
    const d = e.data || {};
    open = !!d.open;
    const hits = d.hits || [];
    found = hits.length;
    draw(hits, open);
    if (scanDone) { const r = scanDone; scanDone = null; r(); }
    schedule();
  }

  function onWorkerError(e) {
    busy = false;
    if (!running) return;
    showToast(`Сканер: ${(e && e.message) || 'ошибка распознавания'}`);
    schedule();
  }

  // Alt+F: распознать заново и сохранить кадр, который видит сканер.
  async function rescan() {
    await start();
    if (!running || !video.videoWidth) return;
    worker.postMessage({ reset: true });
    const c = document.createElement('canvas');
    c.width = video.videoWidth;
    c.height = video.videoHeight;
    c.getContext('2d').drawImage(video, 0, 0);
    window.overlayApi.lootSave(c.toDataURL('image/png'));
    await new Promise(res => {
      scanDone = res;
      setTimeout(() => { if (scanDone === res) { scanDone = null; res(); } }, 2000);
    });
    showToast(`Сканер: найдено ${found}`);
  }

  async function start() {
    if (running || starting) return;
    starting = true;
    try {
      const init = await window.overlayApi.lootInit();
      worker = new Worker('loot-worker.js');
      worker.onmessage = onWorkerMessage;
      worker.onerror = onWorkerError;
      worker.postMessage(init);
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: init.sourceId, maxFrameRate: 4, maxWidth: 2560, maxHeight: 1600 } },
      });
      video.srcObject = stream;
      await video.play();
      running = true;
      busy = false; open = false; found = 0;
      schedule();
    } catch (e) {
      stop();
      throw e;
    } finally {
      starting = false;
    }
  }

  function stop() {
    running = false;
    clearTimeout(timer);
    timer = null;
    busy = false;
    scanDone = null;
    worker?.terminate();
    worker = null;
    stream?.getTracks().forEach(t => t.stop());
    stream = null;
    video.srcObject = null;
    boxes = [];
    shown = null;
    cursor = null;
    open = false;
    found = 0;
    nodes.clear();
    root.textContent = '';
    const pill = document.getElementById('intel-pill');
    if (pill) pill.dataset.found = '';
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

  window.overlayApi.on('loot:enable', on => (on ? start().catch(e => showToast(`Захват экрана: ${e.message}`)) : stop()));
  window.overlayApi.on('loot:cursor', hover);
  window.overlayApi.on('loot:rescan', () => rescan().catch(e => showToast(e.message)));
})();
