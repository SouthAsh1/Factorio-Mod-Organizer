'use strict';
// Reads Factorio save files (.zip) and extracts the game version + mod list from the map header.
//
// Header layout (little endian), as written by Factorio 0.17 - 2.x:
//   u16 major, u16 minor, u16 patch, u16 build
//   ... campaign / level / base-mod strings, flags, "loaded from" version, a few
//       version-dependent bytes ...
//   space-optimized u32 mod count
//   per mod: string name, space-optimized u16 major/minor/patch, u32 CRC
// The bytes between the version and the mod list change between game versions, so instead of
// hard-coding them we locate the mod list by finding the "base" entry (always the first mod) and
// validating the whole list from there.

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { readZipEntries } = require('./zip');
const { readTree, settingsMap } = require('./propertytree');

const HEADER_BYTES = 512 * 1024;
const NAME_RE = /^[A-Za-z0-9_\-. +]+$/;

class Reader {
  constructor(buf, pos = 0) { this.buf = buf; this.pos = pos; }
  ensure(n) { if (this.pos + n > this.buf.length) throw new RangeError('eof'); }
  u8() { this.ensure(1); return this.buf[this.pos++]; }
  u16() { this.ensure(2); const v = this.buf.readUInt16LE(this.pos); this.pos += 2; return v; }
  u32() { this.ensure(4); const v = this.buf.readUInt32LE(this.pos); this.pos += 4; return v; }
  optU16() { const b = this.u8(); return b === 0xff ? this.u16() : b; }
  optU32() { const b = this.u8(); return b === 0xff ? this.u32() : b; }
  str() {
    const len = this.optU32();
    if (len > 4096) throw new RangeError('string too long');
    this.ensure(len);
    const s = this.buf.toString('utf8', this.pos, this.pos + len);
    this.pos += len;
    return s;
  }
}

function tryParseMods(buf, start, count, withCrc, baseMajorMinor) {
  if (count < 1 || count > 10000) return null;
  const r = new Reader(buf, start);
  const mods = [];
  let hasBase = false;
  try {
    for (let i = 0; i < count; i++) {
      const name = r.str();
      if (!name || !NAME_RE.test(name)) return null;
      const version = `${r.optU16()}.${r.optU16()}.${r.optU16()}`;
      const crc = withCrc ? r.u32() : null;
      if (name === 'base') {
        // The base mod's version must match the map version.
        if (version.split('.').slice(0, 2).join('.') !== baseMajorMinor) return null;
        hasBase = true;
      }
      mods.push({ name, version, crc });
    }
  } catch {
    return null;
  }
  if (!hasBase) return null;
  return { mods, end: r.pos };
}

/** Parse the decompressed start of level-init.dat / level.dat. */
function parseHeader(buf) {
  if (buf.length < 16) throw new Error('Save header too short');
  const version = [buf.readUInt16LE(0), buf.readUInt16LE(2), buf.readUInt16LE(4), buf.readUInt16LE(6)];
  const gameVersion = `${version[0]}.${version[1]}.${version[2]}`;

  // Best-effort level name: after the version (and one extra byte in newer versions) come the
  // campaign, level and base-mod strings.
  let levelName = '';
  for (const off of [9, 8]) {
    try {
      const r = new Reader(buf, off);
      const campaign = r.str();
      const level = r.str();
      const baseMod = r.str();
      if (baseMod === 'base' || baseMod === '') { levelName = level || campaign; break; }
    } catch { /* try next */ }
  }

  // Try every offset near the start of the header as the mod count; the first offset that yields a
  // fully valid mod list containing "base" (at the map's version) wins.
  const baseMM = `${version[0]}.${version[1]}`;
  const limit = Math.min(buf.length - 6, 16384);
  for (const withCrc of [true, false]) {
    for (let p = 8; p < limit; p++) {
      const b = buf[p];
      let count; let start;
      if (b === 0xff) { count = buf.readUInt32LE(p + 1); start = p + 5; } else { count = b; start = p + 1; }
      if (!count || buf[start] === 0 || buf[start] > 200) continue; // first name length must be sane
      const parsed = tryParseMods(buf, start, count, withCrc, baseMM);
      if (parsed) return { gameVersion, build: version[3], levelName, mods: parsed.mods, settings: findStartupSettings(buf, parsed.end) };
    }
  }
  throw new Error(`Could not find the mod list in this save (game version ${gameVersion})`);
}

