// App-level tests for session and store failures of an action sent from a
// More actions dialog on the evaluation page (build slice 4, sub-slice 4c,
// area C7): `401 UNAUTHENTICATED` (the intent failed and not replayed, the
// dialog kept dirty, re-authentication as the same user re-reading the record
// before "Send again", the key reused, a moved version through the
// STALE_VERSION flow, a lost action or lost visibility through the
// preserved-text state, a different user discarding the input),
// `409 SESSION_USER_CHANGED` and the `UserSwitched` shell state, the
// retryable failures (save status Failed with Retry under the same key,
// `STORE_UNAVAILABLE` moving the shell to `StoreUnavailable`, inputs kept),
// `409 IDEMPOTENCY_CONFLICT` with "Send as a new change", and the `500`
// codes with the request ID.
//
// Staged under tests/_pending/unit/evaluation/; the 4c pre-flight moves it
// unchanged to tests/unit/evaluation/, so the imports below are relative to
// that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md
// (Results, Errors, and Conflicts: the 401, SESSION_USER_CHANGED, retryable,
// IDEMPOTENCY_CONFLICT and 500 rows; When an action disappears while the user
// is typing), the shell-and-navigation design (`StoreUnavailable`: registered
// forms kept in memory and returned with their input; `UserSwitched`: the
// banner, nothing sent, typed input never shown; Save Status: the `failed`
// row), the data-platform design (Client Data Layer: Revalidating re-reads
// the records open for editing) and the identity-access design (Client
// behavior: re-authentication, a different user discards the input, a record
// no longer visible after re-authentication closes with a notice), with
// decisions G58, G59, G60, G82 and G86 of docs/research/slice4/decisions-4.md.
//
// Surface: the Delete draft dialog (src/evaluation/dialogs/DeleteDraftDialog.jsx,
// area C5) opened by an Administrator from the page header's More actions on a
// QAS's never-submitted draft (read mode, `allowedActions: ['deleteDraft']`).
// The Administrator types the reason, so the dialog is a dirty registered
// form; its results go through src/evaluation/actionResults.js (area C6) and
// src/evaluation/EvaluationPage.jsx. The QAS's own Delete draft dialog has no
// typed input outside breach documentation, and the scoring form's own 401
// and UserSwitched rules are UI-SCORE specs (G82), so the Administrator's
// dialog is the surface these specs are exercised on in slice 4.
//
// DOM contract beyond tests/helpers/ui/evaluation-projections.js:
//   - More actions is the header button "More actions"; its menu item
//     "Delete draft" opens a dialog (role dialog or alertdialog) holding
//     "Delete draft", a field labelled "Reason" and the confirm button
//     "Delete draft" (the sibling 4c tests share this contract);
//   - after a 401 the dialog's send button reads "Send again"; after a
//     409 IDEMPOTENCY_CONFLICT it offers "Send as a new change";
//   - the preserved-text state reads "Delete draft is no longer available:
//     {reason}." with UI-DS PreservedText ("Copy text", "Dismiss");
//   - the re-authentication dialog is IAM's "Sign in again" with the field
//     "Password" and the button "Sign in" (src/shell/ReauthDialog.jsx);
//   - the save status is the top-bar button whose name holds "Not saved"
//     (UI-NAV Save Status, 4a A9); Retry is offered for a retryable failed
//     intent, in the dialog or in that button's popover (G60: both call the
//     same handler);
//   - the conflict dialog is titled "{ID} changed while you were working"
//     with Review latest and Discard my input (area C6).
// While the re-authentication dialog is open the Delete draft dialog is
// behind a modal, so queries inside it pass `hidden: true`.
//
// Not covered here, with the reason:
//   - entering UserSwitched because `GET /api/auth/me` finds another user
//     (UI-PAGE-ERR-038's second trigger): no request on the evaluation page
//     reads /api/auth/me while Ready; the boot's switch on that read is the
//     slice-2 UI-NAV-BOOT and IAM-CLIENT-006 tests, and the page's reaction
//     to the state is the same one asserted here;
//   - the reload half of UI-PAGE-ERR-046 (the Reload button discards the
//     input with the cache): it calls window.location.reload, which jsdom does
//     not implement; DATA-LIVE-028 and the UserSwitched banner tests cover it;
//   - the action panels named alongside the dialogs in these specs ship in
//     slices 5 and 6, which close the panel half.
//
// Times: fake timers at START_ISO (Thursday 2026-10-08 12:00 EDT); the draft's
// QAS Submission attempt is on track, so no breach fields appear. Vitest
// project 'ui' (jsdom). Test data only: every name, MRN and ID is fictional.

