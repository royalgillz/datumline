// @vitest-environment node
//
// API test of one number in two places (sub-slice 11a, area A3): a published
// custom report with no `statuses`, `classifications` or `encounterTypeIds`
// filter returns, for every metric its audience may request, the same figure
// on the same period basis as the Insights figures computed for the same
// viewer over the same period and programs, at the same asOfIso, storeEpoch
// and storeRev.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Period basis and time zones; Custom Report Builder: Builder metrics,
// Visibility and running, Report result) and decisions G258 and G261 of
// docs/research/slice11/decisions-11.md.
//
// Server: rpt-test-server.js startRptServer over fullSeed() (one program,
// HAVEN; one account per role), the clock frozen at the seed anchor, so no
// write happens between the run and the Insights reads below.
//
// Contract the test fixes where the design leaves the shape open:
//   - report definitions are made through the area A4 helper
//     report-definition-fixtures.js: workingDraft(overrides) builds a working
//     draft (the overrides below name every field this test relies on), and
//     publishedDefinition(client, draft) creates and publishes it as the
//     Administrator, resolving to the definition record (`id`);
//   - the run is the report query `run` (POST /api/reports/queries/run) with
//     `{ definitionId }`, answering `{ data: ReportResult, meta: { storeEpoch,
//     storeRev } }`, where `data.totals[i]` is the MetricValue of the
//     definition's `metrics[i]`;
//   - the Insights figures are the `metrics` query every Insights page
//     computes through, and the `insights` bundle of the role's Overview page
//     (request `{ page, fromDate, toDate, programCodes? }`), walked for
//     figures as tests/api/reports/insights-bundle.test.js walks it;
//   - a metric the role may not request on Insights (a 403 on the metrics
//     query, found by allowedKeysAs) is not compared.
//
// Test data only: the seeded store and its accounts are synthetic.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { METRICS } from '../../../src/domain/metrics.js';

import { publishedDefinition, workingDraft } from '../../helpers/server/report-definition-fixtures.js';
import { SEEDED_PERIOD, startRptServer } from '../../helpers/server/rpt-test-server.js';
import { SEED_HOOK_TIMEOUT_MS } from '../../helpers/server/seed-runner.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

/** The builder's metrics for groupBy none (RPT-BUILD-002). */
const UNGROUPED_METRICS = Object.freeze([
  'evaluations.submitted',
  'quality.evaluations',
  'quality.awaiting_validation',
  'quality.avg_score',
  'quality.classification_mix',
  'quality.meets_rate',
  'quality.red_flag_rate',
  'quality.red_flag_occurrences',
  'quality.critical_failure_rate',
  'quality.critical_failure_occurrences',
  'review.decisions',
  'review.escalation_rate',
  'review.return_rate',
  'coaching.first_pass_acceptance',
  'coaching.returns',
  'submission.time_to_submit',
  'sla.attempts',
  'sla.finalized_compliance',
  'sla.compliance_incl_open',
  'sla.median_duration',
  'recur.opened',
  'recur.resolved',
]);

/** Each audience role, and the programs its definition names (empty: every program in scope). */
const CASES = Object.freeze([
  ['qa_lead', []],
  ['ops_lead', []],
  ['program_director', []],
  ['program_director', ['HAVEN']],
]);

let server;
const definitionIds = new Map();
let bundleOverlaps = 0;

const caseName = (roleKey, programCodes) => `${roleKey}:${programCodes.join(',')}`;
const metricsOf = (keys) => keys.map((key) => ({ key, params: server.paramsFor(key) }));
const programRequest = (programCodes) => (programCodes.length > 0 ? { programCodes } : {});

beforeAll(async () => {
  server = await startRptServer();
  const admin = (await server.sessionFor('administrator')).client;
  // Every definition is published before the first read, so every read below sees one storeRev.
  for (const [roleKey, programCodes] of CASES) {
    const draft = workingDraft({
      name: `Insights parity ${roleKey} ${programCodes.join(' ') || 'all'}`,
      description: '',
      audience: roleKey,
      filters: { programCodes, statuses: [], classifications: [], encounterTypeIds: [], period: { kind: 'fixed', ...SEEDED_PERIOD } },
      groupBy: 'none',
      metrics: metricsOf(UNGROUPED_METRICS),
      chartType: 'table',
    });
    const record = await publishedDefinition(admin, draft);
    definitionIds.set(caseName(roleKey, programCodes), record.id);
  }
}, SEED_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await closeAllTestServers();
});

// ---------------------------------------------------------------------------
// Readers

async function runAs(roleKey, definitionId) {
  const res = await server.queryAs(roleKey, 'run', { definitionId });
  if (res.status !== 200) throw new Error(`run ${definitionId} as ${roleKey} answered ${res.status}: ${res.text}`);
  return res.body;
}

async function bundleAs(roleKey, body) {
  const res = await server.queryAs(roleKey, 'insights', body);
  if (res.status !== 200) throw new Error(`insights ${body.page} as ${roleKey} answered ${res.status}: ${res.text}`);
  return res.body;
}

