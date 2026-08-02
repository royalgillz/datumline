// @vitest-environment node
//
// API tests for the pre-action governance activations at the shared
// service-layer action entry (sub-slice 2e, area A10): before an evaluation
// action that opens, closes or withdraws an SLA attempt, the due scheduled
// `sla.activations` work for the evaluation's program runs in its own job
// transaction, with scheduling off, so the action sees the configuration and
// breach categories effective at action time.
//
// Expected behavior comes from:
//   - docs/intent/sla/sla-design.md, Stage transitions driven by EVAL
//     actions, "Activation before stage changes": after DATA's check-order
//     steps 1 to 7 and before the action, the entry runs the due activations
//     for the program as their own job transaction (`jobName:
//     "sla.activations"`, `ctx.trigger.kind: "pre_action"`, `source: "job"`),
//     even with `GL_JOBS=off`, updating the `sla.activations` run record; the
//     activation's result stands even when the action is then rejected; a
//     failed activation (`activation_failed`) never blocks the action; the
//     action uses whichever revision is live; a retry finds nothing due, so
//     activation events are never written twice; breach categories are
//     validated against the list effective at action time; SLA
//     Configuration Governance and Breach Category Governance (Activation,
//     `activation_failed`, events, audit codes);
//   - docs/intent/data-platform/data-platform-design.md, Check order
//     ("Pre-action activations": job actor `{ system: true, jobName:
//     "sla.activations" }`, source `job`, the triggering request's
//     `requestId`; the idempotency key lookup comes before them), Background
//     Job Runner (run records: `runs`, `lastOutcome` `changed` when the run
//     committed, `ok` when it committed nothing, `lastFinishedAtIso`), Audit
//     Event Store (`source`, `jobName`, `requestId`, null actor for jobs);
//   - docs/intent/evaluation-workflow/evaluation-workflow-design.md, Pipeline
//     and check order: create, `update`, `submit`, the QA Lead decisions,
//     coaching submit, return and accept, `adminReopen`, `deleteDraft` and
//     `restoreDraft` are registered `attemptChanging`; `saveCoachingDraft` and
//     the corrections are not.
//
// Times: servers start Monday 2026-10-05 11:00 in New York (15:00Z), with
// scheduling off (the test server's GL_JOBS=off). Activation local times
// are New York wall-clock times (EDT, UTC-4).
//
// Assumptions where no design fixes the detail:
//   - a stored `programSlaConfigs.revision` moved by a store edit stands for a
//     base revision that changed while the request was scheduled (no API path
//     can move it while the request is the open item of its subject);
//   - the overlap guard is not exercised here (the job tests cover it).
//
// Test data only. Vitest project 'api' (node environment).

import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  A10_ACCOUNTS as ACC,
  CORRECTION_REASON,
  openAttemptIn,
  prepareA10Store,
  RETURN_REASON,
  startA10Server,
} from '../../helpers/server/eval-sla-a10-server.js';

const RETURN_CODES = Object.freeze([Object.freeze({ code: 'evidence_missing', target: null })]);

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

function runRecord() {
  return structuredClone(server.runner.status('sla.activations'));
}

function requestIdOf(res) {
  return res.headers['x-request-id'];
}

/** The stub NOTIF calls (with their transaction source, job name and request ID) since a mark. */
function callsSince(mark) {
  return server.notify.calls.slice(mark);
}

