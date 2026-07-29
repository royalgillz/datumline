// @vitest-environment node
//
// API tests for notify inside the producer's transaction (sub-slice 2g, area
// A2): an invalid notification request fails the whole producer commit, a
// valid one is written in the producer's commit, a commit that fails after
// notify ran persists nothing of it, a producer action whose recipients
// resolve to nobody still succeeds, and a stored notification changes only in
// its read and work state, each once.
//
// Expected behavior comes from docs/intent/notifications/notifications-design.md
// (Processing contract for one notify call: step 1 Validate, and "If the
// commit fails, nothing was written and nothing is published"; Data Model,
// Notification: only `readAtIso`, `workClosedAtIso` and `workClosedReason`
// change, each from null to a value, never back, and the commit validator
// rejects any other change with `500 INTEGRITY_VIOLATION`; Decisions: a
// missing recipient never fails the action) and its specs NOTIF-VAL-001 to
// 004, 006 to 008 and 012, NOTIF-REQ-007, 009 and 010 and NOTIF-MODEL-015
// and 016; and from the data platform design (Error envelope: `500
// INTERNAL_ERROR` logged with the request ID; Writer queue and commit: a
// failed commit writes nothing and emits nothing; Live update events and
// `GET /api/changes`).
//
// Requests reach NOTIF through the `notifprobe` component's `emit` action
// (notif-probe-component.js), which queues them, then writes a probe record and
// an audit event of its own, so a rolled-back commit leaves the store exactly
// as it was. Each invalid case travels with a valid `system_job_failing`
// request in the same call, which would notify both Administrators if any of
// the call were written. The evaluations the requests name are made by EVAL's
// real create with `submit: true`: a High HAVEN evaluation, whose open
// `qa_lead_review` attempt is owned by the QA Lead pool (so it has no
// missing-owner episode), and a Critical OTHER evaluation (OTHER has no QA
// Lead).
//
// Test data only: every name, email and MRN is fictional.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { currentOwnerOf, openAttemptOf } from '../../helpers/server/eval-scenarios.js';
import {
  evaluationRequest,
  isoPlus,
  MINUTE_MS,
  NOTIF_START_ISO,
  notifyRequest,
  recheckByEntity,
  recheckByRecipient,
  requestIdFor,
  stringsOf,
  systemJobFailing,
} from '../../helpers/server/notif-fixtures.js';
import { NOTIF_PROBE_COLLECTION } from '../../helpers/server/notif-probe-component.js';
import { NOTIF_ACCOUNTS, prepareNotifStore, startNotifServer } from '../../helpers/server/notif-test-server.js';
import { deactivateByStoreEdit, moveOutOfHavenByStoreEdit, openRecurrenceCase, reactivateByStoreEdit } from '../../helpers/server/notif-work-items.js';
import { testUlid } from '../../helpers/server/seeded-random.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ACC = NOTIF_ACCOUNTS;
const SETUP_MS = 180_000;
const TEST_MS = 60_000;
const START_MS = Date.parse(NOTIF_START_ISO);

/** A `HIS-` element ID that no evaluation holds. */
const ABSENT_HISTORY_ID = `HIS-${testUlid(991, START_MS)}`;

/** A `VER-` version ID that no evaluation holds. */
const ABSENT_VERSION_ID = `VER-${testUlid(992, START_MS)}`;

let server;
let submitted;

beforeAll(async () => {
  const prepared = await prepareNotifStore();
  server = await startNotifServer({ document: prepared.document, fixture: prepared.fixture, signIn: ['admin', 'qas'] });
  const { res, record } = await server.submitEvaluation('qas', 6);
  if (res.status !== 201) throw new Error(`Submitting the High HAVEN evaluation answered ${res.status}: ${res.text}`);
  submitted = record;
}, SETUP_MS);

afterAll(async () => {
  await server?.close();
  await closeAllTestServers();
});

/** What a commit could have written. */
function snapshot() {
  return {
    storeRev: server.storeRev(),
    notifications: server.notifications().length,
    ledger: server.ledgerRows().length,
    outbox: server.outbox().length,
    probes: server.probeRecords().length,
    auditEvents: server.auditEvents().length,
  };
}

function notificationsAbout(entityId, type) {
  return server.notifications().filter((n) => n.link?.entityId === entityId && (type === undefined || n.type === type));
}

