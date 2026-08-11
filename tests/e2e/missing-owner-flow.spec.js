// The missing-owner story and the next-owner branches in the browser against
// the seeded store on port 5174 (build slice 10, sub-slice 10b, area B14;
// decisions G93, G125, G150, G160, G161 and G243). G161 moved the browser
// story (Unassigned, then Reassign, with the notices) to slice 10, and G93,
// G125 and G150 left the Playwright scenarios of the Restore, Return for
// rework and Return to Operations next-owner fields for the slice that can
// deactivate a user. G243 keeps the browser story independent of the seed:
// the Administrator deactivates fixture users this test creates
// (helpers/admin-users.js), never a seeded account.
//
// Setup, through the API: a fixture QAS and a fixture Operational Personnel
// user in HAVEN, each signed in with a password of their own. The fixture
// QAS saves draft A and draft B and submits evaluation C; the Administrator
// deletes draft B. The seeded QAS submits D and E; the QA Lead assigns both
// to the fixture coach, who submits coaching on E. Before the deactivations a
// second QA Lead tab opens E's verification panel with its live stream cut,
// so its record and directory stay as they were (the stale client of
// UI-PAGE-ERR-015). Then the Administrator deactivates both fixture users,
// confirming their open work (A, D), and runs `sla.scan` (Run now's
// request), which opens the missing-owner episodes.
//
//   1. Assign owner. The QA Lead's open My Work gains, without a reload, the
//      "Assign owner" rows of A and D with the stage owner "Unassigned"
//      (UI-WORK-SOURCE-007, ROW-004, SYNC-002, SYNC-010), and the bell holds
//      "Needs an owner: {D} Ops Coaching", which lands on `?focus=sla`.
//   2. Unassigned lane. `#/pipeline?lanes=owner` shows D's card in the lane
//      labelled "Unassigned" (UI-WORK-LANE-004).
//   3. Reassign. On D the SLA section names the reason "User inactive" from
//      MISSING_OWNER_REASON_LABELS (UI-DS-LABEL-026); More actions offers
//      Reassign stage owner while the owner is invalid (SLA-UI-005); the
//      dialog lists the eligible owners (the seeded coach, never the
//      inactive one) and a reason (UI-PAGE-DIALOG-010, SLA-UI-006). On draft
//      A, read through the draft summary projection, the header shows the
//      stage owner and SlaChip and offers the same Reassign
//      (UI-PAGE-HEADER-020). Both Assign owner rows then leave My Work.
//   4. Return for rework (G125). On C the review panel shows the next-owner
//      Combobox, the default owner being inactive (UI-PAGE-PANEL-015,
//      SLA-UI-017), and the return names the seeded QAS.
//   5. Return to Operations (G150) from the stale tab. The send without a
//      next owner answers 422 DEFAULT_OWNER_INELIGIBLE; the panel shows the
//      next-owner field with the server's message (UI-PAGE-ERR-015); the
//      second send names the seeded coach.
//   6. Restore (G93). On B the Administrator's Restore dialog shows the
//      next-owner Combobox of eligible QAS (UI-PAGE-DIALOG-014) and the
//      restore names the seeded QAS.
//
// Staged under tests/_pending/slice10/e2e/; the 10b pre-flight moves it to
// tests/e2e/ by removing the `_pending/slice10/` segment, so the imports
// below are relative to that final place.
//
// Store sharing. Every record here is created by the test; the fixture users
// stay inactive afterwards, and every stage they held ends with a seeded
// owner. Running `sla.scan` at the frozen anchor sends only what the ledger
// has not sent (NOTIF deduplication), so the seeded counts other spec files
// assert are unchanged unless they run at the same time as this file;
// pre-flight: run it where no other spec file counts bell items at the same
// moment, as for master-data-flow.spec.js.
//
// Markers: UI-PAGE-HEADER-020, UI-DS-LABEL-026, SLA-UI-005, UI-PAGE-DIALOG-010
// (slice 7 plan), UI-PAGE-PANEL-015, ERR-015, SLA-UI-006, 017 and
// EVAL-ACTIONS-013 close at the 10b marker pass when their slice-10 half
// passes here (G220). UI-WORK-SOURCE-007, ROW-004, LANE-004, SYNC-002, SYNC-010
// and UI-PAGE-DIALOG-014 are [x] and cited for their browser proof.
// Locators the pre-flight may name differently are marked "pre-flight: name".
//
// Test data only: every name, reason and MRN here is synthetic.
import crypto from 'node:crypto';

