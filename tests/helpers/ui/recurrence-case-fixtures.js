// Recurrence case read bodies and the case page app harness for the client
// tests of the read-mode recurrence case page (sub-slice 5a, area A7):
// tests/unit/recurrence/RecurrenceCasePage.test.jsx and
// tests/unit/shell/recurrence-case-route.test.jsx.
//
//   CASE_ID                      the case every builder below reads.
//   PROGRAM_ZONE                 HAVEN's calendar timezone in the bootstrap
//                                (America/Los_Angeles), different from the
//                                organization zone and from the program's own
//                                `timezone` field (both America/New_York).
//   AT                           the case history instants, all between 04:00Z
//                                and 07:00Z on 2026-10-06, so each falls on
//                                Oct 5 in PROGRAM_ZONE and on Oct 6 in New
//                                York and in UTC.
//   CN_NAME, CN_RECORDED_NAME    the Care Navigator's current MDATA name and
//                                the name recorded on the evaluations.
//   FLAG, NOTES, MRNS            the flag, the free texts and the (hidden)
//                                MRNs of the fixtures.
//   DEFAULT_POLICY_REVISION      the organization default revision as the
//                                case read carries it (decision G105).
//   LOG, ROUTE, RESOLVE, LOWER   RECUR's allowedActions entries.
//   OCCURRENCES, EVALUATIONS     the occurrences and the GET /api/evaluations
//                                list items that carry their score and
//                                classification.
//   caseRecord(status, o)        a GET /api/recurrence-cases/:id `data` body:
//                                the case as the reader may see it plus the
//                                computed `allowedActions` and
//                                `policyRevision`.
//   heldCase(o), historyCase(o)  a routed case held above its count, and a
//                                resolved case with every kind of history.
//   careNavigator()              the MDATA Care Navigator with its current name.
//   openCasePage(options)        renders the real App signed in as `role` at
//                                `#/recurrence/{id}` under fake timers at
//                                START_ISO, the reads answering from a mutable
//                                `server`, the live stream opened.
//   closeCasePage()              undoes openCasePage's globals.
//   caseSection(id)              a record or side section of the case page.
//
// Shapes follow docs/intent/recurrence/recurrence-design.md (Recurrence Case
// Record; Occurrence fields; Human Actions and API: the case read and its
// `allowedActions`), decision G105 in docs/research/slice5/decisions-5.md
// (`policyRevision { thresholds, criticalOverride, lookbackDays }` on case
// reads), decision G104 (the occurrences' score and classification come from
// GET /api/evaluations?ids=), the data-platform design (read envelope,
// `meta.missing`, change refs) and the design-system display timezone rule
// (a recurrence case's instants in its program's calendar timezone).
//
// DOM contract the case page tests rely on (the evaluation page's
// record-page pattern, UI-PAGE-RECUR-001; the section IDs are this area's
// contract choice, to be recorded in the evaluation-page Recurrence Case Page
// section): the page is in main#main-content; the record column holds the
// sections `summary` (requirement lines, window start), `tier-ladder`,
// `occurrences` and `action-log`; the right column holds the case timeline
// section `timeline`; the two columns are the children of the lowest common
// ancestor of #summary and #timeline (pageColumns of
// evaluation-projections.js). Instants render through UI-DS's DateTime, so
// each is a `time` element whose `datetime` is the stored instant.
//
// Final location: tests/helpers/ui/recurrence-case-fixtures.js (imports below
// are relative to that location).
//
// Test data only: every name, MRN, note and ID is fictional.

import { act } from '@testing-library/react';
import { vi } from 'vitest';

