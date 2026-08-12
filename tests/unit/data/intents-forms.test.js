// Unit tests for the evaluation form intents of the client data layer
// (sub-slice 4a, area A5): one Idempotency-Key per intent for every
// evaluation create and action, reused on retry and new for a new intent;
// the retryable and final error split; timeouts and network failures kept as
// failed intents that only the user resends; and the client-side request
// shape check with the shared evaluation schemas before sending.
//
// Staged under tests/_pending/unit/data/; the 4a pre-flight moves it unchanged
// to tests/unit/data/, so the imports below are relative to that final place.
//
// Expected behavior comes from docs/intent/data-platform/data-platform-design.md
// (Endpoint style: one Idempotency-Key per user intent, reused on every retry,
// a new one for a new intent; Shared conventions: "Retryable with the same
// Idempotency-Key: every 503, REQUEST_IN_PROGRESS, and network errors or
// timeouts with no response. Every other code is final for that request";
// Boot and load lifecycle: actions are never retried automatically; Shared
// Domain Module: the schemas run in the client before sending),
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (Endpoints:
// POST /api/evaluations, POST /api/evaluations/:id/actions/<actionName>, POST
// /api/evaluations/queries/submitPreview) and docs/research/slice4/decisions-4.md
// G60 and G67.
//
// Module contract under test (src/data/intents.js, wired by src/data/boot.js):
//   boot.intents.submit({ action, path, body, entityRef }) -> { key, promise },
//     action one of the evaluationRequestSchemas names in
//     src/domain/schemas/evaluation.js (create, update, submit, deleteDraft,
//     restoreDraft); the body is checked with that schema first, and an invalid
//     body rejects with VALIDATION_FAILED and its `fields`, unsent.
//   boot.intents.retry(key) -> { key, promise }: same key, same body.
//   boot.getSnapshot().saveStatus.intents[key]: { state, code, httpStatus, retryable, ... }.
//   checkRequest(action, body) -> { ok, value, fields }, exported by
//     src/data/intents.js: the client SCHEMAS map check that submit uses, which
//     the scoring form also runs on a submitPreview body before that query is
//     sent (a query carries no Idempotency-Key and no saveStatus entry).
//
// Vitest project 'ui' (jsdom), fake timers at START_ISO. Test data only: every
// name, ID and MRN is fictional.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createBoot } from '../../../src/data/boot.js';
import { checkRequest } from '../../../src/data/intents.js';
import {
  advance,
  createFakeApi,
  flush,
  hang,
  MY_WORK_PATH,
  networkError,
  reply,
  replyError,
  scriptSignedInQas,
  START_ISO,
  STORE_EPOCH,
  track,
  useBootClock,
} from '../../helpers/server/boot-fake-api.js';
import {
  changeEvent,
  createBroadcastHub,
  createFakeEventSources,
  createLockRegistry,
  heartbeatEvent,
  liveBootOptions,
  scriptLiveRoutes,
} from '../../helpers/ui/fake-event-source.js';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EV_ID = 'EV-1034';
const EV_REF = Object.freeze({ collection: 'evaluations', id: EV_ID });
const NEW_REF = Object.freeze({ collection: 'evaluations', id: null });
const CREATE_PATH = '/api/evaluations';
const actionPath = (action) => `/api/evaluations/${EV_ID}/actions/${action}`;
const MY_WORK_BODY = Object.freeze({ data: { items: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } });

/** One valid body per write intent of the scoring form and the draft dialogs. */
const WRITES = Object.freeze({
  create: { path: CREATE_PATH, ref: NEW_REF, body: { programCode: 'HAVEN', content: { mrn: 'TEST-0001' }, activeSeconds: 60 } },
  update: { path: actionPath('update'), ref: EV_REF, body: { baseVersion: 3, content: { overallComment: 'Fictional comment.' }, activeSeconds: 40 } },
  submit: { path: actionPath('submit'), ref: EV_REF, body: { baseVersion: 4, configRevision: 'CFGREV-TEST-1', activeSeconds: 12 } },
  deleteDraft: { path: actionPath('deleteDraft'), ref: EV_REF, body: { baseVersion: 2, reason: 'Duplicate of another test draft' } },
  restoreDraft: { path: actionPath('restoreDraft'), ref: EV_REF, body: { baseVersion: 5 } },
});

function evaluation(version, extra = {}) {
  return { id: EV_ID, version, status: 'draft', programCode: 'HAVEN', mrn: 'TEST-0001', updatedAtIso: START_ISO, ...extra };
}

function okFor(action) {
  return reply(action === 'create' ? 201 : 200, {
    data: evaluation(action === 'create' ? 1 : 6),
    effects: { created: [], changed: [] },
    meta: { storeEpoch: STORE_EPOCH, storeRev: 43, auditEventIds: [], idempotentReplay: false },
  });
}

let fake;
let sources;
let boot;

async function readyBoot() {
  fake = createFakeApi();
  scriptSignedInQas(fake);
  fake.on('POST', MY_WORK_PATH, reply(200, MY_WORK_BODY));
  scriptLiveRoutes(fake);
  sources = createFakeEventSources();
  boot = createBoot(liveBootOptions({ fake, hub: createBroadcastHub(), sources, locks: createLockRegistry().managerFor('A') }));
  track(boot.start());
  await flush();
  expect(boot.getSnapshot().state).toBe('ready');
  return boot;
}

function send(action, body = WRITES[action].body, { path = WRITES[action].path, ref = WRITES[action].ref } = {}) {
  const intent = boot.intents.submit({ action, path, body, entityRef: ref });
  return { key: intent.key, outcome: track(intent.promise) };
}

const entry = (key) => boot.getSnapshot().saveStatus.intents[key];
const keyOf = (request) => request.headers['idempotency-key'];

beforeEach(() => {
  useBootClock();
});

afterEach(() => {
  boot?.dispose();
  boot = undefined;
  vi.useRealTimers();
});

describe('Idempotency-Key per evaluation intent', () => {
  for (const action of Object.keys(WRITES)) {
    // @spec DATA-API-012
    it(`sends a ${action} intent with a new UUID v4 key and reuses it, with the identical body, on every retry`, async () => {
      await readyBoot();
      const { path, body } = WRITES[action];
      fake.on('POST', path, networkError(), replyError(503, 'STORE_WRITE_FAILED', 'The change could not be written. Try again.'), okFor(action));

      const intent = send(action);
      await flush();
      expect(intent.key).toMatch(UUID_V4);
      expect(entry(intent.key).state).toBe('failed');
      const second = boot.intents.retry(intent.key);
      expect(second.key).toBe(intent.key);
      track(second.promise);
      await flush();
      track(boot.intents.retry(intent.key).promise);
      await flush();

      const requests = fake.requestsTo('POST', path);
      expect(requests.map(keyOf)).toEqual([intent.key, intent.key, intent.key]);
      expect(requests.map((r) => r.body)).toEqual([body, body, body]);
      expect(entry(intent.key).state).toBe('saved');
    });
  }

  // @spec DATA-API-013
  it('uses a new key for each new intent: changed inputs, a create after a final failure, a create with submit, and a repeat of the same body', async () => {
    await readyBoot();
    fake.on(
      'POST',
      CREATE_PATH,
      replyError(422, 'VALIDATION_FAILED', 'Check the highlighted fields.'),
      okFor('create'),
    );
    fake.on('POST', actionPath('update'), okFor('update'));

    const failedCreate = send('create');
    await flush();
    expect(entry(failedCreate.key)).toMatchObject({ state: 'failed', retryable: false });

    const changedCreate = send('create', { programCode: 'HAVEN', content: { mrn: 'TEST-0002' } });
    const submitCreate = send('create', { programCode: 'HAVEN', content: { mrn: 'TEST-0002' }, submit: true, configRevision: 'CFGREV-TEST-1' });
    const sameOne = send('update');
    const sameTwo = send('update');
    await flush();

    const keys = [failedCreate.key, changedCreate.key, submitCreate.key, sameOne.key, sameTwo.key];
    for (const key of keys) expect(key).toMatch(UUID_V4);
    expect(new Set(keys).size).toBe(keys.length);
    expect(fake.requestsTo('POST', CREATE_PATH).map(keyOf)).toEqual([failedCreate.key, changedCreate.key, submitCreate.key]);
    expect(fake.requestsTo('POST', actionPath('update')).map(keyOf)).toEqual([sameOne.key, sameTwo.key]);
  });
});

describe('retryable and final failures', () => {
  const RETRYABLE = [
    ['503 STORE_UNAVAILABLE', () => replyError(503, 'STORE_UNAVAILABLE', 'The data store could not be loaded.'), 'STORE_UNAVAILABLE', 0],
    ['503 STORE_BUSY', () => replyError(503, 'STORE_BUSY', 'The data store is busy. Try again.'), 'STORE_BUSY', 0],
    ['503 STORE_WRITE_FAILED', () => replyError(503, 'STORE_WRITE_FAILED', 'The change could not be written. Try again.'), 'STORE_WRITE_FAILED', 0],
    ['409 REQUEST_IN_PROGRESS', () => replyError(409, 'REQUEST_IN_PROGRESS', 'This change is still being saved.'), 'REQUEST_IN_PROGRESS', 0],
    ['a network error', () => networkError(), 'NETWORK_ERROR', 0],
    ['a timeout with no response', () => hang(), 'REQUEST_TIMEOUT', 30_000],
  ];

  for (const [label, responder, code, waitMs] of RETRYABLE) {
    // @spec DATA-ERR-029, DATA-STATUS-011
    it(`treats ${label} as retryable with the same Idempotency-Key`, async () => {
      await readyBoot();
      const path = actionPath('update');
      fake.on('POST', path, responder(), okFor('update'));
      const intent = send('update');
      await flush();
      if (waitMs) await advance(waitMs);

      expect(entry(intent.key)).toMatchObject({ state: 'failed', code, retryable: true });
      expect(intent.outcome.status).toBe('rejected');
      // STORE_UNAVAILABLE also takes the boot out of Ready, where nothing is sent; the flag is what this case checks.
      if (code === 'STORE_UNAVAILABLE') return;

      track(boot.intents.retry(intent.key).promise);
      await flush();
      expect(fake.requestsTo('POST', path).map(keyOf)).toEqual([intent.key, intent.key]);
      expect(entry(intent.key).state).toBe('saved');
    });
  }

  const FINAL = [
    [422, 'VALIDATION_FAILED'],
    [403, 'FORBIDDEN'],
    [403, 'NOT_CURRENT_OWNER'],
    [404, 'NOT_FOUND'],
    [409, 'INVALID_TRANSITION'],
    [409, 'STALE_VERSION'],
    [500, 'INTERNAL_ERROR'],
    // A 503 is retryable by its code only (data-platform design, Decisions "Retryability by code").
    [503, 'UPSTREAM_UNAVAILABLE'],
  ];

  for (const [status, code] of FINAL) {
    // @spec DATA-ERR-030
    it(`treats ${status} ${code} as final for that request: not retryable and never sent again on its own`, async () => {
      await readyBoot();
      const path = actionPath('submit');
      const details = code === 'STALE_VERSION' ? { latest: evaluation(7) } : {};
      fake.on('POST', path, replyError(status, code, 'This change was not saved.', details));
      const intent = send('submit');
      await flush();
      await advance(15 * 60_000);

      expect(entry(intent.key).state).toBe(code === 'STALE_VERSION' ? 'conflict' : 'failed');
      expect(entry(intent.key)).toMatchObject({ code, httpStatus: status, retryable: false });
      expect(fake.requestsTo('POST', path)).toHaveLength(1);
    });
  }
});

describe('a 503 without the error envelope', () => {
  // @spec DATA-ERR-030
  it('is final for that request: UNEXPECTED_RESPONSE, not retryable and never sent again on its own', async () => {
    await readyBoot();
    const path = actionPath('submit');
    fake.on('POST', path, reply(503, { message: 'Service Unavailable' }));
    const intent = send('submit');
    await flush();
    await advance(15 * 60_000);

    expect(entry(intent.key)).toMatchObject({ state: 'failed', code: 'UNEXPECTED_RESPONSE', httpStatus: 503, retryable: false });
    expect(fake.requestsTo('POST', path)).toHaveLength(1);
  });
});

describe('a timed-out or unreachable action', () => {
  for (const [label, responder, waitMs] of [
    ['times out', () => hang(), 30_000],
    ['meets a network failure', () => networkError(), 0],
  ]) {
    // @spec DATA-LOAD-027
    it(`keeps an action that ${label} as a failed retryable intent with its input, never resends it on its own, and resends it with the same key only on Retry`, async () => {
      await readyBoot();
      const stream = sources.latest();
      stream.open();
      await flush();
      const path = actionPath('update');
      const body = { baseVersion: 3, content: { overallComment: 'Typed before the connection dropped.' }, activeSeconds: 75 };
      const copy = structuredClone(body);
      fake.on('POST', path, responder(), okFor('update'));
      const intent = send('update', body);
      await flush();
      if (waitMs) await advance(waitMs);
      expect(entry(intent.key)).toMatchObject({ state: 'failed', retryable: true });

      // Time passes and live data about the record arrives: nothing is resent.
      const change = changeEvent(44, [{ collection: 'evaluations', id: EV_ID, version: 4, op: 'update' }]);
      fake.on('GET', '/api/evaluations', reply(200, { data: [evaluation(4)], meta: { storeEpoch: STORE_EPOCH, storeRev: 44, nextCursor: null } }));
      stream.emit('change', change.payload, { id: change.id });
      stream.emit('heartbeat', heartbeatEvent(START_ISO, { storeRev: 44 }));
      await advance(15 * 60_000);
      expect(fake.requestsTo('POST', path)).toHaveLength(1);
      expect(entry(intent.key)).toMatchObject({ state: 'failed', retryable: true });
      expect(body).toEqual(copy);

      track(boot.intents.retry(intent.key).promise);
      await flush();
      const requests = fake.requestsTo('POST', path);
      expect(requests.map(keyOf)).toEqual([intent.key, intent.key]);
      expect(requests[1].body).toEqual(copy);
      expect(entry(intent.key).state).toBe('saved');
    });
  }
});

describe('the shared evaluation schemas run in the client before sending', () => {
  const INVALID = [
    ['create', { programCode: 'HAVEN', content: {}, submit: true }, 'configRevision'],
    ['update', { baseVersion: 3, content: { score: 90 } }, 'content.score'],
    ['submit', { baseVersion: 0 }, 'baseVersion'],
    ['deleteDraft', { baseVersion: 2, reason: 'short' }, 'reason'],
    ['restoreDraft', { baseVersion: 5, reason: 'Not accepted on a restore' }, 'reason'],
  ];

  for (const [action, invalid, fieldPath] of INVALID) {
    // @spec DATA-DOMAIN-015
    it(`checks a ${action} body with evaluationRequestSchemas.${action}: an invalid body is refused at ${fieldPath} and never sent`, async () => {
      await readyBoot();
      const { path } = WRITES[action];
      fake.on('POST', path, okFor(action));

      const refused = send(action, invalid);
      await flush();
      expect(refused.outcome.status).toBe('rejected');
      expect(refused.outcome.reason.code).toBe('VALIDATION_FAILED');
      expect(Object.keys(refused.outcome.reason.fields)).toContain(fieldPath);
      expect(fake.requestsTo('POST', path)).toHaveLength(0);

      send(action);
      await flush();
      expect(fake.requestsTo('POST', path).map((r) => r.body)).toEqual([WRITES[action].body]);
    });
  }

  // @spec DATA-DOMAIN-015
  it('checks a submitPreview body with evaluationRequestSchemas.submitPreview: activeSeconds and a malformed ID are refused, a valid body passes', () => {
    expect(checkRequest('submitPreview', { evaluationId: EV_ID, contentPatch: { mrn: 'TEST-0001' } })).toMatchObject({ ok: true });
    expect(checkRequest('submitPreview', { programCode: 'HAVEN', contentPatch: { mrn: 'TEST-0001', overallComment: 'Fictional.' } })).toMatchObject({ ok: true });

    const withSeconds = checkRequest('submitPreview', { evaluationId: EV_ID, activeSeconds: 10 });
    expect(withSeconds.ok).toBe(false);
    expect(Object.keys(withSeconds.fields)).toContain('activeSeconds');

    const badId = checkRequest('submitPreview', { evaluationId: 'not-an-evaluation' });
    expect(badId.ok).toBe(false);
    expect(Object.keys(badId.fields)).toContain('evaluationId');
  });

  // @spec DATA-DOMAIN-015
  it('keys the client schemas by collection: an evaluation create or update body is checked, a report definition create or update with the same action name is not', () => {
    const workingDraft = { name: 'Fictional report' };
    expect(checkRequest('update', { baseVersion: 3, content: { score: 90 } }, 'evaluations').ok).toBe(false);
    expect(checkRequest('update', { baseVersion: 3, workingDraft }, 'report-definitions')).toEqual({ ok: true, value: { baseVersion: 3, workingDraft }, fields: {} });
    expect(checkRequest('create', { workingDraft }, 'report-definitions')).toEqual({ ok: true, value: { workingDraft }, fields: {} });
    expect(checkRequest('create', { workingDraft }, 'evaluations').ok).toBe(false);
  });
});
