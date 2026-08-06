// App-level tests for the coaching panel's "Coaching delivered on" date
// (build slice 6, sub-slice 6a, area A3): src/evaluation/panels/CoachingPanel.jsx
// renders it through src/ui/DateTimeInput.jsx `DateInput`, bounded by `max`
// today and `min` the date of the `assignToOperations` decision that started
// the current coaching cycle, both judged in the evaluation's frozen
// `content.timezone`; a date outside those bounds holds Submit coaching, so
// the panel never sends a date the server refuses (EVAL-COACH-008 and 009,
// 422 VALIDATION_FAILED on `coachingDeliveredDate`).
//
// Staged under tests/_pending/slice6/unit/evaluation/; the 6a pre-flight
// moves it unchanged to tests/unit/evaluation/ (decision G147), so the
// imports below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Action
// Panels: the unmet requirements beneath a disabled primary button; the
// Coaching row: "not in the future and not before the assignment date, both
// judged in the evaluation's frozen content.timezone") and the
// evaluation-workflow design (Coaching response: the date "is not in the
// future in the evaluation timezone and not before the date of the
// assignToOperations decision that started the current coaching cycle";
// `returnCoaching` keeps the cycle and the assignee).
//
// Contract choices where no design fixes the detail: the date is labelled
// "Coaching delivered on" (the Record column's label) and an out-of-range
// date is listed among the unmet requirements under that label.
//
// The App is the black box (tests/unit/helpers/scoring-fixtures.js
// openScoringForm, signed in as the Operational Personnel user), fake timers
// at START_ISO: 2026-10-08T16:00:00.000Z, which is Thursday Oct 8 12:00 in
// America/New_York (the fixtures' content.timezone and the browser zone of
// the tests) and Friday Oct 9 05:00 in Pacific/Auckland (NZDT, UTC+13). The
// open Ops Coaching attempt is due at 18:00 EDT, so no breach documentation
// is needed.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { fireEvent, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ACTION_LABELS } from '../../../src/ui/labels.js';
import { reply, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { mainRegion, PEOPLE, scoredContent, squash, TEXT, withOperations } from '../../helpers/ui/evaluation-projections.js';
import { ulidId } from '../../helpers/ui/work-item-fixtures.js';
import { closeScoringForm, EVAL_ID, openScoringForm, settle } from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const HASH = `#/evaluations/${EVAL_ID}`;
const SUBMIT_PATH = `/api/evaluations/${EVAL_ID}/actions/submitCoaching`;
const NOTES = 'Reviewed the follow-up question with the navigator.';
const CORRECTIVE = 'Ask about missed appointments on every follow-up.';

const BLANK_REQUIRES = Object.freeze({
  reason: false,
  comment: false,
  instructions: false,
  breach: false,
  duplicateAcknowledgement: false,
  nextStageOwner: false,
  returnReasonCodes: false,
});

function entry(action, requires = {}, minLength = null) {
  return { action, requires: { ...BLANK_REQUIRES, ...requires }, minLength };
}

/** A QA Lead `assigned_to_operations` decision made at `decidedAtIso`. */
function assignment(n, decidedAtIso) {
  return {
    id: ulidId('HIS', 10 + n),
    decision: 'assigned_to_operations',
    versionNumber: 1,
    decidedAtIso,
    decidedByUserId: PEOPLE.qa_lead.id,
    comment: TEXT.reviewComment,
    instructions: TEXT.instructions,
    assignedOpsUserId: PEOPLE.ops_personnel.id,
    completedAttemptId: ulidId('ATT', 2 + n),
    returnReasonCodes: [],
  };
}

/** The coaching response the server allocates at assignment (newCoachingResponse). */
function draftResponse(attemptNumber) {
  return {
    id: ulidId('HIS', 60 + attemptNumber),
    attemptNumber,
    status: 'draft',
    notes: null,
    correctiveAction: null,
    expectedImprovement: null,
    coachingDeliveredDate: null,
    supportingNotes: null,
    careNavigatorResponse: null,
    savedAtIso: null,
    submittedAtIso: null,
    submittedByUserId: null,
  };
}

/** Attempt 1, submitted and returned by the QA Lead at `endedAtIso`. */
function returnedAttempt(endedAtIso) {
  return {
    ...draftResponse(1),
    status: 'submitted',
    notes: TEXT.priorCoachingNotes,
    correctiveAction: TEXT.coachingCorrective,
    coachingDeliveredDate: '2026-10-05',
    savedAtIso: endedAtIso,
    submittedAtIso: endedAtIso,
    submittedByUserId: PEOPLE.ops_personnel.id,
    endedKind: 'returned_to_operations',
    endedReason: TEXT.priorCoachingReturnReason,
    endedByUserId: PEOPLE.qa_lead.id,
    endedAtIso,
  };
}

/** An `assigned_ops` record read by its assigned Operational Personnel user. */
function coachingRecord({ timezone, reviewDecisions = [assignment(1, '2026-10-05T17:00:00.000Z')], coachingHistory = [] } = {}) {
  return withOperations({
    content: scoredContent(timezone ? { timezone } : {}),
    reviewDecisions,
    coachingResponse: draftResponse(coachingHistory.length + 1),
    coachingHistory,
    allowedActions: [entry('saveCoachingDraft'), entry('submitCoaching')],
  });
}

afterEach(() => {
  closeScoringForm();
});

async function open(record) {
  const page = await openScoringForm({
    role: 'ops_personnel',
    hash: HASH,
    records: [record],
    actionResponders: {
      submitCoaching: [() => reply(200, { data: { ...record, version: 8, status: 'coaching_delivered', allowedActions: [], activeAttempt: null }, meta: { storeEpoch: STORE_EPOCH, storeRev: 43 } })],
    },
  });
  await settle(40);
  return page;
}

function coachingPanel() {
  const heading = within(mainRegion()).queryByRole('heading', { level: 2, name: /^Coaching for / });
  const panel = heading?.closest('[data-shortcut-region]') ?? null;
  expect(panel, 'the coaching panel').not.toBeNull();
  return panel;
}

const deliveredOn = () => within(coachingPanel()).getByLabelText(/^Coaching delivered on/i);
const submitButton = () => within(coachingPanel()).getByRole('button', { name: ACTION_LABELS.submitCoaching });
const unavailable = (button) => button.disabled || button.getAttribute('aria-disabled') === 'true';
const unmetText = () => squash(coachingPanel().querySelector('[data-slot="unmet-requirements"]')?.textContent ?? '');

/** Fill the other required inputs (notes, corrective action), so only the date decides the send. */
async function fillRequiredText(user) {
  await user.type(within(coachingPanel()).getByRole('textbox', { name: /^Coaching notes/i }), NOTES);
  await settle(10);
  await user.type(within(coachingPanel()).getByRole('textbox', { name: /^Corrective action/i }), CORRECTIVE);
  await settle(10);
}

async function setDate(value) {
  fireEvent.change(deliveredOn(), { target: { value } });
  await settle(20);
}

/** The date is refused: Submit coaching stays unavailable, the unmet list names the field, and clicking sends nothing. */
async function expectRefused(page, value) {
  await setDate(value);
  expect(unavailable(submitButton()), `${value} holds Submit coaching`).toBe(true);
  expect(unmetText()).toContain(squash('Coaching delivered on'));
  await page.user.click(submitButton());
  await settle(20);
  expect(page.fake.requestsTo('POST', SUBMIT_PATH)).toHaveLength(0);
}

async function expectAccepted(value) {
  await setDate(value);
  expect(unavailable(submitButton()), `${value} lets Submit coaching send`).toBe(false);
}

// ---------------------------------------------------------------------------

describe('coaching delivered on: not in the future', () => {
  // @spec UI-PAGE-PANEL-026
  it('bounds the DateInput by today in the record timezone and refuses tomorrow', async () => {
    const page = await open(coachingRecord());
    await fillRequiredText(page.user);

    expect(deliveredOn()).toHaveAttribute('type', 'date');
    expect(deliveredOn()).toHaveAttribute('max', '2026-10-08');

    await expectRefused(page, '2026-10-09');
    await expectAccepted('2026-10-08');

    await page.user.click(submitButton());
    await settle(40);
    const sent = page.fake.requestsTo('POST', SUBMIT_PATH);
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toMatchObject({ baseVersion: 7, notes: NOTES, correctiveAction: CORRECTIVE, coachingDeliveredDate: '2026-10-08' });
  });

  // @spec UI-PAGE-PANEL-026
  it('judges today in the frozen content.timezone, not the browser zone', async () => {
    // 16:00Z on Oct 8 is already Oct 9 in Pacific/Auckland, while the browser zone still reads Oct 8.
    const page = await open(coachingRecord({ timezone: 'Pacific/Auckland' }));
    await fillRequiredText(page.user);

    expect(deliveredOn()).toHaveAttribute('max', '2026-10-09');
    await expectAccepted('2026-10-09');
    await expectRefused(page, '2026-10-10');
  });
});

describe('coaching delivered on: not before the Operations assignment', () => {
  // @spec UI-PAGE-PANEL-027
  it('bounds the DateInput by the assignment date and refuses the day before', async () => {
    const page = await open(coachingRecord());
    await fillRequiredText(page.user);

    expect(deliveredOn()).toHaveAttribute('min', '2026-10-05');
    await expectRefused(page, '2026-10-04');
    await expectAccepted('2026-10-05');
  });

  // @spec UI-PAGE-PANEL-027
  it('judges the assignment date in the frozen content.timezone', async () => {
    // 23:30Z on Oct 5 is Oct 5 19:30 in New York and Oct 6 12:30 in Auckland.
    const page = await open(coachingRecord({ timezone: 'Pacific/Auckland', reviewDecisions: [assignment(1, '2026-10-05T23:30:00.000Z')] }));
    await fillRequiredText(page.user);

    expect(deliveredOn()).toHaveAttribute('min', '2026-10-06');
    await expectRefused(page, '2026-10-05');
    await expectAccepted('2026-10-06');
  });

  // @spec UI-PAGE-PANEL-027
  it('uses the assignment that started the current cycle: the latest assignment, unchanged by a coaching return', async () => {
    // An earlier cycle was assigned on Oct 1; the current one on Oct 5; attempt 1 of this cycle was returned on Oct 7.
    const page = await open(
      coachingRecord({
        reviewDecisions: [assignment(1, '2026-10-01T17:00:00.000Z'), assignment(2, '2026-10-05T17:00:00.000Z')],
        coachingHistory: [returnedAttempt('2026-10-07T17:00:00.000Z')],
      }),
    );
    await fillRequiredText(page.user);

    expect(deliveredOn()).toHaveAttribute('min', '2026-10-05');
    await expectRefused(page, '2026-10-02');
    await expectAccepted('2026-10-05');
  });
});
