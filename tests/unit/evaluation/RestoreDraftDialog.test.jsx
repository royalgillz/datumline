// App-level tests for the Restore dialog (build slice 4, sub-slice 4c, area
// C5): src/evaluation/dialogs/RestoreDraftDialog.jsx opened from the deleted
// banner or the More actions menu of a soft-deleted draft. It sends
// `restoreDraft` on its named primary button with no further confirmation;
// for an Administrator only, and only while the `restoreDraft` entry's
// `requires.nextStageOwner` is true, it offers the next-owner Combobox of the
// QAS that SLA's `eligibleOwnersFor(evaluation, "qas_submission", directory)`
// lists, sent as `nextStageOwnerUserId` (decision G93: verified here on
// fixture records; the Playwright scenario waits for slice 10). Each send is
// one intent with the bound `baseVersion` and its own key; a 422 shows in
// place with the choice kept; a committed restore shows a success toast; and
// the dialog is registered with the unsaved-changes guard.
//
// Staged under tests/_pending/unit/evaluation/; the 4c pre-flight moves it
// unchanged to tests/unit/evaluation/, so the imports below are relative to
// that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Dialogs
// from More actions: Restore, "for an Administrator only, the next-owner
// Combobox ... shown when requires.nextStageOwner is true ... A QAS
// restoring their own draft never sees the field"; Confirmation policy;
// Action Panels item 5 and the intent rule; Results, Errors, and Conflicts:
// the 2xx and 422 VALIDATION_FAILED rows), the evaluation-workflow design
// (the `restoreDraft` row: `nextStageOwnerUserId` from an Administrator only;
// `requires.nextStageOwner` true when the default owner is ineligible), the
// SLA design (`eligibleOwnersFor`: active users of the stage's role in the
// program, in directory order), the design-system design (success toasts,
// E2E-14) and decisions G59 and G93 in docs/research/slice4/decisions-4.md.
//
// Partial in slice 4: UI-PAGE-CONFIRM-006 (the Correct and Reassign dialogs
// of slices 7 and 10), EVAL-ACTIONS-009 and 013, SLA-UI-006 and 017 (the panels and the other
// dialogs), UI-PAGE-INTENT-001 and 002, UI-PAGE-PANEL-036 and UI-DS-FEED-003
// (the later panels and dialogs). UI-PAGE-DIALOG-014 closes here on fixture
// records (decision G93 (a)); its Playwright scenario comes with slice 10.
//
// The App is the black box (tests/unit/helpers/scoring-fixtures.js
// openScoringForm), fake timers at START_ISO (Thursday 2026-10-08 12:00 EDT).
// The client directory is the bootstrap's users: the six role users plus the
// inactive former QAS (tests/helpers/ui/evaluation-projections.js DIRECTORY).
//
// DOM contract: the deleted banner holds a button "Restore"; the dialog is
// a dialog whose primary button is "Restore"; the next-owner field is the
// dialog's only combobox (UI-DS Combobox, its choices role option in a
// popover); a field message is part of the control's accessible description;
// toasts carry a "Dismiss notification" button (success in the polite
// role="status" region); the unsaved-changes dialog reads "Leave without
// saving?" with the button "Stay".
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { eligibleOwnersFor } from '../../../src/domain/sla.js';
import { ACTION_LABELS } from '../../../src/ui/labels.js';
import { reply, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { bannerContaining, DIRECTORY, pageHeader, PEOPLE, squash, storedAttempt, TEXT } from '../../helpers/ui/evaluation-projections.js';
import { closeScoringForm, EVAL_ID, idempotencyKey, neverSubmittedDraft, openScoringForm, settle } from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const HASH = `#/evaluations/${EVAL_ID}`;
const RESTORE_PATH = `/api/evaluations/${EVAL_ID}/actions/restoreDraft`;
const RESTORE = ACTION_LABELS.restoreDraft;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const OWNER_MESSAGE = 'Choose an active QAS in this program.';
const DIALOG_QUESTION = 'Leave without saving?';
const FORMER_QAS = DIRECTORY.find((u) => u.role === 'qas' && u.status === 'inactive');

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

/**
 * A draft an Administrator deleted on Oct 6, 2026, read at version 8.
 *   assigned       the assigned QAS (the inactive former QAS makes the
 *                  default owner ineligible);
 *   nextStageOwner the `restoreDraft` entry's `requires.nextStageOwner`.
 */
function deletedDraft({ assigned = PEOPLE.qas, nextStageOwner = false } = {}) {
  return neverSubmittedDraft({
    version: 8,
    assignedQasUserId: assigned.id,
    deleted: { atIso: '2026-10-06T17:00:00.000Z', byUserId: PEOPLE.administrator.id, reason: TEXT.deleteReason },
    slaAttempts: [storedAttempt({ n: 1, stageType: 'qas_submission', owner: assigned, startedAtIso: '2026-10-06T13:00:00.000Z', closedAtIso: '2026-10-06T17:00:00.000Z', closureKind: 'withdrawn' })],
    activeAttempt: null,
    allowedActions: [entry('restoreDraft', { nextStageOwner })],
  });
}

/** The live draft a restore returns, assigned to `assigned`. */
function restoredDraft(assigned = PEOPLE.qas) {
  return neverSubmittedDraft({ version: 9, assignedQasUserId: assigned.id, allowedActions: [entry('deleteDraft', { reason: true })] });
}

let current = null;

afterEach(() => {
  closeScoringForm();
  current = null;
});

function commit(record) {
  return () => {
    current.server.records.set(record.id, record);
    current.server.storeRev += 1;
    return reply(200, { data: record, meta: { storeEpoch: STORE_EPOCH, storeRev: current.server.storeRev } });
  };
}

function validationFailed(fields) {
  return reply(422, {
    error: { code: 'VALIDATION_FAILED', message: 'Check the highlighted fields.', fields, details: { requestId: 'req-restore-validation' } },
  });
}

async function open(role, record, actionResponders = {}) {
  current = await openScoringForm({ role, hash: HASH, records: [record], actionResponders });
  await settle(40);
  return current;
}

function restoreDialog() {
  return [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find((d) => within(d).queryByRole('button', { name: RESTORE })) ?? null;
}

/** Open the Restore dialog from the deleted banner. */
async function openFromBanner(user) {
  const banner = bannerContaining('Deleted by');
  expect(banner, 'the deleted banner').not.toBeNull();
  await user.click(within(banner).getByRole('button', { name: RESTORE }));
  await settle(20);
  const dialog = restoreDialog();
  expect(dialog, 'the Restore dialog').not.toBeNull();
  return dialog;
}

/** Open the Restore dialog from the header's More actions menu. */
async function openFromMenu(user) {
  const trigger = within(pageHeader()).getByRole('button', { name: 'More actions' });
  trigger.focus();
  await user.keyboard('{Enter}');
  await settle(20);
  await user.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: RESTORE }));
  await settle(20);
  const dialog = restoreDialog();
  expect(dialog, 'the Restore dialog').not.toBeNull();
  return dialog;
}

