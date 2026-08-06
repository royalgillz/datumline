// App-level tests for the Care Navigator context strip in `coach` mode
// (build slice 6, sub-slice 6b, area B7): src/evaluation/ContextStrip.jsx
// (`ContextStrip({ evaluation, role })`, 5c), mounted by EvaluationPage.jsx
// above the coaching panel when the assigned Operational Personnel user
// opens an `assigned_ops` evaluation, and never in `verify` mode (decision
// G141 in docs/research/slice6/decisions-6.md). Covered here: placement at
// the top of the right column at 1024 px and wider and, below 1024 px, the
// one-column order header, banner area, stage stepper, strip, action panel
// section, record; the careNavigatorContext query on entering coach mode
// (and its other triggers in coach mode); the `own_evaluations` note; the
// open recurrence cases row left out for Operational Personnel with no
// recurrence read; no strip and no query in verify mode.
//
// Staged under tests/_pending/slice6/unit/evaluation/; the 6b pre-flight
// moves it by removing the `_pending/slice6/` segment (G147), so the imports
// and vi.mock paths below are relative to tests/unit/evaluation/.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Care
// Navigator context strip; Layout: below 1024 px the strip precedes the
// action panel section; Build Slices row 6), the reporting design (the
// careNavigatorContext query: Operational Personnel get `basis:
// "own_evaluations"`, RPT-CONTEXT-004), the recurrence design (Care Navigator
// context strip, Roles: no recurrence row for QAS and Operational Personnel)
// and docs/research/slice6/slice6-plan.json (6b B7). The review-mode half is
// ContextStrip.test.jsx and context-strip-recurrence.test.jsx (5c), whose
// fixtures and DOM contract this file follows.
//
// DOM contract: the strip is a `section` named by its heading "{Care
// Navigator name}: recent context"; its rows are `section`s named "Score
// trend", "Open recurrence cases" and "Earlier coaching on these rubrics";
// the coaching panel is the `data-shortcut-region` element holding the h2
// "Coaching for {Care Navigator}"; the verification panel the one holding
// the h2 "Verify coaching"; the tabs are a tablist in main; an unknown
// `focus` key puts "The link pointed to a section that does not exist." in
// the banner area.
//
// The App is the black box (tests/helpers/ui/evaluation-projections.js
// openEvaluationPage), fake timers at START_ISO (Thursday 2026-10-08 12:00
// EDT); the strip's reads answer from this file's mutable responders,
// installed on every fake API through the createFakeApi mock below.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is
// fictional.

