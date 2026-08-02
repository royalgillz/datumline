// @vitest-environment node
//
// API tests for MDATA's draft configuration query (sub-slice 2e, built with
// EVAL's actions): POST /api/programs/queries/draftConfig with
// `{ programCode }`.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md:
//   - Reads and Visibility, the query table: the draft configuration for a
//     QAS or Administrator with the program in scope; out of scope:
//     `404 NOT_FOUND`; other roles in scope: `403 FORBIDDEN`;
//   - Permission declarations: queries are not declared; the `draftConfig`
//     handler accepts `evaluation.author` or `masterdata.manage` after its
//     program scope check (a program outside the actor's scope is
//     `404 NOT_FOUND` first), and any other actor is `403 FORBIDDEN` with
//     `details.action` `programs.draftConfig` (MDATA-WRITE-022);
//   - Configuration revision: `configRevision` is `cfg-` plus 16 hex digits;
// and docs/intent/data-platform/data-platform-design.md (Endpoint style:
// queries answer `200 { data, meta }`; Error envelope).
//
// The server runs in-process with the real IAM, MDATA and SLA components
// (startMasterDataServer). A first server creates HAVEN and OTHER through the
// API; the test accounts are stored on a copy of that store, so every user's
// programs exist.
//
// Read where no design names more: a program code that names no program is
// `404 NOT_FOUND` for every caller, Administrators included, as the
// out-of-scope case is (MDATA-READ-015 treats "missing" and "out of scope"
// alike, so the response never tells which programs exist).
//
// Test data only: every program, rubric and user below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { IAM_TEST_ACCOUNTS, storedUserRecord } from '../../helpers/server/iam-test-server.js';
import { createActiveProgram, createProgram, createRubric, prepareMasterDataStore, startFromDocument } from '../../helpers/server/mdata-store-setup.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ACCOUNTS = Object.freeze([
  IAM_TEST_ACCOUNTS.admin,
  IAM_TEST_ACCOUNTS.qas,
  IAM_TEST_ACCOUNTS.qaLead,
  IAM_TEST_ACCOUNTS.opsLead,
  IAM_TEST_ACCOUNTS.opsPersonnel,
  IAM_TEST_ACCOUNTS.director,
  IAM_TEST_ACCOUNTS.outsider,
]);

let prepared;

beforeAll(async () => {
  prepared = await prepareMasterDataStore({
    setup: async (server) => {
      await createActiveProgram(server.client, { programCode: 'HAVEN', name: 'Haven' });
      const rubric = await createRubric(server.client, { name: 'Other greeting' });
      await createProgram(server.client, { programCode: 'OTHER', name: 'Other Program', rubrics: [{ rubricCode: rubric.code, weight: 100 }] });
      return {};
    },
  });
}, 30000);

afterEach(async () => {
  await closeAllTestServers();
});

async function start() {
  const document = structuredClone(prepared.document);
  document.users = ACCOUNTS.map(storedUserRecord);
  return startFromDocument(document, { accounts: [...ACCOUNTS], signInAs: 'admin' });
}

async function clientFor(server, key) {
  return key === 'admin' ? server.client : (await server.signInAs(key)).client;
}

async function queryAs(server, key, body) {
  return (await clientFor(server, key)).query('programs', 'draftConfig', body);
}

describe('POST /api/programs/queries/draftConfig', () => {
  // @spec MDATA-READ-014, MDATA-FN-003
  it('returns the draft configuration with its configRevision to a QAS and an Administrator with the program in scope', async () => {
    const server = await start();
    const qasClient = await clientFor(server, 'qas');
    // Read after the sign-in, which writes; the queries below must not.
    const storeRev = server.repo.storeRev();

    const qas = await qasClient.query('programs', 'draftConfig', { programCode: 'HAVEN' });
    expect(qas.status).toBe(200);
    expect(qas.body.data).toMatchObject({ programCode: 'HAVEN', programName: 'Haven', programStatus: 'active', complete: true });
    expect(qas.body.data.configRevision).toMatch(/^cfg-[0-9a-f]{16}$/);
    expect(qas.body.data.rubrics).toHaveLength(1);
    expect(qas.body.data.encounterTypes).toEqual([expect.objectContaining({ label: 'Inbound call' })]);

    const admin = await queryAs(server, 'admin', { programCode: 'HAVEN' });
    expect(admin.status).toBe(200);
    expect(admin.body.data).toEqual(qas.body.data);

    // An Administrator has every program in scope, an Inactive one included.
    const other = await queryAs(server, 'admin', { programCode: 'OTHER' });
    expect(other.status).toBe(200);
    expect(other.body.data).toMatchObject({ programCode: 'OTHER', programStatus: 'inactive' });
    expect(other.body.data.configRevision).toMatch(/^cfg-[0-9a-f]{16}$/);
    expect(other.body.data.configRevision).not.toBe(qas.body.data.configRevision);

    // A query writes nothing.
    expect(server.repo.storeRev()).toBe(storeRev);
  });

  // @spec MDATA-READ-015
  it('answers 404 NOT_FOUND for a program outside the caller scope and for a program that does not exist', async () => {
    const server = await start();

    expectErrorEnvelope(await queryAs(server, 'outsider', { programCode: 'HAVEN' }), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await queryAs(server, 'qas', { programCode: 'OTHER' }), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await queryAs(server, 'admin', { programCode: 'NOPE' }), { status: 404, code: 'NOT_FOUND' });
    // Scope comes before the role check: a QA Lead outside the program gets 404, not 403.
    expectErrorEnvelope(await queryAs(server, 'qaLead', { programCode: 'OTHER' }), { status: 404, code: 'NOT_FOUND' });
  });

  // @spec MDATA-READ-016, MDATA-WRITE-022
  it('answers 403 FORBIDDEN naming programs.draftConfig to every in-scope role other than QAS and Administrator', async () => {
    const server = await start();

    for (const key of ['qaLead', 'opsLead', 'opsPersonnel', 'director']) {
      expectErrorEnvelope(await queryAs(server, key, { programCode: 'HAVEN' }), { status: 403, code: 'FORBIDDEN', details: { action: 'programs.draftConfig' } });
    }
  });

  // @spec MDATA-READ-014
  it('refuses a body without programCode or with an unknown key with 422 VALIDATION_FAILED', async () => {
    const server = await start();

    expectErrorEnvelope(await queryAs(server, 'qas', {}), { status: 422, code: 'VALIDATION_FAILED' });
    expectErrorEnvelope(await queryAs(server, 'qas', { programCode: 'HAVEN', extra: true }), { status: 422, code: 'VALIDATION_FAILED' });
  });
});
