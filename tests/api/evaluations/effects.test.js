// @vitest-environment node
//
// API tests for the effects of evaluation actions (sub-slice 2e, area A9):
// the one transaction each action commits (record, SLA attempts, RECUR call,
// audit events, notification requests), the success body, the lifecycle
// audit events with their attempt details, NOTIF's request shape and
// occurrenceRef, rechecks, the RECUR call and its cause, rollback when an
// effect fails, SLA's onAttemptOpened, versions and the counting state, and
// the absence of any MRN from audit events. Real IAM, MDATA, SLA and EVAL
// components; stub RECUR and NOTIF siblings that record every call and can
// be told to throw.
//
// Expected behavior comes from
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (Action
// Processing; Counting Rule; Versions and History Rules; Interfaces with
// Other Components: Needs from SLA, Provides to RECUR, Provides to NOTIF),
// docs/intent/notifications/notifications-design.md (Notification request,
// Type Catalog occurrenceRef forms), docs/intent/sla/sla-design.md
// (Missing-owner episodes, Breach record) and
// docs/intent/data-platform/data-platform-design.md (Endpoint style success
// bodies, Audit Event Store, Optimistic concurrency).
//
// Lifecycle audit event details are read as `details.closedAttemptId`,
// `details.outcome` (the closed or withdrawn attempt's outcome) and
// `details.openedAttemptId`, the names the EVAL design gives them.
//
// Test data only: every name, MRN and comment below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { maskMrn } from '../../../src/domain/masking.js';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  COACHING_FIELDS,
  currentOwnerOf,
  driveTo,
  expectOk,
  havenContent,
  MINUTE_MS,
  PIPELINE_ACCOUNTS,
  preparePipelineStore,
  RETURN_CODES,
  startPipelineServer,
  TEXTS,
  uniqueMrn,
} from '../../helpers/server/eval-pipeline-server.js';

const ACC = PIPELINE_ACCOUNTS;
const NOTIFY_KEYS = ['actorUserId', 'causedByUserId', 'context', 'entity', 'kind', 'occurrenceRef', 'programCode', 'type'];
const VALIDATION_KEYS = ['basis', 'counted', 'validatedAtIso', 'validatedByUserId', 'validatedVersionNumber'];

let prepared;
let server;

beforeAll(async () => {
  prepared = await preparePipelineStore();
}, 120000);

afterEach(async () => {
  if (server) await server.close();
  server = null;
});

async function start() {
  server = await startPipelineServer({ document: prepared.document });
  return server;
}

/** The stored audit events a success body lists in meta.auditEventIds. */
function auditOf(h, res) {
  return h.auditEventsById(res.body.meta.auditEventIds);
}

/** The single evaluation lifecycle event of a response (every event except SLA's breach record). */
function lifecycleEventOf(h, res, id) {
  const events = auditOf(h, res).filter((e) => e.action !== 'evaluation.sla_breached');
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({ entityType: 'evaluation', entityId: id, programCode: 'HAVEN' });
  return events[0];
}

/** The `notify` requests a response's transaction queued for one evaluation. */
function notifiesOf(h, res, id) {
  return h.notifyRequestsOf(res).filter((r) => r.kind === 'notify' && r.entity?.entityId === id);
}

/** Asserts one notify request in NOTIF's shape and returns it. */
function expectOneNotify(h, res, id, { type, occurrenceRef, actorUserId, context = {} }) {
  const requests = notifiesOf(h, res, id).filter((r) => r.type === type);
  expect(requests).toHaveLength(1);
  const [request] = requests;
  expect(Object.keys(request).sort()).toEqual(NOTIFY_KEYS);
  expect(request).toEqual({
    kind: 'notify',
    type,
    entity: { entityType: 'evaluation', entityId: id },
    programCode: 'HAVEN',
    occurrenceRef,
    actorUserId,
    causedByUserId: null,
    context,
  });
  return request;
}

function attemptOf(record, attemptId) {
  return record.slaAttempts.find((a) => a.id === attemptId);
}

