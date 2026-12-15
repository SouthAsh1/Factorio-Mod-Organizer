// Installed mods: enable/disable, versions, updates, dependency problems, details drawer.
import { h, icon, call, clear, toast, errorToast, thumb, toggle, fmtAgo, fmtSize, majorMinor, debounce, confirmDialog, promptDialog, popupMenu, markdown, wireLinks, modal, renderChangelog, depType, depMarker } from '../lib.js';
import { store, navigate } from '../app.js';
import { openModDetails } from './browse.js';

export class ModsView {
  constructor(container) {
    this.container = container;
    this.filter = 'all';
    this.query = '';
    this.selected = null;
    this.history = []; // mods visited via dependency links, for the drawer's Back button
    this.forward = []; // mods left with Back, for the mouse forward button
    this.build();
    // Mouse back/forward buttons step through the dependency trail in the drawer.
    const onMouse = (e) => {
      if (e.button !== 3 && e.button !== 4) return;
      if (!this.container.classList.contains('active') || !this.selected || document.querySelector('.backdrop')) return;
      e.preventDefault();
      if (e.type === 'mouseup') { if (e.button === 3) this.goBack(); else this.goForward(); }
    };
    document.addEventListener('mousedown', onMouse, true);
    document.addEventListener('mouseup', onMouse, true);
    store.on('mods', () => this.render());
    store.on('gameRunning', () => this.renderBanner());
    store.on('env', () => this.render());
  }

  build() {
    this.countEl = h('div.sub');
    this.checkedEl = h('span.muted', { style: { fontSize: '12px' } });
    this.checkBtn = h('button.btn', { on: { click: () => this.checkUpdates() } }, icon('refresh', 15), 'Check for updates');
    this.updateAllBtn = h('button.btn.primary', { on: { click: () => this.updateAll() } });
    const header = h('div.view-header',
      h('div', h('h1', 'Installed Mods'), this.countEl),
      h('div.spacer'),
      this.checkedEl, this.checkBtn, this.updateAllBtn);

    this.searchInput = h('input.input', { placeholder: 'Search installed mods…', type: 'search' });
    this.searchInput.addEventListener('input', debounce(() => { this.query = this.searchInput.value.trim().toLowerCase(); this.renderRows(); }, 120));
    this.seg = h('div.seg');
    const moreBtn = h('button.btn.icon', { title: 'More actions' }, icon('more'));
    moreBtn.addEventListener('click', () => popupMenu(moreBtn, [
      { label: 'Enable all shown', icon: 'check', onClick: () => this.bulkEnable(true) },
      { label: 'Disable all shown', icon: 'x', onClick: () => this.bulkEnable(false) },
      '-',
      { label: 'Save enabled mods as collection', icon: 'layers', onClick: () => this.saveAsCollection() },
      { label: 'Restore a mod-list.json backup', icon: 'history', onClick: () => navigate('settings', 'backups') },
      '-',
      { label: 'Open mods folder', icon: 'folder', onClick: () => call('openPath', store.env.modsDir) },
      { label: 'Rescan mods folder', icon: 'refresh', onClick: () => this.rescan() },
    ]));
    const toolbar = h('div.toolbar',
      h('div.search', icon('search', 15), this.searchInput),
      this.seg,
      h('div.spacer'),
      h('button.btn', { on: { click: () => this.saveAsCollection() } }, icon('layers', 15), 'Save as collection'),
      moreBtn);

    this.banner = h('div');
    this.tbody = h('tbody');
    const table = h('table.mod-table',
      h('thead', h('tr',
        h('th.col-toggle', 'On'), h('th', 'Mod'), h('th.col-author', 'Author'), h('th.col-version', 'Version'),
        h('th.col-fv', 'Game'), h('th.col-status', 'Status'), h('th.col-actions', ''))),
      this.tbody);
    this.tableWrap = h('div.view-body', table);
    this.drawer = h('aside.drawer');
    this.layout = h('div.with-drawer', this.tableWrap, this.drawer);
    this.container.append(header, toolbar, this.banner, this.layout);
  }

