// App-level tests for the Delete draft dialog (build slice 4, sub-slice 4c,
// area C5): src/evaluation/dialogs/DeleteDraftDialog.jsx opened from the
// evaluation page's More actions menu. A confirmation dialog that sends
// `deleteDraft` only on its confirm button; a reason input only when the
// actor is not the assigned QAS; each send one intent carrying the bound
// record's `baseVersion` and its own Idempotency-Key, the key reused when the
// same inputs are retried on the same version and renewed when the inputs or
// the version change; a 422 shown in place with every typed value kept; a
// success toast; and the dialog registered with the unsaved-changes guard.
//
// Staged under tests/_pending/unit/evaluation/; the 4c pre-flight moves it
// unchanged to tests/unit/evaluation/, so the imports below are relative to
// that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Action
// Panels: "Each send is one intent with its own Idempotency-Key. A retry of
// the same inputs on the same baseVersion reuses the key; any change to the
// inputs or the base version is a new intent with a new key"; Confirmation
// policy: a confirmation dialog for draft deletion; Dialogs from More actions:
// Delete draft, reason when the actor is not the assigned QAS; panels and
// dialogs registered with the unsaved-changes guard; Results, Errors, and
// Conflicts: the 2xx row with its success toast, 422 VALIDATION_FAILED with
// every typed value kept, the retryable row with inputs kept), the
// evaluation-workflow design (the `deleteDraft` row; `POST
// /api/evaluations/:id/actions/<actionName>` with header Idempotency-Key and
// body `{ baseVersion, ...inputs }`; `requires.reason` for `deleteDraft` when
// the reader is not the assigned QAS), the design-system design (success
// toasts for explicitly invoked actions, E2E-14) and decision G59 in
// docs/research/slice4/decisions-4.md.
//
// Breach documentation on this dialog (G85, UI-PAGE-DIALOG-013) is tested
// with the shared breach fields of area C2; the conflict and error rows other
// than 422 field errors are area C6.
//
// Partial in slice 4: UI-PAGE-CONFIRM-003 is complete here; UI-PAGE-PANEL-036,
// UI-PAGE-INTENT-001 to 004 and EVAL-ACTIONS-009 close only with the panels
// of slices 5 to 10; UI-DS-FEED-003 with the later actions.
//
// The App is the black box (tests/unit/helpers/scoring-fixtures.js
// openScoringForm, which records every request), fake timers at START_ISO
// (Thursday 2026-10-08 12:00 EDT). `allowedActions` entries carry the
// server's object shape `{ action, requires, minLength }`.
//
// DOM contract: the header button "More actions" opens a menu (role menu);
// the dialog is the UI-DS Dialog with role alertdialog with the buttons "Delete
// draft" and "Cancel"; the reason input is a Textarea whose label contains
// "Reason"; a field message is part of the input's accessible description
// and the input carries aria-invalid; toasts are the Toast primitive (each
// with a "Dismiss notification" button, success in the polite role="status"
// region); the unsaved-changes dialog reads "Leave without saving?" with the
// button "Stay".
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ACTION_LABELS } from '../../../src/ui/labels.js';
import { deferred, reply, replyError, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { bannerContaining, pageHeader, PEOPLE, squash, START_ISO, TEXT } from '../../helpers/ui/evaluation-projections.js';
import { closeScoringForm, EVAL_ID, idempotencyKey, neverSubmittedDraft, openScoringForm, settle } from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const HASH = `#/evaluations/${EVAL_ID}`;
const DELETE_PATH = `/api/evaluations/${EVAL_ID}/actions/deleteDraft`;
const RESTORE_PATH = `/api/evaluations/${EVAL_ID}/actions/restoreDraft`;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DELETE = ACTION_LABELS.deleteDraft;
const OTHER_REASON = 'Created against the wrong encounter; the QAS will start again.';
const REASON_MESSAGE = 'Say why this draft is deleted, in at least 10 characters.';
const DIALOG_QUESTION = 'Leave without saving?';

const BLANK_REQUIRES = Object.freeze({
  reason: false,
  comment: false,
  instructions: false,
  breach: false,
  duplicateAcknowledgement: false,
  nextStageOwner: false,
  returnReasonCodes: false,
});

function entry(action, requires = {}) {
  return { action, requires: { ...BLANK_REQUIRES, ...requires }, minLength: null };
}

/** The draft as the assigned QAS reads it. */
function qasDraft(version = 7) {
  return neverSubmittedDraft({ version, allowedActions: [entry('update'), entry('submit'), entry('deleteDraft')] });
}

/** The same draft as an Administrator reads it: Delete draft with a reason. */
function adminDraft(version = 7) {
  return neverSubmittedDraft({ version, allowedActions: [entry('deleteDraft', { reason: true })] });
}

/** The draft after a deletion by `by`, with the restore entry for its reader. */
function deletedDraft({ by = PEOPLE.qas, reason = null, version = 8 } = {}) {
  return neverSubmittedDraft({
    version,
    deleted: { atIso: START_ISO, byUserId: by.id, reason },
    slaAttempts: [],
    activeAttempt: null,
    allowedActions: [entry('restoreDraft')],
  });
}

let current = null;

afterEach(() => {
  closeScoringForm();
  current = null;
});

/** A responder that stores `record` as the server's current version and answers 200 with it. */
function commit(record) {
  return () => {
    current.server.records.set(record.id, record);
    current.server.storeRev += 1;
    return reply(200, { data: record, meta: { storeEpoch: STORE_EPOCH, storeRev: current.server.storeRev } });
  };
}

function validationFailed(fields) {
  return reply(422, {
    error: { code: 'VALIDATION_FAILED', message: 'Check the highlighted fields.', fields, details: { requestId: 'req-delete-validation' } },
  });
}

const storeBusy = () => replyError(503, 'STORE_BUSY', 'The data store is busy. Try again in a moment.');

async function open(role, record, actionResponders = {}) {
  current = await openScoringForm({ role, hash: HASH, records: [record], actionResponders });
  await settle(40);
  return current;
}

/** Choose Delete draft from the header's More actions menu and return the dialog. */
async function openDeleteDialog(user) {
  const trigger = within(pageHeader()).getByRole('button', { name: 'More actions' });
  trigger.focus();
  await user.keyboard('{Enter}');
  await settle(20);
  await user.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: DELETE }));
  await settle(20);
  const dialog = deleteDialog();
  expect(dialog, 'the Delete draft dialog').not.toBeNull();
  return dialog;
}

