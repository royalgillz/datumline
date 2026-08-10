// App-level tests for the state-code and conflict results of the recurrence
// case action panel (build slice 8, sub-slice 8, area A5):
// src/recurrence/CaseActionPanel.jsx on src/recurrence/RecurrenceCasePage.jsx
// at #/recurrence/{id}, with the case context of the shared result handler
// src/evaluation/actionResults.js (decision G184).
//
// Covered here: `409 ROUTING_NOT_REQUIRED`, `ROUTING_REQUIRED`,
// `COMPLETION_EVIDENCE_REQUIRED`, `REQUIRED_ACTION_NOT_HELD`, `STALE_VERSION`
// and `INVALID_TRANSITION` on a case action. Each keeps the drafted note or
// reason; the page re-reads GET /api/recurrence-cases/{id} and takes the read
// (`error.details.latest` carries no `allowedActions`, DATA-API-041, so it is
// used only when the read fails or is older, as UI-PAGE-ERR-048 does for an
// evaluation); an inline Banner on
// the case panel shows `error.message` followed by "Now available: {labels}"
// from the refreshed `allowedActions`, or "No action is available on this
// case now." when it is empty. There is no conflict dialog on the case page
// and the action is never retried by itself. The chosen action is kept
// while the refreshed case still serves it; once it is withdrawn the panel
// selects nothing, even with one action left (a single action is preselected
// only when the panel first opens), and shows the typed text in a
// PreservedText block under "{action label} is no longer available."
// (UI-PAGE-RECUR-020, 033). When the shown case is `details.latest` (the
// re-read failed or was older), its actions are unknown: the panel says "The
// actions on this case could not be loaded." with a Retry that re-reads the
// case, and any later read replaces the fallback whatever its version
// (RECUR-UI-015, UI-PAGE-RECUR-031, 032).
//
// Staged under tests/_pending/slice8/unit/recurrence/; the slice-8 pre-flight
// moves it to tests/unit/recurrence/, so the relative imports below are
// written for that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md
// (Recurrence Case Page: results paragraph), docs/intent/recurrence/
// recurrence-design.md (Human Actions and API: the check table and its
// `details`; States the UI Must Represent) and decisions G181 (the status-
// aware `logAction` label), G184 (the panel: section `case-actions`, a
// RadioGroup of action cards, one Textarea "Note", "Note (optional)" or
// "Reason", a primary button named by the action label, the ConfirmDialog of
// Route, Resolve and Lower requirement) and G185 (no conflict dialog;
// INVALID_TRANSITION joins UI-PAGE-RECUR-019 to 021 in the pre-flight, markers
// kept; the inline message wording) in docs/research/slice8/decisions-8.md.
// The labels in "Now available" are read through UI-DS's `label` with the
// reader's role and the refreshed case's status, so this file follows the
// G181 entry the label tests of area A1 pin down.
//
// Detail no design fixes: the separator between the labels after "Now
// available:" (only presence and absence of each label are asserted).
//
// The App is the black box (tests/helpers/ui/recurrence-case-fixtures.js
// openCasePage); each test scripts POST
// /api/recurrence-cases/{id}/actions/{action} on the fake API. Every
// scenario stores the latest case as the server's before answering the
// 409, so the GET that follows reads it; a `details.latest` scenario also
// sends the undecorated case in the error, as DATA does.
//
// Vitest project 'ui' (jsdom). Test data only: every name, note and ID is
// fictional.

import { act, fireEvent, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ACTION_LABELS, CASE_STATUS_LABELS, REQUIRED_ACTION_LABELS, label } from '../../../src/ui/labels.js';
import { guardDialog } from '../helpers/scoring-fixtures.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { replyError } from '../../helpers/server/boot-fake-api.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import { bannerContaining, pageHeader, squash } from '../../helpers/ui/evaluation-projections.js';
import { ulidId } from '../../helpers/ui/work-item-fixtures.js';
import {
  AT,
  CASE_ID,
  CN_NAME,
  FLAG,
  LOG,
  LOWER,
  OCCURRENCES,
  PEOPLE,
  RESOLVE,
  ROUTE,
  caseRecord,
  caseSection,
  closeCasePage,
  heldCase,
  historyCase,
  openCasePage,
} from '../../helpers/ui/recurrence-case-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const NOTE = 'Coaching session held on booking the follow-up call.';
const REASON = 'Count dropped after a correction; coaching is enough now.';
const OTHER_LEAD_NOTE = 'Second QA Lead checked the booking script with the navigator.';
const EVIDENCE_NOTE = 'Retraining module completed and signed off by Operations.';
const NONE_AVAILABLE = 'No action is available on this case now.';
const ACTIONS_UNKNOWN = 'The actions on this case could not be loaded.';

