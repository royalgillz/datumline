// App-level tests for the Correct encounter date and time dialog (build slice
// 10, sub-slice 10b, area B10): src/evaluation/dialogs/CorrectEncounterDialog.jsx
// on useActionDialog, opened from the evaluation page header's More actions
// menu. Covered here: the DateTimeInput read and bounded in the evaluation's
// frozen `content.timezone` (UI-DS DateTimeInput: max the wall clock now in
// that zone, min the minimum encounter date, the zone suffix), the bound
// messages from EVAL's encounterLocalProblem (src/domain/workflow.js) with
// the send held, the reason input, the preview of the recalculated time to
// submit from the shared timeToSubmitBusinessHours (G247), the statement "SLA
// start and deadlines do not change.", and the send on the named button with
// no further confirmation, body `{ baseVersion, encounterLocal, reason }`.
//
// Staged under tests/_pending/slice10/unit/evaluation/; the 10b pre-flight
// moves it to tests/unit/evaluation/ by removing the `_pending/slice10/`
// segment, so the imports below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Dialogs
// from More actions: Correct encounter date and time; Confirmation policy),
// the evaluation-workflow design (the `correctEncounter` row: `encounterLocal`
// and reason; the encounter re-read in the frozen timezone; time to submit
// recomputed from the first `qas_submission` attempt's calendar), the
// design-system design (DateTimeInput) and decision G247 in
// docs/research/slice10/decisions-10.md. G247 names the function
// `timeToSubmitBusinessHours(evaluation, encounterAtIso)` in `src/domain`; it
// is imported from src/domain/workflow.js, where EVAL's shared encounter
// helpers live (encounterLocalProblem); the pre-flight corrects the path if
// the design names another module.
//
// The preview's wording is not fixed by the design; the tests look for the
// recalculated value as formatBusinessDuration prints it (the record column's
// "Time to submit recalculated" format). Values stay under one business day.
//
// DOM contract: More actions entry "Correct encounter date and time"
// (ACTION_LABELS.correctEncounter) opens a role dialog holding the primary
// button with the same name and "Cancel"; the encounter is the dialog's only
// input[type="datetime-local"], its zone suffix in the dialog text; the
// reason is the textbox whose name contains "Reason".
//
// Vitest project 'ui' (jsdom), fake timers at START_ISO (Thursday 2026-10-08
// 12:00 EDT, 11:00 CDT). The bootstrap's settings.evaluation.minEncounterDate
// is 2026-01-01 (tests/helpers/server/boot-fake-api.js BOOTSTRAP). Test data
// only: every name and ID is fictional.

import { act, fireEvent, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { parseLocalWallTime } from '../../../src/domain/dates.js';
import { encounterLocalProblem, timeToSubmitBusinessHours } from '../../../src/domain/workflow.js';
import { formatBusinessDuration } from '../../../src/ui/format.js';
import { ACTION_LABELS } from '../../../src/ui/labels.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import {
  afterEncounterCorrection,
  closeAdminPage,
  closedForAdmin,
  commitRecord,
  CORRECTION_REASON,
  COPY,
  dialogWithButton,
  isDisabled,
  openAdminPage,
  openEncounterDialog,
  START_ISO,
  submittedForAdmin,
  typeReason,
} from '../../helpers/ui/admin-dialog-projections.js';
import { scoredContent } from '../../helpers/ui/evaluation-projections.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';

vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const SEND = ACTION_LABELS.correctEncounter;
const CHICAGO = 'America/Chicago';
const MIN_ENCOUNTER_DATE = '2026-01-01';

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeAdminPage();
});

/** A closed record whose frozen zone is Chicago (encounter Oct 2, 08:30 CDT). */
function chicagoRecord() {
  return closedForAdmin({ content: scoredContent({ timezone: CHICAGO, encounterLocal: '2026-10-02T08:30', encounterAtIso: '2026-10-02T13:30:00.000Z' }) });
}

function encounterInput(dialog) {
  const inputs = dialog.querySelectorAll('input[type="datetime-local"]');
  expect(inputs, 'one datetime-local input').toHaveLength(1);
  return inputs[0];
}

async function setEncounter(dialog, value) {
  const input = encounterInput(dialog);
  await act(async () => {
    fireEvent.change(input, { target: { value } });
    fireEvent.blur(input);
  });
  await settle(20);
}

function sendButton(dialog) {
  return within(dialog).getByRole('button', { name: SEND });
}

function expectedPreview(record, local) {
  const hours = timeToSubmitBusinessHours(record, parseLocalWallTime(local, record.content.timezone));
  return formatBusinessDuration(hours * 60);
}

