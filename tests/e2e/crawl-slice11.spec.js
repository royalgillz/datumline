// The slice-11 crawl in Chromium against the seeded store on port 5174
// (build slice 11, sub-slice 11b, area B14). Slice 11 adds the report
// routes, so the crawl visits, for every role allowed, signed in through the
// real sign-in screen (helpers/sessions.js), in both themes:
//
//   - #/reports, #/reports/{seeded RPD} at 1280 and 390 px and
//     #/reports/{seeded RPD}?version=1 for each audience role (QA Lead,
//     Operational Lead, Program Director) on its own seeded definition, plus
//     the archived and the changed definitions for their audience;
//   - for the Administrator, every seeded definition, #/reports/builder and
//     #/reports/builder?id={seeded RPD} at 1280 and 390 px;
//   - the export dialogs: on a report page and on the drill page opened from
//     a report figure for each audience role, and on a report page (with
//     "Include full MRNs" ticked), the Evaluations list and SLA compliance for
//     the Administrator.
//
// Each screen is checked for console errors and page errors (DATA-BUILD-011),
// exactly one h1 (UI-DS-PAGE-001), no Skeleton once the first load has
// settled (UI-DS-FEED-011), controls rendered only through the src/ui
// primitives (UI-DS-PRIM-017) and record IDs, RPD IDs included, in the ID
// font stack (UI-DS-STYLE-003). Axe runs on the same screens in
// a11y-slice11.spec.js.
//
// The crawl also checks that every build slice has delivered its screens
// (DATA-BUILD-009): every route of src/shell/routes.js, opened by a role that
// may open it, renders its own page and never the placeholder "Arrives in
// slice {n}: {screen}". The slice order itself is the plan's history and is
// not observable in the app; the delivered set is.
//
// The crawl sends no write: opening a page or a dialog changes nothing, and
// no text is typed, so no unsaved-changes guard fires. Fixtures are the
// seeded RPD definitions, read through the Administrator's session
// (helpers/report-flow.js seededDefinitions), never hard-coded IDs.
//
// The dark-theme gate is closed in the development build, so the dark pass
// here sets data-theme="dark" on <html> after each navigation, as the slice 5
// and 6 crawls do; theme-crawl-slice11.spec.js runs the gate-open test build.
//
// Close-only citations (G256): DATA-BUILD-011, UI-DS-PAGE-001, FEED-011,
// PRIM-017 and STYLE-003 close at the 11b marker pass when this file passes
// and their owning slices left only the slice-11 half open.
//
// Test data only: the accounts are the fictional ones in START-HERE.txt.
import { expect, test } from '@playwright/test';

import { THEMES, loadRoutes, sampleHashFor } from './helpers/dev-a11y-style.js';
import { AUDIENCE_ROLES, closeOverlays, openVisit, seededDefinitions, slice11Visits } from './helpers/report-flow.js';
import { ROLE_KEYS, signInAs } from './helpers/sessions.js';

const ID_FONT = 'ui-monospace, "Cascadia Mono", Consolas, monospace';
const LIVE_TIMEOUT = 30000;

async function applyTheme(page, theme) {
  if (theme === 'dark') await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
}

/** The slice-4 crawl's rule: visible controls with no data-slot and no Radix or cmdk marker, and primary-look links not rendered by Button. */
function primitiveOffenders(page) {
  return page.evaluate(() => {
    const describe = (el) =>
      `${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') ?? el.textContent ?? el.getAttribute('name') ?? '').trim().slice(0, 40)}"`;
    const hidden = (el) => el.type === 'hidden' || Boolean(el.closest('[aria-hidden="true"]')) || el.getClientRects().length === 0;
    const marked = (el) => el.hasAttribute('data-slot') || [...el.attributes].some((a) => a.name.startsWith('data-radix') || a.name.startsWith('cmdk'));
    const rawControls = [...document.querySelectorAll('button, input, select, textarea')].filter((el) => !hidden(el) && !marked(el)).map(describe);

    const probe = document.createElement('span');
    probe.style.backgroundColor = 'var(--brand)';
    probe.style.color = 'var(--on-brand)';
    document.body.appendChild(probe);
    const brandFill = getComputedStyle(probe).backgroundColor;
    const onBrand = getComputedStyle(probe).color;
    probe.remove();
    const primaryLookLinks = [...document.querySelectorAll('a')]
      .filter((a) => {
        const cs = getComputedStyle(a);
        return cs.backgroundColor === brandFill && cs.color === onBrand && a.getAttribute('data-slot') !== 'button';
      })
      .map(describe);
    return { rawControls, primaryLookLinks };
  });
}

