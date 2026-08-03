// @vitest-environment node
//
// API tests for the snippet reads of build slice 4: GET /api/snippets and
// GET /api/snippets/:id, served by DATA's standard reads once MDATA registers
// `snippets` with `reads: true` (server/components/mdata.js), with the
// visibility IAM's canSee and scopeFilter apply (IAM-VIS-045, IAM-VIS-046)
// and the `programCode=`, `fieldKind=` and `status=` filters.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md
// (Reads and Visibility: the GET /api/snippets row, "snippets join them in
// slice 4"; Data Model, Snippet; Slices, slice 4) and
// docs/intent/data-platform/data-platform-design.md (Registration options:
// `reads`; Module contracts: Standard reads; the `snippets` row of the
// collection catalogue, `SNP-<ULID>`, program-scoped by `programCode`,
// versioned):
//   - Administrator: every snippet that is not soft-deleted, in every
//     program; soft-deleted ones as well with `includeDeleted=true`;
//   - every other role: non-deleted snippets whose `programCode` is in the
//     caller's `programCodes`, Active or Inactive; any other snippet is
//     `404 NOT_FOUND`;
//   - `programCode=`, `fieldKind=` and `status=` narrow the visible list.
//
// Store setup (mdata-store-setup.js): a first server creates, through the
// real API as the Administrator, programs HAVEN (Active) and OTHER
// (Inactive), flag RF-04 [HAVEN] and the snippets
//   sGeneral     HAVEN rubric_comment, untagged
//   sLow         HAVEN rubric_comment, tagged with the HAVEN rubric and low
//   sFlag        HAVEN flag_comment, tagged RF-04
//   sInactive    HAVEN rubric_comment, set to Inactive by a store edit
//   sDeleted     HAVEN rubric_comment, soft-deleted by a store edit
//   sOther       OTHER coaching_notes
//   sOtherDeleted OTHER rubric_comment, soft-deleted by a store edit
// and every later server loads that store with the IAM test accounts: admin,
// qas, qaLead, opsPersonnel, opsLead and director in HAVEN, outsider (QAS) in
// OTHER, and multi (Operational Lead) in HAVEN and OTHER.
//
// Read where no design names more: a read by ID for the Administrator with
// `includeDeleted=true` returns a soft-deleted snippet; whether the
// Administrator's read by ID returns a soft-deleted snippet without the
// parameter is not asserted.
//
// Final location: tests/api/master-data/snippet-reads.test.js (imports are
// relative to that location).
//
// Test data only: every name and phrase below is fictional.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { register as registerMdataComponent } from '../../../server/components/mdata.js';
import { createRegistry } from '../../../server/registry.js';

import { expectErrorEnvelope, expectReadEnvelope } from '../../helpers/server/assertions.js';
import { IAM_TEST_ACCOUNTS, storedUserRecord } from '../../helpers/server/iam-test-server.js';
import {
  createActiveProgram,
  createFlag,
  createProgram,
  EDIT_ISO,
  prepareMasterDataStore,
  softDeleteStored,
  startFromDocument,
  storedRecord,
} from '../../helpers/server/mdata-store-setup.js';

const ACCOUNTS = Object.freeze(['admin', 'qas', 'qaLead', 'opsPersonnel', 'opsLead', 'director', 'outsider', 'multi'].map((key) => IAM_TEST_ACCOUNTS[key]));

/** The non-Administrator accounts holding HAVEN only. */
const HAVEN_ONLY = Object.freeze(['qas', 'qaLead', 'opsPersonnel', 'opsLead', 'director']);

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

async function createSnippet(client, body) {
  const res = await client.create('snippets', body);
  if (res.status !== 201) throw new Error(`Creating snippet ${JSON.stringify(body.title)} answered ${res.status}: ${res.text}`);
  return res.body.data.id;
}

