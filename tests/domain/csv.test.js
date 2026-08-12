// The one CSV writer of the shared domain module (sub-slice 11a, area A10):
// `toCsv({ columns, rows, metadata, includeMetadata }) -> string` and
// `CSV_COLUMN_TYPES` in src/domain/csv.js (decision G258 of
// docs/research/slice11/decisions-11.md).
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md,
// CSV Export, Writer: typed columns, numbers unquoted with a `.`, instants as
// ISO 8601 UTC, date keys as YYYY-MM-DD, a program-local encounter date-time
// as `YYYY-MM-DD HH:mm` beside a time zone column, null and undefined empty,
// rates as the displayed value plus numerator and denominator columns,
// formula neutralization (P-21) on text cells and header labels and never on
// typed numbers, RFC 4180 quoting with doubled quotes and CRLF record ends,
// LF kept inside multiline fields, UTF-8 with a byte-order mark, the
// `Field,Value` metadata block, one empty line, then the header row, the
// "Data only" form without the block, and MRN columns masked unless the
// export's identifiers are `full`.
//
// Interface this test fixes where the design leaves the shape open (each
// one is the narrowest reading of the design text):
//   - `metadata` is the ordered list of `{ key, label, value }` entries that
//     server/services/reports/exports.js `buildExportMetadata` returns; the
//     writer writes each as one `label,value` record under a `Field,Value`
//     record, and reads the export's identifier mode from the entry with
//     `key: "identifiers"` (`masked` or `full`; anything else, or no entry,
//     is masked);
//   - an MRN column is a text column flagged `mrn: true`; the writer writes
//     `maskMrn(value)` (src/domain/masking.js) unless the mode is `full`;
//   - a `rate` cell is a MetricValue-like `{ value, numerator, denominator,
//     display }`; one rate column becomes three CSV columns, the displayed
//     value first, then the numerator, then the denominator;
//   - a `datetime` cell holding an instant (with `Z` or an offset) is written
//     in UTC without milliseconds; one holding a program-local wall time
//     `YYYY-MM-DDTHH:mm` (EVAL's `encounterLocal`) is written
//     `YYYY-MM-DD HH:mm`, and the zone sits in its own text column;
//   - a column type outside CSV_COLUMN_TYPES throws.
//
// Not asserted, because no design or spec fixes it: the default of
// `includeMetadata` inside the writer (the export body defaults it to true),
// the header labels of the numerator and denominator columns beyond naming
// them, and the treatment of non-ASCII letters in text beyond UTF-8.
//
// Final location: tests/domain/csv.test.js (imports below are relative to
// that location). Vitest project 'server' (node environment).
//
// Test data only: every MRN, name and comment below is made up.

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { CSV_COLUMN_TYPES, toCsv } from '../../src/domain/csv.js';
import { maskMrn } from '../../src/domain/masking.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const BOM = '﻿';
const CRLF = '\r\n';

/** The writer's output for data only, without the byte-order mark. */
function dataOnly(columns, rows, metadata = []) {
  const csv = toCsv({ columns, rows, metadata, includeMetadata: false });
  expect(csv.startsWith(BOM)).toBe(true);
  return csv.slice(BOM.length);
}

/** The data records (header excluded) of a data-only file, each a raw record without its CRLF. */
function dataLines(columns, rows, metadata) {
  const body = dataOnly(columns, rows, metadata);
  expect(body.endsWith(CRLF)).toBe(true);
  return body.slice(0, -CRLF.length).split(CRLF).slice(1);
}

/** The one written field of a one-column, one-row file. */
function cell(type, value, extra = {}) {
  const [line] = dataLines([{ key: 'v', label: 'Value', type, ...extra }], [{ v: value }]);
  return line;
}

/** A small RFC 4180 reader: records end with CRLF; a quoted field may hold CR, LF, commas and doubled quotes. */
function parseCsv(text) {
  const records = [];
  let record = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      record.push(field);
      field = '';
    } else if (ch === '\r' && text[i + 1] === '\n') {
      record.push(field);
      records.push(record);
      record = [];
      field = '';
      i += 1;
    } else field += ch;
  }
  if (field !== '' || record.length > 0) {
    record.push(field);
    records.push(record);
  }
  return records;
}