import { createFakeApi, reply, replyError, START_ISO, STORE_EPOCH, useBootClock } from '../server/boot-fake-api.js';
import { CN_ID, result, selectedFlag, validContent } from '../server/eval-domain-fixtures.js';
import { PROGRAM_CALENDAR } from '../server/sla-close-fixtures.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow, settle } from '../server/signin-app-harness.js';
import { closedRecord, DIRECTORY, GUARD_MESSAGE, MY_WORK_PATH, PEOPLE } from './evaluation-projections.js';
import {
  changeEvent,
  createFakeEventSources,
  eventSourceTarget,
  heartbeatEvent,
  installLiveGlobals,
  scriptLiveRoutes,
} from './fake-event-source.js';
import { authMeFor, bootstrapWithDirectory, ulidId } from './work-item-fixtures.js';

export { CN_ID, GUARD_MESSAGE, PEOPLE, START_ISO, STORE_EPOCH };

export const CASE_ID = ulidId('RC', 501);
export const PROGRAM_ZONE = 'America/Los_Angeles';
export const ORGANIZATION_ZONE = 'America/New_York';

export const CN_NAME = 'Test Navigator Current';
export const CN_RECORDED_NAME = 'Test Navigator One';

export const FLAG = Object.freeze({ code: 'RF-04', name: 'Missed follow-up booking', kind: 'red_flag', severity: 'high' });

/** The case history instants: Oct 5 in PROGRAM_ZONE, Oct 6 in New York and UTC. */
export const AT = Object.freeze({
  opened: '2026-10-06T04:10:00.000Z',
  escalated: '2026-10-06T04:20:00.000Z',
  logged: '2026-10-06T04:30:00.000Z',
  routed: '2026-10-06T04:40:00.000Z',
  evidence: '2026-10-06T04:50:00.000Z',
  adjusted: '2026-10-06T05:00:00.000Z',
  lowered: '2026-10-06T05:10:00.000Z',
  resolved: '2026-10-06T05:20:00.000Z',
});

export const NOTES = Object.freeze({
  opened: 'Case opened at Targeted Coaching.',
  escalated: 'Escalated to formal_retraining.',
  action: 'Coaching session held on booking the follow-up.',
  evidence: 'Retraining completed and signed off by Operations.',
  route: 'Pattern needs Operations leadership attention.',
  resolve: 'Required action verified as complete.',
  lowered: 'Count dropped after a correction; coaching is enough.',
});

/** MRNs on the evaluations the case names; none may appear on the case page. Last four digits are unique. */
export const MRNS = Object.freeze({
  'EV-2101': 'TST-3307-5519',
  'EV-2102': 'TST-3307-6620',
  'EV-2103': 'TST-3307-7731',
  'EV-2104': 'TST-3307-8842',
  'EV-2105': 'TST-3307-9953',
});

export const DEFAULT_POLICY_REVISION = Object.freeze({
  thresholds: Object.freeze({ targeted_coaching: 2, formal_retraining: 3, escalation_corrective: 4 }),
  criticalOverride: Object.freeze({ severity: 'critical', minCount: 2, tierKey: 'immediate_leadership' }),
  lookbackDays: null,
});

export const LOG = Object.freeze({ action: 'logAction', requires: Object.freeze({ note: true }), minLength: 10 });
export const ROUTE = Object.freeze({ action: 'route', requires: Object.freeze({}), minLength: 10 });
export const RESOLVE = Object.freeze({ action: 'resolve', requires: Object.freeze({ note: true }), minLength: 10 });
export const LOWER = Object.freeze({ action: 'confirmLowerTier', requires: Object.freeze({ reason: true }), minLength: 10 });

function occurrence(evaluationId, localDate, duplicateEvaluationIds = []) {
  return Object.freeze({
    evaluationId,
    duplicateEvaluationIds: Object.freeze([...duplicateEvaluationIds]),
    encounterAtIso: `${localDate}T17:10:00.000Z`,
    encounterLocalDate: localDate,
    severitySnapshot: FLAG.severity,
    flagKind: FLAG.kind,
    flagNameSnapshot: FLAG.name,
  });
}

