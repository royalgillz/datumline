// Bootstrap freshness after a governance activation (sub-slice 9, area A2):
// a live change ref naming programCalendars or breachCategories refetches
// GET /api/bootstrap in the background and replaces the held bootstrap in the
// snapshot, without dropping the cache or entering Refreshing, under the
// existing epoch and late-answer rules.
//
// Staged under tests/_pending/slice9/unit/data/; the slice-9 pre-flight moves
// it to tests/unit/data/, so the relative imports below are written for that
// final place.
//
// Expected behavior comes from:
//   - decision G214 in docs/research/slice9/decisions-9.md (option a), and the
//     DATA-LIVE-043;
//   - docs/intent/data-platform/data-platform-design.md, Client Data Layer:
//     "Held bootstrap during a refresh" and "Late answers under a replaced
//     epoch" (a response carrying an epoch the tab moved away from is late and
//     starts no refresh; an epoch the tab never held is a replaced store,
//     DATA-LOAD-017), and the background-load rule (a later load that fails
//     marks its own data stale without leaving Ready);
//   - UI-DS-TZ-004 and G205: governance item times read the program calendar
//     zone from the held bootstrap, so the refreshed bootstrap is what moves
//     them.
//
// Module contract under test: createBoot (src/data/boot.js) with the live
// doubles of tests/helpers/ui/fake-event-source.js, as in
// tests/unit/data/live-client.test.js. A change event reaches the boot through
// the live client's onEvent('change', payload).
//
// Vitest project 'ui' (jsdom), fake timers at START_ISO. Test data only: every
// name and ID is fictional.
//
// Spec: DATA-LIVE-043 (G214) on every bootstrap refresh test.

import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createBoot } from '../../../src/data/boot.js';
import { useRecord } from '../../../src/data/cache.js';
import { displayTimeZone } from '../../../src/ui/format.js';
import {
  BOOTSTRAP,
  bootstrapWith,
  createFakeApi,
  deferred,
  flush,
  reply,
  replyError,
  scriptSignedInQas,
  STORE_EPOCH,
  track,
  trackSnapshots,
  useBootClock,
} from '../../helpers/server/boot-fake-api.js';
import {
  changeEvent,
  createBroadcastHub,
  createFakeEventSources,
  liveBootOptions,
  resyncEvent,
  scriptLiveRoutes,
} from '../../helpers/ui/fake-event-source.js';

const CALENDAR_ID = 'CAL-01JA4M3Z8K0000000000000001';
const CATEGORY_ID = 'BRC-01JA4M3Z8K0000000000000001';
const NEW_CATEGORY_ID = 'BRC-01JA4M3Z8K0000000000000002';
const NEW_EPOCH = '01JA4M3Z8KEPOCH00000000099';

function calendar(timezone, version) {
  return {
    id: CALENDAR_ID,
    version,
    programCode: 'HAVEN',
    timezone,
    businessStartLocal: '08:00',
    businessEndLocal: '17:00',
    workingDays: ['mon', 'tue', 'wed', 'thu', 'fri'],
    holidays: [],
    holidaysCoveredThroughDate: '2026-12-31',
  };
}

function category(id, label, order) {
  return { id, version: 1, programCode: 'HAVEN', label, active: true, order, kind: 'standard' };
}

/** The bootstrap the tab first holds: HAVEN in New York time, one breach category. */
const BOOT_BEFORE = bootstrapWith((copy) => {
  copy.data.programCalendars = [calendar('America/New_York', 1)];
  copy.data.breachCategories = [category(CATEGORY_ID, 'Late callback', 1)];
});

/** After a governed calendar change activates: HAVEN in Chicago time, one store revision later. */
const BOOT_CALENDAR_CHANGED = bootstrapWith((copy) => {
  copy.data.programCalendars = [calendar('America/Chicago', 2)];
  copy.data.breachCategories = [category(CATEGORY_ID, 'Late callback', 1)];
  copy.data.storeRev = 43;
  copy.meta.storeRev = 43;
});

/** After a breach category change set activates: a second category. */
const BOOT_CATEGORIES_CHANGED = bootstrapWith((copy) => {
  copy.data.programCalendars = [calendar('America/New_York', 1)];
  copy.data.breachCategories = [category(CATEGORY_ID, 'Late callback', 1), category(NEW_CATEGORY_ID, 'Missed follow-up', 2)];
  copy.data.storeRev = 43;
  copy.meta.storeRev = 43;
});

