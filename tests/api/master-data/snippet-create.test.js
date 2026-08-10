// @vitest-environment node
//
// API tests for the snippet create (sub-slice 2c addendum, built before
// EVAL's 2e): POST /api/snippets, the `snippets.create` action the seed calls
// through DATA's action entry. It covers the SNP-<ULID> ID, the Active status,
// the stored fields, the field rules, title uniqueness per program and field
// kind ranked last in business validation, the placeholder rule, the
// MRN-like digit-run rule, the snippet.created audit event and the
// Administrator-only permission.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md:
//   - Data Model, Snippet: `id` SNP-<ULID>; `programCode` exactly one program,
//     which must exist when newly set; `fieldKind` one of rubric_comment,
//     flag_comment, return_reason, ops_instructions, coaching_notes; `title`
//     1 to 60 characters, unique case-insensitively among non-deleted
//     snippets with the same programCode and fieldKind; `body` multiline, 1
//     to 1,000 characters; `rubricCode` and `flagCode` optional tags that
//     must name a rubric or flag that is not soft-deleted when newly set;
//     `ratingBand` low, mid, high or null; `status`; no `revision`;
//   - Placeholders: only `{rubric}`, `{timestamp}` and `{flag}`; any other
//     brace-delimited token is refused on save with every unknown token named;
//   - No patient identifiers: a title or body holding a run of six or more
//     digits (single spaces or hyphens between digits do not break the run)
//     is refused on that path with "Remove the digit sequence {match}.
//     Snippets must not hold patient identifiers.";
//   - Lifecycles: a snippet is created `active`;
//   - Write Actions and Errors: Create snippet `POST /api/snippets` with
//     `programCode`, `fieldKind`, `title`, `body`, `rubricCode?`,
//     `ratingBand?`, `flagCode?`; `409 DUPLICATE_KEY` only when uniqueness is
//     the sole failure, otherwise `422` listing every path with
//     `details.collection` and `details.key`; audit code `snippet.created`;
//     Permission declarations: `snippets.create` with `masterdata.manage`;
//   - Master records: multiline text is normalized (`\r\n` to `\n`, trimmed)
//     and limits count the normalized text;
// and docs/intent/data-platform/data-platform-design.md (Record envelope,
// Endpoint style, Error envelope, Audit Event Store).
//
// The server runs in-process with the real IAM, MDATA and SLA components, a
// temporary store, the manual clock and a signed-in Administrator. Every test
// starts from one prepared store (mdata-store-setup.js): programs HAVEN and
// OTHER, rubric L1 (Active) and L2 (soft-deleted), flag RF-04 (Active) and
// RF-06 (soft-deleted), an Active HAVEN rubric_comment snippet titled
// "Callback not confirmed" and a soft-deleted one titled "Retired wording".
//
// Read where no design names more: optional tags left out of the body are
// stored as null or left out (the test accepts either and checks no other
// key); the unknown-token message names each token as written, braces
// included.
//
// Test data only: every phrase and number below is synthetic.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { IAM_TEST_ACCOUNTS } from '../../helpers/server/iam-test-server.js';
import {
  auditEventById,
  createFlag,
  createProgram,
  createRubric,
  prepareMasterDataStore,
  RELOAD_ISO,
  softDeleteStored,
  startFromDocument,
} from '../../helpers/server/mdata-store-setup.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ADMIN = IAM_TEST_ACCOUNTS.admin;
const ACCOUNTS = Object.freeze([
  IAM_TEST_ACCOUNTS.admin,
  IAM_TEST_ACCOUNTS.qas,
  IAM_TEST_ACCOUNTS.qaLead,
  IAM_TEST_ACCOUNTS.opsPersonnel,
  IAM_TEST_ACCOUNTS.opsLead,
  IAM_TEST_ACCOUNTS.director,
]);

