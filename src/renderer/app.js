// App shell: shared state, navigation, sidebar footer, global events.
import { h, icon, call, toast, errorToast, clear } from './lib.js';
import { ModsView } from './views/mods.js';
import { BrowseView } from './views/browse.js';
import { PortalView } from './views/portal.js';
import { CollectionsView } from './views/collections.js';
import { SavesView } from './views/saves.js';
import { DownloadsView } from './views/downloads.js';
import { SettingsView } from './views/settings.js';
import { applyTheme } from './theme.js';

// ------------------------------------------------------------------ store
const listeners = new Map();
export const store = {
  env: null,
  mods: { mods: [], updates: {}, errors: [], updateCheck: { status: 'idle' } },
  downloads: [],
  gameRunning: false,
  set(key, value) {
    this[key] = value;
    for (const fn of listeners.get(key) || []) fn(value);
  },
  on(key, fn) {
    if (!listeners.has(key)) listeners.set(key, new Set());
    listeners.get(key).add(fn);
    return () => listeners.get(key).delete(fn);
  },
  modByName(name) { return this.mods.mods.find((m) => m.name === name); },
};

export async function refreshMods() {
  store.set('mods', await call('scanMods'));
}

export async function refreshEnv() {
  store.set('env', await call('env'));
}

// ------------------------------------------------------------------ install helpers used by several views
export async function installMod(name, opts = {}) {
  try {
    const r = await call('install', name, opts);
    if (r.queued.length) badgeDownloads();
    return r;
  } catch (e) { errorToast(e); return null; }
}

// ------------------------------------------------------------------ navigation
const views = [
  { id: 'mods', label: 'Installed', icon: 'box', View: ModsView },
  { id: 'browse', label: 'Browse Mods', icon: 'compass', View: BrowseView },
  { id: 'portal', label: 'Mod Portal', icon: 'globe', View: PortalView },
  '-',
  { id: 'collections', label: 'Collections', icon: 'layers', View: CollectionsView },
  { id: 'saves', label: 'Saves', icon: 'save', View: SavesView },
  '-',
  { id: 'downloads', label: 'Downloads', icon: 'download', View: DownloadsView },
  { id: 'settings', label: 'Settings', icon: 'settings', View: SettingsView },
];

const instances = {};
const navButtons = {};
let current = null;

export function navigate(id, arg) {
  const def = views.find((v) => v.id === id);
  if (!def) return;
  if (!instances[id]) {
    const container = h('section.view', { 'data-view': id });
    document.getElementById('view').append(container);
    instances[id] = new def.View(container);
  }
  if (current && current !== id) {
    instances[current].container.classList.remove('active');
    if (instances[current].hide) instances[current].hide();
    navButtons[current].classList.remove('active');
  }
  current = id;
  instances[id].container.classList.add('active');
  navButtons[id].classList.add('active');
  if (instances[id].show) instances[id].show(arg);
}

function buildNav() {
  const nav = document.getElementById('nav');
  for (const v of views) {
    if (v === '-') { nav.append(h('div.nav-sep')); continue; }
    const badge = h('span.badge', { style: { display: 'none' } });
    const btn = h('button.nav-btn', { on: { click: () => navigate(v.id) } }, icon(v.icon, 17), h('span', v.label), badge);
    btn._badge = badge;
    navButtons[v.id] = btn;
    nav.append(btn);
  }
}

function setBadge(id, text, kind = '') {
  const b = navButtons[id]._badge;
  b.className = `badge ${kind}`;
  b.textContent = text;
  b.style.display = text ? '' : 'none';
}

function badgeDownloads() {
  const active = store.downloads.filter((d) => ['queued', 'downloading', 'verifying'].includes(d.status)).length;
  const failed = store.downloads.filter((d) => d.status === 'error').length;
  setBadge('downloads', active ? String(active) : failed ? `${failed} failed` : '', active ? 'accent' : failed ? 'red' : '');
}

function renderFooter() {
  const env = store.env;
  const info = document.getElementById('game-info');
  clear(info);
  if (env) {
    info.append(
      h('div', 'Factorio ', h('strong', env.gameVersion), h('span.faint', ` · ${env.versionSource}`)),
      h('div', env.hasToken ? h('span', icon('user', 12), ' ', env.username || 'signed in') : h('span', { style: { color: 'var(--yellow)' } }, 'No mod portal login')),
    );
  }
  const launch = document.getElementById('launch-btn');
  clear(launch);
  if (store.gameRunning) {
    launch.disabled = true;
    launch.append(icon('zap', 15), 'Factorio is running');
  } else {
    launch.disabled = false;
    launch.append(icon('play', 15), 'Launch Factorio');
  }
}

async function pollGame() {
  try {
    const running = await call('isGameRunning');
    if (running !== store.gameRunning) store.set('gameRunning', running);
  } catch { /* ignore */ }
}

// ------------------------------------------------------------------ boot
async function boot() {
  try { applyTheme((await call('getSettings')).theme); } catch { /* defaults from styles.css */ }
  buildNav();
  document.getElementById('launch-btn').addEventListener('click', async () => {
    try { await call('launchGame'); toast('Launching Factorio…', 'success'); setTimeout(pollGame, 4000); } catch (e) { errorToast(e); }
  });

  store.on('env', renderFooter);
  store.on('gameRunning', renderFooter);
  store.on('mods', (s) => {
    const n = Object.keys(s.updates || {}).length;
    setBadge('mods', n ? `${n}` : '', n ? 'accent' : '');
  });
  store.on('downloads', badgeDownloads);

  window.api.on('mods-changed', (s) => store.set('mods', s));
  window.api.on('downloads', (d) => store.set('downloads', d));
  window.api.on('toast', ({ message, kind }) => toast(message, kind));
  // App self-update: a dot on Settings while a new version waits.
  store.on('appUpdate', (st) => {
    const ready = st && ['available', 'downloading', 'downloaded'].includes(st.status);
    setBadge('settings', ready ? (st.status === 'downloaded' ? 'Ready' : 'New') : '', ready ? 'accent' : '');
  });
  window.api.on('app-update', (st) => store.set('appUpdate', st));
  call('appUpdateState').then((st) => store.set('appUpdate', st)).catch(() => {});

  await refreshEnv();
  store.set('downloads', await call('downloads'));
  store.set('mods', await call('modsState'));
  navigate('mods');
  refreshMods().catch(errorToast);
  pollGame();
  setInterval(pollGame, 10000);
}

boot().catch((e) => {
  document.getElementById('view').append(h('div.empty', h('h3', 'Failed to start'), h('p', e.message)));
});
