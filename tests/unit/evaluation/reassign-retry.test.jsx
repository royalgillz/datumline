// App-level tests for the retryable failures, the idempotency conflict, the
// UserSwitched state and the request ID of a Reassign stage owner send (build
// slice 7, sub-slice 7b, area B5): Retry after a retryable failure resends
// under the intent's same Idempotency-Key, `503 STORE_UNAVAILABLE` also moves
// the shell to `StoreUnavailable`, every input stays through a retryable
// failure, `409 IDEMPOTENCY_CONFLICT` shows its message with the inputs kept
// and "Send as a new change" sends a new intent under a new key, the typed
// reason is never offered in a `PreservedText` block or for copy while the
// shell is in `UserSwitched`, and the failed response's `details.requestId`
// is offered with Copy request ID in the dialog that sent it.
//
// The dialog is src/evaluation/dialogs/ReassignStageOwnerDialog.jsx (G155),
// opened from the header's More actions menu and built on `useActionDialog`
// (src/evaluation/dialogs/actionDialog.jsx), whose results go through the
// shared `handleActionResult` (src/evaluation/actionResults.js).
//
// Staged under tests/_pending/slice7/unit/evaluation/; the 7b pre-flight
// moves it to tests/unit/evaluation/ (G173), so the imports below are
// relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md
// (Results, Errors, and Conflicts: the retryable, IDEMPOTENCY_CONFLICT and
// request ID rows; Dialogs from More actions: Reassign stage owner), the
// shell-and-navigation design (`StoreUnavailable`: registered forms kept in
// memory and returned with their input; `UserSwitched`: typed input never
// shown; Save Status: the `failed` row with Retry), the SLA design (Active
// Attempt Reassignment: body `{ baseVersion, attemptId, newOwner, reason }`)
// and decisions G155, G156, G173 and G174 of
// docs/research/slice7/decisions-7.md. The same rules on the Delete draft
// dialog and the review panel are tests/unit/evaluation/session-failures.test.jsx
// and review-panel-session.test.jsx, whose harness this file follows.
//
// Partial in slice 7 (G174): every UI-PAGE-ERR ID cited here is the Reassign
// half; the Reopen and correction dialogs join in slice 10; the markers
// are [x].
//
// Not covered here, with the reason: the reload half of UI-PAGE-ERR-046 (the
// Reload button discards the input with the cache) calls
// window.location.reload, which jsdom does not implement; DATA-LIVE-028 and
// the UserSwitched banner tests cover it.
//
// Fixture: tests/helpers/ui/reassign-projections.js poolReview, the submitted
// evaluation at version 7 whose open QA Lead Review attempt is owned by the
// QA Lead pool, with `allowedActions` [REASSIGN_ENTRY]. The client directory
// (DIRECTORY) holds one QA Lead, so the dialog's only owner choice is that
// QA Lead (the pool, the current owner, is left out, G156). The attempt is on
// time at START_ISO, so no breach fields appear. Roles: the QA Lead and the
// Administrator.
//
// DOM contract (with the 7a dialog tests and session-failures.test.jsx):
//   - the header button "More actions" opens a menu whose item
//     ACTION_LABELS.reassignSlaOwner ("Reassign stage owner") opens a dialog
//     (role dialog or alertdialog) with one owner combobox (options named by
//     the user name), a textbox whose name holds "Reason" and the primary
//     button "Reassign";
//   - after a 409 IDEMPOTENCY_CONFLICT the dialog offers "Send as a new
//     change";
//   - the save status is the top-bar button whose name holds "Not saved";
//     Retry is offered in the dialog or in that button's popover (G60: both
//     call the same handler);
//   - the request ID is offered by a button "Copy request ID";
//   - UI-DS PreservedText carries "Copy text" and "Dismiss".
//
// Times: fake timers at START_ISO (Thursday 2026-10-08 12:00 EDT); the action
// timeout is 30 s (src/data/api.js). Vitest project 'ui' (jsdom). Test data
// only: every name and ID is fictional.

