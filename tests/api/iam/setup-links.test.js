// @vitest-environment node
// HTTP tests for issuing setup, reset and link tokens (sub-slice 10b, area
// B2; identity-access design: Setup, reset and link tokens, User Records and
// Lifecycle > Actions "Issue setup, reset or link token", Credentials Store
// "Tokens"; decisions-10 G232 for the response and the replay).
//
// Expected behavior:
//   - POST /api/users/:id/actions/issueSetupLink { baseVersion, purpose }
//     answers 200 with `data` = { user, link, expiresAtIso } (G232): `user`
//     the Administrator's projection with credentialState.pendingLink set in
//     the same commit, `link` = `{GL_PUBLIC_ORIGIN}/#/set-password?token=...`
//     (default origin http://localhost:5174), shown in that response only;
//   - a replay with the same Idempotency-Key answers the user projection with
//     meta.idempotentReplay true and no link (G232; IAM-TOKEN-033,
//     DATA-IDEM-021);
//   - issue preconditions: inactive user 409 INVALID_TRANSITION; `setup` for
//     a user with a password, `reset` for one without, and `link` with no
//     redirect provider are 422 VALIDATION_FAILED at fields.purpose;
//   - `user.setup_link_issued` with details.purpose; a new token revokes the
//     earlier unused ones; deactivation revokes all of them;
//   - POST /api/users/actions/issueSetupLinks { items: [{ userId, baseVersion }] }
//     runs each item in DATA's per-item mode as purpose `setup` and returns
//     each applied item's link once in its result;
//   - the raw token is never in a later read, details.latest, the audit log,
//     data.json or credentials.json (which holds only its hash);
//   - no request lets an Administrator type, set or view another user's
//     password.
//
// G232: the replay tests cite IAM-TOKEN-033 and DATA-IDEM-021. An applied
// bulk item carries `link` and `expiresAtIso` beside `record` (IAM design,
// Setup, reset and link tokens: Response and replay); itemLink() below reads
// the item's own `link` and, as a fallback, its `data`.
//
// The server is startUserAdminServer (tests/helpers/server/user-admin-server.js)
// with the Administrator signed in. Final location:
// tests/api/iam/setup-links.test.js (Vitest project "api").
// Test data only: every name, email and token below is fictional.

import { afterEach, describe, expect, it } from 'vitest';

import { hashToken } from '../../../server/iam/credential-writer.js';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { IAM_TEST_ACCOUNTS } from '../../helpers/server/iam-test-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';
import { startUserAdminServer, tokenFromLink } from '../../helpers/server/user-admin-server.js';

const A = IAM_TEST_ACCOUNTS;
const LONG = 120_000;
const DEFAULT_ORIGIN = 'http://localhost:5174';
const LINK_RE = /^http:\/\/localhost:5174\/#\/set-password\?token=[A-Za-z0-9_-]{43}$/;
const ALREADY_HAS_PASSWORD = 'This user already has a password. Issue a reset link instead.';

afterEach(async () => {
  await closeAllTestServers();
});

/** The user's committed version, read through the API as the Administrator. */
async function versionOf(server, userId) {
  const res = await server.client.get(`/api/users/${userId}`);
  expect(res.status).toBe(200);
  return res.body.data.version;
}

async function issueLink(server, userId, purpose, opts) {
  const baseVersion = await versionOf(server, userId);
  return server.client.action('users', userId, 'issueSetupLink', { baseVersion, purpose }, opts);
}

/** The link of an applied issueSetupLinks item (see the header). */
function itemLink(item) {
  return item.link ?? item.data?.link;
}

/** Every key path of a JSON value whose key names a password, hash or token secret. */
function secretKeys(value, path = '') {
  if (Array.isArray(value)) return value.flatMap((v, i) => secretKeys(v, `${path}[${i}]`));
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, v]) => {
    const here = path ? `${path}.${key}` : key;
    const own = /^(password|passwordHash|newPassword|token|tokenHash|subject)$/i.test(key) ? [here] : [];
    return [...own, ...secretKeys(v, here)];
  });
}

