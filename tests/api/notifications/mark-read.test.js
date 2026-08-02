// API tests for POST /api/notifications/:id/actions/markRead and the read
// access rules behind it (sub-slice 2g, area A9).
//
// Expected behavior comes from docs/intent/notifications/notifications-design.md
// (Read API: the markRead row, the errors table and the audit paragraph;
// Data Model: only readAtIso, workClosedAtIso and workClosedReason change;
// Context and Design Philosophy: notifications never change workflow state)
// and its EARS specs NOTIF-API-001, 010, 011, 016, 017, 018, NOTIF-ERR-001,
// 002 and NOTIF-MODEL-027; and from docs/intent/data-platform/data-platform-design.md
// (Shared conventions: Optimistic concurrency, Error envelope with
// `header.<Name>` paths, Endpoint style; Repository and JSON Store,
// Idempotency: a 2xx that changes no record commits nothing; Audit Event
// Store: markRead is in DATA's registry of audit-exempt actions).
//
// Every scenario runs on a server that assembles the real IAM, MDATA, SLA,
// EVAL, RECUR and NOTIF components (notif-eval-server.js), so notifications
// come from real producer actions:
//   - a High HAVEN submission sends `evaluation_submitted` to both HAVEN QA
//     Leads (qaLead, qaLead2) as `action` items on the review attempt;
//   - a Not Escalated close of that evaluation ends the review attempt, which
//     closes both items as `completed` and bumps each to version 2;
//   - Assign to Operations reaches the coach (opsPersonnel) and the Ops Leads;
//   - a Program Director's SLA calendar request reaches the Administrators at
//     `pending_approval`, and its immediate approval reaches the Program
//     Directors at `activated`.
//
// Each of the six roles marking its own item rests on NOTIF's declaration of
// `notifications.markRead` with IAM's `notifications.read` capability, held
// by all six roles (notifications design, Read API, Permission declarations;
// NOTIF-API-021); the test asserts only the status. `linkAvailable` is not
// asserted here (slice 3).
//
// Test data only: every name, email and MRN is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  assignToOps,
  dropNotificationsOf,
  editUser,
  MINUTE_MS,
  NOTIF_EVAL_ACCOUNTS as ACC,
  prepareNotifEvalStore,
  reloadNotifServer,
  requestFromLedger,
  startNotifServer,
  submitHigh,
  TEXTS,
} from '../../helpers/server/notif-eval-server.js';
import { actedRequest, closeAtFive, createdRequest, DECISION_REASON } from '../../helpers/server/sla-governance-steps.js';

/** A well-formed notification ID that no record carries. */
const UNKNOWN_NOTIFICATION_ID = 'NOTIF-01JA4M2Q7X9K3T5V8B0C6D1E2F';

let prepared;
let h = null;

beforeAll(async () => {
  prepared = await prepareNotifEvalStore();
}, 60_000);

afterEach(async () => {
  if (h) await h.close();
  h = null;
});

async function start() {
  h = await startNotifServer({ document: prepared.document });
  // A first sign-in commits IAM's `user.signed_in` audit event, so the two QA
  // Leads sign in before any test reads storeRev or the audit events.
  await h.as('qaLead');
  await h.as('qaLead2');
  return h;
}

/** POST /api/notifications/:id/actions/markRead as an account, with the body and options given. */
async function markRead(key, notificationId, body, opts) {
  return (await h.as(key)).action('notifications', notificationId, 'markRead', body, opts);
}

/** The committed notification with an ID (a deep copy), or undefined. */
function stored(id) {
  const record = h.repo.get('notifications', id);
  return record ? structuredClone(record) : undefined;
}

function auditEvents() {
  return h.repo.list('auditEvents', {}).map((event) => structuredClone(event));
}

function idempotencyRecordIds() {
  return h.repo.list('idempotencyRecords', {}).map((record) => record.id);
}

