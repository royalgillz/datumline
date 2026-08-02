// @vitest-environment node
//
// API tests for the Administrator reopening `adminReopen` (sub-slice 2e,
// area A8).
//
// Expected behavior comes from
// docs/intent/evaluation-workflow/evaluation-workflow-design.md
// (Administrator reopening; Transition table; Counting Rule; Visibility,
// accepted-coaching rule; Rework attempt ownership; Interfaces with Other
// Components, Provides to NOTIF) and its specs EVAL-REOPEN-*, EVAL-STATE-012,
// 013, EVAL-COUNT-009, 010, EVAL-VIS-029, EVAL-CHECK-010 and EVAL-REWORK-011,
// and from docs/intent/sla/sla-design.md (SLA Attempt Model; Stage
// transitions driven by EVAL actions; Owner model; Breach Documentation;
// Active Attempt Reassignment):
//   - only an Administrator may reopen, only from `assigned_ops`,
//     `coaching_delivered` or `closed`, to `qa_lead_review` (status
//     `submitted`) or `qas_rework` (status `returned`), with a reason of at
//     least 10 characters after trimming;
//   - the open attempt is withdrawn with `closureReason: reopened_by_admin`
//     (breach documentation when it is overdue); from `closed` nothing is
//     withdrawn;
//   - any coaching response moves into `coachingHistory[]` with
//     `endedKind: administrative_reopening`; `assignedOpsUserId` is cleared
//     and recorded as `withdrawnOpsUserId`; the prior `closure` is kept as
//     `priorClosure` with its `id` and `atIso`; a version with
//     `reasonKey: admin_reopened` is appended;
//   - QA Lead Review opens `qa_lead_review` sized by the current effective
//     severity with the QA Lead pool owner and keeps the evaluation counted
//     (`basis: admin_reopen`); QAS Rework appends a `returned` rework entry
//     (`source: administrator_reopening`, the reason as `returnReason`),
//     opens `qas_rework` for `assignedQasUserId` or an eligible
//     `nextStageOwnerUserId`, and removes the evaluation from counts;
//   - RECUR's `onEvaluationChanged` runs in the transaction, and the
//     `evaluation_reopened` notification request carries `context` with
//     `destination` only.
//
// Times: built at Monday 2026-10-05 10:00 New York (14:00Z); reopened at
// 11:00 (15:00Z). A meets_standard qa_lead_review (18 business hours) opened
// then is due Wednesday 11:00 New York (2026-10-07T15:00Z); a qas_rework
// (9 hours) is due Tuesday 11:00 (2026-10-06T15:00Z). The ops_coaching
// attempt opened at 14:00Z is due Tuesday 2026-10-06T14:00Z.
//
// Test data only: every name and MRN below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  A8_ACCOUNTS,
  A8_LATER_ISO,
  AFTER_DEADLINE_ISO,
  breachFrom,
  countedVersionOf,
  editStoredUser,
  NINE_HOUR_DEADLINE_ISO,
  prepareA8Store,
  startA8Server,
} from '../../helpers/server/eval-a8-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ADMIN = A8_ACCOUNTS.admin;
const QAS = A8_ACCOUNTS.qas;
const QAS_TWO = A8_ACCOUNTS.qasTwo;
const OPS = A8_ACCOUNTS.opsPersonnel;
const HIS_RE = /^HIS-[0-9A-HJKMNP-TV-Z]{26}$/;
const ATT_RE = /^ATT-[0-9A-HJKMNP-TV-Z]{26}$/;
const REASON = 'Coaching notes were attached to the wrong evaluation.';
const REVIEW_DEADLINE_ISO = '2026-10-07T15:00:00.000Z';
const REWORK_DEADLINE_ISO = '2026-10-06T15:00:00.000Z';

let prepared;
let h;

beforeAll(async () => {
  prepared = await prepareA8Store();
});

