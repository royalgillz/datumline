// @vitest-environment node
//
// API tests for the draft soft delete `deleteDraft` and restore
// `restoreDraft` (sub-slice 2e, area A8).
//
// Expected behavior comes from
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (Soft Delete
// and Restore; Transition table; Pipeline and check order, status
// precondition sub-order and responsibility table; Permission declarations;
// Counting Rule; Interfaces with Other Components, Provides to NOTIF) and its
// specs EVAL-DELETE-*, EVAL-STATE-014, 015, 019, 020, EVAL-CHECK-005 and
// EVAL-IFACE-011; from docs/intent/sla/sla-design.md (Stage transitions
// driven by EVAL actions; Restore continuation; Owner model, Eligibility at
// open; Breach Documentation); and from
// docs/intent/data-platform/data-platform-design.md (Record envelope
// `deleted: { atIso, byUserId, reason }`; Soft delete and restore):
//   - only a never-submitted, not-deleted draft can be deleted; the record
//     keeps its ID and gets `deleted` set in place, status stays `draft`;
//   - the assigned QAS deletes without a reason; an Administrator needs a
//     reason of at least 10 characters;
//   - delete withdraws the open `qas_submission` with `closureReason:
//     draft_deleted` (breach documentation when overdue); a draft without an
//     encounter has no attempt to withdraw;
//   - restore is open to the assigned QAS and Administrators whoever deleted;
//     a draft that had an attempt gets a `restore_continuation` attempt with
//     the original start and deadline and never needs breach documentation;
//   - restore always needs an eligible assignee: an Administrator restoring
//     the draft of an ineligible QAS gets `422 DEFAULT_OWNER_INELIGIBLE`
//     without `nextStageOwnerUserId` (also when no attempt opens) and
//     `422 VALIDATION_FAILED` on `nextStageOwnerUserId` for an ineligible
//     named user; a QAS sending `nextStageOwnerUserId` gets `422` on it;
//   - every action other than `restoreDraft` on a deleted draft is
//     `409 INVALID_TRANSITION` with `details.deleted: true`, checked first;
//   - a QAS deleting or restoring their own draft queues a `recheck` request.
//
// A user made inactive or moved out of HAVEN is a stored-user edit applied
// between two servers (eval-a8-server.js restart), because no slice-2 API
// changes a user's status or programs. Only the assigned QAS and
// Administrators can see a deleted draft, so actions whose capability only
// QA Leads or Operations hold cannot reach the status step on one and are not
// listed in the deleted-draft table.
//
// Times: drafts are created on Monday 2026-10-05 10:00 New York (14:00Z), so
// their qas_submission (9 business hours) is due Tuesday 10:00
// (2026-10-06T14:00Z).
//
// Test data only: every name and MRN below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  A8_ACCOUNTS,
  A8_LATER_ISO,
  A8_START_ISO,
  AFTER_DEADLINE_ISO,
  breachFrom,
  countedVersionOf,
  CORRECTED_LOCAL,
  editStoredUser,
  NINE_HOUR_DEADLINE_ISO,
  prepareA8Store,
  startA8Server,
} from '../../helpers/server/eval-a8-server.js';
import { testUlid } from '../../helpers/server/seeded-random.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ADMIN = A8_ACCOUNTS.admin;
const QAS = A8_ACCOUNTS.qas;
const QAS_TWO = A8_ACCOUNTS.qasTwo;
const ADMIN_REASON = 'Duplicate draft created by mistake.';
const LATER_RESTART_ISO = '2026-10-05T16:00:00.000Z';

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

function openAttemptOf(record) {
  return record.slaAttempts.find((a) => a.closedAtIso === null) ?? null;
}

function recheckOf(h, id) {
  return h.requestsFor(id).filter((r) => r.kind === 'recheck');
}

async function deleteAs(key, id, body = {}) {
  return h.act(key, id, 'deleteDraft', { baseVersion: h.stored(id).version, ...body });
}

