// App-level tests for the My Work KPI rail, src/work/KpiRail.jsx inside
// src/work/MyWork.jsx (sub-slice 3e, area E4): the work counts each role's
// rail shows (decision G7), no delta, the drill link through RPT's
// drill-target encoding, values taken only from RPT, the rail never holding
// the shell's Ready, and the card states (first-load skeleton, empty, error
// with Retry, stale note after a failed background refresh).
//
// Staged under tests/_pending/unit/work/; the 3e pre-flight moves it to
// tests/unit/work/, so the imports below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (My Work: KPI
// rail; Loading, Empty, Error, and Stale States), docs/intent/reporting/
// reporting-design.md (Work counts: "Work counts carry no delta", "Every work
// count drills through the drill-down query, never through the All
// Evaluations list", "The work counts served to My Work carry
// meta.nextChangeAtIso ... and the client refetches at that instant"; The
// MetricValue contract; Drill-target encoding; Insights Pages and Work
// Counts), the shell design (the #/insights/drill route) and decision G7 of
// docs/research/slice3/decisions-3.md.
//
// Contract the tests fix where the designs leave the shape open:
//   - the rail reads POST /api/reports/queries/metrics with body
//     `{ metrics: [{ key, params }] }` (one request for the rail or one per
//     card; the responder below answers either), response
//     `{ data: { values }, meta: { storeEpoch, storeRev, nextChangeAtIso } }`
//     with `values[i]` the MetricValue or MetricError of `metrics[i]`, as
//     tests/api/reports/work-counts.test.js fixes it;
//   - the rail root carries data-slot="kpi-rail" and each card, loading or
//     loaded, is a MetricCard (data-slot="metric-card"); a loading card holds
//     the UI-DS Skeleton (data-slot="skeleton");
//   - each card's drill target is `{ key, params, part: 'population',
//     asOfIso: value.asOfIso, storeEpoch: meta.storeEpoch,
//     fp: value.drill.fingerprints.population }` (a work count drills its
//     whole population, with no group);
//   - a card names its figure with the catalog label METRICS[key].label;
//   - the stale note shows formatDateTime(lastLoadedAtIso, { timeZone:
//     settings.organization.timezone }).
//
// The App is the black box: openRail below renders it signed in at #/work
// with the fake API of boot-fake-api.js (myWork answered from fixed items,
// metrics from a mutable `server`), under fake timers at START_ISO.
//
// Not covered here: the rail beside or above the list (UI-WORK-ROW-012, 013),
// which needs real layout and is checked in tests/e2e/drill.spec.js.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { decodeDrillTarget, encodeDrillTarget, METRICS } from '../../../src/domain/metrics.js';
import { formatDateTime } from '../../../src/ui/format.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { createFakeApi, deferred, hang, reply, replyError, useBootClock } from '../../helpers/server/boot-fake-api.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow, settle } from '../../helpers/server/signin-app-harness.js';
import { createFakeEventSources, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import {
  at,
  authMeFor,
  bootstrapWithDirectory,
  mainRegion,
  MINUTE,
  MY_WORK_PATH,
  myWorkBody,
  openAttempt,
  ORGANIZATION_TIMEZONE,
  poolOwner,
  rowFor,
  START_ISO,
  STORE_EPOCH,
  textOf,
  workItem,
} from '../../helpers/ui/work-item-fixtures.js';

const METRICS_PATH = '/api/reports/queries/metrics';
const DRILL_PATH = '/api/reports/queries/drilldown';

/** Decision G7: the work counts each role's My Work KPI rail shows. */
const KPI_COUNTS = Object.freeze({
  qas: Object.freeze(['queue.my_drafts', 'queue.my_returned']),
  ops_personnel: Object.freeze(['queue.my_coaching']),
  qa_lead: Object.freeze(['queue.awaiting_review', 'queue.awaiting_verification', 'queue.overdue']),
  ops_lead: Object.freeze(['queue.open_operations', 'queue.overdue', 'queue.recurrence_routed']),
  program_director: Object.freeze(['queue.overdue', 'queue.critical_open', 'queue.recurrence_routed']),
  administrator: Object.freeze(['queue.overdue', 'queue.critical_open', 'queue.awaiting_review']),
});
const ROLES = Object.keys(KPI_COUNTS);

/** Server counts; none shares a digit with the item counts the tests build (1 to 3). */
const COUNTS = Object.freeze({
  'queue.my_drafts': 58,
  'queue.my_returned': 69,
  'queue.my_coaching': 74,
  'queue.awaiting_review': 75,
  'queue.awaiting_verification': 86,
  'queue.overdue': 47,
  'queue.open_operations': 94,
  'queue.recurrence_routed': 48,
  'queue.critical_open': 57,
});

/** A 16-hex-digit fingerprint per key. */
const FP = Object.freeze(Object.fromEntries(Object.keys(COUNTS).map((key, i) => [key, `a1b2c3d4e5f6${String(i).padStart(4, '0')}`])));

const SERVER_MESSAGE = 'Groundline hit an unexpected error. Try again.';
const METRIC_FAILED_MESSAGE = 'This figure could not be computed.';
const METRIC_REQUEST_ID = 'req-test-kpi-0042';
const COMPARISON = Object.freeze({ previousValue: 68, delta: 7, previousN: 68, fromDate: '2026-09-08', toDate: '2026-10-07', suppressed: null });

// ---------------------------------------------------------------------------
// Fixtures

function countValue(key, value, { comparison = null } = {}) {
  return {
    key,
    params: {},
    unit: 'count',
    value,
    numerator: null,
    denominator: null,
    n: value ?? 0,
    display: value === null ? 'No data' : String(value),
    smallSample: false,
    excluded: {},
    comparison,
    basis: { population: 'work', periodBasis: 'as_of', fromDate: null, toDate: null, programCodes: [], timezoneRule: 'program' },
    timeDependent: true,
    asOfIso: START_ISO,
    definitionVersion: 1,
    drill: { key, params: {}, parts: ['population'], fingerprints: { population: FP[key] } },
  };
}

function metricError(key) {
  return { key, params: {}, error: { code: 'METRIC_FAILED', message: METRIC_FAILED_MESSAGE, details: { requestId: METRIC_REQUEST_ID } } };
}

function expectedTarget(key) {
  return { key, params: {}, part: 'population', asOfIso: START_ISO, storeEpoch: STORE_EPOCH, fp: FP[key] };
}

/** Overdue since Wednesday 10:00 EDT. */
function overdueItem(id, n) {
  return workItem('review', {
    id,
    sla: openAttempt({ n, startedAtIso: '2026-10-06T13:00:00.000Z', dueSoonAtIso: '2026-10-07T13:00:00.000Z', deadlineIso: '2026-10-07T14:00:00.000Z', followUpAtIso: '2026-10-09T14:00:00.000Z' }),
    owner: poolOwner('qa_lead'),
  });
}

// ---------------------------------------------------------------------------
// Harness: the App at #/work with the metrics route answering from `server`

let live = null;

/**
 * Render the App signed in as `role` at #/work. The metrics route answers
 * from `server`:
 *   server.counts           key to count (null for an empty figure);
 *   server.failing          keys answered with a MetricError;
 *   server.comparison       a comparison put on every value;
 *   server.nextChangeAtIso  the meta.nextChangeAtIso of each answer;
 *   server.override         when set, a function returning the responder
 *                           for every request (hang, error, a deferred);
 *   server.lastOkIso        when the last 200 was sent.
 */
async function openRail({ role = 'qa_lead', items = [overdueItem('EV-1040', 1)], counts = COUNTS, failing = [], comparison = null, nextChangeAtIso = null, override = null } = {}) {
  useBootClock();
  const authMe = authMeFor(role);
  const server = { counts: { ...counts }, failing: new Set(failing), comparison, nextChangeAtIso, override, lastOkIso: null };
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrapWithDirectory(authMe)) });
  fake.on('POST', MY_WORK_PATH, reply(200, myWorkBody(items)));
  fake.on('POST', METRICS_PATH, (request) => {
    if (server.override) return server.override(request);
    server.lastOkIso = new Date().toISOString();
    const values = (request.body?.metrics ?? []).map(({ key }) =>
      server.failing.has(key) ? metricError(key) : countValue(key, key in server.counts ? server.counts[key] : 0, { comparison: server.comparison }),
    );
    return reply(200, { data: { values }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: server.nextChangeAtIso } });
  });
  fake.on(
    'POST',
    '/api/notifications/queries/summary',
    reply(200, { data: { recipientUserId: authMe.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42 } }),
  );
  const emptyList = reply(200, { data: [], meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null } });
  fake.on('GET', '/api/notifications', emptyList);
  fake.on('GET', '/api/evaluations', emptyList);
  fake.on('GET', '/api/users', emptyList);
  fake.on('POST', DRILL_PATH, reply(200, { data: [], meta: { storeEpoch: STORE_EPOCH, storeRev: 42, total: 0, nextCursor: null, changedSinceFigure: false } }));
  scriptLiveRoutes(fake);
  live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  const view = await renderApp({ fake, hash: '#/work' });
  await settle(40);
  return {
    view,
    fake,
    server,
    metricsRequests: () => fake.requestsTo('POST', METRICS_PATH),
    /** Every metric key requested so far, sorted, without repeats. */
    requestedKeys: () => [...new Set(fake.requestsTo('POST', METRICS_PATH).flatMap((r) => (r.body?.metrics ?? []).map((m) => m.key)))].sort(),
  };
}

