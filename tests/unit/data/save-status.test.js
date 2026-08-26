// Unit tests for DATA's saveStatus over the client intents (sub-slice 4a,
// area A5): one entry per Idempotency-Key, the aggregate state, saved only
// after a 2xx, removal rules, retryable and final failures, conflicts on
// STALE_VERSION, kept input, the action-response server time sample and the
// store epoch change for form intents.
//
// Staged under tests/_pending/unit/data/; the 4a pre-flight moves it unchanged
// to tests/unit/data/, so the imports below are relative to that final place.
//
// Expected behavior comes from docs/intent/data-platform/data-platform-design.md
// (Client Data Layer, Status data: the saveStatus shape, "Each user intent (one
// Idempotency-Key) has its own entry", the aggregate "failed over conflict over
// saving over saved, and idle when there are none", "saved only after a 2xx
// (including an idempotent replay) and is removed from intents after UI has
// shown it", "A failed or conflict intent is removed only by a successful
// retry, by the user discarding it, or by a reconciling fetch that shows it is
// moot", the retryable split, conflict on 409 STALE_VERSION with
// details.latest to the cache, serverOffsetMs from the primary record's
// updatedAtIso of a non-replayed action response; Live Updates: epoch_changed
// fails pending intents for good), and docs/research/slice4/decisions-4.md
// G60 (owner retry and discard handlers), G61 (the moot intent is removed by
// the owning surface after its reconciling fetch) and G67 (contract rows).
//
// Module contract under test (src/data/intents.js, wired by src/data/boot.js):
//   boot.intents.submit({ action, path, body, entityRef }) -> { key, promise }
//     action: the EVAL request name (create, update, submit, deleteDraft,
//     restoreDraft); entityRef: { collection, id } (id null for a create).
//   boot.getSnapshot().saveStatus = { state, lastSavedAtIso, intents }, a new
//     object on each change, intents keyed by Idempotency-Key, each entry
//     { action, entityRef, state, code, httpStatus, message, requestId, atIso, retryable }.
//   boot.intents.retry(key): resends the same body with the same key.
//   boot.intents.discard(key): removes a failed or conflict entry, sends nothing.
//   boot.intents.markShown(key): UI has shown a saved entry; removes it.
//   boot.intents.registerHandlers(key, { retry, discard }) -> unregister: the
//     owning surface's handlers (G60). retry(key) and discard(key) do the
//     module's own work and then call the registered handler with the key as
//     first argument, so the top-bar popover and the owning form, which both
//     call intents.retry and intents.discard, reach the same handler.
//   boot.intents.get(key) keeps its slice-3 shape { key, action, state, failure }.
//
// Vitest project 'ui' (jsdom), fake timers at START_ISO. Test data only: every
// name, ID and MRN is fictional.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createBoot } from '../../../src/data/boot.js';
import {
  advance,
  bootstrapWith,
  createFakeApi,
  deferred,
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
  resyncEvent,
  scriptLiveRoutes,
} from '../../helpers/ui/fake-event-source.js';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EV_ID = 'EV-1034';
const EV_OTHER_ID = 'EV-1035';
const EV_REF = Object.freeze({ collection: 'evaluations', id: EV_ID });
const EV_OTHER_REF = Object.freeze({ collection: 'evaluations', id: EV_OTHER_ID });
const NEW_REF = Object.freeze({ collection: 'evaluations', id: null });
const CREATE_PATH = '/api/evaluations';
const actionPath = (id, action) => `/api/evaluations/${id}/actions/${action}`;
const UPDATE_PATH = actionPath(EV_ID, 'update');
const SUBMIT_PATH = actionPath(EV_ID, 'submit');
const OTHER_UPDATE_PATH = actionPath(EV_OTHER_ID, 'update');
const NEW_EPOCH = '01JA4M3Z8KEPOCH00000000099';
const EPOCH_CHANGED_MESSAGE = 'The data store was restored. Review this change and send it again.';
const MY_WORK_BODY = Object.freeze({ data: { items: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } });
const SAVE_STATUS_KEYS = ['intents', 'lastSavedAtIso', 'state'];
const ENTRY_KEYS = ['action', 'atIso', 'code', 'entityRef', 'httpStatus', 'message', 'requestId', 'retryable', 'state'];
const BUSY_MESSAGE = 'The data store is busy. Try again.';

