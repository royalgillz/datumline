// @vitest-environment node
//
// API tests for the review metrics of slice 5 through
// POST /api/reports/queries/metrics over the seeded store:
// review.return_reasons[reasonCode] against the stored return decisions, its
// label and "also recorded as", the `target` grouping and its refusal for
// every other metric (G111), the free-text `reasonCode` parameter (G114), and
// the QAS guard on the three agreement metrics (G114, RPT-AGREE-010).
//
// Staged under tests/_pending/api/reports/; the 5a pre-flight moves it to
// tests/api/reports/, so the imports below are relative to that final place.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Why work is returned; Ratings changed in review; Query contracts) and
// decisions G111 and G114 of docs/research/slice5/decisions-5.md.
//
// Server: rpt-test-server.js startRptServer over fullSeed(), the clock frozen
// at the seed anchor (2026-10-08T16:00Z). Since sub-slice 2h the seed returns
// work through the real returnForRework action with two codes per return:
// one of rating_too_high, rating_too_low, evidence_missing or
// rubric_ambiguous on a rubric code, and one of flag_wrong_or_missing,
// encounter_details_wrong or na_misapplied on the whole evaluation
// (scripts/seed/plan.js returnForRework). Every seeded decision lies inside
// SEEDED_PERIOD in the program zone, which the first test checks.
//
// Contract the tests fix where the designs leave the shape open:
//   - the metrics request and response of rpt-test-server.js; with
//     `groupBy: 'target'`, `rows: [{ groupKey, groupLabel, metrics }]` keyed
//     by rubric code, header path or `whole_evaluation` (labelled "Whole
//     evaluation");
//   - review.return_reasons carries `label` and `alsoRecordedAs` as
//     sla.breaches_by_category does;
//   - a refused grouping or filter is `422 VALIDATION_FAILED` with the
//     failing path `groupBy` or `filter.<name>`.
//
// Test data only: the seeded store and its accounts are synthetic.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { localDateOf } from '../../../src/domain/dates.js';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { SEEDED_PERIOD, startRptServer } from '../../helpers/server/rpt-test-server.js';
import { SEED_HOOK_TIMEOUT_MS } from '../../helpers/server/seed-runner.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const KEY = 'review.return_reasons';
const AGREEMENT_KEYS = Object.freeze(['review.ratings_changed', 'review.rating_within_one', 'review.rating_kappa']);

let server;

beforeAll(async () => {
  server = await startRptServer();
}, SEED_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await closeAllTestServers();
});

// ---------------------------------------------------------------------------
// The stored returns

/** Every returned_for_rework decision on a live evaluation, with its evaluation. */
function storedReturns() {
  const out = [];
  for (const evaluation of server.records('evaluations')) {
    if (evaluation.deleted) continue;
    for (const decision of evaluation.reviewDecisions ?? []) if (decision.decision === 'returned_for_rework') out.push({ evaluation, decision });
  }
  return out;
}

/** The distinct codes the seeded returns cite. */
const storedCodes = () => [...new Set(storedReturns().flatMap(({ decision }) => decision.returnReasonCodes.map((entry) => entry.code)))].sort();

/** The returns citing `code`, and those citing it for `target` (a rubric code or null) when given. */
function returnsCiting(code, target) {
  return storedReturns().filter(({ decision }) => decision.returnReasonCodes.some((entry) => entry.code === code && (target === undefined || entry.target === target)));
}

const metric = (reasonCode) => ({ key: KEY, params: { reasonCode } });

async function userOf(roleKey) {
  return (await server.sessionFor(roleKey)).user;
}

/** A rubric code of the seeded program's results. */
function seededRubricCode() {
  const evaluation = server.records('evaluations').find((e) => !e.deleted && Object.keys(e.content?.results ?? {}).length > 0);
  return Object.keys(evaluation.content.results).sort()[0];
}

