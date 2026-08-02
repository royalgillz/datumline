// RECUR's shared domain module (recurrence design, Reconciliation, Pure core;
// data-platform design, Module Map, slice 2):
// - the tier table `RECURRENCE_TIERS` with `tierRank` and `isRoutingTier`;
// - `requiredActionFor(count, severity, policyRevision)`;
// - `identityKeyFor`, `deriveOccurrences` and `removalReasonFor`, built on
//   EVAL's `countedVersion` and `callIdentityKey`;
// - `reconcileCase`, the per-key reconciliation rules 1 to 4;
// - `isActiveCase`, `routedInCurrentEpisode`, `canSeeRecurrenceCase`,
//   `allowedCaseActions`, and the shared refusal rule `caseActionRefusal`
//   with `evidenceCutoffIso` that the case action handlers apply.
//
// Pure module: no clock, storage, randomness or user context. `nowIso`,
// `cause` and new IDs (through the `newId` callback) are arguments, and no
// input is ever modified.
// @spec RECUR-CORE-004
import { capabilitiesFor, holdsCapability } from './capabilities.js';
import { callIdentityKey, countedVersion } from './workflow.js';

// ---------------------------------------------------------------------------
// Tiers

/**
 * The four required-action tiers in rank order (recurrence design, Tiers).
 * @spec RECUR-TIER-001, RECUR-TIER-002, RECUR-CORE-003
 */
export const RECURRENCE_TIERS = Object.freeze(
  [
    { key: 'targeted_coaching', rank: 1, routingRequired: false },
    { key: 'formal_retraining', rank: 2, routingRequired: true },
    { key: 'escalation_corrective', rank: 3, routingRequired: true },
    { key: 'immediate_leadership', rank: 4, routingRequired: true },
  ].map((tier) => Object.freeze(tier)),
);

/** The tier keys in rank order. */
export const TIER_KEYS = Object.freeze(RECURRENCE_TIERS.map((tier) => tier.key));

/** The required-action keys (`requiredActionKey`): the tier keys in rank order. */
// @spec RECUR-UI-023
export const REQUIRED_ACTIONS = TIER_KEYS;

/** Case status keys (recurrence design, Concepts). */
export const CASE_STATUSES = Object.freeze(['open', 'action_logged', 'routed', 'resolved', 'adjusted_below_threshold']);

/** Case history key lists (recurrence design, Case record): `actionLog[].type`, `tierChanges[].direction`, `removedOccurrences[].reason`. */
// @spec UI-DS-LABEL-010
export const ACTION_LOG_TYPES = Object.freeze(['action', 'completion_evidence', 'system']);
export const TIER_CHANGE_DIRECTIONS = Object.freeze(['up', 'held', 'reset', 'down_confirmed']);
export const REMOVAL_REASONS = Object.freeze(['no_longer_counted', 'flag_removed', 'care_navigator_changed', 'outside_lookback', 'merged_as_duplicate']);

const ACTIVE_STATUSES = new Set(['open', 'action_logged', 'routed']);

/**
 * Rank 1 to 4 of a tier key; 0 for null or an unknown key, so a comparison
 * with a null computed tier works.
 * @spec RECUR-CORE-003
 */
export function tierRank(key) {
  return RECURRENCE_TIERS.find((tier) => tier.key === key)?.rank ?? 0;
}

/** @spec RECUR-TIER-002, RECUR-CORE-003 */
export function isRoutingTier(key) {
  return RECURRENCE_TIERS.find((tier) => tier.key === key)?.routingRequired === true;
}

/** The higher-rank of two tier keys (either may be null). */
function higherTier(a, b) {
  return tierRank(a) >= tierRank(b) ? a : b;
}

/** @spec RECUR-CASE-014, RECUR-CORE-003 */
export function isActiveCase(status) {
  return ACTIVE_STATUSES.has(status);
}

/** @spec RECUR-CORE-020 */
export function routedInCurrentEpisode(caseRecord) {
  return (caseRecord?.routings ?? []).some((routing) => routing.episode === caseRecord.episode);
}

