// Deduplication and ledger tests for NOTIF's notify(tx, requests), sub-slice
// 2g, area A4 (docs/intent/notifications/notifications-design.md, Processing
// contract steps 7 and 8, Data Model: Ledger entry, Notification Type Catalog
// and Deduplication Keys).
//
// Every test starts the real NOTIF component on a copy of one prepared store
// (notif-ledger-server.js) and sends SLA requests in the shapes SLA emits
// (sla-scan-store.js thresholdRequest and missingOwnerRequest) through
// tx.requestNotifications inside server.repo.transact: under the `sla.scan`
// job actor for a scan run, or under a user Actor with a request ID for an
// action transaction. One test runs the real `sla.scan` job twice.
//
// Ledger `reason` values are keys (notifications design, Ledger entry):
// `no_eligible_recipient` on `no_recipient` rows, the failing stale check's
// key on `stale_event` rows, null on `delivered` rows.
//
// Test data only: every account and record is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  documentWithOnly,
  LEDGER_ID_RE,
  NOTIF_A4_ACCOUNTS,
  NOTIF_A4_DUE_SOON_ISO,
  NOTIFICATION_ID_RE,
  prepareNotifLedgerStore,
  reloadNotifServer,
  SCAN_ACTOR,
  startNotifServer,
} from '../../helpers/server/notif-ledger-server.js';
import { currentEntryOf, missingOwnerRequest, SCAN_OPEN_ISO, thresholdRequest } from '../../helpers/server/sla-scan-store.js';

const PREPARE_TIMEOUT_MS = 180_000;
const TEST_TIMEOUT_MS = 60_000;
const EVENT_WAIT_MS = 5_000;

const QAS = NOTIF_A4_ACCOUNTS.qas;
const QA_LEAD = NOTIF_A4_ACCOUNTS.qaLead;
const ADMIN = NOTIF_A4_ACCOUNTS.admin;

/** The ledger fields NOTIF-LEDGER-007 requires on every row. */
const LEDGER_FIELDS = Object.freeze([
  'type',
  'category',
  'entityType',
  'entityId',
  'programCode',
  'occurrenceRef',
  'attemptId',
  'actorUserId',
  'causedByUserId',
  'sourceRequestId',
  'sourceJobName',
]);

let prepared;
let server = null;

beforeAll(async () => {
  prepared = await prepareNotifLedgerStore();
}, PREPARE_TIMEOUT_MS);

afterEach(async () => {
  if (server) await server.close();
  server = null;
});

function built() {
  return prepared.built;
}

/** The open attempt of a built evaluation (its only open one). */
function openAttempt(evaluation) {
  return evaluation.slaAttempts.find((a) => a.closedAtIso === null);
}

/** The first (closed) qas_submission attempt of a built evaluation. */
function firstAttempt(evaluation) {
  return evaluation.slaAttempts[0];
}

function dueSoonA() {
  const a = built().draftA;
  return thresholdRequest('sla_due_soon', a, openAttempt(a));
}

function overdueA() {
  const a = built().draftA;
  return thresholdRequest('sla_overdue', a, openAttempt(a));
}

function deliveredKey(type, evaluation, attempt, user) {
  return `${type}|${evaluation.id}|${attempt.chainRootAttemptId}|${user.id}`;
}

async function startFull() {
  server = await startNotifServer({ document: prepared.document });
  return server;
}

describe('deduplication within one notify call', () => {
  // @spec NOTIF-DEDUP-005
  it('creates one notification and one ledger row when the same request is queued twice in one call', async () => {
    const s = await startFull();
    const a = built().draftA;
    const attempt = openAttempt(a);

    const { commit } = await s.scanTx([dueSoonA(), dueSoonA()]);

    expect(commit).not.toBeNull();
    const notifications = s.notifications(a.id);
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({ recipientUserId: QAS.id, type: 'sla_due_soon', category: 'sla', priority: 'action' });
    const rows = s.ledger(a.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      outcome: 'delivered',
      recipientUserId: QAS.id,
      deduplicationKey: deliveredKey('sla_due_soon', a, attempt, QAS),
    });
  }, TEST_TIMEOUT_MS);

  // @spec NOTIF-DEDUP-005
  it('creates one notification and one ledger row when two requestNotifications calls queue the same request', async () => {
    const s = await startFull();
    const a = built().draftA;

    await s.repo.transact(
      async (tx) => {
        await tx.requestNotifications([dueSoonA()]);
        await tx.requestNotifications([dueSoonA()]);
      },
      { actor: SCAN_ACTOR, source: 'job' },
    );

    expect(s.notifications(a.id).map((n) => [n.type, n.recipientUserId])).toEqual([['sla_due_soon', QAS.id]]);
    expect(s.ledger(a.id).map((r) => [r.outcome, r.recipientUserId])).toEqual([['delivered', QAS.id]]);
  }, TEST_TIMEOUT_MS);
});

