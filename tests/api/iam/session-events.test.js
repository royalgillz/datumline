// @vitest-environment node
//
// API tests for the `session` live-update events IAM raises from commits to
// the `users` collection (sub-slice 2b), against the in-process server with
// the real IAM component, real sign-in cookies and the manual clock.
//
// Expected behavior comes from docs/intent/identity-access/identity-access-design.md
// (Sessions and the live-update stream; How changes reach other components)
// and docs/intent/data-platform/data-platform-design.md (Shared conventions,
// Live update events: `session` { reason } to the affected user):
//   - a role change sends `session` { reason: "role_changed" } to every stream
//     of that user, and the streams stay open;
//   - a change of programs only sends `programs_changed`, streams stay open;
//   - status inactive sends `deactivated`, then the user's streams close;
//   - a reactivation or a credential change without a revocation publishes
//     only `change` refs for the user record and no `session` event;
//   - the event goes to the affected user only; other subscribers receive the
//     `change` ref for the users record (every user sees the directory).
//
// User changes are committed as system transactions through
// commitUserChange (iam-pipeline-server.js), the way an Administrator
// action's commit reaches IAM's live channel.
//
// Test data only: every user below is fictional.

import { afterEach, describe, expect, it } from 'vitest';

import {
  commitInactive,
  commitUserChange,
  isoAfterStart,
  PIPELINE_USERS,
  PROBE_PATH,
  signInUser,
  startPipelineServer,
} from '../../helpers/server/iam-pipeline-server.js';
import { openEventStream } from '../../helpers/server/sse-client.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ADMIN = PIPELINE_USERS.admin;
const QAS = PIPELINE_USERS.qas;
const QA_LEAD = PIPELINE_USERS.qaLead;
const OPS_LEAD = PIPELINE_USERS.opsLead;

const EVENT_WAIT_MS = 3000;
const CLOSE_WAIT_MS = 2000;

const openStreams = [];

afterEach(async () => {
  for (const stream of openStreams.splice(0)) stream.close();
  await closeAllTestServers();
});

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Opens GET /api/events with the session cookie and expectedUserId. */
async function openStream(server, signedIn) {
  const url = `${server.url}/api/events?expectedUserId=${encodeURIComponent(signedIn.user.id)}`;
  const stream = await openEventStream(url, { headers: { Cookie: signedIn.cookie } });
  openStreams.push(stream);
  expect(stream.response.status).toBe(200);
  return stream;
}

/** Waits for the `change` event of one commit and returns its refs. */
async function changesAt(stream, storeRev) {
  const event = await stream.waitFor((e) => e.event === 'change' && e.data?.storeRev === storeRev, EVENT_WAIT_MS);
  return event.data.changes;
}

/** The `session` events received so far, as their payloads. */
function sessionPayloads(stream) {
  return stream.events.filter((e) => e.event === 'session').map((e) => e.data);
}

/** Asserts the stream is still open: a heartbeat arrives after a short wait. */
async function expectStreamOpen(stream, waitMs = 300) {
  await sleep(waitMs);
  const from = stream.events.length;
  const heartbeat = await stream.waitFor((e, i) => i >= from && e.event === 'heartbeat', EVENT_WAIT_MS);
  expect(heartbeat.event).toBe('heartbeat');
}

/** Asserts the server closes the stream within `timeoutMs`. */
async function expectStreamClosed(stream, timeoutMs = CLOSE_WAIT_MS) {
  let message = null;
  try {
    await stream.waitFor(() => false, timeoutMs);
  } catch (error) {
    message = error.message;
  }
  expect(message).toMatch(/closed before/);
}

/** Commits a user change and resolves to the commit's storeRev. */
async function commitAndRev(server, userId, patch) {
  await commitUserChange(server, userId, patch);
  return server.repo.storeRev();
}

