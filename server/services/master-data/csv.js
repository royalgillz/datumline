// The decode and parse steps of MDATA's shared CSV import mechanism
// (master-data design: Shared CSV Import Mechanism, Modules; Decode and
// parse).
//
//   - decodeCsv(contentBase64) -> { text, encoding } | { problem }: the file
//     is at most 700 KB; a UTF-8 byte-order mark is stripped; the bytes are
//     read as strict UTF-8 and, when that fails, as Windows-1252 (`encoding`
//     the WHATWG label `utf-8` or `windows-1252`); bytes that are neither
//     give a problem message.
//   - parseCsv(text) -> { header, rows: [{ line, cells }], problems }: a
//     character-level RFC 4180 parser (commas between fields; a quoted field
//     may hold commas, CR, LF, CRLF and doubled quotes; a record ends at
//     CRLF, LF or a lone CR outside quotes), blank records ignored, each row
//     keeping the source line it starts on, at most 5,000 data rows and 64
//     columns. Cells are returned as read; trimming, header matching and the
//     formula-character note belong to the mechanism (import.js).
// Both are pure: no store, no clock.
// Test data only: this module holds no record and no PHI.

/** The largest import file, in bytes (700 KB keeps the base64 body under DATA's 1 MB limit). */
export const MAX_FILE_BYTES = 700 * 1024;
/** The most data rows an import file may hold. */
export const MAX_DATA_ROWS = 5000;
/** The most columns an import file may hold. */
export const MAX_COLUMNS = 64;

// Windows-1252 bytes 0x80 to 0x9F; null marks the five bytes the encoding leaves undefined.
const CP1252_HIGH = [
  0x20ac, null, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, null, 0x017d, null,
  null, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, null, 0x017e, 0x0178,
];

function decodeWindows1252(bytes) {
  let text = '';
  for (const byte of bytes) {
    if (byte < 0x80 || byte > 0x9f) text += String.fromCharCode(byte);
    else if (CP1252_HIGH[byte - 0x80] === null) return null;
    else text += String.fromCharCode(CP1252_HIGH[byte - 0x80]);
  }
  return text;
}

/**
 * Decodes the bytes of an import file.
 * @param {string} contentBase64
 * @returns {{ text: string, encoding: 'utf-8' | 'windows-1252' } | { problem: string }}
 * @spec MDATA-CSV-002, MDATA-CSV-005, MDATA-CSV-006, MDATA-CSV-007, MDATA-CSV-024
 */
export function decodeCsv(contentBase64) {
  if (typeof contentBase64 !== 'string') return { problem: 'Choose a CSV file to import.' };
  let bytes = Buffer.from(contentBase64, 'base64');
  if (bytes.length > MAX_FILE_BYTES) return { problem: 'The file is larger than 700 KB. Split it into smaller files.' };
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) bytes = bytes.subarray(3);
  try {
    return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes), encoding: 'utf-8' };
  } catch {
    const text = decodeWindows1252(bytes);
    if (text === null) return { problem: 'The file could not be read as UTF-8 or Windows-1252 text. Save it as CSV UTF-8 and try again.' };
    return { text, encoding: 'windows-1252' };
  }
}

function isBlank(cells) {
  return cells.every((cell) => cell.trim() === '');
}

/**
 * Parses CSV text per RFC 4180.
 * @param {string} text
 * @returns {{ header: string[], rows: { line: number, cells: string[] }[], problems: string[] }}
 * @spec MDATA-CSV-003, MDATA-CSV-004, MDATA-CSV-009, MDATA-CSV-010, MDATA-CSV-011, MDATA-CSV-012, MDATA-CSV-013, MDATA-CSV-021
 */
export function parseCsv(text) {
  const records = [];
  let line = 1;
  let cells = [];
  let field = '';
  let recordLine = 1;
  let inQuotes = false;
  let quoteLine = 1;
  const endField = () => {
    cells.push(field);
    field = '';
  };
  const endRecord = () => {
    endField();
    if (!isBlank(cells)) records.push({ line: recordLine, cells });
    cells = [];
  };

  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += c;
        if (c === '\r' && text[i + 1] === '\n') {
          field += '\n';
          i += 1;
        }
        if (c === '\r' || c === '\n') line += 1;
      }
    } else if (c === '"' && field === '') {
      inQuotes = true;
      quoteLine = line;
    } else if (c === ',') {
      endField();
    } else if (c === '\r' || c === '\n') {
      if (c === '\r' && text[i + 1] === '\n') i += 1;
      endRecord();
      line += 1;
      recordLine = line;
    } else {
      field += c;
    }
  }
  if (inQuotes) return { header: [], rows: [], problems: [`The quoted value that begins on line ${quoteLine} is never closed.`] };
  endRecord();

  if (records.length === 0) return { header: [], rows: [], problems: ['The file is empty. Add a header row and at least one data row.'] };
  const [first, ...rows] = records;
  const problems = [];
  if (first.cells.length > MAX_COLUMNS) problems.push(`The file has more than ${MAX_COLUMNS} columns.`);
  if (rows.length > MAX_DATA_ROWS) problems.push('The file has more than 5,000 data rows. Split it into smaller files.');
  return { header: first.cells, rows, problems };
}
