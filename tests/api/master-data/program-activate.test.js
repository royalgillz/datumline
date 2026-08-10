// @vitest-environment node
// HTTP tests for program activation (sub-slice 2c): the completeness check
// that runs before the status changes, the 422 PROGRAM_INCOMPLETE envelope
// with every failing rule by path, the successful activation that leaves the
// content revision alone and writes program.activated, the 409 on activating
// an Active program, and the absence of program delete and restore actions.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md:
//   - Program: a program is complete when it has at least one rubric, every
//     assigned rubric is Active and not soft-deleted, the weights total
//     exactly 100, the bands are valid and at least one encounter type is
//     Active, and at least one return reason is Active (MDATA-RTN-010, in the
//     sub-slice 2c addendum; a program created without `returnReasons`
//     receives the default list, all Active, so the programs here are
//     complete or incomplete for the reasons each test names; the return
//     reason clause is tested in program-return-reasons.test.js);
//   - Program lifecycle: activation fails with `422 PROGRAM_INCOMPLETE`, for
//     example `rubrics: "Weights total 96. They must total exactly 100."` and
//     `encounterTypes: "Add at least one active encounter type."`; programs
//     are never deleted;
//   - Configuration Changes and Revisions: `status` is not revision-bearing;
//   - Write Actions and Errors: `.../actions/activate` with `reason?`;
//     PROGRAM_INCOMPLETE carries no details beyond `requestId`; audit code
//     `program.activated` with `changes` and the `reason`;
//   - Lifecycles: activating an Active record is `409 INVALID_TRANSITION`;
// and docs/intent/data-platform/data-platform-design.md: Endpoint style
// (action path, action success body), Error envelope (INVALID_TRANSITION
// details `status`, `version`, `allowedFrom`, `deleted`), Module contracts
// (a request that matches no route answers `404 NOT_FOUND`), Audit Event
// Store (`changes`, `reason`).
//
// The server runs in-process with the data component, the real IAM, MDATA
// and SLA components (SLA's initializeProgramSla runs inside the program
// create), every other production component present at the time, a stub NOTIF
// when the production list has none, a temporary store, the manual clock and
// a signed-in Administrator. Rubrics and programs are created through their
// API creates; the store holding an Inactive or soft-deleted assigned rubric
// is the committed store of a first server, edited and loaded by a second.
//
// Test data only: every name below is fictional.

import { afterEach, describe, expect, it } from 'vitest';

import { createIamComponent } from '../../../server/components/iam.js';
import { PRODUCTION_COMPONENTS } from '../../../server/components/index.js';
import { register as registerMdata } from '../../../server/components/mdata.js';
import { register as registerSla } from '../../../server/components/sla.js';
import { createRegistry } from '../../../server/registry.js';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { createStubNotify } from '../../helpers/server/fixture-component.js';
import { credentialsDocument, IAM_TEST_ACCOUNTS, IAM_TEST_PASSWORD, iamTestEnv, storedUserRecord } from '../../helpers/server/iam-test-server.js';
import { buildDocument } from '../../helpers/server/record-builders.js';
import { defaultPolicyRecord } from '../../helpers/server/recur-store-setup.js';
import { signIn } from '../../helpers/server/session-client.js';
import { seededUlidRandom } from '../../helpers/server/seeded-random.js';
import { readStoreFile } from '../../helpers/server/temp-store.js';
import { closeAllTestServers, dataComponent, startTestServer, TEST_ORIGIN } from '../../helpers/server/test-server.js';
import { START_ISO, START_MS } from '../../helpers/server/timings.js';

const ADMIN = IAM_TEST_ACCOUNTS.admin;
const ACCOUNTS = Object.freeze([ADMIN]);
const PROGRAM_CODE = 'HAVEN';
const ACTIVATION_REASON = 'Pilot configuration reviewed and approved.';
const ONE_MINUTE_MS = 60 * 1000;
const ONE_MINUTE_LATER_ISO = new Date(START_MS + ONE_MINUTE_MS).toISOString();

const RUBRIC_NAMES = Object.freeze(['Greeting and verification', 'Needs assessment', 'Call closure']);

afterEach(async () => {
  await closeAllTestServers();
});

// ---------------------------------------------------------------------------
// Server assembly

