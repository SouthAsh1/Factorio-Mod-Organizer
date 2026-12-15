// Mod collections (profiles): create, edit, activate (writes mod-list.json), install missing, share.
import { h, icon, call, clear, toast, errorToast, fmtDate, modal, confirmDialog, popupMenu, debounce } from '../lib.js';
import { store, navigate } from '../app.js';

const SOURCE_LABEL = { manual: 'Manual', 'mod-list': 'From mod list', save: 'From save', import: 'Imported' };
const SOURCE_ICON = { manual: 'layers', 'mod-list': 'box', save: 'save', import: 'upload' };

export class CollectionsView {
  constructor(container) {
    this.container = container;
    this.items = [];
    this.selectedId = null;
    this.modQuery = '';
    this.build();
    store.on('mods', debounce(() => { if (this.container.classList.contains('active')) this.load(); }, 300));
  }

  build() {
    const newBtn = h('button.btn.primary', icon('plus', 15), 'New collection');
    newBtn.addEventListener('click', () => popupMenu(newBtn, [
      { label: 'From currently enabled mods', icon: 'box', onClick: () => this.createFromCurrent() },
      { label: 'From a save game…', icon: 'save', onClick: () => navigate('saves') },
      { label: 'Empty collection', icon: 'layers', onClick: () => this.createEmpty() },
      '-',
      { label: 'Import file (collection, mod-list.json or save)…', icon: 'upload', onClick: () => this.importFile() },
    ]));
    const header = h('div.view-header',
      h('div', h('h1', 'Collections'), h('div.sub', 'Named sets of mods. Activating one rewrites mod-list.json so exactly those mods are enabled.')),
      h('div.spacer'), newBtn);
    this.listPane = h('div.list-pane');
    this.detailPane = h('div.detail-pane');
    this.container.append(header, h('div.split', this.listPane, this.detailPane));
  }

  async show(id) {
    if (typeof id === 'string') this.selectedId = id;
    await this.load();
  }

  async load() {
    try {
      this.items = await call('listCollections');
    } catch (e) { errorToast(e); return; }
    if (this.selectedId && !this.items.some((c) => c.id === this.selectedId)) this.selectedId = null;
    if (!this.selectedId && this.items.length) this.selectedId = (this.items.find((c) => c.isActive) || this.items[0]).id;
    this.renderList();
    this.renderDetail();
  }

  renderList() {
    clear(this.listPane);
    if (!this.items.length) {
      this.listPane.append(h('div.empty', icon('layers', 30), h('h3', 'No collections yet'),
        h('p', 'Save your current mods, or build one from a save game.'),
        h('div.btn-row', { style: { justifyContent: 'center' } },
          h('button.btn.primary', { on: { click: () => this.createFromCurrent() } }, 'From current mods'),
          h('button.btn', { on: { click: () => navigate('saves') } }, 'From a save'))));
      return;
    }
    for (const c of [...this.items].sort((a, b) => b.updated - a.updated)) {
      this.listPane.append(h(`div.list-item${c.id === this.selectedId ? '.selected' : ''}`, { on: { click: () => { this.selectedId = c.id; this.renderList(); this.renderDetail(); } } },
        h('div.title', icon(SOURCE_ICON[c.source] || 'layers', 14), h('span.t', c.name), c.isActive ? h('span.badge.green', 'Active') : null),
        h('div.meta',
          h('span', `${c.mods.length} mods`),
          c.gameVersion ? h('span', `Factorio ${c.gameVersion}`) : null,
          c.missingCount ? h('span.badge.yellow', `${c.missingCount} missing`) : null)));
    }
  }

  current() { return this.items.find((c) => c.id === this.selectedId); }

