// Client tests for the Care Navigator views (sub-slice 3e, area E5):
//   - the route #/care-navigators/:id and the page registered for it, with
//     the browser title and breadcrumb from the loaded record;
//   - the profile page src/insights/CareNavigatorProfilePage.jsx: header,
//     Overview (score trend, rubric ratings beside the program average,
//     Strengths and Development focus), Evaluations (the All Evaluations
//     query with careNavigatorId fixed, no MRN), Flags and recurrence (cases
//     by tier label) and Coaching history, and the Operational Personnel
//     form (basis line, no program average, no Flags and recurrence);
//   - the overview table src/insights/CareNavigatorOverviewTable.jsx that
//     the Insights Overview page renders from the bundle's
//     careNavigatorOverview (decision G54): its columns, the trend window
//     header and sparkline gaps, Direction, the "Needs support first" order,
//     re-sorting by a column header, no rank or highlight, and name links.
//
// Staged under tests/_pending/unit/insights/; the 3e pre-flight moves it to
// tests/unit/insights/, so the imports below are relative to that final
// place.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Care Navigator Views; Trend anchor: "8 weeks to the week of ..."; The
// MetricValue contract: tiles show `display`, small-sample marker),
// docs/intent/workspace-ui/shell-and-navigation/shell-and-navigation-design.md
// (Route table row careNavigator; Breadcrumb "Parent / Current" with the
// record title; the parent crumb is plain text for a reader who cannot open
// the directory), docs/intent/recurrence/recurrence-design.md (cases are
// described by their tier label for one Care Navigator and never ranked)
// and the design-system label maps REQUIRED_ACTION_LABELS and
// CASE_STATUS_LABELS.
//
// The profile page is tested through the real App (black box): GET and POST
// routes answer from a fake fetch (boot-fake-api.js), the live stream is the
// fake EventSource, fake timers at START_ISO (Thursday 2026-10-08 12:00 EDT).
// The overview table is rendered alone inside the app's session and router
// providers (tests/unit/helpers/routing.jsx renderInApp).
//
// Contract the tests fix where the designs leave it open (the API side is in
// tests/api/reports/care-navigator.test.js):
//   - the page POSTs /api/reports/queries/careNavigatorProfile with
//     `{ careNavigatorId: params.id, ... }` and reads the Evaluations section
//     from GET /api/evaluations with the query parameter
//     `careNavigatorId={id}`;
//   - profile data `{ careNavigatorId, asOfIso, basis, basisEvaluationCount?,
//     header, trend: { window, points }, rubrics, strengths,
//     developmentFocus, flagsAndRecurrence?, coaching }` as the API test
//     states; figures show their MetricValue `display`;
//   - the page's h1 is the Care Navigator's name; its sections are regions
//     named by their headings "Overview", "Evaluations", "Flags and
//     recurrence" and "Coaching history"; the rubric comparison is a table
//     with the column headers "Rubric", "Average rating" and "Program
//     average"; "Strengths" and "Development focus" are headings that share
//     a parent element with their list;
//   - the Operational Personnel basis line reads "Based on {n} evaluations:
//     assigned to you now or closed with your accepted coaching" ("1
//     evaluation" in the singular), n the number of rows the Evaluations
//     section lists;
//   - CareNavigatorOverviewTable({ rows, trendWindow }) renders one <table>
//     with the column headers "Care Navigator", "Evaluations", "Average
//     score", the trend column (its header names the window "8 weeks to the
//     week of {toWeek}"), "Direction", "Flags", "Active cases" and "Last
//     evaluated"; each sortable header holds a button; the sorted header
//     carries aria-sort; Direction reads "Up", "Steady" or "Down" and is
//     empty for null; the default order is the order of `rows` (the server's
//     "Needs support first" order), named on screen as "Needs support
//     first"; a name links to #/care-navigators/{id} when the session holds
//     careNavigator.profile.read, otherwise it is plain text.
//
// Vitest project 'ui' (jsdom). Test data only: every name, MRN and ID is
// fictional.
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { CareNavigatorOverviewTable } from '@/insights/CareNavigatorOverviewTable.jsx';
import { CareNavigatorProfilePage } from '@/insights/CareNavigatorProfilePage.jsx';
import { PAGE_COMPONENTS } from '@/shell/RoutedPage.jsx';
import { canOpenRoute, documentTitle, matchRoute, routeById } from '@/shell/routes.js';
import { formatLocalDate } from '@/ui/format.js';
import { CASE_STATUS_LABELS, REQUIRED_ACTION_LABELS, label } from '@/ui/labels.js';

