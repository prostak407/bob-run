'use strict';
/**
 * Вкладка «Статистика»: куда уходит игровое время и чем заканчиваются вылазки в город.
 * Числа считает общий движок tracker-core.js (порт RobRun Companion / Overwolf),
 * а сам Player.log читает главный процесс (src/main/tracker-service.js) и шлёт tracker:update.
 */
(function () {
  const tabs = (window.RRTabs = window.RRTabs || {});
  const T = window.RRTracker;
  if (!T) return;

  let bound = false;
  let scope = 'session'; // 'session', 'range' или ключ дня (YYYY-MM-DD)

  const q = s => document.querySelector(s);
  const R = () => window.RR;
  const esc = s => R().esc(s == null ? '' : String(s));

  const dur = ms => {
    const m = Math.round(ms / 60000);
    if (m >= 60) return `${Math.floor(m / 60)} ч ${String(m % 60).padStart(2, '0')}`;
    return m >= 1 ? `${m} мин` : `${Math.round(ms / 1000)} с`;
  };
  const statClock = ms => {
    const s = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const ss = String(s % 60).padStart(2, '0');
    return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + ss;
  };
  const at = ms =>
    new Date(ms).toLocaleString('ru-RU', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const dayLabel = (ms, weekday) =>
    new Date(ms).toLocaleDateString('ru-RU', { weekday, month: 'short', day: 'numeric' });
  const clockAt = ms =>
    new Date(ms).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

  const RANGES = [
    [1, 'Сегодня'],
    [7, '7 дней'],
    [0, 'За всё время'],
  ];

  // Места в порядке отрисовки.
  const PLACES = [
    ['robbing', 'Криминал', '#f87171'],
    ['city', 'Гражданский', '#fbbf24'],
    ['cop', 'Полиция', '#60a5fa'],
    ['base', 'На базе', '#4ade80'],
    ['hub', 'Мотель Ленни', '#a78bfa'],
    ['prison', 'Тюрьма', '#fb923c'],
    ['other', 'Вне города', '#2dd4bf'],
    ['menu', 'Меню и загрузка', '#6b7385'],
  ];
  const OPTIONAL = { other: 1 }; // показываем, только если там есть время
  const played = t => PLACES.reduce((sum, [key]) => sum + (t[key] || 0), 0);
  const NOW = {
    off: 'Не в игре',
    menu: 'В меню',
    base: 'На базе',
    city: 'Гражданский',
    robbing: 'Криминал',
    cop: 'Полиция',
    hub: 'В мотеле Ленни',
    prison: 'В тюрьме',
    other: 'Вне города',
  };
  const RESULT = {
    out: ['вышел', 'sell', '#4ade80'],
    died: ['погиб', 'alarm', '#f87171'],
    arrested: ['арестован', 'alarm', '#fbbf24'],
  };

  // Кольцо из цветных дуг с подписью в центре.
  /** SVG-кольцо из дуг parts [{ value, color }] с подписью centre/sub в центре. */
  function donut(parts, centre, sub) {
    const total = parts.reduce((s, p) => s + p[1], 0);
    const RR = 54;
    const C = 2 * Math.PI * RR;
    let off = 0;
    const arcs = total
      ? parts
          .filter(p => p[1] > 0)
          .map(p => {
            const len = (p[1] / total) * C;
            const a = `<circle r="${RR}" cx="70" cy="70" fill="none" stroke="${p[2]}" stroke-width="16" stroke-dasharray="${Math.max(
              0,
              len - 2,
            )} ${C}" stroke-dashoffset="${-off}"><title>${esc(p[0])}</title></circle>`;
            off += len;
            return a;
          })
          .join('')
      : '';
    return `<svg viewBox="0 0 140 140" class="donut"><circle r="${RR}" cx="70" cy="70" fill="none" stroke="var(--card-2)" stroke-width="16"/><g transform="rotate(-90 70 70)">${arcs}</g>
      <text x="70" y="68" text-anchor="middle" class="dbig">${esc(centre)}</text><text x="70" y="86" text-anchor="middle" class="dsub">${esc(
        sub,
      )}</text></svg>`;
  }
  // Одно значение в кольце — процент.
  /** Полукруглый индикатор 0..100% (выживаемость) с цветом colour. */
  function gauge(pct, colour) {
    const RR = 40;
    const C = 2 * Math.PI * RR;
    return `<svg viewBox="0 0 100 100" class="gauge"><circle r="${RR}" cx="50" cy="50" fill="none" stroke="var(--card-2)" stroke-width="11"/>
      <circle r="${RR}" cx="50" cy="50" fill="none" stroke="${colour}" stroke-width="11" stroke-linecap="round" stroke-dasharray="${
        (pct / 100) * C
      } ${C}" transform="rotate(-90 50 50)"/>
      <text x="50" y="57" text-anchor="middle" class="gbig">${pct === null ? '–' : Math.round(pct) + '%'}</text></svg>`;
  }

  // Пишем блок только когда он изменился: страница перерисовывается каждую секунду,
  // и подмена блока под курсором сбрасывала бы наведение (подсказки графиков).
  const put = (el, html) => {
    if (el && el.__h !== html) {
      el.__h = html;
      el.innerHTML = html;
    }
  };

  /** Текущий снимок статистики из главного процесса: { data (tracker.json), live (текущая сессия), status }. */
  function snapshot(now) {
    const S = R().S;
    const d = S.tracker && S.tracker.v === 1 ? S.tracker : T.blank();
    const status = S.trackerStatus || {};
    // «В игре» — только пока главный процесс свежо прочитал лог.
    const live = !!status.live && now - (status.at || 0) < 15000;
    return { d, status, live };
  }

  /**
   * Блок «Куда уходит время»: кольцо по местам (PLACES) за выбранный период, список мест
   * с минутами и долями, разбивка по дням (столбики), а также текущий статус (в игре/меню/…).
   */
  function renderTime(d, live, now, rangeLabel, rangeTimes) {
    const RR = R();
    const $ = RR.$;
    const { session, days } = T.breakdown(d, live, now);
    const day = days.find(x => x.key === scope);
    if (!day && scope !== 'range') scope = 'session'; // в т.ч. даты, выпавшие из недели
    const useSession = scope === 'session' && !!session;
    const times = day ? day.t : useSession ? session : rangeTimes;
    const total = played(times);
    const sessionBtn = $('#statsSession');
    const periodBtn = $('#statsPeriod');
    if (sessionBtn) sessionBtn.hidden = !session;
    if (session) {
      const current = live && d.cur.place !== 'off';
      put(sessionBtn, current ? 'Текущая сессия' : 'Последняя сессия');
      sessionBtn.classList.toggle('live', current);
      sessionBtn.setAttribute('aria-pressed', String(useSession));
      const title = at(d.session.start);
      if (sessionBtn.title !== title) sessionBtn.title = title;
    }
    put(periodBtn, rangeLabel);
    periodBtn.setAttribute('aria-pressed', String(!day && !useSession));
    put($('#statsDate'), day ? esc(dayLabel(day.ms, 'short')) : '');

    const shown = PLACES.filter(([key]) => !OPTIONAL[key] || times[key]);
    put(
      $('#statsSplit'),
      donut(
        PLACES.map(([key, label, color]) => [label, times[key] || 0, color]),
        dur(total),
        'в игре',
      ) +
        `<div class="slegend">${shown
          .map(([key, label, color]) => {
            const v = times[key] || 0;
            return `<div><span class="dot" style="background:${color}"></span><span>${esc(label)}</span><b>${esc(
              dur(v),
            )}</b><small>${total ? Math.round((v / total) * 100) : 0}%</small></div>`;
          })
          .join('')}</div>`,
    );

    // Кнопки дней не пересоздаём при каждом тике — фокус и клики переживают смену суммы за сегодня.
    const chart = $('#statsDays');
    put(
      chart,
      days.map(x => `<button type="button" class="dcol" data-day="${x.key}" aria-controls="statsSplit"></button>`).join(''),
    );
    const sums = days.map(x => played(x.t));
    const peak = Math.max(1, ...sums);
    days.forEach((x, i) => {
      const button = chart && chart.children[i];
      if (!button) return;
      const sum = sums[i];
      const date = dayLabel(x.ms, 'long');
      const parts = PLACES.filter(([key]) => x.t[key]);
      button.classList.toggle('today', i === 6);
      button.classList.toggle('none', !sum);
      button.setAttribute('aria-pressed', String(x === day));
      button.setAttribute('aria-label', date + ', ' + (sum ? dur(sum) : 'не играл'));
      put(
        button,
        `<small>${sum ? esc(dur(sum)) : ''}</small>
        <span class="dstack" style="height:${((sum / peak) * 100).toFixed(1)}%">${parts
          .map(([key, , color]) => `<i style="flex:${x.t[key]};background:${color}"></i>`)
          .join('')}</span>
        <b>${esc(new Date(x.ms).toLocaleDateString('ru-RU', { weekday: 'short' }))}</b>
        <span class="tip"><b>${esc(date)}</b>${
          sum
            ? parts
                .map(
                  ([key, label, color]) =>
                    `<span><i style="background:${color}"></i><span>${esc(label)}</span><em>${esc(dur(x.t[key]))}</em></span>`,
                )
                .join('')
            : '<span><span>Не играл</span></span>'
        }</span>`,
      );
    });
  }

  /**
   * Перерисовывает вкладку целиком: переключатель периода (сессия / 1 / 7 / всё / конкретный день),
   * KPI (забеги, выживаемость, время в игре), итоги по дням, графики времени и таблицу последних забегов.
   */
  function renderStats() {
    const RR = R();
    const $ = RR.$;
    const $$ = RR.$$;
    if (!$('#tab-stats')) return;
    const now = Date.now();
    const { d, status, live } = snapshot(now);
    const savedRaw = RR.loadCalc('stats').range;
    const saved = savedRaw === undefined ? 1 : +savedRaw;
    const [range, label] = RANGES.find(([value]) => value === saved) || RANGES[0];
    const s = T.summary(d, range, live, 0, now);
    put($('#statsRange'), RANGES.map(([v, t]) => `<button type="button" data-range="${v}" class="${v === range ? 'on' : ''}">${t}</button>`).join(''));

    const place = live ? d.cur.place : 'off';
    const nowEl = $('#statsNow');
    if (nowEl) {
      nowEl.className = 'nowpill ' + place;
      put(
        nowEl,
        `<span class="dot"></span><b>${esc(NOW[place] || NOW.other)}</b>${
          place !== 'off' && d.cur.since ? `<span>${esc(statClock(now - d.cur.since))}</span>` : ''
        }`,
      );
    }

    renderTime(d, live, now, label, s.t);

    // Вылазки в город одной полосой: выживаемость, чем закончились, средний и лучший забег, время в игре.
    const done = s.list.filter(r => r.result);
    const out = done.filter(r => r.result === 'out').length;
    const died = done.filter(r => r.result === 'died').length;
    const arrested = done.filter(r => r.result === 'arrested').length;
    const { rate, out: escaped, total: criminalRuns } = T.survival(done);
    const avg = done.length ? done.reduce((a, r) => a + r.clean + r.hot, 0) / done.length : 0;
    const longest = done.length ? Math.max(...done.map(r => r.clean + r.hot)) : 0;
    put(
      $('#statsKey'),
      `
      <div class="scell rate">${gauge(
        rate,
        rate === null ? '#6b7385' : rate >= 60 ? '#4ade80' : rate >= 35 ? '#fbbf24' : '#f87171',
      )}
        <div><span>Выживаемость</span><b>${
          rate === null ? 'Пока нет криминальных забегов' : `Вышел из ${esc(escaped)} из ${esc(criminalRuns)}`
        }</b>${rate === null ? '' : '<small>Только забеги с криминалом</small>'}</div></div>
      <div class="scell"><span>Забегов</span><b>${done.length}</b><small class="ends"><em class="ok">${out}</em><u>вышел</u><em class="bad">${died}</em><u>погиб</u><em class="warn">${arrested}</em><u>арестован</u></small></div>
      <div class="scell"><span>Средний забег</span><b>${avg ? esc(dur(avg)) : '–'}</b><small>от входа в город до выхода из него</small></div>
      <div class="scell"><span>Лучший забег</span><b>${longest ? esc(dur(longest)) : '–'}</b></div>
      <div class="scell"><span>В игре</span><b>${esc(dur(played(s.t)))}</b></div>`,
    );

    // Последние забеги столбиками: высота — длительность, цвет — исход.
    const recent = done.slice(0, 24).reverse();
    const top = Math.max(1, ...recent.map(r => r.clean + r.hot));
    put(
      $('#statsChart'),
      recent.length
        ? recent
            .map(r => {
              const res = RESULT[r.result] || RESULT.out;
              return `<i class="rb" tabindex="0" style="height:${Math.max(
                6,
                ((r.clean + r.hot) / top) * 100,
              )}%;background:${res[2]}"><span class="tip"><b>${esc(at(r.start))}</b><span><em>${esc(
                dur(r.clean + r.hot),
              )}</em><u class="tag ${res[1]}">${esc(res[0])}</u></span><span><span>${
                T.wentCriminal(r)
                  ? 'криминал ' + esc(dur(r.hot)) + ' · гражданский ' + esc(dur(r.clean))
                  : 'без криминала'
              }</span></span></span></i>`;
            })
            .join('')
        : '<span class="dim">Здесь появятся ваши забеги — старые слева.</span>',
    );

    // История: строка на забег, раскрывается в разбивку по времени.
    const openNow = new Set($$('#statsRuns details[open]').map(x => x.dataset.k));
    const open = live && d.run ? [Object.assign({}, d.run, { live: true })] : [];
    put(
      $('#statsRuns'),
      open
        .concat(s.list)
        .slice(0, 20)
        .map(r => {
          const hot = r.live ? r.hot + (d.cur.place === 'robbing' ? now - d.cur.since : 0) : r.hot;
          const len = r.live ? now - r.start : r.clean + r.hot;
          const clean = Math.max(0, len - hot);
          const res = RESULT[r.result] || RESULT.out;
          return `<details class="runrow ${r.live ? 'live' : esc(r.result)}" data-k="${r.start}"${
            openNow.has(String(r.start)) ? ' open' : ''
          }>
        <summary><b>${esc(at(r.start))}</b><span class="rlen">${esc(dur(len))}</span><span class="tag ${
            r.live ? 'keep' : res[1]
          }">${r.live ? 'идёт' : esc(res[0])}</span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></summary>
        <div class="runmore">
          <div class="rsplit"><i style="flex:${Math.max(clean, 1)};background:#fbbf24"></i>${
            hot ? `<i style="flex:${hot};background:#f87171"></i>` : ''
          }</div>
          <div class="rfacts"><span><i style="background:#fbbf24"></i><u>Гражданский</u><b>${esc(
            dur(clean),
          )}</b></span><span><i style="background:#f87171"></i><u>Криминал</u><b>${esc(dur(hot))}</b></span><span><u>Сбит с ног</u><b>${
            r.knocked || 0
          }</b></span>${r.end ? `<span><u>Конец</u><b>${esc(clockAt(r.end))}</b></span>` : ''}</div>
        </div></details>`;
        })
        .join('') ||
        '<div class="empty"><b>Забегов в город пока нет</b>Они появятся здесь, когда вы впервые зайдёте в город.</div>',
    );

    const src = $('#statsSource');
    if (src) {
      let html;
      if (status.enabled === false)
        html = 'Чтение лога выключено — включите галочку в настройках источника ниже и сохраните.';
      else if (status.error) html = `<span class="neg">Ошибка чтения лога: ${esc(status.error)}</span>`;
      else if (status.path)
        html = `${status.listening ? 'Читаю' : 'Жду, пока игра запишет'} <code>${esc(status.path)}</code>${
          status.lines ? ` · строк за сеанс: ${status.lines}` : ''
        }${d.seen ? ' · последняя запись ' + esc(at(d.seen)) : ''}`;
      else html = 'Источник лога не задан.';
      put(src, html);
    }
  }

  // Мини-карточка «Сегодня в игре» на вкладке «Обзор».
  /** Краткая карточка статистики на вкладке «Обзор»: сейчас в игре, забегов за сегодня, выживаемость. */
  function renderOverview() {
    const RR = R();
    const box = q('#ov-tracker');
    if (!box) return;
    const now = Date.now();
    const { d, live } = snapshot(now);
    const s = T.summary(d, 1, live, 0, now);
    const total = played(s.t);
    const place = live ? d.cur.place : 'off';
    const segs = PLACES.filter(([key]) => s.t[key] > 0)
      .map(([key, label, color]) => `<i style="flex:${s.t[key]};background:${color}" title="${esc(label)}: ${esc(dur(s.t[key]))}"></i>`)
      .join('');
    const legend = PLACES.filter(([key]) => !OPTIONAL[key] || s.t[key])
      .map(([key, label, color]) => {
        const v = s.t[key] || 0;
        return `<span class="ovt-leg"><i style="background:${color}"></i>${esc(label)} <b>${esc(dur(v))}</b><small>${
          total ? Math.round((v / total) * 100) : 0
        }%</small></span>`;
      })
      .join('');
    const done = s.list.filter(r => r.result);
    const surv = T.survival(done);
    put(
      box,
      `<div class="ovt-head">
        <h2>Сегодня в игре</h2>
        <span class="nowpill ${place}"><span class="dot"></span><b>${esc(NOW[place] || NOW.other)}</b>${
          place !== 'off' && d.cur.since ? `<span>${esc(statClock(now - d.cur.since))}</span>` : ''
        }</span>
      </div>
      ${
        total || done.length
          ? `<div class="ovt-main">
        <div class="ovt-total"><b>${esc(dur(total))}</b><span>в игре сегодня</span></div>
        <div class="ovt-bar">${segs}</div>
        <div class="ovt-legend">${legend}</div>
        <div class="ovt-runs">Забегов в город: <b>${done.length}</b>${
          surv.total ? ` · выбрался из криминала: <b>${surv.out} из ${surv.total}</b> (${surv.rate}%)` : ''
        }${s.list.length > done.length ? ` · ещё идёт: ${s.list.length - done.length}` : ''}</div>
      </div>`
          : `<p class="muted small">За сегодня данных пока нет. Запустите игру — статистика появится сама, как только в Player.log появятся записи.</p>`
      }`,
    );
  }

  /** Синхронизирует элементы управления трекером лога в настройках (путь, вкл/выкл, статус). */
  function syncTrackerControls() {
    const t = (R().S.settings && R().S.settings.tracker) || {};
    const en = q('#tr-enabled');
    if (en) en.checked = t.enabled !== false;
    const dir = q('#tr-dir');
    if (dir && document.activeElement !== dir) dir.value = t.dir || '';
    const file = q('#tr-file');
    if (file && document.activeElement !== file) file.value = t.file || '';
  }

  /** Инициализация: подписки на tracker:update, обработчики переключателей периода и кнопок сброса. */
  function init() {
    if (!q('#tab-stats') || bound) return;
    bound = true;
    const RR = R();
    const $ = RR.$;

    $('#statsSession').addEventListener('click', () => {
      scope = 'session';
      renderStats();
    });
    $('#statsPeriod').addEventListener('click', () => {
      scope = 'range';
      renderStats();
    });
    $('#statsDays').addEventListener('click', e => {
      const button = e.target.closest('[data-day]');
      if (!button) return;
      scope = button.dataset.day;
      renderStats();
    });
    $('#statsRange').addEventListener('click', e => {
      const b = e.target.closest('[data-range]');
      if (!b) return;
      RR.saveCalc('stats', { range: +b.dataset.range });
      renderStats();
    });
    $('#statsReset').addEventListener('click', async () => {
      if (!confirm('Удалить всю статистику и заново пересчитать её из текущего и предыдущего логов игры?')) return;
      scope = 'session';
      try {
        await RR.bridge.trackerReset();
        RR.toast('Статистика пересчитана из логов игры');
      } catch (err) {
        RR.toast('Не удалось пересчитать: ' + ((err && err.message) || err), true);
      }
      renderStats();
      renderOverview();
    });
    $('#stats-save-opts').addEventListener('click', async () => {
      const patch = {
        enabled: $('#tr-enabled').checked,
        dir: ($('#tr-dir').value || '').trim(),
        file: ($('#tr-file').value || '').trim(),
      };
      await RR.updateSettings({ tracker: patch });
      RR.toast('Настройки трекера сохранены');
      renderStats();
    });

    syncTrackerControls();
    renderStats();
    renderOverview();
    // Перерисовка раз в секунду — только для открытой вкладки (или мини-карточки на обзоре).
    setInterval(() => {
      const active = RR.S.activeTab;
      if (active === 'stats') renderStats();
      if (active === 'overview') renderOverview();
    }, 1000);
  }

  /** Полная перерисовка вкладки и карточки на обзоре (вызывается app.js после tracker:update). */
  function render() {
    if (!bound) return;
    renderStats();
    renderOverview();
  }

  /** Хук app.js при переключении вкладки: обновляем статистику при показе. */
  function onShow(tab) {
    if (!bound) return;
    if (tab === 'stats') {
      syncTrackerControls();
      renderStats();
    }
    if (tab === 'overview') renderOverview();
  }

  /** Обработчик события tracker:update из main: сохраняет снимок, перерисовывает, если вкладка активна. */
  function onTracker(payload) {
    const RR = R();
    if (payload && payload.data) RR.S.tracker = payload.data;
    if (payload && payload.status) RR.S.trackerStatus = payload.status;
    if (!bound) return;
    if (RR.S.activeTab === 'stats') renderStats();
    if (RR.S.activeTab === 'overview') renderOverview();
  }

  tabs.stats = { init, render, onShow, onTracker, renderStats, renderOverview, syncTrackerControls };
})();
