// The evaluation list URL state (work-queues design, Filter Chips and URL
// State: Model, URL grammar, MRN filter; shell-and-navigation design, Router
// context and URL state).
//
//   readListUrl(query) -> { filters, sort, cursor, limit, view, lanes, peek, invalidParams }
//   listUrlQuery(state) -> the URL query (plain object of strings), never the MRN filter
//   listRequestQuery(state) -> the query of GET /api/evaluations (the MRN value as `q`)
//   pipelineViewFor(query, viewportWidth) -> 'board' | 'table'
//   useListUrlState() -> { state, requestQuery, update(patch), mrnDropped }
//
// RPT's EvaluationFilter codec is the only reader and writer of the filter
// parameters. A filter is `{ field, op, values }`: `field` is the URL
// parameter, except the two encounter bounds (one filter `encounterDate`,
// values [fromDate, toDate], either null) and the MRN filter (`mrn`), which
// lives in memory only and is never handed to the codec.
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

import { decodeEvaluationFilter, encodeEvaluationFilter } from '../domain/evaluationFilter.js';
import { useRouter } from '../shell/router.jsx';
import { buildQuery } from '../shell/routes.js';

const LAYOUT_KEYS = Object.freeze(['cursor', 'limit', 'view', 'lanes', 'peek']);
const BOOLEAN_FIELDS = new Set(['counted', 'includeDeleted']);
const FLAG_FIELDS = new Set(['redFlag', 'criticalFailure']);
const SCALAR_FIELDS = new Set(['closedFromIso', 'q']);
const ENCOUNTER_BOUNDS = ['encounterFromDate', 'encounterToDate'];
const TABLE_BELOW_PX = 768;

// One value per page load (the SearchPage rule): history state survives a
// reload, so a mark written by an earlier load tells this load it was reloaded.
const PAGE_LOAD = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : String(Math.random());
const MRN_MARK = 'groundlineMrnFilter';
const CURSOR_STACK = 'groundlineCursorStack';

export const MRN_NOTICE = 'The MRN filter is not kept after a reload';

function opFor(field) {
  if (field === 'encounterDate') return 'between';
  if (BOOLEAN_FIELDS.has(field) || SCALAR_FIELDS.has(field)) return 'is';
  return 'in';
}

/**
 * @param {Record<string, string>} query the router's location.query
 * @spec UI-WORK-FILTER-001, UI-WORK-FILTER-009, UI-WORK-FILTER-011, UI-WORK-URL-001, UI-WORK-URL-002, UI-WORK-URL-003, UI-WORK-URL-004, UI-WORK-URL-006, UI-WORK-URL-007, UI-WORK-URL-008, UI-WORK-URL-009, UI-WORK-URL-010, UI-WORK-URL-011, UI-WORK-URL-012, UI-WORK-URL-013, UI-WORK-URL-016, UI-WORK-URL-017
 */
export function readListUrl(query) {
  const filterQuery = {};
  const layout = { cursor: null, limit: null, view: null, lanes: null, peek: null };
  for (const [key, value] of Object.entries(query ?? {})) {
    if (LAYOUT_KEYS.includes(key)) layout[key] = value === '' ? null : String(value);
    else filterQuery[key] = value;
  }
  const { filter, errors } = decodeEvaluationFilter(filterQuery);
  const valid = (name) => Object.hasOwn(filter, name) && !Object.hasOwn(errors, name);

  const filters = [];
  for (const [field, value] of Object.entries(filter)) {
    if (!valid(field) || field === 'sort' || ENCOUNTER_BOUNDS.includes(field)) continue;
    const values = Array.isArray(value) ? [...value] : [String(value)];
    filters.push({ field, op: opFor(field), values });
  }
  const [from, to] = ENCOUNTER_BOUNDS.map((name) => (valid(name) ? filter[name] : null));
  if (from || to) filters.push({ field: 'encounterDate', op: 'between', values: [from, to] });

  return { filters, sort: valid('sort') ? filter.sort : null, ...layout, invalidParams: Object.keys(errors) };
}

/** The codec's filter object for the URL filters (never the MRN filter), plus the sort. */
function codecFilter(state) {
  const filter = {};
  for (const { field, values } of state.filters ?? []) {
    if (field === 'mrn' || !values?.length) continue;
    if (field === 'encounterDate') {
      ENCOUNTER_BOUNDS.forEach((name, i) => {
        if (values[i]) filter[name] = values[i];
      });
    } else if (BOOLEAN_FIELDS.has(field)) filter[field] = values[0] === 'true' || values[0] === true;
    else if (SCALAR_FIELDS.has(field)) filter[field] = values[0];
    else if (FLAG_FIELDS.has(field) && values.length === 1 && (values[0] === 'any' || values[0] === 'none')) filter[field] = values[0];
    else filter[field] = [...values];
  }
  if (state.sort) filter.sort = state.sort;
  return filter;
}

const mrnOf = (state) => (state.filters ?? []).find((f) => f.field === 'mrn')?.values?.[0] || null;

/**
 * @spec UI-WORK-FILTER-009, UI-WORK-FILTER-010, UI-WORK-MRN-001, UI-WORK-URL-012
 */
