// App-level tests for the SLA compliance attempt detail on reassigned
// attempts, src/insights/SlaCompliancePage.jsx (AttemptSheet and
// BreachDetail) at #/sla/compliance (build slice 7, sub-slice 7c, area C3).
// They add the field assertions the slice-3 closure found missing from
// tests/unit/insights/SlaCompliancePage.test.jsx: the attempt number, the
// program, the allowance, the severity at start, the calendar revision, the
// SLA configuration revision, "Closed ... by", "Documented ... by", and each
// ownership period with its own reassignment reason, reassigning user and
// already-due-soon or already-overdue flag.
//
// Staged under tests/_pending/slice7/unit/insights/; the 7c pre-flight moves
// it to tests/unit/insights/ (decision G173), so the imports below are
// relative to that final place.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (SLA Compliance Reporting, Attempt detail: "every attempt field SLA
// defines, including ownership periods, breach documentation and
// reassignment history, readable times, and a link to the evaluation";
// Decisions row "Attempt detail history": the reassignment history is the
// ownership entries with their flags), docs/intent/sla/sla-design.md (SLA
// Attempt Model: the stored attempt fields; Owner model: the ownership entry
// `{ id, ownerKind, ownerUserId, ownerRole, ownerNameSnapshot, assignedAtIso,
// releasedAtIso, reason, assignedByUserId, alreadyDueSoonAtAssignment,
// alreadyOverdueAtAssignment }`, `ownerNameSnapshot` display only), the
// design-system labels (`poolLabel`: "QA Lead pool", UI-DS-LABEL-029) and
// decisions G156 and G175 of docs/research/slice7/decisions-7.md (the
// slice-7 flows reassign QA Lead stages from the QA Lead pool to a named QA
// Lead).
//
// DOM contract (as in SlaCompliancePage.test.jsx): each table row's attempt
// ID is a button that opens the attempt detail as a dialog (UI-DS Sheet);
// inside it, each attempt field is a term and description pair (`dt` then
// `dd`), and the ownership periods are the list items under the heading
// "Ownership", oldest first.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import '../helpers/primitives-part1.jsx';
import { act, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { attemptLiveState, effectiveBreach, slaAttemptOutcome } from '../../../src/domain/sla.js';
import { formatBusinessDuration, formatDateTime } from '../../../src/ui/format.js';
import { CLASSIFICATION_LABELS, OUTCOME_LABELS, poolLabel, STAGE_LABELS } from '../../../src/ui/labels.js';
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
const PERIOD = Object.freeze({ preset: 'last_30_days', fromDate: '2026-09-09', toDate: '2026-10-08', timezone: 'America/New_York' });
const ADMIN_USER = authMeFor('administrator').data.user;
const ADMIN = Object.freeze({ id: ADMIN_USER.id, name: ADMIN_USER.name, role: 'administrator', status: 'active', programCodes: [] });

/** Two QA Leads only this file uses, with names no other directory entry contains. */
const RILEY = Object.freeze({ id: ulidId('USR', 82), name: 'Riley Reassigned', role: 'qa_lead', status: 'active', programCodes: ['HAVEN'] });
const MORGAN = Object.freeze({ id: ulidId('USR', 81), name: 'Morgan Reassigned', role: 'qa_lead', status: 'active', programCodes: ['HAVEN'] });
const DIRECTORY = Object.freeze([...Object.values(DIRECTORY_USERS), RILEY, MORGAN, ADMIN]);

/** A calendar and configuration revision no other number on the sheet equals. */
const CALENDAR = Object.freeze({ ...CALENDARS.CT, revision: 7 });
const CONFIG_REVISION = 12;

const FIRST_REASON = 'Pool backlog: moved to a named reviewer for the week.';
const SECOND_REASON = 'Reviewer on leave from Tuesday; handed over to cover.';
const SNAPSHOTS = Object.freeze(['Old Snapshot Riley', 'Old Snapshot Morgan']);

/** A lower_snake_case key such as qa_lead or returned_for_rework. */
const RAW_KEY = /\b[a-z]+(?:_[a-z]+)+\b/;
/** An ISO instant written out as text. */
const RAW_ISO = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

beforeAll(async () => {
  installResizeObserverStub();
  // The first App import transforms the whole module graph once.
  await import('../../../src/app/App.jsx');
}, 60000);

// ---------------------------------------------------------------------------
// Attempt fixtures (SLA's stored attempt shape)

function poolEntry(n, { assignedAtIso, releasedAtIso = null }) {
  return {
    id: ulidId('OWN', n),
    ownerKind: 'role_pool',
    ownerUserId: null,
    ownerRole: 'qa_lead',
    // The raw key the server stores for a pool; display only, never shown.
    ownerNameSnapshot: 'qa_lead',
    assignedAtIso,
    releasedAtIso,
    reason: null,
    assignedByUserId: null,
    alreadyDueSoonAtAssignment: false,
    alreadyOverdueAtAssignment: false,
  };
}

function reassignedEntry(n, user, { assignedAtIso, releasedAtIso = null, reason, dueSoon = false, overdue = false, snapshot }) {
  return {
    id: ulidId('OWN', n),
    ownerKind: 'user',
    ownerUserId: user.id,
    ownerRole: user.role,
    ownerNameSnapshot: snapshot,
    assignedAtIso,
    releasedAtIso,
    reason,
    assignedByUserId: ADMIN.id,
    alreadyDueSoonAtAssignment: dueSoon || overdue,
    alreadyOverdueAtAssignment: overdue,
  };
}

/**
 * Closed noncompliant QA Lead Review, attempt 2, Central time, reassigned
 * twice: QA Lead pool, then Riley (already due soon), then Morgan (already
 * overdue), who closed it and documented the breach. Every instant falls on a
 * distinct local minute.
 */
const REASSIGNED_TWICE = {
  id: ulidId('ATT', 91),
  programCode: 'HAVEN',
  stageType: 'qa_lead_review',
  attemptNumber: 2,
  startedAtIso: '2026-10-05T14:10:00.000Z',
  startBasis: 'transition',
  allowanceBusinessHours: 9,
  effectiveSeveritySnapshot: 'high',
  deadlineIso: '2026-10-05T21:40:00.000Z',
  dueSoonAtIso: '2026-10-05T19:20:00.000Z',
  followUpAtIso: '2026-10-06T21:50:00.000Z',
  calendarSnapshot: CALENDAR,
  slaConfigRevisionSnapshot: CONFIG_REVISION,
  alertPolicySnapshot: { dueSoonRemainingFraction: 0.5, followUpAfterOverdueBusinessHours: 8 },
  ownershipHistory: [
    poolEntry(911, { assignedAtIso: '2026-10-05T14:10:00.000Z', releasedAtIso: '2026-10-05T19:35:00.000Z' }),
    reassignedEntry(912, RILEY, { assignedAtIso: '2026-10-05T19:35:00.000Z', releasedAtIso: '2026-10-06T14:25:00.000Z', reason: FIRST_REASON, dueSoon: true, snapshot: SNAPSHOTS[0] }),
    reassignedEntry(913, MORGAN, { assignedAtIso: '2026-10-06T14:25:00.000Z', releasedAtIso: '2026-10-06T16:35:00.000Z', reason: SECOND_REASON, overdue: true, snapshot: SNAPSHOTS[1] }),
  ],
  closedAtIso: '2026-10-06T16:35:00.000Z',
  closureKind: 'completed',
  closureReason: 'returned_for_rework',
  closedByUserId: MORGAN.id,
  outcome: 'noncompliant',
  breachedAtIso: '2026-10-05T21:40:00.000Z',
  breach: {
    breachCategoryId: ulidId('BRC', 9),
    categoryLabelSnapshot: 'Staffing gap',
    explanation: 'The pool had one reviewer that afternoon.',
    otherReason: null,
    documentedByUserId: MORGAN.id,
    documentedAtIso: '2026-10-06T16:35:00.000Z',
  },
  breachDocumentationStatus: 'documented',
  continuesAttemptId: null,
  chainRootAttemptId: ulidId('ATT', 91),
};

/**
 * Open QA Lead Review, Eastern time, moved from the QA Lead pool to Riley
 * before its Due Soon instant (the slice-7 browser flow's shape, G175).
 */
const OPEN_REASSIGNED = {
  id: ulidId('ATT', 92),
  programCode: 'HAVEN',
  stageType: 'qa_lead_review',
  attemptNumber: 1,
  startedAtIso: '2026-10-08T13:05:00.000Z',
  startBasis: 'transition',
  allowanceBusinessHours: 9,
  effectiveSeveritySnapshot: 'meets_standard',
  deadlineIso: '2026-10-09T13:05:00.000Z',
  dueSoonAtIso: '2026-10-08T17:35:00.000Z',
  followUpAtIso: '2026-10-12T13:05:00.000Z',
  calendarSnapshot: CALENDARS.ET,
  slaConfigRevisionSnapshot: CONFIG_REVISION,
  alertPolicySnapshot: { dueSoonRemainingFraction: 0.5, followUpAfterOverdueBusinessHours: 8 },
  ownershipHistory: [
    poolEntry(921, { assignedAtIso: '2026-10-08T13:05:00.000Z', releasedAtIso: '2026-10-08T15:20:00.000Z' }),
    reassignedEntry(922, RILEY, { assignedAtIso: '2026-10-08T15:20:00.000Z', reason: FIRST_REASON, snapshot: SNAPSHOTS[0] }),
  ],
  closedAtIso: null,
  closureKind: null,
  closureReason: null,
  closedByUserId: null,
  outcome: null,
  breachedAtIso: null,
  breach: null,
  breachDocumentationStatus: null,
  continuesAttemptId: null,
  chainRootAttemptId: ulidId('ATT', 92),
};

function rowOf(evaluationId, attempt) {
  return {
    attemptId: attempt.id,
    evaluationId,
    outcome: slaAttemptOutcome(attempt, START_ISO),
    liveState: attemptLiveState(attempt, START_ISO),
    breach: effectiveBreach(attempt, [attempt]) ?? null,
    attempt,
  };
}

const ROWS = Object.freeze([rowOf('EV-1701', REASSIGNED_TWICE), rowOf('EV-1702', OPEN_REASSIGNED)]);

function complianceData() {
  return {
    asOfIso: START_ISO,
    period: { ...PERIOD },
    stageTypes: Object.keys(STAGE_LABELS),
    headline: [],
    outcomes: [],
    charts: {},
    rows: [...ROWS],
  };
}

// ---------------------------------------------------------------------------
// The App at #/sla/compliance (the harness of SlaCompliancePage.test.jsx)

let current = null;

async function openCompliance({ role }) {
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
  fake.on('POST', COMPLIANCE_PATH, () => {
    const data = complianceData();
    return reply(200, { data, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null, total: data.rows.length, nextCursor: null } });
  });
  scriptLiveRoutes(fake);
  const live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  current = { live };
  const view = await renderApp({ fake, hash: '#/sla/compliance' });
  await settle(40);

  const source = live.sources.live().find((s) => eventSourceTarget(s).path === '/api/events') ?? null;
  if (source) {
    await act(async () => {
      source.open();
      source.emit('heartbeat', heartbeatEvent(new Date().toISOString()));
    });
    await settle(20);
  }

  // Testing Library's async wrapper advances setTimeout(0) through a `jest`
  // global; under Vitest fake timers it is given vi's clock (removed by
  // vi.unstubAllGlobals in resetAppGlobals).
  vi.stubGlobal('jest', { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) });
  return { view, user: userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) }) };
}

