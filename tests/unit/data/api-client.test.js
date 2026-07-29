// Unit tests for the client data layer's API client, src/data/api.js
// (data-platform design: Client Data Layer, Boot and load lifecycle rules;
// Shared conventions, Error envelope; identity-access design, Expected-user
// header).
//
// Module contract under test (names per forLater F3):
//   createApiClient({ fetch }) -> { get(path), post(path, body, { idempotencyKey }), setExpectedUser(userId | null) }
//   ApiError: an Error with code, status, message, fields, details and requestId
//   (details.requestId); a fetch that times out or whose body stalls rejects
//   with an ApiError whose code is 'REQUEST_TIMEOUT'.
//
// Expected behavior:
//   - once a user is known, every request except GET /api/events carries
//     X-Groundline-Expected-User: <USR id> (IAM-CLIENT-004);
//   - reads abort through AbortController at 15000 ms and creates and actions
//     at 30000 ms (DATA-LOAD-025);
//   - a response whose body stalls past the timeout becomes an ApiError with a
//     displayable message (DATA-LOAD-026);
//   - the error's code comes from error.code in the envelope, never from the
//     message or the HTTP status text (DATA-ERR-003).
//
// Vitest project 'ui' (jsdom), fake timers. Test data only.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError, createApiClient } from '../../../src/data/api.js';
import {
  advance,
  createFakeApi,
  expectedUserOf,
  flush,
  hang,
  QAS_ID,
  reply,
  replyError,
  stallBody,
  track,
  useBootClock,
  userId,
} from '../../helpers/server/boot-fake-api.js';

const LIST_BODY = { data: [{ id: 'HAVEN', code: 'HAVEN', name: 'Haven' }], meta: { storeEpoch: 'E1', storeRev: 7, nextCursor: null } };
const IDEMPOTENCY_KEY = '3b241101-e2bb-4255-8caf-4136c566a962';

let fake;
let api;

