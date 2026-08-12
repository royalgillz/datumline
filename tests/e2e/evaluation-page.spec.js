// Browser scenarios for the evaluation page in read mode against the seeded
// store on port 5174 (sub-slice 3d, area D6): the QA Lead, a QAS on their own
// submitted record, Operational Personnel on an accepted coaching record
// (read with no actions) and the Program Director open seeded records; the
// desktop layout (header, banner area, stepper, then a 65/35 two-column body
// whose right column is sticky below the top bar and scrolls on its own); the
// single column below 1024 px; one h1 and the "Evaluations / {id}" crumb; a
// deleted draft and a reopened record show their banners; an unknown ID shows
// the record guard. Every page is checked for console errors.
//
// Staged under tests/_pending/e2e/; the 3d pre-flight moves it unchanged to
// tests/e2e/, so the imports below are relative to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// Groundline server and Vite on 5174 with the clock frozen at the seed
// anchor. Records are picked at run time from each role's own list
// (GET /api/evaluations) and read (GET /api/evaluations/:id), never by a
// hard-coded ID. The seeded store holds no evaluation with an open reopened
// cycle (scripts/seed/plan.js closes both reopened stories again), so the
// reopened scenario has the Administrator reopen one closed, not-escalated
// record to QA Lead Review through POST /api/evaluations/:id/actions/adminReopen
// before the QA Lead opens it. That write changes the store, so the scenarios
// run in order in one worker, the reopening runs last, and the store is
// reseeded by the next Playwright webServer start.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Layout:
// left about 65%, right about 35% with a 360 px minimum, `position: sticky`
// at the header height plus 16 px with its own scroll, one column below
// 1024 px; Header; Banners), the shell-and-navigation design (top bar, record
// guard) and the evaluation workflow design (visibility; adminReopen input
// `{ baseVersion, reason, destination }`; the accepted-coaching read-only
// access of Operational Personnel).
//
// Contract choices where the designs leave the detail open:
//   - "the header height" of UI-PAGE-LAYOUT-002 is the sticky top bar (the
//     page's `banner` landmark), the only header that stays on screen;
//   - the columns are the children of the lowest common ancestor of the
//     record's #summary section and the #timeline section; the sticky,
//     scrolling element is that right column or the element inside it that
//     holds #timeline;
//   - the stage stepper is the ordered list in main that starts "QAS scoring".
//
// Test data only: the seeded store is synthetic.
import { expect, test } from '@playwright/test';

import { signInAs } from './helpers/sessions.js';
import { QAS_DELETE_REASON } from '../../src/domain/workflow.js';

const BASE_URL = 'http://localhost:5174';
const GUARD_MESSAGE = 'This record is not available to you';
const LIVE_TIMEOUT = 30000;
const REOPEN_REASON = 'Evaluation page scenario: reopened to recheck the L2 rating.';

test.describe.configure({ mode: 'serial' });

/**
 * Sign in and clear the console log: the session check before sign-in answers 401 by design
 * (the signed-out state), which is not an error of the page under test.
 */
async function signedIn(browser, role) {
  const session = await signInAs(browser, role);
  session.watch.reset();
  return session;
}

function apiHeaders(user, extra = {}) {
  return { 'X-Groundline-Expected-User': user.id, ...extra };
}

async function getData(session, path) {
  const res = await session.page.request.get(`${BASE_URL}${path}`, { headers: apiHeaders(session.user) });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data;
}

