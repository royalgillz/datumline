// @vitest-environment node
//
// API tests for first submission of an evaluation (sub-slice 2e, area A5):
// create with `submit: true`, `submit` of a never-submitted draft, the
// configuration revision and program-active checks, visibility, the frozen
// configuration snapshot and server-filled snapshots, score, classification
// and effective severity, time to submit, the version appended, the SLA
// attempts completed and opened, the audit events and notification requests,
// and the re-check of every submit rule when the submission arrives (breach
// documentation once the QAS Submission deadline has passed).
//
// Expected behavior comes from
// docs/intent/evaluation-workflow/evaluation-workflow-design.md: The
// Evaluation Record (content, scoring and configuration state, versions[]),
// Transition table (create with `submit: true`, `submit`), Pipeline and check
// order (status precondition sub-order: CONFIG_CHANGED; business validation
// sub-order: BREACH_DOCUMENTATION_REQUIRED before VALIDATION_FAILED),
// Creating an Evaluation (QAS Submission SLA start), Saving content (the
// patch), Configuration drift on drafts, Submission validation, Submit
// effects, Versions and History Rules; docs/intent/sla/sla-design.md
// (Allowances, SLA Attempt Model, Stage transitions driven by EVAL actions,
// Breach Documentation); docs/intent/master-data/master-data-design.md
// (Configuration revision, Configuration Snapshot);
// docs/intent/notifications/notifications-design.md (Notification request);
// docs/intent/data-platform/data-platform-design.md (Shared conventions:
// error envelope, success bodies with `meta.auditEventIds`; Test seams).
//
// The store, accounts, clock and the instants below are described in
// tests/helpers/server/eval-submit-server.js. HAVEN rubrics L1, L2 and L3
// weigh 40, 30 and 30, so ratings 5, 5, 4 score 94.0 (meets_standard).
//
// `submitPreview` and the read endpoint ship in later slices (EVAL design,
// Starting Data), so the "preview then confirm" case is two `submit` calls:
// the first meets every SLA check while the attempt is on time, the clock
// then passes the deadline (makeOverdue), and the confirmation is checked
// again (EVAL-PREVIEW-014, EVAL-PREVIEW-015).
//
// Assumptions where no design fixes the detail:
//   - the element shape of `timeToSubmitHistory[]` is read through
//     historyHours (a number, or an object with a `...BusinessHours` field);
//   - a missing breach documentation reports at least one failing path
//     starting with `breach`;
//   - a store edit made in a system transaction stands in for MDATA actions
//     that ship in later slices (program deactivation, flag update).
//
// Test data only. Vitest project 'api' (node environment).

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { computeEffectiveSeverity } from '../../../src/domain/sla.js';
import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  atT0Plus,
  CF03,
  driveTo,
  historyHours,
  HOUR_MS,
  HAVEN_NAME,
  HAVEN_RUBRICS,
  havenContent,
  makeOverdue,
  MINUTE_MS,
  OVERALL_COMMENT,
  prepareSubmitStore,
  RF04,
  startSubmitServer,
  SUBMIT_ACCOUNTS,
  T0,
} from '../../helpers/server/eval-submit-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const QAS_ID = SUBMIT_ACCOUNTS.qas.id;

const DEFAULT_BANDS = [
  { key: 'meets_standard', minScore: 85 },
  { key: 'medium', minScore: 75 },
  { key: 'high', minScore: 65 },
  { key: 'critical', minScore: 0 },
];

const CF03_SELECTION = { evidenceTimestamp: '03:12', comment: 'Advice on dosage was outside the approved script.' };
const RF04_SELECTION = { evidenceTimestamp: '06:20', comment: 'A follow-up was needed and was not booked.' };

beforeAll(async () => {
  await prepareSubmitStore();
});

afterEach(async () => {
  await closeAllTestServers();
});

function attemptsOf(record, stageType) {
  return record.slaAttempts.filter((a) => a.stageType === stageType);
}

function fieldPaths(error) {
  return Object.keys(error.fields);
}

/** Creates an evaluation with `submit: true` as the QAS and returns { res, id, record }. */
async function createSubmitted(server, contentOverrides = {}) {
  const configRevision = await server.configRevision();
  const res = await server.create('qas', {
    programCode: 'HAVEN',
    content: havenContent(server.ids, contentOverrides),
    submit: true,
    configRevision,
  });
  const body = expectActionEnvelope(res, { status: 201 });
  return { res, body, id: body.data.id, record: server.evaluation(body.data.id), configRevision };
}

