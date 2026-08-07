// App-level tests for a Reassign stage owner dialog whose action disappears
// while the user is typing, and for the two refusals that answer a Reassign
// send whose stage or record moved on (build slice 7, sub-slice 7b, area B3):
// the dirty dialog kept mounted in its read-only "no longer available" state
// with the typed reason in a PreservedText block (Copy text, Dismiss), the
// reason taken from the server's message or from the latest timeline entry;
// `409 INVALID_TRANSITION` (a soft-deleted draft) refetching the record and
// entering that state with the timeline reason; and `409 ATTEMPT_NOT_ACTIVE`
// (decision G157) refetching the record, then either re-binding the dialog to
// the new `activeAttempt` with the reason kept and `error.message` shown, or,
// when `reassignSlaOwner` is gone, the preserved-text state as for
// INVALID_TRANSITION.
//
// The dialog is src/evaluation/dialogs/ReassignStageOwnerDialog.jsx (decision
// G155), opened from the header's More actions menu; its lost-action state is
// the shared `UnavailableState` of src/evaluation/dialogs/actionDialog.jsx
// with src/ui/PreservedText.jsx, and src/evaluation/actionResults.js
// classifies ATTEMPT_NOT_ACTIVE.
//
// Staged under tests/_pending/slice7/unit/evaluation/; the 7b pre-flight
// moves it to tests/unit/evaluation/ (decision G173), so the imports below
// are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (When an
// action disappears while the user is typing; Results, Errors, and Conflicts:
// the 409 INVALID_TRANSITION row and the 409 ATTEMPT_NOT_ACTIVE row of G157;
// Dialogs from More actions: Reassign stage owner), the SLA design (Active
// Attempt Reassignment: SLA-REASSIGN-009, 024 and 029, the soft-delete check
// before the active-attempt check, `activeAttemptId` null when no attempt is
// open), the design-system design (PreservedText) and decisions G155, G157,
// G173 and G174 in docs/research/slice7/decisions-7.md. The refusal bodies
// carry the codes, details and messages server/services/sla/reassignment.js
// and server/http/errors.js write.
//
// Spec IDs: the new ATTEMPT_NOT_ACTIVE spec of G157 has no ID until the 7b
// pre-flight writes it (UI-PAGE-ERR-048 is the next free number). Until then
// the four ATTEMPT_NOT_ACTIVE tests cite the INVALID_TRANSITION rules G157
// extends (UI-PAGE-ERR-024 for the refetch and re-bind, UI-PAGE-ERR-025 for
// the preserved-text branch); the pre-flight adds the new ID to them.
// Partial in slice 7: UI-PAGE-KEEP-001 to 005, ERR-024 and ERR-025 (the
// Reassign half; the Reopen and correction dialogs join in slice 10, G174).
//
// The App is the black box, as in dialog-errors.test.jsx and
// reassign-field-errors.test.jsx: tests/unit/helpers/scoring-fixtures.js
// openScoringForm serves the record read from `server.records`, takes the
// record actions from `server.actionQueues` (a responder may change the
// stored record first, so the refetch sees the server's new state) and sends
// live change refs through `replaceRecord`. Fake timers at START_ISO
// (Thursday 2026-10-08 12:00 EDT).
//
// Surfaces:
//   - the submitted record whose open QA Lead Review attempt is owned by the
//     QA Lead pool, read by the QA Lead and by the Administrator with
//     `reassignSlaOwner` allowed; the dialog's only owner choice is the QA
//     Lead (G156);
//   - for INVALID_TRANSITION, the Administrator on a stuck never-submitted
//     draft whose QAS Submission attempt is owned by the inactive former QAS,
//     so the active QAS is the owner choice; another Administrator deletes
//     the draft while the dialog is open. The QA Lead reads a draft as EVAL's
//     summary projection, which carries no timeline entry to name the reason,
//     so this case runs for the Administrator only.
//
// DOM contract (with the sibling 7b tests and preserved-text.test.jsx):
//   - the header More actions menu item "Reassign stage owner" opens a dialog
//     whose primary button is "Reassign"; its owner field is its only
//     combobox, its reason field the textbox whose name holds "Reason";
//   - the preserved-text state reads "Reassign stage owner is no longer
//     available: {reason}." with UI-DS PreservedText ("Copy text",
//     "Dismiss");
//   - a refusal message shown in the dialog is the response's
//     `error.message` as written.
//
// Not covered here, with the reason:
//   - FORBIDDEN and NOT_FOUND as causes of the record guard (UI-PAGE-ERR-028,
//     029) and a re-authentication that changed access are area B4
//     (reassign-session.test.jsx); FORBIDDEN appears here only as the server
//     response whose message names the lost action (UI-PAGE-KEEP-004);
//   - a clean dialog closing at once (UI-PAGE-KEEP-011) and the page mode
//     around the block (KEEP-006 to 008) are page rules the slice-4 dialog
//     tests prove for every dialog;
//   - the classification of ATTEMPT_NOT_ACTIVE inside actionResults.js on its
//     own belongs to actionResults-codes.test.js, outside this area; here the
//     page's handling of the code is the evidence.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ACTION_LABELS } from '../../../src/ui/labels.js';
import { advance, reply, STORE_EPOCH, userId } from '../../helpers/server/boot-fake-api.js';
import {
  activeAttemptOf,
  closedRecord,
  pageHeader,
  PEOPLE,
  reopenedRecord,
  squash,
  storedAttempt,
  stubClipboard,
  submittedForReview,
} from '../../helpers/ui/evaluation-projections.js';
import { DIRECTORY_USERS } from '../../helpers/ui/work-item-fixtures.js';
import { closeScoringForm, EVAL_ID, neverSubmittedDraft, openScoringForm, settle } from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const HASH = `#/evaluations/${EVAL_ID}`;
const RECORD_PATH = `/api/evaluations/${EVAL_ID}`;
const REASSIGN = ACTION_LABELS.reassignSlaOwner;
const SEND = 'Reassign';
const NO_LONGER = `${REASSIGN} is no longer available:`;
const REASON = 'Covering the review while the pool is short this week.';
/** 11:55 AM EDT on Thursday 2026-10-08, five minutes before START_ISO. */
const CHANGED_AT = '2026-10-08T15:55:00.000Z';

