// The `recurrence.reconcile` job body (recurrence design, Server wrapper and
// triggers, item 2; the job result).

import { deriveOccurrences } from '../../../src/domain/recurrence.js';
import { recurrenceCaseInvariantFindings } from '../../../src/domain/schemas/recurrence.js';
import { IntegrityViolation } from '../../repo/errors.js';
import { activeRevision } from './kit.js';
import { policyBoundFindings } from './policies.js';
import { reconcileKey } from './reconcile.js';

// @spec RECUR-CASE-033
const policyChangeCause = (policy) => ({ kind: 'policy_change', policyId: policy.id, policyRevisionNumber: activeRevision(policy).revisionNumber });

/** The changed policies of a commit trigger, once each at their latest committed revision; null for a routine run. */
function triggeredPolicies(ctx) {
  const { trigger } = ctx;
  if (trigger?.kind !== 'commit') return null;
  const ids = [...new Set((trigger.changes ?? []).filter((ref) => ref.collection === 'recurrencePolicies').map((ref) => ref.id))];
  if (ids.length === 0) return null;
  return ids
    .map((id) => ctx.repo.get('recurrencePolicies', id))
    .filter(Boolean)
    .map((policy) => ({ policyId: policy.id, programCode: policy.programCode, revisionNumber: activeRevision(policy).revisionNumber }));
}

/** RECUR-INV-002: a case the key's reconciliation left unwritten still has to hold the invariants a record and its policies show. */
function checkStoredCase(tx, caseId) {
  const stored = caseId ? tx.get('recurrenceCases', caseId) : null;
  if (!stored) return;
  const [finding] = [
    ...recurrenceCaseInvariantFindings(stored).map(({ invariant, message }) => ({ code: invariant, message })),
    ...policyBoundFindings(stored, (id) => tx.get('recurrencePolicies', id)),
  ];
  if (finding) throw new IntegrityViolation({ invariant: finding.code, collection: 'recurrenceCases', id: caseId, message: finding.message });
}

/**
 * Derives every identity key from the committed snapshot (keys with
 * occurrences plus keys of existing cases), reconciles each in its own
 * transaction, and logs the run result before throwing for a non-empty
 * `errors[]`. A policy-commit trigger makes every key's cause `policy_change`
 * with the policy governing its program; a routine run uses `reconcile_job`
 * (recorded as drift), except for an existing case recorded under another
 * revision than the governing one, which takes `policy_change`.
 * @spec RECUR-JOB-007, RECUR-JOB-008, RECUR-JOB-009, RECUR-JOB-010, RECUR-JOB-011, RECUR-JOB-012, RECUR-JOB-013, RECUR-JOB-014, RECUR-JOB-015, RECUR-JOB-016, RECUR-JOB-017, RECUR-JOB-019, RECUR-JOB-020
 * @spec RECUR-INV-002, RECUR-INV-012, RECUR-POLICY-022, RECUR-POLICY-023, RECUR-POLICY-024, RECUR-POLICY-025, RECUR-POLICY-026
 * @param {object} ctx DATA's job context
 * @returns {Promise<object>} the run result
 */
export async function runReconcileJob(ctx, _deps) {
  const policies = triggeredPolicies(ctx);
  const runCause = policies ? 'policy_change' : 'reconcile_job';
  // @spec RECUR-CASE-033
  const routineCause = { kind: 'reconcile_job', jobRunId: ctx.runId };
  const policyCauseFor = policies
    ? (policy) => policyChangeCause(policy)
    : (policy, existing) =>
        existing && (existing.policyId !== policy.id || existing.policyRevisionNumber !== activeRevision(policy).revisionNumber) ? policyChangeCause(policy) : null;

  const derived = deriveOccurrences(ctx.repo.list('evaluations', { includeDeleted: true }));
  const keys = [...new Set([...derived.groups.keys(), ...ctx.repo.list('recurrenceCases', {}).map((c) => c.identityKey)])];

  const result = {
    runId: ctx.runId,
    startedAtIso: ctx.now,
    finishedAtIso: ctx.now,
    cause: runCause,
    policies: policies ?? [],
    keysScanned: keys.length,
    casesOpened: 0,
    casesChanged: 0,
    drift: [],
    unplaceable: derived.unplaceable,
    errors: [],
  };

  // Each key's transaction re-derives its program's group; while no key has
  // committed, the snapshot is the one derived per program here, so the
  // derivation is shared (the seed runs this job every simulated 15 minutes).
  const programCache = { storeRev: ctx.repo.storeRev(), byProgram: new Map() };
  const programEvaluationsFor = (programCode) => {
    if (ctx.repo.storeRev() !== programCache.storeRev) return null;
    if (!programCache.byProgram.has(programCode)) {
      const evaluations = ctx.repo.list('evaluations', { programCode, includeDeleted: true });
      programCache.byProgram.set(programCode, { evaluations, derived: deriveOccurrences(evaluations) });
    }
    return programCache.byProgram.get(programCode);
  };

  for (const identityKey of keys) {
    try {
      const { value } = await ctx.transact(async (tx) => {
        // The run's last transaction start stands in for its finish time: ctx carries no clock.
        result.finishedAtIso = tx.now;
        const programEvaluations = programEvaluationsFor(identityKey.split('|')[0]);
        const outcome = await reconcileKey(tx, identityKey, routineCause, { drift: true, policyCauseFor, programEvaluations });
        if (!outcome.written) checkStoredCase(tx, outcome.caseId);
        return outcome;
      });
      if (!value.written) continue;
      if (value.created) result.casesOpened += 1;
      else result.casesChanged += 1;
      if (value.cause.kind === 'reconcile_job') result.drift.push({ caseId: value.caseId, identityKey, events: value.events });
    } catch (error) {
      result.errors.push({ identityKey, code: typeof error?.code === 'string' ? error.code : 'INTERNAL', message: String(error?.message || error) });
    }
  }

  if (result.drift.length > 0) {
    ctx.warn('recurrence_drift', `Reconciliation changed recurrence cases that inline reconciliation had not: ${result.drift.map((d) => d.caseId).join(', ')}.`);
  }
  if (result.unplaceable.length > 0) {
    const ids = [...new Set(result.unplaceable.map((u) => u.evaluationId))];
    ctx.warn('recurrence_unplaceable', `Counted evaluations that cannot be placed in a recurrence group: ${ids.join(', ')}.`);
  }
  ctx.log('result', result);
  if (result.errors.length > 0) {
    throw new Error(`Recurrence reconciliation failed for ${result.errors.length} key(s): ${result.errors.map((e) => e.identityKey).join(', ')}.`);
  }
  return result;
}
