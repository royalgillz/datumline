// Fixtures for tests of MDATA's shared CSV import mechanism (sub-slice 10a,
// master-data design: Shared CSV Import Mechanism; decisions-10 G241):
//   - csvBase64(rows, { bom, encoding, eol }) builds the `contentBase64` of
//     an import request from rows of cells (or from raw text), quoting a
//     cell per RFC 4180 when it holds a comma, a double quote, CR or LF;
//   - fileSha256(contentBase64) is the hex SHA-256 of the decoded file bytes,
//     the `fileSha256` of the preview token and of `details.import`;
//   - fixtureImportKind is a test-only import kind (`importTags`) over its
//     own `importTags` collection, so the mechanism is proven before the
//     Care Navigator and flag kinds exist and without their matching rules;
//   - importFixtureComponent is the assembly entry that registers the
//     collection, the kind (through registerImportKind of
//     server/services/master-data/import.js), the preview query
//     `importTags.importPreview` and the commit action
//     `importTags.importCommit`, and declares the commit to IAM with
//     `masterdata.manage`, the way MDATA declares its own import commits;
//   - buildImportTagRecord(overrides) is a stored `importTags` record with a
//     complete envelope, for store documents prepared by a test.
//
// The kind contract these fixtures follow (the mechanism's side is what the
// tests under tests/api/master-data/import-*.test.js check):
//   registerImportKind({ name, collection, columns, evaluateRow, commitRow })
//     records the kind by name; the owning component registers its own query
//     and action and calls the mechanism from their handlers;
//   columns: [{ name, aliases, required }]; header cells are matched
//     case-insensitively, after trimming, against name and aliases;
//   evaluateRow(view, row, { earlierRows }) with row = { line, values }
//     (values keyed by column name, every cell trimmed, a missing cell '')
//     and earlierRows the rows of the same file already evaluated, returns
//     { outcome, reason, matchedId, matchedVersion, values, notes,
//     unresolvedProgramTokens };
//   commitRow(tx, row, { actor, importDetails }) applies one `create` or
//     `merge` row inside the commit's transaction, writes its audit event
//     with `details.import` = importDetails ({ fileName, fileSha256,
//     encoding, line }) and returns the record ID;
//   runImportPreview(view, kindName, { fileName, contentBase64 }, actor)
//     resolves to the preview; runImportCommit(tx, kindName, { fileName,
//     contentBase64, previewToken }, actor) resolves to the action handler
//     result ({ primary: null, data }).
//
// The fixture kind's rules: `code` and `name` are required columns (`name`
// has the alias `tag name`), `programs` (alias `program`) and `note` are
// optional. A row without a code is skipped ("Code is required"); a code an
// earlier row of the file used (case-insensitive) is skipped ("Duplicate of
// line N"); program tokens resolve through MDATA's resolveProgramTokens; a
// code with no live record creates one (Active, the resolved programs, the
// note as entered); a code with a live record merges the resolved programs it
// lacks, and is `unchanged` when there are none. A merge never renames,
// never changes the note and never changes status.
//
// Test data only: every code and name below is fictional.

import { createHash } from 'node:crypto';

import { AppError } from '../../../server/http/errors.js';
import { registerImportKind, runImportCommit, runImportPreview } from '../../../server/services/master-data/import.js';
import { resolveProgramTokens } from '../../../server/services/master-data/queries.js';

import { IAM_TEST_ACCOUNTS } from './iam-test-server.js';
import { testUlid } from './seeded-random.js';
import { START_ISO } from './timings.js';

/** The fixture kind's name and collection. */
export const IMPORT_TAGS = 'importTags';

/** The fixture collection's ID prefix. */
export const IMPORT_TAG_PREFIX = 'TAG';

/** The capability the import endpoints require (IAM's matrix: Administrators only). */
const MASTERDATA_MANAGE = 'masterdata.manage';

// Windows-1252 code points 0x80 to 0x9F that differ from Latin-1 (the five
// bytes 0x81, 0x8D, 0x8F, 0x90 and 0x9D are undefined in Windows-1252).
const CP1252_HIGH = Object.freeze({
  0x20ac: 0x80, 0x201a: 0x82, 0x0192: 0x83, 0x201e: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87,
  0x02c6: 0x88, 0x2030: 0x89, 0x0160: 0x8a, 0x2039: 0x8b, 0x0152: 0x8c, 0x017d: 0x8e,
  0x2018: 0x91, 0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97,
  0x02dc: 0x98, 0x2122: 0x99, 0x0161: 0x9a, 0x203a: 0x9b, 0x0153: 0x9c, 0x017e: 0x9e, 0x0178: 0x9f,
});

