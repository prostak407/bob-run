/**
 * Веб-воркер живой подсветки предметов (loot.js).
 *
 * Работает в отдельном потоке, чтобы поиск плиток и сравнение с иконками не подвисали
 * в прозрачном оверлее. Протокол сообщений:
 *   main → worker: { icons, wanted, keys }        — инициализация: RGBA-иконки каталога,
 *                                                   id коллекций/ключей и множество ключей;
 *                  { frame: { data, width, height } } — кадр экрана (RGBA, передаётся transferable).
 *   worker → main: { hits, done: true }           — полный список найденных плиток кадра (одно сообщение на кадр).
 *
 * Частичные результаты по одной плитке намеренно не шлются: иначе оверлей получал бы
 * неполный набор плиток и на время обработки кадра терял плитку под курсором.
 *
 * Тяжёлая математика поиска плиток и корреляции — в icon-match.js (импортируется importScripts):
 * грубый отбор 12×12 → точная NCC на 48px → уточнение лучших иконок на 96px; в кадре
 * перебираются только новые по виду плитки, остальные берутся из кэша по отпечатку.
 */
importScripts('icon-match.js');

let matchDetailed = null;
let wanted = new Set();
let keyIds = new Set();
const cache = new Map(); // отпечаток плитки -> { id, exp }; exp — когда снова пробовать нераспознанную плитку
const RETRY_MS = 2000; // как часто заново пытаться узнать плитку, которая не распозналась с первого раза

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

  // 1. Инициализация: пришли иконки предметов, список «нужных» (коллекции и ключи) и ключей.
  if (m.icons) {
    matchDetailed = RRIcons.createMatcherDetailed(m.icons);
    wanted = new Set(m.wanted || []);
    keyIds = new Set(m.keys || []);
    cache.clear();
    return;
  }

  // 2. Очередной кадр: ищем плитки инвентаря и распознаём предметы по иконкам.
  const hits = [];
  if (matchDetailed) {
    const now = performance.now();
    for (const b of RRIcons.findTiles(m.frame)) {
      const sig = signature(m.frame, b);
      let entry = cache.get(sig);
      if (!entry || (entry.id === null && entry.exp <= now)) {
        let found = null;
        const list = matchDetailed(m.frame, b);
        for (const r of list) {
          // Порог для ключей ниже (в игре они перекрашены), но ключом считается только
          // настоящий ключ из списка keys, а не любой предмет со словом key в id.
          if (RRIcons.acceptMatch(r, keyIds.has(r.id))) {
            found = r.id;
            break;
          }
        }
        // Нераспознанную плитку запоминаем ненадолго: она могла быть перекрыта
        // или ещё не дорисована, поэтому через пару секунд пробуем снова.
        entry = { id: found, exp: found === null ? now + RETRY_MS : 0 };
        cache.delete(sig);
        cache.set(sig, entry);
        // Кэш ограничен, чтобы память воркера не росла при долгой игре.
        if (cache.size > 600) cache.delete(cache.keys().next().value);
      }
      if (entry.id) hits.push({ ...b, id: entry.id, wanted: wanted.has(entry.id), key: keyIds.has(entry.id) });
    }
  }
  // Кадр отдаём только целиком: частичные списки плиток заставляли оверлей на каждом
  // сообщении перезаписывать boxes неполным набором и прятать карточку под курсором.
  postMessage({ hits, done: true });
};