  renderDetail() {
    clear(this.detailPane);
    const c = this.current();
    if (!c) {
      this.detailPane.append(h('div.empty', icon('layers', 34), h('h3', 'Select a collection'), h('p', 'Or create a new one from your current mods or a save.')));
      return;
    }
    const nameInput = h('input.title-input', { value: c.name, 'aria-label': 'Collection name' });
    nameInput.addEventListener('change', () => this.patch(c.id, { name: nameInput.value }));
    nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') nameInput.blur(); });
    const descInput = h('textarea.input', { rows: 2, placeholder: 'Description (optional)', style: { width: '100%' } });
    descInput.value = c.description || '';
    descInput.addEventListener('change', () => this.patch(c.id, { description: descInput.value }));

    const counts = { ok: 0, builtin: 0, missing: 0, 'version-missing': 0 };
    for (const m of c.mods) counts[m.status]++;
    const missing = c.missingCount;
    const lockable = c.mods.filter((m) => m.version && m.status !== 'builtin');
    const allLocked = lockable.length && lockable.every((m) => m.pinned);

    const moreBtn = h('button.btn.icon', { title: 'More' }, icon('more'));
    moreBtn.addEventListener('click', () => popupMenu(moreBtn, [
      lockable.length && !allLocked ? { label: c.source === 'save' ? 'Lock all to the save\'s versions' : 'Lock all versions', icon: 'lock', onClick: () => this.setAllPinned(c, true) } : null,
      lockable.some((m) => m.pinned) ? { label: 'Unlock all versions (use newest installed)', icon: 'unlock', onClick: () => this.setAllPinned(c, false) } : null,
      lockable.length ? '-' : null,
      { label: 'Duplicate', icon: 'copy', onClick: () => this.duplicate(c) },
      { label: 'Export to file…', icon: 'download', onClick: () => this.exportFile(c) },
      { label: 'Replace with currently enabled mods', icon: 'box', onClick: () => this.replaceWithCurrent(c) },
      c.source === 'save' && c.sourceFile ? { label: 'Update from save (current mods & versions)', icon: 'refresh', onClick: () => this.refreshFromSave(c) } : null,
      c.sourceFile ? { label: 'Show source save', icon: 'folder', onClick: () => call('showInFolder', c.sourceFile) } : null,
      c.settingsCount ? { label: 'View mod settings…', icon: 'settings', onClick: () => this.viewSettings(c) } : null,
      c.settingsCount ? { label: 'Remove saved mod settings', icon: 'x', onClick: () => this.clearSettings(c) } : null,
      '-',
      { label: 'Delete collection', icon: 'trash', danger: true, onClick: () => this.remove(c) },
    ].filter(Boolean)));

    const modSearch = h('input.input', { type: 'search', placeholder: 'Filter mods…', value: this.modQuery });
    const tbody = h('tbody');
    const renderMods = () => {
      clear(tbody);
      const q = this.modQuery.toLowerCase();
      const rows = c.mods.filter((m) => !q || `${m.name} ${m.title}`.toLowerCase().includes(q));
      for (const m of rows) tbody.append(this.modRow(c, m));
      if (!rows.length) tbody.append(h('tr', h('td', { colspan: 4 }, h('div.empty', { style: { padding: '30px' } }, c.mods.length ? 'No mods match the filter.' : 'This collection is empty. Add mods to get started.'))));
    };
    modSearch.addEventListener('input', () => { this.modQuery = modSearch.value; renderMods(); });
    renderMods();

    // Save-based collections: say so when the save's mod list no longer matches (it was played since).
    const saveNote = h('div');
    if (c.source === 'save' && c.sourceFile) {
      call('collectionSaveDiff', c.id).then((d) => {
        if (!d || d.same || this.current() !== c) return;
        if (d.error) { saveNote.append(h('div.banner.warn.note', icon('alert'), h('div', d.error))); return; }
        const parts = saveDiffText(d);
        const modsSame = !d.added.length && !d.removed.length && !d.changed.length;
        saveNote.append(h('div.banner.warn.note', icon('save'), h('div',
          h('strong', d.settingsMissing && modsSame ? "This collection doesn't have the save's mod settings yet: "
            : modsSame ? 'The save has different mod settings than this collection: ' : 'The save has different mods than this collection: '),
          `${parts} (save is Factorio ${d.gameVersion}). `,
          h('button.btn.sm', { style: { marginLeft: '6px' }, on: { click: () => this.refreshFromSave(c) } }, icon('refresh', 13), 'Update from save'))));
      }).catch(() => {});
    }

    this.detailPane.append(h('div.detail',
      h('div.detail-head', h('div.grow',
        nameInput,
        h('div.chips',
          c.isActive ? h('span.badge.green', icon('check', 11), 'Active in mod-list.json') : h('span.badge', 'Not active'),
          h('span.badge.outline', icon(SOURCE_ICON[c.source] || 'layers', 11), SOURCE_LABEL[c.source] || c.source),
          c.gameVersion ? h('span.badge.outline', `Factorio ${c.gameVersion}`) : null,
          h('span.faint', { style: { fontSize: '12px' } }, `Updated ${fmtDate(c.updated)}`)),
        descInput)),
      h('div.btn-row',
        h('button.btn.primary', { on: { click: () => this.activate(c) } }, icon('play', 15), c.isActive ? 'Re-apply to mod-list.json' : 'Activate'),
        missing ? h('button.btn', { on: { click: () => this.installMissing(c) } }, icon('download', 15), `Install ${missing} missing`) : null,
        h('button.btn', { on: { click: () => this.addMods(c) } }, icon('plus', 15), 'Add mods'),
        moreBtn),
      h('div.stats',
        stat(c.mods.length, 'mods'),
        stat(counts.ok, 'installed'),
        counts.builtin ? stat(counts.builtin, 'built-in / DLC') : null,
        missing ? stat(missing, 'to download', 'var(--yellow)') : null,
        c.settingsCount ? h('button.stat-box.stat-btn', { type: 'button', title: 'View the startup mod settings this collection applies', on: { click: () => this.viewSettings(c) } },
          h('div.n', String(c.settingsCount)), h('div.l', 'mod settings ', icon('right', 11))) : null),
      saveNote,
      resolutionNotes(c.resolution, {
        fromSave: c.source === 'save',
        onLockAll: !allLocked && lockable.length ? () => this.setAllPinned(c, true) : null,
      }),
      h('div',
        h('div.toolbar', { style: { padding: '0 0 10px' } }, h('div.search', icon('search', 15), modSearch),
          h('div.spacer'), h('span.muted', { style: { fontSize: '12px' } }, 'Lock a version to require exactly that version when activating.')),
        h('table.simple-table', h('thead', h('tr', h('th', 'Mod'), h('th', 'Version'), h('th', 'Status'), h('th', ''))), tbody))));
  }

