// App-level tests for the SLA configuration request detail page, the
// approval view (build slice 9, area A5; decisions G204 and G205 in
// docs/research/slice9/decisions-9.md): src/governance/SlaConfigurationRequestPage.jsx
// registered for #/governance/sla-configuration-requests/:id (route
// governance.slaConfigurationRequest). Covered here, for every
// `governance.read` role (Administrator, Program Director, QA Lead and
// Operational Lead):
//   - SLA-GOV-047: the DiffCard built by governanceDiffRows(item)
//     (src/governance/diffRows.js, area A1) shows each changed field with
//     its prior and proposed values, and only the changed fields outside
//     the "unchanged" disclosure;
//   - SLA-GOV-048: the request rationale (every line) and the requester's
//     name, with the requested time in the program's current zone (G205);
//   - SLA-GOV-049: the activation time in the item's stored `timezone` with
//     its zone named (G205: the zone the wall-clock value was entered in,
//     not the program's current zone when the two differ), or "On approval"
//     when the request has no activation time;
//   - SLA-GOV-050: the sentence that open attempts keep their frozen
//     calendar;
//   - G204: the page header (one h1 "SLA configuration request", the SCR ID
//     in monospace with Copy, the status pill) and, while the request is
//     `pending_approval`, the example deadlines table from POST
//     /api/sla-configuration-requests/queries/preview, which is not sent for
//     a decided request.
//
// The decision dialogs, the offer of actions and the result handling are in
// tests/unit/governance/governance-decisions.test.jsx (same area).
//
// Staged under tests/_pending/slice9/unit/governance/; the slice-9 pre-flight
// moves it to tests/unit/governance/, so the relative imports below are
// written for that final place.
//
// Expected behavior comes from docs/intent/sla/sla-design.md (SLA
// Configuration Governance: the request record, the approval view bullet,
// Preview), the design-system design (DiffCard; the display timezone rule;
// DateTime renders each instant as a `time` element whose `datetime` is the
// stored instant and whose text names the zone) and decisions G204, G205 and
// G207 (GOVERNANCE_STATUS_LABELS).
//
// Fixtures: the plan names the area A4 fixtures
// (tests/helpers/ui/governance-fixtures.js: openGovernancePage,
// requestRecord, PROGRAM_ZONE, ITEM_ZONE). They did not exist when this file
// was written, so the request record and the App harness are built here on
// the shared fake API, as tests/helpers/ui/recurrence-case-fixtures.js does
// for cases; the pre-flight may switch to the A4 fixtures once they exist.
//
// Wording: SLA-GOV-050's sentence is matched on "open attempts keep their
// frozen calendar" (the design's words); the pre-flight G204 SLA-SCREEN
// spec fixes the full sentence. Not asserted, because no design fixes it:
// the text of the zone label beyond the zone abbreviation DateTime prints,
// the formatting of a changed value (the expected cell text is the rendered
// text of governanceDiffRows' own before and after nodes), the columns of
// the example deadlines table.
//
// Specs of the approval view: SLA-SCREEN-020 (header), 023 (example deadlines
// while pending), 024 (the frozen-calendar sentence); UI-DS-TZ-011 (the
// activation in the item's stored zone, G205). UI-DS-PAGE-001, UI-DS-STYLE-003 and
// UI-DS-TZ-004 are cited without a marker change.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is
// fictional.

