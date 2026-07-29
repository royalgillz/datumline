// Unit tests for IAM's in-transaction directory reads in server/iam/directory.js
// (sub-slice 2b): `userById(tx, id)` and
// `activeUsersWithRole(tx, roleKey, programCode)`.
//
// Expected behavior comes from docs/intent/identity-access/identity-access-design.md:
//   - Interfaces, Provided: `activeUsersWithRole(tx, roleKey, programCode)` and
//     `userById(tx, id)`, used by NOTIF and SLA, read the user records as they
//     stand in `tx`, including `status`, so a user commit and the work it
//     triggers in the same transaction see the same state;
//   - Decisions & Alternatives, "Directory reads for NOTIF and SLA": reading
//     the committed store instead would resolve recipients against access the
//     same commit just changed.
//
// The tests run the functions inside a real `repo.transact` on the memory
// store (buildRepoOnly), with a small test component that registers the
// `users` collection, so a change made earlier in the same transaction and not
// yet committed is what the functions must see.
//
// These tests fix one shape the designs leave open: `activeUsersWithRole`
// resolves to an array of user records (compared here by ID, in any order),
// and `userById` resolves to the user record or null. Results are awaited, so
// a synchronous or asynchronous implementation both pass.
//
// Test data only: every name and email below is fictional.
//
// Vitest project 'server' (node environment).

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { activeUsersWithRole, directory, userById } from '../../../server/iam/directory.js';
import { createStubIam, createStubNotify } from '../../helpers/server/fixture-component.js';
import { buildDocument } from '../../helpers/server/record-builders.js';
import { testUlid } from '../../helpers/server/seeded-random.js';
import { directoryFrom } from '../../helpers/server/sla-owner-fixtures.js';
import { buildRepoOnly, dataComponent } from '../../helpers/server/test-server.js';
import { START_ISO } from '../../helpers/server/timings.js';

const USERS_MS = Date.parse('2026-01-01T00:00:00.000Z');
const SYSTEM_OPTS = Object.freeze({ actor: { system: true, jobName: null }, source: 'system' });

function uid(n) {
  return `USR-${testUlid(n, USERS_MS)}`;
}

function userRecord({ n, name, role, programCodes, status = 'active' }) {
  return {
    id: uid(n),
    version: 1,
    createdAtIso: START_ISO,
    createdByUserId: null,
    updatedAtIso: START_ISO,
    updatedByUserId: null,
    name,
    email: `user${n}@test.local`,
    role,
    programCodes,
    status,
    deactivation: status === 'inactive' ? { atIso: START_ISO, byUserId: uid(1), reason: null } : null,
    credentialState: { hasPassword: true, linkedProviders: [], pendingLink: null },
  };
}

const ADMIN = userRecord({ n: 1, name: 'Test Administrator', role: 'administrator', programCodes: [] });
const LEAD_HAVEN = userRecord({ n: 2, name: 'Test Lead Haven', role: 'qa_lead', programCodes: ['HAVEN'] });
const LEAD_BOTH = userRecord({ n: 3, name: 'Test Lead Both', role: 'qa_lead', programCodes: ['HAVEN', 'OTHER'] });
const LEAD_OTHER = userRecord({ n: 4, name: 'Test Lead Other', role: 'qa_lead', programCodes: ['OTHER'] });
const LEAD_INACTIVE = userRecord({ n: 5, name: 'Test Lead Inactive', role: 'qa_lead', programCodes: ['HAVEN'], status: 'inactive' });
const QAS_HAVEN = userRecord({ n: 6, name: 'Test QAS Haven', role: 'qas', programCodes: ['HAVEN'] });
const LEAD_NO_PROGRAM = userRecord({ n: 7, name: 'Test Lead Unassigned', role: 'qa_lead', programCodes: [] });

const ALL_USERS = [ADMIN, LEAD_HAVEN, LEAD_BOTH, LEAD_OTHER, LEAD_INACTIVE, QAS_HAVEN, LEAD_NO_PROGRAM];

/** A test component that registers the `users` collection the directory reads. */
const usersComponent = {
  key: 'usersfixture',
  register(platform) {
    platform.prefix('USR', { owner: 'IAM', record: 'User' });
    platform.collection('users', {
      owner: 'IAM',
      schema: z.looseObject({
        id: z.string(),
        version: z.number().int().min(1),
        createdAtIso: z.string(),
        createdByUserId: z.string().nullable(),
        updatedAtIso: z.string(),
        updatedByUserId: z.string().nullable(),
        role: z.string(),
        status: z.enum(['active', 'inactive']),
        programCodes: z.array(z.string()),
      }),
      idKind: 'USR',
      softDelete: false,
      appendOnly: false,
      appendOnlyArrays: [],
      immutableElements: {},
      naturalKeys: ['email'],
      references: {},
      reads: false,
    });
  },
};