describe('one transaction per action: audit, attempts, notifications, RECUR and versions', () => {
  // @spec EVAL-CHECK-013, EVAL-CHECK-015, EVAL-CHECK-017, EVAL-CHECK-025, EVAL-IFACE-003, EVAL-IFACE-004, EVAL-IFACE-005, EVAL-COUNT-001, EVAL-COUNT-002, EVAL-COUNT-003, EVAL-COUNT-011, EVAL-VERSION-002, EVAL-VERSION-003, EVAL-REC-002, EVAL-REC-030, SLA-ATTEMPT-017
  it('walks a draft through rework and coaching to closure with exactly the effects each action owns', async () => {
    const h = await start();
    const f = prepared.fixture;
    const content = havenContent(f);
    let version;

    // create (draft with an encounter): evaluation.created opens qas_submission; no RECUR call, no notify.
    h.advance(MINUTE_MS);
    const created = await h.create('qas', { programCode: 'HAVEN', content });
    const body = expectActionEnvelope(created, { status: 201 });
    const id = body.data.id;
    expect(body.effects.created).toEqual(expect.arrayContaining([{ collection: 'evaluations', id, version: body.data.version }]));
    expect(body.data.content.mrn).toBe(content.mrn);
    let stored = h.evaluation(id);
    version = stored.version;
    expect(body.data.version).toBe(version);
    const submission = h.openAttemptOf(id);
    expect(submission.stageType).toBe('qas_submission');
    const createdEvent = lifecycleEventOf(h, created, id);
    expect(createdEvent).toMatchObject({ action: 'evaluation.created', actorUserId: ACC.qas.id });
    expect(createdEvent.details.openedAttemptId).toBe(submission.id);
    expect(Object.keys(stored.validation).sort()).toEqual(VALIDATION_KEYS);
    expect(stored.validation.counted).toBe(false);
    expect(h.recurCallsOf(created)).toEqual([]);
    expect(notifiesOf(h, created, id)).toEqual([]);

    // update: evaluation.draft_saved; version + 1; no version appended, no RECUR call, no notify.
    h.advance(MINUTE_MS);
    const saved = await h.act('qas', id, 'update', { content: { overallComment: 'Clear call; referral confirmed with the caller.' } });
    expectActionEnvelope(saved, { status: 200, primary: { id, version: version + 1 } });
    version += 1;
    expect(lifecycleEventOf(h, saved, id).action).toBe('evaluation.draft_saved');
    stored = h.evaluation(id);
    expect(stored).toMatchObject({ version, currentVersionNumber: 0, versions: [] });
    expect(stored.validation.counted).toBe(false);
    expect(h.recurCallsOf(saved)).toEqual([]);
    expect(notifiesOf(h, saved, id)).toEqual([]);

    // submit: closes qas_submission, opens qa_lead_review, appends version 1, calls RECUR, notifies evaluation_submitted.
    h.advance(MINUTE_MS);
    const configRevision = await h.configRevision('HAVEN', 'qas');
    const submitted = await h.act('qas', id, 'submit', { configRevision });
    expectActionEnvelope(submitted, { status: 200, primary: { id, version: version + 1 } });
    version += 1;
    stored = h.evaluation(id);
    const review1 = h.openAttemptOf(id);
    expect(review1.stageType).toBe('qa_lead_review');
    const submittedEvent = lifecycleEventOf(h, submitted, id);
    expect(submittedEvent).toMatchObject({
      action: 'evaluation.submitted',
      details: { closedAttemptId: submission.id, outcome: 'compliant', openedAttemptId: review1.id },
    });
    expect(attemptOf(stored, submission.id)).toMatchObject({ outcome: 'compliant' });
    expect(stored.versions).toHaveLength(1);
    const version1 = structuredClone(stored.versions[0]);
    expectOneNotify(h, submitted, id, { type: 'evaluation_submitted', occurrenceRef: version1.id, actorUserId: ACC.qas.id });
    const submitCalls = h.recurCallsOf(submitted);
    expect(submitCalls).toHaveLength(1);
    expect(submitCalls[0].cause).toEqual({ kind: 'evaluation_action', evaluationId: id, evaluationAction: 'submit', actorUserId: ACC.qas.id });
    expect(submitCalls[0].before).toMatchObject({ id, version: version - 1, status: 'draft', versions: [] });
    expect(submitCalls[0].after).toMatchObject({ id, status: 'submitted' });
    expect(submitCalls[0].after.versions).toHaveLength(1);
    expect(stored.validation.counted).toBe(false);

    // returnForRework: closes qa_lead_review, opens qas_rework; no version; notifies with the returned rework entry.
    h.advance(MINUTE_MS);
    const returned = await h.act('qaLead', id, 'returnForRework', { reason: TEXTS.returnReason, returnReasonCodes: RETURN_CODES.map((c) => ({ ...c })) });
    expectActionEnvelope(returned, { status: 200, primary: { id, version: version + 1 } });
    version += 1;
    stored = h.evaluation(id);
    const rework = h.openAttemptOf(id);
    expect(rework.stageType).toBe('qas_rework');
    expect(lifecycleEventOf(h, returned, id)).toMatchObject({
      action: 'evaluation.returned_for_rework',
      actorUserId: ACC.qaLead.id,
      details: { closedAttemptId: review1.id, outcome: 'compliant', openedAttemptId: rework.id },
    });
    expect(stored.versions).toEqual([version1]);
    const returnedEntry = stored.reworkHistory.filter((e) => e.kind === 'returned').at(-1);
    expectOneNotify(h, returned, id, { type: 'evaluation_returned_for_rework', occurrenceRef: returnedEntry.id, actorUserId: ACC.qaLead.id });
    expect(stored.validation.counted).toBe(false);

    // Rework save that changes the MRN: draft_saved again.
    h.advance(MINUTE_MS);
    const newMrn = uniqueMrn();
    const reworkSave = await h.act('qas', id, 'update', { content: { mrn: newMrn } });
    expectActionEnvelope(reworkSave, { status: 200, primary: { id, version: version + 1 } });
    version += 1;
    expect(lifecycleEventOf(h, reworkSave, id).action).toBe('evaluation.draft_saved');
    expect(h.recurCallsOf(reworkSave)).toEqual([]);

    // Resubmission: evaluation.resubmitted, version 2, version 1 untouched, not counted while awaiting review.
    h.advance(MINUTE_MS);
    const resubmitted = await h.act('qas', id, 'submit', {});
    expectActionEnvelope(resubmitted, { status: 200, primary: { id, version: version + 1 } });
    version += 1;
    stored = h.evaluation(id);
    const review2 = h.openAttemptOf(id);
    expect(lifecycleEventOf(h, resubmitted, id)).toMatchObject({
      action: 'evaluation.resubmitted',
      details: { closedAttemptId: rework.id, outcome: 'compliant', openedAttemptId: review2.id },
    });
    expect(stored.versions).toHaveLength(2);
    expect(stored.versions[0]).toEqual(version1);
    expect(stored.versions[1].content.mrn).toBe(newMrn);
    const version2 = structuredClone(stored.versions[1]);
    expectOneNotify(h, resubmitted, id, { type: 'evaluation_resubmitted', occurrenceRef: version2.id, actorUserId: ACC.qas.id });
    expect(h.recurCallsOf(resubmitted).map((c) => c.cause.evaluationAction)).toEqual(['submit']);
    expect(stored.validation.counted).toBe(false);

    // assignToOperations validates version 2 and calls RECUR with before not counted and after counted.
    h.advance(MINUTE_MS);
    const decidedAtIso = h.clock.nowIso();
    const assigned = await h.act('qaLead', id, 'assignToOperations', { assignedOpsUserId: ACC.opsPersonnel.id, instructions: TEXTS.instructions });
    expectActionEnvelope(assigned, { status: 200, primary: { id, version: version + 1 } });
    version += 1;
    stored = h.evaluation(id);
    const coaching1 = h.openAttemptOf(id);
    expect(lifecycleEventOf(h, assigned, id)).toMatchObject({
      action: 'evaluation.assigned_to_operations',
      details: { closedAttemptId: review2.id, outcome: 'compliant', openedAttemptId: coaching1.id },
    });
    expect(stored.validation).toEqual({ counted: true, validatedVersionNumber: 2, validatedAtIso: decidedAtIso, validatedByUserId: ACC.qaLead.id, basis: 'qa_lead_decision' });
    const assignCalls = h.recurCallsOf(assigned);
    expect(assignCalls).toHaveLength(1);
    expect(assignCalls[0].cause).toEqual({ kind: 'evaluation_action', evaluationId: id, evaluationAction: 'assignToOperations', actorUserId: ACC.qaLead.id });
    expect(assignCalls[0].before.validation.counted).toBe(false);
    expect(assignCalls[0].after.validation).toMatchObject({ counted: true, validatedVersionNumber: 2, basis: 'qa_lead_decision' });
    expectOneNotify(h, assigned, id, { type: 'evaluation_assigned_to_operations', occurrenceRef: stored.reviewDecisions.at(-1).id, actorUserId: ACC.qaLead.id });
    expect(stored.versions).toEqual([version1, version2]);

    // saveCoachingDraft: no attempt change, no RECUR call, no notify.
    h.advance(MINUTE_MS);
    const draftSaved = await h.act('opsPersonnel', id, 'saveCoachingDraft', { notes: COACHING_FIELDS.notes });
    expectActionEnvelope(draftSaved, { status: 200, primary: { id, version: version + 1 } });
    version += 1;
    expect(lifecycleEventOf(h, draftSaved, id).action).toBe('evaluation.coaching_draft_saved');
    expect(h.openAttemptOf(id).id).toBe(coaching1.id);
    expect(h.recurCallsOf(draftSaved)).toEqual([]);
    expect(notifiesOf(h, draftSaved, id)).toEqual([]);

    // submitCoaching: closes ops_coaching, opens qa_lead_verification; notifies with coachingResponse.id.
    h.advance(MINUTE_MS);
    const coached = await h.act('opsPersonnel', id, 'submitCoaching', structuredClone(COACHING_FIELDS));
    expectActionEnvelope(coached, { status: 200, primary: { id, version: version + 1 } });
    version += 1;
    stored = h.evaluation(id);
    const verification1 = h.openAttemptOf(id);
    expect(lifecycleEventOf(h, coached, id)).toMatchObject({
      action: 'evaluation.coaching_submitted',
      actorUserId: ACC.opsPersonnel.id,
      details: { closedAttemptId: coaching1.id, outcome: 'compliant', openedAttemptId: verification1.id },
    });
    const response1Id = stored.coachingResponse.id;
    expectOneNotify(h, coached, id, { type: 'coaching_submitted', occurrenceRef: response1Id, actorUserId: ACC.opsPersonnel.id });
    expect(h.recurCallsOf(coached)).toEqual([]);

    // returnCoaching: notifies with the returned response's coachingHistory entry.
    h.advance(MINUTE_MS);
    const coachingReturned = await h.act('qaLead', id, 'returnCoaching', { reason: TEXTS.coachingReturnReason });
    expectActionEnvelope(coachingReturned, { status: 200, primary: { id, version: version + 1 } });
    version += 1;
    stored = h.evaluation(id);
    const coaching2 = h.openAttemptOf(id);
    expect(lifecycleEventOf(h, coachingReturned, id)).toMatchObject({
      action: 'evaluation.coaching_returned',
      details: { closedAttemptId: verification1.id, outcome: 'compliant', openedAttemptId: coaching2.id },
    });
    expectOneNotify(h, coachingReturned, id, { type: 'coaching_returned', occurrenceRef: stored.coachingHistory.at(-1).id, actorUserId: ACC.qaLead.id });
    expect(stored.coachingHistory.at(-1).id).toBe(response1Id);
    expect(h.recurCallsOf(coachingReturned)).toEqual([]);

    // Second coaching submission: a new coachingResponse.id.
    h.advance(MINUTE_MS);
    const coachedAgain = await h.act('opsPersonnel', id, 'submitCoaching', structuredClone(COACHING_FIELDS));
    expectActionEnvelope(coachedAgain, { status: 200, primary: { id, version: version + 1 } });
    version += 1;
    stored = h.evaluation(id);
    const verification2 = h.openAttemptOf(id);
    expect(stored.coachingResponse.id).not.toBe(response1Id);
    expectOneNotify(h, coachedAgain, id, { type: 'coaching_submitted', occurrenceRef: stored.coachingResponse.id, actorUserId: ACC.opsPersonnel.id });

    // acceptCoaching: closes the verification, opens nothing, validation unchanged, notifies with closure.id.
    h.advance(MINUTE_MS);
    const validationBefore = structuredClone(stored.validation);
    const accepted = await h.act('qaLead', id, 'acceptCoaching', { comment: TEXTS.acceptComment });
    expectActionEnvelope(accepted, { status: 200, primary: { id, version: version + 1 } });
    version += 1;
    stored = h.evaluation(id);
    const acceptedEvent = lifecycleEventOf(h, accepted, id);
    expect(acceptedEvent).toMatchObject({ action: 'evaluation.coaching_accepted', details: { closedAttemptId: verification2.id, outcome: 'compliant' } });
    expect(acceptedEvent.details.openedAttemptId ?? null).toBeNull();
    expect(h.openAttemptOf(id)).toBeNull();
    expectOneNotify(h, accepted, id, { type: 'coaching_accepted', occurrenceRef: stored.closure.id, actorUserId: ACC.qaLead.id });
    expect(stored.validation).toEqual(validationBefore);
    expect(h.recurCallsOf(accepted)).toEqual([]);

    // Decisions and coaching appended no version; both snapshots are exactly as appended.
    expect(stored).toMatchObject({ status: 'closed', version, currentVersionNumber: 2 });
    expect(stored.versions).toEqual([version1, version2]);

    // No notification request carries a recipient, free text or an MRN, full or masked.
    const requests = h.notifyRequests().filter((r) => r.entity?.entityId === id);
    expect(requests.length).toBeGreaterThanOrEqual(8);
    const text = JSON.stringify(requests);
    for (const forbidden of [
      content.mrn,
      maskMrn(content.mrn),
      newMrn,
      maskMrn(newMrn),
      TEXTS.returnReason,
      TEXTS.coachingReturnReason,
      TEXTS.acceptComment,
      TEXTS.instructions,
      COACHING_FIELDS.notes,
    ]) {
      expect(text).not.toContain(forbidden);
    }
    for (const request of requests) {
      expect(request).not.toHaveProperty('recipientUserId');
      expect(request).not.toHaveProperty('recipientUserIds');
    }
  }, 60000);

  // @spec EVAL-CHECK-017, EVAL-CHECK-018, EVAL-CHECK-025, EVAL-IFACE-003, EVAL-IFACE-004, EVAL-COUNT-011, EVAL-COUNT-001, EVAL-COUNT-003, EVAL-VERSION-002
  it('writes the remaining lifecycle codes with their occurrenceRef forms and RECUR causes', async () => {
    const h = await start();
    const f = prepared.fixture;

    // Create with submit: evaluation.created and evaluation.submitted, plus the side-effect event RECUR appends; RECUR cause evaluationAction "create".
    h.advance(MINUTE_MS);
    const configRevision = await h.configRevision('HAVEN', 'qas');
    h.recur.auditNext();
    const created = await h.create('qas', { programCode: 'HAVEN', content: havenContent(f), submit: true, configRevision });
    expectActionEnvelope(created, { status: 201 });
    const id = created.body.data.id;
    let stored = h.evaluation(id);
    const createdEvents = auditOf(h, created);
    expect(createdEvents.map((e) => e.action).sort()).toEqual(['evaluation.created', 'evaluation.submitted', 'recurrence_case.opened']);
    const submission = stored.slaAttempts.find((a) => a.stageType === 'qas_submission');
    const review = h.openAttemptOf(id);
    expect(submission).toMatchObject({ startBasis: 'submit', outcome: 'compliant' });
    expect(createdEvents.find((e) => e.action === 'evaluation.submitted').details).toMatchObject({
      closedAttemptId: submission.id,
      outcome: 'compliant',
      openedAttemptId: review.id,
    });
    expect(h.recurCallsOf(created).map((c) => c.cause)).toEqual([
      { kind: 'evaluation_action', evaluationId: id, evaluationAction: 'create', actorUserId: ACC.qas.id },
    ]);
    expectOneNotify(h, created, id, { type: 'evaluation_submitted', occurrenceRef: stored.versions[0].id, actorUserId: ACC.qas.id });

    // closeNotEscalated: occurrenceRef closure.id; RECUR call.
    h.advance(MINUTE_MS);
    const closed = await h.act('qaLead', id, 'closeNotEscalated', { comment: TEXTS.closeComment });
    expectActionEnvelope(closed, { status: 200, primary: { id } });
    stored = h.evaluation(id);
    expect(lifecycleEventOf(h, closed, id)).toMatchObject({ action: 'evaluation.closed_not_escalated', details: { closedAttemptId: review.id, outcome: 'compliant' } });
    expectOneNotify(h, closed, id, { type: 'evaluation_closed_not_escalated', occurrenceRef: stored.closure.id, actorUserId: ACC.qaLead.id });
    expect(h.recurCallsOf(closed).map((c) => c.cause.evaluationAction)).toEqual(['closeNotEscalated']);
    // The decision appends no version and validates version 1.
    expect(stored.versions).toHaveLength(1);
    expect(stored.currentVersionNumber).toBe(1);
    expect(stored.validation).toMatchObject({ counted: true, validatedVersionNumber: 1, basis: 'qa_lead_decision' });

    // correctEncounter and correctCareNavigator: occurrenceRef the correction history entry.
    h.advance(MINUTE_MS);
    const encounter = await h.act('qaLead', id, 'correctEncounter', { encounterLocal: '2026-10-02T10:30', reason: TEXTS.correctionReason });
    expectActionEnvelope(encounter, { status: 200, primary: { id } });
    stored = h.evaluation(id);
    expect(lifecycleEventOf(h, encounter, id).action).toBe('evaluation.encounter_corrected');
    expectOneNotify(h, encounter, id, {
      type: 'evaluation_encounter_corrected',
      occurrenceRef: stored.encounterCorrectionHistory.at(-1).id,
      actorUserId: ACC.qaLead.id,
    });
    expect(h.recurCallsOf(encounter).map((c) => c.cause.evaluationAction)).toEqual(['correctEncounter']);
    // The validation is carried to the corrected version: still counted.
    expect(stored.validation).toMatchObject({ counted: true, validatedVersionNumber: stored.currentVersionNumber });

    h.advance(MINUTE_MS);
    const navigator = await h.act('qaLead', id, 'correctCareNavigator', { careNavigatorId: f.careNavigators.blake.id, reason: TEXTS.correctionReason });
    expectActionEnvelope(navigator, { status: 200, primary: { id } });
    stored = h.evaluation(id);
    expect(lifecycleEventOf(h, navigator, id).action).toBe('evaluation.care_navigator_corrected');
    expectOneNotify(h, navigator, id, {
      type: 'evaluation_care_navigator_corrected',
      occurrenceRef: stored.careNavigatorCorrectionHistory.at(-1).id,
      actorUserId: ACC.qaLead.id,
    });
    expect(stored.validation).toMatchObject({ counted: true, validatedVersionNumber: stored.currentVersionNumber });

    // adminReopen to QA Lead Review: context carries destination only.
    h.advance(MINUTE_MS);
    const reopened = await h.act('admin', id, 'adminReopen', { destination: 'qa_lead_review', reason: TEXTS.reopenReason });
    expectActionEnvelope(reopened, { status: 200, primary: { id } });
    stored = h.evaluation(id);
    const reopenedEvent = lifecycleEventOf(h, reopened, id);
    expect(reopenedEvent).toMatchObject({ action: 'evaluation.reopened', actorUserId: ACC.admin.id, details: { openedAttemptId: h.openAttemptOf(id).id } });
    expectOneNotify(h, reopened, id, {
      type: 'evaluation_reopened',
      occurrenceRef: stored.administrativeReopenings.at(-1).id,
      actorUserId: ACC.admin.id,
      context: { destination: 'qa_lead_review' },
    });
    expect(h.recurCallsOf(reopened).map((c) => c.cause.evaluationAction)).toEqual(['adminReopen']);
    // Reopened to QA Lead Review: the evaluation stays counted, on the reopening's version.
    expect(stored.status).toBe('submitted');
    expect(stored.validation).toMatchObject({ counted: true, validatedVersionNumber: stored.currentVersionNumber });

    // An Administrator's draft deletion: evaluation.deleted, occurrenceRef deleted@<deleted.atIso>.
    const adminDraft = await driveTo(h, f, 'draft');
    h.advance(MINUTE_MS);
    const adminDeleted = await h.act('admin', adminDraft.id, 'deleteDraft', { reason: TEXTS.deleteReason });
    expectActionEnvelope(adminDeleted, { status: 200, primary: { id: adminDraft.id } });
    const deletedRecord = h.evaluation(adminDraft.id);
    expect(lifecycleEventOf(h, adminDeleted, adminDraft.id)).toMatchObject({ action: 'evaluation.deleted', details: { outcome: 'not_applicable' } });
    expectOneNotify(h, adminDeleted, adminDraft.id, {
      type: 'evaluation_draft_deleted',
      occurrenceRef: `deleted@${deletedRecord.deleted.atIso}`,
      actorUserId: ACC.admin.id,
    });

    // An Administrator's restore: evaluation.restored, occurrenceRef restore@<the reversed deletion's atIso>.
    h.advance(MINUTE_MS);
    const adminRestored = await h.act('admin', adminDraft.id, 'restoreDraft', {});
    expectActionEnvelope(adminRestored, { status: 200, primary: { id: adminDraft.id } });
    expect(lifecycleEventOf(h, adminRestored, adminDraft.id).action).toBe('evaluation.restored');
    expectOneNotify(h, adminRestored, adminDraft.id, {
      type: 'evaluation_restored',
      occurrenceRef: `restore@${deletedRecord.deleted.atIso}`,
      actorUserId: ACC.admin.id,
    });
  }, 60000);

  // @spec EVAL-IFACE-010, EVAL-COUNT-011, EVAL-CHECK-017, EVAL-CHECK-025, EVAL-COUNT-002
  it('queues a recheck and no notify when the assigned QAS deletes or restores their own draft, and calls RECUR with no counted version', async () => {
    const h = await start();
    const { id } = await driveTo(h, prepared.fixture, 'draft');
    const attempt = h.openAttemptOf(id);
    const validationBefore = structuredClone(h.evaluation(id).validation);

    h.advance(MINUTE_MS);
    const deleted = await h.act('qas', id, 'deleteDraft', {});
    expectActionEnvelope(deleted, { status: 200, primary: { id } });
    expect(lifecycleEventOf(h, deleted, id)).toMatchObject({ action: 'evaluation.deleted', details: { closedAttemptId: attempt.id, outcome: 'not_applicable' } });
    expect(notifiesOf(h, deleted, id)).toEqual([]);
    expect(h.notifyRequestsOf(deleted)).toEqual(expect.arrayContaining([{ kind: 'recheck', entity: { entityType: 'evaluation', entityId: id } }]));
    const deleteCalls = h.recurCallsOf(deleted);
    expect(deleteCalls.map((c) => c.cause)).toEqual([{ kind: 'evaluation_action', evaluationId: id, evaluationAction: 'deleteDraft', actorUserId: ACC.qas.id }]);
    expect(deleteCalls[0].before.validation.counted).toBe(false);
    expect(deleteCalls[0].after.validation.counted).toBe(false);
    expect(deleteCalls[0].after.deleted).not.toBeNull();
    expect(h.evaluation(id).validation).toEqual(validationBefore);

    h.advance(MINUTE_MS);
    const restored = await h.act('qas', id, 'restoreDraft', {});
    expectActionEnvelope(restored, { status: 200, primary: { id } });
    const continuation = h.openAttemptOf(id);
    expect(continuation.startBasis).toBe('restore_continuation');
    expect(lifecycleEventOf(h, restored, id)).toMatchObject({ action: 'evaluation.restored', details: { openedAttemptId: continuation.id } });
    expect(notifiesOf(h, restored, id)).toEqual([]);
    expect(h.notifyRequestsOf(restored)).toEqual(expect.arrayContaining([{ kind: 'recheck', entity: { entityType: 'evaluation', entityId: id } }]));
    expect(h.recurCallsOf(restored).map((c) => c.cause.evaluationAction)).toEqual(['restoreDraft']);
    expect(h.evaluation(id).validation).toEqual(validationBefore);
  });
});