afterEach(async () => {
  await h?.close();
  h = null;
  await closeAllTestServers();
});

function reopenBody(record, destination, overrides = {}) {
  return { baseVersion: record.version, destination, reason: REASON, ...overrides };
}

function openAttemptOf(record) {
  const open = record.slaAttempts.filter((a) => a.closedAtIso === null);
  expect(open.length).toBeLessThanOrEqual(1);
  return open[0] ?? null;
}

describe('reopen to QA Lead Review', () => {
  // @spec EVAL-STATE-012, EVAL-REOPEN-003, EVAL-REOPEN-004, EVAL-REOPEN-005, EVAL-REOPEN-006, EVAL-REOPEN-007, EVAL-REOPEN-009, EVAL-REOPEN-010, EVAL-COUNT-009, EVAL-CHECK-010, EVAL-REC-036, EVAL-VERSION-001
  it('reopens an assigned_ops evaluation: withdraws ops_coaching, ends the coaching draft, opens a pool-owned review, keeps it counted on the new version and requests evaluation_reopened with { destination }', async () => {
    h = await startA8Server(prepared);
    const id = await h.build('assigned_ops');
    const before = h.stored(id);
    const coaching = openAttemptOf(before);
    expect(coaching.stageType).toBe('ops_coaching');
    expect(before.coachingResponse).not.toBeNull();
    h.setClock(A8_LATER_ISO);
    h.resetCalls();

    const res = await h.act('admin', id, 'adminReopen', reopenBody(before, 'qa_lead_review'));

    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('submitted');
    const after = h.stored(id);
    expect(after.status).toBe('submitted');

    // 1. The open ops_coaching attempt is withdrawn, not completed.
    const withdrawn = after.slaAttempts.find((a) => a.id === coaching.id);
    expect(withdrawn).toMatchObject({
      closedAtIso: A8_LATER_ISO,
      closureKind: 'withdrawn',
      closureReason: 'reopened_by_admin',
      closedByUserId: ADMIN.id,
      outcome: 'not_applicable',
      breach: null,
      breachDocumentationStatus: 'not_required',
    });

    // 2. The coaching draft moves into history; the Ops assignee is cleared.
    expect(after.coachingResponse).toBeNull();
    expect(after.coachingHistory).toHaveLength(1);
    expect(after.coachingHistory[0]).toMatchObject({
      id: before.coachingResponse.id,
      status: 'draft',
      endedKind: 'administrative_reopening',
      endedReason: REASON,
      endedByUserId: ADMIN.id,
      endedAtIso: A8_LATER_ISO,
    });
    expect(after.assignedOpsUserId).toBeNull();
    expect(after.opsAssigneeUserIds).toEqual([OPS.id]);

    // 3, 4. The reopening entry and the version.
    const review = openAttemptOf(after);
    expect(after.administrativeReopenings).toEqual([
      {
        id: expect.stringMatching(HIS_RE),
        sequence: 1,
        reason: REASON,
        destination: 'qa_lead_review',
        actorUserId: ADMIN.id,
        reopenedAtIso: A8_LATER_ISO,
        priorStatus: 'assigned_ops',
        priorClosure: null,
        withdrawnAttemptId: coaching.id,
        openedAttemptId: review.id,
        createdVersionNumber: 2,
        withdrawnOpsUserId: OPS.id,
      },
    ]);
    expect(after.currentVersionNumber).toBe(2);
    expect(after.versions[1]).toMatchObject({ versionNumber: 2, reasonKey: 'admin_reopened', createdByUserId: ADMIN.id, createdByRole: 'administrator', createdAtIso: A8_LATER_ISO });
    expect(after.versions[1].content).toEqual(after.versions[0].content);

    // 5. qa_lead_review sized by the current effective severity, pool owner.
    expect(review.id).toMatch(ATT_RE);
    expect(review).toMatchObject({
      stageType: 'qa_lead_review',
      startedAtIso: A8_LATER_ISO,
      startBasis: 'transition',
      effectiveSeveritySnapshot: 'meets_standard',
      allowanceBusinessHours: 18,
      deadlineIso: REVIEW_DEADLINE_ISO,
    });
    expect(review.ownershipHistory).toHaveLength(1);
    expect(review.ownershipHistory[0]).toMatchObject({ ownerKind: 'role_pool', ownerRole: 'qa_lead', ownerUserId: null, releasedAtIso: null });

    // 6. Counting, RECUR and the notification request.
    expect(after.validation).toEqual({
      counted: true,
      validatedVersionNumber: 2,
      validatedAtIso: A8_LATER_ISO,
      validatedByUserId: ADMIN.id,
      basis: 'admin_reopen',
    });
    const calls = h.recur.callsFor(id);
    expect(calls).toHaveLength(1);
    expect(calls[0].cause).toEqual({ kind: 'evaluation_action', evaluationId: id, evaluationAction: 'adminReopen', actorUserId: ADMIN.id });
    expect(countedVersionOf(calls[0].before).versionNumber).toBe(1);
    expect(countedVersionOf(calls[0].after).versionNumber).toBe(2);

    const reopened = h.requestsFor(id).filter((r) => r.type === 'evaluation_reopened');
    expect(reopened).toHaveLength(1);
    expect(reopened[0]).toMatchObject({
      kind: 'notify',
      type: 'evaluation_reopened',
      entity: { entityType: 'evaluation', entityId: id },
      programCode: 'HAVEN',
      occurrenceRef: after.administrativeReopenings[0].id,
      actorUserId: ADMIN.id,
    });
    expect(reopened[0].context).toEqual({ destination: 'qa_lead_review' });
    expect(JSON.stringify(reopened[0])).not.toContain(REASON);

    expect(h.auditFor(id, 'evaluation.reopened')).toHaveLength(1);
  });

  // @spec EVAL-REOPEN-003, EVAL-REOPEN-004, EVAL-REOPEN-006, EVAL-VIS-029, EVAL-REC-036
  it('reopens a closed coaching_accepted evaluation: no attempt withdrawn, the accepted response and the closure kept as history, and the coach loses read access', async () => {
    h = await startA8Server(prepared);
    const id = await h.build('closed');
    const before = h.stored(id);
    expect(before.closure.kind).toBe('coaching_accepted');
    expect(before.coachingResponse.submittedByUserId).toBe(OPS.id);
    expect(openAttemptOf(before)).toBeNull();

    // The accepted coach still sees it read-only: a coaching action is refused at the responsibility step.
    const asCoachBefore = await h.act('opsPersonnel', id, 'saveCoachingDraft', { baseVersion: before.version, notes: 'Trying to edit after acceptance.' });
    expectErrorEnvelope(asCoachBefore, { status: 403, code: 'NOT_CURRENT_OWNER', details: { action: 'evaluations.saveCoachingDraft' } });

    const coachStream = await h.openStream('opsPersonnel');
    h.setClock(A8_LATER_ISO);
    const res = await h.act('admin', id, 'adminReopen', reopenBody(before, 'qa_lead_review'));

    expect(res.status).toBe(200);
    const after = h.stored(id);
    expect(after.status).toBe('submitted');
    expect(after.closure).toBeNull();
    // Every closed attempt is unchanged; only the new review attempt was added.
    expect(after.slaAttempts.slice(0, before.slaAttempts.length)).toEqual(before.slaAttempts);
    expect(after.slaAttempts).toHaveLength(before.slaAttempts.length + 1);
    expect(after.administrativeReopenings[0]).toMatchObject({
      priorStatus: 'closed',
      priorClosure: before.closure,
      withdrawnAttemptId: null,
      withdrawnOpsUserId: null,
    });
    expect(after.administrativeReopenings[0].priorClosure.id).toBe(before.closure.id);
    expect(after.administrativeReopenings[0].priorClosure.atIso).toBe(before.closure.atIso);
    expect(after.coachingResponse).toBeNull();
    expect(after.coachingHistory.at(-1)).toMatchObject({
      id: before.coachingResponse.id,
      status: 'submitted',
      submittedByUserId: OPS.id,
      endedKind: 'administrative_reopening',
      endedReason: REASON,
    });

    // The accepted-coaching rule no longer applies: the coach gets revoked and 404.
    const revoked = await coachStream.waitFor(
      (e) => e.event === 'change' && e.data.changes.some((c) => c.collection === 'evaluations' && c.id === id && c.op === 'revoked'),
      3000,
    );
    expect(revoked.data.changes.find((c) => c.id === id)).toEqual({ collection: 'evaluations', id, op: 'revoked' });
    const asCoachAfter = await h.act('opsPersonnel', id, 'saveCoachingDraft', { baseVersion: after.version, notes: 'Trying to edit after the reopening.' });
    expectErrorEnvelope(asCoachAfter, { status: 404, code: 'NOT_FOUND' });
  });

  // @spec EVAL-REOPEN-012
  it('stores the reopening reason once, in the administrativeReopenings entry', async () => {
    h = await startA8Server(prepared);
    const id = await h.build('closed_not_escalated');
    const before = h.stored(id);
    const reason = 'Unique reopening reason R-7731 for the storage check.';

    const res = await h.act('admin', id, 'adminReopen', reopenBody(before, 'qa_lead_review', { reason }));

    expect(res.status).toBe(200);
    const after = h.stored(id);
    expect(after.administrativeReopenings[0].reason).toBe(reason);
    expect(JSON.stringify(after).split(reason).length - 1).toBe(1);
  });
});