async function restoreAs(key, id, body = {}) {
  return h.act(key, id, 'restoreDraft', { baseVersion: h.stored(id).version, ...body });
}

function evaluationNumber(id) {
  return Number(id.slice(3));
}

describe('deleteDraft', () => {
  // @spec EVAL-STATE-014, EVAL-DELETE-003, EVAL-DELETE-005, EVAL-IFACE-011, EVAL-DELETE-017
  it('lets the assigned QAS delete their own draft without a reason: deleted set in place, ID reserved, qas_submission withdrawn as draft_deleted, recheck queued', async () => {
    h = await startA8Server(prepared);
    const { id } = await h.createDraft();
    const before = h.stored(id);
    const attempt = openAttemptOf(before);
    expect(attempt).toMatchObject({ stageType: 'qas_submission', startBasis: 'first_save', startedAtIso: A8_START_ISO, deadlineIso: NINE_HOUR_DEADLINE_ISO });
    h.setClock(A8_LATER_ISO);
    h.resetCalls();

    const res = await deleteAs('qas', id);

    expect(res.status).toBe(200);
    const after = h.stored(id);
    expect(after.id).toBe(id);
    expect(after.status).toBe('draft');
    expect(after.deleted).toEqual({ atIso: A8_LATER_ISO, byUserId: QAS.id, reason: 'Deleted by the assigned QAS.' });
    expect(after.version).toBe(before.version + 1);
    expect(after.versions).toEqual([]);
    expect(after.submittedAtIso).toBeNull();
    expect(openAttemptOf(after)).toBeNull();
    expect(after.slaAttempts).toHaveLength(1);
    expect(after.slaAttempts[0]).toMatchObject({
      id: attempt.id,
      closedAtIso: A8_LATER_ISO,
      closureKind: 'withdrawn',
      closureReason: 'draft_deleted',
      closedByUserId: QAS.id,
      outcome: 'not_applicable',
      breach: null,
    });

    expect(recheckOf(h, id)).toEqual([expect.objectContaining({ kind: 'recheck', entity: { entityType: 'evaluation', entityId: id } })]);
    const calls = h.recur.callsFor(id);
    expect(calls).toHaveLength(1);
    expect(calls[0].cause).toEqual({ kind: 'evaluation_action', evaluationId: id, evaluationAction: 'deleteDraft', actorUserId: QAS.id });
    expect(countedVersionOf(calls[0].before)).toBeNull();
    expect(countedVersionOf(calls[0].after)).toBeNull();
    expect(h.auditFor(id, 'evaluation.deleted')).toHaveLength(1);

    // The ID stays reserved: the next evaluation gets the next number.
    const next = await h.createDraft();
    expect(evaluationNumber(next.id)).toBe(evaluationNumber(id) + 1);
    expect(h.stored(id).deleted).not.toBeNull();
  });

  // @spec EVAL-DELETE-006, EVAL-STATE-014
  it('withdraws no SLA attempt when the draft has no encounter date-time', async () => {
    h = await startA8Server(prepared);
    const { id } = await h.createDraft({ withEncounter: false });
    expect(h.stored(id).slaAttempts).toEqual([]);
    expect(h.stored(id).encounterFirstEnteredAtIso).toBeNull();

    const res = await deleteAs('qas', id);

    expect(res.status).toBe(200);
    expect(h.stored(id).deleted).toMatchObject({ byUserId: QAS.id });
    expect(h.stored(id).slaAttempts).toEqual([]);
  });

  // @spec EVAL-DELETE-002, EVAL-DELETE-003
  it('requires a reason of at least 10 characters from an Administrator and stores it on deleted', async () => {
    h = await startA8Server(prepared);
    const { id } = await h.createDraft();
    const before = h.stored(id);

    for (const body of [{}, { reason: 'Too short' }, { reason: '   short    ' }]) {
      const res = await deleteAs('admin', id, body);
      expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['reason'] });
    }
    expect(h.stored(id)).toEqual(before);

    h.setClock(A8_LATER_ISO);
    const res = await deleteAs('admin', id, { reason: `  ${ADMIN_REASON}  ` });

    expect(res.status).toBe(200);
    const after = h.stored(id);
    expect(after.deleted).toEqual({ atIso: A8_LATER_ISO, byUserId: ADMIN.id, reason: ADMIN_REASON });
    expect(after.slaAttempts[0]).toMatchObject({ closureReason: 'draft_deleted', closedByUserId: ADMIN.id });
  });

  // @spec EVAL-DELETE-005
  it('requires breach documentation to delete a draft whose qas_submission is overdue', async () => {
    h = await startA8Server(prepared);
    const { id } = await h.createDraft();
    const attempt = openAttemptOf(h.stored(id));
    h.setClock(AFTER_DEADLINE_ISO);
    const before = h.stored(id);

    const missing = await deleteAs('qas', id);

    expectErrorEnvelope(missing, {
      status: 422,
      code: 'BREACH_DOCUMENTATION_REQUIRED',
      details: { attemptId: attempt.id, stageType: 'qas_submission', deadlineIso: NINE_HOUR_DEADLINE_ISO, breachedAtIso: NINE_HOUR_DEADLINE_ISO },
    });
    expect(h.stored(id)).toEqual(before);

    const breach = breachFrom(missing.body, 'The QAS was pulled onto urgent audits all week.');
    const res = await deleteAs('qas', id, { breach });

    expect(res.status).toBe(200);
    expect(h.stored(id).slaAttempts[0]).toMatchObject({
      closureKind: 'withdrawn',
      closureReason: 'draft_deleted',
      outcome: 'noncompliant',
      breachDocumentationStatus: 'documented',
    });
    expect(h.stored(id).slaAttempts[0].breach).toMatchObject({ breachCategoryId: breach.breachCategoryId, documentedByUserId: QAS.id });
  });

  // @spec EVAL-IFACE-016
  it('lists the evaluation.sla_breached event ID in meta.auditEventIds when deleting withdraws an overdue qas_submission', async () => {
    h = await startA8Server(prepared);
    const { id } = await h.createDraft();
    const attempt = openAttemptOf(h.stored(id));
    h.setClock(AFTER_DEADLINE_ISO);
    const missing = await deleteAs('qas', id);

    const res = await deleteAs('qas', id, { breach: breachFrom(missing.body, 'The QAS was pulled onto urgent audits all week.') });

    expect(res.status, res.text).toBe(200);
    expect(h.stored(id).slaAttempts[0]).toMatchObject({ id: attempt.id, outcome: 'noncompliant', closureKind: 'withdrawn' });
    const breached = h.auditFor(id, 'evaluation.sla_breached');
    expect(breached).toHaveLength(1);
    expect(breached[0]).toMatchObject({ actorUserId: null, details: { attemptId: attempt.id } });
    expect(res.body.meta.auditEventIds).toContain(breached[0].id);
  });

  // @spec EVAL-IFACE-016
  it('lists no breach event when deleting withdraws a qas_submission on time', async () => {
    h = await startA8Server(prepared);
    const { id } = await h.createDraft();
    h.setClock(A8_LATER_ISO);

    const res = await deleteAs('qas', id);

    expect(res.status, res.text).toBe(200);
    expect(h.auditFor(id, 'evaluation.sla_breached')).toEqual([]);
    expect(Array.isArray(res.body.meta.auditEventIds)).toBe(true);
    expect(res.body.meta.auditEventIds.length).toBeGreaterThan(0);
  });

  // @spec EVAL-DELETE-001
  it.each([
    ['submitted', 'admin'],
    ['returned', 'qas'],
    ['returned', 'admin'],
    ['closed', 'admin'],
  ])('rejects deleting a %s evaluation (as %s) with 409 INVALID_TRANSITION', async (state, actorKey) => {
    h = await startA8Server(prepared);
    const id = await h.build(state);
    const before = h.stored(id);

    const res = await deleteAs(actorKey, id, { reason: ADMIN_REASON });

    expectErrorEnvelope(res, { status: 409, code: 'INVALID_TRANSITION', details: { status: state, deleted: false } });
    expect(h.stored(id)).toEqual(before);
  });

  // @spec EVAL-DELETE-001, EVAL-STATE-019
  it('rejects deleting an already deleted draft with 409 INVALID_TRANSITION and deleted true', async () => {
    h = await startA8Server(prepared);
    const { id } = await h.createDraft();
    expect((await deleteAs('qas', id)).status).toBe(200);
    const before = h.stored(id);

    const res = await deleteAs('qas', id);

    expectErrorEnvelope(res, { status: 409, code: 'INVALID_TRANSITION', details: { deleted: true } });
    expect(h.stored(id)).toEqual(before);
  });

  // @spec EVAL-CHECK-005
  it('lets only the assigned QAS or an Administrator delete: a QA Lead is forbidden and other readers cannot see the draft', async () => {
    h = await startA8Server(prepared);
    const { id } = await h.createDraft();
    const before = h.stored(id);

    expectErrorEnvelope(await deleteAs('qaLead', id, { reason: ADMIN_REASON }), {
      status: 403,
      code: 'FORBIDDEN',
      details: { action: 'evaluations.deleteDraft' },
    });
    expectErrorEnvelope(await deleteAs('qasTwo', id), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await deleteAs('opsLead', id, { reason: ADMIN_REASON }), { status: 404, code: 'NOT_FOUND' });
    expect(h.stored(id)).toEqual(before);

    expect((await deleteAs('qas', id)).status).toBe(200);
  });
});

