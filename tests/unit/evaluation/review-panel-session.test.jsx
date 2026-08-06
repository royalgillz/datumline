// App-level tests for session and store failures of an action sent from the
// review decision panel on the evaluation page (build slice 5, sub-slice 5b,
// area A5): `401 UNAUTHENTICATED` (the intent failed and not replayed, the
// panel kept dirty, re-authentication as the same user re-reading the record
// before "Send again", the key reused, a moved version through the
// STALE_VERSION flow, a lost action through the preserved-text state, a
// different user discarding the input), `409 SESSION_USER_CHANGED` and the
// `UserSwitched` shell state, the retryable failures (save status Failed with
// Retry under the same key, `STORE_UNAVAILABLE` moving the shell to
// `StoreUnavailable`, inputs kept), `409 IDEMPOTENCY_CONFLICT` with "Send as
// a new change", the `500` codes, and the failed response's request ID
// offered for copy in the panel.
//
// These are the panel halves of the rules the slice-4 More actions dialog
// tests (tests/unit/evaluation/session-failures.test.jsx and
// dialog-errors.test.jsx) cover for the dialogs; this file follows their
// harness and DOM contract.
//
// Staged under tests/_pending/unit/evaluation/; the 5b pre-flight moves it
// unchanged to tests/unit/evaluation/, so the imports below are relative to
// that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md
// (Results, Errors, and Conflicts: the 401, SESSION_USER_CHANGED, retryable,
// IDEMPOTENCY_CONFLICT and 500 rows, and `details.requestId` offered for copy
// in the panel that sent a failed action; When an action disappears while the
// user is typing), the shell-and-navigation design (`StoreUnavailable`,
// `UserSwitched`, Save Status `failed` row) and the identity-access design
// (Client behavior: re-authentication, a different user discards the input),
// with decisions G100 and G121 of docs/research/slice5/decisions-5.md and
// G58, G59, G60 and G86 of docs/research/slice4/decisions-4.md.
//
// Surface: the review decision panel (src/evaluation/panels/ReviewPanel.jsx
// through the shared src/evaluation/ActionPanel.jsx, G100) that the page
// renders in `review` mode for the QA Lead on a submitted High-severity
// record. The QA Lead chooses "Close, not escalated" and types the Comment
// (required with at least 10 characters because the effective severity is
// High), so the panel is a dirty registered form.
//
// DOM contract (shared with the sibling 5b tests):
//   - the panel is the `data-shortcut-region` root holding the h2 "Review
//     decision"; action cards are radios named from ACTION_LABELS; the
//     Close, not escalated comment is a Textarea labelled "Comment"; the
//     primary button is named by the chosen action's label;
//   - after a 401 the primary button reads "Send again"; after a
//     409 IDEMPOTENCY_CONFLICT the panel offers "Send as a new change";
//   - the preserved-text state reads "Close, not escalated is no longer
//     available: {reason}." with UI-DS PreservedText ("Copy text",
//     "Dismiss");
//   - the re-authentication dialog is IAM's "Sign in again" with the field
//     "Password" and the button "Sign in";
//   - the save status is the top-bar button whose name holds "Not saved";
//     Retry is offered in the panel or in that button's popover (G60);
//   - the conflict dialog is titled "{ID} changed while you were working"
//     with Review latest and Discard my input;
//   - the request ID copy button is "Copy request ID".
// While the re-authentication dialog is open the panel is behind a modal, so
// queries inside it pass `hidden: true`.
//
// Not covered here, with the reason:
//   - entering UserSwitched because `GET /api/auth/me` finds another user
//     (UI-PAGE-ERR-038's second trigger): no request on the evaluation page
//     reads /api/auth/me while Ready; the boot's switch on that read is the
//     slice-2 UI-NAV-BOOT and IAM-CLIENT-006 tests;
//   - the reload half of UI-PAGE-ERR-046: it calls window.location.reload,
//     which jsdom does not implement; DATA-LIVE-028 covers it;
//   - the coaching and verification panels named by the same specs ship in
//     slice 6.
//
// Times: fake timers at START_ISO (Thursday 2026-10-08 12:00 EDT); the open
// QA Lead Review attempt is due at 18:00 EDT, so no breach fields appear.
// Vitest project 'ui' (jsdom). Test data only: every name, MRN and ID is
// fictional.

