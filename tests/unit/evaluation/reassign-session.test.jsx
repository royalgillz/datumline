// App-level tests for access loss and session failures of a send from the
// Reassign stage owner dialog on the evaluation page (build slice 7,
// sub-slice 7b, area B4): `403 FORBIDDEN` and `404 NOT_FOUND` (the user stays
// on the page behind the record guard with the dirty dialog in its
// preserved-text state), `401 UNAUTHENTICATED` (the intent failed and not
// replayed, the dialog kept dirty, re-authentication as the same user
// re-reading the record before "Send again", the key reused, a moved version
// through the STALE_VERSION flow, a lost action or lost visibility through the
// preserved-text state, a different user discarding the input) and
// `409 SESSION_USER_CHANGED` with the `UserSwitched` shell state.
//
// These are the Reassign halves of the rules the slice-4 More actions dialog
// tests (tests/unit/evaluation/session-failures.test.jsx and
// dialog-errors.test.jsx) and the slice-5 panel tests
// (review-panel-session.test.jsx) cover; this file follows their harness and
// DOM contract.
//
// Staged under tests/_pending/slice7/unit/evaluation/; the 7b pre-flight
// moves it to tests/unit/evaluation/ (decision G173), so the imports below
// are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md
// (Results, Errors, and Conflicts: the FORBIDDEN and NOT_FOUND, 401 and
// SESSION_USER_CHANGED rows; When an action disappears while the user is
// typing; Dialogs from More actions: Reassign stage owner), the
// shell-and-navigation design (`UserSwitched`: the banner, nothing sent) and
// the identity-access design (Client behavior: re-authentication, a different
// user discards the input), with decisions G155, G156 and G174 of
// docs/research/slice7/decisions-7.md.
//
// Surface: the Reassign stage owner dialog
// (src/evaluation/dialogs/ReassignStageOwnerDialog.jsx, G155, built on
// `useActionDialog` of src/evaluation/dialogs/actionDialog.jsx) opened from
// the header's More actions on a submitted record whose open QA Lead Review
// attempt is owned by the QA Lead pool. The reader (the QA Lead or the
// Administrator) chooses the named QA Lead (the pool, the current owner, is
// left out, G156) and types the reason, so the dialog is a dirty registered
// form; its results go through src/evaluation/actionResults.js and
// src/evaluation/EvaluationPage.jsx. The record holds only `reassignSlaOwner`
// for the reader, so the page is in read mode and renders no action panel.
//
// DOM contract (with the sibling 7b tests and session-failures.test.jsx):
//   - the header More actions menu item "Reassign stage owner" opens a dialog
//     (role dialog or alertdialog) whose owner field is its only combobox
//     (UI-DS Combobox, options role option named by the person), whose reason
//     field is the textbox whose name holds "Reason", and whose primary
//     button is "Reassign" (G156);
//   - after a 401 the primary button reads "Send again";
//   - the preserved-text state reads "Reassign stage owner is no longer
//     available: {reason}." with UI-DS PreservedText ("Copy text",
//     "Dismiss");
//   - the re-authentication dialog is IAM's "Sign in again" with the field
//     "Password" and the button "Sign in" (src/shell/ReauthDialog.jsx);
//   - the conflict dialog is titled "{ID} changed while you were working"
//     with Review latest and Discard my input.
// While the re-authentication dialog is open the Reassign dialog is behind a
// modal, so queries inside it pass `hidden: true`.
//
// Not covered here, with the reason:
//   - entering UserSwitched because `GET /api/auth/me` finds another user
//     (UI-PAGE-ERR-038's second trigger): no request on the evaluation page
//     reads /api/auth/me while Ready; the slice-2 UI-NAV-BOOT and
//     IAM-CLIENT-006 tests cover that switch, and the page's reaction to the
//     state is the one asserted here;
//   - a clean Reassign dialog under UI-PAGE-ERR-028: the dialog cannot send
//     without a chosen owner and a typed reason, so every send is dirty; the
//     clean half is the Delete draft case in dialog-errors.test.jsx;
//   - the action panels and the Reopen and correction dialogs named by the
//     same specs (slices 6, 10 and 11, G174); every ID here is `[x]`.
//
// Times: fake timers at START_ISO (Thursday 2026-10-08 12:00 EDT); the open
// QA Lead Review attempt is due at 18:00 EDT. Vitest project 'ui' (jsdom).
// Test data only: every name, MRN and ID is fictional.