/** The valid request that travels with every invalid one. */
function companion() {
  return systemJobFailing('store.backup', { dateIso: server.clock.nowIso() });
}

/** The version ID the submission appended. */
function submittedVersionId() {
  return submitted.versions.at(-1).id;
}

/**
 * Sends `invalid` with the companion through the probe and asserts the whole
 * producer commit rolled back: `500 INTERNAL_ERROR` carrying the request ID,
 * nothing written, and an error log line with that request ID.
 */
async function expectRolledBack(invalid, label) {
  const requestId = requestIdFor(label);
  const before = snapshot();
  const logsBefore = server.logs.length;

  const res = await server.emit('admin', [companion(), invalid], { requestId, label });

  expectErrorEnvelope(res, { status: 500, code: 'INTERNAL_ERROR', details: { requestId } });
  expect(res.headers['x-request-id']).toBe(requestId);
  expect(snapshot()).toEqual(before);
  expect(notificationsAbout('store.backup')).toEqual([]);
  expect(server.probeRecords().filter((r) => r.label === label)).toEqual([]);
  const lines = server.logs.slice(logsBefore).filter((line) => line.requestId === requestId);
  expect(lines.map((line) => line.level)).toContain('error');
  return res;
}

describe('an invalid notification request fails the producer action', () => {
  // @spec NOTIF-VAL-001, NOTIF-VAL-007, NOTIF-VAL-008
  it(
    'rolls back the whole commit for a type outside the catalog, answering 500 INTERNAL_ERROR logged with the request ID',
    async () => {
      await expectRolledBack(evaluationRequest('evaluation_teleported', submitted, submittedVersionId()), 'val-unknown-type');
    },
    TEST_MS,
  );

  // @spec NOTIF-VAL-002, NOTIF-VAL-007
  it(
    'rolls back the whole commit for a notify request without an entity',
    async () => {
      const { entity, ...withoutEntity } = evaluationRequest('evaluation_submitted', submitted, submittedVersionId());
      expect(entity).toEqual({ entityType: 'evaluation', entityId: submitted.id });
      await expectRolledBack(withoutEntity, 'val-no-entity');
    },
    TEST_MS,
  );

  // @spec NOTIF-VAL-003, NOTIF-VAL-007
  it(
    'rolls back the whole commit for programCode OTHER on a HAVEN evaluation',
    async () => {
      expect(submitted.programCode).toBe('HAVEN');
      await expectRolledBack(evaluationRequest('evaluation_submitted', submitted, submittedVersionId(), { programCode: 'OTHER' }), 'val-other-program');
    },
    TEST_MS,
  );

  // @spec NOTIF-VAL-004, NOTIF-VAL-007
  it(
    'rolls back the whole commit for a null programCode on a type that is not system_*, while a system_* type takes null',
    async () => {
      await expectRolledBack(evaluationRequest('evaluation_submitted', submitted, submittedVersionId(), { programCode: null }), 'val-null-program');

      const before = snapshot();
      const job = 'notifprobe.failing';
      const res = await server.emit('admin', [systemJobFailing(job, { dateIso: server.clock.nowIso() })], { requestId: requestIdFor('val-null-system') });
      expect(res.status).toBe(200);
      expect(server.storeRev()).toBe(before.storeRev + 1);
      expect(notificationsAbout(job).map((n) => n.programCode)).toEqual([null, null]);
    },
    TEST_MS,
  );

  // @spec NOTIF-VAL-006, NOTIF-VAL-007
  it(
    'rolls back the whole commit when the occurrenceRef names no element of the evaluation, and accepts the element the transition appended',
    async () => {
      expect(stringsOf(server.evaluation(submitted.id))).not.toContain(ABSENT_HISTORY_ID);
      expect(stringsOf(server.evaluation(submitted.id))).not.toContain(ABSENT_VERSION_ID);
      await expectRolledBack(evaluationRequest('evaluation_returned_for_rework', submitted, ABSENT_HISTORY_ID), 'val-absent-history');
      await expectRolledBack(evaluationRequest('evaluation_submitted', submitted, ABSENT_VERSION_ID), 'val-absent-version');

      // The version the submission appended resolves: the request is valid, and a
      // duplicate of what EVAL already sent, so it commits the probe only.
      const before = snapshot();
      const res = await server.emit('admin', [evaluationRequest('evaluation_submitted', submitted, submittedVersionId())]);
      expect(res.status).toBe(200);
      expect(snapshot()).toEqual({ ...before, storeRev: before.storeRev + 1, probes: before.probes + 1, auditEvents: before.auditEvents + 1 });
    },
    TEST_MS,
  );

  // @spec NOTIF-VAL-006, NOTIF-VAL-007
  it(
    'rolls back the whole commit when a recurrence_* occurrenceRef names no element of the case',
    async () => {
      const recurrenceCase = await openRecurrenceCase(server);
      // The submissions trigger sla.scan after the test debounce; let it finish before measuring.
      await new Promise((resolve) => setTimeout(resolve, 200));
      await server.runner.idle();
      // The clock moves drop every session; sign the Administrator in again before measuring.
      await server.as('admin');
      expect(stringsOf(recurrenceCase)).not.toContain(ABSENT_HISTORY_ID);
      const request = notifyRequest({
        type: 'recurrence_case_opened',
        entity: { entityType: 'recurrence_case', entityId: recurrenceCase.id },
        programCode: recurrenceCase.programCode,
        occurrenceRef: ABSENT_HISTORY_ID,
      });
      await expectRolledBack(request, 'val-absent-case-element');
    },
    SETUP_MS,
  );

  // @spec NOTIF-VAL-006, NOTIF-VAL-007
  it(
    'accepts evaluation_draft_deleted and evaluation_restored keyed by a timestamp, which names no element',
    async () => {
      const at = server.clock.nowIso();
      expect(stringsOf(server.evaluation(submitted.id)).filter((value) => value === at)).toEqual([]);
      for (const type of ['evaluation_draft_deleted', 'evaluation_restored']) {
        const before = snapshot();
        const res = await server.emit('admin', [evaluationRequest(type, submitted, at)], { requestId: requestIdFor(`val-timestamp-${type}`) });
        expect(res.status).toBe(200);
        expect(server.storeRev()).toBe(before.storeRev + 1);
        expect(server.probeRecords()).toHaveLength(before.probes + 1);
      }
    },
    TEST_MS,
  );

  // @spec NOTIF-VAL-012, NOTIF-VAL-007
  it(
    'rolls back the whole commit for a missing-owner request whose marker names no episode, or is not of the episode form',
    async () => {
      const attempt = openAttemptOf(server.evaluation(submitted.id));
      const entry = currentOwnerOf(attempt);
      expect(entry).toMatchObject({ ownerKind: 'role_pool', ownerRole: 'qa_lead' });
      const context = { attemptId: attempt.id, ownershipEntryId: entry.id };

      const noEpisode = evaluationRequest('sla_missing_owner', submitted, `${attempt.id}#${entry.id}#${NOTIF_START_ISO}`, { context });
      await expectRolledBack(noEpisode, 'val-no-episode');

      const malformed = evaluationRequest('sla_missing_owner', submitted, `${attempt.id}#${entry.id}`, { context });
      await expectRolledBack(malformed, 'val-malformed-marker');
    },
    TEST_MS,
  );
});

