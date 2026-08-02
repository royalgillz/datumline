// The slice-3 closure crawl in Chromium against the seeded store on port
// 5174 (sub-slice 3e, area E8). For each of the six seeded role accounts in
// both themes, signed in through the real sign-in screen
// (helpers/sessions.js), it opens every slice-3 route of the route table the
// role may open: My Work, the pipeline board and table views, the evaluation
// list and one seeded evaluation page, the Care Navigator directory and one
// profile, the Insights Overview or My performance, one figure drill-down
// (the first drill link the Insights page shows), the workflow map, the
// weekly brief, SLA compliance, the notification center and the search
// page. Each page is checked for its browser title, its screen (never the
// "Arrives in slice" placeholder), exactly one h1, the skip link, no
// @axe-core/playwright violation with the WCAG 2.2 AA tags, and no console
// error or page error.
//
// The slice-3 routes are read from src/shell/routes.js in the browser
// (through the dev server, as helpers/dev-a11y-style.js loadRoutes does), so
// a slice-3 route added to the table joins the crawl, and a route the crawl
// cannot plan fails it.
//
// Two more scenarios close the slice: two role sessions side by side (the
// slice involves every role), and the design-system gallery in both themes
// showing every primitive exported by src/ui/index.js and the slice-3
// primitives in their states, with no console error and no /api request.
//
// The dark-theme gate is closed in the Groundline build, so the dark pass
// sets data-theme="dark" on <html> after each navigation, as the 3b and 3d
// crawls do. Organization-name, primitive-marker and ID-font checks of those
// crawls are not repeated here.
//
// Staged under tests/_pending/e2e/; the 3e pre-flight moves it unchanged to
// tests/e2e/, so the imports below are relative to that final place. Test
// data only: the accounts are the fictional ones in START-HERE.txt.
import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

import { SKIP_LINK_NAME, THEMES, WCAG_22_AA_TAGS, gallerySection, gotoGallery, watchPage } from './helpers/dev-a11y-style.js';
import { ROLE_KEYS, currentUser, signInAs } from './helpers/sessions.js';

const PRODUCT = 'Groundline';

/** The signed-in route patterns build slice 3 delivers (shell design, table of screens and build slices). */
const SLICE3_PATTERNS = Object.freeze([
  '#/care-navigators',
  '#/care-navigators/:id',
  '#/evaluations',
  '#/evaluations/:id',
  '#/insights',
  '#/insights/brief',
  '#/insights/drill',
  '#/insights/flow',
  '#/notifications',
  '#/pipeline',
  '#/search',
  '#/sla/compliance',
  '#/work',
]);

/** Insights first, so its drill link is known before the drill route is planned. */
const VISIT_ORDER = [
  '#/work',
  '#/pipeline',
  '#/evaluations',
  '#/evaluations/:id',
  '#/care-navigators',
  '#/care-navigators/:id',
  '#/insights',
  '#/insights/drill',
  '#/insights/flow',
  '#/insights/brief',
  '#/sla/compliance',
  '#/notifications',
  '#/search',
];

/**
 * The slice-3 entries of the route table, as { id, pattern, open, title },
 * where `open` is canOpenRoute for `capabilities` and `title` the tab title
 * of a pattern without parameters (null otherwise): the route title, or the
 * sidebar label resolved for `capabilities` on a route a capability-labelled
 * item opens (UI-NAV-URL-013).
 */
function sliceThreeRoutes(page, capabilities) {
  return page.evaluate(async (caps) => {
    const mod = await import('/src/shell/routes.js');
    const nav = await import('/src/shell/nav.js');
    const list = Array.isArray(mod.ROUTES) ? mod.ROUTES : Object.values(mod.ROUTES);
    const labelled = (route) => nav.NAV_ITEMS.find((item) => item.labelByCapability && mod.matchRoute(item.route).routeId === route.id);
    return list
      .filter((route) => route.slice === 3 && !route.public)
      .map((route) => ({
        id: route.id,
        pattern: String(route.pattern),
        open: caps ? mod.canOpenRoute(route, caps) : null,
        title: String(route.pattern).includes(':') ? null : caps && labelled(route) ? nav.navItemLabel(labelled(route), caps) : route.title({}, null),
      }));
  }, capabilities ?? null);
}

