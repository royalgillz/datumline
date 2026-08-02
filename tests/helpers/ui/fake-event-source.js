// Browser doubles for the client live-update stream (data-platform design,
// Live Updates: Stream behavior and One stream per browser; Client Data
// Layer). Client-only: nothing here starts a server.
//
//   createFakeEventSources()  an EventSource constructor double for one tab.
//                             Every instance is recorded with its URL; the
//                             test opens it, emits named SSE events (with the
//                             `id` a `change` event carries), drops it (the
//                             browser keeps retrying, readyState CONNECTING)
//                             or refuses it (the browser gives up, CLOSED).
//                             Like the real EventSource, a named event reaches
//                             only addEventListener(name) listeners, and
//                             `onmessage` sees only unnamed `message` events.
//   createLockRegistry()      a Web Locks double shared by several tabs:
//                             registry.managerFor(tab) is that tab's
//                             `navigator.locks` (request(name, [options],
//                             callback) and query()). A lock is exclusive,
//                             granted in request order, and held until the
//                             promise the callback returned settles, as in
//                             the Web Locks API.
//   createBroadcastHub()      the BroadcastChannel double of boot-fake-api.js,
//                             re-exported so the live tests take every double
//                             from one module.
//   liveBootOptions()         the options createBoot takes with the live
//                             doubles: fetch, BroadcastChannel, EventSource,
//                             locks and reload.
//   scriptLiveRoutes()        default answers for the routes the live client
//                             calls: GET /api/changes (no changes).
//   installLiveGlobals()      stubs the global EventSource and navigator.locks
//                             for tests that render the real App.
//
// Event payloads follow the data-platform design, Shared conventions, Live
// update events: change { storeEpoch, storeRev, changes: [{ collection, id,
// version, op }] } with SSE id "<storeEpoch>:<storeRev>", heartbeat
// { storeEpoch, storeRev, atIso }, session { reason }, system { state,
// appVersion, storeEpoch } and resync { storeEpoch, storeRev, reason }.
//
// Final location: tests/helpers/ui/fake-event-source.js (imports below are
// relative to that location).
//
// Test data only: every ID is fictional.

import { vi } from 'vitest';

import { createBroadcastHub, reply, STORE_EPOCH } from '../server/boot-fake-api.js';

export { createBroadcastHub };

// ---------------------------------------------------------------------------
// EventSource

const CONNECTING = 0;
const OPEN = 1;
const CLOSED = 2;

/**
 * An EventSource constructor double for one tab. `instances` holds every
 * EventSource the tab created, in order.
 */
export function createFakeEventSources() {
  const instances = [];

  class FakeEventSource {
    static CONNECTING = CONNECTING;
    static OPEN = OPEN;
    static CLOSED = CLOSED;

    constructor(url, init = {}) {
      this.url = String(url);
      this.withCredentials = Boolean(init.withCredentials);
      this.readyState = CONNECTING;
      this.onopen = null;
      this.onmessage = null;
      this.onerror = null;
      this.closed = false;
      this.listeners = new Map();
      instances.push(this);
    }

    addEventListener(type, listener) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(listener);
    }

    removeEventListener(type, listener) {
      this.listeners.get(type)?.delete(listener);
    }

    close() {
      this.readyState = CLOSED;
      this.closed = true;
    }

    dispatch(type, event) {
      if (this.closed) return;
      const handler = { open: this.onopen, error: this.onerror, message: this.onmessage }[type];
      if (typeof handler === 'function') handler.call(this, event);
      for (const listener of [...(this.listeners.get(type) ?? [])]) listener.call(this, event);
    }

    // Test controls -------------------------------------------------------

    /** The connection opens (the server flushed its headers). */
    open() {
      this.readyState = OPEN;
      this.dispatch('open', { type: 'open' });
    }

    /** The server writes one event: `type` is the SSE event name, `id` the SSE id line. */
    emit(type, payload, { id = '' } = {}) {
      this.dispatch(type, { type, data: JSON.stringify(payload), lastEventId: id, origin: 'http://localhost:5174' });
    }

    /** The connection drops; the browser keeps retrying on its own (readyState CONNECTING). */
    drop() {
      this.readyState = CONNECTING;
      this.dispatch('error', { type: 'error' });
    }

    /** The browser gives up on the stream (for example an HTTP error status): readyState CLOSED. */
    refuse() {
      this.readyState = CLOSED;
      this.dispatch('error', { type: 'error' });
    }
  }

  return {
    EventSource: FakeEventSource,
    instances,
    /** The most recently created EventSource, or undefined. */
    latest: () => instances[instances.length - 1],
    /** EventSources not closed by the client. */
    live: () => instances.filter((source) => !source.closed),
  };
}

/** The `expectedUserId` query parameter and pathname of an EventSource URL. */
export function eventSourceTarget(source) {
  const url = new URL(source.url, 'http://localhost:5174');
  return { path: url.pathname, query: url.searchParams };
}

// ---------------------------------------------------------------------------
// Event payloads

/** A `change` event payload and its SSE id. `changes` are refs { collection, id, version, op }. */
export function changeEvent(storeRev, changes, storeEpoch = STORE_EPOCH) {
  return { payload: { storeEpoch, storeRev, changes }, id: `${storeEpoch}:${storeRev}` };
}

