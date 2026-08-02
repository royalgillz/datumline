// @vitest-environment node
//
// API tests for the QA Lead review decisions (sub-slice 2e, area A6):
// `closeNotEscalated`, `returnForRework` and `assignToOperations` at
// POST /api/evaluations/:id/actions/<actionName>, their status transitions,
// review decision entries, SLA stage effects, counting state, comment and
// instruction rules, assignee and next-owner eligibility, QA Lead
// responsibility (pool owner, reassigned user owner, a reopened stage back
// on the pool) and two leads deciding from the same version.
//
// Expected behavior comes from
// docs/intent/evaluation-workflow/evaluation-workflow-design.md:
//   - Transition table: the three decisions move `submitted` to `closed`,
//     `returned` and `assigned_ops`; a comment is required when effective
//     severity is High or Critical or the review is overdue (closeNotEscalated);
//     instructions when High or Critical (assignToOperations); "Reason" fields
//     need at least 10 characters after trimming; `nextStageOwnerUserId`
//     replaces the default owner, `DEFAULT_OWNER_INELIGIBLE` when the default
//     owner is ineligible and none is given;
//   - QA Lead Review Decisions: each decision appends to `reviewDecisions[]`
//     with the version it decided on; closure `{ kind: not_escalated, comment }`;
//     the `returned` rework entry with `source: qa_lead_return`; the assignee
//     an active Operational Personnel user assigned to the program; a second
//     lead deciding from the same version gets STALE_VERSION with the latest
//     record;
//   - Counting Rule: closeNotEscalated and assignToOperations set
//     `counted: true`, `validatedVersionNumber: currentVersionNumber`,
//     `basis: qa_lead_decision`; returnForRework sets `counted: false` and
//     keeps `validatedVersionNumber`; adminReopen to QA Lead Review keeps the
//     evaluation counted with `basis: admin_reopen`;
//   - Identity and responsibility and Pipeline and check order: QA Lead
//     responsibility comes from the open QA Lead attempt's owner (any active
//     QA Lead for a `role_pool` owner, only the named QA Lead for a `user`
//     owner set by reassignment, `403 NOT_CURRENT_OWNER` with
//     `details.action` `evaluations.<actionName>` otherwise); a new QA Lead
//     stage opens with the pool owner;
//   - Visibility and Saving Drafts: while `returned`, only the assigned QAS
//     sees the working copy, every other reader the latest version view with
//     `reworkInProgress: true`;
// docs/intent/sla/sla-design.md (SLA Attempt Model closure keys and
// outcomes, Owner model, DEFAULT_OWNER_INELIGIBLE details with the
// missingOwnerReason key, Active Attempt Reassignment body
// `{ baseVersion, attemptId, newOwner: { ownerKind, ownerUserId }, reason }`);
// and docs/intent/data-platform/data-platform-design.md (Error envelope,
// Optimistic concurrency, Test seams).
//
// Every test starts its own server from the store prepared by
// tests/helpers/server/eval-review-server.js (which lists the accounts,
// programs, flags and allowances) with the manual clock at Monday
// 2026-10-05 11:00 in New York.
//
// Assumptions where no design fixes the detail:
//   - the stored record is read through the repository to check
//     server-written fields (`validation`, `reviewDecisions`, `reworkHistory`,
//     `slaAttempts`), because the design defines them on the stored record;
//   - an unknown assignee ID is refused on `assignedOpsUserId` like any other
//     ineligible assignee (DATA: a reference the request newly sets that does
//     not resolve is `VALIDATION_FAILED` on that path).
//
// Test data only. Vitest project 'api' (node environment).

import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  OVERDUE_ISO,
  prepareReviewStore,
  REVIEW_ACCOUNTS as ACC,
  REVIEW_START_ISO as NOW,
  startReviewServer,
  SYSTEM_TX,
} from '../../helpers/server/eval-review-server.js';

const OK_COMMENT = 'Reviewed and fine';
const SHORT_TEXT = 'Too short';
const RETURN_REASON = 'Ratings on the needs assessment need evidence from the call.';
const INSTRUCTIONS = 'Coach on the safety screening script before the next shift.';
const REOPEN_REASON = 'Reopened to correct the review outcome.';
const REASSIGN_REASON = 'Covering for a planned absence this week.';
const UNKNOWN_USER_ID = 'USR-01ZZZZZZZZZZZZZZZZZZZZZZ';

let server;

beforeAll(async () => {
  await prepareReviewStore();
});

beforeEach(async () => {
  server = await startReviewServer();
});

afterEach(async () => {
  await server?.close();
  server = null;
});

/** The rubric codes of an evaluation, sorted (L1, L2 for HAVEN). */
function rubricCodes(evaluation) {
  return Object.keys(evaluation.content.results).sort();
}

function returnBody(baseVersion, extra = {}) {
  return {
    baseVersion,
    reason: RETURN_REASON,
    returnReasonCodes: [{ code: 'evidence_missing', target: null }],
    ...extra,
  };
}

/** Reassigns the open attempt of an evaluation as the Administrator. */
async function reassignOpenAttempt(id, newOwner) {
  const attempt = server.openAttempt(id);
  const res = await server.act('admin', id, 'reassignSlaOwner', {
    baseVersion: server.versionOf(id),
    attemptId: attempt.id,
    newOwner,
    reason: REASSIGN_REASON,
  });
  expect(res.status, res.text).toBe(200);
  return res;
}

