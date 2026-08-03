// WorkItem fixtures and the My Work app harness for the client tests of My
// Work (sub-slice 3d, area D1): tests/unit/work/workGroups.test.js,
// MyWork.test.jsx and my-work-sync.test.jsx.
//
//   ulidId(prefix, n)          a registered-prefix ID ending in `n`.
//   CALENDARS                  frozen calendar snapshots (09:00 to 18:00,
//                              Monday to Friday) in New York, Chicago and Los
//                              Angeles; the New York one is the SLA anchor
//                              snapshot of sla-close-fixtures.js.
//   openAttempt(options)       EVAL's shared open-attempt shape (WorkItem.sla),
//                              liveState stamped by attemptLiveState at
//                              `stampedAtIso` (the server's response time).
//   workItem(verb, options)    a WorkItem of the work-queues read model for a
//                              work-verb key (decision G2), with the entity
//                              type and focus the Sources per role table
//                              gives that verb and `waiting` true exactly for
//                              the waiting verbs.
//   poolOwner, userOwner       WorkItem.owner shapes.
//   myWorkBody(items, meta)    the POST /api/work-items/queries/myWork body.
//   authMeFor(roleKey)         a GET /api/auth/me body for a role key.
//   bootstrapWithDirectory()   the bootstrap of that user with extra
//                              directory entries (owners, inactive users).
//   openMyWork(options)        renders the real App at #/work under fake
//                              timers at START_ISO, with the myWork route
//                              answering from a mutable `server`, the live
//                              stream opened and a heartbeat sampled, and
//                              returns the controls the tests use.
//   closeMyWork()              undoes openMyWork's globals.
//
// Shapes follow docs/intent/workspace-ui/work-queues/work-queues-design.md
// (Work item read model, Sources per role) and the data-platform design
// (Shared conventions, Live update events). Times are business hours of the
// New York calendar unless a test picks another zone. START_ISO
// (2026-10-08T16:00:00.000Z) is Thursday 12:00 EDT, 11:00 CDT, 09:00 PDT.
//
// Final location: tests/helpers/ui/work-item-fixtures.js (imports below are
// relative to that location).
//
// Test data only: every name and ID is fictional.

import { act } from '@testing-library/react';
import { vi } from 'vitest';

import { capabilitiesFor } from '../../../src/domain/capabilities.js';
import { attemptLiveState } from '../../../src/domain/sla.js';
import {
  createFakeApi,
  reply,
  SESSION_INFO,
  START_ISO,
  STORE_EPOCH,
  useBootClock,
  userId,
} from '../server/boot-fake-api.js';
import { CALENDAR_SNAPSHOT } from '../server/sla-close-fixtures.js';
import { bootstrapFor, renderApp, resetAppGlobals, scriptSignedInFlow, settle } from '../server/signin-app-harness.js';
import {
  changeEvent,
  createFakeEventSources,
  eventSourceTarget,
  heartbeatEvent,
  installLiveGlobals,
  resyncEvent,
  scriptLiveRoutes,
  systemEvent,
} from './fake-event-source.js';

export { START_ISO, STORE_EPOCH };

export const MY_WORK_PATH = '/api/work-items/queries/myWork';
export const ORGANIZATION_TIMEZONE = 'America/New_York';
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;

/** An ISO instant `ms` after START_ISO. */
export function at(ms) {
  return new Date(Date.parse(START_ISO) + ms).toISOString();
}

/** `<prefix>-<26-character ULID>` ending in `n`. */
export function ulidId(prefix, n) {
  return `${prefix}-01JA4M3Z8K${String(n).padStart(16, '0')}`;
}

// ---------------------------------------------------------------------------
// Calendars and open attempts

export const CALENDARS = Object.freeze({
  ET: CALENDAR_SNAPSHOT,
  CT: Object.freeze({ ...CALENDAR_SNAPSHOT, timezone: 'America/Chicago' }),
  PT: Object.freeze({ ...CALENDAR_SNAPSHOT, timezone: 'America/Los_Angeles' }),
});

