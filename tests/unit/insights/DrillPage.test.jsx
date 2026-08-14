// App-level tests for the figure drill-down page, src/insights/DrillPage.jsx
// registered for #/insights/drill (sub-slice 3e, area E4): the drill-down
// request read from the route's drill target, the changed-data notice,
// record IDs as links, the deleted-draft marker, attempt rows without an
// evaluation link for a reader who cannot open the evaluation, and the
// figure refresh when the drill-down refuses the figure's `asOfIso`.
//
// Staged under tests/_pending/unit/insights/; the 3e pre-flight moves it to
// tests/unit/insights/, so the imports below are relative to that final
// place.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Drill-down and Reproducibility: "`asOfIso` in a drill request must not be
// later than the server's current minute and not earlier than 24 hours before
// it; otherwise the request fails with 422 VALIDATION_FAILED on asOfIso and
// the UI refreshes the figure instead", "the UI says 'Data changed since this
// figure was shown. Refresh to reconcile.' It never silently shows rows that
// disagree with the figure on screen"; Drill-target encoding; Drill rows:
// "Every other ID is a link (UI routes)", the deleted-draft and My
// performance rules; Populations), the shell design (the #/insights/drill
// route passes its whole query to RPT's drill view; routeFor) and
// tests/api/reports/drilldown.test.js for the row shapes.
//
// Contract the tests fix where the designs leave the shape open:
//   - the page decodes the route query with decodeDrillTarget and posts the
//     decoded target to POST /api/reports/queries/drilldown; the response is
//     `{ data: rows, meta: { storeEpoch, storeRev, total, nextCursor,
//     changedSinceFigure } }` (drilldown.test.js); a later page is asked for
//     with the response's `nextCursor` through a button named Next (or "Load
//     more" / "Show more");
//   - rows carry `rowType`; evaluation rows `id`; attempt rows `id`,
//     `evaluationId`, `deletedDraft` and `evaluationVisible` (true when the
//     reader may open the evaluation: for a deleted draft only the assigned
//     QAS and Administrators; on the My performance page false for an
//     evaluation the actor can no longer see, whose row then carries attempt
//     fields only); case rows `id`. The page links an attempt row's
//     evaluation, and its attempt ID (routeFor `sla_attempt`, which opens the
//     evaluation page), only when `evaluationVisible` is true;
//   - record links are the routeFor routes: an evaluation
//     `#/evaluations/{id}` (a focus query allowed), an attempt
//     `#/evaluations/{evaluationId}?focus=sla&attempt={id}`, a case
//     `#/recurrence/{id}`;
//   - a row is the innermost `tr`, `[role="row"]` or `li` in main holding
//     the record ID's text; the deleted-draft marker reads "Deleted draft"
//     (any case) inside that row;
//   - refreshing the figure after a 422 on `asOfIso` posts POST
//     /api/reports/queries/metrics `{ metrics: [{ key, params }] }` with the
//     figure's period and program inputs (none for a work count), then drills
//     the refreshed figure at its new `asOfIso`, `storeEpoch` and
//     fingerprint.
//
// The App is the black box: openDrill below renders it signed in at
// `#/insights/drill?<encodeDrillTarget(target)>` with the fake API of
// boot-fake-api.js, under fake timers at START_ISO.
//
// Partial: RPT-DRILL-021 is covered here for the drill panel only; its
// server half (the drill-down query returning attempt fields only) belongs to
// the drill-down API tests.
//
// Vitest project 'ui' (jsdom). Test data only: every name, MRN and ID is
// fictional.

