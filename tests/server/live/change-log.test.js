// @vitest-environment node
// Change log ring buffer tests (sub-slice 2a; data-platform design: Live
// Updates, Change log and Stream behavior; Module Map: server/live/change-log.js).
// The ring buffer is tested on its own with the manual clock, at the designed
// retention of 5,000 commits or 60 minutes, whichever is larger.
//
// Module contracts this file relies on (data-platform design, Module Map), each read in one place below:
//   - createChangeLog also takes the store's `storeEpoch` and the `storeRev`
//     the store was loaded at (makeLog), because since(epoch, rev) must decide
//     epoch_changed and buffer_exceeded with nothing else to ask;
//   - append(entry) takes the commit entry { storeRev, atIso, changes } exactly
//     as a commit appends it;
//   - since(epoch, rev) returns (or resolves to) { entries } holding the
//     buffered commits after rev in storeRev order, or { resync: true, reason }
//     (entriesOf, resyncOf);
//   - size and oldestRev are functions; read() also accepts plain getters.
//
// Test data only: no record holds PHI.

import { describe, expect, it } from 'vitest';

import { createManualClock } from '../../../server/clock.js';
import { createChangeLog } from '../../../server/live/change-log.js';

import { TEST_STORE_EPOCH, TEST_PROGRAM_CODE } from '../../helpers/server/record-builders.js';
import { testUlid } from '../../helpers/server/seeded-random.js';
import { START_ISO } from '../../helpers/server/timings.js';

const MINUTE_MS = 60 * 1000;
const DESIGN_MAX_COMMITS = 5000;
const DESIGN_MIN_MINUTES = 60;
const OTHER_EPOCH = '01JA4M2Q7X9K3T5V8B0C6D1E2G';

// ---------------------------------------------------------------------------
// Local helpers (the module contracts are read here)

function makeLog({ storeRev = 0, clock = createManualClock(START_ISO), maxCommits = DESIGN_MAX_COMMITS, minMinutes = DESIGN_MIN_MINUTES } = {}) {
  const log = createChangeLog({ maxCommits, minMinutes, clock, storeEpoch: TEST_STORE_EPOCH, storeRev });
  return { log, clock };
}

function read(member) {
  return typeof member === 'function' ? member() : member;
}

async function sinceOf(log, epoch, rev) {
  return log.since(epoch, rev);
}

async function entriesOf(log, epoch, rev) {
  const result = await sinceOf(log, epoch, rev);
  expect(result?.resync ?? false, `Expected entries since ${rev}, got ${JSON.stringify(result)}`).toBe(false);
  expect(Array.isArray(result.entries)).toBe(true);
  return result.entries;
}

async function resyncOf(log, epoch, rev) {
  const result = await sinceOf(log, epoch, rev);
  expect(result?.resync, `Expected a resync since ${rev}, got entries`).toBe(true);
  return result;
}

function widgetId(n) {
  return `WID-${testUlid(n)}`;
}

/** One commit entry as the server appends it. */
function commitEntry(storeRev, atIso, { op = 'created' } = {}) {
  return {
    storeRev,
    atIso,
    changes: [
      {
        collection: 'widgets',
        id: widgetId(storeRev),
        version: op === 'created' ? 1 : 2,
        programCode: TEST_PROGRAM_CODE,
        recipientUserId: null,
        visibleBefore: op === 'created' ? null : { programCode: TEST_PROGRAM_CODE, recipientUserId: null },
      },
    ],
  };
}

/** Appends `count` commits with revs fromRev, fromRev + 1, ... at the clock's current time. */
function appendMany(log, clock, fromRev, count) {
  for (let rev = fromRev; rev < fromRev + count; rev += 1) log.append(commitEntry(rev, clock.nowIso()));
  return fromRev + count - 1;
}

// ---------------------------------------------------------------------------

