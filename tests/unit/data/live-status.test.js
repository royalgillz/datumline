// Unit tests for liveStatus, the server time offset and client health
// (sub-slice 3b, area B2): the client data layer's live status object, its
// stale flag, serverOffsetMs and the server-adjusted current time, and the
// client health object with its version check.
//
// Staged under tests/_pending/unit/data/; the 3b pre-flight moves it unchanged
// to tests/unit/data/, so the imports below are relative to that final place.
//
// Expected behavior comes from docs/intent/data-platform/data-platform-design.md
// (Client Data Layer, Status data: the liveStatus shape, lastConfirmedAtIso,
// stale after 120 s, serverOffsetMs from heartbeat.atIso and from the primary
// record's updatedAtIso in each action response that is not an idempotent
// replay, 0 until the first sample, client health for #14 and the version
// mismatch), docs/intent/sla/sla-design.md (the browser runs SLA logic against
// server time) and decision G39 in docs/research/slice3/decisions-3.md (slice 3
// builds liveStatus, client health and the server offset; saveStatus stays
// slice 4).
//
// Module contract under test:
//   createBoot({ fetch, BroadcastChannel, EventSource, locks, reload }) as in
//     live-client.test.js; the snapshot keeps loadStatus, saveStatus and
//     liveStatus and adds clientHealth { clientAppVersion, serverAppVersion,
//     versionMismatch, bootedAtIso, lastSuccessfulLoadAtIso,
//     lastSuccessfulSaveAtIso, lastSyncError, liveStatus }, whose liveStatus is
//     the snapshot's liveStatus. clientAppVersion is APP_VERSION of
//     src/ui/brand.js (the build's package version).
//   boot.post(path, body, { idempotencyKey }) is the one path every create and
//     action takes (intents.js sends through it), so the offset is sampled there.
//   serverNowMs(liveStatus) in src/data/status.js: browser time plus
//     liveStatus.serverOffsetMs, in epoch milliseconds, the "now" client code
//     uses to compare a stored instant with the current time.
//
// Vitest project 'ui' (jsdom), fake timers at START_ISO. Test data only.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createBoot } from '../../../src/data/boot.js';
import { serverNowMs } from '../../../src/data/status.js';
import { APP_VERSION } from '../../../src/ui/brand.js';
import {
  bootstrapWith,
  createFakeApi,
  flush,
  reply,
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
  systemEvent,
} from '../../helpers/ui/fake-event-source.js';

const MY_WORK_PATH = '/api/work-items/queries/myWork';
const MY_WORK_BODY = Object.freeze({
  data: { items: [] },
  meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null },
});
const NOTIF_ID = 'NOTIF-01JA4M3Z8K0000000000000001';
const MARK_READ_PATH = `/api/notifications/${NOTIF_ID}/actions/markRead`;
const KEY_ONE = '9f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f';
const KEY_TWO = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const LIVE_STATUS_KEYS = ['isLeader', 'lastConfirmedAtIso', 'serverOffsetMs', 'stale', 'state', 'storeEpoch', 'storeRev'];
const HEALTH_KEYS = [
  'bootedAtIso',
  'clientAppVersion',
  'lastSuccessfulLoadAtIso',
  'lastSuccessfulSaveAtIso',
  'lastSyncError',
  'liveStatus',
  'serverAppVersion',
  'versionMismatch',
];

function isoAt(msFromStart) {
  return new Date(Date.parse(START_ISO) + msFromStart).toISOString();
}

function markReadResponse(updatedAtIso, { idempotentReplay = false } = {}) {
  return {
    data: { id: NOTIF_ID, version: 3, recipientUserId: 'USR-01JA4M3Z8K0000000000000001', readAtIso: updatedAtIso, updatedAtIso },
    effects: { created: [], changed: [] },
    meta: { storeEpoch: STORE_EPOCH, storeRev: 43, auditEventIds: [], idempotentReplay },
  };
}

let fake;
let sources;
let boot;

