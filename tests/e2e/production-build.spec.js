// The Groundline production build (npm run build:app into dist-web/), built
// once per run through the shared helper, plus the check that the V1.103 app
// still builds and serves unchanged. Shared with area 6, which adds its own
// describe blocks over the same build.
import { test, expect } from '@playwright/test';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, readFileSync, mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import { ensureAppBuild, readDist, distFiles, DIST_DIR, REPO_ROOT } from './helpers/production-build.js';
import { bundledForms, distinctiveLiterals } from './helpers/dev-a11y-style.js';

// One shared build for every describe block in this file (areas 1 and 6).
// The helper builds once per run, so each worker only waits for the result.
let build;

test.beforeAll(async () => {
  test.setTimeout(300_000);
  build = ensureAppBuild();
});

const distDoc = () => new JSDOM(readDist('index.html')).window.document;
const cssAssets = () => distFiles().filter((f) => f.endsWith('.css'));
const textAssets = () => distFiles().filter((f) => /\.(html|js|css)$/.test(f));
const expectedGate = () => {
  const source = readFileSync(path.join(REPO_ROOT, 'src/ui/theme.js'), 'utf8');
  const m = source.match(/export\s+const\s+DARK_THEME_ENABLED\s*=\s*(true|false)/);
  return m && m[1] === 'true' ? 'open' : 'closed';
};

const PALETTE_SELECTOR = /\.(?:[\w-]+\\:)*(?:bg|text|border|ring|fill|stroke|from|via|to|divide|outline|shadow|accent|caret|decoration)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}\b/;

