// Report definition and report result fixtures, and the App harness, for the
// client tests of the slice-11 report screens (sub-slice 11b, areas B5 to B7
// and B14; decisions G277 to G282 in docs/research/slice11/decisions-11.md).
//
//   definitionFixture(options)        one report definition as the
//                                     Administrator reads it: the DATA
//                                     envelope, `status`, `workingDraft`,
//                                     `publishedVersions[]` and the derived
//                                     `latestPublishedVersion`,
//                                     `hasUnpublishedChanges` and `needsReview`
//                                     (reporting design, Report definition
//                                     record; RPT-RESULT-013).
//   projectDefinitionFor(role, def)   the read a role receives: the record
//                                     itself for the Administrator; for an
//                                     audience role the published versions
//                                     naming that role, no `workingDraft` and
//                                     no `needsReview` (Visibility and
//                                     running), or null when none names it.
//   definitionListFixture(role)       the definitions the fake server knows,
//                                     projected for `role`: a never-published
//                                     draft, a published definition with
//                                     unpublished changes at version 2, a
//                                     published definition that needs review,
//                                     an archived one, a deleted draft and one
//                                     definition per other audience role. The
//                                     fake applies `status` and
//                                     `includeDeleted` per request.
//   REPORT_DEFINITIONS_FIXTURE        the same definitions by key, unprojected.
//   metricValueFixture(options)       one MetricValue (The MetricValue contract).
//   reportResultFixture(options)      one ReportResult (Report result) for a
//                                     grouping and chart type, with optional
//                                     warnings and rows.
//   reportRunBody(result)             the `{ data, meta }` body of the run query.
//   definitionListReply(rows)         a list reply of `rows`, to release a gated read.
//   reportBoot({ role, responses, hash, definitions, clock })
//                                     renders the real App signed in as `role`
//                                     at `hash` (default #/reports) over a fake
//                                     API answering the definition list and
//                                     reads, the lifecycle actions, the create
//                                     and the run query; returns { fake, user,
//                                     server, navigateTo, requests, actions,
//                                     settle }.
//   closeReportBoot()                 undoes reportBoot's globals.
//
// API contract the fake follows (reporting design, API Summary; the 11a tests
// tests/api/reports/definition-reads.test.js and definition-lifecycle.test.js):
//   - GET /api/report-definitions lists the role's projection. `status`
//     (comma-separated) keeps those statuses; without it an audience role gets
//     its published definitions and the Administrator every status.
//     `includeDeleted=true` adds deleted drafts (Administrator only), `only`
//     keeps only them; otherwise deleted drafts are left out;
//   - GET /api/report-definitions/:id reads one, 404 NOT_FOUND when the role
//     has no visible version;
//   - POST /api/report-definitions/:id/actions/<action> with `baseVersion`
//     applies the lifecycle table and answers the record at version + 1, or
//     409 VERSION_CONFLICT on a stale baseVersion;
//   - POST /api/report-definitions with `{ workingDraft }` creates a draft;
//   - POST /api/reports/queries/run answers reportResultFixture for the
//     definition's latest published content (or the posted `definition`).
// `responses` maps "METHOD /path" to a responder, a list of responders taken
// in turn (the last one repeating), or a function (request, params) that
// returns a responder or undefined to fall through to the defaults.
//
// Test data only: every name and ID is fictional.

import { act, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi } from 'vitest';

import { METRICS } from '../../../src/domain/metrics/catalog.js';
import { createFakeApi, hang, reply, replyError, STORE_EPOCH, useBootClock } from '../server/boot-fake-api.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow, settle as settleFake } from '../server/signin-app-harness.js';
import { createFakeEventSources, installLiveGlobals, scriptLiveRoutes } from './fake-event-source.js';
import { authMeFor, bootstrapWithDirectory, DIRECTORY_USERS, START_ISO, ulidId } from './work-item-fixtures.js';

