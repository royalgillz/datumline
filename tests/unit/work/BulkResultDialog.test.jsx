// The bulk result step (build slice 5, sub-slice 5c, area A3):
// BulkResultDialog and bulkReasonText in src/work/BulkBar.jsx, and the bulk
// request as the bulk bar sends it. Covered here: the per-item outcome of a
// `200` with `data.results[]` ("Applied: {n}" and "Not applied: {m}", the
// applied rows listed, each row not applied with the reason derived from its
// `error.code` and an Open link); the reason copy per code; no success toast
// and no Next in My Work after a bulk action; a request-level failure (`422`
// before any item ran, a retryable `503`) shown in the dialog with nothing
// applied, Retry for the `503` only, and the retry reusing the request's
// Idempotency-Key; and the Open link on each list (G128): on the Evaluations
// list it navigates to the evaluation page at the decision, on the pipeline
// table view it opens the side panel with the single action preselected.
//
// Staged under tests/_pending/unit/work/; the 5c pre-flight moves it unchanged
// to tests/unit/work/, so the imports below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (Bulk Actions
// and Export: "Result", the reason table, "Applied rows are never reported as
// a single unconditional success", the request-level failure and Retry), the
// evaluation-page design (Confirmation policy: the bulk result list with the
// BULK_ITEM_NOT_ELIGIBLE and BREACH_DOCUMENTATION_REQUIRED items and an Open
// link each; Page Modes: a bulk key preselects its single action; Next in My
// Work: the slot stays empty after a bulk action), the evaluation-workflow
// design (Bulk actions: `200` with `data.results: [{ id, outcome, record?,
// error? }]`; the per-item error codes), the SLA design (bulk items overdue
// at their turn fail with BREACH_DOCUMENTATION_REQUIRED and are completed one
// at a time), the data-platform design (per-item bulk mode, one
// Idempotency-Key per request reused on retry),
// docs/research/slice5/slice5-plan.json (5c A3) and decisions G103, G127 and
// G128 of docs/research/slice5/decisions-5.md.
//
// Partial in slice 5 (G127, G128): UI-WORK-BULK-022, EVAL-BULK-013 and 014,
// UI-PAGE-MODE-022, UI-PAGE-CONFIRM-007 and SLA-BREACH-022 are verified for
// bulk Assign to Operations; the Accept and close Open link preselects
// `acceptCoaching` only once the verification panel ships in slice 6.
// UI-PAGE-NEXT-002 is verified for its bulk half here.
//
// Module contract (G129 and the 5c A3 plan notes):
//   BulkResultDialog({ action, results, onOpen, onRetry }) from
//   src/work/BulkBar.jsx, open while mounted: `results` is the response's
//   `data.results`, `action` the bulk key; activating a not-applied row's
//   Open control calls onOpen with that row (its ID, or an object carrying
//   `id`). bulkReasonText(error, statusLabels) returns the reason copy of one
//   item error.
//
// Contract choices where no design fixes the detail:
//   - the applied rows are the items of a list whose name starts with
//     "Applied", the rows not applied the items of a list whose name starts
//     with "Not applied" (aria-label, or aria-labelledby the heading that
//     carries the count); each not-applied item holds the ID, the reason and
//     an Open control (link or button) whose name starts with "Open";
//   - "No longer {status label}" names the status the action expects
//     (`submitted` for bulk assign), long or short label;
//   - a request-level failure says "Nothing was applied" (any case) beside
//     the server's message; Retry is the button named "Retry";
//   - on the table, each row's selection control is the checkbox in that row,
//     the bulk bar's buttons are named from the action label, the confirm
//     dialog is the alertdialog with its confirm button named from the action
//     label and its assignee the only combobox (as in
//     BulkConfirmDialog.test.jsx);
//   - Next in My Work shows "Finding your next item", "Nothing else needs you
//     right now." or an Open suggestion inside
//     `[data-slot="post-action-slot"]`; none of them may appear.
//
// Vitest project 'ui' (jsdom), real timers. Test data only: every name, MRN
// and ID is fictional.

