// @vitest-environment node
//
// Unit tests for EVAL's transaction kit (server/services/evaluations/kit.js)
// on the branches the evaluation API tests do not reach directly: the
// sibling names resolved at register time, the SlaError conversion, the MRN
// rule of the lifecycle audit event, the NOTIF request shapes and the RECUR
// trigger of the counting rule. Fake transactions only; the stage functions
// are verified through the evaluation API tests.
//
// Expected behavior comes from docs/intent/evaluation-workflow/evaluation-workflow-design.md
// (Action Processing: one lifecycle audit event whose details record the
// closed and opened attempts; Interfaces: NOTIF requests carry no
// recipients, free text or MRN; `recheck` naming the evaluation; Counting
// Rule: RECUR's onEvaluationChanged is called when an action changes
// `validation`, creates a version, or deletes or restores a draft, with
// cause `{ kind: "evaluation_action", evaluationId, evaluationAction,
// actorUserId }`; Versions and History Rules: audit events carry only the
// paths, never MRN values) and the SLA design's error code table
// (BREACH_DOCUMENTATION_REQUIRED 422, ATTEMPT_NOT_ACTIVE 409,
// INTEGRITY_VIOLATION 500).
//
// Vitest project 'server' (node environment).
import { describe, expect, it, vi } from 'vitest';

import { SlaTimeRangeError } from '../../../src/domain/businessHours.js';
import { SlaError } from '../../../src/domain/sla.js';
import { AppError } from '../../../server/http/errors.js';
import { afterChange, continueStage, createEvalDeps, lifecycleAudit, notifyRequest, recheckRequest, toAppError } from '../../../server/services/evaluations/kit.js';
import { nextOwner, ownerArg } from '../../../server/services/evaluations/review.js';
import { deletedDraftWithdrawnRecord, EVAL_USERS, resetEvalRecordIds } from '../../helpers/server/eval-invariant-cases.js';
import { testUlid } from '../../helpers/server/seeded-random.js';

const EVALUATION = Object.freeze({ id: 'EV-1001', programCode: 'HAVEN', versions: [], validation: { counted: false }, deleted: null });

describe('createEvalDeps', () => {
  // @spec EVAL-CHECK-013
  it('resolves every sibling function through platform.use once', () => {
    const use = vi.fn((name) => name);
    const deps = createEvalDeps({ use });
    expect(deps.iam.directory).toBe('iam.directory');
    expect(deps.mdata.snippetById).toBe('mdata.snippetById');
    expect(deps.sla).toEqual({ onAttemptOpened: 'sla.onAttemptOpened', recordBreach: 'sla.recordBreach' });
    expect(deps.recur).toEqual({ onEvaluationChanged: 'recur.onEvaluationChanged' });
    expect(use).toHaveBeenCalledTimes(13);
  });
});

describe('toAppError', () => {
  // @spec EVAL-ERR-003, EVAL-CHECK-013
  it.each([
    ['BREACH_DOCUMENTATION_REQUIRED', 422],
    ['DEFAULT_OWNER_INELIGIBLE', 422],
    ['ATTEMPT_NOT_ACTIVE', 409],
    ['INTEGRITY_VIOLATION', 500],
  ])('turns an SlaError %s into an AppError with status %d, keeping fields and details', (code, status) => {
    const error = toAppError(new SlaError({ code, message: 'An SLA rule failed.', fields: { 'breach.explanation': 'Too short.' }, details: { attemptId: 'ATT-X' } }));
    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({ code, status, message: 'An SLA rule failed.', fields: { 'breach.explanation': 'Too short.' }, details: { attemptId: 'ATT-X' } });
  });

  // @spec SLA-HOURS-008
  it('turns an SlaTimeRangeError into 500 INTEGRITY_VIOLATION', () => {
    const error = toAppError(new SlaTimeRangeError('1999-12-31T00:00:00.000Z is before 2000-01-01T00:00:00Z.', {}));
    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({ code: 'INTEGRITY_VIOLATION', status: 500 });
  });

  // @spec EVAL-CHECK-013
  it('returns any other value unchanged', () => {
    const plain = new Error('defect');
    expect(toAppError(plain)).toBe(plain);
  });
});

