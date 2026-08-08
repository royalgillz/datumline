// @vitest-environment node
// The last-Administrator guard on deactivation and role change, proven at
// the service level (sub-slice 10b, area B4; identity-access design: User
// Records and Lifecycle > Self-protection and the last Administrator,
// Actions "Edit" and "Deactivate"; IAM-TXN-002; decision G234).
//
// A usable Administrator has role `administrator`, status `active` and a
// password hash while the `local` provider is enabled (or a linked identity
// for an enabled provider). A deactivation, or a role change away from
// `administrator`, that would leave no usable Administrator is refused with
// `409 LAST_ADMINISTRATOR`. The guard runs inside the writer transaction
// against committed state, so when two changes that together would leave no
// usable Administrator arrive at the same moment, the writer applies the
// first and refuses the second.
//
// Why service level (G234): over HTTP the acting Administrator is never the
// target (self-change is refused) and always has a password (they signed
// in), so sequential API calls can never reach the guard. These tests take
// IAM's registered `users.deactivate` and `users.update` handlers from the
// assembled registry (a probe component reads `platform.actionFor` and the
// provided `iam.buildActor`) and run each in its own `repo.transact` on the
// real server's writer queue, as DATA's action entry does after its own
// checks: the handler receives `{ input, record, actor, targetId }` and a
// `tx` whose `update` of the target carries the request's `baseVersion`.
// The action entry's Actor rebuild (a deactivated actor is 401) is not part
// of these runs, which is what lets two Administrators deactivate each other
// and leaves the guard as the only rule that can refuse the second.
//
// Fixtures: the IAM test accounts plus a second Administrator, ADMIN2, who
// has a password in the usable variant and no password (passwordHash null,
// so not usable) in the other. The store is prepared once through
// prepareEvalStore (the real MDATA, SLA and EVAL components; no evaluations
// or SLA attempts, so no access change below has open work and
// `confirmedOpenWorkIds` is `[]`) and a fresh server is started for each
// test with startEvalServer.
//
// Final location: tests/server/iam/last-administrator-guard.test.js (Vitest project "server").
// Test data only: every name and email below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { prepareEvalStore, startEvalServer } from '../../helpers/server/eval-test-server.js';
import { IAM_TEST_ACCOUNTS, storedUserRecord } from '../../helpers/server/iam-test-server.js';
import { testUlid } from '../../helpers/server/seeded-random.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const LONG = 120_000;
const ADMIN = IAM_TEST_ACCOUNTS.admin;

const ADMIN2 = Object.freeze({
  key: 'admin2',
  id: `USR-${testUlid(101, Date.parse('2026-01-03T00:00:00.000Z'))}`,
  name: 'Test Second Administrator',
  email: 'admin2@test.local',
  role: 'administrator',
  programCodes: Object.freeze([]),
  status: 'active',
  hasPassword: true,
});
const ADMIN2_NO_PASSWORD = Object.freeze({ ...ADMIN2, hasPassword: false });

const USABLE_ACCOUNTS = Object.freeze([...Object.values(IAM_TEST_ACCOUNTS), ADMIN2]);
const NO_PASSWORD_ACCOUNTS = Object.freeze([...Object.values(IAM_TEST_ACCOUNTS), ADMIN2_NO_PASSWORD]);

let prepared;

beforeAll(async () => {
  prepared = await prepareEvalStore({ accounts: [...USABLE_ACCOUNTS] });
}, LONG);

afterEach(async () => {
  await closeAllTestServers();
});

/** A component that keeps its platform, to read IAM's registered handlers and provided functions. */
function createProbe() {
  const probe = { platform: null };
  probe.component = {
    key: 'probe',
    register(platform) {
      probe.platform = platform;
    },
  };
  return probe;
}

async function startGuardServer(accounts) {
  const probe = createProbe();
  const document = structuredClone(prepared.document);
  document.users = accounts.map(storedUserRecord);
  const server = await startEvalServer({ document, accounts: [...accounts], signIn: [], extraComponents: [probe.component] });
  return { server, probe };
}

/**
 * Runs one IAM user action's handler in its own writer transaction, acting
 * as `actorAccount` on `targetId`, with the target's committed version as
 * baseVersion read when the call is made. Resolves to the repo.transact
 * result or rejects with the handler's error.
 */
function runUserAction({ server, probe }, { name, actorAccount, targetId, input }) {
  const action = probe.platform.actionFor('users', name);
  if (!action) throw new Error(`IAM registers no users.${name} action.`);
  const buildActor = probe.platform.provided('iam.buildActor');
  const actor = buildActor(server.repo.get('users', actorAccount.id), { sessionId: null, provider: 'local' });
  const fullInput = { baseVersion: server.repo.get('users', targetId).version, ...input };
  return server.repo.transact(
    async (tx) => {
      const record = tx.get('users', targetId);
      const update = (collection, id, next, options = {}) =>
        tx.update(collection, id, next, collection === 'users' && id === targetId && options?.baseVersion == null ? { ...options, baseVersion: fullInput.baseVersion } : options);
      const handlerTx = Object.create(tx, { update: { value: update, enumerable: true } });
      return action.handler(handlerTx, { input: fullInput, record, actor, targetId });
    },
    { actor: { ...actor }, source: 'user', requestId: `guard-${name}-${actorAccount.key}-${targetId}` },
  );
}

