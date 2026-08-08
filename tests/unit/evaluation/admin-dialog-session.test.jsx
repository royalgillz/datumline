// App-level tests for the session and retryable failures of the Reopen
// dialog, the More actions dialog every slice-10 failure path is shown on
// (build slice 10, sub-slice 10b, area B10), through useActionDialog. Covered
// here: 401 UNAUTHENTICATED (the intent failed and never replayed, the inputs
// kept, "Send again" after the same user signs in again reusing the failed
// intent's key, the conflict flow when the re-read version moved, the
// preserved-text state when the re-read no longer allows Reopen, the input
// discarded when a different user signs in); 409 SESSION_USER_CHANGED (the
// UserSwitched banner, the dialog disabled, the typed text never offered);
// the retryable failures (inputs kept, Retry with the same key, 503
// STORE_UNAVAILABLE moving the shell to StoreUnavailable); 409
// IDEMPOTENCY_CONFLICT ("This change was already sent with different
// details." and "Send as a new change" with a new key); and the request ID
// of a failed response offered for copy.
//
// Staged under tests/_pending/slice10/unit/evaluation/; the 10b pre-flight
// moves it to tests/unit/evaluation/ by removing the `_pending/slice10/`
// segment, so the imports below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Results,
// Errors, and Conflicts: the 401, SESSION_USER_CHANGED, retryable,
// STORE_UNAVAILABLE, IDEMPOTENCY_CONFLICT and 500 rows), the
// shell-and-navigation design (SessionExpired, UserSwitched, StoreUnavailable)
// and decision G244 in docs/research/slice10/decisions-10.md. The pattern is
// tests/unit/evaluation/review-panel-session.test.jsx.
//
// Markers: every UI-PAGE ERR ID cited is the slice-10 dialogs' half of a spec
// owned by an earlier plan; it closes at the 10b marker pass (G220). The
// reload half of UI-PAGE-ERR-046 calls window.location.reload, which jsdom
// does not implement (DATA-LIVE-028 covers it).
//
// Vitest project 'ui' (jsdom), fake timers at START_ISO. Test data only:
// every name and ID is fictional.

import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { APP_VERSION } from '../../../src/ui/brand.js';
import { ROLE_LABELS } from '../../../src/ui/labels.js';
import { advance, hang, reply, replyError, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import {
  adminEntries,
  afterReopen,
  bodyHas,
  chooseDestination,
  closeAdminPage,
  closedForAdmin,
  commitRecord,
  COPY,
  DIRECTORY,
  EVAL_ID,
  isDisabled,
  openAdminPage,
  openReopenDialog,
  PEOPLE,
  preservedBlocks,
  preservedBlockWith,
  REOPEN_REASON,
  typeReason,
} from '../../helpers/ui/admin-dialog-projections.js';
import { authMeFor, bootstrapWithDirectory } from '../../helpers/ui/work-item-fixtures.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';

vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const PASSWORD = 'CorrectHorse2026!';
const EXPIRED_MESSAGE = 'Your session has expired. Sign in again to continue.';
const CONFLICT_TITLE = `${EVAL_ID} changed while you were working`;
const ALREADY_SENT = 'This change was already sent with different details.';
const STORE_DOWN_TITLE = "Groundline's data store is unavailable";
const NO_LONGER = 'Reopen is no longer available:';
const ACTION_TIMEOUT_MS = 30000;
const confirmName = COPY.reopenButton(EVAL_ID);

let page;

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeAdminPage();
  page = undefined;
});

const meta = () => ({ storeEpoch: STORE_EPOCH, storeRev: 43 });
const unauthenticated = () => replyError(401, 'UNAUTHENTICATED', EXPIRED_MESSAGE, { reason: 'expired' });

/** Open a closed record as the Administrator; `responders` answer the adminReopen sends in order. */
async function openWith(responders, record = closedForAdmin()) {
  page = await openAdminPage({ records: [record], actions: { adminReopen: [].concat(responders) } });
  return page;
}

