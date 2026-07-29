// @vitest-environment node
// Server startup with IAM's credentials file (sub-slice 2b; identity-access
// design: Credentials Store > Startup validation and Health conditions,
// Self-protection and the last Administrator; data-platform design:
// Startup validation and unavailable mode, Validation severity, System
// Health).
//
// At startup the credentials file is checked against the store:
//   - missing while the store holds users: unavailable mode, with "No
//     credential file at <path>. Stop the server, then copy the newest
//     credential backup (<file>) into place, or run `npm run iam:admin` to
//     create a new credential file.";
//   - unparsable or schema-invalid: unavailable mode, naming the file and the
//     newest credential backup that parses;
//   - a user without an entry: the server starts, an entry with
//     passwordHash null and sessionEpoch 1 is added, and a validation
//     warning names the user;
//   - an orphan entry: kept, with a validation warning;
//   - no usable Administrator: the server starts, logs an error, and health
//     is degraded through the `iam.administrators` condition
//     { noUsableAdministrator: true }.
// IAM's runtime conditions are registered as iam.sessions, iam.signInAudit
// and iam.administrators.
//
// Most tests start the in-process server through startTestServer (temporary
// store, manual clock, seeded ULIDs) with the real IAM component built by
// createIamComponent({ env, fs }) and the stub MDATA sibling of
// helpers/server/iam-test-server.js. The two tests that need credential
// backups on disk before the server starts use startPreparedServer below,
// which calls createServer with the same options startTestServer builds,
// because startTestServer cannot place files under backups/ before it
// starts the server.
// Test data only: every name, email and hash below is fictional.

