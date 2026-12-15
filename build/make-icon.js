'use strict';
// Generates the app icon (blue rounded square with a white gear) as PNGs, with no dependencies.
// Usage: node build/make-icon.js   ->  build/icon.png (512px, used for the installer/exe)
//                                      src/assets/icon.png (256px, used for the window/taskbar)

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const BG_TOP = [52, 128, 240];    // gradient top
const BG_BOTTOM = [27, 85, 184];  // gradient bottom
const GEAR = [255, 255, 255];
const SS = 4;                     // supersampling per axis (anti-aliasing)

function coverage(x, y, size) {
  // Returns { bg: 0..1, gear: 0..1 } for one sub-sample at (x, y) in pixel space.
  const u = x / size; const v = y / size;
  // Rounded square, radius 22% of size, 3% margin.
  const m = 0.03; const r = 0.22;
  const cx = Math.min(Math.max(u, m + r), 1 - m - r);
  const cy = Math.min(Math.max(v, m + r), 1 - m - r);
  const inSquare = u >= m && u <= 1 - m && v >= m && v <= 1 - m && Math.hypot(u - cx, v - cy) <= r;
  if (!inSquare) return { bg: 0, gear: 0 };

  // Gear centred in the square: 8 teeth.
  const dx = u - 0.5; const dy = v - 0.5;
  const rr = Math.hypot(dx, dy);
  const teeth = 8;
  const a = Math.atan2(dy, dx) + Math.PI / teeth / 2;
  const seg = (2 * Math.PI) / teeth;
  const t = ((a % seg) + seg) % seg / seg; // 0..1 across one tooth period
  const body = 0.27; const outer = 0.36; const hole = 0.11;
  // Tooth occupies the middle ~56% of each period, slightly tapered toward the tip.
  const taper = (rr - body) / (outer - body);
  const half = 0.28 - 0.07 * Math.max(0, Math.min(1, taper));
  const inTooth = Math.abs(t - 0.5) < half;
  const inGear = rr >= hole && (rr <= body || (rr <= outer && inTooth));
  return { bg: 1, gear: inGear ? 1 : 0 };
}

function render(size) {
  const px = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let bg = 0; let gear = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const c = coverage(x + (sx + 0.5) / SS, y + (sy + 0.5) / SS, size);
          bg += c.bg; gear += c.gear;
        }
      }
      bg /= SS * SS; gear /= SS * SS;
      const f = y / size;
      const base = BG_TOP.map((c, i) => c + (BG_BOTTOM[i] - c) * f);
      const g = bg ? gear / bg : 0; // gear share within the covered area
      const rgb = base.map((c, i) => Math.round(c * (1 - g) + GEAR[i] * g));
      const o = (y * size + x) * 4;
      px[o] = rgb[0]; px[o + 1] = rgb[1]; px[o + 2] = rgb[2]; px[o + 3] = Math.round(bg * 255);
    }
  }
  return encodePng(px, size, size);
}

function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td) >>> 0);
  return Buffer.concat([len, td, crc]);
}

function encodePng(rgba, w, h) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0; // 8-bit RGBA
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0; // filter: none
    rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const root = path.join(__dirname, '..');
fs.mkdirSync(path.join(root, 'src', 'assets'), { recursive: true });
fs.writeFileSync(path.join(root, 'build', 'icon.png'), render(512));
fs.writeFileSync(path.join(root, 'src', 'assets', 'icon.png'), render(256));
console.log('Wrote build/icon.png (512) and src/assets/icon.png (256)');
