// The reporting drill-down query (reporting design: Drill-down and
// Reproducibility, Drill rows; API Summary, Query contracts):
// `POST /api/reports/queries/drilldown`. The body is the decoded drill
// target plus DATA's `cursor` and `limit`. The rows are recomputed with the
// same pure function at the figure's `asOfIso` and paged in DATA's list
// envelope; `meta` adds `asOfIso` (the figure's), `nextChangeAtIso` (null),
// `total`, `nextCursor` and `changedSinceFigure`. A report cell's target
// names its definition and published version instead of a filter (G259): the
// rows come from that version's content through `runReport`'s own request.
// `drillAllRows(ctx, request)` gives every row of one part, unpaged, to the
// drill export. The query writes nothing.
// Test data only: this module holds no record and no PHI.
import { createHash } from 'node:crypto';

import { computeMetrics, drillFingerprint, drillReportCell, drillRows, EXCLUSION_DRILL_REASONS, METRICS, programsInView } from '../../../src/domain/metrics.js';
import { caseLabelFor } from '../../../src/domain/metrics/rows.js';
import { drilldownQueryRequest } from '../../../src/domain/schemas/reports.js';
import { AppError } from '../../http/errors.js';

import { myPerformanceShows } from './insights.js';
import { checkBody, filterFields, forbidden, mayRequest, minuteOf, paramFields, personFields } from './metrics.js';
import { resolveRunVersion } from './run.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_LIMIT = 50;
// DATA's cursor prefix (server/app.js), so a client pages every list alike.
const CURSOR_PREFIX = 'c1.';

const isRealDate = (key) => /^\d{4}-\d{2}-\d{2}$/.test(key) && new Date(`${key}T00:00:00Z`).toISOString().slice(0, 10) === key;
const isRealMonth = (key) => /^\d{4}-(0[1-9]|1[0-2])$/.test(key);

/** The catalog checks of a drill-down body, the QAS guard of the agreement figures included. */
// @spec RPT-DRILL-023, RPT-AGREE-010
function catalogFields(input) {
  const fields = { ...filterFields(input?.filter), ...personFields([input?.key], { filter: input?.filter }) };
  if (typeof input?.key !== 'string' || input.key === '') return fields;
  if (!Object.hasOwn(METRICS, input.key)) return { ...fields, key: 'Use a metric key of the catalog.' };
  const params = input.params;
  if (params === undefined || (params !== null && typeof params === 'object' && !Array.isArray(params))) Object.assign(fields, paramFields(input.key, params, 'params'));
  return fields;
}

/** `asOfIso` must lie between 24 hours before the server's current minute and that minute. */
// @spec RPT-DRILL-006
function asOfFields(asOfIso, nowIso) {
  const current = Date.parse(minuteOf(nowIso));
  const asOf = Date.parse(asOfIso);
  if (asOf > current || asOf < current - DAY_MS) {
    return { asOfIso: 'The figure is too old or not yet due; refresh the figure and drill down again.' };
  }
  return {};
}

/** A hash binding a cursor to the drill request (every input but the paging). */
function requestHash(target) {
  return createHash('sha256').update(JSON.stringify(target)).digest('base64url').slice(0, 16);
}

function encodeCursor(offset, storeEpoch, hash) {
  return CURSOR_PREFIX + Buffer.from(JSON.stringify({ o: offset, e: storeEpoch, h: hash }), 'utf8').toString('base64url');
}

/** The offset of a cursor this server issued for the same request and store epoch, else null. */
function decodeCursor(text, storeEpoch, hash) {
  if (typeof text !== 'string' || !text.startsWith(CURSOR_PREFIX)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(text.slice(CURSOR_PREFIX.length), 'base64url').toString('utf8'));
    if (parsed && Number.isSafeInteger(parsed.o) && parsed.o >= 0 && parsed.e === storeEpoch && parsed.h === hash) return parsed.o;
  } catch {
    // Not a cursor this server issued.
  }
  return null;
}

/**
 * Each attempt and measured attempt row of a page with `evaluationVisible`:
 * whether the reader may open its evaluation under EVAL's read visibility (a
 * soft-deleted draft: its assigned QAS and Administrators only). A row whose
 * evaluation the reader cannot see keeps the attempt fields only and leaves
 * out the evaluation's `version`. The fingerprint is taken before, over the
 * whole rows.
 * @spec RPT-DRILL-017, RPT-DRILL-020, RPT-DRILL-021, RPT-EFFORT-007
 */