describe('one CSV writer for every export', () => {
  // @spec RPT-CSV-001
  it('exports toCsv taking { columns, rows, metadata, includeMetadata } and returning the file text', () => {
    expect(typeof toCsv).toBe('function');
    const csv = toCsv({ columns: [{ key: 'id', label: 'ID', type: 'text' }], rows: [{ id: 'EVL-1' }], metadata: [], includeMetadata: false });
    expect(typeof csv).toBe('string');
    expect(csv).toBe(`${BOM}ID${CRLF}EVL-1${CRLF}`);
  });

  // @spec RPT-CSV-001
  it('is the writer the server export module uses, and no other module defines a CSV writer', () => {
    const exportsSource = readFileSync(path.join(repoRoot, 'server/services/reports/exports.js'), 'utf8');
    expect(exportsSource).toMatch(/import\s*\{[^}]*\btoCsv\b[^}]*\}\s*from\s*['"](?:\.\.\/)+src\/domain\/csv\.js['"]/);

    // The V1.103 app keeps its own writer and is not Groundline code.
    const legacy = new Set(['src/App.jsx', 'src/main.jsx', 'server/index.cjs']);
    const legacyDirs = ['src/lib/', 'src/components/', 'server/archive/', 'server/store/'];
    const walk = (dir) =>
      readdirSync(path.join(repoRoot, dir), { withFileTypes: true }).flatMap((entry) => {
        const rel = `${dir}/${entry.name}`;
        if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : walk(rel);
        return /\.(?:js|jsx|mjs|cjs)$/.test(entry.name) ? [rel] : [];
      });
    const offenders = [...walk('src'), ...walk('server')]
      .filter((rel) => rel !== 'src/domain/csv.js' && !legacy.has(rel) && !legacyDirs.some((d) => rel.startsWith(d)))
      .filter((rel) => /\bfunction\s+toCsv\b|\btoCsv\s*=(?!=)/.test(readFileSync(path.join(repoRoot, rel), 'utf8')));
    expect(offenders).toEqual([]);
  }, 30000); // walks every file under src/ and server/, which takes more than 5 s under a full parallel run
});

describe('typed columns', () => {
  // @spec RPT-CSV-002
  it('names the six column types, frozen', () => {
    expect([...CSV_COLUMN_TYPES]).toEqual(['text', 'number', 'integer', 'date', 'datetime', 'rate']);
    expect(Object.isFrozen(CSV_COLUMN_TYPES)).toBe(true);
  });

  // @spec RPT-CSV-002
  it('writes the header from each column label in column order, reading each cell by key', () => {
    const columns = [
      { key: 'programCode', label: 'Program', type: 'text' },
      { key: 'score', label: 'Score', type: 'number' },
      { key: 'attemptNumber', label: 'Attempt', type: 'integer' },
      { key: 'dateKey', label: 'Encounter date', type: 'date' },
      { key: 'closedAtIso', label: 'Closed at', type: 'datetime' },
    ];
    const rows = [{ closedAtIso: '2026-10-05T16:29:00Z', dateKey: '2026-10-05', attemptNumber: 2, score: 91.5, programCode: 'HAVEN', ignored: 'x' }];
    expect(dataOnly(columns, rows)).toBe(`Program,Score,Attempt,Encounter date,Closed at${CRLF}HAVEN,91.5,2,2026-10-05,2026-10-05T16:29:00Z${CRLF}`);
  });

  // @spec RPT-CSV-002
  it('refuses a column type outside the six', () => {
    expect(() => toCsv({ columns: [{ key: 'v', label: 'Value', type: 'currency' }], rows: [], metadata: [], includeMetadata: false })).toThrow();
  });
});

