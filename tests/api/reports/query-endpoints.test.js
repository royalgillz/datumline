// @vitest-environment node
//
// API tests for the reporting metrics query (sub-slice 3c, area C8):
// POST /api/reports/queries/metrics, its authorization by catalog roles, its
// 403 and 422 shapes, and the rules every reporting query keeps: no
// Idempotency-Key, no write, no MRN in the audit store, the committed
// snapshot read without waiting for the writer, and every figure computed on
// the server.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (API Summary; Computation and Delivery; Work counts: "Each is available to
// the roles whose work it describes and needs no reports.read"; Report
// result: rows of { groupKey, groupLabel, metrics }), the data platform
// design (Endpoint style: a query answers 200 { data, meta }, never writes
// and takes no Idempotency-Key; Error envelope; a 403 carries the action as
// `<collection>.<name>` in details.action) and decisions G7 (the per-role KPI
// work counts) and G23 (request bodies with the drill-target names) of
// docs/research/slice3/decisions-3.md.
//
// Server: rpt-test-server.js startRptServer over fullSeed(), the clock frozen
// at the seed anchor (Thursday 2026-10-08, 12:00 in New York). Its header
// states the request and response contract these tests rely on; in short:
//   - request `{ metrics: [{ key, params }], preset?, fromDate?, toDate?,
//     programCodes?, filter?, groupBy? }`;
//   - response `{ data: { asOfIso, values, rows? }, meta: { storeEpoch,
//     storeRev, nextChangeAtIso } }`, `rows` with `groupBy` only;
//   - a 403 or 422 names each offending path in `error.fields`, as the
//     platform's runQuery reports body paths (`metrics.2.key`, no prefix).
// The 403 action of the metrics query is `reports.metrics` (DATA: the action
// string is `<collection>.<name>`).
//
// Partial in slice 3: RPT-CALC-001 and RPT-AUDIT-005 cover figures and
// drill-downs (report preview and export are slice 11). RPT-API-012's
// Insights page half is asserted with the insights query in sub-slice 3e.
//
// Test data only: the seeded store and its accounts are synthetic.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { METRICS, resolvePeriod } from '../../../src/domain/metrics.js';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  drillBodyFor,
  expectedTotalOf,
  forbiddenIndexes,
  minuteOf,
  REPORT_READER_ROLE_KEYS,
  SEEDED_PERIOD,
  SEEDED_SERVER_START_ISO,
  startRptServer,
} from '../../helpers/server/rpt-test-server.js';
import { REPO_ROOT, SEED_HOOK_TIMEOUT_MS } from '../../helpers/server/seed-runner.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

/** Decision G7: the work counts each role's KPI rail requests. */
const G7_WORK_COUNTS = Object.freeze({
  qas: ['queue.my_drafts', 'queue.my_returned'],
  ops_personnel: ['queue.my_coaching'],
  qa_lead: ['queue.awaiting_review', 'queue.awaiting_verification', 'queue.overdue'],
  ops_lead: ['queue.open_operations', 'queue.overdue', 'queue.recurrence_routed'],
  program_director: ['queue.overdue', 'queue.critical_open', 'queue.recurrence_routed'],
  administrator: ['queue.overdue', 'queue.critical_open', 'queue.awaiting_review'],
});

/** Thirteen whole ISO weeks, Monday 2026-07-06 to Sunday 2026-10-04. */
const WEEK_PERIOD = Object.freeze({ fromDate: '2026-07-06', toDate: '2026-10-04' });

let server;

const metric = (key, params = {}) => ({ key, params });

beforeAll(async () => {
  server = await startRptServer();
}, SEED_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await closeAllTestServers();
});

