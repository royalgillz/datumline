// @vitest-environment node
//
// Server tests for EVAL's component registration (sub-slice 2e, area A3):
// server/components/eval.js registered on a fresh createRegistry() beside a
// stub IAM sibling whose `iam.declarePermissions` is a spy.
//
// Expected behavior comes from
// docs/intent/evaluation-workflow/evaluation-workflow-design.md:
//   - The Evaluation Record: one aggregate in DATA's `evaluations` collection
//     with DATA's record envelope; `EV-<n>` IDs; soft delete in place;
//   - Workflow and history collections: every history array declared
//     append-only in EVAL's record schema (versions[] and opsAssigneeUserIds
//     with them, invariant 10);
//   - Record invariants: registered in DATA's validation severity table as
//     warnings for server startup, blocking for seed generation and restore;
//   - Pipeline and check order: the `attemptChanging` actions, and the
//     Permission declarations table (capability, any one suffices, and the
//     responsibility predicate, which consults SLA's canActOnStage only for
//     an open attempt of the stage the action completes);
//   - Errors this component raises: BULK_ITEM_NOT_ELIGIBLE (422);
//   - Bulk actions: per-item mode;
//   - Reassignment on the evaluation endpoint: EVAL registers SLA's
//     reassignSlaOwner as a record action of evaluations whose handler is the
//     function platform.use('sla.reassignSlaOwner') returns, and declares no
//     permission for it (SLA does);
//   - Code modules: server/components/eval.js registers the collection, the
//     codes, the actions, the permission declarations and the invariant
//     validation entry;
// and docs/intent/data-platform/data-platform-design.md (Component
// registration: platform.collection, errorCodes, action, validation and the
// registry reads collections(), errorCodeList(), actions(), validations();
// Validation severity; Module contracts: iam.canPerform returns null,
// "FORBIDDEN" or "NOT_CURRENT_OWNER").
//
// The declarations EVAL makes are handed to IAM's real `declarePermissions`
// (server/iam/permissions.js), and IAM's real `canPerform` and `buildActor`
// decide for an Actor of each role, so the table is checked through the
// function DATA's pipeline calls.
//
// Assumptions where no design fixes the detail:
//   - EVAL registers one or more validation entries owned by `EVAL`; the
//     entry codes are not asserted;
//   - a validation finding about a stored evaluation names its ID somewhere
//     in the finding (DATA's finding shape makes `collection` and `id`
//     optional for component checks).
//
// Test data only: every user and record is fictional. Vitest project
// 'server' (node environment).

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { register as registerEval } from '../../../server/components/eval.js';
import { buildActor } from '../../../server/iam/actor.js';
import { canPerform, declarePermissions } from '../../../server/iam/permissions.js';
import { createRegistry } from '../../../server/registry.js';
import { runValidation } from '../../../server/repo/validate-store.js';

import {
  assignedOpsRecord,
  closedAcceptedRecord,
  coachingDeliveredRecord,
  deletedDraftRecord,
  deletedDraftWithdrawnRecord,
  draftNoAttemptRecord,
  draftWithSubmissionRecord,
  EVAL_APPEND_ONLY_ARRAYS,
  EVAL_USERS,
  reassignedTo,
  referenceCollections,
  resetEvalRecordIds,
  returnedRecord,
  submittedRecord,
  userRecordFor,
} from '../../helpers/server/eval-invariant-cases.js';
import { buildDocument } from '../../helpers/server/record-builders.js';

// ---------------------------------------------------------------------------
// The expected registration

const CREATE = 'create';
const RECORD_ACTIONS = Object.freeze([
  'update',
  'submit',
  'closeNotEscalated',
  'returnForRework',
  'assignToOperations',
  'saveCoachingDraft',
  'submitCoaching',
  'returnCoaching',
  'acceptCoaching',
  'adminReopen',
  'correctEncounter',
  'correctCareNavigator',
  'deleteDraft',
  'restoreDraft',
]);
const BULK_ACTIONS = Object.freeze(['bulkAssignToOperations', 'bulkAcceptCoaching']);
const ALL_ACTIONS = Object.freeze([CREATE, ...RECORD_ACTIONS, ...BULK_ACTIONS]);

