// @vitest-environment node
//
// API tests for the evaluation action pipeline (sub-slice 2e, area A9): the
// check order every evaluation create and action follows, the Actor rebuilt
// inside the writer, the error details of each check, the status
// precondition table, the reason rule and the next-stage owner input, on the
// real IAM, MDATA, SLA and EVAL components through signed-in session
// clients, temporary stores and a manual clock.
//
// Expected behavior comes from
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (Action
// Processing: Pipeline and check order, Permission declarations, Errors this
// component raises; Lifecycle State Machine, Transition table; Visibility)
// and docs/intent/data-platform/data-platform-design.md (Shared conventions:
// Optimistic concurrency, Error envelope; Check order, "Actor inside the
// writer"), with SLA's Breach Documentation and Owner model
// (docs/intent/sla/sla-design.md).
//
// The check order under test: request shape and session, Idempotency-Key,
// body schema (422), writer wait, visibility (404), baseVersion (409
// STALE_VERSION with `details.latest` projected for the caller), permission
// (403 FORBIDDEN), responsibility (403 NOT_CURRENT_OWNER), status
// precondition (409 INVALID_TRANSITION), business validation in the order
// BREACH_DOCUMENTATION_REQUIRED, DEFAULT_OWNER_INELIGIBLE, VALIDATION_FAILED.
// Each test sends requests that fail several checks at once and expects the
// first; the evaluation is unchanged after every refused request.
//
// Timeline: the server clock starts at EVAL_START_ISO, Tuesday 2026-10-06
// 10:00 in New York, and every driven step moves it one minute. A
// meets_standard `qa_lead_review` has 18 business hours (deadline Thursday
// 2026-10-08 about 10:0x New York time) and a `qas_submission` 9 (Wednesday
// about 10:0x); the overdue tests move the clock one minute past the stored
// `deadlineIso` and the session helper signs the accounts in again.
//
// Test data only: every name, MRN and comment below is fictional.

import { randomUUID } from 'node:crypto';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  COACHING_FIELDS,
  currentOwnerOf,
  driveTo,
  keysDeep,
  havenContent,
  MINUTE_MS,
  PIPELINE_ACCOUNTS,
  PIPELINE_SYSTEM_TX,
  preparePipelineStore,
  RETURN_CODES,
  startPipelineServer,
  TEXTS,
} from '../../helpers/server/eval-pipeline-server.js';
import { TEST_TIMINGS } from '../../helpers/server/timings.js';

const ACC = PIPELINE_ACCOUNTS;
const SLOW_WRITER_TIMINGS = Object.freeze({ ...TEST_TIMINGS, writerWaitLimitMs: 5000 });
const QUEUE_SETTLE_MS = 150;
const SHORT = '  too short  ';
const TEN_CHARS = '  Recheck L2  ';
const UNKNOWN_BREACH_CATEGORY = 'BRC-00000000000000000000000000';

let prepared;
let server;

beforeAll(async () => {
  prepared = await preparePipelineStore();
}, 120000);

afterEach(async () => {
  if (server) await server.close();
  server = null;
});

afterAll(async () => {
  if (server) await server.close();
});