describe('createChangeLog: entries', () => {
  // @spec DATA-LIVE-014
  it('keeps each appended commit as given: storeRev, atIso and every change with collection, id, version, programCode, recipientUserId and visibleBefore', async () => {
    const { log, clock } = makeLog();
    const first = commitEntry(1, clock.nowIso());
    clock.advance(1000);
    const second = {
      storeRev: 2,
      atIso: clock.nowIso(),
      changes: [
        { collection: 'widgets', id: widgetId(1), version: 2, programCode: TEST_PROGRAM_CODE, recipientUserId: null, visibleBefore: { programCode: TEST_PROGRAM_CODE, recipientUserId: null } },
        { collection: 'notifications', id: `NOTIF-${testUlid(9)}`, version: 1, programCode: TEST_PROGRAM_CODE, recipientUserId: `USR-${testUlid(2)}`, visibleBefore: null },
      ],
    };
    log.append(first);
    log.append(second);

    const entries = await entriesOf(log, TEST_STORE_EPOCH, 0);
    expect(entries).toEqual([first, second]);
    expect(Object.keys(entries[1]).sort()).toEqual(['atIso', 'changes', 'storeRev']);
    expect(Object.keys(entries[1].changes[1]).sort()).toEqual(['collection', 'id', 'programCode', 'recipientUserId', 'version', 'visibleBefore']);
    expect(read(log.size)).toBe(2);
    expect(read(log.oldestRev)).toBe(1);
  });

  // @spec DATA-LIVE-014, DATA-LIVE-017
  it('returns only the commits after the given rev, in storeRev order', async () => {
    const { log, clock } = makeLog();
    appendMany(log, clock, 1, 6);

    const entries = await entriesOf(log, TEST_STORE_EPOCH, 3);
    expect(entries.map((e) => e.storeRev)).toEqual([4, 5, 6]);
    expect(entries.map((e) => e.changes[0].id)).toEqual([widgetId(4), widgetId(5), widgetId(6)]);
  });

  // @spec DATA-LIVE-017
  it('answers the current rev with no entries and no resync', async () => {
    const { log, clock } = makeLog();
    appendMany(log, clock, 1, 3);
    expect(await entriesOf(log, TEST_STORE_EPOCH, 3)).toEqual([]);
  });

  // @spec DATA-LIVE-017
  it('replays every buffered commit to a rev one below the oldest buffered rev', async () => {
    const { log, clock } = makeLog({ storeRev: 20 });
    appendMany(log, clock, 21, 4);
    expect(read(log.oldestRev)).toBe(21);
    const entries = await entriesOf(log, TEST_STORE_EPOCH, 20);
    expect(entries.map((e) => e.storeRev)).toEqual([21, 22, 23, 24]);
  });
});

describe('createChangeLog: resync conditions', () => {
  // @spec DATA-LIVE-018
  it('answers epoch_changed when the epoch differs from the store epoch, even for a rev inside the buffer', async () => {
    const { log, clock } = makeLog();
    appendMany(log, clock, 1, 5);
    const result = await resyncOf(log, OTHER_EPOCH, 3);
    expect(result.reason).toBe('epoch_changed');
  });

  // @spec DATA-LIVE-018
  it('answers epoch_changed when the rev is greater than the current storeRev', async () => {
    const { log, clock } = makeLog();
    appendMany(log, clock, 1, 5);
    expect((await resyncOf(log, TEST_STORE_EPOCH, 6)).reason).toBe('epoch_changed');
    expect((await resyncOf(log, TEST_STORE_EPOCH, 500)).reason).toBe('epoch_changed');
  });

  // @spec DATA-LIVE-018
  it('answers epoch_changed for a rev above the loaded storeRev while nothing is buffered yet', async () => {
    const { log } = makeLog({ storeRev: 50 });
    expect((await resyncOf(log, TEST_STORE_EPOCH, 51)).reason).toBe('epoch_changed');
  });

  // @spec DATA-LIVE-019
  it('answers buffer_exceeded for a rev older than the commit before the oldest buffered one', async () => {
    const { log } = makeLog({ storeRev: 50 });
    // Loaded at storeRev 50 with an empty buffer: rev 50 has missed nothing,
    // rev 49 missed commit 50, which the buffer never held.
    expect(await entriesOf(log, TEST_STORE_EPOCH, 50)).toEqual([]);
    expect((await resyncOf(log, TEST_STORE_EPOCH, 49)).reason).toBe('buffer_exceeded');
    expect((await resyncOf(log, TEST_STORE_EPOCH, 10)).reason).toBe('buffer_exceeded');
  });

  // @spec DATA-LIVE-019
  it('answers buffer_exceeded once the commits after the rev have left the buffer', async () => {
    const { log, clock } = makeLog();
    appendMany(log, clock, 1, 6000);
    clock.advance(61 * MINUTE_MS);
    log.append(commitEntry(6001, clock.nowIso()));

    expect(read(log.oldestRev)).toBe(1002);
    expect((await resyncOf(log, TEST_STORE_EPOCH, 1000)).reason).toBe('buffer_exceeded');
    const entries = await entriesOf(log, TEST_STORE_EPOCH, 1001);
    expect(entries).toHaveLength(5000);
    expect(entries[0].storeRev).toBe(1002);
    expect(entries.at(-1).storeRev).toBe(6001);
  });
});

