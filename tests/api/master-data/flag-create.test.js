// @vitest-environment node
// HTTP tests for POST /api/flags (sub-slice 2c): the server-allocated
// FLG-<ULID> ID, the trimmed and upper-cased code with its format, its
// uniqueness across both kinds and soft-deleted flags (ranked last in
// business validation) and its immutability, the kind, name, description and
// severity rules (a Critical Failure is always Critical), the related rubric
// and program references, the Active status at create, the absence of any
// evidence-relaxing field, the flag-to-program association stored only on the
// flag, Inactive programs accepted as assignments, and flag.created.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md:
//   - Flag definition: `id` FLG-<ULID>; `code` 2 to 16 characters of
//     upper-case letters, digits and `-`, trimmed and upper-cased, unique
//     across both kinds and all flag records including soft-deleted ones,
//     immutable; `kind` `red_flag` or `critical_failure`; `name` 1 to 80;
//     `description` 1 to 1,000; `severity` required, `critical`, `high` or
//     `medium`, always `critical` on a Critical Failure; `relatedRubricCode`
//     when newly set names a rubric that exists and is not soft-deleted;
//     `programCodes` no duplicates, each an existing program, at least one;
//     both kinds require evidence when selected and no flag setting relaxes
//     it;
//   - Flag-to-program association: stored only on `flag.programCodes`;
//   - Referential Rules: an Inactive program may be assigned to a flag
//     through its create;
//   - Lifecycles: a flag is created `active`;
//   - Write Actions and Errors: Create flag `POST /api/flags` with `code`,
//     `kind`, `name`, `description`, `severity`, `relatedRubricCode?`,
//     `programCodes`; `409 DUPLICATE_KEY` with `details.collection` only when
//     uniqueness is the sole failure, otherwise `422 VALIDATION_FAILED`
//     listing every failing path (MDATA-ERR-005); audit code `flag.created`;
// and docs/intent/data-platform/data-platform-design.md: Endpoint style,
// Error envelope, Shared Domain Module (strict schemas: an unknown key is a
// failing path), Audit Event Store.
//
// The server runs in-process with the real IAM, MDATA and SLA components, a
// temporary store, the manual clock and a signed-in Administrator. Every
// test loads the same prepared store (mdata-store-setup.js): the Inactive
// programs HAVEN and DORMANT, the rubric L1 and the soft-deleted rubric L2,
// and the soft-deleted flag RF-09, created through the API on a first server
// and soft-deleted in its committed store file. The flag create has no
// update route in this sub-slice, so code immutability is asserted on the
// stored record.
//
// Test data only: every name below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { IAM_TEST_ACCOUNTS } from '../../helpers/server/iam-test-server.js';
import {
  auditEventById,
  createFlag,
  createProgram,
  createRubric,
  prepareMasterDataStore,
  softDeleteStored,
  startFromDocument,
} from '../../helpers/server/mdata-store-setup.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ADMIN = IAM_TEST_ACCOUNTS.admin;
const FLG_RE = /^FLG-[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

/** Every key a stored flag may carry: the envelope and the flag fields of the design. */
const FLAG_KEYS = Object.freeze([
  'id',
  'version',
  'createdAtIso',
  'createdByUserId',
  'updatedAtIso',
  'updatedByUserId',
  'deleted',
  'code',
  'kind',
  'name',
  'description',
  'severity',
  'relatedRubricCode',
  'programCodes',
  'status',
  'revision',
]);

const RED_FLAG = Object.freeze({
  code: 'RF-04',
  kind: 'red_flag',
  name: 'Missed safety screen',
  description: 'The Care Navigator skipped the required safety screening question.',
  severity: 'high',
  programCodes: Object.freeze(['HAVEN']),
});

const CRITICAL_FAILURE = Object.freeze({
  code: 'CF-03',
  kind: 'critical_failure',
  name: 'Disclosed protected details',
  description: 'Protected details were shared with a caller who was not verified.',
  severity: 'critical',
  programCodes: Object.freeze(['HAVEN']),
});

let prepared;

beforeAll(async () => {
  prepared = await prepareMasterDataStore({
    setup: async (first) => {
      await createProgram(first.client, { programCode: 'HAVEN', name: 'Haven' });
      await createProgram(first.client, { programCode: 'DORMANT', name: 'Dormant Program' });
      const live = await createRubric(first.client, { name: 'Greeting and verification' });
      const retired = await createRubric(first.client, { name: 'Retired rubric' });
      const retiredFlag = await createFlag(first.client, {
        code: 'RF-09',
        kind: 'red_flag',
        name: 'Retired flag',
        description: 'A flag retired before these tests.',
        severity: 'medium',
        programCodes: ['HAVEN'],
      });
      return { live, retired, retiredFlag };
    },
    edit: (document, context) => {
      softDeleteStored(document, 'rubrics', context.retired.id);
      softDeleteStored(document, 'flags', context.retiredFlag.id);
    },
  });
  expect(prepared.context.live.code).toBe('L1');
  expect(prepared.context.retired.code).toBe('L2');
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

function flagsWithCode(server, code) {
  return server.repo.list('flags', { includeDeleted: true }).filter((f) => f.code === code);
}

/** Sends a flag create expected to fail with 422 on exactly the given paths, and checks nothing was written. */
async function expectRejected(server, body, paths) {
  const revBefore = server.repo.storeRev();
  const countBefore = server.repo.list('flags', { includeDeleted: true }).length;
  const res = await server.client.create('flags', body);
  expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: paths });
  expect(server.repo.storeRev()).toBe(revBefore);
  expect(server.repo.list('flags', { includeDeleted: true })).toHaveLength(countBefore);
  return res;
}

describe('POST /api/flags: create', () => {
  // @spec MDATA-FLAG-001, MDATA-FLAG-002, MDATA-FLAG-020, MDATA-WRITE-013, MDATA-AUDIT-004
  it('creates a flag with a FLG- ID, the code trimmed and upper-cased, status active, revision 1 and one flag.created event', async () => {
    const server = await startServer();
    const revBefore = server.repo.storeRev();

    const res = await server.client.create('flags', { ...RED_FLAG, code: ' rf-04 ', relatedRubricCode: 'L1' });
    const body = expectActionEnvelope(res, { status: 201 });
    const id = body.data.id;

    expect(id).toMatch(FLG_RE);
    expect(res.headers.location).toBe(`/api/flags/${id}`);
    expect(body.data).toMatchObject({
      id,
      version: 1,
      code: 'RF-04',
      kind: 'red_flag',
      name: 'Missed safety screen',
      description: 'The Care Navigator skipped the required safety screening question.',
      severity: 'high',
      relatedRubricCode: 'L1',
      programCodes: ['HAVEN'],
      status: 'active',
      revision: 1,
      deleted: null,
      createdByUserId: ADMIN.id,
    });
    expect(body.effects.created).toContainEqual({ collection: 'flags', id, version: 1 });
    expect(body.meta.storeRev).toBe(revBefore + 1);
    expect(server.repo.get('flags', id)).toMatchObject({ code: 'RF-04', status: 'active' });

    expect(body.meta.auditEventIds).toHaveLength(1);
    expect(auditEventById(server, body.meta.auditEventIds[0])).toMatchObject({
      action: 'flag.created',
      entityType: 'flag',
      entityId: id,
      actorUserId: ADMIN.id,
      source: 'user',
    });
  });

  // @spec MDATA-WRITE-013
  it('rejects a body without programCodes or severity, or with status or id, on each such path', async () => {
    const server = await startServer();
    const { programCodes, ...withoutPrograms } = RED_FLAG;
    expect(programCodes).toEqual(['HAVEN']);
    await expectRejected(server, withoutPrograms, ['programCodes']);
    await expectRejected(server, { ...RED_FLAG, status: 'inactive' }, ['status']);
    await expectRejected(server, { ...RED_FLAG, id: 'FLG-01JA4M2Q7X9K3T5V8B0C6D1E2F' }, ['id']);
    await expectRejected(server, { ...RED_FLAG, revision: 3 }, ['revision']);
  });
});

describe('POST /api/flags: code', () => {
  // @spec MDATA-FLAG-003
  it('rejects R, RF_04 and a 17-character code on code', async () => {
    const server = await startServer();
    await expectRejected(server, { ...RED_FLAG, code: 'R' }, ['code']);
    await expectRejected(server, { ...RED_FLAG, code: 'RF_04' }, ['code']);
    await expectRejected(server, { ...RED_FLAG, code: 'RF 04' }, ['code']);
    await expectRejected(server, { ...RED_FLAG, code: text(17, 'F') }, ['code']);

    const longest = await server.client.create('flags', { ...RED_FLAG, code: text(16, 'f') });
    expect(expectActionEnvelope(longest, { status: 201 }).data.code).toBe(text(16, 'F'));
  });

  // @spec MDATA-FLAG-004
  it('answers 409 DUPLICATE_KEY on code for the code of a soft-deleted flag when that is the only failure', async () => {
    const server = await startServer();
    const revBefore = server.repo.storeRev();

    const res = await server.client.create('flags', { ...RED_FLAG, code: ' rf-09 ' });
    expectErrorEnvelope(res, { status: 409, code: 'DUPLICATE_KEY', fields: ['code'], details: { collection: 'flags' } });

    expect(server.repo.storeRev()).toBe(revBefore);
    expect(flagsWithCode(server, 'RF-09')).toHaveLength(1);
    expect(flagsWithCode(server, 'RF-09')[0].deleted).not.toBeNull();
  });

  // @spec MDATA-FLAG-004
  it('answers 409 DUPLICATE_KEY on code for the code of a flag of the other kind', async () => {
    const server = await startServer();
    await createFlag(server.client, RED_FLAG);
    const revBefore = server.repo.storeRev();

    const res = await server.client.create('flags', { ...CRITICAL_FAILURE, code: 'rf-04' });
    expectErrorEnvelope(res, { status: 409, code: 'DUPLICATE_KEY', fields: ['code'], details: { collection: 'flags' } });
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(flagsWithCode(server, 'RF-04')).toHaveLength(1);
  });

  // @spec MDATA-FLAG-004
  it('answers 422 listing code and programCodes, with the duplicate details block, when an unknown program also fails', async () => {
    const server = await startServer();
    const revBefore = server.repo.storeRev();

    const res = await server.client.create('flags', { ...RED_FLAG, code: 'RF-09', programCodes: ['NOPE'] });
    expectErrorEnvelope(res, {
      status: 422,
      code: 'VALIDATION_FAILED',
      fields: ['code', 'programCodes'],
      details: { collection: 'flags' },
    });
    expect(server.repo.storeRev()).toBe(revBefore);
  });

  // @spec MDATA-FLAG-005
  it('keeps the stored code of a flag unchanged when a later create repeats it and when other flags are created', async () => {
    const server = await startServer();
    const created = await createFlag(server.client, { ...RED_FLAG, code: ' rf-04 ' });
    expect(created.code).toBe('RF-04');

    const repeat = await server.client.create('flags', { ...RED_FLAG, code: 'Rf-04', name: 'Another name' });
    expectErrorEnvelope(repeat, { status: 409, code: 'DUPLICATE_KEY', fields: ['code'] });
    await createFlag(server.client, CRITICAL_FAILURE);

    const stored = server.repo.get('flags', created.id);
    expect(stored).toMatchObject({ code: 'RF-04', name: 'Missed safety screen', version: 1 });
  });
});

describe('POST /api/flags: kind, name, description and severity', () => {
  // @spec MDATA-FLAG-006
  it('rejects kind other and a display label on kind', async () => {
    const server = await startServer();
    await expectRejected(server, { ...RED_FLAG, kind: 'other' }, ['kind']);
    await expectRejected(server, { ...RED_FLAG, kind: 'Red Flag' }, ['kind']);
  });

  // @spec MDATA-FLAG-008
  it('rejects a name of 0 or 81 characters on name and accepts 80', async () => {
    const server = await startServer();
    await expectRejected(server, { ...RED_FLAG, name: '' }, ['name']);
    await expectRejected(server, { ...RED_FLAG, name: text(81, 'N') }, ['name']);

    const res = await server.client.create('flags', { ...RED_FLAG, name: text(80, 'N') });
    expect(expectActionEnvelope(res, { status: 201 }).data.name).toBe(text(80, 'N'));
  });

  // @spec MDATA-FLAG-009
  it('rejects an empty, blank or 1,001-character description on description and accepts 1,000', async () => {
    const server = await startServer();
    await expectRejected(server, { ...RED_FLAG, description: '' }, ['description']);
    await expectRejected(server, { ...RED_FLAG, description: '   \r\n  ' }, ['description']);
    await expectRejected(server, { ...RED_FLAG, description: text(1001) }, ['description']);
    const { description, ...withoutDescription } = RED_FLAG;
    expect(description.length).toBeGreaterThan(0);
    await expectRejected(server, withoutDescription, ['description']);

    const res = await server.client.create('flags', { ...RED_FLAG, description: text(1000) });
    expect(expectActionEnvelope(res, { status: 201 }).data.description).toBe(text(1000));
  });

  // @spec MDATA-FLAG-010
  it('rejects a missing severity, low, and a display label on severity', async () => {
    const server = await startServer();
    const { severity, ...withoutSeverity } = RED_FLAG;
    expect(severity).toBe('high');
    await expectRejected(server, withoutSeverity, ['severity']);
    await expectRejected(server, { ...RED_FLAG, severity: 'low' }, ['severity']);
    await expectRejected(server, { ...RED_FLAG, severity: 'Critical' }, ['severity']);
    await expectRejected(server, { ...RED_FLAG, severity: null }, ['severity']);
  });

  // @spec MDATA-FLAG-011
  it('rejects a Critical Failure with severity high or medium on severity and accepts it with critical', async () => {
    const server = await startServer();
    await expectRejected(server, { ...CRITICAL_FAILURE, severity: 'high' }, ['severity']);
    await expectRejected(server, { ...CRITICAL_FAILURE, severity: 'medium' }, ['severity']);

    const res = await server.client.create('flags', CRITICAL_FAILURE);
    expect(expectActionEnvelope(res, { status: 201 }).data).toMatchObject({ code: 'CF-03', kind: 'critical_failure', severity: 'critical' });
  });

  // @spec MDATA-FLAG-012
  it('accepts a Red Flag with severity critical, high or medium and stores it', async () => {
    const server = await startServer();
    const cases = [
      ['RF-11', 'critical'],
      ['RF-12', 'high'],
      ['RF-13', 'medium'],
    ];
    for (const [code, severity] of cases) {
      const res = await server.client.create('flags', { ...RED_FLAG, code, severity });
      const body = expectActionEnvelope(res, { status: 201 });
      expect(body.data).toMatchObject({ code, kind: 'red_flag', severity });
      expect(server.repo.get('flags', body.data.id).severity).toBe(severity);
    }
  });
});

describe('POST /api/flags: references', () => {
  // @spec MDATA-FLAG-013
  it('rejects a related rubric code naming no rubric or only the soft-deleted L2 on relatedRubricCode and accepts L1', async () => {
    const server = await startServer();
    await expectRejected(server, { ...RED_FLAG, relatedRubricCode: 'L99' }, ['relatedRubricCode']);
    await expectRejected(server, { ...RED_FLAG, relatedRubricCode: 'L2' }, ['relatedRubricCode']);

    const res = await server.client.create('flags', { ...RED_FLAG, relatedRubricCode: 'L1' });
    const body = expectActionEnvelope(res, { status: 201 });
    expect(body.data.relatedRubricCode).toBe('L1');
    expect(server.repo.get('flags', body.data.id).relatedRubricCode).toBe('L1');
  });

  // @spec MDATA-FLAG-015
  it('rejects programCodes holding the same code twice on programCodes', async () => {
    const server = await startServer();
    await expectRejected(server, { ...RED_FLAG, programCodes: ['HAVEN', 'HAVEN'] }, ['programCodes']);
  });

  // @spec MDATA-FLAG-016
  it('rejects programCodes naming no existing program on programCodes', async () => {
    const server = await startServer();
    await expectRejected(server, { ...RED_FLAG, programCodes: ['HAVEN', 'NOPE'] }, ['programCodes']);
    await expectRejected(server, { ...RED_FLAG, programCodes: ['Haven'] }, ['programCodes']);
  });

  // @spec MDATA-FLAG-017
  it('rejects empty programCodes on programCodes', async () => {
    const server = await startServer();
    await expectRejected(server, { ...RED_FLAG, programCodes: [] }, ['programCodes']);
  });

  // @spec MDATA-ASSIGN-001
  it('stores the association only on flag.programCodes and leaves both program records unchanged', async () => {
    const server = await startServer();
    const havenBefore = structuredClone(server.repo.get('programs', 'HAVEN'));
    const dormantBefore = structuredClone(server.repo.get('programs', 'DORMANT'));

    const res = await server.client.create('flags', { ...RED_FLAG, programCodes: ['HAVEN', 'DORMANT'] });
    const body = expectActionEnvelope(res, { status: 201 });

    expect(server.repo.get('flags', body.data.id).programCodes).toEqual(['HAVEN', 'DORMANT']);
    expect(server.repo.get('programs', 'HAVEN')).toEqual(havenBefore);
    expect(server.repo.get('programs', 'DORMANT')).toEqual(dormantBefore);
    expect(body.effects.changed.filter((ref) => ref.collection === 'programs')).toEqual([]);
    expect(body.effects.created.filter((ref) => ref.collection === 'programs')).toEqual([]);
    for (const program of [havenBefore, dormantBefore]) {
      expect(Object.keys(program).filter((key) => /flag/i.test(key))).toEqual([]);
    }
  });

  // @spec MDATA-ASSIGN-014
  it('accepts a flag assigned only to the Inactive program DORMANT, which stays Inactive', async () => {
    const server = await startServer();
    expect(server.repo.get('programs', 'DORMANT').status).toBe('inactive');

    const res = await server.client.create('flags', { ...RED_FLAG, programCodes: ['DORMANT'] });
    const body = expectActionEnvelope(res, { status: 201 });
    expect(body.data).toMatchObject({ programCodes: ['DORMANT'], status: 'active' });
    expect(server.repo.get('programs', 'DORMANT').status).toBe('inactive');
  });
});

describe('POST /api/flags: evidence', () => {
  // @spec MDATA-FLAG-021
  it('rejects an evidence-relaxing field and stores no field beyond the envelope and the designed flag fields', async () => {
    const server = await startServer();
    await expectRejected(server, { ...RED_FLAG, evidenceOptional: true }, ['evidenceOptional']);
    await expectRejected(server, { ...CRITICAL_FAILURE, requireEvidence: false }, ['requireEvidence']);

    const red = await createFlag(server.client, RED_FLAG);
    const critical = await createFlag(server.client, CRITICAL_FAILURE);
    for (const flag of [red, critical]) {
      const stored = server.repo.get('flags', flag.id);
      const extra = Object.keys(stored).filter((key) => !FLAG_KEYS.includes(key));
      expect(extra).toEqual([]);
    }
  });
});
