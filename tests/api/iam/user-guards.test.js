// @vitest-environment node
// HTTP tests for the refusals of IAM's user actions (sub-slice 10b, area B4):
// the users.manage permission after visibility and baseVersion, the
// required and current baseVersion on every action on a user, the
// self-change rule, reactivation of a user who is not inactive, and email
// uniqueness on update.
//
// Expected behavior comes from docs/intent/identity-access/identity-access-design.md:
//   - User Records and Lifecycle > Actions: every endpoint requires
//     `users.manage`; every action on a user requires `baseVersion`,
//     including those that change only the credentials file, with
//     `409 STALE_VERSION` when outdated; Reactivate needs an inactive user
//     (`409 INVALID_TRANSITION`);
//   - Self-protection and the last Administrator: an Administrator cannot
//     change their own role or deactivate themselves
//     (`422 SELF_CHANGE_NOT_ALLOWED` with `details.action`);
//   - User record: email uniqueness is checked last in DATA's
//     business-validation sub-order (`409 DUPLICATE_KEY` with
//     `details.collection: "users"` and `fields.email` alone, otherwise
//     `422 VALIDATION_FAILED` listing every failing path);
//   - Authorization (IAM-APPLY-006, IAM-APPLY-007) and DATA's Check order:
//     visibility (`404 NOT_FOUND`), then `baseVersion` (`409 STALE_VERSION`),
//     then permission (`403 FORBIDDEN` with `details.action`
//     `<collection>.<actionName>`, MDATA's query convention for queries).
//
// Every refused request changes nothing: the store revision, the user
// record and credentials.json stay as they were.
//
// The last-Administrator guard (IAM-GUARD-003, 004, 006) cannot be reached
// by sequential API calls while self-change is refused (G234); it is proven
// in tests/server/iam/last-administrator-guard.test.js.
//
// The server is startUserAdminServer (tests/helpers/server/user-admin-server.js,
// area B2). Request bodies follow the plan notes of areas B2, B4 and B6.
//
// Final location: tests/api/iam/user-guards.test.js (Vitest project "api").
// Test data only: every name, email and token below is fictional.

