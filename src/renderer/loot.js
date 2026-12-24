/* Живая подсветка предметов коллекций и ключей + карточка при наведении. Использует renderIntel из overlay.js. */
(() => {
  const root = document.getElementById('highlights');
  const video = document.createElement('video');
  let worker = null, timer = null, busy = false, boxes = [], shown = null, shownAt = null, shownBox = null, cardSeq = 0;
  let stream = null, starting = false, cursor = null, scale = 1;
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
    shown = null; shownAt = null; shownBox = null;
    cardSeq++;
    cursor = null;
    open = false;
    found = 0;
    nodes.clear();
    root.textContent = '';
    const pill = document.getElementById('intel-pill');
    if (pill) pill.dataset.found = '';
    hideIntelCard('loot'); // карточку OCR-подсказки не трогаем
  }

  /**
   * Курсор главного процесса (loot:cursor, ~60 раз в секунду): показать/скрыть карточку
   * предмета под курсором. Карточка OCR (владелец 'intel') приоритетнее: пока она на
   * экране, слой подсветки её не перетирает и не гасит.
   */
  async function hover({ x, y }) {
    cursor = { x, y };
    const b = boxes.find(b => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h);
    const id = b ? b.id : null;

    if (!id) {
      if (intelCardOwnerNow() === 'intel') {
        // Карточку показывает OCR — своё состояние сбрасываем, чужую карточку не прячем.
        shown = null; shownAt = null; shownBox = null;
        return;
      }
      // Кадр мог на мгновение не распознать ту же плитку (анимация, перекрытие, смена цифр):
      // пока курсор в пределах её рамки (с запасом 8px), карточку не прячем.
      if (
        shown &&
        shownBox &&
        x >= shownBox.x - 8 && x <= shownBox.x + shownBox.w + 8 &&
        y >= shownBox.y - 8 && y <= shownBox.y + shownBox.h + 8
      ) return;
      if (shown != null) {
        shown = null; shownAt = null; shownBox = null;
        cardSeq++;
        hideIntelCard('loot'); // скроет, только если карточка принадлежит подсветке
      }
      return;
    }

    const at = `${id}@${Math.round(b.x)},${Math.round(b.y)}`;
    if (at === shownAt) { shownBox = b; return; }
    if (intelCardOwnerNow() === 'intel') {
      // Пока показана OCR-карточка, свою не рисуем; вернёмся, когда она скроется.
      shown = null; shownAt = null; shownBox = null;
      return;
    }
    shown = id; shownAt = at; shownBox = b;
    const seq = ++cardSeq;
    const card = await window.overlayApi.lootCard(id);
    if (seq !== cardSeq || shownAt !== at || !card) return; // курсор уже ушёл или карточка не собралась
    const ok = renderIntel({ card, x, y, ttlSec: 3600 }, 'loot');
    if (!ok) {
      if (intelCardOwnerNow() === 'intel') { shown = null; shownAt = null; shownBox = null; }
      return;
    }
    gameStyle(card);
    // Игровая подсказка стоит слева от ячейки и занимает ~19% ширины экрана: нашу ставим ещё левее.
    const el = document.getElementById('intel-card');
    const W = window.innerWidth, H = window.innerHeight;
    let left = b.x - W * 0.195 - el.offsetWidth * 1.15 - 12, top = b.y - H * 0.06;
    if (left < 8) { left = Math.max(8, Math.min(b.x - W * 0.195, Math.min(...boxes.map(v => v.x)) - el.offsetWidth * 1.15 - 12)); top = b.y + H * 0.14; } // не помещается — под подсказкой
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(Math.max(8, Math.min(top, H - el.offsetHeight * 1.15 - 8)))}px`;
  }

  // Карточка в стиле игровой подсказки (как в мокапах): иконка в рамке редкости, заголовок,
  // описание, «где применить» для ключей, «где найти», коллекции с наградами и цена.
  function gameStyle(c) {
    const el = document.getElementById('intel-card');
    if (!el) return;
    const money = n => '$' + Math.round(Number(n) || 0).toLocaleString('en-US');
    const clean = v => (typeof v === 'string' ? v : (v && (v.location || v.name)) || '');
    const block = (title, list) => (list.length ? `<h4>${title}</h4><p>${list.map(escHtml).join('<br>')}</p>` : '');
    const isKey = c.kind === 'key';
    const title = isKey ? String(c.name || '').split(' (')[0] : c.name || '';
    const tag = isKey && c.tagRu && !String(title).toLowerCase().startsWith(String(c.tagRu).toLowerCase()) ? c.tagRu : isKey ? '' : c.category;
    const sub = [c.rarity, tag].filter(Boolean).join(' · ');

    const use = [];
    if (isKey && c.place) {
      const loc = [c.place.location, c.place.doorRu].filter(Boolean).join(', ');
      if (loc) use.push(loc);
      if (c.place.haul) use.push(`Хаул ${money(c.place.haul.min)}–${money(c.place.haul.max)}`);
      for (const other of (c.also || []).slice(0, 3)) use.push(other);
      if ((c.places || []).length > 1) use.push(`…и ещё ${c.places.length - 1} ${c.places.length - 1 === 1 ? 'место' : 'мест'}`);
    }

    const found = [...new Set((c.foundIn || []).map(clean).filter(Boolean))].slice(0, 6);

    const sets = [];
    if (c.set && c.set.name) {
      const s = c.set;
      const prog = Number(s.total) > 0 ? ` (собрано ${Number(s.have) || 0}/${s.total})` : '';
      sets.push(`${s.name} — награда ${money(s.payout)}${prog}`);
    }
    for (const s of c.otherSets || []) sets.push(`${s.name} — награда ${money(s.payout)}`);
    for (const s of c.inSets || c.sets || []) sets.push(`${s.name}${Number(s.payout) > 0 ? ` — награда ${money(s.payout)}` : ''}`);

    let desc = String(c.descRu || c.desc || '').trim();
    if (desc.length > 260) desc = desc.slice(0, 257) + '…';

    const prices = [];
    if (Number(c.sell) > 0) prices.push(`скупщику ${money(c.sell)}`);
    else if (Number(c.price) > 0) prices.push(money(c.price));
    else if (Number(c.priceAvg) > 0) prices.push(`в среднем ${money(c.priceAvg)}`);
    if (Number(c.buy) > 0 && Number(c.sell) > 0 && Number(c.buy) !== Number(c.sell)) prices.push(`у торговца ${money(c.buy)}`);

    const icon = c.img
      ? `<img src="${escHtml(c.img)}" alt="">`
      : `<span class="gi-noimg">${escHtml(String(title || '?').trim().charAt(0).toUpperCase() || '?')}</span>`;
    el.innerHTML = `<header><span class="gi-ico">${icon}</span><span class="gi-main"><span class="gi-title">${escHtml(title)}</span>${
      sub ? `<span class="gi-sub">${escHtml(sub)}</span>` : ''}</span></header><div class="body">${
      desc ? `<p class="gi-desc">${escHtml(desc)}</p>` : ''}${
      block('Где применить', use)}${block('Где найти', found)}${block('В каких коллекциях', sets)}${
      c.note ? `<p class="gi-note">${escHtml(c.note)}</p>` : ''}${
      prices.length ? `<footer>${escHtml(prices.join(' · '))}</footer>` : ''}</div>`;
    el.classList.add('game');
  }

  window.overlayApi.on('loot:enable', on => (on ? start().catch(e => showToast(`Захват экрана: ${e.message}`)) : stop()));
  window.overlayApi.on('loot:cursor', hover);
  window.overlayApi.on('loot:rescan', () => rescan().catch(e => showToast(e.message)));
})();
