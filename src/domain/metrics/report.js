// The custom report rules of the reporting module (reporting design: Custom
// Report Builder: Report definition record, Validation, Builder metrics, Row
// order, Report result). Re-exported through `src/domain/metrics.js`.
//
// - `BUILDER_METRICS`, `allowedMetricsFor(groupBy)`: the builder allow-list.
// - `validateWorkingDraft(draft, { programs, encounterTypes, catalog, forPublish })`:
//   every structural and rule failure of a working draft together, as
//   `{ ok, fields: [{ path, code, message }] }` with paths under
//   `workingDraft`. Name uniqueness needs the store and is the server's.
// - `deriveDefinitionState(record)`: `latestPublishedVersion` and
//   `hasUnpublishedChanges`.
// - `runReport(content, snapshot, actor, { now, timezone, scope, metricDefinitionVersions })`:
//   the ReportResult of a published version's content (or a builder draft),
//   the one computation the preview, the view, the drill-down and the export
//   share. `snapshot` adds MDATA's `programs` and `careNavigators` to the
//   reporting snapshot; `scope` `{ programCodes }` is the viewer's program
//   scope the service passes in (absent: the snapshot's visibility alone).
// - `drillReportCell(content, target, snapshot, actor, { now, timezone, scope })`:
//   every row behind one part of a report cell, from the same request
//   `runReport` computes the cell with.
// - `orderReportRows(groupBy, rows, names)`: the fixed row order.
// - `reportWarnings(content, { catalog, programs, encounterTypes, scope, metricDefinitionVersions })`
//   and `REPORT_WARNING_MESSAGES`, the fixed message template of each code.
//
// Pure: no clock, no I/O.
import { CLASSIFICATION_KEYS, PRODUCT_NAME, SLA_STAGE_TYPES } from '../constants.js';
import { workingDraftSchema } from '../schemas/reports.js';
import { validate } from '../schemas/validate.js';

import { CATALOG_VERSION, METRICS } from './catalog.js';
import { computeReport, drillReportRows, orderReportRows } from './engine.js';
import { PERIOD_PRESETS } from './periods.js';

export { orderReportRows };

// ---------------------------------------------------------------------------
// Builder metrics

const PERIOD_GROUPING_METRICS = Object.freeze([
  'evaluations.submitted',
  'quality.evaluations',
  'quality.awaiting_validation',
  'quality.avg_score',
  'quality.classification_mix',
  'quality.meets_rate',
  'quality.red_flag_rate',
  'quality.red_flag_occurrences',
  'quality.critical_failure_rate',
  'quality.critical_failure_occurrences',
  'review.decisions',
  'review.escalation_rate',
  'review.return_rate',
  'coaching.first_pass_acceptance',
  'coaching.returns',
  'submission.time_to_submit',
  'sla.attempts',
  'sla.finalized_compliance',
  'sla.compliance_incl_open',
  'sla.median_duration',
  'recur.opened',
  'recur.resolved',
]);

const CLASSIFICATION_METRICS = Object.freeze([
  'quality.evaluations',
  'quality.avg_score',
  'quality.red_flag_rate',
  'quality.red_flag_occurrences',
  'quality.critical_failure_rate',
  'quality.critical_failure_occurrences',
]);

const PERSON_AND_TYPE_METRICS = Object.freeze([...CLASSIFICATION_METRICS, 'quality.classification_mix', 'quality.meets_rate']);

/** The Builder metrics table: the metric keys the builder offers for each `groupBy`. */
// @spec RPT-BUILD-001, RPT-BUILD-002, RPT-BUILD-003, RPT-BUILD-004, RPT-BUILD-005, RPT-BUILD-006, RPT-BUILD-007, RPT-BUILD-008
export const BUILDER_METRICS = Object.freeze({
  none: PERIOD_GROUPING_METRICS,
  program: PERIOD_GROUPING_METRICS,
  week: PERIOD_GROUPING_METRICS,
  month: PERIOD_GROUPING_METRICS,
  care_navigator: PERSON_AND_TYPE_METRICS,
  encounter_type: PERSON_AND_TYPE_METRICS,
  classification: CLASSIFICATION_METRICS,
  qas: Object.freeze(['evaluations.submitted', 'quality.evaluations', 'quality.avg_score', 'review.return_rate', 'submission.time_to_submit']),
  status: Object.freeze(['evaluations.submitted']),
  rubric: Object.freeze(['rubric.avg_rating', 'rubric.rated_count', 'rubric.na_count']),
});

