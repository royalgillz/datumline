// RECUR's zod schemas (recurrence design, Policy record, Recurrence Case
// Record, Invariants, Human Actions and API; Code modules), checked through
// DATA's `validate(schema, value)` wrapper. Every object schema is strict.
//
// - `policyRevisionSchema`: one policy revision with its value rules.
// - `recurrencePolicyRecordSchema`: the `recurrencePolicies` record; its
//   revisions are checked for keys and `RCR-<ULID>` IDs only, so the value
//   rules reach the `recurrence_policy` commit check.
// - `recurrenceCaseRecordSchema`: the `recurrenceCases` record shape only
//   (never soft-deleted, no due date, no SLA attempts).
// - `recurrenceCaseInvariantFindings(caseRecord)`: the per-record invariants
//   2 (count and order), 3, 4, 5 and 7 as `recurrence_inv_<n>` findings, kept
//   out of the record schema because DATA reports schema failures as `schema`.
// - `caseActionSchemas`: the strict request bodies of the four case actions;
//   presence and length of `note` and `reason` are business validation.
// @spec RECUR-POLICY-004, RECUR-POLICY-005, RECUR-CASE-001, RECUR-CASE-002, RECUR-CASE-003, RECUR-CASE-004, RECUR-CASE-040
import { z } from 'zod';

import { ACTION_LOG_TYPES, CASE_STATUSES, REMOVAL_REASONS, TIER_CHANGE_DIRECTIONS, TIER_KEYS, compareOccurrences, isActiveCase, isRoutingTier, tierRank } from '../recurrence.js';
import { ROLE_KEYS } from '../capabilities.js';
import { evaluationId, isoInstant, nullableUserId, prefixedId, programCode, recordSchema } from './envelope.js';
import { isCalendarDate } from './sla.js';
import { multilineText } from './validate.js';

const tierKey = z.enum(TIER_KEYS);
const severityKey = z.enum(['critical', 'high', 'medium']);
const flagKind = z.enum(['red_flag', 'critical_failure']);
const statusKey = z.enum(CASE_STATUSES);
const positiveInt = z.number().int().min(1);
const countInt = z.number().int().min(0);
const entryId = prefixedId('RCE');
const policyId = prefixedId('RCP');
const calendarDate = z.string().refine(isCalendarDate, { error: 'Must be a date in the form YYYY-MM-DD.' });

// ---------------------------------------------------------------------------
// Policy

const thresholdsSchema = z
  .strictObject({ targeted_coaching: z.number().int().min(2), formal_retraining: z.number().int(), escalation_corrective: z.number().int() })
  .refine((t) => t.targeted_coaching < t.formal_retraining && t.formal_retraining < t.escalation_corrective, {
    error: 'Thresholds must rise strictly by tier rank.',
  });

const revisionShape = {
  id: prefixedId('RCR'),
  revisionNumber: positiveInt,
  createdAtIso: isoInstant,
  createdByUserId: nullableUserId,
};

/**
 * A recurrence policy revision with its value rules (Policy record, Validation of a revision).
 * @spec RECUR-POLICY-005, RECUR-POLICY-007, RECUR-POLICY-008, RECUR-POLICY-009, RECUR-POLICY-010, RECUR-POLICY-011, RECUR-POLICY-012, RECUR-POLICY-013, RECUR-POLICY-014, RECUR-POLICY-015
 */
export const policyRevisionSchema = z.strictObject({
  ...revisionShape,
  thresholds: thresholdsSchema,
  criticalOverride: z.strictObject({ severity: severityKey, minCount: z.number().int().min(2), tierKey }),
  lookbackDays: z.number().int().min(1).max(3650).nullable(),
  reason: multilineText({ min: 10, max: 4000 }),
});

/** A revision as the policy record schema checks it: keys and ID only. */
const storedRevisionSchema = z.strictObject({
  ...revisionShape,
  thresholds: z.unknown(),
  criticalOverride: z.unknown(),
  lookbackDays: z.unknown(),
  reason: z.unknown(),
});

