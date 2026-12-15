// Settings: Factorio paths, game version, mod portal account, behaviour, mod-list.json backups.
import { h, icon, call, clear, toast, errorToast, fmtDate, fmtSize, fmtAgo, confirmDialog, debounce } from '../lib.js';
import { store, refreshEnv, refreshMods } from '../app.js';
import { THEME_DEFAULTS, ACCENT_PRESETS, BACKGROUND_PRESETS, applyTheme, normalizeHex, clampBackground } from '../theme.js';

export class SettingsView {
  constructor(container) {
    this.container = container;
    this.body = h('div.view-body');
    container.append(h('div.view-header', h('div', h('h1', 'Settings'), h('div.sub', 'Leave a field empty to use the auto-detected value shown in grey.'))), this.body);
  }

  async show(section) {
    await this.render();
    if (section === 'backups') this.body.querySelector('#backups')?.scrollIntoView({ behavior: 'smooth' });
  }

  async render() {
    let settings; let env; let backups; let info;
    try {
      [settings, env, backups, info] = await Promise.all([call('getSettings'), call('env'), call('listBackups'), call('appInfo')]);
    } catch (e) { errorToast(e); return; }

    const save = async (patch) => {
      try {
        await call('updateSettings', patch);
        await refreshEnv();
        await refreshMods();
        toast('Settings saved', 'success');
        this.render();
      } catch (e) { errorToast(e); }
    };

    const pathField = (key, label, detected, { file = false, hint = '' } = {}) => {
      const input = h('input.input', { value: settings[key] || '', placeholder: detected || '' });
      input.addEventListener('change', () => save({ [key]: input.value.trim() }));
      const browse = h('button.btn', { on: { click: async () => {
        const p = file
          ? await call('pickFile', settings[key] || detected, [{ name: 'factorio.exe', extensions: ['exe'] }])
          : await call('pickFolder', settings[key] || detected);
        if (p) save({ [key]: p });
      } } }, icon('folder', 15), 'Browse');
      return h('div.field', h('label', label), h('div.field-row', input, browse), hint ? h('div.hint', hint) : null);
    };

    const checkbox = (key, label, hint) => {
      const cb = h('input', { type: 'checkbox', checked: settings[key] !== false && settings[key] !== undefined ? Boolean(settings[key]) : false });
      cb.addEventListener('change', () => save({ [key]: cb.checked }));
      return h('div.field', h('label.check', cb, label), hint ? h('div.hint', hint) : null);
    };

    const versionInput = h('input.input', { value: settings.gameVersion || '', placeholder: env.detectedVersion || '2.0.0', style: { width: '160px' } });
    versionInput.addEventListener('change', () => save({ gameVersion: versionInput.value.trim() }));

    const userInput = h('input.input', { value: settings.username || '', placeholder: env.credentialsSource === 'player-data.json' ? env.username : 'Factorio username' });
    const tokenInput = h('input.input', { type: 'password', placeholder: settings.hasManualToken ? '•••••••• (saved)' : env.credentialsSource === 'player-data.json' ? 'Using token from player-data.json' : 'Token from factorio.com/profile' });
    const saveCreds = h('button.btn', { on: { click: () => {
      const patch = { username: userInput.value.trim() };
      if (tokenInput.value.trim()) patch.token = tokenInput.value.trim();
      save(patch);
    } } }, 'Save');
    const clearCreds = settings.username || settings.hasManualToken
      ? h('button.btn.ghost', { on: { click: () => save({ username: '', token: '' }) } }, 'Use player-data.json')
      : null;

    const backupList = backups.length
      ? h('div', backups.slice(0, 15).map((b) => h('div.version-row',
        icon('history', 14), h('span.grow', fmtDate(b.mtime)), h('span.mono.faint', b.name),
        h('button.btn.sm', { on: { click: async () => {
          if (!await confirmDialog('Restore backup?', `Replace the current mod-list.json with the backup from ${fmtDate(b.mtime)}? (The current file is backed up first.)`, 'Restore')) return;
          try { store.set('mods', await call('restoreBackup', b.file)); toast('mod-list.json restored', 'success'); this.render(); } catch (e) { errorToast(e); }
        } } }, 'Restore'))))
      : h('p.muted', 'No backups yet. One is made automatically every time this app changes mod-list.json.');

    clear(this.body).append(h('div.settings',
      h('section',
        h('h2', 'Factorio'),
        pathField('factorioDataDir', 'User data folder', env.factorioDataDir, { hint: 'Contains player-data.json, mods and saves.' }),
        pathField('modsDir', 'Mods folder', env.modsDir),
        pathField('savesDir', 'Saves folder', env.savesDir),
        pathField('factorioExe', 'Game executable (for Launch)', env.factorioExe, { file: true, hint: env.factorioExe ? '' : 'Not found. Launch falls back to Steam.' }),
        h('div.field', h('label', 'Game version'), h('div.field-row', { style: { alignItems: 'center' } }, versionInput,
          h('span.muted', env.detectedVersion ? `Detected ${env.detectedVersion} (${env.versionSource === 'manual' ? 'overridden' : env.versionSource})` : 'Not detected')),
          h('div.hint', 'Updates and downloads pick the newest release made for this major.minor version.'))),
      h('section',
        h('h2', 'Mod portal account'),
        h('p.muted', { style: { marginTop: '-6px' } }, env.credentialsSource === 'player-data.json'
          ? `Using the login Factorio saved in player-data.json (${env.username}). Override it below if needed.`
          : env.credentialsSource === 'settings' ? `Using the credentials saved here (${env.username}).`
            : 'No credentials found. Log in once inside Factorio, or enter your username and token (from factorio.com/profile).'),
        h('div.field', h('label', 'Username'), userInput),
        h('div.field', h('label', 'Token'), tokenInput, h('div.hint', 'Stored only on this computer, in the app settings file.')),
        h('div.btn-row', { style: { marginBottom: '14px' } }, saveCreds, clearCreds)),
      h('section',
        h('h2', 'Behaviour'),
        checkbox('autoCheckUpdates', 'Check for mod updates when the app starts'),
        checkbox('installDependencies', 'Install required dependencies automatically'),
        checkbox('keepOldVersions', 'Keep old versions after updating', 'Off: older zips go to the Recycle Bin after a successful update.')),
      appearanceSection(settings),
      h('section#backups',
        h('h2', 'mod-list.json backups'),
        backupList,
        h('div', { style: { height: '14px' } })),
      updatesSection(settings, save),
      aboutSection(info)));
  }
}

