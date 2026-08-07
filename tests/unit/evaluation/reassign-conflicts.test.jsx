// App-level tests for the `409 STALE_VERSION` conflicts of the Reassign stage
// owner dialog and Review changes on a dirty Reassign dialog (build slice 7,
// sub-slice 7b, area B2). The dialog is
// src/evaluation/dialogs/ReassignStageOwnerDialog.jsx (decision G155), opened
// from the header's More actions menu; the conflict view is the shared
// src/evaluation/ConflictDialog.jsx, and Review latest goes through
// `reviewLatest` of src/evaluation/actionResults.js. Covered here: a Reassign
// send answered STALE_VERSION opens the conflict dialog with Review latest and
// Discard my input; Review latest re-binds the dialog to `details.latest`,
// including its `activeAttempt.attemptId`, keeps the chosen owner and the
// typed reason while `reassignSlaOwner` is still allowed and re-checks them
// against the latest record, so the next send is a new intent on the latest
// version and attempt; with Reassign gone the dialog enters the
// preserved-text state; Discard my input clears and re-binds; nothing is
// retried by itself; Review changes on the changed-remotely warning repeated
// inside the open dialog opens the conflict view without a write.
//
// Staged under tests/_pending/slice7/unit/evaluation/; the 7b pre-flight
// moves it to tests/unit/evaluation/ (decision G173), so the imports below
// are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Results,
// Errors, and Conflicts: the 409 STALE_VERSION row; When an action disappears
// while the user is typing; Banners: the changed-remotely row; Dialogs from
// More actions: Reassign stage owner), the SLA design (Active Attempt
// Reassignment: the body `{ baseVersion, attemptId, newOwner, reason }`;
// `eligibleOwnersFor` without the current owner) and decisions G154 to G156
// in docs/research/slice7/decisions-7.md. Reassign's `allowedActions` entry
// requires a reason and never breach documentation (G154), so the re-check of
// UI-PAGE-ERR-019 is shown on the owner choice: the latest record made the
// chosen owner the current one, which the dialog no longer offers.
//
// Partial in slice 7: every UI-PAGE-ERR ID and UI-PAGE-BANNER-008 cited here
// (the Reassign half; the Reopen and correction dialogs join in slice 10,
// G174).
//
// The App is the black box, as in dialog-errors.test.jsx and
// review-panel-conflicts.test.jsx: tests/unit/helpers/scoring-fixtures.js
// openScoringForm serves the record read from `server.records`, takes the
// record actions from `server.actionQueues` (a responder may change the
// stored record first) and sends a DATA `change` ref on the open stream
// (`replaceRecord`). Fake timers at START_ISO (Thursday 2026-10-08 12:00 EDT).
// The record is a submitted evaluation at version 7 whose open QA Lead Review
// attempt is owned by the QA Lead pool; the client directory holds one QA
// Lead, so the dialog's only owner choice is that QA Lead (G156). Someone else
// changes the record at 11:55 AM EDT while the dialog is dirty. Roles: the QA
// Lead and the Administrator.
//
// DOM contract (with reassign-field-errors.test.jsx and
// review-panel-conflicts.test.jsx):
//   - the header More actions menu item "Reassign stage owner" opens a dialog
//     whose primary button is "Reassign" (G156); its owner field is its only
//     combobox (options role option); its reason is the textbox named
//     "Reason"; it reads "The deadline stays {deadline}.";
//   - the conflict dialog is a dialog whose text holds "{ID} changed while
//     you were working", with the buttons "Review latest" and "Discard my
//     input";
//   - the preserved-text state is "Reassign stage owner is no longer
//     available: {reason}." with UI-DS PreservedText (buttons "Copy text" and
//     "Dismiss");
//   - the changed-remotely banner is a page banner holding "changed this
//     evaluation" and a "Review changes" button; the open dialog repeats it
//     with its own "Review changes".
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ACTION_LABELS, label, poolLabel, STATUS_LABELS, TIMELINE_KIND_LABELS } from '../../../src/ui/labels.js';
import { advance, reply, STORE_EPOCH, userId } from '../../helpers/server/boot-fake-api.js';
import { bodyText } from '../../helpers/server/signin-app-harness.js';
import { activeAttemptOf, bannerContaining, closedRecord, pageHeader, PEOPLE, squash, storedAttempt, submittedForReview } from '../../helpers/ui/evaluation-projections.js';
import { closeScoringForm, EVAL_ID, idempotencyKey, openScoringForm, settle } from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const HASH = `#/evaluations/${EVAL_ID}`;
const REASSIGN = ACTION_LABELS.reassignSlaOwner;
const SEND = 'Reassign';
const REASON = 'Covering the review while the pool is short this week.';
const POOL = poolLabel('qa_lead');
/** 11:30 AM and 11:55 AM EDT on Thursday 2026-10-08, before START_ISO. */
const RETURNED_AT = '2026-10-08T15:30:00.000Z';
const CHANGED_AT = '2026-10-08T15:55:00.000Z';
// userId(9): no directory user holds it, so the names come from the record's snapshots.
const QA_LEAD_TWO = Object.freeze({ id: userId(9), name: 'Test QA Lead Two', role: 'qa_lead' });

