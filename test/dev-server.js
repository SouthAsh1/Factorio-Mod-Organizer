'use strict';
// Browser preview harness for the renderer (no Electron needed).
// Runs the real Manager against your Factorio folders, but SANDBOXED:
//  - mod-list.json reads/writes go to a temp copy, never your real file
//  - deleting mods and downloading are disabled
// Usage: node test/dev-server.js  ->  http://localhost:5174

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Manager } = require('../src/main/manager');

const PORT = Number(process.env.PORT) || 5174;
const ROOT = path.join(__dirname, '..', 'src', 'renderer');
// Sweep sandboxes left behind by previews that were killed outright (older than 12 hours).
for (const d of fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('fmo-dev-'))) {
  try { const p = path.join(os.tmpdir(), d); if (Date.now() - fs.statSync(p).mtimeMs > 12 * 3600e3) fs.rmSync(p, { recursive: true, force: true }); } catch { /* in use */ }
}
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'fmo-dev-'));
const dataDir = path.join(sandbox, 'data');

const manager = new Manager({ dataDir, trash: async () => { throw new Error('Deleting is disabled in the preview harness'); } });
manager.credentials = () => ({ username: '', token: '' }); // downloads fail safely

// Redirect mod-list.json to a sandbox copy.
const realModList = path.join(manager.env().modsDir, 'mod-list.json');
const sandboxMods = path.join(sandbox, 'mods');
fs.mkdirSync(sandboxMods, { recursive: true });
if (fs.existsSync(realModList)) fs.copyFileSync(realModList, path.join(sandboxMods, 'mod-list.json'));
manager.mods.backupDir = path.join(sandbox, 'backups');
fs.mkdirSync(manager.mods.backupDir, { recursive: true });
const proto = Object.getPrototypeOf(manager.mods);
manager.mods.readModList = () => proto.readModList.call(manager.mods, sandboxMods);
manager.mods.writeModList = (_dir, mods) => proto.writeModList.call(manager.mods, sandboxMods, mods);
// ...and mod-settings.dat too.
const realSettings = path.join(manager.env().modsDir, 'mod-settings.dat');
if (fs.existsSync(realSettings)) fs.copyFileSync(realSettings, path.join(sandboxMods, 'mod-settings.dat'));
manager.modSettings.file = () => path.join(sandboxMods, 'mod-settings.dat');
manager.modSettings.backupDir = path.join(sandbox, 'settings-backups');

const clients = new Set();
function broadcast(channel, data) {
  const msg = `data: ${JSON.stringify(rewrite({ channel, data }))}\n\n`;
  for (const res of clients) res.write(msg);
}
manager.on('downloads', (d) => broadcast('downloads', d));
manager.on('mods-changed', () => broadcast('mods-changed', manager.modsState()));

// file:///C:/... -> /localfile/C:/... so the browser can load thumbnails/previews.
function rewrite(obj) {
  return JSON.parse(JSON.stringify(obj).replace(/"file:\/\/\/([^"]+)"/g, (_, p) => `"/localfile/${p}"`));
}

