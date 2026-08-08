// @vitest-environment node
// HTTP tests for IAM's user actions update, deactivate, reactivate and
// revokeSessions (sub-slice 10b, area B4): field validation as on create,
// kept program codes not rechecked, `user.updated` with field-level
// `changes`, email change without touching credentials, deactivation's
// revocation of sessions and unused tokens, reactivation and the sign-in it
// restores, and sign out everywhere.
//
// Expected behavior comes from docs/intent/identity-access/identity-access-design.md:
//   - User Records and Lifecycle > Actions: Edit (same validation for fields
//     that change; program codes already on the record are not rechecked;
//     audit `user.updated` with field-level `changes`), Deactivate
//     (`status` inactive, `deactivation: { atIso, byUserId, reason }`, all
//     sessions and unused tokens revoked, `sessionEpoch` + 1,
//     `user.deactivated`), Reactivate (`status` active, `deactivation` null,
//     `user.reactivated`; sign-in works again with an existing password, a
//     user without one needs a new setup link), Sign out everywhere (epoch
//     + 1, sessions deleted, `user.sessions_revoked`);
//   - every action carries `baseVersion` and writes its audit event in the
//     same commit; `version` increments only when the user record itself
//     changes, not when only the credentials file changes;
//   - Credentials Store: the credentials entry is keyed by user ID, so an
//     email change leaves it unchanged (IAM-LOGIN-024);
//   - Audit Event Store (data-platform design): `changes` is
//     `[{ field, from, to }]` on the event.
//
// Request bodies (src/domain/schemas/user.js, userUpdateSchema and
// userDeactivateSchema, plan notes for area B4): update
// `{ baseVersion, name?, email?, role?, programCodes?, confirmedOpenWorkIds? }`,
// deactivate `{ baseVersion, reason?, confirmedOpenWorkIds }`, reactivate and
// revokeSessions `{ baseVersion }`. The prepared store holds master data and
// no evaluations or SLA attempts, so no access change below has open work
// and `confirmedOpenWorkIds` is `[]` (the access-change rules are area B5).
//
// IAM-ADMIN-018's linked-identity branch cannot occur while redirect
// providers are deferred; the password branch and the no-credential branch
// are exercised here.
//
// The server is startUserAdminServer (tests/helpers/server/user-admin-server.js,
// area B2): the real IAM, MDATA, SLA and EVAL components, a manual clock at
// USER_ADMIN_START_ISO and the IAM test accounts.
//
// Final location: tests/api/iam/user-actions.test.js (Vitest project "api").
// Test data only: every name, email, password and token below is fictional.

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { IAM_TEST_ACCOUNTS, IAM_TEST_PASSWORD } from '../../helpers/server/iam-test-server.js';
import { testUlid } from '../../helpers/server/seeded-random.js';
import { postLogin } from '../../helpers/server/session-client.js';
import { closeAllTestServers, TEST_ORIGIN } from '../../helpers/server/test-server.js';
import { startUserAdminServer, tokenFromLink } from '../../helpers/server/user-admin-server.js';

const A = IAM_TEST_ACCOUNTS;
const LONG = 120_000;
const NEW_PASSWORD = 'Copper-Meadow-Slowly-83';
const RESET_TOKEN = Buffer.alloc(32, 41).toString('base64url');
const SETUP_TOKEN = Buffer.alloc(32, 42).toString('base64url');

/** A QA Lead who still holds RETIRED, a program code no program has any more (IAM-ADMIN-011). */
const LEGACY = Object.freeze({
  key: 'legacy',
  id: `USR-${testUlid(102, Date.parse('2026-01-03T00:00:00.000Z'))}`,
  name: 'Test Legacy QA Lead',
  email: 'legacy.lead@test.local',
  role: 'qa_lead',
  programCodes: Object.freeze(['HAVEN', 'RETIRED']),
  status: 'active',
  hasPassword: true,
});

/** A valid create body, for comparing create and update validation (IAM-ADMIN-010). */
const NEW_USER = Object.freeze({ name: 'Test Compare Coach', email: 'compare.coach@test.local', role: 'ops_personnel', programCodes: ['HAVEN'] });

afterEach(async () => {
  await closeAllTestServers();
});

function versionOf(server, userId) {
  return server.user(userId).version;
}

function update(server, userId, fields, opts) {
  return server.client.action('users', userId, 'update', { baseVersion: versionOf(server, userId), ...fields }, opts);
}

function credentialEntry(credentials, userId) {
  return credentials.credentials.find((entry) => entry.userId === userId);
}

