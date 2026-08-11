// The `eval` component: EVAL's part of the assembly, contributed through
// register(platform) like every other component (evaluation-workflow
// design: The Evaluation Record, Record invariants, Action Processing,
// Permission declarations, Reassignment on the evaluation endpoint, Code
// modules; data-platform design: Component registration, Commit checks,
// Validation severity).
//
// register(platform):
//   - registers EVAL's ID prefixes VER (versions) and HIS (history elements);
//   - registers the soft-deletable `evaluations` collection (`EV-<n>` IDs,
//     restore action `restoreDraft`, the nine append-only arrays, SLA's
//     `isClosedAttempt` freezing every closed attempt);
//   - registers EVAL's error code BULK_ITEM_NOT_ELIGIBLE (422);
//   - registers create, the 14 record actions and both per-item bulk
//     actions with their request schemas, `attemptChanging` on the 14 the
//     design names, and SLA's `reassignSlaOwner` with the handler SLA
//     provides (never attemptChanging);
//   - registers the read-only query `submitPreview`
//     (POST /api/evaluations/queries/submitPreview,
//     server/services/evaluations/preview.js);
//   - declares the 17 evaluation permissions to IAM;
//   - registers one startup warning per record invariant `eval_inv_1` to
//     `eval_inv_9` and `eval_inv_11` (invariant 10 is DATA's append-only
//     rule) and the `eval_invariants` commit check;
//   - provides `eval.programOpenWork`, `eval.snippetUseCount` and
//     `eval.returnDecisionCount` to MDATA, and `eval.listEvaluations` (the
//     All Evaluations list pipeline, server/services/evaluations/list.js)
//     to RPT;
//   - registers the read routes GET /api/evaluations and
//     GET /api/evaluations/:id (server/routes/evaluations.js);
//   - decorates every create, action and bulk item record with the
//     single-record projection (server/services/evaluations/read.js), so it
//     equals the record read at the same storeRev;
//   - registers the `settings.evaluation` section default
//     `{ minEncounterDate: DEFAULT_MIN_ENCOUNTER_DATE }`, never stored;
//   - from slice 10, registers `settings.updateEvaluation` on MDATA's
//     `settings` collection (server/services/evaluations/settings.js) and
//     declares it with `evaluation.administer`.
// Test data only: this module holds no record and no PHI.
import {
  evaluationInvariantFindings,
  evaluationRecordSchema,
  evaluationRequestSchemas,
  evaluationSettingsUpdateSchema,
  EVAL_INVARIANT_CODES,
} from '../../src/domain/schemas/evaluation.js';
import { isClosedAttempt, reassignSlaOwnerRequestSchema } from '../../src/domain/schemas/sla.js';
import { EVALUATION_HANDLERS, permissionDeclarations, programOpenWork, returnDecisionCount, snippetUseCount } from '../services/evaluations.js';
import { createEvalDeps } from '../services/evaluations/kit.js';
import { listEvaluationRows } from '../services/evaluations/list.js';
import { routes as evaluationRoutes } from '../routes/evaluations.js';
import { submitPreviewQuery } from '../services/evaluations/preview.js';
import { evaluationProjection } from '../services/evaluations/read.js';
import { updateEvaluationSettings } from '../services/evaluations/settings.js';
import { DEFAULT_MIN_ENCOUNTER_DATE } from '../../src/domain/workflow.js';

/** The owner name EVAL registers under. */
export const EVAL_OWNER = 'EVAL';