import { act, cleanup, fireEvent, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { advance, reply, replyError, START_ISO, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { CN_OTHER_ID } from '../../helpers/server/eval-domain-fixtures.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import { coachEntries, coachingAssigned, coachingDelivered, verifyEntries } from '../../helpers/ui/coaching-projections.js';
import {
  careNavigatorRecord,
  closeEvaluationPage,
  CN_ID,
  EVAL_ID,
  mainRegion,
  openEvaluationPage,
  PEOPLE,
  precedes,
  scoredContent,
  squash,
  stageStepper,
} from '../../helpers/ui/evaluation-projections.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const CONTEXT_PATH = '/api/reports/queries/careNavigatorContext';
const CASES_PATH = '/api/recurrence-cases';

// The strip's reads answer through these, set per test.
const strip = vi.hoisted(() => ({ context: null, cases: null }));

// Every fake API of this file answers the strip's reads and the program SLA configuration read the panels' effect summaries make (G121).
vi.mock('../../helpers/server/boot-fake-api.js', async (importOriginal) => {
  const actual = await importOriginal();
  const { PROGRAM_SLA_CONFIG: config } = await import('../../helpers/server/sla-close-fixtures.js');
  return {
    ...actual,
    createFakeApi(...args) {
      const fake = actual.createFakeApi(...args);
      fake.on('GET', '/api/program-sla-configs', () =>
        actual.reply(200, { data: [{ ...config, programCode: 'HAVEN' }], meta: { storeEpoch: actual.STORE_EPOCH, storeRev: 42, nextCursor: null } }),
      );
      fake.on('POST', '/api/reports/queries/careNavigatorContext', (request) => strip.context(request));
      fake.on('GET', '/api/recurrence-cases', (request) => strip.cases(request));
      return fake;
    },
  };
});

// ---------------------------------------------------------------------------
// Fixtures

const CN_NAME = 'Test Navigator One';
const OTHER_CN_NAME = 'Test Navigator Two';
const NOTE = 'Based on evaluations assigned to you now or closed with your accepted coaching.';
const UNKNOWN_SECTION = 'The link pointed to a section that does not exist.';

// The 8-week trend window: Mondays from Aug 17 to Oct 5, 2026 (START_ISO is Thursday Oct 8).
const WEEKS = Array.from({ length: 8 }, (_, i) => new Date(Date.parse('2026-08-17T00:00:00Z') + i * 7 * 86400000).toISOString().slice(0, 10));
const TREND = Object.freeze([81, 80.2, null, 79.5, 78.1, 77, 76.5, null]);

/** A weekly `quality.avg_score` MetricValue for the week starting `fromDate`. */
function weekPoint(fromDate, value) {
  const toDate = new Date(Date.parse(`${fromDate}T00:00:00Z`) + 6 * 86400000).toISOString().slice(0, 10);
  const n = value === null ? 0 : 4;
  return {
    key: 'quality.avg_score',
    params: { careNavigatorId: CN_ID },
    unit: 'score',
    value,
    n,
    display: value === null ? 'No data' : `${value.toFixed(1)} (n = ${n})`,
    smallSample: false,
    excluded: {},
    comparison: null,
    basis: { population: 'counted_evaluations', periodBasis: 'encounter_date', fromDate, toDate, programCodes: ['HAVEN'], timezoneRule: 'program' },
    timeDependent: false,
    asOfIso: START_ISO,
    definitionVersion: 1,
  };
}

/** A careNavigatorContext `data` body; Operational Personnel get `own_evaluations` (RPT-CONTEXT-004). */
function contextData({ basis = 'own_evaluations' } = {}) {
  return {
    careNavigatorId: CN_ID,
    programCode: 'HAVEN',
    asOfIso: START_ISO,
    basis,
    trend: { window: { fromWeek: WEEKS[0], toWeek: WEEKS[7] }, points: TREND.map((v, i) => weekPoint(WEEKS[i], v)), coachingMarkers: [] },
    earlierCoaching: [{ evaluationId: 'EV-1009', rubricCodes: ['L2'], outcome: 'accepted_first_pass', returnCount: 0, lastAtIso: '2026-09-30T17:00:00.000Z' }],
    totalEarlierCoaching: 1,
  };
}

const contextOk = (data = contextData()) => reply(200, { data, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } });
const contextFailure = () => replyError(500, 'INTERNAL', 'The figures could not be computed.', { requestId: 'req-ctx-coach-0001' });
const noCases = () => reply(200, { data: [], meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null } });

/** `assigned_ops` read by the assigned Operational Personnel user: `coach` mode. */
const coachRecord = (overrides = {}) => coachingAssigned({ version: 7, allowedActions: coachEntries(), ...overrides });
/** `coaching_delivered` read by the QA Lead: `verify` mode. */
const verifyRecord = (overrides = {}) => coachingDelivered({ version: 7, allowedActions: verifyEntries(), ...overrides });

// ---------------------------------------------------------------------------
// Harness

let page;

beforeEach(() => {
  resetBrowserState();
  strip.context = () => contextOk();
  strip.cases = () => noCases();
});

afterEach(() => {
  closeEvaluationPage();
  cleanup();
  vi.restoreAllMocks();
  page = undefined;
});

async function open({ record = coachRecord(), role = 'ops_personnel', width = 1280, query = '' } = {}) {
  setViewportWidth(width);
  page = await openEvaluationPage({ role, records: [record], careNavigators: [careNavigatorRecord(CN_NAME)], hash: `#/evaluations/${record.id}${query}` });
  await settle(40);
  return page;
}

const contextRequests = () => page.fake.requestsTo('POST', CONTEXT_PATH);
const caseReads = () => page.fake.requests.filter((r) => r.method === 'GET' && r.path.startsWith(CASES_PATH));

function stripRoot(name = CN_NAME) {
  return within(mainRegion()).queryByRole('region', { name: `${name}: recent context` });
}

function anyStrip() {
  return within(mainRegion()).queryByRole('region', { name: /: recent context$/ });
}

function row(name) {
  const root = stripRoot();
  return root ? within(root).queryByRole('region', { name }) : null;
}

function regionWithHeading(test) {
  const heading = [...document.querySelectorAll('h2')].find((h) => test(squash(h.textContent)));
  return heading?.closest('[data-shortcut-region]') ?? null;
}

const coachingPanel = () => regionWithHeading((t) => t.startsWith(squash('Coaching for ')));
const verificationPanel = () => regionWithHeading((t) => t === squash('Verify coaching'));

async function click(element) {
  await act(async () => {
    fireEvent.click(element);
  });
  await settle(20);
}

async function passTime(ms) {
  await act(async () => {
    await advance(ms);
  });
  await settle(20);
}

