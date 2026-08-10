// MDATA's shared CSV import mechanism: the kind registry, the preview and the
// commit (master-data design: Shared CSV Import Mechanism, Modules; Decode
// and parse; Preview and commit). MDATA provides these three functions to
// other components as `mdata.importMechanism`.
//
//   - registerImportKind({ name, collection, columns, evaluateRow, commitRow })
//     adds a kind; a second kind of the same name throws. `columns` are
//     `[{ name, aliases, required }]`; `evaluateRow(view, { line, values },
//     { earlierRows })` returns one row outcome and `commitRow(tx, row,
//     { actor, importDetails })` applies one `create` or `merge` row, writes
//     its audit event with `details.import` and returns the record ID.
//   - runImportPreview(view, kindName, { fileName, contentBase64 }, actor)
//     resolves to the preview and writes nothing.
//   - runImportCommit(tx, kindName, { fileName, contentBase64, previewToken },
//     actor) re-runs the preview inside the commit's transaction; another
//     token is 409 IMPORT_STALE with the fresh preview, a file with nothing
//     to apply is 422, otherwise every create and merge row is applied and
//     the handler result is `{ primary: null, data }`, `data` the created
//     then the merged records as committed.
// The owning component checks who may preview (its query handler) and
// declares the commit action; this module checks the body and the file.
// Test data only: this module holds no record and no PHI.

import { createHash } from 'node:crypto';

import { z } from 'zod';

import { validate } from '../../../src/domain/schemas/validate.js';
import { AppError, isAppError, pickWinningError } from '../../http/errors.js';
import { canonicalJson } from '../../http/idempotency.js';

import { decodeCsv, parseCsv } from './csv.js';

/** The preview's file-level statement for a file read as Windows-1252 (MDATA-CSV-008). */
export const WINDOWS_1252_NOTE = 'Read as Windows-1252';
/** The row note of a value that begins with a formula character (MDATA-CSV-023). */
export const FORMULA_NOTE = 'Starts with a formula character';
/** The refusal of a commit with nothing to apply (MDATA-IMPORT-015). */
export const NOTHING_TO_APPLY = 'No row would create or change a record.';

// Cells are trimmed first (MDATA-CSV-018), so a stored value never begins with tab or CR.
const FORMULA_START = /^[=+\-@]/;
const OUTCOMES = Object.freeze(['create', 'merge', 'unchanged', 'skip']);

const fileName = z.string().trim().min(1, 'Name the file.').max(255, 'Use a file name of at most 255 characters.');
const contentBase64 = z.string({ error: 'Choose a CSV file to import.' });
const previewBodySchema = z.strictObject({ fileName, contentBase64 });
const commitBodySchema = z.strictObject({ fileName, contentBase64, previewToken: z.string().min(1, 'Preview the file before committing it.') });

/** The registered kinds by name, once per process. */
const kinds = new Map();

/**
 * Adds an import kind to the registry.
 * @spec MDATA-CSV-001, MDATA-IMPORT-023
 */
export function registerImportKind(kind) {
  if (!kind || typeof kind.name !== 'string' || !kind.name) throw new TypeError('An import kind needs a name.');
  if (kinds.has(kind.name)) throw new Error(`The import kind ${kind.name} is already registered.`);
  if (typeof kind.evaluateRow !== 'function' || typeof kind.commitRow !== 'function') throw new TypeError(`The import kind ${kind.name} needs evaluateRow and commitRow.`);
  kinds.set(kind.name, Object.freeze({ ...kind, columns: (kind.columns ?? []).map((c) => ({ ...c, aliases: [...(c.aliases ?? [])] })) }));
}

/** True when a kind of that name is registered. */
export function hasImportKind(name) {
  return kinds.has(name);
}

function kindOf(name) {
  const kind = kinds.get(name);
  if (!kind) throw new Error(`No import kind ${name} is registered.`);
  return kind;
}

function checkBody(schema, input) {
  const result = validate(schema, input ?? null);
  if (!result.ok) throw new AppError({ code: 'VALIDATION_FAILED', status: 422, message: 'Some values need attention.', fields: result.fields });
  return result.value;
}

