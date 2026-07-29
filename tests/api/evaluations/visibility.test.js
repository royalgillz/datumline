// @vitest-environment node
//
// API tests for the evaluation visibility matrix (sub-slice 2e, area A9):
// which readers see each evaluation, and through which projection (full
// working copy or full record, latest version view, QA Lead draft summary),
// applied through IAM's canSee and project to `details.latest` and to action
// responses. Real IAM, MDATA, SLA and EVAL components, signed-in session
// clients, a temporary store and a manual clock.
//
// Expected behavior comes from
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (Visibility:
// the matrix, program scope, the two Operational Personnel rules,
// opsAssigneeUserIds as history only, MRN in single-record projections) and
// docs/intent/data-platform/data-platform-design.md (Check order: visibility
// before baseVersion; STALE_VERSION carries the latest record as the caller
// may see it).
//
// The read endpoints arrive in slice 3, so every reader is probed with a
// stale action: `deleteDraft` with a baseVersion 100 past the stored one.
// Visibility is checked before the version, so the answer is 404 NOT_FOUND
// when the reader cannot see the evaluation and otherwise 409 STALE_VERSION
// whose `details.latest` is the reader's projection. A probe commits nothing.
//
// Readers: qas (the authoring QAS of every HAVEN evaluation below), qas2 (a
// second HAVEN QAS), qaLead, opsPersonnel and ops2 (Operational Personnel),
// opsLead, director (Program Director), outsider (a QAS in OTHER) and admin.
//
// Test data only: every name, MRN and comment below is fictional.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { maskMrn } from '../../../src/domain/masking.js';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  COACHING_FIELDS,
  driveTo,
  expectOk,
  keysDeep,
  MINUTE_MS,
  PIPELINE_ACCOUNTS,
  preparePipelineStore,
  startPipelineServer,
  TEXTS,
} from '../../helpers/server/eval-pipeline-server.js';

const ACC = PIPELINE_ACCOUNTS;
const EDITED_COMMENT = 'Rework in progress: rechecking the needs assessment.';
const READERS = Object.freeze(['qas', 'qas2', 'qaLead', 'opsPersonnel', 'ops2', 'opsLead', 'director', 'outsider', 'admin']);

let h;
let fixture;
const ids = {};
const responses = {};

/** Reassigns the open qas_submission attempt of a draft to qas2 (SLA's reassignSlaOwner, as the QA Lead). */
async function reassignDraftToQas2(id) {
  h.advance(MINUTE_MS);
  const attempt = h.openAttemptOf(id);
  const res = await h.act('qaLead', id, 'reassignSlaOwner', {
    attemptId: attempt.id,
    newOwner: { ownerKind: 'user', ownerUserId: ACC.qas2.id },
    reason: TEXTS.reassignReason,
  });
  expectOk(res, `Reassigning draft ${id}`);
  return res;
}

