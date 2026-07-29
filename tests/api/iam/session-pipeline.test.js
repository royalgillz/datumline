// @vitest-environment node
//
// API tests for IAM's session checks in the request pipeline (identity-access
// design, Request Pipeline and Session Checks; Sessions; Error Codes), against
// the in-process server with the real IAM component, real sign-in cookies and
// the manual clock.
//
// Expected behavior:
//   - the Origin check (step 4) runs before the session check (step 5) on
//     every mutating request, and reads only the Origin header;
//   - step 5 refuses, in this order: no live session record (`missing`), the
//     absolute deadline passed (`expired`), the idle deadline passed
//     (`idle_expired`, idle-timeout.test.js), the user record, credentials
//     entry or current sessionEpoch gone (`missing`), the user inactive
//     (`deactivated`), then the expected-user check; every refusal except
//     `missing` for no record destroys the session;
//   - the absolute lifetime is 8 hours from sign-in (GL_SESSION_ABSOLUTE_HOURS
//     unset), and a request meeting an expired session writes
//     `user.session_expired` with details.expiry `absolute`;
//   - a request that passes sets req.actor to { userId, role, programCodes:
//     Set, isAdministrator, capabilities: Set, sessionId, provider }.
//
// The credential writer's call shape and the system transaction used to
// commit a status change are fixed in helpers/server/iam-pipeline-server.js.
// Users are never removed, so the "user record no longer exists" branch of
// IAM-PIPE-010 is reached by making the repository's committed read find no
// such user for one request. Destruction of a refused session is shown by
// restoring what was taken away (the credentials entry, the old sessionEpoch,
// the user record): the refused cookie stays 401 missing while a second
// session of the same user that sent no request meanwhile passes.
//
// Test data only.

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { capabilitiesFor } from '../../../src/domain/capabilities.js';
import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  ABSOLUTE_LIFETIME_MS,
  ALLOWED_ORIGIN,
  auditEventsOf,
  bumpSessionEpoch,
  commitInactive,
  FOREIGN_ORIGIN,
  isoAfterStart,
  PIPELINE_USERS,
  PROBE_PATH,
  removeCredentialsEntry,
  settle,
  signInUser,
  startPipelineServer,
  waitForAuditEvents,
  writeCredentials,
} from '../../helpers/server/iam-pipeline-server.js';
import { createSessionClient } from '../../helpers/server/session-client.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';
import { START_ISO } from '../../helpers/server/timings.js';

const ADMIN = PIPELINE_USERS.admin;
const QAS = PIPELINE_USERS.qas;
const OPS_LEAD = PIPELINE_USERS.opsLead;

afterEach(async () => {
  await closeAllTestServers();
});

function expectUnauthenticated(res, reason) {
  return expectErrorEnvelope(res, { status: 401, code: 'UNAUTHENTICATED', fields: {}, details: { reason }, exactDetails: true });
}

function expectOriginRejected(res) {
  return expectErrorEnvelope(res, { status: 403, code: 'ORIGIN_REJECTED', fields: {}, details: {}, exactDetails: true });
}

async function expectProbeOk(client, userId) {
  const res = await client.get(PROBE_PATH);
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ data: { userId } });
}