/** The group's occurrences in order; EV-2104 is a duplicate evaluation of EV-2102's call. */
export const OCCURRENCES = Object.freeze([
  occurrence('EV-2101', '2026-09-14'),
  occurrence('EV-2102', '2026-09-21', ['EV-2104']),
  occurrence('EV-2103', '2026-09-28'),
]);

/** Score and classification of each named evaluation. */
export const SCORES = Object.freeze({
  'EV-2101': Object.freeze({ score: 76, scoreClassification: 'medium' }),
  'EV-2102': Object.freeze({ score: 58, scoreClassification: 'high' }),
  'EV-2103': Object.freeze({ score: 91, scoreClassification: 'meets_standard' }),
  'EV-2104': Object.freeze({ score: 58, scoreClassification: 'high' }),
  'EV-2105': Object.freeze({ score: 64, scoreClassification: 'high' }),
});

/** A closed, counted evaluation carrying RF-04, as GET /api/evaluations lists it for a reader who sees the case. */
export function evaluationItem(id) {
  const encounterLocal = `${(OCCURRENCES.find((o) => o.evaluationId === id)?.encounterLocalDate ?? '2026-09-07')}T13:10`;
  return closedRecord({
    id,
    ...SCORES[id],
    content: validContent({
      careNavigatorNameSnapshot: CN_RECORDED_NAME,
      mrn: MRNS[id],
      encounterLocal,
      results: { L1: result(4), L2: result(3), L3: result(4) },
      flags: { [FLAG.code]: selectedFlag(FLAG.code) },
    }),
  });
}

export const EVALUATIONS = Object.freeze(Object.keys(MRNS).map((id) => evaluationItem(id)));

const QA_LEAD = PEOPLE.qa_lead;
const OPS_LEAD = PEOPLE.ops_lead;

let entrySeq = 600;
function entryId() {
  entrySeq += 1;
  return ulidId('RCE', entrySeq);
}

function statusEntry(fromStatus, toStatus, atIso, byUserId = QA_LEAD.id) {
  return { id: entryId(), fromStatus, toStatus, atIso, byUserId, cause: byUserId ? null : { kind: 'evaluation_action', evaluationId: 'EV-2102', evaluationAction: 'closeNotEscalated', actorUserId: QA_LEAD.id }, episode: 1 };
}

function systemLog(note, atIso) {
  return { id: entryId(), type: 'system', note, byUserId: null, byRole: null, atIso, episode: 1 };
}

function actionLog(note, atIso, by = QA_LEAD, type = 'action') {
  return { id: entryId(), type, note, byUserId: by.id, byRole: by.role, atIso, episode: 1 };
}

function tierChange(direction, fromKey, toKey, count, atIso, extra = {}) {
  return {
    id: entryId(),
    atIso,
    fromKey,
    toKey,
    direction,
    count,
    byUserId: null,
    reason: null,
    cause: { kind: 'evaluation_action', evaluationId: 'EV-2103', evaluationAction: 'closeNotEscalated', actorUserId: QA_LEAD.id },
    policyId: ulidId('RCP', 1),
    policyRevisionNumber: 1,
    episode: 1,
    ...extra,
  };
}

function routing(tierKey) {
  return { id: entryId(), routedAtIso: AT.routed, routedByUserId: QA_LEAD.id, toRoles: ['ops_lead', 'program_director'], tierKey, note: NOTES.route, episode: 1 };
}

function resolution(tierKey, occurrences) {
  return {
    id: entryId(),
    resolvedAtIso: AT.resolved,
    resolvedByUserId: QA_LEAD.id,
    note: NOTES.resolve,
    countAtResolution: occurrences.length,
    evaluationIdsAtResolution: occurrences.flatMap((o) => [o.evaluationId, ...o.duplicateEvaluationIds]),
    tierKey,
    episode: 1,
  };
}

const OPENED = () => [systemLog(NOTES.opened, AT.opened)];