describe('restoreDraft', () => {
  // @spec EVAL-STATE-015, EVAL-DELETE-008, EVAL-DELETE-014, EVAL-IFACE-011, SLA-EVENT-012
  it('lets the assigned QAS restore their own draft: deleted cleared, a restore_continuation qas_submission with the original start and deadline, recheck queued', async () => {
    h = await startA8Server(prepared);
    const { id } = await h.createDraft();
    const original = openAttemptOf(h.stored(id));
    h.setClock(A8_LATER_ISO);
    expect((await deleteAs('qas', id)).status).toBe(200);
    const deleted = h.stored(id);
    h.resetCalls();

    const res = await restoreAs('qas', id);

    expect(res.status).toBe(200);
    const after = h.stored(id);
    expect(after.deleted).toBeNull();
    expect(after.status).toBe('draft');
    expect(after.version).toBe(deleted.version + 1);
    expect(after.slaAttempts).toHaveLength(2);
    expect(after.slaAttempts[0]).toEqual(deleted.slaAttempts[0]);
    const continuation = openAttemptOf(after);
    expect(continuation.id).not.toBe(original.id);
    expect(continuation).toMatchObject({
      stageType: 'qas_submission',
      startBasis: 'restore_continuation',
      continuesAttemptId: original.id,
      chainRootAttemptId: original.chainRootAttemptId,
      attemptNumber: original.attemptNumber,
      startedAtIso: original.startedAtIso,
      deadlineIso: original.deadlineIso,
      dueSoonAtIso: original.dueSoonAtIso,
      followUpAtIso: original.followUpAtIso,
      allowanceBusinessHours: original.allowanceBusinessHours,
      calendarSnapshot: original.calendarSnapshot,
      closedAtIso: null,
    });
    expect(continuation.ownershipHistory).toHaveLength(1);
    expect(continuation.ownershipHistory[0]).toMatchObject({ ownerKind: 'user', ownerUserId: QAS.id, releasedAtIso: null });
    expect(after.assignedQasUserId).toBe(QAS.id);

    expect(recheckOf(h, id)).toEqual([expect.objectContaining({ kind: 'recheck', entity: { entityType: 'evaluation', entityId: id } })]);
    const calls = h.recur.callsFor(id);
    expect(calls).toHaveLength(1);
    expect(calls[0].cause).toEqual({ kind: 'evaluation_action', evaluationId: id, evaluationAction: 'restoreDraft', actorUserId: QAS.id });
    expect(countedVersionOf(calls[0].before)).toBeNull();
    expect(countedVersionOf(calls[0].after)).toBeNull();
    expect(h.auditFor(id, 'evaluation.restored')).toHaveLength(1);
  });

  // @spec EVAL-DELETE-009, EVAL-DELETE-014
  it('never requires breach documentation, even when the continued attempt is already overdue', async () => {
    h = await startA8Server(prepared);
    const { id } = await h.createDraft();
    const original = openAttemptOf(h.stored(id));
    h.setClock(A8_LATER_ISO);
    expect((await deleteAs('qas', id)).status).toBe(200);
    h.setClock(AFTER_DEADLINE_ISO);

    const res = await restoreAs('qas', id);

    expect(res.status).toBe(200);
    const continuation = openAttemptOf(h.stored(id));
    expect(continuation.deadlineIso).toBe(NINE_HOUR_DEADLINE_ISO);
    expect(continuation.startedAtIso).toBe(original.startedAtIso);
    expect(continuation.breach ?? null).toBeNull();
  });

  // @spec EVAL-DELETE-007
  it('lets the assigned QAS and an Administrator restore whoever deleted the draft', async () => {
    h = await startA8Server(prepared);
    const first = (await h.createDraft()).id;
    const second = (await h.createDraft()).id;

    expect((await deleteAs('qas', first)).status).toBe(200);
    expect((await restoreAs('admin', first)).status).toBe(200);
    expect(h.stored(first).deleted).toBeNull();
    expect(h.stored(first).assignedQasUserId).toBe(QAS.id);

    expect((await deleteAs('admin', second, { reason: ADMIN_REASON })).status).toBe(200);
    expect((await restoreAs('qas', second)).status).toBe(200);
    expect(h.stored(second).deleted).toBeNull();
  });

  // @spec EVAL-DELETE-015
  it('opens no SLA attempt when restoring a draft without an encounter date-time', async () => {
    h = await startA8Server(prepared);
    const { id } = await h.createDraft({ withEncounter: false });
    expect((await deleteAs('qas', id)).status).toBe(200);

    const res = await restoreAs('qas', id);

    expect(res.status).toBe(200);
    expect(h.stored(id).deleted).toBeNull();
    expect(h.stored(id).slaAttempts).toEqual([]);
  });

  // @spec EVAL-STATE-020, EVAL-DELETE-018
  it.each([
    ['a live draft', 'draft', 'qas'],
    ['a submitted evaluation', 'submitted', 'admin'],
  ])('rejects restoring %s that is not deleted with 409 INVALID_TRANSITION', async (_label, state, actorKey) => {
    h = await startA8Server(prepared);
    const id = await h.build(state);
    const before = h.stored(id);

    const res = await restoreAs(actorKey, id);

    expectErrorEnvelope(res, { status: 409, code: 'INVALID_TRANSITION', details: { status: state, allowedFrom: ['draft'], deleted: false } });
    expect(h.stored(id)).toEqual(before);
  });

  // @spec EVAL-DELETE-007, EVAL-CHECK-005, SLA-OWNER-033
  it('rejects nextStageOwnerUserId from a QAS with 422 on that path, even naming an eligible QAS', async () => {
    h = await startA8Server(prepared);
    const { id } = await h.createDraft();
    expect((await deleteAs('qas', id)).status).toBe(200);
    const before = h.stored(id);

    const res = await restoreAs('qas', id, { nextStageOwnerUserId: QAS_TWO.id });

    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['nextStageOwnerUserId'] });
    expect(h.stored(id)).toEqual(before);
  });

  // @spec EVAL-CHECK-005
  it('hides a deleted draft from another QAS and a QA Lead, so neither can restore it', async () => {
    h = await startA8Server(prepared);
    const { id } = await h.createDraft();
    expect((await deleteAs('qas', id)).status).toBe(200);
    const before = h.stored(id);

    expectErrorEnvelope(await restoreAs('qasTwo', id), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await restoreAs('qaLead', id), { status: 404, code: 'NOT_FOUND' });
    expect(h.stored(id)).toEqual(before);
  });

  // @spec EVAL-DELETE-010, EVAL-DELETE-011, EVAL-DELETE-012, EVAL-DELETE-013, EVAL-DELETE-015
  it('requires an Administrator to name an eligible QAS when the assigned QAS is inactive, even when no attempt opens', async () => {
    h = await startA8Server(prepared);
    const { id } = await h.createDraft({ withEncounter: false });
    expect((await deleteAs('qas', id)).status).toBe(200);
    h = await h.restart((doc) => editStoredUser(doc, QAS.id, { status: 'inactive' }), { clockIso: LATER_RESTART_ISO });
    const before = h.stored(id);

    const missing = await restoreAs('admin', id);
    expectErrorEnvelope(missing, {
      status: 422,
      code: 'DEFAULT_OWNER_INELIGIBLE',
      fields: ['nextStageOwnerUserId'],
      details: { defaultOwnerUserId: QAS.id, reason: 'user_inactive' },
    });
    expect(h.stored(id)).toEqual(before);

    for (const ineligible of [A8_ACCOUNTS.qaLead.id, A8_ACCOUNTS.outsider.id, A8_ACCOUNTS.inactive.id, `USR-${testUlid(991)}`]) {
      const res = await restoreAs('admin', id, { nextStageOwnerUserId: ineligible });
      expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['nextStageOwnerUserId'] });
    }
    expect(h.stored(id)).toEqual(before);

    const res = await restoreAs('admin', id, { nextStageOwnerUserId: QAS_TWO.id });

    expect(res.status).toBe(200);
    const after = h.stored(id);
    expect(after.deleted).toBeNull();
    expect(after.assignedQasUserId).toBe(QAS_TWO.id);
    expect(after.qasUserId).toBe(QAS.id);
    expect(after.slaAttempts).toEqual([]);
  });

  // @spec EVAL-DELETE-010, EVAL-DELETE-011, EVAL-DELETE-013, EVAL-DELETE-008, EVAL-DELETE-014, EVAL-IFACE-017
  it('lets only an Administrator restore the draft of a QAS no longer in the program, with the continuation owned by the named QAS', async () => {
    h = await startA8Server(prepared);
    const { id } = await h.createDraft();
    const original = openAttemptOf(h.stored(id));
    expect((await deleteAs('qas', id)).status).toBe(200);
    h = await h.restart((doc) => editStoredUser(doc, QAS.id, { programCodes: ['OTHER'] }), { clockIso: LATER_RESTART_ISO });
    const before = h.stored(id);

    expectErrorEnvelope(await restoreAs('qas', id), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await restoreAs('admin', id), {
      status: 422,
      code: 'DEFAULT_OWNER_INELIGIBLE',
      fields: ['nextStageOwnerUserId'],
      details: { stageType: 'qas_submission', defaultOwnerUserId: QAS.id, reason: 'user_unassigned' },
    });
    expect(h.stored(id)).toEqual(before);
    // The continue path: an ineligible named owner fails on nextStageOwnerUserId.
    expectErrorEnvelope(await restoreAs('admin', id, { nextStageOwnerUserId: A8_ACCOUNTS.qaLead.id }), { status: 422, code: 'VALIDATION_FAILED', fields: ['nextStageOwnerUserId'] });
    expect(h.stored(id)).toEqual(before);

    const res = await restoreAs('admin', id, { nextStageOwnerUserId: QAS_TWO.id });

    expect(res.status).toBe(200);
    const after = h.stored(id);
    expect(after.assignedQasUserId).toBe(QAS_TWO.id);
    const continuation = openAttemptOf(after);
    expect(continuation).toMatchObject({
      startBasis: 'restore_continuation',
      continuesAttemptId: original.id,
      startedAtIso: original.startedAtIso,
      deadlineIso: original.deadlineIso,
    });
    expect(continuation.ownershipHistory[0]).toMatchObject({ ownerKind: 'user', ownerUserId: QAS_TWO.id });
  });

  // @spec EVAL-DELETE-016, EVAL-DELETE-013
  it('rescues a live draft without an encounter whose QAS became inactive: Administrator delete, then restore naming a new QAS, who can then save it', async () => {
    h = await startA8Server(prepared);
    const { id } = await h.createDraft({ withEncounter: false });
    h = await h.restart((doc) => editStoredUser(doc, QAS.id, { status: 'inactive' }), { clockIso: LATER_RESTART_ISO });
    expect(h.stored(id).deleted).toBeNull();
    expect(h.stored(id).slaAttempts).toEqual([]);

    expect((await deleteAs('admin', id, { reason: 'Rescuing a draft whose QAS has left.' })).status).toBe(200);
    expect((await restoreAs('admin', id, { nextStageOwnerUserId: QAS_TWO.id })).status).toBe(200);

    const rescued = h.stored(id);
    expect(rescued.deleted).toBeNull();
    expect(rescued.status).toBe('draft');
    expect(rescued.assignedQasUserId).toBe(QAS_TWO.id);
    expect(rescued.qasUserId).toBe(QAS.id);

    const save = await h.act('qasTwo', id, 'update', { baseVersion: rescued.version, content: { mrn: 'TST-A8-RESCUED' } });
    expect(save.status).toBe(200);
    expect(h.stored(id).content.mrn).toBe('TST-A8-RESCUED');
  });
});

