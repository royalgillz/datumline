// @vitest-environment node
//
// Server tests for NOTIF's `notifications.reconcile-work` job (sub-slice 2g,
// area A8): its registration and cadence, the absence of the outbox drain
// while no channel is enabled, and what one run closes, counts and writes.
//
// Expected behavior comes from docs/intent/notifications/notifications-design.md
// (Background Jobs; Work Items: closure place 3 and the `job:<jobName>` row;
// Governance `activation_failed` row: an action item with no work key) with
// specs NOTIF-JOB-001 to 005 and 007, NOTIF-WORK-001, 008 and 012,
// NOTIF-SYS-005 and NOTIF-HEALTH-004, and from
// docs/intent/data-platform/data-platform-design.md (Background Job Runner:
// the jobs table, Catch-up "every job runs once when the store becomes
// available", run records reset by a restart with `ranSinceStartup` false;
// Module Map: `platform.job({ name, owner, everyMs, triggers, run })`,
// `registry.jobs()`, `runner.statuses()`) with specs DATA-JOB-022 and 023.
//
// The runs use the production assembly with the `notifprobe` component
// (notif-test-server.js), scheduling off, and `runner.run` with the manual
// trigger; one test starts a server with scheduling on to see the startup
// run. "A producer that skipped its recheck" is simulated by a store edit of
// a user (notif-test-server updateUser), which queues no request.
//
// Test data only: every name, email and MRN is fictional.

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { createRegistry } from '../../../server/registry.js';

import { recheckByEntity } from '../../helpers/server/notif-fixtures.js';
import { prepareNotifStore, productionAssembly, reloadNotifServer, startNotifServer } from '../../helpers/server/notif-test-server.js';
import {
  activationFailedRequest,
  approveScheduled,
  attemptsOf,
  closedAs,
  collectionsExcept,
  deactivateByStoreEdit,
  emitOk,
  FAILING_JOB,
  itemOf,
  itemsOn,
  MINUTE_MS,
  moveOutOfHavenByStoreEdit,
  notificationsHealth,
  OPEN,
  OUTBOX_DRAIN_JOB,
  pendingCalendarRequest,
  reactivateByStoreEdit,
  RECONCILE_EVERY_MS,
  RECONCILE_JOB,
  recipientKeys,
  scanAt,
  submitHigh,
  workState,
} from '../../helpers/server/notif-work-items.js';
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
});

async function start(opts = {}) {
  h = await startNotifServer({ document: prepared.document, fixture: prepared.fixture, ...opts });
  return h;
}

function runReconcile() {
  h.advance(MINUTE_MS);
  return h.runJob(RECONCILE_JOB, { kind: 'manual' });
}

describe('registration', () => {
  // @spec NOTIF-JOB-001, DATA-JOB-022, NOTIF-JOB-005, DATA-JOB-023
  it('registers notifications.reconcile-work for NOTIF every 15 minutes and no outbox drain while NOTIFY_CHANNELS is unset', () => {
    delete process.env.NOTIFY_CHANNELS;
    const registry = createRegistry();
    for (const component of productionAssembly()) component.register(registry);
    const jobs = registry.jobs();

    const reconcile = jobs.find((job) => job.name === RECONCILE_JOB);
    expect(reconcile).toMatchObject({ name: RECONCILE_JOB, owner: 'NOTIF', everyMs: RECONCILE_EVERY_MS });
    expect(typeof reconcile.run).toBe('function');
    expect(jobs.map((job) => job.name)).not.toContain(OUTBOX_DRAIN_JOB);
  });

  // @spec NOTIF-JOB-001, DATA-JOB-022, DATA-JOB-023
  it('runs notifications.reconcile-work once at startup when scheduling is on, and runs no outbox drain', async () => {
    await start({ jobsEnabled: true, probe: false });
    const startedAt = h.clock.nowIso();
    await vi.waitFor(
      () => {
        expect(h.runner.status(RECONCILE_JOB)).toMatchObject({ runs: 1, ranSinceStartup: true, lastOutcome: 'ok', lastStartedAtIso: startedAt });
      },
      { timeout: 30_000, interval: 50 },
    );
    expect(h.runner.statuses().map((record) => record.name)).not.toContain(OUTBOX_DRAIN_JOB);
  }, TEST_MS);
});

