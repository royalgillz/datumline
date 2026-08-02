// @vitest-environment node
//
// Server tests for NOTIF's notification pipeline core (sub-slice 2g, area A2):
// the collections NOTIF registers and the actions it offers, the stored
// shape of a delivered notification, where a notification records its
// origin, and how `notify(tx, requests)` reads the producer's transaction and
// rechecks open work.
//
// Expected behavior comes from docs/intent/notifications/notifications-design.md
// (Notification request; Processing contract for one notify call, steps 1 to
// 9; Data Model: Notification, Ledger entry, Outbox entry; Actor Exclusion;
// Work Items; Outbound Channels: Configuration) and its specs NOTIF-MODEL-001
// to 003, 007 to 009, 011 to 014, 023, 024, 029 to 031, NOTIF-REQ-004 to 006,
// 008, 011, NOTIF-RESOLVE-012, 013, NOTIF-ACTOR-002 and NOTIF-OUT-001, 002;
// and from the data platform design (Repository interface: `tx.insert`
// returns a provisional record whose envelope is stamped at commit, and the
// unit of work passes every queued request to `notify` once per transaction,
// after every producer change and before envelopes are stamped; Background
// Job Runner: `ctx.notify` inside `transact`; Seed generator step 4: a seed
// step's request ID is `seed-<planVersion>-<stepNumber>`).
//
// Requests are handed to NOTIF by the `notifprobe` test component
// (notif-probe-component.js) through the real unit of work: from an API
// request (`emit`), from a job (`notifprobe.emit`), from a seed step replayed
// through the action entry, and from direct transactions on the repository.
// Real producers (EVAL's create with submit, SLA's configuration request)
// supply the records a request names. `system_job_failing` is the request type
// that needs no stored record: the Admins rule resolves to `admin` and
// `admin2`, and its work item stays open while the named job has not run
// since startup, so these tests name jobs that never run here (scheduling is
// off, and EVAL's pre-action runs touch only `sla.activations`).
//
// Test data only: every name, email and MRN is fictional.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createRegistry } from '../../../server/registry.js';

import { currentOwnerOf } from '../../helpers/server/eval-scenarios.js';
import {
  dedupKey,
  DAY_MS,
  ENVELOPE_FIELDS,
  evaluationRequest,
  governanceRequest,
  NOTIF_ID_RE,
  NOTIFICATION_FIELDS,
  recheckByEntity,
  recheckByRecipient,
  requestIdFor,
  stringsOf,
  systemJobFailing,
  USR_ID_RE,
  utcDateOf,
} from '../../helpers/server/notif-fixtures.js';
import { NOTIF_PROBE_AUDIT, NOTIF_PROBE_COLLECTION, NOTIF_PROBE_JOBS, seedRequestId } from '../../helpers/server/notif-probe-component.js';
import {
  NOTIF_ACCOUNTS,
  notifComponent,
  prepareNotifStore,
  productionAssembly,
  recordRegistrations,
  reloadNotifServer,
  spyOnNotify,
  startNotifServer,
} from '../../helpers/server/notif-test-server.js';
import { approveScheduled, pendingCalendarRequest } from '../../helpers/server/notif-work-items.js';
import { closeAtFive, createdRequest } from '../../helpers/server/sla-governance-steps.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ACC = NOTIF_ACCOUNTS;
const SETUP_MS = 180_000;
const TEST_MS = 60_000;
const NOTIF_COLLECTIONS = Object.freeze(['notifications', 'notificationLedger', 'outbox']);

let prepared;

beforeAll(async () => {
  prepared = await prepareNotifStore();
}, SETUP_MS);

afterAll(async () => {
  await closeAllTestServers();
});

function startServer(opts = {}) {
  return startNotifServer({ document: prepared.document, fixture: prepared.fixture, ...opts });
}

/** The committed notifications about one linked entity, optionally of one type. */
function notificationsAbout(server, entityId, type) {
  return server.notifications().filter((n) => n.link?.entityId === entityId && (type === undefined || n.type === type));
}

/** The recipient IDs of notifications, sorted. */
function recipientsOf(notifications) {
  return notifications.map((n) => n.recipientUserId).sort();
}

function sorted(ids) {
  return [...ids].sort();
}