describe('POST /api/reports/queries/metrics', () => {
  // @spec RPT-API-002, RPT-CALC-001, RPT-INSTANT-001, RPT-INSTANT-002, RPT-INSTANT-003
  it('answers each requested catalog metric with its params as a MetricValue, in request order, at one asOfIso: the server clock truncated to the minute', async () => {
    const request = {
      metrics: [
        metric('quality.evaluations'),
        metric('sla.median_duration', { stageType: 'qa_lead_review' }),
        metric('quality.classification_mix', { classification: 'meets_standard' }),
        metric('sla.compliance_incl_open'),
        metric('sla.outcome', { outcome: 'pending' }),
      ],
      ...SEEDED_PERIOD,
    };
    // The server clock (DATA's, which a frozen DL_CLOCK_FROZEN_ISO sets) stands 42.517 s past a whole minute.
    expect(SEEDED_SERVER_START_ISO.endsWith(':00.000Z')).toBe(true);
    server.setClock(new Date(Date.parse(SEEDED_SERVER_START_ISO) + 42517).toISOString());
    let res;
    try {
      res = await server.metricsAs('qa_lead', request);
    } finally {
      server.setClock(SEEDED_SERVER_START_ISO);
    }
    expect(res.status, res.text).toBe(200);
    const { data, meta } = res.body;
    expect(data.asOfIso).toBe(SEEDED_SERVER_START_ISO);
    expect(request.metrics.some(({ key }) => METRICS[key].timeDependent)).toBe(true);
    expect(data.values).toHaveLength(request.metrics.length);
    data.values.forEach((value, i) => {
      expect(value.error, `${request.metrics[i].key} failed`).toBeUndefined();
      expect(value.key).toBe(request.metrics[i].key);
      expect(value.params).toEqual(request.metrics[i].params);
      expect(value.asOfIso).toBe(data.asOfIso);
      expect(typeof value.display).toBe('string');
      expect(value.drill.key).toBe(value.key);
      expect(value.basis).toMatchObject({ fromDate: SEEDED_PERIOD.fromDate, toDate: SEEDED_PERIOD.toDate });
    });
    expect(meta).toMatchObject({ storeEpoch: server.repo.storeEpoch(), storeRev: server.repo.storeRev() });
  });

  // @spec RPT-API-002
  it('groups figures into weekly time buckets keyed by their Monday, whose figures sum to the total', async () => {
    const request = { metrics: [metric('quality.evaluations')], ...WEEK_PERIOD, groupBy: 'week' };
    const res = await server.metricsAs('qa_lead', request);
    expect(res.status, res.text).toBe(200);
    const { values, rows } = res.body.data;
    expect(Array.isArray(rows)).toBe(true);
    expect(rows.length).toBeGreaterThan(1);
    let sum = 0;
    const keys = [];
    for (const row of rows) {
      expect(row.groupKey).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(new Date(`${row.groupKey}T00:00:00Z`).getUTCDay(), row.groupKey).toBe(1);
      expect(row.groupKey >= WEEK_PERIOD.fromDate && row.groupKey <= WEEK_PERIOD.toDate, row.groupKey).toBe(true);
      expect(typeof row.groupLabel).toBe('string');
      expect(row.metrics).toHaveLength(1);
      expect(row.metrics[0].key).toBe('quality.evaluations');
      expect(row.metrics[0].basis.fromDate).toBe(row.groupKey);
      sum += row.metrics[0].value ?? 0;
      keys.push(row.groupKey);
    }
    expect(new Set(keys).size).toBe(keys.length);
    expect(sum).toBe(values[0].value);
  });

  // @spec RPT-API-002
  it('groups figures by program, the seeded store holding one program', async () => {
    const res = await server.metricsAs('qa_lead', { metrics: [metric('quality.evaluations')], ...SEEDED_PERIOD, groupBy: 'program' });
    expect(res.status, res.text).toBe(200);
    const { values, rows } = res.body.data;
    expect(rows.map((row) => row.groupKey)).toEqual(['HAVEN']);
    expect(rows[0].metrics[0].value).toBe(values[0].value);
  });

  // @spec RPT-API-002
  it('serves each role the work counts its KPI rail shows, with no reports.read needed', async () => {
    for (const [roleKey, keys] of Object.entries(G7_WORK_COUNTS)) {
      const res = await server.metricsAs(roleKey, { metrics: keys.map((key) => metric(key)) });
      expect(res.status, `${roleKey}: ${res.text}`).toBe(200);
      res.body.data.values.forEach((value, i) => {
        expect(value.error, `${roleKey} ${keys[i]}`).toBeUndefined();
        expect(value.key).toBe(keys[i]);
        expect(value.unit).toBe('count');
      });
    }
  });

  // @spec RPT-API-002, RPT-API-012
  it('authorizes each metric by its catalog roles: reports.read for every metric that is not a work count, the described role for a work count', async () => {
    const quality = { metrics: [metric('quality.avg_score')], ...SEEDED_PERIOD };
    for (const roleKey of REPORT_READER_ROLE_KEYS) {
      expect((await server.metricsAs(roleKey, quality)).status, roleKey).toBe(200);
    }
    for (const roleKey of ['qas', 'ops_personnel']) {
      const res = await server.metricsAs(roleKey, quality);
      expectErrorEnvelope(res, { status: 403, code: 'FORBIDDEN', fields: ['metrics.0.key'], details: { action: 'reports.metrics' } });
    }

    expect((await server.metricsAs('qas', { metrics: [metric('queue.my_drafts')] })).status).toBe(200);
    expectErrorEnvelope(await server.metricsAs('ops_personnel', { metrics: [metric('queue.my_drafts')] }), { status: 403, code: 'FORBIDDEN', fields: ['metrics.0.key'] });
    expect((await server.metricsAs('ops_personnel', { metrics: [metric('queue.my_coaching')] })).status).toBe(200);
    expectErrorEnvelope(await server.metricsAs('qas', { metrics: [metric('queue.my_coaching')] }), { status: 403, code: 'FORBIDDEN', fields: ['metrics.0.key'] });
  });
});

