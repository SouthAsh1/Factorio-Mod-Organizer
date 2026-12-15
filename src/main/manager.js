'use strict';
// Orchestrates mods, portal, downloads, collections and saves. No Electron imports: the main
// process injects `trash` (move a file to the recycle bin) so this stays testable in plain Node.

const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { Settings, resolveEnvironment, BUILTIN_MODS } = require('./settings');
const { ModStore } = require('./mods');
const { SaveStore } = require('./saves');
const { Portal, pickRelease } = require('./portal');
const { Downloader } = require('./downloader');
const { CollectionStore, parseImport, exportDoc } = require('./collections');
const { compareVersions, parseDependency, satisfies, majorMinor } = require('./util');
const { resolveCollection } = require('./resolve');
const { ModSettingsStore } = require('./modsettings');
const { sameNode, plainValue } = require('./propertytree');

class Manager extends EventEmitter {
  constructor({ dataDir, trash }) {
    super();
    this.dataDir = dataDir;
    this.cacheDir = path.join(dataDir, 'cache');
    this.trash = trash || (async (f) => fs.rmSync(f, { recursive: true, force: true }));
    this.settings = new Settings(dataDir);
    this.mods = new ModStore(this.cacheDir);
    this.saves = new SaveStore(this.cacheDir);
    this.modSettings = new ModSettingsStore(this.cacheDir);
    this.portal = new Portal(this.cacheDir);
    this.collections = new CollectionStore(dataDir);
    this.downloader = new Downloader({ concurrency: 3 });
    this.scanResult = { mods: [], errors: [] };
    this.updates = new Map(); // name -> { current, latest, release, title }
    this.updateCheck = { status: 'idle', checkedAt: null, error: null, done: 0, total: 0 };
    this._scanPromise = null;

    this.downloader.on('changed', (items) => this.emit('downloads', items));
    this._reapplyCollection = null; // collection to re-apply once its missing mods finish downloading
    this.downloader.on('idle', () => { this._onDownloadsIdle().catch(() => {}); });
  }

  // ---------------------------------------------------------------- environment / settings
  env() {
    const { _token, ...env } = resolveEnvironment(this.settings);
    return env;
  }

  credentials() {
    const e = resolveEnvironment(this.settings);
    return { username: e.username, token: e._token };
  }

  getSettings() {
    const { token, githubToken, ...rest } = this.settings.values; // githubToken: left over from 1.8.1
    return { ...rest, hasManualToken: Boolean(token) };
  }

  updateSettings(patch) {
    const allowed = ['factorioDataDir', 'modsDir', 'savesDir', 'factorioExe', 'gameVersion', 'username', 'token',
      'keepOldVersions', 'installDependencies', 'autoCheckUpdates', 'autoCheckAppUpdates', 'activeCollection'];
    const clean = {};
    for (const k of allowed) if (k in patch) clean[k] = patch[k];
    this.settings.update(clean);
    return this.getSettings();
  }

  // ---------------------------------------------------------------- installed mods
  async scanMods() {
    if (!this._scanPromise) {
      this._scanPromise = this.mods.scan(this.env().modsDir).then((r) => {
        this.scanResult = r;
        this._scanPromise = null;
        this.emit('mods-changed');
        return r;
      }, (e) => { this._scanPromise = null; throw e; });
    }
    return this._scanPromise;
  }

  /**
   * Watch the mods folder so changes made outside the app show up right away: Factorio rewrites
   * mod-list.json when you confirm changes in its Mods menu or sync mods with a save, and mods
   * downloaded in-game appear as new zip files. Call again after the mods folder setting changes.
   */
  watchMods() {
    const dir = this.env().modsDir;
    if (this._watcher && this._watchDir === dir) return;
    this.unwatchMods();
    if (!dir || !fs.existsSync(dir)) return;
    try {
      this._watcher = fs.watch(dir, { persistent: false }, (_event, file) => {
        if (file && /\.(tmp|part)$/i.test(file)) return; // our own atomic writes and downloads in progress
        clearTimeout(this._watchTimer);
        this._watchTimer = setTimeout(() => this._onModsFolderChanged().catch(() => {}), 400);
      });
      this._watcher.on('error', () => this.unwatchMods());
      this._watchDir = dir;
    } catch { this._watcher = null; }
  }

