// Tests for the open recurrence cases row of the Care Navigator context strip
// and for the strip's role branches (build slice 5, sub-slice 5c, area A4):
// src/evaluation/ContextStrip.jsx (`ContextStrip({ evaluation, role })`).
//
//   - Through the App as the QA Lead in `review` mode (the only reader the
//     browser can reach in slice 5): the row's read (GET
//     /api/recurrence-cases with careNavigatorId, programCode and
//     active=true, re-run for a corrected Care Navigator), its entries
//     (flag code and name, tier label, status label, count, "held", link to
//     #/recurrence/{id}, tier rank then flag code order, no MRN), the QA Lead
//     empty state and the error state with Retry.
//   - Rendered alone with fixture actors (decision G131): the Operational
//     Lead, Program Director and Administrator branches (the read and the
//     role-specific empty states), the QAS and Operational Personnel
//     omission (no row, no read, no empty state), the live re-run on a
//     `recurrenceCases` change ref, a failed re-run that drops the earlier
//     entries, the `own_evaluations` note for an Operational Personnel
//     reader (UI-PAGE-CONTEXT-012, built now, its marker waits for slice 6)
//     and the plain-text name for a reader without the profile.
//
// Staged under tests/_pending/unit/evaluation/; the 5c pre-flight moves it
// unchanged to tests/unit/evaluation/, so the imports and vi.mock paths
// below are relative to that final place.
//
// Expected behavior comes from docs/intent/recurrence/recurrence-design.md
// (Care Navigator context strip: Read, Row content, Roles, Freshness and
// failure, Wording; the Decisions rows on the strip's read and on roles
// without recurrence visibility), the evaluation-page design (Care Navigator
// context strip: the open recurrence cases row follows RECUR's rules) and
// decision G131 in docs/research/slice5/decisions-5.md.
//
// DOM contract (shared with ContextStrip.test.jsx): the strip is a `section`
// named by its heading ("{name}: recent context"); each row is a `section`
// named by its row title ("Score trend", "Open recurrence cases",
// "Earlier coaching on these rubrics"); each case is a list item holding one
// link to its case page; a failed row holds a "Retry" button. The strip
// reads through the session's boot: `boot.post` for careNavigatorContext
// (RPT's useReportQuery) and `boot.get` for the case list, as every Groundline
// screen does; the snapshot's `bootstrap.careNavigators` names the Care
// Navigator.
//
// Vitest project 'ui' (jsdom). Test data only: every name, MRN and ID is
// fictional.

import { act, cleanup, fireEvent, render, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { SessionProvider } from '../../../src/app/session.jsx';
import { ContextStrip } from '../../../src/evaluation/ContextStrip.jsx';
import { HashRouterProvider } from '../../../src/shell/router.jsx';
import { TooltipProvider } from '../../../src/ui/Tooltip.jsx';
import { CASE_STATUS_LABELS, REQUIRED_ACTION_LABELS } from '../../../src/ui/labels.js';
import { sessionFor } from '../helpers/routing.jsx';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { reply, replyError, START_ISO, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { CN_OTHER_ID } from '../../helpers/server/eval-domain-fixtures.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import {
  careNavigatorRecord,
  closeEvaluationPage,
  CN_ID,
  DIRECTORY,
  mainRegion,
  openEvaluationPage,
  scoredContent,
  submittedForReview,
} from '../../helpers/ui/evaluation-projections.js';
import { caseRecord, MRNS } from '../../helpers/ui/recurrence-case-fixtures.js';
import { ulidId } from '../../helpers/ui/work-item-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const CONTEXT_PATH = '/api/reports/queries/careNavigatorContext';
const CASES_PATH = '/api/recurrence-cases';

// The strip's two reads in the App answer through these, set per test.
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

// ---------------------------------------------------------------------------
// Fixtures

const CN_NAME = 'Test Navigator One';
const OTHER_CN_NAME = 'Test Navigator Two';
const HELD = /\bheld\b/i;
const EMPTY_LEAD = /^No open recurrence cases\.?$/;
const EMPTY_LEADERSHIP = /^No open recurrence cases routed to leadership\.?$/;

/** A case as the list read returns it for this Care Navigator in HAVEN. */
function listedCase(n, status, { flagCode, flagNameSnapshot, requiredActionKey, computedActionKey = requiredActionKey, count }) {
  return caseRecord(status, { id: ulidId('RC', n), flagCode, flagNameSnapshot, requiredActionKey, computedActionKey, count });
}

// The read answers in this order; the strip orders by tier rank, highest first, then flag code.
const CASE_A = listedCase(511, 'open', { flagCode: 'RF-01', flagNameSnapshot: 'Callback not scheduled', requiredActionKey: 'targeted_coaching', count: 2 });
const CASE_B = listedCase(512, 'routed', {
  flagCode: 'RF-04',
  flagNameSnapshot: 'Missed follow-up booking',
  requiredActionKey: 'formal_retraining',
  computedActionKey: 'targeted_coaching',
  count: 3,
});
const CASE_C = listedCase(513, 'action_logged', { flagCode: 'CF-02', flagNameSnapshot: 'Identity not verified', requiredActionKey: 'targeted_coaching', count: 5 });
const CASE_D = listedCase(514, 'open', { flagCode: 'CF-03', flagNameSnapshot: 'Consent not recorded', requiredActionKey: 'immediate_leadership', count: 6 });
const AS_READ = Object.freeze([CASE_A, CASE_B, CASE_C, CASE_D]);
const EXPECTED_ORDER = Object.freeze([CASE_D, CASE_B, CASE_C, CASE_A]);

const listBody = (cases) => ({ data: cases.map((c) => structuredClone(c)), meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null } });