import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { SHORTCUT_REGION_ATTR } from '../../../src/shell/shortcuts.js';
import { APP_VERSION } from '../../../src/ui/brand.js';
import { ACTION_LABELS, ROLE_LABELS } from '../../../src/ui/labels.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { advance, deferred, hang, networkError, reply, replyError, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import {
  activeAttemptOf,
  closedRecord,
  closeEvaluationPage,
  DIRECTORY,
  EVAL_ID,
  MY_WORK_PATH,
  openEvaluationPage,
  PEOPLE,
  squash,
  storedAttempt,
  stubClipboard,
  submittedForReview,
  TEXT,
} from '../../helpers/ui/evaluation-projections.js';
import { authMeFor, bootstrapWithDirectory } from '../../helpers/ui/work-item-fixtures.js';

vi.setConfig({ testTimeout: 30000 });

// Every fake API of this file also answers the program SLA configuration read the review panel's effect summary
// makes (G121). Unscripted, that read hangs, and DATA's revalidation after a re-authentication waits on every open
// query (shell-and-navigation design, SessionExpired), so the panel would never see Ready again.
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
      return fake;
    },
  };
});

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const CLOSE = ACTION_LABELS.closeNotEscalated;
const ACTION_PATH = `/api/evaluations/${EVAL_ID}/actions/closeNotEscalated`;
const RECORD_PATH = `/api/evaluations/${EVAL_ID}`;
const PASSWORD = 'CorrectHorse2026!';
const EXPIRED_MESSAGE = 'Your session has expired. Sign in again to continue.';
const NO_LONGER = `${CLOSE} is no longer available:`;
const CONFLICT_TITLE = `${EVAL_ID} changed while you were working`;
const ALREADY_SENT = 'This change was already sent with different details.';
const STORE_DOWN_TITLE = "Groundline's data store is unavailable";
const ACTION_TIMEOUT_MS = 30000;
const COMMENT = TEXT.notEscalatedComment;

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

/** One `allowedActions` entry in the server's shape. */
function entry(action, requires = {}, minLength = null) {
  return { action, requires: { ...BLANK_REQUIRES, ...requires }, minLength };
}

/** The QA Lead's entries on a submitted High-severity record (EVAL's rules). */
const REVIEW_ENTRIES = () => [
  entry('closeNotEscalated', { comment: true }, 10),
  entry('returnForRework', { reason: true, returnReasonCodes: true }),
  entry('assignToOperations', { instructions: true }),
];

/** A submitted record awaiting QA Lead review at `version`, its open review attempt High. */
function reviewRecord({ version = 7, allowedActions = REVIEW_ENTRIES() } = {}) {
  const review = { ...storedAttempt({ n: 2, stageType: 'qa_lead_review', owner: null }), effectiveSeveritySnapshot: 'high' };
  return submittedForReview({
    version,
    slaAttempts: [
      storedAttempt({
        n: 1,
        stageType: 'qas_submission',
        owner: PEOPLE.qas,
        startedAtIso: '2026-10-02T13:00:00.000Z',
        dueSoonAtIso: '2026-10-02T17:30:00.000Z',
        deadlineIso: '2026-10-02T22:00:00.000Z',
        followUpAtIso: '2026-10-02T23:00:00.000Z',
        closedAtIso: '2026-10-02T17:00:00.000Z',
      }),
      review,
    ],
    activeAttempt: activeAttemptOf(review),
    allowedActions,
    returnReasonOptions: [
      { code: 'rating_too_high', label: 'Rating too high' },
      { code: 'evidence_missing', label: 'Evidence missing' },
    ],
  });
}

/** The same record after another QA Lead closed it: nothing left for this reader. */
function closedElsewhere() {
  return closedRecord({ version: 8, allowedActions: [] });
}