export const FIND = Object.freeze({ timeout: 15000 });
export const DEFINITIONS_PATH = '/api/report-definitions';
export const RUN_PATH = '/api/reports/queries/run';
export const AUDIENCE_ROLES = Object.freeze(['qa_lead', 'ops_lead', 'program_director']);
export const DEFINITION_ACTIONS = Object.freeze(['update', 'publish', 'archive', 'unarchive', 'delete', 'restore']);

const ADMIN_ID = authMeFor('administrator').data.user.id;
const CREATED_ISO = '2026-09-01T14:00:00.000Z';
const PUBLISHED_ISO = '2026-09-02T15:00:00.000Z';
const meta = (extra = {}) => ({ storeEpoch: STORE_EPOCH, storeRev: 42, ...extra });

const clone = (value) => structuredClone(value);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---------------------------------------------------------------------------
// Report definitions

let definitionCounter = 100;

/** A complete working draft (reporting design, Report definition record). */
export function draftContent(overrides = {}) {
  const { filters = {}, ...rest } = overrides;
  return {
    name: 'Fixture report',
    description: 'Validated evaluations per program over the last 30 days.',
    audience: 'qa_lead',
    groupBy: 'program',
    metrics: [{ key: 'quality.evaluations', params: {} }],
    chartType: 'table',
    ...rest,
    filters: {
      programCodes: [],
      statuses: [],
      classifications: [],
      encounterTypeIds: [],
      period: { kind: 'relative', preset: 'last_30_days' },
      ...filters,
    },
  };
}

/**
 * One report definition as the Administrator reads it.
 * @param {object} [options]
 * @param {number} [options.n] the ULID suffix of the ID (default: a fresh one)
 * @param {string} [options.id] the RPD ID (default from `n`)
 * @param {'draft'|'published'|'archived'} [options.status]
 * @param {number|object[]} [options.versions] the number of published versions, or one content override per version
 *   (default 0 for a draft, 1 otherwise)
 * @param {object} [options.workingDraft] overrides of the working draft (default: the latest published content)
 * @param {object} [options.content] overrides shared by every version and the working draft (name, audience, ...)
 * @param {boolean} [options.deleted] a deleted draft
 * @param {boolean} [options.needsReview] the Administrator list's review flag (RPT-RESULT-013)
 * @param {number} [options.version] the record version (default: 1 + versions + working-draft edits)
 */
export function definitionFixture({ n, id, status = 'published', versions, workingDraft, content = {}, deleted = false, needsReview = false, version } = {}) {
  const number = n ?? (definitionCounter += 1);
  const base = draftContent(content);
  const versionList = Array.isArray(versions) ? versions : Array.from({ length: versions ?? (status === 'draft' ? 0 : 1) }, () => ({}));
  const publishedVersions = versionList.map((override, index) => ({
    id: ulidId('RPV', number * 100 + index + 1),
    publishedVersion: index + 1,
    content: draftContent({ ...content, ...override, filters: { ...base.filters, ...(override.filters ?? {}) } }),
    catalogVersion: 1,
    metricDefinitionVersions: { 'quality.evaluations': 1 },
    publishedAtIso: PUBLISHED_ISO,
    publishedByUserId: ADMIN_ID,
  }));
  const latest = publishedVersions.at(-1) ?? null;
  const start = latest ? latest.content : base;
  const draft = workingDraft ? { ...clone(start), ...workingDraft, filters: { ...start.filters, ...(workingDraft.filters ?? {}) } } : clone(start);
  return {
    id: id ?? ulidId('RPD', number),
    version: version ?? 1 + publishedVersions.length + (workingDraft ? 1 : 0),
    createdAtIso: CREATED_ISO,
    createdByUserId: ADMIN_ID,
    updatedAtIso: PUBLISHED_ISO,
    updatedByUserId: ADMIN_ID,
    deleted: deleted ? { atIso: PUBLISHED_ISO, byUserId: ADMIN_ID } : null,
    status,
    workingDraft: draft,
    publishedVersions,
    latestPublishedVersion: latest ? latest.publishedVersion : null,
    hasUnpublishedChanges: latest ? !same(draft, latest.content) : true,
    needsReview,
  };
}