/**
 * The startup mod settings the map uses come right after the mod list (0.17+): a few bytes, then a
 * property-tree dictionary of { setting-name: { value } }. Returns { name: valueNode } or null.
 */
function findStartupSettings(buf, from) {
  for (let p = from; p < Math.min(from + 16, buf.length - 6); p++) {
    if (buf[p] !== 5 || buf[p + 1] > 1) continue;
    try {
      const { node } = readTree(buf, p);
      if (!node.v.every(([k, e]) => k && e.t === 5 && e.v.some(([vk]) => vk === 'value'))) continue;
      return settingsMap(node);
    } catch { /* not here */ }
  }
  return null;
}

function maybeInflate(buf) {
  // zlib stream header: 0x78 followed by 0x01 / 0x5e / 0x9c / 0xda
  if (buf.length > 2 && buf[0] === 0x78 && [0x01, 0x5e, 0x9c, 0xda].includes(buf[1])) {
    return zlib.inflateSync(buf, { finishFlush: zlib.constants.Z_SYNC_FLUSH });
  }
  return buf;
}

async function readSave(file) {
  // level.dat0 (split saves, 0.17+) / level.dat (older saves) hold the map as it was last saved:
  // the mods and versions it was actually played with. level-init.dat is a snapshot of the map
  // when it was *created* (its mod list and versions are from day one), so it is only a fallback.
  const pickOrder = ['level.dat0', 'level.dat', 'level-init.dat'];
  const { found } = await readZipEntries(file, (name) => {
    const parts = name.split('/');
    const base = parts[parts.length - 1];
    if (parts.length === 2 && pickOrder.includes(base)) return base;
    if (parts.length === 2 && (base === 'preview.png' || base === 'preview.jpg')) return 'preview';
    return false;
  }, {
    limits: { 'level-init.dat': HEADER_BYTES, 'level.dat0': HEADER_BYTES, 'level.dat': HEADER_BYTES, preview: 4 * 1024 * 1024 },
    stopWhen: (f) => (f['level.dat0'] || f['level.dat']) && f.preview,
  });

  let lastErr = null;
  for (const key of pickOrder) {
    if (!found[key]) continue;
    try {
      const header = parseHeader(maybeInflate(found[key]));
      return { ...header, preview: found.preview || null };
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('No level data found in save file');
}

class SaveStore {
  constructor(cacheDir) {
    this.previewDir = path.join(cacheDir, 'save-previews');
    fs.mkdirSync(this.previewDir, { recursive: true });
    this.cache = new Map();
  }

  list(savesDir) {
    let files = [];
    try { files = fs.readdirSync(savesDir).filter((f) => f.toLowerCase().endsWith('.zip')); } catch { return []; }
    return files.map((f) => {
      const full = path.join(savesDir, f);
      const st = fs.statSync(full);
      return { file: full, name: f.replace(/\.zip$/i, ''), size: st.size, mtime: st.mtimeMs, autosave: f.startsWith('_autosave') };
    }).sort((a, b) => b.mtime - a.mtime);
  }

  async parse(file) {
    const st = fs.statSync(file);
    const key = `${file}|${st.size}|${st.mtimeMs}`;
    if (this.cache.has(key)) return this.cache.get(key);
    const data = await readSave(file);
    let previewFile = null;
    if (data.preview) {
      const ext = data.preview[0] === 0x89 ? 'png' : 'jpg';
      previewFile = path.join(this.previewDir, `${path.basename(file, '.zip').replace(/[^\w.\-]/g, '_')}_${Math.round(st.mtimeMs)}.${ext}`);
      try { fs.writeFileSync(previewFile, data.preview); } catch { previewFile = null; }
    }
    const result = { file, gameVersion: data.gameVersion, build: data.build, levelName: data.levelName, mods: data.mods, settings: data.settings || null, previewFile };
    this.cache.set(key, result);
    return result;
  }
}

module.exports = { SaveStore, readSave, parseHeader };