async function adminReopenToReview(id) {
  const res = await server.act('admin', id, 'adminReopen', {
    baseVersion: server.versionOf(id),
    destination: 'qa_lead_review',
    reason: REOPEN_REASON,
  });
  expect(res.status, res.text).toBe(200);
  return res;
}

describe('closeNotEscalated', () => {
  // @spec EVAL-STATE-005, EVAL-REVIEW-002, EVAL-REVIEW-005, EVAL-REVIEW-006, EVAL-REC-012, EVAL-COUNT-004, EVAL-REC-044
  it('closes a submitted evaluation, records the decision and closure, completes the review attempt and validates version 1', async () => {
    const submitted = await server.submitEvaluation();
    const review = server.openAttempt(submitted.id);
    expect(review.stageType).toBe('qa_lead_review');

    const res = await server.act('qaLead', submitted.id, 'closeNotEscalated', { baseVersion: submitted.version, comment: OK_COMMENT });

    expect(res.status, res.text).toBe(200);
    expect(res.body.data).toMatchObject({ id: submitted.id, status: 'closed' });

    const stored = server.record(submitted.id);
    expect(stored.status).toBe('closed');
    expect(stored.closedAtIso).toBe(NOW);
    expect(stored.closure).toEqual({
      id: expect.stringMatching(/^HIS-[0-9A-HJKMNP-TV-Z]{26}$/),
      kind: 'not_escalated',
      atIso: NOW,
      byUserId: ACC.qaLead.id,
      comment: OK_COMMENT,
    });
    expect(stored.reviewDecisions).toHaveLength(1);
    expect(stored.reviewDecisions[0]).toMatchObject({
      decision: 'not_escalated',
      versionNumber: 1,
      decidedAtIso: NOW,
      decidedByUserId: ACC.qaLead.id,
      comment: OK_COMMENT,
      completedAttemptId: review.id,
      returnReasonCodes: [],
    });
    expect(stored.validation).toEqual({
      counted: true,
      validatedVersionNumber: 1,
      validatedAtIso: NOW,
      validatedByUserId: ACC.qaLead.id,
      basis: 'qa_lead_decision',
    });

    const closedReview = stored.slaAttempts.find((a) => a.id === review.id);
    expect(closedReview).toMatchObject({
      closedAtIso: NOW,
      closureKind: 'completed',
      closureReason: 'closed_not_escalated',
      closedByUserId: ACC.qaLead.id,
      outcome: 'compliant',
    });
    expect(stored.slaAttempts.filter((a) => a.closedAtIso === null)).toEqual([]);
  });

  // @spec EVAL-REVIEW-003
  it.each([
    ['high', 'high'],
    ['critical', 'critical'],
  ])('refuses a %s evaluation closed with a comment under 10 characters and accepts a 10-character one', async (_label, severity) => {
    const submitted = await server.submitEvaluation({ severity });
    expect(submitted.effectiveSeverity).toBe(severity);

    const short = await server.act('qaLead', submitted.id, 'closeNotEscalated', { baseVersion: submitted.version, comment: SHORT_TEXT });
    expectErrorEnvelope(short, { status: 422, code: 'VALIDATION_FAILED', fields: ['comment'] });
    expect(server.record(submitted.id)).toMatchObject({ status: 'submitted', version: submitted.version });

    const missing = await server.act('qaLead', submitted.id, 'closeNotEscalated', { baseVersion: submitted.version });
    expectErrorEnvelope(missing, { status: 422, code: 'VALIDATION_FAILED', fields: ['comment'] });

    const ok = await server.act('qaLead', submitted.id, 'closeNotEscalated', { baseVersion: submitted.version, comment: OK_COMMENT });
    expect(ok.status, ok.text).toBe(200);
    expect(server.record(submitted.id).closure).toMatchObject({ kind: 'not_escalated', comment: OK_COMMENT });
  });

  // @spec EVAL-REVIEW-003
  it('needs no comment to close a meets_standard evaluation that is not overdue', async () => {
    const submitted = await server.submitEvaluation();
    expect(submitted.effectiveSeverity).toBe('meets_standard');

    const res = await server.act('qaLead', submitted.id, 'closeNotEscalated', { baseVersion: submitted.version });

    expect(res.status, res.text).toBe(200);
    expect(server.record(submitted.id)).toMatchObject({ status: 'closed', closure: { kind: 'not_escalated' } });
  });

  // @spec EVAL-REVIEW-004
  it('requires a 10-character comment when the closure completes an overdue review', async () => {
    const submitted = await server.submitEvaluation();
    const review = server.openAttempt(submitted.id);
    server.setClock(OVERDUE_ISO);
    const breach = server.breach();

    const noBreach = await server.act('qaLead', submitted.id, 'closeNotEscalated', { baseVersion: submitted.version, comment: SHORT_TEXT });
    const breachError = expectErrorEnvelope(noBreach, { status: 422, code: 'BREACH_DOCUMENTATION_REQUIRED' });
    expect(Object.keys(breachError.fields)).toContain('comment');
    expect(breachError.details).toMatchObject({ attemptId: review.id, stageType: 'qa_lead_review', deadlineIso: review.deadlineIso });

    const short = await server.act('qaLead', submitted.id, 'closeNotEscalated', { baseVersion: submitted.version, comment: SHORT_TEXT, breach });
    expectErrorEnvelope(short, { status: 422, code: 'VALIDATION_FAILED', fields: ['comment'] });
    expect(server.record(submitted.id)).toMatchObject({ status: 'submitted', version: submitted.version });

    const ok = await server.act('qaLead', submitted.id, 'closeNotEscalated', { baseVersion: submitted.version, comment: OK_COMMENT, breach });
    expect(ok.status, ok.text).toBe(200);
    const stored = server.record(submitted.id);
    expect(stored).toMatchObject({ status: 'closed', closedAtIso: OVERDUE_ISO, closure: { kind: 'not_escalated', comment: OK_COMMENT } });
    expect(stored.slaAttempts.find((a) => a.id === review.id)).toMatchObject({
      closureReason: 'closed_not_escalated',
      outcome: 'noncompliant',
      breachedAtIso: review.deadlineIso,
    });
  });
});