function isoAt(msFromStart) {
  return new Date(Date.parse(START_ISO) + msFromStart).toISOString();
}

function evaluation(id, version, extra = {}) {
  return { id, version, status: 'draft', programCode: 'HAVEN', mrn: 'TEST-0001', updatedAtIso: START_ISO, ...extra };
}

function actionBody(record, { idempotentReplay = false, storeRev = 43 } = {}) {
  return {
    data: record,
    effects: { created: [], changed: [{ collection: 'evaluations', id: record.id, version: record.version }] },
    meta: { storeEpoch: STORE_EPOCH, storeRev, auditEventIds: [], idempotentReplay },
  };
}

const ok = (id = EV_ID, version = 4, extra = {}) => reply(200, actionBody(evaluation(id, version, extra)));
const busy = () => replyError(503, 'STORE_BUSY', BUSY_MESSAGE);
const stale = (latest) => replyError(409, 'STALE_VERSION', 'This evaluation changed since you opened it.', { latest });
const updateBody = (baseVersion = 3, overallComment = 'Fictional comment for a test call.') => ({ baseVersion, content: { overallComment } });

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

async function openStream() {
  const stream = sources.latest();
  stream.open();
  await flush();
  return stream;
}

/** Send one intent through the boot's intents; returns its key and tracked outcome. */
function send(action, path, body, entityRef = EV_REF) {
  const intent = boot.intents.submit({ action, path, body, entityRef });
  return { key: intent.key, outcome: track(intent.promise) };
}

const saveStatus = () => boot.getSnapshot().saveStatus;
const entry = (key) => saveStatus().intents[key];
const keyOf = (request) => request.headers['idempotency-key'];

beforeEach(() => {
  useBootClock();
});

afterEach(() => {
  boot?.dispose();
  boot = undefined;
  vi.useRealTimers();
});

describe('the saveStatus object', () => {
  // @spec DATA-STATUS-001
  it('publishes saveStatus as its own object: an intent changes saveStatus and leaves loadStatus and liveStatus as they were', async () => {
    await readyBoot();
    const before = boot.getSnapshot();
    expect(before.saveStatus).toMatchObject({ state: 'idle', lastSavedAtIso: null, intents: {} });

    const gate = deferred();
    fake.on('POST', UPDATE_PATH, gate);
    send('update', UPDATE_PATH, updateBody());
    await flush();

    const during = boot.getSnapshot();
    expect(during.saveStatus).not.toBe(before.saveStatus);
    expect(during.saveStatus.state).toBe('saving');
    expect(during.loadStatus).toBe(before.loadStatus);
    expect(during.liveStatus).toBe(before.liveStatus);

    // A liveStatus change leaves saveStatus as it was.
    await openStream();
    const afterLive = boot.getSnapshot();
    expect(afterLive.liveStatus).not.toBe(during.liveStatus);
    expect(afterLive.saveStatus).toBe(during.saveStatus);
    gate.release(ok());
    await flush();
  });

  // @spec DATA-STATUS-003
  it('shapes saveStatus as { state, lastSavedAtIso, intents } with each entry keyed by its Idempotency-Key and holding the nine intent fields', async () => {
    await readyBoot();
    const gate = deferred();
    fake.on('POST', UPDATE_PATH, gate);
    const saving = send('update', UPDATE_PATH, updateBody());
    await flush();

    expect(Object.keys(saveStatus()).sort()).toEqual(SAVE_STATUS_KEYS);
    expect(Object.keys(saveStatus().intents)).toEqual([saving.key]);
    expect(Object.keys(entry(saving.key)).sort()).toEqual(ENTRY_KEYS);
    expect(entry(saving.key)).toMatchObject({ action: 'update', entityRef: EV_REF, state: 'saving' });
    gate.release(ok());
    await flush();

    await advance(5_000);
    fake.on('POST', OTHER_UPDATE_PATH, busy());
    const failed = send('update', OTHER_UPDATE_PATH, updateBody(), EV_OTHER_REF);
    await flush();
    expect(Object.keys(entry(failed.key)).sort()).toEqual(ENTRY_KEYS);
    expect(entry(failed.key)).toEqual({
      action: 'update',
      entityRef: EV_OTHER_REF,
      state: 'failed',
      code: 'STORE_BUSY',
      httpStatus: 503,
      message: BUSY_MESSAGE,
      requestId: 'req-store-busy',
      atIso: isoAt(5_000),
      retryable: true,
    });
  });

  // @spec DATA-STATUS-005
  it('keeps exactly one entry per intent: two intents with the same body are two entries, and a retry adds none', async () => {
    await readyBoot();
    fake.on('POST', UPDATE_PATH, networkError(), networkError(), ok());
    const one = send('update', UPDATE_PATH, updateBody());
    const two = send('update', UPDATE_PATH, updateBody());
    await flush();

    expect(one.key).not.toBe(two.key);
    const sentKeys = fake.requestsTo('POST', UPDATE_PATH).map(keyOf);
    expect(Object.keys(saveStatus().intents).sort()).toEqual([...sentKeys].sort());
    expect(Object.keys(saveStatus().intents)).toHaveLength(2);

    track(boot.intents.retry(one.key).promise);
    await flush();
    expect(Object.keys(saveStatus().intents).sort()).toEqual([one.key, two.key].sort());
    expect(entry(one.key).state).toBe('saved');
    expect(entry(two.key).state).toBe('failed');
  });
});

