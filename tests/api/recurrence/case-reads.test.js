// @vitest-environment node
//
// API tests for the recurrence case reads (sub-slice 2f, area A5):
// GET /api/recurrence-cases and GET /api/recurrence-cases/:id, served by
// RECUR's own routes (server/routes/recurrence.js) with DATA's list
// conventions, plus the server-only rule for case writes.
//
// Expected behavior comes from docs/intent/recurrence/recurrence-design.md:
//   - Human Actions and API: the list takes `programCode`, `status`,
//     `active`, `requiredActionKey`, `careNavigatorId`, `flagCode`, `ids`,
//     `cursor` and `limit`, and is served to QA Leads, Operational Leads,
//     Program Directors and Administrators filtered to the actor's visible
//     set before pagination; any other role receives an empty list from a
//     list read and 404 NOT_FOUND from a single read;
//   - Visibility and Access: QA Lead all cases of their programs; Operational
//     Lead and Program Director the cases of their programs with a routing
//     in any episode, never withdrawn; Administrator all; a case belongs to
//     its programCode, never to its Care Navigator's current programCodes;
//   - Registration: no standard reads; the routes apply DATA's list
//     conventions (`ids` with `meta.missing` in the order named, `cursor`
//     with `meta.nextCursor` null on the last page, `limit` 1 to 200 default
//     50, stored order, 422 VALIDATION_FAILED at `query.<name>` for an
//     unknown parameter or an invalid value); cases are created only by
//     reconciliation, so RECUR registers no create action;
//   - Tiers are stored and returned as keys, labels live in UI's label map;
//   - Recurrence Case Record: a reader who can see a case may read the
//     current name and profile of its Care Navigator (MDATA-VIS-009), even
//     after that Care Navigator's programCodes no longer include the case's
//     program;
//   - Reconciliation: reconciliation never runs in the browser; only the
//     server writes case records.
// and docs/intent/data-platform/data-platform-design.md (Endpoint style,
// Error envelope, Two apps side by side: the V1.103 client files under src/
// stay until the switch and are not Groundline client code).
//
// The store comes from recur-reads-scenario.js: eleven cases A1 to E1 built
// through the real evaluation and case actions (see that file for the state
// of each). Its accounts: admin; qas, qaLead, opsPersonnel, opsLead,
// director in HAVEN; outsider (QAS) and qaLeadOther, directorOther in OTHER;
// multi, an Operational Lead in HAVEN and OTHER.
//
// Assumptions where no design fixes the detail:
//   - an unknown `status` or `requiredActionKey` value is an invalid value
//     (DATA's 422 at `query.<name>`), since both filters take enumerated keys;
//   - a POST to the collection path, where no create is registered, is
//     answered 404 NOT_FOUND by DATA's not-found handler;
//   - MDATA's HTTP read of one Care Navigator (GET /api/care-navigators/:id)
//     arrives with DATA's slice-3 standard reads (master-data design,
//     Endpoints table and Defaults), so the Care Navigator read is checked
//     through IAM's provided `canSee` and `project`, the functions that read
//     will call (identity-access design, Interfaces > Provided).
//
// Test data only: every name, MRN and note is fictional.

import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildActor } from '../../../server/iam/actor.js';

import { expectErrorEnvelope, expectReadEnvelope } from '../../helpers/server/assertions.js';
import {
  CASE_ORDER,
  prepareRecurReadsStore,
  setCareNavigatorPrograms,
  startRecurReadsServer,
} from '../../helpers/server/recur-reads-scenario.js';
import { testUlid } from '../../helpers/server/seeded-random.js';

const SCENARIO_TIMEOUT_MS = 180_000;
const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/** A well-formed case ID that names no case. */
const UNKNOWN_CASE_ID = `RC-${testUlid(99_001, Date.parse('2026-09-30T00:00:00.000Z'))}`;

/** Display labels of tiers and statuses (UI's label map); a response must carry none of them. */
const LABELS = [
  'Targeted Coaching',
  'Formal Retraining',
  'Escalation to Ops Leadership',
  'Immediate Leadership Review',
  'Routed to Leadership',
  'Action Logged',
  'Adjusted Below Threshold',
];

let store;
let server;