describe('returnForRework', () => {
  // @spec EVAL-STATE-006, EVAL-REVIEW-002, EVAL-REVIEW-006, EVAL-REVIEW-008, EVAL-REVIEW-009, EVAL-COUNT-005, EVAL-REWORK-010
  it('returns the evaluation, appends the returned rework entry and opens qas_rework for the assigned QAS', async () => {
    const submitted = await server.submitEvaluation();
    const review = server.openAttempt(submitted.id);
    const target = rubricCodes(submitted)[1];

    const res = await server.act(
      'qaLead',
      submitted.id,
      'returnForRework',
      returnBody(submitted.version, { reworkTargets: [target], returnReasonCodes: [{ code: 'evidence_missing', target }] }),
    );

    expect(res.status, res.text).toBe(200);
    expect(res.body.data).toMatchObject({ id: submitted.id, status: 'returned' });

    const stored = server.record(submitted.id);
    expect(stored.status).toBe('returned');
    expect(stored.assignedQasUserId).toBe(ACC.qas.id);
    expect(stored.closure).toBeNull();

    const rework = stored.slaAttempts.find((a) => a.closedAtIso === null);
    expect(rework).toMatchObject({ stageType: 'qas_rework', startedAtIso: NOW, startBasis: 'transition' });
    expect(server.currentOwner(rework)).toMatchObject({ ownerKind: 'user', ownerUserId: ACC.qas.id });

    expect(stored.slaAttempts.find((a) => a.id === review.id)).toMatchObject({
      closedAtIso: NOW,
      closureKind: 'completed',
      closureReason: 'returned_for_rework',
      closedByUserId: ACC.qaLead.id,
    });

    expect(stored.reviewDecisions).toHaveLength(1);
    expect(stored.reviewDecisions[0]).toMatchObject({
      decision: 'returned_for_rework',
      versionNumber: 1,
      decidedAtIso: NOW,
      decidedByUserId: ACC.qaLead.id,
      completedAttemptId: review.id,
    });

    expect(stored.reworkHistory).toHaveLength(1);
    expect(stored.reworkHistory[0]).toEqual({
      id: expect.stringMatching(/^HIS-[0-9A-HJKMNP-TV-Z]{26}$/),
      kind: 'returned',
      round: 1,
      source: 'qa_lead_return',
      returnReason: RETURN_REASON,
      reworkTargets: [target],
      returnedByUserId: ACC.qaLead.id,
      returnedAtIso: NOW,
      returnedVersionNumber: 1,
      qasReworkAttemptId: rework.id,
    });

    expect(stored.validation.counted).toBe(false);
    expect(stored.validation.validatedVersionNumber).toBeNull();
  });

  // @spec EVAL-REVIEW-007
  it('refuses a return reason under 10 characters after trimming', async () => {
    const submitted = await server.submitEvaluation();

    const res = await server.act('qaLead', submitted.id, 'returnForRework', returnBody(submitted.version, { reason: `   ${SHORT_TEXT}   ` }));

    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['reason'] });
    expect(server.record(submitted.id)).toMatchObject({ status: 'submitted', version: submitted.version, reworkHistory: [] });
  });

  // @spec EVAL-REVIEW-009
  it('opens qas_rework for an eligible next owner and makes that QAS the assigned QAS', async () => {
    const submitted = await server.submitEvaluation();

    const res = await server.act('qaLead', submitted.id, 'returnForRework', returnBody(submitted.version, { nextStageOwnerUserId: ACC.qas2.id }));

    expect(res.status, res.text).toBe(200);
    const stored = server.record(submitted.id);
    expect(stored).toMatchObject({ status: 'returned', assignedQasUserId: ACC.qas2.id, qasUserId: ACC.qas.id });
    expect(server.currentOwner(server.openAttempt(submitted.id))).toMatchObject({ ownerKind: 'user', ownerUserId: ACC.qas2.id });
  });

  // @spec EVAL-REWORK-010
  it('refuses a return whose default owner is no longer eligible with DEFAULT_OWNER_INELIGIBLE, and accepts an eligible next owner', async () => {
    const submitted = await server.submitEvaluation({ qasKey: 'qasLeaving' });
    await server.deactivateUser('qasLeaving');
    const version = server.versionOf(submitted.id);

    const refused = await server.act('qaLead', submitted.id, 'returnForRework', returnBody(version));

    expectErrorEnvelope(refused, {
      status: 422,
      code: 'DEFAULT_OWNER_INELIGIBLE',
      fields: ['nextStageOwnerUserId'],
      details: { stageType: 'qas_rework', defaultOwnerUserId: ACC.qasLeaving.id, reason: 'user_inactive' },
    });
    expect(server.record(submitted.id)).toMatchObject({ status: 'submitted', version, assignedQasUserId: ACC.qasLeaving.id });

    const accepted = await server.act('qaLead', submitted.id, 'returnForRework', returnBody(version, { nextStageOwnerUserId: ACC.qas2.id }));

    expect(accepted.status, accepted.text).toBe(200);
    expect(server.record(submitted.id)).toMatchObject({ status: 'returned', assignedQasUserId: ACC.qas2.id, qasUserId: ACC.qasLeaving.id });
    expect(server.currentOwner(server.openAttempt(submitted.id))).toMatchObject({ ownerKind: 'user', ownerUserId: ACC.qas2.id });
  });

  // @spec EVAL-COUNT-005
  it('takes a validated evaluation out of counts and keeps its validated version number', async () => {
    const submitted = await server.submitEvaluation();
    const closed = await server.act('qaLead', submitted.id, 'closeNotEscalated', { baseVersion: submitted.version });
    expect(closed.status, closed.text).toBe(200);
    await adminReopenToReview(submitted.id);
    expect(server.record(submitted.id).validation).toMatchObject({ counted: true, validatedVersionNumber: 2, basis: 'admin_reopen' });

    const res = await server.act('qaLead', submitted.id, 'returnForRework', returnBody(server.versionOf(submitted.id)));

    expect(res.status, res.text).toBe(200);
    const stored = server.record(submitted.id);
    expect(stored.status).toBe('returned');
    expect(stored.validation.counted).toBe(false);
    expect(stored.validation.validatedVersionNumber).toBe(2);
    expect(stored.reviewDecisions.map((d) => [d.decision, d.versionNumber])).toEqual([
      ['not_escalated', 1],
      ['returned_for_rework', 2],
    ]);
  });

  // @spec EVAL-REWORK-009
  it('shows the working copy only to the assigned QAS and the latest version view to every other reader', async () => {
    const submitted = await server.submitEvaluation();
    const originalComment = submitted.content.overallComment;
    const returned = await server.act('qaLead', submitted.id, 'returnForRework', returnBody(submitted.version));
    expect(returned.status, returned.text).toBe(200);

    const saved = await server.act('qas', submitted.id, 'update', {
      baseVersion: server.versionOf(submitted.id),
      content: { overallComment: 'Revised summary after the return.' },
    });
    expect(saved.status, saved.text).toBe(200);

    // 2e has no GET /api/evaluations/:id (slice 3): the reader's projection is
    // observed through details.latest of a stale request (step 10 precedes permission).
    const latestFor = async (key) => {
      const res = await server.act(key, submitted.id, 'closeNotEscalated', {
        baseVersion: server.versionOf(submitted.id) - 1,
        comment: 'Stale probe for the projection.',
      });
      expect(res.status, `${key}: ${res.text}`).toBe(409);
      expect(res.body.error.code).toBe('STALE_VERSION');
      return res.body.error.details.latest;
    };

    const asQas = await latestFor('qas');
    expect(asQas.content.overallComment).toBe('Revised summary after the return.');
    expect(asQas.reworkInProgress ?? false).toBe(false);

    for (const key of ['qaLead', 'opsLead', 'admin']) {
      const latest = await latestFor(key);
      expect(latest.status).toBe('returned');
      expect(latest.reworkInProgress).toBe(true);
      expect(latest.content.overallComment).toBe(originalComment);
    }
  });
});

