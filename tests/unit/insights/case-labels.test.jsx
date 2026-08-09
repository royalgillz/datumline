// The case display label on the reporting screens (build slice 8, sub-slice
// 8, area A8; decisions G180 and G196): the leadership summary strip's Needs
// attention list, the weekly brief's Copy summary, the drill-down Case column
// and the Care Navigator profile's Recurrence cases table name a recurrence
// case by the `label` the reporting query gives it, through EntityLink (the
// record link from the route table), with the case ID, wherever a row still
// shows it, in the monospace stack. The weekly brief names no Care Navigator
// (RPT-BRIEF-013): its bundle serves case items without a label, so the brief
// and its Copy summary keep the case ID (reporting Decisions row "Case naming
// on the weekly brief").
//
// Staged under tests/_pending/slice8/unit/insights/; the sub-slice 8
// pre-flight moves it to tests/unit/insights/, so the relative imports below
// are written for that final place.
//
// Expected behavior comes from decisions G180 and G196 in
// docs/research/slice8/decisions-8.md (reporting's Build Slices row 8: the
// case `label` on Needs attention items, `caseRow` and the profile's cases,
// rendered by SummaryStrip, the weekly brief's Copy summary, the drill Case
// column and the profile cases list), the reporting design (Leadership
// summary strip; Weekly brief: Copy summary is plain text with no links;
// Drill rows: a record ID the viewer may open is a link) and the design-system
// EntityLink (human label first, record ID second in monospace). The new RPT
// spec IDs for the case label are written in the pre-flight and join the
// @spec lines marked "pre-flight" below.
//
// Fixtures follow the existing insights tests: the strip and the brief bundle
// of tests/unit/insights/WeeklyBriefPage.test.jsx, the drill rows and target
// of tests/unit/insights/DrillPage.test.jsx, the profile data of
// tests/unit/insights/CareNavigatorProfile.test.jsx, each cut to what the
// screens read. The strip renders alone inside the app's session and router
// (tests/unit/helpers/routing.jsx renderInApp); the brief, drill and profile
// pages render in the real App (fake API, fake EventSource, fake timers at
// START_ISO).
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { act, fireEvent, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { SummaryStrip } from '../../../src/insights/SummaryStrip.jsx';
import { encodeDrillTarget } from '../../../src/domain/metrics.js';
import { installResizeObserverStub } from '../helpers/primitives-part2.jsx';
import { renderInApp, setInitialHash } from '../helpers/routing.jsx';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { createFakeApi, reply, useBootClock } from '../../helpers/server/boot-fake-api.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow, settle } from '../../helpers/server/signin-app-harness.js';
import { careNavigatorRecord, CN_ID, DIRECTORY, stubClipboard } from '../../helpers/ui/evaluation-projections.js';
import { createFakeEventSources, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import { authMeFor, bootstrapWithDirectory, mainRegion, MY_WORK_PATH, myWorkBody, START_ISO, STORE_EPOCH, textOf, ulidId } from '../../helpers/ui/work-item-fixtures.js';

vi.setConfig({ testTimeout: 30000 });

const CN_NAME = 'Test Navigator One';
const CASE_ID = ulidId('RC', 801);
const OTHER_CASE_ID = ulidId('RC', 802);
const CASE_LABEL = `${CN_NAME} · RF-04`;
const OTHER_CASE_LABEL = `${CN_NAME} · CF-02`;
const CASE_REASON = 'Routed recurrence case';
const FP = '0123456789abcdef';
const PERIOD = Object.freeze({ preset: 'previous_week', fromDate: '2026-09-28', toDate: '2026-10-04', timezone: 'America/New_York' });

beforeAll(async () => {
  installResizeObserverStub();
  await import('../../../src/app/App.jsx');
}, 120000);

// ---------------------------------------------------------------------------
// Fixtures

/** A MetricValue with the fields the screens read. */
function mv(key, value, { params = {}, display, split, unit = 'count' } = {}) {
  const figure = {
    key,
    params,
    unit,
    value,
    n: value ?? 0,
    display: display ?? (value === null ? 'No data' : String(value)),
    smallSample: false,
    excluded: {},
    comparison: null,
    basis: { population: 'evaluations', periodBasis: 'encounter_date', fromDate: PERIOD.fromDate, toDate: PERIOD.toDate, programCodes: ['HAVEN'], timezoneRule: 'program' },
    timeDependent: false,
    asOfIso: START_ISO,
    definitionVersion: 1,
    drill: { key, params, parts: ['population'], fingerprints: { population: FP } },
  };
  if (split) figure.split = split;
  return figure;
}

const evaluationItem = (priority, id, reason) => ({ priority, entityType: 'evaluation', id, reason, deadlineIso: '2026-10-05T14:00:00.000Z', href: `#/evaluations/${id}` });
const caseItem = (id, label, routedAtIso) => ({ priority: 4, entityType: 'recurrenceCase', id, label, reason: CASE_REASON, deadlineIso: routedAtIso, href: `#/recurrence/${id}` });

const WHOLE = [{ from: 0, to: 100, label: null }];
const STRIP = Object.freeze({
  bottomLine: 'Previous week: average score 82.4 (down 2.1), 3 Critical evaluations open.',
  bullets: [
    { metricKey: 'quality.avg_score', value: 82.4, display: '82.4 (n = 49)', ranges: WHOLE, tick: null, tickSuppressedReason: 'No previous data', note: null },
    { metricKey: 'quality.meets_rate', value: 71.4, display: '71.4% (35 of 49)', ranges: WHOLE, tick: null, tickSuppressedReason: 'No previous data', note: null },
    { metricKey: 'sla.finalized_compliance', value: 96.6, display: '96.6% (28 of 29)', ranges: WHOLE, tick: null, tickSuppressedReason: 'No previous data', note: null },
    { metricKey: 'queue.critical_open', value: 3, display: '3', ranges: null, tick: null, tickSuppressedReason: null, note: null },
  ],
  needsAttention: {
    items: [evaluationItem(2, 'EV-1302', 'QA Lead stage past its follow-up time'), caseItem(CASE_ID, CASE_LABEL, '2026-08-03T21:26:00.000Z'), caseItem(OTHER_CASE_ID, OTHER_CASE_LABEL, '2026-08-10T15:00:00.000Z')],
    more: 0,
    moreHref: null,
    errors: [],
  },
});

/** The strip as the brief bundle serves it: case items keep id and href and carry no label (RPT-BRIEF-013). */
function briefStrip() {
  const strip = structuredClone(STRIP);
  strip.needsAttention.items = strip.needsAttention.items.map(({ label: _label, ...item }) => item);
  return strip;
}

/** The brief bundle `data` (tests/unit/insights/WeeklyBriefPage.test.jsx briefData, cut down). */
function briefData() {
  return {
    page: 'brief',
    asOfIso: START_ISO,
    period: { ...PERIOD },
    header: { productName: 'Groundline', organizationName: 'Fixture Health Network', period: { ...PERIOD }, programs: [{ code: 'HAVEN', name: 'Haven' }], asOfIso: START_ISO, storeEpoch: STORE_EPOCH, storeRev: 42 },
    summaryStrip: briefStrip(),
    chartHeadlines: [],
    breachReasons: [],
    recurrence: { opened: mv('recur.opened', 4), resolved: mv('recur.resolved', 2) },
    queueAging: mv('sla.queue_aging', 4, { split: { overdue: 1, under_2h: 1, h2_to_8: 1, h8_to_24: 1, over_24h: 0 } }),
  };
}

/** A queue.recurrence_routed drill-down case row with its label. */
function caseRow(id, label, flagCode) {
  return { rowType: 'case', id, label, version: 4, episode: 1, programCode: 'HAVEN', careNavigatorId: CN_ID, flagCode, status: 'routed', requiredActionKey: 'formal_retraining' };
}

const CASES = [
  { id: CASE_ID, label: CASE_LABEL, flagCode: 'RF-04', flagNameSnapshot: 'Missed follow-up booking', requiredActionKey: 'formal_retraining', status: 'routed', count: 3 },
  { id: OTHER_CASE_ID, label: OTHER_CASE_LABEL, flagCode: 'CF-02', flagNameSnapshot: 'Identity not verified', requiredActionKey: 'immediate_leadership', status: 'open', count: 2 },
];

/** Profile data (tests/unit/insights/CareNavigatorProfile.test.jsx profileData, cut down). */
function profileData() {
  const week = (i) => new Date(Date.parse('2026-08-10T00:00:00Z') + i * 7 * 86400000).toISOString().slice(0, 10);
  return {
    careNavigatorId: CN_ID,
    asOfIso: START_ISO,
    basis: 'program',
    header: {
      name: CN_NAME,
      programCodes: ['HAVEN'],
      status: 'active',
      evaluations: mv('quality.evaluations', 7, { display: '7 evaluations' }),
      evaluationsAllTime: mv('quality.evaluations', 23, { display: '23 evaluations' }),
      avgScore: mv('quality.avg_score', 81.6, { unit: 'score', display: '81.6 (n = 7)' }),
      redFlagOccurrences: mv('quality.red_flag_occurrences', 2),
      criticalFailureOccurrences: mv('quality.critical_failure_occurrences', 1),
      activeCases: mv('queue.recurrence_active', 2, { display: '2 active cases' }),
      lastEvaluated: '2026-09-24',
    },
    trend: { window: { fromWeek: week(0), toWeek: week(7) }, points: Array.from({ length: 8 }, () => mv('quality.avg_score', null, { unit: 'score' })) },
    rubrics: [],
    strengths: null,
    developmentFocus: null,
    flagsAndRecurrence: { occurrences: [], cases: CASES.map((c) => ({ ...c })) },
    coaching: { rounds: [], scoreChangeAfter: mv('coaching.score_change_after', null, { unit: 'score' }) },
  };
}

// ---------------------------------------------------------------------------
// The App

let live = null;
let clipboard = null;

/** Render the App signed in as `role` at `hash`; `routes` are [method, path, responder] triples added to the base reads. */
async function openApp({ role, hash, routes = [] }) {
  useBootClock();
  const authMe = authMeFor(role);
  const meta = { storeEpoch: STORE_EPOCH, storeRev: 42 };
  const bootstrap = bootstrapWithDirectory(authMe, DIRECTORY);
  bootstrap.data.careNavigators = [careNavigatorRecord(CN_NAME)];
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrap) });
  const emptyList = () => reply(200, { data: [], meta: { ...meta, nextCursor: null, total: 0 } });
  fake.on('POST', MY_WORK_PATH, reply(200, myWorkBody([])));
  fake.on('POST', '/api/notifications/queries/summary', reply(200, { data: { recipientUserId: authMe.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta }));
  fake.on('GET', '/api/notifications', emptyList);
  fake.on('GET', '/api/evaluations', emptyList);
  fake.on('GET', '/api/users', emptyList);
  fake.on('GET', `/api/care-navigators/${CN_ID}`, reply(200, { data: careNavigatorRecord(CN_NAME), meta }));
  for (const [method, path, responder] of routes) fake.on(method, path, responder);
  scriptLiveRoutes(fake);
  live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  const view = await renderApp({ fake, hash });
  await settle(60);
  return { view, fake };
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  clipboard?.restore();
  clipboard = null;
  live?.restore();
  live = null;
  resetAppGlobals();
  vi.useRealTimers();
  resetBrowserState();
});