  unwatchMods() {
    clearTimeout(this._watchTimer);
    if (this._watcher) { try { this._watcher.close(); } catch { /* already closed */ } }
    this._watcher = null;
    this._watchDir = null;
  }

  async _onModsFolderChanged() {
    const before = new Map(this.scanResult.mods.map((m) => [m.name, m.enabled]));
    const file = path.join(this.env().modsDir, 'mod-list.json');
    let text = null;
    try { text = fs.readFileSync(file, 'utf8'); } catch { /* deleted or mid-write */ }
    const ours = this.mods.lastWritten && this.mods.lastWritten.file === file && this.mods.lastWritten.text === text;
    if (this._scanPromise) await this._scanPromise.catch(() => {}); // a scan already running may predate the change
    await this.scanMods();
    if (ours || !before.size) return;
    const enabled = []; const disabled = [];
    for (const m of this.scanResult.mods) {
      const was = before.get(m.name);
      if (was === undefined || was === m.enabled) continue;
      (m.enabled ? enabled : disabled).push(m.title || m.name);
    }
    if (enabled.length || disabled.length) this.emit('external-change', { enabled, disabled });
  }

  modsState() {
    const updates = Object.fromEntries([...this.updates].map(([k, v]) => [k, { current: v.current, latest: v.latest, released_at: v.release.released_at }]));
    return {
      mods: this.scanResult.mods,
      errors: this.scanResult.errors,
      modListPath: this.scanResult.modListPath,
      updates,
      updateCheck: this.updateCheck,
      activeCollection: this.settings.get('activeCollection') || null,
    };
  }

  async setEnabled(changes) {
    const modsDir = this.env().modsDir;
    const clean = changes.filter((c) => c.name !== 'base' && c.name !== 'core').map((c) => ({ name: c.name, enabled: Boolean(c.enabled) }));
    this.mods.updateModList(modsDir, clean);
    this.settings.update({ activeCollection: null });
    await this.scanMods();
    return this.modsState();
  }

  async setPinnedVersion(name, version) {
    this.mods.updateModList(this.env().modsDir, [{ name, version: version || null }]);
    await this.scanMods();
    return this.modsState();
  }

  /** Delete a mod (all versions, or one version) by moving files to the recycle bin. */
  async deleteMod(name, version = null) {
    const mod = this.scanResult.mods.find((m) => m.name === name);
    if (!mod || mod.builtin) throw new Error(`Cannot delete ${name}`);
    const targets = mod.versions.filter((v) => !version || v.version === version);
    for (const v of targets) await this.trash(v.file);
    const remaining = mod.versions.length - targets.length;
    const modsDir = this.env().modsDir;
    if (remaining === 0) {
      const list = this.mods.readModList(modsDir);
      this.mods.writeModList(modsDir, list.mods.filter((m) => m.name !== name));
    } else if (mod.pinnedVersion && targets.some((t) => t.version === mod.pinnedVersion)) {
      this.mods.updateModList(modsDir, [{ name, version: null }]);
    }
    this.updates.delete(name);
    await this.scanMods();
    return this.modsState();
  }

  /** Changelog bundled with the active installed version of a mod. */
  async modChangelog(name) {
    const mod = this.scanResult.mods.find((m) => m.name === name);
    if (!mod || !mod.versions.length) return { text: null, version: null };
    const v = mod.versions.find((x) => x.version === mod.activeVersion) || mod.versions[0];
    return { text: await this.mods.readChangelog(v), version: v.version };
  }

  // ---------------------------------------------------------------- install / update
  _installedVersions(name) {
    const mod = this.scanResult.mods.find((m) => m.name === name);
    return mod ? mod.versions.map((v) => v.version) : [];
  }

  /**
   * Queue a mod (and missing required dependencies) for download.
   * opts: { version, fallbackVersion, reason, enable, gameVersion }
   * Returns { queued: [{name, version}], skipped: [...], errors: [...] }
   */
  async install(name, opts = {}) {
    if (!this.scanResult.mods.length) await this.scanMods();
    const report = newReport();
    await this._plan(name, { reason: 'install', enable: true, ...opts }, report, new Set());
    await this._flushEnables(report);
    return report;
  }

  /** Enable everything _plan collected in one mod-list.json write (one backup instead of dozens). */
  async _flushEnables(report) {
    if (!report.enable.size) return;
    this.mods.updateModList(this.env().modsDir, [...report.enable].map((name) => ({ name, enabled: true })));
    report.enable.clear();
    await this.scanMods();
  }

