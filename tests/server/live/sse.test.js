// @vitest-environment node
// Live stream mechanics (sub-slice 2a; data-platform design: Shared
// conventions, Live update events; Live Updates; System Health; Module Map:
// server/live/event-bus.js and server/live/sse.js).
//
// The event bus and the live hub's factory are tested on their own. Stream
// behavior that needs commits, health and shutdown runs on the in-process
// server (startTestServer: 127.0.0.1, ephemeral port, temporary store
// directory, manual clock, TEST_TIMINGS with the heartbeat at 100 ms) with the
// fixture component and the stub IAM. Per-subscriber filtering, replay and
// resync over HTTP are in tests/api/platform/events.test.js.
//
// Visibility: the stub IAM's canSee follows canSeeRule below. Administrators
// see everything; other users see a widget of their own program that is not
// tagged "hidden", and every record of any other collection.
//
// Module contracts this file relies on (data-platform design, Module Map), each read in one place below:
//   - createEventBus().subscribe(listener) returns a function that ends the
//     subscription;
//   - GET /api/admin/health returns the panel bare or under `data` (adminLive);
//   - repo.storeRev() and repo.list() may be sync or async (awaited), and
//     repo.list resolves to an array or to { items } (toArray);
//   - a test component may register the collections `notificationLedger` and
//     `slaOwnerEpisodes` (with the NLG and SOE prefixes) so a fixture action can
//     write to them before NOTIF and SLA exist (withBookkeepingWrites).
//
// Test data only: no record holds PHI.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createManualClock } from '../../../server/clock.js';
import { createChangeLog } from '../../../server/live/change-log.js';
import { createEventBus } from '../../../server/live/event-bus.js';
import { createLiveHub } from '../../../server/live/sse.js';

import { createFaultyFs } from '../../helpers/server/faulty-fs.js';
import { createFixtureComponent, createStubIam, createStubNotify, gadgetSchema } from '../../helpers/server/fixture-component.js';
import { buildDocument, resetBuilderIds, TEST_STORE_EPOCH, TEST_USER } from '../../helpers/server/record-builders.js';
import { closeAllTestServers, dataComponent, startTestServer } from '../../helpers/server/test-server.js';
import { START_ISO, TEST_TIMINGS } from '../../helpers/server/timings.js';

const ADMIN = TEST_USER.admin;
const QAS = TEST_USER.qas;
const HIDDEN_TAG = 'hidden';
const EVENT_NAMES = ['change', 'heartbeat', 'session', 'system', 'resync'];
const BOOKKEEPING_MARK = 'bookkeeping';
const OTHER_EPOCH = '01JA4M2Q7X9K3T5V8B0C6D1E2G';

// ---------------------------------------------------------------------------
// Local helpers (the module contracts are read here)

const openStreams = new Set();

function canSeeRule(actor, collection, record) {
  if (!record) return false;
  if (actor?.isAdministrator) return true;
  if (collection !== 'widgets') return true;
  const programs = new Set(actor?.programCodes ?? []);
  return programs.has(record.programCode) && !(record.tags ?? []).includes(HIDDEN_TAG);
}

function stubIam() {
  return createStubIam({ canSee: (actor, collection, record) => canSeeRule(actor, collection, record) });
}

async function start(opts = {}) {
  const iam = opts.iam ?? stubIam();
  return startTestServer({ ...opts, iam });
}

async function open(server, userId, options) {
  const stream = await server.events(userId, options);
  openStreams.add(stream);
  return stream;
}

function toArray(result) {
  if (Array.isArray(result)) return result;
  return result?.items ?? result?.data ?? [];
}

async function adminLive(server) {
  const res = await server.api.get('/api/admin/health');
  expect(res.status).toBe(200);
  return (res.body?.data ?? res.body).live;
}

async function appVersionOf(server) {
  const res = await server.api.get('/api/health');
  expect(res.status).toBe(200);
  return res.body.appVersion;
}

async function waitUntil(predicate, { timeoutMs = 3000, intervalMs = 10 } = {}) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    if (await predicate()) return;
    if (Date.now() > until) throw new Error(`Condition not met within ${timeoutMs} ms.`);
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

let codeSeq = 0;

function nextCode() {
  codeSeq += 1;
  return `S${String(codeSeq).padStart(3, '0')}`;
}

async function createWidget(api, overrides = {}) {
  return api.create('widgets', { code: nextCode(), name: 'Live widget', ...overrides });
}