/**
 * The read `role` receives of `definition`, or null when the role sees no version of it.
 * The visible name is the latest visible version's name.
 */
export function projectDefinitionFor(role, definition) {
  if (!definition) return null;
  if (role === 'administrator') return clone(definition);
  if (definition.deleted) return null;
  const versions = definition.publishedVersions.filter((v) => v.content.audience === role);
  if (versions.length === 0) return null;
  const { workingDraft, needsReview, hasUnpublishedChanges, ...rest } = clone(definition);
  return { ...rest, publishedVersions: clone(versions), latestPublishedVersion: versions.at(-1).publishedVersion };
}

/** The display name of a definition: its working draft for the Administrator, else its latest visible version. */
export function nameOf(definition) {
  return definition.workingDraft?.name ?? definition.publishedVersions.at(-1)?.content.name;
}

/** The fixed definitions every list test reads, by key, unprojected. */
export const REPORT_DEFINITIONS_FIXTURE = Object.freeze({
  draft: definitionFixture({ n: 1, status: 'draft', content: { name: 'Draft escalation review' } }),
  changed: definitionFixture({
    n: 2,
    status: 'published',
    versions: [{}, { description: 'Second version.' }],
    workingDraft: { description: 'A third version is waiting.' },
    content: { name: 'Weekly quality by program' },
  }),
  review: definitionFixture({ n: 3, status: 'published', content: { name: 'Critical failures by program' }, needsReview: true }),
  archived: definitionFixture({ n: 4, status: 'archived', content: { name: 'Spring pilot summary' } }),
  deleted: definitionFixture({ n: 5, status: 'draft', deleted: true, content: { name: 'Abandoned coaching draft' } }),
  opsLead: definitionFixture({ n: 6, status: 'published', content: { name: 'Coaching returns by month', audience: 'ops_lead', groupBy: 'month', chartType: 'line' } }),
  director: definitionFixture({ n: 7, status: 'published', content: { name: 'Program scorecard', audience: 'program_director', groupBy: 'none', chartType: 'metric_cards' } }),
  opsArchived: definitionFixture({ n: 8, status: 'archived', content: { name: 'Old coaching backlog', audience: 'ops_lead' } }),
});

/** Every fixture definition `role` may be served, projected for that role, in fixture order. */
export function definitionListFixture(role) {
  return Object.values(REPORT_DEFINITIONS_FIXTURE)
    .map((d) => projectDefinitionFor(role, d))
    .filter(Boolean);
}

/** The GET /api/report-definitions body of `rows` (a reply responder), for releasing a gated read. */
export function definitionListReply(rows) {
  return reply(200, { data: clone(rows), meta: meta({ nextCursor: null, total: rows.length }) });
}

// ---------------------------------------------------------------------------
// Report results

const CLASSIFICATION_KEYS = Object.freeze(['meets_standard', 'medium', 'high', 'critical']);
const UNITS = Object.freeze({
  'quality.evaluations': 'count',
  'evaluations.submitted': 'count',
  'quality.meets_rate': 'rate',
  'quality.red_flag_rate': 'rate',
  'quality.avg_score': 'score',
  'quality.classification_mix': 'count',
  'review.return_rate': 'rate',
  'coaching.returns': 'count',
  'submission.time_to_submit': 'hours',
});

const WARNING_MESSAGES = Object.freeze({
  metric_retired: 'A metric in this report is no longer offered. Its cells show an error.',
  metric_redefined: 'A metric in this report has a new definition. Review the report and publish it again.',
  program_unavailable: 'A program in this report is no longer available. It contributes no rows.',
  encounter_type_unavailable: 'An encounter type in this report is no longer available. It matches nothing.',
  programs_outside_scope: '1 program in this report is outside your scope and contributes nothing.',
});