describe('create with submit: true', () => {
  // @spec EVAL-STATE-002, EVAL-CREATE-019, EVAL-SUBMIT-014, EVAL-SUBMIT-018, EVAL-SUBMIT-023, EVAL-REC-011, EVAL-VERSION-001
  it('creates the evaluation in status submitted with version 1, opening and completing qas_submission and opening the pool-owned review', async () => {
    const server = await startSubmitServer();
    const { body, id, record } = await createSubmitted(server, { flags: { 'CF-03': CF03_SELECTION }, overallComment: OVERALL_COMMENT });

    expect(id).toMatch(/^EV-\d+$/);
    expect(body.data.status).toBe('submitted');
    expect(record.status).toBe('submitted');
    expect(record.qasUserId).toBe(QAS_ID);
    expect(record.assignedQasUserId).toBe(QAS_ID);
    expect(record.submittedAtIso).toBe(T0);
    expect(record.currentVersionNumber).toBe(1);
    expect(record.versions).toHaveLength(1);
    expect(record.versions[0]).toMatchObject({
      versionNumber: 1,
      reasonKey: 'submitted',
      createdAtIso: T0,
      createdByUserId: QAS_ID,
      createdByRole: 'qas',
      programCode: 'HAVEN',
    });

    expect(record.slaAttempts.map((a) => a.stageType)).toEqual(['qas_submission', 'qa_lead_review']);
    const [submission, review] = record.slaAttempts;
    expect(submission).toMatchObject({
      startBasis: 'submit',
      startedAtIso: T0,
      closedAtIso: T0,
      closureKind: 'completed',
      closureReason: 'submitted',
      closedByUserId: QAS_ID,
      outcome: 'compliant',
      breach: null,
    });
    expect(submission.ownershipHistory[0]).toMatchObject({ ownerKind: 'user', ownerUserId: QAS_ID });
    expect(review).toMatchObject({
      startBasis: 'transition',
      startedAtIso: T0,
      closedAtIso: null,
      effectiveSeveritySnapshot: 'critical',
      allowanceBusinessHours: 2,
      deadlineIso: '2026-10-05T16:00:00.000Z',
    });
    expect(review.ownershipHistory).toHaveLength(1);
    expect(review.ownershipHistory[0]).toMatchObject({ ownerKind: 'role_pool', ownerRole: 'qa_lead', ownerUserId: null, releasedAtIso: null });
  });

  // @spec EVAL-SUBMIT-024
  it('writes evaluation.created and evaluation.submitted and queues evaluation_submitted in the create transaction', async () => {
    const server = await startSubmitServer();
    const { res, body, id, record } = await createSubmitted(server);
    const requestId = res.headers['x-request-id'];

    expect(body.meta.auditEventIds).toHaveLength(2);
    const events = server.auditEventsById(body.meta.auditEventIds);
    expect(events.map((e) => e.action).sort()).toEqual(['evaluation.created', 'evaluation.submitted']);
    for (const event of events) {
      expect(event).toMatchObject({ entityType: 'evaluation', entityId: id, programCode: 'HAVEN', requestId });
    }

    const submitted = server.notificationRequests().filter(({ request }) => request.type === 'evaluation_submitted');
    expect(submitted).toHaveLength(1);
    expect(submitted[0].requestId).toBe(requestId);
    expect(submitted[0].request).toMatchObject({
      kind: 'notify',
      type: 'evaluation_submitted',
      entity: { entityType: 'evaluation', entityId: id },
      programCode: 'HAVEN',
      occurrenceRef: record.versions[0].id,
      actorUserId: QAS_ID,
    });
  });

  // @spec EVAL-REC-026, EVAL-SUBMIT-015, EVAL-SUBMIT-027, EVAL-REC-021
  it('freezes the configuration snapshot, fills nameSnapshot and weightSnapshot on every result and refreshes the selected flag from the snapshot', async () => {
    const server = await startSubmitServer();
    const { record, configRevision } = await createSubmitted(server, { flags: { 'CF-03': CF03_SELECTION }, overallComment: OVERALL_COMMENT });
    const program = server.repo.get('programs', 'HAVEN');

    const snapshot = record.configSnapshot;
    expect(snapshot).toMatchObject({
      schemaVersion: 1,
      takenAtIso: T0,
      configRevision,
      program: { programCode: 'HAVEN', name: HAVEN_NAME, revision: program.revision },
      classificationBands: DEFAULT_BANDS,
      organizationName: 'CARE NETWORK',
    });
    expect(snapshot.rubrics.map(({ code, name, weight }) => ({ code, name, weight }))).toEqual(HAVEN_RUBRICS.map((r) => ({ ...r })));
    expect(snapshot.offeredFlags.map(({ code, kind, severity, name }) => ({ code, kind, severity, name }))).toEqual([
      { code: CF03.code, kind: CF03.kind, severity: CF03.severity, name: CF03.name },
      { code: RF04.code, kind: RF04.kind, severity: RF04.severity, name: RF04.name },
    ]);
    expect(record.versions[0].configSnapshot).toEqual(snapshot);

    for (const rubric of HAVEN_RUBRICS) {
      expect(record.content.results[rubric.code]).toMatchObject({ nameSnapshot: rubric.name, weightSnapshot: rubric.weight });
    }
    expect(record.content.results.L1.rating).toBe(5);
    expect(record.content.results.L3.rating).toBe(4);
    expect(record.content.flags['CF-03']).toEqual(
      expect.objectContaining({
        evidenceTimestamp: CF03_SELECTION.evidenceTimestamp,
        comment: CF03_SELECTION.comment,
        kind: 'critical_failure',
        severity: 'critical',
        nameSnapshot: CF03.name,
      }),
    );
    expect(record.versions[0].content).toEqual(record.content);
  });

  // @spec EVAL-SUBMIT-017, EVAL-REC-024, EVAL-REC-046
  it('stores score 94, classification meets_standard and effective severity critical forced by the Critical Failure CF-03', async () => {
    const server = await startSubmitServer();
    const { record } = await createSubmitted(server, { flags: { 'CF-03': CF03_SELECTION }, overallComment: OVERALL_COMMENT });

    expect(record.score).toBe(94);
    expect(record.scoreClassification).toBe('meets_standard');
    expect(record.effectiveSeverity).toBe('critical');
    expect(record.versions[0]).toMatchObject({ score: 94, scoreClassification: 'meets_standard', effectiveSeverity: 'critical' });
  });

  // @spec EVAL-REC-032
  it('stores the version with exactly the version fields and no SLA attempts or history arrays', async () => {
    const server = await startSubmitServer();
    const { record } = await createSubmitted(server);
    const version = record.versions[0];

    expect(Object.keys(version).sort()).toEqual([
      'configSnapshot',
      'content',
      'createdAtIso',
      'createdByRole',
      'createdByUserId',
      'effectiveSeverity',
      'id',
      'programCode',
      'reasonKey',
      'score',
      'scoreClassification',
      'snippetUses',
      'versionNumber',
    ]);
    expect(version.id).toMatch(/^VER-[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(version.snippetUses).toEqual([]);
    expect(version).not.toHaveProperty('slaAttempts');
    expect(version).not.toHaveProperty('reworkHistory');
  });

  // @spec EVAL-SUBMIT-016, EVAL-REC-028
  it('stores 9.5 business hours to submit, from the Friday 09:30 encounter to T0 under the qas_submission calendar snapshot', async () => {
    const server = await startSubmitServer();
    const { record } = await createSubmitted(server);

    expect(record.content.encounterAtIso).toBe('2026-10-02T13:30:00.000Z');
    expect(record.timeToSubmitBusinessHours).toBe(9.5);
    expect(record.timeToSubmitHistory).toHaveLength(1);
    expect(historyHours(record.timeToSubmitHistory[0])).toBe(9.5);
    expect(attemptsOf(record, 'qas_submission')[0].calendarSnapshot).toMatchObject({
      timezone: 'America/New_York',
      businessStartLocal: '09:00',
      businessEndLocal: '18:00',
    });
  });

  // @spec EVAL-SUBMIT-023, EVAL-REC-046, EVAL-REC-029
  it('sizes the review by effective severity, never by time to submit', async () => {
    const server = await startSubmitServer();
    const recent = await createSubmitted(server, { mrn: 'MRN-6100-0001' });
    const older = await createSubmitted(server, { mrn: 'MRN-6100-0002', encounterLocal: '2026-09-28T09:00' });
    const flagged = await createSubmitted(server, { mrn: 'MRN-6100-0003', flags: { 'RF-04': RF04_SELECTION }, overallComment: OVERALL_COMMENT });

    expect(recent.record.timeToSubmitBusinessHours).toBe(9.5);
    expect(older.record.timeToSubmitBusinessHours).toBe(46);
    for (const { record } of [recent, older]) {
      expect(record.effectiveSeverity).toBe('meets_standard');
      expect(attemptsOf(record, 'qa_lead_review')[0]).toMatchObject({
        effectiveSeveritySnapshot: 'meets_standard',
        allowanceBusinessHours: 18,
        deadlineIso: '2026-10-07T14:00:00.000Z',
      });
    }

    expect(flagged.record.scoreClassification).toBe('meets_standard');
    expect(flagged.record.effectiveSeverity).toBe('high');
    expect(attemptsOf(flagged.record, 'qa_lead_review')[0]).toMatchObject({
      effectiveSeveritySnapshot: 'high',
      allowanceBusinessHours: 9,
      deadlineIso: '2026-10-06T14:00:00.000Z',
    });
  });

  // @spec EVAL-SUBMIT-026
  it('rejects create with submit: true and no configRevision with 422 on configRevision and stores nothing', async () => {
    const server = await startSubmitServer();
    // Sign in first: a sign-in writes to the store, and only the refused request is measured.
    await server.client('qas');
    const revBefore = server.repo.storeRev();

    const res = await server.create('qas', { programCode: 'HAVEN', content: havenContent(server.ids), submit: true });
    const error = expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED' });
    expect(fieldPaths(error)).toContain('configRevision');
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.repo.list('evaluations', {})).toHaveLength(0);
  });

  // @spec EVAL-SUBMIT-002
  it('rejects create with submit: true in an inactive program with 422 on programCode and stores nothing', async () => {
    const server = await startSubmitServer();
    const configRevision = await server.configRevision();
    await server.editRecord('programs', 'HAVEN', (program) => ({ ...program, status: 'inactive' }));
    const revBefore = server.repo.storeRev();

    const res = await server.create('qas', { programCode: 'HAVEN', content: havenContent(server.ids), submit: true, configRevision });
    const error = expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED' });
    expect(fieldPaths(error)).toContain('programCode');
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.repo.list('evaluations', {})).toHaveLength(0);
  });
});

