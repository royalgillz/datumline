// @vitest-environment node
//
// Seed tests for the seeded recurrence cases (sub-slice 2h, area A6): tiers,
// statuses and the reopen, requalify and held-tier paths. One full seed at
// the defaults (PRNG seed 20261008, anchor 2026-10-08T16:00:00Z) is read as
// data.
//
// Expected behavior comes from:
//   - docs/intent/data-platform/data-platform-design.md, Seed generator (the
//     plan's recurrence bullet) and DATA-SEED-046;
//   - docs/intent/recurrence/recurrence-design.md: Tiers (four tier keys),
//     requiredActionFor (the Critical override: count of 2 or more whose
//     newest occurrence is critical gives `immediate_leadership`), Ordering
//     and group severity (newest = last by `encounterAtIso`, then evaluation
//     number), Which evaluations count (validated evaluations only),
//     Recurrence Case Record (`requiredActionKey`, `status`, `episode`,
//     `occurrences[]`, `statusHistory[] { fromStatus, toStatus, atIso }`,
//     `actionLog[] { type: action | completion_evidence | system, episode }`,
//     `adjustments[] { atIso, removedOccurrences[{ evaluationId, reason }],
//     cause }`, `tierChanges[] { direction: up | held | reset |
//     down_confirmed }`), Audit Events (`recurrence_case.requalified`,
//     `recurrence_case.reopened`), Starting Data and RECUR-SEED-005 to 009;
//   - docs/intent/evaluation-workflow-design.md, Counting Rule
//     (`validation.counted`) and Administrator reopening
//     (`administrativeReopenings[].destination`).
//
// Test data only: the seeded store is synthetic. Vitest project 'server'.

import { beforeAll, describe, expect, it } from 'vitest';

import { SEED_HOOK_TIMEOUT_MS, fullSeed } from '../../helpers/server/seed-runner.js';
import { eventsFor } from '../../helpers/server/seed-history-queries.js';
import { PROGRAM_CODE, TIER_KEYS, countedEvaluationIds, newestOccurrence } from '../../helpers/server/seed-a6-history.js';

let doc;
let cases;

beforeAll(async () => {
  doc = (await fullSeed()).document;
  cases = doc.recurrenceCases ?? [];
}, SEED_HOOK_TIMEOUT_MS);

function caseEvents(recurrenceCase) {
  return eventsFor(doc, 'recurrence_case', recurrenceCase.id);
}

describe('seeded recurrence tiers', () => {
  // @spec DATA-SEED-046, RECUR-SEED-005
  it('holds HAVEN cases whose required action covers every tier', () => {
    expect(cases.length).toBeGreaterThan(0);
    expect(cases.every((c) => c.programCode === PROGRAM_CODE)).toBe(true);
    const tiers = new Set(cases.map((c) => c.requiredActionKey));
    expect(TIER_KEYS.filter((tier) => !tiers.has(tier))).toEqual([]);
  });

  // @spec DATA-SEED-046, RECUR-SEED-005
  it('holds an immediate_leadership case from a repeated CF-03 Critical Failure whose newest occurrence is critical', () => {
    const immediate = cases.filter((c) => c.requiredActionKey === 'immediate_leadership'
      && c.flagCode === 'CF-03'
      && c.count >= 2
      && c.occurrences.length === c.count
      && newestOccurrence(c)?.severitySnapshot === 'critical'
      && newestOccurrence(c)?.flagKind === 'critical_failure');
    expect(immediate.length).toBeGreaterThanOrEqual(1);
  });

  // @spec DATA-SEED-046, RECUR-SEED-005
  it('counts only validated evaluations: every occurrence names counted evaluations', () => {
    const counted = countedEvaluationIds(doc);
    const uncounted = [];
    for (const c of cases) {
      for (const occurrence of c.occurrences ?? []) {
        for (const id of [occurrence.evaluationId, ...(occurrence.duplicateEvaluationIds ?? [])]) {
          if (!counted.has(id)) uncounted.push({ caseId: c.id, evaluationId: id });
        }
      }
    }
    expect(uncounted).toEqual([]);
  });
});

describe('seeded recurrence statuses and paths', () => {
  // @spec DATA-SEED-046, RECUR-SEED-006
  it('holds cases in open, action_logged and resolved', () => {
    const statuses = new Set(cases.map((c) => c.status));
    expect(['open', 'action_logged', 'resolved'].filter((status) => !statuses.has(status))).toEqual([]);
  });

  // @spec DATA-SEED-046, RECUR-SEED-006
  it('holds routed cases both with and without completion evidence in the current episode', () => {
    const routed = cases.filter((c) => c.status === 'routed');
    const hasEvidence = (c) => (c.actionLog ?? []).some((entry) => entry.type === 'completion_evidence' && entry.episode === c.episode);
    expect(routed.some(hasEvidence)).toBe(true);
    expect(routed.some((c) => !hasEvidence(c))).toBe(true);
  });

  // @spec DATA-SEED-046, RECUR-SEED-007
  it('holds one case reopened from resolved by a later occurrence', () => {
    const reopened = cases.filter((c) => (c.statusHistory ?? []).some((entry) => entry.fromStatus === 'resolved' && entry.toStatus === 'open'));
    expect(reopened.length).toBeGreaterThanOrEqual(1);
    for (const c of reopened) {
      expect(c.episode).toBeGreaterThanOrEqual(2);
      expect(caseEvents(c).map((event) => event.action)).toContain('recurrence_case.reopened');
    }
  });

  // @spec DATA-SEED-046, RECUR-SEED-008
  it('holds one case adjusted below threshold by an Administrator reopening to QAS Rework and requalified after revalidation', () => {
    const evaluationsById = new Map((doc.evaluations ?? []).map((e) => [e.id, e]));
    const requalified = cases.filter((c) => {
      const adjustment = (c.adjustments ?? []).find((entry) => (entry.removedOccurrences ?? []).some((removed) => removed.reason === 'no_longer_counted'
        && (evaluationsById.get(removed.evaluationId)?.administrativeReopenings ?? []).some((r) => r.destination === 'qas_rework')));
      if (!adjustment) return false;
      const wentBelow = (c.statusHistory ?? []).some((entry) => entry.toStatus === 'adjusted_below_threshold');
      const cameBack = (c.statusHistory ?? []).some((entry) => entry.fromStatus === 'adjusted_below_threshold' && entry.toStatus === 'open'
        && Date.parse(entry.atIso) > Date.parse(adjustment.atIso));
      const requalifiedEvent = caseEvents(c).some((event) => event.action === 'recurrence_case.requalified'
        && Date.parse(event.atIso) > Date.parse(adjustment.atIso));
      return wentBelow && cameBack && requalifiedEvent;
    });
    expect(requalified.length).toBeGreaterThanOrEqual(1);
  });

  // @spec DATA-SEED-046, RECUR-SEED-009
  it('holds one case with a held tier change', () => {
    const held = cases.filter((c) => (c.tierChanges ?? []).some((entry) => entry.direction === 'held'));
    expect(held.length).toBeGreaterThanOrEqual(1);
  });
});
