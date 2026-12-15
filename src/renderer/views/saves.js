// Save games: read the mod list stored in each save and turn it into a collection.
import { h, icon, call, clear, toast, errorToast, fmtDate, fmtSize, fmtAgo, modal, debounce } from '../lib.js';
import { store, navigate } from '../app.js';

const STATUS = {
  builtin: ['blue', 'Built-in'],
  exact: ['green', 'Installed'],
  newer: ['green', 'Newer installed'],
  older: ['yellow', 'Older installed'],
  missing: ['red', 'Missing'],
};

export class SavesView {
  constructor(container) {
    this.container = container;
    this.saves = [];
    this.selected = null;
    this.parsed = null;
    this.query = '';
    this.showAutosaves = false;
    this.build();
  }

  build() {
    const header = h('div.view-header',
      h('div', h('h1', 'Saves'), h('div.sub', 'Every save stores the exact mods it was played with. Pick one to see them and make a collection.')),
      h('div.spacer'),
      h('button.btn', { on: { click: () => call('openPath', store.env.savesDir) } }, icon('folder', 15), 'Open saves folder'),
      h('button.btn', { on: { click: () => this.load() } }, icon('refresh', 15), 'Refresh'));
    this.listPane = h('div.list-pane');
    this.detailPane = h('div.detail-pane');
    this.container.append(header, h('div.split', this.listPane, this.detailPane));
  }

  async show() { await this.load(); }

  async load() {
    try { this.saves = await call('listSaves'); } catch (e) { errorToast(e); return; }
    this.renderList();
    if (!this.selected && this.saves.length) this.select(this.saves.find((s) => !s.autosave) || this.saves[0]);
    else if (this.selected) this.renderDetail();
  }

  renderList() {
    clear(this.listPane);
    const search = h('input.input', { type: 'search', placeholder: 'Search saves…', value: this.query, style: { flex: 1 } });
    search.addEventListener('input', debounce(() => { this.query = search.value.toLowerCase(); this.renderItems(); }, 100));
    const auto = h('input', { type: 'checkbox', checked: this.showAutosaves });
    auto.addEventListener('change', () => { this.showAutosaves = auto.checked; this.renderItems(); });
    this.itemsEl = h('div');
    this.listPane.append(h('div.list-head', search, h('label.check', { style: { fontSize: '12.5px' } }, auto, 'Autosaves')), this.itemsEl);
    this.renderItems();
  }

  renderItems() {
    clear(this.itemsEl);
    const list = this.saves.filter((s) => (this.showAutosaves || !s.autosave) && (!this.query || s.name.toLowerCase().includes(this.query)));
    if (!list.length) {
      this.itemsEl.append(h('div.empty', icon('save', 28), h('h3', this.saves.length ? 'No saves match' : 'No saves found'), h('p.muted', store.env ? store.env.savesDir : '')));
    }
    for (const s of list) {
      this.itemsEl.append(h(`div.list-item${this.selected && this.selected.file === s.file ? '.selected' : ''}`, { on: { click: () => this.select(s) } },
        h('div.title', h('span.t', s.name)),
        h('div.meta', h('span', { title: fmtDate(s.mtime) }, fmtAgo(s.mtime)), h('span', fmtSize(s.size)))));
    }
  }

  async select(s) {
    this.selected = s;
    this.parsed = null;
    this.renderItems();
    clear(this.detailPane).append(h('div.empty', icon('refresh', 26, 'spin'), h('p', `Reading ${s.name}…`)));
    try {
      this.parsed = await call('parseSave', s.file);
      if (this.selected === s) this.renderDetail();
    } catch (e) {
      if (this.selected === s) clear(this.detailPane).append(h('div.empty', icon('alert', 30), h('h3', 'Could not read this save'), h('p', e.message)));
    }
  }