function withoutNotifyChannels(fn) {
  const saved = process.env.NOTIFY_CHANNELS;
  delete process.env.NOTIFY_CHANNELS;
  try {
    return fn();
  } finally {
    if (saved !== undefined) process.env.NOTIFY_CHANNELS = saved;
  }
}

function registerProduction({ notif = notifComponent } = {}) {
  const registry = createRegistry();
  for (const component of productionAssembly({ notif })) component.register(registry);
  return registry;
}

describe('what NOTIF registers', () => {
  // @spec NOTIF-MODEL-023
  it('registers notifications, notificationLedger and outbox as NOTIF collections that are not soft-deletable', () => {
    const registry = withoutNotifyChannels(() => registerProduction());
    for (const name of NOTIF_COLLECTIONS) {
      const entry = registry.collections().find((c) => c.name === name);
      expect(entry, `${name} is registered`).toBeDefined();
      expect(entry.owner).toBe('NOTIF');
      expect(entry.softDelete).toBe(false);
      expect(entry.restoreAction ?? null).toBeNull();
    }
  });

  // @spec NOTIF-MODEL-024, NOTIF-MODEL-029
  it('registers markRead on notifications as its only action, so no action creates, edits or deletes a notification, a ledger row or an outbox entry', () => {
    const { component, recorded } = recordRegistrations(notifComponent);
    const registry = withoutNotifyChannels(() => registerProduction({ notif: component }));

    // markAllRead joins in slice 3 (Read API); in sub-slice 2g markRead is the one action.
    const actionNames = recorded.actions.map((a) => `${a.collection}.${a.name}`).filter((name) => name !== 'notifications.markAllRead');
    expect(actionNames).toEqual(['notifications.markRead']);
    expect(recorded.actions.find((a) => a.name === 'markRead').kind).toBe('record');
    expect(recorded.provided).toContain('notif.notify');

    for (const collection of NOTIF_COLLECTIONS) {
      for (const name of ['create', 'update', 'edit', 'delete', 'remove', 'softDelete', 'restore', 'markUnread', 'purge']) {
        expect(registry.actionFor(collection, name), `${collection}.${name}`).toBeNull();
      }
    }
    expect(registry.actionFor('notificationLedger', 'markRead')).toBeNull();
    expect(registry.actionFor('outbox', 'markRead')).toBeNull();
    // The one query is the bell's summary (Read API, slice 3); no query writes.
    expect(recorded.queries.map((q) => `${q.collection}.${q.name}`)).toEqual(['notifications.summary']);
  });

  // @spec NOTIF-OUT-001
  it('defaults NOTIFY_CHANNELS to empty: unset, NOTIF registers notifications.reconcile-work and no outbox drain', () => {
    const registry = withoutNotifyChannels(() => {
      expect(process.env.NOTIFY_CHANNELS).toBeUndefined();
      return registerProduction();
    });
    const notifJobs = registry
      .jobs()
      .filter((job) => job.owner === 'NOTIF')
      .map((job) => job.name);
    expect(notifJobs).toEqual(['notifications.reconcile-work']);
    expect(registry.jobs().map((job) => job.name)).not.toContain('notifications.outbox-drain');
  });
});

