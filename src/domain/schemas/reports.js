// RPT's reporting query request schemas in the shared domain module
// (reporting design: API Summary, Query contracts). One strict body per
// reporting query, named `<query>QueryRequest` after UI-WORK's
// `myWorkQueryRequest`, checked through DATA's `validate`; an unknown key
// fails at its own path.
//
// Period, program and filter inputs reuse the drill-target names: `preset`
// (a key of PERIOD_PRESETS), `fromDate` and `toDate` (`YYYY-MM-DD` keys naming
// real dates, `fromDate` not after `toDate`), `programCodes` (an array of
// program codes) and `filter` (the EvaluationFilter as the plain object of
// parameter strings `decodeEvaluationFilter` takes). Checks that need the
// catalog (an unknown metric key, the params of a metric, an unknown filter
// key) are not here: the query handler runs them against METRICS and reports
// them together with this schema's failures.
//
// Pure module: zod is the one third-party import.
// @spec RPT-API-013, RPT-API-015, RPT-REVIEW-020, RPT-API-014
import { z } from 'zod';

import { CLASSIFICATION_KEYS, EVALUATION_STATUSES, SLA_LIVE_STATES, SLA_OUTCOMES, SLA_STAGE_TYPES } from '../constants.js';
import { EVALUATION_SORT_KEYS } from '../evaluationFilter.js';
import { isIsoInstant } from '../dates.js';
import { isPrefixedId, isProgramCode } from '../ids.js';
import { PERIOD_PRESETS } from '../metrics/periods.js';

import { isoInstant, prefixedId, programCode, recordSchema, userId } from './envelope.js';
import { multilineText } from './validate.js';

/** The groupings and time buckets of a metrics request (report definition keys). */
export const REPORT_GROUP_BY = Object.freeze(['none', 'program', 'care_navigator', 'qas', 'status', 'classification', 'encounter_type', 'rubric', 'week', 'month', 'target']);

/** The parts of a figure a drill-down names; `excluded` lists an exclusion reason's records, the reason as `group`. */
export const DRILL_PARTS = Object.freeze(['numerator', 'denominator', 'population', 'excluded']);

/** The Insights page keys. */
export const INSIGHTS_PAGES = Object.freeze(['overview', 'me', 'flow', 'brief']);

const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

const isRealDateKey = (value) => DATE_KEY_RE.test(value) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

const dateKey = z.string().refine(isRealDateKey, 'Must be a real date in the form YYYY-MM-DD.');

/** The period, program and filter inputs every reporting query shares. */
const scopeShape = {
  preset: z.enum(PERIOD_PRESETS).optional(),
  fromDate: dateKey.optional(),
  toDate: dateKey.optional(),
  programCodes: z.array(z.string().refine(isProgramCode, 'Must be a program code.')).optional(),
};

const filter = z.record(z.string(), z.string());
const params = z.record(z.string(), z.string());
const limit = z.number().int().min(1).max(200);

/** `fromDate` not after `toDate`, reported on `toDate`. */
function orderedPeriod(body, ctx) {
  if (body.fromDate && body.toDate && body.fromDate > body.toDate) {
    ctx.addIssue({ code: 'custom', path: ['toDate'], message: 'Choose an end date on or after the start date.' });
  }
}

const withPeriod = (shape) => z.strictObject(shape).superRefine(orderedPeriod);

/** `POST /api/reports/queries/metrics`. */
// @spec RPT-API-002, RPT-API-013
export const metricsQueryRequest = withPeriod({
  metrics: z.array(z.strictObject({ key: z.string().min(1), params: params.optional() })).min(1),
  ...scopeShape,
  filter: filter.optional(),
  groupBy: z.enum(REPORT_GROUP_BY).optional(),
});

/** The fields a report cell's drill target never carries: the published version supplies them (G259). */
const NOT_ON_REPORT_CELL = Object.freeze(['preset', 'fromDate', 'toDate', 'programCodes', 'filter', 'page']);

/**
 * A report cell names `definitionId` with `publishedVersion` (and `groupKey`
 * for a row cell) and none of the period, program, filter or page inputs;
 * `publishedVersion` and `groupKey` never come without `definitionId`.
 */
