// App-level tests for the Reopen dialog (build slice 10, sub-slice 10b, area
// B10): src/evaluation/dialogs/ReopenDialog.jsx on useActionDialog
// (src/evaluation/dialogs/actionDialog.jsx), opened from the evaluation page
// header's More actions menu (MORE_ACTIONS_HOSTED gains `adminReopen`, G244).
// Covered here: the menu entry opens the dialog without changing the page
// mode; the dialog is the UI-DS Dialog with role alertdialog that sends `adminReopen` only on its
// confirm button "Reopen {ID}" (G245) with no further confirmation; the
// destination radio (QA Lead Review or QAS Rework) and the reason input; the
// request body `{ baseVersion, destination, reason }`; and the effects list
// (G246). The breach fields and the next-owner field are
// admin-dialog-requirements.test.jsx; results, conflicts, session failures and
// the preserved-text state are the admin-dialog-*.test.jsx files beside this.
//
// Staged under tests/_pending/slice10/unit/evaluation/; the 10b pre-flight
// moves it to tests/unit/evaluation/ by removing the `_pending/slice10/`
// segment, so the imports below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Dialogs
// from More actions: Reopen; Confirmation policy; Page Modes: a More action
// opens its dialog and keeps the mode), the evaluation-workflow design (the
// `adminReopen` row: destination, reason, optional next owner; Counting Rule:
// a reopening to QA Lead Review counts at once, to QAS Rework not until
// validated again) and decisions G244, G245 and G246 in
// docs/research/slice10/decisions-10.md. G245 and G246 copy is under owner
// review; the strings live in COPY of the helper so the pre-flight can follow
// a change.
//
// DOM contract: the header button "More actions" opens a menu whose entry
// "Reopen" (ACTION_LABELS.adminReopen) opens the dialog, a role alertdialog
// holding the confirm button named exactly "Reopen {ID}" and "Cancel"; the
// destination is a radio group whose radios are named by STAGE_LABELS ("QA
// Lead Review", "QAS Rework"); the reason is the textbox whose name contains
// "Reason"; the page mode is the `data-page-mode` attribute in main.
//
// Vitest project 'ui' (jsdom), fake timers at START_ISO (Thursday 2026-10-08
// 12:00 EDT). Test data only: every name and ID is fictional.

import { act, fireEvent, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { STAGE_LABELS } from '../../../src/ui/labels.js';
import { deferred } from '../../helpers/server/boot-fake-api.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import {
  afterReopen,
  chooseDestination,
  closeAdminPage,
  closedForAdmin,
  coachingOpenForAdmin,
  commitRecord,
  COPY,
  dialogWithButton,
  EVAL_ID,
  openAdminPage,
  openReopenDialog,
  PEOPLE,
  REOPEN_REASON,
  START_ISO,
  typeReason,
} from '../../helpers/ui/admin-dialog-projections.js';
import { pageHeader } from '../../helpers/ui/evaluation-projections.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';

vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const LATER = new Date(Date.parse(START_ISO) + 4 * 60 * 60 * 1000).toISOString();

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeAdminPage();
});

function pageMode() {
  return document.getElementById('main-content')?.querySelector('[data-page-mode]')?.getAttribute('data-page-mode') ?? null;
}

function reopenDialog() {
  return dialogWithButton(COPY.reopenButton(EVAL_ID));
}

/** The text of each line in the dialog's effects list. */
function effectLines(dialog) {
  return within(dialog).getAllByRole('listitem').map((li) => (li.textContent ?? '').trim());
}

function confirmButton(dialog) {
  return within(dialog).getByRole('button', { name: COPY.reopenButton(EVAL_ID) });
}

describe('opening the dialog', () => {
  // @spec UI-PAGE-MODE-021
  it('opens the Reopen dialog from More actions and keeps the page mode', async () => {
    const page = await openAdminPage({ records: [closedForAdmin()] });
    const before = pageMode();
    expect(before).not.toBeNull();
    const menuTrigger = within(pageHeader()).getByRole('button', { name: 'More actions' });
    expect(menuTrigger).toBeTruthy();

    await openReopenDialog(page.user);
    expect(reopenDialog()).not.toBeNull();
    expect(pageMode()).toBe(before);
    expect(page.sends('adminReopen')).toHaveLength(0);
  });
});

describe('the inputs', () => {
  // @spec UI-PAGE-DIALOG-001
  it('offers a destination radio of exactly QA Lead Review and QAS Rework, and a reason input', async () => {
    const page = await openAdminPage({ records: [closedForAdmin()] });
    const dialog = await openReopenDialog(page.user);
    expect(within(dialog).getAllByRole('radio')).toHaveLength(2);
    expect(within(dialog).getByRole('radio', { name: STAGE_LABELS.qa_lead_review })).toBeTruthy();
    expect(within(dialog).getByRole('radio', { name: STAGE_LABELS.qas_rework })).toBeTruthy();
    expect(within(dialog).getByRole('textbox', { name: /reason/i })).toBeTruthy();
  });
});

