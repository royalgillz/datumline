// The slice-6 coach, return and accept flow with the Operational Personnel
// user and the QA Lead signed in at once, against the seeded store on port
// 5174 (build slice 6, sub-slice 6c, area C5). This is the HLD's coach,
// return and accept scenario (state diagram: Ops submits coaching, QA Lead
// returns coaching, QA Lead accepts) run through the two role sessions:
//
//   1. The QAS submits a fresh evaluation and the QA Lead assigns it to the
//      seeded Operational Personnel user through the API (decision G146).
//   2. The Operational Personnel user's My Work gains the Coach item live;
//      its link opens the record at focus `coaching`, where the Care
//      Navigator context strip sits above the coaching panel. The user fills
//      the coaching and saves a coaching draft: the request carries the
//      panel's active seconds, the toast reads "{ID} coaching draft saved"
//      and the My Work item becomes Draft in progress. After a reload the
//      panel starts from the saved draft (G135). The user submits the
//      coaching, stays on the record and gets Next in My Work.
//   3. The QA Lead's My Work gains the Verify coaching item live; its link
//      opens the verification panel (no context strip, G141). The QA Lead
//      returns the coaching to Operations with a reason and gets Next in My
//      Work.
//   4. The Operational Personnel user's My Work item reads Revise coaching;
//      the panel shows "Revising attempt 1" (the returned attempt, as the
//      evaluation-page design's Decisions row "Revising attempt number" sets
//      it) with the return reason and the
//      fields copied from the returned attempt. The user revises the notes
//      and resubmits.
//   5. The QA Lead accepts and closes: the record is closed with
//      `coaching_accepted`, the earlier attempt is kept in
//      `coachingHistory` as returned to Operations.
//
// Every send from the coaching and verification panels carries a whole
// `activeSeconds` (active-time capture, omitted only when zero, so each send
// is preceded by input and a short wait), every page is checked for console
// errors, and the screens are after-screenshots.
//
// Staged under tests/_pending/slice6/e2e/; the 6b pre-flight (6c merged into 6b, G152) moves it to
// tests/e2e/ by removing the `_pending/slice6/` segment (G147), so the
// imports below are relative to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// Groundline server (clock frozen at the seed anchor) and Vite on 5174. The
// scenario creates and consumes its own record through
// tests/e2e/helpers/review-fixtures.js and tests/e2e/helpers/coaching-
// fixtures.js; no seeded coaching record is touched.
//
// Expected behavior comes from the HLD (Evaluation lifecycle), the
// evaluation-workflow design (Transition table: saveCoachingDraft,
// submitCoaching, returnCoaching, acceptCoaching; Coaching response:
// "Revising attempt N" and the copied fields; Active-Time Measurement), the
// evaluation-page design (Action Panels: the Coaching and Verification rows;
// Care Navigator context strip; Next in My Work), the work-queues design
// (Sources per role: Coach, Draft in progress, Revise coaching, Verify
// coaching with their focus keys) and decisions G134 to G136, G141 and G146
// in docs/research/slice6/decisions-6.md.
//
// DOM contracts reused from the 6a and 6b staged tests: each panel root
// carries `data-shortcut-region` and holds its h2 ("Coaching for {Care
// Navigator}" or "Verify coaching"); the coaching panel is one form with the
// buttons Submit coaching and Save coaching draft; the verification panel's
// cards are radios named from ACTION_LABELS with the inputs "Comment" and
// "Reason"; the strip is a region named "{Care Navigator}: recent context";
// the post-action slot is `[data-slot="post-action-slot"]`; My Work rows are
// `li[data-work-row]` holding an `a[href]`.
//
// DATA-BUILD-024 closes with this scenario. DATA-BUILD-010 (every slice's
// scenarios) stays open for slice 11 and DATA-BUILD-012 (the switch) is
// partial: this is its coach, return and accept share.
//
// Test data only: the seeded store is synthetic and every note is invented.
import path from 'node:path';

