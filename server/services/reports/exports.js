// The CSV export routes (reporting design: CSV Export, Export requests,
// Routes and the audit-only commit, Export columns, Writer; decisions G258,
// G265, G267 and G276): `POST /api/exports/<kind>` for the four kinds of
// EXPORT_KINDS, mounted through `platform.routes` by `server/components/rpt.js`.
//
// Each handler checks, in order: the session (IAM's middleware), `data.export`,
// the body, `identifiers.exportFull` for a full-identifier export, the kind's
// own visibility, then the row limit. It computes its rows from one committed
// snapshot through the functions the views use (`listEvaluations` for All
// Evaluations, `drillAllRows`, `reportResultFor`, `slaAttemptRowsFor`),
// writes the file with the shared `toCsv`, then runs one `repo.transact` that
// only appends the `export.generated` audit event. `meta.storeEpoch` and
// `meta.storeRev` name the read snapshot, `meta.auditEventIds` the audit commit.
// Test data only: this module holds no record and no PHI.
import { PRODUCT_NAME } from '../../../src/domain/constants.js';
import { toCsv } from '../../../src/domain/csv.js';
import { formatterFor } from '../../../src/domain/dates.js';
import { decodeEvaluationFilter } from '../../../src/domain/evaluationFilter.js';
import { METRICS, resolvePeriod } from '../../../src/domain/metrics.js';
import { EXPORT_KINDS, exportRequests } from '../../../src/domain/schemas/reports.js';
import { validate } from '../../../src/domain/schemas/validate.js';
import { CLASSIFICATION_LABELS, LIVE_STATE_BUCKET_LABELS, LIVE_STATE_LABELS, OUTCOME_LABELS, REPORT_AUDIENCE_LABELS, REPORT_GROUP_BY_LABELS, STATUS_LABELS } from '../../../src/ui/labels.js';
import { AppError } from '../../http/errors.js';
import { listEvaluationRows } from '../evaluations/list.js';
import { organizationSettings as defaultOrganizationSettings } from '../master-data.js';

// A namespace import: the drill export reads `drillAllRows` at call time.
import * as drilldown from './drilldown.js';
import { minuteOf } from './metrics.js';
import { reportResultFor } from './run.js';
import { slaAttemptRowsFor } from './slaAttempts.js';

/** The most rows one export may hold (RPT-EXPORT-013). */
export const EXPORT_LIMIT_ROWS = 50000;

/** How many times a handler recomputes its rows when a commit lands while it reads. */
const READ_ATTEMPTS = 3;

/** Row order in words per report grouping (reporting design, Row order). */
const REPORT_ROW_ORDER = Object.freeze({
  none: 'One row',
  program: 'Program code',
  care_navigator: 'Care Navigator name, then ID',
  qas: 'QAS name, then ID',
  status: 'Workflow order',
  classification: 'Meets Standard to Critical',
  encounter_type: 'Encounter type label',
  rubric: 'Rubric code in natural order (L1, L2, ..., L10)',
  week: 'Chronological',
  month: 'Chronological',
});

/** An All Evaluations sort key in words, ascending then descending (reporting design, Writer). */
const EVALUATION_SORT_WORDS = Object.freeze({
  slaUrgency: ['SLA deadline, most urgent first', 'SLA deadline, least urgent first'],
  updatedAtIso: ['Last updated, oldest first', 'Last updated, newest first'],
  submittedAtIso: ['Submitted, oldest first', 'Submitted, newest first'],
  encounterDate: ['Encounter date, oldest first', 'Encounter date, newest first'],
  score: ['Score, lowest first', 'Score, highest first'],
  status: ['Status, in workflow order', 'Status, in reverse workflow order'],
  evaluationNumber: ['Evaluation number, lowest first', 'Evaluation number, highest first'],
});

/** The row order of an All Evaluations export in words: "SLA deadline, most urgent first, then evaluation number". */
// @spec RPT-CSV-025
export function evaluationRowOrder(sort) {
  const key = sort.replace(/^-/, '');
  const order = EVALUATION_SORT_WORDS[key]?.[sort.startsWith('-') ? 1 : 0] ?? sort;
  return key === 'evaluationNumber' ? order : `${order}, then evaluation number`;
}

