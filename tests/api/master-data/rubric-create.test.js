// @vitest-environment node
// HTTP tests for POST /api/rubrics (sub-slice 2c): the server-allocated
// RUB-<ULID> ID and L<n> code (soft-deleted rubrics included, codes never
// reused), the field rules on name, description, category, rating guidance
// and N/A criteria, case-insensitive name uniqueness among rubrics that are
// not soft-deleted (ranked last in business validation), category spelling
// normalization, the Active status at create and the rubric.created event.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md:
//   - Rubric (library entry): `id` RUB-<ULID>; `code` L<n>, one more than the
//     highest n among all rubric records including soft-deleted ones, never
//     reused; `name` 1 to 80 characters, unique case-insensitively among
//     rubrics that are not soft-deleted; `description` at most 1,000;
//     `category` at most 40, stored with an existing category's spelling;
//     `ratingGuidance` keys "1" to "5", each at most 500; `naCriteria` at
//     most 500;
//   - Lifecycles: a rubric is created `active`;
//   - Write Actions and Errors: Create rubric `POST /api/rubrics` with
//     `name`, `description?`, `category?`, `ratingGuidance?`, `naCriteria?`;
//     `409 DUPLICATE_KEY` with `details.collection` only when uniqueness is
//     the sole failure, otherwise `422 VALIDATION_FAILED` listing every
//     failing path (MDATA-ERR-005); audit code `rubric.created`;
// and docs/intent/data-platform/data-platform-design.md: Endpoint style
// (`201` with `Location` and the action success body), Error envelope,
// Record envelope (a body holding a server-stamped field is rejected),
// Audit Event Store.
//
// The server runs in-process with the real IAM, MDATA and SLA components, a
// temporary store, the manual clock and a signed-in Administrator
// (startMasterDataServer). The store with a soft-deleted L7 is the committed
// store of a first server whose one rubric was edited to code L7 and
// soft-deleted, loaded by a second server (mdata-store-setup.js).
//
// Test data only: every name below is fictional.

import { afterEach, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { IAM_TEST_ACCOUNTS } from '../../helpers/server/iam-test-server.js';
import {
  auditEventById,
  createRubric,
  prepareMasterDataStore,
  softDeleteStored,
  startFromDocument,
  storedRecord,
} from '../../helpers/server/mdata-store-setup.js';
import { startMasterDataServer } from '../../helpers/server/mdata-test-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ADMIN = IAM_TEST_ACCOUNTS.admin;
const RUB_RE = /^RUB-[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

const FULL_RUBRIC = Object.freeze({
  name: 'Greeting and verification',
  description: 'Checks that the Care Navigator opens the call and verifies the caller.',
  category: 'Communication',
  ratingGuidance: Object.freeze({
    1: 'No greeting and no verification.',
    3: 'Greeting given; verification incomplete.',
    5: 'Warm greeting and complete verification.',
  }),
  naCriteria: 'Not applicable when the call drops before the greeting.',
});

afterEach(async () => {
  await closeAllTestServers();
});

function text(length, char = 'a') {
  return char.repeat(length);
}

/** Sends a rubric create expected to fail with 422 on exactly the given paths, and checks nothing was written. */
async function expectRejected(server, body, paths) {
  const revBefore = server.repo.storeRev();
  const countBefore = server.repo.list('rubrics', { includeDeleted: true }).length;
  const res = await server.client.create('rubrics', body);
  expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: paths });
  expect(server.repo.storeRev()).toBe(revBefore);
  expect(server.repo.list('rubrics', { includeDeleted: true })).toHaveLength(countBefore);
  return res;
}

