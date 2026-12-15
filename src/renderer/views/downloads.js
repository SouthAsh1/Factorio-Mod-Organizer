// Download queue with progress.
import { h, icon, call, clear, errorToast, fmtSize } from '../lib.js';
import { store } from '../app.js';

const LABEL = { queued: 'Queued', downloading: 'Downloading', verifying: 'Verifying', done: 'Installed', error: 'Failed', cancelled: 'Cancelled' };
const REASON = { install: '', update: 'update', dependency: 'dependency' };

export class DownloadsView {
  constructor(container) {
    this.container = container;
    this.clearBtn = h('button.btn', { on: { click: () => call('clearDownloads').catch(errorToast) } }, icon('trash', 15), 'Clear finished');
    this.sub = h('div.sub');
    this.body = h('div.view-body');
    container.append(h('div.view-header', h('div', h('h1', 'Downloads'), this.sub), h('div.spacer'), this.clearBtn), this.body);
    store.on('downloads', () => this.render());
    this.render();
  }

  show() { this.render(); }

  render() {
    const items = [...store.downloads].reverse();
    const active = items.filter((i) => ['queued', 'downloading', 'verifying'].includes(i.status)).length;
    this.sub.textContent = active ? `${active} in progress` : items.length ? 'All downloads finished' : '';
    this.clearBtn.disabled = !items.some((i) => !['queued', 'downloading', 'verifying'].includes(i.status));
    clear(this.body);
    if (!items.length) {
      this.body.append(h('div.empty', icon('download', 34), h('h3', 'No downloads yet'), h('p', 'Mods you install or update appear here.')));
      return;
    }
    for (const it of items) {
      const pct = it.status === 'done' ? 100 : it.total ? Math.round((it.received / it.total) * 100) : it.status === 'verifying' ? 100 : 0;
      const statusText = it.status === 'downloading'
        ? `${fmtSize(it.received)}${it.total ? ` of ${fmtSize(it.total)} · ${pct}%` : ''}`
        : it.status === 'error' ? it.error : LABEL[it.status];
      this.body.append(h('div.dl-item',
        h('div', { style: { minWidth: 0 } },
          h('div', { style: { fontWeight: 600, display: 'flex', gap: '8px', alignItems: 'center' } }, it.title, h('span.mono.faint', it.version),
            REASON[it.reason] ? h('span.badge.outline', REASON[it.reason]) : null),
          h('div', { style: { fontSize: '12.5px', color: it.status === 'error' ? '#ff8a83' : 'var(--muted)' } }, statusText)),
        h('div.btn-row',
          ['queued', 'downloading'].includes(it.status) ? h('button.btn.sm', { on: { click: () => call('cancelDownload', it.id) } }, icon('x', 13), 'Cancel') : null,
          ['error', 'cancelled'].includes(it.status) ? h('button.btn.sm', { on: { click: () => call('retryDownload', it.id) } }, icon('refresh', 13), 'Retry') : null,
          it.status === 'done' && it.file ? h('button.btn.sm.ghost.icon', { title: 'Show in folder', on: { click: () => call('showInFolder', it.file) } }, icon('folder', 14)) : null),
        h(`div.progress${it.status === 'done' ? '.done' : it.status === 'error' ? '.error' : ''}`, h('div', { style: { width: `${it.status === 'error' ? 100 : pct}%` } }))));
    }
  }
}