/**
 * Submits a High HAVEN evaluation and resolves to its ID and the two
 * `evaluation_submitted` items: `mine` (qaLead's) and `theirs` (qaLead2's).
 */
async function submittedWithItems() {
  const id = await submitHigh(h, prepared.fixture);
  const items = h.notifications({ entityId: id, type: 'evaluation_submitted' });
  const mine = items.find((n) => n.recipientUserId === ACC.qaLead.id);
  const theirs = items.find((n) => n.recipientUserId === ACC.qaLead2.id);
  expect(mine).toMatchObject({ version: 1, priority: 'action', readAtIso: null, workClosedAtIso: null, workClosedReason: null });
  expect(theirs).toMatchObject({ version: 1, priority: 'action', readAtIso: null, workClosedAtIso: null, workClosedReason: null });
  return { id, mine, theirs };
}

/** NOTIF's own collections and the idempotency records, which a notification write may touch. */
const NOTIF_OWN = new Set(['notifications', 'notificationLedger', 'outbox', 'idempotencyRecords']);

/** Every other stored collection (workflow, SLA, recurrence, governance, users, audit), soft-deleted records included. */
async function otherState() {
  const document = await h.readDocument();
  const names = Object.keys(document).filter((name) => Array.isArray(document[name]) && !NOTIF_OWN.has(name));
  expect(names).toEqual(expect.arrayContaining(['evaluations', 'slaOwnerEpisodes', 'recurrenceCases', 'slaConfigurationRequests', 'breachCategoryChangeSets', 'auditEvents']));
  return Object.fromEntries(names.map((name) => [name, h.repo.list(name, { includeDeleted: true }).map((r) => structuredClone(r))]));
}

/** The error body without its request ID, for comparing two error responses. */
function errorWithoutRequestId(body) {
  const { requestId, ...details } = body?.error?.details ?? {};
  return { ...body.error, details };
}

describe('markRead on an unread notification', () => {
  // @spec NOTIF-API-010, NOTIF-API-018, NOTIF-API-017
  it('sets readAtIso to the server clock, bumps the version to 2 and answers an empty auditEventIds without writing an audit event', async () => {
    await start();
    const { mine, theirs } = await submittedWithItems();
    h.advance(MINUTE_MS);
    const nowIso = h.clock.nowIso();
    const auditBefore = auditEvents();
    const revBefore = h.repo.storeRev();

    const res = await markRead('qaLead', mine.id, { baseVersion: 1 });

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      id: mine.id,
      recipientUserId: ACC.qaLead.id,
      type: 'evaluation_submitted',
      readAtIso: nowIso,
      version: 2,
      workClosedAtIso: null,
      workClosedReason: null,
    });
    expect(res.body.meta.auditEventIds).toEqual([]);
    expect(h.repo.storeRev()).toBe(revBefore + 1);
    expect(auditEvents()).toEqual(auditBefore);

    expect(stored(mine.id)).toEqual({
      ...mine,
      readAtIso: nowIso,
      version: 2,
      updatedAtIso: nowIso,
      updatedByUserId: ACC.qaLead.id,
    });
    expect(stored(theirs.id)).toEqual(theirs);
  });
});

describe('markRead on an already-read notification', () => {
  // @spec NOTIF-API-011, NOTIF-API-018
  it('answers 200 with the first readAtIso and version 2, and commits nothing: no storeRev bump and no idempotency record', async () => {
    await start();
    const { mine } = await submittedWithItems();
    h.advance(MINUTE_MS);
    const firstReadIso = h.clock.nowIso();
    const first = await markRead('qaLead', mine.id, { baseVersion: 1 });
    expect(first.status).toBe(200);
    expect(first.body.data).toMatchObject({ readAtIso: firstReadIso, version: 2 });

    h.advance(5 * MINUTE_MS);
    const before = stored(mine.id);
    const revBefore = h.repo.storeRev();
    const idempotencyBefore = idempotencyRecordIds();
    const auditBefore = auditEvents();

    const second = await markRead('qaLead', mine.id, { baseVersion: 2 });

    expect(second.status).toBe(200);
    expect(second.body.data).toMatchObject({ id: mine.id, readAtIso: firstReadIso, version: 2 });
    expect(second.body.meta.auditEventIds).toEqual([]);
    expect(h.repo.storeRev()).toBe(revBefore);
    expect(idempotencyRecordIds()).toEqual(idempotencyBefore);
    expect(auditEvents()).toEqual(auditBefore);
    expect(stored(mine.id)).toEqual(before);
  });
});