/**
 * The tier a set of `count` occurrences whose newest has `severity` requires
 * under a policy revision: the count tier, raised (never lowered) by the
 * Critical override.
 * @spec RECUR-TIER-004, RECUR-TIER-005, RECUR-TIER-006, RECUR-TIER-007, RECUR-TIER-008, RECUR-TIER-009, RECUR-TIER-010, RECUR-TIER-011, RECUR-CORE-025
 * @returns {string | null} a tier key
 */
export function requiredActionFor(count, severity, policyRevision) {
  let countTier = null;
  for (const tier of RECURRENCE_TIERS) {
    const threshold = policyRevision?.thresholds?.[tier.key];
    if (Number.isInteger(threshold) && count >= threshold) countTier = higherTier(tier.key, countTier);
  }
  const override = policyRevision?.criticalOverride;
  if (override && severity === override.severity && count >= override.minCount) return higherTier(override.tierKey, countTier);
  return countTier;
}

// ---------------------------------------------------------------------------
// Occurrences

const isMissing = (value) => value === null || value === undefined || value === '';

/**
 * `<programCode>|<careNavigatorId>|<flagCode>`, or null when any part is missing.
 * @spec RECUR-CORE-024, RECUR-CORE-025, RECUR-OCC-001, RECUR-OCC-003, RECUR-OCC-004
 */
export function identityKeyFor(programCode, careNavigatorId, flagCode) {
  if ([programCode, careNavigatorId, flagCode].some(isMissing)) return null;
  return `${programCode}|${careNavigatorId}|${flagCode}`;
}

/**
 * The case display label: "{name} · {flag code}", plus " · {program code}"
 * when the reader holds more than one program. The caller passes the
 * Care Navigator's current name, or the `careNavigatorId` when none is known.
 * @spec UI-DS-LABEL-044
 */
export function caseDisplayLabel({ careNavigatorName, flagCode, programCode }, { withProgram = false } = {}) {
  const parts = [careNavigatorName, flagCode];
  if (withProgram) parts.push(programCode);
  return parts.join(' · ');
}

/** The three parts of an identity key. */
function keyParts(identityKey) {
  const parts = String(identityKey ?? '').split('|');
  return { programCode: parts[0], careNavigatorId: parts.slice(1, -1).join('|'), flagCode: parts[parts.length - 1] };
}

/** The numeric part of `EV-<n>` (ordering never compares ID strings). */
function evaluationNumber(id) {
  const match = /^EV-(\d+)$/.exec(String(id));
  return match ? Number(match[1]) : Number.MAX_SAFE_INTEGER;
}

/**
 * Occurrence order: `encounterAtIso`, then the evaluation number.
 * @spec RECUR-OCC-015, RECUR-OCC-016
 */
export function compareOccurrences(a, b) {
  return Date.parse(a.encounterAtIso) - Date.parse(b.encounterAtIso) || evaluationNumber(a.evaluationId) - evaluationNumber(b.evaluationId);
}

/** The single unplaceable reason of a counted version, or null when it places. */
function unplaceableReason(version, flagEntries) {
  const content = version.content ?? {};
  if (isMissing(content.careNavigatorId)) return 'missing_care_navigator';
  if (isMissing(version.programCode)) return 'unknown_program';
  if (isMissing(content.encounterAtIso) || isMissing(content.encounterLocal)) return 'missing_encounter';
  if (flagEntries.some(([code, flag]) => isMissing(code) || isMissing(flag?.kind) || isMissing(flag?.severity))) return 'incomplete_flag_snapshot';
  return null;
}