import { expect, test } from '@playwright/test';

import { createFixtureUser, deactivatedUser, signInFixtureUser } from './helpers/admin-users.js';
import { assignedToOps, coachingSubmitted } from './helpers/coaching-fixtures.js';
import { createSubmittedEvaluation } from './helpers/review-fixtures.js';
import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const LIVE_TIMEOUT = 30000;
const VIEWPORT = { width: 1440, height: 900 };
const RUN = Date.now().toString(36).toUpperCase();
const INACTIVE_LABEL = 'User inactive';
const UNASSIGNED = 'Unassigned';
const REASSIGN_REASON = 'The owner left the team; moving the stage to an active colleague.';
const RETURN_REASON = 'Ratings need evidence from the call before this can be decided.';
const COACHING_RETURN_REASON = 'Name the checklist step the navigator will add to the follow-up call.';
const DELETE_REASON = 'Missing-owner scenario: deleted before the owner left.';

test.describe.configure({ mode: 'serial' });

// ---------------------------------------------------------------------------
// API helpers (each call carries the session's cookies through page.request)

function apiHeaders(user, extra = {}) {
  return { Origin: BASE_URL, 'Content-Type': 'application/json', 'X-Groundline-Expected-User': user.id, ...extra };
}

async function readOf(session, id) {
  const res = await session.page.request.get(`${BASE_URL}/api/evaluations/${id}`, { headers: apiHeaders(session.user) });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data;
}

async function act(session, id, action, body) {
  const res = await session.page.request.post(`${BASE_URL}/api/evaluations/${id}/actions/${action}`, {
    headers: apiHeaders(session.user, { 'Idempotency-Key': crypto.randomUUID() }),
    data: body,
  });
  expect(res.status(), `${action} ${id}: ${await res.text()}`).toBe(200);
  return (await res.json()).data;
}

let draftSequence = 0;

/** A draft in HAVEN saved by the session's own QAS. */
async function savedDraft(session) {
  const config = await session.page.request.post(`${BASE_URL}/api/programs/queries/draftConfig`, { headers: apiHeaders(session.user), data: { programCode: 'HAVEN' } });
  expect(config.status(), await config.text()).toBe(200);
  const cfg = (await config.json()).data;
  draftSequence += 1;
  const res = await session.page.request.post(`${BASE_URL}/api/evaluations`, {
    headers: apiHeaders(session.user, { 'Idempotency-Key': crypto.randomUUID() }),
    data: {
      programCode: 'HAVEN',
      configRevision: cfg.configRevision,
      content: {
        careNavigatorId: cfg.careNavigators[0].careNavigatorId,
        mrn: `TST-OWN-${RUN}-${draftSequence}`,
        encounterTypeId: cfg.encounterTypes[0].encounterTypeId,
        encounterLocal: '2026-10-07T10:40',
        results: {},
        flags: {},
      },
    },
  });
  expect(res.status(), await res.text()).toBe(201);
  const record = (await res.json()).data;
  expect(record.status).toBe('draft');
  expect(record.activeAttempt?.stageType, 'the draft has its open QAS Submission attempt').toBe('qas_submission');
  return record;
}

async function runJob(admin, jobName) {
  const res = await admin.page.request.post(`${BASE_URL}/api/jobs/${jobName}/actions/run`, {
    headers: apiHeaders(admin.user, { 'Idempotency-Key': crypto.randomUUID() }),
    data: {},
  });
  expect(res.status(), await res.text()).toBe(200);
}

// ---------------------------------------------------------------------------
// Page helpers

function main(page) {
  return page.getByRole('main');
}

function bell(page) {
  return page.getByRole('banner').getByRole('button', { name: /^Notifications/ });
}

async function goToHash(page, hash) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
}

function isPost(res, pathname) {
  return res.request().method() === 'POST' && new URL(res.url()).pathname === pathname;
}

/** The innermost My Work row (li holding a link) whose text names `id`. */
function workRow(page, id) {
  return page.locator('#main-content li').filter({ has: page.locator('a[href]') }).filter({ hasText: id }).last();
}

