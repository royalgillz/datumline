// Browser scenarios for the Reassign stage owner dialog against the seeded
// store on port 5174 (build slice 7, sub-slice 7a, area A3):
//
//   1. The Administrator opens a fresh qa_lead_review record (QA Lead pool),
//      chooses Reassign stage owner from More actions and reassigns the stage
//      to the named QA Lead; then reassigns it back to the QA Lead pool from
//      the open attempt's row in the SLA attempts section (G158).
//   2. The QA Lead does the same from review mode, and the page mode never
//      changes. The Administrator then reassigns the stage to the QA Lead
//      through the API (reassign-fixtures.js), and the QA Lead's dialog
//      offers the pool, not the QA Lead.
//   3. The Operational Lead opens a fresh assigned_ops record and sees "No
//      other eligible owner for Ops Coaching in {program}." with Reassign
//      held: the seed has one Operational Personnel user (G160).
//
// Each step checks the choices against SLA's eligibleOwnersFor over the
// reader's bootstrap directory without the current owner, the "The deadline
// stays {deadline}." line beside the open attempt's SlaChip, the single send
// on "Reassign" with no further confirmation and its body `{ baseVersion,
// attemptId, newOwner: { ownerKind, ownerUserId }, reason }`, and, from the
// record read afterwards, the new owner on the same attempt with the deadline
// unchanged. Every page is checked for console errors and the dialogs are
// after-screenshots (1280 px, and 390 px for the Administrator).
//
// Staged under tests/_pending/slice7/e2e/; the 7a pre-flight moves it to
// tests/e2e/ by removing the `_pending/slice7/` segment (G173), so the
// imports below are relative to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// Groundline server (clock frozen at the seed anchor) and Vite on 5174.
// Every scenario creates and consumes its own record through
// tests/e2e/helpers/review-fixtures.js `createSubmittedEvaluation` (and
// coaching-fixtures.js `assignedToOps` for the assigned_ops record); no
// seeded record's owner changes (G175).
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md
// (Header: More actions; Page Modes; Dialogs from More actions: Reassign
// stage owner; Confirmation policy; Record Column: SLA attempts), the SLA
// design (Reassignment: `eligibleOwnersFor`, the request body, the deadline
// kept) and decisions G154 to G156, G158, G160 and G175 in
// docs/research/slice7/decisions-7.md. The QAS and ops_coaching
// reassignments with a second eligible user run in the API tests and move to
// the browser in slice 10 (G160).
//
// DOM contract: the header button "More actions" opens a menu whose entry
// "Reassign stage owner" opens a role dialog holding the button named exactly
// "Reassign"; the owner choice is the dialog's combobox (options role option);
// the reason is the textbox whose name contains "Reason"; the open attempt's
// chip carries data-slot="sla-chip"; the SLA attempts section is `#sla`, its
// open attempt row holding the button "Reassign stage owner"; the page mode
// is the `data-page-mode` attribute in main.
//
// Test data only: the seeded store is synthetic and every reason is invented.
import path from 'node:path';

import { expect, test } from '@playwright/test';

import { eligibleOwnersFor } from '../../src/domain/sla.js';
import { assignedToOps } from './helpers/coaching-fixtures.js';
import { REPO_ROOT } from './helpers/dev-a11y-style.js';
import { reassignedTo } from './helpers/reassign-fixtures.js';
import { createSubmittedEvaluation } from './helpers/review-fixtures.js';
import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const LIVE_TIMEOUT = 30000;
const SHOTS_DIR = path.join(REPO_ROOT, 'docs', 'research', 'slice7', 'screens', '7', 'after');
const ENTRY = 'Reassign stage owner';
const QA_LEAD_POOL = 'QA Lead pool';
const TO_NAMED = 'Reassign scenario: the pool is short today, so a named QA Lead takes this review.';
const TO_POOL = 'Reassign scenario: the named QA Lead is out, so the review goes back to the pool.';

test.describe.configure({ mode: 'serial' });

async function signedIn(browser, role, options) {
  const session = await signInAs(browser, role, options);
  session.watch.reset();
  return session;
}

function expectNoConsoleErrors(watch) {
  expect(watch.consoleErrors).toEqual([]);
}

async function getData(session, pathname) {
  const res = await session.page.request.get(`${BASE_URL}${pathname}`, { headers: { 'X-Groundline-Expected-User': session.user.id } });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data;
}

const readOf = (session, id) => getData(session, `/api/evaluations/${id}`);
const bootstrapOf = (session) => getData(session, '/api/bootstrap');

