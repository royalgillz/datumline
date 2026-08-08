// The label maps of the slice-11 report and export enums (sub-slice 11b,
// area B1, decision G280): src/ui/labels.js gains one frozen `*_LABELS` map
// per enum the report screens and the export dialog show, each keyed by its
// enum in the shared domain module, each on the UI-DS-LABEL-010 coverage
// list, plus REPORT_DEFINITION_ACTION_LABELS keyed by the report-definition
// lifecycle actions (SaveStatus reads it when `entityRef.collection` is
// `reportDefinitions`; that reading is checked in
// tests/unit/shell/routeFor-report-definition.test.js).
//
// Expected behavior comes from:
//   - docs/intent/workspace-ui/design-system/design-system-design.md,
//     Formatting and Labels (every map keyed by a domain enum; the coverage
//     test) and UI-DS-LABEL-001 and 010;
//   - docs/intent/reporting/reporting-design.md: Report definition record
//     (`status`, `audience`, `groupBy`, `chartType`, `period.kind`), API
//     Summary (the actions update, publish, archive, unarchive, delete and
//     restore), CSV Export (`identifiers` `masked` or `full`, RPT-EXPORT-006)
//     and the exclusion reasons the RPT specs name (`missing_encounter_date`,
//     `no_score`, `invalid_record`, `no_reason_code`, `not_available`,
//     `other_method`, `not_measured`, `rubric_not_in_both`);
//   - decisions G258 (the frozen enums in src/domain/schemas/reports.js) and
//     G280 in docs/research/slice11/decisions-11.md.
//
// Spec citations: UI-DS-LABEL-061 (the report and export enum maps) and
// UI-DS-LABEL-062 (REPORT_DEFINITION_ACTION_LABELS), with UI-DS-LABEL-010 (the
// coverage test). UI-DS-LABEL-001 is a G256 close-only citation.
//
// Not asserted, because no design fixes it: the label texts themselves.
//
// Vitest project 'ui'. Test data only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ACTION_LABELS,
  EXCLUDED_REASON_LABELS,
  EXPORT_IDENTIFIER_LABELS,
  EXPORT_KIND_LABELS,
  REPORT_AUDIENCE_LABELS,
  REPORT_CHART_TYPE_LABELS,
  REPORT_DEFINITION_ACTION_LABELS,
  REPORT_DEFINITION_STATUS_LABELS,
  REPORT_GROUP_BY_LABELS,
  REPORT_PERIOD_KIND_LABELS,
  label,
} from '@/ui/labels.js';
import {
  EXPORT_KINDS,
  REPORT_AUDIENCES,
  REPORT_CHART_TYPES,
  REPORT_DEFINITION_STATUSES,
  REPORT_GROUP_BYS,
  REPORT_PERIOD_KINDS,
} from '@/domain/schemas/reports.js';
import { EXCLUSION_DRILL_REASONS } from '@/domain/metrics.js';

const sorted = (list) => [...list].sort();

/** The report-definition lifecycle actions of RPT-API-009, in lifecycle-table order. */
const DEFINITION_ACTIONS = Object.freeze(['update', 'publish', 'archive', 'unarchive', 'delete', 'restore']);

/** The identifier modes of an export body (RPT-EXPORT-006). */
const IDENTIFIER_MODES = Object.freeze(['masked', 'full']);

/** Every `excluded.<reason>` the RPT specs name, the drill reasons of the shared module included. */
const EXCLUSION_REASONS = Object.freeze([
  ...new Set([
    'missing_encounter_date',
    'no_score',
    'invalid_record',
    'no_reason_code',
    'not_available',
    'other_method',
    'not_measured',
    'rubric_not_in_both',
    ...(EXCLUSION_DRILL_REASONS ?? []),
  ]),
]);

// [map name, map, the keys it is keyed by exactly]
const ENUM_MAPS = [
  ['REPORT_DEFINITION_STATUS_LABELS', () => REPORT_DEFINITION_STATUS_LABELS, () => REPORT_DEFINITION_STATUSES],
  ['REPORT_GROUP_BY_LABELS', () => REPORT_GROUP_BY_LABELS, () => REPORT_GROUP_BYS],
  ['REPORT_CHART_TYPE_LABELS', () => REPORT_CHART_TYPE_LABELS, () => REPORT_CHART_TYPES],
  ['REPORT_PERIOD_KIND_LABELS', () => REPORT_PERIOD_KIND_LABELS, () => REPORT_PERIOD_KINDS],
  ['REPORT_AUDIENCE_LABELS', () => REPORT_AUDIENCE_LABELS, () => REPORT_AUDIENCES],
  ['EXPORT_KIND_LABELS', () => EXPORT_KIND_LABELS, () => EXPORT_KINDS],
  ['EXPORT_IDENTIFIER_LABELS', () => EXPORT_IDENTIFIER_LABELS, () => IDENTIFIER_MODES],
];