/** The server's words (server/services/sla/reassignment.js, server/http/errors.js). */
const MESSAGES = Object.freeze({
  attemptNotActive: 'This stage is no longer active. Reload to see the current stage.',
  invalidTransition: 'This record cannot make that change in its current state.',
  forbidden: 'Your role or program access does not allow this action.',
});

const OTHER_LEAD = DIRECTORY_USERS.qaLeadTwo;
const FORMER_QAS = DIRECTORY_USERS.inactiveQas;
// userId(9): no directory user holds it, so the timeline's name snapshot is the name shown.
const ADMIN_TWO = Object.freeze({ id: userId(9), name: 'Test Administrator Two', role: 'administrator' });

const BLANK_REQUIRES = Object.freeze({
  reason: false,
  comment: false,
  instructions: false,
  breach: false,
  duplicateAcknowledgement: false,
  nextStageOwner: false,
  returnReasonCodes: false,
});

/** One `allowedActions` entry in the server's shape. */
function entry(action, requires = {}, minLength = null) {
  return { action, requires: { ...BLANK_REQUIRES, ...requires }, minLength };
}

const reassignEntry = () => entry('reassignSlaOwner', { reason: true });

/** A timeline entry (EVAL design, Evaluation Timeline Data). */
function timelineEntry(key, atIso, kind, person, fields = {}) {
  return {
    key: `test:${key}:${kind}`,
    atIso,
    kind,
    actorUserId: person.id,
    actorRole: person.role,
    actorNameSnapshot: person.name,
    reason: null,
    stageType: null,
    attemptId: null,
    outcome: null,
    breachCategoryLabelSnapshot: null,
    versionNumber: null,
    statusAfter: 'submitted',
    ...fields,
  };
}

const CREATED = timelineEntry('a', '2026-10-01T17:00:00.000Z', 'created', PEOPLE.qas, { statusAfter: 'draft' });
const SUBMITTED = timelineEntry('b', '2026-10-02T17:00:00.000Z', 'submitted', PEOPLE.qas, { versionNumber: 1 });

