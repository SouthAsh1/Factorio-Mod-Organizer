// Native mod portal browser: search / filter / sort the full mod list, details modal, install.
import { h, icon, call, clear, errorToast, thumb, fmtCompact, fmtAgo, fmtDate, debounce, modal, markdown, wireLinks, CATEGORIES, compareVersions, majorMinor, renderChangelog, depType, depMarker } from '../lib.js';
import { store, navigate, installMod } from '../app.js';

const PAGE = 60;

export class BrowseView {
  constructor(container) {
    this.container = container;
    this.all = [];
    this.filtered = [];
    this.shown = 0;
    this.thumbs = new Map();
    this.pendingThumbs = new Set();
    this.query = '';
    this.category = '';
    this.sort = 'downloads';
    this.hideInstalled = false;
    this.loaded = false;
    this.build();
    store.on('mods', () => this.refreshButtons());
  }

  build() {
    this.subEl = h('div.sub', 'Loading mod list…');
    this.refreshBtn = h('button.btn', { on: { click: () => this.load(true) } }, icon('refresh', 15), 'Refresh list');
    const header = h('div.view-header', h('div', h('h1', 'Browse Mods'), this.subEl), h('div.spacer'), this.refreshBtn);

    this.searchInput = h('input.input', { placeholder: 'Search by name, author or summary…', type: 'search' });
    this.searchInput.addEventListener('input', debounce(() => { this.query = this.searchInput.value.trim().toLowerCase(); this.apply(); }, 150));
    this.catSel = h('select.select', h('option', { value: '' }, 'All categories'),
      Object.entries(CATEGORIES).map(([k, v]) => h('option', { value: k }, v)));
    this.catSel.addEventListener('change', () => { this.category = this.catSel.value; this.apply(); });
    this.sortSel = h('select.select',
      h('option', { value: 'downloads' }, 'Most downloaded'),
      h('option', { value: 'updated' }, 'Recently updated'),
      h('option', { value: 'trending' }, 'Highest score'),
      h('option', { value: 'name' }, 'Name (A–Z)'));
    this.sortSel.addEventListener('change', () => { this.sort = this.sortSel.value; this.apply(); });
    const hide = h('input', { type: 'checkbox' });
    hide.addEventListener('change', () => { this.hideInstalled = hide.checked; this.apply(); });

    const toolbar = h('div.toolbar',
      h('div.search', icon('search', 15), this.searchInput),
      this.catSel, this.sortSel,
      h('label.check', hide, 'Hide installed'));

    this.grid = h('div.grid');
    this.more = h('div.load-more');
    this.body = h('div.view-body', this.grid, this.more);
    this.body.addEventListener('scroll', () => {
      if (this.body.scrollTop + this.body.clientHeight > this.body.scrollHeight - 600) this.renderMore();
    });
    this.thumbObserver = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        const name = e.target.dataset.mod;
        this.thumbObserver.unobserve(e.target);
        if (!this.thumbs.has(name)) this.pendingThumbs.add(name);
      }
      this.flushThumbs();
    }, { root: this.body, rootMargin: '200px' });
    this.container.append(header, toolbar, this.body);
  }

  show(arg) {
    if (!this.loaded) this.load(false);
    if (arg && arg.search) { this.searchInput.value = arg.search; this.query = arg.search.toLowerCase(); this.apply(); }
    // Opened from elsewhere (e.g. a collection) to inspect one mod: show its details right away.
    if (arg && arg.open) openModDetails(arg.open, { title: arg.title, thumbUrl: this.thumbs.get(arg.open) });
  }

  async load(force) {
    this.refreshBtn.disabled = true;
    clear(this.refreshBtn).append(icon('refresh', 15, 'spin'), 'Loading…');
    try {
      const res = await call('portalList', force);
      this.all = res.mods;
      this.loaded = true;
      const gv = store.env ? majorMinor(store.env.gameVersion) : '';
      this.subEl.textContent = `${this.all.length.toLocaleString()} mods for Factorio ${gv} · list fetched ${fmtAgo(res.fetchedAt)}${res.stale ? ' (offline copy)' : ''}`;
      this.apply();
    } catch (e) {
      this.subEl.textContent = 'Could not load the mod list';
      clear(this.grid);
      this.grid.append(h('div.empty', { style: { gridColumn: '1/-1' } }, icon('alert', 30), h('h3', 'Mod portal unreachable'), h('p', e.message)));
    } finally {
      this.refreshBtn.disabled = false;
      clear(this.refreshBtn).append(icon('refresh', 15), 'Refresh list');
    }
  }

  apply() {
    const q = this.query;
    const terms = q ? q.split(/\s+/) : [];
    const installed = new Set(store.mods.mods.map((m) => m.name));
    let list = this.all.filter((m) => {
      if (this.category && m.category !== this.category) return false;
      if (this.hideInstalled && installed.has(m.name)) return false;
      if (terms.length) {
        const hay = `${m.title} ${m.name} ${m.owner} ${m.summary}`.toLowerCase();
        return terms.every((t) => hay.includes(t));
      }
      return true;
    });
    const rank = (m) => {
      if (!q) return 0;
      const t = m.title.toLowerCase(); const n = m.name.toLowerCase();
      if (t === q || n === q) return 3;
      if (t.startsWith(q) || n.startsWith(q)) return 2;
      if (t.includes(q) || n.includes(q)) return 1;
      return 0;
    };
    const sorters = {
      downloads: (a, b) => b.downloads - a.downloads,
      updated: (a, b) => String(b.latest && b.latest.released_at).localeCompare(String(a.latest && a.latest.released_at)),
      trending: (a, b) => b.score - a.score,
      name: (a, b) => a.title.localeCompare(b.title),
    };
    list.sort((a, b) => (rank(b) - rank(a)) || sorters[this.sort](a, b));
    this.filtered = list;
    this.shown = 0;
    clear(this.grid);
    this.body.scrollTop = 0;
    if (!list.length) {
      this.grid.append(h('div.empty', { style: { gridColumn: '1/-1' } }, icon('search', 30), h('h3', 'No mods found'), h('p', 'Try a different search or category.')));
    }
    this.renderMore();
  }

  renderMore() {
    if (this.shown >= this.filtered.length) { this.more.textContent = this.filtered.length ? `${this.filtered.length.toLocaleString()} mods` : ''; return; }
    const slice = this.filtered.slice(this.shown, this.shown + PAGE);
    this.shown += slice.length;
    const frag = document.createDocumentFragment();
    for (const m of slice) frag.append(this.card(m));
    this.grid.append(frag);
    this.more.textContent = `Showing ${this.shown.toLocaleString()} of ${this.filtered.length.toLocaleString()}`;
  }

  card(m) {
    const th = thumb(this.thumbs.get(m.name) || null);
    th.dataset.mod = m.name;
    if (!this.thumbs.has(m.name)) this.thumbObserver.observe(th);
    const btnSlot = h('span.btn-slot', { 'data-mod': m.name }, this.actionButton(m));
    return h('div.card', { 'data-mod': m.name, on: { click: () => this.openDetails(m) } },
      h('div.card-head', th, h('div', { style: { minWidth: 0 } },
        h('div.card-title', m.title),
        h('div.card-owner', `by ${m.owner}`))),
      h('div.card-summary', m.summary),
      h('div.card-foot',
        h('span.stat', { title: 'Downloads' }, icon('download', 13), fmtCompact(m.downloads)),
        m.latest ? h('span.stat', { title: fmtDate(m.latest.released_at) }, icon('clock', 13), fmtAgo(m.latest.released_at)) : null,
        h('span.spacer'),
        btnSlot));
  }

  actionButton(m) {
    const inst = store.modByName(m.name);
    const upd = store.mods.updates[m.name];
    const busy = store.downloads.some((d) => d.name === m.name && ['queued', 'downloading', 'verifying'].includes(d.status));
    const stop = (fn) => (e) => { e.stopPropagation(); fn(); };
    if (busy) return h('button.btn.sm', { disabled: true }, icon('refresh', 13, 'spin'), 'Downloading');
    if (upd) return h('button.btn.sm.green', { on: { click: stop(() => call('applyUpdates', [m.name]).catch(errorToast)) } }, icon('up', 13), 'Update');
    if (inst && inst.versions.length) {
      const newer = m.latest && compareVersions(m.latest.version, inst.versions[0].version) > 0;
      return h('span.badge.green', icon('check', 11), newer ? `Installed ${inst.versions[0].version}` : 'Installed');
    }
    return h('button.btn.sm.primary', { on: { click: stop(() => installMod(m.name)) } }, icon('download', 13), 'Install');
  }

  refreshButtons() {
    for (const slot of this.grid.querySelectorAll('.btn-slot')) {
      const m = this.all.find((x) => x.name === slot.dataset.mod);
      if (m) clear(slot).append(this.actionButton(m));
    }
  }

  flushThumbs = debounce(async () => {
    const names = [...this.pendingThumbs].slice(0, 24);
    names.forEach((n) => this.pendingThumbs.delete(n));
    if (!names.length) return;
    try {
      const res = await call('portalThumbs', names);
      for (const [name, url] of Object.entries(res)) {
        this.thumbs.set(name, url);
        if (!url) continue;
        for (const el of this.grid.querySelectorAll(`.thumb[data-mod="${CSS.escape(name)}"]`)) {
          const img = h('img', { src: url, alt: '' });
          img.onerror = () => img.remove();
          clear(el).append(img);
        }
      }
    } catch { /* thumbnails are cosmetic */ }
    if (this.pendingThumbs.size) this.flushThumbs();
  }, 80);

  async openDetails(m) {
    return openModDetails(m.name, { title: m.title, owner: m.owner, thumbUrl: this.thumbs.get(m.name) });
  }
}

