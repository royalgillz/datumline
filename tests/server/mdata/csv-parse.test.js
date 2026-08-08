// @vitest-environment node
// Server tests for the decode and parse steps of MDATA's shared CSV import
// mechanism (sub-slice 10a, server/services/master-data/csv.js) and for
// MDATA's in-transaction resolveProgramTokens
// (server/services/master-data/queries.js).
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md:
//   - Shared CSV Import Mechanism, Decode and parse: the file is at most
//     700 KB, 5,000 data rows and 64 columns, and a larger file is rejected
//     whole with the limit named; a UTF-8 byte-order mark is stripped; bytes
//     are decoded as strict UTF-8 and, when that fails, as Windows-1252; a
//     character-level RFC 4180 parser (commas separate fields; a quoted field
//     may hold commas, CR, LF, CRLF and doubled quotes; records end at CRLF,
//     LF or a lone CR outside quotes); an unterminated quote rejects the file
//     with the line number where the field began; blank records are ignored;
//     each row keeps its source line number;
//   - Server-side functions for other components: resolveProgramTokens(tx,
//     raw) splits on `;` or `|`, trims each token, resolves each distinct
//     token once, matches case-insensitively first against program codes and
//     then against program names, and returns { resolved, unresolved: [{
//     token, reason }] } with reasons `unknown` and `inactive`.
// and docs/research/slice10/decisions-10.md, G241: decodeCsv(contentBase64)
// returns { text, encoding } or { problem }, and parseCsv(text) returns
// { header, rows, problems }.
//
// The shapes these tests pin beyond the design: `encoding` is the WHATWG
// label `utf-8` or `windows-1252`; a parsed row is { line, cells }; a
// problem is a message string or an object with `message`. Windows-1252
// leaves the bytes 0x81, 0x8D, 0x8F, 0x90 and 0x9D undefined, so a file
// holding one of them that is not valid UTF-8 is undecodable (MDATA-CSV-024).
// Header matching, cell trimming, padding, the extra-cells skip and the
// formula flag run with an import kind and are checked through the API in
// tests/api/master-data/import-mechanism.test.js.
//
// Test data only: every code and name below is fictional.

import { describe, expect, it } from 'vitest';

import { decodeCsv, parseCsv } from '../../../server/services/master-data/csv.js';
import { resolveProgramTokens } from '../../../server/services/master-data/queries.js';

import { csvBase64 } from '../../helpers/server/import-fixtures.js';
import { buildProgramRecord, masterDataDocument, openMasterDataRepo, runRead } from '../../helpers/server/mdata-record-builders.js';

function b64(bytes) {
  return Buffer.from(bytes).toString('base64');
}

function messageOf(problem) {
  return typeof problem === 'string' ? problem : (problem?.message ?? '');
}

function problemText(problems) {
  return (problems ?? []).map(messageOf).join(' | ');
}

/** A CSV text with a header of `columns` columns and `rows` data rows. */
function sheet(columns, rows) {
  const header = Array.from({ length: columns }, (_, i) => `c${i + 1}`).join(',');
  const row = Array.from({ length: columns }, (_, i) => `v${i + 1}`).join(',');
  return [header, ...Array.from({ length: rows }, () => row)].join('\n');
}