/** The history arrays, versions and assignment history that only grow (record invariant 10, enforced by DATA's append-only rule). */
export const EVAL_APPEND_ONLY_ARRAYS = Object.freeze([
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

/** The actions with no SLA effect; every other create and action is attemptChanging (EVAL-CHECK-027). */
const NOT_ATTEMPT_CHANGING = new Set(['saveCoachingDraft', 'correctEncounter', 'correctCareNavigator']);

/** The startup findings of one invariant code over every stored evaluation, soft-deleted included. */
function invariantFindings(document, code) {
  const findings = [];
  for (const evaluation of document?.evaluations ?? []) {
    for (const finding of evaluationInvariantFindings(evaluation)) {
      if (finding.invariant === code) findings.push({ message: finding.message, collection: 'evaluations', id: evaluation.id });
    }
  }
  return findings;
}

/**
 * @param {ReturnType<typeof import('../registry.js').createRegistry>} platform
 */
// @spec EVAL-REC-001, EVAL-REC-010, EVAL-REC-042, EVAL-INV-001, EVAL-INV-002, EVAL-INV-018, EVAL-INV-019, EVAL-INV-020, EVAL-INV-022
// @spec EVAL-CHECK-026, EVAL-CHECK-027, EVAL-ERR-010, SLA-REASSIGN-028, DATA-STORE-014, DATA-CONC-012, DATA-ENV-014, EVAL-IFACE-009
export function register(platform) {
  platform.prefix('VER', { owner: EVAL_OWNER, record: 'Evaluation content version' });
  platform.prefix('HIS', { owner: EVAL_OWNER, record: 'Evaluation history element' });
  const deps = createEvalDeps(platform);
  deps.iam.canSee = platform.use('iam.canSee');
  const readIam = { canSee: deps.iam.canSee, canPerform: platform.use('iam.canPerform'), project: platform.use('iam.project'), directory: deps.iam.directory };
  platform.collection('evaluations', {
    owner: EVAL_OWNER,
    schema: evaluationRecordSchema,
    idKind: 'evaluation',
    softDelete: true,
    // @spec EVAL-STATE-019
    restoreAction: 'restoreDraft',
    appendOnly: false,
    // @spec EVAL-VERSION-003
    appendOnlyArrays: [...EVAL_APPEND_ONLY_ARRAYS],
    immutableElements: { slaAttempts: isClosedAttempt },
    reads: false,
    // A record the actor no longer sees after the commit keeps IAM's projection, as before the read projection existed.
    // @spec EVAL-CHECK-015, EVAL-VIS-017
    decorate: (projected, ctx) => evaluationProjection(ctx.stored, ctx.actor, { view: ctx.view, now: ctx.now, iam: readIam, mdata: deps.mdata }) ?? projected,
  });
  platform.errorCodes(EVAL_OWNER, [{ code: 'BULK_ITEM_NOT_ELIGIBLE', status: 422 }]);
  // @spec EVAL-SETTING-006
  platform.sectionDefaults('settings', 'evaluation', () => ({ minEncounterDate: DEFAULT_MIN_ENCOUNTER_DATE }));
  // The handlers take deps as a third argument; `ctx.deps` carries the same object.
  const bound = (name) => (tx, ctx) => EVALUATION_HANDLERS[name](tx, { ...ctx, deps }, deps);
  const action = (name, kind, extra = {}) =>
    platform.action({
      collection: 'evaluations',
      name,
      kind,
      schema: evaluationRequestSchemas[name],
      attemptChanging: !NOT_ATTEMPT_CHANGING.has(name),
      handler: bound(name),
      ...extra,
    });
  // The body schemas are the shared request validators the client also runs before sending.
  // @spec EVAL-CREATE-010, EVAL-ERR-009, EVAL-API-004, EVAL-CHECK-001, EVAL-CHECK-002, EVAL-REVIEW-014, DATA-DOMAIN-015
  action('create', 'create');
  for (const name of RECORD_ACTIONS) action(name, 'record');
  // @spec EVAL-BULK-005, EVAL-BULK-006, EVAL-BULK-007, EVAL-BULK-010
  for (const name of BULK_ACTIONS) action(name, 'collection', { bulkMode: 'per_item' });
  platform.action({
    collection: 'evaluations',
    // @spec SLA-REASSIGN-003, SLA-REASSIGN-004, EVAL-API-013, EVAL-CHECK-028
    name: 'reassignSlaOwner',
    kind: 'record',
    schema: reassignSlaOwnerRequestSchema,
    attemptChanging: false,
    handler: platform.use('sla.reassignSlaOwner'),
  });

  // Read-only; the platform answers 200 with the preview as `data` (EVAL Decisions row "Where `submitPreview` lives").
  // @spec EVAL-API-006, EVAL-ACTIVE-002, DATA-DOMAIN-015
  platform.query({
    collection: 'evaluations',
    name: 'submitPreview',
    schema: evaluationRequestSchemas.submitPreview,
    handler: (view, context) => submitPreviewQuery(view, context, { ...deps, iam: readIam }),
  });

  // On MDATA's settings singleton, as MDATA registers settings.updateOrganization (G242).
  // @spec EVAL-SETTING-002, EVAL-SETTING-003
  platform.action({
    collection: 'settings',
    name: 'updateEvaluation',
    kind: 'record',
    schema: evaluationSettingsUpdateSchema,
    attemptChanging: false,
    handler: updateEvaluationSettings,
  });

  platform.use('iam.declarePermissions')([
    ...permissionDeclarations(),
    { action: 'settings.updateEvaluation', capability: 'evaluation.administer', responsibility: null },
  ]);

  // Invariant 10 is DATA's append-only rule over appendOnlyArrays, so it has no startup entry.
  for (const code of EVAL_INVARIANT_CODES.filter((c) => c !== 'eval_inv_10')) {
    platform.validation({ code, owner: EVAL_OWNER, startupSeverity: 'warning', check: (document) => invariantFindings(document, code) });
  }
  platform.commitCheck({
    code: 'eval_invariants',
    owner: EVAL_OWNER,
    collection: 'evaluations',
    check: (before, after) => evaluationInvariantFindings(after, before).map(({ invariant, message }) => ({ code: invariant, message })),
  });

  platform.provide('eval.programOpenWork', programOpenWork);
  // @spec EVAL-SNIP-004
  platform.provide('eval.snippetUseCount', snippetUseCount);
  platform.provide('eval.returnDecisionCount', returnDecisionCount);
  // The one All Evaluations list pipeline, for RPT's evaluations export.
  // @spec RPT-LIST-025
  platform.provide('eval.listEvaluations', listEvaluationRows);
  // @spec EVAL-API-007, EVAL-API-010
  platform.routes(evaluationRoutes, { public: false });
}
