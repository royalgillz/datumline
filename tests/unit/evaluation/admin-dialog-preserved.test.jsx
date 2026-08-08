// App-level tests for the unsaved-changes registration and the
// preserved-text state of the Reopen, Correct encounter date and time and
// Correct Care Navigator dialogs (build slice 10, sub-slice 10b, area B10),
// through useActionDialog. Covered here: each dialog registered with the
// unsaved-changes guard (a typed reason holds an in-app move behind "Leave
// without saving?", Stay keeps the input; a clean dialog lets the move go);
// a dirty dialog whose action leaves `allowedActions` stays mounted in the
// read-only "{action label} is no longer available: {reason}." state with the
// typed values in a PreservedText block with Copy text and Dismiss, the reason
// from the latest timeline entry after a live update and from the response's
// `error.message` after a refusal other than INVALID_TRANSITION; a clean
// dialog in the same case closes; a revoked record keeps the dirty dialog's
// text too.
//
// Staged under tests/_pending/slice10/unit/evaluation/; the 10b pre-flight
// moves it to tests/unit/evaluation/ by removing the `_pending/slice10/`
// segment, so the imports below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Action
// Panels: panels and dialogs registered with the unsaved-changes guard; When
// an action disappears while the user is typing), the shell-and-navigation
// design (unsaved-changes guard; G254: the Reopen and correction dialogs
// register) and decisions G244 and G254 in
// docs/research/slice10/decisions-10.md.
//
// Markers: UI-PAGE-PANEL-036 and the KEEP IDs are the slice-10 dialogs' half
// of specs owned by earlier plans; they close at the 10b marker pass (G220).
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
  CARE_NAVIGATORS,
  chooseDestination,
  closeAdminPage,
  closedForAdmin,
  comboboxes,
  CORRECTION_REASON,
  COPY,
  dialogWithButton,
  EVAL_ID,
  openAdminPage,
  openCareNavigatorDialog,
  openEncounterDialog,
  openReopenDialog,
  PEOPLE,
  pickOption,
  preservedBlockWith,
  REOPEN_REASON,
  typeReason,
} from '../../helpers/ui/admin-dialog-projections.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';

vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const HASH = `#/evaluations/${EVAL_ID}`;
const QUESTION = 'Leave without saving?';
const confirmName = COPY.reopenButton(EVAL_ID);

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeAdminPage();
});

function guardDialog() {
  return [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find((d) => (d.textContent ?? '').includes(QUESTION)) ?? null;
}

function reopenDialog() {
  const all = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].filter((d) => within(d).queryByRole('radio', { name: 'QA Lead Review', hidden: true }));
  return all.at(-1) ?? null;
}

async function setEncounter(dialog, value) {
  const input = dialog.querySelector('input[type="datetime-local"]');
  await act(async () => {
    fireEvent.change(input, { target: { value } });
    fireEvent.blur(input);
  });
  await settle(20);
}

describe('the unsaved-changes registration', () => {
  const DIALOGS = [
    ['Reopen', openReopenDialog, () => dialogWithButton(confirmName), REOPEN_REASON],
    ['Correct encounter date and time', openEncounterDialog, () => dialogWithButton(ACTION_LABELS.correctEncounter), CORRECTION_REASON],
    ['Correct Care Navigator', openCareNavigatorDialog, () => dialogWithButton(ACTION_LABELS.correctCareNavigator), CORRECTION_REASON],
  ];

  // @spec UI-PAGE-PANEL-036, UI-NAV-DIRTY-003
  it.each(DIALOGS)('registers the %s dialog: a typed reason holds an in-app move behind "Leave without saving?", and Stay keeps it', async (_name, open, find, reason) => {
    const page = await openAdminPage({ records: [closedForAdmin()] });
    await typeReason(page.user, await open(page.user), reason);
    await page.navigateTo('#/work');

    const guard = guardDialog();
    expect(guard, 'the unsaved-changes dialog').not.toBeNull();
    await page.user.click(within(guard).getByRole('button', { name: 'Stay' }));
    await settle(40);
    expect(window.location.hash).toBe(HASH);
    const kept = find();
    expect(kept).not.toBeNull();
    expect(within(kept).getByRole('textbox', { name: /reason/i })).toHaveValue(reason);
  });

  // @spec UI-PAGE-PANEL-036
  it.each(DIALOGS)('lets an in-app move go without the guard while the %s dialog holds no input', async (_name, open) => {
    const page = await openAdminPage({ records: [closedForAdmin()] });
    await open(page.user);
    await page.navigateTo('#/work');
    expect(guardDialog()).toBeNull();
    expect(window.location.hash).toBe('#/work');
  });
});

