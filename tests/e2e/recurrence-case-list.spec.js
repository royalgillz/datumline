// Browser scenarios for the Recurrence case list at #/recurrence against the
// seeded store on port 5174 (sub-slice 8, area A7; decision G188), with two
// role sessions: the QA Lead sees the seeded active cases, filters the list to
// status routed and opens a case from it; the Operational Lead sees only cases
// that were routed at some point and opens one. Each page is checked for
// console errors and MRNs and screenshotted to the test output.
//
// Staged under tests/_pending/slice8/e2e/; the sub-slice 8 pre-flight moves it
// to tests/e2e/, so the imports below are relative to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// Groundline server (clock frozen at the seed anchor) and Vite on 5174. The
// seed's recurrence stories (scripts/seed/plan.js, RECUR-SEED-005 to 009) give
// the HAVEN QA Lead active cases that were never routed (CN3 CF-03 action
// logged, CN4 RF-07 open and held, CN6 RF-04 open) and two routed cases (CN1
// RF-07, CN2 RF-04), so the Operational Lead's visible set is not the QA
// Lead's. These scenarios read and open only; they change no store record.
//
// Other slice-8 scenarios create and act on their own cases (decision G197)
// in the same run, so each comparison of the list with the server's read is
// made against a read before and a read after the list is collected: every
// listed case is in one of the two reads, and every case in both reads is
// listed.
//
// Expected behavior comes from docs/research/slice8/decisions-8.md (G188: the
// list reads GET /api/recurrence-cases with the hash query filters, `active`
// defaulting to true, cursor paging with Previous and Next; G180: the Case
// column is the case label linked to #/recurrence/{id}) and the recurrence
// design (Visibility and Access: the Operational Lead sees cases with at
// least one routing in any episode; case lists never show MRNs).
//
// Citations: the UI-WORK-CASES specs G188 adds are written in the sub-slice 8
// pre-flight, which adds their IDs to the @spec lines marked "pre-flight".
//
// Test data only: the seeded store is synthetic.
import { expect, test } from '@playwright/test';

import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const LIVE_TIMEOUT = 30000;
const CASE_URL = /#\/recurrence\/RC-[0-9A-HJKMNP-TV-Z]{26}$/;
const CASE_HREF_PREFIX = '#/recurrence/';
const ROUTED_LABEL = 'Routed to Leadership';

test.describe.configure({ mode: 'serial' });

function apiHeaders(user) {
  return { Origin: BASE_URL, 'Content-Type': 'application/json', 'X-Groundline-Expected-User': user.id };
}

/** Every case the server's list read gives `user` for `params`, over all pages. */
async function readCases(page, user, params) {
  const items = [];
  let cursor = null;
  do {
    const response = await page.request.get(`${BASE_URL}/api/recurrence-cases`, {
      headers: apiHeaders(user),
      params: { ...params, limit: '200', ...(cursor ? { cursor } : {}) },
    });
    expect(response.status(), await response.text()).toBe(200);
    const body = await response.json();
    items.push(...body.data);
    cursor = body.meta.nextCursor;
  } while (cursor);
  return items;
}

/** Move the signed-in page to `hash` in the app (a hashchange, as a link does). */
async function goToHash(page, hash) {
  await page.evaluate((next) => {
    window.location.hash = next;
  }, hash);
}

/** The case IDs the list shows, following Next to the last page; the list is left on its last page. */
async function listedCaseIds(page) {
  const main = page.locator('#main-content');
  const links = main.locator(`a[href^="${CASE_HREF_PREFIX}"]`);
  await expect(links.first().or(main.getByText('No recurrence cases'))).toBeVisible({ timeout: LIVE_TIMEOUT });
  const ids = [];
  for (let pageNumber = 0; pageNumber < 50; pageNumber += 1) {
    const hrefs = await links.evaluateAll((els) => els.map((el) => el.getAttribute('href')));
    ids.push(...hrefs.map((href) => decodeURIComponent(href.slice(CASE_HREF_PREFIX.length))));
    const next = main.getByRole('button', { name: 'Next', exact: true });
    if ((await next.count()) === 0 || !(await next.isEnabled())) break;
    await next.click();
    await expect(links.first()).not.toHaveAttribute('href', hrefs[0], { timeout: LIVE_TIMEOUT });
  }
  return [...new Set(ids)];
}

/** Every shown ID is in `before` or `after`; every ID in both reads is shown. */
function expectListMatches(shown, before, after, what) {
  const beforeIds = before.map((c) => c.id);
  const afterIds = new Set(after.map((c) => c.id));
  const either = new Set([...beforeIds, ...afterIds]);
  for (const id of shown) expect(either.has(id), `${what}: ${id} is a case of the read`).toBe(true);
  const shownSet = new Set(shown);
  for (const id of beforeIds) {
    if (afterIds.has(id)) expect(shownSet.has(id), `${what}: ${id} is listed`).toBe(true);
  }
}

async function expectNoMrn(page) {
  expect(await page.locator('body').innerText()).not.toMatch(/\bMRN\b/i);
}

