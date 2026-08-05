// The client cache (data-platform design, Client Data Layer and Status data;
// decisions G35 and G40): a normalized record cache, version-gated per shape,
// and a query cache whose entries each carry their own load status, exposed
// to React through useSyncExternalStore.
//
//   createCache({ api, holds, storeEpoch }) -> { upsert, evict, getRecord, fetchQuery, queryStatus,
//     queryView, mount, mountedKeys, drop, subscribe, holdRecord, releaseRecord,
//     changedRemotely, heldKeys, holdsState }
//     api: { get(path, options), post(path, body, options) }
//     holds: a replaced cache's holdsState(), so a refresh keeps every hold
//     storeEpoch: () => the epoch of the held bootstrap (null before the first)
//
// The epoch (DATA-LOAD-030): versions compare only within one storeEpoch. A
// read answered, or a copy upserted, under an epoch other than the boot's is
// neither compared nor stored; the boot sees that epoch on the same response
// and refreshes.
//
// Records and the version gate (DATA-LOAD-030): every received copy (a read
// of a record path '/api/<collection>/<id>', an action response or
// error.details.latest through upsert) replaces the cached 'full' copy only
// when its version is not lower. A record held by a dirty form
// (holdRecord(readPath)) keeps the form's copy: a newer copy is withheld and
// marked changedRemotely (DATA-LIVE-025), except the form's own action
// response (upsert with { own: true }), withheld without a mark.
//   useRecord(cache, collection, id, shape) -> record | undefined
//   useQuery(cache, queryKey) -> { data, meta, status } (starts the read on mount)
//
// Query keys: an API path is read with GET of that path as given; 'myWork'
// is POST /api/work-items/queries/myWork with body {} (a query, so no
// Idempotency-Key). Record IDs are opaque strings, used exactly as given.

import { useEffect, useSyncExternalStore } from 'react';

const POST_QUERIES = Object.freeze({ myWork: '/api/work-items/queries/myWork' });
const IDLE_STATUS = Object.freeze({ state: 'loading', lastLoadedAtIso: null, lastFailure: null });
const SHAPES = ['summary', 'full'];

function failureOf(error) {
  return Object.freeze({
    code: error.code,
    status: error.status ?? 0,
    message: error.message,
    requestId: error.requestId ?? null,
    atIso: new Date().toISOString(),
  });
}

/**
 * @param {{ api: { get: Function, post: Function } }} options
 */
