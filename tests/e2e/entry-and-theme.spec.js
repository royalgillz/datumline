// The Groundline HTML entry in the dev server: theme before first paint, the
// closed dark-theme gate, compiled CSS with the tokens, no request leaving
// localhost, and the token values the browser actually paints.
import { test, expect } from '@playwright/test';
import { TOKEN_PAIRS } from '../../src/ui/tokenPairs.js';

const LIGHT = { bg: 'rgb(245, 247, 248)', brand: 'rgb(15, 94, 110)' };
const DARK = { bg: 'rgb(19, 33, 43)', brand: 'rgb(95, 193, 207)' };

// Records, from before any page script runs, when data-theme is first set on
// <html>: its value, whether <body> had been parsed yet and whether anything
// had been painted.
async function watchFirstThemeWrite(page) {
  await page.addInitScript(() => {
    window.__firstThemeWrite = null;
    const record = () => {
      if (window.__firstThemeWrite) return;
      const value = document.documentElement && document.documentElement.getAttribute('data-theme');
      if (value == null) return;
      window.__firstThemeWrite = {
        value,
        bodyParsed: !!document.body,
        paints: performance.getEntriesByType('paint').length,
      };
    };
    new MutationObserver(record).observe(document, { attributes: true, subtree: true, childList: true, attributeFilter: ['data-theme'] });
  });
}

const cssVar = (page, name) => page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim().toLowerCase(), name);

test.describe('HTML entry', () => {
  // @spec UI-DS-A11Y-023, UI-DS-BUILD-004, UI-DS-THEME-004
  test('serves lang="en", the Groundline title, the closed gate and theme-init.js before the bundle', async ({ request }) => {
    const res = await request.get('/');
    expect(res.status()).toBe(200);
    const html = await res.text();
    const tag = html.match(/<html\b[^>]*>/i)[0];
    expect(tag).toMatch(/\blang="en"/);
    expect(tag).toMatch(/data-dark-theme-gate="closed"/);
    expect(html).toMatch(/<title>Groundline<\/title>/);
    const init = html.indexOf('src="/theme-init.js"');
    const bundle = html.search(/<script type="module" src="[^"]*src\/app\/main\.jsx(\?t=\d+)?"/); // a long-running Vite dev server adds ?t= to the entry after a reload
    expect(init).toBeGreaterThan(-1);
    expect(bundle).toBeGreaterThan(init);
  });

  // @spec UI-DS-THEME-005
  test('serves /theme-init.js as a JavaScript file', async ({ request }) => {
    const res = await request.get('/theme-init.js');
    expect(res.status()).toBe(200);
    expect(res.headers()['content-type']).toMatch(/javascript/);
    expect(await res.text()).toContain('data-theme');
  });

  // @spec UI-DS-BRAND-013, UI-DS-BRAND-014
  test('serves the favicon and the app icon from /brand/', async ({ page, request }) => {
    for (const asset of ['/brand/g1-favicon.svg', '/brand/g1-appicon.svg']) {
      const res = await request.get(asset);
      expect(res.status(), asset).toBe(200);
      expect(res.headers()['content-type'], asset).toMatch(/image\/svg\+xml/);
    }
    await page.goto('/');
    await expect(page.locator('link[rel~="icon"][type="image/svg+xml"]')).toHaveAttribute('href', '/brand/g1-favicon.svg');
    await expect(page.locator('link[href="/brand/g1-appicon.svg"]')).toHaveCount(1);
  });
});

test.describe('theme before first paint with the gate closed', () => {
  // @spec UI-DS-THEME-001, UI-DS-THEME-005, UI-DS-THEME-006
  test('sets data-theme="light" on <html> before <body> is parsed and before any paint', async ({ page }) => {
    await watchFirstThemeWrite(page);
    await page.goto('/');
    const first = await page.evaluate(() => window.__firstThemeWrite);
    expect(first).not.toBeNull();
    expect(first.value).toBe('light');
    expect(first.bodyParsed).toBe(false);
    expect(first.paints).toBe(0);
    await expect(page.locator('html')).toHaveAttribute('data-dark-theme-gate', 'closed');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  });

  // @spec UI-DS-THEME-007, UI-DS-THEME-008
  test('ignores a stored "dark" choice and a dark colour-scheme preference, and keeps the stored value', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.addInitScript(() => {
      try {
        window.localStorage.setItem('groundline:theme', 'dark');
      } catch {
        /* storage unavailable */
      }
    });
    await watchFirstThemeWrite(page);
    await page.goto('/');
    const first = await page.evaluate(() => window.__firstThemeWrite);
    expect(first?.value).toBe('light');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.waitForLoadState('networkidle');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    expect(await page.evaluate(() => window.localStorage.getItem('groundline:theme'))).toBe('dark');
  });

  // @spec UI-DS-THEME-016
  test('renders the app when localStorage throws', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(window, 'localStorage', {
        configurable: true,
        get() {
          throw new DOMException('The operation is insecure.', 'SecurityError');
        },
      });
    });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(page.locator('#root')).not.toBeEmpty();
    expect(errors).toEqual([]);
  });
});

