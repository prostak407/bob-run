'use strict';
/**
 * Вкладка «Бизнесы клана»: калькулятор доходов с бизнесов (порт из RobRun Companion / Overwolf).
 * Три тира бизнесов: число бизнесов, минимальная ставка, награда за победу, размер команды.
 * Ставка платится за каждую сходку; при возврате ставки победителю проигранные сходки её не теряют.
 */
(function () {
  const T = (window.RRTabs = window.RRTabs || {});
  let bound = false;
  let st = {};
  let cfg = null;

  const q = s => document.querySelector(s);
  const R = () => window.RR;
  const CLAN = () => R().S.clan || {};
  const TIERS = () => CLAN().tiers || [];
  const num = (v, d) => R().num(v, d);

  /** Значения по умолчанию: общие поля из clan.json + нулевые счётчики по каждому тиру бизнеса. */
  function defaults() {
    const d = Object.assign({}, CLAN().defaults || {});
    d.tiers = {};
    TIERS().forEach(t => {
      d.tiers[t.id] = { wins: 0, losses: 0, held: 0, bet: num(t.bet, 0) };
    });
    return d;
  }

  /** Загружает сохранённое состояние ('clan'), сливает с defaults и чистит числа/флаги; сразу сохраняет. */
  function normalize() {
    const d = defaults();
    const raw = R().loadCalc('clan') || {};
    st = Object.assign({}, d, raw);
    st.income = Math.max(0, num(st.income, d.income || 0));
    st.payouts = Math.max(0, num(st.payouts, d.payouts));
    st.members = Math.max(1, Math.round(num(st.members, d.members)));
    st.days = Math.max(0, num(st.days, d.days));
    st.refund = !!st.refund;
    const src = raw.tiers || {};
    st.tiers = {};
    TIERS().forEach(t => {
      const def = d.tiers[t.id];
      const cur = Object.assign({}, def, src[t.id] || {});
      st.tiers[t.id] = {
        wins: Math.max(0, Math.round(num(cur.wins, 0))),
        losses: Math.max(0, Math.round(num(cur.losses, 0))),
        held: Math.max(0, Math.round(num(cur.held, 0))),
        bet: Math.max(0, num(cur.bet, 0)),
      };
    });
    save();
  }

  function save() {
    if (R && R().saveCalc) R().saveCalc('clan', st);
  }

  /**
   * Расчёт по тирам: ставки = (победы + поражения) × ставка, а при возврате ставки победителю
   * (st.refund) — только поражения; награды = победы × награда; доход с бизнесов =
   * удерживаемые × доход × выплаты × дни; итог = награды + доход − ставки. Плюс сумма и на участника.
   */
  function compute() {
    const days = st.days;
    const payouts = st.payouts;
    const income = st.income;
    const rows = TIERS().map(t => {
      const v = (st.tiers && st.tiers[t.id]) || { wins: 0, losses: 0, held: 0, bet: num(t.bet, 0) };
      const bet = Math.max(num(t.bet, 0), num(v.bet, 0));
      const wins = Math.max(0, num(v.wins, 0));
      const losses = Math.max(0, num(v.losses, 0));
      const held = Math.max(0, num(v.held, 0));
      const bets = (st.refund ? losses : wins + losses) * bet;
      const rewards = wins * num(t.reward, 0);
      const recurring = held * income * payouts * days;
      const net = rewards + recurring - bets;
      return { tier: t, bet, wins, losses, held, bets, rewards, recurring, net };
    });
    const sum = k => rows.reduce((s, r) => s + r[k], 0);
    const totals = {
      bets: sum('bets'),
      rewards: sum('rewards'),
      recurring: sum('recurring'),
      net: sum('net'),
      members: Math.max(1, st.members),
      perMember: sum('net') / Math.max(1, st.members),
    };
    return { rows, totals };
  }

  /** Рисует карточки трёх тиров с полями «Побед / Поражений / Бизнесов удерживаем / Ставка». */
  function renderCards() {
    const box = q('#clan-cards');
    if (!box) return;
    const ic = n => `assets/items-ow/${n}.webp`;
    const icons = { t1: 'cash_1', t2: 'safe_key_1', t3: 'lockpick_1' };
    box.innerHTML = TIERS().map(t => {
      const v = st.tiers[t.id] || {};
      const input = (field, label, min, step) =>
        `<label>${label}<input type="number" min="${min}" step="${step}" data-tier="${R().esc(t.id)}" data-field="${field}" value="${v[field] ?? 0}" /></label>`;
      return `<div class="card clan-card" data-tier="${R().esc(t.id)}">
        <div class="clan-head">
          <img src="${ic(icons[t.id] || 'cash_1')}" alt="" loading="lazy" />
          <div>
            <h3>${R().esc(t.name)}</h3>
            <small class="muted">${R().esc(t.what || '')}</small>
          </div>
        </div>
        <p class="clan-meta">Бизнесов: <b>${num(t.n, 0)}</b> · ставка от <b>$${R().money(t.bet)}</b> · победа <b>$${R().money(t.reward)}</b> · команда <b>${num(t.team, 0)}</b> чел.</p>
        <div class="form-grid clan-inputs">
          ${input('wins', 'Побед', 0, 1)}
          ${input('losses', 'Поражений', 0, 1)}
          ${input('held', 'Бизнесов удерживаем', 0, 1)}
          ${input('bet', 'Ставка на сходке, $', 0, 1000)}
        </div>
        <div class="clan-row-result muted small" data-row="${R().esc(t.id)}"></div>
      </div>`;
    }).join('');
  }

  /** Переносит глобальные значения st в поля формы (доход, выплаты, участники, дни, возврат ставки). */
  function syncInputs() {
    const set = (sel, val) => {
      const el = q(sel);
      if (el) el.value = val;
    };
    set('#clan-income', st.income);
    set('#clan-payouts', st.payouts);
    set('#clan-members', st.members);
    set('#clan-days', st.days);
    const cb = q('#clan-refund');
    if (cb) cb.checked = !!st.refund;
  }

  /** Обновляет hero-сумму «на участника», итог по каждому тиру, примечание и шесть плиток KPI. */
  function renderOutputs() {
    if (!cfg) cfg = CLAN();
    const m = compute();
    const hero = q('#clan-hero');
    if (hero) hero.textContent = `$${R().money(m.totals.perMember)}`;
    const note = q('#clan-note');
    if (note) note.textContent = cfg.payoutsNote || cfg.note || '';

    m.rows.forEach(r => {
      const el = document.querySelector(`#clan-cards .clan-row-result[data-row="${r.tier.id}"]`);
      if (!el) return;
      el.innerHTML = `Ставки: <b>$${R().money(r.bets)}</b> · награды: <b>$${R().money(r.rewards)}</b> · с бизнесов: <b>$${R().money(r.recurring)}</b> · итог: <b class="${r.net >= 0 ? 'good' : 'bad'}">$${R().money(r.net)}</b>`;
    });

    const kpi = (label, value, sub = '', cls = '') =>
      `<div class="kpi ${cls}"><div class="k-label">${label}</div><div class="k-value">${value}</div>${
        sub ? `<div class="k-sub">${sub}</div>` : ''
      }</div>`;
    const kpis = q('#clan-kpis');
    if (kpis) {
      kpis.innerHTML = [
        kpi('Итог за период', `$${R().money(m.totals.net)}`, `дней: ${num(st.days, 0)}`, m.totals.net >= 0 ? 'good' : 'bad'),
        kpi('На участника', `$${R().money(m.totals.perMember)}`, `участников: ${m.totals.members}`, 'accent'),
        kpi('Доход с бизнесов', `$${R().money(m.totals.recurring)}`, `${num(st.income, 0)} × ${num(st.payouts, 0)} выпл. × ${num(st.days, 0)} дн.`),
        kpi('Награды за победы', `$${R().money(m.totals.rewards)}`, m.rows.map(r => `${r.tier.name}: ${r.wins}×$${R().money(r.tier.reward)}`).join(' · ')),
        kpi('Расходы на ставки', `$${R().money(m.totals.bets)}`, st.refund ? 'победитель возвращает ставку — платят только поражения' : 'ставка платится за каждую сходку'),
        kpi('В среднем в день', `$${R().money(st.days > 0 ? m.totals.net / st.days : 0)}`, `на участника: $${R().money(st.days > 0 ? m.totals.perMember / st.days : 0)}`),
      ].join('');
    }
  }

  /** Обработчики один раз: глобальные поля, чекбокс возврата ставки и делегированный ввод в карточках тиров. */
  function bind() {
    if (bound) return;
    bound = true;
    const onGlobal = (sel, key, min) => {
      const el = q(sel);
      if (!el) return;
      el.addEventListener('input', () => {
        st[key] = key === 'members' ? Math.max(1, Math.round(num(el.value, 1))) : Math.max(min, num(el.value, 0));
        save();
        renderOutputs();
      });
    };
    onGlobal('#clan-income', 'income', 0);
    onGlobal('#clan-payouts', 'payouts', 0);
    onGlobal('#clan-members', 'members', 1);
    onGlobal('#clan-days', 'days', 0);
    const cb = q('#clan-refund');
    if (cb) {
      cb.addEventListener('change', () => {
        st.refund = cb.checked;
        save();
        renderOutputs();
      });
    }
    const cards = q('#clan-cards');
    if (cards) {
      cards.addEventListener('input', e => {
        const inp = e.target.closest('input[data-tier]');
        if (!inp) return;
        const id = inp.dataset.tier;
        const field = inp.dataset.field;
        if (!st.tiers[id]) return;
        const v = num(inp.value, 0);
        st.tiers[id][field] = field === 'bet' ? Math.max(0, v) : Math.max(0, Math.round(v));
        save();
        renderOutputs();
      });
    }
  }

  T.clan = {
    init() {
      normalize();
      renderCards();
      bind();
      syncInputs();
      renderOutputs();
    },
    render() {
      if (!bound) return;
      renderOutputs();
    },
    onShow(tab) {
      if (tab === 'clan') {
        bind();
        renderOutputs();
      }
    },
    _compute: compute,
  };
})();
