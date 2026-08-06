// @vitest-environment node
//
// The reporting drill-down (sub-slice 3c, area C8): the drill-target codec
// `encodeDrillTarget` and `decodeDrillTarget` of the shared reporting module
// (src/domain/metrics.js), the drill-down reproducibility invariant over
// hand-built fixtures and over the seeded store, the typed drill rows, and
// POST /api/reports/queries/drilldown: its inputs, paging, asOfIso window,
// authorization, refusals and `meta.changedSinceFigure`.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Drill-down and Reproducibility; Drill-target encoding; Drill rows; Work
// counts: live-state splits with the `no_open_attempt` and
// `multiple_open_attempts` buckets, "Every work count drills through the
// drill-down query, never through the All Evaluations list"; The MetricValue
// contract: `drill.parts` and `drill.fingerprints`), SLA's effectiveBreach
// rule (docs/intent/sla/sla-design.md) and decisions G22 and G23 of
// docs/research/slice3/decisions-3.md.
//
// Contract the tests fix where the designs leave the shape open:
//   - encodeDrillTarget(target) returns the query string with no leading
//     `?`, each value percent-encoded as encodeURIComponent does; `params` is
//     written as `name:value` pairs joined by `,`, `programCodes` joined by
//     `,`, and `filter` as the EvaluationFilter's own query text
//     (encodeEvaluationFilter), itself percent-encoded as one value;
//   - decodeDrillTarget(query) takes that query string and returns
//     `{ target, errors }` (the shape of decodeEvaluationFilter), `errors`
//     keyed by the failing parameter and empty when the target is valid;
//   - a target and a drill-down body are `{ key, params, part, group?,
//     fromDate?, toDate?, preset?, programCodes?, filter?, asOfIso,
//     storeEpoch, fp }`, `params` an object, `programCodes` an array and
//     `filter` the plain object of EvaluationFilter parameter strings;
//   - the pure core is rpt-domain-fixtures.js `computeAt` and `drillAt`
//     (computeMetrics and drillRows, rows as an array); a figure split into
//     buckets carries `split: { <bucket>: count }` and its drill takes the
//     bucket as `group`;
//   - drill rows carry `rowType` (`evaluation`, `attempt`, `decision`,
//     `closure`, `occurrence`, `case`, `transition`, `rubric_result`), and:
//       evaluation: id, countedVersionNumber (null outside quality figures),
//         countedVersionId (quality figures), programCode, careNavigatorId,
//         careNavigatorName (current master-data name), careNavigatorRecordedAs
//         (the name recorded on the version when it differs, else null),
//         qasUserId, qasName, encounterDate, score, scoreClassification,
//         flags (sorted flag codes), status, slaLiveState and mrnMasked, never
//         an `mrn`;
//       attempt: id, evaluationId, stageType, attemptNumber, startedAtIso,
//         deadlineIso, closedAtIso, outcome, breachCategoryId,
//         breachCategoryLabel, breachCategoryAlsoRecordedAs (other labels in
//         the period), breachExplanation and deletedDraft;
//       decision: id, evaluationId, decision; closure: id, evaluationId, kind;
//       occurrence: flagCode, evaluationIds; case: id;
//       transition: evaluationId, from, to, atIso, byUserId;
//       rubric_result: evaluationId, rubricCode, nameSnapshot, rating,
//         evidenceTimestampPresent;
//   - the drill-down response is `{ data: rows, meta: { storeEpoch,
//     storeRev, total, nextCursor, changedSinceFigure } }`; the 403 action is
//     `reports.drilldown`.
//
// Partial in slice 3: RPT-DRILL-015 covers decision rows without reasons,
// closure, occurrence, case, transition and rubric result rows (reasons and
// rating pairs slice 5, measured attempts slice 4); RPT-DRILL-025 covers
// transition and rubric result rows (rating pair slice 5, measured attempt
// slice 4); RPT-DRILL-016's "as validated" label is the drill page's (3e).
//
// Test data only: every name, MRN and identifier is synthetic.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { decodeEvaluationFilter, encodeEvaluationFilter } from '../../../src/domain/evaluationFilter.js';
import { maskMrn } from '../../../src/domain/masking.js';
import { decodeDrillTarget, drillFingerprint, encodeDrillTarget, METRICS } from '../../../src/domain/metrics.js';
import { attemptLiveState } from '../../../src/domain/sla.js';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  actorOf,
  AS_OF_ISO,
  closureEntry,
  coachingResponseEntry,
  computeAt,
  countingSituations,
  drillAt,
  his,
  populationOf,
  drillWorld,
  populationWorld,
  resultEntry,
  reviewDecision,
  rptAttempt,
  rptContent,
  rptEvaluation,
  rptVersion,
  sampleParamsFor,
  snapshotOf,
  STORE_EPOCH,
  USERS,
} from '../../helpers/server/rpt-domain-fixtures.js';
import { ALL_ROLE_KEYS, drillBodyFor, expectedTotalOf, SEEDED_PERIOD, SEEDED_SERVER_START_ISO, startRptServer } from '../../helpers/server/rpt-test-server.js';
import { SEED_HOOK_TIMEOUT_MS } from '../../helpers/server/seed-runner.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const CN_ID = 'CN-01JA4M2Q7X9K3T5V8B0C6D1E2F';
const FP = 'a1b2c3d4e5f60718';
const PERIOD = Object.freeze({ fromDate: '2026-09-01', toDate: '2026-10-05' });
const FIXTURE_ACTORS = Object.freeze(['qas', 'qaLead', 'opsA', 'opsLead', 'director', 'admin']);
const LIVE_BUCKETS = Object.freeze(['on_track', 'due_soon', 'overdue', 'overdue_follow_up', 'no_open_attempt', 'multiple_open_attempts']);
const HOUR_MS = 60 * 60 * 1000;
/** A well-formed fingerprint matching no figure (authorization does not depend on it). */
const ANY_FP = '0000000000000000';

const sum = (numbers) => numbers.reduce((a, b) => a + b, 0);

/** The EvaluationFilter query text of a plain filter object, as the codec writes it. */
function filterText(filter) {
  const { filter: decoded, errors } = decodeEvaluationFilter(filter);
  if (errors && Object.keys(errors).length > 0) throw new Error(`Filter rejected: ${JSON.stringify(errors)}`);
  return new URLSearchParams(encodeEvaluationFilter(decoded)).toString();
}

/** A drill target with every parameter of the encoding table. */
function fullTarget() {
  return {
    key: 'sla.median_duration',
    params: { stageType: 'ops_coaching' },
    part: 'population',
    group: '2026-09-07',
    fromDate: '2026-09-06',
    toDate: '2026-10-05',
    preset: 'last_30_days',
    programCodes: ['HAVEN', 'NOVA'],
    filter: { careNavigatorId: CN_ID },
    page: 'me',
    asOfIso: AS_OF_ISO,
    storeEpoch: STORE_EPOCH,
    fp: FP,
  };
}

/** A work-count drill target: no params, no period. */
function workCountTarget(overrides = {}) {
  return { key: 'queue.my_coaching', params: {}, part: 'population', group: 'returned_to_me', asOfIso: AS_OF_ISO, storeEpoch: STORE_EPOCH, fp: FP, ...overrides };
}

// ---------------------------------------------------------------------------
// Drill-target encoding

