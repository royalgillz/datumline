// The evaluation list URL state (work-queues design, Filter Chips and URL
// State: Model, URL grammar, MRN filter; shell-and-navigation design, Router
// context and URL state). Module: src/work/listUrl.js (sub-slice 3d, area D5).
//
// Contract the tests fix where the designs leave the shape open:
//   - `readListUrl(query)` takes the router's `location.query` (a plain object
//     of strings) and returns `{ filters, sort, cursor, limit, view, lanes,
//     peek, invalidParams }`: `filters` is a list of `{ field, op, values }`
//     (UI-WORK-FILTER-001), `invalidParams` the names of the URL parameters
//     that failed to parse, in any order. It decodes the filter parameters
//     (every parameter except `cursor`, `limit`, `view`, `lanes` and `peek`)
//     with RPT's `decodeEvaluationFilter` only.
//   - A filter's `field` is its URL parameter name (`status`, `programCode`,
//     ...), except the two encounter bounds, which form one filter with field
//     `encounterDate` and values `[fromDate, toDate]` (one chip, "Encounter
//     date Sep 1 to Sep 30, 2026"), and the in-memory MRN filter, whose field
//     is `mrn` with values `[typedValue]`.
//   - `listUrlQuery(state)` returns the URL's query as a plain object of
//     strings (what `buildQuery` serializes): the filters through
//     `encodeEvaluationFilter`, plus `sort`, `cursor`, `limit`, `view`,
//     `lanes` and `peek` when set; never the MRN filter.
//   - `listRequestQuery(state)` returns the query of `GET /api/evaluations`:
//     the valid filters, `sort`, `cursor` and `limit`; never `view`, `lanes`
//     or `peek`; the MRN filter value travels as `q` (RPT: `q` matches an
//     exact evaluation ID or an exact normalized MRN).
//   - `pipelineViewFor(query, viewportWidth)` returns 'board' or 'table'.
//   - `useListUrlState()` (inside the router) returns `{ state, requestQuery,
//     update(patch) }`: `state` as readListUrl gives it plus the MRN filter
//     held in memory, `requestQuery` as listRequestQuery gives it, and
//     `update` merges `{ filters?, sort?, cursor?, limit?, view?, lanes?,
//     peek? }` into the state and writes the URL.
//
// Test data only: every ID and MRN below is made up.
//
// Vitest project 'ui' (jsdom). Staged under tests/_pending/unit/work/; the 3d
// pre-flight moves it to tests/unit/work/ (imports are relative to that
// location). Plain .js, so React elements are built with createElement.
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/react';

import { HashRouterProvider } from '@/shell/router.jsx';
import { buildQuery, parseLocation } from '@/shell/routes.js';
import { decodeEvaluationFilter, encodeEvaluationFilter } from '@/domain/evaluationFilter.js';
import { listRequestQuery, listUrlQuery, pipelineViewFor, readListUrl, useListUrlState } from '@/work/listUrl.js';
import { setInitialHash } from '../helpers/routing.jsx';

// Pass-through spies: the codec runs unchanged, and the tests see each call.
vi.mock('@/domain/evaluationFilter.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    encodeEvaluationFilter: vi.fn(actual.encodeEvaluationFilter),
    decodeEvaluationFilter: vi.fn(actual.decodeEvaluationFilter),
  };
});

const CN_ID = 'CN-01JA4M2Q7X9K3T5V8B0C6D1E2F';
const QAS_ID = 'USR-01JA4M2Q7X9K3T5V8B0C6D1E3G';
const OPS_ID = 'USR-01JA4M2Q7X9K3T5V8B0C6D1E4H';
const ENT_ID = 'ENT-01JA4M2Q7X9K3T5V8B0C6D1E5J';
const MRN = 'TEST900123';

/** Every filter parameter of RPT's codec, each in its canonical text form. */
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
  q: 'EV-1034',
  includeDeleted: 'true',
  sort: '-updatedAtIso',
});

