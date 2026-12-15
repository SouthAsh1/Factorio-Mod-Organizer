// Embedded mods.factorio.com browser. Download links are intercepted by the main process and
// installed into the mods folder through the API; an "Install" button appears on mod pages.
import { h, icon, call, clear, majorMinor } from '../lib.js';
import { store, installMod } from '../app.js';

const HOME = 'https://mods.factorio.com/';

export class PortalView {
  constructor(container) {
    this.container = container;
    this.currentUrl = HOME;
    this.webview = null;
    this.build();
    store.on('mods', () => this.renderInstall());
    store.on('downloads', () => this.renderInstall());
  }

  build() {
    this.backBtn = h('button.btn.ghost.icon', { title: 'Back', on: { click: () => this.webview && this.webview.canGoBack() && this.webview.goBack() } }, icon('left'));
    this.fwdBtn = h('button.btn.ghost.icon', { title: 'Forward', on: { click: () => this.webview && this.webview.canGoForward() && this.webview.goForward() } }, icon('right'));
    this.reloadBtn = h('button.btn.ghost.icon', { title: 'Reload', on: { click: () => this.webview && this.webview.reload() } }, icon('refresh'));
    const homeBtn = h('button.btn.ghost.icon', { title: 'Home', on: { click: () => this.go(this.homeUrl()) } }, icon('home'));
    this.urlBox = h('div.url-box', HOME);
    this.installSlot = h('div.btn-row');
    const extBtn = h('button.btn.ghost.icon', { title: 'Open in your browser', on: { click: () => call('openExternal', this.currentUrl) } }, icon('external'));
    const toolbar = h('div.web-toolbar', this.backBtn, this.fwdBtn, this.reloadBtn, homeBtn, this.urlBox, this.installSlot, extBtn);
    const hint = h('div.web-hint', 'Download buttons on the site install straight into your mods folder (with dependencies) using your Factorio account.');
    this.wrap = h('div.web-wrap');
    this.container.append(toolbar, hint, this.wrap);
  }

  homeUrl() {
    const gv = store.env && store.env.gameVersion;
    return gv ? `${HOME}?version=${majorMinor(gv)}` : HOME;
  }

  ensureWebview(url) {
    if (this.webview) return;
    if (!('WebView' in window) && !customElements.get('webview') && !navigator.userAgent.includes('Electron')) {
      this.wrap.style.background = 'var(--bg)';
      this.wrap.append(h('div.empty', icon('globe', 32), h('h3', 'Embedded browser unavailable'),
        h('p', 'Open the mod portal in your browser instead.'),
        h('button.btn.primary', { on: { click: () => call('openExternal', HOME) } }, 'Open mods.factorio.com')));
      return;
    }
    const wv = document.createElement('webview');
    wv.setAttribute('partition', 'persist:modportal');
    wv.setAttribute('src', url);
    wv.setAttribute('allowpopups', '');
    const onNav = (e) => { if (e.url) this.setUrl(e.url); };
    wv.addEventListener('did-navigate', onNav);
    wv.addEventListener('did-navigate-in-page', (e) => { if (e.isMainFrame !== false) onNav(e); });
    wv.addEventListener('did-start-loading', () => clear(this.reloadBtn).append(icon('refresh', 16, 'spin')));
    wv.addEventListener('did-stop-loading', () => { clear(this.reloadBtn).append(icon('refresh', 16)); this.updateNav(); });
    this.wrap.append(wv);
    this.webview = wv;
  }

  show(url) {
    const target = typeof url === 'string' ? url : null;
    if (!this.webview) {
      this.ensureWebview(target || this.homeUrl());
      if (target) this.setUrl(target);
    } else if (target) this.go(target);
  }

  go(url) {
    if (!this.webview) return this.ensureWebview(url);
    this.webview.loadURL(url);
    this.setUrl(url);
  }

  setUrl(url) {
    this.currentUrl = url;
    this.urlBox.textContent = url;
    this.updateNav();
    this.renderInstall();
  }

  updateNav() {
    if (!this.webview) return;
    try {
      this.backBtn.disabled = !this.webview.canGoBack();
      this.fwdBtn.disabled = !this.webview.canGoForward();
    } catch { /* webview not ready yet */ }
  }

  renderInstall() {
    clear(this.installSlot);
    const m = this.currentUrl.match(/^https:\/\/mods\.factorio\.com\/mod\/([^/?#]+)/);
    if (!m) return;
    const name = decodeURIComponent(m[1]);
    const inst = store.modByName(name);
    const upd = store.mods.updates[name];
    const busy = store.downloads.some((d) => d.name === name && ['queued', 'downloading', 'verifying'].includes(d.status));
    if (busy) this.installSlot.append(h('button.btn.sm', { disabled: true }, icon('refresh', 13, 'spin'), 'Downloading…'));
    else if (upd) this.installSlot.append(h('button.btn.sm.green', { on: { click: () => call('applyUpdates', [name]) } }, icon('up', 13), `Update to ${upd.latest}`));
    else if (inst && inst.versions.length) this.installSlot.append(h('span.badge.green', icon('check', 11), `Installed ${inst.versions[0].version}`));
    else this.installSlot.append(h('button.btn.sm.primary', { on: { click: () => installMod(name) } }, icon('download', 13), 'Install this mod'));
  }
}