describe('assignToOperations', () => {
  // @spec EVAL-STATE-007, EVAL-REVIEW-002, EVAL-REVIEW-006, EVAL-REVIEW-012, EVAL-REVIEW-013, EVAL-COUNT-004
  it('assigns the evaluation, stores the instructions, opens ops_coaching for the assignee and validates version 1', async () => {
    const submitted = await server.submitEvaluation({ severity: 'high' });
    const review = server.openAttempt(submitted.id);

    const res = await server.act('qaLead', submitted.id, 'assignToOperations', {
      baseVersion: submitted.version,
      assignedOpsUserId: ACC.opsPersonnel.id,
      instructions: INSTRUCTIONS,
    });

    expect(res.status, res.text).toBe(200);
    expect(res.body.data).toMatchObject({ id: submitted.id, status: 'assigned_ops' });

    const stored = server.record(submitted.id);
    expect(stored).toMatchObject({
      status: 'assigned_ops',
      assignedOpsUserId: ACC.opsPersonnel.id,
      opsAssigneeUserIds: [ACC.opsPersonnel.id],
    });
    expect(stored.reviewDecisions).toHaveLength(1);
    expect(stored.reviewDecisions[0]).toMatchObject({
      decision: 'assigned_to_operations',
      versionNumber: 1,
      decidedAtIso: NOW,
      decidedByUserId: ACC.qaLead.id,
      instructions: INSTRUCTIONS,
      assignedOpsUserId: ACC.opsPersonnel.id,
      completedAttemptId: review.id,
      returnReasonCodes: [],
    });
    expect(stored.validation).toEqual({
      counted: true,
      validatedVersionNumber: 1,
      validatedAtIso: NOW,
      validatedByUserId: ACC.qaLead.id,
      basis: 'qa_lead_decision',
    });

    expect(stored.slaAttempts.find((a) => a.id === review.id)).toMatchObject({
      closureKind: 'completed',
      closureReason: 'assigned_to_operations',
      closedByUserId: ACC.qaLead.id,
    });
    const coaching = server.openAttempt(submitted.id);
    expect(coaching).toMatchObject({ stageType: 'ops_coaching', startedAtIso: NOW, startBasis: 'transition' });
    expect(server.currentOwner(coaching)).toMatchObject({ ownerKind: 'user', ownerUserId: ACC.opsPersonnel.id });
  });

  // @spec EVAL-REVIEW-012
  it('appends a later assignee to opsAssigneeUserIds and keeps the earlier one', async () => {
    const submitted = await server.submitEvaluation();
    const first = await server.act('qaLead', submitted.id, 'assignToOperations', {
      baseVersion: submitted.version,
      assignedOpsUserId: ACC.opsPersonnel.id,
    });
    expect(first.status, first.text).toBe(200);
    await adminReopenToReview(submitted.id);
    expect(server.record(submitted.id)).toMatchObject({ status: 'submitted', assignedOpsUserId: null });

    const second = await server.act('qaLead', submitted.id, 'assignToOperations', {
      baseVersion: server.versionOf(submitted.id),
      assignedOpsUserId: ACC.ops2.id,
    });

    expect(second.status, second.text).toBe(200);
    const stored = server.record(submitted.id);
    expect(stored.assignedOpsUserId).toBe(ACC.ops2.id);
    expect(stored.opsAssigneeUserIds).toEqual([ACC.opsPersonnel.id, ACC.ops2.id]);
    expect(stored.reviewDecisions.map((d) => d.assignedOpsUserId)).toEqual([ACC.opsPersonnel.id, ACC.ops2.id]);
    expect(server.currentOwner(server.openAttempt(submitted.id))).toMatchObject({ ownerKind: 'user', ownerUserId: ACC.ops2.id });
  });

  // @spec EVAL-REVIEW-010
  it.each([
    ['an Operational Lead', () => ACC.opsLead.id],
    ['an inactive Operational Personnel user', () => ACC.opsInactive.id],
    ['an Operational Personnel user of another program', () => ACC.opsOtherProgram.id],
    ['a QA Lead', () => ACC.qaLead2.id],
    ['an unknown user ID', () => UNKNOWN_USER_ID],
  ])('refuses %s as the assignee on assignedOpsUserId', async (_label, assigneeId) => {
    const submitted = await server.submitEvaluation();

    const res = await server.act('qaLead', submitted.id, 'assignToOperations', {
      baseVersion: submitted.version,
      assignedOpsUserId: assigneeId(),
    });

    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['assignedOpsUserId'] });
    expect(server.record(submitted.id)).toMatchObject({ status: 'submitted', version: submitted.version, opsAssigneeUserIds: [] });
  });

  // @spec EVAL-REVIEW-011
  it.each([
    ['high', { instructions: SHORT_TEXT }],
    ['high', {}],
    ['critical', { instructions: SHORT_TEXT }],
  ])('refuses a %s evaluation assigned with instructions under 10 characters (%o)', async (severity, extra) => {
    const submitted = await server.submitEvaluation({ severity });

    const res = await server.act('qaLead', submitted.id, 'assignToOperations', {
      baseVersion: submitted.version,
      assignedOpsUserId: ACC.opsPersonnel.id,
      ...extra,
    });

    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['instructions'] });
    expect(server.record(submitted.id)).toMatchObject({ status: 'submitted', version: submitted.version });
  });

  // @spec EVAL-REVIEW-011
  it('needs no instructions to assign a meets_standard evaluation', async () => {
    const submitted = await server.submitEvaluation();

    const res = await server.act('qaLead', submitted.id, 'assignToOperations', {
      baseVersion: submitted.version,
      assignedOpsUserId: ACC.opsPersonnel.id,
    });

    expect(res.status, res.text).toBe(200);
    expect(server.record(submitted.id).status).toBe('assigned_ops');
  });
});