function reportCellFields(body, ctx) {
  if (body.definitionId === undefined) {
    for (const name of ['publishedVersion', 'groupKey']) {
      if (body[name] !== undefined) ctx.addIssue({ code: 'custom', path: [name], message: 'Only a report cell takes this field, with definitionId.' });
    }
    return;
  }
  if (body.publishedVersion === undefined) ctx.addIssue({ code: 'custom', path: ['publishedVersion'], message: 'A report cell names its published version.' });
  for (const name of NOT_ON_REPORT_CELL) {
    if (body[name] !== undefined) ctx.addIssue({ code: 'custom', path: [name], message: 'A report cell takes its period, programs and filters from its published version.' });
  }
}

const definitionId = z.string().refine((id) => isPrefixedId(id, 'RPD'), 'Must be a report definition ID.');
const publishedVersion = z.number().int().min(1);

/** The decoded drill target: a figure's metric, part, period, programs and filter, or a report cell's definition (G259). */
const drillTargetShape = {
  key: z.string().min(1),
  params: params.optional(),
  part: z.enum(DRILL_PARTS),
  group: z.string().min(1).optional(),
  ...scopeShape,
  filter: filter.optional(),
  page: z.enum(['me']).optional(),
  definitionId: definitionId.optional(),
  publishedVersion: publishedVersion.optional(),
  groupKey: z.string().min(1).optional(),
  asOfIso: z.string().refine(isIsoInstant, 'Must be an ISO 8601 UTC date and time ending in Z.'),
  storeEpoch: z.string().min(1),
  fp: z.string().regex(/^[0-9a-f]{16}$/, 'Must be the 16-digit hex fingerprint of the figure.'),
};

function drillTargetRules(body, ctx) {
  orderedPeriod(body, ctx);
  reportCellFields(body, ctx);
}

/** `POST /api/reports/queries/drilldown`: the decoded drill target plus DATA's paging; a report cell names its definition instead of a filter. */
// @spec RPT-DRILL-001, RPT-DRILL-003, RPT-DRILL-023, RPT-DRILL-038
export const drilldownQueryRequest = z
  .strictObject({ ...drillTargetShape, cursor: z.string().min(1).optional(), limit: limit.optional() })
  .superRefine(drillTargetRules);

/** `POST /api/reports/queries/insights` (served in sub-slice 3e). */
export const insightsQueryRequest = withPeriod({ page: z.enum(INSIGHTS_PAGES), ...scopeShape });

/** `POST /api/reports/queries/slaAttempts` (served in sub-slice 3e). */
export const slaAttemptsQueryRequest = withPeriod({
  ...scopeShape,
  stageTypes: z.array(z.enum(SLA_STAGE_TYPES)).optional(),
  outcomes: z.array(z.enum(SLA_OUTCOMES)).optional(),
  liveStates: z.array(z.enum(SLA_LIVE_STATES)).optional(),
  cursor: z.string().min(1).optional(),
  limit: limit.optional(),
});

/** `POST /api/reports/queries/careNavigatorProfile` (served in sub-slice 3e). */
export const careNavigatorProfileQueryRequest = withPeriod({ careNavigatorId: z.string().min(1), ...scopeShape });

/** `POST /api/reports/queries/careNavigatorOverview` (served in sub-slice 3e). */
export const careNavigatorOverviewQueryRequest = withPeriod(scopeShape);

/** `POST /api/reports/queries/aiAgreement`: the Insights period and program inputs (AI scoring design, Query). */
// @spec AI-API-001
export const aiAgreementQueryRequest = withPeriod(scopeShape);

/** `POST /api/reports/queries/careNavigatorContext`: the Care Navigator context of one evaluation. */
export const careNavigatorContextQueryRequest = z.strictObject({ evaluationId: z.string().min(1) });

// ---------------------------------------------------------------------------
// Report definitions, runs and exports (slice 11; reporting design: Custom
// Report Builder, CSV Export; Query contracts). The definition schemas are
// structural: name length, period mixing, the builder allow-list, the chart
// rules and the MDATA references are `validateWorkingDraft`'s rules
// (src/domain/metrics/report.js), which reports them together with these.

/** Report definition statuses. */
// @spec RPT-DEF-003
export const REPORT_DEFINITION_STATUSES = Object.freeze(['draft', 'published', 'archived']);

/** The roles a report definition is published to. */
// @spec RPT-DEF-005
export const REPORT_AUDIENCES = Object.freeze(['qa_lead', 'ops_lead', 'program_director']);

/** The groupings a report definition takes (the metrics query's `target` is not one). */
// @spec RPT-DEF-012
export const REPORT_GROUP_BYS = Object.freeze(['none', 'program', 'care_navigator', 'qas', 'status', 'classification', 'encounter_type', 'rubric', 'week', 'month']);

