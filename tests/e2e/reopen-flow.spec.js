// The Administrator reopen flow with four role sessions against the seeded
// store on port 5174 (build slice 10, sub-slice 10b, area B14; decisions
// G244 to G246 and G251 in docs/research/slice10/decisions-10.md).
//
// The QAS submits a fresh evaluation, the QA Lead assigns it to the seeded
// Operational Personnel user, the coach submits coaching and the QA Lead
// accepts it, all through the API (review-fixtures.js, coaching-fixtures.js),
// so the record is `closed` with `closure.kind` `coaching_accepted` on that
// coach's response and sits in the coach's Completed group on My coaching.
// Then, in the browser:
//
//   1. The Administrator opens the record and chooses Reopen from More
//      actions. The dialog offers the destination radio (QA Lead Review or
//      QAS Rework) and a reason; its effects list follows the destination
//      (G246) and never lists "Coaching withdrawn" for a closed record; the
//      breach fields are filled only when the dialog shows them (an overdue
//      stage); no next-owner field shows, the assigned QAS being active. The
//      confirm button "Reopen {ID}" (G245) sends `adminReopen` with
//      `{ baseVersion, destination: "qas_rework", reason }`, the toast reads
//      "{ID} reopened to QAS Rework" and the reopened banner shows.
//   2. The coach's open My coaching page drops the row from Completed on the
//      next refetch, the list API no longer returns it and the read is 404
//      (UI-WORK-TABLE-032; the API-only reopen in evaluation-lists.spec.js
//      stays, and proves the return after a later accepted closure).
//   3. The QAS opens the "{ID} reopened to QAS Rework by an Administrator"
//      bell item and lands on `?focus=reopening` with the Corrections and
//      reopenings section's heading focused (NOTIF-LINK-003's `reopening`
//      key, UI-PAGE-RECORD-027, G251), in score mode under the reopened
//      banner.
//
// Staged under tests/_pending/slice10/e2e/; the 10b pre-flight moves it to
// tests/e2e/ by removing the `_pending/slice10/` segment, so the imports
// below are relative to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// Groundline server (clock frozen at the seed anchor) and Vite on 5174. The
// record is created here, never a seeded one, but the writes change the
// store, so the scenario runs in one worker.
//
// Expected behavior comes from the evaluation-page design (Dialogs from More
// actions: Reopen; Banners: reopened; Record Column: focus keys), the
// evaluation-workflow design (the `adminReopen` row; Counting Rule), the
// work-queues design (My coaching: Completed), the notifications design
// (Type Catalog row `evaluation_reopened`, focus `reopening`) and G244 to
// G246 and G251. G245 and G246 copy is under owner review; the strings are in
// COPY below so the pre-flight can follow a change.
//
// Markers: UI-WORK-TABLE-032 is this area's spec. NOTIF-LINK-003 and
// UI-PAGE-RECORD-027 close at the 10b marker pass once this landing passes
// (G220, G251); UI-PAGE-DIALOG-001 and 004 are B10's and cited for their
// browser half.
//
// Test data only: every reason and comment here is synthetic.
import crypto from 'node:crypto';

import { expect, test } from '@playwright/test';

import { assignedToOps, coachingSubmitted } from './helpers/coaching-fixtures.js';
import { createSubmittedEvaluation } from './helpers/review-fixtures.js';
import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const LIVE_TIMEOUT = 30000;
const VIEWPORT = { width: 1440, height: 900 };
const REOPEN_REASON = 'Reopened to recheck the rating evidence for the scenario.';
const BREACH_EXPLANATION = 'Reopen scenario: the stage passed its deadline during the recheck.';

// G245 and G246 wording (owner review).
const COPY = Object.freeze({
  reopenButton: (id) => `Reopen ${id}`,
  reopenedToast: (id) => `${id} reopened to QAS Rework`,
  countsNow: 'Counts immediately as the new version (administrator reopening)',
  notCounted: 'Not counted until resubmitted and validated again',
  coachingWithdrawn: 'Coaching withdrawn',
  notice: (id) => `${id} reopened to QAS Rework by an Administrator`,
});

test.describe.configure({ mode: 'serial' });

function main(page) {
  return page.getByRole('main');
}

function bell(page) {
  return page.getByRole('banner').getByRole('button', { name: /^Notifications/ });
}

function apiHeaders(user, extra = {}) {
  return { Origin: BASE_URL, 'Content-Type': 'application/json', 'X-Groundline-Expected-User': user.id, ...extra };
}

async function readOf(session, id) {
  const res = await session.page.request.get(`${BASE_URL}/api/evaluations/${id}`, { headers: apiHeaders(session.user) });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data;
}

