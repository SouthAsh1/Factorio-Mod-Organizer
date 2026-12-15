// Runtime theming: the user picks an accent and a background color in Settings > Appearance, and
// every derived shade (hover, links, soft fills, borders, panels) is computed here so text stays
// readable. The defaults live in styles.css; when a color is the default we remove our override.

export const THEME_DEFAULTS = { accent: '#f29b26', background: '#141518' };

export const ACCENT_PRESETS = [
  { name: 'Factorio orange', color: '#f29b26' },
  { name: 'Blue', color: '#2468d8' },
  { name: 'Teal', color: '#1fa89a' },
  { name: 'Green', color: '#3fa34d' },
  { name: 'Yellow', color: '#e8c33a' },
  { name: 'Red', color: '#e0483e' },
  { name: 'Pink', color: '#e0559b' },
  { name: 'Purple', color: '#8b5cf6' },
];

export const BACKGROUND_PRESETS = [
  { name: 'Graphite', color: '#141518' },
  { name: 'Midnight', color: '#0b0c0e' },
  { name: 'Slate', color: '#121821' },
  { name: 'Navy', color: '#0e1526' },
  { name: 'Forest', color: '#101712' },
  { name: 'Warm', color: '#19150f' },
];

const ACCENT_VARS = ['--accent', '--accent-strong', '--accent-hover', '--accent-dark', '--accent-ink', '--accent-soft'];
const BG_VARS = ['--bg', '--bg-2', '--panel', '--panel-2', '--hover', '--border', '--border-strong'];
const INFO_VARS = ['--blue', '--blue-soft', '--blue-text', '--blue-line'];

// ------------------------------------------------------------------ color math
export function normalizeHex(v) {
  let s = String(v || '').trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(s)) s = s.split('').map((c) => c + c).join('');
  return /^[0-9a-f]{6}$/i.test(s) ? `#${s.toLowerCase()}` : null;
}
const rgb = (hex) => { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
const hex = ([r, g, b]) => `#${[r, g, b].map((x) => Math.round(Math.max(0, Math.min(255, x))).toString(16).padStart(2, '0')).join('')}`;
const mix = (a, b, t) => { const A = rgb(a); const B = rgb(b); return hex(A.map((x, i) => x + (B[i] - x) * t)); };
const rgba = (h, a) => `rgba(${rgb(h).join(', ')}, ${a})`;
function luminance(h) {
  const [r, g, b] = rgb(h).map((c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
function hue(h) {
  const [r, g, b] = rgb(h).map((c) => c / 255);
  const max = Math.max(r, g, b); const min = Math.min(r, g, b); const d = max - min;
  if (!d) return 0;
  const hh = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (hh * 60 + 360) % 360;
}

/** Backgrounds must stay dark (all text is light). Very light picks are darkened until readable. */
export function clampBackground(h) {
  let c = normalizeHex(h) || THEME_DEFAULTS.background;
  for (let i = 0; i < 40 && luminance(c) > 0.03; i++) c = mix(c, '#000000', 0.08);
  return c;
}

// ------------------------------------------------------------------ apply
export function themeVars(theme = {}) {
  const accent = normalizeHex(theme.accent) || THEME_DEFAULTS.accent;
  const background = clampBackground(theme.background);
  const vars = {};

  if (background !== THEME_DEFAULTS.background) {
    // Same steps as the default palette: each surface a little lighter than the one below.
    const steps = { '--bg': 0, '--bg-2': 0.03, '--panel': 0.055, '--panel-2': 0.085, '--hover': 0.107, '--border': 0.133, '--border-strong': 0.21 };
    for (const [k, t] of Object.entries(steps)) vars[k] = mix(background, '#ffffff', t);
  }

  if (accent !== THEME_DEFAULTS.accent || background !== THEME_DEFAULTS.background) {
    const bg = vars['--bg'] || THEME_DEFAULTS.background;
    const darkInk = mix(accent, '#000000', 0.88);
    const ink = contrast('#ffffff', accent) >= contrast(darkInk, accent) ? '#ffffff' : darkInk;
    // Accent used as text (links, active tabs) needs 4.5:1 on the background.
    let strong = mix(accent, '#ffffff', 0.15);
    for (let t = 0.2; t <= 0.85 && contrast(strong, bg) < 4.5; t += 0.05) strong = mix(accent, '#ffffff', t);
    Object.assign(vars, {
      '--accent': accent,
      '--accent-strong': strong,
      '--accent-hover': ink === '#ffffff' ? mix(accent, '#000000', 0.15) : mix(accent, '#ffffff', 0.2),
      '--accent-dark': mix(accent, '#000000', 0.25),
      '--accent-ink': ink,
      '--accent-soft': rgba(accent, 0.15),
    });
    // Keep "info" (built-in badges, info banners) visibly different from a blue accent.
    const d = Math.abs(hue(accent) - hue('#5aa9ff'));
    if (Math.min(d, 360 - d) < 30) {
      Object.assign(vars, { '--blue': '#33c2e0', '--blue-soft': 'rgba(51, 194, 224, 0.14)', '--blue-text': '#b3ecf8', '--blue-line': 'rgba(51, 194, 224, 0.3)' });
    }
  }
  return vars;
}

export function applyTheme(theme) {
  const root = document.documentElement.style;
  for (const k of [...ACCENT_VARS, ...BG_VARS, ...INFO_VARS]) root.removeProperty(k);
  for (const [k, v] of Object.entries(themeVars(theme || {}))) root.setProperty(k, v);
}
