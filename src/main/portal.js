'use strict';
// Factorio mod portal API client (https://mods.factorio.com/api) with on-disk caching.

const fs = require('fs');
const path = require('path');
const { compareVersions, isCompatible, majorMinor, mapLimit } = require('./util');

const API = 'https://mods.factorio.com/api/mods';
const ASSETS = 'https://assets-mod.factorio.com';
const UA = 'FactorioModOrganizer/1.0 (+desktop app)';
const LIST_TTL = 3 * 60 * 60 * 1000;
const DETAIL_TTL = 15 * 60 * 1000;

async function fetchJson(url, { retries = 2 } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
      if (res.status === 404) { const e = new Error('Not found on the mod portal'); e.status = 404; throw e; }
      if (!res.ok) throw new Error(`Mod portal returned HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      lastErr = e;
      if (e.status === 404) throw e;
      await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
    }
  }
  throw lastErr;
}

class Portal {
  constructor(cacheDir) {
    this.cacheDir = path.join(cacheDir, 'portal');
    fs.mkdirSync(this.cacheDir, { recursive: true });
    this.details = new Map(); // name -> { at, data }
    this.short = new Map();
    this.listPromise = null;
  }

  /** All mods for a game version (one ~6 MB request, cached for a few hours). */
  async getModList(gameVersion, force = false) {
    const mm = majorMinor(gameVersion);
    const file = path.join(this.cacheDir, `modlist-${mm}.json`);
    if (!force) {
      try {
        const st = fs.statSync(file);
        if (Date.now() - st.mtimeMs < LIST_TTL) return { fetchedAt: st.mtimeMs, mods: JSON.parse(fs.readFileSync(file, 'utf8')) };
      } catch { /* no cache */ }
    }
    if (!this.listPromise) {
      this.listPromise = (async () => {
        try {
          const data = await fetchJson(`${API}?page_size=max&version=${encodeURIComponent(mm)}&hide_deprecated=true`);
          const mods = (data.results || []).map((m) => ({
            name: m.name,
            title: m.title || m.name,
            owner: m.owner,
            summary: m.summary || '',
            downloads: m.downloads_count || 0,
            category: m.category || 'no-category',
            score: m.score || 0,
            latest: m.latest_release ? {
              version: m.latest_release.version,
              released_at: m.latest_release.released_at,
              factorio_version: m.latest_release.info_json && m.latest_release.info_json.factorio_version,
            } : null,
          }));
          fs.writeFileSync(file, JSON.stringify(mods));
          return { fetchedAt: Date.now(), mods };
        } catch (e) {
          // Fall back to a stale cache if offline.
          try { return { fetchedAt: fs.statSync(file).mtimeMs, mods: JSON.parse(fs.readFileSync(file, 'utf8')), stale: true }; } catch { throw e; }
        } finally {
          this.listPromise = null;
        }
      })();
    }
    return this.listPromise;
  }

  /** Full details: description, changelog, images, releases with dependencies. */
  async getFull(name, force = false) {
    const c = this.details.get(name);
    if (!force && c && Date.now() - c.at < DETAIL_TTL) return c.data;
    const data = await fetchJson(`${API}/${encodeURIComponent(name)}/full`);
    if (data.thumbnail) data.thumbnail_url = assetUrl(data.thumbnail);
    for (const img of data.images || []) {
      img.thumb_url = img.thumbnail ? assetUrl(img.thumbnail) : null;
      img.url = img.url || img.thumb_url;
    }
    this.details.set(name, { at: Date.now(), data });
    return data;
  }

  /** Thumbnail URLs for a page of mods (short endpoint, cached for the session). */
  async getThumbnails(names) {
    const out = {};
    await mapLimit(names, 6, async (name) => {
      if (this.short.has(name)) { out[name] = this.short.get(name); return; }
      try {
        const d = await fetchJson(`${API}/${encodeURIComponent(name)}`, { retries: 0 });
        const url = assetUrl(d.thumbnail);
        this.short.set(name, url);
        out[name] = url;
      } catch { out[name] = null; }
    });
    return out;
  }

  /** Releases for many mods at once via the namelist query. Returns Map name -> {title, releases}. */
  async getReleasesBatch(names, onProgress) {
    const result = new Map();
    const chunks = [];
    for (let i = 0; i < names.length; i += 40) chunks.push(names.slice(i, i + 40));
    let done = 0;
    await mapLimit(chunks, 3, async (chunk) => {
      const qs = chunk.map((n) => encodeURIComponent(n)).join(',');
      const data = await fetchJson(`${API}?page_size=max&namelist=${qs}`);
      for (const m of data.results || []) result.set(m.name, { title: m.title, owner: m.owner, releases: m.releases || [] });
      done += chunk.length;
      if (onProgress) onProgress(done, names.length);
    });
    return result;
  }
}

function assetUrl(p) {
  if (!p) return null;
  if (/^https?:/.test(p)) return p;
  if (p.includes('/assets/.thumb.png')) return null; // portal's "no thumbnail" placeholder
  return ASSETS + p;
}

/** Newest release compatible with the game version (or a specific version if requested). */
function pickRelease(releases, gameVersion, wantVersion = null) {
  if (!releases || !releases.length) return null;
  if (wantVersion) return releases.find((r) => r.version === wantVersion) || null;
  const compatible = releases.filter((r) => isCompatible(r.info_json && r.info_json.factorio_version, gameVersion));
  if (!compatible.length) return null;
  return compatible.reduce((best, r) => (compareVersions(r.version, best.version) > 0 ? r : best));
}

module.exports = { Portal, pickRelease, assetUrl, fetchJson, UA };