describe('the aggregate state', () => {
  // @spec DATA-STATUS-006
  it('is the most severe entry, failed over conflict over saving over saved, and idle when there are none', async () => {
    await readyBoot();
    expect(saveStatus().state).toBe('idle');

    const gateA = deferred();
    fake.on('POST', UPDATE_PATH, gateA);
    const a = send('update', UPDATE_PATH, updateBody());
    await flush();
    expect(saveStatus().state).toBe('saving');

    gateA.release(ok());
    await flush();
    expect(entry(a.key).state).toBe('saved');
    expect(saveStatus().state).toBe('saved');

    const gateC = deferred();
    fake.on('POST', SUBMIT_PATH, gateC);
    const c = send('submit', SUBMIT_PATH, { baseVersion: 4, configRevision: 'CFGREV-TEST-1' });
    await flush();
    expect(saveStatus().state).toBe('saving'); // saving over saved

    fake.on('POST', OTHER_UPDATE_PATH, stale(evaluation(EV_OTHER_ID, 6)));
    const b = send('update', OTHER_UPDATE_PATH, updateBody(5), EV_OTHER_REF);
    await flush();
    expect(entry(b.key).state).toBe('conflict');
    expect(saveStatus().state).toBe('conflict'); // conflict over saving and saved

    fake.on('POST', actionPath('EV-1036', 'update'), busy());
    const d = send('update', actionPath('EV-1036', 'update'), updateBody(2), { collection: 'evaluations', id: 'EV-1036' });
    await flush();
    expect(entry(d.key).state).toBe('failed');
    expect(saveStatus().state).toBe('failed'); // failed over everything

    boot.intents.discard(d.key);
    await flush();
    expect(saveStatus().state).toBe('conflict');

    boot.intents.discard(b.key);
    await flush();
    expect(saveStatus().state).toBe('saving');

    gateC.release(ok(EV_ID, 5, { status: 'submitted' }));
    await flush();
    expect(saveStatus().state).toBe('saved');

    boot.intents.markShown(a.key);
    boot.intents.markShown(c.key);
    await flush();
    expect(saveStatus().intents).toEqual({});
    expect(saveStatus().state).toBe('idle');
  });

  // @spec DATA-STATUS-007
  it("leaves every other intent's failed or conflict entry in place when one intent succeeds", async () => {
    await readyBoot();
    fake.on('POST', OTHER_UPDATE_PATH, busy(), ok(EV_OTHER_ID, 6));
    const failed = send('update', OTHER_UPDATE_PATH, updateBody(5), EV_OTHER_REF);
    fake.on('POST', SUBMIT_PATH, stale(evaluation(EV_ID, 9)));
    const conflicted = send('submit', SUBMIT_PATH, { baseVersion: 8, configRevision: 'CFGREV-TEST-1' });
    await flush();
    const failedEntry = entry(failed.key);
    const conflictEntry = entry(conflicted.key);
    expect(failedEntry.state).toBe('failed');
    expect(conflictEntry.state).toBe('conflict');

    fake.on('POST', actionPath('EV-1036', 'update'), ok('EV-1036', 3));
    const succeeded = send('update', actionPath('EV-1036', 'update'), updateBody(2), { collection: 'evaluations', id: 'EV-1036' });
    await flush();
    expect(entry(succeeded.key).state).toBe('saved');
    expect(entry(failed.key)).toEqual(failedEntry);
    expect(entry(conflicted.key)).toEqual(conflictEntry);
    expect(saveStatus().state).toBe('failed');

    // A successful retry of the failed intent clears only its own failure.
    track(boot.intents.retry(failed.key).promise);
    await flush();
    expect(entry(failed.key).state).toBe('saved');
    expect(entry(conflicted.key)).toEqual(conflictEntry);
    expect(saveStatus().state).toBe('conflict');
  });
});