function meta(rev = 43) {
  return { storeEpoch: STORE_EPOCH, storeRev: rev };
}

/** The 200 of a committed Close, not escalated. */
function closed() {
  return reply(200, { data: closedRecord({ version: 8 }), meta: meta() });
}

function unauthenticated() {
  return replyError(401, 'UNAUTHENTICATED', EXPIRED_MESSAGE, { reason: 'expired' });
}

// ---------------------------------------------------------------------------
// Harness

/** Open the record as the QA Lead; `responders` answer the closeNotEscalated sends in order. */
async function openAsLead(responders, { record = reviewRecord() } = {}) {
  page = await openEvaluationPage({ role: 'qa_lead', records: [record] });
  page.fake.on('POST', ACTION_PATH, ...[].concat(responders));
  page.fake.on('POST', '/api/auth/login', reply(200, page.authMe));
  user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  // Testing Library's async wrapper advances fake timers only through a `jest` global.
  vi.stubGlobal('jest', { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) });
  return page;
}

/** Every closeNotEscalated send so far. */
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

/** The review decision panel: the `data-shortcut-region` root holding the h2 "Review decision", or null. */
function reviewPanel() {
  const heading = [...document.querySelectorAll('h2')].find((h) => squash(h.textContent) === squash('Review decision'));
  return heading?.closest(`[${SHORTCUT_REGION_ATTR}]`) ?? null;
}

function panelOrFail() {
  const panel = reviewPanel();
  expect(panel, 'the review decision panel').not.toBeNull();
  return panel;
}

function commentField(panel = reviewPanel()) {
  return panel ? within(panel).queryByLabelText(/^Comment/i) : null;
}

function panelButton(panel, name) {
  return within(panel).queryByRole('button', { name, hidden: true });
}

function isDisabled(element) {
  return Boolean(element?.disabled) || element?.getAttribute('aria-disabled') === 'true';
}