const MESSAGES = Object.freeze({
  ROUTING_NOT_REQUIRED: 'This case no longer requires routing to leadership.',
  ROUTING_REQUIRED: 'This tier must be routed to Operations leadership before it can be resolved.',
  COMPLETION_EVIDENCE_REQUIRED: 'Completion evidence from an Operational Lead is needed before this case can be resolved.',
  REQUIRED_ACTION_NOT_HELD: 'The required action is no longer held above what the count supports.',
  STALE_VERSION: `${CASE_ID} was changed by someone else. Reload to see the latest version.`,
  INVALID_TRANSITION: 'This action is not available from the case status now.',
});

// The Banner shows RECUR's state-code messages as sent, and for STALE_VERSION and INVALID_TRANSITION the
// client sentence naming the case by its label (evaluation-page Case action results, "Case conflict message").
const CHANGED = `${CN_NAME} · ${FLAG.code} changed while you were working.`;
const SHOWN = Object.freeze({ ...MESSAGES, STALE_VERSION: CHANGED, INVALID_TRANSITION: CHANGED });

const tier = (key) => label(REQUIRED_ACTION_LABELS, key);
const actionText = (action, role, status) => label(ACTION_LABELS, action, { role, status });
const actionPath = (action) => `/api/recurrence-cases/${CASE_ID}/actions/${action}`;

let page;

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeCasePage();
  page = undefined;
});

// ---------------------------------------------------------------------------
// Driving the panel

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function panel() {
  const found = caseSection('case-actions');
  expect(found, 'the case action panel (#case-actions)').not.toBeNull();
  return found;
}

function actionRadio(text) {
  return within(panel()).queryByRole('radio', { name: new RegExp(`^${escapeRegExp(text)}`) });
}

function isChecked(radio) {
  return radio?.getAttribute('aria-checked') === 'true' || radio?.checked === true;
}

async function click(element) {
  expect(element).toBeTruthy();
  await act(async () => {
    fireEvent.click(element);
  });
  await settle(40);
}

/** Choose the action card named `text` unless it is already selected (a single action is preselected). */
async function choose(text) {
  const radio = actionRadio(text);
  if (radio && !isChecked(radio)) await click(radio);
}

/** Type into the panel's one Textarea ("Note", "Note (optional)" or "Reason"). */
async function draft(value) {
  const box = within(panel()).getByRole('textbox', { name: /^(Note|Reason)/ });
  await act(async () => {
    fireEvent.change(box, { target: { value } });
  });
  await settle(10);
}

/** The open confirmation (ConfirmDialog is a Radix AlertDialog), or null. */
function confirmation() {
  return document.querySelector('[role="alertdialog"]') ?? document.querySelector('[role="dialog"]');
}

/** Press the panel's primary button named `text`, and confirm when a ConfirmDialog opens (Route, Resolve, Lower requirement). */
async function send(text) {
  const button = within(panel())
    .getAllByRole('button', { name: text })
    .find((b) => !b.disabled && b.getAttribute('aria-disabled') !== 'true');
  await click(button);
  const dialog = confirmation();
  if (dialog) {
    const buttons = within(dialog).getAllByRole('button').filter((b) => squash(b.textContent) !== squash('Cancel'));
    const confirm = buttons.find((b) => squash(b.textContent) === squash(text)) ?? buttons[0];
    await click(confirm);
  }
}

// ---------------------------------------------------------------------------
// The scenario runner

/**
 * Open the case page as `role` on `before`, choose `action`, type `text`,
 * send, and answer the POST with `409 {code}`. The server stores `latest`.
 * With `latestIn: 'details'` the error also carries `details.latest`, the
 * case as DATA sends it there: projected, without the computed
 * `allowedActions` and `policyRevision` (DATA-API-041); with
 * `latestIn: 'refetch'` the error has no `details.latest`.
 */