beforeAll(async () => {
  store = await prepareRecurReadsStore();
  server = await startRecurReadsServer();
}, SCENARIO_TIMEOUT_MS);

afterAll(async () => {
  await server?.close();
});

/** Case IDs for case keys. */
function ids(...keys) {
  return keys.map((key) => store.cases[key]);
}

/** IDs in the list order of RECUR-API-029: the case's last update newest first, then ID. */
function inListOrder(caseIds) {
  const updated = new Map(server.repo.list('recurrenceCases', {}).map((c) => [c.id, c.updatedAtIso]));
  const byOrder = (a, b) => (updated.get(a) === updated.get(b) ? (a < b ? -1 : a > b ? 1 : 0) : updated.get(a) < updated.get(b) ? 1 : -1);
  return [...caseIds].sort(byOrder);
}

/** Case IDs for case keys, as a list returns them. */
function listed(...keys) {
  return inListOrder(ids(...keys));
}

function cnId(key) {
  return store.fixture.careNavigators[key].id;
}

async function list(key, query) {
  return (await server.as(key)).get('/api/recurrence-cases', { query });
}

async function read(key, id) {
  return (await server.as(key)).get(`/api/recurrence-cases/${encodeURIComponent(id)}`);
}

/** The case IDs of a 200 list response. */
function listedIds(res) {
  expectReadEnvelope(res, { list: true });
  return res.body.data.map((c) => c.id);
}

describe('GET /api/recurrence-cases: the visible set of each role', () => {
  // @spec RECUR-API-001, RECUR-API-002, RECUR-VIS-003, RECUR-VIS-006
  it('lists every case of a QA Lead program and every case for the Administrator, in list order', async () => {
    expect(listedIds(await list('qaLead'))).toEqual(listed('A1', 'A2', 'A3', 'J1', 'J2', 'J3', 'B1', 'H', 'R', 'V'));
    expect(listedIds(await list('qaLeadOther'))).toEqual(listed('E1'));
    expect(listedIds(await list('admin'))).toEqual(listed(...CASE_ORDER));
  });

  // @spec RECUR-API-001, RECUR-API-002, RECUR-VIS-004, RECUR-VIS-005
  it('lists only the cases ever routed in their programs for Operational Leads and Program Directors', async () => {
    expect(listedIds(await list('opsLead'))).toEqual(listed('A2', 'A3', 'J3', 'H', 'V'));
    expect(listedIds(await list('director'))).toEqual(listed('A2', 'A3', 'J3', 'H', 'V'));
    expect(listedIds(await list('multi'))).toEqual(listed('A2', 'A3', 'J3', 'H', 'V', 'E1'));
    expect(listedIds(await list('directorOther'))).toEqual(listed('E1'));
  });

  // @spec RECUR-API-001, RECUR-VIS-007
  it('answers QAS and Operational Personnel with an empty list, never 403, whatever the query', async () => {
    for (const key of ['qas', 'opsPersonnel', 'outsider']) {
      const res = await list(key);
      expect(res.status).toBe(200);
      expect(listedIds(res)).toEqual([]);
      expect(res.body.meta.nextCursor).toBeNull();
    }
    const filtered = await list('qas', { programCode: 'HAVEN', status: 'routed', careNavigatorId: cnId('avery') });
    expect(filtered.status).toBe(200);
    expect(listedIds(filtered)).toEqual([]);
  });

  // @spec RECUR-VIS-008
  it('keeps a routed case in the leads\' lists after it resolves, and after it resolves and reopens', async () => {
    const a3 = await read('opsLead', store.cases.A3);
    expectReadEnvelope(a3, { list: false });
    expect(a3.body.data.status).toBe('resolved');
    expect(a3.body.data.routings.map((r) => r.episode)).toEqual([1]);

    for (const key of ['opsLead', 'director']) {
      const j3 = await read(key, store.cases.J3);
      expectReadEnvelope(j3, { list: false });
      expect(j3.body.data).toMatchObject({ id: store.cases.J3, status: 'open', episode: 2, requiredActionKey: 'immediate_leadership', count: 3 });
      expect(j3.body.data.routings.map((r) => r.episode)).toEqual([1]);
      expect(j3.body.data.resolutions.map((r) => r.episode)).toEqual([1]);
    }
    expect(listedIds(await list('director', { status: 'resolved' }))).toEqual(listed('A3'));
    expect(listedIds(await list('opsLead', { careNavigatorId: cnId('jordanA') }))).toEqual(listed('J3'));
  });

  // @spec RECUR-VIS-001
  it("scopes cases by their own programCode, never by the Care Navigator's programs", async () => {
    // Blake Both works in HAVEN and OTHER; both of Blake's cases arose in HAVEN.
    expect([...store.fixture.careNavigators.blake.programCodes].sort()).toEqual(['HAVEN', 'OTHER']);
    expect(listedIds(await list('qaLeadOther', { careNavigatorId: cnId('blake') }))).toEqual([]);
    expect(listedIds(await list('qaLead', { careNavigatorId: cnId('blake') }))).toEqual(listed('B1', 'H'));
    expect(listedIds(await list('admin', { careNavigatorId: cnId('blake'), programCode: 'OTHER' }))).toEqual([]);
    expectErrorEnvelope(await read('qaLeadOther', store.cases.B1), { status: 404, code: 'NOT_FOUND' });
  });
});