/** Paging and layout state, which the codec never sees. */
const LAYOUT_QUERY = Object.freeze({
  cursor: 'c-opaque-0001',
  limit: '50',
  view: 'table',
  lanes: 'program',
  peek: 'EV-1034',
});

const LAYOUT_KEYS = Object.keys(LAYOUT_QUERY);

function paramsOf(encoded) {
  return Object.fromEntries(new URLSearchParams(encoded));
}

/** A plain object of strings, whatever form the module returns. */
function plain(query) {
  return Object.fromEntries(Object.entries(query ?? {}).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => [k, String(v)]));
}

function filterOf(state, field) {
  return state.filters.find((f) => f.field === field);
}

function storageDump() {
  const parts = [];
  for (const store of [window.localStorage, window.sessionStorage]) {
    for (let i = 0; i < store.length; i += 1) {
      const key = store.key(i);
      parts.push(key, store.getItem(key));
    }
  }
  return parts.join('\n');
}

beforeEach(() => {
  vi.mocked(encodeEvaluationFilter).mockClear();
  vi.mocked(decodeEvaluationFilter).mockClear();
});

describe('readListUrl: the filter model', () => {
  // @spec UI-WORK-FILTER-001
  it('models every filter as { field, op, values } with one filter per field', () => {
    const state = readListUrl({ ...FILTER_QUERY });
    expect(state.invalidParams).toEqual([]);
    expect(state.filters.length).toBeGreaterThan(0);
    for (const filter of state.filters) {
      expect(Object.keys(filter).sort()).toEqual(['field', 'op', 'values']);
      expect(typeof filter.field).toBe('string');
      expect(typeof filter.op).toBe('string');
      expect(Array.isArray(filter.values)).toBe(true);
    }
    const fields = state.filters.map((f) => f.field);
    expect(new Set(fields).size).toBe(fields.length);
  });

  // @spec UI-WORK-FILTER-001, UI-WORK-URL-001, UI-WORK-URL-013
  it('reads status keys from a comma-separated status parameter', () => {
    const state = readListUrl({ status: 'submitted,returned' });
    expect([...filterOf(state, 'status').values].sort()).toEqual(['returned', 'submitted']);
  });

  // @spec UI-WORK-URL-002, UI-WORK-URL-003
  it('reads program codes and person IDs from programCode, careNavigatorId, qasUserId and opsAssigneeUserId', () => {
    const state = readListUrl({ programCode: 'HAVEN', careNavigatorId: CN_ID, qasUserId: QAS_ID, opsAssigneeUserId: OPS_ID });
    expect(state.invalidParams).toEqual([]);
    expect(filterOf(state, 'programCode').values).toEqual(['HAVEN']);
    expect(filterOf(state, 'careNavigatorId').values).toEqual([CN_ID]);
    expect(filterOf(state, 'qasUserId').values).toEqual([QAS_ID]);
    expect(filterOf(state, 'opsAssigneeUserId').values).toEqual([OPS_ID]);
  });

  // @spec UI-WORK-URL-008
  it('reads both encounter bounds as one encounterDate filter, either bound optional', () => {
    expect(filterOf(readListUrl({ encounterFromDate: '2026-09-01', encounterToDate: '2026-09-30' }), 'encounterDate').values).toEqual([
      '2026-09-01',
      '2026-09-30',
    ]);
    const fromOnly = readListUrl({ encounterFromDate: '2026-09-01' });
    expect(fromOnly.invalidParams).toEqual([]);
    expect(plain(listUrlQuery(fromOnly))).toEqual({ encounterFromDate: '2026-09-01' });
    const toOnly = readListUrl({ encounterToDate: '2026-09-30' });
    expect(toOnly.invalidParams).toEqual([]);
    expect(plain(listUrlQuery(toOnly))).toEqual({ encounterToDate: '2026-09-30' });
  });
});