/** Every closed row of GET /api/evaluations for the session, following nextCursor. */
async function closedIds(session) {
  const ids = [];
  let cursor = null;
  do {
    const params = new URLSearchParams({ status: 'closed', limit: '100', ...(cursor ? { cursor } : {}) });
    const res = await session.page.request.get(`${BASE_URL}/api/evaluations?${params}`, { headers: apiHeaders(session.user) });
    expect(res.status()).toBe(200);
    const body = await res.json();
    ids.push(...body.data.map((row) => row.id));
    cursor = body.meta.nextCursor;
  } while (cursor);
  return ids;
}

async function acceptedAndClosed(lead, id) {
  const current = await readOf(lead, id);
  const res = await lead.page.request.post(`${BASE_URL}/api/evaluations/${id}/actions/acceptCoaching`, {
    headers: apiHeaders(lead.user, { 'Idempotency-Key': crypto.randomUUID() }),
    data: { baseVersion: current.version },
  });
  expect(res.status(), await res.text()).toBe(200);
  const record = (await res.json()).data;
  expect(record.status).toBe('closed');
  return record;
}

async function goToHash(page, hash) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
}

async function openRecord(page, id) {
  await goToHash(page, `#/evaluations/${id}`);
  await expect(main(page).getByRole('heading', { level: 1 })).toContainText(id, { timeout: LIVE_TIMEOUT });
}

function completedGroup(page) {
  return page.locator('#main-content section').filter({ has: page.getByRole('heading', { level: 2, name: 'Completed' }) });
}

function isPost(res, pathname) {
  return res.request().method() === 'POST' && new URL(res.url()).pathname === pathname;
}

/** The breach fields, when the dialog shows them (an overdue stage): the first category and an explanation. */
async function fillBreachIfShown(page, dialog) {
  const category = dialog.getByRole('combobox', { name: /Breach category/i });
  if ((await category.count()) === 0) return false;
  await category.click();
  await page.getByRole('option').first().click();
  await dialog.getByRole('textbox', { name: /^Explanation/i }).fill(BREACH_EXPLANATION);
  const other = dialog.getByRole('textbox', { name: /^Other reason/i });
  if ((await other.count()) > 0) await other.fill(BREACH_EXPLANATION);
  return true;
}

/** Load My Work as a fresh document, open the bell, and follow the item whose text is `text`. */
async function openBellItem(page, text) {
  await page.goto('about:blank');
  await page.goto('/#/work');
  await expect(bell(page)).toHaveAccessibleName(/^Notifications, \d+ unread$/, { timeout: LIVE_TIMEOUT });
  await bell(page).click();
  const item = page.getByRole('dialog').locator('li').filter({ hasText: text }).first();
  await expect(item, `the bell item "${text}"`).toBeVisible({ timeout: LIVE_TIMEOUT });
  await item.locator('a[href]').first().click();
}

