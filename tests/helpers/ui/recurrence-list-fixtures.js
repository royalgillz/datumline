// Recurrence case list fixtures and the case list app harness for the client
// tests of the Recurrence case list at #/recurrence (sub-slice 8, area A7):
// tests/unit/work/RecurrenceCasesPage.test.jsx.
//
//   CN2_ID, CN2_NAME             a second Care Navigator for multi-row lists.
//   LIST_PATH                    GET /api/recurrence-cases.
//   listItem(status, o)          one GET /api/recurrence-cases item: the case
//                                read body of recurrence-case-fixtures.js
//                                caseRecord with its overrides (`id`,
//                                `careNavigatorId`, `flagCode` and the rest).
//   listPage(items, o)           a 200 list answer with `meta.nextCursor`
//                                and no total (the RECUR read returns none).
//   openCaseList(options)        renders the real App signed in as `role` at
//                                `#/recurrence` plus `query`, under fake timers
//                                at START_ISO, the list read answering from a
//                                replaceable `server` function, the live
//                                stream opened.
//   closeCaseList()              undoes openCaseList's globals.
//   caseLinks()                  the links to case pages inside main, in
//                                document order.
//
// Shapes follow docs/intent/recurrence/recurrence-design.md (Human Actions and
// API: the list read, its filters `programCode`, `status`, `active`,
// `requiredActionKey`, `careNavigatorId`, `flagCode`, `cursor` and `limit`,
// stored order, `meta.nextCursor`), the data-platform design (read envelope,
// change refs) and decision G188 in docs/research/slice8/decisions-8.md (the
// list over GET /api/recurrence-cases with cursor paging and no row range).
//
// The live client's `?ids=` refetches of the list path are answered here from
// every item a list answer has served, and are left out of listRequests(), so
// a test sees only the page's own list reads.
//
// Final location: tests/helpers/ui/recurrence-list-fixtures.js (imports below
// are relative to that location).
//
// Test data only: every name, MRN, note and ID is fictional.

import { act } from '@testing-library/react';
import { vi } from 'vitest';

import { createFakeApi, reply, STORE_EPOCH, useBootClock } from '../server/boot-fake-api.js';
import { PROGRAM_CALENDAR } from '../server/sla-close-fixtures.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow, settle } from '../server/signin-app-harness.js';
import { DIRECTORY, MY_WORK_PATH } from './evaluation-projections.js';
import {
  changeEvent,
  createFakeEventSources,
  eventSourceTarget,
  heartbeatEvent,
  installLiveGlobals,
  scriptLiveRoutes,
} from './fake-event-source.js';
import { careNavigator, caseRecord, EVALUATIONS, PROGRAM_ZONE } from './recurrence-case-fixtures.js';
import { authMeFor, bootstrapWithDirectory, ulidId } from './work-item-fixtures.js';

export const LIST_PATH = '/api/recurrence-cases';
export const CN2_ID = ulidId('CN', 402);
export const CN2_NAME = 'Test Navigator Two';

/** One list item: caseRecord(status, overrides), so `id`, `careNavigatorId`, `flagCode` and the rest can be set. */
export function listItem(status, overrides = {}) {
  const item = caseRecord(status, overrides);
  return { ...item, identityKey: `${item.careNavigatorId}|${item.flagCode}|${item.programCode}` };
}

/** A 200 answer of the list read: `data` in stored order, `meta.nextCursor`, no total. */
export function listPage(items, { nextCursor = null, storeRev = 42 } = {}) {
  return reply(200, { data: items.map((item) => structuredClone(item)), meta: { storeEpoch: STORE_EPOCH, storeRev, nextCursor } });
}

let current = null;

/**
 * Render the App signed in as `role` at `#/recurrence` (plus `?{query}` when
 * given), under fake timers at START_ISO.
 *   server         (params: URLSearchParams, request) => responder for each
 *                  list read (default: an empty page); replace it later with
 *                  setServer(fn);
 *   careNavigators MDATA records in the bootstrap (default the current-name
 *                  record of recurrence-case-fixtures.js);
 *   stream         open the live stream (default true).
 * GET /api/evaluations answers the case fixtures' evaluations, MRNs included,
 * so a page that read them could only hide an MRN by not showing it.
 */
export async function openCaseList({ role = 'qa_lead', query = '', server = () => listPage([]), careNavigators = [careNavigator()], stream = true } = {}) {
  useBootClock();
  const authMe = authMeFor(role);
  const state = { answer: server, served: new Map(), storeRev: 42 };
  const meta = () => ({ storeEpoch: STORE_EPOCH, storeRev: state.storeRev });

  const bootstrap = bootstrapWithDirectory(authMe, DIRECTORY);
  bootstrap.data.careNavigators = careNavigators.map((cn) => ({ ...cn }));
  bootstrap.data.programCalendars = [{ ...PROGRAM_CALENDAR, timezone: PROGRAM_ZONE }];
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrap) });

  fake.on('GET', LIST_PATH, (request) => {
    const params = new URLSearchParams(request.query ?? '');
    if (params.has('ids')) {
      const ids = (params.get('ids') ?? '').split(',').filter(Boolean);
      const data = ids.map((id) => state.served.get(id)).filter(Boolean);
      return reply(200, { data, meta: { ...meta(), nextCursor: null, missing: ids.filter((id) => !state.served.has(id)) } });
    }
    const responder = state.answer(params, request);
    if (responder?.kind === 'reply' && Array.isArray(responder.body?.data)) {
      for (const item of responder.body.data) state.served.set(item.id, item);
    }
    return responder;
  });
  const emptyList = () => reply(200, { data: [], meta: { ...meta(), nextCursor: null } });
  fake.on('GET', '/api/evaluations', () => reply(200, { data: EVALUATIONS, meta: { ...meta(), nextCursor: null } }));
  fake.on('GET', '/api/recurrence-policies', emptyList);
  fake.on('GET', '/api/notifications', emptyList);
  fake.on('GET', '/api/users', emptyList);
  fake.on('POST', MY_WORK_PATH, () => reply(200, { data: { items: [] }, meta: { ...meta(), nextChangeAtIso: null } }));
  fake.on(
    'POST',
    '/api/notifications/queries/summary',
    () => reply(200, { data: { recipientUserId: authMe.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta: meta() }),
  );
  scriptLiveRoutes(fake);

  const live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  current = { live };
  const view = await renderApp({ fake, hash: query ? `#/recurrence?${query}` : '#/recurrence' });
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

  return {
    view,
    fake,
    authMe,
    /** The query of every list read the page sent so far (live `?ids=` refetches left out). */
    listRequests: () =>
      fake
        .requestsTo('GET', LIST_PATH)
        .map((r) => new URLSearchParams(r.query ?? ''))
        .filter((params) => !params.has('ids')),
    /** Replace what the list read answers from now on. */
    setServer(next) {
      state.answer = next;
    },
    /** A `change` event carrying `refs` (DATA change refs), without moving the clock. */
    async emitRefs(refs) {
      if (!source) throw new Error('The live stream is not open');
      state.storeRev += 1;
      const { payload, id } = changeEvent(state.storeRev, refs);
      await act(async () => {
        source.emit('change', payload, { id });
      });
      await settle(20);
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

/** Undo openCaseList: live globals, App globals and fake timers. */
export function closeCaseList() {
  current?.live.restore();
  current = null;
  resetAppGlobals();
  vi.useRealTimers();
}

/** The links to case pages inside main, in document order. */
export function caseLinks() {
  const main = document.getElementById('main-content');
  return main ? [...main.querySelectorAll('a[href^="#/recurrence/"]')] : [];
}
