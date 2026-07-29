// In-process Groundline server with the real IAM component, for the request
// pipeline API tests of sub-slice 2b (tests/api/iam/public-routes,
// session-pipeline, expected-user, auth-me and idle-timeout). It assembles:
//   - the `data` component;
//   - real IAM built by createIamComponent({ env, fs }) (identity-access
//     design, Code modules: the test seam for IAM's settings and files);
//   - a stub `mdata` sibling: the `programs` collection, `mdata.programByCode`
//     and MDATA's public `GET /api/public/branding` route (MDATA itself
//     arrives in sub-slice 2c);
//   - a stub `notif` sibling;
//   - the `iamprobe` test component: GET and POST /api/iamfix/probe, a
//     non-public route that answers 200 with { data: { userId } } and records
//     each request's req.actor, and access to IAM's credential writer.
//
// The store holds the users in PIPELINE_USERS; credentials.json beside it
// holds one entry per user with the bcrypt cost-4 hash of PIPELINE_PASSWORD
// and sessionEpoch 1; IAM runs with GL_TEST_PASSWORD_COST=4 (IAM-CONFIG-018),
// so no sign-in rehashes and each comparison is cheap.
//
// Contracts this helper relies on beyond the data-platform Module Map:
//   - `iam.credentialWriter`, provided by IAM (identity-access design, Code
//     modules), is called as credentialWriter(tx, mutate) inside a repository
//     transaction, where mutate(draft) receives a structured copy of the
//     current credentials document ({ schemaVersion, credentials, identities,
//     tokens, signIns }) and returns the next document; the writer enlists the
//     credentials file as the transaction's participant, and the in-memory
//     credentials follow the file once the commit is durable. The design names
//     the writer and its uses but not its call shape, so this file is the one
//     place the tests fix it.
//   - The writer transaction also appends an audit event, so the commit is not
//     empty (an empty transaction commits nothing and runs no participant).
//
// Test data only: every name and email below is fictional.
// @spec IAM-PIPE-019, IAM-IFACE-006, DATA-SEAM-001, DATA-SEAM-002

import fsPromises from 'node:fs/promises';

import bcrypt from 'bcryptjs';
import { z } from 'zod';

import { queryAudit } from '../../../server/audit/audit-store.js';
import { createIamComponent } from '../../../server/components/iam.js';

import { createStubNotify } from './fixture-component.js';
import { buildDocument, TEST_USER } from './record-builders.js';
import { signIn } from './session-client.js';
import { dataComponent, startTestServer, TEST_ORIGIN } from './test-server.js';
import { START_ISO, START_MS } from './timings.js';

/** The password every pipeline test account holds (fictional). */
export const PIPELINE_PASSWORD = 'Groundline-Test-Pass-2026';

/** bcrypt cost-4 hash of PIPELINE_PASSWORD, at IAM's test password cost. */
export const PIPELINE_PASSWORD_HASH = bcrypt.hashSync(PIPELINE_PASSWORD, 4);

/** A fixed 64-character session secret (at least 32 bytes). */
export const PIPELINE_SESSION_SECRET = '4f1c2e9a7b3d5f60e8a1c4b7d2e9f03a6c8b1d4e7f2a5c9b0e3d6f1a4c7b2e5d';

/** The Origin the clients send: in the test server's allowlist. */
export const ALLOWED_ORIGIN = TEST_ORIGIN;

/** The V1.103 Vite origin: never in the Groundline allowlist. */
export const FOREIGN_ORIGIN = 'http://localhost:5173';

/** The probe route of the `iamprobe` component. */
export const PROBE_PATH = '/api/iamfix/probe';

/** Default absolute session lifetime: 8 hours (GL_SESSION_ABSOLUTE_HOURS unset). */
export const ABSOLUTE_LIFETIME_MS = 8 * 60 * 60 * 1000;

/** START_ISO plus `ms`, as an ISO string. */
export function isoAfterStart(ms) {
  return new Date(START_MS + ms).toISOString();
}

