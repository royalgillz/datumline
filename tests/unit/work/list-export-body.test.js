// One source for the evaluation list filter and the export body (sub-slice
// 11b, area B3, decision G273): `listExportBody(state)` in src/work/listUrl.js
// builds the body of POST /api/exports/evaluations for "Export CSV" with no
// rows selected from the same decoded filter as `listRequestQuery(state)`,
// so the displayed list and the exported result set carry one filter
// (UI-WORK-FILTER-008, export half), and the export covers every page of the
// filtered set, never the shown page alone (UI-WORK-EXPORT-002, RPT-LIST-039).
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (Filter Chips and
// URL State: Model, URL grammar, MRN filter; Bulk Actions and Export),
// docs/intent/reporting/reporting-design.md (All Evaluations List: the
// EvaluationFilter codec is normative for list parameters and the export
// body; CSV Export, Export requests: `{ "kind": "filter", "filter": { list
// parameters as arrays }, "sort" }`) and decisions G268 and G273 in
// docs/research/slice11/decisions-11.md.
//
// Contract this file fixes where the designs leave the shape open (plan
// notes for 11b B3):
//   - `listExportBody(state)` takes the list state `useListUrlState` returns
//     (readListUrl's state plus the in-memory MRN filter) and returns
//     `{ kind: 'filter', filter, sort? }`: `filter` holds each list parameter
//     the codec encodes as an array of strings (comma lists split into their
//     values, a boolean or a date as a one-item array), never `sort`,
//     `cursor`, `limit`, `view`, `lanes` or `peek`; `sort` is the list's sort
//     key as the URL carries it, or absent (or null) with no sort.
//   - The MRN filter travels in the body only, as `q: [mrn]`; it never
//     reaches the URL query.
//   - Decoding `{ ...filter, sort }` with RPT's `decodeEvaluationFilter`
//     gives the same `EvaluationFilter` as decoding the list request query
//     without its paging parameters (the codec joins an array as a comma list).
//
// Vitest project 'ui' (jsdom). Test data only: every ID and MRN below is made up.
import { describe, expect, it } from 'vitest';

import { decodeEvaluationFilter } from '@/domain/evaluationFilter.js';
import { buildQuery } from '@/shell/routes.js';
import { listExportBody, listRequestQuery, listUrlQuery, readListUrl } from '@/work/listUrl.js';

const CN_ID = 'CN-01JA4M2Q7X9K3T5V8B0C6D1E2F';
const QAS_ID = 'USR-01JA4M2Q7X9K3T5V8B0C6D1E3G';
const OPS_ID = 'USR-01JA4M2Q7X9K3T5V8B0C6D1E4H';
const ENT_ID = 'ENT-01JA4M2Q7X9K3T5V8B0C6D1E5J';
const MRN = 'TEST900123';

/** Every filter parameter of RPT's codec except the URL `q`, each in its canonical text form. */
const FILTER_QUERY = Object.freeze({
  status: 'submitted,returned',
  programCode: 'HAVEN',
  careNavigatorId: CN_ID,
  qasUserId: QAS_ID,
  assignedQasUserId: QAS_ID,
  opsAssigneeUserId: OPS_ID,
  scoreClassification: 'high,critical,unclassified',
  effectiveSeverity: 'critical',
  closedFromIso: '2026-10-01T14:00:00.000Z',
  counted: 'true',
  redFlag: 'any',
  criticalFailure: 'CF-03',
  encounterTypeId: ENT_ID,
  encounterFromDate: '2026-09-01',
  encounterToDate: '2026-09-30',
  slaLiveState: 'on_track,due_soon,overdue,overdue_follow_up',
  includeDeleted: 'true',
  sort: '-updatedAtIso',
});

/** Paging and layout state: never part of the list's filter. */
const LAYOUT_QUERY = Object.freeze({ cursor: 'c-opaque-0001', limit: '50', view: 'table', lanes: 'program', peek: 'EV-1034' });
const LAYOUT_KEYS = Object.keys(LAYOUT_QUERY);

/** The list state with the MRN filter held in memory, as useListUrlState gives it. */
function withMrn(state, mrn = MRN) {
  return { ...state, filters: [...state.filters, { field: 'mrn', op: 'is', values: [mrn] }] };
}

/** The EvaluationFilter of a list request query, its paging parameters removed. */
function decodedListFilter(state) {
  const { cursor: _cursor, limit: _limit, ...query } = listRequestQuery(state);
  return decodeEvaluationFilter(query);
}

/** The EvaluationFilter of an export body: its filter arrays plus its sort. */
function decodedExportFilter(body) {
  return decodeEvaluationFilter({ ...body.filter, ...(body.sort ? { sort: body.sort } : {}) });
}

describe('listExportBody: the export of every matching row', () => {
  // @spec UI-WORK-EXPORT-002, RPT-LIST-039
  it('is a filter export of the list parameters as arrays of strings, with the sort beside the filter', () => {
    const body = listExportBody(readListUrl({ ...FILTER_QUERY, ...LAYOUT_QUERY }));
    expect(body.kind).toBe('filter');
    expect(body).not.toHaveProperty('ids');
    expect(body.sort).toBe('-updatedAtIso');
    expect(body.filter).not.toHaveProperty('sort');
    for (const [name, value] of Object.entries(body.filter)) {
      expect(Array.isArray(value), `${name} is an array`).toBe(true);
      expect(value.length, `${name} has values`).toBeGreaterThan(0);
      for (const item of value) expect(typeof item, `${name} holds strings`).toBe('string');
    }
    expect(body.filter.status).toEqual(['submitted', 'returned']);
    expect(body.filter.scoreClassification).toEqual(['high', 'critical', 'unclassified']);
    expect(body.filter.slaLiveState).toEqual(['on_track', 'due_soon', 'overdue', 'overdue_follow_up']);
    expect(body.filter.programCode).toEqual(['HAVEN']);
    expect(body.filter.counted).toEqual(['true']);
    expect(body.filter.redFlag).toEqual(['any']);
    expect(body.filter.encounterFromDate).toEqual(['2026-09-01']);
    expect(body.filter.encounterToDate).toEqual(['2026-09-30']);
  });

  // @spec UI-WORK-EXPORT-002, RPT-LIST-039
  it('carries no cursor, page size or layout state, so the export is the full filtered set across all pages', () => {
    const body = listExportBody(readListUrl({ ...FILTER_QUERY, ...LAYOUT_QUERY }));
    for (const key of LAYOUT_KEYS) {
      expect(body, key).not.toHaveProperty(key);
      expect(body.filter, key).not.toHaveProperty(key);
    }
    // The page the reader is on changes nothing in the export.
    const firstPage = listExportBody(readListUrl({ ...FILTER_QUERY }));
    const laterPage = listExportBody(readListUrl({ ...FILTER_QUERY, cursor: 'c-opaque-0009', limit: '100' }));
    expect(laterPage).toEqual(firstPage);
  });

  // @spec UI-WORK-EXPORT-002
  it('exports every evaluation in the reader scope when no filter and no sort is set', () => {
    const body = listExportBody(readListUrl({}));
    expect(body.kind).toBe('filter');
    expect(body.filter).toEqual({});
    expect(body.sort ?? null).toBeNull();
  });
});

describe('one filter for the displayed list and the exported result set', () => {
  // @spec UI-WORK-FILTER-008, UI-WORK-FILTER-013
  it('decodes to the same EvaluationFilter as the list request query, for every codec parameter', () => {
    const state = readListUrl({ ...FILTER_QUERY, ...LAYOUT_QUERY });
    const list = decodedListFilter(state);
    const exported = decodedExportFilter(listExportBody(state));
    expect(list.errors).toEqual({});
    expect(exported.errors).toEqual({});
    expect(exported.filter).toEqual(list.filter);
    // Every parameter of the query above is in the shared filter, none lost on either side.
    expect(Object.keys(exported.filter).sort()).toEqual(Object.keys(FILTER_QUERY).sort());
  });

  // @spec UI-WORK-FILTER-008
  it.each([
    ['a status filter', { status: 'submitted' }],
    ['an ascending sort alone', { sort: 'score' }],
    ['an open encounter range', { encounterFromDate: '2026-09-01' }],
    ['the deleted-only list', { includeDeleted: 'only' }],
    ['no red flag', { redFlag: 'none', counted: 'false' }],
    ['the URL search value', { q: 'EV-1034', programCode: 'HAVEN' }],
  ])('decodes to the same EvaluationFilter as the list request query for %s', (_, query) => {
    const state = readListUrl(query);
    expect(decodedExportFilter(listExportBody(state))).toEqual(decodedListFilter(state));
  });

  // @spec UI-WORK-FILTER-008
  it('drops a parameter the list drops as invalid, so neither side keeps it', () => {
    const state = readListUrl({ status: 'submitted,not_a_status', programCode: 'HAVEN' });
    const body = listExportBody(state);
    expect(state.invalidParams).toContain('status');
    expect(body.filter).not.toHaveProperty('status');
    expect(body.filter.programCode).toEqual(['HAVEN']);
    expect(decodedExportFilter(body)).toEqual(decodedListFilter(state));
  });

  // @spec UI-WORK-FILTER-008, UI-WORK-FILTER-013
  it('sends the in-memory MRN filter as q in the body, exactly as the list request sends it, and never in the URL', () => {
    const state = withMrn(readListUrl({ programCode: 'HAVEN', sort: '-score' }));
    const body = listExportBody(state);
    expect(body.filter.q).toEqual([MRN]);
    expect(listRequestQuery(state).q).toBe(MRN);
    expect(decodedExportFilter(body)).toEqual(decodedListFilter(state));
    // The URL of the list keeps no MRN; the export body is the only other place it travels.
    const url = buildQuery(listUrlQuery(state));
    expect(url).not.toContain(MRN);
    expect(url).not.toMatch(/(^|[?&])q=/);
  });
});
