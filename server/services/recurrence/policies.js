// RECUR's policy insert and the policy and case checks (recurrence design:
// Policy record > Fail loud, Invariants; Interfaces with Other Components >
// Code modules and Registration > Commit checks and Validation).
//
// - insertDefaultPolicy: the organization default policy the seed inserts.
// - policyStartupFindings / caseStartupFindings: the validation severity
//   table entries `recurrence_default_policy`, `recurrence_policy_revision`
//   (blocking) and `recurrence_inv_<n>` (warning) over a stored document.
// - checkCaseCommit / checkPolicyCommit: the commit checks on
//   `recurrenceCases` and `recurrencePolicies`.
// Test data only: no record and no PHI here.

import { identityKeyFor, isActiveCase, removalReasonFor, requiredActionFor } from '../../../src/domain/recurrence.js';
import { policyRevisionSchema, recurrenceCaseInvariantFindings } from '../../../src/domain/schemas/recurrence.js';
import { countedVersion } from '../../../src/domain/workflow.js';
import { normalizeMultilineText, validate } from '../../../src/domain/schemas/validate.js';

/** The organization default's revision values (Policy record). */
const DEFAULT_REVISION_VALUES = Object.freeze({
  thresholds: Object.freeze({ targeted_coaching: 2, formal_retraining: 3, escalation_corrective: 4 }),
  criticalOverride: Object.freeze({ severity: 'critical', minCount: 2, tierKey: 'immediate_leadership' }),
  lookbackDays: null,
});

/**
 * Inserts the organization default policy with revision 1 and appends
 * `recurrence_policy.created`; returns the provisional record.
 * @param {object} tx
 * @param {{ createdByUserId?: string | null, reason: string }} options
 */
// @spec RECUR-POLICY-028, RECUR-POLICY-002, RECUR-POLICY-004, RECUR-POLICY-005, RECUR-AUDIT-021, RECUR-API-023
export async function insertDefaultPolicy(tx, { createdByUserId = null, reason }) {
  const record = {
    id: tx.allocateId('RCP'),
    programCode: null,
    revisions: [
      {
        id: tx.allocateId('RCR'),
        revisionNumber: 1,
        thresholds: { ...DEFAULT_REVISION_VALUES.thresholds },
        criticalOverride: { ...DEFAULT_REVISION_VALUES.criticalOverride },
        lookbackDays: DEFAULT_REVISION_VALUES.lookbackDays,
        reason: normalizeMultilineText(String(reason ?? '')),
        createdAtIso: tx.now,
        createdByUserId,
      },
    ],
  };
  const stored = tx.insert('recurrencePolicies', record);
  await tx.appendAudit({
    action: 'recurrence_policy.created',
    entityType: 'recurrence_policy',
    entityId: record.id,
    programCode: null,
    details: { revisionNumber: 1 },
  });
  return stored;
}

const revisionValid = (revision) => validate(policyRevisionSchema, revision).ok;

/** One finding per revision of `policy` that fails `policyRevisionSchema`. */
function invalidRevisionFindings(policy, label) {
  return (policy.revisions ?? [])
    .filter((revision) => !revisionValid(revision))
    .map((revision) => ({
      message: `${label} revision ${revision?.revisionNumber} fails recurrence policy validation.`,
      collection: 'recurrencePolicies',
      id: policy.id,
    }));
}

/**
 * Startup findings of `recurrence_default_policy` (not exactly one
 * organization default, or one of its revisions invalid) or
 * `recurrence_policy_revision` (a program code held by more than one policy,
 * or an invalid program policy revision).
 */
// @spec RECUR-POLICY-003, RECUR-POLICY-018, RECUR-POLICY-019, RECUR-POLICY-030, DATA-START-008, DATA-START-018
export function policyStartupFindings(document, code) {
  const policies = document?.recurrencePolicies ?? [];
  if (code === 'recurrence_policy_revision') {
    const programPolicies = policies.filter((p) => p.programCode !== null);
    // Two policies for one program: resolution could not tell which governs (RECUR-POLICY-003).
    const duplicates = [...Map.groupBy(programPolicies, (p) => p.programCode).values()]
      .filter((group) => group.length > 1)
      .flatMap((group) =>
        group.map((p) => ({
          message: `The store holds ${group.length} recurrence policies for program ${p.programCode}; it needs at most one.`,
          collection: 'recurrencePolicies',
          id: p.id,
        })),
      );
    return [...duplicates, ...programPolicies.flatMap((p) => invalidRevisionFindings(p, `The ${p.programCode} recurrence policy`))];
  }
  const defaults = policies.filter((p) => p.programCode === null);
  if (defaults.length !== 1) {
    return [{ message: `The store holds ${defaults.length} organization default recurrence policies; it needs exactly one.`, collection: 'recurrencePolicies', id: null }];
  }
  return invalidRevisionFindings(defaults[0], 'The organization default recurrence policy');
}

/**
 * The message of invariant 2's counted-evaluation rule for one case, or null
 * when every representative and duplicate is a counted evaluation whose
 * counted version carries the case's flag for its program and Care Navigator.
 * @param {object} caseRecord
 * @param {(id: string) => object | null} evaluationById
 */