describe('POST /api/rubrics: allocation, status and audit', () => {
  // @spec MDATA-RUB-001, MDATA-RUB-002, MDATA-RUB-012, MDATA-WRITE-011, MDATA-AUDIT-003
  it('creates the first rubric as L1 with a RUB- ID, status active, revision 1 and one rubric.created event, and the next as L2', async () => {
    const server = await startMasterDataServer();
    const revBefore = server.repo.storeRev();

    const res = await server.client.create('rubrics', FULL_RUBRIC);
    const body = expectActionEnvelope(res, { status: 201 });
    const id = body.data.id;

    expect(id).toMatch(RUB_RE);
    expect(res.headers.location).toBe(`/api/rubrics/${id}`);
    expect(body.data).toMatchObject({
      id,
      version: 1,
      code: 'L1',
      name: 'Greeting and verification',
      description: 'Checks that the Care Navigator opens the call and verifies the caller.',
      category: 'Communication',
      ratingGuidance: {
        1: 'No greeting and no verification.',
        3: 'Greeting given; verification incomplete.',
        5: 'Warm greeting and complete verification.',
      },
      naCriteria: 'Not applicable when the call drops before the greeting.',
      status: 'active',
      revision: 1,
      deleted: null,
      createdByUserId: ADMIN.id,
      updatedByUserId: ADMIN.id,
    });
    expect(body.effects.created).toContainEqual({ collection: 'rubrics', id, version: 1 });
    expect(body.meta.storeRev).toBe(revBefore + 1);
    expect(server.repo.get('rubrics', id)).toMatchObject({ code: 'L1', status: 'active', version: 1 });

    expect(body.meta.auditEventIds).toHaveLength(1);
    expect(auditEventById(server, body.meta.auditEventIds[0])).toMatchObject({
      action: 'rubric.created',
      entityType: 'rubric',
      entityId: id,
      actorUserId: ADMIN.id,
      source: 'user',
    });

    // A create with only the required name is accepted and takes the next code.
    const second = await server.client.create('rubrics', { name: 'Needs assessment' });
    const secondBody = expectActionEnvelope(second, { status: 201 });
    expect(secondBody.data.id).toMatch(RUB_RE);
    expect(secondBody.data.id).not.toBe(id);
    expect(secondBody.data).toMatchObject({ code: 'L2', name: 'Needs assessment', status: 'active', revision: 1, version: 1 });
    expect(auditEventById(server, secondBody.meta.auditEventIds[0])).toMatchObject({ action: 'rubric.created', entityId: secondBody.data.id });
  });

  // @spec MDATA-RUB-002, MDATA-RUB-003
  it('allocates L8 after a store whose only rubric is a soft-deleted L7, then L9, and keeps L7 on the deleted record', async () => {
    const { document, context } = await prepareMasterDataStore({
      setup: async (first) => ({ retired: await createRubric(first.client, { name: 'Retired rubric' }) }),
      edit: (doc, ctx) => {
        storedRecord(doc, 'rubrics', ctx.retired.id).code = 'L7';
        softDeleteStored(doc, 'rubrics', ctx.retired.id);
      },
    });
    const server = await startFromDocument(document);
    expect(server.repo.get('rubrics', context.retired.id)).toMatchObject({ code: 'L7', deleted: { reason: 'Retired during test setup.' } });

    const eighth = await server.client.create('rubrics', { name: 'Active listening' });
    expect(expectActionEnvelope(eighth, { status: 201 }).data.code).toBe('L8');
    const ninth = await server.client.create('rubrics', { name: 'Call closure' });
    expect(expectActionEnvelope(ninth, { status: 201 }).data.code).toBe('L9');

    const stored = server.repo.list('rubrics', { includeDeleted: true });
    expect(stored.map((r) => r.code).sort()).toEqual(['L7', 'L8', 'L9']);
    expect(server.repo.get('rubrics', context.retired.id).code).toBe('L7');
    expect(server.repo.get('rubrics', eighth.body.data.id).code).toBe('L8');
  });
});

