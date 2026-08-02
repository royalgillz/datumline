// @vitest-environment node
// API tests for the master-data standard reads of build slice 3: programs,
// rubrics, flags, Care Navigators (list and read by ID, with their filters)
// and the settings singleton with the organization defaults.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md
// (Reads and Visibility: Endpoints, Care Navigator visibility; Organization
// settings: Defaults), docs/intent/data-platform/data-platform-design.md
// (Registration options: `defaults`; Module contracts: Standard reads) and
// the slice 3 decisions in docs/research/slice3/decisions-3.md:
//   - G41: `programCode=` on flags and Care Navigators matches membership of
//     the `programCodes` array (a registration filter option);
//   - G42: the `defaults` hook works per section, so `settings.organization`
//     reads as MDATA's ORGANIZATION_DEFAULTS while it has never been saved;
//   - G46: every signed-in user reads the non-deleted rubric library,
//     whatever their programs; only Administrators see soft-deleted rubrics,
//     and only with `includeDeleted=true`.
// MDATA registers `reads: true` for programs, rubrics, flags, careNavigators
// and settings (server/components/mdata.js), so the platform serves
// GET /api/<collection> and GET /api/<collection>/:id for them.
//
// Store setup (mdata-store-setup.js): a first server creates, through the
// real API as the Administrator:
//   programs   HAVEN (Active), OTHER (Inactive), SPARE (Inactive, no user has it)
//   rubrics    the HAVEN program rubric, `greeting`, `closing` (edited to
//              Inactive) and `retired` (soft-deleted by a store edit)
//   flags      RF-01 [HAVEN], RF-02 [HAVEN, OTHER], CF-01 critical_failure
//              [OTHER], RF-04 [SPARE] (edited to Inactive)
//   Care Navigators  cnHaven [HAVEN], cnBoth [HAVEN, OTHER], cnOther [OTHER],
//              cnSpare [SPARE], cnHavenInactive [HAVEN] (edited to Inactive),
//              cnHavenDeleted [HAVEN] (soft-deleted by a store edit)
// and every later server loads that store with the IAM test accounts:
// admin, qas, qaLead, opsPersonnel, opsLead and director in HAVEN, outsider
// (QAS) in OTHER, and multi (Operational Lead) in HAVEN and OTHER. No
// evaluation names any of these Care Navigators, so only the program rule of
// Care Navigator visibility applies here; the evaluation and recurrence case
// halves are in care-navigator-visibility.test.js.
//
// Test data only: every name below is fictional.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ORGANIZATION_DEFAULTS } from '../../../src/domain/schemas/master-data.js';
import { expectErrorEnvelope, expectReadEnvelope } from '../../helpers/server/assertions.js';
import { IAM_TEST_ACCOUNTS, storedUserRecord } from '../../helpers/server/iam-test-server.js';
import {
  createActiveProgram,
  createCareNavigator,
  createFlag,
  createProgram,
  createRubric,
  EDIT_ISO,
  prepareMasterDataStore,
  softDeleteStored,
  startFromDocument,
  storedRecord,
} from '../../helpers/server/mdata-store-setup.js';

const ACCOUNTS = Object.freeze(['admin', 'qas', 'qaLead', 'opsPersonnel', 'opsLead', 'director', 'outsider', 'multi'].map((key) => IAM_TEST_ACCOUNTS[key]));

/** Every role other than Administrator, as an account key. */
const NON_ADMINS = Object.freeze(['qas', 'qaLead', 'opsPersonnel', 'opsLead', 'director', 'outsider', 'multi']);

/** The roles MDATA-VIS-003 names, as account keys holding HAVEN. */
const SCOPED_HAVEN_ROLES = Object.freeze(['qas', 'qaLead', 'opsLead', 'director']);

let prepared;
let ids;
let server;
const sessions = new Map();

/** Sets a stored record to Inactive as an Administrator change would leave it. */
function makeInactive(document, collection, id) {
  const record = storedRecord(document, collection, id);
  record.status = 'inactive';
  record.version += 1;
  record.updatedAtIso = EDIT_ISO;
  record.updatedByUserId = IAM_TEST_ACCOUNTS.admin.id;
}

