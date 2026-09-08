// The `rpt` component (reporting design: API Summary, Query contracts,
// Computation and Delivery; Decisions: Pure module entry points). It
// registers the reporting queries on collection `reports` through DATA's
// `platform.query` and no action:
//   - `metrics` (`POST /api/reports/queries/metrics`);
//   - `drilldown` (`POST /api/reports/queries/drilldown`);
//   - `insights` (`POST /api/reports/queries/insights`): one Insights page;
//   - `slaAttempts` (`POST /api/reports/queries/slaAttempts`): the SLA
//     compliance view;
//   - `careNavigatorOverview` and `careNavigatorProfile`: the Care Navigator
//     views;
//   - `careNavigatorContext`: the evaluation page's Care Navigator context
//     strip for one evaluation;
//   - `aiAgreement` (`POST /api/reports/queries/aiAgreement`): AI ratings against the
//     validated manual ratings of closed evaluations (AI scoring design);
//   - `run` (`POST /api/reports/queries/run`): a published report version, or
//     the Administrator's builder preview of a working draft.
// It also registers the `reportDefinitions` collection (`RPD-<ULID>`, the
// `RPV` published version elements, `publishedVersions` append-only), its
// create and six lifecycle actions, each declared `masterdata.manage` inside
// `register`, the definition read routes, and the CSV export routes of
// server/services/reports/exports.js (`POST /api/exports/<kind>`).
// Each request computes over the committed read view: the snapshot the pure
// reporting module reads is built from it per request, with IAM's `canSee`
// and `project` bound in, and the viewer zone is the organization's
// `settings.organization.timezone`. Every query shares one process-wide
// result cache.
//
// The queries register no platform schema: their strict bodies
// (src/domain/schemas/reports.js) and the catalog checks run together in
// the handler, so one 422 lists every failing path (Query contracts).
// Test data only: this module holds no record and no PHI.
import { DEFAULT_TIMEZONE } from '../../src/domain/constants.js';
import { reportDefinitionSchema } from '../../src/domain/schemas/reports.js';
import { aiAgreementQuery } from '../services/ai/agreement.js';
import { scorerFromEnv } from '../services/ai/scorer.js';
import { listEvaluationRows } from '../services/evaluations/list.js';
import { createResultCache } from '../services/reports/cache.js';
import { careNavigatorContextQuery, careNavigatorOverviewQuery, careNavigatorProfileQuery } from '../services/reports/careNavigators.js';
import { DEFINITION_ACTIONS, definitionRoutes, REPORT_DEFINITIONS } from '../services/reports/definitions.js';
import { drilldownQuery } from '../services/reports/drilldown.js';
import { registerExportRoutes } from '../services/reports/exports.js';
import { insightsQuery } from '../services/reports/insights.js';
import { metricsQuery } from '../services/reports/metrics.js';
import { runQuery } from '../services/reports/run.js';
import { slaAttemptsQuery } from '../services/reports/slaAttempts.js';

const RPT_OWNER = 'RPT';

/** The record collections the reporting snapshot carries. */
const SNAPSHOT_COLLECTIONS = Object.freeze(['evaluations', 'recurrenceCases', 'users', 'programCalendars', 'rubrics', 'careNavigators', 'programs']);

/**
 * `fn(actor, collection, record)` answered once per record, collection and
 * reader within one snapshot: a page computes many figures over the same
 * records, and the read view does not change under a snapshot.
 */
function perRecord(fn) {
  const memo = new WeakMap();
  return (actor, collection, record) => {
    if (!record || typeof record !== 'object') return fn(actor, collection, record);
    if (!memo.has(record)) memo.set(record, new Map());
    const answers = memo.get(record);
    const key = `${collection}|${actor?.userId}|${actor?.role}`;
    if (!answers.has(key)) answers.set(key, fn(actor, collection, record));
    return answers.get(key);
  };
}

/**
 * The report definitions: the collection, its prefixes, the create and the
 * six lifecycle actions, each declared `masterdata.manage` with no
 * responsibility predicate (an assembly without IAM declares nothing).
 */
// @spec RPT-DEF-001, RPT-DEF-002, RPT-DEF-015, RPT-DEF-016, RPT-API-008, RPT-API-009, RPT-LIFE-013, RPT-LIFE-014, DATA-SEAM-014
function registerDefinitions(platform) {
  platform.prefix('RPD', { owner: RPT_OWNER, record: 'Report definition' });
  platform.prefix('RPV', { owner: RPT_OWNER, record: 'Report definition published version' });
  platform.collection(REPORT_DEFINITIONS, {
    owner: RPT_OWNER,
    schema: reportDefinitionSchema,
    idKind: 'RPD',
    softDelete: true,
    restoreAction: 'restore',
    appendOnly: false,
    appendOnlyArrays: ['publishedVersions'],
    naturalKeys: [],
    references: {},
    // RPT serves its own reads: the role projection, the latest-version list rule and needsReview.
    reads: false,
  });
  platform.errorCodes(RPT_OWNER, [{ code: 'NOTHING_TO_PUBLISH', status: 409 }, { code: 'EXPORT_TOO_LARGE', status: 422 }]);
  // The bodies are checked in the handlers, so one 422 lists every failing path.
  for (const { name, kind, handler } of DEFINITION_ACTIONS) platform.action({ collection: REPORT_DEFINITIONS, name, kind, schema: null, handler });
  const declarePermissions = platform.use('iam.declarePermissions');
  if (typeof platform.provided !== 'function' || platform.provided('iam.declarePermissions')) {
    declarePermissions(DEFINITION_ACTIONS.map(({ name }) => ({ action: `${REPORT_DEFINITIONS}.${name}`, capability: 'masterdata.manage', responsibility: null })));
  }
}

