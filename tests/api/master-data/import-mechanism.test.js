// @vitest-environment node
// HTTP tests for MDATA's shared CSV import mechanism (sub-slice 10a):
// decode, parse, header matching, preview, preview token and commit, run
// through the test-only `importTags` kind (tests/helpers/server/import-fixtures.js)
// at POST /api/import-tags/queries/importPreview and
// /api/import-tags/actions/importCommit, and the parts every kind shares
// checked on the Care Navigator and flag kinds at their own endpoints.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md,
// Shared CSV Import Mechanism:
//   - Decode and parse: limits (700 KB, 5,000 data rows, 64 columns), the
//     byte-order mark, strict UTF-8 then Windows-1252 with "Read as
//     Windows-1252" in the preview, RFC 4180, the unterminated-quote line,
//     blank records; headers trimmed and matched case-insensitively against
//     column names and aliases, a duplicate header or a missing required
//     column rejecting the file, unknown columns listed as ignored; cells
//     trimmed, short rows padded, long rows skipped ("Row has more values
//     than columns"), source line numbers kept; values stored as entered and
//     a leading `=`, `+`, `-`, `@` flagged ("Starts with a formula
//     character"); a file-level rejection is 422 VALIDATION_FAILED on
//     `fields.contentBase64`;
//   - Preview and commit: one outcome per row (create, merge, unchanged,
//     skip) against the committed store and earlier rows; the preview lists
//     every row, writes nothing and keeps nothing; previewToken is the
//     SHA-256 of the canonical JSON of { kind, fileSha256, encoding,
//     storeEpoch, rows }; the commit re-evaluates the submitted bytes in one
//     transaction, answers 409 IMPORT_STALE with the fresh preview in
//     `details.preview` when the token differs, applies every create and
//     merge when it is equal, refuses a commit with nothing to apply (422,
//     "No row would create or change a record"); merges only add; one audit
//     event per applied row with its `details.import.line`; `data` and
//     `effects` list each created or merged record once;
//   - Import kinds: the Care Navigator and flag endpoints, Administrator-only;
//     a later duplicate key skipped with "Duplicate of line N"; a token
//     naming an Inactive program unresolved with reason `inactive` and never
//     assigned;
// and docs/intent/data-platform/data-platform-design.md (the Idempotency-Key
// header on every action; canonicalJson of server/http/idempotency.js).
//
// The preview shape these tests pin beyond the design: `data` holds
// `encoding` (`utf-8` or `windows-1252`), `ignoredColumns` (the trimmed
// header text of each unknown column), `rows` of { line, outcome, reason,
// matchedId, matchedVersion, values, notes, unresolvedProgramTokens },
// `counts` { create, merge, unchanged, skip } and `previewToken` (hex). The
// file-level "Read as Windows-1252" statement is looked for anywhere in the
// preview outside `rows`.
//
// MDATA-CSV-018 trims every cell, so a leading tab or CR never reaches the
// stored value; the formula-character tests use `=`, `+`, `-` and `@`.
//
// Test data only: every name, code and employee ID below is fictional.

import { createHash } from 'node:crypto';

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { canonicalJson } from '../../../server/http/idempotency.js';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { IAM_TEST_ACCOUNTS, storedUserRecord } from '../../helpers/server/iam-test-server.js';
import { buildImportTagRecord, csvBase64, fileSha256, IMPORT_TAGS, importFixtureComponent } from '../../helpers/server/import-fixtures.js';
import {
  createActiveProgram,
  createCareNavigator,
  createFlag,
  createProgram,
  prepareMasterDataStore,
  startFromDocument,
} from '../../helpers/server/mdata-store-setup.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ACCOUNTS = Object.freeze([IAM_TEST_ACCOUNTS.admin, IAM_TEST_ACCOUNTS.qas]);

const TAG_HEADER = Object.freeze(['code', 'name', 'programs', 'note']);
const FORMULA_NOTE = 'Starts with a formula character';
const NOTHING_TO_APPLY = 'No row would create or change a record';
const HEX64 = /^[0-9a-f]{64}$/;

let prepared;

beforeAll(async () => {
  prepared = await prepareMasterDataStore({
    setup: async (server) => {
      await createActiveProgram(server.client, { programCode: 'HAVEN', name: 'Haven' });
      await createActiveProgram(server.client, { programCode: 'OTHER', name: 'Other Program' });
      await createProgram(server.client, { programCode: 'DORMANT', name: 'Dormant Program' });
      const jordan = await createCareNavigator(server.client, { name: 'Jordan Avery', employeeId: 'E-200', programCodes: ['HAVEN'] });
      const res = await server.client.action('careNavigators', jordan.id, 'deactivate', { baseVersion: jordan.version });
      if (res.status !== 200) throw new Error(`Deactivating Jordan Avery failed: ${JSON.stringify(res.body)}`);
      const flag = await createFlag(server.client, {
        code: 'RF-50',
        kind: 'red_flag',
        name: 'Missed callback',
        description: 'The promised callback was not made.',
        severity: 'medium',
        programCodes: ['HAVEN'],
      });
      return { jordanId: jordan.id, flagId: flag.id };
    },
    edit: (document) => {
      document.users = ACCOUNTS.map(storedUserRecord);
      // T0 is the committed tag the merge and unchanged rows match.
      document.importTags = [buildImportTagRecord({ n: 0, code: 'T0', name: 'Existing tag', programCodes: ['HAVEN'] })];
    },
  });
}, 60000);

