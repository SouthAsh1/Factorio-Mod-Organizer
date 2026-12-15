'use strict';
// Download queue for mod releases: streams to a .part file, verifies SHA1, then moves into place.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { Readable } = require('stream');
const { UA } = require('./portal');

let nextId = 1;

class Downloader extends EventEmitter {
  constructor({ concurrency = 2 } = {}) {
    super();
    this.concurrency = concurrency;
    this.items = [];
    this.active = 0;
    this._emitTimer = null;
  }

  /**
   * job: { name, title, release, modsDir, credentials: {username, token}, reason, onDone(item) }
   * Returns the queue item.
   */
  enqueue(job) {
    const existing = this.items.find((i) => i.name === job.name && i.version === job.release.version && ['queued', 'downloading'].includes(i.status));
    if (existing) return existing;
    const item = {
      id: nextId++,
      name: job.name,
      title: job.title || job.name,
      version: job.release.version,
      fileName: job.release.file_name,
      reason: job.reason || 'install',
      status: 'queued',
      received: 0,
      total: 0,
      error: null,
      addedAt: Date.now(),
      _job: job,
      _abort: null,
    };
    this.items.push(item);
    this._changed();
    this._pump();
    return item;
  }

  cancel(id) {
    const item = this.items.find((i) => i.id === id);
    if (!item) return;
    if (item.status === 'queued') { item.status = 'cancelled'; this._changed(); }
    else if (item.status === 'downloading' && item._abort) item._abort.abort();
  }

  clearFinished() {
    this.items = this.items.filter((i) => ['queued', 'downloading', 'verifying'].includes(i.status));
    this._changed();
  }

  retry(id) {
    const item = this.items.find((i) => i.id === id);
    if (!item || !['error', 'cancelled'].includes(item.status)) return;
    Object.assign(item, { status: 'queued', received: 0, total: 0, error: null });
    this._changed();
    this._pump();
  }

  snapshot() {
    return this.items.map(({ _job, _abort, ...rest }) => rest);
  }

  isBusy() {
    return this.items.some((i) => ['queued', 'downloading', 'verifying'].includes(i.status));
  }

  _changed(immediate = true) {
    if (immediate) { clearTimeout(this._emitTimer); this._emitTimer = null; this.emit('changed', this.snapshot()); return; }
    if (this._emitTimer) return;
    this._emitTimer = setTimeout(() => { this._emitTimer = null; this.emit('changed', this.snapshot()); }, 200);
  }

  _pump() {
    while (this.active < this.concurrency) {
      const item = this.items.find((i) => i.status === 'queued');
      if (!item) break;
      this.active++;
      this._run(item).finally(() => {
        this.active--;
        this._pump();
        if (!this.isBusy()) this.emit('idle');
      });
    }
  }

  async _run(item) {
    const { release, modsDir, credentials } = item._job;
    item.status = 'downloading';
    item._abort = new AbortController();
    this._changed();
    const finalPath = path.join(modsDir, release.file_name);
    const partPath = `${finalPath}.part`;
    try {
      if (!credentials.username || !credentials.token) {
        throw new Error('No mod portal credentials. Log in to Factorio once (it saves them in player-data.json) or enter them in Settings.');
      }
      const url = `https://mods.factorio.com${release.download_url}?username=${encodeURIComponent(credentials.username)}&token=${encodeURIComponent(credentials.token)}`;
      const res = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow', signal: item._abort.signal });
      if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
      const type = res.headers.get('content-type') || '';
      if (type.includes('text/html') || res.url.includes('/login')) {
        throw new Error('The mod portal rejected the username/token. Check your credentials in Settings.');
      }
      item.total = Number(res.headers.get('content-length')) || 0;
      const hash = crypto.createHash('sha1');
      const out = fs.createWriteStream(partPath);
      try {
        for await (const chunk of Readable.fromWeb(res.body)) {
          hash.update(chunk);
          item.received += chunk.length;
          if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
          this._changed(false);
        }
      } finally {
        await new Promise((r) => out.end(r));
      }
      item.status = 'verifying';
      this._changed();
      const digest = hash.digest('hex');
      if (release.sha1 && digest !== release.sha1) throw new Error('Checksum mismatch: the download is corrupt, try again.');
      fs.renameSync(partPath, finalPath);
      item.status = 'done';
      item.file = finalPath;
      this._changed();
      if (item._job.onDone) await item._job.onDone(item);
    } catch (e) {
      try { fs.unlinkSync(partPath); } catch { /* ignore */ }
      item.status = e.name === 'AbortError' ? 'cancelled' : 'error';
      item.error = e.name === 'AbortError' ? null : e.message;
      this._changed();
    } finally {
      item._abort = null;
    }
  }
}

module.exports = { Downloader };