/** The metric keys the builder offers for a grouping (none for an unknown grouping). */
export function allowedMetricsFor(groupBy) {
  return Object.hasOwn(BUILDER_METRICS, groupBy) ? BUILDER_METRICS[groupBy] : [];
}

// ---------------------------------------------------------------------------
// Validation

const NAME_MIN = 3;
const NAME_MAX = 80;
const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;
const isRealDateKey = (value) => DATE_KEY_RE.test(value) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
const RELATIVE_PRESETS = PERIOD_PRESETS.filter((preset) => preset !== 'custom');

/** The values each builder metric parameter takes; `rubricCode` comes from the row of a rubric grouping. */
const PARAM_VALUES = Object.freeze({
  classification: CLASSIFICATION_KEYS,
  stageType: SLA_STAGE_TYPES,
  statistic: Object.freeze(['median', 'mean']),
});

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** The failure message of a period, or null when it is valid (fixed: dates, either empty, ordered, no preset; relative: a preset other than custom, no dates). */
function periodProblem(period) {
  if (!isPlainObject(period)) return null;
  if (period.kind === 'fixed') {
    if (period.preset !== undefined) return 'A fixed period takes dates, not a preset.';
    const bounds = [period.fromDate, period.toDate];
    if (bounds.some((bound) => typeof bound !== 'string' || (bound !== '' && !isRealDateKey(bound)))) return 'Use dates in the form YYYY-MM-DD, or leave one empty.';
    if (bounds.every((bound) => bound !== '') && period.fromDate > period.toDate) return 'Choose an end date on or after the start date.';
    return null;
  }
  if (period.kind === 'relative') {
    if (period.fromDate !== undefined || period.toDate !== undefined) return 'A relative period takes a preset, not dates.';
    if (!RELATIVE_PRESETS.includes(period.preset)) return `Use one of: ${RELATIVE_PRESETS.join(', ')}.`;
  }
  return null;
}

/** The failures of one metric's params: each unknown, missing or out-of-domain parameter. */
function paramProblems(key, params, groupBy, catalog) {
  const fields = [];
  const named = catalog[key].params.filter((name) => !(groupBy === 'rubric' && name === 'rubricCode'));
  const given = isPlainObject(params) ? params : {};
  for (const name of Object.keys(given)) {
    if (!named.includes(name)) {
      const message = name === 'rubricCode' ? 'The rubric grouping gives each row its rubric code.' : `${key} takes ${named.length > 0 ? `only ${named.join(', ')}` : 'no parameters'}.`;
      fields.push([`params.${name}`, 'invalid_param', message]);
    }
  }
  for (const name of named) {
    const value = given[name];
    if (value === undefined || value === '') fields.push([`params.${name}`, 'invalid_param', `${key} needs ${name}.`]);
    else if (PARAM_VALUES[name] && !PARAM_VALUES[name].includes(value)) fields.push([`params.${name}`, 'invalid_param', `Use one of: ${PARAM_VALUES[name].join(', ')}.`]);
  }
  return fields;
}

/**
 * Every failure of a working draft together: the structure (strict schema,
 * enumerated values), then the rules. `programs` are MDATA program records
 * (`id` the code), `encounterTypes` their entries; Inactive ones are
 * accepted. `forPublish` requires at least one metric.
 * @returns {{ ok: boolean, fields: Array<{ path: string, code: string, message: string }> }}
 */