describe('POST /api/rubrics: field rules', () => {
  // @spec MDATA-RUB-004
  it('rejects a name of 0 or 81 characters on name and accepts 80', async () => {
    const server = await startMasterDataServer();
    await expectRejected(server, { name: '' }, ['name']);
    await expectRejected(server, { name: text(81, 'N') }, ['name']);

    const res = await server.client.create('rubrics', { name: text(80, 'N') });
    expect(expectActionEnvelope(res, { status: 201 }).data.name).toBe(text(80, 'N'));
  });

  // @spec MDATA-RUB-006
  it('rejects a description of 1,001 characters on description and accepts 1,000', async () => {
    const server = await startMasterDataServer();
    await expectRejected(server, { name: 'Empathy', description: text(1001) }, ['description']);

    const res = await server.client.create('rubrics', { name: 'Empathy', description: text(1000) });
    expect(expectActionEnvelope(res, { status: 201 }).data.description).toBe(text(1000));
  });

  // @spec MDATA-RUB-007
  it('rejects a category of 41 characters on category and accepts 40', async () => {
    const server = await startMasterDataServer();
    await expectRejected(server, { name: 'Empathy', category: text(41, 'C') }, ['category']);

    const res = await server.client.create('rubrics', { name: 'Empathy', category: text(40, 'C') });
    expect(expectActionEnvelope(res, { status: 201 }).data.category).toBe(text(40, 'C'));
  });

  // @spec MDATA-RUB-008
  it('stores a category matching an existing one case-insensitively with the existing spelling', async () => {
    const server = await startMasterDataServer();
    await createRubric(server.client, { name: 'Greeting and verification', category: 'Communication' });

    const lower = await server.client.create('rubrics', { name: 'Active listening', category: 'communication' });
    const lowerBody = expectActionEnvelope(lower, { status: 201 });
    expect(lowerBody.data.category).toBe('Communication');
    expect(server.repo.get('rubrics', lowerBody.data.id).category).toBe('Communication');

    const upper = await server.client.create('rubrics', { name: 'Call closure', category: 'COMMUNICATION' });
    expect(expectActionEnvelope(upper, { status: 201 }).data.category).toBe('Communication');

    // A category nobody uses yet is stored as given.
    const fresh = await server.client.create('rubrics', { name: 'Documentation', category: 'Compliance' });
    expect(expectActionEnvelope(fresh, { status: 201 }).data.category).toBe('Compliance');
  });

  // @spec MDATA-RUB-009
  it('rejects rating guidance with a key "6", or that is not an object, on ratingGuidance', async () => {
    const server = await startMasterDataServer();
    await expectRejected(server, { name: 'Empathy', ratingGuidance: { 6: 'Beyond the scale.' } }, ['ratingGuidance']);
    await expectRejected(server, { name: 'Empathy', ratingGuidance: { 0: 'Below the scale.' } }, ['ratingGuidance']);
    await expectRejected(server, { name: 'Empathy', ratingGuidance: 'Be kind on every call.' }, ['ratingGuidance']);
    await expectRejected(server, { name: 'Empathy', ratingGuidance: ['Be kind on every call.'] }, ['ratingGuidance']);

    const res = await server.client.create('rubrics', { name: 'Empathy', ratingGuidance: { 2: 'Some empathy shown.', 4: 'Consistent empathy.' } });
    expect(expectActionEnvelope(res, { status: 201 }).data.ratingGuidance).toEqual({ 2: 'Some empathy shown.', 4: 'Consistent empathy.' });
  });

  // @spec MDATA-RUB-010
  it('rejects a rating guidance entry of 501 characters on that rating path and accepts 500', async () => {
    const server = await startMasterDataServer();
    await expectRejected(server, { name: 'Empathy', ratingGuidance: { 1: 'Short.', 3: text(501) } }, ['ratingGuidance.3']);

    const res = await server.client.create('rubrics', { name: 'Empathy', ratingGuidance: { 3: text(500) } });
    expect(expectActionEnvelope(res, { status: 201 }).data.ratingGuidance).toEqual({ 3: text(500) });
  });

  // @spec MDATA-RUB-011
  it('rejects N/A criteria of 501 characters on naCriteria and accepts 500', async () => {
    const server = await startMasterDataServer();
    await expectRejected(server, { name: 'Empathy', naCriteria: text(501) }, ['naCriteria']);

    const res = await server.client.create('rubrics', { name: 'Empathy', naCriteria: text(500) });
    expect(expectActionEnvelope(res, { status: 201 }).data.naCriteria).toBe(text(500));
  });

  // @spec MDATA-WRITE-011
  it('rejects a body without name, or with code, status or weight, on each such path', async () => {
    const server = await startMasterDataServer();
    await expectRejected(server, { description: 'No name given.' }, ['name']);
    await expectRejected(server, { name: 'Empathy', code: 'L5' }, ['code']);
    await expectRejected(server, { name: 'Empathy', status: 'inactive' }, ['status']);
    await expectRejected(server, { name: 'Empathy', weight: 10 }, ['weight']);
    await expectRejected(server, { name: 'Empathy', id: 'RUB-01JA4M2Q7X9K3T5V8B0C6D1E2F' }, ['id']);
  });
});

describe('POST /api/rubrics: name uniqueness', () => {
  // @spec MDATA-RUB-005
  it('answers 409 DUPLICATE_KEY on name for a case-insensitive duplicate of a live rubric when that is the only failure', async () => {
    const server = await startMasterDataServer();
    await createRubric(server.client, FULL_RUBRIC);
    const revBefore = server.repo.storeRev();

    const res = await server.client.create('rubrics', { name: 'GREETING AND VERIFICATION' });
    expectErrorEnvelope(res, { status: 409, code: 'DUPLICATE_KEY', fields: ['name'], details: { collection: 'rubrics' } });

    const padded = await server.client.create('rubrics', { name: '  greeting and verification  ' });
    expectErrorEnvelope(padded, { status: 409, code: 'DUPLICATE_KEY', fields: ['name'], details: { collection: 'rubrics' } });

    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.repo.list('rubrics', { includeDeleted: true })).toHaveLength(1);
  });

  // @spec MDATA-RUB-005
  it('answers 422 listing description and name, with the duplicate details block, when another rule also fails', async () => {
    const server = await startMasterDataServer();
    await createRubric(server.client, FULL_RUBRIC);
    const revBefore = server.repo.storeRev();

    const res = await server.client.create('rubrics', { name: 'greeting and verification', description: text(1001) });
    expectErrorEnvelope(res, {
      status: 422,
      code: 'VALIDATION_FAILED',
      fields: ['description', 'name'],
      details: { collection: 'rubrics' },
    });
    expect(server.repo.storeRev()).toBe(revBefore);
  });

  // @spec MDATA-RUB-005
  it('accepts the name of a soft-deleted rubric, which takes no part in name uniqueness', async () => {
    const { document, context } = await prepareMasterDataStore({
      setup: async (first) => ({ retired: await createRubric(first.client, { name: 'Retired rubric' }) }),
      edit: (doc, ctx) => {
        softDeleteStored(doc, 'rubrics', ctx.retired.id);
      },
    });
    const server = await startFromDocument(document);

    const res = await server.client.create('rubrics', { name: 'RETIRED RUBRIC' });
    const body = expectActionEnvelope(res, { status: 201 });
    expect(body.data).toMatchObject({ name: 'RETIRED RUBRIC', code: 'L2', status: 'active' });
    expect(server.repo.get('rubrics', context.retired.id)).toMatchObject({ name: 'Retired rubric', code: 'L1' });
  });
});