beforeAll(async () => {
  const prepared = await preparePipelineStore();
  fixture = prepared.fixture;
  h = await startPipelineServer({ document: prepared.document });

  ids.liveDraft = (await driveTo(h, fixture, 'draft')).id;

  ids.deletedDraft = (await driveTo(h, fixture, 'draft')).id;
  h.advance(MINUTE_MS);
  expectOk(await h.act('qas', ids.deletedDraft, 'deleteDraft', {}), 'Deleting a draft');

  ids.adminDeletedDraft = (await driveTo(h, fixture, 'draft')).id;
  h.advance(MINUTE_MS);
  responses.adminDelete = await h.act('admin', ids.adminDeletedDraft, 'deleteDraft', { reason: TEXTS.deleteReason });
  expectOk(responses.adminDelete, 'Deleting a draft as the Administrator');

  ids.reassignedDraft = (await driveTo(h, fixture, 'draft')).id;
  responses.reassignDraft = await reassignDraftToQas2(ids.reassignedDraft);

  ids.reassignedDeletedDraft = (await driveTo(h, fixture, 'draft')).id;
  await reassignDraftToQas2(ids.reassignedDeletedDraft);
  h.advance(MINUTE_MS);
  expectOk(await h.act('qas2', ids.reassignedDeletedDraft, 'deleteDraft', {}), 'Deleting the reassigned draft');

  const returned = await driveTo(h, fixture, 'returned');
  ids.returned = returned.id;
  responses.returnForRework = returned.responses.returnForRework;
  h.advance(MINUTE_MS);
  responses.reworkSave = await h.act('qas', ids.returned, 'update', { content: { overallComment: EDITED_COMMENT } });
  expectOk(responses.reworkSave, 'Saving the rework');

  ids.returnedReassigned = (await driveTo(h, fixture, 'returned', { nextQasKey: 'qas2' })).id;
  h.advance(MINUTE_MS);
  responses.reassignedReworkSave = await h.act('qas2', ids.returnedReassigned, 'update', { content: { overallComment: EDITED_COMMENT } });
  expectOk(responses.reassignedReworkSave, 'Saving the reassigned rework');

  ids.submitted = (await driveTo(h, fixture, 'submitted')).id;
  ids.assignedOps = (await driveTo(h, fixture, 'assigned_ops')).id;
  ids.coachingDelivered = (await driveTo(h, fixture, 'coaching_delivered')).id;
  ids.closedNotEscalated = (await driveTo(h, fixture, 'closed_not_escalated')).id;
  const accepted = await driveTo(h, fixture, 'closed_coaching_accepted');
  ids.closedAccepted = accepted.id;
  responses.acceptCoaching = accepted.responses.acceptCoaching;

  ids.movedToOps2 = (await driveTo(h, fixture, 'coaching_delivered')).id;
  h.advance(MINUTE_MS);
  responses.returnCoachingToOps2 = await h.act('qaLead', ids.movedToOps2, 'returnCoaching', {
    reason: TEXTS.coachingReturnReason,
    nextStageOwnerUserId: ACC.ops2.id,
  });
  expectOk(responses.returnCoachingToOps2, 'Returning coaching to ops2');

  ids.acceptedFromOps2 = (await driveTo(h, fixture, 'coaching_delivered')).id;
  h.advance(MINUTE_MS);
  expectOk(
    await h.act('qaLead', ids.acceptedFromOps2, 'returnCoaching', { reason: TEXTS.coachingReturnReason, nextStageOwnerUserId: ACC.ops2.id }),
    'Returning coaching to ops2',
  );
  h.advance(MINUTE_MS);
  expectOk(await h.act('ops2', ids.acceptedFromOps2, 'submitCoaching', structuredClone(COACHING_FIELDS)), 'Coaching by ops2');
  h.advance(MINUTE_MS);
  expectOk(await h.act('qaLead', ids.acceptedFromOps2, 'acceptCoaching', { comment: TEXTS.acceptComment }), 'Accepting coaching by ops2');

  ids.otherProgram = (await driveTo(h, fixture, 'submitted', { programCode: 'OTHER', authorKey: 'outsider' })).id;
}, 180000);

afterAll(async () => {
  if (h) await h.close();
});

/**
 * The expected view per reader, in READERS order: `full` (the full record,
 * or for the assigned QAS of a returned evaluation the working copy),
 * `latest` (the latest version view), `summary` (the QA Lead draft summary)
 * or `none` (404 NOT_FOUND).
 */
const MATRIX = Object.freeze({
  //                       qas       qas2      qaLead     ops       ops2      opsLead   director  outsider  admin
  liveDraft: ['full', 'none', 'summary', 'none', 'none', 'none', 'none', 'none', 'full'],
  deletedDraft: ['full', 'none', 'none', 'none', 'none', 'none', 'none', 'none', 'full'],
  reassignedDraft: ['none', 'full', 'summary', 'none', 'none', 'none', 'none', 'none', 'full'],
  reassignedDeletedDraft: ['none', 'full', 'none', 'none', 'none', 'none', 'none', 'none', 'full'],
  returned: ['full', 'none', 'latest', 'none', 'none', 'latest', 'latest', 'none', 'latest'],
  returnedReassigned: ['latest', 'full', 'latest', 'none', 'none', 'latest', 'latest', 'none', 'latest'],
  submitted: ['full', 'none', 'full', 'none', 'none', 'full', 'full', 'none', 'full'],
  assignedOps: ['full', 'none', 'full', 'full', 'none', 'full', 'full', 'none', 'full'],
  coachingDelivered: ['full', 'none', 'full', 'full', 'none', 'full', 'full', 'none', 'full'],
  closedNotEscalated: ['full', 'none', 'full', 'none', 'none', 'full', 'full', 'none', 'full'],
  closedAccepted: ['full', 'none', 'full', 'full', 'none', 'full', 'full', 'none', 'full'],
  movedToOps2: ['full', 'none', 'full', 'none', 'full', 'full', 'full', 'none', 'full'],
  acceptedFromOps2: ['full', 'none', 'full', 'none', 'full', 'full', 'full', 'none', 'full'],
  otherProgram: ['none', 'none', 'none', 'none', 'none', 'none', 'none', 'full', 'full'],
});