function withEvaluationVisibility(rows, shared, actor) {
  const isAttempt = (row) => row.rowType === 'attempt' || row.rowType === 'measured_attempt';
  if (!rows.some(isAttempt)) return rows;
  const byId = new Map((shared.evaluations ?? []).map((evaluation) => [evaluation.id, evaluation]));
  return rows.map((row) => {
    if (!isAttempt(row)) return row;
    const evaluation = byId.get(row.evaluationId);
    if (evaluation && shared.canSee(actor, 'evaluations', evaluation)) return { ...row, evaluationVisible: true };
    const { version: _evaluationVersion, ...attemptFields } = row;
    return { ...attemptFields, evaluationVisible: false };
  });
}

/** Each case row of a page with `label`, the case display label for the reader; the fingerprint is taken before. */
// @spec RPT-DRILL-037
function withCaseLabels(rows, shared, actor) {
  return rows.map((row) => (row.rowType === 'case' ? { ...row, label: caseLabelFor(row, shared, actor) } : row));
}

const invalid = (fields) => new AppError({ code: 'VALIDATION_FAILED', status: 422, message: 'Some values need attention.', fields });

/** The checked drill-down body: the strict schema, the catalog checks and the `asOfIso` window. */
function checkedDrillBody(input, nowIso) {
  return checkBody(drilldownQueryRequest, input, (raw) => ({
    ...catalogFields(raw),
    ...(typeof raw?.asOfIso === 'string' && !Number.isNaN(Date.parse(raw.asOfIso)) ? asOfFields(raw.asOfIso, nowIso) : {}),
  }));
}

/**
 * Who may drill the body's figure, and the drill target without paging: a
 * report cell needs `reports.read` and the published version the run query
 * would resolve for the caller (RPT-DRILL-038), and names one of its metrics.
 * @returns {{ target: object, fp: string, figureEpoch: string, report: object | null }}
 */
// @spec RPT-DRILL-038, RPT-LIFE-012
function prepareDrill(ctx, body) {
  const { actor } = ctx;
  let report = null;
  if (body.definitionId !== undefined) {
    if (!actor?.capabilities?.has?.('reports.read')) throw forbidden('drilldown', { definitionId: 'Your role cannot run reports.' });
    report = resolveRunVersion(ctx, body);
    if (!(report.content.metrics ?? []).some((metric) => metric.key === body.key)) throw invalid({ key: 'This report does not show this metric.' });
  } else if (body.page === 'me') {
    // A My performance figure drills with that page's own-record populations, whatever the catalog roles say.
    if (!myPerformanceShows(actor, body.key, body.params)) throw forbidden('drilldown', { key: `Your My performance page does not show ${body.key} with these parameters.` });
  } else if (!mayRequest(actor, body.key, body.params)) {
    throw forbidden('drilldown', { key: `Your role cannot request ${body.key} with these parameters.` });
  }
  const { cursor: _cursor, limit: _limit, fp, storeEpoch: figureEpoch, ...rest } = body;
  return { target: { ...rest, params: body.params ?? {} }, fp, figureEpoch, report };
}

/** The rows behind one part of a report cell through `runReport`'s own request, and the part's fingerprint. */
function reportCellRows(report, target, shared, actor, timezone) {
  const options = { now: target.asOfIso, timezone, scope: { programCodes: programsInView({}, shared, actor) } };
  const cell = { key: target.key, params: target.params, part: target.part, ...(target.groupKey !== undefined ? { groupKey: target.groupKey } : {}) };
  const partRows = drillReportCell(report.content, cell, shared, actor, options);
  const rows = target.group === undefined ? partRows : drillReportCell(report.content, { ...cell, group: target.group }, shared, actor, options);
  return { rows, fingerprint: drillFingerprint(partRows) };
}