import { installResizeObserverStub } from '../helpers/primitives-part2.jsx';
import { CAPS, ROLE_KEYS, renderInApp } from '../helpers/routing.jsx';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { createFakeApi, reply, useBootClock } from '../../helpers/server/boot-fake-api.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow, settle } from '../../helpers/server/signin-app-harness.js';
import { careNavigatorRecord, CN_ID, DIRECTORY, MY_WORK_PATH, START_ISO, STORE_EPOCH } from '../../helpers/ui/evaluation-projections.js';
import { createFakeEventSources, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import { authMeFor, bootstrapWithDirectory } from '../../helpers/ui/work-item-fixtures.js';

const PROFILE_PATH = '/api/reports/queries/careNavigatorProfile';
const CN_NAME = 'Test Navigator One';
const MRN_TAIL = '7781';
const FROM_WEEK = '2026-08-10';
const TO_WEEK = '2026-09-28';
const WEEKS = Array.from({ length: 8 }, (_, i) => new Date(Date.parse(`${FROM_WEEK}T00:00:00Z`) + i * 7 * 86400000).toISOString().slice(0, 10));
const OVERVIEW_HEADERS = ['Care Navigator', 'Evaluations', 'Average score', 'Direction', 'Flags', 'Active cases', 'Last evaluated'];

// ---------------------------------------------------------------------------
// Fixtures

let fingerprint = 0;

/** A MetricValue with the fields the screens read. */
function mv(key, value, { n = value === null ? 0 : 6, unit = 'count', display, smallSample = false, params = {}, fromDate = '2026-09-01', toDate = '2026-09-30', comparison = null } = {}) {
  fingerprint += 1;
  let text = display;
  if (text === undefined) {
    if (value === null) text = 'No data';
    else if (unit === 'score') text = `${value.toFixed(1)} (n = ${n})`;
    else if (unit === 'rating') text = `${value.toFixed(1)} (n = ${n})`;
    else text = String(value);
  }
  return {
    key,
    params,
    unit,
    value,
    n,
    display: text,
    smallSample,
    excluded: {},
    comparison,
    basis: { population: 'counted_evaluations', periodBasis: 'encounter_date', fromDate, toDate, programCodes: ['HAVEN'], timezoneRule: 'program' },
    timeDependent: false,
    asOfIso: START_ISO,
    definitionVersion: 1,
    drill: { key, params, parts: ['population'], fingerprints: { population: fingerprint.toString(16).padStart(16, '0') } },
  };
}

const score = (value, options = {}) => mv('quality.avg_score', value, { unit: 'score', ...options });
const rating = (key, value, n, params) => mv(key, value, { unit: 'rating', n, params });

/** Weekly trend points; null values are empty weeks. */
function trendOf(values) {
  return values.map((value, i) => score(value, { n: value === null ? 0 : 3, fromDate: WEEKS[i], toDate: new Date(Date.parse(`${WEEKS[i]}T00:00:00Z`) + 6 * 86400000).toISOString().slice(0, 10) }));
}

const TREND_WITH_GAPS = [80.1, 81.2, null, 79.5, 82, 83.4, null, null];
const TREND_SUBTITLE = 'Average score by week, by encounter date, Aug 10 to Oct 4, 2026, n = 7';

/** The profile's score trend chart (`trendChart`, the Overview's score_trend shape) over weekly values; null is an empty week. */
function trendChartOf(values) {
  const points = trendOf(values);
  return {
    key: 'score_trend',
    name: 'Score trend',
    headline: null,
    subtitle: TREND_SUBTITLE,
    drillScope: { storeEpoch: 'ep-test' },
    series: [{ key: 'value', label: 'Average score' }],
    bucket: 'week',
    figure: score(81.6, { n: 7 }),
    pointCount: values.filter((v) => v !== null).length,
    signals: null,
    signalNote: null,
    rows: WEEKS.map((week, i) => ({ key: week, value: values[i], figures: { value: points[i] }, thresholds: null })),
  };
}

const RUBRICS = [
  ['L1', 'Greeting and verification', 4.6, 4.1],
  ['L2', 'Needs assessment', 3.9, 3.8],
  ['L3', 'Care plan explanation', 2.8, 3.6],
  ['L4', 'Empathy and rapport', 4.4, 4],
  ['L5', 'Closing and next steps', 3.1, 3.7],
];

const CASES = [
  { id: 'RC-01JA4M2Q7X9K3T5V8B0C6D1E2A', flagCode: 'RF-04', flagNameSnapshot: 'Missed follow-up booking', requiredActionKey: 'formal_retraining', status: 'open', count: 3 },
  { id: 'RC-01JA4M2Q7X9K3T5V8B0C6D1E2B', flagCode: 'CF-02', flagNameSnapshot: 'Identity not verified', requiredActionKey: 'targeted_coaching', status: 'in_progress', count: 2 },
];

function profileData({ ops = false, strengths = ['L1', 'L4'], developmentFocus = ['L3', 'L5'], basisEvaluationCount = 2 } = {}) {
  return {
    careNavigatorId: CN_ID,
    asOfIso: START_ISO,
    basis: ops ? 'own_evaluations' : 'program',
    ...(ops ? { basisEvaluationCount } : {}),
    header: {
      name: CN_NAME,
      programCodes: ['HAVEN'],
      status: 'active',
      evaluations: mv('quality.evaluations', 7, { display: '7 evaluations' }),
      evaluationsAllTime: mv('quality.evaluations', 23, { display: '23 evaluations', fromDate: null, toDate: null }),
      avgScore: score(81.6, { n: 7, comparison: { previousValue: 79.2, delta: 2.4, previousN: 6, fromDate: '2026-08-02', toDate: '2026-08-31', suppressed: null } }),
      redFlagOccurrences: mv('quality.red_flag_occurrences', 2, { display: '2 Red Flag occurrences' }),
      criticalFailureOccurrences: mv('quality.critical_failure_occurrences', 1, { display: '1 Critical Failure occurrence' }),
      ...(ops ? {} : { activeCases: mv('queue.recurrence_active', 2, { display: '2 active cases' }) }),
      lastEvaluated: '2026-09-24',
    },
    trend: { window: { fromWeek: FROM_WEEK, toWeek: TO_WEEK }, points: trendOf(TREND_WITH_GAPS) },
    trendChart: trendChartOf(TREND_WITH_GAPS),
    rubrics: RUBRICS.map(([rubricCode, name, own, program]) => ({
      rubricCode,
      label: name,
      careNavigator: rating('rubric.avg_rating', own, 5, { rubricCode }),
      ...(ops ? {} : { programAverage: rating('rubric.avg_rating', program, 40, { rubricCode }) }),
    })),
    strengths,
    developmentFocus,
    ...(ops
      ? {}
      : {
          flagsAndRecurrence: {
            occurrences: [
              { flagCode: 'RF-04', flagKind: 'red_flag', flagNameSnapshot: 'Missed follow-up booking', evaluationIds: ['EV-1031'] },
              { flagCode: 'RF-04', flagKind: 'red_flag', flagNameSnapshot: 'Missed follow-up booking', evaluationIds: ['EV-1029'] },
              { flagCode: 'CF-02', flagKind: 'critical_failure', flagNameSnapshot: 'Identity not verified', evaluationIds: ['EV-1027'] },
            ],
            cases: CASES,
          },
        }),
    coaching: {
      rounds: [
        { evaluationId: 'EV-1027', attemptNumber: 1, outcome: 'returned', submittedAtIso: '2026-09-10T17:00:00.000Z', focus: 'Verify identity before discussing the plan', correctiveAction: 'Role-play the verification script' },
        { evaluationId: 'EV-1027', attemptNumber: 2, outcome: 'accepted', submittedAtIso: '2026-09-14T17:00:00.000Z', focus: 'Verify identity before discussing the plan', correctiveAction: 'Shadowed two calls with a lead' },
      ],
      scoreChangeAfter: mv('coaching.score_change_after', 4.2, { unit: 'score', display: '+4.2 points (n = 1)' }),
    },
  };
}

const EVALUATION_ROWS = [
  { id: 'EV-1031', programCode: 'HAVEN', careNavigatorId: CN_ID, careNavigatorName: CN_NAME, status: 'closed', score: 84.2, scoreClassification: 'meets_standard', encounterLocal: '2026-09-24T10:30', mrnMasked: `•••• ${MRN_TAIL}`, qasName: 'Test QAS' },
  { id: 'EV-1029', programCode: 'HAVEN', careNavigatorId: CN_ID, careNavigatorName: CN_NAME, status: 'assigned_ops', score: 71.5, scoreClassification: 'needs_improvement', encounterLocal: '2026-09-18T09:15', mrnMasked: `•••• ${MRN_TAIL}`, qasName: 'Test QAS' },
];

// ---------------------------------------------------------------------------
// The App at #/care-navigators/{id}

let live = null;

async function openProfilePage({ role = 'qa_lead', data = profileData(), rows = EVALUATION_ROWS, hash = `#/care-navigators/${CN_ID}`, directory = null } = {}) {
  useBootClock();
  const authMe = authMeFor(role);
  const meta = { storeEpoch: STORE_EPOCH, storeRev: 42 };
  const bootstrap = bootstrapWithDirectory(authMe, DIRECTORY);
  bootstrap.data.careNavigators = [careNavigatorRecord(CN_NAME)];
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrap) });
  const emptyList = () => reply(200, { data: [], meta: { ...meta, nextCursor: null } });
  fake.on('POST', PROFILE_PATH, reply(200, { data, meta: { ...meta, nextChangeAtIso: null } }));
  fake.on('GET', `/api/care-navigators/${CN_ID}`, reply(200, { data: careNavigatorRecord(CN_NAME), meta }));
  if (directory) fake.on('GET', '/api/care-navigators', reply(200, { data: directory, meta: { ...meta, nextCursor: null } }));
  fake.on('GET', '/api/evaluations', (request) =>
    new URLSearchParams(request.query).get('careNavigatorId') === CN_ID ? reply(200, { data: rows, meta: { ...meta, nextCursor: null, total: rows.length } }) : emptyList(),
  );
  fake.on('GET', '/api/notifications', emptyList);
  fake.on('GET', '/api/users', emptyList);
  fake.on('POST', MY_WORK_PATH, reply(200, { data: { items: [] }, meta: { ...meta, nextChangeAtIso: null } }));
  fake.on('POST', '/api/notifications/queries/summary', reply(200, { data: { recipientUserId: authMe.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta }));
  scriptLiveRoutes(fake);
  live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  const view = await renderApp({ fake, hash });
  await settle(60);
  return { view, fake };
}