const BLANK_REQUIRES = Object.freeze({
  reason: false,
  comment: false,
  instructions: false,
  breach: false,
  duplicateAcknowledgement: false,
  nextStageOwner: false,
  returnReasonCodes: false,
});

/** The `reassignSlaOwner` entry of `allowedActions` as the server lists it. */
const REASSIGN_ENTRY = Object.freeze({ action: 'reassignSlaOwner', requires: { ...BLANK_REQUIRES, reason: true }, minLength: null });

function timelineEntry(kind, atIso, actor, extra = {}) {
  return {
    key: `${kind}:${atIso}`,
    atIso,
    kind,
    actorUserId: actor.id,
    actorNameSnapshot: actor.name,
    actorRole: actor.role,
    reason: null,
    stageType: null,
    attemptId: null,
    outcome: null,
    breachCategoryLabelSnapshot: null,
    versionNumber: null,
    statusAfter: null,
    ...extra,
  };
}

// The acknowledgement comes before the base version, so the conflict view never lists it.
const ACKNOWLEDGED = timelineEntry('duplicate_acknowledged', '2026-10-02T16:59:00.000Z', PEOPLE.qas);
const SUBMITTED = timelineEntry('submitted', '2026-10-02T17:00:00.000Z', PEOPLE.qas, { versionNumber: 1, statusAfter: 'submitted' });

// ---------------------------------------------------------------------------
// Records

/** Version 7: the pool-owned QA Lead Review open, Reassign allowed; the dialog starts from it. */
function poolOwnedReview() {
  return submittedForReview({ version: 7, allowedActions: [REASSIGN_ENTRY], timeline: [ACKNOWLEDGED, SUBMITTED] });
}

/** Version 8: `actor` gave the same attempt to the QA Lead at 11:55 AM EDT; Reassign stays allowed. */
function reassignedToLead(actor) {
  const base = poolOwnedReview();
  const attempt = storedAttempt({ n: 2, stageType: 'qa_lead_review', owner: PEOPLE.qa_lead });
  return {
    ...base,
    version: 8,
    updatedByUserId: actor.id,
    updatedAtIso: CHANGED_AT,
    slaAttempts: [base.slaAttempts[0], attempt],
    activeAttempt: activeAttemptOf(attempt),
    timeline: [ACKNOWLEDGED, SUBMITTED, timelineEntry('sla_reassigned', CHANGED_AT, actor, { reason: 'Test QA Lead takes this review today.', stageType: 'qa_lead_review' })],
  };
}

/**
 * Version 9: returned for rework at 11:30 AM and resubmitted at 11:55 AM EDT,
 * so a new pool-owned QA Lead Review attempt is open with its own attemptId
 * and a deadline of 3:00 PM EDT on Friday; Reassign stays allowed.
 */
function restartedReview() {
  const base = poolOwnedReview();
  const review = storedAttempt({ n: 2, stageType: 'qa_lead_review', closedAtIso: RETURNED_AT, closedByUserId: QA_LEAD_TWO.id });
  const rework = storedAttempt({ n: 3, stageType: 'qas_rework', owner: PEOPLE.qas, startedAtIso: RETURNED_AT, closedAtIso: CHANGED_AT });
  const again = storedAttempt({
    n: 4,
    stageType: 'qa_lead_review',
    startedAtIso: CHANGED_AT,
    dueSoonAtIso: '2026-10-09T15:00:00.000Z',
    deadlineIso: '2026-10-09T19:00:00.000Z',
    followUpAtIso: '2026-10-12T19:00:00.000Z',
  });
  return {
    ...base,
    version: 9,
    versionCount: 2,
    updatedByUserId: PEOPLE.qas.id,
    updatedAtIso: CHANGED_AT,
    slaAttempts: [base.slaAttempts[0], review, rework, again],
    activeAttempt: activeAttemptOf(again),
    timeline: [
      ACKNOWLEDGED,
      SUBMITTED,
      timelineEntry('returned_for_rework', RETURNED_AT, QA_LEAD_TWO, { reason: 'The L2 rating needs the evidence timestamp.', statusAfter: 'returned' }),
      timelineEntry('resubmitted', CHANGED_AT, PEOPLE.qas, { versionNumber: 2, statusAfter: 'submitted' }),
    ],
  };
}

