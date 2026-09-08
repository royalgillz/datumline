// The dark-theme crawl through a gate-open test build (build slice 11,
// sub-slice 11b, area B14; decision G286 in
// docs/research/slice11/decisions-11.md).
//
// The production gate (`DARK_THEME_ENABLED` in src/ui/theme.js) stays as it
// is (UI-DS-THEME-003 unchanged; opening it is the owner's call). The test
// build is the production bundle of `npm run build:app` (built once per run
// by helpers/production-build.js ensureAppBuild) copied to a temporary folder
// with its HTML entry's `data-dark-theme-gate` set to "open": every runtime
// reader of the gate (theme-init.js, getThemeGate in src/ui/theme.js, the
// user menu and the palette) reads that attribute, which the Vite transform
// writes from the constant, so the copy behaves exactly as a build with the
// constant set to true.
//
// The browser loads that build on the Datumline origin
// (http://localhost:5174): every request outside /api is answered from the
// copy, and /api goes on to the running server through Vite's proxy, so the
// session cookie and the server's origin check stay as they are. The theme
// comes from the real path an open gate takes: no stored choice, the
// context's prefers-color-scheme set to light or dark, applied by
// theme-init.js before first paint.
//
// Every chart page is crawled in both themes, for the roles that reach it:
// the Insights Overview (QA Lead, Operational Lead, Program Director,
// Administrator) and My performance (QAS, Operational Personnel), the drill
// page, the workflow map, the weekly brief, SLA compliance, the Care
// Navigator directory and profile, the Reports list, every seeded report
// page and the builder with its preview. On each: the gate reads open and
// <html> carries the theme, zero console errors, zero axe WCAG 2.2 AA
// violations, and every colour painted by an SVG chart mark (fill, stroke,
// gradient stop) resolves to a colour token of src/ui/tokens.css in that
// theme (RPT-CHART-009). A static check confirms the crawl covers every
// route whose page module lives in src/insights/ (the reporting pages),
// so a new chart page cannot be left out (RPT-CHART-010).
//
// The crawl sends no write. Test data only: the accounts are the fictional ones in
// START-HERE.txt.
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

import { WCAG_22_AA_TAGS } from './helpers/dev-a11y-style.js';
import { DIST_DIR, REPO_ROOT, ensureAppBuild, readDist } from './helpers/production-build.js';
import { AUDIENCE_ROLES, LIVE_TIMEOUT, WIDE, latestVersion, reportName, seededDefinitions } from './helpers/report-flow.js';
import { signInAs } from './helpers/sessions.js';

const ORIGIN = 'http://localhost:5174';
const PRODUCT = 'Datumline';
const THEMES = Object.freeze(['light', 'dark']);

/** The route IDs this crawl visits; every src/insights page route must be among them. */
const CRAWLED_ROUTES = Object.freeze(['insights', 'insights.drill', 'insights.flow', 'insights.brief', 'sla.compliance', 'careNavigators', 'careNavigator', 'reports', 'report', 'reports.builder', 'insights.aiAgreement']);

/** Every colour custom property declared in src/ui/tokens.css (both theme blocks declare the same names). */
function colourTokenNames() {
  const css = readFileSync(path.join(REPO_ROOT, 'src/ui/tokens.css'), 'utf8');
  return [...new Set([...css.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]))];
}

/** The route IDs PAGE_COMPONENTS maps to a page module in src/insights/, read from src/shell/RoutedPage.jsx. */
function insightsPageRoutes() {
  const source = readFileSync(path.join(REPO_ROOT, 'src/shell/RoutedPage.jsx'), 'utf8');
  const fromInsights = new Set([...source.matchAll(/import\s*\{([^}]+)\}\s*from\s*'\.\.\/insights\/[^']+'/g)].flatMap((m) => m[1].split(',').map((s) => s.trim().split(/\s+as\s+/).pop())));
  const block = source.match(/PAGE_COMPONENTS\s*=\s*Object\.freeze\(\{([\s\S]*?)\}\)/)[1];
  return [...block.matchAll(/^\s*'?([\w.]+)'?\s*:\s*(\w+)/gm)].filter((m) => fromInsights.has(m[2])).map((m) => m[1]);
}

/** Copy the production build and open its dark-theme gate; returns the folder. */
function gateOpenBuild() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'datumline-gate-open-'));
  cpSync(DIST_DIR, dir, { recursive: true });
  const entry = path.join(dir, 'index.html');
  const html = readFileSync(entry, 'utf8');
  const opened = html.replace(/data-dark-theme-gate="(?:open|closed)"/, 'data-dark-theme-gate="open"');
  expect(opened, 'the built entry carries the gate attribute').toMatch(/<html\b[^>]*data-dark-theme-gate="open"/);
  writeFileSync(entry, opened);
  return dir;
}

