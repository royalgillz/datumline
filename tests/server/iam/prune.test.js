// @vitest-environment node
//
// Tests for IAM's `iam.prune` job (sub-slice 2b): its registration with
// DATA's job runner and what one run removes.
//
// Expected behavior comes from docs/intent/identity-access/identity-access-design.md
// (Sessions, Session store: "`iam.prune` (hourly, DATA's job runner) removes
// expired session records and token entries that expired more than 30 days
// ago"; Credentials Store; Interfaces, Provided: `iam.prune` job, hourly;
// Code modules: `server/iam/prune.js`, the component registers the job) and
// docs/intent/data-platform/data-platform-design.md (Background Job Runner:
// `iam.prune`, IAM, 60 min; Module Map: runner.run(name, trigger) and
// runner.status(name); Test seams, Jobs: with scheduling off, tests run a
// job with runner.run).
//
// The server runs in-process with the real IAM component (iam-pipeline-server
// helper), the manual clock and scheduling off. Sessions are created through
// real sign-ins; whether a session record is still held is observed through
// the session checks: a cookie whose record is gone answers 401 with reason
// `missing`, while an expired record that is still held answers `expired` or
// `idle_expired` and writes `user.session_expired`. Token entries are written
// into credentials.json through IAM's credential writer, and the file is read
// back after the run.
//
// Test data only: every user, token hash and timestamp below is fictional.

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createIamComponent } from '../../../server/components/iam.js';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { createStubNotify } from '../../helpers/server/fixture-component.js';
import {
  auditEventsOf,
  buildPipelineCredentials,
  buildPipelineUserRecord,
  createPipelineStubMdata,
  isoAfterStart,
  PIPELINE_SESSION_SECRET,
  PIPELINE_USERS,
  settle,
  signInUser,
  startPipelineServer,
  writeCredentials,
} from '../../helpers/server/iam-pipeline-server.js';
import { buildDocument } from '../../helpers/server/record-builders.js';
import { testUlid } from '../../helpers/server/seeded-random.js';
import { closeAllTestServers, dataComponent, startTestServer } from '../../helpers/server/test-server.js';
import { START_ISO, START_MS } from '../../helpers/server/timings.js';

const { admin: ADMIN, qas: QAS, qaLead: QA_LEAD, opsLead: OPS_LEAD } = PIPELINE_USERS;

// These tests start an in-process server and sign in through bcrypt, so they
// take the API project's timeouts rather than the server project's 5 s default.
vi.setConfig({ testTimeout: 20_000, hookTimeout: 20_000 });

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const PRUNE_JOB = 'iam.prune';
const MANUAL = Object.freeze({ kind: 'manual' });

afterEach(async () => {
  await closeAllTestServers();
});

function iso(ms) {
  return new Date(ms).toISOString();
}

/** GET /api/auth/me as a background request (moves no idle deadline). */
function me(signedIn) {
  return signedIn.client.expecting(null).background('/api/auth/me');
}

function expectUnauthenticated(res, reason) {
  return expectErrorEnvelope(res, { status: 401, code: 'UNAUTHENTICATED', fields: {}, details: { reason }, exactDetails: true });
}

async function expectSignedIn(signedIn) {
  const res = await me(signedIn);
  expect(res.status).toBe(200);
  expect(res.body.data.user.id).toBe(signedIn.user.id);
}

async function runPrune(server) {
  const record = await server.runner.run(PRUNE_JOB, MANUAL);
  expect(record.name).toBe(PRUNE_JOB);
  expect(record.lastOutcome).not.toBe('failed');
  expect(record.lastError).toBeNull();
  expect(record.failures).toBe(0);
  return record;
}

function allMethodNames(obj) {
  const names = new Set();
  for (let o = obj; o && o !== Object.prototype && o !== Function.prototype; o = Object.getPrototypeOf(o)) {
    for (const name of Object.getOwnPropertyNames(o)) if (name !== 'constructor') names.add(name);
  }
  return names;
}

/** Wraps a component so every platform.job registration it makes is recorded in `jobs`. */
function recordingJobs(component, jobs) {
  return {
    key: component.key,
    register(platform) {
      const view = {};
      for (const name of allMethodNames(platform)) {
        const value = platform[name];
        view[name] = typeof value === 'function' ? value.bind(platform) : value;
      }
      view.job = (spec) => {
        jobs.push(spec);
        return platform.job(spec);
      };
      return component.register(view);
    },
  };
}

