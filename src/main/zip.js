'use strict';
// Minimal promise wrappers around yauzl: read selected entries without loading the whole archive.

const yauzl = require('yauzl');

function openZip(file) {
  return new Promise((resolve, reject) => {
    yauzl.open(file, { lazyEntries: true, autoClose: false, strictFileNames: false, validateEntrySizes: false }, (err, zip) => {
      if (err) reject(err); else resolve(zip);
    });
  });
}

function readEntry(zip, entry, maxBytes = Infinity) {
  return new Promise((resolve, reject) => {
    zip.openReadStream(entry, (err, stream) => {
      if (err) return reject(err);
      const chunks = [];
      let total = 0;
      let done = false;
      stream.on('data', (c) => {
        if (done) return;
        chunks.push(c);
        total += c.length;
        if (total >= maxBytes) {
          done = true;
          stream.destroy();
          resolve(Buffer.concat(chunks).subarray(0, maxBytes));
        }
      });
      stream.on('end', () => { if (!done) { done = true; resolve(Buffer.concat(chunks)); } });
      stream.on('error', (e) => { if (!done) { done = true; reject(e); } });
    });
  });
}

/**
 * Walk the zip's central directory; `pick(fileName)` returns a key (truthy) for entries to read,
 * or false to skip. Optional `limits[key]` caps bytes read. Returns { key: Buffer }.
 * Reading stops early once `stopWhen(found)` returns true.
 */
async function readZipEntries(file, pick, { limits = {}, stopWhen } = {}) {
  const zip = await openZip(file);
  const found = {};
  const names = [];
  try {
    await new Promise((resolve, reject) => {
      zip.on('error', reject);
      zip.on('end', resolve);
      zip.on('entry', async (entry) => {
        try {
          names.push(entry.fileName);
          const key = pick(entry.fileName);
          if (key && !(key in found) && !entry.fileName.endsWith('/')) {
            found[key] = await readEntry(zip, entry, limits[key] ?? Infinity);
          }
          if (stopWhen && stopWhen(found)) resolve();
          else zip.readEntry();
        } catch (e) { reject(e); }
      });
      zip.readEntry();
    });
  } finally {
    zip.close();
  }
  return { found, names };
}

module.exports = { readZipEntries };