describe('breach documentation in an action', () => {
  // @spec EVAL-CHECK-017, DATA-CONC-013, EVAL-CHECK-025
  it('lists SLA breach record in meta.auditEventIds and increments version once when the action documents a breach', async () => {
    const h = await start();
    const { id } = await driveTo(h, prepared.fixture, 'draft');
    const attempt = h.openAttemptOf(id);
    h.setClock(new Date(Date.parse(attempt.deadlineIso) + MINUTE_MS).toISOString());
    const before = h.evaluation(id);
    const configRevision = await h.configRevision('HAVEN', 'qas');
    const breach = h.breach();

    const res = await h.act('qas', id, 'submit', { configRevision, breach });

    expectActionEnvelope(res, { status: 200, primary: { id, version: before.version + 1 } });
    const events = auditOf(h, res);
    expect(events.map((e) => e.action).sort()).toEqual(['evaluation.sla_breached', 'evaluation.submitted']);
    expect(events.find((e) => e.action === 'evaluation.sla_breached')).toMatchObject({ entityId: id, details: { attemptId: attempt.id, breachedAtIso: attempt.deadlineIso } });
    expect(events.find((e) => e.action === 'evaluation.submitted').details).toMatchObject({ closedAttemptId: attempt.id, outcome: 'noncompliant' });
    const stored = h.evaluation(id);
    expect(stored.version).toBe(before.version + 1);
    expect(attemptOf(stored, attempt.id)).toMatchObject({
      outcome: 'noncompliant',
      breachedAtIso: attempt.deadlineIso,
      breach: { breachCategoryId: breach.breachCategoryId, explanation: breach.explanation, categoryLabelSnapshot: 'Workload', documentedByUserId: ACC.qas.id },
    });
  });
});