async function start(opts = {}) {
  server = await startPipelineServer({ document: prepared.document, timings: SLOW_WRITER_TIMINGS, ...opts });
  return server;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Asserts that a refused request left the evaluation and the store unchanged. */
function expectUnchanged(h, id, before, storeRev) {
  expect(h.evaluation(id)).toEqual(before);
  expect(h.storeRev()).toBe(storeRev);
}

function snapshot(h, id) {
  return { before: structuredClone(h.evaluation(id)), storeRev: h.storeRev() };
}

/**
 * Moves the clock one minute past the deadline of the evaluation's open
 * attempt, signing the accounts in again at the new time; resolves to that
 * attempt.
 */
async function makeOverdue(h, id) {
  const attempt = h.openAttemptOf(id);
  await h.jumpTo(new Date(Date.parse(attempt.deadlineIso) + MINUTE_MS).toISOString());
  return attempt;
}

function categoriesOf(h) {
  return h.breachCategories('HAVEN').map(({ id, label, order, kind }) => ({ id, label, order, kind }));
}

describe('the first failing check decides the response', () => {
  // @spec EVAL-CHECK-002, EVAL-CHECK-012, EVAL-VIS-001, EVAL-VIS-022
  it('answers 404 NOT_FOUND before every later check to a caller who cannot see the evaluation', async () => {
    const h = await start();
    const { id } = await driveTo(h, prepared.fixture, 'closed_not_escalated');
    const { before, storeRev } = snapshot(h, id);

    // The outsider (QAS in OTHER) sends a stale baseVersion, an action its role lacks, from a wrong status, with a short comment.
    const outsider = await h.act('outsider', id, 'closeNotEscalated', { baseVersion: before.version + 7, comment: SHORT });
    expectErrorEnvelope(outsider, { status: 404, code: 'NOT_FOUND' });
    // A second QAS of the program who neither authored nor holds the evaluation.
    const qas2 = await h.act('qas2', id, 'update', { baseVersion: before.version + 7, content: { overallComment: SHORT } });
    expectErrorEnvelope(qas2, { status: 404, code: 'NOT_FOUND' });

    expectUnchanged(h, id, before, storeRev);
  });

  // @spec EVAL-CHECK-002, EVAL-CHECK-003, EVAL-VIS-002, EVAL-VIS-007
  it('answers 409 STALE_VERSION with the latest record projected for the caller before permission, status and validation', async () => {
    const h = await start();
    const closed = await driveTo(h, prepared.fixture, 'closed_not_escalated');
    const draft = await driveTo(h, prepared.fixture, 'draft');
    const closedState = snapshot(h, closed.id);

    // The Operational Lead can see the closed evaluation but holds no review capability; the status is wrong too.
    const lead = await h.act('opsLead', closed.id, 'closeNotEscalated', { baseVersion: closedState.before.version - 1, comment: SHORT });
    const leadError = expectErrorEnvelope(lead, { status: 409, code: 'STALE_VERSION' });
    expect(leadError.details).toMatchObject({ baseVersion: closedState.before.version - 1, version: closedState.before.version });
    expect(leadError.details.latest).toMatchObject({ id: closed.id, version: closedState.before.version, status: 'closed' });
    expect(leadError.details.latest.content.mrn).toBe(closedState.before.content.mrn);
    expectUnchanged(h, closed.id, closedState.before, closedState.storeRev);

    // The QA Lead sees a live draft only as a summary, so its latest carries no content and no MRN.
    const draftState = snapshot(h, draft.id);
    const summary = await h.act('qaLead', draft.id, 'update', { baseVersion: draftState.before.version + 3, content: { overallComment: SHORT } });
    const summaryError = expectErrorEnvelope(summary, { status: 409, code: 'STALE_VERSION' });
    expect(summaryError.details.latest).toMatchObject({
      id: draft.id,
      version: draftState.before.version,
      status: 'draft',
      assignedQasUserId: ACC.qas.id,
      createdAtIso: draftState.before.createdAtIso,
    });
    expect(summaryError.details.latest).not.toHaveProperty('content');
    const keys = keysDeep(summaryError.details.latest);
    expect(keys.has('mrn')).toBe(false);
    expect(keys.has('mrnMasked')).toBe(false);
    expectUnchanged(h, draft.id, draftState.before, draftState.storeRev);
  });

  // @spec EVAL-CHECK-002, EVAL-CHECK-012
  it('answers 403 FORBIDDEN with details.action before the status precondition and business validation', async () => {
    const h = await start();
    const { id } = await driveTo(h, prepared.fixture, 'closed_not_escalated');
    const submitted = await driveTo(h, prepared.fixture, 'submitted');
    const { before, storeRev } = snapshot(h, id);

    const lead = await h.act('opsLead', id, 'closeNotEscalated', { comment: SHORT });
    expectErrorEnvelope(lead, { status: 403, code: 'FORBIDDEN', details: { action: 'evaluations.closeNotEscalated' } });
    expectUnchanged(h, id, before, storeRev);

    // A QA Lead holds evaluation.review, not evaluation.author.
    const subState = snapshot(h, submitted.id);
    const update = await h.act('qaLead', submitted.id, 'update', { content: { overallComment: SHORT } });
    expectErrorEnvelope(update, { status: 403, code: 'FORBIDDEN', details: { action: 'evaluations.update' } });
    expectUnchanged(h, submitted.id, subState.before, subState.storeRev);
  });

  // @spec EVAL-CHECK-002, EVAL-CHECK-011, EVAL-CHECK-004, SLA-OWNER-025, SLA-OWNER-027, SLA-OWNER-028
  it('answers 403 NOT_CURRENT_OWNER with details.action before the status precondition and business validation', async () => {
    const h = await start();
    // The accepted coach keeps a read-only view of the closed evaluation, but assignedOpsUserId is null.
    const accepted = await driveTo(h, prepared.fixture, 'closed_coaching_accepted');
    const acceptedState = snapshot(h, accepted.id);
    const coach = await h.act('opsPersonnel', accepted.id, 'submitCoaching', { ...structuredClone(COACHING_FIELDS), coachingDeliveredDate: '2026-12-01' });
    expectErrorEnvelope(coach, { status: 403, code: 'NOT_CURRENT_OWNER', details: { action: 'evaluations.submitCoaching' } });
    expectUnchanged(h, accepted.id, acceptedState.before, acceptedState.storeRev);

    // The authoring QAS of an evaluation returned to qas2 sees it but does not own the open qas_rework attempt.
    const returned = await driveTo(h, prepared.fixture, 'returned', { nextQasKey: 'qas2' });
    expect(h.evaluation(returned.id)).toMatchObject({ qasUserId: ACC.qas.id, assignedQasUserId: ACC.qas2.id });
    const returnedState = snapshot(h, returned.id);
    const author = await h.act('qas', returned.id, 'submit', {});
    expectErrorEnvelope(author, { status: 403, code: 'NOT_CURRENT_OWNER', details: { action: 'evaluations.submit' } });
    expectUnchanged(h, returned.id, returnedState.before, returnedState.storeRev);

    // The owner of the qas_rework attempt passes responsibility.
    const owner = await h.act('qas2', returned.id, 'update', { content: { overallComment: 'Rechecked the needs assessment rating.' } });
    expectActionEnvelope(owner, { status: 200, primary: { id: returned.id, version: returnedState.before.version + 1 } });
  });

  // @spec EVAL-CHECK-002, EVAL-ERR-008, EVAL-CHECK-004
  it('answers 409 INVALID_TRANSITION with status, version, allowedFrom and deleted before business validation', async () => {
    const h = await start();
    const { id } = await driveTo(h, prepared.fixture, 'closed_not_escalated');
    const { before, storeRev } = snapshot(h, id);

    // No qa_lead_review attempt is open, so responsibility passes to the status check; the breach category is unknown too.
    const res = await h.act('qaLead', id, 'closeNotEscalated', {
      comment: SHORT,
      breach: { breachCategoryId: UNKNOWN_BREACH_CATEGORY, explanation: 'Late because of load.' },
    });
    const error = expectErrorEnvelope(res, { status: 409, code: 'INVALID_TRANSITION' });
    expect(error.details).toMatchObject({ status: 'closed', version: before.version, deleted: false });
    expect([...error.details.allowedFrom].sort()).toEqual(['submitted']);
    expectUnchanged(h, id, before, storeRev);

    // The assigned QAS sending update while a qa_lead_review attempt is open gets INVALID_TRANSITION, not NOT_CURRENT_OWNER.
    const submitted = await driveTo(h, prepared.fixture, 'submitted');
    const subState = snapshot(h, submitted.id);
    const update = await h.act('qas', submitted.id, 'update', { content: { overallComment: 'Probe save after submission.' } });
    const updateError = expectErrorEnvelope(update, { status: 409, code: 'INVALID_TRANSITION' });
    expect(updateError.details).toMatchObject({ status: 'submitted', version: subState.before.version, deleted: false });
    expect([...updateError.details.allowedFrom].sort()).toEqual(['draft', 'returned']);
    expectUnchanged(h, submitted.id, subState.before, subState.storeRev);
  });

  // @spec EVAL-CHECK-004
  it('lets the assigned QAS save a draft that has no SLA attempt open', async () => {
    const h = await start();
    const { id } = await driveTo(h, prepared.fixture, 'draft_no_encounter');
    expect(h.evaluation(id).slaAttempts).toEqual([]);

    const res = await h.act('qas', id, 'update', { content: { overallComment: 'Draft saved before the encounter time is known.' } });

    expectActionEnvelope(res, { status: 200, primary: { id, version: 2 } });
    expect(h.evaluation(id).content.overallComment).toBe('Draft saved before the encounter time is known.');
  });
});

describe('business validation sub-order', () => {
  // @spec EVAL-CHECK-002, EVAL-ERR-003, EVAL-ERR-004, EVAL-ERR-006, EVAL-ERR-001, EVAL-CHECK-021, EVAL-CHECK-020, EVAL-CHECK-023, EVAL-API-012
  it('prefers BREACH_DOCUMENTATION_REQUIRED, then DEFAULT_OWNER_INELIGIBLE, then VALIDATION_FAILED, each listing every failing path', async () => {
    const h = await start();
    const { id } = await driveTo(h, prepared.fixture, 'submitted');
    const review = await makeOverdue(h, id);
    await h.deactivateUser('qas');
    const { before, storeRev } = snapshot(h, id);

    // The 10-character reason minimum is a body schema rule (EVAL-REC-023; data-platform design, Decisions:
    // multiline text in schemas), answered at check-order step 7 before any business check, so the
    // business-validation paths below come from an unknown return reason code (MDATA's list, step 13).
    // Overdue, default owner inactive, an unknown return reason code: the breach code wins.
    const first = await h.act('qaLead', id, 'returnForRework', {
      reason: TEN_CHARS,
      returnReasonCodes: [{ code: 'rating_too_low', target: null }, { code: 'not_a_reason_code', target: null }],
    });
    const breachError = expectErrorEnvelope(first, { status: 422, code: 'BREACH_DOCUMENTATION_REQUIRED' });
    const breachPaths = Object.keys(breachError.fields);
    expect(breachPaths.some((p) => p === 'breach' || p.startsWith('breach.'))).toBe(true);
    expect(breachPaths).toEqual(expect.arrayContaining(['returnReasonCodes.1.code']));
    expect(breachError.details).toMatchObject({
      attemptId: review.id,
      stageType: 'qa_lead_review',
      deadlineIso: review.deadlineIso,
      breachedAtIso: review.deadlineIso,
      defaultOwnerUserId: ACC.qas.id,
    });
    expect(breachError.details.categories).toEqual(categoriesOf(h));
    expect(breachError.details.categories.map((c) => [c.label, c.order, c.kind])).toEqual([
      ['Workload', 1, 'standard'],
      ['Awaiting information', 2, 'standard'],
      ['System issue', 3, 'standard'],
      ['Other', 4, 'other'],
    ]);
    expectUnchanged(h, id, before, storeRev);

    // A breach explanation under 10 characters is a breach path in the same response.
    const shortBreach = await h.act('qaLead', id, 'returnForRework', {
      reason: TEN_CHARS,
      returnReasonCodes: [{ code: 'rating_too_low', target: null }, { code: 'not_a_reason_code', target: null }],
      breach: { ...h.breach(), explanation: 'late' },
    });
    const shortBreachError = expectErrorEnvelope(shortBreach, { status: 422, code: 'BREACH_DOCUMENTATION_REQUIRED' });
    expect(Object.keys(shortBreachError.fields)).toEqual(expect.arrayContaining(['breach.explanation', 'returnReasonCodes.1.code']));
    expectUnchanged(h, id, before, storeRev);

    // Valid breach documentation: the ineligible default owner wins next.
    const second = await h.act('qaLead', id, 'returnForRework', {
      reason: TEN_CHARS,
      returnReasonCodes: [{ code: 'rating_too_low', target: null }, { code: 'not_a_reason_code', target: null }],
      breach: h.breach(),
    });
    const ownerError = expectErrorEnvelope(second, { status: 422, code: 'DEFAULT_OWNER_INELIGIBLE' });
    expect(ownerError.details).toMatchObject({ stageType: 'qas_rework', defaultOwnerUserId: ACC.qas.id, reason: 'user_inactive' });
    expect(Object.keys(ownerError.fields)).toContain('returnReasonCodes.1.code');
    expectUnchanged(h, id, before, storeRev);

    // An eligible next owner: only the short reason fails.
    const third = await h.act('qaLead', id, 'returnForRework', {
      reason: SHORT,
      returnReasonCodes: RETURN_CODES.map((c) => ({ ...c })),
      breach: h.breach(),
      nextStageOwnerUserId: ACC.qas2.id,
    });
    expectErrorEnvelope(third, { status: 422, code: 'VALIDATION_FAILED', fields: ['reason'] });
    expectUnchanged(h, id, before, storeRev);

    // An ineligible next owner (an Operational Personnel user) is a VALIDATION_FAILED path too.
    const ineligible = await h.act('qaLead', id, 'returnForRework', {
      reason: TEN_CHARS,
      returnReasonCodes: RETURN_CODES.map((c) => ({ ...c })),
      breach: h.breach(),
      nextStageOwnerUserId: ACC.opsPersonnel.id,
    });
    expectErrorEnvelope(ineligible, { status: 422, code: 'VALIDATION_FAILED', fields: ['nextStageOwnerUserId'] });
    expectUnchanged(h, id, before, storeRev);

    // Exactly 10 characters after trimming is enough; the named next owner becomes assignedQasUserId.
    const ok = await h.act('qaLead', id, 'returnForRework', {
      reason: TEN_CHARS,
      returnReasonCodes: RETURN_CODES.map((c) => ({ ...c })),
      breach: h.breach(),
      nextStageOwnerUserId: ACC.qas2.id,
    });
    expectActionEnvelope(ok, { status: 200, primary: { id, version: before.version + 1 } });
    const stored = h.evaluation(id);
    expect(stored).toMatchObject({ status: 'returned', qasUserId: ACC.qas.id, assignedQasUserId: ACC.qas2.id });
    expect(stored.reworkHistory.at(-1)).toMatchObject({ kind: 'returned', returnReason: 'Recheck L2' });
    const rework = h.openAttemptOf(id);
    expect(rework.stageType).toBe('qas_rework');
    expect(currentOwnerOf(rework)).toMatchObject({ ownerKind: 'user', ownerUserId: ACC.qas2.id });
    expect(stored.slaAttempts.find((a) => a.id === review.id)).toMatchObject({ outcome: 'noncompliant', breachedAtIso: review.deadlineIso });
  });

  // @spec EVAL-ERR-003, EVAL-ERR-004
  it('requires breach documentation to complete an overdue qas_submission and to withdraw one by deleting the draft', async () => {
    const h = await start();
    const toSubmit = await driveTo(h, prepared.fixture, 'draft');
    const toDelete = await driveTo(h, prepared.fixture, 'draft');
    const submission = h.openAttemptOf(toSubmit.id);
    const withdrawn = h.openAttemptOf(toDelete.id);
    await makeOverdue(h, toDelete.id);
    expect(Date.parse(h.clock.nowIso())).toBeGreaterThan(Date.parse(submission.deadlineIso));
    const configRevision = await h.configRevision('HAVEN', 'qas');

    const submitState = snapshot(h, toSubmit.id);
    const submit = await h.act('qas', toSubmit.id, 'submit', { configRevision });
    const submitError = expectErrorEnvelope(submit, { status: 422, code: 'BREACH_DOCUMENTATION_REQUIRED' });
    expect(submitError.details).toMatchObject({ attemptId: submission.id, stageType: 'qas_submission', deadlineIso: submission.deadlineIso });
    expectUnchanged(h, toSubmit.id, submitState.before, submitState.storeRev);

    const deleteState = snapshot(h, toDelete.id);
    const del = await h.act('qas', toDelete.id, 'deleteDraft', {});
    const deleteError = expectErrorEnvelope(del, { status: 422, code: 'BREACH_DOCUMENTATION_REQUIRED' });
    expect(deleteError.details).toMatchObject({ attemptId: withdrawn.id, stageType: 'qas_submission', deadlineIso: withdrawn.deadlineIso });
    expectUnchanged(h, toDelete.id, deleteState.before, deleteState.storeRev);

    const deleted = await h.act('qas', toDelete.id, 'deleteDraft', { breach: h.breach() });
    expectActionEnvelope(deleted, { status: 200, primary: { id: toDelete.id } });
    expect(h.evaluation(toDelete.id).slaAttempts.find((a) => a.id === withdrawn.id)).toMatchObject({ outcome: 'noncompliant' });
  });

  // @spec EVAL-CHECK-020, SLA-OWNER-033, EVAL-CHECK-023
  it('refuses nextStageOwnerUserId on a restore sent by the QAS, and lets an Administrator restore for a named QAS', async () => {
    const h = await start();
    const { id } = await driveTo(h, prepared.fixture, 'draft');
    h.advance(MINUTE_MS);
    expectOk200(await h.act('qas', id, 'deleteDraft', {}));
    const { before, storeRev } = snapshot(h, id);

    const fromQas = await h.act('qas', id, 'restoreDraft', { nextStageOwnerUserId: ACC.qas2.id });
    expectErrorEnvelope(fromQas, { status: 422, code: 'VALIDATION_FAILED', fields: ['nextStageOwnerUserId'] });
    expectUnchanged(h, id, before, storeRev);

    const fromAdmin = await h.act('admin', id, 'restoreDraft', { nextStageOwnerUserId: ACC.qas2.id });
    expectActionEnvelope(fromAdmin, { status: 200, primary: { id, version: before.version + 1 } });
    const stored = h.evaluation(id);
    expect(stored).toMatchObject({ deleted: null, qasUserId: ACC.qas.id, assignedQasUserId: ACC.qas2.id });
    expect(currentOwnerOf(h.openAttemptOf(id))).toMatchObject({ ownerKind: 'user', ownerUserId: ACC.qas2.id });
  });

  // @spec EVAL-CHECK-020, EVAL-CHECK-023
  it('sets the assignee of the stage an action opens for a named next owner, as reassignSlaOwner does', async () => {
    const h = await start();
    // returnCoaching to ops2: assignedOpsUserId moves and ops2 is appended to opsAssigneeUserIds.
    const coaching = await driveTo(h, prepared.fixture, 'coaching_delivered');
    h.advance(MINUTE_MS);
    const returned = await h.act('qaLead', coaching.id, 'returnCoaching', { reason: TEXTS.coachingReturnReason, nextStageOwnerUserId: ACC.ops2.id });
    expectActionEnvelope(returned, { status: 200, primary: { id: coaching.id } });
    expect(h.evaluation(coaching.id)).toMatchObject({
      status: 'assigned_ops',
      assignedOpsUserId: ACC.ops2.id,
      opsAssigneeUserIds: [ACC.opsPersonnel.id, ACC.ops2.id],
    });
    const opsAttempt = h.openAttemptOf(coaching.id);
    expect(opsAttempt.stageType).toBe('ops_coaching');
    expect(currentOwnerOf(opsAttempt)).toMatchObject({ ownerKind: 'user', ownerUserId: ACC.ops2.id });

    // adminReopen to QAS Rework for qas2: assignedQasUserId moves.
    const closed = await driveTo(h, prepared.fixture, 'closed_not_escalated');
    h.advance(MINUTE_MS);
    const reopened = await h.act('admin', closed.id, 'adminReopen', {
      destination: 'qas_rework',
      reason: TEXTS.reopenReason,
      nextStageOwnerUserId: ACC.qas2.id,
    });
    expectActionEnvelope(reopened, { status: 200, primary: { id: closed.id } });
    expect(h.evaluation(closed.id)).toMatchObject({ status: 'returned', qasUserId: ACC.qas.id, assignedQasUserId: ACC.qas2.id });
    expect(currentOwnerOf(h.openAttemptOf(closed.id))).toMatchObject({ ownerKind: 'user', ownerUserId: ACC.qas2.id });
  });
});

describe('Operational Personnel eligibility', () => {
  // @spec EVAL-IFACE-006, EVAL-ERR-001
  it('accepts as assignee only an active ops_personnel user whose programs include the evaluation program, read from the user directory', async () => {
    const h = await start();
    const { id } = await driveTo(h, prepared.fixture, 'submitted');
    await h.deactivateUser('ops2');
    const { before, storeRev } = snapshot(h, id);

    for (const candidate of [ACC.ops2.id, ACC.opsLead.id, ACC.qas2.id, ACC.outsider.id, 'USR-00000000000000000000000000']) {
      const res = await h.act('qaLead', id, 'assignToOperations', { assignedOpsUserId: candidate, instructions: TEXTS.instructions });
      expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['assignedOpsUserId'] });
    }
    expectUnchanged(h, id, before, storeRev);

    const ok = await h.act('qaLead', id, 'assignToOperations', { assignedOpsUserId: ACC.opsPersonnel.id, instructions: TEXTS.instructions });
    expectActionEnvelope(ok, { status: 200, primary: { id, version: before.version + 1 } });
    expect(h.evaluation(id)).toMatchObject({ status: 'assigned_ops', assignedOpsUserId: ACC.opsPersonnel.id, opsAssigneeUserIds: [ACC.opsPersonnel.id] });
  });
});