describe('the URL grammar round trip', () => {
  // @spec UI-WORK-FILTER-010, UI-WORK-URL-001, UI-WORK-URL-002, UI-WORK-URL-003, UI-WORK-URL-006, UI-WORK-URL-007, UI-WORK-URL-008, UI-WORK-URL-009, UI-WORK-URL-010, UI-WORK-URL-011, UI-WORK-URL-012, UI-WORK-URL-016, UI-WORK-URL-017
  it('reads a URL setting every parameter and writes it back exactly', () => {
    const query = { ...FILTER_QUERY, ...LAYOUT_QUERY };
    const state = readListUrl(query);
    expect(state.invalidParams).toEqual([]);
    expect(plain(listUrlQuery(state))).toEqual(query);
  });

  // @spec UI-WORK-FILTER-010
  it('writes the same URL again after a second read of its own output', () => {
    const once = plain(listUrlQuery(readListUrl({ ...FILTER_QUERY, ...LAYOUT_QUERY })));
    const twice = plain(listUrlQuery(readListUrl(once)));
    expect(twice).toEqual(once);
    expect(buildQuery(twice)).toBe(buildQuery(once));
  });

  // @spec UI-WORK-FILTER-010
  it('writes nothing for parameters the URL does not set', () => {
    expect(plain(listUrlQuery(readListUrl({})))).toEqual({});
    expect(plain(listUrlQuery(readListUrl({ programCode: 'HAVEN' })))).toEqual({ programCode: 'HAVEN' });
  });

  // @spec UI-WORK-URL-011
  it('carries an ascending or a descending sort as given', () => {
    expect(readListUrl({ sort: '-updatedAtIso' }).sort).toBe('-updatedAtIso');
    expect(plain(listUrlQuery(readListUrl({ sort: 'encounterDate' })))).toEqual({ sort: 'encounterDate' });
    expect(plain(listUrlQuery(readListUrl({ sort: '-score' })))).toEqual({ sort: '-score' });
  });

  // @spec UI-WORK-URL-012
  it('carries cursor, limit and view on a list, and lanes and peek on the pipeline', () => {
    const state = readListUrl({ ...LAYOUT_QUERY });
    expect(state).toMatchObject({ cursor: 'c-opaque-0001', limit: '50', view: 'table', lanes: 'program', peek: 'EV-1034' });
    expect(state.invalidParams).toEqual([]);
    expect(state.filters).toEqual([]);
    expect(plain(listUrlQuery(state))).toEqual({ ...LAYOUT_QUERY });
  });

  // @spec UI-WORK-URL-013
  it('writes several values of one parameter separated by commas', () => {
    const state = readListUrl({});
    const query = plain(
      listUrlQuery({
        ...state,
        filters: [
          { field: 'status', op: 'in', values: ['submitted', 'returned'] },
          { field: 'scoreClassification', op: 'in', values: ['high', 'critical'] },
        ],
      }),
    );
    expect(query.status.split(',').sort()).toEqual(['returned', 'submitted']);
    expect(query.scoreClassification.split(',').sort()).toEqual(['critical', 'high']);
    const parsed = parseLocation(`#/evaluations${buildQuery(query)}`).query;
    expect(parsed.status.split(',').sort()).toEqual(['returned', 'submitted']);
  });

  // @spec UI-WORK-URL-004
  it('accepts me for qasUserId and opsAssigneeUserId and keeps it', () => {
    const state = readListUrl({ qasUserId: 'me', opsAssigneeUserId: 'me' });
    expect(state.invalidParams).toEqual([]);
    expect(filterOf(state, 'qasUserId').values).toEqual(['me']);
    expect(filterOf(state, 'opsAssigneeUserId').values).toEqual(['me']);
    expect(plain(listUrlQuery(state))).toEqual({ qasUserId: 'me', opsAssigneeUserId: 'me' });
  });
});

