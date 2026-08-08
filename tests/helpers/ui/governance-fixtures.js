// Governance record bodies and the governance page app harness for the client
// tests of the slice-9 governance screens (sub-slice 9, areas A4 to A10):
// #/governance, #/governance/sla-configuration-requests/:id,
// #/governance/breach-category-change-sets/:id, #/sla/settings and
// #/breach-categories.
//
//   PROGRAM_CODE, OTHER_PROGRAM_CODE  HAVEN (every fixture record) and NOVA
//                                (a second program an Administrator sees when
//                                a test passes `programs: TWO_PROGRAMS`).
//   PROGRAM_ZONE                 HAVEN's current calendar timezone in the
//                                bootstrap and the calendar read
//                                (America/Los_Angeles), different from the
//                                organization zone (America/New_York).
//   ITEM_ZONE                    the zone a request's or change set's
//                                `activationLocal` was entered in
//                                (America/Chicago): the calendar's earlier
//                                zone, so the item's activation time and every
//                                other instant use different zones (G205).
//   GOV_AT                       the governance instants, all before
//                                START_ISO, plus ACTIVATION (a future instant:
//                                09:00 in ITEM_ZONE on Oct 20, 2026).
//   REQUEST_REASON, DECISION_REASON  rationale texts of at least 10 characters.
//   REQUEST_PATH, CHANGE_SET_PATH, HISTORY_PATH, PREVIEW_PATH, CALENDAR_PATH,
//   SLA_CONFIG_PATH, CATEGORY_PATH  the SLA read and write paths.
//   LIVE_CALENDAR, LIVE_SLA_CONFIG, LIVE_CATEGORIES  the live HAVEN subject
//                                records the settings and categories pages
//                                read (calendar in PROGRAM_ZONE; categories
//                                include an inactive one).
//   calendarValue(), slaConfigValue()  the live subject values.
//   requestRecord(status, o)     a GET /api/sla-configuration-requests/:id
//                                `data` body; `subject` 'calendar' (default)
//                                or 'sla_config'; `allowedActions` set only
//                                when given (the harness decorates it per
//                                reader otherwise).
//   changeSetRecord(status, o)   a GET /api/breach-category-change-sets/:id
//                                `data` body (a rename of "Workload" by
//                                default), same `allowedActions` rule.
//   historyEntry(o)              a GET /api/sla-configuration-history item.
//   allowedActionsFor(role, item, o)  the decorated `allowedActions` of `item`
//                                for the signed-in test user of `role` (G206):
//                                withdraw for the requester of a pending item
//                                only; approve and reject for Administrators
//                                on pending items, cancel on scheduled ones;
//                                update, submit and discard for the owner of a
//                                draft change set; discard only for an
//                                Administrator on another user's draft (an
//                                orphaned draft included); nothing for QA Leads
//                                and Operational Leads.
//   listPage(items, o)           a 200 list answer with `meta.nextCursor`.
//   openGovernancePage(options)  renders the real App signed in as `role` at
//                                `path`, under fake timers at START_ISO, every
//                                SLA read answered from a mutable store,
//                                `responses` answered first, the live stream
//                                opened.
//   closeGovernancePage()        undoes openGovernancePage's globals.
//   governanceList(title)        the list section of main whose heading is
//                                `title`, or null.
//
// Shapes follow docs/intent/sla/sla-design.md (SLA Configuration Governance:
// the request fields, statuses, request bodies; Breach Category Governance:
// the change set fields, operations and `changeSummary`; Read Access: drafts
// for their owner and Administrators only; Interfaces: the read paths),
// src/domain/schemas/sla.js (the stored record schemas; every builder here
// returns a record those schemas accept, plus `allowedActions`), the
// data-platform design (read envelope, standard list reads with field filters
// and `ids`, change refs) and docs/research/slice9/decisions-9.md (G202 the
// inbox, G203 SLA settings, G205 the item zone, G206 `allowedActions`
// strings decorated on reads and 2xx `data`; `details.latest` is never
// decorated, DATA-API-041, SLA-API-012).
//
// DOM contract the governance list tests rely on (the SLA Governance Screens
// section, G200): each governance list
// (requests, change sets, history) is a `section` in main#main-content whose
// heading (h2) is the list title; the list body is the shared DataTable (a
// `table` with `th scope="col"` headers), its Skeleton (`[data-slot=
// "skeleton"]`), its EmptyState, or its error EmptyState (role alert, Retry).
// Instants render through UI-DS's DateTime, so each is a `time` element whose
// `datetime` is the stored instant and whose `title` is the absolute form.
//
// Final location: tests/helpers/ui/governance-fixtures.js (imports below are
// relative to that location).
//
// Test data only: every name, reason and ID is fictional.