test.describe('compiled CSS and tokens in the browser', () => {
  // @spec UI-DS-BUILD-001, UI-DS-TOKEN-001
  test('uses compiled Tailwind with the tokens and no CDN script', async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    const scripts = await page.evaluate(() => [...document.scripts].map((s) => s.src));
    for (const src of scripts) expect(src).not.toMatch(/cdn\.tailwindcss\.com/i);
    const styles = await page.evaluate(() =>
      [...document.styleSheets]
        .map((sheet) => {
          try {
            return [...sheet.cssRules].map((r) => r.cssText).join('\n');
          } catch {
            return '';
          }
        })
        .join('\n'),
    );
    expect(styles).toMatch(/--surface:/);
    expect(styles).toMatch(/\[data-theme="?dark"?\]/);
    expect(styles).toMatch(/@layer (theme|base|utilities)/);
    expect(await cssVar(page, '--bg')).toBe('#f5f7f8');
    expect(await cssVar(page, '--surface')).toBe('#ffffff');
    expect(await cssVar(page, '--brand')).toBe('#0f5e6e');
  });

  // @spec UI-DS-TOKEN-001, UI-DS-THEME-001
  test('switches every token to its dark value under data-theme="dark"', async ({ page }) => {
    await page.goto('/#/dev/gallery?theme=dark');
    await expect(page.getByRole('heading', { level: 1, name: 'Design system gallery' })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    expect(await cssVar(page, '--bg')).toBe('#13212b');
    expect(await cssVar(page, '--surface')).toBe('#1c2c38');
    expect(await cssVar(page, '--text')).toBe('#e6edf0');
    expect(await cssVar(page, '--brand')).toBe('#5fc1cf');
    expect(await cssVar(page, '--viz-critical')).toBe('#ef4444');
    // The stored choice is untouched by the gallery's theme parameter.
    expect(await page.evaluate(() => window.localStorage.getItem('groundline:theme'))).toBeNull();
  });

  // @spec UI-DS-TOKEN-015
  test('draws the focus ring as a 2 px solid --brand outline with a 2 px offset', async ({ page }) => {
    for (const [theme, colours] of [
      ['light', LIGHT],
      ['dark', DARK],
    ]) {
      await page.goto('about:blank');
      await page.goto(`/#/dev/gallery?theme=${theme}`);
      await expect(page.getByRole('heading', { level: 1, name: 'Design system gallery' })).toBeVisible();
      let ring = null;
      for (let i = 0; i < 40 && !ring; i += 1) {
        await page.keyboard.press('Tab');
        ring = await page.evaluate(() => {
          const el = document.activeElement;
          if (!el || el === document.body || !el.matches('button, a[href], input, select, textarea, [tabindex]')) return null;
          const s = getComputedStyle(el);
          return { style: s.outlineStyle, width: s.outlineWidth, color: s.outlineColor, offset: s.outlineOffset, tag: el.tagName };
        });
      }
      expect(ring, `${theme}: a focusable element received keyboard focus`).not.toBeNull();
      expect(ring.style).toBe('solid');
      expect(ring.width).toBe('2px');
      expect(ring.offset).toBe('2px');
      expect(ring.color).toBe(colours.brand);
    }
  });

  // @spec UI-DS-TOKEN-027
  test('paints dark primary buttons with a --brand fill and --bg text', async ({ page }) => {
    await page.goto('/#/dev/gallery?theme=dark');
    await expect(page.getByRole('heading', { level: 1, name: 'Design system gallery' })).toBeVisible();
    // Primary Buttons only: a checked Switch also paints a --brand fill but
    // carries no text and is not a primary button.
    const filled = await page.evaluate(
      (brand) =>
        [...document.querySelectorAll('[data-slot="button"][data-variant="primary"]')]
          .map((b) => getComputedStyle(b))
          .filter((s) => s.backgroundColor === brand)
          .map((s) => s.color),
      DARK.brand,
    );
    expect(filled.length, 'at least one primary button in the dark gallery').toBeGreaterThan(0);
    for (const color of filled) expect(color).toBe(DARK.bg);
  });
});

// Every visible colour mark (the --accent ground line) on the page: the token
// whose colour paints the nearest opaque background behind it, and the theme.
// The token is found by comparing that colour with every colour token on
// <html>, so the result names a token, never a raw value.
function colourMarkGrounds(page) {
  return page.evaluate(() => {
    const rootStyle = getComputedStyle(document.documentElement);
    const probe = document.createElement('span');
    document.body.append(probe);
    const asRgb = (value) => {
      probe.style.backgroundColor = '';
      probe.style.backgroundColor = value;
      return getComputedStyle(probe).backgroundColor;
    };
    const tokens = new Map();
    for (const name of ['--bg', '--surface', '--surface-raised', '--brand', '--brand-subtle', '--text']) {
      const value = rootStyle.getPropertyValue(name).trim();
      if (value && !tokens.has(asRgb(value))) tokens.set(asRgb(value), name);
    }
    probe.remove();
    const theme = document.documentElement.getAttribute('data-theme');
    const out = [];
    for (const mark of document.querySelectorAll('[data-brand-tone="color"]')) {
      const img = [...mark.querySelectorAll('img')].find((el) => getComputedStyle(el).display !== 'none');
      if (!img) continue;
      const rect = img.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      let el = mark;
      let ground = null;
      while (el && !ground) {
        const bg = getComputedStyle(el).backgroundColor;
        if (bg && bg !== 'transparent' && !/rgba\(.*,\s*0\)$/.test(bg)) ground = bg;
        el = el.parentElement;
      }
      out.push({ theme, ground: ground ?? 'none', token: tokens.get(ground) ?? `unknown ${ground}` });
    }
    return out;
  });
}

