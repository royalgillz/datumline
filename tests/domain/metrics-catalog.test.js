// The metric catalog of the shared reporting module (src/domain/metrics.js):
// `METRICS`, `CATALOG_VERSION`, the catalog lock behind definition versions,
// key naming, time-dependence flags, and the drill-down row count of every
// catalog metric.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Metric Catalog; Evaluation instant; Drill-down and Reproducibility) and
// decision G22 of docs/research/slice3/decisions-3.md (the module).
//
// Contract the tests fix where the design leaves the shape open:
//   - every catalog entry holds exactly the fields of RPT-CAT-001: label,
//     unit, population, periodBasis, numerator, either denominator (a rate)
//     or aggregate (every other unit), params, minN, timeDependent,
//     definitionVersion, roles and drill, plus the optional `allow(actor,
//     params)` function of RPT-CAT-007 (reporting design, Metric Catalog:
//     `allow?` in the entry shape); `params` is an object or array
//     naming the entry's parameters (for example `stageType`), empty when it
//     takes none;
//   - catalog keys are base keys: `quality.classification_mix` with the
//     parameter `classification`, never `quality.classification_mix[medium]`;
//   - computeMetrics, drillRows and the snapshot shape are those of
//     tests/helpers/server/rpt-domain-fixtures.js; a figure's drill parts are
//     `value.drill.parts`; a `population` part has `n` rows, and for unit
//     `count` also `value` rows; a `numerator` or `denominator` part has as
//     many rows as the figure's `numerator` or `denominator`.
//
// The catalog lock. RECORDED_CATALOG below records, for each key, the
// definitionVersion and a 64-bit FNV-1a fingerprint of the entry's
// population, periodBasis, numerator, denominator and aggregate, plus the
// CATALOG_VERSION they were recorded under. The RPT-CAT-003 and RPT-CAT-004
// tests compare the live catalog against it; the third lock test fails until
// the record matches the live catalog and prints the record to paste, so the
// lock is updated in the same change that bumps the versions. The record
// below holds the slice-3 catalog, the two Time to audit entries of slice 4
// and the four review entries of slice 5 (CATALOG_VERSION 3); `queue.open_operations` version 2 (CATALOG_VERSION 4).
//
// Test data only: every identifier below is made up.
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';

import { CATALOG_VERSION, METRICS } from '../../src/domain/metrics.js';
import { STAGE_LABELS } from '../../src/ui/labels.js';

import { actorOf, AS_OF_ISO, computeAt, drillAt, drillWorld, resultEntry, reviewDecision, rptContent, rptEvaluation, rptVersion, sampleParamsFor, snapshotOf } from '../helpers/server/rpt-domain-fixtures.js';