describe('numbers, dates and empty values', () => {
  // @spec RPT-CSV-003
  it('writes numbers unquoted with a dot as the decimal separator and no grouping', () => {
    expect(cell('number', 1234567.89)).toBe('1234567.89');
    expect(cell('number', 82.4)).toBe('82.4');
    expect(cell('number', 0)).toBe('0');
    expect(cell('integer', 48)).toBe('48');
    expect(cell('integer', 50000)).toBe('50000');
  });

  // @spec RPT-CSV-004
  it('writes instants as ISO 8601 UTC and date keys as YYYY-MM-DD', () => {
    expect(cell('datetime', '2026-10-05T16:29:00Z')).toBe('2026-10-05T16:29:00Z');
    expect(cell('datetime', '2026-10-05T16:29:00.000Z')).toBe('2026-10-05T16:29:00Z');
    expect(cell('datetime', '2026-10-05T12:29:00-04:00')).toBe('2026-10-05T16:29:00Z');
    expect(cell('date', '2026-10-05')).toBe('2026-10-05');
  });

  // @spec RPT-CSV-005
  it('writes a program-local encounter date-time as YYYY-MM-DD HH:mm beside its own time zone column', () => {
    const columns = [
      { key: 'encounterLocal', label: 'Encounter (local)', type: 'datetime' },
      { key: 'timezone', label: 'Encounter time zone', type: 'text' },
    ];
    const lines = dataLines(columns, [{ encounterLocal: '2026-10-05T09:15', timezone: 'America/Chicago' }]);
    expect(lines).toEqual(['2026-10-05 09:15,America/Chicago']);
  });

  // @spec RPT-CSV-006
  it('writes null and undefined as empty fields in every column type', () => {
    const types = ['text', 'number', 'integer', 'date', 'datetime'];
    const columns = types.map((type) => ({ key: type, label: type, type }));
    expect(dataLines(columns, [Object.fromEntries(types.map((t) => [t, null]))])).toEqual([',,,,']);
    expect(dataLines(columns, [Object.fromEntries(types.map((t) => [t, undefined]))])).toEqual([',,,,']);
    expect(dataLines(columns, [{}])).toEqual([',,,,']);
  });

  // @spec RPT-CSV-006
  it('writes a null or undefined rate as three empty fields: value, numerator and denominator', () => {
    const columns = [
      { key: 't', label: 'Text', type: 'text' },
      { key: 'r', label: 'Rate', type: 'rate' },
    ];
    expect(dataLines(columns, [{ t: null, r: null }])).toEqual([',,,']);
    expect(dataLines(columns, [{ t: undefined, r: undefined }])).toEqual([',,,']);
    expect(dataLines(columns, [{}])).toEqual([',,,']);
  });
});

describe('rates', () => {
  // @spec RPT-CSV-007, SLA-RATE-003
  it('writes one rate as its displayed value, then its numerator and denominator in their own columns', () => {
    const columns = [
      { key: 'group', label: 'Care Navigator', type: 'text' },
      { key: 'compliance', label: 'SLA compliance', type: 'rate' },
    ];
    const rate = { value: 87.5, numerator: 7, denominator: 8, display: '87.5% (7 of 8)' };
    const [header, row] = parseCsv(dataOnly(columns, [{ group: 'Avery Test', compliance: rate }]));
    expect(header).toEqual(['Care Navigator', 'SLA compliance', 'SLA compliance numerator', 'SLA compliance denominator']);
    expect(row).toEqual(['Avery Test', '87.5', '7', '8']);
    // MetricValue.value as a typed, unquoted number, never the display string.
    expect(dataLines(columns, [{ group: 'Avery Test', compliance: rate }])).toEqual(['Avery Test,87.5,7,8']);
  });

  // @spec RPT-CSV-007
  it('writes a plain number in a rate column as the value with empty numerator and denominator', () => {
    const columns = [{ key: 'r', label: 'SLA compliance', type: 'rate' }];
    expect(dataLines(columns, [{ r: 12 }])).toEqual(['12,,']);
  });
});

