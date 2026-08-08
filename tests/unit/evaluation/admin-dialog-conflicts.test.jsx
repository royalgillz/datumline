// App-level tests for the conflict, refusal and record-guard results of the
// Reopen, Correct encounter date and time and Correct Care Navigator dialogs
// (build slice 10, sub-slice 10b, area B10), through useActionDialog and the
// shared handleActionResult. Covered here: 409 STALE_VERSION (the conflict
// dialog "{ID} changed while you were working" with Review latest and Discard
// my input; Review latest re-binding with the typed inputs kept and the next
// send a new intent on the latest version, or the preserved-text state when
// the action is gone; Discard clearing and re-binding; never an automatic
// retry); 409 INVALID_TRANSITION (the refetch and the preserved-text state
// with the reason from the refetched record's latest timeline entry); 404
// NOT_FOUND and 403 FORBIDDEN (the record guard on the page, the dirty dialog
// kept in its preserved-text state, no forced navigation); and Review changes
// from the changed-remotely notice a dirty dialog repeats.
//
// Staged under tests/_pending/slice10/unit/evaluation/; the 10b pre-flight
// moves it to tests/unit/evaluation/ by removing the `_pending/slice10/`
// segment, so the imports below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Results,
// Errors, and Conflicts: the STALE_VERSION, INVALID_TRANSITION, FORBIDDEN and
// NOT_FOUND rows; When an action disappears while the user is typing; the
// changed-remotely banner repeated in a dirty dialog) and decision G244 in
// docs/research/slice10/decisions-10.md.
//
// Markers: every UI-PAGE ERR and BANNER ID cited is the slice-10 dialogs'
// half of a spec owned by an earlier plan; they close at the 10b marker pass
// (G220).
//
// DOM contract: as ReopenDialog.test.jsx; the conflict dialog is the dialog
// whose text holds "{ID} changed while you were working", with the buttons
// "Review latest" and "Discard my input"; the record guard message is
// GUARD_MESSAGE of evaluation-projections.js.
//
// Vitest project 'ui' (jsdom), fake timers at START_ISO. Test data only:
// every name and ID is fictional.

import { act, fireEvent, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ACTION_LABELS } from '../../../src/ui/labels.js';
import { replyError } from '../../helpers/server/boot-fake-api.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import {
  adminEntries,
  afterReopen,
  bodyHas,
  chooseDestination,
  closeAdminPage,
  closedForAdmin,
  commitRecord,
  CORRECTION_REASON,
  COPY,
  dialogWithButton,
  EVAL_ID,
  openAdminPage,
  openEncounterDialog,
  openReopenDialog,
  PEOPLE,
  preservedBlockWith,
  REOPEN_REASON,
  typeReason,
} from '../../helpers/ui/admin-dialog-projections.js';
import { GUARD_MESSAGE } from '../../helpers/ui/evaluation-projections.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';

vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const CONFLICT_TITLE = `${EVAL_ID} changed while you were working`;
const NO_LONGER = `${ACTION_LABELS.adminReopen} is no longer available:`;
const confirmName = COPY.reopenButton(EVAL_ID);

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeAdminPage();
});

/** The Reopen dialog, found by its destination radio (its confirm button is renamed after some failures). */
function reopenDialog() {
  const all = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].filter((d) => within(d).queryByRole('radio', { name: 'QA Lead Review', hidden: true }));
  return all.at(-1) ?? null;
}

function conflictDialog() {
  const hits = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].filter((d) => (d.textContent ?? '').includes(CONFLICT_TITLE));
  return hits.find((d) => !hits.some((o) => o !== d && d.contains(o))) ?? null;
}

async function typeAndReopen(page, destination = 'qa_lead_review') {
  const dialog = await openReopenDialog(page.user);
  await chooseDestination(page.user, dialog, destination);
  await typeReason(page.user, dialog);
  await page.user.click(within(dialog).getByRole('button', { name: confirmName }));
  await settle(40);
}