describe('GET /api/recurrence-cases: filters', () => {
  // @spec RECUR-API-001
  it('filters by programCode within the visible set', async () => {
    expect(listedIds(await list('qaLead', { programCode: 'HAVEN' }))).toEqual(listed('A1', 'A2', 'A3', 'J1', 'J2', 'J3', 'B1', 'H', 'R', 'V'));
    expect(listedIds(await list('qaLead', { programCode: 'OTHER' }))).toEqual([]);
    expect(listedIds(await list('admin', { programCode: 'OTHER' }))).toEqual(listed('E1'));
    expect(listedIds(await list('admin', { programCode: ['HAVEN', 'OTHER'] }))).toEqual(listed(...CASE_ORDER));
  });

  // @spec RECUR-API-001
  it('filters by status, one value or several', async () => {
    expect(listedIds(await list('qaLead', { status: 'routed' }))).toEqual(listed('A2', 'H', 'V'));
    expect(listedIds(await list('admin', { status: 'routed' }))).toEqual(listed('A2', 'H', 'V', 'E1'));
    expect(listedIds(await list('qaLead', { status: ['open', 'action_logged'] }))).toEqual(listed('A1', 'J1', 'J3', 'B1', 'R'));
    expect(listedIds(await list('qaLead', { status: 'resolved' }))).toEqual(listed('A3', 'J2'));
    expect(listedIds(await list('qaLead', { status: 'adjusted_below_threshold' }))).toEqual([]);
  });

  // @spec RECUR-API-001, RECUR-TIER-003
  it('filters by requiredActionKey given as a tier key', async () => {
    expect(listedIds(await list('qaLead', { requiredActionKey: 'immediate_leadership' }))).toEqual(listed('A3', 'J3', 'R'));
    expect(listedIds(await list('qaLead', { requiredActionKey: 'formal_retraining' }))).toEqual(listed('A2', 'H', 'V'));
    expect(listedIds(await list('qaLead', { requiredActionKey: 'targeted_coaching' }))).toEqual(listed('A1', 'J1', 'J2', 'B1'));
    expect(listedIds(await list('qaLead', { requiredActionKey: 'escalation_corrective' }))).toEqual([]);
  });

  // @spec RECUR-API-001
  it('filters by careNavigatorId and flagCode, alone and together', async () => {
    expect(listedIds(await list('qaLead', { careNavigatorId: cnId('jordanA') }))).toEqual(listed('J1', 'J2', 'J3'));
    expect(listedIds(await list('qaLead', { flagCode: 'CF-01' }))).toEqual(listed('A3', 'J3', 'R'));
    expect(listedIds(await list('qaLead', { flagCode: 'RF-03' }))).toEqual(listed('A1', 'J1', 'B1', 'V'));
    expect(listedIds(await list('qaLead', { careNavigatorId: cnId('avery'), flagCode: 'RF-02' }))).toEqual(listed('A2'));
    expect(listedIds(await list('opsLead', { careNavigatorId: cnId('avery') }))).toEqual(listed('A2', 'A3'));
    expect(listedIds(await list('qaLead', { careNavigatorId: cnId('jordanB'), flagCode: 'RF-02' }))).toEqual([]);
  });

  // @spec RECUR-API-026, RECUR-API-001
  it('returns the visible records named by ids in the order named and lists the rest in meta.missing', async () => {
    const res = await list('qaLead', { ids: [store.cases.E1, store.cases.A2, UNKNOWN_CASE_ID, store.cases.A1] });
    expect(listedIds(res)).toEqual(ids('A2', 'A1'));
    expect(res.body.meta.missing).toEqual([store.cases.E1, UNKNOWN_CASE_ID]);

    const lead = await list('opsLead', { ids: [store.cases.A1, store.cases.A2] });
    expect(listedIds(lead)).toEqual(ids('A2'));
    expect(lead.body.meta.missing).toEqual([store.cases.A1]);
  });
});

