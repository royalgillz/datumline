// App-level tests for the action results of the More actions dialogs (build
// slice 4, sub-slice 4c, area C6): the Delete draft and Restore dialogs
// (src/evaluation/dialogs/) on the evaluation page showing each result the
// shared handler src/evaluation/actionResults.js gives them (G86): the 2xx
// result, VALIDATION_FAILED, DEFAULT_OWNER_INELIGIBLE, the STALE_VERSION
// conflict dialog (src/evaluation/ConflictDialog.jsx) with Review latest and
// Discard my input, INVALID_TRANSITION, NOT_CURRENT_OWNER, FORBIDDEN and
// NOT_FOUND, and the request ID with Copy on every failure. The handler's own
// rules are actionResults.test.js.
//
// Staged under tests/_pending/unit/evaluation/; the 4c pre-flight moves it
// unchanged to tests/unit/evaluation/, so the imports below are relative to
// that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Results,
// Errors, and Conflicts; When an action disappears while the user is typing;
// Action Panels: Dialogs from More actions, Delete draft and Restore), the
// evaluation-workflow design (Endpoints: `POST
// /api/evaluations/:id/actions/<name>` with `{ baseVersion, ...inputs }` and
// an `Idempotency-Key`; `deleteDraft` and `restoreDraft` rules; the error
// table), the design-system design (A11y: field messages from
// `error.fields` and an error summary linking to each field) and decisions
// G86, G88 and G91 in docs/research/slice4/decisions-4.md.
//
// Partial in slice 4: every UI-PAGE-ERR ID cited here (the dialog half; the
// action panels join in slices 5 and 6). The request ID of a
// failed action is UI-PAGE-ERR-047 (G91).
//
// The App is the black box: tests/unit/helpers/scoring-fixtures.js
// openScoringForm serves the record reads from `server.records` and takes
// the record actions from `server.actionQueues` (a responder may change the
// stored record first, so a refetch sees the server's new state). Fake timers
// at START_ISO (Thursday 2026-10-08 12:00 EDT). The Administrator reads the
// QAS's draft in read mode and deletes it with a reason; the QAS deletes an
// own draft from score mode. `allowedActions` entries carry the server's
// shape `{ action, requires, minLength }`.
//
// DOM contract (with MoreActions.test.jsx and changed-remotely-banner.test.jsx):
//   - More actions is the header button "More actions" opening a menu whose
//     items carry the ACTION_LABELS label;
//   - the Delete draft dialog is a ConfirmDialog (role alertdialog) with the
//     Textarea "Reason" when the actor is not the assigned QAS and the
//     confirm button "Delete draft"; the Restore dialog is a dialog with the
//     primary button "Restore" and, when shown, the next-owner Combobox
//     (role combobox);
//   - a field message is linked to its control by aria-describedby, with
//     aria-invalid="true";
//   - a dialog's error summary is the element with data-slot="error-summary"
//     at the top of the dialog, holding a link (href "#{field id}") for each
//     failing field and the text of each general error; it takes focus;
//   - the conflict dialog is a dialog whose text holds "{ID} changed while
//     you were working", with the buttons "Review latest" and "Discard my
//     input";
//   - the preserved-text state is "{action label} is no longer available:
//     {reason}." with UI-DS PreservedText (buttons "Copy text" and
//     "Dismiss");
//   - the record guard message is GUARD_MESSAGE of evaluation-projections.js;
//   - the request ID is offered by a button "Copy request ID";
//   - the success toast is in the polite role="status" region;
//   - the page mode is the `data-page-mode` attribute in main.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ACTION_LABELS, label, STATUS_LABELS, TIMELINE_KIND_LABELS } from '../../../src/ui/labels.js';
import { advance, reply, STORE_EPOCH, userId } from '../../helpers/server/boot-fake-api.js';
import { bodyText } from '../../helpers/server/signin-app-harness.js';
import {
  activeAttemptOf,
  bannerContaining,
  GUARD_MESSAGE,
  mainRegion,
  pageHeader,
  PEOPLE,
  politeTexts,
  squash,
  storedAttempt,
  stubClipboard,
} from '../../helpers/ui/evaluation-projections.js';
import { userAttemptOwner } from '../../helpers/ui/work-item-fixtures.js';
import { closeScoringForm, EVAL_ID, guardDialog, idempotencyKey, neverSubmittedDraft, openScoringForm, scoringFormRoot, settle, topBar } from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const HASH = `#/evaluations/${EVAL_ID}`;
const RECORD_PATH = `/api/evaluations/${EVAL_ID}`;
const DELETE = ACTION_LABELS.deleteDraft;
const RESTORE = ACTION_LABELS.restoreDraft;
/** 11:55 AM EDT on Thursday 2026-10-08, five minutes before START_ISO. */
const CHANGED_AT = '2026-10-08T15:55:00.000Z';
const REASON = 'Created twice for the same call by mistake.';
// userId(9): no directory user holds it (userId(6) is the Ops Lead, whose directory name would be shown).
const QAS_TWO = Object.freeze({ id: userId(9), name: 'Test QAS Two', role: 'qas' });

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