/** data, real IAM, MDATA and SLA, every other production component, and a stub NOTIF when none is listed. */
function assembleComponents(notify) {
  const named = new Set(['data', 'iam', 'mdata', 'sla']);
  const others = PRODUCTION_COMPONENTS.filter((c) => !named.has(c.key));
  const components = [
    dataComponent,
    createIamComponent({ env: iamTestEnv() }),
    { key: 'mdata', register: registerMdata },
    { key: 'sla', register: registerSla },
    ...others,
  ];
  if (!others.some((c) => c.key === 'notif')) components.push(notify.component);
  return components;
}

/** The names of every collection the assembled components register. */
function registeredCollectionNames() {
  const registry = createRegistry();
  for (const component of assembleComponents(createStubNotify())) component.register(registry);
  return registry.collections().map((entry) => entry.name);
}

/** An empty store with every registered collection, the Administrator account and, with RECUR assembled, the default recurrence policy. */
function startingDocument() {
  const document = buildDocument({ users: ACCOUNTS.map(storedUserRecord) }, { fixtureCollections: false });
  for (const name of registeredCollectionNames()) document[name] ??= [];
  // Once RECUR is assembled, startup requires the organization default recurrence policy (RECUR-POLICY-018).
  if (document.recurrencePolicies?.length === 0) document.recurrencePolicies.push(defaultPolicyRecord({ createdByUserId: ADMIN.id, atIso: START_ISO }));
  return document;
}

/**
 * Starts the server on the given store document (default: the starting
 * document) and signs in the Administrator. A server restarted on a store
 * committed by an earlier server at the same manual-clock instant takes a
 * different ULID seed: the same seed at the same millisecond yields the same
 * IDs (DATA-ID-013, DATA-SEAM-006), and the store requires unique IDs.
 * @param {{ store?: object, ulidSeed?: number }} [opts]
 */