describe('decodeCsv: limits and encodings', () => {
  // @spec MDATA-CSV-002
  it('accepts a 700,000-byte file and rejects a file above 700 KB with the limit named', () => {
    const line = 'code,name\n';
    const fill = (size) => line + 'x'.repeat(size - line.length);

    const atLimit = decodeCsv(b64(Buffer.from(fill(700_000))));
    expect(atLimit.problem).toBeUndefined();
    expect(atLimit.text).toHaveLength(700_000);

    const over = decodeCsv(b64(Buffer.from(fill(700 * 1024 + 1))));
    expect(over.text).toBeUndefined();
    expect(messageOf(over.problem)).toMatch(/700\s?KB/i);
  });

  // @spec MDATA-CSV-005
  it('strips a UTF-8 byte-order mark before parsing', () => {
    const result = decodeCsv(csvBase64('code,name\r\nT1,Tag one', { bom: true }));
    expect(result.encoding).toBe('utf-8');
    expect(result.text).toBe('code,name\r\nT1,Tag one');
    expect(parseCsv(result.text).header[0]).toBe('code');
  });

  // @spec MDATA-CSV-006
  it('decodes valid UTF-8 as UTF-8, multi-byte characters included', () => {
    const result = decodeCsv(csvBase64('code,name\nT1,Café € 中'));
    expect(result).toEqual({ text: 'code,name\nT1,Café € 中', encoding: 'utf-8' });
  });

  // @spec MDATA-CSV-006, MDATA-CSV-007
  it('decodes bytes that are not strict UTF-8 as Windows-1252, never with replacement characters', () => {
    // 0xE9 alone is not UTF-8; in Windows-1252 it is e-acute and 0x80 is the euro sign (not a Latin-1 control).
    const result = decodeCsv(b64([...Buffer.from('code,name\nT1,Caf'), 0xe9, 0x20, 0x80]));
    expect(result.encoding).toBe('windows-1252');
    expect(result.text).toBe('code,name\nT1,Café €');
    expect(result.text).not.toContain('�');

    // A truncated two-byte sequence (C3 then an ASCII byte) is invalid UTF-8 too.
    const truncated = decodeCsv(b64([...Buffer.from('code,name\nT1,'), 0xc3, 0x28]));
    expect(truncated.encoding).toBe('windows-1252');
    expect(truncated.text).toBe('code,name\nT1,Ã(');
  });

  // @spec MDATA-CSV-024
  it('returns a problem for bytes that are neither strict UTF-8 nor Windows-1252', () => {
    const result = decodeCsv(b64([...Buffer.from('code,name\nT1,Bad '), 0x81]));
    expect(result.text).toBeUndefined();
    expect(messageOf(result.problem).length).toBeGreaterThan(0);
  });
});

describe('parseCsv: row and column limits', () => {
  // @spec MDATA-CSV-003
  it('accepts 5,000 data rows and rejects 5,001 with the limit named', () => {
    expect(parseCsv(sheet(2, 5000)).problems).toEqual([]);
    expect(parseCsv(sheet(2, 5000)).rows).toHaveLength(5000);
    const over = parseCsv(sheet(2, 5001));
    expect(problemText(over.problems)).toMatch(/5,?000/);
  });

  // @spec MDATA-CSV-004
  it('accepts 64 columns and rejects 65 with the limit named', () => {
    expect(parseCsv(sheet(64, 1)).problems).toEqual([]);
    const over = parseCsv(sheet(65, 1));
    expect(problemText(over.problems)).toMatch(/\b64\b/);
  });
});

