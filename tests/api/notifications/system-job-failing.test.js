// API tests for `system_job_failing` (sub-slice 2g, area A8): the job
// runner's notice to Administrators after a job's third consecutive failure,
// its per-day deduplication, its `job:<jobName>` work item and the recovery
// recheck that closes it.
//
// Expected behavior comes from docs/intent/notifications/notifications-design.md
// (System matrix row; Type Catalog row "System"; Work Items row `job:<jobName>`
// and closure place 2; Data Model `sourceRequestId`, `sourceJobName`; Deep
// Links row `system`) with specs NOTIF-SYS-001 to 005 and 007, NOTIF-MODEL-032
// and NOTIF-WORK-008, and from docs/intent/data-platform/data-platform-design.md
// (Background Job Runner: Failure, Recovery; Module contracts: a `system`
// transaction carries `{ system: true, jobName }` naming the failing job).
//
// The failing job is the probe's `notifprobe.failing` (notif-probe-component.js),
// which throws while failures are armed and otherwise does nothing. It is run
// with `runner.run` (scheduling is off). The only active Administrators are
// admin and admin2. The clock starts on Tuesday 2026-10-06 at 14:00 UTC.
//
// Test data only: no record holds PHI.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { recheckByEntity } from '../../helpers/server/notif-fixtures.js';
import { NOTIF_ACCOUNTS as ACC, prepareNotifStore, startNotifServer } from '../../helpers/server/notif-test-server.js';
import {
  closedAs,
  deactivateByStoreEdit,
  emitOk,
  FAILING_JOB,
  itemsOn,
  MINUTE_MS,
  OPEN,
  recipientKeys,
  recordCommits,
  startFaultyFsNotifServer,
  workState,
} from '../../helpers/server/notif-work-items.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const SETUP_MS = 180_000;
const TEST_MS = 120_000;
const DAY_ONE = '2026-10-06';
const DAY_TWO_ISO = '2026-10-07T14:00:00.000Z';

let prepared;
let h = null;

beforeAll(async () => {
  prepared = await prepareNotifStore();
}, SETUP_MS);

afterEach(async () => {
  if (h) await h.close();
  h = null;
  await closeAllTestServers();
});

async function start() {
  h = await startNotifServer({ document: prepared.document, fixture: prepared.fixture });
  return h;
}

/** Runs the failing job once, one minute after the last step; resolves to its run record. */
async function runFailing(handle = h) {
  handle.advance(MINUTE_MS);
  return handle.runJob(FAILING_JOB, { kind: 'manual' });
}

function failingItems(handle = h) {
  return itemsOn(handle, { entityId: FAILING_JOB, type: 'system_job_failing' });
}

function failingLedger(handle = h) {
  return handle.ledgerRows({ type: 'system_job_failing' });
}

function dedupKey(day, recipientUserId) {
  return `system_job_failing|${FAILING_JOB}|${FAILING_JOB}:${day}|${recipientUserId}`;
}

describe('the notice after the third consecutive failure', () => {
  // @spec NOTIF-SYS-001, NOTIF-SYS-002, NOTIF-SYS-004, NOTIF-SYS-007, NOTIF-MODEL-032, NOTIF-DEDUP-019
  it('sends one action item per Administrator after the third failure only, linked to the health panel and sourced from the failing job, in a system transaction of its own', async () => {
    await start();
    const commits = recordCommits(h);
    h.probe.armFailures(3);

    for (const expectedFailures of [1, 2]) {
      const record = await runFailing();
      expect(record).toMatchObject({ lastOutcome: 'failed', failures: expectedFailures });
      expect(failingItems()).toEqual([]);
      expect(failingLedger()).toEqual([]);
    }

    const third = await runFailing();
    expect(third).toMatchObject({ lastOutcome: 'failed', failures: 3 });

    const items = failingItems();
    expect(recipientKeys(items)).toEqual(['admin', 'admin2']);
    for (const account of [ACC.admin, ACC.admin2]) {
      const item = items.find((n) => n.recipientUserId === account.id);
      expect(item).toMatchObject({
        type: 'system_job_failing',
        category: 'system',
        priority: 'action',
        params: { jobName: FAILING_JOB },
        link: { entityType: 'system', entityId: FAILING_JOB, focus: FAILING_JOB },
        programCode: null,
        groupKey: `system:${FAILING_JOB}`,
        actorUserId: null,
        causedByUserId: null,
        sourceRequestId: null,
        sourceJobName: FAILING_JOB,
        deduplicationKey: dedupKey(DAY_ONE, account.id),
        workKey: `job:${FAILING_JOB}`,
        readAtIso: null,
        ...OPEN,
      });
      const [row] = failingLedger().filter((r) => r.recipientUserId === account.id);
      expect(row).toMatchObject({
        outcome: 'delivered',
        notificationId: item.id,
        deduplicationKey: dedupKey(DAY_ONE, account.id),
        type: 'system_job_failing',
        category: 'system',
        entityType: 'system',
        entityId: FAILING_JOB,
        programCode: null,
        occurrenceRef: `${FAILING_JOB}:${DAY_ONE}`,
        actorUserId: null,
        causedByUserId: null,
        sourceRequestId: null,
        sourceJobName: FAILING_JOB,
      });
    }
    expect(failingLedger()).toHaveLength(2);

    // Written by one system transaction about the failing job, never by the failed run (which committed nothing).
    const ids = new Set(items.map((n) => n.id));
    const writers = commits.filter((c) => c.changes.some((ch) => ch.collection === 'notifications' && ids.has(ch.id)));
    expect(writers).toHaveLength(1);
    expect(writers[0]).toMatchObject({ source: 'system', jobName: FAILING_JOB, requestId: null });
  }, TEST_MS);

  // @spec NOTIF-SYS-001, NOTIF-WORK-008
  it('adds nothing for the fourth and fifth failures on the same UTC day and keeps the work item open while the latest run failed', async () => {
    await start();
    h.probe.armFailures(5);
    for (let i = 0; i < 3; i += 1) await runFailing();
    const afterThird = failingItems();
    expect(afterThird).toHaveLength(2);

    await runFailing();
    await runFailing();
    expect(h.runner.status(FAILING_JOB)).toMatchObject({ lastOutcome: 'failed', failures: 5 });
    expect(failingItems()).toEqual(afterThird);
    expect(failingLedger()).toHaveLength(2);

    // A recheck while the latest run failed keeps the items open.
    h.advance(MINUTE_MS);
    await emitOk(h, [recheckByEntity('system', FAILING_JOB)]);
    for (const item of failingItems()) expect(workState(item)).toEqual(OPEN);
  }, TEST_MS);
});

