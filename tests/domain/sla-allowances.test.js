// SLA allowances, alert policy defaults and SLA configuration validation in
// the shared domain module (src/domain/sla.js, sub-slice 2c part):
// the allowance and alert policy defaults, `allowanceFor(stageType, severity,
// slaConfig)` and `validateSlaConfig(value)`.
//
// Expected values come from docs/intent/sla/sla-design.md, "Allowances and
// Alert Thresholds" (the Allowances table, "Allowances are positive numbers in
// quarter-hour steps, at most 90", and the Alert thresholds list:
// `dueSoonRemainingFraction` default 0.5, range above 0 up to 1;
// `followUpAfterOverdueBusinessHours` default null, otherwise a positive
// number in quarter-hour steps, at most 90), and from the SLA configuration
// value shape in "Configuration Requests": `{ allowancesBusinessHours,
// alertPolicy }`, with failing paths reported in the dotted form
// (`allowancesBusinessHours.qa_lead_review.critical`; a configuration request
// handler prefixes `proposedValue.`). Module contract: SLA design, Code
// modules (`src/domain/sla.js`: "Allowances, alert thresholds and their
// defaults with `allowanceFor`, ... `validateSlaConfig` and `SlaError`
// (sub-slice 2c)"), and data-platform design, Module Map (slice 2), shared
// domain module files (`sla.js`: "allowances and their defaults first").
//
// Characterization port (data-platform design, Shared Domain Module, P-35) of
// the 3 Phase-1 tests in docs/reference/phase1-libs/tests/slaEngine.test.js
// (describe "allowanceForStage"), renamed to the SLA design's `allowanceFor`
// and adapted to lower_snake_case severity keys (`critical` instead of
// "Critical", `meets_standard` instead of "Meets Standard"). Two are ported
// with every expected value kept. "falls back to 18 hours for an unrecognised
// severity" is changed: the SLA design (Allowances, and the Decisions row
// "Allowance for an unknown severity") makes `allowanceFor` throw `SlaError`
// with code INTEGRITY_VIOLATION for a qa_lead_review severity outside the four
// keys instead of falling back to any allowance (SLA-ALLOW-022).
//
// Contract choices this file makes where the designs name no detail:
//   - The defaults are read through slaDefaults() below, which accepts a
//     `defaultSlaConfig()` function or a `DEFAULT_SLA_CONFIG` object returning
//     `{ allowancesBusinessHours, alertPolicy }`, or the pair
//     `DEFAULT_ALLOWANCES` and `DEFAULT_ALERT_POLICY`. The export name is not
//     fixed by any design.
//   - `validateSlaConfig(value)` returns DATA's validation result shape
//     `{ ok, value, fields }` (data-platform design, Shared Domain Module,
//     Schema validation), with `fields` keyed by dotted paths relative to the
//     configuration value.
//
// Not asserted, because no design or spec fixes it: whether the defaults are
// frozen or a fresh copy per call, the text of each field message (only that
// it is a non-empty string), the `allowanceFor` result for an unknown stage,
// and validation of keys outside the allowance and alert policy paths.
//
// Test data only.
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';
import * as sla from '../../src/domain/sla.js';

const { allowanceFor, validateSlaConfig } = sla;

/** The SLA design's default allowances (SLA-ALLOW-004, SLA-ALLOW-005). */
const EXPECTED_ALLOWANCES = Object.freeze({
  qas_submission: 9,
  qas_rework: 9,
  qa_lead_review: Object.freeze({ critical: 2, high: 9, medium: 18, meets_standard: 18 }),
  ops_coaching: 9,
  qa_lead_verification: 9,
});

/** The SLA design's default alert policy (SLA-ALLOW-019). */
const EXPECTED_ALERT_POLICY = Object.freeze({
  dueSoonRemainingFraction: 0.5,
  followUpAfterOverdueBusinessHours: null,
});

const FLAT_STAGES = Object.freeze(['qas_submission', 'qas_rework', 'ops_coaching', 'qa_lead_verification']);
const SEVERITIES = Object.freeze(['critical', 'high', 'medium', 'meets_standard']);

