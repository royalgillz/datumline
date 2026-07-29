// Port of the Phase-1 tests of requiredActionFor and recurrenceIdentityFor
// (docs/reference/phase1-libs/tests/scoring.test.js, the "requiredActionFor"
// and "recurrenceIdentityFor" blocks) to the shared recurrence module
// src/domain/recurrence.js, under DATA's characterization rule
// (DATA-DOMAIN-011).
//
// The recurrence design (docs/intent/recurrence/recurrence-design.md,
// Reconciliation, Pure core, "Phase-1 tests") fixes the port:
//   - requiredActionFor: every case keeps its expected tier. The port passes
//     the default policy revision, writes severities as keys ("medium",
//     "high", "critical"), compares the returned tier key instead of a tier
//     object's `key`, and reads routing from the shared tier table
//     (RECURRENCE_TIERS, isRoutingTier) instead of the returned object.
//   - recurrenceIdentityFor becomes identityKeyFor(programCode,
//     careNavigatorId, flagCode): the key-on-ID case expects "HAVEN|4|RF-04"
//     instead of "HAVEN__id:4__RF-04"; the program-separation and
//     flag-separation cases are kept; the name-fallback case is inverted, so a
//     missing Care Navigator ID yields a null key and deriveOccurrences lists
//     the evaluation as unplaceable with reason missing_care_navigator.
// Each it() title starts with the Phase-1 title it ports; every case whose
// contract or expected value the recurrence design changes names that design
// in its title.
//
// Test data only: every name and identifier is made up.
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';

import { RECURRENCE_TIERS, deriveOccurrences, identityKeyFor, isRoutingTier, requiredActionFor } from '../../src/domain/recurrence.js';
import { DEFAULT_REVISION, countedEvaluation, deepFreeze } from '../helpers/server/recur-domain-fixtures.js';

const routingFromTable = (key) => RECURRENCE_TIERS.find((tier) => tier.key === key).routingRequired;

describe('requiredActionFor (Phase-1 port)', () => {
  // @spec RECUR-CORE-025, RECUR-TIER-011, DATA-DOMAIN-011
  it('returns no action for a first occurrence (recurrence design: default policy revision, severity keys)', () => {
    expect(requiredActionFor(1, 'medium', DEFAULT_REVISION)).toBeNull();
    expect(requiredActionFor(0, 'high', DEFAULT_REVISION)).toBeNull();
  });

  // @spec RECUR-CORE-025, RECUR-TIER-009, DATA-DOMAIN-011
  it('maps occurrence counts to the correct tier (recurrence design: tier keys returned, not tier objects)', () => {
    expect(requiredActionFor(2, 'medium', DEFAULT_REVISION)).toBe('targeted_coaching');
    expect(requiredActionFor(3, 'medium', DEFAULT_REVISION)).toBe('formal_retraining');
    expect(requiredActionFor(4, 'medium', DEFAULT_REVISION)).toBe('escalation_corrective');
    expect(requiredActionFor(9, 'medium', DEFAULT_REVISION)).toBe('escalation_corrective');
  });

  // @spec RECUR-CORE-025, RECUR-TIER-010, DATA-DOMAIN-011
  it('overrides every tier for a repeated Critical-severity flag (recurrence design: severity key "critical" and the default criticalOverride)', () => {
    expect(requiredActionFor(2, 'critical', DEFAULT_REVISION)).toBe('immediate_leadership');
    expect(requiredActionFor(5, 'critical', DEFAULT_REVISION)).toBe('immediate_leadership');
  });

  // @spec RECUR-CORE-025, RECUR-TIER-011, DATA-DOMAIN-011
  it('does not trigger the Critical override on a first occurrence (recurrence design: severity key "critical")', () => {
    expect(requiredActionFor(1, 'critical', DEFAULT_REVISION)).toBeNull();
  });

  // @spec RECUR-CORE-025, RECUR-TIER-002, DATA-DOMAIN-011
  it('marks routing as required for every tier above targeted coaching (recurrence design: routing read from the shared tier table)', () => {
    const cases = [
      [2, 'medium', false],
      [3, 'medium', true],
      [4, 'medium', true],
      [2, 'critical', true],
    ];
    for (const [count, severity, routing] of cases) {
      const key = requiredActionFor(count, severity, DEFAULT_REVISION);
      expect([count, severity, isRoutingTier(key), routingFromTable(key)]).toEqual([count, severity, routing, routing]);
    }
  });
});

describe('identityKeyFor (Phase-1 port of recurrenceIdentityFor)', () => {
  // @spec RECUR-CORE-025, RECUR-CORE-024, RECUR-OCC-001, DATA-DOMAIN-011
  it('keys on program, care navigator id and flag code (recurrence design: "HAVEN|4|RF-04" replaces "HAVEN__id:4__RF-04")', () => {
    expect(identityKeyFor('HAVEN', '4', 'RF-04')).toBe('HAVEN|4|RF-04');
    expect(identityKeyFor('HAVEN', '4', 'RF-04')).not.toBe('HAVEN__id:4__RF-04');
  });

  // @spec RECUR-CORE-025, RECUR-CORE-024, RECUR-OCC-019, RECUR-OCC-003, DATA-DOMAIN-011
  it('falls back to a normalised name when no id exists, inverted by the recurrence design: a null key and an unplaceable missing_care_navigator entry', () => {
    expect(identityKeyFor('HAVEN', null, 'RF-04')).toBeNull();
    expect(identityKeyFor('HAVEN', undefined, 'RF-04')).toBeNull();
    const nameOnly = deepFreeze(
      countedEvaluation({ id: 'EV-1201', careNavigatorId: null, careNavigatorNameSnapshot: '  Test Navigator One ', mrn: 'TST-1201-0001', flags: ['RF-04'] }),
    );
    const { groups, unplaceable } = deriveOccurrences([nameOnly]);
    expect(groups.size).toBe(0);
    expect(unplaceable.map(({ evaluationId, flagCode, reason }) => ({ evaluationId, flagCode, reason }))).toEqual([
      { evaluationId: 'EV-1201', flagCode: 'RF-04', reason: 'missing_care_navigator' },
    ]);
  });

  // @spec RECUR-CORE-025, RECUR-OCC-005, DATA-DOMAIN-011
  it('separates the same care navigator across different programs (recurrence design: | separator)', () => {
    const a = identityKeyFor('HAVEN', '4', 'RF-04');
    const b = identityKeyFor('ARC', '4', 'RF-04');
    expect(a).not.toBe(b);
    expect(b).toBe('ARC|4|RF-04');
  });

  // @spec RECUR-CORE-025, RECUR-OCC-002, DATA-DOMAIN-011
  it('separates different flags for the same care navigator (recurrence design: | separator)', () => {
    expect(identityKeyFor('HAVEN', '4', 'RF-04')).not.toBe(identityKeyFor('HAVEN', '4', 'RF-07'));
    expect(identityKeyFor('HAVEN', '4', 'RF-07')).toBe('HAVEN|4|RF-07');
  });
});