describe('GET /api/recurrence-cases: pagination', () => {
  // @spec RECUR-API-026, RECUR-API-002
  it('pages with limit 1 through two cases, nextCursor null on the last page', async () => {
    const query = { careNavigatorId: cnId('avery'), active: 'true' };
    const first = await list('qaLead', { ...query, limit: 1 });
    const [firstId, secondId] = listed('A1', 'A2');
    expect(listedIds(first)).toEqual([firstId]);
    expect(typeof first.body.meta.nextCursor).toBe('string');

    const second = await list('qaLead', { ...query, limit: 1, cursor: first.body.meta.nextCursor });
    expect(listedIds(second)).toEqual([secondId]);
    expect(second.body.meta.nextCursor).toBeNull();
  });

  // @spec RECUR-API-002, RECUR-API-026
  it('filters to the visible set before pagination', async () => {
    const pages = [];
    let cursor;
    for (let i = 0; i < 5; i += 1) {
      const res = await list('opsLead', { limit: 2, ...(cursor ? { cursor } : {}) });
      pages.push(listedIds(res));
      cursor = res.body.meta.nextCursor;
      if (cursor === null) break;
    }
    const all = listed('A2', 'A3', 'J3', 'H', 'V');
    expect(pages).toEqual([all.slice(0, 2), all.slice(2, 4), all.slice(4)]);
    expect(cursor).toBeNull();
  });

  // @spec RECUR-API-026
  it('returns every visible case on one page under the default limit', async () => {
    const res = await list('admin');
    expect(listedIds(res)).toHaveLength(11);
    expect(res.body.meta.nextCursor).toBeNull();
    expect(listedIds(await list('admin', { limit: 200 }))).toEqual(listed(...CASE_ORDER));
  });

  // @spec RECUR-API-026
  it('refuses limit 0, limit 201 and a non-integer limit at query.limit', async () => {
    for (const limit of ['0', '201', 'ten']) {
      expectErrorEnvelope(await list('qaLead', { limit }), { status: 422, code: 'VALIDATION_FAILED', fields: ['query.limit'] });
    }
  });

  // @spec RECUR-API-001
  it('ignores includeDeleted, a flag no reader of recurrence cases can use: the same list with it as without it', async () => {
    for (const key of ['qaLead', 'admin', 'qas']) {
      const plain = listedIds(await list(key));
      for (const includeDeleted of ['true', 'false']) {
        const res = await list(key, { includeDeleted });
        expectReadEnvelope(res, { list: true });
        expect(listedIds(res)).toEqual(plain);
      }
    }
    expect(listedIds(await list('qas', { includeDeleted: 'true' }))).toEqual([]);
  });

  // @spec RECUR-API-026
  it('refuses an unknown parameter and an invalid filter value at query.<name>', async () => {
    expectErrorEnvelope(await list('qaLead', { color: 'blue' }), { status: 422, code: 'VALIDATION_FAILED', fields: ['query.color'] });
    expectErrorEnvelope(await list('qaLead', { includeDeleted: 'yes' }), { status: 422, code: 'VALIDATION_FAILED', fields: ['query.includeDeleted'] });
    expectErrorEnvelope(await list('qaLead', { status: 'archived' }), { status: 422, code: 'VALIDATION_FAILED', fields: ['query.status'] });
    expectErrorEnvelope(await list('qaLead', { requiredActionKey: 'Formal Retraining' }), {
      status: 422,
      code: 'VALIDATION_FAILED',
      fields: ['query.requiredActionKey'],
    });
  });
});

