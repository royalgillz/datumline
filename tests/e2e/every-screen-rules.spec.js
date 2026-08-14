// Rules for every screen with no earlier owner (build slice 11, sub-slice
// 11b, area B8), in Chromium against the seeded store on port 5174, each role
// signed in through the real sign-in screen (helpers/sessions.js):
//
//   - UI-DS-A11Y-024 (worded by G285 to pages inside the app shell): every
//     routed page the shell renders, for all six roles, offers one skip link
//     to #main-content; the chrome-less print view and the sign-in screen
//     hold one main region and no shell chrome, so there is nothing to skip;
//   - UI-DS-A11Y-003: every sortable table header on every routed page
//     carries aria-sort, report tables included, and a re-sort on a report
//     table updates it;
//   - UI-DS-STYLE-012: on the report screens, cards are e0 (border only),
//     the report row menu is e2 and the export and confirmation dialogs are
//     e3 (computed box-shadow against the elevation tokens, light theme; the
//     dark theme draws elevation as a lighter surface with no shadow);
//   - UI-DS-OVERLAY-009: on the Program Director's Overview, the KPI tile's
//     comparison tooltip opens below the comparison line and its box never
//     covers the tile's value (slice-5 finding C24, decision G296);
//   - the G148 rules on the new screens (#/reports, #/reports/:id,
//     #/reports/builder and the export dialog), cited per decision G256 for
//     the 11b marker pass: exactly one h1 (UI-DS-PAGE-001), the top bar never
//     repeats the page title outside the current crumb (UI-DS-PAGE-003), and
//     controls only through the src/ui primitives (UI-DS-PRIM-017).
//
// The spec sends no write: report definitions and evaluation IDs come from
// GET reads, the export dialog and the Archive confirmation are opened and
// dismissed with Escape, and nothing is typed, so no unsaved-changes guard
// fires. The seed's report definitions come from the slice-11 seed steps
// (DATA-SEED-055; one published per audience role, one archived, one with
// unpublished changes).
//
// Test
// data only: the accounts are the fictional ones in START-HERE.txt.
import { expect, test } from '@playwright/test';

