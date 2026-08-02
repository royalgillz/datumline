// @vitest-environment node
//
// API tests for rework saves and resubmission of a returned evaluation
// (sub-slice 2e, area A5): the `update` action on a `returned` record, the
// paths it accepts and the `programCode` it refuses, validation against the
// frozen configuration snapshot, and the effects of `submit` on a returned
// record (version 2 with `reasonKey: rework_resubmitted`, the `resubmitted`
// rework entry with score, classification and severity before and after and
// the changed paths, correction histories with `workflowContext: qas_rework`,
// time to submit recalculated on the first-submission basis, `submittedAtIso`
// unchanged, the QAS-stage attempt completed and the review opened).
//
// Expected behavior comes from
// docs/intent/evaluation-workflow/evaluation-workflow-design.md: The
// Evaluation Record (identity, scoring state, versions[], reworkHistory[],
// encounterCorrectionHistory[], careNavigatorCorrectionHistory[]),
// Transition table (`update`, `submit`), Saving content (the patch), Saving
// Drafts, Including Returned Rework, Submit effects (steps 1 to 7), Rework
// Loop (What the QAS may change), Versions and History Rules;
// docs/intent/sla/sla-design.md (Allowances, Stage transitions driven by EVAL
// actions); docs/intent/master-data/master-data-design.md (Configuration
// Snapshot invariant 6: a flag offered later is not offered, a flag
// deactivated later stays selectable).
//
// Every evaluation is created with `submit: true` at T0 (Monday 10:00 in New
// York) and returned by the QA Lead at T0 + 1 h (driveTo). Its content is
// L1 4, L2 3, L3 4 under weights 40, 30, 30: score 74.0, classification high
// (65 to 74.9), effective severity high. Raising L2 to 4 gives 80.0
// (medium). The qas_rework attempt opened at T0 + 1 h is due Tuesday 11:00
// in New York (2026-10-06T15:00Z). A resubmission at T0 + 3 h (Monday 13:00)
// opens a review due Wednesday 13:00 when medium (18 business hours) and
// Tuesday 13:00 when high (9).
//
// Assumptions where no design fixes the detail:
//   - a `changedPaths[]` element is a path or a `{ path, from, to }` entry
//     (read through pathOf); the element shape of `timeToSubmitHistory[]` is
//     read through historyHours;
//   - a correction history entry written at resubmission is stamped with the
//     resubmission time;
//   - a `programCode` sent at the top of the `update` body, outside
//     `content`, is an unknown path rejected at the body schema step;
//   - a store edit made in a system transaction stands in for the flag
//     deactivate action, which ships in a later slice.
//
// Test data only. Vitest project 'api' (node environment).

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  atT0Plus,
  CN_ONE_NAME,
  CN_TWO_NAME,
  driveTo,
  historyHours,
  HOUR_MS,
  havenContent,
  OVERALL_COMMENT,
  pathOf,
  prepareSubmitStore,
  RF04,
  startSubmitServer,
  SUBMIT_ACCOUNTS,
  T0,
} from '../../helpers/server/eval-submit-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const QAS_ID = SUBMIT_ACCOUNTS.qas.id;

const REWORK_DEADLINE = '2026-10-06T15:00:00.000Z';
const RETURN_ISO = atT0Plus(HOUR_MS);
const SAVE_ISO = atT0Plus(2 * HOUR_MS);
const RESUBMIT_ISO = atT0Plus(3 * HOUR_MS);

const RF04_SELECTION = { evidenceTimestamp: '06:20', comment: 'A follow-up was needed and was not booked.' };

beforeAll(async () => {
  await prepareSubmitStore();
});

afterEach(async () => {
  await closeAllTestServers();
});

function reworkContent(ids, overrides = {}) {
  return havenContent(ids, {
    results: { L1: { rating: 4 }, L2: { rating: 3 }, L3: { rating: 4 } },
    overallComment: OVERALL_COMMENT,
    ...overrides,
  });
}

function attemptsOf(record, stageType) {
  return record.slaAttempts.filter((a) => a.stageType === stageType);
}

