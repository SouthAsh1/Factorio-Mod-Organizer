'use strict';
// Works out the exact mod-list.json a collection needs, the way Factorio will load it:
// which version of each mod loads, which required dependencies must also be enabled (recursively,
// using the dependencies of the version that will actually load), what is missing, and conflicts.
// Pure function: no file system access, so it is easy to test.

const { compareVersions, parseDependency, satisfies, isCompatible } = require('./util');

const REQUIRED = new Set(['required', 'required-unordered']);

/**
 * @param {{mods: {name, version, pinned}[]}} collection
 * @param {object[]} installed  scanResult.mods (versions[] sorted newest first, builtin flag)
 * @param {{gameVersion: string, builtins: Set<string>, listNames?: string[]}} ctx
 * @returns {{
 *   entries: {name, enabled, version?}[],           mod-list.json content
 *   chosen: Map<string, {version, pin, source, by}>,  everything that will be enabled
 *   addedDeps: {name, title, version, by}[],          enabled only because something requires them
 *   missing: {name, version, pinned, reason, by?, constraint?, installed?}[],
 *   conflicts: {name, with}[],
 *   issues: {name, text}[],
 *   versionDiffs: {name, title, want, loads}[],       unlocked mods that will load a different version than listed
 * }}
 */
function resolveCollection(collection, installed, { gameVersion, builtins, listNames = [] }) {
  const byName = new Map(installed.map((m) => [m.name, m]));
  const isBuiltin = (n) => builtins.has(n);
  const builtinPresent = (n) => n === 'base' || Boolean(byName.get(n) && byName.get(n).builtin);
  const compatible = (v) => isCompatible(v.info && v.info.factorio_version, gameVersion);

  /** Newest installed version that satisfies every constraint, preferring ones built for this game version. */
  const pickInstalled = (inst, constraints = []) => {
    const ok = inst.versions.filter((v) => constraints.every((c) => satisfies(v.version, c.op, c.version)));
    return ok.find(compatible) || ok[0] || null;
  };
  /** Version the game would load with no version in mod-list.json. */
  const naturalVersion = (inst) => inst.versions[0];

  const chosen = new Map();
  const missing = [];
  const missingNames = new Set();
  const addedDeps = [];
  const issues = [];
  const addIssue = (name, text) => { if (!issues.some((i) => i.name === name && i.text === text)) issues.push({ name, text }); };
  const addMissing = (m) => { if (!missingNames.has(m.name)) { missingNames.add(m.name); missing.push(m); } };
  const collectionPinned = new Set();

  const choose = (name, v, extra) => {
    const inst = byName.get(name);
    chosen.set(name, { version: v.version, info: v.info, pin: v !== naturalVersion(inst), ...extra });
  };

  // 1. The collection's own mods.
  chosen.set('base', { version: null, builtin: true, source: 'collection' });
  for (const w of collection.mods) {
    if (isBuiltin(w.name)) {
      if (!chosen.has(w.name)) chosen.set(w.name, { version: null, builtin: true, source: 'collection' });
      continue;
    }
    const inst = byName.get(w.name);
    if (!inst || !inst.versions.length) {
      addMissing({ name: w.name, version: w.version, pinned: Boolean(w.pinned), reason: 'missing' });
      continue;
    }
    if (w.pinned && w.version) {
      const v = inst.versions.find((x) => x.version === w.version);
      if (v) {
        chosen.set(w.name, { version: v.version, info: v.info, pin: true, source: 'collection' });
        collectionPinned.add(w.name);
        continue;
      }
      // Locked version not installed yet: load what we have until it's downloaded.
      addMissing({ name: w.name, version: w.version, pinned: true, reason: 'version-missing', installed: inst.versions.map((x) => x.version) });
    }
    choose(w.name, pickInstalled(inst) || naturalVersion(inst), { source: 'collection' });
  }

  // 2. Required dependencies of the versions that will load, recursively.
  const queue = [...chosen.keys()].filter((n) => !chosen.get(n).builtin);
  let guard = 0;
  while (queue.length && guard++ < 20000) {
    const name = queue.shift();
    const c = chosen.get(name);
    if (!c || c.builtin) continue;
    for (const raw of (c.info && c.info.dependencies) || []) {
      const dep = parseDependency(raw);
      if (!dep || !REQUIRED.has(dep.kind) || dep.name === 'core') continue;

      if (isBuiltin(dep.name)) {
        if (chosen.has(dep.name)) continue;
        if (builtinPresent(dep.name)) {
          chosen.set(dep.name, { version: null, builtin: true, source: 'dependency', by: name });
          addedDeps.push({ name: dep.name, title: titleOf(byName, dep.name), version: null, by: name });
        } else {
          addIssue(name, `Requires ${dep.name}, which isn't available in your game`);
        }
        continue;
      }

      const existing = chosen.get(dep.name);
      if (existing) {
        if (satisfies(existing.version, dep.op, dep.version)) continue;
        if (!collectionPinned.has(dep.name)) {
          // Another installed version may satisfy everyone that needs it.
          const v = pickInstalled(byName.get(dep.name), constraintsOn(dep.name, chosen));
          if (v && v.version !== existing.version) {
            choose(dep.name, v, { source: existing.source, by: existing.by });
            queue.push(dep.name);
          }
        }
        continue; // anything still unsatisfied is reported by the final check below
      }

      if (missingNames.has(dep.name)) continue;
      const inst = byName.get(dep.name);
      if (!inst || !inst.versions.length) {
        addMissing({ name: dep.name, version: null, pinned: false, reason: 'dependency', by: name, constraint: dep.op ? `${dep.op} ${dep.version}` : '' });
        continue;
      }
      const v = pickInstalled(inst, [dep]) || naturalVersion(inst);
      choose(dep.name, v, { source: 'dependency', by: name });
      addedDeps.push({ name: dep.name, title: titleOf(byName, dep.name), version: v.version, by: name });
      queue.push(dep.name);
    }
  }

  // 3. Final checks on what will load.
  const conflicts = [];
  for (const [name, c] of chosen) {
    if (c.builtin) continue;
    if (c.info && !isCompatible(c.info.factorio_version, gameVersion)) {
      addIssue(name, `Version ${c.version} is for Factorio ${c.info.factorio_version}, so the game won't load it`);
    }
    for (const raw of (c.info && c.info.dependencies) || []) {
      const dep = parseDependency(raw);
      if (!dep || dep.name === 'core') continue;
      const target = chosen.get(dep.name);
      if (dep.kind === 'incompatible' && target) {
        if (!conflicts.some((x) => (x.name === name && x.with === dep.name) || (x.name === dep.name && x.with === name))) conflicts.push({ name, with: dep.name });
      } else if (REQUIRED.has(dep.kind) && target && !target.builtin && !satisfies(target.version, dep.op, dep.version)) {
        addIssue(name, `Requires ${dep.name} ${dep.op} ${dep.version}, but ${target.version} will load`);
      }
    }
  }

  // 4. Unlocked mods that load a different version than the collection lists (e.g. newer than the save).
  const versionDiffs = [];
  for (const w of collection.mods) {
    if (w.pinned || !w.version || isBuiltin(w.name)) continue;
    const c = chosen.get(w.name);
    if (c && c.version !== w.version) versionDiffs.push({ name: w.name, title: titleOf(byName, w.name), want: w.version, loads: c.version });
    else if (!c) versionDiffs.push({ name: w.name, title: w.name, want: w.version, loads: null });
  }

  // 5. mod-list.json: every known mod, only the chosen ones enabled, versions where they must be exact.
  const names = new Set(['base', ...listNames, ...installed.map((m) => m.name), ...chosen.keys()]);
  const entries = [...names].map((name) => {
    const c = chosen.get(name);
    const e = { name, enabled: Boolean(c) };
    if (c && c.pin && c.version) e.version = c.version;
    return e;
  });

  return { entries, chosen, addedDeps, missing, conflicts, issues, versionDiffs };
}

function constraintsOn(name, chosen) {
  const out = [];
  for (const c of chosen.values()) {
    for (const raw of (c.info && c.info.dependencies) || []) {
      const dep = parseDependency(raw);
      if (dep && dep.name === name && REQUIRED.has(dep.kind) && dep.op) out.push(dep);
    }
  }
  return out;
}

function titleOf(byName, name) {
  const m = byName.get(name);
  return (m && m.title) || name;
}

module.exports = { resolveCollection };