/** Per status: occurrences, tiers and history (episode 1, never-deleted envelope). */
function shapeFor(status) {
  const two = OCCURRENCES.slice(0, 2);
  const three = OCCURRENCES;
  switch (status) {
    case 'open':
      return {
        occurrences: two,
        requiredActionKey: 'targeted_coaching',
        computedActionKey: 'targeted_coaching',
        statusHistory: [statusEntry(null, 'open', AT.opened, null)],
        actionLog: OPENED(),
        routings: [],
        resolutions: [],
        adjustments: [],
        tierChanges: [tierChange('reset', null, 'targeted_coaching', 2, AT.opened)],
      };
    case 'action_logged':
      return {
        occurrences: three,
        requiredActionKey: 'formal_retraining',
        computedActionKey: 'formal_retraining',
        statusHistory: [statusEntry(null, 'open', AT.opened, null), statusEntry('open', 'action_logged', AT.logged)],
        actionLog: [...OPENED(), systemLog(NOTES.escalated, AT.escalated), actionLog(NOTES.action, AT.logged)],
        routings: [],
        resolutions: [],
        adjustments: [],
        tierChanges: [tierChange('reset', null, 'targeted_coaching', 2, AT.opened), tierChange('up', 'targeted_coaching', 'formal_retraining', 3, AT.escalated)],
      };
    case 'routed':
      return {
        occurrences: three,
        requiredActionKey: 'formal_retraining',
        computedActionKey: 'formal_retraining',
        statusHistory: [
          statusEntry(null, 'open', AT.opened, null),
          statusEntry('open', 'action_logged', AT.logged),
          statusEntry('action_logged', 'routed', AT.routed),
        ],
        actionLog: [...OPENED(), systemLog(NOTES.escalated, AT.escalated), actionLog(NOTES.action, AT.logged)],
        routings: [routing('formal_retraining')],
        resolutions: [],
        adjustments: [],
        tierChanges: [tierChange('reset', null, 'targeted_coaching', 2, AT.opened), tierChange('up', 'targeted_coaching', 'formal_retraining', 3, AT.escalated)],
      };
    case 'resolved':
      return {
        occurrences: two,
        requiredActionKey: 'targeted_coaching',
        computedActionKey: 'targeted_coaching',
        statusHistory: [
          statusEntry(null, 'open', AT.opened, null),
          statusEntry('open', 'action_logged', AT.logged),
          statusEntry('action_logged', 'resolved', AT.resolved),
        ],
        actionLog: [...OPENED(), actionLog(NOTES.action, AT.logged)],
        routings: [],
        resolutions: [resolution('targeted_coaching', two)],
        adjustments: [],
        tierChanges: [tierChange('reset', null, 'targeted_coaching', 2, AT.opened)],
      };
    case 'adjusted_below_threshold':
      return {
        occurrences: OCCURRENCES.slice(0, 1),
        requiredActionKey: 'targeted_coaching',
        computedActionKey: null,
        statusHistory: [statusEntry(null, 'open', AT.opened, null), statusEntry('open', 'adjusted_below_threshold', AT.adjusted, null)],
        actionLog: OPENED(),
        routings: [],
        resolutions: [],
        adjustments: [
          {
            id: entryId(),
            atIso: AT.adjusted,
            previousCount: 2,
            newCount: 1,
            previousRequiredActionKey: 'targeted_coaching',
            removedOccurrences: [{ evaluationId: 'EV-2102', reason: 'no_longer_counted' }],
            cause: { kind: 'evaluation_action', evaluationId: 'EV-2102', evaluationAction: 'adminReopen', actorUserId: PEOPLE.administrator.id },
            policyId: ulidId('RCP', 1),
            policyRevisionNumber: 1,
            episode: 1,
          },
        ],
        tierChanges: [tierChange('reset', null, 'targeted_coaching', 2, AT.opened)],
      };
    default:
      throw new Error(`No case fixture for status ${status}`);
  }
}

/**
 * A GET /api/recurrence-cases/:id `data` body in `status`: the stored case
 * plus the reader's `allowedActions` (default none) and the response-only
 * `policyRevision` (default DEFAULT_POLICY_REVISION). `overrides` replace
 * any field, `occurrences` included (`count` follows them unless given).
 */