import { act, fireEvent, within } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { governanceDiffRows } from '../../../src/governance/diffRows.js';
import { formatDateTime } from '../../../src/ui/format.js';
import { GOVERNANCE_STATUS_LABELS, label } from '../../../src/ui/labels.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { createFakeApi, reply, STORE_EPOCH, useBootClock } from '../../helpers/server/boot-fake-api.js';
import { PROGRAM_CALENDAR } from '../../helpers/server/sla-close-fixtures.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow, settle } from '../../helpers/server/signin-app-harness.js';
import { DIRECTORY, MY_WORK_PATH, PEOPLE, squash } from '../../helpers/ui/evaluation-projections.js';
import { createFakeEventSources, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import { authMeFor, bootstrapWithDirectory, ulidId } from '../../helpers/ui/work-item-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

// ---------------------------------------------------------------------------
// The request

const REQUEST_ID = ulidId('SCR', 901);
const REQUEST_PATH = `/api/sla-configuration-requests/${REQUEST_ID}`;
const PREVIEW_PATH = '/api/sla-configuration-requests/queries/preview';
const PAGE_HASH = `#/governance/sla-configuration-requests/${REQUEST_ID}`;

/** HAVEN's calendar zone in the bootstrap now (the program's current zone). */
const PROGRAM_ZONE = 'America/Los_Angeles';
/** The zone the request's activation was entered in, before a later timezone change of the program. */
const ITEM_ZONE = 'America/Chicago';

/** Wednesday 2026-10-07, 10:30 in Los Angeles (PDT), 12:30 in Chicago (CDT). */
const REQUESTED_AT = '2026-10-07T17:30:00.000Z';
/** Tuesday 2026-10-20 09:00 in Chicago (CDT, UTC-5), 07:00 in Los Angeles. */
const ACTIVATION_LOCAL = '2026-10-20T09:00';
const ACTIVATION_AT = '2026-10-20T14:00:00.000Z';

const REASON_LINES = Object.freeze(['Close at five to match the new staffing rota.', 'Add the pilot review day as a holiday.']);
const REQUEST_REASON = REASON_LINES.join('\n');

const PRIOR_VALUE = Object.freeze({
  timezone: ITEM_ZONE,
  businessStartLocal: '09:00',
  businessEndLocal: '18:00',
  workingDays: ['mon', 'tue', 'wed', 'thu', 'fri'],
  holidays: [{ holidayDate: '2026-11-26', label: 'Test Harvest Day' }],
  holidaysCoveredThroughDate: '2027-12-31',
});

const PROPOSED_VALUE = Object.freeze({
  ...PRIOR_VALUE,
  businessEndLocal: '17:00',
  holidays: [
    { holidayDate: '2026-11-26', label: 'Test Harvest Day' },
    { holidayDate: '2026-12-04', label: 'Test Pilot Review Day' },
  ],
});

const CHANGED_FIELDS = Object.freeze(
  ['businessEndLocal', 'holidays'].map((field) => Object.freeze({ field, from: PRIOR_VALUE[field], to: PROPOSED_VALUE[field] })),
);

/**
 * A GET /api/sla-configuration-requests/:id `data` body: a Program
 * Director's pending calendar request with a timed activation, plus the
 * reader's `allowedActions` (none by default).
 */
function requestRecord({ status = 'pending_approval', allowedActions = [], ...overrides } = {}) {
  return {
    id: REQUEST_ID,
    version: 2,
    createdAtIso: REQUESTED_AT,
    createdByUserId: PEOPLE.program_director.id,
    updatedAtIso: REQUESTED_AT,
    updatedByUserId: PEOPLE.program_director.id,
    programCode: 'HAVEN',
    subject: 'calendar',
    direct: false,
    baseRevision: 1,
    priorValue: structuredClone(PRIOR_VALUE),
    proposedValue: structuredClone(PROPOSED_VALUE),
    changedFields: structuredClone(CHANGED_FIELDS),
    requestReason: REQUEST_REASON,
    requestedByUserId: PEOPLE.program_director.id,
    requestedAtIso: REQUESTED_AT,
    activationLocal: ACTIVATION_LOCAL,
    timezone: ITEM_ZONE,
    activationAtIso: ACTIVATION_AT,
    decision: null,
    status,
    activatedAtIso: null,
    effectiveFromIso: null,
    activationError: null,
    ...overrides,
    allowedActions: [...allowedActions],
  };
}

/** The preview's example deadlines: one row per allowance in the design's order. */
const STAGE_ROWS = Object.freeze([
  ['qas_submission', null],
  ['qas_rework', null],
  ['qa_lead_review', 'critical'],
  ['qa_lead_review', 'high'],
  ['qa_lead_review', 'medium'],
  ['qa_lead_review', 'meets_standard'],
  ['ops_coaching', null],
  ['qa_lead_verification', null],
]);

const EXAMPLE_DEADLINES = Object.freeze(
  STAGE_ROWS.map(([stageType, severity], n) =>
    Object.freeze({
      stageType,
      severity,
      startedAtIso: ACTIVATION_AT,
      currentDeadlineIso: new Date(Date.parse('2026-10-21T15:00:00.000Z') + n * 3_600_000).toISOString(),
      proposedDeadlineIso: new Date(Date.parse('2026-10-21T16:00:00.000Z') + n * 3_600_000).toISOString(),
    }),
  ),
);

// ---------------------------------------------------------------------------
// The App at #/governance/sla-configuration-requests/{id}

let live = null;

/**
 * Render the App signed in as `role` at the request page, under fake timers
 * at the boot clock. The read answers `record`; the preview query answers
 * EXAMPLE_DEADLINES. HAVEN's calendar in the bootstrap is in PROGRAM_ZONE.
 */
async function openRequestPage({ role, record }) {
  useBootClock();
  const authMe = authMeFor(role);
  const meta = { storeEpoch: STORE_EPOCH, storeRev: 42 };
  const bootstrap = bootstrapWithDirectory(authMe, DIRECTORY);
  bootstrap.data.programCalendars = [{ ...PROGRAM_CALENDAR, timezone: PROGRAM_ZONE }];
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrap) });
  const emptyList = () => reply(200, { data: [], meta: { ...meta, nextCursor: null } });

  fake.on('GET', REQUEST_PATH, () => reply(200, { data: record, meta }));
  fake.on('POST', PREVIEW_PATH, () => reply(200, { data: { changedFields: structuredClone(CHANGED_FIELDS), exampleDeadlines: structuredClone(EXAMPLE_DEADLINES) }, meta }));
  fake.on('GET', '/api/notifications', emptyList);
  fake.on('GET', '/api/users', emptyList);
  fake.on('POST', MY_WORK_PATH, () => reply(200, { data: { items: [] }, meta: { ...meta, nextChangeAtIso: null } }));
  fake.on(
    'POST',
    '/api/notifications/queries/summary',
    () => reply(200, { data: { recipientUserId: authMe.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta }),
  );
  scriptLiveRoutes(fake);

  live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  await renderApp({ fake, hash: PAGE_HASH });
  await settle(40);
  return { fake };
}

