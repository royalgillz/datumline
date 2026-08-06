// Bulk requests in the client data layer (sub-slice 5a, area A5, decision
// G103): a collection-level bulk request (POST
// /api/evaluations/actions/bulkAssignToOperations, bulkAcceptCoaching) is a
// DATA intent sent without an entityRef, which src/data/intents.js already
// leaves out of saveStatus, so the bulk result dialog is its only outcome
// surface; each applied `data.results[].record` is upserted into the cache as
// the tab's own write; and the response gives no serverOffsetMs sample.
//
// Staged under tests/_pending/unit/data/; the 5a pre-flight moves it
// unchanged to tests/unit/data/, so the imports below are relative to that
// final place.
//
// Expected behavior comes from
// docs/intent/data-platform/data-platform-design.md (Client Data Layer,
// Status data; per-item bulk response `200` with `data.results: [{ id,
// outcome, record?, error? }]`, DATA-CONC-010 and 011), the work-queues
// design (Bulk Actions: "Applied rows are never reported as a single
// unconditional success") and decision G103 in
// docs/research/slice5/decisions-5.md.
//
// Specs: DATA-STATUS-029 (G103: a bulk intent without entityRef upserts each
// applied record as an own write, with no saveStatus entry and no
// serverOffsetMs sample), with the existing specs it rests on (DATA-STATUS-003,
// the saveStatus entry per record write; DATA-STATUS-019, the serverOffsetMs
// sample from an action's primary record; DATA-CONC-011, one Idempotency-Key
// per bulk request; DATA-LIVE-025, an own write never marked changed remotely).
//
// Contract choices where no design fixes the detail:
//   - The bulk caller submits { action, path, body } with no entityRef key.
//   - The cache upsert of an applied record is the one the single-record
//     answer uses: upsert(collection, record, 'full', { own: true,
//     storeEpoch: meta.storeEpoch }).
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createBoot } from '../../../src/data/boot.js';
import { createIntents } from '../../../src/data/intents.js';
import {
  createFakeApi,
  flush,
  MY_WORK_PATH,
  reply,
  replyError,
  scriptSignedInQas,
  START_ISO,
  STORE_EPOCH,
  track,
  useBootClock,
  userId,
} from '../../helpers/server/boot-fake-api.js';
import { createBroadcastHub, createFakeEventSources, createLockRegistry, liveBootOptions, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const BULK_PATH = '/api/evaluations/actions/bulkAssignToOperations';
const EV_APPLIED = 'EV-1034';
const EV_FAILED = 'EV-1035';
const EV_ALSO_APPLIED = 'EV-1036';
const OPS_USER_ID = userId(5);
const MY_WORK_BODY = Object.freeze({ data: { items: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } });

function isoAt(msFromStart) {
  return new Date(Date.parse(START_ISO) + msFromStart).toISOString();
}

function evaluation(id, version, extra = {}) {
  return { id, version, status: 'submitted', programCode: 'HAVEN', updatedAtIso: START_ISO, ...extra };
}

function bulkBody() {
  return {
    items: [
      { id: EV_APPLIED, baseVersion: 3 },
      { id: EV_FAILED, baseVersion: 2 },
      { id: EV_ALSO_APPLIED, baseVersion: 5 },
    ],
    assignedOpsUserId: OPS_USER_ID,
  };
}

/** A per-item bulk response: two applied (records answered at `updatedAtIso`), one failed. */
function bulkResponse(updatedAtIso = START_ISO, { idempotentReplay = false } = {}) {
  return {
    data: {
      results: [
        { id: EV_APPLIED, outcome: 'applied', record: evaluation(EV_APPLIED, 4, { status: 'assigned_ops', updatedAtIso }) },
        {
          id: EV_FAILED,
          outcome: 'failed',
          error: { code: 'BULK_ITEM_NOT_ELIGIBLE', message: 'This evaluation is no longer awaiting review.', fields: {}, details: {} },
        },
        { id: EV_ALSO_APPLIED, outcome: 'applied', record: evaluation(EV_ALSO_APPLIED, 6, { status: 'assigned_ops', updatedAtIso }) },
      ],
    },
    meta: { storeEpoch: STORE_EPOCH, storeRev: 43, auditEventIds: [], idempotentReplay },
  };
}

const submitBulk = (intents) => intents.submit({ action: 'bulkAssignToOperations', path: BULK_PATH, body: bulkBody() });

describe('a bulk request as a DATA intent without entityRef (createIntents)', () => {
  function setup(post) {
    const api = { post: vi.fn(post) };
    const cache = { upsert: vi.fn() };
    const statuses = [];
    const intents = createIntents({ api, cache, onChange: (status) => statuses.push(status) });
    return { api, cache, statuses, intents };
  }

  // @spec DATA-STATUS-003, DATA-CONC-011
  it('sends the bulk body once with one new UUID v4 Idempotency-Key and resolves to the per-item results', async () => {
    const response = bulkResponse();
    const { api, intents } = setup(() => Promise.resolve(response));
    const { key, promise } = submitBulk(intents);
    expect(key).toMatch(UUID_V4);
    await expect(promise).resolves.toBe(response);
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.post).toHaveBeenCalledWith(BULK_PATH, bulkBody(), { idempotencyKey: key });
  });

  // @spec DATA-STATUS-029, DATA-STATUS-003
  it('adds no saveStatus entry while it is out or after a 200 that lists a failed item, so the top bar never reads "Saved"', async () => {
    let answer;
    const { statuses, intents } = setup(() => new Promise((resolve) => (answer = resolve)));
    const { promise } = submitBulk(intents);
    for (const status of statuses) {
      expect(status.intents).toEqual({});
      expect(status.state).toBe('idle');
    }
    answer(bulkResponse());
    await promise;
    expect(statuses.length).toBeGreaterThan(0);
    const last = statuses.at(-1);
    expect(last.intents).toEqual({});
    expect(last.state).toBe('idle');
    expect(last.lastSavedAtIso).toBeNull();
  });

  // @spec DATA-STATUS-003
  it('adds no saveStatus entry when the bulk request itself fails, and hands the failure to its caller', async () => {
    const { statuses, intents } = setup(() => Promise.reject(Object.assign(new Error('The data store is busy. Try again.'), { code: 'STORE_BUSY', status: 503 })));
    const { promise } = submitBulk(intents);
    await expect(promise).rejects.toMatchObject({ code: 'STORE_BUSY' });
    for (const status of statuses) expect(status.intents).toEqual({});
    expect(statuses.at(-1).state).toBe('idle');
  });

  // @spec DATA-STATUS-029, DATA-LIVE-025
  it('upserts each applied record into the cache as an own write under the response epoch, and nothing for a failed item', async () => {
    const response = bulkResponse();
    const { cache, intents } = setup(() => Promise.resolve(response));
    await submitBulk(intents).promise;
    const [applied, , alsoApplied] = response.data.results;
    expect(cache.upsert).toHaveBeenCalledTimes(2);
    expect(cache.upsert).toHaveBeenCalledWith('evaluations', applied.record, 'full', expect.objectContaining({ own: true, storeEpoch: STORE_EPOCH }));
    expect(cache.upsert).toHaveBeenCalledWith('evaluations', alsoApplied.record, 'full', expect.objectContaining({ own: true, storeEpoch: STORE_EPOCH }));
    for (const call of cache.upsert.mock.calls) expect(call[1].id).not.toBe(EV_FAILED);
  });

  // @spec DATA-STATUS-029, DATA-LIVE-025
  it('upserts nothing when every item failed', async () => {
    const response = bulkResponse();
    response.data.results = response.data.results.map((r) => ({ id: r.id, outcome: 'failed', error: { code: 'BULK_ITEM_NOT_ELIGIBLE', message: 'Not eligible.', fields: {}, details: {} } }));
    const { cache, intents } = setup(() => Promise.resolve(response));
    await submitBulk(intents).promise;
    expect(cache.upsert).not.toHaveBeenCalled();
  });
});