  show() { this.render(); }

  // ------------------------------------------------------------------ rendering
  render() {
    const s = store.mods;
    const mods = s.mods.filter((m) => !m.builtin);
    const enabled = mods.filter((m) => m.enabled).length;
    this.countEl.textContent = `${enabled} of ${mods.length} mods enabled · ${s.modListPath || ''}`;

    const uc = s.updateCheck || {};
    const nUpdates = Object.keys(s.updates || {}).length;
    clear(this.checkBtn);
    if (uc.status === 'running') {
      this.checkBtn.disabled = true;
      this.checkBtn.append(icon('refresh', 15, 'spin'), uc.total ? `Checking ${uc.done}/${uc.total}` : 'Checking…');
    } else {
      this.checkBtn.disabled = false;
      this.checkBtn.append(icon('refresh', 15), 'Check for updates');
    }
    this.checkedEl.textContent = uc.status === 'error' ? `Update check failed: ${uc.error}` : uc.checkedAt ? `Checked ${fmtAgo(uc.checkedAt)}` : '';
    clear(this.updateAllBtn).append(icon('up', 15), nUpdates ? `Update all (${nUpdates})` : 'All up to date');
    this.updateAllBtn.disabled = !nUpdates;

    const counts = {
      all: mods.length,
      enabled,
      disabled: mods.length - enabled,
      updates: nUpdates,
      problems: s.mods.filter((m) => this.problemsOf(m).length).length,
    };
    clear(this.seg);
    for (const [id, label] of [['all', 'All'], ['enabled', 'Enabled'], ['disabled', 'Disabled'], ['updates', 'Updates'], ['problems', 'Problems']]) {
      const n = counts[id];
      this.seg.append(h(`button${this.filter === id ? '.active' : ''}`, { on: { click: () => { this.filter = id; this.render(); } } },
        label, (id === 'updates' || id === 'problems') && n ? h(`span.badge.${id === 'updates' ? 'accent' : 'red'}`, String(n)) : h('span.faint', String(n))));
    }
    this.renderBanner();
    this.renderRows();
    if (this.selected) {
      const m = store.modByName(this.selected);
      if (m) {
        // Same mod, new data (e.g. after toggling it): keep the drawer where it was scrolled to.
        const top = this.drawer.scrollTop;
        if (this.drawer.contains(document.activeElement)) document.activeElement.blur();
        this.renderDrawer(m);
        this.drawer.scrollTop = top;
      } else this.closeDrawer();
    }
  }

  renderBanner() {
    clear(this.banner);
    const errs = store.mods.errors || [];
    if (store.gameRunning) {
      this.banner.append(h('div.banner.warn', icon('alert'), 'Factorio is running. It rewrites mod-list.json when it closes, so changes made here may be overwritten. Close the game before changing mods.'));
    }
    if (errs.length) {
      this.banner.append(h('div.banner.error', icon('alert'), `${errs.length} file(s) in the mods folder could not be read: ${errs.slice(0, 3).join('; ')}${errs.length > 3 ? '…' : ''}`));
    }
  }

  problemsOf(m) {
    const p = [...(m.problems || [])];
    const gv = store.env && store.env.gameVersion;
    if (!m.builtin && m.enabled && gv && m.factorio_version && majorMinor(m.factorio_version) !== majorMinor(gv)
      && !(majorMinor(gv) === '1.0' && majorMinor(m.factorio_version) === '0.18')) {
      p.push({ type: 'game-version', text: `Made for Factorio ${m.factorio_version}, you have ${majorMinor(gv)}` });
    }
    return p;
  }