function login(server, email, password = IAM_TEST_PASSWORD) {
  return postLogin(server, { email, password, origin: TEST_ORIGIN });
}

/** The session records in sessions.json that belong to one user. */
async function sessionRecordsOf(server, userId) {
  let parsed;
  try {
    parsed = JSON.parse(await readFile(join(server.dir, 'sessions.json'), 'utf8'));
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
  return Object.values(parsed.sessions ?? {}).filter((record) => record.userId === userId);
}

function publicPost(server, path, body) {
  return server.anonymous().raw('POST', path, { body });
}

describe('POST /api/users/:id/actions/update', () => {
  // @spec IAM-ADMIN-012, IAM-ADMIN-005, IAM-ADMIN-006, IAM-AUDIT-004
  it('changes name and email, bumps version once and writes user.updated with field-level changes in the same commit', async () => {
    const server = await startUserAdminServer();
    const before = server.user(A.qaLead.id);
    const revBefore = server.repo.storeRev();
    const auditBefore = server.auditEvents().length;

    const res = await update(server, A.qaLead.id, { name: 'Test Renamed QA Lead', email: 'Renamed.Lead@Test.Local' });
    const body = expectActionEnvelope(res, { primary: { id: A.qaLead.id, version: before.version + 1 }, changed: [{ collection: 'users', id: A.qaLead.id, version: before.version + 1 }] });
    expect(body.data).toMatchObject({ name: 'Test Renamed QA Lead', email: 'renamed.lead@test.local', role: before.role, programCodes: before.programCodes });

    expect(server.repo.storeRev()).toBe(revBefore + 1);
    expect(body.meta.storeRev).toBe(revBefore + 1);
    const appended = server.auditEvents().slice(auditBefore);
    expect(appended).toHaveLength(1);
    const [event] = appended;
    expect(body.meta.auditEventIds).toEqual([event.id]);
    expect(event).toMatchObject({ action: 'user.updated', entityType: 'user', entityId: A.qaLead.id, actorUserId: A.admin.id, source: 'user' });
    expect([...event.changes].sort((x, y) => x.field.localeCompare(y.field))).toEqual([
      { field: 'email', from: before.email, to: 'renamed.lead@test.local' },
      { field: 'name', from: before.name, to: 'Test Renamed QA Lead' },
    ]);
    expect(server.user(A.qaLead.id)).toMatchObject({ version: before.version + 1, name: 'Test Renamed QA Lead', email: 'renamed.lead@test.local' });
  }, LONG);

  // @spec IAM-ADMIN-012
  it('lists only the fields whose values changed in changes', async () => {
    const server = await startUserAdminServer();
    const before = server.user(A.qas.id);
    const res = await update(server, A.qas.id, { name: 'Test Second Name', email: before.email });
    const body = expectActionEnvelope(res);
    const event = server.auditEvents().find((e) => e.id === body.meta.auditEventIds[0]);
    expect(event.changes).toEqual([{ field: 'name', from: before.name, to: 'Test Second Name' }]);
  }, LONG);

  // @spec IAM-ADMIN-010
  it.each([
    ['a blank name', { name: '   ' }, ['name']],
    ['a name over 100 characters', { name: 'N'.repeat(101) }, ['name']],
    ['a malformed email', { email: 'not-an-email' }, ['email']],
    ['an email over 254 characters', { email: `${'e'.repeat(250)}@test.local` }, ['email']],
    ['an unknown role', { role: 'superuser', programCodes: ['HAVEN'], confirmedOpenWorkIds: [] }, ['role']],
    ['a program code that does not exist', { programCodes: ['HAVEN', 'NOPE'], confirmedOpenWorkIds: [] }, ['programCodes']],
  ])('refuses %s with the same failing path create reports, and changes nothing', async (_label, fields, paths) => {
    const server = await startUserAdminServer();
    const before = server.user(A.qaLead.id);
    const revBefore = server.repo.storeRev();

    const { confirmedOpenWorkIds: _confirmed, ...createFields } = fields;
    const created = await server.client.create('users', { ...NEW_USER, ...createFields });
    const createError = expectErrorEnvelope(created, { status: 422, code: 'VALIDATION_FAILED' });
    expect(Object.keys(createError.fields).sort()).toEqual(paths);

    const res = await update(server, A.qaLead.id, fields);
    const updateError = expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: paths });
    expect(Object.keys(updateError.fields).sort()).toEqual(Object.keys(createError.fields).sort());

    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.user(A.qaLead.id)).toEqual(before);
  }, LONG);

  // @spec IAM-ADMIN-010
  it('refuses program codes on an Administrator, as create does', async () => {
    const server = await startUserAdminServer();
    const created = await server.client.create('users', { ...NEW_USER, role: 'administrator', programCodes: ['HAVEN'] });
    expectErrorEnvelope(created, { status: 422, code: 'VALIDATION_FAILED', fields: ['programCodes'] });

    const res = await update(server, A.admin.id, { programCodes: ['HAVEN'], confirmedOpenWorkIds: [] });
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['programCodes'] });
    expect(server.user(A.admin.id).programCodes).toEqual([]);
  }, LONG);

  // @spec IAM-ADMIN-011
  it('keeps a program code already on the record without rechecking it, and still checks a code being added', async () => {
    const server = await startUserAdminServer({ accounts: [...Object.values(A), LEGACY] });

    const renamed = await update(server, LEGACY.id, { name: 'Test Legacy Lead Renamed' });
    expectActionEnvelope(renamed);
    expect(server.user(LEGACY.id).programCodes).toEqual(['HAVEN', 'RETIRED']);

    const added = await update(server, LEGACY.id, { programCodes: ['HAVEN', 'RETIRED', 'OTHER'], confirmedOpenWorkIds: [] });
    const body = expectActionEnvelope(added);
    expect([...body.data.programCodes].sort()).toEqual(['HAVEN', 'OTHER', 'RETIRED']);

    const before = server.user(LEGACY.id);
    const refused = await update(server, LEGACY.id, { programCodes: ['HAVEN', 'RETIRED', 'OTHER', 'NOPE'], confirmedOpenWorkIds: [] });
    const error = expectErrorEnvelope(refused, { status: 422, code: 'VALIDATION_FAILED', fields: ['programCodes'] });
    expect(error.fields.programCodes).toContain('NOPE');
    expect(error.fields.programCodes).not.toContain('RETIRED');
    expect(server.user(LEGACY.id)).toEqual(before);
  }, LONG);

  // @spec IAM-LOGIN-024, IAM-ADMIN-012
  it('changes an email without touching the credentials entry, so the user signs in with the new email and the same password', async () => {
    const server = await startUserAdminServer();
    const entryBefore = credentialEntry(await server.readCredentials(), A.qas.id);

    const res = await update(server, A.qas.id, { email: 'Moved.Qas@Test.Local' });
    expectActionEnvelope(res);
    expect(server.user(A.qas.id).email).toBe('moved.qas@test.local');
    expect(credentialEntry(await server.readCredentials(), A.qas.id)).toEqual(entryBefore);

    const signedIn = await login(server, 'moved.qas@test.local');
    expect(signedIn.status).toBe(200);
    expect(signedIn.body.data.user.id).toBe(A.qas.id);
    expectErrorEnvelope(await login(server, A.qas.email), { status: 401, code: 'INVALID_CREDENTIALS' });
  }, LONG);
});