function closeProfilePage() {
  live?.restore();
  live = null;
  resetAppGlobals();
}

const main = () => document.getElementById('main-content');
const region = (name) => within(main()).getByRole('region', { name });
const queryRegion = (name) => within(main()).queryByRole('region', { name });
const squash = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
/** The breadcrumb as read: its items joined by " / " (the separator is an aria-hidden glyph spaced by CSS, as tests/unit/shell/TopBar.test.jsx reads it). */
const crumbText = (nav) => [...nav.querySelectorAll('li')].map((li) => squash(li.textContent).replace(/^\/\s*/, '')).join(' / ');

function listUnder(headingName) {
  const heading = within(main()).getByRole('heading', { name: headingName });
  return within(heading.parentElement).getAllByRole('listitem').map((item) => squash(item.textContent));
}

beforeAll(() => {
  installResizeObserverStub();
});

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeProfilePage();
  cleanup();
});

// ---------------------------------------------------------------------------

describe('route #/care-navigators/:id', () => {
  // @spec UI-NAV-ROUTE-012
  it('is careNavigator: careNavigator.profile.read, nav key careNavigators, title {name} or {id}, CareNavigatorProfilePage', () => {
    const match = matchRoute(`#/care-navigators/${CN_ID}?period=x`);
    expect(match.routeId).toBe('careNavigator');
    expect(match.params).toEqual({ id: CN_ID });
    const route = routeById('careNavigator');
    expect(route.pattern).toBe('#/care-navigators/:id');
    expect([].concat(route.capability)).toEqual(['careNavigator.profile.read']);
    for (const role of ROLE_KEYS) expect(canOpenRoute(route, CAPS[role]), role).toBe(CAPS[role].includes('careNavigator.profile.read'));
    expect(route.navKey).toBe('careNavigators');
    expect(route.title(match.params)).toBe(CN_ID);
    expect(route.title(match.params, { id: CN_ID, name: CN_NAME })).toBe(CN_NAME);
    expect(documentTitle(match, { id: CN_ID, name: CN_NAME })).toBe(`${CN_NAME} · Groundline`);
    expect(PAGE_COMPONENTS.careNavigator).toBe(CareNavigatorProfilePage);
  });

  // The title is the master-data record's current name (3e half of MDATA-READ-028).
  // @spec UI-NAV-ROUTE-012, UI-NAV-MENU-025, MDATA-READ-028
  it('titles the page and the breadcrumb with the loaded Care Navigator\'s name', async () => {
    await openProfilePage();
    expect(within(main()).getByRole('heading', { level: 1 }).textContent).toContain(CN_NAME);
    expect(document.title).toBe(`${CN_NAME} · Groundline`);
    const crumbs = screen.getByRole('navigation', { name: 'Breadcrumb' });
    expect(crumbText(crumbs)).toBe(`Care Navigators / ${CN_NAME}`);
    expect(within(crumbs).getByRole('link', { name: 'Care Navigators' }).getAttribute('href')).toBe('#/care-navigators');
  });
});