// @spec RPT-VALID-001, RPT-VALID-002, RPT-VALID-003, RPT-VALID-004, RPT-VALID-006, RPT-VALID-007, RPT-VALID-008, RPT-VALID-009, RPT-VALID-010, RPT-VALID-011, RPT-VALID-012, RPT-VALID-013, RPT-VALID-014, RPT-VALID-015, RPT-VALID-016, RPT-VALID-017, RPT-VALID-018
export function validateWorkingDraft(draft, { programs = [], encounterTypes = [], catalog = METRICS, forPublish = false } = {}) {
  const found = new Map();
  const fail = (path, code, message) => {
    const full = path === '' ? 'workingDraft' : `workingDraft.${path}`;
    if (!found.has(full)) found.set(full, { path: full, code, message });
  };
  for (const [path, message] of Object.entries(validate(workingDraftSchema, draft).fields)) fail(path, 'invalid_shape', message);

  const d = isPlainObject(draft) ? draft : {};
  const filters = isPlainObject(d.filters) ? d.filters : {};
  if (typeof d.name === 'string' && (d.name.trim().length < NAME_MIN || d.name.trim().length > NAME_MAX)) {
    fail('name', 'name_length', `Use ${NAME_MIN} to ${NAME_MAX} characters.`);
  }
  const period = periodProblem(filters.period);
  if (period) fail('filters.period', 'invalid_period', period);

  const programCodes = new Set(programs.map((p) => p.id));
  if (Array.isArray(filters.programCodes)) {
    filters.programCodes.forEach((code, i) => {
      if (!programCodes.has(code)) fail(`filters.programCodes.${i}`, 'unknown_program', 'No program has this code.');
    });
  }
  const encounterTypeIds = new Set(encounterTypes.map((t) => t.id));
  if (Array.isArray(filters.encounterTypeIds)) {
    filters.encounterTypeIds.forEach((id, i) => {
      if (!encounterTypeIds.has(id)) fail(`filters.encounterTypeIds.${i}`, 'unknown_encounter_type', 'No program lists this encounter type.');
    });
  }

  const metrics = Array.isArray(d.metrics) ? d.metrics : [];
  const groupBy = Object.hasOwn(BUILDER_METRICS, d.groupBy) ? d.groupBy : null;
  if (forPublish && Array.isArray(d.metrics) && metrics.length === 0) fail('metrics', 'metrics_required', 'Add at least one metric before publishing.');
  const seen = new Set();
  metrics.forEach((metric, i) => {
    if (!isPlainObject(metric) || typeof metric.key !== 'string' || metric.key === '') return;
    if (!Object.hasOwn(catalog, metric.key)) {
      fail(`metrics.${i}.key`, 'unknown_metric', 'Use a metric key of the catalog.');
      return;
    }
    if (groupBy === null) return;
    if (!allowedMetricsFor(groupBy).includes(metric.key)) {
      fail(`metrics.${i}.key`, 'metric_not_offered', `${metric.key} is not offered for this grouping.`);
      return;
    }
    for (const [path, code, message] of paramProblems(metric.key, metric.params, groupBy, catalog)) fail(`metrics.${i}.${path}`, code, message);
    const identity = JSON.stringify([metric.key, Object.entries(isPlainObject(metric.params) ? metric.params : {}).sort()]);
    if (seen.has(identity)) fail(`metrics.${i}`, 'duplicate_metric', 'This metric is already in the report.');
    seen.add(identity);
  });

  const chartType = d.chartType;
  if (chartType === 'line' && groupBy !== null && groupBy !== 'week' && groupBy !== 'month') fail('chartType', 'chart_grouping', 'A line chart needs a week or month grouping.');
  if (chartType === 'metric_cards' && groupBy !== null && groupBy !== 'none') fail('chartType', 'chart_grouping', 'Metric cards need no grouping.');
  if ((groupBy === 'care_navigator' || groupBy === 'qas') && typeof chartType === 'string' && chartType !== 'table') fail('chartType', 'chart_grouping', 'Reports by person show as a table.');
  if (chartType === 'classification_bar' && !metrics.some((m) => m?.key === 'quality.classification_mix')) fail('metrics', 'chart_metric', 'A classification bar needs the classification mix metric.');

  const fields = [...found.values()];
  return { ok: fields.length === 0, fields };
}