/** A `heartbeat` event payload. */
export function heartbeatEvent(atIso, { storeRev = 42, storeEpoch = STORE_EPOCH } = {}) {
  return { storeEpoch, storeRev, atIso };
}

/** A `system` event payload. */
export function systemEvent(state, appVersion, storeEpoch = STORE_EPOCH) {
  return { state, appVersion, storeEpoch };
}

/** A `resync` event payload. */
export function resyncEvent(reason, { storeRev = 42, storeEpoch = STORE_EPOCH } = {}) {
  return { storeEpoch, storeRev, reason };
}

// ---------------------------------------------------------------------------
// Web Locks

function abortError() {
  return new DOMException('The lock request was aborted.', 'AbortError');
}

/**
 * A Web Locks double shared by several tabs. Exclusive locks only (the live
 * client asks for nothing else).
 */
export function createLockRegistry() {
  const held = new Map(); // name -> { tab, release }
  const queues = new Map(); // name -> [{ tab, callback, settle }]
  const requests = [];

  function grant(name) {
    if (held.has(name)) return;
    const queue = queues.get(name) ?? [];
    const next = queue.shift();
    if (!next) return;
    const entry = { tab: next.tab };
    held.set(name, entry);
    Promise.resolve()
      .then(() => next.callback({ name, mode: 'exclusive' }))
      .then(
        (value) => {
          held.delete(name);
          next.settle.resolve(value);
          grant(name);
        },
        (error) => {
          held.delete(name);
          next.settle.reject(error);
          grant(name);
        },
      );
  }

  function managerFor(tab) {
    return {
      request(name, optionsOrCallback, maybeCallback) {
        const options = typeof optionsOrCallback === 'function' ? {} : (optionsOrCallback ?? {});
        const callback = typeof optionsOrCallback === 'function' ? optionsOrCallback : maybeCallback;
        const lockName = String(name);
        requests.push({ tab, name: lockName, options });
        if (options.signal?.aborted) return Promise.reject(abortError());
        if (options.ifAvailable && held.has(lockName)) return Promise.resolve().then(() => callback(null));
        return new Promise((resolve, reject) => {
          const item = { tab, callback, settle: { resolve, reject } };
          if (!queues.has(lockName)) queues.set(lockName, []);
          queues.get(lockName).push(item);
          options.signal?.addEventListener(
            'abort',
            () => {
              const queue = queues.get(lockName) ?? [];
              const index = queue.indexOf(item);
              if (index >= 0) {
                queue.splice(index, 1);
                reject(abortError());
              }
            },
            { once: true },
          );
          grant(lockName);
        });
      },
      async query() {
        return {
          held: [...held].map(([name, entry]) => ({ name, mode: 'exclusive', clientId: entry.tab })),
          pending: [...queues].flatMap(([name, queue]) => queue.map((item) => ({ name, mode: 'exclusive', clientId: item.tab }))),
        };
      },
    };
  }

  return {
    managerFor,
    /** Every lock request any tab made: `{ tab, name, options }`. */
    requests,
    /** The tab holding `name`, or null. */
    holderOf: (name) => held.get(name)?.tab ?? null,
    /** Tabs waiting for `name`, in request order. */
    waitingFor: (name) => (queues.get(name) ?? []).map((item) => item.tab),
  };
}

/** The Web Locks name of a user's live stream (DATA-LIVE-029). */
export function sseLockName(userId) {
  return `groundline:sse:${userId}`;
}

/** The BroadcastChannel name the leader rebroadcasts a user's events on (DATA-LIVE-031). */
export function eventsChannelName(userId) {
  return `groundline:events:${userId}`;
}

// ---------------------------------------------------------------------------
// Wiring

/**
 * The options createBoot takes with the live doubles. `locks` is a tab's
 * lock manager, or undefined for a browser without the Web Locks API.
 */
export function liveBootOptions({ fake, hub = createBroadcastHub(), sources = createFakeEventSources(), locks, reload = vi.fn() }) {
  return { fetch: fake.fetch, BroadcastChannel: hub.BroadcastChannel, EventSource: sources.EventSource, locks, reload };
}

/** Default answers for the routes the live client reads: GET /api/changes with no changes. */
export function scriptLiveRoutes(fake, { storeRev = 42, storeEpoch = STORE_EPOCH } = {}) {
  return fake.on('GET', '/api/changes', reply(200, { data: { storeEpoch, storeRev, changes: [] } }));
}

/**
 * Stub the global EventSource and navigator.locks for a test that renders
 * the real App (which reads both from the page). `locks` undefined removes
 * navigator.locks, as in a browser without the Web Locks API. Undo with
 * vi.unstubAllGlobals() and the returned restore().
 */
export function installLiveGlobals({ sources = createFakeEventSources(), locks } = {}) {
  vi.stubGlobal('EventSource', sources.EventSource);
  const previous = Object.getOwnPropertyDescriptor(window.navigator, 'locks');
  Object.defineProperty(window.navigator, 'locks', { configurable: true, get: () => locks });
  return {
    sources,
    restore() {
      if (previous) Object.defineProperty(window.navigator, 'locks', previous);
      else delete window.navigator.locks;
    },
  };
}
