// @vitest-environment node
// HTTP tests for the Care Navigator import kind (slice 10, sub-slice 10a):
// POST /api/care-navigators/queries/importPreview and
// POST /api/care-navigators/actions/importCommit. They cover the kind's
// columns and aliases and every row of its matching table: employee ID
// match, employee ID attach, name match, the ambiguity and soft-delete
// skips, creates, merges into an Inactive Care Navigator and the trimmed,
// case-insensitive employee ID comparison.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md
// (Shared CSV Import Mechanism, Import kinds: Care Navigators): columns
// `name` (aliases `care navigator`, `care navigator name`), `programs`
// (alias `program`), optional `employeeId` (aliases `employee id`,
// `agent id`); soft-deleted Care Navigators never match, except that an
// employee ID belonging to one skips the row; at least one program must
// resolve for a create; a merge with no resolved program still applies an
// employee ID attach; a merge into an Inactive Care Navigator is allowed and
// noted. The mechanism itself (decode, parse, preview token, staleness,
// replay, audit details) is proven with a fixture kind in
// import-mechanism.test.js and import-replay.test.js.
//
// The preview row follows the kind contract of import-fixtures.js:
// { line, outcome, reason, matchedId, matchedVersion, values, notes,
// unresolvedProgramTokens }, with the header on line 1 and the first data
// row on line 2.
//
// The server runs in-process with the real IAM, MDATA and SLA components, a
// temporary store, the manual clock and a signed-in Administrator. The store
// is the committed store of a first server (programs and Care Navigators
// created through the API), edited for the states no slice-2 action reaches
// directly: two soft-deleted Care Navigators and one Inactive Care Navigator
// (mdata-store-setup.js).
//
// Test data only: every name and employee ID below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { csvBase64 } from '../../helpers/server/import-fixtures.js';
import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  createActiveProgram,
  createCareNavigator,
  createProgram,
  EDIT_ISO,
  prepareMasterDataStore,
  softDeleteStored,
  startFromDocument,
  storedRecord,
} from '../../helpers/server/mdata-store-setup.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const FILE_NAME = 'care-navigators.csv';
const HEADER = Object.freeze(['name', 'programs', 'employeeId']);

let prepared;
let cn;

beforeAll(async () => {
  prepared = await prepareMasterDataStore({
    setup: async (first) => {
      await createActiveProgram(first.client, { programCode: 'HAVEN', name: 'Haven' });
      await createActiveProgram(first.client, { programCode: 'BRIGHT', name: 'Bright Path' });
      await createProgram(first.client, { programCode: 'DORMANT', name: 'Dormant Program' });
      const make = (name, employeeId) => createCareNavigator(first.client, { name, ...(employeeId ? { employeeId } : {}), programCodes: ['HAVEN'] });
      return {
        jordan: await make('Jordan Avery', 'E-200'),
        robin: await make('Robin Hale', 'E-100'),
        casey: await make('Casey Lin', null),
        drew1: await make('Drew Park', null),
        drew2: await make('Drew Park', null),
        sam1: await make('Sam Rivera', 'E-300'),
        sam2: await make('Sam Rivera', 'E-301'),
        alexLive: await make('Alex Quinn', null),
        alexGone: await make('Alex Quinn', null),
        taylor: await make('Taylor Brooks', 'E-400'),
        morgan: await make('Morgan Ellis', null),
      };
    },
    edit: (document, context) => {
      softDeleteStored(document, 'careNavigators', context.robin.id);
      softDeleteStored(document, 'careNavigators', context.alexGone.id);
      const taylor = storedRecord(document, 'careNavigators', context.taylor.id);
      taylor.status = 'inactive';
      taylor.version += 1;
      taylor.updatedAtIso = EDIT_ISO;
    },
  });
  cn = prepared.context;
});

afterEach(async () => {
  await closeAllTestServers();
});

function startServer() {
  return startFromDocument(prepared.document);
}

function fileOf(rows, header = HEADER) {
  return { fileName: FILE_NAME, contentBase64: csvBase64([header, ...rows]) };
}