afterEach(() => {
  current?.live.restore();
  current = null;
  resetAppGlobals();
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// Reading the sheet

const main = () => document.getElementById('main-content');
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function tableRowFor(evaluationId) {
  const found = [...(main()?.querySelectorAll('tbody tr') ?? [])].filter((tr) => (tr.textContent ?? '').includes(evaluationId));
  expect(found, `the row of ${evaluationId}`).toHaveLength(1);
  return found[0];
}

/** Opens the attempt detail of a row and returns the dialog. */
async function openDetail(app, evaluationId, attemptId) {
  await app.user.click(within(tableRowFor(evaluationId)).getByRole('button', { name: new RegExp(escapeRegExp(attemptId)) }));
  await settle(20);
  return within(document.body).getByRole('dialog');
}

/** The description text of the first term matching `term`. */
function described(dialog, term) {
  const dt = [...dialog.querySelectorAll('dt')].find((el) => term.test(textOf(el)));
  expect(dt, `the field ${term}`).toBeTruthy();
  expect(dt.nextElementSibling?.tagName, `${term} is followed by its description`).toBe('DD');
  return textOf(dt.nextElementSibling);
}

/** The ownership periods: the list items under the heading "Ownership", in order. */
function ownershipPeriods(dialog) {
  const heading = [...dialog.querySelectorAll('h2, h3, h4')].find((h) => /^ownership/i.test(textOf(h)));
  expect(heading, 'the Ownership heading').toBeTruthy();
  const container = heading.closest('section') ?? heading.parentElement;
  return [...container.querySelectorAll('li')];
}

/** "9:10 AM CDT": an instant's local time with its zone label, in `timeZone`. */
const localTime = (iso, timeZone) => formatDateTime(iso, { timeZone, variant: 'time' });

// ---------------------------------------------------------------------------

describe('attempt detail of a reassigned attempt', () => {
  // @spec RPT-COMPLY-011, UI-DS-FMT-035
  it('shows the attempt number, program, allowance, severity at start, calendar revision and SLA configuration revision', async () => {
    const app = await openCompliance({ role: 'qa_lead' });
    const dialog = await openDetail(app, 'EV-1701', REASSIGNED_TWICE.id);
    const text = textOf(dialog);

    // The attempt number: "attempt 2" beside the stage, or a field of its own reading 2.
    const descriptions = [...dialog.querySelectorAll('dd')].map((dd) => textOf(dd));
    expect(descriptions.some((dd) => /\battempt\s*2\b/i.test(dd) || dd === '2'), 'the attempt number').toBe(true);
    expect(text).toContain(STAGE_LABELS.qa_lead_review);
    expect(described(dialog, /^program\b/i)).toMatch(/haven/i);
    expect(described(dialog, /allowance/i)).toContain(formatBusinessDuration(REASSIGNED_TWICE.allowanceBusinessHours * 60, { suffix: true }));
    expect(described(dialog, /severity/i)).toContain(CLASSIFICATION_LABELS.high);
    const calendar = described(dialog, /^calendar\b/i);
    expect(calendar).toMatch(/revision/i);
    expect(calendar).toMatch(/\b7\b/);
    // UI-DS-FMT-035: the frozen zone by its name with its ID.
    expect(calendar).toContain('Central Time (America/Chicago)');
    expect(described(dialog, /sla configuration/i)).toMatch(/\b12\b/);
    expect(dialog.querySelector('a[href="#/evaluations/EV-1701"]'), 'the link to the evaluation').not.toBeNull();
  });

  // @spec RPT-COMPLY-011
  it('reads "Closed {time} by {closer}" and "Documented {time} by {documenter}" in the attempt zone, by directory name', async () => {
    const app = await openCompliance({ role: 'program_director' });
    const dialog = await openDetail(app, 'EV-1701', REASSIGNED_TWICE.id);
    const zone = CALENDAR.timezone;

    const closed = described(dialog, /^closed\b/i);
    expect(closed).toContain(localTime(REASSIGNED_TWICE.closedAtIso, zone));
    expect(closed).toMatch(new RegExp(`\\bby ${escapeRegExp(MORGAN.name)}`));

    const documented = described(dialog, /^documented\b/i);
    expect(documented).toContain(localTime(REASSIGNED_TWICE.breach.documentedAtIso, zone));
    expect(documented).toMatch(new RegExp(`\\bby ${escapeRegExp(MORGAN.name)}`));

    const text = textOf(dialog);
    expect(text).toContain(REASSIGNED_TWICE.breach.categoryLabelSnapshot);
    expect(text).toContain(OUTCOME_LABELS.noncompliant);
  });

  // @spec RPT-COMPLY-011
  it('lists each ownership period in order with its owner, times, reassigning user, its own reason and its flag', async () => {
    const app = await openCompliance({ role: 'administrator' });
    const dialog = await openDetail(app, 'EV-1701', REASSIGNED_TWICE.id);
    const zone = CALENDAR.timezone;
    const [entryPool, entryRiley, entryMorgan] = REASSIGNED_TWICE.ownershipHistory;

    const periods = ownershipPeriods(dialog).map((li) => textOf(li));
    expect(periods).toHaveLength(3);
    const [pool, riley, morgan] = periods;

    // The QA Lead pool by its label, from the start until the first reassignment; no reassignment fields.
    expect(pool).toContain(poolLabel('qa_lead'));
    expect(pool).toContain(localTime(entryPool.assignedAtIso, zone));
    expect(pool).toContain(localTime(entryPool.releasedAtIso, zone));
    expect(pool).not.toMatch(/reassigned by/i);
    expect(pool).not.toContain(FIRST_REASON);
    expect(pool).not.toMatch(/already/i);

    // Riley: reassigned by the Administrator, the first reason, already due soon.
    expect(riley).toContain(RILEY.name);
    expect(riley).toContain(localTime(entryRiley.assignedAtIso, zone));
    expect(riley).toContain(localTime(entryRiley.releasedAtIso, zone));
    expect(riley).toMatch(new RegExp(`reassigned by ${escapeRegExp(ADMIN.name)}`, 'i'));
    expect(riley).toContain(FIRST_REASON);
    expect(riley).not.toContain(SECOND_REASON);
    expect(riley).toContain('Already due soon at reassignment');
    expect(riley).not.toContain('Already overdue at reassignment');

    // Morgan: reassigned by the Administrator, the second reason, already overdue.
    expect(morgan).toContain(MORGAN.name);
    expect(morgan).toContain(localTime(entryMorgan.assignedAtIso, zone));
    expect(morgan).toContain(localTime(entryMorgan.releasedAtIso, zone));
    expect(morgan).toMatch(new RegExp(`reassigned by ${escapeRegExp(ADMIN.name)}`, 'i'));
    expect(morgan).toContain(SECOND_REASON);
    expect(morgan).not.toContain(FIRST_REASON);
    expect(morgan).toContain('Already overdue at reassignment');

    // Readable throughout: no raw instants, keys (the pool's stored `qa_lead`) or name snapshots.
    const text = textOf(dialog);
    expect(text).not.toMatch(RAW_ISO);
    expect(text).not.toMatch(RAW_KEY);
    for (const snapshot of SNAPSHOTS) expect(text, snapshot).not.toContain(snapshot);
  });

  // @spec RPT-COMPLY-011
  it('shows an open attempt moved from the QA Lead pool to a named QA Lead as two periods, the second the current owner', async () => {
    const app = await openCompliance({ role: 'qa_lead' });
    const dialog = await openDetail(app, 'EV-1702', OPEN_REASSIGNED.id);
    const zone = OPEN_REASSIGNED.calendarSnapshot.timezone;
    const [entryPool, entryRiley] = OPEN_REASSIGNED.ownershipHistory;

    const periods = ownershipPeriods(dialog).map((li) => textOf(li));
    expect(periods).toHaveLength(2);
    expect(periods[0]).toContain(poolLabel('qa_lead'));
    expect(periods[0]).toContain(localTime(entryPool.releasedAtIso, zone));
    expect(periods[0]).not.toMatch(/current owner/i);
    expect(periods[1]).toContain(RILEY.name);
    expect(periods[1]).toContain(localTime(entryRiley.assignedAtIso, zone));
    expect(periods[1]).toMatch(/current owner/i);
    expect(periods[1]).toMatch(new RegExp(`reassigned by ${escapeRegExp(ADMIN.name)}`, 'i'));
    expect(periods[1]).toContain(FIRST_REASON);
    expect(periods[1]).not.toMatch(/already (due soon|overdue) at reassignment/i);

    // Open: no closure or documentation by anyone yet.
    expect([...dialog.querySelectorAll('dt')].some((dt) => /^closed\b/i.test(textOf(dt)))).toBe(false);
    expect([...dialog.querySelectorAll('dt')].some((dt) => /^documented\b/i.test(textOf(dt)))).toBe(false);
    expect(textOf(dialog)).not.toMatch(RAW_KEY);
  });
});

describe('attempt identifiers on the SLA compliance view', () => {
  // @spec RPT-COMPLY-016
  it('titles the attempt detail "{evaluation ID}, {stage label}, attempt {n}" and shows the attempt ID as a detail row', async () => {
    const app = await openCompliance({ role: 'qa_lead' });
    const dialog = await openDetail(app, 'EV-1701', REASSIGNED_TWICE.id);
    const title = `EV-1701, ${STAGE_LABELS.qa_lead_review}, attempt ${REASSIGNED_TWICE.attemptNumber}`;
    expect(within(document.body).getByRole('dialog', { name: title })).toBe(dialog);
    expect(described(dialog, /^attempt id\b/i)).toBe(REASSIGNED_TWICE.id);
  });

  // @spec RPT-COMPLY-016
  it('leads the attempts table with Evaluation and puts the detail opener, "Details", in the last column', async () => {
    await openCompliance({ role: 'qa_lead' });
    const table = main().querySelector('table');
    const headers = [...table.querySelectorAll('thead th')].map((th) => textOf(th));
    expect(headers[0]).toBe('Evaluation');
    expect(headers.at(-1)).toBe('Attempt');
    const row = tableRowFor('EV-1701');
    const opener = within(row).getByRole('button', { name: new RegExp(escapeRegExp(REASSIGNED_TWICE.id)) });
    expect(textOf(opener)).toBe('Details');
    expect(opener.closest('td')).toBe(row.querySelector('td:last-child'));
    expect(textOf(row.querySelector('td:first-child'))).toContain('EV-1701');
  });
});

// Showcase WCAG review A10 and walkthrough S7 (SC 1.4.10): below 768 px the attempts are cards, so
// the table no longer sets the page's width at 320 or 390 px.
describe('attempts on a phone', () => {
  // @spec RPT-COMPLY-017
  it('shows each attempt as a card holding the table columns and its Details opener below 768 px', async () => {
    const { setViewportWidth } = await import('../helpers/shell.jsx');
    setViewportWidth(390);
    try {
      await openCompliance({ role: 'qa_lead' });
      const list = main().querySelector('ul[aria-label="SLA attempts"]');
      expect(list, 'the attempts card list').not.toBeNull();
      expect([...main().querySelectorAll('table')].some((t) => t.getAttribute('aria-label') === 'SLA attempts')).toBe(false);
      const card = [...list.querySelectorAll(':scope > li')].find((li) => textOf(li).includes('EV-1701'));
      expect(card, 'the EV-1701 card').toBeDefined();
      for (const term of ['Evaluation', 'Stage', 'Outcome', 'Live state', 'Owner', 'Deadline']) {
        expect([...card.querySelectorAll('dt')].map((dt) => textOf(dt)), term).toContain(term);
      }
      expect(within(card).getByRole('button', { name: new RegExp(escapeRegExp(REASSIGNED_TWICE.id)) })).toBeTruthy();
    } finally {
      setViewportWidth(1280);
    }
  });
});