describe('parseCsv: RFC 4180', () => {
  // @spec MDATA-CSV-009
  it('separates fields by commas and keeps the cells of each record in order', () => {
    const result = parseCsv('code,name,note\nT1,Tag one,first\nT2,Tag two,second');
    expect(result.problems).toEqual([]);
    expect(result.header).toEqual(['code', 'name', 'note']);
    expect(result.rows.map((r) => r.cells)).toEqual([
      ['T1', 'Tag one', 'first'],
      ['T2', 'Tag two', 'second'],
    ]);
  });

  // @spec MDATA-CSV-010
  it('keeps commas, CR, LF, CRLF and doubled quotes inside a quoted field as content', () => {
    const text = 'code,note\nT1,"a, b"\nT2,"one\rtwo"\nT3,"one\ntwo"\nT4,"one\r\ntwo"\nT5,"say ""hi"""';
    const result = parseCsv(text);
    expect(result.problems).toEqual([]);
    expect(result.rows.map((r) => r.cells)).toEqual([
      ['T1', 'a, b'],
      ['T2', 'one\rtwo'],
      ['T3', 'one\ntwo'],
      ['T4', 'one\r\ntwo'],
      ['T5', 'say "hi"'],
    ]);
  });

  // @spec MDATA-CSV-011
  it('ends a record at CRLF, LF or a lone CR outside quotes', () => {
    const result = parseCsv('code,name\r\nT1,One\nT2,Two\rT3,Three');
    expect(result.problems).toEqual([]);
    expect(result.rows.map((r) => r.cells)).toEqual([
      ['T1', 'One'],
      ['T2', 'Two'],
      ['T3', 'Three'],
    ]);
  });

  // @spec MDATA-CSV-012
  it('reports an unterminated quoted field with the line number where the field began', () => {
    const result = parseCsv('code,name\nT1,ok\nT2,"open\nstill open\nT3,last');
    expect(problemText(result.problems)).toMatch(/line 3\b/i);
  });

  // @spec MDATA-CSV-013
  it('ignores blank records', () => {
    const result = parseCsv('code,name\n\nT1,One\r\n\r\n\rT2,Two\n\n');
    expect(result.problems).toEqual([]);
    expect(result.rows.map((r) => r.cells)).toEqual([
      ['T1', 'One'],
      ['T2', 'Two'],
    ]);
  });

  // @spec MDATA-CSV-021, MDATA-CSV-011, MDATA-CSV-013
  it('keeps the source line number of each row across blank lines, multi-line fields and every line ending', () => {
    // Line 1 header; 2 blank; 3 and 4 hold T1's quoted field; 5 T2 (CRLF before it); 6 T3 after a lone CR.
    const result = parseCsv('code,note\n\nT1,"two\nlines"\r\nT2,x\rT3,y');
    expect(result.problems).toEqual([]);
    expect(result.rows.map((r) => [r.line, r.cells[0]])).toEqual([
      [3, 'T1'],
      [5, 'T2'],
      [6, 'T3'],
    ]);
  });
});

describe('resolveProgramTokens', () => {
  // Programs: ALPHA (named "Beta", Active), BETA (named "Gamma", Active),
  // HAVEN (named "Haven", Active), DORMANT (named "Dormant Program", Inactive).
  function programsRepo() {
    const document = masterDataDocument({
      programs: [
        buildProgramRecord('ALPHA', { name: 'Beta', status: 'active' }),
        buildProgramRecord('BETA', { name: 'Gamma', status: 'active' }),
        buildProgramRecord('HAVEN', { name: 'Haven', status: 'active' }),
        buildProgramRecord('DORMANT', { name: 'Dormant Program', status: 'inactive' }),
      ],
    });
    return openMasterDataRepo(document);
  }

  async function resolve(raw) {
    const repo = await programsRepo();
    const { value, commit } = await runRead(repo, (tx) => resolveProgramTokens(tx, raw));
    expect(commit).toBeNull();
    return value;
  }

  // @spec MDATA-FN-006
  it('splits on ; and |, trims each token and resolves a repeated token once', async () => {
    const result = await resolve('  HAVEN ;BETA|  HAVEN  | NOPE;NOPE ');
    expect([...result.resolved].sort()).toEqual(['BETA', 'HAVEN']);
    expect(result.unresolved).toEqual([{ token: 'NOPE', reason: 'unknown' }]);
  });

  // @spec MDATA-FN-007
  it('matches case-insensitively, codes first and names second', async () => {
    expect((await resolve('haven')).resolved).toEqual(['HAVEN']);
    expect((await resolve('gAMMA')).resolved).toEqual(['BETA']);
    // "beta" is the code BETA and the name of ALPHA: the code wins.
    const both = await resolve('beta');
    expect(both.resolved).toEqual(['BETA']);
    expect(both.unresolved).toEqual([]);
  });

  // @spec MDATA-FN-008
  it('returns { resolved, unresolved } with reason unknown for no match and inactive for an Inactive program', async () => {
    const result = await resolve('HAVEN;Nowhere|dormant program;DORMANT');
    expect(Object.keys(result).sort()).toEqual(['resolved', 'unresolved']);
    expect(result.resolved).toEqual(['HAVEN']);
    expect(result.unresolved).toEqual(
      expect.arrayContaining([
        { token: 'Nowhere', reason: 'unknown' },
        { token: 'dormant program', reason: 'inactive' },
        { token: 'DORMANT', reason: 'inactive' },
      ]),
    );
    expect(result.unresolved).toHaveLength(3);
  });
});