/** A later bootstrap of the same store (HAVEN in Denver time). */
const BOOT_LATER = bootstrapWith((copy) => {
  copy.data.programCalendars = [calendar('America/Denver', 3)];
  copy.data.breachCategories = [category(CATEGORY_ID, 'Late callback', 1)];
  copy.data.storeRev = 50;
  copy.meta.storeRev = 50;
});

/** The same store under a new epoch (a restore or reseed). */
const BOOT_NEW_EPOCH = bootstrapWith((copy) => {
  copy.data.programCalendars = [calendar('America/Los_Angeles', 1)];
  copy.data.breachCategories = [];
  copy.data.storeEpoch = NEW_EPOCH;
  copy.data.storeRev = 3;
  copy.meta.storeEpoch = NEW_EPOCH;
  copy.meta.storeRev = 3;
});

const CALENDAR_REF = Object.freeze({ collection: 'programCalendars', id: CALENDAR_ID, version: 2, op: 'updated' });
const CATEGORY_REF = Object.freeze({ collection: 'breachCategories', id: NEW_CATEGORY_ID, version: 1, op: 'created' });

/** A governance request as the approval view reads it (G205). */
const REQUEST = Object.freeze({
  id: 'SCR-01JA4M3Z8K0000000000000001',
  programCode: 'HAVEN',
  requestedAtIso: '2026-10-08T15:00:00.000Z',
  timezone: 'America/New_York',
  activationAtIso: '2026-10-08T16:00:00.000Z',
});

function evaluation(id, version) {
  return { id, version, status: 'submitted', programCode: 'HAVEN', updatedAtIso: '2026-10-08T15:00:00.000Z' };
}

let hub;
const tabs = [];

/** A Ready QAS tab holding BOOT_BEFORE, with its own open live stream (no Web Locks: one stream per tab). */
async function openTab() {
  const fake = createFakeApi();
  scriptSignedInQas(fake, { bootstrap: reply(200, BOOT_BEFORE) });
  scriptLiveRoutes(fake);
  const sources = createFakeEventSources();
  const boot = createBoot(liveBootOptions({ fake, hub, sources, locks: undefined }));
  const tab = { fake, sources, boot };
  tabs.push(tab);
  track(boot.start());
  await flush();
  expect(boot.getSnapshot().state, 'the tab reaches Ready').toBe('ready');
  expect(boot.getSnapshot().bootstrap).toEqual(BOOT_BEFORE.data);
  const live = sources.live();
  expect(live, 'the tab has one open EventSource').toHaveLength(1);
  live[0].open();
  await flush();
  return tab;
}

/** The server writes a change event on the tab's open stream. */
async function emitChange(tab, storeRev, changes, storeEpoch = STORE_EPOCH) {
  const { payload, id } = changeEvent(storeRev, changes, storeEpoch);
  tab.sources.live().at(-1).emit('change', payload, { id });
  await flush();
}

const bootstrapReads = (tab) => tab.fake.requestsTo('GET', '/api/bootstrap').length;

/** The cached record of a shape in the tab's current cache, read through useRecord. */
function cachedRecord(tab, collection, id, shape) {
  const { result, unmount } = renderHook(() => useRecord(tab.boot.cache, collection, id, shape));
  const record = result.current;
  unmount();
  return record ?? null;
}

beforeEach(() => {
  useBootClock();
  window.location.hash = '#/work';
  hub = createBroadcastHub();
});

afterEach(() => {
  for (const tab of tabs.splice(0)) tab.boot.dispose();
  vi.useRealTimers();
});

