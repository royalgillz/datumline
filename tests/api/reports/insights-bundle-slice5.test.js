// @vitest-environment node
//
// API tests for the slice-5 slots of the Insights page bundle (sub-slice 5c,
// area A6): POST /api/reports/queries/insights carries the Why work is
// returned chart (`charts.return_reasons`) and the Ratings changed in review
// chart (`charts.ratings_changed`) on the QA Lead, Program Director and
// Administrator Overview, beside Time to audit drawing the qa_lead_review
// stage and the review.return_rate tile; the chart figures agree with the
// metrics query over the same period.
//
// Staged under tests/_pending/api/reports/; the 5c pre-flight moves it to
// tests/api/reports/, so the imports below are relative to that final place.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Insights Pages and Work Counts: the page table rows Overview (QA Lead) and
// Overview (Program Director); Why work is returned; Ratings changed in
// review; Active time (Time to audit)) and decisions G110 (the chart keys and
// row shapes), G111 (the target grouping behind targetSplit) and G116
// (review.return_rate is the last entry of the QA Lead bundle's data.metrics;
// OVERVIEW_CHARTS.qa_lead adds return_reasons, ratings_changed and
// time_to_audit; the Time to audit stages add qa_lead_review) of
// docs/research/slice5/decisions-5.md.
//
// Server: rpt-test-server.js startRptServer over fullSeed(), the clock frozen
// at the seed anchor. Since sub-slice 2h the seed returns work through the
// real returnForRework action with reason codes, and some returned stories
// are resubmitted and validated (scripts/seed/plan.js), so SEEDED_PERIOD
// holds returns and reworked review cycles.
//
// Contract the tests fix where the designs leave the shape open (G110):
//   - `data.charts.return_reasons` is `{ key, name, headline, subtitle,
//     drillScope, rows: [{ reasonCode, label, alsoRecordedAs, figure,
//     cumulativeShare }], returnCount, citationCount, excluded, targetSplit:
//     [{ groupKey, groupLabel, figure }] }`;
//   - `data.charts.ratings_changed` is `{ key, name, headline, subtitle,
//     drillScope, rows: [{ rubricCode, label, changed, withinOne, kappa }] }`;
//   - `data.charts.time_to_audit.stages` lists the drawn stages in SLA stage
//     order.
//
// Not covered here: the figures over hand-built records
// (tests/domain/metrics-review-charts.test.js), the screens
// (tests/unit/insights/*.test.jsx), the browser (tests/e2e/insights-slice5.spec.js).
//
// Test data only: the seeded store and its accounts are synthetic.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { localDateOf } from '../../../src/domain/dates.js';

import { SEEDED_PERIOD, startRptServer } from '../../helpers/server/rpt-test-server.js';
import { SEED_HOOK_TIMEOUT_MS } from '../../helpers/server/seed-runner.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const OVERVIEW_ROLES = Object.freeze(['qa_lead', 'program_director', 'administrator']);
// The Time to audit default stages: every SLA stage, in stage order (from slice 6; reporting Code modules, G144).
const STAGES = Object.freeze(['qas_submission', 'qas_rework', 'qa_lead_review', 'ops_coaching', 'qa_lead_verification']);
const BODY = Object.freeze({ page: 'overview', ...SEEDED_PERIOD });

let server;
const bundles = {};

beforeAll(async () => {
  server = await startRptServer();
  for (const roleKey of OVERVIEW_ROLES) {
    const res = await server.queryAs(roleKey, 'insights', BODY);
    if (res.status !== 200) throw new Error(`insights overview as ${roleKey} answered ${res.status}: ${res.text}`);
    bundles[roleKey] = res.body.data;
  }
}, SEED_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await closeAllTestServers();
});

// ---------------------------------------------------------------------------
// The stored returns (as tests/api/reports/review-metrics.test.js reads them)

/** Every returned_for_rework decision with a code, on a live evaluation, decided inside SEEDED_PERIOD in the program zone. */
function storedReturns() {
  const out = [];
  for (const evaluation of server.records('evaluations')) {
    if (evaluation.deleted) continue;
    const zone = (evaluation.slaAttempts ?? []).find((attempt) => attempt.calendarSnapshot?.timezone)?.calendarSnapshot.timezone;
    for (const decision of evaluation.reviewDecisions ?? []) {
      if (decision.decision !== 'returned_for_rework' || (decision.returnReasonCodes ?? []).length === 0) continue;
      const date = localDateOf(decision.decidedAtIso, zone);
      if (date >= SEEDED_PERIOD.fromDate && date <= SEEDED_PERIOD.toDate) out.push(decision);
    }
  }
  return out;
}