  modRow(c, m) {
    const status = {
      ok: h('span.badge.green', 'Installed'),
      builtin: h('span.badge.blue', 'Built-in'),
      missing: h('span.badge.yellow', 'Not installed'),
      'version-missing': h('span.badge.yellow', { title: `Installed: ${m.installedVersions.join(', ')}` }, `${m.version} not installed`),
    }[m.status];
    const lockBtn = m.version && m.status !== 'builtin'
      ? h(`button.btn.sm.ghost.icon`, { title: m.pinned ? 'Version locked: click to allow any version' : 'Any version: click to lock to this version', on: { click: () => this.setPinned(c, m.name, !m.pinned) } }, icon(m.pinned ? 'lock' : 'unlock', 14))
      : null;
    return h('tr',
      h('td', m.status === 'builtin'
        // Built-in / DLC mods aren't on the mod portal.
        ? h('div', h('div', { style: { fontWeight: 550 } }, m.title), m.title !== m.name ? h('div.mod-name', m.name) : null)
        : h('button.mod-link', {
          type: 'button',
          title: `View ${m.title} in Browse Mods`,
          on: { click: () => navigate('browse', { search: m.name, open: m.name, title: m.title }) },
        }, h('span.mod-link-title', m.title, icon('right', 13)), m.title !== m.name ? h('div.mod-name', m.name) : null)),
      h('td', h('div', { style: { display: 'flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap' } },
        h(`span.mono${m.pinned ? '' : '.faint'}`, m.version || 'any'), lockBtn,
        !m.pinned && m.loads && m.version && m.loads !== m.version
          ? h('span.loads', { title: 'Not locked, so the newest installed version loads' }, `loads ${m.loads}`) : null)),
      h('td', status),
      h('td', { style: { textAlign: 'right' } }, m.name === 'base' ? null : h('button.btn.sm.ghost.icon.danger', { title: 'Remove from collection', on: { click: () => this.removeMod(c, m.name) } }, icon('x', 14))));
  }