describe('lifecycleAudit', () => {
  // @spec EVAL-CHECK-013
  it('appends one evaluation event with null attempt details by default and never an MRN value', async () => {
    const appendAudit = vi.fn(async (event) => ({ ...event, id: 'AUD-1' }));
    const id = await lifecycleAudit(
      { appendAudit },
      {
        action: 'draft_saved',
        evaluation: EVALUATION,
        changes: [
          { field: 'content.mrn', from: 'TST-0001', to: 'TST-0002' },
          { field: 'content.overallComment', from: null, to: 'Summary.' },
        ],
        details: { openedAttemptId: 'ATT-2' },
      },
    );
    expect(id).toBe('AUD-1');
    expect(appendAudit).toHaveBeenCalledTimes(1);
    const [event] = appendAudit.mock.calls[0];
    expect(event).toEqual({
      action: 'evaluation.draft_saved',
      entityType: 'evaluation',
      entityId: 'EV-1001',
      programCode: 'HAVEN',
      details: { closedAttemptId: null, outcome: null, openedAttemptId: 'ATT-2' },
      changes: [
        { field: 'content.mrn', from: null, to: null },
        { field: 'content.overallComment', from: null, to: 'Summary.' },
      ],
    });
    expect(JSON.stringify(event)).not.toContain('TST-');
  });
});

describe('NOTIF requests', () => {
  // @spec EVAL-CHECK-013
  it('builds a notify request with an empty context by default and a recheck naming the evaluation', () => {
    expect(notifyRequest(EVALUATION, { type: 'evaluation_submitted', occurrenceRef: 'VER-1', actorUserId: 'USR-1' })).toEqual({
      kind: 'notify',
      type: 'evaluation_submitted',
      entity: { entityType: 'evaluation', entityId: 'EV-1001' },
      programCode: 'HAVEN',
      occurrenceRef: 'VER-1',
      actorUserId: 'USR-1',
      causedByUserId: null,
      context: {},
    });
    expect(recheckRequest(EVALUATION)).toEqual({ kind: 'recheck', entity: { entityType: 'evaluation', entityId: 'EV-1001' } });
  });
});

describe('afterChange', () => {
  const run = async (before, after, action = 'update') => {
    const onEvaluationChanged = vi.fn();
    await afterChange({}, { recur: { onEvaluationChanged } }, before, after, { action, actorUserId: 'USR-1' });
    return onEvaluationChanged;
  };

  // @spec EVAL-COUNT-011
  it('does not call RECUR for a change that keeps validation, versions and deletion', async () => {
    expect(await run(EVALUATION, { ...EVALUATION, content: { mrn: 'X' } })).not.toHaveBeenCalled();
    expect(await run(null, EVALUATION, 'create')).not.toHaveBeenCalled();
  });

  // @spec EVAL-COUNT-011
  it.each([
    ['a new version', { versions: [{ versionNumber: 1 }] }],
    ['a validation change', { validation: { counted: true } }],
    ['a deletion', { deleted: { atIso: '2026-10-05T15:00:00.000Z', byUserId: null, reason: 'Duplicate draft.' } }],
  ])('calls RECUR once with the cause for %s', async (_label, change) => {
    const after = { ...EVALUATION, ...change };
    const spy = await run(EVALUATION, after, 'submit');
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith({}, EVALUATION, after, { kind: 'evaluation_action', evaluationId: 'EV-1001', evaluationAction: 'submit', actorUserId: 'USR-1' });
  });

  // @spec EVAL-COUNT-011
  it('calls RECUR with before null for a create that submits', async () => {
    const after = { ...EVALUATION, versions: [{ versionNumber: 1 }] };
    const spy = await run(null, after, 'create');
    expect(spy).toHaveBeenCalledWith({}, null, after, expect.objectContaining({ evaluationAction: 'create' }));
  });
});