import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ACTION_LABELS, ROLE_LABELS } from '../../../src/ui/labels.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { advance, deferred, hang, reply, replyError, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import {
  closedRecord,
  closeEvaluationPage,
  DIRECTORY,
  EVAL_ID,
  GUARD_MESSAGE,
  mainRegion,
  MY_WORK_PATH,
  openEvaluationPage,
  pageHeader,
  PEOPLE,
  squash,
  submittedForReview,
} from '../../helpers/ui/evaluation-projections.js';
import { authMeFor, bootstrapWithDirectory } from '../../helpers/ui/work-item-fixtures.js';

vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const REASSIGN = ACTION_LABELS.reassignSlaOwner;
const SEND = 'Reassign';
const ACTION_PATH = `/api/evaluations/${EVAL_ID}/actions/reassignSlaOwner`;
const RECORD_PATH = `/api/evaluations/${EVAL_ID}`;
const RECORD_HASH = `#/evaluations/${EVAL_ID}`;
const PASSWORD = 'CorrectHorse2026!';
const EXPIRED_MESSAGE = 'Your session has expired. Sign in again to continue.';
const NO_LONGER = `${REASSIGN} is no longer available:`;
const CONFLICT_TITLE = `${EVAL_ID} changed while you were working`;
const FORCED_NAVIGATION = 'Your unsaved work cannot be sent from here';
const ACTION_TIMEOUT_MS = 30000;
const REASON = 'Covering the review while the pool is short this week.';
const NEW_OWNER = PEOPLE.qa_lead;

/** The user who takes the browser over from each reader (a different person and role). */
const OTHER_ROLE = Object.freeze({ qa_lead: 'program_director', administrator: 'qa_lead' });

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

const BLANK_REQUIRES = Object.freeze({
  reason: false,
  comment: false,
  instructions: false,
  breach: false,
  duplicateAcknowledgement: false,
  nextStageOwner: false,
  returnReasonCodes: false,
});

const REASSIGN_ENTRY = () => ({ action: 'reassignSlaOwner', requires: { ...BLANK_REQUIRES, reason: true }, minLength: null });

/** The submitted record with its pool-owned QA Lead Review open, as a reader with Reassign reads it. */
function poolOwnedReview({ version = 7, allowedActions = [REASSIGN_ENTRY()] } = {}) {
  return submittedForReview({ version, allowedActions });
}

/** The same record after another user closed it: no open attempt, nothing left to reassign. */
function closedElsewhere() {
  return closedRecord({ version: 8, allowedActions: [] });
}

function meta(rev = 43) {
  return { storeEpoch: STORE_EPOCH, storeRev: rev };
}

/** The 200 of a committed reassignment (the record re-served; its owner is not read by these tests). */
function reassigned() {
  return reply(200, { data: poolOwnedReview({ version: 8 }), effects: { created: [], changed: [] }, meta: { ...meta(), auditEventIds: [], idempotentReplay: false } });
}

function unauthenticated() {
  return replyError(401, 'UNAUTHENTICATED', EXPIRED_MESSAGE, { reason: 'expired' });
}

// ---------------------------------------------------------------------------
// Harness

/** Open the record as `role`; `responders` answer the reassignSlaOwner sends in order. */
async function openAs(role, responders) {
  page = await openEvaluationPage({ role, records: [poolOwnedReview()] });
  page.fake.on('POST', ACTION_PATH, ...[].concat(responders));
  page.fake.on('POST', '/api/auth/login', reply(200, page.authMe));
  user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  // Testing Library's async wrapper advances fake timers only through a `jest` global (as openScoringForm installs it).
  vi.stubGlobal('jest', { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) });
  return page;
}

/** Every reassignSlaOwner send so far. */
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

/** The Reassign stage owner dialog: the dialog holding the owner combobox or the no-longer-available text. */
function reassignDialog() {
  return (
    dialogs().find((d) => within(d).queryByRole('combobox', { hidden: true }) !== null) ??
    dialogs().find((d) => squash(d.textContent).includes(squash(NO_LONGER))) ??
    null
  );
}

