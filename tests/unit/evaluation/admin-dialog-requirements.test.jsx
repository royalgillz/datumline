// App-level tests for the requirements the Reopen dialog runs (build slice 10,
// sub-slice 10b, area B10): src/evaluation/dialogs/ReopenDialog.jsx reusing
// BreachFields and useActionRequirements(evaluation, "adminReopen",
// { destination }) unchanged (G244). The Reopen dialog is the last
// stage-closing surface: it withdraws an open attempt from `assigned_ops` or
// `coaching_delivered`. Covered here: the breach fields when the client run of
// SLA's actionRequirements reports `breach` (never when reopening a closed
// record), with the lead line and the two field hints of the SLA design's UI
// States, the program's active categories in order; the re-runs every 30
// seconds, at the open attempt's deadline and on window focus, and the "now
// overdue" notice with the typed values kept; the send-time re-run that
// includes the breach documentation and holds the send while the newly
// required fields are empty; and the QAS Rework next-owner Combobox of SLA's
// eligibleOwnersFor(evaluation, "qas_rework", directory), shown when the
// entry's `requires.nextStageOwner` or the client run with the chosen
// destination says so, and sent as `nextStageOwnerUserId`.
//
// Staged under tests/_pending/slice10/unit/evaluation/; the 10b pre-flight
// moves it to tests/unit/evaluation/ by removing the `_pending/slice10/`
// segment, so the imports below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Dialogs
// from More actions: "The Reopen and Delete draft dialogs re-run
// actionRequirements ... with the same inputs and on the same schedule as the
// action panels and send breach documentation whenever it reports breach at
// send time"; Reopen: breach fields never when reopening a closed record, the
// next-owner Combobox for QAS Rework), the SLA design (UI States: the lead
// line and hints; Breach Documentation; Action requirements and client time),
// the evaluation-workflow design (`actionRequirements(..., { destination })`,
// answering for `qas_rework` without one) and decision G244 in
// docs/research/slice10/decisions-10.md.
//
// Markers: SLA-UI-019 and SLA-UI-020 close here (the Reopen dialog is the
// last stage-closing surface). The PANEL, SLA-CLOCK, SLA-CATEGORY, SLA-UI-006,
// SLA-UI-017 and EVAL-ACTIONS IDs cited are the Reopen dialog half of specs
// owned by earlier plans; they close at the 10b marker pass (G220). SLA-CLOCK-002
// (server time) is not re-proved here: the Reopen dialog runs the same
// useActionRequirements, whose offset test is tests/unit/evaluation/
// useActionRequirements.test.jsx.
//
// DOM contract: as ReopenDialog.test.jsx; the breach fields are the combobox
// "Breach category", the Textarea "Explanation" and, for a category of kind
// `other`, the Textarea "Other reason" (BreachFields); a field hint is part of
// its control's accessible description; the next-owner field is the dialog's
// combobox other than "Breach category".
//
// Vitest project 'ui' (jsdom), fake timers at START_ISO (Thursday 2026-10-08
// 12:00 EDT). Test data only: every name and ID is fictional.

import { act, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { eligibleOwnersFor } from '../../../src/domain/sla.js';
import { CATEGORY } from '../../helpers/server/sla-close-fixtures.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import {
  chooseDestination,
  closeAdminPage,
  closedForAdmin,
  closedWithFormerQas,
  coachingOpenForAdmin,
  comboboxes,
  COPY,
  DIRECTORY,
  EVAL_ID,
  FORMER_QAS,
  isDisabled,
  openAdminPage,
  openReopenDialog,
  optionLabels,
  pickOption,
  PEOPLE,
  REOPEN_REASON,
  START_ISO,
  typeReason,
} from '../../helpers/ui/admin-dialog-projections.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';

vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const T0 = Date.parse(START_ISO);
const MINUTE = 60 * 1000;
const iso = (ms) => new Date(ms).toISOString();
const ACTIVE_ORDER = ['Workload', 'Awaiting information', 'Other'];
const EXPLANATION = 'Queue volume exceeded capacity for the day.';
const OTHER_REASON = 'Vendor outage blocked call recording access.';

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeAdminPage();
});

