// App-level tests for the Correct Care Navigator dialog (build slice 10,
// sub-slice 10b, area B10): src/evaluation/dialogs/CorrectCareNavigatorDialog.jsx
// on useActionDialog, opened from the evaluation page header's More actions
// menu. Covered here: the Combobox of the active Care Navigators of the
// evaluation's program (from the client data layer's bootstrap Care
// Navigators; an inactive one and one of another program are left out), the
// reason input, the note that recurrence cases move with the correction, and
// the send on the named button with no further confirmation, body
// `{ baseVersion, careNavigatorId, reason }`.
//
// Staged under tests/_pending/slice10/unit/evaluation/; the 10b pre-flight
// moves it to tests/unit/evaluation/ by removing the `_pending/slice10/`
// segment, so the imports below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Dialogs
// from More actions: Correct Care Navigator; Confirmation policy), the
// evaluation-workflow design (the `correctCareNavigator` row:
// `careNavigatorId` active and in the program, reason; RECUR's call moves the
// recurrence cases) and decision G244 in docs/research/slice10/decisions-10.md.
//
// DOM contract: More actions entry "Correct Care Navigator"
// (ACTION_LABELS.correctCareNavigator) opens a role dialog holding the
// primary button with the same name and "Cancel"; the Care Navigator choice is
// the dialog's only combobox (UI-DS Combobox, options role option in a
// popover); the reason is the textbox whose name contains "Reason".
//
// Vitest project 'ui' (jsdom), fake timers at START_ISO. Test data only:
// every name and ID is fictional.

import { within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ACTION_LABELS } from '../../../src/ui/labels.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import {
  afterCareNavigatorCorrection,
  CARE_NAVIGATORS,
  closeAdminPage,
  closedForAdmin,
  comboboxes,
  commitRecord,
  CORRECTION_REASON,
  dialogWithButton,
  openAdminPage,
  openCareNavigatorDialog,
  optionLabels,
  pickOption,
  submittedForAdmin,
  typeReason,
} from '../../helpers/ui/admin-dialog-projections.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';

vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const SEND = ACTION_LABELS.correctCareNavigator;

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeAdminPage();
});

function onlyCombobox(dialog) {
  const boxes = comboboxes(dialog);
  expect(boxes, 'the Care Navigator choice is the only combobox').toHaveLength(1);
  return boxes[0];
}

describe('the inputs', () => {
  // @spec UI-PAGE-DIALOG-008
  it('offers a Combobox of the active Care Navigators of the evaluation\'s program other than the current one, and a reason input', async () => {
    const page = await openAdminPage({ records: [submittedForAdmin()] });
    const dialog = await openCareNavigatorDialog(page.user);
    const labels = await optionLabels(page.user, onlyCombobox(dialog));
    // Evaluation-page design, Dialogs from More actions: "other than the current one".
    expect(labels).toEqual([CARE_NAVIGATORS.second.name]);
    expect(labels).not.toContain(CARE_NAVIGATORS.current.name);
    expect(labels).not.toContain(CARE_NAVIGATORS.former.name);
    expect(labels).not.toContain(CARE_NAVIGATORS.north.name);
    expect(within(dialog).getByRole('textbox', { name: /reason/i })).toBeTruthy();
  });

  // @spec UI-PAGE-DIALOG-008
  it('follows the program: with no other active Care Navigator in HAVEN, the other program\'s active one is still not offered', async () => {
    const page = await openAdminPage({ records: [submittedForAdmin()], careNavigators: [CARE_NAVIGATORS.current, CARE_NAVIGATORS.former, CARE_NAVIGATORS.north] });
    const dialog = await openCareNavigatorDialog(page.user);
    const labels = await optionLabels(page.user, onlyCombobox(dialog));
    expect(labels).toEqual([]);
  });

  // @spec UI-PAGE-DIALOG-009
  it('notes that recurrence cases move with the correction', async () => {
    const page = await openAdminPage({ records: [closedForAdmin()] });
    const dialog = await openCareNavigatorDialog(page.user);
    expect(dialog.textContent).toMatch(/recurrence cases move with (the|this) correction/i);
  });
});

describe('sending', () => {
  // @spec UI-PAGE-CONFIRM-006, UI-PAGE-INTENT-001, UI-PAGE-INTENT-002
  it('sends correctCareNavigator on its named button with no further ConfirmDialog, carrying the chosen Care Navigator and the reason', async () => {
    const record = closedForAdmin();
    const next = afterCareNavigatorCorrection(record, CARE_NAVIGATORS.second);
    const page = await openAdminPage({ records: [record], actions: { correctCareNavigator: [commitRecord(next)] } });
    const dialog = await openCareNavigatorDialog(page.user);
    expect(dialog.getAttribute('role')).toBe('dialog');
    await pickOption(page.user, onlyCombobox(dialog), CARE_NAVIGATORS.second.name);
    await typeReason(page.user, dialog, CORRECTION_REASON);
    expect(page.sends('correctCareNavigator')).toHaveLength(0);

    await page.user.click(within(dialog).getByRole('button', { name: SEND }));
    await settle(40);
    expect(document.querySelector('[role="alertdialog"]'), 'no confirmation dialog').toBeNull();
    const sent = page.sends('correctCareNavigator');
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toEqual({ baseVersion: record.version, careNavigatorId: CARE_NAVIGATORS.second.id, reason: CORRECTION_REASON });
    expect(sent[0].headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/i);
    expect(dialogWithButton(SEND), 'the dialog closes after the 2xx').toBeNull();
  });
});