function expectOk200(res) {
  expect(res.status, res.text).toBe(200);
  return res.body.data;
}

describe('the Actor inside the writer', () => {
  // @spec EVAL-CHECK-001
  it('answers 401 UNAUTHENTICATED with reason deactivated when the user became inactive while the request waited', async () => {
    const h = await start();
    const { id } = await driveTo(h, prepared.fixture, 'draft');
    const client = await h.as('qas');
    const stored = h.evaluation(id);

    let open;
    const gate = new Promise((resolve) => {
      open = resolve;
    });
    let started = false;
    const hold = h.repo.transact(async (tx) => {
      started = true;
      await gate;
      const user = await tx.get('users', ACC.qas.id);
      await tx.update('users', ACC.qas.id, {
        ...structuredClone(user),
        status: 'inactive',
        deactivation: { atIso: h.clock.nowIso(), byUserId: ACC.admin.id, reason: 'Moved to another team.' },
      });
      await tx.appendAudit({ action: 'user.updated', entityType: 'user', entityId: ACC.qas.id, programCode: null, details: {} });
    }, PIPELINE_SYSTEM_TX);
    const until = Date.now() + 2000;
    while (!started) {
      if (Date.now() > until) throw new Error('The test could not acquire the writer.');
      await sleep(5);
    }

    const pending = client.action('evaluations', id, 'update', { baseVersion: stored.version, content: { overallComment: 'Saved while being deactivated.' } });
    await sleep(QUEUE_SETTLE_MS);
    open();
    await hold;
    const res = await pending;

    expectErrorEnvelope(res, { status: 401, code: 'UNAUTHENTICATED', details: { reason: 'deactivated' } });
    expect(h.repo.get('users', ACC.qas.id).status).toBe('inactive');
    expect(h.evaluation(id)).toEqual(stored);
    expect(h.auditEventsFor(id).filter((e) => e.action === 'evaluation.draft_saved')).toEqual([]);
  });
});

