// The reporting result cache (server/services/reports/cache.js, sub-slice 3c
// area C8) and the shared reporting module's per-zone Intl formatter cache.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md,
// Computation and Delivery: "Results are cached in memory, in the single
// server process, keyed by (storeEpoch, storeRev, asOfIso, actorUserId,
// normalized request). Keying by user means two users never share an entry
// ... The cache holds at most 500 entries (least recently used evicted) and
// is cleared when storeEpoch changes." and "Intl date formatters are cached
// per time zone, because date keys are computed for every record."
//
// Contract the tests fix where the design leaves the shape open:
//   - cache.js exports RESULT_CACHE_MAX_ENTRIES (500) and
//     createResultCache({ maxEntries }) returning `{ getOrCompute(key,
//     compute), size, clear() }`: `key` is `{ storeEpoch, storeRev, asOfIso,
//     actorUserId, request }`, `compute()` runs only on a miss and its result
//     is stored and returned, `size` is the number of entries held;
//   - the request part of the key is normalized: the same request with its
//     object keys in another order is the same entry;
//   - "cleared when storeEpoch changes" is observed at the cache: the first
//     access keyed by a storeEpoch other than the one its entries were
//     computed under drops every entry first.
//   - the formatter check runs the real reporting computation
//     (rpt-domain-fixtures.js computeAt over its fixture worlds) with the
//     global Intl.DateTimeFormat wrapped to count constructions per zone.
//
// Vitest project 'server' (node environment).
import { afterEach, describe, expect, it } from 'vitest';

import { createResultCache, RESULT_CACHE_MAX_ENTRIES } from '../../../server/services/reports/cache.js';
import { METRICS } from '../../../src/domain/metrics.js';

import { actorOf, computeAt, countingSituations, populationWorld, sampleParamsFor, snapshotOf } from '../../helpers/server/rpt-domain-fixtures.js';

const EPOCH_A = 'EPOCH-RPT-01JA4M2Q7X';
const EPOCH_B = 'EPOCH-RPT-01JB7N3R8Y';
const AS_OF_ISO = '2026-10-05T14:00:00.000Z';
const LEAD = 'USR-01JA4M2Q7X9K3T5V8B0C6D1E2F';
const DIRECTOR = 'USR-01JA4M2Q7X9K3T5V8B0C6D1E3G';

function request(overrides = {}) {
  return { metrics: [{ key: 'quality.evaluations', params: {} }], fromDate: '2026-09-01', toDate: '2026-09-30', ...overrides };
}

function key(overrides = {}) {
  return { storeEpoch: EPOCH_A, storeRev: 412, asOfIso: AS_OF_ISO, actorUserId: LEAD, request: request(), ...overrides };
}

/** A compute function that counts its calls and returns a fresh tagged object. */
function counter(tag) {
  const fn = () => {
    fn.calls += 1;
    return { tag, call: fn.calls };
  };
  fn.calls = 0;
  return fn;
}

describe('cache key', () => {
  // @spec RPT-CALC-004
  it('computes once per key and serves the stored result on a repeat', () => {
    const cache = createResultCache();
    const compute = counter('a');
    const first = cache.getOrCompute(key(), compute);
    const second = cache.getOrCompute(key(), compute);
    expect(compute.calls).toBe(1);
    expect(second).toBe(first);
    expect(cache.size).toBe(1);
  });

  // @spec RPT-CALC-004
  it('treats the same request with its keys in another order as the same entry', () => {
    const cache = createResultCache();
    const compute = counter('a');
    cache.getOrCompute(key({ request: { metrics: [{ key: 'sla.median_duration', params: { stageType: 'qa_lead_review' } }], fromDate: '2026-09-01', toDate: '2026-09-30' } }), compute);
    cache.getOrCompute(key({ request: { toDate: '2026-09-30', fromDate: '2026-09-01', metrics: [{ params: { stageType: 'qa_lead_review' }, key: 'sla.median_duration' }] } }), compute);
    expect(compute.calls).toBe(1);
  });

  // @spec RPT-CALC-004
  it('misses when any one of storeRev, asOfIso or the request differs', () => {
    const cache = createResultCache();
    const compute = counter('a');
    cache.getOrCompute(key(), compute);
    cache.getOrCompute(key({ storeRev: 413 }), compute);
    cache.getOrCompute(key({ asOfIso: '2026-10-05T14:01:00.000Z' }), compute);
    cache.getOrCompute(key({ request: request({ toDate: '2026-09-29' }) }), compute);
    cache.getOrCompute(key({ request: request({ programCodes: ['HAVEN'] }) }), compute);
    expect(compute.calls).toBe(5);
    expect(cache.size).toBe(5);
    // Each of them is now held under its own key.
    cache.getOrCompute(key({ storeRev: 413 }), compute);
    cache.getOrCompute(key({ asOfIso: '2026-10-05T14:01:00.000Z' }), compute);
    expect(compute.calls).toBe(5);
  });
});

describe('users never share an entry', () => {
  // @spec RPT-CALC-005, RPT-CALC-004
  it('computes separately for another user with an identical request and serves each user only their own result', () => {
    const cache = createResultCache();
    const lead = counter('lead');
    const director = counter('director');
    const leadResult = cache.getOrCompute(key({ actorUserId: LEAD }), lead);
    const directorResult = cache.getOrCompute(key({ actorUserId: DIRECTOR }), director);
    expect(lead.calls).toBe(1);
    expect(director.calls).toBe(1);
    expect(directorResult.tag).toBe('director');
    expect(directorResult).not.toBe(leadResult);

    for (let i = 0; i < 3; i += 1) {
      expect(cache.getOrCompute(key({ actorUserId: LEAD }), counter('never')).tag).toBe('lead');
      expect(cache.getOrCompute(key({ actorUserId: DIRECTOR }), counter('never')).tag).toBe('director');
    }
  });
});