describe('profile page for a reports.read role', () => {
  // @spec RPT-PROFILE-001
  it('asks the profile query for the route\'s careNavigatorId', async () => {
    const { fake } = await openProfilePage();
    const requests = fake.requestsTo('POST', PROFILE_PATH);
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.at(-1).body.careNavigatorId).toBe(CN_ID);
  });

  // @spec RPT-PROFILE-002
  it('heads the page with name, programs, status, evaluations for the period and all time, average score with delta, flags, active cases and last evaluated', async () => {
    await openProfilePage();
    const text = squash(main().textContent);
    const header = profileData().header;
    for (const part of [CN_NAME, 'Haven', 'Active', header.evaluations.display, header.evaluationsAllTime.display, header.avgScore.display, header.redFlagOccurrences.display, header.criticalFailureOccurrences.display, header.activeCases.display, formatLocalDate('2026-09-24')]) {
      expect(text, part).toContain(part);
    }
    expect(text).toMatch(/\+2\.4/);
  });

  // @spec RPT-VALUE-033, RPT-VALUE-034
  it('writes the average score delta in points, with the comparison span named as the KPI tiles and headlines name it', async () => {
    await openProfilePage();
    expect(squash(main().textContent)).toContain('+2.4 points vs previous 30 days');
  });

  // @spec RPT-PERIOD-032
  it('shows the suppression reason in place of the average score delta while the comparison is suppressed', async () => {
    const data = profileData();
    data.header.avgScore = score(81.6, { n: 2, comparison: { previousValue: null, delta: null, previousN: 1, fromDate: '2026-08-02', toDate: '2026-08-31', suppressed: 'small_sample' } });
    await openProfilePage({ data });
    const text = squash(main().textContent);
    expect(text).toContain('No comparison: small sample');
    expect(text).not.toMatch(/vs previous/);
  });

  // Critique C19: the score trend is the Overview's chart at panel size, not a 70 px sparkline.
  // @spec RPT-PROFILE-003, RPT-PROFILE-021
  it('shows the score trend in the Overview section as the score trend chart, in a figure titled by its name', async () => {
    await openProfilePage();
    const overview = region('Overview');
    const figure = overview.querySelector('figure');
    expect(figure, 'the score trend chart').not.toBeNull();
    expect(squash(within(figure).getByRole('heading', { level: 3 }).textContent)).toBe(squash('Score trend'));
    // The plot area (jsdom gives the responsive container no size, so Recharts draws no SVG inside it here).
    expect(figure.querySelector('.recharts-responsive-container')).not.toBeNull();
    expect(overview.querySelector('[data-slot="sparkline"]')).toBeNull();
  });

  // @spec RPT-PROFILE-021
  it('labels the profile score trend with its own period in the chart subtitle', async () => {
    await openProfilePage();
    expect(squash(region('Overview').querySelector('figure').textContent)).toContain(squash(TREND_SUBTITLE));
  });

  // @spec RPT-CHART-012
  it('shows the trend empty state stating the count instead of a chart while fewer than 3 weeks have data', async () => {
    const data = profileData();
    data.trendChart = trendChartOf([null, 81.2, null, null, null, 83.4, null, null]);
    await openProfilePage({ data });
    const overview = region('Overview');
    expect(overview.textContent).toContain('Score trend');
    expect(overview.textContent).toContain('Not enough data for a trend: 2 points');
    expect(overview.querySelector('figure svg')).toBeNull();
  });

  // @spec RPT-PROFILE-004
  it('rates each rubric beside the program average for the same period and programs', async () => {
    await openProfilePage();
    const table = within(region('Overview')).getByRole('table');
    const headers = within(table).getAllByRole('columnheader').map((th) => squash(th.textContent));
    expect(headers).toEqual(expect.arrayContaining(['Rubric', 'Average rating', 'Program average']));
    for (const [code, name, own, program] of RUBRICS) {
      const row = within(table).getAllByRole('row').find((tr) => tr.textContent.includes(name));
      expect(row, code).toBeDefined();
      expect(squash(row.textContent), code).toContain(own.toFixed(1));
      expect(squash(row.textContent), code).toContain(program.toFixed(1));
    }
  });

  // @spec RPT-PROFILE-005
  it('lists the two Strengths and the two Development focus rubrics the profile names', async () => {
    await openProfilePage();
    const strengths = listUnder('Strengths');
    const focus = listUnder('Development focus');
    expect(strengths).toHaveLength(2);
    expect(focus).toHaveLength(2);
    expect(strengths.join('|')).toContain('Greeting and verification');
    expect(strengths.join('|')).toContain('Empathy and rapport');
    expect(focus.join('|')).toContain('Care plan explanation');
    expect(focus.join('|')).toContain('Closing and next steps');
  });

  // @spec RPT-PROFILE-006
  it('omits Strengths and Development focus entirely when the profile carries none', async () => {
    await openProfilePage({ data: profileData({ strengths: null, developmentFocus: null }) });
    expect(within(main()).queryByRole('heading', { name: 'Strengths' })).toBeNull();
    expect(within(main()).queryByRole('heading', { name: 'Development focus' })).toBeNull();
    expect(main().textContent).not.toMatch(/Strengths|Development focus/);
  });

  // @spec RPT-PROFILE-007, RPT-PROFILE-017
  it('lists the All Evaluations rows for this Care Navigator, and never shows an MRN', async () => {
    const { fake } = await openProfilePage();
    const listRequests = fake.requestsTo('GET', '/api/evaluations').filter((r) => new URLSearchParams(r.query).get('careNavigatorId') === CN_ID);
    expect(listRequests.length).toBeGreaterThan(0);
    const section = region('Evaluations');
    for (const row of EVALUATION_ROWS) expect(section.textContent).toContain(row.id);
    expect(main().textContent).not.toContain(MRN_TAIL);
    expect(main().textContent).not.toMatch(/\bMRN\b/);
  });

  // @spec RPT-PROFILE-008, RECUR-UI-022
  it('lists the flag occurrences and each recurrence case by its tier label and status, in no ranking of Care Navigators', async () => {
    await openProfilePage();
    const section = region('Flags and recurrence');
    const text = squash(section.textContent);
    for (const item of CASES) {
      expect(text, item.id).toContain(label(REQUIRED_ACTION_LABELS, item.requiredActionKey));
      expect(text, item.id).toContain(label(CASE_STATUS_LABELS, item.status));
      expect(text, item.id).toContain(item.flagCode);
      const link = within(section).getAllByRole('link').find((a) => a.getAttribute('href') === `#/recurrence/${item.id}`);
      expect(link, item.id).toBeDefined();
    }
    expect(text).toContain('Missed follow-up booking');
    expect(text).toContain('Identity not verified');
    expect(text).not.toMatch(/\brank|\btop\b|leaderboard/i);
  });

  // @spec RPT-PROFILE-009
  it('shows each coaching round with its outcome, focus and corrective action, and the score change after coaching', async () => {
    await openProfilePage();
    const section = region('Coaching history');
    const text = squash(section.textContent);
    for (const round of profileData().coaching.rounds) {
      expect(text).toContain(round.focus);
      expect(text).toContain(round.correctiveAction);
    }
    expect(text).toMatch(/Returned/i);
    expect(text).toMatch(/Accepted/i);
    expect(text).toContain('+4.2 points (n = 1)');
  });

  // @spec RPT-PROFILE-014, RPT-PROFILE-015
  it('keeps the program average and the Flags and recurrence section for a reports.read role', async () => {
    await openProfilePage({ role: 'ops_lead' });
    expect(within(region('Overview')).getAllByRole('columnheader').some((th) => squash(th.textContent) === 'Program average')).toBe(true);
    expect(queryRegion('Flags and recurrence')).not.toBeNull();
  });
});

