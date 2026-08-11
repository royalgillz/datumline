// The one CSV writer of the app (reporting design, CSV Export, Writer; Code
// modules row `src/domain/csv.js`): every export (All Evaluations,
// drill-downs, custom reports, SLA attempts) builds its file here.
//
// `columns` are `{ key, label, type, mrn? }` with `type` one of
// CSV_COLUMN_TYPES; `metadata` is the ordered `[{ key, label, value }]` list
// of `buildExportMetadata`, whose `identifiers` entry (`full`, anything else
// masked) decides whether an `mrn: true` column is written through `maskMrn`.
//
// Pure module: no clock, no randomness, no I/O, no third-party package.
import { maskMrn } from './masking.js';

/** The six column types of the writer. */
// @spec RPT-CSV-002
export const CSV_COLUMN_TYPES = Object.freeze(['text', 'number', 'integer', 'date', 'datetime', 'rate']);

const BOM = '﻿';
const CRLF = '\r\n';

/** Leading characters a spreadsheet reads as a formula (P-21), full-width forms included. */
const FORMULA_LEADERS = new Set(['=', '+', '-', '@', '\t', '\r', '\n', '＝', '＋', '－', '＠']);
const NEEDS_QUOTES_RE = /["\r\n,]|^ | $/;
const LOCAL_WALL_TIME_RE = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/;

/** RFC 4180 quoting with inner quotes doubled. */
function quoted(text, force) {
  return force || NEEDS_QUOTES_RE.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** A text field: neutralized when it starts with a formula character, then quoted as needed. */
// @spec RPT-CSV-008, RPT-CSV-010, RPT-CSV-011, RPT-CSV-012, RPT-CSV-014
function textField(value) {
  if (value == null) return '';
  const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
  const neutralize = FORMULA_LEADERS.has(text[0]);
  return quoted(neutralize ? `'${text}` : text, neutralize);
}

/** A typed number: unquoted and never neutralized; a value that is not a finite number is written as text. */
// @spec RPT-CSV-003, RPT-CSV-009
function numberField(value) {
  if (value == null) return '';
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : textField(value);
}

/** An instant in UTC without milliseconds, or a program-local wall time as `YYYY-MM-DD HH:mm`. */
// @spec RPT-CSV-004, RPT-CSV-005
function datetimeField(value) {
  if (value == null) return '';
  const local = LOCAL_WALL_TIME_RE.exec(String(value));
  if (local) return `${local[1]} ${local[2]}`;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? textField(value) : new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** The written fields of one cell; a rate is three fields (value, numerator, denominator). */
function cellFields(column, row, fullIdentifiers) {
  const value = row?.[column.key];
  switch (column.type) {
    case 'number':
    case 'integer':
      return [numberField(value)];
    case 'datetime':
      return [datetimeField(value)];
    case 'rate': {
      if (value == null) return ['', '', ''];
      if (typeof value !== 'object') return [numberField(value), '', ''];
      return [numberField(value.value), numberField(value.numerator), numberField(value.denominator)];
    }
    default:
      if (column.mrn && value != null && !fullIdentifiers) return [textField(maskMrn(value))];
      return [textField(value)];
  }
}

/** The header labels of one column; a rate adds its numerator and denominator labels. */
function headerFields(column) {
  const labels = column.type === 'rate' ? [column.label, `${column.label} numerator`, `${column.label} denominator`] : [column.label];
  return labels.map(textField);
}

/**
 * The CSV file text: a byte-order mark, the `Field,Value` metadata block and
 * one empty line when `includeMetadata` is true, the header row, then one
 * record per row, every record ended by CRLF.
 * @spec RPT-CSV-001, RPT-CSV-006, RPT-CSV-007, RPT-CSV-013, RPT-CSV-015, RPT-CSV-016, RPT-CSV-017, RPT-CSV-020
 * @param {{ columns: Array<{ key: string, label: string, type: string, mrn?: boolean }>, rows: object[], metadata?: Array<{ key: string, label: string, value: unknown }>, includeMetadata?: boolean }} input
 * @returns {string}
 */
export function toCsv({ columns, rows, metadata = [], includeMetadata = true }) {
  for (const column of columns) {
    if (!CSV_COLUMN_TYPES.includes(column.type)) throw new TypeError(`Unknown CSV column type "${column.type}" for column "${column.key}"`);
  }
  const fullIdentifiers = metadata.find((entry) => entry.key === 'identifiers')?.value === 'full';
  const records = [];
  if (includeMetadata) {
    records.push('Field,Value', ...metadata.map((entry) => `${textField(entry.label)},${textField(entry.value)}`), '');
  }
  records.push(columns.flatMap(headerFields).join(','));
  for (const row of rows) records.push(columns.flatMap((column) => cellFields(column, row, fullIdentifiers)).join(','));
  return `${BOM}${records.join(CRLF)}${CRLF}`;
}