/** A MetricValue; `value` null is the no-data state. */
export function metricValueFixture({
  key = 'quality.evaluations',
  params = {},
  unit = UNITS[key] ?? 'count',
  value = 12,
  n,
  numerator = null,
  denominator = null,
  display,
  smallSample = false,
  // Each metric keeps its own catalog period basis (reporting design, Builder metrics).
  periodBasis = METRICS[key]?.periodBasis ?? 'encounter_date',
  fromDate = '2026-09-09',
  toDate = '2026-10-08',
  split,
} = {}) {
  const shown =
    display ??
    (value === null
      ? 'No data'
      : unit === 'rate'
        ? `${value}% (${numerator} of ${denominator})`
        : unit === 'score'
          ? `${value.toFixed(1)} (n = ${n ?? 12})`
          : String(value));
  return {
    key,
    params,
    unit,
    value,
    numerator,
    denominator,
    n: n ?? (value === null ? 0 : unit === 'rate' ? denominator : unit === 'count' ? value : 12),
    display: shown,
    smallSample,
    excluded: {},
    comparison: null,
    basis: { population: 'evaluations', periodBasis, fromDate, toDate, programCodes: [], timezoneRule: 'evaluation_timezone' },
    timeDependent: false,
    asOfIso: START_ISO,
    definitionVersion: 1,
    drill: { key, params, parts: ['population'], fingerprints: { population: '0123456789abcdef' } },
    ...(split ? { split } : {}),
  };
}

const DEFAULT_METRICS = Object.freeze({
  table: ['quality.evaluations'],
  bar: ['quality.evaluations'],
  metric_cards: ['quality.evaluations', 'quality.meets_rate', 'quality.avg_score'],
  classification_bar: ['quality.classification_mix'],
  line: ['quality.avg_score'],
});

const DEFAULT_GROUPS = Object.freeze({
  none: [{ groupKey: null, groupLabel: 'All programs' }],
  program: [
    { groupKey: 'HARBOR', groupLabel: 'Harbor' },
    { groupKey: 'HAVEN', groupLabel: 'Haven' },
  ],
  week: [
    { groupKey: '2026-09-14', groupLabel: 'Week of Sep 14, 2026' },
    { groupKey: '2026-09-21', groupLabel: 'Week of Sep 21, 2026' },
    { groupKey: '2026-09-28', groupLabel: 'Week of Sep 28, 2026' },
  ],
  month: [
    { groupKey: '2026-08', groupLabel: 'August 2026' },
    { groupKey: '2026-09', groupLabel: 'September 2026' },
  ],
  classification: CLASSIFICATION_KEYS.map((k, i) => ({ groupKey: k, groupLabel: ['Meets Standard', 'Medium', 'High', 'Critical'][i] })),
});

function valueFor(key, index) {
  const unit = UNITS[key] ?? 'count';
  if (key === 'quality.classification_mix') {
    const split = { meets_standard: 6 + index, medium: 3, high: 2, critical: 1 };
    return metricValueFixture({ key, value: Object.values(split).reduce((a, b) => a + b, 0), split });
  }
  if (unit === 'rate') return metricValueFixture({ key, value: 75, numerator: 6, denominator: 8 });
  if (unit === 'score') return metricValueFixture({ key, value: 82.4 + index, n: 12 });
  if (unit === 'hours') return metricValueFixture({ key, value: 3 + index, n: 10, display: `${3 + index} business hours (n = 10)` });
  return metricValueFixture({ key, value: 10 + index * 2 });
}

/**
 * One ReportResult.
 * @param {object} [options]
 * @param {string} [options.groupBy] default per chart type (`none` for metric_cards, `week` for line, else `program`)
 * @param {string} [options.chartType] picks the default metrics
 * @param {Array<string|object>} [options.warnings] warning codes (fixed messages) or full warnings
 * @param {number|object[]} [options.rows] a row count, or rows `{ groupKey, groupLabel, metrics? }`
 * @param {string[]} [options.metrics] metric keys (default per chart type)
 */