describe('endpoint shape', () => {
  // @spec EVAL-API-004
  it('takes every non-bulk action at /api/evaluations/:id/actions/<actionName> with Idempotency-Key and baseVersion', async () => {
    const h = await start();
    const { id } = await driveTo(h, prepared.fixture, 'draft');
    const client = await h.as('qas');
    const { before, storeRev } = snapshot(h, id);

    const noKey = await client.action('evaluations', id, 'update', { baseVersion: before.version, content: {} }, { idempotencyKey: null });
    expectErrorEnvelope(noKey, { status: 422, code: 'VALIDATION_FAILED', fields: ['header.Idempotency-Key'] });

    const noBase = await client.action('evaluations', id, 'update', { content: { overallComment: 'A save without a base version.' } });
    const noBaseError = expectErrorEnvelope(noBase, { status: 422, code: 'VALIDATION_FAILED' });
    expect(Object.keys(noBaseError.fields)).toContain('baseVersion');
    expectUnchanged(h, id, before, storeRev);

    const ok = await client.post(`/api/evaluations/${encodeURIComponent(id)}/actions/update`, {
      baseVersion: before.version,
      content: { overallComment: 'Saved through the action endpoint.' },
    });
    expectActionEnvelope(ok, { status: 200, primary: { id, version: before.version + 1 } });
    expect(h.evaluation(id).content.overallComment).toBe('Saved through the action endpoint.');
  });
});