/** Every allowance path of an SLA configuration value. */
const ALLOWANCE_PATHS = Object.freeze([
  ...FLAT_STAGES.map((stage) => `allowancesBusinessHours.${stage}`),
  ...SEVERITIES.map((severity) => `allowancesBusinessHours.qa_lead_review.${severity}`),
]);

const FRACTION_PATH = 'alertPolicy.dueSoonRemainingFraction';
const FOLLOW_UP_PATH = 'alertPolicy.followUpAfterOverdueBusinessHours';

/**
 * The module's SLA configuration defaults as `{ allowancesBusinessHours,
 * alertPolicy }`, whichever of the accepted export forms the module uses.
 */
function slaDefaults() {
  if (typeof sla.defaultSlaConfig === 'function') return sla.defaultSlaConfig();
  if (sla.DEFAULT_SLA_CONFIG && typeof sla.DEFAULT_SLA_CONFIG === 'object') return sla.DEFAULT_SLA_CONFIG;
  if (sla.DEFAULT_ALLOWANCES && sla.DEFAULT_ALERT_POLICY) {
    return { allowancesBusinessHours: sla.DEFAULT_ALLOWANCES, alertPolicy: sla.DEFAULT_ALERT_POLICY };
  }
  throw new Error(
    'src/domain/sla.js exports no SLA defaults: expected defaultSlaConfig(), DEFAULT_SLA_CONFIG, ' +
      'or DEFAULT_ALLOWANCES with DEFAULT_ALERT_POLICY',
  );
}

/** A valid SLA configuration value, written out independently of the module's defaults. */
function validValue() {
  return {
    allowancesBusinessHours: {
      qas_submission: 9,
      qas_rework: 9,
      qa_lead_review: { critical: 2, high: 9, medium: 18, meets_standard: 18 },
      ops_coaching: 9,
      qa_lead_verification: 9,
    },
    alertPolicy: { dueSoonRemainingFraction: 0.5, followUpAfterOverdueBusinessHours: null },
  };
}

/** A valid value with the dotted `path` set to `v`. */
function withValue(path, v) {
  const value = validValue();
  const keys = path.split('.');
  let target = value;
  for (const key of keys.slice(0, -1)) target = target[key];
  target[keys[keys.length - 1]] = v;
  return value;
}

function expectAccepted(value) {
  const result = validateSlaConfig(value);
  expect(result.ok).toBe(true);
  expect(Object.keys(result.fields ?? {})).toEqual([]);
}

function expectRejectedAt(value, path) {
  const result = validateSlaConfig(value);
  expect(result.ok).toBe(false);
  expect(Object.keys(result.fields)).toEqual([path]);
  expect(typeof result.fields[path]).toBe('string');
  expect(result.fields[path].length).toBeGreaterThan(0);
}

describe('SLA configuration defaults', () => {
  // @spec SLA-ALLOW-004
  it('gives qas_submission, qas_rework, ops_coaching and qa_lead_verification 9 business hours each', () => {
    const { allowancesBusinessHours } = slaDefaults();
    for (const stage of FLAT_STAGES) {
      expect(allowancesBusinessHours[stage]).toBe(9);
    }
  });

  // @spec SLA-ALLOW-005
  it('keys qa_lead_review by effective severity: critical 2, high 9, medium 18, meets_standard 18', () => {
    expect(slaDefaults().allowancesBusinessHours.qa_lead_review).toEqual({
      critical: 2,
      high: 9,
      medium: 18,
      meets_standard: 18,
    });
  });

  // @spec SLA-ALLOW-004, SLA-ALLOW-005
  it('holds exactly the five stage allowances and no other stage', () => {
    expect(slaDefaults().allowancesBusinessHours).toEqual(EXPECTED_ALLOWANCES);
  });

  // @spec SLA-ALLOW-019
  it('sets the alert policy to dueSoonRemainingFraction 0.5 and followUpAfterOverdueBusinessHours null', () => {
    expect(slaDefaults().alertPolicy).toEqual(EXPECTED_ALERT_POLICY);
  });

  // @spec SLA-ALLOW-006, SLA-ALLOW-013, SLA-ALLOW-014
  it('passes its own validation', () => {
    const defaults = slaDefaults();
    expectAccepted({ allowancesBusinessHours: defaults.allowancesBusinessHours, alertPolicy: defaults.alertPolicy });
  });
});