/** Elements with text that lie strictly between `a` and `b` in document order, outside both. */
function textBetween(a, b) {
  return [...document.body.querySelectorAll('*')].filter(
    (el) => precedes(a, el) && precedes(el, b) && !a.contains(el) && !el.contains(b) && !el.contains(a) && squash(el.textContent) !== '' && el.children.length === 0,
  );
}

function lowestCommonAncestor(a, b) {
  let node = a?.parentElement ?? null;
  while (node && !node.contains(b)) node = node.parentElement;
  return node;
}

// ---------------------------------------------------------------------------

describe('placement in coach mode', () => {
  // @spec UI-PAGE-CONTEXT-001
  it('at 1024 px and wider, sits at the top of the right column directly above the coaching panel and outside it', async () => {
    await open({ width: 1280 });
    const root = stripRoot();
    const panel = coachingPanel();
    expect(root, 'the context strip').not.toBeNull();
    expect(panel, 'the coaching panel').not.toBeNull();

    expect(panel.contains(root)).toBe(false);
    expect(root.contains(panel)).toBe(false);
    expect(precedes(root, panel)).toBe(true);
    expect(textBetween(root, panel).map((el) => el.textContent)).toEqual([]);

    // In the right column (the one that holds the panel, not the record), with nothing shown above it there.
    const summary = mainRegion().querySelector('#summary');
    expect(summary, 'the record summary section').not.toBeNull();
    const columns = lowestCommonAncestor(summary, panel);
    const right = [...columns.children].find((child) => child.contains(panel));
    expect(right.contains(root)).toBe(true);
    expect(right.contains(summary)).toBe(false);
    const above = [...right.querySelectorAll('*')].filter((el) => precedes(el, root) && !el.contains(root) && squash(el.textContent) !== '');
    expect(above.map((el) => el.textContent)).toEqual([]);
  });

  // @spec UI-PAGE-CONTEXT-001, UI-PAGE-LAYOUT-004
  it('below 1024 px, renders one column: header, banner area, stage stepper, the strip, the coaching panel, then the record', async () => {
    // An unknown focus key puts its note in the banner area.
    await open({ width: 1023, query: '?focus=no_such_section' });
    const h1 = within(mainRegion()).getByRole('heading', { level: 1 });
    const banner = within(mainRegion()).getByText(UNKNOWN_SECTION, { exact: false });
    const stepper = stageStepper();
    const root = stripRoot();
    const panel = coachingPanel();
    const tabs = within(mainRegion()).getByRole('tablist');
    const summary = mainRegion().querySelector('#summary');
    expect(stepper, 'the stage stepper').not.toBeNull();
    expect(root, 'the context strip').not.toBeNull();
    expect(panel, 'the coaching panel').not.toBeNull();
    expect(precedes(h1, banner), 'header before the banner area').toBe(true);
    expect(precedes(banner, stepper), 'banner area before the stepper').toBe(true);
    expect(precedes(stepper, root), 'stepper before the strip').toBe(true);
    expect(precedes(root, panel), 'strip before the action panel').toBe(true);
    expect(textBetween(root, panel).map((el) => el.textContent), 'directly before the action panel section').toEqual([]);
    expect(precedes(panel, tabs), 'action panel before the record tabs').toBe(true);
    expect(precedes(panel, summary), 'action panel before the record').toBe(true);
  });

  // @spec UI-PAGE-CONTEXT-001, UI-PAGE-CONTEXT-015
  it('is not shown in verify mode above the verification panel, and no query is sent there (G141)', async () => {
    await open({ role: 'qa_lead', record: verifyRecord() });
    expect(verificationPanel(), 'the verification panel').not.toBeNull();
    expect(anyStrip()).toBeNull();
    expect(mainRegion().textContent).not.toMatch(/recent context/);
    expect(contextRequests()).toHaveLength(0);
    expect(caseReads()).toHaveLength(0);
  });

  // @spec UI-PAGE-LAYOUT-004
  it('below 1024 px in verify mode, leaves the strip out of the one-column order', async () => {
    await open({ role: 'qa_lead', record: verifyRecord(), width: 1023 });
    const panel = verificationPanel();
    expect(panel).not.toBeNull();
    expect(anyStrip()).toBeNull();
    expect(precedes(stageStepper(), panel)).toBe(true);
    expect(precedes(panel, mainRegion().querySelector('#summary'))).toBe(true);
  });
});