async function chooseOwner(user, dialog, name) {
  await user.click(within(dialog).getByRole('combobox'));
  await settle(10);
  await user.click(within(document.body).getByRole('option', { name }));
  await settle(20);
}

async function sendRestore(user, dialog) {
  await user.click(within(dialog).getByRole('button', { name: RESTORE }));
  await settle(40);
}

function restores(page) {
  return page.fake.requestsTo('POST', RESTORE_PATH);
}

function toastTexts(role) {
  return [...document.querySelectorAll(`[role="${role}"]`)]
    .flatMap((region) => [...region.children])
    .filter((el) => el.querySelector('button[aria-label="Dismiss notification"]'))
    .map((el) => squash(el.textContent));
}

describe('sending', () => {
  // @spec UI-PAGE-CONFIRM-006, UI-PAGE-INTENT-001, UI-PAGE-INTENT-002
  it('sends restoreDraft on its named Restore button with no further ConfirmDialog, as one intent on the bound version with its own key', async () => {
    const page = await open('administrator', deletedDraft(), { restoreDraft: [commit(restoredDraft())] });
    const dialog = await openFromBanner(page.user);
    expect(restores(page)).toHaveLength(0);

    await sendRestore(page.user, dialog);
    expect(document.querySelector('[role="alertdialog"]'), 'no confirmation dialog').toBeNull();
    expect(restores(page)).toHaveLength(1);
    const [sent] = restores(page);
    expect(sent.body).toEqual({ baseVersion: 8 });
    expect(idempotencyKey(sent)).toMatch(UUID_V4);
  });

  // @spec UI-PAGE-CONFIRM-006
  it('sends on the named button the same way when the dialog was opened from More actions', async () => {
    const page = await open('administrator', deletedDraft(), { restoreDraft: [commit(restoredDraft())] });
    await sendRestore(page.user, await openFromMenu(page.user));
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(restores(page)).toHaveLength(1);
  });
});

