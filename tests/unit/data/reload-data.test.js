// boot.reloadData(), the paused banner's "Reload data" (shell-and-navigation
// design, Live updates: "Reload data refetches the records and lists on
// screen"; data-platform design, Client Data Layer): every mounted query is
// read again, a record read as much as a list, not only My Work.
//
// Vitest project 'ui' (jsdom), fake timers. Test data only.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createBoot } from '../../../src/data/boot.js';
import { bootOptions, createFakeApi, flush, MY_WORK_PATH, reply, scriptSignedInQas, STORE_EPOCH, track, useBootClock } from '../../helpers/server/boot-fake-api.js';

const RECORD_PATH = '/api/evaluations/EV-1040';
const LIST_PATH = '/api/recurrence-cases';
const META = { storeEpoch: STORE_EPOCH, storeRev: 42 };

let boot;

beforeEach(() => {
  useBootClock();
});

afterEach(() => {
  boot?.dispose?.();
  vi.useRealTimers();
});

describe('Reload data', () => {
  // @spec UI-NAV-LIVE-005
  it('reads the record and the list on screen again, beside My Work', async () => {
    const fake = scriptSignedInQas(createFakeApi());
    fake.on('GET', RECORD_PATH, reply(200, { data: { id: 'EV-1040', version: 3 }, meta: META }));
    fake.on('GET', LIST_PATH, reply(200, { data: [], meta: { ...META, nextCursor: null } }));
    boot = createBoot(bootOptions({ fake }));
    track(boot.start());
    await flush();
    expect(boot.getSnapshot().state).toBe('ready');

    for (const key of [RECORD_PATH, LIST_PATH]) {
      boot.cache.mount(key);
      track(boot.cache.fetchQuery(key).catch(() => {}));
    }
    await flush();
    const before = {
      record: fake.requestsTo('GET', RECORD_PATH).length,
      list: fake.requestsTo('GET', LIST_PATH).length,
      myWork: fake.requestsTo('POST', MY_WORK_PATH).length,
    };
    expect(before.record).toBe(1);
    expect(before.list).toBe(1);

    boot.reloadData();
    await flush();

    expect(fake.requestsTo('GET', RECORD_PATH), 'the record on screen is read again').toHaveLength(before.record + 1);
    expect(fake.requestsTo('GET', LIST_PATH), 'the list on screen is read again').toHaveLength(before.list + 1);
    expect(fake.requestsTo('POST', MY_WORK_PATH).length, 'My Work is read again').toBe(before.myWork + 1);
  });

  // @spec DATA-LOAD-039, UI-NAV-LIVE-005
  it('sends every live-event listener the reload event, so screens reading outside the cache read again', async () => {
    const fake = scriptSignedInQas(createFakeApi());
    boot = createBoot(bootOptions({ fake }));
    track(boot.start());
    await flush();
    const heard = [];
    const off = boot.onLiveEvent((type) => heard.push(type));
    boot.reloadData();
    await flush();
    expect(heard).toEqual(['reload']);
    off();
  });
});