/** A role-pool owner of an attempt (`currentOwner` shape). */
export function poolAttemptOwner(role, n = 1) {
  return { ownershipEntryId: ulidId('OWN', n), ownerKind: 'role_pool', ownerUserId: null, ownerRole: role, ownerNameSnapshot: null };
}

/** A named owner of an attempt (`currentOwner` shape). */
export function userAttemptOwner(user, n = 1) {
  return { ownershipEntryId: ulidId('OWN', n), ownerKind: 'user', ownerUserId: user.id, ownerRole: user.role, ownerNameSnapshot: user.name };
}

/**
 * EVAL's shared open-attempt shape. Instants default to a 10-hour stage that
 * started Thursday 09:00 EDT. `liveState` is what the server stamped at
 * `stampedAtIso` (START_ISO by default); clients recompute it.
 */
export function openAttempt({
  n = 1,
  stageType = 'qa_lead_review',
  startedAtIso = '2026-10-08T13:00:00.000Z',
  dueSoonAtIso,
  deadlineIso,
  followUpAtIso,
  allowanceBusinessHours = 10,
  calendar = CALENDARS.ET,
  currentOwner = poolAttemptOwner('qa_lead', n),
  missingOwnerReason = null,
  stampedAtIso = START_ISO,
  liveState,
} = {}) {
  const attempt = {
    attemptId: ulidId('ATT', n),
    stageType,
    liveState: null,
    startedAtIso,
    deadlineIso,
    dueSoonAtIso,
    followUpAtIso,
    allowanceBusinessHours,
    calendarSnapshot: calendar,
    currentOwner,
    missingOwnerReason,
  };
  attempt.liveState = liveState ?? attemptLiveState(attempt, stampedAtIso);
  return attempt;
}

// ---------------------------------------------------------------------------
// Owners and the user directory

export const DIRECTORY_USERS = Object.freeze({
  qaLead: Object.freeze({ id: userId(2), name: 'Test QA Lead', role: 'qa_lead', status: 'active', programCodes: ['HAVEN'] }),
  qaLeadTwo: Object.freeze({ id: userId(3), name: 'Test QA Lead Two', role: 'qa_lead', status: 'active', programCodes: ['HAVEN'] }),
  opsPersonnel: Object.freeze({ id: userId(4), name: 'Test Ops Personnel', role: 'ops_personnel', status: 'active', programCodes: ['HAVEN'] }),
  inactiveQas: Object.freeze({ id: userId(5), name: 'Test QAS Former', role: 'qas', status: 'inactive', programCodes: ['HAVEN'] }),
  qas: Object.freeze({ id: userId(1), name: 'Test QAS', role: 'qas', status: 'active', programCodes: ['HAVEN'] }),
});

/** WorkItem.owner for a role pool. */
export function poolOwner(role) {
  return { kind: 'role_pool', userId: null, nameSnapshot: null, role };
}

/** WorkItem.owner for a named user; `nameSnapshot` defaults to the directory name. */
export function userOwner(user, nameSnapshot = user.name) {
  return { kind: 'user', userId: user.id, nameSnapshot, role: user.role };
}

// ---------------------------------------------------------------------------
// Work items