afterEach(async () => {
  await closeAllTestServers();
});

function start(edit) {
  const document = structuredClone(prepared.document);
  if (edit) edit(document);
  return startFromDocument(document, { accounts: [...ACCOUNTS], extraComponents: [importFixtureComponent], signInAs: 'admin' });
}

function tagFile(rows, options) {
  return csvBase64([TAG_HEADER, ...rows], options);
}

function preview(client, contentBase64, { fileName = 'tags.csv', collection = IMPORT_TAGS } = {}) {
  return client.query(collection, 'importPreview', { fileName, contentBase64 });
}

async function previewData(client, contentBase64, options) {
  const res = await preview(client, contentBase64, options);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data;
}

function commit(client, body, { collection = IMPORT_TAGS, ...opts } = {}) {
  return client.bulk(collection, 'importCommit', { fileName: 'tags.csv', ...body }, opts);
}

function tags(server) {
  return server.repo.list(IMPORT_TAGS, { includeDeleted: true });
}

function tagByCode(server, code) {
  return tags(server).find((t) => t.code === code);
}

function rowAt(data, line) {
  return data.rows.find((r) => r.line === line);
}

/** The preview outside its rows, as text (the file-level statements). */
function fileLevelText(data) {
  const { rows, ...rest } = data;
  return JSON.stringify(rest);
}

/** Sends a preview expected to be rejected whole on contentBase64 and checks nothing was written. */
async function expectFileRejected(server, contentBase64, messagePattern) {
  const revBefore = server.repo.storeRev();
  const res = await preview(server.client, contentBase64);
  const error = expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['contentBase64'] });
  if (messagePattern) expect(error.fields.contentBase64).toMatch(messagePattern);
  expect(server.repo.storeRev()).toBe(revBefore);
  return error;
}

describe('file-level rejections', () => {
  // @spec MDATA-CSV-002
  it('rejects a file larger than 700 KB whole, naming the limit', async () => {
    const server = await start();
    const head = 'code,name\r\nT1,';
    await expectFileRejected(server, csvBase64(head + 'x'.repeat(700 * 1024 + 1 - head.length)), /700\s?KB/i);
  });

  // @spec MDATA-CSV-003
  it('rejects a file with more than 5,000 data rows whole, naming the limit', async () => {
    const server = await start();
    const rows = Array.from({ length: 5001 }, (_, i) => [`R${i + 1}`, 'Row']);
    await expectFileRejected(server, csvBase64([['code', 'name'], ...rows]), /5,?000/);
  });

  // @spec MDATA-CSV-004
  it('rejects a file with more than 64 columns whole, naming the limit', async () => {
    const server = await start();
    const header = ['code', 'name', ...Array.from({ length: 63 }, (_, i) => `extra${i + 1}`)];
    await expectFileRejected(server, csvBase64([header, header.map(() => 'v')]), /\b64\b/);
  });

  // @spec MDATA-CSV-012
  it('rejects an unterminated quoted field, naming the line where it began', async () => {
    const server = await start();
    await expectFileRejected(server, csvBase64('code,name\r\nT1,ok\r\nT2,"open\r\nstill open\r\nT3,last'), /line 3\b/i);
  });

  // @spec MDATA-CSV-015
  it('rejects a duplicate header, compared after trimming and case-insensitively', async () => {
    const server = await start();
    await expectFileRejected(server, csvBase64([['code', 'name', ' CODE '], ['T1', 'One', 'T1']]));
  });

  // @spec MDATA-CSV-016
  it('rejects a file whose header lacks a required column of the kind', async () => {
    const server = await start();
    await expectFileRejected(server, csvBase64([['code', 'programs'], ['T1', 'HAVEN']]));
  });

  // @spec MDATA-CSV-024
  it('rejects a file that is neither strict UTF-8 nor Windows-1252', async () => {
    const server = await start();
    const bytes = Buffer.concat([Buffer.from('code,name\r\nT1,Bad '), Buffer.from([0x81])]);
    await expectFileRejected(server, bytes.toString('base64'));
  });

  // @spec MDATA-CSV-024, MDATA-IMPORT-011
  it('rejects the same undecodable file at commit, writing nothing', async () => {
    const server = await start();
    const revBefore = server.repo.storeRev();
    const bytes = Buffer.concat([Buffer.from('code,name\r\nT1,Bad '), Buffer.from([0x8d])]);
    const res = await commit(server.client, { contentBase64: bytes.toString('base64'), previewToken: 'a'.repeat(64) });
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['contentBase64'] });
    expect(server.repo.storeRev()).toBe(revBefore);
  });
});

