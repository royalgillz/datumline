// Why work is returned in the shared reporting module (src/domain/metrics.js):
// review.return_reasons[reasonCode], its label and "also recorded as", the
// no_reason_code exclusion and its drill-down, the `target` grouping, the
// exclusion drill-downs of every named defect, and the review drill rows
// (decision rows with cited return reasons and targets, rating pair rows).
//
// Staged under tests/_pending/domain/; the 5a pre-flight moves it to
// tests/domain/, so the imports below are relative to that final place.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Why work is returned; Ratings changed in review; Failures; Drill rows and
// Row fields; Query contracts) and decisions G111, G112 and G113 of
// docs/research/slice5/decisions-5.md. The frozen decision entries follow
// src/domain/schemas/evaluation.js: `returnReasonCodes: [{ code,
// labelSnapshot, target }]`, `target` a rubric code, a header path or null.
//
// Contract: computeMetrics, drillRows and the snapshot shape are those of
// tests/helpers/server/rpt-domain-fixtures.js (valueOf, computeAt, drillAt,
// snapshotOf). Beyond it, the tests fix:
//   - review.return_reasons takes `{ reasonCode }`, is a count drilled as
//     part `population`, dated by decision date in the program zone, and
//     carries the figure extensions `label` (the most recent labelSnapshot
//     in the period) and `alsoRecordedAs` (the other labels recorded in the
//     period, sorted);
//   - a returned_for_rework decision with no code is `excluded.no_reason_code`
//     on every review.return_reasons figure; part `excluded` with group
//     `no_reason_code` drills to its decision rows, and `drill.fingerprints.excluded`
//     is their fingerprint (`drill.parts` keeps the figure's own parts);
//   - EXCLUSION_DRILL_REASONS is missing_encounter_date, no_score,
//     invalid_record and no_reason_code (G112); a figure with one exclusion
//     reason drills part `excluded` with that reason as `group`, and its
//     `fingerprints.excluded` is the fingerprint of those rows;
//   - `groupBy: 'target'` returns `rows: [{ groupKey, groupLabel, metrics }]`,
//     keyed by rubric code, header path or `whole_evaluation` (null target,
//     labelled "Whole evaluation"); a group drills with `group` = its key;
//   - a decision row of review.return_reasons carries `returnReasons`, the
//     decision's frozen entries `{ code, labelSnapshot, target, nameSnapshot }`,
//     `nameSnapshot` being the rubric's nameSnapshot in the returned version
//     for a rubric target and null otherwise;
//   - a rating pair row (G113) is `{ rowType: 'rating_pair', id:
//     '<evaluationId>:<validatingDecisionId>:<rubricCode>', version (the
//     evaluation record version), evaluationId, rubricCode, nameSnapshot (the
//     validated version's), submittedRating, validatedRating,
//     submittedVersionNumber, validatedVersionNumber, decidedAtIso (the
//     validating decision) }` with no QAS field; review.ratings_changed drills
//     parts `numerator` (changed pairs) and `denominator` (every pair).
//
// Program HAVEN and the viewer run on America/New_York (EDT, UTC-4, in
// September 2026). Two returns sit near midnight to prove the zoned date key:
// 2026-09-01T03:00Z is 2026-08-31 in New York and 2026-10-01T02:00Z is
// 2026-09-30.
//
// Test data only: every MRN, name and identifier below is made up.
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';

import { drillFingerprint, EXCLUSION_DRILL_REASONS } from '../../src/domain/metrics.js';
import {
  actorOf,
  computeAt,
  drillAt,
  his,
  resultEntry,
  reviewDecision,
  rptContent,
  rptEvaluation,
  rptVersion,
  snapshotOf,
  USERS,
  valueOf,
} from '../helpers/server/rpt-domain-fixtures.js';

const SEPTEMBER = Object.freeze({ preset: 'custom', fromDate: '2026-09-01', toDate: '2026-09-30' });
const KEY = 'review.return_reasons';
const HEADER_PATH = 'content.encounterTypeId';