function dialogOrFail() {
  const dialog = reassignDialog();
  expect(dialog, 'the Reassign stage owner dialog').not.toBeNull();
  return dialog;
}

function ownerBox(dialog = reassignDialog()) {
  return dialog ? within(dialog).queryByRole('combobox', { hidden: true }) : null;
}

function reasonBox(dialog = reassignDialog()) {
  return dialog ? within(dialog).queryByRole('textbox', { name: /Reason/i, hidden: true }) : null;
}

function dialogButton(dialog, name) {
  return within(dialog).queryByRole('button', { name, hidden: true });
}

function isDisabled(element) {
  return Boolean(element?.disabled) || element?.getAttribute('aria-disabled') === 'true';
}

/** Open the dialog from the header's More actions, choose the named QA Lead, type the reason and send once. */
async function chooseTypeAndSend() {
  await user.click(within(pageHeader()).getByRole('button', { name: /More actions/i }));
  await settle(10);
  await user.click(screen.getByRole('menuitem', { name: REASSIGN }));
  await settle(20);
  const dialog = dialogOrFail();

  await user.click(ownerBox(dialog));
  await settle(10);
  await user.click(screen.getByRole('option', { name: NEW_OWNER.name }));
  await settle(10);
  await user.type(reasonBox(dialog), REASON);
  await user.click(dialogButton(dialog, new RegExp(`^${SEND}$`)));
  await settle(40);
  expect(sends(), 'one Reassign send').toHaveLength(1);
  return dialog;
}

/** IAM's re-authentication dialog, or null. */
function reauthDialog() {
  return dialogWith('Sign in again');
}

/** Sign in again from the re-authentication dialog. */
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

/** An enabled button anywhere on screen that could send the reassignment, or null. */
function enabledSend() {
  return (
    screen.queryAllByRole('button', { name: new RegExp(`^(${SEND}|Send again|Retry)$`), hidden: true }).find((b) => !isDisabled(b)) ?? null
  );
}

function bodyHas(text) {
  return squash(document.body.textContent).includes(squash(text));
}

const READERS = [
  ['the QA Lead', 'qa_lead'],
  ['the Administrator', 'administrator'],
];

// ---------------------------------------------------------------------------
// 403 FORBIDDEN and 404 NOT_FOUND