describe('formula neutralization (P-21)', () => {
  const LEADERS = [
    ['=', '=SUM(A1:A3)'],
    ['+', '+15551234'],
    ['-', '-2+3'],
    ['@', '@cmd'],
    ['tab', '\tindented'],
    ['carriage return', '\rstarts with CR'],
    ['line feed', '\nstarts with LF'],
    ['U+FF1D', '＝SUM(A1)'],
    ['U+FF0B', '＋1'],
    ['U+FF0D', '－1'],
    ['U+FF20', '＠cmd'],
  ];

  // @spec RPT-CSV-008, RPT-CSV-011
  it.each(LEADERS)('prefixes a text cell starting with %s with a single quote, and quotes it', (_name, text) => {
    expect(cell('text', text)).toBe(`"'${text}"`);
    expect(parseCsv(dataOnly([{ key: 'v', label: 'Value', type: 'text' }], [{ v: text }]))[1]).toEqual([`'${text}`]);
  });

  // @spec RPT-CSV-008
  it('leaves a text cell alone when the character is not its first', () => {
    expect(cell('text', 'a=b+c-d@e')).toBe('a=b+c-d@e');
  });

  // @spec RPT-CSV-009
  it('never prefixes a typed number cell, so negative numbers stay numeric', () => {
    expect(cell('number', -3.25)).toBe('-3.25');
    expect(cell('integer', -4)).toBe('-4');
    const rate = { value: 50, numerator: 1, denominator: 2, display: '50% (1 of 2)' };
    const [line] = dataLines([{ key: 'r', label: 'Rate', type: 'rate' }], [{ r: rate }]);
    expect(line).not.toContain("'");
  });

  // @spec RPT-CSV-010
  it('neutralizes header labels the same way', () => {
    const columns = [
      { key: 'a', label: '=Total', type: 'number' },
      { key: 'b', label: '-Delta', type: 'number' },
      { key: 'c', label: 'Plain', type: 'number' },
    ];
    const header = dataOnly(columns, []).split(CRLF)[0];
    expect(header).toBe(`"'=Total","'-Delta",Plain`);
  });
});