/** The recorded catalog: `entries[key] = [definitionVersion, fingerprint]`. */
const RECORDED_CATALOG = Object.freeze({
  catalogVersion: 4,
  entries: Object.freeze({
    'coaching.first_pass_acceptance': [1, '221600bb09e5e2a2'],
    'coaching.returns': [1, '0fcf5e7c9daf7d9a'],
    'coaching.score_change_after': [1, '37e9ad0305d04960'],
    'effort.active_minutes': [1, 'd844a9dba6d4daa5'],
    'effort.my_active_minutes': [1, 'cb8276bb0250680a'],
    'evaluations.submitted': [1, '8abe6c8230704503'],
    'flow.status_now': [1, '6fbc5b30c1d27b4d'],
    'flow.transitions': [1, '05caa4035f923866'],
    'groundtruth.critical_failure_examples': [1, '4aed729684868e76'],
    'groundtruth.evaluations': [1, '617b893396d847f4'],
    'groundtruth.evidence_coverage': [1, '345d999e83de1eef'],
    'groundtruth.rated_share': [1, 'f9038cf59f77121a'],
    'ops.awaiting_verification': [1, 'c14683b7f198aa9e'],
    'ops.coaching_compliance': [1, '78a32e1a3d354e79'],
    'ops.first_pass_acceptance': [1, '59b91dc96071b6ce'],
    'ops.open_coaching': [1, '0289ce8607909be4'],
    'ops.overdue': [1, '263faffc7dcd77c0'],
    'ops.returns': [1, '45a7cc3bfc32839f'],
    'quality.avg_score': [1, 'ac87838191f97beb'],
    'quality.awaiting_validation': [1, '31a99cccc5080125'],
    'quality.classification_mix': [1, '66409530d59fe88b'],
    'quality.critical_failure_occurrences': [1, '4abcd562f28b48cd'],
    'quality.critical_failure_rate': [1, '965cc230214ecf5d'],
    'quality.evaluations': [1, 'ab68ba70ca063687'],
    'quality.flags_by_code': [1, '773f09a9381a43a8'],
    'quality.meets_rate': [1, 'dfef10c1848daf30'],
    'quality.red_flag_occurrences': [1, '4f1ac731b20427f7'],
    'quality.red_flag_rate': [1, '61ff52c36df1c327'],
    'queue.awaiting_review': [1, '67fd08cb86723581'],
    'queue.awaiting_verification': [1, '97d9554e7dffcd1b'],
    'queue.critical_open': [1, '7fc240605dfdc24f'],
    'queue.due_soon': [1, '8644aa019c8b3e1c'],
    'queue.my_coaching': [1, 'e6f99b220493fa6c'],
    'queue.my_drafts': [1, '0e588d8f6ebc495d'],
    'queue.my_returned': [1, '194d204205aaf357'],
    'queue.open_operations': [2, 'da2c640c30ae9067'],
    'queue.overdue': [1, '8c845c1e024c5054'],
    'queue.recurrence_active': [1, '531e1f380c88deec'],
    'queue.recurrence_routed': [1, '3fa5734460c923bf'],
    'recur.active_by_tier': [1, 'd4ea81fe93ea3201'],
    'recur.median_days_to_resolve': [1, 'f9e1b88982f04a8e'],
    'recur.opened': [1, '13a6a85dfd3ccf91'],
    'recur.resolved': [1, '2837d2cc024a73cf'],
    'review.decisions': [1, '85ae41ae52341923'],
    'review.escalation_rate': [1, '7e4a788bcbae26f1'],
    'review.rating_kappa': [1, '811af5bfe77cf153'],
    'review.rating_within_one': [1, 'de88ed707b4406e9'],
    'review.ratings_changed': [1, 'cfcb887b8a9f2041'],
    'review.return_rate': [1, 'a2117c14f57ca1a6'],
    'review.return_reasons': [1, 'b70a37532ddfaa8c'],
    'rubric.avg_rating': [1, 'cddd718264b455e9'],
    'rubric.care_navigator_avg_rating': [1, '2d19ee0f7445c699'],
    'rubric.na_count': [1, '82d067e1249e9587'],
    'rubric.rated_count': [1, '7eabfdeed8d65ff5'],
    'sla.attempts': [1, '40ed8d50ec225d9c'],
    'sla.breaches_by_category': [1, 'c79b5d6c28f9cb51'],
    'sla.compliance_incl_open': [1, '9735bb51357537ef'],
    'sla.distinct_evaluations': [1, 'f11c1d5febef80fc'],
    'sla.finalized_compliance': [1, 'f75e8a4f686bef0b'],
    'sla.median_duration': [1, 'a82b376b5b202d24'],
    'sla.outcome': [1, '83f5ab89d812d5be'],
    'sla.queue_aging': [1, '6d994c8b9e239719'],
    'sla.repeated_attempts': [1, 'afb3c98cf2c5443a'],
    'sla.stage_compliance': [1, 'e52d72d2b9860ec3'],
    'submission.time_to_submit': [1, '43165efa7db25ccd'],
  }),
});

const ENTRY_FIELDS = ['label', 'unit', 'population', 'periodBasis', 'numerator', 'params', 'minN', 'timeDependent', 'definitionVersion', 'roles', 'drill'];
const DEFINITION_FIELDS = ['population', 'periodBasis', 'numerator', 'denominator', 'aggregate'];

