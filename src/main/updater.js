'use strict';
// App self-update from the GitHub releases of SouthAsh1/Factorio-Mod-Organizer (electron-updater).
// The release must carry the installer, its .blockmap and latest.yml (electron-builder makes all
// three; `npm run release` uploads them). Nothing downloads until the user asks for it.

const { EventEmitter } = require('events');

const REPO = { owner: 'SouthAsh1', repo: 'Factorio-Mod-Organizer' };
const RELEASES_URL = `https://github.com/${REPO.owner}/${REPO.repo}/releases`;

/** GitHub gives release notes as HTML (or a list of them): keep readable plain text. */
function notesText(notes) {
  const list = Array.isArray(notes) ? notes.map((n) => n.note || '') : [notes || ''];
  return list.join('\n\n')
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\s*li[^>]*>/gi, '\n• ')
    .replace(/<\/\s*(p|div|h\d|ul|ol|pre)\s*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

class AppUpdater extends EventEmitter {
  constructor({ app, token = null }) {
    super();
    this.app = app;
    this.token = token || null;
    this.updater = null;
    this.state = { status: 'idle', current: app.getVersion(), releasesUrl: RELEASES_URL, hasToken: Boolean(this.token) };
    if (!app.isPackaged) {
      // Running from source (npm start): there is no installer to update.
      this.state = { ...this.state, status: 'disabled', error: 'Updates only work in the installed app.' };
      return;
    }
    const { autoUpdater } = require('electron-updater');
    this.updater = autoUpdater;
    autoUpdater.autoDownload = false;          // ask first
    autoUpdater.autoInstallOnAppQuit = true;   // a downloaded update installs when the app closes
    autoUpdater.allowPrerelease = false;
    autoUpdater.logger = null;
    this._feed();

    autoUpdater.on('checking-for-update', () => this._set({ status: 'checking', error: null }));
    autoUpdater.on('update-available', (info) => this._set({ status: 'available', ...this._info(info) }));
    autoUpdater.on('update-not-available', () => this._set({ status: 'up-to-date', checkedAt: Date.now() }));
    autoUpdater.on('download-progress', (p) => this._set({
      status: 'downloading', progress: { percent: p.percent, transferred: p.transferred, total: p.total, bytesPerSecond: p.bytesPerSecond },
    }));
    autoUpdater.on('update-downloaded', (info) => this._set({ status: 'downloaded', progress: null, ...this._info(info) }));
    autoUpdater.on('error', (e) => this._set({ status: 'error', progress: null, error: friendlyError(e, this.token) }));
  }

  /** The repository is private: with a token electron-updater reads releases through the GitHub API. */
  _feed() {
    this.updater.setFeedURL({ provider: 'github', ...REPO, ...(this.token ? { private: true, token: this.token } : {}) });
  }

  setToken(token) {
    this.token = token || null;
    if (this.updater) this._feed();
    this._set({ hasToken: Boolean(this.token), status: this.updater ? 'idle' : this.state.status, error: this.updater ? null : this.state.error });
  }

  _info(info) {
    return { version: info.version, releaseDate: info.releaseDate || null, notes: notesText(info.releaseNotes), checkedAt: Date.now() };
  }

  _set(patch) {
    this.state = { ...this.state, ...patch };
    this.emit('state', this.state);
  }

  getState() { return this.state; }

  async check() {
    if (!this.updater) return this.state;
    if (['checking', 'downloading'].includes(this.state.status)) return this.state;
    try { await this.updater.checkForUpdates(); } catch (e) { this._set({ status: 'error', error: friendlyError(e, this.token) }); }
    return this.state;
  }

  async download() {
    if (!this.updater || this.state.status !== 'available') return this.state;
    this._set({ status: 'downloading', progress: { percent: 0 } });
    try { await this.updater.downloadUpdate(); } catch (e) { this._set({ status: 'error', progress: null, error: friendlyError(e, this.token) }); }
    return this.state;
  }

  /** Close the app, run the installer silently over the current install, and start the new version. */
  install() {
    if (!this.updater || this.state.status !== 'downloaded') return false;
    setImmediate(() => this.updater.quitAndInstall(true, true));
    return true;
  }
}

function friendlyError(e, token) {
  const msg = String((e && e.message) || e || 'Unknown error');
  if (/\b401\b|Bad credentials/i.test(msg)) return 'GitHub rejected the access token. Check that it has not expired, then save it again.';
  if (!token && /\b404\b|latest\.yml|Cannot find channel|Unable to find latest version/i.test(msg)) return 'The repository is private, so GitHub hides its releases. Add a GitHub access token below.';
  if (token && /\b404\b/.test(msg) && !/latest\.yml/i.test(msg)) return 'GitHub says the repository was not found. Check that the token can read SouthAsh1/Factorio-Mod-Organizer.';
  if (/latest\.yml|404|Cannot find channel/i.test(msg)) return 'No update information was found on GitHub yet (the latest release has no latest.yml).';
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|net::ERR_/i.test(msg)) return 'Could not reach GitHub. Check your internet connection.';
  if (/rate limit/i.test(msg)) return 'GitHub rate limit reached. Try again in a while.';
  return msg.split('\n')[0].slice(0, 300);
}

/** Check a token can read the repository before saving it. */
async function checkToken(token) {
  let r;
  try {
    r = await fetch(`https://api.github.com/repos/${REPO.owner}/${REPO.repo}/releases/latest`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'factorio-mod-organizer' },
    });
  } catch { throw new Error('Could not reach GitHub. Check your internet connection.'); }
  if (r.status === 401) throw new Error('GitHub rejected this token (wrong or expired).');
  if (r.status === 404) {
    const repo = await fetch(`https://api.github.com/repos/${REPO.owner}/${REPO.repo}`, { headers: { Authorization: `Bearer ${token}`, 'User-Agent': 'factorio-mod-organizer' } }).catch(() => null);
    if (!repo || !repo.ok) throw new Error('This token cannot see SouthAsh1/Factorio-Mod-Organizer. Give it read access to that repository.');
    return { latest: null };
  }
  if (!r.ok) throw new Error(`GitHub answered ${r.status}.`);
  const rel = await r.json();
  return { latest: String(rel.tag_name || '').replace(/^v/, '') || null };
}

module.exports = { AppUpdater, notesText, friendlyError, checkToken, RELEASES_URL };