async function run({ role = 'qa_lead', before, action, text, code, details = {}, latest, latestIn, readAfter = latest }) {
  page = await openCasePage({ role, record: before });
  const sentLabel = actionText(action, role, before.status);
  await choose(sentLabel);
  await draft(text);

  page.fake.on('POST', actionPath(action), () => {
    // `readAfter`: what the GET after the 409 answers; 'fails' answers it once with 503 STORE_BUSY.
    if (readAfter === 'fails') page.server.queues.set(CASE_ID, [replyError(503, 'STORE_BUSY', 'The data store is busy. Try again in a moment.')]);
    else page.server.cases.set(CASE_ID, readAfter);
    const { allowedActions: _actions, policyRevision: _revision, ...undecorated } = latest;
    const sentDetails = latestIn === 'details' ? { ...details, latest: undecorated } : details;
    return replyError(409, code, MESSAGES[code], sentDetails);
  });

  const readsBefore = page.caseRequests().length;
  await send(sentLabel);
  await settle(40);

  expect(page.fake.requestsTo('POST', actionPath(action)), 'the action was sent once and never retried by itself').toHaveLength(1);
  return { sentLabel, readsBefore, readsAfter: page.caseRequests().length };
}

/** No conflict dialog on the case page (G185). */
function expectNoConflictDialog() {
  const dialogs = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')];
  for (const dialog of dialogs) {
    expect(squash(dialog.textContent)).not.toContain(squash('changed while you were working'));
  }
  const reviewLatest = [...document.querySelectorAll('button')].filter((b) => squash(b.textContent) === squash('Review latest'));
  expect(reviewLatest, 'no Review latest control').toHaveLength(0);
}

/**
 * The inline message: `error.message`, then "Now available: {labels}" for
 * the refreshed case's actions, or the no-action sentence. Returns the banner.
 */
function expectInlineMessage(code, { role, latest, gone = [] }) {
  const banner = bannerContaining(SHOWN[code]);
  expect(banner, `a banner holding the ${code} message`).not.toBeNull();
  const text = squash(banner.textContent);
  const messageAt = text.indexOf(squash(SHOWN[code]));
  if (SHOWN[code] !== MESSAGES[code]) {
    expect(text, 'the server message is not shown').not.toContain(squash(MESSAGES[code]));
    expect(text, 'the Banner never names the stored case ID').not.toContain(CASE_ID);
    expect(text, 'the page has already re-read the case').not.toContain(squash('Reload'));
  }
  expect(caseSection('case-actions')?.contains(banner), 'the message is inline on the case panel').toBe(true);

  if ((latest.allowedActions ?? []).length === 0) {
    expect(text).toContain(squash(NONE_AVAILABLE));
    expect(text.indexOf(squash(NONE_AVAILABLE))).toBeGreaterThan(messageAt);
    expect(text).not.toContain(squash('Now available:'));
    return banner;
  }

  const availableAt = text.indexOf(squash('Now available:'));
  expect(availableAt, '"Now available:" follows the message').toBeGreaterThan(messageAt);
  const tail = text.slice(availableAt + squash('Now available:').length);
  for (const entry of latest.allowedActions) {
    const name = actionText(entry.action, role, latest.status);
    expect(tail, `"${name}" is listed as available`).toContain(squash(name));
  }
  for (const name of gone) expect(tail, `"${name}" is no longer listed`).not.toContain(squash(name));
  expect(text).not.toContain(squash(NONE_AVAILABLE));
  return banner;
}

/** The drafted text is still in the panel's Textarea, so the user can continue. */
function expectNoteKeptInPanel(text) {
  const values = within(panel())
    .getAllByRole('textbox')
    .map((el) => el.value);
  expect(values, 'the drafted text is kept').toContain(text);
}

/** With no action left the panel stays and keeps the drafted text in a PreservedText block (Copy text and Dismiss). */
function expectNoteKeptOnPage(text) {
  const section = caseSection('case-actions');
  expect(section, 'the panel stays mounted').not.toBeNull();
  const block = [...section.querySelectorAll('*')].find(
    (el) => el.textContent.includes(text) && within(el).queryByRole('button', { name: 'Copy text' }) && within(el).queryByRole('button', { name: 'Dismiss' }),
  );
  expect(block, 'the drafted text is kept in a PreservedText block in the panel').toBeTruthy();
}

/**
 * The chosen action was withdrawn: nothing is selected (even with one action left), no Textarea holds the typed
 * text, the panel says "{action label} is no longer available." and keeps the text in a PreservedText block.
 */
