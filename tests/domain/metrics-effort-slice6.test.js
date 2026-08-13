// RPT Time to audit over all five SLA stages in the shared reporting module
// (src/domain/metrics.js), sub-slice 6c, area C3: with the coaching form and
// the verification panel reporting active time, the `time_to_audit` chart
// draws by default every stage of SLA_STAGE_TYPES, in stage order, on one
// shared minutes axis, each week carrying its measured and total attempt
// counts for the tooltip; a request's `stageTypes` still narrows it, and the
// narrowed chart's subtitle and headline read the narrowed stages only (the
// Operational Lead's `ops_coaching` view, decision G143).
//
// Staged under tests/_pending/slice6/domain/; the 6b pre-flight (6c merged into 6b, G152) moves it to
// tests/domain/, so the imports below are relative to that final place.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Active time (Time to audit); Charts: the chart table row "Time to audit";
// Decisions row "Time to audit stages and axis": `ops_coaching` and
// `qa_lead_verification` from slice 6) and decisions G143 and G144 of
// docs/research/slice6/decisions-6.md (the default stage list becomes
// SLA_STAGE_TYPES and the TIME_TO_AUDIT_STAGES constant is deleted).
//
// Contract (as tests/domain/metrics-effort.test.js): `chartFor('time_to_audit',
// request, snapshot, actor, at)` returns `rows` `[{ key (week Monday),
// [stageType]: MetricValue, seeded, counts: { [stageType]: { measured, total
// } } }]`, `stages` in SLA stage order, `bucket: 'week'`, `yDomain` `[0, max]`
// with `max` the last of roundTicks at or above the largest weekly median
// (at least 5); headline "Median time to audit for {stage phrase} {X} min, up
// or down D min from the previous {span}" for the first stage in stage order
// whose comparison states a change; subtitle "... measured {m} of {t}
// attempts" over the drawn stages.
//
// Out of scope here: the bundle slots and who may see which stage
// (tests/api/reports/insights-bundle-slice6.test.js), the screens
// (tests/unit/insights/overview-slice6.test.jsx).
//
// Calendar: every attempt runs under the HAVEN calendar snapshot of
// rpt-domain-fixtures.js (America/New_York, EDT is UTC-4 in September 2026).
//
// Test data only: every ID below is made up.
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';

import { SLA_STAGE_TYPES } from '../../src/domain/constants.js';
import { chartFor } from '../../src/domain/metrics.js';
import { roundTicks } from '../../src/domain/metrics/axis.js';
import { ACTIVE_TIME_METHOD_KEY } from '../../src/domain/workflow.js';

import { actorOf, AS_OF_ISO, rptAttempt, rptEvaluation, snapshotOf, TIMEZONE, USERS } from '../helpers/server/rpt-domain-fixtures.js';

const PERIOD = Object.freeze({ fromDate: '2026-09-14', toDate: '2026-09-27' });
const AT = Object.freeze({ now: AS_OF_ISO, timezone: TIMEZONE });
const WEEKS = Object.freeze(['2026-09-14', '2026-09-21']);

/** The worker of each stage (the role that owns its attempts). */
const WORKER = Object.freeze({
  qas_submission: USERS.qas.id,
  qas_rework: USERS.qas.id,
  qa_lead_review: USERS.qaLead.id,
  ops_coaching: USERS.opsA.id,
  qa_lead_verification: USERS.qaLead.id,
});

// ---------------------------------------------------------------------------
// The world

/**
 * Completed attempts of every stage, each closed at 18:00Z on its day:
 *   qas_submission        week of 09-14: 20 min; week of 09-21: 22 min.
 *   qas_rework            week of 09-14: 30 min; week of 09-21: 32 min.
 *   qa_lead_review        week of 09-14: 15 min; week of 09-21: 18 min.
 *   ops_coaching          previous 14 days: three of 20 min; week of 09-14:
 *                         20, 25 and 30 min; week of 09-21: 25 and 30 min
 *                         and one attempt not measured (measured 2 of 3).
 *                         Current median 25, previous 20.
 *   qa_lead_verification  week of 09-14: 64 min; week of 09-21: 10 min.
 * Only ops_coaching has a previous period, so it is the one stage whose
 * comparison states a change; the 64 verification minutes are the largest
 * weekly median.
 */
function fiveStageWorld() {
  const evaluations = [];
  let n = 700;
  const add = (stageType, date, minutes) => {
    n += 1;
    const attempt = rptAttempt({ n, stageType, owners: [WORKER[stageType]], startedAtIso: `${date}T13:00:00.000Z`, closedAtIso: `${date}T18:00:00.000Z` });
    const activeTime =
      minutes === null
        ? []
        : [
            {
              attemptId: attempt.id,
              stageType,
              userId: WORKER[stageType],
              activeSeconds: minutes * 60,
              reportCount: 1,
              firstReportedAtIso: attempt.startedAtIso,
              lastReportedAtIso: attempt.closedAtIso,
              methodKey: ACTIVE_TIME_METHOD_KEY,
              source: 'client',
            },
          ];
    evaluations.push({ ...rptEvaluation({ id: `EV-${1700 + n}`, status: 'submitted', slaAttempts: [attempt] }), activeTime });
  };
  add('qas_submission', '2026-09-15', 20);
  add('qas_submission', '2026-09-22', 22);
  add('qas_rework', '2026-09-16', 30);
  add('qas_rework', '2026-09-23', 32);
  add('qa_lead_review', '2026-09-16', 15);
  add('qa_lead_review', '2026-09-23', 18);
  for (const day of ['01', '02', '03']) add('ops_coaching', `2026-09-${day}`, 20);
  add('ops_coaching', '2026-09-15', 20);
  add('ops_coaching', '2026-09-16', 25);
  add('ops_coaching', '2026-09-17', 30);
  add('ops_coaching', '2026-09-22', 25);
  add('ops_coaching', '2026-09-23', 30);
  add('ops_coaching', '2026-09-24', null);
  add('qa_lead_verification', '2026-09-17', 64);
  add('qa_lead_verification', '2026-09-24', 10);
  return snapshotOf({ evaluations });
}

