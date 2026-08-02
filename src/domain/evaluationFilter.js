// RPT's EvaluationFilter codec in the shared domain module (reporting design:
// All Evaluations List and Filters, Query and Columns and sorting; Code
// modules; decision G22). EVAL's list route (server/routes/evaluations.js)
// decodes its query with it, and the client encodes URLs and export bodies
// with it; src/domain/metrics.js re-exports all three names.
//
// - `EVALUATION_SORT_KEYS`: the list sort keys, frozen.
// - `decodeEvaluationFilter(query, { meUserId })`: a plain object of strings
//   (paging parameters `cursor`, `limit` and `ids` already removed) to
//   `{ filter, errors }`; `errors` is keyed by the bare parameter name. The
//   user filters accept `me`, kept as written unless `meUserId` (the
//   caller, given by the server) replaces it.
// - `encodeEvaluationFilter(filter)`: the parameters the filter sets as a
//   plain object of strings, values comma-separated in the order decoded.
//
// `filter` holds one key per parameter set: lists as string arrays,
// `counted` as a boolean, `includeDeleted` as a boolean or 'only', `redFlag` and
// `criticalFailure` as 'any', 'none' or a code array, the instants, dates,
// `q` and `sort` as text. Nothing outside this module and the list route
// reads that shape.
//
// Pure module: no clock, no I/O. Test data only.
import { CLASSIFICATION_KEYS, EVALUATION_STATUSES } from './constants.js';
import { parseIso, toIso } from './dates.js';
import { isPrefixedId, isProgramCode } from './ids.js';

/** The list sort keys; `sort` takes one with an optional leading `-`. */
// @spec RPT-LIST-034, EVAL-ACTIVE-011
export const EVALUATION_SORT_KEYS = Object.freeze(['slaUrgency', 'updatedAtIso', 'submittedAtIso', 'encounterDate', 'score', 'status', 'evaluationNumber']);

const LIVE_STATE_KEYS = Object.freeze(['on_track', 'due_soon', 'overdue', 'overdue_follow_up', 'no_open_attempt', 'multiple_open_attempts']);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const FLAG_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

const oneOf = (keys) => ({ test: (v) => keys.includes(v), hint: `Use one or more of: ${keys.join(', ')}.` });
const ids = (prefix) => ({ test: (v) => isPrefixedId(v, prefix), hint: `Use one or more ${prefix} IDs.` });
const userIds = { test: (v) => v === 'me' || isPrefixedId(v, 'USR'), hint: 'Use one or more USR IDs or me.' };
const USER_FILTERS = Object.freeze(['qasUserId', 'assignedQasUserId', 'opsAssigneeUserId']);
const isDate = (v) => DATE_RE.test(v) && parseIso(`${v}T00:00:00Z`) !== null;

/** Comma-list parameters and the check each value must pass. */
const LISTS = Object.freeze({
  status: oneOf(EVALUATION_STATUSES),
  programCode: { test: isProgramCode, hint: 'Use one or more program codes.' },
  careNavigatorId: ids('CN'),
  qasUserId: userIds,
  assignedQasUserId: userIds,
  opsAssigneeUserId: userIds,
  scoreClassification: oneOf([...CLASSIFICATION_KEYS, 'unclassified']),
  effectiveSeverity: oneOf(CLASSIFICATION_KEYS),
  encounterTypeId: ids('ENT'),
  slaLiveState: oneOf(LIVE_STATE_KEYS),
});
const BOOLEANS = Object.freeze(['counted']);
const FLAG_PARAMS = Object.freeze(['redFlag', 'criticalFailure']);
const DATES = Object.freeze(['encounterFromDate', 'encounterToDate']);

/**
 * @param {Record<string, string>} query
 * @param {{ meUserId?: string }} [caller] the caller's user ID, which replaces `me`
 * @returns {{ filter: object, errors: Record<string, string> }}
 */
// @spec RPT-LIST-007, RPT-LIST-008, RPT-LIST-015, RPT-LIST-016, RPT-LIST-017, RPT-LIST-019, RPT-LIST-021, RPT-LIST-022, RPT-LIST-023
// @spec RPT-LIST-026, RPT-LIST-027, RPT-LIST-028, RPT-LIST-034, RPT-LIST-042, RPT-LIST-043, RPT-LIST-047, EVAL-ACTIVE-011, RPT-LIST-049
export function decodeEvaluationFilter(query, { meUserId } = {}) {
  const filter = {};
  const errors = {};
  for (const [name, raw] of Object.entries(query ?? {})) {
    const value = raw === undefined || raw === null ? '' : String(raw);
    if (Object.hasOwn(LISTS, name)) {
      const values = value.split(',').map((v) => v.trim());
      if (value === '' || values.some((v) => !LISTS[name].test(v))) errors[name] = LISTS[name].hint;
      else filter[name] = meUserId && USER_FILTERS.includes(name) ? values.map((v) => (v === 'me' ? meUserId : v)) : values;
    } else if (BOOLEANS.includes(name)) {
      if (value === 'true' || value === 'false') filter[name] = value === 'true';
      else errors[name] = 'Use true or false.';
    } else if (name === 'includeDeleted') {
      // `only` lists deleted drafts alone (Recently deleted, RPT-LIST-049).
      if (value === 'true' || value === 'false') filter[name] = value === 'true';
      else if (value === 'only') filter[name] = 'only';
      else errors[name] = 'Use true, false or only.';
    } else if (FLAG_PARAMS.includes(name)) {
      const values = value.split(',').map((v) => v.trim());
      if (value === 'any' || value === 'none') filter[name] = value;
      else if (value !== '' && values.every((v) => FLAG_CODE_RE.test(v) && v !== 'any' && v !== 'none')) filter[name] = values;
      else errors[name] = 'Use any, none or one or more flag codes.';
    } else if (DATES.includes(name)) {
      if (value === '') continue;
      if (isDate(value)) filter[name] = value;
      else errors[name] = 'Use a date as YYYY-MM-DD.';
    } else if (name === 'closedFromIso') {
      const ms = parseIso(value);
      if (ms === null) errors[name] = 'Use an ISO 8601 UTC date and time ending in Z.';
      else filter[name] = toIso(ms);
    } else if (name === 'q') {
      if (value !== '') filter.q = value;
    } else if (name === 'sort') {
      if (EVALUATION_SORT_KEYS.includes(value.replace(/^-/, ''))) filter.sort = value;
      else errors[name] = `Sort by one of: ${EVALUATION_SORT_KEYS.join(', ')}, with an optional leading - for descending.`;
    } else {
      errors[name] = 'This list does not accept this parameter.';
    }
  }
  if (filter.encounterFromDate && filter.encounterToDate && filter.encounterFromDate > filter.encounterToDate && !errors.encounterToDate) {
    errors.encounterToDate = 'Choose an end date on or after the start date.';
  }
  return { filter, errors };
}

/**
 * @param {object} filter a filter `decodeEvaluationFilter` returned
 * @returns {Record<string, string>}
 */
// @spec RPT-LIST-007, RPT-LIST-049
export function encodeEvaluationFilter(filter) {
  const out = {};
  for (const [name, value] of Object.entries(filter ?? {})) {
    if (value === undefined || value === null) continue;
    out[name] = Array.isArray(value) ? value.join(',') : String(value);
  }
  return out;
}