  async _onDownloadsIdle() {
    await this.scanMods();
    const id = this._reapplyCollection;
    this._reapplyCollection = null;
    if (id && this.settings.get('activeCollection') === id && this.collections.items.some((c) => c.id === id)) {
      await this.applyCollection(id);
    }
  }

  async _plan(name, opts, report, visited) {
    if (visited.has(name) || BUILTIN_MODS.has(name)) return;
    visited.add(name);
    const env = this.env();
    const gameVersion = opts.gameVersion || env.gameVersion;
    let full;
    try {
      full = await this.portal.getFull(name);
    } catch (e) {
      report.errors.push({ name, error: e.status === 404 ? 'Not on the mod portal' : e.message });
      return;
    }
    let release = pickRelease(full.releases, gameVersion, opts.version || null);
    if (!release && opts.fallbackVersion) release = pickRelease(full.releases, gameVersion, opts.fallbackVersion);
    if (!release) {
      report.errors.push({ name, error: opts.version ? `Version ${opts.version} is not on the mod portal` : `No release for Factorio ${majorMinor(gameVersion)}` });
      return;
    }

    const installed = this._installedVersions(name);
    if (installed.includes(release.version)) {
      report.skipped.push({ name, version: release.version, why: 'already installed' });
      if (opts.enable) report.enable.add(name);
    } else {
      const modsDir = env.modsDir;
      const reason = opts.reason;
      const enable = opts.enable;
      this.downloader.enqueue({
        name, title: full.title, release, modsDir, reason,
        credentials: this.credentials(),
        onDone: async () => this._afterDownload(name, release.version, { reason, enable, modsDir }),
      });
      report.queued.push({ name, version: release.version, title: full.title });
    }

    if (this.settings.get('installDependencies') === false) return;
    const deps = (release.info_json && release.info_json.dependencies) || [];
    for (const raw of deps) {
      const dep = parseDependency(raw);
      if (!dep || (dep.kind !== 'required' && dep.kind !== 'required-unordered')) continue;
      if (BUILTIN_MODS.has(dep.name)) continue;
      const have = this._installedVersions(dep.name);
      if (have.some((v) => satisfies(v, dep.op, dep.version))) {
        if (opts.enable) report.enable.add(dep.name);
        continue;
      }
      await this._plan(dep.name, { reason: 'dependency', enable: opts.enable, gameVersion }, report, visited);
    }
  }

  async _afterDownload(name, version, { reason, enable, modsDir }) {
    const changes = [];
    if (enable) changes.push({ name, enabled: true });
    if (reason === 'update') {
      const mod = this.scanResult.mods.find((m) => m.name === name);
      if (mod) {
        if (!this.settings.get('keepOldVersions')) {
          for (const v of mod.versions) {
            if (v.type === 'zip' && compareVersions(v.version, version) < 0) {
              try { await this.trash(v.file); } catch { /* file in use; leave it */ }
            }
          }
        }
        if (mod.pinnedVersion && compareVersions(mod.pinnedVersion, version) < 0) changes.push({ name, version: null });
      }
      this.updates.delete(name);
    }
    if (changes.length) this.mods.updateModList(modsDir, changes);
  }

  async checkUpdates() {
    if (this.updateCheck.status === 'running') return this.modsState();
    this.updateCheck = { status: 'running', checkedAt: this.updateCheck.checkedAt, error: null, done: 0, total: 0 };
    this.emit('mods-changed');
    try {
      await this.scanMods();
      const gameVersion = this.env().gameVersion;
      const candidates = this.scanResult.mods.filter((m) => !m.builtin && m.versions.length);
      this.updateCheck.total = candidates.length;
      const batch = await this.portal.getReleasesBatch(candidates.map((m) => m.name), (done) => {
        this.updateCheck.done = done;
        this.emit('mods-changed');
      });
      const updates = new Map();
      for (const mod of candidates) {
        const info = batch.get(mod.name);
        if (!info) continue;
        const rel = pickRelease(info.releases, gameVersion);
        const current = mod.versions[0].version;
        if (rel && compareVersions(rel.version, current) > 0) {
          updates.set(mod.name, { current, latest: rel.version, release: rel, title: mod.title });
        }
      }
      this.updates = updates;
      this.updateCheck = { status: 'done', checkedAt: Date.now(), error: null, done: candidates.length, total: candidates.length };
    } catch (e) {
      this.updateCheck = { ...this.updateCheck, status: 'error', error: e.message };
    }
    this.emit('mods-changed');
    return this.modsState();
  }

