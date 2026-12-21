'use strict';
/**
 * Проверка сканера без игры: рисуем «инвентарь» в offscreen-окне (карточки с иконками
 * из ROB RUN Wiki), снимаем скриншот и прогоняем через OCR + сопоставление с реальной
 * базой коллекций и каталогом.
 *
 * Запуск:  npm run test:scanner
 */
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const Scanner = require('../src/main/scanner');

const ROOT = path.join(__dirname, '..');
const RENDERER = path.join(ROOT, 'src', 'renderer');

function readJson(name) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'data', name), 'utf8'));
}

function esc(s) {
  return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
}

function dataUrl(rel) {
  const abs = path.join(RENDERER, rel);
  if (!fs.existsSync(abs)) return '';
  const ext = path.extname(rel).toLowerCase();
  const mime = ext === '.webp' ? 'image/webp' : ext === '.svg' ? 'image/svg+xml' : 'image/png';
  return `data:${mime};base64,${fs.readFileSync(abs).toString('base64')}`;
}

function card(item) {
  const icon = dataUrl(item.img);
  return `<div style="display:flex;align-items:center;gap:14px;background:#262b36;border:1px solid #3a4150;border-radius:10px;padding:14px 18px">
    ${icon ? `<img src="${icon}" style="width:56px;height:56px;object-fit:contain;flex:none" />` : ''}
    <div><div style="font-size:24px;font-weight:600">${esc(item.nameEn)}</div>
    <div style="font-size:20px;color:#ffbf5a;margin-top:6px">$${Number(item.price).toLocaleString('en-US')}</div></div>
  </div>`;
}

app.whenReady().then(async () => {
  let code = 1;
  try {
    const cols = readJson('collections.json');
    const catalog = readJson('items.json').items || [];

    // Пять позиций коллекций с уникальными английскими названиями и иконками.
    const WANT_IDS = ['common_2_1', 'extra_3_2', 'special_1_2', 'special_5_2', 'unique_6_3'];
    const colByName = new Map();
    for (const it of cols.items) {
      if (!colByName.has(it.name)) colByName.set(it.name, it);
    }
    const picked = WANT_IDS.map(id => cols.items.find(i => i.id === id));
    if (picked.some(p => !p)) throw new Error('В data/collections.json нет нужных тестовых предметов');

    // Плюс один предмет только из каталога (не входит в коллекции) — проверяем запасной путь.
    const colRu = new Set(cols.items.map(i => i.name));
    const catItem = catalog.find(
      c => c.id === 'painkiller_1' && c.icon && !colRu.has(c.nameRu),
    );
    if (!catItem) throw new Error('В data/items.json нет тестового предмета каталога painkiller_1');

    const items = [
      ...[...colByName.values()].map(it => ({
        id: it.id,
        name: it.name,
        nameEn: it.nameEn || '',
        aliases: [...new Set([it.name, it.nameEn].filter(Boolean))],
        price: Number(it.price) || 0,
        setId: it.setId || '',
        qty: Number(it.qty) || 1,
        img: it.img || '',
        rarity: it.rarity || '',
        colorHint: it.rarityColor || '',
      })),
      {
        id: 'cat_' + catItem.id,
        name: catItem.nameRu,
        nameEn: catItem.nameEn,
        aliases: [catItem.nameRu, catItem.nameEn],
        price: Number(catItem.priceAvg) || 0,
        setId: '',
        qty: 1,
        img: catItem.icon || '',
        rarity: catItem.rarity || '',
        colorHint: catItem.rarityColor || '',
      },
    ];

    const cards = [
      ...picked.map(p => ({ nameEn: p.nameEn, price: p.price, img: p.img, expected: p.name, setName: '' })),
      { nameEn: catItem.nameEn, price: catItem.priceAvg, img: catItem.icon, expected: catItem.nameRu, setName: '' },
    ];
    const expectedByEn = new Map(cards.map(c => [c.nameEn, c.expected]));
    const expectedNames = cards.map(c => c.expected);

    const win = new BrowserWindow({ width: 1000, height: 660, show: false, webPreferences: { offscreen: true } });
    const html = `<!doctype html><html><body style="margin:0;background:#1c1f26;color:#f2f2f2;font-family:'Segoe UI',Arial,sans-serif">
      <div style="padding:24px;display:grid;grid-template-columns:1fr 1fr;gap:18px">
        ${cards.map(card).join('')}
      </div></body></html>`;
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    await new Promise(r => setTimeout(r, 800));

    const img = await win.webContents.capturePage();
    const size = img.getSize();
    const buffer = img.toPNG();
    console.log('[test] screenshot', size.width, 'x', size.height, buffer.length, 'bytes');
    fs.writeFileSync(path.join(os.tmpdir(), 'rr-scan-test.png'), buffer);

    const scanner = new Scanner({
      getItems: () => items,
      getSets: () => cols.sets,
      getSettings: () => ({}),
      cacheDir: path.join(os.tmpdir(), 'rr-tess-cache'),
      onProgress: p => {
        if (p.status && p.progress) process.stdout.write(`\r[ocr] ${p.status} ${Math.round(p.progress * 100)}%   `);
      },
    });

    const res = await scanner.recognizeCapture({
      buffer,
      imgW: size.width,
      imgH: size.height,
      dipW: size.width,
      dipH: size.height,
    });
    console.log('\n[test] ms:', res.ms);
    console.log(
      '[test] hits:',
      res.hits
        .map(
          h =>
            `${h.name} (${h.nameEn}) [${h.setName || 'каталог'}, $${h.price}] ${Math.round(h.score * 100)}% @${Math.round(h.bbox.x)},${Math.round(h.bbox.y)}${h.img ? ' +icon' : ''}`,
        )
        .join(' | ') || '(none)',
    );
    console.log('[test] ocr text:', res.text.replace(/\s+/g, ' ').slice(0, 320));

    // Сверяем: найденные английские алиасы → ожидаемые русские названия.
    const found = new Set();
    for (const h of res.hits) {
      const ru = expectedByEn.get(h.nameMatched) || expectedByEn.get(h.nameEn);
      if (ru) found.add(ru);
    }
    const missing = expectedNames.filter(n => !found.has(n));
    const falsePos = res.hits
      .filter(h => !expectedNames.includes(h.name))
      .map(h => `${h.name} (${h.text})`);
    const iconsOk = res.hits
      .filter(h => expectedNames.includes(h.name))
      .every(h => h.img && fs.existsSync(path.join(RENDERER, h.img)));
    console.log(
      '[test] found:',
      [...found].join(', ') || 'none',
      '| missing:',
      missing.join(', ') || 'none',
      '| false positives:',
      falsePos.join(', ') || 'none',
      '| icons ok:',
      iconsOk,
    );

    code = missing.length === 0 && falsePos.length === 0 && iconsOk ? 0 : 2;
    await scanner.terminate();
    win.destroy();
  } catch (e) {
    console.error('[test] error', e);
  }
  app.exit(code);
});
