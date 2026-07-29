// @vitest-environment node
//
// API tests for the Actor used inside the writer with the real IAM component
// (sub-slice 2b): the visibility, baseVersion, permission and responsibility
// checks of a create or action run against an Actor rebuilt from the user
// record read through `tx` in the action's own transaction, not the Actor the
// session middleware built before queueing; role and program changes apply to
// the next request of the same session; and the job actor never reaches
// canPerform or canSee.
//
// Expected behavior comes from docs/intent/data-platform/data-platform-design.md
// (Check order, "Actor inside the writer"; Module contracts, Action handlers)
// and docs/intent/identity-access/identity-access-design.md (Request Pipeline
// and Session Checks; Actors without a session).
//
// How a change lands while a request waits: the test holds the writer with a
// transaction that blocks on a gate, sends the action (it passes the session
// checks against the committed user record and queues behind the hold), then
// opens the gate; the hold transaction commits the user change through
// repo.transact and the queued action runs next, reading the changed user.
// The writer wait limit is raised for these tests so the queued action is
// never removed as STORE_BUSY while it waits.
//
// Test data only: every user and record below is fictional.

import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { expectActionEnvelope, expectErrorEnvelope, expectReadEnvelope } from '../../helpers/server/assertions.js';
import { buildSnippet, IAM_USER, OTHER_PROGRAM_CODE, startIamServer } from '../../helpers/server/iam-authz-server.js';
import { openEventStream } from '../../helpers/server/sse-client.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';
import { START_ISO, TEST_TIMINGS } from '../../helpers/server/timings.js';

const { admin: ADMIN, qas: QAS, qaLead: QA_LEAD } = IAM_USER;
const SLOW_WRITER_TIMINGS = Object.freeze({ ...TEST_TIMINGS, writerWaitLimitMs: 5000 });
const QUEUE_SETTLE_MS = 150;

afterEach(async () => {
  await closeAllTestServers();
});

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function auditEventsOf(server, action) {
  return [].concat(server.repo.list('auditEvents', {}) ?? []).filter((e) => e.action === action);
}

/** Commits a change to one user record in its own transaction (`change` maps the record to the next one). */
async function updateUser(tx, userId, change) {
  const current = await tx.get('users', userId);
  const next = change(structuredClone(current));
  await tx.update('users', userId, next, {});
  await tx.appendAudit({ action: 'user.updated', entityType: 'user', entityId: userId, programCode: null, details: {} });
}

function changeUserNow(server, userId, change) {
  return server.repo.transact((tx) => updateUser(tx, userId, change), {
    actor: { system: true, jobName: 'test.user_change' },
    source: 'system',
    requestId: null,
  });
}

/**
 * Holds the writer with a transaction that waits on a gate. `release()` opens
 * the gate; the hold transaction then commits `change` to the user record and
 * resolves once that commit is durable.
 */
async function holdWriterThenChangeUser(server, userId, change) {
  let open;
  const gate = new Promise((resolve) => {
    open = resolve;
  });
  let started = false;
  const done = server.repo.transact(
    async (tx) => {
      started = true;
      await gate;
      await updateUser(tx, userId, change);
    },
    { actor: { system: true, jobName: 'test.hold' }, source: 'system', requestId: null },
  );
  const until = Date.now() + 2000;
  while (!started) {
    if (Date.now() > until) throw new Error('The test could not acquire the writer.');
    await sleep(5);
  }
  return {
    async release() {
      open();
      await done;
    },
  };
}

/** Sends `send()` while a hold commits the user change ahead of it, and returns the response. */
async function actWhileUserChanges(server, userId, change, send) {
  const hold = await holdWriterThenChangeUser(server, userId, change);
  const pending = send();
  await sleep(QUEUE_SETTLE_MS);
  await hold.release();
  return pending;
}