describe('submit of a never-submitted draft', () => {
  // @spec EVAL-STATE-004, EVAL-CHECK-022, EVAL-SUBMIT-014, EVAL-SUBMIT-016, EVAL-REC-024, EVAL-REC-028, EVAL-CREATE-021, EVAL-VERSION-001
  it('submits the draft after an encounter change without moving the SLA start or deadline, and writes evaluation.submitted', async () => {
    const server = await startSubmitServer();
    const { id } = await driveTo(server, 'draft', { content: havenContent(server.ids) });

    let record = server.evaluation(id);
    expect(record).toMatchObject({
      status: 'draft',
      currentVersionNumber: 0,
      score: null,
      scoreClassification: null,
      effectiveSeverity: null,
      submittedAtIso: null,
      encounterFirstEnteredAtIso: T0,
    });
    expect(record.versions).toEqual([]);
    expect(record.slaAttempts).toHaveLength(1);
    expect(record.slaAttempts[0]).toMatchObject({
      stageType: 'qas_submission',
      startBasis: 'first_save',
      startedAtIso: T0,
      deadlineIso: '2026-10-06T14:00:00.000Z',
      closedAtIso: null,
    });

    server.advance(HOUR_MS);
    const saved = await server.act('qas', id, 'update', { content: { encounterLocal: '2026-10-01T15:00' } });
    expectActionEnvelope(saved);
    record = server.evaluation(id);
    expect(record.status).toBe('draft');
    expect(record.versions).toEqual([]);
    expect(record.score).toBeNull();
    expect(record.content.encounterAtIso).toBe('2026-10-01T19:00:00.000Z');
    expect(record.encounterFirstEnteredAtIso).toBe(T0);
    expect(record.slaAttempts).toHaveLength(1);
    expect(record.slaAttempts[0]).toMatchObject({ startedAtIso: T0, deadlineIso: '2026-10-06T14:00:00.000Z', closedAtIso: null });

    server.advance(HOUR_MS);
    const configRevision = await server.configRevision();
    const res = await server.act('qas', id, 'submit', { configRevision });
    const body = expectActionEnvelope(res, { primary: { id } });
    expect(body.data.status).toBe('submitted');

    const events = server.auditEventsById(body.meta.auditEventIds);
    expect(events.map((e) => e.action)).toEqual(['evaluation.submitted']);
    expect(events[0]).toMatchObject({ entityType: 'evaluation', entityId: id });

    record = server.evaluation(id);
    const submitIso = atT0Plus(2 * HOUR_MS);
    expect(record.status).toBe('submitted');
    expect(record.submittedAtIso).toBe(submitIso);
    expect(record.timeToSubmitBusinessHours).toBe(15);
    expect(record.versions.map((v) => v.reasonKey)).toEqual(['submitted']);
    expect(record.score).toBe(94);

    const [submission, review] = record.slaAttempts;
    expect(submission).toMatchObject({
      stageType: 'qas_submission',
      startBasis: 'first_save',
      startedAtIso: T0,
      deadlineIso: '2026-10-06T14:00:00.000Z',
      closedAtIso: submitIso,
      closureKind: 'completed',
      closureReason: 'submitted',
      outcome: 'compliant',
    });
    expect(review).toMatchObject({
      stageType: 'qa_lead_review',
      startedAtIso: submitIso,
      effectiveSeveritySnapshot: 'meets_standard',
      allowanceBusinessHours: 18,
      deadlineIso: '2026-10-07T16:00:00.000Z',
      closedAtIso: null,
    });
  });

  // @spec EVAL-SUBMIT-026
  it('rejects submit without configRevision with 422 on configRevision and changes nothing', async () => {
    const server = await startSubmitServer();
    const { id, record: before } = await driveTo(server, 'draft', { content: havenContent(server.ids) });
    const revBefore = server.repo.storeRev();

    const res = await server.act('qas', id, 'submit', {});
    const error = expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED' });
    expect(fieldPaths(error)).toContain('configRevision');
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.evaluation(id)).toMatchObject({ status: 'draft', version: before.version, currentVersionNumber: 0 });
  });

  // @spec EVAL-ERR-007
  it('answers 409 CONFIG_CHANGED with the current revision and the drift for a stale configRevision, before any business validation', async () => {
    const server = await startSubmitServer();
    // CF-03 selected without an overall comment: VALIDATION_FAILED would also apply.
    const { id } = await driveTo(server, 'draft', { content: havenContent(server.ids, { flags: { 'CF-03': CF03_SELECTION } }) });
    const staleRevision = await server.configRevision();

    const admin = await server.client('admin');
    const flag = await admin.create('flags', {
      code: 'RF-09',
      kind: 'red_flag',
      name: 'Hold without notice',
      description: 'The caller was placed on hold without being told.',
      severity: 'medium',
      programCodes: ['HAVEN'],
    });
    expect(flag.status).toBe(201);
    const currentRevision = await server.configRevision();
    expect(currentRevision).not.toBe(staleRevision);
    const before = server.evaluation(id);
    const revBefore = server.repo.storeRev();

    const res = await server.act('qas', id, 'submit', { configRevision: staleRevision });
    const error = expectErrorEnvelope(res, { status: 409, code: 'CONFIG_CHANGED' });
    expect(error.details.configRevision).toBe(currentRevision);
    expect(error.details.drift).toMatchObject({
      addedFlagCodes: ['RF-09'],
      removedFlagCodes: [],
      addedRubricCodes: [],
      removedRubricCodes: [],
    });
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.evaluation(id)).toEqual(before);
  });

  // @spec EVAL-SUBMIT-002, EVAL-SUBMIT-013
  it('rejects submit while the draft program is inactive with 422 on programCode, and accepts it once the program is reactivated', async () => {
    const server = await startSubmitServer();
    const { id } = await driveTo(server, 'draft', { content: havenContent(server.ids) });
    const configRevision = await server.configRevision();

    await server.editRecord('programs', 'HAVEN', (program) => ({ ...program, status: 'inactive' }));
    const revBefore = server.repo.storeRev();
    const rejected = await server.act('qas', id, 'submit', { configRevision });
    const error = expectErrorEnvelope(rejected, { status: 422, code: 'VALIDATION_FAILED' });
    expect(fieldPaths(error)).toContain('programCode');
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.evaluation(id).status).toBe('draft');

    await server.editRecord('programs', 'HAVEN', (program) => ({ ...program, status: 'active' }));
    const accepted = await server.act('qas', id, 'submit', { configRevision });
    expectActionEnvelope(accepted, { primary: { id } });
    expect(server.evaluation(id).status).toBe('submitted');
  });

  // @spec EVAL-SUBMIT-003
  it('answers 404 NOT_FOUND to a QAS outside the evaluation program and changes nothing', async () => {
    const server = await startSubmitServer();
    const { id, record: before } = await driveTo(server, 'draft', { content: havenContent(server.ids) });
    const configRevision = await server.configRevision();
    // Sign in first: a sign-in writes to the store, and only the refused request is measured.
    await server.client('outsider');
    const revBefore = server.repo.storeRev();

    const res = await server.act('outsider', id, 'submit', { configRevision });
    expectErrorEnvelope(res, { status: 404, code: 'NOT_FOUND' });
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.evaluation(id)).toEqual(before);
  });

  // @spec EVAL-PREVIEW-014, EVAL-PREVIEW-015, EVAL-SUBMIT-014
  it('checks the confirmed submission again: once the deadline has passed it answers 422 BREACH_DOCUMENTATION_REQUIRED with the categories, then accepts documented breach', async () => {
    const server = await startSubmitServer();
    const { id } = await driveTo(server, 'draft', { content: havenContent(server.ids) });
    const configRevision = await server.configRevision();

    // First call while the attempt is on time: only the missing revision fails, no breach path.
    const first = await server.act('qas', id, 'submit', {});
    const firstError = expectErrorEnvelope(first, { status: 422, code: 'VALIDATION_FAILED' });
    expect(fieldPaths(firstError).some((p) => p.startsWith('breach'))).toBe(false);

    const { attempt, nowIso } = makeOverdue(server, id);
    expect(attempt.deadlineIso).toBe('2026-10-06T14:00:00.000Z');
    // Sign in first: a sign-in writes to the store, and only the refused request is measured.
    await server.client('qas');
    const revBefore = server.repo.storeRev();

    const confirm = await server.act('qas', id, 'submit', { configRevision });
    const error = expectErrorEnvelope(confirm, { status: 422, code: 'BREACH_DOCUMENTATION_REQUIRED' });
    const categories = server.breachCategories().map(({ id: categoryId, label, order, kind }) => ({ id: categoryId, label, order, kind }));
    expect(categories.map((c) => c.label)).toEqual(['Workload', 'Awaiting information', 'System issue', 'Other']);
    expect(error.details).toMatchObject({
      attemptId: attempt.id,
      stageType: 'qas_submission',
      deadlineIso: '2026-10-06T14:00:00.000Z',
      breachedAtIso: '2026-10-06T14:00:00.000Z',
      categories,
    });
    expect(fieldPaths(error).some((p) => p.startsWith('breach'))).toBe(true);
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.evaluation(id).status).toBe('draft');

    const breach = server.breach();
    const documented = await server.act('qas', id, 'submit', { configRevision, breach });
    expectActionEnvelope(documented, { primary: { id } });
    const record = server.evaluation(id);
    expect(record.status).toBe('submitted');
    expect(attemptsOf(record, 'qas_submission')[0]).toMatchObject({
      closedAtIso: nowIso,
      closureKind: 'completed',
      closureReason: 'submitted',
      outcome: 'noncompliant',
      breachedAtIso: '2026-10-06T14:00:00.000Z',
      breachDocumentationStatus: 'documented',
      breach: expect.objectContaining({
        breachCategoryId: breach.breachCategoryId,
        categoryLabelSnapshot: 'Workload',
        explanation: breach.explanation,
        documentedByUserId: QAS_ID,
        documentedAtIso: nowIso,
      }),
    });
  });
});