const CASES = Object.entries(MATRIX).flatMap(([state, row]) => READERS.map((reader, i) => [state, reader, row[i]]));

/** Asserts the view a stale probe answered, against the stored record. */
function expectView(res, stored, view, label) {
  if (view === 'none') {
    expectErrorEnvelope(res, { status: 404, code: 'NOT_FOUND' });
    return null;
  }
  const error = expectErrorEnvelope(res, { status: 409, code: 'STALE_VERSION' });
  expect(error.details, label).toMatchObject({ baseVersion: stored.version + 100, version: stored.version });
  const latest = error.details.latest;
  expect(latest, label).toMatchObject({ id: stored.id, version: stored.version, status: stored.status });
  if (view === 'summary') {
    expect(latest, label).toMatchObject({ assignedQasUserId: stored.assignedQasUserId, createdAtIso: stored.createdAtIso, updatedAtIso: stored.updatedAtIso });
    expect(latest, label).not.toHaveProperty('content');
    expect(latest, label).not.toHaveProperty('versions');
    const keys = keysDeep(latest);
    expect(keys.has('mrn'), label).toBe(false);
    expect(keys.has('mrnMasked'), label).toBe(false);
    expect(JSON.stringify(latest), label).not.toContain(stored.content.mrn);
    // Exactly the summary fields, the SLA state as stored.
    expect(Object.keys(latest).sort(), label).toEqual(['assignedQasUserId', 'createdAtIso', 'deleted', 'id', 'programCode', 'slaAttempts', 'status', 'updatedAtIso', 'version']);
    expect(latest.slaAttempts, label).toEqual(stored.slaAttempts);
    return latest;
  }
  if (view === 'latest') {
    const lastVersion = stored.versions.at(-1);
    expect(latest.reworkInProgress, label).toBe(true);
    expect(latest.content.overallComment, label).toBe(lastVersion.content.overallComment);
    expect(latest.content.overallComment, label).not.toBe(stored.content.overallComment);
    expect(latest.content.mrn, label).toBe(lastVersion.content.mrn);
    expect(latest.score, label).toBe(lastVersion.score);
    // The working-copy fields are left out; flags and severity come from the latest version.
    expect(latest, label).not.toHaveProperty('draftConfigRevision');
    expect(latest, label).not.toHaveProperty('draftConfigBasis');
    expect(latest.content.flags, label).toEqual(lastVersion.content.flags);
    expect(latest.scoreClassification, label).toBe(lastVersion.scoreClassification);
    expect(latest.effectiveSeverity, label).toBe(lastVersion.effectiveSeverity);
    return latest;
  }
  // full
  expect(latest.reworkInProgress, label).toBeUndefined();
  expect(latest.content.overallComment, label).toBe(stored.content.overallComment);
  expect(latest.content.mrn, label).toBe(stored.content.mrn);
  expect(latest.content.mrnMasked, label).toBe(maskMrn(stored.content.mrn));
  return latest;
}

describe('the visibility matrix through stale probes', () => {
  // @spec EVAL-VIS-001, EVAL-VIS-002, EVAL-VIS-003, EVAL-VIS-004, EVAL-VIS-005, EVAL-VIS-006, EVAL-VIS-007, EVAL-VIS-008, EVAL-VIS-009, EVAL-VIS-010, EVAL-VIS-011, EVAL-VIS-012, EVAL-VIS-013, EVAL-VIS-014, EVAL-VIS-017, EVAL-VIS-022, EVAL-VIS-025, EVAL-CHECK-003
  it.each(CASES)('%s as %s: %s', async (state, reader, view) => {
    const id = ids[state];
    const before = structuredClone(h.evaluation(id));
    const storeRev = h.storeRev();

    const res = await h.probe(reader, id);

    expectView(res, before, view, `${state} as ${reader}`);
    expect(h.evaluation(id)).toEqual(before);
    expect(h.storeRev()).toBe(storeRev);
  });
});

