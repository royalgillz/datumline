// Client-side test doubles for the client data layer's boot lifecycle
// (data-platform design, Client Data Layer; shell-and-navigation design, Boot
// and Session States). It lives in tests/helpers/server/ with the other
// helpers but is client-only: nothing here starts a server.
//
//   createFakeApi()        a scripted fetch double keyed by method and path. It
//                          records every request with its headers, body, abort
//                          signal and time, and answers with a status and body,
//                          hangs until aborted, stalls the body until aborted,
//                          fails at the network level, or waits for the test to
//                          release a reply.
//   createBroadcastHub()   a BroadcastChannel double shared by several "tabs".
//   bootOptions()          the dependencies createBoot takes (fetch,
//                          BroadcastChannel, reload).
//   trackSnapshots()       every snapshot a boot publishes, in order.
//   flush(), track()       promise settling under vi.useFakeTimers.
//   AUTH_ME_QAS, AUTH_ME_QA_LEAD, BRANDING, BOOTSTRAP and the error bodies:
//                          fixtures in the shapes the IAM, MDATA and DATA
//                          designs give for GET /api/auth/me, GET
//                          /api/public/branding and GET /api/bootstrap.
//
// Module names of the client data layer (createBoot, useBoot, createApiClient,
// ApiError) follow forLater F3; bootOptions() is the one place that maps the
// doubles onto createBoot's option names.
//
// Test data only: every name, email and ID is fictional.

import { vi } from 'vitest';

import { capabilitiesFor } from '../../../src/domain/capabilities.js';

// ---------------------------------------------------------------------------
// Time

/** The instant every boot test starts at (vi.setSystemTime). */
export const START_ISO = '2026-10-08T16:00:00.000Z';

/** Milliseconds between START_ISO and an ISO instant. */
export function msSinceStart(iso) {
  return Date.parse(iso) - Date.parse(START_ISO);
}

/** Install fake timers with the system time at START_ISO. */
export function useBootClock() {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(START_ISO));
}

/**
 * Let every pending promise reaction run without moving the fake clock.
 * advanceTimersByTimeAsync(0) yields to the real event loop between rounds.
 */
export async function flush(rounds = 10) {
  for (let i = 0; i < rounds; i += 1) {
    await vi.advanceTimersByTimeAsync(0);
  }
}

/** Move the fake clock by `ms`, running timers and promise reactions on the way. */
export async function advance(ms) {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
}

/**
 * Observe a promise without leaving a rejection unhandled:
 * `{ status: 'pending' | 'fulfilled' | 'rejected', value, reason }`.
 */
export function track(promise) {
  const outcome = { status: 'pending', value: undefined, reason: undefined };
  Promise.resolve(promise).then(
    (value) => {
      outcome.status = 'fulfilled';
      outcome.value = value;
    },
    (reason) => {
      outcome.status = 'rejected';
      outcome.reason = reason;
    },
  );
  return outcome;
}

// ---------------------------------------------------------------------------
// Fixtures

const ULID_HEAD = '01JA4M3Z8K';

/** A USR- ID whose 26-character ULID ends in `n`. */
export function userId(n) {
  return `USR-${ULID_HEAD}${String(n).padStart(16, '0')}`;
}

export const QAS_ID = userId(1);
export const QA_LEAD_ID = userId(2);

export const SESSION_INFO = Object.freeze({
  provider: 'local',
  absoluteExpiresAtIso: '2026-10-09T04:00:00.000Z',
  idleTimeoutMinutes: null,
  idleExpiresAtIso: null,
});

/** GET /api/auth/me (and POST /api/auth/login) body for the test QAS. */
export const AUTH_ME_QAS = Object.freeze({
  data: {
    user: {
      id: QAS_ID,
      name: 'Test QAS',
      email: 'qas@test.local',
      role: 'qas',
      programCodes: ['HAVEN'],
      capabilities: [...capabilitiesFor('qas')],
    },
    session: { ...SESSION_INFO },
  },
});

/** The same body for a second test account, the QA Lead. */
export const AUTH_ME_QA_LEAD = Object.freeze({
  data: {
    user: {
      id: QA_LEAD_ID,
      name: 'Test QA Lead',
      email: 'qa.lead@test.local',
      role: 'qa_lead',
      programCodes: ['HAVEN'],
      capabilities: [...capabilitiesFor('qa_lead')],
    },
    session: { ...SESSION_INFO },
  },
});

/** MDATA's public branding: { organizationName, endorsementLine, supportContact }. */
export const BRANDING = Object.freeze({
  organizationName: 'CARE NETWORK',
  endorsementLine: 'CARE NETWORK · CALL QUALITY',
  supportContact: 'help@example.test',
});

