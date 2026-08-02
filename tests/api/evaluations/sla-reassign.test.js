// @vitest-environment node
//
// API tests for SLA's `reassignSlaOwner` action on the evaluation endpoint
// (sub-slice 2e, area A10): the check order, the business validation paths,
// the effects on the attempt, the evaluation's assignee fields, version,
// status, audit event and notification request, the end of a replaced
// coach's read access, and the shared pure function `canReassign`.
//
// Expected behavior comes from docs/intent/sla/sla-design.md, Active Attempt
// Reassignment:
//   - `POST /api/evaluations/:id/actions/reassignSlaOwner` with
//     `Idempotency-Key` and `{ baseVersion, attemptId, newOwner: { ownerKind,
//     ownerUserId }, reason }`;
//   - checks in order: visibility (404 NOT_FOUND), baseVersion (409
//     STALE_VERSION), permission (Administrator any stage; QA Lead any stage in
//     an assigned program; Operational Lead only `ops_coaching` in an assigned
//     program; 403 FORBIDDEN with `details.action`), soft-deleted (409
//     INVALID_TRANSITION, `details.deleted: true`), open attempt (409
//     ATTEMPT_NOT_ACTIVE, `details: { attemptId, activeAttemptId }`), then
//     one 422 VALIDATION_FAILED listing every failing path of
//     `newOwner.ownerUserId`, `newOwner.ownerKind`, `newOwner` and `reason`;
//   - effects in one transaction: the current entry released at the commit
//     time, a new `OWN-` entry (requested owner, reason, assigner, flags from
//     the live state), deadlines unchanged, `assignedQasUserId` for QAS stages,
//     `assignedOpsUserId` plus `opsAssigneeUserIds` for `ops_coaching`, only
//     the attempt for QA Lead stages, the `evaluation.sla_owner_reassigned`
//     audit event with `changes` naming the prior and new owner IDs, the
//     `sla_owner_reassigned` request (Events emitted to NOTIF: occurrenceRef
//     `${attemptId}#${ownershipEntryId}`, context `{ attemptId,
//     ownershipEntryId }` naming the new entry);
//   - Operational Personnel visibility: a coach replaced by reassignment
//     loses read access to the evaluation and its attempts at that commit;
//   - `canReassign(evaluation, actor)`: true only with an open attempt and
//     a permitted actor for its stage and program;
// docs/intent/evaluation-workflow/evaluation-workflow-design.md: the status
// never changes (Lifecycle State Machine), the envelope `version` increments
// and no `evaluation.*` lifecycle event is written (Interfaces with Other
// Components); Live state (SLA design) for the flag boundaries.
//
// Registration and permission (SLA design, Where the action lives; EVAL
// design, Reassignment on the evaluation endpoint; decision E11): EVAL
// registers SLA's handler as the evaluations action reassignSlaOwner, SLA
// declares `evaluations.reassignSlaOwner` with the capability `sla.reassign`
// and no responsibility predicate, and every 403 carries
// `details.action: "evaluations.reassignSlaOwner"`, whether IAM's capability
// check (a QAS) or the handler's `canReassign` refusal (an Operational Lead
// on a QA Lead or QAS stage) answers. While no attempt is open, the
// capability alone decides the permission step and the status precondition
// answers (SLA-REASSIGN-029); the 409 tests below use the Administrator.
//
// Times: Monday 2026-10-05 11:00 New York (15:00Z) at start. A draft
// created then has qas_submission Due Soon at 15:30 (19:30Z), due Tuesday
// 11:00 (2026-10-06T15:00Z), follow-up Wednesday 11:00 (2026-10-07T15:00Z).
//
// Test data only. Vitest project 'api' (node environment).

import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { canReassign } from '../../../src/domain/sla.js';
import { capabilitiesFor } from '../../../src/domain/capabilities.js';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  A10_ACCOUNTS as ACC,
  coachingFields,
  currentEntryOf,
  DELETE_REASON,
  openAttemptIn,
  prepareA10Store,
  REASSIGN_REASON,
  RETURN_REASON,
  startA10Server,
} from '../../helpers/server/eval-sla-a10-server.js';