  renderDetail() {
    const s = this.selected; const p = this.parsed;
    if (!s || !p) return;
    const counts = { builtin: 0, exact: 0, newer: 0, older: 0, missing: 0 };
    for (const m of p.mods) counts[m.status]++;
    const userMods = p.mods.filter((m) => m.status !== 'builtin');
    const gv = store.env.gameVersion;

    const tbody = h('tbody', p.mods.map((m) => {
      const [cls, label] = STATUS[m.status];
      return h('tr',
        h('td', h('div', { style: { fontWeight: 550 } }, m.title), m.title !== m.name ? h('div.mod-name', m.name) : null),
        h('td.mono', m.version),
        h('td.mono.faint', m.installedVersions.join(', ') || '—'),
        h('td', h(`span.badge.${cls}`, label)));
    }));

    clear(this.detailPane).append(h('div.detail',
      h('div.detail-head',
        p.previewUrl ? h('img.preview-img', { src: p.previewUrl, alt: '' }) : null,
        h('div.grow',
          h('h2', { style: { margin: 0, fontSize: '19px' } }, s.name),
          h('div.chips',
            h('span.badge.outline', `Factorio ${p.gameVersion}`),
            p.levelName ? h('span.badge.outline', p.levelName) : null,
            h('span.faint', { style: { fontSize: '12px' } }, `${fmtDate(s.mtime)} · ${fmtSize(s.size)}`)),
          p.gameVersion.split('.').slice(0, 2).join('.') !== gv.split('.').slice(0, 2).join('.')
            ? h('div.banner.info', { style: { margin: '6px 0 0' } }, icon('alert'), `This save is from Factorio ${p.gameVersion}; you're running ${gv}. Missing mods will be downloaded for ${gv} where possible.`) : null,
          h('div.btn-row', { style: { marginTop: '8px' } },
            h('button.btn.primary', { on: { click: () => this.createCollection(true) } }, icon('play', 15), 'Create collection & activate'),
            h('button.btn', { on: { click: () => this.createCollection(false) } }, icon('layers', 15), 'Create collection'),
            counts.missing ? h('button.btn', { on: { click: () => this.downloadMissing() } }, icon('download', 15), `Download ${counts.missing} missing`) : null))),
      h('div.stats',
        stat(userMods.length, 'mods in save'),
        stat(counts.exact, 'exact version installed', 'var(--green)'),
        counts.newer ? stat(counts.newer, 'newer installed') : null,
        counts.older ? stat(counts.older, 'older installed', 'var(--yellow)') : null,
        counts.missing ? stat(counts.missing, 'missing', 'var(--red)') : null,
        stat(counts.builtin, 'built-in / DLC'),
        p.settingsCount ? stat(p.settingsCount, 'startup mod settings') : null),
      h('table.simple-table', h('thead', h('tr', h('th', 'Mod'), h('th', 'Save version'), h('th', 'Installed'), h('th', 'Status'))), tbody)));
  }

  async createCollection(activate) {
    const s = this.selected;
    const nameInput = h('input.input', { value: s.name, style: { width: '100%' } });
    const pin = h('input', { type: 'checkbox' });
    const ok = await modal({
      title: activate ? 'Create collection and activate' : 'Create collection from save',
      body: h('div.modal-body',
        h('div.field', h('label', 'Collection name'), nameInput),
        h('label.check', pin, 'Use the exact mod versions from the save'),
        h('p.muted', { style: { fontSize: '12.5px' } }, 'Locked: the game loads exactly the versions the save used, like its "Sync mods with save", so it reports no differences. Versions you don\'t have are downloaded. Unlocked: the newest installed versions load, plus any new dependencies they need, and the game shows those as changes.'),
        this.parsed && this.parsed.settingsCount
          ? h('p.muted', { style: { fontSize: '12.5px', marginBottom: 0 } }, `The save's ${this.parsed.settingsCount} startup mod settings are kept with the collection and written to mod-settings.dat when you activate it, like the game's "Sync mods with save".`)
          : null),
      actions: [{ label: 'Cancel', value: false }, { label: activate ? 'Create & activate' : 'Create', kind: 'primary', value: true }],
    });
    if (!ok) return;
    try {
      const c = await call('collectionFromSave', s.file, { name: nameInput.value.trim() || s.name, pinVersions: pin.checked });
      toast(`Created collection "${c.name}"`, 'success');
      if (activate) {
        const r = await call('applyCollection', c.id);
        store.set('mods', await call('modsState'));
        toast(`Activated "${c.name}"${r.settingsChanged ? ` and set ${r.settingsChanged} mod setting${r.settingsChanged === 1 ? '' : 's'}` : ''}`, 'success');
        if (r.settingsError) errorToast(new Error(`Mods were activated, but mod-settings.dat could not be updated: ${r.settingsError}`));
        if (r.missing.length) {
          const report = await call('installCollectionMissing', c.id);
          if (report.queued.length) { navigate('downloads'); return; }
        }
      }
      navigate('collections', c.id);
    } catch (e) { errorToast(e); }
  }

  async downloadMissing() {
    const missing = this.parsed.mods.filter((m) => m.status === 'missing');
    let queued = 0;
    for (const m of missing) {
      try { const r = await call('install', m.name, { enable: false, fallbackVersion: m.version }); queued += r.queued.length; } catch (e) { errorToast(e); }
    }
    if (queued) navigate('downloads');
  }
}

function stat(n, label, color) {
  return h('div.stat-box', h('div.n', { style: color ? { color } : {} }, String(n)), h('div.l', label));
}