/** Report chart types. */
// @spec RPT-DEF-014
export const REPORT_CHART_TYPES = Object.freeze(['table', 'metric_cards', 'classification_bar', 'bar', 'line']);

/** Report period kinds: fixed dates or a relative preset. */
// @spec RPT-DEF-011
export const REPORT_PERIOD_KINDS = Object.freeze(['fixed', 'relative']);

/** The export kinds, each `POST /api/exports/<kind>`. */
export const EXPORT_KINDS = Object.freeze(['evaluations', 'drilldown', 'report', 'sla-attempts']);

/** The status keys a report filter takes: every status except `draft`. */
const REPORT_STATUS_KEYS = EVALUATION_STATUSES.filter((status) => status !== 'draft');

/** A report period: `kind` plus the date or preset fields, whose combination `validateWorkingDraft` checks. */
const reportPeriod = z.strictObject({
  kind: z.enum(REPORT_PERIOD_KINDS),
  fromDate: z.string().optional(),
  toDate: z.string().optional(),
  preset: z.string().optional(),
});

/** The editable content of a report definition, and the content of each published version. */
// @spec RPT-DEF-004, RPT-DEF-005, RPT-DEF-006, RPT-DEF-008, RPT-DEF-011, RPT-DEF-012, RPT-DEF-013, RPT-DEF-014
export const workingDraftSchema = z.strictObject({
  name: z.string(),
  description: multilineText({ max: 1000 }).optional(),
  audience: z.enum(REPORT_AUDIENCES),
  filters: z.strictObject({
    programCodes: z.array(programCode),
    statuses: z.array(z.enum(REPORT_STATUS_KEYS)),
    classifications: z.array(z.enum(CLASSIFICATION_KEYS)),
    encounterTypeIds: z.array(z.string().min(1)),
    period: reportPeriod,
  }),
  groupBy: z.enum(REPORT_GROUP_BYS),
  metrics: z.array(z.strictObject({ key: z.string().min(1), params: params.default({}) })),
  chartType: z.enum(REPORT_CHART_TYPES),
});

/** One `publishedVersions[]` entry: append-only, its content a copy of the working draft. */
// @spec RPT-DEF-002, RPT-DEF-015
const publishedVersionSchema = z.strictObject({
  id: prefixedId('RPV'),
  publishedVersion,
  content: workingDraftSchema,
  catalogVersion: z.number().int().min(1),
  metricDefinitionVersions: z.record(z.string(), z.number().int().min(1)),
  publishedAtIso: isoInstant,
  publishedByUserId: userId,
});

/** A stored `reportDefinitions` record (DATA envelope, soft-deletable, `RPD-<ULID>`). */
// @spec RPT-DEF-001, RPT-DEF-003, RPT-DEF-004, RPT-DEF-015
export const reportDefinitionSchema = recordSchema(
  {
    status: z.enum(REPORT_DEFINITION_STATUSES),
    workingDraft: workingDraftSchema,
    publishedVersions: z.array(publishedVersionSchema),
  },
  { id: prefixedId('RPD'), softDelete: true },
);

const baseVersion = z.number().int().min(1);

/** The create body: `{ workingDraft }`. */
export const createReportDefinitionRequest = z.strictObject({ workingDraft: workingDraftSchema });

/** The record action bodies, keyed by action: `update` takes the whole working draft, the others only `baseVersion`. */
export const reportDefinitionActionRequests = Object.freeze({
  update: z.strictObject({ baseVersion, workingDraft: workingDraftSchema }),
  publish: z.strictObject({ baseVersion }),
  archive: z.strictObject({ baseVersion }),
  unarchive: z.strictObject({ baseVersion }),
  delete: z.strictObject({ baseVersion }),
  restore: z.strictObject({ baseVersion }),
});

/**
 * `POST /api/reports/queries/run`: `{ definitionId, publishedVersion? }` runs a
 * published version; `{ definition, previewAsUserId? }` previews a working draft.
 */
// @spec RPT-RUN-007
export const runReportRequest = z
  .strictObject({
    definitionId: definitionId.optional(),
    publishedVersion: publishedVersion.optional(),
    definition: workingDraftSchema.optional(),
    previewAsUserId: z.string().min(1).optional(),
  })
  .superRefine((body, ctx) => {
    const run = body.definitionId !== undefined;
    const preview = body.definition !== undefined;
    if (run === preview) ctx.addIssue({ code: 'custom', path: ['definitionId'], message: 'Give either definitionId to run a report or definition to preview one.' });
    if (body.publishedVersion !== undefined && !run) ctx.addIssue({ code: 'custom', path: ['publishedVersion'], message: 'Only a run of a saved definition takes publishedVersion.' });
    if (body.previewAsUserId !== undefined && !preview) ctx.addIssue({ code: 'custom', path: ['previewAsUserId'], message: 'Only a preview takes previewAsUserId.' });
  });