// ---------------------------------------------------------------------------
// Derived state

/** Plain JSON with object keys sorted at every level, for order-independent equality. */
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.keys(value)
        .filter((key) => value[key] !== undefined)
        .sort()
        .map((key) => [key, canonical(value[key])]),
    );
  }
  return value;
}

const sameContent = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

/** The published version entry with the highest number, or null. */
function latestVersionOf(record) {
  return (record?.publishedVersions ?? []).reduce((latest, entry) => (latest === null || entry.publishedVersion > latest.publishedVersion ? entry : latest), null);
}

/**
 * `latestPublishedVersion` (the highest `publishedVersion`, or null) and
 * `hasUnpublishedChanges` (the working draft differs from the latest published
 * content by deep equality; true while nothing is published).
 */
// @spec RPT-DEF-017, RPT-DEF-018
export function deriveDefinitionState(record) {
  const latest = latestVersionOf(record);
  return {
    latestPublishedVersion: latest?.publishedVersion ?? null,
    hasUnpublishedChanges: latest === null || !sameContent(record.workingDraft, latest.content),
  };
}

// ---------------------------------------------------------------------------
// Warnings

/** The fixed message of each warning code, from its `details` (and the catalog for a metric label). */
// @spec RPT-RESULT-016
export const REPORT_WARNING_MESSAGES = Object.freeze({
  metric_retired: ({ key }) => `${key} is no longer a ${PRODUCT_NAME} metric, so its column shows no figures. Edit and republish this report.`,
  metric_redefined: ({ key }, catalog = METRICS) =>
    `${catalog[key]?.label ?? key} is now computed with a newer definition than the one this version was published with. Review the report and republish it.`,
  program_unavailable: ({ programCodes }) => `Programs no longer in ${PRODUCT_NAME} contribute no rows: ${programCodes.join(', ')}.`,
  encounter_type_unavailable: ({ encounterTypeIds }) => `Encounter types removed from their program match no evaluations (${encounterTypeIds.length}).`,
  programs_outside_scope: ({ count }) => `Programs outside your programs contribute nothing (${count}).`,
});

/**
 * What changed since the version was published, as `[{ code, message,
 * details }]` in the warning table's order. `programs` and `encounterTypes`
 * null skip the master-data checks; `scope` absent skips the scope check;
 * `metricDefinitionVersions` absent (a builder preview) raises no
 * `metric_redefined`.
 */
// @spec RPT-RESULT-007, RPT-RESULT-008, RPT-RESULT-009, RPT-RESULT-010, RPT-RESULT-011, RPT-RESULT-012, RPT-RESULT-016
export function reportWarnings(content, { catalog = METRICS, programs = null, encounterTypes = null, scope = null, metricDefinitionVersions = null } = {}) {
  const warnings = [];
  const warn = (code, details) => warnings.push({ code, message: REPORT_WARNING_MESSAGES[code](details, catalog), details });
  const keys = [...new Set((content.metrics ?? []).map((m) => m.key))];
  for (const key of keys) if (!Object.hasOwn(catalog, key)) warn('metric_retired', { key });
  if (metricDefinitionVersions) {
    for (const key of keys) {
      const recorded = metricDefinitionVersions[key];
      if (Object.hasOwn(catalog, key) && recorded !== undefined && recorded !== catalog[key].definitionVersion) warn('metric_redefined', { key });
    }
  }
  const listed = content.filters?.programCodes ?? [];
  const known = programs === null ? () => true : (code) => programs.some((p) => p.id === code);
  const unknownPrograms = listed.filter((code) => !known(code));
  if (unknownPrograms.length > 0) warn('program_unavailable', { programCodes: unknownPrograms });
  if (encounterTypes !== null) {
    const ids = new Set(encounterTypes.map((t) => t.id));
    const removed = (content.filters?.encounterTypeIds ?? []).filter((id) => !ids.has(id));
    if (removed.length > 0) warn('encounter_type_unavailable', { encounterTypeIds: removed });
  }
  if (Array.isArray(scope?.programCodes)) {
    const outside = listed.filter((code) => known(code) && !scope.programCodes.includes(code));
    if (outside.length > 0) warn('programs_outside_scope', { count: outside.length });
  }
  return warnings;
}