describe('live session', () => {
  // @spec IAM-PIPE-001, IAM-PIPE-019
  it('passes a request with a live session cookie and the matching expected user', async () => {
    const server = await startPipelineServer();
    const { client } = await signInUser(server, QAS);
    await expectProbeOk(client, QAS.id);
    const post = await client.raw('POST', PROBE_PATH, { body: {} });
    expect(post.status).toBe(200);
    expect(post.body).toEqual({ data: { userId: QAS.id } });
  });

  // @spec IAM-PIPE-019
  it('sets req.actor to the Actor shape with Sets for programCodes and capabilities', async () => {
    const server = await startPipelineServer();
    const { client } = await signInUser(server, QAS);
    await expectProbeOk(client, QAS.id);
    await expectProbeOk(client, QAS.id);

    expect(server.probe.seen).toHaveLength(2);
    const [first, second] = server.probe.seen;
    expect(first.snapshot).toEqual({
      keys: ['capabilities', 'isAdministrator', 'programCodes', 'provider', 'role', 'sessionId', 'userId'],
      userId: QAS.id,
      role: 'qas',
      programCodesIsSet: true,
      programCodes: ['HAVEN'],
      isAdministrator: false,
      capabilitiesIsSet: true,
      capabilities: [...capabilitiesFor('qas')].sort(),
      sessionId: first.snapshot.sessionId,
      provider: 'local',
    });
    expect(typeof first.snapshot.sessionId).toBe('string');
    expect(first.snapshot.sessionId.length).toBeGreaterThan(0);
    // The same session gives the same sessionId on every request.
    expect(second.snapshot.sessionId).toBe(first.snapshot.sessionId);
    // The Actor is rebuilt per request, not shared between requests.
    expect(second.actor).not.toBe(first.actor);
  });

  // @spec IAM-PIPE-019
  it('builds an Administrator Actor with isAdministrator true and an empty programCodes Set', async () => {
    const server = await startPipelineServer();
    const { client } = await signInUser(server, ADMIN);
    await expectProbeOk(client, ADMIN.id);
    const { snapshot } = server.probe.seen[0];
    expect(snapshot.userId).toBe(ADMIN.id);
    expect(snapshot.role).toBe('administrator');
    expect(snapshot.isAdministrator).toBe(true);
    expect(snapshot.programCodesIsSet).toBe(true);
    expect(snapshot.programCodes).toEqual([]);
    expect(snapshot.capabilitiesIsSet).toBe(true);
    expect(snapshot.capabilities).toEqual([...capabilitiesFor('administrator')].sort());
    expect(snapshot.provider).toBe('local');
  });

  // @spec IAM-PIPE-019
  it('gives two sessions of the same user different sessionIds', async () => {
    const server = await startPipelineServer();
    const one = await signInUser(server, QAS);
    const two = await signInUser(server, QAS);
    await expectProbeOk(one.client, QAS.id);
    await expectProbeOk(two.client, QAS.id);
    const [a, b] = server.probe.seen;
    expect(a.snapshot.sessionId).not.toBe(b.snapshot.sessionId);
  });
});

describe('missing session', () => {
  // @spec IAM-PIPE-008, DATA-ERR-010
  it('answers 401 missing for a request with no session cookie', async () => {
    const server = await startPipelineServer();
    const client = createSessionClient(server.url, { cookie: null, expectedUserId: QAS.id, origin: ALLOWED_ORIGIN });
    expectUnauthenticated(await client.get(PROBE_PATH), 'missing');
    expectUnauthenticated(await client.raw('POST', PROBE_PATH, { body: {} }), 'missing');
    expect(server.probe.seen).toHaveLength(0);
  });

  // @spec IAM-PIPE-008, DATA-ERR-010
  it('answers 401 missing for a cookie that maps to no session record', async () => {
    const server = await startPipelineServer();
    for (const cookie of ['groundline.sid=not-a-session', 'groundline.sid=s%3Aunknown-session-id.invalidsignature']) {
      const client = createSessionClient(server.url, { cookie, expectedUserId: QAS.id, origin: ALLOWED_ORIGIN });
      expectUnauthenticated(await client.get(PROBE_PATH), 'missing');
    }
    expect(server.probe.seen).toHaveLength(0);
  });

  // @spec IAM-PIPE-008, IAM-SESS-001
  it('answers 401 missing for the cookie of a session that was signed out', async () => {
    const server = await startPipelineServer();
    const { client } = await signInUser(server, QAS);
    const logout = await client.raw('POST', '/api/auth/logout', { body: {} });
    expect(logout.status).toBeLessThan(300);
    expectUnauthenticated(await client.get(PROBE_PATH), 'missing');
  });
});

