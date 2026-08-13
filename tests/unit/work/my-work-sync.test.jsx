// App-level tests for how My Work stays current, src/work/MyWork.jsx with the
// client cache and live client (sub-slice 3d, area D1): the first-boot gate,
// the refetch triggers (change refs, users refs for leads, system events for
// Administrators, resync, meta.nextChangeAtIso), rows that leave or arrive,
// the polite announcement, the cached list on return, and the stale states.
//
// Staged under tests/_pending/unit/work/; the 3d pre-flight moves it to
// tests/unit/work/, so the imports below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (My Work: Query
// set and the first boot, Live updates; Loading, Empty, Error, and Stale
// States), the data-platform design (Boot and load lifecycle: the first boot
// waits on the role's My Work queries, every later boot ends in Ready on the
// bootstrap and My Work refetches as a background load; Status data:
// queryStatus(queryKey) and liveStatus.serverOffsetMs) and the design-system
// design (StaleMarker, polite live regions).
//
// The App is the black box (tests/helpers/ui/work-item-fixtures.js
// openMyWork): POST /api/work-items/queries/myWork answers from `server`
// (server.queue responders first), the live stream is the fake EventSource,
// fake timers start at START_ISO (Thursday 2026-10-08 12:00 EDT).
//
// DOM contract the tests rely on (beyond MyWork.test.jsx):
//   - a row highlighted as new carries the attribute data-highlighted on its
//     `li` for 2 seconds; rows of the first load are not highlighted;
//   - the StaleMarker reads "Not up to date since {formatDateTime(
//     lastLoadedAtIso, { timeZone: settings.organization.timezone })}" with a
//     Retry button, inside main;
//   - polite live regions are [aria-live="polite"] or role="status".
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { act, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createBoot } from '../../../src/data/boot.js';

import { ROLE_KEYS } from '../../../src/domain/capabilities.js';
import { myWorkQueriesFor } from '../../../src/shell/myWorkQueries.js';
import { formatDateTime } from '../../../src/ui/format.js';
import { WORK_VERB_LABELS } from '../../../src/ui/labels.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import {
  advance,
  createFakeApi,
  deferred,
  EMPTY_MY_WORK_RESPONSE,
  flush,
  MY_WORK_PATH,
  reply,
  replyError,
  scriptSignedInQas,
  track,
  useBootClock,
} from '../../helpers/server/boot-fake-api.js';
import {
  changeEvent,
  createBroadcastHub,
  createFakeEventSources,
  createLockRegistry,
  liveBootOptions,
  resyncEvent,
  scriptLiveRoutes,
  systemEvent,
} from '../../helpers/ui/fake-event-source.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import {
  at,
  bootstrapWithDirectory,
  closeMyWork,
  groupHeading,
  groupOfRow,
  HOUR,
  mainRegion,
  MINUTE,
  myWorkBody,
  openAttempt,
  openMyWork,
  ORGANIZATION_TIMEZONE,
  politeText,
  poolOwner,
  rowFor,
  START_ISO,
  textOf,
  workItem,
} from '../../helpers/ui/work-item-fixtures.js';

const SERVER_MESSAGE = 'Groundline hit an unexpected error. Try again.';
const DEBOUNCE_MS = 500;
const QUIET_MS = 2_000;

function sla(n, dueSoonAtIso, deadlineIso, followUpAtIso, extra = {}) {
  return openAttempt({ n, startedAtIso: '2026-10-08T13:00:00.000Z', dueSoonAtIso, deadlineIso, followUpAtIso, ...extra });
}

/** Overdue since Wednesday 10:00 EDT. */
const overdue = (id, n) => workItem('review', { id, sla: sla(n, '2026-10-07T13:00:00.000Z', '2026-10-07T14:00:00.000Z', '2026-10-09T14:00:00.000Z', { startedAtIso: '2026-10-06T13:00:00.000Z' }), owner: poolOwner('qa_lead') });
/** On track, deadline Friday 10:00 EDT. */
const upcoming = (id, n) => workItem('review', { id, sla: sla(n, '2026-10-09T13:00:00.000Z', '2026-10-09T14:00:00.000Z', '2026-10-12T14:00:00.000Z'), owner: poolOwner('qa_lead') });

