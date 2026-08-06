// Helpers for area 6 browser tests: the development-only routes
// (#/dev/gallery, #/dev/shell), the accessibility crawl, the style checks and
// the visual captures. Test code only; fixtures are test data (no PHI).
import { expect } from '@playwright/test';
import { existsSync as fsExists, readFileSync as fsRead, readdirSync as fsReaddir, statSync as fsStat } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

export const ROLE_KEYS = ['qas', 'qa_lead', 'ops_personnel', 'ops_lead', 'program_director', 'administrator'];
export const THEMES = ['light', 'dark'];

// WCAG 2.2 AA rule tags for @axe-core/playwright.
export const WCAG_22_AA_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

export const SKIP_LINK_NAME = /skip to (the )?(main )?content/i;

/** The gallery URL for a theme (no theme parameter when omitted). */
export function galleryUrl(theme) {
  return theme ? `/#/dev/gallery?theme=${theme}` : '/#/dev/gallery';
}

/** The shell preview URL; any of role, theme and path may be omitted. */
export function previewUrl({ role, theme, path: routePath } = {}) {
  const params = new URLSearchParams();
  if (role) params.set('role', role);
  if (theme) params.set('theme', theme);
  if (routePath) params.set('path', routePath);
  const qs = params.toString();
  return qs ? `/#/dev/shell?${qs}` : '/#/dev/shell';
}

/** The query of the current #/dev/shell hash as a plain object. */
export async function previewQuery(page) {
  const hash = await page.evaluate(() => window.location.hash);
  const [route, query = ''] = hash.split('?');
  return { route, ...Object.fromEntries(new URLSearchParams(query)) };
}

export async function gotoGallery(page, theme) {
  await page.goto(galleryUrl(theme));
  await expect(page.getByRole('heading', { level: 1, name: 'Design system gallery' })).toBeVisible();
}

export async function gotoPreview(page, options) {
  await page.goto(previewUrl(options));
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
}

/**
 * Records console errors, uncaught page errors and every request to /api on
 * the page. Returns live arrays plus a reset function.
 */
export function watchPage(page) {
  const state = { consoleErrors: [], apiRequests: [] };
  page.on('console', (msg) => {
    if (msg.type() === 'error') state.consoleErrors.push(msg.text());
  });
  page.on('pageerror', (error) => state.consoleErrors.push(`pageerror: ${error.message}`));
  page.on('request', (request) => {
    try {
      const url = new URL(request.url());
      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) state.apiRequests.push(request.url());
    } catch {
      // non-URL requests (data:, blob:) are not /api requests
    }
  });
  state.reset = () => {
    state.consoleErrors.length = 0;
    state.apiRequests.length = 0;
  };
  return state;
}

/**
 * A sample hash for every route pattern of the slice 1 route table
 * (shell-and-navigation design, Route table). Patterns are compared without
 * their leading "#".
 */
export const SAMPLE_HASHES = {
  '/work': '#/work',
  '/pipeline': '#/pipeline?view=board',
  '/evaluations': '#/evaluations',
  '/evaluations/new': '#/evaluations/new',
  '/evaluations/:id': '#/evaluations/EV-1034?focus=sla',
  '/evaluations/:id/print': '#/evaluations/EV-1034/print',
  '/care-navigators': '#/care-navigators',
  '/care-navigators/:id': '#/care-navigators/CN-0007',
  '/recurrence': '#/recurrence',
  '/recurrence/:id': '#/recurrence/RC-0012',
  '/insights': '#/insights',
  '/insights/drill': '#/insights/drill',
  '/reports': '#/reports',
  '/reports/:id': '#/reports/RPD-01JA4M3Z8K0000000000000003',
  '/reports/builder': '#/reports/builder',
  '/sla/compliance': '#/sla/compliance',
  '/sla/settings': '#/sla/settings',
  '/governance': '#/governance',
  '/governance/sla-configuration-requests/:id': '#/governance/sla-configuration-requests/SCR-0004',
  '/governance/breach-category-change-sets/:id': '#/governance/breach-category-change-sets/BCS-0002',
  '/breach-categories': '#/breach-categories',
  '/users': '#/users',
  '/users/:id': '#/users/USR-0009',
  '/programs': '#/programs',
  '/programs/:code': '#/programs/HAVEN',
  '/audit': '#/audit',
  '/deleted': '#/deleted',
  '/admin/health': '#/admin/health',
  '/notifications': '#/notifications',
  '/search': '#/search?type=evaluation',
  '/sign-in': '#/sign-in',
  '/set-password': '#/set-password',
};