/** Sends the preview and returns its data. */
async function preview(server, rows, header) {
  const res = await server.client.query('careNavigators', 'importPreview', fileOf(rows, header));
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
  const pre = await server.client.query('careNavigators', 'importPreview', file);
  expect(pre.status, pre.text).toBe(200);
  const res = await server.client.bulk('careNavigators', 'importCommit', { ...file, previewToken: pre.body.data.previewToken });
  return expectActionEnvelope(res, { status: 200 });
}

function stored(server, id) {
  return server.repo.list('careNavigators', { includeDeleted: true }).find((r) => r.id === id);
}

function liveByName(server, name) {
  return server.repo.list('careNavigators', {}).filter((r) => r.name === name);
}

describe('Care Navigator import: columns', () => {
  // @spec MDATA-CNIMP-001
  it('reads name, programs and employeeId under their names and every alias, with employeeId optional', async () => {
    const server = await startServer();

    const canonical = await preview(server, [['Quinn Harper', 'HAVEN', 'E-500']]);
    expect(rowAt(canonical, 2)).toMatchObject({ outcome: 'create', values: expect.objectContaining({ name: 'Quinn Harper', employeeId: 'E-500', programCodes: ['HAVEN'] }) });

    const aliased = await preview(server, [['Quinn Harper', 'BRIGHT', 'E-501']], ['Care Navigator Name', 'Program', 'Agent ID']);
    expect(rowAt(aliased, 2)).toMatchObject({ outcome: 'create', values: expect.objectContaining({ name: 'Quinn Harper', employeeId: 'E-501', programCodes: ['BRIGHT'] }) });

    const otherAliases = await preview(server, [['Quinn Harper', 'HAVEN', 'E-502']], [' care navigator ', 'PROGRAMS', 'Employee ID']);
    expect(rowAt(otherAliases, 2)).toMatchObject({ outcome: 'create', values: expect.objectContaining({ name: 'Quinn Harper', employeeId: 'E-502' }) });

    const noEmployeeId = await preview(server, [['Quinn Harper', 'HAVEN']], ['name', 'programs']);
    expect(rowAt(noEmployeeId, 2)).toMatchObject({ outcome: 'create', values: expect.objectContaining({ name: 'Quinn Harper', programCodes: ['HAVEN'] }) });
  });

  // @spec MDATA-CNIMP-001
  it('rejects a file without the required name or programs column', async () => {
    const server = await startServer();
    for (const header of [['name', 'employeeId'], ['programs', 'employeeId']]) {
      const res = await server.client.query('careNavigators', 'importPreview', fileOf([['Quinn Harper', 'E-500']], header));
      expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['contentBase64'] });
    }
  });
});

describe('Care Navigator import: soft-deleted Care Navigators', () => {
  // @spec MDATA-CNIMP-002
  it('never matches a soft-deleted Care Navigator by name, so it neither merges into one nor counts it toward an ambiguity', async () => {
    const server = await startServer();
    const data = await preview(server, [
      ['Robin Hale', 'BRIGHT', ''],
      ['Alex Quinn', 'BRIGHT', ''],
    ]);
    expect(rowAt(data, 2)).toMatchObject({ outcome: 'create', matchedId: null });
    expect(rowAt(data, 3)).toMatchObject({ outcome: 'merge', matchedId: cn.alexLive.id });

    const attach = await preview(server, [['Alex Quinn', 'HAVEN', 'E-777']]);
    expect(rowAt(attach, 2)).toMatchObject({ outcome: 'merge', matchedId: cn.alexLive.id, values: expect.objectContaining({ employeeId: 'E-777' }) });
  });

  // @spec MDATA-CNIMP-003
  it('skips a row whose employeeId belongs to a soft-deleted Care Navigator', async () => {
    const server = await startServer();
    const data = await preview(server, [['Robin Hale', 'HAVEN', 'E-100']]);
    expect(rowAt(data, 2)).toMatchObject({ outcome: 'skip', reason: 'Employee ID belongs to a deleted Care Navigator. Restore it first.' });
  });
});