async function readyBoot({ appVersion = APP_VERSION, locks = createLockRegistry().managerFor('A'), bootstrapAtIso, onSnapshot } = {}) {
  fake = createFakeApi();
  scriptSignedInQas(fake, {
    bootstrap: reply(200, bootstrapWith((copy) => {
      copy.data.appVersion = appVersion;
      if (bootstrapAtIso) copy.meta.atIso = bootstrapAtIso;
    })),
  });
  fake.on('POST', MY_WORK_PATH, reply(200, MY_WORK_BODY));
  scriptLiveRoutes(fake);
  sources = createFakeEventSources();
  boot = createBoot(liveBootOptions({ fake, hub: createBroadcastHub(), sources, locks }));
  if (onSnapshot) boot.subscribe(() => onSnapshot(boot.getSnapshot()));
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

const live = () => boot.getSnapshot().liveStatus;

beforeEach(() => {
  useBootClock();
});

afterEach(() => {
  boot?.dispose();
  boot = undefined;
  vi.useRealTimers();
});

describe('three status objects', () => {
  // @spec DATA-STATUS-001
  it('publishes loadStatus, saveStatus and liveStatus as separate objects, and a liveStatus change leaves the other two as they were', async () => {
    await readyBoot();
    const before = boot.getSnapshot();
    expect(before.liveStatus).not.toBe(before.loadStatus);
    expect(before.liveStatus).not.toBe(before.saveStatus);
    expect(before.saveStatus).not.toBe(before.loadStatus);

    await openStream();
    const after = boot.getSnapshot();
    expect(after.liveStatus.state).toBe('live');
    expect(after.liveStatus).not.toBe(before.liveStatus);
    expect(after.loadStatus).toBe(before.loadStatus);
    expect(after.saveStatus).toBe(before.saveStatus);
  });
});

describe('liveStatus', () => {
  // @spec DATA-STATUS-004
  it('has the shape { state, lastConfirmedAtIso, storeEpoch, storeRev, isLeader, stale, serverOffsetMs } through connecting, live, reconnecting and polling', async () => {
    await readyBoot();
    const seen = [];
    const record = () => {
      const status = live();
      expect(Object.keys(status).sort()).toEqual(LIVE_STATUS_KEYS);
      expect(Object.isFrozen(status)).toBe(true);
      seen.push(status.state);
    };

    record();
    expect(live().state).toBe('connecting');

    const stream = await openStream();
    record();
    expect(live().state).toBe('live');

    const { payload, id } = changeEvent(43, [{ collection: 'evaluations', id: 'EV-7001', version: 2, op: 'updated' }]);
    stream.emit('change', payload, { id });
    await flush();
    record();
    expect(live()).toMatchObject({ storeEpoch: STORE_EPOCH, storeRev: 43, isLeader: true });

    stream.drop();
    await flush();
    record();
    expect(live().state).toBe('reconnecting');

    await vi.advanceTimersByTimeAsync(61_000);
    await flush();
    record();
    expect(live().state).toBe('polling');

    expect(new Set(seen)).toEqual(new Set(['connecting', 'live', 'reconnecting', 'polling']));
  });

  // @spec DATA-STATUS-017
  it('sets lastConfirmedAtIso to the browser time a change or heartbeat event arrives', async () => {
    await readyBoot();
    const stream = await openStream();

    await vi.advanceTimersByTimeAsync(5_000);
    const { payload, id } = changeEvent(43, []);
    stream.emit('change', payload, { id });
    await flush();
    expect(live().lastConfirmedAtIso).toBe(isoAt(5_000));

    await vi.advanceTimersByTimeAsync(20_000);
    // The heartbeat's own atIso (server time) is not the confirmation time.
    stream.emit('heartbeat', heartbeatEvent(isoAt(3_600_000)));
    await flush();
    expect(live().lastConfirmedAtIso).toBe(isoAt(25_000));
  });

  // @spec DATA-STATUS-017
  it('sets lastConfirmedAtIso to the browser time a GET /api/changes poll succeeds', async () => {
    await readyBoot();
    const stream = await openStream();
    stream.drop();
    await flush();

    await vi.advanceTimersByTimeAsync(61_000);
    await flush();
    expect(fake.requestsTo('GET', '/api/changes')).toHaveLength(1);
    const polledAt = Date.parse(fake.requestsTo('GET', '/api/changes')[0].atIso);
    expect(Date.parse(live().lastConfirmedAtIso)).toBeGreaterThanOrEqual(polledAt);
    expect(Date.parse(live().lastConfirmedAtIso)).toBeLessThanOrEqual(Date.now());
  });

  // @spec DATA-STATUS-018
  it('is stale only while lastConfirmedAtIso is more than 120 s old', async () => {
    await readyBoot();
    const stream = await openStream();
    stream.emit('heartbeat', heartbeatEvent(START_ISO));
    await flush();
    expect(live().stale).toBe(false);

    await vi.advanceTimersByTimeAsync(119_000);
    await flush();
    expect(live().stale).toBe(false);

    await vi.advanceTimersByTimeAsync(3_000);
    await flush();
    expect(live().stale).toBe(true);

    stream.emit('heartbeat', heartbeatEvent(isoAt(122_000)));
    await flush();
    expect(live().stale).toBe(false);
  });
});

describe('server time offset', () => {
  // @spec DATA-STATUS-020
  it('holds serverOffsetMs at 0 until the first server time sample arrives', async () => {
    await readyBoot();
    expect(live().serverOffsetMs).toBe(0);
    const stream = await openStream();
    const { payload, id } = changeEvent(43, [{ collection: 'evaluations', id: 'EV-7001', version: 2, op: 'updated' }]);
    stream.emit('change', payload, { id });
    stream.emit('system', systemEvent('ok', APP_VERSION));
    await flush();
    expect(live().serverOffsetMs).toBe(0);
  });

  // Data-platform design, Client Data Layer, Status data: the bootstrap's meta.atIso is the first sample
  // (Decisions row "First server time sample").
  // @spec DATA-STATUS-026
  it('sets serverOffsetMs from the bootstrap meta.atIso before the boot enters Ready', async () => {
    const readyOffsets = [];
    await readyBoot({
      bootstrapAtIso: isoAt(-3_600_000),
      onSnapshot: (snapshot) => {
        if (snapshot.state === 'ready') readyOffsets.push(snapshot.liveStatus.serverOffsetMs);
      },
    });
    // Every Ready snapshot, the first included, already holds the server clock (one hour behind the browser).
    expect(readyOffsets.length).toBeGreaterThan(0);
    expect(readyOffsets.every((offset) => offset === -3_600_000)).toBe(true);
    expect(serverNowMs(live())).toBe(Date.parse(START_ISO) - 3_600_000);
  });

  // @spec DATA-STATUS-019, SLA-CLOCK-001
  it('sets serverOffsetMs to server time minus browser time from each heartbeat.atIso', async () => {
    await readyBoot();
    const stream = await openStream();

    stream.emit('heartbeat', heartbeatEvent(isoAt(90_000)));
    await flush();
    expect(live().serverOffsetMs).toBe(90_000);

    await vi.advanceTimersByTimeAsync(25_000);
    // The server is now 2 s behind the browser.
    stream.emit('heartbeat', heartbeatEvent(isoAt(23_000)));
    await flush();
    expect(live().serverOffsetMs).toBe(-2_000);
  });

  // @spec DATA-STATUS-019, SLA-CLOCK-001
  it('samples the primary record updatedAtIso of an action response, but not of an idempotent replay', async () => {
    await readyBoot();
    await openStream();
    fake.on(
      'POST',
      MARK_READ_PATH,
      reply(200, markReadResponse(isoAt(-30_000))),
      reply(200, markReadResponse(isoAt(600_000), { idempotentReplay: true })),
    );

    await boot.post(MARK_READ_PATH, { baseVersion: 2 }, { idempotencyKey: KEY_ONE });
    await flush();
    expect(live().serverOffsetMs).toBe(-30_000);

    await boot.post(MARK_READ_PATH, { baseVersion: 2 }, { idempotencyKey: KEY_TWO });
    await flush();
    expect(live().serverOffsetMs).toBe(-30_000);
  });

  // @spec DATA-STATUS-021
  it('gives client code the current time as browser time plus serverOffsetMs', async () => {
    expect(serverNowMs({ serverOffsetMs: 0 })).toBe(Date.parse(START_ISO));
    expect(serverNowMs({ serverOffsetMs: 90_000 })).toBe(Date.parse(START_ISO) + 90_000);

    await readyBoot();
    const stream = await openStream();
    stream.emit('heartbeat', heartbeatEvent(isoAt(-45_000)));
    await flush();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(serverNowMs(live())).toBe(Date.parse(START_ISO) + 10_000 - 45_000);
  });
});

describe('client health', () => {
  // @spec DATA-STATUS-022
  it('publishes { clientAppVersion, serverAppVersion, versionMismatch, bootedAtIso, lastSuccessfulLoadAtIso, lastSuccessfulSaveAtIso, lastSyncError, liveStatus }', async () => {
    await readyBoot();
    await openStream();
    let health = boot.getSnapshot().clientHealth;

    expect(Object.keys(health).sort()).toEqual(HEALTH_KEYS);
    expect(health).toMatchObject({
      clientAppVersion: APP_VERSION,
      serverAppVersion: APP_VERSION,
      versionMismatch: false,
      lastSuccessfulLoadAtIso: START_ISO,
      lastSuccessfulSaveAtIso: null,
      lastSyncError: null,
    });
    expect(Number.isNaN(Date.parse(health.bootedAtIso))).toBe(false);
    expect(Date.parse(health.bootedAtIso)).toBeLessThanOrEqual(Date.now());
    expect(health.liveStatus).toEqual(boot.getSnapshot().liveStatus);

    fake.on('POST', MARK_READ_PATH, reply(200, markReadResponse(isoAt(5_000))));
    await vi.advanceTimersByTimeAsync(5_000);
    await boot.post(MARK_READ_PATH, { baseVersion: 2 }, { idempotencyKey: KEY_ONE });
    await flush();
    health = boot.getSnapshot().clientHealth;
    expect(health.lastSuccessfulSaveAtIso).toBe(isoAt(5_000));
    expect(health.liveStatus).toEqual(boot.getSnapshot().liveStatus);
  });

  // @spec DATA-STATUS-023
  it('sets versionMismatch when the bootstrap reports a server appVersion different from the client', async () => {
    await readyBoot({ appVersion: `${APP_VERSION}-next` });
    expect(boot.getSnapshot().clientHealth).toMatchObject({
      clientAppVersion: APP_VERSION,
      serverAppVersion: `${APP_VERSION}-next`,
      versionMismatch: true,
    });
  });

  // @spec DATA-STATUS-023
  it('sets versionMismatch when a system event reports a different appVersion, and not for the same one', async () => {
    await readyBoot();
    const stream = await openStream();

    stream.emit('system', systemEvent('ok', APP_VERSION));
    await flush();
    expect(boot.getSnapshot().clientHealth.versionMismatch).toBe(false);

    stream.emit('system', systemEvent('ok', `${APP_VERSION}-next`));
    await flush();
    expect(boot.getSnapshot().clientHealth).toMatchObject({ serverAppVersion: `${APP_VERSION}-next`, versionMismatch: true });
  });
});