describe('decoding, headers and rows in the preview', () => {
  // @spec MDATA-CSV-001, MDATA-CSV-005, MDATA-IMPORT-002
  it('decodes and parses the file on the server, strips a byte-order mark and needs no Idempotency-Key', async () => {
    const server = await start();
    const res = await preview(server.client, tagFile([['T1', 'Tag one', 'HAVEN', '']], { bom: true }));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const data = res.body.data;
    expect(data.encoding).toBe('utf-8');
    expect(data.rows).toHaveLength(1);
    expect(data.rows[0]).toMatchObject({ line: 2, outcome: 'create', values: { code: 'T1', name: 'Tag one', programCodes: ['HAVEN'] } });
    expect(data.ignoredColumns).toEqual([]);
  });

  // @spec MDATA-CSV-006, MDATA-CSV-007, MDATA-CSV-008
  it('reads a Windows-1252 file and states "Read as Windows-1252"; a UTF-8 file has no such statement', async () => {
    const server = await start();
    const rows = [['T1', 'Café crème €', 'HAVEN', '']];
    const legacy = await previewData(server.client, tagFile(rows, { encoding: 'windows-1252' }));
    expect(legacy.encoding).toBe('windows-1252');
    expect(legacy.rows[0].values.name).toBe('Café crème €');
    expect(fileLevelText(legacy)).toContain('Read as Windows-1252');

    const utf8 = await previewData(server.client, tagFile(rows));
    expect(utf8.encoding).toBe('utf-8');
    expect(utf8.rows[0].values.name).toBe('Café crème €');
    expect(fileLevelText(utf8)).not.toContain('Read as Windows-1252');
  });

  // @spec MDATA-CSV-014, MDATA-CSV-017
  it('trims headers, matches names and aliases case-insensitively and lists unknown columns as ignored', async () => {
    const server = await start();
    const data = await previewData(
      server.client,
      csvBase64([
        ['  CODE ', 'Shoe size', 'Tag Name', ' PROGRAM', 'Colour '],
        ['T1', '42', 'Tag one', 'HAVEN', 'Blue'],
      ]),
    );
    expect(data.rows[0]).toMatchObject({ outcome: 'create', values: { code: 'T1', name: 'Tag one', programCodes: ['HAVEN'] } });
    expect(data.ignoredColumns).toEqual(['Shoe size', 'Colour']);
    expect(JSON.stringify(data.rows[0].values)).not.toMatch(/Blue|42/);
  });

  // @spec MDATA-CSV-009, MDATA-CSV-010, MDATA-CSV-018
  it('trims every cell, quoted cells included, and keeps quoted commas and quotes', async () => {
    const server = await start();
    const data = await previewData(server.client, csvBase64('code,name,programs,note\r\n  T1  ,"  Tag, one  ", HAVEN ,"  say ""hi""  "'));
    expect(data.rows[0].values).toEqual({ code: 'T1', name: 'Tag, one', programCodes: ['HAVEN'], note: 'say "hi"' });
  });

  // @spec MDATA-CSV-019
  it('pads a row with fewer cells than headers with empty values', async () => {
    const server = await start();
    const data = await previewData(server.client, csvBase64('code,name,programs,note\r\nT1,Tag one'));
    expect(data.rows[0]).toMatchObject({ line: 2, outcome: 'create', values: { code: 'T1', name: 'Tag one', programCodes: [], note: '' } });
  });

  // @spec MDATA-CSV-020
  it('skips a row with more cells than headers with "Row has more values than columns"', async () => {
    const server = await start();
    const data = await previewData(server.client, tagFile([['T1', 'Tag one', 'HAVEN', '', 'surplus'], ['T2', 'Tag two', 'HAVEN', '']]));
    expect(rowAt(data, 2)).toMatchObject({ outcome: 'skip', reason: 'Row has more values than columns' });
    expect(rowAt(data, 3)).toMatchObject({ outcome: 'create' });
  });

  // @spec MDATA-CSV-011, MDATA-CSV-013, MDATA-CSV-021
  it('keeps each row\'s source line number across blank records, multi-line fields and lone CRs', async () => {
    const server = await start();
    // 1 header; 2 blank; 3 T1; 4 and 5 T2's quoted note; 6 blank; 7 T3 after a lone CR.
    const text = 'code,name,programs,note\n\nT1,One,HAVEN,\nT2,Two,HAVEN,"first\nsecond"\r\n\rT3,Three,HAVEN,';
    const data = await previewData(server.client, csvBase64(text));
    expect(data.rows.map((r) => [r.line, r.values?.code])).toEqual([
      [3, 'T1'],
      [4, 'T2'],
      [7, 'T3'],
    ]);
    expect(rowAt(data, 4).values.note).toBe('first\nsecond');
  });

  // @spec MDATA-CSV-023
  it('flags a value beginning with =, +, - or @ with "Starts with a formula character" and leaves other rows unflagged', async () => {
    const server = await start();
    const data = await previewData(
      server.client,
      tagFile([
        ['T1', 'One', 'HAVEN', '=SUM(A1:A2)'],
        ['T2', '+Plus', 'HAVEN', ''],
        ['T3', 'Three', 'HAVEN', '-5'],
        ['T4', '@mention', 'HAVEN', ''],
        ['T5', 'Plain', 'HAVEN', 'a=b'],
      ]),
    );
    for (const line of [2, 3, 4, 5]) expect(rowAt(data, line).notes).toContain(FORMULA_NOTE);
    expect(rowAt(data, 6).notes).not.toContain(FORMULA_NOTE);
    expect(rowAt(data, 2).values.note).toBe('=SUM(A1:A2)');
  });

  // @spec MDATA-CSV-022, MDATA-CSV-001
  it('stores values that begin with a formula character exactly as entered', async () => {
    const server = await start();
    const contentBase64 = tagFile([
      ['T1', '=HYPERLINK("x")', 'HAVEN', '=SUM(A1:A2)'],
      ['T2', '+Plus', 'HAVEN', '-5'],
      ['T3', '@mention', 'HAVEN', '@x'],
    ]);
    const data = await previewData(server.client, contentBase64);
    const res = await commit(server.client, { contentBase64, previewToken: data.previewToken });
    expectActionEnvelope(res);
    expect(tagByCode(server, 'T1')).toMatchObject({ name: '=HYPERLINK("x")', note: '=SUM(A1:A2)' });
    expect(tagByCode(server, 'T2')).toMatchObject({ name: '+Plus', note: '-5' });
    expect(tagByCode(server, 'T3')).toMatchObject({ name: '@mention', note: '@x' });
  });

  // The trim of MDATA-CSV-018 runs first, so the formula rules apply to the trimmed value.
  // @spec MDATA-CSV-022, MDATA-CSV-023, MDATA-CSV-018
  it('trims a leading tab or CR before the formula rules: the value is stored from its formula character on, and flagged', async () => {
    const server = await start();
    const contentBase64 = tagFile([
      ['T1', 'One', 'HAVEN', '\t=x'],
      ['T2', 'Two', 'HAVEN', '\r+y'],
    ]);
    const data = await previewData(server.client, contentBase64);
    expect(rowAt(data, 2).values.note).toBe('=x');
    expect(rowAt(data, 2).notes).toContain(FORMULA_NOTE);
    expect(rowAt(data, 3).values.note).toBe('+y');
    expect(rowAt(data, 3).notes).toContain(FORMULA_NOTE);
    expectActionEnvelope(await commit(server.client, { contentBase64, previewToken: data.previewToken }));
    expect(tagByCode(server, 'T1').note).toBe('=x');
    expect(tagByCode(server, 'T2').note).toBe('+y');
  });
});