import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { EVALUATION_STATUSES } from '../../../src/domain/constants.js';
import { decodeEvaluationFilter } from '../../../src/domain/evaluationFilter.js';
import { decodeDrillTarget, encodeDrillTarget } from '../../../src/domain/metrics.js';
import { routeFor } from '../../../src/shell/routes.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { createFakeApi, hang, reply, replyError, useBootClock, userId } from '../../helpers/server/boot-fake-api.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow, settle } from '../../helpers/server/signin-app-harness.js';
import { createFakeEventSources, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import {
  authMeFor,
  bootstrapWithDirectory,
  mainRegion,
  MY_WORK_PATH,
  myWorkBody,
  START_ISO,
  STORE_EPOCH,
  textOf,
  ulidId,
} from '../../helpers/ui/work-item-fixtures.js';

const METRICS_PATH = '/api/reports/queries/metrics';
const INSIGHTS_PATH = '/api/reports/queries/insights';
const DRILL_PATH = '/api/reports/queries/drilldown';
const CHANGED_TEXT = 'Data changed since this figure was shown. Refresh to reconcile.';

const FIGURE_FP = 'a1b2c3d4e5f60718';
const REFRESHED_FP = '0f1e2d3c4b5a6978';
const REFRESHED_EPOCH = '01JA4M3Z8KEPOCH00000000001';
/** Thirty hours before START_ISO: outside the server's 24-hour window. */
const EXPIRED_AS_OF_ISO = '2026-10-07T10:00:00.000Z';

const CASE_ID = ulidId('RC', 1);
const ATTEMPT_ID = ulidId('ATT', 1);
const OTHER_ATTEMPT_ID = ulidId('ATT', 2);

// ---------------------------------------------------------------------------
// Drill targets

/** A work-count figure: the QA Lead's Awaiting review, whole population. */
function workCountTarget(overrides = {}) {
  return { key: 'queue.awaiting_review', params: {}, part: 'population', asOfIso: START_ISO, storeEpoch: STORE_EPOCH, fp: FIGURE_FP, ...overrides };
}

/** A period figure over SLA attempts (rows are attempt rows). */
function attemptTarget(overrides = {}) {
  return {
    key: 'sla.attempts',
    params: {},
    part: 'population',
    fromDate: '2026-09-09',
    toDate: '2026-10-08',
    preset: 'last_30_days',
    asOfIso: START_ISO,
    storeEpoch: STORE_EPOCH,
    fp: FIGURE_FP,
    ...overrides,
  };
}

function caseTarget() {
  return { key: 'queue.recurrence_routed', params: {}, part: 'population', asOfIso: START_ISO, storeEpoch: STORE_EPOCH, fp: FIGURE_FP };
}

// ---------------------------------------------------------------------------
// Drill rows (the shapes of tests/api/reports/drilldown.test.js)

function evaluationRow(id, extra = {}) {
  return {
    rowType: 'evaluation',
    id,
    countedVersionNumber: null,
    programCode: 'HAVEN',
    careNavigatorId: ulidId('CN', 1),
    careNavigatorName: 'Test CN One',
    careNavigatorRecordedAs: null,
    qasUserId: userId(1),
    qasName: 'Test QAS',
    encounterDate: '2026-10-01',
    score: 77.4,
    scoreClassification: 'high',
    flags: [],
    status: 'submitted',
    slaLiveState: 'on_track',
    mrnMasked: '*****1234',
    ...extra,
  };
}

function attemptRow(id, evaluationId, extra = {}) {
  return {
    rowType: 'attempt',
    id,
    evaluationId,
    stageType: 'qas_submission',
    attemptNumber: 1,
    startedAtIso: '2026-10-01T13:00:00.000Z',
    deadlineIso: '2026-10-02T13:00:00.000Z',
    closedAtIso: '2026-10-01T18:00:00.000Z',
    outcome: 'compliant',
    breachCategoryId: null,
    breachCategoryLabel: null,
    breachCategoryAlsoRecordedAs: [],
    breachExplanation: null,
    deletedDraft: false,
    evaluationVisible: true,
    ...extra,
  };
}

function caseRow(id) {
  return { rowType: 'case', id, state: 'routed', programCode: 'HAVEN' };
}

function drillBody(rows, { changedSinceFigure = false, total = rows.length, nextCursor = null, storeEpoch = STORE_EPOCH } = {}) {
  return { data: rows, meta: { storeEpoch, storeRev: 42, total, nextCursor, changedSinceFigure } };
}

function validation422(field, message) {
  return reply(422, { error: { code: 'VALIDATION_FAILED', message: 'Check the highlighted fields.', fields: { [field]: message }, details: { requestId: `req-drill-${field}` } } });
}

function refreshedFigure(key) {
  return {
    key,
    params: {},
    unit: 'count',
    value: 2,
    numerator: null,
    denominator: null,
    n: 2,
    display: '2',
    smallSample: false,
    excluded: {},
    comparison: null,
    basis: { population: 'work', periodBasis: 'as_of', fromDate: null, toDate: null, programCodes: [], timezoneRule: 'program' },
    timeDependent: true,
    asOfIso: START_ISO,
    definitionVersion: 1,
    drill: { key, params: {}, parts: ['population'], fingerprints: { population: REFRESHED_FP } },
  };
}

// ---------------------------------------------------------------------------
// Harness

let live = null;

/**
 * Render the App signed in as `role` on the drill route of `target`.
 * `drill` is the list of responders for the drill-down route (the last one
 * repeats); `metrics` the responder for the metrics route.
 */
async function openDrill({ role = 'qa_lead', target, drill, metrics, insights }) {
  useBootClock();
  const authMe = authMeFor(role);
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrapWithDirectory(authMe)) });
  fake.on('POST', MY_WORK_PATH, reply(200, myWorkBody([])));
  fake.on('POST', DRILL_PATH, ...drill);
  if (metrics) fake.on('POST', METRICS_PATH, metrics);
  if (insights) fake.on('POST', INSIGHTS_PATH, insights);
  fake.on(
    'POST',
    '/api/notifications/queries/summary',
    reply(200, { data: { recipientUserId: authMe.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42 } }),
  );
  const emptyList = reply(200, { data: [], meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null } });
  fake.on('GET', '/api/notifications', emptyList);
  fake.on('GET', '/api/evaluations', emptyList);
  fake.on('GET', '/api/users', emptyList);
  scriptLiveRoutes(fake);
  live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  const query = encodeDrillTarget(target);
  const view = await renderApp({ fake, hash: `#/insights/drill?${query}` });
  await settle(40);
  return {
    view,
    fake,
    query,
    drillRequests: () => fake.requestsTo('POST', DRILL_PATH),
    metricsRequests: () => fake.requestsTo('POST', METRICS_PATH),
    insightsRequests: () => fake.requestsTo('POST', INSIGHTS_PATH),
  };
}

function closeDrill() {
  live?.restore();
  live = null;
  resetAppGlobals();
  vi.useRealTimers();
}

// ---------------------------------------------------------------------------
// Reading the page