describe('issueSetupLink', () => {
  // @spec IAM-TOKEN-002, IAM-TOKEN-009, IAM-CONFIG-017, IAM-TOKEN-015
  it('answers { user, link, expiresAtIso } with the link on the default public origin and pendingLink set in the same commit', async () => {
    const server = await startUserAdminServer();
    const before = server.user(A.unset.id);
    const res = await issueLink(server, A.unset.id, 'setup');
    const body = expectActionEnvelope(res, { status: 200, changed: [{ collection: 'users', id: A.unset.id, version: before.version + 1 }] });

    expect(Object.keys(body.data).sort()).toEqual(['expiresAtIso', 'link', 'user']);
    expect(body.data.link).toMatch(LINK_RE);
    expect(body.data.link.startsWith(`${DEFAULT_ORIGIN}/#/set-password?token=`)).toBe(true);
    const token = tokenFromLink(body.data.link);
    expect(Buffer.from(token, 'base64url')).toHaveLength(32);

    expect(body.data.user).toMatchObject({
      id: A.unset.id,
      version: before.version + 1,
      credentialState: { hasPassword: false, linkedProviders: [], pendingLink: { purpose: 'setup', expiresAtIso: body.data.expiresAtIso } },
      signInStatus: 'Setup link issued',
    });
    expect(server.user(A.unset.id).credentialState.pendingLink).toEqual({ purpose: 'setup', expiresAtIso: body.data.expiresAtIso });
    expect(Date.parse(body.data.expiresAtIso) - server.clock.nowMs()).toBe(72 * 60 * 60 * 1000);
  }, LONG);

  // @spec IAM-CONFIG-017, IAM-TOKEN-009
  it('builds the link on GL_PUBLIC_ORIGIN when it is set, with the token in the URL fragment', async () => {
    const server = await startUserAdminServer({ env: { GL_PUBLIC_ORIGIN: 'http://groundline.test:8443' } });
    const res = await issueLink(server, A.unset.id, 'setup');
    expect(res.status).toBe(200);
    const url = new URL(res.body.data.link);
    expect(url.origin).toBe('http://groundline.test:8443');
    expect(url.pathname).toBe('/');
    expect(url.search).toBe('');
    expect(url.hash).toMatch(/^#\/set-password\?token=[A-Za-z0-9_-]{43}$/);
  }, LONG);

  // @spec IAM-TOKEN-002, IAM-CRED-017, IAM-TOKEN-033, DATA-IDEM-021
  it('returns the link in that response only: a later read and a replay with the same Idempotency-Key carry no link (G232)', async () => {
    const server = await startUserAdminServer();
    const baseVersion = await versionOf(server, A.unset.id);
    // DATA-CHECK-006: an Idempotency-Key is a UUID.
    const idempotencyKey = '2f6b9c14-7a3e-4d51-9b8c-0e1f2a3b4c01';
    const first = await server.client.action('users', A.unset.id, 'issueSetupLink', { baseVersion, purpose: 'setup' }, { idempotencyKey });
    expect(first.status).toBe(200);
    const token = tokenFromLink(first.body.data.link);

    const replay = await server.client.action('users', A.unset.id, 'issueSetupLink', { baseVersion, purpose: 'setup' }, { idempotencyKey });
    const body = expectActionEnvelope(replay, { status: 200, replay: true });
    expect(body.data).toMatchObject({ id: A.unset.id, credentialState: { pendingLink: { purpose: 'setup', expiresAtIso: first.body.data.expiresAtIso } } });
    expect(body.data).not.toHaveProperty('link');
    expect(replay.text).not.toContain(token);
    expect(replay.text).not.toContain('set-password');
    // The replay issued no second token.
    expect((await server.readCredentials()).tokens.filter((t) => t.userId === A.unset.id)).toHaveLength(1);

    const read = await server.client.get(`/api/users/${A.unset.id}`);
    expect(read.status).toBe(200);
    expect(read.text).not.toContain(token);
    expect(read.text).not.toContain('set-password');
  }, LONG);

  // @spec IAM-TOKEN-014
  it('writes user.setup_link_issued with details.purpose and no token', async () => {
    const server = await startUserAdminServer();
    const res = await issueLink(server, A.qas.id, 'reset');
    expect(res.status).toBe(200);
    const token = tokenFromLink(res.body.data.link);
    const events = server.auditEventsFor(A.qas.id).filter((e) => e.action === 'user.setup_link_issued');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ entityType: 'user', entityId: A.qas.id, actorUserId: A.admin.id });
    expect(events[0].details).toMatchObject({ purpose: 'reset' });
    expect(res.body.meta.auditEventIds).toContain(events[0].id);
    expect(JSON.stringify(events[0])).not.toContain(token);
  }, LONG);

  // @spec IAM-TOKEN-010
  it('answers 409 INVALID_TRANSITION for an inactive user and issues nothing', async () => {
    const server = await startUserAdminServer();
    const before = await server.readCredentialsText();
    const res = await issueLink(server, A.inactive.id, 'reset');
    expectErrorEnvelope(res, { status: 409, code: 'INVALID_TRANSITION' });
    expect(await server.readCredentialsText()).toBe(before);
    expect(server.auditEventsFor(A.inactive.id).filter((e) => e.action === 'user.setup_link_issued')).toEqual([]);
  }, LONG);

  // @spec IAM-TOKEN-011
  it('answers 422 VALIDATION_FAILED at fields.purpose for purpose setup on a user who has a password', async () => {
    const server = await startUserAdminServer();
    const res = await issueLink(server, A.qas.id, 'setup');
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: { purpose: ALREADY_HAS_PASSWORD } });
    expect((await server.readCredentials()).tokens).toEqual([]);
  }, LONG);

  // @spec IAM-TOKEN-012
  it('answers 422 VALIDATION_FAILED at fields.purpose for purpose reset on a user who has no password', async () => {
    const server = await startUserAdminServer();
    const res = await issueLink(server, A.unset.id, 'reset');
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['purpose'] });
    expect((await server.readCredentials()).tokens).toEqual([]);
  }, LONG);

  // @spec IAM-TOKEN-013
  it('answers 422 VALIDATION_FAILED at fields.purpose for purpose link while no redirect provider is enabled', async () => {
    const server = await startUserAdminServer();
    for (const key of ['unset', 'qas']) {
      const res = await issueLink(server, A[key].id, 'link');
      expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['purpose'] });
    }
    expect((await server.readCredentials()).tokens).toEqual([]);
  }, LONG);

  // @spec IAM-TOKEN-007
  it('revokes the earlier unused link when a new one is issued: the first token is no longer valid, the second is', async () => {
    const server = await startUserAdminServer();
    const first = tokenFromLink((await issueLink(server, A.unset.id, 'setup')).body.data.link);
    server.clock.advance(60_000);
    const second = tokenFromLink((await issueLink(server, A.unset.id, 'setup')).body.data.link);

    const anon = server.anonymous();
    expectErrorEnvelope(await anon.raw('POST', '/api/auth/password/inspect', { body: { token: first } }), { status: 422, code: 'INVALID_TOKEN' });
    expect((await anon.raw('POST', '/api/auth/password/inspect', { body: { token: second } })).status).toBe(200);
    const tokens = (await server.readCredentials()).tokens;
    expect(tokens.find((t) => t.tokenHash === hashToken(first)).revokedAtIso).toBe(server.clock.nowIso());
    expect(tokens.find((t) => t.tokenHash === hashToken(second)).revokedAtIso).toBeNull();
  }, LONG);

  // @spec IAM-TOKEN-008
  it('revokes every unused token of a user when the user is deactivated', async () => {
    const server = await startUserAdminServer();
    const token = tokenFromLink((await issueLink(server, A.qas.id, 'reset')).body.data.link);
    const baseVersion = await versionOf(server, A.qas.id);
    const deactivated = await server.client.action('users', A.qas.id, 'deactivate', { baseVersion, reason: 'Left the team.', confirmedOpenWorkIds: [] });
    expect(deactivated.status).toBe(200);

    const entry = (await server.readCredentials()).tokens.find((t) => t.tokenHash === hashToken(token));
    expect(entry.revokedAtIso).toBe(server.clock.nowIso());
    expect(entry.usedAtIso).toBeNull();
    expect(server.user(A.qas.id).credentialState.pendingLink).toBeNull();
    // The revoked link no longer opens the set-password page.
    expectErrorEnvelope(await server.anonymous().raw('POST', '/api/auth/password/inspect', { body: { token } }), { status: 422, code: 'INVALID_TOKEN' });
  }, LONG);
});