describe('GET /api/recurrence-cases/:id', () => {
  // @spec RECUR-API-003
  it('serves a case in the visible set to each reading role', async () => {
    for (const [key, caseKey] of [
      ['qaLead', 'A1'],
      ['qaLead', 'R'],
      ['opsLead', 'A2'],
      ['director', 'V'],
      ['admin', 'E1'],
      ['qaLeadOther', 'E1'],
    ]) {
      const res = await read(key, store.cases[caseKey]);
      expectReadEnvelope(res, { list: false });
      expect(res.body.data.id).toBe(store.cases[caseKey]);
      expect(res.body.data.version).toBe(server.caseById(store.cases[caseKey]).version);
    }
  });

  // @spec RECUR-API-003, RECUR-VIS-001, RECUR-VIS-004, RECUR-VIS-005
  it('answers 404 NOT_FOUND for a case outside the program or never routed', async () => {
    for (const [key, caseKey] of [
      ['qaLead', 'E1'],
      ['opsLead', 'A1'],
      ['opsLead', 'R'],
      ['director', 'J2'],
      ['directorOther', 'A2'],
      ['qaLeadOther', 'H'],
    ]) {
      expectErrorEnvelope(await read(key, store.cases[caseKey]), { status: 404, code: 'NOT_FOUND' });
    }
  });

  // @spec RECUR-API-001, RECUR-API-003, RECUR-VIS-007
  it('answers QAS and Operational Personnel 404 NOT_FOUND for any case', async () => {
    expectErrorEnvelope(await read('qas', store.cases.A1), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await read('qas', store.cases.A2), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await read('opsPersonnel', store.cases.A2), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await read('outsider', store.cases.E1), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await read('admin', UNKNOWN_CASE_ID), { status: 404, code: 'NOT_FOUND' });
  });

  // @spec RECUR-TIER-003
  it('returns tiers as keys in the case and its history, never as labels', async () => {
    const h = await read('qaLead', store.cases.H);
    expectReadEnvelope(h, { list: false });
    expect(h.body.data).toMatchObject({
      flagCode: 'RF-02',
      requiredActionKey: 'formal_retraining',
      computedActionKey: 'targeted_coaching',
      status: 'routed',
      count: 2,
    });
    expect(h.body.data.routings.map((r) => r.tierKey)).toEqual(['formal_retraining']);
    // Opened at two occurrences, escalated by the third, held after the correction.
    expect(h.body.data.tierChanges.map((t) => [t.direction, t.toKey])).toEqual([
      ['reset', 'targeted_coaching'],
      ['up', 'formal_retraining'],
      ['held', 'targeted_coaching'],
    ]);
    expect(h.body.data.tierChanges.slice(1).map((t) => t.fromKey)).toEqual(['targeted_coaching', 'formal_retraining']);

    const j3 = await read('qaLead', store.cases.J3);
    expect(j3.body.data.requiredActionKey).toBe('immediate_leadership');
    expect(j3.body.data.resolutions.map((r) => r.tierKey)).toEqual(['immediate_leadership']);

    const all = await list('admin');
    expect(all.body.data.map((c) => c.id)).toEqual(listed(...CASE_ORDER));
    // The tier of each case, by CASE_ORDER, read back in list order.
    const tiers = [
      'targeted_coaching',
      'formal_retraining',
      'immediate_leadership',
      'targeted_coaching',
      'targeted_coaching',
      'immediate_leadership',
      'targeted_coaching',
      'formal_retraining',
      'immediate_leadership',
      'formal_retraining',
      'formal_retraining',
    ];
    const tierByCase = new Map(ids(...CASE_ORDER).map((id, n) => [id, tiers[n]]));
    expect(all.body.data.map((c) => c.requiredActionKey)).toEqual(listed(...CASE_ORDER).map((id) => tierByCase.get(id)));
    for (const label of LABELS) expect(all.text).not.toContain(label);
  });
});