describe('the Actor inside the writer is rebuilt from the user record read through tx', () => {
  // @spec DATA-CHECK-014, IAM-PIPE-025, DATA-CHECK-013, IAM-PIPE-020
  it('answers 401 UNAUTHENTICATED with reason deactivated, writing nothing, when the user became inactive while the request waited', async () => {
    const record = buildSnippet({ ownerUserId: QA_LEAD.id });
    const server = await startIamServer({ snippets: [record], timings: SLOW_WRITER_TIMINGS });
    const lead = await server.signIn('qaLead');

    const res = await actWhileUserChanges(
      server,
      QA_LEAD.id,
      (user) => ({ ...user, status: 'inactive', deactivation: { atIso: START_ISO, byUserId: ADMIN.id, reason: 'Moved to another team.' } }),
      () => lead.action('snippets', record.id, 'approve', { baseVersion: 1 }),
    );
    const revAfterChange = server.repo.storeRev();

    expectErrorEnvelope(res, { status: 401, code: 'UNAUTHENTICATED', details: { reason: 'deactivated' } });
    expect(server.repo.get('users', QA_LEAD.id).status).toBe('inactive');
    expect(server.repo.get('snippets', record.id).version).toBe(1);
    expect(server.repo.get('snippets', record.id).status).toBe('open');
    expect(auditEventsOf(server, 'snippet.approved')).toEqual([]);
    expect(server.repo.storeRev()).toBe(revAfterChange);
    // Refused before the visibility check: neither canSee nor canPerform ran for this action.
    expect(server.callsOf('canSee').filter((c) => c.recordId === record.id)).toEqual([]);
    expect(server.callsOf('canPerform')).toEqual([]);
  });

  // @spec DATA-CHECK-014, IAM-PIPE-020, DATA-CHECK-013
  it('answers 404 NOT_FOUND when the user lost the record program while the request waited', async () => {
    const record = buildSnippet({ ownerUserId: QA_LEAD.id });
    const server = await startIamServer({ snippets: [record], timings: SLOW_WRITER_TIMINGS });
    const lead = await server.signIn('qaLead');

    const res = await actWhileUserChanges(
      server,
      QA_LEAD.id,
      (user) => ({ ...user, programCodes: [OTHER_PROGRAM_CODE] }),
      () => lead.action('snippets', record.id, 'approve', { baseVersion: 1 }),
    );

    expectErrorEnvelope(res, { status: 404, code: 'NOT_FOUND' });
    expect(server.repo.get('snippets', record.id).version).toBe(1);
    expect(auditEventsOf(server, 'snippet.approved')).toEqual([]);
    const refused = server.callsOf('canSee').filter((c) => c.recordId === record.id);
    expect(refused.length).toBeGreaterThanOrEqual(1);
    expect(refused.every((c) => c.actor.userId === QA_LEAD.id && c.result === false)).toBe(true);
    expect(server.callsOf('canPerform')).toEqual([]);
  });

  // @spec DATA-CHECK-014, IAM-PIPE-020, DATA-CHECK-013
  it('answers 403 FORBIDDEN when the user lost the role capability while the request waited', async () => {
    const record = buildSnippet({ ownerUserId: QA_LEAD.id });
    const server = await startIamServer({ snippets: [record], timings: SLOW_WRITER_TIMINGS });
    const lead = await server.signIn('qaLead');

    const res = await actWhileUserChanges(
      server,
      QA_LEAD.id,
      (user) => ({ ...user, role: 'ops_personnel' }),
      () => lead.action('snippets', record.id, 'approve', { baseVersion: 1 }),
    );

    expectErrorEnvelope(res, { status: 403, code: 'FORBIDDEN', details: { action: 'snippets.approve' } });
    expect(server.repo.get('snippets', record.id).status).toBe('open');
    expect(auditEventsOf(server, 'snippet.approved')).toEqual([]);
    const decided = server.callsOf('canPerform').filter((c) => c.action === 'snippets.approve');
    expect(decided).toHaveLength(1);
    expect(decided[0]).toMatchObject({ actor: { userId: QA_LEAD.id, role: 'ops_personnel' }, result: 'FORBIDDEN' });
  });

  // @spec DATA-CHECK-013, IAM-PIPE-020
  it('applies an action the user gained the role for while the request waited', async () => {
    const record = buildSnippet({ ownerUserId: QAS.id });
    const server = await startIamServer({ snippets: [record], timings: SLOW_WRITER_TIMINGS });
    const qas = await server.signIn('qas');

    const res = await actWhileUserChanges(
      server,
      QAS.id,
      (user) => ({ ...user, role: 'qa_lead' }),
      () => qas.action('snippets', record.id, 'approve', { baseVersion: 1 }),
    );

    expectActionEnvelope(res, { status: 200, primary: { id: record.id, version: 2 } });
    expect(server.repo.get('snippets', record.id).status).toBe('approved');
    expect(auditEventsOf(server, 'snippet.approved')[0].actorRole).toBe('qa_lead');
  });
});