function panelOf(page, heading) {
  return main(page)
    .locator('[data-shortcut-region]')
    .filter({ has: page.getByRole('heading', { level: 2, name: heading, exact: true }) })
    .last();
}

function dialogWithButton(page, name) {
  return page
    .locator('[role="dialog"], [role="alertdialog"]')
    .filter({ has: page.getByRole('button', { name, exact: true }) })
    .last();
}

// The next-owner Combobox of UI-PAGE-PANEL-015, DIALOG-003 and DIALOG-014: "New assigned QAS",
// "New assigned Operational Personnel" (evaluation-page design, Action Panels and Dialogs).
function nextOwnerField(scope) {
  return scope.getByRole('combobox', { name: /^New (assigned|owner)/ });
}

/** Open a combobox and return its option texts, then choose the one starting with `name`. */
async function chooseOwner(page, combobox, name, { notOffered = [] } = {}) {
  await combobox.click();
  const options = page.getByRole('option');
  await expect(options.first()).toBeVisible();
  const texts = (await options.allTextContents()).map((t) => t.trim());
  expect(texts.some((t) => t.startsWith(name)), `${name} is offered in ${texts.join(' | ')}`).toBe(true);
  for (const other of notOffered) expect(texts.some((t) => t.startsWith(other)), `${other} is not offered`).toBe(false);
  await page.getByRole('option', { name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) }).first().click();
  return texts;
}

/** Reassign stage owner from the page's More actions to `owner`, checking the eligible list. */
async function reassignFromPage(lead, id, owner, inactiveName) {
  const page = lead.page;
  await main(page).getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menu').getByRole('menuitem', { name: 'Reassign stage owner' }).click();
  const dialog = dialogWithButton(page, 'Reassign');
  await expect(dialog).toBeVisible({ timeout: LIVE_TIMEOUT });
  await expect(dialog).toContainText(/The deadline stays /);
  await chooseOwner(page, dialog.getByRole('combobox').first(), owner.name, { notOffered: [inactiveName] });
  await dialog.getByRole('textbox', { name: /reason/i }).fill(REASSIGN_REASON);
  const sent = page.waitForResponse((res) => isPost(res, `/api/evaluations/${id}/actions/reassignSlaOwner`));
  await dialog.getByRole('button', { name: 'Reassign', exact: true }).click();
  const res = await sent;
  expect(res.status(), await res.text()).toBe(200);
  expect(res.request().postDataJSON()).toMatchObject({ newOwner: { ownerKind: 'user', ownerUserId: owner.id }, reason: REASSIGN_REASON });
  const record = (await res.json()).data;
  expect(record.activeAttempt.currentOwner).toMatchObject({ ownerKind: 'user', ownerUserId: owner.id });
  return record;
}