const api = {
  env: () => manager.env(),
  getSettings: () => manager.getSettings(),
  setAppearance: (patch = {}) => { manager.settings.update(patch); return manager.getSettings(); }, // UI scale is Electron-only
  appInfo: () => ({ name: 'Factorio Mod Organizer', version: require('../package.json').version, electron: '(preview)', chrome: '(preview)', node: process.versions.node, os: `${os.type()} ${os.release()} (${process.arch})`, dataDir, installDir: path.join(__dirname, '..'), packaged: false, gameVersion: manager.env().gameVersion, modsDir: manager.env().modsDir, savesDir: manager.env().savesDir }),
  copyText: () => true,
  // The preview can't update itself; show the "running from source" state.
  appUpdateState: () => ({ status: 'disabled', current: require('../package.json').version, error: 'Updates only work in the installed app.', releasesUrl: 'https://github.com/SouthAsh1/Factorio-Mod-Organizer/releases' }),
  appUpdateCheck: () => api.appUpdateState(),
  appUpdateDownload: () => api.appUpdateState(),
  appUpdateInstall: () => false,
  setGithubToken: () => { throw new Error('Not available in the preview.'); },
  updateSettings: (p) => manager.updateSettings(p),
  scanMods: async () => { await manager.scanMods(); return manager.modsState(); },
  modsState: () => manager.modsState(),
  setEnabled: (c) => manager.setEnabled(c),
  setPinnedVersion: (n, v) => manager.setPinnedVersion(n, v),
  deleteMod: (n, v) => manager.deleteMod(n, v),
  modChangelog: (n) => manager.modChangelog(n),
  install: (n, o) => manager.install(n, o),
  checkUpdates: () => manager.checkUpdates(),
  applyUpdates: (n) => manager.applyUpdates(n),
  fixDependencies: (n) => manager.fixDependencies(n),
  portalList: (f) => manager.portal.getModList(manager.env().gameVersion, f),
  portalFull: (n) => manager.portal.getFull(n),
  portalThumbs: (n) => manager.portal.getThumbnails(n),
  downloads: () => manager.downloader.snapshot(),
  cancelDownload: (id) => manager.downloader.cancel(id),
  retryDownload: (id) => manager.downloader.retry(id),
  clearDownloads: () => manager.downloader.clearFinished(),
  listCollections: () => manager.listCollections(),
  createCollection: (f) => manager.createCollection(f),
  updateCollection: (id, p) => manager.updateCollection(id, p),
  deleteCollection: (id) => manager.deleteCollection(id),
  duplicateCollection: (id) => manager.duplicateCollection(id),
  collectionFromCurrent: (n) => manager.collectionFromCurrent(n),
  collectionFromSave: (f, o) => manager.collectionFromSave(f, o),
  previewCollection: (id, opts) => manager.previewCollection(id, opts),
  collectionSaveDiff: (id) => manager.collectionSaveDiff(id),
  refreshCollectionFromSave: (id) => manager.refreshCollectionFromSave(id),
  collectionSettings: (id) => manager.collectionSettings(id),
  clearCollectionSettings: (id) => manager.clearCollectionSettings(id),
  applyCollection: (id) => manager.applyCollection(id),
  installCollectionMissing: (id) => manager.installCollectionMissing(id),
  importCollection: () => null,
  exportCollection: () => false,
  listSaves: () => manager.listSaves(),
  parseSave: async (f) => {
    const s = await manager.parseSave(f);
    return { ...s, previewUrl: s.previewFile ? `file:///${s.previewFile.replace(/\\/g, '/')}` : null };
  },
  listBackups: () => manager.mods.listBackups(),
  restoreBackup: async (f) => { manager.mods.restoreBackup(sandboxMods, f); await manager.scanMods(); return manager.modsState(); },
  isGameRunning: () => false,
  launchGame: () => { throw new Error('Launch is disabled in the preview harness'); },
  openPath: () => true,
  showInFolder: () => true,
  openExternal: () => true,
  pickFolder: () => null,
  pickFile: () => null,
};

const SHIM = `
window.api = {
  call: async (method, ...args) => {
    const r = await fetch('/api/' + method, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(args) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error);
    return j.result;
  },
  on: (() => {
    const handlers = {};
    const es = new EventSource('/events');
    es.onmessage = (e) => { const { channel, data } = JSON.parse(e.data); (handlers[channel] || []).forEach((f) => f(data)); };
    return (channel, fn) => { (handlers[channel] = handlers[channel] || []).push(fn); return () => {}; };
  })(),
};`;

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg' };

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  try {
    if (url.pathname === '/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(': hi\n\n');
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    if (url.pathname.startsWith('/api/') && req.method === 'POST') {
      const method = url.pathname.slice(5);
      let body = '';
      for await (const c of req) body += c;
      try {
        if (!api[method]) throw new Error(`Unknown method ${method}`);
        const result = await api[method](...JSON.parse(body || '[]'));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ result: result === undefined ? null : rewrite(result) }));
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: e.message }));
      }
      return;
    }
    if (url.pathname === '/api-shim.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript' });
      res.end(SHIM);
      return;
    }
    if (url.pathname.startsWith('/localfile/')) {
      const p = path.normalize(decodeURIComponent(url.pathname.slice('/localfile/'.length)));
      if (!p.startsWith(path.normalize(dataDir)) && !p.toLowerCase().includes(`${path.sep}mods${path.sep}`)) { res.writeHead(403); res.end(); return; }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(p).toLowerCase()] || 'application/octet-stream' });
      fs.createReadStream(p).on('error', () => res.end()).pipe(res);
      return;
    }
    const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
    const file = path.join(ROOT, rel);
    if (!file.startsWith(ROOT) || !fs.existsSync(file)) { res.writeHead(404); res.end('not found'); return; }
    let content = fs.readFileSync(file);
    if (rel === 'index.html') content = Buffer.from(content.toString().replace('<script type="module" src="app.js">', '<script src="api-shim.js"></script>\n  <script type="module" src="app.js">'));
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(content);
  } catch (e) {
    res.writeHead(500); res.end(e.message);
  }
}).listen(PORT, () => {
  console.log(`Preview harness on http://localhost:${PORT} (sandbox: ${sandbox})`);
  manager.scanMods().then(() => manager.checkUpdates()).catch((e) => console.error(e));
});

// The preview is usually stopped with SIGTERM or by closing its console, not Ctrl+C: clean up on all of them.
const cleanup = () => { try { fs.rmSync(sandbox, { recursive: true, force: true }); } catch { /* files in use */ } };
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(sig, () => { cleanup(); process.exit(0); });
process.on('exit', cleanup);
