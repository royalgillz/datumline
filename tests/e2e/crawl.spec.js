// The Playwright crawl (UI-DS Accessibility Foundations, Build Setup): every
// route of src/shell/routes.js, with sample params, for each of IAM's six role
// keys in both themes through the development-only shell preview, then the
// design-system gallery and the shell preview's role picker. Each page runs
// @axe-core/playwright with the WCAG 2.2 AA tags and is checked for console
// errors, exactly one h1 holding the page title, the skip link, and requests
// to /api.
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {
  ROLE_KEYS,
  SAMPLE_HASHES,
  SKIP_LINK_NAME,
  THEMES,
  WCAG_22_AA_TAGS,
  galleryUrl,
  loadRoutes,
  previewUrl,
  sampleHashFor,
  watchPage,
} from './helpers/dev-a11y-style.js';

const PRINT_PATTERN = /\/evaluations\/:id\/print$/;

// The report page is crawled on a seeded report definition (the first published
// definition of scripts/seed/plan.js, the same ID in every seeded store).
const SEEDED_REPORT_ID = 'RPD-01M4DX49Y0WQ7E461HK99V08YK';
const crawlHashFor = (pattern) => (pattern.replace(/^#/, '') === '/reports/:id' ? `#/reports/${SEEDED_REPORT_ID}` : sampleHashFor(pattern));

const NOT_PERMITTED_TITLE = 'This page is not available for your role';
const NOT_FOUND_TITLE = 'This page does not exist';

/**
 * The page title a route hash shows to a role in the shell preview, from the
 * real route table and IAM's capability matrix: the route's title(params)
 * when the role may open it, the not-permitted page's title when it may not,
 * and the not-found page's title for a hash that names no route.
 */
function expectedPageTitle(page, role, hash) {
  return page.evaluate(
    async ({ roleKey, routeHash, notPermitted, notFound }) => {
      const routes = await import('/src/shell/routes.js');
      const { capabilitiesFor } = await import('/src/domain/capabilities.js');
      const match = routes.matchRoute(routeHash);
      const route = routes.routeById(match.routeId);
      if (!route) return notFound;
      if (!routes.canOpenRoute(route, capabilitiesFor(roleKey))) return notPermitted;
      return route.title(match.params);
    },
    { roleKey: role, routeHash: hash, notPermitted: NOT_PERMITTED_TITLE, notFound: NOT_FOUND_TITLE },
  );
}

/**
 * Loads `url` as a fresh document and runs every crawl check on it, recording
 * soft failures so one run reports every broken page. `cacheKey` makes each
 * visit a full navigation rather than a same-document hash change.
 * `pageTitle` is the title the page's one h1 must hold.
 */
async function crawlPage(page, watch, { url, label, theme, pageTitle, expectSkipLink = true, cacheKey }) {
  watch.reset();
  const [base, hash] = url.split('#');
  await page.goto(`${base}?crawl=${cacheKey}#${hash}`);
  await expect(page.locator('h1').first(), `${label}: an h1 renders`).toBeVisible();
  // Let lazy chunks, fonts and effects settle before measuring.
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(150);

  if (theme) {
    expect.soft(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), `${label}: theme`).toBe(theme);
  }

  // UI-DS-PAGE-001: exactly one h1, holding the page title.
  expect.soft(await page.locator('h1').count(), `${label}: exactly one h1`).toBe(1);
  expect(pageTitle, `${label}: the crawl names the expected page title`).toEqual(expect.any(String));
  const h1Text = ((await page.locator('h1').first().textContent()) ?? '').replace(/\s+/g, ' ').trim();
  expect.soft(h1Text, `${label}: the h1 holds the page title`).toBe(pageTitle);

  // UI-DS-A11Y-024: a skip link to #main-content, and the target exists.
  if (expectSkipLink) {
    expect.soft(await page.getByRole('link', { name: SKIP_LINK_NAME }).count(), `${label}: one skip link`).toBe(1);
    expect.soft(await page.locator('#main-content').count(), `${label}: #main-content exists`).toBe(1);
  }

  // UI-DS-A11Y-025, -026, -001: axe with the WCAG 2.2 AA rule tags.
  const results = await new AxeBuilder({ page }).withTags(WCAG_22_AA_TAGS).analyze();
  const summary = (v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`;
  const blocking = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect.soft(blocking.map(summary), `${label}: axe serious or critical violations`).toEqual([]);
  expect.soft(results.violations.map(summary), `${label}: any WCAG 2.2 AA violation`).toEqual([]);

  // UI-DS-A11Y-027: no console error. UI-DS-DEV-003 / UI-NAV-DEV-003: no /api request.
  expect.soft([...watch.consoleErrors], `${label}: console errors`).toEqual([]);
  expect.soft([...watch.apiRequests], `${label}: requests to /api`).toEqual([]);
}

test.describe('crawl setup', () => {
  // @spec UI-DS-BUILD-015
  test('the crawl runs in Chromium', async ({ browserName, page }, testInfo) => {
    expect(browserName).toBe('chromium');
    expect(testInfo.project.use.defaultBrowserType ?? browserName).toBe('chromium');
    // Guard against a vacuous pass: the browser that runs the crawl is a real
    // Chromium page, and it loads a route table with routes to crawl.
    await page.goto('/');
    expect(await page.evaluate(() => navigator.userAgent)).toMatch(/Chrome\//);
    const routes = await loadRoutes(page);
    expect(routes.length, 'routes to crawl').toBeGreaterThanOrEqual(20);
  });

  // @spec UI-DS-A11Y-025
  test('enumerates every route of src/shell/routes.js with a sample hash', async ({ page }) => {
    await page.goto('/');
    const routes = await loadRoutes(page);
    expect(routes.length).toBeGreaterThanOrEqual(Object.keys(SAMPLE_HASHES).length - 2);
    // Every pattern of the design's route table is present in ROUTES.
    const patterns = routes.map((r) => r.pattern.replace(/^#/, ''));
    for (const pattern of Object.keys(SAMPLE_HASHES).filter((p) => !['/sign-in', '/set-password'].includes(p))) {
      expect(patterns, pattern).toContain(pattern);
    }
    // And every ROUTES entry gets a concrete hash with no unfilled parameter.
    for (const route of routes) {
      const hash = sampleHashFor(route.pattern);
      expect(hash, route.id).toMatch(/^#\//);
      expect(hash, route.id).not.toContain(':');
    }
  });
});

for (const role of ROLE_KEYS) {
  for (const theme of THEMES) {
    test.describe(`crawl: ${role}, ${theme} theme`, () => {
      // @spec UI-DS-A11Y-001, UI-DS-A11Y-024, UI-DS-A11Y-025, UI-DS-A11Y-026, UI-DS-A11Y-027, UI-DS-PAGE-001, UI-NAV-DEV-003, UI-DS-BUILD-015
      test(`every route passes axe, has one h1 and a skip link, logs no console error and sends no /api request`, async ({
        page,
        browserName,
      }) => {
        test.setTimeout(900_000);
        expect(browserName).toBe('chromium');
        const watch = watchPage(page);
        await page.goto('/');
        const routes = await loadRoutes(page);
        expect(routes.length).toBeGreaterThan(0);

        let n = 0;
        for (const route of routes) {
          const hash = crawlHashFor(route.pattern);
          n += 1;
          await crawlPage(page, watch, {
            url: previewUrl({ role, theme, path: hash }),
            label: `${role}/${theme} ${route.id} ${hash}`,
            theme,
            pageTitle: await expectedPageTitle(page, role, hash),
            // The print view renders without the shell chrome (UI-NAV-SHELL-024).
            expectSkipLink: !PRINT_PATTERN.test(route.pattern),
            cacheKey: `${role}-${theme}-${n}`,
          });
        }
        // The unknown-route page, reached through the same preview.
        await crawlPage(page, watch, {
          url: previewUrl({ role, theme, path: '#/no-such-page' }),
          label: `${role}/${theme} unknown route`,
          theme,
          pageTitle: NOT_FOUND_TITLE,
          cacheKey: `${role}-${theme}-unknown`,
        });
      });
    });
  }
}

test.describe('crawl: development pages', () => {
  for (const theme of THEMES) {
    // @spec UI-DS-A11Y-001, UI-DS-A11Y-024, UI-DS-A11Y-025, UI-DS-A11Y-026, UI-DS-A11Y-027, UI-DS-PAGE-001, UI-DS-DEV-003
    test(`the design-system gallery in the ${theme} theme passes the crawl checks`, async ({ page }) => {
      test.setTimeout(180_000);
      const watch = watchPage(page);
      await crawlPage(page, watch, {
        url: galleryUrl(theme),
        label: `gallery/${theme}`,
        theme,
        pageTitle: 'Design system gallery',
        cacheKey: `gallery-${theme}`,
      });
    });
  }

  // @spec UI-DS-A11Y-025, UI-DS-A11Y-026, UI-DS-A11Y-027, UI-DS-PAGE-001, UI-NAV-DEV-003
  test('the shell preview role picker passes the crawl checks', async ({ page }) => {
    test.setTimeout(120_000);
    const watch = watchPage(page);
    await crawlPage(page, watch, {
      url: previewUrl({}),
      label: 'shell preview role picker',
      theme: 'light',
      pageTitle: 'Shell preview',
      cacheKey: 'picker',
    });
  });
});
