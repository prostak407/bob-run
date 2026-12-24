'use strict';
const fs = require('fs');
const path = require('path');

/**
 * Пути к логам игры ROB RUN (Unity, издатель Kefir).
 *
 * На Windows игра пишет два файла в стандартную папку Unity LocalLow:
 *   %USERPROFILE%\AppData\LocalLow\Kefir\ROB RUN\Player.log       — текущий запуск;
 *   %USERPROFILE%\AppData\LocalLow\Kefir\ROB RUN\Player-prev.log  — предыдущий запуск.
 *
 * Папка %LOCALAPPDATA%\Roblox\logs относится к Roblox и к ROB RUN никакого отношения
 * не имеет — в ранних версиях компаньона она ошибочно стояла значением по умолчанию.
 */
const GAME_LOG_DIR = '%USERPROFILE%\\AppData\\LocalLow\\Kefir\\ROB RUN';
const GAME_LOG_FILE = 'Player.log';
const GAME_LOG_PREV_FILE = 'Player-prev.log';

/**
 * Разворачивает переменные окружения вида %USERPROFILE% и приводит слэши к Windows-виду.
 * Неизвестные переменные остаются как есть — путь просто не найдётся при проверке.
 */
function expandEnv(p) {
  if (!p) return '';
  return String(p)
    .replace(/%([^%]+)%/g, (m, k) => process.env[k] || m)
    .replace(/\//g, path.sep);
}

/**
 * Определяет старые/ошибочные значения папки логов, которые могли сохраниться
 * в настройках прежних версий или в свежих дефолтах до исправления:
 *   - пустая строка;
 *   - путь к логам Roblox (%LOCALAPPDATA%\Roblox\logs);
 *   - %LOCALAPPDATA%\Low\Kefir\ROB RUN — потерянный сегмент LocalLow
 *     (такой папки на диске не существует, правильный путь лежит в AppData\LocalLow).
 * Пользовательские пути, не похожие на эти шаблоны, не считаются устаревшими.
 */
function isLegacyLogDir(raw) {
  if (!raw) return true;
  const s = String(raw).trim();
  if (!s) return true;
  if (/roblox/i.test(s)) return true;
  if (/AppData[\\/]+Local[\\/]+Low[\\/]+Kefir/i.test(s)) return true;
  if (/^%LOCALAPPDATA%[\\/]+Low[\\/]+Kefir/i.test(s)) return true;
  return false;
}

/** Исправляет устаревшее значение на папку ROB RUN; корректный пользовательский путь возвращает как есть. */
function normalizeLogDir(raw) {
  return isLegacyLogDir(raw) ? GAME_LOG_DIR : String(raw).trim();
}

/**
 * Список кандидатов для чтения лога: сначала настроенная папка (или стандартная,
 * если настройка устарела), затем стандартная папка ROB RUN как запасной вариант.
 * Дубликаты убираются, чтобы не проверять одну и ту же папку дважды.
 */
function logDirCandidates(raw) {
  const list = [expandEnv(normalizeLogDir(raw)), expandEnv(GAME_LOG_DIR)].filter(Boolean);
  return [...new Set(list.map(p => path.normalize(p)))];
}

function isDirectory(p) {
  try {
    return !!p && fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Возвращает первую существующую папку из кандидатов (настройка → стандартная ROB RUN).
 * Если не существует ни одна, возвращает основной кандидат — чтобы в статусе было видно,
 * какой путь приложение ожидает.
 */
function resolveLogDir(raw) {
  const dirs = logDirCandidates(raw);
  return dirs.find(isDirectory) || dirs[0];
}

module.exports = {
  GAME_LOG_DIR,
  GAME_LOG_FILE,
  GAME_LOG_PREV_FILE,
  expandEnv,
  isLegacyLogDir,
  normalizeLogDir,
  logDirCandidates,
  resolveLogDir,
};