describe('the states behind the matrix', () => {
  // @spec EVAL-VIS-005, EVAL-VIS-013, EVAL-VIS-025
  it('holds the assignments the matrix rows depend on', () => {
    expect(h.evaluation(ids.reassignedDraft)).toMatchObject({ status: 'draft', qasUserId: ACC.qas.id, assignedQasUserId: ACC.qas2.id, deleted: null });
    expect(h.evaluation(ids.reassignedDeletedDraft).deleted).not.toBeNull();
    expect(h.evaluation(ids.returnedReassigned)).toMatchObject({ status: 'returned', qasUserId: ACC.qas.id, assignedQasUserId: ACC.qas2.id });
    expect(h.evaluation(ids.returned)).toMatchObject({ status: 'returned', assignedQasUserId: ACC.qas.id, content: { overallComment: EDITED_COMMENT } });
    // opsPersonnel stays in the assignment history of both, which grants nothing.
    expect(h.evaluation(ids.movedToOps2)).toMatchObject({ status: 'assigned_ops', assignedOpsUserId: ACC.ops2.id, opsAssigneeUserIds: [ACC.opsPersonnel.id, ACC.ops2.id] });
    expect(h.evaluation(ids.acceptedFromOps2)).toMatchObject({
      status: 'closed',
      assignedOpsUserId: null,
      opsAssigneeUserIds: [ACC.opsPersonnel.id, ACC.ops2.id],
      closure: { kind: 'coaching_accepted' },
      coachingResponse: { submittedByUserId: ACC.ops2.id },
    });
    expect(h.evaluation(ids.closedAccepted)).toMatchObject({ assignedOpsUserId: null, coachingResponse: { submittedByUserId: ACC.opsPersonnel.id } });
    expect(h.evaluation(ids.otherProgram)).toMatchObject({ programCode: 'OTHER', qasUserId: ACC.outsider.id, status: 'submitted' });
  });
});

describe('coaching content in the full projection', () => {
  // @spec EVAL-VIS-018, EVAL-VIS-004, EVAL-VIS-012
  it('gives the authoring QAS and the assigned coach the instructions, the coaching response and the coaching history', async () => {
    const delivered = h.evaluation(ids.coachingDelivered);
    for (const reader of ['qas', 'opsPersonnel', 'qaLead']) {
      const latest = expectView(await h.probe(reader, ids.coachingDelivered), delivered, 'full', `coachingDelivered as ${reader}`);
      expect(latest.reviewDecisions.at(-1)).toMatchObject({ decision: 'assigned_to_operations', instructions: TEXTS.instructions });
      expect(latest.coachingResponse).toMatchObject({ status: 'submitted', notes: COACHING_FIELDS.notes, correctiveAction: COACHING_FIELDS.correctiveAction });
    }
    const moved = h.evaluation(ids.movedToOps2);
    const asOps2 = expectView(await h.probe('ops2', ids.movedToOps2), moved, 'full', 'movedToOps2 as ops2');
    expect(asOps2.coachingHistory).toHaveLength(1);
    expect(asOps2.coachingHistory[0]).toMatchObject({ endedKind: 'returned_to_operations', endedReason: TEXTS.coachingReturnReason, notes: COACHING_FIELDS.notes });
  });
});

