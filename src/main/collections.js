'use strict';
// Stores mod collections (profiles) as JSON in the app data folder.
// A collection: { id, name, description, source, sourceFile, gameVersion, created, updated,
//                 mods: [{ name, version|null, pinned }],
//                 settings: { setting-name: propertyTreeNode } | null }  (startup mod settings, from a save)

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

class CollectionStore {
  constructor(dataDir) {
    this.file = path.join(dataDir, 'collections.json');
    this.items = this._load();
  }

  _load() {
    try {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return Array.isArray(data) ? data : [];
    } catch { return []; }
  }

  _save() {
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.items, null, 2));
    fs.renameSync(tmp, this.file);
  }

  list() { return this.items; }

  get(id) {
    const c = this.items.find((x) => x.id === id);
    if (!c) throw new Error('Collection not found');
    return c;
  }

  create({ name, description = '', mods = [], source = 'manual', sourceFile = null, gameVersion = null, settings = null }) {
    const now = Date.now();
    const c = {
      id: crypto.randomUUID(),
      name: uniqueName(name || 'New collection', this.items),
      description, source, sourceFile, gameVersion,
      created: now, updated: now,
      mods: normalizeMods(mods),
      settings: normalizeSettings(settings),
    };
    this.items.push(c);
    this._save();
    return c;
  }

  update(id, patch) {
    const c = this.get(id);
    if (patch.name !== undefined) c.name = String(patch.name).trim() || c.name;
    if (patch.description !== undefined) c.description = String(patch.description);
    if (patch.mods !== undefined) c.mods = normalizeMods(patch.mods);
    if (patch.gameVersion !== undefined) c.gameVersion = patch.gameVersion;
    if (patch.settings !== undefined) c.settings = normalizeSettings(patch.settings);
    c.updated = Date.now();
    this._save();
    return c;
  }

  remove(id) {
    this.items = this.items.filter((x) => x.id !== id);
    this._save();
  }

  duplicate(id) {
    const c = this.get(id);
    return this.create({ ...c, name: `${c.name} (copy)`, mods: c.mods.map((m) => ({ ...m })) });
  }
}

function normalizeMods(mods) {
  const seen = new Map();
  for (const m of mods || []) {
    if (!m || !m.name) continue;
    seen.set(m.name, { name: String(m.name), version: m.version || null, pinned: Boolean(m.pinned && m.version) });
  }
  return [...seen.values()].sort((a, b) => (a.name === 'base' ? -1 : b.name === 'base' ? 1 : a.name.localeCompare(b.name)));
}

function normalizeSettings(settings) {
  if (!settings || typeof settings !== 'object') return null;
  const out = {};
  for (const [k, v] of Object.entries(settings)) if (k && v && typeof v === 'object' && Number.isInteger(v.t)) out[k] = v;
  return Object.keys(out).length ? out : null;
}

function uniqueName(name, items) {
  let n = name;
  let i = 2;
  while (items.some((x) => x.name === n)) n = `${name} (${i++})`;
  return n;
}

/** Turn an imported JSON document into collection fields. Accepts our export format and mod-list.json. */
function parseImport(json, fileName) {
  if (json && json.format === 'factorio-mod-organizer-collection') {
    return { name: json.name, description: json.description || '', gameVersion: json.gameVersion || null, mods: json.mods || [], settings: json.settings || null, source: 'import' };
  }
  if (json && Array.isArray(json.mods)) {
    return {
      name: path.basename(fileName, path.extname(fileName)),
      description: `Imported from ${path.basename(fileName)}`,
      mods: json.mods.filter((m) => m.enabled !== false).map((m) => ({ name: m.name, version: m.version || null, pinned: Boolean(m.version) })),
      source: 'import',
    };
  }
  throw new Error('Unrecognised file: expected an exported collection or a mod-list.json');
}

function exportDoc(c) {
  return {
    format: 'factorio-mod-organizer-collection',
    formatVersion: 1,
    name: c.name,
    description: c.description,
    gameVersion: c.gameVersion,
    mods: c.mods,
    ...(c.settings ? { settings: c.settings } : {}),
  };
}

module.exports = { CollectionStore, parseImport, exportDoc };
