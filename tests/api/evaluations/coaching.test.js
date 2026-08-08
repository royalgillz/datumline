// @vitest-environment node
//
// API tests for the evaluation coaching loop (sub-slice 2e): saveCoachingDraft,
// submitCoaching, returnCoaching and acceptCoaching on the real EVAL, SLA,
// MDATA and IAM components, through signed-in session clients, temporary
// stores and a manual clock.
//
// Expected behavior comes from
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (Lifecycle
// State Machine and its transition table; Counting Rule; Coaching Loop; The
// Evaluation Record, Identity and responsibility and Workflow and history
// collections) and docs/intent/sla/sla-design.md (SLA Attempt Model, Owner
// model, Allowances: ops_coaching and qa_lead_verification 9 business hours;
// calendar 09:00 to 18:00 America/New_York, Monday to Friday).
//
// Timeline of the default flow (eval-coaching-server.js, DEFAULT_STEP_ISOS),
// Monday 2026-10-05 in New York (EDT, UTC-4):
//   10:00 the QAS creates and submits (rating 5, meets_standard);
//   11:00 the QA Lead assigns to Operations (ops_coaching opens; deadline
//         11:00 to 18:00 Monday is 7 hours, plus 2 hours Tuesday, so
//         Tuesday 11:00, 2026-10-06T15:00:00.000Z);
//   12:00 the coach submits (qa_lead_verification opens; deadline 6 hours
//         Monday plus 3 hours Tuesday, so Tuesday 12:00,
//         2026-10-06T16:00:00.000Z);
//   13:00 the QA Lead accepts.
//
// Test data only: every name, MRN and comment below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  ACCEPT_COMMENT,
  attemptsOf,
  COACH_ACCOUNTS,
  COACHING_FIELDS,
  currentOwnerOf,
  DEFAULT_STEP_ISOS,
  HIS_ID_RE,
  openAttemptOf,
  prepareCoachingStore,
  startCoachingServer,
} from '../../helpers/server/eval-coaching-server.js';

const OPS1 = COACH_ACCOUNTS.opsPersonnel;
const OPS2 = COACH_ACCOUNTS.ops2;
const QA_LEAD = COACH_ACCOUNTS.qaLead;

const RESPONSE_KEYS = [
  'attemptNumber',
  'careNavigatorResponse',
  'coachingDeliveredDate',
  'correctiveAction',
  'expectedImprovement',
  'id',
  'notes',
  'savedAtIso',
  'status',
  'submittedAtIso',
  'submittedByUserId',
  'supportingNotes',
];

const DRAFT_FIELDS = Object.freeze({
  notes: 'First pass: listened to the call together and marked the greeting.',
  correctiveAction: 'Read the verification script aloud before each call this week.',
  expectedImprovement: 'Greeting and verification complete on the next five calls.',
  coachingDeliveredDate: '2026-10-05',
  supportingNotes: 'Navigator asked for the script as a printout.',
  careNavigatorResponse: Object.freeze({ kind: 'disagreed', comment: 'Navigator felt the caller rushed the greeting.' }),
});

const RETURN_REASON = 'Add the corrective action the instructions asked for.';

let document;
const servers = [];

beforeAll(async () => {
  document = await prepareCoachingStore();
});

afterEach(async () => {
  const open = servers.splice(0);
  await Promise.allSettled(open.map((s) => s.close()));
});

async function start() {
  const server = await startCoachingServer(document);
  servers.push(server);
  return server;
}

function coachingFieldsOf(response) {
  const { notes, correctiveAction, expectedImprovement, coachingDeliveredDate, supportingNotes, careNavigatorResponse } = response;
  return { notes, correctiveAction, expectedImprovement, coachingDeliveredDate, supportingNotes, careNavigatorResponse };
}

function plainFields(fields) {
  return { ...fields, careNavigatorResponse: { ...fields.careNavigatorResponse } };
}