/**
 * The occurrence groups of a list of evaluations, keyed by identity key, from
 * their counted versions only; one occurrence per call, represented by the
 * lowest evaluation number. Unplaceable counted versions are listed, one entry
 * per evaluation and flag, and grouped nowhere.
 * @spec RECUR-CORE-001, RECUR-COUNT-001, RECUR-COUNT-002, RECUR-COUNT-003, RECUR-COUNT-010, RECUR-OCC-001, RECUR-OCC-002, RECUR-OCC-003, RECUR-OCC-004, RECUR-OCC-005, RECUR-OCC-006, RECUR-OCC-007, RECUR-OCC-008, RECUR-OCC-009, RECUR-OCC-010, RECUR-OCC-011, RECUR-OCC-012, RECUR-OCC-013, RECUR-OCC-015, RECUR-OCC-016, RECUR-OCC-017, RECUR-OCC-018, RECUR-OCC-019, RECUR-OCC-020, RECUR-OCC-021, RECUR-OCC-022, RECUR-OCC-023, RECUR-OCC-024
 * @returns {{ groups: Map<string, object[]>, unplaceable: { evaluationId: string, flagCode: string, reason: string }[] }}
 */
export function deriveOccurrences(evaluations) {
  const unplaceable = [];
  /** identity key -> call key -> [{ evaluationId, content, flag }] */
  const calls = new Map();
  for (const evaluation of evaluations ?? []) {
    const version = countedVersion(evaluation);
    if (!version) continue;
    const flagEntries = Object.entries(version.content?.flags ?? {});
    const reason = unplaceableReason(version, flagEntries);
    if (reason) {
      for (const [flagCode] of flagEntries) unplaceable.push({ evaluationId: evaluation.id, flagCode, reason });
      continue;
    }
    const callKey = callIdentityKey(version) ?? `evaluation:${evaluation.id}`;
    for (const [flagCode, flag] of flagEntries) {
      const key = identityKeyFor(version.programCode, version.content.careNavigatorId, flagCode);
      if (!calls.has(key)) calls.set(key, new Map());
      const byCall = calls.get(key);
      if (!byCall.has(callKey)) byCall.set(callKey, []);
      byCall.get(callKey).push({ evaluationId: evaluation.id, content: version.content, flag });
    }
  }
  const groups = new Map();
  for (const [key, byCall] of calls) {
    const group = [...byCall.values()].map((members) => {
      const [rep, ...duplicates] = [...members].sort((a, b) => evaluationNumber(a.evaluationId) - evaluationNumber(b.evaluationId));
      return {
        evaluationId: rep.evaluationId,
        duplicateEvaluationIds: duplicates.map((d) => d.evaluationId),
        encounterAtIso: rep.content.encounterAtIso,
        encounterLocalDate: rep.content.encounterLocal.slice(0, 10),
        severitySnapshot: rep.flag.severity,
        flagKind: rep.flag.kind,
        flagNameSnapshot: rep.flag.nameSnapshot ?? null,
      };
    });
    groups.set(key, group.sort(compareOccurrences));
  }
  return { groups, unplaceable };
}

/**
 * Why an evaluation no longer places an occurrence in the key's group, or null
 * when it still does.
 * @spec RECUR-CORE-026
 * @returns {'no_longer_counted' | 'care_navigator_changed' | 'flag_removed' | null}
 */
export function removalReasonFor(evaluation, identityKey) {
  const version = countedVersion(evaluation);
  if (!version) return 'no_longer_counted';
  const { careNavigatorId, flagCode } = keyParts(identityKey);
  if (version.content?.careNavigatorId !== careNavigatorId) return 'care_navigator_changed';
  if (!Object.hasOwn(version.content?.flags ?? {}, flagCode)) return 'flag_removed';
  return null;
}

// ---------------------------------------------------------------------------
// Reconciliation

/** `windowFrom(anchor)`: the anchor's local date less `lookbackDays` calendar days, or null without a lookback. */
function windowFrom(anchor, lookbackDays) {
  if (lookbackDays == null || !anchor) return null;
  const [y, m, d] = anchor.encounterLocalDate.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d - lookbackDays)).toISOString().slice(0, 10);
}

/** The group occurrences on or after `startDate` (the whole group when null). */
function windowSet(group, startDate) {
  return startDate == null ? [...group] : group.filter((o) => o.encounterLocalDate >= startDate);
}

