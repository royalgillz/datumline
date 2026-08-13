// App-level tests for the SLA compliance view, src/insights/SlaCompliancePage.jsx
// registered for #/sla/compliance in src/shell/RoutedPage.jsx (sub-slice 3e,
// area E6): who may open it, the stages each role is offered, the headline
// with both compliance rates, the two charts below it, the labelled filters
// in the route query, the outcome tiles that apply a filter, the attempt
// table (order, attempt time zones, owner names) and the attempt detail.
//
// Staged under tests/_pending/unit/insights/; the 3e pre-flight moves it to
// tests/unit/insights/, so the imports below are relative to that final place.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (SLA Compliance Reporting; Period basis and time zones: "The resolved keys
// and the zone are always shown beside the preset name"; Charts), the SLA
// design (SLA Attempt Model, Owner model: "ownerNameSnapshot is display only";
// UI States: attempt times in the attempt's calendarSnapshot.timezone with an
// explicit zone), the shell-and-navigation design (route #/sla/compliance
// requires reports.read, title "SLA compliance") and decisions G23 and G24 of
// docs/research/slice3/decisions-3.md (filters in the route query with the
// request body names).
//
// The App is the black box, as in tests/unit/insights/InsightsPage.test.jsx:
// fake timers at START_ISO (Thursday 2026-10-08 12:00 EDT), the fake API, the
// fake EventSource. POST /api/reports/queries/slaAttempts answers bodies built
// below (complianceData) in the contract tests/api/reports/sla-attempts.test.js
// fixes:
//   `{ data: { asOfIso, period: { preset, fromDate, toDate, timezone },
//   stageTypes, headline: [finalized, includingOpen, breaches, median],
//   outcomes: [sla.outcome per outcome], charts: { sla_by_stage,
//   breach_reasons }, rows: [{ attemptId, evaluationId, outcome, liveState,
//   breach, attempt }] }, meta: { storeEpoch, storeRev, nextChangeAtIso,
//   total, nextCursor } }`, `attempt` the stored SLA attempt.
// The request body carries `preset`, `fromDate`, `toDate`, `programCodes`,
// `stageTypes`, `outcomes` and `liveStates`, read from the route query under
// the same names (list values comma-separated), plus the table's `cursor` and
// `limit`.
//
// DOM contract the tests rely on (the conventions of InsightsPage.test.jsx):
//   - the page is in main#main-content with an h1 "SLA compliance";
//   - each headline tile's root carries data-metric-key="<catalog key>";
//     each chart's root carries data-chart-key="<chart key>";
//   - page sections carry data-section: "filters" (comboboxes named Period,
//     Program, Stage, Outcome and Live state), "outcomes" (one button per
//     outcome tile, its accessible name starting with the outcome's
//     OUTCOME_LABELS label) and "attempts" (the table);
//   - each table row is a `tbody tr`; its attempt ID is a button that opens
//     the attempt detail as a dialog (UI-DS Sheet).
//
// Not covered here: the figures themselves (tests/api/reports/sla-attempts.test.js),
// chart drawing (tests/unit/insights/insights-charts.test.jsx), the export
// (RPT-COMPLY-012, slice 11) and the crawl (tests/e2e/crawl-slice3.spec.js).
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import '../helpers/primitives-part1.jsx';
import { act, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { attemptLiveState, effectiveBreach, slaAttemptOutcome } from '../../../src/domain/sla.js';
import { formatDateTime } from '../../../src/ui/format.js';
import {
  BREACH_DOCUMENTATION_STATUS_LABELS,
  LIVE_STATE_LABELS,
  OUTCOME_LABELS,
  SLA_CLOSURE_KIND_LABELS,
  SLA_CLOSURE_REASON_LABELS,
  SLA_START_BASIS_LABELS,
  STAGE_LABELS,
} from '../../../src/ui/labels.js';
import { installResizeObserverStub } from '../helpers/primitives-part2.jsx';
import { createFakeApi, reply, useBootClock } from '../../helpers/server/boot-fake-api.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow, settle } from '../../helpers/server/signin-app-harness.js';
import { createFakeEventSources, eventSourceTarget, heartbeatEvent, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import {
  authMeFor,
  bootstrapWithDirectory,
  CALENDARS,
  DIRECTORY_USERS,
  MY_WORK_PATH,
  myWorkBody,
  START_ISO,
  STORE_EPOCH,
  textOf,
  ulidId,
} from '../../helpers/ui/work-item-fixtures.js';

const COMPLIANCE_PATH = '/api/reports/queries/slaAttempts';
const LEAD_ROLES = ['qa_lead', 'ops_lead', 'program_director', 'administrator'];
const ALL_STAGE_ROLES = ['administrator', 'program_director', 'qa_lead'];
const STAGE_KEYS = Object.freeze(Object.keys(STAGE_LABELS));
const OUTCOME_KEYS = Object.freeze(['pending', 'compliant', 'noncompliant', 'not_applicable']);
const PERIOD = Object.freeze({ preset: 'last_30_days', fromDate: '2026-09-09', toDate: '2026-10-08', timezone: 'America/New_York' });
const FINGERPRINT = '0123456789abcdef';
const ADMIN = authMeFor('administrator').data.user;

/** Two QA Leads only this file uses, with names no other directory entry contains. */
const RILEY = Object.freeze({ id: ulidId('USR', 72), name: 'Riley Fixture', role: 'qa_lead', status: 'active', programCodes: ['HAVEN'] });
const MORGAN = Object.freeze({ id: ulidId('USR', 71), name: 'Morgan Fixture', role: 'qa_lead', status: 'active', programCodes: ['HAVEN'] });
const DIRECTORY = Object.freeze([...Object.values(DIRECTORY_USERS), RILEY, MORGAN]);

beforeAll(async () => {
  installResizeObserverStub();
  // The first App import transforms the whole module graph, Recharts included,
  // which takes longer than one test's 5 s; it is paid once here.
  await import('../../../src/app/App.jsx');
}, 60000);

// ---------------------------------------------------------------------------
// Attempt fixtures (SLA's stored attempt shape)

/** One ownership entry; `snapshot` is the stale ownerNameSnapshot the page must not show. */
function entry(n, user, { assignedAtIso, releasedAtIso = null, reason = null, assignedByUserId = null, snapshot }) {
  return {
    id: ulidId('OWN', n),
    ownerKind: 'user',
    ownerUserId: user.id,
    ownerRole: user.role,
    ownerNameSnapshot: snapshot,
    assignedAtIso,
    releasedAtIso,
    reason,
    assignedByUserId,
    alreadyDueSoonAtAssignment: false,
    alreadyOverdueAtAssignment: reason !== null,
  };
}

function slaAttempt({
  n,
  stageType,
  attemptNumber = 1,
  calendar = CALENDARS.ET,
  startedAtIso,
  dueSoonAtIso,
  deadlineIso,
  followUpAtIso,
  ownershipHistory,
  closedAtIso = null,
  outcome = null,
  closureReason = null,
  closedByUserId = null,
  breach = null,
}) {
  const id = ulidId('ATT', n);
  return {
    id,
    programCode: 'HAVEN',
    stageType,
    attemptNumber,
    startedAtIso,
    startBasis: stageType === 'qas_submission' ? 'first_save' : 'transition',
    allowanceBusinessHours: 9,
    effectiveSeveritySnapshot: stageType.startsWith('qa_lead') ? 'high' : null,
    deadlineIso,
    dueSoonAtIso,
    followUpAtIso,
    calendarSnapshot: calendar,
    slaConfigRevisionSnapshot: 3,
    alertPolicySnapshot: { dueSoonRemainingFraction: 0.5, followUpAfterOverdueBusinessHours: 8 },
    ownershipHistory,
    closedAtIso,
    closureKind: closedAtIso ? 'completed' : null,
    closureReason,
    closedByUserId,
    outcome,
    breachedAtIso: outcome === 'noncompliant' ? deadlineIso : null,
    breach,
    breachDocumentationStatus: closedAtIso ? (breach ? 'documented' : 'not_required') : null,
    continuesAttemptId: null,
    chainRootAttemptId: id,
  };
}

/** The response row of an attempt, its outcome and live state stamped at START_ISO. */
function rowOf(evaluationId, attempt) {
  return {
    attemptId: attempt.id,
    evaluationId,
    outcome: slaAttemptOutcome(attempt, START_ISO),
    liveState: attemptLiveState(attempt, START_ISO),
    breach: effectiveBreach(attempt, [attempt]),
    attempt,
  };
}

/** Closed compliant QA Lead Review, Eastern time; same deadline as TIED_REWORK. */
const REVIEW_COMPLIANT = slaAttempt({
  n: 5,
  stageType: 'qa_lead_review',
  startedAtIso: '2026-10-01T13:00:00.000Z',
  dueSoonAtIso: '2026-10-02T15:00:00.000Z',
  deadlineIso: '2026-10-02T18:00:00.000Z',
  followUpAtIso: '2026-10-05T18:00:00.000Z',
  ownershipHistory: [entry(51, DIRECTORY_USERS.qaLeadTwo, { assignedAtIso: '2026-10-01T13:00:00.000Z', releasedAtIso: '2026-10-02T15:30:00.000Z', snapshot: 'Old Snapshot Five' })],
  closedAtIso: '2026-10-02T15:30:00.000Z',
  outcome: 'compliant',
  closureReason: 'closed_not_escalated',
  closedByUserId: DIRECTORY_USERS.qaLeadTwo.id,
});

/** Closed compliant QAS Rework with the same deadline and a smaller attempt ID. */
const TIED_REWORK = slaAttempt({
  n: 2,
  stageType: 'qas_rework',
  startedAtIso: '2026-10-01T14:00:00.000Z',
  dueSoonAtIso: '2026-10-02T14:00:00.000Z',
  deadlineIso: '2026-10-02T18:00:00.000Z',
  followUpAtIso: '2026-10-05T18:00:00.000Z',
  ownershipHistory: [entry(21, DIRECTORY_USERS.qas, { assignedAtIso: '2026-10-01T14:00:00.000Z', releasedAtIso: '2026-10-02T16:00:00.000Z', snapshot: 'Old Snapshot Two' })],
  closedAtIso: '2026-10-02T16:00:00.000Z',
  outcome: 'compliant',
  closureReason: 'resubmitted',
  closedByUserId: DIRECTORY_USERS.qas.id,
});

/**
 * Closed noncompliant QA Lead Review, Central time, reassigned once, with a
 * documented breach. Every instant falls on a distinct local minute.
 */
const BREACHED_REVIEW = slaAttempt({
  n: 3,
  stageType: 'qa_lead_review',
  attemptNumber: 2,
  calendar: CALENDARS.CT,
  startedAtIso: '2026-10-05T14:10:00.000Z',
  dueSoonAtIso: '2026-10-05T19:20:00.000Z',
  deadlineIso: '2026-10-05T21:40:00.000Z',
  followUpAtIso: '2026-10-06T15:50:00.000Z',
  ownershipHistory: [
    entry(31, RILEY, { assignedAtIso: '2026-10-05T14:10:00.000Z', releasedAtIso: '2026-10-05T17:25:00.000Z', snapshot: 'Old Snapshot One' }),
    entry(32, MORGAN, {
      assignedAtIso: '2026-10-05T17:25:00.000Z',
      releasedAtIso: '2026-10-06T16:35:00.000Z',
      reason: 'Workload rebalanced after leave.',
      assignedByUserId: ADMIN.id,
      snapshot: 'Old Snapshot Three',
    }),
  ],
  closedAtIso: '2026-10-06T16:35:00.000Z',
  outcome: 'noncompliant',
  closureReason: 'returned_for_rework',
  closedByUserId: MORGAN.id,
  breach: {
    breachCategoryId: ulidId('BRC', 4),
    categoryLabelSnapshot: 'Staffing gap',
    explanation: 'Two reviewers were out that afternoon.',
    otherReason: 'An unplanned training session ran long.',
    documentedByUserId: MORGAN.id,
    documentedAtIso: '2026-10-06T16:35:00.000Z',
  },
});

/** Open Ops Coaching, Central time, overdue at START_ISO. */
const OVERDUE_COACHING = slaAttempt({
  n: 4,
  stageType: 'ops_coaching',
  calendar: CALENDARS.CT,
  startedAtIso: '2026-10-06T14:00:00.000Z',
  dueSoonAtIso: '2026-10-07T15:00:00.000Z',
  deadlineIso: '2026-10-07T19:00:00.000Z',
  followUpAtIso: '2026-10-08T19:00:00.000Z',
  ownershipHistory: [entry(41, DIRECTORY_USERS.opsPersonnel, { assignedAtIso: '2026-10-06T14:00:00.000Z', snapshot: 'Old Snapshot Four' })],
});

/** Open QAS Submission, Pacific time, on track at START_ISO. */
const ON_TRACK_SUBMISSION = slaAttempt({
  n: 6,
  stageType: 'qas_submission',
  calendar: CALENDARS.PT,
  startedAtIso: '2026-10-08T15:00:00.000Z',
  dueSoonAtIso: '2026-10-09T17:00:00.000Z',
  deadlineIso: '2026-10-09T20:30:00.000Z',
  followUpAtIso: '2026-10-12T20:30:00.000Z',
  ownershipHistory: [entry(61, DIRECTORY_USERS.qas, { assignedAtIso: '2026-10-08T15:00:00.000Z', snapshot: 'Old Snapshot Six' })],
});

const ROWS = Object.freeze({
  review: rowOf('EV-1301', REVIEW_COMPLIANT),
  rework: rowOf('EV-1305', TIED_REWORK),
  breached: rowOf('EV-1302', BREACHED_REVIEW),
  coaching: rowOf('EV-1303', OVERDUE_COACHING),
  submission: rowOf('EV-1304', ON_TRACK_SUBMISSION),
});

/** The rows in an order that is not the deadline order, so the page must sort. */
const SHUFFLED_ROWS = Object.freeze([ROWS.submission, ROWS.review, ROWS.coaching, ROWS.rework, ROWS.breached]);
const SNAPSHOT_NAMES = Object.freeze(['Old Snapshot One', 'Old Snapshot Two', 'Old Snapshot Three', 'Old Snapshot Four', 'Old Snapshot Five', 'Old Snapshot Six']);

/** deadlineIso ascending, then attempt ID. */
function byDeadlineThenId(a, b) {
  const da = a.attempt.deadlineIso;
  const db = b.attempt.deadlineIso;
  if (da !== db) return da < db ? -1 : 1;
  return a.attemptId < b.attemptId ? -1 : a.attemptId > b.attemptId ? 1 : 0;
}

// ---------------------------------------------------------------------------
// Figure fixtures (the MetricValue contract)

function mv(key, { params = {}, unit = 'count', value, numerator, denominator, n, display, groups } = {}) {
  const rate = unit === 'rate';
  const parts = rate ? ['numerator', 'denominator'] : ['population'];
  const figure = {
    key,
    params,
    unit,
    value: rate ? numerator / denominator : value,
    n: n ?? (rate ? denominator : value),
    display: display ?? (rate ? `${Math.round((numerator / denominator) * 1000) / 10}% (${numerator} of ${denominator})` : String(value)),
    smallSample: false,
    excluded: {},
    comparison: null,
    basis: { population: 'sla_attempts', periodBasis: 'attempt_date', fromDate: PERIOD.fromDate, toDate: PERIOD.toDate, programCodes: ['HAVEN'], timezoneRule: 'attempt_calendar' },
    timeDependent: true,
    asOfIso: START_ISO,
    definitionVersion: 1,
    drill: { key, params, parts, fingerprints: Object.fromEntries(parts.map((part) => [part, FINGERPRINT])) },
  };
  if (rate) Object.assign(figure, { numerator, denominator });
  if (groups) figure.groups = groups;
  return figure;
}

const HEADLINE = Object.freeze({
  finalized: mv('sla.finalized_compliance', { unit: 'rate', numerator: 2, denominator: 3 }),
  includingOpen: mv('sla.compliance_incl_open', { unit: 'rate', numerator: 2, denominator: 4 }),
  breaches: mv('sla.outcome', { params: { outcome: 'noncompliant' }, value: 2, display: '2 (1 closed, 1 open)', groups: { closed: 1, open: 1 } }),
  median: mv('sla.median_duration', { params: { stageType: 'qa_lead_review' }, unit: 'hours', value: 3.5, n: 3, display: '3.5h (n = 3)' }),
});

const OUTCOME_COUNTS = Object.freeze({ pending: 1, compliant: 2, noncompliant: 2, not_applicable: 0 });

function chartEntry(key, name) {
  return { key, name, headline: null, subtitle: `${name} by attempt date, ${PERIOD.fromDate} to ${PERIOD.toDate}`, figures: [] };
}

/** The response `data` a role's page receives for a request body. */
function complianceData(role, body = {}) {
  const opsOnly = role === 'ops_lead';
  return {
    asOfIso: START_ISO,
    period: { ...PERIOD, preset: body.preset ?? PERIOD.preset },
    stageTypes: opsOnly ? ['ops_coaching'] : [...STAGE_KEYS],
    headline: [HEADLINE.finalized, HEADLINE.includingOpen, HEADLINE.breaches, HEADLINE.median],
    outcomes: OUTCOME_KEYS.map((outcome) => mv('sla.outcome', { params: { outcome }, value: OUTCOME_COUNTS[outcome] })),
    charts: { sla_by_stage: chartEntry('sla_by_stage', 'SLA by stage'), breach_reasons: chartEntry('breach_reasons', 'Breach reasons') },
    rows: opsOnly ? [ROWS.coaching] : [...SHUFFLED_ROWS],
  };
}

// ---------------------------------------------------------------------------
// The App at #/sla/compliance

let current = null;

async function openCompliance({ role, hash = '#/sla/compliance', data = (body) => complianceData(role, body) } = {}) {
  useBootClock();
  const authMe = authMeFor(role);
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrapWithDirectory(authMe, DIRECTORY)) });
  fake.on('POST', MY_WORK_PATH, reply(200, myWorkBody([])));
  fake.on(
    'POST',
    '/api/notifications/queries/summary',
    reply(200, { data: { recipientUserId: authMe.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42 } }),
  );
  const emptyList = reply(200, { data: [], meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null } });
  fake.on('GET', '/api/notifications', emptyList);
  fake.on('GET', '/api/evaluations', emptyList);
  fake.on('GET', '/api/users', emptyList);
  fake.on('POST', COMPLIANCE_PATH, (request) => {
    const body = data(request.body ?? {});
    return reply(200, { data: body, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null, total: body.rows.length, nextCursor: null } });
  });
  scriptLiveRoutes(fake);
  const live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  current = { live };
  const view = await renderApp({ fake, hash });
  await settle(40);

  const source = live.sources.live().find((s) => eventSourceTarget(s).path === '/api/events') ?? null;
  if (source) {
    await act(async () => {
      source.open();
      source.emit('heartbeat', heartbeatEvent(new Date().toISOString()));
    });
    await settle(20);
  }

  // Testing Library's async wrapper waits on setTimeout(0) after every
  // user-event call and advances it only through a `jest` global; under Vitest
  // fake timers it is given vi's clock, as tests/unit/work/MyWork.test.jsx does
  // (removed by vi.unstubAllGlobals in resetAppGlobals).
  vi.stubGlobal('jest', { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) });
  return {
    view,
    fake,
    user: userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) }),
    complianceRequests: () => fake.requestsTo('POST', COMPLIANCE_PATH),
  };
}