describe('assignToOperations opens the first coaching response', () => {
  // @spec EVAL-COACH-002, EVAL-COACH-003, EVAL-REC-009
  it('allocates a HIS- response at attempt 1 with savedAtIso null and records the assignee in opsAssigneeUserIds', async () => {
    const server = await start();
    const stored = await server.driveTo('assigned_ops');

    expect(stored.status).toBe('assigned_ops');
    expect(stored.assignedOpsUserId).toBe(OPS1.id);
    expect(stored.opsAssigneeUserIds).toEqual([OPS1.id]);
    expect(stored.coachingHistory ?? []).toEqual([]);
    expect(stored.coachingResponse.id).toMatch(HIS_ID_RE);
    expect(stored.coachingResponse).toMatchObject({
      attemptNumber: 1,
      status: 'draft',
      savedAtIso: null,
      submittedAtIso: null,
      submittedByUserId: null,
    });

    const coaching = attemptsOf(stored, 'ops_coaching');
    expect(coaching).toHaveLength(1);
    expect(coaching[0]).toMatchObject({ startedAtIso: DEFAULT_STEP_ISOS.assign, closedAtIso: null, deadlineIso: '2026-10-06T15:00:00.000Z' });
    expect(currentOwnerOf(coaching[0])).toMatchObject({ ownerKind: 'user', ownerUserId: OPS1.id });
  });
});

describe('saveCoachingDraft', () => {
  // @spec EVAL-STATE-008, EVAL-COACH-005, EVAL-COACH-011, EVAL-COUNT-006, EVAL-REC-044
  it('stores the draft with savedAtIso equal to the clock, keeps assigned_ops and changes no SLA attempt or validation', async () => {
    const server = await start();
    const before = await server.driveTo('assigned_ops');
    const saveIso = '2026-10-05T15:30:00.000Z';
    server.setClock(saveIso);

    const res = await server.act('opsPersonnel', before.id, 'saveCoachingDraft', structuredClone(DRAFT_FIELDS));
    expectActionEnvelope(res, { status: 200, primary: { id: before.id, version: before.version + 1 } });

    const after = server.record(before.id);
    expect(after.status).toBe('assigned_ops');
    expect(after.version).toBe(before.version + 1);
    expect(Object.keys(after.coachingResponse).sort()).toEqual(RESPONSE_KEYS);
    expect(after.coachingResponse).toEqual({
      id: before.coachingResponse.id,
      attemptNumber: 1,
      status: 'draft',
      ...plainFields(DRAFT_FIELDS),
      savedAtIso: saveIso,
      submittedAtIso: null,
      submittedByUserId: null,
    });
    // Operations records the Care Navigator's response; Care Navigators do not sign in.
    expect(after.coachingResponse.careNavigatorResponse).toEqual({ kind: 'disagreed', comment: 'Navigator felt the caller rushed the greeting.' });

    // No SLA effect: the attempts are exactly as they were.
    expect(after.slaAttempts).toEqual(before.slaAttempts);
    expect(openAttemptOf(after)).toMatchObject({ stageType: 'ops_coaching', closedAtIso: null });

    // Coaching actions leave validation unchanged.
    expect(after.validation).toEqual(before.validation);
    expect(after.validation).toMatchObject({
      counted: true,
      validatedVersionNumber: 1,
      validatedByUserId: QA_LEAD.id,
      validatedAtIso: DEFAULT_STEP_ISOS.assign,
      basis: 'qa_lead_decision',
    });
    expect(after.assignedOpsUserId).toBe(OPS1.id);
  });

  // @spec UI-PAGE-PANEL-043
  it('accepts an emptied Care Navigator response comment sent as an empty string and stores it as null, clearing the saved comment', async () => {
    const server = await start();
    const before = await server.driveTo('assigned_ops');
    server.setClock('2026-10-05T15:30:00.000Z');
    await server.act('opsPersonnel', before.id, 'saveCoachingDraft', structuredClone(DRAFT_FIELDS));
    expect(server.record(before.id).coachingResponse.careNavigatorResponse.comment).toBe(DRAFT_FIELDS.careNavigatorResponse.comment);

    server.setClock('2026-10-05T15:40:00.000Z');
    const res = await server.act('opsPersonnel', before.id, 'saveCoachingDraft', { ...structuredClone(DRAFT_FIELDS), careNavigatorResponse: { kind: 'disagreed', comment: '' } });
    expectActionEnvelope(res, { status: 200, primary: { id: before.id } });
    expect(server.record(before.id).coachingResponse.careNavigatorResponse).toEqual({ kind: 'disagreed', comment: null });
  });

  // @spec EVAL-COACH-005
  it('moves savedAtIso to the time of each later save on the same attempt', async () => {
    const server = await start();
    const stored = await server.driveTo('assigned_ops');
    server.setClock('2026-10-05T15:10:00.000Z');
    expect((await server.act('opsPersonnel', stored.id, 'saveCoachingDraft', structuredClone(DRAFT_FIELDS))).status).toBe(200);
    server.setClock('2026-10-05T15:45:00.000Z');
    const second = await server.act('opsPersonnel', stored.id, 'saveCoachingDraft', { ...structuredClone(DRAFT_FIELDS), notes: 'Second pass: added the hold script.' });
    expect(second.status).toBe(200);

    const after = server.record(stored.id);
    expect(after.coachingResponse).toMatchObject({ attemptNumber: 1, status: 'draft', notes: 'Second pass: added the hold script.', savedAtIso: '2026-10-05T15:45:00.000Z' });
    expect(after.slaAttempts).toEqual(stored.slaAttempts);
  });
});