describe("The case's Care Navigator after a move to another program", () => {
  let moved;
  // IAM's provided canSee and project, kept by a probe component.
  const probe = { canSee: null, project: null };
  const probeComponent = {
    key: 'cnprobe',
    register(platform) {
      probe.canSee = platform.use('iam.canSee');
      probe.project = platform.use('iam.project');
    },
  };

  beforeAll(async () => {
    const avery = cnId('avery');
    moved = await startRecurReadsServer({
      edit: (document) => setCareNavigatorPrograms(document, avery, ['OTHER']),
      clockIso: '2026-10-06T17:00:00.000Z',
      extraComponents: [probeComponent],
    });
  }, SCENARIO_TIMEOUT_MS);

  afterAll(async () => {
    await moved?.close();
  });

  /** The IAM Actor of an account, built from its stored user record. */
  function actorOf(key) {
    return buildActor(moved.repo.get('users', moved.accounts[key].id), { sessionId: 'S1', provider: 'local' });
  }

  // @spec RECUR-CASE-037
  it('still serves the case and its Care Navigator to the HAVEN QA Lead and Operational Lead, programCodes trimmed', async () => {
    const avery = cnId('avery');
    const record = moved.careNavigator(avery);
    expect(record.programCodes).toEqual(['OTHER']);
    for (const key of ['qaLead', 'opsLead']) {
      const client = await moved.as(key);
      const caseRes = await client.get(`/api/recurrence-cases/${encodeURIComponent(store.cases.A2)}`);
      expectReadEnvelope(caseRes, { list: false });
      expect(caseRes.body.data).toMatchObject({ programCode: 'HAVEN', careNavigatorId: avery });

      const actor = actorOf(key);
      expect(probe.canSee(actor, 'careNavigators', record)).toBe(true);
      expect(probe.project('careNavigators', record, actor)).toMatchObject({ id: avery, name: 'Avery Haven', programCodes: [] });
    }
  });

  // @spec RECUR-CASE-037
  it('gives the HAVEN QA Lead no Care Navigator of OTHER that names nothing in HAVEN', async () => {
    const emery = moved.careNavigator(cnId('emery'));
    expect(emery.programCodes).not.toContain('HAVEN');
    expect(probe.canSee(actorOf('qaLead'), 'careNavigators', emery)).toBe(false);
  });
});

describe('Case people and program names resolved at read time', () => {
  const PROGRAM_NAME = 'Haven Program Renamed For Test';
  const PERSON_NAME = 'Renamed Test Person';
  let renamed;
  let personId;

  /** Every user ID a case read carries, anywhere in the record. */
  function userIdsIn(value, out = new Set()) {
    if (typeof value === 'string' && value.startsWith('USR-')) out.add(value);
    else if (Array.isArray(value)) value.forEach((v) => userIdsIn(v, out));
    else if (value && typeof value === 'object') Object.values(value).forEach((v) => userIdsIn(v, out));
    return out;
  }

  /** Every object key anywhere inside a value. */
  function keysIn(value, out = new Set()) {
    if (Array.isArray(value)) value.forEach((v) => keysIn(v, out));
    else if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) {
        out.add(key);
        keysIn(child, out);
      }
    }
    return out;
  }

  beforeAll(async () => {
    const before = await read('qaLead', store.cases.A2);
    expectReadEnvelope(before, { list: false });
    [personId] = [...userIdsIn(before.body.data)];
    renamed = await startRecurReadsServer({
      edit: (document) => {
        const program = document.programs.find((p) => p.id === 'HAVEN' || p.code === 'HAVEN');
        program.name = PROGRAM_NAME;
        program.version += 1;
        const person = document.users.find((u) => u.id === personId);
        person.name = PERSON_NAME;
        person.version += 1;
      },
    });
  }, SCENARIO_TIMEOUT_MS);

  afterAll(async () => {
    await renamed?.close();
  });

  // @spec RECUR-CASE-037
  it('serves the case with IDs only and resolves the current program and person names from master data and the user directory', async () => {
    const before = await read('qaLead', store.cases.A2);
    const data = before.body.data;
    expect(data).toMatchObject({ programCode: 'HAVEN', careNavigatorId: expect.any(String) });
    expect(personId, 'the case names a person by user ID').toMatch(/^USR-/);
    // No stored display name on the case apart from the flag's name snapshot.
    expect([...keysIn(data)].filter((key) => /name/i.test(key) && key !== 'flagNameSnapshot')).toEqual([]);

    const client = await renamed.as('qaLead');
    const after = await client.get(`/api/recurrence-cases/${encodeURIComponent(store.cases.A2)}`);
    expectReadEnvelope(after, { list: false });
    expect(after.body.data, 'the renames change nothing on the case').toEqual(data);
    expect(JSON.stringify(after.body.data)).not.toContain(PROGRAM_NAME);
    expect(JSON.stringify(after.body.data)).not.toContain(PERSON_NAME);

    const program = await client.get('/api/programs/HAVEN');
    expectReadEnvelope(program, { list: false });
    expect(program.body.data.name).toBe(PROGRAM_NAME);
    const bootstrap = await client.get('/api/bootstrap');
    expect(bootstrap.status, bootstrap.text).toBe(200);
    expect(bootstrap.body.data.users.find((u) => u.id === personId)).toMatchObject({ id: personId, name: PERSON_NAME });
  });
});

