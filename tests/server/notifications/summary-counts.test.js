// @vitest-environment node
//
// Server tests for NOTIF's bell summary, POST /api/notifications/queries/summary
// (sub-slice 3a, area A6): `recipientUserId`, `unreadCount`,
// `unreadActionCount`, the 8 newest in `latest` with their `linkAvailable`
// flag, and `meta.storeRev`.
//
// Staged under tests/_pending/server/notifications/; the 3a pre-flight moves
// it unchanged to tests/server/notifications/, so the imports below are
// relative to that final place.
//
// Expected behavior comes from docs/intent/notifications/notifications-design.md
// (Read API: the summary row "`data: { recipientUserId, unreadCount,
// unreadActionCount, latest }` with the 8 newest, for the bell;
// `meta.storeRev`", and "another user's notification is indistinguishable
// from a missing one"; Work Items: "`unreadActionCount` counts notifications
// that are unread, `priority: action`, and have `workClosedAtIso` null";
// Deep Links: `linkAvailable`) and its specs NOTIF-API-001, 009, 020,
// NOTIF-WORK-013 and NOTIF-WORK-016.
//
// The server is the production assembly with the `notifprobe` component
// (notif-test-server.js), scheduling off. The Administrator's inbox is built
// from real producers so it holds each kind of item the two counts tell
// apart:
//   - unread `action` items with open work: `system_job_failing` handed to
//     NOTIF by the probe's `emit` (both active Administrators, admin and admin2);
//   - a read `action` item with open work: one of those, marked read;
//   - an unread `action` item whose work closed: the Program Director's
//     calendar request reaches the Administrators as `pending_approval`, and
//     admin2's approval closes admin's item as `completed`;
//   - an unread `info` item: the approval's `sla_configuration_request_activated`.
// "Newest" is `(createdAtIso, id)` descending, the order of GET
// /api/notifications (NOTIF-API-002).
//
// Test data only: every name, email and MRN is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { MINUTE_MS, systemJobFailing } from '../../helpers/server/notif-fixtures.js';
import { NOTIF_ACCOUNTS as ACC, prepareNotifStore, startNotifServer } from '../../helpers/server/notif-test-server.js';
import { emitOk, expectStatus } from '../../helpers/server/notif-work-items.js';
import { actedRequest, closeAtFive, createdRequest, DECISION_REASON } from '../../helpers/server/sla-governance-steps.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const SETUP_MS = 180_000;
const TEST_MS = 120_000;

let prepared;
let h = null;

beforeAll(async () => {
  prepared = await prepareNotifStore();
}, SETUP_MS);

afterEach(async () => {
  if (h) await h.close();
  h = null;
  await closeAllTestServers();
}, TEST_MS);

async function start() {
  h = await startNotifServer({ document: prepared.document, fixture: prepared.fixture });
  return h;
}