const confirmName = COPY.reopenButton(EVAL_ID);

function breachCategory(dialog) {
  return within(dialog).queryByRole('combobox', { name: /Breach category/i });
}

function explanation(dialog) {
  return within(dialog).queryByLabelText(/^Explanation/i);
}

function otherReason(dialog) {
  return within(dialog).queryByLabelText(/^Other reason/i);
}

async function clickConfirm(page, dialog) {
  const button = within(dialog).getByRole('button', { name: confirmName });
  if (!isDisabled(button)) await page.user.click(button);
  await settle(40);
}

async function advance(ms) {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
  await settle(20);
}

describe('the breach fields', () => {
  // @spec UI-PAGE-DIALOG-002, EVAL-ACTIONS-006, SLA-UI-019, SLA-UI-020, SLA-CATEGORY-010
  it('show when reopening withdraws an overdue attempt: lead line, hints, the program\'s active categories in order, Other reason for an other category', async () => {
    const page = await openAdminPage({ records: [coachingOpenForAdmin()] });
    const dialog = await openReopenDialog(page.user);
    await chooseDestination(page.user, dialog, 'qa_lead_review');

    const category = breachCategory(dialog);
    expect(category, 'the breach category').not.toBeNull();
    expect(explanation(dialog)).not.toBeNull();
    expect(dialog.textContent).toContain(COPY.breachLead);
    expect(dialog.textContent).not.toContain(COPY.nowOverdue);
    expect(explanation(dialog)).toHaveAccessibleDescription(new RegExp(COPY.explanationHint.replace(/\./g, '\\.')));
    expect(otherReason(dialog)).toBeNull();
    expect(await optionLabels(page.user, category)).toEqual(ACTIVE_ORDER);

    await pickOption(page.user, breachCategory(dialog), CATEGORY.other.label);
    expect(otherReason(dialog)).not.toBeNull();
    expect(otherReason(dialog)).toHaveAccessibleDescription(new RegExp(COPY.otherReasonHint.replace(/\./g, '\\.')));
  });

  // @spec UI-PAGE-DIALOG-002
  it('never show when reopening a closed record', async () => {
    const page = await openAdminPage({ records: [closedForAdmin()] });
    const dialog = await openReopenDialog(page.user);
    for (const destination of ['qa_lead_review', 'qas_rework']) {
      await chooseDestination(page.user, dialog, destination);
      expect(breachCategory(dialog), destination).toBeNull();
      expect(explanation(dialog), destination).toBeNull();
    }
  });

  // @spec UI-PAGE-PANEL-038, SLA-CLOCK-009, EVAL-ACTIONS-006
  it('hold the send while empty, then send the breach documentation with the reopening', async () => {
    const record = coachingOpenForAdmin();
    const page = await openAdminPage({ records: [record] });
    const dialog = await openReopenDialog(page.user);
    await chooseDestination(page.user, dialog, 'qa_lead_review');
    await typeReason(page.user, dialog);
    await clickConfirm(page, dialog);
    expect(page.sends('adminReopen'), 'held while the breach fields are empty').toHaveLength(0);

    await pickOption(page.user, breachCategory(dialog), CATEGORY.workload.label);
    await page.user.click(explanation(dialog));
    await page.user.paste(EXPLANATION);
    await settle(10);
    await clickConfirm(page, dialog);
    const sent = page.sends('adminReopen');
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toEqual({
      baseVersion: record.version,
      destination: 'qa_lead_review',
      reason: REOPEN_REASON,
      breach: expect.objectContaining({ breachCategoryId: CATEGORY.workload.id, explanation: EXPLANATION }),
    });
  });

  // @spec UI-PAGE-PANEL-038, SLA-CLOCK-009, SLA-UI-020
  it('send the Other reason with an other category', async () => {
    const page = await openAdminPage({ records: [coachingOpenForAdmin()] });
    const dialog = await openReopenDialog(page.user);
    await chooseDestination(page.user, dialog, 'qa_lead_review');
    await typeReason(page.user, dialog);
    await pickOption(page.user, breachCategory(dialog), CATEGORY.other.label);
    await page.user.click(explanation(dialog));
    await page.user.paste(EXPLANATION);
    await page.user.click(otherReason(dialog));
    await page.user.paste(OTHER_REASON);
    await settle(10);
    await clickConfirm(page, dialog);
    expect(page.sends('adminReopen')[0].body.breach).toEqual(
      expect.objectContaining({ breachCategoryId: CATEGORY.other.id, explanation: EXPLANATION, otherReason: OTHER_REASON }),
    );
  });
});