/** A careNavigatorContext `data` body with an empty trend and no earlier coaching (this file checks the recurrence row). */
function contextData({ basis = 'program' } = {}) {
  return {
    careNavigatorId: CN_ID,
    programCode: 'HAVEN',
    asOfIso: START_ISO,
    basis,
    trend: { window: { fromWeek: '2026-08-17', toWeek: '2026-10-05' }, points: [], coachingMarkers: [] },
    earlierCoaching: [],
    totalEarlierCoaching: 0,
  };
}
const contextBody = (data = contextData()) => ({ data, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } });

function entry(action, requires = {}) {
  return {
    action,
    requires: { reason: false, comment: false, instructions: false, breach: false, duplicateAcknowledgement: false, nextStageOwner: false, returnReasonCodes: false, ...requires },
    minLength: null,
  };
}

/** Submitted for review with the QA Lead's review actions. Its content carries the RF-04 flag (scoredContent). */
function reviewRecord(overrides = {}) {
  return submittedForReview({
    effectiveSeverity: 'medium',
    allowedActions: [entry('closeNotEscalated'), entry('returnForRework', { reason: true, returnReasonCodes: true }), entry('assignToOperations', { instructions: true })],
    ...overrides,
  });
}

// ---------------------------------------------------------------------------
// Shared readers

const normal = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();

function stripIn(container, name = CN_NAME) {
  return within(container).queryByRole('region', { name: `${name}: recent context` });
}

function casesRowIn(container, name = CN_NAME) {
  const root = stripIn(container, name);
  return root ? within(root).queryByRole('region', { name: 'Open recurrence cases' }) : null;
}

/** The row's case entries: list items holding a case link. */
function caseItems(row) {
  return within(row)
    .queryAllByRole('listitem')
    .filter((li) => li.querySelector('a[href^="#/recurrence/"]'));
}

function caseQuery(request) {
  return new URLSearchParams(String(request.query ?? '').replace(/^\?/, ''));
}

async function click(element) {
  await act(async () => {
    fireEvent.click(element);
  });
  await settle(20);
}

/** The row shows exactly EXPECTED_ORDER, each entry as RECUR's row content states. */
function expectEntries(row, expected = EXPECTED_ORDER) {
  const items = caseItems(row);
  expect(items).toHaveLength(expected.length);
  expected.forEach((c, i) => {
    const item = items[i];
    const links = item.querySelectorAll('a[href^="#/recurrence/"]');
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute('href')).toBe(`#/recurrence/${c.id}`);
    const text = normal(item.textContent);
    expect(text).toContain(c.flagCode);
    expect(text).toContain(c.flagNameSnapshot);
    expect(text).toContain(REQUIRED_ACTION_LABELS[c.requiredActionKey]);
    expect(text).toContain(CASE_STATUS_LABELS[c.status]);
    expect(text.replace(c.flagCode, '')).toMatch(new RegExp(`\\b${c.count}\\b`));
    if (c.requiredActionKey !== c.computedActionKey) expect(text).toMatch(HELD);
    else expect(text).not.toMatch(HELD);
  });
}

