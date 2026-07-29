// Recurrence policy commits for the policy-change tests of sub-slice 2f
// (area A8): tests/api/recurrence/policy-change-job.test.js and
// policy-recompute-effects.test.js.
//
// The recurrence policy editor is deferred (RECUR-POLICY-027,
// RECUR-AUDIT-023), and no slice-2 API writes a policy, so a test commits a
// policy the way the editor will: one system transaction through
// `server.repo.transact` that inserts a program policy record or appends a
// revision to an existing one (recurrence design, Policy record: revisions
// are append-only and the last one is active). The commit passes RECUR's own
// commit checks (RECUR-POLICY-029), so every revision written here is valid.
//
// Each function resolves to
//   { policyId, programCode, revisionNumber, version, revision, changes }
// where `changes` are the commit's `recurrencePolicies` refs
// `{ collection, id, version }` (data-platform design, Repository interface:
// `repo.transact` resolves to `{ value, commit }`, `commit.changes`), the
// refs DATA's runner gathers into `ctx.trigger.changes` for a commit trigger
// (DATA-JOB-035). With scheduling off the runner attaches no commit listener,
// so a test runs the job itself with
//   runner.run('recurrence.reconcile', { kind: 'commit', changes })
// through runPolicyCommits, which concatenates the refs of every commit it is
// given, as one run gathering several commits would.
//
// The job result (RECUR-JOB-015) is read from the run's `ctx.log` line, as
// recur-job-helpers.js reads it: the `details` of the info line whose
// message starts with "Job recurrence.reconcile run", or `details.result`.
//
// `server` is a startRecurServer handle (recur-case-states.js or
// recur-job-helpers.js): it exposes `repo`, `runner`, `clock` and `logs`.
//
// Test data only.
// @spec DATA-SEAM-001, DATA-SEAM-002, DATA-SEAM-003

import { EVAL_ACCOUNTS } from './eval-test-server.js';

/** The job name RECUR registers (RECUR-JOB-001). */
export const RECUR_JOB = 'recurrence.reconcile';

/** The transaction options of a policy commit: the system actor, as the seed's insertDefaultPolicy uses. */
export const POLICY_TX = Object.freeze({ source: 'system', actor: Object.freeze({ system: true, jobName: null }), requestId: null });

/** The default policy values of the recurrence design (Policy record; RECUR-POLICY-028). */
export const DEFAULT_THRESHOLDS = Object.freeze({ targeted_coaching: 2, formal_retraining: 3, escalation_corrective: 4 });
export const DEFAULT_CRITICAL_OVERRIDE = Object.freeze({ severity: 'critical', minCount: 2, tierKey: 'immediate_leadership' });

/** The author recorded on every revision these helpers write: the Administrator test account. */
export const POLICY_AUTHOR_ID = EVAL_ACCOUNTS.admin.id;

/** The reason stored on a revision when a test gives none (at least 10 characters). */
export const POLICY_CHANGE_REASON = 'Thresholds tuned for the pilot after the calibration review.';

/** Thresholds as a full object from the three tier values in rank order. */
export function thresholds(targetedCoaching, formalRetraining, escalationCorrective) {
  return { targeted_coaching: targetedCoaching, formal_retraining: formalRetraining, escalation_corrective: escalationCorrective };
}

function revisionBody(tx, revisionNumber, { thresholds: limits, criticalOverride, lookbackDays, reason, createdByUserId }) {
  return {
    id: tx.allocateId('RCR'),
    revisionNumber,
    thresholds: { ...DEFAULT_THRESHOLDS, ...(limits ?? {}) },
    criticalOverride: { ...DEFAULT_CRITICAL_OVERRIDE, ...(criticalOverride ?? {}) },
    lookbackDays: lookbackDays ?? null,
    reason: reason ?? POLICY_CHANGE_REASON,
    createdAtIso: tx.now,
    createdByUserId: createdByUserId ?? POLICY_AUTHOR_ID,
  };
}

/** The `recurrencePolicies` refs of a commit, as `{ collection, id, version }`. */
export function policyRefs(commit) {
  return (commit?.changes ?? [])
    .filter((change) => change.collection === 'recurrencePolicies')
    .map(({ collection, id, version }) => ({ collection, id, version }));
}

function committed(server, policyId, commit) {
  const stored = server.repo.get('recurrencePolicies', policyId);
  if (!stored) throw new Error(`The policy commit left no recurrence policy ${policyId}.`);
  const changes = policyRefs(commit);
  if (changes.length === 0) throw new Error(`The policy commit of ${policyId} changed no recurrencePolicies record.`);
  const revision = stored.revisions[stored.revisions.length - 1];
  return {
    policyId,
    programCode: stored.programCode,
    revisionNumber: revision.revisionNumber,
    version: stored.version,
    revision,
    changes,
  };
}

/**
 * Inserts a program recurrence policy with revision 1.
 * @param {object} server
 * @param {{ programCode: string, thresholds?: object, criticalOverride?: object, lookbackDays?: number | null, reason?: string, createdByUserId?: string }} opts
 *   thresholds and criticalOverride merge over the default values
 */
