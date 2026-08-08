// programLabel(code, programs) in src/ui/format.js (build slice 11,
// sub-slice 11b, area B9; decision G289 in
// docs/research/slice11/decisions-11.md; slice-4 finding C13, slice-5 C22):
// one helper turns a program code into the name a person reads, the
// bootstrap program's `name`, with the code as the fallback for a program
// the bootstrap lacks. Names show wherever a person reads a program (list
// cells, cards, My Work rows, headers, filter chips, report group labels,
// drill rows, export metadata); the code stays only in URLs, filter
// parameters, the CSV code column and the user menu's program line.
//
// Spec citations: UI-DS-FMT-033 (programLabel) and UI-WORK-TABLE-044 (the
// work-queue display files read a program through it). MDATA-READ-028 and
// UI-WORK-TABLE-006 are not cited: the screens are checked by their own tests.
//
// DOM contract these tests read beside the design text (G289):
//   - `programs` is the bootstrap's `programs` list (`{ id, code, name, ... }`,
//     master-data design); a program matches by `code`, else by `id`;
//   - an unknown code, a missing or empty `programs`, or a program with no
//     name returns the code unchanged;
//   - a null or undefined code returns "Not recorded" (NOT_RECORDED, the
//     UI-DS empty-value word), never "null" or an em dash.
//
// The source check at the end is a guard, not the screen test: it reads the
// work-queue display files and fails while one still renders a bare
// `programCode` as cell, card or row text. Painted screens are checked in
// the 11b before and after screenshots (pre-flight list).
//
// Vitest project 'ui'. Test data only: every program is fictional.
import { describe, expect, it } from 'vitest';

import { NOT_RECORDED, programLabel } from '@/ui/format.js';
import { readRepoFile, stripComments } from '../helpers/formatting.js';

const PROGRAMS = Object.freeze([
  Object.freeze({ id: 'HAVEN', code: 'HAVEN', name: 'Haven', status: 'active', timezone: 'America/New_York' }),
  Object.freeze({ id: 'NORTH', code: 'NORTH', name: 'Northside Outreach', status: 'inactive', timezone: 'America/Chicago' }),
]);

describe('programLabel', () => {
  // @spec UI-DS-FMT-033
  it('returns the bootstrap program name for a known code', () => {
    expect(programLabel('HAVEN', PROGRAMS)).toBe('Haven');
    expect(programLabel('NORTH', PROGRAMS)).toBe('Northside Outreach');
  });

  // @spec UI-DS-FMT-033
  it('names an inactive program by its name too: the list still reads a person-facing name', () => {
    expect(programLabel('NORTH', PROGRAMS)).not.toBe('NORTH');
  });

  // @spec UI-DS-FMT-033
  it('matches a program by id when the bootstrap entry carries no code', () => {
    expect(programLabel('SOUTH', [{ id: 'SOUTH', name: 'Southgate Care' }])).toBe('Southgate Care');
  });

  // @spec UI-DS-FMT-033
  it('falls back to the code for a program the bootstrap lacks, and for no programs at all', () => {
    expect(programLabel('EAST', PROGRAMS)).toBe('EAST');
    expect(programLabel('HAVEN', [])).toBe('HAVEN');
    expect(programLabel('HAVEN', undefined)).toBe('HAVEN');
    expect(programLabel('HAVEN', null)).toBe('HAVEN');
  });

  // @spec UI-DS-FMT-033
  it('falls back to the code when the matching program has no name', () => {
    expect(programLabel('WEST', [{ id: 'WEST', code: 'WEST', name: '' }])).toBe('WEST');
    expect(programLabel('WEST', [{ id: 'WEST', code: 'WEST' }])).toBe('WEST');
  });

  // @spec UI-DS-FMT-033
  it('reads "Not recorded" for a missing code, never a raw null or an em dash', () => {
    for (const code of [null, undefined, '']) {
      const text = programLabel(code, PROGRAMS);
      expect(text).toBe(NOT_RECORDED);
      expect(text).not.toContain(String.fromCharCode(0x2014));
    }
  });

  // @spec UI-DS-FMT-033
  it('never changes the programs list it reads', () => {
    const programs = PROGRAMS.map((p) => ({ ...p }));
    const before = JSON.stringify(programs);
    programLabel('HAVEN', programs);
    programLabel('EAST', programs);
    expect(JSON.stringify(programs)).toBe(before);
  });
});

describe('the work-queue display files read a program through programLabel', () => {
  // Files whose list cells, cards and My Work rows showed the code (slice-4 C13).
  const DISPLAY_FILES = ['src/work/EvaluationTable.jsx', 'src/work/MyWork.jsx', 'src/work/PipelineBoard.jsx'];
  // A bare code rendered as JSX text: `{row.programCode}`, but not the template `${card.programCode}`.
  const BARE_CODE_TEXT = /(?<!\$)\{\s*[\w?.]+\.programCode\s*\}/;
  // A code joined into a visible line: `[careNavigatorName, context.programCode].filter(Boolean).join(...)`.
  const JOINED_CODE = /\[[^\]]*\b[\w?.]+\.programCode\s*\]\s*\.filter\(Boolean\)\s*\.join/;

  // @spec UI-WORK-TABLE-044, UI-DS-FMT-033
  it('imports programLabel from src/ui/format.js and renders no bare programCode as text', () => {
    for (const file of DISPLAY_FILES) {
      const source = stripComments(readRepoFile(file));
      expect(source, `${file} imports programLabel`).toMatch(/import\s*\{[^}]*\bprogramLabel\b[^}]*\}\s*from\s*['"][./]+ui\/format\.js['"]/);
      expect(source, `${file} renders a bare program code`).not.toMatch(BARE_CODE_TEXT);
      expect(source, `${file} joins a program code into a visible line`).not.toMatch(JOINED_CODE);
    }
  });
});
