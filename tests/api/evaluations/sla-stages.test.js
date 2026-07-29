// @vitest-environment node
//
// API tests for the SLA stage effects of the evaluation actions (sub-slice
// 2e, area A10): every slaAttempts[] element an action opens or closes, on
// the manual clock, through the real EVAL and SLA components.
//
// Expected behavior comes from docs/intent/sla/sla-design.md:
//   - Stage transitions driven by EVAL actions (the table): first save opens
//     `qas_submission` (`startBasis: first_save`), later draft and rework
//     saves change nothing, create with submit opens and completes
//     `qas_submission` (`startBasis: submit`), submit and resubmit close the
//     QAS stage (`submitted`, `resubmitted`) and open `qa_lead_review` with
//     the pool owner and the severity of the submitted version, the QA Lead
//     decisions close the review (`closed_not_escalated`,
//     `returned_for_rework`, `assigned_to_operations`), coaching submit,
//     return and accept close their stages (`coaching_submitted`,
//     `coaching_returned`, `coaching_accepted`), `saveCoachingDraft` and the
//     corrections change nothing, `adminReopen` withdraws the open attempt
//     (`reopened_by_admin`, none from `closed`) and opens `qa_lead_review`
//     (severity recomputed from the latest version) or `qas_rework`,
//     `deleteDraft` withdraws (`draft_deleted`), a draft without an attempt
//     has no SLA effect; Inactive programs (the same effects);
//   - SLA Attempt Model and Owner model (fields, owner per stage, ownership
//     entry flags false at open); Outcome rules (completed or withdrawn at or
//     before the deadline: `compliant` or `not_applicable`; after it:
//     `noncompliant` with breach documentation);
//   - Allowances and Alert thresholds: deadline = start + allowance,
//     dueSoonAtIso = start + allowance x 0.5, followUpAtIso = deadline + one
//     business day (9 hours) under the default alert policy;
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (Transition
// table bodies, Saving content: the patch, Corrections, Soft Delete).
//
// Times: the HAVEN calendar is 09:00 to 18:00 New York, Monday to Friday
// (EDT, UTC-4); the servers start Monday 2026-10-05 11:00 (15:00Z). Every
// expected instant below was worked out by hand from that calendar.
//
// Assumptions where no design fixes the detail:
//   - the stored record is read through the repository (the design defines
//     slaAttempts on the stored record; the read endpoints ship in slice 3);
//   - `ownerNameSnapshot` of a pool entry is the role key `qa_lead` (SLA
//     design, Owner model: "for a pool the role key");
//   - whether closing an attempt sets `releasedAtIso` on its last ownership
//     entry is not specified, so closed attempts are compared without it.
//
// Test data only. Vitest project 'api' (node environment).

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  A10_ACCOUNTS as ACC,
  CLOSE_COMMENT,
  coachingFields,
  CORRECTION_REASON,
  INSTRUCTIONS,
  openAttemptIn,
  OVERALL_COMMENT,
  prepareA10Store,
  REOPEN_REASON,
  RETURN_COACHING_REASON,
  RETURN_REASON,
  startA10Server,
} from '../../helpers/server/eval-sla-a10-server.js';