describe('reopen to QAS Rework', () => {
  // @spec EVAL-REOPEN-012
  it('stores the reason once and repeats it only in the returned rework entry and the ended coaching response', async () => {
    h = await startA8Server(prepared);
    const id = await h.build('coaching_delivered');
    const before = h.stored(id);
    const reason = 'Unique reopening reason R-8842 for the repeat check.';
    h.setClock(A8_LATER_ISO);

    const res = await h.act('admin', id, 'adminReopen', reopenBody(before, 'qas_rework', { reason }));

    expect(res.status).toBe(200);
    const after = h.stored(id);
    expect(after.administrativeReopenings.at(-1).reason).toBe(reason);
    expect(after.reworkHistory.at(-1).returnReason).toBe(reason);
    expect(after.coachingHistory.at(-1).endedReason).toBe(reason);
    expect(JSON.stringify(after).split(reason).length - 1).toBe(3);
  });

  // @spec EVAL-COUNT-010
  it('keeps a reopened evaluation uncounted through its resubmission and counts it again only on a fresh QA Lead decision', async () => {
    h = await startA8Server(prepared);
    const id = await h.build('coaching_delivered');
    h.setClock(A8_LATER_ISO);
    const reopened = await h.act('admin', id, 'adminReopen', reopenBody(h.stored(id), 'qas_rework'));
    expect(reopened.status, reopened.text).toBe(200);
    expect(h.stored(id).validation.counted).toBe(false);

    const resubmitted = await h.act('qas', id, 'submit', { baseVersion: h.stored(id).version });
    expect(resubmitted.status, resubmitted.text).toBe(200);
    const awaiting = h.stored(id);
    expect(awaiting.status).toBe('submitted');
    expect(awaiting.validation.counted).toBe(false);

    await h.closeNotEscalated(id);
    const decided = h.stored(id);
    expect(decided.validation).toMatchObject({
      counted: true,
      basis: 'qa_lead_decision',
      validatedVersionNumber: decided.currentVersionNumber,
      validatedByUserId: A8_ACCOUNTS.qaLead.id,
    });
    expect(decided.versions.at(-1).reasonKey).toBe('rework_resubmitted');
  });

  // @spec EVAL-STATE-013, EVAL-REOPEN-003, EVAL-REOPEN-004, EVAL-REOPEN-005, EVAL-REOPEN-007, EVAL-REOPEN-008, EVAL-REOPEN-010, EVAL-COUNT-010
  it('reopens a coaching_delivered evaluation: withdraws qa_lead_verification, appends a returned rework entry, opens qas_rework for the assigned QAS and removes it from counts', async () => {
    h = await startA8Server(prepared);
    const id = await h.build('coaching_delivered');
    const before = h.stored(id);
    const verification = openAttemptOf(before);
    expect(verification.stageType).toBe('qa_lead_verification');
    h.setClock(A8_LATER_ISO);
    h.resetCalls();

    const res = await h.act('admin', id, 'adminReopen', reopenBody(before, 'qas_rework'));

    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('returned');
    const after = h.stored(id);
    expect(after.status).toBe('returned');
    expect(after.slaAttempts.find((a) => a.id === verification.id)).toMatchObject({
      closureKind: 'withdrawn',
      closureReason: 'reopened_by_admin',
      outcome: 'not_applicable',
    });
    expect(after.coachingResponse).toBeNull();
    expect(after.coachingHistory.at(-1)).toMatchObject({ id: before.coachingResponse.id, status: 'submitted', endedKind: 'administrative_reopening', endedReason: REASON });
    expect(after.assignedOpsUserId).toBeNull();

    const rework = openAttemptOf(after);
    expect(rework).toMatchObject({ stageType: 'qas_rework', startedAtIso: A8_LATER_ISO, startBasis: 'transition', allowanceBusinessHours: 9, deadlineIso: REWORK_DEADLINE_ISO });
    expect(rework.ownershipHistory[0]).toMatchObject({ ownerKind: 'user', ownerUserId: QAS.id, releasedAtIso: null });
    expect(after.assignedQasUserId).toBe(QAS.id);

    expect(after.reworkHistory.at(-1)).toEqual({
      id: expect.stringMatching(HIS_RE),
      kind: 'returned',
      round: 1,
      source: 'administrator_reopening',
      returnReason: REASON,
      reworkTargets: [],
      returnedByUserId: ADMIN.id,
      returnedAtIso: A8_LATER_ISO,
      returnedVersionNumber: 2,
      qasReworkAttemptId: rework.id,
    });
    expect(after.administrativeReopenings[0]).toMatchObject({
      destination: 'qas_rework',
      priorStatus: 'coaching_delivered',
      withdrawnAttemptId: verification.id,
      openedAttemptId: rework.id,
      createdVersionNumber: 2,
      withdrawnOpsUserId: OPS.id,
    });
    expect(after.versions[1].reasonKey).toBe('admin_reopened');

    expect(after.validation.counted).toBe(false);
    const calls = h.recur.callsFor(id);
    expect(calls).toHaveLength(1);
    expect(calls[0].cause.evaluationAction).toBe('adminReopen');
    expect(countedVersionOf(calls[0].before).versionNumber).toBe(1);
    expect(countedVersionOf(calls[0].after)).toBeNull();

    const reopened = h.requestsFor(id).filter((r) => r.type === 'evaluation_reopened');
    expect(reopened).toHaveLength(1);
    expect(reopened[0].context).toEqual({ destination: 'qas_rework' });
  });

  // @spec EVAL-REOPEN-008, EVAL-STATE-013, EVAL-REWORK-007
  it('opens qas_rework for an eligible nextStageOwnerUserId and makes that QAS the assigned QAS', async () => {
    h = await startA8Server(prepared);
    const id = await h.build('closed_not_escalated');
    const before = h.stored(id);

    const res = await h.act('admin', id, 'adminReopen', reopenBody(before, 'qas_rework', { nextStageOwnerUserId: QAS_TWO.id }));

    expect(res.status).toBe(200);
    const after = h.stored(id);
    expect(after.status).toBe('returned');
    expect(after.qasUserId).toBe(QAS.id);
    expect(after.assignedQasUserId).toBe(QAS_TWO.id);
    expect(openAttemptOf(after).ownershipHistory[0]).toMatchObject({ ownerKind: 'user', ownerUserId: QAS_TWO.id });
    expect(after.administrativeReopenings[0].withdrawnAttemptId).toBeNull();
  });

  // @spec EVAL-REWORK-011
  it('sets assignedQasUserId when SLA reassigns the reopened qas_rework attempt', async () => {
    h = await startA8Server(prepared);
    const id = await h.build('returned');
    const before = h.stored(id);
    const rework = openAttemptOf(before);
    expect(rework.stageType).toBe('qas_rework');

    const res = await h.act('admin', id, 'reassignSlaOwner', {
      baseVersion: before.version,
      attemptId: rework.id,
      newOwner: { ownerKind: 'user', ownerUserId: QAS_TWO.id },
      reason: 'The original QAS is on leave this week.',
    });

    expect(res.status).toBe(200);
    const after = h.stored(id);
    expect(after.assignedQasUserId).toBe(QAS_TWO.id);
    expect(after.status).toBe('returned');
    expect(openAttemptOf(after).id).toBe(rework.id);
    expect(openAttemptOf(after).deadlineIso).toBe(rework.deadlineIso);
  });
});

