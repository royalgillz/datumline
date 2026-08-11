// App-level and unit tests for the results of the Reopen, Correct encounter
// date and time and Correct Care Navigator dialogs (build slice 10, sub-slice
// 10b, area B10): every result through the shared handleActionResult of
// src/evaluation/actionResults.js via useActionDialog. Covered here: the 2xx
// row (record replaced, the G245 success toasts from TOAST_EFFECTS, dialog
// cleared and clean, pageModeFor on the new record), with no `activeSeconds`
// in any request and no Next in My Work afterwards; the reopening's reason in
// the timeline and the version label with the reason in the comparison
// (EVAL-REOPEN-013, client half) and the QAS's rework banner after an
// Administrator reopening (UI-SCORE-LIFE-019, re-proved); 422
// VALIDATION_FAILED (field messages, the error summary taking focus, a general
// error for a path with no field, every typed value kept, the request ID for
// copy); 422 DEFAULT_OWNER_INELIGIBLE (the next-owner field with its
// message); 422 BREACH_DOCUMENTATION_REQUIRED (the breach fields with the
// categories of `error.details`); one intent per send, the key reused for the
// same inputs on the same version and renewed when the inputs change; and 403
// NOT_CURRENT_OWNER on handleActionResult with a dialog context.
//
// Staged under tests/_pending/slice10/unit/evaluation/; the 10b pre-flight
// moves it to tests/unit/evaluation/ by removing the `_pending/slice10/`
// segment, so the imports below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Results,
// Errors, and Conflicts; Action Panels: one intent per send; Active-time
// counter: never from a More actions dialog; Next in My Work: not after a More
// actions dialog), the evaluation-workflow design (Corrections and
// Administrator Reopening; the error table) and decisions G244 and G245 in
// docs/research/slice10/decisions-10.md. G245's toast copy is under owner
// review; the strings live in COPY of the helper.
//
// UI-PAGE-ERR-026 and 027 are proven on handleActionResult with a dialog
// context: EVAL runs no responsibility check for these three actions, so no
// App scenario can return NOT_CURRENT_OWNER for them (plan notes, B10).
//
// Markers: the UI-PAGE ERR, INTENT, ACTIVE-002, NEXT-002, SLA-BREACH-017 and
// EVAL-ACTIONS-009 IDs cited are the slice-10 dialogs' half of specs owned by
// earlier plans; they close at the 10b marker pass (G220).
//
// Vitest project 'ui' (jsdom), fake timers at START_ISO. Test data only:
// every name and ID is fictional.

import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '../../../src/data/api.js';
import { handleActionResult } from '../../../src/evaluation/actionResults.js';
import { pageModeFor } from '../../../src/evaluation/pageMode.js';
import { ACTION_LABELS, STATUS_LABELS, VERSION_REASON_LABELS } from '../../../src/ui/labels.js';
import { reply, replyError } from '../../helpers/server/boot-fake-api.js';
import { ACTIVE_CATEGORY_DETAILS, BREACH_REQUIRED_MESSAGE } from '../../helpers/server/sla-close-fixtures.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import {
  adminEntries,
  afterCareNavigatorCorrection,
  afterEncounterCorrection,
  afterReopen,
  CARE_NAVIGATORS,
  chooseDestination,
  closeAdminPage,
  closedForAdmin,
  coachingOpenForAdmin,
  comboboxes,
  commitRecord,
  CORRECTION_REASON,
  COPY,
  dialogWithButton,
  DIRECTORY,
  EVAL_ID,
  openAdminPage,
  openCareNavigatorDialog,
  openEncounterDialog,
  openReopenDialog,
  pickOption,
  PEOPLE,
  REOPEN_REASON,
  START_ISO,
  toastTexts,
  typeReason,
} from '../../helpers/ui/admin-dialog-projections.js';
import { activeAttemptOf, reopenedToRework, squash, storedAttempt } from '../../helpers/ui/evaluation-projections.js';
import { closeScoringForm, openScoringForm } from '../helpers/scoring-fixtures.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';

vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const UUID = /^[0-9a-f-]{36}$/i;
const LATER = new Date(Date.parse(START_ISO) + 4 * 60 * 60 * 1000).toISOString();
const REASON_MESSAGE = 'Say why this evaluation is reopened, in at least 10 characters.';
const GENERAL_MESSAGE = 'This evaluation cannot be reopened from its current state.';
const OWNER_MESSAGE = 'Choose an active QAS in this program.';

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeAdminPage();
});

