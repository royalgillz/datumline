// RPT's reporting module in the shared domain module (reporting design, Code
// modules; Decisions: Reporting module layout). This file is the only import
// path from outside `src/domain/metrics/`: the catalog, periods, values,
// populations, the engine (`computeMetrics`, `drillRows`), the drill-target
// codec, the re-exported EvaluationFilter codec, the custom report rules
// (`runReport`, `reportWarnings`, the builder allow-list and validation), the
// Insights chart objects
// (`chartFor`, `kpiTileFor`) and the generated summary text. The part files hold the
// code; the server, the client and the tests import from here.

/** The earlier-coaching `outcome` keys, which key UI-DS's EARLIER_COACHING_OUTCOME_LABELS. */
// @spec RPT-CONTEXT-011
export const EARLIER_COACHING_OUTCOMES = Object.freeze(['accepted_first_pass', 'accepted_after_return', 'in_progress', 'ended_by_reopening']);

export { decodeEvaluationFilter, encodeEvaluationFilter, EVALUATION_SORT_KEYS } from './evaluationFilter.js';
export { exactAgreement, KAPPA_BANDS, KAPPA_MIN_PAIRS, kappaBand, weightedKappa, withinOneAgreement } from './statistics.js';
export { CATALOG_VERSION, METRICS } from './metrics/catalog.js';
export {
  attemptDateKey,
  bucketKey,
  bucketsFor,
  buildComparison,
  caseOpeningDateKeys,
  caseResolutionDateKeys,
  closureDateKey,
  coachingReturnDateKey,
  comparisonPeriod,
  decisionDateKey,
  evaluationDateKey,
  PERIOD_PRESETS,
  periodBasisLabel,
  resolvePeriod,
  reviewCycleDateKey,
  selectInPeriod,
  trendWindow,
  workflowTransitions,
} from './metrics/periods.js';
export { describeMetricValue, drillFingerprint, METRIC_UNITS, metricValue, SMALL_SAMPLE_THRESHOLDS } from './metrics/values.js';
export { countedVersionOf, populationFor } from './metrics/populations.js';
export { computeMetrics, drillRows, EXCLUSION_DRILL_REASONS, LIVE_STATE_BUCKETS } from './metrics/engine.js';
export { decodeDrillTarget, encodeDrillTarget } from './metrics/drillTarget.js';
export {
  allowedMetricsFor,
  BUILDER_METRICS,
  deriveDefinitionState,
  drillReportCell,
  orderReportRows,
  REPORT_WARNING_MESSAGES,
  reportWarnings,
  runReport,
  validateWorkingDraft,
} from './metrics/report.js';
export { operationsTeam, SLA_QUEUE_AGING_BOUNDARIES_HOURS, SLA_QUEUE_AGING_BUCKETS } from './metrics/families/sla.js';
export { CHART_KEYS, chartFor, chartName, kpiTileFor, periodBands, programsInView, trendFigures } from './metrics/charts.js';
export { flowHeadline, groundTruthTitle, hasValue, needsAttention, summaryBottomLine, summaryBullets } from './metrics/summary.js';