describe('markRead errors', () => {
  // @spec NOTIF-ERR-001, NOTIF-API-001
  it("answers 404 NOT_FOUND for another user's notification and for an unknown ID, indistinguishably, and changes nothing", async () => {
    await start();
    const { mine, theirs } = await submittedWithItems();
    const revBefore = h.repo.storeRev();

    const others = await markRead('qaLead2', mine.id, { baseVersion: 1 });
    const unknown = await markRead('qaLead2', UNKNOWN_NOTIFICATION_ID, { baseVersion: 1 });

    expect(others.status).toBe(404);
    expect(others.body.error.code).toBe('NOT_FOUND');
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe('NOT_FOUND');
    expect(errorWithoutRequestId(others.body)).toEqual(errorWithoutRequestId(unknown.body));
    expect(h.repo.storeRev()).toBe(revBefore);
    expect(stored(mine.id)).toEqual(mine);
    expect(stored(theirs.id)).toEqual(theirs);
  });

  // @spec NOTIF-ERR-002
  it('answers 409 STALE_VERSION with the latest notification (version 2, work closed) after a work closure bumped the version', async () => {
    await start();
    const { id, theirs } = await submittedWithItems();
    await h.step('qaLead', id, 'closeNotEscalated', { comment: TEXTS.closeComment });
    const closed = stored(theirs.id);
    expect(closed).toMatchObject({ version: 2, readAtIso: null, workClosedReason: 'completed' });
    expect(closed.workClosedAtIso).not.toBeNull();
    const revBefore = h.repo.storeRev();

    const res = await markRead('qaLead2', theirs.id, { baseVersion: 1 });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('STALE_VERSION');
    expect(res.body.error.details).toMatchObject({ baseVersion: 1, version: 2 });
    expect(res.body.error.details.latest).toMatchObject({
      id: theirs.id,
      recipientUserId: ACC.qaLead2.id,
      version: 2,
      readAtIso: null,
      workClosedAtIso: closed.workClosedAtIso,
      workClosedReason: 'completed',
    });
    expect(h.repo.storeRev()).toBe(revBefore);
    expect(stored(theirs.id)).toEqual(closed);

    // Sent again with the latest version, the read state is set and the work state kept.
    h.advance(MINUTE_MS);
    const retry = await markRead('qaLead2', theirs.id, { baseVersion: 2 });
    expect(retry.status).toBe(200);
    expect(retry.body.data).toMatchObject({
      readAtIso: h.clock.nowIso(),
      version: 3,
      workClosedAtIso: closed.workClosedAtIso,
      workClosedReason: 'completed',
    });
  });

  // @spec NOTIF-API-016
  it('answers 422 VALIDATION_FAILED at header.Idempotency-Key when the key is missing, and changes nothing', async () => {
    await start();
    const { mine } = await submittedWithItems();
    const revBefore = h.repo.storeRev();

    const res = await markRead('qaLead', mine.id, { baseVersion: 1 }, { idempotencyKey: null });

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    expect(Object.keys(res.body.error.fields)).toContain('header.Idempotency-Key');
    expect(h.repo.storeRev()).toBe(revBefore);
    expect(stored(mine.id)).toEqual(mine);
  });

  // @spec NOTIF-API-001
  it('answers 422 VALIDATION_FAILED at recipientUserId for a body naming a recipient, and marks nothing', async () => {
    await start();
    const { mine, theirs } = await submittedWithItems();
    const revBefore = h.repo.storeRev();

    const res = await markRead('qaLead', mine.id, { baseVersion: 1, recipientUserId: ACC.qaLead2.id });

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    expect(Object.keys(res.body.error.fields)).toContain('recipientUserId');
    expect(h.repo.storeRev()).toBe(revBefore);
    expect(stored(mine.id)).toEqual(mine);
    expect(stored(theirs.id)).toEqual(theirs);
  });
});