describe('Care Navigator import: rows with an employeeId', () => {
  // @spec MDATA-CNIMP-005
  it('merges the union of resolved programs into the record with that employee ID and the same name in any case', async () => {
    const server = await startServer();
    const pre = await preview(server, [['JORDAN avery', 'BRIGHT;HAVEN', 'E-200']]);
    expect(rowAt(pre, 2)).toMatchObject({ outcome: 'merge', matchedId: cn.jordan.id, matchedVersion: cn.jordan.version });
    expect([...rowAt(pre, 2).values.programCodes].sort()).toEqual(['BRIGHT', 'HAVEN']);

    const body = await previewAndCommit(server, [['JORDAN avery', 'BRIGHT;HAVEN', 'E-200']]);
    expect(body.data.map((r) => r.id)).toEqual([cn.jordan.id]);
    const record = stored(server, cn.jordan.id);
    expect([...record.programCodes].sort()).toEqual(['BRIGHT', 'HAVEN']);
    expect(record).toMatchObject({ name: 'Jordan Avery', employeeId: 'E-200', status: 'active' });
  });

  // @spec MDATA-CNIMP-006
  it('skips a row whose employeeId belongs to a Care Navigator with a different name, naming that Care Navigator', async () => {
    const server = await startServer();
    const data = await preview(server, [['Jordan Ames', 'BRIGHT', 'E-200']]);
    expect(rowAt(data, 2)).toMatchObject({ outcome: 'skip', reason: 'Employee ID belongs to Jordan Avery' });
  });

  // @spec MDATA-CNIMP-007
  it('attaches the employee ID to the only same-name record without one and adds the resolved programs, and the preview shows the attach', async () => {
    const server = await startServer();
    const rows = [['Casey Lin', 'BRIGHT', 'E-600']];
    const pre = await preview(server, rows);
    const row = rowAt(pre, 2);
    expect(row).toMatchObject({ outcome: 'merge', matchedId: cn.casey.id, values: expect.objectContaining({ name: 'Casey Lin', employeeId: 'E-600' }) });
    expect([...row.values.programCodes].sort()).toEqual(['BRIGHT', 'HAVEN']);

    await previewAndCommit(server, rows);
    const record = stored(server, cn.casey.id);
    expect(record.employeeId).toBe('E-600');
    expect([...record.programCodes].sort()).toEqual(['BRIGHT', 'HAVEN']);
    expect(liveByName(server, 'Casey Lin')).toHaveLength(1);
  });

  // @spec MDATA-CNIMP-008
  it('still applies an employee ID attach when none of the row program tokens resolves', async () => {
    const server = await startServer();
    const rows = [['Morgan Ellis', 'DORMANT;Nowhere', 'E-650']];
    const pre = await preview(server, rows);
    const row = rowAt(pre, 2);
    expect(row).toMatchObject({ outcome: 'merge', matchedId: cn.morgan.id, values: expect.objectContaining({ employeeId: 'E-650', programCodes: ['HAVEN'] }) });
    expect(row.unresolvedProgramTokens.map((t) => t.token).sort()).toEqual(['DORMANT', 'Nowhere']);

    await previewAndCommit(server, rows);
    expect(stored(server, cn.morgan.id)).toMatchObject({ employeeId: 'E-650', programCodes: ['HAVEN'] });
  });

  // @spec MDATA-CNIMP-009
  it('skips a row whose new employeeId names several same-name records without an employee ID', async () => {
    const server = await startServer();
    const data = await preview(server, [['Drew Park', 'HAVEN', 'E-700']]);
    expect(rowAt(data, 2)).toMatchObject({
      outcome: 'skip',
      reason: 'Ambiguous name; several Care Navigators without an employee ID have this name',
    });
  });

  // @spec MDATA-CNIMP-010
  it('creates a Care Navigator when every same-name record has another employee ID, with a note listing them', async () => {
    const server = await startServer();
    const rows = [['Sam Rivera', 'BRIGHT', 'E-302']];
    const pre = await preview(server, rows);
    const row = rowAt(pre, 2);
    expect(row).toMatchObject({ outcome: 'create', matchedId: null, values: expect.objectContaining({ name: 'Sam Rivera', employeeId: 'E-302', programCodes: ['BRIGHT'] }) });
    const notes = row.notes.join('\n');
    expect(notes).toContain('E-300');
    expect(notes).toContain('E-301');

    const body = await previewAndCommit(server, rows);
    expect(body.data).toHaveLength(1);
    expect(body.data[0]).toMatchObject({ name: 'Sam Rivera', employeeId: 'E-302', programCodes: ['BRIGHT'], status: 'active' });
    expect(liveByName(server, 'Sam Rivera')).toHaveLength(3);
  });

  // @spec MDATA-CNIMP-015
  it('trims the employeeId and compares it case-insensitively when matching', async () => {
    const server = await startServer();
    const rows = [['Jordan Avery', 'BRIGHT', '  e-200  ']];
    const pre = await preview(server, rows);
    expect(rowAt(pre, 2)).toMatchObject({ outcome: 'merge', matchedId: cn.jordan.id });

    await previewAndCommit(server, rows);
    expect(stored(server, cn.jordan.id).employeeId).toBe('E-200');
    expect(liveByName(server, 'Jordan Avery')).toHaveLength(1);
  });
});