  visibleMods() {
    const s = store.mods;
    const q = this.query;
    return s.mods.filter((m) => {
      if (q && !(`${m.title} ${m.name} ${m.author}`.toLowerCase().includes(q))) return false;
      switch (this.filter) {
        case 'enabled': return m.enabled;
        case 'disabled': return !m.enabled;
        case 'updates': return Boolean(s.updates[m.name]);
        case 'problems': return this.problemsOf(m).length > 0;
        default: return true;
      }
    });
  }

  renderRows() {
    // Rebuilding the rows must not move the list. Removing a focused control (the switch you just
    // clicked) makes the browser lay out the half-emptied table, which resets the scroll position
    // to the top. So: drop focus first, restore the scroll position, then focus the same control.
    const top = this.tableWrap.scrollTop;
    let refocus = null;
    const active = document.activeElement;
    if (active && this.tbody.contains(active)) {
      const tr = active.closest('tr[data-mod]');
      const sel = active.matches('input[type=checkbox]') ? 'input[type=checkbox]' : active.matches('select') ? 'select' : active.matches('button') ? 'td.col-actions button' : null;
      if (tr && sel) refocus = { mod: tr.dataset.mod, sel };
      active.blur();
    }
    const list = this.visibleMods();
    const frag = document.createDocumentFragment();
    for (const m of list) frag.append(this.row(m));
    this.tbody.replaceChildren(frag);
    this.tableWrap.scrollTop = top;
    if (refocus) {
      const el = this.tbody.querySelector(`tr[data-mod="${CSS.escape(refocus.mod)}"] ${refocus.sel}`);
      if (el) el.focus({ preventScroll: true });
    }
    if (!list.length) {
      this.tbody.append(h('tr', h('td', { colspan: 7 }, h('div.empty',
        icon('box', 34),
        h('h3', store.mods.mods.length ? 'No mods match' : 'No mods found'),
        h('p', store.mods.mods.length ? 'Try a different search or filter.' : 'Browse the mod portal to install some, or check the mods folder in Settings.')))));
    }
  }

  row(m) {
    const upd = store.mods.updates[m.name];
    const problems = this.problemsOf(m);
    const tr = h(`tr${m.enabled ? '' : '.disabled'}${this.selected === m.name ? '.selected' : ''}`, { 'data-mod': m.name, on: { click: () => this.select(m.name) } });
    tr.append(
      h('td.col-toggle', toggle(m.enabled, (v, input) => this.setEnabled([m], v, input), { disabled: m.name === 'base', title: m.enabled ? 'Disable' : 'Enable' })),
      h('td', h('div.mod-cell', thumb(m.thumb), h('div', { style: { minWidth: 0 } }, h('div.mod-title', m.title), h('div.mod-name', m.name)))),
      h('td.col-author.muted', { title: m.author }, m.author),
      h('td.col-version', this.versionCell(m)),
      h('td.col-fv.muted', m.builtin ? '' : m.factorio_version),
      h('td', h('div.chips',
        m.builtin ? h('span.badge.blue', 'Built-in') : null,
        upd ? h('span.badge.accent', icon('up', 11), upd.latest) : null,
        problems.map((p) => h(`span.badge.${p.type === 'game-version' || p.type === 'disabled' ? 'yellow' : 'red'}`, { title: p.text }, icon('alert', 11), shortProblem(p))))),
      h('td.col-actions',
        upd ? h('button.btn.sm.green', { on: { click: (e) => { e.stopPropagation(); this.update([m.name]); } } }, icon('up', 13), 'Update') : null,
        ' ',
        m.builtin ? null : h('button.btn.sm.ghost.icon', { title: 'More', on: { click: (e) => { e.stopPropagation(); this.rowMenu(e.currentTarget, m); } } }, icon('more', 15))),
    );
    return tr;
  }

