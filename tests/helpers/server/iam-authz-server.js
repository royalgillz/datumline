// In-process Groundline server with the real IAM component, for the
// authorization API tests of sub-slice 2b (tests/api/iam/authorization,
// scoped-reads and writer-actor). Built on startTestServer (temporary store
// directory, manual clock, seeded ULIDs, shortened timings, scheduling off)
// with the components `data`, the real `iam` (createIamComponent with a test
// environment), a stub `mdata` (the `programs` collection and
// `mdata.programByCode`, the MDATA function IAM's user rules read), a stub
// `notif` and the `iamfix` fixture component (iam-fixture-component.js).
//
// Users live in the store's `users` collection and their bcrypt hashes in
// `credentials.json` beside it (identity-access design, User record and
// Credentials Store). Tests sign in through `POST /api/auth/login` and send
// the session cookie with the expected-user header, so every request passes
// IAM's real session middleware.
//
// Every function the iam component provides through `platform.provide` named
// in SPIED_IAM_FUNCTIONS is wrapped so a test can see each call (actor,
// action or collection, record ID and result) without changing the answer.
//
// Test data only: every name and email below is fictional.
// @spec DATA-SEAM-001, DATA-SEAM-002, DATA-SEAM-007

import { hashSync } from 'bcryptjs';
import { z } from 'zod';

import { createIamComponent } from '../../../server/components/iam.js';

import { createApiClient } from './api-client.js';
import { createStubNotify } from './fixture-component.js';
import { createIamFixtureComponent, IAMFIX_COLLECTION } from './iam-fixture-component.js';
import { buildDocument, TEST_USER } from './record-builders.js';
import { testUlid } from './seeded-random.js';
import { dataComponent, startTestServer, TEST_ORIGIN } from './test-server.js';
import { START_ISO } from './timings.js';

/** The password every test user signs in with (12 to 64 characters, no email local part). */
export const TEST_PASSWORD = 'Harbor-lantern-pebble-42';

/** A fixed 64-character session secret for the test environment (at least 32 bytes). */
export const TEST_SESSION_SECRET = 'a3f1c9e07b5d42868e1f0c7a9b3d5e2f4a6c8e0b1d3f5a7c9e1b3d5f7a9c1e3f';

/** IAM's environment in API tests. */
export const IAM_TEST_ENV = Object.freeze({
  NODE_ENV: 'test',
  GL_SESSION_SECRET: TEST_SESSION_SECRET,
  GL_HOST: '127.0.0.1',
  GL_TEST_PASSWORD_COST: '4',
});

export const OTHER_PROGRAM_CODE = 'OTHER';
const HAVEN = 'HAVEN';
const EXTRA_USERS_MS = Date.parse('2026-01-02T00:00:00.000Z');

function extraUserId(n) {
  return `USR-${testUlid(n, EXTRA_USERS_MS)}`;
}

/**
 * Fictional users, one per role used by the 2b tests plus edge cases. IDs of
 * the users that also exist in the stub IAM are reused.
 */
export const IAM_USERS = Object.freeze(
  [
    { key: 'admin', id: TEST_USER.admin.id, name: 'Test Administrator', role: 'administrator', programCodes: [] },
    { key: 'qas', id: TEST_USER.qas.id, name: 'Test QAS', role: 'qas', programCodes: [HAVEN] },
    { key: 'qaLead', id: TEST_USER.qaLead.id, name: 'Test QA Lead', role: 'qa_lead', programCodes: [HAVEN] },
    { key: 'qaLead2', id: extraUserId(1), name: 'Test Second QA Lead', role: 'qa_lead', programCodes: [HAVEN] },
    { key: 'opsPersonnel', id: TEST_USER.opsPersonnel.id, name: 'Test Ops Personnel', role: 'ops_personnel', programCodes: [HAVEN] },
    { key: 'noPrograms', id: extraUserId(2), name: 'Test Unassigned QAS', role: 'qas', programCodes: [] },
    { key: 'outsider', id: TEST_USER.outsider.id, name: 'Test Outside QAS', role: 'qas', programCodes: [OTHER_PROGRAM_CODE] },
  ].map((u) => Object.freeze({ ...u, email: `${u.key.toLowerCase()}@test.local`, programCodes: Object.freeze([...u.programCodes]) })),
);