describe('a valid notify call in the producer transaction', () => {
  // @spec NOTIF-REQ-007
  it(
    'writes the notifications and their ledger rows in the producer commit: one storeRev, one commit time',
    async () => {
      const before = snapshot();
      const res = await server.emit('admin', [systemJobFailing('notifications.reconcile-work', { dateIso: server.clock.nowIso() })]);
      expect(res.status).toBe(200);
      expect(server.storeRev()).toBe(before.storeRev + 1);
      expect(res.body.meta.storeRev).toBe(before.storeRev + 1);

      const probe = server.probeRecords().find((r) => r.id === res.body.data.probeId);
      const created = notificationsAbout('notifications.reconcile-work');
      expect(created.map((n) => n.recipientUserId).sort()).toEqual([ACC.admin.id, ACC.admin2.id].sort());
      const rows = created.map((n) => server.ledgerRows({ notificationId: n.id })[0]);
      for (const record of [...created, ...rows]) expect(record.createdAtIso).toBe(probe.createdAtIso);
      expect(snapshot()).toEqual({ ...before, storeRev: before.storeRev + 1, notifications: before.notifications + 2, ledger: before.ledger + 2, probes: before.probes + 1, auditEvents: before.auditEvents + 1 });
    },
    TEST_MS,
  );

  // @spec NOTIF-REQ-009
  it(
    'persists none of what notify wrote when the transaction then fails to commit, and publishes no change ref',
    async () => {
      const job = 'recurrence.reconcile';
      const commits = [];
      const stop = server.repo.onCommit((commit) => commits.push(commit));
      const before = snapshot();
      try {
        const res = await server.emit('admin', [systemJobFailing(job, { dateIso: server.clock.nowIso() })], {
          invalidRecord: true,
          requestId: requestIdFor('req-009'),
        });
        expectErrorEnvelope(res, { status: 500, code: 'INTEGRITY_VIOLATION', details: { collection: NOTIF_PROBE_COLLECTION } });
        expect(snapshot()).toEqual(before);
        expect(notificationsAbout(job)).toEqual([]);
        expect(commits).toEqual([]);

        const changes = await (await server.as('admin')).get('/api/changes', { query: { epoch: server.storeEpoch(), sinceRev: before.storeRev } });
        expect(changes.status).toBe(200);
        expect(changes.body.data).toEqual({ storeEpoch: server.storeEpoch(), storeRev: before.storeRev, changes: [] });
      } finally {
        if (typeof stop === 'function') stop();
      }

      // The same request commits once the producer's own change is valid.
      const res = await server.emit('admin', [systemJobFailing(job, { dateIso: server.clock.nowIso() })]);
      expect(res.status).toBe(200);
      expect(notificationsAbout(job)).toHaveLength(2);
    },
    TEST_MS,
  );

  // @spec NOTIF-REQ-010
  it(
    'lets a producer action succeed when its required recipients resolve to nobody, recording the gap in the ledger',
    async () => {
      const { res, record } = await server.submitEvaluation('qasOther', 1, { programCode: 'OTHER' });
      expect(res.status).toBe(201);
      expect(record.status).toBe('submitted');
      expect(record.versions.at(-1).effectiveSeverity).toBe('critical');

      expect(notificationsAbout(record.id, 'evaluation_submitted')).toEqual([]);
      const rows = server.ledgerRows({ entityId: record.id, type: 'evaluation_submitted' });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        outcome: 'no_recipient',
        recipientUserId: null,
        notificationId: null,
        programCode: 'OTHER',
        occurrenceRef: record.versions.at(-1).id,
      });
      expect(rows[0].reason).toEqual(expect.any(String));
      expect(rows[0].reason.trim().length).toBeGreaterThan(0);
    },
    TEST_MS,
  );

  // @spec NOTIF-REQ-010
  it(
    'lets a submission succeed when every HAVEN QA Lead is ineligible, one inactive and one moved out of the program',
    async () => {
      await deactivateByStoreEdit(server, 'qaLead');
      await moveOutOfHavenByStoreEdit(server, 'qaLead2');
      try {
        const { res, record } = await server.submitEvaluation('qas', 7);
        expect(res.status).toBe(201);
        expect(record.status).toBe('submitted');
        expect(record.versions.at(-1).effectiveSeverity).toBe('high');

        expect(notificationsAbout(record.id, 'evaluation_submitted')).toEqual([]);
        const rows = server.ledgerRows({ entityId: record.id, type: 'evaluation_submitted' });
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          outcome: 'no_recipient',
          reason: 'no_eligible_recipient',
          recipientUserId: null,
          notificationId: null,
          programCode: 'HAVEN',
          occurrenceRef: record.versions.at(-1).id,
        });
      } finally {
        await reactivateByStoreEdit(server, 'qaLead');
        await server.updateUser('qaLead2', { programCodes: ['HAVEN'] });
      }
    },
    TEST_MS,
  );
});