// The source statuses of each action (EVAL-STATE-018) and the actor who
// passes visibility, permission and responsibility for it wherever the
// check order lets a request reach the status precondition.
const SOURCES = Object.freeze({
  update: ['draft', 'returned'],
  submit: ['draft', 'returned'],
  closeNotEscalated: ['submitted'],
  returnForRework: ['submitted'],
  assignToOperations: ['submitted'],
  saveCoachingDraft: ['assigned_ops'],
  submitCoaching: ['assigned_ops'],
  returnCoaching: ['coaching_delivered'],
  acceptCoaching: ['coaching_delivered'],
  adminReopen: ['assigned_ops', 'coaching_delivered', 'closed'],
  correctEncounter: ['submitted', 'assigned_ops', 'coaching_delivered', 'closed'],
  correctCareNavigator: ['submitted', 'assigned_ops', 'coaching_delivered', 'closed'],
  deleteDraft: ['draft'],
  restoreDraft: [],
});

const ACTOR_OF = Object.freeze({
  update: 'qas',
  submit: 'qas',
  closeNotEscalated: 'qaLead',
  returnForRework: 'qaLead',
  assignToOperations: 'qaLead',
  saveCoachingDraft: 'opsPersonnel',
  submitCoaching: 'opsPersonnel',
  returnCoaching: 'qaLead',
  acceptCoaching: 'qaLead',
  adminReopen: 'admin',
  correctEncounter: 'qaLead',
  correctCareNavigator: 'qaLead',
  deleteDraft: 'qas',
  restoreDraft: 'qas',
});

const STATUSES = Object.freeze(['draft', 'submitted', 'returned', 'assigned_ops', 'coaching_delivered', 'closed']);

/**
 * What a coaching action by the Operational Personnel user meets before the
 * status precondition: a draft, submitted or returned evaluation is not
 * visible to them (404), and the closed evaluation whose accepted coaching
 * they submitted is visible but assignedOpsUserId is null (403
 * NOT_CURRENT_OWNER). Every other pairing reaches the status precondition.
 */
function expectedFor(action, status) {
  if (action === 'saveCoachingDraft' || action === 'submitCoaching') {
    if (['draft', 'submitted', 'returned'].includes(status)) return { status: 404, code: 'NOT_FOUND' };
    if (status === 'closed') return { status: 403, code: 'NOT_CURRENT_OWNER' };
  }
  return { status: 409, code: 'INVALID_TRANSITION' };
}

