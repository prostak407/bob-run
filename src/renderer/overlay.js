'use strict';
/**
 * Логика прозрачного оверлея поверх игры (окно #panel, #highlights, #intel-card и т.д.).
 *
 * Отвечает за:
 *  - панель таймеров в углу: отрисовка по событиям timers:update, кнопки +1 мин / перезапуск / стоп,
 *    звук и тост при завершении (timers:done); группировку таймеров по группам при overlay.groupTimers;
 *  - подсветку находок OCR-сканера (overlay:highlights): рамка + подпись с иконкой, ценой и сетом;
 *  - карточки «Подсказок при наведении» (intel:update): ключ (где использовать, хаул, что взять, лут),
 *    группа одноимённых ключей, предмет коллекции/сет или предмет каталога;
 *  - «сквозные» клики: окно игнорирует мышь везде, кроме видимой панели таймеров.
 *
 * Состояние приходит из главного процесса (overlay:config, timers:*, scan/record/intel); сам оверлей
 * в файлы не пишет, только шлёт команды через window.overlayApi.
 */
const api = window.overlayApi;

let cfg = {
  overlay: { timersVisible: true, scale: 1, groupTimers: false, corner: 'top-right' },
  scanner: { showPrices: true, ttlSec: 12 },
  intel: { hover: true, hotkey: 'Alt+V' },
  sound: true,
};

let timers = [];
let ignoring = true;

const $ = id => document.getElementById(id);
const panel = $('panel');
const list = $('timer-list');
const rows = new Map();

const GROUP_LABEL = {
  grow: 'Гроу-рум',
  cargo: 'Карго',
  cook: 'Готовка',
  lab: 'Лаборатория',
  auto: 'Авто',
  custom: 'Таймеры',
};

/** Форматирует остаток в мс как «мм:сс» или «ч:мм:сс»; округление вверх, чтобы 0 показывался только в конце. */
function fmtClock(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(sec).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/**
 * Переключает режим «мышь сквозь окно». true — клики уходят в игру (обычное состояние),
 * false — оверлей ловит мышь (курсор над панелью таймеров, видны кнопки).
 * Дублирующие вызовы не шлём, чтобы не дёргать main без нужды.
 */
function setIgnore(v) {
  v = !!v;
  if (v === ignoring) return;
  ignoring = v;
  api.ignoreMouse(v);
}

/* ------------------------------------------------------------- sound */

let audioCtx = null;

/** Тройной сигнал готовности таймера через Web Audio (работает без пользовательского жеста благодаря autoplay-policy). */
function beep() {
  if (!cfg.sound) return;
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const t0 = audioCtx.currentTime;
    [0, 0.2, 0.4].forEach((off, i) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.value = i === 2 ? 1174 : 880;
      gain.gain.setValueAtTime(0.0001, t0 + off);
      gain.gain.exponentialRampToValueAtTime(0.32, t0 + off + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + off + 0.17);
      osc.connect(gain).connect(audioCtx.destination);
      osc.start(t0 + off);
      osc.stop(t0 + off + 0.2);
    });
  } catch {
    /* звук недоступен — не страшно */
  }
}

let toastTimer = null;
/** Показать всплывающее уведомление внизу оверлея; повторный вызов перезапускает анимацию и таймер. */
function showToast(text) {
  const el = $('toast');
  el.textContent = text;
  el.hidden = false;
  el.style.animation = 'none';
  void el.offsetWidth;
  el.style.animation = '';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, 6000);
}

/* ------------------------------------------------------------- timers */

/**
 * Список таймеров для отображения. В обычном режиме — как пришёл из main;
 * при overlay.groupTimers=true таймеры одной группы сворачиваются в одну строку:
 * остаток — минимальный в группе, длительность — максимальная, счётчик ×N.
 */
function effectiveTimers() {
  if (!cfg.overlay.groupTimers) return timers;
  const groups = new Map();
  for (const t of timers) {
    const g = t.group || 'custom';
    const cur = groups.get(g);
    if (!cur) {
      groups.set(g, {
        id: `group:${g}`,
        label: GROUP_LABEL[g] || g,
        grouped: true,
        timers: [t],
      });
    } else {
      cur.timers.push(t);
    }
  }
  return Array.from(groups.values()).map(g => {
    const remainingMs = Math.min(...g.timers.map(t => t.remainingMs));
    const totalMs = Math.max(...g.timers.map(t => t.durationSec * 1000));
    return {
      id: g.id,
      label: g.label,
      grouped: true,
      count: g.timers.length,
      remainingMs,
      totalMs,
      done: remainingMs <= 0,
    };
  });
}

