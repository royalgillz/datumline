// Shared helpers for the area 1 tests (tokens, contrast, theme gate and
// build setup). Test code only: colour math here is an independent oracle
// for the values src/ui/tokens.css must hold, not a copy of src/ui/contrast.js.
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

export const repoPath = (...parts) => path.resolve(REPO_ROOT, ...parts);

export function readRepoFile(rel) {
  return readFileSync(repoPath(rel), 'utf8');
}

export function repoFileExists(rel) {
  return existsSync(repoPath(rel));
}

// V1.103 files that Groundline never edits, scans or imports.
export const V1103_FILES = [
  'index.html',
  'vite.config.js',
  'src/main.jsx',
  'src/App.jsx',
  'src/lib',
  'src/components',
  'server/index.cjs',
  'server/data.json',
  'server/test-users.json',
  'scripts/hash-users.cjs',
];

// V1.103 modules Groundline client code must never import.
export const V1103_IMPORT_TARGETS = ['src/App.jsx', 'src/main.jsx', 'src/lib', 'src/components', 'server/index.cjs'];

const V1103_SRC = ['src/App.jsx', 'src/main.jsx', 'src/lib', 'src/components'];

export function toPosix(p) {
  return p.split(path.sep).join('/');
}

export function relFromRepo(abs) {
  return toPosix(path.relative(REPO_ROOT, abs));
}

export function isV1103Path(rel) {
  const r = toPosix(rel);
  return V1103_SRC.some((v) => r === v || r.startsWith(`${v}/`));
}

function walk(dir, out) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const abs = path.join(dir, name);
    const st = statSync(abs);
    if (st.isDirectory()) walk(abs, out);
    else out.push(abs);
  }
  return out;
}

// Every Groundline client source file: src/ without the V1.103 client files,
// plus web/ (the HTML entry, theme-init.js and the brand folder).
export function listGroundlineFiles({ extensions = ['.js', '.jsx', '.css', '.html'] } = {}) {
  const files = [...walk(repoPath('src'), []), ...walk(repoPath('web'), [])];
  return files
    .map((abs) => ({ abs, rel: relFromRepo(abs) }))
    .filter(({ rel }) => !isV1103Path(rel))
    .filter(({ rel }) => extensions.some((ext) => rel.endsWith(ext)));
}

// Strips block and line comments so rules look at code, not at prose.
// Keeps "://" inside URLs.
export function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/.*$/gm, '$1');
}

// ---------------------------------------------------------------------------
// Colour math (WCAG 2.2 relative luminance and contrast ratio)

export function hexToRgb(hex) {
  const h = String(hex).trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(h)) throw new Error(`Not a 6-digit hex colour: ${hex}`);
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
}

export function isOpaqueHex(value) {
  return /^#[0-9a-fA-F]{6}$/.test(String(value).trim());
}

