// API tests for NOTIF's `notifications` section of GET /api/admin/health
// (sub-slice 2g, area A8).
//
// Expected behavior comes from docs/intent/notifications/notifications-design.md
// (Health Data Provided to DATA; Background Jobs: reconcile closures are
// counted) with specs NOTIF-HEALTH-001 to 004, and from
// docs/intent/data-platform/data-platform-design.md (System Health:
// `health.registerSection(name, read)`, the section appears under its name in
// the Administrator panel; Module contracts: GET /api/admin/health answers the
// panel object as the body itself).
//
// Rows are produced by real producers on a fresh server per test
// (notif-test-server.js):
//   - `no_recipient`: a Critical OTHER submission by the OTHER QAS
//     `outsider`; OTHER has no QA Lead, so the required
//     `evaluation_submitted` finds nobody;
//   - `stale_event`: an `sla_overdue` request naming the closed
//     `qas_submission` attempt of a submitted evaluation, handed to NOTIF by
//     the probe's `emit` action;
//   - a reconcile closure: qaLead2 moved out of HAVEN by a store edit (no
//     recheck), then one `notifications.reconcile-work` run.
//
// Section shape (notifications design, Health Data Provided to DATA):
// `noRecipientLast24h` is `{ count, reasons }`, `reasons` the five newest
// `no_recipient` rows of the window, newest first, each as `{ reason, type,
// entityType, entityId, programCode, createdAtIso }`; `staleEventsLast24h`
// and `workClosedByReconcileLast24h` are integers.
//
// Test data only: every name, email and MRN is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { stringsOf } from '../../helpers/server/notif-fixtures.js';
import { prepareNotifStore, reloadNotifServer, startNotifServer } from '../../helpers/server/notif-test-server.js';
import {
  attemptsOf,
  emitOk,
  itemOf,
  MINUTE_MS,
  moveOutOfHavenByStoreEdit,
  notificationsHealth,
  RECONCILE_JOB,
  staleOverdueRequest,
  submitCriticalOther,
  submitHigh,
} from '../../helpers/server/notif-work-items.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const SETUP_MS = 180_000;
const TEST_MS = 120_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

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

/** A `noRecipientLast24h.reasons` entry for a ledger row (notifications design, Health Data Provided to DATA). */
function reasonEntry(row) {
  const { reason, type, entityType, entityId, programCode, createdAtIso } = row;
  return { reason, type, entityType, entityId, programCode, createdAtIso };
}

/** The `no_recipient` ledger rows, newest first. */
function noRecipientRowsNewestFirst() {
  return h
    .ledgerRows({ outcome: 'no_recipient' })
    .sort((a, b) => (a.createdAtIso === b.createdAtIso ? (a.id < b.id ? 1 : -1) : a.createdAtIso < b.createdAtIso ? 1 : -1));
}

/** Submits Critical OTHER evaluations n = from..to-1, one minute apart; resolves to their records. */
async function otherSubmissions(from, to) {
  const records = [];
  for (let n = from; n < to; n += 1) {
    h.advance(MINUTE_MS);
    records.push(await submitCriticalOther(h, n));
  }
  return records;
}

/** One stale_event row: an sla_overdue request naming the closed qas_submission attempt of a submitted evaluation. */
async function oneStaleEvent(n) {
  const record = await submitHigh(h, n);
  const [closed] = attemptsOf(record, 'qas_submission');
  expect(closed.closedAtIso).not.toBeNull();
  h.advance(MINUTE_MS);
  await emitOk(h, [staleOverdueRequest(record, closed)]);
  return record;
}

/** One reconcile closure: qaLead2's evaluation_submitted item on a new High evaluation. */
async function oneReconcileClosure(n) {
  const record = await submitHigh(h, n);
  await moveOutOfHavenByStoreEdit(h, 'qaLead2');
  h.advance(MINUTE_MS);
  await h.runJob(RECONCILE_JOB, { kind: 'manual' });
  expect(itemOf(h, { entityId: record.id, type: 'evaluation_submitted', recipientKey: 'qaLead2' }).workClosedReason).toBe('no_longer_assigned');
  return record;
}