describe('a change ref naming programCalendars or breachCategories (G214)', () => {
  // @spec DATA-LIVE-043, UI-DS-TZ-004
  it('refetches GET /api/bootstrap once and replaces the held bootstrap in the snapshot on a programCalendars ref', async () => {
    const tab = await openTab();
    tab.fake.on('GET', '/api/bootstrap', reply(200, BOOT_CALENDAR_CHANGED));
    expect(bootstrapReads(tab)).toBe(1);

    await emitChange(tab, 43, [CALENDAR_REF]);

    expect(bootstrapReads(tab)).toBe(2);
    const snapshot = tab.boot.getSnapshot();
    expect(snapshot.state).toBe('ready');
    expect(snapshot.bootstrap).toEqual(BOOT_CALENDAR_CHANGED.data);
    expect(snapshot.user.id).toBe(BOOTSTRAP.data.user.id);
    // Governance times read the program zone from the held bootstrap, the stored activation zone stays.
    expect(displayTimeZone({ programCode: 'HAVEN' }, snapshot.bootstrap)).toBe('America/Chicago');
    expect(displayTimeZone({ governanceItem: REQUEST, field: 'requestedAtIso' }, snapshot.bootstrap)).toBe('America/Chicago');
    expect(displayTimeZone({ governanceItem: REQUEST, field: 'activationAtIso' }, snapshot.bootstrap)).toBe('America/New_York');
  });

  // @spec DATA-LIVE-043
  it('refetches the bootstrap and replaces the held breach category list on a breachCategories ref', async () => {
    const tab = await openTab();
    tab.fake.on('GET', '/api/bootstrap', reply(200, BOOT_CATEGORIES_CHANGED));

    await emitChange(tab, 43, [CATEGORY_REF]);

    expect(bootstrapReads(tab)).toBe(2);
    const snapshot = tab.boot.getSnapshot();
    expect(snapshot.state).toBe('ready');
    expect(snapshot.bootstrap.breachCategories.map((c) => c.label)).toEqual(['Late callback', 'Missed follow-up']);
    expect(snapshot.bootstrap).toEqual(BOOT_CATEGORIES_CHANGED.data);
  });

  // @spec DATA-LIVE-043
  it('sends one bootstrap read for one change event naming both collections', async () => {
    const tab = await openTab();
    tab.fake.on('GET', '/api/bootstrap', reply(200, BOOT_CALENDAR_CHANGED));

    await emitChange(tab, 43, [CALENDAR_REF, CATEGORY_REF]);

    expect(bootstrapReads(tab)).toBe(2);
    expect(tab.boot.getSnapshot().bootstrap).toEqual(BOOT_CALENDAR_CHANGED.data);
  });

  // @spec DATA-LIVE-043
  it('never enters Refreshing and keeps the cache: the same cache object, its records and the Ready state throughout', async () => {
    const tab = await openTab();
    tab.boot.cache.upsert('evaluations', evaluation('EV-7001', 3), 'summary');
    const cacheBefore = tab.boot.cache;
    const reply43 = deferred();
    tab.fake.on('GET', '/api/bootstrap', reply43);
    const tracked = trackSnapshots(tab.boot);

    await emitChange(tab, 43, [CALENDAR_REF]);
    // While the read is in flight the page keeps the held bootstrap and stays Ready.
    expect(tab.boot.getSnapshot().state).toBe('ready');
    expect(tab.boot.getSnapshot().bootstrap).toEqual(BOOT_BEFORE.data);

    reply43.release(reply(200, BOOT_CALENDAR_CHANGED));
    await flush();
    tracked.stop();

    expect(tracked.states()).toEqual(['ready']);
    expect(tracked.snapshots.every((s) => s.bootstrap !== null)).toBe(true);
    expect(tab.boot.getSnapshot().bootstrap).toEqual(BOOT_CALENDAR_CHANGED.data);
    expect(tab.boot.cache).toBe(cacheBefore);
    expect(cachedRecord(tab, 'evaluations', 'EV-7001', 'summary')).toMatchObject({ id: 'EV-7001', version: 3 });
  });

  // @spec DATA-LIVE-043
  it.each([
    ['evaluations', { collection: 'evaluations', id: 'EV-7001', version: 4, op: 'updated' }],
    ['slaConfigurationRequests', { collection: 'slaConfigurationRequests', id: 'SCR-01JA4M3Z8K0000000000000001', version: 2, op: 'updated' }],
    ['breachCategoryChangeSets', { collection: 'breachCategoryChangeSets', id: 'BCS-01JA4M3Z8K0000000000000001', version: 2, op: 'updated' }],
    ['slaConfigurationHistory', { collection: 'slaConfigurationHistory', id: 'SCH-01JA4M3Z8K0000000000000001', version: 1, op: 'created' }],
  ])('sends no bootstrap read for a ref naming only %s', async (_name, ref) => {
    const tab = await openTab();

    await emitChange(tab, 43, [ref]);

    expect(bootstrapReads(tab)).toBe(1);
    expect(tab.boot.getSnapshot().bootstrap).toEqual(BOOT_BEFORE.data);
  });

  // @spec DATA-LIVE-043
  it('keeps the held bootstrap and Ready when the background read fails', async () => {
    const tab = await openTab();
    tab.fake.on('GET', '/api/bootstrap', replyError(500, 'INTERNAL_ERROR', 'Something went wrong.'));
    const tracked = trackSnapshots(tab.boot);

    await emitChange(tab, 43, [CALENDAR_REF]);
    tracked.stop();

    expect(bootstrapReads(tab)).toBe(2);
    expect(tracked.states()).toEqual(['ready']);
    expect(tab.boot.getSnapshot().bootstrap).toEqual(BOOT_BEFORE.data);
    expect(tab.boot.getSnapshot().failure ?? null).toBeNull();
  });
});

