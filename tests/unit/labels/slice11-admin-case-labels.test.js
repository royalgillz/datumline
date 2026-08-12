// The job, import column and reader case-status labels (sub-slice 11b, area
// B9 DS half; design-system design, Labels table: `JOB_LABELS`,
// `IMPORT_COLUMN_LABELS` and "Case status for readers"; recurrence design,
// Reader explanations; slice-10 C3, W8 and G298 C5). The screens that show
// them (System health, the import preview, the case page) are checked by
// their own tests.
//
// No shared domain enum lists the job names or the import columns, so this
// test reads them from the server modules that declare them (every
// `platform.job` name and every import kind's `columns`) and fails when one
// has no label.
//
// Spec citations: UI-DS-LABEL-063 (JOB_LABELS), UI-DS-LABEL-064
// (IMPORT_COLUMN_LABELS) and UI-DS-LABEL-065 (the reader variants).
//
// Vitest project 'ui'. Test data only.
import { describe, expect, it } from 'vitest';

import { CASE_STATUS_EXPLANATIONS, IMPORT_COLUMN_LABELS, JOB_LABELS } from '@/ui/labels.js';
import { readRepoFile, stripComments } from '../helpers/formatting.js';

/** Every job name the server registers. */
function serverJobNames() {
  const names = new Set();
  const files = ['server/components/sla.js', 'server/components/notif.js', 'server/components/recur.js', 'server/jobs/platform-jobs.js', 'server/iam/prune.js'];
  for (const file of files) {
    const source = stripComments(readRepoFile(file));
    for (const m of source.matchAll(/name:\s*'([a-z]+\.[a-z-]+)'/g)) names.add(m[1]);
    for (const m of source.matchAll(/JOB_NAME\s*=\s*'([a-z]+\.[a-z-]+)'/g)) names.add(m[1]);
  }
  return [...names];
}

/** The CSV columns of each import kind, read from its `columns` list. */
function importColumns() {
  const kinds = {};
  const read = (file, pattern) => {
    const source = stripComments(readRepoFile(file));
    for (const block of source.matchAll(pattern)) {
      kinds[block[1]] = [...block[2].matchAll(/name:\s*'(\w+)'/g)].map((m) => m[1]);
    }
  };
  read('server/services/master-data/import-kinds.js', /name:\s*(CARE_NAVIGATORS|FLAGS),[\s\S]*?columns:\s*Object\.freeze\(\[([\s\S]*?)\]\)/g);
  const users = /columns:\s*Object\.freeze\(\[([\s\S]*?)\]\)/.exec(stripComments(readRepoFile('server/services/user-import.js')));
  return {
    careNavigators: kinds.CARE_NAVIGATORS,
    flags: kinds.FLAGS,
    users: [...(users?.[1] ?? '').matchAll(/name:\s*'(\w+)'/g)].map((m) => m[1]),
  };
}

describe('JOB_LABELS', () => {
  // @spec UI-DS-LABEL-063
  it('names every job the server registers, never by its identifier', () => {
    const names = serverJobNames();
    expect(names.length).toBeGreaterThanOrEqual(7);
    for (const name of names) {
      expect(Object.hasOwn(JOB_LABELS, name), name).toBe(true);
      expect(JOB_LABELS[name]).not.toBe(name);
      expect(JOB_LABELS[name]).not.toMatch(/[._]/);
    }
    expect(Object.isFrozen(JOB_LABELS)).toBe(true);
  });
});

describe('IMPORT_COLUMN_LABELS', () => {
  // @spec UI-DS-LABEL-064
  it('names every CSV column of every import kind, and the value fields the preview returns', () => {
    const kinds = importColumns();
    for (const [kind, columns] of Object.entries(kinds)) {
      expect(columns?.length, kind).toBeGreaterThan(0);
      const map = IMPORT_COLUMN_LABELS[kind];
      expect(map, kind).toBeTruthy();
      for (const column of [...columns, 'programCodes']) {
        expect(Object.hasOwn(map, column), `${kind}.${column}`).toBe(true);
        expect(map[column]).not.toBe(column);
      }
    }
    expect(IMPORT_COLUMN_LABELS.careNavigators.employeeId).toBe('Employee ID');
    expect(IMPORT_COLUMN_LABELS.flags.relatedRubricCode).toBe(IMPORT_COLUMN_LABELS.flags.relatedRubric);
  });
});

describe('reader variants of CASE_STATUS_EXPLANATIONS', () => {
  const ctx = (extra) => ({ tier: 'Documented coaching', date: 'Oct 9, 2026', routingTier: false, awaitingEvidence: false, role: 'program_director', ...extra });

  // @spec UI-DS-LABEL-065
  it('states who acts instead of giving an instruction', () => {
    const { open, action_logged: logged, routed } = CASE_STATUS_EXPLANATIONS;
    expect(open(ctx({ readerOnly: true }))).toBe('Waiting for a QA Lead to log the action taken.');
    expect(logged(ctx({ readerOnly: true, routingTier: true }))).toBe('Waiting for a QA Lead to route this case to Operations leadership.');
    expect(logged(ctx({ readerOnly: true, routingTier: false }))).toBe('Waiting for a QA Lead to resolve this case.');
    expect(routed(ctx({ readerOnly: true, awaitingEvidence: true, role: 'ops_lead' }))).toBe('Waiting for completion evidence from an Operational Lead.');
    for (const text of [open(ctx({ readerOnly: true })), logged(ctx({ readerOnly: true }))]) expect(text).not.toMatch(/^(Log|Route|Resolve)\b/);
  });

  // @spec UI-DS-LABEL-065
  it('keeps the instruction for a viewer with an allowed action, and the resting sentences for every viewer', () => {
    const { open, routed, resolved, adjusted_below_threshold: adjusted } = CASE_STATUS_EXPLANATIONS;
    expect(open(ctx())).toBe('Documented coaching is required. Log the action taken.');
    expect(routed(ctx({ awaitingEvidence: true, role: 'ops_lead' }))).toBe('Log completion evidence.');
    expect(resolved(ctx({ readerOnly: true }))).toBe(resolved(ctx()));
    expect(typeof adjusted).toBe('string');
  });
});