describe('absolute deadline', () => {
  // @spec IAM-PIPE-009, IAM-SESS-002, DATA-ERR-010, IAM-AUDIT-001
  it('answers 401 expired 8 hours plus 1 ms after sign-in, destroys the session and writes user.session_expired with expiry absolute', async () => {
    const server = await startPipelineServer();
    const { client } = await signInUser(server, QAS);

    server.clock.set(isoAfterStart(ABSOLUTE_LIFETIME_MS - 1));
    await expectProbeOk(client, QAS.id);
    expect(await auditEventsOf(server, { action: 'user.session_expired' })).toHaveLength(0);

    server.clock.set(isoAfterStart(ABSOLUTE_LIFETIME_MS + 1));
    const expiredAtIso = server.clock.nowIso();
    expectUnauthenticated(await client.get(PROBE_PATH), 'expired');

    const events = await waitForAuditEvents(server, { action: 'user.session_expired' });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      action: 'user.session_expired',
      entityType: 'user',
      entityId: QAS.id,
      atIso: expiredAtIso,
      details: { expiry: 'absolute' },
    });

    // The session record is gone: the same cookie now maps to nothing.
    expectUnauthenticated(await client.get(PROBE_PATH), 'missing');
    await settle();
    expect(await auditEventsOf(server, { action: 'user.session_expired' })).toHaveLength(1);
  });

  // @spec IAM-PIPE-009
  it('measures the absolute deadline from sign-in, not from the last request', async () => {
    const server = await startPipelineServer();
    const { client } = await signInUser(server, QAS);
    // Activity every 2 hours does not extend the absolute lifetime.
    for (let hours = 2; hours <= 6; hours += 2) {
      server.clock.set(isoAfterStart(hours * 60 * 60 * 1000));
      await expectProbeOk(client, QAS.id);
    }
    server.clock.set(isoAfterStart(ABSOLUTE_LIFETIME_MS + 1));
    expectUnauthenticated(await client.get(PROBE_PATH), 'expired');
  });

  // @spec IAM-PIPE-009, IAM-SESS-002
  it('expires only the session whose deadline passed', async () => {
    const server = await startPipelineServer();
    const early = await signInUser(server, QAS);
    server.clock.set(isoAfterStart(60 * 60 * 1000));
    const late = await signInUser(server, ADMIN);

    server.clock.set(isoAfterStart(ABSOLUTE_LIFETIME_MS + 1));
    expectUnauthenticated(await early.client.get(PROBE_PATH), 'expired');
    await expectProbeOk(late.client, ADMIN.id);

    const events = await waitForAuditEvents(server, { action: 'user.session_expired' });
    expect(events.map((e) => e.entityId)).toEqual([QAS.id]);
  });
});

describe('revoked credentials', () => {
  /** The user's credentials entry as committed now (a copy). */
  async function committedEntry(server, userId) {
    const file = JSON.parse(await readFile(join(server.dir, 'credentials.json'), 'utf8'));
    return structuredClone(file.credentials.find((c) => c.userId === userId));
  }

  // @spec IAM-PIPE-010, DATA-ERR-010
  it('answers 401 missing and destroys the session when the user credentials entry no longer exists', async () => {
    const server = await startPipelineServer();
    const { client } = await signInUser(server, OPS_LEAD);
    // A second session of the same user that sends no request while the entry is gone.
    const untouched = await signInUser(server, OPS_LEAD);
    const other = await signInUser(server, QAS);
    await expectProbeOk(client, OPS_LEAD.id);
    const entry = await committedEntry(server, OPS_LEAD.id);

    await removeCredentialsEntry(server, OPS_LEAD.id);
    expectUnauthenticated(await client.get(PROBE_PATH), 'missing');
    // Another user's session is unaffected.
    await expectProbeOk(other.client, QAS.id);

    // The entry comes back with its original sessionEpoch: the refused session
    // stays refused because it was destroyed, while the session that made no
    // request meanwhile is still held and passes.
    await writeCredentials(server, (draft) => ({ ...draft, credentials: [...draft.credentials, entry] }), { action: 'user.updated', entityId: OPS_LEAD.id });
    expectUnauthenticated(await client.get(PROBE_PATH), 'missing');
    await expectProbeOk(untouched.client, OPS_LEAD.id);
  });

  // @spec IAM-PIPE-010, DATA-ERR-010
  it('answers 401 missing and destroys the session when the user record is not found', async () => {
    const server = await startPipelineServer();
    const { client } = await signInUser(server, OPS_LEAD);
    const untouched = await signInUser(server, OPS_LEAD);
    await expectProbeOk(client, OPS_LEAD.id);

    // Users are never removed by any write, so the repository's committed read
    // is made to find no such user for the duration of one request.
    const originalGet = server.repo.get;
    server.repo.get = (collection, id) => (collection === 'users' && id === OPS_LEAD.id ? null : originalGet.call(server.repo, collection, id));
    try {
      expectUnauthenticated(await client.get(PROBE_PATH), 'missing');
    } finally {
      server.repo.get = originalGet;
    }

    // With the user record readable again the refused session stays refused (destroyed),
    // while the session that made no request meanwhile passes.
    expectUnauthenticated(await client.get(PROBE_PATH), 'missing');
    await expectProbeOk(untouched.client, OPS_LEAD.id);
  });

  // @spec IAM-PIPE-011, DATA-ERR-010
  it('answers 401 missing and destroys the session when sessionEpoch was incremented through the credential writer', async () => {
    const server = await startPipelineServer();
    const { client } = await signInUser(server, OPS_LEAD);
    const untouched = await signInUser(server, OPS_LEAD);
    const other = await signInUser(server, QAS);
    await expectProbeOk(client, OPS_LEAD.id);
    const epochBefore = (await committedEntry(server, OPS_LEAD.id)).sessionEpoch;

    await bumpSessionEpoch(server, OPS_LEAD.id);
    expectUnauthenticated(await client.get(PROBE_PATH), 'missing');
    await expectProbeOk(other.client, QAS.id);

    // The epoch goes back to its old value: the refused session stays refused
    // because it was destroyed, while the session that made no request
    // meanwhile still matches the epoch and passes.
    await writeCredentials(
      server,
      (draft) => {
        draft.credentials.find((c) => c.userId === OPS_LEAD.id).sessionEpoch = epochBefore;
        return draft;
      },
      { action: 'user.updated', entityId: OPS_LEAD.id },
    );
    expectUnauthenticated(await client.get(PROBE_PATH), 'missing');
    await expectProbeOk(untouched.client, OPS_LEAD.id);

    // A sign-in after the change holds the current epoch and passes.
    const fresh = await signInUser(server, OPS_LEAD);
    await expectProbeOk(fresh.client, OPS_LEAD.id);
  });
});