describe('role and program changes take effect on the next request of the same session', () => {
  // @spec IAM-PIPE-022, IAM-SCOPE-001, IAM-PIPE-020
  it('refuses a QAS, then lets the same cookie approve once the role is qa_lead, without signing in again', async () => {
    const record = buildSnippet({ ownerUserId: QAS.id });
    const server = await startIamServer({ snippets: [record] });
    const qas = await server.signIn('qas');

    const refused = await qas.action('snippets', record.id, 'approve', { baseVersion: 1 });
    expectErrorEnvelope(refused, { status: 403, code: 'FORBIDDEN', details: { action: 'snippets.approve' } });

    await changeUserNow(server, QAS.id, (user) => ({ ...user, role: 'qa_lead' }));

    const allowed = await qas.action('snippets', record.id, 'approve', { baseVersion: 1 });
    expectActionEnvelope(allowed, { status: 200, primary: { id: record.id, version: 2 } });
    expect(server.repo.get('snippets', record.id).updatedByUserId).toBe(QAS.id);
  });

  // @spec IAM-PIPE-022, IAM-SCOPE-001
  it('moves the same session list from HAVEN records to OTHER records when the user programs change', async () => {
    const haven = buildSnippet({ programCode: 'HAVEN' });
    const other = buildSnippet({ programCode: OTHER_PROGRAM_CODE });
    const server = await startIamServer({ snippets: [haven, other] });
    const lead = await server.signIn('qaLead');

    const before = await lead.get('/api/snippets');
    expectReadEnvelope(before, { status: 200, list: true });
    expect(before.body.data.map((r) => r.id)).toEqual([haven.id]);

    await changeUserNow(server, QA_LEAD.id, (user) => ({ ...user, programCodes: [OTHER_PROGRAM_CODE] }));

    const after = await lead.get('/api/snippets');
    expectReadEnvelope(after, { status: 200, list: true });
    expect(after.body.data.map((r) => r.id)).toEqual([other.id]);
    expectErrorEnvelope(await lead.get(`/api/snippets/${haven.id}`), { status: 404, code: 'NOT_FOUND' });
  });
});