  // ------------------------------------------------------------------ actions
  async patch(id, patch) {
    try { await call('updateCollection', id, patch); await this.load(); } catch (e) { errorToast(e); }
  }

  rawMods(c) { return c.mods.map(({ name, version, pinned }) => ({ name, version, pinned })); }

  setPinned(c, name, pinned) {
    return this.patch(c.id, { mods: this.rawMods(c).map((m) => (m.name === name ? { ...m, pinned } : m)) });
  }

  removeMod(c, name) {
    return this.patch(c.id, { mods: this.rawMods(c).filter((m) => m.name !== name) });
  }

  setAllPinned(c, pinned) {
    const lockable = new Set(c.mods.filter((m) => m.version && m.status !== 'builtin').map((m) => m.name));
    return this.patch(c.id, { mods: this.rawMods(c).map((m) => (lockable.has(m.name) ? { ...m, pinned } : m)) });
  }

  async refreshFromSave(c, { quiet = false } = {}) {
    try {
      await call('refreshCollectionFromSave', c.id);
      if (!quiet) toast(`Updated "${c.name}" from its save`, 'success');
      await this.load();
      return this.current();
    } catch (e) { errorToast(e); return null; }
  }

  async clearSettings(c) {
    if (!await confirmDialog('Remove saved mod settings?', `"${c.name}" will stop changing mod-settings.dat when activated. "Update from save" adds them back.`, 'Remove')) return;
    try { await call('clearCollectionSettings', c.id); await this.load(); } catch (e) { errorToast(e); }
  }

  async viewSettings(c) {
    let rows;
    try { rows = await call('collectionSettings', c.id); } catch (e) { errorToast(e); return; }
    const diffCount = rows.filter((r) => !r.same).length;
    const search = h('input.input', { type: 'search', placeholder: 'Filter settings…', style: { flex: 1 } });
    const onlyDiff = h('input', { type: 'checkbox' });
    const tbody = h('tbody');
    const count = h('span.muted', { style: { fontSize: '12px' } });
    const render = () => {
      clear(tbody);
      const q = search.value.toLowerCase();
      const shown = rows.filter((r) => (!onlyDiff.checked || !r.same) && (!q || r.name.toLowerCase().includes(q) || String(r.value).toLowerCase().includes(q)));
      for (const r of shown.slice(0, 600)) {
        tbody.append(h(`tr${r.same ? '' : '.setting-diff'}`,
          h('td', h('span.mono', r.name)),
          h('td', settingValue(r.value)),
          h('td', r.same ? h('span.faint', 'same') : r.current === null ? h('span.faint', 'not set') : settingValue(r.current))));
      }
      if (!shown.length) tbody.append(h('tr', h('td', { colspan: 3 }, h('div.empty', { style: { padding: '24px' } }, 'No settings match.'))));
      count.textContent = shown.length > 600 ? `Showing 600 of ${shown.length}` : `${shown.length} shown`;
    };
    search.addEventListener('input', render);
    onlyDiff.addEventListener('change', render);
    render();
    await modal({
      title: `Mod settings in "${c.name}"`,
      wide: true,
      body: h('div.modal-body',
        h('p.muted', { style: { marginTop: 0 } },
          `${rows.length} startup settings from the save. Activating writes them to mod-settings.dat (the old file is backed up), like the game's "Sync mods with save". `,
          diffCount ? h('strong', `${diffCount} differ from your current mod-settings.dat.`) : 'Your current mod-settings.dat already matches.'),
        h('div', { style: { display: 'flex', gap: '12px', alignItems: 'center', marginBottom: '10px', flexWrap: 'wrap' } },
          search, h('label.check', onlyDiff, 'Only show differences'), count),
        h('div.settings-table-wrap', h('table.simple-table', h('thead', h('tr', h('th', 'Setting'), h('th', 'Collection (save)'), h('th', 'Current'))), tbody))),
      actions: [{ label: 'Close', value: true }],
    });
  }