  async applyUpdates(names) {
    const list = names && names.length ? names : [...this.updates.keys()];
    const report = newReport();
    const visited = new Set();
    for (const name of list) {
      const u = this.updates.get(name);
      if (!u) continue;
      await this._plan(name, { reason: 'update', enable: false, version: u.latest }, report, visited);
    }
    return report;
  }

  async fixDependencies(name) {
    const mod = this.scanResult.mods.find((m) => m.name === name);
    if (!mod) throw new Error('Mod not installed');
    const report = newReport();
    const visited = new Set([name]);
    for (const raw of mod.dependencies || []) {
      const dep = parseDependency(raw);
      if (!dep || (dep.kind !== 'required' && dep.kind !== 'required-unordered') || dep.name === 'core') continue;
      const target = this.scanResult.mods.find((m) => m.name === dep.name);
      if (target && (target.builtin || target.versions.some((v) => satisfies(v.version, dep.op, dep.version)))) {
        if (!target.enabled) report.enable.add(dep.name);
        continue;
      }
      await this._plan(dep.name, { reason: 'dependency', enable: true }, report, visited);
    }
    await this._flushEnables(report);
    await this.scanMods();
    return report;
  }

  // ---------------------------------------------------------------- collections
  /** What activating collection `c` would do right now (see resolve.js). */
  resolveCollection(c) {
    const list = this.mods.readModList(this.env().modsDir);
    return resolveCollection(c, this.scanResult.mods, {
      gameVersion: this.env().gameVersion,
      builtins: BUILTIN_MODS,
      listNames: list.mods.map((m) => m.name),
    });
  }

  collectionStatus(c, res = this.resolveCollection(c)) {
    const byName = new Map(this.scanResult.mods.map((m) => [m.name, m]));
    const missing = new Map(res.missing.map((m) => [m.name, m]));
    return c.mods.map((m) => {
      const inst = byName.get(m.name);
      let status;
      if (BUILTIN_MODS.has(m.name)) status = 'builtin';
      else if (missing.has(m.name)) status = missing.get(m.name).reason === 'version-missing' ? 'version-missing' : 'missing';
      else status = 'ok';
      const ch = res.chosen.get(m.name);
      return {
        ...m, status,
        title: inst ? inst.title : m.name,
        installedVersions: inst ? inst.versions.map((v) => v.version) : [],
        loads: ch && !ch.builtin ? ch.version : null,
      };
    });
  }

  /** True when mod-list.json (as last scanned) already matches what the collection resolves to. */
  _isApplied(res) {
    for (const m of this.scanResult.mods) {
      const ch = res.chosen.get(m.name);
      if (m.enabled !== Boolean(ch)) return false;
      if (ch && !m.builtin && (ch.pin ? m.pinnedVersion !== ch.version : Boolean(m.pinnedVersion))) return false;
    }
    return true;
  }

  _summary(res) {
    return {
      addedDeps: res.addedDeps,
      missing: res.missing,
      conflicts: res.conflicts,
      issues: res.issues,
      versionDiffs: res.versionDiffs,
      enabledCount: res.chosen.size,
      pinnedCount: [...res.chosen.values()].filter((c) => c.pin).length,
    };
  }

  listCollections() {
    let startup = null; // read mod-settings.dat at most once
    const settingsApplied = (c) => {
      if (!c.settings) return true;
      if (!startup) startup = this.modSettings.startup(this.env().modsDir);
      return Object.entries(c.settings).every(([k, v]) => startup[k] && sameNode(startup[k], v));
    };
    return this.collections.list().map((c) => {
      const res = this.resolveCollection(c);
      const { settings, ...rest } = c; // settings can be large; the UI asks for them separately
      return {
        ...rest,
        settingsCount: settings ? Object.keys(settings).length : 0,
        mods: this.collectionStatus(c, res),
        missingCount: res.missing.length,
        resolution: this._summary(res),
        isActive: this._isApplied(res) && settingsApplied(c),
      };
    });
  }