function closeRequestPage() {
  live?.restore();
  live = null;
  resetAppGlobals();
  vi.useRealTimers();
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeRequestPage();
});

// ---------------------------------------------------------------------------
// Projections

const READ_ROLES = ['administrator', 'program_director', 'qa_lead', 'ops_lead'];

function main() {
  return document.getElementById('main-content');
}

function mainText() {
  return squash(main()?.textContent);
}

/** The rendered text of a DiffCard cell value (a string or a React node). */
function nodeText(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string' || typeof value === 'number') return squash(String(value));
  const holder = document.createElement('div');
  holder.innerHTML = renderToStaticMarkup(value);
  return squash(holder.textContent);
}

/** The body rows of the DiffCard's "Changed fields" table as [label, before, after] texts. */
function changedRows() {
  const region = within(main()).queryByRole('region', { name: 'Changed fields' });
  if (!region) return null;
  return [...region.querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => squash(td.textContent)));
}

/** The `time` elements in main for an instant. */
function timesOf(iso) {
  return [...(main()?.querySelectorAll(`time[datetime="${iso}"]`) ?? [])];
}

// ---------------------------------------------------------------------------

describe('the approval view header', () => {
  // @spec UI-DS-PAGE-001, UI-DS-STYLE-003, SLA-SCREEN-020
  it.each(READ_ROLES)('has one h1 naming the request by its subject, "Business calendar change", the type and SCR ID unbroken in monospace under it with Copy, and the status pill (%s)', async (role) => {
    await openRequestPage({ role, record: requestRecord() });

    const h1s = [...document.querySelectorAll('h1')];
    expect(h1s, 'exactly one h1').toHaveLength(1);
    // A loaded record is titled by its subject (SLA-SCREEN-020, walkthrough S3); the ID moves under the h1.
    expect(squash(h1s[0].textContent)).toBe(squash('Business calendar change'));
    expect(h1s[0].textContent).not.toContain(REQUEST_ID);

    const ids = [...main().querySelectorAll('.font-mono')].filter((el) => el.textContent.trim() === REQUEST_ID);
    expect(ids.length, 'the SCR ID in monospace').toBeGreaterThan(0);
    expect(ids[0], 'the ID never breaks inside itself').toHaveClass('whitespace-nowrap');
    expect(squash(ids[0].parentElement.textContent)).toBe(squash(`SLA configuration request ${REQUEST_ID}`));
    expect(within(main()).queryAllByRole('button', { name: /copy/i }).length, 'a Copy control').toBeGreaterThan(0);
    expect(mainText()).toContain(squash(label(GOVERNANCE_STATUS_LABELS, 'pending_approval')));
  });
});