/** Distinct codes per return: a return citing one code for two targets counts once for it. */
const citationsOf = (decisions) => decisions.reduce((sum, decision) => sum + new Set(decision.returnReasonCodes.map((entry) => entry.code)).size, 0);

/** Codes compare in natural order, digits as numbers (L9 before L10), as every rubric grouping orders them (reporting design, Care Navigator profile and Report Rows). */
const byCode = (a, b) => a.localeCompare(b, 'en', { numeric: true });
const isOrdered = (rows, valueOf, codeOf) => rows.every((row, i) => i === 0 || valueOf(rows[i - 1]) > valueOf(row) || (valueOf(rows[i - 1]) === valueOf(row) && byCode(codeOf(rows[i - 1]), codeOf(row)) < 0));

// ---------------------------------------------------------------------------
// Placement on each Overview

describe('the slice-5 Overview slots', () => {
  // @spec RPT-PAGE-024
  it('gives the QA Lead Overview the two review charts and Time to audit, with review.return_rate as the last tile', () => {
    const data = bundles.qa_lead;
    for (const key of ['return_reasons', 'ratings_changed', 'time_to_audit']) {
      expect(data.charts?.[key], `charts.${key}`).toBeDefined();
      expect(data.charts[key].error, `charts.${key} failed`).toBeUndefined();
      expect(data.charts[key].key).toBe(key);
    }
    const last = data.metrics.at(-1);
    expect(last.key).toBe('review.return_rate');
    expect(last.error).toBeUndefined();
    expect(data.metrics.filter((figure) => figure.key === 'review.return_rate')).toHaveLength(1);
  });

  // @spec RPT-PAGE-026
  it('gives the Program Director and Administrator Overview the two review charts beside the ground-truth panel and Time to audit, with one review.return_rate tile', () => {
    for (const roleKey of ['program_director', 'administrator']) {
      const data = bundles[roleKey];
      for (const key of ['return_reasons', 'ratings_changed', 'time_to_audit']) {
        expect(data.charts?.[key], `${roleKey} charts.${key}`).toBeDefined();
        expect(data.charts[key].error, `${roleKey} charts.${key} failed`).toBeUndefined();
      }
      expect(Array.isArray(data.groundTruth?.metrics), `${roleKey} groundTruth`).toBe(true);
      expect(data.metrics.filter((figure) => figure.key === 'review.return_rate'), roleKey).toHaveLength(1);
    }
    expect(Object.keys(bundles.administrator.charts).sort()).toEqual(Object.keys(bundles.program_director.charts).sort());
  });

  // @spec RPT-EFFORT-011
  it('draws Time to audit for every SLA stage, in stage order, on every Overview that shows it', () => {
    for (const roleKey of OVERVIEW_ROLES) {
      const chart = bundles[roleKey].charts.time_to_audit;
      expect(chart.stages, roleKey).toEqual([...STAGES]);
      for (const row of chart.rows) for (const stageType of STAGES) expect(row[stageType]?.key, `${roleKey} ${row.key} ${stageType}`).toBe('effort.active_minutes');
    }
  });
});

// ---------------------------------------------------------------------------
// Why work is returned