  /** The collection's startup settings, readable, marked with what mod-settings.dat has now. */
  collectionSettings(id) {
    const c = this.collections.get(id);
    const current = this.modSettings.startup(this.env().modsDir);
    return Object.entries(c.settings || {}).map(([name, node]) => ({
      name,
      value: plainValue(node),
      current: current[name] ? plainValue(current[name]) : null,
      same: Boolean(current[name] && sameNode(current[name], node)),
    })).sort((a, b) => a.name.localeCompare(b.name));
  }

  clearCollectionSettings(id) { return this.collections.update(id, { settings: null }); }

  /** Dry run of applyCollection: what will be enabled, disabled, re-versioned, added and downloaded. */
  async previewCollection(id, { lockAll = false } = {}) {
    await this.scanMods();
    const c = this.collections.get(id);
    const res = this.resolveCollection(lockAll ? { ...c, mods: lockedMods(c.mods) } : c);
    const enable = []; const disable = []; const versions = [];
    for (const m of this.scanResult.mods) {
      const ch = res.chosen.get(m.name);
      if (ch && !m.enabled) enable.push(m.name);
      else if (!ch && m.enabled) disable.push(m.name);
      if (ch && !m.builtin && (ch.pin ? m.pinnedVersion !== ch.version : Boolean(m.pinnedVersion))) versions.push(m.name);
    }
    let settingsChanges = [];
    let settingsError = null;
    try { settingsChanges = this.modSettings.diff(this.env().modsDir, c.settings); } catch (e) { settingsError = e.message; }
    return { ...this._summary(res), enable, disable, versions, settingsChanges, settingsError, settingsCount: c.settings ? Object.keys(c.settings).length : 0 };
  }

  createCollection(fields) { return this.collections.create(fields); }
  updateCollection(id, patch) { return this.collections.update(id, patch); }
  deleteCollection(id) { this.collections.remove(id); if (this.settings.get('activeCollection') === id) this.settings.update({ activeCollection: null }); }
  duplicateCollection(id) { return this.collections.duplicate(id); }

  async collectionFromCurrent(name) {
    await this.scanMods();
    const mods = this.scanResult.mods.filter((m) => m.enabled).map((m) => ({
      name: m.name,
      version: m.builtin ? null : m.activeVersion,
      pinned: Boolean(m.pinnedVersion),
    }));
    return this.collections.create({ name: name || 'Current mods', mods, source: 'mod-list', gameVersion: this.env().gameVersion });
  }

  async collectionFromSave(file, { name, pinVersions = false } = {}) {
    const save = await this.saves.parse(file);
    return this.collections.create({
      name: name || path.basename(file, '.zip'),
      description: `Created from save "${path.basename(file)}" (Factorio ${save.gameVersion})`,
      mods: modsFromSave(save, pinVersions), source: 'save', sourceFile: file, gameVersion: save.gameVersion,
      settings: save.settings,
    });
  }

  /** Compare a save-based collection with its save as it is now (the save may have been played since). */
  async collectionSaveDiff(id) {
    const c = this.collections.get(id);
    if (c.source !== 'save' || !c.sourceFile) return null;
    if (!fs.existsSync(c.sourceFile)) return { error: `The save "${path.basename(c.sourceFile)}" no longer exists` };
    let save;
    try { save = await this.saves.parse(c.sourceFile); } catch (e) { return { error: e.message }; }
    const have = new Map(c.mods.map((m) => [m.name, m.version || null]));
    const now = new Map(modsFromSave(save, false).map((m) => [m.name, m.version]));
    const added = [...now.keys()].filter((n) => !have.has(n));
    const removed = [...have.keys()].filter((n) => !now.has(n));
    const changed = [...now].filter(([n, v]) => have.has(n) && v && have.get(n) !== v).map(([n, v]) => ({ name: n, from: have.get(n), to: v }));
    // Startup settings: changed in the save since, or a collection made before settings were saved.
    const mine = c.settings || {};
    const theirs = save.settings || {};
    const settingsChanged = Object.keys(theirs).filter((k) => !mine[k] || !sameNode(mine[k], theirs[k])).length;
    return {
      file: c.sourceFile, gameVersion: save.gameVersion, added, removed, changed, settingsChanged,
      settingsMissing: !c.settings && Boolean(save.settings),
      same: !added.length && !removed.length && !changed.length && !settingsChanged,
    };
  }

