// App-level tests for the weekly brief, src/insights/WeeklyBriefPage.jsx
// registered for #/insights/brief in src/shell/RoutedPage.jsx (sub-slice 3e,
// area E7), and for the leadership summary strip it shows as on the Overview
// (bottom line, four bullet-graph KPIs, Needs attention now): the
// previous_week default, the content in order, the strip's bands, ticks and
// suppression reasons, the Needs attention list with its cut, empty and error
// states, and "Copy summary" as plain text with a confirming toast.
//
// Staged under tests/_pending/unit/insights/; the 3e pre-flight moves it to
// tests/unit/insights/, so the imports below are relative to that final place.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Leadership summary strip; Weekly brief) and decisions G27 (product and
// organization name in the brief header), G28 (BulletGraph ranges) and G30
// (Copy summary through navigator.clipboard.writeText and the UI-DS Toast) of
// docs/research/slice3/decisions-3.md.
//
// The App is the black box, as in tests/unit/insights/InsightsPage.test.jsx:
// fake timers at START_ISO (Thursday 2026-10-08 12:00 EDT), the fake API, the
// fake EventSource. POST /api/reports/queries/insights answers the brief
// bundle built below (briefData); its contract is the one
// tests/api/reports/flow-and-brief.test.js fixes (`header`, `summaryStrip`
// `{ bottomLine, bullets, needsAttention }`, `chartHeadlines`,
// `breachReasons`, `recurrence`, `queueAging`).
//
// DOM contract the tests rely on:
//   - the page is in main#main-content; its h1 reads "Weekly brief";
//   - sections in page order carry data-section "brief-header",
//     "summary-strip", "chart-headlines", "breach-reasons", "recurrence",
//     "queue-aging"; inside the strip, the sentence is
//     [data-slot="bottom-line"], each KPI's BulletGraph (its data-slot hooks,
//     tests/unit/charts/BulletGraph.test.jsx) sits in an element carrying
//     data-metric-key, and the list is [data-section="needs-attention"];
//   - each Needs attention item is a link to the item's `href`;
//   - "Copy summary" is a button of that name; the confirmation is a Toast
//     (role="status") whose text contains "copied".
//
// Not covered here: the bundle (tests/api/reports/flow-and-brief.test.js),
// the print layout and the chrome hidden in print
// (tests/e2e/workflow-map-and-brief.spec.js).
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { act, fireEvent } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { installResizeObserverStub } from '../helpers/primitives-part2.jsx';
import { createFakeApi, reply, useBootClock } from '../../helpers/server/boot-fake-api.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow, settle } from '../../helpers/server/signin-app-harness.js';
import { stubClipboard } from '../../helpers/ui/evaluation-projections.js';
import { createFakeEventSources, eventSourceTarget, heartbeatEvent, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import { authMeFor, bootstrapWithDirectory, CALENDARS, MY_WORK_PATH, myWorkBody, START_ISO, STORE_EPOCH, textOf } from '../../helpers/ui/work-item-fixtures.js';

const INSIGHTS_PATH = '/api/reports/queries/insights';
const STORE_REV = 4242;
const PERIOD = Object.freeze({ preset: 'previous_week', fromDate: '2026-09-28', toDate: '2026-10-04', timezone: 'America/New_York' });
const ORGANIZATION_NAME = 'Fixture Health Network';
const SECTION_ORDER = ['brief-header', 'summary-strip', 'chart-headlines', 'breach-reasons', 'recurrence', 'queue-aging'];
const STRIP_KEYS = ['quality.avg_score', 'quality.meets_rate', 'sla.finalized_compliance', 'queue.critical_open'];
const FINGERPRINT = '0123456789abcdef';
const SCORE_BANDS = Object.freeze([
  { from: 0, to: 60, label: 'Critical' },
  { from: 60, to: 75, label: 'High' },
  { from: 75, to: 85, label: 'Medium' },
  { from: 85, to: 100, label: 'Meets Standard' },
]);

beforeAll(async () => {
  installResizeObserverStub();
  // The first App import transforms the whole module graph, Recharts included,
  // which takes longer than one test's 5 s under load; it is paid once here.
  await import('../../../src/app/App.jsx');
}, 60000);

// ---------------------------------------------------------------------------
// Bundle fixtures

/** A MetricValue of the reporting contract. */
function mv(key, { params = {}, value, unit = 'count', n, display, split } = {}) {
  const figure = {
    key,
    params,
    unit,
    value,
    n: n ?? value,
    display: display ?? String(value),
    smallSample: false,
    excluded: {},
    comparison: null,
    basis: { population: 'evaluations', periodBasis: 'encounter_date', fromDate: PERIOD.fromDate, toDate: PERIOD.toDate, programCodes: ['HAVEN'], timezoneRule: 'program' },
    timeDependent: false,
    asOfIso: START_ISO,
    definitionVersion: 1,
    drill: { key, params, parts: ['population'], fingerprints: { population: FINGERPRINT } },
  };
  if (split) figure.split = split;
  return figure;
}

const evaluationItem = (priority, id, reason, deadlineIso) => ({ priority, entityType: 'evaluation', id, reason, deadlineIso, href: `#/evaluations/${id}` });
// A brief case item carries its flag code, program code and routing time and no label (RPT-BRIEF-013).
const caseItem = (id, reason, routedAtIso, flagCode) => ({ priority: 4, entityType: 'recurrenceCase', id, reason, deadlineIso: routedAtIso, routedAtIso, flagCode, programCode: 'HAVEN', href: `#/recurrence/${id}` });

const NEEDS_ATTENTION_ITEMS = Object.freeze([
  evaluationItem(1, 'EV-1301', 'Data issue: no open SLA attempt', null),
  evaluationItem(2, 'EV-1302', 'QA Lead Verification past follow-up', '2026-10-05T14:00:00.000Z'),
  evaluationItem(3, 'EV-1303', 'Critical, overdue in Ops Coaching', '2026-10-06T14:00:00.000Z'),
  caseItem('RC-FIXTURE0001', 'Routed for a decision since 2026-08-03', '2026-08-03T21:26:00.000Z', 'RF-04'),
  caseItem('RC-FIXTURE0002', 'Routed for a decision since 2026-08-10', '2026-08-10T15:00:00.000Z', 'CF-02'),
]);
/** The words a brief case item reads as on the page, in the organization zone (America/New_York). */
const CASE_WORDS = Object.freeze({ 'RC-FIXTURE0001': 'RF-04 case, Haven, routed Aug 3, 2026', 'RC-FIXTURE0002': 'CF-02 case, Haven, routed Aug 10, 2026' });
const MORE_HREF = '#/insights/drill?key=queue.critical_open&part=population&asOfIso=2026-10-08T16%3A00%3A00.000Z&storeEpoch=01JA4M3Z8KEPOCH00000000000&fp=0123456789abcdef';

function bullets({ multiProgram = false, scoreTick = { value: 84.5, label: 'Previous period 84.5' }, scoreSuppressed = null } = {}) {
  return [
    {
      metricKey: 'quality.avg_score',
      value: 82.4,
      display: '82.4 (n = 49)',
      ranges: multiProgram ? [{ from: 0, to: 100, label: null }] : SCORE_BANDS.map((b) => ({ ...b })),
      tick: scoreSuppressed ? null : scoreTick,
      tickSuppressedReason: scoreSuppressed,
      note: multiProgram ? 'Bands shown for one program' : null,
    },
    { metricKey: 'quality.meets_rate', value: 71.4, display: '71.4% (35 of 49)', ranges: [{ from: 0, to: 100, label: null }], tick: { value: 70, label: 'Previous period 70%' }, tickSuppressedReason: null, note: null },
    {
      metricKey: 'sla.finalized_compliance',
      value: 96.6,
      display: '96.6% (28 of 29)',
      ranges: [{ from: 0, to: 100, label: null }],
      tick: { value: 87.5, label: 'including open breaches' },
      tickSuppressedReason: null,
      note: null,
    },
    { metricKey: 'queue.critical_open', value: 3, display: '3', ranges: [{ from: 0, to: 3, label: null }], tick: null, tickSuppressedReason: null, note: null },
  ];
}

const BOTTOM_LINE = 'Previous week: average score 82.4 (down 2.1), 71.4% Meets Standard (35 of 49), SLA finalized 96.6% (28 of 29), including open breaches 87.5% (28 of 32), 3 Critical evaluations open.';

/** The brief bundle `data`. */
function briefData({ preset = PERIOD.preset, strip = {}, needsAttention } = {}) {
  const period = { ...PERIOD, preset };
  return {
    page: 'brief',
    asOfIso: START_ISO,
    period,
    header: {
      productName: 'Groundline',
      organizationName: ORGANIZATION_NAME,
      period,
      programs: [{ code: 'HAVEN', name: 'Haven' }],
      asOfIso: START_ISO,
      storeEpoch: STORE_EPOCH,
      storeRev: STORE_REV,
    },
    summaryStrip: {
      bottomLine: BOTTOM_LINE,
      bullets: bullets(strip),
      needsAttention: needsAttention ?? { items: NEEDS_ATTENTION_ITEMS.map((i) => ({ ...i })), more: 2, moreHref: MORE_HREF, errors: [] },
    },
    chartHeadlines: [
      { chartKey: 'score_trend', headline: 'Average score 82.4, down 2.1 from the previous week' },
      { chartKey: 'classification_mix', headline: '71.4% of evaluations met the standard' },
    ],
    breachReasons: [
      { label: 'Staffing Shortage', figure: mv('sla.breaches_by_category', { params: { breachCategoryId: 'BRC-FIXTURE1' }, value: 5 }) },
      { label: 'Technical / System Issue', figure: mv('sla.breaches_by_category', { params: { breachCategoryId: 'BRC-FIXTURE2' }, value: 3 }) },
      { label: 'Training Day', figure: mv('sla.breaches_by_category', { params: { breachCategoryId: 'BRC-FIXTURE3' }, value: 1 }) },
    ],
    recurrence: { opened: mv('recur.opened', { value: 4 }), resolved: mv('recur.resolved', { value: 2 }) },
    queueAging: mv('sla.queue_aging', { value: 19, split: { overdue: 7, under_2h: 3, h2_to_8: 4, h8_to_24: 2, over_24h: 3 } }),
  };
}

// ---------------------------------------------------------------------------
// The App at #/insights/brief

let current = null;

/** Render the App signed in as `role` at `hash`; the insights route answers `data(body)`. */
async function openBrief({ role = 'program_director', hash = '#/insights/brief', data = (body) => briefData({ preset: body.preset ?? PERIOD.preset }) } = {}) {
  useBootClock();
  const authMe = authMeFor(role);
  const bootstrap = bootstrapWithDirectory(authMe);
  // A case's routed date reads in its program's calendar zone (display timezone rule, step 3).
  bootstrap.data.programCalendars = [{ programCode: 'HAVEN', timezone: CALENDARS.ET.timezone }];
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrap) });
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
  fake.on('POST', INSIGHTS_PATH, (request) => reply(200, { data: data(request.body ?? {}), meta: { storeEpoch: STORE_EPOCH, storeRev: STORE_REV, nextChangeAtIso: null } }));
  scriptLiveRoutes(fake);
  const live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  current = { live, clipboard: null };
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
  return { view, fake, insightsRequests: () => fake.requestsTo('POST', INSIGHTS_PATH) };
}