describe('continueStage', () => {
  // @spec EVAL-IFACE-015
  it("continues the withdrawn attempt and calls sla.onAttemptOpened with it in the same transaction, writing no marker on the record", async () => {
    resetEvalRecordIds();
    const evaluation = deletedDraftWithdrawnRecord();
    const qas = EVAL_USERS.qas;
    const directory = [{ id: qas.id, name: qas.name, role: qas.role, status: 'active', programCodes: [...qas.programCodes] }];
    let n = 0;
    const tx = { now: '2026-10-05T16:00:00.000Z', allocateId: (prefix) => `${prefix}-${testUlid(800 + (n += 1))}` };
    const onAttemptOpened = vi.fn(async () => {});
    const deps = { iam: { directory: vi.fn() }, sla: { onAttemptOpened } };

    const result = await continueStage(tx, deps, evaluation, { owner: { ownerKind: 'user', ownerUserId: qas.id, chosen: false }, directory });

    const continued = result.evaluation.slaAttempts.find((a) => a.id === result.attemptId);
    expect(continued).toMatchObject({ stageType: 'qas_submission', startBasis: 'restore_continuation', closedAtIso: null });
    expect(onAttemptOpened).toHaveBeenCalledTimes(1);
    expect(onAttemptOpened).toHaveBeenCalledWith(tx, { evaluation: result.evaluation, attemptId: result.attemptId, directory, now: tx.now });
    expect(deps.iam.directory).not.toHaveBeenCalled();
    // Only the attempts changed: no missing-owner episode marker on the evaluation.
    expect(Object.keys(result.evaluation).sort()).toEqual(Object.keys(evaluation).sort());
    const { slaAttempts: _after, ...restAfter } = result.evaluation;
    const { slaAttempts: _before, ...restBefore } = evaluation;
    expect(restAfter).toEqual(restBefore);
  });
});

describe('the owner EVAL passes to SLA', () => {
  const directoryOf = (overrides = {}) =>
    [EVAL_USERS.qas, EVAL_USERS.qasOther, EVAL_USERS.qaLead].map((user) => ({ id: user.id, name: user.name, role: user.role, status: 'active', programCodes: [...user.programCodes], ...(overrides[user.id] ?? {}) }));
  const txAt = () => {
    let n = 0;
    return { now: '2026-10-05T16:00:00.000Z', allocateId: (prefix) => `${prefix}-${testUlid(850 + (n += 1))}` };
  };
  const depsOf = () => ({ iam: { directory: vi.fn() }, sla: { onAttemptOpened: vi.fn(async () => {}) } });

  // @spec EVAL-IFACE-017
  it('builds { ownerKind: user, ownerUserId, chosen } with chosen true only for a named owner', () => {
    resetEvalRecordIds();
    const record = deletedDraftWithdrawnRecord();
    const directory = directoryOf();
    const named = nextOwner(record, 'qas_submission', EVAL_USERS.qasOther.id, directory);
    expect(named).toEqual({ stageType: 'qas_submission', userId: EVAL_USERS.qasOther.id, chosen: true, field: 'nextStageOwnerUserId' });
    expect(ownerArg(named)).toEqual({ ownerKind: 'user', ownerUserId: EVAL_USERS.qasOther.id, chosen: true });
    const byDefault = nextOwner(record, 'qas_submission', undefined, directory);
    expect(byDefault).toMatchObject({ userId: EVAL_USERS.qas.id, chosen: false });
    expect(ownerArg(byDefault)).toEqual({ ownerKind: 'user', ownerUserId: EVAL_USERS.qas.id, chosen: false });
  });

  // @spec EVAL-IFACE-017
  it('lets SLA fail an ineligible named owner with VALIDATION_FAILED and an ineligible default owner with DEFAULT_OWNER_INELIGIBLE', async () => {
    resetEvalRecordIds();
    const record = deletedDraftWithdrawnRecord();
    const directory = directoryOf({ [EVAL_USERS.qas.id]: { status: 'inactive' } });

    const named = ownerArg(nextOwner(record, 'qas_submission', EVAL_USERS.qaLead.id, directory));
    await expect(continueStage(txAt(), depsOf(), record, { owner: named, directory })).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      status: 422,
      fields: { nextStageOwnerUserId: expect.any(String) },
    });

    const byDefault = ownerArg(nextOwner(record, 'qas_submission', undefined, directory));
    await expect(continueStage(txAt(), depsOf(), record, { owner: byDefault, directory })).rejects.toMatchObject({
      code: 'DEFAULT_OWNER_INELIGIBLE',
      status: 422,
      details: { stageType: 'qas_submission', defaultOwnerUserId: EVAL_USERS.qas.id, reason: 'user_inactive' },
    });

    const eligible = ownerArg(nextOwner(record, 'qas_submission', EVAL_USERS.qasOther.id, directory));
    const result = await continueStage(txAt(), depsOf(), record, { owner: eligible, directory });
    const continued = result.evaluation.slaAttempts.find((a) => a.id === result.attemptId);
    expect(continued.ownershipHistory[0]).toMatchObject({ ownerKind: 'user', ownerUserId: EVAL_USERS.qasOther.id });
  });
});
