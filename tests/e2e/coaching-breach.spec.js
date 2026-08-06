// Browser scenarios for the breach documentation of the coaching and
// verification panels (build slice 6, sub-slice 6a, area A5), two sessions
// against the seeded store on port 5174:
//   1. the Operational Personnel user opens an overdue assigned_ops record,
//      sees the breach fields under Submit coaching, saves a coaching draft
//      with breach values typed (the draft carries no breach and the values
//      stay, decision G135), then submits coaching with the breach
//      documentation; the QA Lead's read shows the Ops Coaching attempt
//      documented;
//   2. the QA Lead opens an overdue coaching_delivered record, chooses Accept
//      and close, meets the overdue comment rule (at least 10 characters)
//      and the breach fields, and closes it with coaching accepted.
// Every page is checked for console errors; the panels are after-screenshots.
//
// Staged under tests/_pending/slice6/e2e/; the 6a pre-flight moves it
// unchanged to tests/e2e/ (G147), so the imports below are relative to that
// final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// Groundline server (clock frozen at the seed anchor) and Vite on 5174. An
// overdue stage cannot be created at the frozen clock, so these scenarios
// use the seeded overdue records only (open-ops-a to c and open-coached-a
// and b, decision G146), picked at run time from the reader's list by the
// open attempt's live state and the read's `allowedActions` (the entry's
// `requires.breach`), never by a hard-coded ID; the store is reseeded by the
// next Playwright webServer start.
//
// Expected behavior comes from the evaluation-page design (Action Panels
// items 4 and 7, the Coaching and Verification rows), the SLA design (Breach
// Documentation; the stored attempt's `breach` and
// `breachDocumentationStatus`), the evaluation-workflow design (Transition
// table: submitCoaching, acceptCoaching with its comment and breach when
// overdue) and decisions G134, G135 and G146 in
// docs/research/slice6/decisions-6.md.
//
// DOM contracts shared with the 6a unit tests: the coaching panel is the
// element with `data-shortcut-region` holding the h2 "Coaching for {Care
// Navigator name}", with no action cards, the primary button "Submit
// coaching" and the secondary "Save coaching draft"; its inputs are labelled
// "Coaching notes", "Corrective action" and "Coaching delivered on" (a date
// input); the verification panel holds the h2 "Verify coaching", its action
// cards are radios named "Accept and close" and "Return to Operations", the
// comment is "Comment"; the breach fields are the combobox "Breach category"
// and the textbox "Explanation"; the unmet list is
// `[data-slot="unmet-requirements"]`.
//
// Test data only: the seeded store is synthetic.
import path from 'node:path';

import { expect, test } from '@playwright/test';

import { REPO_ROOT } from './helpers/dev-a11y-style.js';
import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const LIVE_TIMEOUT = 30000;
const VIEWPORT = { width: 1280, height: 800 };
const SHOTS_DIR = path.join(REPO_ROOT, 'docs', 'research', 'slice6', 'screens', '6a', 'after');
const NOTES = 'Walked through the verification steps with the navigator on a practice call.';
const CORRECTIVE = 'Confirm caller identity before sharing any appointment details.';
const BREACH_EXPLANATION = 'Coaching sessions were paused during the team offsite week.';
const ACCEPT_COMMENT = 'Coaching verified against two follow-up calls this week.';

test.describe.configure({ mode: 'serial' });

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

/** The first record of `status` in the reader's list whose open attempt is overdue and whose `action` entry passes `accept`. */
async function overdueRecord(session, status, action, accept) {
  const rows = (await listOf(session, status)).filter((row) => /^overdue/.test(row.activeAttempt?.liveState ?? ''));
  for (const row of rows) {
    const candidate = await readOf(session, row.id);
    if (accept(entryOf(candidate, action))) return candidate;
  }
  return null;
}

function isPost(res, pathname) {
  return res.request().method() === 'POST' && new URL(res.url()).pathname === pathname;
}

async function goToHash(page, hash) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
}

function panelWithHeading(page, name) {
  return page
    .getByRole('main')
    .locator('[data-shortcut-region]')
    .filter({ has: page.getByRole('heading', { level: 2, name }) })
    .last();
}

async function isDisabled(button) {
  return (await button.isDisabled()) || (await button.getAttribute('aria-disabled')) === 'true';
}

