// In-process Groundline server with the real IAM component, for the sign-in,
// sign-out and auth-config API tests (sub-slice 2b). It assembles DATA, IAM
// (through createIamComponent({ env, fs }), IAM's test seam), a stub MDATA
// (the `programs` collection and `mdata.programByCode`, which IAM's user rules
// use; MDATA itself arrives in sub-slice 2c) and the stub NOTIF, on a
// temporary store holding fictional users and a credentials.json beside it,
// with the manual clock at START_ISO.
//
// Final location: tests/helpers/server/iam-login-server.js (imports below are
// relative to that location).
//
// Test data only: every name, email and password below is fictional.
// @spec IAM-LOGIN-003, IAM-LOGIN-017

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { hash as bcryptHash } from 'bcryptjs';
import { z } from 'zod';

import { createIamComponent } from '../../../server/components/iam.js';
import { queryAudit } from '../../../server/audit/audit-store.js';

import { sendRequest } from './api-client.js';
import { createStubNotify } from './fixture-component.js';
import { buildDocument } from './record-builders.js';
import { testUlid } from './seeded-random.js';
import { dataComponent, startTestServer, TEST_ORIGIN } from './test-server.js';
import { START_ISO } from './timings.js';

/** The session cookie name on http localhost (identity-access design, Sessions, Configuration). */
export const SESSION_COOKIE_NAME = 'groundline.sid';

/** A 64-character session secret (at least 32 bytes), test only. */
export const TEST_SESSION_SECRET = '4f9c2a7e1b8d3c6f0a5e9b2d7c1f4a8e3b6d0c9f2a5e8b1d4c7f0a3e6b9d2c5f';

/** The password most fictional accounts use. */
export const PASSWORD = 'Harbor-Lantern-Quilt-42';

/** The QAS account's own password, distinct so a credential mix-up is visible. */
export const QAS_PASSWORD = 'Meadow-Copper-Signal-17';

/** A password no account has. */
export const WRONG_PASSWORD = 'Wrong-Pebble-Orchard-93';

const USERS_MS = Date.parse('2026-01-01T00:00:00.000Z');

function userId(n) {
  return `USR-${testUlid(n, USERS_MS)}`;
}

const ADMIN_ID = userId(101);

/**
 * The fictional accounts. `password` null means no password is set
 * (credentials entry with passwordHash null); `cost` is the bcrypt cost of the
 * stored hash (10 for an archived V1.103 hash).
 */
export const LOGIN_USERS = Object.freeze(
  [
    { key: 'admin', id: ADMIN_ID, name: 'Test Administrator', email: 'admin@test.local', role: 'administrator', status: 'active', password: PASSWORD, cost: 12 },
    { key: 'qas', id: userId(102), name: 'Test QAS', email: 'qas@test.local', role: 'qas', status: 'active', password: QAS_PASSWORD, cost: 12 },
    { key: 'inactive', id: userId(103), name: 'Test Inactive QAS', email: 'inactive@test.local', role: 'qas', status: 'inactive', password: PASSWORD, cost: 12 },
    { key: 'noPassword', id: userId(104), name: 'Test New QA Lead', email: 'new.lead@test.local', role: 'qa_lead', status: 'active', password: null, cost: null },
    { key: 'archived', id: userId(105), name: 'Test Archived Ops Lead', email: 'archived@test.local', role: 'ops_lead', status: 'active', password: PASSWORD, cost: 10 },
    { key: 'outsideDomain', id: userId(106), name: 'Test Example Director', email: 'director@example.org', role: 'program_director', status: 'active', password: PASSWORD, cost: 12 },
    { key: 'lookalike', id: userId(107), name: 'Test Lookalike QAS', email: 'lookalike@nottest.local', role: 'qas', status: 'active', password: PASSWORD, cost: 12 },
  ].map((u) => Object.freeze(u)),
);

/** LOGIN_USERS keyed by `key`. */
export const LOGIN_USER = Object.freeze(Object.fromEntries(LOGIN_USERS.map((u) => [u.key, u])));

/** A stored `users` record (IAM's user record with the shared envelope). */
export function buildUserRecord(user) {
  return {
    id: user.id,
    version: 1,
    createdAtIso: START_ISO,
    createdByUserId: null,
    updatedAtIso: START_ISO,
    updatedByUserId: null,
    name: user.name,
    email: user.email,
    role: user.role,
    programCodes: [...(user.programCodes ?? [])],
    status: user.status,
    deactivation: user.status === 'inactive' ? { atIso: START_ISO, byUserId: ADMIN_ID, reason: 'Left the pilot team.' } : null,
    credentialState: { hasPassword: user.password !== null, linkedProviders: [], pendingLink: null },
  };
}

const hashCache = new Map();

/** A bcrypt hash of `password` at `cost`, computed once per process. */
export function hashFor(password, cost) {
  const key = `${cost}:${password}`;
  if (!hashCache.has(key)) hashCache.set(key, bcryptHash(password, cost));
  return hashCache.get(key);
}

/**
 * A credentials.json document for `users`, entries in reverse user order so
 * a lookup by position instead of by user ID would pick the wrong entry.
 */
export async function buildCredentialsFile(users = LOGIN_USERS) {
  const credentials = [];
  for (const user of [...users].reverse()) {
    credentials.push({
      userId: user.id,
      passwordHash: user.password === null ? null : await hashFor(user.password, user.cost),
      passwordSetAtIso: user.password === null ? null : START_ISO,
      sessionEpoch: 1,
    });
  }
  return { schemaVersion: 1, credentials, identities: [], tokens: [], signIns: [] };
}