const SNP_RE = /^SNP-[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const ENVELOPE_KEYS = ['createdAtIso', 'createdByUserId', 'deleted', 'id', 'updatedAtIso', 'updatedByUserId', 'version'];
const SNIPPET_FIELDS = ['body', 'fieldKind', 'flagCode', 'programCode', 'ratingBand', 'rubricCode', 'status', 'title'];
const MRN_MESSAGE = (match) => `Remove the digit sequence ${match}. Snippets must not hold patient identifiers.`;

let prepared;

beforeAll(async () => {
  prepared = await prepareMasterDataStore({
    serverOptions: { accounts: ACCOUNTS },
    async setup(server) {
      const l1 = await createRubric(server.client, { name: 'Greeting and verification' });
      const l2 = await createRubric(server.client, { name: 'Retired hold etiquette' });
      await createProgram(server.client, { programCode: 'HAVEN', name: 'Haven' });
      await createProgram(server.client, { programCode: 'OTHER', name: 'Other Program' });
      await createFlag(server.client, {
        code: 'RF-04',
        kind: 'red_flag',
        name: 'Missed callback',
        description: 'The navigator did not schedule the promised callback.',
        severity: 'high',
        programCodes: ['HAVEN'],
      });
      const rf06 = await createFlag(server.client, {
        code: 'RF-06',
        kind: 'red_flag',
        name: 'Retired flag',
        description: 'A flag retired before the pilot.',
        severity: 'medium',
        programCodes: ['HAVEN'],
      });
      const kept = await server.client.create('snippets', {
        programCode: 'HAVEN',
        fieldKind: 'rubric_comment',
        title: 'Callback not confirmed',
        body: 'Under {rubric} the navigator did not confirm the callback.',
      });
      expectActionEnvelope(kept, { status: 201 });
      const retired = await server.client.create('snippets', {
        programCode: 'HAVEN',
        fieldKind: 'rubric_comment',
        title: 'Retired wording',
        body: 'Old wording kept for history.',
      });
      expectActionEnvelope(retired, { status: 201 });
      return { l1, l2, rf06, keptId: kept.body.data.id, retiredId: retired.body.data.id };
    },
    edit(document, context) {
      softDeleteStored(document, 'rubrics', context.l2.id);
      softDeleteStored(document, 'flags', context.rf06.id);
      softDeleteStored(document, 'snippets', context.retiredId);
    },
  });
}, 60000);

afterEach(async () => {
  await closeAllTestServers();
});

function start() {
  return startFromDocument(prepared.document, { accounts: ACCOUNTS });
}

function snippetBody(overrides = {}) {
  return {
    programCode: 'HAVEN',
    fieldKind: 'rubric_comment',
    title: 'Next step not explained',
    body: 'At {timestamp} the navigator did not explain the next step for {rubric}.',
    ...overrides,
  };
}

async function expectCreated(server, body) {
  const res = await server.client.create('snippets', body);
  return expectActionEnvelope(res, { status: 201 }).data;
}

/** Sends a create expected to fail, and checks nothing was written. */
async function expectRejected(server, body, { status = 422, code = 'VALIDATION_FAILED', fields, details } = {}) {
  const revBefore = server.repo.storeRev();
  const countBefore = server.repo.list('snippets', { includeDeleted: true }).length;
  const auditsBefore = server.auditEvents().length;
  const res = await server.client.create('snippets', body);
  const error = expectErrorEnvelope(res, { status, code, fields, details });
  expect(server.repo.storeRev()).toBe(revBefore);
  expect(server.repo.list('snippets', { includeDeleted: true })).toHaveLength(countBefore);
  expect(server.auditEvents()).toHaveLength(auditsBefore);
  return error;
}

describe('POST /api/snippets: the created record', () => {
  // @spec MDATA-SNIP-001, MDATA-SNIP-002, MDATA-SNIP-003, MDATA-REC-001, MDATA-REC-002, MDATA-REC-003, MDATA-REC-012, MDATA-AUDIT-010, MDATA-WRITE-020, DATA-ID-018
  it('creates an Active SNP-<ULID> snippet holding only the snippet fields and the envelope, with one snippet.created event', async () => {
    const server = await start();
    const revBefore = server.repo.storeRev();
    const res = await server.client.create('snippets', snippetBody({ rubricCode: 'L1', ratingBand: 'low', flagCode: 'RF-04' }));
    const body = expectActionEnvelope(res, { status: 201 });
    const id = body.data.id;

    expect(id).toMatch(SNP_RE);
    expect(res.headers.location).toBe(`/api/snippets/${id}`);
    expect(body.data).toEqual({
      id,
      version: 1,
      createdAtIso: RELOAD_ISO,
      createdByUserId: ADMIN.id,
      updatedAtIso: RELOAD_ISO,
      updatedByUserId: ADMIN.id,
      deleted: null,
      programCode: 'HAVEN',
      fieldKind: 'rubric_comment',
      title: 'Next step not explained',
      body: 'At {timestamp} the navigator did not explain the next step for {rubric}.',
      rubricCode: 'L1',
      ratingBand: 'low',
      flagCode: 'RF-04',
      status: 'active',
    });
    expect(Object.keys(server.repo.get('snippets', id)).sort()).toEqual([...ENVELOPE_KEYS, ...SNIPPET_FIELDS].sort());
    expect(body.effects.created).toContainEqual({ collection: 'snippets', id, version: 1 });
    expect(body.meta.storeRev).toBe(revBefore + 1);

    expect(body.meta.auditEventIds).toHaveLength(1);
    expect(auditEventById(server, body.meta.auditEventIds[0])).toMatchObject({
      action: 'snippet.created',
      entityType: 'snippet',
      entityId: id,
      actorUserId: ADMIN.id,
      source: 'user',
    });
  });

  // @spec MDATA-SNIP-003, MDATA-SNIP-002
  it('accepts a create without the optional tags and stores no revision and no other field', async () => {
    const server = await start();
    const data = await expectCreated(server, snippetBody());
    const stored = server.repo.get('snippets', data.id);
    expect(stored.status).toBe('active');
    expect('revision' in stored).toBe(false);
    for (const key of Object.keys(stored)) expect([...ENVELOPE_KEYS, ...SNIPPET_FIELDS]).toContain(key);
    for (const tag of ['rubricCode', 'ratingBand', 'flagCode']) expect(stored[tag] ?? null).toBeNull();
  });

  // @spec MDATA-SNIP-005
  it.each(['rubric_comment', 'flag_comment', 'return_reason', 'ops_instructions', 'coaching_notes'])('accepts the field kind %s', async (fieldKind) => {
    const server = await start();
    const data = await expectCreated(server, snippetBody({ fieldKind, title: `Kind ${fieldKind}` }));
    expect(data.fieldKind).toBe(fieldKind);
  });

  // @spec MDATA-SNIP-008, MDATA-REC-010, MDATA-REC-011
  it('normalizes the body (CRLF to LF, trimmed) and counts the limit on the normalized text', async () => {
    const server = await start();
    const raw = `  ${'a'.repeat(500)}\r\n${'b'.repeat(499)}  `;
    const data = await expectCreated(server, snippetBody({ body: raw }));
    expect(data.body).toBe(`${'a'.repeat(500)}\n${'b'.repeat(499)}`);
    expect(data.body).toHaveLength(1000);
  });
});

describe('POST /api/snippets: field rules', () => {
  // @spec MDATA-SNIP-004
  it('rejects a programCode that names no program at programCode', async () => {
    const server = await start();
    await expectRejected(server, snippetBody({ programCode: 'NOPROG' }), { fields: ['programCode'] });
  });

  // @spec MDATA-SNIP-005
  it('rejects an unknown field kind at fieldKind', async () => {
    const server = await start();
    await expectRejected(server, snippetBody({ fieldKind: 'comment' }), { fields: ['fieldKind'] });
    await expectRejected(server, snippetBody({ fieldKind: 'Rubric comment' }), { fields: ['fieldKind'] });
  });

  // @spec MDATA-SNIP-006
  it('rejects a title of 0 or 61 characters at title and accepts 60', async () => {
    const server = await start();
    await expectRejected(server, snippetBody({ title: '' }), { fields: ['title'] });
    await expectRejected(server, snippetBody({ title: 'T'.repeat(61) }), { fields: ['title'] });
    const data = await expectCreated(server, snippetBody({ title: 'T'.repeat(60) }));
    expect(data.title).toBe('T'.repeat(60));
  });

  // @spec MDATA-SNIP-008
  it('rejects an empty body and a body of 1,001 characters after normalization at body', async () => {
    const server = await start();
    await expectRejected(server, snippetBody({ body: '' }), { fields: ['body'] });
    await expectRejected(server, snippetBody({ body: '   \r\n  ' }), { fields: ['body'] });
    await expectRejected(server, snippetBody({ body: 'x'.repeat(1001) }), { fields: ['body'] });
  });

  // @spec MDATA-SNIP-009
  it('rejects a rubricCode naming no rubric or only a soft-deleted rubric at rubricCode', async () => {
    const server = await start();
    await expectRejected(server, snippetBody({ rubricCode: 'L99' }), { fields: ['rubricCode'] });
    await expectRejected(server, snippetBody({ rubricCode: 'L2' }), { fields: ['rubricCode'] });
    const data = await expectCreated(server, snippetBody({ rubricCode: 'L1' }));
    expect(data.rubricCode).toBe('L1');
  });

  // @spec MDATA-SNIP-010
  it('rejects a flagCode naming no flag or only a soft-deleted flag at flagCode', async () => {
    const server = await start();
    await expectRejected(server, snippetBody({ fieldKind: 'flag_comment', flagCode: 'RF-99' }), { fields: ['flagCode'] });
    await expectRejected(server, snippetBody({ fieldKind: 'flag_comment', flagCode: 'RF-06' }), { fields: ['flagCode'] });
    const data = await expectCreated(server, snippetBody({ fieldKind: 'flag_comment', flagCode: 'RF-04' }));
    expect(data.flagCode).toBe('RF-04');
  });

  // @spec MDATA-SNIP-011
  it('rejects a ratingBand other than low, mid, high or null at ratingBand', async () => {
    const server = await start();
    await expectRejected(server, snippetBody({ ratingBand: 'medium' }), { fields: ['ratingBand'] });
    await expectRejected(server, snippetBody({ ratingBand: 'LOW' }), { fields: ['ratingBand'] });
    for (const [i, ratingBand] of ['low', 'mid', 'high', null].entries()) {
      const data = await expectCreated(server, snippetBody({ title: `Band case ${i + 1}`, ratingBand }));
      expect(data.ratingBand ?? null).toBe(ratingBand);
    }
  });
});

describe('POST /api/snippets: placeholders (MDATA-SNIP-012)', () => {
  // @spec MDATA-SNIP-012
  it('accepts a body holding only {rubric}, {timestamp} and {flag}', async () => {
    const server = await start();
    const data = await expectCreated(server, snippetBody({ body: '{rubric} at {timestamp}: {flag}, then {rubric} again.' }));
    expect(data.body).toBe('{rubric} at {timestamp}: {flag}, then {rubric} again.');
  });

  // @spec MDATA-SNIP-012
  it('rejects a body with other brace-delimited tokens at body, naming every unknown token', async () => {
    const server = await start();
    const error = await expectRejected(server, snippetBody({ body: 'Hello {caller}, about {rubric} on {date}.' }), { fields: ['body'] });
    expect(error.fields.body).toContain('{caller}');
    expect(error.fields.body).toContain('{date}');
    expect(error.fields.body).not.toContain('{rubric}');
  });

  // @spec MDATA-SNIP-012
  it('rejects an unknown token that differs from a placeholder only by case or spacing', async () => {
    const server = await start();
    const error = await expectRejected(server, snippetBody({ body: 'About {Rubric} and { flag }.' }), { fields: ['body'] });
    expect(error.fields.body).toContain('{Rubric}');
    expect(error.fields.body).toContain('{ flag }');
  });
});

describe('POST /api/snippets: no patient identifiers (MDATA-SNIP-013)', () => {
  // @spec MDATA-SNIP-013, MDATA-SNIP-014
  it('rejects a title holding a six-digit run at title with the designed message', async () => {
    const server = await start();
    const error = await expectRejected(server, snippetBody({ title: 'Account 123456' }), { fields: ['title'] });
    expect(error.fields.title).toBe(MRN_MESSAGE('123456'));
  });

  // @spec MDATA-SNIP-013, MDATA-SNIP-014
  it('rejects a body holding a hyphen-separated run or a SYN- record number at body', async () => {
    const server = await start();
    const hyphen = await expectRejected(server, snippetBody({ body: 'The caller read 123-456 aloud.' }), { fields: ['body'] });
    expect(hyphen.fields.body).toBe(MRN_MESSAGE('123-456'));
    const syn = await expectRejected(server, snippetBody({ body: 'Record SYN-654321 was opened.' }), { fields: ['body'] });
    expect(syn.fields.body).toBe(MRN_MESSAGE('654321'));
  });

  // @spec MDATA-SNIP-013
  it('reports the title and the body together when both hold a digit run', async () => {
    const server = await start();
    await expectRejected(server, snippetBody({ title: 'Seen 2026-10-05', body: 'Call 555 123 4567 back.' }), { fields: ['title', 'body'] });
  });

  // @spec MDATA-SNIP-013
  it('accepts short numbers that are not a six-digit run', async () => {
    const server = await start();
    const data = await expectCreated(server, snippetBody({ title: 'Rated 2 of 5', body: 'Call back within 48 hours, step 3 of 12.' }));
    expect(data.body).toBe('Call back within 48 hours, step 3 of 12.');
  });
});

describe('POST /api/snippets: title uniqueness (MDATA-SNIP-007)', () => {
  // @spec MDATA-SNIP-007, MDATA-ERR-001
  it('answers 409 DUPLICATE_KEY at title for a case-insensitive duplicate in the same program and field kind', async () => {
    const server = await start();
    const error = await expectRejected(server, snippetBody({ title: 'CALLBACK not Confirmed' }), {
      status: 409,
      code: 'DUPLICATE_KEY',
      fields: ['title'],
      details: { collection: 'snippets' },
    });
    expect(error.details.key).toBeDefined();
  });

  // @spec MDATA-SNIP-007, MDATA-ERR-005
  it('answers 422 listing title and the other failing path when uniqueness is not the only failure', async () => {
    const server = await start();
    const error = await expectRejected(server, snippetBody({ title: 'Callback not confirmed', ratingBand: 'medium' }), {
      status: 422,
      code: 'VALIDATION_FAILED',
      fields: ['ratingBand', 'title'],
      details: { collection: 'snippets' },
    });
    expect(error.details.key).toBeDefined();
  });

  // @spec MDATA-SNIP-007
  it('accepts the same title under another field kind or another program', async () => {
    const server = await start();
    await expectCreated(server, snippetBody({ title: 'Callback not confirmed', fieldKind: 'flag_comment' }));
    await expectCreated(server, snippetBody({ title: 'Callback not confirmed', programCode: 'OTHER' }));
  });

  // @spec MDATA-SNIP-007
  it('accepts the title of a soft-deleted snippet', async () => {
    const server = await start();
    const data = await expectCreated(server, snippetBody({ title: 'retired WORDING' }));
    expect(data.title).toBe('retired WORDING');
  });
});

describe('POST /api/snippets: permission (MDATA-WRITE-001, MDATA-WRITE-021)', () => {
  // @spec MDATA-WRITE-001, MDATA-WRITE-021
  it.each(['qas', 'qaLead', 'opsPersonnel', 'opsLead', 'director'])('answers 403 FORBIDDEN with details.action snippets.create to %s', async (key) => {
    const server = await start();
    const { client } = await server.signInAs(key);
    const revBefore = server.repo.storeRev();
    const res = await client.create('snippets', snippetBody({ title: `Attempt by ${key}` }));
    expectErrorEnvelope(res, { status: 403, code: 'FORBIDDEN', details: { action: 'snippets.create' } });
    expect(server.repo.storeRev()).toBe(revBefore);
  });
});