describe('pre-action activations', () => {
  // @spec SLA-STAGE-021, SLA-STAGE-024, DATA-CHECK-015, DATA-CHECK-017, SLA-EVENT-010
  it('a first save after a scheduled SLA configuration time activates it in its own job transaction (jobs off) and opens qas_submission on the new revision', async () => {
    const draft = await server.createDraft({ encounter: false });
    const request = await server.scheduleSlaConfigChange({ changes: { 'allowancesBusinessHours.qas_submission': 4 }, activationLocal: '2026-10-05T12:00' });
    expect(request.status).toBe('scheduled');

    server.at('2026-10-05T12:30');
    expect(server.configRequest(request.id).status).toBe('scheduled');
    expect(server.slaConfig().revision).toBe(1);
    const before = runRecord();
    const mark = server.notify.calls.length;

    const res = await server.act('qas', draft.id, 'update', { baseVersion: server.versionOf(draft.id), content: { encounterLocal: '2026-10-02T09:30' } });
    expect(res.status, res.text).toBe(200);
    const requestId = requestIdOf(res);

    expect(server.configRequest(request.id)).toMatchObject({
      status: 'activated',
      activatedAtIso: '2026-10-05T16:30:00.000Z',
      effectiveFromIso: '2026-10-05T16:00:00.000Z',
    });
    expect(server.slaConfig()).toMatchObject({ revision: 2, activatedByRequestId: request.id });
    expect(server.slaConfig().allowancesBusinessHours.qas_submission).toBe(4);

    const attempt = openAttemptIn(server.stored(draft.id));
    expect(attempt).toMatchObject({
      stageType: 'qas_submission',
      startBasis: 'first_save',
      startedAtIso: '2026-10-05T16:30:00.000Z',
      allowanceBusinessHours: 4,
      slaConfigRevisionSnapshot: 2,
      deadlineIso: '2026-10-05T20:30:00.000Z',
      dueSoonAtIso: '2026-10-05T18:30:00.000Z',
      followUpAtIso: '2026-10-06T20:30:00.000Z',
    });
    expect(attempt.calendarSnapshot.revision).toBe(server.calendar().revision);

    const activated = server.auditWith('sla_configuration_request.activated', request.id);
    expect(activated).toHaveLength(1);
    expect(activated[0]).toMatchObject({ source: 'job', jobName: 'sla.activations', requestId, actorUserId: null, atIso: '2026-10-05T16:30:00.000Z' });

    const jobCalls = callsSince(mark).filter((c) => c.requests.some((r) => r.type === 'sla_configuration_request_activated'));
    expect(jobCalls).toHaveLength(1);
    expect(jobCalls[0]).toMatchObject({ source: 'job', jobName: 'sla.activations', requestId });
    const activatedRequest = jobCalls[0].requests.find((r) => r.type === 'sla_configuration_request_activated');
    expect(activatedRequest).toMatchObject({
      entity: { entityType: 'sla_configuration_request', entityId: request.id },
      actorUserId: null,
      causedByUserId: ACC.admin.id,
    });
    // No recipients, owners, deadlines or reasons: exactly NOTIF's request keys, with an empty context.
    expect(Object.keys(activatedRequest).sort()).toEqual(['actorUserId', 'causedByUserId', 'context', 'entity', 'kind', 'occurrenceRef', 'programCode', 'type']);
    expect(activatedRequest.context).toEqual({});

    const after = runRecord();
    expect(after.runs).toBe(before.runs + 1);
    expect(after).toMatchObject({ name: 'sla.activations', lastOutcome: 'changed', lastFinishedAtIso: '2026-10-05T16:30:00.000Z' });
  }, 60_000);

  // @spec SLA-STAGE-021, SLA-STAGE-022, DATA-CHECK-015, DATA-CHECK-017, SLA-BREACH-013
  it('a submit that fails on a breach category deactivated at action time keeps the activation, and the retry is validated against the new list', async () => {
    const draft = await server.createDraft();
    const workload = server.category('Workload');
    const changeSet = await server.scheduleBreachCategoryChange({
      operations: [
        { op: 'deactivate', breachCategoryId: workload.id },
        { op: 'create', label: 'Staffing gap' },
      ],
      activationLocal: '2026-10-06T12:00',
    });
    expect(changeSet.status).toBe('scheduled');

    server.at('2026-10-06T12:30');
    expect(server.changeSet(changeSet.id).status).toBe('scheduled');
    const before = server.stored(draft.id);
    const configRevision = await server.configRevision();
    const refused = await server.act('qas', draft.id, 'submit', {
      baseVersion: before.version,
      configRevision,
      breach: { breachCategoryId: workload.id, explanation: 'The audit queue was overloaded after the outage.' },
    });
    const error = expectErrorEnvelope(refused, {
      status: 422,
      code: 'BREACH_DOCUMENTATION_REQUIRED',
      details: { attemptId: before.slaAttempts[0].id, stageType: 'qas_submission', deadlineIso: '2026-10-06T15:00:00.000Z' },
    });
    expect(Object.keys(error.fields)).toContain('breach.breachCategoryId');
    expect(error.details.categories.map((c) => c.label).sort()).toEqual(['Awaiting information', 'Other', 'Staffing gap', 'System issue']);
    expect(server.stored(draft.id)).toEqual(before);

    expect(server.changeSet(changeSet.id)).toMatchObject({ status: 'activated', activatedAtIso: '2026-10-06T16:30:00.000Z', effectiveFromIso: '2026-10-06T16:00:00.000Z' });
    expect(server.category('Workload').active).toBe(false);
    expect(server.category('Staffing gap').active).toBe(true);
    expect(server.slaConfig().breachCategoriesRevision).toBe(2);
    const activated = server.auditWith('breach_category_change_set.activated', changeSet.id);
    expect(activated).toHaveLength(1);
    expect(activated[0]).toMatchObject({ source: 'job', jobName: 'sla.activations', requestId: requestIdOf(refused) });

    const breach = server.breachWith('Staffing gap');
    const { record } = await server.step('qas', draft.id, 'submit', { configRevision, breach });
    expect(record.status).toBe('submitted');
    expect(record.slaAttempts[0]).toMatchObject({
      outcome: 'noncompliant',
      breachDocumentationStatus: 'documented',
      breach: { breachCategoryId: breach.breachCategoryId, categoryLabelSnapshot: 'Staffing gap' },
    });
    expect(server.auditWith('breach_category_change_set.activated', changeSet.id)).toHaveLength(1);
  }, 60_000);

  // @spec SLA-STAGE-023, SLA-STAGE-024, DATA-CHECK-015
  it('a pre-action activation that fails (activation_failed) still lets the action run on the live revision', async () => {
    const draft = await server.createDraft({ encounter: false });
    const request = await server.scheduleSlaConfigChange({ changes: { 'allowancesBusinessHours.qas_submission': 4 }, activationLocal: '2026-10-05T12:00' });
    const live = server.slaConfig();
    await server.storeEdit('programSlaConfigs', live.id, (record) => ({ ...record, revision: 2 }));

    server.at('2026-10-05T12:30');
    const mark = server.notify.calls.length;
    const res = await server.act('qas', draft.id, 'update', { baseVersion: server.versionOf(draft.id), content: { encounterLocal: '2026-10-02T09:30' } });
    expect(res.status, res.text).toBe(200);

    const failed = server.configRequest(request.id);
    expect(failed.status).toBe('activation_failed');
    expect(typeof failed.activationError).toBe('string');
    expect(failed.activationError.length).toBeGreaterThan(0);
    expect(server.slaConfig()).toMatchObject({ revision: 2 });
    expect(server.slaConfig().allowancesBusinessHours.qas_submission).toBe(9);

    expect(openAttemptIn(server.stored(draft.id))).toMatchObject({
      stageType: 'qas_submission',
      startedAtIso: '2026-10-05T16:30:00.000Z',
      allowanceBusinessHours: 9,
      slaConfigRevisionSnapshot: 2,
      deadlineIso: '2026-10-06T16:30:00.000Z',
    });
    const failureCalls = callsSince(mark).filter((c) => c.requests.some((r) => r.type === 'sla_configuration_request_activation_failed'));
    expect(failureCalls).toHaveLength(1);
    expect(failureCalls[0]).toMatchObject({ source: 'job', jobName: 'sla.activations', requestId: requestIdOf(res) });
    expect(server.auditWith('sla_configuration_request.activation_failed', request.id)).toHaveLength(1);
  }, 60_000);

  // @spec SLA-STAGE-025
  it('a replay with the same Idempotency-Key and a later action activate nothing a second time and write no second activation event', async () => {
    const draft = await server.createDraft();
    const changeSet = await server.scheduleBreachCategoryChange({
      operations: [{ op: 'deactivate', breachCategoryId: server.category('System issue').id }],
      activationLocal: '2026-10-05T12:00',
    });

    server.at('2026-10-05T12:30');
    const body = { baseVersion: server.versionOf(draft.id), configRevision: await server.configRevision() };
    const mark = server.notify.calls.length;
    const first = await server.act('qas', draft.id, 'submit', body);
    expectActionEnvelope(first, { status: 200, primary: { id: draft.id } });
    expect(server.changeSet(changeSet.id).status).toBe('activated');
    const afterFirst = runRecord();

    const replay = await server.act('qas', draft.id, 'submit', body, { idempotencyKey: first.idempotencyKey });
    expectActionEnvelope(replay, { status: 200, primary: { id: draft.id }, replay: true });
    expect(runRecord().runs).toBe(afterFirst.runs);

    server.at('2026-10-05T13:00');
    const returned = await server.step('qaLead', draft.id, 'returnForRework', { reason: RETURN_REASON, returnReasonCodes: RETURN_CODES });
    expect(returned.record.status).toBe('returned');
    const afterLater = runRecord();
    expect(afterLater.runs).toBe(afterFirst.runs + 1);
    expect(afterLater.lastOutcome).toBe('ok');

    expect(server.auditWith('breach_category_change_set.activated', changeSet.id)).toHaveLength(1);
    const activatedRequests = callsSince(mark)
      .flatMap((c) => c.requests)
      .filter((r) => r.type === 'breach_category_change_set_activated' && r.entity?.entityId === changeSet.id);
    expect(activatedRequests).toHaveLength(1);
    expect(server.changeSet(changeSet.id).activatedAtIso).toBe('2026-10-05T16:30:00.000Z');
  }, 60_000);

  // @spec DATA-CHECK-015, SLA-STAGE-021
  it('a correction, which changes no attempt, runs no activation; the next attempt-changing action does', async () => {
    const submitted = await server.createSubmitted();
    const changeSet = await server.scheduleBreachCategoryChange({
      operations: [{ op: 'create', label: 'Training session' }],
      activationLocal: '2026-10-05T12:00',
    });

    server.at('2026-10-05T12:30');
    const before = runRecord();
    await server.step('qaLead', submitted.id, 'correctEncounter', { encounterLocal: '2026-10-02T13:00', reason: CORRECTION_REASON });
    expect(server.changeSet(changeSet.id).status).toBe('scheduled');
    expect(runRecord().runs).toBe(before.runs);

    const closed = await server.step('qaLead', submitted.id, 'closeNotEscalated', { comment: 'Meets the standard; nothing to escalate.' });
    expect(closed.record.status).toBe('closed');
    expect(server.changeSet(changeSet.id).status).toBe('activated');
    expect(server.category('Training session').active).toBe(true);
    expect(runRecord().runs).toBe(before.runs + 1);
    expect(server.auditWith('breach_category_change_set.activated', changeSet.id)[0]).toMatchObject({
      jobName: 'sla.activations',
      source: 'job',
      requestId: closed.res.headers['x-request-id'],
    });
  }, 60_000);
});