const admin = () => actorOf('admin');
const noon = (date) => `${date}T16:00:00.000Z`;

let serial = 7000;
const next = () => (serial += 1);

/** Version content with L1 and L2 results under the given ratings and nameSnapshots. */
function content(id, { l1 = 4, l2 = 4, l1Name = 'Greeting and verification', l2Name = 'Needs assessment' } = {}) {
  return rptContent({
    mrn: `TST-${id.slice(3)}-0001`,
    encounterLocal: '2026-09-01T10:00',
    results: { L1: resultEntry(l1, { nameSnapshot: l1Name }), L2: resultEntry(l2, { nameSnapshot: l2Name }) },
  });
}

/** A returned_for_rework decision freezing `codes`, each `[code, labelSnapshot, target]`. */
function returned(decidedAtIso, codes, { versionNumber = 1, n = next() } = {}) {
  return {
    ...reviewDecision(n, 'returned_for_rework', { versionNumber, decidedAtIso }),
    returnReasonCodes: codes.map(([code, labelSnapshot, target = null]) => ({ code, labelSnapshot, target })),
  };
}

/** An evaluation returned once on version 1, still in rework. */
function returnedEvaluation(id, decision) {
  return rptEvaluation({ id, status: 'returned', versions: [content(id)], reviewDecisions: [decision] });
}

/**
 * Returns (period September 2026, New York date keys):
 *   EV-701 09-03 rubric_ambiguous "Rubric ambiguous" on L1 and on L2, and
 *          flag_wrong_or_missing on the whole evaluation
 *   EV-702 09-10 rubric_ambiguous "Rubric unclear" on L1
 *   EV-703 09-20 rubric_ambiguous "Rubric ambiguous (renamed)" on the header
 *          path, and evidence_missing on L2
 *   EV-704 08-20 rubric_ambiguous "Rubric was ambiguous" on L1 (out of period)
 *   EV-705 09-15 no return reason code (excluded as no_reason_code)
 *   EV-706 09-05 rating_too_high on L1 against version 1, whose L1
 *          nameSnapshot differs from version 2's; then assigned to
 *          Operations 09-07 on version 2 (not a return)
 *   EV-707 2026-10-01T02:00Z na_misapplied (09-30 in New York: in)
 *   EV-708 2026-09-01T03:00Z na_misapplied (08-31 in New York: out)
 * September: rubric_ambiguous 3 (EV-701 once however many targets), the
 * others 1 each; 5 returns with codes, 7 citations; 1 excluded.
 */
function returnWorld() {
  const ev706Return = returned(noon('2026-09-05'), [['rating_too_high', 'Rating too high', 'L1']]);
  return [
    returnedEvaluation(
      'EV-701',
      returned(noon('2026-09-03'), [
        ['rubric_ambiguous', 'Rubric ambiguous', 'L1'],
        ['rubric_ambiguous', 'Rubric ambiguous', 'L2'],
        ['flag_wrong_or_missing', 'Wrong or missing flag', null],
      ]),
    ),
    returnedEvaluation('EV-702', returned(noon('2026-09-10'), [['rubric_ambiguous', 'Rubric unclear', 'L1']])),
    returnedEvaluation(
      'EV-703',
      returned(noon('2026-09-20'), [
        ['rubric_ambiguous', 'Rubric ambiguous (renamed)', HEADER_PATH],
        ['evidence_missing', 'Evidence missing', 'L2'],
      ]),
    ),
    returnedEvaluation('EV-704', returned(noon('2026-08-20'), [['rubric_ambiguous', 'Rubric was ambiguous', 'L1']])),
    returnedEvaluation('EV-705', returned(noon('2026-09-15'), [])),
    rptEvaluation({
      id: 'EV-706',
      status: 'assigned_ops',
      versions: [
        rptVersion(1, { content: content('EV-706', { l1: 5 }) }),
        rptVersion(2, { content: content('EV-706', { l1: 3, l1Name: 'Greeting and identity check' }), reasonKey: 'rework_resubmitted' }),
      ],
      reviewDecisions: [ev706Return, reviewDecision(next(), 'assigned_to_operations', { versionNumber: 2, decidedAtIso: noon('2026-09-07') })],
    }),
    returnedEvaluation('EV-707', returned('2026-10-01T02:00:00.000Z', [['na_misapplied', 'N/A misapplied', null]])),
    returnedEvaluation('EV-708', returned('2026-09-01T03:00:00.000Z', [['na_misapplied', 'N/A misapplied', null]])),
  ];
}

