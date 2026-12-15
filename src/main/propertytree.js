'use strict';
// Factorio "property tree" (de)serialization: the format of mod-settings.dat and of the startup
// mod settings stored in a save's map header. https://wiki.factorio.com/Property_tree
//
// Every node: u8 type, u8 "any type" flag, then the value:
//   0 none · 1 bool (u8) · 2 double (f64) · 3 string · 4 list · 5 dictionary
//   6 signed 64-bit integer · 7 unsigned 64-bit integer (Factorio 2.0+)
// Strings: u8 "empty" flag, then (when not empty) space-optimized u32 length + UTF-8 bytes.
// Lists and dictionaries: u32 count, then per item a string key and a node.
//
// Nodes are kept in a JSON-friendly form so they can be stored in collections.json unchanged:
//   { t: type, v: value, a?: 1 }   dictionaries/lists: v = [[key, node], ...] (order preserved)
//   64-bit integers are decimal strings; non-finite doubles are the strings "NaN"/"Infinity".

const MAX_ITEMS = 1e6;

class TreeReader {
  constructor(buf, pos = 0) { this.buf = buf; this.pos = pos; }
  need(n) { if (this.pos + n > this.buf.length) throw new RangeError('Unexpected end of property tree'); }
  u8() { this.need(1); return this.buf[this.pos++]; }
  u32() { this.need(4); const v = this.buf.readUInt32LE(this.pos); this.pos += 4; return v; }
  optU32() { const b = this.u8(); return b === 0xff ? this.u32() : b; }
  str() {
    if (this.u8()) return '';
    const len = this.optU32();
    this.need(len);
    const s = this.buf.toString('utf8', this.pos, this.pos + len);
    this.pos += len;
    return s;
  }
  node(depth = 0) {
    if (depth > 64) throw new RangeError('Property tree too deep');
    const t = this.u8();
    const any = this.u8();
    if (any > 1) throw new RangeError('Bad property tree flag');
    const n = { t };
    if (any) n.a = 1;
    switch (t) {
      case 0: n.v = null; break;
      case 1: { const b = this.u8(); if (b > 1) throw new RangeError('Bad bool'); n.v = b === 1; break; }
      case 2: {
        this.need(8); const d = this.buf.readDoubleLE(this.pos); this.pos += 8;
        n.v = Number.isFinite(d) ? d : String(d);
        break;
      }
      case 3: n.v = this.str(); break;
      case 4: case 5: {
        const count = this.u32();
        if (count > MAX_ITEMS) throw new RangeError('Property tree too large');
        n.v = [];
        for (let i = 0; i < count; i++) n.v.push([this.str(), this.node(depth + 1)]);
        break;
      }
      case 6: this.need(8); n.v = this.buf.readBigInt64LE(this.pos).toString(); this.pos += 8; break;
      case 7: this.need(8); n.v = this.buf.readBigUInt64LE(this.pos).toString(); this.pos += 8; break;
      default: throw new RangeError(`Unknown property tree type ${t}`);
    }
    return n;
  }
}

function readTree(buf, pos = 0) {
  const r = new TreeReader(buf, pos);
  const node = r.node();
  return { node, end: r.pos };
}

class TreeWriter {
  constructor() { this.parts = []; }
  u8(v) { this.parts.push(Buffer.from([v])); }
  u32(v) { const b = Buffer.alloc(4); b.writeUInt32LE(v); this.parts.push(b); }
  optU32(v) { if (v < 0xff) this.u8(v); else { this.u8(0xff); this.u32(v); } }
  str(s) {
    s = String(s ?? '');
    if (!s) { this.u8(0); this.u8(0); return; } // Factorio writes "" as a zero length, not with the empty flag
    const b = Buffer.from(s, 'utf8');
    this.u8(0); this.optU32(b.length); this.parts.push(b);
  }
  node(n) {
    this.u8(n.t); this.u8(n.a ? 1 : 0);
    switch (n.t) {
      case 0: break;
      case 1: this.u8(n.v ? 1 : 0); break;
      case 2: { const b = Buffer.alloc(8); b.writeDoubleLE(Number(n.v)); this.parts.push(b); break; }
      case 3: this.str(n.v); break;
      case 4: case 5: this.u32(n.v.length); for (const [k, child] of n.v) { this.str(k); this.node(child); } break;
      case 6: { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(n.v)); this.parts.push(b); break; }
      case 7: { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n.v)); this.parts.push(b); break; }
      default: throw new Error(`Unknown property tree type ${n.t}`);
    }
  }
  buffer() { return Buffer.concat(this.parts); }
}

function writeTree(node) { const w = new TreeWriter(); w.node(node); return w.buffer(); }

// ------------------------------------------------------------------ helpers
const dict = (entries = []) => ({ t: 5, v: entries });
function dictGet(node, key) {
  if (!node || node.t !== 5) return undefined;
  const e = node.v.find(([k]) => k === key);
  return e ? e[1] : undefined;
}
function dictSet(node, key, value) {
  const e = node.v.find(([k]) => k === key);
  if (e) e[1] = value; else node.v.push([key, value]);
}

/** Startup-settings dictionary ({name: {value}}) -> { name: valueNode }. */
function settingsMap(node) {
  const out = {};
  if (!node || node.t !== 5) return out;
  for (const [name, entry] of node.v) {
    const value = dictGet(entry, 'value');
    if (value) out[name] = value;
  }
  return out;
}

/** A value node as something readable: true, 100, "75%", "#ff8800cc", [..]. */
function plainValue(n) {
  if (!n) return null;
  if (n.t === 5) {
    const o = Object.fromEntries(n.v.map(([k, c]) => [k, plainValue(c)]));
    if (['r', 'g', 'b'].every((k) => typeof o[k] === 'number')) return colorHex(o);
    return o;
  }
  if (n.t === 4) return n.v.map(([, c]) => plainValue(c));
  if (n.t === 6 || n.t === 7) return Number(n.v);
  if (n.t === 2 && typeof n.v === 'number') return Math.round(n.v * 1e6) / 1e6;
  return n.v;
}

function colorHex({ r, g, b, a = 1 }) {
  const big = r > 1 || g > 1 || b > 1 || a > 1; // colors may be 0-1 or 0-255
  const c = (x) => Math.round(Math.max(0, Math.min(255, big ? x : x * 255))).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}${(big ? a : a * 255) >= 254.5 ? '' : c(a)}`;
}

const sameNode = (a, b) => JSON.stringify(a) === JSON.stringify(b);

module.exports = { readTree, writeTree, dict, dictGet, dictSet, settingsMap, plainValue, sameNode };
