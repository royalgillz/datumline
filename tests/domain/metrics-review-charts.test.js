// The chart contracts of the two slice-5 review charts in the shared
// reporting module (src/domain/metrics.js, decision G110 of
// docs/research/slice5/decisions-5.md): the chart keys `return_reasons`
// (Why work is returned) and `ratings_changed` (Ratings changed in review,
// by rubric), their row shapes, their headline templates naming rubric
// codes only, and the plain-name fallback.
//
// Staged under tests/_pending/domain/; the 5a pre-flight moves it to
// tests/domain/, so the imports below are relative to that final place.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Why work is returned; Ratings changed in review; Charts: chart grammar and
// the Charts table rows of the two charts) and decisions G110 and G111.
//
// Contract the tests fix where the designs leave the shape open:
//   - `chartFor(chartKey, request, snapshot, actor, { now, timezone })`
//     returns `{ key, name, headline, subtitle, drillScope, ...figures }` as
//     for every chart (RPT-CHART-032);
//   - `return_reasons` adds `rows: [{ reasonCode, label, alsoRecordedAs,
//     figure, cumulativeShare }]` (figure the review.return_reasons
//     MetricValue of the code; rows with a count only, in descending count,
//     ties by code; cumulativeShare the running citation sum over
//     citationCount, a fraction from 0 to 1), `returnCount` (returns with a
//     code in the period), `citationCount` (the sum of the row counts),
//     `excluded` (the figures' exclusions, `{ no_reason_code }`) and
//     `targetSplit: [{ groupKey, groupLabel, figure }]` (rubric_ambiguous by
//     target, through the `target` grouping);
//   - `ratings_changed` adds `rows: [{ rubricCode, label, changed,
//     withinOne, kappa }]`, the three MetricValues of the rubric code, one
//     row per rubric code with a rating pair in the period, in descending
//     share changed, ties by code;
//   - headlines: "{label} was the most common return reason (x of y
//     returns)" and "Ratings changed most often for {rubric code}:
//     {display}", `display` being the changed figure's display; null (the
//     plain name is the title) when nothing in the period can be stated
//     (RPT-CHART-005), and never a rubric nameSnapshot or any evaluation text.
//
// Specs: RPT-CHART-040 (chart keys), 041 and 042 (rows), 043 and 044
// (headlines), beside the metric specs each chart's rows carry.
//
// Program HAVEN and the viewer run on America/New_York (EDT, UTC-4, in
// September 2026).
//
// Test data only: every MRN, name and identifier below is made up.
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';

import { CHART_KEYS, chartFor } from '../../src/domain/metrics.js';
import { actorOf, AS_OF_ISO, resultEntry, reviewDecision, rptContent, rptEvaluation, rptVersion, snapshotOf, TIMEZONE, USERS } from '../helpers/server/rpt-domain-fixtures.js';

const AT = Object.freeze({ now: AS_OF_ISO, timezone: TIMEZONE });
const REQUEST = Object.freeze({ page: 'overview', preset: 'custom', fromDate: '2026-09-01', toDate: '2026-09-30' });
const EMPTY_REQUEST = Object.freeze({ page: 'overview', preset: 'custom', fromDate: '2026-07-01', toDate: '2026-07-31' });
const HEADER_PATH = 'content.encounterTypeId';
const L1_NAME = 'Greeting and verification';
const L2_NAME = 'Needs assessment';
const L3_NAME = 'Closing summary';

const noon = (date) => `${date}T16:00:00.000Z`;
let serial = 9100;
const next = () => (serial += 1);

function content(id, { l1 = 4, l2 = 4, l3, l1Name = L1_NAME } = {}) {
  return rptContent({
    mrn: `TST-${id.slice(3)}-0001`,
    encounterLocal: '2026-09-01T10:00',
    results: {
      L1: resultEntry(l1, { nameSnapshot: l1Name }),
      L2: resultEntry(l2, { nameSnapshot: L2_NAME }),
      ...(l3 === undefined ? {} : { L3: resultEntry(l3, { nameSnapshot: L3_NAME }) }),
    },
  });
}

function returned(decidedAtIso, codes, versionNumber = 1) {
  return { ...reviewDecision(next(), 'returned_for_rework', { versionNumber, decidedAtIso }), returnReasonCodes: codes.map(([code, labelSnapshot, target = null]) => ({ code, labelSnapshot, target })) };
}