function flagBody(code, kind, programCodes) {
  return {
    code,
    kind,
    name: `Flag ${code}`,
    description: `Test flag ${code} for the master-data reads.`,
    severity: kind === 'critical_failure' ? 'critical' : 'high',
    programCodes,
  };
}

beforeAll(async () => {
  prepared = await prepareMasterDataStore({
    setup: async (first) => {
      const client = first.client;
      const { rubric: havenRubric } = await createActiveProgram(client, { programCode: 'HAVEN', name: 'Haven' });
      const greeting = await createRubric(client, { name: 'Greeting and verification' });
      const closing = await createRubric(client, { name: 'Closing the call' });
      const retired = await createRubric(client, { name: 'Retired criterion' });
      await createProgram(client, { programCode: 'OTHER', name: 'Other Program', rubrics: [{ rubricCode: greeting.code, weight: 100 }] });
      await createProgram(client, { programCode: 'SPARE', name: 'Spare Program', rubrics: [{ rubricCode: greeting.code, weight: 100 }] });

      const flags = {
        rf01: (await createFlag(client, flagBody('RF-01', 'red_flag', ['HAVEN']))).id,
        rf02: (await createFlag(client, flagBody('RF-02', 'red_flag', ['HAVEN', 'OTHER']))).id,
        cf01: (await createFlag(client, flagBody('CF-01', 'critical_failure', ['OTHER']))).id,
        rf04: (await createFlag(client, flagBody('RF-04', 'red_flag', ['SPARE']))).id,
      };
      const cn = {};
      for (const [key, name, programCodes] of [
        ['cnHaven', 'Avery Reads', ['HAVEN']],
        ['cnBoth', 'Blake Reads', ['HAVEN', 'OTHER']],
        ['cnOther', 'Casey Reads', ['OTHER']],
        ['cnSpare', 'Drew Reads', ['SPARE']],
        ['cnHavenInactive', 'Emery Reads', ['HAVEN']],
        ['cnHavenDeleted', 'Finley Reads', ['HAVEN']],
      ]) {
        cn[key] = (await createCareNavigator(client, { name, programCodes })).id;
      }
      return {
        rubrics: { haven: havenRubric, greeting, closing, retired },
        flags,
        cn,
      };
    },
    edit: (document, context) => {
      makeInactive(document, 'rubrics', context.rubrics.closing.id);
      softDeleteStored(document, 'rubrics', context.rubrics.retired.id);
      makeInactive(document, 'flags', context.flags.rf04);
      makeInactive(document, 'careNavigators', context.cn.cnHavenInactive);
      softDeleteStored(document, 'careNavigators', context.cn.cnHavenDeleted);
      document.users = ACCOUNTS.map(storedUserRecord);
    },
  });
  ids = prepared.context;
  server = await startFromDocument(prepared.document, { accounts: [...ACCOUNTS], signInAs: 'admin' });
}, 60000);

afterAll(async () => {
  await server?.close();
});

/** A signed-in client for an account key on the shared server. */
async function as(key) {
  if (key === 'admin') return server.client;
  if (!sessions.has(key)) sessions.set(key, (await server.signInAs(key)).client);
  return sessions.get(key);
}

async function list(key, path, query) {
  const res = await (await as(key)).get(path, { query });
  expectReadEnvelope(res, { list: true });
  return res.body.data;
}

async function read(key, path) {
  return (await as(key)).get(path);
}

function idsOf(records) {
  return records.map((r) => r.id).sort();
}

function sorted(...values) {
  return [...values].sort();
}

// ---------------------------------------------------------------------------
// Programs