/** Создаёт DOM-строку таймера один раз; дальше updateRow только обновляет текст/полосу. */
function createRow(it) {
  const el = document.createElement('div');
  el.className = 'timer-row';
  el.dataset.id = it.id;

  const bar = document.createElement('div');
  bar.className = 'bar';
  const rem = document.createElement('span');
  rem.className = 't-rem';
  const label = document.createElement('span');
  label.className = 't-label';
  const badge = document.createElement('span');
  badge.className = 'badge';
  badge.hidden = true;
  el.append(bar, rem, label, badge);

  if (!it.grouped) {
    const defs = [
      ['add', '+1м', 'Добавить минуту'],
      ['restart', '↻', 'Перезапустить'],
      ['stop', '✕', 'Остановить'],
    ];
    for (const [act, text, title] of defs) {
      const b = document.createElement('button');
      b.className = 't-btn';
      b.dataset.act = act;
      b.title = title;
      b.textContent = text;
      el.appendChild(b);
    }
  }
  return el;
}

/** Обновляет полосу прогресса, часы, подпись и бейдж группы у существующей строки. */
function updateRow(el, it) {
  const total = (it.totalMs || it.durationSec * 1000) || 1000;
  const elapsed = Math.min(1, Math.max(0, 1 - it.remainingMs / total));
  el.querySelector('.bar').style.width = `${(elapsed * 100).toFixed(1)}%`;
  const rem = el.querySelector('.t-rem');
  rem.textContent = it.done ? 'ГОТОВО' : fmtClock(it.remainingMs);
  el.querySelector('.t-label').textContent = it.label;
  const badge = el.querySelector('.badge');
  if (it.grouped) {
    badge.hidden = false;
    badge.textContent = `×${it.count}`;
  }
  el.classList.toggle('done', !!it.done);
}

let emptyEl = null;

/**
 * Перерисовывает панель таймеров: скрывает её по overlay.timersVisible, показывает заглушку
 * «Нет активных таймеров», удаляет исчезнувшие строки и переставляет оставшиеся по порядку.
 * DOM-узлы переиспользуются по id, чтобы анимация и кнопки не мигали при каждом тике.
 */
function renderTimers() {
  const visible = !!cfg.overlay.timersVisible;
  panel.hidden = !visible;
  if (!visible) return;

  const items = effectiveTimers();

  if (!items.length) {
    for (const el of rows.values()) el.remove();
    rows.clear();
    if (!emptyEl) {
      emptyEl = document.createElement('div');
      emptyEl.className = 'panel-empty';
      emptyEl.textContent = 'Нет активных таймеров';
    }
    if (!list.contains(emptyEl)) list.appendChild(emptyEl);
    return;
  }
  if (emptyEl && emptyEl.parentNode) emptyEl.remove();

  const ids = new Set(items.map(i => i.id));
  for (const [id, el] of rows) {
    if (!ids.has(id)) {
      el.remove();
      rows.delete(id);
    }
  }
  items.forEach((it, idx) => {
    let el = rows.get(it.id);
    if (!el) {
      el = createRow(it);
      rows.set(it.id, el);
    }
    updateRow(el, it);
    const at = list.children[idx];
    if (at !== el) list.insertBefore(el, at || null);
  });
}

// Кнопки на строке таймера: +1 минута, перезапуск, остановка (команды уходят в main).
list.addEventListener('click', e => {
  const btn = e.target.closest('button[data-act]');
  if (!btn) return;
  const row = btn.closest('.timer-row');
  if (!row) return;
  const id = row.dataset.id;
  if (btn.dataset.act === 'add') api.addTime(id, 60);
  else if (btn.dataset.act === 'restart') api.restartTimer(id);
  else if (btn.dataset.act === 'stop') api.stopTimer(id);
});

/* ------------------------------------------------------------- highlights */

let hlTimer = null;

/**
 * Подсветка находок OCR-сканера: для каждого хита рисует рамку по bbox (координаты экрана)
 * и подпись с иконкой, названием, ценой и названием сета. Если рамка у верхнего края,
 * подпись переносится под неё. Через ttlSec (или scanner.ttlSec) подсветка гаснет сама;
 * пустой payload/clear очищает слой немедленно.
 */