/** Entity type and focus per work verb (Sources per role, "Opens"). */
export const VERB_ENTITY = Object.freeze({
  continue_draft: Object.freeze({ type: 'evaluation', focus: null, waiting: false, step: 'qas_submission' }),
  rework: Object.freeze({ type: 'evaluation', focus: null, waiting: false, step: 'qas_rework' }),
  awaiting_qa_review: Object.freeze({ type: 'evaluation', focus: null, waiting: true, step: 'qa_lead_review' }),
  review: Object.freeze({ type: 'evaluation', focus: 'decision', waiting: false, step: 'qa_lead_review' }),
  verify_coaching: Object.freeze({ type: 'evaluation', focus: 'verification', waiting: false, step: 'qa_lead_verification' }),
  follow_up: Object.freeze({ type: 'evaluation', focus: 'sla', waiting: false, step: 'qas_submission' }),
  act_on_case: Object.freeze({ type: 'recurrence_case', focus: null, waiting: false, step: 'act' }),
  assign_owner: Object.freeze({ type: 'evaluation', focus: 'sla', waiting: false, step: 'qa_lead_review' }),
  with_operations: Object.freeze({ type: 'evaluation', focus: null, waiting: true, step: 'ops_coaching' }),
  coach: Object.freeze({ type: 'evaluation', focus: 'coaching', waiting: false, step: 'ops_coaching' }),
  revise_coaching: Object.freeze({ type: 'evaluation', focus: 'coaching', waiting: false, step: 'ops_coaching' }),
  coaching_draft_in_progress: Object.freeze({ type: 'evaluation', focus: 'coaching', waiting: false, step: 'ops_coaching' }),
  awaiting_verification: Object.freeze({ type: 'evaluation', focus: null, waiting: true, step: 'qa_lead_verification' }),
  log_completion_evidence: Object.freeze({ type: 'recurrence_case', focus: null, waiting: false, step: 'log' }),
  escalated_follow_up: Object.freeze({ type: 'evaluation', focus: 'sla', waiting: false, step: 'qa_lead_review' }),
  review_routed_case: Object.freeze({ type: 'recurrence_case', focus: null, waiting: false, step: 'review' }),
  awaiting_decision: Object.freeze({ type: 'sla_configuration_request', focus: null, waiting: true, step: 'decision' }),
  decide: Object.freeze({ type: 'sla_configuration_request', focus: null, waiting: false, step: 'decision' }),
  finish_setup: Object.freeze({ type: 'user', focus: null, waiting: false, step: 'setup' }),
});

const KIND_FOR_TYPE = Object.freeze({
  evaluation: 'evaluation',
  recurrence_case: 'recurrence_case',
  sla_configuration_request: 'sla_configuration_request',
  user: 'user_setup',
});

/**
 * A WorkItem for `verb`. `id` is the entity ID (an EV- number for an
 * evaluation, so `title` is the ID); `sla` is an openAttempt() or null.
 */
export function workItem(
  verb,
  {
    id,
    sla = null,
    owner = null,
    reason = null,
    context,
    createdAtIso = '2026-10-07T14:00:00.000Z',
    updatedAtIso = '2026-10-08T14:00:00.000Z',
    kind,
    entity,
    title,
  } = {},
) {
  const shape = VERB_ENTITY[verb];
  if (!shape) throw new Error(`No fixture entity for verb ${verb}`);
  const ref = entity ?? { type: shape.type, id, focus: shape.focus };
  const itemKind = kind ?? (verb === 'assign_owner' ? 'sla_missing_owner' : KIND_FOR_TYPE[ref.type]);
  return {
    key: `${itemKind}:${ref.id}:${sla?.stageType ?? shape.step}`,
    kind: itemKind,
    verb,
    entity: ref,
    title: title ?? ref.id,
    context:
      context ??
      (ref.type === 'evaluation'
        ? { careNavigatorId: ulidId('CN', 1), careNavigatorNameSnapshot: 'Test CN One', programCode: 'HAVEN', scoreClassification: 'high', score: 77.4, effectiveSeverity: 'high' }
        : { programCode: 'HAVEN' }),
    reason,
    sla,
    owner,
    createdAtIso,
    updatedAtIso,
    waiting: shape.waiting,
  };
}

/** The myWork response body. */
export function myWorkBody(items, { nextChangeAtIso = null, storeRev = 42 } = {}) {
  return { data: { items }, meta: { storeEpoch: STORE_EPOCH, storeRev, nextChangeAtIso } };
}