describe('flag snapshots on a never-submitted draft', () => {
  // @spec EVAL-DRIFT-009, EVAL-REC-021, EVAL-SUBMIT-027
  it('accepts the submission with RF-04 at its refreshed severity after the drift is acknowledged with an empty save', async () => {
    const server = await startSubmitServer();
    const { id } = await driveTo(server, 'draft', {
      content: havenContent(server.ids, { flags: { 'RF-04': RF04_SELECTION }, overallComment: OVERALL_COMMENT }),
    });
    const loadedRevision = await server.configRevision();
    let record = server.evaluation(id);
    expect(record.content.flags['RF-04']).toMatchObject({ kind: 'red_flag', severity: 'high', nameSnapshot: RF04.name });
    expect(record.draftConfigRevision).toBe(loadedRevision);

    await server.editRecord('flags', server.ids.rf04, (flag) => ({ ...flag, severity: 'medium', revision: flag.revision + 1 }));
    const changedRevision = await server.configRevision();
    expect(changedRevision).not.toBe(loadedRevision);

    const acknowledged = await server.act('qas', id, 'update', { content: {} });
    expectActionEnvelope(acknowledged, { primary: { id } });
    record = server.evaluation(id);
    expect(record.content.flags['RF-04']).toMatchObject({ kind: 'red_flag', severity: 'medium', nameSnapshot: RF04.name });
    expect(record.draftConfigRevision).toBe(changedRevision);

    const res = await server.act('qas', id, 'submit', { configRevision: changedRevision });
    expectActionEnvelope(res, { primary: { id } });
    record = server.evaluation(id);
    expect(record.status).toBe('submitted');
    expect(record.content.flags['RF-04']).toMatchObject({ kind: 'red_flag', severity: 'medium', nameSnapshot: RF04.name });
    expect(record.configSnapshot.configRevision).toBe(changedRevision);
    expect(record.configSnapshot.offeredFlags.find((f) => f.code === 'RF-04')).toMatchObject({ severity: 'medium' });
    expect(record.scoreClassification).toBe('meets_standard');
    expect(record.effectiveSeverity).toBe('medium');
    expect(attemptsOf(record, 'qa_lead_review')[0]).toMatchObject({ effectiveSeveritySnapshot: 'medium', allowanceBusinessHours: 18 });
  });

  // @spec EVAL-SUBMIT-027
  it('sets the selected flag nameSnapshot from the snapshot frozen at submission when only the flag name changed after the last save', async () => {
    const server = await startSubmitServer();
    const { id } = await driveTo(server, 'draft', {
      content: havenContent(server.ids, { flags: { 'RF-04': RF04_SELECTION }, overallComment: OVERALL_COMMENT }),
    });
    const revision = await server.configRevision();

    // A name is not part of configRevision (master-data design, Configuration revision).
    await server.editRecord('flags', server.ids.rf04, (flag) => ({ ...flag, name: 'Follow-up not booked', revision: flag.revision + 1 }));
    expect(await server.configRevision()).toBe(revision);
    expect(server.evaluation(id).content.flags['RF-04'].nameSnapshot).toBe(RF04.name);

    const res = await server.act('qas', id, 'submit', { configRevision: revision });
    expectActionEnvelope(res, { primary: { id } });
    const record = server.evaluation(id);
    expect(record.configSnapshot.offeredFlags.find((f) => f.code === 'RF-04')).toMatchObject({ name: 'Follow-up not booked', severity: 'high' });
    expect(record.content.flags['RF-04']).toMatchObject({ kind: 'red_flag', severity: 'high', nameSnapshot: 'Follow-up not booked' });
    expect(record.versions[0].content.flags['RF-04'].nameSnapshot).toBe('Follow-up not booked');
    expect(record.effectiveSeverity).toBe('high');
  });
});