// ---------------------------------------------------------------------------
// Records

/** The submitted record with its pool-owned QA Lead Review open (attempt 2), as the reader with Reassign reads it at version 7. */
function poolOwnedReview() {
  return submittedForReview({ version: 7, allowedActions: [reassignEntry()], timeline: [CREATED, SUBMITTED] });
}

/** The record after another QA Lead closed it at 11:55 AM EDT (version 8): no open attempt, nothing left for the reader. */
function closedByOtherLead() {
  return closedRecord({
    version: 8,
    allowedActions: [],
    closedAtIso: CHANGED_AT,
    timeline: [CREATED, SUBMITTED, timelineEntry('c', CHANGED_AT, 'closed_not_escalated', OTHER_LEAD, { statusAfter: 'closed' })],
  });
}

/**
 * The record after it was closed and reopened by an Administrator to QA Lead
 * Review (version 9): a new pool-owned QA Lead Review attempt (attempt 8) is
 * open and the reader may still reassign it.
 */
function reopenedForReview() {
  return reopenedRecord({ version: 9, allowedActions: [reassignEntry()] });
}

/** The stuck draft: its QAS Submission attempt is owned by the inactive former QAS; the Administrator may reassign or delete it. */
function stuckDraft() {
  const stored = storedAttempt({ n: 1, stageType: 'qas_submission', owner: FORMER_QAS });
  return neverSubmittedDraft({
    version: 7,
    assignedQasUserId: FORMER_QAS.id,
    slaAttempts: [stored],
    activeAttempt: activeAttemptOf(stored, { missingOwnerReason: 'user_inactive' }),
    allowedActions: [reassignEntry(), entry('deleteDraft', { reason: true }, 10)],
    timeline: [timelineEntry('a', '2026-10-01T17:00:00.000Z', 'created', FORMER_QAS, { statusAfter: 'draft' })],
  });
}

/** The stuck draft after another Administrator deleted it at 11:55 AM EDT (version 8): its attempt withdrawn, Restore left. */
function deletedByOtherAdmin() {
  const withdrawn = storedAttempt({ n: 1, stageType: 'qas_submission', owner: FORMER_QAS, closedAtIso: CHANGED_AT, closureKind: 'withdrawn', closedByUserId: ADMIN_TWO.id });
  return neverSubmittedDraft({
    version: 8,
    assignedQasUserId: FORMER_QAS.id,
    deleted: { atIso: CHANGED_AT, byUserId: ADMIN_TWO.id, reason: 'Duplicate draft created by mistake for the same call.' },
    slaAttempts: [withdrawn],
    activeAttempt: null,
    allowedActions: [entry('restoreDraft')],
    updatedByUserId: ADMIN_TWO.id,
    updatedAtIso: CHANGED_AT,
    timeline: [
      timelineEntry('a', '2026-10-01T17:00:00.000Z', 'created', FORMER_QAS, { statusAfter: 'draft' }),
      timelineEntry('d', CHANGED_AT, 'deleted', ADMIN_TWO, { statusAfter: 'draft', reason: 'Duplicate draft created by mistake for the same call.' }),
    ],
  });
}

// ---------------------------------------------------------------------------
// Responses

/** A 2xx answer carrying `record`. */
function actionOk(record) {
  return reply(200, { data: record, effects: { created: [], changed: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 43, auditEventIds: [], idempotentReplay: false } });
}

function failure(status, code, message, { details = {}, requestId = `req-${code.toLowerCase().replace(/_/g, '-')}` } = {}) {
  return reply(status, { error: { code, message, fields: {}, details: { requestId, ...details } } });
}

// ---------------------------------------------------------------------------
// The page and the dialog

let app = null;
let clipboard = null;

afterEach(() => {
  clipboard?.restore();
  clipboard = null;
  closeScoringForm();
  app = null;
});

async function click(element) {
  expect(element).toBeTruthy();
  await app.user.click(element);
  await settle(40);
}

/** The Reassign stage owner dialog: the innermost open dialog holding its primary button or its label, or null. */
function reassignDialog() {
  const hits = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].filter(
    (d) => within(d).queryByRole('button', { name: SEND }) || squash(d.textContent).includes(squash(REASSIGN)),
  );
  return hits.find((d) => !hits.some((other) => other !== d && d.contains(other))) ?? null;
}

