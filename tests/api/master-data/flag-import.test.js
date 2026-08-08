// @vitest-environment node
// HTTP tests for the flag import kind (slice 10, sub-slice 10a):
// POST /api/flags/queries/importPreview and
// POST /api/flags/actions/importCommit. They cover the kind's columns and
// aliases, the code match key (trimmed and upper-cased), creates, merges
// with their "Not imported" notes, and every skip of the flag table: an
// unaccepted kind or severity, a Critical Failure that is not Critical, an
// unknown or soft-deleted related rubric, a code of another kind, a code of
// a soft-deleted flag and a create with no resolved program.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md
// (Shared CSV Import Mechanism, Import kinds: Flags): columns `code`, `name`,
// `description`, `kind` (alias `type`), `severity`, optional
// `relatedRubric` (alias `rubric`), `programs`; match key `code`; and the
// flag table (create Active; same code and kind merges the union of
// resolved programs, differing name, description or severity listed as
// "Not imported" notes and never applied; the skips above). The mechanism
// itself (decode, parse, preview token, staleness, replay, audit details) is
// proven with a fixture kind in import-mechanism.test.js and
// import-replay.test.js.
//
// The preview row follows the kind contract of import-fixtures.js:
// { line, outcome, reason, matchedId, matchedVersion, values, notes,
// unresolvedProgramTokens }, with the header on line 1 and the first data
// row on line 2.
//
// The server runs in-process with the real IAM, MDATA and SLA components, a
// temporary store, the manual clock and a signed-in Administrator. The store
// is the committed store of a first server (programs, rubrics and flags
// created through the API), edited to soft-delete one rubric and one flag
// (mdata-store-setup.js).
//
// Test data only: every code and name below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { csvBase64 } from '../../helpers/server/import-fixtures.js';
import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  createActiveProgram,
  createFlag,
  createProgram,
  createRubric,
  prepareMasterDataStore,
  softDeleteStored,
  startFromDocument,
} from '../../helpers/server/mdata-store-setup.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const FILE_NAME = 'flags.csv';
const HEADER = Object.freeze(['code', 'name', 'description', 'kind', 'severity', 'programs', 'relatedRubric']);
const DESCRIPTION = 'The Care Navigator skipped a required step of the call.';

let prepared;
let ctx;

beforeAll(async () => {
  prepared = await prepareMasterDataStore({
    setup: async (first) => {
      const { rubric } = await createActiveProgram(first.client, { programCode: 'HAVEN', name: 'Haven' });
      await createActiveProgram(first.client, { programCode: 'BRIGHT', name: 'Bright Path' });
      await createProgram(first.client, { programCode: 'DORMANT', name: 'Dormant Program' });
      const retiredRubric = await createRubric(first.client, { name: 'Retired listening rubric' });
      const red = await createFlag(first.client, {
        code: 'RF-04',
        kind: 'red_flag',
        name: 'Missed safety screen',
        description: 'The Care Navigator skipped the required safety screening question.',
        severity: 'high',
        programCodes: ['HAVEN'],
      });
      const critical = await createFlag(first.client, {
        code: 'CF-03',
        kind: 'critical_failure',
        name: 'Disclosed protected details',
        description: 'Protected details were shared with a caller who was not verified.',
        severity: 'critical',
        programCodes: ['HAVEN'],
      });
      const retired = await createFlag(first.client, {
        code: 'RF-09',
        kind: 'red_flag',
        name: 'Retired flag',
        description: 'A flag retired before this import.',
        severity: 'medium',
        programCodes: ['HAVEN'],
      });
      return { rubric, retiredRubric, red, critical, retired };
    },
    edit: (document, context) => {
      softDeleteStored(document, 'rubrics', context.retiredRubric.id);
      softDeleteStored(document, 'flags', context.retired.id);
    },
  });
  ctx = prepared.context;
});

afterEach(async () => {
  await closeAllTestServers();
});

function startServer() {
  return startFromDocument(prepared.document);
}

/** A flag row in HEADER order. */
function flagRow({ code, name = 'Imported flag', description = DESCRIPTION, kind = 'red_flag', severity = 'high', programs = 'HAVEN', relatedRubric = '' }) {
  return [code, name, description, kind, severity, programs, relatedRubric];
}

function fileOf(rows, header = HEADER) {
  return { fileName: FILE_NAME, contentBase64: csvBase64([header, ...rows]) };
}

/** Sends the preview and returns its data. */
async function preview(server, rows, header) {
  const res = await server.client.query('flags', 'importPreview', fileOf(rows, header));
  expect(res.status, res.text).toBe(200);
  return res.body.data;
}