// ---------------------------------------------------------------------------
// Reading

/** The links in `root` opening case `id`. */
const caseLinks = (root, id) => [...root.querySelectorAll('a[href]')].filter((a) => a.getAttribute('href') === `#/recurrence/${id}`);

/** One link opens the case, it reads the label first, and the case ID, if shown, is in the monospace stack. */
function expectLabelledLink(root, id, caseLabel) {
  const links = caseLinks(root, id);
  expect(links, `one link to ${id}`).toHaveLength(1);
  const text = textOf(links[0]);
  expect(text.startsWith(caseLabel), `"${text}" starts with the label`).toBe(true);
  if (text.includes(id)) {
    const mono = [...links[0].querySelectorAll('.font-mono')].map(textOf);
    expect(mono, `${id} in monospace`).toContain(id);
    expect(mono.some((m) => m.includes(caseLabel)), 'the label is not in monospace').toBe(false);
  }
}

/** The innermost row element under `root` whose text holds `text`. */
function rowOf(root, text) {
  const candidates = [...root.querySelectorAll('tr, [role="row"], li')].filter((el) => (el.textContent ?? '').includes(text));
  return candidates.find((el) => !candidates.some((other) => other !== el && el.contains(other))) ?? null;
}

// ---------------------------------------------------------------------------

