// @vitest-environment node
//
// API tests for active-time recording (sub-slice 2e, area A9): the optional
// `activeSeconds` input of the stage-working evaluation actions, its
// attribution to an SLA attempt and acting user in `activeTime[]`, replay
// without double counting, nothing recorded for 0 or without an attempt,
// no effect on the action or on SLA, and `activeTime[]` absent from every
// response, `details.latest`, bulk result record, audit event, notification
// request and change ref. Also the handlers' use of the transaction clock
// (every stamp equals the manual clock). Real IAM, MDATA, SLA and EVAL
// components, signed-in session clients, a temporary store and a manual
// clock that is not the wall clock.
//
// Expected behavior comes from
// docs/intent/evaluation-workflow/evaluation-workflow-design.md
// (Active-Time Measurement: The request input, Recording, Boundaries and
// privacy; The Evaluation Record, Measurement; Starting Data: the handlers
// take `now` from the transaction context) and
// docs/intent/data-platform/data-platform-design.md (Idempotency replay).
//
// Test data only: every name, MRN and comment below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  COACHING_FIELDS,
  driveTo,
  keysDeep,
  havenContent,
  MINUTE_MS,
  PIPELINE_ACCOUNTS,
  preparePipelineStore,
  startPipelineServer,
  TEXTS,
} from '../../helpers/server/eval-pipeline-server.js';

const ACC = PIPELINE_ACCOUNTS;
const METHOD_KEY = 'visible_focused_input_60s';
/** Distinctive manual-clock instants, far from the wall clock, on Tuesday 2026-10-06 in business hours. */
const T1 = '2026-10-06T14:13:17.000Z';
const T2 = '2026-10-06T14:29:41.000Z';
const T3 = '2026-10-06T14:44:05.000Z';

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

function elementFor(record, attemptId, userId) {
  return (record.activeTime ?? []).filter((e) => e.attemptId === attemptId && e.userId === userId);
}