test.describe('Groundline production build (area 1)', () => {
  // @spec UI-DS-BUILD-021
  test('npm run build:app builds the client into dist-web/ at the repository root', () => {
    expect(build.ok, build.output).toBe(true);
    expect(DIST_DIR).toBe(path.join(REPO_ROOT, 'dist-web'));
    expect(existsSync(path.join(DIST_DIR, 'index.html'))).toBe(true);
    expect(cssAssets().length).toBeGreaterThan(0);
  });

  // @spec UI-DS-THEME-004
  test('writes the dark-theme gate into the built HTML entry', () => {
    const html = readDist('index.html');
    const tag = html.match(/<html\b[^>]*>/i)[0];
    const values = [...tag.matchAll(/data-dark-theme-gate="([^"]*)"/g)].map((m) => m[1]);
    expect(values).toEqual([expectedGate()]);
  });

  // @spec UI-DS-A11Y-023, UI-DS-BUILD-004
  test('keeps lang="en" and the Groundline title in the built entry', () => {
    const doc = distDoc();
    expect(doc.documentElement.getAttribute('lang')).toBe('en');
    expect(doc.title).toBe('Groundline');
  });

  // @spec UI-DS-THEME-005, UI-DS-BUILD-017
  test('loads /theme-init.js as a classic head script before the bundle, with the script copied unchanged', () => {
    const doc = distDoc();
    const scripts = [...doc.querySelectorAll('script')];
    const init = scripts.find((s) => s.getAttribute('src') === '/theme-init.js');
    expect(init, 'built entry loads /theme-init.js').toBeDefined();
    expect(init.parentElement.tagName).toBe('HEAD');
    expect(init.getAttribute('type') ?? '').not.toBe('module');
    expect(init.hasAttribute('defer') || init.hasAttribute('async')).toBe(false);
    const bundle = scripts.find((s) => s.getAttribute('type') === 'module');
    expect(bundle, 'built entry loads the module bundle').toBeDefined();
    expect(bundle.getAttribute('src')).toMatch(/^\/assets\/.+\.js$/);
    // theme-init.js comes first in document order.
    expect(init.compareDocumentPosition(bundle) & 4).toBe(4);
    for (const s of scripts) expect(s.textContent.trim(), 'no inline script').toBe('');
    expect(readDist('theme-init.js')).toBe(readFileSync(path.join(REPO_ROOT, 'web/public/theme-init.js'), 'utf8'));
  });

  // @spec UI-DS-BRAND-013, UI-DS-BRAND-014
  test('ships the favicon and app icon under /brand/ and links them from the built entry', () => {
    const hrefs = [...distDoc().querySelectorAll('link[href]')].map((l) => l.getAttribute('href'));
    expect(hrefs).toContain('/brand/g1-favicon.svg');
    expect(hrefs).toContain('/brand/g1-appicon.svg');
    expect(distFiles()).toEqual(expect.arrayContaining(['brand/g1-favicon.svg', 'brand/g1-appicon.svg']));
  });

  // @spec UI-DS-BUILD-001
  test('ships compiled Tailwind CSS carrying the tokens, with no Tailwind CDN reference anywhere', () => {
    // Guard against a vacuous pass on an empty dist-web: the scan covers the
    // HTML entry, at least one script and at least one stylesheet.
    expect(textAssets().filter((f) => f.endsWith('.html')).length, 'HTML files scanned').toBeGreaterThanOrEqual(1);
    expect(textAssets().filter((f) => f.endsWith('.js')).length, 'scripts scanned').toBeGreaterThanOrEqual(1);
    expect(cssAssets().length, 'stylesheets scanned').toBeGreaterThanOrEqual(1);
    for (const f of textAssets()) expect(readDist(f), f).not.toMatch(/cdn\.tailwindcss\.com/i);
    const css = cssAssets().map(readDist).join('\n');
    expect(css).toMatch(/--surface:/);
    expect(css).toMatch(/\[data-theme=["']?dark["']?\]/);
    expect(css).toMatch(/--viz-meets:/);
    // Tailwind v4 compiled output: its theme layer, then its base layer (preflight).
    expect(css).toMatch(/@layer\s+theme\s*\{[\s\S]*@layer\s+base\s*\{/);
  });

  // @spec UI-DS-BUILD-024, UI-DS-TOKEN-003
  test('compiles no V1.103 or palette utility class into the Groundline stylesheet', () => {
    // Guard against a vacuous pass: at least one stylesheet is scanned.
    expect(cssAssets().length, 'stylesheets scanned').toBeGreaterThanOrEqual(1);
    for (const f of cssAssets()) {
      const hit = readDist(f).match(PALETTE_SELECTOR);
      expect(hit?.[0] ?? null, f).toBeNull();
    }
  });

  // @spec UI-DS-BUILD-011
  test('references no script, stylesheet or font on the internet, and bundles the fonts it uses', () => {
    const doc = distDoc();
    const references = [...doc.querySelectorAll('[src], link[href]')];
    // Guard against a vacuous pass: the entry references at least one script,
    // and at least one stylesheet and one bundled font are scanned.
    expect(doc.querySelectorAll('script[src]').length, 'scripts referenced by the entry').toBeGreaterThanOrEqual(1);
    expect(cssAssets().length, 'stylesheets scanned').toBeGreaterThanOrEqual(1);
    expect(
      cssAssets().some((f) => /url\(\s*["']?[^"')]+\.(woff2?|ttf|otf)/.test(readDist(f))),
      'a stylesheet references a bundled font',
    ).toBe(true);
    for (const el of references) {
      const url = el.getAttribute('src') ?? el.getAttribute('href');
      expect(url, url).not.toMatch(/^(https?:)?\/\//i);
    }
    const files = distFiles();
    for (const f of cssAssets()) {
      const css = readDist(f);
      expect(css, `${f} @import`).not.toMatch(/@import\s+(url\()?["']?(https?:)?\/\//i);
      for (const m of css.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)) {
        const url = m[1];
        if (url.startsWith('data:') || url.startsWith('#')) continue;
        expect(url, `${f} url()`).not.toMatch(/^(https?:)?\/\//i);
        if (/\.(woff2?|ttf|otf)(\?|#|$)/.test(url)) {
          const rel = url.startsWith('/') ? url.slice(1) : path.posix.join(path.posix.dirname(f), url);
          expect(files, `${url} is bundled`).toContain(rel.split(/[?#]/)[0]);
        }
      }
    }
  });
});

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

test.describe('V1.103 app unchanged (area 1)', () => {
  // @spec UI-DS-BUILD-020
  test('npm run build still builds the V1.103 app from the root index.html', () => {
    test.setTimeout(240_000);
    const outDir = mkdtempSync(path.join(os.tmpdir(), 'v1103-build-'));
    try {
      execFileSync(process.execPath, [path.join(REPO_ROOT, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', outDir, '--emptyOutDir'], {
        cwd: REPO_ROOT,
        stdio: 'pipe',
        timeout: 200_000,
      });
      const html = readFileSync(path.join(outDir, 'index.html'), 'utf8');
      expect(html).toContain('CARE NETWORK QA Local Test');
      expect(html).not.toContain('data-dark-theme-gate');
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  // @spec UI-DS-BUILD-020
  test('the V1.103 Vite dev server (npm run client) still serves the V1.103 app', async ({ request }) => {
    test.setTimeout(120_000);
    const port = await freePort();
    const child = spawn(process.execPath, [path.join(REPO_ROOT, 'node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
      cwd: REPO_ROOT,
      stdio: 'pipe',
    });
    try {
      const base = `http://127.0.0.1:${port}`;
      await expect
        .poll(async () => {
          try {
            return (await request.get(`${base}/`)).status();
          } catch {
            return 0;
          }
        }, { timeout: 60_000 })
        .toBe(200);
      const html = await (await request.get(`${base}/`)).text();
      expect(html).toContain('CARE NETWORK QA Local Test');
      expect(html).toContain('/src/main.jsx');
      expect(html).not.toContain('data-dark-theme-gate');
      expect((await request.get(`${base}/src/main.jsx`)).status()).toBe(200);
    } finally {
      child.kill();
    }
  });
});

// ---------------------------------------------------------------------------
// Area 6: the development-only gallery and shell preview are absent from the
// production build, and their routes are routes that do not exist.

/** The bundle text files of dist-web (HTML, JS, CSS). */
const bundleText = () =>
  distFiles()
    .filter((f) => /\.(html|js|mjs|css)$/.test(f))
    .map((f) => ({ file: f, text: readDist(f) }));

/** Each needle (in any bundled form) found in the bundle, as "needle in file". */
function bundleHits(needles) {
  const hits = [];
  for (const { file, text } of bundleText()) {
    for (const needle of needles) {
      if (bundledForms(needle).some((form) => text.includes(form))) hits.push(`${needle} in ${file}`);
    }
  }
  return hits;
}

test.describe('development-only modules in the production build (area 6)', () => {
  let preview;
  let base;

  test.beforeAll(async () => {
    test.setTimeout(300_000);
    if (!build?.ok) return;
    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    preview = spawn(
      process.execPath,
      [path.join(REPO_ROOT, 'node_modules/vite/bin/vite.js'), 'preview', '--config', 'vite.web.config.js', '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
      { cwd: REPO_ROOT, stdio: 'pipe' },
    );
    const deadline = Date.now() + 60_000;
    for (;;) {
      try {
        if ((await fetch(`${base}/`)).ok) break;
      } catch {
        // not listening yet
      }
      if (Date.now() > deadline) throw new Error('vite preview did not start');
      await new Promise((r) => setTimeout(r, 300));
    }
  });

  test.afterAll(() => {
    preview?.kill();
  });

  /** The rendered page for a hash in the production build: root text, title, theme, h1s. */
  async function renderedAt(page, hash) {
    // The sign-in screen adds its demo accounts when GET /api/auth/config answers, which can take longer than the
    // settle pause under load, so the page is read only after that answer.
    const config = page.waitForResponse((res) => res.url().includes('/api/auth/config'), { timeout: 30_000 });
    await page.goto(`${base}/?v=${encodeURIComponent(hash)}${hash}`);
    await page.waitForFunction(() => (document.getElementById('root')?.childElementCount ?? 0) > 0, null, { timeout: 15_000 });
    await config;
    await page.waitForTimeout(300);
    return page.evaluate(() => ({
      text: document.getElementById('root').innerText.trim(),
      title: document.title,
      theme: document.documentElement.getAttribute('data-theme'),
      h1: [...document.querySelectorAll('h1')].map((h) => h.textContent.trim()),
      navs: document.querySelectorAll('nav').length,
    }));
  }

  // @spec UI-DS-DEV-002
  test('#/dev/gallery renders exactly as a route that does not exist', async ({ page }) => {
    expect(build.ok, build.output).toBe(true);
    const unknown = await renderedAt(page, '#/dev/no-such-page');
    const gallery = await renderedAt(page, '#/dev/gallery?theme=dark');
    expect(gallery.h1).not.toContain('Design system gallery');
    expect(gallery.title).not.toMatch(/Design system gallery/);
    expect(gallery.text).not.toMatch(/Design system gallery|Primitives|Typography and spacing/);
    expect(gallery.text).toBe(unknown.text);
    expect(gallery.h1).toEqual(unknown.h1);
    // The gallery's theme parameter does nothing in production.
    expect(gallery.theme).toBe(unknown.theme);
  });

  // @spec UI-NAV-DEV-002
  test('#/dev/shell renders exactly as a route that does not exist', async ({ page }) => {
    expect(build.ok, build.output).toBe(true);
    const unknown = await renderedAt(page, '#/dev/no-such-page');
    for (const hash of ['#/dev/shell', '#/dev/shell?role=administrator&theme=dark&path=%23%2Fwork']) {
      const shell = await renderedAt(page, hash);
      expect(shell.h1, hash).not.toContain('Shell preview');
      // The fixture organization and endorsement equal ORGANIZATION_DEFAULTS (MDATA-ORG-018), so they are not fixture markers.
      // The fixture environment name equals the server's GL_ENVIRONMENT_NAME in playwright.config.js, which the real
      // sign-in screen shows (UI-NAV-SIGNIN-018), so it is not a fixture marker either.
      expect(shell.text, hash).not.toMatch(/Shell preview|Test Administrator/);
      expect(shell.text, hash).toBe(unknown.text);
      expect(shell.navs, hash).toBe(unknown.navs);
      expect(shell.theme, hash).toBe(unknown.theme);
    }
  });

  // @spec UI-DS-DEV-002
  test('dist-web contains no gallery module and no gallery fixture', () => {
    expect(build.ok, build.output).toBe(true);
    expect(distFiles().filter((f) => /DesignGallery|galleryFixtures/i.test(f))).toEqual([]);
    const fixtureStrings = distinctiveLiterals('src/ui/dev/galleryFixtures.js');
    expect(fixtureStrings.length, 'the gallery fixture holds sample values').toBeGreaterThan(0);
    const galleryStrings = distinctiveLiterals('src/ui/dev/DesignGallery.jsx');
    expect(galleryStrings).toContain('Design system gallery');
    expect(bundleHits(['DesignGallery', 'GALLERY_FIXTURES', 'galleryFixtures', ...galleryStrings, ...fixtureStrings])).toEqual([]);
  });

  // @spec UI-NAV-DEV-002
  test('dist-web contains no shell preview module and no shell fixture', () => {
    expect(build.ok, build.output).toBe(true);
    expect(distFiles().filter((f) => /ShellPreview|fixtures/i.test(f))).toEqual([]);
    const fixtureStrings = distinctiveLiterals('src/shell/dev/fixtures.js');
    // Fixture module markers: the endorsement line is also ORGANIZATION_DEFAULTS (MDATA-ORG-018), which a production page shows as server data.
    expect(fixtureStrings).toEqual(expect.arrayContaining(['Local pilot · synthetic data only', 'Test Administrator', 'Test Program Director']));
    const previewStrings = distinctiveLiterals('src/shell/dev/ShellPreview.jsx');
    expect(previewStrings).toEqual(expect.arrayContaining(['Shell preview']));
    expect(
      bundleHits([
        'ShellPreview',
        'SHELL_FIXTURE_USERS',
        'SHELL_FIXTURE_BRANDING',
        ...previewStrings,
        ...fixtureStrings,
      ]),
    ).toEqual([]);
  });
});