describe('issueSetupLinks', () => {
  // @spec IAM-TOKEN-017, IAM-TOKEN-033, DATA-IDEM-021
  it('runs each item as an issueSetupLink with purpose setup in per-item mode and returns each applied item link once', async () => {
    const server = await startUserAdminServer();
    const created = await server.client.create('users', { name: 'Test New Coach', email: 'new.coach@test.local', role: 'ops_personnel', programCodes: ['HAVEN'] });
    expect(created.status).toBe(201);
    const newUser = created.body.data;

    const items = [
      { userId: A.unset.id, baseVersion: await versionOf(server, A.unset.id) },
      { userId: A.qas.id, baseVersion: await versionOf(server, A.qas.id) },
      { userId: A.inactive.id, baseVersion: await versionOf(server, A.inactive.id) },
      { userId: newUser.id, baseVersion: newUser.version },
    ];
    const idempotencyKey = '2f6b9c14-7a3e-4d51-9b8c-0e1f2a3b4c02';
    const res = await server.client.bulk('users', 'issueSetupLinks', { items }, { idempotencyKey });
    expect(res.status).toBe(200);
    const results = res.body.data.results;
    expect(results.map((r) => [r.id, r.outcome])).toEqual([
      [A.unset.id, 'applied'],
      [A.qas.id, 'failed'],
      [A.inactive.id, 'failed'],
      [newUser.id, 'applied'],
    ]);
    expect(results[1].error).toMatchObject({ code: 'VALIDATION_FAILED', fields: { purpose: ALREADY_HAS_PASSWORD } });
    expect(results[2].error).toMatchObject({ code: 'INVALID_TRANSITION' });

    const links = [itemLink(results[0]), itemLink(results[3])];
    for (const link of links) expect(link).toMatch(LINK_RE);
    expect(itemLink(results[1])).toBeUndefined();
    expect(itemLink(results[2])).toBeUndefined();

    const anon = server.anonymous();
    for (const [link, account] of [[links[0], A.unset], [links[1], newUser]]) {
      const inspect = await anon.raw('POST', '/api/auth/password/inspect', { body: { token: tokenFromLink(link) } });
      expect(inspect.status).toBe(200);
      expect(inspect.body.data).toMatchObject({ name: account.name, purpose: 'setup' });
    }
    for (const id of [A.unset.id, newUser.id]) {
      const events = server.auditEventsFor(id).filter((e) => e.action === 'user.setup_link_issued');
      expect(events).toHaveLength(1);
      expect(events[0].details).toMatchObject({ purpose: 'setup' });
      expect(server.user(id).credentialState.pendingLink).toMatchObject({ purpose: 'setup' });
    }

    // The replay returns each item without its link (IAM-TOKEN-033, DATA-IDEM-021).
    const replay = await server.client.bulk('users', 'issueSetupLinks', { items }, { idempotencyKey });
    expect(replay.status).toBe(200);
    expect(replay.body.meta.idempotentReplay).toBe(true);
    for (const link of links) expect(replay.text).not.toContain(tokenFromLink(link));
    expect(replay.text).not.toContain('set-password');
  }, LONG);
});