describe('a delivered notification', () => {
  let server;

  beforeAll(async () => {
    server = await startServer({ signIn: ['admin'] });
  }, SETUP_MS);

  afterAll(async () => {
    await server?.close();
  });

  const nowIso = () => server.clock.nowIso();

  // @spec NOTIF-MODEL-001, NOTIF-MODEL-002, NOTIF-MODEL-003, NOTIF-MODEL-014, NOTIF-RESOLVE-012
  it(
    'is one record per remaining recipient, addressed by user ID, holding exactly the model fields with read and work state null, beside one delivered ledger row',
    async () => {
      const notificationsBefore = server.notifications().length;
      const ledgerBefore = server.ledgerRows().length;

      const res = await server.emit('admin', [systemJobFailing('store.backup', { dateIso: nowIso() })]);
      expect(res.status).toBe(200);

      const created = server.notifications().slice(notificationsBefore);
      const rows = server.ledgerRows().slice(ledgerBefore);
      expect(recipientsOf(created)).toEqual(sorted([ACC.admin.id, ACC.admin2.id]));
      expect(rows).toHaveLength(2);

      for (const notification of created) {
        expect(notification.id).toMatch(NOTIF_ID_RE);
        expect(notification.recipientUserId).toMatch(USR_ID_RE);
        expect(Object.keys(notification).sort()).toEqual([...ENVELOPE_FIELDS, ...NOTIFICATION_FIELDS].sort());
        expect(notification.version).toBe(1);
        expect(notification.readAtIso).toBeNull();
        expect(notification.workClosedAtIso).toBeNull();
        expect(notification.workClosedReason).toBeNull();

        const recipient = notification.recipientUserId === ACC.admin.id ? ACC.admin : ACC.admin2;
        const strings = stringsOf(notification);
        expect(strings.some((s) => s.includes(recipient.email))).toBe(false);
        expect(strings.some((s) => s.includes(recipient.name))).toBe(false);

        const ledgerRow = rows.find((row) => row.notificationId === notification.id);
        expect(ledgerRow).toMatchObject({ outcome: 'delivered', recipientUserId: notification.recipientUserId, type: 'system_job_failing' });
      }
    },
    TEST_MS,
  );

  // @spec NOTIF-MODEL-007, NOTIF-MODEL-008, NOTIF-MODEL-012
  it(
    'copies its delivered ledger row key, groups by the linked entity and carries a null programCode for a system type',
    async () => {
      const at = nowIso();
      const job = 'idempotency.prune';
      expect((await server.emit('admin', [systemJobFailing(job, { dateIso: at })])).status).toBe(200);

      const [notification] = notificationsAbout(server, job, 'system_job_failing').filter((n) => n.recipientUserId === ACC.admin.id);
      const occurrenceRef = `${job}:${utcDateOf(at)}`;
      expect(notification.deduplicationKey).toBe(dedupKey({ type: 'system_job_failing', entityId: job, occurrenceRef, recipientUserId: ACC.admin.id }));

      const [ledgerRow] = server.ledgerRows({ notificationId: notification.id });
      expect(ledgerRow.deduplicationKey).toBe(notification.deduplicationKey);
      expect(ledgerRow.occurrenceRef).toBe(occurrenceRef);

      expect(notification.link).toEqual({ entityType: 'system', entityId: job, focus: job });
      expect(notification.groupKey).toBe(`system:${job}`);
      expect(notification.programCode).toBeNull();
      expect(ledgerRow.programCode).toBeNull();
    },
    TEST_MS,
  );

  // @spec NOTIF-MODEL-009, NOTIF-ACTOR-002
  it(
    'takes actorUserId and causedByUserId from the request as the producer gave them, copies both and excludes both',
    async () => {
      const at = nowIso();

      // Signed in as admin, the producer names admin2 as the actor: NOTIF keeps
      // admin2, so admin2 is excluded and admin is told.
      expect((await server.emit('admin', [systemJobFailing('iam.prune', { dateIso: at, actorUserId: ACC.admin2.id })])).status).toBe(200);
      const byActor = notificationsAbout(server, 'iam.prune', 'system_job_failing');
      expect(recipientsOf(byActor)).toEqual([ACC.admin.id]);
      expect(byActor[0].actorUserId).toBe(ACC.admin2.id);
      expect(byActor[0].causedByUserId).toBeNull();
      expect(server.ledgerRows({ notificationId: byActor[0].id })[0]).toMatchObject({ actorUserId: ACC.admin2.id, causedByUserId: null });

      // A null actor stays null: the signed-in admin is not put in its place
      // and is told; causedByUserId admin2 is copied and excluded.
      expect((await server.emit('admin', [systemJobFailing('recurrence.reconcile', { dateIso: at, causedByUserId: ACC.admin2.id })])).status).toBe(200);
      const byCause = notificationsAbout(server, 'recurrence.reconcile', 'system_job_failing');
      expect(recipientsOf(byCause)).toEqual([ACC.admin.id]);
      expect(byCause[0].actorUserId).toBeNull();
      expect(byCause[0].causedByUserId).toBe(ACC.admin2.id);
      expect(server.ledgerRows({ notificationId: byCause[0].id })[0]).toMatchObject({ actorUserId: null, causedByUserId: ACC.admin2.id });
    },
    TEST_MS,
  );

  // @spec NOTIF-MODEL-013
  it(
    'sets workKey null on an info notification, while an action notification carries its work key',
    async () => {
      const calendar = server.records('programCalendars').find((c) => c.programCode === 'HAVEN');
      const request = await createdRequest(await server.as('director'), { baseRevision: calendar.revision, proposedValue: closeAtFive(calendar) });

      // `scheduled` reaches only the Requester, as info.
      expect((await server.emit('admin', [governanceRequest('scheduled', request)])).status).toBe(200);
      const info = notificationsAbout(server, request.id, 'sla_configuration_request_scheduled');
      expect(recipientsOf(info)).toEqual([ACC.director.id]);
      expect(info[0].priority).toBe('info');
      expect(info[0].workKey).toBeNull();

      const job = 'notifprobe.failing';
      expect((await server.emit('admin', [systemJobFailing(job, { dateIso: nowIso() })])).status).toBe(200);
      const action = notificationsAbout(server, job, 'system_job_failing');
      expect(action.map((n) => [n.priority, n.workKey])).toEqual([
        ['action', `job:${job}`],
        ['action', `job:${job}`],
      ]);
    },
    TEST_MS,
  );

  // @spec NOTIF-MODEL-030
  it(
    'writes no audit event for a notification or a ledger row: the commit carries only the producer action own event',
    async () => {
      const requestId = requestIdFor('audit');
      const res = await server.emit('admin', [systemJobFailing('notifications.reconcile-work', { dateIso: nowIso() })], { requestId });
      expect(res.status).toBe(200);

      expect(res.body.meta.auditEventIds).toHaveLength(1);
      const [event] = server.auditEventsById(res.body.meta.auditEventIds);
      expect(event).toMatchObject({ action: NOTIF_PROBE_AUDIT.emitted, entityType: 'notif_probe', requestId });

      const created = notificationsAbout(server, 'notifications.reconcile-work');
      expect(created).toHaveLength(2);
      const notifIds = new Set([...server.notifications().map((n) => n.id), ...server.ledgerRows().map((r) => r.id)]);
      const aboutNotifications = server
        .auditEvents()
        .filter((e) => ['notification', 'notification_ledger', 'outbox'].includes(e.entityType) || notifIds.has(e.entityId));
      expect(aboutNotifications).toEqual([]);
    },
    TEST_MS,
  );

  // @spec NOTIF-OUT-002
  it(
    'creates no outbox entry while NOTIFY_CHANNELS is empty',
    async () => {
      expect(process.env.NOTIFY_CHANNELS).toBeUndefined();
      const job = 'store.backup';
      server.advance(DAY_MS);
      expect((await server.emit('admin', [systemJobFailing(job, { dateIso: nowIso() })])).status).toBe(200);

      expect(server.notifications().filter((n) => n.priority === 'action').length).toBeGreaterThan(0);
      expect(server.outbox()).toEqual([]);
      expect(server.runner.statuses().map((s) => s.name)).not.toContain('notifications.outbox-drain');
    },
    TEST_MS,
  );
});

