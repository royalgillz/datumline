// In-process Groundline server with the real IAM component, for the session
// cookie and session store API tests of sub-slice 2b (identity-access design:
// Sessions, Code modules; data-platform design: Test seams). The assembly is
// the `data` component, IAM built by createIamComponent({ env, fs }), a stub
// `mdata` sibling (the `programs` collection and `mdata.programByCode`; MDATA
// itself arrives in sub-slice 2c) and a stub `notif` sibling, on a store in a
// temporary directory, with the manual clock, seeded ULID randomness,
// shortened timings and scheduling off.
//
// Unlike startTestServer, this helper can start a second server on the same
// directory (to check a restart), and it leaves GL_ALLOWED_ORIGINS unset so
// the server uses the default Groundline origins.
//
// The store holds one active Administrator, and credentials.json holds a
// cost-4 bcrypt hash of TEST_PASSWORD for that user at sessionEpoch 1, and
// iamEnv sets GL_TEST_PASSWORD_COST to 4 (IAM-CONFIG-018), so a sign-in
// performs no rehash.
// Test data only: every name and email below is fictional and no record holds PHI.
// @spec DATA-SEAM-001, DATA-SEAM-002, DATA-SEAM-003

import bcrypt from 'bcryptjs';
import { z } from 'zod';

import { createManualClock } from '../../../server/clock.js';
import { loadConfig } from '../../../server/config.js';
import { createLogger } from '../../../server/logger.js';
import { createServer } from '../../../server/server.js';
import { createIamComponent } from '../../../server/components/iam.js';

import { sendRequest } from './api-client.js';
import { createStubNotify } from './fixture-component.js';
import { buildDocument, TEST_USER } from './record-builders.js';
import { seededUlidRandom } from './seeded-random.js';
import { makeTempStoreDir, writeSiblingFile, writeStoreFile } from './temp-store.js';
import { dataComponent, TEST_ORIGIN } from './test-server.js';
import { START_ISO, TEST_TIMINGS } from './timings.js';

/** A session secret of 48 bytes (test value only). */
export const IAM_TEST_SECRET = 'groundline-test-secret-A-0123456789abcdefghijklm';

/** A second session secret of 48 bytes, for rotation tests (test value only). */
export const IAM_TEST_SECRET_B = 'groundline-test-secret-B-0123456789abcdefghijklm';

/** The Administrator's password (12 to 64 characters, no email local part). */
export const TEST_PASSWORD = 'violet-harbor-lantern-2026';

/** The Administrator's sign-in email. */
export const ADMIN_EMAIL = 'grace.admin@test.local';

/** The one stored user: an active Administrator with a password. */
export const IAM_ADMIN = Object.freeze({
  id: TEST_USER.admin.id,
  version: 1,
  createdAtIso: START_ISO,
  createdByUserId: null,
  updatedAtIso: START_ISO,
  updatedByUserId: null,
  name: 'Grace Testadmin',
  email: ADMIN_EMAIL,
  role: 'administrator',
  programCodes: Object.freeze([]),
  status: 'active',
  deactivation: null,
  credentialState: Object.freeze({ hasPassword: true, linkedProviders: Object.freeze([]), pendingLink: null }),
});

let hashPromise = null;

/** A cost-4 bcrypt hash of TEST_PASSWORD (IAM's test password cost, set by iamEnv), computed once per test file. */
export function adminPasswordHash() {
  hashPromise ??= bcrypt.hash(TEST_PASSWORD, 4);
  return hashPromise;
}

/** The store document: the platform's empty document plus `users` and an empty `programs`. */
export function buildIamDocument() {
  return buildDocument({ users: [structuredClone(IAM_ADMIN)], programs: [] }, { fixtureCollections: false });
}

/** credentials.json holding the Administrator's entry at sessionEpoch 1. */
export async function buildCredentialsFile() {
  return {
    schemaVersion: 1,
    credentials: [{ userId: IAM_ADMIN.id, passwordHash: await adminPasswordHash(), passwordSetAtIso: START_ISO, sessionEpoch: 1 }],
    identities: [],
    tokens: [],
    signIns: [],
  };
}