describe('a bulk request through the boot', () => {
  let fake;
  let boot;

  async function readyBoot() {
    fake = createFakeApi();
    scriptSignedInQas(fake);
    fake.on('POST', MY_WORK_PATH, reply(200, MY_WORK_BODY));
    scriptLiveRoutes(fake);
    boot = createBoot(liveBootOptions({ fake, hub: createBroadcastHub(), sources: createFakeEventSources(), locks: createLockRegistry().managerFor('A') }));
    track(boot.start());
    await flush();
    expect(boot.getSnapshot().state).toBe('ready');
  }

  beforeEach(() => {
    useBootClock();
  });

  afterEach(() => {
    boot?.dispose();
    boot = undefined;
    vi.useRealTimers();
  });

  // @spec DATA-STATUS-029, DATA-STATUS-019
  it('takes no serverOffsetMs sample from the applied records of a bulk response', async () => {
    await readyBoot();
    const before = boot.getSnapshot().liveStatus.serverOffsetMs;
    fake.on('POST', BULK_PATH, reply(200, bulkResponse(isoAt(-90_000))));
    track(boot.intents.submit({ action: 'bulkAssignToOperations', path: BULK_PATH, body: bulkBody() }).promise);
    await flush();
    expect(boot.getSnapshot().liveStatus.serverOffsetMs).toBe(before);
  });

  // @spec DATA-STATUS-029, DATA-STATUS-003
  it('leaves the boot saveStatus idle with no entry and no last-saved time after a bulk request', async () => {
    await readyBoot();
    fake.on('POST', BULK_PATH, reply(200, bulkResponse()));
    const sent = boot.intents.submit({ action: 'bulkAssignToOperations', path: BULK_PATH, body: bulkBody() });
    track(sent.promise);
    await flush();
    expect(boot.getSnapshot().saveStatus).toMatchObject({ state: 'idle', lastSavedAtIso: null, intents: {} });
    expect(fake.requests.filter((r) => r.path === BULK_PATH).map((r) => r.headers['idempotency-key'])).toEqual([sent.key]);
  });

  // @spec DATA-STATUS-029, DATA-LIVE-025
  it('caches each applied record as an own write: an open view holding one is never marked changed remotely', async () => {
    await readyBoot();
    const heldPath = `/api/evaluations/${EV_APPLIED}`;
    boot.cache.upsert('evaluations', evaluation(EV_APPLIED, 3), 'full');
    boot.cache.holdRecord(heldPath);
    fake.on('POST', BULK_PATH, reply(200, bulkResponse()));
    track(boot.intents.submit({ action: 'bulkAssignToOperations', path: BULK_PATH, body: bulkBody() }).promise);
    await flush();

    expect(boot.cache.changedRemotely(heldPath)).toBeNull();
    expect(boot.cache.getRecord('evaluations', EV_ALSO_APPLIED)).toMatchObject({ id: EV_ALSO_APPLIED, version: 6, status: 'assigned_ops' });
    expect(boot.cache.getRecord('evaluations', EV_FAILED)).toBeUndefined();

    boot.cache.releaseRecord(heldPath);
    expect(boot.cache.getRecord('evaluations', EV_APPLIED)).toMatchObject({ version: 4, status: 'assigned_ops' });
  });
});
