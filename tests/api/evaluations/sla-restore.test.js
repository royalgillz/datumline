// @vitest-environment node
//
// API tests for the restore continuation (sub-slice 2e, area A10): what
// `restoreDraft` does to the SLA attempts of a deleted draft, through the
// real EVAL and SLA components on the manual clock.
//
// Expected behavior comes from docs/intent/sla/sla-design.md:
//   - Restore continuation: the continuation is a new `ATT-<ULID>` attempt
//     that copies `stageType`, `attemptNumber` and `chainRootAttemptId`, the
//     timing (`startedAtIso`, `deadlineIso`, `dueSoonAtIso`, `followUpAtIso`,
//     `allowanceBusinessHours`, `calendarSnapshot`,
//     `slaConfigRevisionSnapshot`, `alertPolicySnapshot`) from the withdrawn
//     attempt, with `startBasis: restore_continuation`, `continuesAttemptId`
//     the withdrawn attempt, and one ownership entry: the eligible
//     `nextStageOwnerUserId` an Administrator gives, otherwise the withdrawn
//     attempt's last owner, who must still be eligible; the withdrawn attempt
//     stays closed and unchanged; a noncompliant predecessor makes the
//     continuation close `noncompliant` with `breach: null` and
//     `breachDocumentationStatus: documented_on_predecessor`; a
//     `not_applicable` predecessor whose deadline has passed needs breach
//     documentation at close;
//   - Owner model, Eligibility at open: `422 DEFAULT_OWNER_INELIGIBLE` with
//     `fields.nextStageOwnerUserId` and `details: { stageType,
//     defaultOwnerUserId, reason }` when the last owner is ineligible and no
//     next owner is given; restoring a draft without an attempt opens none;
//   - Breach Documentation (the 422 body and its details);
// docs/intent/evaluation-workflow/evaluation-workflow-design.md: Soft Delete
// and Restore (restore never asks for breach documentation; the named QAS
// becomes `assignedQasUserId`), Transition table (`deleteDraft` takes a
// reason when the actor is not the assigned QAS).
//
// Times: the HAVEN calendar is 09:00 to 18:00 New York, Monday to Friday
// (EDT, UTC-4). A draft created with its encounter at Monday 2026-10-05 11:00
// (15:00Z) opens qas_submission due Tuesday 11:00 (2026-10-06T15:00Z), Due
// Soon Monday 15:30 (19:30Z), follow-up Wednesday 11:00 (2026-10-07T15:00Z).
//
// Assumptions where no design fixes the detail:
//   - the continuation's ownership entry is assigned at the restore's commit
//     time;
//   - a user is made inactive by a store edit (the deactivate action ships in
//     slice 10).
//
// Test data only. Vitest project 'api' (node environment).

import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { A10_ACCOUNTS as ACC, DELETE_REASON, openAttemptIn, prepareA10Store, startA10Server } from '../../helpers/server/eval-sla-a10-server.js';