  versionCell(m) {
    if (m.builtin) return h('span.faint', '—');
    if (m.versions.length < 2) return h('span.mono', m.activeVersion);
    const sel = h('select.select.version-select', { title: 'Several versions installed. Pick which one Factorio loads.' },
      h('option', { value: '' }, `Newest (${m.versions[0].version})`),
      m.versions.map((v) => h('option', { value: v.version }, v.version)));
    sel.value = m.pinnedVersion || '';
    sel.addEventListener('click', (e) => e.stopPropagation());
    sel.addEventListener('change', async () => {
      try { store.set('mods', await call('setPinnedVersion', m.name, sel.value || null)); } catch (e) { errorToast(e); }
    });
    return sel;
  }

  rowMenu(anchor, m) {
    popupMenu(anchor, [
      { label: 'Details', icon: 'box', onClick: () => this.select(m.name) },
      { label: 'Changelog', icon: 'changelog', onClick: () => this.openChangelog(m) },
      { label: 'View on mod portal', icon: 'globe', onClick: () => navigate('portal', `https://mods.factorio.com/mod/${encodeURIComponent(m.name)}`) },
      { label: 'Show in folder', icon: 'folder', onClick: () => call('showInFolder', m.versions[0].file) },
      m.problems && m.problems.some((p) => p.type === 'missing' || p.type === 'disabled' || p.type === 'version')
        ? { label: 'Fix dependencies', icon: 'download', onClick: () => this.fixDeps(m) } : null,
      '-',
      { label: 'Delete mod', icon: 'trash', danger: true, onClick: () => this.deleteMod(m) },
    ].filter(Boolean));
  }

  // ------------------------------------------------------------------ drawer
  /** Row click: toggles the drawer for that mod and starts a fresh navigation history. */
  select(name) {
    this.history = [];
    this.forward = [];
    if (this.selected === name) return this.closeDrawer();
    this.showMod(name);
  }

  /** Open a mod in the drawer (no toggling); makes sure its row is visible and scrolled to. */
  showMod(name) {
    const m = store.modByName(name);
    if (!m) return;
    this.selected = name;
    if (!this.visibleMods().some((x) => x.name === name)) {
      // Clear filters that would hide it, like the game does when jumping to a dependency.
      this.filter = 'all';
      this.query = '';
      this.searchInput.value = '';
      this.render();
    } else {
      this.renderRows();
    }
    this.renderDrawer(m);
    const row = this.tbody.querySelector(`tr[data-mod="${CSS.escape(name)}"]`);
    if (row) row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    this.drawer.scrollTop = 0;
  }

  /** Dependency click: jump to an installed mod, or open the portal page of a missing one. */
  goToDependency(name) {
    if (name === 'core') return;
    if (store.modByName(name)) {
      if (this.selected && this.selected !== name) this.history.push(this.selected);
      this.forward = [];
      this.showMod(name);
    } else {
      openModDetails(name);
    }
  }

  goBack() {
    const prev = this.history.pop();
    if (prev && store.modByName(prev)) {
      if (this.selected) this.forward.push(this.selected);
      this.showMod(prev);
    } else if (prev) this.goBack();
  }

  goForward() {
    const next = this.forward.pop();
    if (next && store.modByName(next)) {
      if (this.selected) this.history.push(this.selected);
      this.showMod(next);
    } else if (next) this.goForward();
  }

  closeDrawer() {
    this.history = [];
    this.forward = [];
    this.selected = null;
    this.layout.classList.remove('open');
    this.tbody.querySelectorAll('tr.selected').forEach((r) => r.classList.remove('selected'));
  }