const returnedEvaluation = (id, decision) => rptEvaluation({ id, status: 'returned', versions: [content(id)], reviewDecisions: [decision] });

/**
 * September: rubric_ambiguous 3 (EV-901 on L1 and L2, EV-902 on L1, EV-903
 * on the header path, latest label "Rubric ambiguous (renamed)"), then
 * evidence_missing, flag_wrong_or_missing, na_misapplied and
 * rating_too_high 1 each; 5 returns with codes, 7 citations; EV-905 returns
 * with no code (excluded).
 */
function returnWorld() {
  return [
    returnedEvaluation(
      'EV-901',
      returned(noon('2026-09-03'), [
        ['rubric_ambiguous', 'Rubric ambiguous', 'L1'],
        ['rubric_ambiguous', 'Rubric ambiguous', 'L2'],
        ['flag_wrong_or_missing', 'Wrong or missing flag', null],
      ]),
    ),
    returnedEvaluation('EV-902', returned(noon('2026-09-10'), [['rubric_ambiguous', 'Rubric unclear', 'L1']])),
    returnedEvaluation(
      'EV-903',
      returned(noon('2026-09-20'), [
        ['rubric_ambiguous', 'Rubric ambiguous (renamed)', HEADER_PATH],
        ['evidence_missing', 'Evidence missing', 'L2'],
      ]),
    ),
    returnedEvaluation('EV-904', returned(noon('2026-09-22'), [['rating_too_high', 'Rating too high', 'L1']])),
    returnedEvaluation('EV-905', returned(noon('2026-09-15'), [])),
    returnedEvaluation('EV-906', returned(noon('2026-09-25'), [['na_misapplied', 'N/A misapplied', null]])),
  ];
}

/**
 * One reworked review cycle per `[l1Submitted, l1Validated, l2Submitted,
 * l2Validated, extra]`: returned on v1, validated (assigned to Operations) on
 * v2, the validating decision dated in September. The optional `extra` adds
 * an L3 pair (`l3: [submitted, validated]`) or an L1 nameSnapshot on the
 * validated version (`l1ValidatedName`).
 */
function cycleWorld(cycles) {
  return cycles.map(([s1, v1, s2, v2, extra = {}], i) => {
    const id = `EV-${950 + i}`;
    const day = String(2 + i).padStart(2, '0');
    return rptEvaluation({
      id,
      status: 'assigned_ops',
      versions: [
        rptVersion(1, { content: content(id, { l1: s1, l2: s2, l3: extra.l3?.[0] }) }),
        rptVersion(2, { content: content(id, { l1: v1, l2: v2, l3: extra.l3?.[1], l1Name: extra.l1ValidatedName ?? L1_NAME }), reasonKey: 'rework_resubmitted' }),
      ],
      reviewDecisions: [
        returned(noon(`2026-09-${day}`), [['rating_too_low', 'Rating too low', 'L1']]),
        reviewDecision(next(), 'assigned_to_operations', { versionNumber: 2, decidedAtIso: noon(`2026-09-${day}`).replace('T16', 'T18') }),
      ],
    });
  });
}

const chart = (key, evaluations, request = REQUEST, actorKey = 'qaLead') => chartFor(key, request, snapshotOf({ evaluations }), actorOf(actorKey), AT);

// ---------------------------------------------------------------------------
// Chart keys

describe('the review chart keys', () => {
  // @spec RPT-CHART-032, RPT-REVIEW-017, RPT-CHART-040
  it('lists return_reasons and ratings_changed with their plain names', () => {
    expect(CHART_KEYS).toEqual(expect.arrayContaining(['return_reasons', 'ratings_changed']));
    const reasons = chart('return_reasons', returnWorld());
    expect(reasons).toMatchObject({ key: 'return_reasons', name: 'Why work is returned' });
    expect(typeof reasons.subtitle).toBe('string');
    const ratings = chart('ratings_changed', cycleWorld([[3, 4, 4, 4]]));
    expect(ratings).toMatchObject({ key: 'ratings_changed', name: 'Ratings changed in review, by rubric' });
    expect(typeof ratings.subtitle).toBe('string');
  });
});

// ---------------------------------------------------------------------------
// Why work is returned

