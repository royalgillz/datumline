// RPT quality metrics in the shared reporting module (src/domain/metrics.js):
// evaluations.submitted, quality.evaluations, quality.awaiting_validation,
// quality.avg_score, quality.classification_mix, quality.meets_rate, the Red
// Flag and Critical Failure rates and occurrences, and quality.flags_by_code.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Reporting Model: Populations, The counting rule, Period basis; Metric
// Catalog: Quality) and RECUR's deriveOccurrences (src/domain/recurrence.js).
// Module contract: decision G22 of docs/research/slice3/decisions-3.md.
//
// Contract: computeMetrics, drillRows and the snapshot shape are those of
// tests/helpers/server/rpt-domain-fixtures.js (valueOf, drillAt, snapshotOf),
// read through figure() and drill() below. Beyond it, the tests fix:
//   - catalog params are named after the bracket in the catalog key:
//     classification_mix[classification] takes { classification },
//     flags_by_code[flagCode] takes { flagCode };
//   - a split figure carries split: { <bucket>: count } and its drill takes
//     the bucket as group (as in metrics-work-counts.test.js);
//   - a figure that names one flag carries label (the flag name);
//   - evaluation drill rows carry the evaluation id (score rows add score);
//     occurrence rows carry flagCode, flagNameSnapshot and evaluationIds
//     (every contributing evaluation ID).
// Rate values are not asserted (their scale belongs to the MetricValue
// contract); their numerator and denominator are.
//
// Period: September 2026 (custom preset). Program HAVEN, zone
// America/New_York.
//
// Test data only: every MRN, name and identifier below is made up.
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';

import {
  actorOf,
  CN_A,
  CN_B,
  drillAt,
  evaluationIdsOf,
  flagSnapshot,
  OTHER_PROGRAM_CODE,
  PROGRAM_CODE,
  rptContent,
  rptEvaluation,
  rptVersion,
  snapshotOf,
  valueOf,
} from '../helpers/server/rpt-domain-fixtures.js';

const SEPTEMBER = Object.freeze({ preset: 'custom', fromDate: '2026-09-01', toDate: '2026-09-30' });
const AUGUST = Object.freeze({ preset: 'custom', fromDate: '2026-08-01', toDate: '2026-08-31' });
const OCTOBER = Object.freeze({ preset: 'custom', fromDate: '2026-10-01', toDate: '2026-10-31' });

// ---------------------------------------------------------------------------
// Fixture builders

/** A version with its own score snapshot; content options are rptContent's. */
function version(n, { score = 94, classification = 'meets_standard', programCode = PROGRAM_CODE, ...contentOpts } = {}) {
  return rptVersion(n, { programCode, content: rptContent(contentOpts), score, scoreClassification: classification, effectiveSeverity: classification });
}

const call = (mrn, encounterLocal) => ({ mrn, encounterLocal });

/**
 * The quality set (period September 2026):
 *   EV-101 counted, 92 meets_standard, no flags
 *   EV-102 counted, 70 high, RF-04 + CF-01, call A
 *   EV-103 counted, 72 high, RF-04 + CF-01, call A again (a duplicate audit)
 *   EV-104 counted, 60 critical, RF-04 + RF-07 + CF-01, call B
 *   EV-105 submitted, never validated (awaiting first validation), RF-07
 *   EV-106 resubmitted after a validated version was returned (awaiting
 *          revalidation); v1 dated in August, v2 (latest) in September
 *   EV-107 draft, never submitted
 *   EV-108 counted, dated in August, RF-04
 *   EV-109 counted, v1 80 medium dated in September; the working copy and the
 *          record-level score fields say otherwise (October, RF-07, 50, critical)
 */