describe('errors', () => {
  // @spec RPT-API-012
  it('refuses a request naming metrics the role may not use with 403 FORBIDDEN, details.action and every offending path', async () => {
    const res = await server.metricsAs('qas', {
      metrics: [metric('queue.my_drafts'), metric('quality.avg_score'), metric('queue.my_returned'), metric('review.escalation_rate')],
      ...SEEDED_PERIOD,
    });
    const error = expectErrorEnvelope(res, { status: 403, code: 'FORBIDDEN', fields: ['metrics.1.key', 'metrics.3.key'], details: { action: 'reports.metrics' } });
    expect(forbiddenIndexes(error.fields)).toEqual([1, 3]);
    expect(res.body.data).toBeUndefined();
  });

  // @spec RPT-API-013
  it('refuses an unknown metric key, invalid params, an invalid period and an unknown filter key with 422 VALIDATION_FAILED listing every failing path', async () => {
    const res = await server.metricsAs('qa_lead', {
      metrics: [
        metric('quality.no_such_metric'),
        metric('sla.median_duration', { stageType: 'coffee_break' }),
        metric('quality.avg_score'),
        metric('quality.avg_score', { rubricCode: 'L1' }),
      ],
      fromDate: '2026-02-30',
      toDate: '2026-09-30',
      filter: { favouriteColour: 'teal' },
    });
    const error = expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED' });
    const paths = Object.keys(error.fields);
    expect(paths).toContain('metrics.0.key');
    expect(paths.some((p) => p.startsWith('metrics.1.params')), JSON.stringify(paths)).toBe(true);
    expect(paths.some((p) => p.startsWith('metrics.3.params')), JSON.stringify(paths)).toBe(true);
    expect(paths.some((p) => p.startsWith('metrics.2')), 'a valid metric is not a failing path').toBe(false);
    expect(paths).toContain('fromDate');
    expect(paths).toContain('filter.favouriteColour');
    expect(res.body.data).toBeUndefined();
  });

  // @spec RPT-API-013
  it('names an unknown preset and an unknown filter key each on its own', async () => {
    const preset = await server.metricsAs('qa_lead', { metrics: [metric('quality.evaluations')], preset: 'last_9_days' });
    expectErrorEnvelope(preset, { status: 422, code: 'VALIDATION_FAILED', fields: ['preset'] });
    const filter = await server.metricsAs('qa_lead', { metrics: [metric('quality.evaluations')], ...SEEDED_PERIOD, filter: { favouriteColour: 'teal' } });
    expectErrorEnvelope(filter, { status: 422, code: 'VALIDATION_FAILED', fields: ['filter.favouriteColour'] });
  });
});