const confirmName = COPY.reopenButton(EVAL_ID);
const reopenDialog = () => dialogWithButton(confirmName);
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function pageMode() {
  return document.getElementById('main-content')?.querySelector('[data-page-mode]')?.getAttribute('data-page-mode') ?? null;
}

async function reopenWith(page, destination = 'qa_lead_review') {
  const dialog = await openReopenDialog(page.user);
  await chooseDestination(page.user, dialog, destination);
  await typeReason(page.user, dialog);
  await page.user.click(within(dialog).getByRole('button', { name: confirmName }));
  await settle(40);
}

function validationFailed(fields, requestId = 'req-reopen-validation') {
  return reply(422, { error: { code: 'VALIDATION_FAILED', message: 'Check the highlighted fields.', fields, details: { requestId } } });
}

function postActionSlotFilled() {
  const slot = document.querySelector('[data-slot="post-action-slot"]');
  return Boolean(slot && squash(slot.textContent) !== '');
}

describe('a 2xx result', () => {
  // @spec UI-PAGE-ERR-004, UI-PAGE-ERR-005, UI-PAGE-ERR-006, UI-PAGE-ERR-007, UI-PAGE-ACTIVE-002, UI-PAGE-NEXT-002
  it('replaces the record, toasts "{ID} reopened to QA Lead Review", closes the clean dialog and applies pageModeFor, with no activeSeconds and no Next in My Work', async () => {
    const record = closedForAdmin();
    const next = afterReopen(record, { destination: 'qa_lead_review' });
    const page = await openAdminPage({ records: [record], actions: { adminReopen: [commitRecord(next)] } });
    await reopenWith(page, 'qa_lead_review');

    expect(reopenDialog()).toBeNull();
    expect(toastTexts('status')).toContain(squash(COPY.reopenedToast(EVAL_ID, 'qa_lead_review')));
    expect(squash(document.getElementById('main-content')?.textContent)).toContain(squash(STATUS_LABELS.submitted.long));
    expect(pageMode()).toBe(pageModeFor(next));
    expect(page.sends('adminReopen')[0].body).not.toHaveProperty('activeSeconds');
    expect(postActionSlotFilled(), 'no Next in My Work after a More actions dialog').toBe(false);

    // Cleared and clean: an in-app move needs no unsaved-changes question.
    await page.navigateTo('#/work');
    expect(window.location.hash).toBe('#/work');
  });

  // @spec UI-PAGE-ERR-005, UI-PAGE-ACTIVE-002, UI-PAGE-NEXT-002
  it('toasts "{ID} reopened to QAS Rework" after a reopening to rework', async () => {
    const record = closedForAdmin();
    const page = await openAdminPage({ records: [record], actions: { adminReopen: [commitRecord(afterReopen(record, { destination: 'qas_rework' }))] } });
    await reopenWith(page, 'qas_rework');
    expect(toastTexts('status')).toContain(squash(COPY.reopenedToast(EVAL_ID, 'qas_rework')));
    expect(page.sends('adminReopen')[0].body).not.toHaveProperty('activeSeconds');
    expect(postActionSlotFilled()).toBe(false);
  });

  // @spec UI-PAGE-ERR-005, UI-PAGE-ERR-006, UI-PAGE-ACTIVE-002, UI-PAGE-NEXT-002
  it('toasts "{ID} encounter corrected" after an encounter correction', async () => {
    const record = closedForAdmin();
    const next = afterEncounterCorrection(record, { encounterLocal: '2026-10-01T15:00', encounterAtIso: '2026-10-01T19:00:00.000Z', hours: 7 });
    const page = await openAdminPage({ records: [record], actions: { correctEncounter: [commitRecord(next)] } });
    const dialog = await openEncounterDialog(page.user);
    const input = dialog.querySelector('input[type="datetime-local"]');
    await act(async () => {
      fireEvent.change(input, { target: { value: '2026-10-01T15:00' } });
      fireEvent.blur(input);
    });
    await typeReason(page.user, dialog, CORRECTION_REASON);
    await page.user.click(within(dialog).getByRole('button', { name: ACTION_LABELS.correctEncounter }));
    await settle(40);

    expect(dialogWithButton(ACTION_LABELS.correctEncounter)).toBeNull();
    expect(toastTexts('status')).toContain(squash(COPY.encounterToast(EVAL_ID)));
    expect(page.sends('correctEncounter')[0].body).not.toHaveProperty('activeSeconds');
    expect(postActionSlotFilled()).toBe(false);
  });

  // @spec UI-PAGE-ERR-005, UI-PAGE-ACTIVE-002, UI-PAGE-NEXT-002
  it('toasts "{ID} Care Navigator corrected to {name}" after a Care Navigator correction', async () => {
    const record = closedForAdmin();
    const next = afterCareNavigatorCorrection(record, CARE_NAVIGATORS.second);
    const page = await openAdminPage({ records: [record], actions: { correctCareNavigator: [commitRecord(next)] } });
    const dialog = await openCareNavigatorDialog(page.user);
    await pickOption(page.user, comboboxes(dialog)[0], CARE_NAVIGATORS.second.name);
    await typeReason(page.user, dialog, CORRECTION_REASON);
    await page.user.click(within(dialog).getByRole('button', { name: ACTION_LABELS.correctCareNavigator }));
    await settle(40);

    expect(toastTexts('status')).toContain(squash(COPY.careNavigatorToast(EVAL_ID, CARE_NAVIGATORS.second.name)));
    expect(page.sends('correctCareNavigator')[0].body).not.toHaveProperty('activeSeconds');
    expect(postActionSlotFilled()).toBe(false);
  });
});