describe('POST /api/users/:id/actions/deactivate', () => {
  // @spec IAM-ADMIN-015, IAM-ADMIN-005, IAM-ADMIN-006, IAM-AUDIT-004
  it('sets inactive with deactivation, revokes every session and unused token, bumps the epoch and writes user.deactivated in one commit', async () => {
    const server = await startUserAdminServer({
      tokens: [{ user: 'opsPersonnel', token: RESET_TOKEN, purpose: 'reset' }],
      signIn: ['admin', 'opsPersonnel'],
    });
    const first = (await server.signInAs('opsPersonnel')).client;
    const second = (await server.signInAs('opsPersonnel', { fresh: true })).client;
    expect((await first.get('/api/auth/me')).status).toBe(200);
    expect((await second.get('/api/auth/me')).status).toBe(200);
    expect(await sessionRecordsOf(server, A.opsPersonnel.id)).toHaveLength(2);

    const before = server.user(A.opsPersonnel.id);
    expect(before.credentialState.pendingLink).toMatchObject({ purpose: 'reset' });
    const credentialsBefore = await server.readCredentials();
    const epochBefore = credentialEntry(credentialsBefore, A.opsPersonnel.id).sessionEpoch;
    const revBefore = server.repo.storeRev();
    const auditBefore = server.auditEvents().length;
    const reason = 'Moved to another team.\nKept for the audit trail.';

    const res = await server.client.action('users', A.opsPersonnel.id, 'deactivate', { baseVersion: before.version, reason, confirmedOpenWorkIds: [] });
    const body = expectActionEnvelope(res, { primary: { id: A.opsPersonnel.id, version: before.version + 1 } });
    const nowIso = server.clock.nowIso();
    const deactivation = { atIso: nowIso, byUserId: A.admin.id, reason };
    expect(body.data).toMatchObject({ status: 'inactive', deactivation });
    expect(server.user(A.opsPersonnel.id)).toMatchObject({ status: 'inactive', deactivation, version: before.version + 1 });
    expect(server.user(A.opsPersonnel.id).credentialState.pendingLink).toBeNull();

    // One commit with its audit event.
    expect(server.repo.storeRev()).toBe(revBefore + 1);
    const appended = server.auditEvents().slice(auditBefore);
    expect(appended.map((e) => e.action)).toEqual(['user.deactivated']);
    expect(appended[0]).toMatchObject({ entityType: 'user', entityId: A.opsPersonnel.id, actorUserId: A.admin.id });
    expect(body.meta.auditEventIds).toEqual([appended[0].id]);

    // Credentials: epoch + 1 and the unused token revoked.
    const credentials = await server.readCredentials();
    expect(credentialEntry(credentials, A.opsPersonnel.id).sessionEpoch).toBe(epochBefore + 1);
    const tokens = credentials.tokens.filter((t) => t.userId === A.opsPersonnel.id);
    expect(tokens).toHaveLength(1);
    expect(tokens[0]).toMatchObject({ usedAtIso: null, revokedAtIso: nowIso });

    // Sessions: both are refused and their records are gone.
    expect((await first.get('/api/auth/me')).status).toBe(401);
    expect((await second.get('/api/auth/me')).status).toBe(401);
    await vi.waitFor(async () => expect(await sessionRecordsOf(server, A.opsPersonnel.id)).toEqual([]), { timeout: 5_000 });

    // The deactivated user cannot use the revoked link, and the Administrator's own session is untouched.
    expectErrorEnvelope(await publicPost(server, '/api/auth/password/inspect', { token: RESET_TOKEN }), { status: 422, code: 'INVALID_TOKEN' });
    expect((await server.client.get('/api/auth/me')).status).toBe(200);
  }, LONG);

  // @spec IAM-ADMIN-015
  it('stores a null reason when none is given', async () => {
    const server = await startUserAdminServer();
    const before = server.user(A.director.id);
    const res = await server.client.action('users', A.director.id, 'deactivate', { baseVersion: before.version, confirmedOpenWorkIds: [] });
    const body = expectActionEnvelope(res);
    expect(body.data.deactivation).toEqual({ atIso: server.clock.nowIso(), byUserId: A.admin.id, reason: null });
  }, LONG);
});