function expectWithdrawn(text, actionName) {
  expectNoteKeptOnPage(text);
  expect(squash(panel().textContent)).toContain(squash(`${actionName} is no longer available.`));
  const values = within(panel())
    .queryAllByRole('textbox')
    .map((el) => el.value);
  expect(values, 'no Textarea holds the withdrawn text, so it cannot be sent for another action').not.toContain(text);
  expect(within(panel()).queryAllByRole('radio').some(isChecked), 'nothing is selected after the withdrawal').toBe(false);
}

function summaryText() {
  return squash(caseSection('summary')?.textContent);
}

function actionLogText() {
  return squash(caseSection('action-log')?.textContent);
}

// ---------------------------------------------------------------------------
// Cases

const QA_LEAD = PEOPLE.qa_lead;

let entrySeq = 900;

/** An action log entry after every fixture instant (06:00Z on 2026-10-06). */
function logEntry(note, by, type = 'action', atIso = '2026-10-06T06:00:00.000Z') {
  entrySeq += 1;
  return { id: ulidId('RCE', entrySeq), type, note, byUserId: by.id, byRole: by.role, atIso, episode: 1 };
}

/** action_logged at Targeted Coaching (not a routing tier), two occurrences. */
function loggedTargeted(options = {}) {
  return caseRecord('action_logged', {
    occurrences: OCCURRENCES.slice(0, 2),
    requiredActionKey: 'targeted_coaching',
    computedActionKey: 'targeted_coaching',
    ...options,
  });
}

// ---------------------------------------------------------------------------