import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { APP_VERSION } from '../../../src/ui/brand.js';
import { ROLE_LABELS } from '../../../src/ui/labels.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { advance, deferred, hang, networkError, reply, replyError, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import {
  closeEvaluationPage,
  deletedDraft,
  DIRECTORY,
  EVAL_ID,
  GUARD_MESSAGE,
  mainRegion,
  MY_WORK_PATH,
  openEvaluationPage,
  ownDraft,
  PEOPLE,
  squash,
  submittedForReview,
  TEXT,
} from '../../helpers/ui/evaluation-projections.js';
import { authMeFor, bootstrapWithDirectory } from '../../helpers/ui/work-item-fixtures.js';

vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const DELETE = 'Delete draft';
const ACTION_PATH = `/api/evaluations/${EVAL_ID}/actions/deleteDraft`;
const RECORD_PATH = `/api/evaluations/${EVAL_ID}`;
const RECORD_HASH = `#/evaluations/${EVAL_ID}`;
const PASSWORD = 'CorrectHorse2026!';
const EXPIRED_MESSAGE = 'Your session has expired. Sign in again to continue.';
const NO_LONGER = `${DELETE} is no longer available:`;
const CONFLICT_TITLE = `${EVAL_ID} changed while you were working`;
const ALREADY_SENT = 'This change was already sent with different details.';
const STORE_DOWN_TITLE = "Groundline's data store is unavailable";
const ACTION_TIMEOUT_MS = 30000;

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
// Fixtures

/** The QAS's never-submitted draft as an Administrator reads it: read mode, Delete draft allowed. */
function adminDraft(overrides = {}) {
  return ownDraft({ allowedActions: ['deleteDraft'], ...overrides });
}

/** The same draft after the QAS submitted it from another tab: Delete draft is gone. */
function submittedElsewhere() {
  return submittedForReview({ version: 8, allowedActions: [] });
}

function meta(rev = 43) {
  return { storeEpoch: STORE_EPOCH, storeRev: rev };
}

/** The 200 of a committed deletion. */
function deleted() {
  return reply(200, { data: deletedDraft({ version: 8 }), meta: meta() });
}

function unauthenticated() {
  return replyError(401, 'UNAUTHENTICATED', EXPIRED_MESSAGE, { reason: 'expired' });
}

// ---------------------------------------------------------------------------
// Harness

/** Open the draft as the Administrator; `responders` answer the deleteDraft sends in order. */
async function openAsAdministrator(responders, { record = adminDraft() } = {}) {
  page = await openEvaluationPage({ role: 'administrator', records: [record] });
  page.fake.on('POST', ACTION_PATH, ...[].concat(responders));
  page.fake.on('POST', '/api/auth/login', reply(200, page.authMe));
  user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  // Testing Library's async wrapper advances fake timers only through a `jest` global (as openScoringForm installs it).
  vi.stubGlobal('jest', { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) });
  return page;
}

/** Every deleteDraft send so far. */
function sends() {
  return page.fake.requestsTo('POST', ACTION_PATH);
}

function keyOf(request) {
  return request.headers?.['idempotency-key'] ?? null;
}