const isFigure = (o) => o && typeof o === 'object' && !Array.isArray(o) && typeof o.key === 'string' && Object.hasOwn(METRICS, o.key) && ('drill' in o || 'error' in o);

/** Every MetricValue and MetricError anywhere inside `node`. */
function metricsIn(node, out = []) {
  if (Array.isArray(node)) {
    for (const item of node) metricsIn(item, out);
  } else if (node && typeof node === 'object') {
    if (isFigure(node)) out.push(node);
    else for (const value of Object.values(node)) metricsIn(value, out);
  }
  return out;
}

const sameParams = (a = {}, b = {}) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

/** What a figure reports, without its comparison (a report carries none, decision G262). */
const reported = ({ key, params, value, n, numerator, denominator, display, split, excluded, basis, definitionVersion, asOfIso, drill }) => ({
  key,
  params,
  value,
  n,
  numerator,
  denominator,
  display,
  split,
  excluded,
  periodBasis: basis?.periodBasis,
  fromDate: basis?.fromDate,
  toDate: basis?.toDate,
  timezoneRule: basis?.timezoneRule,
  definitionVersion,
  asOfIso,
  fingerprints: drill?.fingerprints,
});

// ---------------------------------------------------------------------------

describe('an unfiltered custom report beside Insights', () => {
  // @spec RPT-BUILD-010, RPT-PERIOD-001
  it.each(CASES)('returns the Insights figure of every metric for %s over programs %j', async (roleKey, programCodes) => {
    const report = await runAs(roleKey, definitionIds.get(caseName(roleKey, programCodes)));
    const totals = report.data.totals;
    expect(totals).toHaveLength(UNGROUPED_METRICS.length);

    const request = { ...SEEDED_PERIOD, ...programRequest(programCodes) };
    const allowed = await server.allowedKeysAs(roleKey, UNGROUPED_METRICS, request);
    expect(allowed.length, `${roleKey} may request some builder metric on Insights`).toBeGreaterThan(0);
    const insights = await server.figuresAs(roleKey, { metrics: metricsOf(allowed), ...request });

    // One evaluation instant and one committed store for both.
    expect(report.data.asOfIso).toBe(insights.data.asOfIso);
    expect(report.meta.storeEpoch).toBe(insights.meta.storeEpoch);
    expect(report.meta.storeRev).toBe(insights.meta.storeRev);

    let measured = 0;
    allowed.forEach((key, j) => {
      const column = totals[UNGROUPED_METRICS.indexOf(key)];
      expect(column.error, `${roleKey} ${key}`).toBeUndefined();
      // The same fixed period basis on both sides: the catalog's.
      expect(column.basis.periodBasis, `${roleKey} ${key}`).toBe(METRICS[key].periodBasis);
      expect(reported(column), `${roleKey} ${key}`).toEqual(reported(insights.data.values[j]));
      measured += column.n ?? 0;
    });
    expect(measured, `${roleKey} sees seeded records in the period`).toBeGreaterThan(0);

    // Every bundle figure of the same metric, params, period and programs matches the report column.
    // The Care Navigator overview rows are left out: each row's figures count one Care Navigator's evaluations (Care Navigator overview).
    const bundle = await bundleAs(roleKey, { page: 'overview', ...request });
    expect(bundle.meta.storeRev).toBe(report.meta.storeRev);
    const { careNavigatorOverview: _perCareNavigator, ...wholeScope } = bundle.data;
    for (const figure of metricsIn(wholeScope)) {
      const i = UNGROUPED_METRICS.indexOf(figure.key);
      if (i === -1 || figure.error || !sameParams(figure.params, totals[i].params)) continue;
      if (figure.basis?.fromDate !== SEEDED_PERIOD.fromDate || figure.basis?.toDate !== SEEDED_PERIOD.toDate) continue;
      expect(reported(totals[i]), `${roleKey} bundle ${figure.key}`).toEqual(reported(figure));
      bundleOverlaps += 1;
    }
  });

  // @spec RPT-BUILD-010, RPT-PERIOD-001
  it("returns the Administrator's own Insights figures when the Administrator runs an audience's definition", async () => {
    const definitionId = definitionIds.get(caseName('qa_lead', []));
    const asAdmin = await runAs('administrator', definitionId);
    const insights = await server.figuresAs('administrator', { metrics: metricsOf(UNGROUPED_METRICS), ...SEEDED_PERIOD });
    expect(asAdmin.meta.storeRev).toBe(insights.meta.storeRev);
    UNGROUPED_METRICS.forEach((key, i) => {
      expect(reported(asAdmin.data.totals[i]), key).toEqual(reported(insights.data.values[i]));
    });
  });

  // @spec RPT-BUILD-010, RPT-PERIOD-001
  it('found at least one Overview figure to compare with a report column', () => {
    // Guards the bundle half above against matching nothing.
    expect(bundleOverlaps).toBeGreaterThan(0);
  });
});
