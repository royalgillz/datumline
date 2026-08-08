// App-level tests for the SLA compliance view at #/sla/compliance,
// src/insights/SlaCompliancePage.jsx (sub-slice 11b, area B4): its CSV
// export through ExportCsvButton (src/work/ExportCsv.jsx, area B2) with the
// page's filters as the body of POST /api/exports/sla-attempts, and its
// headline as a view that shows an SLA breach count beside both compliance
// rates, each rate with its "x of y".
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (SLA Compliance Reporting: "Export: the full filtered attempt set (not only
// the visible page), with owner user IDs, through the CSV writer"; CSV
// Export: the SLA attempts export takes "The SLA compliance filters"; "Any
// view that shows a breach count shows both rates side by side"), the SLA
// design (Compliance rates: "Every rate shows its 'x of y'"; "A view that
// shows a breach count shows both rates side by side") and decisions G263,
// G269 and G270 of docs/research/slice11/decisions-11.md.
//
// Contract the tests fix where the designs leave the shape open:
//   - the control is a button named "Export CSV" inside main; it opens a
//     dialog whose confirming button is named "Confirm" or "Export";
//     confirming posts once to POST /api/exports/sla-attempts;
//   - the export body carries the page's filters under the slaAttempts
//     request names (`preset`, `fromDate`, `toDate`, `programCodes`,
//     `stageTypes`, `outcomes`, `liveStates`), exactly as the page's last
//     slaAttempts request carries them, and never the table's `cursor` or
//     `limit` (tests/_pending/slice11/api/reports/exports.test.js);
//   - the headline tiles carry data-metric-key (as in
//     tests/unit/insights/SlaCompliancePage.test.jsx); a tile's text holds
//     the figure's percentage followed by "(x of y)" built from its
//     numerator and denominator.
//
// The harness copies the render helper of
// tests/unit/insights/SlaCompliancePage.test.jsx (openCompliance), with a
// leaner attempt set and an export route; the headline figures are built
// with the shared module's metricValue, so their display strings are the
// production ones. Owner user IDs and the full attempt set inside the file
// are the server's (tests/_pending/slice11/api/reports/export-sla-attempts.test.js).
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import '../helpers/primitives-part1.jsx';
import { act, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { metricValue } from '../../../src/domain/metrics.js';
import { attemptLiveState, effectiveBreach, slaAttemptOutcome } from '../../../src/domain/sla.js';
import { STAGE_LABELS } from '../../../src/ui/labels.js';
import { installResizeObserverStub } from '../helpers/primitives-part2.jsx';
import { createFakeApi, reply, useBootClock } from '../../helpers/server/boot-fake-api.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow, settle } from '../../helpers/server/signin-app-harness.js';
import { createFakeEventSources, eventSourceTarget, heartbeatEvent, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import { authMeFor, bootstrapWithDirectory, CALENDARS, DIRECTORY_USERS, MY_WORK_PATH, myWorkBody, START_ISO, STORE_EPOCH, textOf, ulidId } from '../../helpers/ui/work-item-fixtures.js';

const COMPLIANCE_PATH = '/api/reports/queries/slaAttempts';
const EXPORT_PATH = '/api/exports/sla-attempts';
const EXPORT_ROLES = ['qa_lead', 'ops_lead', 'program_director', 'administrator'];
const STAGE_KEYS = Object.freeze(Object.keys(STAGE_LABELS));
const OUTCOME_KEYS = Object.freeze(['pending', 'compliant', 'noncompliant', 'not_applicable']);
const PERIOD = Object.freeze({ preset: 'last_30_days', fromDate: '2026-09-09', toDate: '2026-10-08', timezone: 'America/New_York' });
const FILTERED_HASH = '#/sla/compliance?preset=custom&fromDate=2026-09-01&toDate=2026-09-30&programCodes=HAVEN&stageTypes=qa_lead_review&outcomes=noncompliant&liveStates=closed';
const FILTERED_BODY = Object.freeze({
  preset: 'custom',
  fromDate: '2026-09-01',
  toDate: '2026-09-30',
  programCodes: ['HAVEN'],
  stageTypes: ['qa_lead_review'],
  outcomes: ['noncompliant'],
  liveStates: ['closed'],
});

beforeAll(async () => {
  installResizeObserverStub();
  // The first App import transforms the whole module graph, Recharts included; it is paid once here.
  await import('../../../src/app/App.jsx');
}, 60000);

// ---------------------------------------------------------------------------
// Attempt fixtures (SLA's stored attempt shape, as in SlaCompliancePage.test.jsx)

function slaAttempt({ n, stageType, calendar = CALENDARS.ET, startedAtIso, deadlineIso, owner, closedAtIso = null, outcome = null }) {
  const id = ulidId('ATT', n);
  return {
    id,
    programCode: 'HAVEN',
    stageType,
    attemptNumber: 1,
    startedAtIso,
    startBasis: stageType === 'qas_submission' ? 'first_save' : 'transition',
    allowanceBusinessHours: 9,
    effectiveSeveritySnapshot: stageType.startsWith('qa_lead') ? 'high' : null,
    deadlineIso,
    dueSoonAtIso: startedAtIso,
    followUpAtIso: deadlineIso,
    calendarSnapshot: calendar,
    slaConfigRevisionSnapshot: 3,
    alertPolicySnapshot: { dueSoonRemainingFraction: 0.5, followUpAfterOverdueBusinessHours: 8 },
    ownershipHistory: [
      {
        id: ulidId('OWN', n),
        ownerKind: 'user',
        ownerUserId: owner.id,
        ownerRole: owner.role,
        ownerNameSnapshot: owner.name,
        assignedAtIso: startedAtIso,
        releasedAtIso: closedAtIso,
        reason: null,
        assignedByUserId: null,
        alreadyDueSoonAtAssignment: false,
        alreadyOverdueAtAssignment: false,
      },
    ],
    closedAtIso,
    closureKind: closedAtIso ? 'completed' : null,
    closureReason: closedAtIso ? 'closed_not_escalated' : null,
    closedByUserId: closedAtIso ? owner.id : null,
    outcome,
    breachedAtIso: outcome === 'noncompliant' ? deadlineIso : null,
    breach: null,
    breachDocumentationStatus: closedAtIso ? 'not_required' : null,
    continuesAttemptId: null,
    chainRootAttemptId: id,
  };
}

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

const ROWS = Object.freeze([
  rowOf(
    'EV-1301',
    slaAttempt({
      n: 5,
      stageType: 'qa_lead_review',
      startedAtIso: '2026-10-01T13:00:00.000Z',
      deadlineIso: '2026-10-02T18:00:00.000Z',
      owner: DIRECTORY_USERS.qaLeadTwo,
      closedAtIso: '2026-10-02T15:30:00.000Z',
      outcome: 'compliant',
    }),
  ),
  rowOf(
    'EV-1303',
    slaAttempt({ n: 4, stageType: 'ops_coaching', calendar: CALENDARS.CT, startedAtIso: '2026-10-06T14:00:00.000Z', deadlineIso: '2026-10-07T19:00:00.000Z', owner: DIRECTORY_USERS.opsPersonnel }),
  ),
]);

// ---------------------------------------------------------------------------
// Figures: production MetricValues from the shared module

const BASIS = Object.freeze({ fromDate: PERIOD.fromDate, toDate: PERIOD.toDate, programCodes: ['HAVEN'], timezoneRule: 'attempt_timezone' });
const rate = (key, numerator, denominator) => metricValue({ key, unit: 'rate', numerator, denominator, basis: BASIS, asOfIso: START_ISO });
const count = (key, params, value) => metricValue({ key, params, unit: 'count', value, n: value, basis: BASIS, asOfIso: START_ISO });

/** The SLA design's own example: "Finalized 100% (29 of 29)" beside "Including open breaches 80.6% (29 of 36)". */
const HEADLINE = Object.freeze({
  finalized: rate('sla.finalized_compliance', 29, 29),
  includingOpen: rate('sla.compliance_incl_open', 29, 36),
  breaches: { ...count('sla.outcome', { outcome: 'noncompliant' }, 7), display: '7 (0 closed, 7 open)', groups: { closed: 0, open: 7 } },
  median: metricValue({ key: 'sla.median_duration', params: { stageType: 'qa_lead_review' }, unit: 'hours', value: 3.5, n: 29, basis: BASIS, asOfIso: START_ISO, businessDayMinutes: 540 }),
});

function complianceData(role, body = {}) {
  const opsOnly = role === 'ops_lead';
  return {
    asOfIso: START_ISO,
    period: { ...PERIOD, preset: body.preset ?? PERIOD.preset },
    stageTypes: opsOnly ? ['ops_coaching'] : [...STAGE_KEYS],
    headline: [HEADLINE.finalized, HEADLINE.includingOpen, HEADLINE.breaches, HEADLINE.median],
    outcomes: OUTCOME_KEYS.map((outcome) => count('sla.outcome', { outcome }, outcome === 'noncompliant' ? 7 : 1)),
    charts: {},
    rows: opsOnly ? [ROWS[1]] : [...ROWS],
  };
}

function exportReply(rowCount) {
  const lines = Array.from({ length: rowCount }, (_, i) => `${ulidId('ATT', 100 + i)},EV-${1400 + i},HAVEN`);
  return reply(200, {
    data: { fileName: 'groundline-sla-attempts-2026-10-08.csv', csv: ['attemptId,evaluationId,programCode', ...lines].join('\r\n'), rowCount, excluded: {} },
    meta: { storeEpoch: STORE_EPOCH, storeRev: 42, auditEventIds: [ulidId('AUD', 1)] },
  });
}

// ---------------------------------------------------------------------------
// The App at #/sla/compliance (copied from SlaCompliancePage.test.jsx, plus the export route)

let current = null;

function stubObjectUrls() {
  const had = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
  URL.createObjectURL = vi.fn(() => 'blob:groundline-test/1');
  URL.revokeObjectURL = vi.fn();
  return () => {
    URL.createObjectURL = had.create;
    URL.revokeObjectURL = had.revoke;
  };
}

/** `pages` > 1 answers the first slaAttempts page with a nextCursor, so the table has a Next page. */
async function openCompliance({ role, hash = '#/sla/compliance', pages = 1 } = {}) {
  useBootClock();
  const authMe = authMeFor(role);
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrapWithDirectory(authMe)) });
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
    const body = complianceData(role, request.body ?? {});
    const nextCursor = pages > 1 && !request.body?.cursor ? 'cursor-2' : null;
    return reply(200, { data: body, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null, total: body.rows.length * pages, nextCursor } });
  });
  fake.on('POST', EXPORT_PATH, exportReply(ROWS.length * pages));
  scriptLiveRoutes(fake);
  const live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  current = { live, restoreUrls: stubObjectUrls() };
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

  vi.stubGlobal('jest', { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) });
  return {
    view,
    fake,
    user: userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) }),
    complianceRequests: () => fake.requestsTo('POST', COMPLIANCE_PATH),
    exportRequests: () => fake.requestsTo('POST', EXPORT_PATH),
  };
}