function countedEvaluationProblem(caseRecord, evaluationById) {
  const key = identityKeyFor(caseRecord.programCode, caseRecord.careNavigatorId, caseRecord.flagCode);
  for (const occurrence of caseRecord.occurrences ?? []) {
    for (const id of [occurrence.evaluationId, ...(occurrence.duplicateEvaluationIds ?? [])]) {
      const evaluation = evaluationById(id);
      if (key === null || removalReasonFor(evaluation, key) !== null || countedVersion(evaluation).programCode !== caseRecord.programCode) {
        return `Recurrence case ${caseRecord.id} names ${id}, which is not a counted evaluation carrying its flag for its program and Care Navigator.`;
      }
    }
  }
  return null;
}

/** Startup findings of one `recurrence_inv_<n>` over every stored case. */
// @spec RECUR-INV-014
export function caseStartupFindings(document, code) {
  const cases = document?.recurrenceCases ?? [];
  const finding = (caseRecord, message) => ({ message, collection: 'recurrenceCases', id: caseRecord.id });
  if (code === 'recurrence_inv_1') {
    const byKey = Map.groupBy(cases, (c) => c.identityKey);
    return [...byKey.values()]
      .filter((group) => group.length > 1)
      .flatMap((group) => group.map((c) => finding(c, `Recurrence case ${c.id} shares its identity key with ${group.length - 1} other case(s).`)));
  }
  const evaluations = new Map((document?.evaluations ?? []).map((e) => [e.id, e]));
  const policies = new Map((document?.recurrencePolicies ?? []).map((p) => [p.id, p]));
  const findings = [];
  for (const caseRecord of cases) {
    const own = recurrenceCaseInvariantFindings(caseRecord).filter((f) => f.invariant === code);
    for (const f of own) findings.push(finding(caseRecord, f.message));
    if (own.length === 0) {
      for (const f of policyBoundFindings(caseRecord, (id) => policies.get(id) ?? null)) if (f.code === code) findings.push(finding(caseRecord, f.message));
    }
    if (code === 'recurrence_inv_2') {
      const problem = countedEvaluationProblem(caseRecord, (id) => evaluations.get(id) ?? null);
      if (problem) findings.push(finding(caseRecord, problem));
    }
  }
  return findings;
}

/**
 * The invariants a case can break only against the policy revisions it names:
 * 3's "a case whose set yields no tier is resting" under the revision of its
 * `policyId` and `policyRevisionNumber`, and 7's "`windowStartDate` is null on
 * a case whose episode started without a lookback" under the revision named by
 * the current episode's `reset` tier entry. A revision the store does not hold
 * is not judged here.
 * @param {object} caseRecord
 * @param {(id: string) => object | null} policyById
 * @returns {{ code: string, message: string }[]}
 */
export function policyBoundFindings(caseRecord, policyById) {
  const revisionOf = (policyId, revisionNumber) =>
    policyById(policyId)?.revisions?.find((r) => r.revisionNumber === revisionNumber) ?? null;
  const findings = [];
  const current = revisionOf(caseRecord.policyId, caseRecord.policyRevisionNumber);
  if (current && isActiveCase(caseRecord.status) && requiredActionFor(caseRecord.count, caseRecord.severity, current) === null) {
    findings.push({ code: 'recurrence_inv_3', message: `Recurrence case ${caseRecord.id} is ${caseRecord.status} although its set yields no tier.` });
  }
  const reset = (caseRecord.tierChanges ?? []).findLast((e) => e.direction === 'reset' && e.episode === caseRecord.episode);
  const start = reset ? revisionOf(reset.policyId, reset.policyRevisionNumber) : null;
  if (start && (start.lookbackDays ?? null) === null && caseRecord.windowStartDate !== null) {
    findings.push({ code: 'recurrence_inv_7', message: `Recurrence case ${caseRecord.id} has a windowStartDate although its episode started without a lookback.` });
  }
  return findings;
}

/**
 * Commit check on `recurrenceCases`: the per-record invariants, then
 * invariant 2's counted-evaluation rule against the transaction's evaluations,
 * then the policy-bound readings of invariants 3 and 7.
 */
// @spec RECUR-INV-001, RECUR-INV-005, RECUR-INV-006, RECUR-INV-009, RECUR-INV-011, RECUR-INV-013
export function checkCaseCommit(before, after, view) {
  const findings = recurrenceCaseInvariantFindings(after).map(({ invariant, message }) => ({ code: invariant, message }));
  if (findings.length > 0) return findings;
  const problem = countedEvaluationProblem(after, (id) => view.get('evaluations', id));
  if (problem) return [{ code: 'recurrence_inv_2', message: problem }];
  return policyBoundFindings(after, (id) => view.get('recurrencePolicies', id));
}

/**
 * Commit check on `recurrencePolicies`: a second policy for one `programCode`
 * (null included) is `recurrence_policy_unique`; a revision failing
 * `policyRevisionSchema` is `recurrence_policy`.
 */
// @spec RECUR-POLICY-003, RECUR-POLICY-029, RECUR-POLICY-007, RECUR-POLICY-010, RECUR-POLICY-014, RECUR-POLICY-015
export function checkPolicyCommit(before, after, view) {
  if (view.list('recurrencePolicies', {}).some((p) => p.id !== after.id && p.programCode === after.programCode)) {
    return [{ code: 'recurrence_policy_unique', message: `Another recurrence policy already exists for program ${after.programCode ?? 'default'}.` }];
  }
  if (!after.revisions.every(revisionValid)) {
    return [{ code: 'recurrence_policy', message: `Recurrence policy ${after.id} holds a revision that fails validation.` }];
  }
  return [];
}
