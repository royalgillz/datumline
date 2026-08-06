// Unit tests for the success toasts of the coaching and verification actions
// (build slice 6, sub-slice 6a, area A6): src/evaluation/actionResults.js,
// the one action-result handler every evaluation surface shares, whose
// `TOAST_EFFECTS` gains the four coaching and verification effects of
// decision G136.
//
// Staged under tests/_pending/slice6/unit/evaluation/; the 6a pre-flight
// moves it by removing the `_pending/slice6/` segment (G147), so the imports
// below are relative to tests/unit/evaluation/.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md
// (Results, Errors, and Conflicts, the 2xx row: a success toast naming the
// effect), the design-system design (Feedback: an explicitly invoked action
// that commits is confirmed with a success toast) and decision G136 in
// docs/research/slice6/decisions-6.md:
//   saveCoachingDraft  "{ID} coaching draft saved"
//   submitCoaching     "{ID} coaching submitted"
//   acceptCoaching     "{ID} closed, coaching accepted"
//   returnCoaching     "{ID} returned to {Ops owner}", the owner of the
//                      `ops_coaching` stage the return opened.
//
// Partial in slice 6 (G148): UI-PAGE-ERR-005 also names the Reassign and
// Reopen dialogs (slices 7 and 10); UI-DS-FEED-003 is closed in slice 11.
// This file covers the coaching and verification halves.
//
// Vitest project 'ui'. Test data only: every name and ID is fictional.

import { describe, expect, it, vi } from 'vitest';

import { ApiError } from '../../../src/data/api.js';
import { handleActionResult } from '../../../src/evaluation/actionResults.js';
import { userId } from '../../helpers/server/boot-fake-api.js';
import {
  activeAttemptOf,
  closedRecord,
  DIRECTORY,
  EVAL_ID,
  PEOPLE,
  storedAttempt,
  TEXT,
  withOperations,
} from '../../helpers/ui/evaluation-projections.js';
import { ulidId, userAttemptOwner } from '../../helpers/ui/work-item-fixtures.js';

const TIME_ZONE = 'America/New_York';
const OPS = PEOPLE.ops_personnel;
const OPS_TWO = Object.freeze({ id: userId(11), name: 'Test Ops Personnel Two', role: 'ops_personnel', status: 'active', programCodes: ['HAVEN'] });
const USERS = Object.freeze([...DIRECTORY, OPS_TWO]);

function coachingResponse(status, extra = {}) {
  const submitted = status === 'submitted';
  return {
    id: ulidId('HIS', 41),
    attemptNumber: 1,
    status,
    notes: TEXT.coachingNotes,
    correctiveAction: TEXT.coachingCorrective,
    expectedImprovement: null,
    coachingDeliveredDate: '2026-10-07',
    supportingNotes: null,
    careNavigatorResponse: { kind: 'acknowledged', comment: TEXT.careNavigatorResponse },
    savedAtIso: '2026-10-08T15:30:00.000Z',
    submittedAtIso: submitted ? '2026-10-08T15:30:00.000Z' : null,
    submittedByUserId: submitted ? OPS.id : null,
    ...extra,
  };
}

/** The record the server returns after saveCoachingDraft: still with Operations, the draft saved. */
function draftSaved() {
  return withOperations({ version: 8, coachingResponse: coachingResponse('draft') });
}

/** The record after submitCoaching: coaching delivered, QA Lead Verification open in the QA Lead pool. */
function coachingSubmitted() {
  const verification = storedAttempt({ n: 4, stageType: 'qa_lead_verification', owner: null });
  return withOperations({
    version: 8,
    status: 'coaching_delivered',
    coachingResponse: coachingResponse('submitted'),
    activeAttempt: activeAttemptOf(verification),
  });
}

/** The record after acceptCoaching: closed with the coaching accepted. */
function coachingAccepted() {
  return closedRecord({ kind: 'coaching_accepted', version: 8, assignedOpsUserId: OPS.id, coachingResponse: coachingResponse('submitted') });
}

/** The record after returnCoaching: back with Operations, a new Ops Coaching stage owned by `owner`. */
function coachingReturned(owner) {
  const coaching = storedAttempt({ n: 5, stageType: 'ops_coaching', owner });
  return withOperations({
    version: 8,
    assignedOpsUserId: owner.id,
    opsAssigneeUserIds: [...new Set([OPS.id, owner.id])],
    coachingResponse: coachingResponse('draft', { attemptNumber: 2, savedAtIso: null }),
    activeAttempt: { ...activeAttemptOf(coaching), currentOwner: userAttemptOwner(owner, 5) },
  });
}

/** The context the coaching or verification panel passes for `action`. */
function context(action, bound) {
  return {
    evaluationId: EVAL_ID,
    action,
    bound,
    fieldPaths: [],
    dirty: true,
    refetch: vi.fn(),
    users: USERS,
    timeZone: TIME_ZONE,
    surface: 'panel',
  };
}

// ---------------------------------------------------------------------------

describe('success toasts of the coaching actions', () => {
  // @spec UI-PAGE-ERR-005, UI-DS-FEED-003
  it('confirms Save coaching draft with "{ID} coaching draft saved"', async () => {
    const result = await handleActionResult({ data: draftSaved() }, context('saveCoachingDraft', withOperations({ version: 7 })));
    expect(result.kind).toBe('success');
    expect(result.toast).toBe(`${EVAL_ID} coaching draft saved`);
  });

  // @spec UI-PAGE-ERR-005, UI-DS-FEED-003
  it('confirms Submit coaching with "{ID} coaching submitted"', async () => {
    const result = await handleActionResult({ data: coachingSubmitted() }, context('submitCoaching', draftSaved()));
    expect(result.kind).toBe('success');
    expect(result.toast).toBe(`${EVAL_ID} coaching submitted`);
  });
});

describe('success toasts of the verification decisions', () => {
  // @spec UI-PAGE-ERR-005, UI-DS-FEED-003
  it('confirms Accept and close with "{ID} closed, coaching accepted"', async () => {
    const result = await handleActionResult({ data: coachingAccepted() }, context('acceptCoaching', coachingSubmitted()));
    expect(result.kind).toBe('success');
    expect(result.toast).toBe(`${EVAL_ID} closed, coaching accepted`);
  });

  // @spec UI-PAGE-ERR-005, UI-DS-FEED-003
  it('confirms Return to Operations with "{ID} returned to {Ops owner}", naming the assignee who takes the coaching again', async () => {
    const result = await handleActionResult({ data: coachingReturned(OPS) }, context('returnCoaching', coachingSubmitted()));
    expect(result.kind).toBe('success');
    expect(result.toast).toBe(`${EVAL_ID} returned to ${OPS.name}`);
  });

  // @spec UI-PAGE-ERR-005
  it('names the owner of the Ops Coaching stage the return opened when the QA Lead chose another next owner', async () => {
    const result = await handleActionResult({ data: coachingReturned(OPS_TWO) }, context('returnCoaching', coachingSubmitted()));
    expect(result.toast).toBe(`${EVAL_ID} returned to ${OPS_TWO.name}`);
  });
});

describe('a refused coaching or verification send', () => {
  // @spec UI-DS-FEED-003
  it.each(['saveCoachingDraft', 'submitCoaching', 'acceptCoaching', 'returnCoaching'])('shows no success toast when %s does not commit', async (action) => {
    const error = new ApiError({ code: 'VALIDATION_FAILED', status: 422, message: 'Check the highlighted fields.', fields: {}, details: { requestId: 'req-validation' } });
    const result = await handleActionResult({ error }, context(action, coachingSubmitted()));
    expect(result.toast).toBeNull();
  });
});
