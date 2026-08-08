// @vitest-environment node
//
// Server tests for the computed read fields of GET /api/evaluations/:id
// (sub-slice 3a, area A2) in states the seeded store does not hold at its
// anchor: the High or Critical comment rule before the deadline, the same
// evaluation read before and after its deadline, default owners made
// ineligible, the accepted coach's read-only view and recorded active time.
// Evaluations are built through the real actions on the pipeline server
// (eval-pipeline-server.js: driveTo, a manual clock, deactivateUser).
//
// Expected behavior comes from
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (Allowed
// Actions and Deadlines in the UI: actionRequirements and its optional
// destination; Visibility: the accepted-coaching rule; Endpoints: the
// open-attempt shape; Active-Time Measurement: Boundaries and privacy) and
// docs/intent/sla/sla-design.md (Action requirements; Read Access:
// attemptView; Active Attempt Reassignment: canReassign). Expected values
// come from the real shared functions (src/domain/sla.js: actionRequirements,
// attemptView, canReassign, missingOwnerReason; server/iam: buildActor,
// project) with the server's manual clock as `now` and IAM's user directory
// shape `{ id, name, role, status, programCodes }` read from the committed
// users.
//
// The GET body's record part is compared with IAM's `project` after removing
// the computed read fields (an assumption: no design lists the GET body's
// keys beyond the projection and those fields).
//
// Staged under tests/_pending/server/eval/; final location
// tests/server/eval/allowed-actions-read.test.js (imports are relative to it).
//
// Test data only: every name, MRN and comment below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { actionRequirements, attemptView, canReassign, missingOwnerReason, openAttemptOf } from '../../../src/domain/sla.js';
import { buildActor } from '../../../server/iam/actor.js';
import { project } from '../../../server/iam/projection.js';

import { expectErrorEnvelope, expectReadEnvelope } from '../../helpers/server/assertions.js';
import {
  COACHING_FIELDS,
  driveTo,
  expectOk,
  HOUR_MS,
  keysDeep,
  havenContent,
  preparePipelineStore,
  RETURN_CODES,
  startPipelineServer,
  TEXTS,
} from '../../helpers/server/eval-pipeline-server.js';

const HOOK_TIMEOUT_MS = 120_000;
const TEST_TIMEOUT_MS = 120_000;

const COMPUTED_READ_FIELDS = Object.freeze([
  'allowedActions',
  'activeAttempt',
  'breachRequirement',
  'returnReasonOptions',
  'timeline',
  'configDrift',
  'reworkInProgress',
]);

/** Readers of the pipeline store, one per role. */
const READER_KEYS = Object.freeze(['qas', 'qaLead', 'opsPersonnel', 'opsLead', 'director', 'admin']);

const FLAG_SELECTION = Object.freeze({ evidenceTimestamp: '03:10', comment: 'Referred the caller to the wrong service line.' });

let prepared;
let h;

beforeAll(async () => {
  prepared = await preparePipelineStore();
}, HOOK_TIMEOUT_MS);

afterEach(async () => {
  if (h) await h.close();
  h = null;
});

async function start() {
  h = await startPipelineServer({ document: prepared.document });
  return h;
}

async function read(key, id) {
  return (await h.as(key)).get(`/api/evaluations/${encodeURIComponent(id)}`);
}

async function readData(key, id) {
  return expectReadEnvelope(await read(key, id), { list: false }).data;
}

function entryOf(data, action) {
  return data.allowedActions.find((entry) => entry.action === action);
}

function directoryOf() {
  return h.repo.list('users', {}).map(({ id, name, role, status, programCodes }) => ({ id, name, role, status, programCodes: [...(programCodes ?? [])] }));
}

function actorOf(key) {
  const user = h.repo.list('users', {}).find((u) => u.id === h.accounts[key].id);
  return buildActor(user);
}

function withoutComputed(data) {
  const out = { ...data };
  for (const key of COMPUTED_READ_FIELDS) delete out[key];
  return out;
}

/** Every allowedActions entry's requires.breach, comment and nextStageOwner, and the two comment minLengths, equal actionRequirements now. */
function expectRequirementsFromSla(key, id, data) {
  const record = h.evaluation(id);
  const actor = actorOf(key);
  const now = h.clock.nowIso();
  const directory = directoryOf();
  for (const entry of data.allowedActions) {
    const expected = actionRequirements(record, entry.action, actor, now, directory);
    const label = `${key} reading ${id}: ${entry.action}`;
    expect({ breach: entry.requires.breach, comment: entry.requires.comment, nextStageOwner: entry.requires.nextStageOwner }, label).toEqual({
      breach: expected.breach,
      comment: expected.comment,
      nextStageOwner: expected.nextStageOwner,
    });
    expect(entry.minLength, label).toBe(expected.minLength);
  }
}

describe('the High or Critical comment of closeNotEscalated', () => {
  // @spec EVAL-ACTIONS-015, EVAL-ACTIONS-010
  it('reports requires.comment true with minLength 10 before the deadline on a high or critical review, and agrees with the comment validation', async () => {
    await start();
    const fixture = prepared.fixture;
    for (const [code, severity] of [
      ['RF-02', 'high'],
      ['CF-01', 'critical'],
    ]) {
      const { id } = await driveTo(h, fixture, 'submitted', { content: havenContent(fixture, { flags: { [code]: { ...FLAG_SELECTION } } }) });
      const attempt = h.openAttemptOf(id);
      expect(attempt).toMatchObject({ stageType: 'qa_lead_review', effectiveSeveritySnapshot: severity });
      expect(h.clock.nowMs()).toBeLessThanOrEqual(Date.parse(attempt.deadlineIso));

      const data = await readData('qaLead', id);
      expect(data.breachRequirement, code).toBeNull();
      expect(entryOf(data, 'closeNotEscalated'), code).toMatchObject({ requires: { comment: true, breach: false }, minLength: 10 });
      expectRequirementsFromSla('qaLead', id, data);

      const missing = await h.act('qaLead', id, 'closeNotEscalated', {});
      const error = expectErrorEnvelope(missing, { status: 422, code: 'VALIDATION_FAILED' });
      expect(Object.keys(error.fields), code).toContain('comment');
      const nine = await h.act('qaLead', id, 'closeNotEscalated', { comment: 'Checked o' });
      expect(Object.keys(expectErrorEnvelope(nine, { status: 422, code: 'VALIDATION_FAILED' }).fields), code).toContain('comment');
      expectOk(await h.act('qaLead', id, 'closeNotEscalated', { comment: 'Checked ok' }), `Closing ${id} with a 10-character comment`);
    }

    const { id: standard } = await driveTo(h, fixture, 'submitted');
    expect(h.openAttemptOf(standard).effectiveSeveritySnapshot).toBe('meets_standard');
    const data = await readData('qaLead', standard);
    expect(entryOf(data, 'closeNotEscalated')).toMatchObject({ requires: { comment: false, breach: false }, minLength: null });
    expectRequirementsFromSla('qaLead', standard, data);
  }, TEST_TIMEOUT_MS);
});

describe('requirements computed at read time with the server clock', () => {
  // @spec SLA-CLOCK-008, EVAL-ACTIONS-010, EVAL-ACTIONS-004
  it('turns on breach, and the overdue comments with minLength 10, once the server clock passes each deadline, with no change to the records', async () => {
    await start();
    const fixture = prepared.fixture;
    const submitted = (await driveTo(h, fixture, 'submitted')).id;
    const assigned = (await driveTo(h, fixture, 'assigned_ops')).id;
    const delivered = (await driveTo(h, fixture, 'coaching_delivered')).id;
    const closed = (await driveTo(h, fixture, 'closed_not_escalated')).id;

    const before = await readData('qaLead', submitted);
    expect(entryOf(before, 'closeNotEscalated')).toMatchObject({ requires: { comment: false, breach: false }, minLength: null });
    expect(entryOf(before, 'returnForRework').requires.breach).toBe(false);
    expect(before.breachRequirement).toBeNull();
    const beforeCoaching = await readData('qaLead', delivered);
    expect(entryOf(beforeCoaching, 'acceptCoaching')).toMatchObject({ requires: { comment: false, breach: false }, minLength: null });
    expect(entryOf(await readData('opsPersonnel', assigned), 'submitCoaching').requires.breach).toBe(false);

    const versions = Object.fromEntries([submitted, assigned, delivered, closed].map((id) => [id, h.evaluation(id).version]));
    const latestDeadline = Math.max(...[submitted, assigned, delivered].map((id) => Date.parse(h.openAttemptOf(id).deadlineIso)));
    await h.jumpTo(new Date(latestDeadline + HOUR_MS).toISOString());

    const review = await readData('qaLead', submitted);
    expect(entryOf(review, 'closeNotEscalated')).toMatchObject({ requires: { comment: true, breach: true }, minLength: 10 });
    expect(entryOf(review, 'returnForRework').requires.breach).toBe(true);
    expect(entryOf(review, 'assignToOperations').requires.breach).toBe(true);
    expect(review.breachRequirement).toMatchObject({ attemptId: h.openAttemptOf(submitted).id, stageType: 'qa_lead_review' });
    expectRequirementsFromSla('qaLead', submitted, review);

    const verification = await readData('qaLead', delivered);
    expect(entryOf(verification, 'acceptCoaching')).toMatchObject({ requires: { comment: true, breach: true }, minLength: 10 });
    expect(entryOf(verification, 'returnCoaching').requires.breach).toBe(true);
    expectRequirementsFromSla('qaLead', delivered, verification);

    const coaching = await readData('opsPersonnel', assigned);
    expect(entryOf(coaching, 'submitCoaching').requires.breach).toBe(true);
    expect(entryOf(coaching, 'saveCoachingDraft').requires.breach).toBe(false);
    expectRequirementsFromSla('opsPersonnel', assigned, coaching);

    const reopen = await readData('admin', closed);
    expect(entryOf(reopen, 'adminReopen').requires.breach).toBe(false);
    expect(reopen.breachRequirement).toBeNull();
    expectRequirementsFromSla('admin', closed, reopen);

    for (const [id, version] of Object.entries(versions)) expect(h.evaluation(id).version, id).toBe(version);
  }, TEST_TIMEOUT_MS);
});

describe('next owners, reassignment and the open attempt', () => {
  // @spec EVAL-ACTIONS-016
  it('computes the adminReopen entry without a destination: nextStageOwner follows the QAS default owner, and a reopening to qa_lead_review never needs one', async () => {
    await start();
    const { id } = await driveTo(h, prepared.fixture, 'closed_not_escalated', { authorKey: 'qas2' });
    expect(entryOf(await readData('admin', id), 'adminReopen').requires.nextStageOwner).toBe(false);

    await h.deactivateUser('qas2');
    const data = await readData('admin', id);
    const entry = entryOf(data, 'adminReopen');
    expect(entry.requires.nextStageOwner).toBe(true);
    const record = h.evaluation(id);
    const actor = actorOf('admin');
    const now = h.clock.nowIso();
    const directory = directoryOf();
    expect(entry.requires.nextStageOwner).toBe(actionRequirements(record, 'adminReopen', actor, now, directory).nextStageOwner);
    expect(actionRequirements(record, 'adminReopen', actor, now, directory, { destination: 'qa_lead_review' }).nextStageOwner).toBe(false);

    const toRework = await h.act('admin', id, 'adminReopen', { destination: 'qas_rework', reason: TEXTS.reopenReason });
    expectErrorEnvelope(toRework, { status: 422, code: 'DEFAULT_OWNER_INELIGIBLE' });
    const toReview = expectOk(await h.act('admin', id, 'adminReopen', { destination: 'qa_lead_review', reason: TEXTS.reopenReason }), `Reopening ${id} to QA Lead Review`);
    expect(toReview.status).toBe('submitted');
  }, TEST_TIMEOUT_MS);

  // @spec EVAL-ACTIONS-011, EVAL-ACTIONS-003, SLA-READ-007
  it('sets requires.nextStageOwner on the actions whose opened stage has an ineligible default owner, and activeAttempt carries the server-computed missingOwnerReason', async () => {
    await start();
    const fixture = prepared.fixture;
    const submitted = (await driveTo(h, fixture, 'submitted', { authorKey: 'qas2' })).id;
    const delivered = (await driveTo(h, fixture, 'coaching_delivered', { opsKey: 'ops2' })).id;
    const assigned = (await driveTo(h, fixture, 'assigned_ops', { opsKey: 'ops2' })).id;
    const draft = (await driveTo(h, fixture, 'draft', { authorKey: 'qas2' })).id;
    h.advance();
    expectOk(await h.act('qas2', draft, 'deleteDraft', {}), `Deleting draft ${draft}`);

    expect(entryOf(await readData('qaLead', submitted), 'returnForRework').requires.nextStageOwner).toBe(false);
    expect(entryOf(await readData('qaLead', delivered), 'returnCoaching').requires.nextStageOwner).toBe(false);
    expect(entryOf(await readData('admin', draft), 'restoreDraft').requires.nextStageOwner).toBe(false);
    expect((await readData('qaLead', assigned)).activeAttempt.missingOwnerReason).toBeNull();

    await h.deactivateUser('qas2');
    await h.deactivateUser('ops2');

    const review = await readData('qaLead', submitted);
    expect(entryOf(review, 'returnForRework').requires.nextStageOwner).toBe(true);
    expect(entryOf(review, 'closeNotEscalated').requires.nextStageOwner).toBe(false);
    expectRequirementsFromSla('qaLead', submitted, review);

    const verification = await readData('qaLead', delivered);
    expect(entryOf(verification, 'returnCoaching').requires.nextStageOwner).toBe(true);
    expect(entryOf(verification, 'acceptCoaching').requires.nextStageOwner).toBe(false);
    expectRequirementsFromSla('qaLead', delivered, verification);

    const restore = await readData('admin', draft);
    expect(entryOf(restore, 'restoreDraft').requires.nextStageOwner).toBe(true);
    expectRequirementsFromSla('admin', draft, restore);

    const coaching = await readData('qaLead', assigned);
    const attempt = openAttemptOf(h.evaluation(assigned));
    expect(coaching.activeAttempt).toEqual(JSON.parse(JSON.stringify(attemptView(attempt, h.clock.nowIso(), directoryOf()))));
    expect(coaching.activeAttempt.missingOwnerReason).toBe(missingOwnerReason(attempt, directoryOf()));
    expect(coaching.activeAttempt.missingOwnerReason).not.toBeNull();
  }, TEST_TIMEOUT_MS);

  // @spec EVAL-ACTIONS-011, SLA-REASSIGN-023
  it('lists reassignSlaOwner exactly when canReassign allows the reader: QA Leads and Administrators on every open stage, Operational Leads on ops_coaching only, nobody without an open attempt', async () => {
    await start();
    const fixture = prepared.fixture;
    const ids = {};
    for (const target of ['draft', 'submitted', 'returned', 'assigned_ops', 'coaching_delivered', 'closed_coaching_accepted']) {
      ids[target] = (await driveTo(h, fixture, target)).id;
    }
    const listed = {};
    for (const key of READER_KEYS) {
      const actor = actorOf(key);
      for (const [target, id] of Object.entries(ids)) {
        const res = await read(key, id);
        if (res.status === 404) continue;
        const has = res.body.data.allowedActions.some((entry) => entry.action === 'reassignSlaOwner');
        expect(has, `${key} reading the ${target} evaluation`).toBe(canReassign(h.evaluation(id), actor));
        listed[`${key}:${target}`] = has;
      }
    }
    for (const target of ['draft', 'submitted', 'returned', 'assigned_ops', 'coaching_delivered']) {
      expect(listed[`qaLead:${target}`], `qaLead on ${target}`).toBe(true);
      expect(listed[`admin:${target}`], `admin on ${target}`).toBe(true);
    }
    expect(listed['opsLead:assigned_ops']).toBe(true);
    expect(listed['opsLead:submitted']).toBe(false);
    expect(listed['opsLead:coaching_delivered']).toBe(false);
    expect(listed['director:submitted']).toBe(false);
    expect(listed['opsPersonnel:assigned_ops']).toBe(false);
    expect(listed['admin:closed_coaching_accepted']).toBe(false);
    expect(listed['qaLead:closed_coaching_accepted']).toBe(false);
  }, TEST_TIMEOUT_MS);
});

describe('the accepted coach reads the closed evaluation', () => {
  // @spec EVAL-VIS-027, EVAL-VIS-002, UI-WORK-TABLE-029
  it('gives the coach the full record read-only with an empty allowedActions, and every action they send is refused', async () => {
    await start();
    const { id } = await driveTo(h, prepared.fixture, 'closed_coaching_accepted');
    const record = h.evaluation(id);
    expect(record).toMatchObject({ status: 'closed', assignedOpsUserId: null, closure: { kind: 'coaching_accepted' } });
    expect(record.coachingResponse.submittedByUserId).toBe(h.accounts.opsPersonnel.id);

    const data = await readData('opsPersonnel', id);
    expect(data.allowedActions).toEqual([]);
    const expected = project('evaluations', record, actorOf('opsPersonnel'));
    expect(withoutComputed(data)).toEqual(withoutComputed(JSON.parse(JSON.stringify(expected))));
    expect(data.content).toBeDefined();
    expect(data.coachingResponse).toBeDefined();

    const version = record.version;
    const probes = {
      saveCoachingDraft: [{ notes: COACHING_FIELDS.notes }, 'NOT_CURRENT_OWNER'],
      submitCoaching: [structuredClone(COACHING_FIELDS), 'NOT_CURRENT_OWNER'],
      update: [{ content: { overallComment: 'Edited by the coach.' } }, 'FORBIDDEN'],
      submit: [{}, 'FORBIDDEN'],
      closeNotEscalated: [{ comment: TEXTS.closeComment }, 'FORBIDDEN'],
      returnForRework: [{ reason: TEXTS.returnReason, returnReasonCodes: RETURN_CODES.map((c) => ({ ...c })) }, 'FORBIDDEN'],
      assignToOperations: [{ assignedOpsUserId: h.accounts.opsPersonnel.id, instructions: TEXTS.instructions }, 'FORBIDDEN'],
      returnCoaching: [{ reason: TEXTS.coachingReturnReason }, 'FORBIDDEN'],
      acceptCoaching: [{ comment: TEXTS.acceptComment }, 'FORBIDDEN'],
      adminReopen: [{ destination: 'qa_lead_review', reason: TEXTS.reopenReason }, 'FORBIDDEN'],
      correctEncounter: [{ encounterLocal: '2026-10-02T09:45', reason: TEXTS.correctionReason }, 'FORBIDDEN'],
      correctCareNavigator: [{ careNavigatorId: prepared.fixture.careNavigators.blake.id, reason: TEXTS.correctionReason }, 'FORBIDDEN'],
      deleteDraft: [{ reason: TEXTS.deleteReason }, 'FORBIDDEN'],
      restoreDraft: [{}, 'FORBIDDEN'],
      reassignSlaOwner: [{ attemptId: record.slaAttempts.at(-1).id, newOwner: { ownerKind: 'role_pool', ownerUserId: null }, reason: TEXTS.reassignReason }, 'FORBIDDEN'],
    };
    for (const [action, [inputs, code]] of Object.entries(probes)) {
      const res = await h.act('opsPersonnel', id, action, { baseVersion: version, ...inputs });
      expect({ action, status: res.status, code: res.body?.error?.code }).toEqual({ action, status: 403, code });
    }
    expect(h.evaluation(id).version).toBe(version);
  }, TEST_TIMEOUT_MS);
});

describe('the requires keys EVAL adds from its own rules', () => {
  // @spec EVAL-ACTIONS-001
  it('sets instructions for a High or Critical assignment, duplicateAcknowledgement while a duplicate exists, reason and returnReasonCodes where the request needs them', async () => {
    await start();
    const fixture = prepared.fixture;
    const high = (await driveTo(h, fixture, 'submitted', { content: havenContent(fixture, { flags: { 'RF-02': { ...FLAG_SELECTION } } }) })).id;
    const standard = (await driveTo(h, fixture, 'submitted')).id;
    expect(entryOf(await readData('qaLead', high), 'assignToOperations').requires.instructions).toBe(true);
    const review = await readData('qaLead', standard);
    expect(entryOf(review, 'assignToOperations').requires.instructions).toBe(false);
    expect(entryOf(review, 'returnForRework').requires).toMatchObject({ reason: true, returnReasonCodes: true });
    expect(entryOf(review, 'closeNotEscalated').requires).toMatchObject({ reason: false, returnReasonCodes: false });

    const content = havenContent(fixture);
    const first = (await driveTo(h, fixture, 'draft', { content })).id;
    expect(entryOf(await readData('qas', first), 'submit').requires.duplicateAcknowledgement).toBe(false);
    const second = (await driveTo(h, fixture, 'draft', { content: { ...content } })).id;
    expect(entryOf(await readData('qas', second), 'submit').requires.duplicateAcknowledgement).toBe(true);
    expect(entryOf(await readData('qas', second), 'deleteDraft').requires.reason).toBe(false);
    expect(entryOf(await readData('admin', second), 'deleteDraft').requires.reason).toBe(true);
  }, TEST_TIMEOUT_MS);
});

describe('active time stays out of the read', () => {
  // @spec EVAL-ACTIVE-010
  it('omits activeTime from the read projection and its timeline for every reader after activeSeconds were recorded', async () => {
    await start();
    const fixture = prepared.fixture;
    const configRevision = await h.configRevision('HAVEN', 'qas');
    h.advance();
    const created = expectOk(
      await h.create('qas', { programCode: 'HAVEN', content: havenContent(fixture), submit: true, configRevision, activeSeconds: 600 }),
      'Creating a submitted evaluation with active seconds',
      201,
    );
    expect(keysDeep(created).has('activeTime')).toBe(false);
    expect(h.evaluation(created.id).activeTime.length).toBeGreaterThan(0);
    for (const key of ['qas', 'qaLead', 'opsLead', 'director', 'admin']) {
      const res = await read(key, created.id);
      expect(res.status, key).toBe(200);
      expect(keysDeep(res.body).has('activeTime'), key).toBe(false);
      expect(Array.isArray(res.body.data.timeline), key).toBe(true);
    }
  }, TEST_TIMEOUT_MS);
});
