// RPT's reporting query request schemas in the shared domain module
// (src/domain/schemas/reports.js, sub-slice 3c area C8), checked through
// DATA's `validate(schema, value) -> { ok, value, fields }` wrapper.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Drill-down and Reproducibility; Drill-target encoding: the request names
// `key`, `params`, `part`, `group`, `fromDate`, `toDate`, `preset`,
// `programCodes`, `filter`, `asOfIso`, `storeEpoch`, `fp`; API Summary: the
// query endpoints and "Unknown metric keys, invalid params, invalid periods
// and unknown filter keys are 422 VALIDATION_FAILED, listing every failing
// path"), the data platform design (lists: `cursor` and `limit` from 1 to
// 200) and decision G23 of docs/research/slice3/decisions-3.md (strict bodies
// for insights, metrics, drilldown, slaAttempts, careNavigatorProfile and
// careNavigatorOverview, reusing the drill-target names).
//
// Contract the tests fix where the designs leave the shape open:
//   - the schemas are exported as `<query>QueryRequest`, after UI-WORK's
//     `myWorkQueryRequest`: metricsQueryRequest, drilldownQueryRequest,
//     insightsQueryRequest, slaAttemptsQueryRequest,
//     careNavigatorProfileQueryRequest, careNavigatorOverviewQueryRequest;
//   - the metrics body is `{ metrics: [{ key, params }], preset?, fromDate?,
//     toDate?, programCodes?, filter?, groupBy? }`; `groupBy` takes the
//     report definition's keys (none, program, care_navigator, qas, status,
//     classification, encounter_type, rubric, week, month);
//   - the drill-down body is the decoded drill target plus `cursor` and
//     `limit`; `params` is an object of name to value, `programCodes` an
//     array of program codes, `filter` the EvaluationFilter as the plain
//     object of parameter strings decodeEvaluationFilter takes;
//   - period values are date keys `YYYY-MM-DD` naming real dates, with
//     `fromDate` not after `toDate`;
//   - catalog-dependent checks (unknown metric key, params of a metric,
//     unknown filter key) may run in the schema or in the query handler, so
//     they are asserted over HTTP in tests/api/reports/query-endpoints.test.js
//     and drilldown.test.js, not here.
//
// The insights, slaAttempts, careNavigatorProfile and careNavigatorOverview
// queries ship with their screens in sub-slice 3e (RPT-API-001, 004 to 006);
// only their strictness is asserted here.
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';

import {
  careNavigatorOverviewQueryRequest,
  careNavigatorProfileQueryRequest,
  drilldownQueryRequest,
  insightsQueryRequest,
  metricsQueryRequest,
  slaAttemptsQueryRequest,
} from '../../../src/domain/schemas/reports.js';
import { validate } from '../../../src/domain/schemas/validate.js';

const AS_OF_ISO = '2026-10-05T14:00:00.000Z';
const STORE_EPOCH = 'EPOCH-RPT-01JA4M2Q7X';
const FP = 'a1b2c3d4e5f60718';
const CN_ID = 'CN-01JA4M2Q7X9K3T5V8B0C6D1E2F';

const sorted = (list) => [...list].sort();
const failing = (result) => sorted(Object.keys(result.fields));

/** A drill-down body with every input of RPT-DRILL-001. */
function fullDrill(overrides = {}) {
  return {
    key: 'sla.median_duration',
    params: { stageType: 'ops_coaching' },
    part: 'population',
    group: '2026-09-07',
    fromDate: '2026-09-01',
    toDate: '2026-09-30',
    preset: 'last_30_days',
    programCodes: ['HAVEN'],
    filter: { careNavigatorId: CN_ID },
    asOfIso: AS_OF_ISO,
    storeEpoch: STORE_EPOCH,
    fp: FP,
    ...overrides,
  };
}

/** The smallest drill-down body: a work count, no period. */
function workCountDrill(overrides = {}) {
  return { key: 'queue.my_coaching', params: {}, part: 'population', asOfIso: AS_OF_ISO, storeEpoch: STORE_EPOCH, fp: FP, ...overrides };
}