describe('the codec is the only reader and writer of the filter parameters', () => {
  // @spec UI-WORK-FILTER-009
  it('decodes the filter parameters with decodeEvaluationFilter, without the paging and layout parameters', () => {
    readListUrl({ ...FILTER_QUERY, ...LAYOUT_QUERY });
    expect(decodeEvaluationFilter).toHaveBeenCalled();
    const firstArg = plain(vi.mocked(decodeEvaluationFilter).mock.calls[0][0]);
    expect(firstArg).toEqual({ ...FILTER_QUERY });
    for (const key of LAYOUT_KEYS) expect(firstArg).not.toHaveProperty(key);
  });

  // @spec UI-WORK-FILTER-009
  it('writes the filter parameters exactly as encodeEvaluationFilter writes them', () => {
    const state = readListUrl({ ...FILTER_QUERY, ...LAYOUT_QUERY });
    vi.mocked(encodeEvaluationFilter).mockClear();
    const written = plain(listUrlQuery(state));
    expect(encodeEvaluationFilter).toHaveBeenCalled();
    const fromCodec = paramsOf(vi.mocked(encodeEvaluationFilter).mock.results.at(-1).value);
    const filterPart = Object.fromEntries(Object.entries(written).filter(([key]) => !LAYOUT_KEYS.includes(key)));
    expect(filterPart).toEqual(fromCodec);
    // and that is the codec's own round trip of the URL's filter parameters
    const { filter } = vi.mocked(decodeEvaluationFilter).getMockImplementation()({ ...FILTER_QUERY });
    expect(fromCodec).toEqual(paramsOf(vi.mocked(encodeEvaluationFilter).getMockImplementation()(filter)));
  });

  // @spec UI-WORK-FILTER-009, UI-WORK-MRN-001
  it('never hands the MRN filter to the codec', () => {
    const state = readListUrl({ programCode: 'HAVEN' });
    vi.mocked(encodeEvaluationFilter).mockClear();
    listUrlQuery({ ...state, filters: [...state.filters, { field: 'mrn', op: 'is', values: [MRN] }] });
    for (const [arg] of vi.mocked(encodeEvaluationFilter).mock.calls) {
      expect(JSON.stringify(arg)).not.toContain(MRN);
    }
  });
});

describe('invalid parameters', () => {
  // @spec UI-WORK-FILTER-011, UI-WORK-FILTER-012
  it('names an unknown status and drops it from the request, keeping the valid filters', () => {
    const state = readListUrl({ status: 'archived', programCode: 'HAVEN' });
    expect(state.invalidParams).toEqual(['status']);
    expect(filterOf(state, 'status')).toBeUndefined();
    const request = plain(listRequestQuery(state));
    expect(request).not.toHaveProperty('status');
    expect(request.programCode).toBe('HAVEN');
  });

  // @spec UI-WORK-FILTER-011, UI-WORK-FILTER-012
  it('names a start date after the end date on encounterToDate and sends the start date alone', () => {
    const state = readListUrl({ encounterFromDate: '2026-10-02', encounterToDate: '2026-10-01', programCode: 'HAVEN' });
    expect(state.invalidParams).toEqual(['encounterToDate']);
    const request = plain(listRequestQuery(state));
    expect(request).not.toHaveProperty('encounterToDate');
    expect(request.encounterFromDate).toBe('2026-10-02');
    expect(request.programCode).toBe('HAVEN');
  });

  // @spec UI-WORK-FILTER-011, UI-WORK-FILTER-012
  it('names every failing parameter, not only the first', () => {
    const state = readListUrl({ status: 'archived', scoreClassification: 'excellent', slaLiveState: 'late', redFlag: 'RF-01' });
    expect([...state.invalidParams].sort()).toEqual(['scoreClassification', 'slaLiveState', 'status']);
    expect(Object.keys(plain(listRequestQuery(state)))).toEqual(['redFlag']);
  });
});