describe('reporting queries are read-only', () => {
  // @spec RPT-API-011, RPT-AUDIT-005
  it('answers without an Idempotency-Key and writes nothing: no store revision, audit event, idempotency record or file change, so no MRN reaches the audit store', async () => {
    const before = await server.storeState();

    const keys = await server.allowedKeysAs('administrator', Object.keys(METRICS), SEEDED_PERIOD);
    const request = { metrics: keys.map((key) => metric(key, server.paramsFor(key))), ...SEEDED_PERIOD };
    const figures = await server.figuresAs('administrator', request);

    // A drill-down of evaluation rows, every page: rows carry masked MRNs.
    const quality = figures.data.values[keys.indexOf('quality.evaluations')];
    const drill = await server.drillAllAs('administrator', drillBodyFor(figures, quality, 'population', { request }), { limit: 50 });
    expect(drill.total).toBe(quality.n);

    // The same queries with an Idempotency-Key header: still a computation, nothing recorded.
    const withKey = await server.metricsAs('administrator', request, { headers: { 'Idempotency-Key': 'rpt-read-only-check-0001' } });
    expect(withKey.status, withKey.text).toBe(200);
    const drillWithKey = await server.drillAs('administrator', { ...drillBodyFor(figures, quality, 'population', { request }), limit: 5 }, { headers: { 'Idempotency-Key': 'rpt-read-only-check-0002' } });
    expect(drillWithKey.status, drillWithKey.text).toBe(200);

    const after = await server.storeState();
    expect(after.storeEpoch).toBe(before.storeEpoch);
    expect(after.storeRev).toBe(before.storeRev);
    expect(after.idempotencyRecords).toBe(before.idempotencyRecords);
    expect(after.auditEvents).toEqual(before.auditEvents);
    expect(after.fileText === before.fileText, 'the store file changed').toBe(true);
  });
});

describe('the instant of a result and its next change', () => {
  /** Sets settings.organization.timezone through a test-seam commit; resolves to the previous zone. */
  async function setOrganizationZone(timezone) {
    let previous;
    await server.commit(async (tx) => {
      const current = tx.get('settings', 'settings');
      previous = current.organization.timezone;
      await tx.update('settings', 'settings', { ...structuredClone(current), organization: { ...current.organization, timezone } });
    });
    return previous;
  }

  // @spec RPT-INSTANT-006
  it('returns as nextChangeAtIso the earliest of the next changes of the requested time-dependent figures', async () => {
    const keys = [metric('queue.awaiting_review'), metric('sla.compliance_incl_open'), metric('queue.overdue')];
    const own = [];
    for (const m of keys) own.push((await server.figuresAs('qa_lead', { metrics: [m], ...SEEDED_PERIOD })).meta.nextChangeAtIso);
    const instants = own.filter((iso) => typeof iso === 'string');
    expect(new Set(instants).size, JSON.stringify(own)).toBeGreaterThan(1);
    const res = await server.figuresAs('qa_lead', { metrics: keys, ...SEEDED_PERIOD });
    const earliest = instants.reduce((a, b) => (Date.parse(b) < Date.parse(a) ? b : a));
    expect(res.meta.nextChangeAtIso).toBe(earliest);
    expect(Date.parse(res.meta.nextChangeAtIso)).toBeGreaterThan(Date.parse(res.data.asOfIso));
  });

  // @spec RPT-INSTANT-008
  it('returns nextChangeAtIso null when nothing in the result depends on time: fixed dates and no time-dependent figure', async () => {
    const res = await server.figuresAs('qa_lead', { metrics: [metric('quality.evaluations'), metric('review.escalation_rate')], ...SEEDED_PERIOD });
    // The seeded store holds open attempts, which these figures do not read.
    expect(res.data.values.every((value) => value.timeDependent === false)).toBe(true);
    expect((await server.figuresAs('qa_lead', { metrics: [metric('queue.overdue')] })).meta.nextChangeAtIso).not.toBeNull();
    expect(res.meta.nextChangeAtIso).toBeNull();
  });

  // @spec RPT-INSTANT-007, RPT-PERIOD-015
  it('resolves a preset and its next midnight in settings.organization.timezone, read by the server', async () => {
    // 20:30 UTC on 2026-10-08 is 01:30 on 2026-10-09 in Karachi (UTC+5) and 16:30 on 2026-10-08 in New York.
    const at = '2026-10-08T20:30:00.000Z';
    const previous = await setOrganizationZone('Asia/Karachi');
    server.setClock(at);
    let res;
    try {
      res = await server.figuresAs('qa_lead', { metrics: [metric('quality.evaluations')], preset: 'last_7_days' });
    } finally {
      server.setClock(SEEDED_SERVER_START_ISO);
      await setOrganizationZone(previous);
    }
    expect(res.data.asOfIso).toBe(at);
    expect(res.data.period).toEqual({ preset: 'last_7_days', fromDate: '2026-10-03', toDate: '2026-10-09', timezone: 'Asia/Karachi' });
    expect(res.data.period).toEqual(resolvePeriod('last_7_days', { asOfIso: at, timezone: 'Asia/Karachi' }));
    // The next midnight in Karachi: 2026-10-10 00:00 local.
    expect(res.meta.nextChangeAtIso).toBe('2026-10-09T19:00:00.000Z');
  });
});