import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { APP_VERSION } from '../../../src/ui/brand.js';
import { ACTION_LABELS, ROLE_LABELS } from '../../../src/ui/labels.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { advance, hang, networkError, reply, replyError, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import { closeEvaluationPage, openEvaluationPage, pageHeader, squash, stubClipboard } from '../../helpers/ui/evaluation-projections.js';
import { afterReassignment, EVAL_ID, PEOPLE, poolReview } from '../../helpers/ui/reassign-projections.js';

vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const MENU_ITEM = ACTION_LABELS.reassignSlaOwner;
const SEND = 'Reassign';
const ACTION_PATH = `/api/evaluations/${EVAL_ID}/actions/reassignSlaOwner`;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const REASON = 'Covering the review while the pool is short this week.';
const OWNER = PEOPLE.qa_lead;
const ALREADY_SENT = 'This change was already sent with different details.';
const STORE_DOWN_TITLE = "Groundline's data store is unavailable";
const ACTION_TIMEOUT_MS = 30000;

const ROLES = [
  ['the QA Lead', 'qa_lead'],
  ['the Administrator', 'administrator'],
];

let page;
let user;

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeEvaluationPage();
  cleanup();
  page = undefined;
  user = undefined;
});

// ---------------------------------------------------------------------------
// Responses

function meta(rev = 43) {
  return { storeEpoch: STORE_EPOCH, storeRev: rev };
}

/** The 2xx of a committed reassignment of the pool review to the QA Lead. */
function reassigned() {
  return reply(200, {
    data: afterReassignment(poolReview(), OWNER, { reason: REASON }),
    effects: { created: [], changed: [] },
    meta: { ...meta(), auditEventIds: [], idempotentReplay: false },
  });
}

const storeBusy = (requestId) => replyError(503, 'STORE_BUSY', 'The data store is busy. Try again in a moment.', requestId ? { requestId } : {});
const storeUnavailable = () => replyError(503, 'STORE_UNAVAILABLE', 'The data store is unavailable.');
const idempotencyConflict = (requestId) =>
  replyError(409, 'IDEMPOTENCY_CONFLICT', 'This Idempotency-Key was used with a different request.', requestId ? { requestId } : {});

/** 409 SESSION_USER_CHANGED naming `other` as the browser's new user. */
function sessionUserChanged(other) {
  return replyError(409, 'SESSION_USER_CHANGED', 'This browser is now signed in as someone else.', {
    sessionUser: { id: other.id, name: other.name, role: other.role },
  });
}

// ---------------------------------------------------------------------------
// Harness

/** Open the pool review as `role`; `responders` answer the reassignSlaOwner sends in order. */
async function openAs(role, responders) {
  page = await openEvaluationPage({ role, records: [poolReview()] });
  page.fake.on('POST', ACTION_PATH, ...[].concat(responders));
  user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  // Testing Library's async wrapper advances fake timers only through a `jest` global (as openScoringForm installs it).
  vi.stubGlobal('jest', { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) });
  return page;
}

function sends() {
  return page.fake.requestsTo('POST', ACTION_PATH);
}

function keyOf(request) {
  return request.headers?.['idempotency-key'] ?? null;
}

