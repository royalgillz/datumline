// The Ratings changed in review families of the shared reporting module
// (src/domain/metrics.js, family file src/domain/metrics/families/review.js):
// review.ratings_changed[rubricCode], review.rating_within_one[rubricCode]
// and review.rating_kappa[rubricCode] over the Review cycles population
// (populations.js), dated by the validating decision in the program zone
// (periods.js), and the coefficient display of the MetricValue (values.js).
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Populations: Review cycles; Period basis: Review cycles; The MetricValue
// contract: coefficient display, kappa bands, Small samples; Metric Catalog:
// Ratings changed in review; Drill rows: rating pair rows) and decisions
// G113 and G115 of docs/research/slice5/decisions-5.md.
//
// Contract: computeMetrics, drillRows, populationFor and the snapshot shape
// are those of tests/helpers/server/rpt-domain-fixtures.js (valueOf, drillAt,
// populationOf, snapshotOf), read through figure(), drill() and cycles()
// below. Beyond it, the tests fix:
//   - the three keys take { rubricCode } and read the population
//     `review_cycles`, whose rows carry the validating decision's `id` and
//     the `evaluationId`;
//   - review.ratings_changed and review.rating_within_one are rates drilling
//     to numerator and denominator lists; review.rating_kappa has unit
//     `coefficient` and drills its numeric pairs as part `population`;
//   - rating pair rows (G113) have id
//     `<evaluationId>:<validatingDecisionId>:<rubricCode>`, `version` equal
//     to the evaluation record's version, `evaluationId`,
//     `submittedVersionNumber`, `validatedVersionNumber` and `decidedAtIso`
//     (the validating decision's), and no QAS field;
//   - a kappa below 20 numeric pairs displays "No data (needs 20 rating
//     pairs; <n> so far)" with `n` the numeric pairs; a kappa with no
//     variation displays "No data"; the accessible description names the
//     reason ("too few pairs", "no variation").
// Rate values are not asserted (their scale belongs to the MetricValue
// contract); their numerator, denominator and display are.
//
// Program HAVEN and the viewer run on America/New_York (EDT, UTC-4, in
// September 2026). Two validating decisions sit near midnight to prove the
// zoned date key: 2026-09-01T03:00Z is 2026-08-31 in New York and
// 2026-10-01T02:00Z is 2026-09-30.
//
// Test data only: every MRN, name and identifier below is made up.
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';

