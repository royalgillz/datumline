// The switch gate's crawl in Chromium against the seeded store on port 5174
// (data-platform design, Switch gate and switch: "the Playwright crawl of
// every page for every role, with zero console errors").
//
// For every role, signed in through the real sign-in screen
// (helpers/sessions.js), the crawl opens every non-public route of the route
// table (src/shell/routes.js) by changing the hash, as the navigation does:
//
//   - a route the role may not open (canOpenRoute with the role's
//     capabilities) shows "This page is not available for your role";
//   - a route without parameters opens as it is;
//   - a detail route opens on the first record the role's own list read
//     returns (evaluations, Care Navigators, recurrence cases, report
//     definitions, SLA configuration requests, breach category change sets,
//     users, programs). A role whose read is refused or empty has no record
//     to open there; the test lists those routes in its annotations.
//
// Every page must render its h1, and the whole visit must log no console
// error and no page error. The per-slice crawls (crawl-slice3 to 11) cover
// both themes, phone width, dialogs and the style rules on the same pages.
// The crawl sends no write and types nothing.
//
// Test data only: the accounts are the fictional ones in START-HERE.txt.
import { expect, test } from '@playwright/test';

import { loadRoutes, sampleHashFor } from './helpers/dev-a11y-style.js';
import { ROLE_KEYS, signInAs } from './helpers/sessions.js';

const NOT_PERMITTED = 'This page is not available for your role';
const SETTLE_MS = 600;

/** How a detail route finds a record the role can read: its list path, query and the field naming the record. */
const DETAIL_SOURCES = {
  evaluation: { list: '/api/evaluations' },
  'evaluation.print': { list: '/api/evaluations' },
  careNavigator: { list: '/api/care-navigators' },
  recurrenceCase: { list: '/api/recurrence-cases' },
  report: { list: '/api/report-definitions' },
  'governance.slaConfigurationRequest': { list: '/api/sla-configuration-requests', query: { programCode: 'HAVEN' } },
  'governance.breachCategoryChangeSet': { list: '/api/breach-category-change-sets', query: { programCode: 'HAVEN' } },
  user: { list: '/api/users' },
  program: { list: '/api/programs' },
};

/** The first record key of a list read as the signed-in user, or null when the read is refused or empty. */
async function firstRecordKey(page, user, { list, query = {}, field = 'id' }) {
  const params = new URLSearchParams(query);
  const res = await page.request.get(`${list}${params.size ? `?${params}` : ''}`, { headers: { 'X-Groundline-Expected-User': user.id } });
  if (res.status() !== 200) return null;
  const body = await res.json();
  return body.data?.[0]?.[field] ?? null;
}

for (const roleKey of ROLE_KEYS) {
  // @spec DATA-BUILD-014
  test(`${roleKey}: every page of the route table opens with its h1 and no console error`, async ({ browser, browserName }) => {
    test.setTimeout(600_000);
    expect(browserName).toBe('chromium');
    const { page, context, user, watch } = await signInAs(browser, roleKey);
    try {
      const routes = await loadRoutes(page);
      const openable = await page.evaluate(
        async ({ list, role }) => {
          const table = await import('/src/shell/routes.js');
          const { capabilitiesFor } = await import('/src/domain/capabilities.js');
          return Object.fromEntries(list.map((r) => [r.id, table.canOpenRoute(table.routeById(r.id), capabilitiesFor(role))]));
        },
        { list: routes, role: roleKey },
      );
      const privateRoutes = routes.filter((r) => !r.public);
      expect(privateRoutes.length, 'routes to crawl').toBeGreaterThanOrEqual(30);

      const errors = [];
      const unvisited = [];
      let visited = 0;
      watch.reset();
      for (const route of privateRoutes) {
        let hash = sampleHashFor(route.pattern);
        if (openable[route.id] && /:[A-Za-z]+/.test(route.pattern)) {
          const source = DETAIL_SOURCES[route.id];
          expect(source, `${route.id}: a list read to find its record`).toBeTruthy();
          const key = await firstRecordKey(page, user, source);
          if (!key) {
            unvisited.push(route.id);
            continue;
          }
          hash = `#${route.pattern.replace(/^#/, '').replace(/:[A-Za-z]+/, encodeURIComponent(key))}`;
        }
        await page.evaluate((h) => {
          window.location.hash = h;
        }, hash);
        await expect(page.getByRole('main').getByRole('heading', { level: 1 }), `${route.id} (${hash}): its h1`).toBeVisible({ timeout: 30000 });
        if (!openable[route.id]) await expect(page.getByText(NOT_PERMITTED).first(), `${route.id}: not permitted for ${roleKey}`).toBeVisible();
        await page.waitForTimeout(SETTLE_MS);
        for (const error of watch.consoleErrors.splice(0)) errors.push(`${hash}: ${error}`);
        visited += 1;
      }
      test.info().annotations.push({ type: 'visited', description: `${visited} pages` });
      if (unvisited.length) test.info().annotations.push({ type: 'no record to open', description: unvisited.join(', ') });
      expect(visited, 'pages visited').toBeGreaterThanOrEqual(privateRoutes.length - Object.keys(DETAIL_SOURCES).length);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
}