// Every map on the coverage list, with the keys that must resolve.
const COVERED_MAPS = [
  ...ENUM_MAPS,
  ['EXCLUDED_REASON_LABELS', () => EXCLUDED_REASON_LABELS, () => EXCLUSION_REASONS],
  ['REPORT_DEFINITION_ACTION_LABELS', () => REPORT_DEFINITION_ACTION_LABELS, () => DEFINITION_ACTIONS],
];

let errorSpy;
beforeEach(() => {
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  errorSpy.mockRestore();
});

describe('the slice-11 enums in the shared domain module', () => {
  // @spec UI-DS-LABEL-010
  it('exports every report and export enum a label map is keyed by, frozen and non-empty', () => {
    for (const [name, list] of Object.entries({
      REPORT_DEFINITION_STATUSES,
      REPORT_AUDIENCES,
      REPORT_GROUP_BYS,
      REPORT_CHART_TYPES,
      REPORT_PERIOD_KINDS,
      EXPORT_KINDS,
    })) {
      expect(Array.isArray(list), name).toBe(true);
      expect(list.length, name).toBeGreaterThan(0);
      expect(Object.isFrozen(list), name).toBe(true);
      expect(new Set(list).size, `${name} has no duplicate key`).toBe(list.length);
    }
  });
});

describe('every slice-11 enum map is keyed by its enum', () => {
  // @spec UI-DS-LABEL-001, UI-DS-LABEL-061
  it.each(ENUM_MAPS)('%s holds exactly one frozen entry per key of its enum', (_name, getMap, getKeys) => {
    const map = getMap();
    expect(map).toBeTruthy();
    expect(Object.isFrozen(map)).toBe(true);
    expect(sorted(Object.keys(map))).toEqual(sorted(getKeys()));
  });

  // @spec UI-DS-LABEL-001, UI-DS-LABEL-061
  it('keys EXCLUDED_REASON_LABELS by every exclusion reason RPT reports, the drill reasons of the shared module included', () => {
    expect(EXCLUDED_REASON_LABELS).toBeTruthy();
    expect(Object.isFrozen(EXCLUDED_REASON_LABELS)).toBe(true);
    const missing = EXCLUSION_REASONS.filter((reason) => !Object.hasOwn(EXCLUDED_REASON_LABELS, reason));
    expect(missing).toEqual([]);
  });

  // @spec UI-DS-LABEL-001, UI-DS-LABEL-062
  it('keys REPORT_DEFINITION_ACTION_LABELS by the report-definition actions, apart from the flat ACTION_LABELS', () => {
    const map = REPORT_DEFINITION_ACTION_LABELS;
    expect(map).toBeTruthy();
    expect(Object.isFrozen(map)).toBe(true);
    for (const action of DEFINITION_ACTIONS) expect(Object.hasOwn(map, action), action).toBe(true);
    // The create of a new draft is the only other report-definition intent.
    for (const key of Object.keys(map)) expect([...DEFINITION_ACTIONS, 'create'], key).toContain(key);
    // A report-definition update is not the evaluation's "Save draft" (G280).
    expect(label(map, 'update')).not.toBe(label(ACTION_LABELS, 'update'));
  });
});

describe('enum coverage (UI-DS-LABEL-010 list)', () => {
  // @spec UI-DS-LABEL-010, UI-DS-LABEL-001, UI-DS-LABEL-061
  it.each(COVERED_MAPS)('every key behind %s resolves to a label, never a raw key, "Unknown" or a console.error', (_name, getMap, getKeys) => {
    const map = getMap();
    const keys = getKeys();
    expect(keys.length).toBeGreaterThan(0);
    const missing = keys.filter((key) => {
      const text = label(map, key, { role: 'administrator' });
      return typeof text !== 'string' || text.trim() === '' || text.startsWith('Unknown (') || text === key;
    });
    expect(missing).toEqual([]);
    for (const key of keys) expect(label(map, key), key).not.toMatch(/_/);
    expect(errorSpy).not.toHaveBeenCalled();
  });
});
