// App-level tests for the sends and results of the recurrence case action
// panel (build slice 8, area A4; decisions G184, G185, G191 and G193 in
// docs/research/slice8/decisions-8.md): src/recurrence/CaseActionPanel.jsx on
// the case page at #/recurrence/{id}, sending through `useActionDialog`
// (src/evaluation/dialogs/actionDialog.jsx, with its `recordPath` option set
// to `/api/recurrence-cases/{id}`) and reading every result through
// `handleActionResult` (src/evaluation/actionResults.js, with its case
// context). Covered here:
//   - one intent per send: the bound case `version` as `baseVersion`, one
//     `Idempotency-Key` per intent, reused while the inputs and the version
//     are unchanged, a new key once either changes (G191);
//   - the 2xx result: the page takes the returned case, clears the note and
//     shows the success toast "{case label}: {effect}" (G184), for each of
//     the six effects;
//   - the shared result rows that apply to a case action (G185): 422
//     VALIDATION_FAILED at `fields.note` and `fields.reason` with the error
//     summary taking focus, 401 UNAUTHENTICATED with Send again, 409
//     SESSION_USER_CHANGED, the retryable failures with Retry (STORE_BUSY,
//     STORE_WRITE_FAILED, REQUEST_IN_PROGRESS, network error, timeout), 503
//     STORE_UNAVAILABLE moving the shell to StoreUnavailable, 409
//     IDEMPOTENCY_CONFLICT with Send as a new change, 500 INTEGRITY_VIOLATION
//     and INTERNAL_ERROR with "Nothing was saved." and the request ID with
//     Copy request ID;
//   - RECUR-TIER-012 (G193): the only writes the case page makes are POSTs to
//     the four /actions/ paths; never a PUT, PATCH or POST to the case.
//
// STALE_VERSION, INVALID_TRANSITION and RECUR's four state codes are inline
// on the panel (G185) and belong to area A5
// (tests/unit/recurrence/case-action-conflicts.test.jsx); no UI-PAGE-ERR ID is
// cited from case tests (G185).
//
// Staged under tests/_pending/slice8/unit/recurrence/; the slice-8 pre-flight
// moves it to tests/unit/recurrence/, so the relative imports below are
// written for that final place.
//
// Pre-flight markers:
//   - G191 adds a UI-PAGE-RECUR spec for case send intents (next free number
//     under UI-PAGE-RECUR); the pre-flight adds its ID to the annotations of
//     the "intents" tests below.
//   - UI-PAGE-INTENT-001 to 004 and UI-DS-FEED-003 are cited here because they
//     are `[ ]` while this file is written (G179); the pre-flight drops those
//     citations if slice 6 or 7 closed them.
//   - UI-PAGE-RECUR-018 is cited as G185 narrows it; the pre-flight rewords
//     the spec (marker kept).
//   - Re-check against the final signatures of useActionDialog,
//     handleActionResult and TOAST_EFFECTS after slices 6 and 7 close.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md
// (Recurrence Case Page; Results, Errors, and Conflicts: the rows G185
// keeps), docs/intent/recurrence/recurrence-design.md (Human Actions and API:
// the four action endpoints, `baseVersion` and `Idempotency-Key` on every
// action; RECUR-TIER-012), DATA's intent rules (one intent per send), the
// design-system design (success toasts in the polite region) and decisions
// G180 (the case label "{Care Navigator current name} · {flag code}" for a
// reader of one program), G181 (logAction labels), G182 (Route, Resolve and
// Lower requirement confirm), G184, G185, G191 and G193.
//
// DOM contract (G184, as area A2's tests state it): the panel is the section
// `case-actions` holding the h2 "Actions"; a RadioGroup of action cards named
// by their action labels (preselected when only one entry is served); one
// Textarea labelled "Note", "Note (optional)" (route) or "Reason"
// (confirmLowerTier); the primary button named by the chosen action's label;
// Route, Resolve and Lower requirement open a ConfirmDialog (role
// alertdialog) whose confirm button names the action. Toasts are children of
// the polite role="status" region carrying a "Dismiss notification" button.
//
// The App is the black box (tests/helpers/ui/recurrence-case-fixtures.js
// openCasePage); each test scripts POST
// /api/recurrence-cases/{id}/actions/{action} on the returned fake. Roles:
// QA Lead and Operational Lead (Program Director for the no-write check).
// Fake timers at START_ISO. Vitest project 'ui' (jsdom). Test data only:
// every name and ID is fictional.