// ------------------------------------------------------------------ appearance
function appearanceSection(settings) {
  let theme = { ...THEME_DEFAULTS, ...(settings.theme || {}) };
  const isDefault = () => normalizeHex(theme.accent) === THEME_DEFAULTS.accent && clampBackground(theme.background) === THEME_DEFAULTS.background;
  const persist = debounce(() => call('setAppearance', { theme: isDefault() ? null : theme }).catch(errorToast), 300);
  const rows = [];
  const update = (patch) => {
    theme = { ...theme, ...patch };
    if (patch.background) theme.background = clampBackground(patch.background);
    applyTheme(theme);
    rows.forEach((r) => r.refresh());
    resetBtn.disabled = isDefault();
    persist();
  };

  const colorRow = (key, label, presets, hint) => {
    const swatches = presets.map((p) => h('button.swatch', {
      type: 'button', title: p.name, 'aria-label': p.name, style: { '--sw': p.color },
      on: { click: () => update({ [key]: p.color }) },
    }));
    const picker = h('input.color-input', { type: 'color', value: theme[key], title: 'Pick any color' });
    picker.addEventListener('input', () => update({ [key]: picker.value }));
    const hexInput = h('input.input.hex-input', { value: theme[key], maxlength: 7, spellcheck: false, 'aria-label': `${label} hex value` });
    hexInput.addEventListener('change', () => { const v = normalizeHex(hexInput.value); if (v) update({ [key]: v }); else hexInput.value = theme[key]; });
    const row = h('div.field', h('label', label), h('div.swatches', swatches, h('span.swatch-sep'), picker, hexInput), hint ? h('div.hint', hint) : null);
    row.refresh = () => {
      const cur = key === 'background' ? clampBackground(theme[key]) : normalizeHex(theme[key]);
      swatches.forEach((s, i) => s.classList.toggle('active', presets[i].color === cur));
      picker.value = cur;
      if (document.activeElement !== hexInput) hexInput.value = cur;
    };
    rows.push(row);
    return row;
  };

  // UI scale: the whole window zooms (Electron page zoom).
  const pct = Math.round((settings.uiScale || 1) * 100);
  const scaleLabel = h('span.scale-value', `${pct}%`);
  const slider = h('input.scale-slider', { type: 'range', min: 70, max: 175, step: 5, value: pct, 'aria-label': 'UI scale' });
  const setScale = (v) => {
    slider.value = v; scaleLabel.textContent = `${v}%`;
    call('setAppearance', { uiScale: v / 100 }).catch(errorToast);
  };
  slider.addEventListener('input', () => { scaleLabel.textContent = `${slider.value}%`; });
  slider.addEventListener('change', () => setScale(Number(slider.value)));
  const quick = [80, 90, 100, 110, 125, 150].map((v) => h('button.btn.sm', { type: 'button', on: { click: () => setScale(v) } }, `${v}%`));

  const resetBtn = h('button.btn', { type: 'button', on: { click: () => update({ ...THEME_DEFAULTS }) } }, icon('refresh', 15), 'Reset colors to default');

  const section = h('section#appearance',
    h('h2', 'Appearance'),
    h('div.field', h('label', 'UI scale'),
      h('div.field-row', { style: { alignItems: 'center', gap: '12px' } }, slider, scaleLabel),
      h('div.btn-row', { style: { marginTop: '8px' } }, quick),
      h('div.hint', 'Makes all text and controls bigger or smaller. Ctrl + mouse wheel works too, but isn\'t saved.')),
    colorRow('accent', 'Accent color', ACCENT_PRESETS, 'Buttons, links, selected tabs and highlights. Hover and text shades are worked out automatically so they stay readable.'),
    colorRow('background', 'Background color', BACKGROUND_PRESETS, 'Panels and borders are shaded from this. Very light colors are darkened, because all text is light.'),
    h('div.btn-row', { style: { marginBottom: '14px' } }, resetBtn));
  rows.forEach((r) => r.refresh());
  resetBtn.disabled = isDefault();
  return section;
}