describe('profile page for Operational Personnel', () => {
  // @spec RPT-PROFILE-013
  it('states the evaluation basis in the header', async () => {
    await openProfilePage({ role: 'ops_personnel', data: profileData({ ops: true }) });
    expect(squash(main().textContent)).toContain('Based on 2 evaluations: assigned to you now or closed with your accepted coaching');
  });

  // @spec RPT-PROFILE-013
  it('uses the singular for one evaluation', async () => {
    await openProfilePage({ role: 'ops_personnel', data: profileData({ ops: true, basisEvaluationCount: 1 }), rows: EVALUATION_ROWS.slice(0, 1) });
    expect(squash(main().textContent)).toContain('Based on 1 evaluation: assigned to you now or closed with your accepted coaching');
  });

  // 3e half of UI-WORK-TABLE-036: the profile lists only what the server returns to the reader.
  // @spec RPT-PROFILE-014, RPT-PROFILE-015, MDATA-VIS-010, UI-WORK-TABLE-036
  it('omits the program-average comparison and the Flags and recurrence section, and lists only the evaluations the server returns', async () => {
    await openProfilePage({ role: 'ops_personnel', data: profileData({ ops: true }), rows: EVALUATION_ROWS.slice(1) });
    const headers = within(region('Overview')).getAllByRole('columnheader').map((th) => squash(th.textContent));
    expect(headers).not.toContain('Program average');
    expect(main().textContent).not.toMatch(/Program average/);
    expect(queryRegion('Flags and recurrence')).toBeNull();
    const section = region('Evaluations');
    expect(section.textContent).toContain('EV-1029');
    expect(section.textContent).not.toContain('EV-1031');
  });

  // @spec UI-NAV-MENU-025
  it('shows the breadcrumb with the record title and "Care Navigators" as plain text', async () => {
    await openProfilePage({ role: 'ops_personnel', data: profileData({ ops: true }) });
    const crumbs = screen.getByRole('navigation', { name: 'Breadcrumb' });
    expect(crumbText(crumbs)).toBe(`Care Navigators / ${CN_NAME}`);
    expect(within(crumbs).queryByRole('link', { name: 'Care Navigators' })).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Overview table

function overviewRow(n, { name, evaluations, avg, avgN = 6, smallSample = false, trend = [78, 79, 80, 81, 80, 82, 83, 84], direction = 'steady', red = 0, critical = 0, active = 0, lastEvaluated = '2026-09-24' }) {
  const id = `CN-01JA4M2Q7X9K3T5V8B0C6D1E${String(n).padStart(2, '0')}`;
  return {
    careNavigatorId: id,
    name,
    evaluations: mv('quality.evaluations', evaluations),
    avgScore: score(avg, { n: avgN, smallSample }),
    trend: trendOf(trend),
    direction,
    redFlagOccurrences: mv('quality.red_flag_occurrences', red),
    criticalFailureOccurrences: mv('quality.critical_failure_occurrences', critical),
    activeCases: mv('queue.recurrence_active', active),
    lastEvaluated,
  };
}

/** Rows in the server's "Needs support first" order. */
const OVERVIEW_ROWS = [
  overviewRow(1, { name: 'Avery Test', evaluations: 9, avg: 74.2, active: 2, critical: 1, red: 2, direction: 'down', trend: TREND_WITH_GAPS }),
  overviewRow(2, { name: 'Blake Test', evaluations: 2, avg: 88.1, avgN: 2, smallSample: true, active: 1, direction: null, lastEvaluated: '2026-09-11' }),
  overviewRow(3, { name: 'Casey Test', evaluations: 12, avg: 79.9, critical: 1, direction: 'up' }),
  overviewRow(4, { name: 'Devon Test', evaluations: 7, avg: 91.4, direction: 'steady', lastEvaluated: '2026-09-29' }),
];

function renderTable(role = 'qa_lead', rows = OVERVIEW_ROWS) {
  return renderInApp(createElement(CareNavigatorOverviewTable, { rows, trendWindow: { fromWeek: FROM_WEEK, toWeek: TO_WEEK } }), { role, hash: '#/insights' });
}

const bodyRows = () => within(screen.getByRole('table')).getAllByRole('row').filter((tr) => within(tr).queryAllByRole('columnheader').length === 0);
const namesInOrder = () => bodyRows().map((tr) => OVERVIEW_ROWS.find((r) => tr.textContent.includes(r.name))?.name);
const headerCell = (text) => within(screen.getByRole('table')).getAllByRole('columnheader').find((th) => squash(th.textContent).startsWith(text));
const rowOf = (name) => bodyRows().find((tr) => tr.textContent.includes(name));
/** The texts of a body row's cells, in column order. */
const cellsOf = (name) => [...rowOf(name).children].map((cell) => squash(cell.textContent));
/** The column index of the header that starts with `text`. */
const columnIndex = (text) => within(screen.getByRole('table')).getAllByRole('columnheader').findIndex((th) => squash(th.textContent).startsWith(text));

describe('Care Navigator overview table', () => {
  // @spec RPT-CNAV-004, RPT-CNAV-005, RPT-CNAV-006, RPT-CNAV-012, RPT-CNAV-013, RPT-CNAV-014, RPT-CNAV-023
  it('shows one row per Care Navigator with name, evaluations, average score, flags, active cases and last evaluated', () => {
    renderTable();
    const headers = within(screen.getByRole('table')).getAllByRole('columnheader').map((th) => squash(th.textContent));
    for (const name of OVERVIEW_HEADERS) expect(headers.some((h) => h.startsWith(name)), name).toBe(true);
    expect(bodyRows()).toHaveLength(OVERVIEW_ROWS.length);
    for (const row of OVERVIEW_ROWS) {
      const text = squash(rowOf(row.name).textContent);
      expect(text, row.name).toContain(row.evaluations.display);
      expect(text, row.name).toContain(row.avgScore.display);
      expect(text, row.name).toContain(formatLocalDate(row.lastEvaluated));
    }
    const flags = cellsOf('Avery Test')[columnIndex('Flags')];
    expect(flags).toMatch(/2/);
    expect(flags).toMatch(/1/);
    expect(cellsOf('Avery Test')[columnIndex('Active cases')]).toMatch(/^2\b/);
    expect(cellsOf('Casey Test')[columnIndex('Active cases')]).toMatch(/^0\b/);
    // The small-sample marker is an asterisk after the average, named once above the table (RPT-CNAV-023).
    expect(cellsOf('Blake Test')[columnIndex('Average score')]).toMatch(/\*$/);
    expect(cellsOf('Devon Test')[columnIndex('Average score')]).not.toMatch(/\*$/);
    expect(squash(document.querySelector('[data-slot="small-sample-note"]')?.textContent ?? '')).toMatch(/^\* Small sample: fewer than 3 evaluations\./);
  });

  // @spec RPT-PERIOD-035
  it("names the 8-week window in each row's sparkline accessible name", () => {
    renderTable();
    for (const row of OVERVIEW_ROWS) {
      const spark = rowOf(row.name).querySelector('svg[role="img"]');
      if (!spark) continue;
      expect(spark.getAttribute('aria-label'), row.name).toContain(`8 weeks to the week of ${TO_WEEK}`);
    }
    expect(rowOf('Avery Test').querySelector('svg[role="img"]'), 'a row with a sparkline').not.toBeNull();
  });

  // @spec RPT-CNAV-007, RPT-PERIOD-035, UI-DS-FMT-012
  it('names the 8-week window in the trend header and draws empty weeks as gaps', () => {
    renderTable();
    const header = within(screen.getByRole('table')).getAllByRole('columnheader').find((th) => /8 weeks to the week of/.test(th.textContent));
    expect(header).toBeDefined();
    // The window end is a calendar date in the display format ("Sep 28, 2026"), never the stored key.
    expect(header.textContent).toContain(formatLocalDate(TO_WEEK));
    expect(header.textContent).not.toContain(TO_WEEK);
    expect(rowOf('Avery Test').querySelectorAll('[data-slot="sparkline-line"]')).toHaveLength(2);
    expect(rowOf('Casey Test').querySelectorAll('[data-slot="sparkline-line"]')).toHaveLength(1);
  });

  // @spec RPT-CHART-012
  it('shows the trend empty state stating the count in a row whose trend has fewer than 3 filled weeks', () => {
    const sparse = overviewRow(9, { name: 'Emery Test', evaluations: 2, avg: 70.5, trend: [null, null, 71, null, null, 70, null, null] });
    renderTable('qa_lead', [...OVERVIEW_ROWS, sparse]);
    const cell = cellsOf('Emery Test')[columnIndex('8 weeks to the week of')];
    expect(cell).toBe(squash('Not enough data for a trend: 2 points'));
    expect(rowOf('Emery Test').querySelector('svg')).toBeNull();
    // A row with 3 or more filled weeks still draws its sparkline.
    expect(rowOf('Avery Test').querySelector('svg[role="img"]')).not.toBeNull();
  });

  // @spec RPT-CNAV-008, RPT-CNAV-009, RPT-CNAV-010, RPT-CNAV-011
  it('reads Direction as Up, Steady or Down, and shows none where the server has none', () => {
    renderTable();
    const at = columnIndex('Direction');
    expect(cellsOf('Avery Test')[at]).toMatch(/^Down/);
    expect(cellsOf('Casey Test')[at]).toMatch(/^Up/);
    expect(cellsOf('Devon Test')[at]).toMatch(/^Steady/);
    expect(cellsOf('Blake Test')[at]).not.toMatch(/Up|Down|Steady/);
  });

  // @spec RPT-CNAV-015
  it('keeps the server\'s "Needs support first" order by default and says so', () => {
    renderTable();
    expect(namesInOrder()).toEqual(OVERVIEW_ROWS.map((r) => r.name));
    expect(document.body.textContent).toContain('Needs support first');
  });

  // @spec RPT-CNAV-017
  it('re-sorts on screen when a column header is activated, and marks the sorted column', () => {
    renderTable();
    const avg = headerCell('Average score');
    fireEvent.click(within(avg).getByRole('button'));
    const first = namesInOrder();
    const values = first.map((name) => OVERVIEW_ROWS.find((r) => r.name === name).avgScore.value);
    const ascending = [...values].sort((a, b) => a - b);
    const descending = [...ascending].reverse();
    expect([JSON.stringify(ascending), JSON.stringify(descending)]).toContain(JSON.stringify(values));
    expect(['ascending', 'descending']).toContain(headerCell('Average score').getAttribute('aria-sort'));

    fireEvent.click(within(headerCell('Average score')).getByRole('button'));
    expect(namesInOrder()).toEqual([...first].reverse());

    fireEvent.click(within(headerCell('Care Navigator')).getByRole('button'));
    const names = namesInOrder();
    const sortedNames = [...names].sort((a, b) => a.localeCompare(b));
    expect([JSON.stringify(sortedNames), JSON.stringify([...sortedNames].reverse())]).toContain(JSON.stringify(names));
    expect(headerCell('Average score').getAttribute('aria-sort') ?? 'none').toBe('none');
  });

  // @spec RPT-CNAV-016, RECUR-UI-022
  it('has no rank column, no medal or highlight styling, no top list and no recurrence tier ordering', () => {
    renderTable();
    const headers = within(screen.getByRole('table')).getAllByRole('columnheader').map((th) => squash(th.textContent));
    for (const h of headers) expect(h, h).not.toMatch(/^#$|rank|position|tier|recurrence count/i);
    expect(document.body.textContent).not.toMatch(/\btop\b|\bbest\b|\bworst\b|medal|trophy|leaderboard/i);
    const classes = new Set(bodyRows().map((tr) => tr.className));
    expect(classes.size, 'every row is styled alike').toBeLessThanOrEqual(1);
    for (const tr of bodyRows()) expect(tr.querySelector('[data-rank], [data-highlight], [data-medal]')).toBeNull();
  });

  // @spec RPT-PROFILE-018
  it('links each name to #/care-navigators/{id} for a viewer who may open the profile', () => {
    renderTable('qa_lead');
    for (const row of OVERVIEW_ROWS) {
      const link = within(rowOf(row.name)).getByRole('link', { name: row.name });
      expect(link.getAttribute('href')).toBe(`#/care-navigators/${row.careNavigatorId}`);
    }
  });

  // @spec RPT-PROFILE-018
  it('shows each name as plain text for a viewer who may not open the profile', () => {
    renderTable('qas');
    for (const row of OVERVIEW_ROWS) {
      expect(rowOf(row.name).textContent).toContain(row.name);
      expect(within(rowOf(row.name)).queryByRole('link', { name: row.name })).toBeNull();
    }
  });
});

describe('the Care Navigator directory at #/care-navigators', () => {
  // The directory is MDATA's read-only list (master-data design, The directory
  // screen): the rows GET /api/care-navigators returns, in name order, each
  // name a link to its profile, with programs and status; no figure.
  // @spec MDATA-READ-033
  it('lists every Care Navigator the read returns in name order, the name linking to the profile, with programs and status', async () => {
    const zed = { ...careNavigatorRecord('Zed Navigator'), id: 'CN-01JA4M2Q7X9K3T5V8B0C6D1EZZ', status: 'inactive' };
    const abe = { ...careNavigatorRecord('Abe Navigator'), id: 'CN-01JA4M2Q7X9K3T5V8B0C6D1EAA', programCodes: ['HAVEN', 'ORBIT'] };
    await openProfilePage({ hash: '#/care-navigators', directory: [zed, abe] });
    expect(within(main()).getByRole('heading', { level: 1, name: 'Care Navigators' })).toBeInTheDocument();
    const rows = within(main()).getAllByRole('row').slice(1);
    expect(rows.map((row) => squash(row.textContent))).toEqual([expect.stringContaining('Abe Navigator'), expect.stringContaining('Zed Navigator')]);
    const abeLink = within(rows[0]).getByRole('link', { name: 'Abe Navigator' });
    expect(abeLink.getAttribute('href')).toBe(`#/care-navigators/${abe.id}`);
    expect(squash(rows[0].textContent)).toContain('ORBIT');
    expect(squash(rows[1].textContent)).toMatch(/inactive/i);
    expect(squash(rows[0].textContent)).toMatch(/active/i);
  });

  // @spec UI-DS-FMT-037
  it('names a program by its name, never its code, in the profile header and its evaluations table', async () => {
    await openProfilePage();
    const facts = [...main().querySelectorAll('dl')].map((dl) => squash(dl.textContent)).join(' ');
    expect(facts).toContain('Haven');
    expect(facts).not.toMatch(/\bHAVEN\b/);
    const rows = [...main().querySelectorAll('tbody tr')].map((tr) => squash(tr.textContent)).filter((t) => /EV-10(31|29)/.test(t));
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row).not.toMatch(/\bHAVEN\b/);
  });

  // @spec UI-DS-FMT-037
  it('names a program by its name in the Care Navigator directory, keeping a code the bootstrap lacks', async () => {
    const abe = { ...careNavigatorRecord('Abe Navigator'), id: 'CN-01JA4M2Q7X9K3T5V8B0C6D1EAA', programCodes: ['HAVEN', 'ORBIT'] };
    await openProfilePage({ hash: '#/care-navigators', directory: [abe] });
    const row = within(main()).getAllByRole('row')[1];
    expect(squash(row.textContent)).toContain('Haven, ORBIT');
    expect(squash(row.textContent)).not.toMatch(/\bHAVEN\b/);
  });
});
