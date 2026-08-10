// @vitest-environment node
//
// API tests for evaluation work in a program made inactive (sub-slice 2e,
// area A9): while HAVEN is inactive, create and the first submission of a
// draft are refused on `programCode`, and every other evaluation action
// still completes, so in-flight work finishes (rework save and resubmission,
// QA Lead decisions, coaching actions, corrections), and an open draft can
// still be saved and deleted.
//
// Expected behavior comes from
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (Programs
// Deactivated with Open Work: "No new evaluations", "In-flight work
// completes", "SLA unchanged"; Action Processing) and
// docs/intent/sla/sla-design.md (Inactive programs).
//
// The program is made inactive with a store edit between two servers
// (eval-store-edits.js setProgramStatus, stamped at the instant halfway
// between the two clocks), because the deactivate action's open-work
// confirmation is MDATA's subject; the evaluations are built through the
// real actions on the first server.
//
// Test data only: every name, MRN and comment below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  COACHING_FIELDS,
  driveTo,
  havenContent,
  MINUTE_MS,
  PIPELINE_ACCOUNTS,
  preparePipelineStore,
  reloadPipelineServer,
  RETURN_CODES,
  startPipelineServer,
  TEXTS,
} from '../../helpers/server/eval-pipeline-server.js';
import { breachFrom } from '../../helpers/server/eval-a8-server.js';
import { setProgramStatus } from '../../helpers/server/eval-store-edits.js';

const ACC = PIPELINE_ACCOUNTS;

let prepared;
let server;

beforeAll(async () => {
  prepared = await preparePipelineStore();
}, 120000);

afterEach(async () => {
  if (server) await server.close();
  server = null;
});

