'use strict';
const fs = require('fs');
const path = require('path');

const MAX_LINES = 300;

/**
 * Следит за лог-файлом игры (файл или самый свежий *.log в папке)
 * и по regex-шаблонам запускает таймеры / отмечает старт и конец забега.
 */
class LogWatcher {
  constructor({ getConfig, onEvent, onStatus }) {
    this.getConfig = getConfig;
    this.onEvent = onEvent;
    this.onStatus = onStatus;
    this.lines = [];
    this.file = null;
    this.offset = 0;
    this.partial = '';
    this.iv = null;
    this.status = {};
  }

  expand(p) {
    if (!p) return '';
    return String(p)
      .replace(/%([^%]+)%/g, (m, k) => process.env[k] || m)
      .replace(/\//g, path.sep);
  }

  resolveFile(cfg) {
    if (cfg.file) {
      const f = this.expand(cfg.file);
      if (fs.existsSync(f) && fs.statSync(f).isFile()) return f;
    }
    // Пустая или старая (Roblox) настройка — берём папку ROB RUN и файл Player.log.
    const own = cfg.dir && !/roblox/i.test(cfg.dir);
    const dir = this.expand(own ? cfg.dir : '%USERPROFILE%\\AppData\\LocalLow\\Kefir\\ROB RUN');
    const player = path.join(dir, 'Player.log');
    if (fs.existsSync(player)) return player;
    if (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return null;
    const candidates = fs
      .readdirSync(dir)
      .filter(n => /\.(log|txt)$/i.test(n))
      .map(n => {
        const full = path.join(dir, n);
        try {
          return { full, mtime: fs.statSync(full).mtimeMs };
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .sort((a, b) => b.mtime - a.mtime);
    return candidates.length ? candidates[0].full : null;
  }

  readTail(file, maxBytes = 64 * 1024) {
    try {
      const st = fs.statSync(file);
      const start = Math.max(0, st.size - maxBytes);
      const len = st.size - start;
      if (len <= 0) return [];
      const fd = fs.openSync(file, 'r');
      try {
        const buf = Buffer.alloc(len);
        fs.readSync(fd, buf, 0, len, start);
        const text = buf.toString('utf8');
        const parts = text.split(/\r?\n/);
        if (start > 0) parts.shift();
        return parts.filter(l => l.trim()).slice(-MAX_LINES);
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      return [];
    }
  }

  setStatus(patch) {
    const next = { ...this.status, ...patch };
    if (JSON.stringify(next) === JSON.stringify(this.status)) return;
    this.status = next;
    this.onStatus(next);
  }

  start() {
    this.stop();
    this.file = null;
    this.offset = 0;
    this.partial = '';
    const cfg = this.getConfig();
    if (!cfg || !cfg.enabled) {
      this.setStatus({ state: 'disabled', file: null, error: null });
      return;
    }
    this.poll();
    this.iv = setInterval(() => this.poll(), 1000);
  }

  restart() {
    this.start();
  }

  stop() {
    if (this.iv) clearInterval(this.iv);
    this.iv = null;
  }

  poll() {
    try {
      const cfg = this.getConfig();
      if (!cfg || !cfg.enabled) {
        this.setStatus({ state: 'disabled' });
        return;
      }
      const file = this.resolveFile(cfg);
      if (!file) {
        this.setStatus({ state: 'waiting', file: null, error: 'файл лога не найден' });
        return;
      }
      const st = fs.statSync(file);
      if (file !== this.file || st.size < this.offset) {
        // новый файл: не проигрываем старые строки, но показываем хвост в просмотрщике
        this.file = file;
        this.offset = st.size;
        this.partial = '';
        this.lines = this.readTail(file, 64 * 1024);
      }
      if (st.size > this.offset) {
        const len = st.size - this.offset;
        const fd = fs.openSync(file, 'r');
        try {
          const buf = Buffer.alloc(len);
          fs.readSync(fd, buf, 0, len, this.offset);
          this.offset = st.size;
          const text = (this.partial + buf.toString('utf8')).replace(/^\uFEFF/, '');
          const parts = text.split(/\r?\n/);
          this.partial = parts.pop() || '';
          for (const line of parts) if (line.trim()) this.handleLine(line, cfg);
        } finally {
          fs.closeSync(fd);
        }
      }
      this.setStatus({ state: 'watching', file, error: null });
    } catch (e) {
      this.setStatus({ state: 'error', error: String((e && e.message) || e) });
    }
  }

  handleLine(line, cfg) {
    this.lines.push(line);
    if (this.lines.length > MAX_LINES) this.lines.splice(0, this.lines.length - MAX_LINES);

    for (const p of cfg.patterns || []) {
      if (!p.enabled || !p.regex) continue;
      let re;
      try {
        re = new RegExp(p.regex, 'i');
      } catch {
        continue;
      }
      const m = re.exec(line);
      if (!m) continue;
      const g = m.groups || {};
      if (p.type === 'timer') {
        const dur = g.dur !== undefined ? Number(g.dur) : Number(p.durationSec);
        if (!(dur > 0)) continue;
        this.onEvent({
          type: 'timer',
          patternId: p.id,
          label: g.label || p.label || p.name || 'Таймер',
          group: g.group || p.group || 'auto',
          durationSec: dur,
          line,
        });
      } else if (p.type === 'runStart') {
        this.onEvent({ type: 'runStart', patternId: p.id, line });
      } else if (p.type === 'runEnd') {
        this.onEvent({ type: 'runEnd', patternId: p.id, outcome: g.outcome || p.outcome || 'unknown', line });
      }
    }
  }

  tail(n = 80) {
    return this.lines.slice(-Math.max(1, Math.min(MAX_LINES, n)));
  }
}

module.exports = LogWatcher;