describe('deduplication against the ledger', () => {
  // @spec NOTIF-DEDUP-004, NOTIF-DEDUP-006
  it('adds no notification and no ledger row when the same request comes in a second transaction', async () => {
    const s = await startFull();
    const a = built().draftA;

    const first = await s.scanTx([dueSoonA()]);
    expect(first.commit).not.toBeNull();
    const notificationsAfterFirst = s.notifications(a.id);
    const rowsAfterFirst = s.ledger(a.id);
    expect(notificationsAfterFirst).toHaveLength(1);
    expect(rowsAfterFirst).toHaveLength(1);
    const storeRev = s.repo.storeRev();

    const second = await s.scanTx([dueSoonA()]);

    expect(second.commit).toBeNull();
    expect(s.repo.storeRev()).toBe(storeRev);
    expect(s.notifications(a.id)).toEqual(notificationsAfterFirst);
    expect(s.ledger(a.id)).toEqual(rowsAfterFirst);
  }, TEST_TIMEOUT_MS);

  // @spec NOTIF-DEDUP-004
  it('skips only the recipient whose key is already in the ledger and delivers to the other recipient of the same request', async () => {
    const s = await startFull();
    const a = built().draftA;
    const attempt = openAttempt(a);
    await s.scanTx([dueSoonA()]);
    const [dueSoonRow] = s.ledger(a.id);
    const qasOverdueKey = deliveredKey('sla_overdue', a, attempt, QAS);

    // QAS's Overdue key alone, committed in a transaction of its own.
    await s.repo.transact(
      async (tx) => {
        const { id, version, createdAtIso, createdByUserId, updatedAtIso, updatedByUserId, ...content } = dueSoonRow;
        await tx.insert('notificationLedger', { ...content, id: await tx.allocateId('NLG'), type: 'sla_overdue', deduplicationKey: qasOverdueKey });
      },
      { actor: SCAN_ACTOR, source: 'job' },
    );
    const rowsBefore = s.ledger(a.id);
    expect(rowsBefore.map((r) => r.deduplicationKey).sort()).toEqual([deliveredKey('sla_due_soon', a, attempt, QAS), qasOverdueKey].sort());

    const { commit } = await s.scanTx([overdueA()]);

    expect(commit).not.toBeNull();
    expect(s.notifications(a.id).filter((n) => n.type === 'sla_overdue').map((n) => [n.recipientUserId, n.priority])).toEqual([[QA_LEAD.id, 'escalation']]);
    const added = s.ledger(a.id).filter((r) => !rowsBefore.some((b) => b.id === r.id));
    expect(added.map((r) => [r.outcome, r.deduplicationKey])).toEqual([['delivered', deliveredKey('sla_overdue', a, attempt, QA_LEAD)]]);
  }, TEST_TIMEOUT_MS);

  // @spec NOTIF-DEDUP-004, NOTIF-DEDUP-007
  it('writes nothing for a suppressed outcome whose key is already in the ledger', async () => {
    const s = await startFull();
    const { orphanC } = built();
    const request = () => thresholdRequest('sla_overdue', orphanC, openAttempt(orphanC));
    const noRecipientKey = `sla_overdue|${orphanC.id}|${openAttempt(orphanC).chainRootAttemptId}|#no_recipient`;

    const first = await s.scanTx([request()]);
    expect(first.commit).not.toBeNull();
    const rows = s.ledger(orphanC.id);
    expect(rows.map((r) => [r.outcome, r.deduplicationKey])).toEqual([['no_recipient', noRecipientKey]]);
    const storeRev = s.repo.storeRev();

    const second = await s.scanTx([request()]);

    expect(second.commit).toBeNull();
    expect(s.repo.storeRev()).toBe(storeRev);
    expect(s.ledger(orphanC.id)).toEqual(rows);
    expect(s.notifications(orphanC.id)).toEqual([]);
  }, TEST_TIMEOUT_MS);

  // @spec NOTIF-DEDUP-006
  it('adds nothing when the real sla.scan job reruns over the same occurrence', async () => {
    const a = built().draftA;
    const attempt = openAttempt(a);
    server = await startNotifServer({ document: documentWithOnly(prepared.document, [a]), clockIso: NOTIF_A4_DUE_SOON_ISO });
    const s = server;

    await s.runScanAt(NOTIF_A4_DUE_SOON_ISO);

    const notifications = s.notifications(a.id);
    expect(notifications.map((n) => ({ type: n.type, recipientUserId: n.recipientUserId, priority: n.priority }))).toEqual([
      { type: 'sla_due_soon', recipientUserId: QAS.id, priority: 'action' },
    ]);
    const rows = s.ledger(a.id);
    expect(rows.map((r) => [r.outcome, r.deduplicationKey, r.sourceJobName])).toEqual([
      ['delivered', deliveredKey('sla_due_soon', a, attempt, QAS), 'sla.scan'],
    ]);

    await s.runScanAt(NOTIF_A4_DUE_SOON_ISO);

    expect(s.notifications(a.id)).toEqual(notifications);
    expect(s.ledger(a.id)).toEqual(rows);
  }, TEST_TIMEOUT_MS);

  // @spec NOTIF-DEDUP-003, NOTIF-DEDUP-008
  it('rejects a second ledger row with an existing key, and a failed commit leaves its keys out of the deduplication set', async () => {
    const s = await startFull();
    const a = built().draftA;
    const attempt = openAttempt(a);
    await s.scanTx([dueSoonA()]);
    const [existing] = s.ledger(a.id);

    let rejection = null;
    try {
      await s.repo.transact(
        async (tx) => {
          const { id, version, createdAtIso, createdByUserId, updatedAtIso, updatedByUserId, ...content } = existing;
          await tx.insert('notificationLedger', { ...content, id: tx.allocateId('NLG') });
          await tx.requestNotifications([overdueA()]);
        },
        { actor: SCAN_ACTOR, source: 'job' },
      );
    } catch (error) {
      rejection = error;
    }

    expect(rejection).not.toBeNull();
    expect(rejection.status).toBe(500);
    expect(rejection.code).toBe('INTEGRITY_VIOLATION');
    expect(rejection.details.invariant).toBe('unique_key');
    expect(rejection.details.collection).toBe('notificationLedger');
    expect(s.ledger(a.id)).toEqual([existing]);
    expect(s.notifications(a.id)).toHaveLength(1);

    // The overdue keys computed in the rejected transaction were never committed,
    // so the same request now delivers.
    const { commit } = await s.scanTx([overdueA()]);

    expect(commit).not.toBeNull();
    const overdue = s
      .notifications(a.id)
      .filter((n) => n.type === 'sla_overdue')
      .map((n) => [n.recipientUserId, n.priority])
      .sort();
    expect(overdue).toEqual([[QAS.id, 'action'], [QA_LEAD.id, 'escalation']].sort());
    const keys = s.ledger().map((r) => r.deduplicationKey);
    expect(new Set(keys).size).toBe(keys.length);
    expect(s.ledger(a.id).map((r) => r.deduplicationKey).sort()).toEqual(
      [
        deliveredKey('sla_due_soon', a, attempt, QAS),
        deliveredKey('sla_overdue', a, attempt, QAS),
        deliveredKey('sla_overdue', a, attempt, QA_LEAD),
      ].sort(),
    );
  }, TEST_TIMEOUT_MS);

  // @spec NOTIF-DEDUP-008, NOTIF-DEDUP-006
  it('keeps the deduplication set across a restart, built from the stored ledger', async () => {
    const a = built().draftA;
    const attempt = openAttempt(a);
    const first = await startFull();
    await first.scanTx([dueSoonA()]);
    const notificationsBefore = first.notifications(a.id);
    const rowsBefore = first.ledger(a.id);
    expect(rowsBefore).toHaveLength(1);

    server = await reloadNotifServer(first);
    const s = server;
    expect(s.ledger(a.id)).toEqual(rowsBefore);

    const again = await s.scanTx([dueSoonA()]);

    expect(again.commit).toBeNull();
    expect(s.notifications(a.id)).toEqual(notificationsBefore);
    expect(s.ledger(a.id)).toEqual(rowsBefore);

    // A new occurrence for the same evaluation still delivers after the restart.
    await s.scanTx([overdueA()]);
    expect(s.ledger(a.id).map((r) => r.deduplicationKey).sort()).toEqual(
      [
        deliveredKey('sla_due_soon', a, attempt, QAS),
        deliveredKey('sla_overdue', a, attempt, QAS),
        deliveredKey('sla_overdue', a, attempt, QA_LEAD),
      ].sort(),
    );
  }, TEST_TIMEOUT_MS);
});

