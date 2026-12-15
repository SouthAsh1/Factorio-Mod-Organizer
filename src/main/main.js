'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell, session, clipboard, screen, safeStorage } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn, execFile } = require('child_process');
const { pathToFileURL } = require('url');
const { Manager } = require('./manager');

// Only show fatal Chromium-internal log lines in the terminal (network probes etc. are noise).
app.commandLine.appendSwitch('log-level', '3');

const PORTAL_ORIGIN = 'https://mods.factorio.com';
const PORTAL_PARTITION = 'persist:modportal';

let win = null;
let manager = null;
let updater = null; // app self-update (updater.js)

function send(channel, data) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, data);
}

function encryptSecret(text) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows could not encrypt the token, so it was not saved.');
  return safeStorage.encryptString(text).toString('base64');
}

function decryptSecret(stored) {
  if (!stored) return null;
  try { return safeStorage.decryptString(Buffer.from(stored, 'base64')); } catch { return null; }
}

function toast(message, kind = 'info') {
  send('toast', { message, kind });
}

function isGameRunning() {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve(false);
    execFile('tasklist', ['/FI', 'IMAGENAME eq factorio.exe', '/NH'], { windowsHide: true }, (err, stdout) => {
      resolve(!err && /factorio\.exe/i.test(stdout || ''));
    });
  });
}

/** Called when the user clicks a download link inside the embedded mod portal. */
async function installFromPortalLink(name, downloadPath) {
  try {
    const full = await manager.portal.getFull(name);
    const release = (full.releases || []).find((r) => r.download_url === downloadPath);
    const report = await manager.install(name, release ? { version: release.version } : {});
    reportInstall(report);
  } catch (e) {
    toast(`Could not install ${name}: ${e.message}`, 'error');
  }
}

function reportInstall(report) {
  if (report.queued.length) toast(`Downloading ${report.queued.map((q) => `${q.title || q.name} ${q.version}`).join(', ')}`, 'info');
  else if (report.skipped.length && !report.errors.length) toast(`${report.skipped.map((s) => s.name).join(', ')} already installed (enabled)`, 'info');
  for (const e of report.errors) toast(`${e.name}: ${e.error}`, 'error');
}

