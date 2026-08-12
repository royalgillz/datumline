// App-level tests for the Care Navigator context strip on the evaluation page
// (build slice 5, sub-slice 5c, area A4): src/evaluation/ContextStrip.jsx
// (`ContextStrip({ evaluation, role })`), mounted by EvaluationPage.jsx above
// the review decision panel in `review` mode and never inside the shared
// action panel. This file covers the strip's placement, heading and profile
// link, the Hide context / Show context toggle remembered under
// `groundline:cnContext`, the careNavigatorContext query (its body, when it
// is sent, and its live refetch through RPT's useReportQuery), the score
// trend row (the Sparkline mapping, accessible name, window and latest
// average, the empty text), the earlier coaching row (entries, order, cap,
// labels, View all, the two empty texts), the `own_evaluations` note, the
// per-row loading and error states with Retry while the review panel stays
// usable, and the absence of MRN, rank and comparisons. The open recurrence
// cases row and the strip's role branches are in
// context-strip-recurrence.test.jsx.
//
// Staged under tests/_pending/unit/evaluation/; the 5c pre-flight moves it
// unchanged to tests/unit/evaluation/, so the imports and vi.mock paths
// below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Care
// Navigator context strip; Layout: below 1024 px the strip precedes the
// action panel section), docs/intent/reporting/reporting-design.md (the
// careNavigatorContext query and RPT-CONTEXT-007 and 009) and decision G131
// in docs/research/slice5/decisions-5.md (the strip calls careNavigatorContext
// through useReportQuery and refetches on `evaluations` change refs;
// UI-PAGE-CONTEXT-012 is built and unit-tested now with a fixture response,
// its marker waits for slice 6).
//
// DOM contract the tests rely on:
//   - Design-fixed: the heading text "{Care Navigator name}: recent context"
//     with the name a link to #/care-navigators/{id}; the toggle buttons
//     "Hide context" and "Show context"; the row texts, the empty texts and
//     "View all on the profile" as the design writes them; the review panel
//     root carries `data-shortcut-region` and holds the h2 "Review decision"
//     with its action radios named by their ACTION_LABELS label (5b).
//   - Contract choices where the design leaves the detail open: the strip is
//     a `section` named by its heading (a region "{name}: recent context");
//     each row is a `section` named by its row title (regions "Score trend",
//     "Open recurrence cases" and "Earlier coaching on these rubrics") that
//     the strip removes while hidden; earlier coaching entries are list
//     items; a loading row holds a Skeleton (`data-slot="skeleton"`) or a
//     Spinner (`data-slot="spinner"`) or the word "Loading"; a failed row
//     holds a "Retry" button.
//
// The App is the black box (tests/helpers/ui/evaluation-projections.js
// openEvaluationPage), fake timers at START_ISO (Thursday 2026-10-08 12:00
// EDT); the strip's two reads answer from this file's mutable responders,
// installed on every fake API through the createFakeApi mock below.
//
// Vitest project 'ui' (jsdom). Test data only: every name, MRN and ID is
// fictional.

import { act, cleanup, fireEvent, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ACTION_LABELS, EARLIER_COACHING_OUTCOME_LABELS } from '../../../src/ui/labels.js';
import { advance, deferred, reply, replyError, START_ISO, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { CN_OTHER_ID, result } from '../../helpers/server/eval-domain-fixtures.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import {
  careNavigatorRecord,
  closedRecord,
  closeEvaluationPage,
  CN_ID,
  EVAL_ID,
  mainRegion,
  openEvaluationPage,
  precedes,
  scoredContent,
  squash,
  stageStepper,
  submittedForReview,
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

// The strip's two reads answer through these, set per test.
const strip = vi.hoisted(() => ({ context: null, cases: null }));

// Every fake API of this file answers the strip's two reads and the program SLA configuration read the review panel's effect summary makes (G121).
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

// Every Sparkline the page renders, with its props (UI-PAGE-CONTEXT-006 fixes the mapping into Sparkline).
const sparkline = vi.hoisted(() => ({ calls: [] }));
vi.mock('../../../src/ui/charts/Sparkline.jsx', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    Sparkline: (props) => {
      sparkline.calls.push(props);
      return actual.Sparkline(props);
    },
  };
});

// ---------------------------------------------------------------------------
// Fixtures