const ATT_ID = /^ATT-[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const OWN_ID = /^OWN-[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

const SHARED_DEADLINE = '2026-10-06T15:00:00.000Z';

const COPIED_FIELDS = [
  'stageType',
  'attemptNumber',
  'chainRootAttemptId',
  'startedAtIso',
  'deadlineIso',
  'dueSoonAtIso',
  'followUpAtIso',
  'allowanceBusinessHours',
  'calendarSnapshot',
  'slaConfigRevisionSnapshot',
  'alertPolicySnapshot',
];

function pick(record, fields) {
  return Object.fromEntries(fields.map((f) => [f, record[f]]));
}

function userOwner(account) {
  return { ownerKind: 'user', ownerUserId: account.id, ownerRole: account.role, ownerNameSnapshot: account.name };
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

/** Asserts the continuation of a withdrawn attempt and its one ownership entry. */
function expectContinuation(continuation, withdrawn, { owner, assignedAtIso }) {
  expect(continuation.id).toMatch(ATT_ID);
  expect(continuation.id).not.toBe(withdrawn.id);
  expect(pick(continuation, COPIED_FIELDS)).toEqual(pick(withdrawn, COPIED_FIELDS));
  expect(continuation).toMatchObject({
    programCode: 'HAVEN',
    stageType: 'qas_submission',
    chainRootAttemptId: withdrawn.chainRootAttemptId,
    startBasis: 'restore_continuation',
    continuesAttemptId: withdrawn.id,
    closedAtIso: null,
    outcome: null,
  });
  expect(continuation.ownershipHistory).toHaveLength(1);
  expect(continuation.ownershipHistory[0].id).toMatch(OWN_ID);
  expect(continuation.ownershipHistory[0]).toMatchObject({
    ...owner,
    assignedAtIso,
    releasedAtIso: null,
    alreadyDueSoonAtAssignment: false,
    alreadyOverdueAtAssignment: false,
  });
}

describe('restoreDraft continuation', () => {
  // @spec SLA-RESTORE-001, SLA-RESTORE-002, SLA-RESTORE-003, SLA-RESTORE-004, SLA-RESTORE-005, SLA-RESTORE-008
  it('appends a continuation with a new ATT id, the copied timing and chain root, startBasis restore_continuation and the last owner, leaving the withdrawn attempt unchanged', async () => {
    const draft = await server.createDraft();
    const original = draft.slaAttempts[0];
    expect(original).toMatchObject({ startedAtIso: '2026-10-05T15:00:00.000Z', deadlineIso: SHARED_DEADLINE, dueSoonAtIso: '2026-10-05T19:30:00.000Z', followUpAtIso: '2026-10-07T15:00:00.000Z' });

    server.at('2026-10-05T12:00');
    const deleted = await server.step('qas', draft.id, 'deleteDraft', {});
    const withdrawn = deleted.record.slaAttempts[0];
    expect(withdrawn).toMatchObject({ id: original.id, closureKind: 'withdrawn', closureReason: 'draft_deleted', outcome: 'not_applicable' });

    server.at('2026-10-05T13:00');
    const { record } = await server.step('qas', draft.id, 'restoreDraft', {});
    expect(record.deleted).toBeNull();
    expect(record.status).toBe('draft');
    expect(record.slaAttempts).toHaveLength(2);
    expect(record.slaAttempts[0]).toEqual(withdrawn);
    expectContinuation(record.slaAttempts[1], withdrawn, { owner: userOwner(ACC.qas), assignedAtIso: '2026-10-05T17:00:00.000Z' });
    expect(record.slaAttempts[1].chainRootAttemptId).toBe(original.id);
    expect(openAttemptIn(record).id).toBe(record.slaAttempts[1].id);
    expect(record.assignedQasUserId).toBe(ACC.qas.id);
  }, 60_000);

  // @spec SLA-RESTORE-006, EVAL-REC-008
  it("gives the continuation one entry for an Administrator's eligible nextStageOwnerUserId, which becomes assignedQasUserId, while the last owner is still eligible", async () => {
    const draft = await server.createDraft();
    server.at('2026-10-05T12:00');
    const deleted = await server.step('admin', draft.id, 'deleteDraft', { reason: DELETE_REASON });
    const withdrawn = deleted.record.slaAttempts[0];
    expect(withdrawn.closedByUserId).toBe(ACC.admin.id);

    server.at('2026-10-05T13:00');
    const { record } = await server.step('admin', draft.id, 'restoreDraft', { nextStageOwnerUserId: ACC.qas2.id });
    expect(record.slaAttempts[0]).toEqual(withdrawn);
    expectContinuation(record.slaAttempts[1], withdrawn, { owner: userOwner(ACC.qas2), assignedAtIso: '2026-10-05T17:00:00.000Z' });
    expect(record.assignedQasUserId).toBe(ACC.qas2.id);
    expect(record.qasUserId).toBe(ACC.qas.id);
  }, 60_000);

  // @spec SLA-RESTORE-007, SLA-RESTORE-006, SLA-RESTORE-008
  it('fails 422 DEFAULT_OWNER_INELIGIBLE when the last owner is inactive and no next owner is named, and restores for a named eligible QAS', async () => {
    const draft = await server.createDraft({ key: 'qasLeaving' });
    server.at('2026-10-05T12:00');
    const deleted = await server.step('qasLeaving', draft.id, 'deleteDraft', {});
    const withdrawn = deleted.record.slaAttempts[0];
    await server.deactivateUser('qasLeaving');
    const before = server.stored(draft.id);

    server.at('2026-10-05T13:00');
    const refused = await server.act('admin', draft.id, 'restoreDraft', { baseVersion: before.version });
    const error = expectErrorEnvelope(refused, {
      status: 422,
      code: 'DEFAULT_OWNER_INELIGIBLE',
      details: { stageType: 'qas_submission', defaultOwnerUserId: ACC.qasLeaving.id, reason: 'user_inactive' },
    });
    expect(Object.keys(error.fields)).toContain('nextStageOwnerUserId');
    expect(server.stored(draft.id)).toEqual(before);

    const { record } = await server.step('admin', draft.id, 'restoreDraft', { nextStageOwnerUserId: ACC.qas2.id });
    expect(record.slaAttempts[0]).toEqual(withdrawn);
    expectContinuation(record.slaAttempts[1], withdrawn, { owner: userOwner(ACC.qas2), assignedAtIso: '2026-10-05T17:00:00.000Z' });
    expect(record.assignedQasUserId).toBe(ACC.qas2.id);
  }, 60_000);

  // @spec SLA-RESTORE-009
  it('restoring a draft that never had an attempt opens none', async () => {
    const draft = await server.createDraft({ encounter: false });
    server.at('2026-10-05T12:00');
    await server.step('qas', draft.id, 'deleteDraft', {});
    server.at('2026-10-05T13:00');
    const { record } = await server.step('qas', draft.id, 'restoreDraft', {});
    expect(record.deleted).toBeNull();
    expect(record.slaAttempts).toEqual([]);
  }, 60_000);
});

describe('continuation outcomes', () => {
  // @spec SLA-RESTORE-010
  it('after a noncompliant predecessor documented at deletion, the continuation closes noncompliant on the shared deadline with breach null and documented_on_predecessor, with no new breach asked', async () => {
    const draft = await server.createDraft();
    server.at('2026-10-06T12:00');
    const missing = await server.act('qas', draft.id, 'deleteDraft', { baseVersion: server.versionOf(draft.id) });
    expectErrorEnvelope(missing, {
      status: 422,
      code: 'BREACH_DOCUMENTATION_REQUIRED',
      details: { attemptId: draft.slaAttempts[0].id, stageType: 'qas_submission', deadlineIso: SHARED_DEADLINE, breachedAtIso: SHARED_DEADLINE },
    });
    const breach = server.breachWith('Workload');
    const deleted = await server.step('qas', draft.id, 'deleteDraft', { breach });
    const withdrawn = deleted.record.slaAttempts[0];
    expect(withdrawn).toMatchObject({
      closureKind: 'withdrawn',
      closureReason: 'draft_deleted',
      outcome: 'noncompliant',
      breachedAtIso: SHARED_DEADLINE,
      breachDocumentationStatus: 'documented',
      breach: { breachCategoryId: breach.breachCategoryId, categoryLabelSnapshot: 'Workload', explanation: breach.explanation },
    });

    server.at('2026-10-06T12:30');
    const restored = await server.step('qas', draft.id, 'restoreDraft', {});
    const continuation = restored.record.slaAttempts[1];
    expectContinuation(continuation, withdrawn, { owner: userOwner(ACC.qas), assignedAtIso: '2026-10-06T16:30:00.000Z' });

    server.at('2026-10-06T13:00');
    const { record } = await server.step('qas', draft.id, 'submit', { configRevision: await server.configRevision() });
    expect(record.status).toBe('submitted');
    expect(record.slaAttempts[0]).toEqual(withdrawn);
    expect(record.slaAttempts[1]).toMatchObject({
      id: continuation.id,
      closedAtIso: '2026-10-06T17:00:00.000Z',
      closureKind: 'completed',
      closureReason: 'submitted',
      closedByUserId: ACC.qas.id,
      outcome: 'noncompliant',
      breachedAtIso: SHARED_DEADLINE,
      breach: null,
      breachDocumentationStatus: 'documented_on_predecessor',
    });
    expect(server.auditWith('evaluation.sla_breached', draft.id).filter((e) => e.details?.chainRootAttemptId === withdrawn.id)).toHaveLength(1);
  }, 60_000);

  // @spec SLA-RESTORE-011
  it('after a not_applicable predecessor, a continuation closed after the shared deadline needs breach documentation like any overdue attempt', async () => {
    const draft = await server.createDraft();
    server.at('2026-10-05T12:00');
    const deleted = await server.step('qas', draft.id, 'deleteDraft', {});
    const withdrawn = deleted.record.slaAttempts[0];
    expect(withdrawn).toMatchObject({ outcome: 'not_applicable', breachDocumentationStatus: 'not_required' });

    server.at('2026-10-06T12:00');
    const restored = await server.step('qas', draft.id, 'restoreDraft', {});
    const continuation = restored.record.slaAttempts[1];
    expectContinuation(continuation, withdrawn, { owner: userOwner(ACC.qas), assignedAtIso: '2026-10-06T16:00:00.000Z' });

    server.at('2026-10-06T12:30');
    const configRevision = await server.configRevision();
    const missing = await server.act('qas', draft.id, 'submit', { baseVersion: server.versionOf(draft.id), configRevision });
    expectErrorEnvelope(missing, {
      status: 422,
      code: 'BREACH_DOCUMENTATION_REQUIRED',
      details: { attemptId: continuation.id, stageType: 'qas_submission', deadlineIso: SHARED_DEADLINE, breachedAtIso: SHARED_DEADLINE },
    });

    const breach = server.breachWith('System issue');
    const { record } = await server.step('qas', draft.id, 'submit', { configRevision, breach });
    expect(record.slaAttempts[1]).toMatchObject({
      id: continuation.id,
      closedAtIso: '2026-10-06T16:30:00.000Z',
      closureReason: 'submitted',
      outcome: 'noncompliant',
      breachedAtIso: SHARED_DEADLINE,
      breachDocumentationStatus: 'documented',
      breach: {
        breachCategoryId: breach.breachCategoryId,
        categoryLabelSnapshot: 'System issue',
        explanation: breach.explanation,
        documentedByUserId: ACC.qas.id,
        documentedAtIso: '2026-10-06T16:30:00.000Z',
      },
    });
    expect(record.slaAttempts[0]).toEqual(withdrawn);
  }, 60_000);
});