describe('the careNavigatorContext query in coach mode', () => {
  // @spec UI-PAGE-CONTEXT-015
  it('sends { evaluationId } of the evaluation shown, once, when the page opens in coach mode', async () => {
    await open();
    expect(coachingPanel()).not.toBeNull();
    const sent = contextRequests();
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toEqual({ evaluationId: EVAL_ID });
  });

  // @spec UI-PAGE-CONTEXT-015
  it('is sent when the page enters coach mode from read mode', async () => {
    const before = coachRecord({ allowedActions: [] });
    await open({ record: before });
    expect(coachingPanel()).toBeNull();
    expect(anyStrip()).toBeNull();
    expect(contextRequests()).toHaveLength(0);

    await page.replaceRecord(coachRecord({ version: before.version + 1 }));
    expect(coachingPanel()).not.toBeNull();
    expect(stripRoot()).not.toBeNull();
    expect(contextRequests().length).toBeGreaterThanOrEqual(1);
    expect(contextRequests().at(-1).body).toEqual({ evaluationId: EVAL_ID });
  });

  // @spec UI-PAGE-CONTEXT-015
  it('is sent again when a live change ref for evaluations arrives', async () => {
    const record = coachRecord();
    await open({ record });
    expect(contextRequests()).toHaveLength(1);
    await page.replaceRecord({ ...record, version: record.version + 1 });
    await passTime(2000);
    expect(contextRequests()).toHaveLength(2);
    expect(contextRequests().at(-1).body).toEqual({ evaluationId: EVAL_ID });
  });

  // @spec UI-PAGE-CONTEXT-015
  it("is sent again as soon as the evaluation's Care Navigator changes", async () => {
    const record = coachRecord();
    await open({ record });
    expect(contextRequests()).toHaveLength(1);
    await page.replaceRecord(coachRecord({ version: record.version + 1, content: scoredContent({ careNavigatorId: CN_OTHER_ID, careNavigatorNameSnapshot: OTHER_CN_NAME }) }));
    expect(contextRequests().length).toBeGreaterThanOrEqual(2);
    expect(contextRequests().at(-1).body).toEqual({ evaluationId: EVAL_ID });
    expect(stripRoot(OTHER_CN_NAME), 'the heading names the new Care Navigator').not.toBeNull();
  });

  // @spec UI-PAGE-CONTEXT-015
  it('is sent again on Retry after a failure', async () => {
    strip.context = () => contextFailure();
    await open();
    expect(contextRequests()).toHaveLength(1);
    strip.context = () => contextOk();
    await click(within(row('Score trend')).getByRole('button', { name: 'Retry' }));
    expect(contextRequests()).toHaveLength(2);
    expect(within(row('Score trend')).queryByRole('button', { name: 'Retry' })).toBeNull();
  });
});

describe('what the Operational Personnel user sees', () => {
  // @spec UI-PAGE-CONTEXT-012
  it('shows the own-evaluations note under the heading when the query answers basis own_evaluations', async () => {
    await open();
    const root = stripRoot();
    const note = within(root).getByText(NOTE);
    const heading = within(root).getByRole('heading', { name: `${CN_NAME}: recent context` });
    expect(precedes(heading, note)).toBe(true);
    expect(precedes(note, row('Score trend'))).toBe(true);
  });

  // @spec UI-PAGE-CONTEXT-012
  it('shows no note when the query answers basis program', async () => {
    strip.context = () => contextOk(contextData({ basis: 'program' }));
    await open();
    expect(stripRoot().textContent).not.toContain('Based on evaluations assigned to you');
  });

  // @spec RECUR-UI-029
  it('omits the open recurrence cases row entirely, with no recurrence read and no empty state', async () => {
    await open();
    const root = stripRoot();
    expect(root, 'the strip itself is shown').not.toBeNull();
    expect(row('Score trend')).not.toBeNull();
    expect(row('Earlier coaching on these rubrics')).not.toBeNull();
    expect(row('Open recurrence cases')).toBeNull();
    expect(caseReads()).toHaveLength(0);
    expect(root.textContent).not.toMatch(/recurrence/i);
    expect(root.textContent).not.toMatch(/No open recurrence cases/);

    // Still none after a live change ref refetches the strip.
    await page.replaceRecord(coachRecord({ version: 8 }));
    await passTime(2000);
    expect(row('Open recurrence cases')).toBeNull();
    expect(caseReads()).toHaveLength(0);
  });
});

// The signed-in Operational Personnel user is the fixtures' assigned user, so the page opens in coach mode.
describe('fixture check', () => {
  it('assigns the fixtures to the Operational Personnel user the tests sign in as', () => {
    expect(coachRecord().assignedOpsUserId).toBe(PEOPLE.ops_personnel.id);
  });
});