/** The innermost row element in main whose text holds `text`, or null. */
function rowOf(text) {
  const candidates = [...(mainRegion()?.querySelectorAll('tr, [role="row"], li') ?? [])].filter((el) => (el.textContent ?? '').includes(text));
  return candidates.find((el) => !candidates.some((other) => other !== el && el.contains(other))) ?? null;
}

/** Every link in main whose text holds `text`. */
function linksNaming(text, root = mainRegion()) {
  return [...(root?.querySelectorAll('a[href]') ?? [])].filter((a) => (a.textContent ?? '').includes(text));
}

/** Links in `root` that open evaluation `id` (its page, any focus). */
function evaluationLinks(root, id) {
  const pattern = new RegExp(`^#/evaluations/${id}(?:[?/]|$)`);
  return [...root.querySelectorAll('a[href]')].filter((a) => pattern.test(a.getAttribute('href') ?? ''));
}

function mainText() {
  return textOf(mainRegion());
}

// Testing Library's async wrapper waits on setTimeout(0) after every user-event
// call and advances it only through a `jest` global; under Vitest fake timers it
// is given vi's clock, as tests/unit/work/MyWork.test.jsx does (removed by
// vi.unstubAllGlobals in resetAppGlobals).
function clicker() {
  vi.stubGlobal('jest', { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) });
  return userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
}

// Transform the App's module graph once before the first test, outside any test's time limit
// (data-platform design, Test seams, App renders in jsdom tests).
beforeAll(async () => {
  await import('@/app/App.jsx');
}, 120000);

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeDrill();
  resetBrowserState();
});

// ---------------------------------------------------------------------------

describe('Care Navigator names', () => {
  // @spec RPT-PROFILE-018
  it('links the Care Navigator name to the profile for a viewer who may open it, and shows plain text otherwise', async () => {
    const lead = await openDrill({ role: 'qa_lead', target: workCountTarget(), drill: [reply(200, drillBody([evaluationRow('EV-1040')]))] });
    const link = within(rowOf('EV-1040')).getByRole('link', { name: 'Test CN One' });
    expect(link.getAttribute('href')).toBe(`#/care-navigators/${ulidId('CN', 1)}`);
    lead.view.unmount();
    closeDrill();

    await openDrill({ role: 'qas', target: workCountTarget({ key: 'queue.my_drafts' }), drill: [reply(200, drillBody([evaluationRow('EV-1040')]))] });
    expect(rowOf('EV-1040').textContent).toContain('Test CN One');
    expect(within(rowOf('EV-1040')).queryByRole('link', { name: 'Test CN One' })).toBeNull();
    expect(rowOf('EV-1040').querySelector('a[href*="#/care-navigators/"]')).toBeNull();
  }, 30000);
});

describe('empty set cells', () => {
  /** The cell of `row` under the column header `name` of its table. */
  function cellUnder(row, name) {
    const table = row.closest('table');
    const index = [...table.querySelectorAll('thead th')].findIndex((th) => (th.textContent ?? '').trim() === name);
    expect(index, `a "${name}" column`).toBeGreaterThanOrEqual(0);
    return row.children[index];
  }

  // @spec UI-DS-PAGE-023
  it('writes "None" in muted text in the Flags cell of a row with no flags, and the codes of a row with flags', async () => {
    await openDrill({ role: 'qa_lead', target: workCountTarget(), drill: [reply(200, drillBody([evaluationRow('EV-1040'), evaluationRow('EV-1041', { flags: ['RF-04'] })]))] });
    const empty = cellUnder(rowOf('EV-1040'), 'Flags');
    expect((empty.textContent ?? '').trim()).toBe('None');
    expect(empty.querySelector('.text-muted')?.textContent).toBe('None');
    expect((cellUnder(rowOf('EV-1041'), 'Flags').textContent ?? '').trim()).toBe('RF-04');
  });
});

describe('the score and classification of an evaluation row', () => {
  // An evaluation row carries both its score and its classification (Drill rows), each in its own column.
  // @spec RPT-DRILL-039
  it('shows the score as a percentage under Score and the classification badge under Classification', async () => {
    const cellUnder = (row, name) => {
      const index = [...row.closest('table').querySelectorAll('thead th')].findIndex((th) => (th.textContent ?? '').trim() === name);
      expect(index, `a "${name}" column`).toBeGreaterThanOrEqual(0);
      return row.children[index];
    };
    await openDrill({ role: 'qa_lead', target: workCountTarget(), drill: [reply(200, drillBody([evaluationRow('EV-1040')]))] });
    expect((cellUnder(rowOf('EV-1040'), 'Score').textContent ?? '').trim()).toBe('77.4%');
    expect((cellUnder(rowOf('EV-1040'), 'Classification').textContent ?? '').trim()).not.toBe('');
  });
});