function fileRejected(message) {
  return new AppError({ code: 'VALIDATION_FAILED', status: 422, message, fields: { contentBase64: message } });
}

/** DATA's store epoch as the view or transaction exposes it (a value or a function), or null. */
function storeEpochOf(view) {
  const epoch = typeof view?.storeEpoch === 'function' ? view.storeEpoch() : view?.storeEpoch;
  return epoch ?? null;
}

/** Maps each header cell to a kind column, or throws the file-level refusal. */
// @spec MDATA-CSV-014, MDATA-CSV-015, MDATA-CSV-016, MDATA-CSV-017
function matchHeader(kind, header) {
  const columnOf = [];
  const ignoredColumns = [];
  const seenText = new Set();
  const seenColumn = new Map();
  header.forEach((cell, index) => {
    const text = cell.trim();
    const folded = text.toLowerCase();
    if (text === '') {
      columnOf.push(null);
      return;
    }
    if (seenText.has(folded)) throw fileRejected(`The header "${text}" appears more than once.`);
    seenText.add(folded);
    const column = kind.columns.find((c) => c.name.toLowerCase() === folded || c.aliases.some((a) => a.toLowerCase() === folded));
    if (!column) {
      columnOf.push(null);
      ignoredColumns.push(text);
      return;
    }
    if (seenColumn.has(column.name)) throw fileRejected(`The headers "${seenColumn.get(column.name)}" and "${text}" both name the ${column.name} column.`);
    seenColumn.set(column.name, text);
    columnOf[index] = column.name;
  });
  const missing = kind.columns.filter((c) => c.required && !seenColumn.has(c.name)).map((c) => c.name);
  if (missing.length > 0) throw fileRejected(`The file has no ${missing.join(', ')} column. Add it to the header row.`);
  return { columnOf, ignoredColumns };
}

function skipRow(line, reason) {
  return { line, outcome: 'skip', reason, matchedId: null, matchedVersion: null, values: null, notes: [], unresolvedProgramTokens: [] };
}

/** Decodes, parses and evaluates one file against a view: the preview, and the facts the commit needs. */
async function evaluateFile(view, kindName, { contentBase64: content }) {
  const kind = kindOf(kindName);
  const decoded = decodeCsv(content);
  if (decoded.problem) throw fileRejected(decoded.problem);
  const parsed = parseCsv(decoded.text);
  if (parsed.problems.length > 0) throw fileRejected(parsed.problems[0]);
  const { columnOf, ignoredColumns } = matchHeader(kind, parsed.header);

  const rows = [];
  const earlierRows = [];
  for (const { line, cells } of parsed.rows) {
    if (cells.length > parsed.header.length) {
      rows.push(skipRow(line, 'Row has more values than columns'));
      continue;
    }
    const values = Object.fromEntries(kind.columns.map((c) => [c.name, '']));
    cells.forEach((cell, i) => {
      if (columnOf[i]) values[columnOf[i]] = cell.trim();
    });
    const result = (await kind.evaluateRow(view, { line, values }, { earlierRows: [...earlierRows] })) ?? {};
    if (!OUTCOMES.includes(result.outcome)) throw new Error(`The import kind ${kind.name} gave line ${line} the outcome ${result.outcome}.`);
    const notes = [...(result.notes ?? [])];
    if (Object.values(values).some((value) => FORMULA_START.test(value)) && !notes.includes(FORMULA_NOTE)) notes.push(FORMULA_NOTE);
    const row = {
      line,
      outcome: result.outcome,
      reason: typeof result.reason === 'string' ? result.reason : '',
      matchedId: result.matchedId ?? null,
      matchedVersion: result.matchedVersion ?? null,
      values: result.values ?? null,
      notes,
      unresolvedProgramTokens: (result.unresolvedProgramTokens ?? []).map(({ token, reason }) => ({ token, reason })),
    };
    rows.push(row);
    earlierRows.push({ line, values, result: row });
  }

  const fileSha256 = createHash('sha256').update(Buffer.from(content, 'base64')).digest('hex');
  const counts = Object.fromEntries(OUTCOMES.map((outcome) => [outcome, rows.filter((r) => r.outcome === outcome).length]));
  const tokenBasis = {
    kind: kind.name,
    fileSha256,
    encoding: decoded.encoding,
    storeEpoch: storeEpochOf(view),
    rows: rows.map(({ line, outcome, reason, matchedId, matchedVersion, values }) => ({ line, outcome, reason, matchedId, matchedVersion, values })),
  };
  const previewToken = createHash('sha256').update(canonicalJson(tokenBasis), 'utf8').digest('hex');
  const preview = {
    kind: kind.name,
    encoding: decoded.encoding,
    encodingNote: decoded.encoding === 'windows-1252' ? WINDOWS_1252_NOTE : null,
    ignoredColumns,
    counts,
    previewToken,
    rows,
  };
  return { kind, preview, fileSha256 };
}

