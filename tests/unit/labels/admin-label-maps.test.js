// The master-data label maps of the slice-10 administration screens
// (sub-slice 10a, area A12; decision G226): RECORD_STATUS_LABELS keyed by
// MDATA's MASTER_STATUSES and MASTER_DATA_ENTITY_LABELS keyed by MDATA's
// master-data entity types, both in src/ui/labels.js, frozen, named in the
// map list label() reports unknown keys under, and on the enum-coverage list.
// The Inactive tag of MDATA-PLIFE-015 reads RECORD_STATUS_LABELS.inactive.
//
// Staged under tests/_pending/slice10/unit/labels/; the 10a pre-flight moves
// it to tests/unit/labels/. Imports use the `@` alias (src/), so the move
// changes nothing.
//
// Expected behavior comes from:
//   - decision G226 in docs/research/slice10/decisions-10.md (one `*_LABELS`
//     map per exported enum, every map in the coverage test);
//   - docs/intent/workspace-ui/design-system/design-system-specs.md
//     UI-DS-LABEL-001 and the Formatting and Labels section;
//   - docs/intent/master-data/master-data-design.md (statuses `active` and
//     `inactive`; the Inactive tag; the audit entity types program, rubric,
//     flag, care_navigator and snippet).
//
// Contract choices where no design fixes the detail yet (the design-system
// Labels table records them in the 10a pre-flight):
//   - the entity enum is MASTER_DATA_ENTITY_TYPES, exported from
//     src/domain/schemas/master-data.js beside MASTER_STATUSES, and holds at
//     least the five soft-deletable or lifecycle record kinds above;
//   - the status texts are "Active" and "Inactive" (the spelling MDATA and
//     MDATA-PLIFE-015 use).
//
// Vitest project 'ui'. Test data only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IMPORT_ROW_OUTCOME_LABELS, MASTER_DATA_ENTITY_LABELS, RECORD_STATUS_LABELS, SNIPPET_FIELD_KIND_LABELS, label } from '@/ui/labels.js';
import { IMPORT_ROW_OUTCOMES, MASTER_DATA_ENTITY_TYPES, MASTER_STATUSES, SNIPPET_FIELD_KINDS } from '@/domain/schemas/master-data.js';

const sorted = (list) => [...list].sort();

const MAPS = [
  ['RECORD_STATUS_LABELS', () => RECORD_STATUS_LABELS, () => MASTER_STATUSES],
  ['MASTER_DATA_ENTITY_LABELS', () => MASTER_DATA_ENTITY_LABELS, () => MASTER_DATA_ENTITY_TYPES],
  ['IMPORT_ROW_OUTCOME_LABELS', () => IMPORT_ROW_OUTCOME_LABELS, () => IMPORT_ROW_OUTCOMES],
  ['SNIPPET_FIELD_KIND_LABELS', () => SNIPPET_FIELD_KIND_LABELS, () => SNIPPET_FIELD_KINDS],
];

let errorSpy;
beforeEach(() => {
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  errorSpy.mockRestore();
});

describe('the master-data enums in the shared domain module', () => {
  // @spec UI-DS-LABEL-001, UI-DS-LABEL-052
  it('exports the master-data entity types as a frozen list holding the record kinds of the administration screens', () => {
    expect(Object.isFrozen(MASTER_DATA_ENTITY_TYPES)).toBe(true);
    expect(new Set(MASTER_DATA_ENTITY_TYPES).size).toBe(MASTER_DATA_ENTITY_TYPES.length);
    expect(MASTER_DATA_ENTITY_TYPES).toEqual(expect.arrayContaining(['program', 'rubric', 'flag', 'care_navigator', 'snippet']));
  });
});

describe('every master-data map is keyed by its domain enum', () => {
  // @spec UI-DS-LABEL-001, UI-DS-LABEL-051, UI-DS-LABEL-052, UI-DS-LABEL-053, UI-DS-LABEL-054
  it.each(MAPS)('%s holds exactly one entry per key of its src/domain enum and is frozen', (_name, getMap, getEnum) => {
    const map = getMap();
    const keys = getEnum();
    expect(map).toBeTruthy();
    expect(Object.isFrozen(map)).toBe(true);
    expect(sorted(Object.keys(map))).toEqual(sorted(keys));
  });

  // @spec UI-DS-LABEL-001, MDATA-PLIFE-015, UI-DS-LABEL-051
  it('labels the record statuses "Active" and "Inactive", the text of the Inactive tag', () => {
    expect(label(RECORD_STATUS_LABELS, 'active')).toBe('Active');
    expect(label(RECORD_STATUS_LABELS, 'inactive')).toBe('Inactive');
  });

  // @spec UI-DS-LABEL-053
  it('labels the import row outcomes Create, Merge, Unchanged and Skip', () => {
    expect(IMPORT_ROW_OUTCOMES.map((key) => label(IMPORT_ROW_OUTCOME_LABELS, key))).toEqual(['Create', 'Merge', 'Unchanged', 'Skip']);
  });

  // @spec UI-DS-LABEL-054
  it('labels the snippet field kinds by the evaluation field each snippet fills', () => {
    expect(SNIPPET_FIELD_KINDS.map((key) => label(SNIPPET_FIELD_KIND_LABELS, key))).toEqual(['Rubric comment', 'Flag comment', 'Return reason', 'Operations instructions', 'Coaching notes']);
  });

  // @spec UI-DS-LABEL-001, UI-DS-LABEL-051, UI-DS-LABEL-052, UI-DS-LABEL-053, UI-DS-LABEL-054
  it.each(MAPS)('%s is named in the report of an unknown key', (name, getMap) => {
    expect(label(getMap(), 'not_a_master_key')).toBe('Unknown (not_a_master_key)');
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(String(errorSpy.mock.calls[0][0])).toContain(name);
  });
});

describe('enum coverage', () => {
  // @spec UI-DS-LABEL-001, UI-DS-LABEL-051, UI-DS-LABEL-052, UI-DS-LABEL-053, UI-DS-LABEL-054
  it.each(MAPS)('every key of the enum behind %s resolves to a label without "Unknown" and without console.error', (_name, getMap, getEnum) => {
    const map = getMap();
    const keys = getEnum();
    expect(keys.length).toBeGreaterThan(0);
    const missing = keys.filter((key) => {
      const text = label(map, key);
      return typeof text !== 'string' || text.trim() === '' || text.startsWith('Unknown (');
    });
    expect(missing).toEqual([]);
    for (const key of keys) expect(label(map, key), key).not.toMatch(/_/);
    expect(errorSpy).not.toHaveBeenCalled();
  });
});