export function caseRecord(status, { allowedActions = [], policyRevision = DEFAULT_POLICY_REVISION, ...overrides } = {}) {
  const shape = { ...shapeFor(status), ...overrides };
  const latest = [
    ...shape.statusHistory.map((e) => e.atIso),
    ...shape.actionLog.map((e) => e.atIso),
    ...shape.routings.map((e) => e.routedAtIso),
    ...shape.resolutions.map((e) => e.resolvedAtIso),
    ...shape.adjustments.map((e) => e.atIso),
    ...shape.tierChanges.map((e) => e.atIso),
  ].sort().at(-1);
  return {
    id: CASE_ID,
    version: 5,
    createdAtIso: AT.opened,
    createdByUserId: null,
    updatedAtIso: latest,
    updatedByUserId: null,
    identityKey: `${CN_ID}|${FLAG.code}|HAVEN`,
    programCode: 'HAVEN',
    careNavigatorId: CN_ID,
    flagCode: FLAG.code,
    flagKind: FLAG.kind,
    flagNameSnapshot: FLAG.name,
    severity: FLAG.severity,
    count: shape.occurrences.length,
    requiredActionSetAtIso: AT.opened,
    policyId: ulidId('RCP', 1),
    policyRevisionNumber: 1,
    windowStartDate: null,
    status,
    episode: 1,
    createdCause: { kind: 'evaluation_action', evaluationId: 'EV-2102', evaluationAction: 'closeNotEscalated', actorUserId: QA_LEAD.id },
    ...shape,
    allowedActions: allowedActions.map((a) => structuredClone(a)),
    policyRevision: structuredClone(policyRevision),
  };
}

/** Routed, required Formal Retraining held above the Targeted Coaching two occurrences support. */
export function heldCase(options = {}) {
  const two = OCCURRENCES.slice(0, 2);
  const base = caseRecord('routed', options);
  return {
    ...base,
    occurrences: two,
    count: 2,
    requiredActionKey: 'formal_retraining',
    computedActionKey: 'targeted_coaching',
    tierChanges: [...base.tierChanges, tierChange('held', 'formal_retraining', 'targeted_coaching', 2, AT.adjusted)],
    ...pick(options, ['occurrences', 'count', 'requiredActionKey', 'computedActionKey', 'tierChanges']),
  };
}

function pick(source, keys) {
  return Object.fromEntries(keys.filter((k) => k in source).map((k) => [k, source[k]]));
}

/**
 * Resolved after routing, completion evidence, an adjustment that removed
 * EV-2105 (flag removed) and a QA Lead's lowering of the held requirement:
 * every kind of history the action log shows.
 */
export function historyCase(options = {}) {
  const base = caseRecord('resolved', options);
  return {
    ...base,
    occurrences: OCCURRENCES,
    count: 3,
    requiredActionKey: 'formal_retraining',
    computedActionKey: 'formal_retraining',
    statusHistory: [
      statusEntry(null, 'open', AT.opened, null),
      statusEntry('open', 'action_logged', AT.logged),
      statusEntry('action_logged', 'routed', AT.routed),
      statusEntry('routed', 'resolved', AT.resolved),
    ],
    actionLog: [
      systemLog(NOTES.opened, AT.opened),
      systemLog(NOTES.escalated, AT.escalated),
      actionLog(NOTES.action, AT.logged),
      actionLog(NOTES.evidence, AT.evidence, OPS_LEAD, 'completion_evidence'),
    ],
    routings: [routing('escalation_corrective')],
    resolutions: [resolution('formal_retraining', OCCURRENCES)],
    adjustments: [
      {
        id: entryId(),
        atIso: AT.adjusted,
        previousCount: 4,
        newCount: 3,
        previousRequiredActionKey: 'escalation_corrective',
        removedOccurrences: [{ evaluationId: 'EV-2105', reason: 'flag_removed' }],
        cause: { kind: 'evaluation_action', evaluationId: 'EV-2105', evaluationAction: 'closeNotEscalated', actorUserId: QA_LEAD.id },
        policyId: ulidId('RCP', 1),
        policyRevisionNumber: 1,
        episode: 1,
      },
    ],
    tierChanges: [
      tierChange('reset', null, 'targeted_coaching', 2, AT.opened),
      tierChange('up', 'targeted_coaching', 'escalation_corrective', 4, AT.escalated),
      tierChange('held', 'escalation_corrective', 'formal_retraining', 3, AT.adjusted),
      tierChange('down_confirmed', 'escalation_corrective', 'formal_retraining', 3, AT.lowered, { byUserId: QA_LEAD.id, reason: NOTES.lowered, cause: null }),
    ],
  };
}