const OWN_ID = /^OWN-[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const SHORT_REASON = '  too short  ';
const RETURN_CODES = Object.freeze([Object.freeze({ code: 'evidence_missing', target: null })]);
const POOL_OWNER = Object.freeze({ ownerKind: 'role_pool', ownerUserId: null });

function userOwner(account) {
  return { ownerKind: 'user', ownerUserId: account.id };
}

let server;

beforeAll(async () => {
  await prepareA10Store();
}, 60_000);

beforeEach(async () => {
  server = await startA10Server();
}, 60_000);

afterEach(async () => {
  await server?.close();
  server = null;
});

/** Builds an assigned_ops evaluation (assignee Operational Personnel) at the current clock. */
async function assignedOps() {
  const submitted = await server.createSubmitted();
  await server.step('qaLead', submitted.id, 'assignToOperations', { assignedOpsUserId: ACC.opsPersonnel.id });
  return server.stored(submitted.id);
}

/** The notification requests the stub NOTIF received since a call index mark. */
function requestsSince(mark) {
  return server.notify.calls.slice(mark).flatMap((call) => call.requests);
}

describe('check order', () => {
  // @spec SLA-REASSIGN-002, SLA-REASSIGN-003
  it('answers 404 NOT_FOUND to an actor who cannot see the evaluation, before the baseVersion check', async () => {
    const submitted = await server.createSubmitted();
    const res = await server.reassign('outsider', submitted.id, { baseVersion: submitted.version + 1, newOwner: userOwner(ACC.qaLead2) });
    expectErrorEnvelope(res, { status: 404, code: 'NOT_FOUND' });
    expect(server.stored(submitted.id)).toEqual(submitted);
  }, 60_000);

  // @spec SLA-REASSIGN-002, SLA-REASSIGN-004
  it('answers 409 STALE_VERSION to a stale baseVersion, before the permission check', async () => {
    const submitted = await server.createSubmitted();
    const res = await server.reassign('opsLead', submitted.id, { baseVersion: submitted.version + 1, newOwner: userOwner(ACC.qaLead2) });
    expectErrorEnvelope(res, { status: 409, code: 'STALE_VERSION' });
    expect(server.stored(submitted.id)).toEqual(submitted);
  }, 60_000);

  // @spec SLA-REASSIGN-002, SLA-REASSIGN-007, SLA-REASSIGN-008, SLA-REASSIGN-027
  it('answers 403 FORBIDDEN with details.action evaluations.reassignSlaOwner to an Operational Lead on qa_lead_review and qas_rework, before business validation', async () => {
    const submitted = await server.createSubmitted();
    const review = await server.reassign('opsLead', submitted.id, { newOwner: userOwner(ACC.opsPersonnel), reason: SHORT_REASON });
    expectErrorEnvelope(review, { status: 403, code: 'FORBIDDEN', details: { action: 'evaluations.reassignSlaOwner' } });

    server.at('2026-10-05T11:30');
    await server.step('qaLead', submitted.id, 'returnForRework', { reason: RETURN_REASON, returnReasonCodes: RETURN_CODES });
    const rework = await server.reassign('opsLead', submitted.id, { newOwner: userOwner(ACC.qas2) });
    expectErrorEnvelope(rework, { status: 403, code: 'FORBIDDEN', details: { action: 'evaluations.reassignSlaOwner' } });
    expect(currentEntryOf(openAttemptIn(server.stored(submitted.id)))).toMatchObject({ ownerKind: 'user', ownerUserId: ACC.qas.id });
  }, 60_000);

  // @spec SLA-REASSIGN-008, SLA-REASSIGN-027
  it('answers 403 FORBIDDEN with details.action evaluations.reassignSlaOwner to a QAS, whose role holds no reassignment capability', async () => {
    const submitted = await server.createSubmitted();
    const res = await server.reassign('qas', submitted.id, { newOwner: userOwner(ACC.qaLead2) });
    expectErrorEnvelope(res, { status: 403, code: 'FORBIDDEN', details: { action: 'evaluations.reassignSlaOwner' } });
    expect(server.stored(submitted.id)).toEqual(submitted);
  }, 60_000);

  // @spec SLA-REASSIGN-002, SLA-REASSIGN-024, SLA-REASSIGN-029
  it('answers 409 INVALID_TRANSITION with details.deleted true for a soft-deleted draft, before the active attempt check and business validation', async () => {
    const draft = await server.createDraft();
    server.at('2026-10-05T11:30');
    const deleted = await server.step('admin', draft.id, 'deleteDraft', { reason: DELETE_REASON });
    const withdrawnId = deleted.record.slaAttempts[0].id;
    const res = await server.reassign('admin', draft.id, { attemptId: withdrawnId, newOwner: userOwner(ACC.opsPersonnel), reason: SHORT_REASON });
    expectErrorEnvelope(res, { status: 409, code: 'INVALID_TRANSITION', details: { deleted: true } });
    expect(server.stored(draft.id)).toEqual(deleted.record);
  }, 60_000);

  // @spec SLA-REASSIGN-002, SLA-REASSIGN-009
  it('answers 409 ATTEMPT_NOT_ACTIVE naming the open attempt when attemptId is a closed attempt, before business validation', async () => {
    const submitted = await server.createSubmitted();
    const [submission, review] = submitted.slaAttempts;
    const res = await server.reassign('admin', submitted.id, { attemptId: submission.id, newOwner: userOwner(ACC.opsPersonnel), reason: SHORT_REASON });
    expectErrorEnvelope(res, { status: 409, code: 'ATTEMPT_NOT_ACTIVE', details: { attemptId: submission.id, activeAttemptId: review.id } });
    expect(server.stored(submitted.id)).toEqual(submitted);
  }, 60_000);

  // @spec SLA-REASSIGN-009, SLA-REASSIGN-029
  it('answers 409 ATTEMPT_NOT_ACTIVE with activeAttemptId null when no attempt is open', async () => {
    const submitted = await server.createSubmitted();
    const reviewId = submitted.slaAttempts[1].id;
    server.at('2026-10-05T11:30');
    const { record } = await server.step('qaLead', submitted.id, 'closeNotEscalated', { comment: 'Meets the standard; nothing to escalate.' });
    const res = await server.reassign('admin', submitted.id, { attemptId: reviewId, newOwner: userOwner(ACC.qaLead2) });
    expectErrorEnvelope(res, { status: 409, code: 'ATTEMPT_NOT_ACTIVE', details: { attemptId: reviewId, activeAttemptId: null } });
    expect(server.stored(submitted.id)).toEqual(record);
  }, 60_000);
});

describe('business validation', () => {
  // @spec SLA-REASSIGN-002, SLA-REASSIGN-010, SLA-REASSIGN-013
  it('returns one 422 VALIDATION_FAILED listing newOwner.ownerUserId and reason together', async () => {
    const submitted = await server.createSubmitted();
    const res = await server.reassign('admin', submitted.id, { newOwner: userOwner(ACC.opsPersonnel), reason: SHORT_REASON });
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['newOwner.ownerUserId', 'reason'] });
    expect(server.stored(submitted.id)).toEqual(submitted);
  }, 60_000);

  // @spec SLA-REASSIGN-010
  it('refuses an inactive, out-of-program or wrong-role user owner on newOwner.ownerUserId', async () => {
    const ops = await assignedOps();
    for (const account of [ACC.opsInactive, ACC.opsOtherProgram, ACC.qas2]) {
      const res = await server.reassign('admin', ops.id, { newOwner: userOwner(account) });
      expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['newOwner.ownerUserId'] });
    }
    const draft = await server.createDraft();
    const outsider = await server.reassign('admin', draft.id, { newOwner: userOwner(ACC.outsider) });
    expectErrorEnvelope(outsider, { status: 422, code: 'VALIDATION_FAILED', fields: ['newOwner.ownerUserId'] });
    expect(server.stored(ops.id)).toEqual(ops);
  }, 60_000);

  // @spec SLA-REASSIGN-011
  it('refuses ownerKind role_pool for qas_submission and ops_coaching on newOwner.ownerKind', async () => {
    const draft = await server.createDraft();
    const onDraft = await server.reassign('admin', draft.id, { newOwner: POOL_OWNER });
    expectErrorEnvelope(onDraft, { status: 422, code: 'VALIDATION_FAILED', fields: ['newOwner.ownerKind'] });
    const ops = await assignedOps();
    const onOps = await server.reassign('admin', ops.id, { newOwner: POOL_OWNER });
    expectErrorEnvelope(onOps, { status: 422, code: 'VALIDATION_FAILED', fields: ['newOwner.ownerKind'] });
  }, 60_000);

  // @spec SLA-REASSIGN-012
  it('refuses the current owner as the new owner on newOwner (the pool on a pool-owned review, the same QAS on a draft)', async () => {
    const submitted = await server.createSubmitted();
    const pool = await server.reassign('qaLead', submitted.id, { newOwner: POOL_OWNER });
    expectErrorEnvelope(pool, { status: 422, code: 'VALIDATION_FAILED', fields: ['newOwner'] });
    const draft = await server.createDraft();
    const same = await server.reassign('admin', draft.id, { newOwner: userOwner(ACC.qas) });
    expectErrorEnvelope(same, { status: 422, code: 'VALIDATION_FAILED', fields: ['newOwner'] });
  }, 60_000);

  // @spec SLA-REASSIGN-013
  it('refuses a reason of 9 characters after trimming on reason and accepts one of exactly 10', async () => {
    const draft = await server.createDraft();
    const short = await server.reassign('admin', draft.id, { newOwner: userOwner(ACC.qas2), reason: '  123456789  ' });
    expectErrorEnvelope(short, { status: 422, code: 'VALIDATION_FAILED', fields: ['reason'] });
    const ok = await server.reassign('admin', draft.id, { newOwner: userOwner(ACC.qas2), reason: '  1234567890  ' });
    expect(ok.status, ok.text).toBe(200);
  }, 60_000);
});