import { act } from '@testing-library/react';
import { vi } from 'vitest';

import { createFakeApi, hang, reply, replyError, START_ISO, STORE_EPOCH, useBootClock } from '../server/boot-fake-api.js';
import { CATEGORY, FOREIGN_PROGRAM_CODE, PROGRAM_CALENDAR, PROGRAM_SLA_CONFIG } from '../server/sla-close-fixtures.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow, settle } from '../server/signin-app-harness.js';
import { DIRECTORY, MY_WORK_PATH, PEOPLE } from './evaluation-projections.js';
import {
  changeEvent,
  createFakeEventSources,
  eventSourceTarget,
  heartbeatEvent,
  installLiveGlobals,
  scriptLiveRoutes,
} from './fake-event-source.js';
import { authMeFor, bootstrapWithDirectory, ulidId } from './work-item-fixtures.js';

export { PEOPLE, START_ISO, STORE_EPOCH };

export const PROGRAM_CODE = 'HAVEN';
export const OTHER_PROGRAM_CODE = FOREIGN_PROGRAM_CODE;
export const PROGRAM_ZONE = 'America/Los_Angeles';
export const ITEM_ZONE = 'America/Chicago';
export const ORGANIZATION_ZONE = 'America/New_York';

export const REQUEST_PATH = '/api/sla-configuration-requests';
export const CHANGE_SET_PATH = '/api/breach-category-change-sets';
export const HISTORY_PATH = '/api/sla-configuration-history';
export const PREVIEW_PATH = `${REQUEST_PATH}/queries/preview`;
export const CALENDAR_PATH = '/api/program-calendars';
export const SLA_CONFIG_PATH = '/api/program-sla-configs';
export const CATEGORY_PATH = '/api/breach-categories';

export const REQUEST_REASON = 'Align the business window with the new staffing rota.';
export const DECISION_REASON = 'Reviewed with the operations team and agreed.';

/** Governance instants, oldest first, all before START_ISO (2026-10-08T16:00Z); ACTIVATION is in the future. */
export const GOV_AT = Object.freeze({
  t1: '2026-10-01T15:00:00.000Z',
  t2: '2026-10-02T15:00:00.000Z',
  t3: '2026-10-03T15:00:00.000Z',
  t4: '2026-10-04T15:00:00.000Z',
  t5: '2026-10-05T15:00:00.000Z',
  t6: '2026-10-06T15:00:00.000Z',
  t7: '2026-10-07T15:00:00.000Z',
  /** 09:00 CDT in ITEM_ZONE, 07:00 PDT in PROGRAM_ZONE. */
  ACTIVATION: '2026-10-20T14:00:00.000Z',
  ACTIVATION_LOCAL: '2026-10-20T09:00',
});

/** The programs of the bootstrap when a test needs two (an Administrator's program choice). */
export const TWO_PROGRAMS = Object.freeze([PROGRAM_CODE, OTHER_PROGRAM_CODE]);

const ENVELOPE_ISO = '2026-01-02T14:00:00.000Z';

/** The live HAVEN calendar (revision 1) in PROGRAM_ZONE. */
export const LIVE_CALENDAR = Object.freeze({ ...PROGRAM_CALENDAR, timezone: PROGRAM_ZONE });

/** The live HAVEN SLA configuration (revision 1, design defaults). */
export const LIVE_SLA_CONFIG = PROGRAM_SLA_CONFIG;

/** HAVEN breach categories as GET /api/breach-categories?includeInactive=true answers them (envelope added). */
export const LIVE_CATEGORIES = Object.freeze(
  [CATEGORY.workload, CATEGORY.awaitingInformation, CATEGORY.systemIssueInactive, CATEGORY.other].map((c) =>
    Object.freeze({ ...envelope(c.id, 1), ...c }),
  ),
);