import { act, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ACTION_LABELS, REQUIRED_ACTION_LABELS, ROLE_LABELS, label } from '../../../src/ui/labels.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { APP_VERSION } from '../../../src/ui/brand.js';
import { advance, deferred, hang, networkError, reply, replyError, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import { bannerContaining, DIRECTORY, MY_WORK_PATH, squash, stubClipboard } from '../../helpers/ui/evaluation-projections.js';
import { authMeFor, bootstrapWithDirectory } from '../../helpers/ui/work-item-fixtures.js';
import {
  CASE_ID,
  CN_NAME,
  FLAG,
  LOG,
  LOWER,
  PEOPLE,
  RESOLVE,
  ROUTE,
  caseRecord,
  caseSection,
  closeCasePage,
  heldCase,
  openCasePage,
} from '../../helpers/ui/recurrence-case-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

/** G180: the case label for a reader of one program. */
const CASE_LABEL = `${CN_NAME} · ${FLAG.code}`;
const CASE_ACTIONS = Object.freeze(['logAction', 'route', 'resolve', 'confirmLowerTier']);
const PASSWORD = 'CorrectHorse2026!';
const EXPIRED_MESSAGE = 'Your session has expired. Sign in again to continue.';
const ALREADY_SENT = 'This change was already sent with different details.';
const NOTHING_SAVED = 'Nothing was saved.';
const VALIDATION_MESSAGE = 'Check the highlighted fields.';
const STORE_DOWN_TITLE = "Groundline's data store is unavailable";
const ACTION_TIMEOUT_MS = 30000;
const INTEGRITY_MESSAGE = 'The change would break a data rule and was not saved.';
const INTERNAL_MESSAGE = 'Groundline hit an unexpected error. Try again.';

// Typed texts no fixture record holds, so finding them means the page kept (or leaked) the input.
const NOTE = 'Coaching session held on the follow-up booking script.';
const NOTE_EDITED = 'Coaching session held twice on the follow-up booking script.';
const SECOND_NOTE = 'Follow-up check booked with the Care Navigator for Monday.';
const EVIDENCE = 'Retraining module completed and signed off by Operations.';
const ROUTE_NOTE = 'Operations leadership should review the booking pattern.';
const RESOLVE_TEXT = 'Required coaching verified as delivered and documented.';
const REASON = 'Count dropped after a correction; coaching is enough now.';

let page;
let user;

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeCasePage();
  page = undefined;
  user = undefined;
});

// ---------------------------------------------------------------------------
// Records and responses

const actionPath = (action) => `/api/recurrence-cases/${CASE_ID}/actions/${action}`;

function meta(rev = 43) {
  return { storeEpoch: STORE_EPOCH, storeRev: rev, auditEventIds: [], idempotentReplay: false };
}

/** A 2xx case action answer carrying `record` as its data. */
function ok(record) {
  return reply(200, { data: record, effects: { created: [], changed: [{ collection: 'recurrenceCases', id: record.id, version: record.version }] }, meta: meta() });
}

const openCase = () => caseRecord('open', { allowedActions: [LOG] });
const loggedCase = (o = {}) => caseRecord('action_logged', { allowedActions: [LOG, ROUTE, RESOLVE], ...o });
const routedCase = (o = {}) => caseRecord('routed', { allowedActions: [LOG], ...o });
const heldRouted = () => heldCase({ allowedActions: [LOG, LOWER] });

function unauthenticated() {
  return replyError(401, 'UNAUTHENTICATED', EXPIRED_MESSAGE, { reason: 'expired' });
}

function sessionUserChanged() {
  const director = PEOPLE.program_director;
  return replyError(409, 'SESSION_USER_CHANGED', 'This browser is now signed in as someone else.', {
    sessionUser: { id: director.id, name: director.name, role: director.role },
  });
}

function storeBusy(requestId) {
  return replyError(503, 'STORE_BUSY', 'The data store is busy. Try again in a moment.', requestId ? { requestId } : undefined);
}

function idempotencyConflict(requestId) {
  return replyError(409, 'IDEMPOTENCY_CONFLICT', 'This Idempotency-Key was used with a different request.', requestId ? { requestId } : undefined);
}

function validationFailed(fields) {
  return reply(422, { error: { code: 'VALIDATION_FAILED', message: VALIDATION_MESSAGE, fields, details: { requestId: 'req-case-validation' } } });
}

// ---------------------------------------------------------------------------
// Page helpers

/**
 * Open the case page as `role` on `record`; `actions` maps an action name to
 * the responders its POSTs take in order.
 */
async function open({ role = 'qa_lead', record, actions = {} }) {
  page = await openCasePage({ role, record });
  for (const [action, responders] of Object.entries(actions)) page.fake.on('POST', actionPath(action), ...[].concat(responders));
  page.fake.on('POST', '/api/auth/login', reply(200, page.authMe));
  user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  // Testing Library's async wrapper advances fake timers only through a `jest` global.
  vi.stubGlobal('jest', { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) });
  return page;
}

function sends(action) {
  return page.fake.requestsTo('POST', actionPath(action));
}

function keyOf(request) {
  return request?.headers?.['idempotency-key'] ?? null;
}

function panel() {
  return caseSection('case-actions');
}

function panelOrFail() {
  const section = panel();
  expect(section, 'the case action panel #case-actions').not.toBeNull();
  return section;
}

function escapeRe(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function exact(text) {
  return new RegExp(`^${escapeRe(text)}$`);
}

function button(root, name) {
  return root ? within(root).queryAllByRole('button', { name, hidden: true })[0] ?? null : null;
}

function noteBox(root = panel()) {
  return root ? within(root).queryByLabelText(/^(Note|Reason)/) : null;
}

function isDisabled(element) {
  return Boolean(element?.disabled) || element?.getAttribute('aria-disabled') === 'true';
}

function bodyHas(text) {
  return squash(document.body.textContent).includes(squash(text));
}

function dialogWith(text) {
  const hits = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].filter((d) => (d.textContent ?? '').includes(text));
  return hits.find((d) => !hits.some((other) => other !== d && d.contains(other))) ?? null;
}