describe('size limit', () => {
  // @spec RPT-CALC-006
  it('holds at most 500 entries by default', () => {
    expect(RESULT_CACHE_MAX_ENTRIES).toBe(500);
    const cache = createResultCache();
    for (let rev = 1; rev <= 520; rev += 1) cache.getOrCompute(key({ storeRev: rev }), counter(`r${rev}`));
    expect(cache.size).toBe(500);
  });

  // @spec RPT-CALC-006
  it('evicts the least recently used entry when full, counting a hit as a use', () => {
    const cache = createResultCache();
    for (let rev = 0; rev < 500; rev += 1) cache.getOrCompute(key({ storeRev: rev }), counter(`r${rev}`));
    // Entry 0 is the oldest; using it makes entry 1 the least recently used.
    expect(cache.getOrCompute(key({ storeRev: 0 }), counter('never')).tag).toBe('r0');
    cache.getOrCompute(key({ storeRev: 500 }), counter('r500'));
    expect(cache.size).toBe(500);

    const zero = counter('again');
    expect(cache.getOrCompute(key({ storeRev: 0 }), zero).tag).toBe('r0');
    expect(zero.calls).toBe(0);

    const one = counter('recomputed');
    expect(cache.getOrCompute(key({ storeRev: 1 }), one).tag).toBe('recomputed');
    expect(one.calls).toBe(1);
    expect(cache.size).toBe(500);
  });
});

describe('store epoch change', () => {
  // @spec RPT-CALC-007
  it('drops every entry when a result is asked for under a new storeEpoch', () => {
    const cache = createResultCache();
    for (let rev = 1; rev <= 5; rev += 1) cache.getOrCompute(key({ storeRev: rev }), counter(`a${rev}`));
    expect(cache.size).toBe(5);

    const fresh = counter('b');
    cache.getOrCompute(key({ storeEpoch: EPOCH_B, storeRev: 1 }), fresh);
    expect(fresh.calls).toBe(1);
    expect(cache.size).toBe(1);

    // An old-epoch key is computed again: nothing of epoch A survived.
    const old = counter('a-again');
    expect(cache.getOrCompute(key({ storeRev: 2 }), old).tag).toBe('a-again');
    expect(old.calls).toBe(1);
  });

  // @spec RPT-CALC-007
  it('keeps the entries while the epoch stays the same', () => {
    const cache = createResultCache();
    for (let rev = 1; rev <= 5; rev += 1) cache.getOrCompute(key({ storeRev: rev }), counter(`a${rev}`));
    cache.getOrCompute(key({ storeRev: 6 }), counter('a6'));
    expect(cache.size).toBe(6);
  });
});

describe('Intl date formatters', () => {
  const Original = Intl.DateTimeFormat;
  afterEach(() => {
    Intl.DateTimeFormat = Original;
  });

  /** Wraps Intl.DateTimeFormat; resolves `constructed`, a list of the zone of every formatter built. */
  function countFormatters() {
    const constructed = [];
    function Counting(locales, options) {
      constructed.push(options?.timeZone ?? null);
      return new Original(locales, options);
    }
    Object.setPrototypeOf(Counting, Original);
    Counting.prototype = Original.prototype;
    Intl.DateTimeFormat = Counting;
    return constructed;
  }

  // The fixture builders compute instants with formatters of their own, so the
  // records are built once, before any count starts: only the reporting
  // computation is counted.
  let records = null;
  function fixtureRecords() {
    if (!records) {
      const world = populationWorld();
      records = { evaluations: [...world.evaluations, ...countingSituations().map((s) => s.evaluation)], recurrenceCases: world.recurrenceCases };
    }
    return records;
  }

  function computeAll(timezone) {
    const snapshot = snapshotOf(fixtureRecords());
    const keys = Object.keys(METRICS);
    // A preset, so the viewer zone resolves the period as well as the records' date keys.
    const req = { metrics: keys.map((k) => ({ key: k, params: sampleParamsFor(k) })), preset: 'last_30_days' };
    computeAt(req, snapshot, actorOf('admin'), { now: AS_OF_ISO, timezone });
    return snapshot.evaluations.length;
  }

  // @spec RPT-CALC-012
  it('builds a bounded number of formatters per zone however many records need a date key, and none on a second computation', () => {
    fixtureRecords();
    const constructed = countFormatters();
    const records = computeAll('Asia/Kathmandu');
    expect(records).toBeGreaterThan(20);
    const perZone = constructed.reduce((acc, zone) => ({ ...acc, [zone]: (acc[zone] ?? 0) + 1 }), {});
    for (const [zone, count] of Object.entries(perZone)) {
      // One formatter per zone and option set: a handful, never one per record.
      expect(count, `formatters built for ${zone}`).toBeLessThanOrEqual(4);
    }

    constructed.length = 0;
    computeAll('Asia/Kathmandu');
    expect(constructed).toEqual([]);
  });

  // @spec RPT-CALC-012
  it('keys the formatters by zone: a new viewer zone builds formatters for that zone only', () => {
    computeAll('Asia/Kathmandu');
    const constructed = countFormatters();
    computeAll('Pacific/Chatham');
    expect(constructed.length).toBeGreaterThan(0);
    expect(new Set(constructed)).toEqual(new Set(['Pacific/Chatham']));
  });
});