describe('createChangeLog: retention (5,000 commits or 60 minutes, whichever is larger)', () => {
  // @spec DATA-LIVE-015
  it('keeps more than 5,000 commits while all of them are younger than 60 minutes', async () => {
    const { log, clock } = makeLog();
    appendMany(log, clock, 1, 6000);
    clock.advance(59 * MINUTE_MS);
    log.append(commitEntry(6001, clock.nowIso()));

    expect(read(log.size)).toBe(6001);
    expect(read(log.oldestRev)).toBe(1);
    expect(await entriesOf(log, TEST_STORE_EPOCH, 0)).toHaveLength(6001);
  });

  // @spec DATA-LIVE-015
  it('drops commits that are both older than 60 minutes and outside the last 5,000', async () => {
    const { log, clock } = makeLog();
    appendMany(log, clock, 1, 6000);
    clock.advance(61 * MINUTE_MS);
    log.append(commitEntry(6001, clock.nowIso()));

    expect(read(log.size)).toBe(5000);
    expect(read(log.oldestRev)).toBe(1002);
  });

  // @spec DATA-LIVE-015
  it('keeps every commit younger than 60 minutes even when it is outside the last 5,000', async () => {
    const { log, clock } = makeLog();
    appendMany(log, clock, 1, 5000);
    clock.advance(30 * MINUTE_MS);
    appendMany(log, clock, 5001, 10);
    // Revs 1 to 10 are outside the last 5,000 but only 30 minutes old.
    expect(read(log.size)).toBe(5010);
    expect(read(log.oldestRev)).toBe(1);

    clock.advance(31 * MINUTE_MS);
    log.append(commitEntry(5011, clock.nowIso()));
    // Revs 1 to 5000 are now 61 minutes old; the last 5,000 are revs 12 to 5011.
    expect(read(log.size)).toBe(5000);
    expect(read(log.oldestRev)).toBe(12);
  });

  // @spec DATA-LIVE-015
  it('keeps the last 5,000 commits however old they are', async () => {
    const { log, clock } = makeLog();
    appendMany(log, clock, 1, 100);
    clock.advance(3 * 60 * MINUTE_MS);
    log.append(commitEntry(101, clock.nowIso()));
    expect(read(log.size)).toBe(101);
    expect(read(log.oldestRev)).toBe(1);

    const { log: full, clock: fullClock } = makeLog();
    appendMany(full, fullClock, 1, 5000);
    fullClock.advance(3 * 60 * MINUTE_MS);
    full.append(commitEntry(5001, fullClock.nowIso()));
    expect(read(full.size)).toBe(5000);
    expect(read(full.oldestRev)).toBe(2);
    expect(await entriesOf(full, TEST_STORE_EPOCH, 1)).toHaveLength(5000);
  });
});