const timeToAudit = (narrowing = {}, actor = actorOf('qaLead')) => chartFor('time_to_audit', { page: 'overview', ...PERIOD, ...narrowing }, fiveStageWorld(), actor, AT);

// ---------------------------------------------------------------------------

describe('the time_to_audit chart over all five stages', () => {
  // @spec RPT-EFFORT-011
  it('draws by default one panel per SLA stage, all five in stage order, each week carrying effort.active_minutes for every stage', () => {
    const chart = timeToAudit();
    expect(chart.stages).toEqual([...SLA_STAGE_TYPES]);
    expect(chart.stages).toEqual(['qas_submission', 'qas_rework', 'qa_lead_review', 'ops_coaching', 'qa_lead_verification']);
    expect(chart.bucket).toBe('week');
    expect(chart.rows.map((row) => row.key)).toEqual([...WEEKS]);
    for (const row of chart.rows) {
      for (const stageType of SLA_STAGE_TYPES) expect(row[stageType], `${row.key} ${stageType}`).toMatchObject({ key: 'effort.active_minutes', params: { stageType } });
    }
    const [first, second] = chart.rows;
    expect(first.ops_coaching).toMatchObject({ value: 25, n: 3 });
    expect(second.ops_coaching).toMatchObject({ value: 27.5, n: 2 });
    expect(first.qa_lead_verification).toMatchObject({ value: 64, n: 1 });
    expect(second.qa_lead_verification).toMatchObject({ value: 10, n: 1 });
    expect(chart.pointCount).toBe(2);
  });

  // @spec RPT-EFFORT-011
  it('puts every panel on one shared minutes axis that holds the largest weekly median of any stage, the verification minutes here', () => {
    const chart = timeToAudit();
    expect(chart.yDomain).toEqual([0, roundTicks(64).at(-1)]);
    expect(chart.yDomain[1]).toBeGreaterThanOrEqual(64);
    // Without the verification stage the axis would stop lower: the shared axis is not any one panel's.
    const withoutVerification = timeToAudit({ stageTypes: SLA_STAGE_TYPES.filter((s) => s !== 'qa_lead_verification') });
    expect(withoutVerification.yDomain).toEqual([0, roundTicks(32).at(-1)]);
    expect(withoutVerification.yDomain[1]).toBeLessThan(chart.yDomain[1]);
  });

  // @spec RPT-EFFORT-011
  it('gives each week of each stage its measured and total attempt counts for the tooltip', () => {
    const [first, second] = timeToAudit().rows;
    expect(first.counts.ops_coaching).toEqual({ measured: 3, total: 3 });
    expect(second.counts.ops_coaching).toEqual({ measured: 2, total: 3 });
    expect(first.counts.qa_lead_verification).toEqual({ measured: 1, total: 1 });
    expect(second.counts.qa_lead_verification).toEqual({ measured: 1, total: 1 });
    for (const row of [first, second]) {
      for (const stageType of SLA_STAGE_TYPES) expect(row.counts[stageType], `${row.key} ${stageType}`).toEqual({ measured: row[stageType].n, total: expect.any(Number) });
    }
  });

  // @spec RPT-EFFORT-011
  it('states the measured share over all five stages in the subtitle, and headlines the first stage in stage order whose comparison states a change', () => {
    const chart = timeToAudit();
    // 2 + 2 + 2 QA stages, 5 of 6 coaching, 2 verification.
    expect(chart.subtitle).toBe('Median active minutes by week, by attempt date, Sep 14 to Sep 27, 2026, measured 13 of 14 attempts');
    expect(chart.headline).toBe('Median time to audit for Ops Coaching 25.0 min, up 5.0 min from the previous 14 days');
  });
});

describe('the time_to_audit chart narrowed by stageTypes', () => {
  // @spec RPT-EFFORT-011
  it('draws only the requested stages, still in stage order, whatever order the request lists them in', () => {
    expect(timeToAudit({ stageTypes: ['qa_lead_verification', 'qas_submission'] }).stages).toEqual(['qas_submission', 'qa_lead_verification']);
    const coaching = timeToAudit({ stageTypes: ['ops_coaching'] });
    expect(coaching.stages).toEqual(['ops_coaching']);
    for (const row of coaching.rows) {
      expect(Object.keys(row.counts)).toEqual(['ops_coaching']);
      for (const stageType of SLA_STAGE_TYPES.filter((s) => s !== 'ops_coaching')) expect(row, `${row.key} ${stageType}`).not.toHaveProperty(stageType);
    }
  });

  // @spec RPT-EFFORT-011
  it('reads the narrowed stage only in its subtitle, axis and headline', () => {
    const coaching = timeToAudit({ stageTypes: ['ops_coaching'] });
    expect(coaching.subtitle).toBe('Median active minutes by week, by attempt date, Sep 14 to Sep 27, 2026, measured 5 of 6 attempts');
    expect(coaching.yDomain).toEqual([0, roundTicks(27.5).at(-1)]);
    expect(coaching.headline).toBe('Median time to audit for Ops Coaching 25.0 min, up 5.0 min from the previous 14 days');
  });
});