import { expect, test } from '@playwright/test';

import { assignedToOps } from './helpers/coaching-fixtures.js';
import { REPO_ROOT } from './helpers/dev-a11y-style.js';
import { createSubmittedEvaluation } from './helpers/review-fixtures.js';
import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const LIVE_TIMEOUT = 30000;
const VIEWPORT = { width: 1440, height: 900 };
const SHOTS_DIR = path.join(REPO_ROOT, 'docs', 'research', 'slice6', 'screens', '6b', 'after');
const SLOT = '[data-slot="post-action-slot"]';
const NEXT_PROMPT = /Next in My Work:|Nothing else needs you right now\./;
const MAX_ACTIVE_SECONDS = 28800;
const NOTES = 'Walked through the follow-up confirmation with the navigator on two sample calls.';
const CORRECTIVE = 'Confirm the follow-up appointment before closing every outbound call.';
const IMPROVEMENT = 'No missed follow-up confirmations in the next ten audited calls.';
const REVISED_NOTES = 'Second session: replayed the call and practised the confirmation script together.';
const RETURN_REASON = 'The coaching notes do not say how the confirmation will be checked.';
const ACCEPT_COMMENT = 'The revised coaching covers the confirmation step clearly.';

test.describe.configure({ mode: 'serial' });

function main(page) {
  return page.getByRole('main');
}

function panelWithHeading(page, heading) {
  return main(page)
    .locator('[data-shortcut-region]')
    .filter({ has: page.getByRole('heading', { level: 2, name: heading, exact: true }) });
}

function stripOf(page, name) {
  return main(page).getByRole('region', { name: name ? `${name}: recent context` : /: recent context$/ });
}

function isPost(res, pathname) {
  return res.request().method() === 'POST' && new URL(res.url()).pathname === pathname;
}

async function goToHash(page, hash) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
}

async function readOf(session, id) {
  const res = await session.page.request.get(`${BASE_URL}/api/evaluations/${id}`, { headers: { 'X-Groundline-Expected-User': session.user.id } });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data;
}

/** The verb of the session user's My Work item for evaluation `id`, or null when there is none. */
async function myWorkVerbOf(session, id) {
  const res = await session.page.request.post(`${BASE_URL}/api/work-items/queries/myWork`, {
    headers: { Origin: BASE_URL, 'Content-Type': 'application/json', 'X-Groundline-Expected-User': session.user.id },
    data: {},
  });
  expect(res.status(), await res.text()).toBe(200);
  const items = (await res.json()).data.items ?? [];
  return items.find((item) => item.entity?.id === id && !item.waiting)?.verb ?? null;
}

/** On My Work, wait for the row of `id` showing `verbLabel` (live, no reload) and follow its link. */
async function openFromMyWork(page, id, verbLabel, focus) {
  if (!(await page.evaluate(() => window.location.hash)).startsWith('#/work')) await goToHash(page, '#/work');
  await expect(page.locator('#main-content h1')).toHaveText('My Work', { timeout: LIVE_TIMEOUT });
  const row = page.locator('#main-content li[data-work-row]').filter({ hasText: id }).filter({ hasText: verbLabel }).first();
  await expect(row, `My Work shows ${verbLabel} for ${id}`).toBeVisible({ timeout: LIVE_TIMEOUT });
  await row.locator('a[href]').first().click();
  await expect(page).toHaveURL(new RegExp(`#/evaluations/${id}\\?focus=${focus}$`), { timeout: LIVE_TIMEOUT });
}

/** Wait with the page in front after typing, so the panel's counter has whole seconds to send. */
async function letSecondsCount(page) {
  await page.bringToFront();
  await page.waitForTimeout(3000);
}