// ---------------------------------------------------------------------------
// Fingerprints and the lock check

/** Canonical text of a definition value: sorted object keys, functions by their source. */
function canonical(value) {
  if (typeof value === 'function') return JSON.stringify(`fn:${String(value)}`);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
      .join(',')}}`;
  }
  return value === undefined ? 'null' : JSON.stringify(value);
}

/** 64-bit FNV-1a over UTF-8 text, as 16 hex digits. */
function fnv1a64(text) {
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(text)) {
    hash ^= BigInt(byte);
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, '0');
}

/** The fingerprint of an entry's definition fields. */
function definitionFingerprint(entry) {
  return fnv1a64(canonical(Object.fromEntries(DEFINITION_FIELDS.map((field) => [field, entry[field] ?? null]))));
}

/** The lock record of a catalog. */
function lockOf(catalog, catalogVersion) {
  return {
    catalogVersion,
    entries: Object.fromEntries(
      Object.keys(catalog)
        .sort()
        .map((key) => [key, [catalog[key].definitionVersion, definitionFingerprint(catalog[key])]]),
    ),
  };
}

/**
 * The lock rule violations of a catalog against a recorded lock:
 *   - `definition_changed_without_version` (RPT-CAT-003): a recorded key whose
 *     definition fingerprint changed while its definitionVersion did not increase;
 *   - `version_increased_without_catalog_version` (RPT-CAT-004): a recorded
 *     key whose definitionVersion increased while CATALOG_VERSION did not.
 * @spec RPT-CAT-003, RPT-CAT-004
 */
function lockViolations(recorded, catalog, catalogVersion) {
  const violations = [];
  for (const [key, [recordedVersion, recordedFingerprint]] of Object.entries(recorded.entries)) {
    const entry = catalog[key];
    if (!entry) continue;
    if (definitionFingerprint(entry) !== recordedFingerprint && !(entry.definitionVersion > recordedVersion)) {
      violations.push({ key, rule: 'definition_changed_without_version' });
    }
    if (entry.definitionVersion > recordedVersion && !(catalogVersion > recorded.catalogVersion)) {
      violations.push({ key, rule: 'version_increased_without_catalog_version' });
    }
  }
  return violations;
}

/** A small synthetic catalog for the lock rule tests. */
function syntheticCatalog() {
  return {
    'quality.evaluations': { population: 'counted_evaluations', periodBasis: 'encounter_date', numerator: 'counted', aggregate: 'count', definitionVersion: 1 },
    'review.escalation_rate': { population: 'review_decisions', periodBasis: 'decision_date', numerator: 'assigned_to_operations', denominator: 'dispositions', definitionVersion: 2 },
  };
}

// ---------------------------------------------------------------------------
// Slice-3 catalog keys by population (reporting design, Populations table "Used for" column and the catalog tables)

const POPULATION_OF = Object.freeze({
  live_evaluations: [
    'queue.my_drafts',
    'queue.my_returned',
    'queue.awaiting_review',
    'queue.awaiting_verification',
    'queue.my_coaching',
    'queue.open_operations',
    'queue.due_soon',
    'queue.overdue',
    'queue.critical_open',
    'flow.status_now',
    'ops.open_coaching',
    'ops.overdue',
    'ops.awaiting_verification',
  ],
  submitted_evaluations: ['evaluations.submitted', 'submission.time_to_submit', 'quality.awaiting_validation'],
  counted_evaluations: [
    'quality.evaluations',
    'quality.avg_score',
    'quality.classification_mix',
    'quality.meets_rate',
    'quality.red_flag_rate',
    'quality.red_flag_occurrences',
    'quality.critical_failure_rate',
    'quality.critical_failure_occurrences',
    'quality.flags_by_code',
    'rubric.avg_rating',
    'rubric.rated_count',
    'rubric.na_count',
    'rubric.care_navigator_avg_rating',
    'coaching.score_change_after',
    'groundtruth.evaluations',
    'groundtruth.evidence_coverage',
    'groundtruth.rated_share',
    'groundtruth.critical_failure_examples',
  ],
  review_decisions: ['review.decisions', 'review.escalation_rate', 'review.return_rate'],
  coaching_closures: ['coaching.first_pass_acceptance', 'ops.first_pass_acceptance'],
  coaching_returns: ['coaching.returns', 'ops.returns'],
  sla_attempts: [
    'sla.attempts',
    'sla.repeated_attempts',
    'sla.distinct_evaluations',
    'sla.outcome',
    'sla.finalized_compliance',
    'sla.compliance_incl_open',
    'sla.stage_compliance',
    'sla.breaches_by_category',
    'sla.median_duration',
    'sla.queue_aging',
    'ops.coaching_compliance',
  ],
  recurrence_cases: ['queue.recurrence_active', 'queue.recurrence_routed', 'recur.active_by_tier', 'recur.opened', 'recur.resolved', 'recur.median_days_to_resolve'],
  workflow_transitions: ['flow.transitions'],
});

const SLICE3_KEYS = Object.values(POPULATION_OF).flat();

/** The keys RPT-INSTANT-004 names: every work count split or filtered by SLA live state, and the listed metrics. */
const TIME_DEPENDENT_KEYS = Object.freeze([
  'queue.awaiting_review',
  'queue.awaiting_verification',
  'queue.due_soon',
  'queue.overdue',
  'sla.outcome',
  'sla.compliance_incl_open',
  'sla.stage_compliance',
  'sla.queue_aging',
  'ops.overdue',
  'ops.coaching_compliance',
  'flow.status_now',
]);

// ---------------------------------------------------------------------------

describe('the catalog held as data', () => {
  // @spec RPT-CAT-001, RPT-CAT-007
  it('holds METRICS as a plain object of entries keyed by metric key, each with exactly the RPT-CAT-001 fields', () => {
    expect(Object.getPrototypeOf(METRICS) === Object.prototype || Object.getPrototypeOf(METRICS) === null).toBe(true);
    expect(Object.keys(METRICS).length).toBeGreaterThan(0);
    for (const [key, entry] of Object.entries(METRICS)) {
      const fields = Object.keys(entry);
      for (const field of ENTRY_FIELDS) expect(fields, `${key} lacks ${field}`).toContain(field);
      const hasDenominator = fields.includes('denominator');
      const hasAggregate = fields.includes('aggregate');
      expect(hasDenominator !== hasAggregate, `${key} needs exactly one of denominator and aggregate`).toBe(true);
      if (fields.includes('allow')) expect(typeof entry.allow, `${key}: allow is a function`).toBe('function');
      expect(fields.filter((f) => !ENTRY_FIELDS.includes(f) && f !== 'denominator' && f !== 'aggregate' && f !== 'allow'), `${key} has fields outside RPT-CAT-001`).toEqual([]);
      expect(typeof entry.label).toBe('string');
      expect(entry.label.trim().length).toBeGreaterThan(0);
      expect(['count', 'rate', 'score', 'rating', 'hours', 'minutes', 'coefficient']).toContain(entry.unit);
      expect(hasDenominator, `${key}: a rate has a denominator and nothing else does`).toBe(entry.unit === 'rate');
      expect(typeof entry.timeDependent).toBe('boolean');
      expect(Number.isInteger(entry.definitionVersion) && entry.definitionVersion >= 1).toBe(true);
      expect(Number.isInteger(entry.minN) && entry.minN >= 0).toBe(true);
    }
  });

  // @spec RPT-CAT-001
  it('holds every slice-3 metric of the design catalog tables', () => {
    for (const key of SLICE3_KEYS) expect(METRICS, key).toHaveProperty([key]);
  });

  // @spec RPT-CAT-002
  it('exposes CATALOG_VERSION as a module constant: a positive integer', () => {
    expect(Number.isInteger(CATALOG_VERSION)).toBe(true);
    expect(CATALOG_VERSION).toBeGreaterThanOrEqual(1);
  });
});

describe('the catalog lock', () => {
  // @spec RPT-CAT-003
  it('fails when an entry changes its population, periodBasis, numerator, denominator or aggregate without a higher definitionVersion', () => {
    const recorded = lockOf(syntheticCatalog(), 4);
    for (const field of DEFINITION_FIELDS) {
      const changed = syntheticCatalog();
      changed['review.escalation_rate'][field] = `${changed['review.escalation_rate'][field] ?? 'none'}_changed`;
      expect(lockViolations(recorded, changed, 4), field).toEqual([{ key: 'review.escalation_rate', rule: 'definition_changed_without_version' }]);
      changed['review.escalation_rate'].definitionVersion = 3;
      expect(lockViolations(recorded, changed, 5), `${field} with both versions raised`).toEqual([]);
    }
    const relabelled = syntheticCatalog();
    relabelled['quality.evaluations'].label = 'Counted evaluations (renamed)';
    expect(lockViolations(recorded, relabelled, 4)).toEqual([]);
  });

  // @spec RPT-CAT-004
  it('fails when an entry raises its definitionVersion without a higher CATALOG_VERSION', () => {
    const recorded = lockOf(syntheticCatalog(), 4);
    const raised = syntheticCatalog();
    raised['quality.evaluations'].aggregate = 'distinct_count';
    raised['quality.evaluations'].definitionVersion = 2;
    expect(lockViolations(recorded, raised, 4)).toEqual([{ key: 'quality.evaluations', rule: 'version_increased_without_catalog_version' }]);
    expect(lockViolations(recorded, raised, 5)).toEqual([]);
  });

  // @spec RPT-CAT-003
  it('finds no definition of the live catalog changed without a higher definitionVersion', () => {
    expect(lockViolations(RECORDED_CATALOG, METRICS, CATALOG_VERSION).filter((v) => v.rule === 'definition_changed_without_version')).toEqual([]);
  });

  // @spec RPT-CAT-004
  it('finds no definitionVersion of the live catalog raised without a higher CATALOG_VERSION', () => {
    expect(lockViolations(RECORDED_CATALOG, METRICS, CATALOG_VERSION).filter((v) => v.rule === 'version_increased_without_catalog_version')).toEqual([]);
  });

  // @spec RPT-CAT-003, RPT-CAT-004
  it('records the live catalog, so the next definition change is caught', () => {
    const live = lockOf(METRICS, CATALOG_VERSION);
    const message = `Record the catalog lock in RECORDED_CATALOG of this file:\n${JSON.stringify(live, null, 2)}`;
    expect({ catalogVersion: RECORDED_CATALOG.catalogVersion, entries: { ...RECORDED_CATALOG.entries } }, message).toEqual(live);
  });
});

describe('key naming', () => {
  // @spec RPT-CAT-005
  it('names every metric key in dotted lower_snake_case', () => {
    const pattern = /^[a-z][a-z0-9]*(_[a-z0-9]+)*(\.[a-z][a-z0-9]*(_[a-z0-9]+)*)+$/;
    for (const key of Object.keys(METRICS)) expect(key, key).toMatch(pattern);
    for (const bad of ['Quality.evaluations', 'quality.avgScore', 'quality', 'quality.avg-score', 'quality..avg', 'quality.classification_mix[medium]']) {
      expect(pattern.test(bad), bad).toBe(false);
    }
  });
});

describe('populations of the catalog entries', () => {
  // @spec RPT-POP-003, RPT-POP-006, RPT-POP-007, RPT-POP-009, RPT-POP-010, RPT-POP-011, RPT-POP-012, RPT-POP-013, RPT-POP-014, RPT-POP-020
  it('defines every catalog metric over exactly one named population, the one the design assigns it', () => {
    const names = Object.keys(POPULATION_OF);
    for (const [key, entry] of Object.entries(METRICS)) {
      expect(typeof entry.population, key).toBe('string');
    }
    for (const [population, keys] of Object.entries(POPULATION_OF)) {
      for (const key of keys) expect(METRICS[key]?.population, key).toBe(population);
    }
    const slice3Populations = new Set(SLICE3_KEYS.map((key) => METRICS[key]?.population));
    expect([...slice3Populations].sort()).toEqual([...names].sort());
  });
});

describe('time-dependence flags', () => {
  // @spec RPT-INSTANT-004
  it('declares timeDependent true for each live-state work count and each listed metric, and false for every other slice-3 key', () => {
    for (const key of TIME_DEPENDENT_KEYS) expect(METRICS[key]?.timeDependent, key).toBe(true);
    for (const key of SLICE3_KEYS.filter((k) => !TIME_DEPENDENT_KEYS.includes(k))) {
      expect(METRICS[key]?.timeDependent, key).toBe(false);
    }
  });
});

describe('drill-down row counts', () => {
  // drillWorld(): the population world plus the records that give every
  // slice-3 figure a non-zero n or denominator for at least one actor below.
  const world = drillWorld();
  const snapshot = snapshotOf({ evaluations: world.evaluations, recurrenceCases: world.recurrenceCases });
  const period = { fromDate: '2026-09-01', toDate: '2026-10-05' };
  const PASSES = [
    ...['qaLead', 'admin', 'director', 'opsLead', 'qas', 'opsA'].map((actorKey) => ({ actorKey })),
    ...['qas', 'opsA', 'qaLead'].map((actorKey) => ({ actorKey, page: 'me' })),
  ];
  const keys = Object.keys(METRICS).filter((key) => SLICE3_KEYS.includes(key));

  for (const { actorKey, page } of PASSES) {
    // @spec RPT-CAT-006
    it(`returns, for every catalog metric recomputed at the figure's instant and store revision, as many drill rows as the figure (${actorKey}${page ? `, page ${page}` : ''})`, () => {
      const actor = actorOf(actorKey);
      const scope = { ...period, ...(page ? { page } : {}) };
      const request = { metrics: keys.map((key) => ({ key, params: sampleParamsFor(key) })), ...scope };
      const result = computeAt(request, snapshot, actor, { now: AS_OF_ISO });
      expect(result.storeEpoch).toBe(snapshot.storeEpoch);
      expect(result.storeRev).toBe(snapshot.storeRev);
      keys.forEach((key, i) => {
        const value = result.values[i];
        expect(value.error, `${key} failed`).toBeUndefined();
        expect(value.key).toBe(key);
        for (const part of value.drill.parts) {
          const rows = drillAt({ key, params: value.params, part, ...scope }, snapshot, actor, { now: result.asOfIso });
          if (part === 'numerator') expect(rows.length, `${key} numerator`).toBe(value.numerator);
          else if (part === 'denominator') expect(rows.length, `${key} denominator`).toBe(value.denominator);
          else {
            expect(rows.length, `${key} population`).toBe(value.n);
            if (value.unit === 'count') expect(rows.length, `${key} count`).toBe(value.value);
          }
        }
      });
    });
  }

  // @spec RPT-CAT-006
  it('reaches a non-zero n or denominator for every slice-3 metric in at least one pass, so no row-count check above is 0 against 0', () => {
    const largest = new Map(keys.map((key) => [key, 0]));
    for (const { actorKey, page } of PASSES) {
      const request = { metrics: keys.map((key) => ({ key, params: sampleParamsFor(key) })), ...period, ...(page ? { page } : {}) };
      computeAt(request, snapshot, actorOf(actorKey), { now: AS_OF_ISO }).values.forEach((value) => {
        largest.set(value.key, Math.max(largest.get(value.key), value.n ?? 0, value.denominator ?? 0));
      });
    }
    expect(keys.filter((key) => largest.get(key) === 0)).toEqual([]);
    expect(keys).toHaveLength(SLICE3_KEYS.length);
  });
});