function deleteDialog() {
  return [...document.querySelectorAll('[role="alertdialog"], [role="dialog"]')].find((d) => within(d).queryByRole('button', { name: DELETE })) ?? null;
}

function reasonField(dialog) {
  return within(dialog).getByRole('textbox', { name: /reason/i });
}

async function typeReason(user, dialog, text) {
  const field = reasonField(dialog);
  await user.click(field);
  await user.paste(text);
  await settle(10);
}

async function confirmDelete(user, dialog) {
  await user.click(within(dialog).getByRole('button', { name: DELETE }));
  await settle(40);
}

function deletes(page) {
  return page.fake.requestsTo('POST', DELETE_PATH);
}

/** The toasts of a toast region ('status' polite, 'alert' assertive), as squashed text. */
function toastTexts(role) {
  return [...document.querySelectorAll(`[role="${role}"]`)]
    .flatMap((region) => [...region.children])
    .filter((el) => el.querySelector('button[aria-label="Dismiss notification"]'))
    .map((el) => squash(el.textContent));
}

describe('the confirmation', () => {
  // @spec UI-PAGE-CONFIRM-003
  it('presents Delete draft as a confirmation dialog that sends nothing until its confirm button, then sends once with no further confirmation', async () => {
    const gate = deferred();
    const page = await open('qas', qasDraft(), { deleteDraft: [gate] });
    const dialog = await openDeleteDialog(page.user);
    expect(dialog.getAttribute('role')).toBe('alertdialog');
    expect(deletes(page)).toHaveLength(0);

    await confirmDelete(page.user, dialog);
    expect(deletes(page)).toHaveLength(1);
    // No second confirmation appeared: the only open dialog is this one.
    expect([...document.querySelectorAll('[role="alertdialog"], [role="dialog"]')]).toEqual([dialog]);

    gate.release(commit(deletedDraft()));
    await settle(40);
    expect(deletes(page)).toHaveLength(1);
  });

  // @spec UI-PAGE-CONFIRM-003
  it('sends nothing when the dialog is cancelled', async () => {
    const page = await open('qas', qasDraft());
    const dialog = await openDeleteDialog(page.user);
    await page.user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await settle(40);
    expect(deleteDialog()).toBeNull();
    expect(deletes(page)).toHaveLength(0);
  });

  // @spec UI-PAGE-CONFIRM-003
  it('is the UI-DS Dialog with role alertdialog: focus inside while open, no close on an outside click, Escape closes it and focus goes to the main region (its menu-item opener has left the page)', async () => {
    const page = await open('qas', qasDraft());
    const dialog = await openDeleteDialog(page.user);
    expect(dialog.getAttribute('role')).toBe('alertdialog');
    expect(dialog.contains(document.activeElement), 'focus moves into the dialog').toBe(true);

    await clickScrim();
    expect(deleteDialog(), 'an outside click keeps the dialog open').toBe(dialog);
    expect(dialog.contains(document.activeElement), 'focus stays in the dialog').toBe(true);

    await page.user.keyboard('{Escape}');
    await settle(40);
    expect(deleteDialog()).toBeNull();
    // UI-DS-OVERLAY-011: the More actions menu item that opened the dialog is gone, so focus goes to #main-content.
    expect(document.activeElement).toBe(document.getElementById('main-content'));
    expect(deletes(page)).toHaveLength(0);
  });
});