/** Choose Close, not escalated, type the comment and send once. */
async function typeAndSend() {
  const panel = panelOrFail();
  await user.click(within(panel).getByRole('radio', { name: CLOSE }));
  await settle(20);
  await user.type(commentField(panel), COMMENT);
  await user.click(panelButton(panel, new RegExp(`^${CLOSE}$`)));
  await settle(40);
  return panel;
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

/** The PreservedText blocks on screen (each "Copy text" button's block, which also holds "Dismiss"). */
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

/** The Retry the page offers for the failed intent: the panel's own, or the save-status popover's (G60). */
async function activateRetry() {
  const own = panelButton(reviewPanel(), /^Retry\b/);
  if (own) {
    fireEvent.click(own);
  } else {
    const status = notSavedStatus();
    expect(status, 'the "Not saved" save status').not.toBeNull();
    fireEvent.click(status);
    await settle(20);
    const retry = screen
      .queryAllByRole('button', { name: /^Retry\b/, hidden: true })
      .find((b) => !reviewPanel()?.contains(b));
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

describe('a review panel send answered 401 UNAUTHENTICATED', () => {
  // @spec UI-PAGE-ERR-030
  it('marks the intent failed and never replays it, before or after the same user signs in again', async () => {
    await openAsLead([unauthenticated(), closed()]);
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
    expect(panelButton(panelOrFail(), /^Send again$/), 'the failed intent is offered as "Send again"').not.toBeNull();
  });

  // @spec UI-PAGE-ERR-031
  it('keeps the panel dirty with its typed comment through the expired session and the re-authentication', async () => {
    await openAsLead([unauthenticated()]);
    await typeAndSend();

    expect(commentField()).toHaveValue(COMMENT);
    await signInAgain();
    expect(commentField()).toHaveValue(COMMENT);
    expect(within(panelOrFail()).getByRole('radio', { name: CLOSE, hidden: true })).toBeChecked();

    // Still a dirty registered form: leaving the page asks first.
    await page.navigateTo('#/work');
    expect(dialogWith('Leave without saving?'), 'the unsaved-changes guard').not.toBeNull();
  });

  // @spec UI-PAGE-ERR-032
  it('enables "Send again" only after the record re-read after re-authentication still allows the action', async () => {
    await openAsLead([unauthenticated(), closed()]);
    await typeAndSend();
    const reread = deferred();
    page.server.queues.set(EVAL_ID, [reread]);

    await signInAgain();
    const login = page.fake.requests.findIndex((r) => r.method === 'POST' && r.path === '/api/auth/login');
    const readAfter = page.fake.requests.findIndex((r, i) => i > login && r.method === 'GET' && r.path === RECORD_PATH);
    expect(readAfter, 'the record is read again after the sign-in').toBeGreaterThan(login);
    const pending = panelButton(panelOrFail(), /^Send again$/);
    expect(pending === null || isDisabled(pending), '"Send again" is not enabled while the re-read is pending').toBe(true);

    await act(async () => {
      reread.release(reply(200, { data: reviewRecord(), meta: meta() }));
    });
    await settle(60);

    const again = panelButton(panelOrFail(), /^Send again$/);
    expect(again).not.toBeNull();
    expect(isDisabled(again)).toBe(false);
  });

  // @spec UI-PAGE-ERR-033
  it('reuses the failed intent\'s Idempotency-Key when "Send again" goes with unchanged inputs and base version', async () => {
    await openAsLead([unauthenticated(), closed()]);
    await typeAndSend();
    await signInAgain();

    fireEvent.click(panelButton(panelOrFail(), /^Send again$/));
    await settle(60);

    const [first, second] = sends();
    expect(second, 'the second send').toBeDefined();
    expect(keyOf(first)).toMatch(/^[0-9a-f-]{36}$/i);
    expect(keyOf(second)).toBe(keyOf(first));
    expect(second.body).toEqual(first.body);
    expect(second.body).toEqual(expect.objectContaining({ baseVersion: 7, comment: COMMENT }));
  });

  // @spec UI-PAGE-ERR-034
  it('goes through the STALE_VERSION conflict flow when the re-read record has another version, without resending on the old base', async () => {
    await openAsLead([unauthenticated(), hang()]);
    await typeAndSend();
    page.server.records.set(EVAL_ID, reviewRecord({ version: 8 }));

    await signInAgain();
    if (!dialogWith(CONFLICT_TITLE)) {
      // The flow may also start when the user sends again; either way it must not send on version 7.
      const again = panelButton(panelOrFail(), /^Send again$/);
      if (again && !isDisabled(again)) fireEvent.click(again);
      await settle(40);
    }

    const conflict = dialogWith(CONFLICT_TITLE);
    expect(conflict, `the "${CONFLICT_TITLE}" conflict dialog`).not.toBeNull();
    expect(panelButton(conflict, /Review latest/)).not.toBeNull();
    expect(panelButton(conflict, /Discard my input/)).not.toBeNull();
    expect(sends().filter((r) => r.body?.baseVersion === 7), 'no second send on the old base version').toHaveLength(1);
  });

  // @spec UI-PAGE-ERR-035
  it('enters the preserved-text state when the re-read record no longer allows the action', async () => {
    await openAsLead([unauthenticated(), closed()]);
    await typeAndSend();
    page.server.records.set(EVAL_ID, closedElsewhere());

    await signInAgain();

    expect(bodyHas(NO_LONGER)).toBe(true);
    expect(preservedBlockWith(COMMENT), 'the typed comment in a PreservedText block').not.toBeNull();
    const again = screen.queryAllByRole('button', { name: /^Send again$/, hidden: true })[0] ?? null;
    expect(again === null || isDisabled(again)).toBe(true);
    expect(sends()).toHaveLength(1);
  });

  // @spec UI-PAGE-ERR-035
  it('enters the preserved-text state when the re-read finds the record no longer visible', async () => {
    await openAsLead([unauthenticated(), closed()]);
    await typeAndSend();
    page.server.records.delete(EVAL_ID);

    await signInAgain();

    expect(window.location.hash, 'the user stays on the page while the panel is dirty').toBe(`#/evaluations/${EVAL_ID}`);
    expect(preservedBlockWith(COMMENT), 'the typed comment kept in a PreservedText block').not.toBeNull();
    expect(sends()).toHaveLength(1);
  });

  // @spec UI-PAGE-ERR-036
  it('discards the typed comment, unshown, when a different user signs in', async () => {
    await openAsLead([unauthenticated(), closed()]);
    await typeAndSend();
    const other = authMeFor('program_director');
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

    expect(bodyHas(COMMENT), 'the comment is shown nowhere').toBe(false);
    expect(screen.queryAllByDisplayValue(COMMENT)).toHaveLength(0);
    expect(preservedBlocks()).toHaveLength(0);
    expect(sends()).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// 409 SESSION_USER_CHANGED and UserSwitched

function sessionUserChanged() {
  const director = PEOPLE.program_director;
  return replyError(409, 'SESSION_USER_CHANGED', 'This browser is now signed in as someone else.', {
    sessionUser: { id: director.id, name: director.name, role: director.role },
  });
}

describe('a review panel send answered 409 SESSION_USER_CHANGED', () => {
  // @spec UI-PAGE-ERR-037
  it('moves the shell to UserSwitched with the browser-switched banner', async () => {
    await openAsLead([sessionUserChanged(), closed()]);
    await typeAndSend();

    const name = PEOPLE.program_director.name;
    expect(bodyHas(`This browser is now signed in as ${name} (${ROLE_LABELS.program_director}). Reload to continue as ${name}.`)).toBe(true);
  });

  // @spec UI-PAGE-ERR-038
  it('disables the panel and sends nothing further from it', async () => {
    await openAsLead([sessionUserChanged(), closed()]);
    await typeAndSend();
    const requestsBefore = page.fake.requests.length;

    const panel = reviewPanel();
    const send = panel
      ? panelButton(panel, new RegExp(`^(${CLOSE}|Send again|Retry)$`))
      : screen.queryAllByRole('button', { name: new RegExp(`^(${CLOSE}|Send again|Retry)$`), hidden: true })[0] ?? null;
    expect(send === null || isDisabled(send), 'no enabled send control').toBe(true);
    const radios = panel ? within(panel).queryAllByRole('radio', { hidden: true }) : [];
    expect(radios.every((r) => isDisabled(r)), 'no action card can be chosen').toBe(true);
    const field = commentField(panel) ?? screen.queryByLabelText(/^Comment/i);
    expect(field === null || field.disabled || field.readOnly, 'the comment cannot be edited').toBe(true);

    if (send) fireEvent.click(send);
    if (field) fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true });
    await act(async () => {
      await advance(ACTION_TIMEOUT_MS);
    });

    expect(sends()).toHaveLength(1);
    expect(page.fake.requests.slice(requestsBefore).filter((r) => r.method === 'POST'), 'no write of any kind').toHaveLength(0);
  });

  // @spec UI-PAGE-ERR-046
  it('never offers the typed comment in a PreservedText block or for copy, even when the record later changes', async () => {
    await openAsLead([sessionUserChanged(), closed()]);
    await typeAndSend();

    await page.replaceRecord(closedElsewhere());

    expect(preservedBlocks(), 'no PreservedText block').toHaveLength(0);
    expect(screen.queryAllByRole('button', { name: /Copy text/i, hidden: true })).toHaveLength(0);
    expect(bodyHas(COMMENT), 'the comment is not shown as text anywhere').toBe(false);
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

describe('a review panel send that fails with a retryable failure', () => {
  // @spec UI-PAGE-ERR-039, UI-PAGE-ERR-042
  it.each(RETRYABLE)('after %s sets the save status to Failed with Retry and keeps every input', async (_label, failure, waitMs) => {
    await openAsLead([failure(), closed()]);
    await typeAndSend();
    if (waitMs > 0) {
      await act(async () => {
        await advance(waitMs);
      });
      await settle(20);
    }

    expect(notSavedStatus(), 'the top-bar save status reads "Not saved"').not.toBeNull();
    const panel = panelOrFail();
    expect(within(panel).getByRole('radio', { name: CLOSE, hidden: true })).toBeChecked();
    expect(commentField(panel)).toHaveValue(COMMENT);
    expect(sends(), 'never resent automatically').toHaveLength(1);

    // Failed "with Retry": the panel's own Retry, or the save-status popover's (G60).
    let retry = panelButton(panel, /^Retry\b/);
    if (!retry) {
      fireEvent.click(notSavedStatus());
      await settle(20);
      retry = screen.queryAllByRole('button', { name: /^Retry\b/, hidden: true }).find((b) => !reviewPanel()?.contains(b)) ?? null;
    }
    expect(retry, 'Retry is offered').not.toBeNull();
    expect(isDisabled(retry), 'Retry is enabled').toBe(false);
    expect(sends(), 'offering Retry sends nothing').toHaveLength(1);
  });

  // @spec UI-PAGE-ERR-040
  it('resends with the same Idempotency-Key and body when the user activates Retry', async () => {
    await openAsLead([replyError(503, 'STORE_BUSY', 'The data store is busy. Try again in a moment.'), closed()]);
    await typeAndSend();

    await activateRetry();

    const [first, second] = sends();
    expect(second, 'the retried send').toBeDefined();
    expect(keyOf(second)).toBe(keyOf(first));
    expect(second.body).toEqual(first.body);
  });

  // @spec UI-PAGE-ERR-041, UI-PAGE-ERR-042
  it('moves the shell to StoreUnavailable on 503 STORE_UNAVAILABLE and returns the panel with its comment when the store is back', async () => {
    await openAsLead([replyError(503, 'STORE_UNAVAILABLE', 'The data store is unavailable.'), closed()]);
    await typeAndSend();

    expect(bodyHas(STORE_DOWN_TITLE), 'the StoreUnavailable screen').toBe(true);

    page.fake.on('GET', '/api/health', reply(200, { status: 'ok', appVersion: APP_VERSION, reason: null }));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await settle(80);

    expect(bodyHas(STORE_DOWN_TITLE)).toBe(false);
    expect(commentField(panelOrFail()), 'the comment comes back with the panel').toHaveValue(COMMENT);
    expect(sends()).toHaveLength(1);
  });

  // STORE_UNAVAILABLE is retryable too (evaluation-page design, Results table): once the shell is back, the
  // failed intent shows as Failed with Retry, unsent.
  // @spec UI-PAGE-ERR-039
  it('after 503 STORE_UNAVAILABLE sets the save status to Failed with Retry once the store is back, and sends nothing more', async () => {
    await openAsLead([replyError(503, 'STORE_UNAVAILABLE', 'The data store is unavailable.'), closed()]);
    await typeAndSend();
    expect(bodyHas(STORE_DOWN_TITLE), 'the StoreUnavailable screen').toBe(true);

    page.fake.on('GET', '/api/health', reply(200, { status: 'ok', appVersion: APP_VERSION, reason: null }));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await settle(80);
    expect(bodyHas(STORE_DOWN_TITLE)).toBe(false);

    expect(notSavedStatus(), 'the top-bar save status reads "Not saved"').not.toBeNull();
    const panel = panelOrFail();
    let retry = panelButton(panel, /^Retry\b/);
    if (!retry) {
      fireEvent.click(notSavedStatus());
      await settle(20);
      retry = screen.queryAllByRole('button', { name: /^Retry\b/, hidden: true }).find((b) => !reviewPanel()?.contains(b)) ?? null;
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

describe('a review panel send answered 409 IDEMPOTENCY_CONFLICT', () => {
  // @spec UI-PAGE-ERR-043
  it('shows "This change was already sent with different details." in the panel and keeps the inputs', async () => {
    await openAsLead([idempotencyConflict(), closed()]);
    await typeAndSend();

    const panel = panelOrFail();
    expect(squash(panel.textContent)).toContain(squash(ALREADY_SENT));
    expect(commentField(panel)).toHaveValue(COMMENT);
    expect(sends()).toHaveLength(1);
  });

  // @spec UI-PAGE-ERR-044
  it('sends a new intent with a new Idempotency-Key on "Send as a new change"', async () => {
    await openAsLead([idempotencyConflict(), closed()]);
    await typeAndSend();

    await user.click(panelButton(panelOrFail(), /^Send as a new change$/));
    await settle(40);

    const [first, second] = sends();
    expect(second, 'the new intent').toBeDefined();
    expect(keyOf(second)).toMatch(/^[0-9a-f-]{36}$/i);
    expect(keyOf(second)).not.toBe(keyOf(first));
    expect(second.body).toEqual(expect.objectContaining({ baseVersion: 7, comment: COMMENT }));
  });
});

// ---------------------------------------------------------------------------
// 500 INTEGRITY_VIOLATION and INTERNAL_ERROR

describe('a review panel send answered 500', () => {
  // @spec UI-PAGE-ERR-045
  it.each([
    ['INTEGRITY_VIOLATION', 'The change would break a data rule and was not saved.'],
    ['INTERNAL_ERROR', 'Groundline hit an unexpected error. Try again.'],
  ])('shows a danger message in the panel with the request ID stating nothing was saved after %s, and keeps the inputs', async (code, message) => {
    const requestId = `req-${code.toLowerCase().replace(/_/g, '-')}`;
    await openAsLead([replyError(500, code, message, { requestId })]);
    await typeAndSend();

    const panel = panelOrFail();
    // The smallest element of the panel that holds both the request ID and the nothing-saved statement.
    const holders = [...panel.querySelectorAll('*')].filter((el) => (el.textContent ?? '').includes(requestId) && /nothing was saved/i.test(el.textContent ?? ''));
    const danger = holders.find((el) => !holders.some((other) => other !== el && el.contains(other)));
    expect(danger, 'a danger message holding the request ID and stating nothing was saved').toBeDefined();
    expect(danger.closest('[role="alert"]'), 'a danger (alert) banner').not.toBeNull();
    expect(commentField(panel)).toHaveValue(COMMENT);
    expect(sends()).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// The request ID of a failed send

describe('the request ID of a failed review panel send', () => {
  // @spec UI-PAGE-ERR-047
  it.each([
    [
      'VALIDATION_FAILED',
      () => reply(422, { error: { code: 'VALIDATION_FAILED', message: 'Check the highlighted fields.', fields: { comment: 'Too short.' }, details: { requestId: 'req-panel-validation' } } }),
      'req-panel-validation',
    ],
    ['IDEMPOTENCY_CONFLICT', () => replyError(409, 'IDEMPOTENCY_CONFLICT', 'This Idempotency-Key was used with a different request.', { requestId: 'req-panel-idem' }), 'req-panel-idem'],
    ['STORE_BUSY', () => replyError(503, 'STORE_BUSY', 'The data store is busy. Try again in a moment.', { requestId: 'req-panel-busy' }), 'req-panel-busy'],
    ['INTERNAL_ERROR', () => replyError(500, 'INTERNAL_ERROR', 'Groundline hit an unexpected error. Try again.', { requestId: 'req-panel-internal' }), 'req-panel-internal'],
    ['an unlisted code', () => replyError(418, 'TEAPOT_REFUSED', 'The server refused this change.', { requestId: 'req-panel-other' }), 'req-panel-other'],
  ])('offers the request ID of %s with Copy request ID in the panel that sent it', async (_label, answer, requestId) => {
    await openAsLead([answer()]);
    // After the page opens: userEvent.setup() replaces navigator.clipboard with its own stub.
    const clipboard = stubClipboard();
    try {
      await typeAndSend();

      const copy = panelButton(panelOrFail(), /Copy request ID/);
      expect(copy, 'a Copy request ID button inside the review panel').not.toBeNull();
      fireEvent.click(copy);
      await settle(10);
      expect(clipboard.writeText).toHaveBeenCalledWith(requestId);
    } finally {
      clipboard.restore();
    }
  });
});
