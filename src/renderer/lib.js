// Shared renderer helpers: DOM builder, icons, dialogs, formatting, markdown.

export async function call(method, ...args) {
  try {
    return await window.api.call(method, ...args);
  } catch (e) {
    const msg = String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    throw new Error(msg);
  }
}

/** h('div.class#id', {attrs, on:{click}}, ...children) */
export function h(sel, attrs, ...children) {
  if (attrs == null || typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs)) {
    if (attrs != null) children.unshift(attrs);
    attrs = {};
  }
  const m = sel.match(/^([a-z0-9-]+)?((?:[.#][\w-]+)*)$/i);
  const el = document.createElement((m && m[1]) || 'div');
  if (m && m[2]) {
    for (const part of m[2].match(/[.#][\w-]+/g)) {
      if (part[0] === '.') el.classList.add(part.slice(1)); else el.id = part.slice(1);
    }
  }
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'on') for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
    else if (k === 'class') el.className += (el.className ? ' ' : '') + v;
    else if (k === 'style' && typeof v === 'object') for (const [p, val] of Object.entries(v)) { if (p.startsWith('--')) el.style.setProperty(p, val); else el.style[p] = val; }
    else if (k === 'html') el.innerHTML = v;
    else if (k in el && k !== 'list' && typeof v !== 'string') el[k] = v;
    else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'selected') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children) {
    if (c == null || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function clear(el) { while (el.firstChild) el.firstChild.remove(); return el; }

// --------------------------------------------------------------------------- icons
const ICONS = {
  box: '<path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><path d="M3.27 6.96 12 12.01l8.73-5.05M12 22.08V12"/>',
  compass: '<circle cx="12" cy="12" r="10"/><path d="m16.24 7.76-2.12 6.36-6.36 2.12 2.12-6.36 6.36-2.12z"/>',
  globe: '<circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>',
  layers: '<path d="m12 2 10 5-10 5L2 7l10-5z"/><path d="m2 17 10 5 10-5M2 12l10 5 10-5"/>',
  save: '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><path d="M17 21v-8H7v8M7 3v5h8"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5M12 15V3"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m17 8-5-5-5 5M12 3v12"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
  refresh: '<path d="M23 4v6h-6M1 20v-6h6"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/>',
  play: '<path d="m5 3 14 9-14 9V3z"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  alert: '<path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><path d="M12 9v4M12 17h.01"/>',
  up: '<path d="M12 19V5M5 12l7-7 7 7"/>',
  trash: '<path d="M3 6h18M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6M10 11v6M14 11v6M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>',
  folder: '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>',
  external: '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6M15 3h6v6M10 14 21 3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  lock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  unlock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/>',
  left: '<path d="m15 18-6-6 6-6"/>',
  right: '<path d="m9 18 6-6-6-6"/>',
  home: '<path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M9 22V12h6v10"/>',
  copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  more: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/>',
  circle: '<circle cx="12" cy="12" r="9"/>',
  zap: '<path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/>',
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  user: '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  history: '<path d="M3 3v5h5"/><path d="M3.05 13A9 9 0 1 0 6 5.3L3 8"/><path d="M12 7v5l4 2"/>',
  changelog: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M16 13H8M16 17H8M10 9H8"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
};

export function icon(name, size = 16, cls = '') {
  const span = document.createElement('span');
  span.style.display = 'inline-flex';
  span.innerHTML = `<svg class="${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;
  return span.firstChild;
}

// --------------------------------------------------------------------------- formatting
export function fmtNum(n) { return new Intl.NumberFormat().format(n || 0); }
export function fmtCompact(n) { return new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(n || 0); }
export function fmtSize(b) {
  if (!b) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(u.length - 1, Math.floor(Math.log(b) / Math.log(1024)));
  return `${(b / 1024 ** i).toFixed(i ? 1 : 0)} ${u[i]}`;
}
export function fmtDate(t) { return t ? new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : ''; }
export function fmtAgo(t) {
  if (!t) return '';
  const s = (Date.now() - new Date(t).getTime()) / 1000;
  if (s < 60) return 'just now';
  const units = [[60, 'minute'], [24, 'hour'], [30, 'day'], [12, 'month'], [Infinity, 'year']];
  let v = s / 60;
  for (const [n, name] of units) {
    if (v < n) { const r = Math.floor(v); return `${r} ${name}${r === 1 ? '' : 's'} ago`; }
    v /= n;
  }
  return '';
}
export function majorMinor(v) { const [a = 0, b = 0] = String(v || '').split('.').map(Number); return `${a}.${b}`; }
export function compareVersions(a, b) {
  const pa = String(a || '0').split('.').map(Number); const pb = String(b || '0').split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) { const d = (pa[i] || 0) - (pb[i] || 0); if (d) return d < 0 ? -1 : 1; }
  return 0;
}
export function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

export const CATEGORIES = {
  'no-category': 'No category', content: 'Content', overhaul: 'Overhaul', tweaks: 'Tweaks', utilities: 'Utilities',
  scenarios: 'Scenarios', 'mod-packs': 'Mod packs', localizations: 'Localizations', internal: 'Internal',
};

export function thumb(url, size = '') {
  const el = h(`div.thumb${size ? '.' + size : ''}`);
  if (url) {
    const img = h('img', { src: url, alt: '', loading: 'lazy' });
    img.onerror = () => { img.remove(); el.append(icon('box', 18)); };
    el.append(img);
  } else el.append(icon('box', size === 'lg' ? 34 : 18));
  return el;
}

export function toggle(checked, onChange, { disabled = false, title = '' } = {}) {
  const input = h('input', { type: 'checkbox', checked, disabled, 'aria-label': title || 'Enabled' });
  input.addEventListener('click', (e) => e.stopPropagation());
  input.addEventListener('change', () => onChange(input.checked, input));
  return h('label.switch', { title, on: { click: (e) => e.stopPropagation() } }, input, h('span'));
}

// --------------------------------------------------------------------------- toasts
export function toast(message, kind = 'info', ms = 4500) {
  const el = h(`div.toast.${kind}`, message);
  document.getElementById('toasts').append(el);
  setTimeout(() => { el.style.transition = 'opacity .3s'; el.style.opacity = '0'; setTimeout(() => el.remove(), 320); }, ms);
}

export function errorToast(e) { toast(e.message || String(e), 'error', 7000); }

// --------------------------------------------------------------------------- modal
export function modal({ title, body, actions = [], wide = false, header = null, onClose = null }) {
  return new Promise((resolve) => {
    const root = document.getElementById('modal-root');
    const close = (value) => {
      backdrop.remove();
      document.removeEventListener('keydown', onKey);
      if (onClose) onClose();
      resolve(value);
    };
    const onKey = (e) => { if (e.key === 'Escape') close(null); };
    const foot = actions.length ? h('div.modal-foot', actions.map((a) => {
      const b = h(`button.btn${a.kind ? '.' + a.kind : ''}`, { on: { click: async () => {
        if (a.onClick) {
          b.disabled = true;
          try {
            const r = await a.onClick();
            if (r === false) { b.disabled = false; return; }
            close(r === undefined ? a.value : r);
          } catch (e) { b.disabled = false; errorToast(e); }
        } else close(a.value);
      } } }, a.label);
      return b;
    })) : null;
    const box = h(`div.modal${wide ? '.wide' : ''}`, { role: 'dialog', 'aria-modal': 'true' },
      header || h('div.modal-head', h('h2', title), h('button.btn.ghost.sm.icon', { title: 'Close', on: { click: () => close(null) } }, icon('x'))),
      body instanceof Node ? body : h('div.modal-body', body),
      foot);
    const backdrop = h('div.backdrop', { on: { mousedown: (e) => { if (e.target === backdrop) close(null); } } }, box);
    root.append(backdrop);
    document.addEventListener('keydown', onKey);
    const focusable = box.querySelector('input, textarea, select');
    if (focusable) setTimeout(() => focusable.focus(), 30);
    box._close = close;
  });
}

export function confirmDialog(title, message, okLabel = 'OK', kind = 'primary') {
  return modal({
    title,
    body: h('div.modal-body', typeof message === 'string' ? h('p', { style: { margin: 0 } }, message) : message),
    actions: [{ label: 'Cancel', value: false }, { label: okLabel, kind, value: true }],
  }).then(Boolean);
}

export function promptDialog(title, label, value = '', okLabel = 'Save', extra = null) {
  const input = h('input.input', { value, style: { width: '100%' } });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.closest('.modal').querySelector('.modal-foot .btn.primary').click(); });
  return modal({
    title,
    body: h('div.modal-body', h('div.field', h('label', label), input), extra),
    actions: [{ label: 'Cancel', value: null }, { label: okLabel, kind: 'primary', onClick: () => input.value.trim() || false }],
  });
}

// --------------------------------------------------------------------------- popup menu
export function popupMenu(anchor, items) {
  document.querySelectorAll('.menu').forEach((m) => m.remove());
  const menu = h('div.menu', items.map((it) => it === '-' ? h('hr') : h(`button${it.danger ? '.danger' : ''}`, {
    disabled: it.disabled,
    on: { click: () => { menu.remove(); it.onClick(); } },
  }, it.icon ? icon(it.icon, 15) : null, it.label)));
  document.body.append(menu);
  const r = anchor.getBoundingClientRect();
  const mw = menu.offsetWidth; const mh = menu.offsetHeight;
  menu.style.left = `${Math.max(8, Math.min(r.right - mw, window.innerWidth - mw - 8))}px`;
  menu.style.top = `${r.bottom + mh + 4 > window.innerHeight ? r.top - mh - 4 : r.bottom + 4}px`;
  const off = (e) => { if (!menu.contains(e.target)) { menu.remove(); document.removeEventListener('mousedown', off, true); } };
  setTimeout(() => document.addEventListener('mousedown', off, true));
}

// --------------------------------------------------------------------------- markdown (small, safe subset)
function esc(s) { return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function safeUrl(u) { return /^https?:\/\//i.test(u) ? u : null; }

function inline(text) {
  let s = esc(text);
  const codes = [];
  s = s.replace(/`([^`]+)`/g, (_, c) => { codes.push(c); return `\u0000${codes.length - 1}\u0000`; });
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g, (m, alt, url) => {
    const u = safeUrl(url.replace(/&amp;/g, '&'));
    return u ? `<img src="${esc(u)}" alt="${alt}" loading="lazy">` : '';
  });
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g, (m, label, url) => {
    const u = safeUrl(url.replace(/&amp;/g, '&'));
    return u ? `<a href="${esc(u)}">${label}</a>` : label;
  });
  s = s.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, (m, pre, url) => `${pre}<a href="${url}">${url}</a>`);
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/__([^_]+)__/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>');
  s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  s = s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[i]}</code>`);
  return s;
}

export function markdown(src) {
  const lines = String(src || '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let i = 0;
  let para = [];
  const flush = () => { if (para.length) { out.push(`<p>${inline(para.join(' '))}</p>`); para = []; } };
  while (i < lines.length) {
    const line = lines[i];
    if (/^```/.test(line)) {
      flush();
      const buf = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
      i++;
      out.push(`<pre><code>${esc(buf.join('\n'))}</code></pre>`);
      continue;
    }
    let m;
    if ((m = line.match(/^(#{1,6})\s+(.*)$/))) { flush(); const n = Math.min(4, m[1].length); out.push(`<h${n}>${inline(m[2])}</h${n}>`); i++; continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { flush(); out.push('<hr>'); i++; continue; }
    if (/^\s*>/.test(line)) {
      flush();
      const buf = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) buf.push(lines[i++].replace(/^\s*>\s?/, ''));
      out.push(`<blockquote>${markdown(buf.join('\n'))}</blockquote>`);
      continue;
    }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      flush();
      const ordered = /^\s*\d/.test(line);
      const items = [];
      while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) {
        let item = lines[i++].replace(/^\s*([-*+]|\d+[.)])\s+/, '');
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !/^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) item += ' ' + lines[i++].trim();
        items.push(`<li>${inline(item)}</li>`);
      }
      out.push(ordered ? `<ol>${items.join('')}</ol>` : `<ul>${items.join('')}</ul>`);
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      flush();
      const row = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      const head = row(line);
      i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(row(lines[i++]));
      out.push(`<table><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr>${rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</table>`);
      continue;
    }
    if (!line.trim()) { flush(); i++; continue; }
    para.push(line.trim());
    i++;
  }
  flush();
  return out.join('\n');
}