/** The window anchored on `anchor`: `{ start, set }`. */
function anchoredWindow(group, anchor, lookbackDays) {
  const start = windowFrom(anchor, lookbackDays);
  return { start, set: anchor ? windowSet(group, start) : [] };
}

function sameValue(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => sameValue(v, b[i]));
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].every((key) => sameValue(a[key], b[key]));
  }
  return false;
}

const copyOccurrence = (o) => ({ ...o, duplicateEvaluationIds: [...o.duplicateEvaluationIds] });
const summaryOf = (record) => ({
  count: record?.count ?? null,
  computedActionKey: record?.computedActionKey ?? null,
  requiredActionKey: record?.requiredActionKey ?? null,
  status: record?.status ?? null,
});
const NOTHING_CHANGED = Object.freeze({ next: null, events: Object.freeze([]) });

/**
 * Reconciles one identity key: rules 1 (no case), 2 (active), 3 (adjusted)
 * and 4 (resolved) of the recurrence design. Returns the whole next case
 * record and exactly one event, or `{ next: null, events: [] }` when nothing
 * changed; inputs are never modified, so frozen inputs are accepted.
 * @spec RECUR-CORE-002, RECUR-CORE-005, RECUR-CORE-006, RECUR-CORE-007, RECUR-CORE-008, RECUR-CORE-009, RECUR-CORE-010, RECUR-CORE-011, RECUR-CORE-012, RECUR-CORE-013, RECUR-CORE-014, RECUR-CORE-015, RECUR-CORE-016, RECUR-CORE-017, RECUR-CORE-019, RECUR-CORE-022, RECUR-CORE-023, RECUR-CORE-027, DATA-DOMAIN-016
 * @spec RECUR-STATE-001, RECUR-STATE-002, RECUR-STATE-012, RECUR-STATE-013, RECUR-STATE-014, RECUR-STATE-015, RECUR-STATE-016, RECUR-STATE-017, RECUR-STATE-021, RECUR-STATE-025
 * @spec RECUR-RETIER-001, RECUR-RETIER-003, RECUR-RETIER-004, RECUR-RETIER-005, RECUR-RETIER-007, RECUR-RETIER-008, RECUR-RETIER-010, RECUR-RETIER-011, RECUR-RETIER-013
 * @spec RECUR-WINDOW-001, RECUR-WINDOW-002, RECUR-WINDOW-003, RECUR-WINDOW-004, RECUR-WINDOW-005, RECUR-WINDOW-006, RECUR-WINDOW-007, RECUR-WINDOW-008, RECUR-WINDOW-009, RECUR-WINDOW-010, RECUR-WINDOW-011, RECUR-WINDOW-012, RECUR-WINDOW-013, RECUR-WINDOW-014
 * @spec RECUR-CASE-005, RECUR-CASE-006, RECUR-CASE-007, RECUR-CASE-008, RECUR-CASE-009, RECUR-CASE-010, RECUR-CASE-011, RECUR-CASE-012, RECUR-CASE-013, RECUR-CASE-015, RECUR-CASE-016, RECUR-CASE-017, RECUR-CASE-019, RECUR-CASE-020, RECUR-CASE-025, RECUR-CASE-031, RECUR-CASE-032, RECUR-CASE-033, RECUR-CASE-039
 * @spec RECUR-TIER-013, RECUR-OCC-017, RECUR-OCC-018, RECUR-CASE-018, RECUR-RETIER-012
 * @param {object | null} existing the stored case, or null
 * @param {object[]} group the key's occurrences in occurrence order
 * @param {{ id: string, revisions: object[] }} policy the governing policy record
 * @param {string} nowIso
 * @param {object} cause
 * @param {{ newId: (prefix: 'RC' | 'RCE') => string, identityKey: string, removalReasonFor?: (evaluationId: string) => string | null }} options
 * @returns {{ next: object | null, events: { type: string, before: object, after: object }[] }}
 */