function expectedUserHeaders(user) {
  return { 'X-Groundline-Expected-User': user.id };
}

/** The first evaluation the signed-in user's list returns, or null. */
async function firstEvaluationId(page, user) {
  const res = await page.request.get('/api/evaluations?limit=1', { headers: expectedUserHeaders(user) });
  expect(res.status(), await res.text()).toBe(200);
  const [summary] = (await res.json()).data;
  return summary?.id ?? null;
}

/** The first Care Navigator of the signed-in user's bootstrap, or null. */
async function firstCareNavigator(page, user) {
  const res = await page.request.get('/api/bootstrap', { headers: expectedUserHeaders(user) });
  expect(res.status(), await res.text()).toBe(200);
  const [careNavigator] = (await res.json()).data.careNavigators ?? [];
  return careNavigator ?? null;
}

async function applyTheme(page, theme) {
  if (theme === 'dark') {
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  }
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
}

/** Open a hash in the signed-in app and wait for its title and h1. */
async function openRoute(page, { hash, title }) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
  await expect(page).toHaveTitle(title, { timeout: 30000 });
  await expect(page.getByRole('main').getByRole('heading', { level: 1 }).first()).toBeVisible({ timeout: 30000 });
  // Let lazy chunks, fonts, charts and the first reads settle before measuring.
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(500);
}

/** The hash of the first figure drill link on the current page, or null. */
function firstDrillHash(page) {
  return page.evaluate(() => {
    const link = [...document.querySelectorAll('main a[href*="#/insights/drill?"]')].find((a) => a.getClientRects().length > 0);
    if (!link) return null;
    const href = link.getAttribute('href');
    return href.slice(href.indexOf('#'));
  });
}

