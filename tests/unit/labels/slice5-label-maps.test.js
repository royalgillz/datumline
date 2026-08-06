// The label maps the read-mode recurrence case page reads (sub-slice 5a, area
// A5, decision G106): RECUR's case history key lists exported from the shared
// domain module, src/domain/recurrence.js (ACTION_LOG_TYPES,
// TIER_CHANGE_DIRECTIONS, REMOVAL_REASONS), their label maps in
// src/ui/labels.js (ACTION_LOG_TYPE_LABELS, TIER_CHANGE_DIRECTION_LABELS,
// REMOVAL_REASON_LABELS) and RECUR's status explanation sentences
// (CASE_STATUS_EXPLANATIONS), all on the enum-coverage list, which closes
// UI-DS-LABEL-010.
//
// Staged under tests/_pending/unit/labels/; the 5a pre-flight moves it to
// tests/unit/labels/. Imports use the `@` alias (src/), so the move changes
// nothing.
//
// Expected behavior comes from:
//   - docs/intent/recurrence/recurrence-design.md, Case record:
//     `actionLog[].type` is `action`, `completion_evidence` or `system`;
//     `tierChanges[].direction` is `up`, `held`, `reset` or `down_confirmed`;
//     `removedOccurrences[].reason` is `no_longer_counted`, `flag_removed`,
//     `care_navigator_changed`, `outside_lookback` or `merged_as_duplicate`;
//     and the UI table "Explanation shown" per status;
//   - docs/intent/workspace-ui/design-system/design-system-design.md,
//     Formatting and Labels (every map keyed by a domain enum; the coverage
//     test) and UI-DS-LABEL-001, 009 and 010;
//   - decision G106 in docs/research/slice5/decisions-5.md.
//
// Not asserted, because no design fixes it: the label texts of the three
// history maps, and the form of a status explanation that carries a value
// ({tier}, {date}) or a variant (routing tier, before evidence).
//
// Vitest project 'ui'. Test data only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ACTION_LOG_TYPE_LABELS,
  CASE_STATUS_EXPLANATIONS,
  REMOVAL_REASON_LABELS,
  TIER_CHANGE_DIRECTION_LABELS,
  label,
} from '@/ui/labels.js';
import { ACTION_LOG_TYPES, CASE_STATUSES, REMOVAL_REASONS, TIER_CHANGE_DIRECTIONS } from '@/domain/recurrence.js';

const sorted = (list) => [...list].sort();

const HISTORY_MAPS = [
  ['ACTION_LOG_TYPE_LABELS', () => ACTION_LOG_TYPE_LABELS, () => ACTION_LOG_TYPES],
  ['TIER_CHANGE_DIRECTION_LABELS', () => TIER_CHANGE_DIRECTION_LABELS, () => TIER_CHANGE_DIRECTIONS],
  ['REMOVAL_REASON_LABELS', () => REMOVAL_REASON_LABELS, () => REMOVAL_REASONS],
];

let errorSpy;
beforeEach(() => {
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  errorSpy.mockRestore();
});

describe('the case history key lists in the shared domain module', () => {
  // @spec UI-DS-LABEL-010
  it('exports the action log entry types RECUR stores', () => {
    expect(sorted(ACTION_LOG_TYPES)).toEqual(sorted(['action', 'completion_evidence', 'system']));
    expect(Object.isFrozen(ACTION_LOG_TYPES)).toBe(true);
  });

  // @spec UI-DS-LABEL-010
  it('exports the tier change directions RECUR stores', () => {
    expect(sorted(TIER_CHANGE_DIRECTIONS)).toEqual(sorted(['up', 'held', 'reset', 'down_confirmed']));
    expect(Object.isFrozen(TIER_CHANGE_DIRECTIONS)).toBe(true);
  });

  // @spec UI-DS-LABEL-010
  it('exports the occurrence removal reasons RECUR stores, deletion never among them', () => {
    expect(sorted(REMOVAL_REASONS)).toEqual(
      sorted(['no_longer_counted', 'flag_removed', 'care_navigator_changed', 'outside_lookback', 'merged_as_duplicate']),
    );
    expect(REMOVAL_REASONS).not.toContain('deleted');
    expect(Object.isFrozen(REMOVAL_REASONS)).toBe(true);
  });
});