// ---------------------------------------------------------------------------
// Running

/** The period inputs of a definition period: a fixed period as `custom` dates (an empty bound open), a relative one as its preset. */
function periodRequest(period) {
  if (period?.kind === 'relative') return { preset: period.preset };
  return { preset: 'custom', fromDate: period?.fromDate || undefined, toDate: period?.toDate || undefined };
}

/** `filtersApplied.period`: the definition's period with its resolved date keys and anchoring zone. */
function appliedPeriod(period, resolved) {
  const base = period?.kind === 'relative' ? { kind: 'relative', preset: period.preset, fromDate: null, toDate: null } : { kind: 'fixed', fromDate: period?.fromDate ?? '', toDate: period?.toDate ?? '' };
  return { ...base, resolvedFromDate: resolved.fromDate, resolvedToDate: resolved.toDate, timezone: resolved.timezone };
}

/** The current name of each group key, resolved by ID; the engine's label otherwise. */
function groupNames(groupBy, rows, snapshot) {
  const byId = (records, field) => new Map((records ?? []).map((r) => [r.id, r[field]]));
  const lookup = {
    program: () => byId(snapshot.programs, 'name'),
    care_navigator: () => byId(snapshot.careNavigators, 'name'),
    qas: () => byId(snapshot.users, 'name'),
    encounter_type: () => byId((snapshot.programs ?? []).flatMap((p) => p.encounterTypes ?? []), 'label'),
  }[groupBy];
  const names = lookup ? lookup() : new Map();
  return Object.fromEntries(
    rows.map((row) => {
      if (groupBy === 'rubric') return [row.groupKey, row.metrics.find((m) => typeof m.label === 'string')?.label ?? row.groupLabel];
      return [row.groupKey, names.get(row.groupKey) ?? row.groupLabel];
    }),
  );
}

/** For each exclusion reason, the most records any column excludes for it (columns over one population exclude the same records). */
function excludedOf(values) {
  const excluded = {};
  for (const value of values) {
    for (const [reason, count] of Object.entries(value.excluded ?? {})) excluded[reason] = Math.max(excluded[reason] ?? 0, count);
  }
  return excluded;
}

/**
 * The engine request of a report's content for one viewer: the period, the
 * listed programs that exist and lie in `scope` (or the scope when none is
 * listed), the evaluation filters with removed encounter types dropped (so a
 * list of only removed types matches nothing), and the metrics still in the
 * catalog.
 */
function reportRequestOf(content, snapshot, scope) {
  const filters = content.filters ?? {};
  const programs = Array.isArray(snapshot.programs) ? snapshot.programs : null;
  const encounterTypes = programs === null ? null : programs.flatMap((p) => p.encounterTypes ?? []);
  const scopeCodes = Array.isArray(scope?.programCodes) ? [...scope.programCodes] : null;
  const listedPrograms = filters.programCodes ?? [];
  const knownProgram = (code) => programs === null || programs.some((p) => p.id === code);
  const programCodes =
    listedPrograms.length > 0 ? listedPrograms.filter((code) => knownProgram(code) && (scopeCodes === null || scopeCodes.includes(code))) : scopeCodes;
  const listedTypes = filters.encounterTypeIds ?? [];
  const typeIds = encounterTypes === null ? null : new Set(encounterTypes.map((t) => t.id));
  const encounterTypeIds = listedTypes.length > 0 ? listedTypes.filter((id) => typeIds === null || typeIds.has(id)) : null;
  const request = {
    metrics: (content.metrics ?? []).filter((m) => Object.hasOwn(METRICS, m.key)).map((m) => ({ key: m.key, params: m.params ?? {} })),
    ...periodRequest(filters.period),
    programCodes,
    groupBy: content.groupBy,
    selection: { statuses: filters.statuses ?? [], classifications: filters.classifications ?? [], encounterTypeIds },
  };
  return { request, programs, encounterTypes, scopeCodes };
}