describe('listRequestQuery: the list request', () => {
  // @spec UI-WORK-FILTER-008, UI-WORK-URL-014
  it('sends every valid filter as the codec encodes it, together in one request, with sort, cursor and limit', () => {
    const state = readListUrl({ ...FILTER_QUERY, ...LAYOUT_QUERY });
    const request = plain(listRequestQuery(state));
    const { filter } = vi.mocked(decodeEvaluationFilter).getMockImplementation()({ ...FILTER_QUERY });
    const encoded = paramsOf(vi.mocked(encodeEvaluationFilter).getMockImplementation()(filter));
    expect(request).toEqual({ ...encoded, cursor: 'c-opaque-0001', limit: '50' });
    for (const key of ['view', 'lanes', 'peek']) expect(request).not.toHaveProperty(key);
  });

  // @spec UI-WORK-URL-005
  it('sends opsAssigneeUserId unchanged, leaving its ever-assigned matching to the server', () => {
    expect(plain(listRequestQuery(readListUrl({ opsAssigneeUserId: OPS_ID })))).toEqual({ opsAssigneeUserId: OPS_ID });
  });

  // @spec UI-WORK-MRN-004
  it('sends the MRN filter value as q in the list request', () => {
    const state = readListUrl({ programCode: 'HAVEN' });
    const request = plain(listRequestQuery({ ...state, filters: [...state.filters, { field: 'mrn', op: 'is', values: [MRN] }] }));
    expect(request.q).toBe(MRN);
    expect(request.programCode).toBe('HAVEN');
  });

  // @spec UI-WORK-MRN-001
  it('never writes the MRN filter value to the URL query', () => {
    const state = readListUrl({ programCode: 'HAVEN', sort: '-updatedAtIso' });
    const written = plain(listUrlQuery({ ...state, filters: [...state.filters, { field: 'mrn', op: 'is', values: [MRN] }] }));
    expect(written).toEqual({ programCode: 'HAVEN', sort: '-updatedAtIso' });
    expect(buildQuery(written)).not.toContain(MRN);
  });
});

describe('pipelineViewFor', () => {
  // @spec UI-WORK-URL-015
  it('opens the board when the pipeline URL has no view and the viewport is 768 px or wider', () => {
    expect(pipelineViewFor({}, 768)).toBe('board');
    expect(pipelineViewFor({}, 1280)).toBe('board');
    expect(pipelineViewFor({ status: 'submitted' }, 1024)).toBe('board');
  });

  // @spec UI-WORK-URL-015
  it('selects the table view for view=table at any width', () => {
    expect(pipelineViewFor({ view: 'table' }, 1280)).toBe('table');
    expect(pipelineViewFor({ view: 'table' }, 768)).toBe('table');
  });
});