// Evaluation-workflow design, EvaluationSummary: coachingDraftSavedAtIso is
// the savedAtIso of a coaching response whose status is draft, else null, so
// the oversight views can show "Draft in progress" (EVAL-COACH-006).
describe('coachingDraftSavedAtIso on the list row', () => {
  async function rowAs(server, key, id) {
    const res = await (await server.clientFor(key)).get('/api/evaluations', { query: { ids: id } });
    expect(res.status).toBe(200);
    return res.body.data.find((row) => row.id === id);
  }

  // @spec EVAL-API-014, EVAL-COACH-006
  it('is null until a coaching draft is saved, then the save time, for a lead and for the coach', async () => {
    const server = await start();
    const stored = await server.driveTo('assigned_ops');
    expect((await rowAs(server, 'qaLead', stored.id)).coachingDraftSavedAtIso).toBeNull();

    const saveIso = '2026-10-05T15:30:00.000Z';
    server.setClock(saveIso);
    expect((await server.act('opsPersonnel', stored.id, 'saveCoachingDraft', structuredClone(DRAFT_FIELDS))).status).toBe(200);
    for (const key of ['qaLead', 'admin', 'opsPersonnel']) {
      const row = await rowAs(server, key, stored.id);
      expect(row.coachingDraftSavedAtIso, key).toBe(saveIso);
      // The row carries the flag only, never the response text.
      expect(JSON.stringify(row), key).not.toContain(DRAFT_FIELDS.notes);
    }
  });

  // @spec EVAL-API-014
  it('is null again once the coaching is submitted', async () => {
    const server = await start();
    const stored = await server.driveTo('assigned_ops');
    expect((await server.act('opsPersonnel', stored.id, 'saveCoachingDraft', structuredClone(DRAFT_FIELDS))).status).toBe(200);
    expect((await server.act('opsPersonnel', stored.id, 'submitCoaching', structuredClone(COACHING_FIELDS))).status).toBe(200);
    expect(server.record(stored.id).status).toBe('coaching_delivered');
    expect((await rowAs(server, 'qaLead', stored.id)).coachingDraftSavedAtIso).toBeNull();
  });
});

