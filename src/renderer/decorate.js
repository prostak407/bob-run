/* Картинки для меню, шапок разделов, таймеров и плиток. Следит за перерисовками и добавляет их заново. */
(() => {
  const item = id => `assets/items-ow/${id}.webp`;
  const loc = s => `assets/locations/${s}.svg`;
  // раздел: [здание в шапке, значок в меню, подпись]
  const TABS = {
    overview: ['playerplot', item('cash_1'), 'Всё важное на одном экране'],
    timers: ['city-mansion', item('watch_1'), 'Грядки, реактор, груз и город'],
    grow: ['drugslab', 'assets/items/drugs_2.png', 'Урожай и доход плантации'],
    lab: ['city-drug-house', 'assets/items/vial_5.png', 'Реактор, фризер и прибыль'],
    collections: ['city-gallery', item('headphones_3'), 'Наборы и награды'],
    catalog: ['city-electronics-store-east', item('laptop_1'), 'Все предметы и цены'],
    scanner: ['city-pharmacy-shop-east', item('phone_2'), 'Распознавание инвентаря'],
    runs: ['city-parking', item('car_trinket_1'), 'Забеги вручную'],
    stats: ['city-bank', 'assets/items/bank_cargo_cashbag.png', 'Время в игре и вылазки'],
    locations: ['city-hotel-grand', loc('city-bank'), 'Здания и что в них'],
    clan: ['settlementhangar', 'assets/items/cube.png', 'Клановые дела'],
    raid: ['city-police-station', item('lockpick_1'), 'Налёты, рейды и тюрьма'],
    settings: ['city-equipment-store-east', item('car_spare_parts_1'), 'Клавиши и поведение'],
  };
  const WORDS = [
    [/фризер/i, item('cargo_charge_workbench_lab_freezer_1')],
    [/реактор|лаборат|кристал/i, 'assets/items/vial_5.png'],
    [/куст|гряд|урож|теплиц/i, 'assets/items/drugs_2.png'],
    [/город|федерал/i, loc('city-police-station')],
    [/груз|ящик|карго|верстак/i, 'assets/items/cargo_cashbag.png'],
    [/таймер/i, item('watch_1')],
    [/забег/i, item('car_trinket_1')],
    [/коллекц/i, item('headphones_3')],
    [/скан/i, item('phone_2')],
  ];

  function add(parent, src, cls) {
    if (!parent || parent.querySelector(`:scope > img.${cls}`)) return;
    const img = new Image();
    img.src = src;
    img.alt = '';
    img.className = cls;
    img.onerror = () => { img.style.display = 'none'; };
    parent.prepend(img);
  }

  function decorate() {
    for (const [id, [building, icon, text]] of Object.entries(TABS)) {
      const button = document.querySelector(`#nav button[data-tab="${id}"]`);
      add(button, icon, 'nav-pic');
      const section = document.getElementById(`tab-${id}`);
      if (section && !section.querySelector(':scope > .hero-banner')) {
        const hero = document.createElement('div');
        hero.className = 'hero-banner';
        hero.innerHTML = `<div><b>${button ? button.textContent.trim() : ''}</b><span>${text}</span></div>`;
        add(hero, loc(building), 'hero-pic');
        section.prepend(hero);
      }
    }
    document.querySelectorAll('.preset, .timer-item, .timer-row, .kpi, .stat, #ov-quick button').forEach(el => {
      const source = el.querySelector('.t-name, .t-label, .k-label, .p-label') || el;
      const hit = WORDS.find(([re]) => re.test(source.textContent));
      if (!hit) return;
      const ring = el.querySelector(':scope > .t-ring');
      if (ring && !ring.querySelector('img')) ring.textContent = '';
      add(ring || el, hit[1], 'timer-pic');
    });
  }

  decorate();
  new MutationObserver(decorate).observe(document.body, { childList: true, subtree: true });
})();
