// Slice-3 accessibility checks in Chromium against the seeded store on port
// 5174 (sub-slice 3e, area E8), beyond the axe crawl of crawl-slice3.spec.js:
//
//   - text spacing (WCAG 1.4.12): on every slice-3 route each role may open,
//     with the text-spacing overrides applied, no text container clips its
//     text and the controls keep their 32, 36 and 40 px heights
//     (UI-DS-A11Y-006);
//   - exclusive choices: on the same pages, no exclusive choice whose options
//     are all shown at once is built from pressed-button groups, current-
//     marked button groups or radios outside a radiogroup, and the list
//     density choice (comfortable, compact) is a radiogroup
//     (UI-DS-A11Y-002);
//   - failure announcements: when a slice-3 page's read fails, the failure
//     is announced through an assertive live region (role="alert" or
//     aria-live="assertive") (UI-DS-A11Y-022).
//
// The slice-3 routes come from src/shell/routes.js in the browser, as in
// crawl-slice3.spec.js. Read failures are injected with page.route on the
// page's own read endpoint (reporting design, Endpoints; work-queues design,
// list requests; notifications) answering 500 INTERNAL_ERROR in the error
// envelope src/data/api.js parses. Chromium logs the 500 responses as
// console errors, so the failure scenarios do not check the console.
//
// Staged under tests/_pending/e2e/; the 3e pre-flight moves it unchanged to
// tests/e2e/, so the imports below are relative to that final place. Test
// data only: the accounts are the fictional ones in START-HERE.txt.
import { expect, test } from '@playwright/test';

import { ROLE_KEYS, signInAs } from './helpers/sessions.js';

const PRODUCT = 'Groundline';
const CONTROL_HEIGHTS = [32, 36, 40];
const TEXT_SPACING_CSS =
  '* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; } p { margin-bottom: 2em !important; }';
const FAILURE_MESSAGE = 'Synthetic read failure for the announcement check.';

/**
 * The slice-3 routes the capabilities open, as { pattern, title } (title null
 * for patterns with parameters). The tab title is the route title, or the
 * sidebar label resolved for the capabilities on a route a
 * capability-labelled item opens (UI-NAV-URL-013).
 */
function openSliceThreeRoutes(page, capabilities) {
  return page.evaluate(async (caps) => {
    const mod = await import('/src/shell/routes.js');
    const nav = await import('/src/shell/nav.js');
    const list = Array.isArray(mod.ROUTES) ? mod.ROUTES : Object.values(mod.ROUTES);
    const labelled = (route) => nav.NAV_ITEMS.find((item) => item.labelByCapability && mod.matchRoute(item.route).routeId === route.id);
    return list
      .filter((route) => route.slice === 3 && !route.public && mod.canOpenRoute(route, caps))
      .map((route) => ({
        pattern: String(route.pattern),
        title: String(route.pattern).includes(':') ? null : labelled(route) ? nav.navItemLabel(labelled(route), caps) : route.title({}, null),
      }));
  }, capabilities);
}

function expectedUserHeaders(user) {
  return { 'X-Groundline-Expected-User': user.id };
}

async function firstEvaluationId(page, user) {
  const res = await page.request.get('/api/evaluations?limit=1', { headers: expectedUserHeaders(user) });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data[0]?.id ?? null;
}

async function firstCareNavigator(page, user) {
  const res = await page.request.get('/api/bootstrap', { headers: expectedUserHeaders(user) });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data.careNavigators?.[0] ?? null;
}

/** The visits for the role: one per slice-3 route, both pipeline views, one record per record route. */
async function visitsFor(page, user) {
  const routes = await openSliceThreeRoutes(page, user.capabilities ?? []);
  const visits = [];
  for (const { pattern, title } of routes) {
    if (pattern === '#/pipeline') {
      visits.push({ hash: '#/pipeline?view=board', title: `${title} · ${PRODUCT}` }, { hash: '#/pipeline?view=table', title: `${title} · ${PRODUCT}` });
    } else if (pattern === '#/evaluations/:id') {
      const id = await firstEvaluationId(page, user);
      if (id) visits.push({ hash: `#/evaluations/${id}`, title: `${id} · ${PRODUCT}` });
    } else if (pattern === '#/care-navigators/:id') {
      const cn = await firstCareNavigator(page, user);
      if (cn) visits.push({ hash: `#/care-navigators/${cn.id}`, title: `${cn.name} · ${PRODUCT}` });
    } else if (title !== null) {
      visits.push({ hash: pattern, title: `${title} · ${PRODUCT}` });
    } else {
      throw new Error(`No visit plan for the slice-3 route ${pattern}`);
    }
  }
  return visits;
}