function figure(reasonCode, evaluations = returnWorld(), { period = SEPTEMBER } = {}) {
  return valueOf(KEY, snapshotOf({ evaluations }), admin(), { params: { reasonCode }, period });
}

function drill(reasonCode, part, evaluations, { group, period = SEPTEMBER } = {}) {
  return drillAt({ key: KEY, params: { reasonCode }, part, ...(group !== undefined ? { group } : {}), ...period }, snapshotOf({ evaluations }), admin());
}

function byTarget(reasonCode, evaluations = returnWorld()) {
  const result = computeAt({ metrics: [{ key: KEY, params: { reasonCode } }], ...SEPTEMBER, groupBy: 'target' }, snapshotOf({ evaluations }), admin());
  return result.rows ?? [];
}

const decisionOf = (evaluations, evaluationId) => evaluations.find((e) => e.id === evaluationId).reviewDecisions.find((d) => d.decision === 'returned_for_rework');

// ---------------------------------------------------------------------------
// review.return_reasons

describe('review.return_reasons', () => {
  // @spec RPT-REVIEW-017
  it('counts returned_for_rework decisions dated in the period whose frozen codes include the code, each decision once however many targets cite it', () => {
    const expected = { rubric_ambiguous: 3, flag_wrong_or_missing: 1, evidence_missing: 1, rating_too_high: 1, na_misapplied: 1, rating_too_low: 0 };
    for (const [code, count] of Object.entries(expected)) {
      const value = figure(code);
      expect(value, code).toMatchObject({ key: KEY, unit: 'count', value: count, n: count });
      expect(value.params, code).toEqual({ reasonCode: code });
      expect(value.drill.parts, code).toEqual(['population']);
    }
  });

  // @spec RPT-REVIEW-017
  it('dates each return by its decision date in the program zone, so a return at 02:00Z on 1 October is 30 September', () => {
    expect(figure('na_misapplied').value).toBe(1);
    expect(figure('na_misapplied', returnWorld(), { period: { preset: 'custom', fromDate: '2026-08-01', toDate: '2026-08-31' } }).value).toBe(1);
    expect(drill('na_misapplied', 'population', returnWorld()).map((row) => row.evaluationId)).toEqual(['EV-707']);
  });

  // @spec RPT-REVIEW-017
  it('never counts a decision that is not a return, nor a return without the code', () => {
    const rows = drill('rating_too_high', 'population', returnWorld());
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ rowType: 'decision', evaluationId: 'EV-706', decision: 'returned_for_rework' });
  });

  // @spec RPT-REVIEW-017, RPT-DRILL-015
  it('drills to decision rows with the evaluation, decided at, decided by and each cited target of the code', () => {
    const world = returnWorld();
    const rows = drill('rubric_ambiguous', 'population', world);
    expect(rows.map((row) => row.evaluationId).sort()).toEqual(['EV-701', 'EV-702', 'EV-703']);
    for (const row of rows) {
      const decision = decisionOf(world, row.evaluationId);
      expect(row, row.evaluationId).toMatchObject({
        rowType: 'decision',
        id: decision.id,
        evaluationId: row.evaluationId,
        decision: 'returned_for_rework',
        decidedAtIso: decision.decidedAtIso,
        decidedByUserId: USERS.qaLead.id,
      });
    }
    const ev701 = rows.find((row) => row.evaluationId === 'EV-701');
    expect(ev701.returnReasons).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'rubric_ambiguous', labelSnapshot: 'Rubric ambiguous', target: 'L1', nameSnapshot: 'Greeting and verification' }),
        expect.objectContaining({ code: 'rubric_ambiguous', labelSnapshot: 'Rubric ambiguous', target: 'L2', nameSnapshot: 'Needs assessment' }),
      ]),
    );
    const ev703 = rows.find((row) => row.evaluationId === 'EV-703');
    expect(ev703.returnReasons).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'rubric_ambiguous', target: HEADER_PATH, nameSnapshot: null })]));
    const whole = drill('flag_wrong_or_missing', 'population', world);
    expect(whole[0].returnReasons).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'flag_wrong_or_missing', labelSnapshot: 'Wrong or missing flag', target: null, nameSnapshot: null })]));
  });

  // @spec RPT-REVIEW-017, RPT-DRILL-015
  it('names a rubric target with its nameSnapshot from the returned version, not a later one', () => {
    const [row] = drill('rating_too_high', 'population', returnWorld());
    expect(row.returnReasons).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'rating_too_high', target: 'L1', nameSnapshot: 'Greeting and verification' })]));
    expect(JSON.stringify(row)).not.toContain('Greeting and identity check');
  });

  // @spec RPT-REVIEW-018
  it('groups by the frozen code, labels the group with the most recent labelSnapshot in the period and lists the other labels as also recorded as', () => {
    const value = figure('rubric_ambiguous');
    expect(value.label).toBe('Rubric ambiguous (renamed)');
    expect(value.alsoRecordedAs).toEqual(['Rubric ambiguous', 'Rubric unclear']);
    // EV-704's label is recorded in August only.
    expect(value.alsoRecordedAs).not.toContain('Rubric was ambiguous');
    const august = figure('rubric_ambiguous', returnWorld(), { period: { preset: 'custom', fromDate: '2026-08-01', toDate: '2026-08-31' } });
    expect(august.label).toBe('Rubric was ambiguous');
    expect(august.alsoRecordedAs).toEqual([]);
  });

  // @spec RPT-REVIEW-018
  it('keeps one group per code when one label is recorded under two codes', () => {
    const world = [
      returnedEvaluation('EV-711', returned(noon('2026-09-08'), [['rating_too_low', 'Rating off', 'L1']])),
      returnedEvaluation('EV-712', returned(noon('2026-09-09'), [['rating_too_high', 'Rating off', 'L2']])),
    ];
    expect(figure('rating_too_low', world)).toMatchObject({ value: 1, label: 'Rating off' });
    expect(figure('rating_too_high', world)).toMatchObject({ value: 1, label: 'Rating off' });
  });
});

