// The metrics engine takes `now` as an ISO instant or as epoch ms, as every other now-taking export of the shared
// domain module does (data-platform design, Shared domain module; DATA-DOMAIN-004). Test data only.
import { describe, expect, it } from 'vitest';

import { computeMetrics, drillRows } from '../../src/domain/metrics.js';
import { actorOf, AS_OF_ISO, snapshotOf, TIMEZONE } from '../helpers/server/rpt-domain-fixtures.js';

describe('the metrics engine and now as epoch ms', () => {
  // @spec DATA-DOMAIN-004
  it('answers computeMetrics and drillRows the same for now as an ISO string and as epoch ms', () => {
    const snapshot = snapshotOf({});
    const actor = actorOf('admin');
    const request = { metrics: [{ key: 'quality.evaluations', params: {} }], preset: 'last_30_days' };
    const target = { key: 'quality.evaluations', params: {}, part: 'population', preset: 'last_30_days' };
    const ms = Date.parse(AS_OF_ISO);
    expect(computeMetrics(request, snapshot, actor, { now: ms, timezone: TIMEZONE })).toEqual(computeMetrics(request, snapshot, actor, { now: AS_OF_ISO, timezone: TIMEZONE }));
    expect(drillRows(target, snapshot, actor, { now: ms, timezone: TIMEZONE })).toEqual(drillRows(target, snapshot, actor, { now: AS_OF_ISO, timezone: TIMEZONE }));
  });
});