  async activate(c) {
    // A save-based collection should match the save as it is now, not as it was when the collection was made.
    if (c.source === 'save' && c.sourceFile) {
      const d = await call('collectionSaveDiff', c.id).catch(() => null);
      if (d && !d.same && !d.error) {
        const update = await modal({
          title: 'Update from the save first?',
          body: h('div.modal-body', h('p', { style: { marginTop: 0 } },
            `"${c.name}" no longer matches its save: ${saveDiffText(d)}. Update it so activating loads the mods, versions and mod settings the save uses now?`)),
          actions: [{ label: 'Cancel', value: null }, { label: 'Keep as is', value: false }, { label: 'Update & continue', kind: 'primary', value: true }],
        });
        if (update === null) return;
        if (update) { c = await this.refreshFromSave(c, { quiet: true }); if (!c) return; }
      }
    }
    let preview;
    try { preview = await call('previewCollection', c.id); } catch (e) { errorToast(e); return; }
    const fromSave = c.source === 'save';
    // A save-based collection that isn't locked would load newer versions than the save used, which
    // the game reports as differences (and newer versions can need extra dependencies). Offer to
    // match the save exactly, like the game's "Sync mods with save".
    const lockBox = fromSave && preview.versionDiffs.length ? h('input', { type: 'checkbox' }) : null;
    const summary = h('div');
    let current = preview;
    const renderSummary = async () => {
      if (lockBox) {
        try { current = await call('previewCollection', c.id, { lockAll: lockBox.checked }); } catch (e) { errorToast(e); return; }
      }
      clear(summary).append(activationSummary(current, { lockBox }));
    };
    if (lockBox) lockBox.addEventListener('change', renderSummary);
    await renderSummary();

    const msg = h('div',
      store.gameRunning ? h('div.banner.warn', { style: { margin: '0 0 12px' } }, icon('alert'), 'Factorio is running. Close it first, or it may overwrite these changes.') : null,
      lockBox ? h('div.lock-choice',
        h('label.check', lockBox, h('span', h('strong', 'Use the exact mod versions from the save')),
        ),
        h('p.muted', `${preview.versionDiffs.length} mod(s) would otherwise load a newer installed version than the save used, and the game reports those as differences. This works like the game's "Sync mods with save": versions you don't have are downloaded, and newer versions stay installed for other collections.`)) : null,
      summary);
    if (!await confirmDialog(`Activate "${c.name}"?`, msg, 'Activate')) return;
    try {
      if (lockBox && lockBox.checked) {
        const lockable = new Set(c.mods.filter((m) => m.version && m.status !== 'builtin').map((m) => m.name));
        await call('updateCollection', c.id, { mods: this.rawMods(c).map((m) => (lockable.has(m.name) ? { ...m, pinned: true } : m)) });
      }
      const r = await call('applyCollection', c.id);
      toast(`Activated "${c.name}"${r.settingsChanged ? ` and set ${r.settingsChanged} mod setting${r.settingsChanged === 1 ? '' : 's'}` : ''}`, 'success');
      if (r.settingsError) errorToast(new Error(`Mods were activated, but mod-settings.dat could not be updated: ${r.settingsError}`));
      store.set('mods', await call('modsState'));
      await this.load();
      if (r.missing.length) {
        const names = r.missing.map((m) => (m.reason === 'version-missing' || (m.pinned && m.version) ? `${m.name} ${m.version}` : m.name));
        if (await confirmDialog('Download what\'s missing?', `${r.missing.length} mod(s) or exact version(s) this collection needs aren't installed: ${nameList(names, 14)}. Download them now? mod-list.json is updated again when the downloads finish.`, 'Download')) {
          await this.installMissing(this.current() || c, true);
        }
      }
    } catch (e) { errorToast(e); }
  }

