// @vitest-environment node
// HTTP tests for POST /api/care-navigators (sub-slice 2c): the
// server-allocated CN-<ULID> ID, the stored fields (name, employeeId,
// programCodes, status and the envelope, no revision), the name rule and
// non-unique names, the trimmed employee ID with its length rule and its
// case-insensitive uniqueness across every record including soft-deleted
// ones (ranked last in business validation), the program references, the
// Active status at create, Inactive programs accepted as assignments, and
// care_navigator.created.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md:
//   - Care Navigator: `id` CN-<ULID>; `name` 1 to 120 characters, not
//     unique; `employeeId` optional, at most 40 characters, trimmed, unique
//     case-insensitively across all Care Navigator records including
//     soft-deleted ones; `programCodes` at least one, no duplicates, each an
//     existing program when newly set; `status`; no `revision`;
//   - Referential Rules: an Inactive program may be assigned to a Care
//     Navigator through its create;
//   - Lifecycles: a Care Navigator is created `active`;
//   - Write Actions and Errors: Create Care Navigator
//     `POST /api/care-navigators` with `name`, `employeeId?`, `programCodes`;
//     `409 DUPLICATE_KEY` with `details.collection` only when uniqueness is
//     the sole failure, otherwise `422 VALIDATION_FAILED` listing every
//     failing path (MDATA-ERR-005); audit code `care_navigator.created`;
// and docs/intent/data-platform/data-platform-design.md: Endpoint style
// (collection `careNavigators` at `/api/care-navigators`), Error envelope,
// Record envelope, Audit action codes (entity `care_navigator`).
//
// The server runs in-process with the real IAM, MDATA and SLA components, a
// temporary store, the manual clock and a signed-in Administrator. Every
// test loads the same prepared store (mdata-store-setup.js): the Inactive
// programs HAVEN and DORMANT, the Care Navigator Jordan Avery (E-200) and
// the soft-deleted Care Navigator Robin Hale (E-100), created through the
// API on a first server and soft-deleted in its committed store file.
//
// Test data only: every name and employee ID below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { IAM_TEST_ACCOUNTS } from '../../helpers/server/iam-test-server.js';
import {
  auditEventById,
  createCareNavigator,
  createProgram,
  prepareMasterDataStore,
  softDeleteStored,
  startFromDocument,
} from '../../helpers/server/mdata-store-setup.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ADMIN = IAM_TEST_ACCOUNTS.admin;
const CN_RE = /^CN-[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

/** The exact stored keys of a Care Navigator: the envelope (with `deleted`) and the four designed fields. */
const CN_KEYS = Object.freeze(
  [
    'id',
    'version',
    'createdAtIso',
    'createdByUserId',
    'updatedAtIso',
    'updatedByUserId',
    'deleted',
    'name',
    'employeeId',
    'programCodes',
    'status',
  ].sort(),
);

const NEW_CN = Object.freeze({
  name: 'Riley Morgan',
  employeeId: 'E-300',
  programCodes: Object.freeze(['HAVEN']),
});

let prepared;

beforeAll(async () => {
  prepared = await prepareMasterDataStore({
    setup: async (first) => {
      await createProgram(first.client, { programCode: 'HAVEN', name: 'Haven' });
      await createProgram(first.client, { programCode: 'DORMANT', name: 'Dormant Program' });
      const live = await createCareNavigator(first.client, { name: 'Jordan Avery', employeeId: 'E-200', programCodes: ['HAVEN'] });
      const retired = await createCareNavigator(first.client, { name: 'Robin Hale', employeeId: 'E-100', programCodes: ['HAVEN'] });
      return { live, retired };
    },
    edit: (document, context) => {
      softDeleteStored(document, 'careNavigators', context.retired.id);
    },
  });
});

afterEach(async () => {
  await closeAllTestServers();
});

function startServer() {
  return startFromDocument(prepared.document);
}

function text(length, char = 'a') {
  return char.repeat(length);
}

function allCareNavigators(server) {
  return server.repo.list('careNavigators', { includeDeleted: true });
}

/** Sends a Care Navigator create expected to fail with 422 on exactly the given paths, and checks nothing was written. */
async function expectRejected(server, body, paths) {
  const revBefore = server.repo.storeRev();
  const countBefore = allCareNavigators(server).length;
  const res = await server.client.create('careNavigators', body);
  expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: paths });
  expect(server.repo.storeRev()).toBe(revBefore);
  expect(allCareNavigators(server)).toHaveLength(countBefore);
  return res;
}