describe('status preconditions (EVAL-STATE-018)', () => {
  // @spec EVAL-STATE-018, EVAL-ERR-008, EVAL-CHECK-002
  it('refuses every action from every status outside its source statuses, changing nothing', async () => {
    const h = await start();
    const f = prepared.fixture;
    const records = {
      draft: (await driveTo(h, f, 'draft')).id,
      submitted: (await driveTo(h, f, 'submitted')).id,
      returned: (await driveTo(h, f, 'returned')).id,
      assigned_ops: (await driveTo(h, f, 'assigned_ops')).id,
      coaching_delivered: (await driveTo(h, f, 'coaching_delivered')).id,
      closed: (await driveTo(h, f, 'closed_coaching_accepted')).id,
    };
    const configRevision = await h.configRevision('HAVEN', 'qas');
    const inputs = {
      update: { content: { overallComment: 'Probe save from the wrong status.' } },
      submit: { configRevision },
      closeNotEscalated: { comment: TEXTS.closeComment },
      returnForRework: { reason: TEXTS.returnReason, returnReasonCodes: RETURN_CODES.map((c) => ({ ...c })) },
      assignToOperations: { assignedOpsUserId: ACC.opsPersonnel.id, instructions: TEXTS.instructions },
      saveCoachingDraft: { notes: COACHING_FIELDS.notes },
      submitCoaching: structuredClone(COACHING_FIELDS),
      returnCoaching: { reason: TEXTS.coachingReturnReason },
      acceptCoaching: { comment: TEXTS.acceptComment },
      adminReopen: { destination: 'qa_lead_review', reason: TEXTS.reopenReason },
      correctEncounter: { encounterLocal: '2026-10-02T10:30', reason: TEXTS.correctionReason },
      correctCareNavigator: { careNavigatorId: f.careNavigators.blake.id, reason: TEXTS.correctionReason },
      deleteDraft: {},
      restoreDraft: {},
    };
    const before = Object.fromEntries(Object.entries(records).map(([status, id]) => [status, structuredClone(h.evaluation(id))]));
    const storeRev = h.storeRev();
    expect(Object.fromEntries(Object.entries(before).map(([status, record]) => [status, record.status]))).toEqual({
      draft: 'draft',
      submitted: 'submitted',
      returned: 'returned',
      assigned_ops: 'assigned_ops',
      coaching_delivered: 'coaching_delivered',
      closed: 'closed',
    });

    const outcomes = [];
    for (const [action, sources] of Object.entries(SOURCES)) {
      for (const status of STATUSES) {
        if (sources.includes(status)) continue;
        const id = records[status];
        const res = await h.act(ACTOR_OF[action], id, action, structuredClone(inputs[action]));
        const expected = expectedFor(action, status);
        outcomes.push({ action, status, got: [res.status, res.body?.error?.code], want: [expected.status, expected.code] });
        const error = expectErrorEnvelope(res, expected);
        if (expected.code === 'INVALID_TRANSITION') {
          expect(error.details).toMatchObject({ status, version: before[status].version, deleted: false });
          if (action !== 'restoreDraft') expect([...error.details.allowedFrom].sort()).toEqual([...sources].sort());
        }
        if (expected.code === 'NOT_CURRENT_OWNER') expect(error.details.action).toBe(`evaluations.${action}`);
      }
    }
    expect(outcomes.filter((o) => o.got[0] !== o.want[0] || o.got[1] !== o.want[1])).toEqual([]);
    // Every pairing outside the source statuses was sent: 14 actions on 6 statuses, minus the 23 source pairings.
    expect(outcomes).toHaveLength(14 * 6 - 23);
    // No refused request committed anything.
    for (const [status, id] of Object.entries(records)) expect(h.evaluation(id)).toEqual(before[status]);
    expect(h.storeRev()).toBe(storeRev);

    // Bulk items follow the single-action status rules (the bulk request itself stores its idempotency record).
    const assign = await h.bulk('qaLead', 'bulkAssignToOperations', {
      items: ['draft', 'returned', 'assigned_ops', 'coaching_delivered', 'closed'].map((s) => ({ id: records[s], baseVersion: before[s].version })),
      assignedOpsUserId: ACC.opsPersonnel.id,
    });
    expect(assign.status, assign.text).toBe(200);
    expect(assign.body.data.results.map((r) => [r.id, r.outcome, r.error?.code])).toEqual(
      ['draft', 'returned', 'assigned_ops', 'coaching_delivered', 'closed'].map((s) => [records[s], 'failed', 'INVALID_TRANSITION']),
    );
    const accept = await h.bulk('qaLead', 'bulkAcceptCoaching', {
      items: ['draft', 'submitted', 'returned', 'assigned_ops', 'closed'].map((s) => ({ id: records[s], baseVersion: before[s].version })),
    });
    expect(accept.status, accept.text).toBe(200);
    expect(accept.body.data.results.map((r) => [r.id, r.outcome, r.error?.code])).toEqual(
      ['draft', 'submitted', 'returned', 'assigned_ops', 'closed'].map((s) => [records[s], 'failed', 'INVALID_TRANSITION']),
    );

    for (const [status, id] of Object.entries(records)) expect(h.evaluation(id)).toEqual(before[status]);
  }, 60000);
});

describe('the responsibility step and the current owner of the stage', () => {
  // @spec SLA-OWNER-030, SLA-OWNER-025
  it('answers 403 NOT_CURRENT_OWNER, not BREACH_DOCUMENTATION_REQUIRED, to a non-owner closing an overdue stage', async () => {
    const h = await start();
    const { id } = await driveTo(h, prepared.fixture, 'returned', { nextQasKey: 'qas2' });
    const rework = await makeOverdue(h, id);
    expect(rework.stageType).toBe('qas_rework');
    expect(currentOwnerOf(rework)).toMatchObject({ ownerKind: 'user', ownerUserId: ACC.qas2.id });
    await h.as('qas2');
    const { before, storeRev } = snapshot(h, id);

    // The authoring QAS still sees the evaluation, sends no breach documentation and does not own the attempt.
    const author = await h.act('qas', id, 'submit', {});
    expectErrorEnvelope(author, { status: 403, code: 'NOT_CURRENT_OWNER', details: { action: 'evaluations.submit' } });
    expectUnchanged(h, id, before, storeRev);

    // The owner without breach documentation meets the breach requirement instead.
    const owner = await h.act('qas2', id, 'submit', {});
    expectErrorEnvelope(owner, { status: 422, code: 'BREACH_DOCUMENTATION_REQUIRED' });
    expectUnchanged(h, id, before, storeRev);
  });

  // @spec SLA-OWNER-031
  it('passes the responsibility step for acceptCoaching on an assigned_ops evaluation and answers 409 INVALID_TRANSITION', async () => {
    const h = await start();
    const { id } = await driveTo(h, prepared.fixture, 'assigned_ops');
    expect(h.openAttemptOf(id).stageType).toBe('ops_coaching');
    const { before, storeRev } = snapshot(h, id);

    const res = await h.act('qaLead', id, 'acceptCoaching', { comment: TEXTS.acceptComment });

    const error = expectErrorEnvelope(res, { status: 409, code: 'INVALID_TRANSITION' });
    expect(error.details).toMatchObject({ status: 'assigned_ops', version: before.version, deleted: false });
    expectUnchanged(h, id, before, storeRev);
  });

  // @spec SLA-OWNER-032
  it('treats assignedQasUserId as responsible for a submit with no QAS-stage attempt open, and the creating QAS for a create with submit', async () => {
    const h = await start();
    const { id } = await driveTo(h, prepared.fixture, 'draft_no_encounter');
    expect(h.evaluation(id).slaAttempts).toEqual([]);
    const configRevision = await h.configRevision('HAVEN', 'qas');
    await h.as('qas2');
    const { before, storeRev } = snapshot(h, id);

    // The assigned QAS passes responsibility; the submission rules then refuse the missing encounter.
    const assigned = await h.act('qas', id, 'submit', { configRevision });
    const error = expectErrorEnvelope(assigned, { status: 422, code: 'VALIDATION_FAILED' });
    expect(Object.keys(error.fields)).toContain('content.encounterLocal');
    // Another QAS of the program cannot see the draft at all: visibility answers before responsibility.
    const other = await h.act('qas2', id, 'submit', { configRevision });
    expectErrorEnvelope(other, { status: 404, code: 'NOT_FOUND' });
    expectUnchanged(h, id, before, storeRev);

    // A create with submit: true is the creating QAS's own work.
    const created = await driveTo(h, prepared.fixture, 'submitted', { authorKey: 'qas2' });
    expect(h.evaluation(created.id)).toMatchObject({ status: 'submitted', qasUserId: ACC.qas2.id, assignedQasUserId: ACC.qas2.id });
    expect(created.record.slaAttempts[0]).toMatchObject({ stageType: 'qas_submission', closedByUserId: ACC.qas2.id });
  });
});