describe('the preview', () => {
  // Line 2 creates T5, line 3 merges OTHER into the committed T0, line 4
  // repeats line 3's code (case-insensitive) and line 5 has no code.
  const MIXED = Object.freeze([
    ['T5', 'Tag five', 'HAVEN', ''],
    ['T0', 'Existing tag', 'OTHER', ''],
    ['t0', 'Existing tag', 'HAVEN', ''],
    ['', 'No code', 'HAVEN', ''],
  ]);

  // @spec MDATA-IMPORT-003, MDATA-IMPORT-004, MDATA-IMPORT-007
  it('lists every row with one outcome, its reason, match, values, notes and unresolved tokens, plus encoding, counts and token', async () => {
    const server = await start((doc) => {
      // T9 already holds HAVEN, so line 4 matches it and adds nothing.
      doc.importTags.push(buildImportTagRecord({ n: 9, code: 'T9', name: 'Settled tag', programCodes: ['HAVEN'] }));
    });
    const t0 = tagByCode(server, 'T0');
    const t9 = tagByCode(server, 'T9');
    const data = await previewData(
      server.client,
      tagFile([
        ['T5', 'Tag five', 'HAVEN', ''],
        ['T0', 'Existing tag', 'OTHER', ''],
        ['T9', 'Settled tag', 'HAVEN', ''],
        ['', 'No code', 'HAVEN', ''],
      ]),
    );

    expect(data.rows.map((r) => r.line)).toEqual([2, 3, 4, 5]);
    for (const row of data.rows) {
      expect(Object.keys(row).sort()).toEqual(
        ['line', 'matchedId', 'matchedVersion', 'notes', 'outcome', 'reason', 'unresolvedProgramTokens', 'values'].sort(),
      );
      expect(['create', 'merge', 'unchanged', 'skip']).toContain(row.outcome);
      expect(typeof row.reason).toBe('string');
      expect(Array.isArray(row.notes)).toBe(true);
      expect(Array.isArray(row.unresolvedProgramTokens)).toBe(true);
    }
    expect(rowAt(data, 2)).toMatchObject({ outcome: 'create', matchedId: null, matchedVersion: null });
    expect(rowAt(data, 3)).toMatchObject({
      outcome: 'merge',
      matchedId: t0.id,
      matchedVersion: t0.version,
      values: { code: 'T0', name: 'Existing tag', programCodes: ['HAVEN', 'OTHER'] },
    });
    // A match that would add nothing is unchanged.
    expect(rowAt(data, 4)).toMatchObject({ outcome: 'unchanged', matchedId: t9.id, matchedVersion: t9.version });
    expect(rowAt(data, 5)).toMatchObject({ outcome: 'skip', reason: 'Code is required' });

    expect(data.encoding).toBe('utf-8');
    expect(data.counts).toEqual({ create: 1, merge: 1, unchanged: 1, skip: 1 });
    expect(data.previewToken).toMatch(HEX64);
  });

  // @spec MDATA-IMPORT-005
  it('computes outcomes against the committed store and the earlier rows of the same file', async () => {
    const server = await start();
    const data = await previewData(server.client, tagFile(MIXED));
    // Line 3 matches the committed T0; line 4 repeats line 3's code (case-insensitive).
    expect(rowAt(data, 3)).toMatchObject({ outcome: 'merge', matchedId: tagByCode(server, 'T0').id });
    expect(rowAt(data, 4)).toMatchObject({ outcome: 'skip', reason: 'Duplicate of line 3' });
  });

  // @spec MDATA-IMPORT-020
  it('shows unresolved program tokens on the row even when other tokens resolved', async () => {
    const server = await start();
    const data = await previewData(server.client, tagFile([['T1', 'Tag one', 'HAVEN; Nowhere |OTHER', '']]));
    expect(data.rows[0]).toMatchObject({ outcome: 'create', values: { programCodes: ['HAVEN', 'OTHER'] } });
    expect(data.rows[0].unresolvedProgramTokens).toEqual([{ token: 'Nowhere', reason: 'unknown' }]);
  });

  // @spec MDATA-IMPORT-008
  it('writes nothing, and a token from one server process commits on a fresh process over the same store', async () => {
    const first = await start();
    const contentBase64 = tagFile(MIXED);
    const revBefore = first.repo.storeRev();
    const auditBefore = first.auditEvents().length;
    const tagsBefore = structuredClone(tags(first));

    const a = await previewData(first.client, contentBase64);
    const b = await previewData(first.client, contentBase64);
    expect(b).toEqual(a);
    expect(first.repo.storeRev()).toBe(revBefore);
    expect(first.auditEvents()).toHaveLength(auditBefore);
    expect(tags(first)).toEqual(tagsBefore);
    await first.close();

    // Nothing of the preview is kept: a new process holds no preview state, yet the token commits.
    const second = await start();
    const res = await commit(second.client, { contentBase64, previewToken: a.previewToken });
    expectActionEnvelope(res);
    expect(tagByCode(second, 'T5')).toBeDefined();
  });

  // @spec MDATA-IMPORT-009
  it('computes previewToken as the SHA-256 of the canonical JSON of kind, fileSha256, encoding, storeEpoch and rows', async () => {
    const server = await start();
    const contentBase64 = tagFile(MIXED);
    const data = await previewData(server.client, contentBase64);
    const expected = createHash('sha256')
      .update(
        canonicalJson({
          kind: IMPORT_TAGS,
          fileSha256: fileSha256(contentBase64),
          encoding: data.encoding,
          storeEpoch: server.repo.storeEpoch(),
          rows: data.rows.map(({ line, outcome, reason, matchedId, matchedVersion, values }) => ({ line, outcome, reason, matchedId, matchedVersion, values })),
        }),
        'utf8',
      )
      .digest('hex');
    expect(data.previewToken).toBe(expected);
  });

  // @spec MDATA-IMPORT-009
  it('gives the same file a different token on a store with another storeEpoch', async () => {
    const contentBase64 = tagFile(MIXED);
    const first = await start();
    const a = await previewData(first.client, contentBase64);
    await first.close();
    const reseeded = await start((doc) => {
      doc.meta = { ...doc.meta, storeEpoch: '01JA4M2Q7X9K3T5V8B0C6D1E3G' };
    });
    const b = await previewData(reseeded.client, contentBase64);
    expect(b.rows).toEqual(a.rows);
    expect(b.previewToken).not.toBe(a.previewToken);
  });
});

