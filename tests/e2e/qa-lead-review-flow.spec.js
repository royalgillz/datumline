// The slice-5 QA Lead review flow with three role sessions against the seeded
// store on port 5174 (build slice 5, sub-slice 5c, area A7). The QAS submits
// a fresh Critical evaluation through the API (decision G130). The QA Lead
// opens it in review mode, where the Care Navigator context strip sits above
// the review decision panel, and returns it for rework with two return
// reason codes on two targets (the whole evaluation and one rubric); the
// request carries the codes in send order and the panel's active seconds,
// and Next in My Work shows in the post-action slot. The QAS opens the
// returned evaluation, sees the rework banner with the frozen reason labels
// beside their targets, changes the overall comment and resubmits through
// the review step's Resubmission section. The QA Lead's bell rises with
// `evaluation_resubmitted`, which opens the review panel; the Versions tab
// shows version 1 against version 2 with the changed overall comment; the
// QA Lead assigns it to Operations with instructions. The Operational
// Lead's bell rises with the "assigned to Operations" item, which opens the
// record at the decision section holding the instructions. A second test
// closes a seeded overdue submitted evaluation as not escalated under the
// overdue comment rule, with breach documentation. Every page is checked for
// console errors, and the QA Lead and QAS screens are after-screenshots.
//
// Staged under tests/_pending/e2e/; the 5c pre-flight moves it unchanged to
// tests/e2e/, so the imports below are relative to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// Groundline server (clock frozen at the seed anchor) and Vite on 5174. The
// first test creates its own submitted evaluation through
// tests/e2e/helpers/review-fixtures.js (G130). An overdue review cannot be
// created at the frozen clock, so the second test decides on the seeded
// overdue `qa_lead_review` (picked at run time from the QA Lead's submitted
// list by its open attempt's live state and its read's `allowedActions`,
// never by a hard-coded ID); the store is reseeded by the next Playwright
// webServer start.
//
// Expected behavior comes from the evaluation-workflow design (Transition
// table: `returnForRework`, `submit` of a `returned` record,
// `assignToOperations`, `closeNotEscalated` with its comment when overdue
// and breach when overdue; QA Lead Review Decisions: `returnReasonCodes`),
// the evaluation-page design (Page Modes: review mode and its Record,
// Timeline and Versions tabs; Care Navigator context strip heading "{name}:
// recent context"; Action Panels and the Review row; Return reason codes;
// Version Comparison labels "Version {n}: {reason}"; Next in My Work in the
// post-action notice slot; Record Column focus rules with decision G123),
// the scoring-form design (Lifecycle in the Form: the `returned` header and
// rework banner; Pre-Submission Review: the Resubmission section), the
// notifications design (catalog titles "{ID} rework resubmitted: {severity}"
// and "{ID} assigned to Operations"; NOTIF-WF-004 and 010) and decisions
// G99, G120, G123 and G130 in docs/research/slice5/decisions-5.md.
//
// DOM contracts reused from the 5b staged tests: the review panel is the
// element with `data-shortcut-region` holding the h2 "Review decision"; its
// action cards are radios named from ACTION_LABELS; its inputs are labelled
// "Comment", "Reason", "Rework targets", "Assignee" and "Instructions"; the
// "Why is it returned?" group is a role group whose rows are multiple-mode
// comboboxes named by the row label ("Whole evaluation", or the rubric code
// and name); the primary button is named for the action; the effect summary
// begins "Returns {ID} to" or "Assigns {ID} to"; the breach fields are the
// combobox "Breach category" and the textbox "Explanation"; the rework
// banner is element `#rework-reason`; the review step is
// `[data-slot="review-step"]` with the section "Resubmission" and the button
// "Submit for QA Lead review"; the post-action slot is
// `[data-slot="post-action-slot"]`.
//
// DATA-BUILD-010 is partial here. The Insights charts half of DATA-BUILD-023
// (Why work is returned, Ratings changed in review by rubric) is covered by
// tests/e2e/insights-slice5.spec.js.
//
// Test data only: the seeded store is synthetic.
import path from 'node:path';

