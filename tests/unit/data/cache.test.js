// Unit tests for the client cache, src/data/cache.js (sub-slice 3b, area B1):
// the normalized record cache with version gating per shape, the query cache
// with each query's own load status, fresh reads, and the React hooks over
// useSyncExternalStore.
//
// Staged under tests/_pending/unit/data/; the 3b pre-flight moves it unchanged
// to tests/unit/data/, so the imports below are relative to that final place.
//
// Expected behavior comes from docs/intent/data-platform/data-platform-design.md
// (Client Data Layer: "a normalized cache and explicit status objects, exposed
// to React through useSyncExternalStore"; "fetchQuery(queryKey, { fresh: true })
// sends the query, never answers from the cache, replaces the cached entry
// with the result and returns it"; Boot and load lifecycle: "Every other list
// loads on demand and a failure there shows inline in that view without
// leaving Ready", "a failed background refresh never changes loadStatus to
// failed for data already loaded"; Status data: queryStatus(queryKey) =
// { state, lastLoadedAtIso, lastFailure }, "A recorded failure also carries
// atIso"; Live Updates: "Any received copy of a record ... replaces the cached
// copy only when its version is not lower than the cached one"), decisions G35
// and G40 in docs/research/slice3/decisions-3.md, and the work-queues design
// (the myWork query is POST /api/work-items/queries/myWork with body {}, a
// query endpoint that takes no Idempotency-Key).
//
// Module contract under test (plan notes for area B1, decision G35):
//   createCache({ api, status }) -> cache, where `api` has get(path, options)
//     and post(path, body, options) (the api client of src/data/api.js or the
//     boot, whose get forwards its options) and `status` is the status store
//     of src/data/status.js;
//   cache.upsert(collection, record, shape)   shape 'summary' or 'full' (G40);
//     each shape is its own entry, version-gated on its own;
//   cache.evict(collection, id);
//   cache.fetchQuery(queryKey, { fresh, background }) -> Promise of the
//     response body { data, meta }; rejects with the ApiError on failure;
//   cache.queryStatus(queryKey) -> { state, lastLoadedAtIso, lastFailure },
//     lastFailure { code, status, message, requestId, atIso };
//   useRecord(cache, collection, id, shape) -> the cached record (nullish
//     when absent);
//   useQuery(cache, queryKey) -> { data, meta, status } with `status` the
//     query's own load status.
// Query keys: a key that is an API path ('/api/evaluations?status=draft',
// '/api/evaluations/EV-1034') is read with GET of that path, as given; the key
// 'myWork' is the My Work query (shell myWorkQueriesFor returns ['myWork']).
//
// Vitest project 'ui' (jsdom), fake timers at START_ISO. Test data only: every
// name and ID is fictional.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError, createApiClient } from '../../../src/data/api.js';
import { createBoot } from '../../../src/data/boot.js';
import { createCache, useQuery, useRecord } from '../../../src/data/cache.js';
import { createStatusStore } from '../../../src/data/status.js';
import { validate } from '../../../src/domain/schemas/validate.js';
import { myWorkQueryRequest } from '../../../src/domain/schemas/workItems.js';
import { REPO_ROOT, stripComments } from '../helpers/tokens-theme-build.js';
import {
  advance,
  bootOptions,
  createFakeApi,
  deferred,
  flush,
  reply,
  replyError,
  scriptSignedInQas,
  START_ISO,
  STORE_EPOCH,
  track,
  useBootClock,
} from '../../helpers/server/boot-fake-api.js';

const LIST_KEY = '/api/evaluations?status=draft';
const OTHER_KEY = '/api/evaluations?status=submitted';
const RECORD_KEY = '/api/evaluations/EV-1034';
const GLOBAL_LOADED_ISO = '2026-10-08T15:00:00.000Z';
const SERVER_MESSAGE = 'Groundline hit an unexpected error. Try again.';

function evaluation(id, version, extra = {}) {
  return { id, version, status: 'draft', programCode: 'HAVEN', careNavigatorName: 'Test CN One', ...extra };
}

function listBody(records, storeRev = 42) {
  return { data: records, meta: { storeEpoch: STORE_EPOCH, storeRev, nextCursor: null } };
}