import { describeMetricValue, METRICS, metricValue } from '../../src/domain/metrics.js';
import { exactAgreement, withinOneAgreement } from '../../src/domain/statistics.js';
import {
  actorOf,
  closureEntry,
  drillAt,
  idsOf,
  populationOf,
  reopeningEntry,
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
const AUGUST = Object.freeze({ preset: 'custom', fromDate: '2026-08-01', toDate: '2026-08-31' });
const AGREEMENT_KEYS = Object.freeze(['review.ratings_changed', 'review.rating_within_one', 'review.rating_kappa']);
const NAMES = Object.freeze({ L1: 'Greeting and verification', L2: 'Needs assessment', L3: 'Closing summary' });

// ---------------------------------------------------------------------------
// Reworked-cycle world builders

let serial = 7000;
const next = () => (serial += 1);
const noon = (date) => `${date}T16:00:00.000Z`;

/** `content.results` from `{ code: rating }`, ratings 1 to 5 or "na". */
const results = (ratings) => Object.fromEntries(Object.entries(ratings).map(([code, rating]) => [code, resultEntry(rating, { nameSnapshot: NAMES[code], weightSnapshot: 50 })]));
const ver = (n, ratings, reasonKey) => rptVersion(n, { content: rptContent({ results: results(ratings) }), ...(reasonKey ? { reasonKey } : {}) });
const dec = (kind, versionNumber, decidedAtIso) => reviewDecision(next(), kind, { versionNumber, decidedAtIso });

/** One reworked cycle: v1 returned, v2 resubmitted and validated by `kind`. */
function reworkedOnce(id, submitted, validated, { returnedAtIso = noon('2026-09-10'), validatedAtIso = noon('2026-09-12'), kind = 'not_escalated', ...fields } = {}) {
  return rptEvaluation({
    id,
    status: kind === 'not_escalated' ? 'closed' : 'assigned_ops',
    versions: [ver(1, submitted), ver(2, validated)],
    reviewDecisions: [dec('returned_for_rework', 1, returnedAtIso), dec(kind, 2, validatedAtIso)],
    closure: kind === 'not_escalated' ? closureEntry(next(), 'not_escalated', validatedAtIso) : null,
    ...fields,
  });
}

const validatingOf = (evaluation) => evaluation.reviewDecisions.at(-1);
const pairId = (evaluation, code) => `${evaluation.id}:${validatingOf(evaluation).id}:${code}`;

/**
 * The main world. Pairs are (submitted, validated); "na" is its own value.
 *   EV-601 one return, not_escalated 09-12:        L1 (5,3) L2 (4,4)
 *   EV-602 two returns in one cycle (v1, v2), assigned v3 09-08; the
 *          submitted version is v1, never the intermediate v2:
 *                                                  L1 (2,2) L2 (na,3)
 *   EV-603 validated without a return: no cycle in the population
 *   EV-604 L2 only in v1, L3 only in v2:           L1 (4,4); L2 and L3 excluded
 *   EV-605 returned, still in rework: no pair
 *   EV-606 resubmitted, awaiting revalidation: no pair
 *   EV-607 cycle 1 validated v1 without a return (not reworked); reopened,
 *          cycle 2 returned v2 and validated v3 09-16: L1 (4,4) L2 (5,3)
 *   EV-608 validated 2026-09-01T03:00Z (08-31 in New York): August
 *                                                  L1 (2,5) L2 (2,2)
 *   EV-609 returned in August, validated 2026-10-01T02:00Z (09-30 in New
 *          York): September                         L1 (3,1) L2 (4,5)
 *   EV-610 reworked but soft-deleted: not live
 *   EV-611 L2 only, in both versions:              L2 (na,na)
 * September, L1: pairs 601, 602, 604, 607, 609; changed 601, 609 (2 of 5);
 *   within one 602, 604, 607 (3 of 5).
 * September, L2: pairs 601, 602, 607, 609, 611; changed 602, 607, 609
 *   (3 of 5); numeric 601, 607, 609, within one 601, 609 (2 of 3);
 *   excluded.rubric_not_in_both 1 (EV-604).
 * August: EV-608 only.
 */
function world() {
  const ev607Reopening = reopeningEntry(next(), { reopenedAtIso: noon('2026-09-13'), priorStatus: 'assigned_ops', createdVersionNumber: 2 });
  return [
    reworkedOnce('EV-601', { L1: 5, L2: 4 }, { L1: 3, L2: 4 }),
    rptEvaluation({
      id: 'EV-602',
      status: 'assigned_ops',
      versions: [ver(1, { L1: 2, L2: 'na' }), ver(2, { L1: 4, L2: 4 }), ver(3, { L1: 2, L2: 3 })],
      reviewDecisions: [dec('returned_for_rework', 1, noon('2026-09-03')), dec('returned_for_rework', 2, noon('2026-09-05')), dec('assigned_to_operations', 3, noon('2026-09-08'))],
    }),
    rptEvaluation({
      id: 'EV-603',
      versions: [ver(1, { L1: 1, L2: 1 })],
      reviewDecisions: [dec('not_escalated', 1, noon('2026-09-06'))],
      closure: closureEntry(next(), 'not_escalated', noon('2026-09-06')),
    }),
    reworkedOnce('EV-604', { L1: 4, L2: 2 }, { L1: 4, L3: 5 }),
    rptEvaluation({ id: 'EV-605', status: 'returned', counted: false, versions: [ver(1, { L1: 1, L2: 1 })], reviewDecisions: [dec('returned_for_rework', 1, noon('2026-09-15'))] }),
    rptEvaluation({
      id: 'EV-606',
      status: 'submitted',
      counted: false,
      versions: [ver(1, { L1: 1, L2: 1 }), ver(2, { L1: 5, L2: 5 })],
      reviewDecisions: [dec('returned_for_rework', 1, noon('2026-09-16'))],
    }),
    rptEvaluation({
      id: 'EV-607',
      versions: [ver(1, { L1: 1, L2: 1 }), ver(2, { L1: 4, L2: 5 }, 'admin_reopened'), ver(3, { L1: 4, L2: 3 })],
      reviewDecisions: [dec('assigned_to_operations', 1, noon('2026-09-04')), dec('returned_for_rework', 2, noon('2026-09-14')), dec('not_escalated', 3, noon('2026-09-16'))],
      administrativeReopenings: [ev607Reopening],
      closure: closureEntry(next(), 'not_escalated', noon('2026-09-16')),
    }),
    reworkedOnce('EV-608', { L1: 2, L2: 2 }, { L1: 5, L2: 2 }, { returnedAtIso: noon('2026-08-28'), validatedAtIso: '2026-09-01T03:00:00.000Z' }),
    reworkedOnce('EV-609', { L1: 3, L2: 4 }, { L1: 1, L2: 5 }, { returnedAtIso: noon('2026-08-28'), validatedAtIso: '2026-10-01T02:00:00.000Z' }),
    reworkedOnce('EV-610', { L1: 1, L2: 1 }, { L1: 5, L2: 5 }, { deleted: { atIso: '2026-09-20T15:00:00.000Z', byUserId: USERS.admin.id, reason: 'Created in error.' } }),
    reworkedOnce('EV-611', { L2: 'na' }, { L2: 'na' }),
  ];
}

const byId = (evaluations, id) => evaluations.find((e) => e.id === id);

/**
 * The kappa world: one reworked cycle per pair, validated in September.
 * L1 takes the STAIRS pairs of tests/domain/statistics-agreement.test.js
 * (quadratic weighted kappa 32/37 = 0.8649, exact agreement 10 of 20,
 * within one 20 of 20); L2 is (3,3) on every cycle (no variation).
 * `extraNa` adds one cycle with L1 (na,4), a pair but not a numeric pair.
 */
const STAIRS = Object.freeze([
  [1, 1], [1, 1], [1, 2], [1, 2], [2, 2], [2, 2], [2, 3], [2, 3], [3, 3], [3, 3],
  [3, 4], [3, 4], [4, 4], [4, 4], [4, 5], [4, 5], [5, 5], [5, 5], [5, 4], [5, 4],
]);

function kappaWorld(pairs, { extraNa = false } = {}) {
  const evaluations = pairs.map(([a, b], i) => reworkedOnce(`EV-${701 + i}`, { L1: a, L2: 3 }, { L1: b, L2: 3 }, { validatedAtIso: noon(`2026-09-${String(10 + (i % 15)).padStart(2, '0')}`) }));
  if (extraNa) evaluations.push(reworkedOnce('EV-799', { L1: 'na', L2: 3 }, { L1: 4, L2: 3 }));
  return evaluations;
}

const admin = () => actorOf('admin');

function figure(key, rubricCode, evaluations, { period = SEPTEMBER } = {}) {
  return valueOf(key, snapshotOf({ evaluations }), admin(), { params: { rubricCode }, period });
}

function drill(key, rubricCode, part, evaluations, { period = SEPTEMBER } = {}) {
  return drillAt({ key, params: { rubricCode }, part, ...period }, snapshotOf({ evaluations }), admin());
}

function cycles(evaluations) {
  return populationOf('review.ratings_changed', snapshotOf({ evaluations }), admin(), { rubricCode: 'L1' });
}

// ---------------------------------------------------------------------------
// The catalog entries and the Review cycles population

describe('the Ratings changed in review catalog entries', () => {
  // @spec RPT-AGREE-004, RPT-AGREE-005, RPT-AGREE-006, RPT-POP-021
  it('defines the three keys over the review_cycles population, each taking a rubric code', () => {
    expect(METRICS['review.ratings_changed']).toMatchObject({ unit: 'rate', population: 'review_cycles' });
    expect(METRICS['review.rating_within_one']).toMatchObject({ unit: 'rate', population: 'review_cycles' });
    expect(METRICS['review.rating_kappa']).toMatchObject({ unit: 'coefficient', population: 'review_cycles' });
    for (const key of AGREEMENT_KEYS) {
      const names = METRICS[key].params.map((p) => (typeof p === 'string' ? p : p.name));
      expect(names, key).toEqual(['rubricCode']);
    }
  });
});

describe('the Review cycles population', () => {
  // @spec RPT-POP-021
  it('holds one row per validating decision whose cycle contains a return, on live evaluations', () => {
    const evaluations = world();
    const expected = ['EV-601', 'EV-602', 'EV-604', 'EV-607', 'EV-608', 'EV-609', 'EV-611'].map((id) => validatingOf(byId(evaluations, id)).id).sort();
    const rows = cycles(evaluations);
    expect(idsOf(rows)).toEqual(expected);
    for (const row of rows) expect(validatingOf(byId(evaluations, row.evaluationId)).id).toBe(row.id);
  });

  // @spec RPT-POP-021
  it('leaves out cycles without a return, returns that are not validating decisions, and deleted evaluations', () => {
    const evaluations = world();
    const ids = new Set(cycles(evaluations).map((row) => row.id));
    const ev603 = byId(evaluations, 'EV-603').reviewDecisions[0];
    const ev607First = byId(evaluations, 'EV-607').reviewDecisions[0];
    expect(ids.has(ev603.id)).toBe(false);
    expect(ids.has(ev607First.id)).toBe(false);
    for (const e of evaluations) {
      for (const d of e.reviewDecisions.filter((x) => x.decision === 'returned_for_rework')) expect(ids.has(d.id)).toBe(false);
    }
    expect(cycles(evaluations).some((row) => row.evaluationId === 'EV-610')).toBe(false);
  });

  // @spec RPT-POP-021, RPT-AGREE-003
  it('holds no cycle for an evaluation still in rework or awaiting revalidation', () => {
    const rows = cycles(world());
    expect(rows.some((row) => row.evaluationId === 'EV-605')).toBe(false);
    expect(rows.some((row) => row.evaluationId === 'EV-606')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Rating pairs

describe('rating pairs', () => {
  // @spec RPT-AGREE-001
  it('pairs the version decided by the cycle first return with the version the validating decision decided', () => {
    const evaluations = world();
    const rows = drill('review.ratings_changed', 'L1', 'denominator', evaluations);
    const of = (id) => rows.find((row) => row.evaluationId === id);
    expect(of('EV-601')).toMatchObject({ submittedVersionNumber: 1, validatedVersionNumber: 2 });
    expect(of('EV-602')).toMatchObject({ submittedVersionNumber: 1, validatedVersionNumber: 3 });
    // EV-607: cycle 2 starts after the first validating decision, so its submitted version is v2, not v1.
    expect(of('EV-607')).toMatchObject({ submittedVersionNumber: 2, validatedVersionNumber: 3 });
  });

  // @spec RPT-AGREE-001
  it('forms one pair per rubric code present in both versions, read from content.results', () => {
    const evaluations = world();
    // EV-602 L1 is (2,2) through v1 and v3; pairing the intermediate v2 (4) would count a change.
    expect(drill('review.ratings_changed', 'L1', 'numerator', evaluations).some((row) => row.evaluationId === 'EV-602')).toBe(false);
    // EV-607 L1 is (4,4) through v2 and v3; pairing v1 (1) would count a change.
    expect(drill('review.ratings_changed', 'L1', 'numerator', evaluations).some((row) => row.evaluationId === 'EV-607')).toBe(false);
    // EV-611 has no L1 in either version: no L1 pair and no exclusion.
    expect(drill('review.ratings_changed', 'L1', 'denominator', evaluations).some((row) => row.evaluationId === 'EV-611')).toBe(false);
    expect(drill('review.ratings_changed', 'L2', 'denominator', evaluations).some((row) => row.evaluationId === 'EV-611')).toBe(true);
  });

  // @spec RPT-AGREE-002
  it('excludes a rubric code present in only one of the two versions as rubric_not_in_both', () => {
    const evaluations = world();
    expect(figure('review.ratings_changed', 'L2', evaluations).excluded.rubric_not_in_both).toBe(1);
    expect(figure('review.ratings_changed', 'L3', evaluations).excluded.rubric_not_in_both).toBe(1);
    expect(figure('review.ratings_changed', 'L1', evaluations).excluded.rubric_not_in_both ?? 0).toBe(0);
    expect(drill('review.ratings_changed', 'L2', 'denominator', evaluations).some((row) => row.evaluationId === 'EV-604')).toBe(false);
    expect(figure('review.ratings_changed', 'L3', evaluations)).toMatchObject({ numerator: 0, denominator: 0, value: null });
    expect(figure('review.rating_within_one', 'L2', evaluations).excluded.rubric_not_in_both).toBe(1);
  });

  // @spec RPT-AGREE-003
  it('forms no pair from a reworked cycle until its validating decision exists', () => {
    const evaluations = world();
    for (const key of ['review.ratings_changed', 'review.rating_within_one']) {
      for (const part of ['numerator', 'denominator']) {
        const rows = drill(key, 'L1', part, evaluations);
        expect(rows.some((row) => row.evaluationId === 'EV-605' || row.evaluationId === 'EV-606'), `${key} ${part}`).toBe(false);
      }
    }
    // Once EV-606 is revalidated, its cycle pairs v1 with v2: L1 (1,5) changed.
    const revalidated = world().map((e) =>
      e.id === 'EV-606'
        ? { ...e, status: 'closed', reviewDecisions: [...e.reviewDecisions, dec('not_escalated', 2, noon('2026-09-18'))], validation: { ...e.validation, counted: true, validatedVersionNumber: 2 } }
        : e,
    );
    expect(figure('review.ratings_changed', 'L1', revalidated)).toMatchObject({ numerator: 3, denominator: 6 });
  });

  // @spec RPT-AGREE-004
  it('builds rating pair rows keyed by evaluation, validating decision and rubric code, with no QAS field', () => {
    const evaluations = world();
    const rows = drill('review.ratings_changed', 'L1', 'numerator', evaluations);
    expect(idsOf(rows)).toEqual([pairId(byId(evaluations, 'EV-601'), 'L1'), pairId(byId(evaluations, 'EV-609'), 'L1')].sort());
    const ev609 = byId(evaluations, 'EV-609');
    expect(rows.find((row) => row.evaluationId === 'EV-609')).toMatchObject({
      version: ev609.version,
      submittedVersionNumber: 1,
      validatedVersionNumber: 2,
      decidedAtIso: '2026-10-01T02:00:00.000Z',
    });
    for (const row of rows) {
      for (const field of ['qasUserId', 'assignedQasUserId', 'qasNameSnapshot', 'qasName']) expect(row, field).not.toHaveProperty(field);
    }
  });
});

// ---------------------------------------------------------------------------
// The three figures

describe('review.ratings_changed', () => {
  // @spec RPT-AGREE-004
  it('divides pairs whose ratings differ by pairs, na counted as its own value, with both pair lists', () => {
    const evaluations = world();
    const l1 = figure('review.ratings_changed', 'L1', evaluations);
    expect(l1).toMatchObject({ unit: 'rate', numerator: 2, denominator: 5, display: '40% (2 of 5)' });
    expect(l1.drill.parts).toEqual(['numerator', 'denominator']);
    expect(drill('review.ratings_changed', 'L1', 'denominator', evaluations)).toHaveLength(5);
    // L2: (na,3) differs, (na,na) agrees.
    expect(figure('review.ratings_changed', 'L2', evaluations)).toMatchObject({ numerator: 3, denominator: 5, display: '60% (3 of 5)' });
    expect(drill('review.ratings_changed', 'L2', 'numerator', evaluations).map((row) => row.evaluationId).sort()).toEqual(['EV-602', 'EV-607', 'EV-609']);
  });

  // @spec RPT-AGREE-004, RPT-PERIOD-044
  it('counts the cycles whose validating decision is dated in the period, by its date in the program zone', () => {
    const evaluations = world();
    const september = drill('review.ratings_changed', 'L1', 'denominator', evaluations).map((row) => row.evaluationId);
    expect(september).toContain('EV-609');
    expect(september).not.toContain('EV-608');
    expect(figure('review.ratings_changed', 'L1', evaluations, { period: AUGUST })).toMatchObject({ numerator: 1, denominator: 1, display: '100% (1 of 1)' });
    expect(figure('review.ratings_changed', 'L2', evaluations, { period: AUGUST })).toMatchObject({ numerator: 0, denominator: 1 });
    expect(drill('review.ratings_changed', 'L1', 'denominator', evaluations, { period: AUGUST }).map((row) => row.evaluationId)).toEqual(['EV-608']);
  });

  // @spec RPT-PERIOD-044
  it('reports its basis as the decision date in the program time zone', () => {
    for (const key of AGREEMENT_KEYS) {
      expect(figure(key, 'L1', world()).basis, key).toMatchObject({ population: 'review_cycles', periodBasis: 'decision_date', timezoneRule: 'program_timezone' });
    }
  });

  // @spec RPT-AGREE-004
  it('agrees with the exact agreement complement on the kappa world', () => {
    expect(figure('review.ratings_changed', 'L1', kappaWorld(STAIRS))).toMatchObject({ numerator: 10, denominator: 20, display: '50% (10 of 20)' });
    expect(figure('review.ratings_changed', 'L1', kappaWorld(STAIRS, { extraNa: true }))).toMatchObject({ numerator: 11, denominator: 21 });
  });
});

describe('the agreement figures and the statistics functions', () => {
  const pairsOf = (code) => drill('review.ratings_changed', code, 'denominator', world()).map((row) => [row.submittedRating, row.validatedRating]);

  // @spec RPT-AGREE-004
  it('takes the ratings changed counts as the complement of exactAgreement over the same pairs', () => {
    for (const code of ['L1', 'L2']) {
      const exact = exactAgreement(pairsOf(code));
      expect(exact.denominator, code).toBeGreaterThan(0);
      expect(figure('review.ratings_changed', code, world()), code).toMatchObject({ numerator: exact.denominator - exact.numerator, denominator: exact.denominator });
    }
  });

  // @spec RPT-AGREE-005
  it('takes the within one point counts from withinOneAgreement over the same pairs', () => {
    for (const code of ['L1', 'L2']) {
      const within = withinOneAgreement(pairsOf(code));
      expect(within.denominator, code).toBeGreaterThan(0);
      expect(figure('review.rating_within_one', code, world()), code).toMatchObject({ numerator: within.numerator, denominator: within.denominator });
      expect(drill('review.rating_within_one', code, 'denominator', world()), code).toHaveLength(within.denominator);
    }
  });
});

describe('review.rating_within_one', () => {
  // @spec RPT-AGREE-005
  it('divides numeric pairs differing by at most 1 by numeric pairs, over the same cycles', () => {
    const evaluations = world();
    const l1 = figure('review.rating_within_one', 'L1', evaluations);
    expect(l1).toMatchObject({ unit: 'rate', numerator: 3, denominator: 5, display: '60% (3 of 5)' });
    expect(drill('review.rating_within_one', 'L1', 'numerator', evaluations).map((row) => row.evaluationId).sort()).toEqual(['EV-602', 'EV-604', 'EV-607']);
    // L2: the (na,3) and (na,na) pairs are not numeric.
    expect(figure('review.rating_within_one', 'L2', evaluations)).toMatchObject({ numerator: 2, denominator: 3, display: '66.7% (2 of 3)' });
    expect(drill('review.rating_within_one', 'L2', 'denominator', evaluations).map((row) => row.evaluationId).sort()).toEqual(['EV-601', 'EV-607', 'EV-609']);
    expect(figure('review.rating_within_one', 'L1', evaluations, { period: AUGUST })).toMatchObject({ numerator: 0, denominator: 1 });
  });

  // @spec RPT-AGREE-005
  it('leaves a pair with na out of both counts', () => {
    expect(figure('review.rating_within_one', 'L1', kappaWorld(STAIRS, { extraNa: true }))).toMatchObject({ numerator: 20, denominator: 20, display: '100% (20 of 20)' });
  });
});

describe('review.rating_kappa', () => {
  // @spec RPT-AGREE-006, RPT-VALUE-028
  it('is the quadratic weighted kappa over the numeric pairs on 1 to 5, as a coefficient with its band', () => {
    const value = figure('review.rating_kappa', 'L1', kappaWorld(STAIRS, { extraNa: true }));
    expect(value.unit).toBe('coefficient');
    expect(value.value).toBeCloseTo(32 / 37, 10);
    expect(value.n).toBe(20);
    expect(value.display).toBe('0.86 (almost perfect)');
    expect(value.drill.parts).toEqual(['population']);
    const rows = drill('review.rating_kappa', 'L1', 'population', kappaWorld(STAIRS, { extraNa: true }));
    expect(rows).toHaveLength(20);
    expect(rows.some((row) => row.evaluationId === 'EV-799')).toBe(false);
  });

  // @spec RPT-AGREE-007
  it('returns null below 20 numeric pairs, displayed with the pairs so far', () => {
    const twelve = figure('review.rating_kappa', 'L1', kappaWorld(STAIRS.slice(0, 12)));
    expect(twelve).toMatchObject({ value: null, n: 12, display: 'No data (needs 20 rating pairs; 12 so far)' });
    expect(describeMetricValue(twelve)).toContain('too few pairs');
    // The main world has five numeric L1 pairs in September.
    expect(figure('review.rating_kappa', 'L1', world())).toMatchObject({ value: null, n: 5, display: 'No data (needs 20 rating pairs; 5 so far)' });
    // 19 numeric pairs plus a na pair is still too few.
    expect(figure('review.rating_kappa', 'L1', kappaWorld(STAIRS.slice(0, 19), { extraNa: true }))).toMatchObject({ value: null, n: 19 });
  });

  // @spec RPT-AGREE-007
  it('still shows the agreement rates beside a kappa too small to compute', () => {
    const evaluations = kappaWorld(STAIRS.slice(0, 12));
    expect(figure('review.ratings_changed', 'L1', evaluations).value).not.toBeNull();
    expect(figure('review.rating_within_one', 'L1', evaluations).value).not.toBeNull();
  });

  // @spec RPT-AGREE-008
  it('returns null with reason no_variation when the expected disagreement is zero', () => {
    const value = figure('review.rating_kappa', 'L2', kappaWorld(STAIRS));
    expect(value).toMatchObject({ value: null, n: 20, display: 'No data' });
    expect(describeMetricValue(value)).toContain('no variation');
    expect(describeMetricValue(value)).not.toContain('too few pairs');
  });
});

// ---------------------------------------------------------------------------
// Coefficient display

describe('the coefficient display', () => {
  const coefficient = (value) => metricValue({ key: 'review.rating_kappa', params: { rubricCode: 'L1' }, unit: 'coefficient', value, n: 25, asOfIso: '2026-10-05T14:00:00.000Z' });

  // @spec RPT-VALUE-028
  it.each([
    [0.63, '0.63 (substantial)'],
    [0, '0.00 (slight)'],
    [0.2, '0.20 (slight)'],
    [0.205, '0.20 (slight)'],
    [0.21, '0.21 (fair)'],
    [0.4, '0.40 (fair)'],
    [0.6, '0.60 (moderate)'],
    [0.8, '0.80 (substantial)'],
    [1, '1.00 (almost perfect)'],
    [-1, '-1.00 (poor)'],
  ])('shows %s as "%s"', (value, display) => {
    expect(coefficient(value).display).toBe(display);
  });
});