function closeCompliance() {
  current?.live.restore();
  current = null;
  resetAppGlobals();
  vi.useRealTimers();
}

afterEach(() => {
  closeCompliance();
});

// ---------------------------------------------------------------------------
// Reading the page

const main = () => document.getElementById('main-content');
const h1Text = () => textOf(main()?.querySelector('h1'));
const section = (name) => main()?.querySelector(`[data-section="${name}"]`) ?? null;
const tile = (key) => main()?.querySelector(`[data-metric-key="${key}"]`) ?? null;
const chart = (key) => main()?.querySelector(`[data-chart-key="${key}"]`) ?? null;
const before = (a, b) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
const squash = (text) => String(text ?? '').replace(/\s+/g, '');
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A lower_snake_case key such as ops_coaching or returned_for_rework. */
const RAW_KEY = /\b[a-z]+(?:_[a-z]+)+\b/;
/** An ISO instant written out as text. */
const RAW_ISO = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

function filterControl(name) {
  const filters = section('filters');
  expect(filters, 'the filters section').not.toBeNull();
  return within(filters).getByRole('combobox', { name });
}

/** The table's data rows in display order. */
function tableRows() {
  return [...(main()?.querySelectorAll('tbody tr') ?? [])].filter((tr) => /EV-\d+/.test(tr.textContent ?? ''));
}