/** A whole press on the modal backdrop, dispatched directly (the modal sets pointer-events: none outside it). */
async function clickScrim() {
  await settle(5);
  const target = document.querySelector('[class~="bg-scrim"]');
  expect(target, 'the dialog backdrop').not.toBeNull();
  await act(async () => {
    fireEvent.pointerDown(target);
    fireEvent.mouseDown(target);
    fireEvent.pointerUp(target);
    fireEvent.mouseUp(target);
    fireEvent.click(target);
  });
  await settle(10);
}

describe('the reason input', () => {
  // @spec UI-PAGE-DIALOG-012, UI-PAGE-INTENT-001
  it('offers no reason input to the assigned QAS and sends only the baseVersion', async () => {
    const page = await open('qas', qasDraft(), { deleteDraft: [commit(deletedDraft())] });
    const dialog = await openDeleteDialog(page.user);
    expect(within(dialog).queryAllByRole('textbox')).toHaveLength(0);
    await confirmDelete(page.user, dialog);
    const [sent] = deletes(page);
    expect(sent.body).toEqual({ baseVersion: 7 });
  });

  // @spec UI-PAGE-DIALOG-012, UI-PAGE-INTENT-001
  it('offers a reason input to an Administrator, who is not the assigned QAS, and sends the reason with the baseVersion', async () => {
    const page = await open('administrator', adminDraft(), { deleteDraft: [commit(deletedDraft({ by: PEOPLE.administrator, reason: TEXT.deleteReason }))] });
    const dialog = await openDeleteDialog(page.user);
    expect(reasonField(dialog)).toBeInTheDocument();
    await typeReason(page.user, dialog, TEXT.deleteReason);
    await confirmDelete(page.user, dialog);
    const [sent] = deletes(page);
    expect(sent.body).toEqual({ baseVersion: 7, reason: TEXT.deleteReason });
  });

  // @spec UI-PAGE-DIALOG-012
  it('offers a reason input to an Administrator on a name-only deleteDraft entry, since the reader is not the assigned QAS', async () => {
    const page = await open('administrator', neverSubmittedDraft({ allowedActions: ['deleteDraft'] }), {
      deleteDraft: [commit(deletedDraft({ by: PEOPLE.administrator, reason: TEXT.deleteReason }))],
    });
    const dialog = await openDeleteDialog(page.user);
    expect(reasonField(dialog)).toBeInTheDocument();
    await typeReason(page.user, dialog, TEXT.deleteReason);
    await confirmDelete(page.user, dialog);
    const [sent] = deletes(page);
    expect(sent.body).toEqual({ baseVersion: 7, reason: TEXT.deleteReason });
  });
});

