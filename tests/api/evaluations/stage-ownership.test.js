// @vitest-environment node
//
// API tests for the QA Lead stage owners on both QA Lead stages, the latest
// version view of a returned evaluation, the effective severity a decision
// reads, the Operations assignee rule, coaching attempt numbers across a
// reopening and the accepted coach's access after a reopening (sub-slice 2e,
// areas A6 to A8).
//
// Expected behavior comes from
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (Permission
// declarations: reviewStage and verificationStage consult SLA's
// canActOnStage only while an attempt of that stage is open; QA Lead Review
// Decisions; Visibility: the latest version view with reworkInProgress;
// Coaching response attemptNumber; Interfaces with Other Components:
// eligible Operations assignee; Versions and History Rules) and
// docs/intent/sla/sla-design.md (Owner model, Active Attempt Reassignment,
// actionRequirements reads the open attempt's effectiveSeveritySnapshot).
//
// The pipeline server (eval-pipeline-server.js) runs with two extra
// accounts: a second HAVEN QA Lead and an Operational Personnel user of
// OTHER only.
//
// Test data only: every name, MRN and text below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  COACHING_FIELDS,
  currentOwnerOf,
  driveTo,
  expectOk,
  havenContent,
  MINUTE_MS,
  PIPELINE_ACCOUNT_LIST,
  PIPELINE_ACCOUNTS,
  startPipelineServer,
  TEXTS,
} from '../../helpers/server/eval-pipeline-server.js';
import { prepareEvalStore } from '../../helpers/server/eval-test-server.js';
import { testUlid } from '../../helpers/server/seeded-random.js';

const USERS_MS = Date.parse('2026-01-01T00:00:00.000Z');

function extraAccount(key, n, name, role, programCodes) {
  return Object.freeze({
    key,
    id: `USR-${testUlid(n, USERS_MS)}`,
    name,
    email: `${key.toLowerCase()}@test.local`,
    role,
    programCodes: Object.freeze([...programCodes]),
    status: 'active',
    hasPassword: true,
  });
}

const QA_LEAD_2 = extraAccount('qaLead2', 171, 'Test Second QA Lead', 'qa_lead', ['HAVEN']);
const OPS_OTHER_ONLY = extraAccount('opsOtherOnly', 172, 'Test Other Program Coach', 'ops_personnel', ['OTHER']);
const ACCOUNTS = Object.freeze([...PIPELINE_ACCOUNT_LIST, QA_LEAD_2, OPS_OTHER_ONLY]);
const ACC = Object.freeze({ ...PIPELINE_ACCOUNTS, qaLead2: QA_LEAD_2, opsOtherOnly: OPS_OTHER_ONLY });

const REASSIGN_REASON = 'Covering for a planned absence this week.';
const SHORT_TEXT = 'Too short';

let prepared;
let h;

beforeAll(async () => {
  prepared = await prepareEvalStore({ accounts: [...ACCOUNTS] });
}, 120000);

afterEach(async () => {
  if (h) await h.close();
  h = null;
});

async function start() {
  h = await startPipelineServer({ document: prepared.document, accounts: ACCOUNTS });
  return h;
}

/** Moves the open attempt of an evaluation to a named QA Lead as the Administrator. */
async function reassignTo(id, user) {
  h.advance(MINUTE_MS);
  const res = await h.act('admin', id, 'reassignSlaOwner', {
    attemptId: h.openAttemptOf(id).id,
    newOwner: { ownerKind: 'user', ownerUserId: user.id },
    reason: REASSIGN_REASON,
  });
  expectOk(res, `Reassigning ${id}`);
}

function bulkItem(id) {
  return { id, baseVersion: h.evaluation(id).version };
}