/** The MDATA Care Navigator of the case with its current name. */
export function careNavigator(name = CN_NAME) {
  return {
    id: CN_ID,
    version: 3,
    createdAtIso: '2026-09-01T17:00:00.000Z',
    createdByUserId: PEOPLE.administrator.id,
    updatedAtIso: '2026-10-07T17:00:00.000Z',
    updatedByUserId: PEOPLE.administrator.id,
    deleted: null,
    name,
    employeeId: null,
    programCodes: ['HAVEN'],
    status: 'active',
  };
}

// ---------------------------------------------------------------------------
// The App at #/recurrence/{id}

let current = null;

function meta(server) {
  return { storeEpoch: STORE_EPOCH, storeRev: server.storeRev };
}

function answerCase(server, id) {
  const queue = server.queues.get(id);
  if (queue && queue.length > 0) return queue.shift();
  const record = server.cases.get(id);
  if (!record) return replyError(404, 'NOT_FOUND', 'Recurrence case not found.');
  return reply(200, { data: record, meta: meta(server) });
}

/** GET /api/evaluations: the `ids` read answers the named evaluations in order, the rest in `meta.missing`. */
function answerEvaluations(server, request) {
  const params = new URLSearchParams(request.query ?? '');
  const ids = (params.get('ids') ?? '').split(',').filter(Boolean);
  if (server.evaluationQueue.length > 0) return server.evaluationQueue.shift();
  if (ids.length === 0) return reply(200, { data: [], meta: { ...meta(server), nextCursor: null } });
  const data = ids.map((id) => server.evaluations.get(id)).filter(Boolean);
  const missing = ids.filter((id) => !server.evaluations.has(id));
  return reply(200, { data, meta: { ...meta(server), nextCursor: null, missing } });
}

function hashCaseId(hash) {
  const match = /^#\/recurrence\/([^?/]+)/.exec(hash ?? '');
  return match ? decodeURIComponent(match[1]) : null;
}

/**
 * Render the App signed in as `role`, under fake timers at START_ISO.
 *   record        the case read GET /api/recurrence-cases/:id answers (200);
 *   records       more case reads by ID;
 *   responders    { [caseId]: responder | responder[] } answered first, in
 *                 order (reply, replyError, deferred); a case ID with neither
 *                 a record nor a queued responder answers 404 NOT_FOUND;
 *   evaluations   the evaluations GET /api/evaluations?ids= answers
 *                 (default EVALUATIONS); `evaluationResponders` are answered
 *                 first, in order;
 *   careNavigators MDATA records in the bootstrap and at
 *                 GET /api/care-navigators/:id (default the current-name
 *                 record);
 *   hash          the load hash (default the case page of `record`).
 * GET /api/recurrence-policies answers an empty list, as it does for an
 * Operational Lead (IAM-VIS-018), so the tier ladder can come only from the
 * case read's `policyRevision`.
 */