  /** Replace a save-based collection's mods with the save's current mod list, keeping it locked if it was. */
  async refreshCollectionFromSave(id) {
    const c = this.collections.get(id);
    if (c.source !== 'save' || !c.sourceFile) throw new Error('This collection was not made from a save');
    const save = await this.saves.parse(c.sourceFile);
    const lock = c.mods.some((m) => m.pinned);
    return this.collections.update(id, {
      mods: modsFromSave(save, lock),
      settings: save.settings,
      gameVersion: save.gameVersion,
      description: `Created from save "${path.basename(c.sourceFile)}" (Factorio ${save.gameVersion})`,
    });
  }

  importCollection(file) {
    if (file.toLowerCase().endsWith('.zip')) return this.collectionFromSave(file);
    const json = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
    return this.collections.create(parseImport(json, file));
  }

  exportCollection(id, file) {
    fs.writeFileSync(file, JSON.stringify(exportDoc(this.collections.get(id)), null, 2));
  }

  /**
   * Write mod-list.json so exactly the collection's mods load: locked versions are pinned, the
   * required dependencies of the versions that will load are enabled too, everything else is off.
   */
  async applyCollection(id) {
    await this.scanMods();
    const c = this.collections.get(id);
    const res = this.resolveCollection(c);
    this.mods.writeModList(this.env().modsDir, res.entries);
    // Startup mod settings from the save, like the game's "Sync mods with save".
    let settingsChanged = 0;
    let settingsError = null;
    if (c.settings) {
      try { settingsChanged = this.modSettings.applyStartup(this.env().modsDir, c.settings, { gameVersion: this.env().gameVersion }); } catch (e) { settingsError = e.message; }
    }
    this.settings.update({ activeCollection: id });
    await this.scanMods();
    return { ...this._summary(res), settingsChanged, settingsError };
  }

  /** Download everything the collection still needs: its mods, locked versions and missing dependencies. */
  async installCollectionMissing(id) {
    await this.scanMods();
    const res = this.resolveCollection(this.collections.get(id));
    const report = newReport();
    const visited = new Set();
    const active = this.settings.get('activeCollection') === id;
    for (const m of res.missing) {
      const exact = m.pinned && m.version;
      // Nothing is enabled piecemeal here: when the collection is active, applyCollection runs
      // again once the downloads finish and sets enabled state and versions in one write.
      await this._plan(m.name, {
        reason: m.reason === 'dependency' ? 'dependency' : 'install',
        enable: false,
        version: exact ? m.version : null,
        fallbackVersion: exact ? null : m.version,
      }, report, visited);
    }
    if (active) {
      if (report.queued.length) this._reapplyCollection = id;
      else await this.applyCollection(id);
    }
    return report;
  }

  // ---------------------------------------------------------------- saves
  listSaves() { return this.saves.list(this.env().savesDir); }

  async parseSave(file) {
    const save = await this.saves.parse(file);
    const byName = new Map(this.scanResult.mods.map((m) => [m.name, m]));
    const mods = save.mods.map((m) => {
      const inst = byName.get(m.name);
      let status;
      if (BUILTIN_MODS.has(m.name)) status = 'builtin';
      else if (!inst || !inst.versions.length) status = 'missing';
      else if (inst.versions.some((v) => v.version === m.version)) status = 'exact';
      else status = compareVersions(inst.versions[0].version, m.version) > 0 ? 'newer' : 'older';
      return { ...m, status, title: inst ? inst.title : m.name, installedVersions: inst ? inst.versions.map((v) => v.version) : [] };
    });
    const { settings, ...rest } = save;
    return { ...rest, mods, settingsCount: settings ? Object.keys(settings).length : 0 };
  }
}

function modsFromSave(save, pinVersions) {
  return save.mods.map((m) => {
    const builtin = BUILTIN_MODS.has(m.name);
    return { name: m.name, version: builtin ? null : m.version, pinned: Boolean(pinVersions) && !builtin };
  });
}

/** Lock every mod that has a known version (built-ins have none) to that version. */
function lockedMods(mods) {
  return mods.map((m) => ({ ...m, pinned: Boolean(m.version) && !BUILTIN_MODS.has(m.name) }));
}

function newReport() {
  return { queued: [], skipped: [], errors: [], enable: new Set() };
}

module.exports = { Manager };
