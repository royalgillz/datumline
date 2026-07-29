// SLA's effective severity in the shared domain module (src/domain/sla.js,
// sub-slice 2c part): `computeEffectiveSeverity(versionSnapshot)` and
// `SlaError`.
//
// Expected behavior comes from docs/intent/sla/sla-design.md, "Allowances and
// Alert Thresholds", Allowances: effective severity is "the worse of the score
// classification and the highest selected flag severity, forced to `critical`
// when any Critical Failure flag is selected"; "`computeEffectiveSeverity`
// therefore treats a version without a classification as a defect: it throws
// `SlaError` with code `INTEGRITY_VIOLATION`" (Decisions & Alternatives row
// "Severity of a version without a classification"). The version snapshot
// shape comes from docs/intent/evaluation-workflow/evaluation-workflow-design.md
// (`versions[]` carries `content` and `scoreClassification`; `content.flags` is
// an object keyed by selected flag code with server-set `kind` and `severity`;
// classification and severity keys are `meets_standard`, `medium`, `high`,
// `critical`) and from the master-data design (flag `kind` is `red_flag` or
// `critical_failure`; a `critical_failure` is always `critical`). Severity
// order, least to most severe: meets_standard, medium, high, critical.
// Module contract: SLA design, Code modules (`src/domain/sla.js`, sub-slice
// 2c), and data-platform design, Module Map (slice 2).
//
// Characterization port (data-platform design, Shared Domain Module, P-35) of
// the 5 Phase-1 tests in docs/reference/phase1-libs/tests/slaEngine.test.js
// (describe "computeEffectiveSeverity"). The port adapts inputs to the EVAL
// version snapshot (a classification key string instead of `{ key }`, flags
// in `content.flags` keyed by code with `kind` and `severity` instead of the
// `redFlags` and `criticalFlags` arrays with `severitySnapshot`) and returns
// severity keys instead of display labels. Four keep their expected values.
// "defaults to Meets Standard with no classification or flags" is changed,
// naming the SLA design: a version without a classification throws `SlaError`
// with code `INTEGRITY_VIOLATION` instead of defaulting to Meets Standard.
//
// Retired, naming the SLA design: the 2 Phase-1 tests of
// `normalizeSeverityLabel` ("normalises known labels case-insensitively" and
// "returns null for unknown or empty input"). The SLA design and the Module
// Map list no such export: stored classifications and flag severities are
// already lower_snake_case keys, and display labels live in the workspace UI
// label maps, so the shared module has no label normalization to test.
//
// Not asserted, because no design or spec fixes it: the result for a
// classification or flag severity outside the four keys, whether a version
// with no classification but a selected Critical Failure throws or returns
// `critical`, the `SlaError` message text, and any further `SlaError`
// properties beyond `code`.
//
// Test data only: flag codes are made up.
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';
import { SlaError, computeEffectiveSeverity } from '../../src/domain/sla.js';

/** A selected Red Flag of the given severity, as EVAL stores it in `content.flags`. */
function redFlag(severity) {
  return { evidenceTimestamp: '04:35', comment: 'Test evidence comment.', commentSnippet: null, kind: 'red_flag', severity, nameSnapshot: 'Test red flag' };
}

/** A selected Critical Failure, as EVAL stores it in `content.flags`. */
function criticalFailure(severity = 'critical') {
  return { evidenceTimestamp: '07:10', comment: 'Test evidence comment.', commentSnippet: null, kind: 'critical_failure', severity, nameSnapshot: 'Test critical failure' };
}

/** A content version snapshot with the given classification and selected flags. */
function version(scoreClassification, flags = {}) {
  return {
    id: 'VER-01J0000000000000000000000A',
    versionNumber: 1,
    programCode: 'HAVEN',
    content: { flags },
    score: null,
    scoreClassification,
    effectiveSeverity: null,
  };
}

/** The error `fn` throws, or null when it returns. */
function thrownBy(fn) {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return null;
}

