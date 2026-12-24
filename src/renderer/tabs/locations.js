'use strict';
/**
 * Вкладка «Локации»: 28 локаций Лути-Бэй с лутом (данные RobRun Companion / Overwolf + карты svg).
 * Список с поиском/фильтрами/сортировкой, страница локации (что взять, что внутри, лут),
 * а также «где найти» для каталога (lootLocations) и «что открывает ключ» (keyIntel).
 */
(function () {
  const T = (window.RRTabs = window.RRTabs || {});
  let bound = false;
  let docBound = false;
  let open = null;
  let listTop = 0;
  const ui = { q: '', f: 'all', sort: 'value' };

  const q = s => document.querySelector(s);
  const R = () => window.RR;
  const esc = s => R().esc(s == null ? '' : String(s));
  const money = n => R().money(n);
  const plural = (n, one, few, many) => {
    const a = Math.abs(n) % 100;
    const b = a % 10;
    if (a > 10 && a < 20) return many;
    if (b === 1) return one;
    if (b >= 2 && b <= 4) return few;
    return many;
  };
  const RARITY = { 1: 'Обычный', 2: 'Необычный', 3: 'Редкий', 4: 'Эпический', 5: 'Легендарный', 6: 'Экзотический' };
  const ROMAN = ['', 'I', 'II', 'III', 'IV'];

  /**
   * Тир клана по slug локации: 3 — банк/галерея/отель Grand, 2 — заправка/стрип-клуб/ювелирка,
   * 1 — остальные городские заведения; 0 — не клановая локация. Нужен для бейджа «Клан · тир».
   */
  function clanTier(slug) {
    if (/city-(bank|gallery|hotel-grand)$/.test(slug)) return 3;
    if (/city-(gas-station|strip-club|jewelry-store)/.test(slug)) return 2;
    if (/city-(cafe|pharmacy|mini-market|weapon-shop|equipment-store|electronics-store|hotel-(reef|seasons))/.test(slug)) return 1;
    return 0;
  }

  // Разбор «что внутри»: сколько сейфов под мини-бур, под ключ и под отмычку.
  function insideStats(l) {
    const s = { drill: 0, key: 0, pick: 0, cupboards: 0, drillKind: '', drillSecs: 0 };
    for (const o of l.inside || []) {
      const text = o.text || '';
      const m = text.match(/^(\d+) safes?: (.*)$/i);
      if (m) {
        const n = Number(m[1]);
        if (/Mini Drill/i.test(m[2])) {
          s.drill += n;
          const d = m[2].match(/(easy|hard) drill (\d+) s/i);
          if (d) {
            s.drillKind = d[1].toLowerCase();
            s.drillSecs = Number(d[2]);
          }
        } else if (/Safe Key/i.test(m[2])) s.key += n;
        else s.pick += n;
      }
      const c = text.match(/^(\d+) unlocked cupboards?/i);
      if (c) s.cupboards += Number(c[1]);
    }
    return s;
  }

  /**
   * Дополняет запись локации из locations.json вычисляемыми полями: s (сводка замков),
   * tier (клан), lootItems (предметы каталога), best (лучшая цена лута), hay (строка для поиска).
   */
  function details(l) {
    const lootItems = (l.loot || []).map(id => R().catalogItemById(id)).filter(Boolean);
    const best = lootItems.reduce((mx, it) => Math.max(mx, it.sell || it.priceAvg || 0), 0);
    const hay = [l.nameRu, l.name, l.descRu, l.desc, l.typeRu, l.type, l.slug, lootItems.map(it => `${it.nameRu} ${it.nameEn || ''}`).join(' ')]
      .join(' ')
      .toLowerCase();
    return Object.assign({}, l, { s: insideStats(l), tier: clanTier(l.slug), lootItems, best, hay });
  }

  /** Все локации из data/locations.json (включая уже обогащённые details). */
  function allLocations() {
    const store = R().S.locations || {};
    return ((store.locations) || []).map(details);
  }

  /** Только локации, где есть лут (их показываем во вкладке и используем в «где найти»). */
  function locationsWithLoot() {
    return allLocations().filter(l => l.lootItems.length > 0);
  }

  /** Числовая редкость 1..6: rarityNum → owRarity → поиск по русскому названию; по умолчанию 1. */
  function rarityNum(it) {
    if (!it) return 1;
    if (it.rarityNum) return Number(it.rarityNum);
    if (it.owRarity) return Number(it.owRarity);
    const k = Object.keys(RARITY).find(n => RARITY[n] === it.rarity);
    return k ? Number(k) : 1;
  }

  /** Русское название предмета для подписи, если есть; иначе английское или fallback (id). */
  function itemName(it, fallback) {
    if (!it) return fallback || '';
    return it.nameRu && /[А-Яа-яЁё]/.test(it.nameRu) ? it.nameRu : it.nameRu || it.nameEn || fallback || '';
  }

  /** Иконка предмета из каталога; если её нет — файл items-ow по id или cash_1 как последний запас. */
  function iconFor(id, fallbackId) {
    const it = id ? R().catalogItemById(id) : null;
    const ic = it ? R().itemIcon(it) : '';
    return ic || `assets/items-ow/${fallbackId || id || 'cash_1'}.webp`;
  }

  /** Теги-бейджи локации: тип, тир клана, хранилище. */
  function tagHtml(l) {
    const tags = [`<span class="tag">${esc(l.typeRu || l.type)}</span>`];
    if (l.tier) tags.push(`<span class="tag clan">Клан · тир ${ROMAN[l.tier + 1] || l.tier}</span>`);
    if (l.vault) tags.push('<span class="tag hot">Хранилище</span>');
    return `<span class="loc-tags">${tags.join('')}</span>`;
  }

  /**
   * Чипы «чем открывать» для шапки локации: сейфы под мини-бур (с типом и временем вскрытия),
   * под ключ и отмычку, банковские ячейки, дверь хранилища, запертые двери, шкафы.
   */
  function chips(l) {
    const c = [];
    const s = l.s || insideStats(l);
    if (s.drill) {
      const kind = s.drillKind === 'hard' ? 'сложн.' : s.drillKind === 'easy' ? 'лёгк.' : '';
      c.push(
        `<span class="loc-chip hot"><img src="assets/items-ow/mini_drill_1.webp" alt="" loading="lazy"><b>${s.drill}</b> ${plural(
          s.drill,
          'сейф',
          'сейфа',
          'сейфов',
        )} под мини-бур${kind ? ` <small>(${kind}, ${s.drillSecs} с)</small>` : ''}</span>`,
      );
    }
    if (s.key)
      c.push(
        `<span class="loc-chip"><img src="assets/items-ow/safe_key_1.webp" alt="" loading="lazy"><b>${s.key}</b> ${plural(
          s.key,
          'сейф',
          'сейфа',
          'сейфов',
        )} под ключ</span>`,
      );
    if (s.pick)
      c.push(
        `<span class="loc-chip"><img src="assets/items-ow/lockpick_1.webp" alt="" loading="lazy"><b>${s.pick}</b> ${plural(
          s.pick,
          'сейф',
          'сейфа',
          'сейфов',
        )} под отмычку</span>`,
      );
    if (l.boxes)
      c.push(
        `<span class="loc-chip"><b>${l.boxes}</b> ${plural(l.boxes, 'банковская ячейка', 'банковские ячейки', 'банковских ячеек')}</span>`,
      );
    if (l.vault)
      c.push('<span class="loc-chip hot"><img src="assets/items-ow/drill_1.webp" alt="" loading="lazy"><b>1</b> дверь хранилища</span>');
    if (l.doors)
      c.push(
        `<span class="loc-chip"><b>${l.doors}</b> ${plural(l.doors, 'запертая дверь', 'запертые двери', 'запертых дверей')}</span>`,
      );
    if (s.cupboards)
      c.push(
        `<span class="loc-chip"><b>${s.cupboards}</b> ${plural(s.cupboards, 'шкаф', 'шкафа', 'шкафов')} обыскать</span>`,
      );
    if (!c.length) c.push('<span class="loc-chip dim">Открывать нечего</span>');
    return c.join('');
  }

  /** Компактные счётчики с иконками для карточки в списке (бур/ключ/отмычка/хранилище). */
  function miniCounts(l) {
    const s = l.s || insideStats(l);
    const out = [];
    if (s.drill) out.push(`<span class="hot" title="Сейфы под мини-бур: ${s.drill}"><img src="assets/items-ow/mini_drill_1.webp" alt="" loading="lazy"><b>${s.drill}</b></span>`);
    if (s.key) out.push(`<span title="Сейфы под ключ: ${s.key}"><img src="assets/items-ow/safe_key_1.webp" alt="" loading="lazy"><b>${s.key}</b></span>`);
    if (s.pick) out.push(`<span title="Сейфы под отмычку: ${s.pick}"><img src="assets/items-ow/lockpick_1.webp" alt="" loading="lazy"><b>${s.pick}</b></span>`);
    if (l.vault) out.push(`<span class="hot" title="Дверь хранилища"><img src="assets/items-ow/drill_1.webp" alt="" loading="lazy"><b>1</b></span>`);
    return out.join('');
  }

  /** Иконка предмета для строки лута (пустая строка — без картинки, без битого src). */
  function lootImage(it) {
    const ic = R().itemIcon(it);
    return ic || '';
  }

  /** Карточка локации в списке: карта, теги, описание, лучший лут, до 5 иконок лута, счётчики замков. */
  function card(l) {
    const loot = l.lootItems.slice().sort((a, b) => (b.sell || 0) - (a.sell || 0));
    return `<button type="button" class="loc-card" data-open="${esc(l.slug)}" data-r="${l.tier ? l.tier + 2 : 1}">
      <span class="loc-map"><img src="assets/locations/${esc(l.slug)}.svg" alt="" loading="lazy"></span>
      <span class="loc-body">
        ${tagHtml(l)}
        <b class="loc-name">${esc(l.nameRu || l.name)}</b>
        <span class="loc-desc">${esc(l.descRu || l.desc)}</span>
      </span>
      <span class="loc-foot">
        <span class="loc-best"><small>Лучший лут</small><b>${l.best ? '$' + money(l.best) : '—'}</b></span>
        <span class="loc-mini">${loot
          .slice(0, 5)
          .map(it => `<img data-r="${rarityNum(it)}" src="${esc(lootImage(it))}" alt="" loading="lazy">`)
          .join('')}${loot.length > 5 ? `<i>+${loot.length - 5}</i>` : ''}</span>
      </span>
      <span class="loc-counts">${miniCounts(l)}</span>
    </button>`;
  }

  /** Строка «Взять с собой»: иконка, количество, название и пояснение, зачем предмет нужен. */
  function bringRow(l, b) {
    const it = b.id ? R().catalogItemById(b.id) : null;
    const name = (it && it.nameRu && /[А-Яа-яЁё]/.test(it.nameRu) ? it.nameRu : '') || b.itemRu || b.item || '';
    return `<div class="loc-bring-row ${b.optional ? 'opt' : ''}">
      <img src="${esc(iconFor(b.id, b.id))}" alt="" loading="lazy">
      <span class="loc-bring-main">
        <b><i>${b.count || 1}×</i> ${esc(name)}</b>
        <small>${esc(b.whyRu || b.why || '')}</small>
      </span>
      ${b.optional ? '<em>необязательно</em>' : ''}
    </div>`;
  }

  /** Подбирает иконку инструмента для строки «Что внутри» по английскому тексту (Mini Drill, Drill, Lockpick…). */
  function insideIcon(l, o) {
    const en = o.text || '';
    const key = (l.bring || []).find(x => x.id && en.includes(x.item));
    if (key) return key.id;
    if (/Mini Drill/.test(en)) return 'mini_drill_1';
    if (/^Drill\b/.test(en)) return 'drill_1';
    if (/Glass Cutter/.test(en)) return 'glass_cutter_1';
    if (/Jammer/.test(en)) return 'auto_flipper_1';
    if (/lockpick/i.test(en)) return 'lockpick_1';
    return '';
  }

  /** Строка «Что внутри»: разбирает «N safes: ...» или «Дверь хранилища: ...» на счётчик, объект и способ вскрытия. */
  function insideRow(l, o) {
    const text = o.textRu || o.text || '';
    let count = '';
    let what = text;
    let how = '';
    if (/^Дверь хранилища/i.test(text)) {
      const i = text.indexOf(':');
      if (i >= 0) {
        what = text.slice(0, i);
        how = text.slice(i + 1).trim();
      }
    } else {
      const m = text.match(/^(\d+)\s+([^:]+?)(?::\s*(.*))?$/);
      if (m) {
        count = m[1];
        what = m[2];
        how = m[3] || '';
      }
    }
    const icon = insideIcon(l, o);
    const drill = /Mini Drill|^Drill\b/.test(o.text || '');
    return `<div class="inrow ${drill ? 'hot' : ''}">
      ${count ? `<b class="incount">${esc(count)}</b>` : ''}
      <span class="inwhat">${esc(what)}${o.alarmed ? ' <span class="tag alarm">сигнализация</span>' : ''}</span>
      ${how ? `<span class="inhow">${icon ? `<img src="assets/items-ow/${esc(icon)}.webp" alt="" loading="lazy">` : ''}${esc(how)}</span>` : ''}
    </div>`;
  }

  /** Строка лута на странице локации; клик открывает предмет в каталоге (data-loot-open). */
  function lootRow(it) {
    const r = rarityNum(it);
    const name = itemName(it, it.id);
    const price = it.sell || it.priceAvg || 0;
    return `<button type="button" class="loc-loot-row" data-loot-open="${esc(it.id)}" data-r="${r}" title="Открыть в каталоге">
      <img src="${esc(lootImage(it))}" alt="" loading="lazy">
      <span class="loc-loot-name">${esc(name)}<small>${esc(RARITY[r] || '')}</small></span>
      <b>${price ? '$' + money(price) : ''}</b>
    </button>`;
  }

  /** Страница локации: карта, описание, «Взять с собой», «Что внутри» и полный список лута по убыванию цены. */
  function page(l) {
    const loot = l.lootItems.slice().sort((a, b) => (b.sell || 0) - (a.sell || 0));
    return `<div class="loc-page" data-slug="${esc(l.slug)}">
      <button type="button" class="btn ghost small loc-back" data-back>← Все локации</button>
      <div class="card loc-hero">
        <img class="loc-hero-map" src="assets/locations/${esc(l.slug)}.svg" alt="" loading="lazy">
        <div class="loc-hero-txt">
          ${tagHtml(l)}
          <h2>${esc(l.nameRu || l.name)}</h2>
          <p class="muted">${esc(l.descRu || l.desc)}</p>
          <div class="loc-chips">${chips(l)}</div>
        </div>
        <div class="loc-hero-stat"><small>Лучший лут</small><b>${l.best ? '$' + money(l.best) : '—'}</b></div>
      </div>
      <div class="grid two loc-cols">
        <div class="card">
          <h2>Взять с собой <span class="muted small">${(l.bring || []).length} ${plural((l.bring || []).length, 'предмет', 'предмета', 'предметов')}</span></h2>
          <div class="loc-bring">${(l.bring || []).map(b => bringRow(l, b)).join('') || '<p class="muted small">Ничего не нужно.</p>'}</div>
          <h2 class="loc-sub">Что внутри</h2>
          <div class="loc-inside">${(l.inside || []).map(o => insideRow(l, o)).join('') || '<p class="muted small">Внутри ничего нет.</p>'}</div>
        </div>
        <div class="card">
          <h2>Лут <span class="muted small">${loot.length} ${plural(loot.length, 'предмет', 'предмета', 'предметов')} · нажмите, чтобы открыть в каталоге</span></h2>
          <div class="loc-loot">${loot.map(lootRow).join('')}</div>
        </div>
      </div>
    </div>`;
  }

  function saveUi() {
    try {
      R().saveCalc('loc', ui);
    } catch (e) {}
  }
  function loadUi() {
    try {
      const v = R().loadCalc('loc') || {};
      ui.q = typeof v.q === 'string' ? v.q : '';
      ui.f = ['all', 'drill', 'safes', 'clan'].includes(v.f) ? v.f : 'all';
      ui.sort = ['value', 'safes', 'drill', 'name'].includes(v.sort) ? v.sort : 'value';
    } catch (e) {}
  }

  /**
   * Перерисовывает вкладку: открытую страницу локации (detail) или список с поиском,
   * фильтрами (все / под бур / с сейфами / клановые), сортировкой и сводкой по сейфам.
   */
  function render() {
    if (!bound) return;
    const browser = q('#loc-browser');
    const detail = q('#loc-detail');
    if (!browser || !detail) return;
    const list = locationsWithLoot();
    const one = open ? list.find(l => l.slug === open) : null;
    browser.hidden = !!one;
    if (one) {
      detail.innerHTML = page(one);
      return;
    }
    detail.innerHTML = '';
    const search = q('#loc-search');
    const filter = q('#loc-filter');
    const sort = q('#loc-sort');
    if (search && search.value !== ui.q) search.value = ui.q;
    if (filter && filter.value !== ui.f) filter.value = ui.f;
    if (sort && sort.value !== ui.sort) sort.value = ui.sort;

    const needle = ui.q.trim().toLowerCase();
    let arr = list.filter(
      l =>
        (!needle || l.hay.includes(needle)) &&
        (ui.f === 'all' ||
          (ui.f === 'drill' && l.s.drill > 0) ||
          (ui.f === 'safes' && l.safes > 0) ||
          (ui.f === 'clan' && l.tier > 0)),
    );
    const cmpName = (a, b) => String(a.nameRu || a.name).localeCompare(String(b.nameRu || b.name), 'ru');
    if (ui.sort === 'name') arr = arr.slice().sort(cmpName);
    else {
      const by = { value: l => l.best, safes: l => l.safes, drill: l => l.s.drill }[ui.sort] || (l => l.best);
      arr = arr.slice().sort((a, b) => by(b) - by(a) || cmpName(a, b));
    }
    const drill = arr.reduce((n, l) => n + l.s.drill, 0);
    const safes = arr.reduce((n, l) => n + l.safes, 0);
    const summary = q('#loc-summary');
    if (summary) {
      summary.innerHTML = `${arr.length} ${plural(arr.length, 'локация', 'локации', 'локаций')} · сейфов: <b>${safes}</b>, из них под мини-бур: <b>${drill}</b>`;
    }
    const listEl = q('#loc-list');
    if (listEl) listEl.innerHTML = arr.map(card).join('') || '<p class="muted">Ничего не найдено.</p>';
  }

  /** Открыть страницу локации по slug (вызывается из каталога и подсказок); запоминает скролл списка. */
  function show(slug) {
    const l = locationsWithLoot().find(x => x.slug === slug) || allLocations().find(x => x.slug === slug);
    if (!l) {
      R().toast('Локация не найдена: ' + slug, true);
      return;
    }
    const main = q('main');
    if (main) listTop = main.scrollTop;
    open = slug;
    R().switchTab('locations');
    render();
    if (main) main.scrollTop = 0;
  }

  /** Вернуться к списку локаций, восстановив прежнюю позицию прокрутки. */
  function back() {
    open = null;
    render();
    const main = q('main');
    if (main) main.scrollTop = listTop;
  }

  // ---- «Где найти» и «что открывает ключ» для каталога ----

  /** Локации, в луте которых встречается предмет (для блока «Где найти» в каталоге). */
  function lootLocations(itemId) {
    return locationsWithLoot().filter(l => (l.loot || []).includes(itemId));
  }

  /** HTML-блок «Где найти» для страницы предмета каталога: кнопки-локации с мини-картой. */
  function lootIntel(itemId) {
    const locs = lootLocations(itemId);
    if (!locs.length) return '';
    return `<div class="keyintel lootintel">${locs
      .map(
        l => `<button type="button" class="lootloc" data-loc-open="${esc(l.slug)}">
          <img src="assets/locations/${esc(l.slug)}.svg" alt="" loading="lazy">
          <span><b>${esc(l.nameRu || l.name)}</b><small>${esc(l.typeRu || l.type)}${l.tier ? ` · клан, тир ${ROMAN[l.tier + 1]}` : ''}</small></span>
        </button>`,
      )
      .join('')}</div>`;
  }

  /**
   * HTML-блок «Что открывает ключ» для каталога: для каждой локации, где нужен предмет,
   * показывает, какие замки он открывает (сопоставление по EN/RU-названию), другие замки
   * в этой локации, что ещё взять и лут локации.
   */
  function keyIntel(itemId) {
    if (!itemId) return '';
    const blocks = [];
    for (const l of allLocations()) {
      const entry = (l.bring || []).find(b => b.id === itemId);
      if (!entry) continue;
      const it = R().catalogItemById(itemId);
      const names = [entry.item, it && it.nameEn, it && it.nameRu].filter(Boolean).map(x => String(x).toLowerCase());
      const opens = (l.inside || []).filter(o => {
        const tx = String(o.text || '').toLowerCase();
        return names.some(n => tx.includes(n));
      });
      const rest = (l.inside || []).filter(o => !opens.includes(o) && !/unlocked cupboard/i.test(o.text || ''));
      const others = (l.bring || []).filter(b => b.id !== itemId);
      const loot = l.lootItems.slice().sort((a, b) => (b.sell || 0) - (a.sell || 0));
      blocks.push(`<div class="keyloc">
        <div class="lochead">
          <img class="building" src="assets/locations/${esc(l.slug)}.svg" alt="" loading="lazy">
          <div class="locinfo">
            <span class="loc-tags"><span class="tag">${esc(l.typeRu || l.type)}</span>${
              l.tier ? `<span class="tag clan">Клан · тир ${ROMAN[l.tier + 1] || l.tier}</span>` : ''
            }</span>
            <h3>${esc(l.nameRu || l.name)}</h3>
            <div class="meta muted small">${esc(l.descRu || l.desc)}</div>
          </div>
        </div>
        <div class="kbox key"><b>${entry.optional ? 'Можно взять с собой' : 'Этот предмет открывает'}</b>${
          opens.length
            ? opens
                .map(
                  o =>
                    `<span>${esc(String(o.textRu || o.text).replace(/:\s*.+$/, ''))}${
                      o.alarmed ? ' <span class="tag alarm">сигнализация</span>' : ''
                    }</span>`,
                )
                .join('')
            : `<span>${esc(entry.whyRu || entry.why || 'Замок в этой локации')}</span>`
        }</div>
        ${others.length ? `<div class="kbox"><b>Ещё взять с собой</b>${others.map(b => bringChip(b)).join('')}</div>` : ''}
        ${rest.length ? `<div class="kbox"><b>Другие замки здесь</b>${rest.map(o => `<span>${esc(o.textRu || o.text)}${o.alarmed ? ' <span class="tag alarm">сигнализация</span>' : ''}</span>`).join('')}</div>` : ''}
        ${loot.length ? `<div class="kbox lootstrip"><b>Лут локации</b><div class="lootstrip-imgs">${loot.map(it => `<img data-r="${rarityNum(it)}" src="${esc(lootImage(it))}" alt="" loading="lazy" title="${esc(itemName(it, it.id))}">`).join('')}</div></div>` : ''}
        <button type="button" class="btn ghost small" data-loc-open="${esc(l.slug)}">Открыть в «Локациях»</button>
      </div>`);
    }
    if (!blocks.length) return '';
    return `<div class="keyintel">${blocks.join('')}</div>`;
  }

  /** Компактный чип «N× предмет» для блока «Ещё взять с собой» в keyIntel. */
  function bringChip(b) {
    const it = b.id ? R().catalogItemById(b.id) : null;
    const name = (it && it.nameRu && /[А-Яа-яЁё]/.test(it.nameRu) ? it.nameRu : '') || b.itemRu || b.item || '';
    return `<span class="kitem">${b.id ? `<img src="${esc(iconFor(b.id, b.id))}" alt="" loading="lazy">` : ''}<b>${b.count || 1}×</b> ${esc(name)}${
      b.optional ? ' <i>необязательно</i>' : ''
    }</span>`;
  }

  /** Навешивает обработчики один раз: поиск/фильтры/сортировка, клики по карточкам и ссылкам data-loc-open/data-loot-open. */
  function bind() {
    if (bound) return;
    bound = true;
    const search = q('#loc-search');
    if (search) {
      search.addEventListener('input', () => {
        ui.q = search.value;
        saveUi();
        render();
      });
    }
    const filter = q('#loc-filter');
    if (filter) {
      filter.addEventListener('change', () => {
        ui.f = filter.value;
        saveUi();
        render();
      });
    }
    const sort = q('#loc-sort');
    if (sort) {
      sort.addEventListener('change', () => {
        ui.sort = sort.value;
        saveUi();
        render();
      });
    }
    const listEl = q('#loc-list');
    if (listEl) {
      listEl.addEventListener('click', e => {
        const c = e.target.closest('[data-open]');
        if (!c) return;
        const main = q('main');
        if (main) listTop = main.scrollTop;
        open = c.dataset.open;
        render();
        if (main) main.scrollTop = 0;
      });
    }
    const detail = q('#loc-detail');
    if (detail) {
      detail.addEventListener('click', e => {
        if (e.target.closest('[data-back]')) back();
      });
    }
    if (!docBound) {
      docBound = true;
      document.addEventListener('click', e => {
        const goto = e.target.closest('[data-loc-open]');
        if (goto) {
          e.preventDefault();
          show(goto.dataset.locOpen);
          return;
        }
        const loot = e.target.closest('[data-loot-open]');
        if (loot) {
          const id = loot.dataset.lootOpen;
          if (T.catalog && typeof T.catalog.showItem === 'function') T.catalog.showItem(id);
          else R().toast('Каталог предметов ещё не подключён');
        }
      });
    }
  }

  T.locations = {
    init() {
      loadUi();
      bind();
      render();
    },
    render() {
      if (!bound) return;
      render();
    },
    onShow(tab) {
      if (tab === 'locations') {
        bind();
        render();
      }
    },
    show,
    keyIntel,
    lootIntel,
    lootLocations,
    // для смоук-тестов и отладки
    _list: locationsWithLoot,
    _all: allLocations,
  };
})();