function rowFor(evaluationId) {
  const found = tableRows().filter((tr) => (tr.textContent ?? '').includes(evaluationId));
  expect(found, `the row of ${evaluationId}`).toHaveLength(1);
  return found[0];
}

/** "2:40 PM CDT": an instant's local time with its zone label, in `timeZone`. */
const localTime = (iso, timeZone) => formatDateTime(iso, { timeZone, variant: 'time' });

/** The option texts of an opened combobox, read from the whole document (Radix portals). */
async function optionTexts(app, control) {
  await app.user.click(control);
  await settle(10);
  return within(document.body)
    .queryAllByRole('option')
    .map((option) => textOf(option));
}

// ---------------------------------------------------------------------------

// One signed-in App per test: a check across roles is one test per role (data
// platform design, Test seams: App renders in jsdom tests).
describe('who may open the view', () => {
  for (const role of LEAD_ROLES) {
    // @spec RPT-COMPLY-001
    it(`opens for the ${role} role with the attempts listed`, async () => {
      const app = await openCompliance({ role });
      expect(h1Text(), role).toBe('SLA compliance');
      expect(app.complianceRequests().length, role).toBeGreaterThan(0);
      expect(tableRows().length, role).toBeGreaterThan(0);
    });
  }
  for (const role of ['qas', 'ops_personnel']) {
    // @spec RPT-COMPLY-001
    it(`never opens or queries for the ${role} role`, async () => {
      const app = await openCompliance({ role });
      expect(app.complianceRequests(), role).toHaveLength(0);
      expect(h1Text(), role).not.toBe('SLA compliance');
      expect(section('attempts'), role).toBeNull();
    });
  }
});

