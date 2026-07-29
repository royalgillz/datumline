// Sign-in throttling on POST /api/auth/login: per normalized email (10) and
// per client IP (30) failed attempts in a rolling 15 minutes, 429
// RATE_LIMITED with details.retryAfterSec and Retry-After, cleared per email
// by a success, not counting ACCOUNT_INACTIVE, kept in memory only.
//
// Expected behavior: docs/intent/identity-access/identity-access-design.md,
// Sign-in, Local accounts ("Rate limiting", and the sequence: the limiter is
// checked before the user lookup); docs/intent/data-platform/data-platform-design.md,
// Shared conventions, Error envelope (`RATE_LIMITED`).
//
// The manual clock stays at START_ISO, so every failure is recorded at the
// same instant and the oldest one leaves the window 900 s later. All requests
// come from 127.0.0.1. The bcrypt comparison is observed through a
// pass-through spy on bcryptjs (see tests/api/iam/login.test.js).
//
// Final location: tests/api/iam/login-rate-limit.test.js (Vitest project "api").
// Test data only: every name, email and password is fictional.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const bcryptSpy = vi.hoisted(() => ({ calls: [] }));

vi.mock('bcryptjs', async (importOriginal) => {
  const actual = await importOriginal();
  const compare = (password, hash, ...rest) => {
    bcryptSpy.calls.push([password, hash]);
    return actual.compare(password, hash, ...rest);
  };
  const compareSync = (password, hash) => {
    bcryptSpy.calls.push([password, hash]);
    return actual.compareSync(password, hash);
  };
  return { ...actual, compare, compareSync, default: { ...actual.default, compare, compareSync } };
});

import { createManualClock } from '../../../server/clock.js';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';
import { removeWithRetry } from '../../helpers/server/temp-store.js';
import { START_ISO } from '../../helpers/server/timings.js';
import { auditEventsOf, PASSWORD, sessionCookieOf, signIn, startIamServer, WRONG_PASSWORD } from '../../helpers/server/iam-login-server.js';

const LONG = 120_000;

async function failTimes(server, count, email, password = WRONG_PASSWORD) {
  for (let i = 0; i < count; i += 1) {
    const res = await signIn(server, email, password);
    expectErrorEnvelope(res, { status: 401, code: 'INVALID_CREDENTIALS' });
  }
}

function expectRateLimited(res, retryAfterSec) {
  const error = expectErrorEnvelope(res, { status: 429, code: 'RATE_LIMITED' });
  expect(error.details.retryAfterSec).toBe(retryAfterSec);
  expect(res.headers['retry-after']).toBe(String(retryAfterSec));
  expect(sessionCookieOf(res)).toBeNull();
  return error;
}

beforeEach(() => {
  bcryptSpy.calls.length = 0;
});

afterEach(async () => {
  await closeAllTestServers();
});