describe('quoting (RFC 4180)', () => {
  // @spec RPT-CSV-011
  it('quotes a field holding a quote, a comma, CR or LF, or leading or trailing spaces', () => {
    expect(cell('text', 'Lee, Avery')).toBe('"Lee, Avery"');
    expect(cell('text', 'a "b"')).toBe('"a ""b"""');
    expect(cell('text', 'one\rtwo')).toBe('"one\rtwo"');
    expect(cell('text', 'one\ntwo')).toBe('"one\ntwo"');
    expect(cell('text', ' padded')).toBe('" padded"');
    expect(cell('text', 'padded ')).toBe('"padded "');
  });

  // @spec RPT-CSV-011
  it('leaves every other field unquoted', () => {
    expect(cell('text', 'Avery Test')).toBe('Avery Test');
    expect(cell('text', 'EVL-01JA4M2Q7X')).toBe('EVL-01JA4M2Q7X');
    expect(cell('text', "it's fine")).toBe("it's fine");
  });

  // @spec RPT-CSV-012
  it('doubles every quote character inside a quoted field', () => {
    expect(cell('text', 'She said "call back" and "thanks"')).toBe('"She said ""call back"" and ""thanks"""');
    expect(cell('text', '"')).toBe('""""');
    expect(cell('text', '=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
  });

  // @spec RPT-CSV-013
  it('ends every record, the last included, with CRLF and never a bare LF', () => {
    const columns = [{ key: 'a', label: 'A', type: 'text' }, { key: 'b', label: 'B', type: 'integer' }];
    const body = dataOnly(columns, [{ a: 'x', b: 1 }, { a: 'y', b: 2 }]);
    expect(body).toBe(`A,B${CRLF}x,1${CRLF}y,2${CRLF}`);
    expect(body.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
  });

  // @spec RPT-CSV-014
  it('keeps the line breaks of multiline text as LF inside the quoted field, as stored', () => {
    const comment = 'Greeted the caller.\nVerified identity.\n\nCoaching: slow down.';
    const columns = [{ key: 'id', label: 'ID', type: 'text' }, { key: 'comment', label: 'Comment', type: 'text' }];
    const body = dataOnly(columns, [{ id: 'EVL-1', comment }]);
    expect(body).toBe(`ID,Comment${CRLF}EVL-1,"${comment}"${CRLF}`);
    expect(body).not.toContain('\r\nVerified');
    expect(parseCsv(body)[1]).toEqual(['EVL-1', comment]);
  });
});

describe('encoding', () => {
  // @spec RPT-CSV-015
  it('starts the file with one UTF-8 byte-order mark and keeps non-ASCII text', () => {
    const csv = toCsv({ columns: [{ key: 'n', label: 'Name', type: 'text' }], rows: [{ n: 'Zoë Test' }], metadata: [], includeMetadata: false });
    const bytes = Buffer.from(csv, 'utf8');
    expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(csv.indexOf(BOM, 1)).toBe(-1);
    expect(new TextDecoder('utf-8').decode(bytes.subarray(3))).toBe(`Name${CRLF}Zoë Test${CRLF}`);
  });

  // @spec RPT-CSV-015, RPT-CSV-016
  it('writes the byte-order mark before the metadata block too', () => {
    const csv = toCsv({ columns: [{ key: 'n', label: 'Name', type: 'text' }], rows: [], metadata: [{ key: 'product', label: 'Product', value: 'Groundline' }], includeMetadata: true });
    expect(csv.startsWith(`${BOM}Field,Value${CRLF}`)).toBe(true);
  });
});

describe('metadata block', () => {
  const columns = [{ key: 'id', label: 'ID', type: 'text' }, { key: 'score', label: 'Score', type: 'number' }];
  const rows = [{ id: 'EVL-1', score: 91.5 }];
  const metadata = [
    { key: 'product', label: 'Product', value: 'Groundline' },
    { key: 'organization', label: 'Organization', value: 'Riverbend, Test Org' },
    { key: 'rowCount', label: 'Row count', value: 1 },
    { key: 'filters', label: 'Filters', value: '-none-' },
  ];

  // @spec RPT-CSV-016
  it('starts with Field,Value records, then one empty line, then the header row and the data', () => {
    const csv = toCsv({ columns, rows, metadata, includeMetadata: true });
    expect(csv).toBe(
      `${BOM}Field,Value${CRLF}` +
        `Product,Groundline${CRLF}` +
        `Organization,"Riverbend, Test Org"${CRLF}` +
        `Row count,1${CRLF}` +
        `Filters,"'-none-"${CRLF}` +
        `${CRLF}` +
        `ID,Score${CRLF}` +
        `EVL-1,91.5${CRLF}`,
    );
    const records = parseCsv(csv.slice(BOM.length));
    const blank = records.findIndex((r) => r.length === 1 && r[0] === '');
    expect(blank).toBe(metadata.length + 1);
    expect(records.slice(0, blank).every((r) => r.length === 2)).toBe(true);
    expect(records[blank + 1]).toEqual(['ID', 'Score']);
  });

  // @spec RPT-CSV-017
  it('omits the metadata block entirely for Data only', () => {
    const csv = toCsv({ columns, rows, metadata, includeMetadata: false });
    expect(csv).toBe(`${BOM}ID,Score${CRLF}EVL-1,91.5${CRLF}`);
    expect(csv).not.toContain('Field,Value');
    expect(csv).not.toContain('Riverbend');
  });
});

describe('MRN columns', () => {
  const MRN = 'AB12345678';
  const columns = [{ key: 'id', label: 'ID', type: 'text' }, { key: 'mrn', label: 'MRN', type: 'text', mrn: true }];
  const modeEntry = (value) => ({ key: 'identifiers', label: 'MRN handling', value });
  const mrnCell = (rowMrn, metadata, includeMetadata = false) => {
    const csv = toCsv({ columns, rows: [{ id: 'EVL-1', mrn: rowMrn }], metadata, includeMetadata });
    return parseCsv(csv.slice(BOM.length)).at(-1)[1];
  };

  // @spec RPT-CSV-020
  it('writes the masked value when the export is masked, with the block or Data only', () => {
    expect(mrnCell(MRN, [modeEntry('masked')])).toBe(maskMrn(MRN));
    expect(mrnCell(MRN, [modeEntry('masked')], true)).toBe(maskMrn(MRN));
    expect(mrnCell(MRN, [modeEntry('masked')])).not.toContain('AB1234');
  });

  // @spec RPT-CSV-020
  it('masks by default when the metadata names no identifier mode', () => {
    expect(mrnCell(MRN, [])).toBe(maskMrn(MRN));
  });

  // @spec RPT-CSV-020
  it('keeps an already masked value as it is', () => {
    expect(mrnCell(maskMrn(MRN), [modeEntry('masked')])).toBe(maskMrn(MRN));
  });

  // @spec RPT-CSV-020
  it('writes the full value only when the export identifiers are full', () => {
    expect(mrnCell(MRN, [modeEntry('full')])).toBe(MRN);
    expect(mrnCell(MRN, [modeEntry('full')], true)).toBe(MRN);
  });

  // @spec RPT-CSV-020, RPT-CSV-006
  it('leaves an absent MRN empty', () => {
    expect(mrnCell(null, [modeEntry('masked')])).toBe('');
  });
});
