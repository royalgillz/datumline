// The report run query and the builder preview (reporting design: Custom
// Report Builder > Visibility and running, Report result; API Summary, Query
// contracts): `POST /api/reports/queries/run` with `{ definitionId,
// publishedVersion? }` runs a published version, `{ definition,
// previewAsUserId? }` previews an unsaved working draft for the
// Administrator. Both compute through `runReport` over the committed read
// view at the request's minute; neither writes anything.
//
// - `resolveRunVersion(ctx, { definitionId, publishedVersion })`: the version
//   a caller runs, with the run's errors, shared with the report-cell drill
//   and the report export.
// - `reportResultFor(ctx, { definitionId, publishedVersion })`: that
//   resolution plus the ReportResult with the caller's visibility.
// Test data only: this module holds no record and no PHI.
import { programsInView, runReport, validateWorkingDraft } from '../../../src/domain/metrics.js';
import { runReportRequest } from '../../../src/domain/schemas/reports.js';
import { AppError, invalidTransition } from '../../http/errors.js';

import { projectDefinitionFor, REPORT_DEFINITIONS } from './definitions.js';
import { checkBody } from './metrics.js';
import { reportChartText, reportSummaryText } from './reportCharts.js';

const invalid = (fields) => new AppError({ code: 'VALIDATION_FAILED', status: 422, message: 'Some values need attention.', fields });
const refused = (message) => new AppError({ code: 'FORBIDDEN', status: 403, message, details: { action: 'reports.run' } });

/**
 * The published version a caller runs: without `publishedVersion` the latest
 * version visible to the caller (the latest for the Administrator, otherwise
 * the latest whose `audience` is the caller's role). A definition the caller
 * cannot read, or a never-published one for a viewer, is `404 NOT_FOUND`; a
 * never-published one is `409 INVALID_TRANSITION` for the Administrator; a
 * version that does not exist or is not visible is `422` on
 * `publishedVersion`.
 * @param {{ view: object, actor: object }} ctx
 * @returns {{ definition: object, version: object, content: object, metricDefinitionVersions: object, isLatestPublishedVersion: boolean }}
 */
// @spec RPT-RUN-007, RPT-RUN-008, RPT-RUN-009, RPT-RUN-010, RPT-RUN-011, RPT-RUN-012, RPT-LIFE-012
export function resolveRunVersion({ view, actor }, { definitionId, publishedVersion }) {
  const record = view.get(REPORT_DEFINITIONS, definitionId) ?? null;
  const visible = projectDefinitionFor(actor, record);
  if (!visible) throw new AppError({ code: 'NOT_FOUND', status: 404, message: 'This report was not found.' });
  const versions = visible.publishedVersions ?? [];
  if (versions.length === 0) {
    throw invalidTransition(record, ['published', 'archived'], { message: 'This report has never been published, so it cannot run yet.' });
  }
  const version = publishedVersion === undefined ? versions.at(-1) : versions.find((entry) => entry.publishedVersion === publishedVersion);
  if (!version) throw invalid({ publishedVersion: 'Choose a published version of this report that you can see.' });
  return {
    definition: record,
    version,
    content: version.content,
    metricDefinitionVersions: version.metricDefinitionVersions,
    isLatestPublishedVersion: version.publishedVersion === record.publishedVersions.at(-1).publishedVersion,
  };
}

/**
 * `runReport` of `content` for `actor` at the request's minute, scoped to the actor's programs,
 * with each chart's headline and subtitle (`charts`), for a published run and a preview alike.
 * @spec RPT-RESULT-017, RPT-RESULT-019
 */
export function computeFor({ view, snapshot, timezone }, content, actor, metricDefinitionVersions) {
  const shared = snapshot();
  const result = runReport(content, shared, actor, { now: view.now, timezone, scope: { programCodes: programsInView({}, shared, actor) }, metricDefinitionVersions });
  return { ...result, charts: reportChartText(content, result), summary: reportSummaryText(content, result) };
}

/**
 * The ReportResult of a published version for the caller, with the
 * definition fields.
 * @returns {{ result: object, definition: object, version: object }}
 */
// @spec RPT-RESULT-001, RPT-RUN-014, IAM-APPLY-002
export function reportResultFor(ctx, { definitionId, publishedVersion }) {
  const resolved = resolveRunVersion(ctx, { definitionId, publishedVersion });
  const computed = computeFor(ctx, resolved.content, ctx.actor, resolved.metricDefinitionVersions);
  return {
    result: {
      definitionId: resolved.definition.id,
      publishedVersion: resolved.version.publishedVersion,
      isLatestPublishedVersion: resolved.isLatestPublishedVersion,
      definitionStatus: resolved.definition.status,
      ...computed,
    },
    definition: resolved.definition,
    version: resolved.version,
  };
}

/**
 * The builder preview: Administrator only; the draft passes the working-draft
 * rules (paths under `definition`); `previewAsUserId` names an active user
 * whose role is the draft's audience, and the preview then computes with that
 * user's visibility. Never audited.
 */
// @spec RPT-RUN-016, RPT-RUN-017, RPT-RUN-018, RPT-RUN-019, RPT-RUN-020
function previewResult(ctx, body, buildActor) {
  if (!ctx.actor?.capabilities?.has?.('masterdata.manage')) throw refused('Only an Administrator can preview a report draft.');
  const programs = ctx.view.list('programs', { includeDeleted: true }) ?? [];
  const checked = validateWorkingDraft(body.definition, { programs, encounterTypes: programs.flatMap((program) => program.encounterTypes ?? []) });
  const fields = Object.fromEntries(checked.fields.map(({ path, message }) => [path.replace(/^workingDraft/, 'definition'), message]));
  let actor = ctx.actor;
  if (body.previewAsUserId !== undefined) {
    const user = ctx.view.get('users', body.previewAsUserId) ?? null;
    if (!user || user.status !== 'active' || user.role !== body.definition.audience) {
      fields.previewAsUserId = 'Choose an active user whose role is the report audience.';
    } else {
      actor = buildActor(user, { sessionId: null, provider: null });
    }
  }
  if (Object.keys(fields).length > 0) throw invalid(fields);
  return { definitionId: null, publishedVersion: null, isLatestPublishedVersion: null, definitionStatus: null, ...computeFor(ctx, body.definition, actor, undefined) };
}

/**
 * `POST /api/reports/queries/run`.
 * @param {{ view, input, actor, meta, snapshot: () => object, timezone: string }} ctx
 * @param {{ buildActor: Function }} deps IAM's buildActor, for the preview user
 */
// @spec RPT-API-010, RPT-RUN-007, RPT-RUN-014, RPT-RUN-016, RPT-RUN-017, RPT-RESULT-004
export function runQuery(ctx, { buildActor }) {
  const body = checkBody(runReportRequest, ctx.input, () => ({}));
  const data = body.definition !== undefined ? previewResult(ctx, body, buildActor) : runFor(ctx, body);
  ctx.meta.nextChangeAtIso = data.nextChangeAtIso ?? null;
  return data;
}

function runFor(ctx, body) {
  if (!ctx.actor?.capabilities?.has?.('reports.read')) throw refused('Your role cannot run reports.');
  return reportResultFor(ctx, body).result;
}