describe('the job actor', () => {
  // @spec IAM-ACTOR-003
  it('never reaches canPerform or canSee when a job changes a record a subscriber can see', async () => {
    const record = buildSnippet({ ownerUserId: QA_LEAD.id });
    const server = await startIamServer({ snippets: [record] });
    const lead = await server.signIn('qaLead');

    const approved = await lead.action('snippets', record.id, 'approve', { baseVersion: 1 });
    expectActionEnvelope(approved, { status: 200, primary: { id: record.id, version: 2 } });
    const userDecisions = server.callsOf('canPerform');
    expect(userDecisions).toHaveLength(1);
    expect(userDecisions[0]).toMatchObject({ actor: { system: false, userId: QA_LEAD.id }, action: 'snippets.approve', result: null });

    const stream = await openEventStream(`${server.url}/api/events?expectedUserId=${encodeURIComponent(QA_LEAD.id)}`, {
      headers: { Cookie: lead.cookie },
    });
    try {
      expect(stream.response.status).toBe(200);
      await server.runner.run('iamfix.touch', { kind: 'manual' });
      const change = await stream.waitFor(
        (e) => e.event === 'change' && e.data?.changes?.some((c) => c.collection === 'snippets' && c.id === record.id && c.version === 3),
        3000,
      );
      expect(change.event).toBe('change');
    } finally {
      stream.close();
    }

    const touched = server.repo.get('snippets', record.id);
    expect(touched.version).toBe(3);
    expect(touched.name).toBe(`${record.name} (touched)`);
    expect(touched.updatedByUserId).toBeNull();
    expect(server.iamfix.jobRuns).toHaveLength(1);

    expect(server.callsOf('canPerform').filter((c) => c.actor?.system)).toEqual([]);
    expect(server.callsOf('canSee').filter((c) => c.actor?.system)).toEqual([]);
    expect(server.callsOf('canPerform')).toHaveLength(1);
    // The subscriber's own Actor was asked about the job's change.
    const subscriberChecks = server.callsOf('canSee').filter((c) => c.recordId === record.id && c.actor?.userId === QA_LEAD.id);
    expect(subscriberChecks.length).toBeGreaterThanOrEqual(1);
  });
});

/**
 * A component whose create also makes `systemEffect` writes on snippet
 * records: an insert, an update and an audit append, none of them requested
 * by the user (data-platform design, Module contracts, Action handlers).
 */
function systemEffectComponent(snippetId) {
  return {
    key: 'sideeffect',
    register(platform) {
      platform.prefix('SDN', { owner: 'SIDEEFFECT', record: 'Test side note' });
      platform.collection('sideNotes', { owner: 'SIDEEFFECT', schema: null, idKind: 'SDN', reads: false });
      platform.action({
        collection: 'sideNotes',
        name: 'create',
        kind: 'create',
        schema: z.strictObject({ text: z.string() }),
        handler: async (tx, ctx) => {
          const id = tx.allocateId('SDN');
          await tx.insert('sideNotes', { id, text: ctx.input.text });
          const insertedId = tx.allocateId('SNP');
          await tx.insert(
            'snippets',
            { id: insertedId, deleted: null, name: 'Inserted by a system effect', programCode: 'HAVEN', ownerUserId: null, status: 'open' },
            { systemEffect: true },
          );
          const target = structuredClone(tx.get('snippets', snippetId));
          await tx.update('snippets', snippetId, { ...target, name: `${target.name} (system effect)` }, { systemEffect: true });
          await tx.appendAudit({ action: 'side_note.created', entityType: 'side_note', entityId: id, programCode: null, details: {} });
          await tx.appendAudit(
            { action: 'snippet.updated', entityType: 'snippet', entityId: snippetId, programCode: target.programCode, details: {} },
            { systemEffect: true },
          );
          return { primary: { collection: 'sideNotes', id } };
        },
      });
      const declarePermissions = platform.use('iam.declarePermissions');
      declarePermissions([{ action: 'sideNotes.create', capability: 'evaluation.author' }]);
    },
  };
}