/** @spec RECUR-POLICY-001, RECUR-POLICY-002, RECUR-POLICY-004, RECUR-POLICY-006 */
export const recurrencePolicyRecordSchema = recordSchema(
  { programCode: programCode.nullable(), revisions: z.array(storedRevisionSchema).min(1) },
  { id: policyId },
);

// ---------------------------------------------------------------------------
// Case

const causeSchema = z.strictObject({
  kind: z.enum(['evaluation_action', 'reconcile_job', 'policy_change']),
  evaluationId: evaluationId.optional(),
  evaluationAction: z.string().min(1).optional(),
  actorUserId: nullableUserId.optional(),
  jobRunId: z.string().min(1).optional(),
  policyId: policyId.optional(),
  policyRevisionNumber: positiveInt.optional(),
});

const occurrenceSchema = z.strictObject({
  evaluationId,
  duplicateEvaluationIds: z.array(evaluationId),
  encounterAtIso: isoInstant,
  encounterLocalDate: calendarDate,
  severitySnapshot: severityKey,
  flagKind,
  flagNameSnapshot: z.string().nullable(),
});

const statusHistoryEntry = z.strictObject({
  id: entryId,
  fromStatus: statusKey.nullable(),
  toStatus: statusKey,
  atIso: isoInstant,
  byUserId: nullableUserId,
  cause: causeSchema.nullable(),
  episode: positiveInt,
});

const actionLogEntry = z.strictObject({
  id: entryId,
  type: z.enum(ACTION_LOG_TYPES),
  note: z.string(),
  byUserId: nullableUserId,
  byRole: z.enum(ROLE_KEYS).nullable(),
  atIso: isoInstant,
  episode: positiveInt,
});

const routingEntry = z.strictObject({
  id: entryId,
  routedAtIso: isoInstant,
  routedByUserId: nullableUserId,
  toRoles: z.array(z.enum(ROLE_KEYS)),
  tierKey,
  note: z.string().nullable(),
  episode: positiveInt,
});

const resolutionEntry = z.strictObject({
  id: entryId,
  resolvedAtIso: isoInstant,
  resolvedByUserId: nullableUserId,
  note: z.string(),
  countAtResolution: countInt,
  evaluationIdsAtResolution: z.array(evaluationId),
  tierKey,
  episode: positiveInt,
});

const adjustmentEntry = z.strictObject({
  id: entryId,
  atIso: isoInstant,
  previousCount: countInt,
  newCount: countInt,
  previousRequiredActionKey: tierKey.nullable(),
  removedOccurrences: z.array(
    z.strictObject({
      evaluationId,
      reason: z.enum(REMOVAL_REASONS),
    }),
  ),
  cause: causeSchema,
  policyId,
  policyRevisionNumber: positiveInt,
  episode: positiveInt,
});

const tierChangeEntry = z.strictObject({
  id: entryId,
  atIso: isoInstant,
  fromKey: tierKey.nullable(),
  toKey: tierKey,
  direction: z.enum(TIER_CHANGE_DIRECTIONS),
  count: countInt,
  byUserId: nullableUserId,
  reason: z.string().nullable(),
  cause: causeSchema.nullable(),
  policyId,
  policyRevisionNumber: positiveInt,
  episode: positiveInt,
});

/**
 * The stored recurrence case: shape only, no invariant refinements.
 * @spec RECUR-CASE-001, RECUR-CASE-002, RECUR-CASE-003, RECUR-CASE-004, RECUR-CASE-040
 */
