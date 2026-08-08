// The slice-9 crawl in Chromium against the seeded store on port 5174 (build
// slice 9, sub-slice 9, area A11). Slice 9 registers the five governance
// routes (decisions G200 to G204, G210): SLA settings (#/sla/settings), the
// governance inbox (#/governance), the SLA configuration request and breach
// category change set detail pages, and Breach categories
// (#/breach-categories). The crawl visits each of them for every role, in
// both themes, at 1440 and 390 px, signed in through the real sign-in screen
// (helpers/sessions.js):
//
//   - Program Director and Administrator (`governance.propose` or
//     `governance.approve`): all five pages, the detail pages on the seeded
//     `scr-pending` request (pending_approval) and `bcs-training` change set
//     (activated);
//   - QA Lead and Operational Lead (`governance.read` only): SLA settings,
//     both detail pages and Breach categories, read only; #/governance shows
//     the capability-denied state under its own title;
//   - QAS and Operational Personnel (no governance capability): every one of
//     the five routes shows only the capability-denied state ("This page is
//     not available for your role", with Go to My Work).
//
// Each screen is checked for console errors and page errors (the DATA Slices
// slice-done rule, DATA-BUILD-011, and the switch's every-page-every-role
// rule, DATA-BUILD-014), exactly one h1 (UI-DS-PAGE-001), the browser title,
// no Skeleton left once the first load has settled (UI-DS-FEED-011),
// controls rendered only through the src/ui primitives (UI-DS-PRIM-017) and
// record IDs, the SCR- and BCS- IDs of the detail headers among them, in the
// ID font stack (UI-DS-STYLE-003). Axe and the text-spacing checks run on
// the same screens in a11y-slice9.spec.js.
//
// The crawl sends no write from the page and types nothing, so no
// unsaved-changes guard fires and the seeded governance records keep their
// states (decision G217: `scr-pending` is never decided in the browser).
//
// The dark-theme gate is closed in the Groundline build, so the dark pass
// sets data-theme="dark" on <html> after each navigation, as the earlier
// slice crawls do.
//
// Every spec cited here stays [ ]: DATA-BUILD-011 and 014 close at the last
// slice and the switch, the UI-DS rows in slice 11 (G148); this file is the
// slice-9 share.
//
// Staged under tests/_pending/slice9/e2e/; the sub-slice 9 pre-flight moves
// it to tests/e2e/ by removing the `_pending/slice9/` segment, so the imports
// below are relative to that final place. helpers/governance-flow.js is
// written by area A10 (staged at tests/_pending/slice9/e2e/helpers/, final
// path tests/e2e/helpers/governance-flow.js); this file assumes
// seededGovernanceIds(page) resolves to { scrPending, scrHoliday,
// bcsTraining } record IDs, and the pre-flight re-checks that shape. Test
// data only: the accounts are the fictional ones in START-HERE.txt.
import { expect, test } from '@playwright/test';

import { THEMES } from './helpers/dev-a11y-style.js';
import { seededGovernanceIds } from './helpers/governance-flow.js';
import { signInAs } from './helpers/sessions.js';

const PRODUCT = 'Groundline';
const ID_FONT = 'ui-monospace, "Cascadia Mono", Consolas, monospace';
const LIVE_TIMEOUT = 30000;
const WIDE = { width: 1440, height: 900 };
const NARROW = { width: 390, height: 844 };
const VIEWPORTS = [WIDE, NARROW];
const DENIED = 'This page is not available for your role';

test.describe.configure({ mode: 'serial' });

/** The Administrator session that reads the seeded IDs and crawls; the IDs. */
let admin;
let ids;

const diffCard = (p) => p.locator('#main-content [data-slot="diff-card"]');
const definitionList = (p) => p.locator('#main-content dl');
const section = (name) => (p) => p.getByRole('main').getByRole('heading', { name, exact: true });

/** The five slice-9 routes with their route titles (src/shell/routes.js) and what shows once loaded. */
function governanceRoutes({ scrPending, bcsTraining }) {
  return {
    settings: { hash: '#/sla/settings', title: 'SLA settings', ready: [definitionList] },
    inbox: { hash: '#/governance', title: 'SLA governance', ready: [section('SLA configuration requests'), section('Breach category change sets')] },
    // A loaded record is titled by its subject; a denied reader sees the route title with the ID (SLA-SCREEN-020, 048).
    request: { hash: `#/governance/sla-configuration-requests/${scrPending}`, title: 'Allowances and alerts change', fallback: `SLA configuration request ${scrPending}`, ready: [diffCard] },
    changeSet: { hash: `#/governance/breach-category-change-sets/${bcsTraining}`, title: 'Breach categories change', fallback: `Breach category change set ${bcsTraining}`, ready: [diffCard] },
    categories: { hash: '#/breach-categories', title: 'Breach categories' },
  };
}

const atBothWidths = (routes) => routes.flatMap((route) => VIEWPORTS.map((viewport) => ({ ...route, viewport })));

async function applyTheme(page, theme) {
  if (theme === 'dark') await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
}

async function closeOverlays(page) {
  for (let i = 0; i < 3 && (await page.locator('[role="alertdialog"], [role="dialog"]').count()); i += 1) await page.keyboard.press('Escape');
}