function renderHighlights(payload) {
  const root = $('highlights');
  clearTimeout(hlTimer);
  root.innerHTML = '';
  if (!payload || payload.clear) return;

  const hits = payload.hits || [];
  for (const h of hits) {
    const d = document.createElement('div');
    d.className = 'hl';
    d.style.setProperty('--c', h.color || '#ff9f1c');
    const pad = 3;
    d.style.left = `${h.bbox.x - pad}px`;
    d.style.top = `${h.bbox.y - pad}px`;
    d.style.width = `${h.bbox.w + pad * 2}px`;
    d.style.height = `${h.bbox.h + pad * 2}px`;

    const lab = document.createElement('div');
    lab.className = 'hl-label';
    if (h.img) {
      const ic = document.createElement('img');
      ic.className = 'hl-ic';
      ic.src = h.img;
      ic.alt = '';
      lab.appendChild(ic);
    }
    const name = document.createElement('span');
    name.textContent = h.name;
    lab.appendChild(name);

    if (h.showPrice && Number(h.price) > 0) {
      const price = document.createElement('span');
      price.className = 'price';
      price.textContent = `$${Number(h.price).toLocaleString('en-US')}`;
      lab.appendChild(price);
    }
    if (h.setName) {
      const set = document.createElement('span');
      set.className = 'set';
      set.textContent = h.setName;
      lab.appendChild(set);
    }
    if (h.bbox.y < 46) {
      lab.style.bottom = 'auto';
      lab.style.top = '100%';
      lab.style.marginTop = '4px';
      lab.style.marginBottom = '0';
    }
    d.appendChild(lab);
    root.appendChild(d);
  }

  const ttl = Number(payload.ttlSec ?? cfg.scanner.ttlSec) || 0;
  if (hits.length && ttl > 0) {
    hlTimer = setTimeout(() => {
      root.innerHTML = '';
    }, ttl * 1000);
  }
}

/* ------------------------------------------------------------- intel (подсказки при наведении) */

/*
 * Карточка подсказки собирается в main (intel-core.js → resolve()) и приходит готовым
 * объектом card: { kind: 'key' | 'keygroup' | 'set' | 'item', ... }. Оверлей только
 * раскладывает его по HTML-секциям (шапка с иконкой и ценами, KPI, чипы, списки, сетка
 * предметов сета), позиционирует рядом с курсором и списывает данные из DOM через escHtml,
 * чтобы текст с вики не мог сломать разметку.
 */
const intelCard = $('intel-card');
let intelHideTimer = null;
let intelCfgSeen = null;
// Кто сейчас показывает карточку: 'intel' — OCR-подсказка из main (ключи/события Alt+V),
// 'loot' — живая подсветка предметов по иконкам (loot.js). Нужен, чтобы слои не гасили
// и не перетирали карточку друг друга при каждом тике курсора.
let intelCardOwner = null;

/** Текущий владелец карточки подсказки (читает loot.js перед своей отрисовкой). */
function intelCardOwnerNow() {
  return intelCardOwner;
}

/** Экранирование пользовательских/вики-строк перед вставкой в innerHTML карточки. */
function escHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
}

/** Денежный формат карточки: «$1,234» (как в игре и на вики). */
function money(n) {
  return '$' + Math.round(Number(n) || 0).toLocaleString('en-US');
}

/** Диапазон «$min – $max» или одно число, если границы совпадают. */
function moneyRange(a, b) {
  const x = Math.round(Number(a) || 0);
  const y = Math.round(Number(b) || 0);
  return x === y ? money(x) : `${money(x)} – ${money(y)}`;
}

/** Русская форма множественного числа: plural(3, 'ключ', 'ключа', 'ключей'). */
function plural(n, one, few, many) {
  const a = Math.abs(Math.round(Number(n) || 0)) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b === 1) return one;
  if (b >= 2 && b <= 4) return few;
  return many;
}

/** Иконка предмета в списке; если картинки нет — буквенная заглушка (без битых img). */
function tileIcon(src, name, cls) {
  if (src) return `<img${cls ? ` class="${cls}"` : ''} src="${escHtml(src)}" alt="">`;
  const ch = String(name || '?').trim().charAt(0).toUpperCase() || '?';
  return `<span class="ic-noimg">${escHtml(ch)}</span>`;
}

/**
 * Шапка карточки: иконка, тег (категория/тип/КОЛЛЕКЦИЯ), редкость, название RU + EN,
 * цены скупщика и торговца (или средняя с вики). opts.tag переопределяет тег,
 * opts.extraPrice добавляет свою плашку (например, цену коллекции).
 */