/** A token entry of credentials.json (identity-access design, Credentials Store). */
function buildToken(n, { userId = QAS.id, purpose = 'reset', issuedAtMs, expiresAtMs, usedAtIso = null, revokedAtIso = null }) {
  return {
    id: `TKN-${testUlid(900 + n)}`,
    tokenHash: `${String(n).padStart(2, '0')}${'ab'.repeat(31)}`,
    userId,
    purpose,
    issuedAtIso: iso(issuedAtMs),
    issuedByUserId: ADMIN.id,
    expiresAtIso: iso(expiresAtMs),
    usedAtIso,
    revokedAtIso,
  };
}

async function readCredentials(server) {
  return JSON.parse(await readFile(join(server.dir, 'credentials.json'), 'utf8'));
}

describe('registration', () => {
  // @spec IAM-IFACE-007, DATA-JOB-025
  it('registers iam.prune with the job runner, owned by IAM, every 3600000 ms with no commit triggers', async () => {
    const jobs = [];
    const users = Object.values(PIPELINE_USERS);
    const notify = createStubNotify();
    const env = { NODE_ENV: 'test', GL_HOST: '127.0.0.1', GL_SESSION_SECRET: PIPELINE_SESSION_SECRET };
    const iam = recordingJobs(createIamComponent({ env }), jobs);
    const store = buildDocument(
      {
        users: users.map((u) => buildPipelineUserRecord(u)),
        programs: [{ id: 'HAVEN', version: 1, createdAtIso: START_ISO, createdByUserId: null, updatedAtIso: START_ISO, updatedByUserId: null, name: 'Haven', status: 'active' }],
      },
      { fixtureCollections: false },
    );
    const server = await startTestServer({
      components: [dataComponent, iam, createPipelineStubMdata(), notify.component],
      notify,
      store,
      siblingFiles: { 'credentials.json': buildPipelineCredentials(users) },
    });

    const prune = jobs.filter((spec) => spec.name === PRUNE_JOB);
    expect(prune).toHaveLength(1);
    expect(prune[0]).toMatchObject({ name: PRUNE_JOB, owner: 'IAM', everyMs: 3_600_000 });
    expect(prune[0].triggers ?? []).toEqual([]);
    expect(typeof prune[0].run).toBe('function');

    const status = server.runner.status(PRUNE_JOB);
    expect(status).not.toBeNull();
    expect(status.name).toBe(PRUNE_JOB);
    expect(server.runner.statuses().map((r) => r.name)).toContain(PRUNE_JOB);
  });
});

describe('expired session records', () => {
  // @spec IAM-STORE-016
  it('removes session records past their absolute deadline and keeps every live session', async () => {
    const server = await startPipelineServer();
    const qas = await signInUser(server, QAS);
    const admin = await signInUser(server, ADMIN);
    server.clock.set(isoAfterStart(7 * HOUR_MS));
    const lead = await signInUser(server, QA_LEAD);
    const opsLead = await signInUser(server, OPS_LEAD);

    // Sessions from START end at +8 h; sessions from +7 h end at +15 h.
    server.clock.set(isoAfterStart(9 * HOUR_MS));
    await runPrune(server);

    await expectSignedIn(lead);
    await expectSignedIn(opsLead);

    // The expired records are gone, so the session checks find no session at all.
    expectUnauthenticated(await me(qas), 'missing');
    expectUnauthenticated(await me(admin), 'missing');
    await settle();
    expect(await auditEventsOf(server, { action: 'user.session_expired' })).toHaveLength(0);
  });

  // @spec IAM-STORE-016
  it('holds an expired session record until a prune or a request meets it (control without a run)', async () => {
    const server = await startPipelineServer();
    const qas = await signInUser(server, QAS);
    server.clock.set(isoAfterStart(9 * HOUR_MS));

    expectUnauthenticated(await me(qas), 'expired');
    await settle();
    const events = await auditEventsOf(server, { action: 'user.session_expired' });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ entityType: 'user', entityId: QAS.id, details: { expiry: 'absolute' } });
  });

  // @spec IAM-STORE-016
  it('keeps a session whose absolute deadline is 1 ms after the run', async () => {
    const server = await startPipelineServer();
    server.clock.set(iso(START_MS + 1));
    const qas = await signInUser(server, QAS);
    // Deadline is START + 8 h + 1 ms; the run happens 1 ms before it.
    server.clock.set(isoAfterStart(8 * HOUR_MS));
    await runPrune(server);
    await expectSignedIn(qas);
  });

  // @spec IAM-STORE-016
  it('removes session records past their idle deadline when GL_IDLE_TIMEOUT_MINUTES is set, and keeps sessions still within it', async () => {
    const server = await startPipelineServer({ env: { GL_IDLE_TIMEOUT_MINUTES: '15' } });
    const qas = await signInUser(server, QAS);
    server.clock.set(isoAfterStart(10 * MINUTE_MS));
    const admin = await signInUser(server, ADMIN);

    // QAS was last active at START (idle deadline +15 min); the Administrator at +10 min (deadline +25 min).
    server.clock.set(isoAfterStart(20 * MINUTE_MS));
    await runPrune(server);

    await expectSignedIn(admin);
    expectUnauthenticated(await me(qas), 'missing');
    await settle();
    expect(await auditEventsOf(server, { action: 'user.session_expired' })).toHaveLength(0);
  });
});