describe('SLA-GOV-047: each changed field with its prior and proposed values', () => {
  // @spec SLA-GOV-047, UI-DS-PAGE-008, UI-DS-PAGE-009
  it.each(READ_ROLES)('lists exactly the changed fields, each with the before and after governanceDiffRows gives, and collapses the rest (%s)', async (role) => {
    const record = requestRecord();
    await openRequestPage({ role, record });

    const expected = governanceDiffRows(record);
    const changed = expected.filter((row) => row.changed);
    expect(changed.map((row) => row.key).sort(), 'the rows mark the changedFields as changed').toEqual(CHANGED_FIELDS.map((c) => c.field).sort());

    const rows = changedRows();
    expect(rows, 'the DiffCard\'s Changed fields table').not.toBeNull();
    expect(rows).toHaveLength(changed.length);
    for (const row of changed) {
      const shown = rows.find(([text]) => text === nodeText(row.label));
      expect(shown, `a row for ${row.key}`).toBeTruthy();
      expect(shown[1], `${row.key}: the prior value`).toBe(nodeText(row.before));
      expect(shown[2], `${row.key}: the proposed value`).toBe(nodeText(row.after));
      expect(shown[1], `${row.key}: prior and proposed differ`).not.toBe(shown[2]);
    }

    const unchangedCount = expected.length - changed.length;
    const disclosure = within(main()).queryAllByRole('button').find((b) => b.getAttribute('aria-expanded') !== null && b.textContent.includes(`(${unchangedCount})`));
    expect(disclosure, 'the unchanged fields sit behind one disclosure').toBeTruthy();
    expect(disclosure.getAttribute('aria-expanded')).toBe('false');
  });

  // @spec SLA-GOV-047, SLA-SCREEN-036
  it('shows the proposed holiday in the after column and not in the before column', async () => {
    await openRequestPage({ role: 'administrator', record: requestRecord() });

    const rows = changedRows();
    const holidayLabel = 'TestPilotReviewDay';
    const withHoliday = rows.filter(([, , after]) => after.includes(holidayLabel));
    expect(withHoliday, 'one changed row holds the new holiday').toHaveLength(1);
    expect(withHoliday[0][1]).not.toContain(holidayLabel);
    // A changed holiday list lists only its removed and added entries and counts the rest (SLA-SCREEN-036).
    expect(withHoliday[0][1]).toContain('1holidayunchanged');
    expect(withHoliday[0][2]).toContain('Added');
  });
});

describe('SLA-GOV-048: the rationale and the requester', () => {
  // @spec SLA-GOV-048, UI-DS-TZ-004
  it.each(READ_ROLES)('shows every line of the rationale, the requester\'s name and the requested time in the program zone (%s)', async (role) => {
    await openRequestPage({ role, record: requestRecord() });

    const text = mainText();
    for (const line of REASON_LINES) expect(text, 'the request rationale').toContain(squash(line));
    expect(text, 'the requester').toContain(squash(PEOPLE.program_director.name));

    const requested = timesOf(REQUESTED_AT);
    expect(requested.length, 'the requested time').toBeGreaterThan(0);
    expect(requested.map((el) => squash(el.getAttribute('title') ?? el.textContent))).toContain(
      squash(formatDateTime(REQUESTED_AT, { timeZone: PROGRAM_ZONE })),
    );
  });

  // @spec SLA-GOV-048
  it('keeps the rationale apart from a decision reason once the request is decided', async () => {
    const decisionReason = 'Rota change confirmed with Operations for the pilot.';
    const record = requestRecord({
      status: 'rejected',
      decision: { byUserId: PEOPLE.administrator.id, atIso: '2026-10-08T15:00:00.000Z', reason: decisionReason },
    });
    await openRequestPage({ role: 'qa_lead', record });

    const text = mainText();
    for (const line of REASON_LINES) expect(text).toContain(squash(line));
    expect(text).toContain(squash(PEOPLE.program_director.name));
    expect(text, 'the decision reason is shown too').toContain(squash(decisionReason));
  });
});

describe('SLA-GOV-049: the activation time with an explicit zone label', () => {
  // @spec SLA-GOV-049, UI-DS-TZ-011
  it.each(READ_ROLES)('shows the activation in the zone it was entered in, with the zone named, not in the program\'s later zone (%s)', async (role) => {
    await openRequestPage({ role, record: requestRecord() });

    const activation = timesOf(ACTIVATION_AT);
    expect(activation.length, 'the activation time').toBeGreaterThan(0);
    const inItemZone = squash(formatDateTime(ACTIVATION_AT, { timeZone: ITEM_ZONE }));
    const inProgramZone = squash(formatDateTime(ACTIVATION_AT, { timeZone: PROGRAM_ZONE }));
    expect(inItemZone, 'the fixture zones differ at the activation').not.toBe(inProgramZone);

    const shown = activation.map((el) => squash(el.textContent));
    expect(shown, 'in the item\'s stored timezone').toContain(inItemZone);
    expect(shown, 'never in the program\'s current zone').not.toContain(inProgramZone);
    expect(inItemZone, 'the shown form names the zone').toMatch(/C[DS]T$/);
  });

  // @spec SLA-GOV-049
  it('reads "On approval" for a request with no activation time', async () => {
    await openRequestPage({ role: 'administrator', record: requestRecord({ activationLocal: null, timezone: null, activationAtIso: null }) });

    expect(mainText()).toContain(squash('On approval'));
  });
});