beforeAll(async () => {
  const prepared = await prepareMasterDataStore({
    setup: async (first) => {
      const client = first.client;
      const { rubric } = await createActiveProgram(client, { programCode: 'HAVEN', name: 'Haven' });
      await createProgram(client, { programCode: 'OTHER', name: 'Other Program', rubrics: [{ rubricCode: rubric.code, weight: 100 }] });
      await createFlag(client, {
        code: 'RF-04',
        kind: 'red_flag',
        name: 'Missed callback',
        description: 'The navigator did not schedule the promised callback.',
        severity: 'high',
        programCodes: ['HAVEN'],
      });
      const haven = (fieldKind, title, tags = {}) => createSnippet(client, { programCode: 'HAVEN', fieldKind, title, body: `Synthetic wording for ${title}.`, ...tags });
      const other = (fieldKind, title) => createSnippet(client, { programCode: 'OTHER', fieldKind, title, body: `Synthetic wording for ${title}.` });
      return {
        rubricCode: rubric.code,
        sGeneral: await haven('rubric_comment', 'Next step unclear'),
        sLow: await haven('rubric_comment', 'Verification missed', { rubricCode: rubric.code, ratingBand: 'low' }),
        sFlag: await haven('flag_comment', 'Callback not scheduled', { flagCode: 'RF-04' }),
        sInactive: await haven('rubric_comment', 'Old greeting wording'),
        sDeleted: await haven('rubric_comment', 'Retired wording'),
        sOther: await other('coaching_notes', 'Coaching follow-up'),
        sOtherDeleted: await other('rubric_comment', 'Retired other wording'),
      };
    },
    edit: (document, context) => {
      makeInactive(document, 'snippets', context.sInactive);
      softDeleteStored(document, 'snippets', context.sDeleted);
      softDeleteStored(document, 'snippets', context.sOtherDeleted);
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

async function list(key, query) {
  const res = await (await as(key)).get('/api/snippets', { query });
  expectReadEnvelope(res, { list: true });
  return res.body.data;
}

async function read(key, id, query) {
  return (await as(key)).get(`/api/snippets/${id}`, { query });
}

function idsOf(records) {
  return records.map((r) => r.id).sort();
}

function sorted(...values) {
  return [...values].sort();
}

function havenLive() {
  return sorted(ids.sGeneral, ids.sLow, ids.sFlag, ids.sInactive);
}

function everyLive() {
  return sorted(...havenLive(), ids.sOther);
}

describe('the snippets collection registration (DATA-STORE-026, snippets half)', () => {
  // @spec DATA-STORE-026
  it('is registered by MDATA through platform.collection as SNP, soft-deletable, program-scoped by programCode, with the standard reads', () => {
    const registry = createRegistry();
    registerMdataComponent(registry);
    expect(registry.collectionFor('snippets')).toMatchObject({
      name: 'snippets',
      owner: 'MDATA',
      idKind: 'SNP',
      softDelete: true,
      reads: true,
      references: { programCode: 'programs' },
    });
  });

  // @spec DATA-STORE-026, MDATA-SNIP-019
  it('serves the stored snippets as versioned SNP-<ULID> records at GET /api/snippets and GET /api/snippets/:id', async () => {
    const all = await list('admin');
    expect(all.length).toBeGreaterThan(0);
    for (const record of all) {
      expect(record.id).toMatch(/^SNP-[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
      expect(Number.isInteger(record.version) && record.version >= 1).toBe(true);
    }
    const res = await read('admin', ids.sLow);
    expectReadEnvelope(res, { list: false });
    expect(res.body.data).toMatchObject({
      id: ids.sLow,
      programCode: 'HAVEN',
      fieldKind: 'rubric_comment',
      title: 'Verification missed',
      rubricCode: ids.rubricCode,
      ratingBand: 'low',
      status: 'active',
      deleted: null,
    });
  });
});

describe('GET /api/snippets for the Administrator (MDATA-SNIP-019)', () => {
  // @spec MDATA-SNIP-019
  it('returns every snippet that is not soft-deleted, Active and Inactive, in every program, in the list and by ID', async () => {
    const all = await list('admin');
    expect(idsOf(all)).toEqual(everyLive());
    expect(all.find((s) => s.id === ids.sInactive).status).toBe('inactive');
    expect(idsOf(await list('admin', { includeDeleted: 'false' }))).toEqual(everyLive());

    for (const id of everyLive()) {
      const res = await read('admin', id);
      expectReadEnvelope(res, { list: false });
      expect(res.body.data).toMatchObject({ id });
    }
  });

  // @spec MDATA-SNIP-019
  it('includes soft-deleted snippets with includeDeleted=true, in the list and by ID', async () => {
    const all = await list('admin', { includeDeleted: 'true' });
    expect(idsOf(all)).toEqual(sorted(...everyLive(), ids.sDeleted, ids.sOtherDeleted));
    expect(all.find((s) => s.id === ids.sDeleted).deleted).toMatchObject({ byUserId: IAM_TEST_ACCOUNTS.admin.id });

    for (const id of [ids.sDeleted, ids.sOtherDeleted]) {
      const res = await read('admin', id, { includeDeleted: 'true' });
      expectReadEnvelope(res, { list: false });
      expect(res.body.data.id).toBe(id);
      expect(res.body.data.deleted).not.toBeNull();
    }
  });
});

describe('GET /api/snippets for every other role (MDATA-SNIP-020)', () => {
  // @spec MDATA-SNIP-020
  it("returns only the non-deleted snippets of the caller's programs, Active and Inactive, even with includeDeleted=true", async () => {
    for (const key of HAVEN_ONLY) {
      expect(idsOf(await list(key)), key).toEqual(havenLive());
      expect(idsOf(await list(key, { includeDeleted: 'true' })), key).toEqual(havenLive());
    }
    expect(idsOf(await list('outsider'))).toEqual([ids.sOther]);
    expect(idsOf(await list('outsider', { includeDeleted: 'true' }))).toEqual([ids.sOther]);
    expect(idsOf(await list('multi'))).toEqual(everyLive());
    expect(idsOf(await list('multi', { includeDeleted: 'true' }))).toEqual(everyLive());
  });

  // @spec MDATA-SNIP-020
  it("returns a snippet by ID when it is not soft-deleted and its programCode is in the caller's programCodes", async () => {
    for (const key of HAVEN_ONLY) {
      for (const id of havenLive()) {
        const res = await read(key, id);
        expectReadEnvelope(res, { list: false });
        expect(res.body.data, key).toMatchObject({ id, programCode: 'HAVEN' });
      }
    }
    const inactive = await read('qas', ids.sInactive);
    expectReadEnvelope(inactive, { list: false });
    expect(inactive.body.data.status).toBe('inactive');
    for (const id of everyLive()) expectReadEnvelope(await read('multi', id), { list: false });
  });

  // @spec MDATA-SNIP-020
  it('answers 404 NOT_FOUND for a snippet in another program or a soft-deleted snippet', async () => {
    for (const key of HAVEN_ONLY) {
      expectErrorEnvelope(await read(key, ids.sOther), { status: 404, code: 'NOT_FOUND' });
      expectErrorEnvelope(await read(key, ids.sDeleted), { status: 404, code: 'NOT_FOUND' });
      expectErrorEnvelope(await read(key, ids.sDeleted, { includeDeleted: 'true' }), { status: 404, code: 'NOT_FOUND' });
    }
    expectErrorEnvelope(await read('outsider', ids.sGeneral), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await read('outsider', ids.sOtherDeleted), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await read('multi', ids.sDeleted), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await read('multi', ids.sOtherDeleted), { status: 404, code: 'NOT_FOUND' });
  });
});

describe('GET /api/snippets filters (MDATA-SNIP-021)', () => {
  // @spec MDATA-SNIP-021
  it('returns only the visible snippets matching programCode=', async () => {
    expect(idsOf(await list('admin', { programCode: 'HAVEN' }))).toEqual(havenLive());
    expect(idsOf(await list('admin', { programCode: 'OTHER' }))).toEqual([ids.sOther]);
    expect(idsOf(await list('multi', { programCode: 'OTHER' }))).toEqual([ids.sOther]);
    // A program outside the caller's scope matches nothing.
    expect(await list('qas', { programCode: 'OTHER' })).toEqual([]);
    expect(await list('outsider', { programCode: 'HAVEN' })).toEqual([]);
  });

  // @spec MDATA-SNIP-021
  it('returns only the visible snippets matching fieldKind=', async () => {
    expect(idsOf(await list('admin', { fieldKind: 'flag_comment' }))).toEqual([ids.sFlag]);
    expect(idsOf(await list('admin', { fieldKind: 'coaching_notes' }))).toEqual([ids.sOther]);
    expect(idsOf(await list('qas', { fieldKind: 'rubric_comment' }))).toEqual(sorted(ids.sGeneral, ids.sLow, ids.sInactive));
    expect(await list('qas', { fieldKind: 'coaching_notes' })).toEqual([]);
    expect(await list('admin', { fieldKind: 'ops_instructions' })).toEqual([]);
  });

  // @spec MDATA-SNIP-021
  it('returns only the visible snippets matching status=', async () => {
    expect(idsOf(await list('admin', { status: 'inactive' }))).toEqual([ids.sInactive]);
    expect(idsOf(await list('opsLead', { status: 'active' }))).toEqual(sorted(ids.sGeneral, ids.sLow, ids.sFlag));
    expect(await list('outsider', { status: 'inactive' })).toEqual([]);
  });

  // @spec MDATA-SNIP-021
  it('combines the filters with each other and with the visibility rules', async () => {
    expect(idsOf(await list('qas', { programCode: 'HAVEN', fieldKind: 'rubric_comment', status: 'active' }))).toEqual(sorted(ids.sGeneral, ids.sLow));
    expect(idsOf(await list('multi', { programCode: 'OTHER', fieldKind: 'coaching_notes', status: 'active' }))).toEqual([ids.sOther]);
    // A soft-deleted snippet matches the filters only for the Administrator with includeDeleted=true.
    expect(idsOf(await list('admin', { programCode: 'OTHER', fieldKind: 'rubric_comment', includeDeleted: 'true' }))).toEqual([ids.sOtherDeleted]);
    expect(await list('admin', { programCode: 'OTHER', fieldKind: 'rubric_comment' })).toEqual([]);
    expect(await list('multi', { programCode: 'OTHER', fieldKind: 'rubric_comment', includeDeleted: 'true' })).toEqual([]);
  });
});