  async installMissing(c, skipConfirm = false) {
    if (!skipConfirm && !await confirmDialog('Download what\'s missing?', `Download ${c.missingCount} mod(s), exact version(s) or dependencies this collection needs from the mod portal?`, 'Download')) return;
    try {
      const r = await call('installCollectionMissing', c.id);
      if (r.queued.length) navigate('downloads');
    } catch (e) { errorToast(e); }
  }

  async addMods(c) {
    const inCollection = new Set(c.mods.map((m) => m.name));
    const candidates = store.mods.mods.filter((m) => !inCollection.has(m.name));
    const picked = new Set();
    const search = h('input.input', { type: 'search', placeholder: 'Search installed mods…', style: { width: '100%', marginBottom: '10px' } });
    const list = h('div', { style: { maxHeight: '50vh', overflow: 'auto' } });
    const render = () => {
      clear(list);
      const q = search.value.toLowerCase();
      for (const m of candidates.filter((x) => !q || `${x.title} ${x.name}`.toLowerCase().includes(q)).slice(0, 400)) {
        const cb = h('input', { type: 'checkbox', checked: picked.has(m.name) });
        cb.addEventListener('change', () => { if (cb.checked) picked.add(m.name); else picked.delete(m.name); });
        list.append(h('label.check.version-row', { style: { display: 'flex' } }, cb, h('span.grow', m.title), h('span.mono.faint', m.activeVersion || 'built-in')));
      }
      if (!list.children.length) list.append(h('p.muted', 'No installed mods left to add. Install mods from Browse first.'));
    };
    search.addEventListener('input', render);
    render();
    const ok = await modal({
      title: `Add mods to "${c.name}"`,
      body: h('div.modal-body', search, list),
      actions: [{ label: 'Cancel', value: false }, { label: 'Add selected', kind: 'primary', value: true }],
    });
    if (!ok || !picked.size) return;
    const add = [...picked].map((n) => { const m = store.modByName(n); return { name: n, version: m && !m.builtin ? m.activeVersion : null, pinned: false }; });
    await this.patch(c.id, { mods: [...this.rawMods(c), ...add] });
  }

  async createFromCurrent() {
    try {
      const c = await call('collectionFromCurrent', `My mods ${new Date().toLocaleDateString()}`);
      this.selectedId = c.id;
      toast(`Created "${c.name}" with ${c.mods.length} mods`, 'success');
      await this.load();
    } catch (e) { errorToast(e); }
  }

  async createEmpty() {
    try {
      const c = await call('createCollection', { name: 'New collection', mods: [{ name: 'base' }] });
      this.selectedId = c.id;
      await this.load();
      this.detailPane.querySelector('.title-input')?.select();
    } catch (e) { errorToast(e); }
  }

  async replaceWithCurrent(c) {
    if (!await confirmDialog('Replace mods?', `Replace the mods in "${c.name}" with the ${store.mods.mods.filter((m) => m.enabled).length} currently enabled mods?`, 'Replace')) return;
    const mods = store.mods.mods.filter((m) => m.enabled).map((m) => ({ name: m.name, version: m.builtin ? null : m.activeVersion, pinned: Boolean(m.pinnedVersion) }));
    await this.patch(c.id, { mods });
  }

  async duplicate(c) {
    try { const d = await call('duplicateCollection', c.id); this.selectedId = d.id; await this.load(); } catch (e) { errorToast(e); }
  }

  async remove(c) {
    if (!await confirmDialog('Delete collection?', `Delete "${c.name}"? Your installed mods and mod-list.json are not changed.`, 'Delete', 'danger')) return;
    try { await call('deleteCollection', c.id); this.selectedId = null; await this.load(); } catch (e) { errorToast(e); }
  }