async function startMdataServer({ store, ulidSeed = 1 } = {}) {
  const notify = createStubNotify();
  const server = await startTestServer({
    components: assembleComponents(notify),
    notify,
    store: store ?? startingDocument(),
    siblingFiles: { 'credentials.json': credentialsDocument(ACCOUNTS) },
    ulidRandom: seededUlidRandom(ulidSeed),
  });
  try {
    const { client } = await signIn(server, { email: ADMIN.email, password: IAM_TEST_PASSWORD, origin: TEST_ORIGIN });
    return { ...server, close: server.close, client };
  } catch (error) {
    await server.close().catch(() => {});
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Setup through the API

/** Creates one rubric per name, in order, and returns their codes (L1, L2, ...). */
async function createRubrics(client, names) {
  const codes = [];
  for (const name of names) {
    const res = await client.create('rubrics', { name });
    expectActionEnvelope(res, { status: 201 });
    codes.push(res.body.data.code);
  }
  return codes;
}

/**
 * Creates the Inactive program HAVEN.
 * @param {object} client
 * @param {{ rubrics: { rubricCode: string, weight: number }[], encounterTypes?: { label: string }[] }} config
 */
async function createProgram(client, { rubrics, encounterTypes }) {
  const body = { programCode: PROGRAM_CODE, name: 'Haven', rubrics };
  if (encounterTypes) body.encounterTypes = encounterTypes;
  const res = await client.create('programs', body);
  expectActionEnvelope(res, { status: 201, primary: { id: PROGRAM_CODE, version: 1 } });
  expect(res.body.data).toMatchObject({ id: PROGRAM_CODE, status: 'inactive', version: 1, revision: 1 });
  return res.body.data;
}

/** A complete Inactive program: two Active rubrics weighted 60 and 40, one Active encounter type. */
async function createCompleteProgram(server) {
  const [first, second] = await createRubrics(server.client, RUBRIC_NAMES.slice(0, 2));
  return createProgram(server.client, {
    rubrics: [
      { rubricCode: first, weight: 60 },
      { rubricCode: second, weight: 40 },
    ],
    encounterTypes: [{ label: 'Inbound call' }],
  });
}

function activate(client, body) {
  return client.action('programs', PROGRAM_CODE, 'activate', body);
}

function storedProgram(server) {
  return server.repo.get('programs', PROGRAM_CODE);
}

function auditEvents(server, action) {
  return server.repo.list('auditEvents', {}).filter((e) => e.action === action);
}

// ---------------------------------------------------------------------------

describe('POST /api/programs/:programCode/actions/activate: completeness check', () => {
  // @spec MDATA-PLIFE-006, MDATA-PLIFE-007, MDATA-PLIFE-008, MDATA-PLIFE-009, MDATA-ERR-002, MDATA-PROG-014
  it('refuses a program weighted 50 and 46 with no active encounter type, listing both rules, and changes nothing', async () => {
    const server = await startMdataServer();
    const [first, second] = await createRubrics(server.client, RUBRIC_NAMES.slice(0, 2));
    expect([first, second]).toEqual(['L1', 'L2']);
    await createProgram(server.client, {
      rubrics: [
        { rubricCode: first, weight: 50 },
        { rubricCode: second, weight: 46 },
      ],
    });
    const before = structuredClone(storedProgram(server));
    expect(before).toMatchObject({ status: 'inactive', version: 1, revision: 1, encounterTypes: [] });

    server.clock.advance(ONE_MINUTE_MS);
    const res = await activate(server.client, { baseVersion: 1 });

    const error = expectErrorEnvelope(res, {
      status: 422,
      code: 'PROGRAM_INCOMPLETE',
      fields: {
        rubrics: 'Weights total 96. They must total exactly 100.',
        encounterTypes: 'Add at least one active encounter type.',
      },
    });
    expect(Object.keys(error.details)).toEqual(['requestId']);

    const after = storedProgram(server);
    expect(after).toEqual(before);
    expect(after.status).toBe('inactive');
    expect(after.version).toBe(1);
    expect(after.revision).toBe(1);
    expect(after.updatedAtIso).toBe(START_ISO);
    expect(auditEvents(server, 'program.activated')).toEqual([]);
  });

  // @spec MDATA-PLIFE-008, MDATA-PLIFE-007, MDATA-ERR-002
  it('reports the actual total when the weights exceed 100 and the encounter type rule passes', async () => {
    const server = await startMdataServer();
    const [first, second] = await createRubrics(server.client, RUBRIC_NAMES.slice(0, 2));
    await createProgram(server.client, {
      rubrics: [
        { rubricCode: first, weight: 60 },
        { rubricCode: second, weight: 50 },
      ],
      encounterTypes: [{ label: 'Inbound call' }],
    });

    const res = await activate(server.client, { baseVersion: 1 });

    const error = expectErrorEnvelope(res, {
      status: 422,
      code: 'PROGRAM_INCOMPLETE',
      fields: { rubrics: 'Weights total 110. They must total exactly 100.' },
    });
    expect(Object.keys(error.details)).toEqual(['requestId']);
    expect(storedProgram(server)).toMatchObject({ status: 'inactive', version: 1, revision: 1 });
  });

  describe.each([
    {
      label: 'Inactive',
      edit: (rubric) => ({ ...rubric, status: 'inactive' }),
    },
    {
      label: 'soft-deleted',
      edit: (rubric) => ({
        ...rubric,
        deleted: { atIso: START_ISO, byUserId: ADMIN.id, reason: 'Retired from the rubric library for the test.' },
      }),
    },
  ])('a program assigning a rubric that is $label in the seeded store', ({ edit }) => {
    // @spec MDATA-PROG-014, MDATA-PLIFE-006, MDATA-PLIFE-007, MDATA-ERR-002
    it("fails the activation at that rubric's path and leaves the program Inactive", async () => {
      // A first server commits two Active rubrics and a program that would be complete.
      const first = await startMdataServer();
      const [l1, l2] = await createRubrics(first.client, RUBRIC_NAMES.slice(0, 2));
      await createProgram(first.client, {
        rubrics: [
          { rubricCode: l1, weight: 50 },
          { rubricCode: l2, weight: 50 },
        ],
        encounterTypes: [{ label: 'Inbound call' }],
      });
      const document = await readStoreFile(first.dataPath);
      await first.close();

      // The seeded store holds the second assigned rubric (L2) Inactive or soft-deleted.
      const index = document.rubrics.findIndex((r) => r.code === l2);
      expect(index).toBeGreaterThanOrEqual(0);
      const rubric = document.rubrics[index];
      document.rubrics[index] = { ...edit(rubric), version: rubric.version + 1 };

      const server = await startMdataServer({ store: document, ulidSeed: 2 });
      const before = structuredClone(storedProgram(server));
      expect(before).toMatchObject({ status: 'inactive', version: 1, revision: 1 });

      const res = await activate(server.client, { baseVersion: 1 });

      const error = expectErrorEnvelope(res, { status: 422, code: 'PROGRAM_INCOMPLETE', fields: ['rubrics.1'] });
      expect(error.fields['rubrics.1'].trim().length).toBeGreaterThan(0);
      expect(Object.keys(error.details)).toEqual(['requestId']);
      expect(storedProgram(server)).toEqual(before);
      expect(auditEvents(server, 'program.activated')).toEqual([]);
    });
  });
});

describe('POST /api/programs/:programCode/actions/activate: the at-least-one-rubric clause', () => {
  // @spec MDATA-PROG-014, MDATA-PLIFE-006, MDATA-PLIFE-007, MDATA-ERR-002
  it('refuses a program with no rubric and an Active encounter type, listing only rubrics, and changes nothing', async () => {
    const server = await startMdataServer();
    await createProgram(server.client, { rubrics: [], encounterTypes: [{ label: 'Inbound call' }] });
    const before = structuredClone(storedProgram(server));
    expect(before.rubrics).toEqual([]);

    const res = await activate(server.client, { baseVersion: 1 });

    const error = expectErrorEnvelope(res, { status: 422, code: 'PROGRAM_INCOMPLETE', fields: { rubrics: 'Add at least one rubric.' } });
    expect(Object.keys(error.details)).toEqual(['requestId']);
    expect(storedProgram(server)).toEqual(before);
    expect(auditEvents(server, 'program.activated')).toEqual([]);
  });
});

describe('the program code once the program exists', () => {
  // "Active or Inactive": a code stays taken after its program is activated.
  // @spec MDATA-PROG-004, MDATA-ERR-001, DATA-ID-010
  it("answers 409 DUPLICATE_KEY on programCode for ' haven ' when HAVEN is Active, writing nothing", async () => {
    const server = await startMdataServer();
    await createCompleteProgram(server);
    expectActionEnvelope(await activate(server.client, { baseVersion: 1 }), { status: 200, primary: { id: PROGRAM_CODE, version: 2 } });
    expect(storedProgram(server).status).toBe('active');
    const active = structuredClone(storedProgram(server));
    const storeRev = server.repo.storeRev();
    const audits = server.repo.list('auditEvents', {}).length;

    const res = await server.client.create('programs', { programCode: ' haven ', name: 'Haven Second' });

    expectErrorEnvelope(res, { status: 409, code: 'DUPLICATE_KEY', fields: ['programCode'], details: { collection: 'programs', key: 'programCode' } });
    expect(server.repo.storeRev()).toBe(storeRev);
    expect(server.repo.list('auditEvents', {})).toHaveLength(audits);
    expect(server.repo.list('programs', {})).toHaveLength(1);
    expect(storedProgram(server)).toEqual(active);
  });

  // An action body cannot carry a new code or id: the program keeps its id.
  // @spec MDATA-PROG-005, DATA-ID-008
  it.each([
    ['programCode', { programCode: 'OTHER' }],
    ['id', { id: 'OTHER' }],
  ])('refuses activate carrying %s with 422 at that path, leaving the id HAVEN and the version 1', async (path, extra) => {
    const server = await startMdataServer();
    await createCompleteProgram(server);
    const before = structuredClone(storedProgram(server));
    const storeRev = server.repo.storeRev();

    const res = await activate(server.client, { baseVersion: 1, ...extra });

    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: [path] });
    expect(server.repo.storeRev()).toBe(storeRev);
    expect(storedProgram(server)).toEqual(before);
    expect(storedProgram(server)).toMatchObject({ id: PROGRAM_CODE, version: 1 });
    expect(server.repo.get('programs', 'OTHER')).toBeFalsy();
    expect(server.repo.list('programs', {}).map((p) => p.id)).toEqual([PROGRAM_CODE]);
  });
});