function closeRail() {
  live?.restore();
  live = null;
  resetAppGlobals();
  vi.useRealTimers();
}

// ---------------------------------------------------------------------------
// Reading the rail

function rail() {
  return mainRegion()?.querySelector('[data-slot="kpi-rail"]') ?? null;
}

function railCards() {
  return [...(rail()?.querySelectorAll('[data-slot="metric-card"]') ?? [])];
}

function cardLink(card) {
  return card.tagName === 'A' ? card : card.querySelector('a[href]');
}

function cardHref(card) {
  return cardLink(card)?.getAttribute('href') ?? null;
}

function queryOf(href) {
  return href.slice(href.indexOf('?') + 1);
}

// A failed card has no figure, so no drill target and no link (MetricValue
// contract: a MetricError carries no fingerprint; UI-DS-CHART-009): the rail
// names each card's count on its wrapper (`data-metric-key`, as the
// ground-truth panel does), and a loaded card's key also reads from its link.
function cardKey(card) {
  const named = card.closest('[data-metric-key]')?.getAttribute('data-metric-key');
  if (named) return named;
  const href = cardHref(card);
  return href ? new URLSearchParams(queryOf(href)).get('key') : null;
}

function cardFor(key) {
  return railCards().find((card) => cardKey(card) === key) ?? null;
}