// ---------------------------------------------------------------------------
// excluded.no_reason_code

describe('a return without a return reason code', () => {
  // @spec RPT-REVIEW-019, RPT-VALUE-023
  it('is excluded from every review.return_reasons figure as no_reason_code without throwing', () => {
    for (const code of ['rubric_ambiguous', 'rating_too_low']) {
      let value;
      expect(() => {
        value = figure(code);
      }, code).not.toThrow();
      expect(value.excluded.no_reason_code, code).toBe(1);
      expect(value.drill.parts, code).toEqual(['population']);
    }
    expect(drill('rubric_ambiguous', 'population', returnWorld()).map((row) => row.evaluationId)).not.toContain('EV-705');
  });

  // @spec RPT-REVIEW-019, RPT-VALUE-023
  it('drills part excluded, group no_reason_code, to its decision rows, fingerprinted as drill.fingerprints.excluded', () => {
    const world = returnWorld();
    const value = figure('rubric_ambiguous', world);
    const rows = drill('rubric_ambiguous', 'excluded', world, { group: 'no_reason_code' });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ rowType: 'decision', id: decisionOf(world, 'EV-705').id, evaluationId: 'EV-705', decision: 'returned_for_rework' });
    expect(value.drill.fingerprints.excluded).toMatch(/^[0-9a-f]{16}$/);
    expect(drillFingerprint(rows)).toBe(value.drill.fingerprints.excluded);
  });

  // @spec RPT-REVIEW-019
  it('excludes nothing and offers no exclusion drill when every return in the period carries a code', () => {
    const world = returnWorld().filter((e) => e.id !== 'EV-705');
    const value = figure('rubric_ambiguous', world);
    expect(value.excluded.no_reason_code ?? 0).toBe(0);
    expect(value.drill.fingerprints.excluded).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// The target grouping

describe('review.return_reasons grouped by target', () => {
  // @spec RPT-REVIEW-020
  it('splits a code by cited target: rubric code, header path or the whole evaluation', () => {
    const rows = byTarget('rubric_ambiguous');
    const counts = Object.fromEntries(rows.map((row) => [row.groupKey, row.metrics[0].value]));
    expect(counts).toEqual({ L1: 2, L2: 1, [HEADER_PATH]: 1 });
    // One decision citing the code for L1 and L2 counts in both rows, so the rows may sum past the figure.
    expect(figure('rubric_ambiguous').value).toBe(3);
    for (const row of rows) expect(row.metrics[0], row.groupKey).toMatchObject({ key: KEY, params: { reasonCode: 'rubric_ambiguous' } });
  });

  // @spec RPT-REVIEW-020
  it('keys a reason about the whole evaluation as whole_evaluation, labelled Whole evaluation', () => {
    const rows = byTarget('flag_wrong_or_missing');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ groupKey: 'whole_evaluation', groupLabel: 'Whole evaluation' });
    expect(rows[0].metrics[0].value).toBe(1);
  });

  // @spec RPT-REVIEW-020
  it('drills each target row with group set to its key, to the decisions citing the code for that target', () => {
    const world = returnWorld();
    const l1 = drill('rubric_ambiguous', 'population', world, { group: 'L1' });
    expect(l1.map((row) => row.evaluationId).sort()).toEqual(['EV-701', 'EV-702']);
    expect(l1.every((row) => row.rowType === 'decision')).toBe(true);
    expect(drill('rubric_ambiguous', 'population', world, { group: HEADER_PATH }).map((row) => row.evaluationId)).toEqual(['EV-703']);
    expect(drill('flag_wrong_or_missing', 'population', world, { group: 'whole_evaluation' }).map((row) => row.evaluationId)).toEqual(['EV-701']);
    for (const row of byTarget('rubric_ambiguous', world)) {
      const rows = drill('rubric_ambiguous', 'population', world, { group: row.groupKey });
      expect(rows, row.groupKey).toHaveLength(row.metrics[0].value);
      expect(drillFingerprint(rows), row.groupKey).toBe(row.metrics[0].drill.fingerprints.population);
    }
  });
});