beforeEach(() => {
  useBootClock();
  fake = createFakeApi();
  api = createApiClient({ fetch: fake.fetch });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('expected-user header', () => {
  // @spec IAM-CLIENT-004
  it('sends no X-Groundline-Expected-User before the user is known', async () => {
    fake.on('GET', '/api/programs', reply(200, LIST_BODY));
    await api.get('/api/programs');
    expect(fake.requestsTo('GET', '/api/programs')).toHaveLength(1);
    expect(expectedUserOf(fake.requests[0])).toBeUndefined();
  });

  // @spec IAM-CLIENT-004
  it('sends X-Groundline-Expected-User: <USR id> on reads, creates and actions once the user is known', async () => {
    fake
      .on('GET', '/api/programs', reply(200, LIST_BODY))
      .on('GET', '/api/health', reply(200, { status: 'ok', appVersion: '2.0.0', reason: null }))
      .on('POST', '/api/evaluations', reply(201, { data: { id: 'EV-1001' }, effects: { created: [], changed: [] }, meta: {} }))
      .on('POST', '/api/evaluations/EV-1001/actions/submit', reply(200, { data: { id: 'EV-1001' }, effects: { created: [], changed: [] }, meta: {} }))
      .on('POST', '/api/auth/logout', reply(204));
    api.setExpectedUser(QAS_ID);

    await api.get('/api/programs');
    await api.get('/api/health');
    await api.post('/api/evaluations', { programCode: 'HAVEN' }, { idempotencyKey: IDEMPOTENCY_KEY });
    await api.post('/api/evaluations/EV-1001/actions/submit', { baseVersion: 1 }, { idempotencyKey: IDEMPOTENCY_KEY });
    await api.post('/api/auth/logout', {});

    expect(fake.paths()).toEqual([
      'GET /api/programs',
      'GET /api/health',
      'POST /api/evaluations',
      'POST /api/evaluations/EV-1001/actions/submit',
      'POST /api/auth/logout',
    ]);
    for (const request of fake.requests) expect(expectedUserOf(request)).toBe(QAS_ID);
  });

  // @spec IAM-CLIENT-004
  it('leaves the header off GET /api/events while sending it on GET /api/changes', async () => {
    fake.on('GET', '/api/events', hang()).on('GET', '/api/changes', reply(200, { data: { storeEpoch: 'E1', storeRev: 7, changes: [] } }));
    api.setExpectedUser(QAS_ID);

    track(api.get('/api/events'));
    await api.get('/api/changes?epoch=E1&sinceRev=7');
    await flush();

    const [events] = fake.requestsTo('GET', '/api/events');
    const [changes] = fake.requestsTo('GET', '/api/changes');
    expect(expectedUserOf(events)).toBeUndefined();
    expect(expectedUserOf(changes)).toBe(QAS_ID);
  });

  // @spec IAM-CLIENT-004
  it('sends the newly known user after setExpectedUser changes it, and none after it is cleared', async () => {
    fake.on('GET', '/api/programs', reply(200, LIST_BODY));
    const other = userId(9);

    api.setExpectedUser(QAS_ID);
    await api.get('/api/programs');
    api.setExpectedUser(other);
    await api.get('/api/programs');
    api.setExpectedUser(null);
    await api.get('/api/programs');

    expect(fake.requests.map(expectedUserOf)).toEqual([QAS_ID, other, undefined]);
  });
});

describe('fetch timeouts', () => {
  // @spec DATA-LOAD-025
  it('aborts a read at 15000 ms through its AbortController signal and rejects with REQUEST_TIMEOUT', async () => {
    fake.on('GET', '/api/programs', hang());
    const outcome = track(api.get('/api/programs'));
    await flush();
    const [request] = fake.requests;
    expect(request.signal).toBeInstanceOf(AbortSignal);

    await advance(14999);
    expect(request.signal.aborted).toBe(false);
    expect(outcome.status).toBe('pending');

    await advance(1);
    expect(request.signal.aborted).toBe(true);
    expect(outcome.status).toBe('rejected');
    expect(outcome.reason).toBeInstanceOf(ApiError);
    expect(outcome.reason.code).toBe('REQUEST_TIMEOUT');
  });

  // @spec DATA-LOAD-025
  it('aborts an action at 30000 ms, not at the 15000 ms read timeout', async () => {
    fake.on('POST', '/api/evaluations/EV-1001/actions/submit', hang());
    const outcome = track(api.post('/api/evaluations/EV-1001/actions/submit', { baseVersion: 3 }, { idempotencyKey: IDEMPOTENCY_KEY }));
    await flush();
    const [request] = fake.requests;

    await advance(15000);
    expect(request.signal.aborted).toBe(false);
    expect(outcome.status).toBe('pending');

    await advance(14999);
    expect(request.signal.aborted).toBe(false);
    expect(outcome.status).toBe('pending');

    await advance(1);
    expect(request.signal.aborted).toBe(true);
    expect(outcome.status).toBe('rejected');
    expect(outcome.reason).toBeInstanceOf(ApiError);
    expect(outcome.reason.code).toBe('REQUEST_TIMEOUT');
  });

  // @spec DATA-LOAD-025
  it('aborts a create at 30000 ms', async () => {
    fake.on('POST', '/api/evaluations', hang());
    const outcome = track(api.post('/api/evaluations', { programCode: 'HAVEN' }, { idempotencyKey: IDEMPOTENCY_KEY }));
    await flush();
    const [request] = fake.requests;

    await advance(29999);
    expect(request.signal.aborted).toBe(false);
    await advance(1);
    expect(request.signal.aborted).toBe(true);
    expect(outcome.status).toBe('rejected');
    expect(outcome.reason.code).toBe('REQUEST_TIMEOUT');
  });

  // @spec DATA-LOAD-025
  it('clears the timeout once a response arrives, so a later clock move aborts nothing', async () => {
    fake.on('GET', '/api/programs', reply(200, LIST_BODY));
    const body = await api.get('/api/programs');
    expect(body).toEqual(LIST_BODY);
    const [request] = fake.requests;
    await advance(60000);
    expect(request.signal.aborted).toBe(false);
  });
});

describe('stalled response body', () => {
  // @spec DATA-LOAD-026
  it('turns a body that stalls past 15000 ms into an ApiError with a displayable message', async () => {
    fake.on('GET', '/api/programs', stallBody(200));
    const outcome = track(api.get('/api/programs'));
    await flush();

    await advance(14999);
    expect(outcome.status).toBe('pending');

    await advance(1);
    expect(fake.requests[0].signal.aborted).toBe(true);
    expect(outcome.status).toBe('rejected');
    expect(outcome.reason).toBeInstanceOf(ApiError);
    expect(outcome.reason.code).toBe('REQUEST_TIMEOUT');
    expect(typeof outcome.reason.message).toBe('string');
    expect(outcome.reason.message.trim().length).toBeGreaterThan(0);
  });

  // @spec DATA-LOAD-026
  it('turns a stalled action body into an ApiError at 30000 ms', async () => {
    fake.on('POST', '/api/evaluations/EV-1001/actions/submit', stallBody(200));
    const outcome = track(api.post('/api/evaluations/EV-1001/actions/submit', { baseVersion: 3 }, { idempotencyKey: IDEMPOTENCY_KEY }));
    await flush();

    await advance(29999);
    expect(outcome.status).toBe('pending');
    await advance(1);
    expect(outcome.status).toBe('rejected');
    expect(outcome.reason).toBeInstanceOf(ApiError);
    expect(outcome.reason.code).toBe('REQUEST_TIMEOUT');
  });
});

describe('error envelope handling', () => {
  // @spec DATA-ERR-003
  it('takes code, status, message, fields, details and requestId from the envelope', async () => {
    fake.on(
      'POST',
      '/api/evaluations/EV-1001/actions/submit',
      reply(422, {
        error: {
          code: 'VALIDATION_FAILED',
          message: 'Some answers need attention.',
          fields: { 'content.results.L3.comment': 'A comment is required for a rating of 2 or lower.' },
          details: { requestId: 'req-422-0001' },
        },
      }),
    );
    const outcome = track(api.post('/api/evaluations/EV-1001/actions/submit', { baseVersion: 3 }, { idempotencyKey: IDEMPOTENCY_KEY }));
    await flush();

    expect(outcome.status).toBe('rejected');
    expect(outcome.reason).toBeInstanceOf(ApiError);
    expect(outcome.reason).toMatchObject({
      code: 'VALIDATION_FAILED',
      status: 422,
      message: 'Some answers need attention.',
      fields: { 'content.results.L3.comment': 'A comment is required for a rating of 2 or lower.' },
      details: { requestId: 'req-422-0001' },
      requestId: 'req-422-0001',
    });
  });

  // @spec DATA-ERR-003
  it('uses error.code even when the status text and message name another code', async () => {
    fake.on(
      'GET',
      '/api/programs',
      replyError(503, 'STORE_BUSY', 'STORE_UNAVAILABLE: the store is unavailable.', {}, { statusText: 'STORE_UNAVAILABLE' }),
    );
    const outcome = track(api.get('/api/programs'));
    await flush();

    expect(outcome.status).toBe('rejected');
    expect(outcome.reason.code).toBe('STORE_BUSY');
    expect(outcome.reason.status).toBe(503);
  });

  // @spec DATA-ERR-003
  it('keeps machine details such as SESSION_USER_CHANGED details.sessionUser', async () => {
    const sessionUser = { id: userId(2), name: 'Test QA Lead', role: 'qa_lead' };
    fake.on('GET', '/api/programs', replyError(409, 'SESSION_USER_CHANGED', 'This browser is now signed in as someone else.', { sessionUser }));
    api.setExpectedUser(QAS_ID);
    const outcome = track(api.get('/api/programs'));
    await flush();

    expect(outcome.reason.code).toBe('SESSION_USER_CHANGED');
    expect(outcome.reason.status).toBe(409);
    expect(outcome.reason.details.sessionUser).toEqual(sessionUser);
  });
});