function rowAt(data, line) {
  const row = data.rows.find((r) => r.line === line);
  expect(row, `No preview row for line ${line}`).toBeDefined();
  return row;
}

/** Previews the rows, commits with the returned token and returns the commit body. */
async function previewAndCommit(server, rows, header) {
  const file = fileOf(rows, header);
  const pre = await server.client.query('flags', 'importPreview', file);
  expect(pre.status, pre.text).toBe(200);
  const res = await server.client.bulk('flags', 'importCommit', { ...file, previewToken: pre.body.data.previewToken });
  return expectActionEnvelope(res, { status: 200 });
}

function storedFlag(server, id) {
  return server.repo.list('flags', { includeDeleted: true }).find((r) => r.id === id);
}

function flagsWithCode(server, code) {
  return server.repo.list('flags', { includeDeleted: true }).filter((r) => r.code === code);
}

describe('Flag import: columns', () => {
  // @spec MDATA-FLIMP-001
  it('reads every column under its name, `kind` under the alias `type` and `relatedRubric` under the alias `rubric`', async () => {
    const server = await startServer();
    const canonical = await preview(server, [flagRow({ code: 'RF-20', relatedRubric: ctx.rubric.code })]);
    expect(rowAt(canonical, 2)).toMatchObject({
      outcome: 'create',
      values: expect.objectContaining({
        code: 'RF-20',
        name: 'Imported flag',
        description: DESCRIPTION,
        kind: 'red_flag',
        severity: 'high',
        programCodes: ['HAVEN'],
        relatedRubricCode: ctx.rubric.code,
      }),
    });

    const aliasHeader = ['Code', 'NAME', 'Description', 'Type', 'Severity', 'Programs', 'Rubric'];
    const aliased = await preview(server, [flagRow({ code: 'RF-21', relatedRubric: ctx.rubric.code })], aliasHeader);
    expect(rowAt(aliased, 2)).toMatchObject({ outcome: 'create', values: expect.objectContaining({ code: 'RF-21', kind: 'red_flag', relatedRubricCode: ctx.rubric.code }) });

    const withoutRubric = await preview(
      server,
      [['RF-22', 'Imported flag', DESCRIPTION, 'red_flag', 'high', 'HAVEN']],
      HEADER.slice(0, 6),
    );
    expect(rowAt(withoutRubric, 2).outcome).toBe('create');
  });

  // @spec MDATA-FLIMP-001
  it('rejects a file that lacks a required column', async () => {
    const server = await startServer();
    for (const missing of ['code', 'name', 'description', 'kind', 'severity', 'programs']) {
      const header = HEADER.filter((column) => column !== missing);
      const row = flagRow({ code: 'RF-23' }).filter((_, i) => HEADER[i] !== missing);
      const res = await server.client.query('flags', 'importPreview', fileOf([row], header));
      expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['contentBase64'] });
    }
  });

  // @spec MDATA-FLIMP-001, MDATA-FLIMP-013
  it('matches existing flags by code, trimmed and upper-cased', async () => {
    const server = await startServer();
    const data = await preview(server, [
      flagRow({ code: '  rf-04 ', programs: 'BRIGHT', name: 'Missed safety screen', description: 'The Care Navigator skipped the required safety screening question.' }),
      flagRow({ code: ' rf-30 ' }),
    ]);
    expect(rowAt(data, 2)).toMatchObject({ outcome: 'merge', matchedId: ctx.red.id, matchedVersion: ctx.red.version });
    expect(rowAt(data, 3)).toMatchObject({ outcome: 'create', values: expect.objectContaining({ code: 'RF-30' }) });

    const body = await previewAndCommit(server, [flagRow({ code: ' rf-30 ' })]);
    expect(body.data[0].code).toBe('RF-30');
    expect(flagsWithCode(server, 'RF-30')).toHaveLength(1);
  });
});

