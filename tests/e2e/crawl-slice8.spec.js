// The slice-8 crawl in Chromium against the seeded store on port 5174 (build
// slice 8, sub-slice 8, area A10). Slice 8 adds the Recurrence case list at
// #/recurrence (decision G188) and the act mode of the recurrence case page
// at #/recurrence/{id}, with the case action panel (G184). The crawl visits
// both for every role holding `recurrence.read` (src/domain/capabilities.js),
// in both themes, at 1440 and 390 px, signed in through the real sign-in
// screen (helpers/sessions.js):
//
//   - QA Lead: the list, the list filtered to the fresh case, and the fresh
//     case while it is `open`, in act mode with the panel offering
//     "Log action";
//   - Operational Lead: the list and the same case once routed, in act mode
//     with the panel offering "Log completion evidence";
//   - Program Director and Administrator: the list and the routed case, read
//     only, with no case action panel;
//   - QAS and Operational Personnel, who lack `recurrence.read`: #/recurrence
//     shows the capability-denied state ("This page is not available for
//     your role", with Go to My Work) under its own title, and nothing else.
//
// Each screen is checked for console errors and page errors (DATA-BUILD-011),
// exactly one h1, the browser title (on the case page the G180 case label
// "{Care Navigator} · {flag code}", never the stored RC- ID), no Skeleton
// left once the first load has settled (UI-DS-FEED-011), controls rendered
// only through the src/ui primitives (UI-DS-PRIM-017, the panel's radio cards
// and Textarea among them) and record IDs, the case ID in the metadata line
// among them, in the ID font stack (UI-DS-STYLE-003). Axe runs on the same
// screens in a11y-slice8.spec.js.
//
// The case is fresh (decision G197): helpers/recurrence-fixtures.js picks a
// Care Navigator 8 or 9 and flag pair with no case and opens a case with
// three occurrences (a routing tier), so the crawl consumes no seeded case.
// Moving it to `routed` for the leadership roles goes through the API as the
// QA Lead (logAction, then route), as RECUR's action endpoints take it. The
// crawl itself sends no write from the page and types nothing, so no
// unsaved-changes guard fires.
//
// The dark-theme gate is closed in the Groundline build, so the dark pass
// sets data-theme="dark" on <html> after each navigation, as the slice-5 and
// slice-6 crawls do.
//
// DATA-BUILD-011 stays [ ] until the last slice: this file is the slice-8
// share of the zero-console-error crawl, and every spec cited here is
// partial.
//
// Staged under tests/_pending/slice8/e2e/; the sub-slice 8 pre-flight moves it
// to tests/e2e/ by removing the `_pending/slice8/` segment, so the imports
// below are relative to that final place. helpers/recurrence-fixtures.js is
// written by area A9 at its live path (freeCasePair(request),
// openCaseWith(request, { careNavigator, flagCode, count })); the pre-flight
// re-checks these calls against its final signatures. Test data only: the
// accounts are the fictional ones in START-HERE.txt.
import crypto from 'node:crypto';

import { expect, test } from '@playwright/test';

import { THEMES } from './helpers/dev-a11y-style.js';
import { freeCasePair, openCaseWith } from './helpers/recurrence-fixtures.js';
import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const PRODUCT = 'Groundline';
const ID_FONT = 'ui-monospace, "Cascadia Mono", Consolas, monospace';
const LIVE_TIMEOUT = 30000;
const WIDE = { width: 1440, height: 900 };
const NARROW = { width: 390, height: 844 };
const VIEWPORTS = [WIDE, NARROW];
const LIST_TITLE = 'Recurrence cases';
const DENIED = 'This page is not available for your role';
const CASE_ID = /RC-[0-9A-HJKMNP-TV-Z]{26}/;
const ACTION_NOTE = 'Formal retraining booked with the Care Navigator for next week.';
const ROUTE_NOTE = 'Routed to Operations leadership for the retraining session.';

test.describe.configure({ mode: 'serial' });

/** The QA Lead session that builds the fresh case and crawls first; the case itself. */
let lead;
let kase;
let routed = false;

const casePanel = (p) => p.locator('#main-content #case-actions');
// The panel offers an action as a radio card named by its label (G184).
const panelOffers = (label) => (p) => casePanel(p).getByRole('radio', { name: new RegExp(`^${label}`) });
const caseLink = (id) => (p) => p.locator(`#main-content a[href="#/recurrence/${id}"]`);

/** The G180 case label as the tab shows it: "{Care Navigator} · {flag code}", with " · {program}" for multi-program readers. */
function caseTitle(record) {
  return new RegExp(`^[^·]+ · ${record.flagCode}( · [A-Z0-9_]+)? · ${PRODUCT}$`);
}

/** One RECUR case action through the API as the QA Lead, with the bound version and an Idempotency-Key. */
async function caseAction(session, record, action, body) {
  const res = await session.page.request.post(`${BASE_URL}/api/recurrence-cases/${record.id}/actions/${action}`, {
    headers: {
      Origin: BASE_URL,
      'Content-Type': 'application/json',
      'X-Groundline-Expected-User': session.user.id,
      'Idempotency-Key': crypto.randomUUID(),
    },
    data: { baseVersion: record.version, ...body },
  });
  const text = await res.text();
  expect(res.status(), `${action} on ${record.id}: ${text}`).toBe(200);
  return JSON.parse(text).data;
}

/** Log the required action and route the fresh case to leadership, once. */
async function routeFreshCase() {
  if (routed) return;
  const logged = await caseAction(lead, kase, 'logAction', { note: ACTION_NOTE });
  kase = await caseAction(lead, logged, 'route', { note: ROUTE_NOTE });
  expect(kase.status).toBe('routed');
  routed = true;
}