describe('drill-target encoding', () => {
  // @spec RPT-DRILL-022
  it('writes exactly the drill-down request, parameters in the table order, values percent-encoded', () => {
    const expected = [
      'key=sla.median_duration',
      'params=stageType%3Aops_coaching',
      'part=population',
      'group=2026-09-07',
      'fromDate=2026-09-06',
      'toDate=2026-10-05',
      'preset=last_30_days',
      'programCodes=HAVEN%2CNOVA',
      `filter=${encodeURIComponent(filterText({ careNavigatorId: CN_ID }))}`,
      'page=me',
      'asOfIso=2026-10-05T14%3A00%3A00.000Z',
      `storeEpoch=${STORE_EPOCH}`,
      `fp=${FP}`,
    ].join('&');
    expect(encodeDrillTarget(fullTarget())).toBe(expected);
  });

  // @spec RPT-DRILL-022
  it('leaves out params when empty and the group, period, programs and filter when absent', () => {
    expect(encodeDrillTarget(workCountTarget())).toBe(
      `key=queue.my_coaching&part=population&group=returned_to_me&asOfIso=2026-10-05T14%3A00%3A00.000Z&storeEpoch=${STORE_EPOCH}&fp=${FP}`,
    );
    const { group, ...noGroup } = workCountTarget();
    expect(group).toBe('returned_to_me');
    expect(encodeDrillTarget(noGroup)).toBe(`key=queue.my_coaching&part=population&asOfIso=2026-10-05T14%3A00%3A00.000Z&storeEpoch=${STORE_EPOCH}&fp=${FP}`);
  });

  // @spec RPT-DRILL-022
  it('sorts params by name, so one figure always encodes to the same string', () => {
    const base = { key: 'flow.transitions', part: 'population', fromDate: '2026-09-01', toDate: '2026-09-30', asOfIso: AS_OF_ISO, storeEpoch: STORE_EPOCH, fp: FP };
    const one = encodeDrillTarget({ ...base, params: { to: 'assigned_ops', from: 'submitted' } });
    const two = encodeDrillTarget({ fp: FP, storeEpoch: STORE_EPOCH, asOfIso: AS_OF_ISO, toDate: '2026-09-30', fromDate: '2026-09-01', part: 'population', params: { from: 'submitted', to: 'assigned_ops' }, key: 'flow.transitions' });
    expect(one).toBe(two);
    expect(one).toContain('params=from%3Asubmitted%2Cto%3Aassigned_ops&');
  });

  // @spec RPT-DRILL-022
  it('decodes what it encodes back to the same request', () => {
    for (const target of [fullTarget(), workCountTarget()]) {
      const decoded = decodeDrillTarget(encodeDrillTarget(target));
      expect(decoded.errors).toEqual({});
      expect(decoded.target).toEqual(target);
    }
  });

  // @spec RPT-DRILL-022, RPT-DRILL-023
  it('reports an unknown parameter or value on that parameter', () => {
    const valid = encodeDrillTarget(workCountTarget());
    const cases = [
      [`${valid}&colour=teal`, 'colour'],
      [valid.replace('part=population', 'part=total'), 'part'],
      [valid.replace('key=queue.my_coaching', 'key=queue.no_such_count'), 'key'],
      [valid.replace('part=population', 'params=bogus%3A1&part=population'), 'params'],
      [valid.replace('asOfIso=2026-10-05T14%3A00%3A00.000Z', 'asOfIso=yesterday'), 'asOfIso'],
      [valid.replace('asOfIso=', 'page=overview&asOfIso='), 'page'],
    ];
    for (const [query, parameter] of cases) {
      const decoded = decodeDrillTarget(query);
      expect(Object.keys(decoded.errors), query).toEqual([parameter]);
    }
  });
});

// ---------------------------------------------------------------------------
// The reproducibility invariant over hand-built fixtures

/**
 * Computes every catalog metric for one actor and checks that each drill part
 * and each bucket of a split recomputed at the figure's asOfIso has exactly
 * the figure's count. Returns the number of drills checked.
 */
/** The row types that belong to an evaluation (RPT-DRILL-026). */
const EVALUATION_BOUND_ROW_TYPES = Object.freeze(['evaluation', 'attempt', 'decision', 'closure', 'coaching_return', 'occurrence', 'transition', 'rubric_result']);

/** Asserts the fields every drill row carries; adds each row type seen to `seen`. */
function checkRowFields(rows, where, seen = new Set()) {
  for (const row of rows) {
    expect(typeof row.rowType, `${where} rowType`).toBe('string');
    expect(typeof row.id === 'string' && row.id !== '', `${where} ${row.rowType} id`).toBe(true);
    if (EVALUATION_BOUND_ROW_TYPES.includes(row.rowType)) expect(typeof row.evaluationId === 'string' && row.evaluationId !== '', `${where} ${row.rowType} evaluationId`).toBe(true);
    if (row.rowType === 'evaluation') expect(row.evaluationId, `${where} evaluation row`).toBe(row.id);
    seen.add(row.rowType);
  }
  return seen;
}

function checkInvariant(snapshot, actorKey, label, seen = new Set()) {
  const actor = actorOf(actorKey);
  const keys = Object.keys(METRICS);
  const request = { metrics: keys.map((key) => ({ key, params: sampleParamsFor(key) })), ...PERIOD };
  const result = computeAt(request, snapshot, actor);
  let checked = 0;
  result.values.forEach((value, i) => {
    const where = `${label}, ${actorKey}, ${keys[i]}`;
    expect(value.error, `${where} failed`).toBeUndefined();
    for (const part of value.drill.parts) {
      const rows = drillAt({ key: value.key, params: value.params, part, ...PERIOD }, snapshot, actor, { now: result.asOfIso });
      expect(rows.length, `${where} ${part}`).toBe(expectedTotalOf(value, part));
      checkRowFields(rows, `${where} ${part}`, seen);
      checked += 1;
    }
    if (value.split) {
      const part = value.drill.parts.includes('population') ? 'population' : 'denominator';
      const total = part === 'population' ? (value.unit === 'count' ? value.value : value.n) : value.denominator;
      expect(sum(Object.values(value.split)), `${where} buckets sum to the figure`).toBe(total);
      for (const [bucket, count] of Object.entries(value.split)) {
        const rows = drillAt({ key: value.key, params: value.params, part, group: bucket, ...PERIOD }, snapshot, actor, { now: result.asOfIso });
        expect(rows.length, `${where} bucket ${bucket}`).toBe(count);
        checkRowFields(rows, `${where} bucket ${bucket}`, seen);
        checked += 1;
      }
    }
  });
  return checked;
}

const LIVE_STATE_INSTANTS = Object.freeze({
  on_track: {},
  due_soon: { dueSoonAtIso: '2026-10-05T12:00:00.000Z' },
  overdue: { dueSoonAtIso: '2026-10-02T14:00:00.000Z', deadlineIso: '2026-10-05T12:00:00.000Z' },
  overdue_follow_up: { dueSoonAtIso: '2026-10-01T16:00:00.000Z', deadlineIso: '2026-10-02T14:00:00.000Z', followUpAtIso: '2026-10-05T12:00:00.000Z' },
});

/**
 * One evaluation per live-state bucket (the four live states at AS_OF_ISO,
 * no open attempt, two open attempts) in each status that holds an open
 * attempt: draft, submitted, returned, assigned_ops and coaching_delivered.
 * A draft is never in the no-open-attempt case (a draft without an attempt
 * is not yet timed).
 */
function liveStateWorld() {
  const qas = USERS.qas.id;
  const opsA = USERS.opsA.id;
  const stages = [
    { status: 'draft', stageType: 'qas_submission', owners: [qas] },
    { status: 'submitted', stageType: 'qa_lead_review', owners: [] },
    { status: 'returned', stageType: 'qas_rework', owners: [qas] },
    { status: 'assigned_ops', stageType: 'ops_coaching', owners: [opsA] },
    { status: 'coaching_delivered', stageType: 'qa_lead_verification', owners: [] },
  ];
  const evaluations = [];
  stages.forEach(({ status, stageType, owners }, s) => {
    LIVE_BUCKETS.forEach((bucket, b) => {
      if (status === 'draft' && bucket === 'no_open_attempt') return;
      const num = 1400 + s * 10 + b;
      const n = num * 10;
      const content = rptContent({ mrn: `TST-${num}-0001`, encounterLocal: `2026-09-${String(10 + s * 3 + (b % 3)).padStart(2, '0')}T10:30` });
      let open = [];
      if (bucket in LIVE_STATE_INSTANTS) open = [rptAttempt({ n, stageType, owners, ...LIVE_STATE_INSTANTS[bucket] })];
      if (bucket === 'multiple_open_attempts') open = [rptAttempt({ n, stageType, owners }), rptAttempt({ n: n + 1, stageType, owners, attemptNumber: 2 })];
      const doneQas = rptAttempt({ n: n + 5, stageType: 'qas_submission', owners: [qas], startedAtIso: '2026-09-21T14:00:00.000Z', closedAtIso: '2026-09-22T15:00:00.000Z' });
      const common = { id: `EV-${num}`, status, slaAttempts: status === 'draft' ? open : [doneQas, ...open] };
      if (status === 'draft') {
        evaluations.push(rptEvaluation({ ...common, versions: [], submittedAtIso: null, workingContent: content }));
      } else if (status === 'submitted') {
        evaluations.push(rptEvaluation({ ...common, versions: [content], counted: false }));
      } else if (status === 'returned') {
        evaluations.push(rptEvaluation({ ...common, versions: [content], counted: false, reviewDecisions: [reviewDecision(n + 2, 'returned_for_rework')] }));
      } else {
        const decision = reviewDecision(n + 2, 'assigned_to_operations', { assignedOpsUserId: opsA });
        const delivered = status === 'coaching_delivered';
        evaluations.push(
          rptEvaluation({
            ...common,
            versions: [content],
            reviewDecisions: [decision],
            assignedOpsUserId: opsA,
            opsAssigneeUserIds: [opsA],
            coachingResponse: delivered ? coachingResponseEntry(n + 3, { submittedByUserId: opsA, submittedAtIso: '2026-09-30T15:00:00.000Z' }) : null,
          }),
        );
      }
    });
  });
  return evaluations;
}