describe('no status change without a human action', () => {
  // @spec EVAL-STATE-021
  it('leaves overdue evaluations unchanged when the SLA scan runs past their deadlines', async () => {
    const h = await start();
    const f = prepared.fixture;
    const draft = await driveTo(h, f, 'draft');
    const submitted = await driveTo(h, f, 'submitted');
    const coaching = await driveTo(h, f, 'assigned_ops');
    const latest = [draft.id, submitted.id, coaching.id]
      .map((id) => Date.parse(h.openAttemptOf(id).deadlineIso))
      .reduce((a, b) => Math.max(a, b), 0);
    h.setClock(new Date(latest + 60 * MINUTE_MS).toISOString());
    const before = [draft.id, submitted.id, coaching.id].map((id) => structuredClone(h.evaluation(id)));

    await h.runner.run('sla.scan', { kind: 'manual' });
    await h.runner.run('sla.scan', { kind: 'manual' });

    expect([draft.id, submitted.id, coaching.id].map((id) => h.evaluation(id))).toEqual(before);
    expect(before.map((r) => r.status)).toEqual(['draft', 'submitted', 'assigned_ops']);
    // The scan recorded each breach as an audit event with no actor, and wrote no evaluation event of its own.
    for (const id of [draft.id, submitted.id, coaching.id]) {
      const scanEvents = h.auditEventsFor(id).filter((e) => e.jobName === 'sla.scan');
      expect(scanEvents.map((e) => e.action)).toEqual(['evaluation.sla_breached']);
      expect(scanEvents[0].actorUserId).toBeNull();
    }
  });
});