function main(page) {
  return page.getByRole('main');
}

async function pageMode(page) {
  return main(page).locator('[data-page-mode]').first().getAttribute('data-page-mode');
}

async function openRecord(page, id) {
  await page.evaluate((hash) => {
    window.location.hash = hash;
  }, `#/evaluations/${id}`);
  await expect(main(page).getByRole('heading', { level: 1 })).toContainText(id, { timeout: LIVE_TIMEOUT });
}

/** The dialog titled "Reassign stage owner" (with no eligible owner it holds no Reassign button, UI-PAGE-DIALOG-018). */
function reassignDialog(page) {
  return page.getByRole('dialog', { name: ENTRY, exact: true });
}

async function openFromMenu(page) {
  await main(page).getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: ENTRY, exact: true }).click();
  const dialog = reassignDialog(page);
  await expect(dialog).toBeVisible();
  return dialog;
}

async function openFromSlaRow(page) {
  const button = page.locator('#sla').getByRole('button', { name: ENTRY, exact: true });
  await expect(button).toHaveCount(1);
  await button.click();
  const dialog = reassignDialog(page);
  await expect(dialog).toBeVisible();
  return dialog;
}

/** The choices the dialog must list: eligibleOwnersFor over the reader's directory without the current owner. */
function expectedChoices(record, users) {
  const open = record.activeAttempt;
  const current = open.currentOwner;
  return eligibleOwnersFor(record, open.stageType, users)
    .filter((o) => !(o.ownerKind === current.ownerKind && (o.ownerUserId ?? null) === (current.ownerUserId ?? null)))
    .map((o) => (o.ownerKind === 'role_pool' ? QA_LEAD_POOL : o.ownerNameSnapshot))
    .sort();
}

/** Open the owner combobox and return its option labels, sorted; the list stays open. */
async function listedChoices(page, dialog) {
  await dialog.getByRole('combobox').click();
  const options = page.getByRole('option');
  await expect(options.first()).toBeVisible();
  return (await options.allTextContents()).map((t) => t.replace(/\s+/g, ' ').trim()).sort();
}

async function expectDialogBasics(dialog) {
  await expect(dialog).toContainText(/The deadline stays .+\./);
  await expect(dialog.locator('[data-slot="sla-chip"]')).toHaveCount(1);
  await expect(dialog.getByRole('combobox')).toHaveCount(1);
  await expect(dialog).not.toContainText(/breach/i);
}

/**
 * Choose `choice` in the open owner list, type `reason` and send on Reassign.
 * Returns the request body after checking it was the only send and no
 * confirmation dialog followed.
 */
async function reassign(page, dialog, record, choice, reason) {
  await page.getByRole('option', { name: choice, exact: true }).click();
  await dialog.getByRole('textbox', { name: /reason/i }).fill(reason);
  const sends = [];
  const onRequest = (req) => {
    if (req.method() === 'POST' && new URL(req.url()).pathname === `/api/evaluations/${record.id}/actions/reassignSlaOwner`) sends.push(req);
  };
  page.on('request', onRequest);
  const response = page.waitForResponse((res) => res.request().method() === 'POST' && new URL(res.url()).pathname === `/api/evaluations/${record.id}/actions/reassignSlaOwner`);
  await dialog.getByRole('button', { name: 'Reassign', exact: true }).click();
  const res = await response;
  expect(res.status(), await res.text()).toBe(200);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(reassignDialog(page)).toHaveCount(0, { timeout: LIVE_TIMEOUT });
  page.off('request', onRequest);
  expect(sends).toHaveLength(1);
  return res.request().postDataJSON();
}

function expectOwner(record, before, owner) {
  expect(record.activeAttempt.attemptId).toBe(before.activeAttempt.attemptId);
  expect(record.activeAttempt.currentOwner.ownerKind).toBe(owner.ownerKind);
  expect(record.activeAttempt.currentOwner.ownerUserId ?? null).toBe(owner.ownerUserId);
  expect(record.activeAttempt.deadlineIso).toBe(before.activeAttempt.deadlineIso);
}

/** The one active QA Lead of the record's program in the directory the scenario reassigns to. */
function namedQaLead(record, users, preferId = null) {
  const leads = eligibleOwnersFor(record, 'qa_lead_review', users).filter((o) => o.ownerKind === 'user');
  expect(leads.length, 'the seed has an active QA Lead in the program').toBeGreaterThan(0);
  return leads.find((o) => o.ownerUserId === preferId) ?? leads[0];
}

