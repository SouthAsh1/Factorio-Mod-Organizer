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
  constructor({ app }) {
    super();
    this.app = app;
    this.updater = null;
    this.state = { status: 'idle', current: app.getVersion(), releasesUrl: RELEASES_URL };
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
    autoUpdater.setFeedURL({ provider: 'github', ...REPO });

    autoUpdater.on('checking-for-update', () => this._set({ status: 'checking', error: null }));
    autoUpdater.on('update-available', (info) => this._set({ status: 'available', ...this._info(info) }));
    autoUpdater.on('update-not-available', () => this._set({ status: 'up-to-date', checkedAt: Date.now() }));
    autoUpdater.on('download-progress', (p) => this._set({
      status: 'downloading', progress: { percent: p.percent, transferred: p.transferred, total: p.total, bytesPerSecond: p.bytesPerSecond },
    }));
    autoUpdater.on('update-downloaded', (info) => this._set({ status: 'downloaded', progress: null, ...this._info(info) }));
    autoUpdater.on('error', (e) => this._set({ status: 'error', progress: null, error: friendlyError(e) }));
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
    try { await this.updater.checkForUpdates(); } catch (e) { this._set({ status: 'error', error: friendlyError(e) }); }
    return this.state;
  }

  async download() {
    if (!this.updater || this.state.status !== 'available') return this.state;
    this._set({ status: 'downloading', progress: { percent: 0 } });
    try { await this.updater.downloadUpdate(); } catch (e) { this._set({ status: 'error', progress: null, error: friendlyError(e) }); }
    return this.state;
  }

  /** Close the app, run the installer silently over the current install, and start the new version. */
  install() {
    if (!this.updater || this.state.status !== 'downloaded') return false;
    setImmediate(() => this.updater.quitAndInstall(true, true));
    return true;
  }
}

function friendlyError(e) {
  const msg = String((e && e.message) || e || 'Unknown error');
  if (/latest\.yml|404|Cannot find channel/i.test(msg)) return 'No releases could be read from GitHub. The repository is private or its latest release has no latest.yml.';
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|net::ERR_/i.test(msg)) return 'Could not reach GitHub. Check your internet connection.';
  if (/rate limit/i.test(msg)) return 'GitHub rate limit reached. Try again in a while.';
  return msg.split('\n')[0].slice(0, 300);
}

module.exports = { AppUpdater, notesText, friendlyError, RELEASES_URL };