/** Send by clicking `button`, wait for the action's 200 and return the request body and the returned record. */
async function send(page, button, id, action) {
  const pending = page.waitForResponse((res) => isPost(res, `/api/evaluations/${id}/actions/${action}`));
  await expect(button).toBeEnabled();
  await button.click();
  const res = await pending;
  expect(res.status(), await res.text()).toBe(200);
  expect(res.request().headers()['idempotency-key'], `${action} carries an Idempotency-Key`).toBeTruthy();
  return { body: res.request().postDataJSON(), record: (await res.json()).data };
}

function expectActiveSeconds(body, what) {
  expect(Object.prototype.hasOwnProperty.call(body, 'activeSeconds'), `${what} carries activeSeconds`).toBe(true);
  expect(Number.isInteger(body.activeSeconds), `${what} activeSeconds ${body.activeSeconds}`).toBe(true);
  expect(body.activeSeconds).toBeGreaterThanOrEqual(1);
  expect(body.activeSeconds).toBeLessThanOrEqual(MAX_ACTIVE_SECONDS);
}

/** After a completing send: the page stays on the record and the slot offers Next in My Work (or its empty state). */
async function expectNextInMyWork(page, id) {
  await expect(page.locator(SLOT)).toContainText(NEXT_PROMPT, { timeout: LIVE_TIMEOUT });
  await page.waitForTimeout(1000);
  expect(await page.evaluate(() => window.location.hash), 'the page never moves on its own').toMatch(new RegExp(`^#/evaluations/${id}(\\?|$)`));
}

/** The strip sits above the coaching panel, outside it. */
async function expectStripAbove(page, careNavigatorName, panel) {
  const strip = stripOf(page, careNavigatorName);
  await expect(strip).toBeVisible({ timeout: LIVE_TIMEOUT });
  await expect(panel.getByRole('region', { name: /: recent context$/ })).toHaveCount(0);
  const stripBox = await strip.boundingBox();
  const panelBox = await panel.boundingBox();
  expect(stripBox, 'the strip is laid out').not.toBeNull();
  expect(panelBox, 'the panel is laid out').not.toBeNull();
  expect(stripBox.y + stripBox.height, 'the strip ends above the coaching panel').toBeLessThanOrEqual(panelBox.y + 1);
}

// ---------------------------------------------------------------------------