function cardHead(c, opts) {
  opts = opts || {};
  const tag = opts.tag || c.tag || c.category || (c.kind === 'set' ? 'КОЛЛЕКЦИЯ' : 'ПРЕДМЕТ');
  const rar = c.rarity ? `<span class="ic-rar">${escHtml(c.rarity)}</span>` : '';
  const rows = [];
  if (c.sell != null && Number(c.sell) > 0) rows.push(`<span class="ic-price sell">Скупщику <b>${money(c.sell)}</b></span>`);
  if (c.buy != null && Number(c.buy) > 0) rows.push(`<span class="ic-price buy">У торговца <b>${money(c.buy)}</b></span>`);
  if (!rows.length && c.priceAvg != null && Number(c.priceAvg) > 0) {
    rows.push(`<span class="ic-price">Средняя <b>${money(c.priceAvg)}</b></span>`);
  }
  if (opts.extraPrice) rows.push(opts.extraPrice);
  const prices = rows.length ? `<div class="ic-prices">${rows.join('')}</div>` : '';
  const en = c.nameEn && c.nameEn !== c.name ? `<div class="ic-en">${escHtml(c.nameEn)}</div>` : '';
  return `<div class="ic-head">
    <div class="ic-ico">${c.img ? `<img src="${escHtml(c.img)}" alt="">` : escHtml(String(c.name || '?').trim().charAt(0).toUpperCase() || '?')}</div>
    <div class="ic-main">
      <div class="ic-tags"><span class="ic-tag">${escHtml(tag)}</span>${rar}</div>
      <div class="ic-name">${escHtml(c.name || '')}</div>
      ${en}
    </div>
    ${prices}
  </div>`;
}

function haulShort(p) {
  if (!p.haul) return '';
  return moneyRange(p.haul.min, p.haul.max);
}

/**
 * Карточка конкретного ключа (kind: 'key'). Секции:
 *  - «Где использовать»: локация + дверь/комната;
 *  - KPI: хаул (мин–макс), чистыми (за вычетом инструментов), стоимость инструментов;
 *  - чипы: USB-очки, сейфы, хранилище, наличные, золото, что нужно взять;
 *  - списки «Взять с собой» (с ценой покупки и временем вскрытия) и «Что внутри»;
 *  - следующая подсказка (следующая ID-карта и т.п.), дубли ключей, описание.
 */