describe('one reconcile run', () => {
  // @spec NOTIF-JOB-002, NOTIF-JOB-003, NOTIF-JOB-004, NOTIF-HEALTH-004
  it('closes an item whose producer sent no recheck, counts the closure, and writes notifications only', async () => {
    await start();
    const record = await submitHigh(h, 1);
    await moveOutOfHavenByStoreEdit(h, 'qaLead2');
    const stranded = itemOf(h, { entityId: record.id, type: 'evaluation_submitted', recipientKey: 'qaLead2' });
    expect(workState(stranded)).toEqual(OPEN);

    const before = await h.readDocument();
    const run = await runReconcile();
    const ranAt = h.clock.nowIso();
    const after = await h.readDocument();

    expect(run).toMatchObject({ lastOutcome: 'changed' });
    expect(itemOf(h, { entityId: record.id, type: 'evaluation_submitted', recipientKey: 'qaLead2' })).toMatchObject({
      version: stranded.version + 1,
      readAtIso: null,
      ...closedAs('no_longer_assigned', ranAt),
    });
    expect(workState(itemOf(h, { entityId: record.id, type: 'evaluation_submitted', recipientKey: 'qaLead' }))).toEqual(OPEN);

    // Only the notifications collection changed: evaluations, users, ledger and audit events are as they were.
    expect(collectionsExcept(after, ['notifications'])).toEqual(collectionsExcept(before, ['notifications']));
    const changedNotifications = after.notifications.filter((n) => {
      const old = before.notifications.find((o) => o.id === n.id);
      return !old || old.version !== n.version;
    });
    expect(changedNotifications.map((n) => n.id)).toEqual([stranded.id]);

    expect(await notificationsHealth(h)).toMatchObject({ workClosedByReconcileLast24h: 1 });
  }, TEST_MS);

  // @spec NOTIF-JOB-002, NOTIF-WORK-001
  it('changes nothing on a second run: a closure is set once', async () => {
    await start();
    const record = await submitHigh(h, 2);
    await moveOutOfHavenByStoreEdit(h, 'qaLead2');
    await runReconcile();
    const closed = itemOf(h, { entityId: record.id, type: 'evaluation_submitted', recipientKey: 'qaLead2' });
    const revAfterFirst = h.storeRev();

    const second = await runReconcile();
    expect(second).toMatchObject({ lastOutcome: 'ok' });
    expect(h.storeRev()).toBe(revAfterFirst);
    expect(itemOf(h, { entityId: record.id, type: 'evaluation_submitted', recipientKey: 'qaLead2' })).toEqual(closed);
    expect(await notificationsHealth(h)).toMatchObject({ workClosedByReconcileLast24h: 1 });
  }, TEST_MS);

  // @spec NOTIF-JOB-007, NOTIF-JOB-003
  it('closes sla_missing_owner items once the owner is valid again without counting them', async () => {
    await start();
    const draft = await h.createDraftEvaluation('qas', 3);
    const [submission] = attemptsOf(draft, 'qas_submission');
    h.advance(MINUTE_MS);
    await deactivateByStoreEdit(h, 'qas');
    await scanAt(h, new Date(h.clock.nowMs() + MINUTE_MS).toISOString());
    const items = itemsOn(h, { entityId: draft.id, type: 'sla_missing_owner' });
    expect(recipientKeys(items)).toEqual(['admin', 'admin2', 'qaLead', 'qaLead2']);
    for (const n of items) expect(n.workKey).toBe(`attempt:${submission.id}#${submission.ownershipHistory[0].id}`);

    // Still invalid: a run leaves them open.
    await runReconcile();
    for (const n of itemsOn(h, { entityId: draft.id, type: 'sla_missing_owner' })) expect(workState(n)).toEqual(OPEN);

    await reactivateByStoreEdit(h, 'qas');
    await runReconcile();
    const ranAt = h.clock.nowIso();
    for (const n of itemsOn(h, { entityId: draft.id, type: 'sla_missing_owner' })) {
      expect(workState(n)).toEqual(closedAs('completed', ranAt));
    }
    expect(await notificationsHealth(h)).toMatchObject({ workClosedByReconcileLast24h: 0 });
  }, TEST_MS);

  // @spec NOTIF-SYS-005, NOTIF-WORK-008
  it('closes open job items on the job\'s first successful run after a restart, with no failure since the restart, by a system commit', async () => {
    await start();
    h.probe.armFailures(3);
    for (let i = 0; i < 3; i += 1) {
      h.advance(MINUTE_MS);
      await h.runJob(FAILING_JOB, { kind: 'manual' });
    }
    const jobItems = () => itemsOn(h, { entityId: FAILING_JOB, type: 'system_job_failing' });
    expect(recipientKeys(jobItems())).toEqual(['admin', 'admin2']);
    for (const n of jobItems()) expect(workState(n)).toEqual(OPEN);

    h = await reloadNotifServer(h);
    expect(h.runner.status(FAILING_JOB)).toMatchObject({ runs: 0, ranSinceStartup: false });
    for (const n of jobItems()) expect(workState(n)).toEqual(OPEN);

    const commits = [];
    const stop = h.repo.onCommit((commit) => commits.push(commit));
    try {
      h.advance(MINUTE_MS);
      const recoveredAt = h.clock.nowIso();
      const run = await h.runJob(FAILING_JOB, { kind: 'manual' });
      expect(run.lastOutcome).not.toBe('failed');
      await h.runner.idle();
      for (const n of jobItems()) expect(workState(n)).toEqual(closedAs('completed', recoveredAt));
      const closing = commits.filter((c) => (c.changes ?? []).some((change) => change.collection === 'notifications'));
      expect(closing.map((c) => c.source)).toEqual(['system']);
    } finally {
      if (typeof stop === 'function') stop();
    }
  }, TEST_MS);

  // @spec NOTIF-JOB-002, NOTIF-WORK-008, NOTIF-WORK-012, NOTIF-SYS-005
  it('leaves activation_failed Administrator items open, and job items open after a restart until the job\'s first run after it', async () => {
    await start();
    // job:notifprobe.failing items for admin and admin2.
    h.probe.armFailures(3);
    for (let i = 0; i < 3; i += 1) {
      h.advance(MINUTE_MS);
      await h.runJob(FAILING_JOB, { kind: 'manual' });
    }
    const jobItems = () => itemsOn(h, { entityId: FAILING_JOB, type: 'system_job_failing' });
    expect(recipientKeys(jobItems())).toEqual(['admin', 'admin2']);

    // activation_failed action items (no work key) for admin and admin2.
    h.advance(MINUTE_MS);
    const scheduled = await approveScheduled(h, await pendingCalendarRequest(h));
    h.advance(MINUTE_MS);
    await emitOk(h, [activationFailedRequest(scheduled)]);
    const failedItems = () => itemsOn(h, { entityId: scheduled.id, type: 'sla_configuration_request_activation_failed', priority: 'action' });
    expect(recipientKeys(failedItems())).toEqual(['admin', 'admin2']);
    for (const n of failedItems()) expect(n.workKey).toBeNull();

    // Before the restart: the job's latest run failed, so a run closes nothing.
    await runReconcile();
    for (const n of [...jobItems(), ...failedItems()]) expect(workState(n)).toEqual(OPEN);

    // After a restart the run records are empty: the job items stay open until the job runs.
    h = await reloadNotifServer(h);
    expect(h.runner.status(FAILING_JOB)).toMatchObject({ runs: 0, ranSinceStartup: false });
    await runReconcile();
    for (const n of [...jobItems(), ...failedItems()]) expect(workState(n)).toEqual(OPEN);

    // The first run after the restart fails: still open.
    h.probe.armFailures(1);
    h.advance(MINUTE_MS);
    await h.runJob(FAILING_JOB, { kind: 'manual' });
    await runReconcile();
    for (const n of [...jobItems(), ...failedItems()]) expect(workState(n)).toEqual(OPEN);

    // The next run succeeds: the runner's recheck closes the job items; the activation_failed items stay open.
    h.advance(MINUTE_MS);
    const recoveredAt = h.clock.nowIso();
    await h.runJob(FAILING_JOB, { kind: 'manual' });
    for (const n of jobItems()) expect(workState(n)).toEqual(closedAs('completed', recoveredAt));
    await runReconcile();
    await emitOk(h, [recheckByEntity('sla_configuration_request', scheduled.id)]);
    for (const n of failedItems()) expect(workState(n)).toEqual(OPEN);
    expect(await notificationsHealth(h)).toMatchObject({ workClosedByReconcileLast24h: 0 });
  }, TEST_MS);
});