describe('one intent per send', () => {
  // @spec UI-PAGE-INTENT-001, UI-PAGE-INTENT-002
  it('sends the deletion as one intent with the bound version and its own key, and a later restore as another intent with a new key', async () => {
    const page = await open('qas', qasDraft(), {
      deleteDraft: [commit(deletedDraft())],
      restoreDraft: [commit(qasDraft(9))],
    });
    await confirmDelete(page.user, await openDeleteDialog(page.user));
    const [deleteRequest] = deletes(page);
    expect(deleteRequest.body.baseVersion).toBe(7);
    expect(idempotencyKey(deleteRequest)).toMatch(UUID_V4);

    // The page now holds version 8 (deleted); Restore from the banner is a new intent bound to it.
    const banner = bannerContaining('Deleted by');
    expect(banner).not.toBeNull();
    await page.user.click(within(banner).getByRole('button', { name: ACTION_LABELS.restoreDraft }));
    await settle(20);
    const restoreDialog = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find((d) =>
      within(d).queryByRole('button', { name: ACTION_LABELS.restoreDraft }),
    );
    expect(restoreDialog).toBeDefined();
    await page.user.click(within(restoreDialog).getByRole('button', { name: ACTION_LABELS.restoreDraft }));
    await settle(40);
    const restores = page.fake.requestsTo('POST', RESTORE_PATH);
    expect(restores).toHaveLength(1);
    expect(restores[0].body.baseVersion).toBe(8);
    expect(idempotencyKey(restores[0])).toMatch(UUID_V4);
    expect(idempotencyKey(restores[0])).not.toBe(idempotencyKey(deleteRequest));
    expect(deletes(page)).toHaveLength(1);
  });

  // @spec UI-PAGE-INTENT-003
  it('reuses the key when the same inputs are sent again on the same version after a retryable failure, with the inputs kept', async () => {
    const page = await open('administrator', adminDraft(), { deleteDraft: [storeBusy(), commit(deletedDraft({ by: PEOPLE.administrator, reason: TEXT.deleteReason }))] });
    const dialog = await openDeleteDialog(page.user);
    await typeReason(page.user, dialog, TEXT.deleteReason);
    await confirmDelete(page.user, dialog);

    const stillOpen = deleteDialog();
    expect(stillOpen, 'the dialog stays open after the failure').not.toBeNull();
    expect(reasonField(stillOpen)).toHaveValue(TEXT.deleteReason);

    await confirmDelete(page.user, stillOpen);
    const [first, second] = deletes(page);
    expect(deletes(page)).toHaveLength(2);
    expect(second.body).toEqual(first.body);
    expect(idempotencyKey(second)).toBe(idempotencyKey(first));
  });

  // @spec UI-PAGE-INTENT-004
  it('sends a new intent with a new key when the inputs change after a send', async () => {
    const page = await open('administrator', adminDraft(), { deleteDraft: [storeBusy(), commit(deletedDraft({ by: PEOPLE.administrator, reason: OTHER_REASON }))] });
    const dialog = await openDeleteDialog(page.user);
    await typeReason(page.user, dialog, TEXT.deleteReason);
    await confirmDelete(page.user, dialog);

    const field = reasonField(deleteDialog());
    await page.user.clear(field);
    await page.user.click(field);
    await page.user.paste(OTHER_REASON);
    await settle(10);
    await confirmDelete(page.user, deleteDialog());

    const [first, second] = deletes(page);
    expect(second.body).toEqual({ baseVersion: 7, reason: OTHER_REASON });
    expect(idempotencyKey(second)).toMatch(UUID_V4);
    expect(idempotencyKey(second)).not.toBe(idempotencyKey(first));
  });

  // @spec UI-PAGE-INTENT-004, UI-PAGE-INTENT-001
  it('sends a new intent with a new key on the new baseVersion when the record moves after a send', async () => {
    const page = await open('qas', qasDraft(7), { deleteDraft: [storeBusy(), commit(deletedDraft({ version: 9 }))] });
    await confirmDelete(page.user, await openDeleteDialog(page.user));
    expect(deleteDialog(), 'the dialog stays open after the failure').not.toBeNull();

    // Version 8 arrives live; the dialog holds no input, so nothing is dirty and the page takes it.
    await page.replaceRecord(qasDraft(8));
    await confirmDelete(page.user, deleteDialog());

    const [first, second] = deletes(page);
    expect(first.body.baseVersion).toBe(7);
    expect(second.body.baseVersion).toBe(8);
    expect(idempotencyKey(second)).not.toBe(idempotencyKey(first));
  });
});