function keyHtml(c) {
  const p = c.place;
  let out = cardHead(c);
  if (!p) return out + '<div class="ic-sec"><div class="ic-empty">Место использования не найдено.</div></div>';

  out += `<div class="ic-sec">
    <div class="ic-sec-h"><span>Где использовать</span>${p.type ? `<span class="r">${escHtml(p.type)}</span>` : ''}</div>
    <div class="ic-loc"><span>${escHtml(p.location || p.locationEn || '')}</span>${
      p.doorRu ? `<span class="ic-door">${escHtml(p.doorRu)}</span>` : ''
    }</div>`;

  const kpis = [];
  if (p.haul) {
    kpis.push(`<div class="ic-kpi ${p.haul.gold ? 'gold' : 'good'}"><span class="k">Хаул</span><span class="v">${moneyRange(p.haul.min, p.haul.max)}</span></div>`);
    if (p.haul.netMin !== p.haul.min || p.haul.netMax !== p.haul.max) {
      kpis.push(`<div class="ic-kpi"><span class="k">Чистыми</span><span class="v">${moneyRange(p.haul.netMin, p.haul.netMax)}</span></div>`);
    }
    if (Number(p.haul.cost) > 0) {
      kpis.push(`<div class="ic-kpi warn"><span class="k">Инструменты</span><span class="v">−${money(p.haul.cost)}</span></div>`);
    }
  } else {
    kpis.push('<div class="ic-kpi warn"><span class="k">Хаул</span><span class="v">без оценки</span></div>');
  }
  if (kpis.length) out += `<div class="ic-kpis">${kpis.join('')}</div>`;

  const chips = [];
  if (p.usb > 0) chips.push(`USB: +${p.usb} ${plural(p.usb, 'очко', 'очка', 'очков')}`);
  if (p.safes > 0) chips.push(`Сейфы: ${p.safes}`);
  if (p.vault) chips.push('Хранилище банка');
  if (p.cashPiles) chips.push(`Наличные: ${moneyRange(p.cashPiles.min, p.cashPiles.max)}`);
  if (p.safeLoot && p.safeLoot.count) {
    chips.push(`Сейфы (${p.safeLoot.count}): ${moneyRange(p.safeLoot.min, p.safeLoot.max)}`);
  }
  if (p.goldBars) {
    const gb = (p.loot || []).find(l => l.id === 'gold_bar_1');
    chips.push(`${p.goldBars} ${plural(p.goldBars, 'слиток', 'слитка', 'слитков')}${gb ? ` × ${money(gb.sell)}` : ''}`);
  }
  if (p.haul && p.haul.costLabel) chips.push(`Нужно: ${p.haul.costLabel}`);
  if (chips.length) out += `<div class="ic-chips">${chips.map(x => `<span class="ic-chip">${escHtml(x)}</span>`).join('')}</div>`;

  if (p.bullets && p.bullets.length) {
    out += `<ul class="ic-bullets">${p.bullets.map(b => `<li>${escHtml(b)}</li>`).join('')}</ul>`;
  }

  if (p.bring && p.bring.length) {
    out += `<div class="ic-sec"><div class="ic-sec-h"><span>Взять с собой</span><span class="r">${p.bring.length} ${plural(p.bring.length, 'позиция', 'позиции', 'позиций')}</span></div><div class="ic-rows">`;
    for (const b of p.bring) {
      const extra = [];
      if (b.n > 1) extra.push(`<span class="q">×${b.n}</span>`);
      if (b.time) extra.push(`<span class="meta">${escHtml(b.time)}</span>`);
      if (b.usb > 0) extra.push(`<span class="q">+${b.usb} ${plural(b.usb, 'очко', 'очка', 'очков')}</span>`);
      if (b.opt) extra.push('<span class="meta">необяз.</span>');
      out += `<div class="ic-bring-row ic-row">${tileIcon(b.img, b.name)}<span class="n">${escHtml(b.name)}</span>${extra.join('')}${
        Number(b.buy) > 0 ? `<span class="price">${money(b.buy)}</span>` : ''
      }</div>`;
    }
    out += '</div></div>';
  }

  if (p.loot && p.loot.length) {
    out += `<div class="ic-sec"><div class="ic-sec-h"><span>Что внутри</span><span class="r">${
      p.more ? `+ ещё ${p.more}` : `${p.loot.length} ${plural(p.loot.length, 'предмет', 'предмета', 'предметов')}`
    }</span></div><div class="ic-rows">`;
    for (const l of p.loot) {
      out += `<div class="ic-loot-row ic-row">${tileIcon(l.img, l.name)}<span class="n">${escHtml(l.name)}</span><span class="price">${money(l.sell)}</span></div>`;
    }
    if (p.more > 0) out += `<div class="ic-empty">…и ещё ${p.more} ${plural(p.more, 'предмет', 'предмета', 'предметов')}</div>`;
    out += '</div></div>';
  }

  if (p.nextKeyName || p.nextNoteRu) {
    out += `<div class="ic-next">${p.nextKeyName ? `<div>Дальше: <b>${escHtml(p.nextKeyName)}</b></div>` : ''}${
      p.nextNoteRu ? `<div>${escHtml(p.nextNoteRu)}</div>` : ''
    }</div>`;
  }

  if (c.twins && c.twins.length) {
    out += `<div class="ic-chips">${c.twins.map(t => `<span class="ic-chip">Тоже подходит: ${escHtml(t)}</span>`).join('')}</div>`;
  }
  if (c.also && c.also.length) {
    out += `<div class="ic-chips">${c.also.map(t => `<span class="ic-chip">Ещё: ${escHtml(t)}</span>`).join('')}</div>`;
  }
  if (c.foundIn && c.foundIn.length) {
    out += `<div class="ic-chips"><span class="ic-chip">Встречается: ${escHtml(c.foundIn.slice(0, 4).map(f => f.name).join(', '))}</span></div>`;
  }
  if (c.descRu || c.desc) {
    out += `<div class="ic-sec"><div class="ic-desc">${escHtml(c.descRu || c.desc)}</div></div>`;
  }
  return out;
}

/**
 * Карточка группы одноимённых ключей (kind: 'keygroup'): «Room Key», «Safe Key», «Keycard»,
 * «ID Card» и т.п. Показывает до 8 мест использования: локацию/дверь, хаул, USB и
 * с каким буром/инструментом туда идти; остальные места — «наведите на конкретный ключ».
 */