const words = (key) => String(key ?? '').replace(/_/g, ' ');
/** A key through its label map, else its words. */
const labelOf = (map, key) => (Object.hasOwn(map, key ?? '') ? map[key] : words(key));
const textOf = (value) => (value === null || value === undefined ? '' : value);
const longLabel = (entry) => (typeof entry === 'object' && entry !== null ? entry.long : entry);

/** The ordered `[{ key, label, value }]` metadata of an export (RPT-CSV-018, RPT-CSV-019, MDATA-ORG-016). */
// @spec RPT-CSV-018, RPT-CSV-019, RPT-CSV-020, RPT-CSV-024, RPT-CSV-025, RPT-RUN-015, MDATA-ORG-015, MDATA-ORG-016, MDATA-ORG-011
export function buildExportMetadata(ctx, kind, input) {
  const { view, actor, timezone } = ctx;
  const organization = (ctx.mdata?.organizationSettings ?? defaultOrganizationSettings)(view);
  const userName = view.get('users', actor.userId)?.name ?? actor.userId;
  const { filters = {}, definition = null } = input;
  const period = filters.fromDate || filters.toDate ? `${filters.fromDate ?? 'any date'} to ${filters.toDate ?? 'any date'} (${filters.timezone ?? timezone})` : 'All dates';
  const metrics = (input.metrics ?? []).map((m) => `${m.key} (${METRICS[m.key]?.label ?? m.key}), definition version ${m.definitionVersion ?? METRICS[m.key]?.definitionVersion ?? 'unknown'}`);
  const basis = (input.periodBasis ?? []).map((b) => `${b.column}: ${b.basis ? words(b.basis) : 'none, counted as of the figure instant'}`);
  const excluded = Object.entries(input.excluded ?? {}).map(([reason, count]) => `${reason}: ${count}`);
  const entries = [
    ['product', 'Product', PRODUCT_NAME],
    ['organization', 'Organization', organization?.name],
    ['kind', 'Export kind', kind],
    ...(definition
      ? [
          ['definitionName', 'Report name', definition.name],
          ['definitionId', 'Report definition ID', definition.id],
          ['publishedVersion', 'Published version', definition.publishedVersion],
          ['audience', 'Audience', labelOf(REPORT_AUDIENCE_LABELS, definition.audience)],
        ]
      : []),
    ['generatedAtUtc', 'Generated at (UTC)', new Date(Date.parse(view.now)).toISOString().replace(/\.\d{3}Z$/, 'Z')],
    ['generatedAtLocal', 'Generated at (viewer time zone)', `${localStamp(view.now, timezone, ' ')} ${timezone}`],
    ['generatedBy', 'Generated by', `${userName} (${actor.userId})`],
    ['programs', 'Program scope', (input.programCodes ?? []).map((code) => `${view.get('programs', code)?.name ?? code} (${code})`).join('; ') || 'None'],
    ['filters', 'Filters', filters.words || 'None'],
    ['period', 'Period dates', period],
    ['periodBasis', 'Period basis per column', basis.join('; ') || 'None'],
    ['groupBy', 'Grouping', labelOf(REPORT_GROUP_BY_LABELS, input.groupBy ?? 'none')],
    ['rowOrder', 'Row order', input.rowOrder ?? ''],
    ['metrics', 'Metrics and definition versions', metrics.join('; ') || 'None'],
    ['rowCount', 'Row count', input.rowCount ?? 0],
    ['excluded', 'Excluded rows by reason', excluded.join('; ') || 'None'],
    ['storeEpoch', 'Store epoch (storeEpoch)', ctx.storeEpoch],
    ['storeRev', 'Store revision (storeRev)', ctx.storeRev],
    ['asOfIso', 'Figures as of (asOfIso)', input.asOfIso],
    ['identifiers', 'MRN handling', input.identifiers ?? 'masked'],
  ];
  return entries.map(([key, label, value]) => ({ key, label, value: typeof value === 'number' ? value : String(textOf(value)) }));
}