export function reportResultFixture({
  groupBy,
  chartType = 'table',
  warnings = [],
  rows,
  metrics,
  definitionId = REPORT_DEFINITIONS_FIXTURE.changed.id,
  publishedVersion = 2,
  isLatestPublishedVersion = true,
  definitionStatus = 'published',
  period = { kind: 'relative', preset: 'last_30_days', fromDate: null, toDate: null, resolvedFromDate: '2026-09-09', resolvedToDate: '2026-10-08', timezone: 'America/New_York' },
} = {}) {
  const grouping = groupBy ?? (chartType === 'metric_cards' ? 'none' : chartType === 'line' ? 'week' : 'program');
  const keys = metrics ?? DEFAULT_METRICS[chartType] ?? DEFAULT_METRICS.table;
  const groups = DEFAULT_GROUPS[grouping] ?? DEFAULT_GROUPS.program;
  const rowSpecs = typeof rows === 'number' ? Array.from({ length: rows }, (_, i) => groups[i] ?? { groupKey: `G${i + 1}`, groupLabel: `Group ${i + 1}` }) : (rows ?? groups);
  const builtRows = rowSpecs.map((row, index) => ({
    groupKey: row.groupKey,
    groupLabel: row.groupLabel,
    metrics: row.metrics ?? keys.map((key) => valueFor(key, index)),
  }));
  return {
    definitionId,
    publishedVersion,
    isLatestPublishedVersion,
    definitionStatus,
    asOfIso: START_ISO,
    nextChangeAtIso: null,
    catalogVersion: 1,
    scope: { programCodes: ['HARBOR', 'HAVEN'] },
    filtersApplied: { programCodes: [], statuses: [], classifications: [], encounterTypeIds: [], period },
    groupBy: grouping,
    rows: builtRows,
    // A result with no grouping has one row, and its totals are that row's figures.
    totals: grouping === 'none' && builtRows.length === 1 ? builtRows[0].metrics : keys.map((key) => valueFor(key, builtRows.length)),
    excluded: {},
    warnings: warnings.map((w) => (typeof w === 'string' ? { code: w, message: WARNING_MESSAGES[w] ?? w, details: {} } : w)),
  };
}

/** The run query's response body. */
export function reportRunBody(result) {
  return { data: result, meta: meta({ nextChangeAtIso: result.nextChangeAtIso ?? null }) };
}

// ---------------------------------------------------------------------------
// The fake API

const NEXT_STATUS = Object.freeze({
  archive: { from: ['published'], apply: () => ({ status: 'archived' }) },
  unarchive: { from: ['archived'], apply: () => ({ status: 'published' }) },
  delete: { from: ['draft'], apply: () => ({ deleted: { atIso: START_ISO, byUserId: ADMIN_ID } }) },
  restore: { from: ['draft'], apply: () => ({ deleted: null }) },
});

function applyAction(definition, action, body) {
  if (action === 'update') {
    const workingDraft = body?.workingDraft ?? definition.workingDraft;
    const latest = definition.publishedVersions.at(-1);
    return { workingDraft, hasUnpublishedChanges: latest ? !same(workingDraft, latest.content) : true };
  }
  if (action === 'publish') {
    const publishedVersion = definition.publishedVersions.length + 1;
    const entry = { id: ulidId('RPV', 9000 + publishedVersion), publishedVersion, content: clone(definition.workingDraft), catalogVersion: 1, metricDefinitionVersions: {}, publishedAtIso: START_ISO, publishedByUserId: ADMIN_ID };
    return { status: 'published', publishedVersions: [...definition.publishedVersions, entry], latestPublishedVersion: publishedVersion, hasUnpublishedChanges: false, needsReview: false };
  }
  const rule = NEXT_STATUS[action];
  if (!rule) return null;
  if (action === 'restore' ? !definition.deleted : definition.deleted || !rule.from.includes(definition.status)) return null;
  if (action === 'delete' && definition.publishedVersions.length > 0) return null;
  return rule.apply(definition);
}

function statusesOf(params, role) {
  const raw = params.get('status');
  if (raw) return raw.split(',');
  return role === 'administrator' ? ['draft', 'published', 'archived'] : ['published'];
}

let current = null;