/** The stub MDATA sibling: the `programs` collection and `mdata.programByCode`. */
export function createSessionStubMdata() {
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

/**
 * The platform Config for a store at dataPath. GL_ALLOWED_ORIGINS is left
 * unset, so allowedOrigins holds the default Groundline origins.
 */
export function buildIamTestConfig({ dataPath, dir }) {
  const base = loadConfig({ NODE_ENV: 'test', GL_DATA_PATH: dataPath, GL_HOST: '127.0.0.1', GL_PORT: '0', GL_JOBS: 'off' });
  return Object.freeze({ ...base, dataPath, storeDir: dir, host: '127.0.0.1', port: 0, jobsEnabled: false, nodeEnv: 'test' });
}

/** The IAM environment object: the test secret, loopback host and test mode, plus overrides. */
export function iamEnv(overrides = {}) {
  return { NODE_ENV: 'test', GL_HOST: '127.0.0.1', GL_SESSION_SECRET: IAM_TEST_SECRET, GL_TEST_PASSWORD_COST: '4', ...overrides };
}

/**
 * Starts a server with the real IAM component.
 * @param {{
 *   dir?: { dir: string, dataPath: string, cleanup: () => Promise<void> },
 *   env?: object,
 *   fs?: object,
 *   clock?: object,
 * }} [opts] dir: reuse the `temp` of an earlier server (nothing is written
 *   before start); env: overrides of iamEnv(); fs: the adapter given to IAM only.
 */
export async function startIamSessionServer(opts = {}) {
  process.env.NODE_ENV = 'test';
  const reuse = Boolean(opts.dir);
  const temp = opts.dir ?? (await makeTempStoreDir({ prefix: 'groundline-iam-' }));
  const { dir, dataPath } = temp;
  const clock = opts.clock ?? createManualClock(START_ISO);
  const lines = [];
  const logger = createLogger({ sink: (line) => lines.push(line) });
  const notify = createStubNotify();
  const iamComponent = createIamComponent({ env: iamEnv(opts.env), ...(opts.fs ? { fs: opts.fs } : {}) });
  const components = [dataComponent, iamComponent, createSessionStubMdata(), notify.component];
  let server;
  try {
    if (!reuse) {
      await writeStoreFile(dataPath, buildIamDocument());
      await writeSiblingFile(dataPath, 'credentials.json', await buildCredentialsFile());
    }
    const config = buildIamTestConfig({ dataPath, dir });
    server = await createServer({ config, components, clock, timings: TEST_TIMINGS, ulidRandom: seededUlidRandom(7), logger });
  } catch (error) {
    if (!reuse) await temp.cleanup().catch(() => {});
    throw error;
  }
  let closed = false;
  return {
    url: server.url,
    server,
    repo: server.repo,
    runner: server.runner,
    health: server.health,
    clock,
    temp,
    dir,
    dataPath,
    logs: lines,
    /** Closes the server; keepDir leaves the directory for a restart. */
    async close({ keepDir = false } = {}) {
      if (closed) return;
      closed = true;
      try {
        await server.close();
      } finally {
        if (!keepDir) await temp.cleanup();
      }
    },
  };
}

/**
 * Parses Set-Cookie headers into { name, value, attrs, line } where attrs
 * maps a lower-cased attribute name to its value (true for a flag).
 * @param {object} headers lower-cased response headers
 */
export function parseSetCookies(headers) {
  const raw = headers['set-cookie'];
  const list = raw === undefined ? [] : Array.isArray(raw) ? raw : [raw];
  return list.map((line) => {
    const [pair, ...rest] = line.split(';');
    const eq = pair.indexOf('=');
    const attrs = {};
    for (const part of rest) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const i = trimmed.indexOf('=');
      if (i === -1) attrs[trimmed.toLowerCase()] = true;
      else attrs[trimmed.slice(0, i).trim().toLowerCase()] = trimmed.slice(i + 1).trim();
    }
    return { name: pair.slice(0, eq).trim(), value: pair.slice(eq + 1).trim(), attrs, line };
  });
}

/**
 * The session ID and signature inside a signed express-session cookie value
 * (`s:<sid>.<signature>`, URL-encoded).
 */
export function unsignCookieValue(value) {
  const decoded = decodeURIComponent(value);
  if (!decoded.startsWith('s:')) throw new Error(`Not a signed cookie value: ${decoded}`);
  const body = decoded.slice(2);
  const dot = body.lastIndexOf('.');
  return { sid: body.slice(0, dot), signature: body.slice(dot + 1) };
}

/**
 * POST /api/auth/login as a browser on the Groundline Vite origin.
 * @param {string} url server base URL
 * @param {{ email?: string, password?: string, origin?: string, userAgent?: string }} [options]
 */
export function signIn(url, { email = ADMIN_EMAIL, password = TEST_PASSWORD, origin = TEST_ORIGIN, userAgent = 'GroundlineTest/1.0' } = {}) {
  return sendRequest(url, 'POST', '/api/auth/login', {
    headers: { Origin: origin, 'Content-Type': 'application/json', 'User-Agent': userAgent },
    payload: JSON.stringify({ email, password }),
  });
}

/**
 * A GET with a session cookie; expectedUserId adds X-Groundline-Expected-User.
 * @param {string} url
 * @param {string} path
 * @param {{ cookie?: string, expectedUserId?: string }} [options]
 */
export function getWithCookie(url, path, { cookie, expectedUserId } = {}) {
  return sendRequest(url, 'GET', path, {
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      ...(expectedUserId ? { 'X-Groundline-Expected-User': expectedUserId } : {}),
    },
  });
}