function envelope(id, version = 1, atIso = ENVELOPE_ISO, byUserId = PEOPLE.administrator.id) {
  return { id, version, createdAtIso: atIso, createdByUserId: byUserId, updatedAtIso: atIso, updatedByUserId: byUserId };
}

/** The live calendar value: `{ timezone, businessStartLocal, businessEndLocal, workingDays, holidays, holidaysCoveredThroughDate }`. */
export function calendarValue(record = LIVE_CALENDAR) {
  return structuredClone({
    timezone: record.timezone,
    businessStartLocal: record.businessStartLocal,
    businessEndLocal: record.businessEndLocal,
    workingDays: record.workingDays,
    holidays: record.holidays,
    holidaysCoveredThroughDate: record.holidaysCoveredThroughDate,
  });
}

/** The live SLA configuration value: `{ allowancesBusinessHours, alertPolicy }`. */
export function slaConfigValue(record = LIVE_SLA_CONFIG) {
  return structuredClone({ allowancesBusinessHours: record.allowancesBusinessHours, alertPolicy: record.alertPolicy });
}

/** The default proposal of each subject and its `changedFields`. */
function proposalOf(subject) {
  if (subject === 'calendar') {
    const priorValue = calendarValue();
    return {
      priorValue,
      proposedValue: { ...structuredClone(priorValue), businessEndLocal: '17:00' },
      changedFields: [{ field: 'businessEndLocal', from: '18:00', to: '17:00' }],
    };
  }
  if (subject === 'sla_config') {
    const priorValue = slaConfigValue();
    const proposedValue = structuredClone(priorValue);
    proposedValue.allowancesBusinessHours.qa_lead_review.critical = 3;
    return { priorValue, proposedValue, changedFields: [{ field: 'allowancesBusinessHours.qa_lead_review.critical', from: 2, to: 3 }] };
  }
  throw new Error(`No configuration request subject ${subject}`);
}

const NO_ACTIVATION = Object.freeze({ activationLocal: null, timezone: null, activationAtIso: null });
const AT_ACTIVATION = Object.freeze({ activationLocal: GOV_AT.ACTIVATION_LOCAL, timezone: ITEM_ZONE, activationAtIso: GOV_AT.ACTIVATION });

/**
 * The lifecycle fields of an item in `status`, requested at `requestedAtIso`
 * and decided one hour later: activation (null for "on approval" while
 * pending; ACTIVATION in ITEM_ZONE once scheduled), `decision`, activation
 * result.
 */
function lifecycle(status, requestedAtIso) {
  const decidedAtIso = new Date(Date.parse(requestedAtIso) + 3_600_000).toISOString();
  const decision = { byUserId: PEOPLE.administrator.id, atIso: decidedAtIso, reason: DECISION_REASON };
  const none = { decision: null, activatedAtIso: null, effectiveFromIso: null, activationError: null };
  switch (status) {
    case 'draft':
    case 'pending_approval':
    case 'withdrawn':
    case 'discarded':
      return { ...NO_ACTIVATION, ...none, updatedAtIso: status === 'withdrawn' || status === 'discarded' ? decidedAtIso : requestedAtIso };
    case 'scheduled':
      return { ...AT_ACTIVATION, ...none, decision, updatedAtIso: decidedAtIso };
    case 'activated':
      return { ...NO_ACTIVATION, ...none, decision, activatedAtIso: decidedAtIso, effectiveFromIso: decidedAtIso, updatedAtIso: decidedAtIso };
    case 'rejected':
      return { ...NO_ACTIVATION, ...none, decision, updatedAtIso: decidedAtIso };
    case 'canceled':
      return { ...AT_ACTIVATION, ...none, decision, updatedAtIso: decidedAtIso };
    case 'activation_failed':
      return {
        ...AT_ACTIVATION,
        ...none,
        decision,
        activationError: 'The live revision changed after this request was built.',
        updatedAtIso: decidedAtIso,
      };
    default:
      throw new Error(`No governance status ${status}`);
  }
}

let seq = 900;
function nextId(prefix) {
  seq += 1;
  return ulidId(prefix, seq);
}

/**
 * A GET /api/sla-configuration-requests/:id `data` body in `status`.
 *   subject          'calendar' (default) or 'sla_config';
 *   requestedAtIso   default GOV_AT.t5;
 *   by               the requester's role key: 'program_director' (default,
 *                    `direct` false) or 'administrator' (`direct` true);
 *   allowedActions   set on the body only when given;
 *   overrides        replace any field after the defaults.
 */