/** jsdom has no pointer capture, scrollIntoView or ResizeObserver; the Radix and cmdk primitives call them. */
function installDomShims() {
  const proto = globalThis.Element?.prototype;
  if (proto) {
    if (!proto.hasPointerCapture) proto.hasPointerCapture = () => false;
    if (!proto.setPointerCapture) proto.setPointerCapture = () => {};
    if (!proto.releasePointerCapture) proto.releasePointerCapture = () => {};
    if (!proto.scrollIntoView) proto.scrollIntoView = () => {};
  }
  if (!globalThis.ResizeObserver) {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
}

/**
 * Render the App signed in as `role` at `hash` over the report fake API.
 * @param {object} [options]
 * @param {string} [options.role] default 'administrator'
 * @param {string} [options.hash] default '#/reports'
 * @param {object} [options.responses] scripted answers ahead of the defaults
 * @param {object[]} [options.definitions] the server's definitions, unprojected (default REPORT_DEFINITIONS_FIXTURE)
 * @param {'real'|'fake'} [options.clock] 'fake' installs fake timers at START_ISO (useBootClock)
 */
export async function reportBoot({ role = 'administrator', hash = '#/reports', responses = {}, definitions = Object.values(REPORT_DEFINITIONS_FIXTURE), clock = 'real' } = {}) {
  installDomShims();
  if (clock === 'fake') useBootClock();
  const authMe = authMeFor(role);
  const server = {
    definitions: new Map(definitions.map((d) => [d.id, clone(d)])),
    responses: new Map(Object.entries(responses).map(([k, v]) => [k, [].concat(v)])),
    storeRev: 42,
  };

  function scripted(request) {
    const queue = server.responses.get(`${request.method} ${request.path}`);
    if (!queue || queue.length === 0) return undefined;
    const head = queue.length > 1 ? queue.shift() : queue[0];
    return typeof head === 'function' ? head(request, new URLSearchParams(request.query ?? '')) : head;
  }

  function listAnswer(request) {
    const params = new URLSearchParams(request.query ?? '');
    const statuses = statusesOf(params, role);
    const deletedMode = role === 'administrator' ? params.get('includeDeleted') : null;
    const ids = params.get('ids')?.split(',');
    const rows = [...server.definitions.values()]
      .filter((d) => (ids ? ids.includes(d.id) : true))
      .filter((d) => (deletedMode === 'only' ? d.deleted : deletedMode === 'true' ? true : !d.deleted))
      .filter((d) => ids || statuses.includes(d.status))
      .map((d) => projectDefinitionFor(role, d))
      .filter(Boolean);
    return reply(200, { data: rows, meta: meta({ nextCursor: null, total: rows.length }) });
  }

  function definitionRoute(request) {
    const parts = request.path.split('/').filter(Boolean); // ['api', 'report-definitions', id, 'actions', action]
    const definition = server.definitions.get(parts[2]);
    if (request.method === 'GET' && parts.length === 3) {
      const read = projectDefinitionFor(role, definition);
      return read ? reply(200, { data: read, meta: meta() }) : replyError(404, 'NOT_FOUND', 'Not found.');
    }
    if (request.method === 'POST' && parts.length === 5 && parts[3] === 'actions') {
      if (!definition) return replyError(404, 'NOT_FOUND', 'Not found.');
      if (request.body?.baseVersion !== undefined && request.body.baseVersion !== definition.version) {
        return replyError(409, 'VERSION_CONFLICT', 'This report definition was changed by someone else.', { currentVersion: definition.version });
      }
      const change = applyAction(definition, parts[4], request.body);
      if (!change) return replyError(409, 'INVALID_TRANSITION', 'This action is not allowed in the current status.', { allowedFrom: NEXT_STATUS[parts[4]]?.from ?? [] });
      const next = { ...definition, ...change, version: definition.version + 1, updatedAtIso: START_ISO };
      server.definitions.set(next.id, next);
      server.storeRev += 1;
      return reply(200, { data: clone(next), meta: meta({ storeRev: server.storeRev }) });
    }
    return undefined;
  }

  function runAnswer(request) {
    const body = request.body ?? {};
    const definition = server.definitions.get(body.definitionId);
    const content = body.definition ?? definition?.publishedVersions.at(-1)?.content;
    if (!content) return replyError(404, 'NOT_FOUND', 'Not found.');
    const versions = definition?.publishedVersions ?? [];
    const publishedVersion = body.publishedVersion ?? versions.at(-1)?.publishedVersion ?? null;
    return reply(
      200,
      reportRunBody(
        reportResultFixture({
          groupBy: content.groupBy,
          chartType: content.chartType,
          metrics: content.metrics.map((m) => m.key),
          definitionId: body.definitionId ?? null,
          publishedVersion,
          isLatestPublishedVersion: publishedVersion === (versions.at(-1)?.publishedVersion ?? null),
          definitionStatus: definition?.status ?? 'draft',
        }),
      ),
    );
  }

  function unmatched(request) {
    const answer = scripted(request);
    if (answer) return answer;
    if (request.path === DEFINITIONS_PATH && request.method === 'GET') return listAnswer(request);
    if (request.path === DEFINITIONS_PATH && request.method === 'POST') {
      const created = definitionFixture({ status: 'draft', n: 9000 + server.definitions.size, content: request.body?.workingDraft ?? {} });
      server.definitions.set(created.id, created);
      return reply(201, { data: clone(created), meta: meta() });
    }
    if (request.path.startsWith(`${DEFINITIONS_PATH}/`)) return definitionRoute(request) ?? hang();
    if (request.path === RUN_PATH && request.method === 'POST') return runAnswer(request);
    if (request.method === 'POST' && request.path === '/api/notifications/queries/summary') {
      return reply(200, { data: { recipientUserId: authMe.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta: meta() });
    }
    if (request.method === 'GET' && ['/api/notifications', '/api/evaluations', '/api/users'].includes(request.path)) {
      return reply(200, { data: [], meta: meta({ nextCursor: null, total: 0 }) });
    }
    return hang();
  }

  const fake = scriptSignedInFlow(createFakeApi({ unmatched }), { authMe, bootstrap: reply(200, bootstrapWithDirectory(authMe, Object.values(DIRECTORY_USERS))) });
  fake.on('POST', '/api/work-items/queries/myWork', reply(200, { data: { items: [] }, meta: meta({ nextChangeAtIso: null }) }));
  scriptLiveRoutes(fake);
  // A scripted key routes through `unmatched`, which tries the script first and falls back to the defaults.
  for (const key of server.responses.keys()) {
    const [method, path] = key.split(' ');
    fake.on(method, path, unmatched);
  }

  const live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  current = { live, clock };
  await renderApp({ fake, hash });
  if (clock === 'fake') await settleFake(40);
  else await screen.findByRole('heading', { level: 1 }, FIND);

  return {
    fake,
    server,
    authMe,
    sources: live.sources,
    user: clock === 'fake' ? userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) }) : userEvent.setup(),
    /** Every request to `METHOD path`. */
    requests: (method, path) => fake.requestsTo(method, path),
    /** Every POST to the lifecycle action `action` of `id`. */
    actions: (id, action) => fake.requestsTo('POST', `${DEFINITIONS_PATH}/${id}/actions/${action}`),
    /** Let pending work settle in either clock mode. */
    async settle(rounds = 20) {
      if (clock === 'fake') await settleFake(rounds);
      else
        await act(async () => {
          for (let i = 0; i < rounds; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
        });
    },
    /** An in-app move to `target` (pushState plus hashchange, as a link click does). */
    async navigateTo(target) {
      const oldURL = window.location.href;
      await act(async () => {
        window.history.pushState(null, '', `${window.location.pathname}${window.location.search}${target}`);
        window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL: window.location.href }));
      });
    },
  };
}

/** Undo reportBoot: live globals, App globals and fake timers. */
export function closeReportBoot() {
  current?.live.restore();
  if (current?.clock === 'fake') vi.useRealTimers();
  current = null;
  resetAppGlobals();
}