function baseItems() {
  return [overdue('EV-1040', 1), upcoming('EV-1045', 2), workItem('continue_draft', { id: 'EV-1046' })];
}

function mainText() {
  return textOf(mainRegion());
}

function staleText(iso) {
  return `Not up to date since ${formatDateTime(iso, { timeZone: ORGANIZATION_TIMEZONE })}`;
}

async function navigate(hash) {
  await act(async () => {
    window.location.hash = hash;
  });
  await settle(30);
}

/** Advance just under the debounce, then past it; returns the myWork request counts at both points. */
async function countsAroundDebounce(page) {
  await advance(DEBOUNCE_MS - 1);
  const before = page.myWorkRequests().length;
  await advance(1);
  await settle();
  return { before, after: page.myWorkRequests().length };
}

function myWorkHeading() {
  return screen.queryByRole('heading', { level: 1, name: 'My Work' });
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeMyWork();
  resetBrowserState();
});

// ---------------------------------------------------------------------------

describe('the first boot', () => {
  // @spec UI-WORK-STATE-022
  it.each([...ROLE_KEYS])("declares exactly the one query myWork for %s, and no KPI work count", (roleKey) => {
    expect(myWorkQueriesFor(roleKey)).toEqual(['myWork']);
  });

  // @spec UI-WORK-STATE-001
  it.each([...ROLE_KEYS])('keeps the Booting screen for %s until the My Work query completes', async (role) => {
    const gate = deferred();
    const items = [overdue('EV-1040', 1)];
    const page = await openMyWork({ role, items, firstResponse: gate });
    expect(page.myWorkRequests()).toHaveLength(1);
    expect(myWorkHeading()).toBeNull();
    expect(rowFor('EV-1040')).toBeNull();

    gate.release(reply(200, myWorkBody(items)));
    await settle(40);
    expect(myWorkHeading()).not.toBeNull();
    expect(rowFor('EV-1040')).not.toBeNull();
  });

  // @spec UI-WORK-STATE-002, UI-WORK-STATE-021
  it('shows the shell LoadFailed state, without a skeleton, when the My Work query fails during the first boot', async () => {
    await openMyWork({ role: 'qa_lead', items: baseItems(), firstResponse: replyError(500, 'INTERNAL_ERROR', SERVER_MESSAGE) });
    expect(screen.getByText('Groundline could not load your workspace')).toBeInTheDocument();
    expect(screen.getByText(SERVER_MESSAGE)).toBeInTheDocument();
    expect(myWorkHeading()).toBeNull();
    expect(document.querySelector('[data-slot="skeleton"]')).toBeNull();
  });
});

