// @vitest-environment node
// API tests (sub-slice 2h, area A3): the server started on a freshly seeded
// store. The seeded Administrator signs in with the password of its archived
// test account (the seed writes the archived hashes through IAM's credential
// writer), and the first rubric an Administrator creates after seeding
// follows L10 and receives code L11.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md
// (Rubric: `code` L<n>, one more than the highest n among all rubric records;
// Starting Data: "The next rubric created after seeding follows L10 and
// receives code L11"; Write Actions and Errors: Create rubric) and
// docs/intent/data-platform/data-platform-design.md (Seed generator step 2,
// sub-steps 2 and 6; Endpoint style: `201` with the action success body).
//
// The store is the master-only seed (masterSeed) at the default PRNG seed and
// anchor, served by the production component list with IAM on the test
// environment (startSeededServer), the manual clock at the anchor.
//
// Test data only: the seeded accounts and their archived passwords are the
// fictional V1.103 test accounts listed in START-HERE.txt.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectActionEnvelope } from '../../helpers/server/assertions.js';
import { prefixedUlidRe, seededAdmin } from '../../helpers/server/seed-a3-store.js';
import { startSeededServer } from '../../helpers/server/seed-a3-server.js';
import { masterSeed, SEED_ACCOUNTS, SEED_HOOK_TIMEOUT_MS } from '../../helpers/server/seed-runner.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

/** The archived Administrator account (START-HERE.txt, fictional test account). */
const ADMIN_ACCOUNT = SEED_ACCOUNTS.find((account) => account.role === 'administrator');
const ADMIN_EMAIL = ADMIN_ACCOUNT.email;
const ADMIN_ARCHIVED_PASSWORD = ADMIN_ACCOUNT.password;

let run;

beforeAll(async () => {
  run = await masterSeed();
}, SEED_HOOK_TIMEOUT_MS);

afterEach(async () => {
  await closeAllTestServers();
});

describe('after seeding: the next rubric code', () => {
  // @spec MDATA-SEED-004
  it('signs the seeded Administrator in with its archived password, and the first rubric it creates receives code L11', async () => {
    const server = await startSeededServer(run);
    const admin = seededAdmin(run.document);

    const session = await server.signInWith(ADMIN_EMAIL, ADMIN_ARCHIVED_PASSWORD);
    expect(session.res.status).toBe(200);
    expect(session.user).toMatchObject({ id: admin.id, email: ADMIN_EMAIL, role: 'administrator' });
    expect(session.client).not.toBeNull();

    expect(server.repo.list('rubrics', { includeDeleted: true }).map((r) => r.code)).toEqual([
      'L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'L7', 'L8', 'L9', 'L10',
    ]);

    const res = await session.client.create('rubrics', { name: 'Post-seed follow-up check' });
    const body = expectActionEnvelope(res, { status: 201 });
    expect(body.data).toMatchObject({ code: 'L11', name: 'Post-seed follow-up check', status: 'active', createdByUserId: admin.id });
    expect(body.data.id).toMatch(prefixedUlidRe('RUB'));
    expect(server.repo.get('rubrics', body.data.id)).toMatchObject({ code: 'L11' });
  });

  // @spec MDATA-SEED-004
  it('allocates L12 to the rubric after L11, so the seeded L1 to L10 are never reused', async () => {
    const server = await startSeededServer(run);
    const session = await server.signInWith(ADMIN_EMAIL, ADMIN_ARCHIVED_PASSWORD);
    expect(session.res.status).toBe(200);

    const first = expectActionEnvelope(await session.client.create('rubrics', { name: 'Post-seed closing check' }), { status: 201 });
    const second = expectActionEnvelope(await session.client.create('rubrics', { name: 'Post-seed escalation check' }), { status: 201 });
    expect([first.data.code, second.data.code]).toEqual(['L11', 'L12']);
    expect(server.repo.list('rubrics', { includeDeleted: true }).map((r) => r.code)).toEqual([
      'L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'L7', 'L8', 'L9', 'L10', 'L11', 'L12',
    ]);
  });
});