// From build slice 2 the opening screen is CheckingSession: it stays on
// screen only while GET /api/auth/me is unanswered, so the request is held
// (shell-and-navigation design, Boot and Session States).
async function holdSessionCheck(page) {
  await page.route('**/api/auth/me', () => {});
}

test.describe('colour mark ground', () => {
  // @spec UI-DS-BRAND-025, UI-DS-TOKEN-050, UI-NAV-BOOT-002
  test('draws the opening screen colour mark on a --surface card centred on the --bg page', async ({ page }) => {
    await holdSessionCheck(page);
    await page.goto('/');
    const status = page.getByRole('status').filter({ hasText: 'Opening Groundline' });
    await expect(status).toBeVisible();
    const grounds = await colourMarkGrounds(page);
    expect(grounds.length, 'the opening screen shows the colour mark').toBeGreaterThan(0);
    for (const g of grounds) expect(g.token).toBe('--surface');
    const pageBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(pageBg).toBe(LIGHT.bg);
    // The card is centred on the page.
    const box = await page.locator('[data-brand-tone="color"]').first().evaluate((mark) => {
      let el = mark.parentElement;
      while (el && getComputedStyle(el).backgroundColor === 'rgba(0, 0, 0, 0)') el = el.parentElement;
      const r = el.getBoundingClientRect();
      return { left: r.left, right: window.innerWidth - r.right, top: r.top, bottom: window.innerHeight - r.bottom };
    });
    expect(Math.abs(box.left - box.right)).toBeLessThanOrEqual(2);
    expect(Math.abs(box.top - box.bottom)).toBeLessThanOrEqual(2);
  });

  // @spec UI-DS-BRAND-025, UI-DS-TOKEN-050
  test('declares in TOKEN_PAIRS, as a passing non-text pair, every ground a colour mark renders on', async ({ page }) => {
    const rendered = [];
    await holdSessionCheck(page);
    await page.goto('/');
    await expect(page.getByRole('status').filter({ hasText: 'Opening Groundline' })).toBeVisible();
    rendered.push(...(await colourMarkGrounds(page)));
    for (const theme of ['light', 'dark']) {
      await page.goto('about:blank');
      await page.goto(`/#/dev/gallery?theme=${theme}`);
      await expect(page.getByRole('heading', { level: 1, name: 'Design system gallery' })).toBeVisible();
      rendered.push(...(await colourMarkGrounds(page)));
    }
    expect(rendered.length).toBeGreaterThan(0);
    for (const r of rendered) {
      expect(r.token, `${r.theme}: the colour mark never sits directly on --bg`).not.toBe('--bg');
      const pair = TOKEN_PAIRS.find((p) => p.fg === '--accent' && p.bg === r.token && p.theme === r.theme);
      expect(pair, `${r.theme} --accent on ${r.token} is declared`).toBeDefined();
      expect(pair.kind).toBe('non-text');
    }
  });
});

test.describe('no request leaves localhost', () => {
  // @spec UI-DS-BUILD-011
  test('loads every script, stylesheet, font and image from the local dev server', async ({ page }) => {
    const external = [];
    const local = [];
    page.on('request', (req) => {
      const url = new URL(req.url());
      if (url.protocol === 'data:' || url.protocol === 'blob:') return;
      if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) external.push(`${req.resourceType()} ${req.url()}`);
      else local.push(req.resourceType());
    });
    for (const route of ['/', '/#/dev/gallery', '/#/dev/gallery?theme=dark', '/#/dev/shell?role=qa_lead', '/#/dev/shell?role=administrator&theme=dark']) {
      await page.goto(route);
      await page.waitForLoadState('networkidle');
    }
    await page.evaluate(() => document.fonts.ready);
    // Guard against a vacuous pass: the pages really loaded their scripts,
    // fonts and images, all of which were requests from the local server.
    const count = (type) => local.filter((t) => t === type).length;
    expect(count('script'), 'local scripts loaded').toBeGreaterThanOrEqual(1);
    expect(count('font'), 'local fonts loaded').toBeGreaterThanOrEqual(1);
    expect(count('image'), 'local images loaded').toBeGreaterThanOrEqual(1);
    expect(external).toEqual([]);
  });
});