function ownerBox(dialog = reassignDialog()) {
  return within(dialog).getByRole('combobox');
}

function reasonField(dialog = reassignDialog()) {
  return within(dialog).queryByRole('textbox', { name: /Reason/i });
}

function isDisabled(element) {
  return Boolean(element?.disabled) || element?.getAttribute('aria-disabled') === 'true';
}

function reassignSends() {
  return app.actions(EVAL_ID, 'reassignSlaOwner');
}

function recordReads() {
  return app.fake.requestsTo('GET', RECORD_PATH).length;
}

/** Open the page as `role` on `record` with `answers` queued for reassignSlaOwner, open the dialog and type REASON: a dirty dialog. */
async function openDirty(role, record, answers = []) {
  app = await openScoringForm({ role, hash: HASH, records: [record] });
  app.server.actionQueues.reassignSlaOwner = [...answers];
  await settle(40);

  await click(within(pageHeader()).getByRole('button', { name: 'More actions' }));
  await click(screen.getByRole('menuitem', { name: REASSIGN }));
  const dialog = reassignDialog();
  expect(dialog, 'the Reassign stage owner dialog').not.toBeNull();
  await act(async () => {
    fireEvent.change(reasonField(dialog), { target: { value: REASON } });
  });
  await settle(10);
  return dialog;
}

async function chooseOwner(name) {
  await click(ownerBox());
  await click(within(document.body).getByRole('option', { name }));
}

async function send() {
  await click(within(reassignDialog()).getByRole('button', { name: SEND }));
}

/** Text with every run of whitespace (including the narrow no-break space Intl puts before AM/PM) as one space. */
function plain(text) {
  return String(text ?? '').replace(/[\s  ]+/g, ' ').trim();
}

/** The "Reassign stage owner is no longer available: {reason}." sentence inside `root`, or null. */
function noLongerSentence(root = document.body) {
  const text = plain(root?.textContent);
  const at = text.indexOf(NO_LONGER);
  if (at < 0) return null;
  const end = text.indexOf('.', at + NO_LONGER.length);
  return text.slice(at, end < 0 ? undefined : end + 1);
}

/** The PreservedText block holding `text`: the smallest element with it, a Copy text and a Dismiss button. */
function preservedBlock(text) {
  const hits = [...document.querySelectorAll('div, section')].filter(
    (el) => (el.textContent ?? '').includes(text) && within(el).queryByRole('button', { name: 'Copy text' }) && within(el).queryByRole('button', { name: 'Dismiss' }),
  );
  return hits.find((el) => !hits.some((other) => other !== el && el.contains(other))) ?? null;
}

/** The dialog is read-only: the reason cannot be edited and Reassign cannot be sent. */
function expectReadOnly(dialog) {
  const field = reasonField(dialog);
  expect(field === null || field.readOnly || field.disabled, 'the reason is no longer editable').toBe(true);
  const button = within(dialog).queryByRole('button', { name: SEND, hidden: true });
  expect(button === null || isDisabled(button), 'Reassign cannot be sent').toBe(true);
}

const ROLES = [
  ['the QA Lead', 'qa_lead'],
  ['the Administrator', 'administrator'],
];

// ---------------------------------------------------------------------------
// The action disappears while the dialog is dirty