describe('the epoch and late-answer rules apply to the background read', () => {
  // @spec DATA-LIVE-043, DATA-LOAD-017
  it('treats a background answer under an epoch the tab never held as a replaced store: the cache drops and the new epoch is held', async () => {
    const tab = await openTab();
    tab.boot.cache.upsert('evaluations', evaluation('EV-7001', 3), 'summary');
    tab.fake.on('GET', '/api/bootstrap', reply(200, BOOT_NEW_EPOCH));

    await emitChange(tab, 43, [CALENDAR_REF]);

    const snapshot = tab.boot.getSnapshot();
    expect(snapshot.state).toBe('ready');
    expect(snapshot.bootstrap.storeEpoch).toBe(NEW_EPOCH);
    expect(snapshot.bootstrap).toEqual(BOOT_NEW_EPOCH.data);
    expect(cachedRecord(tab, 'evaluations', 'EV-7001', 'summary')).toBeNull();
  });

  // @spec DATA-LIVE-043
  it('ignores a background answer under an epoch the tab moved away from, and starts no refresh', async () => {
    const tab = await openTab();
    // The store is replaced first: the tab moves to NEW_EPOCH and leaves STORE_EPOCH behind.
    tab.fake.on('GET', '/api/bootstrap', reply(200, BOOT_NEW_EPOCH), reply(200, BOOT_CALENDAR_CHANGED));
    tab.sources.live().at(-1).emit('resync', resyncEvent('epoch_changed', { storeEpoch: NEW_EPOCH, storeRev: 3 }));
    await flush();
    expect(tab.boot.getSnapshot().bootstrap.storeEpoch).toBe(NEW_EPOCH);
    const readsBefore = bootstrapReads(tab);
    const tracked = trackSnapshots(tab.boot);

    // The background read answers under the old epoch (BOOT_CALENDAR_CHANGED carries STORE_EPOCH).
    await emitChange(tab, 4, [CALENDAR_REF], NEW_EPOCH);
    await flush();
    tracked.stop();

    expect(bootstrapReads(tab)).toBe(readsBefore + 1);
    expect(tracked.states()).toEqual(['ready']);
    expect(tab.boot.getSnapshot().bootstrap).toEqual(BOOT_NEW_EPOCH.data);
  });

  // @spec DATA-LIVE-043
  it('never lets an older background answer replace a bootstrap a later load already holds', async () => {
    const tab = await openTab();
    const slow = deferred();
    tab.fake.on('GET', '/api/bootstrap', slow, reply(200, BOOT_LATER));

    await emitChange(tab, 43, [CALENDAR_REF]);
    // A resync refreshes while the background read is still in flight; its bootstrap lands first.
    tab.sources.live().at(-1).emit('resync', resyncEvent('buffer_exceeded', { storeRev: 50 }));
    await flush();
    expect(tab.boot.getSnapshot().state).toBe('ready');
    expect(tab.boot.getSnapshot().bootstrap).toEqual(BOOT_LATER.data);

    slow.release(reply(200, BOOT_CALENDAR_CHANGED));
    await flush();

    expect(tab.boot.getSnapshot().state).toBe('ready');
    expect(tab.boot.getSnapshot().bootstrap).toEqual(BOOT_LATER.data);
  });
});