describe('systemEffect writes never reach canPerform', () => {
  // @spec IAM-ACTOR-003
  it('asks canPerform once, for the requested action only, when the handler also inserts, updates and audits other records as system effects', async () => {
    const record = buildSnippet({ ownerUserId: QA_LEAD.id });
    const server = await startIamServer({ snippets: [record], extraComponents: [systemEffectComponent(record.id)], extraCollections: { sideNotes: [] } });
    const qas = await server.signIn('qas');
    server.iamCalls.length = 0;

    const res = await qas.create('sideNotes', { text: 'With system effects' });
    expectActionEnvelope(res, { status: 201 });

    // The system effects were committed.
    const touched = server.repo.get('snippets', record.id);
    expect(touched.name).toBe(`${record.name} (system effect)`);
    expect(touched.updatedByUserId).toBeNull();
    const inserted = server.repo.list('snippets', {}).filter((r) => r.name === 'Inserted by a system effect');
    expect(inserted).toHaveLength(1);
    expect(auditEventsOf(server, 'snippet.updated').filter((e) => e.entityId === record.id)).toHaveLength(1);

    const decisions = server.callsOf('canPerform');
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({ actor: { system: false, userId: QAS.id }, action: 'sideNotes.create', recordId: null, result: null });
  });
});

describe('the jobs run request rebuilds the Actor inside the writer', () => {
  // @spec IAM-PIPE-020, DATA-ROUTE-003
  it('answers 403 FORBIDDEN naming jobs.run, with no job.run_requested event and no run, when the Administrator lost the role while the request waited', async () => {
    const server = await startIamServer({ snippets: [buildSnippet()], timings: SLOW_WRITER_TIMINGS });
    const admin = await server.signIn('admin');

    const res = await actWhileUserChanges(
      server,
      ADMIN.id,
      (user) => ({ ...user, role: 'qa_lead', programCodes: ['HAVEN'] }),
      () => admin.post('/api/jobs/iamfix.touch/actions/run', {}),
    );
    const revAfterChange = server.repo.storeRev();

    expectErrorEnvelope(res, { status: 403, code: 'FORBIDDEN', details: { action: 'jobs.run' } });
    expect(server.repo.get('users', ADMIN.id).role).toBe('qa_lead');
    expect(auditEventsOf(server, 'job.run_requested')).toEqual([]);
    await sleep(QUEUE_SETTLE_MS);
    expect(server.iamfix.jobRuns).toEqual([]);
    expect(server.repo.storeRev()).toBe(revAfterChange);
  });

  // @spec IAM-PIPE-025, IAM-PIPE-020
  it('answers 401 UNAUTHENTICATED with reason deactivated, changing nothing, when the Administrator was deactivated while the request waited', async () => {
    const server = await startIamServer({ snippets: [buildSnippet()], timings: SLOW_WRITER_TIMINGS });
    const admin = await server.signIn('admin');

    const res = await actWhileUserChanges(
      server,
      ADMIN.id,
      (user) => ({ ...user, status: 'inactive', deactivation: { atIso: START_ISO, byUserId: ADMIN.id, reason: 'Left the pilot team.' } }),
      () => admin.post('/api/jobs/iamfix.touch/actions/run', {}),
    );
    const revAfterChange = server.repo.storeRev();

    expectErrorEnvelope(res, { status: 401, code: 'UNAUTHENTICATED', details: { reason: 'deactivated' } });
    expect(auditEventsOf(server, 'job.run_requested')).toEqual([]);
    await sleep(QUEUE_SETTLE_MS);
    expect(server.iamfix.jobRuns).toEqual([]);
    expect(server.repo.storeRev()).toBe(revAfterChange);
  });

  // @spec IAM-PIPE-020, DATA-ROUTE-003
  it('records the rebuilt Actor on the job.run_requested event when the Administrator stays one', async () => {
    const server = await startIamServer({ snippets: [buildSnippet()], timings: SLOW_WRITER_TIMINGS });
    const admin = await server.signIn('admin');

    const res = await actWhileUserChanges(
      server,
      ADMIN.id,
      (user) => ({ ...user, name: 'Test Renamed Administrator' }),
      () => admin.post('/api/jobs/iamfix.touch/actions/run', {}),
    );

    expect(res.status).toBe(200);
    const events = auditEventsOf(server, 'job.run_requested');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ actorUserId: ADMIN.id, actorRole: 'administrator' });
  });
});
