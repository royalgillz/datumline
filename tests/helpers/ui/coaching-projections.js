// Coaching and verification read projections for the client tests of the
// slice-6 coaching and verification panels (build slice 6, sub-slice 6a,
// area A2; decisions G134, G135, G137 and G138 in
// docs/research/slice6/decisions-6.md).
//
//   actionEntry(action, requires, minLength)
//                                one `allowedActions` entry in the server's
//                                full-projection shape.
//   coachEntries(actions)        the entries the server lists for the assigned
//                                Operational Personnel user on an
//                                `assigned_ops` record (saveCoachingDraft and
//                                submitCoaching by default).
//   verifyEntries(options)       the entries the server lists for a QA Lead on
//                                a `coaching_delivered` record (acceptCoaching
//                                and returnCoaching by default; `overdue`
//                                makes the Accept and close comment required
//                                with minLength 10).
//   draftResponse(n, fields, o)  a coaching response in the shape of the
//                                server's `newCoachingResponse`
//                                (server/services/evaluations/review.js):
//                                status `draft`, every field null unless
//                                given, `savedAtIso` and `submittedAtIso` null
//                                until saved (`o.savedAtIso`).
//   submittedResponse(n, fields) a submitted coaching response of attempt `n`.
//   coachingAssigned(options)    `assigned_ops` as assignToOperations leaves
//                                it: the Ops coaching attempt open for the
//                                Operational Personnel user, the draft
//                                response allocated with nothing saved.
//   coachingDelivered(options)   `coaching_delivered` as submitCoaching leaves
//                                it: Ops coaching completed, QA Lead
//                                Verification open in the QA Lead pool.
//   coachingRevision(options)    `assigned_ops` as returnCoaching leaves it:
//                                attempt 1 ended in `coachingHistory` with its
//                                return reason, attempt 2 a new draft
//                                pre-filled with attempt 1's fields.
//
// Every builder follows the convention of evaluation-projections.js:
// `allowedActions` is the reader's list and defaults to [] (pass
// coachEntries() or verifyEntries() for the acting reader), and any other
// option overrides the projection field of the same name.
//
// Instants: the assignment decision is Oct 5, 2026 17:00Z (evaluation-
// projections.js `withOperations`); an attempt that closed did so on Oct 6
// or Oct 7 at 17:00Z; the open attempt starts at 09:00 EDT on Oct 8 with a
// 9-hour allowance (OPEN_TIMES), so it is on track at START_ISO.
//
// Final location: tests/helpers/ui/coaching-projections.js (imports below
// are relative to that location).
//
// Test data only: every name, note and ID is fictional.

import { activeAttemptOf, PEOPLE, storedAttempt, TEXT, withOperations } from './evaluation-projections.js';
import { ulidId } from './work-item-fixtures.js';

export const COACH_ACTIONS = Object.freeze(['saveCoachingDraft', 'submitCoaching']);
export const VERIFY_ACTIONS = Object.freeze(['acceptCoaching', 'returnCoaching']);

/** Coaching texts of the fixtures, so a test can look for them on the page. */
export const COACHING_TEXT = Object.freeze({
  notes: TEXT.coachingNotes,
  correctiveAction: TEXT.coachingCorrective,
  expectedImprovement: 'Asks about missed appointments on the next five follow-up calls.',
  supportingNotes: 'Shared the call checklist after the session.',
  careNavigatorComment: TEXT.careNavigatorResponse,
  priorNotes: TEXT.priorCoachingNotes,
  returnReason: TEXT.priorCoachingReturnReason,
  instructions: TEXT.instructions,
});

/** The coaching delivered date of the fixtures' submitted attempts (after the Oct 5 assignment, before START_ISO). */
export const DELIVERED_DATE = '2026-10-07';

const BLANK_REQUIRES = Object.freeze({
  reason: false,
  comment: false,
  instructions: false,
  breach: false,
  duplicateAcknowledgement: false,
  nextStageOwner: false,
  returnReasonCodes: false,
});

/** One `allowedActions` entry in the server's shape. */
export function actionEntry(action, requires = {}, minLength = null) {
  return { action, requires: { ...BLANK_REQUIRES, ...requires }, minLength };
}

/** The assigned Operational Personnel user's entries on an `assigned_ops` record. */
export function coachEntries(actions = COACH_ACTIONS) {
  return actions.map((action) => actionEntry(action));
}

/** A QA Lead's entries on a `coaching_delivered` record; `overdue` requires the Accept and close comment. */
export function verifyEntries({ overdue = false, actions = VERIFY_ACTIONS } = {}) {
  const byAction = {
    acceptCoaching: actionEntry('acceptCoaching', { comment: overdue }, overdue ? 10 : null),
    returnCoaching: actionEntry('returnCoaching', { reason: true }),
  };
  return actions.map((action) => byAction[action] ?? actionEntry(action));
}

/** A coaching response in the server's `newCoachingResponse` shape: nothing saved until `savedAtIso` is given. */
export function draftResponse(attemptNumber = 1, fields = {}, { savedAtIso = null } = {}) {
  return {
    id: ulidId('HIS', 50 + attemptNumber),
    attemptNumber,
    status: 'draft',
    notes: null,
    correctiveAction: null,
    expectedImprovement: null,
    coachingDeliveredDate: null,
    supportingNotes: null,
    careNavigatorResponse: null,
    ...fields,
    savedAtIso,
    submittedAtIso: null,
    submittedByUserId: null,
  };
}