describe('QA Lead responsibility', () => {
  // @spec EVAL-CHECK-007
  it('lets any active QA Lead of the program act on a review owned by the QA Lead pool', async () => {
    const first = await server.submitEvaluation();
    const second = await server.submitEvaluation();
    for (const evaluation of [first, second]) {
      expect(server.currentOwner(server.openAttempt(evaluation.id))).toMatchObject({ ownerKind: 'role_pool', ownerRole: 'qa_lead' });
    }

    const byLead = await server.act('qaLead', first.id, 'closeNotEscalated', { baseVersion: first.version });
    const byLead2 = await server.act('qaLead2', second.id, 'returnForRework', returnBody(second.version));

    expect(byLead.status, byLead.text).toBe(200);
    expect(byLead2.status, byLead2.text).toBe(200);
    expect(server.record(first.id).reviewDecisions[0].decidedByUserId).toBe(ACC.qaLead.id);
    expect(server.record(second.id).reviewDecisions[0].decidedByUserId).toBe(ACC.qaLead2.id);
  });

  // @spec EVAL-CHECK-008, EVAL-REC-013
  it('lets only the named QA Lead act after the review is reassigned to them, without storing QA Lead responsibility on the record', async () => {
    const submitted = await server.submitEvaluation();
    const before = server.record(submitted.id);
    // updatedAtIso is the commit time: move the manual clock so the reassignment's commit time differs from the submit's.
    server.setClock('2026-10-05T15:05:00.000Z');

    await reassignOpenAttempt(submitted.id, { ownerKind: 'user', ownerUserId: ACC.qaLead2.id });

    const after = server.record(submitted.id);
    const changedKeys = Object.keys(after)
      .filter((key) => JSON.stringify(after[key]) !== JSON.stringify(before[key]))
      .sort();
    expect(changedKeys).toEqual(['slaAttempts', 'updatedAtIso', 'updatedByUserId', 'version'].sort());
    expect(Object.keys(after).filter((key) => /lead/i.test(key))).toEqual([]);
    expect(server.currentOwner(server.openAttempt(submitted.id))).toMatchObject({ ownerKind: 'user', ownerUserId: ACC.qaLead2.id });

    const version = after.version;
    const attempts = [
      ['closeNotEscalated', { baseVersion: version, comment: OK_COMMENT }],
      ['returnForRework', returnBody(version)],
      ['assignToOperations', { baseVersion: version, assignedOpsUserId: ACC.opsPersonnel.id }],
    ];
    for (const [action, body] of attempts) {
      const res = await server.act('qaLead', submitted.id, action, body);
      expectErrorEnvelope(res, { status: 403, code: 'NOT_CURRENT_OWNER', details: { action: `evaluations.${action}` } });
    }
    expect(server.record(submitted.id)).toMatchObject({ status: 'submitted', version });

    const byOwner = await server.act('qaLead2', submitted.id, 'closeNotEscalated', { baseVersion: version, comment: OK_COMMENT });
    expect(byOwner.status, byOwner.text).toBe(200);
    expect(server.record(submitted.id).reviewDecisions[0].decidedByUserId).toBe(ACC.qaLead2.id);
  });

  // @spec EVAL-CHECK-009
  it('opens a reopened QA Lead Review with the pool owner, so the reassignment ends with its attempt', async () => {
    const submitted = await server.submitEvaluation();
    await reassignOpenAttempt(submitted.id, { ownerKind: 'user', ownerUserId: ACC.qaLead2.id });
    const closed = await server.act('qaLead2', submitted.id, 'closeNotEscalated', { baseVersion: server.versionOf(submitted.id) });
    expect(closed.status, closed.text).toBe(200);

    await adminReopenToReview(submitted.id);

    const reopened = server.openAttempt(submitted.id);
    expect(reopened.stageType).toBe('qa_lead_review');
    expect(server.currentOwner(reopened)).toMatchObject({ ownerKind: 'role_pool', ownerRole: 'qa_lead' });

    const byLead = await server.act('qaLead', submitted.id, 'closeNotEscalated', { baseVersion: server.versionOf(submitted.id) });
    expect(byLead.status, byLead.text).toBe(200);
    expect(server.record(submitted.id).reviewDecisions.map((d) => d.decidedByUserId)).toEqual([ACC.qaLead2.id, ACC.qaLead.id]);
  });
});