// ---------------------------------------------------------------------------
// Server-only case writes

/** The V1.103 client files that stay beside Groundline until the switch (data-platform design, Two apps side by side). */
const V1103_CLIENT = ['src/App.jsx', 'src/main.jsx', 'src/lib/', 'src/components/'];
const SOURCE_EXTENSIONS = /\.(js|jsx|mjs|cjs|ts|tsx)$/;

async function groundlineClientFiles() {
  const out = [];
  async function walk(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      const rel = relative(REPO_ROOT, full).split('\\').join('/');
      if (V1103_CLIENT.some((p) => (p.endsWith('/') ? rel.startsWith(p) : rel === p))) continue;
      if (entry.isDirectory()) await walk(full);
      else if (SOURCE_EXTENSIONS.test(entry.name)) out.push({ rel, text: await readFile(full, 'utf8') });
    }
  }
  await walk(join(REPO_ROOT, 'src'));
  return out;
}

const WRITE_PATTERNS = [
  /\b(insert|update)\s*\(\s*['"`]recurrenceCases['"`]/,
  /\bcreate\s*\(\s*['"`]recurrenceCases['"`]/,
  /['"`]\/api\/recurrence-cases['"`]\s*,\s*\{[^}]*\bmethod\s*:\s*['"`](POST|PUT|PATCH|DELETE)['"`]/,
  /recurrence-cases\/[^'"`\s]*\/actions\/(?!(logAction|route|resolve|confirmLowerTier)\b)/,
];

describe('Only the server writes recurrence cases', () => {
  // @spec RECUR-CORE-018
  it('has no Groundline client code that reconciles or writes recurrence cases', async () => {
    const files = await groundlineClientFiles();
    const domain = files.find((f) => f.rel === 'src/domain/recurrence.js');
    expect(domain, 'src/domain/recurrence.js must exist and be scanned').toBeDefined();
    expect(domain.text).toMatch(/\breconcileCase\b/);

    const offenders = [];
    for (const { rel, text } of files) {
      if (rel !== 'src/domain/recurrence.js') {
        if (/\breconcileCase\b/.test(text)) offenders.push(`${rel}: uses reconcileCase`);
        if (/\bonEvaluationChanged\b/.test(text)) offenders.push(`${rel}: uses onEvaluationChanged`);
      }
      for (const pattern of WRITE_PATTERNS) if (pattern.test(text)) offenders.push(`${rel}: ${pattern}`);
    }
    expect(offenders).toEqual([]);
  });

  // @spec RECUR-CORE-018
  it('serves no create route for recurrence cases', async () => {
    const before = server.cases().length;
    for (const key of ['qaLead', 'admin']) {
      const res = await (await server.as(key)).create('recurrenceCases', {
        programCode: 'HAVEN',
        careNavigatorId: cnId('avery'),
        flagCode: 'RF-02',
      });
      expectErrorEnvelope(res, { status: 404, code: 'NOT_FOUND' });
    }
    expect(server.cases()).toHaveLength(before);
  });
});
