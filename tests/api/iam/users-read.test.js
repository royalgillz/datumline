// @vitest-environment node
// HTTP tests for the users reads, GET /api/users and GET /api/users/:id
// (sub-slice 2b): the Administrator's full projection with sign-in status,
// last sign-in and active session count, the directory projection every other
// role receives, and the absence of any route that deletes a user.
//
// Expected behavior comes from docs/intent/identity-access/identity-access-design.md:
//   - Visibility by collection: `users` are returned to Administrators in the
//     full projection and to every other role in the directory projection;
//   - User Directory: `{ id, name, role, status }` for every user, inactive
//     users included, plus `programCodes` trimmed to the programs shared with
//     the caller; email and sign-in data are Administrator-only;
//   - User record: sign-in status derived from `credentialState` ("Not set
//     up", "Password set", ...), plus `lastSignInAtIso` and the active session
//     count from the credentials file and the session map;
//   - Actions, List and read: never hashes, tokens or subjects;
//   - States and Decisions ("Deleting users"): users are never deleted, so no
//     endpoint, action or script deletes or soft-deletes a user;
// and docs/intent/data-platform/data-platform-design.md: Module contracts,
// Standard reads (list and read bodies), Routes (a request matching no route
// answers 404 NOT_FOUND).
//
// These tests fix the field names the designs leave open for the full
// projection: `signInStatus`, `lastSignInAtIso` and `activeSessionCount`.
//
// The server runs in-process with the real IAM component, a stub MDATA, the
// manual clock at START_ISO and a signed-in Administrator (startIamServer).
//
// Test data only: every name and email below is fictional.

import { afterEach, describe, expect, it } from 'vitest';

import { expectErrorEnvelope, expectReadEnvelope } from '../../helpers/server/assertions.js';
import { PIPELINE_USERS, signInUser, startPipelineServer, writeCredentials } from '../../helpers/server/iam-pipeline-server.js';
import { IAM_TEST_ACCOUNTS, startIamServer } from '../../helpers/server/iam-test-server.js';
import { testUlid } from '../../helpers/server/seeded-random.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';
import { START_ISO } from '../../helpers/server/timings.js';

const ACCOUNTS = IAM_TEST_ACCOUNTS;
const ACCOUNT_COUNT = Object.keys(ACCOUNTS).length;
const DIRECTORY_KEYS = ['id', 'name', 'programCodes', 'role', 'status'];
const SECRET_MARKERS = ['$2a$', '$2b$', 'passwordHash', 'tokenHash', '"subject"', 'sidHash', 'sessionEpoch'];

afterEach(async () => {
  await closeAllTestServers();
});

function entryFor(list, account) {
  const entry = list.find((u) => u.id === account.id);
  expect(entry, `No entry for ${account.key}`).toBeDefined();
  return entry;
}

describe('GET /api/users as an Administrator', () => {
  // @spec IAM-ADMIN-023, IAM-VIS-027, IAM-USER-013, IAM-USER-014
  it('returns every user in the full projection with sign-in status, last sign-in and active session count', async () => {
    const server = await startIamServer();
    const body = expectReadEnvelope(await server.client.get('/api/users'), { list: true });
    expect(body.data).toHaveLength(ACCOUNT_COUNT);

    expect(entryFor(body.data, ACCOUNTS.admin)).toMatchObject({
      email: 'admin@test.local',
      role: 'administrator',
      programCodes: [],
      status: 'active',
      credentialState: { hasPassword: true, linkedProviders: [], pendingLink: null },
      signInStatus: 'Password set',
      lastSignInAtIso: START_ISO,
      activeSessionCount: 1,
    });
    expect(entryFor(body.data, ACCOUNTS.unset)).toMatchObject({
      email: 'unset@test.local',
      credentialState: { hasPassword: false, linkedProviders: [], pendingLink: null },
      signInStatus: 'Not set up',
      lastSignInAtIso: null,
      activeSessionCount: 0,
    });
    expect(entryFor(body.data, ACCOUNTS.qas)).toMatchObject({ signInStatus: 'Password set', lastSignInAtIso: null, activeSessionCount: 0 });
    expect(entryFor(body.data, ACCOUNTS.multi).programCodes).toEqual(['HAVEN', 'OTHER']);
    expect(entryFor(body.data, ACCOUNTS.inactive)).toMatchObject({ status: 'inactive', email: 'inactive@test.local' });
  });

  // @spec IAM-USER-014
  it('counts each live session and reports the latest sign-in time', async () => {
    const server = await startIamServer();
    server.clock.advance(60_000);
    await server.signInAs('qas');
    await server.signInAs('admin');

    const body = expectReadEnvelope(await server.client.get('/api/users'), { list: true });
    expect(entryFor(body.data, ACCOUNTS.qas)).toMatchObject({ lastSignInAtIso: '2026-10-05T14:01:00.000Z', activeSessionCount: 1 });
    expect(entryFor(body.data, ACCOUNTS.admin)).toMatchObject({ lastSignInAtIso: '2026-10-05T14:01:00.000Z', activeSessionCount: 2 });
  });

  // @spec IAM-ADMIN-023, IAM-USER-013
  it('returns one user by ID in the full projection', async () => {
    const server = await startIamServer();
    const body = expectReadEnvelope(await server.client.get(`/api/users/${ACCOUNTS.unset.id}`), { list: false });
    expect(body.data).toMatchObject({
      id: ACCOUNTS.unset.id,
      name: 'Test Unset QAS',
      email: 'unset@test.local',
      role: 'qas',
      programCodes: ['HAVEN'],
      status: 'active',
      signInStatus: 'Not set up',
      activeSessionCount: 0,
      lastSignInAtIso: null,
    });
  });

  // @spec IAM-ADMIN-025
  it('never carries a password hash, token, subject or session secret', async () => {
    const server = await startIamServer();
    const list = await server.client.get('/api/users');
    const one = await server.client.get(`/api/users/${ACCOUNTS.admin.id}`);
    expectReadEnvelope(list, { list: true });
    expectReadEnvelope(one, { list: false });
    const cookieValue = server.session.cookie.split('=').slice(1).join('=');
    for (const text of [list.text, one.text]) {
      for (const marker of SECRET_MARKERS) expect(text).not.toContain(marker);
      expect(text).not.toContain(cookieValue);
    }
  });
});

