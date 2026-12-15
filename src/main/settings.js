'use strict';
// Persistent app settings + Factorio path / version detection.
// Pure Node (no Electron imports) so it can be unit-tested.

const fs = require('fs');
const path = require('path');
const os = require('os');

// Mods shipped with the game (not in the mods folder, not on the portal). Extended at runtime with
// whatever the game install's data folder contains.
const BUILTIN_MODS = new Set(['base', 'core', 'space-age', 'quality', 'elevated-rails', 'recycler']);

function addBuiltinsFromInstall(factorioExe) {
  const dataDir = path.join(path.dirname(factorioExe), '..', '..', 'data');
  try {
    for (const d of fs.readdirSync(dataDir, { withFileTypes: true })) {
      if (d.isDirectory() && fs.existsSync(path.join(dataDir, d.name, 'info.json'))) BUILTIN_MODS.add(d.name);
    }
  } catch { /* install not found */ }
}

class Settings {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.file = path.join(dataDir, 'settings.json');
    fs.mkdirSync(dataDir, { recursive: true });
    this.values = {
      factorioDataDir: '',   // e.g. %APPDATA%\Factorio
      modsDir: '',           // e.g. %APPDATA%\Factorio\mods
      savesDir: '',
      factorioExe: '',
      gameVersion: '',       // override; empty = auto-detect
      username: '',          // mod portal credentials (empty = read player-data.json)
      token: '',
      keepOldVersions: false,
      installDependencies: true,
      autoCheckUpdates: true,
      autoCheckAppUpdates: true, // check GitHub for a new version of this app at startup
      githubToken: null,         // encrypted (safeStorage) token for the private GitHub repository
      theme: null,           // { accent, background } hex colors; null = default (Factorio orange)
      uiScale: 1,            // app window zoom (0.7 - 1.75)
      windowState: null,     // { x, y, width, height, maximized } of the main window when last closed
      ...this._load(),
    };
  }

  _load() {
    try { return JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { return {}; }
  }

  save() {
    fs.writeFileSync(this.file, JSON.stringify(this.values, null, 2));
  }

  get(key) { return this.values[key]; }

  update(patch) {
    Object.assign(this.values, patch);
    this.save();
    return this.values;
  }
}

function defaultFactorioDataDir() {
  const candidates = [];
  if (process.platform === 'win32') {
    candidates.push(path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Factorio'));
  } else if (process.platform === 'darwin') {
    candidates.push(path.join(os.homedir(), 'Library', 'Application Support', 'factorio'));
  } else {
    candidates.push(path.join(os.homedir(), '.factorio'));
  }
  return candidates.find((c) => fs.existsSync(c)) || candidates[0];
}

function defaultFactorioExe() {
  const candidates = [
    'C:\\Program Files (x86)\\Steam\\steamapps\\common\\Factorio\\bin\\x64\\factorio.exe',
    'C:\\Program Files\\Steam\\steamapps\\common\\Factorio\\bin\\x64\\factorio.exe',
    'C:\\Program Files\\Factorio\\bin\\x64\\factorio.exe',
    'D:\\SteamLibrary\\steamapps\\common\\Factorio\\bin\\x64\\factorio.exe',
    'E:\\SteamLibrary\\steamapps\\common\\Factorio\\bin\\x64\\factorio.exe',
  ];
  // Look through Steam's library folders too.
  for (const steamRoot of ['C:\\Program Files (x86)\\Steam', 'C:\\Program Files\\Steam']) {
    const vdf = path.join(steamRoot, 'steamapps', 'libraryfolders.vdf');
    try {
      const text = fs.readFileSync(vdf, 'utf8');
      for (const m of text.matchAll(/"path"\s+"([^"]+)"/g)) {
        const lib = m[1].replace(/\\\\/g, '\\');
        candidates.push(path.join(lib, 'steamapps', 'common', 'Factorio', 'bin', 'x64', 'factorio.exe'));
      }
    } catch { /* no steam */ }
  }
  return candidates.find((c) => fs.existsSync(c)) || '';
}

function readPlayerData(factorioDataDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(factorioDataDir, 'player-data.json'), 'utf8'));
  } catch {
    return null;
  }
}

/** Resolve effective paths, credentials and game version from settings + auto-detection. */
function resolveEnvironment(settings) {
  const v = settings.values;
  const factorioDataDir = v.factorioDataDir || defaultFactorioDataDir();
  const modsDir = v.modsDir || path.join(factorioDataDir, 'mods');
  const savesDir = v.savesDir || path.join(factorioDataDir, 'saves');
  const factorioExe = v.factorioExe || defaultFactorioExe();
  const playerData = readPlayerData(factorioDataDir);

  let detectedVersion = '';
  let versionSource = '';
  if (factorioExe) {
    addBuiltinsFromInstall(factorioExe);
    // <install>/bin/x64/factorio.exe -> <install>/data/base/info.json
    const info = path.join(path.dirname(factorioExe), '..', '..', 'data', 'base', 'info.json');
    try {
      detectedVersion = JSON.parse(fs.readFileSync(info, 'utf8')).version || '';
      if (detectedVersion) versionSource = 'game install';
    } catch { /* ignore */ }
  }
  if (!detectedVersion && playerData && playerData['last-played-version']) {
    detectedVersion = playerData['last-played-version'].game_version || '';
    if (detectedVersion) versionSource = 'last played';
  }

  const gameVersion = v.gameVersion || detectedVersion || '2.0.0';
  const username = v.username || (playerData && playerData['service-username']) || '';
  const token = v.token || (playerData && playerData['service-token']) || '';

  return {
    factorioDataDir,
    modsDir,
    savesDir,
    factorioExe,
    gameVersion,
    detectedVersion,
    versionSource: v.gameVersion ? 'manual' : versionSource || 'default',
    username,
    hasToken: Boolean(token),
    credentialsSource: v.token ? 'settings' : token ? 'player-data.json' : 'none',
    // token deliberately returned only to main-process callers via getCredentials
    _token: token,
  };
}

module.exports = { Settings, resolveEnvironment, BUILTIN_MODS, readPlayerData };