function keygroupHtml(c) {
  const rows = c.rows || [];
  const max = 8;
  let out = cardHead({ name: c.title, nameEn: c.titleEn, img: c.img, tag: c.tag });
  out += `<div class="ic-sec"><div class="ic-sec-h"><span>Где использовать</span><span class="r">${c.count} ${plural(c.count, 'ключ', 'ключа', 'ключей')} · ${rows.length} ${plural(rows.length, 'место', 'места', 'мест')}</span></div><div class="ic-rows">`;
  for (const r of rows.slice(0, max)) {
    const drills = (r.bring || []).filter(b => b.kind === 'drill');
    const drillTxt = drills.length
      ? drills.map(b => `${b.name}${b.n > 1 ? ` ×${b.n}` : ''}${b.time ? ` · ${b.time}` : ''}`).join(', ')
      : 'без бура';
    const sub = [r.location, r.doorRu].filter(Boolean).join(' · ');
    const extra = [r.usb > 0 ? `USB +${r.usb}` : '', drillTxt].filter(Boolean).join(' · ');
    const haul = r.haul ? moneyRange(r.haul.min, r.haul.max) : 'без оценки';
    out += `<div class="ic-kg-row">
      <div class="ic-kg-top"><span class="ic-kg-name">${escHtml(r.keyName || '')}</span><span class="ic-kg-haul">${haul}</span></div>
      <div class="ic-kg-sub"><b>${escHtml(sub)}</b>${extra ? ` · ${escHtml(extra)}` : ''}</div>
    </div>`;
  }
  if (rows.length > max) {
    out += `<div class="ic-empty">…и ещё ${rows.length - max} ${plural(rows.length - max, 'место', 'места', 'мест')} — наведите на конкретный ключ</div>`;
  }
  out += '</div></div>';
  return out;
}

/** Чипы «Где найти»: до limit названий мест, остальные сворачиваются в «+N». */
function placesChips(foundIn, limit) {
  const list = foundIn || [];
  if (!list.length) return '';
  const names = list.slice(0, limit || 6).map(f => f.nameEn && !f.name ? f.nameEn : f.name).filter(Boolean);
  const more = list.length - names.length;
  return `<div class="ic-sec"><div class="ic-sec-h"><span>Где найти</span><span class="r">${list.length} ${plural(list.length, 'место', 'места', 'мест')}</span></div><div class="ic-chips">${names
    .map(n => `<span class="ic-chip">${escHtml(n)}</span>`)
    .join('')}${more > 0 ? `<span class="ic-chip">+${more}</span>` : ''}</div></div>`;
}

/**
 * Карточка предмета коллекции (kind: 'set'): сет (название, сколько собрано из скольких,
 * выплата за полный сет, цена коллекции), прогресс-бар, плитки всех позиций сета с
 * иконками (собранные — яркие с ✓, текущий предмет — рамка, остальные — приглушённые),
 * другие сеты с этим предметом, места находки и описание.
 */
function setHtml(c) {
  const s = c.set || {};
  const items = s.items || [];
  const pct = s.total ? Math.round((s.have / s.total) * 100) : 0;
  let out = cardHead(c, { tag: 'КОЛЛЕКЦИЯ' });
  out += `<div class="ic-sec">
    <div class="ic-sec-h"><span>Сет «${escHtml(s.name || '')}»</span><span class="r">${s.have}/${s.total}${s.total && s.have >= s.total ? ' — собран' : ''}</span></div>
    <div class="ic-kpis">
      <div class="ic-kpi gold"><span class="k">Выплата за сет</span><span class="v">${money(s.payout)}</span></div>
      <div class="ic-kpi ${s.total && s.have >= s.total ? 'good' : ''}"><span class="k">Собрано</span><span class="v">${s.have} из ${s.total}</span></div>
      <div class="ic-kpi"><span class="k">Цена коллекции</span><span class="v">${money(c.price)}</span></div>
    </div>
    <div class="ic-progress"><i style="width:${pct}%"></i></div>
    <div class="ic-grid">${items
      .map(
        i => `<div class="ic-tile ${i.on ? 'on' : ''} ${i.me ? 'me' : ''}">${tileIcon(i.img, i.name)}<span class="tn">${escHtml(i.name)}${
          Number(i.qty) > 1 ? ` ×${i.qty}` : ''
        }</span>${i.on ? '<span class="tm">✓</span>' : ''}</div>`,
      )
      .join('')}</div>
  </div>`;
  if (c.otherSets && c.otherSets.length) {
    out += `<div class="ic-sec"><div class="ic-sec-h"><span>Есть и в других сетах</span></div><div class="ic-rows">${c.otherSets
      .map(
        o =>
          `<div class="ic-row"><span class="n">${escHtml(o.name)}</span><span class="meta">${o.have}/${o.total}</span><span class="price">${money(o.payout)}</span></div>`,
      )
      .join('')}</div></div>`;
  }
  out += placesChips(c.foundIn, 6);
  if (c.descRu || c.desc) {
    const d = c.descRu || c.desc;
    out += `<div class="ic-sec"><div class="ic-desc">${escHtml(d.length > 220 ? d.slice(0, 217) + '…' : d)}</div></div>`;
  }
  return out;
}

