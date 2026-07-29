// In-process Groundline server with the real IAM component (sub-slice 2b),
// for API tests under tests/api/iam/. It builds on startTestServer: the same
// temporary store directory, manual clock, seeded ULIDs and shortened
// timings, with the `data` component, the real `iam` component built by
// createIamComponent({ env, fs }) (identity-access design, Code modules and
// Decisions: "IAM settings and test seam"), a stub `mdata` sibling and the
// stub `notif` sibling, plus an optional stub `eval` sibling serving
// evaluation records for the MRN projection tests.
//
// The store starts with a users collection built from TEST_USERS (plus two
// extra accounts), each with a credentials.json entry, so the server starts
// with a consistent credential file (identity-access design, Credentials
// Store, Startup validation). Every account except `unset` has the same
// test password, hashed at bcrypt cost 4 for speed; IAM verifies a lower
// cost normally (IAM-LOGIN-021). iamTestEnv sets GL_TEST_PASSWORD_COST to 4
// (IAM-CONFIG-018), so a sign-in keeps that hash instead of spending a
// cost-12 bcrypt run on the upgrade and every later sign-in compares at cost 4.
//
// Stub siblings (data-platform design, Module Map: a test that assembles part
// of the system passes an explicit stub for each sibling it leaves out):
//   - `mdata` registers the `programs` collection (program code as ID,
//     `status` active or inactive) and provides `mdata.programByCode(tx, code)`
//     (master-data design, functions other components call), returning the
//     record including inactive records, or null;
//   - `eval` registers the `evaluations` collection with standard reads, one
//     record action, `touch`, declared to IAM through `iam.declarePermissions`
//     with the `evaluation.administer` capability, a create, `create`
//     ({ copyOf }: a copy of a stored evaluation, its versions re-identified),
//     and two bulk actions over `{ items: [{ id, baseVersion }] }`,
//     `touchEach` (per_item) and `touchBatch` (all_or_nothing); the create and
//     the bulk actions are declared with `evaluation.administer` or
//     `evaluation.review`. So a create or action success body, a bulk item
//     result and a 409 STALE_VERSION `details.latest` carry an evaluation
//     through IAM's projection.
//
// Test data only: every name, email and MRN below is fictional.
// @spec DATA-SEAM-001, DATA-SEAM-003

import { join } from 'node:path';
import { readFile } from 'node:fs/promises';

import bcrypt from 'bcryptjs';
import { z } from 'zod';

import { createIamComponent } from '../../../server/components/iam.js';

import { createStubNotify } from './fixture-component.js';
import { buildDocument, TEST_USERS } from './record-builders.js';
import { testUlid } from './seeded-random.js';
import { createSessionClient, signIn } from './session-client.js';
import { dataComponent, startTestServer, TEST_ORIGIN } from './test-server.js';
import { START_ISO } from './timings.js';

/** The password every seeded test account (except `unset`) signs in with. Fictional. */
export const IAM_TEST_PASSWORD = 'Groundline-Pilot-Test-2026';

/** A fixed session secret of 64 characters (at least 32 bytes, IAM-CONFIG-003). */
export const IAM_TEST_SECRET = 'a3f1c9e07b5d4c2a8e6f1b0d9c7a5e3f2b4d6c8e0a1f3b5d7c9e1a2b4c6d8e0f';

/** The bcrypt cost of the test accounts' hashes and of IAM's test password cost. */
export const IAM_TEST_PASSWORD_COST = 4;

/** The environment object the IAM component is built with. */
export function iamTestEnv(overrides = {}) {
  return {
    NODE_ENV: 'test',
    GL_HOST: '127.0.0.1',
    GL_SESSION_SECRET: IAM_TEST_SECRET,
    GL_TEST_PASSWORD_COST: String(IAM_TEST_PASSWORD_COST),
    ...overrides,
  };
}