const CN_NAME = 'Test Navigator One';
const OTHER_CN_NAME = 'Test Navigator Two';
const CLOSE = ACTION_LABELS.closeNotEscalated;
const STORAGE_KEY = 'groundline:cnContext';
const MRN = 'TST-0042-7781';

// The 8-week trend window: Mondays from Aug 17 to Oct 5, 2026 (START_ISO is Thursday Oct 8).
const WEEKS = Array.from({ length: 8 }, (_, i) => new Date(Date.parse('2026-08-17T00:00:00Z') + i * 7 * 86400000).toISOString().slice(0, 10));
const WINDOW = Object.freeze({ fromWeek: WEEKS[0], toWeek: WEEKS[7] });
// First non-empty 81.0, latest non-empty 76.5 (week 7; week 8 is empty), a gap in week 3, a small sample in week 4.
const TREND = Object.freeze([81, 80.2, null, 79.5, 78.1, 77, 76.5, null]);
const SMALL = Object.freeze([false, false, false, true, false, false, false, false]);
const MARKER = Object.freeze({ closureId: 'CLS-T-0001', evaluationId: 'EV-1007', dateKey: '2026-09-16', weekKey: '2026-09-14' });
const TREND_NAME = 'Weekly average score, 8 weeks to the week of Oct 5: 81.0% to 76.5%. Coaching accepted Sep 16.';

/** A weekly `quality.avg_score` MetricValue for the week starting `fromDate`. */
function weekPoint(fromDate, value, smallSample = false) {
  const toDate = new Date(Date.parse(`${fromDate}T00:00:00Z`) + 6 * 86400000).toISOString().slice(0, 10);
  const n = value === null ? 0 : smallSample ? 2 : 4;
  return {
    key: 'quality.avg_score',
    params: { careNavigatorId: CN_ID },
    unit: 'score',
    value,
    n,
    display: value === null ? 'No data' : `${value.toFixed(1)} (n = ${n})`,
    smallSample,
    excluded: {},
    comparison: null,
    basis: { population: 'counted_evaluations', periodBasis: 'encounter_date', fromDate, toDate, programCodes: ['HAVEN'], timezoneRule: 'program' },
    timeDependent: false,
    asOfIso: START_ISO,
    definitionVersion: 1,
  };
}

// Out of order and six long: the strip shows the five newest, newest first.
const EARLIER = Object.freeze([
  { evaluationId: 'EV-1004', rubricCodes: ['L2'], outcome: 'accepted_first_pass', returnCount: 0, lastAtIso: '2026-09-02T17:00:00.000Z' },
  { evaluationId: 'EV-1009', rubricCodes: ['L2', 'L3'], outcome: 'accepted_after_return', returnCount: 1, lastAtIso: '2026-09-30T17:00:00.000Z' },
  { evaluationId: 'EV-1006', rubricCodes: ['L2'], outcome: 'in_progress', returnCount: 0, lastAtIso: '2026-09-23T17:00:00.000Z' },
  { evaluationId: 'EV-1002', rubricCodes: ['L2'], outcome: 'ended_by_reopening', returnCount: 1, lastAtIso: '2026-08-19T17:00:00.000Z' },
  { evaluationId: 'EV-1007', rubricCodes: ['L2'], outcome: 'accepted_first_pass', returnCount: 0, lastAtIso: '2026-09-16T17:00:00.000Z' },
  { evaluationId: 'EV-1003', rubricCodes: ['L2'], outcome: 'accepted_first_pass', returnCount: 0, lastAtIso: '2026-08-26T17:00:00.000Z' },
]);
const SHOWN_EARLIER = Object.freeze([
  ['EV-1009', /Sep 30/],
  ['EV-1006', /Sep 23/],
  ['EV-1007', /Sep 16/],
  ['EV-1004', /Sep 2\b/],
  ['EV-1003', /Aug 26/],
]);

/** A careNavigatorContext `data` body. */
function contextData({ values = TREND, basis = 'program', earlierCoaching = EARLIER, totalEarlierCoaching = 7, coachingMarkers = [MARKER] } = {}) {
  return {
    careNavigatorId: CN_ID,
    programCode: 'HAVEN',
    asOfIso: START_ISO,
    basis,
    trend: { window: WINDOW, points: values.map((v, i) => weekPoint(WEEKS[i], v, SMALL[i])), coachingMarkers },
    earlierCoaching: earlierCoaching.map((e) => ({ ...e, rubricCodes: [...e.rubricCodes] })),
    totalEarlierCoaching,
  };
}