/** EVAL-CHECK-027: the attemptChanging actions. */
const ATTEMPT_CHANGING = Object.freeze([
  'create',
  'update',
  'submit',
  'closeNotEscalated',
  'returnForRework',
  'assignToOperations',
  'submitCoaching',
  'returnCoaching',
  'acceptCoaching',
  'bulkAssignToOperations',
  'bulkAcceptCoaching',
  'adminReopen',
  'deleteDraft',
  'restoreDraft',
]);
const NOT_ATTEMPT_CHANGING = Object.freeze(['saveCoachingDraft', 'correctEncounter', 'correctCareNavigator']);

/** The Permission declarations table: capability alternatives (sorted) and whether a predicate is declared. */
const DECLARATION_TABLE = Object.freeze({
  'evaluations.create': { capability: ['evaluation.author'], predicate: false },
  'evaluations.update': { capability: ['evaluation.author'], predicate: true },
  'evaluations.submit': { capability: ['evaluation.author'], predicate: true },
  'evaluations.deleteDraft': { capability: ['evaluation.administer', 'evaluation.author'], predicate: true },
  'evaluations.restoreDraft': { capability: ['evaluation.administer', 'evaluation.author'], predicate: true },
  'evaluations.saveCoachingDraft': { capability: ['evaluation.coach'], predicate: true },
  'evaluations.submitCoaching': { capability: ['evaluation.coach'], predicate: true },
  'evaluations.closeNotEscalated': { capability: ['evaluation.review'], predicate: true },
  'evaluations.returnForRework': { capability: ['evaluation.review'], predicate: true },
  'evaluations.assignToOperations': { capability: ['evaluation.review'], predicate: true },
  'evaluations.bulkAssignToOperations': { capability: ['evaluation.review'], predicate: true },
  'evaluations.returnCoaching': { capability: ['evaluation.review'], predicate: true },
  'evaluations.acceptCoaching': { capability: ['evaluation.review'], predicate: true },
  'evaluations.bulkAcceptCoaching': { capability: ['evaluation.review'], predicate: true },
  'evaluations.correctEncounter': { capability: ['evaluation.correct'], predicate: false },
  'evaluations.correctCareNavigator': { capability: ['evaluation.correct'], predicate: false },
  'evaluations.adminReopen': { capability: ['evaluation.administer'], predicate: false },
});

/** The roles that hold an action's capability (capability matrix, src/domain/capabilities.js). */
const ROLES_ALLOWED = Object.freeze({
  'evaluations.create': ['qas'],
  'evaluations.update': ['qas'],
  'evaluations.submit': ['qas'],
  'evaluations.deleteDraft': ['qas', 'administrator'],
  'evaluations.restoreDraft': ['qas', 'administrator'],
  'evaluations.saveCoachingDraft': ['ops_personnel'],
  'evaluations.submitCoaching': ['ops_personnel'],
  'evaluations.closeNotEscalated': ['qa_lead'],
  'evaluations.returnForRework': ['qa_lead'],
  'evaluations.assignToOperations': ['qa_lead'],
  'evaluations.bulkAssignToOperations': ['qa_lead'],
  'evaluations.returnCoaching': ['qa_lead'],
  'evaluations.acceptCoaching': ['qa_lead'],
  'evaluations.bulkAcceptCoaching': ['qa_lead'],
  'evaluations.correctEncounter': ['qa_lead', 'administrator'],
  'evaluations.correctCareNavigator': ['qa_lead', 'administrator'],
  'evaluations.adminReopen': ['administrator'],
});

// ---------------------------------------------------------------------------
// Assembly

/** A registry with a stub IAM (spy declarePermissions) and the real EVAL component. */
function evalRegistry() {
  const declare = vi.fn();
  const registry = createRegistry();
  const stubIam = {
    key: 'iam',
    register(platform) {
      platform.provide('iam.declarePermissions', declare);
    },
  };
  stubIam.register(registry.forComponent('iam'));
  registerEval(registry.forComponent('eval'));
  return { registry, declare };
}

function declarationsOf(declare) {
  return declare.mock.calls.flatMap(([list]) => (Array.isArray(list) ? list : [list]));
}

function evaluationDeclarations(declare) {
  return declarationsOf(declare).filter((d) => typeof d?.action === 'string' && d.action.startsWith('evaluations.'));
}

