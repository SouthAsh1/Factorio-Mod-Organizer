'use strict';
// Scans the Factorio mods folder and reads / writes mod-list.json.

const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { readZipEntries } = require('./zip');
const { compareVersions, parseDependency, satisfies } = require('./util');
const { BUILTIN_MODS } = require('./settings');

const FILE_RE = /^(.+)_(\d+\.\d+\.\d+)(\.zip)?$/;

class ModStore {
  constructor(cacheDir) {
    this.cacheDir = cacheDir;
    this.thumbDir = path.join(cacheDir, 'thumbs');
    this.cacheFile = path.join(cacheDir, 'modinfo-cache.json');
    this.backupDir = path.join(cacheDir, 'mod-list-backups');
    fs.mkdirSync(this.thumbDir, { recursive: true });
    fs.mkdirSync(this.backupDir, { recursive: true });
    try { this.cache = JSON.parse(fs.readFileSync(this.cacheFile, 'utf8')); } catch { this.cache = {}; }
  }

  _saveCache() {
    try { fs.writeFileSync(this.cacheFile, JSON.stringify(this.cache)); } catch { /* ignore */ }
  }

  /** Read info.json (+ thumbnail) from one zip or folder; cached by path+size+mtime. */
  async _readModFile(full, stat) {
    const key = `${full}|${stat.size}|${stat.mtimeMs}`;
    if (this.cache[key]) return this.cache[key];
    let info = null;
    let thumb = null;
    if (stat.isDirectory()) {
      try { info = JSON.parse(fs.readFileSync(path.join(full, 'info.json'), 'utf8').replace(/^﻿/, '')); } catch { /* not a mod */ }
      const t = path.join(full, 'thumbnail.png');
      if (fs.existsSync(t)) thumb = t;
    } else {
      const { found } = await readZipEntries(full, (n) => {
        const parts = n.split('/');
        if (parts.length !== 2) return false;
        if (parts[1] === 'info.json') return 'info';
        if (parts[1] === 'thumbnail.png') return 'thumb';
        return false;
      }, { limits: { thumb: 2 * 1024 * 1024 }, stopWhen: (f) => f.info && f.thumb });
      if (found.info) {
        try { info = JSON.parse(found.info.toString('utf8').replace(/^﻿/, '')); } catch { /* bad json */ }
      }
      if (found.thumb && info) {
        thumb = path.join(this.thumbDir, `${info.name}_${info.version}.png`.replace(/[^\w.\-]/g, '_'));
        try { fs.writeFileSync(thumb, found.thumb); } catch { thumb = null; }
      }
    }
    const result = info ? {
      name: info.name,
      version: info.version,
      title: info.title || info.name,
      author: info.author || '',
      description: info.description || '',
      factorio_version: info.factorio_version || '0.12',
      dependencies: Array.isArray(info.dependencies) ? info.dependencies : (info.dependencies ? [info.dependencies] : []),
      homepage: info.homepage || '',
      thumb,
    } : null;
    this.cache[key] = result;
    return result;
  }

