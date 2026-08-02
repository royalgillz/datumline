// @vitest-environment node
//
// API tests for POST /api/notifications/actions/markAllRead (sub-slice 3a,
// area A6): the ID watermark, the all-or-nothing transaction, no per-item
// `baseVersion`, the empty no-op, the Idempotency-Key requirement, the audit
// exemption, the permission declaration and the `upToNotificationId` errors.
//
// Staged under tests/_pending/api/notifications/; the 3a pre-flight moves it
// unchanged to tests/api/notifications/, so the imports below are relative to
// that final place.
//
// Expected behavior comes from docs/intent/notifications/notifications-design.md
// (Read API: the markAllRead row "Marks the caller's unread notifications
// whose `id` is at or before `upToNotificationId` in ID order ... an item
// committed after the one the client showed stays unread ... never returns
// `STALE_VERSION`", the errors table, the audit paragraph and Permission
// declarations) and its specs NOTIF-API-001, 012 to 019, 021 and NOTIF-ERR-006;
// and from docs/intent/data-platform/data-platform-design.md (Shared
// conventions: action envelope `{ data, effects: { created, changed }, meta:
// { auditEventIds } }`, `header.<Name>` error paths; Idempotency: a 2xx that
// changes no record commits nothing; Audit Event Store: markAllRead is in
// DATA's registry of audit-exempt actions).
//
// Every scenario runs on a fresh server with the production assembly and the
// `notifprobe` component (notif-test-server.js). The probe's `emit` hands
// NOTIF `system_job_failing` requests, delivered to both active
// Administrators (admin, admin2) as `action` items; requests queued in one
// emit commit in one transaction, so their notifications share one
// `createdAtIso`. Batches emitted a minute apart commit in that order, so
// their notification IDs (ULIDs) sort in commit order.
//
// Test data only: every name, email and MRN is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { isAuditExempt } from '../../../server/audit/audit-store.js';
import { createRegistry } from '../../../server/registry.js';
import { declarationFor } from '../../../server/iam/permissions.js';

import { MINUTE_MS, systemJobFailing } from '../../helpers/server/notif-fixtures.js';
import { prepareNotifStore, productionAssembly, startNotifServer } from '../../helpers/server/notif-test-server.js';
import { actOk, emitOk, expectStatus, submitHigh, TEXTS } from '../../helpers/server/notif-work-items.js';
import { actedRequest, closeAtFive, createdRequest, DECISION_REASON } from '../../helpers/server/sla-governance-steps.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const SETUP_MS = 180_000;
const TEST_MS = 120_000;

/** A well-formed notification ID that no record carries. */
const UNKNOWN_NOTIFICATION_ID = 'NOTIF-01JA4M2Q7X9K3T5V8B0C6D1E2F';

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