describe('the leadership summary strip', () => {
  // @spec RPT-BRIEF-008
  // @spec RPT-DRILL-037
  it('names each Needs attention case by its label, linked to the case page, and keeps evaluation items by ID', () => {
    setInitialHash('#/insights');
    const { container } = renderInApp(<SummaryStrip strip={STRIP} />, { role: 'program_director' });
    const list = container.querySelector('[data-section="needs-attention"]');
    expect(list).not.toBeNull();
    expectLabelledLink(list, CASE_ID, CASE_LABEL);
    expectLabelledLink(list, OTHER_CASE_ID, OTHER_CASE_LABEL);
    expect(textOf(rowOf(list, CASE_LABEL))).toContain(CASE_REASON);
    const evaluationLink = [...list.querySelectorAll('a[href]')].find((a) => a.getAttribute('href') === '#/evaluations/EV-1302');
    expect(textOf(evaluationLink)).toContain('EV-1302');
  });
});

describe('the weekly brief Copy summary', () => {
  // The brief names no Care Navigator (RPT-BRIEF-013): its bundle serves case items without a label, and the brief
  // shows and copies each case by its ID (reporting Decisions row "Case naming on the weekly brief").
  // @spec RPT-BRIEF-013, RPT-BRIEF-014
  it('copies each Needs attention case line as its ID and reason, with no link and no Care Navigator name', async () => {
    await openApp({
      role: 'program_director',
      hash: '#/insights/brief',
      routes: [['POST', '/api/reports/queries/insights', () => reply(200, { data: briefData(), meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } })]],
    });
    clipboard = stubClipboard();
    const button = [...mainRegion().querySelectorAll('button')].find((b) => textOf(b) === 'Copy summary');
    expect(button, 'the Copy summary button').toBeTruthy();
    await act(async () => {
      fireEvent.click(button);
    });
    await settle(10);

    expect(clipboard.writeText).toHaveBeenCalledTimes(1);
    const copied = clipboard.writeText.mock.calls[0][0];
    const lines = copied.split('\n');
    for (const id of [CASE_ID, OTHER_CASE_ID]) {
      expect(lines, `a line for ${id}`).toContain(`- ${id}: ${CASE_REASON}`);
    }
    expect(lines.some((l) => l.startsWith('- EV-1302: '))).toBe(true);
    expect(copied).not.toMatch(/#\/|<a\b/);
    expect(copied, 'no Care Navigator name in the copy').not.toContain(CN_NAME);
    expect(textOf(mainRegion()), 'no Care Navigator name on the brief').not.toContain(CN_NAME);
  });
});