// @irreversible: it deactivates users of its own and reassigns seeded stages away from them, so it runs in chromium-last (DATA-SEAM-021).
// @spec UI-PAGE-HEADER-020, UI-DS-LABEL-026, SLA-UI-005, UI-PAGE-DIALOG-010, UI-PAGE-PANEL-015, UI-PAGE-ERR-015, SLA-UI-006, SLA-UI-017, EVAL-ACTIONS-013, UI-PAGE-DIALOG-014, UI-WORK-SOURCE-007, UI-WORK-ROW-004, UI-WORK-LANE-004, UI-WORK-SYNC-002, UI-WORK-SYNC-010
test('deactivated fixture owners show as Unassigned with Assign owner to the QA Lead, who reassigns them, and the Return for rework, Return to Operations and Restore next-owner fields name an active owner', { tag: '@irreversible' }, async ({ browser }, testInfo) => {
  test.setTimeout(600_000);
  const admin = await signInAs(browser, 'administrator', { viewport: VIEWPORT });
  const lead = await signInAs(browser, 'qa_lead', { viewport: VIEWPORT });
  const qas = await signInAs(browser, 'qas', { viewport: VIEWPORT });
  const ops = await signInAs(browser, 'ops_personnel', { viewport: VIEWPORT });
  const opened = [admin, lead, qas, ops];
  try {
    // --- Setup: two fixture owners with work of their own.
    const fixQasUser = await createFixtureUser(admin.page, { role: 'qas', programCodes: ['HAVEN'] });
    const fixOpsUser = await createFixtureUser(admin.page, { role: 'ops_personnel', programCodes: ['HAVEN'] });
    const fixQas = await signInFixtureUser(browser, admin.page, fixQasUser, { viewport: VIEWPORT });
    opened.push(fixQas);
    const fixOps = await signInFixtureUser(browser, admin.page, fixOpsUser, { viewport: VIEWPORT });
    opened.push(fixOps);

    const draftA = await savedDraft(fixQas);
    const draftB = await savedDraft(fixQas);
    await act(admin, draftB.id, 'deleteDraft', { baseVersion: (await readOf(admin, draftB.id)).version, reason: DELETE_REASON });
    const submittedC = await createSubmittedEvaluation(fixQas.page.request);
    const coachingD = await createSubmittedEvaluation(qas.page.request);
    await assignedToOps(lead.page.request, coachingD.id, { opsUserId: fixOpsUser.id });
    const deliveredE = await createSubmittedEvaluation(qas.page.request);
    await assignedToOps(lead.page.request, deliveredE.id, { opsUserId: fixOpsUser.id });
    await coachingSubmitted(fixOps.page.request, deliveredE.id);
    const [A, B, C, D, E] = [draftA.id, draftB.id, submittedC.id, coachingD.id, deliveredE.id];

    // A stale QA Lead tab: E's verification panel loaded now, with the live stream cut.
    const stale = await lead.context.newPage();
    await stale.route(
      (url) => url.pathname === '/api/events',
      (route) => route.abort(),
    );
    await stale.goto(`/#/evaluations/${E}?focus=verification`);
    const staleVerify = panelOf(stale, 'Verify coaching');
    await expect(staleVerify).toBeVisible({ timeout: LIVE_TIMEOUT });

    // The QA Lead's My Work, open before the deactivations.
    await goToHash(lead.page, '#/work');
    await expect(main(lead.page).getByRole('heading', { level: 1 })).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(workRow(lead.page, A)).toHaveCount(0);
    await expect(workRow(lead.page, D)).toHaveCount(0);
    for (const s of opened) s.watch.reset();

    // --- The deactivations, then the scan Run now sends.
    const qasOff = await deactivatedUser(admin.page, fixQasUser.id);
    // C awaits review in the QA Lead pool, so only the live draft is the fixture QAS's open work.
    expect(qasOff.openWork.map((item) => item.id)).toContain(A);
    expect(qasOff.openWork.map((item) => item.id)).not.toContain(C);
    const opsOff = await deactivatedUser(admin.page, fixOpsUser.id);
    expect(opsOff.openWork.map((item) => item.id)).toContain(D);
    await runJob(admin, 'sla.scan');

    // 1. Assign owner rows arrive without a reload, with the owner Unassigned.
    await test.step('Assign owner on My Work and the Needs an owner notice', async () => {
      for (const id of [A, D]) {
        const row = workRow(lead.page, id);
        await expect(row, `the Assign owner row of ${id}`).toBeVisible({ timeout: LIVE_TIMEOUT });
        await expect(row).toContainText('Assign owner');
        await expect(row).toContainText(UNASSIGNED);
        await expect(row.locator(`a[href*="${id}"]`).first()).toHaveAttribute('href', new RegExp(`#/evaluations/${id}\\?focus=sla$`));
      }
      await lead.page.screenshot({ path: testInfo.outputPath('my-work-assign-owner-qa_lead.png'), fullPage: true });

      await expect(bell(lead.page)).toHaveAccessibleName(/^Notifications, \d+ unread$/, { timeout: LIVE_TIMEOUT });
      await bell(lead.page).click();
      const item = lead.page.getByRole('dialog').locator('li').filter({ hasText: `Needs an owner: ${D} Ops Coaching` }).first();
      await expect(item).toBeVisible({ timeout: LIVE_TIMEOUT });
      await item.locator('a[href]').first().click();
      await expect(lead.page).toHaveURL(new RegExp(`#/evaluations/${D}\\?focus=sla$`), { timeout: LIVE_TIMEOUT });
      await expect(lead.page.locator('#sla h2')).toBeFocused({ timeout: LIVE_TIMEOUT });
      await expect(lead.page.locator('#sla')).toContainText(INACTIVE_LABEL);
    });

    // 2. The Unassigned lane on the board.
    await test.step('the Unassigned lane', async () => {
      await goToHash(lead.page, '#/pipeline?lanes=owner');
      const lane = main(lead.page).locator(`[data-slot="board-lane"][aria-label="${UNASSIGNED}"]`);
      await expect(lane).toBeVisible({ timeout: LIVE_TIMEOUT });
      // The lane header reads the lane name, then its card count (work-queues design, Decisions "Lane header content").
      await expect(lane.getByRole('heading', { level: 3 })).toHaveText(new RegExp(`^${UNASSIGNED}(\\s|$)`));
      await expect(lane.locator(`[data-slot="board-card"][data-evaluation-id="${D}"]`)).toBeVisible({ timeout: LIVE_TIMEOUT });
      await lead.page.screenshot({ path: testInfo.outputPath('pipeline-unassigned-lane-qa_lead.png'), fullPage: true });
    });

    // 3. Reassign D (Ops Coaching) and draft A (QAS Submission) from the page.
    await test.step('Reassign stage owner on D and on draft A', async () => {
      await goToHash(lead.page, `#/evaluations/${D}?focus=sla`);
      await expect(lead.page.locator('#sla')).toContainText(INACTIVE_LABEL, { timeout: LIVE_TIMEOUT });
      await reassignFromPage(lead, D, ops.user, fixOpsUser.name);
      await expect(lead.page.locator('#sla')).not.toContainText(INACTIVE_LABEL, { timeout: LIVE_TIMEOUT });

      await goToHash(lead.page, `#/evaluations/${A}`);
      const header = main(lead.page).locator('[data-slot="page-header"]').first();
      await expect(main(lead.page).getByRole('heading', { level: 1 })).toContainText(A, { timeout: LIVE_TIMEOUT });
      // The draft summary projection: stage owner and SlaChip in the header.
      await expect(header).toContainText(UNASSIGNED);
      await expect(header.locator('[data-slot="sla-chip"]')).toBeVisible();
      await expect(main(lead.page).locator('[data-page-mode="score"]')).toHaveCount(0);
      await reassignFromPage(lead, A, qas.user, fixQasUser.name);
      await expect(header).toContainText(qas.user.name, { timeout: LIVE_TIMEOUT });

      // Both Assign owner rows leave My Work.
      await goToHash(lead.page, '#/work');
      await expect(workRow(lead.page, A).filter({ hasText: 'Assign owner' })).toHaveCount(0, { timeout: LIVE_TIMEOUT });
      await expect(workRow(lead.page, D).filter({ hasText: 'Assign owner' })).toHaveCount(0, { timeout: LIVE_TIMEOUT });
    });

    // 4. Return for rework on C names a next owner (G125).
    await test.step('Return for rework with the next-owner field', async () => {
      const record = await readOf(lead, C);
      const entry = record.allowedActions.find((a) => (a?.action ?? a) === 'returnForRework');
      expect(entry?.requires?.nextStageOwner, 'the default owner (the assigned QAS) is inactive').toBe(true);
      const reason = record.returnReasonOptions[0];
      await goToHash(lead.page, `#/evaluations/${C}?focus=decision`);
      const panel = panelOf(lead.page, 'Review decision');
      await expect(panel).toBeVisible({ timeout: LIVE_TIMEOUT });
      await panel.getByRole('radio', { name: /^Return for rework/ }).check();
      await panel.getByRole('textbox', { name: /^Reason/ }).fill(RETURN_REASON);
      const group = panel.getByRole('group', { name: 'Why is it returned?' });
      await group.getByRole('combobox', { name: /^Whole evaluation/ }).click();
      await lead.page.getByRole('option', { name: new RegExp(`^${reason.label}`) }).first().click();
      if (await lead.page.getByRole('listbox').first().isVisible().catch(() => false)) await lead.page.keyboard.press('Escape');
      await expect(nextOwnerField(panel)).toBeVisible();
      await chooseOwner(lead.page, nextOwnerField(panel), qas.user.name, { notOffered: [fixQasUser.name] });
      const sent = lead.page.waitForResponse((res) => isPost(res, `/api/evaluations/${C}/actions/returnForRework`));
      await panel.getByRole('button', { name: 'Return for rework', exact: true }).click();
      const res = await sent;
      expect(res.status(), await res.text()).toBe(200);
      expect(res.request().postDataJSON().nextStageOwnerUserId).toBe(qas.user.id);
      const returned = (await res.json()).data;
      expect(returned.status).toBe('returned');
      expect(returned.activeAttempt.currentOwner.ownerUserId).toBe(qas.user.id);
    });

    // 5. Return to Operations from the stale tab: 422, then the field with the server's message.
    await test.step('Return to Operations from a stale client', async () => {
      await expect(nextOwnerField(staleVerify)).toHaveCount(0);
      await staleVerify.getByRole('radio', { name: /^Return to Operations/ }).click();
      await staleVerify.getByRole('textbox', { name: /^Reason/ }).fill(COACHING_RETURN_REASON);
      await expect(nextOwnerField(staleVerify), 'the stale client still sees an eligible default owner').toHaveCount(0);
      const first = stale.waitForResponse((res) => isPost(res, `/api/evaluations/${E}/actions/returnCoaching`));
      await staleVerify.getByRole('button', { name: 'Return to Operations', exact: true }).click();
      const refused = await first;
      expect(refused.status()).toBe(422);
      const error = (await refused.json()).error;
      expect(error.code).toBe('DEFAULT_OWNER_INELIGIBLE');
      expect(refused.request().postDataJSON()).not.toHaveProperty('nextStageOwnerUserId');
      await expect(nextOwnerField(staleVerify)).toBeVisible({ timeout: LIVE_TIMEOUT });
      await expect(staleVerify).toContainText(error.fields.nextStageOwnerUserId);
      // The typed reason is kept.
      await expect(staleVerify.getByRole('textbox', { name: /^Reason/ })).toHaveValue(COACHING_RETURN_REASON);
      await stale.screenshot({ path: testInfo.outputPath('return-to-operations-owner-ineligible-qa_lead.png'), fullPage: true });

      await chooseOwner(stale, nextOwnerField(staleVerify), ops.user.name);
      const second = stale.waitForResponse((res) => isPost(res, `/api/evaluations/${E}/actions/returnCoaching`));
      await staleVerify.getByRole('button', { name: 'Return to Operations', exact: true }).click();
      const res = await second;
      expect(res.status(), await res.text()).toBe(200);
      expect(res.request().postDataJSON().nextStageOwnerUserId).toBe(ops.user.id);
      const returned = (await res.json()).data;
      expect(returned.status).toBe('assigned_ops');
      expect(returned.assignedOpsUserId).toBe(ops.user.id);
      await stale.close();
    });

    // 6. The Administrator restores B with a next owner (G93).
    await test.step('Restore with the next-owner field', async () => {
      await goToHash(admin.page, `#/evaluations/${B}`);
      const banner = main(admin.page).getByRole('alert').filter({ hasText: 'Deleted by' });
      await expect(banner).toBeVisible({ timeout: LIVE_TIMEOUT });
      await banner.getByRole('button', { name: 'Restore', exact: true }).click();
      const dialog = dialogWithButton(admin.page, 'Restore');
      await expect(dialog).toBeVisible();
      await expect(nextOwnerField(dialog)).toBeVisible();
      await chooseOwner(admin.page, nextOwnerField(dialog), qas.user.name, { notOffered: [fixQasUser.name] });
      const sent = admin.page.waitForResponse((res) => isPost(res, `/api/evaluations/${B}/actions/restoreDraft`));
      await dialog.getByRole('button', { name: 'Restore', exact: true }).click();
      const res = await sent;
      expect(res.status(), await res.text()).toBe(200);
      expect(res.request().postDataJSON().nextStageOwnerUserId).toBe(qas.user.id);
      const restored = (await res.json()).data;
      expect(restored.deleted ?? null).toBeNull();
      expect(restored.assignedQasUserId).toBe(qas.user.id);
    });

    for (const s of [admin, lead]) expect(s.watch.consoleErrors, `${s.account.label} console errors`).toEqual([]);
  } finally {
    for (const s of opened) await s.context.close().catch(() => {});
  }
});