describe('GET /api/users as a non-Administrator', () => {
  // @spec IAM-ADMIN-024, IAM-VIS-028, IAM-DIR-001, IAM-DIR-002, IAM-DIR-003
  it('returns every user, inactive included, as { id, name, role, status, programCodes } trimmed to shared programs', async () => {
    const server = await startIamServer({ signInAs: 'qas' });
    const body = expectReadEnvelope(await server.client.get('/api/users'), { list: true });
    expect(body.data).toHaveLength(ACCOUNT_COUNT);
    for (const entry of body.data) expect(Object.keys(entry).sort()).toEqual(DIRECTORY_KEYS);

    expect(entryFor(body.data, ACCOUNTS.multi)).toEqual({
      id: ACCOUNTS.multi.id,
      name: 'Test Multi-Program Ops Lead',
      role: 'ops_lead',
      status: 'active',
      programCodes: ['HAVEN'],
    });
    expect(entryFor(body.data, ACCOUNTS.outsider).programCodes).toEqual([]);
    expect(entryFor(body.data, ACCOUNTS.admin)).toEqual({
      id: ACCOUNTS.admin.id,
      name: 'Test Administrator',
      role: 'administrator',
      status: 'active',
      programCodes: [],
    });
    expect(entryFor(body.data, ACCOUNTS.inactive)).toEqual({
      id: ACCOUNTS.inactive.id,
      name: 'Test Inactive QAS',
      role: 'qas',
      status: 'inactive',
      programCodes: ['HAVEN'],
    });
  });

  // @spec IAM-DIR-003, IAM-ADMIN-025
  it('carries no email, hash, token, subject or sign-in data anywhere in the response text', async () => {
    const server = await startIamServer({ signInAs: 'qas' });
    const list = await server.client.get('/api/users');
    const one = await server.client.get(`/api/users/${ACCOUNTS.multi.id}`);
    expectReadEnvelope(list, { list: true });
    expectReadEnvelope(one, { list: false });
    for (const text of [list.text, one.text]) {
      for (const account of Object.values(ACCOUNTS)) expect(text).not.toContain(account.email);
      expect(text).not.toContain('@');
      for (const marker of [...SECRET_MARKERS, 'credentialState', 'signInStatus', 'lastSignInAtIso', 'activeSessionCount', 'deactivation']) {
        expect(text).not.toContain(marker);
      }
    }
  });

  // @spec IAM-ADMIN-024, IAM-DIR-002
  it('returns one user by ID in the directory projection', async () => {
    const server = await startIamServer({ signInAs: 'outsider' });
    const body = expectReadEnvelope(await server.client.get(`/api/users/${ACCOUNTS.multi.id}`), { list: false });
    expect(body.data).toEqual({
      id: ACCOUNTS.multi.id,
      name: 'Test Multi-Program Ops Lead',
      role: 'ops_lead',
      status: 'active',
      programCodes: ['OTHER'],
    });
  });
});