/** Every row of `session`'s evaluation list for the query, following the cursor. */
async function listRows(session, query) {
  const rows = [];
  let cursor = null;
  do {
    const res = await session.page.request.get(`${BASE_URL}/api/evaluations?${query}&limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, {
      headers: apiHeaders(session.user),
    });
    expect(res.status(), await res.text()).toBe(200);
    const body = await res.json();
    rows.push(...body.data);
    cursor = body.meta?.nextCursor ?? null;
  } while (cursor);
  return rows;
}

/** The first record of `rows` (read in full) that satisfies `predicate`, or null. */
async function findRecord(session, rows, predicate) {
  for (const row of rows) {
    const record = await getData(session, `/api/evaluations/${row.id}`);
    if (predicate(record)) return record;
  }
  return null;
}

async function goToHash(page, hash) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
}

function main(page) {
  return page.getByRole('main');
}

function stepper(page) {
  return main(page).getByRole('list').filter({ hasText: /QAS scoring/i }).first();
}

async function openRecord(page, id) {
  await goToHash(page, `#/evaluations/${id}`);
  await expect(main(page).getByRole('heading', { level: 1 })).toHaveText(id, { timeout: LIVE_TIMEOUT });
  await expect(page.locator('#summary')).toBeVisible({ timeout: LIVE_TIMEOUT });
}

async function top(locator) {
  const box = await locator.boundingBox();
  expect(box, 'the element is laid out').not.toBeNull();
  return box.y;
}

/** The two columns and the right column's sticky scroller, measured in the page. */
async function measureColumns(page) {
  return page.evaluate(() => {
    const summary = document.querySelector('#summary');
    const timeline = document.querySelector('#timeline');
    if (!summary || !timeline) return null;
    let parent = summary.parentElement;
    while (parent && !parent.contains(timeline)) parent = parent.parentElement;
    const pick = (node) => [...parent.children].find((child) => child.contains(node));
    const left = pick(summary);
    const right = pick(timeline);
    if (!left || !right || left === right) return { sideBySide: false };
    const sticky = [right, ...right.querySelectorAll('*')].find((el) => el.contains(timeline) && getComputedStyle(el).position === 'sticky') ?? right;
    const l = left.getBoundingClientRect();
    const r = right.getBoundingClientRect();
    const s = sticky.getBoundingClientRect();
    const style = getComputedStyle(sticky);
    const topBar = document.querySelector('header');
    return {
      sideBySide: true,
      left: { x: l.x, width: l.width },
      right: { x: r.x, width: r.width },
      sticky: { position: style.position, top: style.top, overflowY: style.overflowY, rectTop: s.top, height: s.height, scrollHeight: sticky.scrollHeight, clientHeight: sticky.clientHeight },
      topBarHeight: topBar ? topBar.getBoundingClientRect().height : null,
      innerHeight: window.innerHeight,
      pageScrollable: document.documentElement.scrollHeight > window.innerHeight + 100,
    };
  });
}

function expectNoConsoleErrors(watch, { allow = [] } = {}) {
  expect(watch.consoleErrors.filter((m) => !allow.some((re) => re.test(m)))).toEqual([]);
}

// ---------------------------------------------------------------------------

// @spec UI-PAGE-MODE-001, UI-PAGE-HEADER-001, UI-PAGE-HEADER-002, UI-PAGE-LAYOUT-001, UI-PAGE-LAYOUT-002, UI-PAGE-LAYOUT-003, UI-PAGE-LAYOUT-007, UI-NAV-SHELL-009, UI-DS-PAGE-001, UI-DS-PAGE-003
test('the QA Lead opens a seeded record: one h1, the crumb, then stepper and a 65/35 body with a sticky right column that scrolls on its own', async ({ browser }) => {
  const lead = await signedIn(browser, 'qa_lead');
  const { page, watch } = lead;
  try {
    // Records the QA Lead reads in the read layout: a submitted record opens review mode and, from slice 6, a
    // coaching_delivered one verify mode, each with a hosted panel and the Record, Timeline and Versions tabs
    // (evaluation-page Page Modes), so neither shows the 65/35 read body measured here.
    const rows = await listRows(lead, 'status=assigned_ops,closed');
    expect(rows.length, 'the seeded store has records the QA Lead can read').toBeGreaterThan(0);
    const id = rows[0].id;
    await openRecord(page, id);

    // One h1 holding the ID; the top bar repeats it only as the current crumb.
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
    const crumbs = page.getByRole('navigation', { name: 'Breadcrumb' });
    await expect(crumbs).toBeVisible();
    expect(((await crumbs.textContent()) ?? '').replace(/\s+/g, '')).toBe(`Evaluations/${id}`);
    const topBarOutsideCrumbs = await page.evaluate(() => {
      const header = document.querySelector('header').cloneNode(true);
      header.querySelector('nav[aria-label="Breadcrumb"]')?.remove();
      return header.textContent ?? '';
    });
    expect(topBarOutsideCrumbs).not.toContain(id);

    // Header, stepper, then the columns, top to bottom.
    const h1Top = await top(main(page).getByRole('heading', { level: 1 }));
    const stepperTop = await top(stepper(page));
    const summaryTop = await top(page.locator('#summary'));
    const timelineTop = await top(page.locator('#timeline'));
    expect(h1Top).toBeLessThan(stepperTop);
    expect(stepperTop).toBeLessThan(Math.min(summaryTop, timelineTop));

    for (const width of [1280, 1600]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(() => window.scrollTo(0, 0));
      const m = await measureColumns(page);
      expect(m?.sideBySide, `two columns at ${width} px`).toBe(true);
      expect(m.left.x).toBeLessThan(m.right.x);
      expect(m.right.width, `right column at ${width} px`).toBeGreaterThanOrEqual(359.5);
      if (width === 1600) {
        const share = m.left.width / (m.left.width + m.right.width);
        expect(share, 'left column share of the content width').toBeGreaterThan(0.62);
        expect(share).toBeLessThan(0.68);
      }

      // Sticky at the top bar height plus 16 px, with a scroll of its own.
      expect(m.sticky.position).toBe('sticky');
      expect(Math.abs(parseFloat(m.sticky.top) - (m.topBarHeight + 16)), `sticky top ${m.sticky.top}`).toBeLessThanOrEqual(1);
      expect(['auto', 'scroll']).toContain(m.sticky.overflowY);
      expect(m.sticky.height).toBeLessThanOrEqual(m.innerHeight - m.topBarHeight - 16 + 1);

      if (m.pageScrollable) {
        await page.evaluate(() => window.scrollBy(0, 400));
        const after = await measureColumns(page);
        expect(Math.abs(after.sticky.rectTop - (after.topBarHeight + 16)), 'the right column stays below the top bar').toBeLessThanOrEqual(1);
      }
    }
    expectNoConsoleErrors(watch);
  } finally {
    await lead.context.close();
  }
});

// @spec UI-PAGE-MODE-001, UI-PAGE-MODE-014, UI-PAGE-HEADER-004, UI-PAGE-HEADER-014
test('a QAS opens their own submitted record in read mode with the stage owner chip and no actions', async ({ browser }) => {
  const qas = await signedIn(browser, 'qas');
  const { page, watch } = qas;
  try {
    const rows = (await listRows(qas, 'status=submitted')).filter((row) => row.qasUserId === qas.user.id);
    expect(rows.length, 'the seeded QAS has a submitted record').toBeGreaterThan(0);
    const record = await getData(qas, `/api/evaluations/${rows[0].id}`);
    await openRecord(page, record.id);

    await expect(main(page)).toContainText(/Submitted for QA Lead Review|QA Lead review/);
    await expect(main(page).locator('[data-slot="sla-chip"]').first()).toBeVisible();
    await expect(page.locator('#timeline')).toBeVisible();
    const m = await measureColumns(page);
    expect(m?.sideBySide).toBe(true);
    expect(m.left.x).toBeLessThan(m.right.x);
    await expect(main(page).getByRole('textbox')).toHaveCount(0);
    for (const name of ['Save draft', 'Submit for QA Lead review', 'Return for rework', 'Assign to Operations', 'Close, not escalated']) {
      await expect(main(page).getByRole('button', { name, exact: true }), name).toHaveCount(0);
    }
    expectNoConsoleErrors(watch);
  } finally {
    await qas.context.close();
  }
});

// @spec UI-PAGE-MODE-001, UI-PAGE-MODE-008, UI-PAGE-MODE-014, UI-PAGE-HEADER-013
test('Operational Personnel read their accepted coaching record with no actions and the closed line in the header', async ({ browser }) => {
  const ops = await signedIn(browser, 'ops_personnel');
  const { page, watch } = ops;
  try {
    const rows = await listRows(ops, 'status=closed');
    const record = await findRecord(ops, rows, (r) => r.closure?.kind === 'coaching_accepted' && r.coachingResponse?.submittedByUserId === ops.user.id);
    expect(record, 'the seeded Operational Personnel user has an accepted coaching record').not.toBeNull();
    expect(record.allowedActions).toEqual([]);
    await openRecord(page, record.id);

    await expect(main(page)).toContainText(/Closed [A-Z][a-z]{2} \d{1,2}, \d{4} \(/);
    const m = await measureColumns(page);
    expect(m?.sideBySide, 'record left, timeline right').toBe(true);
    expect(m.left.x).toBeLessThan(m.right.x);
    await expect(main(page).getByRole('textbox')).toHaveCount(0);
    for (const name of ['Save coaching draft', 'Submit coaching']) {
      await expect(main(page).getByRole('button', { name, exact: true }), name).toHaveCount(0);
    }
    expectNoConsoleErrors(watch);
  } finally {
    await ops.context.close();
  }
});

// @spec UI-PAGE-MODE-001, UI-PAGE-MODE-016, UI-DS-PAGE-001
test('the Program Director and the QA Lead see the same record sections of one seeded record', async ({ browser }) => {
  const director = await signedIn(browser, 'program_director');
  const lead = await signedIn(browser, 'qa_lead');
  const sectionIds = (page) =>
    page.evaluate(() => ['summary', 'decision', 'rework-reason', 'coaching', 'verification', 'reopening', 'sla'].filter((id) => document.getElementById(id)));
  try {
    const rows = await listRows(director, 'status=assigned_ops,coaching_delivered');
    expect(rows.length, 'the seeded store has records with Operations').toBeGreaterThan(0);
    const id = rows[0].id;

    await openRecord(director.page, id);
    await openRecord(lead.page, id);
    await expect(director.page.getByRole('heading', { level: 1 })).toHaveCount(1);
    const directorSections = await sectionIds(director.page);
    expect(directorSections).toEqual(expect.arrayContaining(['summary', 'decision', 'sla']));
    expect(await sectionIds(lead.page)).toEqual(directorSections);
    expectNoConsoleErrors(director.watch);
    expectNoConsoleErrors(lead.watch);
  } finally {
    await director.context.close();
    await lead.context.close();
  }
});

// @spec UI-PAGE-BANNER-003, UI-PAGE-BANNER-014, UI-PAGE-LAYOUT-004, UI-PAGE-LAYOUT-007
test('the Administrator sees the deleted banner above the stepper, in two columns and in one column below 1024 px', async ({ browser }) => {
  const admin = await signedIn(browser, 'administrator');
  const { page, watch } = admin;
  try {
    const live = new Set((await listRows(admin, 'status=draft')).map((r) => r.id));
    const withDeleted = await listRows(admin, 'status=draft&includeDeleted=true');
    const deletedRows = withDeleted.filter((r) => !live.has(r.id));
    expect(deletedRows.length, 'the seeded store has a deleted draft').toBeGreaterThan(0);
    const record = await getData(admin, `/api/evaluations/${deletedRows[0].id}`);
    expect(record.deleted).toBeTruthy();
    const users = (await getData(admin, '/api/bootstrap')).users;
    const deleter = users.find((u) => u.id === record.deleted.byUserId);
    expect(deleter, 'the deleting user is in the directory').toBeDefined();

    await openRecord(page, record.id);
    const banner = main(page).getByRole('alert').filter({ hasText: `Deleted by ${deleter.name} on` });
    await expect(banner).toBeVisible();
    await expect(banner).toContainText(new RegExp(`Deleted by ${deleter.name} on [A-Z][a-z]{2} \\d{1,2}, \\d{4}`));
    // EVAL's fixed QAS reason is not quoted: the banner reads "Deleted by {name} on {date}." (UI-PAGE-BANNER-014).
    if (record.deleted.reason === QAS_DELETE_REASON) {
      await expect(banner).toContainText(new RegExp(`Deleted by ${deleter.name} on [A-Z][a-z]{2} \\d{1,2}, \\d{4}\\.`));
      await expect(banner).not.toContainText(QAS_DELETE_REASON);
    } else if (record.deleted.reason) {
      // One closing period: the banner adds none after a reason that already ends in one (UI-PAGE-BANNER-003).
      const end = /[.!?]$/.test(record.deleted.reason) ? '' : '.';
      await expect(banner).toContainText(`: ${record.deleted.reason}${end}`);
      await expect(banner).not.toContainText(`${record.deleted.reason}${end}.`);
    }

    // Desktop: header, banner area, stepper, then the columns.
    const h1Top = await top(main(page).getByRole('heading', { level: 1 }));
    const bannerTop = await top(banner);
    const stepperTop = await top(stepper(page));
    const summaryTop = await top(page.locator('#summary'));
    expect(h1Top).toBeLessThan(bannerTop);
    expect(bannerTop).toBeLessThan(stepperTop);
    expect(stepperTop).toBeLessThan(summaryTop);

    // Below 1024 px: one column in the order header, banner area, stepper, record.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => window.scrollTo(0, 0));
    const narrow = {
      h1: await top(main(page).getByRole('heading', { level: 1 })),
      banner: await top(banner),
      stepper: await top(stepper(page)),
      summary: await top(page.locator('#summary')),
    };
    expect(narrow.h1).toBeLessThan(narrow.banner);
    expect(narrow.banner).toBeLessThan(narrow.stepper);
    expect(narrow.stepper).toBeLessThan(narrow.summary);
    const stepperBox = await stepper(page).boundingBox();
    const summaryBox = await page.locator('#summary').boundingBox();
    expect(Math.abs(summaryBox.x - stepperBox.x), 'the record starts at the page column edge').toBeLessThanOrEqual(24);
    expect(summaryBox.x + summaryBox.width).toBeLessThanOrEqual(390 + 0.5);
    const m = await measureColumns(page);
    if (m?.sideBySide) expect(m.right.x, 'no second column beside the record').toBeLessThan(m.left.x + m.left.width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    expectNoConsoleErrors(watch);
  } finally {
    await admin.context.close();
  }
});

// @spec UI-NAV-GUARD-005
test('an evaluation ID that is not found shows the record guard with a link back to My Work', async ({ browser }) => {
  const lead = await signedIn(browser, 'qa_lead');
  const { page, watch } = lead;
  try {
    await goToHash(page, '#/evaluations/EV-999999');
    await expect(main(page)).toContainText(GUARD_MESSAGE, { timeout: LIVE_TIMEOUT });
    const hrefs = await main(page)
      .getByRole('link')
      .evaluateAll((links) => links.map((a) => a.getAttribute('href')));
    expect(hrefs).toContain('#/work');
    // The browser itself logs the expected 404 of the record read; nothing else may reach the console.
    expectNoConsoleErrors(watch, { allow: [/Failed to load resource: the server responded with a status of 404/] });
  } finally {
    await lead.context.close();
  }
});

// Runs last: the reopening writes to the store.
// @spec UI-PAGE-BANNER-005, EVAL-REOPEN-011
test('after an Administrator reopens a closed record, the QA Lead sees the reopened banner with its reason', async ({ browser }) => {
  const admin = await signedIn(browser, 'administrator');
  const lead = await signedIn(browser, 'qa_lead');
  try {
    const closed = (await listRows(admin, 'status=closed')).filter((r) => (r.allowedActions ?? []).includes('adminReopen'));
    const record = await findRecord(admin, closed, (r) => r.closure?.kind === 'not_escalated');
    expect(record, 'the seeded store has a closed, not-escalated record the Administrator may reopen').not.toBeNull();

    const res = await admin.page.request.post(`${BASE_URL}/api/evaluations/${record.id}/actions/adminReopen`, {
      headers: apiHeaders(admin.user, { Origin: BASE_URL, 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() }),
      data: { baseVersion: record.version, reason: REOPEN_REASON, destination: 'qa_lead_review' },
    });
    expect(res.status(), await res.text()).toBeLessThan(300);

    await openRecord(lead.page, record.id);
    const banner = main(lead.page).getByRole('status').filter({ hasText: `Reopened by ${admin.user.name} on` });
    await expect(banner).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(banner).toContainText(new RegExp(`Reopened by ${admin.user.name} on [A-Z][a-z]{2} \\d{1,2}, \\d{4} to .+: `));
    await expect(banner).toContainText(REOPEN_REASON);
    expectNoConsoleErrors(lead.watch);
  } finally {
    await lead.context.close();
    await admin.context.close();
  }
});