describe.each(READERS)('a Reassign send answered 403 FORBIDDEN or 404 NOT_FOUND, read by %s', (_who, role) => {
  const cases = [
    ['FORBIDDEN', 403, 'You do not have access to this evaluation.'],
    ['NOT_FOUND', 404, 'Evaluation not found.'],
  ];

  /** The record is gone for the reader by the time the send is answered. */
  function lostAccess(status, code, message) {
    return () => {
      page.server.records.delete(EVAL_ID);
      return replyError(status, code, message);
    };
  }

  // @spec UI-PAGE-ERR-028
  it.each(cases)('on %s keeps the user on the page, replaces the record column with the record guard and keeps the dirty dialog mounted', async (code, status, message) => {
    await openAs(role, [lostAccess(status, code, message)]);
    await chooseTypeAndSend();

    expect(window.location.hash, 'no navigation away from the page').toBe(RECORD_HASH);
    expect(squash(mainRegion().textContent)).toContain(squash(GUARD_MESSAGE));
    expect(document.getElementById('summary'), 'the record column is replaced').toBeNull();
    expect(reassignDialog(), 'the dirty dialog stays mounted').not.toBeNull();
    expect(bodyHas(NO_LONGER), 'the mounted dialog is in its preserved-text state').toBe(true);
    expect(bodyHas(FORCED_NAVIGATION), 'no forced navigation').toBe(false);
    expect(sends()).toHaveLength(1);
  });

  // @spec UI-PAGE-ERR-029
  it.each(cases)('on %s puts the dirty dialog in its preserved-text state with the typed reason and nothing left to send', async (code, status, message) => {
    await openAs(role, [lostAccess(status, code, message)]);
    await chooseTypeAndSend();

    expect(bodyHas(`${NO_LONGER} ${message}`)).toBe(true);
    expect(preservedBlockWith(REASON), 'the typed reason in a PreservedText block').not.toBeNull();
    expect(enabledSend(), 'no enabled send in the preserved-text state').toBeNull();

    await act(async () => {
      await advance(ACTION_TIMEOUT_MS);
    });
    expect(sends(), 'nothing resent').toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// 401 UNAUTHENTICATED

describe.each(READERS)('a Reassign send answered 401 UNAUTHENTICATED, read by %s', (_who, role) => {
  // @spec UI-PAGE-ERR-030
  it('marks the intent failed and never replays it, before or after the same user signs in again', async () => {
    await openAs(role, [unauthenticated(), reassigned()]);
    await chooseTypeAndSend();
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
    expect(dialogButton(dialogOrFail(), /^Send again$/), 'the failed intent is offered as "Send again"').not.toBeNull();
  });

  // @spec UI-PAGE-ERR-031
  it('keeps the dialog dirty with its chosen owner and typed reason through the expired session and the re-authentication', async () => {
    await openAs(role, [unauthenticated()]);
    await chooseTypeAndSend();

    expect(reasonBox()).toHaveValue(REASON);
    expect(ownerBox().textContent).toContain(NEW_OWNER.name);
    await signInAgain();
    expect(reasonBox()).toHaveValue(REASON);
    expect(ownerBox().textContent).toContain(NEW_OWNER.name);

    // Still a dirty registered form: leaving the page asks first.
    await page.navigateTo('#/work');
    expect(dialogWith('Leave without saving?'), 'the unsaved-changes guard').not.toBeNull();
  });

  // @spec UI-PAGE-ERR-032
  it('enables "Send again" only after the record re-read after re-authentication still allows Reassign', async () => {
    await openAs(role, [unauthenticated(), reassigned()]);
    await chooseTypeAndSend();
    const reread = deferred();
    page.server.queues.set(EVAL_ID, [reread]);

    await signInAgain();
    const login = page.fake.requests.findIndex((r) => r.method === 'POST' && r.path === '/api/auth/login');
    const readAfter = page.fake.requests.findIndex((r, i) => i > login && r.method === 'GET' && r.path === RECORD_PATH);
    expect(readAfter, 'the record is read again after the sign-in').toBeGreaterThan(login);
    const pending = dialogButton(dialogOrFail(), /^Send again$/);
    expect(pending === null || isDisabled(pending), '"Send again" is not enabled while the re-read is pending').toBe(true);

    await act(async () => {
      reread.release(reply(200, { data: poolOwnedReview(), meta: meta() }));
    });
    await settle(60);

    const again = dialogButton(dialogOrFail(), /^Send again$/);
    expect(again).not.toBeNull();
    expect(isDisabled(again)).toBe(false);
  });

  // @spec UI-PAGE-ERR-033
  it('reuses the failed intent\'s Idempotency-Key when "Send again" goes with unchanged inputs and base version', async () => {
    await openAs(role, [unauthenticated(), reassigned()]);
    await chooseTypeAndSend();
    await signInAgain();

    fireEvent.click(dialogButton(dialogOrFail(), /^Send again$/));
    await settle(60);

    const [first, second] = sends();
    expect(second, 'the second send').toBeDefined();
    expect(keyOf(first)).toMatch(/^[0-9a-f-]{36}$/i);
    expect(keyOf(second)).toBe(keyOf(first));
    expect(second.body).toEqual(first.body);
    expect(second.body).toEqual({
      baseVersion: 7,
      attemptId: poolOwnedReview().activeAttempt.attemptId,
      newOwner: { ownerKind: 'user', ownerUserId: NEW_OWNER.id },
      reason: REASON,
    });
  });

  // @spec UI-PAGE-ERR-034
  it('goes through the STALE_VERSION conflict flow when the re-read record has another version, without resending on the old base', async () => {
    await openAs(role, [unauthenticated(), hang()]);
    await chooseTypeAndSend();
    page.server.records.set(EVAL_ID, poolOwnedReview({ version: 8 }));

    await signInAgain();
    if (!dialogWith(CONFLICT_TITLE)) {
      // The flow may also start when the user sends again; either way it must not send on version 7.
      const again = dialogButton(dialogOrFail(), /^Send again$/);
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
  it('enters the preserved-text state when the re-read record no longer allows Reassign', async () => {
    await openAs(role, [unauthenticated(), reassigned()]);
    await chooseTypeAndSend();
    page.server.records.set(EVAL_ID, closedElsewhere());

    await signInAgain();

    expect(bodyHas(NO_LONGER)).toBe(true);
    expect(preservedBlockWith(REASON), 'the typed reason in a PreservedText block').not.toBeNull();
    expect(enabledSend(), 'nothing left to send').toBeNull();
    expect(sends()).toHaveLength(1);
  });

  // @spec UI-PAGE-ERR-035
  it('enters the preserved-text state when the re-read finds the record no longer visible', async () => {
    await openAs(role, [unauthenticated(), reassigned()]);
    await chooseTypeAndSend();
    page.server.records.delete(EVAL_ID);

    await signInAgain();

    expect(window.location.hash, 'the user stays on the page while the dialog is dirty').toBe(RECORD_HASH);
    expect(squash(mainRegion().textContent)).toContain(squash(GUARD_MESSAGE));
    expect(bodyHas(NO_LONGER)).toBe(true);
    expect(preservedBlockWith(REASON), 'the typed reason kept in a PreservedText block').not.toBeNull();
    expect(enabledSend(), 'nothing left to send').toBeNull();
    expect(sends()).toHaveLength(1);
  });

  // @spec UI-PAGE-ERR-036
  it('discards the chosen owner and typed reason, unshown, when a different user signs in', async () => {
    await openAs(role, [unauthenticated(), reassigned()]);
    await chooseTypeAndSend();
    const other = authMeFor(OTHER_ROLE[role]);
    page.fake.on('POST', '/api/auth/login', reply(200, other));
    page.fake.on('GET', '/api/auth/me', reply(200, other));
    page.fake.on('GET', '/api/bootstrap', reply(200, bootstrapWithDirectory(other, DIRECTORY)));
    page.fake.on('POST', MY_WORK_PATH, reply(200, { data: { items: [] }, meta: { ...meta(), nextChangeAtIso: null } }));
    page.fake.on(
      'POST',
      '/api/notifications/queries/summary',
      reply(200, { data: { recipientUserId: other.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta: meta() }),
    );

    await signInAgain();
    await settle(60);

    expect(bodyHas(REASON), 'the reason is shown nowhere').toBe(false);
    expect(screen.queryAllByDisplayValue(REASON)).toHaveLength(0);
    expect(preservedBlocks()).toHaveLength(0);
    const box = ownerBox();
    expect(box === null || !box.textContent.includes(NEW_OWNER.name), 'the chosen owner is not kept').toBe(true);
    expect(sends()).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// 409 SESSION_USER_CHANGED and UserSwitched

describe.each(READERS)('a Reassign send answered 409 SESSION_USER_CHANGED, read by %s', (_who, role) => {
  const switchedTo = () => PEOPLE[OTHER_ROLE[role]];

  function sessionUserChanged() {
    const other = switchedTo();
    return replyError(409, 'SESSION_USER_CHANGED', 'This browser is now signed in as someone else.', {
      sessionUser: { id: other.id, name: other.name, role: other.role },
    });
  }

  // @spec UI-PAGE-ERR-037
  it('moves the shell to UserSwitched with the browser-switched banner', async () => {
    await openAs(role, [sessionUserChanged(), reassigned()]);
    await chooseTypeAndSend();

    const { name, role: otherRole } = switchedTo();
    expect(bodyHas(`This browser is now signed in as ${name} (${ROLE_LABELS[otherRole]}). Reload to continue as ${name}.`)).toBe(true);
  });

  // @spec UI-PAGE-ERR-038
  it('disables the dialog and sends nothing further from it', async () => {
    await openAs(role, [sessionUserChanged(), reassigned()]);
    await chooseTypeAndSend();
    const requestsBefore = page.fake.requests.length;

    // Under UserSwitched the shell may render no routed page (IAM-CLIENT-006): then the dialog is gone with the
    // page; otherwise every control that could send must be disabled.
    const send = screen.queryAllByRole('button', { name: new RegExp(`^(${SEND}|Send again|Retry)$`), hidden: true })[0] ?? null;
    expect(send === null || isDisabled(send)).toBe(true);
    const field = reasonBox();
    expect(field === null || field.disabled || field.readOnly).toBe(true);
    const owner = ownerBox();
    expect(owner === null || isDisabled(owner)).toBe(true);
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
});