describe('useListUrlState: URL state on a list route', () => {
  let list;

  function Probe() {
    list = useListUrlState();
    return null;
  }

  function renderList(hash) {
    setInitialHash(hash);
    return render(createElement(HashRouterProvider, null, createElement(Probe)));
  }

  function currentQuery() {
    return parseLocation(window.location.hash).query;
  }

  beforeEach(() => {
    list = undefined;
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  afterEach(() => {
    setInitialHash('#/work');
  });

  // @spec UI-NAV-URL-001
  it('reads the list state from the hash query parameters', () => {
    renderList('#/evaluations?programCode=HAVEN&sort=-updatedAtIso&cursor=c-1&limit=50&view=table');
    expect(filterOf(list.state, 'programCode').values).toEqual(['HAVEN']);
    expect(list.state).toMatchObject({ sort: '-updatedAtIso', cursor: 'c-1', limit: '50', view: 'table' });
  });

  // @spec UI-NAV-URL-001, UI-NAV-URL-004
  it('writes a filter change to the hash, replacing the current history entry', async () => {
    renderList('#/evaluations?programCode=HAVEN');
    const length = window.history.length;
    await act(async () => {
      list.update({ filters: [...list.state.filters, { field: 'status', op: 'in', values: ['submitted', 'returned'] }] });
    });
    const query = currentQuery();
    expect(query.programCode).toBe('HAVEN');
    expect(query.status.split(',').sort()).toEqual(['returned', 'submitted']);
    expect(window.history.length).toBe(length);
    expect(filterOf(list.state, 'status').values.slice().sort()).toEqual(['returned', 'submitted']);
  });

  // @spec UI-NAV-URL-001, UI-NAV-URL-004
  it('writes a sort change and a cursor change to the hash, replacing the current history entry', async () => {
    renderList('#/evaluations?programCode=HAVEN');
    const length = window.history.length;
    await act(async () => {
      list.update({ sort: '-updatedAtIso' });
    });
    expect(currentQuery().sort).toBe('-updatedAtIso');
    await act(async () => {
      list.update({ cursor: 'c-next-0002' });
    });
    expect(currentQuery().cursor).toBe('c-next-0002');
    expect(currentQuery().programCode).toBe('HAVEN');
    expect(window.history.length).toBe(length);
  });

  // @spec UI-NAV-URL-001
  it('writes the view mode and the open side panel to the hash', async () => {
    renderList('#/pipeline');
    await act(async () => {
      list.update({ view: 'table' });
    });
    expect(currentQuery().view).toBe('table');
    await act(async () => {
      list.update({ peek: 'EV-1034' });
    });
    expect(currentQuery()).toMatchObject({ view: 'table', peek: 'EV-1034' });
  });

  // @spec UI-WORK-MRN-001, UI-WORK-MRN-004, UI-NAV-URL-001, UI-NAV-URL-009
  it('holds the MRN filter in memory: never in the hash, history state or storage, and sends it in the request', async () => {
    renderList('#/evaluations?programCode=HAVEN');
    await act(async () => {
      list.update({ filters: [...list.state.filters, { field: 'mrn', op: 'is', values: [MRN] }] });
    });
    expect(window.location.href).not.toContain(MRN);
    expect(JSON.stringify(window.history.state ?? null)).not.toContain(MRN);
    expect(storageDump()).not.toContain(MRN);
    expect(filterOf(list.state, 'mrn').values).toEqual([MRN]);
    expect(plain(list.requestQuery).q).toBe(MRN);
    expect(currentQuery().programCode).toBe('HAVEN');

    // A later URL change keeps the MRN filter in memory and out of the URL.
    await act(async () => {
      list.update({ sort: '-updatedAtIso' });
    });
    expect(window.location.href).not.toContain(MRN);
    expect(JSON.stringify(window.history.state ?? null)).not.toContain(MRN);
    expect(filterOf(list.state, 'mrn').values).toEqual([MRN]);
  });

  // @spec UI-WORK-MRN-005, UI-WORK-MRN-004
  it('starts without the MRN filter after a reload and reports that it was dropped', async () => {
    renderList('#/evaluations?programCode=HAVEN');
    expect(list.mrnDropped).toBe(false);
    await act(async () => {
      list.update({ filters: [...list.state.filters, { field: 'mrn', op: 'is', values: [MRN] }] });
    });
    expect(filterOf(list.state, 'mrn').values).toEqual([MRN]);

    // A reload: a fresh page load of every module, with the history entry (its state included) kept.
    const hash = window.location.hash;
    const heldState = window.history.state;
    list = undefined;
    document.body.innerHTML = '';
    vi.resetModules();
    const router = await import('@/shell/router.jsx');
    const fresh = await import('@/work/listUrl.js');
    window.history.replaceState(heldState, '', `${window.location.pathname}${window.location.search}${hash}`);
    let reloaded;
    function ReloadProbe() {
      reloaded = fresh.useListUrlState();
      return null;
    }
    render(createElement(router.HashRouterProvider, null, createElement(ReloadProbe)));
    expect(reloaded.mrnDropped).toBe(true);
    expect(filterOf(reloaded.state, 'mrn')).toBeUndefined();
    expect(plain(reloaded.requestQuery)).toEqual({ programCode: 'HAVEN' });
    expect(window.location.href).not.toContain(MRN);
  });

  // @spec UI-WORK-FILTER-011, UI-WORK-FILTER-012
  it('reports an invalid URL parameter and leaves it out of the request', () => {
    renderList('#/evaluations?status=archived&programCode=HAVEN');
    expect(list.state.invalidParams).toEqual(['status']);
    const request = plain(list.requestQuery);
    expect(request).not.toHaveProperty('status');
    expect(request.programCode).toBe('HAVEN');
  });
});