describe('effects', () => {
  // @spec SLA-REASSIGN-028, SLA-EVENT-005, SLA-REASSIGN-001, SLA-REASSIGN-005, SLA-REASSIGN-014, SLA-REASSIGN-016, SLA-REASSIGN-017, SLA-REASSIGN-020, SLA-REASSIGN-021, EVAL-API-013, EVAL-IFACE-002, EVAL-IFACE-008, EVAL-STATE-017, EVAL-REC-008, EVAL-REWORK-007, SLA-EVENT-010
  it('an Administrator moves a qas_submission attempt to another QAS: released and new entries, deadlines kept, assignedQasUserId, version + 1, status kept, one audit event, one request', async () => {
    const draft = await server.createDraft();
    const attempt = draft.slaAttempts[0];
    const first = attempt.ownershipHistory[0];
    server.at('2026-10-05T12:00');
    // Sign in first: the first sign-in writes its own audit event.
    await server.clientFor('admin');
    const auditBefore = server.repo.list('auditEvents', {}).length;
    const mark = server.notify.calls.length;

    const res = await server.reassign('admin', draft.id, { newOwner: userOwner(ACC.qas2) });
    const body = expectActionEnvelope(res, { status: 200, primary: { id: draft.id, version: draft.version + 1 } });

    const record = server.stored(draft.id);
    expect(record.version).toBe(draft.version + 1);
    expect(record.status).toBe('draft');
    expect(record.assignedQasUserId).toBe(ACC.qas2.id);
    expect(record.qasUserId).toBe(ACC.qas.id);
    const after = record.slaAttempts[0];
    expect(record.slaAttempts).toHaveLength(1);
    expect(after).toMatchObject({
      id: attempt.id,
      startedAtIso: attempt.startedAtIso,
      deadlineIso: '2026-10-06T15:00:00.000Z',
      dueSoonAtIso: '2026-10-05T19:30:00.000Z',
      followUpAtIso: '2026-10-07T15:00:00.000Z',
      closedAtIso: null,
    });
    expect(after.ownershipHistory).toHaveLength(2);
    expect(after.ownershipHistory[0]).toEqual({ ...first, releasedAtIso: '2026-10-05T16:00:00.000Z' });
    const entry = after.ownershipHistory[1];
    expect(entry.id).toMatch(OWN_ID);
    expect(entry.id).not.toBe(first.id);
    expect(entry).toMatchObject({
      ownerKind: 'user',
      ownerUserId: ACC.qas2.id,
      ownerRole: 'qas',
      ownerNameSnapshot: ACC.qas2.name,
      assignedAtIso: '2026-10-05T16:00:00.000Z',
      releasedAtIso: null,
      reason: REASSIGN_REASON,
      assignedByUserId: ACC.admin.id,
      alreadyDueSoonAtAssignment: false,
      alreadyOverdueAtAssignment: false,
    });

    const appended = server.repo.list('auditEvents', {}).slice(auditBefore);
    expect(appended).toHaveLength(1);
    expect(appended[0]).toMatchObject({
      action: 'evaluation.sla_owner_reassigned',
      entityType: 'evaluation',
      entityId: draft.id,
      programCode: 'HAVEN',
      actorUserId: ACC.admin.id,
      source: 'user',
    });
    const changes = JSON.stringify(appended[0].changes);
    expect(changes).toContain(ACC.qas.id);
    expect(changes).toContain(ACC.qas2.id);
    expect(body.meta.auditEventIds).toEqual([appended[0].id]);
    expect(appended.filter((e) => e.entityId === draft.id && e.action.startsWith('evaluation.') && e.action !== 'evaluation.sla_owner_reassigned')).toEqual([]);

    const requests = requestsSince(mark).filter((r) => r.type === 'sla_owner_reassigned');
    expect(requests).toEqual([
      {
        kind: 'notify',
        type: 'sla_owner_reassigned',
        entity: { entityType: 'evaluation', entityId: draft.id },
        programCode: 'HAVEN',
        occurrenceRef: `${attempt.id}#${entry.id}`,
        actorUserId: ACC.admin.id,
        causedByUserId: null,
        context: { attemptId: attempt.id, ownershipEntryId: entry.id },
      },
    ]);
  }, 60_000);

  // @spec SLA-REASSIGN-006, SLA-REASSIGN-017, EVAL-REC-008
  it('a QA Lead of the program moves a qas_rework attempt to another QAS and assignedQasUserId follows', async () => {
    const submitted = await server.createSubmitted();
    server.at('2026-10-05T11:30');
    const { record: returned } = await server.step('qaLead', submitted.id, 'returnForRework', { reason: RETURN_REASON, returnReasonCodes: RETURN_CODES });
    const rework = openAttemptIn(returned);
    server.at('2026-10-05T12:00');
    const res = await server.reassign('qaLead', submitted.id, { newOwner: userOwner(ACC.qas2) });
    expect(res.status, res.text).toBe(200);
    const record = server.stored(submitted.id);
    expect(record.status).toBe('returned');
    expect(record.assignedQasUserId).toBe(ACC.qas2.id);
    expect(currentEntryOf(openAttemptIn(record))).toMatchObject({ ownerKind: 'user', ownerUserId: ACC.qas2.id, assignedByUserId: ACC.qaLead.id, assignedAtIso: '2026-10-05T16:00:00.000Z' });
    expect(openAttemptIn(record)).toMatchObject({ id: rework.id, deadlineIso: rework.deadlineIso, dueSoonAtIso: rework.dueSoonAtIso, followUpAtIso: rework.followUpAtIso });
  }, 60_000);

  // @spec SLA-REASSIGN-006, SLA-REASSIGN-019, EVAL-IFACE-002, EVAL-STATE-017, EVAL-REC-002
  it('a QA Lead moves a qa_lead_review attempt from the pool to a named QA Lead and back; only the attempt ownership and the envelope change', async () => {
    const submitted = await server.createSubmitted();
    server.at('2026-10-05T11:30');
    const res = await server.reassign('qaLead', submitted.id, { newOwner: userOwner(ACC.qaLead2) });
    expect(res.status, res.text).toBe(200);
    const record = server.stored(submitted.id);
    const strip = ({ slaAttempts, version, updatedAtIso, updatedByUserId, ...rest }) => rest;
    expect(strip(record)).toEqual(strip(submitted));
    expect(record.version).toBe(submitted.version + 1);
    expect(record.status).toBe('submitted');
    expect(record.slaAttempts[0]).toEqual(submitted.slaAttempts[0]);
    const review = record.slaAttempts[1];
    expect(review.ownershipHistory[0]).toMatchObject({ ownerKind: 'role_pool', ownerUserId: null, ownerRole: 'qa_lead', releasedAtIso: '2026-10-05T15:30:00.000Z' });
    expect(review.ownershipHistory[1]).toMatchObject({ ownerKind: 'user', ownerUserId: ACC.qaLead2.id, ownerRole: 'qa_lead', ownerNameSnapshot: ACC.qaLead2.name, releasedAtIso: null });

    server.at('2026-10-05T12:00');
    const back = await server.reassign('admin', submitted.id, { newOwner: POOL_OWNER });
    expect(back.status, back.text).toBe(200);
    const pooled = server.stored(submitted.id);
    expect(strip(pooled)).toEqual(strip(submitted));
    expect(pooled.version).toBe(submitted.version + 2);
    expect(pooled.slaAttempts[1].ownershipHistory).toHaveLength(3);
    expect(pooled.slaAttempts[1].ownershipHistory[2]).toMatchObject({ ownerKind: 'role_pool', ownerUserId: null, ownerRole: 'qa_lead', ownerNameSnapshot: 'qa_lead', assignedByUserId: ACC.admin.id, releasedAtIso: null });
    expect(pooled.slaAttempts[1]).toMatchObject({ deadlineIso: '2026-10-07T15:00:00.000Z', dueSoonAtIso: '2026-10-06T15:00:00.000Z', followUpAtIso: '2026-10-08T15:00:00.000Z' });
  }, 60_000);

  // @spec SLA-REASSIGN-007, SLA-REASSIGN-018, SLA-REASSIGN-026, EVAL-IFACE-001, EVAL-REC-009
  it('an Operational Lead moves ops_coaching to another coach: assignedOpsUserId and opsAssigneeUserIds follow, the old coach loses read access and keeps their entry', async () => {
    const ops = await assignedOps();
    const attempt = openAttemptIn(ops);
    const coach = await server.clientFor('opsPersonnel');
    const listed = await coach.get('/api/sla-attempts', { query: { programCode: 'HAVEN' } });
    expect(listed.status, listed.text).toBe(200);
    expect(listed.body.data.map((row) => row.id)).toContain(attempt.id);

    const res = await server.reassign('opsLead', ops.id, { newOwner: userOwner(ACC.ops2) });
    expect(res.status, res.text).toBe(200);
    const record = server.stored(ops.id);
    expect(record.status).toBe('assigned_ops');
    expect(record.assignedOpsUserId).toBe(ACC.ops2.id);
    expect(record.opsAssigneeUserIds).toEqual([ACC.opsPersonnel.id, ACC.ops2.id]);
    const history = openAttemptIn(record).ownershipHistory;
    expect(history).toHaveLength(2);
    expect(history[0]).toEqual({ ...attempt.ownershipHistory[0], releasedAtIso: '2026-10-05T15:00:00.000Z' });
    expect(history[1]).toMatchObject({ ownerKind: 'user', ownerUserId: ACC.ops2.id, ownerRole: 'ops_personnel', assignedByUserId: ACC.opsLead.id });

    const after = await coach.get('/api/sla-attempts', { query: { programCode: 'HAVEN' } });
    expect(after.status, after.text).toBe(200);
    const ids = new Set(record.slaAttempts.map((a) => a.id));
    expect(after.body.data.filter((row) => ids.has(row.id))).toEqual([]);
    const save = await server.act('opsPersonnel', ops.id, 'saveCoachingDraft', { baseVersion: record.version, notes: 'Notes after the reassignment.' });
    expectErrorEnvelope(save, { status: 404, code: 'NOT_FOUND' });
    const newCoach = await server.act('ops2', ops.id, 'saveCoachingDraft', { baseVersion: record.version, notes: 'Notes from the new coach.' });
    expect(newCoach.status, newCoach.text).toBe(200);
  }, 60_000);

  // @spec SLA-REASSIGN-015, SLA-REASSIGN-016, SLA-REASSIGN-022, SLA-REASSIGN-025
  it('sets alreadyDueSoonAtAssignment and alreadyOverdueAtAssignment from the live state at each reassignment and never moves the deadlines', async () => {
    const draft = await server.createDraft();
    const attempt = draft.slaAttempts[0];
    const steps = [
      { iso: '2026-10-05T19:00:00.000Z', to: ACC.qas2, dueSoon: false, overdue: false },
      { iso: '2026-10-05T19:30:00.000Z', to: ACC.qas, dueSoon: true, overdue: false },
      { iso: '2026-10-06T15:00:00.000Z', to: ACC.qas2, dueSoon: true, overdue: false },
      { iso: '2026-10-06T15:01:00.000Z', to: ACC.qas, dueSoon: true, overdue: true },
      { iso: '2026-10-07T15:00:00.000Z', to: ACC.qas2, dueSoon: true, overdue: true },
    ];
    for (const [i, s] of steps.entries()) {
      server.setClock(s.iso);
      const mark = server.notify.calls.length;
      const res = await server.reassign('admin', draft.id, { newOwner: userOwner(s.to) });
      expect(res.status, `${s.iso}: ${res.text}`).toBe(200);
      const after = openAttemptIn(server.stored(draft.id));
      expect(after).toMatchObject({
        id: attempt.id,
        deadlineIso: '2026-10-06T15:00:00.000Z',
        dueSoonAtIso: '2026-10-05T19:30:00.000Z',
        followUpAtIso: '2026-10-07T15:00:00.000Z',
      });
      expect(after.ownershipHistory).toHaveLength(i + 2);
      expect(after.ownershipHistory[i].releasedAtIso).toBe(s.iso);
      const entry = after.ownershipHistory[i + 1];
      expect(entry).toMatchObject({
        ownerUserId: s.to.id,
        assignedAtIso: s.iso,
        releasedAtIso: null,
        alreadyDueSoonAtAssignment: s.dueSoon,
        alreadyOverdueAtAssignment: s.overdue,
      });
      expect(requestsSince(mark).filter((r) => r.type === 'sla_owner_reassigned').map((r) => r.context)).toEqual([
        { attemptId: attempt.id, ownershipEntryId: entry.id },
      ]);
    }
  }, 60_000);
});