describe('saved entries', () => {
  // @spec DATA-STATUS-008
  it('marks an intent saved only when its 2xx arrives, an idempotent replay included, and sets lastSavedAtIso then', async () => {
    await readyBoot();
    const gate = deferred();
    fake.on('POST', UPDATE_PATH, networkError(), gate);
    const intent = send('update', UPDATE_PATH, updateBody());
    await flush();
    expect(entry(intent.key).state).toBe('failed');
    expect(saveStatus().lastSavedAtIso).toBeNull();

    track(boot.intents.retry(intent.key).promise);
    await flush();
    expect(entry(intent.key).state).toBe('saving');
    await advance(4_000);
    expect(entry(intent.key).state, 'never saved before the response').toBe('saving');
    expect(saveStatus().lastSavedAtIso).toBeNull();

    gate.release(reply(200, actionBody(evaluation(EV_ID, 4), { idempotentReplay: true })));
    await flush();
    expect(entry(intent.key).state).toBe('saved');
    expect(saveStatus().lastSavedAtIso).toBe(isoAt(4_000));
  });

  // @spec DATA-STATUS-009
  it('removes a saved entry once UI marks it shown, and markShown leaves saving and failed entries alone', async () => {
    await readyBoot();
    const gate = deferred();
    fake.on('POST', UPDATE_PATH, ok()).on('POST', SUBMIT_PATH, gate).on('POST', OTHER_UPDATE_PATH, busy());
    const saved = send('update', UPDATE_PATH, updateBody());
    const saving = send('submit', SUBMIT_PATH, { baseVersion: 4, configRevision: 'CFGREV-TEST-1' });
    const failed = send('update', OTHER_UPDATE_PATH, updateBody(5), EV_OTHER_REF);
    await flush();
    expect(entry(saved.key).state).toBe('saved');
    const lastSaved = saveStatus().lastSavedAtIso;

    boot.intents.markShown(saving.key);
    boot.intents.markShown(failed.key);
    await flush();
    expect(entry(saving.key).state).toBe('saving');
    expect(entry(failed.key).state).toBe('failed');

    boot.intents.markShown(saved.key);
    await flush();
    expect(saveStatus().intents[saved.key]).toBeUndefined();
    expect(saveStatus().lastSavedAtIso).toBe(lastSaved);
    gate.release(ok(EV_ID, 5));
    await flush();
  });
});

