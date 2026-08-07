// Evaluation read projections and user directories for the client tests of
// the Reassign stage owner dialog (build slice 7, sub-slice 7a, area A3; used
// by A4 and A5 too): records with an open SLA attempt whose read offers
// `reassignSlaOwner`, built on tests/helpers/ui/evaluation-projections.js.
//
//   REASSIGN_ENTRY            the `allowedActions` entry of `reassignSlaOwner`
//                             in the server's shape: `requires.reason` true
//                             (REASON_ACTIONS of server/services/evaluations/
//                             read.js), every other requirement false.
//   actionEntry(action, req)  any other entry in the same shape.
//   FORMER_QA_LEAD            a QA Lead who is no longer in the directory
//                             (the owner made invalid, `user_missing`).
//   SECOND_USERS              a second active HAVEN user of each stage role:
//                             `qaLeadTwo`, `qasTwo`, `opsTwo`.
//   OUT_OF_SCOPE_USERS        Operational Personnel users eligibleOwnersFor
//                             leaves out: `opsNorth` (another program) and
//                             `opsInactive` (inactive).
//   DIRECTORY_ONE_PER_ROLE    DIRECTORY of evaluation-projections.js: the six
//                             role users plus an inactive former QAS.
//   DIRECTORY_TWO_PER_ROLE    the same plus SECOND_USERS and
//                             OUT_OF_SCOPE_USERS.
//   poolReview(o)             submitted, the open QA Lead Review attempt in
//                             the QA Lead pool; `calendar` sets the attempt's
//                             calendar snapshot (CALENDARS.ET by default).
//   namedReview(o)            submitted, the open QA Lead Review attempt owned
//                             by `owner` (the QA Lead by default);
//                             `missingOwnerReason` marks the owner invalid in
//                             EVAL's open-attempt shape.
//   invalidOwnerReview(o)     namedReview owned by FORMER_QA_LEAD with
//                             `missingOwnerReason` `user_missing` (G161).
//   opsCoachingRecord(o)      assigned_ops, the open Ops Coaching attempt owned
//                             by the Operational Personnel user.
//   reassignSummary(o)        EVAL's QA Lead draft summary projection: the
//                             open QAS Submission attempt owned by the QAS.
//   afterReassignment(r, o)   `r` as the server returns it after a
//                             reassignment to `o` (a directory user, or null
//                             for the QA Lead pool): version + 1, a new
//                             ownership entry, the same attempt and deadline.
//   ownerChoiceLabels(r, dir) the owner choices the dialog lists for `r`:
//                             SLA's eligibleOwnersFor(r, stageType, dir)
//                             without the current owner, a user by name, the
//                             pool as poolLabel(role) (UI-PAGE-DIALOG-010,
//                             SLA-UI-006, G156).
//
// `allowedActions` default to [REASSIGN_ENTRY]; pass the reader's list to
// add the mode's actions. Every record is EVAL_ID at version 7 (the summary
// at version 3, as draftSummary builds it), open attempts started Thursday
// 2026-10-08 09:00 EDT with the deadline at 18:00 EDT (OPEN_TIMES), so the
// attempts are on track at START_ISO.
//
// Shapes follow docs/intent/evaluation-workflow/evaluation-workflow-design.md
// (computed read fields, the open-attempt shape, the QA Lead draft summary),
// docs/intent/sla/sla-design.md (ownership history, eligibleOwnersFor) and
// docs/research/slice7/decisions-7.md (G156, G160, G161).
//
// Final location: tests/helpers/ui/reassign-projections.js (imports below are
// relative to that location).
//
// Test data only: every name and ID is fictional.

import { eligibleOwnersFor } from '../../../src/domain/sla.js';
import { poolLabel } from '../../../src/ui/labels.js';
import { userId } from '../server/boot-fake-api.js';
import {
  activeAttemptOf,
  DIRECTORY,
  draftSummary,
  EVAL_ID,
  OPEN_TIMES,
  PEOPLE,
  storedAttempt,
  submittedForReview,
  withOperations,
} from './evaluation-projections.js';
import { CALENDARS, DIRECTORY_USERS, ulidId } from './work-item-fixtures.js';

export { CALENDARS, DIRECTORY, EVAL_ID, OPEN_TIMES, PEOPLE };

const BLANK_REQUIRES = Object.freeze({
  reason: false,
  comment: false,
  instructions: false,
  breach: false,
  duplicateAcknowledgement: false,
  nextStageOwner: false,
  returnReasonCodes: false,
});

/** One `allowedActions` entry in the server's shape `{ action, requires, minLength }`. */
export function actionEntry(action, requires = {}, minLength = null) {
  return { action, requires: { ...BLANK_REQUIRES, ...requires }, minLength };
}

export const REASSIGN_ENTRY = Object.freeze(actionEntry('reassignSlaOwner', { reason: true }));

/** A QA Lead who left: not in any directory, so an attempt they own has an invalid owner. */
export const FORMER_QA_LEAD = Object.freeze({ id: userId(11), name: 'Test QA Lead Former', role: 'qa_lead' });

const active = (id, name, role, programCodes = ['HAVEN']) => Object.freeze({ id, name, role, status: 'active', programCodes: Object.freeze(programCodes) });