describe('computeEffectiveSeverity (Phase-1 port)', () => {
  // @spec SLA-ALLOW-021, DATA-DOMAIN-011
  it('throws SlaError INTEGRITY_VIOLATION for a version with no classification (SLA design; Phase-1 defaulted to Meets Standard)', () => {
    const error = thrownBy(() => computeEffectiveSeverity(version(null)));
    expect(error).toBeInstanceOf(SlaError);
    expect(error.code).toBe('INTEGRITY_VIOLATION');
  });

  // @spec SLA-ALLOW-008, DATA-DOMAIN-011
  it('uses the score classification when no flags are selected', () => {
    expect(computeEffectiveSeverity(version('high'))).toBe('high');
  });

  // @spec SLA-ALLOW-008, DATA-DOMAIN-011
  it('escalates to the worst flag severity', () => {
    const result = computeEffectiveSeverity(version('medium', { 'RF-01': redFlag('high'), 'RF-02': redFlag('medium') }));
    expect(result).toBe('high');
  });

  // @spec SLA-ALLOW-008, DATA-DOMAIN-011
  it('never downgrades below the score classification', () => {
    expect(computeEffectiveSeverity(version('high', { 'RF-02': redFlag('medium') }))).toBe('high');
  });

  // @spec SLA-ALLOW-009, DATA-DOMAIN-011
  it('forces critical when any Critical Failure flag is selected, whatever its stored severity', () => {
    // Phase-1 kept the Critical Failure's severity empty to show that the
    // kind alone forces critical; the port keeps that input.
    expect(computeEffectiveSeverity(version('meets_standard', { 'CF-01': criticalFailure(null) }))).toBe('critical');
  });
});

describe('computeEffectiveSeverity', () => {
  // @spec SLA-ALLOW-008
  it('returns each classification key unchanged when no flags are selected', () => {
    expect(computeEffectiveSeverity(version('meets_standard'))).toBe('meets_standard');
    expect(computeEffectiveSeverity(version('medium'))).toBe('medium');
    expect(computeEffectiveSeverity(version('high'))).toBe('high');
    expect(computeEffectiveSeverity(version('critical'))).toBe('critical');
  });

  // @spec SLA-ALLOW-008
  it('takes the classification when it is worse than every selected Red Flag', () => {
    expect(computeEffectiveSeverity(version('critical', { 'RF-01': redFlag('medium'), 'RF-02': redFlag('high') }))).toBe('critical');
  });

  // @spec SLA-ALLOW-008
  it('takes a critical Red Flag over a meets_standard classification without a Critical Failure', () => {
    expect(computeEffectiveSeverity(version('meets_standard', { 'RF-03': redFlag('critical') }))).toBe('critical');
  });

  // @spec SLA-ALLOW-008
  it('raises meets_standard to medium for a medium Red Flag', () => {
    expect(computeEffectiveSeverity(version('meets_standard', { 'RF-02': redFlag('medium') }))).toBe('medium');
  });

  // @spec SLA-ALLOW-009
  it('returns critical for a selected Critical Failure alongside lower Red Flags and a medium classification', () => {
    const flags = { 'RF-02': redFlag('medium'), 'CF-01': criticalFailure(), 'RF-01': redFlag('high') };
    expect(computeEffectiveSeverity(version('medium', flags))).toBe('critical');
  });

  // @spec SLA-ALLOW-009
  it('returns critical for a Critical Failure on a high classification', () => {
    expect(computeEffectiveSeverity(version('high', { 'CF-02': criticalFailure() }))).toBe('critical');
  });

  // @spec SLA-ALLOW-021
  it('throws SlaError INTEGRITY_VIOLATION when the scoreClassification key is absent', () => {
    const snapshot = version(null, { 'RF-01': redFlag('high') });
    delete snapshot.scoreClassification;
    const error = thrownBy(() => computeEffectiveSeverity(snapshot));
    expect(error).toBeInstanceOf(SlaError);
    expect(error).toBeInstanceOf(Error);
    expect(error.code).toBe('INTEGRITY_VIOLATION');
  });

  // @spec SLA-ALLOW-021
  it('does not guess a severity from the selected flags when the classification is missing', () => {
    const error = thrownBy(() => computeEffectiveSeverity(version(null, { 'RF-01': redFlag('high'), 'RF-02': redFlag('medium') })));
    expect(error).toBeInstanceOf(SlaError);
    expect(error.code).toBe('INTEGRITY_VIOLATION');
  });
});