const ROLE_USERS = Object.freeze({
  qas: EVAL_USERS.qas,
  qa_lead: EVAL_USERS.qaLead,
  ops_personnel: EVAL_USERS.ops,
  ops_lead: EVAL_USERS.opsLead,
  program_director: EVAL_USERS.director,
  administrator: EVAL_USERS.admin,
});

function actorOf(user) {
  return buildActor(userRecordFor(user), { sessionId: null, provider: null });
}

/**
 * A record on which the action's responsibility predicate passes for the
 * role's fixture user, so that only the capability decides.
 */
function passingRecordFor(action) {
  switch (action) {
    case 'evaluations.create':
      return null;
    case 'evaluations.update':
    case 'evaluations.submit':
    case 'evaluations.deleteDraft':
    case 'evaluations.restoreDraft':
      return draftNoAttemptRecord(); // assignedQasUserId is EVAL_USERS.qas, no attempt open
    case 'evaluations.saveCoachingDraft':
    case 'evaluations.submitCoaching':
      return assignedOpsRecord(); // assignedOpsUserId is EVAL_USERS.ops
    case 'evaluations.closeNotEscalated':
    case 'evaluations.returnForRework':
    case 'evaluations.assignToOperations':
    case 'evaluations.bulkAssignToOperations':
      return submittedRecord(); // qa_lead_review open, owned by the qa_lead pool of HAVEN
    case 'evaluations.returnCoaching':
    case 'evaluations.acceptCoaching':
    case 'evaluations.bulkAcceptCoaching':
      return coachingDeliveredRecord(); // qa_lead_verification open, owned by the qa_lead pool
    default:
      return closedAcceptedRecord();
  }
}

beforeEach(() => {
  resetEvalRecordIds();
});

// ---------------------------------------------------------------------------

describe('the evaluations collection', () => {
  // @spec EVAL-REC-001
  it('registers evaluations owned by EVAL with EV-<n> IDs, soft delete, a record schema and the envelope', () => {
    const { registry } = evalRegistry();
    const entry = registry.collectionFor('evaluations');

    expect(entry).not.toBeNull();
    expect(entry.owner).toBe('EVAL');
    expect(entry.idKind).toBe('evaluation');
    expect(entry.softDelete).toBe(true);
    expect(entry.appendOnly).toBe(false);
    expect(entry.envelope).toBe(true);
    expect(entry.schema).not.toBeNull();
    expect(entry.component).toBe('eval');
  });

  // @spec EVAL-REC-042, EVAL-INV-018
  it('declares every history array, versions and opsAssigneeUserIds append-only, and neither slaAttempts nor activeTime', () => {
    const { registry } = evalRegistry();
    const { appendOnlyArrays } = registry.collectionFor('evaluations');

    expect([...appendOnlyArrays]).toEqual(expect.arrayContaining([...EVAL_APPEND_ONLY_ARRAYS]));
    expect(EVAL_APPEND_ONLY_ARRAYS).toEqual([
      'reviewDecisions',
      'reworkHistory',
      'coachingHistory',
      'administrativeReopenings',
      'encounterCorrectionHistory',
      'careNavigatorCorrectionHistory',
      'duplicateAcknowledgements',
      'versions',
      'opsAssigneeUserIds',
    ]);
    // Open SLA attempts and active-time elements change in place while open.
    expect(appendOnlyArrays).not.toContain('slaAttempts');
    expect(appendOnlyArrays).not.toContain('activeTime');
  });
});

describe('error codes', () => {
  // @spec EVAL-ERR-010
  it('registers exactly one EVAL code: BULK_ITEM_NOT_ELIGIBLE with HTTP status 422', () => {
    const { registry } = evalRegistry();
    const evalCodes = registry
      .errorCodeList()
      .filter((e) => e.owner === 'EVAL')
      .map(({ code, status }) => ({ code, status }));

    expect(evalCodes).toEqual([{ code: 'BULK_ITEM_NOT_ELIGIBLE', status: 422 }]);
  });
});