function newestFirst(a, b) {
  if (a.createdAtIso !== b.createdAtIso) return a.createdAtIso < b.createdAtIso ? 1 : -1;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

/** POST /api/notifications/queries/summary as an account with a body; resolves to the raw response. */
async function summary(key, body = {}) {
  return (await h.as(key)).query('notifications', 'summary', body);
}

/** The counts the summary must report, computed from an account's committed notifications. */
function expectedCounts(key) {
  const mine = h.notificationsFor(key);
  return {
    unreadCount: mine.filter((n) => n.readAtIso === null).length,
    unreadActionCount: mine.filter((n) => n.readAtIso === null && n.priority === 'action' && n.workClosedAtIso === null).length,
  };
}

function jobFailing(jobName) {
  return systemJobFailing(jobName, { dateIso: h.clock.nowIso() });
}

/** Builds admin's mixed inbox (see the header). Resolves to the four distinguishing items. */
async function mixedAdminInbox() {
  h.advance(MINUTE_MS);
  await emitOk(h, [jobFailing('probe.alpha'), jobFailing('probe.bravo'), jobFailing('probe.charlie')]);

  h.advance(MINUTE_MS);
  const calendar = h.records('programCalendars').find((r) => r.programCode === 'HAVEN');
  const request = await createdRequest(await h.as('director'), { programCode: 'HAVEN', baseRevision: calendar.revision, proposedValue: closeAtFive(calendar) });
  h.advance(MINUTE_MS);
  await actedRequest(await h.as('admin2'), request.id, 'approve', { baseVersion: request.version, reason: DECISION_REASON });

  h.advance(MINUTE_MS);
  const read = h.notificationsFor('admin').find((n) => n.type === 'system_job_failing');
  expectStatus(await (await h.as('admin')).action('notifications', read.id, 'markRead', { baseVersion: read.version }), 200, 'markRead');

  const mine = h.notificationsFor('admin');
  const closedAction = mine.find((n) => n.type === 'sla_configuration_request_pending_approval');
  const info = mine.find((n) => n.type === 'sla_configuration_request_activated');
  // Preconditions: each kind the counts tell apart is present.
  expect(h.notificationById(read.id)).toMatchObject({ priority: 'action', workClosedAtIso: null });
  expect(h.notificationById(read.id).readAtIso).not.toBeNull();
  expect(closedAction).toMatchObject({ priority: 'action', readAtIso: null, workClosedReason: 'completed' });
  expect(info).toMatchObject({ priority: 'info', readAtIso: null });
  expect(mine.filter((n) => n.priority === 'action' && n.readAtIso === null && n.workClosedAtIso === null)).toHaveLength(2);
  return { read, closedAction, info };
}

describe('the summary counts', () => {
  // @spec NOTIF-API-009, NOTIF-WORK-016, NOTIF-WORK-013
  it(
    'counts every unread notification in unreadCount, and only unread open-work action items in unreadActionCount',
    async () => {
      await start();
      await mixedAdminInbox();
      // Two open unread system items; the read one, the closed pending item and the info item are not action work.
      expect(expectedCounts('admin')).toEqual({ unreadCount: 4, unreadActionCount: 2 });

      const res = await summary('admin');

      expectStatus(res, 200, 'the summary as admin');
      expect(res.body.data).toMatchObject({ recipientUserId: ACC.admin.id, unreadCount: 4, unreadActionCount: 2 });
      expect(Object.keys(res.body.data).sort()).toEqual(['latest', 'recipientUserId', 'unreadActionCount', 'unreadCount']);
      expect(res.body.meta.storeRev).toBe(h.storeRev());
    },
    TEST_MS,
  );

  // @spec NOTIF-WORK-013, NOTIF-WORK-016, NOTIF-API-001
  it(
    "counts only the caller's notifications: each Administrator gets their own counts",
    async () => {
      await start();
      await mixedAdminInbox();

      for (const key of ['admin', 'admin2']) {
        const res = await summary(key);
        expectStatus(res, 200, `the summary as ${key}`);
        expect(res.body.data).toMatchObject({ recipientUserId: ACC[key].id, ...expectedCounts(key) });
        for (const n of res.body.data.latest) expect(n.recipientUserId).toBe(ACC[key].id);
      }
      // admin's read item does not lower admin2's count of its own copy.
      expect(expectedCounts('admin2').unreadActionCount).toBe(3);
    },
    TEST_MS,
  );

  // @spec NOTIF-API-009
  it(
    'answers zero counts and an empty latest for a user with no notifications',
    async () => {
      await start();
      expect(h.notificationsFor('qasOther')).toEqual([]);

      const res = await summary('qasOther');

      expectStatus(res, 200, 'the summary as qasOther');
      expect(res.body.data).toEqual({ recipientUserId: ACC.qasOther.id, unreadCount: 0, unreadActionCount: 0, latest: [] });
      expect(res.body.meta.storeRev).toBe(h.storeRev());
    },
    TEST_MS,
  );

  // @spec NOTIF-API-001
  it(
    'takes {} only: a body naming a recipient is refused at recipientUserId',
    async () => {
      await start();
      await mixedAdminInbox();

      const res = await summary('admin', { recipientUserId: ACC.admin2.id });

      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
      expect(Object.keys(res.body.error.fields)).toContain('recipientUserId');
    },
    TEST_MS,
  );
});

describe('the summary latest', () => {
  // @spec NOTIF-API-009, NOTIF-API-020
  it(
    "holds the caller's 8 newest notifications, newest first, each the stored record plus linkAvailable",
    async () => {
      await start();
      await mixedAdminInbox();
      // Seven more in one transaction, so the 8 newest cut through a shared createdAtIso.
      h.advance(MINUTE_MS);
      await emitOk(h, ['probe.d1', 'probe.d2', 'probe.d3', 'probe.d4', 'probe.d5', 'probe.d6', 'probe.d7'].map(jobFailing));
      const expected = h.notificationsFor('admin').sort(newestFirst);
      expect(expected.length).toBeGreaterThan(8);

      const res = await summary('admin');

      expectStatus(res, 200, 'the summary as admin');
      const { latest } = res.body.data;
      expect(latest.map((n) => n.id)).toEqual(expected.slice(0, 8).map((n) => n.id));
      // System links are visible to an Administrator (IAM canSee on the `system` target).
      expect(latest).toEqual(expected.slice(0, 8).map((n) => ({ ...n, linkAvailable: true })));
      for (const n of latest) expect(h.notificationById(n.id)).not.toHaveProperty('linkAvailable');
    },
    TEST_MS,
  );

  // @spec NOTIF-API-009
  it(
    'holds every notification when the caller has fewer than 8, and reads commit nothing',
    async () => {
      await start();
      await mixedAdminInbox();
      const expected = h.notificationsFor('admin').sort(newestFirst);
      expect(expected.length).toBeLessThan(8);
      await h.as('admin');
      const revBefore = h.storeRev();

      const res = await summary('admin');

      expectStatus(res, 200, 'the summary as admin');
      expect(res.body.data.latest.map((n) => n.id)).toEqual(expected.map((n) => n.id));
      expect(h.storeRev()).toBe(revBefore);
      expect(res.body.meta.storeRev).toBe(revBefore);
    },
    TEST_MS,
  );
});