describe('POST /api/care-navigators: create', () => {
  // @spec MDATA-CN-001, MDATA-CN-002, MDATA-CN-011, MDATA-CN-012, MDATA-WRITE-015, MDATA-AUDIT-005
  it('creates an Active Care Navigator with a CN- ID, only the designed fields, no revision and one care_navigator.created event', async () => {
    const server = await startServer();
    const revBefore = server.repo.storeRev();

    const res = await server.client.create('careNavigators', NEW_CN);
    const body = expectActionEnvelope(res, { status: 201 });
    const id = body.data.id;

    expect(id).toMatch(CN_RE);
    expect(res.headers.location).toBe(`/api/care-navigators/${id}`);
    expect(body.data).toMatchObject({
      id,
      version: 1,
      name: 'Riley Morgan',
      employeeId: 'E-300',
      programCodes: ['HAVEN'],
      status: 'active',
      deleted: null,
      createdByUserId: ADMIN.id,
      updatedByUserId: ADMIN.id,
    });
    expect(body.data).not.toHaveProperty('revision');
    expect(body.effects.created).toContainEqual({ collection: 'careNavigators', id, version: 1 });
    expect(body.meta.storeRev).toBe(revBefore + 1);

    const stored = server.repo.get('careNavigators', id);
    expect(Object.keys(stored).sort()).toEqual(CN_KEYS);
    expect(stored).toMatchObject({ name: 'Riley Morgan', employeeId: 'E-300', programCodes: ['HAVEN'], status: 'active', deleted: null });

    expect(body.meta.auditEventIds).toHaveLength(1);
    expect(auditEventById(server, body.meta.auditEventIds[0])).toMatchObject({
      action: 'care_navigator.created',
      entityType: 'care_navigator',
      entityId: id,
      actorUserId: ADMIN.id,
      source: 'user',
    });
  });

  // @spec MDATA-WRITE-015, MDATA-CN-002, MDATA-CN-012
  it('accepts a create without employeeId and rejects a body without name, or with status, revision or id, on each such path', async () => {
    const server = await startServer();
    const res = await server.client.create('careNavigators', { name: 'Sam Patel', programCodes: ['HAVEN'] });
    const body = expectActionEnvelope(res, { status: 201 });
    expect(body.data).toMatchObject({ name: 'Sam Patel', programCodes: ['HAVEN'], status: 'active' });
    expect(body.data.employeeId ?? null).toBeNull();
    const extra = Object.keys(server.repo.get('careNavigators', body.data.id)).filter((key) => !CN_KEYS.includes(key));
    expect(extra).toEqual([]);

    await expectRejected(server, { programCodes: ['HAVEN'] }, ['name']);
    await expectRejected(server, { ...NEW_CN, status: 'inactive' }, ['status']);
    await expectRejected(server, { ...NEW_CN, revision: 1 }, ['revision']);
    await expectRejected(server, { ...NEW_CN, id: 'CN-01JA4M2Q7X9K3T5V8B0C6D1E2F' }, ['id']);
  });
});

describe('POST /api/care-navigators: name', () => {
  // @spec MDATA-CN-003
  it('rejects a name of 0 or 121 characters on name and accepts 120', async () => {
    const server = await startServer();
    await expectRejected(server, { ...NEW_CN, name: '' }, ['name']);
    await expectRejected(server, { ...NEW_CN, name: text(121, 'N') }, ['name']);

    const res = await server.client.create('careNavigators', { ...NEW_CN, name: text(120, 'N') });
    expect(expectActionEnvelope(res, { status: 201 }).data.name).toBe(text(120, 'N'));
  });

  // @spec MDATA-CN-004
  it('accepts a name already used by another Care Navigator, in any case, as a separate record', async () => {
    const server = await startServer();
    const same = await server.client.create('careNavigators', { name: 'Jordan Avery', programCodes: ['HAVEN'] });
    const sameBody = expectActionEnvelope(same, { status: 201 });
    const upper = await server.client.create('careNavigators', { name: 'JORDAN AVERY', employeeId: 'E-301', programCodes: ['HAVEN'] });
    const upperBody = expectActionEnvelope(upper, { status: 201 });

    expect(sameBody.data.id).not.toBe(prepared.context.live.id);
    expect(upperBody.data.id).not.toBe(sameBody.data.id);
    const named = server.repo.list('careNavigators', {}).filter((cn) => cn.name.toLowerCase() === 'jordan avery');
    expect(named.map((cn) => cn.id).sort()).toEqual([prepared.context.live.id, sameBody.data.id, upperBody.data.id].sort());
  });
});