describe('two QA Leads deciding from the same version', () => {
  // @spec EVAL-REVIEW-014
  it('applies only the first decision and answers the second with STALE_VERSION carrying the latest record', async () => {
    const submitted = await server.submitEvaluation();
    const version = submitted.version;

    const [closeRes, assignRes] = await Promise.all([
      server.act('qaLead', submitted.id, 'closeNotEscalated', { baseVersion: version, comment: OK_COMMENT }),
      server.act('qaLead2', submitted.id, 'assignToOperations', { baseVersion: version, assignedOpsUserId: ACC.opsPersonnel.id }),
    ]);

    const responses = [closeRes, assignRes];
    expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
    const winner = responses.find((r) => r.status === 200);
    const loser = responses.find((r) => r.status === 409);

    const stored = server.record(submitted.id);
    expect(stored.reviewDecisions).toHaveLength(1);
    const error = expectErrorEnvelope(loser, {
      status: 409,
      code: 'STALE_VERSION',
      details: { baseVersion: version, version: stored.version },
    });
    expect(error.details.latest).toMatchObject({
      id: submitted.id,
      version: stored.version,
      status: winner.body.data.status,
      reviewDecisions: [{ decision: stored.reviewDecisions[0].decision, decidedByUserId: stored.reviewDecisions[0].decidedByUserId }],
    });
  });
});