function myWorkHeading() {
  return screen.queryByRole('heading', { level: 1, name: 'My Work' });
}

// Testing Library's async wrapper waits on setTimeout(0) after every user-event
// call and advances it only through a `jest` global; under Vitest fake timers it
// is given vi's clock, as tests/unit/work/MyWork.test.jsx does (removed by
// vi.unstubAllGlobals in resetAppGlobals).
function clicker() {
  vi.stubGlobal('jest', { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) });
  return userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeRail();
  resetBrowserState();
});

// ---------------------------------------------------------------------------

describe('the cards each role sees', () => {
  // @spec UI-WORK-KPI-001, RPT-PAGE-001
  it.each(ROLES)('shows %s at most three cards, exactly its decision-G7 work counts, each with its catalog name and RPT value', async (role) => {
    const page = await openRail({ role });
    const keys = KPI_COUNTS[role];

    expect(page.requestedKeys()).toEqual([...keys].sort());
    for (const request of page.metricsRequests()) {
      for (const m of request.body.metrics) expect(m.params ?? {}, m.key).toEqual({});
    }

    const cards = railCards();
    expect(cards.length).toBeLessThanOrEqual(3);
    expect(cards).toHaveLength(keys.length);
    expect(cards.map(cardKey).sort()).toEqual([...keys].sort());
    // In the order of the UI-WORK-KPI-001 table, not merely the same set.
    expect(cards.map(cardKey)).toEqual([...keys]);
    for (const key of keys) {
      const text = textOf(cardFor(key));
      expect(text, key).toContain(METRICS[key].label);
      expect(text, key).toContain(String(COUNTS[key]));
    }
  });

  // @spec UI-WORK-KPI-005
  it.each([
    ['qa_lead', 'Overdue in QA Lead stages'],
    ['ops_lead', 'Overdue coaching'],
    ['program_director', 'Overdue, escalated to you'],
    ['administrator', 'Overdue, every stage'],
  ])('names the %s queue.overdue card by the scope its count covers, and every other card by its catalog label', async (role, name) => {
    await openRail({ role });
    // The card's name is the first text in it (MetricCard: the name above the value).
    const heading = (key) => cardFor(key).querySelector('.text-muted')?.textContent.trim();
    expect(textOf(cardFor('queue.overdue'))).toContain(name);
    expect(heading('queue.overdue')).toBe(name);
    for (const key of KPI_COUNTS[role].filter((k) => k !== 'queue.overdue')) expect(heading(key), key).toBe(METRICS[key].label);
  });

  // @spec UI-WORK-KPI-001
  it('shows no delta on any card, even when a response carries a comparison', async () => {
    await openRail({ role: 'qa_lead', comparison: COMPARISON });
    const cards = railCards();
    expect(cards).toHaveLength(KPI_COUNTS.qa_lead.length);
    for (const card of cards) {
      expect(textOf(card), cardKey(card)).toContain(String(COUNTS[cardKey(card)]));
      expect(textOf(card), cardKey(card)).not.toMatch(/\b(?:up|down)\b|previous|\bdelta\b|[+−]\s?7\b|\b68\b/i);
    }
  });
});