describe('recording activeSeconds', () => {
  // @spec EVAL-ACTIVE-001, EVAL-ACTIVE-004, EVAL-ACTIVE-006, EVAL-ACTIVE-007, EVAL-ACTIVE-008, EVAL-SEED-001
  it('adds 600 then 300 seconds on the qas_submission attempt as one element with reportCount 2, and a replay adds nothing', async () => {
    const h = await start();
    const client = await h.as('qas');

    h.setClock(T1);
    const created = await client.create('evaluations', { programCode: 'HAVEN', content: havenContent(prepared.fixture), activeSeconds: 600 });
    expectActionEnvelope(created, { status: 201 });
    const id = created.body.data.id;
    const attempt = h.openAttemptOf(id);
    expect(attempt).toMatchObject({ stageType: 'qas_submission', startedAtIso: T1 });
    expect(h.evaluation(id).activeTime).toEqual([
      {
        attemptId: attempt.id,
        stageType: 'qas_submission',
        userId: ACC.qas.id,
        activeSeconds: 600,
        reportCount: 1,
        firstReportedAtIso: T1,
        lastReportedAtIso: T1,
        methodKey: METHOD_KEY,
        source: 'client',
      },
    ]);

    h.setClock(T2);
    const body = { baseVersion: h.evaluation(id).version, content: { overallComment: 'Second pass over the closing summary.' }, activeSeconds: 300 };
    const saved = await client.action('evaluations', id, 'update', body);
    expectActionEnvelope(saved, { status: 200, primary: { id } });
    const afterSave = structuredClone(h.evaluation(id));
    expect(afterSave.activeTime).toEqual([
      {
        attemptId: attempt.id,
        stageType: 'qas_submission',
        userId: ACC.qas.id,
        activeSeconds: 900,
        reportCount: 2,
        firstReportedAtIso: T1,
        lastReportedAtIso: T2,
        methodKey: METHOD_KEY,
        source: 'client',
      },
    ]);

    // Every stamp of the save is the manual clock's instant.
    expect(afterSave.updatedAtIso).toBe(T2);
    expect(h.auditEventsById(saved.body.meta.auditEventIds).map((e) => e.atIso)).toEqual([T2]);
    expect(h.evaluation(id).createdAtIso).toBe(T1);
    expect(h.evaluation(id).encounterFirstEnteredAtIso).toBe(T1);

    // The same request again under the same key is DATA's replay and records nothing.
    h.setClock(T3);
    const replay = await client.action('evaluations', id, 'update', body, { idempotencyKey: saved.idempotencyKey });
    expectActionEnvelope(replay, { status: 200, primary: { id }, replay: true });
    expect(h.evaluation(id)).toEqual(afterSave);
  });

  // @spec EVAL-ACTIVE-005, EVAL-ACTIVE-004, EVAL-ACTIVE-001
  it('records nothing for a draft without an attempt or for 0 seconds, and still applies the action', async () => {
    const h = await start();
    const client = await h.as('qas');
    const content = havenContent(prepared.fixture);
    const encounterLocal = content.encounterLocal;
    delete content.encounterLocal;

    h.advance(MINUTE_MS);
    const created = await client.create('evaluations', { programCode: 'HAVEN', content, activeSeconds: 400 });
    expectActionEnvelope(created, { status: 201 });
    const id = created.body.data.id;
    expect(h.evaluation(id)).toMatchObject({ status: 'draft', slaAttempts: [], activeTime: [] });

    h.advance(MINUTE_MS);
    const noAttempt = await h.act('qas', id, 'update', { content: { overallComment: 'Still waiting for the call time.' }, activeSeconds: 200 });
    expectActionEnvelope(noAttempt, { status: 200, primary: { id } });
    expect(h.evaluation(id)).toMatchObject({ slaAttempts: [], activeTime: [], content: { overallComment: 'Still waiting for the call time.' } });

    // The start save opens qas_submission in its own transaction and receives the seconds it carries.
    h.advance(MINUTE_MS);
    const startSave = await h.act('qas', id, 'update', { content: { encounterLocal }, activeSeconds: 200 });
    expectActionEnvelope(startSave, { status: 200, primary: { id } });
    const attempt = h.openAttemptOf(id);
    expect(attempt.stageType).toBe('qas_submission');
    expect(h.evaluation(id).activeTime).toEqual([
      expect.objectContaining({ attemptId: attempt.id, userId: ACC.qas.id, activeSeconds: 200, reportCount: 1 }),
    ]);

    // 0 seconds on the submit that completes the attempt: applied, nothing recorded.
    h.advance(MINUTE_MS);
    const before = structuredClone(h.evaluation(id).activeTime);
    const configRevision = await h.configRevision('HAVEN', 'qas');
    const submitted = await h.act('qas', id, 'submit', { configRevision, activeSeconds: 0 });
    expectActionEnvelope(submitted, { status: 200, primary: { id } });
    expect(h.evaluation(id).status).toBe('submitted');
    expect(h.evaluation(id).activeTime).toEqual(before);
  });

  // @spec EVAL-ACTIVE-003, EVAL-ACTIVE-004, EVAL-ACTIVE-006
  it('records the seconds of a completing action against the attempt it completes, per acting user', async () => {
    const h = await start();
    const f = prepared.fixture;
    const { id } = await driveTo(h, f, 'submitted');
    const review = h.openAttemptOf(id);

    h.advance(MINUTE_MS);
    const assignedAt = h.clock.nowIso();
    const assigned = await h.act('qaLead', id, 'assignToOperations', { assignedOpsUserId: ACC.opsPersonnel.id, instructions: TEXTS.instructions, activeSeconds: 240 });
    expectActionEnvelope(assigned, { status: 200, primary: { id } });
    const coaching = h.openAttemptOf(id);
    expect(elementFor(h.evaluation(id), review.id, ACC.qaLead.id)).toEqual([
      {
        attemptId: review.id,
        stageType: 'qa_lead_review',
        userId: ACC.qaLead.id,
        activeSeconds: 240,
        reportCount: 1,
        firstReportedAtIso: assignedAt,
        lastReportedAtIso: assignedAt,
        methodKey: METHOD_KEY,
        source: 'client',
      },
    ]);

    h.advance(MINUTE_MS);
    expectActionEnvelope(await h.act('opsPersonnel', id, 'saveCoachingDraft', { notes: COACHING_FIELDS.notes, activeSeconds: 100 }), { status: 200 });
    h.advance(MINUTE_MS);
    const coachedAt = h.clock.nowIso();
    expectActionEnvelope(await h.act('opsPersonnel', id, 'submitCoaching', { ...structuredClone(COACHING_FIELDS), activeSeconds: 50 }), { status: 200 });
    const verification = h.openAttemptOf(id);
    expect(elementFor(h.evaluation(id), coaching.id, ACC.opsPersonnel.id)).toEqual([
      expect.objectContaining({ stageType: 'ops_coaching', activeSeconds: 150, reportCount: 2, lastReportedAtIso: coachedAt }),
    ]);

    h.advance(MINUTE_MS);
    expectActionEnvelope(await h.act('qaLead', id, 'returnCoaching', { reason: TEXTS.coachingReturnReason, activeSeconds: 30 }), { status: 200 });
    expect(elementFor(h.evaluation(id), verification.id, ACC.qaLead.id)).toEqual([
      expect.objectContaining({ stageType: 'qa_lead_verification', activeSeconds: 30, reportCount: 1 }),
    ]);
    // The new ops_coaching attempt has no element until someone works it.
    expect(elementFor(h.evaluation(id), h.openAttemptOf(id).id, ACC.opsPersonnel.id)).toEqual([]);
    expect(h.evaluation(id).activeTime).toHaveLength(3);
  });
});