function dialogs() {
  return [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')];
}

/** The open dialog whose text holds `text` and that holds no other such dialog. */
function dialogWith(text) {
  const hits = dialogs().filter((d) => (d.textContent ?? '').includes(text));
  return hits.find((d) => !hits.some((other) => other !== d && d.contains(other))) ?? null;
}

/** The Delete draft dialog: the dialog that holds the Reason field or the no-longer-available text. */
function deleteDialog() {
  return (
    dialogs().find((d) => within(d).queryByLabelText(/^Reason/i) !== null) ??
    dialogs().find((d) => squash(d.textContent).includes(squash(NO_LONGER))) ??
    null
  );
}

function reasonField(dialog = deleteDialog()) {
  return within(dialog).queryByLabelText(/^Reason/i);
}

function dialogButton(dialog, name) {
  return within(dialog).queryByRole('button', { name, hidden: true });
}

function isDisabled(element) {
  return Boolean(element?.disabled) || element?.getAttribute('aria-disabled') === 'true';
}

async function openDeleteDraft() {
  const trigger = screen.getByRole('button', { name: /More actions/i });
  trigger.focus();
  await user.keyboard('{Enter}');
  await settle(10);
  await user.click(screen.getByRole('menuitem', { name: DELETE }));
  await settle(20);
  const dialog = deleteDialog();
  expect(dialog, 'the Delete draft dialog').not.toBeNull();
  return dialog;
}

/** Open the dialog, type the reason and send once. */
async function typeAndSend() {
  const dialog = await openDeleteDraft();
  await user.type(reasonField(dialog), TEXT.deleteReason);
  await user.click(dialogButton(dialog, new RegExp(`^${DELETE}$`)));
  await settle(40);
  return dialog;
}

/** IAM's re-authentication dialog, or null. */
function reauthDialog() {
  return dialogWith('Sign in again');
}

/** Sign in again as the held user from the re-authentication dialog. */
async function signInAgain() {
  const dialog = reauthDialog();
  expect(dialog, 'the "Sign in again" dialog').not.toBeNull();
  fireEvent.change(within(dialog).getByLabelText('Password'), { target: { value: PASSWORD } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Sign in' }));
  await settle(60);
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

function preservedBlockWith(text) {
  return preservedBlocks().find((block) => (block.textContent ?? '').includes(text)) ?? null;
}

/** The top bar's save-status control while it reads "Not saved", or null. */
function notSavedStatus() {
  return screen.queryAllByRole('button', { name: /Not saved/, hidden: true })[0] ?? null;
}

/** The Retry the page offers for the failed intent: the dialog's own, or the save-status popover's (G60). */
async function activateRetry() {
  const own = dialogButton(deleteDialog(), /^Retry\b/);
  if (own) {
    fireEvent.click(own);
  } else {
    const status = notSavedStatus();
    expect(status, 'the "Not saved" save status').not.toBeNull();
    fireEvent.click(status);
    await settle(20);
    const retry = screen
      .queryAllByRole('button', { name: /^Retry\b/, hidden: true })
      .find((b) => !deleteDialog()?.contains(b));
    expect(retry, 'Retry in the save-status popover').toBeDefined();
    fireEvent.click(retry);
  }
  await settle(40);
}

function bodyHas(text) {
  return squash(document.body.textContent).includes(squash(text));
}

// ---------------------------------------------------------------------------
// 401 UNAUTHENTICATED

describe('a More actions dialog send answered 401 UNAUTHENTICATED', () => {
  // @spec UI-PAGE-ERR-030
  it('marks the intent failed and never replays it, before or after the same user signs in again', async () => {
    await openAsAdministrator([unauthenticated(), deleted()]);
    await typeAndSend();
    expect(sends()).toHaveLength(1);
    expect(reauthDialog(), 'DATA moved to SessionExpired').not.toBeNull();

    await act(async () => {
      await advance(2 * ACTION_TIMEOUT_MS);
    });
    expect(sends(), 'nothing resent while the session is expired').toHaveLength(1);

    await signInAgain();
    await act(async () => {
      await advance(2 * ACTION_TIMEOUT_MS);
    });
    expect(reauthDialog()).toBeNull();
    expect(sends(), 'nothing resent after re-authentication until the user sends again').toHaveLength(1);
    const again = dialogButton(deleteDialog(), /^Send again$/);
    expect(again, 'the failed intent is offered as "Send again"').not.toBeNull();
  });

  // @spec UI-PAGE-ERR-031
  it('keeps the dialog dirty with its typed reason through the expired session and the re-authentication', async () => {
    await openAsAdministrator([unauthenticated()]);
    await typeAndSend();

    expect(reasonField(deleteDialog())).toHaveValue(TEXT.deleteReason);
    await signInAgain();
    expect(reasonField(deleteDialog())).toHaveValue(TEXT.deleteReason);

    // Still a dirty registered form: leaving the page asks first.
    await page.navigateTo('#/work');
    expect(dialogWith('Leave without saving?'), 'the unsaved-changes guard').not.toBeNull();
  });

  // @spec UI-PAGE-ERR-032
  it('enables "Send again" only after the record re-read after re-authentication still allows the action', async () => {
    await openAsAdministrator([unauthenticated(), deleted()]);
    await typeAndSend();
    const reread = deferred();
    page.server.queues.set(EVAL_ID, [reread]);

    await signInAgain();
    const login = page.fake.requests.findIndex((r) => r.method === 'POST' && r.path === '/api/auth/login');
    const readAfter = page.fake.requests.findIndex((r, i) => i > login && r.method === 'GET' && r.path === RECORD_PATH);
    expect(readAfter, 'the record is read again after the sign-in').toBeGreaterThan(login);
    const pending = dialogButton(deleteDialog(), /^Send again$/);
    expect(pending === null || isDisabled(pending), '"Send again" is not enabled while the re-read is pending').toBe(true);

    await act(async () => {
      reread.release(reply(200, { data: adminDraft(), meta: meta() }));
    });
    await settle(60);

    const again = dialogButton(deleteDialog(), /^Send again$/);
    expect(again).not.toBeNull();
    expect(isDisabled(again)).toBe(false);
  });

  // @spec UI-PAGE-ERR-033
  it('reuses the failed intent\'s Idempotency-Key when "Send again" goes with unchanged inputs and base version', async () => {
    await openAsAdministrator([unauthenticated(), deleted()]);
    await typeAndSend();
    await signInAgain();

    fireEvent.click(dialogButton(deleteDialog(), /^Send again$/));
    await settle(60);

    const [first, second] = sends();
    expect(second, 'the second send').toBeDefined();
    expect(keyOf(first)).toMatch(/^[0-9a-f-]{36}$/i);
    expect(keyOf(second)).toBe(keyOf(first));
    expect(second.body).toEqual(first.body);
    expect(second.body).toEqual(expect.objectContaining({ baseVersion: 7, reason: TEXT.deleteReason }));
  });

  // @spec UI-PAGE-ERR-034
  it('goes through the STALE_VERSION conflict flow when the re-read record has another version, without resending on the old base', async () => {
    await openAsAdministrator([unauthenticated(), hang()]);
    await typeAndSend();
    page.server.records.set(EVAL_ID, adminDraft({ version: 8 }));

    await signInAgain();
    if (!dialogWith(CONFLICT_TITLE)) {
      // The flow may also start when the user sends again; either way it must not send on version 7.
      const again = dialogButton(deleteDialog(), /^Send again$/);
      if (again && !isDisabled(again)) fireEvent.click(again);
      await settle(40);
    }

    const conflict = dialogWith(CONFLICT_TITLE);
    expect(conflict, `the "${CONFLICT_TITLE}" conflict dialog`).not.toBeNull();
    expect(dialogButton(conflict, /Review latest/)).not.toBeNull();
    expect(dialogButton(conflict, /Discard my input/)).not.toBeNull();
    expect(sends().filter((r) => r.body?.baseVersion === 7), 'no second send on the old base version').toHaveLength(1);
  });

  // @spec UI-PAGE-ERR-035
  it('enters the preserved-text state when the re-read record no longer allows the action', async () => {
    await openAsAdministrator([unauthenticated(), deleted()]);
    await typeAndSend();
    page.server.records.set(EVAL_ID, submittedElsewhere());

    await signInAgain();

    expect(bodyHas(NO_LONGER)).toBe(true);
    expect(preservedBlockWith(TEXT.deleteReason), 'the typed reason in a PreservedText block').not.toBeNull();
    const again = dialogButton(deleteDialog(), /^Send again$/);
    expect(again === null || isDisabled(again)).toBe(true);
    expect(sends()).toHaveLength(1);
  });

  // @spec UI-PAGE-ERR-035, UI-PAGE-KEEP-009, DATA-LOAD-012, IAM-CLIENT-020
  it('closes the record with the record guard notice and keeps the typed reason when the re-read finds it no longer visible', async () => {
    await openAsAdministrator([unauthenticated(), deleted()]);
    await typeAndSend();
    page.server.records.delete(EVAL_ID);

    await signInAgain();

    expect(window.location.hash, 'the user stays on the page while the dialog is dirty').toBe(RECORD_HASH);
    expect(squash(mainRegion().textContent)).toContain(squash(GUARD_MESSAGE));
    expect(document.getElementById('summary'), 'the record column is replaced').toBeNull();
    expect(preservedBlockWith(TEXT.deleteReason)).not.toBeNull();
    expect(bodyHas('Your unsaved work cannot be sent from here'), 'no forced-navigation dialog').toBe(false);
    expect(sends()).toHaveLength(1);
  });

  // @spec UI-PAGE-KEEP-010, UI-NAV-FORCED-002
  it('leaving the page whose record the re-read found gone, with the dialog still dirty, is a forced navigation', async () => {
    await openAsAdministrator([unauthenticated(), deleted()]);
    await typeAndSend();
    page.server.records.delete(EVAL_ID);
    await signInAgain();
    expect(squash(mainRegion().textContent)).toContain(squash(GUARD_MESSAGE));

    await page.navigateTo('#/work');

    expect(dialogWith('Leave without saving?'), 'not the unsaved-changes prompt').toBeNull();
    const forced = dialogWith('Your unsaved work cannot be sent from here');
    expect(forced, 'the forced-navigation dialog').not.toBeNull();
    expect(within(forced).queryByRole('button', { name: 'Stay' })).toBeNull();
    expect(within(forced).getAllByRole('button', { name: 'Continue' })).toHaveLength(1);
  });

  // @spec IAM-CLIENT-020, DATA-LOAD-012
  it('closes a read-only record through the record guard with its toast when the re-read after re-authentication finds it gone', async () => {
    await openAsAdministrator([deleted()]);
    expect(document.getElementById('summary'), 'the record is on screen').not.toBeNull();
    // A background refetch of the open record meets an expired session.
    page.server.queues.set(EVAL_ID, [unauthenticated()]);
    await page.replaceRecord(adminDraft({ version: 8 }));
    expect(reauthDialog(), 'DATA moved to SessionExpired').not.toBeNull();
    page.server.records.delete(EVAL_ID);

    await signInAgain();

    expect(squash(mainRegion().textContent)).toContain(squash(GUARD_MESSAGE));
    expect(document.getElementById('summary'), 'the record column is gone').toBeNull();
    expect(screen.getAllByRole('button', { name: 'Dismiss notification' }).length, 'the toast giving the reason').toBeGreaterThan(0);
    expect(bodyHas('Your unsaved work cannot be sent from here'), 'no dirty form, no forced-navigation dialog').toBe(false);
  });

  // @spec UI-PAGE-ERR-036
  it('discards the typed reason, unshown, when a different user signs in', async () => {
    await openAsAdministrator([unauthenticated(), deleted()]);
    await typeAndSend();
    const lead = authMeFor('qa_lead');
    page.fake.on('GET', '/api/auth/me', reply(200, lead));
    page.fake.on('GET', '/api/bootstrap', reply(200, bootstrapWithDirectory(lead, DIRECTORY)));
    page.fake.on('POST', MY_WORK_PATH, reply(200, { data: { items: [] }, meta: { ...meta(), nextChangeAtIso: null } }));
    page.fake.on(
      'POST',
      '/api/notifications/queries/summary',
      reply(200, { data: { recipientUserId: lead.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta: meta() }),
    );

    await signInAgain();
    await settle(60);

    expect(bodyHas(TEXT.deleteReason), 'the reason is shown nowhere').toBe(false);
    expect(screen.queryAllByDisplayValue(TEXT.deleteReason)).toHaveLength(0);
    expect(preservedBlocks()).toHaveLength(0);
    expect(sends()).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// 409 SESSION_USER_CHANGED and UserSwitched

function sessionUserChanged() {
  const lead = PEOPLE.qa_lead;
  return replyError(409, 'SESSION_USER_CHANGED', 'This browser is now signed in as someone else.', {
    sessionUser: { id: lead.id, name: lead.name, role: lead.role },
  });
}

describe('a More actions dialog send answered 409 SESSION_USER_CHANGED', () => {
  // @spec UI-PAGE-ERR-037
  it('moves the shell to UserSwitched with the browser-switched banner', async () => {
    await openAsAdministrator([sessionUserChanged(), deleted()]);
    await typeAndSend();

    const name = PEOPLE.qa_lead.name;
    expect(bodyHas(`This browser is now signed in as ${name} (${ROLE_LABELS.qa_lead}). Reload to continue as ${name}.`)).toBe(true);
  });

  // @spec UI-PAGE-ERR-038
  it('disables the dialog and sends nothing further from it', async () => {
    await openAsAdministrator([sessionUserChanged(), deleted()]);
    await typeAndSend();
    const requestsBefore = page.fake.requests.length;

    // Under UserSwitched the shell renders no routed page (IAM-CLIENT-006, UI-SCORE-QUEUE-034): the dialog is gone
    // with the page, so nothing on screen can send it.
    const dialog = deleteDialog();
    expect(dialog, 'no dialog under UserSwitched').toBeNull();
    const send = screen.queryAllByRole('button', { name: /^(Delete draft|Send again|Retry)$/, hidden: true })[0] ?? null;
    expect(send === null || isDisabled(send)).toBe(true);
    const field = screen.queryByLabelText(/^Reason/i);
    expect(field === null || field.disabled || field.readOnly).toBe(true);
    const more = screen.queryAllByRole('button', { name: /More actions/i, hidden: true })[0];
    expect(more === undefined || isDisabled(more), 'More actions is disabled too').toBe(true);

    if (send) fireEvent.click(send);
    if (field) fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true });
    await act(async () => {
      await advance(ACTION_TIMEOUT_MS);
    });

    expect(sends()).toHaveLength(1);
    expect(page.fake.requests.slice(requestsBefore).filter((r) => r.method === 'POST'), 'no write of any kind').toHaveLength(0);
  });

  // @spec UI-PAGE-ERR-046
  it('never offers the typed reason in a PreservedText block or for copy, even when the record later changes', async () => {
    await openAsAdministrator([sessionUserChanged(), deleted()]);
    await typeAndSend();

    await page.replaceRecord(submittedElsewhere());

    expect(preservedBlocks(), 'no PreservedText block').toHaveLength(0);
    expect(screen.queryAllByRole('button', { name: /Copy text/i, hidden: true })).toHaveLength(0);
    expect(bodyHas(TEXT.deleteReason), 'the reason is not shown as text anywhere').toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Retryable failures

const RETRYABLE = [
  ['503 STORE_BUSY', () => replyError(503, 'STORE_BUSY', 'The data store is busy. Try again in a moment.'), 0],
  ['503 STORE_WRITE_FAILED', () => replyError(503, 'STORE_WRITE_FAILED', 'The change could not be written. Try again.'), 0],
  ['409 REQUEST_IN_PROGRESS', () => replyError(409, 'REQUEST_IN_PROGRESS', 'This change is still being processed. Try again in a moment.'), 0],
  ['a network error', () => networkError(), 0],
  ['a timeout', () => hang(), ACTION_TIMEOUT_MS + 1],
];

describe('a More actions dialog send that fails with a retryable failure', () => {
  // @spec UI-PAGE-ERR-039, UI-PAGE-ERR-042
  it.each(RETRYABLE)('after %s sets the save status to Failed with Retry and keeps every input', async (_label, failure, waitMs) => {
    await openAsAdministrator([failure(), deleted()]);
    await typeAndSend();
    if (waitMs > 0) {
      await act(async () => {
        await advance(waitMs);
      });
      await settle(20);
    }

    expect(notSavedStatus(), 'the top-bar save status reads "Not saved"').not.toBeNull();
    const dialog = deleteDialog();
    expect(dialog, 'the dialog stays open').not.toBeNull();
    expect(reasonField(dialog)).toHaveValue(TEXT.deleteReason);
    expect(sends(), 'never resent automatically').toHaveLength(1);

    // Failed "with Retry": the dialog's own Retry, or the save-status popover's (G60).
    let retry = dialogButton(dialog, /^Retry\b/);
    if (!retry) {
      fireEvent.click(notSavedStatus());
      await settle(20);
      retry = screen.queryAllByRole('button', { name: /^Retry\b/, hidden: true }).find((b) => !deleteDialog()?.contains(b)) ?? null;
    }
    expect(retry, 'Retry is offered').not.toBeNull();
    expect(isDisabled(retry), 'Retry is enabled').toBe(false);
    expect(sends(), 'offering Retry sends nothing').toHaveLength(1);
  });

  // @spec UI-PAGE-ERR-040
  it('resends with the same Idempotency-Key and body when the user activates Retry', async () => {
    await openAsAdministrator([replyError(503, 'STORE_BUSY', 'The data store is busy. Try again in a moment.'), deleted()]);
    await typeAndSend();

    await activateRetry();

    const [first, second] = sends();
    expect(second, 'the retried send').toBeDefined();
    expect(keyOf(second)).toBe(keyOf(first));
    expect(second.body).toEqual(first.body);
  });

  // @spec UI-PAGE-ERR-041, UI-PAGE-ERR-042
  it('moves the shell to StoreUnavailable on 503 STORE_UNAVAILABLE and returns the dialog with its reason when the store is back', async () => {
    await openAsAdministrator([replyError(503, 'STORE_UNAVAILABLE', 'The data store is unavailable.'), deleted()]);
    await typeAndSend();

    expect(bodyHas(STORE_DOWN_TITLE), 'the StoreUnavailable screen').toBe(true);

    page.fake.on('GET', '/api/health', reply(200, { status: 'ok', appVersion: APP_VERSION, reason: null }));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await settle(80);

    expect(bodyHas(STORE_DOWN_TITLE)).toBe(false);
    expect(screen.queryAllByDisplayValue(TEXT.deleteReason), 'the reason comes back with the page').toHaveLength(1);
    expect(sends()).toHaveLength(1);
  });

  // @spec UI-PAGE-ERR-039
  it('after 503 STORE_UNAVAILABLE sets the save status to Failed with Retry once the store is back, and sends nothing more', async () => {
    await openAsAdministrator([replyError(503, 'STORE_UNAVAILABLE', 'The data store is unavailable.'), deleted()]);
    await typeAndSend();
    expect(bodyHas(STORE_DOWN_TITLE), 'the StoreUnavailable screen').toBe(true);

    page.fake.on('GET', '/api/health', reply(200, { status: 'ok', appVersion: APP_VERSION, reason: null }));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await settle(80);
    expect(bodyHas(STORE_DOWN_TITLE)).toBe(false);

    expect(notSavedStatus(), 'the top-bar save status reads "Not saved"').not.toBeNull();
    const dialog = deleteDialog();
    let retry = dialog ? dialogButton(dialog, /^Retry\b/) : null;
    if (!retry) {
      fireEvent.click(notSavedStatus());
      await settle(20);
      retry = screen.queryAllByRole('button', { name: /^Retry\b/, hidden: true }).find((b) => !deleteDialog()?.contains(b)) ?? null;
    }
    expect(retry, 'Retry is offered').not.toBeNull();
    expect(isDisabled(retry), 'Retry is enabled').toBe(false);
    expect(sends(), 'never resent automatically').toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// 409 IDEMPOTENCY_CONFLICT

function idempotencyConflict() {
  return replyError(409, 'IDEMPOTENCY_CONFLICT', 'This Idempotency-Key was used with a different request.');
}

describe('a More actions dialog send answered 409 IDEMPOTENCY_CONFLICT', () => {
  // @spec UI-PAGE-ERR-043
  it('shows "This change was already sent with different details." and keeps the inputs', async () => {
    await openAsAdministrator([idempotencyConflict(), deleted()]);
    await typeAndSend();

    const dialog = deleteDialog();
    expect(squash(dialog.textContent)).toContain(squash(ALREADY_SENT));
    expect(reasonField(dialog)).toHaveValue(TEXT.deleteReason);
    expect(sends()).toHaveLength(1);
  });

  // @spec UI-PAGE-ERR-044
  it('sends a new intent with a new Idempotency-Key on "Send as a new change"', async () => {
    await openAsAdministrator([idempotencyConflict(), deleted()]);
    await typeAndSend();

    await user.click(dialogButton(deleteDialog(), /^Send as a new change$/));
    await settle(40);

    const [first, second] = sends();
    expect(second, 'the new intent').toBeDefined();
    expect(keyOf(second)).toMatch(/^[0-9a-f-]{36}$/i);
    expect(keyOf(second)).not.toBe(keyOf(first));
    expect(second.body).toEqual(expect.objectContaining({ baseVersion: 7, reason: TEXT.deleteReason }));
  });
});

// ---------------------------------------------------------------------------
// 500 INTEGRITY_VIOLATION and INTERNAL_ERROR

describe('a More actions dialog send answered 500', () => {
  // @spec UI-PAGE-ERR-045
  it.each([
    ['INTEGRITY_VIOLATION', 'The change would break a data rule and was not saved.'],
    ['INTERNAL_ERROR', 'Groundline hit an unexpected error. Try again.'],
  ])('shows a danger message with the request ID stating nothing was saved after %s, and keeps the inputs', async (code, message) => {
    const requestId = `req-${code.toLowerCase().replace(/_/g, '-')}`;
    await openAsAdministrator([replyError(500, code, message, { requestId })]);
    await typeAndSend();

    const dialog = deleteDialog();
    // The smallest element of the dialog that holds both the request ID and the nothing-saved statement.
    const holders = [...dialog.querySelectorAll('*')].filter((el) => (el.textContent ?? '').includes(requestId) && /nothing was saved/i.test(el.textContent ?? ''));
    const danger = holders.find((el) => !holders.some((other) => other !== el && el.contains(other)));
    expect(danger, 'a danger message holding the request ID and stating nothing was saved').toBeDefined();
    expect(reasonField(dialog)).toHaveValue(TEXT.deleteReason);
    expect(sends()).toHaveLength(1);
  });
});