describe('rollback when an effect fails', () => {
  // @spec EVAL-CHECK-014, EVAL-CHECK-013
  it('commits nothing when RECUR throws, and the same submission succeeds once RECUR accepts the call', async () => {
    const h = await start();
    const { id } = await driveTo(h, prepared.fixture, 'draft');
    const before = structuredClone(h.evaluation(id));
    const storeRev = h.storeRev();
    const auditCount = h.auditEvents().length;
    const notifyCount = h.notify.calls.length;
    const configRevision = await h.configRevision('HAVEN', 'qas');
    const client = await h.as('qas');
    const body = { baseVersion: before.version, configRevision };

    h.recur.failNext();
    const failed = await client.action('evaluations', id, 'submit', body);

    expectErrorEnvelope(failed, { status: 500, code: 'INTERNAL_ERROR' });
    expect(h.evaluation(id)).toEqual(before);
    expect(h.storeRev()).toBe(storeRev);
    expect(h.auditEvents()).toHaveLength(auditCount);
    expect(h.notify.calls).toHaveLength(notifyCount);

    const retried = await client.action('evaluations', id, 'submit', body);
    expectActionEnvelope(retried, { status: 200, primary: { id, version: before.version + 1 } });
    expect(h.evaluation(id).status).toBe('submitted');
  });

  // @spec EVAL-CHECK-014
  it('commits nothing when the notification step throws', async () => {
    const h = await start();
    const { id } = await driveTo(h, prepared.fixture, 'submitted');
    const before = structuredClone(h.evaluation(id));
    const storeRev = h.storeRev();
    const auditCount = h.auditEvents().length;
    await h.as('qaLead');

    h.notify.failNext();
    const failed = await h.act('qaLead', id, 'assignToOperations', { assignedOpsUserId: ACC.opsPersonnel.id, instructions: TEXTS.instructions });

    expectErrorEnvelope(failed, { status: 500, code: 'INTERNAL_ERROR' });
    expect(h.evaluation(id)).toEqual(before);
    expect(h.storeRev()).toBe(storeRev);
    expect(h.auditEvents()).toHaveLength(auditCount);
    expect(h.evaluation(id)).toMatchObject({ status: 'submitted', assignedOpsUserId: null, validation: { counted: false } });
  });
});