/** Open the first listed case and land on its case page. */
async function openFirstCase(page) {
  const main = page.locator('#main-content');
  const link = main.locator(`a[href^="${CASE_HREF_PREFIX}"]`).first();
  const href = await link.getAttribute('href');
  await link.click();
  await expect(page).toHaveURL(CASE_URL, { timeout: LIVE_TIMEOUT });
  expect(page.url().endsWith(href)).toBe(true);
  await expect(main.locator('#summary')).toBeVisible({ timeout: LIVE_TIMEOUT });
}

// @spec RECUR-VIS-009, UI-WORK-CASES-001, UI-WORK-CASES-003, UI-WORK-CASES-006
test('a QA Lead sees the active cases, filters the list to routed cases and opens one', async ({ browser }) => {
  const { page, user, watch } = await signInAs(browser, 'qa_lead');
  watch.reset();
  try {
    const main = page.locator('#main-content');
    const activeBefore = await readCases(page, user, { active: 'true' });
    expect(activeBefore.length, 'the seed gives the QA Lead active cases').toBeGreaterThan(0);

    await goToHash(page, '#/recurrence');
    await expect(main.getByRole('heading', { level: 1 })).toHaveCount(1, { timeout: LIVE_TIMEOUT });
    const active = await listedCaseIds(page);
    const activeAfter = await readCases(page, user, { active: 'true' });
    expectListMatches(active, activeBefore, activeAfter, 'active cases');
    await expectNoMrn(page);
    await page.screenshot({ path: test.info().outputPath('qa-lead-case-list.png'), fullPage: true });

    // Routed cases are active, so the server's status read is the filtered list.
    const routedBefore = await readCases(page, user, { status: 'routed' });
    expect(routedBefore.length, 'the seed routes cases to leadership').toBeGreaterThan(0);
    await goToHash(page, '#/recurrence?status=routed');
    await expect(main.locator(`a[href^="${CASE_HREF_PREFIX}"]`).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
    const routed = await listedCaseIds(page);
    const routedAfter = await readCases(page, user, { status: 'routed' });
    expectListMatches(routed, routedBefore, routedAfter, 'routed cases');
    expect(routed.length).toBeLessThan(active.length);

    // The table rows of the last page read all show the routed status.
    const rows = main.locator('table tbody tr');
    const count = await rows.count();
    expect(count).toBeGreaterThan(0);
    for (let i = 0; i < count; i += 1) await expect(rows.nth(i)).toContainText(ROUTED_LABEL);
    await expectNoMrn(page);
    await page.screenshot({ path: test.info().outputPath('qa-lead-case-list-routed.png'), fullPage: true });

    await openFirstCase(page);
    await expectNoMrn(page);
    expect(watch.consoleErrors).toEqual([]);
  } finally {
    await page.context().close();
  }
});

// @spec RECUR-VIS-009, RECUR-VIS-004, UI-WORK-CASES-001
test('an Operational Lead sees only cases routed at some point and opens one from the list', async ({ browser }) => {
  const lead = await signInAs(browser, 'qa_lead');
  const ops = await signInAs(browser, 'ops_lead');
  ops.watch.reset();
  try {
    const main = ops.page.locator('#main-content');

    // A never-routed active case the QA Lead sees and the Operational Lead must not.
    const leadActive = await readCases(lead.page, lead.user, { active: 'true' });
    const neverRouted = leadActive.filter((c) => (c.routings ?? []).length === 0).map((c) => c.id);
    expect(neverRouted.length, 'the seed holds active cases that were never routed').toBeGreaterThan(0);

    const before = await readCases(ops.page, ops.user, { active: 'true' });
    await goToHash(ops.page, '#/recurrence');
    await expect(main.getByRole('heading', { level: 1 })).toHaveCount(1, { timeout: LIVE_TIMEOUT });
    const shown = await listedCaseIds(ops.page);
    const after = await readCases(ops.page, ops.user, { active: 'true' });
    expectListMatches(shown, before, after, "the Operational Lead's cases");
    expect(shown.length, 'the seed routes cases to leadership').toBeGreaterThan(0);

    // Every listed case was routed at least once, by the QA Lead's full read of it.
    const ids = shown.join(',');
    const response = await lead.page.request.get(`${BASE_URL}/api/recurrence-cases`, { headers: apiHeaders(lead.user), params: { ids } });
    expect(response.status(), await response.text()).toBe(200);
    const full = (await response.json()).data;
    expect(full.map((c) => c.id).sort()).toEqual([...shown].sort());
    for (const c of full) expect((c.routings ?? []).length, `${c.id} was routed`).toBeGreaterThan(0);
    for (const id of neverRouted) expect(shown, `${id} is not listed`).not.toContain(id);

    await expectNoMrn(ops.page);
    await ops.page.screenshot({ path: test.info().outputPath('ops-lead-case-list.png'), fullPage: true });

    await openFirstCase(ops.page);
    await expectNoMrn(ops.page);
    expect(ops.watch.consoleErrors).toEqual([]);
  } finally {
    await ops.page.context().close();
    await lead.page.context().close();
  }
});