describe('the action leaves allowedActions while the dialog is open', () => {
  // @spec UI-PAGE-KEEP-001, UI-PAGE-KEEP-002, UI-PAGE-KEEP-003, UI-PAGE-KEEP-005
  it('a live update keeps the dirty Reopen dialog mounted, read-only, with the reason from the latest timeline entry and the typed reason in PreservedText', async () => {
    const record = closedForAdmin();
    const page = await openAdminPage({ records: [record] });
    const dialog = await openReopenDialog(page.user);
    await chooseDestination(page.user, dialog, 'qa_lead_review');
    await typeReason(page.user, dialog);

    // Another Administrator reopened it: the new version no longer offers Reopen to this reader.
    await page.replaceRecord(afterReopen(record, { allowedActions: adminEntries({ reopen: false }) }));

    expect(bodyHas(`${ACTION_LABELS.adminReopen} is no longer available:`)).toBe(true);
    expect(bodyHas(PEOPLE.administrator.name), 'the reason names the actor of the latest timeline entry').toBe(true);
    const block = preservedBlockWith(REOPEN_REASON);
    expect(block, 'the typed reason in a PreservedText block').not.toBeNull();
    expect(within(block).getByRole('button', { name: 'Copy text' })).toBeTruthy();
    expect(within(block).getByRole('button', { name: 'Dismiss' })).toBeTruthy();
    expect(dialogWithButton(confirmName), 'no send control is left').toBeNull();
  });

  // @spec UI-PAGE-KEEP-001
  it('a clean dialog closes instead', async () => {
    const record = closedForAdmin();
    const page = await openAdminPage({ records: [record] });
    await openReopenDialog(page.user);
    await page.replaceRecord(afterReopen(record, { allowedActions: adminEntries({ reopen: false }) }));
    expect(reopenDialog()).toBeNull();
    expect(bodyHas(`${ACTION_LABELS.adminReopen} is no longer available:`)).toBe(false);
  });

  // @spec UI-PAGE-KEEP-001, UI-PAGE-KEEP-003, UI-PAGE-KEEP-004
  it('a 403 FORBIDDEN keeps the dirty correction dialog with the response\'s error.message as the reason', async () => {
    const message = 'You no longer have access to this evaluation.';
    const page = await openAdminPage({ records: [closedForAdmin()], actions: { correctCareNavigator: [replyError(403, 'FORBIDDEN', message)] } });
    const dialog = await openCareNavigatorDialog(page.user);
    await pickOption(page.user, comboboxes(dialog)[0], CARE_NAVIGATORS.second.name);
    await typeReason(page.user, dialog, CORRECTION_REASON);
    await page.user.click(within(dialog).getByRole('button', { name: ACTION_LABELS.correctCareNavigator }));
    await settle(60);

    expect(bodyHas(`${ACTION_LABELS.correctCareNavigator} is no longer available: ${message}`)).toBe(true);
    expect(preservedBlockWith(CORRECTION_REASON)).not.toBeNull();
  });

  // @spec UI-PAGE-KEEP-001, UI-PAGE-KEEP-003
  it('a revoked record keeps the dirty encounter dialog\'s typed text in PreservedText', async () => {
    const page = await openAdminPage({ records: [closedForAdmin()] });
    const dialog = await openEncounterDialog(page.user);
    await setEncounter(dialog, '2026-10-01T15:00');
    await typeReason(page.user, dialog, CORRECTION_REASON);
    await page.revoke(EVAL_ID);

    expect(bodyHas(`${ACTION_LABELS.correctEncounter} is no longer available:`)).toBe(true);
    expect(preservedBlockWith(CORRECTION_REASON)).not.toBeNull();
  });
});