describe('actions', () => {
  // @spec EVAL-CHECK-026, EVAL-CHECK-027, SLA-REASSIGN-028
  it("registers create, the fourteen record actions, the two bulk actions and SLA's reassignSlaOwner on evaluations, and nothing else there", () => {
    const { registry } = evalRegistry();
    const names = registry
      .actions()
      .filter((a) => a.collection === 'evaluations')
      .map((a) => a.name)
      .sort();

    expect(names).toEqual([...ALL_ACTIONS, 'reassignSlaOwner'].sort());
    expect(names).toHaveLength(18);
  });

  // @spec SLA-REASSIGN-028
  it("registers reassignSlaOwner as a record action whose handler is SLA's sla.reassignSlaOwner, not attemptChanging", () => {
    const { registry } = evalRegistry();
    const entry = registry.actionFor('evaluations', 'reassignSlaOwner');

    expect({ kind: entry.kind, bulkMode: entry.bulkMode, attemptChanging: entry.attemptChanging }).toEqual({ kind: 'record', bulkMode: null, attemptChanging: false });
    expect(typeof entry.handler).toBe('function');
    expect(entry.handler.name).toBe('sla.reassignSlaOwner');
    expect(registry.uses()).toContainEqual({ name: 'sla.reassignSlaOwner', component: 'eval' });
  });

  // @spec EVAL-ERR-010
  it('registers create as a create action, each single action as a record action and both bulk actions in per_item mode', () => {
    const { registry } = evalRegistry();

    const create = registry.actionFor('evaluations', 'create');
    expect(create.kind).toBe('create');
    expect(create.bulkMode).toBeNull();

    for (const name of RECORD_ACTIONS) {
      const entry = registry.actionFor('evaluations', name);
      expect({ name, kind: entry.kind, bulkMode: entry.bulkMode }).toEqual({ name, kind: 'record', bulkMode: null });
      expect(typeof entry.handler).toBe('function');
      expect(entry.schema).not.toBeNull();
    }
    for (const name of BULK_ACTIONS) {
      const entry = registry.actionFor('evaluations', name);
      expect({ name, kind: entry.kind, bulkMode: entry.bulkMode }).toEqual({ name, kind: 'collection', bulkMode: 'per_item' });
      expect(typeof entry.handler).toBe('function');
    }
  });

  // @spec EVAL-CHECK-027
  it('registers the fourteen actions that open, complete or withdraw an attempt as attemptChanging', () => {
    const { registry } = evalRegistry();

    expect(ATTEMPT_CHANGING).toHaveLength(14);
    for (const name of ATTEMPT_CHANGING) {
      expect({ name, attemptChanging: registry.actionFor('evaluations', name).attemptChanging }).toEqual({ name, attemptChanging: true });
    }
  });

  // @spec EVAL-CHECK-027
  it('does not register saveCoachingDraft, correctEncounter or correctCareNavigator as attemptChanging', () => {
    const { registry } = evalRegistry();

    for (const name of NOT_ATTEMPT_CHANGING) {
      expect({ name, attemptChanging: registry.actionFor('evaluations', name).attemptChanging }).toEqual({ name, attemptChanging: false });
    }
    expect([...ATTEMPT_CHANGING, ...NOT_ATTEMPT_CHANGING].sort()).toEqual([...ALL_ACTIONS].sort());
  });
});

describe('permission declarations', () => {
  // @spec EVAL-CHECK-026
  it('declares each evaluation create and action exactly once, under its evaluations.<actionName> string', () => {
    const { declare } = evalRegistry();
    const actions = evaluationDeclarations(declare).map((d) => d.action);

    expect(declare).toHaveBeenCalled();
    expect([...actions].sort()).toEqual(Object.keys(DECLARATION_TABLE).sort());
    expect(new Set(actions).size).toBe(actions.length);
    // SLA declares evaluations.reassignSlaOwner under its own rules, never EVAL.
    expect(actions).not.toContain('evaluations.reassignSlaOwner');
  });

  // @spec EVAL-CHECK-026
  it('declares the capability and the presence of a responsibility predicate exactly as the design table', () => {
    const { declare } = evalRegistry();
    const declared = Object.fromEntries(
      evaluationDeclarations(declare).map((d) => [
        d.action,
        { capability: [].concat(d.capability).sort(), predicate: typeof d.responsibility === 'function' },
      ]),
    );

    expect(declared).toEqual(DECLARATION_TABLE);
    for (const d of evaluationDeclarations(declare)) {
      if (!DECLARATION_TABLE[d.action].predicate) expect(d.responsibility ?? null).toBeNull();
    }
  });
});