export function reconcileCase(existing, group, policy, nowIso, cause, { newId, identityKey, removalReasonFor: reasonFor } = {}) {
  const revision = policy.revisions[policy.revisions.length - 1];
  const lookbackDays = revision.lookbackDays ?? null;
  const computation = { policyId: policy.id, policyRevisionNumber: revision.revisionNumber };
  const tierOf = (set) => (set.length === 0 ? null : requiredActionFor(set.length, set[set.length - 1].severitySnapshot, revision));
  const newest = group[group.length - 1];

  /** The fields a set decides: occurrences, count, newest-occurrence fields and the computed tier. */
  const setFields = (set) => {
    const last = set[set.length - 1];
    return {
      occurrences: set.map(copyOccurrence),
      count: set.length,
      ...(last ? { flagKind: last.flagKind, flagNameSnapshot: last.flagNameSnapshot, severity: last.severitySnapshot } : {}),
      computedActionKey: tierOf(set),
      ...computation,
    };
  };

  // History entries; each takes an RCE ID only once a change is certain.
  const entry = (fields) => ({ id: newId('RCE'), ...fields });
  const statusEntry = (fromStatus, toStatus, episode) => entry({ fromStatus, toStatus, atIso: nowIso, byUserId: null, cause: { ...cause }, episode });
  const systemEntry = (note, episode) => entry({ type: 'system', note, byUserId: null, byRole: null, atIso: nowIso, episode });
  const tierEntry = (direction, fromKey, toKey, count, episode) =>
    entry({ atIso: nowIso, fromKey, toKey, direction, count, byUserId: null, reason: null, cause: { ...cause }, ...computation, episode });

  // Rule 1: no case.
  if (!existing) {
    const { start, set } = anchoredWindow(group, newest, lookbackDays);
    const tier = tierOf(set);
    if (!tier) return NOTHING_CHANGED;
    const id = newId('RC');
    const { programCode, careNavigatorId, flagCode } = keyParts(identityKey);
    const next = {
      id,
      identityKey,
      programCode,
      careNavigatorId,
      flagCode,
      ...setFields(set),
      requiredActionKey: tier,
      requiredActionSetAtIso: nowIso,
      windowStartDate: start,
      status: 'open',
      episode: 1,
      createdCause: { ...cause },
      statusHistory: [statusEntry(null, 'open', 1)],
      actionLog: [systemEntry(`Recurrence case opened at ${tier}.`, 1)],
      routings: [],
      resolutions: [],
      adjustments: [],
      tierChanges: [tierEntry('reset', null, tier, set.length, 1)],
    };
    return { next, events: [{ type: 'opened', before: summaryOf(null), after: summaryOf(next) }] };
  }

  const changes = (patch) => Object.keys(patch).some((key) => !sameValue(patch[key], existing[key]));
  const finish = (type, patch, appended = {}) => {
    const next = structuredClone(existing);
    Object.assign(next, patch);
    for (const [key, entries] of Object.entries(appended)) next[key] = [...next[key], ...entries];
    const before = summaryOf(existing);
    const after = summaryOf(next);
    if (type === 'policy_recomputed') {
      Object.assign(before, { policyId: existing.policyId, policyRevisionNumber: existing.policyRevisionNumber });
      Object.assign(after, computation);
    }
    return { next, events: [{ type, before, after }] };
  };
  const heldEntries = (tier, count) =>
    isActiveCase(existing.status) && tier && tierRank(tier) < tierRank(existing.computedActionKey)
      ? [tierEntry('held', existing.computedActionKey, tier, count, existing.episode)]
      : [];
  /** A new episode (requalification or reopening) on the window `{ start, set }`. */
  const newEpisode = (type, { start, set }, tier) => {
    const episode = existing.episode + 1;
    return finish(
      type,
      { ...setFields(set), requiredActionKey: tier, requiredActionSetAtIso: nowIso, windowStartDate: start, status: 'open', episode },
      {
        statusHistory: [statusEntry(existing.status, 'open', episode)],
        actionLog: [systemEntry(`Recurrence case ${type} at ${tier}.`, episode)],
        tierChanges: [tierEntry('reset', existing.requiredActionKey, tier, set.length, episode)],
      },
    );
  };
  /** A resting case's display set, anchored on the group's newest occurrence. */
  const updateDisplay = () => {
    const patch = { ...setFields(anchoredWindow(group, newest, lookbackDays).set), windowStartDate: null };
    if (!changes(patch)) return NOTHING_CHANGED;
    return finish(sameValue(patch.occurrences, existing.occurrences) ? 'policy_recomputed' : 'occurrences_changed', patch);
  };

  // Rule 2: active case.
  if (isActiveCase(existing.status)) {
    let start = existing.windowStartDate ?? null;
    let set = windowSet(group, start);
    let tier = tierOf(set);
    if (!tier) {
      // Re-anchor on the group's newest occurrence before deciding (the whole group without a lookback).
      ({ start, set } = anchoredWindow(group, newest, lookbackDays));
      tier = tierOf(set);
    }
    const kept = new Set(set.map((o) => o.evaluationId));
    const groupIds = new Set(group.map((o) => o.evaluationId));
    const merged = new Set(group.flatMap((o) => o.duplicateEvaluationIds));
    const removedOccurrences = () =>
      existing.occurrences
        .filter((o) => !kept.has(o.evaluationId))
        .map(({ evaluationId }) => ({
          evaluationId,
          reason: merged.has(evaluationId)
            ? 'merged_as_duplicate'
            : groupIds.has(evaluationId)
              ? 'outside_lookback'
              : (reasonFor?.(evaluationId) ?? 'no_longer_counted'),
        }));
    const adjustment = () =>
      entry({
        atIso: nowIso,
        previousCount: existing.count,
        newCount: set.length,
        previousRequiredActionKey: existing.requiredActionKey,
        removedOccurrences: removedOccurrences(),
        cause: { ...cause },
        ...computation,
        episode: existing.episode,
      });

    if (!tier) {
      return finish(
        'adjusted',
        { ...setFields(set), computedActionKey: null, windowStartDate: null, status: 'adjusted_below_threshold' },
        { statusHistory: [statusEntry(existing.status, 'adjusted_below_threshold', existing.episode)], adjustments: [adjustment()] },
      );
    }
    const patch = { ...setFields(set), windowStartDate: start };
    if (tierRank(tier) > tierRank(existing.requiredActionKey)) {
      const status = existing.status === 'action_logged' ? 'open' : existing.status;
      return finish(
        'tier_escalated',
        { ...patch, requiredActionKey: tier, requiredActionSetAtIso: nowIso, status },
        {
          ...(status !== existing.status ? { statusHistory: [statusEntry(existing.status, status, existing.episode)] } : {}),
          actionLog: [systemEntry(`Required action raised to ${tier}.`, existing.episode)],
          tierChanges: [tierEntry('up', existing.requiredActionKey, tier, set.length, existing.episode)],
        },
      );
    }
    if (!changes(patch)) return NOTHING_CHANGED;
    if (set.length < existing.count) {
      return finish('count_reduced', patch, { adjustments: [adjustment()], tierChanges: heldEntries(tier, set.length) });
    }
    const type = sameValue(patch.occurrences, existing.occurrences) ? 'policy_recomputed' : 'occurrences_changed';
    return finish(type, patch, { tierChanges: heldEntries(tier, set.length) });
  }

  // Rule 3: adjusted case.
  if (existing.status === 'adjusted_below_threshold') {
    const anchored = anchoredWindow(group, newest, lookbackDays);
    const tier = tierOf(anchored.set);
    return tier ? newEpisode('requalified', anchored, tier) : updateDisplay();
  }

  // Rule 4: resolved case.
  const resolutions = existing.resolutions ?? [];
  const covered = new Set(resolutions.length > 0 ? resolutions[resolutions.length - 1].evaluationIdsAtResolution : []);
  const uncovered = group.filter((o) => [o.evaluationId, ...o.duplicateEvaluationIds].some((id) => !covered.has(id)));
  if (uncovered.length > 0) {
    const anchored = anchoredWindow(group, uncovered[uncovered.length - 1], lookbackDays);
    const tier = tierOf(anchored.set);
    if (tier) return newEpisode('reopened', anchored, tier);
  }
  return updateDisplay();
}