// Cases the 2e build contract asks for first (B5): the SLA side of the
// review decisions. The ops_coaching owner the action names, the 422
// mapping of an ineligible owner at open, which actions complete and which
// withdraw, the breach category checked at action time, the breach record
// written in the action transaction, and an SLA defect answered with 500.
describe('SLA effects of the review decisions', () => {
  const COACHING = Object.freeze({
    notes: 'Walked through the verification script together.',
    correctiveAction: 'Use the two-identifier check on every call.',
    coachingDeliveredDate: '2026-10-05',
  });
  const COACHING_RETURN_REASON = 'Add the corrective action the instructions asked for.';

  async function assignTo(id, assignee) {
    const res = await server.act('qaLead', id, 'assignToOperations', { baseVersion: server.versionOf(id), assignedOpsUserId: assignee.id });
    expect(res.status, res.text).toBe(200);
  }

  async function submitCoachingAs(key, id) {
    const res = await server.act(key, id, 'submitCoaching', { baseVersion: server.versionOf(id), ...COACHING });
    expect(res.status, res.text).toBe(200);
  }

  // @spec SLA-OWNER-010
  it('opens ops_coaching for the assignee the action names, also when a later assignment names someone other than the last coach', async () => {
    const submitted = await server.submitEvaluation();
    await assignTo(submitted.id, ACC.ops2);
    expect(server.currentOwner(server.openAttempt(submitted.id))).toMatchObject({ ownerKind: 'user', ownerUserId: ACC.ops2.id });
    await adminReopenToReview(submitted.id);

    // The default ops_coaching owner would now be ops2 (the last coach); the action names opsPersonnel.
    await assignTo(submitted.id, ACC.opsPersonnel);

    const coaching = server.record(submitted.id).slaAttempts.filter((a) => a.stageType === 'ops_coaching');
    expect(coaching.map((a) => a.ownershipHistory[0].ownerUserId)).toEqual([ACC.ops2.id, ACC.opsPersonnel.id]);
    expect(server.currentOwner(coaching[1])).toMatchObject({ ownerKind: 'user', ownerUserId: ACC.opsPersonnel.id });
    expect(server.record(submitted.id).assignedOpsUserId).toBe(ACC.opsPersonnel.id);
  });

  // @spec SLA-OWNER-019
  it.each([
    ['a QA Lead', () => ACC.qaLead2.id],
    ['an Operational Personnel user', () => ACC.opsPersonnel.id],
    ['an unknown user ID', () => UNKNOWN_USER_ID],
  ])('answers a returnForRework naming %s as next owner with 422 VALIDATION_FAILED on nextStageOwnerUserId', async (_label, ownerId) => {
    const submitted = await server.submitEvaluation();

    const res = await server.act('qaLead', submitted.id, 'returnForRework', returnBody(submitted.version, { nextStageOwnerUserId: ownerId() }));

    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['nextStageOwnerUserId'] });
    expect(server.record(submitted.id)).toMatchObject({ status: 'submitted', version: submitted.version });
  });

  // @spec SLA-OWNER-017, SLA-OWNER-019
  it('answers returnCoaching with DEFAULT_OWNER_INELIGIBLE when the last coach is inactive, and with VALIDATION_FAILED for an ineligible next owner', async () => {
    const submitted = await server.submitEvaluation();
    await assignTo(submitted.id, ACC.ops2);
    await submitCoachingAs('ops2', submitted.id);
    await server.deactivateUser('ops2');
    const version = server.versionOf(submitted.id);

    const refused = await server.act('qaLead', submitted.id, 'returnCoaching', { baseVersion: version, reason: COACHING_RETURN_REASON });
    expectErrorEnvelope(refused, {
      status: 422,
      code: 'DEFAULT_OWNER_INELIGIBLE',
      fields: ['nextStageOwnerUserId'],
      details: { stageType: 'ops_coaching', defaultOwnerUserId: ACC.ops2.id, reason: 'user_inactive' },
    });

    const wrongRole = await server.act('qaLead', submitted.id, 'returnCoaching', {
      baseVersion: version,
      reason: COACHING_RETURN_REASON,
      nextStageOwnerUserId: ACC.qas.id,
    });
    expectErrorEnvelope(wrongRole, { status: 422, code: 'VALIDATION_FAILED', fields: ['nextStageOwnerUserId'] });
    expect(server.record(submitted.id)).toMatchObject({ status: 'coaching_delivered', version });

    const ok = await server.act('qaLead', submitted.id, 'returnCoaching', {
      baseVersion: version,
      reason: COACHING_RETURN_REASON,
      nextStageOwnerUserId: ACC.opsPersonnel.id,
    });
    expect(ok.status, ok.text).toBe(200);
    expect(server.currentOwner(server.openAttempt(submitted.id))).toMatchObject({ ownerKind: 'user', ownerUserId: ACC.opsPersonnel.id });
  });

  // @spec SLA-OUTCOME-007, SLA-OUTCOME-008
  it('completes the attempt of every stage whose work is done and withdraws the one an Administrator reopening ends', async () => {
    const submitted = await server.submitEvaluation();
    await assignTo(submitted.id, ACC.opsPersonnel);
    await submitCoachingAs('opsPersonnel', submitted.id);
    const returned = await server.act('qaLead', submitted.id, 'returnCoaching', { baseVersion: server.versionOf(submitted.id), reason: COACHING_RETURN_REASON });
    expect(returned.status, returned.text).toBe(200);
    await adminReopenToReview(submitted.id);
    const closed = await server.act('qaLead', submitted.id, 'closeNotEscalated', { baseVersion: server.versionOf(submitted.id), comment: OK_COMMENT });
    expect(closed.status, closed.text).toBe(200);

    const attempts = server.record(submitted.id).slaAttempts;
    expect(attempts.map((a) => [a.stageType, a.closureKind, a.closureReason])).toEqual([
      ['qas_submission', 'completed', 'submitted'],
      ['qa_lead_review', 'completed', 'assigned_to_operations'],
      ['ops_coaching', 'completed', 'coaching_submitted'],
      ['qa_lead_verification', 'completed', 'coaching_returned'],
      ['ops_coaching', 'withdrawn', 'reopened_by_admin'],
      ['qa_lead_review', 'completed', 'closed_not_escalated'],
    ]);
    expect(attempts.find((a) => a.closureKind === 'withdrawn').outcome).toBe('not_applicable');
  });

  // @spec SLA-BREACH-004
  it('refuses breach documentation naming a category made inactive before the action, on breach.breachCategoryId', async () => {
    const submitted = await server.submitEvaluation();
    server.setClock(OVERDUE_ISO);
    const breach = server.breach();
    await server.repo.transact(async (tx) => {
      const category = tx.get('breachCategories', breach.breachCategoryId);
      tx.update('breachCategories', category.id, { ...structuredClone(category), active: false });
      tx.appendAudit({ action: 'breach_category.updated', entityType: 'breach_category', entityId: category.id, programCode: 'HAVEN', details: {} });
    }, SYSTEM_TX);

    const res = await server.act('qaLead', submitted.id, 'closeNotEscalated', { baseVersion: submitted.version, comment: OK_COMMENT, breach });

    const error = expectErrorEnvelope(res, { status: 422, code: 'BREACH_DOCUMENTATION_REQUIRED', fields: ['breach.breachCategoryId'] });
    expect(error.details.categories.map((c) => c.id)).not.toContain(breach.breachCategoryId);
    expect(server.record(submitted.id)).toMatchObject({ status: 'submitted', version: submitted.version });
  });

  // @spec SLA-RECORD-002, SLA-RECORD-005, SLA-ATTEMPT-017
  it('appends one evaluation.sla_breached event with a null actor in the transaction that closes the review late', async () => {
    const submitted = await server.submitEvaluation();
    const review = server.openAttempt(submitted.id);
    server.setClock(OVERDUE_ISO);

    const res = await server.act('qaLead', submitted.id, 'closeNotEscalated', { baseVersion: submitted.version, comment: OK_COMMENT, breach: server.breach() });

    expect(res.status, res.text).toBe(200);
    const auditOf = (action) => server.repo.list('auditEvents', {}).filter((e) => e.entityId === submitted.id && e.action === action);
    const breached = auditOf('evaluation.sla_breached');
    expect(breached).toHaveLength(1);
    expect(breached[0]).toMatchObject({
      actorUserId: null,
      source: 'user',
      details: {
        attemptId: review.id,
        chainRootAttemptId: review.chainRootAttemptId,
        stageType: 'qa_lead_review',
        deadlineIso: review.deadlineIso,
        breachedAtIso: review.deadlineIso,
      },
    });
    expect(res.body.meta.auditEventIds).toContain(breached[0].id);
    const lifecycle = auditOf('evaluation.closed_not_escalated');
    expect(lifecycle).toHaveLength(1);
    expect(lifecycle[0]).toMatchObject({ actorUserId: ACC.qaLead.id, details: { closedAttemptId: review.id, outcome: 'noncompliant', openedAttemptId: null } });
  });

  // @spec SLA-HOURS-008
  it('answers 500 INTEGRITY_VIOLATION and writes nothing when the next stage deadline falls past the business-hour range', async () => {
    const submitted = await server.submitEvaluation();
    // A store edit no configuration request could make: one quarter-hour business window a week and the
    // 90-hour maximum ops_coaching allowance put the deadline about seven years ahead, so the business-hour
    // arithmetic of the attempt handler raises SlaTimeRangeError (more than two years after the current time).
    await server.repo.transact(async (tx) => {
      const calendar = tx.list('programCalendars', {}).find((c) => c.programCode === 'HAVEN');
      tx.update('programCalendars', calendar.id, { ...structuredClone(calendar), businessStartLocal: '09:00', businessEndLocal: '09:15', workingDays: ['mon'] });
      const config = tx.list('programSlaConfigs', {}).find((c) => c.programCode === 'HAVEN');
      const allowancesBusinessHours = { ...structuredClone(config.allowancesBusinessHours), ops_coaching: 90 };
      tx.update('programSlaConfigs', config.id, { ...structuredClone(config), allowancesBusinessHours });
      tx.appendAudit({ action: 'program_calendar.revised', entityType: 'program_calendar', entityId: calendar.id, programCode: 'HAVEN', details: {} });
    }, SYSTEM_TX);
    const before = server.record(submitted.id);
    const auditsOf = () => server.repo.list('auditEvents', {}).filter((e) => e.entityId === submitted.id);
    const auditCount = auditsOf().length;

    const res = await server.act('qaLead', submitted.id, 'assignToOperations', {
      baseVersion: before.version,
      assignedOpsUserId: ACC.opsPersonnel.id,
    });

    expectErrorEnvelope(res, { status: 500, code: 'INTEGRITY_VIOLATION' });
    expect(server.record(submitted.id)).toEqual(before);
    expect(auditsOf()).toHaveLength(auditCount);
  });

  // @spec SLA-HOURS-008
  it('answers 500 INTEGRITY_VIOLATION and writes nothing when SLA cannot size the reopened review (no stored effective severity)', async () => {
    const submitted = await server.submitEvaluation();
    const closed = await server.act('qaLead', submitted.id, 'closeNotEscalated', { baseVersion: submitted.version });
    expect(closed.status, closed.text).toBe(200);
    await server.editRecord('evaluations', submitted.id, (record) => ({ ...record, effectiveSeverity: null }), 'evaluation.store_edited');
    const before = server.record(submitted.id);
    const auditsOf = () => server.repo.list('auditEvents', {}).filter((e) => e.entityId === submitted.id);
    const auditCount = auditsOf().length;

    const res = await server.act('admin', submitted.id, 'adminReopen', { baseVersion: before.version, destination: 'qa_lead_review', reason: REOPEN_REASON });

    // The pre-action activations job (adminReopen is attempt-changing) commits its own run first; the action itself writes nothing.
    expectErrorEnvelope(res, { status: 500, code: 'INTEGRITY_VIOLATION' });
    expect(server.record(submitted.id)).toEqual(before);
    expect(auditsOf()).toHaveLength(auditCount);
  });
});