describe('refetch triggers', () => {
  // @spec UI-WORK-SYNC-001
  it.each(['evaluations', 'recurrenceCases', 'slaConfigurationRequests', 'breachCategoryChangeSets'])(
    'refetches My Work 500 ms after a change ref for %s',
    async (collection) => {
      const page = await openMyWork({ role: 'qa_lead', items: baseItems() });
      const start = page.myWorkRequests().length;
      await page.emitChange([collection, 'EV-1040']);
      const { before, after } = await countsAroundDebounce(page);
      expect(before).toBe(start);
      expect(after).toBe(start + 1);
    },
  );

  // @spec UI-WORK-SYNC-001
  it('folds refs that arrive within the debounce into one refetch', async () => {
    const page = await openMyWork({ role: 'qa_lead', items: baseItems() });
    const start = page.myWorkRequests().length;
    await page.emitChange(['evaluations', 'EV-1040']);
    await advance(200);
    await page.emitChange(['recurrenceCases', 'RC-01JA4M3Z8K0000000000000001']);
    await advance(200);
    await page.emitChange(['evaluations', 'EV-1045']);
    await advance(QUIET_MS);
    expect(page.myWorkRequests()).toHaveLength(start + 1);
  });

  // @spec UI-WORK-SYNC-001
  it('does not refetch My Work for a ref of another collection', async () => {
    const page = await openMyWork({ role: 'qa_lead', items: baseItems() });
    const start = page.myWorkRequests().length;
    await page.emitChange(['careNavigators', 'CN-01JA4M3Z8K0000000000000001'], ['notifications', 'NOTIF-01JA4M3Z8K0000000000000001']);
    await advance(QUIET_MS);
    expect(page.myWorkRequests()).toHaveLength(start);
  });

  // @spec UI-WORK-SYNC-002
  it.each(['qa_lead', 'ops_lead', 'administrator'])('refetches My Work 500 ms after a users ref for %s', async (role) => {
    const page = await openMyWork({ role, items: baseItems() });
    const start = page.myWorkRequests().length;
    await page.emitChange(['users', 'USR-01JA4M3Z8K0000000000000004']);
    const { before, after } = await countsAroundDebounce(page);
    expect(before).toBe(start);
    expect(after).toBe(start + 1);
  });

  // @spec UI-WORK-SYNC-002
  it.each(['qas', 'ops_personnel', 'program_director'])('does not refetch My Work on a users ref for %s', async (role) => {
    const page = await openMyWork({ role, items: [workItem('continue_draft', { id: 'EV-1046' })] });
    const start = page.myWorkRequests().length;
    await page.emitChange(['users', 'USR-01JA4M3Z8K0000000000000004']);
    await advance(QUIET_MS);
    expect(page.myWorkRequests()).toHaveLength(start);
  });

  // @spec UI-WORK-SYNC-008
  it('refetches My Work 500 ms after a system event for an Administrator', async () => {
    const page = await openMyWork({ role: 'administrator', items: baseItems() });
    const start = page.myWorkRequests().length;
    await page.emitSystem('degraded');
    const { before, after } = await countsAroundDebounce(page);
    expect(before).toBe(start);
    expect(after).toBe(start + 1);
  });

  // @spec UI-WORK-SYNC-008
  it.each(['qa_lead', 'program_director'])('does not refetch My Work on a system event for %s', async (role) => {
    const page = await openMyWork({ role, items: baseItems() });
    const start = page.myWorkRequests().length;
    await page.emitSystem('degraded');
    await advance(QUIET_MS);
    expect(page.myWorkRequests()).toHaveLength(start);
  });

  // @spec UI-WORK-SYNC-009
  it('refetches My Work when meta.nextChangeAtIso is reached', async () => {
    const page = await openMyWork({ role: 'ops_lead', items: baseItems(), nextChangeAtIso: at(5 * MINUTE) });
    const start = page.myWorkRequests().length;
    page.server.nextChangeAtIso = null;
    await advance(5 * MINUTE - 1_000);
    expect(page.myWorkRequests()).toHaveLength(start);
    await advance(1_000);
    await settle();
    expect(page.myWorkRequests()).toHaveLength(start + 1);
    await advance(5 * MINUTE);
    expect(page.myWorkRequests()).toHaveLength(start + 1);
  });

  // @spec UI-WORK-SYNC-009
  it('judges meta.nextChangeAtIso by browser time plus the server time offset', async () => {
    const page = await openMyWork({ role: 'ops_lead', items: baseItems(), nextChangeAtIso: at(5 * MINUTE) });
    page.server.nextChangeAtIso = null;
    // The server clock runs two minutes ahead: the change is due at browser time 3 minutes.
    await page.emitHeartbeat(2 * MINUTE);
    const start = page.myWorkRequests().length;
    await advance(3 * MINUTE - 1_000);
    expect(page.myWorkRequests()).toHaveLength(start);
    await advance(1_000);
    await settle();
    expect(page.myWorkRequests()).toHaveLength(start + 1);
  });

  // @spec UI-WORK-SYNC-010
  it('refreshes a missing-owner item only on evaluations or users refs, with no other source for it', async () => {
    const missing = workItem('assign_owner', {
      id: 'EV-1047',
      sla: sla(9, '2026-10-12T13:00:00.000Z', '2026-10-12T15:00:00.000Z', '2026-10-13T15:00:00.000Z', { missingOwnerReason: 'pool_empty', currentOwner: null }),
      owner: null,
    });
    const page = await openMyWork({ role: 'qa_lead', items: [missing] });
    const start = page.myWorkRequests().length;
    const requestsBefore = page.fake.requests.length;

    await page.emitChange(['slaOwnerEpisodes', 'SOE-01JA4M3Z8K0000000000000001'], ['programSlaConfigs', 'SLC-01JA4M3Z8K0000000000000001']);
    await advance(5 * MINUTE);
    expect(page.myWorkRequests()).toHaveLength(start);
    const later = page.fake.requests.slice(requestsBefore);
    expect(later.filter((r) => `${r.path}${r.query}`.includes('EV-1047'))).toEqual([]);

    await page.emitChange(['users', 'USR-01JA4M3Z8K0000000000000003']);
    await advance(DEBOUNCE_MS);
    await settle();
    expect(page.myWorkRequests()).toHaveLength(start + 1);

    await page.emitChange(['evaluations', 'EV-1047']);
    await advance(DEBOUNCE_MS);
    await settle();
    expect(page.myWorkRequests()).toHaveLength(start + 2);
  });
});