describe("the declarations through IAM's canPerform", () => {
  let declarations;

  beforeAll(() => {
    resetEvalRecordIds();
    const { declare } = evalRegistry();
    declarations = evaluationDeclarations(declare);
    declarePermissions(declarations);
  });

  // @spec EVAL-CHECK-026
  it('answers FORBIDDEN to every role without the action capability and null to every role with it, for all 17 actions', () => {
    expect(declarations).toHaveLength(17);
    const decisions = {};
    const expected = {};
    for (const action of Object.keys(DECLARATION_TABLE)) {
      decisions[action] = {};
      expected[action] = {};
      for (const [role, user] of Object.entries(ROLE_USERS)) {
        decisions[action][role] = canPerform(actorOf(user), action, passingRecordFor(action));
        expected[action][role] = ROLES_ALLOWED[action].includes(role) ? null : 'FORBIDDEN';
      }
    }
    expect(decisions).toEqual(expected);
  });

  // @spec EVAL-CHECK-026
  it('update and submit: with no attempt open only the assigned QAS passes; another QAS gets NOT_CURRENT_OWNER', () => {
    const draft = draftNoAttemptRecord();
    for (const action of ['evaluations.update', 'evaluations.submit']) {
      expect(canPerform(actorOf(EVAL_USERS.qas), action, draft)).toBeNull();
      expect(canPerform(actorOf(EVAL_USERS.qasOther), action, draft)).toBe('NOT_CURRENT_OWNER');
    }
  });

  // @spec EVAL-CHECK-026
  it("update and submit: with qas_submission or qas_rework open SLA's canActOnStage decides by the attempt owner", () => {
    const draft = draftWithSubmissionRecord();
    const returned = returnedRecord();
    // The user owner of both open QAS-stage attempts is EVAL_USERS.qas.
    for (const action of ['evaluations.update', 'evaluations.submit']) {
      expect(canPerform(actorOf(EVAL_USERS.qas), action, draft)).toBeNull();
      expect(canPerform(actorOf(EVAL_USERS.qasOther), action, draft)).toBe('NOT_CURRENT_OWNER');
      expect(canPerform(actorOf(EVAL_USERS.qas), action, returned)).toBeNull();
      expect(canPerform(actorOf(EVAL_USERS.qasOther), action, returned)).toBe('NOT_CURRENT_OWNER');
    }

    // Reassigned to the second QAS: the attempt owner, not assignedQasUserId, decides.
    const reassigned = reassignedTo(draftWithSubmissionRecord(), EVAL_USERS.qasOther);
    expect(canPerform(actorOf(EVAL_USERS.qasOther), 'evaluations.update', reassigned)).toBeNull();
    expect(canPerform(actorOf(EVAL_USERS.qas), 'evaluations.update', reassigned)).toBe('NOT_CURRENT_OWNER');
  });

  // @spec EVAL-CHECK-026
  it('update and submit: with an attempt of another stage open the predicate passes, so the status step decides', () => {
    const submitted = submittedRecord();
    expect(canPerform(actorOf(EVAL_USERS.qasOther), 'evaluations.update', submitted)).toBeNull();
    expect(canPerform(actorOf(EVAL_USERS.qasOther), 'evaluations.submit', submitted)).toBeNull();
  });

  // @spec EVAL-CHECK-026
  it('deleteDraft and restoreDraft: the assigned QAS or any Administrator passes; another QAS gets NOT_CURRENT_OWNER', () => {
    const live = draftNoAttemptRecord();
    const deleted = deletedDraftRecord();
    for (const [action, record] of [
      ['evaluations.deleteDraft', live],
      ['evaluations.restoreDraft', deleted],
    ]) {
      expect(canPerform(actorOf(EVAL_USERS.qas), action, record)).toBeNull();
      expect(canPerform(actorOf(EVAL_USERS.admin), action, record)).toBeNull();
      expect(canPerform(actorOf(EVAL_USERS.qasOther), action, record)).toBe('NOT_CURRENT_OWNER');
      expect(canPerform(actorOf(EVAL_USERS.qaLead), action, record)).toBe('FORBIDDEN');
    }
  });

  // @spec EVAL-CHECK-026
  it('saveCoachingDraft and submitCoaching: only assignedOpsUserId passes; the accepted coach of a closed evaluation gets NOT_CURRENT_OWNER', () => {
    const assigned = assignedOpsRecord();
    const closed = closedAcceptedRecord();
    expect(closed.assignedOpsUserId).toBeNull();
    expect(closed.coachingResponse.submittedByUserId).toBe(EVAL_USERS.ops.id);
    for (const action of ['evaluations.saveCoachingDraft', 'evaluations.submitCoaching']) {
      expect(canPerform(actorOf(EVAL_USERS.ops), action, assigned)).toBeNull();
      expect(canPerform(actorOf(EVAL_USERS.opsOther), action, assigned)).toBe('NOT_CURRENT_OWNER');
      expect(canPerform(actorOf(EVAL_USERS.ops), action, closed)).toBe('NOT_CURRENT_OWNER');
    }
    // A review action stays FORBIDDEN for the coach: the capability step comes first.
    expect(canPerform(actorOf(EVAL_USERS.ops), 'evaluations.acceptCoaching', closed)).toBe('FORBIDDEN');
  });

  // @spec EVAL-CHECK-026
  it('QA Lead review decisions and bulk assign: a reassigned qa_lead_review admits only its user owner', () => {
    const reassigned = reassignedTo(submittedRecord(), EVAL_USERS.qaLead);
    for (const action of ['evaluations.closeNotEscalated', 'evaluations.returnForRework', 'evaluations.assignToOperations', 'evaluations.bulkAssignToOperations']) {
      expect(canPerform(actorOf(EVAL_USERS.qaLead), action, reassigned)).toBeNull();
      expect(canPerform(actorOf(EVAL_USERS.qaLeadOther), action, reassigned)).toBe('NOT_CURRENT_OWNER');
      // Pool owner: any active QA Lead of the program.
      expect(canPerform(actorOf(EVAL_USERS.qaLeadOther), action, submittedRecord())).toBeNull();
      // No qa_lead_review open: the predicate passes, so the status step answers INVALID_TRANSITION.
      expect(canPerform(actorOf(EVAL_USERS.qaLeadOther), action, reassignedTo(coachingDeliveredRecord(), EVAL_USERS.qaLead))).toBeNull();
    }
  });

  // @spec EVAL-CHECK-026
  it('coaching review and bulk accept: a reassigned qa_lead_verification admits only its user owner', () => {
    const reassigned = reassignedTo(coachingDeliveredRecord(), EVAL_USERS.qaLead);
    for (const action of ['evaluations.returnCoaching', 'evaluations.acceptCoaching', 'evaluations.bulkAcceptCoaching']) {
      expect(canPerform(actorOf(EVAL_USERS.qaLead), action, reassigned)).toBeNull();
      expect(canPerform(actorOf(EVAL_USERS.qaLeadOther), action, reassigned)).toBe('NOT_CURRENT_OWNER');
      expect(canPerform(actorOf(EVAL_USERS.qaLeadOther), action, coachingDeliveredRecord())).toBeNull();
      // No qa_lead_verification open (a reassigned review instead): the predicate passes.
      expect(canPerform(actorOf(EVAL_USERS.qaLeadOther), action, reassignedTo(submittedRecord(), EVAL_USERS.qaLead))).toBeNull();
    }
  });

  // @spec EVAL-CHECK-026
  it('corrections and adminReopen declare no responsibility: role and program decide alone', () => {
    const reassignedReview = reassignedTo(submittedRecord(), EVAL_USERS.qaLead);
    for (const action of ['evaluations.correctEncounter', 'evaluations.correctCareNavigator']) {
      expect(canPerform(actorOf(EVAL_USERS.qaLeadOther), action, reassignedReview)).toBeNull();
      expect(canPerform(actorOf(EVAL_USERS.admin), action, closedAcceptedRecord())).toBeNull();
      expect(canPerform(actorOf(EVAL_USERS.qas), action, closedAcceptedRecord())).toBe('FORBIDDEN');
    }
    expect(canPerform(actorOf(EVAL_USERS.admin), 'evaluations.adminReopen', assignedOpsRecord())).toBeNull();
    expect(canPerform(actorOf(EVAL_USERS.qaLead), 'evaluations.adminReopen', assignedOpsRecord())).toBe('FORBIDDEN');
  });
});