export async function openCasePage({
  role = 'qa_lead',
  record,
  records = [],
  responders = {},
  evaluations = EVALUATIONS,
  evaluationResponders = [],
  careNavigators = [careNavigator()],
  hash,
  stream = true,
} = {}) {
  useBootClock();
  const authMe = authMeFor(role);
  const all = [...(record ? [record] : []), ...records];
  const server = {
    cases: new Map(all.map((r) => [r.id, r])),
    queues: new Map(),
    evaluations: new Map(evaluations.map((e) => [e.id, e])),
    evaluationQueue: [...evaluationResponders],
    storeRev: 42,
  };
  for (const [id, responder] of Object.entries(responders)) server.queues.set(id, [].concat(responder));

  const bootstrap = bootstrapWithDirectory(authMe, DIRECTORY);
  bootstrap.data.careNavigators = careNavigators.map((cn) => ({ ...cn }));
  bootstrap.data.programCalendars = [{ ...PROGRAM_CALENDAR, timezone: PROGRAM_ZONE }];
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrap) });

  const loadHash = hash ?? `#/recurrence/${all[0]?.id ?? Object.keys(responders)[0] ?? CASE_ID}`;
  const ids = new Set([...server.cases.keys(), ...server.queues.keys(), CASE_ID, hashCaseId(loadHash)].filter(Boolean));
  for (const id of ids) fake.on('GET', `/api/recurrence-cases/${id}`, () => answerCase(server, id));
  for (const cn of careNavigators) fake.on('GET', `/api/care-navigators/${cn.id}`, () => reply(200, { data: cn, meta: meta(server) }));

  const emptyList = () => reply(200, { data: [], meta: { ...meta(server), nextCursor: null } });
  fake.on('GET', '/api/evaluations', (request) => answerEvaluations(server, request));
  fake.on('GET', '/api/recurrence-policies', emptyList);
  fake.on('GET', '/api/recurrence-cases', emptyList);
  fake.on('GET', '/api/notifications', emptyList);
  fake.on('GET', '/api/users', emptyList);
  fake.on('POST', MY_WORK_PATH, () => reply(200, { data: { items: [] }, meta: { ...meta(server), nextChangeAtIso: null } }));
  fake.on(
    'POST',
    '/api/notifications/queries/summary',
    () => reply(200, { data: { recipientUserId: authMe.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta: meta(server) }),
  );
  scriptLiveRoutes(fake);

  const live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  current = { live };
  const view = await renderApp({ fake, hash: loadHash });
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
    /** GET requests sent for the case `id` so far. */
    caseRequests: (id = CASE_ID) => fake.requestsTo('GET', `/api/recurrence-cases/${id}`),
    /** The `ids` of every GET /api/evaluations request so far, one array per request. */
    evaluationIdReads: () =>
      fake
        .requestsTo('GET', '/api/evaluations')
        .map((r) => (new URLSearchParams(r.query ?? '').get('ids') ?? '').split(',').filter(Boolean)),
    /** Store `record` as the server's current case and send its `updated` change ref. */
    async replaceCase(next) {
      server.cases.set(next.id, next);
      await emitRefs([{ collection: 'recurrenceCases', id: next.id, version: next.version, op: 'updated' }]);
    },
    /** Send an `updated` ref for `id` without changing what the read answers. */
    async touchCase(id = CASE_ID, version = 6) {
      await emitRefs([{ collection: 'recurrenceCases', id, version, op: 'updated' }]);
    },
    /** The reader lost visibility of `id`: the read answers 404 and a `revoked` ref arrives. */
    async revoke(id = CASE_ID) {
      server.cases.delete(id);
      server.queues.delete(id);
      await emitRefs([{ collection: 'recurrenceCases', id, op: 'revoked' }]);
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

/** Undo openCasePage: live globals, App globals and fake timers. */
export function closeCasePage() {
  current?.live.restore();
  current = null;
  resetAppGlobals();
  vi.useRealTimers();
}

/** A section of the case page by its stable ID (see the DOM contract above), or null. */
export function caseSection(id) {
  return document.getElementById('main-content')?.querySelector(`#${id}`) ?? null;
}