/** The toasts of a toast region ('status' polite, 'alert' assertive), as squashed text. */
function toastTexts(role) {
  return [...document.querySelectorAll(`[role="${role}"]`)]
    .flatMap((region) => [...region.children])
    .filter((el) => el.querySelector('button[aria-label="Dismiss notification"]'))
    .map((el) => squash(el.textContent));
}

/** The panel label of `action` for `role` on a case in `status` (G181). */
function actionLabel(action, role, status) {
  return label(ACTION_LABELS, action, { role, status });
}

async function type(control, value) {
  expect(control, 'the note or reason Textarea').toBeTruthy();
  await act(async () => {
    fireEvent.change(control, { target: { value } });
  });
  await settle(10);
}

/** Choose the action card named `name` unless it is already chosen. */
async function choose(name) {
  const radio = within(panelOrFail()).queryByRole('radio', { name: new RegExp(`^${escapeRe(name)}`), hidden: true });
  expect(radio, `the "${name}" action card`).not.toBeNull();
  if (radio.getAttribute('aria-checked') !== 'true' && !radio.checked) {
    await user.click(radio);
    await settle(20);
  }
}

/** Confirm the ConfirmDialog of Route, Resolve or Lower requirement when one is open (G182). */
async function confirmIfAsked(name) {
  const dialog = document.querySelector('[role="alertdialog"]');
  if (!dialog) return;
  const confirm =
    within(dialog).queryAllByRole('button', { name: exact(name), hidden: true })[0] ??
    within(dialog)
      .queryAllByRole('button', { hidden: true })
      .filter((b) => b.textContent.trim() !== 'Cancel')
      .at(-1);
  expect(confirm, `the confirm button of the "${name}" confirmation`).toBeTruthy();
  await user.click(confirm);
  await settle(40);
}

/**
 * Choose `action`, type `text` into its Textarea (when given) and send it,
 * confirming when the action asks.
 */
async function send({ action, role = 'qa_lead', status, text }) {
  const name = actionLabel(action, role, status);
  await choose(name);
  if (text !== undefined) await type(noteBox(), text);
  const primary = button(panelOrFail(), exact(name));
  expect(primary, `the "${name}" button`).not.toBeNull();
  expect(isDisabled(primary), `the "${name}" button is enabled`).toBe(false);
  await user.click(primary);
  await settle(40);
  await confirmIfAsked(name);
}

/** The Retry the page offers for the failed intent: the panel's own, or the save-status popover's. */
async function findRetry() {
  let retry = button(panel(), /^Retry\b/);
  if (!retry) {
    const status = screen.queryAllByRole('button', { name: /Not saved/, hidden: true })[0] ?? null;
    expect(status, 'the "Not saved" save status').not.toBeNull();
    fireEvent.click(status);
    await settle(20);
    retry = screen.queryAllByRole('button', { name: /^Retry\b/, hidden: true }).find((b) => !panel()?.contains(b)) ?? null;
  }
  return retry;
}