describe('the origin a notification records', () => {
  let server;

  beforeAll(async () => {
    server = await startServer({ signIn: ['admin'] });
  }, SETUP_MS);

  afterAll(async () => {
    await server?.close();
  });

  const nowIso = () => server.clock.nowIso();

  // @spec NOTIF-MODEL-010
  it(
    'sets sourceRequestId to the X-Request-Id of the API request, the ID its audit event carries, and sourceJobName to null',
    async () => {
      const requestId = requestIdFor('source-request');
      const res = await server.emit('admin', [systemJobFailing('store.backup', { dateIso: nowIso() })], { requestId });
      expect(res.status).toBe(200);
      expect(res.headers['x-request-id']).toBe(requestId);

      const created = notificationsAbout(server, 'store.backup');
      expect(recipientsOf(created)).toEqual(sorted([ACC.admin.id, ACC.admin2.id]));
      for (const notification of created) {
        expect(notification.sourceRequestId).toBe(requestId);
        expect(notification.sourceJobName).toBeNull();
        expect(server.ledgerRows({ notificationId: notification.id })[0]).toMatchObject({ sourceRequestId: requestId, sourceJobName: null });
      }
      const [event] = server.auditEventsById(res.body.meta.auditEventIds);
      expect(event.requestId).toBe(requestId);
    },
    TEST_MS,
  );

  // @spec NOTIF-MODEL-011, NOTIF-REQ-008
  it(
    'sets sourceJobName for what a job body hands to ctx.notify inside its transact callback, in that one job transaction',
    async () => {
      const revBefore = server.storeRev();
      server.probe.queueJobRequests([systemJobFailing('idempotency.prune', { dateIso: nowIso() })]);

      const run = await server.runJob(NOTIF_PROBE_JOBS.emit);
      expect(run.lastOutcome).toBe('changed');
      expect(server.storeRev()).toBe(revBefore + 1);

      const [jobRecord] = server.probeRecords().filter((r) => r.action === 'job');
      const created = notificationsAbout(server, 'idempotency.prune');
      expect(recipientsOf(created)).toEqual(sorted([ACC.admin.id, ACC.admin2.id]));
      for (const notification of created) {
        expect(notification.sourceJobName).toBe(NOTIF_PROBE_JOBS.emit);
        expect(notification.sourceRequestId).toBeNull();
        expect(notification.createdAtIso).toBe(jobRecord.createdAtIso);
        expect(notification.createdByUserId).toBeNull();
        expect(server.ledgerRows({ notificationId: notification.id })[0]).toMatchObject({ sourceJobName: NOTIF_PROBE_JOBS.emit, sourceRequestId: null });
      }
    },
    TEST_MS,
  );

  // @spec NOTIF-MODEL-010
  it(
    'sets sourceRequestId to seed-1-7 for seed plan step 7 replayed through the service-layer action entry',
    async () => {
      const res = await server.seedStep({
        stepNumber: 7,
        actorKey: 'admin',
        requests: [systemJobFailing('iam.prune', { dateIso: nowIso(), actorUserId: ACC.admin.id })],
      });
      expect(res.status).toBe(200);

      const created = notificationsAbout(server, 'iam.prune');
      expect(recipientsOf(created)).toEqual([ACC.admin2.id]);
      expect(created[0]).toMatchObject({ sourceRequestId: seedRequestId(7), sourceJobName: null, actorUserId: ACC.admin.id });
      expect(seedRequestId(7)).toBe('seed-1-7');
      expect(server.ledgerRows({ notificationId: created[0].id })[0]).toMatchObject({ sourceRequestId: 'seed-1-7', sourceJobName: null });

      const [event] = server.auditEventsById(res.body.meta.auditEventIds);
      expect(event).toMatchObject({ requestId: 'seed-1-7', source: 'seed', action: NOTIF_PROBE_AUDIT.emitted });
    },
    TEST_MS,
  );

  // @spec NOTIF-MODEL-029
  it(
    'answers 404 to any HTTP attempt to create, edit or delete a notification, and changes nothing',
    async () => {
      expect((await server.emit('admin', [systemJobFailing('iam.prune', { dateIso: nowIso() })])).status).toBe(200);
      const [existing] = notificationsAbout(server, 'iam.prune').filter((n) => n.recipientUserId === ACC.admin.id);
      expect(existing).toBeDefined();
      const before = server.notifications();
      const revBefore = server.storeRev();

      const client = await server.as('admin');
      const body = { recipientUserId: ACC.admin.id, type: 'system_job_failing', readAtIso: nowIso() };
      const headers = { 'Idempotency-Key': `model-029-${Date.now()}` };
      const attempts = [
        ['POST', '/api/notifications'],
        ['PUT', `/api/notifications/${existing.id}`],
        ['PATCH', `/api/notifications/${existing.id}`],
        ['DELETE', `/api/notifications/${existing.id}`],
        ['POST', '/api/notifications/actions/create'],
        ['POST', `/api/notifications/${existing.id}/actions/update`],
      ];
      for (const [method, path] of attempts) {
        const res = await client.raw(method, path, { body, headers });
        expect(res.status, `${method} ${path}`).toBe(404);
      }
      expect(server.notifications()).toEqual(before);
      expect(server.storeRev()).toBe(revBefore);
    },
    TEST_MS,
  );

  // @spec NOTIF-MODEL-011, NOTIF-MODEL-031
  it(
    'sets sourceJobName sla.activations and sourceRequestId null for what the pre-action activation run writes, though its transaction carries the request ID',
    async () => {
      const approved = await approveScheduled(server, await pendingCalendarRequest(server));
      expect(approved.status).toBe('scheduled');
      const draft = await server.createDraftEvaluation('qas', 2);
      // Past the scheduled activation (2026-10-20 09:00 New York): the next attempt-changing action activates it first.
      server.setClock('2026-10-20T14:00:00.000Z');
      const requestId = requestIdFor('pre-action-011');
      const res = await server.act('qas', draft.id, 'update', { content: { encounterLocal: '2026-10-02T09:30' } }, { headers: { 'X-Request-Id': requestId } });
      expect(res.status).toBe(200);
      expect(res.headers['x-request-id']).toBe(requestId);

      const activation = server.auditEvents().find((e) => e.entityId === approved.id && e.action === 'sla_configuration_request.activated');
      expect(activation).toMatchObject({ source: 'job', jobName: 'sla.activations', requestId });

      const created = notificationsAbout(server, approved.id, 'sla_configuration_request_activated');
      expect(created.length).toBeGreaterThan(0);
      const rows = server.ledgerRows({ entityId: approved.id, type: 'sla_configuration_request_activated' });
      expect(rows.length).toBeGreaterThanOrEqual(created.length);
      for (const record of [...created, ...rows]) {
        expect(record.sourceJobName, record.id).toBe('sla.activations');
        expect(record.sourceRequestId, record.id).toBeNull();
      }
    },
    TEST_MS,
  );

  // @spec NOTIF-MODEL-031
  it(
    'sets exactly one of sourceRequestId and sourceJobName on every notification and ledger row, whatever the origin',
    async () => {
      server.advance(DAY_MS);
      const at = nowIso();
      expect((await server.emit('admin', [systemJobFailing('recurrence.reconcile', { dateIso: at })], { requestId: requestIdFor('source-031') })).status).toBe(200);
      server.probe.queueJobRequests([systemJobFailing('notifications.reconcile-work', { dateIso: at })]);
      expect((await server.runJob(NOTIF_PROBE_JOBS.emit)).lastOutcome).toBe('changed');
      expect((await server.seedStep({ stepNumber: 8, actorKey: 'admin2', requests: [systemJobFailing('notifprobe.failing', { dateIso: at })] })).status).toBe(200);

      const notifications = server.notifications();
      const rows = [...notifications, ...server.ledgerRows()];
      expect(rows.length).toBeGreaterThanOrEqual(10);
      for (const row of rows) {
        const set = [row.sourceRequestId, row.sourceJobName].filter((value) => value !== null && value !== undefined);
        expect(set, `${row.id} carries exactly one source`).toHaveLength(1);
      }
      const origins = new Set(notifications.map((n) => (n.sourceJobName ? `job:${n.sourceJobName}` : n.sourceRequestId.startsWith('seed-') ? 'seed' : 'request')));
      expect([...origins].sort()).toEqual(['job:notifprobe.emit', 'job:sla.activations', 'request', 'seed']);
    },
    TEST_MS,
  );
});