function byId(a, b) {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** The committed notifications of an account in ID order. */
function inIdOrder(key) {
  return h.notificationsFor(key).sort(byId);
}

/** POST /api/notifications/actions/markAllRead as an account; resolves to the raw response. */
async function markAllRead(key, body, opts) {
  return (await h.as(key)).bulk('notifications', 'markAllRead', body, opts);
}

/** Emits one batch of system_job_failing requests (one transaction) a minute after the last step; resolves to admin's new items in ID order. */
async function batch(names) {
  h.advance(MINUTE_MS);
  const before = new Set(h.notificationsFor('admin').map((n) => n.id));
  await emitOk(h, names.map((name) => systemJobFailing(name, { dateIso: h.clock.nowIso() })));
  const added = inIdOrder('admin').filter((n) => !before.has(n.id));
  expect(added).toHaveLength(names.length);
  expect(new Set(added.map((n) => n.createdAtIso)).size).toBe(1);
  return added;
}

/** Three batches A, B, C, each later batch sorting after the earlier one in ID order. */
async function threeBatches() {
  const a = await batch(['probe.a1', 'probe.a2']);
  const b = await batch(['probe.b1', 'probe.b2']);
  const c = await batch(['probe.c1', 'probe.c2']);
  expect(a.at(-1).id < b[0].id).toBe(true);
  expect(b.at(-1).id < c[0].id).toBe(true);
  return { a, b, c };
}

function auditEventIds() {
  return h.auditEvents().map((e) => e.id);
}

function idempotencyRecordIds() {
  return h.records('idempotencyRecords').map((r) => r.id);
}

describe('markAllRead marks up to the watermark', () => {
  // @spec NOTIF-API-012, NOTIF-API-013, NOTIF-API-014, NOTIF-API-017, NOTIF-API-018
  it(
    "marks every unread notification of the caller at or before upToNotificationId in one commit, lists each in effects.changed, and leaves later ones and other users' unread",
    async () => {
      await start();
      const { a, b, c } = await threeBatches();
      const admin2Before = h.notificationsFor('admin2');
      h.advance(MINUTE_MS);
      await h.as('admin');
      const nowIso = h.clock.nowIso();
      const revBefore = h.storeRev();
      const auditBefore = auditEventIds();

      const res = await markAllRead('admin', { upToNotificationId: b.at(-1).id });

      expectStatus(res, 200, 'markAllRead');
      const marked = [...a, ...b];
      expect(res.body.data).toEqual({ markedCount: marked.length });
      expect(res.body.effects.created).toEqual([]);
      const changed = [...res.body.effects.changed].sort(byId);
      expect(changed.map((ref) => ref.id)).toEqual(marked.map((n) => n.id));
      for (const ref of changed) {
        expect(ref.collection).toBe('notifications');
        expect(ref.version).toBe(h.notificationById(ref.id).version);
      }
      for (const n of marked) {
        expect(h.notificationById(n.id)).toEqual({ ...n, readAtIso: nowIso, version: n.version + 1, updatedAtIso: nowIso, updatedByUserId: n.recipientUserId });
      }
      for (const n of c) expect(h.notificationById(n.id)).toEqual(n);
      expect(h.notificationsFor('admin2')).toEqual(admin2Before);

      // One transaction, and no audit event (audit-exempt).
      expect(h.storeRev()).toBe(revBefore + 1);
      expect(res.body.meta.auditEventIds).toEqual([]);
      expect(auditEventIds()).toEqual(auditBefore);
    },
    TEST_MS,
  );

  // @spec NOTIF-API-014, NOTIF-API-012
  it(
    'compares IDs, not timestamps: a notification sharing the watermark createdAtIso but sorting after it stays unread',
    async () => {
      await start();
      const { a, b, c } = await threeBatches();
      const [shown, later] = c;
      expect(shown.createdAtIso).toBe(later.createdAtIso);

      const res = await markAllRead('admin', { upToNotificationId: shown.id });

      expectStatus(res, 200, 'markAllRead');
      expect(res.body.data).toEqual({ markedCount: a.length + b.length + 1 });
      expect(h.notificationById(shown.id).readAtIso).not.toBeNull();
      expect(h.notificationById(later.id)).toEqual(later);
    },
    TEST_MS,
  );

  // @spec NOTIF-API-012, NOTIF-API-013
  it(
    'skips notifications already read: they keep their first readAtIso and version and are not in effects.changed',
    async () => {
      await start();
      const { a, b } = await threeBatches();
      const [early] = a;
      h.advance(MINUTE_MS);
      expectStatus(await (await h.as('admin')).action('notifications', early.id, 'markRead', { baseVersion: early.version }), 200, 'markRead');
      const alreadyRead = h.notificationById(early.id);
      h.advance(MINUTE_MS);

      const res = await markAllRead('admin', { upToNotificationId: b.at(-1).id });

      expectStatus(res, 200, 'markAllRead');
      expect(res.body.data).toEqual({ markedCount: a.length + b.length - 1 });
      expect(res.body.effects.changed.map((ref) => ref.id)).not.toContain(early.id);
      expect(h.notificationById(early.id)).toEqual(alreadyRead);
    },
    TEST_MS,
  );
});

describe('markAllRead takes no baseVersion', () => {
  // @spec NOTIF-API-015
  it(
    'marks a notification whose version a work closure bumped, without STALE_VERSION',
    async () => {
      await start();
      h.advance(MINUTE_MS);
      const calendar = h.records('programCalendars').find((r) => r.programCode === 'HAVEN');
      const request = await createdRequest(await h.as('director'), { programCode: 'HAVEN', baseRevision: calendar.revision, proposedValue: closeAtFive(calendar) });
      const pending = h.notificationsFor('admin').find((n) => n.type === 'sla_configuration_request_pending_approval');
      expect(pending).toMatchObject({ version: 1, readAtIso: null });

      // admin2 approves: admin's pending item closes (version 2) while admin's client still shows version 1.
      h.advance(MINUTE_MS);
      await actedRequest(await h.as('admin2'), request.id, 'approve', { baseVersion: request.version, reason: DECISION_REASON });
      const closed = h.notificationById(pending.id);
      expect(closed).toMatchObject({ version: 2, readAtIso: null, workClosedReason: 'completed' });
      const newest = inIdOrder('admin').at(-1);

      h.advance(MINUTE_MS);
      const res = await markAllRead('admin', { upToNotificationId: newest.id });

      expectStatus(res, 200, 'markAllRead');
      expect(res.body.effects.changed).toContainEqual({ collection: 'notifications', id: pending.id, version: 3 });
      expect(h.notificationById(pending.id)).toMatchObject({
        version: 3,
        readAtIso: h.clock.nowIso(),
        workClosedAtIso: closed.workClosedAtIso,
        workClosedReason: 'completed',
      });
    },
    TEST_MS,
  );
});

describe('markAllRead with nothing to mark', () => {
  // @spec NOTIF-API-019, NOTIF-API-018
  it(
    'answers 2xx with markedCount 0 and commits nothing: no storeRev bump and no idempotency record',
    async () => {
      await start();
      const { a } = await threeBatches();
      const first = await markAllRead('admin', { upToNotificationId: a.at(-1).id });
      expectStatus(first, 200, 'the first markAllRead');
      h.advance(MINUTE_MS);
      await h.as('admin');
      const revBefore = h.storeRev();
      const idempotencyBefore = idempotencyRecordIds();
      const stateBefore = h.notificationsFor('admin');

      const res = await markAllRead('admin', { upToNotificationId: a.at(-1).id });

      expect(res.status).toBeGreaterThanOrEqual(200);
      expect(res.status).toBeLessThan(300);
      expect(res.body.data).toEqual({ markedCount: 0 });
      expect(res.body.effects.changed).toEqual([]);
      expect(res.body.meta.auditEventIds).toEqual([]);
      expect(h.storeRev()).toBe(revBefore);
      expect(idempotencyRecordIds()).toEqual(idempotencyBefore);
      expect(h.notificationsFor('admin')).toEqual(stateBefore);
    },
    TEST_MS,
  );
});

describe('markAllRead request rules', () => {
  // @spec NOTIF-API-016
  it(
    'answers 422 VALIDATION_FAILED at header.Idempotency-Key without the header, and marks nothing',
    async () => {
      await start();
      const { a } = await threeBatches();
      const revBefore = h.storeRev();

      const res = await markAllRead('admin', { upToNotificationId: a.at(-1).id }, { idempotencyKey: null });

      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
      expect(Object.keys(res.body.error.fields)).toContain('header.Idempotency-Key');
      expect(h.storeRev()).toBe(revBefore);
      for (const n of a) expect(h.notificationById(n.id).readAtIso).toBeNull();
    },
    TEST_MS,
  );

  // @spec NOTIF-ERR-006
  it.each([
    ['missing', () => ({})],
    ['malformed', () => ({ upToNotificationId: 'not-a-notification-id' })],
    ['unknown', () => ({ upToNotificationId: UNKNOWN_NOTIFICATION_ID })],
    ["another user's", () => ({ upToNotificationId: h.notificationsFor('admin2').sort(byId).at(-1).id })],
  ])('answers 422 VALIDATION_FAILED at upToNotificationId when it is %s, and marks nothing', async (_label, body) => {
    await start();
    await threeBatches();
    const revBefore = h.storeRev();
    const before = { admin: h.notificationsFor('admin'), admin2: h.notificationsFor('admin2') };

    const res = await markAllRead('admin', body());

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    expect(Object.keys(res.body.error.fields)).toContain('upToNotificationId');
    expect(h.storeRev()).toBe(revBefore);
    expect({ admin: h.notificationsFor('admin'), admin2: h.notificationsFor('admin2') }).toEqual(before);
  }, TEST_MS);

  // @spec NOTIF-API-001
  it(
    'answers 422 VALIDATION_FAILED at recipientUserId for a body naming a recipient, and marks nothing',
    async () => {
      await start();
      const { a } = await threeBatches();
      const revBefore = h.storeRev();
      const admin2Newest = h.notificationsFor('admin2').sort(byId).at(-1);

      const res = await markAllRead('admin', { upToNotificationId: a.at(-1).id, recipientUserId: admin2Newest.recipientUserId });

      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
      expect(Object.keys(res.body.error.fields)).toContain('recipientUserId');
      expect(h.storeRev()).toBe(revBefore);
    },
    TEST_MS,
  );
});

describe('no recipient in a query string', () => {
  // @spec NOTIF-API-001, DATA-API-045
  it(
    'answers 422 VALIDATION_FAILED at query.recipientUserId on summary, markRead and markAllRead, and marks nothing',
    async () => {
      await start();
      const { a } = await threeBatches();
      const other = h.notificationsFor('admin2').sort(byId).at(-1);
      const qs = `?recipientUserId=${encodeURIComponent(other.recipientUserId)}`;
      const client = await h.as('admin');
      const target = a[0];
      const revBefore = h.storeRev();
      const before = { admin: h.notificationsFor('admin'), admin2: h.notificationsFor('admin2') };

      const responses = [
        await client.post(`/api/notifications/queries/summary${qs}`, {}, { idempotencyKey: null }),
        await client.post(`/api/notifications/${encodeURIComponent(target.id)}/actions/markRead${qs}`, { baseVersion: target.version }),
        await client.post(`/api/notifications/actions/markAllRead${qs}`, { upToNotificationId: a.at(-1).id }),
      ];

      for (const res of responses) {
        expect(res.status).toBe(422);
        expect(res.body.error.code).toBe('VALIDATION_FAILED');
        expect(Object.keys(res.body.error.fields)).toEqual(['query.recipientUserId']);
      }
      expect(h.storeRev()).toBe(revBefore);
      expect({ admin: h.notificationsFor('admin'), admin2: h.notificationsFor('admin2') }).toEqual(before);
    },
    TEST_MS,
  );
});

describe('who may mark all read', () => {
  // @spec NOTIF-API-021, NOTIF-API-017
  it('declares notifications.markAllRead with notifications.read and no responsibility predicate, and DATA lists it as audit-exempt', () => {
    const registry = createRegistry();
    for (const component of productionAssembly()) component.register(registry);

    expect(declarationFor('notifications.markAllRead')).toEqual({ action: 'notifications.markAllRead', capability: ['notifications.read'], responsibility: null });
    expect(isAuditExempt('notifications', 'markAllRead')).toBe(true);
  });

  // @spec NOTIF-API-021, NOTIF-API-013
  it(
    'lets each of the six roles mark all of its own notifications read',
    async () => {
      await start();
      // qaLead: evaluation_submitted; qas: evaluation_closed_not_escalated.
      const closedOne = await submitHigh(h, 1);
      h.advance(MINUTE_MS);
      await actOk(h, 'qaLead', closedOne.id, 'closeNotEscalated', { comment: TEXTS.closeComment });
      // opsPersonnel and opsLead: evaluation_assigned_to_operations.
      h.advance(MINUTE_MS);
      const assigned = await submitHigh(h, 2);
      h.advance(MINUTE_MS);
      await actOk(h, 'qaLead', assigned.id, 'assignToOperations', { assignedOpsUserId: h.userId('opsPersonnel'), instructions: TEXTS.instructions });
      // admin: pending approval; director: activated (as requester and Program Director).
      h.advance(MINUTE_MS);
      const calendar = h.records('programCalendars').find((r) => r.programCode === 'HAVEN');
      const request = await createdRequest(await h.as('director'), { programCode: 'HAVEN', baseRevision: calendar.revision, proposedValue: closeAtFive(calendar) });
      h.advance(MINUTE_MS);
      await actedRequest(await h.as('admin2'), request.id, 'approve', { baseVersion: request.version, reason: DECISION_REASON });

      for (const [role, key] of [
        ['administrator', 'admin'],
        ['qas', 'qas'],
        ['qa_lead', 'qaLead'],
        ['ops_personnel', 'opsPersonnel'],
        ['ops_lead', 'opsLead'],
        ['program_director', 'director'],
      ]) {
        expect(h.account(key).role).toBe(role);
        const unread = h.notificationsFor(key).filter((n) => n.readAtIso === null);
        expect(unread.length, `${key} has unread notifications`).toBeGreaterThan(0);
        const newest = inIdOrder(key).at(-1);

        const res = await markAllRead(key, { upToNotificationId: newest.id });

        expectStatus(res, 200, `markAllRead as ${key}`);
        expect(res.body.data).toEqual({ markedCount: unread.length });
        expect(h.notificationsFor(key).filter((n) => n.readAtIso === null)).toEqual([]);
      }
    },
    TEST_MS,
  );
});