// ---------------------------------------------------------------------------
// Exclusion drill-downs (G112)

describe('exclusion drill-downs', () => {
  // @spec RPT-VALUE-023
  it('lists every named exclusion reason with a drill-down', () => {
    expect(EXCLUSION_DRILL_REASONS).toEqual(['missing_encounter_date', 'no_score', 'invalid_record', 'no_reason_code']);
  });

  /** A counted evaluation dated 2026-09-01 whose version takes `versionFields` over its defaults. */
  const counted = (id, versionFields = {}) => rptEvaluation({ id, versions: [{ ...rptVersion(1, { content: content(id), score: 80 }), ...versionFields }] });

  // @spec RPT-VALUE-023, RPT-QUAL-006, RPT-DRILL-027, RPT-DRILL-028
  it('drills part excluded, group no_score, to the counted evaluations a score figure leaves out for having no score', () => {
    const set = [counted('EV-721'), counted('EV-722'), counted('EV-723', { score: null })];
    const snapshot = snapshotOf({ evaluations: set });
    const result = computeAt({ metrics: [{ key: 'quality.avg_score', params: {} }], ...SEPTEMBER }, snapshot, admin());
    const value = result.values[0];
    expect(value.excluded.no_score).toBe(1);
    expect(value.drill.parts).toEqual(['population']);
    const rows = drillAt({ key: 'quality.avg_score', params: {}, part: 'excluded', group: 'no_score', ...SEPTEMBER }, snapshot, admin(), { now: result.asOfIso });
    expect(rows.map((row) => row.id)).toEqual(['EV-723']);
    expect(rows[0].rowType).toBe('evaluation');
    expect(drillFingerprint(rows)).toBe(value.drill.fingerprints.excluded);
  });

  // @spec RPT-VALUE-023, RPT-DRILL-027, RPT-DRILL-028
  it('drills part excluded, group invalid_record, to the evaluations whose counted version fails its shape, without throwing', () => {
    const set = [counted('EV-731'), counted('EV-732', { scoreClassification: 'not_a_classification' })];
    const snapshot = snapshotOf({ evaluations: set });
    let result;
    expect(() => {
      result = computeAt({ metrics: [{ key: 'quality.evaluations', params: {} }], ...SEPTEMBER }, snapshot, admin());
    }).not.toThrow();
    const value = result.values[0];
    expect(value.excluded.invalid_record).toBe(1);
    const rows = drillAt({ key: 'quality.evaluations', params: {}, part: 'excluded', group: 'invalid_record', ...SEPTEMBER }, snapshot, admin(), { now: result.asOfIso });
    expect(rows.map((row) => row.evaluationId ?? row.id)).toEqual(['EV-732']);
    expect(drillFingerprint(rows)).toBe(value.drill.fingerprints.excluded);
  });
});