const CREATED = timelineEntry('created', '2026-10-01T17:00:00.000Z', PEOPLE.qas);
const REASSIGNED = timelineEntry('sla_reassigned', CHANGED_AT, PEOPLE.qa_lead, { reason: 'Covering for planned leave.', stageType: 'qas_submission' });
const DELETED = timelineEntry('deleted', CHANGED_AT, PEOPLE.qas);

// ---------------------------------------------------------------------------
// Records

/** The QAS's draft as the Administrator reads it at `version`: Delete draft with a reason. */
function adminDraft({ version = 7, allowedActions = [entry('deleteDraft', { reason: true }, 10)], ...overrides } = {}) {
  return neverSubmittedDraft({ version, allowedActions, timeline: [CREATED], ...overrides });
}

/** The draft after a QA Lead's reassignment at 11:55 AM EDT (version 8), still deletable by the Administrator. */
function adminDraftAfterReassignment(overrides = {}) {
  return adminDraft({ version: 8, updatedByUserId: PEOPLE.qa_lead.id, updatedAtIso: CHANGED_AT, timeline: [CREATED, REASSIGNED], ...overrides });
}

/** The draft after the QAS deleted it at 11:55 AM EDT (version 8), as `allowedActions` gives it to the reader. */
function deletedByQas(allowedActions = [entry('restoreDraft')]) {
  return neverSubmittedDraft({
    version: 8,
    deleted: { atIso: CHANGED_AT, byUserId: PEOPLE.qas.id, reason: null },
    slaAttempts: [],
    activeAttempt: null,
    allowedActions,
    updatedByUserId: PEOPLE.qas.id,
    updatedAtIso: CHANGED_AT,
    timeline: [CREATED, DELETED],
  });
}

/** The Administrator-deleted draft, read by the Administrator with Restore. */
function deletedForRestore() {
  return neverSubmittedDraft({
    version: 8,
    deleted: { atIso: '2026-10-06T17:00:00.000Z', byUserId: PEOPLE.administrator.id, reason: 'Duplicate draft created by mistake for the same call.' },
    slaAttempts: [storedAttempt({ n: 1, stageType: 'qas_submission', owner: PEOPLE.qas, startedAtIso: '2026-10-06T13:00:00.000Z', closedAtIso: '2026-10-06T17:00:00.000Z', closureKind: 'withdrawn' })],
    activeAttempt: null,
    allowedActions: [entry('restoreDraft')],
    timeline: [CREATED],
  });
}

/** The QAS's own draft in score mode. */
function qasDraft(overrides = {}) {
  return neverSubmittedDraft({ version: 7, allowedActions: [entry('update'), entry('submit'), entry('deleteDraft')], timeline: [CREATED], ...overrides });
}

/** The draft after a QA Lead reassigned its QAS stage to Test QAS Two: the QAS lost every action. */
function reassignedToQasTwo() {
  const attempt = storedAttempt({ n: 1, stageType: 'qas_submission', owner: QAS_TWO });
  return neverSubmittedDraft({
    version: 8,
    assignedQasUserId: QAS_TWO.id,
    slaAttempts: [attempt],
    activeAttempt: { ...activeAttemptOf(attempt), currentOwner: userAttemptOwner(QAS_TWO, 1) },
    allowedActions: [],
    updatedByUserId: PEOPLE.qa_lead.id,
    updatedAtIso: CHANGED_AT,
    timeline: [CREATED, REASSIGNED],
  });
}