async function signInAgain() {
  const dialog = dialogWith('Sign in again');
  expect(dialog, 'the "Sign in again" dialog').not.toBeNull();
  fireEvent.change(within(dialog).getByLabelText('Password'), { target: { value: PASSWORD } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Sign in' }));
  await settle(60);
}

/** The text of the elements an input's aria-describedby names. */
function describedText(control) {
  const ids = (control?.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
  return squash(ids.map((id) => document.getElementById(id)?.textContent ?? '').join(' '));
}

/**
 * The 422 row of the shared Results table: an error summary at the top of the panel linking to the failing
 * Textarea, with document focus.
 */
function expectErrorSummaryFor(box) {
  const summary = panelOrFail().querySelector('[data-slot="error-summary"]');
  expect(summary, 'the error summary in the case action panel').not.toBeNull();
  expect(within(summary).queryAllByRole('link').map((a) => a.getAttribute('href')), 'the summary links to the Textarea').toEqual([`#${box.id}`]);
  expect(summary.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING, 'the summary comes before the Textarea').toBeTruthy();
  expect(summary.contains(document.activeElement), 'focus moved to the error summary').toBe(true);
}

// ---------------------------------------------------------------------------
// 2xx results

describe('a 2xx case action', () => {
  const lowered = () => heldCase({ allowedActions: [LOG], version: 6, requiredActionKey: 'targeted_coaching', computedActionKey: 'targeted_coaching' });
  const SUCCESSES = [
    { name: 'Log action on an open case', role: 'qa_lead', record: openCase, action: 'logAction', text: NOTE, done: () => loggedCase({ version: 6 }), effect: 'action logged' },
    { name: 'Add note on an action_logged case', role: 'qa_lead', record: () => loggedCase(), action: 'logAction', text: NOTE, done: () => loggedCase({ version: 6 }), effect: 'note added' },
    { name: 'Log completion evidence on a routed case', role: 'ops_lead', record: () => routedCase(), action: 'logAction', text: EVIDENCE, done: () => routedCase({ version: 6 }), effect: 'completion evidence logged' },
    { name: 'Route to leadership', role: 'qa_lead', record: () => loggedCase(), action: 'route', text: ROUTE_NOTE, done: () => routedCase({ version: 6 }), effect: 'routed to leadership' },
    { name: 'Resolve', role: 'qa_lead', record: () => loggedCase(), action: 'resolve', text: RESOLVE_TEXT, done: () => caseRecord('resolved', { version: 6 }), effect: 'resolved' },
    {
      name: 'Lower requirement',
      role: 'qa_lead',
      record: heldRouted,
      action: 'confirmLowerTier',
      text: REASON,
      done: lowered,
      effect: `requirement lowered to ${label(REQUIRED_ACTION_LABELS, 'targeted_coaching')}`,
    },
  ];

  // @spec UI-PAGE-RECUR-018, UI-DS-FEED-003
  it.each(SUCCESSES)('$name shows the success toast "{case label}: $effect" and no failure toast', async (row) => {
    const record = row.record();
    await open({ role: row.role, record, actions: { [row.action]: ok(row.done()) } });

    await send({ action: row.action, role: row.role, status: record.status, text: row.text });

    expect(sends(row.action), 'one send').toHaveLength(1);
    expect(toastTexts('status')).toContain(squash(`${CASE_LABEL}: ${row.effect}`));
    expect(toastTexts('alert')).toEqual([]);
  });

  // @spec UI-PAGE-RECUR-018
  it('takes the returned case without re-reading it and clears the note', async () => {
    // The read keeps answering the open case, so the panel can only learn the new actions from the 2xx body.
    await open({ record: openCase(), actions: { logAction: ok(caseRecord('action_logged', { version: 6, allowedActions: [LOG, RESOLVE] })) } });
    expect(within(panelOrFail()).queryByRole('radio', { name: /^Resolve/, hidden: true }), 'no Resolve before the send').toBeNull();

    await send({ action: 'logAction', status: 'open', text: NOTE });

    expect(within(panelOrFail()).queryByRole('radio', { name: /^Resolve/, hidden: true }), 'the returned allowedActions are offered').not.toBeNull();
    expect(screen.queryAllByDisplayValue(NOTE), 'the note is cleared').toHaveLength(0);
    expect(sends('logAction')).toHaveLength(1);
  });

  // @spec UI-PAGE-RECUR-033
  it('preselects nothing after a 2xx that leaves one action: a single action is preselected only when the panel first opens', async () => {
    await open({ record: openCase(), actions: { logAction: ok(caseRecord('action_logged', { version: 6, allowedActions: [LOG] })) } });
    const first = within(panelOrFail()).getByRole('radio', { name: /^Log action/, hidden: true });
    expect(first.getAttribute('aria-checked') === 'true' || first.checked === true, 'the only action is preselected on opening').toBe(true);

    await send({ action: 'logAction', status: 'open', text: NOTE });

    const next = within(panelOrFail()).getByRole('radio', { name: /^Add note/, hidden: true });
    expect(next.getAttribute('aria-checked') === 'true' || next.checked === true, 'nothing is preselected after the result').toBe(false);
    expect(button(panelOrFail(), exact('Add note')), 'no send button until the user chooses').toBeNull();
  });

  // @spec UI-PAGE-RECUR-018
  it('renders the page without the panel when the returned case serves no action to the reader', async () => {
    await open({ record: loggedCase(), actions: { resolve: ok(caseRecord('resolved', { version: 6 })) } });

    await send({ action: 'resolve', status: 'action_logged', text: RESOLVE_TEXT });

    expect(panel(), 'no action panel on a resolved case').toBeNull();
    expect(toastTexts('status')).toContain(squash(`${CASE_LABEL}: resolved`));
  });
});

// ---------------------------------------------------------------------------
// Intents (G191)

describe('the intent of a case send', () => {
  // @spec UI-PAGE-RECUR-018, UI-PAGE-INTENT-001, UI-PAGE-INTENT-002, UI-PAGE-RECUR-029
  it('carries the bound case version as baseVersion, the typed note and one Idempotency-Key', async () => {
    await open({ record: openCase(), actions: { logAction: ok(loggedCase({ version: 6 })) } });

    await send({ action: 'logAction', status: 'open', text: NOTE });

    const [first] = sends('logAction');
    expect(first.body).toEqual({ baseVersion: 5, note: NOTE });
    expect(keyOf(first)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  });

  // @spec UI-PAGE-RECUR-018, UI-PAGE-INTENT-001, UI-PAGE-RECUR-029
  it('sends the reason of Lower requirement on the bound baseVersion', async () => {
    await open({ record: heldRouted(), actions: { confirmLowerTier: ok(heldCase({ version: 6, allowedActions: [LOG] })) } });
    await send({ action: 'confirmLowerTier', status: 'routed', text: REASON });
    expect(sends('confirmLowerTier')[0].body).toEqual({ baseVersion: 5, reason: REASON });
  });

  // @spec UI-PAGE-RECUR-018, UI-PAGE-INTENT-003, UI-PAGE-RECUR-029
  it('reuses the Idempotency-Key and body when Retry resends the same note on the same version', async () => {
    await open({ record: openCase(), actions: { logAction: [storeBusy(), ok(loggedCase({ version: 6 }))] } });
    await send({ action: 'logAction', status: 'open', text: NOTE });

    fireEvent.click(await findRetry());
    await settle(40);

    const [first, second] = sends('logAction');
    expect(second, 'the retried send').toBeDefined();
    expect(keyOf(second)).toBe(keyOf(first));
    expect(second.body).toEqual(first.body);
  });

  // @spec UI-PAGE-RECUR-018, UI-PAGE-INTENT-004, UI-PAGE-RECUR-029
  it('sends a new intent with a new key when the note changes after a failed send', async () => {
    await open({ record: openCase(), actions: { logAction: [storeBusy(), ok(loggedCase({ version: 6 }))] } });
    await send({ action: 'logAction', status: 'open', text: NOTE });

    await send({ action: 'logAction', status: 'open', text: NOTE_EDITED });

    const [first, second] = sends('logAction');
    expect(second, 'the second send').toBeDefined();
    expect(second.body).toEqual({ baseVersion: 5, note: NOTE_EDITED });
    expect(keyOf(second)).toMatch(/^[0-9a-f-]{36}$/i);
    expect(keyOf(second)).not.toBe(keyOf(first));
  });

  // @spec UI-PAGE-RECUR-018, UI-PAGE-INTENT-001, UI-PAGE-INTENT-002, UI-PAGE-INTENT-004, UI-PAGE-RECUR-029
  it('binds the next send to the returned version as a new intent after a 2xx', async () => {
    await open({
      record: openCase(),
      actions: { logAction: [ok(loggedCase({ version: 6, allowedActions: [LOG, RESOLVE] })), ok(loggedCase({ version: 7, allowedActions: [LOG, RESOLVE] }))] },
    });
    await send({ action: 'logAction', status: 'open', text: NOTE });

    await send({ action: 'logAction', status: 'action_logged', text: SECOND_NOTE });

    const [first, second] = sends('logAction');
    expect(second, 'the second send').toBeDefined();
    expect(second.body).toEqual({ baseVersion: 6, note: SECOND_NOTE });
    expect(keyOf(second)).not.toBe(keyOf(first));
  });

  // @spec UI-PAGE-RECUR-029, UI-PAGE-INTENT-004
  it('sends a new intent with a new key when only the bound version changes after a failed send', async () => {
    await open({ record: openCase(), actions: { logAction: [storeBusy(), ok(loggedCase({ version: 7 }))] } });
    await send({ action: 'logAction', status: 'open', text: NOTE });
    expect(noteBox(panelOrFail()), 'the note is kept after the failed send').toHaveValue(NOTE);

    // Someone else changes the case: the dirty panel holds the shown case until Review changes (G186).
    await page.replaceCase(caseRecord('open', { version: 6, allowedActions: [LOG] }));
    const banner = bannerContaining('changed this case');
    expect(banner, 'the changed-remotely Banner').not.toBeNull();
    fireEvent.click(within(banner).getByRole('button', { name: 'Review changes' }));
    await settle(40);
    expect(noteBox(panelOrFail()), 'the note is kept with the latest case').toHaveValue(NOTE);

    // The same note, unchanged: only the bound version differs from the failed intent.
    await send({ action: 'logAction', status: 'open' });

    const [first, second] = sends('logAction');
    expect(first.body).toEqual({ baseVersion: 5, note: NOTE });
    expect(second, 'the second send').toBeDefined();
    expect(second.body).toEqual({ baseVersion: 6, note: NOTE });
    expect(keyOf(second)).toMatch(/^[0-9a-f-]{36}$/i);
    expect(keyOf(second)).not.toBe(keyOf(first));
  });
});

// ---------------------------------------------------------------------------
// 422 VALIDATION_FAILED

describe('a case send answered 422 VALIDATION_FAILED', () => {
  // @spec UI-PAGE-RECUR-018
  it('shows fields.note at the Note Textarea and keeps the note', async () => {
    const message = 'Write at least 10 characters.';
    await open({ record: openCase(), actions: { logAction: validationFailed({ note: message }) } });

    await send({ action: 'logAction', status: 'open', text: NOTE });

    const box = noteBox(panelOrFail());
    expect(box).toHaveValue(NOTE);
    expect(box).toHaveAttribute('aria-invalid', 'true');
    expect(describedText(box)).toContain(squash(message));
    expectErrorSummaryFor(box);
    expect(sends('logAction')).toHaveLength(1);
  });

  // @spec UI-PAGE-RECUR-018
  it('shows fields.reason at the Reason Textarea of Lower requirement and keeps the reason', async () => {
    const message = 'The reason cannot be longer than 4,000 characters.';
    await open({ record: heldRouted(), actions: { confirmLowerTier: validationFailed({ reason: message }) } });

    await send({ action: 'confirmLowerTier', status: 'routed', text: REASON });

    const box = within(panelOrFail()).queryByLabelText(/^Reason/);
    expect(box).toHaveValue(REASON);
    expect(box).toHaveAttribute('aria-invalid', 'true');
    expect(describedText(box)).toContain(squash(message));
    expectErrorSummaryFor(box);
    expect(sends('confirmLowerTier')).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// 401, SESSION_USER_CHANGED, retryable, IDEMPOTENCY_CONFLICT, 500, request ID

describe('a case send answered 401 UNAUTHENTICATED', () => {
  // @spec UI-PAGE-RECUR-018, UI-PAGE-INTENT-003, UI-PAGE-RECUR-029
  it('keeps the note, offers Send again after the same user signs in, and resends under the same key', async () => {
    await open({ record: openCase(), actions: { logAction: [unauthenticated(), ok(loggedCase({ version: 6 }))] } });
    await send({ action: 'logAction', status: 'open', text: NOTE });
    expect(dialogWith('Sign in again'), 'DATA moved to SessionExpired').not.toBeNull();

    await signInAgain();
    expect(noteBox(panelOrFail())).toHaveValue(NOTE);
    expect(sends('logAction'), 'nothing resent until the user sends again').toHaveLength(1);
    const again = button(panelOrFail(), /^Send again$/);
    expect(again, 'the failed intent is offered as "Send again"').not.toBeNull();

    await user.click(again);
    await settle(60);

    const [first, second] = sends('logAction');
    expect(second, 'the second send').toBeDefined();
    expect(keyOf(second)).toBe(keyOf(first));
    expect(second.body).toEqual(first.body);
  });

  // @spec UI-PAGE-RECUR-018
  it('enables Send again only after the case re-read after the sign-in, and keeps the note registered meanwhile', async () => {
    await open({ record: openCase(), actions: { logAction: [unauthenticated(), ok(loggedCase({ version: 6 }))] } });
    await send({ action: 'logAction', status: 'open', text: NOTE });
    const reread = deferred();
    page.server.queues.set(CASE_ID, [reread]);

    await signInAgain();
    const login = page.fake.requests.findIndex((r) => r.method === 'POST' && r.path === '/api/auth/login');
    const readAfter = page.fake.requests.findIndex((r, i) => i > login && r.method === 'GET' && r.path === `/api/recurrence-cases/${CASE_ID}`);
    expect(readAfter, 'the case is read again after the sign-in').toBeGreaterThan(login);
    const pending = button(panel(), /^Send again$/);
    expect(pending === null || isDisabled(pending), 'Send again is not enabled while the re-read is pending').toBe(true);

    await act(async () => {
      reread.release(reply(200, { data: openCase(), meta: meta() }));
    });
    await settle(60);

    const again = button(panelOrFail(), /^Send again$/);
    expect(again).not.toBeNull();
    expect(isDisabled(again)).toBe(false);
    expect(noteBox(panelOrFail())).toHaveValue(NOTE);
    expect(sends('logAction')).toHaveLength(1);
  });

  // @spec UI-PAGE-RECUR-018, UI-PAGE-RECUR-029
  it('takes a moved version through the inline STALE_VERSION flow, never resending on the old base', async () => {
    await open({ record: openCase(), actions: { logAction: [unauthenticated(), ok(loggedCase({ version: 7 }))] } });
    await send({ action: 'logAction', status: 'open', text: NOTE });
    page.server.cases.set(CASE_ID, caseRecord('open', { version: 6, allowedActions: [LOG] }));

    await signInAgain();

    const banner = bannerContaining(`${CASE_LABEL} changed while you were working.`);
    expect(banner, 'the inline message of the STALE_VERSION flow').not.toBeNull();
    expect(panelOrFail().contains(banner)).toBe(true);
    expect(squash(banner.textContent)).toContain(squash('Now available: Log action'));
    expect(document.querySelector('[role="dialog"], [role="alertdialog"]'), 'no conflict dialog').toBeNull();
    expect(noteBox(panelOrFail()), 'the note stays with the still-served action').toHaveValue(NOTE);
    expect(sends('logAction'), 'nothing resent by itself').toHaveLength(1);

    await user.click(button(panelOrFail(), /^Send again$/));
    await settle(60);
    const [first, second] = sends('logAction');
    expect(second.body, 'the next send is on the re-read version').toEqual({ baseVersion: 6, note: NOTE });
    expect(keyOf(second)).not.toBe(keyOf(first));
    expect(sends('logAction').filter((r) => r.body?.baseVersion === 5), 'one send on the old base').toHaveLength(1);
  });

  // @spec UI-PAGE-RECUR-018, UI-PAGE-RECUR-020
  it('keeps the note as preserved text when the re-read case no longer serves the action, with no Send again', async () => {
    await open({ record: openCase(), actions: { logAction: [unauthenticated(), ok(loggedCase({ version: 7 }))] } });
    await send({ action: 'logAction', status: 'open', text: NOTE });
    page.server.cases.set(CASE_ID, caseRecord('adjusted_below_threshold', { version: 6, allowedActions: [] }));

    await signInAgain();

    const section = panelOrFail();
    expect(squash(section.textContent)).toContain(squash('Log action is no longer available.'));
    const block = [...section.querySelectorAll('*')].find(
      (el) => el.textContent.includes(NOTE) && within(el).queryByRole('button', { name: 'Copy text' }) && within(el).queryByRole('button', { name: 'Dismiss' }),
    );
    expect(block, 'the note in a PreservedText block').toBeTruthy();
    expect(screen.queryAllByDisplayValue(NOTE), 'no Textarea holds the note').toHaveLength(0);
    const again = button(section, /^Send again$/);
    expect(again === null || isDisabled(again)).toBe(true);
    expect(sends('logAction')).toHaveLength(1);
  });

  // @spec UI-PAGE-RECUR-018
  it('discards the note, unshown, when a different user signs in', async () => {
    await open({ record: openCase(), actions: { logAction: [unauthenticated(), ok(loggedCase({ version: 6 }))] } });
    await send({ action: 'logAction', status: 'open', text: NOTE });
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

    expect(bodyHas(NOTE), 'the note is shown nowhere').toBe(false);
    expect(screen.queryAllByDisplayValue(NOTE)).toHaveLength(0);
    expect(sends('logAction')).toHaveLength(1);
  });
});

describe('a case send answered 409 SESSION_USER_CHANGED', () => {
  // @spec UI-PAGE-RECUR-018
  it('shows the browser-switched banner and disables the panel, sending nothing further', async () => {
    await open({ record: openCase(), actions: { logAction: [sessionUserChanged(), ok(loggedCase({ version: 6 }))] } });
    await send({ action: 'logAction', status: 'open', text: NOTE });

    const name = PEOPLE.program_director.name;
    expect(bodyHas(`This browser is now signed in as ${name} (${ROLE_LABELS.program_director}). Reload to continue as ${name}.`)).toBe(true);
    const section = panel();
    const controls = section ? within(section).queryAllByRole('button', { name: /^(Log action|Send again|Retry)$/, hidden: true }) : [];
    expect(controls.every((c) => isDisabled(c)), 'no enabled send control').toBe(true);
    for (const control of controls) fireEvent.click(control);
    await settle(20);
    expect(sends('logAction')).toHaveLength(1);
  });
});

describe('a case send that fails with a retryable failure', () => {
  // @spec UI-PAGE-RECUR-018
  it.each([
    ['503 STORE_BUSY', () => storeBusy(), 0],
    ['503 STORE_WRITE_FAILED', () => replyError(503, 'STORE_WRITE_FAILED', 'The change could not be written. Try again.'), 0],
    ['409 REQUEST_IN_PROGRESS', () => replyError(409, 'REQUEST_IN_PROGRESS', 'This change is still being processed. Try again in a moment.'), 0],
    ['a network error', () => networkError(), 0],
    ['a timeout', () => hang(), ACTION_TIMEOUT_MS + 1],
  ])('after %s offers Retry, keeps the note and never resends by itself', async (_label, failure, waitMs) => {
    await open({ record: openCase(), actions: { logAction: [failure(), ok(loggedCase({ version: 6 }))] } });
    await send({ action: 'logAction', status: 'open', text: NOTE });
    if (waitMs > 0) {
      await act(async () => {
        await advance(waitMs);
      });
      await settle(20);
    }

    expect(noteBox(panelOrFail())).toHaveValue(NOTE);
    const retry = await findRetry();
    expect(retry, 'Retry is offered').not.toBeNull();
    expect(isDisabled(retry)).toBe(false);
    expect(sends('logAction'), 'never resent automatically').toHaveLength(1);
  });
});

describe('a case send answered 503 STORE_UNAVAILABLE', () => {
  // @spec UI-PAGE-RECUR-018
  it('moves the shell to StoreUnavailable, then keeps the note and offers Retry once the store is back, resending nothing by itself', async () => {
    await open({ record: openCase(), actions: { logAction: [replyError(503, 'STORE_UNAVAILABLE', 'The data store is unavailable.'), ok(loggedCase({ version: 6 }))] } });
    await send({ action: 'logAction', status: 'open', text: NOTE });

    expect(bodyHas(STORE_DOWN_TITLE), 'the StoreUnavailable screen').toBe(true);

    page.fake.on('GET', '/api/health', reply(200, { status: 'ok', appVersion: APP_VERSION, reason: null }));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await settle(80);

    expect(bodyHas(STORE_DOWN_TITLE), 'the shell is back').toBe(false);
    expect(noteBox(panelOrFail()), 'the note comes back with the page').toHaveValue(NOTE);
    const retry = await findRetry();
    expect(retry, 'Retry is offered').not.toBeNull();
    expect(isDisabled(retry)).toBe(false);
    expect(sends('logAction'), 'never resent automatically').toHaveLength(1);
  });
});

describe('a case send answered 409 IDEMPOTENCY_CONFLICT', () => {
  // @spec UI-PAGE-RECUR-018, UI-PAGE-INTENT-004, UI-PAGE-RECUR-029
  it('says the change was already sent, keeps the note and sends a new intent on "Send as a new change"', async () => {
    await open({ record: openCase(), actions: { logAction: [idempotencyConflict(), ok(loggedCase({ version: 6 }))] } });
    await send({ action: 'logAction', status: 'open', text: NOTE });

    expect(squash(panelOrFail().textContent)).toContain(squash(ALREADY_SENT));
    expect(noteBox(panelOrFail())).toHaveValue(NOTE);

    await user.click(button(panelOrFail(), /^Send as a new change$/));
    await settle(40);

    const [first, second] = sends('logAction');
    expect(second, 'the new intent').toBeDefined();
    expect(keyOf(second)).toMatch(/^[0-9a-f-]{36}$/i);
    expect(keyOf(second)).not.toBe(keyOf(first));
    expect(second.body).toEqual({ baseVersion: 5, note: NOTE });
  });
});

describe('a case send answered 500', () => {
  // @spec UI-PAGE-RECUR-018
  it.each([
    ['INTEGRITY_VIOLATION', INTEGRITY_MESSAGE],
    ['INTERNAL_ERROR', INTERNAL_MESSAGE],
  ])('after %s shows the server message with "Nothing was saved." in a danger banner in the panel and keeps the note', async (code, message) => {
    await open({ record: openCase(), actions: { logAction: replyError(500, code, message) } });
    await send({ action: 'logAction', status: 'open', text: NOTE });

    const text = squash(panelOrFail().textContent);
    expect(text).toContain(squash(message));
    expect(text).toContain(squash(NOTHING_SAVED));
    // The smallest element of the panel holding both the message and the nothing-saved statement sits in a danger (alert) banner.
    const holders = [...panelOrFail().querySelectorAll('*')].filter((el) => (el.textContent ?? '').includes(message) && (el.textContent ?? '').includes(NOTHING_SAVED));
    const danger = holders.find((el) => !holders.some((other) => other !== el && el.contains(other)));
    expect(danger, 'one element holds the message and the nothing-saved statement').toBeDefined();
    expect(danger.closest('[role="alert"]'), 'a danger (alert) banner').not.toBeNull();
    expect(noteBox(panelOrFail())).toHaveValue(NOTE);
  });
});

describe('the request ID of a failed case send', () => {
  // @spec UI-PAGE-RECUR-018
  it.each([
    ['IDEMPOTENCY_CONFLICT', () => idempotencyConflict('req-case-idem'), 'req-case-idem'],
    ['STORE_BUSY', () => storeBusy('req-case-busy'), 'req-case-busy'],
    ['INTEGRITY_VIOLATION', () => replyError(500, 'INTEGRITY_VIOLATION', INTEGRITY_MESSAGE, { requestId: 'req-case-integrity' }), 'req-case-integrity'],
    ['INTERNAL_ERROR', () => replyError(500, 'INTERNAL_ERROR', INTERNAL_MESSAGE, { requestId: 'req-case-internal' }), 'req-case-internal'],
  ])('offers the request ID of %s with Copy request ID in the panel', async (_label, answer, requestId) => {
    await open({ record: openCase(), actions: { logAction: answer() } });
    // After userEvent.setup(), which replaces navigator.clipboard with its own stub.
    const clipboard = stubClipboard();
    try {
      await send({ action: 'logAction', status: 'open', text: NOTE });

      const copy = button(panelOrFail(), /Copy request ID/);
      expect(copy, 'a Copy request ID button inside the case action panel').not.toBeNull();
      fireEvent.click(copy);
      await settle(10);
      expect(clipboard.writeText).toHaveBeenCalledWith(requestId);
    } finally {
      clipboard.restore();
    }
  });
});

// ---------------------------------------------------------------------------
// RECUR-TIER-012: the client never writes a recurrence case

describe('the writes of the case page', () => {
  const ACTION_WRITE = new RegExp(`^/api/recurrence-cases/${escapeRe(CASE_ID)}/actions/(${CASE_ACTIONS.join('|')})$`);

  /** Every request that is neither a GET nor a POST query (`/queries/`). */
  function writes() {
    return page.fake.requests.filter((r) => r.method !== 'GET' && !(r.method === 'POST' && /\/queries\//.test(r.path)));
  }

  function expectOnlyActionWrites(count) {
    const all = writes();
    expect(all.filter((r) => !(r.method === 'POST' && ACTION_WRITE.test(r.path))).map((r) => `${r.method} ${r.path}`), 'no write but a case action POST').toEqual([]);
    expect(all.filter((r) => ['PUT', 'PATCH', 'DELETE'].includes(r.method)), 'no PUT, PATCH or DELETE').toEqual([]);
    expect(all.filter((r) => r.path === '/api/recurrence-cases' || r.path === `/api/recurrence-cases/${CASE_ID}`), 'no write to the case itself').toEqual([]);
    expect(all).toHaveLength(count);
  }

  // @spec RECUR-TIER-012
  it('as a QA Lead routing, adding a note and lowering a held requirement, writes only the action POSTs', async () => {
    const routed = heldCase({ version: 6, allowedActions: [LOG, LOWER] });
    await open({
      record: loggedCase(),
      actions: {
        route: ok(routed),
        logAction: ok(heldCase({ version: 7, allowedActions: [LOG, LOWER] })),
        confirmLowerTier: ok(heldCase({ version: 8, allowedActions: [LOG], requiredActionKey: 'targeted_coaching', computedActionKey: 'targeted_coaching' })),
      },
    });

    await send({ action: 'route', status: 'action_logged', text: ROUTE_NOTE });
    await send({ action: 'logAction', status: 'routed', text: SECOND_NOTE });
    await send({ action: 'confirmLowerTier', status: 'routed', text: REASON });

    expect(sends('route')).toHaveLength(1);
    expect(sends('logAction')).toHaveLength(1);
    expect(sends('confirmLowerTier')).toHaveLength(1);
    expectOnlyActionWrites(3);
  });

  // @spec RECUR-TIER-012
  it('as an Operational Lead logging completion evidence, writes only the action POST', async () => {
    await open({ role: 'ops_lead', record: routedCase(), actions: { logAction: ok(routedCase({ version: 6 })) } });

    await send({ action: 'logAction', role: 'ops_lead', status: 'routed', text: EVIDENCE });

    expect(sends('logAction')).toHaveLength(1);
    expectOnlyActionWrites(1);
  });

  // @spec RECUR-TIER-012
  it('as a Program Director reading a case, writes nothing', async () => {
    await open({ role: 'program_director', record: routedCase({ allowedActions: [] }) });
    await settle(40);

    expect(panel()).toBeNull();
    expectOnlyActionWrites(0);
  });
});
