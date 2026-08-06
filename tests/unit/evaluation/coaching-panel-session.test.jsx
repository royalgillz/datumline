// App-level tests for session and store failures of an action sent from the
// coaching panel and the verification panel on the evaluation page (build
// slice 6, sub-slice 6b, area B4): `401 UNAUTHENTICATED` (the intent failed
// and not replayed, the panel kept dirty, re-authentication as the same user
// re-reading the record before "Send again", the key reused, a moved version
// through the STALE_VERSION flow, a lost action or lost visibility through the
// preserved-text state, a different user discarding the input),
// `409 SESSION_USER_CHANGED` and the `UserSwitched` shell state, the retryable
// failures (save status Failed with Retry under the same key,
// `STORE_UNAVAILABLE` moving the shell to `StoreUnavailable`, inputs kept),
// `409 IDEMPOTENCY_CONFLICT` with "Send as a new change", and the failed
// response's request ID offered for copy in the panel that sent it.
//
// These are the coaching and verification halves of the rules
// tests/unit/evaluation/review-panel-session.test.jsx covers for the review
// panel and tests/unit/evaluation/session-failures.test.jsx for the More
// actions dialogs; this file follows their harness and DOM contract, and runs
// every test once per panel (describe.each over SURFACES).
//
// Staged under tests/_pending/slice6/unit/evaluation/; the 6b pre-flight
// moves it by removing the `_pending/slice6/` segment (G147), so the imports
// and vi.mock paths below are relative to tests/unit/evaluation/.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md
// (Results, Errors, and Conflicts: the 401, SESSION_USER_CHANGED, retryable
// and IDEMPOTENCY_CONFLICT rows, and `details.requestId` offered for copy in
// the panel that sent a failed action; When an action disappears while the
// user is typing), the shell-and-navigation design (`StoreUnavailable`,
// `UserSwitched`, Save Status `failed` row), the identity-access design
// (Client behavior: re-authentication, a different user discards the input)
// and docs/research/slice6/slice6-plan.json (6b B4) with decisions G134 (the
// coaching panel is one form, Submit coaching its primary button) and G148 in
// docs/research/slice6/decisions-6.md.
//
// Partial in slice 6 (G148): every spec of this file also names the review
// panel (slice 5) and the More actions dialogs (Reassign in slice 7, Reopen
// and corrections in slice 10); the markers are [x].
//
// Surfaces:
//   - coaching: src/evaluation/panels/CoachingPanel.jsx in `coach` mode, read
//     by the assigned Operational Personnel user on an `assigned_ops` record
//     at version 7 (G138 shape: draft response allocated, nothing saved). The
//     user types the coaching notes and corrective action and the delivered
//     date, then activates Submit coaching.
//   - verification: src/evaluation/panels/VerificationPanel.jsx in `verify`
//     mode, read by the QA Lead on a `coaching_delivered` record at version 7.
//     The QA Lead chooses "Return to Operations", types the Reason and sends.
// In both, the panel is a dirty registered form when the send fails.
//
// DOM contract (shared with the 6a and 6b panel tests):
//   - the coaching panel is the `data-shortcut-region` root holding the h2
//     "Coaching for {Care Navigator}", with the Textareas "Coaching notes" and
//     "Corrective action", the DateInput "Coaching delivered on", the primary
//     button "Submit coaching" and the secondary "Save coaching draft";
//   - the verification panel is the `data-shortcut-region` root holding the h2
//     "Verify coaching"; action cards are radios named from ACTION_LABELS; the
//     Return to Operations input is the Textarea "Reason"; the primary button
//     is named by the chosen action's label;
//   - after a 401 the primary button reads "Send again"; after a
//     409 IDEMPOTENCY_CONFLICT the panel offers "Send as a new change";
//   - the preserved-text state reads "{action label} is no longer available:
//     {reason}." with UI-DS PreservedText ("Copy text", "Dismiss");
//   - the re-authentication dialog is IAM's "Sign in again" with the field
//     "Password" and the button "Sign in";
//   - the save status is the top-bar button whose name holds "Not saved";
//     Retry is offered in the panel or in that button's popover (G60);
//   - the conflict dialog is titled "{ID} changed while you were working"
//     with Review latest and Discard my input;
//   - the request ID copy button is "Copy request ID".
//
// Not covered here, with the reason:
//   - entering UserSwitched because `GET /api/auth/me` finds another user
//     (UI-PAGE-ERR-038's second trigger): no request on the evaluation page
//     reads /api/auth/me while Ready; the boot's switch on that read is the
//     slice-2 UI-NAV-BOOT and IAM-CLIENT-006 tests;
//   - the reload half of UI-PAGE-ERR-046: it calls window.location.reload,
//     which jsdom does not implement; DATA-LIVE-028 covers it.
//
// Times: fake timers at START_ISO (Thursday 2026-10-08 12:00 EDT); the open
// Ops Coaching and QA Lead Verification attempts are on time, so no breach
// fields appear. Vitest project 'ui' (jsdom). Test data only: every name and
// ID is fictional.