/**
 * The GET /api/public/branding response body. The MDATA design gives the
 * payload but not whether it is wrapped in `data`; the tests use the read
 * envelope of DATA's Endpoint style, kept here so one line changes if MDATA
 * settles on a bare body.
 */
export const BRANDING_RESPONSE = Object.freeze({ data: BRANDING });

/** The organization settings the BOOTSTRAP fixture carries (deliberately different from BRANDING). */
export const BOOTSTRAP_ORGANIZATION = Object.freeze({
  name: 'CARE NETWORK Pilot',
  endorsementLine: 'CARE NETWORK PILOT · CALL QUALITY',
  supportContact: 'qa-help@example.test',
  timezone: 'America/New_York',
});

/** The held branding a successful BOOTSTRAP produces. */
export const BOOTSTRAP_BRANDING = Object.freeze({
  organizationName: BOOTSTRAP_ORGANIZATION.name,
  endorsementLine: BOOTSTRAP_ORGANIZATION.endorsementLine,
  supportContact: BOOTSTRAP_ORGANIZATION.supportContact,
});

export const STORE_EPOCH = '01JA4M3Z8KEPOCH00000000000';

/**
 * GET /api/bootstrap response body (forLater F4 shape): the caller profile,
 * reference data in scope, settings with settings.organization and
 * settings.evaluation, SLA calendars, breach categories, appVersion,
 * schemaVersion, storeEpoch, storeRev and storeOrigin, in DATA's read envelope.
 */
export const BOOTSTRAP = Object.freeze({
  data: {
    user: {
      id: QAS_ID,
      name: 'Test QAS',
      email: 'qas@test.local',
      role: 'qas',
      programCodes: ['HAVEN'],
      capabilities: [...capabilitiesFor('qas')],
    },
    programs: [
      {
        id: 'HAVEN',
        code: 'HAVEN',
        name: 'Haven',
        status: 'active',
        timezone: 'America/New_York',
        encounterTypes: ['Inbound call', 'Outbound call'],
        returnReasons: [],
      },
    ],
    rubrics: [],
    flags: [],
    careNavigators: [],
    users: [{ id: QAS_ID, name: 'Test QAS', role: 'qas', status: 'active', programCodes: ['HAVEN'] }],
    settings: {
      organization: { ...BOOTSTRAP_ORGANIZATION },
      evaluation: { minEncounterDate: '2026-01-01' },
    },
    programCalendars: [],
    breachCategories: [],
    appVersion: '2.0.0',
    schemaVersion: 1,
    storeEpoch: STORE_EPOCH,
    storeRev: 42,
    storeOrigin: { kind: 'seed', anchorIso: '2026-10-08T16:00:00.000Z' },
  },
  meta: { storeEpoch: STORE_EPOCH, storeRev: 42 },
});

/** A deep copy of BOOTSTRAP with `edit(copy)` applied. */
export function bootstrapWith(edit) {
  const copy = structuredClone(BOOTSTRAP);
  edit(copy);
  return copy;
}

/** The DATA error envelope. */
export function errorBody(code, message, details = {}) {
  return {
    error: {
      code,
      message,
      fields: {},
      details: { requestId: `req-${code.toLowerCase().replace(/_/g, '-')}`, ...details },
    },
  };
}

export const UNAVAILABLE_MESSAGE = 'The data store could not be loaded. Ask an Administrator to check the server.';

// ---------------------------------------------------------------------------
// Responders

/** Answer with `status` and a JSON body (no body when `body` is undefined or null). */
export function reply(status, body, { headers = {}, statusText } = {}) {
  return { kind: 'reply', status, body, headers, statusText };
}

/** Answer with the error envelope. */
export function replyError(status, code, message, details = {}, options = {}) {
  return reply(status, errorBody(code, message, details), options);
}

/** Never answer; the request rejects with an AbortError once its signal aborts. */
export function hang() {
  return { kind: 'hang' };
}

/** Answer the status line and headers, then never deliver the body until the signal aborts. */
export function stallBody(status = 200, { headers = {} } = {}) {
  return { kind: 'stall', status, headers };
}

/** Fail at the network level (fetch rejects with a TypeError). */
export function networkError() {
  return { kind: 'network' };
}

/** Wait until the test calls `release(responder)`, then answer with that responder. */
export function deferred() {
  let release;
  const promise = new Promise((resolve) => {
    release = resolve;
  });
  return { kind: 'deferred', promise, release: (responder) => release(responder) };
}

const STATUS_TEXT = {
  200: 'OK',
  201: 'Created',
  204: 'No Content',
  401: 'Unauthorized',
  404: 'Not Found',
  409: 'Conflict',
  422: 'Unprocessable Entity',
  500: 'Internal Server Error',
  503: 'Service Unavailable',
};