  /** Scan modsDir. Returns array of mods grouped by name, with mod-list.json state merged in. */
  async scan(modsDir) {
    let entries = [];
    try { entries = fs.readdirSync(modsDir, { withFileTypes: true }); } catch { return { mods: [], errors: [`Mods folder not found: ${modsDir}`] }; }
    const errors = [];
    const byName = new Map();
    const liveKeys = new Set();

    const jobs = entries.filter((e) => (e.isFile() && e.name.toLowerCase().endsWith('.zip')) || e.isDirectory());
    // Read in parallel with a modest limit.
    const results = [];
    let i = 0;
    await Promise.all(Array.from({ length: 8 }, async () => {
      while (i < jobs.length) {
        const e = jobs[i++];
        const full = path.join(modsDir, e.name);
        try {
          const stat = fs.statSync(full);
          liveKeys.add(`${full}|${stat.size}|${stat.mtimeMs}`);
          const info = await this._readModFile(full, stat);
          if (info) results.push({ info, full, stat, type: stat.isDirectory() ? 'folder' : 'zip', fileName: e.name });
          else if (e.isFile() || FILE_RE.test(e.name)) errors.push(`No info.json in ${e.name}`);
        } catch (err) {
          errors.push(`${e.name}: ${err.message}`);
        }
      }
    }));

    // Drop stale cache entries so the cache doesn't grow forever.
    for (const k of Object.keys(this.cache)) if (k.startsWith(modsDir) && !liveKeys.has(k)) delete this.cache[k];
    this._saveCache();

    for (const r of results) {
      const { info } = r;
      let mod = byName.get(info.name);
      if (!mod) {
        mod = { name: info.name, versions: [] };
        byName.set(info.name, mod);
      }
      mod.versions.push({
        version: info.version,
        file: r.full,
        fileName: r.fileName,
        type: r.type,
        size: r.stat.isDirectory() ? 0 : r.stat.size,
        mtime: r.stat.mtimeMs,
        info,
      });
    }

    const modList = this.readModList(modsDir);
    const listMap = new Map(modList.mods.map((m) => [m.name, m]));
    const mods = [];
    for (const mod of byName.values()) {
      mod.versions.sort((a, b) => compareVersions(b.version, a.version));
      const entry = listMap.get(mod.name);
      mod.enabled = entry ? entry.enabled !== false : false;
      mod.pinnedVersion = entry && entry.version ? entry.version : null;
      const active = (mod.pinnedVersion && mod.versions.find((v) => v.version === mod.pinnedVersion)) || mod.versions[0];
      mod.activeVersion = active.version;
      const ai = active.info;
      Object.assign(mod, {
        title: ai.title, author: ai.author, description: ai.description,
        factorio_version: ai.factorio_version, dependencies: ai.dependencies, homepage: ai.homepage,
        thumb: ai.thumb ? pathToFileURL(ai.thumb).href : null,
        builtin: false,
      });
      mods.push(mod);
    }
    // Built-in / DLC mods appear in mod-list.json but not the mods folder.
    for (const name of BUILTIN_MODS) {
      if (name === 'core') continue;
      const entry = listMap.get(name);
      if (!entry && name !== 'base') continue;
      mods.push({
        name, title: builtinTitle(name), author: 'Wube Software', description: '', versions: [],
        enabled: entry ? entry.enabled !== false : true, pinnedVersion: null, activeVersion: '',
        factorio_version: '', dependencies: [], builtin: true, thumb: null,
      });
    }
    computeProblems(mods);
    mods.sort((a, b) => (b.builtin - a.builtin) || a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }));
    return { mods, errors, modListPath: path.join(modsDir, 'mod-list.json') };
  }

  /** Text of changelog.txt inside an installed mod (zip or folder), or null if it has none. */
  async readChangelog(versionEntry) {
    if (versionEntry.type === 'folder') {
      try { return fs.readFileSync(path.join(versionEntry.file, 'changelog.txt'), 'utf8').replace(/^﻿/, ''); } catch { return null; }
    }
    const { found } = await readZipEntries(versionEntry.file, (n) => {
      const parts = n.split('/');
      return parts.length === 2 && parts[1].toLowerCase() === 'changelog.txt' ? 'changelog' : false;
    }, { limits: { changelog: 2 * 1024 * 1024 }, stopWhen: (f) => f.changelog });
    return found.changelog ? found.changelog.toString('utf8').replace(/^﻿/, '') : null;
  }

  readModList(modsDir) {
    const file = path.join(modsDir, 'mod-list.json');
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
      if (data && Array.isArray(data.mods)) return data;
    } catch { /* missing or invalid */ }
    return { mods: [{ name: 'base', enabled: true }] };
  }

  /** Write mod-list.json, keeping a timestamped backup of the previous file. */
  writeModList(modsDir, mods) {
    const file = path.join(modsDir, 'mod-list.json');
    const clean = mods.map((m) => {
      const o = { name: m.name, enabled: Boolean(m.enabled) };
      if (m.version) o.version = m.version;
      return o;
    });
    // base first, the rest in a stable order (Factorio doesn't care, but it's nicer to read).
    clean.sort((a, b) => (a.name === 'base' ? -1 : b.name === 'base' ? 1 : 0));
    const text = JSON.stringify({ mods: clean }, null, 2) + '\n';

    let current = null;
    try { current = fs.readFileSync(file, 'utf8'); } catch { /* no file yet */ }
    if (current === text) return clean; // nothing changed: no write, no backup
    if (current !== null) {
      const latest = this.listBackups()[0];
      let same = false;
      try { same = Boolean(latest) && fs.readFileSync(latest.file, 'utf8') === current; } catch { /* ignore */ }
      if (!same) {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        fs.writeFileSync(path.join(this.backupDir, `mod-list_${stamp}.json`), current);
        this._pruneBackups(50);
      }
    }
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, file);
    this.lastWritten = { file, text }; // lets the folder watcher tell our writes from the game's
    return clean;
  }

  /** Apply enabled/version changes to the existing mod-list.json, keeping unrelated entries. */
  updateModList(modsDir, changes) {
    const list = this.readModList(modsDir);
    const map = new Map(list.mods.map((m) => [m.name, { ...m }]));
    for (const c of changes) {
      const cur = map.get(c.name) || { name: c.name, enabled: false };
      if ('enabled' in c) cur.enabled = c.enabled;
      if ('version' in c) { if (c.version) cur.version = c.version; else delete cur.version; }
      map.set(c.name, cur);
    }
    return this.writeModList(modsDir, [...map.values()]);
  }

  listBackups() {
    try {
      return fs.readdirSync(this.backupDir).filter((f) => f.endsWith('.json')).sort().reverse()
        .map((f) => ({ file: path.join(this.backupDir, f), name: f, mtime: fs.statSync(path.join(this.backupDir, f)).mtimeMs }));
    } catch { return []; }
  }

  restoreBackup(modsDir, backupFile) {
    const data = JSON.parse(fs.readFileSync(backupFile, 'utf8'));
    if (!data || !Array.isArray(data.mods)) throw new Error('Not a valid mod-list.json backup');
    return this.writeModList(modsDir, data.mods);
  }

  _pruneBackups(keep) {
    const all = this.listBackups();
    for (const b of all.slice(keep)) { try { fs.unlinkSync(b.file); } catch { /* ignore */ } }
  }
}