describe('the QA Lead pool on qa_lead_verification', () => {
  // @spec EVAL-CHECK-007
  it('lets any QA Lead of the program accept, return and bulk-accept coaching while the verification is pool-owned', async () => {
    await start();
    const f = prepared.fixture;
    const accepted = await driveTo(h, f, 'coaching_delivered');
    const returned = await driveTo(h, f, 'coaching_delivered');
    const bulkAccepted = await driveTo(h, f, 'coaching_delivered');
    for (const { id } of [accepted, returned, bulkAccepted]) {
      expect(currentOwnerOf(h.openAttemptOf(id))).toMatchObject({ ownerKind: 'role_pool', ownerUserId: null });
    }

    h.advance(MINUTE_MS);
    expectOk(await h.act('qaLead2', accepted.id, 'acceptCoaching', { comment: TEXTS.acceptComment }), 'Accepting as the second QA Lead');
    expectOk(await h.act('qaLead2', returned.id, 'returnCoaching', { reason: TEXTS.coachingReturnReason }), 'Returning as the second QA Lead');
    const bulk = await h.bulk('qaLead2', 'bulkAcceptCoaching', { items: [bulkItem(bulkAccepted.id)] });

    expect(bulk.status, bulk.text).toBe(200);
    expect(bulk.body.data.results.map((r) => [r.id, r.outcome])).toEqual([[bulkAccepted.id, 'applied']]);
    expect(h.evaluation(accepted.id).status).toBe('closed');
    expect(h.evaluation(returned.id).status).toBe('assigned_ops');
    expect(h.evaluation(bulkAccepted.id).status).toBe('closed');
  }, 60000);

  // @spec EVAL-CHECK-007
  it('answers a single QA Lead decision on an assigned_ops evaluation with 409 INVALID_TRANSITION, since no qa_lead_review is open', async () => {
    await start();
    const { id } = await driveTo(h, prepared.fixture, 'assigned_ops');
    const before = h.evaluation(id);

    const res = await h.act('qaLead', id, 'closeNotEscalated', { comment: TEXTS.closeComment });

    expectErrorEnvelope(res, { status: 409, code: 'INVALID_TRANSITION', details: { status: 'assigned_ops' } });
    expect(h.evaluation(id)).toEqual(before);
  }, 60000);
});

describe('a qa_lead_verification reassigned to a named QA Lead', () => {
  // @spec EVAL-CHECK-008, SLA-OWNER-028
  it('answers 403 NOT_CURRENT_OWNER to every other QA Lead on acceptCoaching, returnCoaching and a bulkAcceptCoaching item, and lets the named QA Lead act', async () => {
    await start();
    const { id } = await driveTo(h, prepared.fixture, 'coaching_delivered');
    await reassignTo(id, ACC.qaLead2);
    expect(currentOwnerOf(h.openAttemptOf(id))).toMatchObject({ ownerKind: 'user', ownerUserId: ACC.qaLead2.id });
    const before = h.evaluation(id);

    const accept = await h.act('qaLead', id, 'acceptCoaching', { comment: TEXTS.acceptComment });
    expectErrorEnvelope(accept, { status: 403, code: 'NOT_CURRENT_OWNER', details: { action: 'evaluations.acceptCoaching' } });
    const giveBack = await h.act('qaLead', id, 'returnCoaching', { reason: TEXTS.coachingReturnReason });
    expectErrorEnvelope(giveBack, { status: 403, code: 'NOT_CURRENT_OWNER', details: { action: 'evaluations.returnCoaching' } });
    const bulk = await h.bulk('qaLead', 'bulkAcceptCoaching', { items: [bulkItem(id)] });
    expect(bulk.status, bulk.text).toBe(200);
    expect(bulk.body.data.results.map((r) => [r.outcome, r.error?.code])).toEqual([['failed', 'NOT_CURRENT_OWNER']]);
    expect(h.evaluation(id)).toEqual(before);

    expectOk(await h.act('qaLead2', id, 'acceptCoaching', { comment: TEXTS.acceptComment }), 'Accepting as the named QA Lead');
    expect(h.evaluation(id).status).toBe('closed');
  }, 60000);

  // @spec EVAL-CHECK-009
  it('opens the next qa_lead_verification for the QA Lead pool after a verification round owned by a named QA Lead', async () => {
    await start();
    const { id } = await driveTo(h, prepared.fixture, 'coaching_delivered');
    await reassignTo(id, ACC.qaLead2);
    h.advance(MINUTE_MS);
    expectOk(await h.act('qaLead2', id, 'returnCoaching', { reason: TEXTS.coachingReturnReason }), 'Returning the coaching');
    h.advance(MINUTE_MS);
    expectOk(await h.act('opsPersonnel', id, 'submitCoaching', structuredClone(COACHING_FIELDS)), 'Submitting the coaching again');

    const verification = h.openAttemptOf(id);
    expect(verification.stageType).toBe('qa_lead_verification');
    expect(currentOwnerOf(verification)).toMatchObject({ ownerKind: 'role_pool', ownerRole: 'qa_lead', ownerUserId: null });
  }, 60000);
});

