'use strict';
/**
 * Конвертация WebP-иконок каталога в PNG для распознавания по иконкам.
 *
 * Chromium умеет рисовать WebP в <img>/<canvas>, а nativeImage в главном процессе —
 * нет (createFromPath для .webp возвращает пустую картинку). Поэтому для живого
 * сопоставления (loot.js → loot-worker.js → icon-match.js) заранее готовим PNG:
 *   src/renderer/assets/items-ow/*.webp → src/renderer/assets/items-ow-png/*.png
 *
 * По умолчанию конвертируются только иконки, на которые ссылаются предметы каталога
 * без готового PNG (it.icon): их использует lootInit. Флаг --all конвертирует все WebP.
 *
 * Запуск:  npx electron scripts/convert-webp-icons.js --no-sandbox
 */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const RENDERER = path.join(ROOT, 'src', 'renderer');
const SRC_DIR = path.join(RENDERER, 'assets', 'items-ow');
const OUT_DIR = path.join(RENDERER, 'assets', 'items-ow-png');
const ITEMS_FILE = path.join(ROOT, 'data', 'items.json');

/** Список WebP-файлов для конвертации: только нужные каталогу или все (--all). */
function pickFiles() {
  if (!fs.existsSync(SRC_DIR)) return [];
  const all = fs
    .readdirSync(SRC_DIR)
    .filter(f => /\.webp$/i.test(f) && fs.statSync(path.join(SRC_DIR, f)).isFile())
    .sort();
  if (process.argv.includes('--all')) return all;
  const wanted = new Set();
  try {
    const items = JSON.parse(fs.readFileSync(ITEMS_FILE, 'utf8')).items || [];
    for (const it of items) {
      if (it.icon || !it.iconOw) continue;
      const m = /^assets\/items-ow\/([^/]+)\.webp$/i.exec(it.iconOw);
      if (m) wanted.add(`${m[1]}.webp`);
    }
  } catch (e) {
    console.error('[webp→png] не удалось прочитать data/items.json:', e.message);
  }
  return all.filter(f => wanted.has(f));
}

async function convert(files) {
  const payload = files.map(f => ({
    f,
    b64: fs.readFileSync(path.join(SRC_DIR, f)).toString('base64'),
  }));
  const win = new BrowserWindow({ show: false, width: 100, height: 100 });
  try {
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent('<!doctype html><body></body>'));
    // Рисуем каждый WebP на canvas в Chromium и забираем PNG (data URL).
    // На всякий случай ограничиваем декодирование таймаутом: битый WebP не должен вешать конвертацию.
    const out = await win.webContents.executeJavaScript(`(async () => {
      const res = [];
      for (const x of ${JSON.stringify(payload)}) {
        try {
          const img = new Image();
          const loaded = new Promise((resolve, reject) => {
            img.onload = resolve;
            img.onerror = () => reject(new Error('не декодируется'));
          });
          img.src = 'data:image/webp;base64,' + x.b64;
          const ok = await Promise.race([loaded.then(() => true), new Promise(r => setTimeout(() => r(false), 3000))]);
          if (!ok) throw new Error('таймаут декодирования');
          if (!img.naturalWidth || !img.naturalHeight) throw new Error('пустой размер');
          const c = document.createElement('canvas');
          c.width = img.naturalWidth;
          c.height = img.naturalHeight;
          c.getContext('2d').drawImage(img, 0, 0);
          res.push({ f: x.f, data: c.toDataURL('image/png') });
        } catch (e) {
          res.push({ f: x.f, err: String((e && e.message) || e) });
        }
      }
      return res;
    })()`);
    fs.mkdirSync(OUT_DIR, { recursive: true });
    let ok = 0;
    for (const r of out) {
      if (r.err) {
        console.warn(`[webp→png] пропуск ${r.f}: ${r.err}`);
        continue;
      }
      const buf = Buffer.from(String(r.data).replace(/^data:image\/png;base64,/, ''), 'base64');
      fs.writeFileSync(path.join(OUT_DIR, r.f.replace(/\.webp$/i, '.png')), buf);
      ok++;
    }
    return { total: files.length, ok };
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}

if (require.main === module || process.versions.electron) {
  app.commandLine.appendSwitch('disable-gpu');
  app.whenReady().then(async () => {
    let code = 0;
    try {
      const files = pickFiles();
      console.log(`[webp→png] файлов к конвертации: ${files.length}`);
      if (!files.length) {
        console.log('[webp→png] нечего конвертировать');
      } else {
        const r = await convert(files);
        console.log(`[webp→png] готово: ${r.ok} из ${r.total} → ${path.relative(ROOT, OUT_DIR)}`);
        if (r.ok !== r.total) code = 2;
      }
    } catch (e) {
      console.error('[webp→png] ошибка:', e);
      code = 1;
    }
    app.exit(code);
  });
}

module.exports = { SRC_DIR, OUT_DIR, pickFiles, convert };