// --------------------------------------------------------------------------- Factorio changelog.txt
/**
 * Parse Factorio's changelog format:
 *   ---------------------------------------------------------------------------------------------------
 *   Version: 1.2.3
 *   Date: 2024-01-01
 *     Features:
 *       - Entry text
 *         continued on the next line
 * Returns [{ version, date, sections: [{ name, entries: [text] }] }] or null if it isn't in that format.
 */
export function parseChangelog(text) {
  const versions = [];
  let cur = null; let cat = null;
  const ensureCat = () => { if (!cat) { cat = { name: '', entries: [] }; cur.sections.push(cat); } };
  for (const raw of String(text || '').replace(/\r\n?/g, '\n').split('\n')) {
    if (/^\s*-{5,}\s*$/.test(raw)) { cur = null; cat = null; continue; }
    const line = raw.replace(/\t/g, '    ');
    const t = line.trim();
    if (!t) continue;
    let m;
    if ((m = t.match(/^Version:\s*(.+)$/i))) { cur = { version: m[1].trim(), date: '', sections: [] }; versions.push(cur); cat = null; continue; }
    if (!cur) continue;
    if (!cat && (m = t.match(/^Date:\s*(.+)$/i))) { cur.date = m[1].trim(); continue; }
    if (!t.startsWith('-') && t.endsWith(':') && line.search(/\S/) < 4) { cat = { name: t.slice(0, -1), entries: [] }; cur.sections.push(cat); continue; }
    if (/^-(\s|$)/.test(t)) { ensureCat(); cat.entries.push(t.replace(/^-\s*/, '')); continue; }
    ensureCat();
    if (cat.entries.length) cat.entries[cat.entries.length - 1] += ` ${t}`; else cat.entries.push(t);
  }
  return versions.length ? versions : null;
}