async function openRoute(page, { hash, title }) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
  await expect(page).toHaveTitle(title, { timeout: 30000 });
  await expect(page.getByRole('main').getByRole('heading', { level: 1 }).first()).toBeVisible({ timeout: 30000 });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(500);
}

/**
 * Under the text-spacing overrides: text containers whose content overflows
 * their box (the style-checks rule), and controls whose height is not 32, 36
 * or 40 px.
 */
function textSpacingFailures(page) {
  return page.evaluate((heights) => {
    const clipped = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const checked = new Set();
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (!node.textContent.trim()) continue;
      let el = node.parentElement;
      if (!el || el.closest('[aria-hidden="true"], script, style')) continue;
      const own = el.getBoundingClientRect();
      if (own.width <= 1 || own.height <= 1) continue; // visually hidden
      // Also visually hidden: text inside a 1 px `sr-only` ancestor, such as the
      // SLA attempts header row on a narrow region (UI-PAGE-RECORD-042).
      let hidden = false;
      for (let a = el.parentElement; a && a !== document.body && !hidden; a = a.parentElement) {
        const r = a.getBoundingClientRect();
        hidden = (r.width <= 1 || r.height <= 1) && getComputedStyle(a).overflow !== 'visible';
      }
      if (hidden) continue;
      for (; el && el !== document.body; el = el.parentElement) {
        if (checked.has(el)) break;
        checked.add(el);
        const cs = getComputedStyle(el);
        if (/(auto|scroll)/.test(cs.overflowY) || el.matches('textarea, input, select')) break;
        if (el.clientHeight > 0 && el.scrollHeight > el.clientHeight + 1) {
          clipped.push(`${el.tagName.toLowerCase()} "${node.textContent.trim().slice(0, 30)}" ${el.clientHeight}px < ${el.scrollHeight}px`);
          break;
        }
      }
    }
    const controls = [
      ...document.querySelectorAll(
        '[data-slot="button"]:not([data-variant="link"]), [data-slot="input"], [data-slot="select-trigger"], [data-slot="combobox-trigger"]',
      ),
    ].filter((el) => el.getClientRects().length > 0 && !el.closest('[aria-hidden="true"]'));
    const offHeight = controls
      .map((el) => ({ el, h: Math.round(el.getBoundingClientRect().height) }))
      .filter(({ h }) => !heights.includes(h))
      .map(({ el, h }) => `${el.getAttribute('data-slot')} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 30)}" ${h}px`);
    return { clipped, offHeight };
  }, CONTROL_HEIGHTS);
}

/**
 * Exclusive choices shown at once but not built as a radiogroup: groups of
 * two or more pressed-state buttons (aria-pressed or Radix data-state="on")
 * under one parent, groups of two or more buttons marked with aria-current
 * under one parent, and radios (role or native) outside a radiogroup.
 */
function exclusiveChoiceOffenders(page) {
  return page.evaluate(() => {
    const visible = (el) => el.getClientRects().length > 0 && !el.closest('[aria-hidden="true"]');
    const describe = (el) => `${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 30)}"`;
    const offenders = [];
    const groups = (selector, kind) => {
      const byParent = new Map();
      for (const el of document.querySelectorAll(selector)) {
        if (!visible(el)) continue;
        const list = byParent.get(el.parentElement) ?? [];
        list.push(el);
        byParent.set(el.parentElement, list);
      }
      for (const list of byParent.values()) if (list.length >= 2) offenders.push(`${kind}: ${list.map(describe).join(', ')}`);
    };
    groups('[aria-pressed], button[data-state="on"], button[data-state="off"]', 'pressed-button group');
    groups('button[aria-current]', 'current-marked button group');
    for (const el of document.querySelectorAll('[role="radio"], input[type="radio"]')) {
      if (visible(el) && !el.closest('[role="radiogroup"]')) offenders.push(`radio outside a radiogroup: ${describe(el)}`);
    }
    return offenders;
  });
}