describe('the reopening on the page afterwards', () => {
  // @spec EVAL-REOPEN-013
  it('shows the Administrator\'s reopening reason in the timeline entry and the version label with the reason in the comparison', async () => {
    const record = closedForAdmin();
    const next = afterReopen(record, { destination: 'qa_lead_review' });
    const page = await openAdminPage({ records: [record], actions: { adminReopen: [commitRecord(next)] } });
    await reopenWith(page, 'qa_lead_review');

    const timeline = document.getElementById('timeline');
    expect(timeline, 'the timeline region').not.toBeNull();
    expect(squash(timeline.textContent)).toContain(squash(REOPEN_REASON));

    const versions = document.getElementById('versions');
    expect(versions, 'the versions section').not.toBeNull();
    expect(squash(versions.textContent)).toContain(squash(VERSION_REASON_LABELS.admin_reopened));
    expect(squash(versions.textContent)).toContain(squash(REOPEN_REASON));
  });

  // @spec EVAL-REOPEN-013, UI-SCORE-LIFE-019
  it('shows the assigned QAS the reopening reason in the rework form banner', async () => {
    closeAdminPage();
    const record = reopenedToRework({ reworkInProgress: false, allowedActions: ['update', 'submit'] });
    try {
      await openScoringForm({ role: 'qas', hash: `#/evaluations/${EVAL_ID}`, records: [record] });
      await settle(40);
      const banner = document.getElementById('rework-reason');
      expect(banner, 'the rework banner #rework-reason').not.toBeNull();
      expect(squash(banner.textContent)).toContain(squash(REOPEN_REASON));
    } finally {
      closeScoringForm();
    }
  });
});