// ---------------------------------------------------------------------------
// Rating pair rows (G113)

/**
 * Reworked review cycles validated in September:
 *   EV-801 L1 3 then 5 (changed), L2 4 then 4; returned 09-10 on v1,
 *          assigned to Operations 09-12 on v2, whose L1 nameSnapshot is
 *          "Greeting and identity check"
 *   EV-802 L1 4 then 4 (unchanged); returned 09-11, not escalated 09-13
 *   EV-803 two reworked cycles: returned 09-03 on v1 (L1 2), not escalated
 *          09-04 on v2 (L1 3); reopened by an Administrator as v3 (L1 3),
 *          returned 09-14 on v3, assigned to Operations 09-16 on v4 (L1 4)
 */
function pairWorld() {
  const ids = { ev801: [his(8011), his(8012)], ev802: [his(8021), his(8022)], ev803: [his(8031), his(8032), his(8033), his(8034)] };
  const decision = (n, kind, versionNumber, date) => reviewDecision(n, kind, { versionNumber, decidedAtIso: noon(date) });
  const withId = (d, id) => ({ ...d, id });
  const ret = (id, versionNumber, date) => withId(returned(noon(date), [['rating_too_low', 'Rating too low', 'L1']], { versionNumber }), id);
  const evaluations = [
    rptEvaluation({
      id: 'EV-801',
      status: 'assigned_ops',
      versions: [
        rptVersion(1, { content: content('EV-801', { l1: 3, l2: 4 }) }),
        rptVersion(2, { content: content('EV-801', { l1: 5, l2: 4, l1Name: 'Greeting and identity check' }), reasonKey: 'rework_resubmitted' }),
      ],
      reviewDecisions: [ret(ids.ev801[0], 1, '2026-09-10'), withId(decision(next(), 'assigned_to_operations', 2, '2026-09-12'), ids.ev801[1])],
    }),
    rptEvaluation({
      id: 'EV-802',
      status: 'closed',
      versions: [rptVersion(1, { content: content('EV-802', { l1: 4 }) }), rptVersion(2, { content: content('EV-802', { l1: 4 }), reasonKey: 'rework_resubmitted' })],
      reviewDecisions: [ret(ids.ev802[0], 1, '2026-09-11'), withId(decision(next(), 'not_escalated', 2, '2026-09-13'), ids.ev802[1])],
    }),
    rptEvaluation({
      id: 'EV-803',
      status: 'assigned_ops',
      versions: [
        rptVersion(1, { content: content('EV-803', { l1: 2 }) }),
        rptVersion(2, { content: content('EV-803', { l1: 3 }), reasonKey: 'rework_resubmitted' }),
        rptVersion(3, { content: content('EV-803', { l1: 3 }), reasonKey: 'admin_reopened' }),
        rptVersion(4, { content: content('EV-803', { l1: 4 }), reasonKey: 'rework_resubmitted' }),
      ],
      reviewDecisions: [
        ret(ids.ev803[0], 1, '2026-09-03'),
        withId(decision(next(), 'not_escalated', 2, '2026-09-04'), ids.ev803[1]),
        ret(ids.ev803[2], 3, '2026-09-14'),
        withId(decision(next(), 'assigned_to_operations', 4, '2026-09-16'), ids.ev803[3]),
      ],
    }),
  ];
  return { evaluations, ids };
}