describe("RECUR's state codes on a case action, the case re-fetched (no details.latest)", () => {
  // @spec UI-PAGE-RECUR-019, UI-PAGE-RECUR-020, UI-PAGE-RECUR-021, RECUR-UI-014, RECUR-UI-015
  it('409 ROUTING_NOT_REQUIRED on Route to leadership: keeps the note, re-fetches, and lists the actions now valid', async () => {
    const before = caseRecord('action_logged', { allowedActions: [LOG, ROUTE] });
    const latest = loggedTargeted({ version: 6, allowedActions: [LOG, RESOLVE] });
    const routeLabel = actionText('route', 'qa_lead', before.status);

    const { readsBefore, readsAfter } = await run({
      before,
      action: 'route',
      text: NOTE,
      code: 'ROUTING_NOT_REQUIRED',
      details: { requiredActionKey: 'targeted_coaching' },
      latest,
      latestIn: 'refetch',
    });

    expect(readsAfter, 'the case is re-fetched').toBeGreaterThan(readsBefore);
    expect(summaryText()).toContain(squash(`Required: ${tier('targeted_coaching')}`));
    expectWithdrawn(NOTE, routeLabel);
    expectInlineMessage('ROUTING_NOT_REQUIRED', { role: 'qa_lead', latest, gone: [routeLabel] });
    expect(actionRadio(routeLabel), 'Route to leadership is no longer offered').toBeNull();
    expectNoConflictDialog();
  });

  // @spec UI-PAGE-RECUR-019, UI-PAGE-RECUR-020, UI-PAGE-RECUR-021, RECUR-UI-014, RECUR-UI-015
  it('409 ROUTING_REQUIRED on Resolve: keeps the note, re-fetches, and offers Route to leadership', async () => {
    const before = loggedTargeted({ allowedActions: [LOG, RESOLVE] });
    const latest = caseRecord('action_logged', { version: 6, allowedActions: [LOG, ROUTE] });
    const resolveLabel = actionText('resolve', 'qa_lead', before.status);

    const { readsBefore, readsAfter } = await run({
      before,
      action: 'resolve',
      text: NOTE,
      code: 'ROUTING_REQUIRED',
      details: { requiredActionKey: 'formal_retraining' },
      latest,
      latestIn: 'refetch',
    });

    expect(readsAfter, 'the case is re-fetched').toBeGreaterThan(readsBefore);
    expect(summaryText()).toContain(squash(`Required: ${tier('formal_retraining')}`));
    expectWithdrawn(NOTE, resolveLabel);
    expectInlineMessage('ROUTING_REQUIRED', { role: 'qa_lead', latest, gone: [resolveLabel] });
    expect(actionRadio(resolveLabel), 'Resolve is no longer offered').toBeNull();
    expectNoConflictDialog();
  });

  // @spec UI-PAGE-RECUR-019, UI-PAGE-RECUR-020, UI-PAGE-RECUR-021, UI-PAGE-RECUR-033, RECUR-UI-014, RECUR-UI-015
  it('409 COMPLETION_EVIDENCE_REQUIRED on Resolve of a routed case: keeps the note, re-fetches, and offers only the note', async () => {
    const before = caseRecord('routed', { allowedActions: [LOG, RESOLVE] });
    const base = caseRecord('routed', { version: 6, allowedActions: [LOG] });
    const latest = { ...base, actionLog: [...base.actionLog, logEntry(OTHER_LEAD_NOTE, QA_LEAD)] };
    const resolveLabel = actionText('resolve', 'qa_lead', before.status);

    const { readsBefore, readsAfter } = await run({
      before,
      action: 'resolve',
      text: NOTE,
      code: 'COMPLETION_EVIDENCE_REQUIRED',
      details: { evidenceCutoffIso: AT.routed },
      latest,
      latestIn: 'refetch',
    });

    expect(readsAfter, 'the case is re-fetched').toBeGreaterThan(readsBefore);
    expect(actionLogText(), 'the action log shows the re-fetched case').toContain(squash(OTHER_LEAD_NOTE));
    expectWithdrawn(NOTE, resolveLabel);
    expectInlineMessage('COMPLETION_EVIDENCE_REQUIRED', { role: 'qa_lead', latest, gone: [resolveLabel] });
    expect(actionRadio(resolveLabel), 'Resolve is no longer offered').toBeNull();
    // The one action left is offered but not preselected, so the Resolve text cannot go out as a note in one click.
    const addNote = actionRadio(actionText('logAction', 'qa_lead', 'routed'));
    expect(addNote, 'Add note is still offered').not.toBeNull();
    expect(isChecked(addNote)).toBe(false);
    expect(within(panel()).queryByRole('button', { name: 'Add note' }), 'no Add note send button until the user chooses it').toBeNull();
    expectNoConflictDialog();
  });

  // @spec UI-PAGE-RECUR-019, UI-PAGE-RECUR-020, UI-PAGE-RECUR-021, UI-PAGE-RECUR-033, RECUR-UI-014, RECUR-UI-015
  it('409 REQUIRED_ACTION_NOT_HELD on Lower requirement: keeps the reason, re-fetches, and drops Lower requirement', async () => {
    const before = heldCase({ allowedActions: [LOG, LOWER] });
    const latest = caseRecord('routed', { version: 6, allowedActions: [LOG] });
    const lowerLabel = actionText('confirmLowerTier', 'qa_lead', before.status);

    // The held case shows what the count supports; the re-fetched case is no longer held.
    const { readsBefore, readsAfter } = await run({
      before,
      action: 'confirmLowerTier',
      text: REASON,
      code: 'REQUIRED_ACTION_NOT_HELD',
      details: { requiredActionKey: 'formal_retraining', computedActionKey: 'formal_retraining' },
      latest,
      latestIn: 'refetch',
    });

    expect(readsAfter, 'the case is re-fetched').toBeGreaterThan(readsBefore);
    expect(summaryText(), 'the refreshed case is not held').not.toContain(squash('Current count supports'));
    expectWithdrawn(REASON, lowerLabel);
    expectInlineMessage('REQUIRED_ACTION_NOT_HELD', { role: 'qa_lead', latest, gone: [lowerLabel] });
    expect(actionRadio(lowerLabel), 'Lower requirement is no longer offered').toBeNull();
    expectNoConflictDialog();
  });
});