/** IAM_USERS keyed by `key`. */
export const IAM_USER = Object.freeze(Object.fromEntries(IAM_USERS.map((u) => [u.key, u])));

/** The IAM functions whose calls are recorded. */
export const SPIED_IAM_FUNCTIONS = Object.freeze(['iam.canPerform', 'iam.canSee', 'iam.scopeFilter']);

let cachedHash = null;

/** A bcrypt cost-4 hash of TEST_PASSWORD (IAM_TEST_ENV sets IAM's test password cost to 4, so sign-in never rehashes). */
export function testPasswordHash() {
  cachedHash ??= hashSync(TEST_PASSWORD, 4);
  return cachedHash;
}

/**
 * A stored `users` record (identity-access design, User record).
 * @param {{ id: string, name: string, email: string, role: string, programCodes: readonly string[], status?: string }} user
 */
export function buildUserRecord(user, overrides = {}) {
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
    programCodes: [...user.programCodes],
    status: user.status ?? 'active',
    deactivation: null,
    credentialState: { hasPassword: true, linkedProviders: [], pendingLink: null },
    ...overrides,
  };
}

/** The credentials file for the given users, every one with a password (identity-access design, Credentials Store). */
export function buildCredentialsFile(users) {
  return {
    schemaVersion: 1,
    credentials: users.map((u) => ({ userId: u.id, passwordHash: testPasswordHash(), passwordSetAtIso: START_ISO, sessionEpoch: 1 })),
    identities: [],
    tokens: [],
    signIns: [],
  };
}

/** Stored programs of the stub MDATA sibling: both active. */
export function buildPrograms() {
  return [HAVEN, OTHER_PROGRAM_CODE].map((code) => ({
    id: code,
    version: 1,
    createdAtIso: START_ISO,
    createdByUserId: null,
    updatedAtIso: START_ISO,
    updatedByUserId: null,
    name: `Program ${code}`,
    status: 'active',
  }));
}

