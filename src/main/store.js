'use strict';
const fs = require('fs');
const path = require('path');

const isObject = v => v && typeof v === 'object' && !Array.isArray(v);

function deepMerge(base, patch) {
  if (!isObject(base) || !isObject(patch)) return patch === undefined ? base : patch;
  const out = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    out[k] = isObject(v) && isObject(base[k]) ? deepMerge(base[k], v) : v;
  }
  return out;
}

/**
 * Простое JSON-хранилище в userData. При первом запуске берёт дефолты из /data.
 */
class JsonStore {
  constructor(name, defaultsFile, dir, opts = {}) {
    this.name = name;
    this.file = path.join(dir, `${name}.json`);
    let defaults = {};
    try {
      defaults = JSON.parse(fs.readFileSync(defaultsFile, 'utf8'));
    } catch {
      defaults = {};
    }
    this.defaults = defaults;

    let saved = null;
    // Справочные данные (fresh: true) всегда берутся из комплекта приложения:
    // иначе старые копии в userData перекрывали бы обновлённые items/locations после апдейта.
    if (!opts.fresh) {
      try {
        saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      } catch {
        saved = null;
      }
    }
    this.data = saved ? deepMerge(defaults, saved) : defaults;
    this.save();
  }

  get() {
    return this.data;
  }

  replace(data) {
    this.data = data;
    this.save();
    return this.data;
  }

  patch(patch) {
    this.data = deepMerge(this.data, patch);
    this.save();
    return this.data;
  }

  reset() {
    this.data = JSON.parse(JSON.stringify(this.defaults));
    this.save();
    return this.data;
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2), 'utf8');
  }
}

module.exports = JsonStore;