describe('allowanceFor (Phase-1 allowanceForStage port)', () => {
  // @spec SLA-ALLOW-005, SLA-ALLOW-023, DATA-DOMAIN-011
  it('returns severity-specific allowances for QA Lead Review', () => {
    const config = slaDefaults();
    expect(allowanceFor('qa_lead_review', 'critical', config)).toBe(2);
    expect(allowanceFor('qa_lead_review', 'high', config)).toBe(9);
    expect(allowanceFor('qa_lead_review', 'medium', config)).toBe(18);
    expect(allowanceFor('qa_lead_review', 'meets_standard', config)).toBe(18);
  });

  // Changed from Phase-1 "falls back to 18 hours for an unrecognised
  // severity": the SLA design (Allowances; Decisions row "Allowance for an
  // unknown severity") makes it a defect that throws SlaError
  // INTEGRITY_VIOLATION and returns no fallback allowance.
  // @spec SLA-ALLOW-022, DATA-DOMAIN-011
  it('throws SlaError INTEGRITY_VIOLATION for an unrecognised QA Lead Review severity instead of falling back', () => {
    const config = slaDefaults();
    for (const severity of ['nonsense', 'Meets Standard', 'Critical', 'low', '', null, undefined]) {
      let caught = null;
      let returned;
      try {
        returned = allowanceFor('qa_lead_review', severity, config);
      } catch (error) {
        caught = error;
      }
      expect(returned, String(severity)).toBeUndefined();
      expect(caught, String(severity)).toBeInstanceOf(sla.SlaError);
      expect(caught.code, String(severity)).toBe('INTEGRITY_VIOLATION');
    }
  });

  // @spec SLA-ALLOW-004, SLA-ALLOW-023, DATA-DOMAIN-011
  it('returns flat allowances for non-review stages', () => {
    const config = slaDefaults();
    expect(allowanceFor('qas_submission', 'critical', config)).toBe(9);
    expect(allowanceFor('ops_coaching', 'critical', config)).toBe(9);
    expect(allowanceFor('qas_rework', null, config)).toBe(9);
    expect(allowanceFor('qa_lead_verification', null, config)).toBe(9);
  });

  // @spec SLA-ALLOW-007, SLA-ALLOW-023
  it('reads the allowance from the configuration it is given, not from the defaults', () => {
    const config = withValue('allowancesBusinessHours.qa_lead_review.critical', 3.5);
    config.allowancesBusinessHours.qas_rework = 12.25;
    expect(allowanceFor('qa_lead_review', 'critical', config)).toBe(3.5);
    expect(allowanceFor('qa_lead_review', 'high', config)).toBe(9);
    expect(allowanceFor('qas_rework', null, config)).toBe(12.25);
  });

  // @spec SLA-ALLOW-023
  it('ignores the severity for every stage other than qa_lead_review, unknown values included', () => {
    const config = withValue('allowancesBusinessHours.ops_coaching', 4.75);
    for (const severity of ['critical', 'meets_standard', 'nonsense', null, undefined]) {
      expect(allowanceFor('ops_coaching', severity, config), String(severity)).toBe(4.75);
      expect(allowanceFor('qas_submission', severity, config), String(severity)).toBe(9);
    }
  });
});