describe('drill-down row counts of the slice-5 review metrics', () => {
  // Three reworked cycles validated in September (L1 changed on two, L2 on
  // one, one pair "na"), one return without a code, so every part and the
  // no_reason_code exclusion hold rows.
  const results = (l1, l2) => rptContent({ results: { L1: resultEntry(l1), L2: resultEntry(l2, { nameSnapshot: 'Needs assessment' }) } });
  const cycle = (id, n, [s1, s2], [v1, v2], codes) =>
    rptEvaluation({
      id,
      status: 'assigned_ops',
      versions: [rptVersion(1, { content: results(s1, s2) }), rptVersion(2, { content: results(v1, v2) })],
      reviewDecisions: [
        { ...reviewDecision(n, 'returned_for_rework', { versionNumber: 1, decidedAtIso: '2026-09-10T16:00:00.000Z' }), returnReasonCodes: codes },
        reviewDecision(n + 1, 'assigned_to_operations', { versionNumber: 2, decidedAtIso: '2026-09-12T16:00:00.000Z' }),
      ],
    });
  const cited = [{ code: 'rubric_ambiguous', labelSnapshot: 'Rubric ambiguous', target: 'L1' }];
  const evaluations = [
    cycle('EV-1901', 19010, [3, 4], [5, 4], cited),
    cycle('EV-1902', 19020, [4, 'na'], [2, 3], cited),
    cycle('EV-1903', 19030, [2, 2], [2, 2], []),
  ];
  const snapshot = snapshotOf({ evaluations });
  const period = { fromDate: '2026-09-01', toDate: '2026-09-30' };
  const metrics = [
    { key: 'review.return_reasons', params: { reasonCode: 'rubric_ambiguous' } },
    ...['review.ratings_changed', 'review.rating_within_one', 'review.rating_kappa'].flatMap((key) => ['L1', 'L2'].map((rubricCode) => ({ key, params: { rubricCode } }))),
  ];

  // @spec RPT-CAT-006, RPT-DRILL-027
  it('returns as many drill rows as each review figure and its excluded count', () => {
    const actor = actorOf('admin');
    const result = computeAt({ metrics, ...period }, snapshot, actor, { now: AS_OF_ISO });
    result.values.forEach((value) => {
      const label = `${value.key} ${JSON.stringify(value.params)}`;
      expect(value.error, label).toBeUndefined();
      expect(value.n + (value.denominator ?? 0), `${label} is not 0 against 0`).toBeGreaterThan(0);
      for (const part of value.drill.parts) {
        const rows = drillAt({ key: value.key, params: value.params, part, ...period }, snapshot, actor, { now: result.asOfIso });
        if (part === 'numerator') expect(rows.length, `${label} numerator`).toBe(value.numerator);
        else if (part === 'denominator') expect(rows.length, `${label} denominator`).toBe(value.denominator);
        else expect(rows.length, `${label} population`).toBe(value.n);
      }
      for (const [reason, count] of Object.entries(value.excluded)) {
        if (reason !== 'no_reason_code') continue;
        const rows = drillAt({ key: value.key, params: value.params, part: 'excluded', group: reason, ...period }, snapshot, actor, { now: result.asOfIso });
        expect(rows.length, `${label} excluded ${reason}`).toBe(count);
      }
    });
    expect(result.values[0].excluded.no_reason_code).toBe(1);
  });
});

describe('Stage work-count names', () => {
  // @spec RPT-WORK-032
  it('labels the two stage work counts by their STAGE_LABELS stage names', () => {
    expect(METRICS['queue.awaiting_review'].label).toBe(`Awaiting ${STAGE_LABELS.qa_lead_review}`);
    expect(METRICS['queue.awaiting_verification'].label).toBe(`Awaiting ${STAGE_LABELS.qa_lead_verification}`);
    expect(METRICS['queue.awaiting_verification'].label).toBe('Awaiting QA Lead Verification');
  });
});