const api = {
  env: () => manager.env(),
  getSettings: () => manager.getSettings(),
  /** Appearance (colors, UI scale): saved without rescanning mods, applied immediately. */
  setAppearance: (patch = {}) => {
    const clean = {};
    if ('theme' in patch) {
      const t = patch.theme || {};
      clean.theme = (t.accent || t.background)
        ? { accent: String(t.accent || '').slice(0, 9), background: String(t.background || '').slice(0, 9) } : null;
    }
    if ('uiScale' in patch) clean.uiScale = clampScale(patch.uiScale);
    manager.settings.update(clean);
    if ('uiScale' in clean) applyZoom();
    return manager.getSettings();
  },
  appInfo: () => {
    const env = manager.env();
    return {
      name: app.getName(),
      version: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      os: `${os.type()} ${os.release()} (${process.arch})`,
      dataDir: app.getPath('userData'),
      installDir: path.dirname(app.getPath('exe')),
      packaged: app.isPackaged,
      gameVersion: env.gameVersion,
      modsDir: env.modsDir,
      savesDir: env.savesDir,
    };
  },
  copyText: (text) => { clipboard.writeText(String(text)); return true; },
  updateSettings: async (patch) => {
    const s = manager.updateSettings(patch);
    await manager.scanMods().catch(() => {});
    manager.watchMods(); // the mods folder may have changed
    return s;
  },

  scanMods: async () => { await manager.scanMods(); return manager.modsState(); },
  modsState: () => manager.modsState(),
  setEnabled: (changes) => manager.setEnabled(changes),
  setPinnedVersion: (name, version) => manager.setPinnedVersion(name, version),
  deleteMod: (name, version) => manager.deleteMod(name, version),
  modChangelog: (name) => manager.modChangelog(name),
  install: async (name, opts) => { const r = await manager.install(name, opts); reportInstall(r); return r; },
  checkUpdates: () => manager.checkUpdates(),
  applyUpdates: async (names) => { const r = await manager.applyUpdates(names); reportInstall(r); return r; },
  fixDependencies: async (name) => { const r = await manager.fixDependencies(name); reportInstall(r); return r; },

  portalList: (force) => manager.portal.getModList(manager.env().gameVersion, force),
  portalFull: (name) => manager.portal.getFull(name),
  portalThumbs: (names) => manager.portal.getThumbnails(names),

  downloads: () => manager.downloader.snapshot(),
  cancelDownload: (id) => manager.downloader.cancel(id),
  retryDownload: (id) => manager.downloader.retry(id),
  clearDownloads: () => manager.downloader.clearFinished(),

  listCollections: () => manager.listCollections(),
  createCollection: (fields) => manager.createCollection(fields),
  updateCollection: (id, patch) => manager.updateCollection(id, patch),
  deleteCollection: (id) => manager.deleteCollection(id),
  duplicateCollection: (id) => manager.duplicateCollection(id),
  collectionFromCurrent: (name) => manager.collectionFromCurrent(name),
  collectionFromSave: (file, opts) => manager.collectionFromSave(file, opts),
  previewCollection: (id, opts) => manager.previewCollection(id, opts),
  collectionSaveDiff: (id) => manager.collectionSaveDiff(id),
  refreshCollectionFromSave: (id) => manager.refreshCollectionFromSave(id),
  collectionSettings: (id) => manager.collectionSettings(id),
  clearCollectionSettings: (id) => manager.clearCollectionSettings(id),
  applyCollection: (id) => manager.applyCollection(id),
  installCollectionMissing: async (id) => { const r = await manager.installCollectionMissing(id); reportInstall(r); return r; },
  importCollection: async () => {
    const r = await dialog.showOpenDialog(win, {
      title: 'Import collection',
      filters: [{ name: 'Collection, mod-list.json or save', extensions: ['json', 'zip'] }],
      properties: ['openFile'],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    return manager.importCollection(r.filePaths[0]);
  },
  exportCollection: async (id) => {
    const c = manager.collections.get(id);
    const r = await dialog.showSaveDialog(win, {
      title: 'Export collection',
      defaultPath: `${c.name.replace(/[<>:"/\\|?*]/g, '_')}.json`,
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (r.canceled || !r.filePath) return false;
    manager.exportCollection(id, r.filePath);
    return true;
  },

  listSaves: () => manager.listSaves(),
  parseSave: async (file) => {
    const s = await manager.parseSave(file);
    return { ...s, previewUrl: s.previewFile ? pathToFileURL(s.previewFile).href : null };
  },

  listBackups: () => manager.mods.listBackups(),
  restoreBackup: async (file) => {
    manager.mods.restoreBackup(manager.env().modsDir, file);
    await manager.scanMods();
    return manager.modsState();
  },

  isGameRunning: () => isGameRunning(),
  launchGame: async () => {
    const exe = manager.env().factorioExe;
    if (exe && fs.existsSync(exe)) {
      spawn(exe, [], { detached: true, stdio: 'ignore', cwd: path.dirname(exe) }).unref();
    } else {
      await shell.openExternal('steam://rungameid/427520');
    }
    return true;
  },
  // App updates from GitHub releases.
  appUpdateState: () => updater.getState(),
  appUpdateCheck: () => updater.check(),
  appUpdateDownload: () => updater.download(),
  appUpdateInstall: () => updater.install(),
  /** GitHub token for the private repository: checked, then stored encrypted (Windows DPAPI), never sent to the UI. */
  setGithubToken: async (token) => {
    const t = String(token || '').trim();
    if (!t) {
      manager.settings.update({ githubToken: null });
      updater.setToken(null);
      return updater.getState();
    }
    const { checkToken } = require('./updater');
    await checkToken(t);
    manager.settings.update({ githubToken: encryptSecret(t) });
    updater.setToken(t);
    return updater.check();
  },
  openPath: (p) => shell.openPath(p),
  showInFolder: (p) => shell.showItemInFolder(p),
  openExternal: (url) => {
    if (!/^https?:\/\//i.test(url)) throw new Error('Only web links can be opened');
    return shell.openExternal(url);
  },
  pickFolder: async (defaultPath) => {
    const r = await dialog.showOpenDialog(win, { defaultPath, properties: ['openDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  },
  pickFile: async (defaultPath, filters) => {
    const r = await dialog.showOpenDialog(win, { defaultPath, filters, properties: ['openFile'] });
    return r.canceled ? null : r.filePaths[0];
  },
};

ipcMain.handle('api', async (_e, method, ...args) => {
  const fn = api[method];
  if (!fn) throw new Error(`Unknown method ${method}`);
  return fn(...args);
});

function clampScale(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(Math.min(1.75, Math.max(0.7, n)) * 100) / 100 : 1;
}

/** UI scale from Settings > Appearance (Chromium page zoom of the app window, not the portal webview). */
function applyZoom() {
  if (win && !win.isDestroyed()) win.webContents.setZoomFactor(clampScale(manager.settings.get('uiScale') || 1));
}

function setupPortalSession() {
  const ses = session.fromPartition(PORTAL_PARTITION);
  // If the user is logged in on the website itself, its own download button produces a real file
  // download: save it straight into the mods folder and enable it.
  ses.on('will-download', (_e, item) => {
    const fileName = item.getFilename();
    if (!/\.zip$/i.test(fileName)) return;
    const modsDir = manager.env().modsDir;
    item.setSavePath(path.join(modsDir, fileName));
    toast(`Downloading ${fileName} from the mod portal…`);
    item.once('done', async (_ev, state) => {
      if (state !== 'completed') { toast(`Download of ${fileName} ${state}`, 'error'); return; }
      const m = fileName.match(/^(.+)_\d+\.\d+\.\d+\.zip$/i);
      if (m) manager.mods.updateModList(modsDir, [{ name: m[1], enabled: true }]);
      await manager.scanMods().catch(() => {});
      toast(`Installed ${fileName}`, 'success');
    });
  });
}

app.on('web-contents-created', (_e, contents) => {
  if (contents.getType() !== 'webview') return;
  // The portal site probes WebRTC (STUN) for bot detection; the mod browser has no use for it,
  // and blocking it stops the "Failed to resolve address for stun..." spam and IP leakage.
  contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
  contents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(PORTAL_ORIGIN)) contents.loadURL(url);
    else if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (e, url) => {
    const m = url.match(/^https:\/\/mods\.factorio\.com\/download\/([^/?#]+)\/([^/?#]+)/);
    if (m && manager.credentials().token) {
      e.preventDefault();
      installFromPortalLink(decodeURIComponent(m[1]), `/download/${m[1]}/${m[2]}`);
    }
  });
});

function createWindow() {
  // Reopen at the size and place it was closed at (see windowstate.js).
  const { windowOptions, windowStateOf } = require('./windowstate');
  const primary = screen.getPrimaryDisplay();
  const displays = [primary, ...screen.getAllDisplays().filter((d) => d.id !== primary.id)].map((d) => d.workArea);
  const { options: bounds, maximized } = windowOptions(manager.settings.get('windowState'), displays);
  win = new BrowserWindow({
    ...bounds,
    show: false,
    minWidth: 1024,
    minHeight: 640,
    backgroundColor: '#17181b',
    title: 'Factorio Mod Organizer',
    autoHideMenuBar: true,
    icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true,
    },
  });

  // Lock down the embedded portal browser.
  win.webContents.on('will-attach-webview', (e, webPreferences, params) => {
    delete webPreferences.preload;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    if (!String(params.src || '').startsWith(PORTAL_ORIGIN)) e.preventDefault();
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());

  if (maximized) win.maximize();
  win.once('ready-to-show', () => win.show());

  let saveTimer = null;
  const saveWindowState = () => {
    clearTimeout(saveTimer);
    if (!win || win.isDestroyed() || win.isMinimized()) return;
    manager.settings.update({ windowState: windowStateOf({ normalBounds: win.getNormalBounds(), maximized: win.isMaximized(), fullScreen: win.isFullScreen() }) });
  };
  const saveSoon = () => { clearTimeout(saveTimer); saveTimer = setTimeout(saveWindowState, 500); };
  for (const ev of ['resize', 'move', 'maximize', 'unmaximize']) win.on(ev, saveSoon);
  win.on('close', saveWindowState);

  win.webContents.on('did-finish-load', applyZoom);
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
}

app.whenReady().then(async () => {
  manager = new Manager({ dataDir: app.getPath('userData'), trash: (f) => shell.trashItem(f) });
  manager.on('downloads', (items) => send('downloads', items));
  let pending = null;
  manager.on('mods-changed', () => {
    if (pending) return;
    pending = setTimeout(() => { pending = null; send('mods-changed', manager.modsState()); }, 100);
  });
  // Changes made in Factorio's own Mods menu (or by anything else) show up live.
  manager.on('external-change', ({ enabled, disabled }) => {
    const list = (names) => (names.length > 4 ? `${names.slice(0, 4).join(', ')} and ${names.length - 4} more` : names.join(', '));
    const parts = [];
    if (enabled.length) parts.push(`enabled ${list(enabled)}`);
    if (disabled.length) parts.push(`disabled ${list(disabled)}`);
    toast(`Factorio updated mod-list.json: ${parts.join('; ')}`, 'info');
  });
  manager.watchMods();
  setupPortalSession();

  const { AppUpdater } = require('./updater');
  updater = new AppUpdater({ app, token: decryptSecret(manager.settings.get('githubToken')) });
  let announced = null;
  updater.on('state', (st) => {
    send('app-update', st);
    if (st.status === 'available' && announced !== st.version) {
      announced = st.version;
      toast(`Factorio Mod Organizer ${st.version} is available. Open Settings > App updates to install it.`, 'info');
    }
  });
  createWindow();
  if (manager.settings.get('autoCheckAppUpdates') !== false) setTimeout(() => updater.check(), 8000);

  manager.scanMods()
    .then(() => { if (manager.settings.get('autoCheckUpdates') !== false) return manager.checkUpdates(); })
    .catch((e) => toast(`Startup scan failed: ${e.message}`, 'error'));
});

app.on('window-all-closed', () => app.quit());