/** Fill the breach fields with the first category the panel offers. */
async function fillBreach(page, panel) {
  const category = panel.getByRole('combobox', { name: /Breach category/i });
  await expect(category).toBeVisible({ timeout: LIVE_TIMEOUT });
  await category.click();
  await page.getByRole('option').first().click();
  await panel.getByRole('textbox', { name: /^Explanation/i }).fill(BREACH_EXPLANATION);
  const other = panel.getByRole('textbox', { name: /^Other reason/i });
  if ((await other.count()) > 0) await other.fill(BREACH_EXPLANATION);
}

function documentedAttempt(record, stageType) {
  return (record.slaAttempts ?? []).filter((a) => a.stageType === stageType && a.closedAtIso).at(-1) ?? null;
}

// ---------------------------------------------------------------------------

// @spec UI-PAGE-PANEL-009, UI-PAGE-PANEL-019, UI-PAGE-PANEL-038, EVAL-ACTIONS-006, SLA-CLOCK-009
test('the Operational Personnel user saves a coaching draft on an overdue record without breach, then submits coaching with the breach documentation', async ({ browser }) => {
  test.setTimeout(240_000);
  const ops = await signInAs(browser, 'ops_personnel', { viewport: VIEWPORT });
  const lead = await signInAs(browser, 'qa_lead', { viewport: VIEWPORT });
  try {
    ops.watch.reset();
    lead.watch.reset();

    const record = await overdueRecord(ops, 'assigned_ops', 'submitCoaching', (entry) => entry?.requires?.breach === true);
    expect(record, 'the seeded store holds an overdue assigned_ops record of this Operational Personnel user; reseed the e2e store').not.toBeNull();
    const id = record.id;
    expect(entryOf(record, 'saveCoachingDraft')?.requires?.breach ?? false, 'the draft save never needs breach documentation').toBe(false);

    const page = ops.page;
    await goToHash(page, `#/evaluations/${id}`);
    const panel = panelWithHeading(page, /^Coaching for /);
    await expect(panel).toBeVisible({ timeout: LIVE_TIMEOUT });

    // The breach fields show inside the panel at open.
    await expect(panel.getByRole('combobox', { name: /Breach category/i })).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(panel.getByRole('textbox', { name: /^Explanation/i })).toBeVisible();

    // Every coaching field submitCoaching needs; the delivered date is the latest the input allows (today in the record's zone).
    await panel.getByRole('textbox', { name: /^Coaching notes/i }).fill(NOTES);
    await panel.getByRole('textbox', { name: /^Corrective action/i }).fill(CORRECTIVE);
    const delivered = panel.getByLabel(/^Coaching delivered on/i);
    const today = await delivered.getAttribute('max');
    expect(today, 'the delivered-on input caps the date at today').toMatch(/^\d{4}-\d{2}-\d{2}$/);
    await delivered.fill(today);

    const submit = panel.getByRole('button', { name: 'Submit coaching', exact: true });
    const save = panel.getByRole('button', { name: 'Save coaching draft', exact: true });
    expect(await isDisabled(submit), 'breach fields empty').toBe(true);
    await expect(panel.locator('[data-slot="unmet-requirements"]')).toContainText(/Breach category/);
    expect(await isDisabled(save), 'the draft save does not wait for breach').toBe(false);

    // Save coaching draft with breach values typed: no breach in the request, the values stay.
    await fillBreach(page, panel);
    const saved = page.waitForResponse((res) => isPost(res, `/api/evaluations/${id}/actions/saveCoachingDraft`));
    await save.click();
    const saveResponse = await saved;
    expect(saveResponse.status(), await saveResponse.text()).toBe(200);
    expect(Object.hasOwn(saveResponse.request().postDataJSON(), 'breach'), 'saveCoachingDraft carries no breach').toBe(false);
    await expect(panel.getByRole('textbox', { name: /^Explanation/i })).toHaveValue(BREACH_EXPLANATION, { timeout: LIVE_TIMEOUT });
    await page.screenshot({ path: path.join(SHOTS_DIR, 'coaching-breach-ops_personnel-1280.png'), fullPage: true });

    // Submit coaching sends the kept breach documentation.
    await expect(submit).toBeEnabled({ timeout: LIVE_TIMEOUT });
    const submitted = page.waitForResponse((res) => isPost(res, `/api/evaluations/${id}/actions/submitCoaching`));
    await submit.click();
    const submitResponse = await submitted;
    expect(submitResponse.status(), await submitResponse.text()).toBe(200);
    expect((await submitResponse.json()).data.status).toBe('coaching_delivered');
    const body = submitResponse.request().postDataJSON();
    expect(body.notes).toBe(NOTES);
    expect(body.breach?.breachCategoryId).toBeTruthy();
    expect(body.breach?.explanation).toBe(BREACH_EXPLANATION);

    // The stored Ops Coaching attempt carries the documentation.
    const after = await readOf(lead, id);
    const coaching = documentedAttempt(after, 'ops_coaching');
    expect(coaching, 'the closed Ops Coaching attempt').not.toBeNull();
    expect(coaching.breach?.explanation).toBe(BREACH_EXPLANATION);
    expect(coaching.breachDocumentationStatus).toBe('documented');

    expect(ops.watch.consoleErrors, 'Operational Personnel console errors').toEqual([]);
  } finally {
    await ops.context.close();
    await lead.context.close();
  }
});