describe('activeSeconds changes nothing else', () => {
  // @spec EVAL-ACTIVE-001, EVAL-ACTIVE-009
  it('gives the same SLA attempts, outcome, status and counting state with and without activeSeconds', async () => {
    const h = await start();
    const f = prepared.fixture;
    h.advance(MINUTE_MS);
    const withSeconds = await h.create('qas', { programCode: 'HAVEN', content: havenContent(f), activeSeconds: 7200 });
    const without = await h.create('qas', { programCode: 'HAVEN', content: havenContent(f) });
    expectActionEnvelope(withSeconds, { status: 201 });
    expectActionEnvelope(without, { status: 201 });
    const a = withSeconds.body.data.id;
    const b = without.body.data.id;

    h.advance(MINUTE_MS);
    const configRevision = await h.configRevision('HAVEN', 'qas');
    expectActionEnvelope(await h.act('qas', a, 'submit', { configRevision, activeSeconds: 3600 }), { status: 200 });
    expectActionEnvelope(await h.act('qas', b, 'submit', { configRevision }), { status: 200 });

    const pick = (attempt) => {
      const { id: _id, chainRootAttemptId: _root, evaluationId: _evaluation, ownershipHistory, ...rest } = attempt;
      return { ...rest, owners: ownershipHistory.map(({ ownerKind, ownerUserId, ownerRole, assignedAtIso, releasedAtIso }) => ({ ownerKind, ownerUserId, ownerRole, assignedAtIso, releasedAtIso })) };
    };
    const ra = h.evaluation(a);
    const rb = h.evaluation(b);
    expect(ra.slaAttempts.map(pick)).toEqual(rb.slaAttempts.map(pick));
    expect(ra.slaAttempts.map((x) => x.stageType)).toEqual(['qas_submission', 'qa_lead_review']);
    expect({ status: ra.status, score: ra.score, scoreClassification: ra.scoreClassification, effectiveSeverity: ra.effectiveSeverity, validation: ra.validation }).toEqual({
      status: rb.status,
      score: rb.score,
      scoreClassification: rb.scoreClassification,
      effectiveSeverity: rb.effectiveSeverity,
      validation: rb.validation,
    });
    expect(ra.activeTime.map((e) => e.activeSeconds)).toEqual([10800]);
    expect(rb.activeTime).toEqual([]);

    // A refused submission is refused identically with or without the input.
    const draft = await driveTo(h, f, 'draft');
    const incomplete = { content: { results: { L1: { rating: null, comment: null, evidenceTimestamp: null } } } };
    h.advance(MINUTE_MS);
    expectActionEnvelope(await h.act('qas', draft.id, 'update', incomplete), { status: 200 });
    const refusedWith = await h.act('qas', draft.id, 'submit', { configRevision, activeSeconds: 500 });
    const refusedWithout = await h.act('qas', draft.id, 'submit', { configRevision });
    const errWith = expectErrorEnvelope(refusedWith, { status: 422 });
    const errWithout = expectErrorEnvelope(refusedWithout, { status: 422 });
    expect({ code: errWith.code, fields: errWith.fields }).toEqual({ code: errWithout.code, fields: errWithout.fields });
    expect(Object.keys(errWith.fields)).not.toContain('activeSeconds');
  });
});