describe('resync', () => {
  // @spec UI-WORK-SYNC-003
  it('refetches My Work as a background load once the re-bootstrap succeeds, keeping the page up meanwhile', async () => {
    const page = await openMyWork({ role: 'qa_lead', items: baseItems() });
    const start = page.myWorkRequests().length;
    const bootstrapGate = deferred();
    page.fake.on('GET', '/api/bootstrap', bootstrapGate);
    const myWorkGate = deferred();
    page.server.queue.push(myWorkGate);

    await page.emitResync('buffer_exceeded');
    await advance(DEBOUNCE_MS * 4);
    expect(page.myWorkRequests(), 'no My Work read before the bootstrap succeeds').toHaveLength(start);

    bootstrapGate.release(reply(200, bootstrapWithDirectory(page.authMe)));
    await settle(40);
    const reads = page.myWorkRequests();
    expect(reads).toHaveLength(start + 1);
    expect(reads.at(-1).headers['x-groundline-background']).toBe('1');

    // Ready on the bootstrap alone: the page and its kept rows are shown while My Work loads.
    expect(myWorkHeading()).not.toBeNull();
    expect(rowFor('EV-1040')).not.toBeNull();
    expect(screen.queryByText(/Refreshing/)).toBeNull();

    myWorkGate.release(reply(200, myWorkBody([...baseItems(), upcoming('EV-1066', 3)])));
    await settle(40);
    expect(rowFor('EV-1066')).not.toBeNull();
  });

  // @spec UI-WORK-STATE-004, UI-WORK-SYNC-003, UI-NAV-BOOT-043
  it('keeps the list with a StaleMarker when the background refetch after the re-bootstrap fails', async () => {
    const page = await openMyWork({ role: 'qa_lead', items: baseItems() });
    const loadedAt = page.server.lastOkIso;
    await advance(10 * MINUTE);
    page.server.queue.push(replyError(500, 'INTERNAL_ERROR', SERVER_MESSAGE));

    await page.emitResync('buffer_exceeded');
    await settle(40);
    expect(myWorkHeading()).not.toBeNull();
    expect(rowFor('EV-1040')).not.toBeNull();
    expect(mainText()).toContain(staleText(loadedAt));
    expect(within(mainRegion()).getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });
});

describe('rows that leave or arrive', () => {
  // @spec UI-WORK-SYNC-004
  it('removes a row the refetch no longer returns after a 150 ms fade', async () => {
    const page = await openMyWork({ role: 'qa_lead', items: baseItems() });
    page.server.items = baseItems().filter((item) => item.title !== 'EV-1045');
    await page.emitChange(['evaluations', 'EV-1045']);
    await advance(DEBOUNCE_MS);
    await settle();
    expect(page.myWorkRequests().length).toBeGreaterThan(1);
    expect(rowFor('EV-1045'), 'the departing row is still fading').not.toBeNull();
    expect(rowFor('EV-1045'), 'the departing row is in its fading state').toHaveAttribute('data-leaving');

    await advance(149);
    await settle();
    expect(rowFor('EV-1045'), 'the fade lasts 150 ms').not.toBeNull();

    await advance(1);
    await settle();
    expect(rowFor('EV-1045')).toBeNull();
    expect(rowFor('EV-1040')).not.toBeNull();
  });

  // @spec UI-WORK-SYNC-005
  it('removes a departing row at once, without a fade, while the user prefers reduced motion', async () => {
    const original = window.matchMedia;
    window.matchMedia = (query) => {
      const list = original(query);
      return /prefers-reduced-motion:\s*reduce/i.test(query) ? { ...list, matches: true } : list;
    };
    try {
      const page = await openMyWork({ role: 'qa_lead', items: baseItems() });
      page.server.items = baseItems().filter((item) => item.title !== 'EV-1045');
      await page.emitChange(['evaluations', 'EV-1045']);
      await advance(DEBOUNCE_MS);
      await settle();
      expect(rowFor('EV-1045')).toBeNull();
    } finally {
      window.matchMedia = original;
    }
  });

  // @spec UI-WORK-SYNC-006
  it('highlights a row with a new key for 2 seconds, and no row of the first load', async () => {
    const page = await openMyWork({ role: 'qa_lead', items: baseItems() });
    for (const title of ['EV-1040', 'EV-1045', 'EV-1046']) expect(rowFor(title).hasAttribute('data-highlighted')).toBe(false);

    page.server.items = [...baseItems(), upcoming('EV-1066', 3)];
    await page.emitChange(['evaluations', 'EV-1066']);
    await advance(DEBOUNCE_MS);
    await settle();
    expect(rowFor('EV-1066').hasAttribute('data-highlighted')).toBe(true);
    expect(rowFor('EV-1040').hasAttribute('data-highlighted')).toBe(false);

    await advance(1_800);
    expect(rowFor('EV-1066').hasAttribute('data-highlighted')).toBe(true);
    await advance(300);
    await settle();
    expect(rowFor('EV-1066').hasAttribute('data-highlighted')).toBe(false);
  });

  // @spec UI-WORK-SYNC-007, UI-DS-A11Y-021
  it('announces a new row politely as "New work item: {verb label} {title}"', async () => {
    const page = await openMyWork({ role: 'qa_lead', items: baseItems() });
    expect(politeText()).not.toMatch(/New work item/);

    page.server.items = [...baseItems(), upcoming('EV-1043', 3)];
    await page.emitChange(['evaluations', 'EV-1043']);
    await advance(DEBOUNCE_MS);
    await settle();
    expect(politeText()).toContain(`New work item: ${WORK_VERB_LABELS.review} EV-1043`);
    expect(politeText()).not.toMatch(/New work item: \S+ EV-1040/);
  });
});

describe('cached, stale and failed states', () => {
  // @spec UI-WORK-STATE-003
  it('renders the cached list at once when the user returns to My Work, while it refetches', async () => {
    const page = await openMyWork({ role: 'qa_lead', items: baseItems() });
    await navigate('#/notifications');
    expect(myWorkHeading()).toBeNull();

    const gate = deferred();
    page.server.queue.push(gate);
    const start = page.myWorkRequests().length;
    await navigate('#/work');
    expect(page.myWorkRequests()).toHaveLength(start + 1);
    expect(myWorkHeading()).not.toBeNull();
    expect(rowFor('EV-1040')).not.toBeNull();
    expect(mainRegion().querySelector('[data-slot="skeleton"]')).toBeNull();

    gate.release(reply(200, myWorkBody([...baseItems(), upcoming('EV-1066', 3)])));
    await settle(30);
    expect(rowFor('EV-1066')).not.toBeNull();
  });

  // @spec UI-WORK-STATE-004, UI-WORK-STATE-020, UI-WORK-STATE-021
  it('keeps the list with "Not up to date since {time}" and Retry when the load on return fails', async () => {
    const page = await openMyWork({ role: 'qa_lead', items: baseItems() });
    const loadedAt = page.server.lastOkIso;
    expect(loadedAt).toBe(START_ISO);
    await advance(10 * MINUTE);
    await navigate('#/notifications');
    page.server.queue.push(replyError(500, 'INTERNAL_ERROR', SERVER_MESSAGE));
    await navigate('#/work');

    expect(rowFor('EV-1040')).not.toBeNull();
    expect(rowFor('EV-1046')).not.toBeNull();
    expect(mainText()).toContain(staleText(loadedAt));
    expect(mainText()).not.toContain('Nothing assigned to you');
    expect(mainRegion().querySelector('[data-slot="skeleton"]')).toBeNull();

    const start = page.myWorkRequests().length;
    await act(async () => {
      within(mainRegion()).getByRole('button', { name: 'Retry' }).click();
    });
    await settle(30);
    expect(page.myWorkRequests()).toHaveLength(start + 1);
    expect(mainText()).not.toMatch(/Not up to date since/);
  });

  // @spec UI-WORK-STATE-005, UI-WORK-STATE-020, UI-WORK-STATE-021
  it("keeps the list and its counts with a StaleMarker dated from the My Work query's own load status when a background refresh fails", async () => {
    const page = await openMyWork({ role: 'qa_lead', items: baseItems() });
    const loadedAt = page.server.lastOkIso;
    await advance(7 * MINUTE);
    const overdueHeader = textOf(groupHeading('Overdue'));
    page.server.queue.push(replyError(500, 'INTERNAL_ERROR', SERVER_MESSAGE));

    await page.emitChange(['evaluations', 'EV-1040']);
    await advance(DEBOUNCE_MS);
    await settle(30);

    expect(mainText()).toContain(staleText(loadedAt));
    expect(mainText()).not.toContain(staleText(new Date().toISOString()));
    expect(within(mainRegion()).getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    for (const title of ['EV-1040', 'EV-1045', 'EV-1046']) expect(rowFor(title), title).not.toBeNull();
    expect(textOf(groupHeading('Overdue'))).toBe(overdueHeader);
    expect(mainText()).toMatch(/\b1 overdue\b/);
    expect(mainText()).not.toMatch(/\b0 overdue\b|Nothing assigned to you/);
    expect(mainRegion().querySelector('[data-slot="skeleton"]')).toBeNull();
  });

  // @spec UI-WORK-STATE-006
  it('keeps recomputing the groups from the kept SLA data while the list is stale', async () => {
    // Due soon at 12:10 EDT, deadline 14:00 EDT.
    const turning = workItem('review', { id: 'EV-1067', sla: sla(5, at(10 * MINUTE), at(2 * HOUR), at(26 * HOUR)), owner: poolOwner('qa_lead') });
    const page = await openMyWork({ role: 'qa_lead', items: [...baseItems(), turning] });
    expect(groupOfRow(rowFor('EV-1067'))).toMatch(/^Due today/i);

    page.server.queue.push(replyError(500, 'INTERNAL_ERROR', SERVER_MESSAGE));
    await page.emitChange(['evaluations', 'EV-1040']);
    await advance(DEBOUNCE_MS);
    await settle(30);
    expect(mainText()).toMatch(/Not up to date since/);
    const requests = page.myWorkRequests().length;

    await advance(10 * MINUTE);
    await settle();
    expect(groupOfRow(rowFor('EV-1067'))).toMatch(/^Due soon/i);
    expect(mainText()).toMatch(/Not up to date since/);
    expect(page.myWorkRequests()).toHaveLength(requests);
  });

  // @spec UI-WORK-STATE-020
  it('never shows an empty list or a zero count after a failed refresh of a list that had items', async () => {
    const page = await openMyWork({ role: 'qa_lead', items: [overdue('EV-1040', 1)] });
    page.server.queue.push(replyError(503, 'STORE_BUSY', 'The data store is busy. Try again.'));
    await page.emitChange(['evaluations', 'EV-1040']);
    await advance(DEBOUNCE_MS);
    await settle(30);
    expect(rowFor('EV-1040')).not.toBeNull();
    expect(textOf(groupHeading('Overdue'))).toMatch(/\b1\b/);
    expect(mainText()).not.toMatch(/\(0\)|\b0 overdue\b|Nothing assigned to you/);
  });
});


describe("the boot's live event seam for screens (boot.onLiveEvent)", () => {
  let boot;

  async function readyBootWithStream() {
    useBootClock();
    const fake = createFakeApi();
    scriptSignedInQas(fake);
    fake.on('POST', MY_WORK_PATH, reply(200, EMPTY_MY_WORK_RESPONSE));
    scriptLiveRoutes(fake);
    const sources = createFakeEventSources();
    boot = createBoot(liveBootOptions({ fake, hub: createBroadcastHub(), sources, locks: createLockRegistry().managerFor('A') }));
    track(boot.start());
    await flush();
    expect(boot.getSnapshot().state).toBe('ready');
    return sources.latest();
  }

  afterEach(() => {
    boot?.dispose();
    boot = undefined;
    vi.restoreAllMocks();
  });

  // @spec UI-WORK-SYNC-001, UI-WORK-SYNC-008, DATA-LOAD-036
  it('hands change, system, resync and connect events to every listener after the boot, isolates a throwing listener, and stops after unsubscribe and dispose', async () => {
    const stream = await readyBootWithStream();
    const seen = [];
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    boot.onLiveEvent(() => {
      throw new Error('a broken screen');
    });
    const unsubscribe = boot.onLiveEvent((type, payload) => seen.push([type, payload?.changes?.[0]?.collection ?? null]));

    stream.open();
    await flush();
    stream.emit('change', changeEvent(43, [{ collection: 'evaluations', id: 'EV-1040', version: 2, op: 'updated' }]).payload);
    stream.emit('system', systemEvent('degraded', '2.0.0'));
    await flush();
    expect(seen).toEqual([
      ['connect', null],
      ['change', 'evaluations'],
      ['system', null],
    ]);
    // The boot still handled the system event, and the throwing listener only logged.
    expect(boot.getSnapshot().systemState).toBe('degraded');
    expect(logged).toHaveBeenCalled();

    // A resync reaches the listeners too, after the boot's own re-bootstrap.
    const logsBefore = logged.mock.calls.length;
    stream.emit('resync', resyncEvent('buffer_exceeded', { storeRev: 44 }));
    await flush();
    expect(seen).toEqual([
      ['connect', null],
      ['change', 'evaluations'],
      ['system', null],
      ['resync', null],
    ]);
    expect(logged.mock.calls.length, 'the throwing listener logged the resync too').toBeGreaterThan(logsBefore);
    expect(['ready', 'refreshing', 'revalidating']).toContain(boot.getSnapshot().state);

    unsubscribe();
    stream.emit('change', changeEvent(44, [{ collection: 'evaluations', id: 'EV-1041', version: 2, op: 'updated' }]).payload);
    await flush();
    expect(seen).toHaveLength(4);

    const late = vi.fn();
    boot.onLiveEvent(late);
    boot.dispose();
    stream.emit('change', changeEvent(45, [{ collection: 'evaluations', id: 'EV-1042', version: 2, op: 'updated' }]).payload);
    await flush();
    expect(late).not.toHaveBeenCalled();
  });
});
