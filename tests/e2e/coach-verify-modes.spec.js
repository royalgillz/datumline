// Browser scenario for the evaluation page in `coach` and `verify` mode
// against the seeded store on port 5174 (build slice 6, sub-slice 6a, area
// A2), with the QAS, the QA Lead, the seeded Operational Personnel user and
// the Program Director in sessions of their own. The QAS submits a fresh
// evaluation and the QA Lead assigns it to the Operational Personnel user
// through the API (decision G146). That user opens it: the coaching panel,
// headed "Coaching for {Care Navigator name}", sits right of the Record tab
// as one form with the buttons Submit coaching and Save coaching draft and
// no action cards (G134), and the record keeps the sections its projection
// holds. After the coaching is submitted through the API the QA Lead opens
// it: the verification panel, headed "Verify coaching", sits right of the
// Record tab with the cards Accept and close and Return to Operations, and
// the record shows the same sections as the Program Director's read-mode
// page. The QA Lead then accepts and closes it from the panel: the named
// button sends at once, with no confirmation dialog.
//
// Staged under tests/_pending/slice6/e2e/; the 6a pre-flight moves it to
// tests/e2e/ by removing the `_pending/slice6/` segment (G147), so the
// imports below are relative to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// Groundline server (clock frozen at the seed anchor) and Vite on 5174. The
// scenario creates and consumes its own record through
// tests/e2e/helpers/review-fixtures.js and tests/e2e/helpers/coaching-
// fixtures.js; no seeded coaching record is touched.
//
// Expected behavior comes from the evaluation-page design (Page Modes rows 3
// and 4 and the Record, Timeline and Versions tabs beside an action panel;
// Action Panels items 1, 2 and 7, the Coaching and Verification rows;
// Confirmation policy), the evaluation-workflow design (Transition table:
// assignToOperations, submitCoaching, acceptCoaching) and decisions G134,
// G139 and G146 in docs/research/slice6/decisions-6.md.
//
// DOM contract shared with tests/unit/evaluation/coach-verify-modes.test.jsx
// and ActionPanel-shared-form.test.jsx: each panel root carries
// `data-shortcut-region` and holds its h2; the tabs are a tablist in main;
// action cards are radios named by their action label; the primary button
// is named by the action's label; record regions keep their element IDs.
//
// Partial in 6a: UI-PAGE-PANEL-002 (the pipeline side panel's verification
// heading, 6c); UI-PAGE-MODE-016 is [x] (with 5c's review side-panel half
// and the 5b review-mode test).
//
// Test data only: the seeded store is synthetic.
import { expect, test } from '@playwright/test';

import { assignedToOps, coachingSubmitted } from './helpers/coaching-fixtures.js';
import { createSubmittedEvaluation } from './helpers/review-fixtures.js';
import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const LOAD_TIMEOUT = 30000;
const VIEWPORT = { width: 1440, height: 900 };
const RECORD_SECTION_IDS = ['summary', 'decision', 'rework-reason', 'coaching', 'verification', 'reopening', 'sla'];

function main(page) {
  return page.getByRole('main');
}

function panel(page, heading) {
  // A `has` locator is queried inside each candidate, so it names the heading without the main landmark.
  return main(page).locator('[data-shortcut-region]').filter({ has: page.getByRole('heading', { level: 2, name: heading, exact: true }) });
}

function isPost(res, pathname) {
  return res.request().method() === 'POST' && new URL(res.url()).pathname === pathname;
}

/** Load `#/evaluations/{id}` as a fresh document and wait for its h1. */
async function openRecord(page, id) {
  await page.goto('about:blank');
  await page.goto(`/#/evaluations/${id}`);
  await expect(main(page).getByRole('heading', { level: 1, name: new RegExp(id) })).toBeVisible({ timeout: LOAD_TIMEOUT });
}

/** The full read of one evaluation as the session's user. */
async function readOf(session, id) {
  const res = await session.page.request.get(`${BASE_URL}/api/evaluations/${id}`, { headers: { 'X-Groundline-Expected-User': session.user.id } });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data;
}

/** The record section IDs present on the page. */
async function sectionsOf(page) {
  const present = [];
  for (const id of RECORD_SECTION_IDS) if ((await page.locator(`#${id}`).count()) > 0) present.push(id);
  return present;
}