describe('the invariant validation entry', () => {
  function evalEntries(registry) {
    return registry.validations().filter((v) => v.owner === 'EVAL');
  }

  function storeWith(evaluations) {
    return buildDocument(
      {
        ...referenceCollections(),
        evaluations,
        sequences: { evaluation: { lastNumber: 1000 + evaluations.length } },
      },
      { fixtureCollections: false },
    );
  }

  /** One valid record per lifecycle state, EV-1001 to EV-1009. */
  function everyValidRecord() {
    return [
      draftNoAttemptRecord({ id: 'EV-1001' }),
      draftWithSubmissionRecord({ id: 'EV-1002' }),
      submittedRecord({ id: 'EV-1003' }),
      returnedRecord({ id: 'EV-1004' }),
      assignedOpsRecord({ id: 'EV-1005' }),
      coachingDeliveredRecord({ id: 'EV-1006' }),
      closedAcceptedRecord({ id: 'EV-1007' }),
      deletedDraftRecord({ id: 'EV-1008' }),
      deletedDraftWithdrawnRecord({ id: 'EV-1009' }),
    ];
  }

  /** EV-1001 assigned_ops but not counted (invariant 9), beside a valid EV-1002. */
  function storeWithOneViolation() {
    const broken = assignedOpsRecord({ id: 'EV-1001' });
    broken.validation.counted = false;
    return storeWith([broken, submittedRecord({ id: 'EV-1002' })]);
  }

  const context = { readSiblingFile: async () => null };

  async function findingsOf(entries, document) {
    const all = [];
    for (const entry of entries) all.push(...(await entry.check(document, context)));
    return all;
  }

  // @spec EVAL-INV-020, EVAL-INV-001
  it('registers one startup entry per invariant code except eval_inv_10, which is DATA\'s append-only rule', () => {
    const { registry } = evalRegistry();
    const codes = evalEntries(registry).map((entry) => entry.code);

    expect(codes).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 11].map((n) => `eval_inv_${n}`));
  });

  // @spec EVAL-INV-020
  it('registers the record invariant check in the validation severity table as a startup warning', () => {
    const { registry } = evalRegistry();
    const entries = evalEntries(registry);

    expect(entries.length).toBeGreaterThanOrEqual(1);
    for (const entry of entries) {
      expect(entry.startupSeverity).toBe('warning');
      expect(typeof entry.check).toBe('function');
      expect(entry.component).toBe('eval');
    }
  });

  // @spec EVAL-INV-020
  it('finds nothing in a store holding one valid evaluation in every lifecycle state', async () => {
    const { registry } = evalRegistry();
    const findings = await findingsOf(evalEntries(registry), storeWith(everyValidRecord()));

    expect(findings).toEqual([]);
  });

  // @spec EVAL-INV-020, EVAL-INV-017
  it('finds the stored violation and names only the violating evaluation', async () => {
    const { registry } = evalRegistry();
    const findings = await findingsOf(evalEntries(registry), storeWithOneViolation());

    expect(findings.length).toBeGreaterThanOrEqual(1);
    for (const finding of findings) {
      expect(JSON.stringify(finding)).toContain('EV-1001');
      expect(JSON.stringify(finding)).not.toContain('EV-1002');
      expect(typeof finding.message).toBe('string');
    }
  });

  // @spec EVAL-INV-020, DATA-START-018
  it('reports the violation as a warning at startup and as blocking in strict mode (seed generation and restore)', async () => {
    const { registry } = evalRegistry();
    const document = storeWithOneViolation();

    const startup = await runValidation(document, registry, { mode: 'startup' });
    const startupWarnings = startup.warnings.filter((f) => f.owner === 'EVAL');
    expect(startupWarnings.length).toBeGreaterThanOrEqual(1);
    expect(startupWarnings.every((f) => f.severity === 'warning')).toBe(true);
    expect(startup.blocking.filter((f) => f.owner === 'EVAL')).toEqual([]);

    const strict = await runValidation(document, registry, { mode: 'strict' });
    const strictBlocking = strict.blocking.filter((f) => f.owner === 'EVAL');
    expect(strictBlocking).toHaveLength(startupWarnings.length);
    expect(strictBlocking.every((f) => f.severity === 'blocking')).toBe(true);
    expect(strict.warnings.filter((f) => f.owner === 'EVAL')).toEqual([]);
  });
});