describe('no pre-action activation before the body is accepted', () => {
  // @spec SLA-STAGE-021, DATA-CHECK-015
  it('leaves a due request scheduled when the request has no Idempotency-Key or fails the body schema, and activates it on the next valid request', async () => {
    const draft = await server.createDraft({ encounter: false });
    const request = await server.scheduleSlaConfigChange({ changes: { 'allowancesBusinessHours.qas_submission': 4 }, activationLocal: '2026-10-05T12:00' });
    server.at('2026-10-05T12:30');
    const before = runRecord();

    const noKey = await server.act('qas', draft.id, 'update', { baseVersion: server.versionOf(draft.id), content: {} }, { idempotencyKey: null });
    expectErrorEnvelope(noKey, { status: 422, code: 'VALIDATION_FAILED', fields: ['header.Idempotency-Key'] });
    const badBody = await server.act('qas', draft.id, 'update', { baseVersion: server.versionOf(draft.id), content: {}, unknownKey: true });
    const badBodyError = expectErrorEnvelope(badBody, { status: 422, code: 'VALIDATION_FAILED' });
    expect(Object.keys(badBodyError.fields)).toContain('unknownKey');

    expect(server.configRequest(request.id).status).toBe('scheduled');
    expect(server.slaConfig().revision).toBe(1);
    expect(runRecord()).toEqual(before);

    const ok = await server.act('qas', draft.id, 'update', { baseVersion: server.versionOf(draft.id), content: { encounterLocal: '2026-10-02T09:30' } });
    expect(ok.status, ok.text).toBe(200);
    expect(server.configRequest(request.id).status).toBe('activated');
    expect(runRecord().runs).toBe(before.runs + 1);
  }, 60_000);
});
