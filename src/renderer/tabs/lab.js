'use strict';
/**
 * Вкладка «Лаборатория»: калькулятор химической лаборатории (порт из RobRun Companion / Overwolf).
 * Формулы: цены скупщика/контрабандиста по редкости и известности, тиры реактора и фризера,
 * бонусы улучшений (здание +20%, испаритель +11.7%, хладагент +13% к скорости), время партии.
 */
(function () {
  const T = (window.RRTabs = window.RRTabs || {});
  let bound = false;
  let st = {};
  let cfg = null;

  const q = s => document.querySelector(s);
  const R = () => window.RR;
  const LAB = () => R().S.lab || {};
  const DEFAULTS = () => Object.assign({}, LAB().defaults || {});
  const REACTORS = () => LAB().reactors || [];

  const fmtNum = x => {
    const n = Math.round(Number(x) * 100) / 100;
    if (!Number.isFinite(n)) return '0';
    return Number.isInteger(n) ? String(n) : n.toLocaleString('ru-RU', { maximumFractionDigits: 2 });
  };

  /** Находит тир реактора по значению селекта #lab-cycle (пресету из lab.json) или null. */
  function tierOf(preset) {
    return REACTORS().find(r => r.preset === String(preset)) || null;
  }

  function save() {
    if (!R) return;
    R().saveCalc('lab', Object.assign({}, st));
  }

  /**
   * Загружает сохранённые расчёты из calc-хранилища (ключ 'lab') и приводит все поля к допустимым
   * диапазонам/типам; недостающее берёт из defaults lab.json. Результат сразу сохраняется.
   */
  function load() {
    const L = LAB();
    st = Object.assign(DEFAULTS(), R().loadCalc('lab') || {});
    const reactors = REACTORS();
    const tier = tierOf(st.cycleMin) || reactors[0] || null;
    if (tier) {
      if (!tierOf(st.cycleMin)) st.cycleMin = tier.preset;
      if (st.perReagent == null || st.perReagent === '' || !Number.isFinite(Number(st.perReagent))) {
        st.perReagent = tier.count;
      }
    } else if (st.perReagent == null) {
      st.perReagent = 4;
    }
    st.canisters = Math.max(0, R().num(st.canisters, 0));
    st.quality = Math.max(0, R().num(st.quality, 0));
    st.perReagent = Math.max(0, R().num(st.perReagent, tier ? tier.count : 4));
    st.powderPer = Math.max(0, R().num(st.powderPer, 10));
    st.freezeMin = Math.max(1, R().num(st.freezeMin, L.freezeMinutes || 60));
    st.slots = [4, 6, 8].includes(Number(st.slots)) ? Number(st.slots) : 4;
    st.fame = Math.min(5, Math.max(1, Math.round(R().num(st.fame, 1))));
    st.pu = Math.max(0, R().num(st.pu, 70));
    st.pe = Math.max(0, R().num(st.pe, 25));
    st.pl = Math.max(0, R().num(st.pl, 5));
    st.form = ['concentrate', 'crystal', 'powder'].includes(st.form) ? st.form : 'crystal';
    st.evap = !!st.evap;
    st.refr = !!st.refr;
    st.building = !!st.building;
    st.owned = !!st.owned;
    save();
  }

  /** Заполняет селекты тира реактора, фризера (4/6/8 слотов с ценой) и известности (бонусы скупщика/порошка). */
  function fillSelects() {
    const L = LAB();
    const cycle = q('#lab-cycle');
    if (cycle) {
      cycle.innerHTML = REACTORS()
        .map(r => `<option value="${R().esc(r.preset)}">${R().esc(r.label || r.preset)}</option>`)
        .join('');
    }
    const slots = q('#lab-slots');
    if (slots) {
      const fz = (L.prices && L.prices.freezer) || {};
      slots.innerHTML = [4, 6, 8]
        .map(n => {
          const cost = R().num(fz[n], 0);
          const roman = n === 4 ? 'I' : n === 6 ? 'II' : 'III';
          return `<option value="${n}">Тир ${roman}, ${n} слотов${cost ? ` (фризер +$${R().money(cost)})` : ''}</option>`;
        })
        .join('');
    }
    const fame = q('#lab-fame');
    if (fame) {
      const smug = (L.prices && L.prices.smuggler) || [];
      const fence = (L.prices && L.prices.fence) || [];
      fame.innerHTML = [1, 2, 3, 4, 5]
        .map(
          n =>
            `<option value="${n}">${n} — скупщик +${Math.round((smug[n - 1] || 0) * 100)}%, скупка порошка +${Math.round(
              (fence[n - 1] || 0) * 100,
            )}%</option>`,
        )
        .join('');
    }
  }

  /** Переносит значения из st в поля формы (после загрузки или сброса). */
  function syncInputs() {
    fillSelects();
    const set = (sel, val) => {
      const el = q(sel);
      if (el) el.value = val;
    };
    set('#lab-canisters', st.canisters);
    set('#lab-quality', st.quality);
    set('#lab-pu', st.pu);
    set('#lab-pe', st.pe);
    set('#lab-pl', st.pl);
    set('#lab-per', st.perReagent);
    set('#lab-powder', st.powderPer);
    set('#lab-cycle', st.cycleMin);
    set('#lab-freeze', st.freezeMin);
    set('#lab-slots', st.slots);
    set('#lab-fame', st.fame);
    document.querySelectorAll('#lab-upgrades input[data-lab]').forEach(cb => {
      cb.checked = !!st[cb.dataset.lab];
    });
  }

  // Как RRTiming.labSeconds из Overwolf: базовое время × количество × (1 − бонусы).
  function labSeconds(id, get) {
    const L = LAB();
    const up = L.upgrades || { building: 0.2, evap: 0.117, refr: 0.13 };
    const reactor = id === 'reactor';
    const r = reactor && tierOf(get('preset', '15'));
    const base = r
      ? r.seconds
      : 60 * Math.max(0.1, R().num(get('base', reactor ? 15 : L.freezeMinutes || 60), reactor ? 15 : 60) || 0.1);
    const count = reactor ? Math.max(1, R().num(get('count', r ? r.count : 4), 1) || 1) : 1;
    let bonus = Math.max(0, R().num(get('extra', 0), 0) || 0) / 100;
    if (get('building')) bonus += R().num(up.building, 0.2);
    if (!reactor && get('evap')) bonus += R().num(up.evap, 0.117);
    if (!reactor && get('refr')) bonus += R().num(up.refr, 0.13);
    return base * count * Math.max(0.05, 1 - bonus);
  }

  /**
   * Главный расчёт партии:
   *  - доли реагентов (p) нормализуются к 100%, «качественные» дополнительно считаются как
   *    эпические (pq), количество каждого типа = (банки×доля + качество×доля_q) × реагентов на цикл;
   *  - стоимость партии (revenue) — по ценам выбранной формы (концентрат/кристалл/порошок)
   *    с бонусом известности скупщика (или скупки порошка), сырьё (raw) — по ценам банок/качества;
   *  - время: реактор = ед. × секунд на ед.; фризер добавляется только для кристаллов/порошка,
   *    загрузками по числу слотов (последующие загрузки ждут, если фризер дольше реактора);
   *  - оснащение (setup) — база + фризер + испаритель + хладагент, 0 если всё своё;
   *  - breakEven — сколько порошка нужно с кристалла, чтобы порошок был выгоднее кристаллов.
   */
  function compute() {
    const P = LAB().prices || {};
    const c = Math.max(0, st.canisters);
    const qy = Math.max(0, st.quality);
    const per = Math.max(0, st.perReagent);
    let p = [st.pu, st.pe, st.pl].map(x => Math.max(0, R().num(x, 0)));
    const sum = p[0] + p[1] + p[2] || 1;
    p = p.map(x => x / sum);
    // Качественные реагенты «дают кристаллы получше»: их доля «необычных» считается как «эпические».
    const pq = [0, p[0] + p[1], p[2]];
    const count = [0, 1, 2].map(i => (c * p[i] + qy * pq[i]) * per);
    const total = (c + qy) * per; // не округляем вверх лишнюю загрузку фризера из-за долей редкости

    const lvl = Math.min(5, Math.max(1, Math.round(R().num(st.fame, 1)) || 1)) - 1;
    const smuggler = (P.smuggler || [])[lvl] || 0;
    const fence = (P.fence || [])[lvl] || 0;
    const form = st.form;
    const powderPer = Math.max(0, st.powderPer);
    const value = f =>
      f === 'powder'
        ? count.reduce((s, x, i) => s + x * ((P.powder || [])[i] || 0) * powderPer, 0) * (1 + fence)
        : count.reduce((s, x, i) => s + x * ((P[f] || [])[i] || 0), 0) * (1 + smuggler);
    const revenue = value(form);
    const raw = (c * ((P.raw && P.raw.canister) || 0) + qy * ((P.raw && P.raw.quality) || 0)) * (1 + smuggler);

    const building = !!st.building;
    const step = labSeconds('reactor', k => (k === 'preset' ? st.cycleMin : k === 'count' ? st.perReagent : k === 'building' ? building : 0)) / 60;
    const reactor = total * step;
    const slots = [4, 6, 8].includes(Number(st.slots)) ? Number(st.slots) : 4;
    const freeze = labSeconds('freezer', k => {
      if (k === 'base') return st.freezeMin;
      if (k === 'evap') return !!st.evap;
      if (k === 'refr') return !!st.refr;
      if (k === 'building') return building;
      return 0;
    }) / 60;
    // Каждый слот заполняется, как только приходит концентрат. Последний занятый слот ждёт
    // и производство, и предыдущие загрузки.
    let minutes = reactor;
    let freezeExtra = 0;
    let loads = 0;
    if (form !== 'concentrate' && total > 0) {
      loads = Math.ceil(total / slots);
      freezeExtra = freeze + (loads - 1) * Math.max(0, freeze - slots * step);
      minutes += freezeExtra;
    }

    const fzCost = R().num((P.freezer || {})[slots], 0);
    let setup = R().num(P.base, 390000) + fzCost + (st.evap ? R().num(P.evap, 0) : 0) + (st.refr ? R().num(P.refr, 0) : 0);
    if (st.owned) setup = 0;
    const gain = revenue - raw;
    const breakEven = [0, 1, 2].map(i =>
      Math.ceil(
        (((P.crystal || [])[i] || 0) * (1 + smuggler)) / (((P.powder || [])[i] || 0) * (1 + fence) || 1),
      ),
    );

    return {
      p, count, total, c, q: qy, per, lvl, smuggler, fence, form, powderPer,
      value, values: { concentrate: value('concentrate'), crystal: value('crystal'), powder: value('powder') },
      revenue, raw, gain, step, reactor, freeze, freezeExtra, loads, minutes, slots, setup, breakEven,
    };
  }

  /** Рисует цепочку «реагенты → реактор → [фризер →] [лаб. стол →] продукт» с иконками и временем; клик по продукту меняет форму продажи. */
  function renderFlow(m, d) {
    const L = LAB();
    const up = L.upgrades || { building: 0.2 };
    const ic = name => `assets/items-ow/${name}.webp`;
    const node = (img, title, sub, cls = '') =>
      `<div class="lab-node ${cls}"><img src="${ic(img)}" alt="" loading="lazy"><b>${title}</b><small>${sub}</small></div>`;
    const arrow = () => '<div class="lab-arrow"><i></i></div>';
    const product = (form, img, title, sub) => {
      const on = m.form === form ? ' on' : '';
      return `<button type="button" class="lab-node product${on}" data-form="${form}" title="Продать на этом этапе">
        <img src="${ic(img)}" alt="" loading="lazy"><b>${title}</b><small>${sub}</small></button>`;
    };
    const n = x => fmtNum(x);
    const freezerImg = 'cargo_charge_workbench_lab_freezer_' + (m.slots === 8 ? 3 : m.slots === 6 ? 2 : 1);
    const reactorImg = st.building ? 'cargo_production_workbench_3' : 'cargo_production_workbench_1';
    const reactorBonus = st.building ? ` (−${Math.round((up.building || 0.2) * 100)}%)` : '';
    const flow = q('#lab-flow');
    if (!flow) return;
    flow.innerHTML = [
      node('reagents_1', `${n(m.c + m.q)} реаг.`, `$${R().money(m.raw)} сырьё`),
      arrow(),
      node(reactorImg, 'Реактор', `${R().hm(m.reactor * 60)}${reactorBonus}`, 'machine'),
      arrow(),
      product('concentrate', 'soft_crystal_1', `${n(m.total)} концентрата`, `$${R().money(m.values.concentrate)}`),
      arrow(),
      m.form === 'concentrate'
        ? node('soft_crystal_1', 'Продажа', 'скупщику', 'machine')
        : [
            node(freezerImg, 'Фризер', `${m.slots} слотов · ${R().hm(m.freeze * 60)}`, 'machine'),
            arrow(),
            product('crystal', 'hard_crystal_1', `${n(m.total)} кристаллов`, `$${R().money(m.values.crystal)}`),
            arrow(),
            m.form === 'crystal'
              ? node('hard_crystal_1', 'Продажа', 'скупщику', 'machine')
              : [
                  node('cargo_workbench_lab_table_1', 'Лаб. стол', `×${n(m.powderPer)}`, 'machine'),
                  arrow(),
                  product('powder', 'lab_crystal_1', `${n(m.total * m.powderPer)} порошка`, `$${R().money(m.values.powder)}`),
                ].join(''),
          ].join(''),
    ].join('');
  }

  /** Показывает состав партии: цветную полосу долей редкостей и количество каждого реагента/продукта. */
  function renderMix(m) {
    const box = q('#lab-mix');
    if (!box) return;
    const names = ['Необычные', 'Эпические', 'Легендарные'];
    const rar = [2, 4, 5];
    const icons = { concentrate: 'soft_crystal_', crystal: 'hard_crystal_', powder: 'lab_crystal_' }[m.form];
    const mul = m.form === 'powder' ? m.powderPer : 1;
    box.innerHTML =
      `<div class="mixbar">${m.p
        .map((x, i) => (x > 0 ? `<i data-r="${rar[i]}" style="flex:${Math.max(x * 100, 0.001)}"></i>` : ''))
        .join('')}</div>` +
      `<div class="mixrow">${m.count
        .map(
          (x, i) =>
            `<div class="mixitem" data-r="${rar[i]}"><img src="assets/items-ow/${icons}${i + 1}.webp" alt="" loading="lazy"><b>${fmtNum(
              x * mul,
            )}</b><small>${names[i]} · $${R().money([10000, 15000, 25000][i])}</small></div>`,
        )
        .join('')}</div>`;
  }

  /** Пересчитывает модель и обновляет hero-сумму, схему, состав и плитки KPI (в т.ч. окупаемость и breakEven). */
  function renderOutputs() {
    if (!cfg) cfg = LAB();
    const m = compute();
    const hero = q('#lab-hero');
    if (hero) hero.textContent = `$${R().money(m.revenue)}`;
    renderFlow(m);
    renderMix(m);

    const kpi = (label, value, sub = '', cls = '') =>
      `<div class="kpi ${cls}"><div class="k-label">${label}</div><div class="k-value">${value}</div>${
        sub ? `<div class="k-sub">${sub}</div>` : ''
      }</div>`;
    const out = [];
    out.push(kpi('Стоимость партии', `$${R().money(m.revenue)}`, `${fmtNum(m.total)} ед. · ${(cfg.formNames || {})[m.form] || m.form}`, 'accent'));
    out.push(
      kpi(
        'Прибыль к сырью',
        `$${R().money(m.gain)}`,
        `сырьё: $${R().money(m.raw)}${m.smuggler ? ` · бонус известности +${Math.round(m.smuggler * 100)}%` : ''}`,
        m.gain >= 0 ? 'good' : 'bad',
      ),
    );
    out.push(
      kpi(
        'Время партии',
        R().hm(m.minutes * 60),
        `реактор ${R().hm(m.reactor * 60)}${
          m.freezeExtra ? ` · фризер ещё ${R().hm(m.freezeExtra * 60)} (${m.loads} загр.)` : ' · без фризера'
        }`,
      ),
    );
    out.push(kpi('В час лабораторного времени', `$${R().money(m.minutes > 0 ? (m.revenue * 60) / m.minutes : 0)}`));
    if (m.setup) {
      const payback = m.gain > 0 ? `${Math.ceil(m.setup / m.gain)} парт.` : 'никогда';
      out.push(kpi('Оснащение', `$${R().money(m.setup)}`, `окупаемость: ${payback}`));
    }
    if (m.form === 'powder') {
      out.push(
        kpi(
          'Порошка на кристалл',
          m.breakEven.join(' / '),
          'необычный / эпический / легендарный — чтобы порошок был выгоднее кристаллов',
          'wide',
        ),
      );
    }
    const kpis = q('#lab-kpis');
    if (kpis) kpis.innerHTML = out.join('');
  }

  /** Навешивает обработчики один раз: числовые поля, селекты, чекбоксы улучшений и клик по продукту в схеме. */
  function bind() {
    if (bound) return;
    bound = true;
    const onNum = (sel, key, min = 0) => {
      const el = q(sel);
      if (!el) return;
      el.addEventListener('input', () => {
        st[key] = Math.max(min, R().num(el.value, 0));
        save();
        renderOutputs();
      });
    };
    onNum('#lab-canisters', 'canisters');
    onNum('#lab-quality', 'quality');
    onNum('#lab-pu', 'pu');
    onNum('#lab-pe', 'pe');
    onNum('#lab-pl', 'pl');
    onNum('#lab-per', 'perReagent');
    onNum('#lab-powder', 'powderPer');
    onNum('#lab-freeze', 'freezeMin', 1);

    const cycle = q('#lab-cycle');
    if (cycle) {
      cycle.addEventListener('change', () => {
        st.cycleMin = cycle.value;
        const tier = tierOf(st.cycleMin);
        if (tier) {
          st.perReagent = tier.count;
          const per = q('#lab-per');
          if (per) per.value = tier.count;
        }
        save();
        renderOutputs();
      });
    }
    const slots = q('#lab-slots');
    if (slots) {
      slots.addEventListener('change', () => {
        st.slots = Number(slots.value) || 4;
        save();
        renderOutputs();
      });
    }
    const fame = q('#lab-fame');
    if (fame) {
      fame.addEventListener('change', () => {
        st.fame = Number(fame.value) || 1;
        save();
        renderOutputs();
      });
    }
    document.querySelectorAll('#lab-upgrades input[data-lab]').forEach(cb => {
      cb.addEventListener('change', () => {
        st[cb.dataset.lab] = cb.checked;
        save();
        renderOutputs();
      });
    });
    const flow = q('#lab-flow');
    if (flow) {
      flow.addEventListener('click', e => {
        const b = e.target.closest('[data-form]');
        if (!b) return;
        st.form = b.dataset.form;
        save();
        renderOutputs();
      });
    }
  }

  T.lab = {
    init() {
      load();
      bind();
      syncInputs();
      renderOutputs();
    },
    render() {
      if (!bound) return;
      renderOutputs();
    },
    onShow(tab) {
      if (tab === 'lab') {
        bind();
        renderOutputs();
      }
    },
    // для смоук-тестов
    _compute: compute,
  };
})();
