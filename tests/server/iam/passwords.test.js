// IAM password hashing (server/iam/passwords.js): bcryptjs at cost 12,
// verification of older lower-cost hashes, cost detection, and the fixed
// dummy hash compared when a sign-in has no hash to compare against.
//
// Expected behavior: docs/intent/identity-access/identity-access-design.md,
// Credentials Store ("Hashing: bcryptjs, cost 12") and Sign-in, Local accounts
// (dummy-hash comparison; a cost below 12 verifies normally and is upgraded).
//
// Module contract (identity-access design, Code modules, `server/iam/passwords.js`:
// "bcrypt hashing at cost 12, verification, cost detection and the fixed dummy
// hash"; the design does not name the exports, so these tests fix them as):
//   - `hashPassword(password) -> Promise<string>`: a bcrypt hash at cost 12;
//   - `verifyPassword(password, hash | null) -> Promise<boolean>`: true when the
//     password matches `hash`; when `hash` is null it still runs an
//     asynchronous bcrypt comparison against `DUMMY_HASH` and resolves false;
//   - `costOf(hash) -> number`: the bcrypt cost recorded in the hash;
//   - `DUMMY_HASH`: a fixed cost-12 bcrypt hash.
// The comparison is observed through a pass-through spy on bcryptjs, so the
// tests hold whether the module imports bcryptjs by name or by default.
//
// Final location: tests/server/iam/passwords.test.js (Vitest project "server").
// Test data only: every password below is fictional.
import { beforeEach, describe, expect, it, vi } from 'vitest';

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

import { hashSync } from 'bcryptjs';

import { costOf, DUMMY_HASH, hashPassword, verifyPassword } from '../../../server/iam/passwords.js';

const PASSWORD = 'Harbor-Lantern-Quilt-42';
const OTHER_PASSWORD = 'Wrong-Pebble-Orchard-93';
const COST_12_RE = /^\$2[ab]\$12\$[./A-Za-z0-9]{53}$/;

beforeEach(() => {
  bcryptSpy.calls.length = 0;
});

describe('server/iam/passwords.js', () => {
  // @spec IAM-PWD-001
  it('hashes a new password with bcrypt at cost 12', async () => {
    const hash = await hashPassword(PASSWORD);

    expect(hash.startsWith('$2b$12$') || hash.startsWith('$2a$12$')).toBe(true);
    expect(hash).toMatch(COST_12_RE);
    expect(costOf(hash)).toBe(12);
    await expect(verifyPassword(PASSWORD, hash)).resolves.toBe(true);
    await expect(verifyPassword(OTHER_PASSWORD, hash)).resolves.toBe(false);
  }, 20_000);

  // @spec IAM-PWD-001
  it('salts every hash, so two hashes of one password differ and both verify', async () => {
    const first = await hashPassword(PASSWORD);
    const second = await hashPassword(PASSWORD);

    expect(first).not.toBe(second);
    await expect(verifyPassword(PASSWORD, first)).resolves.toBe(true);
    await expect(verifyPassword(PASSWORD, second)).resolves.toBe(true);
  }, 20_000);

  // @spec IAM-LOGIN-021, IAM-LOGIN-022
  it('verifies an archived cost-10 hash as a normal match and reports its cost as 10', async () => {
    const archived = hashSync(PASSWORD, 10);

    expect(archived).toMatch(/^\$2[ab]\$10\$/);
    expect(costOf(archived)).toBe(10);
    await expect(verifyPassword(PASSWORD, archived)).resolves.toBe(true);
    await expect(verifyPassword(OTHER_PASSWORD, archived)).resolves.toBe(false);
  }, 20_000);

  // @spec IAM-LOGIN-007
  it('keeps a fixed dummy hash at cost 12', () => {
    expect(typeof DUMMY_HASH).toBe('string');
    expect(DUMMY_HASH).toMatch(COST_12_RE);
    expect(costOf(DUMMY_HASH)).toBe(12);
  });

  // @spec IAM-LOGIN-007
  it('runs a bcrypt comparison against the dummy hash when there is no hash, and resolves false', async () => {
    await expect(verifyPassword(PASSWORD, null)).resolves.toBe(false);

    expect(bcryptSpy.calls).toEqual([[PASSWORD, DUMMY_HASH]]);
  }, 20_000);

  // @spec IAM-LOGIN-007
  it('compares against the stored hash, not the dummy, when a hash exists', async () => {
    const stored = hashSync(PASSWORD, 10);
    bcryptSpy.calls.length = 0;

    await expect(verifyPassword(OTHER_PASSWORD, stored)).resolves.toBe(false);

    expect(bcryptSpy.calls).toEqual([[OTHER_PASSWORD, stored]]);
  }, 20_000);
});