describe('canReassign (shared pure function)', () => {
  function actorOf(account, overrides = {}) {
    const role = overrides.role ?? account.role;
    return {
      userId: account.id,
      role,
      programCodes: [...(overrides.programCodes ?? account.programCodes)],
      isAdministrator: role === 'administrator',
      capabilities: capabilitiesFor(role),
      sessionId: null,
      provider: 'seed',
    };
  }

  // @spec SLA-REASSIGN-023, SLA-REASSIGN-005, SLA-REASSIGN-006, SLA-REASSIGN-007
  it('is true only with an open attempt and an actor permitted for its stage and program', async () => {
    const draft = await server.createDraft();
    const submitted = await server.createSubmitted();
    const ops = await assignedOps();
    server.at('2026-10-05T11:30');
    await server.step('opsPersonnel', ops.id, 'submitCoaching', coachingFields('2026-10-05'));
    const verifying = await assignedOps();
    await server.step('opsPersonnel', verifying.id, 'submitCoaching', coachingFields('2026-10-05'));
    await server.step('qaLead', verifying.id, 'acceptCoaching', {});
    const coaching = await assignedOps();

    const records = {
      qas_submission: server.stored(draft.id),
      qa_lead_review: server.stored(submitted.id),
      qa_lead_verification: server.stored(ops.id),
      ops_coaching: server.stored(coaching.id),
      closed: server.stored(verifying.id),
    };
    expect(openAttemptIn(records.qas_submission).stageType).toBe('qas_submission');
    expect(openAttemptIn(records.qa_lead_review).stageType).toBe('qa_lead_review');
    expect(openAttemptIn(records.qa_lead_verification).stageType).toBe('qa_lead_verification');
    expect(openAttemptIn(records.ops_coaching).stageType).toBe('ops_coaching');
    expect(openAttemptIn(records.closed)).toBeNull();

    const actors = {
      admin: actorOf(ACC.admin),
      qaLead: actorOf(ACC.qaLead),
      otherQaLead: actorOf(ACC.qaLead, { programCodes: ['OTHER'] }),
      opsLead: actorOf(ACC.opsLead),
      otherOpsLead: actorOf(ACC.opsLead, { programCodes: ['OTHER'] }),
      qas: actorOf(ACC.qas),
      opsPersonnel: actorOf(ACC.opsPersonnel),
    };
    const expected = {
      admin: { qas_submission: true, qa_lead_review: true, qa_lead_verification: true, ops_coaching: true, closed: false },
      qaLead: { qas_submission: true, qa_lead_review: true, qa_lead_verification: true, ops_coaching: true, closed: false },
      otherQaLead: { qas_submission: false, qa_lead_review: false, qa_lead_verification: false, ops_coaching: false, closed: false },
      opsLead: { qas_submission: false, qa_lead_review: false, qa_lead_verification: false, ops_coaching: true, closed: false },
      otherOpsLead: { qas_submission: false, qa_lead_review: false, qa_lead_verification: false, ops_coaching: false, closed: false },
      qas: { qas_submission: false, qa_lead_review: false, qa_lead_verification: false, ops_coaching: false, closed: false },
      opsPersonnel: { qas_submission: false, qa_lead_review: false, qa_lead_verification: false, ops_coaching: false, closed: false },
    };
    const actual = Object.fromEntries(
      Object.entries(actors).map(([key, actor]) => [key, Object.fromEntries(Object.entries(records).map(([stage, record]) => [stage, canReassign(record, actor)]))]),
    );
    expect(actual).toEqual(expected);
  }, 60_000);
});