describe('an assigned QAS who is not the author, from submission to closure', () => {
  // @spec EVAL-VIS-004, EVAL-VIS-005
  it('gives both the assigned QAS and the authoring QAS the full record including coaching in submitted, assigned_ops, coaching_delivered and closed', async () => {
    const { id } = await driveTo(h, fixture, 'returned', { nextQasKey: 'qas2' });
    h.advance(MINUTE_MS);
    expectOk(await h.act('qas2', id, 'submit', {}), 'Resubmitting the rework as qas2');
    const expectBoth = async (status) => {
      const stored = h.evaluation(id);
      expect(stored).toMatchObject({ status, qasUserId: ACC.qas.id, assignedQasUserId: ACC.qas2.id });
      const views = [];
      for (const reader of ['qas2', 'qas']) {
        const latest = expectView(await h.probe(reader, id), stored, 'full', `${status} as ${reader}`);
        expect(latest.reviewDecisions, `${status} as ${reader}`).toEqual(stored.reviewDecisions);
        expect(latest.coachingResponse ?? null, `${status} as ${reader}`).toEqual(stored.coachingResponse ?? null);
        views.push(latest);
      }
      return views;
    };

    await expectBoth('submitted');
    h.advance(MINUTE_MS);
    expectOk(await h.act('qaLead', id, 'assignToOperations', { assignedOpsUserId: ACC.opsPersonnel.id, instructions: TEXTS.instructions }), 'Assigning to Operations');
    for (const latest of await expectBoth('assigned_ops')) {
      expect(latest.reviewDecisions.at(-1)).toMatchObject({ decision: 'assigned_to_operations', instructions: TEXTS.instructions });
    }
    h.advance(MINUTE_MS);
    expectOk(await h.act('opsPersonnel', id, 'submitCoaching', structuredClone(COACHING_FIELDS)), 'Submitting coaching');
    for (const latest of await expectBoth('coaching_delivered')) {
      expect(latest.coachingResponse).toMatchObject({ status: 'submitted', notes: COACHING_FIELDS.notes, correctiveAction: COACHING_FIELDS.correctiveAction });
    }
    h.advance(MINUTE_MS);
    expectOk(await h.act('qaLead', id, 'acceptCoaching', { comment: TEXTS.acceptComment }), 'Accepting coaching');
    for (const latest of await expectBoth('closed')) {
      expect(latest.closure).toMatchObject({ kind: 'coaching_accepted' });
      expect(latest.coachingResponse).toMatchObject({ notes: COACHING_FIELDS.notes, submittedByUserId: ACC.opsPersonnel.id });
    }
  }, 60000);
});

describe('action responses carry the actor projection', () => {
  // @spec EVAL-VIS-002, EVAL-VIS-003, EVAL-VIS-009, EVAL-VIS-017
  it('answers the QA Lead return with the latest version view, full MRN included', () => {
    const data = responses.returnForRework.body.data;
    const stored = h.evaluation(ids.returned);
    expect(data).toMatchObject({ id: ids.returned, status: 'returned', reworkInProgress: true });
    expect(data.content.mrn).toBe(stored.versions.at(-1).content.mrn);
    expect(data.content.mrnMasked).toBe(maskMrn(stored.versions.at(-1).content.mrn));
  });

  // @spec EVAL-VIS-004, EVAL-VIS-005, EVAL-VIS-017
  it('answers the assigned QAS rework save with the working copy, not the latest version view', () => {
    for (const [res, id] of [
      [responses.reworkSave, ids.returned],
      [responses.reassignedReworkSave, ids.returnedReassigned],
    ]) {
      const data = res.body.data;
      expect(data).toMatchObject({ id, status: 'returned', content: { overallComment: EDITED_COMMENT } });
      expect(data.reworkInProgress).toBeUndefined();
      expect(data.content.mrn).toBe(h.evaluation(id).content.mrn);
    }
  });

  // @spec EVAL-VIS-007, EVAL-VIS-002
  it('answers the QA Lead draft reassignment with the draft summary, without content or MRN', () => {
    const data = responses.reassignDraft.body.data;
    expect(data).toMatchObject({ id: ids.reassignedDraft, status: 'draft', assignedQasUserId: ACC.qas2.id });
    expect(data).not.toHaveProperty('content');
    expect(keysDeep(data).has('mrn')).toBe(false);
    expect(keysDeep(data).has('mrnMasked')).toBe(false);
  });

  // @spec EVAL-VIS-014, EVAL-VIS-017
  it('answers the Administrator draft deletion with the full deleted draft', () => {
    const data = responses.adminDelete.body.data;
    const stored = h.evaluation(ids.adminDeletedDraft);
    expect(data).toMatchObject({ id: ids.adminDeletedDraft, status: 'draft' });
    expect(data.deleted).toMatchObject({ byUserId: ACC.admin.id });
    expect(data.content.mrn).toBe(stored.content.mrn);
  });

  // @spec EVAL-VIS-010, EVAL-VIS-018
  it('answers the QA Lead coaching decisions with the full record including coaching', () => {
    const returned = responses.returnCoachingToOps2.body.data;
    expect(returned).toMatchObject({ id: ids.movedToOps2, status: 'assigned_ops', assignedOpsUserId: ACC.ops2.id });
    expect(returned.coachingHistory.at(-1)).toMatchObject({ endedKind: 'returned_to_operations' });
    const accepted = responses.acceptCoaching.body.data;
    expect(accepted).toMatchObject({ id: ids.closedAccepted, status: 'closed', closure: { kind: 'coaching_accepted' } });
    expect(accepted.coachingResponse).toMatchObject({ notes: COACHING_FIELDS.notes, submittedByUserId: ACC.opsPersonnel.id });
  });
});