/** Version 8: another QA Lead closed it, not escalated, at 11:55 AM EDT; no attempt is open and Reassign is gone. */
function closedByLeadTwo() {
  const closed = closedRecord({
    version: 8,
    allowedActions: [],
    updatedByUserId: QA_LEAD_TWO.id,
    updatedAtIso: CHANGED_AT,
    timeline: [ACKNOWLEDGED, SUBMITTED, timelineEntry('closed_not_escalated', CHANGED_AT, QA_LEAD_TWO, { statusAfter: 'closed' })],
  });
  return { ...closed, closedAtIso: CHANGED_AT, closure: { ...closed.closure, atIso: CHANGED_AT, byUserId: QA_LEAD_TWO.id } };
}

// ---------------------------------------------------------------------------
// Responses

function actionOk(record) {
  return reply(200, { data: record, effects: { created: [], changed: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 43, auditEventIds: [], idempotentReplay: false } });
}

function staleAnswer(latest) {
  return reply(409, {
    error: { code: 'STALE_VERSION', message: 'This evaluation changed after you opened it.', fields: {}, details: { requestId: 'req-reassign-stale', latest } },
  });
}

// ---------------------------------------------------------------------------
// The page and the dialog

let app = null;

afterEach(() => {
  closeScoringForm();
  app = null;
});

async function click(element) {
  expect(element).toBeTruthy();
  await app.user.click(element);
  await settle(40);
}

async function type(control, value) {
  expect(control).toBeTruthy();
  await act(async () => {
    fireEvent.change(control, { target: { value } });
  });
  await settle(10);
}

/** The open dialog holding a button named exactly `name`, or null. */
function dialogWithButton(name) {
  return [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find((d) => within(d).queryByRole('button', { name })) ?? null;
}

function reassignDialog() {
  return dialogWithButton(SEND);
}

function ownerBox(dialog = reassignDialog()) {
  return within(dialog).getByRole('combobox');
}

function reasonBox(dialog = reassignDialog()) {
  return within(dialog).getByRole('textbox', { name: /Reason/i });
}

async function chooseOwner(name) {
  await click(ownerBox());
  await click(within(document.body).getByRole('option', { name }));
}

function reassignSends() {
  return app.actions(EVAL_ID, 'reassignSlaOwner');
}

/** The innermost dialog whose text holds the conflict title, or null. */
function conflictDialog() {
  const title = squash(`${EVAL_ID} changed while you were working`);
  const hits = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].filter((el) => squash(el.textContent).includes(title));
  return hits.find((el) => !hits.some((other) => other !== el && el.contains(other))) ?? null;
}

/** The preserved-text block holding `text`: the smallest element with it and a Copy text button. */
function preservedBlock(text) {
  const hits = [...document.querySelectorAll('div, section')].filter(
    (el) => (el.textContent ?? '').includes(text) && within(el).queryByRole('button', { name: 'Copy text' }) && within(el).queryByRole('button', { name: 'Dismiss' }),
  );
  return hits.find((el) => !hits.some((other) => other !== el && el.contains(other))) ?? null;
}

function enabledButtonsNamed(name) {
  return screen.queryAllByRole('button', { name }).filter((b) => !b.disabled && b.getAttribute('aria-disabled') !== 'true');
}

/** The words after "The deadline stays" in the dialog, up to the deadline's end. */
function deadlineSentence(dialog = reassignDialog()) {
  const text = dialog.textContent ?? '';
  const at = text.indexOf('The deadline stays');
  expect(at, 'the dialog states the deadline').toBeGreaterThanOrEqual(0);
  return text.slice(at, at + 80);
}

/**
 * Open the page as `role` with `answers` queued for reassignSlaOwner, open
 * the Reassign stage owner dialog, choose the named QA Lead and type REASON.
 */
async function dirtyReassignDialog(role, answers = []) {
  app = await openScoringForm({ role, hash: HASH, records: [poolOwnedReview()] });
  app.server.actionQueues.reassignSlaOwner = [...answers];
  await settle(40);

  await click(within(pageHeader()).getByRole('button', { name: 'More actions' }));
  await click(screen.getByRole('menuitem', { name: REASSIGN }));
  expect(reassignDialog(), 'the Reassign stage owner dialog').not.toBeNull();

  await chooseOwner(PEOPLE.qa_lead.name);
  await type(reasonBox(), REASON);
}