/** An Administrator view of the draft whose open QAS Submission attempt passed its deadline on Wednesday. */
function overdueAdminDraft() {
  const overdue = storedAttempt({
    n: 1,
    stageType: 'qas_submission',
    owner: PEOPLE.qas,
    startedAtIso: '2026-10-07T13:00:00.000Z',
    dueSoonAtIso: '2026-10-07T17:30:00.000Z',
    deadlineIso: '2026-10-07T22:00:00.000Z',
    followUpAtIso: '2026-10-08T22:00:00.000Z',
  });
  return adminDraftAfterReassignment({
    slaAttempts: [overdue],
    activeAttempt: activeAttemptOf(overdue),
    allowedActions: [entry('deleteDraft', { reason: true, breach: true }, 10)],
  });
}

// ---------------------------------------------------------------------------
// Responses

/** A 2xx action answer carrying `record` as its data. */
function actionOk(record) {
  return reply(200, { data: record, effects: { created: [], changed: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 43, auditEventIds: [], idempotentReplay: false } });
}

function failure(status, code, message, { fields = {}, details = {}, requestId = `req-${code.toLowerCase().replace(/_/g, '-')}` } = {}) {
  return reply(status, { error: { code, message, fields, details: { requestId, ...details } } });
}

// ---------------------------------------------------------------------------
// The page and its dialogs

let app = null;

afterEach(() => {
  closeScoringForm();
  app = null;
});

/** Open the page for `role` on `record`; `queue` is { actionName: responder[] }, a responder may be `(request) => answer`. */
async function open(role, record, queue = {}) {
  app = await openScoringForm({ role, hash: HASH, records: [record] });
  for (const [name, list] of Object.entries(queue)) app.server.actionQueues[name] = [...list];
  await settle(40);
  return app;
}

/** The open dialog (dialog or alertdialog) holding a button named `name`, or null. */
function dialogWithButton(name) {
  return [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find((d) => within(d).queryByRole('button', { name })) ?? null;
}

/** The innermost dialog whose text holds the conflict title, or null. */
function conflictDialog() {
  const title = squash(`${EVAL_ID} changed while you were working`);
  const hits = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].filter((el) => squash(el.textContent).includes(title));
  return hits.find((el) => !hits.some((other) => other !== el && el.contains(other))) ?? null;
}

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

/** Choose `itemLabel` from the header's More actions menu and return its dialog. */
async function openDialog(itemLabel) {
  await click(within(pageHeader()).getByRole('button', { name: 'More actions' }));
  await click(screen.getByRole('menuitem', { name: itemLabel }));
  const dialog = dialogWithButton(itemLabel);
  expect(dialog, `the ${itemLabel} dialog`).not.toBeNull();
  return dialog;
}

function reasonBox(dialog = dialogWithButton(DELETE)) {
  return within(dialog).getByRole('textbox', { name: /Reason/ });
}

/** The Administrator's Delete draft dialog with REASON typed. */
async function adminDeleteDialog(queue, record = adminDraft()) {
  await open('administrator', record, { deleteDraft: queue });
  const dialog = await openDialog(DELETE);
  await type(reasonBox(dialog), REASON);
  return dialog;
}

async function confirmDelete() {
  await click(within(dialogWithButton(DELETE)).getByRole('button', { name: DELETE }));
}

function deleteSends() {
  return app.actions(EVAL_ID, 'deleteDraft');
}

function recordReads() {
  return app.fake.requestsTo('GET', RECORD_PATH).length;
}