export function requestRecord(status, { subject = 'calendar', requestedAtIso = GOV_AT.t5, by = 'program_director', allowedActions, ...overrides } = {}) {
  const requester = PEOPLE[by];
  const { updatedAtIso, ...life } = lifecycle(status, requestedAtIso);
  const id = overrides.id ?? nextId('SCR');
  const record = {
    ...envelope(id, status === 'pending_approval' ? 1 : 2, requestedAtIso, requester.id),
    updatedAtIso,
    updatedByUserId: life.decision?.byUserId ?? requester.id,
    programCode: PROGRAM_CODE,
    subject,
    direct: by === 'administrator',
    baseRevision: 1,
    ...proposalOf(subject),
    requestReason: REQUEST_REASON,
    requestedByUserId: requester.id,
    requestedAtIso,
    status,
    ...life,
    ...overrides,
  };
  if (allowedActions !== undefined) record.allowedActions = [...allowedActions];
  return record;
}

/** A category value as a change set lists it: no envelope fields. */
function categoryValue({ id, programCode, label, active, order, kind }) {
  return { id, programCode, label, active, order, kind };
}

/** The default operation: rename "Workload" to "Heavy workload". */
function renameWorkload() {
  const priorCategories = LIVE_CATEGORIES.map(categoryValue);
  const proposedCategories = priorCategories.map((c) => (c.id === CATEGORY.workload.id ? { ...c, label: 'Heavy workload' } : { ...c }));
  return {
    operations: [{ op: 'rename', breachCategoryId: CATEGORY.workload.id, label: 'Heavy workload' }],
    priorCategories,
    proposedCategories,
    changeSummary: [{ op: 'rename', breachCategoryId: CATEGORY.workload.id, labelBefore: 'Workload', labelAfter: 'Heavy workload' }],
  };
}

/**
 * A GET /api/breach-category-change-sets/:id `data` body in `status`
 * ('draft', 'discarded' or any request status).
 *   requestedAtIso   when it was created (a draft) or submitted, default
 *                    GOV_AT.t5; `createdAtIso` and `updatedAtIso` follow it,
 *                    so every time a list might order by agrees;
 *   by               'program_director' (default) or 'administrator';
 *   allowedActions   set on the body only when given;
 *   overrides        replace any field (operations, priorCategories,
 *                    proposedCategories, changeSummary included).
 */
export function changeSetRecord(status, { requestedAtIso = GOV_AT.t5, by = 'program_director', allowedActions, ...overrides } = {}) {
  const requester = PEOPLE[by];
  const { updatedAtIso, ...life } = lifecycle(status, requestedAtIso);
  const id = overrides.id ?? nextId('BCS');
  const record = {
    ...envelope(id, status === 'draft' ? 1 : 2, requestedAtIso, requester.id),
    updatedAtIso,
    updatedByUserId: life.decision?.byUserId ?? requester.id,
    programCode: PROGRAM_CODE,
    status,
    direct: by === 'administrator',
    baseCategoriesRevision: 1,
    ...renameWorkload(),
    requestReason: status === 'draft' || status === 'discarded' ? null : REQUEST_REASON,
    requestedByUserId: requester.id,
    ...life,
    ...overrides,
  };
  if (allowedActions !== undefined) record.allowedActions = [...allowedActions];
  return record;
}

/**
 * A GET /api/sla-configuration-history item: an activated calendar change
 * (business end 18:00 to 17:00, revision 1 to 2) by default.
 */
export function historyEntry(overrides = {}) {
  const activatedAtIso = overrides.activatedAtIso ?? GOV_AT.t6;
  const { priorValue, proposedValue } = proposalOf(overrides.subject === 'sla_config' ? 'sla_config' : 'calendar');
  return {
    ...envelope(overrides.id ?? nextId('SCH'), 1, activatedAtIso, PEOPLE.administrator.id),
    programCode: PROGRAM_CODE,
    subject: 'calendar',
    priorValue,
    newValue: proposedValue,
    priorRevision: 1,
    newRevision: 2,
    sourceCollection: 'slaConfigurationRequests',
    sourceId: nextId('SCR'),
    activatedAtIso,
    effectiveFromIso: activatedAtIso,
    ...overrides,
  };
}