/** The Reopen dialog, found by its destination radio (its confirm button is renamed after some failures). */
function reopenDialog() {
  const all = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].filter((d) => within(d).queryByRole('radio', { name: 'QA Lead Review', hidden: true }));
  return all.at(-1) ?? null;
}

function dialogButton(name) {
  const dialog = reopenDialog();
  return dialog ? within(dialog).queryByRole('button', { name, hidden: true }) : null;
}

function reasonValue() {
  const dialog = reopenDialog();
  return dialog ? within(dialog).queryByRole('textbox', { name: /reason/i, hidden: true })?.value ?? null : null;
}

async function typeAndSend() {
  const dialog = await openReopenDialog(page.user);
  await chooseDestination(page.user, dialog, 'qa_lead_review');
  await typeReason(page.user, dialog);
  await page.user.click(within(dialog).getByRole('button', { name: confirmName }));
  await settle(40);
}

const sends = () => page.sends('adminReopen');
const keyOf = (request) => request.headers?.['idempotency-key'] ?? null;

function textDialog(text) {
  const hits = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].filter((d) => (d.textContent ?? '').includes(text));
  return hits.find((d) => !hits.some((o) => o !== d && d.contains(o))) ?? null;
}

async function signInAgain() {
  const dialog = textDialog('Sign in again');
  expect(dialog, 'the "Sign in again" dialog').not.toBeNull();
  fireEvent.change(within(dialog).getByLabelText('Password'), { target: { value: PASSWORD } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Sign in' }));
  await settle(60);
}

function notSavedStatus() {
  return screen.queryAllByRole('button', { name: /Not saved/, hidden: true })[0] ?? null;
}

/** The Retry the page offers for the failed intent: the dialog's own, or the save-status popover's. */
async function activateRetry() {
  const own = dialogButton(/^Retry\b/);
  if (own) {
    fireEvent.click(own);
  } else {
    fireEvent.click(notSavedStatus());
    await settle(20);
    const retry = screen.queryAllByRole('button', { name: /^Retry\b/, hidden: true }).find((b) => !reopenDialog()?.contains(b));
    expect(retry, 'Retry in the save-status popover').toBeDefined();
    fireEvent.click(retry);
  }
  await settle(40);
}

describe('401 UNAUTHENTICATED', () => {
  // @spec UI-PAGE-ERR-030, UI-PAGE-ERR-031
  it('marks the intent failed, never replays it, and keeps the dialog dirty with its inputs through the re-authentication', async () => {
    await openWith([unauthenticated(), commitRecord(afterReopen(closedForAdmin()))]);
    await typeAndSend();
    expect(sends()).toHaveLength(1);
    await act(async () => {
      await advance(2 * ACTION_TIMEOUT_MS);
    });
    expect(sends(), 'nothing resent while the session is expired').toHaveLength(1);
    await signInAgain();
    await act(async () => {
      await advance(2 * ACTION_TIMEOUT_MS);
    });
    expect(sends(), 'nothing resent after the sign-in until the user sends again').toHaveLength(1);
    expect(reasonValue()).toBe(REOPEN_REASON);
    expect(within(reopenDialog()).getByRole('radio', { name: 'QA Lead Review', hidden: true })).toBeChecked();
  });

  // @spec UI-PAGE-ERR-032, UI-PAGE-ERR-033
  it('enables "Send again" after the re-read still allows Reopen, and reuses the failed intent\'s key with the same body', async () => {
    await openWith([unauthenticated(), commitRecord(afterReopen(closedForAdmin()))]);
    await typeAndSend();
    await signInAgain();
    const login = page.fake.requests.findIndex((r) => r.method === 'POST' && r.path === '/api/auth/login');
    const reread = page.fake.requests.findIndex((r, i) => i > login && r.method === 'GET' && r.path === `/api/evaluations/${EVAL_ID}`);
    expect(reread, 'the record is read again after the sign-in').toBeGreaterThan(login);
    const again = dialogButton(/^Send again$/);
    expect(again).not.toBeNull();
    expect(isDisabled(again)).toBe(false);
    fireEvent.click(again);
    await settle(60);
    const [first, second] = sends();
    expect(keyOf(second)).toBe(keyOf(first));
    expect(second.body).toEqual(first.body);
  });

  // @spec UI-PAGE-ERR-034
  it('goes through the STALE_VERSION conflict flow when the re-read version moved, without resending on the old base', async () => {
    await openWith([unauthenticated(), hang()]);
    await typeAndSend();
    page.server.records.set(EVAL_ID, closedForAdmin({ version: 8, updatedByUserId: PEOPLE.qa_lead.id }));
    await signInAgain();
    if (!textDialog(CONFLICT_TITLE)) {
      const again = dialogButton(/^Send again$/);
      if (again && !isDisabled(again)) fireEvent.click(again);
      await settle(40);
    }
    expect(textDialog(CONFLICT_TITLE)).not.toBeNull();
    expect(sends().filter((r) => r.body?.baseVersion === 7), 'no second send on the old base').toHaveLength(1);
  });

  // @spec UI-PAGE-ERR-035
  it('enters the preserved-text state when the re-read no longer allows Reopen', async () => {
    await openWith([unauthenticated()]);
    await typeAndSend();
    page.server.records.set(EVAL_ID, closedForAdmin({ version: 8, allowedActions: adminEntries({ reopen: false }) }));
    await signInAgain();
    expect(bodyHas(NO_LONGER)).toBe(true);
    expect(preservedBlockWith(REOPEN_REASON)).not.toBeNull();
    expect(sends()).toHaveLength(1);
  });

  // @spec UI-PAGE-ERR-036
  it('discards the typed reason, unshown, when a different user signs in', async () => {
    await openWith([unauthenticated()]);
    await typeAndSend();
    const other = authMeFor('program_director');
    page.fake.on('POST', '/api/auth/login', reply(200, other));
    page.fake.on('GET', '/api/auth/me', reply(200, other));
    page.fake.on('GET', '/api/bootstrap', reply(200, bootstrapWithDirectory(other, DIRECTORY)));
    page.fake.on(
      'POST',
      '/api/notifications/queries/summary',
      reply(200, { data: { recipientUserId: other.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta: meta() }),
    );
    await signInAgain();
    await settle(60);
    expect(bodyHas(REOPEN_REASON)).toBe(false);
    expect(screen.queryAllByDisplayValue(REOPEN_REASON)).toHaveLength(0);
    expect(preservedBlocks()).toHaveLength(0);
    expect(sends()).toHaveLength(1);
  });
});

describe('409 SESSION_USER_CHANGED', () => {
  const director = PEOPLE.program_director;
  const switched = () => replyError(409, 'SESSION_USER_CHANGED', 'This browser is now signed in as someone else.', { sessionUser: { id: director.id, name: director.name, role: director.role } });

  // @spec UI-PAGE-ERR-037
  it('moves the shell to UserSwitched with the browser-switched banner', async () => {
    await openWith([switched()]);
    await typeAndSend();
    expect(bodyHas(`This browser is now signed in as ${director.name} (${ROLE_LABELS.program_director}). Reload to continue as ${director.name}.`)).toBe(true);
  });

  // @spec UI-PAGE-ERR-038, UI-PAGE-ERR-046
  it('disables the dialog, sends nothing further and never offers the typed reason for copy', async () => {
    await openWith([switched()]);
    await typeAndSend();
    const before = page.fake.requests.length;
    const send = dialogButton(new RegExp(`^(${confirmName}|Send again|Retry)$`));
    expect(send === null || isDisabled(send), 'no enabled send control').toBe(true);
    if (send) fireEvent.click(send);
    await act(async () => {
      await advance(ACTION_TIMEOUT_MS);
    });
    expect(sends()).toHaveLength(1);
    expect(page.fake.requests.slice(before).filter((r) => r.method === 'POST' && r.path.startsWith('/api/evaluations/'))).toHaveLength(0);

    await page.replaceRecord(closedForAdmin({ version: 8, allowedActions: adminEntries({ reopen: false }) }));
    expect(preservedBlocks()).toHaveLength(0);
    expect(screen.queryAllByRole('button', { name: /Copy text/i, hidden: true })).toHaveLength(0);
  });
});

describe('retryable failures', () => {
  // @spec UI-PAGE-ERR-042
  it.each([
    ['503 STORE_BUSY', () => replyError(503, 'STORE_BUSY', 'The data store is busy. Try again in a moment.')],
    ['409 REQUEST_IN_PROGRESS', () => replyError(409, 'REQUEST_IN_PROGRESS', 'This change is still being processed. Try again in a moment.')],
  ])('after %s keeps every input and resends nothing by itself', async (_label, failure) => {
    await openWith([failure()]);
    await typeAndSend();
    expect(reasonValue()).toBe(REOPEN_REASON);
    expect(within(reopenDialog()).getByRole('radio', { name: 'QA Lead Review', hidden: true })).toBeChecked();
    await act(async () => {
      await advance(ACTION_TIMEOUT_MS);
    });
    expect(sends()).toHaveLength(1);
  });

  // @spec UI-PAGE-ERR-040
  it('resends with the same key and body when the user activates Retry', async () => {
    await openWith([replyError(503, 'STORE_BUSY', 'The data store is busy. Try again in a moment.'), commitRecord(afterReopen(closedForAdmin()))]);
    await typeAndSend();
    await activateRetry();
    const [first, second] = sends();
    expect(second).toBeDefined();
    expect(keyOf(second)).toBe(keyOf(first));
    expect(second.body).toEqual(first.body);
  });

  // @spec UI-PAGE-ERR-041, UI-PAGE-ERR-042
  it('moves the shell to StoreUnavailable on 503 STORE_UNAVAILABLE and brings the dialog back with its reason', async () => {
    await openWith([replyError(503, 'STORE_UNAVAILABLE', 'The data store is unavailable.')]);
    await typeAndSend();
    expect(bodyHas(STORE_DOWN_TITLE)).toBe(true);
    page.fake.on('GET', '/api/health', reply(200, { status: 'ok', appVersion: APP_VERSION, reason: null }));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await settle(80);
    expect(bodyHas(STORE_DOWN_TITLE)).toBe(false);
    expect(reasonValue()).toBe(REOPEN_REASON);
    expect(sends()).toHaveLength(1);
  });
});

describe('409 IDEMPOTENCY_CONFLICT', () => {
  const conflict = () => replyError(409, 'IDEMPOTENCY_CONFLICT', 'This Idempotency-Key was used with a different request.');

  // @spec UI-PAGE-ERR-043
  it('shows "This change was already sent with different details." and keeps the inputs', async () => {
    await openWith([conflict()]);
    await typeAndSend();
    expect(reopenDialog().textContent).toContain(ALREADY_SENT);
    expect(reasonValue()).toBe(REOPEN_REASON);
  });

  // @spec UI-PAGE-ERR-044
  it('sends a new intent with a new key on "Send as a new change"', async () => {
    await openWith([conflict(), commitRecord(afterReopen(closedForAdmin()))]);
    await typeAndSend();
    fireEvent.click(dialogButton(/^Send as a new change$/));
    await settle(40);
    const [first, second] = sends();
    expect(keyOf(second)).not.toBe(keyOf(first));
    expect(second.body).toEqual(first.body);
  });
});

describe('the request ID of a failure', () => {
  // @spec UI-PAGE-ERR-047
  it('offers the failed response\'s details.requestId for copy in the dialog', async () => {
    await openWith([replyError(500, 'INTERNAL_ERROR', 'Groundline hit an unexpected error. Try again.', { requestId: 'req-reopen-500' })]);
    await typeAndSend();
    const dialog = reopenDialog();
    expect(dialog.textContent).toContain('req-reopen-500');
    expect(within(dialog).getByRole('button', { name: /Copy request ID/i, hidden: true })).toBeTruthy();
    expect(reasonValue()).toBe(REOPEN_REASON);
  });
});