describe('every case history map is keyed by its domain enum', () => {
  // @spec UI-DS-LABEL-001, UI-DS-LABEL-009
  it.each(HISTORY_MAPS)('%s holds exactly one entry per key of its src/domain enum', (_name, getMap, getEnum) => {
    const map = getMap();
    const keys = getEnum();
    expect(map).toBeTruthy();
    expect(Object.isFrozen(map)).toBe(true);
    expect(new Set(keys).size).toBe(keys.length);
    expect(sorted(Object.keys(map))).toEqual(sorted(keys));
  });

  // @spec UI-DS-LABEL-001
  it('keys CASE_STATUS_EXPLANATIONS by the five case statuses', () => {
    expect(CASE_STATUS_EXPLANATIONS).toBeTruthy();
    expect(Object.isFrozen(CASE_STATUS_EXPLANATIONS)).toBe(true);
    expect(sorted(Object.keys(CASE_STATUS_EXPLANATIONS))).toEqual(sorted(CASE_STATUSES));
  });
});

describe('enum coverage', () => {
  // @spec UI-DS-LABEL-010
  it.each(HISTORY_MAPS)('every key of the enum behind %s resolves to a label without "Unknown" and without console.error', (_name, getMap, getEnum) => {
    const map = getMap();
    const keys = getEnum();
    expect(keys.length).toBeGreaterThan(0);
    const missing = keys.filter((key) => {
      const text = label(map, key, { role: 'qa_lead' });
      return typeof text !== 'string' || text.trim() === '' || text.startsWith('Unknown (');
    });
    expect(missing).toEqual([]);
    for (const key of keys) expect(label(map, key), key).not.toMatch(/_/);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  // @spec UI-DS-LABEL-010
  it('gives every case status an explanation', () => {
    const missing = CASE_STATUSES.filter((status) => {
      const entry = CASE_STATUS_EXPLANATIONS[status];
      if (typeof entry === 'string') return entry.trim() === '';
      return entry === undefined || entry === null;
    });
    expect(missing).toEqual([]);
  });

  // @spec UI-DS-LABEL-010
  it('fails for a key an enum would add without a label: label() reports it as Unknown', () => {
    expect(label(REMOVAL_REASON_LABELS, 'a_reason_with_no_label')).toBe('Unknown (a_reason_with_no_label)');
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });
});

describe('texts the recurrence design fixes', () => {
  // @spec UI-DS-LABEL-009
  it('explains an adjusted case with the sentence of the RECUR UI table', () => {
    expect(CASE_STATUS_EXPLANATIONS.adjusted_below_threshold).toBe(
      'Below threshold after a change to validated evaluations; no action is required. Reopens automatically if the pattern recurs.',
    );
  });

  // The form of a sentence with a value or a variant (a function of { tier, date, routingTier,
  // awaitingEvidence, role }) is the labels module's choice; the sentences are the RECUR UI table's.
  // @spec UI-DS-LABEL-009
  it('fills the value and picks the variant of every other status sentence', () => {
    const { open, action_logged: logged, routed, resolved } = CASE_STATUS_EXPLANATIONS;
    expect(open({ tier: 'Targeted Coaching' })).toBe('Targeted Coaching is required. Log the action taken.');
    expect(logged({ routingTier: true })).toBe('This tier requires routing to Operations leadership before it can be resolved.');
    expect(logged({ routingTier: false })).toBeNull();
    expect(routed({ awaitingEvidence: true, role: 'qa_lead' })).toBe('Waiting for completion evidence from an Operational Lead.');
    expect(routed({ awaitingEvidence: true, role: 'program_director' })).toBe('Waiting for completion evidence from an Operational Lead.');
    expect(routed({ awaitingEvidence: true, role: 'ops_lead' })).toBe('Log completion evidence.');
    expect(routed({ awaitingEvidence: false, role: 'qa_lead' })).toBeNull();
    expect(resolved({ date: 'Oct 5, 2026' })).toBe('Resolved on Oct 5, 2026. Reopens automatically if a new validated occurrence qualifies.');
  });
});