describe('the changed-data notice', () => {
  // @spec RPT-DRILL-012
  it('drills exactly the decoded target and shows its rows with no notice when the data has not changed', async () => {
    const target = workCountTarget();
    const page = await openDrill({ target, drill: [reply(200, drillBody([evaluationRow('EV-1040'), evaluationRow('EV-1041')]))] });

    const requests = page.drillRequests();
    expect(requests).toHaveLength(1);
    const { target: decoded, errors } = decodeDrillTarget(page.query);
    expect(errors).toEqual({});
    expect(requests[0].body).toMatchObject(JSON.parse(JSON.stringify(decoded)));
    expect(requests[0].body).toMatchObject({ key: target.key, part: target.part, asOfIso: target.asOfIso, storeEpoch: target.storeEpoch, fp: target.fp });

    expect(rowOf('EV-1040')).not.toBeNull();
    expect(rowOf('EV-1041')).not.toBeNull();
    expect(mainText()).not.toContain('Data changed since this figure was shown');
  });

  // @spec RPT-DRILL-011, RPT-DRILL-012
  it('shows "Data changed since this figure was shown. Refresh to reconcile." with the current rows when changedSinceFigure is true', async () => {
    await openDrill({ target: workCountTarget(), drill: [reply(200, drillBody([evaluationRow('EV-1040'), evaluationRow('EV-1043')], { changedSinceFigure: true }))] });
    expect(screen.getByText(CHANGED_TEXT, { exact: false })).toBeInTheDocument();
    expect(mainText()).toContain(CHANGED_TEXT);
    expect(rowOf('EV-1040')).not.toBeNull();
    expect(rowOf('EV-1043')).not.toBeNull();
  });

  // @spec RPT-DRILL-012
  it('shows the notice when a later page reports changedSinceFigure, so no page of rows disagrees silently', async () => {
    const page = await openDrill({
      target: workCountTarget(),
      drill: [
        reply(200, drillBody([evaluationRow('EV-1040')], { total: 2, nextCursor: 'cursor-2' })),
        reply(200, drillBody([evaluationRow('EV-1044')], { total: 2, changedSinceFigure: true })),
      ],
    });
    expect(mainText()).not.toContain('Data changed since this figure was shown');

    const next = screen.getByRole('button', { name: /^(?:next|load more|show more)/i });
    await clicker().click(next);
    await settle(40);

    const requests = page.drillRequests();
    expect(requests).toHaveLength(2);
    expect(requests[1].body.cursor).toBe('cursor-2');
    expect(rowOf('EV-1044')).not.toBeNull();
    expect(mainText()).toContain(CHANGED_TEXT);
  });
});

describe('the first load of the drill list', () => {
  // @spec RPT-VIEW-001
  it('shows skeleton rows under the list column headers and no record while the drill-down read is pending', async () => {
    await openDrill({ target: workCountTarget(), drill: [hang()] });
    const main = screen.getByRole('main');
    expect(main.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0);
    expect(within(main).getByRole('columnheader', { name: /^Evaluation/ })).toBeInTheDocument();
    expect(rowOf('EV-1040')).toBeNull();
    expect(mainText()).not.toMatch(/No records/);
  });
});

describe('a failed drill read or figure refresh', () => {
  const FAILED = 'The rows could not be read from the store.';

  // @spec RPT-VIEW-005, RPT-VIEW-006
  it('shows the error message, its request ID and Retry with no rows when the drill-down read fails, and Retry loads the rows', async () => {
    const page = await openDrill({
      target: workCountTarget(),
      drill: [replyError(500, 'INTERNAL_ERROR', FAILED, { requestId: 'req-drill-failed' }), reply(200, drillBody([evaluationRow('EV-1040')]))],
    });
    expect(mainText()).toContain(FAILED);
    expect(mainText()).toContain('req-drill-failed');
    expect(rowOf('EV-1040')).toBeNull();

    await clicker().click(screen.getByRole('button', { name: 'Retry' }));
    await settle(40);
    expect(page.drillRequests()).toHaveLength(2);
    expect(rowOf('EV-1040')).not.toBeNull();
    expect(mainText()).not.toContain(FAILED);
  });

  // @spec RPT-VIEW-005, RPT-VIEW-006
  it('replaces the earlier rows with the error, its request ID and Retry when Refresh figure fails', async () => {
    await openDrill({
      target: workCountTarget(),
      drill: [reply(200, drillBody([evaluationRow('EV-1040')], { changedSinceFigure: true }))],
      metrics: replyError(500, 'INTERNAL_ERROR', FAILED, { requestId: 'req-refresh-failed' }),
    });
    expect(rowOf('EV-1040')).not.toBeNull();

    await clicker().click(screen.getByRole('button', { name: 'Refresh figure' }));
    await settle(40);
    expect(mainText()).toContain(FAILED);
    expect(mainText()).toContain('req-refresh-failed');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(rowOf('EV-1040'), 'no stale rows beside the error').toBeNull();
  });
});