for (const role of ROLE_KEYS) {
  test.describe(`slice-3 text spacing and exclusive choices: ${role}`, () => {
    // @spec UI-DS-A11Y-006, UI-DS-A11Y-002, UI-DS-A11Y-001
    test('every slice-3 page keeps its text unclipped and its 32, 36 and 40 px controls under WCAG 1.4.12 text spacing, and builds every exclusive choice as a radiogroup', async ({
      browser,
    }) => {
      test.setTimeout(420_000);
      const { context, page, user } = await signInAs(browser, role);
      try {
        const visits = await visitsFor(page, user);
        expect(visits.length, `${role}: slice-3 pages to check`).toBeGreaterThan(0);
        for (const visit of visits) {
          const label = `${role} ${visit.hash}`;
          await openRoute(page, visit);

          // UI-DS-A11Y-002 on the page as rendered.
          expect.soft(await exclusiveChoiceOffenders(page), `${label}: exclusive choices not built as a radiogroup`).toEqual([]);

          // UI-DS-A11Y-006 with the overrides applied.
          const style = await page.addStyleTag({ content: TEXT_SPACING_CSS });
          await page.waitForTimeout(150);
          const { clipped, offHeight } = await textSpacingFailures(page);
          expect.soft(clipped, `${label}: text clipped under text spacing`).toEqual([]);
          expect.soft(offHeight, `${label}: controls off the 32, 36 and 40 px heights under text spacing`).toEqual([]);
          await style.evaluate((el) => el.remove());
        }
      } finally {
        await context.close();
      }
    });
  });
}

test.describe('exclusive choices on the slice-3 lists', () => {
  // @spec UI-DS-A11Y-002
  test('the evaluation list density choice (comfortable, compact) is a radiogroup with every option shown', async ({ browser }) => {
    test.setTimeout(180_000);
    const { context, page } = await signInAs(browser, 'program_director', { path: '#/evaluations' });
    try {
      const density = page.getByRole('radiogroup', { name: /density/i });
      await expect(density).toBeVisible({ timeout: 30000 });
      await expect(density.getByRole('radio', { name: /^comfortable$/i })).toBeVisible();
      await expect(density.getByRole('radio', { name: /^compact$/i })).toBeVisible();
      expect(await density.getByRole('radio', { checked: true }).count()).toBe(1);
    } finally {
      await context.close();
    }
  });
});

/** A 500 INTERNAL_ERROR in the server's error envelope. */
function failRead(route) {
  return route.fulfill({
    status: 500,
    contentType: 'application/json',
    headers: { 'x-request-id': 'req-a11y-slice3' },
    body: JSON.stringify({
      error: { code: 'INTERNAL_ERROR', message: FAILURE_MESSAGE, fields: {}, details: { requestId: 'req-a11y-slice3' } },
    }),
  });
}

/** The read each failure scenario breaks, by the path the page reads (reporting endpoints, list requests). */
const FAILURES = [
  { role: 'program_director', path: '#/insights', read: '/api/reports/queries/insights' },
  { role: 'qas', path: '#/insights', read: '/api/reports/queries/insights' },
  { role: 'program_director', path: '#/insights/flow', read: '/api/reports/queries/insights' },
  { role: 'program_director', path: '#/insights/brief', read: '/api/reports/queries/insights' },
  { role: 'program_director', path: '#/sla/compliance', read: '/api/reports/queries/slaAttempts' },
  // The directory reads GET /api/care-navigators (master-data design, The directory screen; MDATA-READ-033).
  { role: 'program_director', path: '#/care-navigators', read: '/api/care-navigators' },
  { role: 'program_director', path: '#/care-navigators/:id', read: '/api/reports/queries/careNavigatorProfile' },
  { role: 'program_director', path: '#/evaluations', read: '/api/evaluations' },
  { role: 'program_director', path: '#/pipeline?view=board', read: '/api/evaluations' },
  { role: 'qa_lead', path: '#/notifications', read: '/api/notifications' },
];

for (const failure of FAILURES) {
  test.describe(`failure announcement: ${failure.role} ${failure.path}`, () => {
    // @spec UI-DS-A11Y-022
    test('announces the failed read through an assertive live region', async ({ browser }) => {
      test.setTimeout(180_000);
      const { context, page, user } = await signInAs(browser, failure.role);
      try {
        let hash = failure.path;
        if (hash === '#/care-navigators/:id') {
          const cn = await firstCareNavigator(page, user);
          expect(cn, 'a Care Navigator in scope').not.toBeNull();
          hash = `#/care-navigators/${cn.id}`;
        }
        await page.route(
          (url) => url.pathname === failure.read,
          (route) => failRead(route),
        );
        await page.evaluate((h) => {
          window.location.hash = h;
        }, hash);
        await expect(page.getByRole('main').getByRole('heading', { level: 1 }).first()).toBeVisible({ timeout: 30000 });

        const assertive = page.locator('[role="alert"], [aria-live="assertive"]').filter({
          hasText: new RegExp(`${FAILURE_MESSAGE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}|could not be loaded`, 'i'),
        });
        await expect(assertive.first()).toBeAttached({ timeout: 30000 });
        // The announcement is not also polite: the region is assertive.
        const politeOnly = await assertive.first().evaluate((el) => el.getAttribute('aria-live') === 'polite');
        expect(politeOnly).toBe(false);
      } finally {
        await context.close();
      }
    });
  });
}