function pairRows(part, rubricCode = 'L1', evaluations = pairWorld().evaluations) {
  return drillAt({ key: 'review.ratings_changed', params: { rubricCode }, part, ...SEPTEMBER }, snapshotOf({ evaluations }), admin());
}

describe('rating pair drill rows', () => {
  // @spec RPT-DRILL-015, RPT-DRILL-025
  it('returns one rating pair row per reworked cycle and rubric code, with the submitted and validated ratings and versions and the validating decision time', () => {
    const { evaluations, ids } = pairWorld();
    const rows = pairRows('denominator', 'L1', evaluations);
    expect(rows.every((row) => row.rowType === 'rating_pair')).toBe(true);
    expect(rows.map((row) => row.id).sort()).toEqual(
      [`EV-801:${ids.ev801[1]}:L1`, `EV-802:${ids.ev802[1]}:L1`, `EV-803:${ids.ev803[1]}:L1`, `EV-803:${ids.ev803[3]}:L1`].sort(),
    );
    const ev801 = evaluations.find((e) => e.id === 'EV-801');
    expect(rows.find((row) => row.evaluationId === 'EV-801')).toMatchObject({
      rowType: 'rating_pair',
      id: `EV-801:${ids.ev801[1]}:L1`,
      version: ev801.version,
      evaluationId: 'EV-801',
      rubricCode: 'L1',
      nameSnapshot: 'Greeting and identity check',
      submittedRating: 3,
      validatedRating: 5,
      submittedVersionNumber: 1,
      validatedVersionNumber: 2,
      decidedAtIso: noon('2026-09-12'),
    });
    expect(rows.find((row) => row.id === `EV-803:${ids.ev803[3]}:L1`)).toMatchObject({
      submittedRating: 3,
      validatedRating: 4,
      submittedVersionNumber: 3,
      validatedVersionNumber: 4,
      decidedAtIso: noon('2026-09-16'),
    });
  });

  // @spec RPT-DRILL-015, RPT-DRILL-025
  it('lists only the changed pairs in the numerator', () => {
    const { ids } = pairWorld();
    expect(pairRows('numerator').map((row) => row.id).sort()).toEqual([`EV-801:${ids.ev801[1]}:L1`, `EV-803:${ids.ev803[1]}:L1`, `EV-803:${ids.ev803[3]}:L1`].sort());
    expect(pairRows('numerator', 'L2')).toEqual([]);
  });

  // @spec RPT-DRILL-025, RPT-AGREE-010
  it('carries no QAS field on any rating pair row', () => {
    const rows = [...pairRows('denominator'), ...pairRows('denominator', 'L2')];
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(Object.keys(row).filter((name) => /qas/i.test(name)), row.id).toEqual([]);
      expect(JSON.stringify(row), row.id).not.toContain(USERS.qas.id);
    }
  });

  // @spec RPT-DRILL-025
  it('fingerprints the drill parts over the rating pair rows', () => {
    const { evaluations } = pairWorld();
    const value = valueOf('review.ratings_changed', snapshotOf({ evaluations }), admin(), { params: { rubricCode: 'L1' }, period: SEPTEMBER });
    expect(value.drill.parts).toEqual(['numerator', 'denominator']);
    expect(drillFingerprint(pairRows('numerator', 'L1', evaluations))).toBe(value.drill.fingerprints.numerator);
    expect(drillFingerprint(pairRows('denominator', 'L1', evaluations))).toBe(value.drill.fingerprints.denominator);
  });
});