describe('failed and conflict entries', () => {
  // @spec DATA-STATUS-010
  it('keeps a failed entry through other successes, markShown, record reads and time, and removes it after a successful retry', async () => {
    await readyBoot();
    const stream = await openStream();
    fake.on('POST', UPDATE_PATH, busy(), busy(), ok());
    const intent = send('update', UPDATE_PATH, updateBody());
    await flush();
    const failedEntry = entry(intent.key);
    expect(failedEntry.state).toBe('failed');

    fake.on('POST', OTHER_UPDATE_PATH, ok(EV_OTHER_ID, 6));
    send('update', OTHER_UPDATE_PATH, updateBody(5), EV_OTHER_REF);
    boot.intents.markShown(intent.key);
    fake.on('GET', '/api/evaluations', reply(200, { data: [evaluation(EV_ID, 4)], meta: { storeEpoch: STORE_EPOCH, storeRev: 44, nextCursor: null } }));
    track(boot.cache.fetchQuery(`/api/evaluations?ids=${EV_ID}`));
    boot.cache.upsert('evaluations', evaluation(EV_ID, 4), 'full');
    const change = changeEvent(44, [{ collection: 'evaluations', id: EV_ID, version: 4, op: 'update' }]);
    stream.emit('change', change.payload, { id: change.id });
    await advance(15 * 60_000);
    expect(entry(intent.key)).toEqual(failedEntry);

    // A failed retry keeps it; a successful one ends the failure.
    track(boot.intents.retry(intent.key).promise);
    await flush();
    expect(entry(intent.key).state).toBe('failed');
    track(boot.intents.retry(intent.key).promise);
    await flush();
    expect(entry(intent.key).state).toBe('saved');
    boot.intents.markShown(intent.key);
    await flush();
    expect(saveStatus().intents[intent.key]).toBeUndefined();
  });

  // @spec DATA-STATUS-010
  it('removes a failed or conflict entry when the user discards it, sending nothing (also the moot removal after a reconciling fetch, G61)', async () => {
    await readyBoot();
    fake.on('POST', UPDATE_PATH, busy()).on('POST', SUBMIT_PATH, stale(evaluation(EV_ID, 9)));
    const failed = send('update', UPDATE_PATH, updateBody());
    const conflicted = send('submit', SUBMIT_PATH, { baseVersion: 8, configRevision: 'CFGREV-TEST-1' });
    await flush();
    const sentBefore = fake.requests.length;

    boot.intents.discard(failed.key);
    boot.intents.discard(conflicted.key);
    await flush();
    expect(saveStatus().intents).toEqual({});
    expect(saveStatus().state).toBe('idle');
    expect(fake.requests.length).toBe(sentBefore);
  });

  // @spec DATA-STATUS-010, UI-NAV-SAVE-016, DATA-STATUS-027
  it("calls the owner's registered retry and discard handlers for its own keys, whichever surface asks (G60)", async () => {
    await readyBoot();
    fake.on('POST', UPDATE_PATH, busy(), ok()).on('POST', OTHER_UPDATE_PATH, busy());
    const retried = send('update', UPDATE_PATH, updateBody());
    const discarded = send('update', OTHER_UPDATE_PATH, updateBody(5), EV_OTHER_REF);
    await flush();
    const ownerOne = { retry: vi.fn(), discard: vi.fn() };
    const ownerTwo = { retry: vi.fn(), discard: vi.fn() };
    boot.intents.registerHandlers(retried.key, ownerOne);
    const unregisterTwo = boot.intents.registerHandlers(discarded.key, ownerTwo);

    const retriedSend = boot.intents.retry(retried.key);
    track(retriedSend.promise);
    await flush();
    expect(ownerOne.retry).toHaveBeenCalledTimes(1);
    expect(ownerOne.retry.mock.calls[0][0]).toBe(retried.key);
    expect(ownerOne.retry.mock.calls[0][1], "the handler gets the retried request's promise").toBe(retriedSend.promise);
    expect(ownerTwo.retry).not.toHaveBeenCalled();
    expect(fake.requestsTo('POST', UPDATE_PATH).map(keyOf)).toEqual([retried.key, retried.key]);
    expect(entry(retried.key).state).toBe('saved');

    boot.intents.discard(discarded.key);
    await flush();
    expect(ownerTwo.discard).toHaveBeenCalledTimes(1);
    expect(ownerTwo.discard.mock.calls[0][0]).toBe(discarded.key);
    expect(ownerOne.discard).not.toHaveBeenCalled();
    expect(saveStatus().intents[discarded.key]).toBeUndefined();

    // An unregistered handler is never called again.
    unregisterTwo();
    fake.on('POST', OTHER_UPDATE_PATH, busy());
    const again = send('update', OTHER_UPDATE_PATH, updateBody(5), EV_OTHER_REF);
    await flush();
    boot.intents.discard(again.key);
    expect(ownerTwo.discard).toHaveBeenCalledTimes(1);
  });

  // @spec DATA-STATUS-011
  it('marks a retryable failure failed with retryable true, and a retry reuses the same Idempotency-Key', async () => {
    await readyBoot();
    fake.on('POST', UPDATE_PATH, replyError(409, 'REQUEST_IN_PROGRESS', 'This change is still being saved.'), ok());
    const intent = send('update', UPDATE_PATH, updateBody());
    await flush();
    expect(entry(intent.key)).toMatchObject({ state: 'failed', code: 'REQUEST_IN_PROGRESS', httpStatus: 409, retryable: true });

    const again = boot.intents.retry(intent.key);
    expect(again.key).toBe(intent.key);
    track(again.promise);
    await flush();
    expect(fake.requestsTo('POST', UPDATE_PATH).map(keyOf)).toEqual([intent.key, intent.key]);
    expect(entry(intent.key).state).toBe('saved');
  });

  const FINAL = [
    [422, 'VALIDATION_FAILED', 'Check the highlighted fields.', { 'content.mrn': 'Enter an MRN of 40 characters or fewer.' }],
    [403, 'FORBIDDEN', 'You cannot save this evaluation.', {}],
    [404, 'NOT_FOUND', 'This evaluation was not found.', {}],
    [409, 'INVALID_TRANSITION', 'This evaluation can no longer be edited.', {}],
    [500, 'INTERNAL_ERROR', 'Datumline hit an unexpected error. Try again.', {}],
  ];

  for (const [status, code, message, fields] of FINAL) {
    // @spec DATA-STATUS-012
    it(`marks ${status} ${code} failed with retryable false and passes error.fields to the form`, async () => {
      await readyBoot();
      fake.on('POST', UPDATE_PATH, reply(status, { error: { code, message, fields, details: { requestId: `req-${status}` } } }));
      const intent = send('update', UPDATE_PATH, updateBody());
      await flush();

      expect(entry(intent.key)).toMatchObject({ state: 'failed', code, httpStatus: status, message, requestId: `req-${status}`, retryable: false });
      expect(intent.outcome.status).toBe('rejected');
      expect(intent.outcome.reason.code).toBe(code);
      expect(intent.outcome.reason.fields).toEqual(fields);
    });
  }

  // @spec DATA-STATUS-013
  it('marks a 409 STALE_VERSION intent conflict and replaces the cached record with error.details.latest', async () => {
    await readyBoot();
    boot.cache.upsert('evaluations', evaluation(EV_ID, 3, { overallComment: 'Mine' }), 'full');
    const latest = evaluation(EV_ID, 5, { overallComment: 'Changed in another tab', updatedAtIso: isoAt(-60_000) });
    fake.on('POST', UPDATE_PATH, stale(latest));
    const intent = send('update', UPDATE_PATH, updateBody(3));
    await flush();

    expect(entry(intent.key)).toMatchObject({ state: 'conflict', code: 'STALE_VERSION', httpStatus: 409 });
    expect(saveStatus().state).toBe('conflict');
    expect(boot.cache.getRecord('evaluations', EV_ID, 'full')).toEqual(latest);
  });

  // @spec DATA-STATUS-014
  it("keeps the user's inputs on STALE_VERSION for comparison, and reapplying them is a new intent with a new key", async () => {
    await readyBoot();
    const latest = evaluation(EV_ID, 5);
    fake.on('POST', UPDATE_PATH, stale(latest), ok(EV_ID, 6));
    const body = updateBody(3, 'Typed by the QAS in this test.');
    const copy = structuredClone(body);
    const intent = send('update', UPDATE_PATH, body);
    await flush();

    expect(intent.outcome.status).toBe('rejected');
    expect(intent.outcome.reason.code).toBe('STALE_VERSION');
    expect(intent.outcome.reason.details.latest).toEqual(latest);
    expect(body, 'the inputs are left as typed').toEqual(copy);
    expect(Object.isFrozen(body.content)).toBe(false);
    expect(entry(intent.key).state).toBe('conflict');

    const reapplied = send('update', UPDATE_PATH, { ...body, baseVersion: 5 });
    await flush();
    expect(reapplied.key).toMatch(UUID_V4);
    expect(reapplied.key).not.toBe(intent.key);
    const requests = fake.requestsTo('POST', UPDATE_PATH);
    expect(requests.map(keyOf)).toEqual([intent.key, reapplied.key]);
    expect(requests[1].body).toEqual({ ...copy, baseVersion: 5 });
    expect(entry(reapplied.key).state).toBe('saved');
    expect(entry(intent.key).state, 'the conflict stays until it is discarded').toBe('conflict');
  });

  // @spec DATA-STATUS-016
  it("keeps the user's input while a create has no 2xx: the body is left editable and resent identical on retry", async () => {
    await readyBoot();
    const gate = deferred();
    fake.on('POST', CREATE_PATH, networkError(), gate);
    const body = { programCode: 'HAVEN', content: { mrn: 'TEST-0001', overallComment: 'Fictional draft text.' }, activeSeconds: 95 };
    const copy = structuredClone(body);
    const intent = send('create', CREATE_PATH, body, NEW_REF);
    await flush();

    expect(entry(intent.key)).toMatchObject({ action: 'create', entityRef: NEW_REF, state: 'failed', retryable: true });
    expect(body).toEqual(copy);
    expect(Object.isFrozen(body)).toBe(false);
    expect(Object.isFrozen(body.content)).toBe(false);

    track(boot.intents.retry(intent.key).promise);
    await flush();
    expect(entry(intent.key).state).toBe('saving');
    expect(body).toEqual(copy);
    const requests = fake.requestsTo('POST', CREATE_PATH);
    expect(requests.map((r) => r.body)).toEqual([copy, copy]);
    gate.release(reply(201, actionBody(evaluation(EV_ID, 1))));
    await flush();
    expect(entry(intent.key).state).toBe('saved');
  });
});