function qualitySet() {
  return [
    rptEvaluation({ id: 'EV-101', versions: [version(1, { score: 92, ...call('TST-0101-0001', '2026-09-03T10:00') })] }),
    rptEvaluation({ id: 'EV-102', versions: [version(1, { score: 70, classification: 'high', flags: ['RF-04', 'CF-01'], ...call('TST-0102-0001', '2026-09-05T11:00') })] }),
    rptEvaluation({ id: 'EV-103', versions: [version(1, { score: 72, classification: 'high', flags: ['RF-04', 'CF-01'], ...call('TST-0102-0001', '2026-09-05T11:00') })] }),
    rptEvaluation({
      id: 'EV-104',
      versions: [version(1, { score: 60, classification: 'critical', flags: ['RF-04', 'RF-07', 'CF-01'], ...call('TST-0104-0001', '2026-09-10T09:15') })],
    }),
    rptEvaluation({ id: 'EV-105', status: 'submitted', versions: [version(1, { score: 88, flags: ['RF-07'], ...call('TST-0105-0001', '2026-09-12T14:00') })] }),
    rptEvaluation({
      id: 'EV-106',
      status: 'submitted',
      counted: false,
      validatedVersionNumber: 1,
      versions: [
        version(1, { score: 81, classification: 'medium', ...call('TST-0106-0001', '2026-08-30T10:00') }),
        version(2, { score: 86, ...call('TST-0106-0001', '2026-09-15T10:00') }),
      ],
    }),
    rptEvaluation({ id: 'EV-107', status: 'draft', versions: [], workingContent: rptContent(call('TST-0107-0001', '2026-09-18T10:00')) }),
    rptEvaluation({ id: 'EV-108', versions: [version(1, { score: 40, classification: 'critical', flags: ['RF-04'], ...call('TST-0108-0001', '2026-08-28T10:00') })] }),
    rptEvaluation({
      id: 'EV-109',
      versions: [version(1, { score: 80, classification: 'medium', ...call('TST-0109-0001', '2026-09-20T10:00') })],
      workingContent: rptContent({ ...call('TST-0109-9999', '2026-10-02T10:00'), flags: ['RF-07'] }),
      score: 50,
      scoreClassification: 'critical',
      effectiveSeverity: 'critical',
    }),
  ];
}

const admin = () => actorOf('admin');

function figure(key, params = {}, evaluations = qualitySet(), period = SEPTEMBER, programCodes) {
  return valueOf(key, snapshotOf({ evaluations }), admin(), { params, period, programCodes });
}

function drill(key, params, part, { evaluations = qualitySet(), group, period = SEPTEMBER } = {}) {
  return drillAt({ key, params, part, ...(group ? { group } : {}), ...period }, snapshotOf({ evaluations }), admin());
}

const occurrenceIdsOf = (rows) => rows.map((row) => [...row.evaluationIds].sort().join('+')).sort();

// ---------------------------------------------------------------------------

describe('evaluations.submitted', () => {
  // @spec RPT-QUAL-001
  it('counts submitted evaluations in any status dated in the period, drilling to them', () => {
    expect(figure('evaluations.submitted')).toMatchObject({ key: 'evaluations.submitted', unit: 'count', value: 7 });

    const rows = drill('evaluations.submitted', {}, 'population');
    expect(rows).toHaveLength(7);
    // EV-107 is a draft (never submitted) and EV-108 is dated in August; EV-106
    // is dated by its latest version (September), not its validated v1.
    expect(evaluationIdsOf(rows)).toEqual(['EV-101', 'EV-102', 'EV-103', 'EV-104', 'EV-105', 'EV-106', 'EV-109']);
  });

  // @spec RPT-QUAL-001
  it('dates an uncounted evaluation by its latest version, so August leaves out EV-106', () => {
    expect(evaluationIdsOf(drill('evaluations.submitted', {}, 'population', { period: AUGUST }))).toEqual(['EV-108']);
  });
});

describe('quality.evaluations', () => {
  // @spec RPT-QUAL-002
  it('counts only counted evaluations dated in the period by their counted version, drilling to them', () => {
    expect(figure('quality.evaluations')).toMatchObject({ unit: 'count', value: 5 });
    // EV-109 is dated by its counted v1 (September), not its October working copy.
    expect(evaluationIdsOf(drill('quality.evaluations', {}, 'population'))).toEqual(['EV-101', 'EV-102', 'EV-103', 'EV-104', 'EV-109']);
  });

  // @spec RPT-QUAL-002
  it('never reads the working copy for the date key', () => {
    expect(figure('quality.evaluations', {}, qualitySet(), OCTOBER).value).toBe(0);
  });
});