  async importFile() {
    try {
      const c = await call('importCollection');
      if (!c) return;
      this.selectedId = c.id;
      toast(`Imported "${c.name}"`, 'success');
      await this.load();
    } catch (e) { errorToast(e); }
  }

  async exportFile(c) {
    try { if (await call('exportCollection', c.id)) toast('Collection exported', 'success'); } catch (e) { errorToast(e); }
  }
}

function stat(n, label, color) {
  return h('div.stat-box', h('div.n', { style: color ? { color } : {} }, String(n)), h('div.l', label));
}

const titleOf = (name) => { const m = store.modByName(name); return (m && m.title) || name; };

function nameList(items, max = 10) {
  const shown = items.slice(0, max).join(', ');
  return items.length > max ? `${shown} and ${items.length - max} more` : shown;
}

/** Problems / side effects of activating, shown under the collection's stats. */
function saveDiffText(d) {
  return [
    d.added.length ? `${d.added.length} mod${d.added.length === 1 ? '' : 's'} added` : '',
    d.removed.length ? `${d.removed.length} removed` : '',
    d.changed.length ? `${d.changed.length} version${d.changed.length === 1 ? '' : 's'} changed` : '',
    d.settingsMissing ? `the save has ${d.settingsChanged} startup mod settings to add`
      : d.settingsChanged ? `${d.settingsChanged} mod setting${d.settingsChanged === 1 ? '' : 's'} changed` : '',
  ].filter(Boolean).join(', ');
}

/** A setting value for display: colors get a swatch, booleans read as on/off. */
function settingValue(v) {
  if (typeof v === 'string' && /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(v)) return h('span.setting-color', h('span.sw', { style: { background: v } }), h('span.mono', v));
  if (typeof v === 'boolean') return h('span.mono', v ? 'on' : 'off');
  if (v && typeof v === 'object') return h('span.mono', JSON.stringify(v));
  return h('span.mono', v === '' ? '""' : String(v));
}

function resolutionNotes(res, { fromSave, onLockAll }) {
  if (!res) return null;
  const notes = [];
  const box = (kind, ic, ...content) => h(`div.banner.${kind}.note`, icon(ic), h('div', ...content));
  if (res.conflicts.length) {
    notes.push(box('error', 'alert', h('strong', 'Incompatible mods: '),
      res.conflicts.map((x) => `${titleOf(x.name)} and ${titleOf(x.with)}`).join('; '), '. The game will refuse to load them together.'));
  }
  if (res.issues.length) {
    notes.push(box('warn', 'alert', h('strong', `${res.issues.length} problem${res.issues.length === 1 ? '' : 's'}: `),
      h('ul.note-list', res.issues.slice(0, 8).map((i) => h('li', `${titleOf(i.name)}: ${i.text}`)),
        res.issues.length > 8 ? h('li', `and ${res.issues.length - 8} more`) : null)));
  }
  if (res.addedDeps.length) {
    notes.push(box('info', 'link', `Activating also enables ${res.addedDeps.length} required ${res.addedDeps.length === 1 ? 'dependency' : 'dependencies'} that ${res.addedDeps.length === 1 ? "isn't" : "aren't"} in this collection: `,
      nameList(res.addedDeps.map((d) => `${d.title} (for ${titleOf(d.by)})`), 8), '.'));
  }
  const missingDeps = res.missing.filter((m) => m.reason === 'dependency');
  if (missingDeps.length) {
    notes.push(box('warn', 'download', `${missingDeps.length} required ${missingDeps.length === 1 ? 'dependency is' : 'dependencies are'} not installed: `,
      nameList(missingDeps.map((m) => `${m.name} (for ${titleOf(m.by)})`), 8), '. "Install missing" downloads them.'));
  }
  if (fromSave && res.versionDiffs.length) {
    notes.push(box('info', 'unlock',
      `${res.versionDiffs.length} mod${res.versionDiffs.length === 1 ? '' : 's'} will load a different version than the save used, so the game will report differences. `,
      onLockAll ? h('button.btn.sm', { style: { marginLeft: '6px' }, on: { click: onLockAll } }, icon('lock', 13), "Lock all to the save's versions") : null));
  }
  return notes.length ? h('div.notes', notes) : null;
}