describe('activeTime is never projected or sent', () => {
  // @spec EVAL-ACTIVE-010
  it('leaves activeTime out of action and create responses, details.latest, bulk records, audit events, notification requests and change refs', async () => {
    const h = await start();
    const f = prepared.fixture;
    const stream = await h.openStream('qaLead');
    const seen = [];

    h.advance(MINUTE_MS);
    const created = await h.create('qas', { programCode: 'HAVEN', content: havenContent(f), activeSeconds: 600 });
    expectActionEnvelope(created, { status: 201 });
    seen.push(created);
    const id = created.body.data.id;
    h.advance(MINUTE_MS);
    const configRevision = await h.configRevision('HAVEN', 'qas');
    const submitted = await h.act('qas', id, 'submit', { configRevision, activeSeconds: 300 });
    expectActionEnvelope(submitted, { status: 200 });
    seen.push(submitted);
    expect(h.evaluation(id).activeTime).toHaveLength(1);

    // details.latest of a stale request, for the author and for the QA Lead.
    seen.push(await h.probe('qas', id));
    seen.push(await h.probe('qaLead', id));
    expect(seen.at(-1).status).toBe(409);

    // A bulk result record.
    h.advance(MINUTE_MS);
    const bulk = await h.bulk('qaLead', 'bulkAssignToOperations', {
      items: [{ id, baseVersion: h.evaluation(id).version }],
      assignedOpsUserId: ACC.opsPersonnel.id,
    });
    expect(bulk.status, bulk.text).toBe(200);
    expect(bulk.body.data.results[0]).toMatchObject({ id, outcome: 'applied' });
    seen.push(bulk);

    // A coaching action response.
    h.advance(MINUTE_MS);
    const draftSaved = await h.act('opsPersonnel', id, 'saveCoachingDraft', { notes: COACHING_FIELDS.notes, activeSeconds: 90 });
    expectActionEnvelope(draftSaved, { status: 200 });
    seen.push(draftSaved);
    expect(h.evaluation(id).activeTime).toHaveLength(2);

    for (const res of seen) {
      const keys = keysDeep(res.body);
      expect(keys.has('activeTime')).toBe(false);
    }
    for (const event of h.auditEventsFor(id)) expect(keysDeep(event).has('activeTime')).toBe(false);
    for (const request of h.notifyRequests()) {
      const keys = keysDeep(request);
      expect(keys.has('activeTime')).toBe(false);
      expect(keys.has('activeSeconds')).toBe(false);
    }

    const lastRev = draftSaved.body.meta.storeRev;
    await stream.waitFor((e) => e.event === 'change' && e.data?.storeRev === lastRev, 3000);
    const refs = stream.events.filter((e) => e.event === 'change').flatMap((e) => e.data.changes);
    expect(refs.filter((r) => r.collection === 'evaluations' && r.id === id).length).toBeGreaterThanOrEqual(3);
    for (const ref of refs) expect(Object.keys(ref).every((k) => ['collection', 'id', 'version', 'op'].includes(k))).toBe(true);
  });
});