describe('recovery', () => {
  // @spec NOTIF-SYS-005, NOTIF-WORK-008
  it('closes every Administrator\'s item as completed through the runner\'s system recheck on the first successful run', async () => {
    await start();
    const commits = recordCommits(h);
    h.probe.armFailures(3);
    for (let i = 0; i < 3; i += 1) await runFailing();
    const open = failingItems();
    expect(open).toHaveLength(2);

    const recovered = await runFailing();
    const recoveredAt = h.clock.nowIso();
    expect(recovered).toMatchObject({ lastOutcome: 'ok' });

    for (const item of failingItems()) {
      expect(item).toMatchObject({ readAtIso: null, ...closedAs('completed', recoveredAt) });
      expect(item.version).toBe(open.find((n) => n.id === item.id).version + 1);
    }
    const closers = commits.filter((c) => c.changes.some((ch) => ch.collection === 'notifications' && open.some((n) => n.id === ch.id) && ch.op === 'updated'));
    expect(closers).toHaveLength(1);
    expect(closers[0]).toMatchObject({ source: 'system', jobName: FAILING_JOB, requestId: null });
  }, TEST_MS);

  // @spec NOTIF-SYS-001, NOTIF-SYS-007
  it('sends nothing for a second failure streak on the same UTC day, and a new item per Administrator for a streak on the next UTC day', async () => {
    await start();
    h.probe.armFailures(3);
    for (let i = 0; i < 3; i += 1) await runFailing();
    await runFailing(); // success: the day-one items close
    expect(failingItems().map(workState).every((s) => s.workClosedReason === 'completed')).toBe(true);

    h.probe.armFailures(3);
    for (let i = 0; i < 3; i += 1) await runFailing();
    expect(failingItems()).toHaveLength(2);
    expect(failingLedger()).toHaveLength(2);

    await runFailing(); // success again
    h.setClock(DAY_TWO_ISO);
    h.probe.armFailures(3);
    for (let i = 0; i < 3; i += 1) await runFailing();

    const dayTwo = failingItems().filter((n) => n.deduplicationKey.includes(`${FAILING_JOB}:2026-10-07|`));
    expect(recipientKeys(dayTwo)).toEqual(['admin', 'admin2']);
    for (const item of dayTwo) {
      expect(item).toMatchObject({ priority: 'action', workKey: `job:${FAILING_JOB}`, deduplicationKey: dedupKey('2026-10-07', item.recipientUserId), ...OPEN });
    }
    expect(failingLedger()).toHaveLength(4);
  }, TEST_MS);
});

describe('required type', () => {
  // @spec NOTIF-SYS-007
  it('writes one no_recipient ledger row and no notification when no Administrator is active', async () => {
    await start();
    await deactivateByStoreEdit(h, 'admin');
    await deactivateByStoreEdit(h, 'admin2');
    h.probe.armFailures(3);
    for (let i = 0; i < 3; i += 1) await runFailing();

    expect(failingItems()).toEqual([]);
    const rows = failingLedger();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      outcome: 'no_recipient',
      recipientUserId: null,
      notificationId: null,
      deduplicationKey: `system_job_failing|${FAILING_JOB}|${FAILING_JOB}:${DAY_ONE}|#no_recipient`,
      occurrenceRef: `${FAILING_JOB}:${DAY_ONE}`,
      sourceJobName: FAILING_JOB,
      sourceRequestId: null,
    });
    expect(typeof rows[0].reason).toBe('string');
    expect(rows[0].reason.length).toBeGreaterThan(0);
  }, TEST_MS);
});

describe('a notice whose own write fails', () => {
  // @spec NOTIF-SYS-003
  it('is requested again after the next failure, then sent once', async () => {
    h = await startFaultyFsNotifServer({ document: prepared.document });
    h.probe.armFailures(5);
    await runFailing();
    await runFailing();

    // The third failure's notice transaction fails at the store write.
    h.armStoreWriteFailure(1);
    const third = await runFailing();
    expect(third).toMatchObject({ lastOutcome: 'failed', failures: 3 });
    expect(h.fs.failures).toBe(1);
    expect(failingItems()).toEqual([]);
    expect(failingLedger()).toEqual([]);

    // The fourth failure asks again, and this time the notice is written.
    await runFailing();
    const items = failingItems();
    expect(recipientKeys(items)).toEqual(['admin', 'admin2']);
    for (const item of items) {
      expect(item).toMatchObject({ workKey: `job:${FAILING_JOB}`, sourceJobName: FAILING_JOB, deduplicationKey: dedupKey(DAY_ONE, item.recipientUserId), ...OPEN });
    }
    expect(failingLedger()).toHaveLength(2);

    // The fifth failure adds nothing.
    await runFailing();
    expect(failingItems()).toHaveLength(2);
    expect(failingLedger()).toHaveLength(2);
  }, TEST_MS);
});