describe('the raw token leaves the server once', () => {
  // @spec IAM-CRED-017, IAM-TOKEN-004
  it('keeps the raw token out of later reads, details.latest, the audit log, data.json and credentials.json, which holds only its hash', async () => {
    const server = await startUserAdminServer();
    const baseVersion = await versionOf(server, A.unset.id);
    const res = await server.client.action('users', A.unset.id, 'issueSetupLink', { baseVersion, purpose: 'setup' });
    expect(res.status).toBe(200);
    const token = tokenFromLink(res.body.data.link);

    const one = await server.client.get(`/api/users/${A.unset.id}`);
    const list = await server.client.get('/api/users');
    const stale = await server.client.action('users', A.unset.id, 'issueSetupLink', { baseVersion, purpose: 'setup' });
    const error = expectErrorEnvelope(stale, { status: 409, code: 'STALE_VERSION' });
    expect(error.details.latest).toMatchObject({ id: A.unset.id, credentialState: { pendingLink: { purpose: 'setup' } } });

    for (const [label, text] of [
      ['GET /api/users/:id', one.text],
      ['GET /api/users', list.text],
      ['409 details.latest', stale.text],
      ['audit log', JSON.stringify(server.auditEvents())],
      ['data.json', await server.readDocumentText()],
      ['credentials.json', await server.readCredentialsText()],
    ]) {
      expect(text, label).not.toContain(token);
    }
    const tokens = (await server.readCredentials()).tokens;
    expect(tokens).toHaveLength(1);
    expect(tokens[0].tokenHash).toBe(hashToken(token));
  }, LONG);
});