describe('Flag import: create and merge', () => {
  // @spec MDATA-FLIMP-002
  it('creates an Active flag from a new code with every required field valid and a resolved program', async () => {
    const server = await startServer();
    const rows = [flagRow({ code: 'CF-10', name: 'Shared account password', kind: 'critical_failure', severity: 'critical', programs: 'HAVEN;BRIGHT', relatedRubric: ctx.rubric.code })];
    const pre = await preview(server, rows);
    expect(rowAt(pre, 2)).toMatchObject({ outcome: 'create', matchedId: null });

    const body = await previewAndCommit(server, rows);
    expect(body.data).toHaveLength(1);
    expect(body.effects.created).toEqual([expect.objectContaining({ collection: 'flags', id: body.data[0].id })]);
    const created = storedFlag(server, body.data[0].id);
    expect(created).toMatchObject({
      code: 'CF-10',
      kind: 'critical_failure',
      name: 'Shared account password',
      description: DESCRIPTION,
      severity: 'critical',
      relatedRubricCode: ctx.rubric.code,
      status: 'active',
      deleted: null,
    });
    expect([...created.programCodes].sort()).toEqual(['BRIGHT', 'HAVEN']);
  });

  // @spec MDATA-FLIMP-003
  it('merges the union of resolved programs into the flag with the same code and kind', async () => {
    const server = await startServer();
    const rows = [flagRow({ code: 'RF-04', kind: 'RF', programs: 'Bright Path;HAVEN', name: 'Missed safety screen', description: 'The Care Navigator skipped the required safety screening question.' })];
    const pre = await preview(server, rows);
    expect(rowAt(pre, 2)).toMatchObject({ outcome: 'merge', matchedId: ctx.red.id });

    const body = await previewAndCommit(server, rows);
    expect(body.data.map((r) => r.id)).toEqual([ctx.red.id]);
    const record = storedFlag(server, ctx.red.id);
    expect([...record.programCodes].sort()).toEqual(['BRIGHT', 'HAVEN']);
    expect(record).toMatchObject({ kind: 'red_flag', status: 'active' });
    expect(flagsWithCode(server, 'RF-04')).toHaveLength(1);
  });

  // @spec MDATA-FLIMP-004
  it('lists a differing name, description and severity as "Not imported" notes and never applies them', async () => {
    const server = await startServer();
    const rows = [flagRow({ code: 'RF-04', name: 'Skipped the screen', description: 'A different description.', severity: 'medium', programs: 'BRIGHT' })];
    const pre = await preview(server, rows);
    const row = rowAt(pre, 2);
    expect(row.outcome).toBe('merge');
    const notImported = row.notes.filter((note) => note.includes('Not imported'));
    expect(notImported).toHaveLength(3);
    for (const field of [/name/i, /description/i, /severity/i]) {
      expect(notImported.some((note) => field.test(note)), `No "Not imported" note for ${field}`).toBe(true);
    }

    await previewAndCommit(server, rows);
    expect(storedFlag(server, ctx.red.id)).toMatchObject({
      name: 'Missed safety screen',
      description: 'The Care Navigator skipped the required safety screening question.',
      severity: 'high',
    });
    expect([...storedFlag(server, ctx.red.id).programCodes].sort()).toEqual(['BRIGHT', 'HAVEN']);
  });
});