describe('the commit', () => {
  // @spec MDATA-IMPORT-010
  it('needs an Idempotency-Key header and accepts { fileName, contentBase64, previewToken }', async () => {
    const server = await start();
    const contentBase64 = tagFile([['T1', 'Tag one', 'HAVEN', '']]);
    const { previewToken } = await previewData(server.client, contentBase64);
    const revBefore = server.repo.storeRev();

    const keyless = await commit(server.client, { contentBase64, previewToken }, { idempotencyKey: null });
    expectErrorEnvelope(keyless, { status: 422, code: 'VALIDATION_FAILED', fields: ['header.Idempotency-Key'] });
    expect(server.repo.storeRev()).toBe(revBefore);

    expectActionEnvelope(await commit(server.client, { contentBase64, previewToken }));
    expect(tagByCode(server, 'T1')).toBeDefined();
  });

  // @spec MDATA-IMPORT-014, MDATA-IMPORT-019, MDATA-IMPORT-018
  it('applies every create and merge row, returns those records in data with their refs in effects, and audits each with details.import', async () => {
    const server = await start((doc) => {
      doc.importTags.push(buildImportTagRecord({ n: 9, code: 'T9', name: 'Settled tag', programCodes: ['HAVEN'] }));
    });
    const t0 = tagByCode(server, 'T0');
    const t9 = structuredClone(tagByCode(server, 'T9'));
    const contentBase64 = tagFile([
      ['T5', 'Tag five', 'HAVEN', ''],
      ['T0', 'Existing tag', 'OTHER', ''],
      ['T9', 'Settled tag', 'HAVEN', ''],
      ['', 'No code', 'HAVEN', ''],
    ]);
    const { previewToken } = await previewData(server.client, contentBase64, { fileName: 'tags-october.csv' });
    const auditBefore = server.auditEvents().length;

    const res = await commit(server.client, { fileName: 'tags-october.csv', contentBase64, previewToken });
    const t5 = tagByCode(server, 'T5');
    expect(t5).toMatchObject({ code: 'T5', name: 'Tag five', programCodes: ['HAVEN'], status: 'active' });
    expect(tagByCode(server, 'T0')).toMatchObject({ version: t0.version + 1, programCodes: ['HAVEN', 'OTHER'] });
    // The unchanged and skipped rows wrote nothing.
    expect(tagByCode(server, 'T9')).toEqual(t9);
    expect(tags(server).filter((t) => t.name === 'No code')).toEqual([]);

    const body = expectActionEnvelope(res, {
      created: [{ collection: IMPORT_TAGS, id: t5.id, version: 1 }],
      changed: [{ collection: IMPORT_TAGS, id: t0.id, version: t0.version + 1 }],
    });
    expect(Array.isArray(body.data)).toBe(true);
    expect(body.data.map((r) => r.id).sort()).toEqual([t5.id, t0.id].sort());
    expect(body.data.find((r) => r.id === t0.id)).toMatchObject({ version: t0.version + 1, programCodes: ['HAVEN', 'OTHER'] });

    const events = server.auditEvents().slice(auditBefore);
    expect(events.map((e) => [e.action, e.entityId]).sort()).toEqual(
      [
        ['import_tag.created', t5.id],
        ['import_tag.updated', t0.id],
      ].sort(),
    );
    const sha = fileSha256(contentBase64);
    expect(events.find((e) => e.entityId === t5.id).details.import).toEqual({ fileName: 'tags-october.csv', fileSha256: sha, encoding: 'utf-8', line: 2 });
    expect(events.find((e) => e.entityId === t0.id).details.import).toEqual({ fileName: 'tags-october.csv', fileSha256: sha, encoding: 'utf-8', line: 3 });
    expect(new Set(events.map((e) => e.requestId)).size).toBe(1);
    expect(body.meta.auditEventIds.sort()).toEqual(events.map((e) => e.id).sort());
  });

  // @spec MDATA-IMPORT-011, MDATA-IMPORT-012, MDATA-ERR-003
  it('re-evaluates the submitted bytes: other bytes under a previewed token are 409 IMPORT_STALE with their fresh preview', async () => {
    const server = await start();
    const previewed = tagFile([['T1', 'Tag one', 'HAVEN', '']]);
    const submitted = tagFile([['T2', 'Tag two', 'HAVEN', '']]);
    const { previewToken } = await previewData(server.client, previewed);
    const fresh = await previewData(server.client, submitted);
    const revBefore = server.repo.storeRev();

    const res = await commit(server.client, { contentBase64: submitted, previewToken });
    const error = expectErrorEnvelope(res, { status: 409, code: 'IMPORT_STALE' });
    expect(error.details.preview).toEqual(fresh);
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(tagByCode(server, 'T1')).toBeUndefined();
    expect(tagByCode(server, 'T2')).toBeUndefined();
  });

  // A stale token outranks a field rule failure, which joins it in fields.
  // @spec MDATA-ERR-007, MDATA-ERR-003
  it('answers a stale commit whose fileName is over 255 characters as 409 IMPORT_STALE with fileName among the failing paths', async () => {
    const server = await start();
    const previewed = tagFile([['T1', 'Tag one', 'HAVEN', '']]);
    const submitted = tagFile([['T2', 'Tag two', 'HAVEN', '']]);
    const { previewToken } = await previewData(server.client, previewed);
    const fresh = await previewData(server.client, submitted);
    const revBefore = server.repo.storeRev();

    const res = await commit(server.client, { fileName: `${'n'.repeat(252)}.csv`, contentBase64: submitted, previewToken });
    const error = expectErrorEnvelope(res, { status: 409, code: 'IMPORT_STALE' });
    expect(Object.keys(error.fields)).toEqual(['fileName']);
    expect(error.details.preview).toEqual(fresh);
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(tagByCode(server, 'T2')).toBeUndefined();
  });

  // @spec MDATA-IMPORT-011, MDATA-IMPORT-012, MDATA-ERR-003
  it('re-evaluates against the current store: a matched record changed since the preview is 409 IMPORT_STALE, writing nothing', async () => {
    const server = await start();
    const contentBase64 = tagFile([
      ['T5', 'Tag five', 'HAVEN', ''],
      ['T0', 'Existing tag', 'OTHER', ''],
    ]);
    const before = await previewData(server.client, contentBase64);

    // Another import merges OTHER into T0 first: its version moves and line 3 becomes unchanged.
    const other = tagFile([['T0', 'Existing tag', 'OTHER', '']]);
    expectActionEnvelope(await commit(server.client, { contentBase64: other, previewToken: (await previewData(server.client, other)).previewToken }));

    const revBefore = server.repo.storeRev();
    const auditBefore = server.auditEvents().length;
    const res = await commit(server.client, { contentBase64, previewToken: before.previewToken });
    const error = expectErrorEnvelope(res, { status: 409, code: 'IMPORT_STALE' });
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.auditEvents()).toHaveLength(auditBefore);
    expect(tagByCode(server, 'T5')).toBeUndefined();

    const fresh = await previewData(server.client, contentBase64);
    expect(error.details.preview).toEqual(fresh);
    expect(fresh.previewToken).not.toBe(before.previewToken);
    expect(rowAt(error.details.preview, 3)).toMatchObject({ outcome: 'unchanged' });
  });

  // @spec MDATA-IMPORT-015
  it('refuses a commit in which no row would create or merge anything', async () => {
    const server = await start();
    const contentBase64 = tagFile([
      ['T0', 'Existing tag', 'HAVEN', ''],
      ['', 'No code', 'HAVEN', ''],
    ]);
    const data = await previewData(server.client, contentBase64);
    expect(data.counts).toEqual({ create: 0, merge: 0, unchanged: 1, skip: 1 });
    const revBefore = server.repo.storeRev();

    const res = await commit(server.client, { contentBase64, previewToken: data.previewToken });
    const error = expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED' });
    expect([error.message, ...Object.values(error.fields)].join(' ')).toContain(NOTHING_TO_APPLY);
    expect(server.repo.storeRev()).toBe(revBefore);
  });

  // @spec MDATA-IMPORT-016, MDATA-ERR-003
  it('evaluates an applied file as unchanged under a new key: the earlier token is stale and the fresh one has nothing to apply', async () => {
    const server = await start();
    const contentBase64 = tagFile([
      ['T5', 'Tag five', 'HAVEN', ''],
      ['T0', 'Existing tag', 'OTHER', ''],
    ]);
    const first = await previewData(server.client, contentBase64);
    expectActionEnvelope(await commit(server.client, { contentBase64, previewToken: first.previewToken }));
    const revAfterFirst = server.repo.storeRev();

    const stale = await commit(server.client, { contentBase64, previewToken: first.previewToken });
    const staleError = expectErrorEnvelope(stale, { status: 409, code: 'IMPORT_STALE' });
    expect(staleError.details.preview.rows.map((r) => r.outcome)).toEqual(['unchanged', 'unchanged']);
    expect(staleError.details.preview.counts).toEqual({ create: 0, merge: 0, unchanged: 2, skip: 0 });

    const again = await commit(server.client, { contentBase64, previewToken: staleError.details.preview.previewToken });
    const error = expectErrorEnvelope(again, { status: 422, code: 'VALIDATION_FAILED' });
    expect([error.message, ...Object.values(error.fields)].join(' ')).toContain(NOTHING_TO_APPLY);
    expect(server.repo.storeRev()).toBe(revAfterFirst);
    expect(tags(server).filter((t) => t.code === 'T5')).toHaveLength(1);
  });
});

