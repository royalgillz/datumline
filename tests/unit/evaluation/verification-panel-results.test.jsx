// App-level tests for the sends and 2xx results of the verification panel
// (build slice 6, sub-slice 6b, area B1):
// src/evaluation/panels/VerificationPanel.jsx through the shared
// src/evaluation/ActionPanel.jsx in the right column of the evaluation page
// in `verify` mode, read by the QA Lead. Covered here: one intent per send
// with its own Idempotency-Key and the bound baseVersion, for Accept and
// close and Return to Operations; the key reused on Retry and renewed when
// the inputs change; the 2xx result (record replaced by the response data,
// panel cleared and clean, pageModeFor on the new record); breach fields
// cleared when the server says no breach was needed. The coaching panel half
// is coaching-panel-results.test.jsx; the 422, conflict and session results
// are the B2 to B4 files.
//
// Staged under tests/_pending/slice6/unit/evaluation/; the 6b pre-flight
// moves it by removing the `_pending/slice6/` segment (G147), so the imports
// and vi.mock paths below are relative to tests/unit/evaluation/.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Page
// Modes: `verify` for acceptCoaching or returnCoaching; Action Panels, the
// Verification row, "Each send is one intent"; Results, Errors, and
// Conflicts, the 2xx row), the evaluation-workflow design (`POST
// /api/evaluations/:id/actions/<name>` with `{ baseVersion, ...inputs }` and
// an `Idempotency-Key`), the SLA design (Breach Documentation: a closed
// attempt with `breach: null` clears the client's breach fields) and
// docs/research/slice6/slice6-plan.json (6b B1) with decision G139 in
// docs/research/slice6/decisions-6.md.
//
// Partial in slice 6 (G148): UI-PAGE-INTENT-001 to 004 and UI-PAGE-ERR-004,
// 006 and 007 also name the review panel (slice 5) and the More actions
// dialogs (Reassign in slice 7, Reopen and corrections in slice 10);
// SLA-BREACH-019 also names the Reopen dialog. This file covers the
// verification panel half; the markers are [x].
//
// The App is the black box: tests/unit/helpers/scoring-fixtures.js
// openScoringForm signs in the QA Lead, serves the record reads from
// `server.records` and takes the record actions from `server.actionQueues`.
// The stored record never changes, so anything the page shows after a 2xx
// came from the response. Fake timers at START_ISO (Thursday 2026-10-08
// 12:00 EDT); the open QA Lead Verification attempt is on time unless a test
// makes it overdue. The bootstrap's breach categories are HAVEN's (vi.mock
// below).
//
// DOM contract (with the 6a A2, A4 and A5 tests):
//   - the verification panel is the data-shortcut-region element holding
//     the h2 "Verify coaching";
//   - its two decisions are radios whose accessible names start with
//     "Accept and close" and "Return to Operations", none preselected;
//   - the primary button is named exactly the chosen action's label;
//   - the Accept and close comment is the textbox named "Comment"; the
//     Return to Operations reason the textbox named "Reason";
//   - the breach fields are the combobox "Breach category" and the Textarea
//     "Explanation";
//   - the panel's own Retry, or the top bar's "Not saved" status with Retry
//     in its popover, retries a failed intent;
//   - the page mode is the `data-page-mode` attribute in main.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ACTION_LABELS } from '../../../src/ui/labels.js';
import { reply, replyError, START_ISO, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { actionEntry, coachingDelivered, coachingRevision, submittedResponse, verifyEntries } from '../../helpers/ui/coaching-projections.js';
import { activeAttemptOf, closedRecord, mainRegion, OPEN_TIMES, squash, storedAttempt } from '../../helpers/ui/evaluation-projections.js';
import { chooseOption, closeScoringForm, EVAL_ID, guardDialog, idempotencyKey, openScoringForm, settle } from '../helpers/scoring-fixtures.js';

vi.mock('../../helpers/ui/work-item-fixtures.js', async (importOriginal) => {
  const actual = await importOriginal();
  const { CATEGORY: C } = await import('../../helpers/server/sla-close-fixtures.js');
  return {
    ...actual,
    bootstrapWithDirectory(...args) {
      const body = actual.bootstrapWithDirectory(...args);
      body.data.breachCategories = [C.workload, C.awaitingInformation, C.other].map((c) => ({ ...c }));
      return body;
    },
  };
});

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const HASH = `#/evaluations/${EVAL_ID}`;
const ACCEPT = ACTION_LABELS.acceptCoaching;
const RETURN = ACTION_LABELS.returnCoaching;
const COMMENT = 'Coaching checked against two later calls; the question is now asked.';
const RETURN_REASON = 'The notes need the follow-up question the navigator agreed to ask.';
const EXPLANATION = 'Verification waited on the second call recording.';
const T0 = Date.parse(START_ISO);
const HOUR = 60 * 60 * 1000;
const iso = (ms) => new Date(ms).toISOString();

// ---------------------------------------------------------------------------
// Records and responses

/** `coaching_delivered` read by the QA Lead at version 7: Accept and close or Return to Operations. */
function verifyRecord(overrides = {}) {
  return coachingDelivered({ version: 7, allowedActions: verifyEntries(), ...overrides });
}

/** The same record with QA Lead Verification an hour overdue: the overdue comment and breach documentation apply. */
function overdueVerifyRecord() {
  const base = verifyRecord();
  const overdue = storedAttempt({
    n: 4,
    stageType: 'qa_lead_verification',
    owner: null,
    startedAtIso: iso(T0 - 10 * HOUR),
    dueSoonAtIso: iso(T0 - 2 * HOUR),
    deadlineIso: iso(T0 - HOUR),
    followUpAtIso: iso(T0 + 23 * HOUR),
  });
  return verifyRecord({
    slaAttempts: [...base.slaAttempts.slice(0, -1), overdue],
    activeAttempt: activeAttemptOf(overdue),
    allowedActions: [actionEntry('acceptCoaching', { comment: true, breach: true }, 10), actionEntry('returnCoaching', { reason: true, breach: true })],
  });
}

function meta() {
  return { storeEpoch: STORE_EPOCH, storeRev: 43, auditEventIds: [], idempotentReplay: false };
}

/** A 2xx action answer carrying `record` as its data. */
function actionOk(record) {
  return reply(200, { data: record, effects: { created: [], changed: [] }, meta: meta() });
}

/**
 * The record the server returns after acceptCoaching with `comment`: closed with coaching accepted at version 8,
 * QA Lead Verification completed and compliant (breach null), no action left.
 */
function acceptedWith(comment) {
  const delivered = verifyRecord();
  const verification = storedAttempt({ n: 4, stageType: 'qa_lead_verification', owner: null, ...OPEN_TIMES, closedAtIso: START_ISO });
  const closed = closedRecord({
    kind: 'coaching_accepted',
    version: 8,
    closedAtIso: START_ISO,
    assignedOpsUserId: delivered.assignedOpsUserId,
    opsAssigneeUserIds: delivered.opsAssigneeUserIds,
    coachingResponse: submittedResponse(1),
    slaAttempts: [...delivered.slaAttempts.slice(0, -1), verification],
    allowedActions: [],
  });
  return { ...closed, closure: { ...closed.closure, atIso: START_ISO, comment } };
}

/** The 2xx of acceptCoaching, echoing the sent comment into the closure. */
function acceptedOk() {
  return (request) => actionOk(acceptedWith(request.body.comment));
}

/** The 2xx of returnCoaching: `assigned_ops` again at version 8 with the sent reason, nothing left for the QA Lead. */
function returnedOk() {
  return (request) => actionOk(coachingRevision({ version: 8, returnReason: request.body.reason, allowedActions: [] }));
}

function failure(status, code, message, { fields = {}, details = {} } = {}) {
  return reply(status, { error: { code, message, fields, details: { requestId: `req-${code.toLowerCase().replace(/_/g, '-')}`, ...details } } });
}

// ---------------------------------------------------------------------------
// The page and its panel

let app = null;

afterEach(() => {
  closeScoringForm();
  app = null;
});

/** Open the page as the QA Lead on `record`; `queue` is { actionName: responder[] }. */
async function openVerify(queue = {}, record = verifyRecord()) {
  app = await openScoringForm({ role: 'qa_lead', hash: HASH, records: [record] });
  for (const [name, list] of Object.entries(queue)) app.server.actionQueues[name] = [...list];
  await settle(40);
  return app;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The verification panel: the data-shortcut-region element holding the h2 "Verify coaching", or null. */
function verificationPanel() {
  const heading = [...document.querySelectorAll('h2')].find((h) => squash(h.textContent) === squash('Verify coaching'));
  return heading?.closest('[data-shortcut-region]') ?? null;
}

function panel() {
  const found = verificationPanel();
  expect(found, 'the verification panel').not.toBeNull();
  return found;
}

async function click(element) {
  expect(element).toBeTruthy();
  await app.user.click(element);
  await settle(40);
}

async function type(control, value) {
  expect(control).toBeTruthy();
  await act(async () => {
    fireEvent.change(control, { target: { value } });
  });
  await settle(10);
}

async function chooseAction(label) {
  await click(within(panel()).getByRole('radio', { name: new RegExp(`^${escapeRegExp(label)}`) }));
}

const commentBox = () => within(panel()).getByRole('textbox', { name: /^Comment/i });
const reasonBox = () => within(panel()).getByRole('textbox', { name: /^Reason/i });
const breachCategory = () => within(panel()).queryByRole('combobox', { name: /Breach category/i });
const explanationBox = () => within(panel()).queryByLabelText(/^Explanation/i);

async function acceptWithComment(comment = COMMENT) {
  await chooseAction(ACCEPT);
  await type(commentBox(), comment);
}

async function returnWithReason(reason = RETURN_REASON) {
  await chooseAction(RETURN);
  await type(reasonBox(), reason);
}

async function send(label) {
  await click(within(panel()).getByRole('button', { name: label }));
}

function sendsOf(action) {
  return app.actions(EVAL_ID, action);
}

function pageMode() {
  return mainRegion()?.querySelector('[data-page-mode]')?.getAttribute('data-page-mode') ?? null;
}

/** The top bar's save-status control while it reads "Not saved", or null. */
function notSavedStatus() {
  return screen.queryAllByRole('button', { name: /Not saved/, hidden: true })[0] ?? null;
}

/** The Retry the page offers for the failed intent: the panel's own, or the save-status popover's. */
async function activateRetry() {
  const own = within(panel()).queryAllByRole('button', { name: /^Retry\b/ })[0] ?? null;
  if (own) {
    fireEvent.click(own);
  } else {
    const status = notSavedStatus();
    expect(status, 'the "Not saved" save status').not.toBeNull();
    fireEvent.click(status);
    await settle(20);
    const retry = screen.queryAllByRole('button', { name: /^Retry\b/, hidden: true }).find((b) => !verificationPanel()?.contains(b));
    expect(retry, 'Retry in the save-status popover').toBeDefined();
    fireEvent.click(retry);
  }
  await settle(40);
}

/** Every text control on the page whose value is `text`. */
function controlsHolding(text) {
  return [...document.querySelectorAll('textarea, input')].filter((el) => el.value === text);
}

// ---------------------------------------------------------------------------

describe('sends from the verification panel', () => {
  // @spec UI-PAGE-INTENT-001
  it('carries the baseVersion of the bound record version on Accept and close, with the comment', async () => {
    await openVerify({ acceptCoaching: [acceptedOk()] });
    expect(pageMode()).toBe('verify');
    await acceptWithComment();
    await send(ACCEPT);

    const [sent] = sendsOf('acceptCoaching');
    expect(sent, 'the acceptCoaching send').toBeDefined();
    expect(sent.body).toMatchObject({ baseVersion: 7, comment: COMMENT });
  });

  // @spec UI-PAGE-INTENT-001
  it('carries the baseVersion of the bound record version on Return to Operations, with the reason', async () => {
    await openVerify({ returnCoaching: [returnedOk()] });
    await returnWithReason();
    await send(RETURN);

    const [sent] = sendsOf('returnCoaching');
    expect(sent, 'the returnCoaching send').toBeDefined();
    expect(sent.body).toMatchObject({ baseVersion: 7, reason: RETURN_REASON });
    expect(sendsOf('acceptCoaching'), 'nothing accepted').toHaveLength(0);
  });

  // @spec UI-PAGE-INTENT-002
  it('sends one request per activation, carrying its own Idempotency-Key', async () => {
    await openVerify({ acceptCoaching: [acceptedOk()] });
    await acceptWithComment();
    await send(ACCEPT);

    expect(app.writes(), 'exactly one evaluation write').toHaveLength(1);
    const [sent] = sendsOf('acceptCoaching');
    expect(idempotencyKey(sent)).toBeTruthy();
  });

  // @spec UI-PAGE-INTENT-003
  it('reuses the Idempotency-Key when Retry resends the same inputs on the same baseVersion', async () => {
    await openVerify({ returnCoaching: [replyError(503, 'STORE_BUSY', 'The data store is busy. Try again in a moment.'), returnedOk()] });
    await returnWithReason();
    await send(RETURN);
    await activateRetry();

    const [first, second] = sendsOf('returnCoaching');
    expect(second, 'the retried send').toBeDefined();
    expect(idempotencyKey(second)).toBe(idempotencyKey(first));
    expect(second.body).toEqual(first.body);
  });

  // @spec UI-PAGE-INTENT-004, UI-PAGE-INTENT-002
  it('sends a new intent with a new Idempotency-Key when the inputs change after a send', async () => {
    // Long enough for the client's 10-character rule (EVAL-COACH-012), so the first send leaves and the server refuses it.
    const firstReason = 'Redo the coaching.';
    await openVerify({
      returnCoaching: [failure(422, 'VALIDATION_FAILED', 'Check the highlighted fields.', { fields: { reason: 'Give a reason of at least 10 characters.' } }), returnedOk()],
    });
    await returnWithReason(firstReason);
    await send(RETURN);
    await type(reasonBox(), RETURN_REASON);
    await send(RETURN);

    const [first, second] = sendsOf('returnCoaching');
    expect(second, 'the second send').toBeDefined();
    expect(first.body.reason).toBe(firstReason);
    expect(second.body).toMatchObject({ baseVersion: 7, reason: RETURN_REASON });
    expect(idempotencyKey(second)).toBeTruthy();
    expect(idempotencyKey(second)).not.toBe(idempotencyKey(first));
  });
});

describe('a 2xx result', () => {
  // @spec UI-PAGE-ERR-004
  it('replaces the displayed record with the acceptCoaching response data, not with a later read', async () => {
    // The server's stored record stays coaching_delivered: only the response carries the closure.
    await openVerify({ acceptCoaching: [acceptedOk()] });
    await acceptWithComment();
    await send(ACCEPT);

    expect(sendsOf('acceptCoaching')).toHaveLength(1);
    expect(app.server.records.get(EVAL_ID).status).toBe('coaching_delivered');
    expect(verificationPanel(), 'no verification panel for the closed record').toBeNull();
    expect(squash(mainRegion().textContent), 'the closure comment of the returned record').toContain(squash(COMMENT));
  });

  // @spec UI-PAGE-ERR-004
  it('replaces the displayed record with the returnCoaching response data: the return reason shows in the record', async () => {
    await openVerify({ returnCoaching: [returnedOk()] });
    await returnWithReason();
    await send(RETURN);

    expect(sendsOf('returnCoaching')).toHaveLength(1);
    expect(verificationPanel(), 'no verification panel for the returned record').toBeNull();
    expect(controlsHolding(RETURN_REASON), 'the reason is record text, not a control value').toEqual([]);
    expect(squash(mainRegion().textContent), 'the return reason of the returned record').toContain(squash(RETURN_REASON));
  });

  // @spec UI-PAGE-ERR-006
  it('clears the panel that sent Accept and close and marks its form clean, so leaving asks nothing', async () => {
    await openVerify({ acceptCoaching: [acceptedOk()] });
    await acceptWithComment();
    await send(ACCEPT);

    expect(controlsHolding(COMMENT), 'no control still holds the typed comment').toEqual([]);
    await app.navigateTo('#/work');
    expect(guardDialog(), 'no unsaved-changes question').toBeNull();
    expect(window.location.hash).toBe('#/work');
  });

  // @spec UI-PAGE-ERR-006
  it('clears the panel that sent Return to Operations and marks its form clean, so leaving asks nothing', async () => {
    await openVerify({ returnCoaching: [returnedOk()] });
    await returnWithReason();
    await send(RETURN);

    expect(controlsHolding(RETURN_REASON), 'no control still holds the typed reason').toEqual([]);
    await app.navigateTo('#/work');
    expect(guardDialog(), 'no unsaved-changes question').toBeNull();
    expect(window.location.hash).toBe('#/work');
  });

  // @spec UI-PAGE-ERR-007
  it('applies pageModeFor to the new record: Accept and close takes the QA Lead to read mode', async () => {
    await openVerify({ acceptCoaching: [acceptedOk()] });
    expect(pageMode()).toBe('verify');
    await acceptWithComment();
    await send(ACCEPT);

    expect(pageMode()).toBe('read');
    expect(verificationPanel()).toBeNull();
  });

  // @spec UI-PAGE-ERR-007
  it('applies pageModeFor to the new record: Return to Operations takes the QA Lead to read mode', async () => {
    await openVerify({ returnCoaching: [returnedOk()] });
    expect(pageMode()).toBe('verify');
    await returnWithReason();
    await send(RETURN);

    expect(pageMode()).toBe('read');
    expect(verificationPanel()).toBeNull();
  });
});

describe('breach documentation the server did not need', () => {
  // @spec SLA-BREACH-019
  it('takes the acceptCoaching result with breach null: the record is replaced, the breach fields cleared and QA Lead Verification shown compliant', async () => {
    // The browser run judged QA Lead Verification overdue; the server closed it compliant with breach null.
    const closed = acceptedWith(COMMENT);
    expect(closed.slaAttempts.at(-1)).toEqual(expect.objectContaining({ stageType: 'qa_lead_verification', outcome: 'compliant', breach: null }));
    await openVerify({ acceptCoaching: [acceptedOk()] }, overdueVerifyRecord());
    await acceptWithComment();
    expect(breachCategory(), 'the breach fields while the browser judges the stage overdue').not.toBeNull();
    await chooseOption(app.user, breachCategory(), 'Workload');
    await settle(20);
    await type(explanationBox(), EXPLANATION);
    await send(ACCEPT);

    const [sent] = sendsOf('acceptCoaching');
    expect(sent.body.breach, 'breach documentation sent').toMatchObject({ explanation: EXPLANATION });
    expect(pageMode()).toBe('read');
    expect(screen.queryByRole('combobox', { name: /Breach category/i })).toBeNull();
    expect(screen.queryByLabelText(/^Explanation/i)).toBeNull();
    expect(document.body.textContent, 'the typed explanation is not kept anywhere').not.toContain(EXPLANATION);

    const sla = mainRegion().querySelector('#sla');
    expect(sla, 'the SLA attempts section').not.toBeNull();
    const verificationRow = [...sla.querySelectorAll('tbody tr')].find((row) => (row.textContent ?? '').includes('QA Lead Verification'));
    expect(verificationRow?.textContent, 'the stored outcome of the server result').toMatch(/Met: .* business/);
    expect(sla.textContent).not.toMatch(/Missed:/);
  });
});