describe('SLA attempts a submission opens and closes', () => {
  // @spec SLA-ALLOW-007, SLA-ALLOW-020, SLA-ATTEMPT-004, SLA-CAL-002, SLA-HOURS-009, SLA-INV-017
  it('opens qa_lead_review in the submit transaction at server time, sized by the effective severity of the submitted version, on the program calendar', async () => {
    const server = await startSubmitServer();
    server.advance(37 * MINUTE_MS);
    const { body, record } = await createSubmitted(server, { flags: { 'RF-04': RF04_SELECTION }, overallComment: OVERALL_COMMENT });
    const nowIso = atT0Plus(37 * MINUTE_MS);
    const calendar = server.repo.list('programCalendars', {}).find((c) => c.programCode === 'HAVEN');

    const [submission, review] = record.slaAttempts;
    expect(computeEffectiveSeverity(record.versions[0])).toBe('high');
    expect(review).toMatchObject({ stageType: 'qa_lead_review', startedAtIso: nowIso, effectiveSeveritySnapshot: 'high', allowanceBusinessHours: 9 });
    expect(submission).toMatchObject({ startedAtIso: nowIso, closedAtIso: nowIso, startBasis: 'submit' });
    for (const attempt of record.slaAttempts) {
      expect(attempt.calendarSnapshot).toMatchObject({
        calendarId: calendar.id,
        revision: calendar.revision,
        timezone: calendar.timezone,
        businessStartLocal: calendar.businessStartLocal,
        businessEndLocal: calendar.businessEndLocal,
        workingDays: calendar.workingDays,
      });
    }
    const submitted = server.auditEventsById(body.meta.auditEventIds).find((e) => e.action === 'evaluation.submitted');
    expect(submitted.details).toMatchObject({ closedAttemptId: submission.id, outcome: 'compliant', openedAttemptId: review.id });
  });

  // @spec SLA-ATTEMPT-002, SLA-CAL-002
  it("takes the calendar and SLA configuration of the evaluation's own program: a submission in OTHER uses OTHER's calendar", async () => {
    const server = await startSubmitServer();
    const otherCalendar = server.repo.list('programCalendars', {}).find((c) => c.programCode === 'OTHER');
    const otherConfig = server.repo.list('programSlaConfigs', {}).find((c) => c.programCode === 'OTHER');
    await server.editRecord('programCalendars', otherCalendar.id, (c) => ({ ...c, timezone: 'America/Chicago', revision: c.revision + 1 }));
    await server.editRecord('careNavigators', server.ids.cn2, (cn) => ({ ...cn, programCodes: ['HAVEN', 'OTHER'] }));
    const other = server.repo.get('programs', 'OTHER');
    const configRevision = await server.configRevision('OTHER', 'outsider');

    const res = await server.create('outsider', {
      programCode: 'OTHER',
      submit: true,
      configRevision,
      content: {
        careNavigatorId: server.ids.cn2,
        mrn: 'MRN-7001-0001',
        encounterTypeId: other.encounterTypes[0].id,
        encounterLocal: '2026-10-02T09:30',
        results: { [other.rubrics[0].rubricCode]: { rating: 5 } },
        flags: {},
        overallComment: null,
      },
    });
    const body = expectActionEnvelope(res, { status: 201 });
    const record = server.evaluation(body.data.id);

    expect(record.content.timezone).toBe('America/Chicago');
    expect(record.slaAttempts.map((a) => a.stageType)).toEqual(['qas_submission', 'qa_lead_review']);
    for (const attempt of record.slaAttempts) {
      expect(attempt.programCode).toBe('OTHER');
      expect(attempt.calendarSnapshot).toMatchObject({ calendarId: otherCalendar.id, revision: otherCalendar.revision + 1, timezone: 'America/Chicago' });
      expect(attempt.slaConfigRevisionSnapshot).toBe(otherConfig.revision);
    }
  });

  // @spec SLA-CLOCK-005, SLA-BREACH-003, SLA-BREACH-010, SLA-BREACH-012, SLA-BREACH-013, SLA-BREACH-014, SLA-BREACH-016, SLA-BREACH-025
  it('decides the breach requirement from server time and reports it first, carrying every other failing path', async () => {
    const server = await startSubmitServer();
    const onTime = await driveTo(server, 'draft', { content: havenContent(server.ids, { mrn: 'MRN-7002-0001' }) });
    const late = await driveTo(server, 'draft', { content: havenContent(server.ids, { mrn: 'MRN-7002-0002' }) });
    const deadline = server.openAttemptOf(onTime.id).deadlineIso;

    // One minute before the deadline: breach documentation the client sends is not required and not stored.
    server.setClock(new Date(Date.parse(deadline) - MINUTE_MS).toISOString());
    const early = await server.act('qas', onTime.id, 'submit', { configRevision: await server.configRevision(), breach: server.breach() });
    expectActionEnvelope(early, { primary: { id: onTime.id } });
    expect(attemptsOf(server.evaluation(onTime.id), 'qas_submission')[0]).toMatchObject({ outcome: 'compliant', breach: null, breachDocumentationStatus: 'not_required' });

    // Past the deadline: missing breach documentation and a missing configRevision.
    makeOverdue(server, late.id);
    const configRevision = await server.configRevision();
    const revBefore = server.repo.storeRev();
    const both = await server.act('qas', late.id, 'submit', {});
    const bothError = expectErrorEnvelope(both, { status: 422, code: 'BREACH_DOCUMENTATION_REQUIRED' });
    expect(bothError.message).toBe('This stage passed its deadline. Choose a breach category and explain the delay to continue.');
    expect(fieldPaths(bothError)).toEqual(expect.arrayContaining(['breach.breachCategoryId', 'breach.explanation', 'configRevision']));
    expect(bothError.details).toMatchObject({ stageType: 'qas_submission', deadlineIso: deadline });
    expect(bothError.details.categories.length).toBeGreaterThan(0);

    // Valid breach documentation: the remaining failure wins as VALIDATION_FAILED.
    const rest = await server.act('qas', late.id, 'submit', { breach: server.breach() });
    expectErrorEnvelope(rest, { status: 422, code: 'VALIDATION_FAILED', fields: ['configRevision'] });
    expect(server.repo.storeRev()).toBe(revBefore);

    const ok = await server.act('qas', late.id, 'submit', { configRevision, breach: server.breach() });
    const body = expectActionEnvelope(ok, { primary: { id: late.id } });
    const closed = attemptsOf(server.evaluation(late.id), 'qas_submission')[0];
    expect(closed.breach).toMatchObject({ documentedByUserId: QAS_ID, documentedAtIso: server.clock.nowIso() });
    expect(server.auditEventsById(body.meta.auditEventIds).map((e) => e.action).sort()).toEqual(['evaluation.sla_breached', 'evaluation.submitted']);
  });
});