describe('422 results', () => {
  // @spec UI-PAGE-ERR-008, UI-PAGE-ERR-009, UI-PAGE-ERR-010, UI-PAGE-ERR-011, UI-PAGE-ERR-012, UI-PAGE-ERR-047, EVAL-ACTIONS-009
  it('VALIDATION_FAILED: the message at the reason, an error summary at the top that takes focus and links to it, a general error, every value kept, the request ID offered', async () => {
    const page = await openAdminPage({
      records: [closedForAdmin()],
      actions: { adminReopen: [validationFailed({ reason: REASON_MESSAGE, 'content.unknown': GENERAL_MESSAGE })] },
    });
    await reopenWith(page, 'qas_rework');

    const dialog = reopenDialog();
    expect(dialog, 'the dialog stays open').not.toBeNull();
    const reason = within(dialog).getByRole('textbox', { name: /reason/i });
    expect(reason).toHaveValue(REOPEN_REASON);
    expect(reason).toHaveAttribute('aria-invalid', 'true');
    expect(reason).toHaveAccessibleDescription(new RegExp(escape(REASON_MESSAGE)));
    expect(within(dialog).getByRole('radio', { name: 'QAS Rework' })).toBeChecked();

    const summary = dialog.querySelector('[data-slot="error-summary"]');
    expect(summary, 'the error summary').not.toBeNull();
    expect(document.activeElement).toBe(summary);
    const link = [...summary.querySelectorAll('a')].find((a) => a.getAttribute('href') === `#${reason.id}`);
    expect(link, 'a link to the reason field').toBeDefined();
    expect(summary.textContent).toContain(GENERAL_MESSAGE);
    expect(dialog.textContent).toContain('req-reopen-validation');
    expect(within(dialog).getByRole('button', { name: /Copy request ID/i })).toBeTruthy();
    expect(toastTexts('status').some((t) => t.includes(EVAL_ID))).toBe(false);
  });

  // @spec UI-PAGE-ERR-008, UI-PAGE-ERR-012, EVAL-ACTIONS-009
  it('VALIDATION_FAILED on a correction: the message at the Care Navigator field, the choice and the reason kept', async () => {
    const page = await openAdminPage({
      records: [closedForAdmin()],
      actions: { correctCareNavigator: [validationFailed({ careNavigatorId: 'Choose an active Care Navigator assigned to this program.' }, 'req-cn-validation')] },
    });
    const dialog = await openCareNavigatorDialog(page.user);
    await pickOption(page.user, comboboxes(dialog)[0], CARE_NAVIGATORS.second.name);
    await typeReason(page.user, dialog, CORRECTION_REASON);
    await page.user.click(within(dialog).getByRole('button', { name: ACTION_LABELS.correctCareNavigator }));
    await settle(40);

    const kept = dialogWithButton(ACTION_LABELS.correctCareNavigator);
    expect(kept).not.toBeNull();
    const [choice] = comboboxes(kept);
    expect(choice).toHaveTextContent(CARE_NAVIGATORS.second.name);
    expect(choice).toHaveAccessibleDescription(/Choose an active Care Navigator assigned to this program\./);
    expect(within(kept).getByRole('textbox', { name: /reason/i })).toHaveValue(CORRECTION_REASON);
  });

  // @spec UI-PAGE-ERR-015
  it('DEFAULT_OWNER_INELIGIBLE: shows the next-owner field with the message from error.fields', async () => {
    const page = await openAdminPage({
      records: [closedForAdmin()],
      actions: {
        adminReopen: [
          reply(422, {
            error: {
              code: 'DEFAULT_OWNER_INELIGIBLE',
              message: 'The assigned QAS can no longer take this stage.',
              fields: { nextStageOwnerUserId: OWNER_MESSAGE },
              details: { stageType: 'qas_rework', defaultOwnerUserId: PEOPLE.qas.id, reason: 'inactive', requestId: 'req-owner' },
            },
          }),
        ],
      },
    });
    await reopenWith(page, 'qas_rework');
    const dialog = reopenDialog();
    const boxes = comboboxes(dialog);
    expect(boxes, 'the next-owner field').toHaveLength(1);
    expect(boxes[0]).toHaveAccessibleDescription(new RegExp(escape(OWNER_MESSAGE)));
    expect(within(dialog).getByRole('textbox', { name: /reason/i })).toHaveValue(REOPEN_REASON);
  });

  // @spec UI-PAGE-ERR-013, UI-PAGE-ERR-014, SLA-BREACH-017, EVAL-ACTIONS-009
  it('BREACH_DOCUMENTATION_REQUIRED: shows the breach fields with the categories of error.details and keeps the reason', async () => {
    const page = await openAdminPage({
      records: [coachingOpenForAdmin({ deadlineIso: LATER })],
      actions: {
        adminReopen: [
          reply(422, {
            error: {
              code: 'BREACH_DOCUMENTATION_REQUIRED',
              message: BREACH_REQUIRED_MESSAGE,
              fields: { breach: BREACH_REQUIRED_MESSAGE },
              details: { categories: ACTIVE_CATEGORY_DETAILS, requestId: 'req-breach' },
            },
          }),
        ],
      },
    });
    await reopenWith(page, 'qa_lead_review');
    const dialog = reopenDialog();
    const category = within(dialog).queryByRole('combobox', { name: /Breach category/i });
    expect(category, 'the breach fields').not.toBeNull();
    expect(dialog.textContent).toContain(BREACH_REQUIRED_MESSAGE);
    await page.user.click(category);
    await settle(10);
    expect(screen.getAllByRole('option').map((o) => o.textContent.trim())).toEqual(ACTIVE_CATEGORY_DETAILS.map((c) => c.label));
    await page.user.keyboard('{Escape}');
    expect(within(dialog).getByRole('textbox', { name: /reason/i })).toHaveValue(REOPEN_REASON);
  });
});