describe('the check-order steps before visibility', () => {
  // @spec EVAL-CHECK-002
  it('answers a body-schema failure with 422 before the visibility check, and a reused key with a changed body by its idempotency answer before the schema', async () => {
    const h = await start();
    const { id } = await driveTo(h, prepared.fixture, 'submitted');
    const { before, storeRev } = snapshot(h, id);

    // The outsider cannot see the HAVEN evaluation, but the unknown key fails at the body schema first.
    const invalid = await h.act('outsider', id, 'closeNotEscalated', { comment: TEXTS.closeComment, unknownKey: true });
    const invalidError = expectErrorEnvelope(invalid, { status: 422, code: 'VALIDATION_FAILED' });
    expect(Object.keys(invalidError.fields)).toContain('unknownKey');
    expectErrorEnvelope(await h.act('outsider', id, 'closeNotEscalated', { comment: TEXTS.closeComment }), { status: 404, code: 'NOT_FOUND' });
    expectUnchanged(h, id, before, storeRev);

    // A key already used with another body: the idempotency answer comes before the body schema.
    const key = randomUUID();
    const first = await h.act('qaLead', id, 'closeNotEscalated', { comment: TEXTS.closeComment }, { idempotencyKey: key });
    expectActionEnvelope(first, { status: 200, primary: { id } });
    const closed = snapshot(h, id);
    const reused = await h.act('qaLead', id, 'closeNotEscalated', { comment: TEXTS.closeComment, unknownKey: true }, { idempotencyKey: key });
    expectErrorEnvelope(reused, { status: 409, code: 'IDEMPOTENCY_CONFLICT' });
    expectUnchanged(h, id, closed.before, closed.storeRev);
  }, 60000);
});

describe('the 10-character reason minimum on every reason input', () => {
  const NINE = '  Too short  ';

  // @spec EVAL-CHECK-021, EVAL-REC-023, EVAL-API-012
  it('refuses each reason input of 9 characters after trimming on its own path', async () => {
    const h = await start();
    const f = prepared.fixture;
    const { id } = await driveTo(h, f, 'submitted');
    const { before, storeRev } = snapshot(h, id);
    const cases = [
      ['qaLead', 'returnForRework', { reason: NINE, returnReasonCodes: RETURN_CODES.map((c) => ({ ...c })) }, 'reason'],
      ['qaLead', 'returnCoaching', { reason: NINE }, 'reason'],
      ['admin', 'adminReopen', { destination: 'qa_lead_review', reason: NINE }, 'reason'],
      ['qaLead', 'correctEncounter', { encounterLocal: '2026-10-02T10:30', reason: NINE }, 'reason'],
      ['qaLead', 'correctCareNavigator', { careNavigatorId: f.careNavigators.blake.id, reason: NINE }, 'reason'],
      ['admin', 'deleteDraft', { reason: NINE }, 'reason'],
      ['qas', 'submit', { duplicateAcknowledgement: { matchedEvaluationIds: [], reason: NINE } }, 'duplicateAcknowledgement.reason'],
    ];
    for (const [key, action, inputs, path] of cases) {
      const res = await h.act(key, id, action, inputs);
      const error = expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED' });
      expect(Object.keys(error.fields), action).toContain(path);
      expectUnchanged(h, id, before, storeRev);
    }
  }, 60000);

  // @spec EVAL-CHECK-021
  it('accepts each reason input of exactly 10 characters after trimming', async () => {
    const h = await start();
    const f = prepared.fixture;
    const delivered = await driveTo(h, f, 'coaching_delivered');
    const closed = await driveTo(h, f, 'closed_not_escalated');
    const toCorrect = await driveTo(h, f, 'submitted');
    const draft = await driveTo(h, f, 'draft');
    const content = havenContent(f);
    const matched = await driveTo(h, f, 'submitted', { content });
    const duplicate = await driveTo(h, f, 'draft', { content: { ...content } });
    const configRevision = await h.configRevision('HAVEN', 'qas');
    const accepted = async (key, id, action, inputs) => {
      h.advance(MINUTE_MS);
      expectActionEnvelope(await h.act(key, id, action, inputs), { status: 200, primary: { id } });
    };

    await accepted('qaLead', delivered.id, 'returnCoaching', { reason: TEN_CHARS });
    expect(h.evaluation(delivered.id).coachingHistory.at(-1).endedReason).toBe('Recheck L2');
    await accepted('admin', closed.id, 'adminReopen', { destination: 'qa_lead_review', reason: TEN_CHARS });
    await accepted('qaLead', toCorrect.id, 'correctEncounter', { encounterLocal: '2026-10-02T10:30', reason: TEN_CHARS });
    await accepted('qaLead', toCorrect.id, 'correctCareNavigator', { careNavigatorId: f.careNavigators.blake.id, reason: TEN_CHARS });
    await accepted('admin', draft.id, 'deleteDraft', { reason: TEN_CHARS });
    await accepted('qas', duplicate.id, 'submit', {
      configRevision,
      duplicateAcknowledgement: { matchedEvaluationIds: [matched.id], reason: TEN_CHARS },
    });
    expect(h.evaluation(duplicate.id).duplicateAcknowledgements.at(-1).reason).toBe('Recheck L2');
  }, 60000);
});