describe('activeSeconds on the remaining actions', () => {
  /** The attempts without IDs, owners or instants, and the status: what an action decides. */
  function effectOf(record) {
    return {
      status: record.status,
      attempts: record.slaAttempts.map((a) => ({ stageType: a.stageType, closureKind: a.closureKind, closureReason: a.closureReason, outcome: a.outcome })),
      counted: record.validation.counted,
    };
  }

  // @spec EVAL-ACTIVE-001, EVAL-ACTIVE-003
  it('records the seconds of create with submit, closeNotEscalated, returnForRework and acceptCoaching against the attempt each completes, changing nothing else', async () => {
    const h = await start();
    const f = prepared.fixture;
    const configRevision = await h.configRevision('HAVEN', 'qas');

    h.advance(MINUTE_MS);
    const created = await h.create('qas', { programCode: 'HAVEN', content: havenContent(f), submit: true, configRevision, activeSeconds: 420 });
    expectActionEnvelope(created, { status: 201 });
    const createdId = created.body.data.id;
    const submission = h.evaluation(createdId).slaAttempts.find((a) => a.stageType === 'qas_submission');
    expect(elementFor(h.evaluation(createdId), submission.id, ACC.qas.id)).toEqual([expect.objectContaining({ stageType: 'qas_submission', activeSeconds: 420 })]);

    const cases = [
      ['submitted', 'qaLead', 'closeNotEscalated', { comment: TEXTS.closeComment }],
      ['submitted', 'qaLead', 'returnForRework', { reason: TEXTS.returnReason, returnReasonCodes: [{ code: 'rating_too_low', target: null }] }],
      ['coaching_delivered', 'qaLead', 'acceptCoaching', { comment: TEXTS.acceptComment }],
    ];
    for (const [state, key, action, inputs] of cases) {
      const withSeconds = await driveTo(h, f, state);
      const without = await driveTo(h, f, state);
      const completed = h.openAttemptOf(withSeconds.id);

      h.advance(MINUTE_MS);
      expectActionEnvelope(await h.act(key, withSeconds.id, action, { ...inputs, activeSeconds: 240 }), { status: 200, primary: { id: withSeconds.id } });
      expectActionEnvelope(await h.act(key, without.id, action, { ...inputs }), { status: 200, primary: { id: without.id } });

      const recorded = h.evaluation(withSeconds.id);
      expect(elementFor(recorded, completed.id, ACC[key].id), action).toEqual([
        expect.objectContaining({ stageType: completed.stageType, activeSeconds: 240, reportCount: 1 }),
      ]);
      expect(recorded.slaAttempts.find((a) => a.id === completed.id).closedAtIso).not.toBeNull();
      expect(effectOf(recorded), action).toEqual(effectOf(h.evaluation(without.id)));
    }
  }, 60000);

  // @spec EVAL-ACTIVE-004
  it('records a rework save against the open qas_rework attempt', async () => {
    const h = await start();
    const { id } = await driveTo(h, prepared.fixture, 'returned');
    const rework = h.openAttemptOf(id);
    expect(rework.stageType).toBe('qas_rework');

    h.advance(MINUTE_MS);
    const saved = await h.act('qas', id, 'update', { content: { overallComment: 'Rework in progress on the needs assessment.' }, activeSeconds: 180 });
    expectActionEnvelope(saved, { status: 200, primary: { id } });

    expect(elementFor(h.evaluation(id), rework.id, ACC.qas.id)).toEqual([
      expect.objectContaining({ attemptId: rework.id, stageType: 'qas_rework', userId: ACC.qas.id, activeSeconds: 180, reportCount: 1 }),
    ]);
  });
});