/** Body of the Activate dialog: exactly what will change. */
function activationSummary(p, { lockBox }) {
  const pinned = p.pinnedCount;
  const parts = [
    h('p', { style: { marginTop: 0 } },
      `This rewrites mod-list.json: ${p.enabledCount} mods will be enabled (${p.enable.length} turned on, ${p.disable.length} turned off)`,
      p.versions.length ? `, and ${p.versions.length} change which version loads` : '',
      `. The previous file is backed up.`),
  ];
  if (pinned) parts.push(h('p.muted', `${pinned} mod${pinned === 1 ? ' is' : 's are'} locked to an exact version.`));
  if (p.addedDeps.length) {
    // Dependencies of a newer version that only loads until the locked version is downloaded.
    const waiting = new Set(p.missing.filter((m) => m.reason === 'version-missing').map((m) => m.name));
    const temporary = (d) => waiting.has(d.by);
    parts.push(h('div.section-title', `Required dependencies added (${p.addedDeps.length})`),
      h('ul.note-list', p.addedDeps.slice(0, 12).map((d) => h('li', h('strong', d.title), ` ${d.version || ''}`,
        h('span.faint', ` needed by ${titleOf(d.by)}`),
        temporary(d) ? h('span.loads', ' (until the locked version is downloaded)') : null)),
      p.addedDeps.length > 12 ? h('li.faint', `and ${p.addedDeps.length - 12} more`) : null));
  }
  if (p.missing.length) {
    const label = (m) => (m.reason === 'version-missing' || (m.pinned && m.version) ? `${m.name} ${m.version}`
      : m.reason === 'dependency' ? `${m.name} (needed by ${titleOf(m.by)})` : m.name);
    parts.push(h('div.section-title', `To download afterwards (${p.missing.length})`),
      h('p.muted', { style: { marginTop: 0 } }, nameList(p.missing.map(label), 14)));
  }
  if (p.conflicts.length) {
    parts.push(h('div.banner.error', { style: { margin: '8px 0 0' } }, icon('alert'),
      `Incompatible: ${p.conflicts.map((x) => `${titleOf(x.name)} / ${titleOf(x.with)}`).join('; ')}`));
  }
  if (p.issues.length) {
    parts.push(h('div.banner.warn', { style: { margin: '8px 0 0' } }, icon('alert'),
      h('div', `${p.issues.length} problem${p.issues.length === 1 ? '' : 's'}: `, nameList(p.issues.map((i) => `${titleOf(i.name)}: ${i.text}`), 4))));
  }
  if (p.settingsError) {
    parts.push(h('div.banner.warn', { style: { margin: '8px 0 0' } }, icon('alert'), `Mod settings can't be applied: ${p.settingsError}`));
  } else if (p.settingsCount) {
    const ch = p.settingsChanges;
    parts.push(h('div.section-title', `Mod settings (${ch.length} of ${p.settingsCount} change)`),
      ch.length
        ? h('div', h('p.muted', { style: { marginTop: 0 } }, 'Startup settings from the save are written to mod-settings.dat, which is backed up first.'),
          h('ul.note-list', ch.slice(0, 8).map((x) => h('li', h('span.mono', x.name), ': ', x.from === null ? h('span.faint', 'not set') : settingValue(x.from), ' → ', settingValue(x.to))),
            ch.length > 8 ? h('li.faint', `and ${ch.length - 8} more`) : null))
        : h('p.muted', { style: { marginTop: 0 } }, 'mod-settings.dat already has the save\'s startup settings.'));
  }
  if (!lockBox && p.versionDiffs.length) {
    parts.push(h('p.muted', `${p.versionDiffs.length} unlocked mod(s) will load a different version than the collection lists.`));
  }
  return h('div', parts);
}