describe("SLA's onAttemptOpened", () => {
  // @spec EVAL-IFACE-015, SLA-EVENT-010
  it('starts a missing-owner episode in slaOwnerEpisodes when a submission opens a QA Lead pool with no eligible member', async () => {
    const h = await start();
    const { id } = await driveTo(h, prepared.fixture, 'draft');
    expect(h.episodesFor(id)).toEqual([]);
    await h.deactivateUser('qaLead');
    h.advance(MINUTE_MS);
    const openedAtIso = h.clock.nowIso();
    const configRevision = await h.configRevision('HAVEN', 'qas');

    const res = await h.act('qas', id, 'submit', { configRevision });

    expectActionEnvelope(res, { status: 200, primary: { id } });
    const review = h.openAttemptOf(id);
    const owner = currentOwnerOf(review);
    expect(owner).toMatchObject({ ownerKind: 'role_pool', ownerRole: 'qa_lead' });
    const episodes = h.episodesFor(id);
    expect(episodes).toHaveLength(1);
    expect(episodes[0]).toMatchObject({
      programCode: 'HAVEN',
      evaluationId: id,
      attemptId: review.id,
      ownershipEntryId: owner.id,
      missingOwnerSinceIso: openedAtIso,
      startedBy: 'attempt_open',
      reasonAtStart: 'pool_empty',
      endedAtIso: null,
    });
    // No episode marker on the evaluation record.
    for (const entry of review.ownershipHistory) expect(entry).not.toHaveProperty('missingOwnerSinceIso');
    expect(
      h.notifyRequestsOf(res).filter((r) => r.type === 'sla_missing_owner').map((r) => r.occurrenceRef),
    ).toEqual([`${review.id}#${owner.id}#${openedAtIso}`]);
    // SLA-EVENT-010 (SLA design, Events emitted to NOTIF): the request shape only, so no
    // recipients, owners, deadlines, reasons or other free text; context names the entry.
    for (const request of h.notifyRequestsOf(res).filter((r) => r.type === 'sla_missing_owner')) {
      expect(Object.keys(request).sort()).toEqual(['actorUserId', 'causedByUserId', 'context', 'entity', 'kind', 'occurrenceRef', 'programCode', 'type']);
      expect(request.context).toEqual({ attemptId: review.id, ownershipEntryId: owner.id });
    }
  });
});