async function buildRepo(users = ALL_USERS) {
  const iam = createStubIam();
  const notify = createStubNotify();
  return buildRepoOnly({
    registryComponents: [dataComponent, iam.component, notify.component, usersComponent],
    document: buildDocument({ users: structuredClone(users) }, { fixtureCollections: false }),
    notifyHook: notify.notify,
  });
}

async function idsOf(resultPromise) {
  const result = await resultPromise;
  expect(Array.isArray(result)).toBe(true);
  return result.map((u) => u.id).sort();
}

class Abort extends Error {}

describe('userById', () => {
  // @spec IAM-IFACE-005
  it('returns the user record as it stands in tx, status included, and null for an unknown ID', async () => {
    const { repo } = await buildRepo();
    let found;
    let inactive;
    let missing;
    await repo.transact(async (tx) => {
      found = await userById(tx, LEAD_HAVEN.id);
      inactive = await userById(tx, LEAD_INACTIVE.id);
      missing = await userById(tx, uid(99));
    }, SYSTEM_OPTS);
    expect(found).toMatchObject({ id: LEAD_HAVEN.id, role: 'qa_lead', status: 'active', programCodes: ['HAVEN'] });
    expect(inactive).toMatchObject({ id: LEAD_INACTIVE.id, status: 'inactive' });
    expect(missing).toBeNull();
  });

  // @spec IAM-IFACE-005
  it('sees a status change made earlier in the same transaction before it commits', async () => {
    const { repo } = await buildRepo();
    let inTx;
    let committedDuringTx;
    await expect(
      repo.transact(async (tx) => {
        const next = structuredClone(await tx.get('users', LEAD_HAVEN.id));
        next.status = 'inactive';
        next.deactivation = { atIso: START_ISO, byUserId: ADMIN.id, reason: null };
        await tx.update('users', LEAD_HAVEN.id, next, {});
        inTx = await userById(tx, LEAD_HAVEN.id);
        committedDuringTx = repo.get('users', LEAD_HAVEN.id);
        throw new Abort('Abort so nothing commits.');
      }, SYSTEM_OPTS),
    ).rejects.toBeInstanceOf(Abort);
    expect(inTx.status).toBe('inactive');
    expect(committedDuringTx.status).toBe('active');
    expect(repo.get('users', LEAD_HAVEN.id).status).toBe('active');
  });
});

describe('directory', () => {
  // identity-access design, Interfaces > Provided: `directory(tx)`, every user as `{ id, name, role, status, programCodes }`.
  // @spec IAM-IFACE-010
  it('returns every user, inactive and unassigned ones included, in the directory shape SLA takes', async () => {
    const { repo } = await buildRepo();
    let result;
    await repo.transact(async (tx) => {
      result = await directory(tx);
    }, SYSTEM_OPTS);
    const byId = (a, b) => (a.id < b.id ? -1 : 1);
    expect([...result].sort(byId)).toEqual([...directoryFrom(ALL_USERS)].sort(byId));
    for (const entry of result) expect(Object.keys(entry).sort()).toEqual(['id', 'name', 'programCodes', 'role', 'status']);
  });

  // @spec IAM-IFACE-010
  it('reads the users as they stand in tx, before the commit', async () => {
    const { repo } = await buildRepo();
    let entry;
    await expect(
      repo.transact(async (tx) => {
        const next = structuredClone(await tx.get('users', LEAD_HAVEN.id));
        next.status = 'inactive';
        next.deactivation = { atIso: START_ISO, byUserId: ADMIN.id, reason: null };
        next.programCodes = ['OTHER'];
        await tx.update('users', LEAD_HAVEN.id, next, {});
        entry = (await directory(tx)).find((u) => u.id === LEAD_HAVEN.id);
        throw new Abort('Abort so nothing commits.');
      }, SYSTEM_OPTS),
    ).rejects.toBeInstanceOf(Abort);
    expect(entry).toEqual({ id: LEAD_HAVEN.id, name: LEAD_HAVEN.name, role: 'qa_lead', status: 'inactive', programCodes: ['OTHER'] });
  });
});

describe('the stub IAM sibling of the platform tests', () => {
  /** The functions a component provides, by name, from its register(platform) call. */
  function providedBy(component) {
    const provided = new Map();
    const platform = new Proxy({}, { get: (_, name) => (name === 'provide' ? (key, fn) => provided.set(key, fn) : () => {}) });
    component.register(platform);
    return provided;
  }

  // tests/helpers/server/fixture-component.js createStubIam: provides `iam.directory` as the real IAM does, so a
  // stub-IAM assembly that runs `sla.scan` starts.
  // @spec IAM-IFACE-010
  it('provides iam.directory with every stub user, inactive ones included, in the directory shape', async () => {
    const iam = createStubIam({ users: ALL_USERS });
    const stubDirectory = providedBy(iam.component).get('iam.directory');
    expect(typeof stubDirectory).toBe('function');
    const byId = (a, b) => (a.id < b.id ? -1 : 1);
    expect([...(await stubDirectory({}))].sort(byId)).toEqual([...directoryFrom(ALL_USERS)].sort(byId));

    iam.setUser({ ...LEAD_HAVEN, status: 'inactive', programCodes: ['OTHER'] });
    expect((await stubDirectory({})).find((u) => u.id === LEAD_HAVEN.id)).toEqual({ id: LEAD_HAVEN.id, name: LEAD_HAVEN.name, role: 'qa_lead', status: 'inactive', programCodes: ['OTHER'] });
  });
});