// --------------------------------------------------------------------------- gallery

/** Full-screen image viewer on top of everything; arrow keys / Esc work, Esc doesn't close the modal below. */
function openLightbox(images, start) {
  let i = start;
  const img = h('img', { alt: '' });
  const count = h('div.gv-count');
  const multi = images.length > 1;
  const set = (k) => {
    i = (k + images.length) % images.length;
    img.src = images[i].url;
    count.textContent = `${i + 1} / ${images.length}`;
  };
  const close = () => { box.remove(); window.removeEventListener('keydown', onKey, true); };
  const onKey = (e) => {
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowLeft' && multi) set(i - 1);
    else if (e.key === 'ArrowRight' && multi) set(i + 1);
    else return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  const nav = (dir) => h(`button.gv-nav.${dir < 0 ? 'prev' : 'next'}`, {
    title: dir < 0 ? 'Previous image' : 'Next image',
    on: { click: (e) => { e.stopPropagation(); set(i + dir); } },
  }, icon(dir < 0 ? 'left' : 'right', 22));
  const box = h('div.lightbox', { on: { click: (e) => { if (e.target === box) close(); } } },
    img,
    multi ? nav(-1) : null,
    multi ? nav(1) : null,
    multi ? count : null,
    h('div.lightbox-tools',
      h('button.btn.sm', { title: 'Open the original image in your browser', on: { click: () => call('openExternal', images[i].url) } }, icon('external', 14), 'Original'),
      h('button.btn.sm.icon', { title: 'Close (Esc)', on: { click: close } }, icon('x'))));
  set(start);
  document.body.append(box);
  window.addEventListener('keydown', onKey, true);
}

/** The mod portal's screenshot carousel: a large image with a thumbnail strip underneath. */
function galleryViewer(images) {
  let i = 0;
  const main = h('img', { alt: '', title: 'Click to enlarge', on: { click: () => openLightbox(images, i) } });
  const count = h('div.gv-count');
  const multi = images.length > 1;
  const thumbs = images.map((img, k) => h('button.gv-thumb', { title: `Image ${k + 1}`, on: { click: () => set(k) } },
    h('img', { src: img.thumb_url || img.url, alt: '', loading: 'lazy' })));
  const set = (k) => {
    i = (k + images.length) % images.length;
    main.src = images[i].url;
    count.textContent = `${i + 1} / ${images.length}`;
    thumbs.forEach((t, n) => t.classList.toggle('active', n === i));
    thumbs[i].scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };
  const nav = (dir) => h(`button.gv-nav.${dir < 0 ? 'prev' : 'next'}`, {
    title: dir < 0 ? 'Previous image' : 'Next image',
    on: { click: () => set(i + dir) },
  }, icon(dir < 0 ? 'left' : 'right', 20));
  const el = h('div.gv',
    h('div.gv-stage', main, multi ? nav(-1) : null, multi ? nav(1) : null, multi ? count : null),
    multi ? h('div.gv-strip', thumbs) : null);
  main.src = images[0].url;
  if (multi) { count.textContent = `1 / ${images.length}`; thumbs[0].classList.add('active'); }
  return el;
}

// --------------------------------------------------------------------------- dependencies

const DEP_RE = /^(\(\?\)|\?|!|~|\+)?\s*([^<>=!]+?)\s*(?:(<=|>=|<|>|=)\s*([\d.]+))?$/;
const ALWAYS_BUILTIN = new Set(['core', 'base']);

function parseDep(raw) {
  const m = String(raw).trim().match(DEP_RE);
  if (!m) return null;
  const [, prefix = '', name, op, ver] = m;
  const kind = prefix === '!' ? 'incompatible'
    : prefix === '+' ? 'recommended'
      : prefix === '?' ? 'optional'
        : prefix === '(?)' ? 'hidden'
          : 'required';
  return { raw, prefix, name: name.trim(), kind, constraint: op ? `${op} ${ver}` : '' };
}

function versionOk(have, op, want) {
  const c = compareVersions(have, want);
  return { '<': c < 0, '<=': c <= 0, '=': c === 0, '>=': c >= 0, '>': c > 0 }[op] ?? true;
}

/** Dependencies tab: grouped like the game's mod info panel; each mod is a link to its details. */
function dependencyList(release, onOpen) {
  const deps = ((release && release.info_json && release.info_json.dependencies) || []).map(parseDep).filter(Boolean);
  if (!deps.length) return h('div.empty', icon('check', 26), h('h3', 'No dependencies'), h('p', 'Only needs the base game.'));

  const row = (d) => {
    const inst = store.modByName(d.name);
    const builtin = ALWAYS_BUILTIN.has(d.name) || (inst && inst.builtin);
    const ver = inst && (inst.activeVersion || (inst.versions[0] && inst.versions[0].version));
    const [op, want] = d.constraint ? d.constraint.split(' ') : [];
    const verBad = inst && ver && op && !builtin && !versionOk(ver, op, want);

    let cls = 'ok'; let ic = 'check'; let status; let badge = 'green';
    if (d.kind === 'incompatible') {
      if (inst && inst.enabled) { cls = 'bad'; ic = 'alert'; status = 'Conflicts with an enabled mod'; badge = 'red'; }
      else { cls = 'opt'; ic = 'x'; status = inst ? 'Installed, disabled' : 'Not installed'; badge = 'outline'; }
    } else if (builtin) {
      status = inst && !inst.enabled ? 'Built-in, disabled' : 'Built-in'; badge = inst && !inst.enabled ? 'yellow' : 'blue';
    } else if (inst) {
      if (verBad) { cls = 'bad'; ic = 'alert'; status = `Installed ${ver}, needs ${d.constraint}`; badge = 'yellow'; }
      else if (!inst.enabled) { cls = d.kind === 'required' ? 'bad' : 'opt'; ic = 'alert'; status = `Installed ${ver}, disabled`; badge = 'yellow'; }
      else status = `Installed ${ver}`;
    } else if (d.kind === 'required') {
      cls = 'bad'; ic = 'download'; status = 'Will be installed'; badge = 'yellow';
    } else {
      cls = 'opt'; ic = 'circle'; status = 'Not installed'; badge = 'outline';
    }

    const title = inst && inst.title && inst.title !== d.name ? inst.title : null;
    const type = depType(d.prefix, builtin);
    cls = `${cls}.${type.cls}`;
    const parts = [
      icon(ic, 15),
      depMarker(d.prefix, builtin),
      h('span.dep-name', title || d.name),
      title ? h('span.faint.mono', d.name) : null,
      d.constraint ? h('span.mono.faint', d.constraint) : null,
    ];
    if (builtin) return h(`div.dep.${cls}`, ...parts, h('span.dep-go', h(`span.badge.${badge}`, status)));
    return h(`button.dep.dep-link.${cls}`, {
      type: 'button',
      title: `Show ${title || d.name}`,
      on: { click: () => onOpen(d.name, title) },
    }, ...parts, h('span.dep-go', h(`span.badge.${badge}`, status), icon('right', 14)));
  };

  const groups = [
    ['Required', deps.filter((d) => d.kind === 'required'), 'k-required'],
    ['Optional', deps.filter((d) => d.kind === 'optional' || d.kind === 'hidden'), 'k-optional'],
    ['Recommended', deps.filter((d) => d.kind === 'recommended'), 'k-recommended'],
    ['Incompatible', deps.filter((d) => d.kind === 'incompatible'), 'k-conflict'],
  ].filter(([, list]) => list.length);

  return h('div',
    h('p.muted', { style: { marginTop: 0 } }, `Dependencies of version ${release.version}. Click a mod to see its details.`),
    groups.map(([label, list, kcls]) => h(`div.dep-group.${kcls}`,
      h('div.section-title', h('span.dep-dot'), `${label} (${list.length})`),
      h('div.dep-list.lg', list.map(row)))));
}

// --------------------------------------------------------------------------- details modal

/**
 * Details modal for any portal mod. Exported so other views can reuse it.
 * Clicking a dependency or a mod link opens that mod inside the same modal, with a Back button.
 */
export function openModDetails(name, hint = {}) {
  const head = h('div.modal-head');
  const tabs = h('div.tabs');
  const body = h('div.modal-body');
  const wrap = h('div', { style: { display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1 } }, tabs, body);
  const p = modal({ wide: true, header: head, body: wrap });
  const close = () => { const m = head.closest('.modal'); if (m && m._close) m._close(null); };

  const history = [];
  let current = null;
  let unsub = null;
  let token = 0;
  p.then(() => { token++; if (unsub) unsub(); });

  const go = (n, title) => {
    if (current && current.name === n) return;
    if (current) history.push(current);
    load(n, { title });
  };
  const back = () => { const prev = history.pop(); if (prev) load(prev.name, prev.hint); };

  async function load(n, hn = {}) {
    const my = ++token;
    if (unsub) { unsub(); unsub = null; }
    current = { name: n, hint: { ...hn } };

    const prev = history[history.length - 1];
    const actions = h('div.btn-row');
    const thumbEl = thumb(hn.thumbUrl || null, 'lg');
    const titleEl = h('h2', hn.title || n);
    const subEl = h('div.muted', hn.owner ? `by ${hn.owner}` : '');
    clear(head).append(
      thumbEl,
      h('div', { style: { flex: 1, minWidth: 0 } },
        prev ? h('button.btn.ghost.sm.modal-back', { on: { click: back } }, icon('left', 14), `Back to ${prev.hint.title || prev.name}`) : null,
        titleEl, subEl,
        h('div', { style: { marginTop: '10px' } }, actions)),
      h('button.btn.ghost.sm.icon', { title: 'Close', on: { click: close } }, icon('x')));
    clear(tabs);
    clear(body).append(h('div.empty', icon('refresh', 26, 'spin'), h('p', 'Loading…')));

    let full;
    try {
      full = await call('portalFull', n);
    } catch (e) {
      if (my !== token) return;
      const inst = store.modByName(n);
      clear(body).append(h('div.empty', icon('alert', 28), h('h3', 'Could not load mod details'),
        h('p', inst && inst.builtin ? `${n} is part of the game and isn't on the mod portal.` : e.message)));
      return;
    }
    if (my !== token) return;

    current.hint = { title: full.title, owner: full.owner, thumbUrl: full.thumbnail_url };
    if (full.thumbnail_url) clear(thumbEl).append(h('img', { src: full.thumbnail_url, alt: '' }));
    titleEl.textContent = full.title;
    subEl.textContent = `by ${full.owner} · ${fmtCompact(full.downloads_count)} downloads${full.category ? ' · ' + (CATEGORIES[full.category] || full.category) : ''}`;

    const gv = store.env.gameVersion;
    const releases = [...(full.releases || [])].sort((a, b) => compareVersions(b.version, a.version));
    const compatible = releases.filter((r) => r.info_json && majorMinor(r.info_json.factorio_version) === majorMinor(gv));
    const latest = compatible[0];
    const depRelease = latest || releases[0];

    const renderActions = () => {
      clear(actions);
      const inst = store.modByName(n);
      const upd = store.mods.updates[n];
      if (upd) actions.append(h('button.btn.green', { on: { click: () => call('applyUpdates', [n]).catch(errorToast) } }, icon('up', 15), `Update to ${upd.latest}`));
      else if (inst && inst.versions.length) actions.append(h('span.badge.green', { style: { height: '30px', padding: '0 12px' } }, icon('check', 13), `Installed ${inst.versions.map((v) => v.version).join(', ')}`));
      else if (latest) actions.append(h('button.btn.primary', { on: { click: () => installMod(n) } }, icon('download', 15), `Install ${latest.version}`));
      else actions.append(h('span.badge.yellow', { style: { height: '30px', padding: '0 12px' } }, `No release for Factorio ${majorMinor(gv)}`));
      actions.append(...[
        h('button.btn', { on: { click: () => { close(); navigate('portal', `https://mods.factorio.com/mod/${encodeURIComponent(n)}`); } } }, icon('globe', 15), 'Open in Mod Portal tab'),
        full.source_url ? h('button.btn.ghost', { on: { click: () => call('openExternal', full.source_url) } }, icon('external', 15), 'Source') : null,
        full.homepage ? h('button.btn.ghost', { on: { click: () => call('openExternal', full.homepage) } }, icon('link', 15), 'Homepage') : null,
      ].filter(Boolean));
    };

    const depCount = ((depRelease && depRelease.info_json && depRelease.info_json.dependencies) || []).length;
    const images = (full.images || []).filter((img) => img.url);
    const views = {
      Description: {
        label: 'Description',
        render: () => {
          const md = h('div.md', { html: markdown(full.description || full.summary || '') });
          wireLinks(md, (target) => go(target));
          return h('div', { style: { display: 'grid', gap: '18px' } }, images.length ? galleryViewer(images) : null, md);
        },
      },
      Releases: {
        label: 'Releases',
        render: () => h('div', releases.map((r) => {
          const fv = r.info_json && r.info_json.factorio_version;
          const ok = fv && majorMinor(fv) === majorMinor(gv);
          const inst = store.modByName(n);
          const have = inst && inst.versions.some((v) => v.version === r.version);
          return h('div.release-row',
            h('span.mono', r.version),
            h(`span.badge.${ok ? 'green' : 'outline'}`, fv || '?'),
            h('span.muted', fmtDate(r.released_at)),
            have ? h('span.badge.green', 'Installed') : h('button.btn.sm', { on: { click: () => installMod(n, { version: r.version, gameVersion: fv ? `${fv}.0` : undefined }) } }, icon('download', 13), 'Install'));
        })),
      },
      Changelog: {
        label: 'Changelog',
        render: () => renderChangelog(full.changelog, { installed: store.modByName(n)?.activeVersion || null }),
      },
      Dependencies: {
        label: depCount ? `Dependencies (${depCount})` : 'Dependencies',
        render: () => dependencyList(depRelease, go),
      },
    };
    let active = 'Description';
    const show = (k) => {
      active = k;
      for (const b of tabs.children) b.classList.toggle('active', b.dataset.tab === k);
      clear(body).append(views[k].render());
      body.scrollTop = 0;
    };
    for (const [k, v] of Object.entries(views)) tabs.append(h('button', { 'data-tab': k, on: { click: () => show(k) } }, v.label));

    renderActions();
    unsub = store.on('mods', () => {
      renderActions();
      // Installed/enabled state shows in these tabs too; keep them current without losing scroll.
      if (active === 'Dependencies' || active === 'Releases') {
        const top = body.scrollTop; clear(body).append(views[active].render()); body.scrollTop = top;
      }
    });
    show('Description');
  }

  load(name, hint);
  return p;
}