describe('GET /api/admin/health notifications section', () => {
  // @spec NOTIF-HEALTH-001, NOTIF-HEALTH-002, NOTIF-HEALTH-003, NOTIF-HEALTH-004
  it('reports zero counters and no reasons on a store with no suppressed rows and no reconcile closures', async () => {
    await start();
    expect(await notificationsHealth(h)).toMatchObject({
      noRecipientLast24h: { count: 0, reasons: [] },
      staleEventsLast24h: 0,
      workClosedByReconcileLast24h: 0,
    });
  }, TEST_MS);

  // @spec NOTIF-HEALTH-002, NOTIF-HEALTH-001
  it('counts every no_recipient row of the last 24 hours and lists the five most recent reasons, newest first, with no MRN', async () => {
    await start();
    const records = await otherSubmissions(0, 6);
    const rows = noRecipientRowsNewestFirst();
    expect(rows).toHaveLength(6);
    for (const row of rows) {
      expect(row).toMatchObject({ type: 'evaluation_submitted', entityType: 'evaluation', programCode: 'OTHER' });
      expect(typeof row.reason).toBe('string');
      expect(row.reason.length).toBeGreaterThan(0);
    }
    expect(rows.map((r) => r.entityId)).toEqual(records.map((r) => r.id).reverse());

    const section = await notificationsHealth(h);
    expect(section.noRecipientLast24h).toEqual({ count: 6, reasons: rows.slice(0, 5).map(reasonEntry) });
    for (const entry of section.noRecipientLast24h.reasons) expect(entry.reason).toBe('no_eligible_recipient');
    // The OTHER contents carry the fictional MRNs TEST-MRN-7001nn (notif-fixtures criticalOtherContent).
    expect(stringsOf(section).filter((s) => s.includes('TEST-MRN'))).toEqual([]);
  }, TEST_MS);

  // @spec NOTIF-HEALTH-003
  it('counts the stale_event rows of the last 24 hours', async () => {
    await start();
    await oneStaleEvent(1);
    const stale = h.ledgerRows({ outcome: 'stale_event' });
    expect(stale).toHaveLength(1);
    expect(stale[0]).toMatchObject({ type: 'sla_overdue', notificationId: null, recipientUserId: null });

    expect(await notificationsHealth(h)).toMatchObject({ staleEventsLast24h: 1, noRecipientLast24h: { count: 0, reasons: [] } });
  }, TEST_MS);

  // @spec NOTIF-HEALTH-004
  it('counts the work items notifications.reconcile-work closed in the last 24 hours', async () => {
    await start();
    await oneReconcileClosure(2);
    expect(await notificationsHealth(h)).toMatchObject({ workClosedByReconcileLast24h: 1 });
  }, TEST_MS);

  // @spec NOTIF-HEALTH-004
  it('restarts the reconcile closure count from zero after a restart, while the closed item keeps its reason', async () => {
    await start();
    const record = await oneReconcileClosure(0);
    expect(await notificationsHealth(h)).toMatchObject({ workClosedByReconcileLast24h: 1 });

    h = await reloadNotifServer(h);

    expect(await notificationsHealth(h)).toMatchObject({ workClosedByReconcileLast24h: 0 });
    expect(itemOf(h, { entityId: record.id, type: 'evaluation_submitted', recipientKey: 'qaLead2' }).workClosedReason).toBe('no_longer_assigned');
  }, TEST_MS);

  // @spec NOTIF-HEALTH-002, NOTIF-HEALTH-003, NOTIF-HEALTH-004
  it('stops counting a row or closure older than 24 hours by the server clock', async () => {
    await start();
    await otherSubmissions(0, 2);
    // The reconcile closure first: once qaLead2 has left HAVEN, the stale-event evaluation gives them no item to close.
    await oneReconcileClosure(4);
    await oneStaleEvent(3);
    expect(await notificationsHealth(h)).toMatchObject({
      noRecipientLast24h: { count: 2 },
      staleEventsLast24h: 1,
      workClosedByReconcileLast24h: 1,
    });

    h.setClock(new Date(h.clock.nowMs() + DAY_MS + MINUTE_MS).toISOString());
    expect(await notificationsHealth(h)).toMatchObject({
      noRecipientLast24h: { count: 0, reasons: [] },
      staleEventsLast24h: 0,
      workClosedByReconcileLast24h: 0,
    });

    // The reconcile closure moved qaLead2 into OTHER; back in HAVEN, OTHER again has no QA Lead to find.
    await h.updateUser('qaLead2', { programCodes: ['HAVEN'] });
    const [fresh] = await otherSubmissions(5, 6);
    const newest = noRecipientRowsNewestFirst()[0];
    expect(newest.entityId).toBe(fresh.id);
    expect((await notificationsHealth(h)).noRecipientLast24h).toEqual({ count: 1, reasons: [reasonEntry(newest)] });
  }, TEST_MS);
});