/** Answer every request to the Datumline origin outside /api from `dir` (the SPA entry for "/"). */
async function serveBuild(context, dir) {
  await context.route(
    (url) => url.origin === ORIGIN && !url.pathname.startsWith('/api'),
    async (route) => {
      const { pathname } = new URL(route.request().url());
      const file = path.join(dir, pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, ''));
      if (!file.startsWith(dir) || !existsSync(file) || statSync(file).isDirectory()) return route.fulfill({ status: 404, body: 'Not found' });
      return route.fulfill({ path: file });
    },
  );
}

/** Painted SVG colours inside main that are not a token colour of the current theme. */
function chartColourOffenders(page, tokenNames) {
  return page.evaluate((names) => {
    const mainEl = document.getElementById('main-content') ?? document.querySelector('main');
    const probe = document.createElement('span');
    mainEl.appendChild(probe);
    const allowed = new Set();
    for (const name of names) {
      probe.style.color = '';
      probe.style.color = `var(${name})`;
      allowed.add(getComputedStyle(probe).color);
    }
    probe.remove();
    const NONE = (value) => !value || value === 'none' || value === 'transparent' || value === 'rgba(0, 0, 0, 0)' || value.startsWith('url(');
    const FILLED = 'path, rect, circle, ellipse, polygon, text, tspan';
    const STROKED = 'path, rect, circle, ellipse, polygon, line, polyline';
    const offenders = [];
    let painted = 0;
    // Icons (lucide) are not chart marks; every other SVG in main is.
    const charts = [...mainEl.querySelectorAll('svg')].filter((svg) => !svg.classList.contains('lucide'));
    for (const svg of charts) {
      for (const el of svg.querySelectorAll('*')) {
        // A clip path or mask shape (Recharts' plot-area clip rectangle) is geometry, never painted.
        if (el.closest('clipPath, mask')) continue;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') continue;
        const paints = [];
        if (el.matches(FILLED) && cs.fillOpacity !== '0') paints.push(['fill', cs.fill]);
        if (el.matches(STROKED) && cs.strokeOpacity !== '0' && cs.strokeWidth !== '0px') paints.push(['stroke', cs.stroke]);
        if (el.tagName.toLowerCase() === 'stop') paints.push(['stop-color', cs.stopColor]);
        for (const [property, value] of paints) {
          if (NONE(value)) continue;
          painted += 1;
          if (!allowed.has(value)) offenders.push(`${el.tagName.toLowerCase()}${el.getAttribute('class') ? `.${el.getAttribute('class').split(/\s+/)[0]}` : ''} ${property} ${value}`);
        }
      }
    }
    return { painted, offenders: [...new Set(offenders)].slice(0, 20) };
  }, tokenNames);
}