describe('submission validation answered by the server', () => {
  // @spec EVAL-SUBMIT-001, EVAL-SUBMIT-004, EVAL-SUBMIT-005, EVAL-SUBMIT-006, EVAL-SUBMIT-007, EVAL-SUBMIT-008, EVAL-SUBMIT-009, EVAL-SUBMIT-010, EVAL-SUBMIT-011, EVAL-ERR-001, EVAL-API-012
  it('answers one 422 VALIDATION_FAILED listing every failing content path at once and changes nothing', async () => {
    const server = await startSubmitServer();
    const { id } = await driveTo(server, 'draft', {
      content: havenContent(server.ids, {
        careNavigatorId: null,
        mrn: '   ',
        encounterTypeId: null,
        encounterLocal: null,
        results: { L2: { rating: 'na', naJustification: 'Too short' }, L3: { rating: 1 } },
        flags: { 'RF-04': {}, 'CF-03': {} },
      }),
    });
    const before = server.evaluation(id);
    const revBefore = server.repo.storeRev();

    const res = await server.act('qas', id, 'submit', { configRevision: await server.configRevision() });

    const error = expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED' });
    expect(fieldPaths(error)).toEqual(
      expect.arrayContaining([
        'content.careNavigatorId',
        'content.mrn',
        'content.encounterTypeId',
        'content.encounterLocal',
        'content.results.L1.rating',
        'content.results.L2.naJustification',
        'content.results.L3.evidenceTimestamp',
        'content.results.L3.comment',
        'content.flags.RF-04.evidenceTimestamp',
        'content.flags.RF-04.comment',
        'content.flags.CF-03.evidenceTimestamp',
        'content.flags.CF-03.comment',
        'content.overallComment',
      ]),
    );
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.evaluation(id)).toEqual(before);
  });

  // @spec EVAL-SUBMIT-012, EVAL-REC-023
  it('answers 422 on content.overallComment when a High effective severity has an overall comment under 10 trimmed characters', async () => {
    const server = await startSubmitServer();
    const { id } = await driveTo(server, 'draft', {
      content: havenContent(server.ids, { flags: { 'RF-04': RF04_SELECTION }, overallComment: '  Too short  ' }),
    });
    const before = server.evaluation(id);
    const revBefore = server.repo.storeRev();

    const res = await server.act('qas', id, 'submit', { configRevision: await server.configRevision() });

    const error = expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED' });
    expect(fieldPaths(error)).toEqual(['content.overallComment']);
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.evaluation(id)).toEqual(before);
  });

  // @spec EVAL-ERR-007
  it('answers 409 CONFIG_CHANGED with the drift when the draft holds a flag code outside the current configuration, even with the current configRevision', async () => {
    const server = await startSubmitServer();
    const { id } = await driveTo(server, 'draft', {
      content: havenContent(server.ids, { flags: { 'RF-04': RF04_SELECTION }, overallComment: OVERALL_COMMENT }),
    });
    await server.editRecord('flags', server.ids.rf04, (flag) => ({ ...flag, status: 'inactive' }));
    const currentRevision = await server.configRevision();
    const revBefore = server.repo.storeRev();

    const res = await server.act('qas', id, 'submit', { configRevision: currentRevision });

    const error = expectErrorEnvelope(res, { status: 409, code: 'CONFIG_CHANGED' });
    expect(error.details.configRevision).toBe(currentRevision);
    expect(error.details.drift.removedFlagCodes).toContain('RF-04');
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.evaluation(id).status).toBe('draft');
  });

  // @spec EVAL-DRIFT-006
  it('scores a first submission with the weights and bands active at submission, using draftConfigBasis only as the drift baseline', async () => {
    const server = await startSubmitServer();
    const { id } = await driveTo(server, 'draft', { content: havenContent(server.ids) });
    const basis = structuredClone(server.evaluation(id).draftConfigBasis);

    // Only weights and bands change: no code is added or removed.
    await server.editRecord('programs', 'HAVEN', (program) => ({
      ...program,
      rubrics: program.rubrics.map((r) => ({ ...r, weight: { L1: 70, L2: 10, L3: 20 }[r.rubricCode] })),
      classificationBands: DEFAULT_BANDS.map((b) => (b.key === 'meets_standard' ? { ...b, minScore: 97 } : { ...b })),
      revision: program.revision + 1,
    }));
    const currentRevision = await server.configRevision();

    const res = await server.act('qas', id, 'submit', { configRevision: currentRevision });

    expectActionEnvelope(res, { primary: { id } });
    const record = server.evaluation(id);
    // L1 5, L2 5, L3 4 under 70/10/20 is 96.0 (94.0 under the basis weights); 96 is below the new 97 band.
    expect(record.score).toBe(96);
    expect(record.scoreClassification).toBe('medium');
    expect(record.configSnapshot.configRevision).toBe(currentRevision);
    expect(Object.fromEntries(record.configSnapshot.rubrics.map((r) => [r.code, r.weight]))).toEqual({ L1: 70, L2: 10, L3: 20 });
    expect(Object.fromEntries(basis.rubrics.map((r) => [r.code, r.weight]))).toEqual({ L1: 40, L2: 30, L3: 30 });
  });
});