// ---------------------------------------------------------------------------
// Through the App: the QA Lead in review mode

describe('as the QA Lead on the evaluation page', () => {
  let page;

  beforeEach(() => {
    resetBrowserState();
    setViewportWidth(1280);
    strip.context = () => reply(200, contextBody());
    strip.cases = () => reply(200, listBody(AS_READ));
  });

  afterEach(() => {
    closeEvaluationPage();
    cleanup();
    page = undefined;
  });

  async function openReview(record = reviewRecord()) {
    page = await openEvaluationPage({ role: 'qa_lead', records: [record], careNavigators: [careNavigatorRecord(CN_NAME)] });
    await settle(40);
    return page;
  }

  const caseRequests = () => page.fake.requestsTo('GET', CASES_PATH);
  const row = (name) => casesRowIn(mainRegion(), name);

  // @spec RECUR-UI-026, UI-PAGE-CONTEXT-009
  it('reads the cases only from GET /api/recurrence-cases with the evaluation\'s careNavigatorId and programCode and active=true', async () => {
    await openReview();
    const sent = caseRequests();
    expect(sent.length).toBeGreaterThanOrEqual(1);
    for (const request of sent) {
      const query = caseQuery(request);
      expect(query.get('careNavigatorId')).toBe(CN_ID);
      expect(query.get('programCode')).toBe('HAVEN');
      expect(query.get('active')).toBe('true');
    }
  });

  // @spec RECUR-UI-026, UI-PAGE-CONTEXT-009
  it('shows only what the read returns, never cases computed from the evaluation\'s own flags', async () => {
    // The record carries RF-04 (scoredContent), and the read returns no case.
    strip.cases = () => reply(200, listBody([]));
    await openReview();
    expect(caseItems(row())).toHaveLength(0);
    expect(row().textContent).not.toContain('RF-04');
  });

  // @spec RECUR-UI-026
  it('re-reads with the new careNavigatorId when the evaluation\'s Care Navigator is corrected', async () => {
    const record = reviewRecord();
    await openReview(record);
    await page.replaceRecord(
      reviewRecord({ version: record.version + 1, content: scoredContent({ careNavigatorId: CN_OTHER_ID, careNavigatorNameSnapshot: OTHER_CN_NAME }) }),
    );
    const last = caseRequests().at(-1);
    expect(caseQuery(last).get('careNavigatorId')).toBe(CN_OTHER_ID);
    expect(caseQuery(last).get('programCode')).toBe('HAVEN');
    expect(caseQuery(last).get('active')).toBe('true');
  });

  // @spec RECUR-UI-027, RECUR-UI-022, UI-PAGE-CONTEXT-009
  it('shows one linked entry per case with flag, tier label, status, count and held, by tier rank then flag code, with no MRN', async () => {
    await openReview();
    const r = row();
    expect(r, 'the open recurrence cases row').not.toBeNull();
    expectEntries(r);
    const text = r.textContent;
    expect(text).not.toMatch(/\bMRN\b/i);
    for (const mrn of Object.values(MRNS)) expect(text).not.toContain(mrn);
    // One Care Navigator, described by tier labels: no ranking of Care Navigators.
    expect(text).not.toMatch(/\brank/i);
  });

  // @spec RECUR-UI-028, UI-PAGE-CONTEXT-009
  it('shows "No open recurrence cases" to the QA Lead when the read returns none', async () => {
    strip.cases = () => reply(200, listBody([]));
    await openReview();
    expect(within(row()).getByText(EMPTY_LEAD)).toBeTruthy();
    expect(row().textContent).not.toMatch(/routed to leadership/);
  });

  // @spec RECUR-UI-031, UI-PAGE-CONTEXT-009
  it('shows the row error with Retry, never the empty state, and Retry re-reads', async () => {
    strip.cases = () => replyError(500, 'INTERNAL', 'The cases could not be read.', { requestId: 'req-cases-0001' });
    await openReview();
    const r = row();
    expect(within(r).getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(r.textContent).not.toMatch(/No open recurrence cases/);
    expect(caseItems(r)).toHaveLength(0);
    // The other rows are unaffected.
    expect(within(stripIn(mainRegion())).getAllByRole('button', { name: 'Retry' })).toHaveLength(1);

    const before = caseRequests().length;
    strip.cases = () => reply(200, listBody(AS_READ));
    await click(within(r).getByRole('button', { name: 'Retry' }));
    expect(caseRequests().length).toBe(before + 1);
    expectEntries(row());
  });
});

// ---------------------------------------------------------------------------
// Rendered alone with fixture actors (G131)

const START = Date.parse(START_ISO);

function fakeBoot({ context = () => contextBody(), cases = () => listBody([]) } = {}) {
  const listeners = new Set();
  const snapshot = Object.freeze({
    state: 'ready',
    bootstrap: { careNavigators: [careNavigatorRecord(CN_NAME)], users: DIRECTORY },
  });
  const boot = {
    routes: { context, cases },
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    get: vi.fn(async (path) => {
      if (String(path).split('?')[0] === CASES_PATH) return boot.routes.cases(path);
      throw Object.assign(new Error(`Unexpected GET ${path}`), { code: 'NOT_FOUND', status: 404 });
    }),
    post: vi.fn(async (path, body) => {
      if (path === CONTEXT_PATH) return boot.routes.context(body);
      throw Object.assign(new Error(`Unexpected POST ${path}`), { code: 'NOT_FOUND', status: 404 });
    }),
    onLiveEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit(type, payload) {
      for (const listener of [...listeners]) listener(type, payload);
    },
  };
  return boot;
}

function apiError(status, code, message) {
  return Object.assign(new Error(message), { code, status, details: { requestId: `req-${code.toLowerCase()}` } });
}

const flush = () =>
  act(async () => {
    for (let i = 0; i < 5; i += 1) await vi.advanceTimersByTimeAsync(0);
  });
const passTime = (ms) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
    for (let i = 0; i < 5; i += 1) await vi.advanceTimersByTimeAsync(0);
  });