/** A sample hash for any route pattern: the table above, else params filled in. */
export function sampleHashFor(pattern) {
  const bare = String(pattern).replace(/^#/, '');
  if (SAMPLE_HASHES[bare]) return SAMPLE_HASHES[bare];
  const filled = bare.replace(/:([A-Za-z]+)/g, (_m, name) => (name === 'code' ? 'HAVEN' : 'TEST-0001'));
  return `#${filled.startsWith('/') ? filled : `/${filled}`}`;
}

/**
 * ROUTES from src/shell/routes.js, read in the browser through the Groundline
 * dev server (which resolves /src/ to the repository src folder), as
 * [{ id, pattern, public }].
 */
export async function loadRoutes(page) {
  return page.evaluate(async () => {
    const mod = await import('/src/shell/routes.js');
    const list = Array.isArray(mod.ROUTES) ? mod.ROUTES : Object.values(mod.ROUTES);
    return list.map((route) => ({ id: route.id, pattern: String(route.pattern), public: Boolean(route.public) }));
  });
}

/** "rgb(r, g, b)" for a "#rrggbb" token value. */
export function hexToRgbString(hex) {
  let value = String(hex).trim().replace('#', '');
  if (value.length === 3) value = [...value].map((c) => c + c).join('');
  const n = Number.parseInt(value, 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
}

/** The computed value of a custom property on <html>. */
export function rootToken(page, name) {
  return page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name);
}

/** The section of the gallery whose heading is `name`. */
export function gallerySection(page, name) {
  return page.locator('section', { has: page.getByRole('heading', { name, exact: true }) }).last();
}

/**
 * Probes the hit area of every visible pointer target matched by `selector`
 * inside `scopeSelector`: each corner of a size-by-size square centred on the
 * target must hit the target (or its label). Returns the failures.
 */
export async function hitAreaFailures(page, { size, scopeSelector = 'body', selector = POINTER_TARGETS, filter } = {}) {
  return page.evaluate(
    ({ size: min, scopeSelector: scope, selector: sel, filter: filterSource }) => {
      const accept = filterSource ? new Function('el', `return (${filterSource})(el);`) : () => true;
      const failures = [];
      const root = document.querySelector(scope);
      if (!root) return [`scope ${scope} not found`];
      for (const el of root.querySelectorAll(sel)) {
        if (el.closest('[aria-hidden="true"], [inert]')) continue;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        let rect = el.getBoundingClientRect();
        if (rect.width <= 1 || rect.height <= 1) continue; // visually hidden until focused (skip link)
        if (!accept(el)) continue;
        el.scrollIntoView({ block: 'center', inline: 'center' });
        rect = el.getBoundingClientRect();
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        const half = min / 2 - 0.5;
        const corners = [
          [cx - half, cy - half],
          [cx + half, cy - half],
          [cx - half, cy + half],
          [cx + half, cy + half],
        ];
        const ok = corners.every(([x, y]) => {
          const hit = document.elementFromPoint(x, y);
          if (!hit) return false;
          if (hit === el || el.contains(hit)) return true;
          const label = hit.closest('label');
          return Boolean(label && (label.control === el || label.contains(el)));
        });
        if (!ok) {
          const name = (el.getAttribute('aria-label') || el.textContent || el.getAttribute('name') || '').trim().slice(0, 40);
          failures.push(`${el.tagName.toLowerCase()}[${el.getAttribute('role') ?? ''}] "${name}" ${Math.round(rect.width)}x${Math.round(rect.height)}`);
        }
      }
      return failures;
    },
    { size, scopeSelector, selector, filter: filter ? filter.toString() : null },
  );
}

export const POINTER_TARGETS = [
  'a[href]',
  'button',
  'input:not([type="hidden"])',
  'select',
  'textarea',
  'summary',
  '[role="button"]',
  '[role="link"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="switch"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="menuitemradio"]',
  '[role="option"]',
  '[role="combobox"]',
].join(', ');

/**
 * Presses Tab until focus returns to an element already seen (or `max` stops)
 * and returns one record per stop: a stable index into the document's
 * elements, the tag, role, name, rectangle and enclosing landmark.
 */
export async function tabStops(page, max = 400) {
  await page.evaluate(() => {
    if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
    window.scrollTo(0, 0);
  });
  const stops = [];
  const seen = new Set();
  for (let i = 0; i < max; i += 1) {
    await page.keyboard.press('Tab');
    const info = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      const all = [...document.querySelectorAll('*')];
      const rect = el.getBoundingClientRect();
      // A container that scrolls inside itself (the sidebar's item list, UI-NAV-SHELL-036)
      // moves its items as focus walks them: `rect` is the position in the outermost such
      // container's content, `outer` that container's own page box (the element's box when
      // none holds it), and `scroller` names it, so stops compare within one scroller by
      // content position and across scrollers by the boxes the page lays out.
      let scrollTop = window.scrollY;
      let scrollLeft = window.scrollX;
      let scroller = null;
      for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
        scrollTop += node.scrollTop;
        scrollLeft += node.scrollLeft;
        if (/(auto|scroll)/.test(getComputedStyle(node).overflowY) && node.scrollHeight > node.clientHeight) scroller = node;
      }
      const box = (scroller ?? el).getBoundingClientRect();
      // The outermost region holding the element (an aside that wraps the
      // sidebar nav counts as one region; so does a header holding a breadcrumb nav).
      let landmark = null;
      for (let node = el; node && node !== document.body; node = node.parentElement) {
        if (node.matches('nav, header, [role="banner"], main, aside, footer, [role="dialog"]')) landmark = node;
      }
      return {
        index: all.indexOf(el),
        tag: el.tagName.toLowerCase(),
        role: el.getAttribute('role'),
        name: (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 60),
        rect: { top: rect.top + scrollTop, left: rect.left + scrollLeft, width: rect.width, height: rect.height },
        outer: { top: box.top + window.scrollY, left: box.left + window.scrollX, width: box.width, height: box.height },
        scroller: scroller ? all.indexOf(scroller) : null,
        landmark: landmark ? `${landmark.tagName.toLowerCase()}#${all.indexOf(landmark)}` : 'none',
      };
    });
    if (!info) break;
    if (seen.has(info.index)) break;
    seen.add(info.index);
    stops.push(info);
  }
  return stops;
}

