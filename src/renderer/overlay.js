'use strict';
const api = window.overlayApi;

let cfg = {
  overlay: { timersVisible: true, scale: 1, groupTimers: false, corner: 'top-right' },
  scanner: { showPrices: true, ttlSec: 12 },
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

function fmtClock(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(sec).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function setIgnore(v) {
  v = !!v;
  if (v === ignoring) return;
  ignoring = v;
  api.ignoreMouse(v);
}

/* ------------------------------------------------------------- sound */

let audioCtx = null;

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

/* ------------------------------------------------------------- config + events */

function applyConfig() {
  const o = cfg.overlay || {};
  for (const c of ['corner-top-right', 'corner-top-left', 'corner-bottom-right', 'corner-bottom-left']) {
    panel.classList.remove(c);
  }
  panel.classList.add(`corner-${o.corner || 'top-right'}`);
  panel.style.transform = `scale(${Number(o.scale) || 1})`;
}

api.on('overlay:config', c => {
  cfg = {
    ...cfg,
    ...c,
    overlay: { ...cfg.overlay, ...(c.overlay || {}) },
    scanner: { ...cfg.scanner, ...(c.scanner || {}) },
  };
  applyConfig();
  renderTimers();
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

/* ------------------------------------------------------------- mouse passthrough */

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