describe('the latest version view of a returned evaluation', () => {
  // @spec EVAL-REWORK-009
  it('shows the working copy only to the assigned QAS; the authoring QAS and a Program Director see the version with reworkInProgress', async () => {
    await start();
    const { id, record } = await driveTo(h, prepared.fixture, 'returned', { nextQasKey: 'qas2' });
    expect(record).toMatchObject({ qasUserId: ACC.qas.id, assignedQasUserId: ACC.qas2.id });
    const submittedComment = record.versions.at(-1).content.overallComment;
    h.advance(MINUTE_MS);
    expectOk(await h.act('qas2', id, 'update', { content: { overallComment: 'Revised summary after the return.' } }), 'Saving the rework');

    const latestFor = async (key) => {
      const res = await h.probe(key, id);
      expectErrorEnvelope(res, { status: 409, code: 'STALE_VERSION' });
      return res.body.error.details.latest;
    };

    const assigned = await latestFor('qas2');
    expect(assigned.content.overallComment).toBe('Revised summary after the return.');
    expect(assigned.reworkInProgress ?? false).toBe(false);
    for (const key of ['qas', 'director']) {
      const latest = await latestFor(key);
      expect(latest.status, key).toBe('returned');
      expect(latest.reworkInProgress, key).toBe(true);
      expect(latest.content.overallComment, key).toBe(submittedComment);
    }
  }, 60000);
});

describe('the effective severity a QA Lead decision reads', () => {
  // @spec EVAL-REVIEW-003
  it("requires the High comment from the open review's effectiveSeveritySnapshot even when the record's effectiveSeverity says otherwise", async () => {
    await start();
    const f = prepared.fixture;
    const high = await driveTo(h, f, 'submitted', {
      content: havenContent(f, { flags: { 'RF-02': { evidenceTimestamp: '02:10', comment: 'The referral named the wrong service.' } } }),
    });
    expect(h.openAttemptOf(high.id).effectiveSeveritySnapshot).toBe('high');
    await h.editRecord('evaluations', high.id, (e) => ({ ...e, effectiveSeverity: 'meets_standard' }));

    const refused = await h.act('qaLead', high.id, 'closeNotEscalated', { comment: SHORT_TEXT });
    const error = expectErrorEnvelope(refused, { status: 422, code: 'VALIDATION_FAILED' });
    expect(Object.keys(error.fields)).toContain('comment');

    const plain = await driveTo(h, f, 'submitted');
    expect(h.openAttemptOf(plain.id).effectiveSeveritySnapshot).toBe('meets_standard');
    await h.editRecord('evaluations', plain.id, (e) => ({ ...e, effectiveSeverity: 'high' }));
    expectOk(await h.act('qaLead', plain.id, 'closeNotEscalated', {}), 'Closing without a comment');
    expect(h.evaluation(plain.id).status).toBe('closed');
  }, 60000);
});

describe('the Operations assignee', () => {
  // @spec EVAL-IFACE-006
  it('refuses an active Operational Personnel user whose programs do not include the evaluation program, on assignedOpsUserId', async () => {
    await start();
    const { id } = await driveTo(h, prepared.fixture, 'submitted');
    const before = h.evaluation(id);

    const res = await h.act('qaLead', id, 'assignToOperations', { assignedOpsUserId: ACC.opsOtherOnly.id, instructions: TEXTS.instructions });

    const error = expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED' });
    expect(Object.keys(error.fields)).toEqual(['assignedOpsUserId']);
    expect(h.evaluation(id)).toEqual(before);
  }, 60000);
});

