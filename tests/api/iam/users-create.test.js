// @vitest-environment node
// HTTP tests for POST /api/users (sub-slice 2b): the create, its credentials
// entry and audit event in one commit, the Idempotency-Key requirement, the
// users.manage permission, program code checks, and email uniqueness ranked
// last in business validation.
//
// Expected behavior comes from docs/intent/identity-access/identity-access-design.md:
//   - User Records and Lifecycle, Actions: Create requires `users.manage`, a
//     valid unique email, a known role and existing program codes
//     (`422 VALIDATION_FAILED`, `fields.programCodes`), accepts an inactive
//     program, creates the user active with an empty credential entry, answers
//     `201` with `Location`, and writes `user.created` in the same commit;
//   - User record: `email` stored lower-cased; uniqueness checked last
//     (`409 DUPLICATE_KEY`, `details.collection: "users"`, `fields.email` when
//     it is the only failure, otherwise `422 VALIDATION_FAILED` listing every
//     failing path with every applicable details block);
//   - Credentials Store: a user without a password has an entry with
//     `passwordHash: null` and `sessionEpoch: 1`, written in the same commit;
//   - Error Codes and Audit Action Codes: IAM events use entity `user` and
//     never carry passwords, tokens, hashes, subjects or MRNs;
// and docs/intent/data-platform/data-platform-design.md: Check order (step 6
// Idempotency-Key at `header.Idempotency-Key`; step 11 `403 FORBIDDEN` with
// `details.action` `<collection>.<actionName>`; step 13 business validation
// with DUPLICATE_KEY last), Endpoint style (create success body and
// `Location`), Audit Event Store (`actorUserId`).
//
// The server runs in-process with the real IAM component, a stub MDATA that
// serves the programs HAVEN and OTHER (active) and DORMANT (inactive), and a
// signed-in Administrator (startIamServer).
//
// Test data only: every name and email below is fictional.