function abortError() {
  return new DOMException('The operation was aborted.', 'AbortError');
}

function untilAborted(signal) {
  return new Promise((_, reject) => {
    if (!signal) return;
    if (signal.aborted) {
      reject(abortError());
      return;
    }
    signal.addEventListener('abort', () => reject(abortError()), { once: true });
  });
}

function normalizeHeaders(source) {
  const out = {};
  if (!source) return out;
  if (Array.isArray(source)) {
    for (const [k, v] of source) out[String(k).toLowerCase()] = String(v);
    return out;
  }
  if (typeof source.forEach === 'function' && typeof source.get === 'function') {
    source.forEach((v, k) => {
      out[String(k).toLowerCase()] = String(v);
    });
    return out;
  }
  for (const [k, v] of Object.entries(source)) out[k.toLowerCase()] = String(v);
  return out;
}

function makeHeaders(map) {
  return {
    get: (name) => map.get(String(name).toLowerCase()) ?? null,
    has: (name) => map.has(String(name).toLowerCase()),
    forEach: (fn) => map.forEach((v, k) => fn(v, k)),
    entries: () => map.entries(),
    [Symbol.iterator]: () => map.entries(),
  };
}

function makeResponse({ status, body, headers = {}, statusText, stall = false, url, signal }) {
  const hasBody = body !== undefined && body !== null;
  const text = hasBody ? JSON.stringify(body) : '';
  const map = new Map();
  if (hasBody || stall) map.set('content-type', 'application/json; charset=utf-8');
  const requestId = hasBody && body.error?.details?.requestId;
  if (requestId) map.set('x-request-id', requestId);
  for (const [k, v] of Object.entries(headers)) map.set(k.toLowerCase(), String(v));
  let used = false;
  const read = () => {
    used = true;
    return stall ? untilAborted(signal).then(() => '') : Promise.resolve(text);
  };
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: statusText ?? STATUS_TEXT[status] ?? '',
    url,
    redirected: false,
    type: 'basic',
    body: null,
    get bodyUsed() {
      return used;
    },
    headers: makeHeaders(map),
    text: () => read(),
    json: () => read().then((t) => JSON.parse(t)),
    clone: () => makeResponse({ status, body, headers, statusText, stall, url, signal }),
  };
}

/**
 * A scripted fetch double. Routes are keyed by `METHOD /path` (the pathname,
 * without origin or query). `on(method, path, ...responders)` replaces the
 * script for that route: each request takes the next responder and the last
 * one repeats. A responder may also be a function `(request) => responder`.
 * Unscripted requests take `unmatched` (default: hang).
 */
export function createFakeApi({ unmatched = hang() } = {}) {
  const routes = new Map();
  const requests = [];

  function on(method, path, ...responders) {
    routes.set(`${method.toUpperCase()} ${path}`, [...responders]);
    return fake;
  }

  function next(key) {
    const queue = routes.get(key);
    if (!queue || queue.length === 0) return unmatched;
    return queue.length > 1 ? queue.shift() : queue[0];
  }

  async function answer(responder, request) {
    let current = typeof responder === 'function' ? responder(request) : responder;
    const { signal } = request;
    while (current.kind === 'deferred') {
      const released = await Promise.race([current.promise, untilAborted(signal)]);
      current = typeof released === 'function' ? released(request) : released;
    }
    if (signal?.aborted) throw abortError();
    switch (current.kind) {
      case 'hang':
        return untilAborted(signal).then(() => {
          throw abortError();
        });
      case 'network':
        throw new TypeError('Failed to fetch');
      case 'stall':
        return makeResponse({ status: current.status, headers: current.headers, stall: true, url: request.url, signal });
      case 'reply':
        return makeResponse({ ...current, url: request.url, signal });
      default:
        throw new Error(`Unknown responder kind ${current.kind}`);
    }
  }

  function fetchImpl(input, init = {}) {
    const isRequest = input !== null && typeof input === 'object' && 'url' in input;
    const rawUrl = isRequest ? input.url : String(input);
    const url = new URL(rawUrl, 'http://localhost:5174');
    const method = String(init.method ?? (isRequest ? input.method : 'GET') ?? 'GET').toUpperCase();
    const headers = { ...normalizeHeaders(isRequest ? input.headers : null), ...normalizeHeaders(init.headers) };
    let body = init.body;
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch {
        // keep the raw text
      }
    }
    const request = {
      method,
      path: url.pathname,
      query: url.search,
      url: url.href,
      headers,
      body,
      signal: init.signal ?? (isRequest ? input.signal : undefined),
      atIso: new Date().toISOString(),
    };
    requests.push(request);
    if (request.signal?.aborted) return Promise.reject(abortError());
    return Promise.resolve().then(() => answer(next(`${method} ${url.pathname}`), request));
  }

  const fake = {
    fetch: vi.fn(fetchImpl),
    on,
    requests,
    /** Every recorded request to `METHOD path`. */
    requestsTo: (method, path) => requests.filter((r) => r.method === method.toUpperCase() && r.path === path),
    /** `METHOD /path` of every recorded request, in order. */
    paths: () => requests.map((r) => `${r.method} ${r.path}`),
  };
  return fake;
}