describe('the return_reasons chart in the bundle', () => {
  // @spec RPT-REVIEW-021
  it('orders its rows by descending count, ties by code, with a cumulative share rising to 1', () => {
    for (const roleKey of OVERVIEW_ROLES) {
      const chart = bundles[roleKey].charts.return_reasons;
      expect(chart.name).toBe('Why work is returned');
      expect(chart.rows.length, `${roleKey}: the seed cites codes in the period`).toBeGreaterThan(1);
      expect(isOrdered(chart.rows, (row) => row.figure.value, (row) => row.reasonCode), `${roleKey} ${chart.rows.map((r) => `${r.reasonCode}:${r.figure.value}`).join(', ')}`).toBe(true);
      let running = 0;
      for (const row of chart.rows) {
        running += row.figure.value;
        expect(row.figure).toMatchObject({ key: 'review.return_reasons', params: { reasonCode: row.reasonCode } });
        expect(row.cumulativeShare, `${roleKey} ${row.reasonCode}`).toBeCloseTo(running / chart.citationCount, 10);
      }
      expect(chart.rows.at(-1).cumulativeShare).toBeCloseTo(1, 10);
    }
  });

  // @spec RPT-REVIEW-021
  it('carries for each code the figure the metrics query answers for the same period', async () => {
    const chart = bundles.administrator.charts.return_reasons;
    const res = await server.figuresAs('administrator', { metrics: chart.rows.map((row) => ({ key: 'review.return_reasons', params: { reasonCode: row.reasonCode } })), ...SEEDED_PERIOD });
    res.data.values.forEach((value, i) => expect(value.value, chart.rows[i].reasonCode).toBe(chart.rows[i].figure.value));
  });

  // @spec RPT-REVIEW-022
  it('states in its subtitle the QA Lead returns and the reason citations of the period, and that one return can cite several reasons', () => {
    const decisions = storedReturns();
    for (const roleKey of OVERVIEW_ROLES) {
      const chart = bundles[roleKey].charts.return_reasons;
      expect(chart.returnCount, roleKey).toBe(decisions.length);
      expect(chart.citationCount, roleKey).toBe(citationsOf(decisions));
      expect(chart.citationCount, roleKey).toBe(chart.rows.reduce((sum, row) => sum + row.figure.value, 0));
      expect(chart.subtitle, roleKey).toMatch(new RegExp(`\\b${chart.returnCount} (QA Lead )?returns?\\b`, 'i'));
      expect(chart.subtitle, roleKey).toMatch(new RegExp(`\\b${chart.citationCount} (reason )?citations?\\b`, 'i'));
      expect(chart.subtitle, roleKey).toMatch(/one return can cite (several|more than one|multiple) reasons/i);
    }
  });

  // @spec RPT-REVIEW-022
  it('carries the rubric_ambiguous split by cited target for its data table', () => {
    const decisions = storedReturns();
    const cited = decisions.flatMap((decision) => decision.returnReasonCodes.filter((entry) => entry.code === 'rubric_ambiguous'));
    for (const roleKey of OVERVIEW_ROLES) {
      const { targetSplit } = bundles[roleKey].charts.return_reasons;
      expect(Array.isArray(targetSplit), roleKey).toBe(true);
      const rubricTargets = [...new Set(cited.map((entry) => entry.target).filter((target) => typeof target === 'string' && !target.startsWith('content.')))].sort();
      for (const target of rubricTargets) {
        const row = targetSplit.find((r) => r.groupKey === target);
        expect(row, `${roleKey} ${target}`).toBeDefined();
        const expected = decisions.filter((decision) => decision.returnReasonCodes.some((entry) => entry.code === 'rubric_ambiguous' && entry.target === target)).length;
        expect(row.figure, `${roleKey} ${target}`).toMatchObject({ key: 'review.return_reasons', params: { reasonCode: 'rubric_ambiguous' }, value: expected });
        expect(typeof row.groupLabel).toBe('string');
      }
    }
  });
});

// ---------------------------------------------------------------------------
// Ratings changed in review

describe('the ratings_changed chart in the bundle', () => {
  // @spec RPT-AGREE-011
  it('carries one row per rubric code in descending share changed, ties by code, each with the changed, within-one and kappa figures', () => {
    for (const roleKey of OVERVIEW_ROLES) {
      const chart = bundles[roleKey].charts.ratings_changed;
      expect(chart.name).toBe('Ratings changed in review, by rubric');
      expect(chart.rows.length, `${roleKey}: the seed validates reworked cycles in the period`).toBeGreaterThan(0);
      expect(isOrdered(chart.rows, (row) => row.changed.value, (row) => row.rubricCode), `${roleKey} ${chart.rows.map((r) => `${r.rubricCode}:${r.changed.value}`).join(', ')}`).toBe(true);
      for (const row of chart.rows) {
        expect(row.changed, row.rubricCode).toMatchObject({ key: 'review.ratings_changed', params: { rubricCode: row.rubricCode }, unit: 'rate' });
        expect(row.changed.display, row.rubricCode).toMatch(/% \(\d+ of \d+/);
        expect(row.withinOne, row.rubricCode).toMatchObject({ key: 'review.rating_within_one', params: { rubricCode: row.rubricCode } });
        expect(row.kappa, row.rubricCode).toMatchObject({ key: 'review.rating_kappa', params: { rubricCode: row.rubricCode } });
        if (row.kappa.value !== null) expect(row.kappa.display, row.rubricCode).toMatch(/^-?\d\.\d{2} \((poor|slight|fair|moderate|substantial|almost perfect)\)$/);
      }
    }
  });

  // @spec RPT-AGREE-011
  it('carries for each rubric code the figures the metrics query answers for the same period', async () => {
    const chart = bundles.administrator.charts.ratings_changed;
    const metrics = chart.rows.flatMap((row) => ['review.ratings_changed', 'review.rating_within_one', 'review.rating_kappa'].map((key) => ({ key, params: { rubricCode: row.rubricCode } })));
    const res = await server.figuresAs('administrator', { metrics, ...SEEDED_PERIOD });
    chart.rows.forEach((row, i) => {
      const [changed, withinOne, kappa] = res.data.values.slice(i * 3, i * 3 + 3);
      expect(row.changed.display, row.rubricCode).toBe(changed.display);
      expect(row.withinOne.display, row.rubricCode).toBe(withinOne.display);
      expect(row.kappa.display, row.rubricCode).toBe(kappa.display);
    });
  });
});