/** `YYYYMMDD-HHmm` (or `YYYY-MM-DD HH:mm` with a space joiner) of an instant in a zone, on a 24-hour clock. */
function localStamp(atIso, timezone, joiner = '-') {
  const format = formatterFor(timezone, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const parts = Object.fromEntries(format.formatToParts(new Date(Date.parse(atIso))).map((p) => [p.type, p.value]));
  return joiner === '-' ? `${parts.year}${parts.month}${parts.day}-${parts.hour}${parts.minute}` : `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

/** `groundline-<slug>-<YYYYMMDD-HHmm>.csv` in the viewer's zone (RPT-CSV-021). */
// @spec RPT-CSV-021, MDATA-ORG-015
export function exportFileName({ name, atIso, timezone }) {
  const slug = String(name ?? '').toLowerCase().replace(/[^\p{L}\p{N}-]/gu, '') || 'export';
  return `${PRODUCT_NAME.toLowerCase()}-${slug}-${localStamp(atIso, timezone)}.csv`;
}

// ---------------------------------------------------------------------------
// Errors

const forbidden = (action, message) => new AppError({ code: 'FORBIDDEN', status: 403, message, details: { action } });
const invalid = (fields) => new AppError({ code: 'VALIDATION_FAILED', status: 422, message: 'Some values need attention.', fields });

function tooLarge(rowCount, limitRows) {
  return new AppError({
    code: 'EXPORT_TOO_LARGE',
    status: 422,
    message: `This export has ${rowCount} rows, more than the ${limitRows} one file can hold. Narrow the filters and export again.`,
    details: { limitRows, rowCount },
  });
}

// ---------------------------------------------------------------------------
// Columns (reporting design, Export columns)

const text = (key, label, extra = {}) => ({ key, label, type: 'text', ...extra });

/** The All Evaluations columns, in the RPT-LIST-031 order whatever the screen shows (RPT-EXPORT-019). */
const EVALUATION_COLUMNS = Object.freeze([
  text('id', 'Evaluation ID'),
  text('programCode', 'Program'),
  text('careNavigator', 'Care Navigator'),
  text('qas', 'QAS'),
  { key: 'encounterLocal', label: 'Encounter date-time', type: 'datetime' },
  text('encounterZone', 'Encounter time zone'),
  text('encounterType', 'Encounter type'),
  { key: 'score', label: 'Score', type: 'number' },
  text('classification', 'Classification'),
  text('severity', 'Effective severity'),
  text('status', 'Status'),
  text('sla', 'SLA'),
  text('opsPersonnel', 'Operational Personnel'),
  { key: 'updatedAtIso', label: 'Updated', type: 'datetime' },
  text('mrn', 'MRN', { mrn: true }),
]);

/** The SLA attempt columns (RPT-EXPORT-021). */
const SLA_ATTEMPT_COLUMNS = Object.freeze([
  text('attemptId', 'attemptId'),
  text('evaluationId', 'evaluationId'),
  text('programCode', 'programCode'),
  text('stageType', 'stageType'),
  { key: 'attemptNumber', label: 'attemptNumber', type: 'integer' },
  { key: 'startedAt', label: 'startedAt', type: 'datetime' },
  { key: 'deadline', label: 'deadline', type: 'datetime' },
  { key: 'closedAt', label: 'closedAt', type: 'datetime' },
  text('timezone', 'timezone'),
  text('outcome', 'outcome'),
  text('liveState', 'liveState'),
  text('breachCategory', 'breachCategory'),
  text('breachExplanation', 'breachExplanation'),
  text('currentOwnerUserId', 'currentOwnerUserId'),
  text('ownerUserIds', 'ownerUserIds'),
  text('deletedDraft', 'deletedDraft'),
]);

/** The typed fields of each drill row type, in column order (RPT-EXPORT-020). */
const ATTEMPT_FIELDS = ['id', 'evaluationId', 'programCode', 'stageType', 'attemptNumber', 'startedAtIso', 'deadlineIso', 'closedAtIso', 'outcome', 'breachCategoryLabel', 'breachCategoryAlsoRecordedAs', 'breachExplanation', 'deletedDraft'];
const DRILL_FIELDS = Object.freeze({
  evaluation: ['id', 'evaluationId', 'countedVersionNumber', 'programCode', 'careNavigatorId', 'careNavigatorName', 'qasUserId', 'assignedQasUserId', 'encounterDate', 'score', 'scoreClassification', 'flags', 'status', 'slaLiveState', 'slaOwnerUserId', 'createdAtIso', 'mrn'],
  attempt: ATTEMPT_FIELDS,
  measured_attempt: [...ATTEMPT_FIELDS, 'activeMinutes', 'reportCount', 'workers'],
  decision: ['id', 'evaluationId', 'round', 'decision', 'decidedAtIso', 'decidedByUserId', 'returnReasons'],
  closure: ['id', 'evaluationId', 'kind', 'atIso', 'returnCount'],
  coaching_return: ['id', 'evaluationId', 'endedAtIso', 'endedReason'],
  occurrence: ['id', 'evaluationId', 'flagCode', 'flagKind', 'flagNameSnapshot', 'encounterDate', 'evaluationIds'],
  case: ['id', 'label', 'episode', 'programCode', 'careNavigatorId', 'flagCode', 'status', 'requiredActionKey'],
  transition: ['id', 'evaluationId', 'historyEntryId', 'from', 'to', 'atIso', 'byUserId'],
  rating_pair: ['id', 'evaluationId', 'rubricCode', 'nameSnapshot', 'submittedRating', 'validatedRating', 'submittedVersionNumber', 'validatedVersionNumber', 'decidedAtIso'],
  rubric_result: ['id', 'evaluationId', 'encounterDate', 'careNavigatorId', 'rubricCode', 'nameSnapshot', 'weightSnapshot', 'rating', 'comment', 'evidenceTimestampPresent'],
});
const NUMBER_FIELDS = new Set(['countedVersionNumber', 'score', 'attemptNumber', 'activeMinutes', 'reportCount', 'round', 'returnCount', 'episode', 'submittedRating', 'validatedRating', 'submittedVersionNumber', 'validatedVersionNumber', 'weightSnapshot', 'rating']);

function drillColumn(field) {
  if (field === 'mrn') return text('mrn', 'mrn', { mrn: true });
  if (field.endsWith('AtIso') || field === 'deadlineIso') return { key: field, label: field, type: 'datetime' };
  if (field === 'encounterDate') return { key: field, label: field, type: 'date' };
  return { key: field, label: field, type: NUMBER_FIELDS.has(field) ? 'number' : 'text' };
}

/** One drill row as cells: lists joined by ";", owners and workers as user IDs, the SLA cell as its live-state label. */
function drillCells(row, mrnOf) {
  const cells = { ...row };
  for (const [field, value] of Object.entries(row)) {
    if (Array.isArray(value)) cells[field] = value.map((item) => (item && typeof item === 'object' ? (item.userId ?? item.code ?? JSON.stringify(item)) : item)).join(';');
  }
  if (row.rowType === 'evaluation') {
    cells.slaLiveState = row.slaLiveState ? (LIVE_STATE_BUCKET_LABELS[row.slaLiveState] ?? row.slaLiveState) : null;
    cells.slaOwnerUserId = row.sla?.currentOwner?.ownerKind === 'user' ? row.sla.currentOwner.ownerUserId : (row.sla?.currentOwner?.ownerRole ?? null);
    cells.mrn = mrnOf(row);
  }
  // An attempt whose evaluation the reader may not open keeps the attempt fields only (RPT-DRILL-020).
  if (row.evaluationVisible === false) cells.evaluationId = null;
  for (const field of ['deletedDraft', 'evidenceTimestampPresent']) if (typeof row[field] === 'boolean') cells[field] = String(row[field]);
  return cells;
}

// ---------------------------------------------------------------------------
// Program coverage

/** The program codes an export covers: the requested codes within the caller's scope, or the whole scope. */
function coveredPrograms(view, actor, requested) {
  const scope = actor.isAdministrator ? (view.list('programs') ?? []).map((p) => p.programCode ?? p.code ?? p.id) : [...(actor.programCodes ?? [])];
  return Array.isArray(requested) && requested.length > 0 ? scope.filter((code) => requested.includes(code)) : scope;
}

const scopeWords = (pairs) =>
  pairs
    .filter(([, value]) => value !== undefined && value !== null && !(Array.isArray(value) && value.length === 0))
    .map(([name, value]) => `${name}: ${Array.isArray(value) ? value.join(', ') : value}`)
    .join('; ');

// ---------------------------------------------------------------------------
// The four kinds. Each returns `{ name, columns, rows, excluded, metadata }`,
// `metadata` being the kind's part of the buildExportMetadata input.

/** All Evaluations: the list pipeline's rows for the filter, or the chosen IDs within the caller's visibility. */
// @spec RPT-EXPORT-002, RPT-EXPORT-007, RPT-EXPORT-008, RPT-EXPORT-019, RPT-LIST-025, RPT-LIST-031, EVAL-VIS-023, IAM-IFACE-008, IAM-MRN-010
function evaluationsRows({ ctx, body, listEvaluations, listContext }) {
  const { view, actor } = ctx;
  const raw = body.kind === 'filter' ? Object.fromEntries(Object.entries(body.filter ?? {}).map(([name, value]) => [name, Array.isArray(value) ? value.join(',') : value])) : {};
  if (body.sort !== undefined) raw.sort = body.sort;
  const { filter, errors } = decodeEvaluationFilter(raw, { meUserId: actor.userId });
  if (Object.keys(errors).length > 0) throw invalid(Object.fromEntries(Object.entries(errors).map(([name, message]) => [name === 'sort' ? 'sort' : `filter.${name}`, message])));
  const listed = listEvaluations(view, actor, filter, listContext());
  let rows = listed.rows;
  let excluded = listed.excluded ?? {};
  if (body.kind === 'ids') {
    const wanted = new Set(body.ids);
    rows = rows.filter((row) => wanted.has(row.id));
    excluded = rows.length < body.ids.length ? { not_available: body.ids.length - rows.length } : {};
  }
  const full = body.identifiers === 'full';
  const project = full ? listContext().iam.project : null;
  const userName = (id) => (id ? (view.get('users', id)?.name ?? id) : null);
  const cells = rows.map((row) => {
    const program = view.get('programs', row.programCode);
    const encounterType = row.encounterTypeId ? ((program?.encounterTypes ?? []).find((entry) => entry.id === row.encounterTypeId)?.label ?? row.encounterTypeId) : null;
    const careNavigator = row.careNavigatorId ? (view.get('careNavigators', row.careNavigatorId)?.name ?? row.careNavigatorNameSnapshot ?? row.careNavigatorId) : null;
    // The MRN cell follows the projection (a returned evaluation's latest version for every reader but its QAS): a summary row has none; the writer masks unless full.
    const mrn = row.mrnMasked == null ? null : full ? (project('evaluations', view.get('evaluations', row.id), actor, {})?.content?.mrn ?? row.mrnMasked) : row.mrnMasked;
    return {
      id: row.id,
      programCode: row.programCode,
      careNavigator,
      qas: userName(row.qasUserId ?? row.assignedQasUserId),
      encounterLocal: row.encounterLocal ?? null,
      encounterZone: row.encounterLocal ? row.timezone : null,
      encounterType,
      score: row.score ?? null,
      classification: row.scoreClassification ? (CLASSIFICATION_LABELS[row.scoreClassification] ?? row.scoreClassification) : null,
      severity: row.effectiveSeverity ? (CLASSIFICATION_LABELS[row.effectiveSeverity] ?? row.effectiveSeverity) : null,
      status: longLabel(STATUS_LABELS[row.status]) ?? row.status,
      sla: row.activeAttempt ? (LIVE_STATE_LABELS[row.activeAttempt.liveState] ?? row.activeAttempt.liveState) : null,
      opsPersonnel: userName(row.assignedOpsUserId),
      updatedAtIso: row.updatedAtIso ?? null,
      mrn,
    };
  });
  const sort = filter.sort ?? 'slaUrgency';
  // The search value (an ID or an MRN) is never written to the metadata, which the audit event keeps.
  const named = Object.entries(body.filter ?? {}).map(([name, value]) => (name === 'q' ? ['q', 'exact evaluation ID or MRN (value not recorded)'] : [name, value]));
  return {
    name: 'All Evaluations',
    columns: EVALUATION_COLUMNS,
    rows: cells,
    excluded,
    metadata: {
      programCodes: coveredPrograms(view, actor, filter.programCode),
      filters: {
        words: body.kind === 'ids' ? `Selected evaluations: ${body.ids.length}` : scopeWords(named),
        fromDate: filter.encounterFromDate ?? null,
        toDate: filter.encounterToDate ?? null,
        timezone: "each evaluation's encounter time zone",
      },
      periodBasis: filter.encounterFromDate || filter.encounterToDate ? [{ column: 'Encounter date-time', basis: 'encounter_date' }] : [],
      groupBy: 'none',
      rowOrder: evaluationRowOrder(sort),
      metrics: [],
      asOfIso: minuteOf(view.now),
    },
  };
}

/** Drill-down: every row of the part behind the figure, with the figure's own authorization. */
// @spec RPT-EXPORT-003, RPT-EXPORT-020, IAM-MRN-010
async function drilldownRows({ ctx, body }) {
  const { includeMetadata: _m, identifiers, reason: _r, ...request } = body;
  const { rows, asOfIso } = await drilldown.drillAllRows(ctx, request);
  const { view, actor, timezone } = ctx;
  const full = identifiers === 'full';
  const mrnOf = (row) => {
    if (row.mrnMasked == null) return null;
    if (!full) return row.mrnMasked;
    const stored = view.get('evaluations', row.id);
    const version = row.countedVersionId ? (stored?.versions ?? []).find((v) => v.id === row.countedVersionId) : null;
    return (version ?? stored)?.content?.mrn ?? row.mrnMasked;
  };
  const metric = METRICS[request.key];
  const types = [...new Set(rows.map((row) => row.rowType))];
  if (types.length === 0 && metric?.drill?.rowType) types.push(metric.drill.rowType);
  const fields = [...new Set(types.flatMap((type) => DRILL_FIELDS[type] ?? ['id', 'evaluationId']))];
  const period = request.definitionId ? null : resolvePeriod({ preset: request.preset, fromDate: request.fromDate, toDate: request.toDate }, { asOfIso, timezone });
  return {
    name: `${metric?.label ?? request.key} drill-down`,
    columns: fields.map(drillColumn),
    rows: rows.map((row) => drillCells(row, mrnOf)),
    excluded: {},
    metadata: {
      programCodes: coveredPrograms(view, actor, request.programCodes),
      filters: {
        words: scopeWords([
          ['metric', request.key],
          ['params', Object.entries(request.params ?? {}).map(([k, v]) => `${k}=${v}`)],
          ['part', request.part],
          ['group', request.group],
          ['report definition', request.definitionId],
          ['published version', request.publishedVersion],
          ['row', request.groupKey],
          ...Object.entries(request.filter ?? {}),
        ]),
        fromDate: period?.fromDate ?? null,
        toDate: period?.toDate ?? null,
        timezone: period?.timezone ?? timezone,
      },
      periodBasis: [{ column: metric?.label ?? request.key, basis: metric?.periodBasis ?? null }],
      groupBy: 'none',
      rowOrder: 'The order of the drill-down',
      metrics: [{ key: request.key, params: request.params ?? {} }],
      asOfIso,
    },
  };
}

/** Report: one record per result row of the published version run, in Row order. */
// @spec RPT-EXPORT-004, RPT-EXPORT-022, RPT-ROWS-008, RPT-ROWS-009
async function reportRows({ ctx, body }) {
  const { result, definition, version } = await reportResultFor(ctx, { definitionId: body.definitionId, publishedVersion: body.publishedVersion });
  const content = version.content;
  const basisOf = (i) => result.totals?.[i]?.basis?.periodBasis ?? METRICS[content.metrics[i].key]?.periodBasis ?? null;
  const columns = [
    text('groupLabel', 'Group'),
    ...content.metrics.map((m, i) => ({ key: `m${i}`, label: `${METRICS[m.key]?.label ?? m.key} (${basisOf(i) ? words(basisOf(i)) : 'as of the figure instant'})`, type: 'rate' })),
  ];
  const rows = result.rows.map((row) => ({
    groupLabel: row.groupLabel,
    ...Object.fromEntries(row.metrics.map((cell, i) => [`m${i}`, cell?.error ? null : { value: cell?.value ?? null, numerator: cell?.numerator ?? null, denominator: cell?.denominator ?? null }])),
  }));
  const applied = result.filtersApplied ?? {};
  const versions = version.metricDefinitionVersions ?? {};
  return {
    name: content.name,
    columns,
    rows,
    excluded: result.excluded ?? {},
    definition: { id: definition.id, name: content.name, publishedVersion: version.publishedVersion, audience: content.audience },
    metadata: {
      programCodes: coveredPrograms(ctx.view, ctx.actor, content.filters?.programCodes),
      filters: {
        words: scopeWords([
          ['programs', applied.programCodes ?? content.filters?.programCodes],
          ['statuses', applied.statuses ?? content.filters?.statuses],
          ['classifications', applied.classifications ?? content.filters?.classifications],
          ['encounter types', applied.encounterTypeIds ?? content.filters?.encounterTypeIds],
        ]),
        fromDate: applied.period?.resolvedFromDate ?? result.period?.fromDate ?? null,
        toDate: applied.period?.resolvedToDate ?? result.period?.toDate ?? null,
        timezone: applied.period?.timezone ?? result.period?.timezone ?? ctx.timezone,
      },
      periodBasis: content.metrics.map((m, i) => ({ column: METRICS[m.key]?.label ?? m.key, basis: basisOf(i) })),
      groupBy: content.groupBy,
      rowOrder: REPORT_ROW_ORDER[content.groupBy] ?? content.groupBy,
      metrics: content.metrics.map((m) => ({ ...m, definitionVersion: versions[m.key] })),
      asOfIso: result.asOfIso,
    },
  };
}

/** SLA attempts: the full filtered attempt set under the view's role stage narrowing. */
// @spec RPT-EXPORT-005, RPT-EXPORT-021, RPT-COMPLY-012
function slaAttemptsExportRows({ ctx, body }) {
  const { rows, stageTypes, asOfIso, snapshot } = slaAttemptRowsFor(ctx, body);
  const { view, actor, timezone } = ctx;
  const cells = rows.map(({ attempt, evaluation, outcome, liveState, breach }) => {
    const history = attempt.ownershipHistory ?? [];
    const current = history.find((entry) => entry.releasedAtIso === null);
    const visible = Boolean(evaluation) && snapshot.canSee(actor, 'evaluations', evaluation) === true;
    return {
      attemptId: attempt.id,
      evaluationId: visible ? evaluation.id : null,
      programCode: attempt.programCode ?? evaluation?.programCode ?? null,
      stageType: attempt.stageType,
      attemptNumber: attempt.attemptNumber,
      startedAt: attempt.startedAtIso,
      deadline: attempt.deadlineIso,
      closedAt: attempt.closedAtIso ?? null,
      timezone: attempt.calendarSnapshot?.timezone ?? null,
      outcome: OUTCOME_LABELS[outcome] ?? outcome,
      liveState: LIVE_STATE_LABELS[liveState] ?? liveState,
      breachCategory: breach?.categoryLabelSnapshot ?? null,
      breachExplanation: breach?.explanation ?? null,
      currentOwnerUserId: current?.ownerKind === 'user' ? current.ownerUserId : null,
      ownerUserIds: history.map((entry) => (entry.ownerKind === 'user' ? entry.ownerUserId : entry.ownerRole)).join(';'),
      deletedDraft: String(Boolean(evaluation?.deleted)),
    };
  });
  const period = resolvePeriod({ preset: body.preset, fromDate: body.fromDate, toDate: body.toDate }, { asOfIso, timezone });
  return {
    name: 'SLA attempts',
    columns: SLA_ATTEMPT_COLUMNS,
    rows: cells,
    excluded: {},
    metadata: {
      programCodes: coveredPrograms(view, actor, body.programCodes),
      filters: {
        words: scopeWords([
          ['stages', stageTypes],
          ['outcomes', body.outcomes],
          ['live states', body.liveStates],
        ]),
        fromDate: period.fromDate,
        toDate: period.toDate,
        timezone: period.timezone,
      },
      periodBasis: [{ column: 'attempts', basis: 'attempt_date' }],
      groupBy: 'none',
      rowOrder: 'Deadline, then attempt ID',
      metrics: [],
      asOfIso,
    },
  };
}

const KIND_ROWS = Object.freeze({ evaluations: evaluationsRows, drilldown: drilldownRows, report: reportRows, 'sla-attempts': slaAttemptsExportRows });

// ---------------------------------------------------------------------------
// Routes

/**
 * Mounts `POST /api/exports/<kind>` for every export kind.
 * @param {object} platform the registry facade of the `rpt` component
 * @param {{ exportLimitRows?: number, contextOf: Function, listEvaluations?: Function, organizationSettings?: Function }} options
 */
// @spec RPT-EXPORT-001, RPT-EXPORT-013, RPT-EXPORT-014, RPT-EXPORT-015, RPT-EXPORT-016, RPT-EXPORT-018, DATA-API-008, DATA-API-047, IAM-ROLE-033, UI-WORK-EXPORT-007
export function registerExportRoutes(platform, { exportLimitRows = EXPORT_LIMIT_ROWS, contextOf, listEvaluations = listEvaluationRows, organizationSettings = defaultOrganizationSettings } = {}) {
  platform.routes(
    (router, services) => {
      const { repo } = services;
      const nowIso = () => services.clock?.nowIso?.() ?? new Date().toISOString();
      // EVAL's read context, as GET /api/evaluations builds it, so the list and the export share one pipeline.
      const listContext = () => ({
        view: repo,
        now: nowIso(),
        iam: {
          canSee: services.use('iam.canSee'),
          canPerform: services.use('iam.canPerform'),
          project: services.use('iam.project'),
          directory: services.use('iam.directory'),
          scopeFilter: services.use('iam.scopeFilter'),
        },
        mdata: { activeReturnReasons: services.use('mdata.activeReturnReasons'), draftConfigFor: services.use('mdata.draftConfigFor') },
      });
      for (const kind of EXPORT_KINDS) {
        router.post(`/api/exports/${kind}`, (req, res, next) => {
          exportOnce(kind, req, { repo, nowIso, contextOf, listEvaluations, listContext, organizationSettings, exportLimitRows }).then((body) => res.status(200).json(body), next);
        });
      }
    },
    { public: false },
  );
}

/** One export request, in the check order of the design. */
// @spec RPT-POP-002, RPT-EXPORT-006, RPT-EXPORT-010, RPT-EXPORT-011, RPT-EXPORT-012, RPT-AUDIT-001, RPT-AUDIT-002, RPT-AUDIT-003, RPT-AUDIT-004, RPT-AUDIT-005, IAM-MRN-011, IAM-MRN-012
async function exportOnce(kind, req, { repo, nowIso, contextOf, listEvaluations, listContext, organizationSettings, exportLimitRows }) {
  const actor = req.actor;
  if (!actor?.capabilities?.has?.('data.export')) throw forbidden('data.export', 'Your role cannot export data.');
  const checked = validate(exportRequests[kind], req.body);
  if (!checked.ok) throw invalid(checked.fields);
  const body = checked.value;
  if (body.identifiers === 'full' && !actor.capabilities.has('identifiers.exportFull')) {
    throw forbidden('identifiers.exportFull', 'Your role cannot export full identifiers. Export with masked identifiers instead.');
  }

  // Rows from one committed snapshot: recomputed when a commit lands while they are read.
  let out;
  let ctx;
  for (let attempt = 1; ; attempt += 1) {
    const view = Object.freeze({ get: (c, id) => repo.get(c, id), list: (c, q = {}) => repo.list(c, q), now: nowIso(), storeEpoch: repo.storeEpoch() });
    ctx = { ...contextOf(view, { input: req.body, actor, meta: {}, requestId: req.requestId ?? null }), mdata: { organizationSettings } };
    out = await KIND_ROWS[kind]({ ctx, body, listEvaluations, listContext });
    // shortcut: after READ_ATTEMPTS busy reads the last one is used; a writer lock on reads would be the upgrade.
    if (repo.storeRev() === ctx.storeRev || attempt >= READ_ATTEMPTS) break;
  }
  if (out.rows.length > exportLimitRows) throw tooLarge(out.rows.length, exportLimitRows);

  const metadata = buildExportMetadata(ctx, kind, {
    ...out.metadata,
    rowCount: out.rows.length,
    excluded: out.excluded,
    identifiers: body.identifiers,
    definition: out.definition,
  });
  const csv = toCsv({ columns: out.columns, rows: out.rows, metadata, includeMetadata: body.includeMetadata });
  const programs = out.metadata.programCodes ?? [];
  const { commit } = await repo.transact(
    async (tx) => {
      await tx.appendAudit({
        action: 'export.generated',
        entityType: 'export',
        entityId: null,
        programCode: programs.length === 1 ? programs[0] : null,
        reason: body.identifiers === 'full' ? body.reason.trim() : null,
        details: {
          kind,
          definitionId: out.definition?.id ?? null,
          publishedVersion: out.definition?.publishedVersion ?? null,
          rowCount: out.rows.length,
          excluded: out.excluded,
          identifiers: body.identifiers,
          metadata: Object.fromEntries(metadata.map((entry) => [entry.key, entry.value])),
        },
      });
    },
    { actor, requestId: req.requestId ?? null, source: 'user' },
  );
  return {
    data: { fileName: exportFileName({ name: out.name, atIso: ctx.view.now, timezone: ctx.timezone }), csv, rowCount: out.rows.length, excluded: out.excluded },
    meta: { storeEpoch: ctx.storeEpoch, storeRev: ctx.storeRev, auditEventIds: commit?.auditEventIds ?? [] },
  };
}