describe('the re-runs while the dialog is open', () => {
  // @spec UI-PAGE-PANEL-012, UI-PAGE-PANEL-014, SLA-CLOCK-003, SLA-CLOCK-004, EVAL-ACTIONS-005
  it('show the breach fields and the now-overdue notice at the open attempt\'s deadline, keeping the typed reason', async () => {
    const page = await openAdminPage({ records: [coachingOpenForAdmin({ deadlineIso: iso(T0 + 10 * MINUTE) })] });
    const dialog = await openReopenDialog(page.user);
    await chooseDestination(page.user, dialog, 'qa_lead_review');
    await typeReason(page.user, dialog);
    expect(breachCategory(dialog)).toBeNull();

    await advance(10 * MINUTE + 1000);
    expect(breachCategory(dialog), 'the breach fields without a reload').not.toBeNull();
    expect(dialog.textContent).toContain(COPY.nowOverdue);
    expect(within(dialog).getByRole('textbox', { name: /reason/i })).toHaveValue(REOPEN_REASON);
    expect(within(dialog).getByRole('radio', { name: 'QA Lead Review' })).toBeChecked();
  });

  // @spec UI-PAGE-PANEL-012, SLA-CLOCK-003
  it('re-run every 30 seconds: a clock moved past the deadline shows the fields within one interval', async () => {
    const page = await openAdminPage({ records: [coachingOpenForAdmin({ deadlineIso: iso(T0 + 2 * 60 * MINUTE) })] });
    const dialog = await openReopenDialog(page.user);
    await chooseDestination(page.user, dialog, 'qa_lead_review');
    expect(breachCategory(dialog)).toBeNull();

    // The clock jumps past the deadline without firing the deadline timer; the 30-second re-run catches it.
    vi.setSystemTime(T0 + 3 * 60 * MINUTE);
    await advance(30 * 1000);
    expect(breachCategory(dialog)).not.toBeNull();
  });

  // @spec UI-PAGE-PANEL-013, SLA-CLOCK-003
  it('re-run when the window regains focus', async () => {
    const page = await openAdminPage({ records: [coachingOpenForAdmin({ deadlineIso: iso(T0 + 2 * 60 * MINUTE) })] });
    const dialog = await openReopenDialog(page.user);
    await chooseDestination(page.user, dialog, 'qa_lead_review');
    expect(breachCategory(dialog)).toBeNull();

    vi.setSystemTime(T0 + 3 * 60 * MINUTE);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await settle(20);
    expect(breachCategory(dialog)).not.toBeNull();
    expect(dialog.textContent).toContain(COPY.nowOverdue);
  });

  // @spec UI-PAGE-PANEL-038, SLA-CLOCK-009
  it('re-run at send time: a reopening sent just after the deadline is held for the newly required breach fields', async () => {
    const page = await openAdminPage({ records: [coachingOpenForAdmin({ deadlineIso: iso(T0 + 2 * 60 * MINUTE) })] });
    const dialog = await openReopenDialog(page.user);
    await chooseDestination(page.user, dialog, 'qa_lead_review');
    await typeReason(page.user, dialog);

    vi.setSystemTime(T0 + 3 * 60 * MINUTE);
    await clickConfirm(page, dialog);
    expect(page.sends('adminReopen'), 'not sent without the newly required breach').toHaveLength(0);
    expect(breachCategory(dialog)).not.toBeNull();
    expect(within(dialog).getByRole('textbox', { name: /reason/i })).toHaveValue(REOPEN_REASON);
  });
});

