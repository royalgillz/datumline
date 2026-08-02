// Unit tests for the background marker header, X-Groundline-Background: 1
// (sub-slice 3b, area B1): the client sends it on background refreshes and on
// GET /api/auth/me checks, and on nothing else, so only the user's own
// requests keep a session's activity time moving.
//
// Staged under tests/_pending/unit/data/; the 3b pre-flight moves it unchanged
// to tests/unit/data/, so the imports below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/identity-access/identity-access-design.md (Inactivity Timeout:
// "A request is interactive unless the client marks it X-Groundline-Background:
// 1 (background refreshes, /api/auth/me checks) or it is the live-update
// stream") and the plan notes of area B1 ("src/data/api.js sends
// X-Groundline-Background on background reads and auth/me checks").
//
// Module contract under test:
//   createApiClient({ fetch }).get(path, { background }) marks a read as
//     background when `background` is true, and marks every GET /api/auth/me
//     on its own; post(...) is never marked;
//   createBoot(...).start() sends its session check through that client;
//   createCache({ api, status }).fetchQuery(queryKey, { fresh, background })
//     passes `background` on to api.get (the boot's get forwards its options).
//
// Vitest project 'ui' (jsdom), fake timers. Test data only: every ID is fictional.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createApiClient } from '../../../src/data/api.js';
import { createBoot } from '../../../src/data/boot.js';
import { createCache } from '../../../src/data/cache.js';
import { createStatusStore } from '../../../src/data/status.js';
import {
  AUTH_ME_QAS,
  bootOptions,
  createFakeApi,
  flush,
  reply,
  scriptSignedInQas,
  STORE_EPOCH,
  track,
  useBootClock,
} from '../../helpers/server/boot-fake-api.js';

const HEADER = 'x-groundline-background';
const LIST_KEY = '/api/evaluations?status=draft';
const LIST_BODY = Object.freeze({ data: [], meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null } });
const MY_WORK_BODY = Object.freeze({ data: { items: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } });
const NOTIF_ID = 'NOTIF-01JA4M3Z8K0000000000000001';

let fake;
let boot;

function backgroundOf(request) {
  return request.headers[HEADER];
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

describe('the api client', () => {
  // @spec IAM-IDLE-004
  it('marks every GET /api/auth/me check as background', async () => {
    fake.on('GET', '/api/auth/me', reply(200, AUTH_ME_QAS));
    const api = createApiClient({ fetch: fake.fetch });
    track(api.get('/api/auth/me'));
    await flush();
    expect(backgroundOf(fake.requestsTo('GET', '/api/auth/me')[0])).toBe('1');
  });

  // @spec IAM-IDLE-004
  it('marks a read as background only when the caller says it is a background refresh', async () => {
    fake.on('GET', '/api/evaluations', reply(200, LIST_BODY));
    const api = createApiClient({ fetch: fake.fetch });
    track(api.get(LIST_KEY, { background: true }));
    track(api.get(LIST_KEY));
    await flush();

    const [background, interactive] = fake.requestsTo('GET', '/api/evaluations');
    expect(backgroundOf(background)).toBe('1');
    expect(backgroundOf(interactive)).toBeUndefined();
  });

  // @spec IAM-IDLE-004
  it('never marks a create or action request, which is always the user\'s own', async () => {
    const path = `/api/notifications/${NOTIF_ID}/actions/markRead`;
    fake.on('POST', path, reply(200, { data: { id: NOTIF_ID, version: 3 }, effects: { created: [], changed: [] }, meta: {} }));
    const api = createApiClient({ fetch: fake.fetch });
    track(api.post(path, { baseVersion: 2 }, { idempotencyKey: '9f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f' }));
    await flush();
    expect(backgroundOf(fake.requestsTo('POST', path)[0])).toBeUndefined();
  });
});

describe('the boot', () => {
  // @spec IAM-IDLE-004
  it('sends its session check on page load as a background GET /api/auth/me', async () => {
    scriptSignedInQas(fake);
    fake.on('POST', '/api/work-items/queries/myWork', reply(200, MY_WORK_BODY));
    boot = createBoot(bootOptions({ fake }));
    track(boot.start());
    await flush();

    const checks = fake.requestsTo('GET', '/api/auth/me');
    expect(checks.length).toBeGreaterThan(0);
    for (const check of checks) expect(backgroundOf(check)).toBe('1');
  });
});

describe('the cache', () => {
  // @spec IAM-IDLE-004
  it('marks a background refresh of a cached query, and not a read the user asked for', async () => {
    fake.on('GET', '/api/evaluations', reply(200, LIST_BODY));
    const cache = createCache({ api: createApiClient({ fetch: fake.fetch }), status: createStatusStore() });
    track(cache.fetchQuery(LIST_KEY));
    await flush();
    track(cache.fetchQuery(LIST_KEY, { fresh: true, background: true }));
    await flush();
    track(cache.fetchQuery(LIST_KEY, { fresh: true }));
    await flush();

    expect(fake.requestsTo('GET', '/api/evaluations').map(backgroundOf)).toEqual([undefined, '1', undefined]);
  });

  // @spec IAM-IDLE-004
  it('marks a background refresh sent through a Ready boot', async () => {
    scriptSignedInQas(fake);
    fake.on('POST', '/api/work-items/queries/myWork', reply(200, MY_WORK_BODY)).on('GET', '/api/evaluations', reply(200, LIST_BODY));
    boot = createBoot(bootOptions({ fake }));
    track(boot.start());
    await flush();
    expect(boot.getSnapshot().state).toBe('ready');

    const cache = createCache({ api: boot, status: createStatusStore() });
    track(cache.fetchQuery(LIST_KEY, { fresh: true, background: true }));
    await flush();
    expect(fake.requestsTo('GET', '/api/evaluations').map(backgroundOf)).toEqual(['1']);
  });
});