/** The stub MDATA sibling: the `programs` collection (no reads) and `mdata.programByCode`. */
export function createAuthzStubMdata() {
  return {
    key: 'mdata',
    register(platform) {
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

let snippetSeq = 0;

/** A stored fixture record in the iamfix collection. */
export function buildSnippet(overrides = {}) {
  snippetSeq += 1;
  return {
    id: `SNP-${testUlid(5000 + snippetSeq)}`,
    version: 1,
    createdAtIso: START_ISO,
    createdByUserId: null,
    updatedAtIso: START_ISO,
    updatedByUserId: null,
    deleted: null,
    name: `Snippet ${snippetSeq}`,
    programCode: HAVEN,
    ownerUserId: null,
    status: 'open',
    ...overrides,
  };
}

function summarize(actor) {
  if (!actor) return null;
  if (actor.system) return { system: true, jobName: actor.jobName ?? null };
  return { system: false, userId: actor.userId ?? null, role: actor.role ?? null };
}

function allMethodNames(obj) {
  const names = new Set();
  for (let o = obj; o && o !== Object.prototype && o !== Function.prototype; o = Object.getPrototypeOf(o)) {
    for (const name of Object.getOwnPropertyNames(o)) if (name !== 'constructor') names.add(name);
  }
  return names;
}

/**
 * Wraps a component so the functions it provides under SPIED_IAM_FUNCTIONS
 * record their calls in `calls`. The answers are unchanged.
 * @param {{ key: string, register: Function }} component
 * @param {object[]} calls
 */
export function spyOnProvided(component, calls) {
  function wrap(name, fn) {
    if (!SPIED_IAM_FUNCTIONS.includes(name) || typeof fn !== 'function') return fn;
    const short = name.slice(name.indexOf('.') + 1);
    return function spied(...args) {
      const result = fn.apply(this, args);
      if (short === 'canPerform') {
        const [actor, action, record] = args;
        calls.push({ fn: short, actor: summarize(actor), action, recordId: record?.id ?? null, result });
      } else if (short === 'canSee') {
        const [actor, collection, record] = args;
        calls.push({ fn: short, actor: summarize(actor), collection, recordId: record?.id ?? null, result });
      } else {
        const [actor, collection] = args;
        calls.push({ fn: short, actor: summarize(actor), collection, result });
      }
      return result;
    };
  }
  return {
    key: component.key,
    register(platform) {
      const view = {};
      for (const name of allMethodNames(platform)) {
        const value = platform[name];
        view[name] = typeof value === 'function' ? value.bind(platform) : value;
      }
      view.provide = (name, fn) => platform.provide(name, wrap(name, fn));
      return component.register(view);
    },
  };
}

/** The `name=value` pair of the session cookie from a Set-Cookie header. */
export function sessionCookieFrom(setCookie) {
  const list = [].concat(setCookie ?? []);
  const entry = list.find((c) => /^(__Host-)?groundline\.sid=/.test(c));
  if (!entry) throw new Error(`No groundline.sid cookie in Set-Cookie: ${JSON.stringify(list)}`);
  return entry.split(';')[0];
}

/**
 * Starts the server with the real IAM component.
 * @param {{
 *   users?: object[],
 *   userRecords?: object[],
 *   snippets?: object[],
 *   timings?: object,
 *   clock?: object,
 *   fixtureOptions?: object,
 *   extraComponents?: object[],
 *   extraCollections?: Record<string, object[]>,
 * }} [opts]
 *   users: the user list (default IAM_USERS); userRecords: stored records
 *   (default built from users); snippets: stored iamfix records;
 *   extraComponents: further stub components the assembly needs;
 *   extraCollections: stored records of the collections those components register.
 */
export async function startIamServer(opts = {}) {
  const users = opts.users ?? IAM_USERS;
  const userRecords = opts.userRecords ?? users.map((u) => buildUserRecord(u));
  const calls = [];
  const notify = createStubNotify();
  const iamfix = createIamFixtureComponent(opts.fixtureOptions);
  const iam = spyOnProvided(createIamComponent({ env: { ...IAM_TEST_ENV } }), calls);
  const store = buildDocument(
    { users: userRecords, programs: buildPrograms(), [IAMFIX_COLLECTION]: opts.snippets ?? [], ...(opts.extraCollections ?? {}) },
    { fixtureCollections: false },
  );

  const server = await startTestServer({
    components: [dataComponent, iam, createAuthzStubMdata(), notify.component, iamfix, ...(opts.extraComponents ?? [])],
    notify,
    store,
    siblingFiles: { 'credentials.json': buildCredentialsFile(users) },
    timings: opts.timings,
    clock: opts.clock,
  });

  const anonymous = createApiClient(server.url, { origin: TEST_ORIGIN });
  const usersByKey = Object.fromEntries(users.map((u) => [u.key, u]));

  function clientFor(cookie, user) {
    const client = createApiClient(server.url, { userId: cookie, sessionHeader: 'Cookie', expectedUserId: user.id, origin: TEST_ORIGIN });
    return { ...client, cookie, user };
  }

  /**
   * Signs a user in and returns an API client that sends the session cookie
   * and the expected-user header.
   * @param {string | { email: string, id: string }} userOrKey
   */
  async function signIn(userOrKey, { password = TEST_PASSWORD } = {}) {
    const user = typeof userOrKey === 'string' ? usersByKey[userOrKey] : userOrKey;
    if (!user) throw new Error(`Unknown test user: ${String(userOrKey)}`);
    const res = await anonymous.raw('POST', '/api/auth/login', { body: { email: user.email, password } });
    if (res.status !== 200) throw new Error(`Sign-in as ${user.email} answered ${res.status}: ${JSON.stringify(res.body)}`);
    return clientFor(sessionCookieFrom(res.headers['set-cookie']), user);
  }

  return {
    ...server,
    close: server.close,
    server,
    anonymous,
    notify,
    iamfix,
    users: usersByKey,
    signIn,
    clientFor,
    /** Every recorded call of a spied IAM function. */
    iamCalls: calls,
    /** Recorded calls of one spied function ('canPerform', 'canSee' or 'scopeFilter'). */
    callsOf(fn) {
      return calls.filter((c) => c.fn === fn);
    },
  };
}