async function sendReassign() {
  await click(within(reassignDialog()).getByRole('button', { name: SEND }));
}

/** The dirty dialog's send refused as stale, with `latest` stored first and sent as details.latest; returns the conflict dialog. */
async function stale(role, latest) {
  await dirtyReassignDialog(role, [
    () => {
      app.server.records.set(EVAL_ID, latest);
      return staleAnswer(latest);
    },
  ]);
  await sendReassign();
  expect(reassignSends(), 'one Reassign send').toHaveLength(1);
  return conflictDialog();
}

/** The conflict view shows who, when, the status before and after, and only the timeline entries after the base version. */
function expectConflictContent(view, actor) {
  const text = squash(view.textContent);
  expect(text).toContain(squash(actor.name));
  expect(view.textContent).toMatch(/11:55\s*AM/);
  expect(text).toContain(squash(label(STATUS_LABELS, 'submitted')));
  expect(text).toContain(squash(TIMELINE_KIND_LABELS.sla_reassigned));
  expect(text, 'the entry from before the base version is not part of the change').not.toContain(squash(TIMELINE_KIND_LABELS.duplicate_acknowledged));
}

// ---------------------------------------------------------------------------

describe.each([
  ['the QA Lead', 'qa_lead', PEOPLE.administrator],
  ['the Administrator', 'administrator', PEOPLE.qa_lead],
])('a Reassign send answered 409 STALE_VERSION, read by %s', (_who, role, other) => {
  // @spec UI-PAGE-ERR-016
  it('opens the conflict dialog "{ID} changed while you were working" with who, when, the status before and after and the timeline since the base version', async () => {
    const view = await stale(role, reassignedToLead(other));
    expect(view, 'the conflict dialog').not.toBeNull();
    expectConflictContent(view, other);
  });

  // @spec UI-PAGE-ERR-017
  it('offers Review latest and Discard my input', async () => {
    const view = await stale(role, reassignedToLead(other));
    expect(within(view).getByRole('button', { name: 'Review latest' })).toBeEnabled();
    expect(within(view).getByRole('button', { name: 'Discard my input' })).toBeEnabled();
  });

  // @spec UI-PAGE-ERR-018, UI-PAGE-ERR-020
  it('on Review latest re-binds the dialog to details.latest and its open attempt, and the next send is a new intent on the latest version and attemptId', async () => {
    const latest = restartedReview();
    const view = await stale(role, latest);
    app.server.actionQueues.reassignSlaOwner = [actionOk({ ...latest, version: 10 })];

    await click(within(view).getByRole('button', { name: 'Review latest' }));
    expect(conflictDialog()).toBeNull();
    const dialog = reassignDialog();
    expect(dialog, 'the Reassign stage owner dialog stays open').not.toBeNull();
    // Re-bound: the deadline is the new attempt's 3:00 PM EDT Friday, not the old 6:00 PM EDT Thursday.
    expect(deadlineSentence(dialog)).toMatch(/3:00\s*PM/);
    expect(deadlineSentence(dialog)).not.toMatch(/6:00\s*PM/);

    await sendReassign();
    const [first, second] = reassignSends();
    expect(second, 'a second send').toBeTruthy();
    expect(first.body.baseVersion).toBe(7);
    expect(first.body.attemptId).toBe(poolOwnedReview().activeAttempt.attemptId);
    expect(second.body.baseVersion).toBe(9);
    expect(second.body.attemptId).toBe(latest.activeAttempt.attemptId);
    expect(second.body.attemptId).not.toBe(first.body.attemptId);
    expect(second.body.newOwner).toEqual({ ownerKind: 'user', ownerUserId: PEOPLE.qa_lead.id });
    expect(second.body.reason).toBe(REASON);
    expect(idempotencyKey(second)).toBeTruthy();
    expect(idempotencyKey(second)).not.toBe(idempotencyKey(first));
  });

  // @spec UI-PAGE-ERR-019
  it('on Review latest keeps the typed inputs and re-checks them against the latest record: the chosen owner is now the current one, so the send is held until another owner is chosen', async () => {
    const latest = reassignedToLead(other);
    const view = await stale(role, latest);
    app.server.actionQueues.reassignSlaOwner = [actionOk({ ...latest, version: 9 })];

    await click(within(view).getByRole('button', { name: 'Review latest' }));
    expect(conflictDialog()).toBeNull();
    const dialog = reassignDialog();
    expect(dialog, 'the Reassign stage owner dialog stays open').not.toBeNull();
    expect(reasonBox(dialog), 'the typed reason is kept').toHaveValue(REASON);
    expect(within(dialog).getByRole('button', { name: SEND }), 'held: the chosen owner is the current owner').toBeDisabled();
    expect(reassignSends()).toHaveLength(1);

    // The latest owner list leaves out the QA Lead, now the current owner, and offers the pool.
    await click(ownerBox(dialog));
    expect(within(document.body).queryByRole('option', { name: PEOPLE.qa_lead.name })).toBeNull();
    await click(within(document.body).getByRole('option', { name: POOL }));

    // The kept reason passes the latest `requires`, so the send goes out on version 8.
    await sendReassign();
    const sends = reassignSends();
    expect(sends).toHaveLength(2);
    expect(sends[1].body).toMatchObject({ baseVersion: 8, attemptId: latest.activeAttempt.attemptId, newOwner: { ownerKind: 'role_pool', ownerUserId: null }, reason: REASON });
  });

  // @spec UI-PAGE-ERR-021
  it('on Review latest with Reassign stage owner no longer allowed enters the preserved-text state with the typed reason', async () => {
    const view = await stale(role, closedByLeadTwo());
    await click(within(view).getByRole('button', { name: 'Review latest' }));

    expect(conflictDialog()).toBeNull();
    expect(bodyText()).toContain(`${REASSIGN} is no longer available:`);
    expect(preservedBlock(REASON), 'the typed reason in PreservedText').not.toBeNull();
    expect(enabledButtonsNamed(SEND)).toHaveLength(0);
    expect(reassignSends()).toHaveLength(1);
  });

  // @spec UI-PAGE-ERR-022
  it('on Discard my input clears the owner and the reason and re-binds the dialog to the latest record', async () => {
    const latest = restartedReview();
    const view = await stale(role, latest);
    app.server.actionQueues.reassignSlaOwner = [actionOk({ ...latest, version: 10 })];

    await click(within(view).getByRole('button', { name: 'Discard my input' }));
    expect(conflictDialog()).toBeNull();
    const dialog = reassignDialog();
    expect(dialog, 'the Reassign stage owner dialog stays open').not.toBeNull();
    expect(reasonBox(dialog)).toHaveValue('');
    const owner = ownerBox(dialog);
    expect(`${owner.value ?? ''} ${owner.textContent ?? ''}`, 'no owner chosen').not.toContain(PEOPLE.qa_lead.name);
    expect(deadlineSentence(dialog)).toMatch(/3:00\s*PM/);

    const fresh = 'Taking the resubmitted review off the pool for today.';
    await chooseOwner(PEOPLE.qa_lead.name);
    await type(reasonBox(), fresh);
    await sendReassign();
    const sends = reassignSends();
    expect(sends).toHaveLength(2);
    expect(sends[1].body).toMatchObject({ baseVersion: 9, attemptId: latest.activeAttempt.attemptId, reason: fresh });
  });

  // @spec UI-PAGE-ERR-023
  it('never sends the refused reassignment again by itself', async () => {
    await stale(role, reassignedToLead(other));
    expect(reassignSends()).toHaveLength(1);
    await act(async () => {
      await advance(120_000);
    });
    await settle(20);
    expect(reassignSends()).toHaveLength(1);
  });
});