describe('stages by role', () => {
  for (const role of ALL_STAGE_ROLES) {
    // @spec RPT-COMPLY-002
    it(`offers all five SLA stages to the ${role} role`, async () => {
      const app = await openCompliance({ role });
      const options = await optionTexts(app, filterControl(/^stage/i));
      for (const key of STAGE_KEYS) expect(options, `${role} ${key}`).toContain(STAGE_LABELS[key]);
    });
  }

  // @spec RPT-COMPLY-003
  it('offers only Ops Coaching to the Operational Lead and lists only Ops Coaching attempts', async () => {
    const app = await openCompliance({ role: 'ops_lead' });
    const options = await optionTexts(app, filterControl(/^stage/i));
    expect(options).toContain(STAGE_LABELS.ops_coaching);
    for (const key of STAGE_KEYS.filter((k) => k !== 'ops_coaching')) expect(options, key).not.toContain(STAGE_LABELS[key]);
    const rows = tableRows();
    expect(rows).toHaveLength(1);
    expect(textOf(rows[0])).toContain(STAGE_LABELS.ops_coaching);
  });
});

describe('headline and charts', () => {
  // @spec RPT-COMPLY-004
  it('shows finalized and including-open compliance side by side, then the breach count, then the median duration', async () => {
    await openCompliance({ role: 'program_director' });
    const finalized = tile('sla.finalized_compliance');
    const includingOpen = tile('sla.compliance_incl_open');
    const outcomeTiles = section('outcomes');
    const breaches = [...main().querySelectorAll('[data-metric-key="sla.outcome"]')].find((el) => !outcomeTiles?.contains(el)) ?? null;
    const median = tile('sla.median_duration');
    for (const [el, name] of [
      [finalized, 'finalized'],
      [includingOpen, 'including open'],
      [breaches, 'breach count'],
      [median, 'median duration'],
    ]) {
      expect(el, name).not.toBeNull();
    }
    expect(squash(finalized.textContent)).toContain(squash(HEADLINE.finalized.display));
    expect(squash(includingOpen.textContent)).toContain(squash(HEADLINE.includingOpen.display));
    expect(squash(breaches.textContent)).toContain(squash(HEADLINE.breaches.display));
    expect(squash(median.textContent)).toContain(squash(HEADLINE.median.display));
    expect(finalized.parentElement, 'the two rates sit side by side in one row').toBe(includingOpen.parentElement);
    expect(before(finalized, includingOpen)).toBe(true);
    expect(before(includingOpen, breaches)).toBe(true);
    expect(before(breaches, median)).toBe(true);
  });

  // @spec RPT-COMPLY-005
  it('shows the SLA by stage chart and the breach reasons chart below the headline', async () => {
    await openCompliance({ role: 'administrator' });
    const median = tile('sla.median_duration');
    expect(median).not.toBeNull();
    for (const [key, name] of [
      ['sla_by_stage', 'SLA by stage'],
      ['breach_reasons', 'Breach reasons'],
    ]) {
      const el = chart(key);
      expect(el, key).not.toBeNull();
      expect(textOf(el), key).toContain(name);
      expect(before(median, el), `${key} below the headline`).toBe(true);
    }
  });
});