const deactivate = (ctx, actorAccount, target) =>
  runUserAction(ctx, { name: 'deactivate', actorAccount, targetId: target.id, input: { reason: 'Fictional guard test.', confirmedOpenWorkIds: [] } });

const demote = (ctx, actorAccount, target) =>
  runUserAction(ctx, { name: 'update', actorAccount, targetId: target.id, input: { role: 'qa_lead', programCodes: ['HAVEN'], confirmedOpenWorkIds: [] } });

function expectLastAdministrator(error) {
  expect(error).toMatchObject({ code: 'LAST_ADMINISTRATOR', status: 409 });
}

describe('deactivation', () => {
  // @spec IAM-GUARD-003
  it('refuses with 409 LAST_ADMINISTRATOR a deactivation that would leave only an Administrator without a password, and writes nothing', async () => {
    const ctx = await startGuardServer(NO_PASSWORD_ACCOUNTS);
    const revBefore = ctx.server.repo.storeRev();
    const adminBefore = ctx.server.repo.get('users', ADMIN.id);
    const documentBefore = await ctx.server.readDocument();

    const error = await deactivate(ctx, ADMIN2_NO_PASSWORD, ADMIN).then(
      () => null,
      (e) => e,
    );
    expectLastAdministrator(error);
    expect(ctx.server.repo.storeRev()).toBe(revBefore);
    expect(ctx.server.repo.get('users', ADMIN.id)).toEqual(adminBefore);
    expect((await ctx.server.readDocument()).auditEvents).toEqual(documentBefore.auditEvents);
  }, LONG);

  // @spec IAM-GUARD-003
  it('applies the same deactivation while another usable Administrator remains', async () => {
    const ctx = await startGuardServer(USABLE_ACCOUNTS);
    await deactivate(ctx, ADMIN2, ADMIN);
    expect(ctx.server.repo.get('users', ADMIN.id)).toMatchObject({ status: 'inactive', deactivation: { byUserId: ADMIN2.id } });
  }, LONG);
});

describe('role change away from administrator', () => {
  // @spec IAM-GUARD-004
  it('refuses with 409 LAST_ADMINISTRATOR a role change that would leave only an Administrator without a password, and writes nothing', async () => {
    const ctx = await startGuardServer(NO_PASSWORD_ACCOUNTS);
    const revBefore = ctx.server.repo.storeRev();
    const adminBefore = ctx.server.repo.get('users', ADMIN.id);

    const error = await demote(ctx, ADMIN2_NO_PASSWORD, ADMIN).then(
      () => null,
      (e) => e,
    );
    expectLastAdministrator(error);
    expect(ctx.server.repo.storeRev()).toBe(revBefore);
    expect(ctx.server.repo.get('users', ADMIN.id)).toEqual(adminBefore);
  }, LONG);

  // @spec IAM-GUARD-004
  it('applies the same role change while another usable Administrator remains', async () => {
    const ctx = await startGuardServer(USABLE_ACCOUNTS);
    await demote(ctx, ADMIN2, ADMIN);
    expect(ctx.server.repo.get('users', ADMIN.id)).toMatchObject({ role: 'qa_lead', programCodes: ['HAVEN'], status: 'active' });
  }, LONG);
});

describe('concurrent changes', () => {
  // @spec IAM-GUARD-006, IAM-GUARD-003
  it('applies the first of two Administrators deactivating each other at the same moment and refuses the second with 409 LAST_ADMINISTRATOR', async () => {
    const ctx = await startGuardServer(USABLE_ACCOUNTS);
    const revBefore = ctx.server.repo.storeRev();
    const auditBefore = ctx.server.auditEvents().length;

    // Both calls read their baseVersion and actor before either commits, then queue on the writer.
    const results = await Promise.allSettled([deactivate(ctx, ADMIN, ADMIN2), deactivate(ctx, ADMIN2, ADMIN)]);

    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
    expectLastAdministrator(results[1].reason);

    expect(ctx.server.repo.storeRev()).toBe(revBefore + 1);
    expect(ctx.server.repo.get('users', ADMIN2.id).status).toBe('inactive');
    expect(ctx.server.repo.get('users', ADMIN.id)).toMatchObject({ status: 'active', role: 'administrator', deactivation: null });
    const appended = ctx.server.auditEvents().slice(auditBefore);
    expect(appended.map((e) => [e.action, e.entityId])).toEqual([['user.deactivated', ADMIN2.id]]);
  }, LONG);

  // @spec IAM-GUARD-006, IAM-GUARD-004
  it('applies a deactivation and refuses a concurrent role change that together would leave no usable Administrator', async () => {
    const ctx = await startGuardServer(USABLE_ACCOUNTS);
    const revBefore = ctx.server.repo.storeRev();

    const results = await Promise.allSettled([deactivate(ctx, ADMIN2, ADMIN), demote(ctx, ADMIN, ADMIN2)]);

    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
    expectLastAdministrator(results[1].reason);
    expect(ctx.server.repo.storeRev()).toBe(revBefore + 1);
    expect(ctx.server.repo.get('users', ADMIN.id).status).toBe('inactive');
    expect(ctx.server.repo.get('users', ADMIN2.id)).toMatchObject({ role: 'administrator', status: 'active' });
  }, LONG);
});