function closeCompliance(app) {
  app?.view.unmount();
  current?.live.restore();
  current?.restoreUrls();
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
const section = (name) => main()?.querySelector(`[data-section="${name}"]`) ?? null;
const tile = (key) => main()?.querySelector(`[data-metric-key="${key}"]`) ?? null;
const squash = (text) => String(text ?? '').replace(/\s+/g, '');
const before = (a, b) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

/** "80.6% (29 of 36)" from the numerator and denominator, not from the fixture's display. */
function rateWithCounts(numerator, denominator) {
  return `${Math.round((numerator / denominator) * 1000) / 10}% (${numerator} of ${denominator})`;
}

function withoutPaging(body) {
  const { cursor: _cursor, limit: _limit, ...rest } = body;
  return rest;
}

async function exportThroughDialog(app) {
  await app.user.click(within(main()).getByRole('button', { name: 'Export CSV' }));
  await settle(10);
  const dialog = within(document.body).getByRole('dialog');
  await app.user.click(within(dialog).getByRole('button', { name: /^(confirm|export)\b(?! csv)/i }));
  await settle(30);
  return dialog;
}

// ---------------------------------------------------------------------------

describe('the SLA attempts export', () => {
  // Client half of RPT-COMPLY-012: the page asks for the whole filtered set; the server half is area A11's.
  // @spec RPT-COMPLY-012
  it.each(EXPORT_ROLES)('offers %s "Export CSV" and posts the page filters to the SLA attempts export', async (role) => {
    const app = await openCompliance({ role });
    expect(within(main()).getAllByRole('button', { name: 'Export CSV' })).toHaveLength(1);
    expect(app.exportRequests()).toHaveLength(0);

    const dialog = await exportThroughDialog(app);
    const requests = app.exportRequests();
    expect(requests).toHaveLength(1);
    expect(requests[0].body).toMatchObject(withoutPaging(app.complianceRequests().at(-1).body));
    expect(requests[0].body).toMatchObject({ preset: 'last_30_days' });
    expect(requests[0].body).not.toHaveProperty('cursor');
    expect(requests[0].body).not.toHaveProperty('limit');
    expect(textOf(dialog)).toContain(`Exported ${ROWS.length} rows.`);
    closeCompliance(app);
  }, 30000);

  // @spec RPT-COMPLY-012
  it('exports every filter of the route query, and the whole filtered set from a later table page', async () => {
    const app = await openCompliance({ role: 'administrator', hash: FILTERED_HASH, pages: 2 });
    expect(app.complianceRequests().at(-1).body).toMatchObject(FILTERED_BODY);

    await app.user.click(within(section('attempts')).getByRole('button', { name: 'Next' }));
    await settle(30);
    expect(app.complianceRequests().at(-1).body.cursor).toBe('cursor-2');

    await exportThroughDialog(app);
    const [request] = app.exportRequests();
    expect(request.body).toMatchObject(FILTERED_BODY);
    expect(request.body).not.toHaveProperty('cursor');
    expect(request.body).not.toHaveProperty('limit');
  });
});

describe('both rates beside the breach count', () => {
  // @spec SLA-RATE-003, SLA-RATE-004, RPT-SLA-014
  it.each(EXPORT_ROLES)('shows %s the breach count with Finalized and Including open breaches side by side, each with its x of y', async (role) => {
    const app = await openCompliance({ role });
    const finalized = tile('sla.finalized_compliance');
    const includingOpen = tile('sla.compliance_incl_open');
    const outcomeTiles = section('outcomes');
    const breaches = [...main().querySelectorAll('[data-metric-key="sla.outcome"]')].find((el) => !outcomeTiles?.contains(el)) ?? null;
    expect(breaches, 'the view shows a breach count').not.toBeNull();
    expect(finalized, 'finalized rate').not.toBeNull();
    expect(includingOpen, 'including-open rate').not.toBeNull();

    expect(textOf(finalized)).toMatch(/finalized/i);
    expect(textOf(includingOpen)).toMatch(/including open breaches/i);
    expect(squash(textOf(finalized))).toContain(squash(rateWithCounts(29, 29)));
    expect(squash(textOf(includingOpen))).toContain(squash(rateWithCounts(29, 36)));

    expect(finalized.parentElement, 'the two rates sit side by side in one row').toBe(includingOpen.parentElement);
    expect(before(finalized, includingOpen)).toBe(true);
    closeCompliance(app);
  }, 30000);
});