// ------------------------------------------------------------------ app updates
// One live section at a time; the state comes from the main process ('app-update' events).
let updatesBody = null;
let tokenBody = null;
let updatesListening = false; // subscribed on first use: app.js (which owns store) imports this module

function updatesSection(settings, save) {
  if (!updatesListening) {
    updatesListening = true;
    store.on('appUpdate', (st) => {
      if (updatesBody && updatesBody.isConnected) renderUpdates(updatesBody, st);
      if (tokenBody && tokenBody.isConnected && tokenBody._hasToken !== Boolean(st.hasToken)) renderToken(tokenBody, st);
    });
  }
  updatesBody = h('div');
  tokenBody = h('div.field', { style: { marginTop: '16px' } });
  renderUpdates(updatesBody, store.appUpdate || { status: 'idle' });
  renderToken(tokenBody, store.appUpdate || {});
  call('appUpdateState').then((st) => store.set('appUpdate', st)).catch(() => {});
  const auto = h('input', { type: 'checkbox', checked: settings.autoCheckAppUpdates !== false });
  auto.addEventListener('change', () => save({ autoCheckAppUpdates: auto.checked }));
  return h('section#updates',
    h('h2', 'App updates'),
    updatesBody,
    tokenBody,
    h('div.field', { style: { marginTop: '14px' } },
      h('label.check', auto, 'Check for app updates when the app starts'),
      h('div.hint', 'New versions come from the GitHub releases of SouthAsh1/Factorio-Mod-Organizer. Nothing is downloaded until you click Download.')));
}