export const SECOND_USERS = Object.freeze({
  qaLeadTwo: DIRECTORY_USERS.qaLeadTwo,
  qasTwo: active(userId(9), 'Test QAS Two', 'qas'),
  opsTwo: active(userId(10), 'Test Ops Personnel Two', 'ops_personnel'),
});

export const OUT_OF_SCOPE_USERS = Object.freeze({
  opsNorth: active(userId(12), 'Test Ops Personnel North', 'ops_personnel', ['NORTH']),
  opsInactive: Object.freeze({ ...active(userId(13), 'Test Ops Personnel Former', 'ops_personnel'), status: 'inactive' }),
});

export const DIRECTORY_ONE_PER_ROLE = DIRECTORY;
export const DIRECTORY_TWO_PER_ROLE = Object.freeze([...DIRECTORY, ...Object.values(SECOND_USERS), ...Object.values(OUT_OF_SCOPE_USERS)]);

/** The submitted record's closed QAS Submission attempt, as submittedForReview builds it. */
function submissionDone() {
  return submittedForReview().slaAttempts[0];
}

/** Submitted, the open QA Lead Review attempt in the QA Lead pool. */
export function poolReview({ calendar = CALENDARS.ET, allowedActions = [REASSIGN_ENTRY], ...overrides } = {}) {
  const review = { ...storedAttempt({ n: 2, stageType: 'qa_lead_review', owner: null }), calendarSnapshot: calendar };
  return submittedForReview({ slaAttempts: [submissionDone(), review], activeAttempt: activeAttemptOf(review), allowedActions, ...overrides });
}

/** Submitted, the open QA Lead Review attempt owned by `owner`. */
export function namedReview({ owner = PEOPLE.qa_lead, missingOwnerReason = null, allowedActions = [REASSIGN_ENTRY], ...overrides } = {}) {
  const review = storedAttempt({ n: 2, stageType: 'qa_lead_review', owner });
  return submittedForReview({
    slaAttempts: [submissionDone(), review],
    activeAttempt: activeAttemptOf(review, { missingOwnerReason }),
    allowedActions,
    ...overrides,
  });
}

/** The open QA Lead Review attempt's owner left the directory: EVAL reports `user_missing` (G161). */
export function invalidOwnerReview(overrides = {}) {
  return namedReview({ owner: FORMER_QA_LEAD, missingOwnerReason: 'user_missing', ...overrides });
}

/** With Operations, the open Ops Coaching attempt owned by the Operational Personnel user. */
export function opsCoachingRecord({ allowedActions = [REASSIGN_ENTRY], ...overrides } = {}) {
  return withOperations({ allowedActions, ...overrides });
}

/** EVAL's QA Lead draft summary projection with Reassign stage owner allowed. */
export function reassignSummary({ allowedActions = [REASSIGN_ENTRY], ...overrides } = {}) {
  return draftSummary({ allowedActions, ...overrides });
}

/**
 * `record` after a reassignment of its open attempt to `owner` (a directory
 * user, or null for the QA Lead pool), as the 2xx `data` carries it: version
 * + 1, the current ownership entry released and a new one appended, the same
 * attemptId and deadline.
 */
export function afterReassignment(record, owner, { reason = 'Reassigned in the test.', allowedActions = record.allowedActions } = {}) {
  const open = record.activeAttempt;
  const index = record.slaAttempts.findIndex((a) => a.id === open.attemptId);
  const stored = record.slaAttempts[index];
  const at = '2026-10-08T16:00:00.000Z';
  const pool = owner === null;
  const role = pool ? 'qa_lead' : owner.role;
  const history = stored.ownershipHistory.map((entry, i, all) => (i === all.length - 1 ? { ...entry, releasedAtIso: at } : entry));
  const entry = {
    id: ulidId('OWN', 50 + history.length),
    ownerKind: pool ? 'role_pool' : 'user',
    ownerUserId: pool ? null : owner.id,
    ownerRole: role,
    ownerNameSnapshot: pool ? role : owner.name,
    assignedAtIso: at,
    releasedAtIso: null,
    reason,
    assignedByUserId: PEOPLE.administrator.id,
    alreadyDueSoonAtAssignment: false,
    alreadyOverdueAtAssignment: false,
  };
  const reassigned = { ...stored, ownershipHistory: [...history, entry] };
  const slaAttempts = record.slaAttempts.map((a, i) => (i === index ? reassigned : a));
  const currentOwner = {
    ownershipEntryId: entry.id,
    ownerKind: entry.ownerKind,
    ownerUserId: entry.ownerUserId,
    ownerRole: entry.ownerRole,
    ownerNameSnapshot: pool ? null : owner.name,
  };
  return {
    ...record,
    version: record.version + 1,
    slaAttempts,
    activeAttempt: { ...open, currentOwner, missingOwnerReason: null },
    allowedActions,
  };
}

/** The owner choices for `record`: eligibleOwnersFor without the current owner, labelled as the dialog shows them. */
export function ownerChoiceLabels(record, directory) {
  const open = record.activeAttempt;
  const current = open.currentOwner;
  return eligibleOwnersFor(record, open.stageType, directory)
    .filter((o) => !(o.ownerKind === current.ownerKind && (o.ownerUserId ?? null) === (current.ownerUserId ?? null)))
    .map((o) => (o.ownerKind === 'role_pool' ? poolLabel(o.ownerRole) : o.ownerNameSnapshot));
}