describe('SLA-GOV-050: open attempts keep their frozen calendar', () => {
  // @spec SLA-GOV-050, SLA-SCREEN-024
  it.each(READ_ROLES)('states that open attempts keep their frozen calendar (%s)', async (role) => {
    await openRequestPage({ role, record: requestRecord() });

    expect((main()?.textContent ?? '').replace(/\s+/g, ' ')).toMatch(/open attempts keep their frozen calendar/i);
  });

  // @spec SLA-GOV-050, SLA-SCREEN-024
  it('states on an allowances and alerts request that open attempts keep their allowances and alert thresholds', async () => {
    const prior = { allowancesBusinessHours: { qas_submission: 9, qas_rework: 9, qa_lead_review: { critical: 2, high: 4, medium: 9, meets_standard: 18 }, ops_coaching: 27, qa_lead_verification: 9 }, alertPolicy: { dueSoonRemainingFraction: 0.25, followUpAfterOverdueBusinessHours: null } };
    const proposed = structuredClone(prior);
    proposed.allowancesBusinessHours.qa_lead_review.critical = 3;
    const record = requestRecord({
      subject: 'sla_config',
      priorValue: prior,
      proposedValue: proposed,
      changedFields: [{ field: 'allowancesBusinessHours.qa_lead_review.critical', from: 2, to: 3 }],
    });
    await openRequestPage({ role: 'program_director', record });

    const text = (main()?.textContent ?? '').replace(/\s+/g, ' ');
    expect(text).toMatch(/open attempts keep the allowances and alert thresholds they started with/i);
    expect(text).not.toMatch(/open attempts keep their frozen calendar/i);
  });
});

describe('the example deadlines while pending', () => {
  // @spec SLA-GOV-052, SLA-SCREEN-023
  it('sends the preview query with the request\'s value and activation and shows one row per example deadline', async () => {
    const record = requestRecord();
    const { fake } = await openRequestPage({ role: 'administrator', record });

    const posts = fake.requestsTo('POST', PREVIEW_PATH);
    expect(posts.length, 'one preview query').toBeGreaterThan(0);
    expect(posts[0].body).toEqual({ programCode: 'HAVEN', subject: 'calendar', proposedValue: record.proposedValue, activationLocal: ACTIVATION_LOCAL });

    for (const row of EXAMPLE_DEADLINES) {
      expect(timesOf(row.proposedDeadlineIso).length, `${row.stageType} ${row.severity ?? ''}: the proposed deadline`).toBeGreaterThan(0);
      expect(timesOf(row.currentDeadlineIso).length, `${row.stageType} ${row.severity ?? ''}: the current deadline`).toBeGreaterThan(0);
    }
  });

  // @spec SLA-GOV-052, SLA-SCREEN-023
  it.each(['activated', 'rejected', 'withdrawn'])('sends no preview query for a %s request', async (status) => {
    const { fake } = await openRequestPage({ role: 'administrator', record: requestRecord({ status }) });

    expect(fake.requestsTo('POST', PREVIEW_PATH)).toHaveLength(0);
  });
});

describe('the unchanged fields disclosure', () => {
  // @spec SLA-GOV-047, UI-DS-PAGE-009
  it('opens to show the unchanged fields with their single value', async () => {
    const record = requestRecord();
    await openRequestPage({ role: 'qa_lead', record });

    const unchanged = governanceDiffRows(record).filter((row) => !row.changed);
    const disclosure = within(main()).queryAllByRole('button').find((b) => b.textContent.includes(`(${unchanged.length})`));
    expect(disclosure).toBeTruthy();
    await act(async () => {
      fireEvent.click(disclosure);
    });
    await settle(10);

    const text = mainText();
    for (const row of unchanged) expect(text, `${row.key} is listed`).toContain(nodeText(row.label));
  });
});