describe('the next-owner choice', () => {
  // @spec UI-PAGE-DIALOG-014, SLA-UI-006, SLA-UI-017, EVAL-ACTIONS-013
  it('offers an Administrator the eligible QAS of the program when requires.nextStageOwner is true, and sends the choice as nextStageOwnerUserId', async () => {
    const record = deletedDraft({ assigned: FORMER_QAS, nextStageOwner: true });
    const expected = eligibleOwnersFor(record, 'qas_submission', DIRECTORY).map((owner) => owner.ownerNameSnapshot);
    expect(expected.length).toBeGreaterThan(0);
    expect(expected).not.toContain(FORMER_QAS.name);

    const page = await open('administrator', record, { restoreDraft: [commit(restoredDraft(PEOPLE.qas))] });
    const dialog = await openFromBanner(page.user);
    const combobox = within(dialog).getByRole('combobox');
    await page.user.click(combobox);
    await settle(10);
    const offered = within(document.body)
      .getAllByRole('option')
      .map((option) => squash(option.textContent));
    expect(offered).toEqual(expected.map(squash));
    expect(offered).not.toContain(squash(FORMER_QAS.name));
    expect(offered).not.toContain(squash(PEOPLE.qa_lead.name));
    await page.user.keyboard('{Escape}');
    await settle(10);

    await chooseOwner(page.user, restoreDialog(), PEOPLE.qas.name);
    await sendRestore(page.user, restoreDialog());
    const [sent] = restores(page);
    expect(sent.body).toEqual({ baseVersion: 8, nextStageOwnerUserId: PEOPLE.qas.id });
  });

  // @spec EVAL-ACTIONS-013, SLA-UI-017, UI-PAGE-DIALOG-014
  it('does not offer the field to an Administrator while the default owner is eligible, and sends no nextStageOwnerUserId', async () => {
    const page = await open('administrator', deletedDraft({ nextStageOwner: false }), { restoreDraft: [commit(restoredDraft())] });
    const dialog = await openFromBanner(page.user);
    expect(within(dialog).queryAllByRole('combobox')).toHaveLength(0);
    await sendRestore(page.user, dialog);
    expect(restores(page)[0].body).not.toHaveProperty('nextStageOwnerUserId');
  });

  // @spec UI-PAGE-DIALOG-014, SLA-UI-017
  it('never offers the field to a QAS restoring their own draft, even when the entry reports requires.nextStageOwner', async () => {
    const page = await open('qas', deletedDraft({ nextStageOwner: true }), { restoreDraft: [commit(restoredDraft())] });
    const dialog = await openFromBanner(page.user);
    expect(within(dialog).queryAllByRole('combobox')).toHaveLength(0);
    await sendRestore(page.user, dialog);
    expect(restores(page)[0].body).toEqual({ baseVersion: 8 });
  });
});

describe('results', () => {
  // @spec EVAL-ACTIONS-009
  it('shows a 422 field error at the next-owner field and keeps the chosen owner', async () => {
    const page = await open('administrator', deletedDraft({ assigned: FORMER_QAS, nextStageOwner: true }), {
      restoreDraft: [validationFailed({ nextStageOwnerUserId: OWNER_MESSAGE })],
    });
    const dialog = await openFromBanner(page.user);
    await chooseOwner(page.user, dialog, PEOPLE.qas.name);
    await sendRestore(page.user, restoreDialog());

    const after = restoreDialog();
    expect(after, 'the dialog stays open').not.toBeNull();
    const combobox = within(after).getByRole('combobox');
    expect(combobox).toHaveTextContent(PEOPLE.qas.name);
    expect(combobox).toHaveAccessibleDescription(new RegExp(OWNER_MESSAGE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    expect(bannerContaining('Deleted by'), 'the record is still deleted').not.toBeNull();
    expect(toastTexts('status').some((t) => t.includes(EVAL_ID))).toBe(false);
  });

  // @spec UI-DS-FEED-003
  it('confirms a committed restore with a success toast naming the evaluation and shows the restored record', async () => {
    const page = await open('administrator', deletedDraft(), { restoreDraft: [commit(restoredDraft())] });
    await sendRestore(page.user, await openFromBanner(page.user));

    expect(restoreDialog()).toBeNull();
    expect(toastTexts('status').some((t) => t.includes(EVAL_ID))).toBe(true);
    expect(toastTexts('alert')).toEqual([]);
    expect(bannerContaining('Deleted by'), 'the deleted banner is gone').toBeNull();
  });
});

describe('the unsaved-changes guard', () => {
  // @spec UI-PAGE-PANEL-036, UI-NAV-DIRTY-003
  it('registers the dialog: a chosen next owner holds an in-app move behind "Leave without saving?", and Stay keeps the choice', async () => {
    const page = await open('administrator', deletedDraft({ assigned: FORMER_QAS, nextStageOwner: true }));
    await chooseOwner(page.user, await openFromBanner(page.user), PEOPLE.qas.name);

    await page.navigateTo('#/work');
    const guard = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find((d) => d.textContent.includes(DIALOG_QUESTION));
    expect(guard, 'the unsaved-changes dialog').toBeDefined();
    await page.user.click(within(guard).getByRole('button', { name: 'Stay' }));
    await settle(40);

    expect(window.location.hash).toBe(HASH);
    const kept = restoreDialog();
    expect(kept).not.toBeNull();
    expect(within(kept).getByRole('combobox')).toHaveTextContent(PEOPLE.qas.name);
    expect(restores(page)).toHaveLength(0);
  });
});