describe('submitCoaching', () => {
  // @spec EVAL-STATE-009, EVAL-COACH-010, EVAL-COACH-011, EVAL-COACH-019, EVAL-COUNT-006, EVAL-CHECK-009
  it('freezes the response as submitted, completes ops_coaching, opens a pool-owned qa_lead_verification and keeps the coach as assignedOpsUserId', async () => {
    const server = await start();
    const before = await server.driveTo('assigned_ops');
    server.setClock(DEFAULT_STEP_ISOS.submit);

    const res = await server.act('opsPersonnel', before.id, 'submitCoaching', structuredClone(COACHING_FIELDS));
    expectActionEnvelope(res, { status: 200, primary: { id: before.id, version: before.version + 1 } });

    const after = server.record(before.id);
    expect(after.status).toBe('coaching_delivered');
    expect(after.coachingResponse).toEqual({
      id: before.coachingResponse.id,
      attemptNumber: 1,
      status: 'submitted',
      ...plainFields(COACHING_FIELDS),
      savedAtIso: null,
      submittedAtIso: DEFAULT_STEP_ISOS.submit,
      submittedByUserId: OPS1.id,
    });
    expect(after.coachingResponse.careNavigatorResponse).toEqual({ kind: 'acknowledged', comment: 'Navigator agreed to use the checklist.' });

    const [coaching] = attemptsOf(after, 'ops_coaching');
    expect(coaching).toMatchObject({
      closedAtIso: DEFAULT_STEP_ISOS.submit,
      closureKind: 'completed',
      closureReason: 'coaching_submitted',
      closedByUserId: OPS1.id,
      outcome: 'compliant',
      breach: null,
      breachDocumentationStatus: 'not_required',
    });

    const verification = attemptsOf(after, 'qa_lead_verification');
    expect(verification).toHaveLength(1);
    expect(openAttemptOf(after).id).toBe(verification[0].id);
    expect(verification[0]).toMatchObject({
      startedAtIso: DEFAULT_STEP_ISOS.submit,
      deadlineIso: '2026-10-06T16:00:00.000Z',
      allowanceBusinessHours: 9,
      closedAtIso: null,
    });
    expect(currentOwnerOf(verification[0])).toMatchObject({ ownerKind: 'role_pool', ownerUserId: null, ownerRole: 'qa_lead' });

    // The coach stays recorded while the QA Lead pool owns the open stage.
    expect(after.assignedOpsUserId).toBe(OPS1.id);
    expect(after.opsAssigneeUserIds).toEqual([OPS1.id]);
    expect(after.validation).toEqual(before.validation);
  });

  // @spec EVAL-COACH-007
  it('answers 422 VALIDATION_FAILED on notes, correctiveAction and coachingDeliveredDate, each on its own path and all three together, changing nothing', async () => {
    const server = await start();
    const stored = await server.driveTo('assigned_ops');
    server.setClock(DEFAULT_STEP_ISOS.submit);
    await server.clientFor('opsPersonnel'); // signing in writes a session; take the store revision after it
    const revBefore = server.repo.storeRev();

    for (const missing of ['notes', 'correctiveAction', 'coachingDeliveredDate']) {
      const body = structuredClone(COACHING_FIELDS);
      delete body[missing];
      const res = await server.act('opsPersonnel', stored.id, 'submitCoaching', body);
      expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: [missing] });
    }

    const rest = structuredClone(COACHING_FIELDS);
    delete rest.notes;
    delete rest.correctiveAction;
    delete rest.coachingDeliveredDate;
    const all = await server.act('opsPersonnel', stored.id, 'submitCoaching', rest);
    expectErrorEnvelope(all, { status: 422, code: 'VALIDATION_FAILED', fields: ['notes', 'correctiveAction', 'coachingDeliveredDate'] });

    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.record(stored.id)).toEqual(stored);
  });

  // @spec EVAL-COACH-008
  it('rejects a coachingDeliveredDate that is still in the future in America/New_York although the UTC date has turned', async () => {
    const server = await start();
    const stored = await server.driveTo('assigned_ops');
    // 2026-10-06T02:30Z is 22:30 on Monday 2026-10-05 in New York.
    server.setClock('2026-10-06T02:30:00.000Z');

    const future = await server.act('opsPersonnel', stored.id, 'submitCoaching', { ...structuredClone(COACHING_FIELDS), coachingDeliveredDate: '2026-10-06' });
    expectErrorEnvelope(future, { status: 422, code: 'VALIDATION_FAILED', fields: ['coachingDeliveredDate'] });
    expect(server.record(stored.id).version).toBe(stored.version);

    const today = await server.act('opsPersonnel', stored.id, 'submitCoaching', { ...structuredClone(COACHING_FIELDS), coachingDeliveredDate: '2026-10-05' });
    expect(today.status).toBe(200);
    expect(server.record(stored.id)).toMatchObject({ status: 'coaching_delivered', coachingResponse: { coachingDeliveredDate: '2026-10-05' } });
  });

  // @spec EVAL-COACH-009
  it('rejects a coachingDeliveredDate before the date of the assignToOperations decision and accepts that date itself', async () => {
    const server = await start();
    const stored = await server.driveTo('assigned_ops');
    server.setClock(DEFAULT_STEP_ISOS.submit);

    const early = await server.act('opsPersonnel', stored.id, 'submitCoaching', { ...structuredClone(COACHING_FIELDS), coachingDeliveredDate: '2026-10-04' });
    expectErrorEnvelope(early, { status: 422, code: 'VALIDATION_FAILED', fields: ['coachingDeliveredDate'] });
    expect(server.record(stored.id).version).toBe(stored.version);

    const sameDay = await server.act('opsPersonnel', stored.id, 'submitCoaching', { ...structuredClone(COACHING_FIELDS), coachingDeliveredDate: '2026-10-05' });
    expect(sameDay.status).toBe(200);
    expect(server.record(stored.id).status).toBe('coaching_delivered');
  });

  // @spec EVAL-COACH-004
  it('stores the breach documentation of an overdue ops_coaching attempt on the attempt, never in coachingResponse', async () => {
    const server = await start();
    const stored = await server.driveTo('assigned_ops');
    // Wednesday 2026-10-07, 10:00 in New York: past the Tuesday 11:00 deadline.
    const lateIso = '2026-10-07T14:00:00.000Z';
    server.setClock(lateIso);
    const category = server.breachCategory();
    const breach = { breachCategoryId: category.id, explanation: 'Navigator was on leave until Wednesday morning.' };

    const without = await server.act('opsPersonnel', stored.id, 'submitCoaching', { ...structuredClone(COACHING_FIELDS), coachingDeliveredDate: '2026-10-07' });
    expectErrorEnvelope(without, { status: 422, code: 'BREACH_DOCUMENTATION_REQUIRED' });

    const res = await server.act('opsPersonnel', stored.id, 'submitCoaching', { ...structuredClone(COACHING_FIELDS), coachingDeliveredDate: '2026-10-07', breach });
    expect(res.status).toBe(200);

    const after = server.record(stored.id);
    const [coaching] = attemptsOf(after, 'ops_coaching');
    expect(coaching).toMatchObject({
      deadlineIso: '2026-10-06T15:00:00.000Z',
      closedAtIso: lateIso,
      closureReason: 'coaching_submitted',
      outcome: 'noncompliant',
      breachedAtIso: '2026-10-06T15:00:00.000Z',
      breachDocumentationStatus: 'documented',
      breach: {
        breachCategoryId: category.id,
        categoryLabelSnapshot: category.label,
        explanation: 'Navigator was on leave until Wednesday morning.',
        documentedByUserId: OPS1.id,
        documentedAtIso: lateIso,
      },
    });
    expect(Object.keys(after.coachingResponse).sort()).toEqual(RESPONSE_KEYS);
    expect(JSON.stringify(after.coachingResponse)).not.toContain(category.id);
    expect(JSON.stringify(after.coachingResponse)).not.toContain('Navigator was on leave');
  });
});