describe('the seeded returns', () => {
  it('lie inside the seeded period in the program zone and each carry at least one code', () => {
    const returns = storedReturns();
    expect(returns.length, 'the seed returns work for rework').toBeGreaterThan(0);
    for (const { evaluation, decision } of returns) {
      const zone = (evaluation.slaAttempts ?? []).find((attempt) => attempt.calendarSnapshot?.timezone)?.calendarSnapshot.timezone;
      expect(zone, evaluation.id).toBeTruthy();
      const date = localDateOf(decision.decidedAtIso, zone);
      expect(date >= SEEDED_PERIOD.fromDate && date <= SEEDED_PERIOD.toDate, `${evaluation.id} ${date}`).toBe(true);
      expect(decision.returnReasonCodes.length).toBeGreaterThan(0);
    }
  });
});

// ---------------------------------------------------------------------------
// review.return_reasons

describe('review.return_reasons through the metrics query', () => {
  // @spec RPT-REVIEW-017
  it('counts, for each code, the returns in the period citing it, each once', async () => {
    const codes = storedCodes();
    expect(codes.length).toBeGreaterThan(1);
    for (const roleKey of ['administrator', 'qa_lead']) {
      const res = await server.figuresAs(roleKey, { metrics: codes.map(metric), ...SEEDED_PERIOD });
      res.data.values.forEach((value, i) => {
        expect(value, `${roleKey} ${codes[i]}`).toMatchObject({ key: KEY, params: { reasonCode: codes[i] }, unit: 'count', value: returnsCiting(codes[i]).length });
        expect(value.excluded?.no_reason_code ?? 0, codes[i]).toBe(0);
      });
    }
  });

  // @spec RPT-REVIEW-018
  it('labels each code with its most recent labelSnapshot in the period and lists the other labels as also recorded as', async () => {
    const codes = storedCodes();
    const res = await server.figuresAs('administrator', { metrics: codes.map(metric), ...SEEDED_PERIOD });
    res.data.values.forEach((value, i) => {
      const entries = returnsCiting(codes[i])
        .flatMap(({ decision }) => decision.returnReasonCodes.filter((entry) => entry.code === codes[i]).map((entry) => ({ at: decision.decidedAtIso, label: entry.labelSnapshot })))
        .sort((a, b) => a.at.localeCompare(b.at));
      const latest = entries.at(-1).label;
      expect(value.label, codes[i]).toBe(latest);
      expect(value.alsoRecordedAs, codes[i]).toEqual([...new Set(entries.map((e) => e.label))].filter((label) => label !== latest).sort());
    });
  });

  // @spec RPT-REVIEW-017
  it('takes any non-empty reasonCode, answering 0 for a code never cited, and refuses an empty one', async () => {
    const res = await server.figuresAs('administrator', { metrics: [metric('not_a_seeded_code')], ...SEEDED_PERIOD });
    expect(res.data.values[0]).toMatchObject({ key: KEY, value: 0 });
    const empty = await server.metricsAs('administrator', { metrics: [metric('')], ...SEEDED_PERIOD });
    expectErrorEnvelope(empty, { status: 422, code: 'VALIDATION_FAILED' });
    expect(Object.keys(empty.body.error.fields), empty.text).toContain('metrics.0.params.reasonCode');
  });
});

// ---------------------------------------------------------------------------
// The target grouping