import fsPromises, { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { createManualClock } from '../../../server/clock.js';
import { createIamComponent } from '../../../server/components/iam.js';
import { loadConfig } from '../../../server/config.js';
import { createLogger } from '../../../server/logger.js';
import { createServer } from '../../../server/server.js';

import { sendRequest } from '../../helpers/server/api-client.js';
import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { createStubNotify } from '../../helpers/server/fixture-component.js';
import {
  createStubMdata,
  credentialsDocument,
  IAM_TEST_ACCOUNTS,
  IAM_TEST_PASSWORD,
  IAM_TEST_PROGRAMS,
  iamTestEnv,
  startIamServer,
  storedUserRecord,
} from '../../helpers/server/iam-test-server.js';
import { buildDocument, sha256Hex } from '../../helpers/server/record-builders.js';
import { seededUlidRandom, testUlid } from '../../helpers/server/seeded-random.js';
import { postLogin, signIn } from '../../helpers/server/session-client.js';
import { makeTempStoreDir, writeStoreFile } from '../../helpers/server/temp-store.js';
import { closeAllTestServers, dataComponent, startTestServer, TEST_ORIGIN } from '../../helpers/server/test-server.js';
import { START_ISO, TEST_TIMINGS } from '../../helpers/server/timings.js';

const ADMIN = IAM_TEST_ACCOUNTS.admin;
const UNSET = IAM_TEST_ACCOUNTS.unset;
const ACCOUNTS = Object.values(IAM_TEST_ACCOUNTS);
const ORPHAN_ID = `USR-${testUlid(77, Date.parse('2026-01-01T00:00:00.000Z'))}`;
const BACKUP_NAME = 'credentials-20261005T130000Z-interval.json';

const prepared = [];

afterEach(async () => {
  await closeAllTestServers();
  const open = prepared.splice(0);
  await Promise.allSettled(open.map((p) => p.close()));
});

function storedProgram(program) {
  return { version: 1, createdAtIso: START_ISO, createdByUserId: null, updatedAtIso: START_ISO, updatedByUserId: null, ...program };
}

function storeFor(accounts) {
  return buildDocument({ users: accounts.map(storedUserRecord), programs: IAM_TEST_PROGRAMS.map(storedProgram) }, { fixtureCollections: false });
}

function iamComponents(env) {
  const notify = createStubNotify();
  return { notify, components: [dataComponent, createIamComponent({ env: iamTestEnv(env), fs: fsPromises }), createStubMdata(), notify.component] };
}

/** Starts through startTestServer with the given credentials.json (null: no file). */
async function startWithCredentials({ accounts = ACCOUNTS, credentials, env } = {}) {
  const { notify, components } = iamComponents(env);
  return startTestServer({
    components,
    notify,
    store: storeFor(accounts),
    siblingFiles: credentials === null ? {} : { 'credentials.json': credentials ?? credentialsDocument(accounts) },
  });
}

/**
 * Starts createServer in a temporary directory prepared by `prepare(temp)`
 * (store file, credentials.json, backups), with the options startTestServer
 * uses: port 0 on 127.0.0.1, scheduling off, the manual clock, seeded ULIDs,
 * the test timings and a capturing logger.
 */
async function startPreparedServer({ accounts = ACCOUNTS, prepare }) {
  const temp = await makeTempStoreDir({ prefix: 'groundline-iam-startup-' });
  const logs = [];
  let server = null;
  const handle = {
    temp,
    logs,
    get url() {
      return server.url;
    },
    get server() {
      return server;
    },
    async close() {
      try {
        if (server) await server.close();
      } finally {
        await temp.cleanup();
      }
    },
  };
  prepared.push(handle);
  await writeStoreFile(temp.dataPath, storeFor(accounts));
  await prepare(temp);
  const base = loadConfig({
    NODE_ENV: 'test',
    GL_DATA_PATH: temp.dataPath,
    GL_HOST: '127.0.0.1',
    GL_PORT: '0',
    GL_JOBS: 'off',
    GL_ALLOWED_ORIGINS: TEST_ORIGIN,
  });
  const config = Object.freeze({
    ...base,
    dataPath: temp.dataPath,
    storeDir: temp.dir,
    host: '127.0.0.1',
    port: 0,
    jobsEnabled: false,
    nodeEnv: 'test',
    allowedOrigins: [TEST_ORIGIN],
  });
  const { components } = iamComponents();
  server = await createServer({
    config,
    components,
    clock: createManualClock(START_ISO),
    timings: TEST_TIMINGS,
    ulidRandom: seededUlidRandom(1),
    logger: createLogger({ sink: (line) => logs.push(line) }),
  });
  return handle;
}

async function writeBackupFile(temp, name, content) {
  await mkdir(join(temp.dir, 'backups'), { recursive: true });
  await writeFile(join(temp.dir, 'backups', name), typeof content === 'string' ? content : JSON.stringify(content), 'utf8');
}

async function getHealth(url) {
  const res = await sendRequest(url, 'GET', '/api/health');
  expect(res.status).toBe(200);
  return res.body;
}

async function expectSignInUnavailable(url) {
  const res = await postLogin({ url }, { email: ADMIN.email, password: IAM_TEST_PASSWORD, origin: TEST_ORIGIN });
  expectErrorEnvelope(res, { status: 503, code: 'STORE_UNAVAILABLE', allowPathInMessage: true });
}

function iamWarnings(server) {
  return server.health.adminView().store.validation.warnings.filter((w) => w.owner === 'IAM');
}

describe('blocking credential file problems', () => {
  // @spec IAM-BOOT-001, IAM-BOOT-006
  it('enters unavailable mode when credentials.json is missing while users exist, naming the path, the newest backup and npm run iam:admin', async () => {
    const started = await startPreparedServer({
      prepare: async (temp) => {
        await writeBackupFile(temp, 'credentials-20261005T120000Z-startup.json', credentialsDocument(ACCOUNTS));
        await writeBackupFile(temp, BACKUP_NAME, credentialsDocument(ACCOUNTS));
      },
    });

    const health = await getHealth(started.url);
    expect(health.status).toBe('unavailable');
    expect(health.reason).toContain(`No credential file at ${join(started.temp.dir, 'credentials.json')}.`);
    expect(health.reason).toContain(`Stop the server, then copy the newest credential backup (${BACKUP_NAME}) into place`);
    expect(health.reason).toContain('npm run iam:admin');
    await expectSignInUnavailable(started.url);
  });

  // @spec IAM-BOOT-002, IAM-BOOT-006
  it('enters unavailable mode for an unparsable credentials.json, naming the file and the newest credential backup that parses', async () => {
    const started = await startPreparedServer({
      prepare: async (temp) => {
        await writeFile(join(temp.dir, 'credentials.json'), '{ "schemaVersion": 1, "credentials": [', 'utf8');
        await writeBackupFile(temp, 'credentials-20261005T120000Z-startup.json', credentialsDocument(ACCOUNTS));
        await writeBackupFile(temp, BACKUP_NAME, credentialsDocument(ACCOUNTS));
        await writeBackupFile(temp, 'credentials-20261005T133000Z-interval.json', '{ "schemaVersion": ');
      },
    });

    const health = await getHealth(started.url);
    expect(health.status).toBe('unavailable');
    expect(health.reason).toContain('credentials.json');
    expect(health.reason).toContain(BACKUP_NAME);
    expect(health.reason).not.toContain('credentials-20261005T133000Z-interval.json');
    await expectSignInUnavailable(started.url);
  });

  // @spec IAM-BOOT-002, IAM-CRED-001
  it('enters unavailable mode for a credentials.json that fails the schema', async () => {
    const bad = credentialsDocument(ACCOUNTS);
    bad.identities.push({
      id: 'IDN-7',
      userId: ADMIN.id,
      provider: 'oidc-test',
      issuer: 'https://idp.test.local',
      tenantId: null,
      subject: 'sub-fictional-schema',
      emailAtLink: ADMIN.email,
      linkedAtIso: START_ISO,
      linkedByUserId: ADMIN.id,
    });
    const server = await startWithCredentials({ credentials: bad });
    const health = await getHealth(server.url);
    expect(health.status).toBe('unavailable');
    expect(health.reason).toContain('credentials.json');
    await expectSignInUnavailable(server.url);
  });
});

describe('entry problems that do not block', () => {
  // @spec IAM-BOOT-003, IAM-BOOT-006, IAM-CRED-008, IAM-CRED-009
  it('starts with a user who has no entry, adds { passwordHash: null, sessionEpoch: 1 } and warns naming that user', async () => {
    const credentials = credentialsDocument(ACCOUNTS.filter((a) => a.key !== 'unset'));
    const server = await startWithCredentials({ credentials });

    const health = await getHealth(server.url);
    expect(health.status).toBe('degraded');
    const warnings = iamWarnings(server);
    expect(warnings.some((w) => JSON.stringify(w).includes(UNSET.id))).toBe(true);
    for (const w of warnings) expect(JSON.stringify(w)).not.toContain(UNSET.email);

    // The added entry grants nothing.
    const refused = await postLogin(server, { email: UNSET.email, password: IAM_TEST_PASSWORD, origin: TEST_ORIGIN });
    expectErrorEnvelope(refused, { status: 401, code: 'INVALID_CREDENTIALS' });

    // The entry is part of the credentials document the next write persists.
    const { client } = await signIn(server, { email: ADMIN.email, password: IAM_TEST_PASSWORD, origin: TEST_ORIGIN });
    expectActionEnvelope(
      await client.create('users', { name: 'Test New Coach', email: 'new.coach@test.local', role: 'ops_personnel', programCodes: ['HAVEN'] }),
      { status: 201 },
    );
    const file = JSON.parse(await readFile(join(server.dir, 'credentials.json'), 'utf8'));
    expect(file.credentials.filter((c) => c.userId === UNSET.id)).toEqual([
      { userId: UNSET.id, passwordHash: null, passwordSetAtIso: null, sessionEpoch: 1 },
    ]);
  });

  // @spec IAM-BOOT-004, IAM-BOOT-006
  it('starts with orphan credentials, identity and token entries, keeps them and warns naming the orphan', async () => {
    const credentials = credentialsDocument(ACCOUNTS);
    credentials.credentials.push({ userId: ORPHAN_ID, passwordHash: null, passwordSetAtIso: null, sessionEpoch: 4 });
    const orphanIdentity = {
      id: `IDN-${testUlid(78)}`,
      userId: ORPHAN_ID,
      provider: 'oidc-test',
      issuer: 'https://idp.test.local',
      tenantId: null,
      subject: 'sub-fictional-orphan',
      emailAtLink: 'gone@test.local',
      linkedAtIso: START_ISO,
      linkedByUserId: ADMIN.id,
    };
    const orphanToken = {
      id: `TKN-${testUlid(79)}`,
      tokenHash: sha256Hex('fictional-orphan-token'),
      userId: ORPHAN_ID,
      purpose: 'setup',
      issuedAtIso: START_ISO,
      issuedByUserId: ADMIN.id,
      expiresAtIso: '2026-10-08T14:00:00.000Z',
      usedAtIso: null,
      revokedAtIso: null,
    };
    credentials.identities.push(orphanIdentity);
    credentials.tokens.push(orphanToken);
    const server = await startWithCredentials({ credentials });

    const health = await getHealth(server.url);
    expect(health.status).toBe('degraded');
    expect(iamWarnings(server).some((w) => JSON.stringify(w).includes(ORPHAN_ID))).toBe(true);

    const { client } = await signIn(server, { email: ADMIN.email, password: IAM_TEST_PASSWORD, origin: TEST_ORIGIN });
    expectActionEnvelope(
      await client.create('users', { name: 'Test New Coach', email: 'new.coach@test.local', role: 'ops_personnel', programCodes: ['HAVEN'] }),
      { status: 201 },
    );
    const file = JSON.parse(await readFile(join(server.dir, 'credentials.json'), 'utf8'));
    expect(file.credentials.filter((c) => c.userId === ORPHAN_ID)).toEqual([
      { userId: ORPHAN_ID, passwordHash: null, passwordSetAtIso: null, sessionEpoch: 4 },
    ]);
    expect(file.identities).toContainEqual(orphanIdentity);
    expect(file.tokens).toContainEqual(orphanToken);
  });
});

describe('no usable Administrator', () => {
  // @spec IAM-BOOT-005, IAM-BOOT-007, IAM-GUARD-002
  it('starts, logs an error and reports health degraded with iam.administrators { noUsableAdministrator: true }', async () => {
    // The only Administrator has no password, just a pending setup token.
    const accounts = ACCOUNTS.map((a) => (a.key === 'admin' ? { ...a, hasPassword: false } : a));
    const credentials = credentialsDocument(accounts);
    credentials.tokens.push({
      id: `TKN-${testUlid(80)}`,
      tokenHash: sha256Hex('fictional-admin-setup-token'),
      userId: ADMIN.id,
      purpose: 'setup',
      issuedAtIso: START_ISO,
      issuedByUserId: ADMIN.id,
      expiresAtIso: '2026-10-08T14:00:00.000Z',
      usedAtIso: null,
      revokedAtIso: null,
    });
    const server = await startWithCredentials({ accounts, credentials });

    const health = await getHealth(server.url);
    expect(health.status).toBe('degraded');
    const condition = server.health.adminView().conditions.find((c) => c.name === 'iam.administrators');
    expect(condition).toMatchObject({ owner: 'IAM', degraded: true, details: { noUsableAdministrator: true } });
    expect(typeof condition.message).toBe('string');
    expect(condition.message).not.toContain('@test.local');
    expect(server.logs.some((line) => line.level === 'error' && /administrator/i.test(line.message))).toBe(true);

    // The server serves requests: another user can still sign in.
    const qas = await signIn(server, { email: IAM_TEST_ACCOUNTS.qas.email, password: IAM_TEST_PASSWORD, origin: TEST_ORIGIN });
    expect(qas.user.id).toBe(IAM_TEST_ACCOUNTS.qas.id);
  });
});

describe('no usable Administrator after a configuration change disables a provider', () => {
  // @spec IAM-BOOT-005, IAM-GUARD-002
  it('starts, logs an error and reports degraded iam.administrators when the Administrator has a password but local is disabled', async () => {
    // A non-loopback IAM host without GL_AUTH_ALLOW_LOCAL disables the local provider.
    const server = await startWithCredentials({ env: { GL_HOST: '0.0.0.0' } });
    const stored = credentialsDocument(ACCOUNTS).credentials.find((c) => c.userId === ADMIN.id);
    expect(typeof stored.passwordHash).toBe('string');

    const health = await getHealth(server.url);
    expect(health.status).toBe('degraded');
    const condition = server.health.adminView().conditions.find((c) => c.name === 'iam.administrators');
    expect(condition).toMatchObject({ owner: 'IAM', degraded: true, details: { noUsableAdministrator: true } });
    expect(server.logs.some((line) => line.level === 'error' && /administrator/i.test(line.message))).toBe(true);

    // The server still serves requests.
    const config = await sendRequest(server.url, 'GET', '/api/auth/config');
    expect(config.status).toBe(200);
    expect(config.body.data).toHaveProperty('demoUsers');
  });

  // @spec IAM-BOOT-005
  it('reports iam.administrators healthy for the same store when GL_AUTH_ALLOW_LOCAL=1 keeps local enabled (control)', async () => {
    const server = await startWithCredentials({ env: { GL_HOST: '0.0.0.0', GL_AUTH_ALLOW_LOCAL: '1' } });
    const condition = server.health.adminView().conditions.find((c) => c.name === 'iam.administrators');
    expect(condition).toMatchObject({ degraded: false, details: { noUsableAdministrator: false } });
    expect(server.logs.some((line) => line.level === 'error' && /administrator/i.test(line.message))).toBe(false);
  });
});

describe('health conditions', () => {
  // @spec IAM-BOOT-007
  it('registers iam.sessions, iam.signInAudit and iam.administrators, all healthy on a consistent store', async () => {
    const server = await startIamServer({ signInAs: null });
    const health = await getHealth(server.url);
    expect(health.status).toBe('ok');

    const conditions = server.health.adminView().conditions.filter((c) => c.owner === 'IAM');
    expect(conditions.map((c) => c.name).sort()).toEqual(['iam.administrators', 'iam.sessions', 'iam.signInAudit']);
    const byName = Object.fromEntries(conditions.map((c) => [c.name, c]));
    expect(byName['iam.sessions']).toMatchObject({ degraded: false, details: { resetAtStartup: false, droppedRecords: 0, failedWrites: 0 } });
    expect(byName['iam.signInAudit']).toMatchObject({ degraded: false, details: { failedWrites: 0 } });
    expect(byName['iam.administrators']).toMatchObject({ degraded: false, details: { noUsableAdministrator: false } });
  });
});
