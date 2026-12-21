'use strict';
/**
 * Собирает значок приложения src/renderer/assets/icon.ico из иконки вентилятора
 * (ROB RUN Wiki, src/renderer/assets/items/fan_3.png) на тёмной скруглённой подложке.
 * Чистый Node.js (zlib) — без ImageMagick/Python.
 *
 * Запуск: node scripts/make-icon.js
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..');
const SRC_PNG = path.join(ROOT, 'src', 'renderer', 'assets', 'items', 'fan_3.png');
const OUT_ICO = path.join(ROOT, 'src', 'renderer', 'assets', 'icon.ico');
const PREVIEW_PNG = path.join(ROOT, 'src', 'renderer', 'assets', 'icon-preview.png');

/* ---------------------------------------------------------------- PNG codec */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('Не PNG');
  let off = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  if (bitDepth !== 8 || colorType !== 6 || interlace !== 0) {
    throw new Error(`Поддерживается только 8-битный RGBA PNG без интерлейса (тут ${bitDepth}/${colorType}/${interlace})`);
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const bpp = 4;
  const stride = width * bpp;
  const out = new Uint8Array(width * height * 4);
  const prev = new Uint8Array(stride);
  const cur = new Uint8Array(stride);
  let p = 0;
  for (let y = 0; y < height; y++) {
    const ft = raw[p++];
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? cur[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      let v = raw[p++];
      if (ft === 1) v = (v + a) & 255;
      else if (ft === 2) v = (v + b) & 255;
      else if (ft === 3) v = (v + ((a + b) >> 1)) & 255;
      else if (ft === 4) {
        const pa = Math.abs(b - c);
        const pb = Math.abs(a - c);
        const pc = Math.abs(a + b - 2 * c);
        const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        v = (v + pr) & 255;
      }
      cur[x] = v;
    }
    out.set(cur, y * stride);
    prev.set(cur);
  }
  return { width, height, data: out };
}

function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ---------------------------------------------------------------- raster */

function resize(src, sw, sh, dw, dh) {
  const out = new Float32Array(dw * dh * 4);
  const down = dw <= sw;
  for (let y = 0; y < dh; y++) {
    for (let x = 0; x < dw; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let wsum = 0;
      if (down) {
        // точное усреднение по площади (premultiplied alpha)
        const x0 = (x * sw) / dw;
        const x1 = ((x + 1) * sw) / dw;
        const y0 = (y * sh) / dh;
        const y1 = ((y + 1) * sh) / dh;
        for (let sy = Math.floor(y0); sy < Math.ceil(y1); sy++) {
          const wy = Math.min(sy + 1, y1) - Math.max(sy, y0);
          if (wy <= 0) continue;
          for (let sx = Math.floor(x0); sx < Math.ceil(x1); sx++) {
            const wx = Math.min(sx + 1, x1) - Math.max(sx, x0);
            if (wx <= 0) continue;
            const w = wx * wy;
            const i = (Math.min(sh - 1, sy) * sw + Math.min(sw - 1, sx)) * 4;
            const al = src[i + 3] / 255;
            r += src[i] * al * w;
            g += src[i + 1] * al * w;
            b += src[i + 2] * al * w;
            a += al * w;
            wsum += w;
          }
        }
      } else {
        // билинейная интерполяция (premultiplied alpha)
        const fx = ((x + 0.5) * sw) / dw - 0.5;
        const fy = ((y + 0.5) * sh) / dh - 0.5;
        const ix = Math.floor(fx);
        const iy = Math.floor(fy);
        const tx = fx - ix;
        const ty = fy - iy;
        const taps = [
          [ix, iy, (1 - tx) * (1 - ty)],
          [ix + 1, iy, tx * (1 - ty)],
          [ix, iy + 1, (1 - tx) * ty],
          [ix + 1, iy + 1, tx * ty],
        ];
        for (const [px, py, w] of taps) {
          const cx = Math.min(sw - 1, Math.max(0, px));
          const cy = Math.min(sh - 1, Math.max(0, py));
          const i = (cy * sw + cx) * 4;
          const al = src[i + 3] / 255;
          r += src[i] * al * w;
          g += src[i + 1] * al * w;
          b += src[i + 2] * al * w;
          a += al * w;
          wsum += w;
        }
      }
      const o = (y * dw + x) * 4;
      if (wsum > 0 && a > 0) {
        out[o] = r / a;
        out[o + 1] = g / a;
        out[o + 2] = b / a;
        out[o + 3] = (a / wsum) * 255;
      }
    }
  }
  return out;
}