describe('409 STALE_VERSION on a case action', () => {
  // @spec UI-PAGE-RECUR-019, UI-PAGE-RECUR-020, UI-PAGE-RECUR-021, RECUR-UI-014, RECUR-UI-015
  // details.latest carries no allowedActions (DATA-API-041), so the page re-reads the case as UI-PAGE-ERR-048 does.
  it('re-reads the case although details.latest is present, shows the read, keeps the note and the still-served selection', async () => {
    const before = caseRecord('action_logged', { allowedActions: [LOG, ROUTE] });
    const base = caseRecord('action_logged', { version: 6, allowedActions: [LOG, ROUTE] });
    const latest = { ...base, actionLog: [...base.actionLog, logEntry(OTHER_LEAD_NOTE, QA_LEAD)] };
    const routeLabel = actionText('route', 'qa_lead', before.status);

    const { readsBefore, readsAfter } = await run({
      before,
      action: 'route',
      text: NOTE,
      code: 'STALE_VERSION',
      details: { baseVersion: 5, version: 6 },
      latest,
      latestIn: 'details',
    });

    expect(readsAfter, 'the case is re-read even with details.latest present').toBeGreaterThan(readsBefore);
    expect(actionLogText(), 'the page shows the re-read case').toContain(squash(OTHER_LEAD_NOTE));
    expectNoteKeptInPanel(NOTE);
    expectInlineMessage('STALE_VERSION', { role: 'qa_lead', latest });
    expect(isChecked(actionRadio(routeLabel)), 'Route to leadership stays selected while still served').toBe(true);
    expectNoConflictDialog();
  });

  // @spec UI-PAGE-RECUR-019, UI-PAGE-RECUR-020, UI-PAGE-RECUR-021, RECUR-UI-014, RECUR-UI-015
  it('re-fetches the case when details.latest is absent, keeps the reason and the still-served selection', async () => {
    const before = heldCase({ allowedActions: [LOG, LOWER] });
    const base = heldCase({ version: 6, allowedActions: [LOG, RESOLVE, LOWER] });
    const latest = { ...base, actionLog: [...base.actionLog, logEntry(EVIDENCE_NOTE, PEOPLE.ops_lead, 'completion_evidence')] };
    const lowerLabel = actionText('confirmLowerTier', 'qa_lead', before.status);

    const { readsBefore, readsAfter } = await run({
      before,
      action: 'confirmLowerTier',
      text: REASON,
      code: 'STALE_VERSION',
      details: { baseVersion: 5, version: 6 },
      latest,
      latestIn: 'refetch',
    });

    expect(readsAfter, 'the case is re-fetched').toBeGreaterThan(readsBefore);
    expect(actionLogText(), 'the action log shows the re-fetched case').toContain(squash(EVIDENCE_NOTE));
    expectNoteKeptInPanel(REASON);
    expectInlineMessage('STALE_VERSION', { role: 'qa_lead', latest });
    expect(isChecked(actionRadio(lowerLabel)), 'Lower requirement stays selected while still served').toBe(true);
    expectNoConflictDialog();
  });
});