import { afterEach, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { IAM_TEST_ACCOUNTS, startIamServer } from '../../helpers/server/iam-test-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ADMIN = IAM_TEST_ACCOUNTS.admin;
const USR_RE = /^USR-[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const AUD_RE = /^AUD-[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

const NEW_USER = Object.freeze({
  name: 'Test New Coach',
  email: 'New.Coach@Test.Local',
  role: 'ops_personnel',
  programCodes: ['HAVEN'],
});

afterEach(async () => {
  await closeAllTestServers();
});

function usersWithEmail(server, email) {
  return server.repo.list('users', {}).filter((u) => u.email === email);
}

describe('POST /api/users', () => {
  // @spec IAM-ADMIN-008, IAM-USER-001, IAM-USER-005, IAM-ADMIN-005, IAM-AUDIT-001, IAM-USER-015, IAM-AUDIT-004
  it('creates an active user with a lower-cased email, an empty credentials entry and user.created in one commit', async () => {
    const server = await startIamServer();
    const revBefore = server.repo.storeRev();
    const auditBefore = server.auditEvents().length;

    const res = await server.client.create('users', NEW_USER);
    const body = expectActionEnvelope(res, { status: 201 });
    const id = body.data.id;

    expect(id).toMatch(USR_RE);
    expect(res.headers.location).toBe(`/api/users/${id}`);
    expect(body.data).toMatchObject({
      id,
      version: 1,
      name: 'Test New Coach',
      email: 'new.coach@test.local',
      role: 'ops_personnel',
      programCodes: ['HAVEN'],
      status: 'active',
      deactivation: null,
      createdByUserId: ADMIN.id,
      updatedByUserId: ADMIN.id,
      credentialState: { hasPassword: false, linkedProviders: [], pendingLink: null },
    });
    expect(body.effects.created).toContainEqual({ collection: 'users', id, version: 1 });

    // One commit: the user record, the audit event and the credentials entry.
    expect(body.meta.storeRev).toBe(revBefore + 1);
    expect(server.repo.storeRev()).toBe(revBefore + 1);
    expect(body.meta.auditEventIds).toHaveLength(1);
    expect(body.meta.auditEventIds[0]).toMatch(AUD_RE);

    const stored = server.repo.get('users', id);
    expect(stored).toMatchObject({ email: 'new.coach@test.local', status: 'active', version: 1, createdByUserId: ADMIN.id });

    const appended = server.auditEvents().slice(auditBefore);
    expect(appended).toHaveLength(1);
    expect(appended[0]).toMatchObject({
      id: body.meta.auditEventIds[0],
      action: 'user.created',
      entityType: 'user',
      entityId: id,
      actorUserId: ADMIN.id,
      actorRole: 'administrator',
      source: 'user',
    });

    const credentials = await server.readCredentials();
    const entries = credentials.credentials.filter((c) => c.userId === id);
    expect(entries).toEqual([{ userId: id, passwordHash: null, passwordSetAtIso: null, sessionEpoch: 1 }]);
  });

  // @spec IAM-AUDIT-002, IAM-AUDIT-001
  it('writes a user.created event that carries no password, hash, token or subject', async () => {
    const server = await startIamServer();
    const res = await server.client.create('users', NEW_USER);
    const body = expectActionEnvelope(res, { status: 201 });
    const event = server.auditEvents().find((e) => e.id === body.meta.auditEventIds[0]);
    expect(event).toMatchObject({ action: 'user.created', entityType: 'user' });
    const text = JSON.stringify(event);
    for (const forbidden of ['$2a$', '$2b$', 'passwordHash', 'tokenHash', 'subject', 'sessionEpoch']) {
      expect(text).not.toContain(forbidden);
    }
  });

  // @spec IAM-ADMIN-002
  it('answers 422 at header.Idempotency-Key when the header is missing, and writes nothing', async () => {
    const server = await startIamServer();
    const revBefore = server.repo.storeRev();
    const res = await server.client.create('users', NEW_USER, { idempotencyKey: null });
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['header.Idempotency-Key'] });
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(usersWithEmail(server, 'new.coach@test.local')).toEqual([]);
  });

  // @spec IAM-ADMIN-001
  it('refuses a QAS with 403 FORBIDDEN and details.action users.create, and writes nothing', async () => {
    const server = await startIamServer();
    const { client } = await server.signInAs('qas');
    const revBefore = server.repo.storeRev();
    const credentialsBefore = await server.readCredentials();

    const res = await client.create('users', NEW_USER);
    expectErrorEnvelope(res, { status: 403, code: 'FORBIDDEN', details: { action: 'users.create' } });
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(usersWithEmail(server, 'new.coach@test.local')).toEqual([]);
    expect((await server.readCredentials()).credentials).toHaveLength(credentialsBefore.credentials.length);
  });

  // @spec IAM-ADMIN-007
  it('answers 422 at programCodes for a program code that does not exist', async () => {
    const server = await startIamServer();
    const revBefore = server.repo.storeRev();
    const res = await server.client.create('users', { ...NEW_USER, programCodes: ['HAVEN', 'NOPE'] });
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['programCodes'] });
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(usersWithEmail(server, 'new.coach@test.local')).toEqual([]);
  });

  // @spec IAM-ADMIN-007
  it('accepts the code of an inactive program', async () => {
    const server = await startIamServer();
    const res = await server.client.create('users', { ...NEW_USER, programCodes: ['DORMANT'] });
    const body = expectActionEnvelope(res, { status: 201 });
    expect(body.data.programCodes).toEqual(['DORMANT']);
    expect(server.repo.get('users', body.data.id).programCodes).toEqual(['DORMANT']);
  });

  // @spec IAM-USER-003
  it('creates two users with the same name and different emails: a name need not be unique', async () => {
    const server = await startIamServer();
    const first = await server.client.create('users', { ...NEW_USER, name: '  Test Shared Name  ', email: 'shared.one@test.local' });
    const second = await server.client.create('users', { ...NEW_USER, name: 'Test Shared Name', email: 'shared.two@test.local' });

    const a = expectActionEnvelope(first, { status: 201 }).data;
    const b = expectActionEnvelope(second, { status: 201 }).data;
    expect(a.id).not.toBe(b.id);
    const named = server.repo.list('users', {}).filter((u) => u.name === 'Test Shared Name');
    expect(named.map((u) => u.email).sort()).toEqual(['shared.one@test.local', 'shared.two@test.local']);
  });

  // @spec IAM-USER-006, IAM-USER-005
  it('answers 409 DUPLICATE_KEY for an email already held in another case, when that is the only failure', async () => {
    const server = await startIamServer();
    const revBefore = server.repo.storeRev();
    const res = await server.client.create('users', { ...NEW_USER, email: 'QA.Lead@Test.Local' });
    expectErrorEnvelope(res, { status: 409, code: 'DUPLICATE_KEY', fields: ['email'], details: { collection: 'users' } });
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(usersWithEmail(server, 'qa.lead@test.local')).toHaveLength(1);
  });

  // @spec IAM-USER-006
  it('answers 422 listing email and programCodes, with the duplicate details block, when another business rule also fails', async () => {
    const server = await startIamServer();
    const revBefore = server.repo.storeRev();
    const res = await server.client.create('users', { ...NEW_USER, email: 'qa.lead@test.local', programCodes: ['NOPE'] });
    expectErrorEnvelope(res, {
      status: 422,
      code: 'VALIDATION_FAILED',
      fields: ['email', 'programCodes'],
      details: { collection: 'users' },
    });
    expect(server.repo.storeRev()).toBe(revBefore);
  });

  // @spec IAM-USER-006
  it('answers 422 at name, before uniqueness is checked, for a blank name with a taken email', async () => {
    // The name rule is part of the request schema (Check order step 7), which
    // ends the request before business validation (step 13) runs.
    const server = await startIamServer();
    const res = await server.client.create('users', { ...NEW_USER, name: '   ', email: 'qa.lead@test.local' });
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['name'] });
  });
});