// @irreversible: it reopens a seeded closed evaluation, which no later scenario can close again at the frozen clock, so it runs in chromium-last (DATA-SEAM-021).
// @spec UI-WORK-TABLE-032, NOTIF-LINK-003, UI-PAGE-RECORD-027, UI-PAGE-RECORD-045, UI-PAGE-DIALOG-001, UI-PAGE-DIALOG-004
test('the Administrator reopens accepted coaching to QAS Rework through the Reopen dialog: the coach loses the Completed row and the QAS lands on the reopening', { tag: '@irreversible' }, async ({ browser }, testInfo) => {
  test.setTimeout(360_000);
  const qas = await signInAs(browser, 'qas', { viewport: VIEWPORT });
  const lead = await signInAs(browser, 'qa_lead', { viewport: VIEWPORT });
  const ops = await signInAs(browser, 'ops_personnel', { path: '#/evaluations', viewport: VIEWPORT });
  const admin = await signInAs(browser, 'administrator', { viewport: VIEWPORT });
  const sessions = [admin, ops, lead, qas];
  try {
    for (const s of sessions) s.watch.reset();

    // A closed record on the seeded coach's accepted response.
    const created = await createSubmittedEvaluation(qas.page.request);
    const id = created.id;
    await assignedToOps(lead.page.request, id, { opsUserId: ops.user.id });
    await coachingSubmitted(ops.page.request, id);
    const closed = await acceptedAndClosed(lead, id);
    expect(closed.closure.kind).toBe('coaching_accepted');
    expect(closed.coachingResponse.submittedByUserId).toBe(ops.user.id);

    // The coach's My coaching shows it under Completed.
    await ops.page.reload();
    const completedRow = completedGroup(ops.page).getByRole('link', { name: id, exact: true });
    await expect(completedRow).toBeVisible({ timeout: LIVE_TIMEOUT });
    expect(await closedIds(ops)).toContain(id);

    // 1. The Administrator reopens it from More actions.
    const adminPage = admin.page;
    await openRecord(adminPage, id);
    const record = await readOf(admin, id);
    await main(adminPage).getByRole('button', { name: 'More actions' }).click();
    await adminPage.getByRole('menu').getByRole('menuitem', { name: 'Reopen', exact: true }).click();
    const dialog = adminPage.getByRole('alertdialog').filter({ has: adminPage.getByRole('button', { name: COPY.reopenButton(id), exact: true }) });
    await expect(dialog).toBeVisible({ timeout: LIVE_TIMEOUT });

    const toReview = dialog.getByRole('radio', { name: 'QA Lead Review', exact: true });
    const toRework = dialog.getByRole('radio', { name: 'QAS Rework', exact: true });
    await expect(toReview).toBeVisible();
    await expect(toRework).toBeVisible();
    await toReview.check();
    await expect(dialog).toContainText(COPY.countsNow);
    await toRework.check();
    await expect(dialog).toContainText(COPY.notCounted);
    await expect(dialog).not.toContainText(COPY.countsNow);
    // Coaching is listed as withdrawn only while it is open or delivered (G246).
    await expect(dialog).not.toContainText(COPY.coachingWithdrawn);
    // The assigned QAS is active, so no next-owner field (UI-PAGE-DIALOG-003). pre-flight: name
    await expect(dialog.getByRole('combobox', { name: /owner/i })).toHaveCount(0);

    const breach = await fillBreachIfShown(adminPage, dialog);
    await dialog.getByRole('textbox', { name: /reason/i }).fill(REOPEN_REASON);
    await adminPage.screenshot({ path: testInfo.outputPath('reopen-dialog-administrator.png'), fullPage: true });

    const reopened = adminPage.waitForResponse((res) => isPost(res, `/api/evaluations/${id}/actions/adminReopen`));
    await dialog.getByRole('button', { name: COPY.reopenButton(id), exact: true }).click();
    const reopenRes = await reopened;
    expect(reopenRes.status(), await reopenRes.text()).toBe(200);
    const sent = reopenRes.request().postDataJSON();
    expect(sent).toMatchObject({ baseVersion: record.version, destination: 'qas_rework', reason: REOPEN_REASON });
    expect(sent).not.toHaveProperty('nextStageOwnerUserId');
    if (!breach) expect(sent).not.toHaveProperty('breach');
    expect(reopenRes.request().headers()['idempotency-key']).toBeTruthy();
    expect((await reopenRes.json()).data.status).toBe('returned');

    await expect(adminPage.getByRole('alertdialog')).toHaveCount(0);
    await expect(adminPage.getByRole('status').filter({ hasText: COPY.reopenedToast(id) }).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(main(adminPage).getByText(new RegExp(`^Reopened by ${admin.user.name} on .+ to QAS Rework: ${REOPEN_REASON}`))).toBeVisible({
      timeout: LIVE_TIMEOUT,
    });
    await adminPage.screenshot({ path: testInfo.outputPath('reopened-administrator.png'), fullPage: true });

    // 2. The coach's open page drops the Completed row; the server no longer returns it to them.
    await expect(completedRow).toHaveCount(0, { timeout: LIVE_TIMEOUT });
    expect(await closedIds(ops)).not.toContain(id);
    const read = await ops.page.request.get(`${BASE_URL}/api/evaluations/${id}`, { headers: apiHeaders(ops.user) });
    expect(read.status()).toBe(404);

    // 3. The QAS follows the notice to the reopening.
    await openBellItem(qas.page, COPY.notice(id));
    await expect(qas.page).toHaveURL(new RegExp(`#/evaluations/${id}\\?focus=reopening$`), { timeout: LIVE_TIMEOUT });
    // The QAS is in score mode, where the rework banner of the round the reopening opened is the reopening region (UI-PAGE-RECORD-045).
    await expect(qas.page.locator('#rework-reason h2')).toBeFocused({ timeout: LIVE_TIMEOUT });
    await expect(qas.page.locator('#rework-reason h2')).toBeInViewport();
    await expect(qas.page.locator('#rework-reason')).toContainText(REOPEN_REASON);
    await expect(main(qas.page).getByText(new RegExp(`^Reopened by ${admin.user.name} on .+ to QAS Rework`))).toBeVisible();
    await expect(main(qas.page).locator('[data-page-mode="score"]')).toHaveCount(1);
    await expect(main(qas.page)).not.toContainText('This notification is about an earlier step');
    await qas.page.screenshot({ path: testInfo.outputPath('reopening-landing-qas.png'), fullPage: true });

    for (const s of sessions) expect(s.watch.consoleErrors, `${s.account.label} console errors`).toEqual([]);
  } finally {
    for (const s of sessions) await s.context.close();
  }
});