function describedText(control) {
  return (control.getAttribute('aria-describedby') ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');
}

function errorSummary(dialog) {
  return dialog.querySelector('[data-slot="error-summary"]');
}

function pageMode() {
  return mainRegion()?.querySelector('[data-page-mode]')?.getAttribute('data-page-mode') ?? null;
}

/** The preserved-text block holding `text`: the smallest element with it and a Copy text button. */
function preservedBlock(text) {
  const hits = [...document.querySelectorAll('div, section')].filter(
    (el) => (el.textContent ?? '').includes(text) && within(el).queryByRole('button', { name: 'Copy text' }) && within(el).queryByRole('button', { name: 'Dismiss' }),
  );
  return hits.find((el) => !hits.some((other) => other !== el && el.contains(other))) ?? null;
}

// ---------------------------------------------------------------------------

describe('a 2xx result', () => {
  // @spec UI-PAGE-ERR-004
  it('replaces the displayed record with the response data, not with a later read', async () => {
    await adminDeleteDialog([(request) => actionOk({ ...deletedByQas([]), deleted: { atIso: CHANGED_AT, byUserId: PEOPLE.administrator.id, reason: request.body.reason } })]);
    // The server's stored record stays the undeleted draft: only the response says the draft is deleted.
    await confirmDelete();

    expect(deleteSends()).toHaveLength(1);
    const banner = bannerContaining('Deleted by');
    expect(banner, 'the deleted banner of the returned record').not.toBeNull();
    expect(banner.textContent).toContain(REASON);
  });

  // @spec UI-PAGE-ERR-005
  it('shows a success toast naming the effect', async () => {
    await adminDeleteDialog([actionOk(deletedByQas([]))]);
    await confirmDelete();
    expect(politeTexts().some((text) => text.includes(EVAL_ID) && /deleted/i.test(text))).toBe(true);
  });

  // @spec UI-PAGE-ERR-006
  it('clears the dialog that sent it and marks its form clean, so leaving asks nothing', async () => {
    await adminDeleteDialog([actionOk(deletedByQas([]))]);
    await confirmDelete();

    expect(dialogWithButton(DELETE), 'the dialog closed').toBeNull();
    await app.navigateTo('#/work');
    expect(guardDialog(), 'no unsaved-changes question').toBeNull();
    expect(window.location.hash).toBe('#/work');
  });

  // @spec UI-PAGE-ERR-007
  it('applies pageModeFor to the new record: the QAS leaves score mode once the draft is deleted', async () => {
    await open('qas', qasDraft(), { deleteDraft: [actionOk(deletedByQas())] });
    expect(pageMode()).toBe('score');
    await openDialog(DELETE);
    await confirmDelete();

    expect(pageMode()).toBe('read');
    expect(scoringFormRoot()).toBeNull();
    expect(bannerContaining('Deleted by')).not.toBeNull();
  });
});

describe('a send held by the breach fields', () => {
  // @spec UI-PAGE-DIALOG-016
  it('says beneath the fields what holds Delete draft and names it as the button description', async () => {
    const dialog = await adminDeleteDialog([], overdueAdminDraft());
    const button = within(dialog).getByRole('button', { name: DELETE });
    expect(button).toBeDisabled();
    const held = describedText(button);
    expect(held).toContain('Delete draft is held until:');
    expect(held).toContain('Choose one of the active breach categories.');
    expect(held).toContain('Explain the delay in at least 10 characters.');
    expect(dialog.textContent, 'the reason is on screen, not only in the description').toContain('Delete draft is held until:');

    await type(within(dialog).getByRole('textbox', { name: /Explanation/ }), 'The draft waited on a fictional call recording.');
    const after = describedText(within(dialogWithButton(DELETE)).getByRole('button', { name: DELETE }));
    expect(after).toContain('Choose one of the active breach categories.');
    expect(after).not.toContain('Explain the delay');
  });

  // @spec UI-PAGE-DIALOG-016
  it('lists a missing reason first, in the server words, while the breach fields hold the send', async () => {
    await open('administrator', overdueAdminDraft(), { deleteDraft: [] });
    const dialog = await openDialog(DELETE);
    const button = within(dialog).getByRole('button', { name: DELETE });
    expect(button).toBeDisabled();
    const held = describedText(button).replace(/\s+/g, ' ');
    expect(held).toMatch(/^Delete draft is held until: Explain the deletion in at least 10 characters\. Choose one of the active breach categories\./);

    await type(reasonBox(dialog), REASON);
    const after = describedText(within(dialogWithButton(DELETE)).getByRole('button', { name: DELETE }));
    expect(after).toContain('Choose one of the active breach categories.');
    expect(after).not.toContain('Explain the deletion');
  });
});

describe('422 VALIDATION_FAILED', () => {
  const MESSAGE = 'Check the highlighted fields.';
  const REASON_MESSAGE = 'Say why the draft is deleted, in at least 10 characters.';
  const GENERAL_MESSAGE = 'The draft changed its program since this dialog opened.';
  const validation = () =>
    failure(422, 'VALIDATION_FAILED', MESSAGE, { fields: { reason: REASON_MESSAGE, 'content.programCode': GENERAL_MESSAGE }, requestId: 'req-delete-validation' });

  // @spec UI-PAGE-ERR-008, UI-PAGE-ERR-002
  it('shows the message at the field the path names and the server message as written', async () => {
    const dialog = await adminDeleteDialog([validation()]);
    await confirmDelete();

    const box = reasonBox(dialog);
    expect(box).toHaveAttribute('aria-invalid', 'true');
    expect(describedText(box)).toContain(REASON_MESSAGE);
    expect(dialog.textContent).toContain(MESSAGE);
  });

  // @spec UI-PAGE-ERR-009
  it('shows an error summary at the top of the dialog linking to each failing field', async () => {
    const dialog = await adminDeleteDialog([validation()]);
    await confirmDelete();

    const summary = errorSummary(dialog);
    expect(summary, 'the error summary').not.toBeNull();
    const box = reasonBox(dialog);
    expect(box.id).not.toBe('');
    const link = within(summary).getByRole('link', { name: new RegExp(REASON_MESSAGE.slice(0, 20)) });
    expect(link.getAttribute('href')).toBe(`#${box.id}`);
    // At the top: the summary comes before the field.
    expect(summary.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  // @spec UI-PAGE-ERR-010
  it('moves focus to the error summary', async () => {
    const dialog = await adminDeleteDialog([validation()]);
    await confirmDelete();
    const summary = errorSummary(dialog);
    expect(summary).not.toBeNull();
    expect(summary.contains(document.activeElement)).toBe(true);
  });

  // @spec UI-PAGE-ERR-011
  it('lists a path with no field in the dialog as a general error in the summary', async () => {
    const dialog = await adminDeleteDialog([validation()]);
    await confirmDelete();
    const summary = errorSummary(dialog);
    expect(summary.textContent).toContain(GENERAL_MESSAGE);
    const links = within(summary).queryAllByRole('link').map((a) => a.getAttribute('href'));
    expect(links).toEqual([`#${reasonBox(dialog).id}`]);
  });

  // @spec UI-PAGE-ERR-012
  it('keeps every typed value', async () => {
    const dialog = await adminDeleteDialog([validation()]);
    await confirmDelete();
    expect(dialogWithButton(DELETE)).toBe(dialog);
    expect(reasonBox(dialog)).toHaveValue(REASON);
  });
});

describe('422 DEFAULT_OWNER_INELIGIBLE', () => {
  // @spec UI-PAGE-ERR-015
  it('shows the next-owner field in the Restore dialog with the message from fields.nextStageOwnerUserId', async () => {
    const message = 'Test QAS is no longer eligible. Choose who takes this draft.';
    await open('administrator', deletedForRestore(), {
      restoreDraft: [
        failure(422, 'DEFAULT_OWNER_INELIGIBLE', 'Choose a new owner to restore this draft.', {
          fields: { nextStageOwnerUserId: message },
          details: { stageType: 'qas_submission', defaultOwnerUserId: PEOPLE.qas.id, reason: 'inactive' },
        }),
      ],
    });
    const dialog = await openDialog(RESTORE);
    expect(within(dialog).queryByRole('combobox'), 'no next-owner field before the refusal').toBeNull();

    await click(within(dialog).getByRole('button', { name: RESTORE }));

    const owner = within(dialogWithButton(RESTORE)).getByRole('combobox');
    expect(owner).toHaveAttribute('aria-invalid', 'true');
    expect(describedText(owner)).toContain(message);
  });
});

describe('409 STALE_VERSION', () => {
  /** The Administrator's dirty Delete draft dialog refused as stale, with `latest` stored and sent as details.latest. */
  async function stale(latest) {
    await adminDeleteDialog([
      () => {
        app.server.records.set(EVAL_ID, latest);
        return failure(409, 'STALE_VERSION', 'This evaluation changed after you opened it.', { details: { latest }, requestId: 'req-delete-stale' });
      },
    ]);
    await confirmDelete();
    return conflictDialog();
  }

  // @spec UI-PAGE-ERR-016
  it('opens the conflict dialog "{ID} changed while you were working" with who, when, the status before and after and the timeline since the base version', async () => {
    const view = await stale(adminDraftAfterReassignment());
    expect(view, 'the conflict dialog').not.toBeNull();
    const text = squash(view.textContent);
    expect(text).toContain(squash(PEOPLE.qa_lead.name));
    expect(view.textContent).toMatch(/11:55\s*AM/);
    expect(text).toContain(squash(label(STATUS_LABELS, 'draft')));
    expect(text).toContain(squash(TIMELINE_KIND_LABELS.sla_reassigned));
    expect(text, 'the entry from before the base version is not part of the change').not.toContain(squash(TIMELINE_KIND_LABELS.created));
  });

  // @spec UI-PAGE-ERR-017
  it('offers Review latest and Discard my input', async () => {
    const view = await stale(adminDraftAfterReassignment());
    expect(within(view).getByRole('button', { name: 'Review latest' })).toBeEnabled();
    expect(within(view).getByRole('button', { name: 'Discard my input' })).toBeEnabled();
  });

  // @spec UI-PAGE-ERR-018, UI-PAGE-ERR-020
  it('on Review latest re-binds the dialog to the latest record and sends a new intent on its version', async () => {
    const view = await stale(adminDraftAfterReassignment());
    app.server.actionQueues.deleteDraft = [actionOk(deletedByQas([]))];

    await click(within(view).getByRole('button', { name: 'Review latest' }));
    expect(conflictDialog()).toBeNull();
    const dialog = dialogWithButton(DELETE);
    expect(dialog, 'the Delete draft dialog stays open').not.toBeNull();
    expect(reasonBox(dialog)).toHaveValue(REASON);

    await confirmDelete();
    const sends = deleteSends();
    expect(sends).toHaveLength(2);
    expect(sends[0].body.baseVersion).toBe(7);
    expect(sends[1].body.baseVersion).toBe(8);
    expect(sends[1].body.reason).toBe(REASON);
    expect(idempotencyKey(sends[1])).toBeTruthy();
    expect(idempotencyKey(sends[1])).not.toBe(idempotencyKey(sends[0]));
  });

  // @spec UI-PAGE-ERR-019
  it('on Review latest keeps the typed reason and re-checks the inputs against the latest requires (breach now required)', async () => {
    const view = await stale(overdueAdminDraft());
    await click(within(view).getByRole('button', { name: 'Review latest' }));

    const dialog = dialogWithButton(DELETE);
    expect(reasonBox(dialog)).toHaveValue(REASON);
    expect(within(dialog).getByRole('combobox', { name: /Breach category/i }), 'the breach fields the latest record requires').toBeTruthy();
    expect(within(dialog).getByRole('button', { name: DELETE }), 'held until the breach fields are filled').toBeDisabled();
    expect(deleteSends()).toHaveLength(1);
  });

  // @spec UI-PAGE-ERR-021
  it('on Review latest with Delete draft no longer allowed enters the preserved-text state with the typed reason', async () => {
    const view = await stale(deletedByQas());
    await click(within(view).getByRole('button', { name: 'Review latest' }));

    expect(bodyText()).toContain(`${DELETE} is no longer available:`);
    expect(preservedBlock(REASON), 'the typed reason in PreservedText').not.toBeNull();
    expect(enabledButtonsNamed(DELETE)).toHaveLength(0);
    expect(deleteSends()).toHaveLength(1);
  });

  // @spec UI-PAGE-ERR-022
  it('on Discard my input clears the inputs and re-binds the dialog to the latest record', async () => {
    const view = await stale(adminDraftAfterReassignment());
    app.server.actionQueues.deleteDraft = [actionOk(deletedByQas([]))];

    await click(within(view).getByRole('button', { name: 'Discard my input' }));
    expect(conflictDialog()).toBeNull();
    const dialog = dialogWithButton(DELETE);
    expect(dialog).not.toBeNull();
    expect(reasonBox(dialog)).toHaveValue('');

    const fresh = 'Duplicate of EV-1033 for the same call.';
    await type(reasonBox(dialog), fresh);
    await confirmDelete();
    const sends = deleteSends();
    expect(sends).toHaveLength(2);
    expect(sends[1].body).toMatchObject({ baseVersion: 8, reason: fresh });
  });

  // @spec UI-NAV-SAVE-008
  it('reopens the conflict view when the user picks the conflicted Delete draft entry in the Save status popover', async () => {
    const view = await stale(adminDraftAfterReassignment());
    await click(within(view).getByRole('button', { name: 'Review latest' }));
    expect(conflictDialog()).toBeNull();

    // The modal dialog sets pointer-events: none outside itself; the popover entry's own handler is under test, so the clicks are dispatched directly.
    await act(async () => {
      fireEvent.click(within(topBar()).getByRole('button', { name: /Needs review/ }));
    });
    await settle(40);
    const popover = screen.getByRole('dialog', { name: 'Changes that need review' });
    await act(async () => {
      fireEvent.click(within(popover).getByRole('link', { name: EVAL_ID }));
    });
    await settle(40);

    const again = conflictDialog();
    expect(again, 'the conflict view is open again').not.toBeNull();
    expect(squash(again.textContent)).toContain(squash(TIMELINE_KIND_LABELS.sla_reassigned));
    expect(deleteSends(), 'picking the entry sends nothing').toHaveLength(1);

    await click(within(again).getByRole('button', { name: 'Review latest' }));
    expect(conflictDialog()).toBeNull();
    expect(dialogWithButton(DELETE), 'the Delete draft dialog stays open').not.toBeNull();
    expect(reasonBox(dialogWithButton(DELETE))).toHaveValue(REASON);
  });

  // @spec UI-PAGE-ERR-023
  it('never sends the refused action again by itself', async () => {
    await stale(adminDraftAfterReassignment());
    expect(deleteSends()).toHaveLength(1);
    await act(async () => {
      await advance(120_000);
    });
    await settle(20);
    expect(deleteSends()).toHaveLength(1);
  });
});

function enabledButtonsNamed(name) {
  return screen.queryAllByRole('button', { name }).filter((b) => !b.disabled && b.getAttribute('aria-disabled') !== 'true');
}

describe('409 INVALID_TRANSITION', () => {
  const MESSAGE = 'This action is not allowed in the current state.';

  /** The QAS deleted the draft while the Administrator typed: the server state changes, then refuses. */
  async function refused() {
    await adminDeleteDialog([
      () => {
        app.server.records.set(EVAL_ID, deletedByQas([entry('restoreDraft')]));
        return failure(409, 'INVALID_TRANSITION', MESSAGE, { details: { deleted: true, allowedFrom: ['draft'] } });
      },
    ]);
    const reads = recordReads();
    await confirmDelete();
    return reads;
  }

  // @spec UI-PAGE-ERR-024
  it('refetches the evaluation', async () => {
    const readsBefore = await refused();
    expect(recordReads()).toBeGreaterThan(readsBefore);
  });

  // @spec UI-PAGE-ERR-025
  it('enters the preserved-text state with "{actor} {action} at {time}" from the refetched record\'s latest timeline entry', async () => {
    await refused();
    const text = bodyText();
    const sentence = new RegExp(`${DELETE} is no longer available: ${PEOPLE.qas.name} [^.]* at 11:55\\s*AM[^.]*\\.`);
    expect(text).toMatch(sentence);
    expect(text.match(sentence)[0]).not.toContain(MESSAGE);
    expect(preservedBlock(REASON), 'the typed reason in PreservedText').not.toBeNull();
    expect(deleteSends()).toHaveLength(1);
  });
});

describe('403 NOT_CURRENT_OWNER', () => {
  async function refused() {
    await open('qas', qasDraft(), {
      deleteDraft: [
        () => {
          app.server.records.set(EVAL_ID, reassignedToQasTwo());
          return failure(403, 'NOT_CURRENT_OWNER', 'Another user now owns this stage.');
        },
      ],
    });
    await openDialog(DELETE);
    const reads = recordReads();
    await confirmDelete();
    return reads;
  }

  // @spec UI-PAGE-ERR-026
  it('shows "{owner} now owns this stage." with the owner from the refetched record', async () => {
    await refused();
    expect(bodyText()).toContain(`${QAS_TWO.name} now owns this stage.`);
  });

  // @spec UI-PAGE-ERR-027
  it('refetches the evaluation and, with the action gone, offers it no more', async () => {
    const readsBefore = await refused();
    expect(recordReads()).toBeGreaterThan(readsBefore);
    expect(enabledButtonsNamed(DELETE)).toHaveLength(0);
    expect(deleteSends()).toHaveLength(1);
  });
});

describe('403 FORBIDDEN and 404 NOT_FOUND', () => {
  const cases = [
    ['FORBIDDEN', 403, 'You do not have access to this evaluation.'],
    ['NOT_FOUND', 404, 'Evaluation not found.'],
  ];

  // @spec UI-PAGE-ERR-028, UI-PAGE-ERR-029
  it.each(cases)('on %s keeps the user on the page with the record guard in the record column and the dirty dialog in its preserved-text state', async (code, status, message) => {
    await adminDeleteDialog([
      () => {
        app.server.records.delete(EVAL_ID);
        return failure(status, code, message);
      },
    ]);
    await confirmDelete();

    expect(window.location.hash).toBe(HASH);
    expect(bodyText()).toContain(GUARD_MESSAGE);
    expect(mainRegion().querySelector('#summary'), 'the record column is replaced').toBeNull();
    expect(bodyText()).toContain(`${DELETE} is no longer available: ${message}`);
    expect(preservedBlock(REASON), 'the typed reason in PreservedText').not.toBeNull();
    expect(guardDialog()).toBeNull();
  });

  // @spec UI-PAGE-ERR-028
  it.each(cases)('on %s with a clean dialog still keeps the user on the page with the record guard', async (code, status, message) => {
    await open('qas', qasDraft(), {
      deleteDraft: [
        () => {
          app.server.records.delete(EVAL_ID);
          return failure(status, code, message);
        },
      ],
    });
    await openDialog(DELETE);
    await confirmDelete();
    await settle(40);

    expect(window.location.hash).toBe(HASH);
    expect(bodyText()).toContain(GUARD_MESSAGE);
    expect(mainRegion().querySelector('#summary')).toBeNull();
  });
});

describe('the request ID of a failed action', () => {
  // @spec UI-PAGE-ERR-047
  it.each([
    ['VALIDATION_FAILED', () => failure(422, 'VALIDATION_FAILED', 'Check the highlighted fields.', { fields: { reason: 'Too short.' }, requestId: 'req-copy-validation' }), 'req-copy-validation'],
    ['INVALID_TRANSITION', () => failure(409, 'INVALID_TRANSITION', 'This action is not allowed in the current state.', { requestId: 'req-copy-transition' }), 'req-copy-transition'],
    ['STALE_VERSION', () => failure(409, 'STALE_VERSION', 'This evaluation changed after you opened it.', { details: { latest: adminDraftAfterReassignment() }, requestId: 'req-copy-stale' }), 'req-copy-stale'],
    ['FORBIDDEN', () => failure(403, 'FORBIDDEN', 'You do not have access to this evaluation.', { requestId: 'req-copy-forbidden' }), 'req-copy-forbidden'],
  ])('offers the request ID of %s with Copy request ID', async (_code, answer, requestId) => {
    await adminDeleteDialog([answer()]);
    // After the page opens: userEvent.setup() in the harness replaces navigator.clipboard with its own stub.
    const clipboard = stubClipboard();
    try {
      await confirmDelete();

      const copies = screen.queryAllByRole('button', { name: /Copy request ID/ });
      expect(copies.length, 'a Copy request ID button').toBeGreaterThan(0);
      await click(copies.at(-1));
      expect(clipboard.writeText).toHaveBeenCalledWith(requestId);
    } finally {
      clipboard.restore();
    }
  });
});