describe('409 STALE_VERSION when the re-read cannot be used', () => {
  // The case as details.latest carries it: undecorated, with an action log entry only it holds.
  function staleLatest() {
    const base = caseRecord('action_logged', { version: 7, allowedActions: [LOG, ROUTE] });
    return { ...base, actionLog: [...base.actionLog, logEntry(OTHER_LEAD_NOTE, QA_LEAD)] };
  }

  /**
   * details.latest has no allowedActions (DATA-API-041): the actions are unknown, not absent. The panel says they
   * could not be loaded, with a Retry, never "No action is available", and keeps the note editable.
   */
  function expectDetailsLatestShown() {
    expect(actionLogText(), 'the page shows details.latest').toContain(squash(OTHER_LEAD_NOTE));
    const banner = bannerContaining(SHOWN.STALE_VERSION);
    expect(banner, 'the STALE_VERSION message inline').not.toBeNull();
    expect(panel().contains(banner)).toBe(true);
    const text = squash(banner.textContent);
    expect(text).toContain(squash(ACTIONS_UNKNOWN));
    expect(text).not.toContain(squash(NONE_AVAILABLE));
    expect(text).not.toContain(squash('Now available:'));
    expect(within(banner).queryByRole('button', { name: 'Retry' }), 'a Retry that re-reads the case').not.toBeNull();
    expectNoteKeptInPanel(NOTE);
    expectNoConflictDialog();
  }

  /** The panel's Retry re-reads the case; that read replaces details.latest even at the same version. */
  async function retryAndExpectActions() {
    const routeLabel = actionText('route', 'qa_lead', 'action_logged');
    const read = staleLatest();
    page.server.cases.set(CASE_ID, read);
    const reads = page.caseRequests().length;
    await click(within(bannerContaining(SHOWN.STALE_VERSION)).getByRole('button', { name: 'Retry' }));

    expect(page.caseRequests().length, 'Retry re-read the case').toBeGreaterThan(reads);
    expect(squash(panel().textContent)).not.toContain(squash(ACTIONS_UNKNOWN));
    expectInlineMessage('STALE_VERSION', { role: 'qa_lead', latest: read });
    expect(isChecked(actionRadio(routeLabel)), 'the chosen action, still served, stays chosen').toBe(true);
    expectNoteKeptInPanel(NOTE);
  }

  // @spec UI-PAGE-RECUR-020, UI-PAGE-RECUR-021, UI-PAGE-RECUR-031, UI-PAGE-RECUR-032, RECUR-UI-015
  it('shows details.latest when the re-read fails, says the actions could not be loaded, and Retry restores them', async () => {
    const before = caseRecord('action_logged', { allowedActions: [LOG, ROUTE] });

    const { readsBefore, readsAfter } = await run({
      before,
      action: 'route',
      text: NOTE,
      code: 'STALE_VERSION',
      details: { baseVersion: 5, version: 7 },
      latest: staleLatest(),
      latestIn: 'details',
      readAfter: 'fails',
    });

    expect(readsAfter, 'the case is re-read first').toBeGreaterThan(readsBefore);
    expectDetailsLatestShown();
    await retryAndExpectActions();
  });

  // @spec UI-PAGE-RECUR-020, UI-PAGE-RECUR-021, UI-PAGE-RECUR-031, UI-PAGE-RECUR-032, RECUR-UI-015
  it('shows details.latest when the re-read answers a lower version, and a later read of the same version replaces it', async () => {
    const before = caseRecord('action_logged', { allowedActions: [LOG, ROUTE] });
    const older = caseRecord('action_logged', { version: 6, allowedActions: [LOG, ROUTE] });

    const { readsBefore, readsAfter } = await run({
      before,
      action: 'route',
      text: NOTE,
      code: 'STALE_VERSION',
      details: { baseVersion: 5, version: 7 },
      latest: staleLatest(),
      latestIn: 'details',
      readAfter: older,
    });

    expect(readsAfter, 'the case is re-read first').toBeGreaterThan(readsBefore);
    expectDetailsLatestShown();
    await retryAndExpectActions();
  });
});

describe('a RECUR state code after another change to the case', () => {
  // RECUR's state codes carry no details.latest (RECUR check table), so the page always re-reads.
  // @spec UI-PAGE-RECUR-019, UI-PAGE-RECUR-020, UI-PAGE-RECUR-021, RECUR-UI-014, RECUR-UI-015
  it('409 ROUTING_NOT_REQUIRED after the tier dropped: re-reads the case and shows the lowered requirement', async () => {
    const before = caseRecord('action_logged', { allowedActions: [LOG, ROUTE] });
    const latest = loggedTargeted({ version: 6, allowedActions: [LOG, RESOLVE] });
    const routeLabel = actionText('route', 'qa_lead', before.status);

    const { readsBefore, readsAfter } = await run({
      before,
      action: 'route',
      text: NOTE,
      code: 'ROUTING_NOT_REQUIRED',
      details: { requiredActionKey: 'targeted_coaching' },
      latest,
      latestIn: 'refetch',
    });

    expect(readsAfter, 'the case is re-fetched').toBeGreaterThan(readsBefore);
    expect(summaryText(), 'the page shows the re-read case').toContain(squash(`Required: ${tier('targeted_coaching')}`));
    expectWithdrawn(NOTE, routeLabel);
    expectInlineMessage('ROUTING_NOT_REQUIRED', { role: 'qa_lead', latest, gone: [routeLabel] });
    expectNoConflictDialog();
  });
});