// @irreversible: it closes a seeded overdue QA Lead Verification, which the frozen clock cannot recreate, so it runs in chromium-last.
// @spec UI-PAGE-PANEL-009, UI-PAGE-PANEL-018, UI-PAGE-PANEL-038, EVAL-ACTIONS-006, SLA-CLOCK-009
test('the QA Lead accepts an overdue coaching_delivered record only with the overdue comment and breach documentation', { tag: '@irreversible' }, async ({ browser }) => {
  test.setTimeout(180_000);
  const lead = await signInAs(browser, 'qa_lead', { viewport: VIEWPORT });
  try {
    lead.watch.reset();

    const record = await overdueRecord(lead, 'coaching_delivered', 'acceptCoaching', (entry) => entry?.requires?.comment === true && entry?.requires?.breach === true);
    expect(record, 'the seeded store holds an overdue coaching_delivered record the QA Lead may accept; reseed the e2e store').not.toBeNull();
    const id = record.id;

    const page = lead.page;
    await goToHash(page, `#/evaluations/${id}`);
    const panel = panelWithHeading(page, 'Verify coaching');
    await expect(panel).toBeVisible({ timeout: LIVE_TIMEOUT });
    await panel.getByRole('radio', { name: /^Accept and close/ }).check();

    // The overdue rule: the comment is required with its 10-character hint, and the breach fields show.
    const comment = panel.getByRole('textbox', { name: /^Comment/ });
    await expect(comment).toBeVisible();
    await expect(panel).toContainText(/at least 10 characters/i);
    await fillBreach(page, panel);
    const accept = panel.getByRole('button', { name: 'Accept and close', exact: true });
    expect(await isDisabled(accept), 'no comment yet on an overdue verification').toBe(true);
    await comment.fill('Too short');
    expect(await isDisabled(accept), 'nine characters').toBe(true);
    await comment.fill(ACCEPT_COMMENT);
    await expect(accept).toBeEnabled();
    await page.screenshot({ path: path.join(SHOTS_DIR, 'verification-breach-qa_lead-1280.png'), fullPage: true });

    const closed = page.waitForResponse((res) => isPost(res, `/api/evaluations/${id}/actions/acceptCoaching`));
    await accept.click();
    const response = await closed;
    expect(response.status(), await response.text()).toBe(200);
    expect((await response.json()).data.status).toBe('closed');
    const body = response.request().postDataJSON();
    expect(body.comment).toBe(ACCEPT_COMMENT);
    expect(body.breach?.breachCategoryId).toBeTruthy();
    expect(body.breach?.explanation).toBe(BREACH_EXPLANATION);

    const after = await readOf(lead, id);
    expect(after.closure).toMatchObject({ kind: 'coaching_accepted', comment: ACCEPT_COMMENT });
    const verification = documentedAttempt(after, 'qa_lead_verification');
    expect(verification?.breach?.explanation).toBe(BREACH_EXPLANATION);
    expect(verification?.breachDocumentationStatus).toBe('documented');
    expect(lead.watch.consoleErrors, 'QA Lead console errors').toEqual([]);
  } finally {
    await lead.context.close();
  }
});