/** The panel sits right of the left column's tabs, and the Record tab shows the record. */
async function expectRecordLeftPanelRight(page, panelLocator) {
  const tabs = main(page).getByRole('tablist').getByRole('tab');
  await expect(tabs).toHaveText(['Record', 'Timeline', 'Versions']);
  await expect(main(page).getByRole('tablist').getByRole('tab', { name: 'Record', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#summary')).toBeVisible();
  const tabsBox = await main(page).getByRole('tablist').boundingBox();
  const panelBox = await panelLocator.boundingBox();
  expect(tabsBox, 'the tabs are laid out').not.toBeNull();
  expect(panelBox, 'the panel is laid out').not.toBeNull();
  expect(panelBox.x, 'the panel is right of the record').toBeGreaterThan(tabsBox.x + tabsBox.width / 2);
  expect(await panelLocator.locator('#summary').count(), 'the record is outside the panel').toBe(0);
}

// @spec UI-PAGE-MODE-013, UI-PAGE-MODE-012, UI-PAGE-PANEL-002, UI-PAGE-PANEL-030, UI-PAGE-MODE-016, UI-PAGE-CONFIRM-001
test('Operational Personnel coach in coach mode, then the QA Lead verifies in verify mode and accepts with no confirmation dialog', async ({ browser }) => {
  test.setTimeout(240_000);
  const qas = await signInAs(browser, 'qas');
  const lead = await signInAs(browser, 'qa_lead', { viewport: VIEWPORT });
  const ops = await signInAs(browser, 'ops_personnel', { viewport: VIEWPORT });
  const director = await signInAs(browser, 'program_director', { viewport: VIEWPORT });
  try {
    const created = await createSubmittedEvaluation(qas.page.request);
    const id = created.id;
    await assignedToOps(lead.page.request, id, { opsUserId: ops.user.id });
    ops.watch.reset();
    lead.watch.reset();

    // Coach mode: the coaching panel beside the Record tab, one form with two buttons.
    const coachHeading = `Coaching for ${created.careNavigatorName}`;
    await openRecord(ops.page, id);
    const coaching = panel(ops.page, coachHeading);
    await expect(coaching).toBeVisible({ timeout: LOAD_TIMEOUT });
    await expect(coaching.getByRole('heading').first()).toHaveText(coachHeading);
    await expectRecordLeftPanelRight(ops.page, coaching);
    await expect(coaching.getByRole('button', { name: 'Submit coaching', exact: true })).toBeVisible();
    await expect(coaching.getByRole('button', { name: 'Save coaching draft', exact: true })).toBeVisible();
    await expect(coaching.getByRole('radiogroup', { name: 'Action', exact: true })).toHaveCount(0);
    await expect(panel(ops.page, 'Verify coaching')).toHaveCount(0);

    // The sections the Operational Personnel projection holds are on the page beside the panel.
    const opsRead = await readOf(ops, id);
    const coachSections = await sectionsOf(ops.page);
    expect(coachSections).toContain('summary');
    if ((opsRead.reviewDecisions ?? []).length > 0) expect(coachSections, 'the assignment decision').toContain('decision');
    if ((opsRead.slaAttempts ?? []).length > 0) expect(coachSections, 'the SLA attempts').toContain('sla');
    expect(ops.watch.consoleErrors, 'Operational Personnel console errors').toEqual([]);

    // Verify mode: the verification panel beside the Record tab, with its two cards.
    await coachingSubmitted(ops.page.request, id);
    await openRecord(lead.page, id);
    const verification = panel(lead.page, 'Verify coaching');
    await expect(verification).toBeVisible({ timeout: LOAD_TIMEOUT });
    await expect(verification.getByRole('heading').first()).toHaveText('Verify coaching');
    await expectRecordLeftPanelRight(lead.page, verification);
    await expect(verification.getByRole('radio', { name: /^Accept and close/ })).toBeVisible();
    await expect(verification.getByRole('radio', { name: /^Return to Operations/ })).toBeVisible();
    await expect(panel(lead.page, coachHeading)).toHaveCount(0);

    // The same record sections as a read-mode reader of the same projection rows.
    const leadSections = await sectionsOf(lead.page);
    expect(leadSections).toEqual(expect.arrayContaining(['summary', 'decision', 'coaching', 'sla']));
    await openRecord(director.page, id);
    await expect(main(director.page).locator('#summary')).toBeVisible({ timeout: LOAD_TIMEOUT });
    await expect(panel(director.page, 'Verify coaching')).toHaveCount(0);
    expect(await sectionsOf(director.page)).toEqual(leadSections);

    // Accept and close sends on the named button at once.
    await verification.getByRole('radio', { name: /^Accept and close/ }).click();
    const accepted = lead.page.waitForResponse((res) => isPost(res, `/api/evaluations/${id}/actions/acceptCoaching`));
    await verification.getByRole('button', { name: 'Accept and close', exact: true }).click();
    await expect(lead.page.getByRole('dialog')).toHaveCount(0);
    await expect(lead.page.getByRole('alertdialog')).toHaveCount(0);
    const res = await accepted;
    expect(res.status(), await res.text()).toBe(200);
    expect((await res.json()).data.status).toBe('closed');
    await expect(lead.page.getByRole('dialog')).toHaveCount(0);
    expect(lead.watch.consoleErrors, 'QA Lead console errors').toEqual([]);
  } finally {
    await director.context.close();
    await ops.context.close();
    await lead.context.close();
    await qas.context.close();
  }
});