describe('review.return_reasons grouped by target', () => {
  // @spec RPT-REVIEW-020
  it('splits a rubric-targeted code by cited rubric code, each row counting the returns citing it for that rubric', async () => {
    const rubricCode = storedReturns()[0].decision.returnReasonCodes.find((entry) => entry.target !== null).code;
    const res = await server.figuresAs('administrator', { metrics: [metric(rubricCode)], ...SEEDED_PERIOD, groupBy: 'target' });
    const targets = [...new Set(returnsCiting(rubricCode).flatMap(({ decision }) => decision.returnReasonCodes.filter((e) => e.code === rubricCode).map((e) => e.target ?? 'whole_evaluation')))].sort();
    expect(res.data.rows.map((row) => row.groupKey).sort()).toEqual(targets);
    for (const row of res.data.rows) {
      const target = row.groupKey === 'whole_evaluation' ? null : row.groupKey;
      expect(row.metrics[0], row.groupKey).toMatchObject({ key: KEY, value: returnsCiting(rubricCode, target).length });
    }
  });

  // @spec RPT-REVIEW-020
  it('keys a code cited on the whole evaluation as whole_evaluation, labelled Whole evaluation', async () => {
    const wholeCode = storedReturns()[0].decision.returnReasonCodes.find((entry) => entry.target === null).code;
    const res = await server.figuresAs('administrator', { metrics: [metric(wholeCode)], ...SEEDED_PERIOD, groupBy: 'target' });
    const whole = res.data.rows.find((row) => row.groupKey === 'whole_evaluation');
    expect(whole).toMatchObject({ groupLabel: 'Whole evaluation' });
    expect(whole.metrics[0].value).toBe(returnsCiting(wholeCode, null).length);
  });

  // @spec RPT-REVIEW-020, RPT-REVIEW-023
  it('refuses the target grouping for any other metric with 422 at groupBy', async () => {
    const requests = [
      { metrics: [{ key: 'review.return_rate', params: {} }], ...SEEDED_PERIOD, groupBy: 'target' },
      { metrics: [{ key: 'quality.evaluations', params: {} }], ...SEEDED_PERIOD, groupBy: 'target' },
      { metrics: [metric(storedCodes()[0]), { key: 'review.decisions', params: {} }], ...SEEDED_PERIOD, groupBy: 'target' },
    ];
    for (const body of requests) {
      const res = await server.metricsAs('administrator', body);
      expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED' });
      expect(Object.keys(res.body.error.fields), `${JSON.stringify(body.metrics)}: ${res.text}`).toContain('groupBy');
    }
  });
});

// ---------------------------------------------------------------------------
// The agreement metrics are never grouped or filtered by QAS

describe('the agreement metrics and QAS', () => {
  // @spec RPT-AGREE-010
  it('refuses grouping or filtering each agreement metric by QAS with 422 at the field at fault', async () => {
    const qas = await userOf('qas');
    const rubricCode = seededRubricCode();
    for (const key of AGREEMENT_KEYS) {
      const base = { metrics: [{ key, params: { rubricCode } }], ...SEEDED_PERIOD };
      const requests = [
        [{ ...base, groupBy: 'qas' }, 'groupBy'],
        [{ ...base, filter: { qasUserId: qas.id } }, 'filter.qasUserId'],
        [{ ...base, filter: { assignedQasUserId: qas.id } }, 'filter.assignedQasUserId'],
      ];
      for (const [body, path] of requests) {
        const res = await server.metricsAs('administrator', body);
        expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED' });
        expect(Object.keys(res.body.error.fields), `${key} ${path}: ${res.text}`).toContain(path);
      }
      // The same metric without the QAS part is answered.
      expect((await server.metricsAs('administrator', base)).status, key).toBe(200);
    }
  });

  // @spec RPT-AGREE-010
  it('refuses an agreement metric beside another figure when the request groups by QAS', async () => {
    const res = await server.metricsAs('administrator', {
      metrics: [{ key: 'review.return_rate', params: {} }, { key: 'review.ratings_changed', params: { rubricCode: seededRubricCode() } }],
      ...SEEDED_PERIOD,
      groupBy: 'qas',
    });
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED' });
    expect(Object.keys(res.body.error.fields), res.text).toContain('groupBy');
  });

  // @spec RPT-AGREE-010
  it('still groups review.return_rate by QAS, which the guard does not cover', async () => {
    const res = await server.metricsAs('administrator', { metrics: [{ key: 'review.return_rate', params: {} }], ...SEEDED_PERIOD, groupBy: 'qas' });
    expect(res.status, res.text).toBe(200);
  });
});