describe('coaching attempt numbers and versions across a reopening', () => {
  // @spec EVAL-COACH-003, EVAL-COACH-002, EVAL-VERSION-001
  it('numbers the coaching response after a return and a reopening as coachingHistory.length + 1, and no decision or coaching action appends a version', async () => {
    await start();
    const { id } = await driveTo(h, prepared.fixture, 'coaching_delivered');
    h.advance(MINUTE_MS);
    expectOk(await h.act('qaLead', id, 'returnCoaching', { reason: TEXTS.coachingReturnReason }), 'Returning the coaching');
    h.advance(MINUTE_MS);
    expectOk(await h.act('opsPersonnel', id, 'submitCoaching', structuredClone(COACHING_FIELDS)), 'Submitting the coaching again');
    h.advance(MINUTE_MS);
    expectOk(await h.act('qaLead', id, 'acceptCoaching', { comment: TEXTS.acceptComment }), 'Accepting the coaching');
    const closed = h.evaluation(id);
    expect(closed.coachingResponse.attemptNumber).toBe(2);
    expect(closed.versions).toHaveLength(1);

    h.advance(MINUTE_MS);
    expectOk(await h.act('admin', id, 'adminReopen', { destination: 'qa_lead_review', reason: TEXTS.reopenReason }), 'Reopening');
    h.advance(MINUTE_MS);
    expectOk(
      await h.act('qaLead', id, 'assignToOperations', { assignedOpsUserId: ACC.opsPersonnel.id, instructions: TEXTS.instructions }),
      'Assigning again',
    );

    const after = h.evaluation(id);
    expect(after.coachingHistory.map((r) => r.id)).toEqual([...closed.coachingHistory.map((r) => r.id), closed.coachingResponse.id]);
    expect(after.coachingResponse).toMatchObject({ attemptNumber: 3, savedAtIso: null });
    expect(after.coachingResponse.id).toMatch(/^HIS-[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(after.coachingHistory.map((r) => r.id)).not.toContain(after.coachingResponse.id);
    // Only the reopening appended a version (admin_reopened); the decisions and coaching actions added none.
    expect(after.versions.map((v) => v.reasonKey)).toEqual(['submitted', 'admin_reopened']);
  }, 60000);
});

describe('the accepted coach after a reopening', () => {
  async function reopenAndRecoach(id, coachKey) {
    h.advance(MINUTE_MS);
    expectOk(await h.act('admin', id, 'adminReopen', { destination: 'qa_lead_review', reason: TEXTS.reopenReason }), 'Reopening');
    h.advance(MINUTE_MS);
    expectOk(await h.act('qaLead', id, 'assignToOperations', { assignedOpsUserId: ACC[coachKey].id, instructions: TEXTS.instructions }), 'Assigning');
    h.advance(MINUTE_MS);
    expectOk(await h.act(coachKey, id, 'submitCoaching', structuredClone(COACHING_FIELDS)), 'Coaching');
    h.advance(MINUTE_MS);
    expectOk(await h.act('qaLead', id, 'acceptCoaching', { comment: TEXTS.acceptComment }), 'Accepting');
  }

  // @spec EVAL-VIS-029
  it('gives read access back only when a later acceptCoaching closes the evaluation with a response that user submitted', async () => {
    await start();
    const f = prepared.fixture;
    const mine = await driveTo(h, f, 'closed_coaching_accepted');
    const theirs = await driveTo(h, f, 'closed_coaching_accepted');
    for (const { id } of [mine, theirs]) {
      expectErrorEnvelope(await h.probe('opsPersonnel', id), { status: 409, code: 'STALE_VERSION' });
    }

    await reopenAndRecoach(mine.id, 'opsPersonnel');
    await reopenAndRecoach(theirs.id, 'ops2');

    // Visible again to the coach whose response was accepted: the stale probe answers 409, not 404.
    expectErrorEnvelope(await h.probe('opsPersonnel', mine.id), { status: 409, code: 'STALE_VERSION' });
    expectErrorEnvelope(await h.probe('opsPersonnel', theirs.id), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await h.probe('ops2', theirs.id), { status: 409, code: 'STALE_VERSION' });
  }, 60000);
});