/** The minimum length of the reason for a full-identifier export, after trimming. */
const EXPORT_REASON_MIN = 10;

/** The fields every export body carries beside its selection. */
const exportShape = {
  includeMetadata: z.boolean().default(true),
  identifiers: z.enum(['masked', 'full']).default('masked'),
  reason: z.string().optional(),
};

/** `full` needs a reason of at least 10 characters after trimming; `masked` takes none. */
function exportReason(body, ctx) {
  if (body.identifiers === 'full' && (body.reason ?? '').trim().length < EXPORT_REASON_MIN) {
    ctx.addIssue({ code: 'custom', path: ['reason'], message: `Give a reason of at least ${EXPORT_REASON_MIN} characters for exporting full identifiers.` });
  }
  if (body.identifiers === 'masked' && body.reason !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['reason'], message: 'A reason is only given when exporting full identifiers.' });
  }
}

const MAX_EXPORT_IDS = 5000;

/** An All Evaluations list sort: a sort key, `-` first for descending. */
const evaluationSort = z.string().refine((value) => EVALUATION_SORT_KEYS.includes(value.replace(/^-/, '')), `Sort by one of: ${EVALUATION_SORT_KEYS.join(', ')}.`);

/** `POST /api/exports/evaluations`: `{ kind: "filter", filter, sort? }` or `{ kind: "ids", ids }`. */
// @spec RPT-EXPORT-002, RPT-EXPORT-006, RPT-EXPORT-007
export const evaluationsExportRequest = z
  .strictObject({
    kind: z.enum(['filter', 'ids']),
    filter: z.record(z.string(), z.union([z.string(), z.array(z.string())])).optional(),
    sort: evaluationSort.optional(),
    ids: z.array(z.string().min(1)).min(1).max(MAX_EXPORT_IDS).optional(),
    ...exportShape,
  })
  .superRefine((body, ctx) => {
    if (body.kind === 'ids') {
      if (body.ids === undefined) ctx.addIssue({ code: 'custom', path: ['ids'], message: 'List the evaluation IDs to export.' });
      else if (new Set(body.ids).size !== body.ids.length) ctx.addIssue({ code: 'custom', path: ['ids'], message: 'List each evaluation ID once.' });
      for (const name of ['filter', 'sort']) if (body[name] !== undefined) ctx.addIssue({ code: 'custom', path: [name], message: 'An export of chosen IDs takes no filter or sort.' });
    } else if (body.ids !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['ids'], message: 'A filter export takes no IDs.' });
    }
    exportReason(body, ctx);
  });

/** `POST /api/exports/drilldown`: the drill-down request without paging. */
// @spec RPT-EXPORT-003, RPT-EXPORT-006
export const drilldownExportRequest = z.strictObject({ ...drillTargetShape, ...exportShape }).superRefine((body, ctx) => {
  drillTargetRules(body, ctx);
  exportReason(body, ctx);
});

/** `POST /api/exports/report`: `{ definitionId, publishedVersion? }`. */
// @spec RPT-EXPORT-004, RPT-EXPORT-006
export const reportExportRequest = z.strictObject({ definitionId, publishedVersion: publishedVersion.optional(), ...exportShape }).superRefine(exportReason);

/** `POST /api/exports/sla-attempts`: the SLA compliance filters without paging. */
// @spec RPT-EXPORT-005, RPT-EXPORT-006
export const slaAttemptsExportRequest = withPeriod({
  ...scopeShape,
  stageTypes: z.array(z.enum(SLA_STAGE_TYPES)).optional(),
  outcomes: z.array(z.enum(SLA_OUTCOMES)).optional(),
  liveStates: z.array(z.enum(SLA_LIVE_STATES)).optional(),
  ...exportShape,
}).superRefine(exportReason);

/** The export body schema of each kind. */
export const exportRequests = Object.freeze({
  evaluations: evaluationsExportRequest,
  drilldown: drilldownExportRequest,
  report: reportExportRequest,
  'sla-attempts': slaAttemptsExportRequest,
});