describe('POST /api/programs/:programCode/actions/activate: success and repeat', () => {
  // @spec MDATA-PLIFE-010, MDATA-REV-002, MDATA-WRITE-008, MDATA-PROG-014, MDATA-AUDIT-001
  it('activates a complete Inactive program to active at version 2 with revision 1 and writes program.activated', async () => {
    const server = await startMdataServer();
    await createCompleteProgram(server);

    server.clock.advance(ONE_MINUTE_MS);
    const res = await server.client.post(`/api/programs/${PROGRAM_CODE}/actions/activate`, { baseVersion: 1, reason: ACTIVATION_REASON });

    const body = expectActionEnvelope(res, {
      status: 200,
      primary: { id: PROGRAM_CODE, version: 2 },
      created: [],
      changed: [{ collection: 'programs', id: PROGRAM_CODE, version: 2 }],
    });
    expect(body.data).toMatchObject({
      id: PROGRAM_CODE,
      status: 'active',
      version: 2,
      revision: 1,
      updatedAtIso: ONE_MINUTE_LATER_ISO,
      updatedByUserId: ADMIN.id,
    });
    expect(storedProgram(server)).toMatchObject({ status: 'active', version: 2, revision: 1 });

    expect(body.meta.auditEventIds).toHaveLength(1);
    const events = auditEvents(server, 'program.activated');
    expect(events).toHaveLength(1);
    const [event] = events;
    expect(event.id).toBe(body.meta.auditEventIds[0]);
    expect(event).toMatchObject({
      action: 'program.activated',
      entityType: 'program',
      entityId: PROGRAM_CODE,
      programCode: PROGRAM_CODE,
      actorUserId: ADMIN.id,
      source: 'user',
      atIso: ONE_MINUTE_LATER_ISO,
      reason: ACTIVATION_REASON,
    });
    expect(event.changes).toEqual([{ field: 'status', from: 'inactive', to: 'active' }]);
  });

  // @spec MDATA-WRITE-008
  it('serves activate only at the endpoint-style action path', async () => {
    const server = await startMdataServer();
    await createCompleteProgram(server);

    const offPath = await server.client.post(`/api/programs/${PROGRAM_CODE}/activate`, { baseVersion: 1 });
    const error = expectErrorEnvelope(offPath, { status: 404, code: 'NOT_FOUND', fields: {} });
    expect(Object.keys(error.details)).toEqual(['requestId']);
    expect(storedProgram(server)).toMatchObject({ status: 'inactive', version: 1 });

    const onPath = await server.client.post(`/api/programs/${PROGRAM_CODE}/actions/activate`, { baseVersion: 1 });
    expectActionEnvelope(onPath, { status: 200, primary: { id: PROGRAM_CODE, version: 2 } });
    expect(onPath.body.data.status).toBe('active');
  });

  // @spec MDATA-LIFE-006
  it('refuses to activate a program that is already Active with 409 INVALID_TRANSITION', async () => {
    const server = await startMdataServer();
    await createCompleteProgram(server);
    const first = await activate(server.client, { baseVersion: 1, reason: ACTIVATION_REASON });
    expectActionEnvelope(first, { status: 200, primary: { id: PROGRAM_CODE, version: 2 } });
    const activeRecord = structuredClone(storedProgram(server));

    const again = await activate(server.client, { baseVersion: 2 });

    expectErrorEnvelope(again, {
      status: 409,
      code: 'INVALID_TRANSITION',
      details: { status: 'active', version: 2, allowedFrom: ['inactive'], deleted: false },
    });
    expect(storedProgram(server)).toEqual(activeRecord);
    expect(auditEvents(server, 'program.activated')).toHaveLength(1);
  });
});

describe('Programs have no delete or restore action', () => {
  // @spec MDATA-PLIFE-012
  it.each(['delete', 'restore'])('answers POST /api/programs/HAVEN/actions/%s with 404 NOT_FOUND and changes nothing', async (name) => {
    const server = await startMdataServer();
    await createCompleteProgram(server);
    const before = structuredClone(storedProgram(server));
    const auditCount = server.repo.list('auditEvents', {}).length;

    const res = await server.client.action('programs', PROGRAM_CODE, name, {
      baseVersion: 1,
      reason: 'Created by mistake during the pilot setup.',
    });

    const error = expectErrorEnvelope(res, { status: 404, code: 'NOT_FOUND', fields: {} });
    expect(Object.keys(error.details)).toEqual(['requestId']);
    expect(storedProgram(server)).toEqual(before);
    expect(server.repo.list('auditEvents', {})).toHaveLength(auditCount);
  });
});