describe('filters', () => {
  // @spec RPT-COMPLY-006
  it('offers labelled Period, Program, Stage, Outcome and Live state controls and shows the resolved period in words on the attempt date basis', async () => {
    const app = await openCompliance({ role: 'qa_lead' });
    expect(app.complianceRequests()[0].body).toMatchObject({ preset: 'last_30_days' });
    for (const name of [/period/i, /program/i, /^stage/i, /^outcome/i, /live state/i]) expect(filterControl(name), String(name)).toBeInTheDocument();
    const text = textOf(main());
    expect(text).toContain('Sep 9 to Oct 8, 2026 (Eastern Time)');
    expect(text).toMatch(/by attempt date/i);
  });

  // @spec RPT-COMPLY-014
  it('keeps every filter control in one row and the resolved period on its own line beneath it', async () => {
    await openCompliance({ role: 'qa_lead' });
    const controls = [/period/i, /program/i, /^stage/i, /^outcome/i, /live state/i].map((name) => filterControl(name));
    const line = [...section('filters').querySelectorAll('p')].find((p) => p.textContent.includes('Sep 9 to Oct 8, 2026'));
    expect(line, 'the resolved period line').toBeTruthy();
    const row = line.previousElementSibling;
    expect(row, 'the filter row above the period line').toBeTruthy();
    for (const control of controls) expect(row.contains(control)).toBe(true);
    expect(row.contains(line)).toBe(false);
  });

  // @spec RPT-COMPLY-006
  it('reads every filter from the route query, sends it with the request and shows readable values, never keys', async () => {
    const app = await openCompliance({ role: 'administrator' });
    await act(async () => {
      window.location.hash = '#/sla/compliance?preset=custom&fromDate=2026-09-01&toDate=2026-09-30&programCodes=HAVEN&stageTypes=qa_lead_review&outcomes=noncompliant&liveStates=closed';
    });
    await settle(20);
    expect(app.complianceRequests().at(-1).body).toMatchObject({
      preset: 'custom',
      fromDate: '2026-09-01',
      toDate: '2026-09-30',
      programCodes: ['HAVEN'],
      stageTypes: ['qa_lead_review'],
      outcomes: ['noncompliant'],
      liveStates: ['closed'],
    });
    expect(textOf(filterControl(/^stage/i))).toContain(STAGE_LABELS.qa_lead_review);
    expect(textOf(filterControl(/^outcome/i))).toContain(OUTCOME_LABELS.noncompliant);
    expect(textOf(filterControl(/live state/i))).toContain(LIVE_STATE_LABELS.closed);
    expect(textOf(main())).not.toMatch(RAW_KEY);
  });

  // @spec RPT-COMPLY-007
  it('applies an outcome as the filter when its tile is clicked', async () => {
    const app = await openCompliance({ role: 'qa_lead' });
    const tiles = section('outcomes');
    expect(tiles, 'the outcome tiles').not.toBeNull();
    for (const outcome of OUTCOME_KEYS) {
      expect(within(tiles).getByRole('button', { name: new RegExp(`^${escapeRegExp(OUTCOME_LABELS[outcome])}`) }), outcome).toBeInTheDocument();
    }
    const sent = app.complianceRequests().length;
    await app.user.click(within(tiles).getByRole('button', { name: new RegExp(`^${OUTCOME_LABELS.noncompliant}`) }));
    await settle(20);
    expect(app.complianceRequests().length).toBeGreaterThan(sent);
    expect(app.complianceRequests().at(-1).body.outcomes).toEqual(['noncompliant']);
    expect(window.location.hash).toMatch(/[?&]outcomes=noncompliant(&|$)/);
    expect(textOf(filterControl(/^outcome/i))).toContain(OUTCOME_LABELS.noncompliant);
  });
});