describe('quality.awaiting_validation', () => {
  // @spec RPT-QUAL-003
  it('counts submitted evaluations in the period whose countedVersion is null, drilling to them', () => {
    expect(figure('quality.awaiting_validation')).toMatchObject({ unit: 'count', value: 2 });
    expect(evaluationIdsOf(drill('quality.awaiting_validation', {}, 'population'))).toEqual(['EV-105', 'EV-106']);
  });

  // @spec RPT-QUAL-004
  it('splits never-validated from validated-then-removed evaluations', () => {
    expect(figure('quality.awaiting_validation').split).toEqual({ awaiting_first_validation: 1, awaiting_revalidation: 1 });
    expect(evaluationIdsOf(drill('quality.awaiting_validation', {}, 'population', { group: 'awaiting_first_validation' }))).toEqual(['EV-105']);
    expect(evaluationIdsOf(drill('quality.awaiting_validation', {}, 'population', { group: 'awaiting_revalidation' }))).toEqual(['EV-106']);
  });

  // @spec RPT-QUAL-004
  it('treats a return at the first review as awaiting first validation', () => {
    const returnedAtFirstReview = rptEvaluation({ id: 'EV-110', status: 'returned', versions: [version(1, call('TST-0110-0001', '2026-09-22T10:00'))] });
    expect(figure('quality.awaiting_validation', {}, [returnedAtFirstReview]).split).toEqual({ awaiting_first_validation: 1, awaiting_revalidation: 0 });
  });

  // @spec RPT-QUAL-014
  it('is computed for the same period, programs and filters as a quality figure, with a drill-down', () => {
    // The page-level half (every Insights page showing a quality metric also
    // shows this figure) is asserted where the InsightsBundle is built.
    const otherProgram = rptEvaluation({
      id: 'EV-301',
      programCode: OTHER_PROGRAM_CODE,
      status: 'submitted',
      versions: [version(1, { programCode: OTHER_PROGRAM_CODE, ...call('TST-0301-0001', '2026-09-08T10:00') })],
    });
    const set = [...qualitySet(), otherProgram];
    const quality = figure('quality.avg_score', {}, set, SEPTEMBER, [PROGRAM_CODE]);
    const awaiting = figure('quality.awaiting_validation', {}, set, SEPTEMBER, [PROGRAM_CODE]);

    for (const field of ['fromDate', 'toDate', 'programCodes', 'periodBasis']) expect(awaiting.basis[field], field).toEqual(quality.basis[field]);
    expect(awaiting.value).toBe(2);
    expect(awaiting.drill.parts).toEqual(['population']);
    expect(figure('quality.awaiting_validation', {}, set).value).toBe(3);
  });
});

describe('quality.avg_score', () => {
  // @spec RPT-QUAL-005
  it('is the mean of the counted version score snapshots in the period, drilling to them with scores', () => {
    const value = figure('quality.avg_score');
    // 92, 70, 72, 60 and EV-109's counted 80 (its record-level 50 is never read).
    expect(value).toMatchObject({ unit: 'score', n: 5 });
    expect(value.value).toBeCloseTo(74.8, 10);

    const rows = drill('quality.avg_score', {}, 'population');
    expect(Object.fromEntries(rows.map((r) => [r.id, r.score]))).toEqual({ 'EV-101': 92, 'EV-102': 70, 'EV-103': 72, 'EV-104': 60, 'EV-109': 80 });
  });

  // @spec RPT-QUAL-006, RPT-VALUE-023
  it('excludes a counted evaluation with no numeric score as no_score, never as 0', () => {
    const noScore = rptEvaluation({ id: 'EV-111', versions: [{ ...version(1, call('TST-0111-0001', '2026-09-24T10:00')), score: null }] });
    const set = [
      rptEvaluation({ id: 'EV-112', versions: [version(1, { score: 90, ...call('TST-0112-0001', '2026-09-02T10:00') })] }),
      rptEvaluation({ id: 'EV-113', versions: [version(1, { score: 80, ...call('TST-0113-0001', '2026-09-03T10:00') })] }),
      noScore,
    ];
    const value = figure('quality.avg_score', {}, set);
    expect(value.value).toBe(85);
    expect(value.n).toBe(2);
    expect(value.excluded.no_score).toBe(1);
    expect(evaluationIdsOf(drill('quality.avg_score', {}, 'population', { evaluations: set }))).toEqual(['EV-112', 'EV-113']);
  });

  // The schema defect used here is a counted version whose score
  // classification is not one of EVAL's classification keys; every other
  // field is valid, so no other exclusion reason applies.
  // @spec RPT-VALUE-023
  it('excludes a counted version that fails its schema as invalid_record without throwing', () => {
    const invalid = rptEvaluation({
      id: 'EV-114',
      versions: [{ ...version(1, { score: 75, ...call('TST-0114-0001', '2026-09-25T10:00') }), scoreClassification: 'not_a_classification' }],
    });
    const set = [...qualitySet(), invalid];
    for (const key of ['quality.evaluations', 'quality.avg_score']) {
      let value;
      expect(() => {
        value = figure(key, {}, set);
      }, key).not.toThrow();
      expect(value.excluded.invalid_record, key).toBe(1);
      expect(evaluationIdsOf(drill(key, {}, 'population', { evaluations: set })), key).not.toContain('EV-114');
    }
    expect(figure('quality.evaluations', {}, set).value).toBe(5);
  });
});