import { expect, test } from '@playwright/test';

import { REPO_ROOT } from './helpers/dev-a11y-style.js';
import { createSubmittedEvaluation } from './helpers/review-fixtures.js';
import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const LIVE_TIMEOUT = 30000;
const VIEWPORT = { width: 1440, height: 900 };
const SHOTS_DIR = path.join(REPO_ROOT, 'docs', 'research', 'slice5', 'screens', '5c', 'after');
const SLOT = '[data-slot="post-action-slot"]';
const SUBMIT = 'Submit for QA Lead review';
const EARLIER_STEP = 'This notification is about an earlier step';
const NEXT_PROMPT = /Next in My Work:|Nothing else needs you right now\./;
const MAX_ACTIVE_SECONDS = 28800;
const RETURN_REASON = 'The needs assessment rating is not supported by the call recording.';
const RESUBMITTED_COMMENT = 'Rework done: the needs assessment evidence is now cited from the call.';
const INSTRUCTIONS = 'Coach on verifying caller identity before sharing any details.';
const OVERDUE_COMMENT = 'Reviewed late; the call met the standard with no coaching needed.';
const BREACH_EXPLANATION = 'The review queue was short-staffed during the audit week.';

test.describe.configure({ mode: 'serial' });

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const squash = (text) => (text ?? '').replace(/\s+/g, ' ').trim();

function apiHeaders(user) {
  return { 'X-Groundline-Expected-User': user.id };
}

async function readOf(session, id) {
  const res = await session.page.request.get(`${BASE_URL}/api/evaluations/${id}`, { headers: apiHeaders(session.user) });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data;
}

async function listOf(session, status) {
  const res = await session.page.request.get(`${BASE_URL}/api/evaluations?status=${status}&limit=200`, { headers: apiHeaders(session.user) });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data;
}

const entryOf = (record, action) => (record.allowedActions ?? []).find((entry) => (entry?.action ?? entry) === action) ?? null;

function isPost(res, pathname) {
  return res.request().method() === 'POST' && new URL(res.url()).pathname === pathname;
}

async function goToHash(page, hash) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
}

function bell(page) {
  return page.getByRole('banner').getByRole('button', { name: /^Notifications/ });
}

/** The unread count in the bell's accessible name "Notifications, {n} unread". */
async function unreadCountOf(page) {
  const name = (await bell(page).getAttribute('aria-label')) ?? (await bell(page).textContent()) ?? '';
  const match = /^Notifications, (\d+) unread$/.exec(name.trim());
  return match ? Number(match[1]) : null;
}

async function unreadBaseline(page) {
  await expect(bell(page)).toHaveAccessibleName(/^Notifications, \d+ unread$/, { timeout: LIVE_TIMEOUT });
  const count = await unreadCountOf(page);
  expect(count).not.toBeNull();
  return count;
}

/** Open the bell and follow the item whose title matches `title`. */
async function openBellItem(page, title) {
  await bell(page).click();
  const item = page.getByRole('dialog').locator('li').filter({ hasText: title }).first();
  await expect(item).toBeVisible({ timeout: LIVE_TIMEOUT });
  await item.locator('a[href]').first().click();
}

function reviewPanel(page) {
  return page
    .getByRole('main')
    .locator('[data-shortcut-region]')
    .filter({ has: page.getByRole('heading', { level: 2, name: 'Review decision', exact: true }) })
    .last();
}

async function chooseAction(panel, label) {
  await panel.getByRole('radio', { name: new RegExp(`^${escapeRegExp(label)}`) }).check();
}

async function isDisabled(button) {
  return (await button.isDisabled()) || (await button.getAttribute('aria-disabled')) === 'true';
}

/** Choose each option matching one of `names` in a (multiple-mode) combobox, then close its list. */
async function chooseOptions(page, combobox, names) {
  for (const name of names) {
    const option = page.getByRole('option', { name }).first();
    if (!(await option.isVisible().catch(() => false))) await combobox.click();
    await option.click();
  }
  if (await page.getByRole('listbox').first().isVisible().catch(() => false)) await page.keyboard.press('Escape');
}