/** The My Work query every first boot waits on from build slice 3 (UI-NAV-WORKQ-001, DATA-LOAD-003). */
export const MY_WORK_PATH = '/api/work-items/queries/myWork';

/** An empty My Work answer (work-queues design, Work item read model). */
export const EMPTY_MY_WORK_RESPONSE = Object.freeze({
  data: Object.freeze({ items: Object.freeze([]) }),
  meta: Object.freeze({ storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null }),
});

/**
 * Script the routes of a signed-in QAS whose session, branding, bootstrap and
 * first-boot My Work query all succeed. A test scripts MY_WORK_PATH again
 * after this call to answer it otherwise (on() replaces a route's script).
 */
export function scriptSignedInQas(fake, { bootstrap = reply(200, BOOTSTRAP), branding = reply(200, BRANDING_RESPONSE) } = {}) {
  return fake
    .on('GET', '/api/auth/me', reply(200, AUTH_ME_QAS))
    .on('GET', '/api/public/branding', branding)
    .on('GET', '/api/bootstrap', bootstrap)
    .on('POST', MY_WORK_PATH, reply(200, EMPTY_MY_WORK_RESPONSE));
}

/** Script the routes of a browser with no session: auth/me answers 401 missing. */
export function scriptSignedOut(fake, { branding = reply(200, BRANDING_RESPONSE) } = {}) {
  return fake
    .on('GET', '/api/auth/me', replyError(401, 'UNAUTHENTICATED', 'Sign in to continue.', { reason: 'missing' }))
    .on('GET', '/api/public/branding', branding);
}

/** The X-Groundline-Expected-User header a recorded request carried, or undefined. */
export function expectedUserOf(request) {
  return request.headers['x-groundline-expected-user'];
}

// ---------------------------------------------------------------------------
// BroadcastChannel

/**
 * A BroadcastChannel double shared by every "tab" built on the same hub.
 * Like the real channel, a message reaches every other open channel of the
 * same name asynchronously and never the posting channel itself.
 */
export function createBroadcastHub() {
  const open = new Set();
  const posted = [];

  class FakeBroadcastChannel {
    constructor(name) {
      this.name = String(name);
      this.onmessage = null;
      this.closed = false;
      this.listeners = new Set();
      open.add(this);
    }

    postMessage(data) {
      if (this.closed) throw new DOMException('BroadcastChannel is closed.', 'InvalidStateError');
      posted.push({ name: this.name, data });
      for (const other of open) {
        if (other !== this && other.name === this.name) {
          Promise.resolve().then(() => other.deliver(data));
        }
      }
    }

    addEventListener(type, listener) {
      if (type === 'message') this.listeners.add(listener);
    }

    removeEventListener(type, listener) {
      if (type === 'message') this.listeners.delete(listener);
    }

    close() {
      this.closed = true;
      open.delete(this);
    }

    deliver(data) {
      if (this.closed) return;
      const event = { type: 'message', data };
      if (typeof this.onmessage === 'function') this.onmessage(event);
      for (const listener of this.listeners) listener(event);
    }
  }

  return {
    BroadcastChannel: FakeBroadcastChannel,
    /** Every message posted on any channel: `{ name, data }`. */
    posted,
    /** Open channels with this name. */
    openChannels: (name) => [...open].filter((c) => c.name === name),
  };
}

// ---------------------------------------------------------------------------
// Boot wiring

/** The options createBoot takes: the fetch double, the BroadcastChannel double and a reload spy. */
export function bootOptions({ fake, hub = createBroadcastHub(), reload = vi.fn() }) {
  return { fetch: fake.fetch, BroadcastChannel: hub.BroadcastChannel, reload };
}

/** Record every distinct snapshot a boot publishes, starting with the current one. */
export function trackSnapshots(boot) {
  const snapshots = [boot.getSnapshot()];
  const stop = boot.subscribe(() => {
    const snapshot = boot.getSnapshot();
    if (snapshot !== snapshots[snapshots.length - 1]) snapshots.push(snapshot);
  });
  return {
    snapshots,
    /** The sequence of `state` values with consecutive repeats removed. */
    states: () => snapshots.map((s) => s.state).filter((state, i, all) => i === 0 || state !== all[i - 1]),
    stop,
  };
}