const contextOk = (data = contextData()) => reply(200, { data, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } });
const contextFailure = () => replyError(500, 'INTERNAL', 'The figures could not be computed.', { requestId: 'req-ctx-0001' });
const noCases = () => reply(200, { data: [], meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null } });

function entry(action, requires = {}, minLength = null) {
  return {
    action,
    requires: { reason: false, comment: false, instructions: false, breach: false, duplicateAcknowledgement: false, nextStageOwner: false, returnReasonCodes: false, ...requires },
    minLength,
  };
}

const REVIEW_ACTIONS = Object.freeze([
  entry('closeNotEscalated'),
  entry('returnForRework', { reason: true, returnReasonCodes: true }),
  entry('assignToOperations', { instructions: true }),
]);

/** Submitted for review with the QA Lead's review actions (the page is in `review` mode). L2 is rated 2. */
function reviewRecord(overrides = {}) {
  return submittedForReview({ effectiveSeverity: 'medium', allowedActions: REVIEW_ACTIONS.map((e) => structuredClone(e)), ...overrides });
}

/** Content whose current record rates no rubric 1 or 2. */
const noLowContent = () => scoredContent({ results: { L1: result(5), L2: result(4), L3: result(4) }, flags: {} });

// ---------------------------------------------------------------------------
// Harness

let page;

beforeEach(() => {
  resetBrowserState();
  sparkline.calls.length = 0;
  strip.context = () => contextOk();
  strip.cases = () => noCases();
});

afterEach(() => {
  closeEvaluationPage();
  cleanup();
  vi.restoreAllMocks();
  page = undefined;
});

async function openReview({ record = reviewRecord(), role = 'qa_lead', width = 1280 } = {}) {
  setViewportWidth(width);
  page = await openEvaluationPage({ role, records: [record], careNavigators: [careNavigatorRecord(CN_NAME)] });
  await settle(40);
  return page;
}

const contextRequests = () => page.fake.requestsTo('POST', CONTEXT_PATH);

function stripRoot(name = CN_NAME) {
  return within(mainRegion()).queryByRole('region', { name: `${name}: recent context` });
}

function row(name) {
  const root = stripRoot();
  return root ? within(root).queryByRole('region', { name }) : null;
}

const trendRow = () => row('Score trend');
const coachingRow = () => row('Earlier coaching on these rubrics');
const casesRow = () => row('Open recurrence cases');

function reviewPanel() {
  const heading = [...document.querySelectorAll('h2')].find((h) => h.textContent.trim() === 'Review decision');
  return heading?.closest('[data-shortcut-region]') ?? null;
}

function isDisabled(element) {
  return Boolean(element?.disabled) || element?.getAttribute('aria-disabled') === 'true';
}

function isLoading(element) {
  return Boolean(element?.querySelector('[data-slot="skeleton"], [data-slot="spinner"]')) || /Loading/i.test(element?.textContent ?? '');
}

const normal = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();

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

