// The one All Evaluations list pipeline (evaluation-workflow design, Code
// modules and Decisions row "One All Evaluations list pipeline"; reporting
// design, All Evaluations List and Filters, and Export): the filter,
// visibility, projection and sort steps that GET /api/evaluations pages and
// RPT's evaluations export reads through `eval.listEvaluations`, so filters
// apply identically to the viewed set and the export by construction.
//
// Visibility (IAM `scopeFilter` and `canSee`) comes before filters and
// counts; every content-derived match, sort key and cell reads the reader's
// projection; `slaLiveState` is matched at `ctx.now`. Query validation stays
// with the caller (the route's `parseQuery`, the export's body schema).
// Test data only: this module holds no record and no PHI.
import { EVALUATION_STATUSES } from '../../../src/domain/constants.js';
import { parseEvaluationNumber } from '../../../src/domain/ids.js';
import { normalizeMrn } from '../../../src/domain/masking.js';
import { attemptLiveState } from '../../../src/domain/sla.js';
import { countedVersion } from '../../../src/domain/workflow.js';

import { evaluationSummary } from './read.js';

/** The list's sort when the filter names none. */
export const DEFAULT_SORT = 'slaUrgency';

/** The `slaLiveState` key of a projection at `now`. */
function liveStateOf(p, now) {
  const open = (p.slaAttempts ?? []).filter((a) => a.closedAtIso === null);
  if (open.length === 0) return 'no_open_attempt';
  if (open.length > 1) return 'multiple_open_attempts';
  return attemptLiveState(open[0], now);
}

/** The encounter date key in the frozen evaluation timezone, or null without a valid encounter date-time. */
const encounterDateOf = (p) => (p.content?.encounterAtIso && p.content.encounterLocal ? p.content.encounterLocal.slice(0, 10) : null);

function flagMatches(p, kind, wanted) {
  if (!p.content) return false;
  const codes = Object.entries(p.content.flags ?? {})
    .filter(([, flag]) => flag?.kind === kind)
    .map(([code]) => code);
  if (wanted === 'any') return codes.length > 0;
  if (wanted === 'none') return codes.length === 0;
  return codes.some((code) => wanted.includes(code));
}

const inList = (wanted, value) => wanted === undefined || (value !== undefined && value !== null && wanted.includes(value));

/** Every filter except the encounter dates, on the reader's projection `p` of stored record `e`. */
// @spec RPT-LIST-008, RPT-LIST-009, RPT-LIST-010, RPT-LIST-011, RPT-LIST-012, RPT-LIST-013, RPT-LIST-014, RPT-LIST-015, RPT-LIST-016, RPT-LIST-017, RPT-LIST-018
// @spec RPT-LIST-021, RPT-LIST-022, RPT-LIST-024, RPT-LIST-030, RPT-LIST-042, RPT-LIST-043, EVAL-VIS-023, IAM-IFACE-008
function matches(f, p, now) {
  const c = p.content;
  if (!inList(f.status, p.status) || !inList(f.programCode, p.programCode)) return false;
  if (!inList(f.careNavigatorId, c?.careNavigatorId) || !inList(f.encounterTypeId, c?.encounterTypeId)) return false;
  if (!inList(f.qasUserId, p.qasUserId) || !inList(f.assignedQasUserId, p.assignedQasUserId)) return false;
  if (f.opsAssigneeUserId && !(p.opsAssigneeUserIds ?? []).some((id) => f.opsAssigneeUserId.includes(id))) return false;
  if (f.scoreClassification) {
    // `unclassified` matches a record without a score; a summary projection carries no score fields to match.
    if (!('scoreClassification' in p) || !f.scoreClassification.includes(p.scoreClassification ?? 'unclassified')) return false;
  }
  if (!inList(f.effectiveSeverity, p.effectiveSeverity)) return false;
  if (f.closedFromIso && !(p.status === 'closed' && p.closure?.atIso && Date.parse(p.closure.atIso) >= Date.parse(f.closedFromIso))) return false;
  if (f.counted !== undefined && (!('validation' in p) || (countedVersion(p) !== null) !== f.counted)) return false;
  if (f.redFlag && !flagMatches(p, 'red_flag', f.redFlag)) return false;
  if (f.criticalFailure && !flagMatches(p, 'critical_failure', f.criticalFailure)) return false;
  if (f.slaLiveState && !f.slaLiveState.includes(liveStateOf(p, now))) return false;
  if (f.q !== undefined) {
    const byMrn = typeof c?.mrn === 'string' && normalizeMrn(c.mrn) !== '' && normalizeMrn(c.mrn) === normalizeMrn(f.q);
    if (p.id !== f.q.trim() && !byMrn) return false;
  }
  return true;
}

function encounterInRange(f, date) {
  return (!f.encounterFromDate || date >= f.encounterFromDate) && (!f.encounterToDate || date <= f.encounterToDate);
}