// ---------------------------------------------------------------------------
// Visibility and actions

/** The case actions in the order of the design's action table. */
export const CASE_ACTIONS = Object.freeze(['logAction', 'route', 'resolve', 'confirmLowerTier']);

const ACTION_REQUIRES = Object.freeze({ logAction: { note: true }, route: {}, resolve: { note: true }, confirmLowerTier: { reason: true } });

/** The statuses each action is allowed from, per acting role. */
const ALLOWED_FROM = Object.freeze({
  logAction: ['open', 'action_logged', 'routed'],
  route: ['action_logged'],
  resolve: ['action_logged', 'routed'],
  confirmLowerTier: ['open', 'action_logged', 'routed'],
});
const OPS_LEAD_ALLOWED_FROM = Object.freeze({ logAction: ['routed'] });

/**
 * The role rule of recurrence cases: an Administrator sees every case; QA
 * Leads every case of their programs; Operational Leads and Program Directors
 * the cases of their programs routed in any episode; every other role none.
 * Program scope is the case's own `programCode`.
 * @spec RECUR-VIS-001, RECUR-VIS-002, RECUR-VIS-003, RECUR-VIS-004, RECUR-VIS-005, RECUR-VIS-006, RECUR-VIS-007, RECUR-VIS-008, RECUR-CORE-003
 * @param {{ role: string, programCodes: Set<string> }} actor IAM Actor
 */