describe('metricsQueryRequest', () => {
  // @spec RPT-API-002
  it('accepts catalog metrics with params, a period, programs, a filter and a grouping', () => {
    const body = {
      metrics: [
        { key: 'quality.evaluations', params: {} },
        { key: 'sla.median_duration', params: { stageType: 'qa_lead_review' } },
      ],
      fromDate: '2026-09-01',
      toDate: '2026-09-30',
      programCodes: ['HAVEN'],
      filter: { careNavigatorId: CN_ID },
      groupBy: 'week',
    };
    const result = validate(metricsQueryRequest, body);
    expect(result.ok, JSON.stringify(result.fields)).toBe(true);
    expect(result.value.metrics).toEqual(body.metrics);
    expect(result.value.groupBy).toBe('week');
  });

  // @spec RPT-API-002
  it('accepts a preset in place of dates, and a work count with no period at all', () => {
    expect(validate(metricsQueryRequest, { metrics: [{ key: 'quality.avg_score', params: {} }], preset: 'last_30_days' }).ok).toBe(true);
    expect(validate(metricsQueryRequest, { metrics: [{ key: 'queue.my_drafts', params: {} }] }).ok).toBe(true);
  });

  // @spec RPT-API-002
  it('accepts every grouping and time bucket of the report definition', () => {
    for (const groupBy of ['none', 'program', 'care_navigator', 'qas', 'status', 'classification', 'encounter_type', 'rubric', 'week', 'month']) {
      const result = validate(metricsQueryRequest, { metrics: [{ key: 'quality.evaluations', params: {} }], preset: 'last_30_days', groupBy });
      expect(result.ok, groupBy).toBe(true);
    }
    const bad = validate(metricsQueryRequest, { metrics: [{ key: 'quality.evaluations', params: {} }], groupBy: 'colour' });
    expect(bad.ok).toBe(false);
    expect(failing(bad)).toEqual(['groupBy']);
  });

  // @spec RPT-API-013
  it('refuses an unknown top-level key, naming it', () => {
    const result = validate(metricsQueryRequest, { metrics: [{ key: 'quality.evaluations', params: {} }], role: 'qa_lead' });
    expect(result.ok).toBe(false);
    expect(failing(result)).toEqual(['role']);
  });

  // @spec RPT-API-013
  it('refuses a body with no metrics, an empty metric list or a metric with no key', () => {
    expect(failing(validate(metricsQueryRequest, {}))).toEqual(['metrics']);
    expect(validate(metricsQueryRequest, { metrics: [] }).ok).toBe(false);
    const noKey = validate(metricsQueryRequest, { metrics: [{ key: 'quality.evaluations', params: {} }, { params: {} }] });
    expect(noKey.ok).toBe(false);
    expect(failing(noKey)).toContain('metrics.1.key');
  });

  // @spec RPT-API-013
  it('refuses an invalid period: an impossible date, a date that is not a date key, a reversed range and an unknown preset', () => {
    const metrics = [{ key: 'quality.evaluations', params: {} }];
    const impossible = validate(metricsQueryRequest, { metrics, fromDate: '2026-02-30', toDate: '2026-03-31' });
    expect(impossible.ok).toBe(false);
    expect(failing(impossible)).toContain('fromDate');

    const notKey = validate(metricsQueryRequest, { metrics, fromDate: '2026-09-01', toDate: '30/09/2026' });
    expect(notKey.ok).toBe(false);
    expect(failing(notKey)).toContain('toDate');

    const reversed = validate(metricsQueryRequest, { metrics, fromDate: '2026-09-30', toDate: '2026-09-01' });
    expect(reversed.ok).toBe(false);
    expect(failing(reversed).some((path) => path === 'fromDate' || path === 'toDate'), JSON.stringify(reversed.fields)).toBe(true);

    const preset = validate(metricsQueryRequest, { metrics, preset: 'last_9_days' });
    expect(preset.ok).toBe(false);
    expect(failing(preset)).toEqual(['preset']);
  });

  // @spec RPT-API-013
  it('lists every failing path of one body, not only the first', () => {
    const result = validate(metricsQueryRequest, {
      metrics: [{ key: 'quality.evaluations', params: {} }, { params: {} }],
      fromDate: '2026-02-30',
      toDate: '2026-09-30',
      preset: 'last_9_days',
      groupBy: 'colour',
      colour: 'teal',
    });
    expect(result.ok).toBe(false);
    for (const path of ['metrics.1.key', 'fromDate', 'preset', 'groupBy', 'colour']) expect(failing(result), path).toContain(path);
  });
});