export async function commitProgramPolicy(server, { programCode, ...fields } = {}) {
  if (typeof programCode !== 'string' || programCode.length === 0) {
    throw new Error('commitProgramPolicy needs a programCode; the organization default already exists.');
  }
  const { value, commit } = await server.repo.transact((tx) => {
    if (tx.list('recurrencePolicies', {}).some((p) => p.programCode === programCode)) {
      throw new Error(`A recurrence policy for ${programCode} already exists; append a revision instead.`);
    }
    const id = tx.allocateId('RCP');
    tx.insert('recurrencePolicies', { id, programCode, revisions: [revisionBody(tx, 1, fields)] });
    return { policyId: id };
  }, POLICY_TX);
  return committed(server, value.policyId, commit);
}

/**
 * Appends a revision to an existing recurrence policy: the one named by
 * `policyId`, otherwise the one whose `programCode` equals `programCode`
 * (null, the default, names the organization default).
 * @param {object} server
 * @param {{ policyId?: string, programCode?: string | null, thresholds?: object, criticalOverride?: object, lookbackDays?: number | null, reason?: string, createdByUserId?: string }} [opts]
 */
export async function appendPolicyRevision(server, { policyId, programCode = null, ...fields } = {}) {
  const { value, commit } = await server.repo.transact(async (tx) => {
    const policy = policyId
      ? tx.get('recurrencePolicies', policyId)
      : tx.list('recurrencePolicies', {}).find((p) => p.programCode === programCode);
    if (!policy) throw new Error(`No recurrence policy ${policyId ?? `for programCode ${programCode}`} to revise.`);
    const next = structuredClone(policy);
    next.revisions.push(revisionBody(tx, policy.revisions.length + 1, fields));
    await tx.update('recurrencePolicies', policy.id, next, { baseVersion: policy.version });
    return { policyId: policy.id };
  }, POLICY_TX);
  return committed(server, value.policyId, commit);
}

/**
 * Moves the organization default policy record to `programCode` at runtime,
 * so that no default remains and every other program has no policy to
 * resolve. No transaction removes a keyed record (data-platform design,
 * Keys and references), so this store edit is how a test takes the default
 * away from a running server; startup validation (RECUR-POLICY-018) would
 * refuse a store file without one.
 */
export async function displaceDefaultPolicy(server, programCode) {
  const { value, commit } = await server.repo.transact(async (tx) => {
    const policy = tx.list('recurrencePolicies', {}).find((p) => p.programCode === null);
    if (!policy) throw new Error('No organization default recurrence policy to displace.');
    await tx.update('recurrencePolicies', policy.id, { ...structuredClone(policy), programCode }, { baseVersion: policy.version });
    return { policyId: policy.id };
  }, POLICY_TX);
  return committed(server, value.policyId, commit);
}

/** The `cause` a key reconciled under a policy commit records (RECUR-CASE-033, RECUR-JOB-011). */
export function policyChangeCause(policyCommit) {
  return { kind: 'policy_change', policyId: policyCommit.policyId, policyRevisionNumber: policyCommit.revisionNumber };
}

/** A commit trigger gathering the refs of every given policy commit. */
export function commitTrigger(...policyCommits) {
  return { kind: 'commit', changes: policyCommits.flatMap((c) => c.changes) };
}

/** Runs `recurrence.reconcile` through the runner with the given trigger; resolves to the run record. */
export function runReconcile(server, trigger = { kind: 'manual' }) {
  return server.runner.run(RECUR_JOB, trigger);
}

/** Runs `recurrence.reconcile` as one run triggered by the given policy commits; resolves to the run record. */
export function runPolicyCommits(server, ...policyCommits) {
  return runReconcile(server, commitTrigger(...policyCommits));
}

function resultOf(line) {
  const details = line.details;
  if (details && typeof details === 'object' && 'keysScanned' in details) return details;
  if (details?.result && typeof details.result === 'object' && 'keysScanned' in details.result) return details.result;
  return null;
}

/** The job results written through ctx.log, in run order: [{ runId, result }]. */
export function reconcileResults(server) {
  return server.logs
    .filter((line) => line.level === 'info' && typeof line.runId === 'string' && String(line.message).startsWith(`Job ${RECUR_JOB} run`))
    .map((line) => ({ runId: line.runId, result: resultOf(line) }))
    .filter((entry) => entry.result !== null);
}

/** The last job result written through ctx.log; throws when no run logged one. */
export function lastReconcileResult(server) {
  const last = reconcileResults(server).at(-1);
  if (!last) throw new Error(`No ${RECUR_JOB} result was logged.`);
  return last.result;
}

/** The audit events naming `entityId` appended after the first `auditCountBefore` events. */
export function auditEventsSince(server, auditCountBefore, entityId) {
  return server.repo
    .list('auditEvents', {})
    .slice(auditCountBefore)
    .filter((event) => event.entityId === entityId);
}