  renderDrawer(m) {
    this.layout.classList.add('open');
    const upd = store.mods.updates[m.name];
    const byName = new Map(store.mods.mods.map((x) => [x.name, x]));
    const problems = this.problemsOf(m);
    const deps = (m.dependencies || []).map((raw) => {
      const mm = String(raw).trim().match(/^(\(\?\)|\?|!|~|\+)?\s*([^<>=!]+?)\s*(?:(<=|>=|<|>|=)\s*([\d.]+))?$/);
      if (!mm) return null;
      const [, prefix = '', name] = mm;
      const target = byName.get(name.trim());
      const recommended = prefix === '+';
      const optional = prefix === '?' || prefix === '(?)' || recommended;
      const incompatible = prefix === '!';
      let cls = 'ok'; let ic = 'check';
      if (incompatible) { cls = target && target.enabled ? 'bad' : 'opt'; ic = target && target.enabled ? 'alert' : 'x'; }
      else if (!target && name.trim() !== 'core') { cls = optional ? 'opt' : 'bad'; ic = optional ? 'circle' : 'x'; }
      else if (target && !target.enabled) { cls = optional ? 'opt' : 'bad'; ic = optional ? 'circle' : 'alert'; }
      const depName = name.trim();
      const builtin = depName === 'core' || depName === 'base' || Boolean(target && target.builtin);
      const type = depType(prefix, builtin);
      cls = `${cls}.${type.cls}`;
      const constraint = mm[3] ? `${mm[3]} ${mm[4]}` : '';
      const label = h('span.dep-label', { title: type.label }, depMarker(prefix, builtin),
        h('span.dep-name.mono', depName), constraint ? h('span.mono.faint', ` ${constraint}`) : null);
      const tag = recommended ? h('span.faint', 'recommended') : optional ? h('span.faint', prefix === '(?)' ? 'hidden optional' : 'optional') : incompatible ? h('span.faint', 'incompatible') : builtin ? h('span.faint', 'built-in') : null;
      if (depName === 'core') return h(`div.dep.${cls}`, icon(ic, 14), label, tag);
      return h(`button.dep.dep-link.${cls}`, {
        type: 'button',
        title: target ? `Go to ${target.title}` : `${depName} is not installed. View it on the mod portal`,
        on: { click: () => this.goToDependency(depName) },
      }, icon(ic, 14), label, tag, target ? null : h('span.dep-go', icon('external', 12)));
    }).filter(Boolean);

    const desc = h('div.md', { html: markdown(m.description) });
    wireLinks(desc, (name) => navigate('portal', `https://mods.factorio.com/mod/${encodeURIComponent(name)}`));

    const prev = this.history.length ? store.modByName(this.history[this.history.length - 1]) : null;
    clear(this.drawer).append(h('div.drawer-inner',
      prev ? h('button.btn.ghost.sm.drawer-back', { title: 'Back (or the back button on your mouse)', on: { click: () => this.goBack() } }, icon('left', 14), `Back to ${prev.title}`) : null,
      h('div.drawer-head', thumb(m.thumb, 'lg'), h('div', { style: { flex: 1, minWidth: 0 } },
        h('h2', m.title),
        h('div.muted', m.author ? `by ${m.author}` : ''),
        h('div.chips', { style: { marginTop: '8px' } },
          m.builtin ? h('span.badge.blue', 'Built-in') : h('span.badge.outline', `v${m.activeVersion}`),
          m.enabled ? h('span.badge.green', 'Enabled') : h('span.badge', 'Disabled'),
          upd ? h('span.badge.accent', `Update: ${upd.latest}`) : null)),
      h('button.btn.ghost.sm.icon', { title: 'Close', on: { click: () => this.closeDrawer() } }, icon('x'))),
      h('div.btn-row',
        m.name !== 'base' ? h(`button.btn${m.enabled ? '' : '.primary'}`, { on: { click: () => this.setEnabled([m], !m.enabled) } }, m.enabled ? 'Disable' : 'Enable') : null,
        upd ? h('button.btn.green', { on: { click: () => this.update([m.name]) } }, icon('up', 15), `Update to ${upd.latest}`) : null,
        !m.builtin ? h('button.btn', { on: { click: () => navigate('portal', `https://mods.factorio.com/mod/${encodeURIComponent(m.name)}`) } }, icon('globe', 15), 'Portal page') : null,
        !m.builtin ? h('button.btn', { on: { click: () => this.openChangelog(m) } }, icon('changelog', 15), 'Changelog') : null),
      problems.length ? h('div', h('div.section-title', 'Problems'),
        h('div.dep-list', problems.map((p) => (p.dep
          ? h('button.dep.dep-link.bad', { type: 'button', title: store.modByName(p.dep) ? `Go to ${p.dep}` : `View ${p.dep} on the mod portal`, on: { click: () => this.goToDependency(p.dep) } }, icon('alert', 14), h('span', p.text))
          : h('div.dep.bad', icon('alert', 14), p.text)))),
        problems.some((p) => ['missing', 'disabled', 'version'].includes(p.type))
          ? h('button.btn.sm', { style: { marginTop: '8px' }, on: { click: () => this.fixDeps(m) } }, icon('download', 13), 'Fix dependencies') : null) : null,
      deps.length ? h('div', h('div.section-title', 'Dependencies'), h('div.dep-list', deps)) : null,
      !m.builtin ? h('div', h('div.section-title', `Installed version${m.versions.length > 1 ? 's' : ''}`),
        m.versions.map((v) => h('div.version-row',
          h('span.mono', v.version),
          h('span.grow.faint', `${v.type === 'folder' ? 'folder' : fmtSize(v.size)} · Factorio ${v.info.factorio_version}`),
          (m.pinnedVersion === v.version || (!m.pinnedVersion && v === m.versions[0])) ? h('span.badge.green', 'active') : null,
          h('button.btn.sm.ghost.icon', { title: 'Show in folder', on: { click: () => call('showInFolder', v.file) } }, icon('folder', 14)),
          h('button.btn.sm.ghost.icon.danger', { title: 'Delete this version', on: { click: () => this.deleteMod(m, v.version) } }, icon('trash', 14))))) : null,
      m.description ? h('div', h('div.section-title', 'Description'), desc) : null,
    ));
  }