describe('deactivated user', () => {
  // @spec IAM-PIPE-012, DATA-ERR-010
  it('answers 401 deactivated after a status inactive commit and destroys the session', async () => {
    const server = await startPipelineServer();
    const { client } = await signInUser(server, OPS_LEAD);
    const other = await signInUser(server, QAS);
    await expectProbeOk(client, OPS_LEAD.id);

    await commitInactive(server, OPS_LEAD.id);
    expectUnauthenticated(await client.get(PROBE_PATH), 'deactivated');
    // The session record is gone: the same cookie now maps to nothing.
    expectUnauthenticated(await client.get(PROBE_PATH), 'missing');
    await expectProbeOk(other.client, QAS.id);
  });
});

describe('order of the session checks', () => {
  // @spec IAM-PIPE-023, IAM-PIPE-008, IAM-PIPE-013
  it('answers missing before the expected-user check when no session exists', async () => {
    const server = await startPipelineServer();
    const noHeader = createSessionClient(server.url, { cookie: null, expectedUserId: null, origin: ALLOWED_ORIGIN });
    expectUnauthenticated(await noHeader.get(PROBE_PATH), 'missing');
    const wrongHeader = createSessionClient(server.url, { cookie: null, expectedUserId: ADMIN.id, origin: ALLOWED_ORIGIN });
    expectUnauthenticated(await wrongHeader.get(PROBE_PATH), 'missing');
  });

  // @spec IAM-PIPE-023, IAM-PIPE-009
  it('answers expired when the absolute deadline passed and the user is also inactive and the expected user differs', async () => {
    const server = await startPipelineServer();
    const { client } = await signInUser(server, OPS_LEAD);
    await commitInactive(server, OPS_LEAD.id);
    server.clock.set(isoAfterStart(ABSOLUTE_LIFETIME_MS + 1));
    expectUnauthenticated(await client.expecting(ADMIN.id).get(PROBE_PATH), 'expired');
    const events = await waitForAuditEvents(server, { action: 'user.session_expired' });
    expect(events).toHaveLength(1);
    expect(events[0].details.expiry).toBe('absolute');
  });

  // @spec IAM-PIPE-023, IAM-PIPE-009, IAM-PIPE-011
  it('answers expired when the absolute deadline passed and the epoch was also incremented', async () => {
    const server = await startPipelineServer();
    const { client } = await signInUser(server, OPS_LEAD);
    await bumpSessionEpoch(server, OPS_LEAD.id);
    server.clock.set(isoAfterStart(ABSOLUTE_LIFETIME_MS + 1));
    expectUnauthenticated(await client.get(PROBE_PATH), 'expired');
  });

  // @spec IAM-PIPE-023, IAM-PIPE-011, IAM-PIPE-012
  it('answers missing when the epoch was incremented and the user is also inactive', async () => {
    const server = await startPipelineServer();
    const { client } = await signInUser(server, OPS_LEAD);
    await bumpSessionEpoch(server, OPS_LEAD.id);
    await commitInactive(server, OPS_LEAD.id);
    expectUnauthenticated(await client.get(PROBE_PATH), 'missing');
  });

  // @spec IAM-PIPE-023, IAM-PIPE-012, IAM-PIPE-015
  it('answers deactivated before the expected-user check when the expected user differs', async () => {
    const server = await startPipelineServer();
    const { client } = await signInUser(server, OPS_LEAD);
    await commitInactive(server, OPS_LEAD.id);
    expectUnauthenticated(await client.expecting(ADMIN.id).get(PROBE_PATH), 'deactivated');
  });

  // @spec IAM-PIPE-023, IAM-PIPE-012, IAM-PIPE-013
  it('answers deactivated before the expected-user check when the header is absent', async () => {
    const server = await startPipelineServer();
    const { client } = await signInUser(server, OPS_LEAD);
    await commitInactive(server, OPS_LEAD.id);
    expectUnauthenticated(await client.expecting(null).get(PROBE_PATH), 'deactivated');
  });
});