/** Рисует подложку и вентилятор, возвращает RGBA 128×128 (Uint8Array). */
function makeBase(fan) {
  const S = 128;
  const base = new Uint8Array(S * S * 4);
  const inRoundRect = (x, y, x0, y0, x1, y1, r) => {
    if (x < x0 || x > x1 || y < y0 || y > y1) return false;
    const dx = Math.max(x0 + r - x, 0, x - (x1 - r));
    const dy = Math.max(y0 + r - y, 0, y - (y1 - r));
    return dx * dx + dy * dy <= r * r;
  };
  const x0 = 4;
  const y0 = 4;
  const x1 = 123;
  const y1 = 123;
  const r = 27;
  const SS = 4;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      // фон: скруглённый квадрат с градиентом и тёплым отблеском за вентилятором
      let cov = 0;
      let ring = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const px = x + (sx + 0.5) / SS;
          const py = y + (sy + 0.5) / SS;
          if (inRoundRect(px, py, x0, y0, x1, y1, r)) cov++;
          if (inRoundRect(px, py, x0, y0, x1, y1, r) && !inRoundRect(px, py, x0 + 2.2, y0 + 2.2, x1 - 2.2, y1 - 2.2, r - 2.2)) ring++;
        }
      }
      const a = cov / (SS * SS);
      if (a <= 0) continue;
      const t = (x + y) / (2 * S);
      let R = 27 - 16 * t;
      let G = 36 - 20 * t;
      let B = 54 - 27 * t;
      const dx = x - 64;
      const dy = y - 56;
      const glow = Math.max(0, 1 - Math.sqrt(dx * dx + dy * dy) / 62);
      R += glow * 34;
      G += glow * 20;
      B += glow * 4;
      const ringA = ring / (SS * SS);
      // тонкая оранжевая рамка (как акцент интерфейса #ff9f1c)
      R = R * (1 - ringA) + 255 * ringA;
      G = G * (1 - ringA) + 159 * ringA;
      B = B * (1 - ringA) + 28 * ringA;
      const i = (y * S + x) * 4;
      base[i] = Math.min(255, Math.round(R));
      base[i + 1] = Math.min(255, Math.round(G));
      base[i + 2] = Math.min(255, Math.round(B));
      base[i + 3] = Math.round(a * 255);
    }
  }

  // вентилятор поверх подложки
  const FS = 104;
  const fanR = resize(fan.data, fan.width, fan.height, FS, FS);
  const ox = (S - FS) / 2;
  const oy = (S - FS) / 2 + 1;
  for (let y = 0; y < FS; y++) {
    for (let x = 0; x < FS; x++) {
      const si = (y * FS + x) * 4;
      const da = fanR[si + 3] / 255;
      if (da <= 0) continue;
      const di = ((y + oy) * S + (x + ox)) * 4;
      const ba = base[di + 3] / 255;
      const outA = da + ba * (1 - da);
      for (let c = 0; c < 3; c++) base[di + c] = Math.round((fanR[si + c] * da + base[di + c] * ba * (1 - da)) / outA);
      base[di + 3] = Math.round(outA * 255);
    }
  }
  return base;
}

/* ---------------------------------------------------------------- ICO */

function toDib(rgba, w, h) {
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(w, 4);
  header.writeInt32LE(h * 2, 8);
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  header.writeUInt32LE(0, 16);
  const maskStride = Math.ceil(w / 32) * 4;
  const pixels = Buffer.alloc(w * h * 4);
  const mask = Buffer.alloc(maskStride * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const si = ((h - 1 - y) * w + x) * 4;
      const di = (y * w + x) * 4;
      pixels[di] = rgba[si + 2];
      pixels[di + 1] = rgba[si + 1];
      pixels[di + 2] = rgba[si];
      pixels[di + 3] = rgba[si + 3];
      if (rgba[si + 3] < 128) mask[y * maskStride + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  return Buffer.concat([header, pixels, mask]);
}

function buildIco(base128) {
  const sizes = [16, 24, 32, 48, 64, 128];
  const entries = [];
  for (const s of sizes) {
    const rgba = s === 128 ? base128 : resize(base128, 128, 128, s, s);
    entries.push({ size: s, data: toDib(rgba, s, s) });
  }
  const big = resize(base128, 128, 128, 256, 256);
  const bigRgba = new Uint8Array(big.length);
  for (let i = 0; i < big.length; i++) bigRgba[i] = Math.max(0, Math.min(255, Math.round(big[i])));
  entries.push({ size: 256, data: encodePng(256, 256, bigRgba) });

  const dir = Buffer.alloc(6);
  dir.writeUInt16LE(0, 0);
  dir.writeUInt16LE(1, 2);
  dir.writeUInt16LE(entries.length, 4);
  const table = Buffer.alloc(16 * entries.length);
  let offset = 6 + table.length;
  entries.forEach((e, i) => {
    const o = i * 16;
    table[o] = e.size >= 256 ? 0 : e.size;
    table[o + 1] = e.size >= 256 ? 0 : e.size;
    table[o + 2] = 0;
    table[o + 3] = 0;
    table.writeUInt16LE(1, o + 4);
    table.writeUInt16LE(32, o + 6);
    table.writeUInt32LE(e.data.length, o + 8);
    table.writeUInt32LE(offset, o + 12);
    offset += e.data.length;
  });
  return Buffer.concat([dir, table, ...entries.map(e => e.data)]);
}

function build() {
  if (!fs.existsSync(SRC_PNG)) throw new Error('Нет исходной иконки: ' + SRC_PNG);
  const fan = decodePng(fs.readFileSync(SRC_PNG));
  const base = makeBase(fan);
  const ico = buildIco(base);
  fs.writeFileSync(OUT_ICO, ico);
  fs.writeFileSync(PREVIEW_PNG, encodePng(128, 128, base));
  console.log(`icon.ico: ${ico.length} байт, размеры 16/24/32/48/64/128 (DIB) + 256 (PNG)`);
  console.log('preview:', PREVIEW_PNG);
  return OUT_ICO;
}

module.exports = { build };

if (require.main === module) {
  try {
    build();
  } catch (err) {
    console.error('Ошибка сборки иконки:', err.message);
    process.exit(1);
  }
}