  /**
   * Changelog modal. "Installed" reads changelog.txt from the mod file (offline); "Latest on mod portal"
   * shows the newest changelog, with versions newer than the installed one marked New.
   */
  openChangelog(m) {
    const upd = store.mods.updates[m.name];
    const content = h('div.modal-body');
    const seg = h('div.seg');
    const cache = {};
    let source = upd ? 'portal' : 'installed';

    const load = async (src) => {
      source = src;
      for (const b of seg.children) b.classList.toggle('active', b.dataset.src === src);
      if (!cache[src]) {
        clear(content).append(h('div.empty', icon('refresh', 24, 'spin'), h('p', 'Loading changelog…')));
        try {
          cache[src] = src === 'installed'
            ? (await call('modChangelog', m.name)).text
            : ((await call('portalFull', m.name)).changelog || null);
        } catch (e) {
          cache[src] = { error: e.message };
        }
      }
      if (source !== src) return;
      const data = cache[src];
      clear(content);
      if (data && data.error) {
        content.append(h('div.empty', icon('alert', 26), h('h3', 'Could not load the changelog'), h('p', data.error)));
      } else if (!data) {
        content.append(h('div.empty', icon('changelog', 26),
          h('h3', src === 'installed' ? `Version ${m.activeVersion} has no changelog.txt` : 'No changelog on the mod portal'),
          src === 'installed' ? h('button.btn', { on: { click: () => load('portal') } }, icon('globe', 15), 'Try the mod portal') : null));
      } else {
        content.append(renderChangelog(data, { installed: m.activeVersion }));
      }
      content.scrollTop = 0;
    };

    seg.append(
      h('button', { 'data-src': 'installed', on: { click: () => load('installed') } }, `Installed (${m.activeVersion})`),
      h('button', { 'data-src': 'portal', on: { click: () => load('portal') } }, 'Latest on mod portal', upd ? h('span.badge.accent', upd.latest) : null));
    const body = h('div', { style: { display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1 } },
      h('div.cl-source', seg, upd ? h('span.muted', { style: { fontSize: '12.5px' } }, `Update available: ${upd.current} → ${upd.latest}`) : null),
      content);
    modal({ title: `Changelog: ${m.title}`, body, wide: true });
    load(source);
  }