describe('POST /api/users/:id/actions/reactivate', () => {
  // @spec IAM-ADMIN-017, IAM-ADMIN-018, IAM-ADMIN-005, IAM-AUDIT-004
  it('sets active with a null deactivation, writes user.reactivated, and the existing password signs in again', async () => {
    const server = await startUserAdminServer();
    expectErrorEnvelope(await login(server, A.inactive.email), { status: 403, code: 'ACCOUNT_INACTIVE' });

    const before = server.user(A.inactive.id);
    const revBefore = server.repo.storeRev();
    const auditBefore = server.auditEvents().length;
    const res = await server.client.action('users', A.inactive.id, 'reactivate', { baseVersion: before.version });
    const body = expectActionEnvelope(res, { primary: { id: A.inactive.id, version: before.version + 1 } });
    expect(body.data).toMatchObject({ status: 'active', deactivation: null });
    expect(server.user(A.inactive.id)).toMatchObject({ status: 'active', deactivation: null });

    expect(server.repo.storeRev()).toBe(revBefore + 1);
    const appended = server.auditEvents().slice(auditBefore);
    expect(appended.map((e) => e.action)).toEqual(['user.reactivated']);
    expect(appended[0]).toMatchObject({ entityType: 'user', entityId: A.inactive.id, actorUserId: A.admin.id });
    expect(body.meta.auditEventIds).toEqual([appended[0].id]);

    const signedIn = await login(server, A.inactive.email);
    expect(signedIn.status).toBe(200);
    expect(signedIn.body.data.user.id).toBe(A.inactive.id);
  }, LONG);

  // @spec IAM-ADMIN-018
  it('refuses sign-in with 401 INVALID_CREDENTIALS for a reactivated user with no password until a new setup link is used', async () => {
    const server = await startUserAdminServer({ tokens: [{ user: 'unset', token: SETUP_TOKEN, purpose: 'setup' }] });

    const deactivated = await server.client.action('users', A.unset.id, 'deactivate', { baseVersion: versionOf(server, A.unset.id), confirmedOpenWorkIds: [] });
    expectActionEnvelope(deactivated);
    const reactivated = await server.client.action('users', A.unset.id, 'reactivate', { baseVersion: versionOf(server, A.unset.id) });
    expectActionEnvelope(reactivated);
    expect(server.user(A.unset.id).status).toBe('active');

    expectErrorEnvelope(await login(server, A.unset.email, NEW_PASSWORD), { status: 401, code: 'INVALID_CREDENTIALS' });
    // The link issued before the deactivation stays revoked after the reactivation.
    expectErrorEnvelope(await publicPost(server, '/api/auth/password/setup', { token: SETUP_TOKEN, password: NEW_PASSWORD }), { status: 422, code: 'INVALID_TOKEN' });
    expectErrorEnvelope(await login(server, A.unset.email, NEW_PASSWORD), { status: 401, code: 'INVALID_CREDENTIALS' });

    const issued = await server.client.action('users', A.unset.id, 'issueSetupLink', { baseVersion: versionOf(server, A.unset.id), purpose: 'setup' });
    const link = expectActionEnvelope(issued).data.link;
    const used = await publicPost(server, '/api/auth/password/setup', { token: tokenFromLink(link), password: NEW_PASSWORD });
    expect(used.status).toBe(200);

    const signedIn = await login(server, A.unset.email, NEW_PASSWORD);
    expect(signedIn.status).toBe(200);
    expect(signedIn.body.data.user.id).toBe(A.unset.id);
  }, LONG);
});