/** Render a changelog; versions newer than `installed` are marked New, the installed one Installed. */
export function renderChangelog(text, { installed = null } = {}) {
  const versions = parseChangelog(text);
  if (!versions) return text ? h('pre.changelog', text) : h('p.muted', 'No changelog.');
  return h('div.cl', versions.map((v) => {
    const cmp = installed ? compareVersions(v.version, installed) : null;
    return h(`div.cl-version${cmp > 0 ? '.is-new' : ''}`,
      h('div.cl-head',
        h('span.cl-ver', v.version),
        v.date ? h('span.faint', v.date) : null,
        cmp === 0 ? h('span.badge.green', 'Installed') : cmp > 0 ? h('span.badge.accent', 'New') : null),
      v.sections.map((s) => h('div.cl-section',
        s.name ? h('div.cl-cat', s.name) : null,
        s.entries.length ? h('ul', s.entries.map((e) => h('li', e))) : null)));
  }));
}

/** Make links inside rendered markdown open in the system browser. */
export function wireLinks(el, onPortalLink) {
  el.addEventListener('click', (e) => {
    const a = e.target.closest('a[href]');
    if (!a) return;
    e.preventDefault();
    const href = a.getAttribute('href');
    const m = href.match(/^https:\/\/mods\.factorio\.com\/mod\/([^/?#]+)/);
    if (m && onPortalLink) onPortalLink(decodeURIComponent(m[1]));
    else call('openExternal', href).catch(errorToast);
  });
  return el;
}

// ------------------------------------------------------------------ dependency colors
// Same color coding as the mod portal: required green, optional light blue, recommended purple,
// conflicts red, built-in (base game / DLC) orange. Each row gets a "k-*" class (see styles.css).
const DEP_TYPES = {
  '': ['k-required', 'Required dependency'],
  '~': ['k-required', 'Required dependency (does not affect load order)'],
  '?': ['k-optional', 'Optional dependency'],
  '(?)': ['k-optional', 'Hidden optional dependency'],
  '+': ['k-recommended', 'Recommended dependency'],
  '!': ['k-conflict', 'Incompatible (conflicting) dependency'],
};
/** { cls, label } for a dependency prefix; built-in mods are orange unless they conflict. */
export function depType(prefix = '', builtin = false) {
  const [cls, label] = DEP_TYPES[prefix] || DEP_TYPES[''];
  if (builtin && prefix !== '!') return { cls: 'k-builtin', label: `${label}, built into the game` };
  return { cls, label };
}
/** The portal's prefix marker (blank for required), colored by type. */
export function depMarker(prefix = '', builtin = false) {
  return h('span.dep-prefix', { title: depType(prefix, builtin).label }, prefix);
}