describe('reproducibility over hand-built fixtures', () => {
  // @spec RPT-DRILL-005, RPT-DRILL-004
  it('reproduces every catalog figure and every live-state bucket of every work count, for each role, with no open attempt, two open attempts and each live state at a fixed asOfIso', () => {
    const snapshot = snapshotOf({ evaluations: liveStateWorld() });
    let checked = 0;
    for (const actorKey of FIXTURE_ACTORS) checked += checkInvariant(snapshot, actorKey, 'live states');
    expect(checked).toBeGreaterThan(Object.keys(METRICS).length);

    // Every bucket is populated, so every bucket's drill was checked above.
    const admin = actorOf('admin');
    const result = computeAt({ metrics: [{ key: 'queue.awaiting_review', params: {} }, { key: 'queue.awaiting_verification', params: {} }] }, snapshot, admin);
    const allOnes = Object.fromEntries(LIVE_BUCKETS.map((bucket) => [bucket, 1]));
    expect(result.values[0].split).toEqual(allOnes);
    expect(result.values[1].split).toEqual(allOnes);
  });

  // @spec RPT-DRILL-005, RPT-DRILL-004
  it('reproduces every catalog figure for each counting-rule situation', () => {
    const situations = countingSituations();
    expect(situations.length).toBeGreaterThan(10);
    for (const situation of situations) {
      checkInvariant(snapshotOf({ evaluations: [situation.evaluation] }), 'admin', situation.name);
    }
    const together = snapshotOf({ evaluations: situations.map((s) => s.evaluation) });
    for (const actorKey of FIXTURE_ACTORS) checkInvariant(together, actorKey, 'all situations');
  });

  // @spec RPT-DRILL-005, RPT-DRILL-004, RPT-DRILL-026
  it('reproduces every catalog figure over the population world, for each role, every row carrying rowType, id and its evaluationId', () => {
    const world = drillWorld();
    const snapshot = snapshotOf({ evaluations: world.evaluations, recurrenceCases: world.recurrenceCases });
    const seen = new Set();
    for (const actorKey of FIXTURE_ACTORS) checkInvariant(snapshot, actorKey, 'population world', seen);
    expect([...seen].sort()).toEqual([...EVALUATION_BOUND_ROW_TYPES, 'case'].sort());
  });

  // @spec RPT-DRILL-005
  it('counts an SLA attempt on a soft-deleted draft in the SLA attempts population, its drill row marked "deleted draft"', () => {
    const world = populationWorld();
    const snapshot = snapshotOf({ evaluations: world.evaluations, recurrenceCases: world.recurrenceCases });
    const admin = actorOf('admin');
    const deletedId = world.ids.attempts.deletedDraft;
    expect(populationOf('sla.attempts', snapshot, admin).map((row) => row.id)).toContain(deletedId);

    const value = computeAt({ metrics: [{ key: 'sla.attempts', params: {} }], ...PERIOD }, snapshot, admin).values[0];
    const rows = drillAt({ key: 'sla.attempts', params: {}, part: 'population', ...PERIOD }, snapshot, admin);
    expect(rows.length).toBe(value.n);
    const row = rows.find((r) => r.id === deletedId);
    expect(row, 'the deleted draft attempt is a drill row').toBeDefined();
    expect(row.deletedDraft).toBe(true);
    expect(rows.filter((r) => r.id !== deletedId).every((r) => r.deletedDraft !== true)).toBe(true);
  });

  // @spec RPT-DRILL-005
  it('holds two closures for a coaching acceptance reopened by an Administrator and accepted again', () => {
    const world = populationWorld();
    const snapshot = snapshotOf({ evaluations: world.evaluations, recurrenceCases: world.recurrenceCases });
    const admin = actorOf('admin');
    const { ev1207Prior, ev1207Current } = world.ids.closures;
    expect(populationOf('coaching.first_pass_acceptance', snapshot, admin).map((row) => row.id)).toEqual(expect.arrayContaining([ev1207Prior, ev1207Current]));

    const value = computeAt({ metrics: [{ key: 'coaching.first_pass_acceptance', params: {} }], ...PERIOD }, snapshot, admin).values[0];
    const rows = drillAt({ key: 'coaching.first_pass_acceptance', params: {}, part: 'denominator', ...PERIOD }, snapshot, admin);
    expect(rows.length).toBe(value.denominator);
    expect(rows.filter((row) => row.evaluationId === 'EV-1207').map((row) => row.id).sort()).toEqual([ev1207Prior, ev1207Current].sort());
  });
});

// ---------------------------------------------------------------------------
// Typed drill rows over hand-built fixtures

const BREACH_CATEGORY_ID = 'BRC-01JA4M2Q7X9K3T5V8B0C6D1E2F';

function breach(label, documentedAtIso, explanation) {
  return { breachCategoryId: BREACH_CATEGORY_ID, categoryLabelSnapshot: label, explanation, otherReason: null, documentedByUserId: USERS.qas.id, documentedAtIso };
}

/** A withdrawn attempt documented under an older label, its restore continuation, and a later attempt documented under the renamed label. */
function attemptWorld() {
  const qas = USERS.qas.id;
  const window = { startedAtIso: '2026-09-14T14:00:00.000Z', dueSoonAtIso: '2026-09-15T14:00:00.000Z', deadlineIso: '2026-09-16T14:00:00.000Z', followUpAtIso: '2026-09-17T14:00:00.000Z' };
  const withdrawn = {
    ...rptAttempt({ n: 15011, stageType: 'qas_submission', owners: [qas], ...window, closedAtIso: '2026-09-18T14:00:00.000Z', closureKind: 'withdrawn', outcome: 'noncompliant' }),
    breachedAtIso: window.deadlineIso,
    breach: breach('Callback window missed', '2026-09-18T14:00:00.000Z', 'Draft deleted after the deadline passed.'),
    breachDocumentationStatus: 'documented',
  };
  const continuation = {
    ...rptAttempt({ n: 15012, stageType: 'qas_submission', owners: [qas], ...window, closedAtIso: '2026-09-21T15:00:00.000Z', outcome: 'noncompliant', continuesAttemptId: withdrawn.id, chainRootAttemptId: withdrawn.id }),
    breachedAtIso: window.deadlineIso,
    breach: null,
    breachDocumentationStatus: 'documented_on_predecessor',
  };
  const restored = rptEvaluation({
    id: 'EV-1501',
    status: 'submitted',
    versions: [rptVersion(1, { content: rptContent({ mrn: 'TST-1501-0001', encounterLocal: '2026-09-14T10:30' }), createdAtIso: '2026-09-21T15:00:00.000Z' })],
    counted: false,
    slaAttempts: [withdrawn, continuation, rptAttempt({ n: 15013, stageType: 'qa_lead_review', startedAtIso: '2026-09-21T15:00:00.000Z' })],
  });
  const late = {
    ...rptAttempt({
      n: 15021,
      stageType: 'qa_lead_review',
      startedAtIso: '2026-09-22T14:00:00.000Z',
      dueSoonAtIso: '2026-09-23T14:00:00.000Z',
      deadlineIso: '2026-09-24T14:00:00.000Z',
      followUpAtIso: '2026-09-25T14:00:00.000Z',
      closedAtIso: '2026-09-28T14:00:00.000Z',
      outcome: 'noncompliant',
    }),
    breachedAtIso: '2026-09-24T14:00:00.000Z',
    breach: breach('Callback window missed (renamed)', '2026-09-28T14:00:00.000Z', 'Review queue backed up.'),
    breachDocumentationStatus: 'documented',
  };
  const closed = rptEvaluation({
    id: 'EV-1502',
    status: 'closed',
    versions: [rptVersion(1, { content: rptContent({ mrn: 'TST-1502-0001', encounterLocal: '2026-09-15T10:30' }), createdAtIso: '2026-09-22T14:00:00.000Z' })],
    reviewDecisions: [reviewDecision(15022, 'not_escalated', { decidedAtIso: '2026-09-28T14:00:00.000Z' })],
    closure: closureEntry(15023, 'not_escalated', '2026-09-28T14:00:00.000Z'),
    slaAttempts: [late],
  });
  return { evaluations: [restored, closed], withdrawn, continuation, late };
}