describe.each([
  ['the QA Lead', 'qa_lead', PEOPLE.administrator],
  ['the Administrator', 'administrator', PEOPLE.qa_lead],
])('Review changes while the Reassign dialog is dirty, read by %s', (_who, role, other) => {
  // @spec UI-PAGE-BANNER-008
  it('opens the conflict view from the warning repeated inside the dialog, sending no write', async () => {
    await dirtyReassignDialog(role);
    await app.replaceRecord(reassignedToLead(other));
    const writesBefore = app.writes().length;

    expect(bannerContaining('changed this evaluation'), 'the changed-remotely banner').not.toBeNull();
    // The dialog is modal, so the page banner behind it is inert; the open dialog repeats it with its own Review changes.
    const open = reassignDialog();
    expect(open, 'the Reassign stage owner dialog is still open').not.toBeNull();
    expect(squash(open.textContent)).toContain(squash('changed this evaluation'));
    await click(within(open).getByRole('button', { name: 'Review changes' }));

    expect(app.writes().length, 'no write sent').toBe(writesBefore);
    expect(reassignSends()).toHaveLength(0);
    const view = conflictDialog();
    expect(view, 'the dialog conflict view').not.toBeNull();
    expectConflictContent(view, other);
    // The typed reason is kept behind the conflict view.
    expect(within(open).getByRole('textbox', { name: /Reason/i, hidden: true })).toHaveValue(REASON);
  });
});