describe('record links', () => {
  // @spec RPT-DRILL-017
  it('links every evaluation ID in an evaluation row to the evaluation page', async () => {
    await openDrill({ target: workCountTarget(), drill: [reply(200, drillBody([evaluationRow('EV-1040'), evaluationRow('EV-1041')]))] });
    for (const id of ['EV-1040', 'EV-1041']) {
      const row = rowOf(id);
      expect(row, id).not.toBeNull();
      const links = linksNaming(id, row);
      expect(links.length, id).toBeGreaterThanOrEqual(1);
      for (const a of links) expect(a.getAttribute('href'), id).toMatch(new RegExp(`^#/evaluations/${id}(?:\\?|$)`));
    }
  });

  // @spec RPT-DRILL-017
  it('links an attempt row\'s attempt ID to its SLA attempt and its evaluation ID to the evaluation page', async () => {
    await openDrill({ target: attemptTarget(), drill: [reply(200, drillBody([attemptRow(ATTEMPT_ID, 'EV-1040')]))] });
    const row = rowOf(ATTEMPT_ID);
    expect(row).not.toBeNull();

    const attemptLinks = linksNaming(ATTEMPT_ID, row);
    expect(attemptLinks.length).toBeGreaterThanOrEqual(1);
    const attemptHref = routeFor({ type: 'sla_attempt', id: ATTEMPT_ID, extra: { evaluationId: 'EV-1040' } });
    for (const a of attemptLinks) expect(a.getAttribute('href')).toBe(attemptHref);

    const evalLinks = linksNaming('EV-1040', row).filter((a) => !(a.textContent ?? '').includes(ATTEMPT_ID));
    expect(evalLinks.length).toBeGreaterThanOrEqual(1);
    for (const a of evalLinks) expect(a.getAttribute('href')).toMatch(/^#\/evaluations\/EV-1040(?:\?|$)/);
  });

  // @spec RPT-DRILL-017
  it('links a case row\'s case ID to the recurrence case route', async () => {
    await openDrill({ target: caseTarget(), drill: [reply(200, drillBody([caseRow(CASE_ID)]))] });
    const row = rowOf(CASE_ID);
    expect(row).not.toBeNull();
    const links = linksNaming(CASE_ID, row);
    expect(links.length).toBeGreaterThanOrEqual(1);
    for (const a of links) expect(a.getAttribute('href')).toBe(routeFor({ type: 'recurrence_case', id: CASE_ID }));
  });
});

describe('record IDs the viewer cannot open', () => {
  // @spec RPT-DRILL-017
  it('shows the attempt and evaluation IDs of a row the viewer cannot open as plain text, not links', async () => {
    await openDrill({
      role: 'qas',
      target: attemptTarget(),
      drill: [reply(200, drillBody([attemptRow(ATTEMPT_ID, 'EV-1300', { evaluationVisible: false }), attemptRow(OTHER_ATTEMPT_ID, 'EV-1040')]))],
    });
    const hidden = rowOf(ATTEMPT_ID);
    expect(hidden).not.toBeNull();
    expect(textOf(hidden)).toContain('EV-1300');
    expect(linksNaming(ATTEMPT_ID)).toEqual([]);
    expect(linksNaming('EV-1300')).toEqual([]);
    // The row the viewer can open keeps both links.
    expect(linksNaming(OTHER_ATTEMPT_ID).length).toBeGreaterThanOrEqual(1);
    expect(linksNaming('EV-1040').length).toBeGreaterThanOrEqual(1);
  });
});

describe('attempts on deleted drafts', () => {
  // @spec RPT-DRILL-020
  it('marks the row "Deleted draft" and links the evaluation for an Administrator, who may see the deleted draft', async () => {
    await openDrill({
      role: 'administrator',
      target: attemptTarget(),
      drill: [reply(200, drillBody([attemptRow(ATTEMPT_ID, 'EV-1211', { deletedDraft: true, outcome: 'not_applicable', closedAtIso: null }), attemptRow(OTHER_ATTEMPT_ID, 'EV-1040')]))],
    });
    const deleted = rowOf(ATTEMPT_ID);
    expect(textOf(deleted)).toMatch(/deleted draft/i);
    expect(evaluationLinks(deleted, 'EV-1211').length).toBeGreaterThanOrEqual(1);

    const other = rowOf(OTHER_ATTEMPT_ID);
    expect(textOf(other)).not.toMatch(/deleted draft/i);
  });

  // @spec RPT-DRILL-020
  it('marks the row "Deleted draft" with no link to the evaluation for a QA Lead, who may not see the deleted draft', async () => {
    await openDrill({
      role: 'qa_lead',
      target: attemptTarget(),
      drill: [reply(200, drillBody([attemptRow(ATTEMPT_ID, 'EV-1211', { deletedDraft: true, outcome: 'not_applicable', closedAtIso: null, evaluationVisible: false }), attemptRow(OTHER_ATTEMPT_ID, 'EV-1040')]))],
    });
    const deleted = rowOf(ATTEMPT_ID);
    expect(deleted).not.toBeNull();
    expect(textOf(deleted)).toMatch(/deleted draft/i);
    expect(evaluationLinks(deleted, 'EV-1211')).toEqual([]);
    expect(evaluationLinks(mainRegion(), 'EV-1211')).toEqual([]);

    // The other row keeps its links.
    expect(evaluationLinks(rowOf(OTHER_ATTEMPT_ID), 'EV-1040').length).toBeGreaterThanOrEqual(1);
  });

  // @spec RPT-DRILL-020
  it('links the deleted draft for the QAS only when the row says the reader may open it', async () => {
    const rows = [
      attemptRow(ATTEMPT_ID, 'EV-1211', { deletedDraft: true, outcome: 'not_applicable', closedAtIso: null, evaluationVisible: true }),
      attemptRow(OTHER_ATTEMPT_ID, 'EV-1212', { deletedDraft: true, outcome: 'not_applicable', closedAtIso: null, evaluationVisible: false }),
    ];
    await openDrill({ role: 'qas', target: attemptTarget(), drill: [reply(200, drillBody(rows))] });
    const own = rowOf(ATTEMPT_ID);
    const reassigned = rowOf(OTHER_ATTEMPT_ID);
    expect(textOf(own)).toMatch(/deleted draft/i);
    expect(textOf(reassigned)).toMatch(/deleted draft/i);
    expect(evaluationLinks(own, 'EV-1211').length).toBeGreaterThanOrEqual(1);
    expect(evaluationLinks(reassigned, 'EV-1212')).toEqual([]);
  });
});

describe('attempts on evaluations the actor can no longer see', () => {
  // @spec RPT-DRILL-021
  it('shows the attempt fields with no link to the evaluation on a My performance drill', async () => {
    const hidden = {
      rowType: 'attempt',
      id: ATTEMPT_ID,
      evaluationId: 'EV-1300',
      stageType: 'qas_submission',
      attemptNumber: 1,
      startedAtIso: '2026-10-01T13:00:00.000Z',
      deadlineIso: '2026-10-02T13:00:00.000Z',
      closedAtIso: '2026-10-01T18:00:00.000Z',
      outcome: 'compliant',
      breachCategoryId: null,
      breachCategoryLabel: null,
      breachCategoryAlsoRecordedAs: [],
      breachExplanation: null,
      deletedDraft: false,
      evaluationVisible: false,
    };
    await openDrill({
      role: 'qas',
      target: attemptTarget({ key: 'sla.finalized_compliance', part: 'denominator' }),
      drill: [reply(200, drillBody([hidden, attemptRow(OTHER_ATTEMPT_ID, 'EV-1040')]))],
    });
    const row = rowOf(ATTEMPT_ID);
    expect(row).not.toBeNull();
    expect(evaluationLinks(row, 'EV-1300')).toEqual([]);
    expect(evaluationLinks(mainRegion(), 'EV-1300')).toEqual([]);
    expect(evaluationLinks(rowOf(OTHER_ATTEMPT_ID), 'EV-1040').length).toBeGreaterThanOrEqual(1);
  });
});

describe('a figure outside the asOfIso window', () => {
  // @spec RPT-DRILL-007
  it('refreshes the figure on 422 VALIDATION_FAILED on asOfIso and drills the refreshed figure instead of showing rows', async () => {
    const target = workCountTarget({ asOfIso: EXPIRED_AS_OF_ISO });
    const page = await openDrill({
      target,
      drill: [validation422('asOfIso', 'asOfIso must be within the last 24 hours.'), reply(200, drillBody([evaluationRow('EV-2001'), evaluationRow('EV-2002')], { storeEpoch: REFRESHED_EPOCH }))],
      metrics: reply(200, { data: { values: [refreshedFigure(target.key)] }, meta: { storeEpoch: REFRESHED_EPOCH, storeRev: 43, nextChangeAtIso: null } }),
    });
    await settle(40);

    const metrics = page.metricsRequests();
    expect(metrics.length).toBeGreaterThanOrEqual(1);
    expect(metrics[0].body.metrics).toEqual([expect.objectContaining({ key: target.key, params: {} })]);

    const drills = page.drillRequests();
    expect(drills).toHaveLength(2);
    expect(drills[0].body.asOfIso).toBe(EXPIRED_AS_OF_ISO);
    expect(drills[1].body).toMatchObject({ key: target.key, part: 'population', asOfIso: START_ISO, storeEpoch: REFRESHED_EPOCH, fp: REFRESHED_FP });

    expect(rowOf('EV-2001')).not.toBeNull();
    expect(rowOf('EV-2002')).not.toBeNull();
    expect(mainText()).not.toContain('asOfIso must be within the last 24 hours.');
  });

  // @spec RPT-DRILL-007
  it('does not refresh the figure for a validation failure on another parameter', async () => {
    const page = await openDrill({
      target: workCountTarget(),
      drill: [validation422('fp', 'fp must be 16 hexadecimal digits.')],
      metrics: reply(200, { data: { values: [refreshedFigure('queue.awaiting_review')] }, meta: { storeEpoch: REFRESHED_EPOCH, storeRev: 43, nextChangeAtIso: null } }),
    });
    expect(page.metricsRequests()).toHaveLength(0);
    expect(page.drillRequests()).toHaveLength(1);
    expect(rowOf('EV-2001')).toBeNull();
  });

  // @spec RPT-DRILL-032
  it('refreshes a My performance figure through the insights query for page me and drills it with page me', async () => {
    const target = attemptTarget({ key: 'sla.finalized_compliance', part: 'numerator', page: 'me', asOfIso: EXPIRED_AS_OF_ISO });
    const refreshed = {
      ...refreshedFigure('sla.finalized_compliance'),
      unit: 'rate',
      basis: { population: 'sla_attempts', periodBasis: 'attempt_date', fromDate: target.fromDate, toDate: target.toDate, programCodes: [], timezoneRule: 'program' },
      drill: { key: 'sla.finalized_compliance', params: {}, parts: ['numerator', 'denominator'], fingerprints: { numerator: REFRESHED_FP, denominator: FIGURE_FP } },
    };
    const page = await openDrill({
      role: 'qas',
      target,
      drill: [validation422('asOfIso', 'asOfIso must be within the last 24 hours.'), reply(200, drillBody([attemptRow(ATTEMPT_ID, 'EV-1040')], { storeEpoch: REFRESHED_EPOCH }))],
      insights: reply(200, {
        data: { page: 'me', asOfIso: START_ISO, period: { preset: 'custom', fromDate: target.fromDate, toDate: target.toDate, timezone: 'America/New_York' }, metrics: [refreshedFigure('queue.my_drafts'), refreshed], charts: {} },
        meta: { storeEpoch: REFRESHED_EPOCH, storeRev: 43, nextChangeAtIso: null },
      }),
    });
    await settle(40);

    expect(page.metricsRequests(), 'a QAS may not ask the metrics query for this figure').toHaveLength(0);
    const insights = page.insightsRequests();
    expect(insights.length).toBeGreaterThanOrEqual(1);
    expect(insights[0].body).toEqual({ page: 'me', preset: target.preset, fromDate: target.fromDate, toDate: target.toDate });
    const drills = page.drillRequests();
    expect(drills.length).toBeGreaterThanOrEqual(2);
    expect(drills.at(-1).body).toMatchObject({ key: 'sla.finalized_compliance', part: 'numerator', page: 'me', asOfIso: START_ISO, storeEpoch: REFRESHED_EPOCH, fp: REFRESHED_FP });
    expect(rowOf(ATTEMPT_ID)).not.toBeNull();
  });
});

describe('a drill link the page cannot use', () => {
  /** The text of the error alert in main. */
  const alertText = () => textOf(mainRegion()?.querySelector('[role="alert"]'));
  const RAW_NAMES = /asOfIso|storeEpoch|\bfp\b|\bkey\b|\bparams\b|programCodes|fromDate|toDate|parameter/;

  // @spec RPT-DRILL-033
  it('says in plain words what the link lacks, naming no drill-target parameter, when the route query cannot be decoded', async () => {
    const page = await openDrill({ target: {}, drill: [reply(200, drillBody([]))] });
    expect(page.drillRequests()).toHaveLength(0);
    const text = alertText();
    expect(text).toContain('This drill link is not valid');
    expect(text).toContain('The figure is missing.');
    expect(text).toContain('Open the figure again and select it to see its records.');
    expect(text).not.toMatch(RAW_NAMES);
    expect(text).not.toMatch(/Request ID/i);
  });

  // @spec RPT-DRILL-033
  it('says what is wrong with the request ID and Copy request ID when the drill-down query refuses the link', async () => {
    const page = await openDrill({ target: workCountTarget({ group: 'no_such_bucket' }), drill: [validation422('group', 'Use a bucket of queue.awaiting_review, or a week or month key.')] });
    expect(page.drillRequests()).toHaveLength(1);
    const alert = mainRegion().querySelector('[role="alert"]');
    const text = textOf(alert);
    expect(text).toContain('This drill link is not valid');
    expect(text).toContain('The group is not valid.');
    expect(text).toContain('req-drill-group');
    expect(within(alert).getByRole('button', { name: /copy/i })).toBeTruthy();
    expect(text).not.toMatch(RAW_NAMES);
    expect(text).not.toContain('queue.awaiting_review');
  });
});

describe('the way back from an invalid drill link', () => {
  // @spec RPT-DRILL-034
  it.each([
    ['qa_lead', 'Back to Overview'],
    ['qas', 'Back to My performance'],
  ])('offers %s a link back to #/insights named by its sidebar label', async (role, name) => {
    await openDrill({ role, target: {}, drill: [reply(200, drillBody([]))] });
    const links = within(mainRegion()).getAllByRole('link', { name });
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute('href')).toBe('#/insights');
  });
});