describe('Flag import: kind and severity', () => {
  // @spec MDATA-FLIMP-005
  it('accepts every listed kind spelling in any case', async () => {
    const server = await startServer();
    const spellings = [
      ['red_flag', 'red_flag', 'high'],
      ['RED_FLAG', 'red_flag', 'high'],
      ['Red Flag', 'red_flag', 'medium'],
      ['red flag', 'red_flag', 'medium'],
      ['RF', 'red_flag', 'critical'],
      ['rf', 'red_flag', 'high'],
      ['critical_failure', 'critical_failure', 'critical'],
      ['Critical Failure', 'critical_failure', 'critical'],
      ['CRITICAL FAILURE', 'critical_failure', 'critical'],
      ['CF', 'critical_failure', 'critical'],
      ['cf', 'critical_failure', 'critical'],
    ];
    const data = await preview(
      server,
      spellings.map(([kind, , severity], i) => flagRow({ code: `KX-${i + 1}`, kind, severity })),
    );
    spellings.forEach(([kind, stored], i) => {
      expect(rowAt(data, i + 2), `kind ${JSON.stringify(kind)}`).toMatchObject({ outcome: 'create', values: expect.objectContaining({ kind: stored }) });
    });
  });

  // @spec MDATA-FLIMP-006, MDATA-FLIMP-005
  it('skips a row whose kind is not an accepted value, naming the value', async () => {
    const server = await startServer();
    // `constructor` and `__proto__` are names every plain object inherits, not kinds.
    const values = ['Yellow Flag', 'RedFlag', 'R F', 'critical', 'constructor', '__proto__'];
    const data = await preview(server, [
      ...values.map((kind, i) => flagRow({ code: `KY-${i + 1}`, kind })),
      // The same inherited name on a row matching the existing RF-04.
      flagRow({ code: 'RF-04', kind: '__proto__' }),
    ]);
    [...values, '__proto__'].forEach((kind, i) => {
      const row = rowAt(data, i + 2);
      expect(row.outcome, `kind ${JSON.stringify(kind)}`).toBe('skip');
      expect(row.reason).toContain(`"${kind}"`);
    });
  });

  // @spec MDATA-FLIMP-007
  it('skips a row whose severity is not critical, high or medium, and accepts those in any case', async () => {
    const server = await startServer();
    const data = await preview(server, [
      flagRow({ code: 'SV-1', severity: 'low' }),
      flagRow({ code: 'SV-2', severity: '' }),
      flagRow({ code: 'SV-3', severity: 'HIGH' }),
      flagRow({ code: 'SV-4', severity: 'Medium' }),
      flagRow({ code: 'SV-5', severity: 'Critical' }),
    ]);
    for (const line of [2, 3]) {
      const row = rowAt(data, line);
      expect(row.outcome).toBe('skip');
      expect(typeof row.reason).toBe('string');
      expect(row.reason.length).toBeGreaterThan(0);
    }
    expect(rowAt(data, 4)).toMatchObject({ outcome: 'create', values: expect.objectContaining({ severity: 'high' }) });
    expect(rowAt(data, 5)).toMatchObject({ outcome: 'create', values: expect.objectContaining({ severity: 'medium' }) });
    expect(rowAt(data, 6)).toMatchObject({ outcome: 'create', values: expect.objectContaining({ severity: 'critical' }) });
  });

  // @spec MDATA-FLIMP-008
  it('skips a Critical Failure row whose severity is not Critical', async () => {
    const server = await startServer();
    const data = await preview(server, [
      flagRow({ code: 'CF-11', kind: 'critical_failure', severity: 'high' }),
      flagRow({ code: 'CF-12', kind: 'CF', severity: 'medium' }),
    ]);
    for (const line of [2, 3]) {
      const row = rowAt(data, line);
      expect(row.outcome).toBe('skip');
      expect(row.reason.length).toBeGreaterThan(0);
    }
  });
});

describe('Flag import: related rubric', () => {
  // @spec MDATA-FLIMP-009
  it('skips a row whose related rubric is unknown or soft-deleted, naming the code', async () => {
    const server = await startServer();
    const data = await preview(server, [
      flagRow({ code: 'RF-40', relatedRubric: 'L99' }),
      flagRow({ code: 'RF-41', relatedRubric: ctx.retiredRubric.code }),
    ]);
    expect(rowAt(data, 2)).toMatchObject({ outcome: 'skip', reason: 'Rubric L99 not found' });
    expect(rowAt(data, 3)).toMatchObject({ outcome: 'skip', reason: `Rubric ${ctx.retiredRubric.code} not found` });
  });
});

describe('Flag import: codes that cannot be used', () => {
  // @spec MDATA-FLIMP-010
  it('skips a row whose code belongs to a flag of the other kind', async () => {
    const server = await startServer();
    const data = await preview(server, [
      flagRow({ code: 'RF-04', kind: 'critical_failure', severity: 'critical', programs: 'BRIGHT' }),
      flagRow({ code: 'CF-03', kind: 'Red Flag', severity: 'critical', programs: 'BRIGHT' }),
    ]);
    expect(rowAt(data, 2).outcome).toBe('skip');
    expect(rowAt(data, 3).outcome).toBe('skip');
  });

  // @spec MDATA-FLIMP-011
  it('skips a row whose code belongs to a soft-deleted flag', async () => {
    const server = await startServer();
    const data = await preview(server, [flagRow({ code: 'rf-09', severity: 'medium' })]);
    expect(rowAt(data, 2)).toMatchObject({ outcome: 'skip', reason: 'Code belongs to a deleted flag. Restore it first.' });
  });

  // @spec MDATA-FLIMP-012
  it('skips a row that would create a flag when no program resolves', async () => {
    const server = await startServer();
    const data = await preview(server, [
      flagRow({ code: 'RF-50', programs: 'DORMANT;Nowhere' }),
      flagRow({ code: 'RF-51', programs: '' }),
    ]);
    const unresolved = rowAt(data, 2);
    expect(unresolved.outcome).toBe('skip');
    expect(unresolved.unresolvedProgramTokens).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ token: 'DORMANT', reason: 'inactive' }),
        expect.objectContaining({ token: 'Nowhere', reason: 'unknown' }),
      ]),
    );
    expect(rowAt(data, 3).outcome).toBe('skip');
    expect(flagsWithCode(server, 'RF-50')).toHaveLength(0);
  });
});