describe('POST /api/care-navigators: employee ID', () => {
  // @spec MDATA-CN-005
  it('trims the employee ID before storing it', async () => {
    const server = await startServer();
    const res = await server.client.create('careNavigators', { ...NEW_CN, employeeId: ' E-400 ' });
    const body = expectActionEnvelope(res, { status: 201 });
    expect(body.data.employeeId).toBe('E-400');
    expect(server.repo.get('careNavigators', body.data.id).employeeId).toBe('E-400');
  });

  // Trimming happens before the 40-character rule: 40 characters wrapped in
  // spaces are accepted and stored as the 40 characters.
  // @spec MDATA-CN-005, MDATA-CN-006
  it('accepts 40 characters wrapped in spaces, storing the 40 characters', async () => {
    const server = await startServer();
    const res = await server.client.create('careNavigators', { ...NEW_CN, employeeId: `   ${text(40, '8')}  ` });
    const body = expectActionEnvelope(res, { status: 201 });
    expect(body.data.employeeId).toBe(text(40, '8'));
    expect(server.repo.get('careNavigators', body.data.id).employeeId).toBe(text(40, '8'));
  });

  // @spec MDATA-CN-006
  it('rejects an employee ID of 41 characters on employeeId and accepts 40', async () => {
    const server = await startServer();
    await expectRejected(server, { ...NEW_CN, employeeId: text(41, '7') }, ['employeeId']);

    const res = await server.client.create('careNavigators', { ...NEW_CN, employeeId: text(40, '7') });
    expect(expectActionEnvelope(res, { status: 201 }).data.employeeId).toBe(text(40, '7'));
  });

  // @spec MDATA-CN-007
  it('answers 409 DUPLICATE_KEY on employeeId for e-100 against the soft-deleted E-100 when that is the only failure', async () => {
    const server = await startServer();
    const revBefore = server.repo.storeRev();

    const res = await server.client.create('careNavigators', { ...NEW_CN, employeeId: 'e-100' });
    expectErrorEnvelope(res, { status: 409, code: 'DUPLICATE_KEY', fields: ['employeeId'], details: { collection: 'careNavigators' } });

    expect(server.repo.storeRev()).toBe(revBefore);
    const holders = allCareNavigators(server).filter((cn) => (cn.employeeId ?? '').toLowerCase() === 'e-100');
    expect(holders.map((cn) => cn.id)).toEqual([prepared.context.retired.id]);
  });

  // @spec MDATA-CN-007
  it('answers 409 DUPLICATE_KEY on employeeId for a trimmed, differently cased ID of a live Care Navigator', async () => {
    const server = await startServer();
    const revBefore = server.repo.storeRev();
    const res = await server.client.create('careNavigators', { ...NEW_CN, employeeId: '  e-200 ' });
    expectErrorEnvelope(res, { status: 409, code: 'DUPLICATE_KEY', fields: ['employeeId'], details: { collection: 'careNavigators' } });
    expect(server.repo.storeRev()).toBe(revBefore);
  });

  // @spec MDATA-CN-007
  it('answers 422 listing employeeId and programCodes, with the duplicate details block, when an unknown program also fails', async () => {
    const server = await startServer();
    const revBefore = server.repo.storeRev();
    const res = await server.client.create('careNavigators', { ...NEW_CN, employeeId: 'E-100', programCodes: ['NOPE'] });
    expectErrorEnvelope(res, {
      status: 422,
      code: 'VALIDATION_FAILED',
      fields: ['employeeId', 'programCodes'],
      details: { collection: 'careNavigators' },
    });
    expect(server.repo.storeRev()).toBe(revBefore);
  });
});

describe('POST /api/care-navigators: programs', () => {
  // @spec MDATA-CN-008
  it('rejects empty or missing programCodes on programCodes', async () => {
    const server = await startServer();
    await expectRejected(server, { ...NEW_CN, programCodes: [] }, ['programCodes']);
    await expectRejected(server, { name: 'Riley Morgan', employeeId: 'E-300' }, ['programCodes']);
  });

  // @spec MDATA-CN-009
  it('rejects programCodes holding the same code twice on programCodes', async () => {
    const server = await startServer();
    await expectRejected(server, { ...NEW_CN, programCodes: ['HAVEN', 'HAVEN'] }, ['programCodes']);
  });

  // @spec MDATA-CN-010
  it('rejects programCodes naming no existing program on programCodes', async () => {
    const server = await startServer();
    await expectRejected(server, { ...NEW_CN, programCodes: ['HAVEN', 'NOPE'] }, ['programCodes']);
    await expectRejected(server, { ...NEW_CN, programCodes: ['Haven'] }, ['programCodes']);
  });

  // @spec MDATA-ASSIGN-014
  it('accepts a Care Navigator assigned to the Inactive program DORMANT, which stays Inactive', async () => {
    const server = await startServer();
    expect(server.repo.get('programs', 'DORMANT').status).toBe('inactive');

    const res = await server.client.create('careNavigators', { ...NEW_CN, programCodes: ['DORMANT', 'HAVEN'] });
    const body = expectActionEnvelope(res, { status: 201 });
    expect(body.data).toMatchObject({ programCodes: ['DORMANT', 'HAVEN'], status: 'active' });
    expect(server.repo.get('programs', 'DORMANT').status).toBe('inactive');
  });
});