const PASSWORD_HASH = bcrypt.hashSync(IAM_TEST_PASSWORD, IAM_TEST_PASSWORD_COST);
const EXTRA_USERS_MS = Date.parse('2026-01-01T00:00:00.000Z');

const EMAILS = Object.freeze({
  admin: 'admin@test.local',
  qas: 'qas@test.local',
  qaLead: 'qa.lead@test.local',
  opsPersonnel: 'ops.personnel@test.local',
  opsLead: 'ops.lead@test.local',
  director: 'director@test.local',
  outsider: 'outsider@test.local',
  inactive: 'inactive@test.local',
  multi: 'multi.lead@test.local',
  unset: 'unset@test.local',
});

/** Stub programs: two active, one inactive (an inactive program may be assigned, IAM-ADMIN-007). */
export const IAM_TEST_PROGRAMS = Object.freeze([
  Object.freeze({ id: 'HAVEN', name: 'Haven', status: 'active' }),
  Object.freeze({ id: 'OTHER', name: 'Other Program', status: 'active' }),
  Object.freeze({ id: 'DORMANT', name: 'Dormant Program', status: 'inactive' }),
]);

function accountsFromTestUsers() {
  const base = TEST_USERS.map((u) => ({ key: u.key, id: u.id, name: u.name, role: u.role, programCodes: [...u.programCodes], status: u.status, hasPassword: true }));
  base.push({
    key: 'multi',
    id: `USR-${testUlid(9, EXTRA_USERS_MS)}`,
    name: 'Test Multi-Program Ops Lead',
    role: 'ops_lead',
    programCodes: ['HAVEN', 'OTHER'],
    status: 'active',
    hasPassword: true,
  });
  base.push({
    key: 'unset',
    id: `USR-${testUlid(10, EXTRA_USERS_MS)}`,
    name: 'Test Unset QAS',
    role: 'qas',
    programCodes: ['HAVEN'],
    status: 'active',
    hasPassword: false,
  });
  return base.map((a) => Object.freeze({ ...a, email: EMAILS[a.key] }));
}

/** The test accounts, keyed by `key`: `{ key, id, name, email, role, programCodes, status, hasPassword }`. */
export const IAM_TEST_ACCOUNTS = Object.freeze(Object.fromEntries(accountsFromTestUsers().map((a) => [a.key, a])));

const ADMIN_ID = IAM_TEST_ACCOUNTS.admin.id;

/** The stored `users` record of a test account. */
export function storedUserRecord(account) {
  return {
    id: account.id,
    version: 1,
    createdAtIso: START_ISO,
    createdByUserId: null,
    updatedAtIso: START_ISO,
    updatedByUserId: null,
    name: account.name,
    email: account.email,
    role: account.role,
    programCodes: [...account.programCodes],
    status: account.status,
    deactivation: account.status === 'inactive' ? { atIso: START_ISO, byUserId: ADMIN_ID, reason: 'Moved to another team.' } : null,
    credentialState: { hasPassword: account.hasPassword, linkedProviders: [], pendingLink: null },
  };
}

/** The credentials.json document for the given accounts (identity-access design, Credentials Store). */
export function credentialsDocument(accounts) {
  return {
    schemaVersion: 1,
    credentials: accounts.map((a) => ({
      userId: a.id,
      passwordHash: a.hasPassword ? PASSWORD_HASH : null,
      passwordSetAtIso: a.hasPassword ? START_ISO : null,
      sessionEpoch: 1,
    })),
    identities: [],
    tokens: [],
    signIns: [],
  };
}

function storedProgram(program) {
  return {
    version: 1,
    createdAtIso: START_ISO,
    createdByUserId: null,
    updatedAtIso: START_ISO,
    updatedByUserId: null,
    ...program,
  };
}

const envelopeShape = {
  id: z.string(),
  version: z.number().int().min(1),
  createdAtIso: z.string(),
  createdByUserId: z.string().nullable(),
  updatedAtIso: z.string(),
  updatedByUserId: z.string().nullable(),
};