function channel(c) {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

export function luminance(hex) {
  const [r, g, b] = hexToRgb(hex).map(channel);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function ratio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// The opaque colour of `fg` at `share` (0..1) over `bg`, per channel.
export function mix(fg, bg, share) {
  const f = hexToRgb(fg);
  const b = hexToRgb(bg);
  return f.map((c, i) => c * share + b[i] * (1 - share));
}

// True when `value` equals `fg` at `share` over `bg` within one step per channel.
export function isMixOf(value, fg, bg, share) {
  const actual = hexToRgb(value);
  return mix(fg, bg, share).every((c, i) => Math.abs(c - actual[i]) <= 1);
}

// True when `value` equals `fg` over `bg` at some share in [min, max].
export function isMixInRange(value, fg, bg, min, max) {
  for (let s = min; s <= max + 1e-9; s += 0.0025) {
    if (isMixOf(value, fg, bg, s)) return true;
  }
  return false;
}

// HSL hue in degrees, 0..360.
export function hue(hex) {
  const [r, g, b] = hexToRgb(hex).map((c) => c / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d === 0) return 0;
  let h;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h *= 60;
  return h < 0 ? h + 360 : h;
}

export const sameHex = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

export function rgbString(hex) {
  const [r, g, b] = hexToRgb(hex);
  return `rgb(${r}, ${g}, ${b})`;
}

// ---------------------------------------------------------------------------
// Raw tokens.css reading (independent of parseTokens), for checks on how a
// value is written rather than what it resolves to.

function blockBody(css, selectorPattern) {
  const re = new RegExp(`${selectorPattern}\\s*\\{`, 'g');
  const m = re.exec(css);
  if (!m) return null;
  let depth = 1;
  let i = re.lastIndex;
  for (; i < css.length && depth > 0; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') depth -= 1;
  }
  return css.slice(re.lastIndex, i - 1);
}

export const LIGHT_SELECTOR = '(?:^|[\\s,}])(:root)(?![\\w\\[-])';
export const DARK_SELECTOR = ':root\\[data-theme="dark"\\]';

export function rawThemeBlocks(css) {
  return { light: blockBody(css, LIGHT_SELECTOR), dark: blockBody(css, DARK_SELECTOR) };
}

// Declarations of a raw block as [{ name, value, line, previousLine }].
export function rawDeclarations(block) {
  if (block == null) return [];
  const lines = block.split(/\r?\n/);
  const out = [];
  lines.forEach((line, idx) => {
    const re = /(--[\w-]+)\s*:\s*([^;]+);/g;
    let m;
    while ((m = re.exec(line)) !== null) {
      out.push({ name: m[1], value: m[2].trim(), line, previousLine: idx > 0 ? lines[idx - 1] : '' });
    }
  });
  return out;
}

// ---------------------------------------------------------------------------
// The shared theme decision table (UI-DS-THEME-019). One row per combination
// of gate, stored choice, storage availability and colour-scheme preference.

export const THEME_GATES = ['open', 'closed'];
export const THEME_STORED = ['system', 'light', 'dark', null];
export const THEME_STORAGE = ['available', 'throws'];
export const THEME_PREFERS_DARK = [false, true];

export function expectedTheme({ gate, stored, storage, prefersDark }) {
  if (gate === 'closed') return 'light';
  const value = storage === 'available' ? stored : null;
  if (value === 'light' || value === 'dark') return value;
  return prefersDark ? 'dark' : 'light';
}

export const THEME_CASES = THEME_GATES.flatMap((gate) =>
  THEME_STORED.flatMap((stored) =>
    THEME_STORAGE.flatMap((storage) =>
      THEME_PREFERS_DARK.map((prefersDark) => {
        const row = { gate, stored, storage, prefersDark };
        return { ...row, expected: expectedTheme(row), name: `gate ${gate}, stored ${stored ?? 'none'}, storage ${storage}, prefers ${prefersDark ? 'dark' : 'light'}` };
      }),
    ),
  ),
);

// A matchMedia stand-in answering prefers-color-scheme queries.
export function fakeMatchMedia(prefersDark) {
  return (query) => ({
    matches: /prefers-color-scheme:\s*dark/.test(query) ? prefersDark : /prefers-color-scheme:\s*light/.test(query) ? !prefersDark : false,
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent() {
      return false;
    },
  });
}

// ---------------------------------------------------------------------------
// Vite config helpers

export function flattenPlugins(plugins) {
  const out = [];
  const visit = (p) => {
    if (!p) return;
    if (Array.isArray(p)) p.forEach(visit);
    else out.push(p);
  };
  visit(plugins);
  return out;
}

export async function resolveConfig(mod, env = { command: 'serve', mode: 'development' }) {
  const exported = mod.default ?? mod;
  const value = typeof exported === 'function' ? await exported(env) : await exported;
  return value;
}

export function aliasTarget(alias, find) {
  if (!alias) return undefined;
  if (Array.isArray(alias)) {
    const hit = alias.find((a) => a.find === find || (a.find instanceof RegExp && a.find.test(`${find}/x`)));
    return hit?.replacement;
  }
  return alias[find];
}