/**
 * The ReportResult of a definition version's content for one viewer at
 * `now`: `totals[i]` and `rows[].metrics[i]` are the figure of
 * `content.metrics[i]`, each on its own catalog period basis; rows, totals
 * and exclusions come after the scope; a retired metric's cells are
 * `METRIC_RETIRED` errors; an unknown program contributes nothing and a
 * removed encounter type matches nothing. The service adds the definition
 * fields (`definitionId`, `publishedVersion`, `isLatestPublishedVersion`,
 * `definitionStatus`).
 */
// @spec RPT-RESULT-001, RPT-RESULT-002, RPT-RESULT-003, RPT-RESULT-005, RPT-RESULT-006, RPT-RESULT-014, RPT-RUN-014, RPT-PERIOD-018, RPT-POP-002, RPT-CALC-001, RPT-BUILD-009, RPT-BUILD-010, RPT-BUILD-013, RPT-PERIOD-001, RPT-DEF-007, IAM-APPLY-002
export function runReport(content, snapshot, actor, { now, timezone, scope, metricDefinitionVersions } = {}) {
  const filters = content.filters ?? {};
  const { request, programs, encounterTypes, scopeCodes } = reportRequestOf(content, snapshot, scope);
  const warnings = reportWarnings(content, { catalog: METRICS, programs, encounterTypes, scope: scopeCodes ? { programCodes: scopeCodes } : null, metricDefinitionVersions });
  const computed = computeReport(request, snapshot, actor, { now, timezone });

  const cellsOf = (values) => {
    let next = 0;
    return (content.metrics ?? []).map((m) =>
      Object.hasOwn(METRICS, m.key)
        ? values[next++]
        : { key: m.key, params: m.params ?? {}, error: { code: 'METRIC_RETIRED', message: REPORT_WARNING_MESSAGES.metric_retired({ key: m.key }), details: { key: m.key } } },
    );
  };
  const grouped = computed.rows ?? [];
  const names = groupNames(content.groupBy, grouped, snapshot);
  const rows = orderReportRows(
    content.groupBy,
    grouped.map((row) => ({ groupKey: String(row.groupKey), groupLabel: String(names[row.groupKey] ?? row.groupKey), metrics: cellsOf(row.metrics) })),
    names,
  );

  return {
    asOfIso: computed.asOfIso,
    nextChangeAtIso: computed.nextChangeAtIso,
    catalogVersion: CATALOG_VERSION,
    scope: { programCodes: scopeCodes },
    period: computed.period,
    filtersApplied: {
      programCodes: [...(filters.programCodes ?? [])],
      statuses: [...(filters.statuses ?? [])],
      classifications: [...(filters.classifications ?? [])],
      encounterTypeIds: [...(filters.encounterTypeIds ?? [])],
      period: appliedPeriod(filters.period, computed.period),
    },
    groupBy: content.groupBy,
    rows,
    totals: cellsOf(computed.values),
    excluded: excludedOf(computed.values),
    warnings,
  };
}

/**
 * Every row behind one part of a report cell, recomputed at `now` (the
 * cell's `asOfIso`) with the same request `runReport` computed the cell
 * with: `target` is `{ key, params, part, group?, groupKey? }`, `groupKey`
 * the cell's row (absent for a totals cell). The rows' count equals the
 * cell's numerator, denominator or n for the part.
 */
// @spec RPT-DRILL-038, RPT-RESULT-006, RPT-RESULT-015
export function drillReportCell(content, target, snapshot, actor, { now, timezone, scope } = {}) {
  const { request } = reportRequestOf(content, snapshot, scope);
  return drillReportRows(request, target, snapshot, actor, { now, timezone });
}