describe('the return_reasons chart', () => {
  // @spec RPT-REVIEW-017, RPT-REVIEW-018, RPT-CHART-041
  it('returns one row per cited code in descending count, ties by code, each with its label, other labels and figure', () => {
    const { rows } = chart('return_reasons', returnWorld());
    expect(rows.map((row) => [row.reasonCode, row.figure.value])).toEqual([
      ['rubric_ambiguous', 3],
      ['evidence_missing', 1],
      ['flag_wrong_or_missing', 1],
      ['na_misapplied', 1],
      ['rating_too_high', 1],
    ]);
    expect(rows[0]).toMatchObject({ label: 'Rubric ambiguous (renamed)', alsoRecordedAs: ['Rubric ambiguous', 'Rubric unclear'] });
    expect(rows[0].figure).toMatchObject({ key: 'review.return_reasons', params: { reasonCode: 'rubric_ambiguous' }, unit: 'count' });
    expect(rows[2]).toMatchObject({ reasonCode: 'flag_wrong_or_missing', label: 'Wrong or missing flag', alsoRecordedAs: [] });
  });

  // @spec RPT-REVIEW-017, RPT-CHART-041
  it('carries the return count, the citation count and a cumulative share ending at 1', () => {
    const result = chart('return_reasons', returnWorld());
    expect(result.returnCount).toBe(5);
    expect(result.citationCount).toBe(7);
    const expected = [3, 4, 5, 6, 7].map((sum) => sum / 7);
    result.rows.forEach((row, i) => expect(row.cumulativeShare, row.reasonCode).toBeCloseTo(expected[i], 10));
  });

  // @spec RPT-REVIEW-019, RPT-CHART-041
  it('carries the returns excluded for having no reason code', () => {
    expect(chart('return_reasons', returnWorld()).excluded).toMatchObject({ no_reason_code: 1 });
  });

  // @spec RPT-REVIEW-020, RPT-CHART-041
  it('carries the rubric_ambiguous split by target through the target grouping', () => {
    const { targetSplit } = chart('return_reasons', returnWorld());
    const counts = Object.fromEntries(targetSplit.map((row) => [row.groupKey, row.figure.value]));
    expect(counts).toMatchObject({ L1: 2, L2: 1 });
    for (const row of targetSplit) expect(row.figure, row.groupKey).toMatchObject({ key: 'review.return_reasons', params: { reasonCode: 'rubric_ambiguous' } });
  });

  // @spec RPT-CHART-003, RPT-REVIEW-018, RPT-CHART-043
  it('states the most common reason by its latest label, with x of y returns', () => {
    expect(chart('return_reasons', returnWorld()).headline).toBe('Rubric ambiguous (renamed) was the most common return reason (3 of 5 returns)');
  });

  // @spec RPT-CHART-043, RPT-CHART-005
  it('has a null headline and no rows when every return in the period lacks a code', () => {
    const result = chart('return_reasons', [returnWorld().find((e) => e.id === 'EV-905')]);
    expect(result.headline).toBeNull();
    expect(result.rows).toEqual([]);
    expect(result.returnCount).toBe(0);
    expect(result.excluded).toMatchObject({ no_reason_code: 1 });
  });

  // @spec RPT-CHART-005, RPT-CHART-032, RPT-CHART-043
  it('falls back to its plain name, with a null headline and no rows, when the period holds no return', () => {
    const result = chart('return_reasons', returnWorld(), EMPTY_REQUEST);
    expect(result.name).toBe('Why work is returned');
    expect(result.headline).toBeNull();
    expect(result.rows).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Ratings changed in review, by rubric

// Six cycles: L1 changes in 1 of 6, L2 in 3 of 6.
const SIX_CYCLES = Object.freeze([
  [3, 4, 2, 4],
  [4, 4, 3, 4],
  [4, 4, 5, 3],
  [5, 5, 4, 4],
  [2, 2, 4, 4],
  [3, 3, 4, 4],
]);

describe('the ratings_changed chart', () => {
  // @spec RPT-AGREE-004, RPT-CHART-042
  it('returns one row per rubric code in descending share changed, each with the changed, within-one and kappa figures', () => {
    const { rows } = chart('ratings_changed', cycleWorld(SIX_CYCLES));
    expect(rows.map((row) => row.rubricCode)).toEqual(['L2', 'L1']);
    expect(rows[0].changed).toMatchObject({ key: 'review.ratings_changed', params: { rubricCode: 'L2' }, numerator: 3, denominator: 6 });
    expect(rows[1].changed).toMatchObject({ key: 'review.ratings_changed', params: { rubricCode: 'L1' }, numerator: 1, denominator: 6 });
    expect(rows[0]).toMatchObject({ rubricCode: 'L2', label: L2_NAME });
    expect(rows[1]).toMatchObject({ rubricCode: 'L1', label: L1_NAME });
    for (const row of rows) {
      expect(row.withinOne, row.rubricCode).toMatchObject({ key: 'review.rating_within_one', params: { rubricCode: row.rubricCode } });
      expect(row.kappa, row.rubricCode).toMatchObject({ key: 'review.rating_kappa', params: { rubricCode: row.rubricCode } });
    }
  });

  // @spec RPT-CHART-042
  it('labels a row with the latest validated nameSnapshot among its pairs', () => {
    // The last cycle has the latest validating decision; its validated version renames L1.
    const renamed = SIX_CYCLES.map((cycle, i) => (i === SIX_CYCLES.length - 1 ? [...cycle, { l1ValidatedName: 'Greeting (renamed)' }] : cycle));
    const { rows } = chart('ratings_changed', cycleWorld(renamed));
    expect(rows.find((row) => row.rubricCode === 'L1')).toMatchObject({ label: 'Greeting (renamed)' });
    expect(rows.find((row) => row.rubricCode === 'L2')).toMatchObject({ label: L2_NAME });
  });

  // @spec RPT-AGREE-004, RPT-CHART-042
  it('orders rubric codes with equal shares by code', () => {
    // L1 and L2 each change in 2 of 6.
    const { rows } = chart('ratings_changed', cycleWorld([[3, 4, 3, 4], [4, 5, 4, 5], [4, 4, 4, 4], [4, 4, 4, 4], [4, 4, 4, 4], [4, 4, 4, 4]]));
    expect(rows.map((row) => row.rubricCode)).toEqual(['L1', 'L2']);
  });

  // @spec RPT-CHART-003, RPT-AGREE-010, RPT-CHART-042, RPT-CHART-044
  it('states the rubric code changed most often with its display, naming no rubric nameSnapshot and no person', () => {
    const { rows, headline } = chart('ratings_changed', cycleWorld(SIX_CYCLES));
    expect(headline).toBe(`Ratings changed most often for L2: ${rows[0].changed.display}`);
    for (const text of [L1_NAME, L2_NAME, USERS.qas.name, USERS.qaLead.name]) expect(headline).not.toContain(text);
    for (const row of rows) expect(Object.keys(row).filter((name) => /qas/i.test(name)), row.rubricCode).toEqual([]);
  });

  // @spec RPT-CHART-044
  it('states the first row that is not a small sample when the top-share rubric is one', () => {
    // L3 changes in 2 of 2 cycles (a small sample), above L2 at 3 of 6.
    const withL3 = SIX_CYCLES.map((cycle, i) => (i < 2 ? [...cycle, { l3: [2, 4] }] : cycle));
    const { rows, headline } = chart('ratings_changed', cycleWorld(withL3));
    expect(rows.map((row) => row.rubricCode)).toEqual(['L3', 'L2', 'L1']);
    expect(rows[0].changed).toMatchObject({ numerator: 2, denominator: 2, smallSample: true });
    expect(rows[1].changed.smallSample).toBe(false);
    expect(headline).toBe(`Ratings changed most often for L2: ${rows[1].changed.display}`);
  });

  // @spec RPT-CHART-005, RPT-CHART-032, RPT-CHART-044
  it('falls back to its plain name with a null headline while every rubric is a small sample', () => {
    const result = chart('ratings_changed', cycleWorld([[3, 4, 4, 4], [4, 4, 3, 4]]));
    expect(result.rows.every((row) => row.changed.smallSample)).toBe(true);
    expect(result.name).toBe('Ratings changed in review, by rubric');
    expect(result.headline).toBeNull();
  });

  // @spec RPT-CHART-005, RPT-CHART-044
  it('falls back to its plain name when the period holds no validated reworked cycle', () => {
    const result = chart('ratings_changed', cycleWorld(SIX_CYCLES), EMPTY_REQUEST);
    expect(result.headline).toBeNull();
    expect(result.rows).toEqual([]);
  });
});