describe('GET /api/programs', () => {
  // @spec MDATA-READ-001
  it('returns every program to the Administrator, Active or Inactive, in the list and by code', async () => {
    const programs = await list('admin', '/api/programs');
    expect(idsOf(programs)).toEqual(sorted('HAVEN', 'OTHER', 'SPARE'));
    expect(Object.fromEntries(programs.map((p) => [p.id, p.status]))).toEqual({ HAVEN: 'active', OTHER: 'inactive', SPARE: 'inactive' });

    for (const code of ['HAVEN', 'OTHER', 'SPARE']) {
      const res = await read('admin', `/api/programs/${code}`);
      expectReadEnvelope(res, { list: false });
      expect(res.body.data).toMatchObject({ id: code });
    }
  });

  // @spec MDATA-READ-002
  it("returns a non-Administrator only the programs in the caller's programCodes, Active or Inactive", async () => {
    for (const key of SCOPED_HAVEN_ROLES.concat('opsPersonnel')) {
      expect(idsOf(await list(key, '/api/programs')), key).toEqual(['HAVEN']);
    }
    expect(idsOf(await list('outsider', '/api/programs'))).toEqual(['OTHER']);
    const multi = await list('multi', '/api/programs');
    expect(idsOf(multi)).toEqual(sorted('HAVEN', 'OTHER'));
    expect(multi.find((p) => p.id === 'OTHER').status).toBe('inactive');

    const inactiveInScope = await read('outsider', '/api/programs/OTHER');
    expectReadEnvelope(inactiveInScope, { list: false });
    expect(inactiveInScope.body.data).toMatchObject({ id: 'OTHER', status: 'inactive' });
  });

  // @spec MDATA-READ-003
  it("answers 404 NOT_FOUND to a non-Administrator for a program outside the caller's programCodes", async () => {
    expectErrorEnvelope(await read('qas', '/api/programs/OTHER'), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await read('qas', '/api/programs/SPARE'), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await read('outsider', '/api/programs/HAVEN'), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await read('multi', '/api/programs/SPARE'), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await read('director', '/api/programs/OTHER'), { status: 404, code: 'NOT_FOUND' });
  });
});

// ---------------------------------------------------------------------------
// Rubrics

describe('GET /api/rubrics', () => {
  function liveRubricIds() {
    const { haven, greeting, closing } = ids.rubrics;
    return sorted(haven.id, greeting.id, closing.id);
  }

  // @spec MDATA-READ-004, MDATA-READ-030
  it("returns every signed-in user the rubrics that are not soft-deleted, Active and Inactive, whatever the caller's programs", async () => {
    for (const key of ['admin', ...NON_ADMINS]) {
      const rubrics = await list(key, '/api/rubrics');
      expect(idsOf(rubrics), key).toEqual(liveRubricIds());
      expect(rubrics.find((r) => r.id === ids.rubrics.closing.id).status, key).toBe('inactive');
    }
  });

  // @spec MDATA-READ-004
  it('returns a rubric by ID to every signed-in user, even one whose programs use none of the rubrics', async () => {
    for (const key of ['admin', 'outsider', 'opsPersonnel', 'multi']) {
      for (const rubric of [ids.rubrics.haven, ids.rubrics.closing]) {
        const res = await read(key, `/api/rubrics/${rubric.id}`);
        expectReadEnvelope(res, { list: false });
        expect(res.body.data, key).toMatchObject({ id: rubric.id, code: rubric.code });
      }
    }
    expectErrorEnvelope(await read('qas', `/api/rubrics/${ids.rubrics.retired.id}`), { status: 404, code: 'NOT_FOUND' });
  });

  // @spec MDATA-READ-005
  it('returns only the rubrics with the given code for code=', async () => {
    const { closing, retired } = ids.rubrics;
    expect(idsOf(await list('qas', '/api/rubrics', { code: closing.code }))).toEqual([closing.id]);
    expect(idsOf(await list('admin', '/api/rubrics', { code: closing.code }))).toEqual([closing.id]);
    expect(await list('qas', '/api/rubrics', { code: retired.code })).toEqual([]);
  });

  // @spec MDATA-READ-006
  it('includes soft-deleted rubrics for the Administrator with includeDeleted=true', async () => {
    const rubrics = await list('admin', '/api/rubrics', { includeDeleted: 'true' });
    expect(idsOf(rubrics)).toEqual(sorted(...liveRubricIds(), ids.rubrics.retired.id));
    expect(rubrics.find((r) => r.id === ids.rubrics.retired.id).deleted).toMatchObject({ byUserId: IAM_TEST_ACCOUNTS.admin.id });
  });

  // @spec MDATA-READ-007
  it('excludes soft-deleted rubrics for every non-Administrator even with includeDeleted=true', async () => {
    for (const key of NON_ADMINS) {
      expect(idsOf(await list(key, '/api/rubrics', { includeDeleted: 'true' })), key).toEqual(liveRubricIds());
    }
  });

  // @spec MDATA-READ-030
  it('excludes soft-deleted rubrics for the Administrator without includeDeleted=true', async () => {
    expect(idsOf(await list('admin', '/api/rubrics'))).toEqual(liveRubricIds());
    expect(idsOf(await list('admin', '/api/rubrics', { includeDeleted: 'false' }))).toEqual(liveRubricIds());
  });
});