describe('validateSlaConfig: stage allowances', () => {
  // @spec SLA-ALLOW-006
  it.each(ALLOWANCE_PATHS)('accepts 0.25 and 90 business hours at %s', (path) => {
    expectAccepted(withValue(path, 0.25));
    expectAccepted(withValue(path, 90));
  });

  // @spec SLA-ALLOW-006
  it('accepts any quarter-hour step between the bounds', () => {
    expectAccepted(withValue('allowancesBusinessHours.qas_submission', 0.5));
    expectAccepted(withValue('allowancesBusinessHours.qas_submission', 0.75));
    expectAccepted(withValue('allowancesBusinessHours.qa_lead_review.critical', 1.25));
    expectAccepted(withValue('allowancesBusinessHours.qa_lead_review.meets_standard', 89.75));
  });

  // @spec SLA-ALLOW-006
  it.each(ALLOWANCE_PATHS)('rejects 0 at %s', (path) => {
    expectRejectedAt(withValue(path, 0), path);
  });

  // @spec SLA-ALLOW-006
  it.each(ALLOWANCE_PATHS)('rejects -1 at %s', (path) => {
    expectRejectedAt(withValue(path, -1), path);
  });

  // @spec SLA-ALLOW-006
  it.each(ALLOWANCE_PATHS)('rejects 0.1, which is not a quarter-hour step, at %s', (path) => {
    expectRejectedAt(withValue(path, 0.1), path);
  });

  // @spec SLA-ALLOW-006
  it.each(ALLOWANCE_PATHS)('rejects 90.25, above the 90-hour maximum, at %s', (path) => {
    expectRejectedAt(withValue(path, 90.25), path);
  });

  // @spec SLA-ALLOW-006
  it('rejects a value that is not a number at the stage path', () => {
    expectRejectedAt(withValue('allowancesBusinessHours.ops_coaching', '9'), 'allowancesBusinessHours.ops_coaching');
    expectRejectedAt(
      withValue('allowancesBusinessHours.qa_lead_review.high', null),
      'allowancesBusinessHours.qa_lead_review.high',
    );
  });

  // @spec SLA-ALLOW-006
  it('reports every failing stage path at once', () => {
    const value = withValue('allowancesBusinessHours.qas_submission', 0);
    value.allowancesBusinessHours.qa_lead_review.critical = 90.25;
    const result = validateSlaConfig(value);
    expect(result.ok).toBe(false);
    expect(Object.keys(result.fields).sort()).toEqual([
      'allowancesBusinessHours.qa_lead_review.critical',
      'allowancesBusinessHours.qas_submission',
    ]);
  });
});

describe('validateSlaConfig: alert policy', () => {
  // @spec SLA-ALLOW-013
  it('accepts a Due Soon fraction of 1, the upper bound, and the 0.5 default', () => {
    expectAccepted(withValue(FRACTION_PATH, 1));
    expectAccepted(withValue(FRACTION_PATH, 0.5));
  });

  // @spec SLA-ALLOW-013
  it('rejects a Due Soon fraction of 0, which must be greater than 0', () => {
    expectRejectedAt(withValue(FRACTION_PATH, 0), FRACTION_PATH);
  });

  // @spec SLA-ALLOW-013
  it('rejects a Due Soon fraction of 1.01, above 1', () => {
    expectRejectedAt(withValue(FRACTION_PATH, 1.01), FRACTION_PATH);
  });

  // @spec SLA-ALLOW-013
  it('rejects a negative Due Soon fraction', () => {
    expectRejectedAt(withValue(FRACTION_PATH, -0.5), FRACTION_PATH);
  });

  // @spec SLA-ALLOW-014
  it('accepts a follow-up offset of null, 0.25 and 90 business hours', () => {
    expectAccepted(withValue(FOLLOW_UP_PATH, null));
    expectAccepted(withValue(FOLLOW_UP_PATH, 0.25));
    expectAccepted(withValue(FOLLOW_UP_PATH, 90));
  });

  // @spec SLA-ALLOW-014
  it('rejects a follow-up offset of 0, which must be positive', () => {
    expectRejectedAt(withValue(FOLLOW_UP_PATH, 0), FOLLOW_UP_PATH);
  });

  // @spec SLA-ALLOW-014
  it('rejects a follow-up offset of 90.5, above the 90-hour maximum', () => {
    expectRejectedAt(withValue(FOLLOW_UP_PATH, 90.5), FOLLOW_UP_PATH);
  });

  // @spec SLA-ALLOW-014
  it('rejects a follow-up offset of 0.1, which is not a quarter-hour step', () => {
    expectRejectedAt(withValue(FOLLOW_UP_PATH, 0.1), FOLLOW_UP_PATH);
  });
});
