// The `recur` component: RECUR's part of the assembly, contributed through
// register(platform) like every other component (recurrence design:
// Interfaces with Other Components > Code modules and Registration;
// data-platform design: Component registration, Commit checks, Validation
// severity, Job runner).
//
// register(platform):
//   - registers RECUR's ID prefixes RC, RCE, RCP and RCR;
//   - registers `recurrenceCases` (RC IDs, natural key `identityKey`, the six
//     append-only history arrays, never soft-deleted) and
//     `recurrencePolicies` (RCP IDs, `revisions` append-only), both without
//     the platform's standard reads (server/routes/recurrence.js serves them);
//     `recurrenceCases` has a `decorate` (`decorateCase`) adding the reader's
//     `allowedActions` and the recorded `policyRevision`, so action responses
//     and replays equal RECUR's reads (never `details.latest`, DATA-API-041);
//   - registers the four 409 case-state codes in the check-table order;
//   - registers the blocking policy entries and the warning case invariant
//     entries of the validation severity table, and the commit checks on
//     both collections;
//   - registers the `recurrence.reconcile` job (every 15 minutes, triggered
//     by `recurrencePolicies` commits);
//   - registers the four case record actions (no create action) and declares
//     them to IAM with `recurrence.act` and no responsibility predicate;
//   - registers RECUR's read routes and provides `recur.onEvaluationChanged`.
// Test data only: this module holds no record and no PHI.

import { recurrenceCaseRecordSchema, recurrencePolicyRecordSchema, caseActionSchemas } from '../../src/domain/schemas/recurrence.js';
import { allowedCaseActions } from '../../src/domain/recurrence.js';
import { recurrenceRoutes } from '../routes/recurrence.js';
import { CASE_ACTION_HANDLERS, onEvaluationChanged, runReconcileJob } from '../services/recurrence.js';
import { caseStartupFindings, checkCaseCommit, checkPolicyCommit, policyStartupFindings } from '../services/recurrence/policies.js';

/** The owner name RECUR registers under. */
export const RECUR_OWNER = 'RECUR';

const PREFIXES = Object.freeze([
  ['RC', 'Recurrence case'],
  ['RCE', 'Recurrence case entry'],
  ['RCP', 'Recurrence policy'],
  ['RCR', 'Recurrence policy revision'],
]);

/** The case-state codes, in the order of DATA's check table (DATA-CHECK-011). */
const ERROR_CODES = Object.freeze(['ROUTING_NOT_REQUIRED', 'ROUTING_REQUIRED', 'COMPLETION_EVIDENCE_REQUIRED', 'REQUIRED_ACTION_NOT_HELD']);

const CASE_HISTORY_ARRAYS = Object.freeze(['statusHistory', 'actionLog', 'routings', 'resolutions', 'adjustments', 'tierChanges']);

const CASE_ACTIONS = Object.freeze(['logAction', 'route', 'resolve', 'confirmLowerTier']);

/** Invariant 6 is DATA's append-only rule and 8 describes two runs, so neither has a startup entry. */
const CASE_INVARIANT_CODES = Object.freeze([1, 2, 3, 4, 5, 7].map((n) => `recurrence_inv_${n}`));

/**
 * A case as its reader receives it: the projected case plus the reader's
 * `allowedActions` (the same rule the actions run) and `policyRevision`, the
 * `thresholds`, `criticalOverride` and `lookbackDays` of the policy revision
 * the case records (null when absent), whatever the reader's policy
 * visibility. DATA applies it to action `data` and replays; RECUR's reads call it.
 */
// @spec RECUR-API-013, RECUR-API-027, RECUR-API-028
export function decorateCase(projected, { stored, actor, view }) {
  const revision = view.get('recurrencePolicies', stored.policyId)?.revisions?.find((r) => r.revisionNumber === stored.policyRevisionNumber);
  const policyRevision = revision ? { thresholds: revision.thresholds, criticalOverride: revision.criticalOverride, lookbackDays: revision.lookbackDays } : null;
  return { ...projected, allowedActions: allowedCaseActions(actor, stored), policyRevision };
}