// @spec UI-PAGE-MODE-021, UI-PAGE-DIALOG-010, UI-PAGE-DIALOG-011, UI-PAGE-DIALOG-017, UI-PAGE-RECORD-039, UI-PAGE-CONFIRM-006, SLA-UI-005, SLA-UI-006
test('the Administrator reassigns a QA Lead Review from the pool to the named QA Lead and back', async ({ browser }) => {
  // Several signed-in contexts and server round trips: the default 90 s budget is too tight.
  test.setTimeout(180_000);
  const qas = await signedIn(browser, 'qas');
  const admin = await signedIn(browser, 'administrator');
  const created = await createSubmittedEvaluation(qas.page.request);
  const { page } = admin;
  const users = (await bootstrapOf(admin)).users;

  let record = await readOf(admin, created.id);
  expect(record.activeAttempt.stageType).toBe('qa_lead_review');
  expect(record.activeAttempt.currentOwner.ownerKind).toBe('role_pool');
  await openRecord(page, record.id);
  const mode = await pageMode(page);

  // To the named QA Lead, from More actions.
  let dialog = await openFromMenu(page);
  expect(await pageMode(page)).toBe(mode);
  await expectDialogBasics(dialog);
  expect(await listedChoices(page, dialog)).toEqual(expectedChoices(record, users));
  await page.screenshot({ path: path.join(SHOTS_DIR, 'reassign-dialog-administrator-1280.png') });
  const lead = namedQaLead(record, users);
  let body = await reassign(page, dialog, record, lead.ownerNameSnapshot, TO_NAMED);
  expect(body).toEqual({ baseVersion: record.version, attemptId: record.activeAttempt.attemptId, newOwner: { ownerKind: 'user', ownerUserId: lead.ownerUserId }, reason: TO_NAMED });
  expect(await pageMode(page)).toBe(mode);
  let after = await readOf(admin, record.id);
  expectOwner(after, record, { ownerKind: 'user', ownerUserId: lead.ownerUserId });
  record = after;

  // Back to the pool, from the open attempt's row in the SLA attempts section.
  dialog = await openFromSlaRow(page);
  expect(await pageMode(page)).toBe(mode);
  const choices = await listedChoices(page, dialog);
  expect(choices).toEqual(expectedChoices(record, users));
  expect(choices).toContain(QA_LEAD_POOL);
  expect(choices).not.toContain(lead.ownerNameSnapshot);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: path.join(SHOTS_DIR, 'reassign-dialog-administrator-390.png') });
  await page.setViewportSize({ width: 1280, height: 800 });
  body = await reassign(page, dialog, record, QA_LEAD_POOL, TO_POOL);
  expect(body.newOwner).toEqual({ ownerKind: 'role_pool', ownerUserId: null });
  after = await readOf(admin, record.id);
  expectOwner(after, record, { ownerKind: 'role_pool', ownerUserId: null });

  expectNoConsoleErrors(admin.watch);
  await admin.context.close();
  await qas.context.close();
});