/** The review panel is operable: its Close, not escalated card is enabled and can be chosen. */
async function expectPanelUsable() {
  const panel = reviewPanel();
  expect(panel, 'the review decision panel').not.toBeNull();
  const card = within(panel).getByRole('radio', { name: new RegExp(`^${CLOSE}`) });
  expect(isDisabled(card)).toBe(false);
  await click(card);
  expect(card.checked === true || card.getAttribute('aria-checked') === 'true').toBe(true);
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

describe('placement', () => {
  // @spec UI-PAGE-CONTEXT-001, UI-PAGE-CONTEXT-002
  it('at 1024 px and wider, sits at the top of the right column directly above the review panel and outside it', async () => {
    await openReview({ width: 1280 });
    const root = stripRoot();
    const panel = reviewPanel();
    expect(root, 'the context strip').not.toBeNull();
    expect(panel, 'the review decision panel').not.toBeNull();

    // Outside the shared panel component, before it.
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

  // @spec UI-PAGE-CONTEXT-001
  it('below 1024 px, comes directly before the action panel section, after the stepper and before the record', async () => {
    await openReview({ width: 1023 });
    const root = stripRoot();
    const panel = reviewPanel();
    expect(root).not.toBeNull();
    expect(panel).not.toBeNull();
    expect(precedes(stageStepper(), root)).toBe(true);
    expect(precedes(root, panel)).toBe(true);
    expect(textBetween(root, panel).map((el) => el.textContent)).toEqual([]);
    expect(precedes(panel, mainRegion().querySelector('#summary'))).toBe(true);
  });

  // @spec UI-PAGE-CONTEXT-001, UI-PAGE-CONTEXT-015
  it('is not shown in read mode, and no query is sent there', async () => {
    await openReview({ record: closedRecord() });
    expect(stripRoot()).toBeNull();
    expect(mainRegion().textContent).not.toMatch(/recent context/);
    expect(contextRequests()).toHaveLength(0);
    expect(page.fake.requestsTo('GET', CASES_PATH)).toHaveLength(0);
  });
});

describe('heading and toggle', () => {
  // @spec UI-PAGE-CONTEXT-003
  it('reads "{name}: recent context" with the name linked to the Care Navigator profile', async () => {
    await openReview();
    const root = stripRoot();
    const heading = within(root).getByRole('heading', { name: `${CN_NAME}: recent context` });
    const link = within(heading).getByRole('link', { name: CN_NAME });
    expect(link.getAttribute('href')).toBe(`#/care-navigators/${CN_ID}`);
  });

  // @spec UI-PAGE-CONTEXT-004
  it('is shown by default, hides and shows again, and remembers the choice under groundline:cnContext', async () => {
    await openReview();
    expect(trendRow()).not.toBeNull();
    await click(within(stripRoot()).getByRole('button', { name: 'Hide context' }));
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('hidden');
    expect(stripRoot(), 'the heading stays').not.toBeNull();
    expect(trendRow()).toBeNull();
    expect(coachingRow()).toBeNull();
    expect(casesRow()).toBeNull();

    await click(within(stripRoot()).getByRole('button', { name: 'Show context' }));
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('shown');
    expect(trendRow()).not.toBeNull();
    expect(coachingRow()).not.toBeNull();
  });

  // @spec UI-PAGE-CONTEXT-004
  it('opens hidden when the stored choice is hidden', async () => {
    window.localStorage.setItem(STORAGE_KEY, 'hidden');
    await openReview();
    expect(within(stripRoot()).getByRole('button', { name: 'Show context' })).toBeTruthy();
    expect(within(stripRoot()).queryByRole('button', { name: 'Hide context' })).toBeNull();
    expect(trendRow()).toBeNull();
  });

  // @spec UI-PAGE-CONTEXT-004
  it('is shown, and the toggle still works, when storage throws for its key', async () => {
    window.localStorage.setItem(STORAGE_KEY, 'hidden');
    const getItem = Storage.prototype.getItem;
    const setItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (key) {
      if (key === STORAGE_KEY) throw new DOMException('Blocked', 'SecurityError');
      return getItem.call(this, key);
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (key, value) {
      if (key === STORAGE_KEY) throw new DOMException('Blocked', 'SecurityError');
      return setItem.call(this, key, value);
    });
    await openReview();
    expect(trendRow(), 'shown when storage is unavailable').not.toBeNull();
    await click(within(stripRoot()).getByRole('button', { name: 'Hide context' }));
    expect(trendRow()).toBeNull();
    expect(within(stripRoot()).getByRole('button', { name: 'Show context' })).toBeTruthy();
  });
});

describe('the careNavigatorContext query', () => {
  // @spec UI-PAGE-CONTEXT-005, UI-PAGE-CONTEXT-015
  it('sends { evaluationId } of the evaluation shown, once, when the page opens in review mode', async () => {
    await openReview();
    const sent = contextRequests();
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toEqual({ evaluationId: EVAL_ID });
  });

  // @spec UI-PAGE-CONTEXT-015
  it('is sent when the page enters review mode from read mode', async () => {
    const before = reviewRecord({ allowedActions: [] });
    await openReview({ record: before });
    expect(stripRoot()).toBeNull();
    expect(contextRequests()).toHaveLength(0);

    await page.replaceRecord(reviewRecord({ version: before.version + 1 }));
    expect(stripRoot()).not.toBeNull();
    expect(contextRequests().length).toBeGreaterThanOrEqual(1);
    expect(contextRequests().at(-1).body).toEqual({ evaluationId: EVAL_ID });
  });

  // @spec UI-PAGE-CONTEXT-015, RPT-CONTEXT-009
  it('is sent again when a live change ref for evaluations arrives', async () => {
    const record = reviewRecord();
    await openReview({ record });
    expect(contextRequests()).toHaveLength(1);
    await page.replaceRecord({ ...record, version: record.version + 1 });
    await passTime(2000);
    expect(contextRequests().length).toBe(2);
    expect(contextRequests().at(-1).body).toEqual({ evaluationId: EVAL_ID });
  });

  // @spec UI-PAGE-CONTEXT-015
  it('is sent again as soon as the evaluation\'s Care Navigator changes, without waiting for the change-ref debounce', async () => {
    const record = reviewRecord();
    await openReview({ record });
    expect(contextRequests()).toHaveLength(1);
    const corrected = reviewRecord({
      version: record.version + 1,
      content: scoredContent({ careNavigatorId: CN_OTHER_ID, careNavigatorNameSnapshot: OTHER_CN_NAME }),
    });
    await page.replaceRecord(corrected);
    expect(contextRequests().length).toBeGreaterThanOrEqual(2);
    expect(contextRequests().at(-1).body).toEqual({ evaluationId: EVAL_ID });
    expect(stripRoot(OTHER_CN_NAME), 'the heading names the new Care Navigator').not.toBeNull();
  });

  // @spec UI-PAGE-CONTEXT-014, UI-PAGE-CONTEXT-015
  it('is sent again on Retry after a failure, and the rows fill on success', async () => {
    strip.context = () => contextFailure();
    await openReview();
    expect(contextRequests()).toHaveLength(1);
    strip.context = () => contextOk();
    await click(within(trendRow()).getByRole('button', { name: 'Retry' }));
    expect(contextRequests()).toHaveLength(2);
    expect(within(trendRow()).getByRole('img', { name: TREND_NAME })).toBeTruthy();
    expect(within(coachingRow()).queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(within(coachingRow()).getAllByRole('listitem')).toHaveLength(5);
  });
});

describe('score trend row', () => {
  // Two coachings accepted in one week gave two markers with one key, a React duplicate key and a dropped marker (walkthrough W2).
  // @spec UI-PAGE-CONTEXT-006
  it('merges the coaching markers of one week into one marker naming each accepted date', async () => {
    const second = { closureId: 'CLS-T-0002', evaluationId: 'EV-1008', dateKey: '2026-09-18', weekKey: MARKER.weekKey };
    strip.context = () => contextOk(contextData({ coachingMarkers: [MARKER, second] }));
    const errors = vi.spyOn(console, 'error');
    await openReview();
    const props = sparkline.calls.filter((p) => String(p.label ?? '').startsWith('Weekly average score')).at(-1);
    expect(props.markers).toEqual([{ key: MARKER.weekKey, label: 'Coaching accepted Sep 16, Sep 18' }]);
    expect(trendRow().querySelectorAll('[data-slot="sparkline-marker"]')).toHaveLength(1);
    expect(errors.mock.calls.some((args) => /same key/.test(String(args[0]))), 'no duplicate React key').toBe(false);
    errors.mockRestore();
  });

  // @spec UI-PAGE-CONTEXT-006, RPT-PERIOD-035
  it('renders a Sparkline of trend.points keyed by basis.fromDate, with gaps, small samples and the coaching marker on its week', async () => {
    await openReview();
    const calls = sparkline.calls.filter((p) => String(p.label ?? '').startsWith('Weekly average score'));
    expect(calls.length, 'the strip renders a Sparkline').toBeGreaterThan(0);
    const props = calls.at(-1);
    expect(props.points).toEqual(TREND.map((value, i) => ({ key: WEEKS[i], value, smallSample: SMALL[i] })));
    expect(props.markers).toEqual([{ key: MARKER.weekKey, label: expect.stringMatching(/Coaching accepted Sep 16/) }]);
    // Every marker key matches a point key.
    expect(props.points.map((p) => p.key)).toContain(props.markers[0].key);

    const row = trendRow();
    expect(row.querySelector('[data-slot="sparkline-small-sample"]'), 'the small-sample marker').not.toBeNull();
    expect(row.querySelectorAll('[data-slot="sparkline-marker"]')).toHaveLength(1);
    expect(normal(row.textContent)).toContain('8 weeks to the week of Oct 5');
    expect(normal(row.textContent)).toContain('76.5');
  });

  // @spec UI-PAGE-CONTEXT-007
  it('names the sparkline with the window, the first and latest non-empty averages and the accepted-coaching date', async () => {
    await openReview();
    const img = within(trendRow()).getByRole('img', { name: TREND_NAME });
    expect(img.getAttribute('aria-label')).toBe(TREND_NAME);
  });

  // @spec UI-PAGE-CONTEXT-008
  it('shows the no-counted-evaluations text when no point has a value', async () => {
    strip.context = () => contextOk(contextData({ values: Array(8).fill(null), coachingMarkers: [] }));
    await openReview();
    const row = trendRow();
    expect(within(row).getByText(`No counted evaluations for ${CN_NAME} in these 8 weeks.`)).toBeTruthy();
    expect(within(row).queryByRole('img')).toBeNull();
  });
});

describe('earlier coaching row', () => {
  // @spec UI-PAGE-CONTEXT-010
  it('lists the five newest entries newest first, each with its ID link, date, rubric codes and outcome label, and View all', async () => {
    await openReview();
    const row = coachingRow();
    const items = within(row).getAllByRole('listitem');
    expect(items).toHaveLength(SHOWN_EARLIER.length);
    SHOWN_EARLIER.forEach(([id, date], i) => {
      const source = EARLIER.find((e) => e.evaluationId === id);
      const item = items[i];
      const link = within(item).getByRole('link', { name: new RegExp(id) });
      expect(link.getAttribute('href')).toBe(`#/evaluations/${id}`);
      const text = normal(item.textContent);
      expect(text).toMatch(date);
      for (const code of source.rubricCodes) expect(text).toContain(code);
      expect(text).toContain(EARLIER_COACHING_OUTCOME_LABELS[source.outcome]);
    });
    expect(row.textContent).not.toContain('EV-1002');
    const viewAll = within(row).getByRole('link', { name: 'View all on the profile' });
    expect(viewAll.getAttribute('href')).toBe(`#/care-navigators/${CN_ID}`);
  });

  // @spec UI-PAGE-CONTEXT-010
  it('offers no View all when every earlier coaching entry is shown', async () => {
    const three = EARLIER.slice(0, 3);
    strip.context = () => contextOk(contextData({ earlierCoaching: three, totalEarlierCoaching: 3 }));
    await openReview();
    expect(within(coachingRow()).getAllByRole('listitem')).toHaveLength(3);
    expect(within(coachingRow()).queryByRole('link', { name: 'View all on the profile' })).toBeNull();
  });

  // @spec UI-PAGE-CONTEXT-011
  it('shows "No earlier coaching on these rubrics." when there is none and the record rates a rubric 1 or 2', async () => {
    strip.context = () => contextOk(contextData({ earlierCoaching: [], totalEarlierCoaching: 0 }));
    await openReview();
    const row = coachingRow();
    expect(within(row).getByText('No earlier coaching on these rubrics.')).toBeTruthy();
    expect(row.textContent).not.toContain('No low-rated rubrics on this evaluation');
    expect(within(row).queryAllByRole('listitem')).toHaveLength(0);
  });

  // @spec UI-PAGE-CONTEXT-017, RPT-CONTEXT-007
  it('shows "No low-rated rubrics on this evaluation" when the record rates no rubric 1 or 2', async () => {
    strip.context = () => contextOk(contextData({ earlierCoaching: [], totalEarlierCoaching: 0 }));
    await openReview({ record: reviewRecord({ content: noLowContent(), effectiveSeverity: 'meets_standard' }) });
    const row = coachingRow();
    expect(within(row).getByText('No low-rated rubrics on this evaluation')).toBeTruthy();
    expect(row.textContent).not.toContain('No earlier coaching on these rubrics.');
  });
});

describe('basis note', () => {
  // @spec UI-PAGE-CONTEXT-012
  it('shows the own-evaluations note under the heading when the query answers basis own_evaluations', async () => {
    strip.context = () => contextOk(contextData({ basis: 'own_evaluations' }));
    await openReview();
    const root = stripRoot();
    const note = within(root).getByText('Based on evaluations assigned to you now or closed with your accepted coaching.');
    const heading = within(root).getByRole('heading', { name: `${CN_NAME}: recent context` });
    expect(precedes(heading, note)).toBe(true);
    expect(precedes(note, trendRow())).toBe(true);
  });

  // @spec UI-PAGE-CONTEXT-012
  it('shows no note with basis program', async () => {
    await openReview();
    expect(stripRoot().textContent).not.toContain('Based on evaluations assigned to you');
  });
});

describe('loading and failure', () => {
  // @spec UI-PAGE-CONTEXT-013
  it('shows a loading state in the two rows the query feeds while it is pending, and the review panel stays usable', async () => {
    const gate = deferred();
    strip.context = () => gate;
    await openReview();
    expect(isLoading(trendRow())).toBe(true);
    expect(isLoading(coachingRow())).toBe(true);
    // The recurrence row has its own read, already answered.
    expect(isLoading(casesRow())).toBe(false);
    expect(casesRow().textContent).toMatch(/No open recurrence cases/);
    await expectPanelUsable();

    await act(async () => {
      gate.release(contextOk());
    });
    await settle(40);
    expect(isLoading(trendRow())).toBe(false);
    expect(within(trendRow()).getByRole('img', { name: TREND_NAME })).toBeTruthy();
  });

  // @spec UI-PAGE-CONTEXT-013
  it('shows a loading state in the Open recurrence cases row while the case list read is pending, and the review panel stays usable', async () => {
    const gate = deferred();
    strip.cases = () => gate;
    await openReview();
    expect(isLoading(casesRow())).toBe(true);
    // The context read has its own answer, already in.
    expect(isLoading(trendRow())).toBe(false);
    expect(isLoading(coachingRow())).toBe(false);
    await expectPanelUsable();

    await act(async () => {
      gate.release(noCases());
    });
    await settle(40);
    expect(isLoading(casesRow())).toBe(false);
    expect(casesRow().textContent).toMatch(/No open recurrence cases/);
  });

  // @spec UI-PAGE-CONTEXT-014
  it('shows an error with Retry in the score trend and earlier coaching rows, never an empty state, and the panel stays usable', async () => {
    strip.context = () => contextFailure();
    await openReview();
    for (const r of [trendRow(), coachingRow()]) {
      expect(within(r).getByRole('button', { name: 'Retry' })).toBeTruthy();
      expect(r.textContent).not.toMatch(/No counted evaluations|No earlier coaching|No low-rated rubrics/);
      expect(within(r).queryByRole('img')).toBeNull();
      expect(within(r).queryAllByRole('listitem')).toHaveLength(0);
    }
    await expectPanelUsable();
  });

  // @spec RPT-CONTEXT-009, UI-PAGE-CONTEXT-014
  it('shows the error, not the earlier figures, when the refetch after an evaluations change ref fails', async () => {
    const record = reviewRecord();
    await openReview({ record });
    expect(within(trendRow()).getByRole('img', { name: TREND_NAME })).toBeTruthy();
    expect(within(coachingRow()).getAllByRole('listitem')).toHaveLength(5);

    strip.context = () => contextFailure();
    await page.replaceRecord({ ...record, version: record.version + 1 });
    await passTime(2000);
    expect(contextRequests()).toHaveLength(2);
    expect(within(trendRow()).queryByRole('img')).toBeNull();
    expect(within(trendRow()).getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(within(coachingRow()).queryAllByRole('listitem')).toHaveLength(0);
    expect(coachingRow().textContent).not.toContain('EV-1009');
    expect(within(coachingRow()).getByRole('button', { name: 'Retry' })).toBeTruthy();

    strip.context = () => contextOk();
    await click(within(coachingRow()).getByRole('button', { name: 'Retry' }));
    expect(contextRequests()).toHaveLength(3);
    expect(within(trendRow()).getByRole('img', { name: TREND_NAME })).toBeTruthy();
  });
});

describe('supportive, not punitive', () => {
  // @spec UI-PAGE-CONTEXT-016
  it('shows no MRN, no rank and no comparison with other Care Navigators or program averages', async () => {
    await openReview();
    const text = stripRoot().textContent;
    expect(text).not.toContain(MRN);
    expect(text).not.toContain('7781');
    expect(text).not.toMatch(/\bMRN\b/i);
    expect(text).not.toMatch(/\brank/i);
    expect(text).not.toMatch(/program average|average for the program|other Care Navigators|compared with/i);
    expect(stripRoot().querySelectorAll('table')).toHaveLength(0);
  });
});