/** Every row of the prepared drill (cached per store revision, instant, reader and target), and the part's fingerprint. */
function computeDrill({ actor, snapshot, timezone, cache, storeEpoch, storeRev }, { target, report }) {
  if (target.part === 'excluded' && !EXCLUSION_DRILL_REASONS.includes(target.group)) {
    throw invalid({ group: `Name the exclusion reason: ${EXCLUSION_DRILL_REASONS.join(', ')}.` });
  }

  const computed = cache.getOrCompute({ storeEpoch, storeRev, asOfIso: target.asOfIso, actorUserId: actor.userId, request: { drilldown: target } }, () => {
    const shared = snapshot();
    if (report) return reportCellRows(report, target, shared, actor, timezone);
    const at = { now: target.asOfIso, timezone };
    const { group, ...whole } = target;
    if (target.part !== 'excluded' && group !== undefined && !isRealDate(group) && !isRealMonth(group)) {
      const request = { ...whole, metrics: [{ key: whole.key, params: whole.params }] };
      // A metric grouped by target drills one row of its `target` grouping: a rubric code, header path or whole_evaluation.
      if (METRICS[whole.key].drill?.groups === 'target') {
        if (!(computeMetrics({ ...request, groupBy: 'target' }, shared, actor, at).rows ?? []).some((row) => row.groupKey === group)) return { invalidGroup: true };
      } else {
        const split = computeMetrics(request, shared, actor, at).values[0]?.split;
        if (!split || !Object.hasOwn(split, group)) return { invalidGroup: true };
      }
    }
    const partRows = drillRows(whole, shared, actor, at);
    const rows = group === undefined ? partRows : drillRows(target, shared, actor, at);
    return { rows, fingerprint: drillFingerprint(partRows) };
  });
  if (computed.invalidGroup) throw invalid({ group: `Use a bucket of ${target.key}, or a week or month key.` });
  return computed;
}

/** Rows as the reader receives them: evaluation visibility on attempt rows and case labels. */
const readerRows = (rows, shared, actor) => withCaseLabels(withEvaluationVisibility(rows, shared, actor), shared, actor);

/**
 * `POST /api/reports/queries/drilldown`.
 * @param {{ view, input, actor, meta, snapshot: () => object, timezone: string, cache, storeEpoch: string, storeRev: number }} context
 * @returns {object[]} one page of typed drill rows
 */
// @spec RPT-INSTANT-003, RPT-PERIOD-038, RPT-DRILL-027, RPT-DRILL-030, RPT-DRILL-031, RPT-REVIEW-020, RPT-AGREE-010
// @spec RPT-CAT-007, RPT-EFFORT-006, RPT-EFFORT-007, RPT-EFFORT-008, RPT-EFFORT-009, RPT-EFFORT-010, RPT-DRILL-038, RPT-RESULT-015, IAM-MRN-004
// @spec RPT-API-003, RPT-API-011, RPT-AUDIT-005, RPT-DRILL-001, RPT-DRILL-002, RPT-DRILL-003, RPT-DRILL-004, RPT-DRILL-005, RPT-DRILL-006, RPT-DRILL-008, RPT-DRILL-009, RPT-DRILL-010, RPT-DRILL-013, RPT-DRILL-014, RPT-DRILL-015, RPT-DRILL-016, RPT-DRILL-019, RPT-DRILL-023, RPT-DRILL-025, RPT-WORK-027
export async function drilldownQuery(ctx) {
  const { view, input, actor, meta, snapshot, storeEpoch } = ctx;
  const body = checkedDrillBody(input, view.now);
  const prepared = prepareDrill(ctx, body);
  const { target } = prepared;
  const hash = requestHash(target);
  let offset = 0;
  if (body.cursor !== undefined) {
    offset = decodeCursor(body.cursor, storeEpoch, hash);
    if (offset === null) throw invalid({ cursor: 'Use the nextCursor value from the previous page.' });
  }
  const limit = body.limit ?? DEFAULT_LIMIT;

  const computed = computeDrill(ctx, prepared);
  const page = readerRows(computed.rows.slice(offset, offset + limit), snapshot(), actor);
  const next = offset + page.length;
  // The rows are recomputed at the figure's instant, which nothing but a commit can change.
  meta.asOfIso = target.asOfIso;
  meta.nextChangeAtIso = null;
  meta.total = computed.rows.length;
  meta.nextCursor = next < computed.rows.length ? encodeCursor(next, storeEpoch, hash) : null;
  meta.changedSinceFigure = prepared.figureEpoch !== storeEpoch || computed.fingerprint !== prepared.fp;
  return page;
}

/**
 * Every row of one drill part, unpaged, as the drill-down query gives them
 * (the drill export reads this). `request` is the drill target; export-only
 * fields and paging are ignored.
 * @returns {{ rows: object[], total: number, asOfIso: string }}
 */
// @spec RPT-DRILL-038, RPT-LIFE-012
export function drillAllRows(ctx, request) {
  const { includeMetadata: _m, identifiers: _i, reason: _r, cursor: _c, limit: _l, ...target } = request ?? {};
  const body = checkedDrillBody(target, ctx.view.now);
  const prepared = prepareDrill(ctx, body);
  const computed = computeDrill(ctx, prepared);
  return { rows: readerRows(computed.rows, ctx.snapshot(), ctx.actor), total: computed.rows.length, asOfIso: prepared.target.asOfIso };
}