describe('the server time sample of an action response', () => {
  // @spec DATA-STATUS-019
  it("sets serverOffsetMs from the primary record's updatedAtIso of an evaluation intent's response, but not from a replay", async () => {
    await readyBoot();
    await openStream();
    fake.on(
      'POST',
      CREATE_PATH,
      reply(201, actionBody(evaluation(EV_ID, 1, { updatedAtIso: isoAt(-30_000) }))),
      reply(201, actionBody(evaluation(EV_OTHER_ID, 1, { updatedAtIso: isoAt(900_000) }), { idempotentReplay: true })),
    );

    send('create', CREATE_PATH, { programCode: 'HAVEN', content: { mrn: 'TEST-0001' } }, NEW_REF);
    await flush();
    expect(boot.getSnapshot().liveStatus.serverOffsetMs).toBe(-30_000);

    send('create', CREATE_PATH, { programCode: 'HAVEN', content: { mrn: 'TEST-0002' } }, NEW_REF);
    await flush();
    expect(boot.getSnapshot().liveStatus.serverOffsetMs).toBe(-30_000);

    // A heartbeat still samples as before.
    sources.latest().emit('heartbeat', heartbeatEvent(isoAt(12_000)));
    await flush();
    expect(boot.getSnapshot().liveStatus.serverOffsetMs).toBe(12_000);
  });

  // @spec DATA-STATUS-028
  it("sets lastSavedAtIso on the server's clock: the record's updatedAtIso for a fresh answer, server-adjusted browser time for an answer with no record", async () => {
    await readyBoot();
    await openStream();
    // The server clock runs two hours behind the browser (a frozen showcase clock).
    const serverSaved = isoAt(-7_200_000);
    fake.on('POST', UPDATE_PATH, ok(EV_ID, 4, { updatedAtIso: serverSaved }), reply(200, { data: null, effects: { created: [], changed: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 44, auditEventIds: [], idempotentReplay: false } }));

    send('update', UPDATE_PATH, updateBody());
    await flush();
    expect(saveStatus().lastSavedAtIso, 'the record time, not the browser time').toBe(serverSaved);

    send('update', UPDATE_PATH, updateBody(4));
    await flush();
    const offset = boot.getSnapshot().liveStatus.serverOffsetMs;
    expect(offset).toBe(-7_200_000);
    expect(Date.parse(saveStatus().lastSavedAtIso), 'browser time plus serverOffsetMs').toBe(Date.now() + offset);
  });

  // @spec DATA-STATUS-030
  it('forgets lastSavedAtIso when every intent is discarded, so the next user starts with no saved time', async () => {
    await readyBoot();
    await openStream();
    fake.on('POST', UPDATE_PATH, ok(EV_ID, 4));
    send('update', UPDATE_PATH, updateBody());
    await flush();
    expect(saveStatus().lastSavedAtIso).not.toBeNull();

    boot.intents.clear();
    await flush();
    expect(saveStatus()).toMatchObject({ state: 'idle', lastSavedAtIso: null, intents: {} });
  });
});