function dialogs() {
  return [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')];
}

/** The Reassign stage owner dialog: the dialog that holds the Reason textbox and the owner combobox. */
function reassignDialog() {
  return (
    dialogs().find(
      (d) => within(d).queryByRole('textbox', { name: /reason/i, hidden: true }) !== null && within(d).queryByRole('combobox', { hidden: true }) !== null,
    ) ?? null
  );
}

function reasonBox(dialog = reassignDialog()) {
  return within(dialog).queryByRole('textbox', { name: /reason/i, hidden: true });
}

function ownerBox(dialog = reassignDialog()) {
  return within(dialog).queryByRole('combobox', { hidden: true });
}

/** What the owner combobox shows: its value and its text, whitespace removed. */
function ownerShown(dialog = reassignDialog()) {
  const box = ownerBox(dialog);
  return squash(`${box?.value ?? ''}${box?.textContent ?? ''}`);
}

function dialogButton(dialog, name) {
  return within(dialog).queryByRole('button', { name, hidden: true });
}

function isDisabled(element) {
  return Boolean(element?.disabled) || element?.getAttribute('aria-disabled') === 'true';
}

function bodyHas(text) {
  return squash(document.body.textContent).includes(squash(text));
}

async function openReassignDialog() {
  const trigger = within(pageHeader()).getByRole('button', { name: 'More actions' });
  trigger.focus();
  await user.keyboard('{Enter}');
  await settle(10);
  await user.click(screen.getByRole('menuitem', { name: MENU_ITEM }));
  await settle(20);
  const dialog = reassignDialog();
  expect(dialog, 'the Reassign stage owner dialog').not.toBeNull();
  return dialog;
}

/** Open the dialog, choose the QA Lead, type the reason and send once. */
async function chooseTypeAndSend() {
  const dialog = await openReassignDialog();
  await user.click(ownerBox(dialog));
  await settle(10);
  await user.click(within(document.body).getByRole('option', { name: OWNER.name }));
  await settle(20);
  await user.type(reasonBox(), REASON);
  await user.click(dialogButton(reassignDialog(), new RegExp(`^${SEND}$`)));
  await settle(40);
  expect(sends(), 'one Reassign send').toHaveLength(1);
  return reassignDialog();
}

/** The top bar's save-status control while it reads "Not saved", or null. */
function notSavedStatus() {
  return screen.queryAllByRole('button', { name: /Not saved/, hidden: true })[0] ?? null;
}

/** The Retry the page offers for the failed intent: the dialog's own, or the save-status popover's (G60). */
async function findRetry() {
  const own = reassignDialog() ? dialogButton(reassignDialog(), /^Retry\b/) : null;
  if (own) return own;
  const status = notSavedStatus();
  expect(status, 'the "Not saved" save status').not.toBeNull();
  fireEvent.click(status);
  await settle(20);
  return screen.queryAllByRole('button', { name: /^Retry\b/, hidden: true }).find((b) => !reassignDialog()?.contains(b)) ?? null;
}

/**
 * The PreservedText blocks on screen: each "Copy text" button's nearest ancestor that also holds "Dismiss" and
 * text beyond its controls (UI-DS PreservedText puts Copy text and Dismiss in one row below the text).
 */
function preservedBlocks() {
  const holdsDismiss = (node) => [...node.querySelectorAll('button')].some((x) => x.textContent.trim() === 'Dismiss');
  const controlsText = (node) => [...node.querySelectorAll('button, [role="status"]')].map((x) => x.textContent).join('');
  return [...document.querySelectorAll('button')]
    .filter((b) => b.textContent.trim() === 'Copy text')
    .map((b) => {
      let node = b.parentElement;
      while (node && !(holdsDismiss(node) && squash(node.textContent) !== squash(controlsText(node)))) node = node.parentElement;
      return node;
    })
    .filter(Boolean);
}

/** Every input of the dialog is as the user left it: the chosen owner and the typed reason. */
function expectInputsKept(dialog = reassignDialog()) {
  expect(dialog, 'the dialog stays open').not.toBeNull();
  expect(reasonBox(dialog)).toHaveValue(REASON);
  expect(ownerShown(dialog), 'the chosen owner stays selected').toContain(squash(OWNER.name));
}

// ---------------------------------------------------------------------------
// Retryable failures

const RETRYABLE = [
  ['503 STORE_BUSY', () => storeBusy(), 0],
  ['503 STORE_WRITE_FAILED', () => replyError(503, 'STORE_WRITE_FAILED', 'The change could not be written. Try again.'), 0],
  ['409 REQUEST_IN_PROGRESS', () => replyError(409, 'REQUEST_IN_PROGRESS', 'This change is still being processed. Try again in a moment.'), 0],
  ['a network error', () => networkError(), 0],
  ['a timeout', () => hang(), ACTION_TIMEOUT_MS + 1],
];

describe.each(ROLES)('a Reassign send by %s that fails with a retryable failure', (_who, role) => {
  // @spec UI-PAGE-ERR-042
  it.each(RETRYABLE)('after %s keeps the chosen owner and the typed reason, and resends nothing by itself', async (_label, failure, waitMs) => {
    await openAs(role, [failure(), reassigned()]);
    await chooseTypeAndSend();
    if (waitMs > 0) {
      await act(async () => {
        await advance(waitMs);
      });
      await settle(20);
    }

    expectInputsKept();
    expect(sends(), 'never resent automatically').toHaveLength(1);
  });

  // @spec UI-PAGE-ERR-040
  it.each(RETRYABLE)('after %s resends with the same Idempotency-Key and body when the user activates Retry', async (_label, failure, waitMs) => {
    await openAs(role, [failure(), reassigned()]);
    await chooseTypeAndSend();
    if (waitMs > 0) {
      await act(async () => {
        await advance(waitMs);
      });
      await settle(20);
    }

    const retry = await findRetry();
    expect(retry, 'Retry is offered').not.toBeNull();
    expect(isDisabled(retry), 'Retry is enabled').toBe(false);
    fireEvent.click(retry);
    await settle(40);

    const [first, second] = sends();
    expect(second, 'the retried send').toBeDefined();
    expect(keyOf(first)).toMatch(UUID_V4);
    expect(keyOf(second)).toBe(keyOf(first));
    expect(second.body).toEqual(first.body);
    expect(second.body).toEqual({
      baseVersion: 7,
      attemptId: poolReview().activeAttempt.attemptId,
      newOwner: { ownerKind: 'user', ownerUserId: OWNER.id },
      reason: REASON,
    });
  });

  // @spec UI-PAGE-ERR-041, UI-PAGE-ERR-042
  it('moves the shell to StoreUnavailable on 503 STORE_UNAVAILABLE and returns the dialog with its inputs when the store is back', async () => {
    await openAs(role, [storeUnavailable(), reassigned()]);
    await chooseTypeAndSend();

    expect(bodyHas(STORE_DOWN_TITLE), 'the StoreUnavailable screen').toBe(true);
    expect(sends(), 'nothing resent while the store is unavailable').toHaveLength(1);

    page.fake.on('GET', '/api/health', reply(200, { status: 'ok', appVersion: APP_VERSION, reason: null }));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await settle(80);

    expect(bodyHas(STORE_DOWN_TITLE)).toBe(false);
    expect(screen.queryAllByDisplayValue(REASON), 'the reason comes back with the page').toHaveLength(1);
    expectInputsKept();
    expect(sends()).toHaveLength(1);
  });

  // @spec UI-PAGE-ERR-040
  it('resends under the same Idempotency-Key when the user activates Retry after the store is back from STORE_UNAVAILABLE', async () => {
    await openAs(role, [storeUnavailable(), reassigned()]);
    await chooseTypeAndSend();
    page.fake.on('GET', '/api/health', reply(200, { status: 'ok', appVersion: APP_VERSION, reason: null }));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await settle(80);
    expect(bodyHas(STORE_DOWN_TITLE)).toBe(false);

    const retry = await findRetry();
    expect(retry, 'Retry is offered for the failed intent').not.toBeNull();
    fireEvent.click(retry);
    await settle(40);

    const [first, second] = sends();
    expect(second, 'the retried send').toBeDefined();
    expect(keyOf(second)).toBe(keyOf(first));
    expect(second.body).toEqual(first.body);
  });
});

// ---------------------------------------------------------------------------
// 409 IDEMPOTENCY_CONFLICT

describe.each(ROLES)('a Reassign send by %s answered 409 IDEMPOTENCY_CONFLICT', (_who, role) => {
  // @spec UI-PAGE-ERR-043
  it('shows "This change was already sent with different details." and keeps the chosen owner and the reason', async () => {
    await openAs(role, [idempotencyConflict(), reassigned()]);
    const dialog = await chooseTypeAndSend();

    expect(dialog, 'the dialog stays open').not.toBeNull();
    expect(squash(dialog.textContent)).toContain(squash(ALREADY_SENT));
    expectInputsKept(dialog);
    expect(sends()).toHaveLength(1);
  });

  // @spec UI-PAGE-ERR-044
  it('sends a new intent with a new Idempotency-Key and the same inputs on "Send as a new change"', async () => {
    await openAs(role, [idempotencyConflict(), reassigned()]);
    await chooseTypeAndSend();

    const fresh = dialogButton(reassignDialog(), /^Send as a new change$/);
    expect(fresh, '"Send as a new change" is offered').not.toBeNull();
    await user.click(fresh);
    await settle(40);

    const [first, second] = sends();
    expect(second, 'the new intent').toBeDefined();
    expect(keyOf(second)).toMatch(UUID_V4);
    expect(keyOf(second)).not.toBe(keyOf(first));
    expect(second.body).toEqual({
      baseVersion: 7,
      attemptId: poolReview().activeAttempt.attemptId,
      newOwner: { ownerKind: 'user', ownerUserId: OWNER.id },
      reason: REASON,
    });
  });
});

// ---------------------------------------------------------------------------
// UserSwitched

describe.each(ROLES)('a Reassign send by %s answered 409 SESSION_USER_CHANGED', (_who, role) => {
  // @spec UI-PAGE-ERR-046
  it('never offers the typed reason in a PreservedText block or for copy, even when the record later drops Reassign', async () => {
    const other = role === 'qa_lead' ? PEOPLE.administrator : PEOPLE.qa_lead;
    await openAs(role, [sessionUserChanged(other), reassigned()]);
    await chooseTypeAndSend();
    expect(
      bodyHas(`This browser is now signed in as ${other.name} (${ROLE_LABELS[other.role]}).`),
      'the shell is in UserSwitched',
    ).toBe(true);

    // The stage moved elsewhere: the record no longer offers Reassign, which would otherwise preserve the text.
    await page.replaceRecord(afterReassignment(poolReview(), OWNER, { allowedActions: [] }));

    expect(preservedBlocks(), 'no PreservedText block').toHaveLength(0);
    expect(screen.queryAllByRole('button', { name: /Copy text/i, hidden: true })).toHaveLength(0);
    expect(bodyHas(REASON), 'the reason is not shown as text anywhere').toBe(false);
    expect(screen.queryAllByDisplayValue(REASON), 'the reason is in no field on screen').toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// The request ID of a failed send

describe.each(ROLES)('the request ID of a failed Reassign send by %s', (_who, role) => {
  // @spec UI-PAGE-ERR-047
  it.each([
    ['STORE_BUSY', () => storeBusy('req-reassign-busy'), 'req-reassign-busy'],
    ['IDEMPOTENCY_CONFLICT', () => idempotencyConflict('req-reassign-idem'), 'req-reassign-idem'],
    [
      'VALIDATION_FAILED',
      () =>
        reply(422, {
          error: {
            code: 'VALIDATION_FAILED',
            message: 'Some values need attention.',
            fields: { reason: 'Explain the reassignment in at least 10 characters.' },
            details: { requestId: 'req-reassign-validation' },
          },
        }),
      'req-reassign-validation',
    ],
    ['INTERNAL_ERROR', () => replyError(500, 'INTERNAL_ERROR', 'Groundline hit an unexpected error. Try again.', { requestId: 'req-reassign-internal' }), 'req-reassign-internal'],
    ['an unlisted code', () => replyError(418, 'TEAPOT_REFUSED', 'The server refused this change.', { requestId: 'req-reassign-other' }), 'req-reassign-other'],
  ])('offers the request ID of %s with Copy request ID in the dialog that sent it', async (_label, answer, requestId) => {
    await openAs(role, [answer()]);
    // After the page opens: userEvent.setup() replaces navigator.clipboard with its own stub.
    const clipboard = stubClipboard();
    try {
      const dialog = await chooseTypeAndSend();

      expect(dialog, 'the dialog stays open').not.toBeNull();
      const copy = dialogButton(dialog, /Copy request ID/);
      expect(copy, 'a Copy request ID button inside the Reassign dialog').not.toBeNull();
      fireEvent.click(copy);
      await settle(10);
      expect(clipboard.writeText).toHaveBeenCalledWith(requestId);
    } finally {
      clipboard.restore();
    }
  });
});