describe('attempt table', () => {
  // @spec RPT-COMPLY-008
  it('sorts the attempt rows by deadline ascending, then by attempt ID', async () => {
    await openCompliance({ role: 'administrator' });
    const expected = [...SHUFFLED_ROWS].sort(byDeadlineThenId).map((row) => row.evaluationId);
    expect(expected.slice(0, 2), 'the fixture ties two deadlines').toEqual(['EV-1305', 'EV-1301']);
    const shown = tableRows().map((tr) => /EV-\d+/.exec(tr.textContent)[0]);
    expect(shown).toEqual(expected);
  });

  // @spec RPT-COMPLY-009
  it("shows each attempt's times in its calendar's time zone with an explicit zone label", async () => {
    await openCompliance({ role: 'administrator' });
    for (const row of SHUFFLED_ROWS) {
      const zone = row.attempt.calendarSnapshot.timezone;
      const text = textOf(rowFor(row.evaluationId));
      const deadline = localTime(row.attempt.deadlineIso, zone);
      expect(deadline, 'the formatter names the zone').toMatch(/[A-Z]{2,5}$/);
      expect(text, `${row.evaluationId} deadline in ${zone}`).toContain(deadline);
      if (zone !== PERIOD.timezone) {
        expect(text, `${row.evaluationId} not in the organization zone`).not.toContain(localTime(row.attempt.deadlineIso, PERIOD.timezone));
      }
    }
  });

  // @spec RPT-COMPLY-010
  it('names owners from the user directory by the user ID in the ownership history, never by the name snapshot', async () => {
    await openCompliance({ role: 'administrator' });
    expect(textOf(rowFor('EV-1301'))).toContain(DIRECTORY_USERS.qaLeadTwo.name);
    expect(textOf(rowFor('EV-1303'))).toContain(DIRECTORY_USERS.opsPersonnel.name);
    expect(textOf(rowFor('EV-1302'))).toContain(MORGAN.name);
    const text = textOf(main());
    for (const snapshot of SNAPSHOT_NAMES) expect(text, snapshot).not.toContain(snapshot);
  });
});