describe('breach documentation on every attempt-closing action', () => {
  // @spec EVAL-ERR-003, EVAL-ERR-004
  it('answers 422 BREACH_DOCUMENTATION_REQUIRED to each action that would close or withdraw an overdue attempt, ahead of VALIDATION_FAILED', async () => {
    const h = await start();
    const f = prepared.fixture;
    const cases = [
      ['submitted', 'qaLead', 'closeNotEscalated', { comment: TEXTS.closeComment }, null],
      ['submitted', 'qaLead', 'assignToOperations', { assignedOpsUserId: ACC.opsPersonnel.id, instructions: TEXTS.instructions }, null],
      // An ineligible assignee is a VALIDATION_FAILED path: the breach code wins and lists it.
      ['submitted', 'qaLead', 'assignToOperations', { assignedOpsUserId: ACC.qas.id, instructions: TEXTS.instructions }, 'assignedOpsUserId'],
      ['assigned_ops', 'opsPersonnel', 'submitCoaching', COACHING_FIELDS, null],
      ['coaching_delivered', 'qaLead', 'returnCoaching', { reason: TEXTS.coachingReturnReason }, null],
      ['coaching_delivered', 'qaLead', 'acceptCoaching', { comment: TEXTS.acceptComment }, null],
      ['assigned_ops', 'admin', 'adminReopen', { destination: 'qa_lead_review', reason: TEXTS.reopenReason }, null],
    ];
    const built = [];
    for (const [state] of cases) built.push(await driveTo(h, f, state));
    // Two weeks on: every open attempt is past its deadline.
    await h.jumpTo('2026-10-20T14:00:00.000Z');

    for (const [index, [, key, action, inputs, otherPath]] of cases.entries()) {
      const { id } = built[index];
      const attempt = h.openAttemptOf(id);
      const { before, storeRev } = snapshot(h, id);

      const res = await h.act(key, id, action, structuredClone(inputs));

      const error = expectErrorEnvelope(res, { status: 422, code: 'BREACH_DOCUMENTATION_REQUIRED' });
      expect(error.details, action).toMatchObject({ attemptId: attempt.id, stageType: attempt.stageType, deadlineIso: attempt.deadlineIso, breachedAtIso: attempt.deadlineIso });
      expect(error.details.categories).toEqual(categoriesOf(h));
      const paths = Object.keys(error.fields);
      expect(paths.some((p) => p === 'breach' || p.startsWith('breach.')), action).toBe(true);
      if (otherPath) expect(paths).toContain(otherPath);
      expectUnchanged(h, id, before, storeRev);
    }
  }, 60000);
});

describe('an ineligible default owner', () => {
  // @spec EVAL-ERR-006
  it('answers DEFAULT_OWNER_INELIGIBLE with stageType, defaultOwnerUserId and reason to returnCoaching and restoreDraft', async () => {
    const h = await start();
    const f = prepared.fixture;
    const coached = await driveTo(h, f, 'coaching_delivered', { opsKey: 'ops2' });
    const draft = await driveTo(h, f, 'draft', { authorKey: 'qas2' });
    h.advance(MINUTE_MS);
    expectActionEnvelope(await h.act('qas2', draft.id, 'deleteDraft', {}), { status: 200, primary: { id: draft.id } });
    await h.deactivateUser('ops2');
    await h.deactivateUser('qas2');

    const coachedBefore = snapshot(h, coached.id);
    const returned = await h.act('qaLead', coached.id, 'returnCoaching', { reason: TEXTS.coachingReturnReason });
    const returnError = expectErrorEnvelope(returned, { status: 422, code: 'DEFAULT_OWNER_INELIGIBLE' });
    expect(returnError.details).toMatchObject({ stageType: 'ops_coaching', defaultOwnerUserId: ACC.ops2.id, reason: 'user_inactive' });
    expectUnchanged(h, coached.id, coachedBefore.before, coachedBefore.storeRev);

    const draftBefore = snapshot(h, draft.id);
    const restored = await h.act('admin', draft.id, 'restoreDraft', {});
    const restoreError = expectErrorEnvelope(restored, { status: 422, code: 'DEFAULT_OWNER_INELIGIBLE' });
    expect(restoreError.details).toMatchObject({ stageType: 'qas_submission', defaultOwnerUserId: ACC.qas2.id, reason: 'user_inactive' });
    expectUnchanged(h, draft.id, draftBefore.before, draftBefore.storeRev);
  }, 60000);
});

describe('INVALID_TRANSITION on a soft-deleted draft', () => {
  // @spec EVAL-ERR-008
  it('reports details.deleted true with the status, version and allowedFrom', async () => {
    const h = await start();
    const { id } = await driveTo(h, prepared.fixture, 'draft');
    h.advance(MINUTE_MS);
    expectActionEnvelope(await h.act('qas', id, 'deleteDraft', {}), { status: 200, primary: { id } });
    const { before, storeRev } = snapshot(h, id);

    const res = await h.act('qas', id, 'update', { content: { overallComment: 'Saving a deleted draft.' } });

    const error = expectErrorEnvelope(res, { status: 409, code: 'INVALID_TRANSITION', details: { status: 'draft', version: before.version, deleted: true } });
    expect(Array.isArray(error.details.allowedFrom)).toBe(true);
    expectUnchanged(h, id, before, storeRev);
  }, 60000);
});

describe('field paths into a bulk request body', () => {
  // @spec EVAL-API-012
  it('reports a bad baseVersion of the third item on items.2.baseVersion', async () => {
    const h = await start();
    const f = prepared.fixture;
    const ids = [];
    for (let i = 0; i < 3; i += 1) ids.push((await driveTo(h, f, 'submitted')).id);
    const storeRev = h.storeRev();

    const res = await h.bulk('qaLead', 'bulkAssignToOperations', {
      items: [{ id: ids[0], baseVersion: h.evaluation(ids[0]).version }, { id: ids[1], baseVersion: h.evaluation(ids[1]).version }, { id: ids[2], baseVersion: 0 }],
      assignedOpsUserId: ACC.opsPersonnel.id,
    });

    const error = expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED' });
    expect(Object.keys(error.fields)).toEqual(['items.2.baseVersion']);
    expect(h.storeRev()).toBe(storeRev);
  }, 60000);
});