// ---------------------------------------------------------------------------
// Signed-in users

const ROLE_USER = Object.freeze({
  qas: { n: 1, name: 'Test QAS', email: 'qas@test.local' },
  qa_lead: { n: 2, name: 'Test QA Lead', email: 'qa.lead@test.local' },
  ops_personnel: { n: 4, name: 'Test Ops Personnel', email: 'ops@test.local' },
  ops_lead: { n: 6, name: 'Test Ops Lead', email: 'ops.lead@test.local' },
  program_director: { n: 7, name: 'Test Program Director', email: 'director@test.local' },
  administrator: { n: 8, name: 'Test Administrator', email: 'admin@test.local' },
});

/** GET /api/auth/me body for the test account of `roleKey`. */
export function authMeFor(roleKey) {
  const row = ROLE_USER[roleKey];
  if (!row) throw new Error(`No fixture user for role ${roleKey}`);
  return {
    data: {
      user: {
        id: userId(row.n),
        name: row.name,
        email: row.email,
        role: roleKey,
        programCodes: roleKey === 'administrator' ? [] : ['HAVEN'],
        capabilities: [...capabilitiesFor(roleKey)],
      },
      session: { ...SESSION_INFO },
    },
  };
}

/** The bootstrap of `authMe` whose user directory also lists `extraUsers`. */
export function bootstrapWithDirectory(authMe, extraUsers = Object.values(DIRECTORY_USERS)) {
  const body = bootstrapFor(authMe);
  const seen = new Set(body.data.users.map((u) => u.id));
  for (const u of extraUsers) {
    if (seen.has(u.id)) continue;
    seen.add(u.id);
    body.data.users.push({ id: u.id, name: u.name, role: u.role, status: u.status, programCodes: [...u.programCodes] });
  }
  return body;
}

// ---------------------------------------------------------------------------
// The App at #/work

let current = null;

/**
 * Render the App signed in as `role` at `hash`, under fake timers at
 * START_ISO. The myWork route answers from `server`:
 *   server.items, server.nextChangeAtIso   the next 200 body;
 *   server.queue                           responders (reply, replyError,
 *                                          deferred) taken first, in order;
 *   server.lastOkIso                       when the last 200 was sent.
 * `firstResponse` (a responder) answers the first-boot read instead of
 * `server`; `stream: false` leaves the live stream unopened.
 */
/** A work-count MetricValue of 0 at the boot clock, for the My Work KPI rail. */
function zeroCount(key) {
  return {
    key,
    params: {},
    unit: 'count',
    value: 0,
    numerator: null,
    denominator: null,
    n: 0,
    display: '0',
    smallSample: false,
    excluded: {},
    comparison: null,
    basis: { population: 'work', periodBasis: null, fromDate: null, toDate: null, programCodes: [], timezoneRule: null },
    timeDependent: true,
    asOfIso: new Date().toISOString(),
    definitionVersion: 1,
    drill: { key, params: {}, parts: ['population'], fingerprints: { population: '0000000000000000' } },
  };
}

