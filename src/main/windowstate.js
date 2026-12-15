'use strict';
// Remembers the main window's size, position and maximized state between launches.
// Pure functions (no Electron imports) so they can be unit-tested; main.js passes in the displays.

const DEFAULT = { width: 1440, height: 900 };

/**
 * Turn the saved state into BrowserWindow options that fit the current screens.
 * `displays` is a list of work areas ({ x, y, width, height }), primary first. A window whose saved
 * position is no longer on any screen (monitor unplugged, resolution changed) is centred instead,
 * and a window larger than its screen is shrunk to fit.
 */
function windowOptions(saved, displays, { minWidth = 1024, minHeight = 640 } = {}) {
  const s = saved && typeof saved === 'object' ? saved : {};
  const num = (v) => (Number.isFinite(v) ? Math.round(v) : null);
  let width = num(s.width) || DEFAULT.width;
  let height = num(s.height) || DEFAULT.height;
  let x = num(s.x);
  let y = num(s.y);

  const areas = (displays || []).filter((d) => d && d.width > 0 && d.height > 0);
  // The screen showing most of the window, or the primary screen if none does.
  const overlap = (d) => {
    if (x === null || y === null) return 0;
    const w = Math.min(x + width, d.x + d.width) - Math.max(x, d.x);
    const h = Math.min(y + height, d.y + d.height) - Math.max(y, d.y);
    return w > 0 && h > 0 ? w * h : 0;
  };
  let area = null; let best = 0;
  for (const d of areas) { const o = overlap(d); if (o > best) { best = o; area = d; } }
  // Visible enough to grab: at least 100 x 50 px of it, including some of the title bar.
  const reachable = area && best >= 100 * 50 && y >= area.y - 10 && y < area.y + area.height - 50;
  if (!reachable) { area = areas[0] || null; x = null; y = null; }

  if (area) {
    width = Math.min(width, area.width);
    height = Math.min(height, area.height);
  }
  width = Math.max(width, Math.min(minWidth, area ? area.width : minWidth));
  height = Math.max(height, Math.min(minHeight, area ? area.height : minHeight));

  if (area && x !== null) {
    // Pull it fully onto the screen it is mostly on.
    x = Math.min(Math.max(x, area.x), area.x + area.width - width);
    y = Math.min(Math.max(y, area.y), area.y + area.height - height);
  }

  const opts = { width, height };
  if (x !== null && y !== null) { opts.x = x; opts.y = y; }
  return { options: opts, maximized: Boolean(s.maximized) };
}

/** What to save: the normal (un-maximized) bounds, so restoring a maximized window gives the old size back. */
function windowStateOf({ normalBounds, maximized, fullScreen }) {
  const b = normalBounds || {};
  return { x: b.x, y: b.y, width: b.width, height: b.height, maximized: Boolean(maximized || fullScreen) };
}

module.exports = { windowOptions, windowStateOf, DEFAULT };