describe.each(ROLES)('a dirty Reassign stage owner dialog whose action leaves allowedActions, read by %s', (_who, role) => {
  // @spec UI-PAGE-KEEP-001, UI-PAGE-KEEP-002
  it('stays mounted after a live update and switches to the read-only "no longer available" state', async () => {
    await openDirty(role, poolOwnedReview());

    await app.replaceRecord(closedByOtherLead());

    const dialog = reassignDialog();
    expect(dialog, 'the dialog is still mounted').not.toBeNull();
    expect(noLongerSentence(dialog), 'the no-longer-available state inside the dialog').not.toBeNull();
    expectReadOnly(dialog);
    expect(reassignSends()).toHaveLength(0);
  });

  // @spec UI-PAGE-KEEP-003
  it('shows the typed reason in a PreservedText block whose Copy text copies it and whose Dismiss is offered', async () => {
    await openDirty(role, poolOwnedReview());
    // After the page opens: userEvent.setup() in openScoringForm replaces navigator.clipboard with its own stub.
    clipboard = stubClipboard();

    await app.replaceRecord(closedByOtherLead());

    const block = preservedBlock(REASON);
    expect(block, 'the PreservedText block with the typed reason').not.toBeNull();
    expect(reassignDialog()?.contains(block), 'the block sits in the dialog that lost its action').toBe(true);
    const buttons = [...block.querySelectorAll('button')].map((b) => b.textContent.trim());
    expect(buttons).toEqual(expect.arrayContaining(['Copy text', 'Dismiss']));

    fireEvent.click([...block.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Copy text'));
    await settle(10);
    expect(clipboard.writeText).toHaveBeenCalledTimes(1);
    expect(clipboard.writeText.mock.calls[0][0]).toContain(REASON);
  });

  // @spec UI-PAGE-KEEP-001, UI-PAGE-KEEP-004
  it("takes the reason from the response's error.message when a FORBIDDEN response removed the action", async () => {
    await openDirty(role, poolOwnedReview(), [
      () => {
        app.server.records.delete(EVAL_ID);
        return failure(403, 'FORBIDDEN', MESSAGES.forbidden, { details: { action: 'evaluations.reassignSlaOwner' } });
      },
    ]);
    await chooseOwner(PEOPLE.qa_lead.name);

    await send();

    expect(noLongerSentence()).toBe(`${NO_LONGER} ${MESSAGES.forbidden}`);
    expect(preservedBlock(REASON), 'the dialog stays with the typed reason').not.toBeNull();
    expect(reassignSends()).toHaveLength(1);
  });

  // @spec UI-PAGE-KEEP-005
  it('takes the reason from the latest timeline entry when a live update removed the action', async () => {
    await openDirty(role, poolOwnedReview());

    await app.replaceRecord(closedByOtherLead());

    const sentence = noLongerSentence();
    expect(sentence).not.toBeNull();
    const reason = sentence.slice(NO_LONGER.length);
    expect(reason, 'the actor of the latest entry').toContain(OTHER_LEAD.name);
    expect(reason, 'the time of the latest entry').toContain('11:55');
    expect(reason, 'not an earlier entry').not.toContain(PEOPLE.qas.name);
  });
});

// ---------------------------------------------------------------------------
// 409 INVALID_TRANSITION: the draft was deleted while the dialog was open

describe('a Reassign send answered 409 INVALID_TRANSITION for a soft-deleted draft, read by the Administrator', () => {
  /** Another Administrator deleted the stuck draft while this one typed: the server state changes, then refuses. */
  async function refused() {
    await openDirty('administrator', stuckDraft(), [
      () => {
        app.server.records.set(EVAL_ID, deletedByOtherAdmin());
        return failure(409, 'INVALID_TRANSITION', MESSAGES.invalidTransition, { details: { deleted: true } });
      },
    ]);
    await chooseOwner(PEOPLE.qas.name);
    const reads = recordReads();
    await send();
    return reads;
  }

  // @spec UI-PAGE-ERR-024
  it('refetches the evaluation', async () => {
    const readsBefore = await refused();
    expect(recordReads()).toBeGreaterThan(readsBefore);
  });

  // @spec UI-PAGE-ERR-025, UI-PAGE-KEEP-001
  it('enters the preserved-text state with "{actor} {action} at {time}" from the refetched record\'s latest timeline entry', async () => {
    await refused();

    const dialog = reassignDialog();
    expect(dialog, 'the dirty dialog stays mounted').not.toBeNull();
    const sentence = noLongerSentence(dialog);
    expect(sentence).toMatch(new RegExp(`^${NO_LONGER} ${ADMIN_TWO.name} [^.]* at 11:55\\s*AM[^.]*\\.$`));
    expect(sentence).not.toContain(MESSAGES.invalidTransition);
    expectReadOnly(dialog);
    expect(preservedBlock(REASON), 'the typed reason in PreservedText').not.toBeNull();
    expect(reassignSends()).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// 409 ATTEMPT_NOT_ACTIVE (G157)

describe.each(ROLES)('a Reassign send answered 409 ATTEMPT_NOT_ACTIVE, read by %s', (_who, role) => {
  /** The send names attempt 2; the server has moved on to `latest` and refuses with its open attempt (or null). */
  async function refused(latest, answers = []) {
    const original = poolOwnedReview();
    await openDirty(role, original, [
      () => {
        app.server.records.set(EVAL_ID, latest);
        return failure(409, 'ATTEMPT_NOT_ACTIVE', MESSAGES.attemptNotActive, {
          details: { attemptId: original.activeAttempt.attemptId, activeAttemptId: latest.activeAttempt?.attemptId ?? null },
        });
      },
      ...answers,
    ]);
    await chooseOwner(PEOPLE.qa_lead.name);
    const reads = recordReads();
    await send();
    return { original, reads };
  }

  // @spec UI-PAGE-ERR-024, UI-PAGE-ERR-049
  it('refetches the evaluation', async () => {
    const { reads } = await refused(reopenedForReview());
    expect(recordReads()).toBeGreaterThan(reads);
  });

  // @spec UI-PAGE-ERR-024, UI-PAGE-ERR-049
  it("keeps the dialog editable with the typed reason and shows error.message when reassignSlaOwner is still allowed, and sends nothing by itself", async () => {
    await refused(reopenedForReview());

    const dialog = reassignDialog();
    expect(dialog, 'the dialog stays open').not.toBeNull();
    expect(noLongerSentence(), 'no preserved-text state while the action is allowed').toBeNull();
    const reason = reasonField(dialog);
    expect(reason).toHaveValue(REASON);
    expect(reason.readOnly || reason.disabled, 'the reason stays editable').toBe(false);
    expect(squash(dialog.textContent)).toContain(squash(MESSAGES.attemptNotActive));

    await act(async () => {
      await advance(120_000);
    });
    await settle(20);
    expect(reassignSends(), 'never resent automatically').toHaveLength(1);
  });

  // @spec UI-PAGE-ERR-024, UI-PAGE-ERR-049
  it('re-binds the dialog to the new activeAttempt: the next send names the open attempt on the latest version with the kept reason', async () => {
    const latest = reopenedForReview();
    const { original } = await refused(latest, [actionOk(latest)]);
    expect(latest.activeAttempt.attemptId).not.toBe(original.activeAttempt.attemptId);

    // G157 keeps the reason; the owner choice may be re-checked against the new attempt, so choose it again if it was cleared.
    if (!squash(ownerBox().textContent).includes(squash(PEOPLE.qa_lead.name))) await chooseOwner(PEOPLE.qa_lead.name);
    await send();

    const [first, second] = reassignSends();
    expect(second, 'a second send').toBeTruthy();
    expect(first.body.attemptId).toBe(original.activeAttempt.attemptId);
    expect(second.body.attemptId).toBe(latest.activeAttempt.attemptId);
    expect(second.body.baseVersion).toBe(latest.version);
    expect(second.body.reason).toBe(REASON);
  });

  // @spec UI-PAGE-ERR-025, UI-PAGE-ERR-049
  it('enters the preserved-text state as for INVALID_TRANSITION when reassignSlaOwner is no longer allowed', async () => {
    const { reads } = await refused(closedByOtherLead());
    expect(recordReads(), 'the record is refetched').toBeGreaterThan(reads);

    const dialog = reassignDialog();
    expect(dialog, 'the dirty dialog stays mounted').not.toBeNull();
    const sentence = noLongerSentence(dialog);
    expect(sentence, 'the preserved-text state').not.toBeNull();
    // As the INVALID_TRANSITION row: "{actor} {action} at {time}" from the refetched record's latest timeline entry.
    const why = sentence.slice(NO_LONGER.length);
    expect(why).toContain(OTHER_LEAD.name);
    expect(why).toContain('11:55');
    expect(why).not.toContain(MESSAGES.attemptNotActive);
    expectReadOnly(dialog);
    expect(preservedBlock(REASON), 'the typed reason in PreservedText').not.toBeNull();
    expect(reassignSends()).toHaveLength(1);
  });
});
