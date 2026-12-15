'use strict';
// mod-settings.dat: u16 x4 game version, u8 (always 0), then a property-tree dictionary with the
// sections "startup", "runtime-global" and "runtime-per-user", each { setting-name: { value } }.
// Collections made from a save carry the save's startup settings; activating writes them here,
// like the game's "Sync mods with save". Runtime settings are left alone (the save keeps those).

const fs = require('fs');
const path = require('path');
const { readTree, writeTree, dict, dictGet, dictSet, settingsMap, plainValue, sameNode } = require('./propertytree');

const SECTIONS = ['startup', 'runtime-global', 'runtime-per-user'];

class ModSettingsStore {
  constructor(cacheDir) {
    this.backupDir = path.join(cacheDir, 'mod-settings-backups');
    this.lastWritten = null;
  }

  file(modsDir) { return path.join(modsDir, 'mod-settings.dat'); }

  /** { header: Buffer(9), tree } — an empty settings file when there is none yet. */
  read(modsDir, gameVersion = null) {
    const file = this.file(modsDir);
    let buf = null;
    try { buf = fs.readFileSync(file); } catch { /* none yet */ }
    if (buf && buf.length >= 11) {
      const { node, end } = readTree(buf, 9);
      if (node.t !== 5 || end !== buf.length) throw new Error('mod-settings.dat is not in a format this app understands');
      return { header: buf.subarray(0, 9), tree: node, exists: true };
    }
    const header = Buffer.alloc(9);
    const [a = 0, b = 0, c = 0] = String(gameVersion || '0.0.0').split('.').map(Number);
    header.writeUInt16LE(a, 0); header.writeUInt16LE(b, 2); header.writeUInt16LE(c, 4); header.writeUInt16LE(0, 6);
    return { header, tree: dict(SECTIONS.map((s) => [s, dict()])), exists: false };
  }

  startup(modsDir) {
    try { return settingsMap(dictGet(this.read(modsDir).tree, 'startup')); } catch { return {}; }
  }

  /** What writing `settings` ({ name: valueNode }) as startup settings would change. */
  diff(modsDir, settings) {
    const current = this.startup(modsDir);
    const changes = [];
    for (const [name, value] of Object.entries(settings || {})) {
      if (current[name] && sameNode(current[name], value)) continue;
      changes.push({ name, from: current[name] ? plainValue(current[name]) : null, to: plainValue(value) });
    }
    return changes.sort((x, y) => x.name.localeCompare(y.name));
  }

  /**
   * Set the given startup settings (others are kept, so settings of mods outside the collection
   * survive). Backs up the old file first. Returns the number of settings that changed.
   */
  applyStartup(modsDir, settings, { gameVersion } = {}) {
    const entries = Object.entries(settings || {});
    if (!entries.length) return 0;
    const { header, tree, exists } = this.read(modsDir, gameVersion);
    for (const s of SECTIONS) if (!dictGet(tree, s)) dictSet(tree, s, dict());
    const startup = dictGet(tree, 'startup');
    let changed = 0;
    for (const [name, value] of entries) {
      const entry = dictGet(startup, name);
      const old = entry && dictGet(entry, 'value');
      if (old && sameNode(old, value)) continue;
      if (entry && entry.t === 5) dictSet(entry, 'value', value);
      else dictSet(startup, name, dict([['value', value]]));
      changed++;
    }
    if (!changed) return 0;
    const file = this.file(modsDir);
    const out = Buffer.concat([header, writeTree(tree)]);
    if (exists) this._backup(file);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, out);
    fs.renameSync(tmp, file);
    this.lastWritten = { file, size: out.length };
    return changed;
  }

  _backup(file) {
    try {
      fs.mkdirSync(this.backupDir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      fs.copyFileSync(file, path.join(this.backupDir, `mod-settings_${stamp}.dat`));
      const old = fs.readdirSync(this.backupDir).filter((f) => f.endsWith('.dat')).sort().reverse().slice(30);
      for (const f of old) fs.rmSync(path.join(this.backupDir, f), { force: true });
    } catch { /* a failed backup must not block activation */ }
  }
}

module.exports = { ModSettingsStore };
