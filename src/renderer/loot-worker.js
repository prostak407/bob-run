/**
 * Веб-воркер живой подсветки предметов (loot.js).
 *
 * Работает в отдельном потоке, чтобы поиск плиток и сравнение с иконками не подвисали
 * в прозрачном оверлее. Протокол сообщений:
 *   main → worker: { icons, wanted }            — инициализация: RGBA-иконки каталога и id нужных предметов;
 *                  { frame: { data, width, height } } — кадр экрана (RGBA, передаётся transferable).
 *   worker → main: { hits, done: true }         — полный список найденных плиток кадра (одно сообщение на кадр).
 *
 * Частичные результаты по одной плитке намеренно не шлются: иначе оверлей получал бы
 * неполный набор плиток и на время обработки кадра терял плитку под курсором.
 *
 * Тяжёлая математика поиска плиток и корреляции — в icon-match.js (импортируется importScripts).
 */
importScripts('icon-match.js');

let match = null;
let wanted = new Set();
const cache = new Map(); // отпечаток плитки -> id предмета или null (чтобы не пересчитывать каждый кадр)

/**
 * Дешёвый отпечаток плитки: форма (широкая/квадратная) + сетка 7×7 из квантованных
 * по 3 битам каналов R/G/B. Одинаковые по виду плитки берут результат из кэша.
 */
function signature(img, b) {
  let s = `${b.w > b.h * 1.5 ? 'w' : 's'}`;
  for (let j = 1; j < 8; j++)
    for (let i = 1; i < 8; i++) {
      const p = ((b.y + ((b.h * j) >> 3)) * img.width + b.x + ((b.w * i) >> 3)) * 4;
      s += (img.data[p] >> 5).toString() + (img.data[p + 1] >> 5) + (img.data[p + 2] >> 5);
    }
  return s;
}

onmessage = e => {
  const m = e.data;

  // 1. Инициализация: пришли иконки предметов и список «нужных» (коллекции и ключи).
  if (m.icons) {
    match = RRIcons.createMatcher(m.icons);
    wanted = new Set(m.wanted);
    return;
  }

  // 2. Очередной кадр: ищем плитки инвентаря и распознаём предметы по иконкам.
  const hits = [];
  if (match) {
    for (const b of RRIcons.findTiles(m.frame)) {
      const key = signature(m.frame, b);
      if (!cache.has(key)) {
        const r = match(m.frame, b);
        // Ключи в игре перекрашены относительно базовых иконок, поэтому для них порог ниже;
        // для остальных предметов дополнительно ограничиваем среднюю разницу цвета (diff).
        const isKey = /key/.test(r.id || '');
        const found = isKey
          ? r.score >= 0.35 && r.diff < 60
            ? r.id
            : null
          : r.score >= 0.6 && r.diff < (r.score >= 0.75 ? 55 : 48)
            ? r.id
            : null;
        cache.set(key, found);
        // Кэш ограничен, чтобы память воркера не росла при долгой игре.
        if (cache.size > 600) cache.delete(cache.keys().next().value);
      }
      const id = cache.get(key);
      if (id) hits.push({ ...b, id, wanted: wanted.has(id) });
    }
  }
  // Кадр отдаём только целиком: частичные списки плиток заставляли оверлей на каждом
  // сообщении перезаписывать boxes неполным набором и прятать карточку под курсором.
  postMessage({ hits, done: true });
};