describe('recheck requests', () => {
  // @spec NOTIF-REQ-002
  it(
    'create no notification and no ledger row, by entity or by recipient',
    async () => {
      const notificationsBefore = server.notifications();
      const ledgerBefore = server.ledgerRows();
      for (const [label, request] of [
        ['req-002-entity', recheckByEntity('evaluation', submitted.id)],
        ['req-002-recipient', recheckByRecipient(ACC.admin.id)],
      ]) {
        const before = snapshot();
        const res = await server.emit('admin', [request], { requestId: requestIdFor(label) });
        expect(res.status).toBe(200);
        expect(snapshot()).toEqual({ ...before, storeRev: before.storeRev + 1, probes: before.probes + 1, auditEvents: before.auditEvents + 1 });
      }
      // A recheck may close work items, so the notifications are compared by ID only.
      expect(server.notifications().map((n) => n.id)).toEqual(notificationsBefore.map((n) => n.id));
      expect(server.ledgerRows()).toEqual(ledgerBefore);
    },
    TEST_MS,
  );
});

describe('a stored notification', () => {
  /** Emits system_job_failing for a job and resolves to the Administrator's notification. */
  async function adminNotificationFor(job) {
    const res = await server.emit('admin', [systemJobFailing(job, { dateIso: server.clock.nowIso() })]);
    expect(res.status).toBe(200);
    const [notification] = notificationsAbout(job).filter((n) => n.recipientUserId === ACC.admin.id);
    expect(notification).toBeDefined();
    return notification;
  }

  function expectIntegrityViolation(res, notificationId) {
    expectErrorEnvelope(res, { status: 500, code: 'INTEGRITY_VIOLATION', details: { collection: 'notifications', id: notificationId } });
  }

  // @spec NOTIF-MODEL-015
  it(
    'changes readAtIso, workClosedAtIso and workClosedReason once each from null to a value, and never back to null or to another value',
    async () => {
      const notification = await adminNotificationFor('iam.prune');
      expect(notification.version).toBe(1);
      const t = server.clock.nowIso();

      let res = await server.editNotification(notification.id, { readAtIso: t });
      expect(res.status).toBe(200);
      let stored = server.notificationById(notification.id);
      expect(stored).toMatchObject({ readAtIso: t, version: 2, updatedAtIso: t, updatedByUserId: ACC.admin.id });

      res = await server.editNotification(notification.id, { readAtIso: null });
      expectIntegrityViolation(res, notification.id);
      expect(server.notificationById(notification.id)).toEqual(stored);

      res = await server.editNotification(notification.id, { readAtIso: isoPlus(t, MINUTE_MS) });
      expectIntegrityViolation(res, notification.id);
      expect(server.notificationById(notification.id)).toEqual(stored);

      res = await server.editNotification(notification.id, { workClosedAtIso: t, workClosedReason: 'completed' });
      expect(res.status).toBe(200);
      stored = server.notificationById(notification.id);
      expect(stored).toMatchObject({ readAtIso: t, workClosedAtIso: t, workClosedReason: 'completed', version: 3 });

      res = await server.editNotification(notification.id, { workClosedAtIso: null, workClosedReason: null });
      expectIntegrityViolation(res, notification.id);
      res = await server.editNotification(notification.id, { workClosedReason: 'withdrawn' });
      expectIntegrityViolation(res, notification.id);
      expect(server.notificationById(notification.id)).toEqual(stored);
    },
    TEST_MS,
  );

  const FROZEN_CHANGES = [
    ['type', 'system_outbox_dead'],
    ['recipientUserId', ACC.admin2.id],
    ['category', 'workflow'],
    ['priority', 'info'],
    ['params', { jobName: 'store.backup' }],
    ['link', { entityType: 'system', entityId: 'store.backup', focus: 'store.backup' }],
    ['programCode', 'HAVEN'],
    ['groupKey', 'system:store.backup'],
    ['actorUserId', ACC.admin2.id],
    ['causedByUserId', ACC.admin2.id],
    ['sourceRequestId', 'notif-a2-another-request'],
    ['sourceJobName', 'notifprobe.emit'],
    ['deduplicationKey', 'system_job_failing|store.backup|store.backup:2026-10-06|#changed'],
    ['workKey', 'job:store.backup'],
  ];

  let frozen;

  // @spec NOTIF-MODEL-016
  it.each(FROZEN_CHANGES)(
    'rejects a commit that changes %s with 500 INTEGRITY_VIOLATION and leaves the notification as it was',
    async (field, value) => {
      frozen ??= await adminNotificationFor('idempotency.prune');
      const before = server.notificationById(frozen.id);
      expect(before[field]).not.toEqual(value);
      const storeRev = server.storeRev();

      const res = await server.editNotification(frozen.id, { [field]: value });

      expectIntegrityViolation(res, frozen.id);
      expect(server.notificationById(frozen.id)).toEqual(before);
      expect(server.storeRev()).toBe(storeRev);
    },
    TEST_MS,
  );
});