describe('returnCoaching', () => {
  // @spec EVAL-COACH-012
  it('answers 422 VALIDATION_FAILED on reason for a reason of 9 characters and changes nothing', async () => {
    const server = await start();
    const stored = await server.driveTo('coaching_delivered');
    const revBefore = server.repo.storeRev();

    const res = await server.act('qaLead', stored.id, 'returnCoaching', { reason: 'Too short' });
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['reason'] });
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.record(stored.id)).toEqual(stored);
  });

  // @spec EVAL-STATE-010, EVAL-COACH-002, EVAL-COACH-003, EVAL-COACH-013, EVAL-COACH-014, EVAL-COACH-015, EVAL-COUNT-006, EVAL-REC-009, EVAL-REC-036
  it('moves the response into coachingHistory, starts attempt 2 with a new id and copied fields, and reopens ops_coaching for the same coach', async () => {
    const server = await start();
    const before = await server.driveTo('coaching_delivered');
    const returnIso = '2026-10-05T16:30:00.000Z';
    server.setClock(returnIso);

    const res = await server.act('qaLead', before.id, 'returnCoaching', { reason: RETURN_REASON });
    expectActionEnvelope(res, { status: 200, primary: { id: before.id, version: before.version + 1 } });

    const after = server.record(before.id);
    expect(after.status).toBe('assigned_ops');

    // The returned response, kept with its own id.
    expect(after.coachingHistory).toEqual([
      {
        ...before.coachingResponse,
        endedKind: 'returned_to_operations',
        endedReason: RETURN_REASON,
        endedByUserId: QA_LEAD.id,
        endedAtIso: returnIso,
      },
    ]);
    expect(after.coachingHistory[0].id).toBe(before.coachingResponse.id);

    // The next response: new id, next attempt number, copied coaching fields.
    expect(after.coachingResponse.id).toMatch(HIS_ID_RE);
    expect(after.coachingResponse.id).not.toBe(before.coachingResponse.id);
    expect(after.coachingResponse).toEqual({
      id: after.coachingResponse.id,
      attemptNumber: 2,
      status: 'draft',
      ...coachingFieldsOf(before.coachingResponse),
      savedAtIso: null,
      submittedAtIso: null,
      submittedByUserId: null,
    });
    expect(coachingFieldsOf(after.coachingResponse)).toEqual(plainFields(COACHING_FIELDS));

    // SLA: verification completed, a second ops_coaching attempt for the same coach.
    const [verification] = attemptsOf(after, 'qa_lead_verification');
    expect(verification).toMatchObject({ closedAtIso: returnIso, closureKind: 'completed', closureReason: 'coaching_returned', closedByUserId: QA_LEAD.id });
    const coaching = attemptsOf(after, 'ops_coaching');
    expect(coaching).toHaveLength(2);
    expect(coaching[1]).toMatchObject({ attemptNumber: 2, startedAtIso: returnIso, closedAtIso: null });
    expect(openAttemptOf(after).id).toBe(coaching[1].id);
    expect(currentOwnerOf(coaching[1])).toMatchObject({ ownerKind: 'user', ownerUserId: OPS1.id });

    // Same assignee: opsAssigneeUserIds is not extended with a duplicate.
    expect(after.assignedOpsUserId).toBe(OPS1.id);
    expect(after.opsAssigneeUserIds).toEqual([OPS1.id]);
    expect(after.validation).toEqual(before.validation);

    // savedAtIso stays null until saveCoachingDraft runs on attempt 2.
    const saveIso = '2026-10-05T17:15:00.000Z';
    server.setClock(saveIso);
    expect((await server.act('opsPersonnel', before.id, 'saveCoachingDraft', structuredClone(DRAFT_FIELDS))).status).toBe(200);
    const saved = server.record(before.id);
    expect(saved.coachingResponse).toMatchObject({ id: after.coachingResponse.id, attemptNumber: 2, status: 'draft', savedAtIso: saveIso });
    expect(saved.coachingHistory).toEqual(after.coachingHistory);
    expect(saved.validation).toEqual(before.validation);
  });

  // @spec EVAL-COACH-014, EVAL-REC-009, EVAL-CHECK-006
  it('reopens ops_coaching for an eligible nextStageOwnerUserId, sets assignedOpsUserId to that user and extends opsAssigneeUserIds', async () => {
    const server = await start();
    const before = await server.driveTo('coaching_delivered');
    const returnIso = '2026-10-05T16:30:00.000Z';
    server.setClock(returnIso);

    const res = await server.act('qaLead', before.id, 'returnCoaching', { reason: RETURN_REASON, nextStageOwnerUserId: OPS2.id });
    expect(res.status).toBe(200);

    const after = server.record(before.id);
    expect(after.status).toBe('assigned_ops');
    expect(after.assignedOpsUserId).toBe(OPS2.id);
    expect(after.opsAssigneeUserIds).toEqual([OPS1.id, OPS2.id]);
    const coaching = attemptsOf(after, 'ops_coaching');
    expect(coaching).toHaveLength(2);
    expect(currentOwnerOf(coaching[1])).toMatchObject({ ownerKind: 'user', ownerUserId: OPS2.id });
    expect(after.coachingResponse).toMatchObject({ attemptNumber: 2, status: 'draft', savedAtIso: null, submittedByUserId: null });

    // The new assignee is now the one who may save and submit.
    server.setClock('2026-10-05T17:00:00.000Z');
    const submit = await server.act('ops2', before.id, 'submitCoaching', structuredClone(COACHING_FIELDS));
    expect(submit.status).toBe(200);
    expect(server.record(before.id).coachingResponse).toMatchObject({ attemptNumber: 2, status: 'submitted', submittedByUserId: OPS2.id });
  });
});