// The repository is private, so GitHub only shows its releases to a token that can read it.
function renderToken(el, st) {
  el._hasToken = Boolean(st.hasToken);
  const disabled = st.status === 'disabled';
  const input = h('input.input', { type: 'password', autocomplete: 'off', spellcheck: false, disabled,
    placeholder: st.hasToken ? 'Saved. Paste a new token to replace it' : 'github_pat_…', style: { width: '360px' } });
  const saveBtn = h('button.btn', { type: 'button', disabled }, icon('check', 15), 'Save token');
  const status = h('span.hint', { style: { marginLeft: '4px' } });
  const submit = async () => {
    const t = input.value.trim();
    if (!t) { input.focus(); return; }
    saveBtn.disabled = true; status.textContent = 'Checking with GitHub…';
    try {
      store.set('appUpdate', await call('setGithubToken', t));
      input.value = '';
      toast('GitHub token saved', 'success');
    } catch (e) {
      status.textContent = '';
      errorToast(e);
    } finally { saveBtn.disabled = disabled; if (status.textContent.startsWith('Checking')) status.textContent = ''; }
  };
  saveBtn.addEventListener('click', submit);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
  const removeBtn = st.hasToken ? h('button.btn.ghost', { type: 'button', on: { click: async () => {
    if (!await confirmDialog('Remove GitHub token?', 'The app will no longer be able to see new versions while the repository is private.', 'Remove')) return;
    try { store.set('appUpdate', await call('setGithubToken', null)); toast('GitHub token removed', 'info'); } catch (e) { errorToast(e); }
  } } }, icon('trash', 14), 'Remove') : null;
  clear(el).append(
    h('label', 'GitHub access token', st.hasToken ? h('span.badge.green', { style: { marginLeft: '8px' } }, 'saved') : null),
    h('div.btn-row', input, saveBtn, removeBtn, status),
    h('div.hint', 'The repository is private, so update checks need a token that can read it. Create a fine-grained token on GitHub (Settings → Developer settings → Personal access tokens), with access to only SouthAsh1/Factorio-Mod-Organizer and the "Contents: Read-only" permission. It is stored encrypted on this PC and only sent to GitHub.'));
}

function renderUpdates(el, st) {
  const act = (method) => async () => {
    try { store.set('appUpdate', await call(method)); } catch (e) { errorToast(e); }
  };
  const releases = h('button.btn', { type: 'button', on: { click: () => call('openExternal', st.releasesUrl || 'https://github.com/SouthAsh1/Factorio-Mod-Organizer/releases') } }, icon('external', 14), 'Releases on GitHub');
  const checkBtn = h('button.btn', { type: 'button', on: { click: act('appUpdateCheck') } }, icon('refresh', 15), 'Check for updates');
  let line; let main = null; let extra = null;
  switch (st.status) {
    case 'disabled':
      line = h('div.update-line', icon('alert', 16), h('span', st.error || 'Updates are not available.'));
      checkBtn.disabled = true;
      break;
    case 'checking':
      line = h('div.update-line', icon('refresh', 16, 'spin'), h('span', 'Checking GitHub for a new version…'));
      checkBtn.disabled = true;
      break;
    case 'up-to-date':
      line = h('div.update-line.ok', icon('check', 16), h('span', h('strong', `You have the latest version (${st.current}).`), st.checkedAt ? h('span.faint', ` Checked ${fmtAgo(st.checkedAt)}.`) : null));
      break;
    case 'available':
      line = h('div.update-line.new', icon('up', 16), h('span', h('strong', `Version ${st.version} is available`), ` (you have ${st.current}).`));
      main = h('button.btn.primary', { type: 'button', on: { click: act('appUpdateDownload') } }, icon('download', 15), `Download ${st.version}`);
      break;
    case 'downloading': {
      const pct = Math.max(0, Math.min(100, (st.progress && st.progress.percent) || 0));
      line = h('div.update-line.new', icon('download', 16), h('span', h('strong', `Downloading ${st.version || 'update'}…`),
        st.progress && st.progress.total ? h('span.faint', ` ${fmtSize(st.progress.transferred || 0)} of ${fmtSize(st.progress.total)}`) : null));
      extra = h('div.progress', h('div.progress-bar', { style: { width: `${pct.toFixed(1)}%` } }));
      checkBtn.disabled = true;
      break;
    }
    case 'downloaded':
      line = h('div.update-line.ok', icon('check', 16), h('span', h('strong', `Version ${st.version} is ready to install.`), ' The app restarts to finish. It also installs by itself the next time you close the app.'));
      main = h('button.btn.primary', { type: 'button', on: { click: async () => {
        if (store.gameRunning && !await confirmDialog('Restart now?', 'Factorio is running. Restarting the organizer is safe, but finish any mod changes first.', 'Restart & install')) return;
        await act('appUpdateInstall')();
      } } }, icon('refresh', 15), 'Restart & install');
      checkBtn.disabled = true;
      break;
    case 'error':
      line = h('div.update-line.bad', icon('alert', 16), h('span', h('strong', 'Update check failed: '), st.error || 'unknown error'));
      break;
    default:
      line = h('div.update-line', icon('clock', 16), h('span', `You have version ${st.current || ''}. Not checked yet this session.`));
  }
  const notes = st.notes && ['available', 'downloading', 'downloaded'].includes(st.status)
    ? h('details.update-notes', { open: st.status === 'available' }, h('summary', `What's new in ${st.version}`), h('div.update-notes-body', st.notes)) : null;
  clear(el).append(line, extra || '', notes || '', h('div.btn-row', { style: { marginTop: '12px' } }, main, checkBtn, releases));
}