/** The same closed record changed by a QA Lead correction: version 8, Reopen still allowed. */
function changedByLead(allowedActions = adminEntries()) {
  return closedForAdmin({ version: 8, updatedByUserId: PEOPLE.qa_lead.id, allowedActions });
}

function stale(latest) {
  return replyError(409, 'STALE_VERSION', 'This evaluation changed while you were working.', { latest, requestId: 'req-stale' });
}

describe('409 STALE_VERSION', () => {
  // @spec UI-PAGE-ERR-016, UI-PAGE-ERR-017, UI-PAGE-ERR-023
  it('opens "{ID} changed while you were working" with Review latest and Discard my input, and never retries by itself', async () => {
    const page = await openAdminPage({ records: [closedForAdmin()], actions: { adminReopen: [stale(changedByLead())] } });
    await typeAndReopen(page);
    const conflict = conflictDialog();
    expect(conflict, 'the conflict dialog').not.toBeNull();
    expect(within(conflict).getByRole('button', { name: 'Review latest' })).toBeTruthy();
    expect(within(conflict).getByRole('button', { name: 'Discard my input' })).toBeTruthy();
    expect(conflict.textContent).toContain(PEOPLE.qa_lead.name);
    await settle(200);
    expect(page.sends('adminReopen')).toHaveLength(1);
  });

  // @spec UI-PAGE-ERR-018, UI-PAGE-ERR-019, UI-PAGE-ERR-020
  it('Review latest re-binds to details.latest with the inputs kept, and the next send is a new intent on the latest version', async () => {
    const latest = changedByLead();
    const page = await openAdminPage({ records: [closedForAdmin()], actions: { adminReopen: [stale(latest), commitRecord(afterReopen(latest))] } });
    await typeAndReopen(page);
    await page.user.click(within(conflictDialog()).getByRole('button', { name: 'Review latest' }));
    await settle(40);

    const dialog = reopenDialog();
    expect(dialog).not.toBeNull();
    expect(within(dialog).getByRole('textbox', { name: /reason/i })).toHaveValue(REOPEN_REASON);
    expect(within(dialog).getByRole('radio', { name: 'QA Lead Review' })).toBeChecked();
    await page.user.click(within(dialog).getByRole('button', { name: confirmName }));
    await settle(40);

    const [first, second] = page.sends('adminReopen');
    expect(second.body).toEqual({ ...first.body, baseVersion: 8 });
    expect(second.headers['idempotency-key']).not.toBe(first.headers['idempotency-key']);
  });

  // @spec UI-PAGE-ERR-021
  it('Review latest enters the preserved-text state when the latest record no longer allows Reopen', async () => {
    const page = await openAdminPage({ records: [closedForAdmin()], actions: { adminReopen: [stale(changedByLead(adminEntries({ reopen: false })))] } });
    await typeAndReopen(page);
    await page.user.click(within(conflictDialog()).getByRole('button', { name: 'Review latest' }));
    await settle(40);
    expect(bodyHas(NO_LONGER)).toBe(true);
    expect(preservedBlockWith(REOPEN_REASON), 'the typed reason in a PreservedText block').not.toBeNull();
    expect(page.sends('adminReopen')).toHaveLength(1);
  });

  // @spec UI-PAGE-ERR-022
  it('Discard my input clears the inputs and re-binds to the latest record', async () => {
    const latest = changedByLead();
    const page = await openAdminPage({ records: [closedForAdmin()], actions: { adminReopen: [stale(latest), commitRecord(afterReopen(latest))] } });
    await typeAndReopen(page);
    await page.user.click(within(conflictDialog()).getByRole('button', { name: 'Discard my input' }));
    await settle(40);

    const dialog = reopenDialog();
    expect(dialog, 'the dialog stays, cleared').not.toBeNull();
    expect(within(dialog).getByRole('textbox', { name: /reason/i })).toHaveValue('');
    await chooseDestination(page.user, dialog, 'qa_lead_review');
    await typeReason(page.user, dialog);
    await page.user.click(within(dialog).getByRole('button', { name: confirmName }));
    await settle(40);
    expect(page.sends('adminReopen')[1].body.baseVersion, 're-bound to the latest version').toBe(8);
    expect(preservedBlockWith(REOPEN_REASON)).toBeNull();
  });
});