function listVisits(record) {
  const list = VIEWPORTS.map((viewport) => ({ hash: '#/recurrence', title: LIST_TITLE, viewport }));
  const filtered = `#/recurrence?careNavigatorId=${encodeURIComponent(record.careNavigatorId)}&flagCode=${encodeURIComponent(record.flagCode)}`;
  return [...list, ...VIEWPORTS.map((viewport) => ({ hash: filtered, title: LIST_TITLE, viewport, ready: [caseLink(record.id)] }))];
}

/** The case page at both widths; `offers` is the action label the act-mode panel must offer, null for read-only. */
function caseVisits(record, offers) {
  return VIEWPORTS.map((viewport) => ({
    hash: `#/recurrence/${record.id}`,
    title: caseTitle(record),
    viewport,
    ready: [(p) => p.locator('#main-content #summary'), ...(offers ? [casePanel, panelOffers(offers)] : [])],
    noPanel: !offers,
  }));
}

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
  await expect(page).toHaveTitle(title instanceof RegExp ? title : `${title} · ${PRODUCT}`, { timeout: LIVE_TIMEOUT });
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

async function checkScreen(page, label, watch, visit) {
  expect.soft(await page.locator('h1').count(), `${label}: exactly one h1`).toBe(1);
  await expect.poll(() => visibleSkeletons(page), { timeout: LIVE_TIMEOUT, message: `${label}: no Skeleton after the first load` }).toBe(0);
  if (visit.noPanel) expect.soft(await casePanel(page).count(), `${label}: no case action panel for a reader who cannot act`).toBe(0);
  if (visit.title instanceof RegExp) expect.soft(await page.title(), `${label}: the tab names the case by its label, not its ID`).not.toMatch(CASE_ID);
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
      await checkScreen(page, label, watch, visit);
    }
  }
}

/** A role without `recurrence.read`: #/recurrence shows the capability-denied state and no console error. */
async function crawlDenied({ page, watch }, role) {
  for (const viewport of VIEWPORTS) {
    const label = `${role}/${viewport.width}px #/recurrence`;
    watch.reset();
    await openRoute(page, { hash: '#/recurrence', title: LIST_TITLE, viewport });
    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { level: 1 }), `${label}: the denied state`).toHaveText(DENIED);
    await expect(main.getByRole('link', { name: 'Go to My Work' })).toHaveAttribute('href', '#/work');
    await expect(main.locator('table, #case-actions')).toHaveCount(0);
    expect.soft(await page.locator('h1').count(), `${label}: exactly one h1`).toBe(1);
    expect.soft([...watch.consoleErrors], `${label}: console errors`).toEqual([]);
  }
}

// @irreversible: its setup closes three new evaluations and opens and routes a recurrence case, which no later scenario can restore, so it runs in chromium-last (DATA-SEAM-021, G197).
test.describe('crawl slice 8', { tag: '@irreversible' }, () => {
  test.beforeAll(async ({ browser }) => {
    test.setTimeout(240_000);
    lead = await signInAs(browser, 'qa_lead', { viewport: WIDE });
    // CF-03: the routing flow takes RF-04 and the lower-requirement scenario RF-07 at the same time (G197).
    const pair = await freeCasePair(lead.page.request, { flagCode: 'CF-03' });
    kase = await openCaseWith(lead.page.request, { careNavigator: pair.careNavigatorId, flagCode: pair.flagCode, count: 3 });
    expect(kase.status, 'the fresh case opens').toBe('open');
  });

  test.afterAll(async () => {
    await lead?.context.close();
  });

  // @spec DATA-BUILD-011, UI-DS-FEED-011, UI-DS-PRIM-017, UI-DS-STYLE-003
  test('QA Lead: the case list, the list filtered to the fresh case and the open case in act mode at 1440 and 390 px have one h1, the case label as title, no Skeleton after loading, only primitive controls, IDs in the ID font and no console error', async () => {
    test.setTimeout(360_000);
    await crawl(lead, 'qa_lead', [...listVisits(kase), ...caseVisits(kase, 'Log action')]);
  });

  // @spec DATA-BUILD-011, UI-DS-FEED-011, UI-DS-PRIM-017, UI-DS-STYLE-003
  test('Operational Lead: the case list and the routed case in act mode (Log completion evidence) at 1440 and 390 px pass the same checks', async ({ browser }) => {
    test.setTimeout(360_000);
    await routeFreshCase();
    const opsLead = await signInAs(browser, 'ops_lead', { viewport: WIDE });
    try {
      await crawl(opsLead, 'ops_lead', [...listVisits(kase), ...caseVisits(kase, 'Log completion evidence')]);
    } finally {
      await opsLead.context.close();
    }
  });

  for (const role of ['program_director', 'administrator']) {
    // @spec DATA-BUILD-011, UI-DS-FEED-011, UI-DS-PRIM-017, UI-DS-STYLE-003
    test(`${role}: the case list and the routed case, read only with no case action panel, at 1440 and 390 px pass the same checks`, async ({ browser }) => {
      test.setTimeout(360_000);
      await routeFreshCase();
      const reader = await signInAs(browser, role, { viewport: WIDE });
      try {
        await crawl(reader, role, [...listVisits(kase), ...caseVisits(kase, null)]);
      } finally {
        await reader.context.close();
      }
    });
  }

  for (const role of ['qas', 'ops_personnel']) {
    // @spec DATA-BUILD-011
    test(`${role}: #/recurrence shows only the capability-denied state, titled "Recurrence cases", at 1440 and 390 px with no console error`, async ({ browser }) => {
      test.setTimeout(180_000);
      const denied = await signInAs(browser, role, { viewport: WIDE });
      try {
        await crawlDenied(denied, role);
      } finally {
        await denied.context.close();
      }
    });
  }
});