// @spec DATA-BUILD-024, DATA-BUILD-010, DATA-BUILD-012
test('Operational Personnel save a coaching draft, find it after a reload and submit; the QA Lead returns it; the coach revises attempt 2 and resubmits; the QA Lead accepts and closes', async ({ browser }) => {
  test.setTimeout(420_000);
  const qas = await signInAs(browser, 'qas', { viewport: VIEWPORT });
  const lead = await signInAs(browser, 'qa_lead', { viewport: VIEWPORT });
  const ops = await signInAs(browser, 'ops_personnel', { viewport: VIEWPORT });
  try {
    // The signed-out session checks before sign-in answer 401 by design; watch the flow only.
    lead.watch.reset();
    ops.watch.reset();
    const opsPage = ops.page;
    const leadPage = lead.page;

    // 1. A fresh evaluation assigned to the Operational Personnel user.
    const created = await createSubmittedEvaluation(qas.page.request);
    const id = created.id;
    expect(id).toMatch(/^EV-\d+$/);
    const coachHeading = `Coaching for ${created.careNavigatorName}`;
    await assignedToOps(lead.page.request, id, { opsUserId: ops.user.id });
    expect(await myWorkVerbOf(ops, id)).toBe('coach');

    // 2a. My Work's Coach item opens the coaching panel, with the context strip above it.
    await openFromMyWork(opsPage, id, 'Coach', 'coaching');
    let coaching = panelWithHeading(opsPage, coachHeading);
    await expect(coaching).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expectStripAbove(opsPage, created.careNavigatorName, coaching);
    await expect(coaching.getByText('Revising attempt')).toHaveCount(0);

    // 2b. Fill the coaching and save a draft.
    await coaching.getByRole('textbox', { name: /^Coaching notes/i }).fill(NOTES);
    await coaching.getByRole('textbox', { name: /^Corrective action/i }).fill(CORRECTIVE);
    const delivered = coaching.getByLabel(/^Coaching delivered on/i);
    const today = await delivered.getAttribute('max');
    expect(today, 'the delivered-on input caps the date at today').toMatch(/^\d{4}-\d{2}-\d{2}$/);
    await delivered.fill(today);
    await coaching.getByRole('radiogroup', { name: /^Care Navigator response/i }).getByRole('radio', { name: /^Acknowledged/ }).click();
    await letSecondsCount(opsPage);
    const draft = await send(opsPage, coaching.getByRole('button', { name: 'Save coaching draft', exact: true }), id, 'saveCoachingDraft');
    expect(draft.body).toMatchObject({ notes: NOTES, correctiveAction: CORRECTIVE, coachingDeliveredDate: today });
    expectActiveSeconds(draft.body, 'saveCoachingDraft');
    expect(draft.record.status).toBe('assigned_ops');
    expect(draft.record.coachingResponse?.savedAtIso, 'the draft is saved').toBeTruthy();
    await expect(opsPage.getByText(`${id} coaching draft saved`).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
    expect(await myWorkVerbOf(ops, id)).toBe('coaching_draft_in_progress');

    // 2c. A reload finds the saved draft in the panel (G135).
    await opsPage.reload();
    coaching = panelWithHeading(opsPage, coachHeading);
    await expect(coaching).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(coaching.getByRole('textbox', { name: /^Coaching notes/i })).toHaveValue(NOTES);
    await expect(coaching.getByRole('textbox', { name: /^Corrective action/i })).toHaveValue(CORRECTIVE);
    await expect(coaching.getByLabel(/^Coaching delivered on/i)).toHaveValue(today);
    await opsPage.screenshot({ path: path.join(SHOTS_DIR, 'coach-draft-reloaded-ops_personnel-1440.png'), fullPage: true });

    // 2d. Submit the coaching: Next in My Work, and the page stays.
    await coaching.getByRole('textbox', { name: /^Expected improvement/i }).fill(IMPROVEMENT);
    await letSecondsCount(opsPage);
    const first = await send(opsPage, coaching.getByRole('button', { name: 'Submit coaching', exact: true }), id, 'submitCoaching');
    expect(first.body).toMatchObject({ notes: NOTES, correctiveAction: CORRECTIVE, expectedImprovement: IMPROVEMENT });
    expectActiveSeconds(first.body, 'submitCoaching');
    expect(first.record.status).toBe('coaching_delivered');
    await expect(opsPage.getByText(`${id} coaching submitted`).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expectNextInMyWork(opsPage, id);
    await opsPage.screenshot({ path: path.join(SHOTS_DIR, 'coach-submitted-ops_personnel-1440.png'), fullPage: true });

    // 3. The QA Lead's My Work gains Verify coaching live; the QA Lead returns it to Operations.
    await openFromMyWork(leadPage, id, 'Verify coaching', 'verification');
    let verification = panelWithHeading(leadPage, 'Verify coaching');
    await expect(verification).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(verification).toContainText(NOTES);
    await expect(stripOf(leadPage)).toHaveCount(0);
    await verification.getByRole('radio', { name: /^Return to Operations/ }).click();
    await verification.getByRole('textbox', { name: /^Reason/i }).fill(RETURN_REASON);
    await letSecondsCount(leadPage);
    const returned = await send(leadPage, verification.getByRole('button', { name: 'Return to Operations', exact: true }), id, 'returnCoaching');
    expect(returned.body.reason).toBe(RETURN_REASON);
    expect(returned.body.nextStageOwnerUserId, 'the default owner is eligible, so no next owner is sent').toBeUndefined();
    expectActiveSeconds(returned.body, 'returnCoaching');
    expect(returned.record.status).toBe('assigned_ops');
    await expect(leadPage.getByText(`${id} returned to ${ops.user.name}`).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expectNextInMyWork(leadPage, id);
    await leadPage.screenshot({ path: path.join(SHOTS_DIR, 'verify-returned-qa_lead-1440.png'), fullPage: true });

    // 4. The coach revises attempt 2 from the copied fields and resubmits.
    expect(await myWorkVerbOf(ops, id)).toBe('revise_coaching');
    await openFromMyWork(opsPage, id, 'Revise coaching', 'coaching');
    coaching = panelWithHeading(opsPage, coachHeading);
    await expect(coaching).toBeVisible({ timeout: LIVE_TIMEOUT });
    // {n} is the returned attempt being revised (evaluation-page design, Decisions: "Revising attempt number").
    await expect(coaching).toContainText('Revising attempt 1');
    await expect(coaching).toContainText(RETURN_REASON);
    await expectStripAbove(opsPage, created.careNavigatorName, coaching);
    const notes = coaching.getByRole('textbox', { name: /^Coaching notes/i });
    await expect(notes, 'the notes are copied from the returned attempt').toHaveValue(NOTES);
    await expect(coaching.getByRole('textbox', { name: /^Corrective action/i })).toHaveValue(CORRECTIVE);
    await opsPage.screenshot({ path: path.join(SHOTS_DIR, 'coach-revising-ops_personnel-1440.png'), fullPage: true });
    await notes.fill(REVISED_NOTES);
    await letSecondsCount(opsPage);
    const second = await send(opsPage, coaching.getByRole('button', { name: 'Submit coaching', exact: true }), id, 'submitCoaching');
    expect(second.body).toMatchObject({ notes: REVISED_NOTES, correctiveAction: CORRECTIVE });
    expectActiveSeconds(second.body, 'second submitCoaching');
    expect(second.record.status).toBe('coaching_delivered');
    await expectNextInMyWork(opsPage, id);

    // 5. The QA Lead accepts and closes.
    await openFromMyWork(leadPage, id, 'Verify coaching', 'verification');
    verification = panelWithHeading(leadPage, 'Verify coaching');
    await expect(verification).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(verification).toContainText(REVISED_NOTES);
    await verification.getByRole('radio', { name: /^Accept and close/ }).click();
    await verification.getByRole('textbox', { name: /^Comment/i }).fill(ACCEPT_COMMENT);
    await letSecondsCount(leadPage);
    const accepted = await send(leadPage, verification.getByRole('button', { name: 'Accept and close', exact: true }), id, 'acceptCoaching');
    expectActiveSeconds(accepted.body, 'acceptCoaching');
    expect(accepted.record.status).toBe('closed');
    await expect(leadPage.getByRole('dialog')).toHaveCount(0);
    await expect(leadPage.getByText(`${id} closed, coaching accepted`).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expectNextInMyWork(leadPage, id);
    await leadPage.screenshot({ path: path.join(SHOTS_DIR, 'verify-accepted-qa_lead-1440.png'), fullPage: true });

    // The record: closed with the coaching accepted, the returned attempt kept in the history.
    const closed = await readOf(lead, id);
    expect(closed.status).toBe('closed');
    expect(closed.closure?.kind).toBe('coaching_accepted');
    expect(closed.coachingResponse?.notes).toBe(REVISED_NOTES);
    expect(closed.coachingResponse?.attemptNumber).toBe(2);
    expect(closed.coachingHistory ?? []).toHaveLength(1);
    expect(closed.coachingHistory[0]).toMatchObject({ endedKind: 'returned_to_operations', notes: NOTES });
    expect(await myWorkVerbOf(ops, id), 'nothing is left for the coach on this record').toBeNull();

    expect(ops.watch.consoleErrors, 'Operational Personnel console errors').toEqual([]);
    expect(lead.watch.consoleErrors, 'QA Lead console errors').toEqual([]);
  } finally {
    await ops.context.close();
    await lead.context.close();
    await qas.context.close();
  }
});