describe('role change', () => {
  // @spec IAM-STREAM-006, DATA-LIVE-008
  it('sends session { reason: "role_changed" } to every stream of the user and keeps the streams open', async () => {
    const server = await startPipelineServer();
    const qas = await signInUser(server, QAS);
    const admin = await signInUser(server, ADMIN);
    const tabOne = await openStream(server, qas);
    const tabTwo = await openStream(server, qas);
    const adminStream = await openStream(server, admin);

    const rev = await commitAndRev(server, QAS.id, { role: 'qa_lead' });

    for (const stream of [tabOne, tabTwo]) {
      const event = await stream.next('session', EVENT_WAIT_MS);
      expect(event.event).toBe('session');
      expect(event.data).toEqual({ reason: 'role_changed' });
      expect(await changesAt(stream, rev)).toEqual([{ collection: 'users', id: QAS.id, version: 2, op: 'updated' }]);
    }

    // Another subscriber receives the change ref and no session event.
    expect(await changesAt(adminStream, rev)).toEqual([{ collection: 'users', id: QAS.id, version: 2, op: 'updated' }]);

    await expectStreamOpen(tabOne);
    await expectStreamOpen(tabTwo);
    expect(sessionPayloads(tabOne)).toEqual([{ reason: 'role_changed' }]);
    expect(sessionPayloads(tabTwo)).toEqual([{ reason: 'role_changed' }]);
    expect(sessionPayloads(adminStream)).toEqual([]);

    // The session is not signed out: the next request runs with the new role.
    const probe = await qas.client.get(PROBE_PATH);
    expect(probe.status).toBe(200);
    expect(probe.body).toEqual({ data: { userId: QAS.id } });
    const me = await qas.client.expecting(null).background('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.data.user.role).toBe('qa_lead');
  });

  // @spec IAM-STREAM-006, IAM-STREAM-007
  it('sends only role_changed when the role and the programs change in one commit', async () => {
    const server = await startPipelineServer();
    const qas = await signInUser(server, QAS);
    const stream = await openStream(server, qas);

    const rev = await commitAndRev(server, QAS.id, { role: 'ops_lead', programCodes: [] });

    await changesAt(stream, rev);
    await expectStreamOpen(stream);
    expect(sessionPayloads(stream)).toEqual([{ reason: 'role_changed' }]);
  });
});

describe('programs change', () => {
  // @spec IAM-STREAM-007, DATA-LIVE-008
  it('sends session { reason: "programs_changed" } when only programCodes change, and keeps the stream open', async () => {
    const server = await startPipelineServer();
    const lead = await signInUser(server, QA_LEAD);
    const stream = await openStream(server, lead);

    const rev = await commitAndRev(server, QA_LEAD.id, { programCodes: [] });

    const event = await stream.next('session', EVENT_WAIT_MS);
    expect(event.data).toEqual({ reason: 'programs_changed' });
    expect(await changesAt(stream, rev)).toEqual([{ collection: 'users', id: QA_LEAD.id, version: 2, op: 'updated' }]);
    await expectStreamOpen(stream);
    expect(sessionPayloads(stream)).toEqual([{ reason: 'programs_changed' }]);

    const probe = await lead.client.get(PROBE_PATH);
    expect(probe.status).toBe(200);
  });
});

describe('deactivation', () => {
  // @spec IAM-STREAM-005, DATA-LIVE-008, NOTIF-LIVE-010
  it('sends session { reason: "deactivated" } to the user and then closes the stream', async () => {
    const server = await startPipelineServer();
    const opsLead = await signInUser(server, OPS_LEAD);
    const admin = await signInUser(server, ADMIN);
    const stream = await openStream(server, opsLead);
    const adminStream = await openStream(server, admin);

    await commitInactive(server, OPS_LEAD.id);
    const rev = server.repo.storeRev();

    const event = await stream.next('session', EVENT_WAIT_MS);
    expect(event.data).toEqual({ reason: 'deactivated' });
    await expectStreamClosed(stream);

    // The Administrator's stream stays open, with the change ref and no session event.
    expect(await changesAt(adminStream, rev)).toEqual([{ collection: 'users', id: OPS_LEAD.id, version: 2, op: 'updated' }]);
    await expectStreamOpen(adminStream);
    expect(sessionPayloads(adminStream)).toEqual([]);

    expect(sessionPayloads(stream)).toEqual([{ reason: 'deactivated' }]);
  });
});

describe('changes that send no session event', () => {
  // @spec IAM-STREAM-008
  it('publishes only a change ref for the user record on reactivation', async () => {
    const server = await startPipelineServer();
    await commitInactive(server, OPS_LEAD.id);
    const qas = await signInUser(server, QAS);
    const admin = await signInUser(server, ADMIN);
    const qasStream = await openStream(server, qas);
    const adminStream = await openStream(server, admin);

    const rev = await commitAndRev(server, OPS_LEAD.id, { status: 'active', deactivation: null });

    for (const stream of [qasStream, adminStream]) {
      expect(await changesAt(stream, rev)).toEqual([{ collection: 'users', id: OPS_LEAD.id, version: 3, op: 'updated' }]);
    }
    await expectStreamOpen(qasStream);
    await expectStreamOpen(adminStream);
    expect(sessionPayloads(qasStream)).toEqual([]);
    expect(sessionPayloads(adminStream)).toEqual([]);

    // The reactivated user signs in again and their new stream receives no session event.
    const opsLead = await signInUser(server, OPS_LEAD);
    const opsStream = await openStream(server, opsLead);
    await expectStreamOpen(opsStream);
    expect(sessionPayloads(opsStream)).toEqual([]);
  });

  // @spec IAM-STREAM-008
  it('publishes only a change ref for the user record when credentialState changes without a revocation, and keeps the stream open', async () => {
    const server = await startPipelineServer();
    const qas = await signInUser(server, QAS);
    const stream = await openStream(server, qas);

    const rev = await commitAndRev(server, QAS.id, {
      credentialState: { hasPassword: true, linkedProviders: [], pendingLink: { purpose: 'reset', expiresAtIso: isoAfterStart(72 * 60 * 60 * 1000) } },
    });

    expect(await changesAt(stream, rev)).toEqual([{ collection: 'users', id: QAS.id, version: 2, op: 'updated' }]);
    await expectStreamOpen(stream);
    expect(sessionPayloads(stream)).toEqual([]);

    const probe = await qas.client.get(PROBE_PATH);
    expect(probe.status).toBe(200);
  });

  // @spec IAM-STREAM-006, IAM-STREAM-007
  it('sends no session event when only the name changes', async () => {
    const server = await startPipelineServer();
    const qas = await signInUser(server, QAS);
    const stream = await openStream(server, qas);

    const rev = await commitAndRev(server, QAS.id, { name: 'Test QAS Renamed' });

    expect(await changesAt(stream, rev)).toEqual([{ collection: 'users', id: QAS.id, version: 2, op: 'updated' }]);
    await expectStreamOpen(stream);
    expect(sessionPayloads(stream)).toEqual([]);
  });
});