// The list link named by the reader's sidebar label for #/evaluations (reporting design, Work counts; RPT-WORK-031).
const LIST_LINK_NAMES = Object.freeze({ qa_lead: 'Open in Evaluations', qas: 'Open in My evaluations', ops_personnel: 'Open in My coaching' });
const LIST_NOTE = 'Approximate: the list shows current records, so its count can differ from this figure.';

describe('the approximate list link', () => {
  // @spec RPT-WORK-031
  it.each([
    ['qa_lead', { key: 'queue.awaiting_review' }],
    ['qas', { key: 'queue.my_drafts' }],
    ['ops_personnel', { key: 'queue.my_coaching' }],
  ])('names the list link for %s by its sidebar label and describes it in plain words', async (role, overrides) => {
    await openDrill({ role, target: workCountTarget(overrides), drill: [reply(200, drillBody([evaluationRow('EV-1040')]))] });
    const links = [...(mainRegion()?.querySelectorAll('a[href^="#/evaluations"]') ?? [])].filter((a) => !rowOf('EV-1040')?.contains(a));
    expect(links.map(textOf)).toEqual([LIST_LINK_NAMES[role]]);
    const described = (links[0].getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean).map((id) => textOf(document.getElementById(id)));
    expect(described).toEqual([LIST_NOTE]);
  });

  // Critique C20: "Open in Evaluations Approximate: ..." ran on as one sentence.
  // @spec RPT-WORK-031
  it('puts the approximate note on its own muted line under the link', async () => {
    await openDrill({ target: workCountTarget(), drill: [reply(200, drillBody([evaluationRow('EV-1040')]))] });
    const [link] = linksNaming('Open in Evaluations');
    const note = document.getElementById(link.getAttribute('aria-describedby'));
    expect(note.tagName).toBe('P');
    expect(note.contains(link)).toBe(false);
    expect(link.closest('p')?.contains(note) ?? false).toBe(false);
    expect(note.className).toMatch(/\btext-muted\b/);
    expect(link.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  // Contract fixed here: the link is an <a> in main named "Open in {sidebar
  // label}" (RPT-WORK-031), outside every drill row, whose href is the All
  // Evaluations route with the list URL grammar (status as a comma-separated
  // parameter); "approximate" is in its name or its aria-describedby text.
  // @spec RPT-WORK-028
  it('offers "Open in Evaluations" beside a work count drill as a separate link with the closest filter, labelled approximate', async () => {
    await openDrill({ target: workCountTarget(), drill: [reply(200, drillBody([evaluationRow('EV-1040')]))] });
    const links = linksNaming('Open in Evaluations');
    expect(links).toHaveLength(1);
    const [link] = links;
    expect(rowOf('EV-1040')?.contains(link) ?? false).toBe(false);

    const href = link.getAttribute('href') ?? '';
    expect(href).toMatch(/^#\/evaluations(\?|$)/);
    const query = new URLSearchParams(href.split('?')[1] ?? '');
    expect((query.get('status') ?? '').split(',')).toContain('submitted');

    const described = (link.getAttribute('aria-describedby') ?? '')
      .split(/\s+/)
      .filter(Boolean)
      .map((id) => textOf(document.getElementById(id)));
    expect([textOf(link), textOf(link.parentElement), ...described].join(' ')).toMatch(/approximate/i);
  });

  // @spec RPT-WORK-028
  it.each([
    [
      'awaiting review, overdue group, one program',
      'qa_lead',
      { key: 'queue.awaiting_review', group: 'overdue', programCodes: ['HAVEN'] },
      { status: ['submitted'], slaLiveState: ['overdue'], programCode: ['HAVEN'] },
    ],
    [
      'critical open',
      'qa_lead',
      { key: 'queue.critical_open' },
      { status: EVALUATION_STATUSES.filter((s) => !['draft', 'closed'].includes(s)), effectiveSeverity: ['critical'] },
    ],
    ['my coaching', 'ops_personnel', { key: 'queue.my_coaching' }, { status: ['assigned_ops'], opsAssigneeUserId: ['me'] }],
    ['overdue', 'qa_lead', { key: 'queue.overdue' }, { slaLiveState: ['overdue', 'overdue_follow_up'] }],
  ])('carries the closest EvaluationFilter for %s', async (_label, role, overrides, expected) => {
    await openDrill({ role, target: workCountTarget(overrides), drill: [reply(200, drillBody([evaluationRow('EV-1040')]))] });
    const [link] = linksNaming(LIST_LINK_NAMES[role]);
    expect(link, `the ${LIST_LINK_NAMES[role]} link`).toBeTruthy();
    const href = link.getAttribute('href') ?? '';
    expect(href).toMatch(/^#\/evaluations(\?|$)/);
    const { filter, errors } = decodeEvaluationFilter(Object.fromEntries(new URLSearchParams(href.split('?')[1] ?? '')));
    expect(errors).toEqual({});
    expect(filter).toEqual(expected);
  });
});

describe('quality rows and Data issue buckets', () => {
  // View half of RPT-DRILL-016: the rows are built and tested in tests/api/reports/drilldown.test.js.
  // @spec RPT-DRILL-016
  it('labels the rows of a quality figure "as validated"', async () => {
    const quality = { key: 'quality.avg_score', params: {}, part: 'population', fromDate: '2026-09-09', toDate: '2026-10-08', preset: 'last_30_days', asOfIso: START_ISO, storeEpoch: STORE_EPOCH, fp: FIGURE_FP };
    await openDrill({ target: quality, drill: [reply(200, drillBody([evaluationRow('EV-1050', { countedVersionNumber: 2, status: 'closed' })]))] });
    expect(rowOf('EV-1050')).not.toBeNull();
    expect(mainText()).toMatch(/as validated/i);
  });

  // @spec RPT-DRILL-016
  it('does not label the rows of a work count "as validated"', async () => {
    await openDrill({ target: workCountTarget(), drill: [reply(200, drillBody([evaluationRow('EV-1040')]))] });
    expect(rowOf('EV-1040')).not.toBeNull();
    expect(mainText()).not.toMatch(/as validated/i);
  });

  // View half of RPT-WORK-024: the buckets are counted and drilled in tests/domain and tests/api (3c, C4).
  // @spec RPT-WORK-024, UI-DS-LABEL-032
  it.each([
    ['no_open_attempt', 'Data issue: no open attempt'],
    ['multiple_open_attempts', 'Data issue: several open attempts'],
  ])('names the %s bucket of a work count drill "%s"', async (group, text) => {
    const page = await openDrill({ target: workCountTarget({ group }), drill: [reply(200, drillBody([evaluationRow('EV-1060')]))] });
    expect(page.drillRequests()[0].body.group).toBe(group);
    expect(mainText()).toContain(text);
    expect(rowOf('EV-1060')).not.toBeNull();
  });
});

describe('the density control', () => {
  // @spec UI-WORK-TABLE-045
  it('holds one density control, in the page header actions', async () => {
    await openDrill({ role: 'qa_lead', target: workCountTarget(), drill: [reply(200, drillBody([evaluationRow('EV-1040')]))] });
    const main = document.getElementById('main-content');
    const controls = within(main).queryAllByRole('radiogroup', { name: 'Density' });
    expect(controls).toHaveLength(1);
    expect(main.querySelector('[data-slot="page-header-actions"]').contains(controls[0])).toBe(true);
  });
});
