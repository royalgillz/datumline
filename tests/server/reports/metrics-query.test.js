// The reporting metrics query handler (server/services/reports/metrics.js
// `metricsQuery`, sub-slice 3c area C8), called directly with a read view, a
// snapshot and the result cache, as server/components/rpt.js calls it.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (The MetricValue contract, Failures: "one metric's failure never fails the
// response"; API Summary: `METRIC_FAILED` in a MetricError, "the response is
// still 200"; Computation and Delivery: the result cache keyed by user).
// The HTTP layer answers 200 whenever the handler resolves (DATA, Query
// handlers), so a resolved handler carrying the MetricError is the 200 half
// of RPT-VALUE-026.
//
// Contract the test fixes: a snapshot holding a recurrence case that throws
// on every read makes the recurrence work count throw while the evaluation
// work counts compute normally.
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';

import { createResultCache } from '../../../server/services/reports/cache.js';
import { metricsQuery } from '../../../server/services/reports/metrics.js';

import { actorOf, AS_OF_ISO, snapshotOf, STORE_EPOCH, STORE_REV, TIMEZONE } from '../../helpers/server/rpt-domain-fixtures.js';

const REQUEST_ID = 'req-rpt-0002';

/** A recurrence case whose every field read throws, as a defect the module does not name. */
const BROKEN_CASE = new Proxy({}, {
  get() {
    throw new TypeError('A broken recurrence case.');
  },
});

function context({ input, actor = actorOf('admin'), cache = createResultCache(), lines = [] }) {
  const at = (level) => (message, fields = {}) => lines.push({ level, message, ...fields });
  return {
    view: { now: AS_OF_ISO },
    input,
    actor,
    meta: {},
    snapshot: () => snapshotOf({ recurrenceCases: [BROKEN_CASE] }),
    timezone: TIMEZONE,
    cache,
    storeEpoch: STORE_EPOCH,
    storeRev: STORE_REV,
    requestId: REQUEST_ID,
    logger: { info: at('info'), warn: at('warn'), error: at('error') },
  };
}

describe('a metric that fails inside the metrics query', () => {
  // @spec RPT-VALUE-024, RPT-VALUE-025, RPT-VALUE-026
  it('resolves with every other figure and a METRIC_FAILED MetricError in the failing slot, logged with the request ID', async () => {
    const lines = [];
    const input = { metrics: [{ key: 'queue.overdue', params: {} }, { key: 'queue.recurrence_active', params: {} }, { key: 'queue.critical_open', params: {} }] };
    const ctx = context({ input, lines });
    const data = await metricsQuery(ctx);

    expect(data.values).toHaveLength(3);
    expect(data.values[1]).toEqual({
      key: 'queue.recurrence_active',
      params: {},
      error: { code: 'METRIC_FAILED', message: expect.any(String), details: { requestId: REQUEST_ID } },
    });
    for (const i of [0, 2]) {
      expect(data.values[i].error, input.metrics[i].key).toBeUndefined();
      expect(data.values[i].key).toBe(input.metrics[i].key);
      expect(data.values[i].unit).toBe('count');
    }
    expect(lines.some((line) => line.level === 'error' && line.requestId === REQUEST_ID)).toBe(true);
    expect(ctx.meta).toHaveProperty('nextChangeAtIso');
  });
});

describe('the result cache in the metrics query', () => {
  // @spec RPT-CALC-004, RPT-CALC-005
  it('serves a repeat of one user request from the cache and computes again for another user', async () => {
    const cache = createResultCache();
    const input = { metrics: [{ key: 'queue.overdue', params: {} }] };
    const first = await metricsQuery(context({ input, cache }));
    expect(cache.size).toBe(1);
    expect(await metricsQuery(context({ input: { metrics: [{ params: {}, key: 'queue.overdue' }] }, cache }))).toBe(first);
    expect(cache.size).toBe(1);
    const other = await metricsQuery(context({ input, cache, actor: actorOf('qaLead') }));
    expect(other).not.toBe(first);
    expect(cache.size).toBe(2);
  });
});