describe('notify reads the producer transaction', () => {
  let server;
  const spy = spyOnNotify();

  beforeAll(async () => {
    server = await startServer({ signIn: ['admin', 'qas'], notif: spy.component });
    spy.setInspect((tx) => ({
      txEvaluationIds: tx.list('evaluations', {}).map((e) => e.id),
      committedEvaluationIds: server.repo.list('evaluations', {}).map((e) => e.id),
      admin2Role: tx.get('users', ACC.admin2.id)?.role ?? null,
      probeRecords: tx.list(NOTIF_PROBE_COLLECTION, {}).map((r) => ({ label: r.label, version: r.version ?? null, createdAtIso: r.createdAtIso ?? null })),
    }));
  }, SETUP_MS);

  afterAll(async () => {
    await server?.close();
  });

  // @spec NOTIF-REQ-004, NOTIF-REQ-005, NOTIF-MODEL-007, NOTIF-MODEL-008
  it(
    'resolves the reviewers from the qa_lead_review attempt the same transaction opened, and reads the display parameters from the records',
    async () => {
      const callsBefore = spy.calls.length;
      const { res, record } = await server.submitEvaluation('qas', 1);
      expect(res.status).toBe(201);
      expect(record.versions.at(-1).effectiveSeverity).toBe('high');
      const attempt = server.openAttempt(record.id);
      expect(attempt.stageType).toBe('qa_lead_review');
      expect(currentOwnerOf(attempt)).toMatchObject({ ownerKind: 'role_pool', ownerRole: 'qa_lead' });

      // NOTIF ran inside the create: the evaluation and its new attempt existed
      // in tx and not yet in the committed snapshot, and EVAL's request named
      // no recipient.
      const call = spy.calls.slice(callsBefore).find((c) => c.requests.some((r) => r.type === 'evaluation_submitted'));
      expect(call).toBeDefined();
      expect(call.observed.txEvaluationIds).toContain(record.id);
      expect(call.observed.committedEvaluationIds).not.toContain(record.id);
      const request = call.requests.find((r) => r.type === 'evaluation_submitted');
      expect(stringsOf(request)).not.toContain(ACC.qaLead.id);
      expect(stringsOf(request)).not.toContain(ACC.qaLead2.id);

      const created = notificationsAbout(server, record.id, 'evaluation_submitted');
      expect(recipientsOf(created)).toEqual(sorted([ACC.qaLead.id, ACC.qaLead2.id]));
      for (const notification of created) {
        expect(notification).toMatchObject({
          priority: 'action',
          programCode: 'HAVEN',
          groupKey: `evaluation:${record.id}`,
          link: { entityType: 'evaluation', entityId: record.id, focus: 'decision' },
          workKey: `attempt:${attempt.chainRootAttemptId}`,
          sourceRequestId: res.headers['x-request-id'],
        });
        expect(notification.params.severity).toBe('high');
      }
    },
    TEST_MS,
  );

  // @spec NOTIF-REQ-011
  it(
    'is called once per transaction with every queued request, after the last producer change and before envelopes are stamped',
    async () => {
      const at = server.clock.nowIso();
      const callsBefore = spy.calls.length;
      const revBefore = server.storeRev();

      await server.probeTransaction(async (tx) => {
        await tx.requestNotifications([systemJobFailing('iam.prune', { dateIso: at })]);
        await server.insertProbeRecord(tx, 'req-011', { requestCount: 2 });
        await tx.requestNotifications([systemJobFailing('idempotency.prune', { dateIso: at })]);
        // A producer change after both batches were queued: admin2 is no longer an Administrator.
        const admin2 = await tx.get('users', ACC.admin2.id);
        await tx.update('users', ACC.admin2.id, { ...structuredClone(admin2), role: 'program_director', programCodes: ['HAVEN'] });
      });

      expect(server.storeRev()).toBe(revBefore + 1);
      const calls = spy.calls.slice(callsBefore);
      expect(calls).toHaveLength(1);
      expect(calls[0].requests.map((r) => r.entity.entityId).sort()).toEqual(['iam.prune', 'idempotency.prune']);
      expect(calls[0].jobName).toBe(NOTIF_PROBE_JOBS.emit);
      expect(calls[0].observed.admin2Role).toBe('program_director');
      expect(calls[0].observed.probeRecords.find((r) => r.label === 'req-011')).toEqual({ label: 'req-011', version: null, createdAtIso: null });

      for (const job of ['iam.prune', 'idempotency.prune']) {
        const created = notificationsAbout(server, job, 'system_job_failing');
        expect(recipientsOf(created)).toEqual([ACC.admin.id]);
        expect(created[0].version).toBe(1);
        expect(created[0].createdAtIso).toBe(at);
      }
      expect(server.probeRecords().find((r) => r.label === 'req-011')).toMatchObject({ version: 1, createdAtIso: at });
    },
    TEST_MS,
  );

  // @spec NOTIF-REQ-006
  it(
    'keys a notification by the element it names, never by a record version: a version jump makes a repeated request a duplicate still',
    async () => {
      const { res, record } = await server.submitEvaluation('qas', 2);
      expect(res.status).toBe(201);
      const versionId = record.versions.at(-1).id;
      const request = evaluationRequest('evaluation_submitted', record, versionId);

      const delivered = server.ledgerRows({ entityId: record.id, type: 'evaluation_submitted', outcome: 'delivered' });
      expect(delivered.map((r) => r.recipientUserId).sort()).toEqual(sorted([ACC.qaLead.id, ACC.qaLead2.id]));
      for (const row of delivered) {
        expect(row.occurrenceRef).toBe(versionId);
        expect(row.deduplicationKey).toBe(dedupKey({ type: 'evaluation_submitted', entityId: record.id, occurrenceRef: versionId, recipientUserId: row.recipientUserId }));
      }

      const counts = () => [server.notifications().length, server.ledgerRows().length];
      const before = counts();
      expect((await server.emit('admin', [request])).status).toBe(200);
      expect(counts()).toEqual(before);

      const storedVersion = server.evaluation(record.id).version;
      server = await reloadNotifServer(server, {
        signIn: ['admin'],
        edit: (document, { atIso }) => {
          const stored = document.evaluations.find((e) => e.id === record.id);
          stored.version += 5;
          stored.updatedAtIso = atIso;
        },
      });
      expect(server.evaluation(record.id).version).toBe(storedVersion + 5);

      expect((await server.emit('admin', [request])).status).toBe(200);
      expect(counts()).toEqual(before);
      const chainRoot = server.openAttempt(record.id).chainRootAttemptId;
      for (const notification of notificationsAbout(server, record.id, 'evaluation_submitted')) {
        expect(notification.workKey).toBe(`attempt:${chainRoot}`);
      }
    },
    TEST_MS,
  );
});