/** The stub MDATA sibling: the `programs` collection and `mdata.programByCode`. */
export function createStubMdata() {
  return {
    key: 'mdata',
    register(platform) {
      platform.collection('programs', {
        owner: 'MDATA',
        schema: z.looseObject({ ...envelopeShape, name: z.string(), status: z.enum(['active', 'inactive']) }),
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

/** The stub EVAL sibling: `evaluations` with standard reads and a `touch` record action. */
export function createStubEval() {
  const touches = [];
  return {
    key: 'eval',
    touches,
    register(platform) {
      // EVAL owns the VER prefix of versions[] elements; commit validation
      // requires a registered prefix on every embedded element ID.
      platform.prefix('VER', { owner: 'EVAL', record: 'Evaluation content version' });
      platform.collection('evaluations', {
        owner: 'EVAL',
        schema: z.looseObject({ ...envelopeShape, deleted: z.unknown(), status: z.string(), programCode: z.string() }),
        idKind: 'evaluation',
        softDelete: true,
        appendOnly: false,
        appendOnlyArrays: [],
        immutableElements: {},
        naturalKeys: [],
        references: {},
        reads: true,
      });
      platform.action({
        collection: 'evaluations',
        name: 'touch',
        kind: 'record',
        schema: z.strictObject({ baseVersion: z.number().int() }),
        handler: async (tx, ctx) => {
          const next = structuredClone(ctx.record);
          next.touchCount = (next.touchCount ?? 0) + 1;
          await tx.update('evaluations', ctx.record.id, next, { baseVersion: ctx.input.baseVersion });
          await tx.appendAudit({
            action: 'evaluation.touched',
            entityType: 'evaluation',
            entityId: ctx.record.id,
            programCode: ctx.record.programCode,
            details: {},
          });
          touches.push(ctx.record.id);
          return { primary: { collection: 'evaluations', id: ctx.record.id } };
        },
      });
      async function touchRecord(tx, record, baseVersion) {
        const next = structuredClone(record);
        next.touchCount = (next.touchCount ?? 0) + 1;
        await tx.update('evaluations', record.id, next, { baseVersion });
        await tx.appendAudit({ action: 'evaluation.touched', entityType: 'evaluation', entityId: record.id, programCode: record.programCode, details: {} });
        touches.push(record.id);
      }
      platform.action({
        collection: 'evaluations',
        name: 'create',
        kind: 'create',
        schema: z.strictObject({ copyOf: z.string() }),
        handler: async (tx, ctx) => {
          const source = tx.get('evaluations', ctx.input.copyOf);
          const id = tx.allocateId('evaluation');
          const copy = structuredClone(source);
          for (const field of ['id', 'version', 'createdAtIso', 'createdByUserId', 'updatedAtIso', 'updatedByUserId']) delete copy[field];
          copy.versions = (copy.versions ?? []).map((version) => ({ ...version, id: tx.allocateId('VER') }));
          await tx.insert('evaluations', { ...copy, id });
          await tx.appendAudit({ action: 'evaluation.created', entityType: 'evaluation', entityId: id, programCode: copy.programCode, details: {} });
          return { primary: { collection: 'evaluations', id } };
        },
      });
      const itemsSchema = z.strictObject({ items: z.array(z.strictObject({ id: z.string(), baseVersion: z.number().int() })).min(1) });
      platform.action({
        collection: 'evaluations',
        name: 'touchEach',
        kind: 'collection',
        bulkMode: 'per_item',
        schema: itemsSchema,
        handler: async (tx, ctx) => {
          await touchRecord(tx, ctx.record, ctx.item.baseVersion);
          return { primary: { collection: 'evaluations', id: ctx.record.id } };
        },
      });
      platform.action({
        collection: 'evaluations',
        name: 'touchBatch',
        kind: 'collection',
        bulkMode: 'all_or_nothing',
        schema: itemsSchema,
        handler: async (tx, ctx) => {
          for (const item of ctx.input.items) await touchRecord(tx, tx.get('evaluations', item.id), item.baseVersion);
          return { data: { touched: ctx.input.items.map((item) => item.id) } };
        },
      });
      platform.use('iam.declarePermissions')([
        { action: 'evaluations.touch', capability: 'evaluation.administer' },
        { action: 'evaluations.create', capability: ['evaluation.administer', 'evaluation.review'] },
        { action: 'evaluations.touchEach', capability: ['evaluation.administer', 'evaluation.review'] },
        { action: 'evaluations.touchBatch', capability: ['evaluation.administer', 'evaluation.review'] },
      ]);
    },
  };
}

/**
 * Starts the in-process server with the real IAM component and signs in.
 * @param {{
 *   accounts?: object[],
 *   programs?: object[],
 *   evaluations?: object[] | null,
 *   signInAs?: string | null,
 *   env?: object,
 *   fs?: object,
 *   clock?: object,
 * }} [opts] evaluations: stored evaluation records; when given (even empty) the stub `eval` sibling is assembled
 */
export async function startIamServer(opts = {}) {
  const accounts = opts.accounts ?? Object.values(IAM_TEST_ACCOUNTS);
  const programs = opts.programs ?? IAM_TEST_PROGRAMS;
  const withEval = Array.isArray(opts.evaluations);
  const lastEvaluationNumber = (opts.evaluations ?? [])
    .map((e) => Number(String(e.id).slice(3)))
    .reduce((max, n) => Math.max(max, n), 1000);

  const document = buildDocument(
    {
      users: accounts.map(storedUserRecord),
      programs: programs.map(storedProgram),
      ...(withEval ? { evaluations: opts.evaluations, sequences: { evaluation: { lastNumber: lastEvaluationNumber } } } : {}),
    },
    { fixtureCollections: false },
  );

  const notify = createStubNotify();
  const iamComponent = createIamComponent({ env: iamTestEnv(opts.env), ...(opts.fs ? { fs: opts.fs } : {}) });
  const stubEval = withEval ? createStubEval() : null;
  const components = [dataComponent, iamComponent, createStubMdata(), notify.component, ...(stubEval ? [stubEval] : [])];

  const server = await startTestServer({
    components,
    notify,
    store: document,
    siblingFiles: { 'credentials.json': credentialsDocument(accounts) },
    ...(opts.clock ? { clock: opts.clock } : {}),
  });

  const credentialsPath = join(server.dir, 'credentials.json');
  const byKey = Object.fromEntries(accounts.map((a) => [a.key, a]));

  async function signInAs(key) {
    const account = byKey[key];
    if (!account) throw new Error(`No test account with key ${key}.`);
    const result = await signIn(server, { email: account.email, password: IAM_TEST_PASSWORD, origin: TEST_ORIGIN });
    return { ...result, account };
  }

  const handle = {
    ...server,
    close: server.close,
    accounts: byKey,
    stubEval,
    credentialsPath,
    /** The parsed credentials.json as it is on disk now. */
    async readCredentials() {
      return JSON.parse(await readFile(credentialsPath, 'utf8'));
    },
    /** Signs in a test account by key and returns { client, cookie, user, session, res, account }. */
    signInAs,
    /** A session client with no cookie (for public routes and 401 checks). */
    anonymous() {
      return createSessionClient(server.url, { cookie: null, expectedUserId: null, origin: TEST_ORIGIN });
    },
    /** Every audit event in the committed store, in stored order. */
    auditEvents() {
      return server.repo.list('auditEvents', {});
    },
  };

  const signInKey = opts.signInAs === undefined ? 'admin' : opts.signInAs;
  if (signInKey) {
    try {
      const session = await signInAs(signInKey);
      handle.session = session;
      handle.client = session.client;
    } catch (error) {
      await server.close().catch(() => {});
      throw error;
    }
  }
  return handle;
}