/** Карточка обычного предмета каталога (kind: 'item'): цены, открытие, заметка, описание, где найти, сеты. */
function itemHtml(c) {
  let out = cardHead(c, { tag: c.tag || c.category || 'ПРЕДМЕТ' });
  const chips = [];
  if (c.category && c.category !== c.tag && c.tag) chips.push(c.category);
  if (c.unlock != null && Number(c.unlock) > 0) chips.push(`Открытие: ${money(c.unlock)}`);
  if (c.priceAvg != null && Number(c.priceAvg) > 0 && Number(c.sell) > 0) chips.push(`Средняя: ${money(c.priceAvg)}`);
  if (chips.length) out += `<div class="ic-chips">${chips.map(x => `<span class="ic-chip">${escHtml(x)}</span>`).join('')}</div>`;
  if (c.note) out += `<div class="ic-next"><div>${escHtml(c.note)}</div></div>`;
  if (c.descRu || c.desc) {
    const d = c.descRu || c.desc;
    out += `<div class="ic-sec"><div class="ic-sec-h"><span>Описание</span></div><div class="ic-desc">${escHtml(
      d.length > 260 ? d.slice(0, 257) + '…' : d,
    )}</div></div>`;
  }
  out += placesChips(c.foundIn, 6);
  if (c.inSets && c.inSets.length) {
    out += `<div class="ic-sec"><div class="ic-sec-h"><span>Входит в сеты</span></div><div class="ic-rows">${c.inSets
      .map(
        s =>
          `<div class="ic-row"><span class="n">${escHtml(s.name)}</span><span class="price">${money(s.payout)}</span></div>`,
      )
      .join('')}</div></div>`;
  }
  return out;
}

/** Диспетчер: выбирает шаблон карточки по kind из intel-core.js. */
function intelCardHTML(c) {
  if (c.kind === 'key') return keyHtml(c);
  if (c.kind === 'keygroup') return keygroupHtml(c);
  if (c.kind === 'set') return setHtml(c);
  return itemHtml(c);
}

/**
 * Скрывает карточку подсказки и очищает её DOM.
 * source ограничивает скрытие владельцем: 'loot' не трогает карточку OCR, 'intel' —
 * карточку подсветки. Без source (или при выключении режима) карточка скрывается всегда.
 * Возвращает true, если карточка действительно была скрыта.
 */
function hideIntelCard(source) {
  if (source && intelCardOwner !== source) return false;
  clearTimeout(intelHideTimer);
  intelHideTimer = null;
  intelCard.hidden = true;
  intelCard.innerHTML = '';
  intelCard.classList.remove('game');
  intelCardOwner = null;
  return true;
}

/**
 * Показ карточки подсказки по событию intel:update { card, x, y, ttlSec }.
 * source: 'intel' (по умолчанию, OCR из main) или 'loot' (подсветка по иконкам).
 * Карточка OCR приоритетнее: попытка слоя подсветки перерисовать её игнорируется.
 * Карточка ставится справа-снизу от курсора; если не влезает — слева/сверху от него,
 * затем прижимается к краям экрана с отступом 12px. При ttlSec > 0 скрывается по таймеру.
 * Пустой payload или выключенный intel.hover сразу прячут карточку своего владельца.
 * Возвращает true, если карточка показана/обновлена.
 */
function renderIntel(payload, source) {
  const owner = source || 'intel';
  // Пока на экране карточка OCR, слой подсветки по иконкам её не перетирает.
  if (owner === 'loot' && intelCardOwner === 'intel' && !intelCard.hidden) return false;
  if (!payload || !payload.card) {
    hideIntelCard(owner);
    return false;
  }
  const c = payload.card;
  if (!cfg.intel || !cfg.intel.hover) {
    hideIntelCard(); // режим выключен — прячем карточку любого слоя
    return false;
  }
  clearTimeout(intelHideTimer);
  intelHideTimer = null;
  intelCardOwner = owner;
  intelCard.style.setProperty('--c', c.color || '#ff9f1c');
  intelCard.classList.remove('game');
  intelCard.innerHTML = intelCardHTML(c);
  intelCard.hidden = false;

  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const mx = 12;
  const my = 12;
  const ox = 18;
  const oy = 20;
  const w = intelCard.offsetWidth;
  const h = intelCard.offsetHeight;
  const px = Number(payload.x) || 0;
  const py = Number(payload.y) || 0;
  let left = px + ox;
  let top = py + oy;
  if (left + w + mx > vw) left = px - w - ox;
  if (top + h + my > vh) top = py - h - oy;
  left = Math.min(Math.max(mx, left), Math.max(mx, vw - w - mx));
  top = Math.min(Math.max(my, top), Math.max(my, vh - h - my));
  intelCard.style.left = Math.round(left) + 'px';
  intelCard.style.top = Math.round(top) + 'px';

  const ttl = Number(payload.ttlSec) || 0;
  if (ttl > 0) {
    intelHideTimer = setTimeout(() => {
      hideIntelCard(owner);
    }, ttl * 1000);
  }
  return true;
}

