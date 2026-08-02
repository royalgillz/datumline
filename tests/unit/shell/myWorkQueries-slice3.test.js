// Unit tests for the role's My Work query set from build slice 3,
// src/shell/myWorkQueries.js (sub-slice 3b, area B4), and for the first boot
// taking its gate from it.
//
// Staged under tests/_pending/unit/shell/; the 3b pre-flight moves it unchanged
// to tests/unit/shell/, so the imports below are relative to that final place.
// The slice-2 cases of tests/unit/shell/myWorkQueries.test.js ("returns []
// for every role") describe the superseded build slice and go when this file
// lands; its static check that src/data or src/app imports the module stays.
//
// Expected behavior comes from the shell-and-navigation design (Boot and
// Session States, The role's My Work queries: "From build slice 3 it returns
// ['myWork'] for every role: UI-WORK's single myWork query computes every item
// kind a role can receive. The KPI rail's work counts are never part of the
// set."), the data-platform design (Boot and load lifecycle: "The first boot
// after page load or sign-in requires GET /api/bootstrap and the My Work
// queries Workspace UI declares for the caller's role; a failure in either
// blocks Ready") and the work-queues design (the myWork query is POST
// /api/work-items/queries/myWork).
//
// Module contract under test:
//   myWorkQueriesFor(roleKey) -> a frozen list of query keys;
//   createBoot(...) reads the caller's set from it and, on a first boot,
//   enters ready only once GET /api/bootstrap and each query in the set
//   succeed (boot.cache holds the query's status, decision G35).
//
// Vitest project 'ui' (jsdom), fake timers for the boot cases. Test data only.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createBoot } from '../../../src/data/boot.js';
import { ROLE_KEYS } from '../../../src/domain/capabilities.js';
import { myWorkQueriesFor } from '../../../src/shell/myWorkQueries.js';
import {
  AUTH_ME_QA_LEAD,
  AUTH_ME_QAS,
  bootstrapWith,
  createFakeApi,
  deferred,
  flush,
  reply,
  replyError,
  scriptSignedInQas,
  STORE_EPOCH,
  track,
  trackSnapshots,
  useBootClock,
} from '../../helpers/server/boot-fake-api.js';
import { createFakeEventSources, liveBootOptions, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';

const MY_WORK_PATH = '/api/work-items/queries/myWork';
const MY_WORK_BODY = Object.freeze({ data: { items: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } });
const SERVER_MESSAGE = 'Groundline hit an unexpected error. Try again.';

describe('myWorkQueriesFor from build slice 3', () => {
  // @spec UI-NAV-WORKQ-001
  it.each([...ROLE_KEYS])("returns ['myWork'] for %s", (roleKey) => {
    expect(myWorkQueriesFor(roleKey)).toEqual(['myWork']);
  });

  // @spec UI-NAV-WORKQ-001
  it('never includes the KPI rail work counts', () => {
    for (const roleKey of ROLE_KEYS) {
      expect(myWorkQueriesFor(roleKey).some((key) => /count/i.test(key))).toBe(false);
    }
  });

  // @spec UI-NAV-WORKQ-001
  it('returns a list the caller cannot use to change the declaration', () => {
    const first = myWorkQueriesFor('qa_lead');
    try {
      first.push('workCounts');
    } catch {
      // a frozen list refuses the push, which is also correct
    }
    expect(myWorkQueriesFor('qa_lead')).toEqual(['myWork']);
  });
});

describe('the first boot gate', () => {
  let fake;
  let boot;

  function startBoot(authMe) {
    fake = createFakeApi();
    scriptSignedInQas(fake, {
      bootstrap: reply(
        200,
        bootstrapWith((copy) => {
          copy.data.user = structuredClone(authMe.data.user);
        }),
      ),
    });
    fake.on('GET', '/api/auth/me', reply(200, authMe));
    scriptLiveRoutes(fake);
    const sources = createFakeEventSources();
    vi.stubGlobal('EventSource', sources.EventSource);
    boot = createBoot(liveBootOptions({ fake, sources }));
  }

  beforeEach(() => {
    useBootClock();
    window.location.hash = '#/work';
  });

  afterEach(() => {
    boot?.dispose?.();
    boot = undefined;
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  // @spec UI-NAV-WORKQ-001
  it.each([
    ['qas', AUTH_ME_QAS],
    ['qa_lead', AUTH_ME_QA_LEAD],
  ])('waits for the myWork query of a %s before entering ready', async (_roleKey, authMe) => {
    startBoot(authMe);
    const gate = deferred();
    fake.on('POST', MY_WORK_PATH, gate);

    track(boot.start());
    await flush();

    expect(fake.requestsTo('GET', '/api/bootstrap')).toHaveLength(1);
    expect(fake.requestsTo('POST', MY_WORK_PATH)).toHaveLength(1);
    expect(boot.getSnapshot().state).toBe('booting');

    gate.release(reply(200, MY_WORK_BODY));
    await flush();

    expect(boot.getSnapshot().state).toBe('ready');
    expect(boot.cache.queryStatus('myWork')).toMatchObject({ state: 'loaded', lastFailure: null });
  });

  // @spec UI-NAV-WORKQ-001
  it('enters load_failed, never ready, when the first boot myWork query fails', async () => {
    startBoot(AUTH_ME_QAS);
    fake.on('POST', MY_WORK_PATH, replyError(500, 'INTERNAL_ERROR', SERVER_MESSAGE, { requestId: 'req-mywork-first' }));
    const seen = trackSnapshots(boot);

    track(boot.start());
    await flush();

    expect(seen.states()).not.toContain('ready');
    expect(boot.getSnapshot().state).toBe('load_failed');
    expect(boot.getSnapshot().failure).toMatchObject({ code: 'INTERNAL_ERROR', status: 500, message: SERVER_MESSAGE, requestId: 'req-mywork-first' });
  });
});