describe('the QAS Rework next owner', () => {
  const eligibleNames = (record) => eligibleOwnersFor(record, 'qas_rework', DIRECTORY).map((o) => o.ownerNameSnapshot);

  // @spec UI-PAGE-DIALOG-003, SLA-UI-006, SLA-UI-017, EVAL-ACTIONS-013, UI-PAGE-DIALOG-004
  it('offers the eligible QAS for QAS Rework when the entry has requires.nextStageOwner, and sends the choice as nextStageOwnerUserId', async () => {
    const record = closedWithFormerQas({ nextStageOwner: true });
    const expected = eligibleNames(record);
    expect(expected).toContain(PEOPLE.qas.name);
    expect(expected).not.toContain(FORMER_QAS.name);

    const page = await openAdminPage({ records: [record] });
    const dialog = await openReopenDialog(page.user);
    await chooseDestination(page.user, dialog, 'qas_rework');
    const [owner] = comboboxes(dialog);
    expect(owner, 'the next-owner combobox').toBeDefined();
    expect(await optionLabels(page.user, owner)).toEqual(expected);

    await pickOption(page.user, comboboxes(dialog)[0], PEOPLE.qas.name);
    // UI-PAGE-DIALOG-004: the chosen next owner is the one notified.
    const effects = within(dialog).getAllByRole('listitem').map((li) => (li.textContent ?? '').trim());
    expect(effects).toContain(`${PEOPLE.qas.name} is notified`);
    expect(effects).not.toContain(`${FORMER_QAS.name} is notified`);
    await typeReason(page.user, dialog);
    await clickConfirm(page, dialog);
    expect(page.sends('adminReopen')[0].body).toEqual({
      baseVersion: record.version,
      destination: 'qas_rework',
      reason: REOPEN_REASON,
      nextStageOwnerUserId: PEOPLE.qas.id,
    });
  });

  // @spec UI-PAGE-DIALOG-003, SLA-UI-017
  it('shows no next-owner field for QA Lead Review, a pool stage, and sends none', async () => {
    const record = closedWithFormerQas({ nextStageOwner: true });
    const page = await openAdminPage({ records: [record] });
    const dialog = await openReopenDialog(page.user);
    await chooseDestination(page.user, dialog, 'qas_rework');
    expect(comboboxes(dialog)).toHaveLength(1);
    await chooseDestination(page.user, dialog, 'qa_lead_review');
    expect(comboboxes(dialog)).toHaveLength(0);
    await typeReason(page.user, dialog);
    await clickConfirm(page, dialog);
    expect(page.sends('adminReopen')[0].body).not.toHaveProperty('nextStageOwnerUserId');
  });

  // @spec UI-PAGE-DIALOG-003, SLA-CLOCK-011, SLA-UI-006
  it('offers the field when the client run for QAS Rework reports nextStageOwner, the entry saying false (the assigned QAS inactive in the directory)', async () => {
    const record = closedWithFormerQas({ nextStageOwner: false });
    const page = await openAdminPage({ records: [record] });
    const dialog = await openReopenDialog(page.user);
    await chooseDestination(page.user, dialog, 'qas_rework');
    const boxes = comboboxes(dialog);
    expect(boxes).toHaveLength(1);
    expect(await optionLabels(page.user, boxes[0])).toEqual(eligibleNames(record));
  });

  // @spec UI-PAGE-DIALOG-003, EVAL-ACTIONS-013
  it('does not offer the field while the default owner is eligible, and sends no nextStageOwnerUserId', async () => {
    const record = closedForAdmin();
    const page = await openAdminPage({ records: [record] });
    const dialog = await openReopenDialog(page.user);
    await chooseDestination(page.user, dialog, 'qas_rework');
    expect(comboboxes(dialog)).toHaveLength(0);
    await typeReason(page.user, dialog);
    await clickConfirm(page, dialog);
    expect(page.sends('adminReopen')[0].body).toEqual({ baseVersion: record.version, destination: 'qas_rework', reason: REOPEN_REASON });
  });
});