/** The calendar record of HAVEN as committed. */
function havenCalendar() {
  return h.repo.list('programCalendars', {}).find((r) => r.programCode === 'HAVEN');
}

/** A Program Director's pending HAVEN calendar request (activates on approval). */
async function pendingCalendarRequest() {
  const calendar = havenCalendar();
  expect(calendar).toBeDefined();
  h.advance(MINUTE_MS);
  return createdRequest(await h.as('director'), { proposedValue: closeAtFive(calendar), baseRevision: calendar.revision });
}

function itemOf(entityId, type, key) {
  return h.notifications({ entityId, type }).find((n) => n.recipientUserId === ACC[key].id);
}

/** For each role: the account key and a scenario that resolves to an item addressed to that account. */
const ROLE_ITEMS = [
  [
    'administrator',
    'admin',
    async () => {
      const pending = await pendingCalendarRequest();
      return itemOf(pending.id, 'sla_configuration_request_pending_approval', 'admin');
    },
  ],
  [
    'qas',
    'qas',
    async () => {
      const id = await submitHigh(h, prepared.fixture);
      await h.step('qaLead', id, 'closeNotEscalated', { comment: TEXTS.closeComment });
      return itemOf(id, 'evaluation_closed_not_escalated', 'qas');
    },
  ],
  [
    'qa_lead',
    'qaLead',
    async () => {
      const id = await submitHigh(h, prepared.fixture);
      return itemOf(id, 'evaluation_submitted', 'qaLead');
    },
  ],
  [
    'ops_personnel',
    'opsPersonnel',
    async () => {
      const id = await submitHigh(h, prepared.fixture);
      await assignToOps(h, id);
      return itemOf(id, 'evaluation_assigned_to_operations', 'opsPersonnel');
    },
  ],
  [
    'ops_lead',
    'opsLead',
    async () => {
      const id = await submitHigh(h, prepared.fixture);
      await assignToOps(h, id);
      return itemOf(id, 'evaluation_assigned_to_operations', 'opsLead');
    },
  ],
  [
    'program_director',
    'director',
    async () => {
      const pending = await pendingCalendarRequest();
      h.advance(MINUTE_MS);
      const approved = await actedRequest(await h.as('admin'), pending.id, 'approve', { baseVersion: pending.version, reason: DECISION_REASON });
      expect(approved.status).toBe('activated');
      return itemOf(pending.id, 'sla_configuration_request_activated', 'director');
    },
  ],
];

describe('every role marks its own notification', () => {
  // @spec NOTIF-API-010, NOTIF-API-001, NOTIF-API-021
  it.each(ROLE_ITEMS)('lets the %s role mark its own item read', async (role, key, scenario) => {
    await start();
    expect(h.accounts[key].role).toBe(role);
    const item = await scenario();
    expect(item).toBeDefined();

    const res = await markRead(key, item.id, { baseVersion: item.version });

    expect(res.status).toBe(200);
  });
});