export async function openMyWork({ role = 'qa_lead', items = [], nextChangeAtIso = null, hash = '#/work', firstResponse, stream = true, directory } = {}) {
  useBootClock();
  const authMe = authMeFor(role);
  const server = { items, nextChangeAtIso, queue: firstResponse ? [firstResponse] : [], lastOkIso: null, storeRev: 42 };
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrapWithDirectory(authMe, directory)) });
  fake.on('POST', MY_WORK_PATH, () => {
    if (server.queue.length > 0) return server.queue.shift();
    server.lastOkIso = new Date().toISOString();
    return reply(200, myWorkBody(server.items, { nextChangeAtIso: server.nextChangeAtIso, storeRev: server.storeRev }));
  });
  fake.on(
    'POST',
    '/api/notifications/queries/summary',
    reply(200, {
      data: { recipientUserId: authMe.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] },
      meta: { storeEpoch: STORE_EPOCH, storeRev: 42 },
    }),
  );
  // The KPI rail's work counts (work-queues design, KPI rail): each requested count answers 0.
  fake.on('POST', '/api/reports/queries/metrics', (request) =>
    reply(200, { data: { values: (request.body?.metrics ?? []).map(({ key }) => zeroCount(key)) }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } }),
  );
  const emptyList = reply(200, { data: [], meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null } });
  fake.on('GET', '/api/notifications', emptyList);
  fake.on('GET', '/api/evaluations', emptyList);
  fake.on('GET', '/api/users', emptyList);
  scriptLiveRoutes(fake);
  const live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  current = { live };
  const view = await renderApp({ fake, hash });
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

  async function emit(type, payload, options) {
    if (!source) throw new Error('The live stream is not open');
    await act(async () => {
      source.emit(type, payload, options);
    });
    await settle(10);
  }

  return {
    view,
    fake,
    server,
    authMe,
    stream: source,
    /** POST requests sent to the myWork route so far. */
    myWorkRequests: () => fake.requestsTo('POST', MY_WORK_PATH),
    /** A `change` event with one ref per [collection, id] pair. */
    async emitChange(...refs) {
      server.storeRev += 1;
      const { payload, id } = changeEvent(
        server.storeRev,
        refs.map(([collection, recordId]) => ({ collection, id: recordId, version: 2, op: 'updated' })),
      );
      await emit('change', payload, { id });
    },
    /** A heartbeat whose server time is browser time plus `offsetMs`. */
    async emitHeartbeat(offsetMs = 0) {
      await emit('heartbeat', heartbeatEvent(new Date(Date.now() + offsetMs).toISOString(), { storeRev: server.storeRev }));
    },
    async emitSystem(state, appVersion = '2.0.0') {
      await emit('system', systemEvent(state, appVersion));
    },
    async emitResync(reason = 'buffer_exceeded') {
      await emit('resync', resyncEvent(reason, { storeRev: server.storeRev }));
    },
  };
}

/** Undo openMyWork: live globals, App globals and fake timers. */
export function closeMyWork() {
  current?.live.restore();
  current = null;
  resetAppGlobals();
  vi.useRealTimers();
}

// ---------------------------------------------------------------------------
// Reading the My Work screen

/** The routed page's main element. */
export function mainRegion() {
  return document.getElementById('main-content');
}

/** The group headers (h2) in the main region, in document order. */
export function groupHeadings() {
  return [...(mainRegion()?.querySelectorAll('h2') ?? [])];
}

/** The h2 whose text starts with `label` (case-insensitive), or null. */
export function groupHeading(label) {
  const want = label.toLowerCase();
  return groupHeadings().find((h) => (h.textContent ?? '').trim().toLowerCase().startsWith(want)) ?? null;
}

/** Every work row: an `li` in main holding a link, innermost first-level rows only. */
export function workRows() {
  const items = [...(mainRegion()?.querySelectorAll('li') ?? [])].filter((li) => li.querySelector('a[href]'));
  return items.filter((li) => !items.some((other) => other !== li && li.contains(other)));
}

/** The row whose link names `title`, or null. */
export function rowFor(title) {
  return workRows().find((li) => [...li.querySelectorAll('a[href]')].some((a) => (a.textContent ?? '').includes(title))) ?? null;
}

/** The group label (h2 text) a row sits under: the last h2 before it. */
export function groupOfRow(row) {
  let found = null;
  for (const h of groupHeadings()) {
    if (h.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING) found = h;
  }
  return (found?.textContent ?? '').trim();
}

/** Text with runs of whitespace folded to one space. */
export function textOf(el) {
  return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/** The text of every polite live region on the page. */
export function politeText() {
  return [...document.querySelectorAll('[aria-live="polite"], [role="status"]')].map((el) => el.textContent ?? '').join(' ');
}