describe('no user deletion', () => {
  // @spec IAM-USER-002
  it('has no DELETE route and no delete, softDelete or remove action on users', async () => {
    const server = await startIamServer();
    const target = ACCOUNTS.qas;
    const revBefore = server.repo.storeRev();

    // A JSON object body passes the transport checks that run before routing
    // (DATA-ERR-009), so the answer shows that no route matches.
    expectErrorEnvelope(await server.client.raw('DELETE', `/api/users/${target.id}`, { body: {} }), { status: 404, code: 'NOT_FOUND' });
    for (const name of ['delete', 'softDelete', 'remove', 'deleteUser']) {
      const res = await server.client.action('users', target.id, name, { baseVersion: 1 });
      expectErrorEnvelope(res, { status: 404, code: 'NOT_FOUND' });
    }
    expectErrorEnvelope(await server.client.raw('DELETE', '/api/users', { body: {} }), { status: 404, code: 'NOT_FOUND' });

    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.repo.get('users', target.id)).toMatchObject({ id: target.id, status: 'active' });
  });
});

describe('linked identities in the user projections', () => {
  const IDENTITY = Object.freeze({
    id: `IDN-${testUlid(310)}`,
    userId: PIPELINE_USERS.qas.id,
    provider: 'entra',
    issuer: 'https://login.example.test/tenant-fictional-77/v2.0',
    tenantId: 'tenant-fictional-77',
    subject: 'subject-fictional-0042',
    emailAtLink: 'qas.linked@corp.example.test',
    linkedAtIso: START_ISO,
    linkedByUserId: PIPELINE_USERS.admin.id,
  });

  // @spec IAM-ADMIN-025
  it('shows an Administrator a linked identity only as provider name and emailAtLink, never its subject, issuer, tenant or ID', async () => {
    const server = await startPipelineServer();
    await writeCredentials(server, (draft) => ({ ...draft, identities: [...draft.identities, { ...IDENTITY }] }), {
      action: 'user.identity_linked',
      entityId: IDENTITY.userId,
    });
    const admin = await signInUser(server, PIPELINE_USERS.admin);
    const qas = await signInUser(server, PIPELINE_USERS.qas);

    for (const res of [await admin.client.get(`/api/users/${IDENTITY.userId}`), await admin.client.get('/api/users')]) {
      expect(res.status).toBe(200);
      const record = Array.isArray(res.body.data) ? res.body.data.find((u) => u.id === IDENTITY.userId) : res.body.data;
      expect(record.linkedIdentities).toEqual([{ provider: 'entra', emailAtLink: 'qas.linked@corp.example.test' }]);
      expect(record.credentialState.linkedProviders).toEqual(['entra']);
      for (const hidden of [IDENTITY.subject, IDENTITY.issuer, IDENTITY.tenantId, IDENTITY.id, '"subject"', '"issuer"', '"tenantId"']) {
        expect(res.text).not.toContain(hidden);
      }
    }

    // The directory projection carries no identity at all.
    const directory = await qas.client.get(`/api/users/${IDENTITY.userId}`);
    expect(directory.status).toBe(200);
    expect(directory.body.data).not.toHaveProperty('linkedIdentities');
    expect(directory.text).not.toContain('qas.linked@corp.example.test');
    expect(directory.text).not.toContain(IDENTITY.subject);
  });
});

describe('sign-in status of a pending setup link, through the real IAM component', () => {
  function token(n, userId, expiresAtIso) {
    return {
      id: `TKN-${testUlid(n)}`,
      tokenHash: `${String(n).padStart(2, '0')}${'cd'.repeat(31)}`,
      userId,
      purpose: 'setup',
      issuedAtIso: START_ISO,
      issuedByUserId: PIPELINE_USERS.admin.id,
      expiresAtIso,
      usedAtIso: null,
      revokedAtIso: null,
    };
  }

  // @spec IAM-USER-013, IAM-USER-012
  it('shows "Setup link issued" with its expiry before the link expires and "Setup link expired" once the server clock passes it', async () => {
    const server = await startPipelineServer();
    const userId = PIPELINE_USERS.qaLead.id;
    const expiresAtIso = '2026-10-08T14:00:00.000Z';
    await writeCredentials(
      server,
      (draft) => {
        const entry = draft.credentials.find((c) => c.userId === userId);
        entry.passwordHash = null;
        entry.passwordSetAtIso = null;
        draft.tokens.push(token(320, userId, expiresAtIso));
        return draft;
      },
      { action: 'user.setup_link_issued', entityId: userId },
    );
    const admin = await signInUser(server, PIPELINE_USERS.admin);

    const before = await admin.client.get(`/api/users/${userId}`);
    expect(before.status).toBe(200);
    expect(before.body.data).toMatchObject({
      signInStatus: 'Setup link issued',
      credentialState: { hasPassword: false, linkedProviders: [], pendingLink: { purpose: 'setup', expiresAtIso } },
    });
    expect(before.text).not.toContain('cd'.repeat(31));

    server.clock.set('2026-10-08T14:00:00.001Z');
    const admin2 = await signInUser(server, PIPELINE_USERS.admin);
    const after = await admin2.client.get(`/api/users/${userId}`);
    expect(after.status).toBe(200);
    expect(after.body.data).toMatchObject({ signInStatus: 'Setup link expired', credentialState: { pendingLink: { purpose: 'setup', expiresAtIso } } });
  });
});