import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { SessionProvider } from '../../../src/app/session.jsx';
import { maskMrn } from '../../../src/domain/masking.js';
import { PreviewRouterProvider } from '../../../src/shell/router.jsx';
import { routeFor } from '../../../src/shell/routes.js';
import { APP_VERSION } from '../../../src/ui/brand.js';
import { ACTION_LABELS, STATUS_LABELS } from '../../../src/ui/labels.js';
import { TooltipProvider } from '../../../src/ui/Tooltip.jsx';
import { BulkResultDialog, bulkReasonText } from '../../../src/work/BulkBar.jsx';
import { createFakeApi, reply, replyError, STORE_EPOCH, userId } from '../../helpers/server/boot-fake-api.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow } from '../../helpers/server/signin-app-harness.js';
import { submittedForReview } from '../../helpers/ui/evaluation-projections.js';
import { createFakeEventSources, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import { authMeFor, bootstrapWithDirectory, DIRECTORY_USERS, MY_WORK_PATH, myWorkBody } from '../../helpers/ui/work-item-fixtures.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';

vi.setConfig({ testTimeout: 30000 });

const FIND = { timeout: 15000 };
const ASSIGN = ACTION_LABELS.bulkAssignToOperations;
const SINGLE_ASSIGN = ACTION_LABELS.assignToOperations;
const LIST_PATH = '/api/evaluations';
const ASSIGN_PATH = '/api/evaluations/actions/bulkAssignToOperations';
const OPS = DIRECTORY_USERS.opsPersonnel;
const SUBMITTED_LABEL = new RegExp(`No longer (${STATUS_LABELS.submitted.long}|${STATUS_LABELS.submitted.short})`);

const REASON = Object.freeze({
  stale: 'Changed since you selected it',
  notFound: 'No longer available to you',
  highOrCritical: 'High or Critical: needs its own instructions',
  breach: 'Overdue: needs breach documentation',
  otherOwner: 'Owned by another QA Lead',
});

// ---------------------------------------------------------------------------
// Fixtures shaped as tests/api/evaluations/bulk.test.js receives them

function itemError(code, message, details = {}, fields = {}) {
  return { code, message, fields, details };
}

function summaryRow(n, overrides = {}) {
  return {
    id: `EV-${1100 + n}`,
    version: 3,
    status: 'submitted',
    programCode: 'HAVEN',
    careNavigatorId: 'CN-01JA4M3Z8K0000000000000007',
    careNavigatorNameSnapshot: 'Avery Haven',
    qasUserId: userId(1),
    assignedQasUserId: userId(1),
    assignedOpsUserId: null,
    score: 92,
    scoreClassification: 'meets_standard',
    effectiveSeverity: 'meets_standard',
    flags: [],
    mrnMasked: maskMrn(`SYN-${700100 + n}`),
    encounterTypeId: null,
    encounterLocal: '2026-10-02T09:30',
    encounterAtIso: '2026-10-02T13:30:00.000Z',
    timezone: 'America/New_York',
    createdAtIso: '2026-10-02T14:00:00.000Z',
    updatedAtIso: '2026-10-07T14:00:00.000Z',
    allowedActions: [],
    activeAttempt: null,
    ...overrides,
  };
}

const applied = (n) => ({ id: `EV-${1100 + n}`, outcome: 'applied', record: summaryRow(n, { status: 'assigned_ops', version: 4, assignedOpsUserId: OPS.id }) });
const failed = (n, error) => ({ id: `EV-${1100 + n}`, outcome: 'failed', error });

const STALE = itemError('STALE_VERSION', 'This evaluation changed since you loaded it.', { baseVersion: 3, version: 4 });
const MOVED_ON = itemError('INVALID_TRANSITION', 'This evaluation is not awaiting QA Lead review.', { status: 'assigned_ops', version: 5 });
const NOT_OWNER = itemError('NOT_CURRENT_OWNER', 'Another QA Lead owns this review.', { action: 'evaluations.bulkAssignToOperations' });
const FORBIDDEN = itemError('FORBIDDEN', 'Your role cannot review this evaluation.', { action: 'evaluations.bulkAssignToOperations' });
const GONE = itemError('NOT_FOUND', 'The evaluation was not found.');
const HIGH = itemError('BULK_ITEM_NOT_ELIGIBLE', 'High or Critical evaluations need their own decision.', { reason: 'high_or_critical' }, { instructions: 'Required' });
const BREACH = itemError(
  'BREACH_DOCUMENTATION_REQUIRED',
  'This review is overdue; document the breach.',
  { attemptId: 'ATT-01JA4M3Z8K0000000000000002', stageType: 'qa_lead_review', deadlineIso: '2026-10-07T14:00:00.000Z' },
  { breach: 'Required' },
);
const OTHER = itemError('STORE_CONFLICT', 'The evaluation could not be saved this time.');

/** The eight outcomes of the API test's check-order scenario, plus FORBIDDEN and an unknown code. */
const MIXED = Object.freeze([
  applied(1),
  failed(2, GONE),
  failed(3, STALE),
  failed(4, NOT_OWNER),
  failed(5, MOVED_ON),
  failed(6, HIGH),
  failed(7, BREACH),
  failed(8, FORBIDDEN),
  failed(9, OTHER),
  applied(10),
]);

// ---------------------------------------------------------------------------
// The reason copy

describe('bulkReasonText', () => {
  // @spec UI-WORK-BULK-023, UI-WORK-BULK-026, UI-WORK-BULK-027, UI-WORK-BULK-028, UI-WORK-BULK-029
  it.each([
    ['STALE_VERSION', STALE, REASON.stale],
    ['NOT_FOUND', GONE, REASON.notFound],
    ['BULK_ITEM_NOT_ELIGIBLE high_or_critical', HIGH, REASON.highOrCritical],
    ['BREACH_DOCUMENTATION_REQUIRED', BREACH, REASON.breach],
    ['any other code', OTHER, OTHER.message],
  ])('reads %s as its reason', (_label, error, expected) => {
    expect(bulkReasonText(error, STATUS_LABELS)).toBe(expected);
  });

  // @spec UI-WORK-BULK-025
  it.each([
    ['NOT_CURRENT_OWNER', NOT_OWNER],
    ['FORBIDDEN', FORBIDDEN],
  ])('reads %s as "Owned by another QA Lead" or the server message', (_label, error) => {
    expect([REASON.otherOwner, error.message]).toContain(bulkReasonText(error, STATUS_LABELS));
  });

  // @spec UI-WORK-BULK-024
  it('reads INVALID_TRANSITION as "No longer" and a status label', () => {
    expect(bulkReasonText(MOVED_ON, STATUS_LABELS)).toMatch(/^No longer \S/);
  });
});

// ---------------------------------------------------------------------------
// The dialog on its own

function testBoot() {
  const snapshot = Object.freeze({ state: 'ready', liveStatus: Object.freeze({ serverOffsetMs: 0 }), bootstrap: Object.freeze({ users: Object.values(DIRECTORY_USERS) }) });
  return { getSnapshot: () => snapshot, subscribe: () => () => {}, onLiveEvent: () => () => {} };
}

function renderResult(results, { action = 'bulkAssignToOperations' } = {}) {
  const onOpen = vi.fn();
  const onRetry = vi.fn();
  const onClose = vi.fn();
  const user = authMeFor('qa_lead').data.user;
  render(
    <SessionProvider user={user} capabilities={user.capabilities} boot={testBoot()} state="ready">
      <PreviewRouterProvider initialPath="#/evaluations">
        <TooltipProvider>
          <BulkResultDialog action={action} results={results} onOpen={onOpen} onRetry={onRetry} onClose={onClose} />
        </TooltipProvider>
      </PreviewRouterProvider>
    </SessionProvider>,
  );
  return { onOpen, onRetry, onClose, user: userEvent.setup() };
}

const squash = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

/** The open result dialog: the dialog that reports "Not applied". */
function resultDialog() {
  const found = [...screen.queryAllByRole('dialog'), ...screen.queryAllByRole('alertdialog')].find((d) => d.textContent.includes('Not applied'));
  if (!found) throw new Error('No bulk result dialog is open');
  return found;
}

const notAppliedList = (root = resultDialog()) => within(root).getByRole('list', { name: /^Not applied/ });
const appliedList = (root = resultDialog()) => within(root).getByRole('list', { name: /^Applied/ });

function notAppliedItem(id, root = resultDialog()) {
  const item = within(notAppliedList(root))
    .getAllByRole('listitem')
    .find((li) => li.textContent.includes(id));
  if (!item) throw new Error(`${id} is not listed as not applied`);
  return item;
}

function openControl(item) {
  return [...within(item).queryAllByRole('link'), ...within(item).queryAllByRole('button')].find((el) => /^Open/.test(squash(el.textContent) || el.getAttribute('aria-label') || ''));
}

const openedId = (fn) => {
  const arg = fn.mock.calls[0][0];
  return typeof arg === 'string' ? arg : arg?.id;
};

describe('BulkResultDialog on its own', () => {
  afterEach(() => {
    cleanup();
  });

  // @spec UI-WORK-BULK-020, UI-WORK-BULK-030, EVAL-BULK-011
  it('reports "Applied: n" and "Not applied: m" with each applied row listed', () => {
    renderResult(MIXED);
    const text = squash(resultDialog().textContent);
    expect(text).toContain('Applied: 2');
    expect(text).toContain('Not applied: 8');
    const appliedIds = within(appliedList())
      .getAllByRole('listitem')
      .map((li) => li.textContent);
    expect(appliedIds).toHaveLength(2);
    expect(appliedIds.some((t) => t.includes('EV-1101'))).toBe(true);
    expect(appliedIds.some((t) => t.includes('EV-1110'))).toBe(true);
    expect(within(notAppliedList()).getAllByRole('listitem')).toHaveLength(8);
  });

  // @spec UI-WORK-BULK-021, UI-WORK-BULK-023, UI-WORK-BULK-024, UI-WORK-BULK-025, UI-WORK-BULK-026, UI-WORK-BULK-027, UI-WORK-BULK-028, UI-WORK-BULK-029, EVAL-BULK-011
  it('shows each row not applied with the reason its error code gives and an Open control', () => {
    renderResult(MIXED);
    const reasonOf = (id) => squash(notAppliedItem(id).textContent);
    expect(reasonOf('EV-1102')).toContain(REASON.notFound);
    expect(reasonOf('EV-1103')).toContain(REASON.stale);
    expect(reasonOf('EV-1104').includes(REASON.otherOwner) || reasonOf('EV-1104').includes(NOT_OWNER.message)).toBe(true);
    expect(reasonOf('EV-1105')).toMatch(SUBMITTED_LABEL);
    expect(reasonOf('EV-1106')).toContain(REASON.highOrCritical);
    expect(reasonOf('EV-1107')).toContain(REASON.breach);
    expect(reasonOf('EV-1108').includes(REASON.otherOwner) || reasonOf('EV-1108').includes(FORBIDDEN.message)).toBe(true);
    expect(reasonOf('EV-1109')).toContain(OTHER.message);
    for (let n = 2; n <= 9; n += 1) expect(openControl(notAppliedItem(`EV-${1100 + n}`)), `Open for EV-${1100 + n}`).toBeTruthy();
  });

  // @spec DATA-ERR-033, EVAL-BULK-013, SLA-BREACH-022, UI-PAGE-CONFIRM-007, UI-WORK-BULK-021
  it('lists the High or Critical and overdue items with their reasons and an Open link each, for completion one at a time', async () => {
    const { onOpen, user } = renderResult([applied(1), failed(6, HIGH), failed(7, BREACH)]);
    expect(squash(notAppliedItem('EV-1106').textContent)).toContain(REASON.highOrCritical);
    expect(squash(notAppliedItem('EV-1107').textContent)).toContain(REASON.breach);

    await user.click(openControl(notAppliedItem('EV-1106')));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(openedId(onOpen)).toBe('EV-1106');
  });

  // The applied IDs were plain text and the X was the only way out (critique C9).
  // @spec UI-WORK-BULK-034
  it('links each applied ID to its record and closes on a Done button', async () => {
    const { onClose, user } = renderResult([applied(1), failed(6, HIGH)]);
    const link = within(appliedList()).getByRole('link', { name: 'EV-1101' });
    expect(link.getAttribute('href')).toBe('#/evaluations/EV-1101');
    await user.click(within(resultDialog()).getByRole('button', { name: 'Done' }));
    expect(onClose).toHaveBeenCalled();
  });

  // @spec UI-WORK-BULK-030
  it('never reports an unconditional success, even when every item applied', () => {
    renderResult([applied(1), applied(2)]);
    const text = squash(resultDialog().textContent);
    expect(text).toContain('Applied: 2');
    expect(text).toContain('Not applied: 0');
    expect(within(appliedList()).getAllByRole('listitem')).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// Through the App

let live;

function listBody(rows) {
  return { data: rows, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null, total: rows.length, excluded: {} } };
}

function listOf(rows) {
  return (request) => {
    const q = new URLSearchParams(request.query ?? '');
    if (q.has('ids')) return reply(200, listBody(rows.filter((row) => q.get('ids').split(',').includes(row.id))));
    return reply(200, listBody(rows));
  };
}

function bulkBody(results) {
  return { data: { results }, meta: { storeEpoch: STORE_EPOCH, storeRev: 43, auditEventIds: [] } };
}

const ROWS = Object.freeze([summaryRow(1), summaryRow(2), summaryRow(6)]);

/** The App signed in as the QA Lead at `hash`, the bulk route answered by `bulk` (responders in order). */
async function openApp({ hash = '#/evaluations', bulk = [], records = {} } = {}) {
  setViewportWidth(1600);
  live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  const authMe = authMeFor('qa_lead');
  const bootstrap = bootstrapWithDirectory(authMe);
  bootstrap.data.appVersion = APP_VERSION;
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrap) });
  fake.on('POST', MY_WORK_PATH, reply(200, myWorkBody([])));
  fake.on('GET', LIST_PATH, listOf(ROWS));
  for (const [id, record] of Object.entries(records)) fake.on('GET', `${LIST_PATH}/${id}`, reply(200, { data: record, meta: { storeEpoch: STORE_EPOCH, storeRev: 42 } }));
  if (bulk.length > 0) fake.on('POST', ASSIGN_PATH, ...bulk);
  scriptLiveRoutes(fake);
  await renderApp({ fake, hash });
  await screen.findByRole('banner', {}, FIND);
  await within(screen.getByRole('main')).findByRole('table', {}, FIND);
  return { fake, user: userEvent.setup() };
}

/** Let pending promise reactions and React work settle; these App cases run on real timers (flush needs fake ones). */
async function settleApp() {
  await act(async () => {
    for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** Select every row, start bulk Assign to Operations, choose the assignee and confirm. */
async function sendBulkAssign(user) {
  const table = within(screen.getByRole('main')).getByRole('table');
  for (const row of ROWS) {
    const tr = within(table).getByRole('link', { name: row.id }).closest('tr');
    await user.click(within(tr).getByRole('checkbox'));
  }
  await user.click(await within(screen.getByRole('main')).findByRole('button', { name: new RegExp(`^${ASSIGN}`) }, FIND));
  const confirm = await screen.findByRole('alertdialog', {}, FIND);
  await user.click(within(confirm).getByRole('combobox'));
  await user.click(within(document.body).getByRole('option', { name: OPS.name }));
  await user.click(within(confirm).getByRole('button', { name: new RegExp(`^${ASSIGN}`) }));
  await settleApp();
}

/** Polite live regions outside any dialog (the toast region among them). */
const politeTexts = () =>
  [...document.querySelectorAll('[role="status"], [aria-live="polite"]')]
    .filter((el) => !el.closest('[role="dialog"], [role="alertdialog"]'))
    .map((el) => squash(el.textContent))
    .filter(Boolean);

function expectNoNextInMyWork() {
  expect(document.querySelector('[data-slot="post-action-slot"]')).toBeNull();
  expect(screen.queryByText('Finding your next item')).toBeNull();
  expect(screen.queryByText('Nothing else needs you right now.')).toBeNull();
}

const REVIEW_BLANK = Object.freeze({
  reason: false,
  comment: false,
  instructions: false,
  breach: false,
  duplicateAcknowledgement: false,
  nextStageOwner: false,
  returnReasonCodes: false,
});
const entry = (action, requires = {}, minLength = null) => ({ action, requires: { ...REVIEW_BLANK, ...requires }, minLength });

describe('the bulk result through the App', () => {
  beforeAll(async () => {
    await import('../../../src/app/App.jsx');
  }, 120000);

  beforeEach(() => {
    resetBrowserState();
    window.sessionStorage.clear();
  });

  afterEach(() => {
    live?.restore();
    live = undefined;
    resetAppGlobals();
    resetBrowserState();
    vi.restoreAllMocks();
  });

  // @spec UI-WORK-BULK-020, UI-WORK-BULK-030, UI-PAGE-NEXT-002, EVAL-BULK-011
  it('reports a 200 through the result dialog only: no success toast and no Next in My Work', async () => {
    const { user } = await openApp({ bulk: [reply(200, bulkBody([applied(1), applied(2), failed(6, HIGH)]))] });
    await sendBulkAssign(user);

    await waitFor(() => expect(squash(resultDialog().textContent)).toContain('Applied: 2'), FIND);
    expect(squash(resultDialog().textContent)).toContain('Not applied: 1');
    for (const text of politeTexts()) {
      expect(text).not.toMatch(/applied|assigned to operations|EV-1101/i);
    }
    expectNoNextInMyWork();
  });

  // @spec UI-WORK-BULK-031, UI-WORK-BULK-032
  it('shows a retryable 503 in the dialog with nothing applied, and Retry resends under the same Idempotency-Key', async () => {
    const busy = replyError(503, 'STORE_BUSY', 'The data store is busy. Try again.');
    const { fake, user } = await openApp({ bulk: [busy, reply(200, bulkBody([applied(1), applied(2), failed(6, HIGH)]))] });
    await sendBulkAssign(user);

    await screen.findByText(/The data store is busy\. Try again\./, {}, FIND);
    expect(document.body.textContent).toMatch(/nothing was applied/i);
    expect(fake.requestsTo('POST', ASSIGN_PATH)).toHaveLength(1);

    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await settleApp();

    const sent = fake.requestsTo('POST', ASSIGN_PATH);
    expect(sent).toHaveLength(2);
    expect(sent[0].headers['idempotency-key']).toBeTruthy();
    expect(sent[1].headers['idempotency-key']).toBe(sent[0].headers['idempotency-key']);
    expect(sent[1].body).toEqual(sent[0].body);
    await waitFor(() => expect(squash(resultDialog().textContent)).toContain('Applied: 2'), FIND);
    expectNoNextInMyWork();
  });

  // @spec UI-WORK-BULK-031
  it('shows a request-level 422 in the dialog with nothing applied and no Retry', async () => {
    const invalid = replyError(422, 'VALIDATION_FAILED', 'The request has 101 items; send at most 100.');
    const { fake, user } = await openApp({ bulk: [invalid] });
    await sendBulkAssign(user);

    await screen.findByText(/send at most 100/, {}, FIND);
    expect(document.body.textContent).toMatch(/nothing was applied/i);
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(fake.requestsTo('POST', ASSIGN_PATH)).toHaveLength(1);
  });

  // @spec UI-WORK-BULK-022, EVAL-BULK-013, UI-PAGE-CONFIRM-007
  it('on the Evaluations list, Open goes to the evaluation page at the decision', async () => {
    const { user } = await openApp({ bulk: [reply(200, bulkBody([applied(1), applied(2), failed(6, HIGH)]))] });
    await sendBulkAssign(user);
    await waitFor(() => resultDialog(), FIND);

    await user.click(openControl(notAppliedItem('EV-1106')));
    await settleApp();
    expect(window.location.hash).toBe(routeFor({ type: 'evaluation', id: 'EV-1106', focus: 'decision' }));
  });

  // @spec UI-WORK-BULK-022, EVAL-BULK-013, EVAL-BULK-014, UI-PAGE-MODE-022, SLA-BREACH-022, DATA-ERR-033
  it('on the pipeline table, Open opens the side panel with Assign to Operations preselected', async () => {
    const record = submittedForReview({
      id: 'EV-1106',
      allowedActions: [entry('closeNotEscalated', { comment: true }, 10), entry('returnForRework', { reason: true, returnReasonCodes: true }), entry('assignToOperations', { instructions: true })],
    });
    const { user } = await openApp({
      hash: '#/pipeline?view=table',
      bulk: [reply(200, bulkBody([applied(1), applied(2), failed(6, HIGH)]))],
      records: { 'EV-1106': record },
    });
    await sendBulkAssign(user);
    await waitFor(() => resultDialog(), FIND);

    await user.click(openControl(notAppliedItem('EV-1106')));
    await settleApp();
    expect(new URLSearchParams(window.location.hash.split('?')[1] ?? '').get('peek')).toBe('EV-1106');

    const radio = await screen.findByRole('radio', { name: new RegExp(`^${SINGLE_ASSIGN}`) }, FIND);
    await waitFor(() => expect(radio.checked === true || radio.getAttribute('aria-checked') === 'true').toBe(true), FIND);
    for (const other of screen.getAllByRole('radio').filter((r) => r !== radio)) {
      expect(other.checked === true || other.getAttribute('aria-checked') === 'true').toBe(false);
    }
  });
});