async function openRoute(page, { hash, title, viewport, ready = [] }) {
  await page.setViewportSize(viewport);
  // The same hash twice in a row (one screen at two widths or in two themes) fires no hashchange, so reload instead.
  if ((await page.evaluate(() => window.location.hash)) === hash) await page.reload();
  else
    await page.evaluate((h) => {
      window.location.hash = h;
    }, hash);
  await expect(page).toHaveTitle(`${title} · ${PRODUCT}`, { timeout: LIVE_TIMEOUT });
  await expect(page.getByRole('main').getByRole('heading', { level: 1 }).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
  for (const locate of ready) await expect(locate(page).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
  await page.evaluate(() => document.fonts.ready);
  // Let lazy chunks and the first reads settle before measuring.
  await page.waitForTimeout(500);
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

/** Text nodes whose whole text is a record ID, with the font family that renders them. */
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
      const label = `${role}/${theme}/${visit.viewport.width}px ${visit.hash}`;
      await closeOverlays(page);
      watch.reset();
      await openRoute(page, visit);
      await applyTheme(page, theme);
      await checkScreen(page, label, watch);
    }
  }
}

/** Routes the role may not open: each shows only the capability-denied state under its route title, with no console error. */
async function crawlDenied({ page, watch }, role, routes) {
  for (const visit of atBothWidths(routes)) {
    const label = `${role}/${visit.viewport.width}px ${visit.hash}`;
    watch.reset();
    await openRoute(page, { hash: visit.hash, title: visit.fallback ?? visit.title, viewport: visit.viewport });
    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { level: 1 }), `${label}: the denied state`).toHaveText(DENIED);
    await expect(main.getByRole('link', { name: 'Go to My Work' })).toHaveAttribute('href', '#/work');
    await expect(main.locator('[data-slot="diff-card"], dl, table')).toHaveCount(0);
    expect.soft(await page.locator('h1').count(), `${label}: exactly one h1`).toBe(1);
    expect.soft([...watch.consoleErrors], `${label}: console errors`).toEqual([]);
  }
}

test.describe('crawl slice 9', () => {
  test.beforeAll(async ({ browser }) => {
    test.setTimeout(180_000);
    admin = await signInAs(browser, 'administrator', { viewport: WIDE });
    ids = await seededGovernanceIds(admin.page);
    expect(ids.scrPending, 'the seeded pending SLA configuration request').toMatch(/^SCR-/);
    expect(ids.bcsTraining, 'the seeded breach category change set').toMatch(/^BCS-/);
  });

  test.afterAll(async () => {
    await admin?.context.close();
  });

  // @spec DATA-BUILD-014, DATA-BUILD-011, UI-DS-PAGE-001, UI-DS-FEED-011, UI-DS-PRIM-017, UI-DS-STYLE-003
  test('Administrator: SLA settings, the governance inbox, both detail pages and Breach categories at 1440 and 390 px have one h1, their route title, no Skeleton after loading, only primitive controls, IDs in the ID font and no console error', async () => {
    test.setTimeout(480_000);
    await crawl(admin, 'administrator', atBothWidths(Object.values(governanceRoutes(ids))));
  });

  // @spec DATA-BUILD-014, DATA-BUILD-011, UI-DS-PAGE-001, UI-DS-FEED-011, UI-DS-PRIM-017, UI-DS-STYLE-003
  test('Program Director: the same five pages at 1440 and 390 px pass the same checks', async ({ browser }) => {
    test.setTimeout(480_000);
    const director = await signInAs(browser, 'program_director', { viewport: WIDE });
    try {
      await crawl(director, 'program_director', atBothWidths(Object.values(governanceRoutes(ids))));
    } finally {
      await director.context.close();
    }
  });

  for (const role of ['qa_lead', 'ops_lead']) {
    // @spec DATA-BUILD-014, DATA-BUILD-011, UI-DS-PAGE-001, UI-DS-FEED-011, UI-DS-PRIM-017, UI-DS-STYLE-003
    test(`${role}: SLA settings, both detail pages and Breach categories, read only, pass the same checks, and #/governance shows only the capability-denied state, at 1440 and 390 px`, async ({ browser }) => {
      test.setTimeout(480_000);
      const reader = await signInAs(browser, role, { viewport: WIDE });
      try {
        const { inbox, ...readable } = governanceRoutes(ids);
        await crawl(reader, role, atBothWidths(Object.values(readable)));
        await crawlDenied(reader, role, [inbox]);
      } finally {
        await reader.context.close();
      }
    });
  }

  for (const role of ['qas', 'ops_personnel']) {
    // @spec DATA-BUILD-014, DATA-BUILD-011, UI-DS-PAGE-001
    test(`${role}: each of the five governance routes shows only the capability-denied state under its route title, at 1440 and 390 px, with no console error`, async ({ browser }) => {
      test.setTimeout(240_000);
      const denied = await signInAs(browser, role, { viewport: WIDE });
      try {
        await crawlDenied(denied, role, Object.values(governanceRoutes(ids)));
      } finally {
        await denied.context.close();
      }
    });
  }
});
