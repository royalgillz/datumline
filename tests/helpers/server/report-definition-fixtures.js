// Report definition fixtures for the slice-11 report API tests (sub-slice
// 11a; reporting design: Custom Report Builder > Report definition record,
// Lifecycle, Validation; API Summary; decisions-11 G258, G261).
//
//   - workingDraft(overrides) is a complete, publishable working draft:
//     audience `qa_lead`, grouped by `program`, one metric
//     (`quality.evaluations`), chart `table`, every evaluation filter empty
//     and the fixed period SEEDED_PERIOD (the whole seeded window). Each call
//     without a `name` override gets a fresh name ("Report definition fixture
//     001", "002", ...) so definitions created in one store never collide on
//     the case-insensitive name rule; `filters` overrides are merged into the
//     default filters, every other override replaces the default field;
//   - createDefinition(client, draft, opts) sends the create
//     `POST /api/report-definitions` with body `{ workingDraft: draft }` and
//     resolves to the raw response (opts: the api-client post options, for
//     example `{ idempotencyKey: null }` to send no Idempotency-Key);
//   - actOn(client, id, action, body, baseVersion, opts) sends
//     `POST /api/report-definitions/:id/actions/<action>` with
//     `{ ...body, baseVersion }` and resolves to the raw response; a
//     `baseVersion` of undefined sends none;
//   - publishedDefinition(client, draft) creates a definition and publishes
//     it, throwing unless both answer with success; resolves to the
//     published record (the publish response's `data`);
//   - startReportDefinitionServer({ clockIso, run }) is startRptServer
//     (rpt-test-server.js: the seeded assembly with WORK and RPT, fullSeed()
//     by default, the manual clock) plus:
//       clientFor(roleKey): the signed-in session client of a seeded role;
//       userIdOf(roleKey): that account's user ID;
//       stored(id): a copy of the committed reportDefinitions record;
//       auditEventsFor(id, action?): the committed audit events about that
//         definition (`entityType` `report_definition`), optionally of one
//         action code, in stored order.
//
// Request shapes this helper fixes where the design leaves them open: the
// create body is `{ workingDraft }`, `update` takes `{ baseVersion,
// workingDraft }` and the other actions take `{ baseVersion }` (validation
// failures are reported under `workingDraft.*`, RPT-VALID-001).
//
// Final location: tests/helpers/server/report-definition-fixtures.js
// (imports below are relative to that location).
//
// Test data only: every definition name is fictional and the seeded store is
// synthetic.

import { SEEDED_PERIOD, startRptServer } from './rpt-test-server.js';

/** The store collection of report definitions. */
export const REPORT_DEFINITIONS = 'reportDefinitions';

/** The audit entity type of report definition events. */
export const REPORT_DEFINITION_ENTITY = 'report_definition';

/** The record actions of a report definition (API Summary), in lifecycle-table order. */
export const DEFINITION_ACTIONS = Object.freeze(['update', 'publish', 'archive', 'unarchive', 'delete', 'restore']);

/** A report definition ID. */
export const RPD_ID_RE = /^RPD-[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

/** A published version element ID. */
export const RPV_ID_RE = /^RPV-[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

let nameCounter = 0;

/** A fresh fixture definition name. */
export function nextDefinitionName() {
  nameCounter += 1;
  return `Report definition fixture ${String(nameCounter).padStart(3, '0')}`;
}

/**
 * A complete, publishable working draft.
 * @param {object} [overrides] fields of the working draft; `filters` is merged into the default filters
 */
export function workingDraft(overrides = {}) {
  const { filters = {}, ...rest } = overrides;
  return {
    name: nextDefinitionName(),
    description: 'Validated evaluations per program over the seeded window.',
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
      period: { kind: 'fixed', fromDate: SEEDED_PERIOD.fromDate, toDate: SEEDED_PERIOD.toDate },
      ...filters,
    },
  };
}

/**
 * POST /api/report-definitions with `{ workingDraft: draft }`.
 * @param {object} client an api-client or session client
 * @param {object} draft
 * @param {object} [opts] post options (idempotencyKey, headers)
 */
export function createDefinition(client, draft, opts) {
  return client.create(REPORT_DEFINITIONS, { workingDraft: draft }, opts);
}

/**
 * POST /api/report-definitions/:id/actions/<action> with `{ ...body, baseVersion }`.
 * @param {object} client
 * @param {string} id
 * @param {string} action one of DEFINITION_ACTIONS
 * @param {object} [body]
 * @param {number} [baseVersion] undefined sends no baseVersion
 * @param {object} [opts] post options (idempotencyKey, headers)
 */
export function actOn(client, id, action, body = {}, baseVersion, opts) {
  const payload = baseVersion === undefined ? { ...body } : { ...body, baseVersion };
  return client.action(REPORT_DEFINITIONS, id, action, payload, opts);
}

/**
 * Creates a definition and publishes it as version 1.
 * @param {object} client an Administrator client
 * @param {object} [draft] default workingDraft()
 * @returns {Promise<object>} the published record
 */
export async function publishedDefinition(client, draft = workingDraft()) {
  const created = await createDefinition(client, draft);
  if (created.status !== 201) throw new Error(`The report definition create answered ${created.status}: ${created.text}`);
  const { id, version } = created.body.data;
  const published = await actOn(client, id, 'publish', {}, version);
  if (published.status !== 200) throw new Error(`The publish of ${id} answered ${published.status}: ${published.text}`);
  return published.body.data;
}

/**
 * The seeded reporting assembly with report definition conveniences.
 * @param {{ clockIso?: string, run?: object }} [options] passed to startRptServer
 */
export async function startReportDefinitionServer({ clockIso, run } = {}) {
  const server = await startRptServer({ clockIso, run });
  return {
    ...server,
    async clientFor(roleKey) {
      return (await server.sessionFor(roleKey)).client;
    },
    async userIdOf(roleKey) {
      return (await server.sessionFor(roleKey)).user.id;
    },
    stored(id) {
      const record = server.repo.get(REPORT_DEFINITIONS, id);
      return record ? structuredClone(record) : null;
    },
    auditEventsFor(id, action) {
      return server
        .records('auditEvents')
        .filter((event) => event.entityType === REPORT_DEFINITION_ENTITY && event.entityId === id && (action === undefined || event.action === action));
    },
  };
}