describe('the drill link', () => {
  // @spec UI-WORK-KPI-002, RPT-DRILL-024
  it.each(ROLES)('links each %s card to #/insights/drill with the drill-target encoding of its figure, never to the Evaluations list', async (role) => {
    await openRail({ role });
    for (const key of KPI_COUNTS[role]) {
      const card = cardFor(key);
      expect(card, key).not.toBeNull();
      expect(cardHref(card), key).toBe(`#/insights/drill?${encodeDrillTarget(expectedTarget(key))}`);
    }
    for (const a of rail().querySelectorAll('a[href]')) {
      expect(a.getAttribute('href')).not.toMatch(/^#\/evaluations(?:[?/]|$)/);
    }
  });

  // @spec UI-WORK-KPI-002, RPT-PAGE-001, RPT-DRILL-024
  it('opens the drill route of the card and runs the drill-down query for that figure, not the All Evaluations list', async () => {
    const page = await openRail({ role: 'qa_lead' });
    const card = cardFor('queue.awaiting_review');
    const href = cardHref(card);
    const listReadsBefore = page.fake.requestsTo('GET', '/api/evaluations').length;

    await clicker().click(cardLink(card));
    // Under fake timers jsdom never delivers the click's hashchange; dispatch it as a browser does
    // (tests/helpers/ui/evaluation-projections.js navigateTo).
    await act(async () => {
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    await settle(40);

    expect(window.location.hash).toBe(href);
    const drills = page.fake.requestsTo('POST', DRILL_PATH);
    expect(drills.length).toBeGreaterThanOrEqual(1);
    const { target, errors } = decodeDrillTarget(queryOf(href));
    expect(errors).toEqual({});
    expect(drills.at(-1).body).toMatchObject(JSON.parse(JSON.stringify(target)));
    expect(drills.at(-1).body).toMatchObject({ key: 'queue.awaiting_review', part: 'population', asOfIso: START_ISO, storeEpoch: STORE_EPOCH, fp: FP['queue.awaiting_review'] });
    expect(page.fake.requestsTo('GET', '/api/evaluations').length).toBe(listReadsBefore);
  });
});

describe('values come from RPT only', () => {
  // @spec UI-WORK-KPI-003
  it('shows the counts RPT returns, not counts of the My Work items', async () => {
    const items = [
      workItem('continue_draft', { id: 'EV-1046' }),
      workItem('continue_draft', { id: 'EV-1047' }),
      workItem('continue_draft', { id: 'EV-1049' }),
      workItem('rework', {
        id: 'EV-1041',
        sla: openAttempt({ n: 3, stageType: 'qas_rework', dueSoonAtIso: '2026-10-08T15:00:00.000Z', deadlineIso: '2026-10-08T18:00:00.000Z', followUpAtIso: '2026-10-09T18:00:00.000Z' }),
      }),
    ];
    await openRail({ role: 'qas', items });
    expect(rowFor('EV-1046')).not.toBeNull();

    const drafts = textOf(cardFor('queue.my_drafts'));
    const returned = textOf(cardFor('queue.my_returned'));
    expect(drafts).toContain('58');
    expect(returned).toContain('69');
    expect(drafts).not.toMatch(/\b3\b/);
    expect(returned).not.toMatch(/\b1\b/);
  });

  // @spec UI-WORK-KPI-003
  it('shows no count while RPT has not answered, even with items on the list', async () => {
    await openRail({ role: 'qas', items: [workItem('continue_draft', { id: 'EV-1046' }), workItem('continue_draft', { id: 'EV-1047' })], override: () => hang() });
    expect(rowFor('EV-1046')).not.toBeNull();
    expect(railCards()).toHaveLength(KPI_COUNTS.qas.length);
    for (const card of railCards()) expect(textOf(card)).not.toMatch(/\d/);
  });
});

describe('the rail never holds Ready', () => {
  // @spec UI-WORK-KPI-004, UI-WORK-STATE-007
  it('shows My Work and its rows while the KPI rail is still loading, with a skeleton inside each card only', async () => {
    const page = await openRail({ role: 'qa_lead', override: () => hang() });
    expect(page.metricsRequests().length).toBeGreaterThanOrEqual(1);
    expect(myWorkHeading()).not.toBeNull();
    expect(rowFor('EV-1040')).not.toBeNull();

    const cards = railCards();
    expect(cards).toHaveLength(KPI_COUNTS.qa_lead.length);
    for (const card of cards) {
      expect(card.querySelector('[data-slot="skeleton"]')).not.toBeNull();
      expect(textOf(card)).not.toMatch(/\d/);
    }
    const skeletons = [...mainRegion().querySelectorAll('[data-slot="skeleton"]')];
    expect(skeletons.length).toBeGreaterThan(0);
    for (const s of skeletons) expect(s.closest('[data-slot="metric-card"]')).not.toBeNull();
  });

  // @spec UI-WORK-KPI-004, UI-WORK-STATE-009
  it('reaches My Work when every metrics request fails, each card showing its own error with Retry', async () => {
    await openRail({ role: 'qa_lead', override: () => replyError(500, 'INTERNAL', SERVER_MESSAGE, { requestId: 'req-kpi-500' }) });
    expect(myWorkHeading()).not.toBeNull();
    expect(rowFor('EV-1040')).not.toBeNull();
    const cards = railCards();
    expect(cards).toHaveLength(KPI_COUNTS.qa_lead.length);
    for (const card of cards) expect(within(card).getByRole('button', { name: /retry/i })).toBeInTheDocument();
  });
});

describe('card states', () => {
  // KPI-card half of UI-WORK-STATE-021: a failed first load shows its error, never a skeleton.
  // @spec UI-WORK-STATE-021
  it('shows no skeleton and no count in a card whose first load failed', async () => {
    await openRail({ role: 'qa_lead', override: () => replyError(500, 'INTERNAL', SERVER_MESSAGE, { requestId: 'req-kpi-first' }) });
    const cards = railCards();
    expect(cards).toHaveLength(KPI_COUNTS.qa_lead.length);
    for (const card of cards) {
      expect(card.querySelector('[data-slot="skeleton"]')).toBeNull();
      expect(textOf(card)).toContain(SERVER_MESSAGE);
      expect(textOf(card)).not.toMatch(/\b0\b/);
    }
  });

  // @spec UI-WORK-STATE-008
  it("shows RPT's empty text inside a card whose figure is empty, never a zero", async () => {
    await openRail({ role: 'qa_lead', counts: { ...COUNTS, 'queue.awaiting_verification': null } });
    const empty = textOf(cardFor('queue.awaiting_verification'));
    expect(empty).toContain('No data');
    expect(empty).not.toMatch(/\b0\b/);
    expect(textOf(cardFor('queue.awaiting_review'))).toContain('75');
  });

  // @spec UI-WORK-STATE-009
  it('shows an error with Retry inside the failed card only; the list and the other cards are unaffected, and Retry reloads that card', async () => {
    const page = await openRail({ role: 'qa_lead', failing: ['queue.awaiting_verification'] });
    const failed = cardFor('queue.awaiting_verification');
    expect(textOf(failed)).toContain(METRIC_FAILED_MESSAGE);
    expect(textOf(failed)).toContain(METRIC_REQUEST_ID);
    const retry = within(failed).getByRole('button', { name: /retry/i });

    for (const key of ['queue.awaiting_review', 'queue.overdue']) {
      const card = cardFor(key);
      expect(textOf(card), key).toContain(String(COUNTS[key]));
      expect(within(card).queryByRole('button', { name: /retry/i }), key).toBeNull();
      expect(textOf(card), key).not.toContain(METRIC_FAILED_MESSAGE);
    }
    expect(within(rail()).getAllByRole('button', { name: /retry/i })).toHaveLength(1);
    expect(rowFor('EV-1040')).not.toBeNull();
    expect(textOf(mainRegion())).not.toContain('Not up to date since');

    page.server.failing.clear();
    const before = page.metricsRequests().length;
    await clicker().click(retry);
    await settle(40);
    const after = page.metricsRequests().slice(before);
    expect(after.some((r) => r.body.metrics.some((m) => m.key === 'queue.awaiting_verification'))).toBe(true);
    expect(textOf(cardFor('queue.awaiting_verification'))).toContain(String(COUNTS['queue.awaiting_verification']));
    expect(within(rail()).queryByRole('button', { name: /retry/i })).toBeNull();
    expect(rowFor('EV-1040')).not.toBeNull();
  });

  // @spec UI-WORK-STATE-010, UI-WORK-STATE-007, UI-WORK-STATE-020
  it('keeps each value with a stale note dated from its last load when the refresh at meta.nextChangeAtIso fails, with no skeleton while it runs', async () => {
    const page = await openRail({ role: 'qa_lead', nextChangeAtIso: at(10 * MINUTE) });
    const lastOkIso = page.server.lastOkIso;
    expect(lastOkIso).not.toBeNull();
    for (const key of KPI_COUNTS.qa_lead) expect(textOf(cardFor(key)), key).toContain(String(COUNTS[key]));

    const refresh = deferred();
    page.server.override = () => refresh;
    const before = page.metricsRequests().length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * MINUTE + 1000);
    });
    await settle(20);
    expect(page.metricsRequests().length).toBeGreaterThan(before);

    // Refresh in flight: the values stay and no first-load skeleton returns.
    for (const key of KPI_COUNTS.qa_lead) {
      const card = cardFor(key);
      expect(textOf(card), key).toContain(String(COUNTS[key]));
      expect(card.querySelector('[data-slot="skeleton"]'), key).toBeNull();
    }

    await act(async () => {
      refresh.release(replyError(500, 'INTERNAL', SERVER_MESSAGE, { requestId: 'req-kpi-refresh' }));
    });
    await settle(40);

    const since = formatDateTime(lastOkIso, { timeZone: ORGANIZATION_TIMEZONE });
    expect(since).not.toBe('');
    for (const key of KPI_COUNTS.qa_lead) {
      const card = cardFor(key);
      expect(textOf(card), key).toContain(String(COUNTS[key]));
      expect(textOf(card), key).toContain(since);
      expect(card.querySelector('[data-slot="skeleton"]'), key).toBeNull();
    }
    expect(rowFor('EV-1040')).not.toBeNull();
  });
});