import { SKIP_LINK_NAME, sampleHashFor } from './helpers/dev-a11y-style.js';
import { ROLE_KEYS, signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const LIVE = { timeout: 30000 };
const WIDE = { width: 1280, height: 800 };
const REPORT_ROLES = ['qa_lead', 'ops_lead', 'program_director', 'administrator'];
const SORT_STATES = ['ascending', 'descending', 'none'];

const squash = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

function apiHeaders(user) {
  return { Origin: BASE_URL, 'X-Groundline-Expected-User': user.id };
}

/** The `data` of a GET read with the session's own cookies. */
async function apiData(session, path) {
  const res = await session.page.request.get(`${BASE_URL}${path}`, { headers: apiHeaders(session.user) });
  const text = await res.text();
  expect(res.status(), `${path}: ${text}`).toBe(200);
  return JSON.parse(text).data;
}

/** The route table from src/shell/routes.js, with whether each route renders the shell chrome. */
function routeTable(page) {
  return page.evaluate(async () => {
    const mod = await import('/src/shell/routes.js');
    const list = Array.isArray(mod.ROUTES) ? mod.ROUTES : Object.values(mod.ROUTES);
    return list.map((r) => ({ id: r.id, pattern: String(r.pattern), public: Boolean(r.public), chrome: r.chrome !== false }));
  });
}

/** Move to `hash` in the signed-in app and wait for the routed page's h1. */
async function goTo(page, hash) {
  await page.setViewportSize(WIDE);
  if ((await page.evaluate(() => window.location.hash)) === hash) await page.reload();
  else
    await page.evaluate((h) => {
      window.location.hash = h;
    }, hash);
  await expect(page.getByRole('main').getByRole('heading', { level: 1 }).first()).toBeVisible(LIVE);
  await page.evaluate(() => document.fonts.ready);
  // Let lazy chunks and the first reads settle before measuring.
  await page.waitForTimeout(400);
}

async function closeOverlays(page) {
  for (let i = 0; i < 3 && (await page.locator('[role="alertdialog"], [role="dialog"], [role="menu"]').count()); i += 1) await page.keyboard.press('Escape');
}

/** Sortable table headers (a th holding a sort button, not a selection checkbox) and their aria-sort. */
function sortableHeaders(page) {
  return page.evaluate(() =>
    [...document.querySelectorAll('#main-content th')]
      .filter((th) => th.getClientRects().length > 0 && [...th.querySelectorAll('button')].some((b) => b.getAttribute('role') !== 'checkbox'))
      .map((th) => ({ text: (th.textContent ?? '').trim().slice(0, 40), sort: th.getAttribute('aria-sort') })),
  );
}

/** The crawl rule of UI-DS-PRIM-017: visible controls with no data-slot and no Radix or cmdk marker. */
function rawControls(page) {
  return page.evaluate(() => {
    const describe = (el) => `${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') ?? el.textContent ?? el.getAttribute('name') ?? '').trim().slice(0, 40)}"`;
    const hidden = (el) => el.type === 'hidden' || Boolean(el.closest('[aria-hidden="true"]')) || el.getClientRects().length === 0;
    const marked = (el) => el.hasAttribute('data-slot') || [...el.attributes].some((a) => a.name.startsWith('data-radix') || a.name.startsWith('cmdk'));
    return [...document.querySelectorAll('button, input, select, textarea')].filter((el) => !hidden(el) && !marked(el)).map(describe);
  });
}

/**
 * A computed box-shadow without the transparent zero layers Tailwind composes
 * around a shadow utility (ring and inset slots), so a shadow compares with
 * its elevation token; "none" when nothing visible is left.
 */
function visibleShadow(value) {
  const kept = String(value ?? 'none')
    .replace(/rgba\(0, 0, 0, 0\) 0px 0px 0px 0px(, )?/g, '')
    .replace(/,\s*$/, '')
    .trim();
  return kept === '' ? 'none' : kept;
}

/** The computed box-shadow of an elevation token in the current theme. */
async function elevation(page, level) {
  return visibleShadow(
    await page.evaluate((l) => {
      const probe = document.createElement('div');
      probe.style.boxShadow = `var(--elevation-${l})`;
      document.body.appendChild(probe);
      const value = getComputedStyle(probe).boxShadow;
      probe.remove();
      return value;
    }, level),
  );
}

/** The visible box-shadow of the element `locator` resolves to. */
async function shadowOf(locator) {
  return visibleShadow(await locator.evaluate((el) => getComputedStyle(el).boxShadow));
}

/** Every visible card in main with its box-shadow and top border width. */
function cardsInMain(page) {
  return page.evaluate(() =>
    [...document.querySelectorAll('#main-content [data-slot="card"]')]
      .filter((el) => el.getClientRects().length > 0)
      .map((el) => ({ shadow: getComputedStyle(el).boxShadow, border: parseFloat(getComputedStyle(el).borderTopWidth) })),
  );
}

/** The top bar's text with the breadcrumb trail removed, and whether a trail is shown. */
function topBar(page) {
  return page.evaluate(() => {
    const header = document.querySelector('header');
    if (!header) return { outside: '', hasCrumbs: false };
    const copy = header.cloneNode(true);
    const crumbs = copy.querySelector('nav[aria-label="Breadcrumb"]');
    crumbs?.remove();
    return { outside: (copy.textContent ?? '').replace(/\s+/g, ' ').trim(), hasCrumbs: Boolean(crumbs) };
  });
}

/** The G148 rules and the card elevation on one of the new screens. */
async function checkNewScreen(page, label, { topLevel }) {
  // UI-DS-PAGE-001: exactly one h1.
  await expect(page.locator('h1'), `${label}: exactly one h1`).toHaveCount(1);
  const h1 = squash(await page.locator('h1').first().textContent());
  expect(h1, `${label}: the h1 holds a title`).not.toBe('');

  // UI-DS-PAGE-003: no repeated title in the top bar; a trail only on a child page.
  const bar = await topBar(page);
  expect.soft(bar.outside.includes(h1), `${label}: the top bar outside the crumbs repeats "${h1}"`).toBe(false);
  expect.soft(bar.hasCrumbs, `${label}: breadcrumb trail ${topLevel ? 'absent on a top-level page' : 'shown on a child page'}`).toBe(!topLevel);

  // UI-DS-PRIM-017: controls only through the primitives.
  expect.soft(await rawControls(page), `${label}: controls not rendered by a primitive`).toEqual([]);

  // UI-DS-STYLE-012: cards at e0, a border and no shadow.
  const e0 = await elevation(page, 'e0');
  for (const card of await cardsInMain(page)) {
    expect.soft(visibleShadow(card.shadow), `${label}: card elevation e0`).toBe(e0);
    expect.soft(card.border, `${label}: card border`).toBeGreaterThan(0);
  }

  // UI-DS-A11Y-003: aria-sort on every sortable header.
  for (const header of await sortableHeaders(page)) expect.soft(SORT_STATES, `${label}: aria-sort on "${header.text}"`).toContain(header.sort);
}

/** Open the page's Export CSV dialog, check it, and dismiss it with Escape. */
async function checkExportDialog(page, label) {
  const button = page.getByRole('main').getByRole('button', { name: /^Export CSV/ }).first();
  await expect(button, `${label}: the Export CSV control`).toBeVisible(LIVE);
  await button.click();
  const dialog = page.locator('[role="dialog"], [role="alertdialog"]').last();
  await expect(dialog).toBeVisible(LIVE);
  await page.waitForTimeout(200);
  expect.soft(await rawControls(page), `${label}: export dialog controls not rendered by a primitive`).toEqual([]);
  expect.soft(await shadowOf(dialog), `${label}: export dialog elevation e3`).toBe(await elevation(page, 'e3'));
  expect.soft(await dialog.locator('h1').count(), `${label}: the dialog adds no h1`).toBe(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden(LIVE);
}

const latestContent = (definition) => definition.publishedVersions?.at(-1)?.content ?? definition.workingDraft ?? {};

// ---------------------------------------------------------------------------
// Skip links and sortable headers on every routed page, for all six roles

for (const role of ROLE_KEYS) {
  // @spec UI-DS-A11Y-024, UI-DS-A11Y-003
  test(`${role}: every routed page inside the app shell offers one skip link to #main-content and sets aria-sort on its sortable headers; the print view holds one main region`, async ({
    browser,
    browserName,
  }) => {
    test.setTimeout(600_000);
    expect(browserName).toBe('chromium');
    const session = await signInAs(browser, role, { viewport: WIDE });
    const { page } = session;
    try {
      const evaluations = await apiData(session, '/api/evaluations?limit=1');
      const evaluationId = evaluations[0]?.id ?? null;
      const definitions = REPORT_ROLES.includes(role) ? await apiData(session, '/api/report-definitions') : [];
      const definitionId = definitions[0]?.id ?? null;
      const hashFor = (pattern) => {
        const bare = pattern.replace(/^#/, '');
        if (evaluationId && bare === '/evaluations/:id') return `#/evaluations/${evaluationId}`;
        if (evaluationId && bare === '/evaluations/:id/print') return `#/evaluations/${evaluationId}/print`;
        if (definitionId && bare === '/reports/:id') return `#/reports/${definitionId}`;
        return sampleHashFor(pattern);
      };

      const routes = (await routeTable(page)).filter((r) => !r.public);
      expect(routes.length, 'routed pages to visit').toBeGreaterThanOrEqual(25);
      expect(routes.some((r) => !r.chrome), 'the route table holds a chrome-less page').toBe(true);

      for (const route of routes) {
        const hash = hashFor(route.pattern);
        const label = `${role} ${hash}`;
        await closeOverlays(page);
        await goTo(page, hash);
        if (route.chrome) {
          await expect.soft(page.getByRole('link', { name: SKIP_LINK_NAME }), `${label}: one skip link`).toHaveCount(1);
          // The skip link's href is the route's own address (the hash belongs to the router, UI-NAV-SHELL-025); it
          // targets the main region through aria-controls.
          await expect
            .soft(page.getByRole('link', { name: SKIP_LINK_NAME }).and(page.locator('a[aria-controls="main-content"]')), `${label}: the skip link targets #main-content`)
            .toHaveCount(1);
          await expect.soft(page.locator('#main-content'), `${label}: #main-content exists`).toHaveCount(1);
        } else {
          await expect.soft(page.getByRole('main'), `${label}: one main region`).toHaveCount(1);
          await expect.soft(page.getByRole('banner'), `${label}: no top bar`).toHaveCount(0);
          await expect.soft(page.getByRole('navigation', { name: /primary|main|sidebar/i }), `${label}: no sidebar`).toHaveCount(0);
        }
        for (const header of await sortableHeaders(page)) expect.soft(SORT_STATES, `${label}: aria-sort on "${header.text}"`).toContain(header.sort);
      }
    } finally {
      await session.context.close();
    }
  });
}

// @spec UI-DS-A11Y-024
test('the sign-in screen, outside the app shell, holds one main region', async ({ browser, browserName }) => {
  expect(browserName).toBe('chromium');
  const context = await browser.newContext({ baseURL: BASE_URL, viewport: WIDE });
  try {
    const page = await context.newPage();
    await page.goto('/');
    await expect(page.getByLabel('Work email', { exact: true })).toBeVisible(LIVE);
    await expect(page.getByRole('main')).toHaveCount(1);
    await expect(page.getByRole('banner')).toHaveCount(0);
  } finally {
    await context.close();
  }
});

// ---------------------------------------------------------------------------
// The new screens: one h1, no repeated title, primitives, elevation, aria-sort

for (const role of REPORT_ROLES) {
  // @spec UI-DS-PAGE-001, UI-DS-PAGE-003, UI-DS-PRIM-017, UI-DS-STYLE-012, UI-DS-A11Y-003
  test(`${role}: the report screens and the export dialog have one h1, no repeated title, only primitive controls, e0 cards, an e3 dialog and aria-sort on sortable headers`, async ({
    browser,
    browserName,
  }) => {
    test.setTimeout(300_000);
    expect(browserName).toBe('chromium');
    const session = await signInAs(browser, role, { viewport: WIDE });
    const { page } = session;
    try {
      const definitions = await apiData(session, '/api/report-definitions');
      const published = definitions.filter((d) => d.status === 'published' && !d.deleted);
      expect(published.length, `${role}: the seed holds a published report for this role`).toBeGreaterThan(0);

      await goTo(page, '#/reports');
      await checkNewScreen(page, `${role} #/reports`, { topLevel: true });

      const report = `#/reports/${published[0].id}`;
      await goTo(page, report);
      await checkNewScreen(page, `${role} ${report}`, { topLevel: false });
      await checkExportDialog(page, `${role} ${report}`);

      if (role === 'administrator') {
        for (const hash of ['#/reports/builder', `#/reports/builder?id=${published[0].id}`]) {
          await closeOverlays(page);
          await goTo(page, hash);
          await checkNewScreen(page, `${role} ${hash}`, { topLevel: false });
          expect.soft((await cardsInMain(page)).length, `${role} ${hash}: the preview pane is a card`).toBeGreaterThan(0);
        }
      }
    } finally {
      await session.context.close();
    }
  });
}

// @spec UI-DS-STYLE-012
test('administrator: the report row menu is e2 and its Archive confirmation is e3', async ({ browser, browserName }) => {
  expect(browserName).toBe('chromium');
  const session = await signInAs(browser, 'administrator', { viewport: WIDE });
  const { page } = session;
  try {
    await goTo(page, '#/reports');
    const e2 = await elevation(page, 'e2');
    const e3 = await elevation(page, 'e3');
    expect(e2, 'e2 is a shadow in the light theme').not.toBe('none');
    expect(e3, 'e3 differs from e2').not.toBe(e2);

    const trigger = page.locator('#main-content [aria-haspopup="menu"]').first();
    await expect(trigger, 'a row overflow menu').toBeVisible(LIVE);
    await trigger.click();
    const menu = page.getByRole('menu');
    await expect(menu).toBeVisible(LIVE);
    expect(await shadowOf(menu)).toBe(e2);

    const archive = menu.getByRole('menuitem', { name: /^Archive/ });
    if (await archive.count()) {
      await archive.first().click();
      const confirm = page.locator('[role="alertdialog"], [role="dialog"]').last();
      await expect(confirm).toBeVisible(LIVE);
      expect(await shadowOf(confirm)).toBe(e3);
      await page.keyboard.press('Escape');
      await expect(confirm).toBeHidden(LIVE);
    } else {
      await page.keyboard.press('Escape');
    }
  } finally {
    await session.context.close();
  }
});

// @spec UI-DS-STYLE-012
test('administrator: the command palette is e2, unlike a dialog at e3', async ({ browser, browserName }) => {
  expect(browserName).toBe('chromium');
  const session = await signInAs(browser, 'administrator', { viewport: WIDE });
  const { page } = session;
  try {
    await goTo(page, '#/reports');
    const e2 = await elevation(page, 'e2');
    const e3 = await elevation(page, 'e3');
    expect(e3, 'e3 differs from e2').not.toBe(e2);
    await page.getByRole('banner').getByRole('button', { name: 'Search' }).click();
    const palette = page.getByRole('dialog', { name: 'Search and commands' });
    await expect(palette).toBeVisible(LIVE);
    expect(await shadowOf(palette)).toBe(e2);
    await page.keyboard.press('Escape');
    await expect(palette).toBeHidden(LIVE);
  } finally {
    await session.context.close();
  }
});

// @spec UI-DS-A11Y-003
test('administrator: a report table sets aria-sort on every sortable header and updates it on an on-screen re-sort', async ({ browser, browserName }) => {
  expect(browserName).toBe('chromium');
  const session = await signInAs(browser, 'administrator', { viewport: WIDE });
  const { page } = session;
  try {
    const definitions = await apiData(session, '/api/report-definitions');
    const table = definitions.find((d) => d.status === 'published' && !d.deleted && latestContent(d).chartType === 'table');
    expect(table, 'the seed holds a published table report').toBeTruthy();
    await goTo(page, `#/reports/${table.id}`);
    await expect(page.locator('#main-content table').first()).toBeVisible(LIVE);

    const before = await sortableHeaders(page);
    expect(before.length, 'sortable report headers').toBeGreaterThan(0);
    for (const header of before) expect(SORT_STATES, `aria-sort on "${header.text}"`).toContain(header.sort);

    const unsorted = page.locator('#main-content th[aria-sort="none"]').first();
    await expect(unsorted).toBeVisible();
    await unsorted.getByRole('button').first().click();
    await expect(page.locator('#main-content th[aria-sort="ascending"], #main-content th[aria-sort="descending"]')).toHaveCount(1);
  } finally {
    await session.context.close();
  }
});

// ---------------------------------------------------------------------------
// The KPI comparison tooltip never covers its value

// @spec UI-DS-OVERLAY-009
test('program_director: the Overview comparison tooltip opens below its comparison line and never covers the tile value', async ({ browser, browserName }) => {
  expect(browserName).toBe('chromium');
  const session = await signInAs(browser, 'program_director', { viewport: WIDE });
  const { page } = session;
  try {
    await goTo(page, '#/insights');
    // A tile that shows its value as text (a bullet tile draws it in the graph) and has a comparison line.
    const comparisonLine = page.locator('span[tabindex="0"]').filter({ hasText: /from the previous|No comparison/ });
    const tile = page.locator('#main-content [data-metric-key]').filter({ has: page.locator('.text-h2') }).filter({ has: comparisonLine }).first();
    const trigger = tile.locator('span[tabindex="0"]').filter({ hasText: /from the previous|No comparison/ }).first();
    await expect(trigger, 'a tile with its value and a comparison line').toBeVisible(LIVE);
    const value = tile.locator('.text-h2').first();
    await expect(value).toBeVisible();

    await trigger.focus();
    const content = page.locator('[data-radix-popper-content-wrapper] [data-side]').first();
    await expect(content).toBeVisible(LIVE);
    await expect(content).toHaveAttribute('data-side', 'bottom');

    const tip = await content.boundingBox();
    const valueBox = await value.boundingBox();
    const lineBox = await trigger.boundingBox();
    expect(tip && valueBox && lineBox).toBeTruthy();
    expect(lineBox.y, 'the comparison line sits below the value').toBeGreaterThanOrEqual(valueBox.y + valueBox.height - 0.5);
    expect(tip.y, 'the tooltip opens below the comparison line').toBeGreaterThanOrEqual(lineBox.y + lineBox.height - 0.5);
    const overlaps = tip.x < valueBox.x + valueBox.width && valueBox.x < tip.x + tip.width && tip.y < valueBox.y + valueBox.height && valueBox.y < tip.y + tip.height;
    expect(overlaps, 'the tooltip box covers the value').toBe(false);
    await page.keyboard.press('Escape');
  } finally {
    await session.context.close();
  }
});