describe('actions on a deleted draft', () => {
  // @spec EVAL-STATE-019
  it('rejects every action other than restoreDraft with 409 INVALID_TRANSITION and deleted true, before the wrong-status check', async () => {
    h = await startA8Server(prepared);
    const { id } = await h.createDraft();
    const withdrawnId = openAttemptOf(h.stored(id)).id;
    expect((await deleteAs('qas', id)).status).toBe(200);
    const before = h.stored(id);
    const configRevision = await h.currentConfigRevision();
    const reason = 'Trying to act on a deleted draft.';

    const attempts = [
      ['qas', 'update', { content: { mrn: 'TST-A8-9999' } }],
      ['qas', 'submit', { configRevision }],
      ['qas', 'deleteDraft', {}],
      ['admin', 'deleteDraft', { reason }],
      ['admin', 'correctEncounter', { encounterLocal: CORRECTED_LOCAL, reason }],
      ['admin', 'correctCareNavigator', { careNavigatorId: prepared.cnB.id, reason }],
      ['admin', 'adminReopen', { destination: 'qa_lead_review', reason }],
      ['admin', 'reassignSlaOwner', { attemptId: withdrawnId, newOwner: { ownerKind: 'user', ownerUserId: QAS_TWO.id }, reason }],
    ];
    for (const [actorKey, action, body] of attempts) {
      const res = await h.act(actorKey, id, action, { baseVersion: before.version, ...body });
      const error = expectErrorEnvelope(res, { status: 409, code: 'INVALID_TRANSITION' });
      expect({ action, deleted: error.details.deleted }).toEqual({ action, deleted: true });
    }
    expect(h.stored(id)).toEqual(before);
  });
});