describe('reopen destinations and preconditions', () => {
  // @spec EVAL-REOPEN-001, EVAL-STATE-012, EVAL-STATE-013
  it.each([
    ['assigned_ops', 'qa_lead_review', 'submitted'],
    ['assigned_ops', 'qas_rework', 'returned'],
    ['coaching_delivered', 'qa_lead_review', 'submitted'],
    ['coaching_delivered', 'qas_rework', 'returned'],
    ['closed', 'qa_lead_review', 'submitted'],
    ['closed', 'qas_rework', 'returned'],
  ])('reopens %s to %s, giving status %s', async (state, destination, expected) => {
    h = await startA8Server(prepared);
    const id = await h.build(state);
    const before = h.stored(id);

    const res = await h.act('admin', id, 'adminReopen', reopenBody(before, destination));

    expect(res.status).toBe(200);
    expect(h.stored(id).status).toBe(expected);
    expect(openAttemptOf(h.stored(id)).stageType).toBe(destination);
  });

  // @spec EVAL-REOPEN-001
  it.each(['submitted', 'draft', 'returned'])('rejects a reopening of a %s evaluation with 409 INVALID_TRANSITION', async (state) => {
    h = await startA8Server(prepared);
    const id = await h.build(state);
    const before = h.stored(id);

    const res = await h.act('admin', id, 'adminReopen', reopenBody(before, 'qa_lead_review'));

    const error = expectErrorEnvelope(res, { status: 409, code: 'INVALID_TRANSITION', details: { status: state, deleted: false } });
    expect([...error.details.allowedFrom].sort()).toEqual(['assigned_ops', 'closed', 'coaching_delivered']);
    expect(h.stored(id)).toEqual(before);
  });

  // @spec EVAL-REOPEN-001
  it.each(['qaLead', 'opsLead', 'director', 'qas', 'opsPersonnel'])('answers 403 FORBIDDEN to %s', async (actorKey) => {
    h = await startA8Server(prepared);
    const id = await h.build('assigned_ops');
    const before = h.stored(id);

    const res = await h.act(actorKey, id, 'adminReopen', reopenBody(before, 'qa_lead_review'));

    expectErrorEnvelope(res, { status: 403, code: 'FORBIDDEN', details: { action: 'evaluations.adminReopen' } });
    expect(h.stored(id)).toEqual(before);
  });

  // @spec EVAL-REOPEN-001
  it('rejects a destination other than qa_lead_review or qas_rework with 422 on destination', async () => {
    h = await startA8Server(prepared);
    const id = await h.build('closed');
    const before = h.stored(id);

    const res = await h.act('admin', id, 'adminReopen', reopenBody(before, 'ops_coaching'));

    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['destination'] });
    expect(h.stored(id)).toEqual(before);
  });

  // @spec EVAL-REOPEN-002
  it('requires a reason of at least 10 characters after trimming', async () => {
    h = await startA8Server(prepared);
    const id = await h.build('closed');
    const before = h.stored(id);

    for (const reason of ['Too short', '   padded   ', '']) {
      const res = await h.act('admin', id, 'adminReopen', reopenBody(before, 'qa_lead_review', { reason }));
      expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['reason'] });
    }
    expect(h.stored(id)).toEqual(before);

    const ok = await h.act('admin', id, 'adminReopen', reopenBody(before, 'qa_lead_review', { reason: '  Ten chars!  ' }));
    expect(ok.status).toBe(200);
    expect(h.stored(id).administrativeReopenings[0].reason).toBe('Ten chars!');
  });

  // @spec EVAL-REOPEN-003
  it('requires breach documentation to withdraw an overdue ops_coaching attempt and records it on the withdrawn attempt', async () => {
    h = await startA8Server(prepared);
    const id = await h.build('assigned_ops');
    const before = h.stored(id);
    const coaching = openAttemptOf(before);
    expect(coaching.deadlineIso).toBe(NINE_HOUR_DEADLINE_ISO);
    h.setClock(AFTER_DEADLINE_ISO);

    const missing = await h.act('admin', id, 'adminReopen', reopenBody(before, 'qa_lead_review'));

    const error = expectErrorEnvelope(missing, {
      status: 422,
      code: 'BREACH_DOCUMENTATION_REQUIRED',
      details: { attemptId: coaching.id, stageType: 'ops_coaching', deadlineIso: NINE_HOUR_DEADLINE_ISO, breachedAtIso: NINE_HOUR_DEADLINE_ISO },
    });
    expect(error.details.categories.length).toBeGreaterThan(0);
    expect(h.stored(id)).toEqual(before);

    const breach = breachFrom(missing.body);
    const res = await h.act('admin', id, 'adminReopen', reopenBody(before, 'qa_lead_review', { breach }));

    expect(res.status).toBe(200);
    const withdrawn = h.stored(id).slaAttempts.find((a) => a.id === coaching.id);
    expect(withdrawn).toMatchObject({
      closureKind: 'withdrawn',
      closureReason: 'reopened_by_admin',
      outcome: 'noncompliant',
      breachedAtIso: NINE_HOUR_DEADLINE_ISO,
      breachDocumentationStatus: 'documented',
    });
    expect(withdrawn.breach).toMatchObject({
      breachCategoryId: breach.breachCategoryId,
      explanation: breach.explanation,
      documentedByUserId: ADMIN.id,
      documentedAtIso: AFTER_DEADLINE_ISO,
    });
  });

  // @spec EVAL-REOPEN-003
  it('never requires breach documentation to reopen a closed evaluation, however late', async () => {
    h = await startA8Server(prepared);
    const id = await h.build('closed');
    const before = h.stored(id);
    h.setClock(AFTER_DEADLINE_ISO);

    const res = await h.act('admin', id, 'adminReopen', reopenBody(before, 'qas_rework'));

    expect(res.status).toBe(200);
    expect(h.stored(id).administrativeReopenings[0].withdrawnAttemptId).toBeNull();
  });
});