const ATT_ID = /^ATT-[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const OWN_ID = /^OWN-[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const RETURN_CODES = Object.freeze([Object.freeze({ code: 'evidence_missing', target: null })]);

const POOL = Object.freeze({ ownerKind: 'role_pool', ownerUserId: null, ownerRole: 'qa_lead', ownerNameSnapshot: 'qa_lead' });

function userOwner(account) {
  return { ownerKind: 'user', ownerUserId: account.id, ownerRole: account.role, ownerNameSnapshot: account.name };
}

const CLOSURE_FIELDS = ['closedAtIso', 'closureKind', 'closureReason', 'closedByUserId', 'outcome', 'breachedAtIso', 'breach', 'breachDocumentationStatus'];

/** An attempt without its closure fields and without releasedAtIso on its entries. */
function openingFieldsOf(attempt) {
  const copy = structuredClone(attempt);
  for (const field of CLOSURE_FIELDS) delete copy[field];
  copy.ownershipHistory = copy.ownershipHistory.map(({ releasedAtIso, ...entry }) => entry);
  return copy;
}

let server;

/** Asserts a newly opened, non-continuation attempt. */
function expectOpened(attempt, { stageType, attemptNumber, startBasis, startedAtIso, allowance, severity = null, deadlineIso, dueSoonAtIso, followUpAtIso, owner }) {
  expect(attempt.id).toMatch(ATT_ID);
  expect(attempt).toMatchObject({
    programCode: 'HAVEN',
    stageType,
    attemptNumber,
    startBasis,
    startedAtIso,
    allowanceBusinessHours: allowance,
    effectiveSeveritySnapshot: severity,
    deadlineIso,
    dueSoonAtIso,
    followUpAtIso,
    slaConfigRevisionSnapshot: 1,
    alertPolicySnapshot: { dueSoonRemainingFraction: 0.5, followUpAfterOverdueBusinessHours: null },
    chainRootAttemptId: attempt.id,
    continuesAttemptId: null,
    closedAtIso: null,
    outcome: null,
  });
  const calendar = server.calendar('HAVEN');
  expect(attempt.calendarSnapshot).toMatchObject({
    calendarId: calendar.id,
    revision: calendar.revision,
    timezone: 'America/New_York',
    businessStartLocal: '09:00',
    businessEndLocal: '18:00',
    workingDays: calendar.workingDays,
  });
  expect(attempt.ownershipHistory).toHaveLength(1);
  expect(attempt.ownershipHistory[0].id).toMatch(OWN_ID);
  expect(attempt.ownershipHistory[0]).toMatchObject({
    ...owner,
    assignedAtIso: startedAtIso,
    releasedAtIso: null,
    alreadyDueSoonAtAssignment: false,
    alreadyOverdueAtAssignment: false,
  });
}

/** Asserts a closed attempt that needed no breach documentation. */
function expectClosed(attempt, { closureKind = 'completed', closureReason, closedAtIso, closedByUserId, outcome = closureKind === 'completed' ? 'compliant' : 'not_applicable' }) {
  expect(attempt).toMatchObject({
    closedAtIso,
    closureKind,
    closureReason,
    closedByUserId,
    outcome,
    breachedAtIso: null,
    breach: null,
    breachDocumentationStatus: 'not_required',
  });
}

describe('full lifecycle on the manual clock', () => {
  // One evaluation walked through every stage. The tests share it and run in
  // order: each step asserts the slaAttempts[] elements it changes.
  let id;
  let blake;
  const opened = [];

  beforeAll(async () => {
    await prepareA10Store();
    server = await startA10Server();
    blake = await server.createHavenCareNavigator('Test Navigator Blake');
  }, 60_000);

  afterAll(async () => {
    await server?.close();
    server = null;
  });

  // @spec SLA-STAGE-001
  it('a draft created without an encounter has no attempt; the first save holding the encounter opens qas_submission (first_save, the saving QAS)', async () => {
    const draft = await server.createDraft({ severity: 'high', encounter: false });
    id = draft.id;
    expect(draft.slaAttempts).toEqual([]);

    server.at('2026-10-05T11:30');
    const { record } = await server.step('qas', id, 'update', { content: { encounterLocal: '2026-10-02T09:30' } });
    expect(record.slaAttempts).toHaveLength(1);
    expect(record.encounterFirstEnteredAtIso).toBe('2026-10-05T15:30:00.000Z');
    expectOpened(record.slaAttempts[0], {
      stageType: 'qas_submission',
      attemptNumber: 1,
      startBasis: 'first_save',
      startedAtIso: '2026-10-05T15:30:00.000Z',
      allowance: 9,
      deadlineIso: '2026-10-06T15:30:00.000Z',
      dueSoonAtIso: '2026-10-05T20:00:00.000Z',
      followUpAtIso: '2026-10-07T15:30:00.000Z',
      owner: userOwner(ACC.qas),
    });
    opened.push(structuredClone(record.slaAttempts[0]));
  }, 60_000);

  // @spec SLA-STAGE-002
  it('later draft saves that change the encounter and Care Navigator or clear a field leave every attempt and deadline unchanged', async () => {
    const before = server.attempts(id);
    server.at('2026-10-05T12:00');
    const first = await server.step('qas', id, 'update', {
      content: { encounterLocal: '2026-10-02T11:00', careNavigatorId: blake.id, overallComment: null },
    });
    expect(first.record.content.careNavigatorId).toBe(blake.id);
    expect(first.record.slaAttempts).toEqual(before);

    server.at('2026-10-05T12:30');
    const second = await server.step('qas', id, 'update', { content: { overallComment: OVERALL_COMMENT } });
    expect(second.record.slaAttempts).toEqual(before);
  }, 60_000);

  // @spec SLA-STAGE-004, SLA-STAGE-006
  it('submit closes qas_submission (completed, submitted) and opens qa_lead_review for the pool sized High from the submitted version (9 hours)', async () => {
    expect(server.slaConfig('HAVEN').allowancesBusinessHours.qa_lead_review).toEqual({ critical: 2, high: 9, medium: 18, meets_standard: 18 });
    server.at('2026-10-05T13:00');
    const { record } = await server.step('qas', id, 'submit', { configRevision: await server.configRevision() });
    expect(record.status).toBe('submitted');
    expect(record.slaAttempts).toHaveLength(2);
    expectClosed(record.slaAttempts[0], { closureReason: 'submitted', closedAtIso: '2026-10-05T17:00:00.000Z', closedByUserId: ACC.qas.id });
    expectOpened(record.slaAttempts[1], {
      stageType: 'qa_lead_review',
      attemptNumber: 1,
      startBasis: 'transition',
      startedAtIso: '2026-10-05T17:00:00.000Z',
      allowance: 9,
      severity: 'high',
      deadlineIso: '2026-10-06T17:00:00.000Z',
      dueSoonAtIso: '2026-10-05T21:30:00.000Z',
      followUpAtIso: '2026-10-07T17:00:00.000Z',
      owner: POOL,
    });
    opened.push(structuredClone(record.slaAttempts[1]));
  }, 60_000);

  // @spec SLA-STAGE-008, EVAL-REC-008
  it('returnForRework closes the review (returned_for_rework) and opens qas_rework for the default owner, the QAS of the latest QAS-stage attempt', async () => {
    server.at('2026-10-05T14:00');
    const { record } = await server.step('qaLead', id, 'returnForRework', { reason: RETURN_REASON, returnReasonCodes: RETURN_CODES });
    expect(record.status).toBe('returned');
    expect(record.slaAttempts).toHaveLength(3);
    expectClosed(record.slaAttempts[1], { closureReason: 'returned_for_rework', closedAtIso: '2026-10-05T18:00:00.000Z', closedByUserId: ACC.qaLead.id });
    expectOpened(record.slaAttempts[2], {
      stageType: 'qas_rework',
      attemptNumber: 1,
      startBasis: 'transition',
      startedAtIso: '2026-10-05T18:00:00.000Z',
      allowance: 9,
      deadlineIso: '2026-10-06T18:00:00.000Z',
      dueSoonAtIso: '2026-10-06T13:30:00.000Z',
      followUpAtIso: '2026-10-07T18:00:00.000Z',
      owner: userOwner(ACC.qas),
    });
    expect(record.assignedQasUserId).toBe(ACC.qas.id);
    opened.push(structuredClone(record.slaAttempts[2]));
  }, 60_000);

  // @spec SLA-STAGE-002
  it('a rework save that removes the High flag and changes the encounter leaves every attempt unchanged', async () => {
    const before = server.attempts(id);
    server.at('2026-10-05T14:30');
    const { record } = await server.step('qas', id, 'update', { content: { flags: { 'RF-04': null }, encounterLocal: '2026-10-02T10:15' } });
    expect(record.status).toBe('returned');
    expect(record.slaAttempts).toEqual(before);
  }, 60_000);

  // @spec SLA-STAGE-005, SLA-STAGE-006
  it('resubmit closes qas_rework (completed, resubmitted) and opens qa_lead_review sized Meets Standard from the resubmitted version (18 hours)', async () => {
    server.at('2026-10-05T15:00');
    const { record } = await server.step('qas', id, 'submit', {});
    expect(record.status).toBe('submitted');
    expect(record.slaAttempts).toHaveLength(4);
    expectClosed(record.slaAttempts[2], { closureReason: 'resubmitted', closedAtIso: '2026-10-05T19:00:00.000Z', closedByUserId: ACC.qas.id });
    expectOpened(record.slaAttempts[3], {
      stageType: 'qa_lead_review',
      attemptNumber: 2,
      startBasis: 'transition',
      startedAtIso: '2026-10-05T19:00:00.000Z',
      allowance: 18,
      severity: 'meets_standard',
      deadlineIso: '2026-10-07T19:00:00.000Z',
      dueSoonAtIso: '2026-10-06T19:00:00.000Z',
      followUpAtIso: '2026-10-08T19:00:00.000Z',
      owner: POOL,
    });
    opened.push(structuredClone(record.slaAttempts[3]));
  }, 60_000);

  // @spec SLA-STAGE-009
  it('assignToOperations closes the review (assigned_to_operations) and opens ops_coaching owned by the assignee', async () => {
    server.at('2026-10-05T16:00');
    const { record } = await server.step('qaLead', id, 'assignToOperations', { assignedOpsUserId: ACC.opsPersonnel.id, instructions: INSTRUCTIONS });
    expect(record.status).toBe('assigned_ops');
    expect(record.slaAttempts).toHaveLength(5);
    expectClosed(record.slaAttempts[3], { closureReason: 'assigned_to_operations', closedAtIso: '2026-10-05T20:00:00.000Z', closedByUserId: ACC.qaLead.id });
    expectOpened(record.slaAttempts[4], {
      stageType: 'ops_coaching',
      attemptNumber: 1,
      startBasis: 'transition',
      startedAtIso: '2026-10-05T20:00:00.000Z',
      allowance: 9,
      deadlineIso: '2026-10-06T20:00:00.000Z',
      dueSoonAtIso: '2026-10-06T15:30:00.000Z',
      followUpAtIso: '2026-10-07T20:00:00.000Z',
      owner: userOwner(ACC.opsPersonnel),
    });
    opened.push(structuredClone(record.slaAttempts[4]));
  }, 60_000);

  // @spec SLA-STAGE-010
  it('saveCoachingDraft opens and closes no attempt', async () => {
    const before = server.attempts(id);
    server.at('2026-10-05T16:30');
    const { record } = await server.step('opsPersonnel', id, 'saveCoachingDraft', { notes: 'Started the coaching notes for this call.' });
    expect(record.status).toBe('assigned_ops');
    expect(record.slaAttempts).toEqual(before);
  }, 60_000);

  // @spec SLA-STAGE-011, SLA-ALLOW-020
  it('submitCoaching closes ops_coaching (coaching_submitted) and opens qa_lead_verification for the pool with the latest version severity', async () => {
    server.at('2026-10-05T17:00');
    const { record } = await server.step('opsPersonnel', id, 'submitCoaching', coachingFields('2026-10-05'));
    expect(record.status).toBe('coaching_delivered');
    expect(record.slaAttempts).toHaveLength(6);
    expectClosed(record.slaAttempts[4], { closureReason: 'coaching_submitted', closedAtIso: '2026-10-05T21:00:00.000Z', closedByUserId: ACC.opsPersonnel.id });
    expectOpened(record.slaAttempts[5], {
      stageType: 'qa_lead_verification',
      attemptNumber: 1,
      startBasis: 'transition',
      startedAtIso: '2026-10-05T21:00:00.000Z',
      allowance: 9,
      severity: 'meets_standard',
      deadlineIso: '2026-10-06T21:00:00.000Z',
      dueSoonAtIso: '2026-10-06T16:30:00.000Z',
      followUpAtIso: '2026-10-07T21:00:00.000Z',
      owner: POOL,
    });
    opened.push(structuredClone(record.slaAttempts[5]));
  }, 60_000);

  // @spec SLA-STAGE-012
  it('returnCoaching closes verification (coaching_returned) and opens ops_coaching for the default owner, the last coach', async () => {
    server.at('2026-10-05T17:30');
    const { record } = await server.step('qaLead', id, 'returnCoaching', { reason: RETURN_COACHING_REASON });
    expect(record.status).toBe('assigned_ops');
    expect(record.slaAttempts).toHaveLength(7);
    expectClosed(record.slaAttempts[5], { closureReason: 'coaching_returned', closedAtIso: '2026-10-05T21:30:00.000Z', closedByUserId: ACC.qaLead.id });
    expectOpened(record.slaAttempts[6], {
      stageType: 'ops_coaching',
      attemptNumber: 2,
      startBasis: 'transition',
      startedAtIso: '2026-10-05T21:30:00.000Z',
      allowance: 9,
      deadlineIso: '2026-10-06T21:30:00.000Z',
      dueSoonAtIso: '2026-10-06T17:00:00.000Z',
      followUpAtIso: '2026-10-07T21:30:00.000Z',
      owner: userOwner(ACC.opsPersonnel),
    });
    opened.push(structuredClone(record.slaAttempts[6]));
  }, 60_000);

  // @spec SLA-STAGE-011, SLA-ALLOW-020
  it('a second submitCoaching the next morning opens qa_lead_verification attempt 2', async () => {
    server.at('2026-10-06T09:30');
    const { record } = await server.step('opsPersonnel', id, 'submitCoaching', coachingFields('2026-10-06'));
    expect(record.slaAttempts).toHaveLength(8);
    expectClosed(record.slaAttempts[6], { closureReason: 'coaching_submitted', closedAtIso: '2026-10-06T13:30:00.000Z', closedByUserId: ACC.opsPersonnel.id });
    expectOpened(record.slaAttempts[7], {
      stageType: 'qa_lead_verification',
      attemptNumber: 2,
      startBasis: 'transition',
      startedAtIso: '2026-10-06T13:30:00.000Z',
      allowance: 9,
      severity: 'meets_standard',
      deadlineIso: '2026-10-07T13:30:00.000Z',
      dueSoonAtIso: '2026-10-06T18:00:00.000Z',
      followUpAtIso: '2026-10-08T13:30:00.000Z',
      owner: POOL,
    });
    opened.push(structuredClone(record.slaAttempts[7]));
  }, 60_000);

  // @spec SLA-STAGE-013
  it('acceptCoaching closes verification (coaching_accepted) and opens no attempt', async () => {
    server.at('2026-10-06T10:00');
    const { record } = await server.step('qaLead', id, 'acceptCoaching', {});
    expect(record.status).toBe('closed');
    expect(record.slaAttempts).toHaveLength(8);
    expectClosed(record.slaAttempts[7], { closureReason: 'coaching_accepted', closedAtIso: '2026-10-06T14:00:00.000Z', closedByUserId: ACC.qaLead.id });
    expect(openAttemptIn(record)).toBeNull();
  }, 60_000);

  // @spec SLA-STAGE-015, SLA-STAGE-017, SLA-STAGE-027, SLA-ALLOW-007
  it('adminReopen of a closed evaluation to QA Lead Review withdraws nothing and opens qa_lead_review (transition, pool) sized from the latest version', async () => {
    const before = server.attempts(id);
    server.at('2026-10-06T10:30');
    const { record } = await server.step('admin', id, 'adminReopen', { destination: 'qa_lead_review', reason: REOPEN_REASON });
    expect(record.status).toBe('submitted');
    expect(record.slaAttempts).toHaveLength(9);
    expect(record.slaAttempts.slice(0, 8)).toEqual(before);
    expect(record.slaAttempts.filter((a) => a.closureKind === 'withdrawn')).toEqual([]);
    expectOpened(record.slaAttempts[8], {
      stageType: 'qa_lead_review',
      attemptNumber: 3,
      startBasis: 'transition',
      startedAtIso: '2026-10-06T14:30:00.000Z',
      allowance: 18,
      severity: 'meets_standard',
      deadlineIso: '2026-10-08T14:30:00.000Z',
      dueSoonAtIso: '2026-10-07T14:30:00.000Z',
      followUpAtIso: '2026-10-09T14:30:00.000Z',
      owner: POOL,
    });
    opened.push(structuredClone(record.slaAttempts[8]));
  }, 60_000);

  // @spec SLA-STAGE-009
  it('a second assignToOperations opens ops_coaching attempt 3', async () => {
    server.at('2026-10-06T11:00');
    const { record } = await server.step('qaLead', id, 'assignToOperations', { assignedOpsUserId: ACC.opsPersonnel.id });
    expect(record.slaAttempts).toHaveLength(10);
    expectClosed(record.slaAttempts[8], { closureReason: 'assigned_to_operations', closedAtIso: '2026-10-06T15:00:00.000Z', closedByUserId: ACC.qaLead.id });
    expectOpened(record.slaAttempts[9], {
      stageType: 'ops_coaching',
      attemptNumber: 3,
      startBasis: 'transition',
      startedAtIso: '2026-10-06T15:00:00.000Z',
      allowance: 9,
      deadlineIso: '2026-10-07T15:00:00.000Z',
      dueSoonAtIso: '2026-10-06T19:30:00.000Z',
      followUpAtIso: '2026-10-08T15:00:00.000Z',
      owner: userOwner(ACC.opsPersonnel),
    });
    opened.push(structuredClone(record.slaAttempts[9]));
  }, 60_000);

  // @spec SLA-STAGE-014, SLA-STAGE-016, SLA-STAGE-027
  it('adminReopen to QAS Rework withdraws ops_coaching (reopened_by_admin, not_applicable) and opens qas_rework (transition) for the assigned QAS', async () => {
    server.at('2026-10-06T11:30');
    const { record } = await server.step('admin', id, 'adminReopen', { destination: 'qas_rework', reason: REOPEN_REASON });
    expect(record.status).toBe('returned');
    expect(record.slaAttempts).toHaveLength(11);
    expectClosed(record.slaAttempts[9], {
      closureKind: 'withdrawn',
      closureReason: 'reopened_by_admin',
      closedAtIso: '2026-10-06T15:30:00.000Z',
      closedByUserId: ACC.admin.id,
      outcome: 'not_applicable',
    });
    expectOpened(record.slaAttempts[10], {
      stageType: 'qas_rework',
      attemptNumber: 2,
      startBasis: 'transition',
      startedAtIso: '2026-10-06T15:30:00.000Z',
      allowance: 9,
      deadlineIso: '2026-10-07T15:30:00.000Z',
      dueSoonAtIso: '2026-10-06T20:00:00.000Z',
      followUpAtIso: '2026-10-08T15:30:00.000Z',
      owner: userOwner(ACC.qas),
    });
    opened.push(structuredClone(record.slaAttempts[10]));
  }, 60_000);

  // @spec SLA-STAGE-005, SLA-STAGE-006
  it('the second resubmission closes qas_rework attempt 2 (resubmitted) and opens qa_lead_review attempt 4', async () => {
    server.at('2026-10-06T12:00');
    const { record } = await server.step('qas', id, 'submit', {});
    expect(record.slaAttempts).toHaveLength(12);
    expectClosed(record.slaAttempts[10], { closureReason: 'resubmitted', closedAtIso: '2026-10-06T16:00:00.000Z', closedByUserId: ACC.qas.id });
    expectOpened(record.slaAttempts[11], {
      stageType: 'qa_lead_review',
      attemptNumber: 4,
      startBasis: 'transition',
      startedAtIso: '2026-10-06T16:00:00.000Z',
      allowance: 18,
      severity: 'meets_standard',
      deadlineIso: '2026-10-08T16:00:00.000Z',
      dueSoonAtIso: '2026-10-07T16:00:00.000Z',
      followUpAtIso: '2026-10-09T16:00:00.000Z',
      owner: POOL,
    });
    opened.push(structuredClone(record.slaAttempts[11]));
  }, 60_000);

  // @spec SLA-STAGE-007
  it('closeNotEscalated closes the review (closed_not_escalated) and opens no attempt', async () => {
    server.at('2026-10-06T12:30');
    const { record } = await server.step('qaLead', id, 'closeNotEscalated', { comment: CLOSE_COMMENT });
    expect(record.status).toBe('closed');
    expect(record.slaAttempts).toHaveLength(12);
    expectClosed(record.slaAttempts[11], { closureReason: 'closed_not_escalated', closedAtIso: '2026-10-06T16:30:00.000Z', closedByUserId: ACC.qaLead.id });
    expect(openAttemptIn(record)).toBeNull();
  }, 60_000);

  // @spec SLA-STAGE-004, SLA-STAGE-005, SLA-STAGE-007, SLA-STAGE-008, SLA-STAGE-009, SLA-STAGE-011, SLA-STAGE-012, SLA-STAGE-013, SLA-STAGE-014
  it('ends with twelve attempts whose stage, closure reason and outcome follow the walk, each unchanged since it opened except for its closure', () => {
    const attempts = server.attempts(id);
    expect(attempts.map((a) => [a.stageType, a.attemptNumber, a.startBasis, a.closureKind, a.closureReason, a.outcome])).toEqual([
      ['qas_submission', 1, 'first_save', 'completed', 'submitted', 'compliant'],
      ['qa_lead_review', 1, 'transition', 'completed', 'returned_for_rework', 'compliant'],
      ['qas_rework', 1, 'transition', 'completed', 'resubmitted', 'compliant'],
      ['qa_lead_review', 2, 'transition', 'completed', 'assigned_to_operations', 'compliant'],
      ['ops_coaching', 1, 'transition', 'completed', 'coaching_submitted', 'compliant'],
      ['qa_lead_verification', 1, 'transition', 'completed', 'coaching_returned', 'compliant'],
      ['ops_coaching', 2, 'transition', 'completed', 'coaching_submitted', 'compliant'],
      ['qa_lead_verification', 2, 'transition', 'completed', 'coaching_accepted', 'compliant'],
      ['qa_lead_review', 3, 'transition', 'completed', 'assigned_to_operations', 'compliant'],
      ['ops_coaching', 3, 'transition', 'withdrawn', 'reopened_by_admin', 'not_applicable'],
      ['qas_rework', 2, 'transition', 'completed', 'resubmitted', 'compliant'],
      ['qa_lead_review', 4, 'transition', 'completed', 'closed_not_escalated', 'compliant'],
    ]);
    expect(new Set(attempts.map((a) => a.id)).size).toBe(12);
    expect(opened).toHaveLength(12);
    attempts.forEach((attempt, i) => expect(openingFieldsOf(attempt)).toEqual(openingFieldsOf(opened[i])));
  });
});

describe('single actions', () => {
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

  // @spec SLA-STAGE-003, SLA-STAGE-026, SLA-STAGE-006
  it('create with submit opens and completes qas_submission (submit, one owner entry, compliant, not_required) and sizes the review by severity: critical 2, high 9, meets_standard 18', async () => {
    const config = server.slaConfig('HAVEN').allowancesBusinessHours.qa_lead_review;
    expect([config.critical, config.high, config.meets_standard]).toEqual([2, 9, 18]);
    const cases = [
      { severity: 'critical', allowance: 2, deadlineIso: '2026-10-05T17:00:00.000Z', dueSoonAtIso: '2026-10-05T16:00:00.000Z', followUpAtIso: '2026-10-06T17:00:00.000Z' },
      { severity: 'high', allowance: 9, deadlineIso: '2026-10-06T15:00:00.000Z', dueSoonAtIso: '2026-10-05T19:30:00.000Z', followUpAtIso: '2026-10-07T15:00:00.000Z' },
      { severity: 'meets_standard', allowance: 18, deadlineIso: '2026-10-07T15:00:00.000Z', dueSoonAtIso: '2026-10-06T15:00:00.000Z', followUpAtIso: '2026-10-08T15:00:00.000Z' },
    ];
    for (const c of cases) {
      const record = await server.createSubmitted({ severity: c.severity });
      expect(record.status).toBe('submitted');
      expect(record.slaAttempts).toHaveLength(2);
      const [submission, review] = record.slaAttempts;
      expect(submission.id).toMatch(ATT_ID);
      expect(submission).toMatchObject({
        programCode: 'HAVEN',
        stageType: 'qas_submission',
        attemptNumber: 1,
        startBasis: 'submit',
        startedAtIso: '2026-10-05T15:00:00.000Z',
        allowanceBusinessHours: 9,
        deadlineIso: '2026-10-06T15:00:00.000Z',
        dueSoonAtIso: '2026-10-05T19:30:00.000Z',
        followUpAtIso: '2026-10-07T15:00:00.000Z',
        chainRootAttemptId: submission.id,
        continuesAttemptId: null,
      });
      expect(submission.ownershipHistory).toHaveLength(1);
      expect(submission.ownershipHistory[0]).toMatchObject({
        ...userOwner(ACC.qas),
        assignedAtIso: '2026-10-05T15:00:00.000Z',
        alreadyDueSoonAtAssignment: false,
        alreadyOverdueAtAssignment: false,
      });
      expectClosed(submission, { closureReason: 'submitted', closedAtIso: '2026-10-05T15:00:00.000Z', closedByUserId: ACC.qas.id });
      expectOpened(review, {
        stageType: 'qa_lead_review',
        attemptNumber: 1,
        startBasis: 'transition',
        startedAtIso: '2026-10-05T15:00:00.000Z',
        allowance: c.allowance,
        severity: c.severity,
        deadlineIso: c.deadlineIso,
        dueSoonAtIso: c.dueSoonAtIso,
        followUpAtIso: c.followUpAtIso,
        owner: POOL,
      });
    }
  }, 60_000);

  // @spec SLA-STAGE-019
  it('deleteDraft of a draft with an open qas_submission withdraws it (draft_deleted, not_applicable, closed by the QAS)', async () => {
    const draft = await server.createDraft();
    expect(draft.slaAttempts).toHaveLength(1);
    const before = draft.slaAttempts[0];
    server.at('2026-10-05T12:00');
    const { record } = await server.step('qas', draft.id, 'deleteDraft', {});
    expect(record.deleted).not.toBeNull();
    expect(record.slaAttempts).toHaveLength(1);
    expectClosed(record.slaAttempts[0], {
      closureKind: 'withdrawn',
      closureReason: 'draft_deleted',
      closedAtIso: '2026-10-05T16:00:00.000Z',
      closedByUserId: ACC.qas.id,
      outcome: 'not_applicable',
    });
    expect(openingFieldsOf(record.slaAttempts[0])).toEqual(openingFieldsOf(before));
  }, 60_000);

  // @spec SLA-STAGE-020
  it('deleteDraft of a draft without an encounter makes no SLA change', async () => {
    const draft = await server.createDraft({ encounter: false });
    server.at('2026-10-05T12:00');
    const { record } = await server.step('qas', draft.id, 'deleteDraft', {});
    expect(record.deleted).not.toBeNull();
    expect(record.slaAttempts).toEqual([]);
  }, 60_000);

  // @spec SLA-STAGE-018
  it('correctEncounter and correctCareNavigator in submitted and assigned_ops change no attempt or deadline', async () => {
    const blake = await server.createHavenCareNavigator('Test Navigator Blake');
    const submitted = await server.createSubmitted();
    const id = submitted.id;
    const atSubmit = server.attempts(id);

    server.at('2026-10-05T11:30');
    const encounter = await server.step('qaLead', id, 'correctEncounter', { encounterLocal: '2026-10-02T13:00', reason: CORRECTION_REASON });
    expect(encounter.record.content.encounterLocal).toBe('2026-10-02T13:00');
    expect(encounter.record.slaAttempts).toEqual(atSubmit);
    const navigator = await server.step('admin', id, 'correctCareNavigator', { careNavigatorId: blake.id, reason: CORRECTION_REASON });
    expect(navigator.record.content.careNavigatorId).toBe(blake.id);
    expect(navigator.record.slaAttempts).toEqual(atSubmit);

    server.at('2026-10-05T12:00');
    await server.step('qaLead', id, 'assignToOperations', { assignedOpsUserId: ACC.opsPersonnel.id });
    const atAssign = server.attempts(id);
    server.at('2026-10-05T12:30');
    const again = await server.step('qaLead', id, 'correctEncounter', { encounterLocal: '2026-10-02T14:00', reason: CORRECTION_REASON });
    expect(again.record.status).toBe('assigned_ops');
    expect(again.record.slaAttempts).toEqual(atAssign);
  }, 60_000);

  // @spec SLA-STAGE-009, SLA-STAGE-013
  it('bulkAssignToOperations and bulkAcceptCoaching apply the single-item SLA effects to each item', async () => {
    const one = await server.createSubmitted();
    const two = await server.createSubmitted();
    const items = () => [one.id, two.id].map((id) => ({ id, baseVersion: server.versionOf(id) }));

    server.at('2026-10-05T11:30');
    const assigned = await server.bulk('qaLead', 'bulkAssignToOperations', { items: items(), assignedOpsUserId: ACC.opsPersonnel.id });
    expect(assigned.status, assigned.text).toBe(200);
    for (const id of [one.id, two.id]) {
      const record = server.stored(id);
      expect(record.status).toBe('assigned_ops');
      expectClosed(record.slaAttempts[1], { closureReason: 'assigned_to_operations', closedAtIso: '2026-10-05T15:30:00.000Z', closedByUserId: ACC.qaLead.id });
      expectOpened(record.slaAttempts[2], {
        stageType: 'ops_coaching',
        attemptNumber: 1,
        startBasis: 'transition',
        startedAtIso: '2026-10-05T15:30:00.000Z',
        allowance: 9,
        deadlineIso: '2026-10-06T15:30:00.000Z',
        dueSoonAtIso: '2026-10-05T20:00:00.000Z',
        followUpAtIso: '2026-10-07T15:30:00.000Z',
        owner: userOwner(ACC.opsPersonnel),
      });
    }

    server.at('2026-10-05T12:00');
    for (const id of [one.id, two.id]) await server.step('opsPersonnel', id, 'submitCoaching', coachingFields('2026-10-05'));
    server.at('2026-10-05T12:30');
    const accepted = await server.bulk('qaLead', 'bulkAcceptCoaching', { items: items() });
    expect(accepted.status, accepted.text).toBe(200);
    for (const id of [one.id, two.id]) {
      const record = server.stored(id);
      expect(record.status).toBe('closed');
      expect(record.slaAttempts).toHaveLength(4);
      expectClosed(record.slaAttempts[3], { closureReason: 'coaching_accepted', closedAtIso: '2026-10-05T16:30:00.000Z', closedByUserId: ACC.qaLead.id });
      expect(openAttemptIn(record)).toBeNull();
    }
  }, 60_000);

  // @spec SLA-STAGE-008, SLA-STAGE-012, SLA-STAGE-016, EVAL-REC-008, SLA-OWNER-018
  it('a chosen nextStageOwnerUserId owns the qas_rework or ops_coaching attempt it opens and becomes the matching assignee', async () => {
    const returned = await server.createSubmitted();
    server.at('2026-10-05T11:30');
    const rework = await server.step('qaLead', returned.id, 'returnForRework', {
      reason: RETURN_REASON,
      returnReasonCodes: RETURN_CODES,
      nextStageOwnerUserId: ACC.qas2.id,
    });
    expect(openAttemptIn(rework.record)).toMatchObject({ stageType: 'qas_rework', startBasis: 'transition' });
    expect(openAttemptIn(rework.record).ownershipHistory).toEqual([expect.objectContaining(userOwner(ACC.qas2))]);
    expect(rework.record.assignedQasUserId).toBe(ACC.qas2.id);
    expect(rework.record.qasUserId).toBe(ACC.qas.id);

    const coached = await server.createSubmitted();
    await server.step('qaLead', coached.id, 'assignToOperations', { assignedOpsUserId: ACC.opsPersonnel.id });
    server.at('2026-10-05T12:00');
    await server.step('opsPersonnel', coached.id, 'submitCoaching', coachingFields('2026-10-05'));
    server.at('2026-10-05T12:30');
    const back = await server.step('qaLead', coached.id, 'returnCoaching', { reason: RETURN_COACHING_REASON, nextStageOwnerUserId: ACC.ops2.id });
    const ops = openAttemptIn(back.record);
    expect(ops).toMatchObject({ stageType: 'ops_coaching', attemptNumber: 2, startBasis: 'transition', startedAtIso: '2026-10-05T16:30:00.000Z' });
    expect(ops.ownershipHistory).toEqual([expect.objectContaining(userOwner(ACC.ops2))]);
    expect(back.record.assignedOpsUserId).toBe(ACC.ops2.id);
    expect(back.record.opsAssigneeUserIds).toEqual([ACC.opsPersonnel.id, ACC.ops2.id]);

    server.at('2026-10-05T13:00');
    const reopened = await server.step('admin', coached.id, 'adminReopen', {
      destination: 'qas_rework',
      reason: REOPEN_REASON,
      nextStageOwnerUserId: ACC.qas2.id,
    });
    const withdrawn = reopened.record.slaAttempts.find((a) => a.id === ops.id);
    expectClosed(withdrawn, {
      closureKind: 'withdrawn',
      closureReason: 'reopened_by_admin',
      closedAtIso: '2026-10-05T17:00:00.000Z',
      closedByUserId: ACC.admin.id,
      outcome: 'not_applicable',
    });
    const reworkAttempt = openAttemptIn(reopened.record);
    expect(reworkAttempt).toMatchObject({ stageType: 'qas_rework', attemptNumber: 1, startBasis: 'transition', startedAtIso: '2026-10-05T17:00:00.000Z' });
    expect(reworkAttempt.ownershipHistory).toEqual([expect.objectContaining(userOwner(ACC.qas2))]);
    expect(reopened.record.assignedQasUserId).toBe(ACC.qas2.id);
  }, 60_000);

  // @spec SLA-STAGE-028, SLA-BREACH-027
  it('while the program is inactive, assignToOperations and an overdue submitCoaching apply the same attempt, owner, outcome and breach effects', async () => {
    const submitted = await server.createSubmitted();
    const id = submitted.id;
    await server.editRecord('programs', 'HAVEN', (program) => ({ ...program, status: 'inactive' }), 'program.deactivated');
    expect(server.repo.get('programs', 'HAVEN').status).toBe('inactive');

    server.at('2026-10-05T11:30');
    const assigned = await server.step('qaLead', id, 'assignToOperations', { assignedOpsUserId: ACC.opsPersonnel.id });
    expectClosed(assigned.record.slaAttempts[1], { closureReason: 'assigned_to_operations', closedAtIso: '2026-10-05T15:30:00.000Z', closedByUserId: ACC.qaLead.id });
    const ops = assigned.record.slaAttempts[2];
    expectOpened(ops, {
      stageType: 'ops_coaching',
      attemptNumber: 1,
      startBasis: 'transition',
      startedAtIso: '2026-10-05T15:30:00.000Z',
      allowance: 9,
      deadlineIso: '2026-10-06T15:30:00.000Z',
      dueSoonAtIso: '2026-10-05T20:00:00.000Z',
      followUpAtIso: '2026-10-07T15:30:00.000Z',
      owner: userOwner(ACC.opsPersonnel),
    });

    server.at('2026-10-06T12:00');
    const missing = await server.act('opsPersonnel', id, 'submitCoaching', { baseVersion: server.versionOf(id), ...coachingFields('2026-10-06') });
    expectErrorEnvelope(missing, {
      status: 422,
      code: 'BREACH_DOCUMENTATION_REQUIRED',
      details: { attemptId: ops.id, stageType: 'ops_coaching', deadlineIso: '2026-10-06T15:30:00.000Z', breachedAtIso: '2026-10-06T15:30:00.000Z' },
    });
    expect(server.stored(id).slaAttempts).toEqual(assigned.record.slaAttempts);

    const breach = server.breachWith('Workload');
    const { record } = await server.step('opsPersonnel', id, 'submitCoaching', { ...coachingFields('2026-10-06'), breach });
    expect(record.status).toBe('coaching_delivered');
    expect(record.slaAttempts[2]).toMatchObject({
      closedAtIso: '2026-10-06T16:00:00.000Z',
      closureKind: 'completed',
      closureReason: 'coaching_submitted',
      closedByUserId: ACC.opsPersonnel.id,
      outcome: 'noncompliant',
      breachedAtIso: '2026-10-06T15:30:00.000Z',
      breachDocumentationStatus: 'documented',
      breach: {
        breachCategoryId: breach.breachCategoryId,
        categoryLabelSnapshot: 'Workload',
        explanation: breach.explanation,
        documentedByUserId: ACC.opsPersonnel.id,
        documentedAtIso: '2026-10-06T16:00:00.000Z',
      },
    });
    expect(openAttemptIn(record)).toMatchObject({ stageType: 'qa_lead_verification', startedAtIso: '2026-10-06T16:00:00.000Z', allowanceBusinessHours: 9 });
    const breached = server.auditWith('evaluation.sla_breached', id);
    expect(breached).toHaveLength(1);
    expect(breached[0].details).toMatchObject({ attemptId: ops.id, chainRootAttemptId: ops.id, stageType: 'ops_coaching', deadlineIso: '2026-10-06T15:30:00.000Z', breachedAtIso: '2026-10-06T15:30:00.000Z' });
    expect(server.repo.get('programs', 'HAVEN').status).toBe('inactive');
  }, 60_000);
});