/** Text nodes whose whole text is a record ID (EV numbers and ULID IDs, RPD included), with the font family that renders them. */
function idFonts(page) {
  return page.evaluate(() => {
    const ID = /^(?:EV-[1-9]\d*|[A-Z]{2,4}-[0-9A-HJKMNP-TV-Z]{26})$/;
    const out = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent.trim();
      if (!ID.test(text) || !node.parentElement || node.parentElement.closest('[aria-hidden="true"]')) continue;
      out.push({ text, family: getComputedStyle(node.parentElement).fontFamily.replace(/\s+/g, ' ') });
    }
    return out;
  });
}

function visibleSkeletons(page) {
  return page.evaluate(() => [...document.querySelectorAll('[data-slot="skeleton"]')].filter((el) => el.getClientRects().length > 0).length);
}

async function checkScreen(page, label, watch) {
  expect.soft(await page.locator('h1').count(), `${label}: exactly one h1`).toBe(1);
  await expect.poll(() => visibleSkeletons(page), { timeout: LIVE_TIMEOUT, message: `${label}: no Skeleton after the first load` }).toBe(0);
  const offenders = await primitiveOffenders(page);
  expect.soft(offenders.rawControls, `${label}: controls not rendered by a primitive`).toEqual([]);
  expect.soft(offenders.primaryLookLinks, `${label}: primary-button links not rendered by Button`).toEqual([]);
  for (const id of await idFonts(page)) expect.soft(id.family, `${label}: ${id.text}`).toBe(ID_FONT);
  expect.soft([...watch.consoleErrors], `${label}: console errors`).toEqual([]);
}

/** Visit every screen in both themes and check each one. */
async function crawl({ page, watch }, role, visits) {
  for (const theme of THEMES) {
    for (const visit of visits) {
      const label = `${role}/${theme}/${visit.viewport.width}px ${visit.hash}${visit.drillFrom ? ' > drill' : ''}${visit.dialog ? ` + ${visit.dialog} dialog` : ''}`;
      await closeOverlays(page);
      watch.reset();
      await openVisit(page, visit);
      await applyTheme(page, theme);
      await checkScreen(page, label, watch);
    }
  }
  await closeOverlays(page);
}

test.describe('crawl slice 11: report routes and export dialogs', () => {
  let seeded;

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(180_000);
    const admin = await signInAs(browser, 'administrator');
    try {
      seeded = await seededDefinitions(admin.page.request);
    } finally {
      await admin.context.close();
    }
  });

  for (const role of [...AUDIENCE_ROLES, 'administrator']) {
    // @spec DATA-BUILD-011, UI-DS-PAGE-001, UI-DS-FEED-011, UI-DS-PRIM-017, UI-DS-STYLE-003
    test(`${role}: the report routes it may open and its export dialogs have one h1, no Skeleton after loading, only primitive controls, IDs in the ID font and no console error, in both themes`, async ({
      browser,
      browserName,
    }) => {
      test.setTimeout(600_000);
      expect(browserName).toBe('chromium');
      const session = await signInAs(browser, role);
      try {
        await crawl(session, role, slice11Visits(role, seeded));
      } finally {
        await session.context.close();
      }
    });
  }
});

test.describe('crawl slice 11: every build slice delivered', () => {
  // @spec DATA-BUILD-009
  test('every route of the route table, opened by a role that may open it, renders its screen and never the "Arrives in slice" placeholder', async ({ browser }) => {
    test.setTimeout(600_000);
    // One role per route: the first role in START-HERE.txt order (Administrator first) that may open it.
    const order = ['administrator', ...ROLE_KEYS.filter((r) => r !== 'administrator')];
    const probe = await signInAs(browser, 'administrator');
    let plan;
    try {
      const routes = await loadRoutes(probe.page);
      plan = await probe.page.evaluate(
        async ({ list, roles }) => {
          const table = await import('/src/shell/routes.js');
          const { capabilitiesFor } = await import('/src/domain/capabilities.js');
          return list
            .filter((r) => !r.public)
            .map((r) => ({ ...r, role: roles.find((role) => table.canOpenRoute(table.routeById(r.id), capabilitiesFor(role))) ?? null }));
        },
        { list: routes, roles: order },
      );
    } finally {
      await probe.context.close();
    }
    expect(plan.length, 'routes to check').toBeGreaterThanOrEqual(30);
    for (const route of plan) expect.soft(route.role, `${route.id}: some role may open it`).not.toBeNull();

    for (const role of order) {
      const routes = plan.filter((r) => r.role === role);
      if (routes.length === 0) continue;
      const { page, context } = await signInAs(browser, role);
      try {
        for (const route of routes) {
          const hash = sampleHashFor(route.pattern);
          await page.goto(`/?delivered=${encodeURIComponent(route.id)}${hash}`);
          await expect(page.locator('h1').first(), `${route.id}: an h1 renders`).toBeVisible({ timeout: LIVE_TIMEOUT });
          await page.waitForTimeout(300);
          expect.soft(await page.getByText(/Arrives in slice \d+:/).count(), `${role} ${route.id} (${hash}): the placeholder page`).toBe(0);
        }
      } finally {
        await context.close();
      }
    }
  });
});