// ------------------------------------------------------------------ about
function aboutSection(info) {
  if (!info) return null;
  const pathRow = (label, p) => [h('dt', label), h('dd', p
    ? h('button.link-btn', { type: 'button', title: 'Open folder', on: { click: () => call('openPath', p) } }, h('span.mono', p), icon('external', 12))
    : h('span.faint', 'Not found'))];
  const text = [
    `${info.name} ${info.version}`,
    `Electron ${info.electron} · Chromium ${info.chrome} · Node.js ${info.node}`,
    `OS: ${info.os}`,
    `Factorio: ${info.gameVersion || 'not detected'}`,
    `App data: ${info.dataDir}`,
    `Mods: ${info.modsDir}`,
  ].join('\n');
  return h('section#about',
    h('h2', 'About'),
    h('div.about-head',
      h('img.about-icon', { src: '../assets/icon.png', alt: '', on: { error: (e) => e.target.remove() } }),
      h('div',
        h('div.about-name', info.name),
        h('div.muted', `Version ${info.version}${info.packaged ? '' : ' (development build)'}`))),
    h('dl.about-grid',
      h('dt', 'App version'), h('dd', h('span.mono', info.version)),
      h('dt', 'Factorio'), h('dd', info.gameVersion ? h('span.mono', info.gameVersion) : h('span.faint', 'Not detected')),
      h('dt', 'Electron'), h('dd', h('span.mono', info.electron)),
      h('dt', 'Chromium'), h('dd', h('span.mono', info.chrome)),
      h('dt', 'Node.js'), h('dd', h('span.mono', info.node)),
      h('dt', 'Operating system'), h('dd', info.os),
      ...pathRow('App data folder', info.dataDir),
      ...pathRow('Installed in', info.installDir),
      ...pathRow('Mods folder', info.modsDir),
      ...pathRow('Saves folder', info.savesDir)),
    h('div.btn-row',
      h('button.btn', { type: 'button', on: { click: async () => { await call('copyText', text); toast('Version info copied', 'success'); } } }, icon('copy', 15), 'Copy version info'),
      h('button.btn', { type: 'button', on: { click: () => call('openPath', info.dataDir) } }, icon('folder', 15), 'Open app data folder')),
    h('p.faint', { style: { fontSize: '12px', margin: '14px 0 18px' } },
      'Factorio is a trademark of Wube Software. This app is not made by or affiliated with Wube Software. Mod data comes from mods.factorio.com.'));
}