export function listUrlQuery(state) {
  const out = { ...encodeEvaluationFilter(codecFilter(state)) };
  for (const key of LAYOUT_KEYS) if (state[key] != null && state[key] !== '') out[key] = String(state[key]);
  return out;
}

/**
 * @spec UI-WORK-FILTER-008, UI-WORK-FILTER-011, UI-WORK-URL-005, UI-WORK-URL-014, UI-WORK-MRN-004
 */
export function listRequestQuery(state) {
  const out = { ...encodeEvaluationFilter(codecFilter(state)) };
  for (const key of ['cursor', 'limit']) if (state[key] != null && state[key] !== '') out[key] = String(state[key]);
  const mrn = mrnOf(state);
  if (mrn) out.q = mrn;
  return out;
}

/**
 * The body of POST /api/exports/evaluations for every row of the list: the
 * same codec filter as listRequestQuery, each value an array of strings, the
 * in-memory MRN as `q`, the sort beside the filter; no paging or layout state.
 * @spec UI-WORK-FILTER-008, UI-WORK-FILTER-013, UI-WORK-EXPORT-002, RPT-LIST-039
 */
export function listExportBody(state) {
  const { sort, ...codec } = codecFilter(state);
  const filter = {};
  for (const [name, value] of Object.entries(codec)) filter[name] = Array.isArray(value) ? value.map(String) : [String(value)];
  const mrn = mrnOf(state);
  if (mrn) filter.q = [mrn];
  return sort ? { kind: 'filter', filter, sort } : { kind: 'filter', filter };
}

/** @spec UI-WORK-URL-015 */
export function pipelineViewFor(query, viewportWidth) {
  if (query?.view === 'table' || query?.view === 'board') return query.view;
  return viewportWidth < TABLE_BELOW_PX ? 'table' : 'board';
}

// ---------------------------------------------------------------------------
// History state: the MRN mark and the cursor stack, each tagged with the page load.

function historyState() {
  const state = typeof window === 'undefined' ? null : window.history.state;
  return state && typeof state === 'object' ? state : {};
}

function writeHistoryKey(key, value) {
  const next = { ...historyState() };
  if (value === undefined) delete next[key];
  else next[key] = value;
  window.history.replaceState(next, '');
}

/** The earlier cursors of this history entry (null for the first page); empty after a reload. */
export function readCursorStack() {
  const held = historyState()[CURSOR_STACK];
  return held && held.load === PAGE_LOAD && Array.isArray(held.cursors) ? held.cursors : [];
}

/** @spec UI-WORK-TABLE-015, UI-WORK-TABLE-016 */
export function writeCursorStack(cursors) {
  writeHistoryKey(CURSOR_STACK, cursors.length > 0 ? { load: PAGE_LOAD, cursors } : undefined);
}

// ---------------------------------------------------------------------------
// The MRN filter: in memory per list path for this page load, shared by every
// reader of the same list (the page and its table).

const mrnByPath = new Map();
const mrnListeners = new Set();

function setMrn(path, value) {
  if (value) mrnByPath.set(path, value);
  else mrnByPath.delete(path);
  for (const listener of [...mrnListeners]) listener();
}

function subscribeMrn(listener) {
  mrnListeners.add(listener);
  return () => mrnListeners.delete(listener);
}

/**
 * The list URL state of the current route. `update(patch)` merges
 * `{ filters?, sort?, cursor?, limit?, view?, lanes?, peek? }` and replaces
 * the history entry; a filter, sort or page-size change returns to the first
 * page. `mrnDropped` is true when this page load found an MRN filter held
 * before a reload.
 * @spec UI-NAV-URL-001, UI-NAV-URL-004, UI-WORK-MRN-001, UI-WORK-MRN-004, UI-WORK-MRN-005, UI-WORK-TABLE-019, UI-NAV-URL-009
 */
export function useListUrlState() {
  const { location, navigate } = useRouter();
  const mrn = useSyncExternalStore(subscribeMrn, () => mrnByPath.get(location.path) ?? null);
  const [mrnDropped] = useState(() => {
    const mark = historyState()[MRN_MARK];
    return Boolean(mark) && mark.load !== PAGE_LOAD && !mrnByPath.has(location.path);
  });

  useEffect(() => {
    if (mrnDropped) writeHistoryKey(MRN_MARK, undefined);
  }, [mrnDropped]);

  const base = readListUrl(location.query);
  const state = mrn ? { ...base, filters: [...base.filters, { field: 'mrn', op: 'is', values: [mrn] }] } : base;

  const update = useCallback(
    (patch) => {
      const current = readListUrl(location.query);
      const next = { ...current, ...patch };
      const resetsPage = ['filters', 'sort', 'limit'].some((key) => Object.hasOwn(patch, key));
      if (resetsPage && !Object.hasOwn(patch, 'cursor')) {
        next.cursor = null;
        writeCursorStack([]);
      }
      if (Object.hasOwn(patch, 'filters')) {
        const value = mrnOf(next);
        setMrn(location.path, value);
        writeHistoryKey(MRN_MARK, value ? { load: PAGE_LOAD } : undefined);
      }
      navigate(`${location.path}${buildQuery(listUrlQuery(next))}`, { replace: true });
    },
    [location.path, location.query, navigate],
  );

  return { state, requestQuery: listRequestQuery(state), update, mrnDropped };
}
