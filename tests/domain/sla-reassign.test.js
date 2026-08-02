// SLA active attempt reassignment in the shared domain module
// (src/domain/sla.js, sub-slice 2e): the pure effects of
// `reassignOwner(evaluation, { attemptId, newOwner, reason, actorUserId,
// atIso, ids })`.
//
// Expected values come from docs/intent/sla/sla-design.md, Active Attempt
// Reassignment (effects in one transaction: the current entry released, a new
// `OWN-` entry with the requested owner, reason, assigner and the two flags
// from the live state at that moment, deadlines unchanged, `assignedQasUserId`
// for QAS stages, `assignedOpsUserId` and `opsAssigneeUserIds` for
// `ops_coaching`, only the attempt for QA Lead stages), Owner model (the
// entry shape) and Live state (the flag boundaries: `due_soon` from
// `dueSoonAtIso` through `deadlineIso`, `overdue` after it,
// `overdue_follow_up` from `followUpAtIso`), and from the build contract of
// sub-slice 2e (B2): `ATTEMPT_NOT_ACTIVE` when `attemptId` is not the open
// attempt. `newOwner` is an element of `eligibleOwnersFor`, which carries the
// `ownerRole` and `ownerNameSnapshot` the new entry records; the handler
// checks eligibility before it calls `reassignOwner`.
//
// Fixtures are deeply frozen, so a function that changed its input throws.
//
// Test data only. Vitest project 'server' (node environment).
import { beforeEach, describe, expect, it } from 'vitest';

import { eligibleOwnersFor, reassignOwner, SlaError } from '../../src/domain/sla.js';
import {
  ACCOUNTS,
  DIRECTORY,
  REASSIGNED_AT_ISO,
  assignedOpsEvaluation,
  closedEvaluation,
  draftEvaluation,
  fixtureId,
  inReviewEvaluation,
  resetFixtureIds,
  thrownBy,
} from '../helpers/server/sla-owner-fixtures.js';

const { admin, opsLead, opsPersonnel, opsTwo, qaLead, qas, qasTwo } = ACCOUNTS;
const REASON = 'Covering for a planned absence this week.';

/** The eligible owner element of `stageType` for an account, or the pool. */
function ownerFor(evaluation, stageType, account = null) {
  const found = eligibleOwnersFor(evaluation, stageType, DIRECTORY).find((o) => (account ? o.ownerUserId === account.id : o.ownerKind === 'role_pool'));
  if (!found) throw new Error(`No eligible owner for ${stageType}.`);
  return found;
}

const openOf = (evaluation) => evaluation.slaAttempts.find((a) => a.closedAtIso === null);

function reassign(evaluation, newOwner, { atIso = REASSIGNED_AT_ISO, actorUserId = admin.id, attemptId = openOf(evaluation).id } = {}) {
  return reassignOwner(evaluation, { attemptId, newOwner, reason: REASON, actorUserId, atIso, ids: { ownershipEntryId: fixtureId('OWN') } });
}

beforeEach(() => {
  resetFixtureIds();
});