async function createGadget(api, name = 'Live gadget') {
  const res = await api.create('gadgets', { name });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res;
}

function isStoreTmp(path) {
  return typeof path === 'string' && path.includes('data.json.tmp');
}

/** The change event a stream received for one commit (by SSE id). */
function changeFor(stream, storeRev, timeoutMs = 2000) {
  return stream.waitFor((e) => e.event === 'change' && e.id === `${TEST_STORE_EPOCH}:${storeRev}`, timeoutMs);
}

/**
 * Wraps the fixture so that:
 *   - creating a gadget whose name starts with BOOKKEEPING_MARK also inserts a
 *     notificationLedger entry and an slaOwnerEpisodes record in the same
 *     transaction;
 *   - the widgets `setSecret` action writes only those two records and an
 *     audit event (no participant, no published collection).
 * Both collections use the fixture's gadget record schema.
 */
function withBookkeepingWrites(fixture) {
  async function writeBookkeeping(tx) {
    const ledgerId = await tx.allocateId('NLG');
    await tx.insert('notificationLedger', { id: ledgerId, name: 'Ledger entry', widgetId: null });
    const episodeId = await tx.allocateId('SOE');
    await tx.insert('slaOwnerEpisodes', { id: episodeId, name: 'Owner episode', widgetId: null });
    return { ledgerId, episodeId };
  }
  return {
    key: fixture.key,
    register(platform) {
      const proxy = new Proxy(platform, {
        get(target, prop) {
          const value = Reflect.get(target, prop, target);
          if (prop === 'action') {
            return (def) => {
              if (def.collection === 'gadgets' && def.name === 'create') {
                return target.action({
                  ...def,
                  handler: async (tx, ctx) => {
                    const result = await def.handler(tx, ctx);
                    if (ctx.input.name.startsWith(BOOKKEEPING_MARK)) await writeBookkeeping(tx);
                    return result;
                  },
                });
              }
              if (def.collection === 'widgets' && def.name === 'setSecret') {
                return target.action({
                  ...def,
                  handler: async (tx) => {
                    const { ledgerId } = await writeBookkeeping(tx);
                    await tx.appendAudit({
                      action: 'notification_ledger_entry.created',
                      entityType: 'notification_ledger_entry',
                      entityId: ledgerId,
                      programCode: null,
                      details: {},
                    });
                    return { primary: null, data: { changed: true } };
                  },
                });
              }
              return target.action(def);
            };
          }
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
      fixture.register(proxy);
      platform.prefix('NLG', { owner: 'NOTIF', record: 'Notification ledger entry' });
      platform.prefix('SOE', { owner: 'SLA', record: 'SLA missing-owner episode record' });
      const plain = { softDelete: false, appendOnly: false, appendOnlyArrays: [], immutableElements: {}, naturalKeys: [], references: {} };
      platform.collection('notificationLedger', { ...plain, owner: 'NOTIF', schema: gadgetSchema, idKind: 'NLG' });
      platform.collection('slaOwnerEpisodes', { ...plain, owner: 'SLA', schema: gadgetSchema, idKind: 'SOE' });
    },
  };
}

beforeEach(() => {
  resetBuilderIds();
  codeSeq = 0;
});

afterEach(async () => {
  for (const stream of openStreams) stream.close();
  openStreams.clear();
  await closeAllTestServers();
});

// ---------------------------------------------------------------------------

describe('createEventBus', () => {
  // @spec DATA-LIVE-005
  it('delivers each published event to every subscriber in publish order', async () => {
    const bus = createEventBus();
    const first = [];
    const second = [];
    bus.subscribe((event) => first.push(event));
    bus.subscribe((event) => second.push(event));
    const a = { kind: 'commit', storeRev: 1 };
    const b = { kind: 'commit', storeRev: 2 };
    bus.publish(a);
    bus.publish(b);
    await new Promise((r) => setTimeout(r, 0));
    expect(first).toEqual([a, b]);
    expect(second).toEqual([a, b]);
  });

  // @spec DATA-LIVE-005
  it('stops delivering to a listener once its subscription ends', async () => {
    const bus = createEventBus();
    const kept = [];
    const dropped = [];
    bus.subscribe((event) => kept.push(event));
    const unsubscribe = bus.subscribe((event) => dropped.push(event));
    bus.publish({ storeRev: 1 });
    await new Promise((r) => setTimeout(r, 0));
    unsubscribe();
    bus.publish({ storeRev: 2 });
    await new Promise((r) => setTimeout(r, 0));
    expect(kept.map((e) => e.storeRev)).toEqual([1, 2]);
    expect(dropped.map((e) => e.storeRev)).toEqual([1]);
  });
});

describe('createLiveHub', () => {
  // @spec DATA-LIVE-001, DATA-LIVE-034
  it('offers the events and changes handlers and starts with no open connections', async () => {
    const clock = createManualClock(START_ISO);
    const changeLog = createChangeLog({ maxCommits: 5000, minMinutes: 60, clock, storeEpoch: TEST_STORE_EPOCH, storeRev: 0 });
    const hub = createLiveHub({ changeLog, bus: createEventBus(), canSee: () => true, clock, timings: TEST_TIMINGS });
    expect(typeof hub.eventsHandler).toBe('function');
    expect(typeof hub.changesHandler).toBe('function');
    expect(hub.connectionCount()).toBe(0);
    await hub.closeAll('shutting_down');
    expect(hub.connectionCount()).toBe(0);
  });
});

describe('heartbeat', () => {
  // @spec DATA-LIVE-007
  it('sends every subscriber a heartbeat { storeEpoch, storeRev, atIso } at the heartbeat interval', async () => {
    const server = await start();
    const storeRev = await server.repo.storeRev();
    const startedAt = Date.now();
    const admin = await open(server, ADMIN.id);
    const qas = await open(server, QAS.id);

    const adminBeats = [];
    for (let i = 0; i < 3; i += 1) adminBeats.push(await admin.next('heartbeat', 2000));
    // Three beats 100 ms apart span at least two intervals.
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(2 * TEST_TIMINGS.heartbeatMs - 20);

    const qasBeats = [];
    for (let i = 0; i < 3; i += 1) qasBeats.push(await qas.next('heartbeat', 2000));
    for (const beat of [...adminBeats, ...qasBeats]) {
      expect(beat.data).toEqual({ storeEpoch: TEST_STORE_EPOCH, storeRev, atIso: START_ISO });
    }
  });

  // @spec DATA-LIVE-007
  it('carries the storeRev of the latest commit and the server clock time', async () => {
    const server = await start();
    const stream = await open(server, QAS.id);
    const created = await createWidget(server.api);
    expect(created.status).toBe(201);
    const rev = created.body.meta.storeRev;
    server.clock.advance(5 * 60 * 1000);
    const expectedIso = server.clock.nowIso();

    const beat = await stream.waitFor((e) => e.event === 'heartbeat' && e.data?.storeRev === rev && e.data?.atIso === expectedIso, 2000);
    expect(beat.data).toEqual({ storeEpoch: TEST_STORE_EPOCH, storeRev: rev, atIso: expectedIso });
    expect(expectedIso).toBe('2026-10-05T14:05:00.000Z');
  });
});

describe('system events', () => {
  // @spec DATA-LIVE-009
  it('sends every subscriber system degraded when a store write fails and system ok when the next write succeeds', async () => {
    const fs = createFaultyFs();
    const server = await start({ fs });
    const appVersion = await appVersionOf(server);
    const streams = [await open(server, ADMIN.id), await open(server, QAS.id)];

    fs.setFail('rename', { code: 'ENOSPC', times: 1, match: isStoreTmp });
    const failed = await createWidget(server.api);
    expect(failed.status).toBe(503);
    expect(failed.body.error.code).toBe('STORE_WRITE_FAILED');

    const degradedAt = [];
    for (const stream of streams) {
      const event = await stream.waitFor((e) => e.event === 'system' && e.data?.state === 'degraded', 2000);
      expect(event.data).toEqual({ state: 'degraded', appVersion, storeEpoch: TEST_STORE_EPOCH });
      degradedAt.push(stream.events.indexOf(event));
    }

    const ok = await createWidget(server.api);
    expect(ok.status).toBe(201);
    for (const [i, stream] of streams.entries()) {
      const event = await stream.waitFor((e) => e.event === 'system' && e.data?.state === 'ok' && stream.events.indexOf(e) > degradedAt[i], 2000);
      expect(event.data).toEqual({ state: 'ok', appVersion, storeEpoch: TEST_STORE_EPOCH });
    }
    for (const stream of streams) {
      const states = stream.events.filter((e) => e.event === 'system').map((e) => e.data.state);
      expect(states).not.toContain('unavailable');
    }
  });

  // @spec DATA-LIVE-009
  it('sends system shutting_down to every subscriber when the server closes, then ends the stream', async () => {
    const server = await start();
    const appVersion = await appVersionOf(server);
    const streams = [await open(server, ADMIN.id), await open(server, QAS.id)];

    await server.close();

    for (const stream of streams) {
      const event = await stream.waitFor((e) => e.event === 'system' && e.data?.state === 'shutting_down', 2000);
      expect(event.data).toEqual({ state: 'shutting_down', appVersion, storeEpoch: TEST_STORE_EPOCH });
      await expect(stream.next('change', 1000)).rejects.toThrow(/closed/);
      const states = stream.events.filter((e) => e.event === 'system').map((e) => e.data.state);
      expect(states).not.toContain('unavailable');
    }
  });
});

describe('change log on the server', () => {
  // @spec DATA-LIVE-014
  it('appends one entry per successful commit and none for a request that commits nothing', async () => {
    const server = await start();
    const before = await adminLive(server);
    expect(before.changeLogSize).toBe(0);

    const first = await createWidget(server.api);
    expect(first.status).toBe(201);
    const firstRev = first.body.meta.storeRev;
    const second = await createGadget(server.api);
    expect(second.body.meta.storeRev).toBe(firstRev + 1);

    let live = await adminLive(server);
    expect(live.changeLogSize).toBe(2);
    expect(live.oldestBufferedRev).toBe(firstRev);

    // Same name: the handler changes nothing, so nothing commits.
    const unchanged = await server.api.action('widgets', first.body.data.id, 'update', { baseVersion: 1, name: 'Live widget' });
    expect(unchanged.status).toBe(200);
    live = await adminLive(server);
    expect(live.changeLogSize).toBe(2);
    expect(await server.repo.storeRev()).toBe(firstRev + 1);
  });

  // @spec DATA-LIVE-014, DATA-LIVE-005
  it('appends nothing and publishes no change when the store write fails', async () => {
    const fs = createFaultyFs();
    const server = await start({ fs });
    const stream = await open(server, ADMIN.id);
    const sizeBefore = (await adminLive(server)).changeLogSize;

    fs.setFail('rename', { code: 'ENOSPC', times: 1, match: isStoreTmp });
    const failed = await createWidget(server.api);
    expect(failed.status).toBe(503);
    expect((await adminLive(server)).changeLogSize).toBe(sizeBefore);

    const gadget = await createGadget(server.api);
    const first = await stream.next('change', 2000);
    expect(first.id).toBe(`${TEST_STORE_EPOCH}:${gadget.body.meta.storeRev}`);
    expect(first.data.changes).toEqual([{ collection: 'gadgets', id: gadget.body.data.id, version: 1, op: 'created' }]);
    expect((await adminLive(server)).changeLogSize).toBe(sizeBefore + 1);
  });
});

describe('unpublished collections', () => {
  // @spec DATA-LIVE-016
  it('publishes no refs for the audit event and idempotency record a widget create writes', async () => {
    const server = await start();
    const stream = await open(server, ADMIN.id);
    const created = await createWidget(server.api);
    expect(created.status).toBe(201);
    expect(created.body.meta.auditEventIds).toHaveLength(1);

    const event = await changeFor(stream, created.body.meta.storeRev);
    expect(event.data.changes).toEqual([{ collection: 'widgets', id: created.body.data.id, version: 1, op: 'created' }]);
    const collections = stream.events.filter((e) => e.event === 'change').flatMap((e) => e.data.changes.map((c) => c.collection));
    expect(collections).not.toContain('auditEvents');
    expect(collections).not.toContain('idempotencyRecords');
  });

  // @spec DATA-LIVE-016
  it('publishes no refs for notificationLedger and slaOwnerEpisodes written in the same commit as a published record', async () => {
    const fixture = createFixtureComponent();
    const iam = stubIam();
    const notify = createStubNotify();
    const server = await start({
      fixture,
      iam,
      notify,
      components: [dataComponent, iam.component, notify.component, withBookkeepingWrites(fixture)],
      store: buildDocument({ notificationLedger: [], slaOwnerEpisodes: [] }),
    });
    const admin = await open(server, ADMIN.id);
    const qas = await open(server, QAS.id);

    const gadget = await createGadget(server.api, `${BOOKKEEPING_MARK} gadget`);
    expect(toArray(await server.repo.list('notificationLedger', {}))).toHaveLength(1);
    expect(toArray(await server.repo.list('slaOwnerEpisodes', {}))).toHaveLength(1);

    for (const stream of [admin, qas]) {
      const event = await changeFor(stream, gadget.body.meta.storeRev);
      expect(event.data.changes).toEqual([{ collection: 'gadgets', id: gadget.body.data.id, version: 1, op: 'created' }]);
    }
  });

  // @spec DATA-LIVE-016
  it('sends no change event for a commit that writes only unpublished collections', async () => {
    const fixture = createFixtureComponent();
    const iam = stubIam();
    const notify = createStubNotify();
    const server = await start({
      fixture,
      iam,
      notify,
      components: [dataComponent, iam.component, notify.component, withBookkeepingWrites(fixture)],
      store: buildDocument({ notificationLedger: [], slaOwnerEpisodes: [] }),
    });
    const admin = await open(server, ADMIN.id);
    const revBefore = await server.repo.storeRev();

    const bookkeeping = await server.api.bulk('widgets', 'setSecret', { secret: 'not-a-real-secret' });
    expect(bookkeeping.status).toBe(200);
    expect(await server.repo.storeRev()).toBe(revBefore + 1);
    expect(toArray(await server.repo.list('notificationLedger', {}))).toHaveLength(1);

    const gadget = await createGadget(server.api);
    const first = await admin.next('change', 2000);
    expect(first.id).toBe(`${TEST_STORE_EPOCH}:${gadget.body.meta.storeRev}`);
    expect(first.data.changes).toEqual([{ collection: 'gadgets', id: gadget.body.data.id, version: 1, op: 'created' }]);
    const refs = admin.events.filter((e) => e.event === 'change').flatMap((e) => e.data.changes);
    for (const name of ['auditEvents', 'idempotencyRecords', 'notificationLedger', 'slaOwnerEpisodes']) {
      expect(refs.map((r) => r.collection)).not.toContain(name);
    }
  });
});

describe('event names', () => {
  // @spec DATA-LIVE-013
  it('sends only change, heartbeat, session, system and resync events', async () => {
    const fs = createFaultyFs();
    const server = await start({ fs });
    const admin = await open(server, ADMIN.id);
    const qas = await open(server, QAS.id);

    const created = await createWidget(server.api);
    const id = created.body.data.id;
    await changeFor(qas, created.body.meta.storeRev);
    const hidden = await server.api.action('widgets', id, 'update', { baseVersion: 1, tags: [HIDDEN_TAG] });
    expect(hidden.status).toBe(200);
    await changeFor(qas, hidden.body.meta.storeRev);
    await qas.next('heartbeat', 2000);

    fs.setFail('rename', { code: 'ENOSPC', times: 1, match: isStoreTmp });
    expect((await createWidget(server.api)).status).toBe(503);
    await admin.waitFor((e) => e.event === 'system' && e.data?.state === 'degraded', 2000);

    const resynced = await open(server, QAS.id, { lastEventId: `${OTHER_EPOCH}:1` });
    await resynced.next('resync', 2000);

    const deleted = await server.api.action('widgets', id, 'softDelete', { baseVersion: 2, reason: 'Test cleanup.' });
    expect(deleted.status).toBe(200);
    await changeFor(admin, deleted.body.meta.storeRev);

    await server.close();
    await admin.waitFor((e) => e.event === 'system' && e.data?.state === 'shutting_down', 2000);

    const all = [...admin.events, ...qas.events, ...resynced.events];
    const names = new Set(all.map((e) => e.event));
    for (const name of names) expect(EVENT_NAMES).toContain(name);
    for (const name of ['change', 'heartbeat', 'system', 'resync']) expect(names.has(name)).toBe(true);
  });
});

describe('connection count', () => {
  // @spec DATA-LIVE-034
  it('reports the number of open streams in Administrator health as live.sseConnections', async () => {
    const server = await start();
    expect((await adminLive(server)).sseConnections).toBe(0);

    const admin = await open(server, ADMIN.id);
    const qas = await open(server, QAS.id);
    await waitUntil(async () => (await adminLive(server)).sseConnections === 2);

    qas.close();
    await waitUntil(async () => (await adminLive(server)).sseConnections === 1);

    // A request refused before the stream opens is not a connection.
    const refused = await open(server, null);
    expect(refused.response.status).toBe(401);
    expect((await adminLive(server)).sseConnections).toBe(1);

    admin.close();
    await waitUntil(async () => (await adminLive(server)).sseConnections === 0);
  });
});