/**
 * The stub MDATA sibling: the `programs` collection and `mdata.programByCode`;
 * with `careNavigators: true` also MDATA's `careNavigators` collection (the
 * `CN` prefix), so a test can hold Care Navigator records, which are records
 * and never users.
 */
export function createLoginStubMdata({ careNavigators = false } = {}) {
  return {
    key: 'mdata',
    register(platform) {
      if (careNavigators) {
        platform.prefix('CN', { owner: 'MDATA', record: 'Care Navigator' });
        platform.collection('careNavigators', {
          owner: 'MDATA',
          schema: z.looseObject({ id: z.string(), version: z.number().int().min(1), name: z.string(), programCodes: z.array(z.string()) }),
          idKind: 'CN',
          softDelete: true,
          appendOnly: false,
          appendOnlyArrays: [],
          immutableElements: {},
          naturalKeys: [],
          references: {},
          reads: false,
        });
      }
      platform.collection('programs', {
        owner: 'MDATA',
        schema: z.looseObject({
          id: z.string(),
          version: z.number().int().min(1),
          createdAtIso: z.string(),
          createdByUserId: z.string().nullable(),
          updatedAtIso: z.string(),
          updatedByUserId: z.string().nullable(),
          name: z.string(),
          status: z.enum(['active', 'inactive']),
        }),
        idKind: null,
        softDelete: false,
        appendOnly: false,
        appendOnlyArrays: [],
        immutableElements: {},
        naturalKeys: [],
        references: {},
        reads: false,
      });
      platform.provide('mdata.programByCode', (tx, code) => tx.get('programs', code) ?? null);
    },
  };
}

/** IAM's environment for tests: loopback, test mode, a valid secret. */
export function iamEnv(overrides = {}) {
  return { NODE_ENV: 'test', GL_SESSION_SECRET: TEST_SESSION_SECRET, GL_HOST: '127.0.0.1', ...overrides };
}

/**
 * Starts DATA + IAM + stub MDATA + stub NOTIF on a temporary store.
 * @param {{ users?: object[], credentials?: object, env?: object, iamFs?: object, fs?: object, clock?: object, config?: object, store?: object, siblingFiles?: object, keepDir?: boolean, extraComponents?: object[] }} [opts]
 *   extraComponents: further test components appended to the assembly (for
 *   example the `iamprobe` component that reaches IAM's credential writer);
 *   careNavigators: stored Care Navigator records (the stub MDATA then
 *   registers the `careNavigators` collection).
 */
export async function startIamServer(opts = {}) {
  const users = opts.users ?? LOGIN_USERS;
  const notify = createStubNotify();
  const iam = createIamComponent({ env: iamEnv(opts.env), fs: opts.iamFs });
  const siblingFiles = opts.siblingFiles ?? { 'credentials.json': opts.credentials ?? (await buildCredentialsFile(users)) };
  const withCareNavigators = Array.isArray(opts.careNavigators);
  const store =
    opts.store ??
    buildDocument(
      { users: users.map(buildUserRecord), programs: [], ...(withCareNavigators ? { careNavigators: opts.careNavigators } : {}) },
      { fixtureCollections: false },
    );
  const server = await startTestServer({
    components: [dataComponent, iam, createLoginStubMdata({ careNavigators: withCareNavigators }), notify.component, ...(opts.extraComponents ?? [])],
    notify,
    store,
    siblingFiles,
    fs: opts.fs,
    clock: opts.clock,
    config: opts.config,
    keepDir: opts.keepDir,
  });
  return server;
}

/** A loopback base URL for the server (used when it is bound to 0.0.0.0). */
export function loopbackUrl(server) {
  return `http://127.0.0.1:${server.port}`;
}

/** POST /api/auth/login with the allowed Origin; `cookie` sends a Cookie header. */
export function signIn(server, email, password, { cookie, baseUrl = server.url } = {}) {
  const headers = { Origin: TEST_ORIGIN, 'Content-Type': 'application/json' };
  if (cookie) headers.Cookie = cookie;
  return sendRequest(baseUrl, 'POST', '/api/auth/login', { headers, payload: JSON.stringify({ email, password }) });
}

/** GET /api/auth/me with a session cookie (no expected-user header needed). */
export function getMe(server, cookie, { baseUrl = server.url } = {}) {
  return sendRequest(baseUrl, 'GET', '/api/auth/me', { headers: cookie ? { Cookie: cookie } : {} });
}

/** POST /api/auth/logout with the cookie, the expected-user header and the allowed Origin. */
export function signOut(server, cookie, expectedUserId, { baseUrl = server.url } = {}) {
  return sendRequest(baseUrl, 'POST', '/api/auth/logout', {
    headers: {
      Origin: TEST_ORIGIN,
      'Content-Type': 'application/json',
      Cookie: cookie,
      'X-Groundline-Expected-User': expectedUserId,
    },
    payload: '{}',
  });
}

/** GET /api/auth/config (public). */
export function getAuthConfig(server, { baseUrl = server.url } = {}) {
  return sendRequest(baseUrl, 'GET', '/api/auth/config', {});
}

/** The `name=value` pair of the session cookie a response sets, or null. */
export function sessionCookieOf(res) {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const entry = list.find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`));
  return entry ? entry.split(';')[0] : null;
}

/** Committed audit events with `action`, in stored order. */
export async function auditEventsOf(server, action) {
  return await queryAudit(server.repo, { action });
}

/** The parsed credentials.json beside the store. */
export async function readCredentialsFile(server) {
  return JSON.parse(await readFile(join(server.dir, 'credentials.json'), 'utf8'));
}

/** Rejects with `message` when `promise` does not settle within `ms`. */
export function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