describe('ledger rows', () => {
  // @spec NOTIF-LEDGER-001, NOTIF-LEDGER-002
  it('allocates NLG-<ULID> IDs at version 1 and refuses any change to a row', async () => {
    const s = await startFull();
    const a = built().draftA;
    await s.scanTx([dueSoonA()]);
    const [row] = s.ledger(a.id);

    expect(row.id).toMatch(LEDGER_ID_RE);
    expect(row.version).toBe(1);

    const error = await s.editLedger(row.id, { reason: 'Changed after insert.' });

    expect(error).not.toBeNull();
    expect(error.status).toBe(500);
    expect(error.code).toBe('INTEGRITY_VIOLATION');
    expect(error.details.invariant).toBe('append_only');
    expect(s.repo.get('notificationLedger', row.id)).toEqual(row);

    // Later notify calls leave the row as inserted.
    await s.scanTx([overdueA()]);
    expect(s.repo.get('notificationLedger', row.id)).toEqual(row);
    for (const r of s.ledger()) {
      expect(r.id).toMatch(LEDGER_ID_RE);
      expect(r.version).toBe(1);
    }
  }, TEST_TIMEOUT_MS);

  // @spec NOTIF-LEDGER-003, NOTIF-LEDGER-004, NOTIF-DEDUP-003
  it('writes one row per delivered notification, per empty required set and per stale request, and none for another suppressed request', async () => {
    const s = await startFull();
    const { draftA, routineB, orphanC, reviewD } = built();

    await s.scanTx([
      dueSoonA(),
      thresholdRequest('sla_overdue', orphanC, openAttempt(orphanC)),
      thresholdRequest('sla_due_soon', routineB, openAttempt(routineB)),
      thresholdRequest('sla_overdue', reviewD, firstAttempt(reviewD)),
    ]);

    expect(s.ledger(draftA.id).map((r) => r.outcome)).toEqual(['delivered']);
    expect(s.notifications(draftA.id)).toHaveLength(1);

    const noRecipient = s.ledger(orphanC.id);
    expect(noRecipient.map((r) => [r.outcome, r.deduplicationKey])).toEqual([
      ['no_recipient', `sla_overdue|${orphanC.id}|${openAttempt(orphanC).chainRootAttemptId}|#no_recipient`],
    ]);
    expect(s.notifications(orphanC.id)).toEqual([]);

    // A routine review's Due Soon is suppressed with no ledger row (NOTIF-SLA-022).
    expect(s.ledger(routineB.id)).toEqual([]);
    expect(s.notifications(routineB.id)).toEqual([]);

    const stale = s.ledger(reviewD.id);
    expect(stale.map((r) => [r.outcome, r.deduplicationKey])).toEqual([
      ['stale_event', `sla_overdue|${reviewD.id}|${firstAttempt(reviewD).chainRootAttemptId}|#stale_event`],
    ]);
    expect(s.notifications(reviewD.id)).toEqual([]);

    const all = s.ledger();
    expect(all).toHaveLength(3);
    for (const row of all) expect(['delivered', 'no_recipient', 'stale_event']).toContain(row.outcome);
    const keys = all.map((r) => r.deduplicationKey);
    expect(new Set(keys).size).toBe(3);
  }, TEST_TIMEOUT_MS);

  // @spec NOTIF-LEDGER-005, NOTIF-LEDGER-006
  it('sets recipient and notification on delivered rows only, and a reason on suppressed rows', async () => {
    const s = await startFull();
    const { draftA, orphanC, reviewD } = built();

    await s.scanTx([
      dueSoonA(),
      thresholdRequest('sla_overdue', orphanC, openAttempt(orphanC)),
      thresholdRequest('sla_overdue', reviewD, firstAttempt(reviewD)),
    ]);

    const [delivered] = s.ledger(draftA.id);
    const [notification] = s.notifications(draftA.id);
    expect(notification.id).toMatch(NOTIFICATION_ID_RE);
    expect(delivered).toMatchObject({ outcome: 'delivered', recipientUserId: QAS.id, notificationId: notification.id, reason: null });
    expect(notification).toMatchObject({ recipientUserId: QAS.id, deduplicationKey: delivered.deduplicationKey });

    for (const row of [...s.ledger(orphanC.id), ...s.ledger(reviewD.id)]) {
      expect(['no_recipient', 'stale_event']).toContain(row.outcome);
      expect(row.recipientUserId).toBeNull();
      expect(row.notificationId).toBeNull();
      expect(row.reason).toBe(row.outcome === 'no_recipient' ? 'no_eligible_recipient' : 'attempt_not_open');
    }
    expect(s.ledger(orphanC.id).map((r) => r.outcome)).toEqual(['no_recipient']);
    expect(s.ledger(reviewD.id).map((r) => r.outcome)).toEqual(['stale_event']);
    expect(s.ledger(orphanC.id)).toHaveLength(1);
    expect(s.ledger(reviewD.id)).toHaveLength(1);
  }, TEST_TIMEOUT_MS);

  // @spec NOTIF-LEDGER-007
  it('records type, category, request reference and origin on every row', async () => {
    const s = await startFull();
    const { draftA, orphanC, reviewD, poolH } = built();
    const attemptA = openAttempt(draftA);
    const attemptC = openAttempt(orphanC);
    const closedD = firstAttempt(reviewD);
    const reviewH = openAttempt(poolH);
    const entryH = currentEntryOf(reviewH);

    await s.scanTx([dueSoonA(), thresholdRequest('sla_overdue', orphanC, attemptC), thresholdRequest('sla_overdue', reviewD, closedD)]);
    await s.userTx(NOTIF_A4_ACCOUNTS.outsider, [missingOwnerRequest(poolH, reviewH, entryH.id, SCAN_OPEN_ISO)], 'req-notif-a4-ledger-007');

    const scanOrigin = { actorUserId: null, causedByUserId: null, sourceRequestId: null, sourceJobName: 'sla.scan' };
    expect(s.ledger(draftA.id)).toEqual([
      expect.objectContaining({
        type: 'sla_due_soon',
        category: 'sla',
        entityType: 'evaluation',
        entityId: draftA.id,
        programCode: 'HAVEN',
        occurrenceRef: attemptA.chainRootAttemptId,
        attemptId: attemptA.id,
        outcome: 'delivered',
        recipientUserId: QAS.id,
        ...scanOrigin,
      }),
    ]);
    expect(s.ledger(orphanC.id)).toEqual([
      expect.objectContaining({
        type: 'sla_overdue',
        category: 'sla',
        entityType: 'evaluation',
        entityId: orphanC.id,
        programCode: 'OTHER',
        occurrenceRef: attemptC.chainRootAttemptId,
        attemptId: attemptC.id,
        outcome: 'no_recipient',
        ...scanOrigin,
      }),
    ]);
    expect(s.ledger(reviewD.id)).toEqual([
      expect.objectContaining({
        type: 'sla_overdue',
        category: 'sla',
        entityType: 'evaluation',
        entityId: reviewD.id,
        programCode: 'HAVEN',
        occurrenceRef: closedD.chainRootAttemptId,
        attemptId: closedD.id,
        outcome: 'stale_event',
        ...scanOrigin,
      }),
    ]);
    expect(s.ledger(poolH.id)).toEqual([
      expect.objectContaining({
        type: 'sla_missing_owner',
        category: 'sla',
        entityType: 'evaluation',
        entityId: poolH.id,
        programCode: 'OTHER',
        occurrenceRef: `${reviewH.id}#${entryH.id}#${SCAN_OPEN_ISO}`,
        attemptId: reviewH.id,
        outcome: 'delivered',
        recipientUserId: ADMIN.id,
        actorUserId: null,
        causedByUserId: null,
        sourceRequestId: 'req-notif-a4-ledger-007',
        sourceJobName: null,
      }),
    ]);

    const rows = s.ledger();
    expect(rows).toHaveLength(4);
    for (const row of rows) {
      for (const field of LEDGER_FIELDS) expect(row).toHaveProperty(field);
    }
  }, TEST_TIMEOUT_MS);

  // @spec NOTIF-LEDGER-008
  it('publishes the new notification to its recipient and no notificationLedger ref', async () => {
    const s = await startFull();
    const a = built().draftA;
    const stream = await s.openStream('qas');

    const { commit } = await s.scanTx([dueSoonA()]);

    expect(commit).not.toBeNull();
    const [notification] = s.notifications(a.id);
    const [row] = s.ledger(a.id);
    expect(row.notificationId).toBe(notification.id);
    expect(s.commits.find((c) => c.storeRev === commit.storeRev)?.collections).toEqual(
      expect.arrayContaining(['notifications', 'notificationLedger']),
    );

    const event = await stream.waitFor((e) => e.event === 'change' && e.data?.storeRev === commit.storeRev, EVENT_WAIT_MS);

    expect(event.data.changes).toEqual([{ collection: 'notifications', id: notification.id, version: 1, op: 'created' }]);
    expect(event.data.changes.some((c) => c.collection === 'notificationLedger')).toBe(false);
  }, TEST_TIMEOUT_MS);
});
