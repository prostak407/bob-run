/* Живая подсветка предметов коллекций и ключей + карточка при наведении. Использует renderIntel из overlay.js. */
(() => {
  const root = document.getElementById('highlights');
  const video = document.createElement('video');
  let worker = null, timer = null, busy = false, boxes = [], shown = null, stream = null, starting = false, cursor = null, scale = 1;

  let colors = {}, prices = {};
  const sum = list => list.reduce((s, b) => s + (prices[b.id] || 0), 0);
  const money$ = v => `$${v.toLocaleString('en-US')}`;

  function draw(hits) {
    const k = scale;
    const pill = document.getElementById('intel-pill');
    if (pill) pill.dataset.found = `v12 · найдено: ${hits.length}${hits.length ? ` · сумка ${money$(sum(hits))}, в коллекции ${money$(sum(hits.filter(h => colors[h.id])))}` : ''}`;
    boxes = hits.map(h => ({ id: h.id, wanted: h.wanted, x: h.x * k, y: h.y * k, w: h.w * k, h: h.h * k }));
    root.innerHTML = boxes
      .map(b => `<div class="neon ${/key/.test(b.id) ? 'key' : ''} ${b.wanted ? '' : 'other'}" style="${colors[b.id] ? `border-color:${colors[b.id]};box-shadow:0 0 6px 1px ${colors[b.id]},inset 0 0 8px ${colors[b.id]};border-width:2px;` : ''}left:${b.x}px;top:${b.y}px;width:${b.w}px;height:${b.h}px"></div>`)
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
    if (timer) timer = setTimeout(tick, 120);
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
    setTimeout(() => {
      window.overlayApi.lootFound(boxes.map(b => b.id));
      showToast(`Сканер: найдено ${boxes.length}, стоимость ${money$(sum(boxes))}`);
    }, 1200);
  }

  async function start() {
    if (timer || starting) return;
    starting = true;
    const init = await window.overlayApi.lootInit();
    worker = new Worker('loot-worker.js');
    worker.onmessage = e => { if (e.data.done) busy = false; found = e.data.hits.length; draw(e.data.hits); };
    colors = init.colors;
    prices = init.prices;
    worker.postMessage(init);
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: init.sourceId, maxFrameRate: 10, maxWidth: 2560, maxHeight: 1600 } },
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
    const k = Math.min(1.1, (H - 16) / el.offsetHeight); // длинная карточка сжимается под экран
    el.style.transform = `scale(${k})`;
    let left = b.x - W * 0.195 - el.offsetWidth * k - 12, top = b.y - H * 0.06;
    if (left < 8) { left = Math.max(8, Math.min(b.x - W * 0.195, Math.min(...boxes.map(v => v.x)) - el.offsetWidth * k - 12)); top = b.y + H * 0.14; } // не помещается — под подсказкой
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(Math.max(8, Math.min(top, H - el.offsetHeight * k - 8)))}px`;
  }

  // Карточка в стиле игровой подсказки со всем, что есть о предмете в базе.
  function gameStyle(c) {
    const el = document.getElementById('intel-card');
    const usd = v => `$${Number(v).toLocaleString('en-US')}`;
    const block = (title, html) => (html ? `<h4>${title}</h4>${html}` : '');
    const pic = (t, cls = '') => (t.img ? `<img class="${cls}" src="${escHtml(t.img)}" alt="">` : `<i class="${cls}"></i>`);
    const tiles = list => (list?.length ? `<div class="tiles">${list.slice(0, 10).map(t =>
      `<figure class="${t.have ? 'have' : ''}">${pic(t)}<figcaption>${t.have ? '✓ ' : ''}${escHtml(t.name)}${t.qty > 1 ? ` ×${t.qty}` : ''}</figcaption></figure>`).join('')}</div>` : '');
    const p = c.place;
    const sets = (c.sets || []).map(s => `<p>${escHtml(s.name)} — награда ${usd(s.payout)} · есть ${s.items.filter(i => i.have).length} из ${s.items.length}</p>${tiles(s.items)}`).join('');
    const at = c.at ? `<figure class="hero">${pic(c.at)}<figcaption>${escHtml([p.location, p.doorRu].filter(Boolean).join(', '))}</figcaption></figure>${
      c.at.inside.length ? `<ul class="inside">${c.at.inside.slice(0, 5).map(t => `<li>${escHtml(t)}</li>`).join('')}</ul>` : ''}` : '';
    const where = c.where?.length ? `<div class="places">${c.where.slice(0, 4).map(w => `<figure>${pic(w)}<figcaption>${escHtml(w.name)}</figcaption></figure>`).join('')}</div>${
      c.where.length > 4 ? `<p class="more">и ещё мест: ${c.where.length - 4}</p>` : ''}` : '';
    const advice = c.sets?.length ? 'Оставить для коллекции' : c.kind === 'key' ? 'Сохранить и открыть сейф' : /Ценности/.test(c.category || '') ? 'Можно продать' : '';
    const prices = [['Продажа', c.sell], ['Рынок', c.priceAvg], ['Покупка', c.buy]].filter(v => v[1])
      .map(([k, v]) => `<div><span>${k}</span><b>${usd(v)}</b></div>`).join('');
    el.innerHTML = `<header>${pic(c, 'icon')}<div>${escHtml(c.kind === 'key' ? String(c.name).split(' (')[0] : c.name || '')}
      <small>${escHtml([c.rarity, c.category || c.tagRu].filter(Boolean).join(' · '))}</small></div></header><div class="body">${
      advice ? `<div class="advice">${advice}</div>` : ''}<div class="prices">${prices}</div>${
      block('Где применить', at)}${p?.haul?.max ? block('Добыча', `<p>${usd(p.haul.min)} – ${usd(p.haul.max)}</p>`) : ''}${
      block('Что взять с собой', tiles(c.bringPics))}${block('Что внутри', tiles(c.lootPics))}${
      block('Где найти', where)}${block('Коллекции', sets)}${
      c.descRu || c.desc ? `<p class="desc">${escHtml(c.descRu || c.desc)}</p>` : ''}</div>`;
    el.classList.add('game');
  }

  window.overlayApi.on('loot:enable', on => (on ? start().catch(e => { starting = false; showToast(`Захват экрана: ${e.message}`); }) : stop()));
  window.overlayApi.on('loot:cursor', hover);
  window.overlayApi.on('loot:rescan', () => rescan().catch(e => showToast(e.message)));
})();