describe('permission after visibility', () => {
  // @spec EVAL-CHECK-012, EVAL-VIS-022
  it('answers 403 FORBIDDEN to a reader who sees the evaluation but lacks the action, and 404 to a reader outside its program', async () => {
    const stored = h.evaluation(ids.submitted);
    const storeRev = h.storeRev();

    const director = await h.act('director', ids.submitted, 'closeNotEscalated', { comment: TEXTS.closeComment });
    expectErrorEnvelope(director, { status: 403, code: 'FORBIDDEN', details: { action: 'evaluations.closeNotEscalated' } });
    const outsider = await h.act('outsider', ids.submitted, 'closeNotEscalated', { comment: TEXTS.closeComment });
    expectErrorEnvelope(outsider, { status: 404, code: 'NOT_FOUND' });
    // The OTHER program evaluation is invisible to the HAVEN QA Lead whatever the action.
    const lead = await h.act('qaLead', ids.otherProgram, 'closeNotEscalated', { comment: TEXTS.closeComment });
    expectErrorEnvelope(lead, { status: 404, code: 'NOT_FOUND' });

    expect(h.evaluation(ids.submitted)).toEqual(stored);
    expect(h.storeRev()).toBe(storeRev);
  });
});

describe('program scope bounds authorship and assignment', () => {
  // Runs last: it narrows the programs of qas, qas2 and opsPersonnel in the shared store.
  // @spec EVAL-VIS-004, EVAL-VIS-005, EVAL-VIS-012, EVAL-VIS-022
  it('hides every evaluation from the authoring QAS, the assigned QAS and the Operations assignee once their programs no longer include HAVEN', async () => {
    // Before: each reader sees the evaluations the matrix gives them.
    expectErrorEnvelope(await h.probe('qas', ids.liveDraft), { status: 409, code: 'STALE_VERSION' });
    expectErrorEnvelope(await h.probe('qas', ids.returnedReassigned), { status: 409, code: 'STALE_VERSION' });
    expectErrorEnvelope(await h.probe('qas2', ids.returnedReassigned), { status: 409, code: 'STALE_VERSION' });
    expectErrorEnvelope(await h.probe('opsPersonnel', ids.assignedOps), { status: 409, code: 'STALE_VERSION' });

    for (const key of ['qas', 'qas2', 'opsPersonnel']) {
      await h.editRecord('users', ACC[key].id, (user) => ({ ...user, programCodes: ['OTHER'] }));
    }

    // The assigned QAS of a live draft (EVAL-VIS-004) and of a returned evaluation.
    expectErrorEnvelope(await h.probe('qas', ids.liveDraft), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await h.probe('qas2', ids.returnedReassigned), { status: 404, code: 'NOT_FOUND' });
    // The authoring QAS no longer assigned (EVAL-VIS-005).
    expectErrorEnvelope(await h.probe('qas', ids.returnedReassigned), { status: 404, code: 'NOT_FOUND' });
    // The author of a submitted evaluation and the Operations assignee (EVAL-VIS-012).
    expectErrorEnvelope(await h.probe('qas', ids.assignedOps), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await h.probe('opsPersonnel', ids.assignedOps), { status: 404, code: 'NOT_FOUND' });

    // Actions answer 404 too, whatever the authorship or assignment.
    const storeRev = h.storeRev();
    const save = await h.act('qas', ids.liveDraft, 'update', { content: { overallComment: 'Saving from outside the program.' } });
    expectErrorEnvelope(save, { status: 404, code: 'NOT_FOUND' });
    const coach = await h.act('opsPersonnel', ids.assignedOps, 'saveCoachingDraft', { notes: 'Coaching from outside the program.' });
    expectErrorEnvelope(coach, { status: 404, code: 'NOT_FOUND' });
    expect(h.storeRev()).toBe(storeRev);
  });
});