describe('no MRN in any audit event', () => {
  const SAVED_COMMENT = 'Rework note: the caller confirmed the referral.';

  // @spec IAM-MRN-013, IAM-MRN-014, EVAL-VERSION-005
  it('records an MRN change only as the field name and never an MRN value, full or masked', async () => {
    const h = await start();
    const f = prepared.fixture;
    const { id, record } = await driveTo(h, f, 'returned');
    const firstMrn = record.content.mrn;
    const secondMrn = uniqueMrn();
    const draft = await driveTo(h, f, 'draft');
    const draftMrn = draft.record.content.mrn;
    const draftNewMrn = uniqueMrn();

    h.advance(MINUTE_MS);
    const draftSave = await h.act('qas', draft.id, 'update', { content: { mrn: draftNewMrn } });
    expectOk(draftSave, 'Changing the draft MRN');
    h.advance(MINUTE_MS);
    const reworkSave = await h.act('qas', id, 'update', { content: { mrn: secondMrn } });
    expectOk(reworkSave, 'Changing the rework MRN');
    h.advance(MINUTE_MS);
    const commentSave = await h.act('qas', id, 'update', { content: { overallComment: SAVED_COMMENT } });
    expectOk(commentSave, 'Changing the overall comment');
    h.advance(MINUTE_MS);
    const resubmitted = await h.act('qas', id, 'submit', {});
    expectActionEnvelope(resubmitted, { status: 200, primary: { id } });

    // Each MRN change is recorded as the field name only.
    for (const [save, evaluationId] of [[draftSave, draft.id], [reworkSave, id]]) {
      const event = lifecycleEventOf(h, save, evaluationId);
      expect(event.action).toBe('evaluation.draft_saved');
      expect(event.changes).toEqual([{ field: 'content.mrn', from: null, to: null }]);
    }
    // A content diff carries only its changed paths, never their values.
    const commentEvent = lifecycleEventOf(h, commentSave, id);
    expect(commentEvent.changes).toEqual([{ field: 'content.overallComment', from: null, to: null }]);
    expect(JSON.stringify(commentEvent)).not.toContain(SAVED_COMMENT);
    const resubmittedEvent = lifecycleEventOf(h, resubmitted, id);
    expect(resubmittedEvent.details.changedPaths.length).toBeGreaterThan(0);
    for (const changed of resubmittedEvent.details.changedPaths) expect(typeof changed).toBe('string');
    expect(resubmittedEvent.details.changedPaths).toEqual(expect.arrayContaining(['content.mrn', 'content.overallComment']));
    expect(JSON.stringify(resubmittedEvent)).not.toContain(SAVED_COMMENT);
    for (const event of h.auditEvents().filter((e) => e.action === 'evaluation.draft_saved')) {
      for (const change of event.changes ?? []) expect([change.from, change.to]).toEqual([null, null]);
    }

    const stored = h.evaluation(id);
    const resubmittedEntry = stored.reworkHistory.filter((e) => e.kind === 'resubmitted').at(-1);
    expect(resubmittedEntry.changedPaths.map((p) => (typeof p === 'string' ? p : p.path))).toContain('content.mrn');

    const values = [firstMrn, secondMrn, draftMrn, draftNewMrn].flatMap((mrn) => [mrn, maskMrn(mrn)]);
    for (const event of h.auditEvents()) {
      const text = JSON.stringify(event);
      for (const value of values) expect(text).not.toContain(value);
      for (const change of event.changes ?? []) {
        if (/mrn/i.test(String(change.field))) {
          expect(change.from ?? null).toBeNull();
          expect(change.to ?? null).toBeNull();
        }
      }
    }
  });
});
