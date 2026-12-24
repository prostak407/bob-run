'use strict';
/**
 * Загрузка иконок каталога для живого распознавания по картинке (lootInit → loot-worker).
 *
 * Почему отдельный модуль:
 *  - nativeImage главного процесса не декодирует WebP (createFromPath возвращает пустую
 *    картинку), поэтому для предметов без PNG берём заранее сконвертированный PNG из
 *    assets/items-ow-png (scripts/convert-webp-icons.js), а не оригинальный .webp;
 *  - иконки передаются в воркер как есть (до 128px по большей стороне): шаблоны matcher'а
 *    всё равно готовятся в 48px и 96px, а уменьшение до 64px раньше стирало эмблемы и
 *    номера ключей и превращало тонкие цепочки ожерелий в кашу.
 */
const fs = require('fs');
const path = require('path');

// Иконки в каталоге — 112–128px, поэтому в воркер передаём их без уменьшения:
// раньше они сжимались до 64px, и у ключей пропадали эмблемы и номера, а тонкие
// цепочки (ожерелья) превращались в кашу. Полный набор 579 иконок — около 30 МБ,
// передаётся один раз при инициализации воркера.
const ICON_MAX = 128; // максимальная сторона RGBA-иконки, передаваемой в воркер
const OW_PNG_DIR = 'assets/items-ow-png';

/** Путь к PNG-иконке предмета относительно src/renderer или '' если картинки нет. */
function iconRel(it, exists) {
  if (!it) return '';
  if (it.icon && exists(it.icon)) return it.icon;
  if (it.iconOw) {
    const name = path.posix.basename(String(it.iconOw).replace(/\\/g, '/')).replace(/\.(webp|png)$/i, '');
    const png = `${OW_PNG_DIR}/${name}.png`;
    if (exists(png)) return png;
    // На случай, если в данных когда-нибудь появится прямой PNG в iconOw.
    if (/\.png$/i.test(it.iconOw) && exists(it.iconOw)) return it.iconOw;
  }
  const fallback = `assets/items/${it.id}.png`;
  if (exists(fallback)) return fallback;
  return '';
}

/** Декодирует PNG в RGBA, уменьшая до maxSide по большей стороне (nativeImage отдаёт BGRA). */
function loadIconRgba(nativeImage, absPath, maxSide = ICON_MAX) {
  let img = nativeImage.createFromPath(absPath);
  if (!img || img.isEmpty()) return null;
  const size = img.getSize();
  const k = Math.min(1, maxSide / Math.max(size.width || 1, size.height || 1));
  if (k < 1) {
    const w = Math.max(1, Math.round(size.width * k));
    const h = Math.max(1, Math.round(size.height * k));
    img = img.resize({ width: w, height: h, quality: 'best' });
  }
  const { width, height } = img.getSize();
  if (!width || !height) return null;
  const px = img.toBitmap(); // BGRA → RGBA
  for (let i = 0; i < px.length; i += 4) {
    const b = px[i];
    px[i] = px[i + 2];
    px[i + 2] = b;
  }
  return { width, height, data: new Uint8Array(px.buffer, px.byteOffset, px.length) };
}

/**
 * Собирает список иконок { id, width, height, data } и id «нужных» предметов
 * (коллекции и ключи) для подсветки. Предметы без картинки пропускаются.
 */
function loadLootIcons(nativeImage, rendererDir, items, isWanted) {
  const exists = rel => fs.existsSync(path.join(rendererDir, rel));
  const icons = [];
  const wanted = [];
  const missing = [];
  for (const it of items || []) {
    const rel = iconRel(it, exists);
    if (!rel) {
      missing.push(it.id);
      continue;
    }
    const rgba = loadIconRgba(nativeImage, path.join(rendererDir, rel));
    if (!rgba) {
      missing.push(it.id);
      continue;
    }
    icons.push({ id: it.id, key: it.owType === 'Key', ...rgba });
    if (typeof isWanted === 'function' && isWanted(it)) wanted.push(it.id);
  }
  return { icons, wanted, missing };
}

module.exports = { ICON_MAX, OW_PNG_DIR, iconRel, loadIconRgba, loadLootIcons };