// ---------------------------------------------------------------------------
// Flags

describe('GET /api/flags', () => {
  // @spec MDATA-READ-008
  it('returns every flag definition to the Administrator, with programCodes untrimmed', async () => {
    const { rf01, rf02, cf01, rf04 } = ids.flags;
    const flags = await list('admin', '/api/flags');
    expect(idsOf(flags)).toEqual(sorted(rf01, rf02, cf01, rf04));
    expect(flags.find((f) => f.id === rf02).programCodes).toEqual(['HAVEN', 'OTHER']);

    for (const id of [rf01, rf02, cf01, rf04]) {
      const res = await read('admin', `/api/flags/${id}`);
      expectReadEnvelope(res, { list: false });
      expect(res.body.data).toMatchObject({ id, programCodes: server.repo.get('flags', id).programCodes });
    }
  });

  // @spec MDATA-READ-009
  it("returns a non-Administrator only flags whose programCodes intersect the caller's programs, trimmed to that intersection", async () => {
    const { rf01, rf02, cf01, rf04 } = ids.flags;

    const qasFlags = await list('qas', '/api/flags');
    expect(idsOf(qasFlags)).toEqual(sorted(rf01, rf02));
    expect(qasFlags.find((f) => f.id === rf02).programCodes).toEqual(['HAVEN']);

    const outsiderFlags = await list('outsider', '/api/flags');
    expect(idsOf(outsiderFlags)).toEqual(sorted(rf02, cf01));
    expect(outsiderFlags.find((f) => f.id === rf02).programCodes).toEqual(['OTHER']);

    const multiFlags = await list('multi', '/api/flags');
    expect(idsOf(multiFlags)).toEqual(sorted(rf01, rf02, cf01));
    expect(multiFlags.find((f) => f.id === rf02).programCodes).toEqual(['HAVEN', 'OTHER']);

    const byId = await read('qas', `/api/flags/${rf02}`);
    expectReadEnvelope(byId, { list: false });
    expect(byId.body.data).toMatchObject({ id: rf02, programCodes: ['HAVEN'] });

    expectErrorEnvelope(await read('qas', `/api/flags/${cf01}`), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await read('multi', `/api/flags/${rf04}`), { status: 404, code: 'NOT_FOUND' });
  });

  // @spec MDATA-READ-010
  it('returns only the flags matching programCode=, kind= and status=', async () => {
    const { rf01, rf02, cf01, rf04 } = ids.flags;
    expect(idsOf(await list('admin', '/api/flags', { programCode: 'OTHER' }))).toEqual(sorted(rf02, cf01));
    expect(idsOf(await list('admin', '/api/flags', { programCode: 'HAVEN' }))).toEqual(sorted(rf01, rf02));
    expect(idsOf(await list('admin', '/api/flags', { kind: 'critical_failure' }))).toEqual([cf01]);
    expect(idsOf(await list('admin', '/api/flags', { status: 'inactive' }))).toEqual([rf04]);
    expect(idsOf(await list('admin', '/api/flags', { programCode: 'HAVEN', kind: 'red_flag', status: 'active' }))).toEqual(sorted(rf01, rf02));
    expect(idsOf(await list('multi', '/api/flags', { programCode: 'OTHER', kind: 'red_flag' }))).toEqual([rf02]);
    expect(await list('qas', '/api/flags', { kind: 'critical_failure' })).toEqual([]);
    // programCode= matches the array as the caller receives it: RF-02 stores [HAVEN, OTHER], a HAVEN-only caller receives [HAVEN].
    expect(await list('qas', '/api/flags', { programCode: 'OTHER' })).toEqual([]);
    expect(await list('outsider', '/api/flags', { programCode: 'HAVEN' })).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Care Navigators

describe('GET /api/care-navigators', () => {
  // @spec MDATA-VIS-001
  it('returns the Administrator every Care Navigator that is not soft-deleted, Active and Inactive, in every program', async () => {
    const { cnHaven, cnBoth, cnOther, cnSpare, cnHavenInactive, cnHavenDeleted } = ids.cn;
    const all = await list('admin', '/api/care-navigators');
    expect(idsOf(all)).toEqual(sorted(cnHaven, cnBoth, cnOther, cnSpare, cnHavenInactive));
    expect(all.find((c) => c.id === cnBoth).programCodes).toEqual(['HAVEN', 'OTHER']);
    expect(all.find((c) => c.id === cnHavenInactive).status).toBe('inactive');

    for (const id of [cnHaven, cnBoth, cnOther, cnSpare, cnHavenInactive]) {
      const res = await read('admin', `/api/care-navigators/${id}`);
      expectReadEnvelope(res, { list: false });
      expect(res.body.data).toMatchObject({ id });
    }
    expect(idsOf(await list('admin', '/api/care-navigators', { includeDeleted: 'false' }))).not.toContain(cnHavenDeleted);
  });

  // @spec MDATA-VIS-002
  it('includes soft-deleted Care Navigators for the Administrator with includeDeleted=true', async () => {
    const { cnHaven, cnBoth, cnOther, cnSpare, cnHavenInactive, cnHavenDeleted } = ids.cn;
    const all = await list('admin', '/api/care-navigators', { includeDeleted: 'true' });
    expect(idsOf(all)).toEqual(sorted(cnHaven, cnBoth, cnOther, cnSpare, cnHavenInactive, cnHavenDeleted));
    expect(all.find((c) => c.id === cnHavenDeleted).deleted).not.toBeNull();
  });

  // @spec MDATA-VIS-003
  it("returns QAS, QA Leads, Operational Leads and Program Directors only Care Navigators in their programs, never soft-deleted ones", async () => {
    const { cnHaven, cnBoth, cnOther, cnSpare, cnHavenInactive, cnHavenDeleted } = ids.cn;
    for (const key of SCOPED_HAVEN_ROLES) {
      expect(idsOf(await list(key, '/api/care-navigators')), key).toEqual(sorted(cnHaven, cnBoth, cnHavenInactive));
      expect(idsOf(await list(key, '/api/care-navigators', { includeDeleted: 'true' })), key).toEqual(sorted(cnHaven, cnBoth, cnHavenInactive));
      expectErrorEnvelope(await read(key, `/api/care-navigators/${cnHavenDeleted}`), { status: 404, code: 'NOT_FOUND' });
      const inScope = await read(key, `/api/care-navigators/${cnHavenInactive}`);
      expectReadEnvelope(inScope, { list: false });
      expect(inScope.body.data).toMatchObject({ id: cnHavenInactive, status: 'inactive' });
    }
    expect(idsOf(await list('outsider', '/api/care-navigators'))).toEqual(sorted(cnBoth, cnOther));
    expect(idsOf(await list('multi', '/api/care-navigators', { includeDeleted: 'true' }))).toEqual(sorted(cnHaven, cnBoth, cnOther, cnHavenInactive));
    expect(idsOf(await list('multi', '/api/care-navigators'))).not.toContain(cnSpare);
  });

  // @spec MDATA-VIS-005
  it("answers 404 NOT_FOUND for a Care Navigator outside the caller's visibility", async () => {
    const { cnHaven, cnOther, cnSpare } = ids.cn;
    expectErrorEnvelope(await read('qas', `/api/care-navigators/${cnOther}`), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await read('qaLead', `/api/care-navigators/${cnSpare}`), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await read('outsider', `/api/care-navigators/${cnHaven}`), { status: 404, code: 'NOT_FOUND' });
    // Operational Personnel see no Care Navigator that no evaluation assigned to them names.
    expectErrorEnvelope(await read('opsPersonnel', `/api/care-navigators/${cnHaven}`), { status: 404, code: 'NOT_FOUND' });
    expect(await list('opsPersonnel', '/api/care-navigators')).toEqual([]);
  });

  // @spec MDATA-READ-011
  it('returns only visible Care Navigators matching programCode= and status=', async () => {
    const { cnHaven, cnBoth, cnOther, cnHavenInactive } = ids.cn;
    expect(idsOf(await list('admin', '/api/care-navigators', { programCode: 'HAVEN' }))).toEqual(sorted(cnHaven, cnBoth, cnHavenInactive));
    expect(idsOf(await list('admin', '/api/care-navigators', { programCode: 'OTHER' }))).toEqual(sorted(cnBoth, cnOther));
    expect(idsOf(await list('admin', '/api/care-navigators', { status: 'inactive' }))).toEqual([cnHavenInactive]);
    expect(idsOf(await list('qas', '/api/care-navigators', { status: 'active' }))).toEqual(sorted(cnHaven, cnBoth));
    expect(idsOf(await list('qas', '/api/care-navigators', { programCode: 'HAVEN', status: 'inactive' }))).toEqual([cnHavenInactive]);
    expect(idsOf(await list('multi', '/api/care-navigators', { programCode: 'OTHER', status: 'active' }))).toEqual(sorted(cnBoth, cnOther));
    // programCode= matches the trimmed array: cnBoth stores [HAVEN, OTHER], qas receives [HAVEN] and outsider [OTHER].
    expect(await list('qas', '/api/care-navigators', { programCode: 'OTHER' })).toEqual([]);
    expect(await list('outsider', '/api/care-navigators', { programCode: 'HAVEN' })).toEqual([]);
  });

  // @spec MDATA-READ-012
  it("trims each Care Navigator's programCodes to the caller's programs for every non-Administrator", async () => {
    const { cnBoth, cnOther } = ids.cn;
    const expectations = [
      ['qas', cnBoth, ['HAVEN']],
      ['opsLead', cnBoth, ['HAVEN']],
      ['outsider', cnBoth, ['OTHER']],
      ['outsider', cnOther, ['OTHER']],
      ['multi', cnBoth, ['HAVEN', 'OTHER']],
    ];
    for (const [key, id, programCodes] of expectations) {
      const listed = (await list(key, '/api/care-navigators')).find((c) => c.id === id);
      expect(listed?.programCodes, `${key} list`).toEqual(programCodes);
      const res = await read(key, `/api/care-navigators/${id}`);
      expectReadEnvelope(res, { list: false });
      expect(res.body.data.programCodes, `${key} read`).toEqual(programCodes);
    }
    expect(server.repo.get('careNavigators', cnBoth).programCodes).toEqual(['HAVEN', 'OTHER']);
  });
});

// ---------------------------------------------------------------------------
// Settings

describe('GET /api/settings/settings', () => {
  // @spec MDATA-READ-013, DATA-API-039
  it('includes settings.organization as ORGANIZATION_DEFAULTS for every signed-in user while it has never been saved, without storing them', async () => {
    expect(server.repo.get('settings', 'settings').organization).toBeUndefined();
    for (const key of ['admin', ...NON_ADMINS]) {
      const res = await read(key, '/api/settings/settings');
      expectReadEnvelope(res, { list: false });
      expect(res.body.data, key).toMatchObject({ id: 'settings', organization: { ...ORGANIZATION_DEFAULTS } });
    }
    expect(server.repo.get('settings', 'settings').organization).toBeUndefined();
  });

  // @spec MDATA-READ-013
  it('includes the saved organization section once it is saved', async () => {
    const own = await startFromDocument(prepared.document, { accounts: [...ACCOUNTS], signInAs: 'admin' });
    try {
      const saved = { name: 'Northwind Care', endorsementLine: 'NORTHWIND CARE · CALL QUALITY', supportContact: 'help@northwind.test', timezone: 'America/Chicago' };
      const current = own.repo.get('settings', 'settings');
      const res = await own.client.action('settings', 'settings', 'updateOrganization', { baseVersion: current.version, organization: saved });
      expect(res.status).toBe(200);

      for (const key of ['admin', 'opsPersonnel', 'outsider']) {
        const client = key === 'admin' ? own.client : (await own.signInAs(key)).client;
        const got = await client.get('/api/settings/settings');
        expectReadEnvelope(got, { list: false });
        expect(got.body.data.organization, key).toEqual(saved);
      }
    } finally {
      await own.close();
    }
  });
});