import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { SHORTCUT_REGION_ATTR } from '../../../src/shell/shortcuts.js';
import { APP_VERSION } from '../../../src/ui/brand.js';
import { ACTION_LABELS, ROLE_LABELS } from '../../../src/ui/labels.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { advance, deferred, hang, networkError, reply, replyError, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import { coachEntries, coachingAssigned, coachingDelivered, coachingRevision, verifyEntries } from '../../helpers/ui/coaching-projections.js';
import {
  closedRecord,
  closeEvaluationPage,
  DIRECTORY,
  EVAL_ID,
  MY_WORK_PATH,
  openEvaluationPage,
  PEOPLE,
  squash,
  stubClipboard,
} from '../../helpers/ui/evaluation-projections.js';
import { authMeFor, bootstrapWithDirectory } from '../../helpers/ui/work-item-fixtures.js';

vi.setConfig({ testTimeout: 30000 });

// The effect summaries read the program SLA configuration (G121, G136). Unscripted, that read hangs, and DATA's
// revalidation after a re-authentication waits on every open query, so the panel would never see Ready again.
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

// Transform the App's module graph once before the first test, outside any test's time limit.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const RECORD_PATH = `/api/evaluations/${EVAL_ID}`;
const PASSWORD = 'CorrectHorse2026!';
const EXPIRED_MESSAGE = 'Your session has expired. Sign in again to continue.';
const CONFLICT_TITLE = `${EVAL_ID} changed while you were working`;
const ALREADY_SENT = 'This change was already sent with different details.';
const STORE_DOWN_TITLE = "Groundline's data store is unavailable";
const ACTION_TIMEOUT_MS = 30000;

// Typed texts no fixture record holds, so finding them on the page means the panel kept (or leaked) the input.
const NOTES = 'Reviewed the follow-up question with the navigator on Tuesday afternoon.';
const CORRECTIVE = 'Confirm the next appointment before ending every follow-up call.';
const DELIVERED = '2026-10-07';
const RETURN_REASON = 'The notes do not say how the missed appointment question was practised.';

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
// Page helpers