// Cases the 2e build contract asks for first (B5): the owner of the
// qas_rework stage a reopening opens, and Administrator withdrawals that
// pass without being the stage owner.
describe('reopen owners and Administrator withdrawals', () => {
  const LATER_RESTART_ISO = '2026-10-05T16:00:00.000Z';

  // @spec SLA-OWNER-017, SLA-OWNER-019, EVAL-REOPEN-008, EVAL-REWORK-010, EVAL-ERR-006
  it('answers a reopening to QAS Rework with DEFAULT_OWNER_INELIGIBLE when the assigned QAS is inactive, with VALIDATION_FAILED for an ineligible next owner, and opens for an eligible one', async () => {
    h = await startA8Server(prepared);
    const id = await h.build('closed_not_escalated');
    h = await h.restart((doc) => editStoredUser(doc, QAS.id, { status: 'inactive' }), { clockIso: LATER_RESTART_ISO });
    const before = h.stored(id);

    const missing = await h.act('admin', id, 'adminReopen', reopenBody(before, 'qas_rework'));
    expectErrorEnvelope(missing, {
      status: 422,
      code: 'DEFAULT_OWNER_INELIGIBLE',
      fields: ['nextStageOwnerUserId'],
      details: { stageType: 'qas_rework', defaultOwnerUserId: QAS.id, reason: 'user_inactive' },
    });
    for (const ineligible of [A8_ACCOUNTS.qaLead.id, A8_ACCOUNTS.outsider.id, OPS.id]) {
      const res = await h.act('admin', id, 'adminReopen', reopenBody(before, 'qas_rework', { nextStageOwnerUserId: ineligible }));
      expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['nextStageOwnerUserId'] });
    }
    expect(h.stored(id)).toEqual(before);

    const res = await h.act('admin', id, 'adminReopen', reopenBody(before, 'qas_rework', { nextStageOwnerUserId: QAS_TWO.id }));
    expect(res.status).toBe(200);
    expect(h.stored(id)).toMatchObject({ status: 'returned', assignedQasUserId: QAS_TWO.id });
    expect(openAttemptOf(h.stored(id)).ownershipHistory[0]).toMatchObject({ ownerKind: 'user', ownerUserId: QAS_TWO.id });
  });

  // @spec SLA-OWNER-019, EVAL-REOPEN-014
  it('refuses nextStageOwnerUserId on a reopening to QA Lead Review, which opens the QA Lead pool', async () => {
    h = await startA8Server(prepared);
    const id = await h.build('closed');
    const before = h.stored(id);

    const res = await h.act('admin', id, 'adminReopen', reopenBody(before, 'qa_lead_review', { nextStageOwnerUserId: QAS_TWO.id }));

    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['nextStageOwnerUserId'] });
    expect(h.stored(id)).toEqual(before);
  });

  // @spec SLA-OWNER-026
  it('lets an Administrator reopen and delete by capability while another user owns the stage being withdrawn', async () => {
    h = await startA8Server(prepared);
    const assigned = await h.build('assigned_ops');
    expect(openAttemptOf(h.stored(assigned)).ownershipHistory[0]).toMatchObject({ ownerKind: 'user', ownerUserId: OPS.id });
    const { id: draft } = await h.createDraft();
    expect(openAttemptOf(h.stored(draft)).ownershipHistory[0]).toMatchObject({ ownerKind: 'user', ownerUserId: QAS.id });

    const reopened = await h.act('admin', assigned, 'adminReopen', reopenBody(h.stored(assigned), 'qa_lead_review'));
    const deleted = await h.act('admin', draft, 'deleteDraft', { baseVersion: h.stored(draft).version, reason: 'Duplicate draft created by mistake.' });

    expect(reopened.status).toBe(200);
    expect(deleted.status).toBe(200);
    expect(h.stored(assigned).slaAttempts.find((a) => a.stageType === 'ops_coaching')).toMatchObject({ closureKind: 'withdrawn', closedByUserId: ADMIN.id });
    expect(h.stored(draft).slaAttempts[0]).toMatchObject({ closureKind: 'withdrawn', closureReason: 'draft_deleted', closedByUserId: ADMIN.id });
  });
});