describe('no Administrator path to another user password', () => {
  // @spec IAM-TOKEN-001
  it('refuses every attempt to set a password for another user and never shows one, leaving credentials.json unchanged', async () => {
    const server = await startUserAdminServer();
    const before = await server.readCredentialsText();
    const qasVersion = await versionOf(server, A.qas.id);
    const password = 'Admin-Typed-Passphrase-2026';

    const createWithPassword = await server.client.create('users', { name: 'Test Typed', email: 'typed@test.local', role: 'qas', programCodes: ['HAVEN'], password });
    expectErrorEnvelope(createWithPassword, { status: 422, code: 'VALIDATION_FAILED' });
    expect(Object.keys(createWithPassword.body.error.fields)).toContain('password');

    const linkWithPassword = await server.client.action('users', A.unset.id, 'issueSetupLink', { baseVersion: await versionOf(server, A.unset.id), purpose: 'setup', password });
    expectErrorEnvelope(linkWithPassword, { status: 422, code: 'VALIDATION_FAILED' });
    expect(Object.keys(linkWithPassword.body.error.fields)).toContain('password');

    const updateWithPassword = await server.client.action('users', A.qas.id, 'update', { baseVersion: qasVersion, password });
    expect(updateWithPassword.status).toBeGreaterThanOrEqual(400);

    for (const name of ['setPassword', 'resetPassword', 'changePassword', 'viewPassword']) {
      const res = await server.client.action('users', A.qas.id, name, { baseVersion: qasVersion, password });
      expectErrorEnvelope(res, { status: 404, code: 'NOT_FOUND' });
    }
    // An Administrator's own password change does not take a user ID.
    const foreignChange = await server.client.post('/api/auth/password/change', { userId: A.qas.id, currentPassword: password, newPassword: password });
    expect(foreignChange.status).toBeGreaterThanOrEqual(400);

    expect(await server.readCredentialsText()).toBe(before);

    for (const path of [`/api/users/${A.qas.id}`, '/api/users']) {
      const res = await server.client.get(path);
      expect(res.status).toBe(200);
      expect(secretKeys(res.body), path).toEqual([]);
      expect(res.text, path).not.toMatch(/\$2[aby]\$/);
    }
  }, LONG);
});