describe('a metric that fails', () => {
  // A recurrence case whose every field read throws, as a defect the module does not name.
  const BROKEN_CASE = new Proxy({}, {
    get() {
      throw new TypeError('A broken recurrence case.');
    },
  });

  // @spec RPT-VALUE-026
  it('answers 200 with every other metric when one metric fails with METRIC_FAILED, carrying the request ID', async () => {
    const list = server.repo.list.bind(server.repo);
    // Test seam: the committed read view lists one broken recurrence case, which no store schema would accept.
    const spy = vi.spyOn(server.repo, 'list').mockImplementation((collection, q) => (collection === 'recurrenceCases' ? [...list(collection, q), BROKEN_CASE] : list(collection, q)));
    let res;
    let brokenReads;
    try {
      res = await server.metricsAs('administrator', { metrics: [metric('queue.overdue'), metric('queue.recurrence_active'), metric('queue.critical_open')] });
      brokenReads = spy.mock.calls.filter(([collection]) => collection === 'recurrenceCases').length;
    } finally {
      spy.mockRestore();
    }
    expect(brokenReads).toBeGreaterThan(0);
    expect(res.status, res.text).toBe(200);
    const { values } = res.body.data;
    expect(values).toHaveLength(3);
    expect(values[1]).toEqual({
      key: 'queue.recurrence_active',
      params: {},
      error: { code: 'METRIC_FAILED', message: expect.any(String), details: { requestId: res.headers['x-request-id'] } },
    });
    expect(typeof res.headers['x-request-id']).toBe('string');
    for (const i of [0, 2]) {
      expect(values[i].error).toBeUndefined();
      expect(values[i].unit).toBe('count');
    }
  });
});

describe('the committed snapshot', () => {
  // @spec RPT-CALC-003, RPT-INSTANT-003
  it('computes over the committed snapshot and reports its storeEpoch and storeRev', async () => {
    const res = await server.metricsAs('qa_lead', { metrics: [metric('queue.awaiting_review')] });
    expect(res.status, res.text).toBe(200);
    expect(res.body.data.asOfIso).toBe(minuteOf(server.nowIso()));
    expect(res.body.meta.storeEpoch).toBe(server.repo.storeEpoch());
    expect(res.body.meta.storeRev).toBe(server.repo.storeRev());
  });

  // @spec RPT-CALC-003
  it('answers while a write transaction holds the writer, from the last committed revision, never waiting for it', async () => {
    const committedRev = server.repo.storeRev();
    const hold = await server.holdWriter();
    try {
      const startedAt = Date.now();
      const figures = await server.metricsAs('qa_lead', { metrics: [metric('queue.awaiting_review'), metric('quality.evaluations')], ...SEEDED_PERIOD });
      expect(figures.status, figures.text).toBe(200);
      expect(figures.body.meta.storeRev).toBe(committedRev);
      const value = figures.body.data.values[0];
      const drill = await server.drillAs('qa_lead', { ...drillBodyFor(figures.body, value, 'population'), limit: 5 });
      expect(drill.status, drill.text).toBe(200);
      expect(drill.body.meta.storeRev).toBe(committedRev);
      // A request queued behind the writer would have answered 503 STORE_BUSY after the test wait limit (200 ms).
      expect(Date.now() - startedAt).toBeLessThan(10000);
    } finally {
      await hold.release();
    }
  });
});