describe('409 INVALID_TRANSITION', () => {
  // @spec UI-PAGE-ERR-024, UI-PAGE-ERR-025
  it('refetches the evaluation and keeps the dirty dialog in the preserved-text state with the reason from the latest timeline entry', async () => {
    const record = closedForAdmin();
    const page = await openAdminPage({ records: [record], actions: { adminReopen: [replyError(409, 'INVALID_TRANSITION', 'This evaluation is no longer closed.', { requestId: 'req-invalid' })] } });
    // Another Administrator reopened it meanwhile: the refetch reads that record, which no longer offers Reopen.
    const reopenedElsewhere = afterReopen(record, { allowedActions: adminEntries({ reopen: false }) });
    const readsBefore = page.fake.requestsTo('GET', `/api/evaluations/${EVAL_ID}`).length;
    page.server.records.set(EVAL_ID, reopenedElsewhere);
    await typeAndReopen(page);

    expect(page.fake.requestsTo('GET', `/api/evaluations/${EVAL_ID}`).length).toBeGreaterThan(readsBefore);
    expect(bodyHas(NO_LONGER)).toBe(true);
    expect(bodyHas(PEOPLE.administrator.name)).toBe(true);
    expect(preservedBlockWith(REOPEN_REASON)).not.toBeNull();
    expect(page.sends('adminReopen')).toHaveLength(1);
  });
});

describe('403 FORBIDDEN and 404 NOT_FOUND', () => {
  // @spec UI-PAGE-ERR-028, UI-PAGE-ERR-029
  it.each([
    ['404 NOT_FOUND', () => replyError(404, 'NOT_FOUND', 'Evaluation not found.')],
    ['403 FORBIDDEN', () => replyError(403, 'FORBIDDEN', 'You no longer have access to this evaluation.')],
  ])('%s keeps the user on the page with the record guard and the dirty dialog in its preserved-text state', async (_label, refusal) => {
    const page = await openAdminPage({ records: [closedForAdmin()], actions: { correctEncounter: [refusal()] } });
    const hash = window.location.hash;
    const dialog = await openEncounterDialog(page.user);
    await typeReason(page.user, dialog, CORRECTION_REASON);
    const input = dialog.querySelector('input[type="datetime-local"]');
    await act(async () => {
      fireEvent.change(input, { target: { value: '2026-10-01T15:00' } });
      fireEvent.blur(input);
    });
    page.server.records.delete(EVAL_ID);
    await page.user.click(within(dialog).getByRole('button', { name: ACTION_LABELS.correctEncounter }));
    await settle(60);

    expect(window.location.hash, 'no forced navigation').toBe(hash);
    expect(bodyHas(GUARD_MESSAGE), 'the record guard message').toBe(true);
    expect(bodyHas(`${ACTION_LABELS.correctEncounter} is no longer available:`)).toBe(true);
    expect(preservedBlockWith(CORRECTION_REASON), 'the typed reason kept').not.toBeNull();
  });
});

describe('Review changes on a dirty dialog', () => {
  // @spec UI-PAGE-BANNER-008
  it('repeats the changed-remotely notice in the dirty dialog, and Review changes opens the conflict view without any write', async () => {
    const page = await openAdminPage({ records: [closedForAdmin()] });
    const dialog = await openReopenDialog(page.user);
    await typeReason(page.user, dialog);
    await page.replaceRecord(changedByLead());

    const open = reopenDialog();
    const review = within(open).getByRole('button', { name: 'Review changes' });
    const writesBefore = page.fake.requests.filter((r) => r.method === 'POST' && r.path.startsWith('/api/evaluations/')).length;
    await page.user.click(review);
    await settle(40);
    expect(conflictDialog(), 'the conflict view').not.toBeNull();
    expect(page.fake.requests.filter((r) => r.method === 'POST' && r.path.startsWith('/api/evaluations/')).length).toBe(writesBefore);
    expect(dialogWithButton(confirmName) ?? reopenDialog()).not.toBeNull();
  });
});