/**
 * @param {ReturnType<typeof import('../registry.js').createRegistry>} platform
 */
// @spec RECUR-CASE-001, RECUR-CASE-002, RECUR-CASE-003, RECUR-CASE-004, RECUR-CASE-040, RECUR-INV-003, RECUR-INV-010
// @spec RECUR-POLICY-001, RECUR-POLICY-004, RECUR-POLICY-006, RECUR-POLICY-029, RECUR-POLICY-030, RECUR-INV-001, RECUR-INV-014
// @spec RECUR-ERR-011, RECUR-ERR-012, RECUR-ERR-013, RECUR-ERR-014, DATA-START-008, DATA-START-018
export function register(platform) {
  for (const [prefix, record] of PREFIXES) platform.prefix(prefix, { owner: RECUR_OWNER, record });

  const base = { owner: RECUR_OWNER, softDelete: false, restoreAction: null, appendOnly: false, reads: false };
  // @spec RECUR-CORE-018
  platform.collection('recurrenceCases', {
    ...base,
    schema: recurrenceCaseRecordSchema,
    idKind: 'RC',
    naturalKeys: ['identityKey'],
    appendOnlyArrays: [...CASE_HISTORY_ARRAYS],
    decorate: decorateCase,
  });
  platform.collection('recurrencePolicies', { ...base, schema: recurrencePolicyRecordSchema, idKind: 'RCP', appendOnlyArrays: ['revisions'] });

  platform.errorCodes(RECUR_OWNER, ERROR_CODES.map((code) => ({ code, status: 409 })));

  for (const code of ['recurrence_default_policy', 'recurrence_policy_revision']) {
    platform.validation({ code, owner: RECUR_OWNER, startupSeverity: 'blocking', check: (document) => policyStartupFindings(document, code) });
  }
  for (const code of CASE_INVARIANT_CODES) {
    platform.validation({ code, owner: RECUR_OWNER, startupSeverity: 'warning', check: (document) => caseStartupFindings(document, code) });
  }
  platform.commitCheck({ code: 'recurrence_invariants', owner: RECUR_OWNER, collection: 'recurrenceCases', check: checkCaseCommit });
  platform.commitCheck({ code: 'recurrence_policies', owner: RECUR_OWNER, collection: 'recurrencePolicies', check: checkPolicyCommit });

  // Resolved lazily through platform.use, so IAM may provide them after RECUR registers.
  const deps = {
    iam: { canSee: platform.use('iam.canSee'), scopeFilter: platform.use('iam.scopeFilter'), project: platform.use('iam.project') },
  };

  // @spec RECUR-JOB-001, RECUR-JOB-002, RECUR-JOB-003, RECUR-JOB-004, RECUR-JOB-005, RECUR-JOB-006, RECUR-JOB-018, RECUR-API-012, DATA-JOB-020, DATA-JOB-021
  platform.job({ name: 'recurrence.reconcile', owner: RECUR_OWNER, everyMs: 900_000, triggers: ['recurrencePolicies'], run: (ctx) => runReconcileJob(ctx, deps) });

  // Exactly four record actions, so no human reopen or requalify; DATA's action entry requires the
  // Idempotency-Key and checks baseVersion for each.
  // @spec RECUR-STATE-020, RECUR-API-008, RECUR-ERR-006, RECUR-ERR-018
  for (const name of CASE_ACTIONS) {
    platform.action({ collection: 'recurrenceCases', name, kind: 'record', schema: caseActionSchemas[name], handler: CASE_ACTION_HANDLERS[name] });
  }
  // @spec RECUR-API-025
  platform.use('iam.declarePermissions')(
    CASE_ACTIONS.map((name) => ({ action: `recurrenceCases.${name}`, capability: 'recurrence.act', responsibility: null })),
  );

  platform.routes(recurrenceRoutes, { public: false });

  // @spec RECUR-INLINE-001
  platform.provide('recur.onEvaluationChanged', (tx, before, after, cause) => onEvaluationChanged(tx, before, after, cause, deps));
}