/** Test accounts held by the real IAM (store users plus credentials entries). */
export const PIPELINE_USERS = Object.freeze({
  admin: Object.freeze({ id: TEST_USER.admin.id, name: 'Test Administrator', email: 'admin@test.local', role: 'administrator', programCodes: Object.freeze([]) }),
  qas: Object.freeze({ id: TEST_USER.qas.id, name: 'Test QAS', email: 'qas@test.local', role: 'qas', programCodes: Object.freeze(['HAVEN']) }),
  qaLead: Object.freeze({ id: TEST_USER.qaLead.id, name: 'Test QA Lead', email: 'qa.lead@test.local', role: 'qa_lead', programCodes: Object.freeze(['HAVEN']) }),
  opsLead: Object.freeze({ id: TEST_USER.opsLead.id, name: 'Test Ops Lead', email: 'ops.lead@test.local', role: 'ops_lead', programCodes: Object.freeze(['HAVEN']) }),
});

/**
 * A stored `users` record with the shared envelope.
 * @param {{ id: string, name: string, email: string, role: string, programCodes: readonly string[] }} user
 * @param {object} [overrides]
 */
export function buildPipelineUserRecord(user, overrides = {}) {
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
    status: 'active',
    deactivation: null,
    credentialState: { hasPassword: true, linkedProviders: [], pendingLink: null },
    ...overrides,
  };
}

/**
 * credentials.json content: one entry per user with PIPELINE_PASSWORD_HASH.
 * @param {object[]} users
 */
export function buildPipelineCredentials(users) {
  return {
    schemaVersion: 1,
    credentials: users.map((u) => ({ userId: u.id, passwordHash: PIPELINE_PASSWORD_HASH, passwordSetAtIso: START_ISO, sessionEpoch: 1 })),
    identities: [],
    tokens: [],
    signIns: [],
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

function storedProgram(program) {
  return { version: 1, createdAtIso: START_ISO, createdByUserId: null, updatedAtIso: START_ISO, updatedByUserId: null, ...program };
}

/** The stub MDATA sibling: `programs`, `mdata.programByCode` and the public branding route. */
export function createPipelineStubMdata() {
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
      platform.routes(
        (router) => {
          router.get('/api/public/branding', (req, res) => {
            res.status(200).json({ data: { productName: 'Groundline', organizationName: 'Test Organization' } });
          });
        },
        { public: true },
      );
    },
  };
}

/** Plain, comparable copy of an Actor seen by the probe route. */
function actorSnapshot(actor) {
  if (!actor) return null;
  return {
    keys: Object.keys(actor).sort(),
    userId: actor.userId,
    role: actor.role,
    programCodesIsSet: actor.programCodes instanceof Set,
    programCodes: actor.programCodes instanceof Set ? [...actor.programCodes].sort() : actor.programCodes,
    isAdministrator: actor.isAdministrator,
    capabilitiesIsSet: actor.capabilities instanceof Set,
    capabilities: actor.capabilities instanceof Set ? [...actor.capabilities].sort() : actor.capabilities,
    sessionId: actor.sessionId,
    provider: actor.provider,
  };
}

/**
 * The `iamprobe` test component: GET and POST PROBE_PATH (non-public), which
 * answer 200 with { data: { userId } } and record each request's req.actor;
 * and access to IAM's credential writer.
 */
export function createIamProbeComponent() {
  const seen = [];
  let credentialWriter = null;
  const component = {
    key: 'iamprobe',
    register(platform) {
      credentialWriter = platform.use('iam.credentialWriter');
      platform.routes((router) => {
        const probe = (req, res) => {
          seen.push({ method: req.method, actor: req.actor, snapshot: actorSnapshot(req.actor) });
          res.status(200).json({ data: { userId: req.actor?.userId ?? null } });
        };
        router.get(PROBE_PATH, probe);
        router.post(PROBE_PATH, probe);
      });
    },
  };
  return {
    component,
    /** Every probe request seen, oldest first: { method, actor, snapshot }. */
    seen,
    get credentialWriter() {
      return credentialWriter;
    },
  };
}

/**
 * Starts the server with real IAM, signing nobody in.
 * @param {{ env?: Record<string, string>, users?: object[], clock?: object }} [opts]
 *   env: extra IAM environment entries (for example GL_IDLE_TIMEOUT_MINUTES).
 */