function encodeWindows1252(text) {
  const bytes = [];
  for (const char of text) {
    const cp = char.codePointAt(0);
    if (cp < 0x80 || (cp >= 0xa0 && cp <= 0xff)) bytes.push(cp);
    else if (CP1252_HIGH[cp] !== undefined) bytes.push(CP1252_HIGH[cp]);
    else throw new Error(`U+${cp.toString(16).toUpperCase()} has no Windows-1252 byte.`);
  }
  return Buffer.from(bytes);
}

function quoteCell(cell) {
  const text = String(cell ?? '');
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * The CSV text of rows of cells, records joined by `eol`.
 * @param {string[][] | string} rows rows of cells, or the raw text as is
 * @param {{ eol?: string }} [options]
 */
export function csvText(rows, { eol = '\r\n' } = {}) {
  if (typeof rows === 'string') return rows;
  return rows.map((cells) => cells.map(quoteCell).join(',')).join(eol);
}

/**
 * The `contentBase64` of an import file.
 * @param {string[][] | string} rows rows of cells (the first is the header), or raw CSV text
 * @param {{ bom?: boolean, encoding?: 'utf-8' | 'windows-1252', eol?: string }} [options]
 *   bom: prefix the UTF-8 byte-order mark (UTF-8 only)
 */
export function csvBase64(rows, { bom = false, encoding = 'utf-8', eol = '\r\n' } = {}) {
  const text = csvText(rows, { eol });
  let bytes;
  if (encoding === 'utf-8') bytes = Buffer.from(text, 'utf8');
  else if (encoding === 'windows-1252') bytes = encodeWindows1252(text);
  else throw new Error(`csvBase64 does not encode ${encoding}.`);
  if (bom) {
    if (encoding !== 'utf-8') throw new Error('A byte-order mark is a UTF-8 file feature.');
    bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), bytes]);
  }
  return bytes.toString('base64');
}

/** The hex SHA-256 of the bytes a `contentBase64` decodes to. */
export function fileSha256(contentBase64) {
  return createHash('sha256').update(Buffer.from(contentBase64, 'base64')).digest('hex');
}

/**
 * A stored `importTags` record with a complete envelope.
 * @param {{ n?: number, code?: string, name?: string, programCodes?: string[], note?: string, status?: string, version?: number }} [overrides]
 *   n: the sequence number of the record's ULID (distinct per record in a store)
 */
export function buildImportTagRecord({ n = 1, version = 1, ...fields } = {}) {
  const adminId = IAM_TEST_ACCOUNTS.admin.id;
  return {
    id: `${IMPORT_TAG_PREFIX}-${testUlid(900 + n)}`,
    version,
    createdAtIso: START_ISO,
    createdByUserId: adminId,
    updatedAtIso: START_ISO,
    updatedByUserId: adminId,
    deleted: null,
    code: `T${n}`,
    name: `Tag ${n}`,
    programCodes: [],
    note: '',
    status: 'active',
    ...fields,
  };
}

function liveTagByCode(view, code) {
  const listed = view.list(IMPORT_TAGS, { includeDeleted: true });
  return (Array.isArray(listed) ? listed : []).find((record) => !record.deleted && record.code === code) ?? null;
}

function evaluateRow(view, row, { earlierRows = [] } = {}) {
  const values = row.values ?? {};
  const code = values.code ?? '';
  const skip = (reason) => ({ outcome: 'skip', reason, matchedId: null, matchedVersion: null, values: null, notes: [], unresolvedProgramTokens: [] });
  if (code === '') return skip('Code is required');
  const earlier = earlierRows.find((r) => typeof r?.values?.code === 'string' && r.values.code.toLowerCase() === code.toLowerCase());
  if (earlier) return skip(`Duplicate of line ${earlier.line}`);

  const { resolved, unresolved } = resolveProgramTokens(view, values.programs ?? '');
  const unresolvedProgramTokens = unresolved.map(({ token, reason }) => ({ token, reason }));
  const existing = liveTagByCode(view, code);
  if (!existing) {
    return {
      outcome: 'create',
      reason: 'New tag',
      matchedId: null,
      matchedVersion: null,
      values: { code, name: values.name ?? '', programCodes: [...resolved], note: values.note ?? '' },
      notes: [],
      unresolvedProgramTokens,
    };
  }
  const added = resolved.filter((programCode) => !existing.programCodes.includes(programCode));
  const merged = { code, name: existing.name, programCodes: [...existing.programCodes, ...added], note: existing.note };
  return {
    outcome: added.length === 0 ? 'unchanged' : 'merge',
    reason: added.length === 0 ? 'Nothing to add' : 'Adds programs',
    matchedId: existing.id,
    matchedVersion: existing.version,
    values: merged,
    notes: [],
    unresolvedProgramTokens,
  };
}