describe('since-deactivated stored references never block later steps', () => {
  // @spec EVAL-SAVE-014
  it('submits a draft, resubmits a returned evaluation and applies a QA Lead decision while the stored Care Navigator and encounter type are inactive', async () => {
    const server = await startSubmitServer();
    const draft = await driveTo(server, 'draft', { content: havenContent(server.ids) });
    const returned = await driveTo(server, 'returned', { content: havenContent(server.ids, { mrn: 'MRN-5512-7777' }) });

    await server.editRecord('careNavigators', server.ids.cn1, (cn) => ({ ...cn, status: 'inactive' }));
    await server.editRecord('programs', 'HAVEN', (program) => ({
      ...program,
      encounterTypes: program.encounterTypes.map((e) => (e.id === server.ids.ent1 ? { ...e, status: 'inactive' } : e)),
    }));

    const submitted = await server.act('qas', draft.id, 'submit', { configRevision: await server.configRevision() });
    expectActionEnvelope(submitted, { primary: { id: draft.id } });
    expect(server.evaluation(draft.id)).toMatchObject({ status: 'submitted', content: { careNavigatorId: server.ids.cn1, encounterTypeId: server.ids.ent1 } });

    const resubmitted = await server.act('qas', returned.id, 'submit', {});
    expectActionEnvelope(resubmitted, { primary: { id: returned.id } });
    expect(server.evaluation(returned.id).status).toBe('submitted');

    const decided = await server.act('qaLead', draft.id, 'closeNotEscalated', {});
    expectActionEnvelope(decided, { primary: { id: draft.id } });
    expect(server.evaluation(draft.id).status).toBe('closed');
  });
});