/** The reader's projected `updatedAtIso` as a number, or null when the projection carries none. */
const updatedOf = (row) => (row.p.updatedAtIso ? Date.parse(row.p.updatedAtIso) : null);

/**
 * The comparator of a sort key on rows `{ p, e, n }`, every key read from the
 * reader's projection `p`; the evaluation number breaks every tie. A
 * descending sort reverses the whole order, tie-breakers included, except
 * that rows with no value for the key stay last in both directions.
 */
// @spec RPT-LIST-030, RPT-LIST-032, RPT-LIST-034, RPT-LIST-035, RPT-LIST-036, RPT-LIST-037, RPT-LIST-038, RPT-LIST-046
function comparator(key, descending) {
  const dir = descending ? -1 : 1;
  const byNumber = (a, b) => a.n - b.n;
  if (key === 'slaUrgency') {
    const urgency = (row) => {
      const open = (row.p.slaAttempts ?? []).filter((a) => a.closedAtIso === null);
      if (open.length > 0) return [0, Math.min(...open.map((a) => Date.parse(a.deadlineIso)))];
      return [row.p.status === 'closed' ? 2 : 1, 0];
    };
    // updatedAtIso descending, a row without it after every row with it.
    const byUpdatedDesc = (a, b) => {
      const [ua, ub] = [updatedOf(a), updatedOf(b)];
      if (ua === null || ub === null) return (ua === null) - (ub === null);
      return ub - ua;
    };
    return (a, b) => {
      const [ga, da] = urgency(a);
      const [gb, db] = urgency(b);
      return dir * (ga - gb || da - db || byUpdatedDesc(a, b) || b.n - a.n);
    };
  }
  const valueOf = {
    updatedAtIso: updatedOf,
    submittedAtIso: (row) => (row.p.submittedAtIso ? Date.parse(row.p.submittedAtIso) : null),
    encounterDate: (row) => encounterDateOf(row.p),
    score: (row) => (typeof row.p.score === 'number' ? row.p.score : null),
    status: (row) => EVALUATION_STATUSES.indexOf(row.p.status),
    evaluationNumber: (row) => row.n,
  }[key];
  return (a, b) => {
    const va = valueOf(a);
    const vb = valueOf(b);
    if (va === null || vb === null) return (va === null) - (vb === null) || dir * byNumber(a, b);
    return dir * ((va < vb ? -1 : va > vb ? 1 : 0) || byNumber(a, b));
  };
}

/**
 * The reader's EvaluationSummary rows of the full filtered set in sort order
 * (before paging), their count, and the list's `excluded` counts (`{}` when
 * nothing is excluded).
 * @param {object} view the committed snapshot (`list`, `get`)
 * @param {object} actor
 * @param {object} filter `decodeEvaluationFilter(query, { meUserId }).filter`
 * @param {{ view: object, now: string, iam: { canSee: Function, canPerform: Function, project: Function, directory: Function, scopeFilter: Function }, mdata?: object }} ctx
 * @returns {{ rows: object[], total: number, excluded: Record<string, number> }}
 */
// @spec RPT-LIST-025, RPT-LIST-020, RPT-LIST-023, EVAL-VIS-002, EVAL-VIS-023, EVAL-VIS-031, EVAL-DELETE-004, IAM-IFACE-008, IAM-APPLY-002
export function listEvaluationRows(view, actor, filter, ctx) {
  const f = filter;
  const { iam } = ctx;
  const scope = iam.scopeFilter(actor, 'evaluations') ?? {};
  const rows = [];
  let missingDate = 0;
  for (const e of view.list('evaluations', { ...scope, includeDeleted: true }) ?? []) {
    // `includeDeleted=only` keeps deleted drafts only; `true` mixes them in; otherwise none (EVAL-VIS-031).
    const wanted = e.deleted ? f.includeDeleted === true || f.includeDeleted === 'only' : f.includeDeleted !== 'only';
    if (!wanted || iam.canSee(actor, 'evaluations', e, view) !== true) continue;
    const p = iam.project('evaluations', e, actor, {});
    if (p == null || !matches(f, p, ctx.now)) continue;
    if (f.encounterFromDate || f.encounterToDate) {
      const date = encounterDateOf(p);
      if (date === null) {
        missingDate += 1;
        continue;
      }
      if (!encounterInRange(f, date)) continue;
    }
    rows.push({ e, p, n: parseEvaluationNumber(e.id) ?? 0 });
  }
  const sort = f.sort ?? DEFAULT_SORT;
  rows.sort(comparator(sort.replace(/^-/, ''), sort.startsWith('-')));
  return {
    rows: rows.map((row) => evaluationSummary(row.e, actor, ctx)),
    total: rows.length,
    excluded: missingDate > 0 ? { missing_encounter_date: missingDate } : {},
  };
}