describe('Care Navigator import: rows without an employeeId', () => {
  // @spec MDATA-CNIMP-011
  it('merges the union of resolved programs into the only record with the same name', async () => {
    const server = await startServer();
    const rows = [['jordan avery', 'Bright Path', '']];
    const pre = await preview(server, rows);
    expect(rowAt(pre, 2)).toMatchObject({ outcome: 'merge', matchedId: cn.jordan.id });

    await previewAndCommit(server, rows);
    const record = stored(server, cn.jordan.id);
    expect([...record.programCodes].sort()).toEqual(['BRIGHT', 'HAVEN']);
    expect(record).toMatchObject({ name: 'Jordan Avery', employeeId: 'E-200' });
  });

  // @spec MDATA-CNIMP-012
  it('skips a row whose name matches several records', async () => {
    const server = await startServer();
    const data = await preview(server, [
      ['Sam Rivera', 'BRIGHT', ''],
      ['Drew Park', 'BRIGHT', ''],
    ]);
    expect(rowAt(data, 2)).toMatchObject({ outcome: 'skip', reason: 'Ambiguous name; add employeeId' });
    expect(rowAt(data, 3)).toMatchObject({ outcome: 'skip', reason: 'Ambiguous name; add employeeId' });
  });

  // @spec MDATA-CNIMP-013
  it('creates an Active Care Navigator with the resolved programs when no record has the name', async () => {
    const server = await startServer();
    const rows = [['Harper Stone', 'HAVEN|bright', '']];
    const pre = await preview(server, rows);
    expect(rowAt(pre, 2)).toMatchObject({ outcome: 'create', matchedId: null });

    const body = await previewAndCommit(server, rows);
    expect(body.data).toHaveLength(1);
    const created = stored(server, body.data[0].id);
    expect(created).toMatchObject({ name: 'Harper Stone', status: 'active', deleted: null });
    expect([...created.programCodes].sort()).toEqual(['BRIGHT', 'HAVEN']);
    expect(body.effects.created).toEqual([expect.objectContaining({ collection: 'careNavigators', id: created.id })]);
  });

  // @spec MDATA-CNIMP-004
  it('skips a row that would create a Care Navigator when none of its program tokens resolves', async () => {
    const server = await startServer();
    const data = await preview(server, [
      ['Harper Stone', 'DORMANT;Nowhere', ''],
      ['Rowan Blake', '', 'E-800'],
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
  });
});

describe('Care Navigator import: Inactive Care Navigators', () => {
  // @spec MDATA-CNIMP-014
  it('merges into an Inactive Care Navigator, leaves the status unchanged and notes it', async () => {
    const server = await startServer();
    const rows = [['Taylor Brooks', 'BRIGHT', 'E-400']];
    const pre = await preview(server, rows);
    const row = rowAt(pre, 2);
    expect(row).toMatchObject({ outcome: 'merge', matchedId: cn.taylor.id });
    expect(row.notes).toContain('Inactive; status not changed');

    await previewAndCommit(server, rows);
    const record = stored(server, cn.taylor.id);
    expect(record.status).toBe('inactive');
    expect([...record.programCodes].sort()).toEqual(['BRIGHT', 'HAVEN']);
  });
});