const REQUEST_STATUSES_OPEN = new Set(['pending_approval', 'scheduled']);

/**
 * The `allowedActions` the SLA decorate returns for `item` to the signed-in
 * test user of `role` (G206). `kind` is inferred from the ID prefix.
 */
export function allowedActionsFor(role, item) {
  const reader = PEOPLE[role];
  const isChangeSet = String(item.id).startsWith('BCS-');
  const own = item.requestedByUserId === reader?.id;
  if (role === 'administrator') {
    if (item.status === 'pending_approval') return ['approve', 'reject'];
    if (item.status === 'scheduled') return ['cancel'];
    if (isChangeSet && item.status === 'draft' && !own) return ['discard'];
    return [];
  }
  if (role === 'program_director' && own) {
    if (item.status === 'pending_approval') return ['withdraw'];
    if (isChangeSet && item.status === 'draft') return ['update', 'submit', 'discard'];
  }
  return [];
}

/** Whether `item` is an open governance item (`pending_approval` or `scheduled`). */
export function isOpenItem(item) {
  return REQUEST_STATUSES_OPEN.has(item.status);
}

/** A 200 answer of a list read: `data` in stored order, `meta.nextCursor`. */
export function listPage(items, { nextCursor = null, storeRev = 42 } = {}) {
  return reply(200, { data: items.map((item) => structuredClone(item)), meta: { storeEpoch: STORE_EPOCH, storeRev, nextCursor } });
}

// ---------------------------------------------------------------------------
// The App at a governance route

let current = null;

const LIST_CONTROL_PARAMS = new Set(['ids', 'cursor', 'limit', 'includeDeleted', 'fromIso', 'toIso', 'includeInactive']);

/** Standard list read semantics over `records`: field filters (comma lists), then `ids`. */
function listAnswer(records, params, meta) {
  if (params.has('ids')) {
    const ids = (params.get('ids') ?? '').split(',').filter(Boolean);
    const byId = new Map(records.map((r) => [r.id, r]));
    return reply(200, { data: ids.filter((id) => byId.has(id)).map((id) => byId.get(id)), meta: { ...meta, nextCursor: null, missing: ids.filter((id) => !byId.has(id)) } });
  }
  let rows = records;
  for (const [name, value] of params) {
    if (LIST_CONTROL_PARAMS.has(name)) continue;
    const wanted = new Set(value.split(',').map((v) => v.trim()).filter(Boolean));
    rows = rows.filter((r) => wanted.has(String(r[name])));
  }
  return reply(200, { data: rows, meta: { ...meta, nextCursor: null } });
}

/**
 * Render the App signed in as `role` at `path` (default '#/governance'),
 * under fake timers at START_ISO.
 *   requests, changeSets, history  the records the SLA reads serve (a
 *                  mutable store: `page.server.requests` and the rest are
 *                  Maps by ID); a draft change set is served only to its
 *                  owner and Administrators (Read Access);
 *   calendars, slaConfigs, categories  the live subject records (default
 *                  LIVE_CALENDAR, LIVE_SLA_CONFIG, LIVE_CATEGORIES);
 *                  `includeInactive` is honoured for every governance role;
 *   responses      { 'METHOD /path': responder | responder[] | fn } answered
 *                  before the store for that exact path (an array is taken in
 *                  order, the last one repeating; a function gets
 *                  `(request, params)` and returns a responder or undefined
 *                  to fall through to the store); the live client's `?ids=`
 *                  refetches always answer from the store. Replace one later
 *                  with page.respond(key, value), `null` to remove it;
 *   decorate       add `allowedActionsFor(role, record)` to every served
 *                  record that has no `allowedActions` (default true);
 *   programs       the program codes of the bootstrap (default [HAVEN]); a
 *                  second program has its own calendar in UTC;
 *   stream         open the live stream (default true).
 * An unscripted governance POST (create, action, preview) answers
 * 500 INTERNAL_ERROR naming the path, so a missing script fails loudly.
 */