/** The filled coaching fields of a submitted attempt. */
export function filledFields(overrides = {}) {
  return {
    notes: COACHING_TEXT.notes,
    correctiveAction: COACHING_TEXT.correctiveAction,
    expectedImprovement: COACHING_TEXT.expectedImprovement,
    coachingDeliveredDate: DELIVERED_DATE,
    supportingNotes: COACHING_TEXT.supportingNotes,
    careNavigatorResponse: { kind: 'acknowledged', comment: COACHING_TEXT.careNavigatorComment },
    ...overrides,
  };
}

/** A submitted coaching response of attempt `n`, submitted by the Operational Personnel user on Oct 7 at 17:00Z. */
export function submittedResponse(attemptNumber = 1, fields = {}, { submittedAtIso = '2026-10-07T17:00:00.000Z' } = {}) {
  return {
    ...draftResponse(attemptNumber, filledFields(fields), { savedAtIso: submittedAtIso }),
    status: 'submitted',
    submittedAtIso,
    submittedByUserId: PEOPLE.ops_personnel.id,
  };
}

/** A closed stored attempt on `dayIso`: started 09:00 EDT, closed 13:00 EDT. */
function closedOn(n, stageType, owner, dayIso, closedByUserId) {
  return storedAttempt({
    n,
    stageType,
    owner,
    startedAtIso: `${dayIso}T13:00:00.000Z`,
    dueSoonAtIso: `${dayIso}T17:30:00.000Z`,
    deadlineIso: `${dayIso}T22:00:00.000Z`,
    followUpAtIso: `${dayIso}T23:00:00.000Z`,
    closedAtIso: `${dayIso}T17:00:00.000Z`,
    closedByUserId,
  });
}

/** The QAS Submission and QA Lead Review attempts that end before the assignment (as withOperations builds them). */
function beforeOperations() {
  return [closedOn(1, 'qas_submission', PEOPLE.qas, '2026-10-02', PEOPLE.qas.id), closedOn(2, 'qa_lead_review', null, '2026-10-05', PEOPLE.qa_lead.id)];
}

/**
 * `assigned_ops` right after assignToOperations: the draft response allocated with `savedAtIso` and
 * `submittedAtIso` null (G138), unless `coachingResponse` is given.
 */
export function coachingAssigned({ allowedActions = [], coachingResponse, coachingHistory = [], ...overrides } = {}) {
  return withOperations({
    coachingResponse: coachingResponse ?? draftResponse(coachingHistory.length + 1),
    coachingHistory,
    allowedActions,
    ...overrides,
  });
}

/** `coaching_delivered`: Ops coaching completed on Oct 7, QA Lead Verification open in the QA Lead pool. */
export function coachingDelivered({ allowedActions = [], coachingResponse, coachingHistory = [], ...overrides } = {}) {
  const coaching = closedOn(3, 'ops_coaching', PEOPLE.ops_personnel, '2026-10-07', PEOPLE.ops_personnel.id);
  const verification = storedAttempt({ n: 4, stageType: 'qa_lead_verification', owner: null });
  return withOperations({
    status: 'coaching_delivered',
    coachingResponse: coachingResponse ?? submittedResponse(coachingHistory.length + 1),
    coachingHistory,
    slaAttempts: [...beforeOperations(), coaching, verification],
    activeAttempt: activeAttemptOf(verification),
    allowedActions,
    ...overrides,
  });
}

/**
 * `assigned_ops` after returnCoaching: attempt 1 ended on Oct 7 with `returnReason`, attempt 2 a new
 * draft response pre-filled with attempt 1's fields (EVAL-COACH-015), Ops coaching open again.
 */
export function coachingRevision({ allowedActions = [], returnReason = COACHING_TEXT.returnReason, coachingResponse, coachingHistory, ...overrides } = {}) {
  const first = submittedResponse(1, { notes: COACHING_TEXT.priorNotes }, { submittedAtIso: '2026-10-06T17:00:00.000Z' });
  const history = coachingHistory ?? [
    {
      ...first,
      endedKind: 'returned_to_operations',
      endedReason: returnReason,
      endedByUserId: PEOPLE.qa_lead.id,
      endedAtIso: '2026-10-07T17:00:00.000Z',
    },
  ];
  const latest = history.at(-1);
  const copied = Object.fromEntries(
    ['notes', 'correctiveAction', 'expectedImprovement', 'coachingDeliveredDate', 'supportingNotes', 'careNavigatorResponse'].map((key) => [key, latest?.[key] ?? null]),
  );
  const coaching = storedAttempt({ n: 5, stageType: 'ops_coaching', owner: PEOPLE.ops_personnel });
  return withOperations({
    coachingResponse: coachingResponse ?? draftResponse(history.length + 1, copied),
    coachingHistory: history,
    slaAttempts: [
      ...beforeOperations(),
      closedOn(3, 'ops_coaching', PEOPLE.ops_personnel, '2026-10-06', PEOPLE.ops_personnel.id),
      closedOn(4, 'qa_lead_verification', null, '2026-10-07', PEOPLE.qa_lead.id),
      coaching,
    ],
    activeAttempt: activeAttemptOf(coaching),
    allowedActions,
    ...overrides,
  });
}