function dialogs() {
  return [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')];
}

/** The open dialog whose text holds `text` and that holds no other such dialog. */
function dialogWith(text) {
  const hits = dialogs().filter((d) => (d.textContent ?? '').includes(text));
  return hits.find((d) => !hits.some((other) => other !== d && d.contains(other))) ?? null;
}

function panelByHeading(test) {
  const heading = [...document.querySelectorAll('h2')].find((h) => test(squash(h.textContent)));
  return heading?.closest(`[${SHORTCUT_REGION_ATTR}]`) ?? null;
}

function button(root, name) {
  return root ? within(root).queryByRole('button', { name, hidden: true }) : null;
}

function textbox(root, name) {
  return root ? within(root).queryByLabelText(name) : null;
}

function isDisabled(element) {
  return Boolean(element?.disabled) || element?.getAttribute('aria-disabled') === 'true';
}

async function type(control, value) {
  expect(control).toBeTruthy();
  await act(async () => {
    fireEvent.change(control, { target: { value } });
  });
  await settle(10);
}

function bodyHas(text) {
  return squash(document.body.textContent).includes(squash(text));
}

function reauthDialog() {
  return dialogWith('Sign in again');
}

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

function notSavedStatus() {
  return screen.queryAllByRole('button', { name: /Not saved/, hidden: true })[0] ?? null;
}

function meta(rev = 43) {
  return { storeEpoch: STORE_EPOCH, storeRev: rev };
}

function unauthenticated() {
  return replyError(401, 'UNAUTHENTICATED', EXPIRED_MESSAGE, { reason: 'expired' });
}

function sessionUserChanged() {
  const director = PEOPLE.program_director;
  return replyError(409, 'SESSION_USER_CHANGED', 'This browser is now signed in as someone else.', {
    sessionUser: { id: director.id, name: director.name, role: director.role },
  });
}

function idempotencyConflict(requestId) {
  return replyError(409, 'IDEMPOTENCY_CONFLICT', 'This Idempotency-Key was used with a different request.', requestId ? { requestId } : undefined);
}

function keyOf(request) {
  return request.headers?.['idempotency-key'] ?? null;
}

// ---------------------------------------------------------------------------
// The two panels

const coachingPanel = () => panelByHeading((text) => text.startsWith(squash('Coaching for ')));
const verificationPanel = () => panelByHeading((text) => text === squash('Verify coaching'));

const SURFACES = [
  {
    name: 'coaching panel',
    role: 'ops_personnel',
    action: 'submitCoaching',
    label: ACTION_LABELS.submitCoaching,
    typed: NOTES,
    record: (version = 7) => coachingAssigned({ version, allowedActions: coachEntries() }),
    // The coach submitted from another tab: coaching_delivered, nothing left for this reader.
    lost: () => coachingDelivered({ version: 8, allowedActions: [] }),
    done: () => coachingDelivered({ version: 8, allowedActions: [] }),
    panel: coachingPanel,
    async fill(panel) {
      await type(textbox(panel, /^Coaching notes/i), NOTES);
      await type(textbox(panel, /^Corrective action/i), CORRECTIVE);
      await type(textbox(panel, /^Coaching delivered on/i), DELIVERED);
      return button(panel, new RegExp(`^${ACTION_LABELS.submitCoaching}$`));
    },
    expectInputs(panel) {
      expect(textbox(panel, /^Coaching notes/i)).toHaveValue(NOTES);
      expect(textbox(panel, /^Corrective action/i)).toHaveValue(CORRECTIVE);
      expect(textbox(panel, /^Coaching delivered on/i)).toHaveValue(DELIVERED);
    },
    sendControls: new RegExp(`^(${ACTION_LABELS.submitCoaching}|${ACTION_LABELS.saveCoachingDraft}|Send again|Retry)$`),
    sentBody: { baseVersion: 7, notes: NOTES, correctiveAction: CORRECTIVE, coachingDeliveredDate: DELIVERED },
  },
  {
    name: 'verification panel',
    role: 'qa_lead',
    action: 'returnCoaching',
    label: ACTION_LABELS.returnCoaching,
    typed: RETURN_REASON,
    record: (version = 7) => coachingDelivered({ version, allowedActions: verifyEntries() }),
    // Another QA Lead accepted the coaching first.
    lost: () => closedRecord({ kind: 'coaching_accepted', version: 8, allowedActions: [] }),
    done: () => coachingRevision({ version: 8, returnReason: RETURN_REASON, allowedActions: [] }),
    panel: verificationPanel,
    async fill(panel) {
      await user.click(within(panel).getByRole('radio', { name: new RegExp(`^${ACTION_LABELS.returnCoaching}`) }));
      await settle(20);
      await type(textbox(panel, /^Reason/i), RETURN_REASON);
      return button(panel, new RegExp(`^${ACTION_LABELS.returnCoaching}$`));
    },
    expectInputs(panel) {
      expect(within(panel).getByRole('radio', { name: new RegExp(`^${ACTION_LABELS.returnCoaching}`), hidden: true })).toBeChecked();
      expect(textbox(panel, /^Reason/i)).toHaveValue(RETURN_REASON);
    },
    sendControls: new RegExp(`^(${ACTION_LABELS.returnCoaching}|${ACTION_LABELS.acceptCoaching}|Send again|Retry)$`),
    sentBody: { baseVersion: 7, reason: RETURN_REASON },
  },
];

describe.each(SURFACES)('the $name', (surface) => {
  const actionPath = `/api/evaluations/${EVAL_ID}/actions/${surface.action}`;
  const noLonger = `${surface.label} is no longer available:`;

  /** Open the record as the surface's reader; `responders` answer the action's sends in order. */
  async function open(responders, { record = surface.record() } = {}) {
    page = await openEvaluationPage({ role: surface.role, records: [record] });
    page.fake.on('POST', actionPath, ...[].concat(responders));
    page.fake.on('POST', '/api/auth/login', reply(200, page.authMe));
    user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
    // Testing Library's async wrapper advances fake timers only through a `jest` global.
    vi.stubGlobal('jest', { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) });
    return page;
  }

  function sends() {
    return page.fake.requestsTo('POST', actionPath);
  }

  function panelOrFail() {
    const panel = surface.panel();
    expect(panel, `the ${surface.name}`).not.toBeNull();
    return panel;
  }

  /** Fill the panel's inputs and send once. */
  async function fillAndSend() {
    const panel = panelOrFail();
    const send = await surface.fill(panel);
    expect(send, `the "${surface.label}" button`).not.toBeNull();
    await user.click(send);
    await settle(40);
    return panel;
  }

  /** The Retry the page offers for the failed intent: the panel's own, or the save-status popover's (G60). */
  async function findRetry() {
    let retry = button(surface.panel(), /^Retry\b/);
    if (!retry) {
      const status = notSavedStatus();
      expect(status, 'the "Not saved" save status').not.toBeNull();
      fireEvent.click(status);
      await settle(20);
      retry = screen.queryAllByRole('button', { name: /^Retry\b/, hidden: true }).find((b) => !surface.panel()?.contains(b)) ?? null;
    }
    return retry;
  }

  // -------------------------------------------------------------------------
  // 401 UNAUTHENTICATED

  describe('a send answered 401 UNAUTHENTICATED', () => {
    // @spec UI-PAGE-ERR-030
    it('marks the intent failed and never replays it, before or after the same user signs in again', async () => {
      await open([unauthenticated(), reply(200, { data: surface.done(), meta: meta() })]);
      await fillAndSend();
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
      expect(button(panelOrFail(), /^Send again$/), 'the failed intent is offered as "Send again"').not.toBeNull();
    });

    // @spec UI-PAGE-ERR-031
    it('keeps the panel dirty with its inputs through the expired session and the re-authentication', async () => {
      await open([unauthenticated()]);
      await fillAndSend();

      surface.expectInputs(panelOrFail());
      await signInAgain();
      surface.expectInputs(panelOrFail());

      // Still a dirty registered form: leaving the page asks first.
      await page.navigateTo('#/work');
      expect(dialogWith('Leave without saving?'), 'the unsaved-changes guard').not.toBeNull();
    });

    // @spec UI-PAGE-ERR-032
    it('enables "Send again" only after the record re-read after re-authentication still allows the action', async () => {
      await open([unauthenticated(), reply(200, { data: surface.done(), meta: meta() })]);
      await fillAndSend();
      const reread = deferred();
      page.server.queues.set(EVAL_ID, [reread]);

      await signInAgain();
      const login = page.fake.requests.findIndex((r) => r.method === 'POST' && r.path === '/api/auth/login');
      const readAfter = page.fake.requests.findIndex((r, i) => i > login && r.method === 'GET' && r.path === RECORD_PATH);
      expect(readAfter, 'the record is read again after the sign-in').toBeGreaterThan(login);
      const pending = button(panelOrFail(), /^Send again$/);
      expect(pending === null || isDisabled(pending), '"Send again" is not enabled while the re-read is pending').toBe(true);

      await act(async () => {
        reread.release(reply(200, { data: surface.record(), meta: meta() }));
      });
      await settle(60);

      const again = button(panelOrFail(), /^Send again$/);
      expect(again).not.toBeNull();
      expect(isDisabled(again)).toBe(false);
    });

    // @spec UI-PAGE-ERR-033
    it('reuses the failed intent\'s Idempotency-Key when "Send again" goes with unchanged inputs and base version', async () => {
      await open([unauthenticated(), reply(200, { data: surface.done(), meta: meta() })]);
      await fillAndSend();
      await signInAgain();

      fireEvent.click(button(panelOrFail(), /^Send again$/));
      await settle(60);

      const [first, second] = sends();
      expect(second, 'the second send').toBeDefined();
      expect(keyOf(first)).toMatch(/^[0-9a-f-]{36}$/i);
      expect(keyOf(second)).toBe(keyOf(first));
      expect(second.body).toEqual(first.body);
      expect(second.body).toEqual(expect.objectContaining(surface.sentBody));
    });

    // @spec UI-PAGE-ERR-034
    it('goes through the STALE_VERSION conflict flow when the re-read record has another version, without resending on the old base', async () => {
      await open([unauthenticated(), hang()]);
      await fillAndSend();
      page.server.records.set(EVAL_ID, surface.record(8));

      await signInAgain();
      if (!dialogWith(CONFLICT_TITLE)) {
        // The flow may also start when the user sends again; either way it must not send on version 7.
        const again = button(panelOrFail(), /^Send again$/);
        if (again && !isDisabled(again)) fireEvent.click(again);
        await settle(40);
      }

      const conflict = dialogWith(CONFLICT_TITLE);
      expect(conflict, `the "${CONFLICT_TITLE}" conflict dialog`).not.toBeNull();
      expect(button(conflict, /Review latest/)).not.toBeNull();
      expect(button(conflict, /Discard my input/)).not.toBeNull();
      expect(sends().filter((r) => r.body?.baseVersion === 7), 'no second send on the old base version').toHaveLength(1);
    });

    // @spec UI-PAGE-ERR-035
    it('enters the preserved-text state when the re-read record no longer allows the action', async () => {
      await open([unauthenticated(), reply(200, { data: surface.done(), meta: meta() })]);
      await fillAndSend();
      page.server.records.set(EVAL_ID, surface.lost());

      await signInAgain();

      expect(bodyHas(noLonger)).toBe(true);
      expect(preservedBlockWith(surface.typed), 'the typed text in a PreservedText block').not.toBeNull();
      const again = screen.queryAllByRole('button', { name: /^Send again$/, hidden: true })[0] ?? null;
      expect(again === null || isDisabled(again)).toBe(true);
      expect(sends()).toHaveLength(1);
    });

    // @spec UI-PAGE-ERR-035
    it('enters the preserved-text state when the re-read finds the record no longer visible', async () => {
      await open([unauthenticated(), reply(200, { data: surface.done(), meta: meta() })]);
      await fillAndSend();
      page.server.records.delete(EVAL_ID);

      await signInAgain();

      expect(window.location.hash, 'the user stays on the page while the panel is dirty').toBe(`#/evaluations/${EVAL_ID}`);
      expect(preservedBlockWith(surface.typed), 'the typed text kept in a PreservedText block').not.toBeNull();
      expect(sends()).toHaveLength(1);
    });

    // @spec UI-PAGE-ERR-036
    it('discards the typed input, unshown, when a different user signs in', async () => {
      await open([unauthenticated(), reply(200, { data: surface.done(), meta: meta() })]);
      await fillAndSend();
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

      expect(bodyHas(surface.typed), 'the typed text is shown nowhere').toBe(false);
      expect(screen.queryAllByDisplayValue(surface.typed)).toHaveLength(0);
      expect(preservedBlocks()).toHaveLength(0);
      expect(sends()).toHaveLength(1);
    });
  });

  // -------------------------------------------------------------------------
  // 409 SESSION_USER_CHANGED and UserSwitched

  describe('a send answered 409 SESSION_USER_CHANGED', () => {
    // @spec UI-PAGE-ERR-037
    it('moves the shell to UserSwitched with the browser-switched banner', async () => {
      await open([sessionUserChanged(), reply(200, { data: surface.done(), meta: meta() })]);
      await fillAndSend();

      const name = PEOPLE.program_director.name;
      expect(bodyHas(`This browser is now signed in as ${name} (${ROLE_LABELS.program_director}). Reload to continue as ${name}.`)).toBe(true);
    });

    // @spec UI-PAGE-ERR-038
    it('disables the panel and sends nothing further from it', async () => {
      await open([sessionUserChanged(), reply(200, { data: surface.done(), meta: meta() })]);
      await fillAndSend();
      const requestsBefore = page.fake.requests.length;

      const panel = surface.panel();
      const controls = panel
        ? within(panel).queryAllByRole('button', { name: surface.sendControls, hidden: true })
        : screen.queryAllByRole('button', { name: surface.sendControls, hidden: true });
      expect(controls.every((c) => isDisabled(c)), 'no enabled send control').toBe(true);
      const radios = panel ? within(panel).queryAllByRole('radio', { hidden: true }) : [];
      expect(radios.every((r) => isDisabled(r)), 'no action card can be chosen').toBe(true);
      const fields = panel ? [...panel.querySelectorAll('textarea, input:not([type="radio"])')] : [];
      expect(fields.every((f) => f.disabled || f.readOnly), 'no input can be edited').toBe(true);

      for (const control of controls) fireEvent.click(control);
      if (fields[0]) fireEvent.keyDown(fields[0], { key: 'Enter', ctrlKey: true });
      await act(async () => {
        await advance(ACTION_TIMEOUT_MS);
      });

      expect(sends()).toHaveLength(1);
      expect(page.fake.requests.slice(requestsBefore).filter((r) => r.method === 'POST'), 'no write of any kind').toHaveLength(0);
    });

    // @spec UI-PAGE-ERR-046
    it('never offers the typed input in a PreservedText block or for copy, even when the record later changes', async () => {
      await open([sessionUserChanged(), reply(200, { data: surface.done(), meta: meta() })]);
      await fillAndSend();

      await page.replaceRecord(surface.lost());

      expect(preservedBlocks(), 'no PreservedText block').toHaveLength(0);
      expect(screen.queryAllByRole('button', { name: /Copy text/i, hidden: true })).toHaveLength(0);
      expect(bodyHas(surface.typed), 'the typed text is not shown as text anywhere').toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // Retryable failures

  const RETRYABLE = [
    ['503 STORE_BUSY', () => replyError(503, 'STORE_BUSY', 'The data store is busy. Try again in a moment.'), 0],
    ['503 STORE_WRITE_FAILED', () => replyError(503, 'STORE_WRITE_FAILED', 'The change could not be written. Try again.'), 0],
    ['409 REQUEST_IN_PROGRESS', () => replyError(409, 'REQUEST_IN_PROGRESS', 'This change is still being processed. Try again in a moment.'), 0],
    ['a network error', () => networkError(), 0],
    ['a timeout', () => hang(), ACTION_TIMEOUT_MS + 1],
  ];

  describe('a send that fails with a retryable failure', () => {
    // @spec UI-PAGE-ERR-039, UI-PAGE-ERR-042
    it.each(RETRYABLE)('after %s sets the save status to Failed with Retry and keeps every input', async (_label, failure, waitMs) => {
      await open([failure(), reply(200, { data: surface.done(), meta: meta() })]);
      await fillAndSend();
      if (waitMs > 0) {
        await act(async () => {
          await advance(waitMs);
        });
        await settle(20);
      }

      expect(notSavedStatus(), 'the top-bar save status reads "Not saved"').not.toBeNull();
      surface.expectInputs(panelOrFail());
      expect(sends(), 'never resent automatically').toHaveLength(1);

      const retry = await findRetry();
      expect(retry, 'Retry is offered').not.toBeNull();
      expect(isDisabled(retry), 'Retry is enabled').toBe(false);
      expect(sends(), 'offering Retry sends nothing').toHaveLength(1);
    });

    // @spec UI-PAGE-ERR-040
    it('resends with the same Idempotency-Key and body when the user activates Retry', async () => {
      await open([replyError(503, 'STORE_BUSY', 'The data store is busy. Try again in a moment.'), reply(200, { data: surface.done(), meta: meta() })]);
      await fillAndSend();

      fireEvent.click(await findRetry());
      await settle(40);

      const [first, second] = sends();
      expect(second, 'the retried send').toBeDefined();
      expect(keyOf(second)).toBe(keyOf(first));
      expect(second.body).toEqual(first.body);
      expect(second.body).toEqual(expect.objectContaining(surface.sentBody));
    });

    // @spec UI-PAGE-ERR-041, UI-PAGE-ERR-042
    it('moves the shell to StoreUnavailable on 503 STORE_UNAVAILABLE and returns the panel with its inputs when the store is back', async () => {
      await open([replyError(503, 'STORE_UNAVAILABLE', 'The data store is unavailable.'), reply(200, { data: surface.done(), meta: meta() })]);
      await fillAndSend();

      expect(bodyHas(STORE_DOWN_TITLE), 'the StoreUnavailable screen').toBe(true);

      page.fake.on('GET', '/api/health', reply(200, { status: 'ok', appVersion: APP_VERSION, reason: null }));
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      await settle(80);

      expect(bodyHas(STORE_DOWN_TITLE)).toBe(false);
      surface.expectInputs(panelOrFail());
      expect(sends()).toHaveLength(1);
    });

    // STORE_UNAVAILABLE is retryable too (evaluation-page design, Results table): once the shell is back, the
    // failed intent shows as Failed with Retry, unsent.
    // @spec UI-PAGE-ERR-039
    it('after 503 STORE_UNAVAILABLE sets the save status to Failed with Retry once the store is back, and sends nothing more', async () => {
      await open([replyError(503, 'STORE_UNAVAILABLE', 'The data store is unavailable.'), reply(200, { data: surface.done(), meta: meta() })]);
      await fillAndSend();
      expect(bodyHas(STORE_DOWN_TITLE), 'the StoreUnavailable screen').toBe(true);

      page.fake.on('GET', '/api/health', reply(200, { status: 'ok', appVersion: APP_VERSION, reason: null }));
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      await settle(80);
      expect(bodyHas(STORE_DOWN_TITLE)).toBe(false);

      expect(notSavedStatus(), 'the top-bar save status reads "Not saved"').not.toBeNull();
      const retry = await findRetry();
      expect(retry, 'Retry is offered').not.toBeNull();
      expect(isDisabled(retry), 'Retry is enabled').toBe(false);
      expect(sends(), 'never resent automatically').toHaveLength(1);
    });
  });

  // -------------------------------------------------------------------------
  // 409 IDEMPOTENCY_CONFLICT

  describe('a send answered 409 IDEMPOTENCY_CONFLICT', () => {
    // @spec UI-PAGE-ERR-043
    it('shows "This change was already sent with different details." in the panel and keeps the inputs', async () => {
      await open([idempotencyConflict(), reply(200, { data: surface.done(), meta: meta() })]);
      await fillAndSend();

      const panel = panelOrFail();
      expect(squash(panel.textContent)).toContain(squash(ALREADY_SENT));
      surface.expectInputs(panel);
      expect(sends()).toHaveLength(1);
    });

    // @spec UI-PAGE-ERR-044
    it('sends a new intent with a new Idempotency-Key on "Send as a new change"', async () => {
      await open([idempotencyConflict(), reply(200, { data: surface.done(), meta: meta() })]);
      await fillAndSend();

      await user.click(button(panelOrFail(), /^Send as a new change$/));
      await settle(40);

      const [first, second] = sends();
      expect(second, 'the new intent').toBeDefined();
      expect(keyOf(second)).toMatch(/^[0-9a-f-]{36}$/i);
      expect(keyOf(second)).not.toBe(keyOf(first));
      expect(second.body).toEqual(expect.objectContaining(surface.sentBody));
    });
  });

  // -------------------------------------------------------------------------
  // The request ID of a failed send

  describe('the request ID of a failed send', () => {
    // @spec UI-PAGE-ERR-047
    it.each([
      ['IDEMPOTENCY_CONFLICT', () => idempotencyConflict('req-coach-idem'), 'req-coach-idem'],
      ['STORE_BUSY', () => replyError(503, 'STORE_BUSY', 'The data store is busy. Try again in a moment.', { requestId: 'req-coach-busy' }), 'req-coach-busy'],
      ['INTERNAL_ERROR', () => replyError(500, 'INTERNAL_ERROR', 'Groundline hit an unexpected error. Try again.', { requestId: 'req-coach-internal' }), 'req-coach-internal'],
      ['an unlisted code', () => replyError(418, 'TEAPOT_REFUSED', 'The server refused this change.', { requestId: 'req-coach-other' }), 'req-coach-other'],
    ])('offers the request ID of %s with Copy request ID in the panel that sent it', async (_label, answer, requestId) => {
      await open([answer()]);
      // After the page opens: userEvent.setup() replaces navigator.clipboard with its own stub.
      const clipboard = stubClipboard();
      try {
        await fillAndSend();

        const copy = button(panelOrFail(), /Copy request ID/);
        expect(copy, `a Copy request ID button inside the ${surface.name}`).not.toBeNull();
        fireEvent.click(copy);
        await settle(10);
        expect(clipboard.writeText).toHaveBeenCalledWith(requestId);
      } finally {
        clipboard.restore();
      }
    });
  });
});