describe('409 INVALID_TRANSITION on a case action (inline, as G185 adds it to UI-PAGE-RECUR-019 to 021)', () => {
  // @spec UI-PAGE-RECUR-019, UI-PAGE-RECUR-020, UI-PAGE-RECUR-021, RECUR-UI-014, RECUR-UI-015
  it('QA Lead, Resolve after the case dropped below threshold: keeps the note, re-fetches, and says no action is available', async () => {
    const before = loggedTargeted({ allowedActions: [LOG, RESOLVE] });
    const latest = caseRecord('adjusted_below_threshold', { version: 6, allowedActions: [] });

    const { readsBefore, readsAfter } = await run({
      before,
      action: 'resolve',
      text: NOTE,
      code: 'INVALID_TRANSITION',
      details: { status: 'adjusted_below_threshold', version: 6, allowedFrom: ['action_logged', 'routed'] },
      latest,
      latestIn: 'refetch',
    });

    expect(readsAfter, 'the case is re-fetched').toBeGreaterThan(readsBefore);
    expect(squash(pageHeader()?.textContent)).toContain(squash(label(CASE_STATUS_LABELS, 'adjusted_below_threshold')));
    expectNoteKeptOnPage(NOTE);
    expectInlineMessage('INVALID_TRANSITION', { role: 'qa_lead', latest });
    expectNoConflictDialog();
  });

  // @spec UI-PAGE-RECUR-019, UI-PAGE-RECUR-020, UI-PAGE-RECUR-021, RECUR-UI-014, RECUR-UI-015
  it('Operational Lead, Log completion evidence after the case left routed: keeps the note, re-fetches, and says no action is available', async () => {
    const before = caseRecord('routed', { allowedActions: [LOG] });
    const latest = historyCase({ version: 6, allowedActions: [] });
    expect(actionText('logAction', 'ops_lead', 'routed')).toBe('Log completion evidence');

    const { readsBefore, readsAfter } = await run({
      role: 'ops_lead',
      before,
      action: 'logAction',
      text: EVIDENCE_NOTE,
      code: 'INVALID_TRANSITION',
      details: { status: 'resolved', version: 6, allowedFrom: ['routed'] },
      latest,
      latestIn: 'refetch',
    });

    expect(readsAfter, 'the case is re-fetched').toBeGreaterThan(readsBefore);
    expect(squash(pageHeader()?.textContent)).toContain(squash(label(CASE_STATUS_LABELS, 'resolved')));
    expectNoteKeptOnPage(EVIDENCE_NOTE);
    expectInlineMessage('INVALID_TRANSITION', { role: 'ops_lead', latest });
    expectNoConflictDialog();
  });
});

describe('the preserved text of a withdrawn action when that action is offered again', () => {
  // The preserved text keeps a guard registration of its own (evaluation-page Case action results, Decisions row
  // "Guard ID of a withdrawn action's preserved text"), so choosing the same action again never replaces it.
  // @spec UI-PAGE-RECUR-039
  it('a move away still asks for the preserved Route note after Route is offered again and chosen, and lists both texts once a new note is typed', async () => {
    const before = caseRecord('action_logged', { allowedActions: [LOG, ROUTE] });
    const latest = loggedTargeted({ version: 6, allowedActions: [LOG, RESOLVE] });
    const { sentLabel: routeLabel } = await run({
      before,
      action: 'route',
      text: NOTE,
      code: 'ROUTING_NOT_REQUIRED',
      details: { requiredActionKey: 'targeted_coaching' },
      latest,
      latestIn: 'refetch',
    });
    expectWithdrawn(NOTE, routeLabel);

    // A live change serves Route again while the preserved block still shows; the user chooses it.
    await page.replaceCase(caseRecord('action_logged', { version: 7, allowedActions: [LOG, ROUTE] }));
    await choose(routeLabel);
    expect(isChecked(actionRadio(routeLabel)), 'Route to leadership is chosen again').toBe(true);
    expectNoteKeptOnPage(NOTE);

    const guardLabel = `${CN_NAME} · ${FLAG.code}: ${routeLabel}`;
    // The unsaved-changes dialog names each dirty form in one sentence (UI-NAV-DIRTY-004).
    const dialogText = () => squash(guardDialog()?.textContent);
    const stay = async () => {
      await act(async () => {
        fireEvent.click(within(guardDialog()).getByRole('button', { name: 'Stay' }));
      });
      await settle(20);
    };

    // The reselected Route Textarea is empty: only the preserved text is dirty.
    await page.navigateTo('#/work');
    expect(guardDialog(), 'the preserved text still asks before a move').not.toBeNull();
    expect(dialogText()).toContain(squash(`You have unsaved changes in ${guardLabel}.`));
    await stay();
    expectNoteKeptOnPage(NOTE);

    // A new Route note: the preserved text and the new note are two forms.
    await draft(OTHER_LEAD_NOTE);
    await page.navigateTo('#/work');
    expect(guardDialog()).not.toBeNull();
    expect(dialogText(), 'the preserved text and the new note are named apart').toContain(squash(`You have unsaved changes in ${guardLabel} and ${guardLabel}.`));
    await stay();
    expectNoteKeptOnPage(NOTE);
  });
});