describe('an inactive program', () => {
  // @spec SLA-STAGE-028
  it('requires breach documentation to delete an overdue draft, then withdraws its qas_submission as noncompliant with the breach recorded', async () => {
    const first = await startPipelineServer({ document: prepared.document });
    server = first;
    const draftId = (await driveTo(first, prepared.fixture, 'draft')).id;
    const attempt = first.openAttemptOf(draftId);
    expect(attempt).toMatchObject({ stageType: 'qas_submission' });

    const { server: h } = await reloadPipelineServer(first, {
      edit: (document, { atIso }) => setProgramStatus(document, 'HAVEN', 'inactive', { atIso }),
      clockIso: new Date(Date.parse(attempt.deadlineIso) + 2 * 60 * 60 * 1000).toISOString(),
    });
    server = h;
    expect(h.repo.get('programs', 'HAVEN').status).toBe('inactive');
    const before = structuredClone(h.evaluation(draftId));
    const auditCount = h.auditEventsFor(draftId).length;

    const missing = await h.act('qas', draftId, 'deleteDraft', {});

    expectErrorEnvelope(missing, {
      status: 422,
      code: 'BREACH_DOCUMENTATION_REQUIRED',
      details: { attemptId: attempt.id, stageType: 'qas_submission', deadlineIso: attempt.deadlineIso, breachedAtIso: attempt.deadlineIso },
    });
    expect(h.evaluation(draftId)).toEqual(before);

    const breach = breachFrom(missing.body, 'The QAS covered another program while this one was paused.');
    h.advance(MINUTE_MS);
    const res = await h.act('qas', draftId, 'deleteDraft', { breach });

    expectActionEnvelope(res, { status: 200, primary: { id: draftId } });
    const closed = h.evaluation(draftId).slaAttempts.find((a) => a.id === attempt.id);
    expect(closed).toMatchObject({
      closedAtIso: h.clock.nowIso(),
      closureKind: 'withdrawn',
      closureReason: 'draft_deleted',
      closedByUserId: ACC.qas.id,
      outcome: 'noncompliant',
      breachDocumentationStatus: 'documented',
    });
    expect(closed.breach).toMatchObject({ breachCategoryId: breach.breachCategoryId, documentedByUserId: ACC.qas.id });
    const audits = h.auditEventsFor(draftId).slice(auditCount);
    expect(audits.filter((e) => e.action === 'evaluation.sla_breached')).toEqual([
      expect.objectContaining({ entityId: draftId, details: expect.objectContaining({ attemptId: attempt.id, breachedAtIso: attempt.deadlineIso }) }),
    ]);
  });

  // @spec EVAL-CHECK-024, EVAL-SAVE-015, SLA-STAGE-028, MDATA-PLIFE-021, MDATA-PLIFE-022
  it('refuses create and first submission, and lets in-flight work complete every remaining step', async () => {
    const first = await startPipelineServer({ document: prepared.document });
    server = first;
    const f = prepared.fixture;
    const ids = {
      draft: (await driveTo(first, f, 'draft')).id,
      returned: (await driveTo(first, f, 'returned')).id,
      toAssign: (await driveTo(first, f, 'submitted')).id,
      toClose: (await driveTo(first, f, 'submitted')).id,
      toReturn: (await driveTo(first, f, 'submitted')).id,
      assigned: (await driveTo(first, f, 'assigned_ops')).id,
      delivered: (await driveTo(first, f, 'coaching_delivered')).id,
      closed: (await driveTo(first, f, 'closed_not_escalated')).id,
      bulkAssign: (await driveTo(first, f, 'submitted')).id,
      bulkAccept: (await driveTo(first, f, 'coaching_delivered')).id,
    };
    // configRevision covers rubrics, bands and offered flags, not the program status, so it holds after the edit.
    const configRevision = await first.configRevision('HAVEN', 'qas');

    const { server: h } = await reloadPipelineServer(first, {
      edit: (document, { atIso }) => setProgramStatus(document, 'HAVEN', 'inactive', { atIso }),
    });
    server = h;
    expect(h.repo.get('programs', 'HAVEN').status).toBe('inactive');
    const ok = async (key, id, action, inputs, status) => {
      h.advance(MINUTE_MS);
      const res = await h.act(key, id, action, inputs);
      expectActionEnvelope(res, { status: 200, primary: { id } });
      if (status) expect(h.evaluation(id).status).toBe(status);
      return res;
    };

    // No new evaluation: create (with or without submit) is refused on programCode.
    const create = await h.create('qas', { programCode: 'HAVEN', content: havenContent(f) });
    const createError = expectErrorEnvelope(create, { status: 422, code: 'VALIDATION_FAILED' });
    expect(Object.keys(createError.fields)).toContain('programCode');
    const createSubmit = await h.create('qas', { programCode: 'HAVEN', content: havenContent(f), submit: true, configRevision });
    expect(Object.keys(expectErrorEnvelope(createSubmit, { status: 422, code: 'VALIDATION_FAILED' }).fields)).toContain('programCode');
    expect(h.repo.list('evaluations', {})).toHaveLength(Object.keys(ids).length);

    // An open draft can be saved but not submitted for the first time.
    await ok('qas', ids.draft, 'update', { content: { overallComment: 'Saved while the program is inactive.' } }, 'draft');
    const draftBefore = structuredClone(h.evaluation(ids.draft));
    const firstSubmit = await h.act('qas', ids.draft, 'submit', { configRevision });
    expect(Object.keys(expectErrorEnvelope(firstSubmit, { status: 422 }).fields)).toContain('programCode');
    expect(h.evaluation(ids.draft)).toEqual(draftBefore);

    // Rework save and resubmission.
    await ok('qas', ids.returned, 'update', { content: { overallComment: 'Rework done while the program is inactive.' } }, 'returned');
    await ok('qas', ids.returned, 'submit', {}, 'submitted');
    expect(h.evaluation(ids.returned).versions).toHaveLength(2);
    expect(h.openAttemptOf(ids.returned)).toMatchObject({ stageType: 'qa_lead_review', startBasis: 'transition' });

    // QA Lead decisions.
    await ok('qaLead', ids.toAssign, 'assignToOperations', { assignedOpsUserId: ACC.opsPersonnel.id, instructions: TEXTS.instructions }, 'assigned_ops');
    await ok('qaLead', ids.toClose, 'closeNotEscalated', { comment: TEXTS.closeComment }, 'closed');
    await ok('qaLead', ids.toReturn, 'returnForRework', { reason: TEXTS.returnReason, returnReasonCodes: RETURN_CODES.map((c) => ({ ...c })) }, 'returned');
    expect(h.openAttemptOf(ids.toReturn)).toMatchObject({ stageType: 'qas_rework' });
    expect(h.evaluation(ids.toReturn).slaAttempts.find((a) => a.stageType === 'qa_lead_review')).toMatchObject({ closureReason: 'returned_for_rework', closureKind: 'completed' });

    // Coaching actions, including a return and a second round.
    await ok('opsPersonnel', ids.assigned, 'saveCoachingDraft', { notes: COACHING_FIELDS.notes }, 'assigned_ops');
    await ok('opsPersonnel', ids.assigned, 'submitCoaching', structuredClone(COACHING_FIELDS), 'coaching_delivered');
    await ok('qaLead', ids.delivered, 'returnCoaching', { reason: TEXTS.coachingReturnReason }, 'assigned_ops');
    expect(h.openAttemptOf(ids.delivered)).toMatchObject({ stageType: 'ops_coaching' });
    await ok('opsPersonnel', ids.delivered, 'submitCoaching', structuredClone(COACHING_FIELDS), 'coaching_delivered');
    await ok('qaLead', ids.delivered, 'acceptCoaching', { comment: TEXTS.acceptComment }, 'closed');
    expect(h.openAttemptOf(ids.delivered)).toBeNull();

    // Corrections.
    await ok('qaLead', ids.closed, 'correctEncounter', { encounterLocal: '2026-10-02T10:30', reason: TEXTS.correctionReason }, 'closed');
    await ok('qaLead', ids.closed, 'correctCareNavigator', { careNavigatorId: f.careNavigators.blake.id, reason: TEXTS.correctionReason }, 'closed');
    expect(h.evaluation(ids.closed)).toMatchObject({ currentVersionNumber: 3, content: { encounterLocal: '2026-10-02T10:30', careNavigatorId: f.careNavigators.blake.id } });

    // The open draft can still be deleted, and its qas_submission is withdrawn as for an active program.
    const draftAttempt = h.openAttemptOf(ids.draft);
    expect(draftAttempt).toMatchObject({ stageType: 'qas_submission' });
    expect(Date.parse(h.clock.nowIso())).toBeLessThan(Date.parse(draftAttempt.deadlineIso));
    await ok('qas', ids.draft, 'deleteDraft', {}, 'draft');
    expect(h.evaluation(ids.draft).deleted).not.toBeNull();
    expect(h.evaluation(ids.draft).slaAttempts.find((a) => a.id === draftAttempt.id)).toMatchObject({
      closedAtIso: h.clock.nowIso(),
      closureKind: 'withdrawn',
      closureReason: 'draft_deleted',
      closedByUserId: ACC.qas.id,
      outcome: 'not_applicable',
      breach: null,
    });

    // No program-active check on the other actions: restore, an Administrator reopening and both bulk actions.
    await ok('qas', ids.draft, 'restoreDraft', {}, 'draft');
    expect(h.evaluation(ids.draft).deleted).toBeNull();
    expect(h.openAttemptOf(ids.draft)).toMatchObject({ stageType: 'qas_submission', startBasis: 'restore_continuation' });
    await ok('admin', ids.closed, 'adminReopen', { destination: 'qa_lead_review', reason: TEXTS.reopenReason }, 'submitted');
    expect(h.openAttemptOf(ids.closed)).toMatchObject({ stageType: 'qa_lead_review', startBasis: 'transition' });
    h.advance(MINUTE_MS);
    const bulkAssigned = await h.bulk('qaLead', 'bulkAssignToOperations', {
      items: [{ id: ids.bulkAssign, baseVersion: h.evaluation(ids.bulkAssign).version }],
      assignedOpsUserId: ACC.opsPersonnel.id,
    });
    expect(bulkAssigned.status, bulkAssigned.text).toBe(200);
    expect(bulkAssigned.body.data.results.map((r) => r.outcome)).toEqual(['applied']);
    expect(h.evaluation(ids.bulkAssign).status).toBe('assigned_ops');
    const bulkAccepted = await h.bulk('qaLead', 'bulkAcceptCoaching', { items: [{ id: ids.bulkAccept, baseVersion: h.evaluation(ids.bulkAccept).version }] });
    expect(bulkAccepted.status, bulkAccepted.text).toBe(200);
    expect(bulkAccepted.body.data.results.map((r) => r.outcome)).toEqual(['applied']);
    expect(h.evaluation(ids.bulkAccept).status).toBe('closed');

    // The program stayed inactive throughout.
    expect(h.repo.get('programs', 'HAVEN').status).toBe('inactive');
  }, 90000);
});