describe('notifications never change the record they point at', () => {
  // @spec NOTIF-MODEL-027
  it("leaves the evaluation's version, status and SLA attempts unchanged when its notification is marked read", async () => {
    await start();
    const { id, mine } = await submittedWithItems();
    const before = h.evaluation(id);
    expect(before.status).toBe('submitted');

    h.advance(MINUTE_MS);
    const res = await markRead('qaLead', mine.id, { baseVersion: 1 });

    expect(res.status).toBe(200);
    expect(res.body.effects.changed.map((ref) => ref.collection)).toEqual(['notifications']);
    expect(res.body.effects.created).toEqual([]);
    expect(h.evaluation(id)).toEqual(before);
  });

  // @spec NOTIF-MODEL-027, NOTIF-API-017
  it('leaves the evaluation unchanged and writes no audit event when notifications.reconcile-work closes a work item', async () => {
    await start();
    const { id, theirs } = await submittedWithItems();
    const before = h.evaluation(id);
    const casesBefore = h.recurrenceCases();

    // qaLead2 leaves the review pool by a store edit that sends no recheck.
    h = await reloadNotifServer(h, { edit: (document, { atIso }) => editUser(document, ACC.qaLead2.id, { status: 'inactive' }, { atIso }) });
    const auditBefore = auditEvents();
    const stateBefore = await otherState();

    await h.runner.run('notifications.reconcile-work', { kind: 'manual' });

    const closed = stored(theirs.id);
    expect(closed).toMatchObject({ version: 2, readAtIso: null, workClosedReason: 'no_longer_assigned' });
    expect(closed.workClosedAtIso).not.toBeNull();
    expect(h.evaluation(id)).toEqual(before);
    expect(h.recurrenceCases()).toEqual(casesBefore);
    expect(auditEvents()).toEqual(auditBefore);
    expect(auditEvents().filter((e) => e.entityType === 'notification' || e.entityId === theirs.id)).toEqual([]);
    // Governance, SLA owner episodes and every other non-NOTIF collection are untouched too.
    expect(await otherState()).toEqual(stateBefore);
  });

  // @spec NOTIF-MODEL-027
  it('changes no workflow, SLA, recurrence or governance record when notify creates notifications', async () => {
    await start();
    const { id } = await submittedWithItems();
    const [row] = h.ledger({ entityId: id, type: 'evaluation_submitted' }).filter((r) => r.outcome === 'delivered');
    expect(row).toBeDefined();

    // Drop the submission's notifications so the same request creates them again.
    h = await reloadNotifServer(h, { edit: (document) => dropNotificationsOf(document, { entityId: id, type: 'evaluation_submitted' }) });
    expect(h.notifications({ entityId: id, type: 'evaluation_submitted' })).toEqual([]);
    const stateBefore = await otherState();

    const { commit } = await h.replayNotify(requestFromLedger(row), { actorKey: 'qas' });

    expect(commit).not.toBeNull();
    expect(h.notifications({ entityId: id, type: 'evaluation_submitted' }).map((n) => n.recipientUserId).sort()).toEqual([ACC.qaLead.id, ACC.qaLead2.id].sort());
    expect(await otherState()).toEqual(stateBefore);
  });

  // @spec NOTIF-API-017
  it('writes no audit event about a notification when an evaluation action closes its work item', async () => {
    await start();
    const { id, mine, theirs } = await submittedWithItems();
    const auditBefore = auditEvents().map((e) => e.id);

    const res = await h.act('qaLead', id, 'closeNotEscalated', { comment: TEXTS.closeComment });

    expect(res.status).toBe(200);
    expect(stored(mine.id)).toMatchObject({ version: 2, workClosedReason: 'completed' });
    expect(stored(theirs.id)).toMatchObject({ version: 2, workClosedReason: 'completed' });
    const added = auditEvents().filter((e) => !auditBefore.includes(e.id));
    expect(added.map((e) => e.id).sort()).toEqual([...res.body.meta.auditEventIds].sort());
    expect(added.filter((e) => e.entityType === 'notification')).toEqual([]);
    expect(added.filter((e) => e.entityId === mine.id || e.entityId === theirs.id)).toEqual([]);
  });
});