  // ------------------------------------------------------------------ actions
  async setEnabled(mods, enabled, input) {
    try {
      store.set('mods', await call('setEnabled', mods.map((m) => ({ name: m.name, enabled }))));
    } catch (e) {
      if (input) input.checked = !enabled;
      errorToast(e);
    }
  }

  async bulkEnable(enabled) {
    const mods = this.visibleMods().filter((m) => m.name !== 'base' && m.enabled !== enabled);
    if (!mods.length) return;
    if (!await confirmDialog(`${enabled ? 'Enable' : 'Disable'} ${mods.length} mods?`, `This changes ${mods.length} entries in mod-list.json. A backup is kept.`, enabled ? 'Enable' : 'Disable')) return;
    await this.setEnabled(mods, enabled);
  }

  async rescan() {
    try { store.set('mods', await call('scanMods')); toast('Mods folder rescanned', 'success'); } catch (e) { errorToast(e); }
  }

  async checkUpdates() {
    try { store.set('mods', await call('checkUpdates')); } catch (e) { errorToast(e); }
    const n = Object.keys(store.mods.updates || {}).length;
    if (store.mods.updateCheck.status === 'done') toast(n ? `${n} update${n === 1 ? '' : 's'} available` : 'All mods are up to date', n ? 'info' : 'success');
  }

  async update(names) {
    try { await call('applyUpdates', names); } catch (e) { errorToast(e); }
  }

  async updateAll() {
    const names = Object.keys(store.mods.updates || {});
    if (!names.length) return;
    const list = h('div', { style: { maxHeight: '300px', overflow: 'auto' } },
      names.map((n) => { const u = store.mods.updates[n]; const m = store.modByName(n); return h('div.version-row', h('span.grow', m ? m.title : n), h('span.mono.faint', u.current), icon('right', 13), h('span.mono', u.latest)); }));
    if (!await confirmDialog(`Update ${names.length} mod${names.length === 1 ? '' : 's'}?`, list, 'Update all')) return;
    await this.update(names);
  }

  async fixDeps(m) {
    try { await call('fixDependencies', m.name); store.set('mods', await call('modsState')); } catch (e) { errorToast(e); }
  }

  async deleteMod(m, version = null) {
    const what = version ? `${m.title} ${version}` : `${m.title}${m.versions.length > 1 ? ` (all ${m.versions.length} versions)` : ''}`;
    if (!await confirmDialog('Delete mod?', `Move ${what} to the Recycle Bin?`, 'Delete', 'danger')) return;
    try {
      store.set('mods', await call('deleteMod', m.name, version));
      toast(`Deleted ${what}`, 'success');
      if (!store.modByName(m.name)) this.closeDrawer();
    } catch (e) { errorToast(e); }
  }

  async saveAsCollection() {
    const name = await promptDialog('Save as collection', 'Collection name', `My mods ${new Date().toLocaleDateString()}`, 'Create');
    if (!name) return;
    try {
      const c = await call('collectionFromCurrent', name);
      toast(`Created collection "${c.name}" with ${c.mods.length} mods`, 'success');
      navigate('collections', c.id);
    } catch (e) { errorToast(e); }
  }
}

function shortProblem(p) {
  switch (p.type) {
    case 'missing': return `needs ${p.dep}`;
    case 'disabled': return `${p.dep} off`;
    case 'version': return `${p.dep} version`;
    case 'conflict': return `conflicts ${p.dep}`;
    case 'game-version': return 'wrong game version';
    default: return 'problem';
  }
}