describe('quality.classification_mix and quality.meets_rate', () => {
  // @spec RPT-QUAL-007
  it('divides counted evaluations of one snapshot classification by counted evaluations, with both drill lists', () => {
    const value = figure('quality.classification_mix', { classification: 'high' });
    expect(value).toMatchObject({ unit: 'rate', numerator: 2, denominator: 5 });
    expect(value.drill.parts).toEqual(['numerator', 'denominator']);
    expect(evaluationIdsOf(drill('quality.classification_mix', { classification: 'high' }, 'numerator'))).toEqual(['EV-102', 'EV-103']);
    expect(evaluationIdsOf(drill('quality.classification_mix', { classification: 'high' }, 'denominator'))).toEqual(['EV-101', 'EV-102', 'EV-103', 'EV-104', 'EV-109']);
  });

  // @spec RPT-QUAL-007
  it('reads the counted version classification, not the record-level one', () => {
    expect(figure('quality.classification_mix', { classification: 'medium' })).toMatchObject({ numerator: 1, denominator: 5 });
    expect(evaluationIdsOf(drill('quality.classification_mix', { classification: 'critical' }, 'numerator'))).toEqual(['EV-104']);
  });

  // @spec RPT-QUAL-008
  it('equals quality.classification_mix[meets_standard]', () => {
    const meets = figure('quality.meets_rate');
    const mix = figure('quality.classification_mix', { classification: 'meets_standard' });
    expect(meets).toMatchObject({ numerator: 1, denominator: 5 });
    for (const field of ['value', 'numerator', 'denominator', 'display']) expect(meets[field], field).toEqual(mix[field]);
  });
});

describe('Red Flag and Critical Failure rates', () => {
  // @spec RPT-QUAL-009
  it('counts each counted evaluation with at least one snapshot Red Flag once, per evaluation', () => {
    // EV-104 carries two Red Flags and counts once; the duplicate audits EV-102
    // and EV-103 each count (rates stay per evaluation).
    expect(figure('quality.red_flag_rate')).toMatchObject({ unit: 'rate', numerator: 3, denominator: 5 });
    expect(evaluationIdsOf(drill('quality.red_flag_rate', {}, 'numerator'))).toEqual(['EV-102', 'EV-103', 'EV-104']);
    expect(drill('quality.red_flag_rate', {}, 'denominator')).toHaveLength(5);
  });

  // @spec RPT-QUAL-011
  it('counts each counted evaluation with at least one snapshot Critical Failure once', () => {
    expect(figure('quality.critical_failure_rate')).toMatchObject({ unit: 'rate', numerator: 3, denominator: 5 });
    expect(evaluationIdsOf(drill('quality.critical_failure_rate', {}, 'numerator'))).toEqual(['EV-102', 'EV-103', 'EV-104']);
    expect(evaluationIdsOf(drill('quality.critical_failure_rate', {}, 'denominator'))).toEqual(['EV-101', 'EV-102', 'EV-103', 'EV-104', 'EV-109']);
  });

  // @spec RPT-QUAL-009, RPT-QUAL-011
  it('reads flags only from the counted version snapshot', () => {
    // EV-109's working copy carries RF-07; its counted v1 carries no flag.
    expect(evaluationIdsOf(drill('quality.red_flag_rate', {}, 'numerator'))).not.toContain('EV-109');
  });
});