describe('POST /api/auth/login, rate limiting', () => {
  // @spec IAM-RATE-001, IAM-RATE-003, DATA-ERR-022, IAM-LOGIN-002, IAM-LOGIN-011
  it('answers 429 RATE_LIMITED with details.retryAfterSec and Retry-After after 10 wrong passwords, before any lookup or comparison', async () => {
    const server = await startIamServer();
    await failTimes(server, 10, 'admin@test.local');
    expect(await auditEventsOf(server, 'user.sign_in_failed')).toHaveLength(10);
    bcryptSpy.calls.length = 0;

    // Even the correct password is refused while the email is limited.
    const res = await signIn(server, 'admin@test.local', PASSWORD);

    expectRateLimited(res, 900);
    expect(bcryptSpy.calls).toEqual([]);
    expect(await auditEventsOf(server, 'user.sign_in_failed')).toHaveLength(10);
    expect(await auditEventsOf(server, 'user.signed_in')).toHaveLength(0);
  }, LONG);

  // @spec IAM-LOGIN-001, IAM-RATE-001
  it('counts every spelling of one email against one normalized counter', async () => {
    const server = await startIamServer();
    const spellings = ['admin@test.local', ' Admin@Test.Local ', 'ADMIN@TEST.LOCAL', '\tadmin@test.local', 'Admin@test.local'];
    for (let i = 0; i < 10; i += 1) {
      const res = await signIn(server, spellings[i % spellings.length], WRONG_PASSWORD);
      expectErrorEnvelope(res, { status: 401, code: 'INVALID_CREDENTIALS' });
    }

    expectRateLimited(await signIn(server, 'admin@test.local', WRONG_PASSWORD), 900);
    expectRateLimited(await signIn(server, ' ADMIN@test.LOCAL', PASSWORD), 900);
  }, LONG);

  // @spec IAM-RATE-001
  it('limits only the email that failed: another account still signs in', async () => {
    const server = await startIamServer();
    await failTimes(server, 10, 'admin@test.local');

    const other = await signIn(server, 'archived@test.local', PASSWORD);

    expect(other.status).toBe(200);
  }, LONG);

  // @spec IAM-RATE-002, IAM-RATE-004, DATA-ERR-022
  it('limits the client IP after 30 failures across different emails, even for a correct password', async () => {
    const server = await startIamServer();
    for (let i = 0; i < 30; i += 1) {
      const res = await signIn(server, `nobody${String(i).padStart(2, '0')}@test.local`, WRONG_PASSWORD);
      expectErrorEnvelope(res, { status: 401, code: 'INVALID_CREDENTIALS' });
    }

    expectRateLimited(await signIn(server, 'admin@test.local', PASSWORD), 900);
  }, LONG);

  // @spec IAM-RATE-006
  it('does not count ACCOUNT_INACTIVE outcomes as failures', async () => {
    const server = await startIamServer();
    for (let i = 0; i < 12; i += 1) {
      const res = await signIn(server, 'inactive@test.local', PASSWORD);
      expectErrorEnvelope(res, { status: 403, code: 'ACCOUNT_INACTIVE' });
    }

    // Twelve inactive answers left the counter at 0: nine wrong passwords are still 401.
    await failTimes(server, 9, 'inactive@test.local');
    const last = await signIn(server, 'inactive@test.local', PASSWORD);
    expectErrorEnvelope(last, { status: 403, code: 'ACCOUNT_INACTIVE' });
  }, LONG);

  // @spec IAM-RATE-005
  it('clears the per-email counter on a successful sign-in', async () => {
    const server = await startIamServer();
    await failTimes(server, 9, 'admin@test.local');
    const ok = await signIn(server, 'admin@test.local', PASSWORD);
    expect(ok.status).toBe(200);

    // Without the clear, the tenth failure below would be the 11th overall and limited.
    await failTimes(server, 10, 'admin@test.local');

    expectRateLimited(await signIn(server, 'admin@test.local', WRONG_PASSWORD), 900);
  }, LONG);

  // @spec IAM-RATE-008
  it('evaluates sign-in normally again once the window has passed, with no permanent lock', async () => {
    const server = await startIamServer();
    await failTimes(server, 10, 'admin@test.local');
    expectRateLimited(await signIn(server, 'admin@test.local', PASSWORD), 900);

    server.clock.advance(15 * 60 * 1000 + 1000);

    const res = await signIn(server, 'admin@test.local', PASSWORD);
    expect(res.status).toBe(200);
  }, LONG);

  // @spec IAM-RATE-007
  it('keeps counters in memory only: a restart on the same files clears them', async () => {
    const first = await startIamServer({ keepDir: true });
    const dir = first.dir;
    await failTimes(first, 10, 'admin@test.local');
    expectRateLimited(await signIn(first, 'admin@test.local', PASSWORD), 900);
    await first.close();

    const store = JSON.parse(await readFile(join(dir, 'data.json'), 'utf8'));
    const siblingFiles = { 'credentials.json': JSON.parse(await readFile(join(dir, 'credentials.json'), 'utf8')) };
    try {
      siblingFiles['sessions.json'] = JSON.parse(await readFile(join(dir, 'sessions.json'), 'utf8'));
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
    await removeWithRetry(dir);

    // The restarted process runs one minute later, still inside the 15-minute
    // window, so only the restart can clear the counters. A process restarted
    // at the same instant with the same seeded ULID randomness would allocate
    // the IDs the first process already stored, which a real restart (fresh
    // crypto randomness, a later clock) never does.
    const restartClock = createManualClock(new Date(Date.parse(START_ISO) + 60_000).toISOString());
    const second = await startIamServer({ store, siblingFiles, clock: restartClock });
    expect(await auditEventsOf(second, 'user.sign_in_failed')).toHaveLength(10);

    const res = await signIn(second, 'admin@test.local', PASSWORD);

    expect(res.status).toBe(200);
  }, LONG);
});