function openAttempt(record) {
  return record.slaAttempts.find((a) => a.closedAtIso === null) ?? null;
}

/** A returned evaluation, the clock moved to SAVE_ISO. */
async function returnedEvaluation(server, contentOverrides = {}) {
  const { id, record } = await driveTo(server, 'returned', { content: reworkContent(server.ids, contentOverrides) });
  expect(record.status).toBe('returned');
  expect(openAttempt(record)).toMatchObject({ stageType: 'qas_rework', startedAtIso: RETURN_ISO, deadlineIso: REWORK_DEADLINE });
  server.setClock(SAVE_ISO);
  return id;
}

/** Saves a rework patch as the QAS and expects 200. */
async function saveRework(server, id, content) {
  const res = await server.act('qas', id, 'update', { content });
  expectActionEnvelope(res, { primary: { id } });
  return server.evaluation(id);
}

/** Resubmits at RESUBMIT_ISO as the QAS and expects 200. */
async function resubmit(server, id) {
  server.setClock(RESUBMIT_ISO);
  const res = await server.act('qas', id, 'submit', {});
  const body = expectActionEnvelope(res, { primary: { id } });
  return { res, body, record: server.evaluation(id) };
}

describe('rework saves', () => {
  // @spec EVAL-REWORK-004, EVAL-REC-024, EVAL-VERSION-001, EVAL-STATE-003
  it('keeps status returned, the score, the versions and the qas_rework attempt unchanged on a rework save', async () => {
    const server = await startSubmitServer();
    const id = await returnedEvaluation(server);
    const before = server.evaluation(id);
    expect(before).toMatchObject({ score: 74, scoreClassification: 'high', effectiveSeverity: 'high' });

    const record = await saveRework(server, id, { results: { L2: { rating: 4 } } });

    expect(record.status).toBe('returned');
    expect(record.content.results.L2.rating).toBe(4);
    expect(record.score).toBe(74);
    expect(record.scoreClassification).toBe('high');
    expect(record.effectiveSeverity).toBe('high');
    expect(record.currentVersionNumber).toBe(1);
    expect(record.versions.map((v) => v.reasonKey)).toEqual(['submitted']);
    expect(record.versions[0].content.results.L2.rating).toBe(3);
    expect(record.slaAttempts).toHaveLength(before.slaAttempts.length);
    expect(record.slaAttempts.map((a) => a.stageType)).toEqual(['qas_submission', 'qa_lead_review', 'qas_rework']);
    expect(openAttempt(record)).toEqual(openAttempt(before));
  });

  // @spec EVAL-REWORK-005
  it('accepts every allowed content path from the assigned QAS while returned and rejects programCode with 422', async () => {
    const server = await startSubmitServer();
    const id = await returnedEvaluation(server);
    const patch = {
      careNavigatorId: server.ids.cn2,
      mrn: 'MRN-7781-4410',
      encounterTypeId: server.ids.ent2,
      encounterLocal: '2026-10-02T10:15',
      sourceReference: 'REC-2026-10-02-1015',
      overallComment: 'Revised after rework: verification was incomplete.',
      results: {
        L1: { rating: 2, comment: 'Verification used only one identifier.', evidenceTimestamp: '00:42' },
        L3: { rating: 'na', naJustification: 'Caller ended the call before the summary.' },
      },
      flags: { 'RF-04': RF04_SELECTION },
    };

    const record = await saveRework(server, id, patch);
    expect(record.status).toBe('returned');
    expect(record.content).toMatchObject({
      careNavigatorId: server.ids.cn2,
      mrn: 'MRN-7781-4410',
      encounterTypeId: server.ids.ent2,
      encounterLocal: '2026-10-02T10:15',
      sourceReference: 'REC-2026-10-02-1015',
      overallComment: 'Revised after rework: verification was incomplete.',
    });
    expect(record.content.results.L1).toMatchObject(patch.results.L1);
    expect(record.content.results.L2.rating).toBe(3);
    expect(record.content.results.L3).toMatchObject(patch.results.L3);
    expect(record.content.flags['RF-04']).toMatchObject(RF04_SELECTION);
    expect(record.versions).toHaveLength(1);

    const revBefore = server.repo.storeRev();
    const inContent = await server.act('qas', id, 'update', { content: { programCode: 'OTHER' } });
    const contentError = expectErrorEnvelope(inContent, { status: 422, code: 'VALIDATION_FAILED' });
    expect(Object.keys(contentError.fields)).toContain('content.programCode');

    const atTop = await server.act('qas', id, 'update', { programCode: 'OTHER', content: {} });
    const topError = expectErrorEnvelope(atTop, { status: 422, code: 'VALIDATION_FAILED' });
    expect(Object.keys(topError.fields)).toContain('programCode');

    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.evaluation(id)).toMatchObject({ programCode: 'HAVEN', status: 'returned', version: record.version });
  });

  // @spec EVAL-REWORK-006, EVAL-REC-021, EVAL-REC-026, EVAL-SAVE-014, EVAL-PATCH-009
  it('validates rework saves and the resubmission against the frozen configSnapshot, not the live draft configuration', async () => {
    const server = await startSubmitServer();
    const id = await returnedEvaluation(server);
    const firstSnapshot = server.evaluation(id).configSnapshot;

    // After first submission: RF-09 starts being offered and RF-04 is deactivated.
    const admin = await server.client('admin');
    const created = await admin.create('flags', {
      code: 'RF-09',
      kind: 'red_flag',
      name: 'Hold without notice',
      description: 'The caller was placed on hold without being told.',
      severity: 'medium',
      programCodes: ['HAVEN'],
    });
    expect(created.status).toBe(201);
    // The live RF-04 also changes severity and name: a rework save takes kind, severity and nameSnapshot from the snapshot.
    await server.editRecord('flags', server.ids.rf04, (flag) => ({ ...flag, status: 'inactive', severity: 'medium', name: 'Follow-up not booked', revision: flag.revision + 1 }));

    // Sign in first: a sign-in writes to the store, and only the refused request is measured.
    await server.client('qas');
    const revBefore = server.repo.storeRev();
    const offeredLater = await server.act('qas', id, 'update', {
      content: { flags: { 'RF-09': { evidenceTimestamp: '02:05', comment: 'The caller was held without notice.' } } },
    });
    const error = expectErrorEnvelope(offeredLater, { status: 422, code: 'VALIDATION_FAILED' });
    expect(Object.keys(error.fields).some((p) => p === 'content.flags.RF-09' || p.startsWith('content.flags.RF-09.'))).toBe(true);
    expect(server.repo.storeRev()).toBe(revBefore);

    // A rubric code outside the frozen configSnapshot (L4 belongs to OTHER) is refused on its path too.
    const outsideRubric = await server.act('qas', id, 'update', { content: { results: { L4: { rating: 5 } } } });
    const rubricError = expectErrorEnvelope(outsideRubric, { status: 422, code: 'VALIDATION_FAILED' });
    expect(Object.keys(rubricError.fields).some((p) => p === 'content.results.L4' || p.startsWith('content.results.L4.'))).toBe(true);
    expect(server.repo.storeRev()).toBe(revBefore);

    const record = await saveRework(server, id, { flags: { 'RF-04': RF04_SELECTION } });
    expect(record.content.flags['RF-04']).toMatchObject({ ...RF04_SELECTION, kind: 'red_flag', severity: 'high', nameSnapshot: RF04.name });

    const { record: after } = await resubmit(server, id);
    expect(after.status).toBe('submitted');
    expect(after.configSnapshot).toEqual(firstSnapshot);
    expect(after.versions[1].configSnapshot).toEqual(firstSnapshot);
    expect(after.versions[1].configSnapshot.offeredFlags.map((f) => f.code)).toEqual(['CF-03', 'RF-04']);
    expect(after.score).toBe(74);
    expect(after.effectiveSeverity).toBe('high');
  });
});