export function canSeeRecurrenceCase(actor, caseRecord) {
  if (!actor || !caseRecord) return false;
  if (actor.role === 'administrator') return true;
  if (typeof actor.programCodes?.has !== 'function' || !actor.programCodes.has(caseRecord.programCode)) return false;
  if (actor.role === 'qa_lead') return true;
  if (actor.role === 'ops_lead' || actor.role === 'program_director') return (caseRecord.routings ?? []).length > 0;
  return false;
}

/**
 * The evidence cutoff of the current episode: the later of its latest
 * `routedAtIso` and its latest `up` or `reset` tier change; null when neither
 * exists. `down_confirmed` does not move it.
 * @spec RECUR-STATE-018, RECUR-STATE-019
 * @returns {string | null}
 */
export function evidenceCutoffIso(caseRecord) {
  return evidenceCutoffEntry(caseRecord)?.atIso ?? null;
}

// The entry that sets the cutoff, as `{ atIso, id }`; of two at the same instant, the later appended.
function evidenceCutoffEntry(caseRecord) {
  const candidates = [
    ...(caseRecord.routings ?? []).filter((r) => r.episode === caseRecord.episode).map((r) => ({ atIso: r.routedAtIso, id: r.id })),
    ...(caseRecord.tierChanges ?? []).filter((t) => t.episode === caseRecord.episode && (t.direction === 'up' || t.direction === 'reset')).map((t) => ({ atIso: t.atIso, id: t.id })),
  ];
  return candidates.reduce((latest, entry) => (latest === null || isAppendedAfter(entry, latest) ? entry : latest), null);
}

// Time order, and append order at the same instant: `RCE-<ULID>` IDs come from
// DATA's monotonic generator, so a later-appended entry has the greater ID.
function isAppendedAfter(entry, other) {
  const delta = Date.parse(entry.atIso) - Date.parse(other.atIso);
  return delta > 0 || (delta === 0 && String(entry.id) > String(other.id));
}

/**
 * Whether the current episode has completion evidence dated after the cutoff,
 * or at the cutoff instant and appended after the cutoff entry; exported so the
 * case page and the case list read the evidence rule the actions check.
 * @spec RECUR-STATE-009, RECUR-STATE-018, UI-PAGE-RECUR-038
 */
export function hasEvidenceAfterCutoff(caseRecord) {
  const cutoff = evidenceCutoffEntry(caseRecord);
  return (caseRecord.actionLog ?? []).some(
    (e) => e.type === 'completion_evidence' && e.episode === caseRecord.episode && (cutoff === null || isAppendedAfter(e, cutoff)),
  );
}