describe('POST /api/users/:id/actions/revokeSessions', () => {
  // @spec IAM-ADMIN-019, IAM-ADMIN-006, IAM-ADMIN-005
  it('bumps the epoch, deletes every session of the user and writes user.sessions_revoked, leaving the record version unchanged', async () => {
    const server = await startUserAdminServer({ signIn: ['admin', 'qas'] });
    const first = (await server.signInAs('qas')).client;
    const second = (await server.signInAs('qas', { fresh: true })).client;
    expect(await sessionRecordsOf(server, A.qas.id)).toHaveLength(2);

    const before = server.user(A.qas.id);
    const epochBefore = credentialEntry(await server.readCredentials(), A.qas.id).sessionEpoch;
    const revBefore = server.repo.storeRev();
    const auditBefore = server.auditEvents().length;

    const res = await server.client.action('users', A.qas.id, 'revokeSessions', { baseVersion: before.version });
    const body = expectActionEnvelope(res, { primary: { id: A.qas.id, version: before.version }, changed: [] });

    // Only the credentials file changed: the user record and its version stay as they were.
    expect(server.user(A.qas.id)).toEqual(before);
    expect(credentialEntry(await server.readCredentials(), A.qas.id).sessionEpoch).toBe(epochBefore + 1);

    // The audit event is the commit.
    expect(server.repo.storeRev()).toBe(revBefore + 1);
    const appended = server.auditEvents().slice(auditBefore);
    expect(appended.map((e) => e.action)).toEqual(['user.sessions_revoked']);
    expect(appended[0]).toMatchObject({ entityType: 'user', entityId: A.qas.id, actorUserId: A.admin.id });
    expect(body.meta.auditEventIds).toEqual([appended[0].id]);

    expect((await first.get('/api/auth/me')).status).toBe(401);
    expect((await second.get('/api/auth/me')).status).toBe(401);
    await vi.waitFor(async () => expect(await sessionRecordsOf(server, A.qas.id)).toEqual([]), { timeout: 5_000 });

    // The user may sign in again with the same password; the Administrator's session is untouched.
    expect((await login(server, A.qas.email)).status).toBe(200);
    expect((await server.client.get('/api/auth/me')).status).toBe(200);
  }, LONG);

  // @spec IAM-ADMIN-006
  it('bumps version on deactivate and reactivate, which change the record, and not on revokeSessions, which changes only credentials', async () => {
    const server = await startUserAdminServer();
    const v0 = versionOf(server, A.director.id);
    expectActionEnvelope(await server.client.action('users', A.director.id, 'revokeSessions', { baseVersion: v0 }));
    expect(versionOf(server, A.director.id)).toBe(v0);
    expectActionEnvelope(await server.client.action('users', A.director.id, 'deactivate', { baseVersion: v0, confirmedOpenWorkIds: [] }));
    expect(versionOf(server, A.director.id)).toBe(v0 + 1);
    expectActionEnvelope(await server.client.action('users', A.director.id, 'reactivate', { baseVersion: v0 + 1 }));
    expect(versionOf(server, A.director.id)).toBe(v0 + 2);
  }, LONG);
});