describe('resubmission', () => {
  // @spec EVAL-STATE-004, EVAL-SUBMIT-019, EVAL-SUBMIT-020, EVAL-REWORK-008, EVAL-REC-048, EVAL-REWORK-007, EVAL-VERSION-001, EVAL-REC-035
  it('appends version 2 rework_resubmitted and a resubmitted entry with the score before and after and the changed path, keeping submittedAtIso', async () => {
    const server = await startSubmitServer();
    const id = await returnedEvaluation(server);
    await saveRework(server, id, { results: { L2: { rating: 4 } } });

    const { body, record } = await resubmit(server, id);

    expect(body.data.status).toBe('submitted');
    expect(record.status).toBe('submitted');
    expect(record.submittedAtIso).toBe(T0);
    expect(record.qasUserId).toBe(QAS_ID);
    expect(record.assignedQasUserId).toBe(QAS_ID);
    expect(record.currentVersionNumber).toBe(2);
    expect(record.versions.map((v) => v.reasonKey)).toEqual(['submitted', 'rework_resubmitted']);
    expect(record.versions[1]).toMatchObject({
      versionNumber: 2,
      reasonKey: 'rework_resubmitted',
      createdAtIso: RESUBMIT_ISO,
      createdByUserId: QAS_ID,
      createdByRole: 'qas',
      programCode: 'HAVEN',
      score: 80,
      scoreClassification: 'medium',
      effectiveSeverity: 'medium',
    });
    expect(record.versions[1].content).toEqual(record.content);
    expect(record.versions[0].content.results.L2.rating).toBe(3);

    expect(record.reworkHistory.map((e) => e.kind)).toEqual(['returned', 'resubmitted']);
    const resubmitted = record.reworkHistory[1];
    expect(resubmitted.id).toMatch(/^HIS-[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(resubmitted).toMatchObject({
      kind: 'resubmitted',
      round: record.reworkHistory[0].round,
      resubmittedAtIso: RESUBMIT_ISO,
      resubmittedByUserId: QAS_ID,
      resubmittedVersionNumber: 2,
      scoreBefore: 74,
      scoreAfter: 80,
      classificationBefore: 'high',
      classificationAfter: 'medium',
      effectiveSeverityBefore: 'high',
      effectiveSeverityAfter: 'medium',
    });
    expect(resubmitted.changedPaths.map(pathOf)).toEqual(['content.results.L2.rating']);
  });

  // @spec EVAL-SUBMIT-017, EVAL-REC-024, EVAL-REC-026
  it('stores score 80 and classification medium computed under the configSnapshot, which every version keeps', async () => {
    const server = await startSubmitServer();
    const id = await returnedEvaluation(server);
    const snapshot = server.evaluation(id).configSnapshot;
    await saveRework(server, id, { results: { L2: { rating: 4 } } });

    const { record } = await resubmit(server, id);

    expect(record.score).toBe(80);
    expect(record.scoreClassification).toBe('medium');
    expect(record.effectiveSeverity).toBe('medium');
    expect(record.configSnapshot).toEqual(snapshot);
    expect(record.versions[0].configSnapshot).toEqual(snapshot);
    expect(record.versions[1].configSnapshot).toEqual(snapshot);
    expect(record.content.results.L2).toMatchObject({ rating: 4, nameSnapshot: 'Needs assessment', weightSnapshot: 30 });
  });

  // @spec EVAL-SUBMIT-014, EVAL-SUBMIT-023
  it('completes the qas_rework attempt with closure reason resubmitted and opens a pool-owned review sized by the new effective severity', async () => {
    const server = await startSubmitServer();
    const id = await returnedEvaluation(server);
    await saveRework(server, id, { results: { L2: { rating: 4 } } });

    const { record } = await resubmit(server, id);

    expect(record.slaAttempts.map((a) => a.stageType)).toEqual(['qas_submission', 'qa_lead_review', 'qas_rework', 'qa_lead_review']);
    expect(attemptsOf(record, 'qas_rework')[0]).toMatchObject({
      startedAtIso: RETURN_ISO,
      deadlineIso: REWORK_DEADLINE,
      closedAtIso: RESUBMIT_ISO,
      closureKind: 'completed',
      closureReason: 'resubmitted',
      closedByUserId: QAS_ID,
      outcome: 'compliant',
    });
    const review = openAttempt(record);
    expect(review).toMatchObject({
      stageType: 'qa_lead_review',
      startBasis: 'transition',
      startedAtIso: RESUBMIT_ISO,
      effectiveSeveritySnapshot: 'medium',
      allowanceBusinessHours: 18,
      deadlineIso: '2026-10-07T17:00:00.000Z',
    });
    expect(review.ownershipHistory[0]).toMatchObject({ ownerKind: 'role_pool', ownerRole: 'qa_lead', ownerUserId: null });
  });

  // @spec EVAL-CHECK-019, EVAL-SUBMIT-024
  it('writes evaluation.resubmitted and queues evaluation_resubmitted in the resubmission transaction', async () => {
    const server = await startSubmitServer();
    const id = await returnedEvaluation(server);
    await saveRework(server, id, { results: { L2: { rating: 4 } } });
    const requestsBefore = server.notificationRequests().length;

    const { res, body, record } = await resubmit(server, id);
    const requestId = res.headers['x-request-id'];

    const events = server.auditEventsById(body.meta.auditEventIds);
    expect(events.map((e) => e.action)).toEqual(['evaluation.resubmitted']);
    expect(events[0]).toMatchObject({ entityType: 'evaluation', entityId: id, programCode: 'HAVEN', requestId });

    const queued = server.notificationRequests().slice(requestsBefore).filter(({ request }) => request.type === 'evaluation_resubmitted');
    expect(queued).toHaveLength(1);
    expect(queued[0].requestId).toBe(requestId);
    expect(queued[0].request).toMatchObject({
      kind: 'notify',
      entity: { entityType: 'evaluation', entityId: id },
      programCode: 'HAVEN',
      occurrenceRef: record.versions[1].id,
      actorUserId: QAS_ID,
    });
  });

  // @spec EVAL-SUBMIT-021, EVAL-REC-028, EVAL-REC-029, EVAL-CREATE-021
  it('recalculates time to submit on the first-submission basis for a changed encounter and records the correction, never moving a deadline', async () => {
    const server = await startSubmitServer();
    const id = await returnedEvaluation(server);
    const firstSubmission = attemptsOf(server.evaluation(id), 'qas_submission')[0];

    const saved = await saveRework(server, id, { encounterLocal: '2026-10-01T15:00' });
    expect(saved.content.encounterAtIso).toBe('2026-10-01T19:00:00.000Z');
    expect(openAttempt(saved)).toMatchObject({ stageType: 'qas_rework', startedAtIso: RETURN_ISO, deadlineIso: REWORK_DEADLINE });
    expect(saved.encounterCorrectionHistory ?? []).toEqual([]);

    const { record } = await resubmit(server, id);

    expect(record.submittedAtIso).toBe(T0);
    expect(record.timeToSubmitBusinessHours).toBe(13);
    expect(record.timeToSubmitHistory.map(historyHours)).toEqual([9.5, 13]);
    expect(record.encounterCorrectionHistory).toHaveLength(1);
    expect(record.encounterCorrectionHistory[0]).toMatchObject({
      priorLocal: '2026-10-02T09:30',
      correctedLocal: '2026-10-01T15:00',
      actorUserId: QAS_ID,
      actorRole: 'qas',
      correctedAtIso: RESUBMIT_ISO,
      workflowContext: 'qas_rework',
      relatedVersionNumber: 2,
      priorTimeToSubmitBusinessHours: 9.5,
      recalculatedTimeToSubmitBusinessHours: 13,
    });
    expect(record.reworkHistory[1].changedPaths.map(pathOf)).toContain('content.encounterLocal');

    // SLA instants are unchanged by the encounter; the new review counts from the resubmission (high, 9 hours).
    expect(attemptsOf(record, 'qas_submission')[0]).toEqual(firstSubmission);
    expect(attemptsOf(record, 'qas_rework')[0]).toMatchObject({ startedAtIso: RETURN_ISO, deadlineIso: REWORK_DEADLINE });
    expect(openAttempt(record)).toMatchObject({
      stageType: 'qa_lead_review',
      startedAtIso: RESUBMIT_ISO,
      effectiveSeveritySnapshot: 'high',
      deadlineIso: '2026-10-06T17:00:00.000Z',
    });
  });

  // @spec EVAL-SUBMIT-022
  it('records a changed Care Navigator in careNavigatorCorrectionHistory with workflowContext qas_rework and version 2', async () => {
    const server = await startSubmitServer();
    const id = await returnedEvaluation(server);
    await saveRework(server, id, { careNavigatorId: server.ids.cn2 });

    const { record } = await resubmit(server, id);

    expect(record.content).toMatchObject({ careNavigatorId: server.ids.cn2, careNavigatorNameSnapshot: CN_TWO_NAME });
    expect(record.careNavigatorCorrectionHistory).toHaveLength(1);
    expect(record.careNavigatorCorrectionHistory[0].id).toMatch(/^HIS-[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(record.careNavigatorCorrectionHistory[0]).toMatchObject({
      fromCareNavigatorId: server.ids.cn1,
      fromNameSnapshot: CN_ONE_NAME,
      toCareNavigatorId: server.ids.cn2,
      toNameSnapshot: CN_TWO_NAME,
      actorUserId: QAS_ID,
      actorRole: 'qas',
      workflowContext: 'qas_rework',
      atIso: RESUBMIT_ISO,
      relatedVersionNumber: 2,
    });
    expect(record.reworkHistory[1].changedPaths.map(pathOf)).toContain('content.careNavigatorId');
  });
});

describe('the time-to-submit basis of every later recalculation', () => {
  // @spec EVAL-REC-028, EVAL-SUBMIT-021
  it('keeps the first submission calendar basis after the program calendar changes: a rework encounter change still recalculates to 13 business hours', async () => {
    const server = await startSubmitServer();
    const id = await returnedEvaluation(server);
    const calendar = server.repo.list('programCalendars', {}).find((c) => c.programCode === 'HAVEN');
    await server.editRecord('programCalendars', calendar.id, (c) => ({ ...c, businessStartLocal: '10:00', revision: c.revision + 1 }));

    await saveRework(server, id, { encounterLocal: '2026-10-01T15:00' });
    const { record } = await resubmit(server, id);

    // Under the 09:00 to 18:00 basis frozen at first submission; the live 10:00 start would give 11 hours.
    expect(record.timeToSubmitBusinessHours).toBe(13);
    expect(record.timeToSubmitHistory.map(historyHours)).toEqual([9.5, 13]);
    expect(record.encounterCorrectionHistory[0]).toMatchObject({ priorTimeToSubmitBusinessHours: 9.5, recalculatedTimeToSubmitBusinessHours: 13 });
  });
});

describe('rework rounds', () => {
  // @spec EVAL-REC-035
  it('links each resubmitted entry to its returned entry by the same round across two rework rounds', async () => {
    const server = await startSubmitServer();
    const id = await returnedEvaluation(server);
    await saveRework(server, id, { overallComment: 'First rework of the needs assessment.' });
    await resubmit(server, id);

    server.setClock(atT0Plus(4 * HOUR_MS));
    const again = await server.act('qaLead', id, 'returnForRework', {
      reason: 'The closing summary still lacks the callback window.',
      returnReasonCodes: [{ code: 'rating_too_low', target: null }],
    });
    expectActionEnvelope(again, { primary: { id } });
    server.setClock(atT0Plus(5 * HOUR_MS));
    expectActionEnvelope(await server.act('qas', id, 'update', { content: { overallComment: 'Second rework with the callback window.' } }), { primary: { id } });
    server.setClock(atT0Plus(6 * HOUR_MS));
    expectActionEnvelope(await server.act('qas', id, 'submit', {}), { primary: { id } });

    const history = server.evaluation(id).reworkHistory;
    expect(history.map((e) => [e.kind, e.round])).toEqual([
      ['returned', 1],
      ['resubmitted', 1],
      ['returned', 2],
      ['resubmitted', 2],
    ]);
  });
});