export async function startPipelineServer(opts = {}) {
  const users = opts.users ?? Object.values(PIPELINE_USERS);
  const env = { NODE_ENV: 'test', GL_HOST: '127.0.0.1', GL_SESSION_SECRET: PIPELINE_SESSION_SECRET, GL_TEST_PASSWORD_COST: '4', ...(opts.env ?? {}) };
  const probe = createIamProbeComponent();
  const notify = createStubNotify();
  const components = [dataComponent, createIamComponent({ env, fs: fsPromises }), createPipelineStubMdata(), notify.component, probe.component];
  const store = buildDocument(
    {
      users: users.map((u) => buildPipelineUserRecord(u)),
      programs: [storedProgram({ id: 'HAVEN', name: 'Haven', status: 'active' })],
    },
    { fixtureCollections: false },
  );
  const server = await startTestServer({
    components,
    notify,
    store,
    siblingFiles: { 'credentials.json': buildPipelineCredentials(users) },
    ...(opts.clock ? { clock: opts.clock } : {}),
  });
  return Object.assign(server, { probe, iamEnv: env });
}

/**
 * Signs in one of PIPELINE_USERS with PIPELINE_PASSWORD from ALLOWED_ORIGIN.
 * @param {object} server
 * @param {{ email: string }} user
 */
export function signInUser(server, user) {
  return signIn(server, { email: user.email, password: PIPELINE_PASSWORD, origin: ALLOWED_ORIGIN });
}

const SYSTEM_TX = Object.freeze({ source: 'system', actor: Object.freeze({ system: true, jobName: null }) });

/**
 * Commits a change to a user record as a system transaction, the way an
 * Administrator action's commit reaches the session checks.
 * @param {object} server
 * @param {string} userId
 * @param {object} patch top-level fields to set
 */
export async function commitUserChange(server, userId, patch) {
  await server.repo.transact(async (tx) => {
    const current = await tx.get('users', userId);
    if (!current) throw new Error(`No user ${userId} in the store.`);
    await tx.update('users', userId, { ...structuredClone(current), ...structuredClone(patch) });
    await tx.appendAudit({ action: 'user.updated', entityType: 'user', entityId: userId, details: { fields: Object.keys(patch).sort() } });
  }, SYSTEM_TX);
}

/** Commits status inactive (with its deactivation block) for a user, leaving the credentials untouched. */
export function commitInactive(server, userId) {
  return commitUserChange(server, userId, {
    status: 'inactive',
    deactivation: { atIso: server.clock.nowIso(), byUserId: PIPELINE_USERS.admin.id, reason: 'Deactivated by the test.' },
  });
}

/**
 * Runs IAM's credential writer in a system transaction (see the contract at
 * the top of this file).
 * @param {object} server a handle from startPipelineServer
 * @param {(draft: object) => object} mutate
 * @param {{ action: string, entityId: string }} audit
 */
export async function writeCredentials(server, mutate, audit) {
  const writer = server.probe.credentialWriter;
  if (typeof writer !== 'function') throw new Error('IAM provided no iam.credentialWriter function.');
  await server.repo.transact(async (tx) => {
    await writer(tx, mutate);
    await tx.appendAudit({ action: audit.action, entityType: 'user', entityId: audit.entityId, details: {} });
  }, SYSTEM_TX);
}

/** Increments one user's sessionEpoch through the credential writer. */
export function bumpSessionEpoch(server, userId) {
  return writeCredentials(
    server,
    (draft) => {
      const entry = draft.credentials.find((c) => c.userId === userId);
      if (!entry) throw new Error(`No credentials entry for ${userId}.`);
      entry.sessionEpoch += 1;
      return draft;
    },
    { action: 'user.sessions_revoked', entityId: userId },
  );
}

/** Removes one user's credentials entry through the credential writer. */
export function removeCredentialsEntry(server, userId) {
  return writeCredentials(
    server,
    (draft) => ({ ...draft, credentials: draft.credentials.filter((c) => c.userId !== userId) }),
    { action: 'user.updated', entityId: userId },
  );
}

/**
 * The committed audit events matching a filter, in stored order.
 * @param {object} server
 * @param {{ entityType?: string, entityId?: string, action?: string }} filter
 */
export function auditEventsOf(server, filter) {
  return queryAudit(server.repo, filter);
}

/**
 * Waits until at least `count` audit events match (the session middleware
 * may commit its event after it answers), then returns them.
 * @param {object} server
 * @param {{ entityType?: string, entityId?: string, action?: string }} filter
 * @param {{ count?: number, timeoutMs?: number }} [options]
 */
export async function waitForAuditEvents(server, filter, { count = 1, timeoutMs = 2000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const events = await auditEventsOf(server, filter);
    if (events.length >= count || Date.now() > deadline) return events;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Waits a short real-time moment, so work the server finishes after answering can land. */
export function settle(ms = 150) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