/** Two counted evaluations rating L1, one with an evidence timestamp. */
function rubricWorld() {
  const evaluation = (num, rating, evidenceTimestamp) =>
    rptEvaluation({
      id: `EV-${num}`,
      status: 'closed',
      versions: [
        rptContent({
          mrn: `TST-${num}-0001`,
          encounterLocal: '2026-09-16T10:30',
          results: { L1: resultEntry(rating, { evidenceTimestamp }), L2: resultEntry(4, { nameSnapshot: 'Needs assessment' }) },
        }),
      ],
      reviewDecisions: [reviewDecision(num * 10, 'not_escalated')],
      closure: closureEntry(num * 10 + 1, 'not_escalated', '2026-09-22T14:00:00.000Z'),
    });
  return [evaluation(1511, 5, '00:01:23'), evaluation(1512, 3, null)];
}

describe('records excluded as missing_encounter_date', () => {
  // @spec RPT-PERIOD-038, RPT-DRILL-027, RPT-DRILL-028
  it('drills to the evaluations a figure dated by encounter date leaves out for a missing encounter date, as many as it excludes', () => {
    const dated = rptEvaluation({ id: 'EV-1601', versions: [rptContent({ mrn: 'TST-1601-0001', encounterLocal: '2026-09-14T10:30' })] });
    const missing = rptEvaluation({ id: 'EV-1602', versions: [rptContent({ mrn: 'TST-1602-0001', encounterLocal: null })] });
    const invalid = rptEvaluation({ id: 'EV-1603', versions: [rptContent({ mrn: 'TST-1603-0001', encounterLocal: '2026-02-30T10:30', encounterAtIso: null })] });
    const snapshot = snapshotOf({ evaluations: [dated, missing, invalid] });
    const actor = actorOf('admin');
    for (const key of ['quality.evaluations', 'quality.meets_rate', 'evaluations.submitted', 'rubric.avg_rating']) {
      const params = sampleParamsFor(key);
      const result = computeAt({ metrics: [{ key, params }], ...PERIOD }, snapshot, actor);
      const value = result.values[0];
      expect(value.excluded.missing_encounter_date, key).toBe(2);
      expect(value.drill.fingerprints.excluded, key).toMatch(/^[0-9a-f]{16}$/);
      expect(value.drill.parts, key).not.toContain('excluded');
      // The figure's own parts, as on a snapshot that excludes nothing, plus the excluded fingerprint.
      const plain = computeAt({ metrics: [{ key, params }], ...PERIOD }, snapshotOf({ evaluations: [dated] }), actor).values[0];
      expect(value.drill.parts, key).toEqual(plain.drill.parts);
      expect(value.drill.parts, key).toEqual(key === 'quality.meets_rate' ? ['numerator', 'denominator'] : ['population']);
      expect(Object.keys(value.drill.fingerprints).sort(), key).toEqual([...value.drill.parts, 'excluded'].sort());
      const rows = drillAt({ key, params, part: 'excluded', group: 'missing_encounter_date', ...PERIOD }, snapshot, actor, { now: result.asOfIso });
      expect(rows.map((row) => row.id).sort(), key).toEqual(['EV-1602', 'EV-1603']);
      expect(rows.every((row) => row.rowType === 'evaluation'), key).toBe(true);
      expect(drillFingerprint(rows), key).toBe(value.drill.fingerprints.excluded);
    }
    // With no bound set nothing is excluded, so the figure offers no exclusion drill.
    const open = computeAt({ metrics: [{ key: 'quality.evaluations', params: {} }] }, snapshot, actor).values[0];
    expect(open.excluded.missing_encounter_date ?? 0).toBe(0);
    expect(open.drill.fingerprints.excluded).toBeUndefined();
  });
});

describe('typed drill rows', () => {
  // @spec RPT-DRILL-014, RPT-DRILL-026
  it('returns attempt rows with the attempt fields, the breach of a documented_on_predecessor attempt taken from its predecessor, labelled by the most recent label in the period', () => {
    const world = attemptWorld();
    const snapshot = snapshotOf({ evaluations: world.evaluations });
    const rows = drillAt({ key: 'sla.attempts', params: {}, part: 'population', ...PERIOD }, snapshot, actorOf('admin'));

    const continuation = rows.find((row) => row.id === world.continuation.id);
    expect(continuation).toMatchObject({
      rowType: 'attempt',
      evaluationId: 'EV-1501',
      stageType: 'qas_submission',
      attemptNumber: world.continuation.attemptNumber,
      startedAtIso: world.continuation.startedAtIso,
      deadlineIso: world.continuation.deadlineIso,
      closedAtIso: '2026-09-21T15:00:00.000Z',
      outcome: 'noncompliant',
      breachCategoryId: BREACH_CATEGORY_ID,
      breachCategoryLabel: 'Callback window missed (renamed)',
      breachCategoryAlsoRecordedAs: ['Callback window missed'],
      breachExplanation: 'Draft deleted after the deadline passed.',
    });

    const late = rows.find((row) => row.id === world.late.id);
    expect(late).toMatchObject({
      rowType: 'attempt',
      evaluationId: 'EV-1502',
      breachCategoryLabel: 'Callback window missed (renamed)',
      breachCategoryAlsoRecordedAs: ['Callback window missed'],
      breachExplanation: 'Review queue backed up.',
    });
  });

  // @spec RPT-DRILL-015, RPT-DRILL-026
  it('returns typed decision, closure, occurrence and case rows for event, occurrence and recurrence metrics', () => {
    const world = populationWorld();
    const snapshot = snapshotOf({ evaluations: world.evaluations, recurrenceCases: world.recurrenceCases });
    const admin = actorOf('admin');
    const drill = (key, part, params = {}) => drillAt({ key, params, part, ...PERIOD }, snapshot, admin);

    const decisions = drill('review.decisions', 'population');
    expect(decisions.every((row) => row.rowType === 'decision')).toBe(true);
    expect(decisions.find((row) => row.id === his(12011))).toMatchObject({ rowType: 'decision', evaluationId: 'EV-1201', decision: 'assigned_to_operations' });

    const closures = drill('coaching.first_pass_acceptance', 'denominator');
    expect(closures.every((row) => row.rowType === 'closure')).toBe(true);
    expect(closures.find((row) => row.id === world.ids.closures.ev1207Current)).toMatchObject({ rowType: 'closure', evaluationId: 'EV-1207', kind: 'coaching_accepted' });

    const occurrences = drill('quality.red_flag_occurrences', 'population', sampleParamsFor('quality.red_flag_occurrences'));
    expect(occurrences.length).toBeGreaterThan(0);
    expect(occurrences.every((row) => row.rowType === 'occurrence')).toBe(true);
    const ev1201 = occurrences.find((row) => row.evaluationIds?.includes('EV-1201'));
    expect(ev1201).toMatchObject({ rowType: 'occurrence', flagCode: 'RF-04' });

    const cases = drill('queue.recurrence_routed', 'population');
    expect(cases.every((row) => row.rowType === 'case')).toBe(true);
    expect(cases.map((row) => row.id).sort()).toEqual(world.recurrenceCases.filter((c) => c.status === 'routed').map((c) => c.id).sort());
  });

  // @spec RPT-DRILL-025, RPT-DRILL-015
  it('returns transition rows with the evaluation, from, to, at and by', () => {
    const world = populationWorld();
    const snapshot = snapshotOf({ evaluations: world.evaluations, recurrenceCases: world.recurrenceCases });
    const rows = drillAt({ key: 'flow.transitions', params: { from: 'submitted', to: 'assigned_ops' }, part: 'population', ...PERIOD }, snapshot, actorOf('admin'));
    expect(rows.every((row) => row.rowType === 'transition' && row.from === 'submitted' && row.to === 'assigned_ops')).toBe(true);
    expect(rows.find((row) => row.evaluationId === 'EV-1201')).toMatchObject({
      rowType: 'transition',
      evaluationId: 'EV-1201',
      from: 'submitted',
      to: 'assigned_ops',
      atIso: '2026-09-22T14:00:00.000Z',
      byUserId: USERS.qaLead.id,
    });
  });

  // @spec RPT-DRILL-025, RPT-DRILL-015
  it('returns rubric result rows with the evaluation, rubric code and nameSnapshot, rating and whether an evidence timestamp is present', () => {
    const snapshot = snapshotOf({ evaluations: rubricWorld() });
    const rows = drillAt({ key: 'rubric.avg_rating', params: { rubricCode: 'L1' }, part: 'population', ...PERIOD }, snapshot, actorOf('admin'));
    const byEvaluation = Object.fromEntries(rows.map((row) => [row.evaluationId, row]));
    expect(Object.keys(byEvaluation).sort()).toEqual(['EV-1511', 'EV-1512']);
    expect(byEvaluation['EV-1511']).toMatchObject({ rowType: 'rubric_result', rubricCode: 'L1', nameSnapshot: 'Greeting and verification', rating: 5, evidenceTimestampPresent: true });
    expect(byEvaluation['EV-1512']).toMatchObject({ rowType: 'rubric_result', rubricCode: 'L1', nameSnapshot: 'Greeting and verification', rating: 3, evidenceTimestampPresent: false });
  });
});