async function renderStrip(role, boot, evaluation = reviewRecord()) {
  const view = render(
    <SessionProvider value={{ ...sessionFor(role), boot, state: 'ready' }}>
      <HashRouterProvider>
        <TooltipProvider>
          <ContextStrip evaluation={evaluation} role={role} />
        </TooltipProvider>
      </HashRouterProvider>
    </SessionProvider>,
  );
  await flush();
  return view;
}

const caseGets = (boot) => boot.get.mock.calls.filter(([path]) => String(path).split('?')[0] === CASES_PATH);
const pathQuery = (path) => new URLSearchParams(String(path).split('?')[1] ?? '');

describe('role branches with fixture actors', () => {
  beforeEach(() => {
    resetBrowserState();
    vi.useFakeTimers({ now: START });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  // @spec RECUR-UI-026, RECUR-UI-027, UI-PAGE-CONTEXT-009
  it.each(['ops_lead', 'program_director', 'administrator'])('%s: reads the row from the case list with careNavigatorId, programCode and active=true', async (role) => {
    const boot = fakeBoot({ cases: () => listBody(AS_READ) });
    const { container } = await renderStrip(role, boot);
    const gets = caseGets(boot);
    expect(gets.length).toBeGreaterThanOrEqual(1);
    for (const [path] of gets) {
      const query = pathQuery(path);
      expect(query.get('careNavigatorId')).toBe(CN_ID);
      expect(query.get('programCode')).toBe('HAVEN');
      expect(query.get('active')).toBe('true');
    }
    expectEntries(casesRowIn(container));
  });

  // @spec RECUR-UI-028
  it('administrator: shows "No open recurrence cases" when the read returns none', async () => {
    const { container } = await renderStrip('administrator', fakeBoot());
    const row = casesRowIn(container);
    expect(within(row).getByText(EMPTY_LEAD)).toBeTruthy();
    expect(row.textContent).not.toMatch(/routed to leadership/);
  });

  // @spec RECUR-UI-028
  it.each(['ops_lead', 'program_director'])('%s: shows "No open recurrence cases routed to leadership" when the read returns none', async (role) => {
    const { container } = await renderStrip(role, fakeBoot());
    expect(within(casesRowIn(container)).getByText(EMPTY_LEADERSHIP)).toBeTruthy();
  });

  // @spec RECUR-UI-029, UI-PAGE-CONTEXT-009, UI-PAGE-CONTEXT-012
  it('ops_personnel: omits the row entirely, sends no case read, and shows the own-evaluations note', async () => {
    const boot = fakeBoot({ context: () => contextBody(contextData({ basis: 'own_evaluations' })) });
    const { container } = await renderStrip('ops_personnel', boot);
    const root = stripIn(container);
    expect(root, 'the strip itself is shown').not.toBeNull();
    expect(casesRowIn(container)).toBeNull();
    expect(caseGets(boot)).toHaveLength(0);
    expect(container.textContent).not.toMatch(/recurrence/i);
    expect(within(root).getByText('Based on evaluations assigned to you now or closed with your accepted coaching.')).toBeTruthy();
  });

  // @spec UI-PAGE-CONTEXT-012
  it('administrator: shows no basis note with basis program', async () => {
    const { container } = await renderStrip('administrator', fakeBoot());
    expect(container.textContent).not.toContain('Based on evaluations assigned to you');
  });

  // @spec RECUR-UI-029, UI-PAGE-CONTEXT-003, UI-PAGE-CONTEXT-009
  it('qas: omits the row entirely with no case read, and shows the name as plain text without the profile', async () => {
    const boot = fakeBoot({
      context: () => {
        throw apiError(403, 'FORBIDDEN', 'You do not have access to this Care Navigator profile.');
      },
    });
    const { container } = await renderStrip('qas', boot);
    const root = stripIn(container);
    expect(root).not.toBeNull();
    expect(casesRowIn(container)).toBeNull();
    expect(caseGets(boot)).toHaveLength(0);
    expect(container.textContent).not.toMatch(/No open recurrence cases/);
    const heading = within(root).getByRole('heading', { name: `${CN_NAME}: recent context` });
    expect(within(heading).queryByRole('link')).toBeNull();
    expect(container.querySelector(`a[href="#/care-navigators/${CN_ID}"]`)).toBeNull();
  });

  // @spec UI-PAGE-CONTEXT-003
  it('ops_lead: links the name in the heading to the Care Navigator profile', async () => {
    const { container } = await renderStrip('ops_lead', fakeBoot());
    const heading = within(stripIn(container)).getByRole('heading', { name: `${CN_NAME}: recent context` });
    expect(within(heading).getByRole('link', { name: CN_NAME }).getAttribute('href')).toBe(`#/care-navigators/${CN_ID}`);
  });

  // @spec RECUR-UI-030
  it('administrator: re-runs the case read when a recurrenceCases change ref arrives, and shows the new entries', async () => {
    const boot = fakeBoot({ cases: () => listBody([CASE_A]) });
    const { container } = await renderStrip('administrator', boot);
    expectEntries(casesRowIn(container), [CASE_A]);
    const before = caseGets(boot).length;

    boot.routes.cases = () => listBody(AS_READ);
    boot.emit('change', { storeEpoch: STORE_EPOCH, storeRev: 43, changes: [{ collection: 'recurrenceCases', id: CASE_D.id, version: 1, op: 'created' }] });
    await passTime(2000);
    expect(caseGets(boot).length).toBeGreaterThan(before);
    expectEntries(casesRowIn(container));
  });

  // @spec RECUR-UI-031
  it('administrator: a failed re-run shows the row error with retry, never the cached entries or an empty state', async () => {
    const boot = fakeBoot({ cases: () => listBody(AS_READ) });
    const { container } = await renderStrip('administrator', boot);
    expectEntries(casesRowIn(container));

    boot.routes.cases = () => {
      throw apiError(500, 'INTERNAL', 'The cases could not be read.');
    };
    boot.emit('change', { storeEpoch: STORE_EPOCH, storeRev: 43, changes: [{ collection: 'recurrenceCases', id: CASE_B.id, version: 6, op: 'updated' }] });
    await passTime(2000);
    const row = casesRowIn(container);
    expect(caseItems(row)).toHaveLength(0);
    expect(row.textContent).not.toMatch(/No open recurrence cases/);
    for (const c of AS_READ) expect(row.textContent).not.toContain(c.flagNameSnapshot);
    const retry = within(row).getByRole('button', { name: 'Retry' });

    boot.routes.cases = () => listBody([CASE_C]);
    await act(async () => {
      fireEvent.click(retry);
    });
    await flush();
    expectEntries(casesRowIn(container), [CASE_C]);
  });
});