import { afterEach, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { IAM_TEST_ACCOUNTS } from '../../helpers/server/iam-test-server.js';
import { testUlid } from '../../helpers/server/seeded-random.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';
import { startUserAdminServer } from '../../helpers/server/user-admin-server.js';

const A = IAM_TEST_ACCOUNTS;
const LONG = 120_000;
const UNKNOWN_USER_ID = `USR-${testUlid(199, Date.parse('2026-01-03T00:00:00.000Z'))}`;

/** A second usable Administrator, so self-change refusals are not confused with the last-Administrator guard. */
const ADMIN2 = Object.freeze({
  key: 'admin2',
  id: `USR-${testUlid(101, Date.parse('2026-01-03T00:00:00.000Z'))}`,
  name: 'Test Second Administrator',
  email: 'admin2@test.local',
  role: 'administrator',
  programCodes: Object.freeze([]),
  status: 'active',
  hasPassword: true,
});

const CSV_BASE64 = Buffer.from('name,email,role,programCodes\nTest Imported Coach,imported.coach@test.local,ops_personnel,HAVEN\n', 'utf8').toString('base64');

afterEach(async () => {
  await closeAllTestServers();
});

function versionOf(server, userId) {
  return server.user(userId).version;
}

/** The credential parts an action may change (sign-in metadata is written outside the action protocol). */
async function credentialParts(server) {
  const { credentials, identities, tokens } = await server.readCredentials();
  return { credentials, identities, tokens };
}

/** What a refused request must leave untouched. */
async function snapshot(server) {
  return { rev: server.repo.storeRev(), users: structuredClone(server.repo.list('users', {})), credentials: await credentialParts(server) };
}

async function expectUnchanged(server, before) {
  expect(server.repo.storeRev()).toBe(before.rev);
  expect(server.repo.list('users', {})).toEqual(before.users);
  expect(await credentialParts(server)).toEqual(before.credentials);
}

/** The record actions on a user, with a schema-valid body apart from baseVersion. */
const RECORD_ACTIONS = Object.freeze([
  Object.freeze({ name: 'update', target: 'qaLead', body: { name: 'Test Changed Name' } }),
  Object.freeze({ name: 'deactivate', target: 'qaLead', body: { reason: 'Fictional reason.', confirmedOpenWorkIds: [] } }),
  Object.freeze({ name: 'reactivate', target: 'inactive', body: {} }),
  Object.freeze({ name: 'revokeSessions', target: 'qaLead', body: {} }),
  Object.freeze({ name: 'issueSetupLink', target: 'qaLead', body: { purpose: 'reset' } }),
]);

describe('users.manage', () => {
  // @spec IAM-ADMIN-001
  it.each(RECORD_ACTIONS.map((a) => [a.name, a]))('refuses %s by a QAS with 403 FORBIDDEN naming users.<action>, after visibility and baseVersion', async (_name, action) => {
    const server = await startUserAdminServer({ signIn: ['admin', 'qas'] });
    const qas = await server.as('qas');
    const targetId = A[action.target].id;
    const before = await snapshot(server);

    // Visibility first: an unknown user is 404 whatever the baseVersion.
    expectErrorEnvelope(await qas.action('users', UNKNOWN_USER_ID, action.name, { baseVersion: 1, ...action.body }), { status: 404, code: 'NOT_FOUND' });
    // baseVersion before permission: a stale version is 409, not 403.
    expectErrorEnvelope(await qas.action('users', targetId, action.name, { baseVersion: versionOf(server, targetId) + 5, ...action.body }), { status: 409, code: 'STALE_VERSION' });
    // Then permission.
    const res = await qas.action('users', targetId, action.name, { baseVersion: versionOf(server, targetId), ...action.body });
    expectErrorEnvelope(res, { status: 403, code: 'FORBIDDEN', details: { action: `users.${action.name}` } });

    await expectUnchanged(server, before);
  }, LONG);

  // @spec IAM-ADMIN-001
  it.each(['qaLead', 'opsPersonnel', 'opsLead', 'director'])('refuses update by the %s role with 403 FORBIDDEN', async (key) => {
    const server = await startUserAdminServer({ signIn: ['admin', key] });
    const client = await server.as(key);
    const before = await snapshot(server);
    const res = await client.action('users', A.qas.id, 'update', { baseVersion: versionOf(server, A.qas.id), name: 'Test Changed Name' });
    expectErrorEnvelope(res, { status: 403, code: 'FORBIDDEN', details: { action: 'users.update' } });
    await expectUnchanged(server, before);
  }, LONG);

  // @spec IAM-ADMIN-001
  it('refuses issueSetupLinks, accessChangePreview, importPreview and importCommit by a QAS with 403 FORBIDDEN', async () => {
    const server = await startUserAdminServer({ signIn: ['admin', 'qas'] });
    const qas = await server.as('qas');
    const before = await snapshot(server);

    const links = await qas.bulk('users', 'issueSetupLinks', { items: [{ userId: A.unset.id, baseVersion: versionOf(server, A.unset.id) }] });
    expectErrorEnvelope(links, { status: 403, code: 'FORBIDDEN', details: { action: 'users.issueSetupLinks' } });

    const preview = await qas.query('users', 'accessChangePreview', { userId: A.qaLead.id, role: 'qa_lead', programCodes: [], status: 'active' });
    expectErrorEnvelope(preview, { status: 403, code: 'FORBIDDEN', details: { action: 'users.accessChangePreview' } });

    const importPreview = await qas.query('users', 'importPreview', { fileName: 'users.csv', contentBase64: CSV_BASE64 });
    expectErrorEnvelope(importPreview, { status: 403, code: 'FORBIDDEN', details: { action: 'users.importPreview' } });

    const importCommit = await qas.bulk('users', 'importCommit', { fileName: 'users.csv', contentBase64: CSV_BASE64, previewToken: 'fictional-preview-token' });
    expectErrorEnvelope(importCommit, { status: 403, code: 'FORBIDDEN', details: { action: 'users.importCommit' } });

    await expectUnchanged(server, before);
  }, LONG);
});

describe('baseVersion on every action on a user', () => {
  // @spec IAM-ADMIN-003
  it.each(RECORD_ACTIONS.map((a) => [a.name, a]))('refuses %s without baseVersion with 422 at baseVersion and changes nothing', async (_name, action) => {
    const server = await startUserAdminServer();
    const before = await snapshot(server);
    const res = await server.client.action('users', A[action.target].id, action.name, { ...action.body });
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['baseVersion'] });
    await expectUnchanged(server, before);
  }, LONG);

  // @spec IAM-ADMIN-004
  it.each(RECORD_ACTIONS.map((a) => [a.name, a]))('refuses %s with an outdated baseVersion with 409 STALE_VERSION and changes nothing', async (_name, action) => {
    const server = await startUserAdminServer();
    const targetId = A[action.target].id;
    // Make the Administrator's copy outdated with a real change.
    const current = versionOf(server, targetId);
    expectActionEnvelope(await server.client.action('users', targetId, 'update', { baseVersion: current, name: 'Test Name Changed Elsewhere' }));
    const before = await snapshot(server);

    const res = await server.client.action('users', targetId, action.name, { baseVersion: current, ...action.body });
    const error = expectErrorEnvelope(res, { status: 409, code: 'STALE_VERSION' });
    expect(error.details.latest).toMatchObject({ id: targetId, version: current + 1, name: 'Test Name Changed Elsewhere' });
    await expectUnchanged(server, before);
  }, LONG);
});