describe('expired token entries', () => {
  // @spec IAM-STORE-017
  it('removes token entries whose expiresAtIso is more than 30 days in the past and keeps the one exactly 30 days old and every newer one', async () => {
    const server = await startPipelineServer();
    const runAtMs = START_MS + 40 * DAY_MS;

    const removedOld = buildToken(1, { issuedAtMs: runAtMs - 34 * DAY_MS, expiresAtMs: runAtMs - 30 * DAY_MS - 1 });
    const keptExact = buildToken(2, { issuedAtMs: runAtMs - 33 * DAY_MS, expiresAtMs: runAtMs - 30 * DAY_MS });
    const removedUsed = buildToken(3, {
      purpose: 'setup',
      userId: OPS_LEAD.id,
      issuedAtMs: runAtMs - 35 * DAY_MS,
      expiresAtMs: runAtMs - 32 * DAY_MS,
      usedAtIso: iso(runAtMs - 34 * DAY_MS),
    });
    const keptRecent = buildToken(4, { issuedAtMs: runAtMs - 4 * DAY_MS, expiresAtMs: runAtMs - DAY_MS, revokedAtIso: iso(runAtMs - 2 * DAY_MS) });
    const keptLive = buildToken(5, { userId: QA_LEAD.id, issuedAtMs: runAtMs - HOUR_MS, expiresAtMs: runAtMs + 71 * HOUR_MS });
    const tokens = [removedOld, keptExact, removedUsed, keptRecent, keptLive];

    await writeCredentials(
      server,
      (draft) => ({ ...draft, tokens: tokens.map((t) => ({ ...t })) }),
      { action: 'user.setup_link_issued', entityId: QAS.id },
    );
    const before = await readCredentials(server);
    expect(before.tokens.map((t) => t.id)).toEqual(tokens.map((t) => t.id));

    server.clock.set(iso(runAtMs));
    await runPrune(server);

    const after = await readCredentials(server);
    expect(after.tokens).toEqual([keptExact, keptRecent, keptLive]);
    // Nothing else in the file changes.
    expect(after.credentials).toEqual(before.credentials);
    expect(after.identities).toEqual(before.identities);
    expect(after.signIns).toEqual(before.signIns);
    expect(after.schemaVersion).toBe(1);
  });

  // @spec IAM-STORE-017
  it('leaves credentials.json unchanged when no token entry is more than 30 days past its expiry', async () => {
    const server = await startPipelineServer();
    const runAtMs = START_MS + 40 * DAY_MS;
    const keptExact = buildToken(6, { issuedAtMs: runAtMs - 33 * DAY_MS, expiresAtMs: runAtMs - 30 * DAY_MS });
    await writeCredentials(server, (draft) => ({ ...draft, tokens: [{ ...keptExact }] }), { action: 'user.setup_link_issued', entityId: QAS.id });
    const before = await readCredentials(server);

    server.clock.set(iso(runAtMs));
    await runPrune(server);

    expect(await readCredentials(server)).toEqual(before);
  });
});

describe('token removal runs in one writer transaction', () => {
  // @spec IAM-TXN-001, IAM-USER-012, IAM-STORE-017
  it("removes an unused setup token expired over 30 days ago and clears the user's pendingLink in the same commit", async () => {
    const server = await startPipelineServer();
    const runAtMs = START_MS + 40 * DAY_MS;
    const stale = buildToken(7, { purpose: 'setup', userId: QA_LEAD.id, issuedAtMs: runAtMs - 34 * DAY_MS, expiresAtMs: runAtMs - 31 * DAY_MS });

    await writeCredentials(server, (draft) => ({ ...draft, tokens: [{ ...stale }] }), { action: 'user.setup_link_issued', entityId: QA_LEAD.id });
    const before = server.repo.get('users', QA_LEAD.id);
    expect(before.credentialState.pendingLink).toEqual({ purpose: 'setup', expiresAtIso: stale.expiresAtIso });

    server.clock.set(iso(runAtMs));
    const revBefore = server.repo.storeRev();
    await runPrune(server);

    expect((await readCredentials(server)).tokens).toEqual([]);
    const after = server.repo.get('users', QA_LEAD.id);
    expect(after.credentialState.pendingLink).toBeNull();
    expect(after.version).toBe(before.version + 1);
    // One commit carried both the credentials change and the user record change.
    expect(server.repo.storeRev()).toBe(revBefore + 1);
  });
});