function readBody(record, storeRev = 42) {
  return { data: record, meta: { storeEpoch: STORE_EPOCH, storeRev } };
}

const MY_WORK_BODY = Object.freeze({
  data: { items: [] },
  meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null },
});

let fake;
let status;
let cache;
let boot;

/** A cache over the api client, with the workspace loadStatus already loaded at GLOBAL_LOADED_ISO. */
function makeCache({ api } = {}) {
  status = createStatusStore();
  status.setLoadStatus({ state: 'loaded', lastLoadedAtIso: GLOBAL_LOADED_ISO, lastFailure: null });
  cache = createCache({ api: api ?? createApiClient({ fetch: fake.fetch }), status });
  return cache;
}

beforeEach(() => {
  useBootClock();
  fake = createFakeApi();
});

afterEach(() => {
  boot?.dispose();
  boot = undefined;
  vi.useRealTimers();
});

describe('records in the normalized cache', () => {
  // @spec DATA-LOAD-001
  it('exposes a record to React through useRecord, re-rendering when it changes and keeping its identity across unrelated changes', () => {
    makeCache();
    const { result } = renderHook(() => useRecord(cache, 'evaluations', 'EV-1034', 'full'));
    expect(result.current ?? null).toBeNull();

    act(() => cache.upsert('evaluations', evaluation('EV-1034', 3), 'full'));
    expect(result.current).toEqual(evaluation('EV-1034', 3));
    const held = result.current;

    act(() => cache.upsert('evaluations', evaluation('EV-2001', 1), 'full'));
    act(() => cache.upsert('notifications', { id: 'NOTIF-01JA4M3Z8K0000000000000001', version: 1 }, 'full'));
    expect(result.current).toBe(held);

    act(() => cache.upsert('evaluations', evaluation('EV-1034', 4, { status: 'submitted' }), 'full'));
    expect(result.current).toEqual(evaluation('EV-1034', 4, { status: 'submitted' }));
  });

  // @spec DATA-LOAD-001
  it('binds its hooks to React through useSyncExternalStore', () => {
    const source = stripComments(readFileSync(path.join(REPO_ROOT, 'src/data/cache.js'), 'utf8'));
    expect(source).toMatch(/\buseSyncExternalStore\s*\(/);
  });

  // @spec DATA-LOAD-030
  it('replaces a cached copy only with a copy whose version is greater than or equal to the cached version', () => {
    makeCache();
    const { result } = renderHook(() => useRecord(cache, 'evaluations', 'EV-1034', 'full'));

    act(() => cache.upsert('evaluations', evaluation('EV-1034', 3, { status: 'submitted' }), 'full'));
    act(() => cache.upsert('evaluations', evaluation('EV-1034', 2, { status: 'draft' }), 'full'));
    expect(result.current).toEqual(evaluation('EV-1034', 3, { status: 'submitted' }));

    act(() => cache.upsert('evaluations', evaluation('EV-1034', 3, { status: 'submitted', assignedQasName: 'Test QAS' }), 'full'));
    expect(result.current).toEqual(evaluation('EV-1034', 3, { status: 'submitted', assignedQasName: 'Test QAS' }));

    act(() => cache.upsert('evaluations', evaluation('EV-1034', 5, { status: 'in_review' }), 'full'));
    expect(result.current).toEqual(evaluation('EV-1034', 5, { status: 'in_review' }));

    act(() => cache.upsert('evaluations', evaluation('EV-1034', 4, { status: 'submitted' }), 'full'));
    expect(result.current.version).toBe(5);
  });

  // @spec DATA-LOAD-030
  it('keeps the summary and the full projection as separate entries, each version-gated on its own (decision G40)', () => {
    makeCache();
    const full = renderHook(() => useRecord(cache, 'evaluations', 'EV-1034', 'full'));
    const summary = renderHook(() => useRecord(cache, 'evaluations', 'EV-1034', 'summary'));

    act(() => cache.upsert('evaluations', evaluation('EV-1034', 3, { content: { notes: 'Full projection' } }), 'full'));
    act(() => cache.upsert('evaluations', evaluation('EV-1034', 5), 'summary'));
    expect(full.result.current).toEqual(evaluation('EV-1034', 3, { content: { notes: 'Full projection' } }));
    expect(summary.result.current).toEqual(evaluation('EV-1034', 5));

    // The newer summary does not block a full copy at a lower version than the summary.
    act(() => cache.upsert('evaluations', evaluation('EV-1034', 4, { content: { notes: 'Full projection, v4' } }), 'full'));
    expect(full.result.current.version).toBe(4);
    expect(summary.result.current.version).toBe(5);
  });

  // @spec DATA-ID-017
  it('keys records by their ID string exactly as given, never parsing or normalizing it', () => {
    makeCache();
    act(() => {
      cache.upsert('evaluations', evaluation('EV-7', 1, { careNavigatorName: 'Seven' }), 'summary');
      cache.upsert('evaluations', evaluation('EV-007', 1, { careNavigatorName: 'Zero zero seven' }), 'summary');
      cache.upsert('evaluations', evaluation('EV-70', 1, { careNavigatorName: 'Seventy' }), 'summary');
    });
    const seven = renderHook(() => useRecord(cache, 'evaluations', 'EV-7', 'summary'));
    const padded = renderHook(() => useRecord(cache, 'evaluations', 'EV-007', 'summary'));
    const lower = renderHook(() => useRecord(cache, 'evaluations', 'ev-7', 'summary'));
    const bare = renderHook(() => useRecord(cache, 'evaluations', '7', 'summary'));

    expect(seven.result.current.careNavigatorName).toBe('Seven');
    expect(padded.result.current.careNavigatorName).toBe('Zero zero seven');
    expect(padded.result.current.id).toBe('EV-007');
    expect(lower.result.current ?? null).toBeNull();
    expect(bare.result.current ?? null).toBeNull();
  });

  // @spec DATA-ID-017
  it('sends the IDs of an ids read exactly as given', async () => {
    makeCache();
    fake.on('GET', '/api/evaluations', reply(200, listBody([evaluation('EV-007', 1), evaluation('EV-7', 1)])));
    const outcome = track(cache.fetchQuery('/api/evaluations?ids=EV-007,EV-7'));
    await flush();

    expect(outcome.status).toBe('fulfilled');
    const [request] = fake.requestsTo('GET', '/api/evaluations');
    expect(decodeURIComponent(request.query)).toBe('?ids=EV-007,EV-7');
  });
});

describe("each query's own load status", () => {
  // @spec DATA-STATUS-024
  it('keeps { state, lastLoadedAtIso, lastFailure } per query, independent of other queries and of the workspace loadStatus', async () => {
    makeCache();
    const globalBefore = status.getLoadStatus();
    const listGate = deferred();
    fake.on('GET', '/api/evaluations', (request) =>
      request.query.includes('submitted') ? replyError(500, 'INTERNAL_ERROR', SERVER_MESSAGE, { requestId: 'req-list-0500' }) : listGate,
    );

    const list = track(cache.fetchQuery(LIST_KEY));
    await flush();
    expect(cache.queryStatus(LIST_KEY)).toEqual({ state: 'loading', lastLoadedAtIso: null, lastFailure: null });

    listGate.release(reply(200, listBody([evaluation('EV-1034', 3)])));
    await flush();
    expect(list.status).toBe('fulfilled');
    expect(cache.queryStatus(LIST_KEY)).toEqual({ state: 'loaded', lastLoadedAtIso: START_ISO, lastFailure: null });

    await advance(30_000);
    const other = track(cache.fetchQuery(OTHER_KEY));
    await flush();
    expect(other.status).toBe('rejected');
    expect(cache.queryStatus(OTHER_KEY)).toMatchObject({
      state: 'failed',
      lastLoadedAtIso: null,
      lastFailure: { code: 'INTERNAL_ERROR', status: 500, message: SERVER_MESSAGE, requestId: 'req-list-0500' },
    });
    expect(cache.queryStatus(LIST_KEY)).toEqual({ state: 'loaded', lastLoadedAtIso: START_ISO, lastFailure: null });
    expect(status.getLoadStatus()).toBe(globalBefore);
  });

  // @spec DATA-STATUS-024
  it('exposes the query status to the surfaces that read the query through useQuery', async () => {
    makeCache();
    fake.on('GET', '/api/evaluations', reply(200, listBody([evaluation('EV-1034', 3)])));
    const { result } = renderHook(() => useQuery(cache, LIST_KEY));

    await act(async () => {
      track(cache.fetchQuery(LIST_KEY));
      await flush();
    });

    expect(result.current.data).toEqual([evaluation('EV-1034', 3)]);
    expect(result.current.status).toEqual(cache.queryStatus(LIST_KEY));
    expect(result.current.status).toEqual({ state: 'loaded', lastLoadedAtIso: START_ISO, lastFailure: null });
  });

  // @spec DATA-STATUS-024
  it('records a failed background refresh in the query status only, earlier data kept', async () => {
    makeCache();
    fake.on('GET', '/api/evaluations', reply(200, listBody([evaluation('EV-1034', 3)])));
    const { result } = renderHook(() => useQuery(cache, LIST_KEY));
    await act(async () => {
      track(cache.fetchQuery(LIST_KEY));
      await flush();
    });
    const globalBefore = status.getLoadStatus();

    await advance(5 * 60_000);
    const failedAtIso = new Date().toISOString();
    fake.on('GET', '/api/evaluations', replyError(500, 'INTERNAL_ERROR', SERVER_MESSAGE, { requestId: 'req-refresh-0500' }));
    await act(async () => {
      track(cache.fetchQuery(LIST_KEY, { fresh: true, background: true }));
      await flush();
    });

    expect(status.getLoadStatus()).toBe(globalBefore);
    expect(status.getLoadStatus()).toMatchObject({ state: 'loaded', lastLoadedAtIso: GLOBAL_LOADED_ISO });
    expect(cache.queryStatus(LIST_KEY)).toMatchObject({
      state: 'failed',
      lastLoadedAtIso: START_ISO,
      lastFailure: { code: 'INTERNAL_ERROR', status: 500, message: SERVER_MESSAGE, requestId: 'req-refresh-0500', atIso: failedAtIso },
    });
    expect(result.current.data).toEqual([evaluation('EV-1034', 3)]);
  });

  // @spec DATA-LOAD-028
  it('leaves the workspace loadStatus of a Ready boot unchanged when a background refresh of a loaded list fails, keeping the data', async () => {
    scriptSignedInQas(fake);
    fake.on('POST', '/api/work-items/queries/myWork', reply(200, MY_WORK_BODY));
    boot = createBoot(bootOptions({ fake }));
    track(boot.start());
    await flush();
    expect(boot.getSnapshot().state).toBe('ready');
    fake.on('GET', '/api/evaluations', reply(200, listBody([evaluation('EV-1034', 3)])));
    const { result } = renderHook(() => useQuery(boot.cache, LIST_KEY));
    await act(async () => {
      track(boot.cache.fetchQuery(LIST_KEY));
      await flush();
    });
    const loadStatusBefore = boot.getSnapshot().loadStatus;
    expect(loadStatusBefore).toMatchObject({ state: 'loaded', lastFailure: null });

    fake.on('GET', '/api/evaluations', replyError(500, 'INTERNAL_ERROR', SERVER_MESSAGE, { requestId: 'req-refresh-0028' }));
    await act(async () => {
      track(boot.cache.fetchQuery(LIST_KEY, { fresh: true, background: true }));
      await flush();
    });

    expect(boot.getSnapshot().state).toBe('ready');
    expect(boot.getSnapshot().loadStatus).toBe(loadStatusBefore);
    expect(boot.cache.queryStatus(LIST_KEY)).toMatchObject({
      state: 'failed',
      lastFailure: { code: 'INTERNAL_ERROR', status: 500, message: SERVER_MESSAGE, requestId: 'req-refresh-0028' },
    });
    expect(result.current.data).toEqual([evaluation('EV-1034', 3)]);
  });

  // @spec DATA-LOAD-024
  it('reports an on-demand list failure while Ready in that query, for the view to show inline, and the client stays Ready', async () => {
    scriptSignedInQas(fake);
    fake.on('POST', '/api/work-items/queries/myWork', reply(200, MY_WORK_BODY));
    boot = createBoot(bootOptions({ fake }));
    track(boot.start());
    await flush();
    expect(boot.getSnapshot().state).toBe('ready');
    const bootLoadStatus = boot.getSnapshot().loadStatus;

    makeCache({ api: boot });
    fake.on('GET', '/api/evaluations', replyError(500, 'INTERNAL_ERROR', SERVER_MESSAGE, { requestId: 'req-list-0024' }));
    const outcome = track(cache.fetchQuery(LIST_KEY));
    await flush();

    expect(outcome.status).toBe('rejected');
    expect(outcome.reason).toBeInstanceOf(ApiError);
    expect(cache.queryStatus(LIST_KEY)).toMatchObject({
      state: 'failed',
      lastFailure: { code: 'INTERNAL_ERROR', status: 500, message: SERVER_MESSAGE, requestId: 'req-list-0024' },
    });
    expect(boot.getSnapshot().state).toBe('ready');
    expect(boot.getSnapshot().loadStatus).toBe(bootLoadStatus);
    expect(boot.getSnapshot().failure).toBeNull();
  });
});

describe('fresh reads', () => {
  // @spec DATA-STATUS-025
  it('sends the query although it is cached, returns the new result and replaces the cached entry with it', async () => {
    makeCache();
    fake.on('GET', '/api/evaluations', reply(200, listBody([evaluation('EV-1034', 3)], 42)));
    track(cache.fetchQuery(LIST_KEY));
    await flush();
    const { result } = renderHook(() => useQuery(cache, LIST_KEY));
    expect(result.current.data).toEqual([evaluation('EV-1034', 3)]);

    const gate = deferred();
    fake.on('GET', '/api/evaluations', gate);
    const fresh = track(cache.fetchQuery(LIST_KEY, { fresh: true }));
    await flush();
    expect(fake.requestsTo('GET', '/api/evaluations')).toHaveLength(2);
    expect(fresh.status).toBe('pending');

    const newer = listBody([evaluation('EV-1034', 4, { status: 'submitted' }), evaluation('EV-2001', 1)], 43);
    await act(async () => {
      gate.release(reply(200, newer));
      await flush();
    });

    expect(fresh.status).toBe('fulfilled');
    expect(fresh.value).toEqual(newer);
    expect(result.current.data).toEqual(newer.data);
    expect(result.current.meta).toEqual(newer.meta);
  });

  // @spec DATA-STATUS-025
  it('replaces the cached entry only with a successful result: a failed fresh read rejects and the cached entry stays', async () => {
    makeCache();
    fake.on('GET', '/api/evaluations', reply(200, listBody([evaluation('EV-1034', 3)])));
    track(cache.fetchQuery(LIST_KEY));
    await flush();

    fake.on('GET', '/api/evaluations', replyError(500, 'INTERNAL_ERROR', SERVER_MESSAGE));
    const fresh = track(cache.fetchQuery(LIST_KEY, { fresh: true }));
    await flush();

    expect(fake.requestsTo('GET', '/api/evaluations')).toHaveLength(2);
    expect(fresh.status).toBe('rejected');
    expect(fresh.reason.code).toBe('INTERNAL_ERROR');
    const { result } = renderHook(() => useQuery(cache, LIST_KEY));
    expect(result.current.data).toEqual([evaluation('EV-1034', 3)]);
  });
});

describe('first load, refresh and failure as the hooks report them', () => {
  // @spec UI-DS-FEED-011
  it('reports a pending first load (no data, no lastLoadedAtIso) only before the first result, never during a later refresh', async () => {
    makeCache();
    const first = deferred();
    fake.on('GET', '/api/evaluations', first);
    track(cache.fetchQuery(LIST_KEY));
    await flush();
    const { result } = renderHook(() => useQuery(cache, LIST_KEY));
    expect(result.current.data).toBeUndefined();
    expect(result.current.status).toMatchObject({ state: 'loading', lastLoadedAtIso: null, lastFailure: null });

    await act(async () => {
      first.release(reply(200, listBody([evaluation('EV-1034', 3)])));
      await flush();
    });
    expect(result.current.status.lastLoadedAtIso).toBe(START_ISO);

    const refresh = deferred();
    fake.on('GET', '/api/evaluations', refresh);
    await act(async () => {
      track(cache.fetchQuery(LIST_KEY, { fresh: true, background: true }));
      await flush();
    });
    // A refresh in flight: the earlier rows stay and the status still names the earlier load.
    expect(result.current.data).toEqual([evaluation('EV-1034', 3)]);
    expect(result.current.status.lastLoadedAtIso).toBe(START_ISO);
    await act(async () => {
      refresh.release(reply(200, listBody([evaluation('EV-1034', 3)])));
      await flush();
    });
  });

  // @spec UI-DS-FEED-012
  it('reports a failed first record read as failed with the server message and request ID, never as still loading', async () => {
    makeCache();
    fake.on('GET', '/api/evaluations/EV-1034', replyError(500, 'INTERNAL_ERROR', SERVER_MESSAGE, { requestId: 'req-read-0500' }));
    const { result } = renderHook(() => useQuery(cache, RECORD_KEY));
    await act(async () => {
      track(cache.fetchQuery(RECORD_KEY));
      await flush();
    });

    expect(result.current.data).toBeUndefined();
    expect(result.current.status.state).toBe('failed');
    expect(result.current.status.lastFailure).toMatchObject({ message: SERVER_MESSAGE, requestId: 'req-read-0500', status: 500 });
  });

  // @spec UI-DS-FEED-011, UI-DS-FEED-012
  it('reads one record through its read query: loaded with the record, no failure', async () => {
    makeCache();
    fake.on('GET', '/api/evaluations/EV-1034', reply(200, readBody(evaluation('EV-1034', 3))));
    const { result } = renderHook(() => useQuery(cache, RECORD_KEY));
    await act(async () => {
      track(cache.fetchQuery(RECORD_KEY));
      await flush();
    });
    expect(result.current.data).toEqual(evaluation('EV-1034', 3));
    expect(result.current.status).toEqual({ state: 'loaded', lastLoadedAtIso: START_ISO, lastFailure: null });
  });
});

describe('the myWork query', () => {
  // @spec DATA-DOMAIN-015
  it('sends POST /api/work-items/queries/myWork with a body that passes myWorkQueryRequest, and no Idempotency-Key', async () => {
    makeCache();
    fake.on('POST', '/api/work-items/queries/myWork', reply(200, MY_WORK_BODY));
    const outcome = track(cache.fetchQuery('myWork'));
    await flush();

    expect(outcome.status).toBe('fulfilled');
    const requests = fake.requestsTo('POST', '/api/work-items/queries/myWork');
    expect(requests).toHaveLength(1);
    expect(requests[0].body).toEqual({});
    expect(validate(myWorkQueryRequest, requests[0].body).ok).toBe(true);
    expect(requests[0].headers['idempotency-key']).toBeUndefined();
    expect(cache.queryStatus('myWork')).toEqual({ state: 'loaded', lastLoadedAtIso: START_ISO, lastFailure: null });
  });
});

describe('received data never causes a write', () => {
  // @spec DATA-LOAD-031
  it('sends no create or action request when reads answer, records arrive or time passes', async () => {
    makeCache();
    const withActions = evaluation('EV-1034', 3, { allowedActions: { submit: { allowed: true } } });
    fake
      .on('GET', '/api/evaluations', reply(200, listBody([withActions])))
      .on('GET', '/api/evaluations/EV-1034', reply(200, readBody(withActions)))
      .on('POST', '/api/work-items/queries/myWork', reply(200, MY_WORK_BODY));

    track(cache.fetchQuery(LIST_KEY));
    track(cache.fetchQuery(RECORD_KEY));
    track(cache.fetchQuery('myWork'));
    await flush();
    cache.upsert('evaluations', evaluation('EV-1034', 4, { allowedActions: { submit: { allowed: true } } }), 'full');
    cache.upsert('notifications', { id: 'NOTIF-01JA4M3Z8K0000000000000001', version: 2, readAtIso: null }, 'full');
    cache.evict('evaluations', 'EV-1034');
    await advance(10 * 60_000);

    const writes = fake.requests.filter(
      (r) => r.method === 'POST' && (r.headers['idempotency-key'] !== undefined || /\/actions\//.test(r.path) || r.path === '/api/evaluations'),
    );
    expect(writes).toEqual([]);
    expect(fake.paths().filter((p) => p.startsWith('POST '))).toEqual(['POST /api/work-items/queries/myWork']);
  });
});