const axeSummary = (v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`;

test.describe('slice-3 route table', () => {
  // @spec DATA-BUILD-010
  test('delivers the slice-3 screens: every signed-in route the slice owns is in the route table as slice 3', async ({ page }) => {
    await page.goto('/');
    const routes = await sliceThreeRoutes(page, null);
    expect(routes.map((r) => r.pattern).sort()).toEqual([...SLICE3_PATTERNS].sort());
  });
});

for (const role of ROLE_KEYS) {
  for (const theme of THEMES) {
    test.describe(`crawl slice 3: ${role}, ${theme} theme`, () => {
      // RPT-CHART-010: every chart page (Insights, drill, workflow map, weekly brief, SLA compliance, Care Navigator profile) in both themes; this crawl is the dark-theme gate.
      // @spec UI-DS-A11Y-001, DATA-BUILD-010, DATA-BUILD-011, RPT-CHART-010
      test('every slice-3 route the role may open shows its screen, passes axe WCAG 2.2 AA, has one h1 and a skip link, and logs no console error', async ({
        browser,
        browserName,
      }) => {
        test.setTimeout(600_000);
        expect(browserName).toBe('chromium');
        const { context, page, user, watch } = await signInAs(browser, role);
        try {
          const routes = (await sliceThreeRoutes(page, user.capabilities ?? [])).filter((r) => r.open);
          const byPattern = new Map(routes.map((r) => [r.pattern, r]));
          const unplanned = routes.map((r) => r.pattern).filter((p) => !VISIT_ORDER.includes(p));
          expect(unplanned, `${role}: slice-3 routes the crawl has no visit for`).toEqual([]);

          const evaluationId = byPattern.has('#/evaluations/:id') ? await firstEvaluationId(page, user) : null;
          const careNavigator = byPattern.has('#/care-navigators/:id') ? await firstCareNavigator(page, user) : null;
          let drillHash = null;
          const crawled = new Set();

          for (const pattern of VISIT_ORDER) {
            const route = byPattern.get(pattern);
            if (!route) continue;
            const visits = [];
            if (pattern === '#/pipeline') {
              visits.push({ hash: '#/pipeline?view=board' }, { hash: '#/pipeline?view=table' });
            } else if (pattern === '#/evaluations/:id') {
              expect.soft(evaluationId, `${role}: the seeded store has an evaluation this role can read`).not.toBeNull();
              if (evaluationId) visits.push({ hash: `#/evaluations/${evaluationId}`, title: `${evaluationId} · ${PRODUCT}` });
            } else if (pattern === '#/care-navigators/:id') {
              expect.soft(careNavigator, `${role}: the seeded store has a Care Navigator in this role's scope`).not.toBeNull();
              if (careNavigator) visits.push({ hash: `#/care-navigators/${careNavigator.id}`, title: `${careNavigator.name} · ${PRODUCT}` });
            } else if (pattern === '#/insights/drill') {
              expect.soft(drillHash, `${role}: the Insights page links a figure to its drill-down`).not.toBeNull();
              visits.push({ hash: drillHash ?? '#/insights/drill' });
            } else {
              visits.push({ hash: pattern });
            }

            for (const visit of visits) {
              const title = visit.title ?? `${route.title} · ${PRODUCT}`;
              const label = `${role}/${theme} ${visit.hash}`;
              watch.reset();
              await openRoute(page, { hash: visit.hash, title });
              await applyTheme(page, theme);
              crawled.add(pattern);

              // The slice delivers the screen, not the route placeholder.
              expect.soft(await page.getByRole('main').getByText(/^Arrives in slice \d+/).count(), `${label}: not the placeholder`).toBe(0);

              expect.soft(await page.locator('h1').count(), `${label}: exactly one h1`).toBe(1);
              expect.soft(await page.getByRole('link', { name: SKIP_LINK_NAME }).count(), `${label}: one skip link`).toBe(1);
              expect.soft(await page.locator('#main-content').count(), `${label}: #main-content exists`).toBe(1);

              // UI-DS-A11Y-001: WCAG 2.2 AA through axe.
              const results = await new AxeBuilder({ page }).withTags(WCAG_22_AA_TAGS).analyze();
              expect.soft(results.violations.map(axeSummary), `${label}: WCAG 2.2 AA violations`).toEqual([]);

              if (pattern === '#/insights') drillHash = await firstDrillHash(page);

              // DATA-BUILD-011: zero console errors and page errors.
              expect.soft([...watch.consoleErrors], `${label}: console errors`).toEqual([]);
            }
          }

          // Every slice-3 route the role may open was crawled.
          expect.soft([...crawled].sort(), `${role}: slice-3 routes crawled`).toEqual(
            routes
              .map((r) => r.pattern)
              .filter((p) => !(p === '#/evaluations/:id' && !evaluationId) && !(p === '#/care-navigators/:id' && !careNavigator))
              .sort(),
          );
        } finally {
          await context.close();
        }
      });
    });
  }
}

test.describe('two role sessions side by side', () => {
  // @spec DATA-BUILD-010, DATA-BUILD-011
  test('a QAS and a Program Director signed in at once each see their own workspace and Insights, with no console error in either', async ({ browser }) => {
    test.setTimeout(300_000);
    const qas = await signInAs(browser, 'qas');
    const director = await signInAs(browser, 'program_director');
    try {
      for (const session of [qas, director]) session.watch.reset();
      for (const session of [qas, director]) {
        const { capabilities } = await currentUser(session.page);
        const insightsTitle = (await sliceThreeRoutes(session.page, capabilities ?? [])).find((r) => r.pattern === '#/insights').title;
        await openRoute(session.page, { hash: '#/work', title: `My Work · ${PRODUCT}` });
        await openRoute(session.page, { hash: '#/insights', title: `${insightsTitle} · ${PRODUCT}` });
      }
      // Each context keeps its own signed-in user after the other's reads.
      expect((await currentUser(qas.page)).role).toBe('qas');
      expect((await currentUser(director.page)).role).toBe('program_director');
      // The QAS sees My performance; the Program Director sees the Overview.
      const qasHeading = ((await qas.page.getByRole('main').getByRole('heading', { level: 1 }).first().textContent()) ?? '').trim();
      const directorHeading = ((await director.page.getByRole('main').getByRole('heading', { level: 1 }).first().textContent()) ?? '').trim();
      expect(qasHeading).not.toBe(directorHeading);
      expect([...qas.watch.consoleErrors], 'QAS console errors').toEqual([]);
      expect([...director.watch.consoleErrors], 'Program Director console errors').toEqual([]);
    } finally {
      await qas.context.close();
      await director.context.close();
    }
  });
});