describe('the endpoint and the early check order', () => {
  // @spec SLA-REASSIGN-001
  it('answers 422 on header.Idempotency-Key to a reassignment sent without the key, changing nothing', async () => {
    const submitted = await server.createSubmitted();
    await server.clientFor('admin');
    const storeRev = server.repo.storeRev();

    const res = await server.reassign('admin', submitted.id, { newOwner: userOwner(ACC.qaLead2) }, { idempotencyKey: null });

    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['header.Idempotency-Key'] });
    expect(server.stored(submitted.id)).toEqual(submitted);
    expect(server.repo.storeRev()).toBe(storeRev);
  }, 60_000);

  // @spec SLA-REASSIGN-002
  it('answers 403 FORBIDDEN before the attempt and status checks: a closed attemptId from an Operational Lead, and a QAS on a closed evaluation', async () => {
    const submitted = await server.createSubmitted();
    const closedSubmission = submitted.slaAttempts.find((a) => a.stageType === 'qas_submission');
    expect(closedSubmission.closedAtIso).not.toBeNull();
    const closedAttempt = await server.reassign('opsLead', submitted.id, { attemptId: closedSubmission.id, newOwner: userOwner(ACC.opsPersonnel) });
    expectErrorEnvelope(closedAttempt, { status: 403, code: 'FORBIDDEN', details: { action: 'evaluations.reassignSlaOwner' } });
    expect(server.stored(submitted.id)).toEqual(submitted);

    server.at('2026-10-05T11:30');
    const { record: closed } = await server.step('qaLead', submitted.id, 'closeNotEscalated', {});
    expect(closed.status).toBe('closed');
    const lastAttempt = closed.slaAttempts.at(-1);
    const closedRecord = await server.reassign('qas', submitted.id, { attemptId: lastAttempt.id, newOwner: userOwner(ACC.qaLead2) });
    expectErrorEnvelope(closedRecord, { status: 403, code: 'FORBIDDEN', details: { action: 'evaluations.reassignSlaOwner' } });
    expect(server.stored(submitted.id)).toEqual(closed);
  }, 60_000);
});