// @spec UI-PAGE-MODE-021, UI-PAGE-DIALOG-010, UI-PAGE-DIALOG-011, UI-PAGE-DIALOG-017, UI-PAGE-CONFIRM-006, SLA-UI-005, SLA-UI-006
test('the QA Lead reassigns a QA Lead Review to themselves and back without leaving review mode', async ({ browser }) => {
  // Several signed-in contexts and server round trips: the default 90 s budget is too tight.
  test.setTimeout(180_000);
  const qas = await signedIn(browser, 'qas');
  const qaLead = await signedIn(browser, 'qa_lead');
  const admin = await signedIn(browser, 'administrator');
  const created = await createSubmittedEvaluation(qas.page.request);
  const { page } = qaLead;
  const users = (await bootstrapOf(qaLead)).users;

  let record = await readOf(qaLead, created.id);
  await openRecord(page, record.id);
  expect(await pageMode(page)).toBe('review');

  let dialog = await openFromMenu(page);
  expect(await pageMode(page)).toBe('review');
  await expectDialogBasics(dialog);
  expect(await listedChoices(page, dialog)).toEqual(expectedChoices(record, users));
  await page.screenshot({ path: path.join(SHOTS_DIR, 'reassign-dialog-qa-lead-1280.png') });
  const self = namedQaLead(record, users, qaLead.user.id);
  expect(self.ownerUserId).toBe(qaLead.user.id);
  let body = await reassign(page, dialog, record, self.ownerNameSnapshot, TO_NAMED);
  expect(body.newOwner).toEqual({ ownerKind: 'user', ownerUserId: qaLead.user.id });
  expect(body.baseVersion).toBe(record.version);
  expect(await pageMode(page)).toBe('review');
  let after = await readOf(qaLead, record.id);
  expectOwner(after, record, { ownerKind: 'user', ownerUserId: qaLead.user.id });
  record = after;

  dialog = await openFromMenu(page);
  expect(await listedChoices(page, dialog)).toEqual(expectedChoices(record, users));
  body = await reassign(page, dialog, record, QA_LEAD_POOL, TO_POOL);
  expect(body.newOwner).toEqual({ ownerKind: 'role_pool', ownerUserId: null });
  expect(await pageMode(page)).toBe('review');
  after = await readOf(qaLead, record.id);
  expectOwner(after, record, { ownerKind: 'role_pool', ownerUserId: null });
  record = after;

  // After a reassignment by someone else, the next dialog lists from the new owner.
  const moved = await reassignedTo(admin.page.request, record.id, { ownerKind: 'user', ownerUserId: qaLead.user.id });
  await page.reload();
  await expect(main(page).getByRole('heading', { level: 1 })).toContainText(record.id, { timeout: LIVE_TIMEOUT });
  dialog = await openFromMenu(page);
  const choices = await listedChoices(page, dialog);
  expect(choices).toEqual(expectedChoices(moved, users));
  expect(choices).toContain(QA_LEAD_POOL);
  expect(choices).not.toContain(qaLead.user.name);
  await page.keyboard.press('Escape');

  expectNoConsoleErrors(qaLead.watch);
  await admin.context.close();
  await qaLead.context.close();
  await qas.context.close();
});

// @spec UI-PAGE-MODE-021, UI-PAGE-DIALOG-010, UI-PAGE-DIALOG-011, UI-PAGE-DIALOG-018, SLA-UI-005, SLA-UI-006
test('the Operational Lead sees no other eligible owner for an Ops Coaching stage, with nothing to fill in and Close as the only way out', async ({ browser }) => {
  // Several signed-in contexts and server round trips: the default 90 s budget is too tight.
  test.setTimeout(180_000);
  const qas = await signedIn(browser, 'qas');
  const qaLead = await signedIn(browser, 'qa_lead');
  const opsLead = await signedIn(browser, 'ops_lead');
  const created = await createSubmittedEvaluation(qas.page.request);
  const leadBoot = await bootstrapOf(qaLead);
  const ops = leadBoot.users.filter((u) => u.role === 'ops_personnel' && u.status === 'active' && (u.programCodes ?? []).includes(created.programCode));
  expect(ops, 'the seed has one active Operational Personnel user in the program (G160)').toHaveLength(1);
  await assignedToOps(qaLead.page.request, created.id, { opsUserId: ops[0].id });

  const { page } = opsLead;
  const boot = await bootstrapOf(opsLead);
  const record = await readOf(opsLead, created.id);
  expect(record.status).toBe('assigned_ops');
  expect(record.activeAttempt.stageType).toBe('ops_coaching');
  expect(expectedChoices(record, boot.users)).toEqual([]);
  // A program record is keyed by its `id`, the program code (MDATA programs; the seed's "HAVEN").
  const programName = (boot.programs ?? []).find((p) => (p.code ?? p.id) === record.programCode)?.name;
  expect(programName, 'the program is in the bootstrap').toBeTruthy();

  await openRecord(page, record.id);
  const mode = await pageMode(page);
  const dialog = await openFromMenu(page);
  expect(await pageMode(page)).toBe(mode);
  await expect(dialog.getByRole('status')).toContainText(`No other eligible owner for Ops Coaching in ${programName}.`);
  await expect(dialog).toContainText(/The deadline stays .+\./);
  await expect(dialog.getByRole('textbox')).toHaveCount(0);
  await expect(dialog.getByRole('combobox')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Reassign', exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toHaveCount(0);
  await page.screenshot({ path: path.join(SHOTS_DIR, 'reassign-dialog-ops-lead-empty-1280.png') });
  // Nothing typed and nothing to guard: the footer's Close shuts the dialog with no leave confirmation.
  await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);

  expectNoConsoleErrors(opsLead.watch);
  await opsLead.context.close();
  await qaLead.context.close();
  await qas.context.close();
});