describe('acceptCoaching', () => {
  // @spec EVAL-STATE-011, EVAL-COACH-018, EVAL-COUNT-006, EVAL-REC-012, EVAL-REC-044
  it('closes with closure coaching_accepted, clears assignedOpsUserId and keeps the submitted response as the accepted attempt', async () => {
    const server = await start();
    const before = await server.driveTo('coaching_delivered');
    server.setClock(DEFAULT_STEP_ISOS.accept);

    const res = await server.act('qaLead', before.id, 'acceptCoaching', { comment: ACCEPT_COMMENT });
    expectActionEnvelope(res, { status: 200, primary: { id: before.id, version: before.version + 1 } });

    const after = server.record(before.id);
    expect(after.status).toBe('closed');
    expect(after.closedAtIso).toBe(DEFAULT_STEP_ISOS.accept);
    expect(after.closure.id).toMatch(HIS_ID_RE);
    expect(after.closure).toEqual({
      id: after.closure.id,
      kind: 'coaching_accepted',
      atIso: DEFAULT_STEP_ISOS.accept,
      byUserId: QA_LEAD.id,
      comment: ACCEPT_COMMENT,
    });
    expect(after.assignedOpsUserId).toBeNull();
    expect(after.opsAssigneeUserIds).toEqual([OPS1.id]);
    expect(after.coachingResponse).toEqual(before.coachingResponse);
    expect(after.coachingResponse.submittedByUserId).toBe(OPS1.id);

    const [verification] = attemptsOf(after, 'qa_lead_verification');
    expect(verification).toMatchObject({
      closedAtIso: DEFAULT_STEP_ISOS.accept,
      closureKind: 'completed',
      closureReason: 'coaching_accepted',
      closedByUserId: QA_LEAD.id,
      outcome: 'compliant',
    });
    expect(openAttemptOf(after)).toBeNull();
    expect(after.validation).toEqual(before.validation);
  });

  // @spec EVAL-COACH-017, EVAL-COACH-004, EVAL-REC-023
  it('requires a comment of at least 10 trimmed characters to accept an overdue qa_lead_verification, and stores its breach on the attempt', async () => {
    const server = await start();
    const before = await server.driveTo('coaching_delivered');
    // Wednesday 2026-10-07, 11:00 in New York: past the Tuesday 12:00 deadline.
    const lateIso = '2026-10-07T15:00:00.000Z';
    server.setClock(lateIso);
    const category = server.breachCategory();
    const breach = { breachCategoryId: category.id, explanation: 'Verification queue was unstaffed on Tuesday.' };

    const nine = await server.act('qaLead', before.id, 'acceptCoaching', { comment: '  Late note  ', breach });
    expectErrorEnvelope(nine, { status: 422, code: 'VALIDATION_FAILED', fields: ['comment'] });
    expect(server.record(before.id)).toEqual(before);

    const ten = await server.act('qaLead', before.id, 'acceptCoaching', { comment: 'Late notes', breach });
    expect(ten.status).toBe(200);

    const after = server.record(before.id);
    expect(after.status).toBe('closed');
    expect(after.closure).toMatchObject({ kind: 'coaching_accepted', comment: 'Late notes', atIso: lateIso, byUserId: QA_LEAD.id });
    const [verification] = attemptsOf(after, 'qa_lead_verification');
    expect(verification).toMatchObject({
      deadlineIso: '2026-10-06T16:00:00.000Z',
      closedAtIso: lateIso,
      outcome: 'noncompliant',
      breachDocumentationStatus: 'documented',
      breach: { breachCategoryId: category.id, explanation: 'Verification queue was unstaffed on Tuesday.', documentedByUserId: QA_LEAD.id },
    });
    expect(after.coachingResponse).toEqual(before.coachingResponse);
    expect(after.validation).toEqual(before.validation);
  });
});