function builtinTitle(name) {
  return { base: 'Base Mod', 'space-age': 'Space Age', quality: 'Quality', 'elevated-rails': 'Elevated Rails', recycler: 'Recycler', core: 'Core' }[name]
    || name.replace(/(^|-)(\w)/g, (_, s, c) => (s ? ' ' : '') + c.toUpperCase());
}

/** Flag missing / incompatible dependencies for enabled mods. */
function computeProblems(mods) {
  const byName = new Map(mods.map((m) => [m.name, m]));
  for (const mod of mods) {
    mod.problems = [];
    if (!mod.enabled || mod.builtin) continue;
    for (const raw of mod.dependencies || []) {
      const dep = parseDependency(raw);
      if (!dep || dep.name === 'core') continue;
      const target = byName.get(dep.name);
      const targetVersion = target && (target.builtin ? null : target.activeVersion);
      if (dep.kind === 'required' || dep.kind === 'required-unordered') {
        if (!target) mod.problems.push({ type: 'missing', dep: dep.name, text: `Requires ${raw.replace(/^~\s*/, '')} (not installed)` });
        else if (!target.enabled) mod.problems.push({ type: 'disabled', dep: dep.name, text: `Requires ${dep.name} (disabled)` });
        else if (targetVersion && !satisfies(targetVersion, dep.op, dep.version)) mod.problems.push({ type: 'version', dep: dep.name, text: `Requires ${raw.replace(/^~\s*/, '')} (have ${targetVersion})` });
      } else if (dep.kind === 'incompatible' && target && target.enabled) {
        mod.problems.push({ type: 'conflict', dep: dep.name, text: `Incompatible with ${dep.name}` });
      }
    }
  }
}

module.exports = { ModStore, computeProblems };