describe('drilldownQueryRequest', () => {
  // @spec RPT-DRILL-001
  it('accepts the key, params, part, the figure period, programs and filter, a group, and the figure asOfIso, storeEpoch and fingerprint', () => {
    const body = fullDrill();
    const result = validate(drilldownQueryRequest, body);
    expect(result.ok, JSON.stringify(result.fields)).toBe(true);
    expect(result.value).toMatchObject(body);
  });

  // @spec RPT-DRILL-001
  it('accepts each part and leaves group, period, programs and filter optional', () => {
    for (const part of ['numerator', 'denominator', 'population']) {
      expect(validate(drilldownQueryRequest, workCountDrill({ part })).ok, part).toBe(true);
    }
    expect(validate(drilldownQueryRequest, workCountDrill({ group: 'returned_to_me' })).ok).toBe(true);
  });

  // @spec RPT-DRILL-001
  it('requires the key, part, asOfIso, storeEpoch and fingerprint, naming each missing one', () => {
    const result = validate(drilldownQueryRequest, { params: {} });
    expect(result.ok).toBe(false);
    for (const path of ['key', 'part', 'asOfIso', 'storeEpoch', 'fp']) expect(failing(result), path).toContain(path);
  });

  // @spec RPT-DRILL-003
  it('takes DATA paging: an opaque cursor and a limit from 1 to 200', () => {
    expect(validate(drilldownQueryRequest, workCountDrill({ cursor: 'opaque-cursor-1', limit: 1 })).ok).toBe(true);
    expect(validate(drilldownQueryRequest, workCountDrill({ limit: 200 })).ok).toBe(true);
    for (const limit of [0, 201, 2.5, '20']) {
      const result = validate(drilldownQueryRequest, workCountDrill({ limit }));
      expect(result.ok, String(limit)).toBe(false);
      expect(failing(result)).toEqual(['limit']);
    }
  });

  // @spec RPT-DRILL-023
  it('refuses an unknown parameter or value, naming that parameter', () => {
    const unknown = validate(drilldownQueryRequest, workCountDrill({ colour: 'teal' }));
    expect(unknown.ok).toBe(false);
    expect(failing(unknown)).toEqual(['colour']);

    const part = validate(drilldownQueryRequest, workCountDrill({ part: 'total' }));
    expect(part.ok).toBe(false);
    expect(failing(part)).toEqual(['part']);

    const asOf = validate(drilldownQueryRequest, workCountDrill({ asOfIso: '2026-10-05 10:00' }));
    expect(asOf.ok).toBe(false);
    expect(failing(asOf)).toEqual(['asOfIso']);

    const preset = validate(drilldownQueryRequest, fullDrill({ preset: 'last_9_days' }));
    expect(preset.ok).toBe(false);
    expect(failing(preset)).toEqual(['preset']);

    const programCodes = validate(drilldownQueryRequest, fullDrill({ programCodes: 'HAVEN' }));
    expect(programCodes.ok).toBe(false);
    expect(failing(programCodes)).toEqual(['programCodes']);
  });

  // @spec RPT-DRILL-001, RPT-API-013
  it('refuses an invalid period on a drill-down as on the figure', () => {
    const result = validate(drilldownQueryRequest, fullDrill({ fromDate: '2026-02-30' }));
    expect(result.ok).toBe(false);
    expect(failing(result)).toContain('fromDate');
  });
});

describe('the other reporting query bodies', () => {
  // @spec RPT-API-013, RPT-API-015
  it('exports a strict schema for every reporting query, refusing an unknown key by its path', () => {
    const schemas = {
      insightsQueryRequest: [insightsQueryRequest, { page: 'overview', preset: 'last_30_days' }],
      slaAttemptsQueryRequest: [slaAttemptsQueryRequest, { preset: 'last_30_days' }],
      careNavigatorProfileQueryRequest: [careNavigatorProfileQueryRequest, { careNavigatorId: CN_ID, preset: 'last_30_days' }],
      careNavigatorOverviewQueryRequest: [careNavigatorOverviewQueryRequest, { preset: 'last_30_days' }],
    };
    for (const [name, [schema, body]] of Object.entries(schemas)) {
      expect(schema, name).toBeDefined();
      const ok = validate(schema, body);
      expect(ok.ok, `${name}: ${JSON.stringify(ok.fields)}`).toBe(true);
      const extra = validate(schema, { ...body, colour: 'teal' });
      expect(extra.ok, name).toBe(false);
      expect(failing(extra), name).toEqual(['colour']);
    }
  });

  // @spec RPT-API-013
  it('takes the Insights page keys and refuses any other page', () => {
    for (const page of ['overview', 'me', 'flow', 'brief']) {
      expect(validate(insightsQueryRequest, { page, preset: 'last_30_days' }).ok, page).toBe(true);
    }
    const bad = validate(insightsQueryRequest, { page: 'everything', preset: 'last_30_days' });
    expect(bad.ok).toBe(false);
    expect(failing(bad)).toEqual(['page']);
  });
});