describe('the confirmation', () => {
  // @spec UI-PAGE-CONFIRM-002, UI-PAGE-INTENT-001, UI-PAGE-INTENT-002
  it('is a confirmation dialog that sends nothing until "Reopen {ID}", then one intent with no further confirmation', async () => {
    const gate = deferred();
    const record = closedForAdmin();
    const page = await openAdminPage({ records: [record], actions: { adminReopen: [gate] } });
    const dialog = await openReopenDialog(page.user);
    expect(dialog.getAttribute('role')).toBe('alertdialog');
    // Titled and named "Reopen {ID}".
    expect(dialog).toHaveAccessibleName(COPY.reopenButton(EVAL_ID));
    expect(within(dialog).getByRole('heading', { name: COPY.reopenButton(EVAL_ID) })).toBeTruthy();

    await chooseDestination(page.user, dialog, 'qa_lead_review');
    await typeReason(page.user, dialog);
    expect(page.sends('adminReopen'), 'choosing and typing send nothing').toHaveLength(0);

    await page.user.click(confirmButton(dialog));
    await settle(40);
    expect(page.sends('adminReopen')).toHaveLength(1);
    // No second confirmation appeared: the only open dialog is this one.
    expect([...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')]).toEqual([dialog]);

    const [sent] = page.sends('adminReopen');
    expect(sent.body).toEqual({ baseVersion: record.version, destination: 'qa_lead_review', reason: REOPEN_REASON });
    expect(sent.headers['idempotency-key']).toMatch(UUID_V4);

    gate.release(commitRecord(afterReopen(record)));
    await settle(40);
    expect(page.sends('adminReopen')).toHaveLength(1);
  });

  // @spec UI-PAGE-CONFIRM-002
  it('sends the QAS Rework destination the same way', async () => {
    const record = closedForAdmin();
    const page = await openAdminPage({ records: [record], actions: { adminReopen: [commitRecord(afterReopen(record, { destination: 'qas_rework' }))] } });
    const dialog = await openReopenDialog(page.user);
    await chooseDestination(page.user, dialog, 'qas_rework');
    await typeReason(page.user, dialog);
    await page.user.click(confirmButton(dialog));
    await settle(40);
    expect(page.sends('adminReopen').map((r) => r.body)).toEqual([{ baseVersion: record.version, destination: 'qas_rework', reason: REOPEN_REASON }]);
  });

  // @spec UI-PAGE-CONFIRM-002
  it('sends nothing when the dialog is cancelled', async () => {
    const page = await openAdminPage({ records: [closedForAdmin()] });
    const dialog = await openReopenDialog(page.user);
    await page.user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await settle(40);
    expect(reopenDialog()).toBeNull();
    expect(page.sends('adminReopen')).toHaveLength(0);
  });

  // @spec UI-PAGE-CONFIRM-002
  it('is the UI-DS Dialog with role alertdialog: focus inside while open, no close on an outside click, Escape closes it and focus goes to the main region (its menu-item opener has left the page)', async () => {
    const page = await openAdminPage({ records: [closedForAdmin()] });
    const dialog = await openReopenDialog(page.user);
    expect(dialog.getAttribute('role')).toBe('alertdialog');
    expect(dialog.contains(document.activeElement), 'focus moves into the dialog').toBe(true);

    await clickScrim();
    expect(reopenDialog(), 'an outside click keeps the dialog open').toBe(dialog);
    expect(dialog.contains(document.activeElement), 'focus stays in the dialog').toBe(true);

    await page.user.keyboard('{Escape}');
    await settle(40);
    expect(reopenDialog()).toBeNull();
    // UI-DS-OVERLAY-011: the More actions menu item that opened the dialog is gone, so focus goes to #main-content.
    expect(document.activeElement).toBe(document.getElementById('main-content'));
    expect(page.sends('adminReopen')).toHaveLength(0);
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

describe('the effects list', () => {
  // @spec UI-PAGE-DIALOG-004
  it('lists the assignee notified, a new content version and, for QA Lead Review, that it counts at once; no coaching withdrawn from closed', async () => {
    const page = await openAdminPage({ records: [closedForAdmin()] });
    const dialog = await openReopenDialog(page.user);
    await chooseDestination(page.user, dialog, 'qa_lead_review');
    const text = dialog.textContent ?? '';
    expect(text).toMatch(/notified/i);
    expect(effectLines(dialog)).toContain('The QA Lead pool is notified');
    expect(text).toMatch(/new (content )?version/i);
    expect(text).toContain(COPY.countsNow);
    expect(text).not.toContain(COPY.notCounted);
    expect(text).not.toContain(COPY.coachingWithdrawn);
  });

  // @spec UI-PAGE-DIALOG-004
  it('states the QAS Rework counting state when that destination is chosen', async () => {
    const page = await openAdminPage({ records: [closedForAdmin()] });
    const dialog = await openReopenDialog(page.user);
    await chooseDestination(page.user, dialog, 'qas_rework');
    expect(dialog.textContent).toContain(COPY.notCounted);
    expect(dialog.textContent).not.toContain(COPY.countsNow);
    expect(dialog.textContent).toMatch(/notified/i);
    // The QAS Rework default owner: the latest QAS-stage owner.
    expect(effectLines(dialog)).toContain(`${PEOPLE.qas.name} is notified`);
  });

  // @spec UI-PAGE-DIALOG-004
  it('lists "Coaching withdrawn" while coaching is open (assigned_ops)', async () => {
    const page = await openAdminPage({ records: [coachingOpenForAdmin({ deadlineIso: LATER })] });
    const dialog = await openReopenDialog(page.user);
    await chooseDestination(page.user, dialog, 'qa_lead_review');
    expect(dialog.textContent).toContain(COPY.coachingWithdrawn);
  });

  // @spec UI-PAGE-DIALOG-004
  it('lists "Coaching withdrawn" while coaching is delivered and awaiting verification (coaching_delivered)', async () => {
    const page = await openAdminPage({ records: [coachingOpenForAdmin({ deadlineIso: LATER, status: 'coaching_delivered' })] });
    const dialog = await openReopenDialog(page.user);
    await chooseDestination(page.user, dialog, 'qa_lead_review');
    expect(effectLines(dialog)).toContain(COPY.coachingWithdrawn);
  });
});