describe('results', () => {
  // @spec EVAL-ACTIONS-009
  it('shows a 422 field error in place on the dialog and keeps the typed reason', async () => {
    const page = await open('administrator', adminDraft(), { deleteDraft: [validationFailed({ reason: REASON_MESSAGE })] });
    const dialog = await openDeleteDialog(page.user);
    await typeReason(page.user, dialog, TEXT.deleteReason);
    await confirmDelete(page.user, dialog);

    const open422 = deleteDialog();
    expect(open422, 'the dialog stays open').not.toBeNull();
    const field = reasonField(open422);
    expect(field).toHaveValue(TEXT.deleteReason);
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveAccessibleDescription(new RegExp(REASON_MESSAGE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    expect(within(open422).getAllByText(REASON_MESSAGE, { exact: false }).length).toBeGreaterThan(0);
    expect(toastTexts('status').some((t) => t.includes(EVAL_ID))).toBe(false);
    expect(bannerContaining('Deleted by')).toBeNull();
  });

  // @spec UI-DS-FEED-003
  it('confirms a committed deletion with a success toast naming the evaluation, closes the dialog and shows the deleted record', async () => {
    const page = await open('qas', qasDraft(), { deleteDraft: [commit(deletedDraft())] });
    await confirmDelete(page.user, await openDeleteDialog(page.user));

    expect(deleteDialog()).toBeNull();
    expect(toastTexts('status').some((t) => t.includes(EVAL_ID))).toBe(true);
    expect(toastTexts('alert')).toEqual([]);
    expect(bannerContaining('Deleted by'), 'the page shows the returned deleted record').not.toBeNull();
  });
});

describe('the unsaved-changes guard', () => {
  // @spec UI-PAGE-PANEL-036, UI-NAV-DIRTY-003
  it('registers the dialog: a typed reason holds an in-app move behind "Leave without saving?", and Stay keeps the dialog and the reason', async () => {
    const page = await open('administrator', adminDraft());
    const dialog = await openDeleteDialog(page.user);
    await typeReason(page.user, dialog, TEXT.deleteReason);

    await page.navigateTo('#/work');
    const guard = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find((d) => d.textContent.includes(DIALOG_QUESTION));
    expect(guard, 'the unsaved-changes dialog').toBeDefined();

    await page.user.click(within(guard).getByRole('button', { name: 'Stay' }));
    await settle(40);
    expect(window.location.hash).toBe(HASH);
    const kept = deleteDialog();
    expect(kept).not.toBeNull();
    expect(reasonField(kept)).toHaveValue(TEXT.deleteReason);
    expect(deletes(page)).toHaveLength(0);
  });

  // @spec UI-NAV-DIRTY-013, UI-NAV-DIRTY-014
  it.each([
    // Escape is pressed in the reason field; clicking Cancel moves focus to Cancel first.
    ['Escape', async (user) => user.keyboard('{Escape}'), (dialog) => reasonField(dialog)],
    ['Cancel', async (user, dialog) => user.click(within(dialog).getByRole('button', { name: 'Cancel' })), (dialog) => within(dialog).getByRole('button', { name: 'Cancel' })],
  ])('asks "Leave without saving?" before %s closes the dialog holding a typed reason, and Stay keeps it open with focus where it was', async (_how, close, focusedOf) => {
    const page = await open('administrator', adminDraft());
    const dialog = await openDeleteDialog(page.user);
    await typeReason(page.user, dialog, TEXT.deleteReason);
    const field = reasonField(dialog);
    expect(document.activeElement).toBe(field);

    await close(page.user, dialog);
    await settle(40);
    const guard = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find((d) => d.textContent.includes(DIALOG_QUESTION));
    expect(guard, 'the unsaved-changes dialog').toBeDefined();
    // The modal guard hides the dialog behind it from assistive technology, so it is found in the DOM.
    const behind = [...document.querySelectorAll('[role="alertdialog"], [role="dialog"]')].filter((d) => [...d.querySelectorAll('button')].some((b) => b.textContent.trim() === DELETE));
    expect(behind, 'the Delete draft dialog stays while the guard asks').toHaveLength(1);

    await page.user.click(within(guard).getByRole('button', { name: 'Stay' }));
    await settle(40);
    const kept = deleteDialog();
    expect(kept, 'Stay keeps the dialog open').not.toBeNull();
    expect(reasonField(kept)).toHaveValue(TEXT.deleteReason);
    expect(document.activeElement, 'focus back where it was').toBe(focusedOf(kept));
    expect(deletes(page)).toHaveLength(0);
  });

  // @spec UI-PAGE-PANEL-036
  it('lets an in-app move go without the guard while the dialog holds no input', async () => {
    const page = await open('qas', qasDraft());
    await openDeleteDialog(page.user);
    await page.navigateTo('#/work');
    expect([...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].some((d) => d.textContent.includes(DIALOG_QUESTION))).toBe(false);
    expect(window.location.hash).toBe('#/work');
  });
});