describe('a store epoch change', () => {
  // @spec DATA-LIVE-022
  it('marks every pending form intent failed and not retryable with the restore message, never resends it, and sends again only as a new intent', async () => {
    await readyBoot();
    const stream = await openStream();
    fake.on('POST', UPDATE_PATH, busy()).on('POST', SUBMIT_PATH, hang());
    fake.on('GET', '/api/bootstrap', reply(200, bootstrapWith((copy) => {
      copy.data.storeEpoch = NEW_EPOCH;
      copy.meta.storeEpoch = NEW_EPOCH;
    })));
    const failed = send('update', UPDATE_PATH, updateBody());
    const inFlight = send('submit', SUBMIT_PATH, { baseVersion: 4, configRevision: 'CFGREV-TEST-1' });
    await flush();
    expect(entry(failed.key)).toMatchObject({ state: 'failed', retryable: true });
    expect(entry(inFlight.key).state).toBe('saving');

    stream.emit('resync', resyncEvent('epoch_changed', { storeEpoch: NEW_EPOCH, storeRev: 3 }));
    await flush();
    await advance(10 * 60_000);

    for (const key of [failed.key, inFlight.key]) {
      expect(entry(key)).toMatchObject({ state: 'failed', code: 'EPOCH_CHANGED', retryable: false, message: EPOCH_CHANGED_MESSAGE });
    }
    expect(saveStatus().state).toBe('failed');
    expect(fake.requestsTo('POST', UPDATE_PATH), 'no automatic resend').toHaveLength(1);
    expect(fake.requestsTo('POST', SUBMIT_PATH)).toHaveLength(1);

    // The old key is never used again: a retry is refused unsent, and sending again is a new intent.
    fake.on('POST', UPDATE_PATH, reply(200, { ...actionBody(evaluation(EV_ID, 4)), meta: { storeEpoch: NEW_EPOCH, storeRev: 4, auditEventIds: [], idempotentReplay: false } }));
    const refused = track(boot.intents.retry(failed.key).promise);
    await flush();
    expect(refused.status).toBe('rejected');
    expect(refused.reason.code).toBe('NOT_RETRYABLE');
    expect(fake.requestsTo('POST', UPDATE_PATH)).toHaveLength(1);

    const fresh = send('update', UPDATE_PATH, updateBody());
    await flush();
    expect(fresh.key).not.toBe(failed.key);
    expect(fake.requestsTo('POST', UPDATE_PATH).map(keyOf)).toEqual([failed.key, fresh.key]);
  });
});

// Contract "C: src/data/intents.js and saveStatus": the save indicator tracks
// record writes; an intent sent without an entityRef (the notification read
// marks, which NOTIF settles silently) has no saveStatus entry.
describe('intents without an entityRef', () => {
  // @spec DATA-STATUS-003
  it('keeps a notification read mark out of saveStatus while it is still an intent of the module', async () => {
    await readyBoot();
    const path = '/api/notifications/NOTIF-01JA4M3Z8K0000000000000001/actions/markRead';
    fake.on('POST', path, networkError());
    const intent = boot.intents.submit({ action: 'markRead', path, body: { baseVersion: 2 } });
    track(intent.promise);
    await flush();

    expect(boot.intents.get(intent.key)).toMatchObject({ state: 'failed' });
    expect(saveStatus()).toMatchObject({ state: 'idle', intents: {} });
    expect(boot.intents.pendingForSignOut().map((pending) => pending.key)).toEqual([intent.key]);
  });
});