async function commitRow(tx, row, { importDetails }) {
  if (row.outcome === 'create') {
    const id = await tx.allocateId(IMPORT_TAG_PREFIX);
    await tx.insert(IMPORT_TAGS, { id, deleted: null, ...row.values, status: 'active' });
    await tx.appendAudit({ action: 'import_tag.created', entityType: 'import_tag', entityId: id, details: { import: importDetails } });
    return id;
  }
  if (row.outcome === 'merge') {
    const current = await tx.get(IMPORT_TAGS, row.matchedId);
    await tx.update(IMPORT_TAGS, current.id, { ...current, programCodes: [...row.values.programCodes] }, { baseVersion: row.matchedVersion });
    await tx.appendAudit({
      action: 'import_tag.updated',
      entityType: 'import_tag',
      entityId: current.id,
      changes: [{ field: 'programCodes', from: current.programCodes, to: row.values.programCodes }],
      details: { import: importDetails },
    });
    return current.id;
  }
  throw new Error(`The fixture kind never commits a ${row.outcome} row.`);
}

/** The test-only import kind. */
export const fixtureImportKind = Object.freeze({
  name: IMPORT_TAGS,
  collection: IMPORT_TAGS,
  columns: Object.freeze([
    Object.freeze({ name: 'code', aliases: Object.freeze([]), required: true }),
    Object.freeze({ name: 'name', aliases: Object.freeze(['tag name']), required: true }),
    Object.freeze({ name: 'programs', aliases: Object.freeze(['program']), required: false }),
    Object.freeze({ name: 'note', aliases: Object.freeze([]), required: false }),
  ]),
  evaluateRow,
  commitRow,
});

// The kind registry lives in the import module, once per test worker; every
// assembly of the component (several servers per test file) reuses it.
let kindRegistered = false;

function previewHandler(view, { input, actor }) {
  if (!actor?.capabilities?.has?.(MASTERDATA_MANAGE)) {
    throw new AppError({
      code: 'FORBIDDEN',
      status: 403,
      message: 'Your role or program access does not allow this action.',
      details: { action: `${IMPORT_TAGS}.importPreview` },
    });
  }
  return runImportPreview(view, IMPORT_TAGS, input, actor);
}

function commitHandler(tx, ctx) {
  return runImportCommit(tx, IMPORT_TAGS, ctx.input, ctx.actor);
}

/** The assembly entry of the fixture import component. */
export const importFixtureComponent = Object.freeze({
  key: 'importfixture',
  register(platform) {
    if (!kindRegistered) {
      registerImportKind(fixtureImportKind);
      kindRegistered = true;
    }
    platform.prefix(IMPORT_TAG_PREFIX, { owner: 'FIXTURE', record: 'Fixture import tag' });
    platform.collection(IMPORT_TAGS, {
      owner: 'FIXTURE',
      schema: null,
      idKind: IMPORT_TAG_PREFIX,
      softDelete: true,
      appendOnly: false,
      appendOnlyArrays: [],
      immutableElements: {},
      embeddedArrays: [],
      naturalKeys: [],
      references: { 'programCodes[]': 'programs' },
      reads: false,
    });
    platform.query({ collection: IMPORT_TAGS, name: 'importPreview', schema: null, handler: previewHandler });
    platform.action({ collection: IMPORT_TAGS, name: 'importCommit', kind: 'collection', schema: null, handler: commitHandler });

    // IAM registers before this component in every assembly that adds it.
    const declare = platform.provided?.('iam.declarePermissions');
    if (typeof declare !== 'function') throw new Error('The import fixture component needs IAM assembled before it.');
    declare([{ action: `${IMPORT_TAGS}.importCommit`, capability: MASTERDATA_MANAGE }]);
  },
});