// ---------------------------------------------------------------------------
// POST /api/reports/queries/drilldown over the seeded store

describe('POST /api/reports/queries/drilldown over the seeded store', () => {
  let server;

  const metric = (key, params = {}) => ({ key, params });

  beforeAll(async () => {
    server = await startRptServer();
  }, SEED_HOOK_TIMEOUT_MS);

  afterAll(async () => {
    await closeAllTestServers();
  });

  function evaluation(id) {
    return server.records('evaluations').find((record) => record.id === id);
  }

  /** The Care Navigator with the most counted evaluations in the seeded store. */
  function busiestCareNavigatorId() {
    const counts = new Map();
    for (const record of server.records('evaluations')) {
      if (!record.validation?.counted) continue;
      const version = record.versions[record.validation.validatedVersionNumber - 1];
      const id = version?.content?.careNavigatorId;
      if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  }

  // @spec RPT-DRILL-005, RPT-DRILL-004, RPT-DRILL-008, RPT-DRILL-026, RPT-INSTANT-003
  it('reproduces every catalog figure each role may request, every part and every bucket, at the figure asOfIso and store revision, which the response returns', async () => {
    let checked = 0;
    let nonEmptySplits = 0;
    for (const roleKey of ALL_ROLE_KEYS) {
      const keys = await server.allowedKeysAs(roleKey, Object.keys(METRICS), SEEDED_PERIOD);
      expect(keys.length, roleKey).toBeGreaterThan(0);
      const request = { metrics: keys.map((key) => metric(key, server.paramsFor(key))), ...SEEDED_PERIOD };
      const figures = await server.figuresAs(roleKey, request);
      for (const value of figures.data.values) {
        const where = `${roleKey} ${value.key}`;
        expect(value.error, `${where} failed`).toBeUndefined();
        for (const part of value.drill.parts) {
          const res = await server.drillAs(roleKey, { ...drillBodyFor(figures, value, part, { request }), limit: 1 });
          expect(res.status, `${where} ${part}: ${res.text}`).toBe(200);
          expect(res.body.meta.total, `${where} ${part}`).toBe(expectedTotalOf(value, part));
          expect(res.body.meta.asOfIso).toBe(value.asOfIso);
          expect(res.body.meta.storeEpoch).toBe(figures.meta.storeEpoch);
          expect(res.body.meta.storeRev).toBe(figures.meta.storeRev);
          checkRowFields(res.body.data, `${where} ${part}`);
          expect(res.body.meta.changedSinceFigure, `${where} ${part}`).toBe(false);
          checked += 1;
        }
        if (value.split) {
          const part = value.drill.parts.includes('population') ? 'population' : 'denominator';
          const total = part === 'population' ? (value.unit === 'count' ? value.value : value.n) : value.denominator;
          expect(sum(Object.values(value.split)), `${where} buckets`).toBe(total);
          for (const [bucket, count] of Object.entries(value.split)) {
            const res = await server.drillAs(roleKey, { ...drillBodyFor(figures, value, part, { request, group: bucket }), limit: 1 });
            expect(res.status, `${where} ${bucket}: ${res.text}`).toBe(200);
            expect(res.body.meta.total, `${where} bucket ${bucket}`).toBe(count);
            if (count > 0) nonEmptySplits += 1;
            checked += 1;
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(Object.keys(METRICS).length);
    expect(nonEmptySplits, 'the seeded store fills some live-state buckets').toBeGreaterThan(0);
  }, 600_000);

  // @spec RPT-DRILL-001
  it('takes the figure period, preset, programs, filter and group key, and reproduces the figure for those inputs', async () => {
    const careNavigatorId = busiestCareNavigatorId();
    expect(careNavigatorId).toBeDefined();
    const request = { metrics: [metric('quality.evaluations')], preset: 'last_30_days', programCodes: ['HAVEN'], filter: { careNavigatorId }, groupBy: 'week' };
    const figures = await server.figuresAs('qa_lead', request);
    const total = figures.data.values[0];
    const all = await server.drillAllAs('qa_lead', drillBodyFor(figures, total, 'population', { request }));
    expect(all.total).toBe(total.n);
    for (const row of all.rows) {
      const record = evaluation(row.id);
      expect(record.versions[record.validation.validatedVersionNumber - 1].content.careNavigatorId).toBe(careNavigatorId);
    }

    const groups = figures.data.rows.filter((row) => (row.metrics[0].n ?? 0) > 0);
    expect(groups.length).toBeGreaterThan(0);
    for (const group of groups) {
      const value = group.metrics[0];
      const drill = await server.drillAllAs('qa_lead', drillBodyFor(figures, value, 'population', { request, group: group.groupKey }));
      expect(drill.total, group.groupKey).toBe(value.n);
      expect(drill.metas[0].changedSinceFigure).toBe(false);
    }
  });

  // @spec RPT-DRILL-002
  it('recomputes the population at the figure asOfIso, not at the current time', async () => {
    try {
      const keys = (await server.allowedKeysAs('administrator', Object.keys(METRICS), SEEDED_PERIOD)).filter((key) => METRICS[key].timeDependent);
      expect(keys.length).toBeGreaterThan(0);
      const request = { metrics: keys.map((key) => metric(key, server.paramsFor(key))), ...SEEDED_PERIOD };
      const then = await server.figuresAs('administrator', request);

      // A session lasts at most 8 hours (IAM), so the reads 23 hours later sign in again;
      // the session signed in at the figure instant is not used after the advance.
      server.advance(23 * HOUR_MS);
      const later = (await server.signInAs('administrator')).client;
      const query = async (name, body) => {
        const res = await later.query('reports', name, body);
        expect(res.status, res.text).toBe(200);
        return res;
      };
      const now = (await query('metrics', request)).body;
      const changed = then.data.values.filter((value, i) => value.value !== now.data.values[i].value || JSON.stringify(value.split) !== JSON.stringify(now.data.values[i].split));
      expect(changed.length, 'some time-dependent figure moved in 23 hours').toBeGreaterThan(0);

      for (const value of then.data.values) {
        for (const part of value.drill.parts) {
          const res = await query('drilldown', { ...drillBodyFor(then, value, part, { request }), limit: 1 });
          expect(res.body.meta.total, `${value.key} ${part} at the figure instant`).toBe(expectedTotalOf(value, part));
        }
        for (const [bucket, count] of Object.entries(value.split ?? {})) {
          const res = await query('drilldown', { ...drillBodyFor(then, value, 'population', { request, group: bucket }), limit: 1 });
          expect(res.body.meta.total, `${value.key} ${bucket} at the figure instant`).toBe(count);
        }
      }
    } finally {
      server.setClock(SEEDED_SERVER_START_ISO);
    }
  }, 300_000);

  // @spec RPT-DRILL-003
  it('pages the rows with an opaque cursor: every row once, the last page with a null nextCursor', async () => {
    const request = { metrics: [metric('quality.evaluations')], ...SEEDED_PERIOD };
    const figures = await server.figuresAs('administrator', request);
    const value = figures.data.values[0];
    expect(value.n).toBeGreaterThan(7);
    const body = drillBodyFor(figures, value, 'population', { request });

    const first = await server.drillAs('administrator', { ...body, limit: 7 });
    expect(first.status, first.text).toBe(200);
    expect(first.body.data).toHaveLength(7);
    expect(typeof first.body.meta.nextCursor).toBe('string');
    expect(first.body.meta.total).toBe(value.n);

    const all = await server.drillAllAs('administrator', body, { limit: 7 });
    expect(all.rows).toHaveLength(value.n);
    expect(new Set(all.rows.map((row) => row.id)).size).toBe(value.n);
    expect(all.pages).toBe(Math.ceil(value.n / 7));
    expect(all.metas.at(-1).nextCursor).toBeNull();
    expect(all.rows.slice(0, 7).map((row) => row.id)).toEqual(first.body.data.map((row) => row.id));

    for (const limit of [0, 201]) {
      expectErrorEnvelope(await server.drillAs('administrator', { ...body, limit }), { status: 422, code: 'VALIDATION_FAILED', fields: ['limit'] });
    }
  });

  // @spec RPT-DRILL-006
  it('refuses an asOfIso later than the current minute or earlier than 24 hours before it with 422 on asOfIso', async () => {
    try {
      server.setClock('2026-10-08T16:00:30.000Z');
      const figures = await server.figuresAs('qa_lead', { metrics: [metric('queue.awaiting_review')] });
      const body = { ...drillBodyFor(figures, figures.data.values[0], 'population'), limit: 1 };
      expect(body.asOfIso).toBe('2026-10-08T16:00:00.000Z');

      expect((await server.drillAs('qa_lead', body)).status).toBe(200);
      expect((await server.drillAs('qa_lead', { ...body, asOfIso: '2026-10-07T16:00:00.000Z' })).status).toBe(200);
      for (const asOfIso of ['2026-10-08T16:01:00.000Z', '2026-10-09T16:00:00.000Z', '2026-10-07T15:59:00.000Z', '2026-10-01T16:00:00.000Z']) {
        expectErrorEnvelope(await server.drillAs('qa_lead', { ...body, asOfIso }), { status: 422, code: 'VALIDATION_FAILED', fields: ['asOfIso'] });
      }
    } finally {
      server.setClock(SEEDED_SERVER_START_ISO);
    }
  });

  // @spec RPT-DRILL-023, RPT-DRILL-027
  it('refuses a drill-down carrying an unknown parameter or value with 422 VALIDATION_FAILED on that parameter', async () => {
    const figures = await server.figuresAs('qa_lead', { metrics: [metric('queue.awaiting_review')] });
    const body = { ...drillBodyFor(figures, figures.data.values[0], 'population'), limit: 1 };
    const cases = [
      [{ ...body, colour: 'teal' }, 'colour'],
      [{ ...body, part: 'total' }, 'part'],
      [{ ...body, key: 'queue.no_such_count' }, 'key'],
      [{ ...body, group: 'not_a_bucket' }, 'group'],
      [{ ...body, part: 'excluded', group: 'rubric_not_in_both' }, 'group'],
      [{ ...body, part: 'excluded' }, 'group'],
    ];
    for (const [request, parameter] of cases) {
      expectErrorEnvelope(await server.drillAs('qa_lead', request), { status: 422, code: 'VALIDATION_FAILED', fields: [parameter] });
    }
    // The same refusal for a target decoded from a route query with an extra parameter.
    const decoded = Object.fromEntries(new URLSearchParams(`${encodeDrillTarget(body)}&colour=teal`));
    expect(decoded.colour).toBe('teal');
    expectErrorEnvelope(await server.drillAs('qa_lead', { ...body, colour: decoded.colour }), { status: 422, code: 'VALIDATION_FAILED', fields: ['colour'] });
  });

  // @spec RPT-API-003
  it('authorizes a drill-down exactly as its figure', async () => {
    const quality = { key: 'quality.avg_score', params: {}, part: 'population', ...SEEDED_PERIOD, asOfIso: SEEDED_SERVER_START_ISO, storeEpoch: server.repo.storeEpoch(), fp: ANY_FP, limit: 1 };
    expect((await server.drillAs('qa_lead', quality)).status).toBe(200);
    for (const roleKey of ['qas', 'ops_personnel']) {
      expectErrorEnvelope(await server.drillAs(roleKey, quality), { status: 403, code: 'FORBIDDEN', fields: ['key'], details: { action: 'reports.drilldown' } });
    }
    const drafts = { key: 'queue.my_drafts', params: {}, part: 'population', asOfIso: SEEDED_SERVER_START_ISO, storeEpoch: server.repo.storeEpoch(), fp: ANY_FP, limit: 1 };
    expect((await server.drillAs('qas', drafts)).status).toBe(200);
    expectErrorEnvelope(await server.drillAs('ops_personnel', drafts), { status: 403, code: 'FORBIDDEN', fields: ['key'], details: { action: 'reports.drilldown' } });
  });

  // @spec RPT-DRILL-030, RPT-DRILL-021
  it('serves QAS and Operational Personnel the drill-down of every My performance figure with page me, reproducing it over their own records', async () => {
    let attemptRows = 0;
    for (const roleKey of ['qas', 'ops_personnel']) {
      const actorId = (await server.sessionFor(roleKey)).user.id;
      const request = { page: 'me', ...SEEDED_PERIOD };
      const bundle = await server.queryAs(roleKey, 'insights', request);
      expect(bundle.status, bundle.text).toBe(200);
      const figures = bundle.body.data.metrics;
      expect(figures.length, roleKey).toBeGreaterThan(3);
      for (const value of figures) {
        expect(value.error, `${roleKey} ${value.key}`).toBeUndefined();
        for (const part of value.drill.parts) {
          const where = `${roleKey} ${value.key} ${JSON.stringify(value.params)} ${part}`;
          const body = { ...drillBodyFor(bundle.body, value, part, { request }), page: 'me' };
          const first = await server.drillAs(roleKey, { ...body, limit: 1 });
          expect(first.status, `${where}: ${first.text}`).toBe(200);
          expect(first.body.meta.total, where).toBe(expectedTotalOf(value, part));
          expect(first.body.meta.changedSinceFigure, where).toBe(false);
          const { rows } = await server.drillAllAs(roleKey, body);
          for (const row of rows.filter((r) => r.rowType === 'attempt')) {
            attemptRows += 1;
            const attempt = server.repo.get('evaluations', row.evaluationId).slaAttempts.find((a) => a.id === row.id);
            expect((attempt.ownershipHistory ?? []).some((entry) => entry.ownerUserId === actorId), `${where} ${row.id} is the actor's own attempt`).toBe(true);
            // An attempt on an evaluation the actor can no longer open keeps its attempt fields only.
            if (row.evaluationVisible === false) expect(row, `${where} ${row.id}`).not.toHaveProperty('version');
          }
        }
      }
    }
    expect(attemptRows, 'the seeded front-line users own SLA attempts').toBeGreaterThan(0);
  }, 600_000);

  // @spec RPT-DRILL-031
  it('refuses a page me drill-down of a figure the actor\'s My performance page does not show, or from a role without insights.own', async () => {
    const at = { asOfIso: SEEDED_SERVER_START_ISO, storeEpoch: server.repo.storeEpoch(), fp: ANY_FP, limit: 1 };
    const opsUser = (await server.sessionFor('ops_personnel')).user.id;
    const otherOps = server.records('users').find((user) => user.role === 'ops_personnel' && user.id !== opsUser);
    const refused = [
      ['qas', { key: 'quality.avg_score', params: {}, part: 'population', ...SEEDED_PERIOD }],
      ['ops_personnel', { key: 'sla.finalized_compliance', params: {}, part: 'numerator', ...SEEDED_PERIOD }],
      ['qa_lead', { key: 'queue.awaiting_review', params: {}, part: 'population' }],
    ];
    if (otherOps) refused.push(['ops_personnel', { key: 'ops.returns', params: { opsUserId: otherOps.id }, part: 'population', ...SEEDED_PERIOD }]);
    for (const [roleKey, target] of refused) {
      expectErrorEnvelope(await server.drillAs(roleKey, { ...target, ...at, page: 'me' }), { status: 403, code: 'FORBIDDEN', fields: ['key'], details: { action: 'reports.drilldown' } });
    }
  });

  // @spec RPT-DRILL-019
  it('serves quality and work-count drill-downs through the drill-down query, including the ownership rounds a list filter cannot express', async () => {
    const lead = await server.figuresAs('qa_lead', { metrics: [metric('queue.awaiting_review'), metric('quality.evaluations')], ...SEEDED_PERIOD });
    for (const value of lead.data.values) {
      expect(value.drill).toMatchObject({ key: value.key, params: value.params, parts: ['population'] });
      const drill = await server.drillAllAs('qa_lead', drillBodyFor(lead, value, 'population', { request: SEEDED_PERIOD }));
      expect(drill.total, value.key).toBe(value.n);
      expect(drill.rows.every((row) => row.rowType === 'evaluation'), value.key).toBe(true);
    }

    const ops = await server.figuresAs('ops_personnel', { metrics: [metric('queue.my_coaching')] });
    const coaching = ops.data.values[0];
    expect(Object.keys(coaching.split ?? {}).sort()).toEqual(['new', 'returned_to_me']);
    for (const [round, count] of Object.entries(coaching.split)) {
      const drill = await server.drillAllAs('ops_personnel', drillBodyFor(ops, coaching, 'population', { group: round }));
      expect(drill.total, round).toBe(count);
    }
  });

  // @spec RPT-DRILL-013, IAM-MRN-004
  it('returns evaluation rows with the evaluation fields, the current Care Navigator and QAS names and a masked MRN only', async () => {
    const request = { metrics: [metric('quality.evaluations'), metric('queue.awaiting_review')], ...SEEDED_PERIOD };
    const figures = await server.figuresAs('administrator', request);
    const careNavigators = new Map(server.records('careNavigators').map((cn) => [cn.id, cn]));
    const users = new Map(server.records('users').map((user) => [user.id, user]));
    const FIELDS = ['careNavigatorId', 'careNavigatorName', 'careNavigatorRecordedAs', 'countedVersionNumber', 'encounterDate', 'flags', 'id', 'mrnMasked', 'programCode', 'qasName', 'qasUserId', 'rowType', 'score', 'scoreClassification', 'slaLiveState', 'status'];

    for (const value of figures.data.values) {
      const quality = value.key === 'quality.evaluations';
      const { rows } = await server.drillAllAs('administrator', drillBodyFor(figures, value, 'population', { request }));
      expect(rows.length).toBe(value.n);
      for (const row of rows) {
        const where = `${value.key} ${row.id}`;
        for (const field of FIELDS) expect(row, `${where} ${field}`).toHaveProperty(field);
        expect(row, where).not.toHaveProperty('mrn');
        const record = evaluation(row.id);
        // Quality rows read the counted version; work-count rows read the record as it stands.
        const content = quality ? record.versions[record.validation.validatedVersionNumber - 1].content : record.content;
        expect(row.rowType).toBe('evaluation');
        expect(row.status, where).toBe(record.status);
        expect(row.programCode, where).toBe(record.programCode);
        expect(row.qasUserId, where).toBe(record.qasUserId);
        expect(row.qasName, where).toBe(users.get(record.qasUserId)?.name);
        expect(row.mrnMasked, where).toBe(maskMrn(content.mrn));
        expect(JSON.stringify(row).includes(content.mrn), `${where} carries the raw MRN`).toBe(false);
        expect(row.careNavigatorId, where).toBe(content.careNavigatorId);
        expect(row.careNavigatorName, where).toBe(careNavigators.get(content.careNavigatorId)?.name);
        expect(row.countedVersionNumber, where).toBe(quality ? record.validation.validatedVersionNumber : null);
        const open = (record.slaAttempts ?? []).filter((attempt) => !attempt.closedAtIso);
        if (open.length === 1) expect(row.slaLiveState, where).toBe(attemptLiveState(open[0], value.asOfIso));
      }
    }
  }, 300_000);

  // @spec RPT-DRILL-016
  it('returns quality drill rows from the counted version: its ID, score, classification, flags and encounter date', async () => {
    const request = { metrics: [metric('quality.evaluations')], ...SEEDED_PERIOD };
    const figures = await server.figuresAs('qa_lead', request);
    const { rows } = await server.drillAllAs('qa_lead', drillBodyFor(figures, figures.data.values[0], 'population', { request }));
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      const record = evaluation(row.id);
      const counted = record.versions[record.validation.validatedVersionNumber - 1];
      expect(row, row.id).toMatchObject({
        countedVersionNumber: counted.versionNumber,
        countedVersionId: counted.id,
        score: counted.score,
        scoreClassification: counted.scoreClassification,
        encounterDate: counted.content.encounterLocal.slice(0, 10),
        flags: Object.keys(counted.content.flags ?? {}).sort(),
      });
    }
  }, 300_000);

  // The tests below commit to the store; they run last.

  // @spec RPT-DRILL-009, RPT-DRILL-013
  it('keeps changedSinceFigure false after a commit that touched no record behind the figure, and names a renamed Care Navigator with the recorded name', async () => {
    const careNavigatorId = busiestCareNavigatorId();
    const request = { metrics: [metric('quality.evaluations')], ...SEEDED_PERIOD, filter: { careNavigatorId } };
    const figures = await server.figuresAs('qa_lead', request);
    const value = figures.data.values[0];
    expect(value.n).toBeGreaterThan(0);
    const drafts = await server.figuresAs('qas', { metrics: [metric('queue.my_drafts')] });

    const oldName = server.records('careNavigators').find((cn) => cn.id === careNavigatorId).name;
    const newName = `${oldName} Renamed`;
    await server.commit(async (tx) => {
      const current = tx.get('careNavigators', careNavigatorId);
      await tx.update('careNavigators', careNavigatorId, { ...structuredClone(current), name: newName });
      await tx.appendAudit({ action: 'care_navigator.updated', entityType: 'care_navigator', entityId: careNavigatorId, programCode: null, details: {} });
    });
    expect(server.repo.storeRev()).toBeGreaterThan(figures.meta.storeRev);

    const res = await server.drillAllAs('qa_lead', drillBodyFor(figures, value, 'population', { request }));
    expect(res.metas[0].storeRev).toBe(server.repo.storeRev());
    expect(res.metas[0].changedSinceFigure).toBe(false);
    expect(res.total).toBe(value.n);
    for (const row of res.rows) {
      const record = evaluation(row.id);
      const snapshot = record.versions[record.validation.validatedVersionNumber - 1].content.careNavigatorNameSnapshot;
      expect(row.careNavigatorName, row.id).toBe(newName);
      expect(row.careNavigatorRecordedAs, row.id).toBe(snapshot === newName ? null : snapshot);
    }

    const draftRes = await server.drillAs('qas', { ...drillBodyFor(drafts, drafts.data.values[0], 'population'), limit: 1 });
    expect(draftRes.status, draftRes.text).toBe(200);
    expect(draftRes.body.meta.changedSinceFigure).toBe(false);
  });

  // @spec RPT-DRILL-008, RPT-DRILL-010
  it('sets changedSinceFigure true when a record behind the figure changed, and still returns the current rows', async () => {
    const qas = (await server.sessionFor('qas')).user;
    const figures = await server.figuresAs('qas', { metrics: [metric('queue.my_drafts')] });
    const value = figures.data.values[0];
    const before = await server.drillAllAs('qas', drillBodyFor(figures, value, 'population'));
    expect(before.total).toBe(value.value);

    const asOf = server.nowIso();
    const target = server
      .records('evaluations')
      .find(
        (record) =>
          record.status === 'draft' &&
          !record.deleted &&
          record.assignedQasUserId === qas.id &&
          record.versions.length === 0 &&
          record.slaAttempts.filter((attempt) => !attempt.closedAtIso).every((attempt) => ['on_track', 'due_soon'].includes(attemptLiveState(attempt, asOf))),
      );
    expect(target, 'the seeded QAS has a draft that is not overdue').toBeDefined();
    expect(before.rows.map((row) => row.id)).toContain(target.id);

    const session = await server.sessionFor('qas');
    const deleted = await session.client.action('evaluations', target.id, 'deleteDraft', { baseVersion: target.version });
    expect(deleted.status, deleted.text).toBe(200);

    const after = await server.drillAllAs('qas', drillBodyFor(figures, value, 'population'));
    expect(after.metas[0].changedSinceFigure).toBe(true);
    expect(after.total).toBe(value.value - 1);
    expect(after.rows.map((row) => row.id)).not.toContain(target.id);
    expect(after.rows.map((row) => row.id).sort()).toEqual(before.rows.map((row) => row.id).filter((id) => id !== target.id).sort());
  });

  // @spec RPT-DRILL-008
  it('sets changedSinceFigure true when the store epoch differs from the figure epoch', async () => {
    const figures = await server.figuresAs('qa_lead', { metrics: [metric('queue.awaiting_review')] });
    const body = { ...drillBodyFor(figures, figures.data.values[0], 'population'), limit: 1 };
    const same = await server.drillAs('qa_lead', body);
    expect(same.body.meta.changedSinceFigure).toBe(false);
    const other = await server.drillAs('qa_lead', { ...body, storeEpoch: 'EPOCH-RPT-01JB7N3R8Y' });
    expect(other.status, other.text).toBe(200);
    expect(other.body.meta.changedSinceFigure).toBe(true);
    expect(other.body.meta.total).toBe(same.body.meta.total);
  });

  // @spec RPT-DRILL-027, RPT-DRILL-028
  it('drills part excluded, group missing_encounter_date through the drill-down query to as many evaluation rows as the figure excludes', async () => {
    const request = { metrics: [metric('quality.evaluations'), metric('quality.meets_rate')], ...SEEDED_PERIOD };
    const before = await server.figuresAs('administrator', request);
    const source = server
      .records('evaluations')
      .find((record) => {
        if (record.status !== 'closed' || record.deleted || !record.validation?.counted) return false;
        const local = record.versions[record.validation.validatedVersionNumber - 1]?.content?.encounterLocal;
        return typeof local === 'string' && local.slice(0, 10) >= SEEDED_PERIOD.fromDate && local.slice(0, 10) <= SEEDED_PERIOD.toDate;
      });
    expect(source, 'a counted evaluation dated in the period').toBeDefined();
    // Two live copies of it whose encounter date is missing or not a calendar date. A null encounterLocal is
    // an encounter never entered (EVAL invariant 6). Versions are append-only, so the copies are inserted.
    const undated = (encounterLocal) => {
      const clear = (content) => ({ ...content, encounterLocal, encounterAtIso: null });
      const entered = encounterLocal === null ? { encounterFirstEnteredAtIso: null } : {};
      return { ...structuredClone(source), ...entered, content: clear(source.content), versions: source.versions.map((v) => ({ ...v, content: clear(v.content) })) };
    };
    const { value: inserted } = await server.repo.transact(
      async (tx) => {
        const ids = [];
        for (const record of [undated(null), undated('2026-02-30T10:30')]) {
          const id = await tx.allocateId('evaluation');
          await tx.insert('evaluations', { ...record, id });
          ids.push(id);
        }
        return ids;
      },
      // A store edit outside any job: a job transaction may not write evaluations (DATA-JOB-038).
      { source: 'system', actor: { system: true, jobName: null }, requestId: null },
    );
    // The copies stay in this file's temporary store; this test runs last.
    const figures = await server.figuresAs('administrator', request);
    for (const value of figures.data.values) {
      const was = before.data.values.find((v) => v.key === value.key).excluded?.missing_encounter_date ?? 0;
      expect(value.excluded.missing_encounter_date, value.key).toBe(was + 2);
      expect(value.drill.fingerprints.excluded, value.key).toMatch(/^[0-9a-f]{16}$/);
      const body = { ...drillBodyFor(figures, value, 'population', { request: SEEDED_PERIOD }), part: 'excluded', group: 'missing_encounter_date', fp: value.drill.fingerprints.excluded };
      const drill = await server.drillAllAs('administrator', body);
      expect(drill.total, value.key).toBe(value.excluded.missing_encounter_date);
      expect(drill.rows, value.key).toHaveLength(drill.total);
      expect(drill.rows.every((row) => row.rowType === 'evaluation'), value.key).toBe(true);
      const ids = drill.rows.map((row) => row.id);
      for (const id of inserted) expect(ids, value.key).toContain(id);
      if (was === 0) expect(ids.sort(), value.key).toEqual([...inserted].sort());
      expect(drill.metas[0].changedSinceFigure, value.key).toBe(false);
    }
  });
});

describe('evaluation visibility on attempt rows', () => {
  // @spec RPT-DRILL-020, RPT-DRILL-017
  it('marks each attempt row with evaluationVisible from EVAL read visibility: a deleted draft opens for the Administrator, not for the QA Lead', async () => {
    // Own server: the draft deletion below must not reach the shared store.
    const own = await startRptServer();
    const qas = (await own.sessionFor('qas')).user;
    const draft = own
      .records('evaluations')
      .find(
        (record) =>
          record.status === 'draft' &&
          !record.deleted &&
          record.assignedQasUserId === qas.id &&
          (record.slaAttempts ?? []).length > 0 &&
          record.slaAttempts.filter((attempt) => !attempt.closedAtIso).every((attempt) => ['on_track', 'due_soon'].includes(attemptLiveState(attempt, own.nowIso()))),
      );
    // Deleting an overdue draft first asks for its breach documentation; a draft within its allowance deletes at once.
    expect(draft, 'the seeded QAS has a draft with an SLA attempt within its allowance').toBeDefined();
    const attemptIds = draft.slaAttempts.map((attempt) => attempt.id);
    const session = await own.sessionFor('qas');
    const deleted = await session.client.action('evaluations', draft.id, 'deleteDraft', { baseVersion: draft.version });
    expect(deleted.status, deleted.text).toBe(200);

    const request = { metrics: [{ key: 'sla.attempts', params: {} }], ...SEEDED_PERIOD };
    const rowsAs = async (roleKey) => {
      const figures = await own.figuresAs(roleKey, request);
      return (await own.drillAllAs(roleKey, drillBodyFor(figures, figures.data.values[0], 'population', { request }))).rows;
    };

    const adminRows = await rowsAs('administrator');
    const adminDraftRows = adminRows.filter((row) => attemptIds.includes(row.id));
    expect(adminDraftRows.length, 'the deleted draft attempt is an Administrator drill row').toBeGreaterThan(0);
    for (const row of adminDraftRows) {
      expect(row.deletedDraft).toBe(true);
      expect(row.evaluationVisible).toBe(true);
      expect(row.version).toBe(own.repo.get('evaluations', draft.id).version);
    }

    const leadRows = await rowsAs('qa_lead');
    const leadDraftRows = leadRows.filter((row) => attemptIds.includes(row.id));
    expect(leadDraftRows.length, 'the deleted draft attempt is a QA Lead drill row').toBeGreaterThan(0);
    for (const row of leadDraftRows) {
      expect(row.deletedDraft).toBe(true);
      expect(row.evaluationVisible).toBe(false);
      // Attempt fields only: the evaluation's version is left out.
      expect(row).not.toHaveProperty('version');
      expect(row).toEqual(expect.objectContaining({ rowType: 'attempt', evaluationId: draft.id, stageType: expect.any(String), attemptNumber: expect.any(Number), startedAtIso: expect.any(String) }));
    }
    // Every other attempt row the QA Lead drills says whether the QA Lead may open its evaluation.
    const others = leadRows.filter((row) => !attemptIds.includes(row.id));
    expect(others.some((row) => row.evaluationVisible === true)).toBe(true);
    for (const row of others) {
      const record = own.repo.get('evaluations', row.evaluationId);
      expect(record, row.evaluationId).toBeDefined();
      expect(row.evaluationVisible, row.id).toBe(!record.deleted);
      if (row.evaluationVisible) expect(typeof row.version, row.id).toBe('number');
    }
  }, SEED_HOOK_TIMEOUT_MS);
});