describe('computation lives on the server', () => {
  // @spec RPT-CALC-001
  it('computes the figure and the rows behind each of its parts on the server', async () => {
    const request = { metrics: [metric('review.escalation_rate'), metric('quality.avg_score')], ...SEEDED_PERIOD };
    const figures = await server.figuresAs('qa_lead', request);
    const [rate, score] = figures.data.values;
    expect(rate.unit).toBe('rate');
    expect(Number.isInteger(rate.numerator) && Number.isInteger(rate.denominator)).toBe(true);
    expect(rate.drill.parts).toEqual(['numerator', 'denominator']);
    expect(score.drill.parts).toEqual(['population']);
    for (const value of [rate, score]) {
      for (const part of value.drill.parts) {
        const drill = await server.drillAllAs('qa_lead', drillBodyFor(figures, value, part, { request }));
        expect(drill.total, `${value.key} ${part}`).toBe(expectedTotalOf(value, part));
        expect(drill.rows).toHaveLength(drill.total);
      }
    }
  });

  // @spec RPT-CALC-002
  it('keeps every reporting computation out of the client: no client module imports a figure, population or drill function', () => {
    const COMPUTE = ['computeMetrics', 'computeMetric', 'computeMetricValues', 'populationFor', 'populationRows', 'drillRows', 'metricValue', 'operationsTeam'];
    // Any module under domain/metrics or domain/statistics, by relative path or the @/ alias, with or without .js.
    const REPORTING = /\/domain\/(metrics|statistics)(\/[^'"]*)?(\.js)?$/;
    // The part files that hold only computation: importing anything from them computes.
    const COMPUTE_ONLY = /\/domain\/metrics\/(engine|populations|rows|families\/[^'"]*)(\.js)?$/;
    const importRe = /(?:import|export)\s+([\s\S]*?)\s+from\s+['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)/g;

    function problemsOf(file, text) {
      const found = [];
      for (const [, clause = '', staticSource, dynamicSource] of text.matchAll(importRe)) {
        const source = staticSource ?? dynamicSource;
        if (/server\/services\/reports/.test(source)) found.push(`${file} imports ${source}`);
        if (!REPORTING.test(source)) continue;
        if (COMPUTE_ONLY.test(source)) {
          found.push(`${file} imports the computation module ${source}`);
          continue;
        }
        if (dynamicSource !== undefined) {
          for (const name of COMPUTE) if (new RegExp(`\\b${name}\\b`).test(text)) found.push(`${file} loads ${source} and uses ${name}`);
          continue;
        }
        const named = /\{([\s\S]*)\}/.exec(clause)?.[1] ?? '';
        for (const name of COMPUTE) {
          if (new RegExp(`\\b${name}\\b`).test(named)) found.push(`${file} imports ${name} from ${source}`);
        }
        const namespace = /\*\s+as\s+(\w+)/.exec(clause)?.[1];
        if (namespace) {
          for (const name of COMPUTE) {
            if (text.includes(`${namespace}.${name}`)) found.push(`${file} calls ${namespace}.${name}`);
          }
        }
      }
      return found;
    }

    // The scan itself: subpath, alias, re-export and dynamic imports are caught; format and codec imports are not.
    expect(problemsOf('a.js', "import { computeMetrics } from '../domain/metrics/engine.js';")).toHaveLength(1);
    expect(problemsOf('b.js', "import { populationRows } from '@/domain/metrics/populations';")).toHaveLength(1);
    expect(problemsOf('c.js', "const m = await import('../../domain/metrics.js'); m.computeMetrics(r);")).toHaveLength(1);
    expect(problemsOf('d.js', "export { drillRows } from '../domain/metrics.js';")).toHaveLength(1);
    expect(problemsOf('e.js', "import { metricValue } from '../domain/metrics/values.js';")).toHaveLength(1);
    expect(problemsOf('f.js', "import { encodeDrillTarget, describeMetricValue } from '../domain/metrics.js';\nimport { formatBusinessDuration } from '../domain/format.js';")).toEqual([]);

    const srcRoot = path.join(REPO_ROOT, 'src');
    // V1.103 files are never edited or imported (AGENTS.md); src/domain is the shared module itself.
    const skipped = ['domain', 'lib', 'components', 'App.jsx', 'main.jsx'].map((name) => path.join(srcRoot, name));
    const files = readdirSync(srcRoot, { recursive: true })
      .map((rel) => path.join(srcRoot, String(rel)))
      .filter((file) => /\.(js|jsx|mjs)$/.test(file) && !skipped.some((skip) => file === skip || file.startsWith(`${skip}${path.sep}`)));
    expect(files.length).toBeGreaterThan(0);

    const problems = files.flatMap((file) => problemsOf(file, readFileSync(file, 'utf8')));
    expect(problems).toEqual([]);
  });
});