/**
 * The role whose move the case waits on: `ops_lead` while a routed case on a
 * routing tier has no completion evidence after the cutoff, `qa_lead` for any
 * other active case, and null for a resting case.
 * @spec RECUR-UI-032
 * @returns {'qa_lead' | 'ops_lead' | null}
 */
export function caseWaitingOn(caseRecord) {
  if (!isActiveCase(caseRecord.status)) return null;
  if (caseRecord.status === 'routed' && isRoutingTier(caseRecord.requiredActionKey) && !hasEvidenceAfterCutoff(caseRecord)) return 'ops_lead';
  return 'qa_lead';
}

/**
 * The first refusal of a case action in DATA's check order after visibility
 * and staleness (permission, status, then RECUR's case-state codes), or null
 * when the action is allowed. It does not check the note or reason. The
 * handler adds `version` to `INVALID_TRANSITION`.
 * @spec RECUR-CORE-021, RECUR-STATE-018, RECUR-STATE-022, RECUR-STATE-023, RECUR-STATE-024, RECUR-ERR-007, RECUR-ERR-008, RECUR-ERR-009, RECUR-ERR-010, RECUR-ERR-011, RECUR-ERR-012, RECUR-ERR-013, RECUR-ERR-014
 * @returns {{ status: number, code: string, details: object } | null}
 */
export function caseActionRefusal(actor, caseRecord, action) {
  const capabilities = actor?.capabilities ?? capabilitiesFor(actor?.role);
  const opsLead = actor?.role === 'ops_lead';
  if (!holdsCapability(capabilities, 'recurrence.act') || (opsLead && action !== 'logAction')) {
    return { status: 403, code: 'FORBIDDEN', details: { action: `recurrenceCases.${action}` } };
  }
  const allowedFrom = (opsLead ? OPS_LEAD_ALLOWED_FROM : ALLOWED_FROM)[action] ?? [];
  if (!allowedFrom.includes(caseRecord.status)) {
    return { status: 409, code: 'INVALID_TRANSITION', details: { status: caseRecord.status, allowedFrom: [...allowedFrom] } };
  }
  const { requiredActionKey, computedActionKey } = caseRecord;
  if (action === 'route' && !isRoutingTier(requiredActionKey)) {
    return { status: 409, code: 'ROUTING_NOT_REQUIRED', details: { requiredActionKey } };
  }
  if (action === 'resolve' && caseRecord.status === 'action_logged' && isRoutingTier(requiredActionKey)) {
    return { status: 409, code: 'ROUTING_REQUIRED', details: { requiredActionKey } };
  }
  if (action === 'resolve' && caseRecord.status === 'routed' && isRoutingTier(requiredActionKey) && !hasEvidenceAfterCutoff(caseRecord)) {
    return { status: 409, code: 'COMPLETION_EVIDENCE_REQUIRED', details: { evidenceCutoffIso: evidenceCutoffIso(caseRecord) } };
  }
  if (action === 'confirmLowerTier' && tierRank(requiredActionKey) <= tierRank(computedActionKey)) {
    return { status: 409, code: 'REQUIRED_ACTION_NOT_HELD', details: { requiredActionKey, computedActionKey } };
  }
  return null;
}

/**
 * The actions `actor` may perform on the case now, under the same visibility,
 * role, status and case-state checks the actions run.
 * @spec RECUR-CORE-021, RECUR-API-013, RECUR-API-014, RECUR-API-015, RECUR-API-016, RECUR-API-017, RECUR-API-018
 * @returns {{ action: string, requires: object, minLength: number }[]}
 */
export function allowedCaseActions(actor, caseRecord) {
  if (!canSeeRecurrenceCase(actor, caseRecord)) return [];
  return CASE_ACTIONS.filter((action) => caseActionRefusal(actor, caseRecord, action) === null).map((action) => ({
    action,
    requires: { ...ACTION_REQUIRES[action] },
    minLength: 10,
  }));
}