/** Component exports of src/ui/index.js (PascalCase), without parts shown inside their primitive. */
function exportedPrimitives(page) {
  return page.evaluate(async () => {
    const ui = await import('/src/ui/index.js');
    const names = Object.keys(ui).filter((n) => /^[A-Z][a-z]/.test(n));
    // Parts (CardHeader, TabsTrigger, DropdownMenuItem...) are shown inside their primitive.
    return names.filter((n) => !names.some((o) => o !== n && n.startsWith(o) && /^[A-Z]/.test(n.slice(o.length))));
  });
}

for (const theme of THEMES) {
  test.describe(`gallery, ${theme} theme`, () => {
    // @spec UI-DS-DEV-009, UI-DS-A11Y-001, DATA-BUILD-011
    test('shows every primitive exported by src/ui/index.js and the slice-3 primitives in their states, passes axe, and logs no console error or /api request', async ({
      page,
    }) => {
      test.setTimeout(180_000);
      const watch = watchPage(page);
      await gotoGallery(page, theme);
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(500);

      // Every exported primitive has its own specimen in the Primitives section.
      const primitives = await exportedPrimitives(page);
      expect(primitives).toEqual(expect.arrayContaining(['Button', 'StaleMarker']));
      const primitivesSection = gallerySection(page, 'Primitives');
      const specimenNames = (await primitivesSection.locator('h3').allTextContents()).map((t) => t.trim());
      const missing = primitives.filter((name) => !specimenNames.some((h) => new RegExp(`\\b${name}\\b`).test(h)));
      expect(missing, 'primitives without a specimen').toEqual([]);

      // StaleMarker: "Not up to date since {time}" with Retry.
      const stale = primitivesSection.locator('h3', { hasText: /\bStaleMarker\b/ }).first().locator('xpath=..');
      await expect(stale.getByText(/Not up to date since .+/).first()).toBeVisible();
      await expect(stale.getByRole('button', { name: 'Retry' }).first()).toBeVisible();

      // SlaChip: every state of its table and the meter variant (Status encodings).
      const status = gallerySection(page, 'Status encodings');
      expect(await status.locator('[data-slot="sla-chip"]').count(), 'SlaChip specimens').toBeGreaterThanOrEqual(10);
      expect(await status.locator('[data-slot="sla-meter"]').count(), 'SlaChip meter specimens').toBeGreaterThanOrEqual(4);

      // Charts: ChartFrame figures, Sparkline, BulletGraph and MetricCard.
      const charts = gallerySection(page, 'Charts');
      expect(await charts.locator('figure').count(), 'ChartFrame specimens').toBeGreaterThanOrEqual(3);
      for (const slot of ['sparkline-line', 'bullet-graph', 'metric-card']) {
        expect(await charts.locator(`[data-slot="${slot}"]`).count(), slot).toBeGreaterThan(0);
      }

      const results = await new AxeBuilder({ page }).withTags(WCAG_22_AA_TAGS).analyze();
      expect.soft(results.violations.map(axeSummary), `gallery ${theme}: WCAG 2.2 AA violations`).toEqual([]);
      expect([...watch.consoleErrors], 'console errors').toEqual([]);
      expect([...watch.apiRequests], '/api requests').toEqual([]);
    });
  });
}