/**
 * @param {ReturnType<typeof import('../registry.js').createRegistry>} platform
 * @param {{ exportLimitRows?: number, scorer?: object }} [options] the export row limit (a test seam; default EXPORT_LIMIT_ROWS) and the AI scorer (default: chosen from DL_AI_API_KEY and DL_AI_MODEL)
 */
// @spec AI-SELECT-001, AI-SELECT-002, AI-SELECT-003, AI-API-001
// @spec RPT-API-001, RPT-API-002, RPT-API-003, RPT-API-004, RPT-API-005, RPT-API-006, RPT-API-007, RPT-API-010, RPT-API-011, RPT-API-014, RPT-CALC-001, RPT-CALC-003
export function register(platform, { exportLimitRows, scorer = scorerFromEnv(process.env) } = {}) {
  const iam = { canSee: platform.use('iam.canSee'), project: platform.use('iam.project'), buildActor: platform.use('iam.buildActor') };
  registerDefinitions(platform);
  let services = null;
  platform.routes((router, bound) => {
    services = bound;
    definitionRoutes(router, bound);
  }, { public: false });
  const cache = createResultCache();

  /** The handler context every reporting query shares. */
  // @spec RPT-INSTANT-007, RPT-PERIOD-015
  function contextOf(view, { input, actor, meta, requestId }) {
    const repo = services?.repo;
    return {
      view,
      input,
      actor,
      meta,
      requestId: requestId ?? null,
      logger: services?.logger,
      cache,
      storeEpoch: repo?.storeEpoch() ?? null,
      storeRev: repo?.storeRev() ?? null,
      timezone: view.get('settings', 'settings')?.organization?.timezone ?? DEFAULT_TIMEZONE,
      // A fresh snapshot object per computation: the pure module caches per snapshot and never mutates it.
      snapshot: () => ({
        // Soft-deleted drafts included: their SLA attempts count for the leads and drill as "deleted draft" rows (RPT-POP-023, RPT-DRILL-005, RPT-DRILL-020); every evaluation population drops them through IAM visibility.
        ...Object.fromEntries(SNAPSHOT_COLLECTIONS.map((collection) => [collection, view.list(collection, collection === 'evaluations' ? { includeDeleted: true } : {})])),
        storeEpoch: repo?.storeEpoch() ?? null,
        storeRev: repo?.storeRev() ?? null,
        // The organization settings: the weekly brief header names the organization.
        settings: view.get('settings', 'settings') ?? null,
        auditEvents: [],
        canSee: perRecord((actorArg, collection, record) => iam.canSee(actorArg, collection, record, view)),
        project: perRecord((actorArg, collection, record) => iam.project(collection, record, actorArg, {})),
      }),
    };
  }

  platform.query({ collection: 'reports', name: 'metrics', handler: (view, context) => metricsQuery(contextOf(view, context)) });
  platform.query({ collection: 'reports', name: 'drilldown', handler: (view, context) => drilldownQuery(contextOf(view, context)) });
  platform.query({ collection: 'reports', name: 'insights', handler: (view, context) => insightsQuery(contextOf(view, context)) });
  platform.query({ collection: 'reports', name: 'slaAttempts', handler: (view, context) => slaAttemptsQuery(contextOf(view, context)) });
  platform.query({ collection: 'reports', name: 'careNavigatorOverview', handler: (view, context) => careNavigatorOverviewQuery(contextOf(view, context)) });
  platform.query({ collection: 'reports', name: 'careNavigatorProfile', handler: (view, context) => careNavigatorProfileQuery(contextOf(view, context)) });
  platform.query({ collection: 'reports', name: 'careNavigatorContext', handler: (view, context) => careNavigatorContextQuery(contextOf(view, context)) });
  platform.query({ collection: 'reports', name: 'run', handler: (view, context) => runQuery(contextOf(view, context), { buildActor: iam.buildActor }) });
  platform.query({ collection: 'reports', name: 'aiAgreement', handler: (view, context) => aiAgreementQuery(contextOf(view, context), scorer) });

  // EVAL's list pipeline is looked up at call time: an assembly without EVAL uses its exported function.
  const listEvaluations = (...args) => (platform.provided?.('eval.listEvaluations') ?? listEvaluationRows)(...args);
  registerExportRoutes(platform, { exportLimitRows, contextOf, listEvaluations, organizationSettings: platform.use('mdata.organizationSettings') });
}

/**
 * An assembly entry `{ key: 'rpt', register }` whose exports use `exportLimitRows`
 * (the seam that reaches EXPORT_TOO_LARGE without a 50,000-row store).
 * @param {{ exportLimitRows?: number }} [options]
 */
export function createRptComponent({ exportLimitRows } = {}) {
  return Object.freeze({ key: 'rpt', register: (platform) => register(platform, { exportLimitRows }) });
}