describe('the drill-down Case column', () => {
  // @spec RPT-DRILL-017
  // @spec RPT-DRILL-037
  it('names each case row by its label through the case link', async () => {
    const target = { key: 'queue.recurrence_routed', params: {}, part: 'population', asOfIso: START_ISO, storeEpoch: STORE_EPOCH, fp: FP };
    const rows = [caseRow(CASE_ID, CASE_LABEL, 'RF-04'), caseRow(OTHER_CASE_ID, OTHER_CASE_LABEL, 'CF-02')];
    await openApp({
      role: 'program_director',
      hash: `#/insights/drill?${encodeDrillTarget(target)}`,
      routes: [['POST', '/api/reports/queries/drilldown', reply(200, { data: rows, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, total: rows.length, nextCursor: null, changedSinceFigure: false } })]],
    });
    for (const row of rows) {
      const el = rowOf(mainRegion(), row.label);
      expect(el, `a row for ${row.label}`).not.toBeNull();
      expectLabelledLink(el, row.id, row.label);
    }
  });
});

describe('the Care Navigator profile Recurrence cases table', () => {
  // @spec RPT-PROFILE-008
  // @spec RPT-PROFILE-020
  it('names each case by its label through the case link, beside its flag, required action and status', async () => {
    await openApp({
      role: 'qa_lead',
      hash: `#/care-navigators/${CN_ID}`,
      routes: [['POST', '/api/reports/queries/careNavigatorProfile', reply(200, { data: profileData(), meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } })]],
    });
    const table = within(mainRegion()).getByRole('table', { name: 'Recurrence cases' });
    for (const item of CASES) {
      const el = rowOf(table, item.label);
      expect(el, `a row for ${item.label}`).not.toBeNull();
      expectLabelledLink(el, item.id, item.label);
      expect(textOf(el)).toContain(item.flagCode);
    }
  });
});