export const recurrenceCaseRecordSchema = recordSchema(
  {
    identityKey: z.string().min(1),
    programCode,
    careNavigatorId: prefixedId('CN'),
    flagCode: z.string().min(1),
    flagKind,
    flagNameSnapshot: z.string().nullable(),
    severity: severityKey,
    occurrences: z.array(occurrenceSchema),
    count: countInt,
    computedActionKey: tierKey.nullable(),
    requiredActionKey: tierKey,
    requiredActionSetAtIso: isoInstant,
    policyId,
    policyRevisionNumber: positiveInt,
    windowStartDate: calendarDate.nullable(),
    status: statusKey,
    episode: positiveInt,
    createdCause: causeSchema,
    statusHistory: z.array(statusHistoryEntry),
    actionLog: z.array(actionLogEntry),
    routings: z.array(routingEntry),
    resolutions: z.array(resolutionEntry),
    adjustments: z.array(adjustmentEntry),
    tierChanges: z.array(tierChangeEntry),
  },
  { id: prefixedId('RC') },
);

/**
 * The per-record case invariants 2 (count and order), 3, 4, 5 and 7 of the
 * recurrence design, as `{ invariant: 'recurrence_inv_<n>', message }`
 * findings; `[]` when all hold. Invariant 5 is read from the record: every
 * routing was made on a routing tier, a routed case has a routing in its
 * current episode, and a resolution on a routing tier has a routing in its
 * episode. (A routed case lowered to a non-routing tier stays routed.)
 * @spec RECUR-INV-004, RECUR-INV-006, RECUR-INV-007, RECUR-INV-008, RECUR-INV-009, RECUR-INV-011, RECUR-INV-013
 * @returns {{ invariant: string, message: string }[]}
 */
export function recurrenceCaseInvariantFindings(caseRecord) {
  const findings = [];
  const add = (n, message) => findings.push({ invariant: `recurrence_inv_${n}`, message });
  const occurrences = caseRecord?.occurrences ?? [];
  const routings = caseRecord?.routings ?? [];
  const active = isActiveCase(caseRecord?.status);

  if (caseRecord?.count !== occurrences.length) add(2, `Recurrence case ${caseRecord?.id} has count ${caseRecord?.count} but ${occurrences.length} occurrences.`);
  if (occurrences.some((o, i) => i > 0 && compareOccurrences(occurrences[i - 1], o) > 0)) {
    add(2, `Recurrence case ${caseRecord?.id} holds its occurrences out of occurrence order.`);
  }
  if (active && caseRecord.computedActionKey == null) add(3, `Active recurrence case ${caseRecord.id} has no computed tier.`);
  if (active && tierRank(caseRecord.requiredActionKey) < tierRank(caseRecord.computedActionKey)) {
    add(4, `Active recurrence case ${caseRecord.id} requires a tier ranked below its computed tier.`);
  }
  const routedIn = (episode) => routings.some((r) => r.episode === episode);
  if (
    routings.some((r) => !isRoutingTier(r.tierKey)) ||
    (caseRecord?.status === 'routed' && !routedIn(caseRecord.episode)) ||
    (caseRecord?.resolutions ?? []).some((r) => isRoutingTier(r.tierKey) && !routedIn(r.episode))
  ) {
    add(5, `Recurrence case ${caseRecord?.id} was routed or resolved in breach of the routing rule.`);
  }
  if (!active && caseRecord?.windowStartDate != null) add(7, `Resting recurrence case ${caseRecord?.id} has a window start date.`);
  return findings;
}

// ---------------------------------------------------------------------------
// Case action bodies

const baseVersion = positiveInt;

/**
 * The strict request bodies of the case actions, keyed by action name.
 * @spec RECUR-API-004, RECUR-API-005, RECUR-API-006, RECUR-API-007, RECUR-API-019, RECUR-ERR-002, RECUR-API-008
 */
export const caseActionSchemas = Object.freeze({
  logAction: z.strictObject({ baseVersion, note: z.string().optional() }),
  route: z.strictObject({ baseVersion, note: z.string().optional() }),
  resolve: z.strictObject({ baseVersion, note: z.string().optional() }),
  confirmLowerTier: z.strictObject({ baseVersion, reason: z.string().optional() }),
});
