'use strict';
/**
 * Вкладка «Каталог предметов»: 654 предмета (ROB RUN Wiki + RobRun Companion / Overwolf).
 * Поиск, фильтры по категории и редкости, сортировки; карточка предмета с ценами,
 * ТТХ оружия, описанием, ссылкой на вики, «где найти» и «что открывает ключ» из вкладки «Локации».
 */
(function () {
  const T = (window.RRTabs = window.RRTabs || {});
  let bound = false;
  let docBound = false;
  let open = null;
  let listTop = 0;
  let selectsFilled = false;
  const ui = { q: '', cat: 'all', rar: 'all', sort: 'name' };

  const q = s => document.querySelector(s);
  const R = () => window.RR;
  const esc = s => R().esc(s == null ? '' : String(s));
  const money = n => R().money(n);
  const GEAR_TYPES = new Set(['Armor', 'Armor plate', 'Belt', 'Backpack', 'Grenade', 'Ammunition']);
  const RARITY_ORDER = { Обычный: 1, Необычный: 2, Редкий: 3, Эпический: 4, Легендарный: 5, Экзотический: 6 };
  const RARITY_NUM = { Обычный: 1, Необычный: 2, Редкий: 3, Эпический: 4, Легендарный: 5, Экзотический: 6 };
  const GROUP_RU = { items: 'Предметы', weapons: 'Оружие', tools: 'Инструменты', workbenches: 'Верстаки', materials: 'Материалы' };
  const WEAPON_RU = {
    SMG: 'Пистолет-пулемёт',
    Handgun: 'Пистолет',
    'Assault rifle': 'Автомат',
    Shotgun: 'Дробовик',
  };

  /** Числовая редкость 1..6 для data-r (цвет рамки/бейджа); 1 — если редкость не задана. */
  function rarityNum(it) {
    if (it.rarityNum) return Number(it.rarityNum);
    if (it.owRarity) return Number(it.owRarity);
    return RARITY_NUM[it.rarity] || 1;
  }
  /** Ключ фильтра редкости: русское название или 'none' для предметов без редкости. */
  function rarityKey(it) {
    const r = it.rarity || '';
    return r || 'none';
  }
  /** Снаряжение (оружие/броня/рюкзаки/патроны): помечается «не продавать скупщику». */
  function isGear(it) {
    return (it.owGroup === 'weapons') || GEAR_TYPES.has(it.owType || '');
  }
  /** Название для показа: русское, если оно переведено (есть кириллица), иначе русское/английское/id. */
  function displayName(it) {
    if (it.nameRu && /[А-Яа-яЁё]/.test(it.nameRu)) return it.nameRu;
    return it.nameRu || it.nameEn || it.id;
  }
  /** Второе (английское) название для подзаголовка, если оно отличается от основного. */
  function secondName(it) {
    const a = displayName(it);
    const b = it.nameEn || it.nameEnOw || '';
    return b && b !== a ? b : '';
  }
  /** Иконка предмета (PNG с вики → items-ow → items-rrw); пустая строка, если картинки нет. */
  function iconOf(it) {
    return R().itemIcon(it) || '';
  }
  /** Строка для поиска: все названия, id, категория, тип, редкость и описание в нижнем регистре. */
  function hay(it) {
    return [it.nameRu, it.nameEn, it.nameEnOw, it.id, it.owId, it.category, it.owType, it.rarity, it.desc]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
  }
  // Кэш поисковых строк по id: каталог большой, hay() не пересчитывается на каждое нажатие клавиши.
  let hayCache = new Map();
  function getHay(it) {
    let h = hayCache.get(it.id);
    if (h == null) {
      h = hay(it);
      hayCache.set(it.id, h);
    }
    return h;
  }

  /** Все предметы каталога из items.json (в состоянии S.items.items). */
  function allItems() {
    return (R().S.items && R().S.items.items) || [];
  }

  /** Однократно заполняет выпадающие списки категорий и редкостей с количеством предметов. */
  function fillSelects() {
    if (selectsFilled) return;
    selectsFilled = true;
    const items = allItems();
    const catSel = q('#cat-filter');
    if (catSel) {
      const counts = new Map();
      for (const it of items) counts.set(it.category || 'Прочее', (counts.get(it.category || 'Прочее') || 0) + 1);
      const cats = Array.from(counts.keys()).sort((a, b) => a.localeCompare(b, 'ru'));
      catSel.innerHTML =
        '<option value="all">Все категории</option>' +
        cats.map(c => `<option value="${esc(c)}">${esc(c)} (${counts.get(c)})</option>`).join('');
    }
    const rarSel = q('#cat-rarity');
    if (rarSel) {
      const counts = new Map();
      for (const it of items) {
        const k = rarityKey(it);
        counts.set(k, (counts.get(k) || 0) + 1);
      }
      const order = ['none', 'Обычный', 'Необычный', 'Редкий', 'Эпический', 'Легендарный', 'Экзотический'];
      rarSel.innerHTML =
        '<option value="all">Любая редкость</option>' +
        order
          .filter(k => counts.has(k))
          .map(k =>
            k === 'none'
              ? `<option value="none">Без редкости (${counts.get(k)})</option>`
              : `<option value="${esc(k)}">${esc(k)} (${counts.get(k)})</option>`,
          )
          .join('');
    }
  }

  function saveUi() {
    try {
      R().saveCalc('cat', ui);
    } catch (e) {}
  }
  function loadUi() {
    try {
      const v = R().loadCalc('cat') || {};
      ui.q = typeof v.q === 'string' ? v.q : '';
      ui.cat = typeof v.cat === 'string' ? v.cat : 'all';
      ui.rar = typeof v.rar === 'string' ? v.rar : 'all';
      ui.sort = ['name', 'sell', 'buy', 'rarity', 'unlock'].includes(v.sort) ? v.sort : 'name';
    } catch (e) {}
  }

  /**
   * Карточка предмета в сетке каталога. Если картинки нет (75 служебных записей без иконки
   * на вики и в Overwolf), вместо битого img рисуется буквенная заглушка .cat-noic.
   */
  function card(it) {
    const ic = iconOf(it);
    const r = rarityNum(it);
    const en = secondName(it);
    const prices = [];
    if (it.sell != null) prices.push(`<i class="sell">прод. $${money(it.sell)}</i>`);
    if (it.buy != null) prices.push(`<i>куп. $${money(it.buy)}</i>`);
    return `<button type="button" class="cat-card" data-item="${esc(it.id)}" data-r="${r}">
      <span class="cat-ic">${
        ic ? `<img src="${esc(ic)}" alt="" loading="lazy">` : `<span class="cat-noic">${esc(displayName(it).slice(0, 1).toUpperCase())}</span>`
      }</span>
      <b class="cat-name">${esc(displayName(it))}</b>
      <small class="cat-sub">${esc(it.category || 'Прочее')}${en ? ` · ${esc(en)}` : ''}</small>
      <span class="cat-prices">${prices.join('') || '<i class="dim">цены нет</i>'}</span>
    </button>`;
  }

  /** Плитка KPI для страницы предмета (цена, редкость и т.п.). */
  function kpi(label, value, sub = '', cls = '') {
    return `<div class="kpi ${cls}"><div class="k-label">${label}</div><div class="k-value">${value}</div>${
      sub ? `<div class="k-sub">${sub}</div>` : ''
    }</div>`;
  }

  /** Находит сеты коллекций, в которые входит предмет (по любому из id: wiki/ow/catalog). */
  function collectionsOf(it) {
    const cols = R().S.collections || {};
    const ids = new Set([it.id, it.catalogId, it.owId].filter(Boolean));
    const setsById = new Map((cols.sets || []).map(s => [s.id, s]));
    const out = [];
    for (const ci of cols.items || []) {
      if (!ci.catalogId || !ids.has(ci.catalogId)) continue;
      const set = setsById.get(ci.setId) || null;
      out.push({ ci, set });
    }
    return out;
  }

  /** Теги предмета: редкость, категория, тип оружия/снаряжения, группа Overwolf, пометка «не продавать». */
  function tagList(it) {
    const tags = [];
    if (it.rarity) tags.push(`<span class="tag rar" data-r="${rarityNum(it)}">${esc(it.rarity)}</span>`);
    if (it.category) tags.push(`<span class="tag">${esc(it.category)}</span>`);
    if (it.owType) tags.push(`<span class="tag blue">${esc(WEAPON_RU[it.owType] || it.owType)}</span>`);
    if (it.owGroup && GROUP_RU[it.owGroup]) tags.push(`<span class="tag">${esc(GROUP_RU[it.owGroup])}</span>`);
    if (isGear(it)) tags.push('<span class="tag clan">Снаряжение — не продавать</span>');
    return `<span class="loc-tags">${tags.join('')}</span>`;
  }

  /** Блок «Характеристики оружия» (урон, в голову, RPM, магазин) — только для предметов с полем weapon. */
  function weaponBlock(it) {
    const w = it.weapon;
    if (!w) return '';
    const cells = [];
    const add = (label, val) => {
      if (val != null && val !== '') cells.push(kpi(label, esc(val)));
    };
    add('Тип оружия', WEAPON_RU[w.type] || w.type);
    add('Урон', w.dmg);
    add('В голову', w.head);
    add('Выстрелов в минуту', w.rpm);
    add('Магазин', w.mag);
    if (!cells.length) return '';
    return `<div class="card"><h2>Характеристики оружия</h2><div class="kpis">${cells.join('')}</div></div>`;
  }

  /**
   * Страница предмета: шапка с иконкой/заглушкой, теги, название, описание и ссылка на вики;
   * KPI цен (покупка, скупщик и % от покупки, вилка вики, разблокировка, редкость), ТТХ оружия,
   * блоки «Где найти» (lootIntel) и «Применение» (коллекции, keyIntel, заглушка).
   */
  function page(it) {
    const ic = iconOf(it);
    const r = rarityNum(it);
    const en = secondName(it);
    const L = T.locations;
    const lootHtml = L && L.lootIntel ? L.lootIntel(it.id) : '';
    const keyHtml = L && L.keyIntel ? L.keyIntel(it.id) : '';
    const cols = collectionsOf(it);

    const kpis = [];
    kpis.push(kpi('Купить у торговца', it.buy != null ? `$${money(it.buy)}` : '—'));
    kpis.push(kpi('Продать скупщику', it.sell != null ? `$${money(it.sell)}` : '—', it.sell != null && it.buy != null && it.buy > 0 ? `≈ ${Math.round((it.sell / it.buy) * 100)}% от цены покупки` : '', 'good'));
    if (it.priceMin != null || it.priceMax != null || it.priceAvg != null) {
      const range =
        it.priceMin != null && it.priceMax != null && it.priceMin !== it.priceMax
          ? `$${money(it.priceMin)} – $${money(it.priceMax)}`
          : `$${money(it.priceAvg != null ? it.priceAvg : it.priceMin != null ? it.priceMin : it.priceMax)}`;
      kpis.push(kpi('Цена на вики', range, it.priceAvg != null ? `средняя $${money(it.priceAvg)}` : ''));
    }
    kpis.push(kpi('Разблокировка', it.unlock != null ? `$${money(it.unlock)}` : '—', it.unlock != null ? 'цена открытия предмета' : ''));
    if (it.rarity) {
      kpis.push(kpi('Редкость', esc(it.rarity), `уровень ${r} из 6`));
    }

    const desc = it.descRu && /[А-Яа-яЁё]/.test(it.descRu) ? it.descRu : it.desc || '';
    const descEn = desc !== it.descRu && it.desc ? true : false;

    const usage = [];
    if (cols.length) {
      usage.push(
        `<div class="cat-block"><h3>Входит в коллекции</h3><div class="loc-bring">${cols
          .map(
            ({ ci, set }) => `<button type="button" class="cat-colrow" data-col="${esc(ci.setId || '')}">
              <span class="cat-col-dot" style="background:${esc((set && set.color) || '#8b97a9')}"></span>
              <span class="cat-col-main"><b>${esc((set && set.name) || ci.setId || 'Сет')}</b><small>${esc(ci.name || '')}${
                set && set.payout ? ` · ящик $${money(set.payout)}` : ''
              } · ${ci.qty || 1} шт.</small></span>
            </button>`,
          )
          .join('')}</div></div>`,
      );
    }
    if (keyHtml) {
      usage.push(`<div class="cat-block"><h3>Где применяется</h3>${keyHtml}</div>`);
    }
    if (!usage.length) {
      const canBuy = it.buy != null;
      usage.push(
        `<p class="muted small">${
          canBuy
            ? 'Предмет продаётся у торговца или используется по прямому назначению; в коллекции и в списках ключей к локациям не значится.'
            : 'Предмет не входит в коллекции и не открывает замки в локациях.'
        }</p>`,
      );
    }

    const findBlock = lootHtml
      ? lootHtml
      : `<p class="muted small">В локациях с лутом не встречается.${
          it.buy != null ? ` Можно купить у торговца за <b>$${money(it.buy)}</b>.` : ''
        }</p>`;

    return `<div class="cat-page" data-id="${esc(it.id)}">
      <button type="button" class="btn ghost small" data-back>← Каталог</button>
      <div class="card cat-hero" data-r="${r}">
        <div class="cat-hero-ic">${
          ic ? `<img src="${esc(ic)}" alt="" loading="lazy">` : `<span class="cat-noic big">${esc(displayName(it).slice(0, 1).toUpperCase())}</span>`
        }</div>
        <div class="cat-hero-txt">
          ${tagList(it)}
          <h2>${esc(displayName(it))}</h2>
          <p class="muted small">${en ? `${esc(en)} · ` : ''}ID: <code>${esc(it.id)}</code></p>
          <p class="cat-desc">${desc ? esc(desc) : '<span class="muted">Описание отсутствует.</span>'}${
            desc && descEn ? ' <span class="tag">EN</span>' : ''
          }</p>
          <div class="row">
            ${it.url ? `<a class="btn ghost small" href="${esc(it.url)}" data-external>Открыть на ROB RUN Wiki ↗</a>` : ''}
          </div>
        </div>
      </div>
      <div class="kpis cat-kpis">${kpis.join('')}</div>
      ${weaponBlock(it)}
      <div class="grid two cat-cols">
        <div class="card">
          <h2>Где найти</h2>
          ${findBlock}
        </div>
        <div class="card">
          <h2>Применение</h2>
          ${usage.join('')}
        </div>
      </div>
    </div>`;
  }

  /** Перерисовывает вкладку: страницу предмета (open) или отфильтрованный/отсортированный список. */
  function render() {
    if (!bound) return;
    const browser = q('#cat-browser');
    const detail = q('#cat-detail');
    if (!browser || !detail) return;
    fillSelects();
    const items = allItems();
    const one = open ? items.find(it => it.id === open) : null;
    browser.hidden = !!one;
    if (one) {
      detail.innerHTML = page(one);
      return;
    }
    detail.innerHTML = '';

    const search = q('#cat-search');
    const catSel = q('#cat-filter');
    const rarSel = q('#cat-rarity');
    const sortSel = q('#cat-sort');
    if (search && search.value !== ui.q) search.value = ui.q;
    if (catSel && catSel.value !== ui.cat) catSel.value = ui.cat;
    if (rarSel && rarSel.value !== ui.rar) rarSel.value = ui.rar;
    if (sortSel && sortSel.value !== ui.sort) sortSel.value = ui.sort;

    const needle = ui.q.trim().toLowerCase();
    let arr = items.filter(
      it =>
        (!needle || getHay(it).includes(needle)) &&
        (ui.cat === 'all' || (it.category || 'Прочее') === ui.cat) &&
        (ui.rar === 'all' || rarityKey(it) === ui.rar),
    );
    const cmpName = (a, b) => displayName(a).localeCompare(displayName(b), 'ru');
    const val = (x, k) => (x[k] == null ? -Infinity : Number(x[k]));
    const sorters = {
      name: cmpName,
      sell: (a, b) => val(b, 'sell') - val(a, 'sell') || cmpName(a, b),
      buy: (a, b) => val(b, 'buy') - val(a, 'buy') || cmpName(a, b),
      unlock: (a, b) => val(b, 'unlock') - val(a, 'unlock') || cmpName(a, b),
      rarity: (a, b) => rarityNum(b) - rarityNum(a) || val(b, 'sell') - val(a, 'sell') || cmpName(a, b),
    };
    arr = arr.slice().sort(sorters[ui.sort] || cmpName);

    const summary = q('#cat-summary');
    if (summary) {
      const withSell = arr.filter(it => it.sell != null).length;
      summary.innerHTML = `Показано <b>${arr.length}</b> из ${items.length} · с ценой продажи: ${withSell}`;
    }
    const listEl = q('#cat-list');
    if (listEl) listEl.innerHTML = arr.map(card).join('') || '<p class="muted">Ничего не найдено. Попробуйте изменить запрос или фильтры.</p>';
  }

  /** Открыть страницу предмета по id/owId/catalogId (из локаций, подсказок, поиска); помнит скролл списка. */
  function showItem(id) {
    const it = allItems().find(x => x.id === id || x.owId === id || x.catalogId === id);
    if (!it) {
      R().toast('Предмет не найден в каталоге: ' + id, true);
      return;
    }
    const main = q('main');
    if (main) listTop = main.scrollTop;
    open = it.id;
    R().switchTab('catalog');
    render();
    if (main) main.scrollTop = 0;
  }

  /** Вернуться к списку каталога с прежней прокруткой. */
  function back() {
    open = null;
    render();
    const main = q('main');
    if (main) main.scrollTop = listTop;
  }

  /** Обработчики один раз: поиск, фильтры, сортировка, клик по карточке и по сету коллекции на странице. */
  function bind() {
    if (bound) return;
    bound = true;
    const search = q('#cat-search');
    if (search) {
      search.addEventListener('input', () => {
        ui.q = search.value;
        saveUi();
        render();
      });
    }
    const onSel = (sel, key) => {
      const el = q(sel);
      if (!el) return;
      el.addEventListener('change', () => {
        ui[key] = el.value;
        saveUi();
        render();
      });
    };
    onSel('#cat-filter', 'cat');
    onSel('#cat-rarity', 'rar');
    onSel('#cat-sort', 'sort');
    const listEl = q('#cat-list');
    if (listEl) {
      listEl.addEventListener('click', e => {
        const c = e.target.closest('[data-item]');
        if (!c) return;
        showItem(c.dataset.item);
      });
    }
    const detail = q('#cat-detail');
    if (detail) {
      detail.addEventListener('click', e => {
        if (e.target.closest('[data-back]')) {
          back();
          return;
        }
        const col = e.target.closest('[data-col]');
        if (col) {
          if (T.collections && typeof T.collections.show === 'function') T.collections.show(col.dataset.col);
          else {
            R().switchTab('collections');
            R().toast('Сет: ' + col.dataset.col);
          }
        }
      });
    }
    if (!docBound) {
      docBound = true;
      // Клик по «Локация/ключ» внутри keyIntel обрабатывает locations.js через [data-loc-open].
    }
  }

  T.catalog = {
    init() {
      loadUi();
      fillSelects();
      bind();
      render();
    },
    render() {
      if (!bound) return;
      render();
    },
    onShow(tab) {
      if (tab === 'catalog') {
        bind();
        fillSelects();
        render();
      }
    },
    showItem,
    // для смоук-тестов и отладки
    _items: allItems,
  };
})();