/** Fill the breach fields when the panel shows them (an overdue stage, decision G120). */
async function fillBreach(page, panel) {
  const category = panel.getByRole('combobox', { name: /Breach category/i });
  await expect(category).toBeVisible({ timeout: LIVE_TIMEOUT });
  await category.click();
  await page.getByRole('option').first().click();
  await panel.getByRole('textbox', { name: /^Explanation/i }).fill(BREACH_EXPLANATION);
  const other = panel.getByRole('textbox', { name: /^Other reason/i });
  if ((await other.count()) > 0) await other.fill(BREACH_EXPLANATION);
}

function expectActiveSeconds(body, what) {
  expect(Number.isInteger(body.activeSeconds), `${what} activeSeconds ${body.activeSeconds}`).toBe(true);
  expect(body.activeSeconds).toBeGreaterThanOrEqual(0);
  expect(body.activeSeconds).toBeLessThanOrEqual(MAX_ACTIVE_SECONDS);
}

// ---------------------------------------------------------------------------

// @spec DATA-BUILD-010, DATA-BUILD-023, NOTIF-WF-004, NOTIF-WF-010, DATA-BUILD-012
test('the QA Lead returns a submitted evaluation with two reason codes on two targets, the QAS resubmits it, the QA Lead reads the version diff and assigns it to Operations, and the Operational Lead is notified', async ({ browser }) => {
  test.setTimeout(360_000);
  const qas = await signInAs(browser, 'qas', { viewport: VIEWPORT });
  const lead = await signInAs(browser, 'qa_lead', { viewport: VIEWPORT });
  const opsLead = await signInAs(browser, 'ops_lead', { viewport: VIEWPORT });
  try {
    // The signed-out session checks before sign-in answer 401 by design; watch the flow only.
    qas.watch.reset();
    lead.watch.reset();
    opsLead.watch.reset();

    const created = await createSubmittedEvaluation(qas.page.request, { severity: 'critical' });
    const id = created.id;
    expect(id).toMatch(/^EV-\d+$/);

    // The QA Lead's read names the program's return reasons and the rubrics to target.
    const submitted = await readOf(lead, id);
    expect(entryOf(submitted, 'returnForRework'), 'the QA Lead may return it').toBeTruthy();
    const options = submitted.returnReasonOptions ?? [];
    expect(options.length, 'the program has two or more active return reasons').toBeGreaterThanOrEqual(2);
    const [wholeReason, rubricReason] = options;
    const rubricCode = Object.keys(submitted.content.results).sort()[0];
    const versionNumber = submitted.currentVersionNumber ?? 1;

    // Review mode: the context strip above the review decision panel.
    const leadPage = lead.page;
    await goToHash(leadPage, `#/evaluations/${id}?focus=decision`);
    const panel = reviewPanel(leadPage);
    await expect(panel).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(
      leadPage.getByRole('main').getByRole('heading', { name: `${created.careNavigatorName}: recent context` }),
      'the Care Navigator context strip',
    ).toBeVisible({ timeout: LIVE_TIMEOUT });

    // Return for rework: reason, one rubric target, a code on the whole evaluation and one on the rubric.
    await chooseAction(panel, 'Return for rework');
    await panel.getByRole('textbox', { name: /^Reason/ }).fill(RETURN_REASON);
    await chooseOptions(leadPage, panel.getByRole('combobox', { name: /^Rework targets/ }), [new RegExp(`^${escapeRegExp(rubricCode)}\\b`)]);
    const group = panel.getByRole('group', { name: 'Why is it returned?' });
    await expect(group).toBeVisible();
    await chooseOptions(leadPage, group.getByRole('combobox', { name: /^Whole evaluation/ }), [new RegExp(`^${escapeRegExp(wholeReason.label)}`)]);
    await chooseOptions(leadPage, group.getByRole('combobox', { name: new RegExp(`^${escapeRegExp(rubricCode)}\\b`) }), [
      new RegExp(`^${escapeRegExp(rubricReason.label)}`),
    ]);
    await expect(panel).toContainText(`Returns ${id} to`);
    await expect(panel).toContainText(wholeReason.label);
    await expect(panel).toContainText(rubricReason.label);
    await leadPage.screenshot({ path: path.join(SHOTS_DIR, 'review-return-qa_lead-1440.png'), fullPage: true });

    const returnButton = panel.getByRole('button', { name: 'Return for rework', exact: true });
    await expect(returnButton).toBeEnabled();
    const returned = leadPage.waitForResponse((res) => isPost(res, `/api/evaluations/${id}/actions/returnForRework`));
    await returnButton.click();
    const returnResponse = await returned;
    expect(returnResponse.status(), await returnResponse.text()).toBe(200);
    expect((await returnResponse.json()).data.status).toBe('returned');
    const returnBody = returnResponse.request().postDataJSON();
    expect(returnBody.returnReasonCodes).toEqual([
      { code: wholeReason.code, target: null },
      { code: rubricReason.code, target: rubricCode },
    ]);
    expect(returnBody.reworkTargets).toEqual([rubricCode]);
    expect(returnResponse.request().headers()['idempotency-key']).toBeTruthy();
    expectActiveSeconds(returnBody, 'returnForRework');
    await expect(leadPage.locator(SLOT)).toContainText(NEXT_PROMPT, { timeout: LIVE_TIMEOUT });

    // The QAS: the returned evaluation in score mode with the rework banner and its frozen labels.
    const qasPage = qas.page;
    await goToHash(qasPage, `#/evaluations/${id}`);
    const qasMain = qasPage.getByRole('main');
    await expect(qasMain.getByText(`Rework of ${id} (version ${versionNumber})`).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
    const banner = qasPage.locator('#rework-reason');
    await expect(banner).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(banner).toContainText(RETURN_REASON);
    await expect(banner).toContainText(wholeReason.label);
    await expect(banner).toContainText('Whole evaluation');
    await expect(banner).toContainText(rubricReason.label);
    await expect(banner).toContainText(rubricCode);
    await qasPage.screenshot({ path: path.join(SHOTS_DIR, 'rework-banner-qas-1440.png'), fullPage: true });

    // The QAS changes the overall comment, saves and resubmits through the Resubmission section.
    await qasMain.getByLabel('Overall comment', { exact: true }).fill(RESUBMITTED_COMMENT);
    const scorePanel = qasPage.getByRole('complementary', { name: 'Score summary' });
    const saved = qasPage.waitForResponse((res) => isPost(res, `/api/evaluations/${id}/actions/update`));
    await scorePanel.getByRole('button', { name: 'Save draft' }).click();
    const saveResponse = await saved;
    expect(saveResponse.status(), await saveResponse.text()).toBe(200);

    const leadUnreadBefore = await unreadBaseline(leadPage);
    await scorePanel.getByRole('button', { name: 'Review and submit' }).click();
    const step = qasPage.locator('[data-slot="review-step"]');
    await expect(step).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(step.getByRole('heading', { name: 'Resubmission' })).toBeVisible({ timeout: LIVE_TIMEOUT });
    const resubmitButton = step.getByRole('button', { name: SUBMIT });
    await expect(resubmitButton).toBeEnabled({ timeout: LIVE_TIMEOUT });
    const resubmitted = qasPage.waitForResponse((res) => isPost(res, `/api/evaluations/${id}/actions/submit`));
    await resubmitButton.click();
    const resubmitResponse = await resubmitted;
    expect(resubmitResponse.status(), await resubmitResponse.text()).toBe(200);
    expect((await resubmitResponse.json()).data.status).toBe('submitted');
    expect(qas.watch.consoleErrors, 'QAS console errors').toEqual([]);

    // The QA Lead: the evaluation_resubmitted item opens the review panel (NOTIF-WF-004).
    await expect.poll(() => unreadCountOf(leadPage), { timeout: LIVE_TIMEOUT }).toBeGreaterThan(leadUnreadBefore);
    await openBellItem(leadPage, new RegExp(`${id} rework resubmitted: Critical`));
    await expect(leadPage).toHaveURL(new RegExp(`#/evaluations/${id}(\\?focus=decision)?$`), { timeout: LIVE_TIMEOUT });
    await expect(panel).toBeVisible({ timeout: LIVE_TIMEOUT });

    // The Versions tab: version n against version n+1 with the changed overall comment.
    const leadMain = leadPage.getByRole('main');
    await leadMain.getByRole('tab', { name: 'Versions' }).click();
    const versions = leadMain.getByRole('tabpanel').filter({ hasText: `Version ${versionNumber + 1}` }).first();
    await expect(versions).toBeVisible({ timeout: LIVE_TIMEOUT });
    const versionsText = squash(await versions.textContent());
    const earlier = versionsText.indexOf(`Version ${versionNumber}:`);
    const later = versionsText.indexOf(`Version ${versionNumber + 1}:`);
    expect(earlier, 'the earlier version label').toBeGreaterThanOrEqual(0);
    expect(later, 'the earlier version first').toBeGreaterThan(earlier);
    expect(created.content.overallComment, 'the submitted overall comment').toBeTruthy();
    await expect(versions).toContainText(created.content.overallComment);
    await expect(versions).toContainText(RESUBMITTED_COMMENT);
    await leadPage.screenshot({ path: path.join(SHOTS_DIR, 'review-versions-qa_lead-1440.png'), fullPage: true });

    // Assign to Operations with instructions (required: the effective severity is Critical).
    const opsUnreadBefore = await unreadBaseline(opsLead.page);
    await chooseAction(panel, 'Assign to Operations');
    const assignee = panel.getByRole('combobox', { name: /^Assignee/ });
    await assignee.click();
    const firstOption = leadPage.getByRole('option').first();
    await expect(firstOption).toBeVisible();
    await firstOption.click();
    const assignButton = panel.getByRole('button', { name: 'Assign to Operations', exact: true });
    expect(await isDisabled(assignButton), 'instructions are required on a Critical evaluation').toBe(true);
    await panel.getByRole('textbox', { name: /^Instructions/ }).fill(INSTRUCTIONS);
    await expect(panel).toContainText(`Assigns ${id} to`);
    await expect(assignButton).toBeEnabled();

    const assigned = leadPage.waitForResponse((res) => isPost(res, `/api/evaluations/${id}/actions/assignToOperations`));
    await assignButton.click();
    const assignResponse = await assigned;
    expect(assignResponse.status(), await assignResponse.text()).toBe(200);
    expect((await assignResponse.json()).data.status).toBe('assigned_ops');
    const assignBody = assignResponse.request().postDataJSON();
    expect(assignBody.assignedOpsUserId).toBeTruthy();
    expect(assignBody.instructions).toBe(INSTRUCTIONS);
    expectActiveSeconds(assignBody, 'assignToOperations');
    await expect(leadPage.locator(SLOT)).toContainText(NEXT_PROMPT, { timeout: LIVE_TIMEOUT });
    await leadPage.screenshot({ path: path.join(SHOTS_DIR, 'review-assigned-qa_lead-1440.png'), fullPage: true });
    expect(lead.watch.consoleErrors, 'QA Lead console errors').toEqual([]);

    // The Operational Lead: the "assigned to Operations" info item lands on the decision section (NOTIF-WF-010, G123).
    const opsPage = opsLead.page;
    await expect.poll(() => unreadCountOf(opsPage), { timeout: LIVE_TIMEOUT }).toBeGreaterThan(opsUnreadBefore);
    await openBellItem(opsPage, new RegExp(`${id} assigned to Operations`));
    await expect(opsPage).toHaveURL(new RegExp(`#/evaluations/${id}(\\?focus=coaching)?$`), { timeout: LIVE_TIMEOUT });
    await expect(opsPage.getByRole('main').getByRole('heading', { level: 1 })).toContainText(id, { timeout: LIVE_TIMEOUT });
    const decision = opsPage.locator('#decision');
    await expect(decision).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(opsPage.locator('#decision h2').first()).toBeFocused({ timeout: LIVE_TIMEOUT });
    await expect(decision).toContainText(INSTRUCTIONS);
    await expect(opsPage.getByText(EARLIER_STEP)).toHaveCount(0);
    expect(opsLead.watch.consoleErrors, 'Operational Lead console errors').toEqual([]);
  } finally {
    await opsLead.context.close();
    await lead.context.close();
    await qas.context.close();
  }
});

// @irreversible: it closes the seed's one overdue QA Lead Review, which the frozen clock cannot recreate, so it runs in chromium-last.
// @spec DATA-BUILD-010, DATA-BUILD-023
test('the QA Lead closes an overdue submitted evaluation as not escalated only with the overdue comment and breach documentation', { tag: '@irreversible' }, async ({ browser }) => {
  test.setTimeout(180_000);
  const lead = await signInAs(browser, 'qa_lead', { viewport: VIEWPORT });
  try {
    lead.watch.reset();

    // The seeded overdue review (an overdue one cannot be created at the frozen clock); prefer a severity
    // below High so the comment is required by the overdue rule alone.
    const overdue = (await listOf(lead, 'submitted')).filter((row) => /^overdue/.test(row.activeAttempt?.liveState ?? ''));
    overdue.sort((a, b) => Number(['high', 'critical'].includes(a.effectiveSeverity)) - Number(['high', 'critical'].includes(b.effectiveSeverity)));
    let record = null;
    for (const row of overdue) {
      const candidate = await readOf(lead, row.id);
      const entry = entryOf(candidate, 'closeNotEscalated');
      if (entry?.requires?.comment && entry?.requires?.breach) {
        record = candidate;
        break;
      }
    }
    expect(record, 'the seeded store holds an overdue submitted evaluation the QA Lead may close; reseed the e2e store').not.toBeNull();
    const id = record.id;

    const page = lead.page;
    await goToHash(page, `#/evaluations/${id}?focus=decision`);
    const panel = reviewPanel(page);
    await expect(panel).toBeVisible({ timeout: LIVE_TIMEOUT });
    await chooseAction(panel, 'Close, not escalated');

    // The overdue rule: the comment is required with its 10-character hint, and the breach fields show.
    const comment = panel.getByRole('textbox', { name: /^Comment/ });
    await expect(comment).toBeVisible();
    await expect(panel).toContainText(/at least 10 characters/i);
    await fillBreach(page, panel);
    const closeButton = panel.getByRole('button', { name: 'Close, not escalated', exact: true });
    expect(await isDisabled(closeButton), 'no comment yet on an overdue review').toBe(true);
    await comment.fill('Too short');
    expect(await isDisabled(closeButton), 'nine characters').toBe(true);
    await comment.fill(OVERDUE_COMMENT);
    await expect(closeButton).toBeEnabled();
    await page.screenshot({ path: path.join(SHOTS_DIR, 'review-close-overdue-qa_lead-1440.png'), fullPage: true });

    const closed = page.waitForResponse((res) => isPost(res, `/api/evaluations/${id}/actions/closeNotEscalated`));
    await closeButton.click();
    const closeResponse = await closed;
    expect(closeResponse.status(), await closeResponse.text()).toBe(200);
    expect((await closeResponse.json()).data.status).toBe('closed');
    const body = closeResponse.request().postDataJSON();
    expect(body.comment).toBe(OVERDUE_COMMENT);
    expect(body.breach?.breachCategoryId).toBeTruthy();
    expect(body.breach?.explanation).toBe(BREACH_EXPLANATION);
    expectActiveSeconds(body, 'closeNotEscalated');
    await expect(page.locator(SLOT)).toContainText(NEXT_PROMPT, { timeout: LIVE_TIMEOUT });

    const after = await readOf(lead, id);
    expect(after.status).toBe('closed');
    expect(after.closure).toMatchObject({ kind: 'not_escalated', comment: OVERDUE_COMMENT });
    expect(lead.watch.consoleErrors, 'QA Lead console errors').toEqual([]);
  } finally {
    await lead.context.close();
  }
});
