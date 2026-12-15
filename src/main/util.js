'use strict';
// Version + dependency helpers shared by the main-process modules.

function parseVersion(v) {
  return String(v || '0').split('.').map((n) => parseInt(n, 10) || 0);
}

function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** "2.0.77" -> "2.0" */
function majorMinor(v) {
  const [a, b] = parseVersion(v);
  return `${a}.${b}`;
}

/** Does a release built for `modFactorioVersion` (e.g. "2.0") load in game `gameVersion` (e.g. "2.0.77")? */
function isCompatible(modFactorioVersion, gameVersion) {
  if (!modFactorioVersion) return false;
  const game = majorMinor(gameVersion);
  const mod = majorMinor(modFactorioVersion);
  if (mod === game) return true;
  // Factorio 1.0 accepted 0.18 mods.
  if (game === '1.0' && mod === '0.18') return true;
  return false;
}

/**
 * Parse a Factorio dependency string.
 *   "base >= 2.0"      required
 *   "? foo"            optional
 *   "(?) foo"          hidden optional
 *   "! foo"            incompatible
 *   "~ foo >= 1.2"     required, does not affect load order
 *   "+ foo"            recommended (Factorio 2.1+)
 */
function parseDependency(str) {
  const m = String(str).trim().match(/^(\(\?\)|\?|!|~|\+)?\s*([^<>=!]+?)\s*(?:(<=|>=|<|>|=)\s*([\d.]+))?$/);
  if (!m) return null;
  const prefix = m[1] || '';
  const kind = prefix === '!' ? 'incompatible'
    : prefix === '?' ? 'optional'
    : prefix === '+' ? 'recommended' // Factorio 2.1+
    : prefix === '(?)' ? 'hidden-optional'
    : prefix === '~' ? 'required-unordered'
    : 'required';
  return { name: m[2].trim(), kind, op: m[3] || null, version: m[4] || null, raw: str };
}

function satisfies(version, op, required) {
  if (!op || !required) return true;
  const c = compareVersions(version, required);
  switch (op) {
    case '>=': return c >= 0;
    case '>': return c > 0;
    case '<=': return c <= 0;
    case '<': return c < 0;
    case '=': return c === 0;
    default: return true;
  }
}

/** Run async `fn` over `items` with at most `limit` in flight. */
async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

module.exports = { parseVersion, compareVersions, majorMinor, isCompatible, parseDependency, satisfies, mapLimit };