// @spec DATA-LOAD-001, DATA-LOAD-024, DATA-LOAD-028, DATA-LOAD-030, DATA-STATUS-024, DATA-STATUS-025, DATA-ID-017, DATA-DOMAIN-015, DATA-LIVE-025
export function createCache({ api, holds = [], storeEpoch = () => null }) {
  const records = new Map(); // `${shape}\u0000${collection}\u0000${id}` -> record
  const queries = new Map(); // queryKey -> { data, meta, hasData, status, view }
  const inflight = new Map(); // queryKey -> promise of a non-fresh read
  const mounted = new Map(); // queryKey -> number of mounted useQuery readers
  const held = new Set(); // record read paths held by a dirty form
  const marks = new Map(); // read path -> the newest withheld copy from elsewhere (changedRemotely)
  const withheld = new Map(); // read path -> the newest withheld copy, the form's own answers included
  const listeners = new Set();
  let dropped = false;

  const recordKey = (collection, id, shape) => `${shape}\u0000${collection}\u0000${id}`;
  const readPath = (collection, id) => `/api/${collection}/${id}`;
  const older = (a, b) => Number(a.version) < Number(b.version);
  /** A copy under an epoch other than the boot's; an unknown epoch on either side compares nothing. */
  const foreign = (epoch) => {
    const held = storeEpoch();
    return typeof epoch === 'string' && typeof held === 'string' && epoch !== held;
  };

  for (const { key, collection, record, mark, pending } of holds) {
    held.add(key);
    if (record) records.set(recordKey(collection, record.id, 'full'), record);
    if (mark) marks.set(key, mark);
    if (pending) withheld.set(key, pending);
  }

  /** A record read path's collection and id, or null for any other query key. */
  function recordPathOf(queryKey) {
    const match = /^\/api\/([a-z][a-z-]*)\/([^/?#]+)$/.exec(queryKey);
    return match ? { collection: match[1], id: match[2] } : null;
  }

  /**
   * The version gate for one received copy of a 'full' record; returns the
   * copy the cache holds afterwards. Withheld under a hold (marked unless it
   * is the form's own response), kept out when older than the cached copy.
   */
  function receive(collection, record, { own = false } = {}) {
    const key = recordKey(collection, record.id, 'full');
    const path = readPath(collection, record.id);
    const cached = records.get(key);
    if (cached && older(record, cached)) return cached;
    if (cached && held.has(path)) {
      if (older(cached, record)) {
        const pending = withheld.get(path);
        if (!pending || !older(record, pending)) withheld.set(path, record);
        const mark = marks.get(path);
        if (!own && (!mark || older(mark, record))) marks.set(path, record);
      }
      return cached;
    }
    records.set(key, record);
    marks.delete(path);
    withheld.delete(path);
    return record;
  }

  /** Show `record` as the loaded data of its read path's query, if one is loaded. */
  function showInQuery(path, record) {
    const entry = queries.get(path);
    if (entry && entry.data?.id === record.id && entry.data !== record) setQuery(path, { data: record });
    else emit();
  }

  function emit() {
    for (const listener of [...listeners]) listener();
  }

  function setQuery(queryKey, patch) {
    const entry = { ...(queries.get(queryKey) ?? { data: undefined, meta: undefined, status: IDLE_STATUS }), ...patch };
    entry.view = Object.freeze({ data: entry.data, meta: entry.meta, status: entry.status });
    queries.set(queryKey, entry);
    emit();
  }

  function send(queryKey, { background } = {}) {
    if (Object.hasOwn(POST_QUERIES, queryKey)) return api.post(POST_QUERIES[queryKey], {}, { background });
    return api.get(queryKey, { background });
  }

  async function read(queryKey, options) {
    const before = queries.get(queryKey)?.status ?? IDLE_STATUS;
    setQuery(queryKey, { status: Object.freeze({ ...before, state: 'loading', lastFailure: null }) });
    try {
      const body = await send(queryKey, options);
      if (!dropped && foreign(body?.meta?.storeEpoch)) {
        // Another epoch's answer stores nothing: the boot refreshes on the same response.
        setQuery(queryKey, { status: before });
      } else if (!dropped) {
        const path = recordPathOf(queryKey);
        const record = body?.data;
        const isOwnRecord = path && record && record.id === path.id && record.version !== undefined;
        setQuery(queryKey, {
          data: isOwnRecord ? receive(path.collection, record) : record,
          meta: body?.meta,
          status: Object.freeze({ state: 'loaded', lastLoadedAtIso: new Date().toISOString(), lastFailure: null }),
        });
      }
      return body;
    } catch (error) {
      // A failure is the query's own: the workspace loadStatus never changes here.
      if (!dropped) setQuery(queryKey, { status: Object.freeze({ state: 'failed', lastLoadedAtIso: before.lastLoadedAtIso, lastFailure: failureOf(error) }) });
      throw error;
    }
  }

  const cache = {
    /**
     * Store a copy of a record in its shape's entry, unless that entry holds a
     * higher version; a 'full' copy passes the hold too, and a loaded query of
     * the record's read path shows the copy kept. `own`: the answer to this
     * tab's own intent, never marked changedRemotely. `storeEpoch`: the
     * epoch the copy was answered under; another epoch's copy is not stored.
     */
    upsert(collection, record, shape = 'full', { own = false, storeEpoch: epoch } = {}) {
      if (!record || typeof record.id !== 'string' || foreign(epoch)) return;
      if (shape !== 'full') {
        const key = recordKey(collection, record.id, shape);
        const cached = records.get(key);
        if (cached && older(record, cached)) return;
        records.set(key, record);
        emit();
        return;
      }
      showInQuery(readPath(collection, record.id), receive(collection, record, { own }));
    },

    /** Hold a record (its read path) while a dirty form edits it. */
    holdRecord(key) {
      held.add(key);
    },

    /**
     * Release a held record: the newest copy withheld meanwhile replaces the
     * cached one (clearing the mark), and newer copies apply again.
     */
    releaseRecord(key) {
      if (!held.delete(key)) return;
      const pending = withheld.get(key);
      const path = recordPathOf(key);
      if (pending && path) showInQuery(key, receive(path.collection, pending));
    },

    /** The newest copy withheld from a held record, or null. */
    changedRemotely: (key) => marks.get(key) ?? null,

    /** The record read paths held now (Revalidating re-fetches them). */
    heldKeys: () => [...held],

    /** Every hold with its cached copy and mark, for the cache that replaces this one. */
    holdsState() {
      return [...held].map((key) => {
        const path = recordPathOf(key);
        const record = path ? records.get(recordKey(path.collection, path.id, 'full')) : undefined;
        return { key, collection: path?.collection, record, mark: marks.get(key), pending: withheld.get(key) };
      });
    },

    /** Remove every shape of a record. */
    evict(collection, id) {
      let removed = false;
      for (const shape of SHAPES) removed = records.delete(recordKey(collection, id, shape)) || removed;
      if (removed) emit();
    },

    /** The cached copy of a record in one shape, or undefined. */
    getRecord: (collection, id, shape = 'full') => records.get(recordKey(collection, id, shape)),

    /**
     * Read a query. Without `fresh`, a loaded entry answers from the cache and
     * a read already out is shared; `fresh` always sends and replaces the
     * entry only on success. `background` marks the request as a background refresh.
     */
    fetchQuery(queryKey, { fresh = false, background = false } = {}) {
      const entry = queries.get(queryKey);
      if (!fresh) {
        if (inflight.has(queryKey)) return inflight.get(queryKey);
        if (entry?.status.state === 'loaded') return Promise.resolve({ data: entry.data, meta: entry.meta });
      }
      const promise = read(queryKey, { background });
      if (!fresh) {
        inflight.set(queryKey, promise);
        const clear = () => inflight.get(queryKey) === promise && inflight.delete(queryKey);
        promise.then(clear, clear);
      }
      return promise;
    },

    queryStatus: (queryKey) => queries.get(queryKey)?.status ?? IDLE_STATUS,

    /** The query keys a mounted view reads (useQuery), for the re-fetches of Revalidating and Reload data. */
    mountedKeys: () => [...mounted.keys()],

    /** Count a mounted reader of `queryKey`; returns its release. */
    mount(queryKey) {
      mounted.set(queryKey, (mounted.get(queryKey) ?? 0) + 1);
      return () => {
        const left = (mounted.get(queryKey) ?? 1) - 1;
        if (left > 0) mounted.set(queryKey, left);
        else mounted.delete(queryKey);
      };
    },

    /** The cache is discarded: late answers no longer land in it. */
    drop() {
      dropped = true;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /** The frozen { data, meta, status } of a query, stable until it changes. */
    queryView(queryKey) {
      const entry = queries.get(queryKey);
      if (entry) return entry.view;
      return EMPTY_VIEW;
    },
  };
  return cache;
}

const EMPTY_VIEW = Object.freeze({ data: undefined, meta: undefined, status: IDLE_STATUS });

/** The cached record of one shape, re-rendering when it changes. */
// @spec DATA-LOAD-001
export function useRecord(cache, collection, id, shape = 'full') {
  return useSyncExternalStore(cache.subscribe, () => cache.getRecord(collection, id, shape));
}

/** A query's { data, meta, status }, re-rendering when it changes; the read starts on mount. */
// @spec DATA-LOAD-001, DATA-STATUS-024, UI-DS-FEED-011, UI-DS-FEED-012
export function useQuery(cache, queryKey) {
  useEffect(() => {
    const release = cache.mount(queryKey);
    cache.fetchQuery(queryKey).catch(() => {}); // the failure is in the query status
    return release;
  }, [cache, queryKey]);
  return useSyncExternalStore(cache.subscribe, () => cache.queryView(queryKey));
}