describe('self-change', () => {
  // @spec IAM-ADMIN-013
  it('refuses an Administrator deactivating their own record with 422 SELF_CHANGE_NOT_ALLOWED and details.action', async () => {
    const server = await startUserAdminServer({ accounts: [...Object.values(A), ADMIN2] });
    const before = await snapshot(server);
    const res = await server.client.action('users', A.admin.id, 'deactivate', { baseVersion: versionOf(server, A.admin.id), confirmedOpenWorkIds: [] });
    const error = expectErrorEnvelope(res, { status: 422, code: 'SELF_CHANGE_NOT_ALLOWED' });
    expect(error.details.action).toMatch(/deactivate$/);
    await expectUnchanged(server, before);
  }, LONG);

  // @spec IAM-ADMIN-014
  it('refuses an Administrator changing their own role with 422 SELF_CHANGE_NOT_ALLOWED and details.action', async () => {
    const server = await startUserAdminServer({ accounts: [...Object.values(A), ADMIN2] });
    const before = await snapshot(server);
    const res = await server.client.action('users', A.admin.id, 'update', {
      baseVersion: versionOf(server, A.admin.id),
      role: 'qa_lead',
      programCodes: ['HAVEN'],
      confirmedOpenWorkIds: [],
    });
    const error = expectErrorEnvelope(res, { status: 422, code: 'SELF_CHANGE_NOT_ALLOWED' });
    expect(error.details.action).toMatch(/update$/);
    await expectUnchanged(server, before);
  }, LONG);

  // @spec IAM-ADMIN-014
  it('lets an Administrator change their own name, which is not a role change', async () => {
    const server = await startUserAdminServer();
    const res = await server.client.action('users', A.admin.id, 'update', { baseVersion: versionOf(server, A.admin.id), name: 'Test Renamed Administrator' });
    expectActionEnvelope(res, { primary: { id: A.admin.id } });
    expect(server.user(A.admin.id)).toMatchObject({ name: 'Test Renamed Administrator', role: 'administrator', status: 'active' });
  }, LONG);
});

describe('reactivate', () => {
  // @spec IAM-ADMIN-016
  it('refuses to reactivate an active user with 409 INVALID_TRANSITION and changes nothing', async () => {
    const server = await startUserAdminServer();
    const before = await snapshot(server);
    const res = await server.client.action('users', A.qas.id, 'reactivate', { baseVersion: versionOf(server, A.qas.id) });
    expectErrorEnvelope(res, { status: 409, code: 'INVALID_TRANSITION' });
    await expectUnchanged(server, before);
  }, LONG);
});

describe('email uniqueness on update', () => {
  // @spec IAM-USER-016
  it('answers 409 DUPLICATE_KEY with details.collection users at email when an email held by another user is the only failure', async () => {
    const server = await startUserAdminServer();
    const before = await snapshot(server);
    const res = await server.client.action('users', A.qas.id, 'update', { baseVersion: versionOf(server, A.qas.id), email: 'QA.Lead@Test.Local' });
    expectErrorEnvelope(res, { status: 409, code: 'DUPLICATE_KEY', fields: ['email'], details: { collection: 'users' } });
    await expectUnchanged(server, before);
  }, LONG);

  // @spec IAM-USER-016
  it('answers 422 VALIDATION_FAILED listing email and programCodes, with the duplicate details block, when another business rule also fails', async () => {
    const server = await startUserAdminServer();
    const before = await snapshot(server);
    const res = await server.client.action('users', A.qas.id, 'update', {
      baseVersion: versionOf(server, A.qas.id),
      email: 'qa.lead@test.local',
      programCodes: ['HAVEN', 'NOPE'],
      confirmedOpenWorkIds: [],
    });
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['email', 'programCodes'], details: { collection: 'users' } });
    await expectUnchanged(server, before);
  }, LONG);

  // @spec IAM-USER-016
  it('accepts the user keeping their own email in another case', async () => {
    const server = await startUserAdminServer();
    const res = await server.client.action('users', A.qas.id, 'update', { baseVersion: versionOf(server, A.qas.id), email: 'QAS@Test.Local', name: 'Test Same Email QAS' });
    expectActionEnvelope(res);
    expect(server.user(A.qas.id)).toMatchObject({ email: 'qas@test.local', name: 'Test Same Email QAS' });
  }, LONG);
});