async function axeViolations(page) {
  const results = await new AxeBuilder({ page }).withTags(WCAG_22_AA_TAGS).analyze();
  return results.violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`);
}

let buildDir;
let seeded;
let firstHref;

test.describe('dark-theme crawl through the gate-open test build', () => {
  test.beforeAll(async ({ browser }) => {
    test.setTimeout(420_000);
    const built = ensureAppBuild();
    expect(built.ok, built.output).toBe(true);
    buildDir = gateOpenBuild();
    const admin = await signInAs(browser, 'administrator');
    try {
      seeded = await seededDefinitions(admin.page.request);
    } finally {
      await admin.context.close();
    }
    // A drill target and a Care Navigator read from the pages that link to them, never assumed.
    const director = await signInAs(browser, 'program_director');
    try {
      const page = director.page;
      firstHref = {};
      const rail = page.locator('[data-slot="kpi-rail"] a[href^="#/insights/drill?"]').first();
      await expect(rail).toBeVisible({ timeout: LIVE_TIMEOUT });
      firstHref.drill = await rail.getAttribute('href');
      await page.evaluate(() => {
        window.location.hash = '#/care-navigators';
      });
      const profile = page.locator('#main-content a[href^="#/care-navigators/"]').first();
      await expect(profile).toBeVisible({ timeout: LIVE_TIMEOUT });
      // Over the current year, so the profile's score trend (RPT-PROFILE-021) has the points it needs to draw: over the
      // default 30 days a Care Navigator with evaluations in fewer than 3 weeks shows the trend's empty state instead.
      firstHref.careNavigator = `${await profile.getAttribute('href')}?preset=current_year`;
    } finally {
      await director.context.close();
    }
  });

  test.afterAll(() => {
    if (buildDir) rmSync(buildDir, { recursive: true, force: true });
  });

  /** The chart pages each role reaches. `charts` asks that at least one SVG mark is painted. */
  function chartVisits(role) {
    const report = (definition) => ({ hash: `#/reports/${definition.id}`, title: reportName(definition), charts: false });
    const overview = { hash: '#/insights', charts: true };
    // My performance shows tiles only: the KPI tile sparkline is deferred (reporting design, Deferred 13).
    if (role === 'qas' || role === 'ops_personnel') return [{ ...overview, title: 'My performance', charts: false }];
    if (role === 'administrator') {
      return [
        { ...overview, title: 'Overview' },
        { hash: '#/reports', title: 'Reports' },
        ...seeded.all.filter((d) => !d.deleted && latestVersion(d)).map(report),
        { hash: `#/reports/builder?id=${seeded.dirty.id}`, title: 'Report builder' },
      ];
    }
    const visits = [{ ...overview, title: 'Overview' }, { hash: '#/reports', title: 'Reports' }, report(seeded.byAudience[role])];
    if (role === 'program_director') {
      visits.push(
        { hash: firstHref.drill, title: 'Figure drill-down' },
        { hash: '#/insights/flow', title: 'Workflow map', charts: true },
        { hash: '#/insights/brief', title: 'Weekly brief' },
        { hash: '#/insights/ai-agreement', title: 'AI agreement' },
        { hash: '#/sla/compliance', title: 'SLA compliance', charts: true },
        { hash: '#/care-navigators' },
        { hash: firstHref.careNavigator, charts: true },
      );
    }
    return visits;
  }

  // @spec RPT-CHART-010, UI-DS-THEME-017
  test('the crawl covers every route whose page module is a reporting page in src/insights/', () => {
    const routes = insightsPageRoutes();
    expect(routes.length, 'reporting page routes in PAGE_COMPONENTS').toBeGreaterThanOrEqual(7);
    for (const id of routes) expect(CRAWLED_ROUTES, `${id} is crawled in both themes`).toContain(id);
    for (const id of ['reports', 'report', 'reports.builder']) expect(routes, `${id} is registered to a src/insights page (G279)`).toContain(id);
  });

  // @spec UI-DS-THEME-017
  test('the test build opens the gate while the production build keeps the gate the source constant sets', () => {
    const source = readFileSync(path.join(REPO_ROOT, 'src/ui/theme.js'), 'utf8');
    const constant = source.match(/export\s+const\s+DARK_THEME_ENABLED\s*=\s*(true|false)/)[1];
    expect(readDist('index.html')).toMatch(new RegExp(`data-dark-theme-gate="${constant === 'true' ? 'open' : 'closed'}"`));
    expect(readFileSync(path.join(buildDir, 'index.html'), 'utf8')).toMatch(/data-dark-theme-gate="open"/);
    // Only the entry differs: the bundle is the production one.
    const bundle = readDist('index.html').match(/src="(\/assets\/[^"]+\.js)"/)[1];
    expect(readFileSync(path.join(buildDir, bundle), 'utf8')).toBe(readDist(bundle.slice(1)));
  });

  for (const role of [...AUDIENCE_ROLES, 'administrator', 'qas', 'ops_personnel']) {
    // @spec RPT-CHART-009, RPT-CHART-010, UI-DS-THEME-017, DATA-BUILD-011, UI-DS-A11Y-001
    test(`${role}: every chart page it reaches passes the crawl and axe in the light and the dark theme, with chart colours from the theme tokens`, async ({ browser }) => {
      test.setTimeout(600_000);
      const tokens = colourTokenNames();
      expect(tokens).toEqual(expect.arrayContaining(['--viz-cat-1', '--viz-grid', '--text', '--surface']));
      const session = await signInAs(browser, role, { viewport: WIDE });
      const { context, page, watch } = session;
      try {
        await serveBuild(context, buildDir);
        let visit = 0;
        for (const theme of THEMES) {
          await page.emulateMedia({ colorScheme: theme });
          for (const target of chartVisits(role)) {
            const label = `${role}/${theme} ${target.hash}`;
            visit += 1;
            watch.reset();
            await page.goto(`/?theme-crawl=${visit}${target.hash}`);
            await expect(page.locator('html'), `${label}: gate`).toHaveAttribute('data-dark-theme-gate', 'open');
            await expect(page.locator('html'), `${label}: theme from prefers-color-scheme`).toHaveAttribute('data-theme', theme);
            await expect(page.getByRole('main').getByRole('heading', { level: 1 }).first(), `${label}: h1`).toBeVisible({ timeout: LIVE_TIMEOUT });
            if (target.title) await expect(page, `${label}: title`).toHaveTitle(`${target.title} · ${PRODUCT}`, { timeout: LIVE_TIMEOUT });
            await expect
              .poll(() => page.evaluate(() => [...document.querySelectorAll('[data-slot="skeleton"]')].filter((el) => el.getClientRects().length > 0).length), {
                timeout: LIVE_TIMEOUT,
                message: `${label}: loaded`,
              })
              .toBe(0);
            await page.evaluate(() => document.fonts.ready);
            await page.waitForTimeout(500);

            const colours = await chartColourOffenders(page, tokens);
            if (target.charts) expect.soft(colours.painted, `${label}: chart marks painted`).toBeGreaterThan(0);
            expect.soft(colours.offenders, `${label}: chart colours outside the ${theme} theme tokens`).toEqual([]);
            expect.soft(await axeViolations(page), `${label}: WCAG 2.2 AA violations`).toEqual([]);
            expect.soft([...watch.consoleErrors], `${label}: console errors`).toEqual([]);
          }
        }
      } finally {
        await context.close();
      }
    });
  }
});