describe('activeUsersWithRole', () => {
  // @spec IAM-IFACE-005
  it('returns the active users of the role whose programCodes include the program', async () => {
    const { repo } = await buildRepo();
    let haven;
    let other;
    let qas;
    await repo.transact(async (tx) => {
      haven = await idsOf(activeUsersWithRole(tx, 'qa_lead', 'HAVEN'));
      other = await idsOf(activeUsersWithRole(tx, 'qa_lead', 'OTHER'));
      qas = await idsOf(activeUsersWithRole(tx, 'qas', 'HAVEN'));
    }, SYSTEM_OPTS);
    expect(haven).toEqual([LEAD_HAVEN.id, LEAD_BOTH.id].sort());
    expect(other).toEqual([LEAD_BOTH.id, LEAD_OTHER.id].sort());
    expect(qas).toEqual([QAS_HAVEN.id]);
  });

  // @spec IAM-IFACE-005
  it('drops a user deactivated earlier in the same, uncommitted transaction', async () => {
    const { repo } = await buildRepo();
    let before;
    let after;
    await expect(
      repo.transact(async (tx) => {
        before = await idsOf(activeUsersWithRole(tx, 'qa_lead', 'HAVEN'));
        const next = structuredClone(await tx.get('users', LEAD_BOTH.id));
        next.status = 'inactive';
        next.deactivation = { atIso: START_ISO, byUserId: ADMIN.id, reason: 'Left the program.' };
        await tx.update('users', LEAD_BOTH.id, next, {});
        after = await idsOf(activeUsersWithRole(tx, 'qa_lead', 'HAVEN'));
        throw new Abort('Abort so nothing commits.');
      }, SYSTEM_OPTS),
    ).rejects.toBeInstanceOf(Abort);
    expect(before).toEqual([LEAD_HAVEN.id, LEAD_BOTH.id].sort());
    expect(after).toEqual([LEAD_HAVEN.id]);
  });

  // @spec IAM-IFACE-005
  it('includes a user reactivated and one given the program earlier in the same transaction', async () => {
    const { repo } = await buildRepo();
    let after;
    await repo.transact(async (tx) => {
      const reactivated = structuredClone(await tx.get('users', LEAD_INACTIVE.id));
      reactivated.status = 'active';
      reactivated.deactivation = null;
      await tx.update('users', LEAD_INACTIVE.id, reactivated, {});
      const assigned = structuredClone(await tx.get('users', LEAD_NO_PROGRAM.id));
      assigned.programCodes = ['HAVEN'];
      await tx.update('users', LEAD_NO_PROGRAM.id, assigned, {});
      after = await idsOf(activeUsersWithRole(tx, 'qa_lead', 'HAVEN'));
    }, SYSTEM_OPTS);
    expect(after).toEqual([LEAD_HAVEN.id, LEAD_BOTH.id, LEAD_INACTIVE.id, LEAD_NO_PROGRAM.id].sort());
  });

  // @spec IAM-IFACE-005
  it('includes a user inserted earlier in the same transaction', async () => {
    const { repo } = await buildRepo();
    let insertedId;
    let found;
    let byId;
    await repo.transact(async (tx) => {
      insertedId = await tx.allocateId('USR');
      await tx.insert('users', {
        id: insertedId,
        name: 'Test New Lead',
        email: 'new.lead@test.local',
        role: 'qa_lead',
        programCodes: ['OTHER'],
        status: 'active',
        deactivation: null,
        credentialState: { hasPassword: false, linkedProviders: [], pendingLink: null },
      });
      found = await idsOf(activeUsersWithRole(tx, 'qa_lead', 'OTHER'));
      byId = await userById(tx, insertedId);
    }, SYSTEM_OPTS);
    expect(insertedId).toMatch(/^USR-[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
    expect(found).toEqual([LEAD_BOTH.id, LEAD_OTHER.id, insertedId].sort());
    expect(byId).toMatchObject({ id: insertedId, status: 'active', role: 'qa_lead' });
  });

  // @spec IAM-IFACE-005
  it('returns an empty array when no active user of the role holds the program', async () => {
    const { repo } = await buildRepo();
    let none;
    await repo.transact(async (tx) => {
      none = await idsOf(activeUsersWithRole(tx, 'program_director', 'HAVEN'));
    }, SYSTEM_OPTS);
    expect(none).toEqual([]);
  });
});