describe('the Care Navigator and flag kinds on the shared mechanism', () => {
  const CN_HEADER = Object.freeze(['name', 'employeeId', 'programs']);
  const FLAG_HEADER = Object.freeze(['code', 'name', 'description', 'kind', 'severity', 'programs']);

  function cnFile(rows) {
    return csvBase64([CN_HEADER, ...rows]);
  }

  function flagFile(rows) {
    return csvBase64([FLAG_HEADER, ...rows]);
  }

  async function previewAndCommit(server, collection, contentBase64, fileName = 'roster.csv') {
    const data = await previewData(server.client, contentBase64, { collection, fileName });
    const res = await commit(server.client, { fileName, contentBase64, previewToken: data.previewToken }, { collection });
    return { data, res };
  }

  // @spec MDATA-IMPORT-001, MDATA-CSV-001, MDATA-WRITE-022
  it('serves both kinds at their importPreview and importCommit endpoints to an Administrator only', async () => {
    const server = await start();
    const { client: qas } = await server.signInAs('qas');
    const cases = [
      ['careNavigators', cnFile([['Morgan Lee', 'E-310', 'HAVEN']])],
      ['flags', flagFile([['RF-70', 'Late transfer', 'The transfer was late.', 'red_flag', 'high', 'HAVEN']])],
    ];
    for (const [collection, contentBase64] of cases) {
      const revBefore = server.repo.storeRev();
      expectErrorEnvelope(await preview(qas, contentBase64, { collection }), {
        status: 403,
        code: 'FORBIDDEN',
        details: { action: `${collection}.importPreview` },
      });

      const data = await previewData(server.client, contentBase64, { collection });
      expect(data.rows[0]).toMatchObject({ line: 2, outcome: 'create' });

      expectErrorEnvelope(await commit(qas, { contentBase64, previewToken: data.previewToken }, { collection }), {
        status: 403,
        code: 'FORBIDDEN',
        details: { action: `${collection}.importCommit` },
      });
      expect(server.repo.storeRev()).toBe(revBefore);

      expectActionEnvelope(await commit(server.client, { contentBase64, previewToken: data.previewToken }, { collection }));
    }
    expect(server.repo.list('careNavigators', {}).some((cn) => cn.employeeId === 'E-310')).toBe(true);
    expect(server.repo.list('flags', {}).some((f) => f.code === 'RF-70')).toBe(true);
  });

  // @spec MDATA-IMPORT-006, MDATA-IMPORT-005
  it('skips a later row repeating a flag code or a Care Navigator employee ID (case-insensitive) with "Duplicate of line N"', async () => {
    const server = await start();
    const cns = await previewData(
      server.client,
      cnFile([
        ['Avery Stone', 'E-10', 'HAVEN'],
        ['Blake Rowe', 'E-11', 'HAVEN'],
        ['Casey Hart', 'e-10', 'OTHER'],
      ]),
      { collection: 'careNavigators' },
    );
    expect(rowAt(cns, 4)).toMatchObject({ outcome: 'skip', reason: 'Duplicate of line 2' });

    const flags = await previewData(
      server.client,
      flagFile([
        ['RF-90', 'Wrong queue', 'Sent to the wrong queue.', 'red_flag', 'medium', 'HAVEN'],
        ['RF-90', 'Wrong queue again', 'Sent to the wrong queue.', 'red_flag', 'medium', 'OTHER'],
      ]),
      { collection: 'flags' },
    );
    expect(rowAt(flags, 3)).toMatchObject({ outcome: 'skip', reason: 'Duplicate of line 2' });
  });

  // @spec MDATA-IMPORT-004
  it('gives a row that matches a Care Navigator or flag and adds nothing the outcome unchanged', async () => {
    const server = await start();
    const cns = await previewData(server.client, cnFile([['Jordan Avery', 'E-200', 'HAVEN']]), { collection: 'careNavigators' });
    expect(cns.rows[0]).toMatchObject({ outcome: 'unchanged', matchedId: prepared.context.jordanId });
    const flags = await previewData(
      server.client,
      flagFile([['RF-50', 'Missed callback', 'The promised callback was not made.', 'red_flag', 'medium', 'HAVEN']]),
      { collection: 'flags' },
    );
    expect(flags.rows[0]).toMatchObject({ outcome: 'unchanged', matchedId: prepared.context.flagId });
  });

  // @spec MDATA-IMPORT-017
  it('merges by adding programs only: no program removed, no rename, no status change', async () => {
    const server = await start();
    const cn = await previewAndCommit(server, 'careNavigators', cnFile([['Jordan Avery', 'E-200', 'OTHER']]));
    expect(cn.data.rows[0]).toMatchObject({ outcome: 'merge' });
    expectActionEnvelope(cn.res);
    const jordan = server.repo.get('careNavigators', prepared.context.jordanId);
    expect([...jordan.programCodes].sort()).toEqual(['HAVEN', 'OTHER']);
    expect(jordan).toMatchObject({ name: 'Jordan Avery', employeeId: 'E-200', status: 'inactive' });

    const flag = await previewAndCommit(
      server,
      'flags',
      flagFile([['RF-50', 'Callback missed', 'Different wording.', 'red_flag', 'high', 'OTHER']]),
    );
    expect(flag.data.rows[0]).toMatchObject({ outcome: 'merge' });
    expectActionEnvelope(flag.res);
    const rf50 = server.repo.get('flags', prepared.context.flagId);
    expect([...rf50.programCodes].sort()).toEqual(['HAVEN', 'OTHER']);
    expect(rf50).toMatchObject({ name: 'Missed callback', description: 'The promised callback was not made.', severity: 'medium', status: 'active' });
  });

  // @spec MDATA-IMPORT-022
  it('reports a token naming an Inactive program as unresolved with reason inactive and never assigns it', async () => {
    const server = await start();
    const cn = await previewAndCommit(server, 'careNavigators', cnFile([['Casey Lin', 'E-400', 'HAVEN;DORMANT']]));
    expect(cn.data.rows[0]).toMatchObject({ outcome: 'create', unresolvedProgramTokens: [{ token: 'DORMANT', reason: 'inactive' }] });
    expectActionEnvelope(cn.res);
    expect(server.repo.list('careNavigators', {}).find((c) => c.employeeId === 'E-400').programCodes).toEqual(['HAVEN']);

    const flag = await previewAndCommit(
      server,
      'flags',
      flagFile([['RF-60', 'Hold too long', 'The hold ran too long.', 'red_flag', 'medium', 'Dormant Program|HAVEN']]),
    );
    expect(flag.data.rows[0]).toMatchObject({ outcome: 'create', unresolvedProgramTokens: [{ token: 'Dormant Program', reason: 'inactive' }] });
    expectActionEnvelope(flag.res);
    expect(server.repo.list('flags', {}).find((f) => f.code === 'RF-60').programCodes).toEqual(['HAVEN']);
  });

  // @spec MDATA-IMPORT-018
  it('writes one care_navigator.created event per imported record with details.import', async () => {
    const server = await start();
    const contentBase64 = cnFile([
      ['Dana Fox', 'E-501', 'HAVEN'],
      ['Eli Park', 'E-502', 'OTHER'],
    ]);
    const auditBefore = server.auditEvents().length;
    const { res } = await previewAndCommit(server, 'careNavigators', contentBase64, 'roster-october.csv');
    expectActionEnvelope(res);
    const events = server.auditEvents().slice(auditBefore).filter((e) => e.action === 'care_navigator.created');
    expect(events).toHaveLength(2);
    const byLine = Object.fromEntries(events.map((e) => [e.details.import.line, e]));
    for (const [line, employeeId] of [
      [2, 'E-501'],
      [3, 'E-502'],
    ]) {
      const record = server.repo.list('careNavigators', {}).find((c) => c.employeeId === employeeId);
      expect(byLine[line].entityId).toBe(record.id);
      expect(byLine[line].details.import).toEqual({ fileName: 'roster-october.csv', fileSha256: fileSha256(contentBase64), encoding: 'utf-8', line });
    }
  });
});