/** Индикатор режима подсказок в углу: виден, только когда intel.hover включён (с хоткеем Alt+V). */
function renderIntelPill() {
  const pill = $('intel-pill');
  const intel = cfg.intel || {};
  const on = !!intel.hover;
  pill.hidden = !on;
  if (on) {
    pill.innerHTML = `<span class="dot"></span>Подсказки при наведении <kbd>${escHtml(intel.hotkey || 'Alt+V')}</kbd>`;
  } else {
    hideIntelCard();
  }
}

/* ------------------------------------------------------------- config + events */

/** Применяет настройки оверлея: угол панели таймеров и масштаб (через CSS transform). */
function applyConfig() {
  const o = cfg.overlay || {};
  for (const c of ['corner-top-right', 'corner-top-left', 'corner-bottom-right', 'corner-bottom-left']) {
    panel.classList.remove(c);
  }
  panel.classList.add(`corner-${o.corner || 'top-right'}`);
  panel.style.transform = `scale(${Number(o.scale) || 1})`;
}

// Конфигурация из main: частичное слияние с текущей (оверлей шлёт только изменённые поля).
api.on('overlay:config', c => {
  const prevHover = intelCfgSeen === null ? null : !!(cfg.intel && cfg.intel.hover);
  cfg = {
    ...cfg,
    ...c,
    overlay: { ...cfg.overlay, ...(c.overlay || {}) },
    scanner: { ...cfg.scanner, ...(c.scanner || {}) },
    intel: { ...(cfg.intel || {}), ...((c && c.intel) || {}) },
  };
  applyConfig();
  renderTimers();
  renderIntelPill();
  // Тост о включении/выключении режима подсказок показываем только при реальном переключении,
  // а не при первом получении конфигурации после загрузки окна.
  const hover = !!(cfg.intel && cfg.intel.hover);
  if (prevHover !== null && prevHover !== hover) {
    showToast(
      hover
        ? 'Подсказки при наведении включены — наведите курсор на ключ или предмет'
        : 'Подсказки при наведении выключены',
    );
  }
  intelCfgSeen = hover;
});

api.on('timers:update', payload => {
  timers = (payload && payload.timers) || [];
  renderTimers();
});

api.on('timers:done', doneList => {
  const list2 = doneList || [];
  const audible = list2.find(t => t.sound !== false);
  if (!audible) return;
  beep();
  if (cfg.overlay.groupTimers) {
    showToast(`⏰ Готово: ${GROUP_LABEL[timers.find(t => t.id === audible.id)?.group] || audible.label}`);
  } else {
    showToast(`⏰ Готово: ${audible.label}`);
  }
});

api.on('overlay:highlights', renderHighlights);
api.on('intel:update', payload => renderIntel(payload, 'intel'));

/* ------------------------------------------------------------- mouse passthrough */

/*
 * Пока окно «прозрачно» для мыши, события mousemove сюда не приходят, но main с
 * forward:true доставляет их при движении над окном. Как только курсор заходит на
 * видимую панель таймеров, setIgnore(false) включает обычный режим — можно нажимать
 * кнопки. Когда курсор ушёл с панели (в т.ч. за пределы окна), клики снова уходят в игру.
 */

/** Курсор над видимой панелью таймеров? (координаты clientX/Y совпадают с окном на весь экран) */
function overPanel(e) {
  if (panel.hidden) return false;
  const r = panel.getBoundingClientRect();
  return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
}

window.addEventListener('mousemove', e => setIgnore(!overPanel(e)));
window.addEventListener('mouseleave', () => setIgnore(true));
document.addEventListener('mouseleave', () => setIgnore(true));

applyConfig();
renderTimers();
renderIntelPill();