export async function openGovernancePage({
  role = 'program_director',
  path = '#/governance',
  requests = [],
  changeSets = [],
  history = [],
  calendars = [LIVE_CALENDAR],
  slaConfigs = [LIVE_SLA_CONFIG],
  categories = LIVE_CATEGORIES,
  responses = {},
  decorate = true,
  programs = [PROGRAM_CODE],
  stream = true,
} = {}) {
  useBootClock();
  const authMe = authMeFor(role);
  const reader = authMe.data.user;
  const server = {
    requests: new Map(requests.map((r) => [r.id, r])),
    changeSets: new Map(changeSets.map((r) => [r.id, r])),
    history: new Map(history.map((r) => [r.id, r])),
    calendars: new Map(calendars.map((r) => [r.id, r])),
    slaConfigs: new Map(slaConfigs.map((r) => [r.id, r])),
    categories: new Map(categories.map((r) => [r.id, r])),
    responses: new Map(Object.entries(responses).map(([k, v]) => [k, [].concat(v)])),
    storeRev: 42,
  };
  const meta = () => ({ storeEpoch: STORE_EPOCH, storeRev: server.storeRev });
  const decorated = (record) => (decorate && record.allowedActions === undefined ? { ...record, allowedActions: allowedActionsFor(role, record) } : record);
  const visible = (record) => record.status !== 'draft' || role === 'administrator' || record.requestedByUserId === reader.id;

  const bootstrap = bootstrapWithDirectory(authMe, DIRECTORY);
  bootstrap.data.programs = programs.map((code) => ({
    ...bootstrap.data.programs[0],
    id: code,
    code,
    name: code === PROGRAM_CODE ? 'Haven' : 'Nova',
    timezone: ORGANIZATION_ZONE,
  }));
  bootstrap.data.programCalendars = programs.map((code) =>
    code === PROGRAM_CODE ? { ...LIVE_CALENDAR } : { ...LIVE_CALENDAR, id: ulidId('CAL', 902), programCode: code, timezone: 'UTC' },
  );
  bootstrap.data.breachCategories = [...server.categories.values()]
    .filter((c) => c.active)
    .map(({ id, programCode, label, order, kind, active }) => ({ id, programCode, label, order, kind, active }));

  function scripted(request) {
    const key = `${request.method} ${request.path}`;
    const queue = server.responses.get(key);
    if (!queue || queue.length === 0) return undefined;
    const params = new URLSearchParams(request.query ?? '');
    if (request.method === 'GET' && params.has('ids')) return undefined;
    const head = queue.length > 1 ? queue.shift() : queue[0];
    return typeof head === 'function' ? head(request, params) : head;
  }

  function collectionAnswer(map, request, rest, { filter = () => true, decorateRecords = false } = {}) {
    const params = new URLSearchParams(request.query ?? '');
    const records = [...map.values()].filter(filter).map((r) => (decorateRecords ? decorated(r) : r));
    if (!rest) return listAnswer(records, params, meta());
    const record = records.find((r) => r.id === rest);
    return record ? reply(200, { data: structuredClone(record), meta: meta() }) : replyError(404, 'NOT_FOUND', 'Record not found.');
  }

  function governanceRoute(request) {
    const pathName = request.path;
    const match = (base) => (pathName === base ? '' : pathName.startsWith(`${base}/`) ? pathName.slice(base.length + 1) : null);
    if (request.method === 'GET') {
      const params = new URLSearchParams(request.query ?? '');
      let rest = match(REQUEST_PATH);
      if (rest !== null) return collectionAnswer(server.requests, request, rest, { decorateRecords: true });
      rest = match(CHANGE_SET_PATH);
      if (rest !== null) return collectionAnswer(server.changeSets, request, rest, { filter: visible, decorateRecords: true });
      rest = match(HISTORY_PATH);
      if (rest !== null) return collectionAnswer(server.history, request, rest);
      rest = match(CALENDAR_PATH);
      if (rest !== null) return collectionAnswer(server.calendars, request, rest);
      rest = match(SLA_CONFIG_PATH);
      if (rest !== null) return collectionAnswer(server.slaConfigs, request, rest);
      if (pathName === CATEGORY_PATH) {
        const includeInactive = params.get('includeInactive') === 'true';
        params.delete('includeInactive');
        const rows = [...server.categories.values()].filter((c) => includeInactive || c.active);
        return listAnswer(rows, params, meta());
      }
      return undefined;
    }
    if (request.method === 'POST' && (match(REQUEST_PATH) !== null || match(CHANGE_SET_PATH) !== null)) {
      return replyError(500, 'INTERNAL_ERROR', `Unscripted governance request: POST ${pathName}`);
    }
    return undefined;
  }

  const fake = createFakeApi({
    unmatched: (request) => scripted(request) ?? governanceRoute(request) ?? hang(),
  });
  scriptSignedInFlow(fake, { authMe, bootstrap: reply(200, bootstrap) });

  // Exact routes the shell reads; the SLA paths stay unscripted so they reach `unmatched` above.
  const emptyList = () => reply(200, { data: [], meta: { ...meta(), nextCursor: null } });
  fake.on('GET', '/api/notifications', emptyList);
  fake.on('GET', '/api/users', emptyList);
  fake.on('GET', '/api/evaluations', emptyList);
  fake.on('GET', '/api/recurrence-cases', emptyList);
  fake.on('POST', MY_WORK_PATH, () => reply(200, { data: { items: [] }, meta: { ...meta(), nextChangeAtIso: null } }));
  fake.on(
    'POST',
    '/api/notifications/queries/summary',
    () => reply(200, { data: { recipientUserId: reader.id, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta: meta() }),
  );
  scriptLiveRoutes(fake);

  const live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  current = { live };
  const view = await renderApp({ fake, hash: path });
  await settle(40);

  let source = null;
  if (stream) {
    source = live.sources.live().find((s) => eventSourceTarget(s).path === '/api/events') ?? null;
    if (source) {
      await act(async () => {
        source.open();
        source.emit('heartbeat', heartbeatEvent(new Date().toISOString()));
      });
      await settle(20);
    }
  }

  async function emitRefs(refs) {
    if (!source) throw new Error('The live stream is not open');
    server.storeRev += 1;
    const { payload, id } = changeEvent(server.storeRev, refs);
    await act(async () => {
      source.emit('change', payload, { id });
    });
    await settle(40);
  }

  return {
    view,
    fake,
    server,
    authMe,
    /** The query of every list read of `path` the page sent so far (live `?ids=` refetches left out). */
    listRequests: (listPath) =>
      fake
        .requestsTo('GET', listPath)
        .map((r) => new URLSearchParams(r.query ?? ''))
        .filter((params) => !params.has('ids')),
    /** Every POST to `postPath` so far. */
    posts: (postPath) => fake.requestsTo('POST', postPath),
    /** Replace (or with `null` remove) the scripted answer of `key` ('METHOD /path'). */
    respond(key, value) {
      if (value === null) server.responses.delete(key);
      else server.responses.set(key, [].concat(value));
    },
    /** A `change` event carrying `refs` (DATA change refs). */
    emitRefs,
    /** Store `record` (a request, change set or history entry, by its ID prefix) and send its change ref. */
    async replaceRecord(record, op = 'updated') {
      const [map, collection] = String(record.id).startsWith('BCS-')
        ? [server.changeSets, 'breachCategoryChangeSets']
        : String(record.id).startsWith('SCH-')
          ? [server.history, 'slaConfigurationHistory']
          : [server.requests, 'slaConfigurationRequests'];
      map.set(record.id, record);
      await emitRefs([{ collection, id: record.id, version: record.version, op }]);
    },
    /** An in-app move to `hash` (pushState plus hashchange, as a link click does). */
    async navigateTo(next) {
      const oldURL = window.location.href;
      await act(async () => {
        window.history.pushState(null, '', `${window.location.pathname}${window.location.search}${next}`);
        window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL: window.location.href }));
      });
      await settle(40);
    },
  };
}

/** Undo openGovernancePage: live globals, App globals and fake timers. */
export function closeGovernancePage() {
  current?.live.restore();
  current = null;
  resetAppGlobals();
  vi.useRealTimers();
}

/** The list section of main whose heading (h2) reads `title` (see the DOM contract above), or null. */
export function governanceList(title) {
  const main = document.getElementById('main-content');
  if (!main) return null;
  const want = title.replace(/\s+/g, ' ').trim();
  const heading = [...main.querySelectorAll('h2')].find((h) => (h.textContent ?? '').replace(/\s+/g, ' ').trim() === want);
  return heading ? (heading.closest('section') ?? heading.parentElement) : null;
}