describe('rechecks inside notify', () => {
  let server;

  beforeAll(async () => {
    server = await startServer({ signIn: ['admin', 'qas'] });
  }, SETUP_MS);

  afterAll(async () => {
    await server?.close();
  });

  // @spec NOTIF-RESOLVE-013
  it(
    'rechecks the open items on every entity a request of either kind names, and every open item of a user a recheck by recipient names',
    async () => {
      const first = (await server.submitEvaluation('qas', 3)).record;
      const second = (await server.submitEvaluation('qas', 4)).record;
      expect(first).toBeDefined();
      expect(second).toBeDefined();
      expect(server.currentOwnership(first.id).ownerKind).toBe('role_pool');
      expect(server.currentOwnership(second.id).ownerKind).toBe('role_pool');

      const item = (key, evaluation) =>
        server.notificationsFor(key).find((n) => n.type === 'evaluation_submitted' && n.link.entityId === evaluation.id);
      const closure = (key, evaluation) => {
        const found = item(key, evaluation);
        return [found.workClosedReason, found.workClosedAtIso];
      };
      for (const key of ['qaLead', 'qaLead2']) {
        for (const evaluation of [first, second]) {
          expect(item(key, evaluation)).toMatchObject({ priority: 'action', workClosedAtIso: null, workClosedReason: null });
        }
      }

      // qaLead2 stops being a QA Lead through a store edit that sends no recheck:
      // the items stay open until a request names them.
      await server.updateUser('qaLead2', { role: 'program_director' });
      expect(closure('qaLead2', first)).toEqual([null, null]);
      expect(closure('qaLead2', second)).toEqual([null, null]);

      // 1. A recheck by entity closes the moved work on that entity only.
      server.advance(60_000);
      const t1 = server.clock.nowIso();
      expect((await server.emit('admin', [recheckByEntity('evaluation', first.id)])).status).toBe(200);
      expect(closure('qaLead2', first)).toEqual(['no_longer_assigned', t1]);
      expect(item('qaLead2', first).version).toBe(2);
      expect(closure('qaLead', first)).toEqual([null, null]);
      expect(closure('qaLead2', second)).toEqual([null, null]);

      // 2. A notify request naming the second evaluation rechecks it too, although
      //    it creates nothing (every recipient already holds this occurrence).
      const counts = () => [server.notifications().length, server.ledgerRows().length];
      const before = counts();
      server.advance(60_000);
      const t2 = server.clock.nowIso();
      expect((await server.emit('admin', [evaluationRequest('evaluation_submitted', second, second.versions.at(-1).id)])).status).toBe(200);
      expect(counts()).toEqual(before);
      expect(closure('qaLead2', second)).toEqual(['no_longer_assigned', t2]);
      expect(closure('qaLead', second)).toEqual([null, null]);

      // 3. A recheck by recipient closes every open item of that user, on any entity.
      await server.updateUser('qaLead', { role: 'program_director' });
      expect(closure('qaLead', first)).toEqual([null, null]);
      server.advance(60_000);
      const t3 = server.clock.nowIso();
      expect((await server.emit('admin', [recheckByRecipient(ACC.qaLead.id)])).status).toBe(200);
      expect(closure('qaLead', first)).toEqual(['no_longer_assigned', t3]);
      expect(closure('qaLead', second)).toEqual(['no_longer_assigned', t3]);
      expect(item('qaLead', first).readAtIso).toBeNull();
    },
    TEST_MS,
  );
});