describe('Red Flag and Critical Failure occurrences', () => {
  // @spec RPT-QUAL-010
  it('deduplicates Red Flag occurrences by call, one drill row per occurrence listing every contributing evaluation', () => {
    // Call A (EV-102 and EV-103) RF-04 once, EV-104 RF-04 and RF-07; EV-105
    // (not counted) and EV-108 (August) add nothing.
    expect(figure('quality.red_flag_occurrences')).toMatchObject({ unit: 'count', value: 3 });
    const rows = drill('quality.red_flag_occurrences', {}, 'population');
    expect(rows).toHaveLength(3);
    expect(occurrenceIdsOf(rows)).toEqual(['EV-102+EV-103', 'EV-104', 'EV-104']);
    expect(rows.map((r) => r.flagCode).sort()).toEqual(['RF-04', 'RF-04', 'RF-07']);
  });

  // @spec RPT-QUAL-012
  it('deduplicates Critical Failure occurrences by call the same way', () => {
    expect(figure('quality.critical_failure_occurrences')).toMatchObject({ unit: 'count', value: 2 });
    const rows = drill('quality.critical_failure_occurrences', {}, 'population');
    expect(occurrenceIdsOf(rows)).toEqual(['EV-102+EV-103', 'EV-104']);
    expect(rows.every((r) => r.flagCode === 'CF-01')).toBe(true);
  });

  // @spec RPT-QUAL-010
  it('attributes an occurrence to the Care Navigator of the counted version after a correction', () => {
    const corrected = rptEvaluation({
      id: 'EV-120',
      versions: [
        version(1, { flags: ['RF-04'], careNavigatorId: CN_A, ...call('TST-0120-0001', '2026-09-09T10:00') }),
        rptVersion(2, { reasonKey: 'care_navigator_corrected', content: rptContent({ flags: ['RF-04'], careNavigatorId: CN_B, ...call('TST-0120-0001', '2026-09-09T10:00') }) }),
      ],
      validationBasis: 'correction',
    });
    // Counted at v2, the call is CN_B's, so it no longer joins CN_A's
    // identical call on EV-121: two occurrences, not one.
    const sameCallForA = rptEvaluation({ id: 'EV-121', versions: [version(1, { flags: ['RF-04'], careNavigatorId: CN_A, ...call('TST-0120-0001', '2026-09-09T10:00') })] });
    expect(figure('quality.red_flag_occurrences', {}, [corrected, sameCallForA]).value).toBe(2);
  });
});

describe('quality.flags_by_code', () => {
  // @spec RPT-QUAL-013
  it('counts deduplicated occurrences of one flag code, drilling to one row per occurrence', () => {
    expect(figure('quality.flags_by_code', { flagCode: 'RF-04' })).toMatchObject({ unit: 'count', value: 2 });
    expect(occurrenceIdsOf(drill('quality.flags_by_code', { flagCode: 'RF-04' }, 'population'))).toEqual(['EV-102+EV-103', 'EV-104']);
    expect(figure('quality.flags_by_code', { flagCode: 'RF-07' }).value).toBe(1);
  });

  // @spec RPT-QUAL-013
  it('names the flag by the counted version nameSnapshot, for a renamed or retired flag', () => {
    const renamed = rptEvaluation({
      id: 'EV-130',
      versions: [version(1, { flags: { 'RF-04': flagSnapshot('RF-04', { nameSnapshot: 'Missed booking (earlier name)' }) }, ...call('TST-0130-0001', '2026-09-11T10:00') })],
      workingContent: rptContent({ flags: { 'RF-04': flagSnapshot('RF-04', { nameSnapshot: 'Follow-up booking missed' }) }, ...call('TST-0130-0001', '2026-09-11T10:00') }),
    });
    // The snapshot holds no flag library: the name comes from the counted version alone.
    const value = figure('quality.flags_by_code', { flagCode: 'RF-04' }, [renamed]);
    expect(value).toMatchObject({ value: 1, label: 'Missed booking (earlier name)' });
    const rows = drill('quality.flags_by_code', { flagCode: 'RF-04' }, 'population', { evaluations: [renamed] });
    expect(rows).toEqual([expect.objectContaining({ flagCode: 'RF-04', flagNameSnapshot: 'Missed booking (earlier name)', evaluationIds: ['EV-130'] })]);
  });
});

// Walkthrough S15: the backlog of evaluations not yet validated is read today, so it is not compared with an earlier period.
describe('quality.awaiting_validation comparison', () => {
  // @spec RPT-QUAL-015
  it('carries no comparison, while a counted quality figure keeps one', () => {
    expect(figure('quality.awaiting_validation').comparison).toBeNull();
    expect(figure('quality.evaluations').comparison).not.toBeNull();
  });
});