/**
 * The import preview: every row with its outcome, plus the encoding, the
 * ignored columns, the outcome counts and the preview token. Writes nothing
 * and keeps nothing.
 * @spec MDATA-CSV-001, MDATA-CSV-008, MDATA-CSV-018, MDATA-CSV-019, MDATA-CSV-020, MDATA-CSV-022, MDATA-CSV-023
 * @spec MDATA-IMPORT-002, MDATA-IMPORT-003, MDATA-IMPORT-005, MDATA-IMPORT-007, MDATA-IMPORT-008, MDATA-IMPORT-009, MDATA-IMPORT-020
 */
export async function runImportPreview(view, kindName, input, actor) {
  kindOf(kindName);
  const body = checkBody(previewBodySchema, input);
  const { preview } = await evaluateFile(view, kindName, body);
  return preview;
}

/**
 * The import commit inside the action's transaction. A failing `fileName`
 * alone still lets the file and token be evaluated, so a stale token wins
 * with `fileName` among its failing paths (MDATA-ERR-007).
 * @spec MDATA-IMPORT-010, MDATA-IMPORT-011, MDATA-IMPORT-012, MDATA-IMPORT-014, MDATA-IMPORT-015, MDATA-IMPORT-016, MDATA-IMPORT-018, MDATA-IMPORT-019, MDATA-ERR-003, MDATA-ERR-007
 */
export async function runImportCommit(tx, kindName, input, actor) {
  kindOf(kindName);
  const checked = validate(commitBodySchema, input ?? null);
  const fieldFailure = checked.ok ? null : new AppError({ code: 'VALIDATION_FAILED', status: 422, message: 'Some values need attention.', fields: checked.fields });
  if (fieldFailure && Object.keys(checked.fields).some((path) => path !== 'fileName')) throw fieldFailure;
  const body = checked.ok ? checked.value : input;
  let evaluated;
  try {
    evaluated = await evaluateFile(tx, kindName, body);
  } catch (error) {
    throw fieldFailure && isAppError(error) ? pickWinningError([error, fieldFailure]) : error;
  }
  const { kind, preview, fileSha256 } = evaluated;
  const failures = [];
  if (preview.previewToken !== body.previewToken) {
    failures.push(
      new AppError({
        code: 'IMPORT_STALE',
        status: 409,
        message: 'The data changed since this preview. Review the new preview and commit again.',
        details: { preview },
      }),
    );
  }
  if (fieldFailure) failures.push(fieldFailure);
  if (failures.length > 0) throw pickWinningError(failures);
  const applied = preview.rows.filter((row) => row.outcome === 'create' || row.outcome === 'merge');
  if (applied.length === 0) throw fileRejected(NOTHING_TO_APPLY);

  const created = [];
  const changed = [];
  for (const row of applied) {
    const importDetails = { fileName: body.fileName, fileSha256, encoding: preview.encoding, line: row.line };
    const id = await kind.commitRow(tx, row, { actor, importDetails });
    (row.outcome === 'create' ? created : changed).push(id);
  }
  // A record two rows touched is listed once, as effects and the replay list it.
  const ids = [...new Set([...created, ...changed])];
  // Read when DATA takes the result, after the commit has stamped each record's version.
  return {
    primary: null,
    get data() {
      return ids.map((id) => tx.get(kind.collection, id));
    },
  };
}