describe('the encounter input', () => {
  // @spec UI-PAGE-DIALOG-005
  it('offers a DateTimeInput bounded in the frozen content.timezone (max the wall clock now there, min the minimum encounter date, its zone named), and a reason input', async () => {
    const page = await openAdminPage({ records: [chicagoRecord()] });
    const dialog = await openEncounterDialog(page.user);
    const input = encounterInput(dialog);
    // START_ISO is 11:00 in Chicago and 12:00 in New York: the bound is Chicago's.
    expect(input.getAttribute('max')).toBe('2026-10-08T11:00');
    expect(input.getAttribute('min')).toBe(`${MIN_ENCOUNTER_DATE}T00:00`);
    expect(dialog.textContent).toMatch(/\bCDT\b/);
    expect(within(dialog).getByRole('textbox', { name: /reason/i })).toBeTruthy();
  });

  // @spec UI-PAGE-DIALOG-005
  it('parses the value in the frozen zone: 11:30 is in the future in Chicago, so the send is held with encounterLocalProblem\'s message', async () => {
    const page = await openAdminPage({ records: [chicagoRecord()] });
    const dialog = await openEncounterDialog(page.user);
    await typeReason(page.user, dialog, CORRECTION_REASON);
    await setEncounter(dialog, '2026-10-08T11:30');

    const message = encounterLocalProblem('2026-10-08T11:30', CHICAGO, START_ISO, MIN_ENCOUNTER_DATE);
    expect(message).toBe('The encounter date and time cannot be in the future.');
    expect(dialog.textContent).toContain(message);
    // The same wall-clock time is in the past in New York: the dialog must not read it there.
    expect(encounterLocalProblem('2026-10-08T11:30', 'America/New_York', START_ISO, MIN_ENCOUNTER_DATE)).toBeNull();

    const button = sendButton(dialog);
    if (!isDisabled(button)) await page.user.click(button);
    await settle(40);
    expect(page.sends('correctEncounter')).toHaveLength(0);
  });

  // @spec UI-PAGE-DIALOG-005
  it('holds the send with the minimum-date message for an encounter before the minimum encounter date', async () => {
    const page = await openAdminPage({ records: [chicagoRecord()] });
    const dialog = await openEncounterDialog(page.user);
    await typeReason(page.user, dialog, CORRECTION_REASON);
    await setEncounter(dialog, '2025-12-31T10:00');
    expect(dialog.textContent).toContain(`The encounter date cannot be before ${MIN_ENCOUNTER_DATE}.`);
    const button = sendButton(dialog);
    if (!isDisabled(button)) await page.user.click(button);
    await settle(40);
    expect(page.sends('correctEncounter')).toHaveLength(0);
  });
});

describe('the time-to-submit preview and the SLA statement', () => {
  // @spec UI-PAGE-DIALOG-006
  it('previews the recalculated time to submit for the chosen encounter and follows a new value', async () => {
    // Submitted Fri Oct 2 13:00 EDT; the first QAS Submission attempt runs on the ET calendar (09:00 to 18:00).
    const record = closedForAdmin();
    const page = await openAdminPage({ records: [record] });
    const dialog = await openEncounterDialog(page.user);

    await setEncounter(dialog, '2026-10-01T15:00');
    // Thu 15:00 to 18:00 and Fri 09:00 to 13:00: 7 business hours.
    expect(timeToSubmitBusinessHours(record, parseLocalWallTime('2026-10-01T15:00', record.content.timezone))).toBe(7);
    expect(dialog.textContent).toContain(expectedPreview(record, '2026-10-01T15:00'));
    expect(dialog.textContent).toContain('7h');

    // Fri 11:15 to 13:00: 1 hour 45 minutes.
    await setEncounter(dialog, '2026-10-02T11:15');
    expect(dialog.textContent).toContain(expectedPreview(record, '2026-10-02T11:15'));
    expect(dialog.textContent).toContain('1h 45m');
    expect(dialog.textContent).not.toContain('7h');
  });

  // @spec UI-PAGE-DIALOG-007
  it('states "SLA start and deadlines do not change."', async () => {
    const page = await openAdminPage({ records: [submittedForAdmin()] });
    const dialog = await openEncounterDialog(page.user);
    expect(dialog.textContent).toContain(COPY.slaUnchanged);
  });
});

describe('sending', () => {
  // @spec UI-PAGE-CONFIRM-006, UI-PAGE-INTENT-001, UI-PAGE-INTENT-002
  it('sends correctEncounter on its named button with no further ConfirmDialog, as one intent on the bound version', async () => {
    const record = closedForAdmin();
    const next = afterEncounterCorrection(record, { encounterLocal: '2026-10-01T15:00', encounterAtIso: '2026-10-01T19:00:00.000Z', hours: 7 });
    const page = await openAdminPage({ records: [record], actions: { correctEncounter: [commitRecord(next)] } });
    const dialog = await openEncounterDialog(page.user);
    expect(dialog.getAttribute('role')).toBe('dialog');
    await setEncounter(dialog, '2026-10-01T15:00');
    await typeReason(page.user, dialog, CORRECTION_REASON);
    expect(page.sends('correctEncounter')).toHaveLength(0);

    await page.user.click(sendButton(dialog));
    await settle(40);
    expect(document.querySelector('[role="alertdialog"]'), 'no confirmation dialog').toBeNull();
    const sent = page.sends('correctEncounter');
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toEqual({ baseVersion: record.version, encounterLocal: '2026-10-01T15:00', reason: CORRECTION_REASON });
    expect(sent[0].headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/i);
    expect(dialogWithButton(SEND), 'the dialog closes after the 2xx').toBeNull();
  });
});
