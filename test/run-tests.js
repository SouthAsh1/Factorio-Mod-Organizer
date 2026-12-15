'use strict';
// Read-only smoke tests against the local Factorio install + unit tests for helpers.
// Usage: npm test            (never writes to your real mods folder)

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseDependency, compareVersions, isCompatible, satisfies } = require('../src/main/util');
const { SaveStore } = require('../src/main/saves');
const { ModStore } = require('../src/main/mods');
const { Settings, resolveEnvironment } = require('../src/main/settings');

let failures = 0;
async function test(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); } catch (e) { failures++; console.log(`FAIL ${name}\n     ${e.stack}`); }
}

(async () => {
  await test('compareVersions', () => {
    assert.strictEqual(compareVersions('1.10.0', '1.9.9'), 1);
    assert.strictEqual(compareVersions('2.0.0', '2.0'), 0);
    assert.strictEqual(compareVersions('0.1.2', '0.1.10'), -1);
  });

  await test('parseDependency', () => {
    assert.deepStrictEqual(pick(parseDependency('base >= 2.0')), ['base', 'required', '>=', '2.0']);
    assert.deepStrictEqual(pick(parseDependency('? foo-bar')), ['foo-bar', 'optional', null, null]);
    assert.deepStrictEqual(pick(parseDependency('(?) hidden')), ['hidden', 'hidden-optional', null, null]);
    assert.deepStrictEqual(pick(parseDependency('! bad')), ['bad', 'incompatible', null, null]);
    assert.deepStrictEqual(pick(parseDependency('~ flib>=0.15.0')), ['flib', 'required-unordered', '>=', '0.15.0']);
    assert.deepStrictEqual(pick(parseDependency('Mod With Spaces = 1.0.0')), ['Mod With Spaces', 'required', '=', '1.0.0']);
    assert.deepStrictEqual(pick(parseDependency('+ rigor-module >= 1.1.13')), ['rigor-module', 'recommended', '>=', '1.1.13']);
  });

  await test('isCompatible / satisfies', () => {
    assert(isCompatible('2.0', '2.0.77'));
    assert(!isCompatible('2.1', '2.0.77'));
    assert(isCompatible('0.18', '1.0.0'));
    assert(satisfies('1.2.3', '>=', '1.2.0'));
    assert(!satisfies('1.2.3', '<', '1.2.3'));
  });

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fmo-test-'));
  const env = resolveEnvironment(new Settings(tmp));
  console.log(`     game version ${env.gameVersion} (${env.versionSource}); mods dir ${env.modsDir}`);

  await test('resolveCollection: dependencies, locks, conflicts', () => {
    const { resolveCollection } = require('../src/main/resolve');
    const v = (version, deps = [], fv = '2.1') => ({ version, info: { factorio_version: fv, dependencies: deps } });
    const mod = (name, versions, extra = {}) => ({ name, title: name, versions, builtin: false, ...extra });
    const installed = [
      mod('planet', [v('2.0.0', ['base >= 2.1', 'lib >= 2.0', 'newdep', '? opt']), v('1.0.0', ['base', 'lib < 2.0'])]),
      mod('lib', [v('2.1.0'), v('1.5.0')]),
      mod('newdep', [v('1.0.0', ['space-age'])]),
      mod('opt', [v('1.0.0')]),
      mod('stray', [v('1.0.0')]),
      mod('hater', [v('1.0.0', ['! lib'])]),
      mod('old', [v('3.0.0', [], '2.0')]),
      { name: 'base', builtin: true, versions: [] },
      { name: 'space-age', builtin: true, versions: [] },
      { name: 'quality', builtin: true, versions: [] },
    ];
    const ctx = { gameVersion: '2.1.25', builtins: new Set(['base', 'core', 'space-age', 'quality', 'elevated-rails', 'recycler']) };
    const enabledOf = (r) => r.entries.filter((e) => e.enabled).map((e) => e.name + (e.version ? '@' + e.version : '')).sort();

    // Unlocked: newest planet loads, so its new required deps (and their builtin deps) get enabled; optional ones don't.
    let r = resolveCollection({ mods: [{ name: 'planet', version: '1.0.0', pinned: false }, { name: 'lib', version: '1.5.0', pinned: false }] }, installed, ctx);
    assert.deepStrictEqual(enabledOf(r), ['base', 'lib', 'newdep', 'planet', 'space-age']);
    assert.deepStrictEqual(r.addedDeps.map((d) => d.name).sort(), ['newdep', 'space-age']);
    assert.strictEqual(r.versionDiffs.length, 2);
    assert(!enabledOf(r).includes('stray') && !enabledOf(r).includes('quality'));

    // Locked to the save's versions: exact versions pinned, no extra deps, nothing else on.
    r = resolveCollection({ mods: [{ name: 'planet', version: '1.0.0', pinned: true }, { name: 'lib', version: '1.5.0', pinned: true }] }, installed, ctx);
    assert.deepStrictEqual(enabledOf(r), ['base', 'lib@1.5.0', 'planet@1.0.0']);
    assert.strictEqual(r.addedDeps.length, 0);

    // A dependency's constraint picks an older installed version when the newest doesn't fit.
    r = resolveCollection({ mods: [{ name: 'planet', version: '1.0.0', pinned: true }] }, installed, ctx);
    assert.deepStrictEqual(enabledOf(r), ['base', 'lib@1.5.0', 'planet@1.0.0']);

    // Locked version not installed -> listed as missing; newest loads meanwhile.
    r = resolveCollection({ mods: [{ name: 'lib', version: '1.0.0', pinned: true }, { name: 'gone', version: '1.0.0', pinned: false }] }, installed, ctx);
    assert.deepStrictEqual(r.missing.map((m) => `${m.name}:${m.reason}`), ['lib:version-missing', 'gone:missing']);

    // Conflicts and wrong game version are reported.
    r = resolveCollection({ mods: [{ name: 'hater', version: '1.0.0' }, { name: 'lib', version: null }, { name: 'old', version: '3.0.0' }] }, installed, ctx);
    assert.deepStrictEqual(r.conflicts, [{ name: 'hater', with: 'lib' }]);
    assert(r.issues.some((i) => i.name === 'old' && /Factorio 2\.0/.test(i.text)));
  });

  await test('mods folder watcher: picks up the game\'s changes, ignores ours', async () => {
    const { Manager } = require('../src/main/manager');
    const root = fs.mkdtempSync(path.join(tmp, 'watch-'));
    const modsDir = path.join(root, 'mods');
    for (const n of ['alpha', 'beta']) {
      const d = path.join(modsDir, `${n}_1.0.0`);
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, 'info.json'), JSON.stringify({ name: n, version: '1.0.0', title: n, factorio_version: '2.1' }));
    }
    const writeList = (a, b) => fs.writeFileSync(path.join(modsDir, 'mod-list.json'), JSON.stringify({ mods: [
      { name: 'base', enabled: true }, { name: 'alpha', enabled: a }, { name: 'beta', enabled: b }] }));
    writeList(true, false);
    const mgr = new Manager({ dataDir: path.join(root, 'data') });
    mgr.updateSettings({ modsDir });
    await mgr.scanMods();
    mgr.watchMods();
    const events = [];
    mgr.on('external-change', (e) => events.push(e));
    const settle = () => new Promise((r) => setTimeout(r, 1200));
    try {
      writeList(false, true); // what Factorio does when you confirm in its Mods menu
      await settle();
      assert.deepStrictEqual(events, [{ enabled: ['beta'], disabled: ['alpha'] }]);
      assert.strictEqual(mgr.scanResult.mods.find((m) => m.name === 'beta').enabled, true);
      await mgr.setEnabled([{ name: 'alpha', enabled: true }]); // the app's own write
      await settle();
      assert.strictEqual(events.length, 1, 'own writes are not reported as game changes');
      assert.strictEqual(mgr.scanResult.mods.find((m) => m.name === 'alpha').enabled, true);
    } finally { mgr.unwatchMods(); }
  });

  await test('mod-list.json round trip in a temp folder', () => {
    const store = new ModStore(path.join(tmp, 'cache'));
    const modsDir = path.join(tmp, 'mods');
    fs.mkdirSync(modsDir);
    fs.writeFileSync(path.join(modsDir, 'mod-list.json'), JSON.stringify({ mods: [{ name: 'base', enabled: true }, { name: 'a', enabled: false }] }));
    store.updateModList(modsDir, [{ name: 'a', enabled: true, version: '1.0.0' }, { name: 'b', enabled: true }]);
    const out = store.readModList(modsDir).mods;
    assert.deepStrictEqual(out, [{ name: 'base', enabled: true }, { name: 'a', enabled: true, version: '1.0.0' }, { name: 'b', enabled: true }]);
    assert.strictEqual(store.listBackups().length, 1);
  });

  await test('app updater: release notes and errors read well', () => {
    const { notesText, friendlyError } = require('../src/main/updater');
    assert.strictEqual(notesText('<h2>New</h2><ul><li>Window size is remembered</li><li>A &amp; B</li></ul>'), 'New\n\n• Window size is remembered\n• A & B');
    assert.strictEqual(notesText([{ version: '1.8.0', note: '<p>One</p>' }, { version: '1.7.5', note: 'Two' }]), 'One\n\nTwo');
    assert.strictEqual(notesText(null), '');
    assert.match(friendlyError(new Error('Cannot find latest.yml in the latest release artifacts'), 'tok'), /latest\.yml/);
    assert.match(friendlyError(new Error('HttpError: 404 Not Found')), /private.*token/);
    assert.match(friendlyError(new Error('HttpError: 401 Bad credentials'), 'tok'), /rejected/);
    assert.match(friendlyError(new Error('net::ERR_INTERNET_DISCONNECTED')), /internet/);
  });

  await test('window state: restore size/position, keep it on screen', () => {
    const { windowOptions, windowStateOf } = require('../src/main/windowstate');
    const main = { x: 0, y: 0, width: 1920, height: 1040 };
    const right = { x: 1920, y: 0, width: 2560, height: 1400 };
    // First launch: default size, centred (no x/y).
    assert.deepStrictEqual(windowOptions(null, [main]), { options: { width: 1440, height: 900 }, maximized: false });
    // Restores exactly what was saved, on the second monitor too.
    assert.deepStrictEqual(windowOptions({ x: 2000, y: 100, width: 1600, height: 1000, maximized: true }, [main, right]),
      { options: { x: 2000, y: 100, width: 1600, height: 1000 }, maximized: true });
    // Second monitor unplugged: centred on the main screen, same size.
    assert.deepStrictEqual(windowOptions({ x: 2000, y: 100, width: 1600, height: 1000 }, [main]).options, { width: 1600, height: 1000 });
    // Bigger than the screen now: shrunk to fit and pulled on screen.
    assert.deepStrictEqual(windowOptions({ x: -50, y: 20, width: 3000, height: 2000 }, [main]).options, { x: 0, y: 0, width: 1920, height: 1040 });
    // Hanging off the bottom edge with the title bar out of reach: centred.
    assert.deepStrictEqual(windowOptions({ x: 100, y: 1030, width: 1200, height: 800 }, [main]).options, { width: 1200, height: 800 });
    // Partly off the right edge: pulled back fully onto the screen.
    assert.deepStrictEqual(windowOptions({ x: 1500, y: 50, width: 1200, height: 800 }, [main]).options, { x: 720, y: 50, width: 1200, height: 800 });
    // Never smaller than the minimum size; junk values ignored.
    assert.deepStrictEqual(windowOptions({ width: 300, height: 'x' }, [main]).options, { width: 1024, height: 900 });
    // Saves the normal bounds, so un-maximizing later gives the old size back.
    assert.deepStrictEqual(windowStateOf({ normalBounds: { x: 10, y: 20, width: 1300, height: 850 }, maximized: true, fullScreen: false }),
      { x: 10, y: 20, width: 1300, height: 850, maximized: true });
  });

  await test('property tree: every type round-trips', () => {
    const { readTree, writeTree, settingsMap, plainValue } = require('../src/main/propertytree');
    const long = 'x'.repeat(300); // needs the 0xff + u32 length form
    const tree = { t: 5, v: [
      ['b', { t: 5, v: [['value', { t: 1, v: true }]] }],
      ['d', { t: 5, v: [['value', { t: 2, v: 0.25 }]] }],
      ['s', { t: 5, v: [['value', { t: 3, v: '75%' }]] }],
      ['e', { t: 5, v: [['value', { t: 3, v: '' }]] }],
      ['l', { t: 5, v: [['value', { t: 3, v: long }]] }],
      ['i', { t: 5, v: [['value', { t: 6, v: '-42' }]] }],
      ['u', { t: 5, v: [['value', { t: 7, v: '18446744073709551615' }]] }],
      ['c', { t: 5, v: [['value', { t: 5, v: [['r', { t: 2, v: 1 }], ['g', { t: 2, v: 0.5 }], ['b', { t: 2, v: 0 }], ['a', { t: 2, v: 1 }]] }]] }],
      ['n', { t: 0, v: null, a: 1 }],
    ] };
    const buf = writeTree(tree);
    const { node, end } = readTree(buf);
    assert.strictEqual(end, buf.length);
    assert.deepStrictEqual(node, tree);
    assert(writeTree(node).equals(buf));
    const m = settingsMap(node);
    assert.strictEqual(plainValue(m.i), -42);
    assert.strictEqual(plainValue(m.c), '#ff8000');
    assert.strictEqual(plainValue(m.e), '');
    assert(!m.n, 'entries without a value are skipped');
  });

  await test('mod-settings.dat: apply startup settings, keep the rest, back up', () => {
    const { ModSettingsStore } = require('../src/main/modsettings');
    const { readTree, writeTree, dictGet, settingsMap } = require('../src/main/propertytree');
    const dir = path.join(tmp, 'settings-mods'); fs.mkdirSync(dir, { recursive: true });
    const store = new ModSettingsStore(path.join(tmp, 'settings-cache'));
    const val = (v) => ({ t: 5, v: [['value', v]] });
    // Starts with no file: one is created with all three sections.
    assert.strictEqual(store.applyStartup(dir, { a: { t: 1, v: true } }, { gameVersion: '2.1.25' }), 1);
    let buf = fs.readFileSync(path.join(dir, 'mod-settings.dat'));
    assert.deepStrictEqual([buf.readUInt16LE(0), buf.readUInt16LE(2), buf.readUInt16LE(4)], [2, 1, 25]);
    let tree = readTree(buf, 9).node;
    assert.deepStrictEqual(tree.v.map(([k]) => k), ['startup', 'runtime-global', 'runtime-per-user']);
    // Add runtime + another startup setting by hand, then apply: others survive.
    dictGet(tree, 'startup').v.push(['keep', val({ t: 2, v: 3 })]);
    dictGet(tree, 'runtime-global').v.push(['rt', val({ t: 3, v: 'x' })]);
    fs.writeFileSync(path.join(dir, 'mod-settings.dat'), Buffer.concat([buf.subarray(0, 9), writeTree(tree)]));
    assert.deepStrictEqual(store.diff(dir, { a: { t: 1, v: false }, keep: { t: 2, v: 3 } }), [{ name: 'a', from: true, to: false }]);
    assert.strictEqual(store.applyStartup(dir, { a: { t: 1, v: false }, keep: { t: 2, v: 3 } }), 1);
    tree = readTree(fs.readFileSync(path.join(dir, 'mod-settings.dat')), 9).node;
    const st = settingsMap(dictGet(tree, 'startup'));
    assert.deepStrictEqual(st.a, { t: 1, v: false });
    assert.deepStrictEqual(st.keep, { t: 2, v: 3 });
    assert.deepStrictEqual(settingsMap(dictGet(tree, 'runtime-global')).rt, { t: 3, v: 'x' });
    assert.strictEqual(fs.readdirSync(store.backupDir).length, 1);
    // Nothing to change: no write, no new backup.
    assert.strictEqual(store.applyStartup(dir, { a: { t: 1, v: false } }), 0);
    assert.strictEqual(fs.readdirSync(store.backupDir).length, 1);
  });

  if (fs.existsSync(path.join(env.modsDir, 'mod-settings.dat'))) {
    await test('real mod-settings.dat round-trips byte for byte (read-only)', () => {
      const { readTree, writeTree } = require('../src/main/propertytree');
      const buf = fs.readFileSync(path.join(env.modsDir, 'mod-settings.dat'));
      const { node } = readTree(buf, 9);
      console.log(`     ${node.v.map(([k, v]) => `${k}: ${v.v.length}`).join(', ')}`);
      assert(Buffer.concat([buf.subarray(0, 9), writeTree(node)]).equals(buf));
    });
  }

  if (fs.existsSync(env.modsDir)) {
    await test('scan real mods folder (read-only)', async () => {
      const store = new ModStore(path.join(tmp, 'cache'));
      const t = Date.now();
      const { mods, errors } = await store.scan(env.modsDir);
      const enabled = mods.filter((m) => m.enabled).length;
      const problems = mods.filter((m) => m.problems.length).length;
      console.log(`     ${mods.length} mods (${enabled} enabled, ${problems} with problems) in ${Date.now() - t}ms; ${errors.length} unreadable`);
      errors.slice(0, 5).forEach((e) => console.log(`       - ${e}`));
      assert(mods.length > 0);
      const t2 = Date.now();
      await store.scan(env.modsDir);
      console.log(`     cached rescan in ${Date.now() - t2}ms`);
    });
  }

  if (fs.existsSync(env.savesDir)) {
    await test('parse real save files (read-only)', async () => {
      const saves = new SaveStore(path.join(tmp, 'cache'));
      const list = saves.list(env.savesDir);
      let ok = 0;
      for (const s of list) {
        try {
          const t = Date.now();
          const r = await saves.parse(s.file);
          ok++;
          console.log(`     ${s.name.padEnd(28)} v${r.gameVersion.padEnd(8)} ${String(r.mods.length).padStart(4)} mods ${String(r.settings ? Object.keys(r.settings).length : '-').padStart(4)} settings  ${r.levelName || ''} ${r.previewFile ? '[preview]' : ''} ${Date.now() - t}ms`);
        } catch (e) {
          console.log(`     ${s.name.padEnd(28)} ERROR ${e.message}`);
        }
      }
      assert(ok > 0 || list.length === 0, 'no saves could be parsed');
    });
  }

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(failures ? `\n${failures} test(s) failed` : '\nall tests passed');
  process.exit(failures ? 1 : 0);
})();

function pick(d) { return [d.name, d.kind, d.op, d.version]; }