describe('attempt detail', () => {
  // @spec RPT-COMPLY-011
  it('shows every attempt field with ownership periods, breach documentation and reassignment history, readable times and a link to the evaluation', async () => {
    const app = await openCompliance({ role: 'administrator' });
    const attempt = BREACHED_REVIEW;
    const zone = attempt.calendarSnapshot.timezone;
    await app.user.click(within(rowFor('EV-1302')).getByRole('button', { name: new RegExp(escapeRegExp(attempt.id)) }));
    await settle(20);
    const dialog = within(document.body).getByRole('dialog');
    const text = textOf(dialog);

    expect(text).toContain(attempt.id);
    expect(dialog.querySelector('a[href="#/evaluations/EV-1302"]'), 'the link to the evaluation').not.toBeNull();
    expect(text).toContain(STAGE_LABELS.qa_lead_review);
    expect(text).toContain(OUTCOME_LABELS.noncompliant);

    // Instants of the attempt, of each ownership period and of the breach, in the attempt's zone.
    for (const [label, iso] of [
      ['started', attempt.startedAtIso],
      ['due soon', attempt.dueSoonAtIso],
      ['deadline and breached', attempt.deadlineIso],
      ['follow-up', attempt.followUpAtIso],
      ['reassigned', attempt.ownershipHistory[1].assignedAtIso],
      ['closed and documented', attempt.closedAtIso],
    ]) {
      expect(text, label).toContain(localTime(iso, zone));
    }

    // Ownership periods and the reassignment, by directory name.
    expect(text).toContain(RILEY.name);
    expect(text).toContain(MORGAN.name);
    expect(text).toContain(ADMIN.name);
    expect(text).toContain('Workload rebalanced after leave.');
    expect(text.indexOf(RILEY.name), 'ownership periods in order').toBeLessThan(text.indexOf(MORGAN.name));

    // Breach documentation.
    expect(text).toContain(attempt.breach.categoryLabelSnapshot);
    expect(text).toContain(attempt.breach.explanation);
    expect(text).toContain(attempt.breach.otherReason);

    // Start basis, closure kind and reason, documentation status and alert policy, by their labels.
    expect(text).toContain(SLA_START_BASIS_LABELS.transition);
    expect(text).toContain(`${SLA_CLOSURE_KIND_LABELS.completed}: ${SLA_CLOSURE_REASON_LABELS.returned_for_rework}`);
    expect(text).toContain(BREACH_DOCUMENTATION_STATUS_LABELS.documented);
    expect(text).toMatch(/Due Soon at 50% of the allowance left/);
    // The reassignment history: the entry that arrived after the deadline was close says so.
    expect(text).toContain('Already overdue at reassignment');

    // Readable throughout: no raw instants, keys or name snapshots.
    expect(text).not.toMatch(RAW_ISO);
    expect(text).not.toMatch(RAW_KEY);
    for (const snapshot of SNAPSHOT_NAMES) expect(text, snapshot).not.toContain(snapshot);
  });

  // @spec RPT-COMPLY-011
  it('reads "Not documented yet" for an open attempt past its deadline, with no closure fields', async () => {
    const app = await openCompliance({ role: 'administrator' });
    expect(ROWS.coaching.outcome).toBe('noncompliant');
    await app.user.click(within(rowFor('EV-1303')).getByRole('button', { name: new RegExp(escapeRegExp(OVERDUE_COACHING.id)) }));
    await settle(20);
    const text = textOf(within(document.body).getByRole('dialog'));
    expect(text).toContain('Not documented yet');
    expect(text).not.toMatch(/No breach/);
    expect(text).not.toContain(SLA_CLOSURE_KIND_LABELS.completed);
    expect(text).toContain(SLA_START_BASIS_LABELS.transition);
  });

  // @spec RPT-COMPLY-011
  it("shows a restore continuation's breach from its predecessor, the chain's first attempt and the continuation start basis", async () => {
    const predecessor = {
      ...slaAttempt({
        n: 7,
        stageType: 'qas_submission',
        startedAtIso: '2026-10-01T13:00:00.000Z',
        dueSoonAtIso: '2026-10-02T13:00:00.000Z',
        deadlineIso: '2026-10-02T17:00:00.000Z',
        followUpAtIso: '2026-10-05T17:00:00.000Z',
        ownershipHistory: [entry(71, DIRECTORY_USERS.qas, { assignedAtIso: '2026-10-01T13:00:00.000Z', releasedAtIso: '2026-10-03T14:00:00.000Z', snapshot: 'Old Snapshot Seven' })],
        closedAtIso: '2026-10-03T14:00:00.000Z',
        outcome: 'noncompliant',
        closureReason: 'draft_deleted',
        closedByUserId: DIRECTORY_USERS.qas.id,
        breach: {
          breachCategoryId: ulidId('BRC', 8),
          categoryLabelSnapshot: 'Missing information',
          explanation: 'The call recording was not attached yet.',
          otherReason: null,
          documentedByUserId: DIRECTORY_USERS.qas.id,
          documentedAtIso: '2026-10-03T14:00:00.000Z',
        },
      }),
      closureKind: 'withdrawn',
    };
    const continuation = {
      ...slaAttempt({
        n: 8,
        stageType: 'qas_submission',
        startedAtIso: predecessor.startedAtIso,
        dueSoonAtIso: predecessor.dueSoonAtIso,
        deadlineIso: predecessor.deadlineIso,
        followUpAtIso: predecessor.followUpAtIso,
        ownershipHistory: [entry(81, DIRECTORY_USERS.qas, { assignedAtIso: '2026-10-04T14:00:00.000Z', releasedAtIso: '2026-10-05T15:00:00.000Z', snapshot: 'Old Snapshot Eight' })],
        closedAtIso: '2026-10-05T15:00:00.000Z',
        outcome: 'noncompliant',
        closureReason: 'submitted',
        closedByUserId: DIRECTORY_USERS.qas.id,
      }),
      startBasis: 'restore_continuation',
      breachDocumentationStatus: 'documented_on_predecessor',
      continuesAttemptId: predecessor.id,
      chainRootAttemptId: predecessor.id,
    };
    const row = { attemptId: continuation.id, evaluationId: 'EV-1306', outcome: 'noncompliant', liveState: 'closed', breach: effectiveBreach(continuation, [predecessor, continuation]), attempt: continuation };
    expect(row.breach?.categoryLabelSnapshot).toBe('Missing information');
    const app = await openCompliance({ role: 'administrator', data: (body) => ({ ...complianceData('administrator', body), rows: [...SHUFFLED_ROWS, row] }) });
    await app.user.click(within(rowFor('EV-1306')).getByRole('button', { name: new RegExp(escapeRegExp(continuation.id)) }));
    await settle(20);
    const text = textOf(within(document.body).getByRole('dialog'));
    expect(text).toContain(BREACH_DOCUMENTATION_STATUS_LABELS.documented_on_predecessor);
    expect(text).toContain('Missing information');
    expect(text).toContain('The call recording was not attached yet.');
    expect(text).toContain(SLA_START_BASIS_LABELS.restore_continuation);
    expect(text).toContain(predecessor.id);
    expect(text).toContain(`${SLA_CLOSURE_KIND_LABELS.completed}: ${SLA_CLOSURE_REASON_LABELS.submitted}`);
  });
});

describe('the density control', () => {
  // @spec UI-WORK-TABLE-045
  it('holds one density control, in the page header actions', async () => {
    await openCompliance({ role: 'program_director' });
    const controls = within(main()).queryAllByRole('radiogroup', { name: 'Density' });
    expect(controls).toHaveLength(1);
    expect(main().querySelector('[data-slot="page-header-actions"]').contains(controls[0])).toBe(true);
  });
});