describe('reassignOwner', () => {
  // @spec SLA-REASSIGN-014, SLA-REASSIGN-016, SLA-REASSIGN-017
  it('moves a qas_submission attempt to another QAS: prior entry released, new entry appended, deadlines kept, assignedQasUserId set', () => {
    const draft = draftEvaluation(qas);
    const before = openOf(draft);
    const ownershipEntryId = 'OWN-01HZZZZZZZZZZZZZZZZZZZZZZZ';
    const after = reassignOwner(draft, {
      attemptId: before.id,
      newOwner: ownerFor(draft, 'qas_submission', qasTwo),
      reason: REASON,
      actorUserId: admin.id,
      atIso: REASSIGNED_AT_ISO,
      ids: { ownershipEntryId },
    });

    const { slaAttempts, assignedQasUserId, ...rest } = after;
    const { slaAttempts: priorAttempts, assignedQasUserId: priorQas, ...priorRest } = draft;
    expect(rest).toEqual(priorRest);
    expect(priorQas).toBe(qas.id);
    expect(assignedQasUserId).toBe(qasTwo.id);
    expect(slaAttempts).toHaveLength(priorAttempts.length);

    const attempt = slaAttempts[0];
    const { ownershipHistory, ...timing } = attempt;
    const { ownershipHistory: priorHistory, ...priorTiming } = before;
    expect(timing).toEqual(priorTiming);
    expect(ownershipHistory).toEqual([
      { ...priorHistory[0], releasedAtIso: REASSIGNED_AT_ISO },
      {
        id: ownershipEntryId,
        ownerKind: 'user',
        ownerUserId: qasTwo.id,
        ownerRole: 'qas',
        ownerNameSnapshot: qasTwo.name,
        assignedAtIso: REASSIGNED_AT_ISO,
        releasedAtIso: null,
        reason: REASON,
        assignedByUserId: admin.id,
        alreadyDueSoonAtAssignment: false,
        alreadyOverdueAtAssignment: false,
      },
    ]);
  });

  // @spec SLA-REASSIGN-015, SLA-REASSIGN-016, SLA-REASSIGN-025
  it('sets both flags from the live state at atIso and never moves the deadlines', () => {
    const draft = draftEvaluation(qas);
    const attempt = openOf(draft);
    const later = (iso, ms) => new Date(Date.parse(iso) + ms).toISOString();
    const cases = [
      [later(attempt.dueSoonAtIso, -1), false, false],
      [attempt.dueSoonAtIso, true, false],
      [attempt.deadlineIso, true, false],
      [later(attempt.deadlineIso, 1), true, true],
      [attempt.followUpAtIso, true, true],
    ];
    for (const [atIso, dueSoon, overdue] of cases) {
      const after = openOf(reassign(draft, ownerFor(draft, 'qas_submission', qasTwo), { atIso }));
      expect(after.ownershipHistory.at(-1), atIso).toMatchObject({ assignedAtIso: atIso, alreadyDueSoonAtAssignment: dueSoon, alreadyOverdueAtAssignment: overdue });
      expect(after.ownershipHistory[0].releasedAtIso).toBe(atIso);
      expect(after).toMatchObject({ deadlineIso: attempt.deadlineIso, dueSoonAtIso: attempt.dueSoonAtIso, followUpAtIso: attempt.followUpAtIso });
    }
  });

  // @spec SLA-REASSIGN-018
  it('moves ops_coaching to another coach: assignedOpsUserId set and the coach appended to opsAssigneeUserIds once', () => {
    const ops = assignedOpsEvaluation(opsPersonnel);
    const moved = reassign(ops, ownerFor(ops, 'ops_coaching', opsTwo), { actorUserId: opsLead.id });
    expect(moved.assignedOpsUserId).toBe(opsTwo.id);
    expect(moved.opsAssigneeUserIds).toEqual([opsPersonnel.id, opsTwo.id]);
    expect(moved.assignedQasUserId).toBe(ops.assignedQasUserId);
    expect(openOf(moved).ownershipHistory.at(-1)).toMatchObject({ ownerUserId: opsTwo.id, ownerRole: 'ops_personnel', assignedByUserId: opsLead.id });

    const back = reassign(moved, ownerFor(moved, 'ops_coaching', opsPersonnel));
    expect(back.assignedOpsUserId).toBe(opsPersonnel.id);
    expect(back.opsAssigneeUserIds).toEqual([opsPersonnel.id, opsTwo.id]);
  });

  // @spec SLA-REASSIGN-019
  it('changes only the attempt ownership for a QA Lead stage, from the pool to a named QA Lead and back', () => {
    const review = inReviewEvaluation();
    const named = reassign(review, ownerFor(review, 'qa_lead_review', qaLead), { actorUserId: qaLead.id });
    const strip = ({ slaAttempts, ...rest }) => rest;
    expect(strip(named)).toEqual(strip(review));
    expect(named.slaAttempts[0]).toEqual(review.slaAttempts[0]);
    expect(openOf(named).ownershipHistory.at(-1)).toMatchObject({ ownerKind: 'user', ownerUserId: qaLead.id, ownerRole: 'qa_lead', ownerNameSnapshot: qaLead.name });

    const pooled = reassign(named, ownerFor(named, 'qa_lead_review'));
    expect(strip(pooled)).toEqual(strip(review));
    expect(openOf(pooled).ownershipHistory.at(-1)).toMatchObject({ ownerKind: 'role_pool', ownerUserId: null, ownerRole: 'qa_lead', ownerNameSnapshot: 'qa_lead' });
    expect(openOf(pooled).ownershipHistory).toHaveLength(3);
  });

  // @spec SLA-REASSIGN-009
  it('throws ATTEMPT_NOT_ACTIVE naming the open attempt, or null when none is open', () => {
    const review = inReviewEvaluation();
    const closedId = review.slaAttempts[0].id;
    const err = thrownBy(() => reassign(review, ownerFor(review, 'qa_lead_review', qaLead), { attemptId: closedId }));
    expect(err).toBeInstanceOf(SlaError);
    expect(err).toMatchObject({ code: 'ATTEMPT_NOT_ACTIVE', details: { attemptId: closedId, activeAttemptId: openOf(review).id } });

    const closed = closedEvaluation();
    const none = thrownBy(() => reassign(closed, ownerFor(closed, 'qa_lead_review', qaLead), { attemptId: closed.slaAttempts[1].id }));
    expect(none).toMatchObject({ code: 'ATTEMPT_NOT_ACTIVE', details: { attemptId: closed.slaAttempts[1].id, activeAttemptId: null } });
  });
});