afterEach(() => {
  current?.clipboard?.restore();
  current?.live.restore();
  current = null;
  resetAppGlobals();
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// Reading the page

const main = () => document.getElementById('main-content');
const section = (name) => {
  const el = main()?.querySelector(`[data-section="${name}"]`) ?? null;
  expect(el, `section ${name}`).not.toBeNull();
  return el;
};
const before = (a, b) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
const squash = (text) => String(text ?? '').replace(/\s+/g, '');
const slots = (root, name) => [...root.querySelectorAll(`[data-slot="${name}"]`)];

/** The element of a strip KPI: the data-metric-key holder of its bullet graph. */
function kpi(key) {
  const el = section('summary-strip').querySelector(`[data-metric-key="${key}"]`);
  expect(el, `KPI ${key}`).not.toBeNull();
  expect(slots(el, 'bullet-graph').length + (el.matches('[data-slot="bullet-graph"]') ? 1 : 0), `${key} is a bullet graph`).toBeGreaterThan(0);
  return el;
}

async function click(el) {
  await act(async () => {
    fireEvent.click(el);
  });
  await settle(10);
}

const buttonNamed = (name) => [...main().querySelectorAll('button')].find((b) => textOf(b) === name || b.getAttribute('aria-label') === name) ?? null;

// ---------------------------------------------------------------------------

describe('the period', () => {
  // @spec RPT-BRIEF-011
  it('asks for previous_week when the route names no preset', async () => {
    const app = await openBrief();
    expect(textOf(main().querySelector('h1'))).toMatch(/^Weekly brief/);
    const requests = app.insightsRequests();
    expect(requests.length).toBeGreaterThan(0);
    expect(requests[0].body).toMatchObject({ page: 'brief', preset: 'previous_week' });
  });

  // @spec RPT-BRIEF-011
  it('keeps the preset the route names', async () => {
    const app = await openBrief({ hash: '#/insights/brief?preset=previous_month' });
    expect(app.insightsRequests()[0].body).toMatchObject({ page: 'brief', preset: 'previous_month' });
  });
});

describe('the content', () => {
  // @spec RPT-BRIEF-017
  it('keeps the store epoch and revision inside a closed "Data version" disclosure at the end of the header', async () => {
    await openBrief();
    const header = section(SECTION_ORDER[0]);
    const disclosure = header.querySelector('details');
    expect(disclosure, 'the Data version disclosure').not.toBeNull();
    expect(disclosure.open).toBe(false);
    expect(textOf(disclosure.querySelector('summary'))).toBe('Data version');
    expect(textOf(disclosure)).toContain(STORE_EPOCH);
    expect(textOf(disclosure)).toContain(String(STORE_REV));
    // Nowhere else in the header.
    const rest = header.cloneNode(true);
    rest.querySelector('details').remove();
    expect(textOf(rest)).not.toContain(STORE_EPOCH);
  });

  // @spec RPT-BRIEF-012
  it('shows the header, the strip, the chart headlines, the breach reasons, recurrence and queue aging, in that order', async () => {
    await openBrief();
    const sections = SECTION_ORDER.map(section);
    for (let i = 1; i < sections.length; i += 1) expect(before(sections[i - 1], sections[i]), `${SECTION_ORDER[i - 1]} before ${SECTION_ORDER[i]}`).toBe(true);

    const header = textOf(sections[0]);
    expect(header).toContain('Groundline');
    expect(header).toContain(ORGANIZATION_NAME);
    expect(header).toContain('Sep 28 to Oct 4, 2026 (Eastern Time)');
    expect(header).toMatch(/Haven|HAVEN/);
    expect(header).toContain(STORE_EPOCH);
    expect(header).toContain(String(STORE_REV));
    // asOfIso (16:00Z) in the zone: 12:00 EDT.
    expect(header).toContain('12:00');

    const strip = sections[1];
    const bottom = strip.querySelector('[data-slot="bottom-line"]');
    expect(textOf(bottom)).toBe(BOTTOM_LINE);
    const needs = strip.querySelector('[data-section="needs-attention"]');
    expect(needs).not.toBeNull();
    expect(before(bottom, kpi('quality.avg_score'))).toBe(true);
    expect(before(kpi('queue.critical_open'), needs)).toBe(true);

    const data = briefData();
    for (const { headline } of data.chartHeadlines) expect(textOf(sections[2])).toContain(headline);
    for (const { label, figure } of data.breachReasons) {
      const row = [...sections[3].querySelectorAll('li, tr')].find((el) => textOf(el).includes(label));
      expect(row, label).toBeTruthy();
      expect(squash(textOf(row))).toContain(String(figure.value));
    }
    expect(squash(textOf(sections[4]))).toContain(squash(data.recurrence.opened.display));
    expect(squash(textOf(sections[4]))).toContain(squash(data.recurrence.resolved.display));
    for (const count of Object.values(data.queueAging.split)) expect(squash(textOf(sections[5]))).toContain(String(count));
  });
});

describe('the leadership summary strip', () => {
  // @spec RPT-BRIEF-002
  it('shows the bottom-line sentence it is given', async () => {
    await openBrief();
    expect(textOf(section('summary-strip').querySelector('[data-slot="bottom-line"]'))).toBe(BOTTOM_LINE);
  });

  // @spec RPT-BRIEF-004
  it('shows four bullet graphs: the score on its classification bands with the previous score, Meets rate, SLA finalized with the including-open tick, Critical open with no tick', async () => {
    await openBrief();
    const strip = section('summary-strip');
    const keys = [...strip.querySelectorAll('[data-metric-key]')].map((el) => el.getAttribute('data-metric-key'));
    expect(keys).toEqual(STRIP_KEYS);

    const score = kpi('quality.avg_score');
    expect(squash(textOf(score))).toContain(squash('82.4 (n = 49)'));
    expect(slots(score, 'bullet-band')).toHaveLength(4);
    const labels = slots(score, 'bullet-band-label').map(textOf);
    for (const band of SCORE_BANDS) expect(labels).toContain(band.label);
    expect(slots(score, 'bullet-tick')).toHaveLength(1);

    const meets = kpi('quality.meets_rate');
    expect(squash(textOf(meets))).toContain(squash('71.4% (35 of 49)'));
    expect(slots(meets, 'bullet-tick')).toHaveLength(1);

    const sla = kpi('sla.finalized_compliance');
    expect(slots(sla, 'bullet-tick')).toHaveLength(1);
    expect(textOf(sla)).toContain('including open breaches');

    const critical = kpi('queue.critical_open');
    expect(slots(critical, 'bullet-tick')).toHaveLength(0);
    expect(squash(textOf(critical))).toContain('3');
  });

  // @spec RPT-BRIEF-005
  it('draws no classification bands and says "Bands shown for one program" while several programs are selected', async () => {
    await openBrief({
      data: () => {
        const data = briefData({ strip: { multiProgram: true } });
        const period = { ...data.period, programCodes: ['HAVEN', 'NOVA'] };
        return { ...data, period, header: { ...data.header, period, programs: [{ code: 'HAVEN', name: 'Haven' }, { code: 'NOVA', name: 'Nova' }] } };
      },
    });
    const score = kpi('quality.avg_score');
    expect(textOf(score)).toContain('Bands shown for one program');
    expect(slots(score, 'bullet-band')).toHaveLength(1);
    expect(slots(score, 'bullet-band-label')).toHaveLength(0);
    for (const band of SCORE_BANDS) expect(textOf(score)).not.toContain(band.label);
  });

  // @spec RPT-BRIEF-006
  it('draws no tick and states the reason when the comparison is suppressed', async () => {
    const reason = 'No comparison: the previous period has no data';
    await openBrief({ data: () => briefData({ strip: { scoreSuppressed: reason } }) });
    const score = kpi('quality.avg_score');
    expect(slots(score, 'bullet-tick')).toHaveLength(0);
    expect(textOf(score)).toContain(reason);
  });

  // @spec RPT-BRIEF-007
  it('shows no compliance target line', async () => {
    await openBrief();
    const strip = section('summary-strip');
    expect(textOf(strip)).not.toMatch(/target/i);
    expect(strip.querySelector('[data-slot*="target"]')).toBeNull();
    expect(slots(kpi('sla.finalized_compliance'), 'bullet-tick')).toHaveLength(1);
  });

  // @spec RPT-BRIEF-008
  it('lists Needs attention now as linked records with their reasons, in the order given', async () => {
    await openBrief();
    const needs = section('summary-strip').querySelector('[data-section="needs-attention"]');
    expect(textOf(needs)).toContain('Needs attention now');
    const links = [...needs.querySelectorAll('a')].filter((a) => NEEDS_ATTENTION_ITEMS.some((i) => a.getAttribute('href') === i.href));
    expect(links.map((a) => a.getAttribute('href'))).toEqual(NEEDS_ATTENTION_ITEMS.map((i) => i.href));
    for (const item of NEEDS_ATTENTION_ITEMS) {
      const row = links.find((a) => a.getAttribute('href') === item.href).closest('li') ?? links.find((a) => a.getAttribute('href') === item.href);
      // A case is named in words, never by its raw ID (RPT-BRIEF-013); an evaluation by its ID.
      if (item.entityType === 'recurrenceCase') {
        expect(textOf(row), item.id).toContain(CASE_WORDS[item.id]);
        expect(textOf(row), item.id).not.toContain(item.id);
      } else expect(textOf(row), item.id).toContain(item.id);
      // A case item's words already say it was routed, so it carries no reason (RPT-BRIEF-020); every other item does.
      if (item.entityType === 'recurrenceCase') expect(textOf(row), item.id).not.toContain(item.reason);
      else expect(textOf(row), item.id).toContain(item.reason);
    }
  });

  // Walkthrough S10: "RF-07 case, Haven, routed Aug 3, 2026: Routed recurrence case" said "routed" twice.
  // @spec RPT-BRIEF-020
  it('writes a case item with no reason after it, on the page and in the copied text', async () => {
    await openBrief();
    const needs = section('summary-strip').querySelector('[data-section="needs-attention"]');
    const cases = NEEDS_ATTENTION_ITEMS.filter((item) => item.entityType === 'recurrenceCase');
    expect(cases.length).toBeGreaterThan(0);
    for (const item of cases) {
      const row = [...needs.querySelectorAll('li')].find((li) => textOf(li).includes(CASE_WORDS[item.id]));
      expect(textOf(row), item.id).toBe(CASE_WORDS[item.id]);
    }

    current.clipboard = stubClipboard();
    await click(buttonNamed('Copy summary'));
    await settle(10);
    const text = current.clipboard.writeText.mock.calls[0][0];
    for (const item of cases) {
      const line = text.split('\n').find((l) => l.includes(item.id));
      expect(line, item.id).toBe(`- ${CASE_WORDS[item.id]} (${item.id})`);
    }
  });

  // @spec RPT-BRIEF-013
  it('names a recurrence case as "{flag code} case, {program name}, routed {date}", with no case ID on the page and the ID in the copied text', async () => {
    await openBrief();
    const needs = section('summary-strip').querySelector('[data-section="needs-attention"]');
    const cases = NEEDS_ATTENTION_ITEMS.filter((item) => item.entityType === 'recurrenceCase');
    for (const item of cases) expect(textOf(needs)).toContain(CASE_WORDS[item.id]);
    for (const item of cases) expect(textOf(main()), 'no raw case ID on the page').not.toContain(item.id);

    current.clipboard = stubClipboard();
    await click(buttonNamed('Copy summary'));
    await settle(10);
    const text = current.clipboard.writeText.mock.calls[0][0];
    for (const item of cases) expect(text).toContain(`${CASE_WORDS[item.id]} (${item.id})`);
  });

  // @spec RPT-BRIEF-009
  it('shows "and <n> more" linking to the drill view of the first priority cut', async () => {
    await openBrief();
    const needs = section('summary-strip').querySelector('[data-section="needs-attention"]');
    const more = [...needs.querySelectorAll('a')].find((a) => /and 2 more/.test(textOf(a)));
    expect(more, '"and 2 more"').toBeTruthy();
    expect(more.getAttribute('href')).toBe(MORE_HREF);
  });

  // @spec RPT-BRIEF-010
  it('reads "Nothing needs attention now" when every source loaded and none yields an item', async () => {
    await openBrief({ data: () => briefData({ needsAttention: { items: [], more: 0, moreHref: null, errors: [] } }) });
    const needs = section('summary-strip').querySelector('[data-section="needs-attention"]');
    expect(textOf(needs)).toContain('Nothing needs attention now');
    expect(needs.querySelectorAll('a')).toHaveLength(0);
  });

  // @spec RPT-BRIEF-010
  it('shows a failed source\'s error instead of claiming nothing needs attention', async () => {
    const error = { code: 'METRIC_FAILED', message: 'This figure could not be computed.', details: { requestId: 'req-needs-attention-9' } };
    await openBrief({ data: () => briefData({ needsAttention: { items: [], more: 0, moreHref: null, errors: [{ source: 'recurrence_routed', error }] } }) });
    const needs = section('summary-strip').querySelector('[data-section="needs-attention"]');
    expect(textOf(needs)).not.toContain('Nothing needs attention now');
    expect(textOf(needs)).toContain(error.message);
    expect(textOf(needs)).toContain('req-needs-attention-9');
  });
});

describe('Copy summary', () => {
  // @spec RPT-BRIEF-014
  it('copies the brief as plain text with record IDs and no links, and confirms with a toast', async () => {
    await openBrief();
    current.clipboard = stubClipboard();
    const button = buttonNamed('Copy summary');
    expect(button, 'the Copy summary button').toBeTruthy();
    await click(button);
    await settle(10);

    expect(current.clipboard.writeText).toHaveBeenCalledTimes(1);
    const text = current.clipboard.writeText.mock.calls[0][0];
    expect(typeof text).toBe('string');
    const data = briefData();
    expect(text).toContain('Groundline');
    expect(text).toContain(ORGANIZATION_NAME);
    expect(text).toContain('Sep 28 to Oct 4, 2026 (Eastern Time)');
    expect(text).toContain(BOTTOM_LINE);
    for (const item of NEEDS_ATTENTION_ITEMS) {
      expect(text).toContain(item.id);
      // A case item carries no reason in the copied text either (RPT-BRIEF-020).
      if (item.entityType === 'recurrenceCase') expect(text).not.toContain(item.reason);
      else expect(text).toContain(item.reason);
    }
    expect(text).toMatch(/and 2 more/);
    for (const { headline } of data.chartHeadlines) expect(text).toContain(headline);
    for (const { label } of data.breachReasons) expect(text).toContain(label);
    expect(text).not.toMatch(/#\/|https?:\/\/|<a\b|\]\(/);
    expect(text).not.toMatch(/<[a-z][^>]*>/i);

    const toasts = [...document.querySelectorAll('[role="status"]')].map(textOf);
    expect(toasts.some((t) => /copied/i.test(t)), `toasts: ${JSON.stringify(toasts)}`).toBe(true);
  });
});

describe('top breach reasons with none in the period', () => {
  // The list counts closed Noncompliant attempts only (`sla.breaches_by_category`), so its empty line names that
  // scope beside the summary strip's "Including open breaches" tick.
  // @spec RPT-BRIEF-018
  it('reads "No closed breaches in this period"', async () => {
    await openBrief({ data: (body) => ({ ...briefData({ preset: body.preset ?? PERIOD.preset }), breachReasons: [] }) });
    expect(textOf(section('breach-reasons'))).toContain('No closed breaches in this period');
  });

  // @spec RPT-BRIEF-018
  it('writes "No closed breaches in this period" in the copied text', async () => {
    await openBrief({ data: (body) => ({ ...briefData({ preset: body.preset ?? PERIOD.preset }), breachReasons: [] }) });
    current.clipboard = stubClipboard();
    await click(buttonNamed('Copy summary'));
    await settle(10);
    expect(current.clipboard.writeText).toHaveBeenCalledTimes(1);
    expect(current.clipboard.writeText.mock.calls[0][0]).toContain('No closed breaches in this period');
  });
});