describe('one intent per send', () => {
  // @spec UI-PAGE-INTENT-001, UI-PAGE-INTENT-002, UI-PAGE-INTENT-003
  it('reuses the key when the same inputs go again on the same version after a retryable failure', async () => {
    const record = closedForAdmin();
    const page = await openAdminPage({
      records: [record],
      actions: { adminReopen: [replyError(503, 'STORE_BUSY', 'The data store is busy. Try again in a moment.'), commitRecord(afterReopen(record))] },
    });
    await reopenWith(page, 'qa_lead_review');
    const dialog = reopenDialog();
    expect(dialog, 'the dialog stays open after the failure').not.toBeNull();
    await page.user.click(within(dialog).getByRole('button', { name: confirmName }));
    await settle(40);

    const [first, second] = page.sends('adminReopen');
    expect(second).toBeDefined();
    expect(first.body.baseVersion).toBe(record.version);
    expect(first.headers['idempotency-key']).toMatch(UUID);
    expect(second.headers['idempotency-key']).toBe(first.headers['idempotency-key']);
    expect(second.body).toEqual(first.body);
  });

  // @spec UI-PAGE-INTENT-004
  it('sends a new intent with a new key when the inputs change after a send', async () => {
    const record = closedForAdmin();
    const page = await openAdminPage({
      records: [record],
      actions: { adminReopen: [replyError(503, 'STORE_BUSY', 'The data store is busy. Try again in a moment.'), commitRecord(afterReopen(record, { destination: 'qas_rework' }))] },
    });
    await reopenWith(page, 'qa_lead_review');
    const dialog = reopenDialog();
    await chooseDestination(page.user, dialog, 'qas_rework');
    await page.user.click(within(dialog).getByRole('button', { name: confirmName }));
    await settle(40);

    const [first, second] = page.sends('adminReopen');
    expect(second.body).toEqual({ baseVersion: record.version, destination: 'qas_rework', reason: REOPEN_REASON });
    expect(second.headers['idempotency-key']).toMatch(UUID);
    expect(second.headers['idempotency-key']).not.toBe(first.headers['idempotency-key']);
  });
});

describe('403 NOT_CURRENT_OWNER from a More actions dialog (handleActionResult)', () => {
  const notCurrentOwner = () => new ApiError({ code: 'NOT_CURRENT_OWNER', status: 403, message: 'Another user now owns this stage.', fields: {}, details: { requestId: 'req-owner-moved' } });

  /** The record after the open Ops Coaching attempt moved to the Operational Lead, with `allowedActions`. */
  function movedTo(allowedActions) {
    const coaching = storedAttempt({ n: 3, stageType: 'ops_coaching', owner: PEOPLE.ops_lead });
    const base = coachingOpenForAdmin({ deadlineIso: LATER });
    return { ...base, version: base.version + 1, slaAttempts: [...base.slaAttempts.slice(0, -1), coaching], activeAttempt: activeAttemptOf(coaching), allowedActions };
  }

  function context(action, refetched, dirty = true) {
    return { evaluationId: EVAL_ID, action, bound: coachingOpenForAdmin({ deadlineIso: LATER }), fieldPaths: ['reason'], dirty, refetch: vi.fn(async () => refetched), users: DIRECTORY, timeZone: 'America/New_York', surface: 'dialog' };
  }

  // @spec UI-PAGE-ERR-026
  it.each(['adminReopen', 'correctEncounter', 'correctCareNavigator'])('%s: shows "{owner} now owns this stage." from the refetched record\'s current owner', async (action) => {
    const result = await handleActionResult({ error: notCurrentOwner() }, context(action, movedTo(adminEntries())));
    expect(result.ownerNotice).toBe(`${PEOPLE.ops_lead.name} now owns this stage.`);
  });

  // @spec UI-PAGE-ERR-027
  it.each(['adminReopen', 'correctEncounter', 'correctCareNavigator'])('%s: refetches, and enters the preserved-text state only when the action is no longer allowed', async (action) => {
    const stillAllowed = context(action, movedTo(adminEntries()));
    const kept = await handleActionResult({ error: notCurrentOwner() }, stillAllowed);
    expect(stillAllowed.refetch).toHaveBeenCalledTimes(1);
    expect(kept.unavailable).toBeNull();

    const gone = context(action, movedTo([]));
    const preserved = await handleActionResult({ error: notCurrentOwner() }, gone);
    expect(gone.refetch).toHaveBeenCalledTimes(1);
    expect(preserved.unavailable).toBe(`${ACTION_LABELS[action]} is no longer available: Another user now owns this stage.`);
  });
});