// ---------------------------------------------------------------------------
// Production build checks for the development-only modules (area 6).

/** Files under a repository folder, as repository-relative POSIX paths. */
export function listRepoFiles(relDir) {
  const out = [];
  const walk = (abs) => {
    if (!fsExists(abs)) return;
    for (const name of fsReaddir(abs)) {
      const child = path.join(abs, name);
      if (fsStat(child).isDirectory()) walk(child);
      else out.push(path.relative(REPO_ROOT, child).split(path.sep).join('/'));
    }
  };
  walk(path.join(REPO_ROOT, relDir));
  return out;
}

const DEV_DIRS = ['src/ui/dev/', 'src/shell/dev/'];
const V1103_SRC = ['src/App.jsx', 'src/main.jsx', 'src/lib/', 'src/components/'];

/** Groundline client source outside the development-only folders. */
export function productionSourceText() {
  return listRepoFiles('src')
    .filter((rel) => /\.(js|jsx)$/.test(rel))
    .filter((rel) => !DEV_DIRS.some((d) => rel.startsWith(d)))
    .filter((rel) => !V1103_SRC.some((v) => rel === v || rel.startsWith(v)))
    .map((rel) => fsRead(path.join(REPO_ROOT, rel), 'utf8'))
    .join('\n');
}

/**
 * The distinctive string literals of a development-only module: literals of
 * at least 8 characters holding two or more words (not utility class lists),
 * which no production source file also contains. Reads the file as text, so
 * it never needs to resolve the module's own imports.
 */
export function distinctiveLiterals(relFile) {
  const source = fsRead(path.join(REPO_ROOT, relFile), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1');
  const production = productionSourceText();
  const found = new Set();
  for (const m of source.matchAll(/(['"`])((?:\\.|(?!\1)[^\\\n])*)\1/g)) {
    const value = m[2];
    if (value.length < 8 || value.includes('${')) continue;
    if (!/\S\s+\S/.test(value)) continue; // single tokens: keys, IDs, paths, capability names
    if (/^[a-z0-9:_\s/[\]().%#&>*=-]+$/.test(value)) continue; // utility class lists and selectors
    if (production.includes(value)) continue;
    found.add(value);
  }
  return [...found];
}

/** A string and its JS-escaped forms (\uXXXX for non-ASCII), as a minifier may emit it. */
export function bundledForms(text) {
  const escape = (upper) =>
    [...text]
      .map((ch) => {
        const code = ch.codePointAt(0);
        if (code < 128) return ch;
        const hex = code.toString(16).padStart(4, '0');
        return `\\u${upper ? hex.toUpperCase() : hex}`;
      })
      .join('');
  return [...new Set([text, escape(false), escape(true)])];
}