describe('Origin check before the session check', () => {
  // @spec IAM-PIPE-003, IAM-PIPE-007
  it('answers 403 ORIGIN_REJECTED, not 401, to a mutating request with neither Origin nor cookie', async () => {
    const server = await startPipelineServer();
    const client = createSessionClient(server.url, { cookie: null, expectedUserId: QAS.id, origin: ALLOWED_ORIGIN });
    expectOriginRejected(await client.raw('POST', PROBE_PATH, { body: {}, omitOrigin: true }));
  });

  // @spec IAM-PIPE-003, IAM-PIPE-006
  it('answers 403 ORIGIN_REJECTED, not 401, to a mutating request from a foreign Origin without a cookie', async () => {
    const server = await startPipelineServer();
    const client = createSessionClient(server.url, { cookie: null, expectedUserId: QAS.id, origin: FOREIGN_ORIGIN });
    expectOriginRejected(await client.raw('POST', PROBE_PATH, { body: {} }));
  });

  // @spec IAM-PIPE-007, IAM-PIPE-004
  it('rejects a mutating request with a live session but no Origin, even with a valid Referer, and keeps the session', async () => {
    const server = await startPipelineServer();
    const { client } = await signInUser(server, QAS);
    expectOriginRejected(
      await client.raw('POST', PROBE_PATH, { body: {}, omitOrigin: true, headers: { Referer: `${ALLOWED_ORIGIN}/#/my-work` } }),
    );
    expectOriginRejected(await client.raw('POST', '/api/auth/logout', { body: {}, omitOrigin: true }));
    expect(server.probe.seen).toHaveLength(0);
    await expectProbeOk(client, QAS.id);
  });

  // @spec IAM-PIPE-006, IAM-PIPE-004
  it('rejects a mutating request with a live session from Origin http://localhost:5173', async () => {
    const server = await startPipelineServer();
    const { cookie } = await signInUser(server, QAS);
    const foreign = createSessionClient(server.url, { cookie, expectedUserId: QAS.id, origin: FOREIGN_ORIGIN });
    expectOriginRejected(await foreign.raw('POST', PROBE_PATH, { body: {}, headers: { Referer: `${ALLOWED_ORIGIN}/` } }));
    expect(server.probe.seen).toHaveLength(0);
  });

  // @spec IAM-PIPE-004
  it('applies no Origin check to a GET with a live session', async () => {
    const server = await startPipelineServer();
    const { cookie } = await signInUser(server, QAS);
    const foreign = createSessionClient(server.url, { cookie, expectedUserId: QAS.id, origin: FOREIGN_ORIGIN });
    const res = await foreign.get(PROBE_PATH, { headers: { Origin: FOREIGN_ORIGIN } });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ data: { userId: QAS.id } });
  });

  // @spec IAM-PIPE-003, IAM-PIPE-008
  it('answers 401 missing to a mutating request with the allowed Origin and no cookie', async () => {
    const server = await startPipelineServer();
    const client = createSessionClient(server.url, { cookie: null, expectedUserId: QAS.id, origin: ALLOWED_ORIGIN });
    expectUnauthenticated(await client.raw('POST', PROBE_PATH, { body: {} }), 'missing');
  });
});

describe('sign-in time', () => {
  // @spec IAM-PIPE-009
  it('starts the absolute lifetime at the sign-in instant on the manual clock', async () => {
    const server = await startPipelineServer();
    expect(server.clock.nowIso()).toBe(START_ISO);
    const { session } = await signInUser(server, QAS);
    expect(session.absoluteExpiresAtIso).toBe(isoAfterStart(ABSOLUTE_LIFETIME_MS));
  });
});
