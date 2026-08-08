// The pipeline side panel hosting the review decision panel,
// src/work/PipelineSidePanel.jsx (build slice 5, sub-slice 5c, area A1): the
// panel opened from a card menu decision hosts UI-PAGE's `ReviewPanel`
// unchanged with that decision preselected and UI-PAGE's validation, breach
// fields and conflict handling; opened without a chosen action it hosts the
// page mode's panel with nothing preselected beside the hosted More actions
// entries; a decision that succeeds shows the success toast and the record's
// new state, moves the card on the next column refetch, keeps the panel open
// with "{ID} no longer matches these filters" when the record leaves the
// filtered set, and never navigates away on its own; a dirty review panel
// runs the unsaved-changes dialog before the panel closes or its content
// changes, and a `revoked` ref keeps the typed text in a PreservedText block.
//
// Staged under tests/_pending/unit/work/; the 5c pre-flight moves it
// unchanged to tests/unit/work/, so the imports and vi.mock paths below are
// relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (Evaluation
// Pipeline Board: Side panel and its Rules; Next in My Work, Source; Build
// Slices row 5), the evaluation-page design (Page Modes; Action Panels;
// Results, Errors, and Conflicts: the success toast naming the effect and the
// conflict dialog "{ID} changed while you were working"; When an action
// disappears while the user is typing), the shell-and-navigation design
// (Unsaved-Changes Guard) and decisions G100, G120, G121 and G129 in
// docs/research/slice5/decisions-5.md (`ReviewPanel({ evaluation, action,
// host: "sidePanel", onDone })` rendered unchanged; breach fields on the
// review panel in slice 5; the program SLA configuration read).
//
// Partial in slice 5: UI-WORK-PANEL-007, 008, 011, 015, 016 and 017 and
// UI-WORK-NEXT-008 cover the review decisions; the coaching and verification
// panels join in slice 6. The More actions dialogs half of PANEL-008, 011,
// 015, 016 and 017 is side-panel-dialogs.test.jsx (slice 4). PANEL-010 here
// is the after-an-action half; the live-update half is
// PipelineSidePanel.test.jsx.
//
// DOM contract: as in card-review-actions.test.jsx; the Close, not escalated
// comment is the textbox named "Comment"; the Assign to Operations assignee
// is the combobox named "Assignee" and its instructions the textbox named
// "Instructions"; the breach category is the combobox named "Breach
// category"; the success toast is in a polite live region; the unsaved-changes
// dialog holds "Leave without saving?" with Stay and Leave without saving;
// the PreservedText block holds the typed text and a "Copy text" button.
//
// ReviewPanel is wrapped as in card-review-actions.test.jsx to record each
// render's { id, action, host } on globalThis.
//
// Vitest project 'ui' (jsdom), real timers; the open QA Lead Review attempts
// are due days after the real clock unless a test makes one overdue. Test
// data only: every name, MRN and ID is fictional.

import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { maskMrn } from '../../../src/domain/masking.js';
import { SHORTCUT_REGION_ATTR } from '../../../src/shell/shortcuts.js';
import { ACTION_LABELS, STATUS_LABELS } from '../../../src/ui/labels.js';
import { dialogButton, findUnsavedChangesDialog, queryUnsavedChangesDialog } from '../helpers/registered-form.jsx';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { createFakeApi, reply, replyError, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow } from '../../helpers/server/signin-app-harness.js';
import { CN_ID } from '../../helpers/server/eval-domain-fixtures.js';
import { PROGRAM_SLA_CONFIG } from '../../helpers/server/sla-close-fixtures.js';
import { changeEvent, createFakeEventSources, heartbeatEvent, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import {
  activeAttemptOf,
  closedRecord,
  DIRECTORY,
  GUARD_MESSAGE,
  PEOPLE,
  politeTexts,
  squash,
  storedAttempt,
  submittedForReview,
  withOperations,
} from '../../helpers/ui/evaluation-projections.js';
import { authMeFor, bootstrapWithDirectory, HOUR, workItem } from '../../helpers/ui/work-item-fixtures.js';

const RENDERS_KEY = '__groundline5cA1PanelReviewPanelRenders';

const recordedReviewPanel = vi.hoisted(() => async (importOriginal) => {
  const mod = await importOriginal();
  if (typeof mod.ReviewPanel !== 'function') return mod;
  const { createElement: h } = await import('react');
  function RecordedReviewPanel(props) {
    (globalThis.__groundline5cA1PanelReviewPanelRenders ??= []).push({ id: props?.evaluation?.id, action: props?.action, host: props?.host });
    return h(mod.ReviewPanel, props);
  }
  return { ...mod, ReviewPanel: RecordedReviewPanel };
});
vi.mock('../../../src/evaluation/panels/ReviewPanel.jsx', recordedReviewPanel);

// renderApp re-imports the module graph (vi.resetModules); registering the mock again before each test lets
// its factory run in the same graph as the App, so the panel and the App share one registry and toaster.
beforeEach(() => {
  vi.doMock('../../../src/evaluation/panels/ReviewPanel.jsx', recordedReviewPanel);
});

vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const FIND = { timeout: 15000 };
const LIST_PATH = '/api/evaluations';
const MY_WORK_PATH = '/api/work-items/queries/myWork';
const SUMMARY_PATH = '/api/notifications/queries/summary';
const SLA_CONFIG_PATH = '/api/program-sla-configs';
const DAY = 24 * HOUR;

const REVIEW_CARD = 'EV-1601';
const REVIEW_CARD_TWO = 'EV-1602';
const BOARD_IDS = [REVIEW_CARD, REVIEW_CARD_TWO];
const REVIEW_KEYS = Object.freeze(['closeNotEscalated', 'returnForRework', 'assignToOperations']);
const CLOSE = ACTION_LABELS.closeNotEscalated;
const ASSIGN = ACTION_LABELS.assignToOperations;
const COMMENT = 'Scores match the call; the gaps are minor and need no coaching.';
const INSTRUCTIONS = 'Coach on asking about missed appointments before closing the call.';
const OPS = PEOPLE.ops_personnel;

const RETURN_REASON_OPTIONS = Object.freeze([
  Object.freeze({ code: 'rating_too_high', label: 'Rating too high' }),
  Object.freeze({ code: 'evidence_missing', label: 'Evidence missing' }),
]);

// ---------------------------------------------------------------------------
// Rows and records

function summaryRow(id, allowedActions, { status = 'submitted', version = 7 } = {}) {
  return {
    id,
    version,
    status,
    programCode: 'HAVEN',
    careNavigatorId: CN_ID,
    careNavigatorNameSnapshot: 'Test Navigator One',
    qasUserId: PEOPLE.qas.id,
    assignedQasUserId: PEOPLE.qas.id,
    assignedOpsUserId: status === 'assigned_ops' ? OPS.id : null,
    score: 76,
    scoreClassification: 'medium',
    effectiveSeverity: 'high',
    flags: [],
    mrnMasked: maskMrn(`SYN-70${id.slice(3)}`),
    encounterTypeId: null,
    encounterLocal: null,
    encounterAtIso: null,
    timezone: 'America/New_York',
    createdAtIso: '2026-10-07T17:00:00.000Z',
    updatedAtIso: '2026-10-07T17:00:00.000Z',
    coachingDraftSavedAtIso: null,
    allowedActions,
    activeAttempt: null,
  };
}

/** One `allowedActions` entry of the full record read; a High record needs the comment and the instructions. */
function allowedEntry(action, { breach = false } = {}) {
  const requires = { reason: false, comment: false, instructions: false, breach, duplicateAcknowledgement: false, nextStageOwner: false, returnReasonCodes: false };
  if (action === 'closeNotEscalated') return { action, requires: { ...requires, comment: true }, minLength: 10 };
  if (action === 'returnForRework') return { action, requires: { ...requires, reason: true, returnReasonCodes: true }, minLength: null };
  if (action === 'assignToOperations') return { action, requires: { ...requires, instructions: true }, minLength: null };
  if (action === 'deleteDraft') return { action, requires: { ...requires, reason: true }, minLength: 10 };
  return { action, requires, minLength: null };
}

/**
 * The QA Lead's full read of a submitted evaluation at version 7. Its open QA Lead Review attempt is due
 * days after the real clock, or two hours past its deadline when `overdue` (then each decision needs breach
 * documentation, decision G120).
 */
function reviewRecord(id, keys = REVIEW_KEYS, { overdue = false } = {}) {
  const now = Date.now();
  const iso = (ms) => new Date(now + ms).toISOString();
  const review = overdue
    ? storedAttempt({ n: 2, stageType: 'qa_lead_review', owner: null, startedAtIso: iso(-3 * DAY), dueSoonAtIso: iso(-DAY), deadlineIso: iso(-2 * HOUR), followUpAtIso: iso(DAY) })
    : storedAttempt({ n: 2, stageType: 'qa_lead_review', owner: null, startedAtIso: iso(-HOUR), dueSoonAtIso: iso(2 * DAY), deadlineIso: iso(3 * DAY), followUpAtIso: iso(4 * DAY) });
  return submittedForReview({
    id,
    version: 7,
    slaAttempts: [review],
    activeAttempt: activeAttemptOf(review),
    allowedActions: keys.map((key) => allowedEntry(key, { breach: overdue && REVIEW_KEYS.includes(key) })),
    returnReasonOptions: RETURN_REASON_OPTIONS.map((option) => ({ ...option })),
  });
}

/** The record the server returns after Close, not escalated with `comment`. */
function closedWith(id, comment) {
  const closed = closedRecord({ id, version: 8, allowedActions: [], updatedByUserId: PEOPLE.qa_lead.id });
  return { ...closed, closure: { ...closed.closure, comment }, reviewDecisions: closed.reviewDecisions.map((d) => ({ ...d, comment })) };
}

// ---------------------------------------------------------------------------
// The scripted server

let server;
let live;

function meta(extra = {}) {
  return { storeEpoch: STORE_EPOCH, storeRev: server.storeRev, ...extra };
}

function put(id, keys = REVIEW_KEYS, options) {
  server.rows.set(id, summaryRow(id, keys));
  server.records.set(id, reviewRecord(id, keys, options));
}

function listResponder(request) {
  const query = new URLSearchParams(request.query);
  let rows = [...server.rows.values()];
  const ids = query.get('ids');
  if (ids !== null) {
    const wanted = ids.split(',');
    const found = rows.filter((r) => wanted.includes(r.id));
    const missing = wanted.filter((id) => !found.some((r) => r.id === id));
    return reply(200, { data: found, meta: meta({ nextCursor: null, ...(missing.length ? { missing } : {}) }) });
  }
  const status = query.get('status');
  if (status) rows = rows.filter((r) => status.split(',').includes(r.status));
  return reply(200, { data: rows, meta: meta({ nextCursor: null, total: rows.length, excluded: {} }) });
}

function recordResponder(id) {
  return () => {
    const record = server.records.get(id);
    return record ? reply(200, { data: record, meta: meta() }) : replyError(404, 'NOT_FOUND', 'Evaluation not found.');
  };
}

function actionOk(record) {
  return reply(200, { data: record, effects: { created: [], changed: [] }, meta: { ...meta(), auditEventIds: [], idempotentReplay: false } });
}

/** The committed decision: the stored row and record change, then the response carries the new record. */
function commit(id, status, record) {
  server.storeRev += 1;
  server.rows.set(id, summaryRow(id, [], { status, version: 8 }));
  server.records.set(id, record);
  return actionOk(record);
}

/** POST .../actions/<action>: a queued responder first (server.queued[action]), else the committed decision. */
function actionResponder(id, action) {
  return (request) => {
    const queued = server.queued[action]?.shift();
    if (queued) return typeof queued === 'function' ? queued(request) : queued;
    if (action === 'closeNotEscalated') return commit(id, 'closed', closedWith(id, request.body?.comment ?? null));
    if (action === 'assignToOperations') return commit(id, 'assigned_ops', withOperations({ id, version: 8, allowedActions: [], updatedByUserId: PEOPLE.qa_lead.id }));
    return replyError(409, 'INVALID_TRANSITION', 'Not scripted.');
  };
}

function failure(status, code, message, details = {}) {
  return reply(status, { error: { code, message, fields: {}, details: { requestId: `req-${code.toLowerCase()}`, ...details } } });
}

async function openPipeline(role = 'qa_lead', hash = '#/pipeline', { myWorkItems = [] } = {}) {
  const authMe = authMeFor(role);
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrapWithDirectory(authMe, DIRECTORY)) });
  fake.on('POST', MY_WORK_PATH, () => reply(200, { data: { items: myWorkItems }, meta: { storeEpoch: STORE_EPOCH, storeRev: server.storeRev, nextChangeAtIso: null } }));
  fake.on(
    'POST',
    SUMMARY_PATH,
    reply(200, { data: { recipientUserId: authMe.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42 } }),
  );
  fake.on('GET', SLA_CONFIG_PATH, () => reply(200, { data: [{ ...PROGRAM_SLA_CONFIG, programCode: 'HAVEN' }], meta: meta({ nextCursor: null }) }));
  fake.on('GET', LIST_PATH, listResponder);
  for (const id of BOARD_IDS) {
    fake.on('GET', `${LIST_PATH}/${id}`, recordResponder(id));
    for (const action of REVIEW_KEYS) fake.on('POST', `${LIST_PATH}/${id}/actions/${action}`, actionResponder(id, action));
  }
  scriptLiveRoutes(fake);
  live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  await renderApp({ fake, hash });
  await screen.findByRole('heading', { level: 1, name: /Pipeline/, hidden: true }, FIND);
  await waitFor(() => expect(live.sources.live()).toHaveLength(1), FIND);
  const stream = live.sources.live()[0];
  await act(async () => {
    stream.open();
    stream.emit('heartbeat', heartbeatEvent(new Date().toISOString()));
  });
  return { fake, stream, user: userEvent.setup() };
}

async function emitChange(stream, changes) {
  server.storeRev += 1;
  const { payload, id } = changeEvent(server.storeRev, changes);
  await act(async () => {
    stream.emit('change', payload, { id });
  });
}

async function quiet(ms = 300) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

// ---------------------------------------------------------------------------
// DOM helpers

function main() {
  return document.getElementById('main-content');
}

function column(status) {
  return main().querySelector(`[data-slot="board-column"][data-status="${status}"]`);
}

function cardFor(id) {
  return main().querySelector(`[data-slot="board-card"][data-evaluation-id="${id}"]`);
}

async function findCard(id) {
  return waitFor(() => {
    const card = cardFor(id);
    if (!card) throw new Error(`No card for ${id}`);
    return card;
  }, FIND);
}

function hashQuery() {
  const hash = window.location.hash;
  const mark = hash.indexOf('?');
  return new URLSearchParams(mark >= 0 ? hash.slice(mark + 1) : '');
}

function text(element) {
  return (element?.textContent ?? '').replace(/\s+/g, ' ');
}

/** The side panel: the dialog whose aria-labelledby title is the evaluation ID. */
function querySidePanel(id) {
  return (
    [...document.querySelectorAll('[role="dialog"]')].find(
      (el) => (document.getElementById(el.getAttribute('aria-labelledby') ?? '')?.textContent ?? '').trim() === id,
    ) ?? null
  );
}

async function findSidePanel(id) {
  return waitFor(() => {
    const panel = querySidePanel(id);
    if (!panel) throw new Error(`No side panel named ${id}`);
    return panel;
  }, FIND);
}

function queryReviewPanel(root) {
  const heading = root ? within(root).queryByRole('heading', { level: 2, name: 'Review decision', hidden: true }) : null;
  return heading?.closest(`[${SHORTCUT_REGION_ATTR}]`) ?? null;
}

async function findReviewPanel(id) {
  return waitFor(() => {
    const review = queryReviewPanel(querySidePanel(id));
    if (!review) throw new Error(`No review decision panel in the side panel of ${id}`);
    return review;
  }, FIND);
}

function radioFor(root, action) {
  const escaped = ACTION_LABELS[action].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return within(root).queryByRole('radio', { name: new RegExp(`^${escaped}`), hidden: true });
}

function checkedRadios(root) {
  return within(root)
    .queryAllByRole('radio', { hidden: true })
    .filter((radio) => radio.getAttribute('aria-checked') === 'true' || radio.checked === true);
}

function isDisabled(button) {
  return button.disabled || button.getAttribute('aria-disabled') === 'true';
}

function primaryButton(review, action) {
  return within(review).getByRole('button', { name: ACTION_LABELS[action], hidden: true });
}

function commentBox(review) {
  return within(review).getByRole('textbox', { name: /^Comment/i, hidden: true });
}

/** Choose `action` from the card's actions menu and wait for the side panel's review panel. */
async function decideFromCardMenu(user, action, id = REVIEW_CARD) {
  await findCard(id);
  const item = cardFor(id).closest('li');
  await user.click(within(item).getByRole('button', { name: `Actions for ${id}` }));
  await user.click(within(await screen.findByRole('menu', {}, FIND)).getByRole('menuitem', { name: ACTION_LABELS[action] }));
  await findSidePanel(id);
  return findReviewPanel(id);
}

/** Close, not escalated chosen from the card menu with the comment typed: a dirty review panel. */
async function dirtyClosePanel(user, id = REVIEW_CARD) {
  const review = await decideFromCardMenu(user, 'closeNotEscalated', id);
  await user.type(commentBox(review), COMMENT);
  expect(commentBox(review).value).toBe(COMMENT);
  return review;
}

async function sendClose(user, id = REVIEW_CARD) {
  const review = await dirtyClosePanel(user, id);
  await user.click(primaryButton(review, 'closeNotEscalated'));
}

/** Assign to Operations chosen from the card menu, the assignee chosen and the instructions typed, then sent. */
async function sendAssign(user, id = REVIEW_CARD) {
  const review = await decideFromCardMenu(user, 'assignToOperations', id);
  await user.click(within(review).getByRole('combobox', { name: /Assignee/i, hidden: true }));
  await user.click(await screen.findByRole('option', { name: OPS.name }, FIND));
  await user.type(within(review).getByRole('textbox', { name: /^Instructions/i, hidden: true }), INSTRUCTIONS);
  await user.click(primaryButton(review, 'assignToOperations'));
}

function sendsOf(fake, action, id = REVIEW_CARD) {
  return fake.requestsTo('POST', `${LIST_PATH}/${id}/actions/${action}`);
}

function renders() {
  return globalThis[RENDERS_KEY] ?? [];
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
  delete globalThis[RENDERS_KEY];
  server = { rows: new Map(), records: new Map(), storeRev: 42, queued: {} };
  put(REVIEW_CARD);
  put(REVIEW_CARD_TWO);
});

afterEach(() => {
  live?.restore();
  live = undefined;
  delete globalThis[RENDERS_KEY];
  resetAppGlobals();
  resetBrowserState();
});

// ---------------------------------------------------------------------------

describe('a panel opened from a card menu decision', () => {
  // @spec UI-WORK-PANEL-007, UI-PAGE-MODE-017
  it('hosts UI-PAGE\'s ReviewPanel unchanged, in its side-panel host, with the chosen decision preselected', async () => {
    const { user } = await openPipeline();
    const review = await decideFromCardMenu(user, 'returnForRework');

    expect(checkedRadios(review)).toHaveLength(1);
    expect(checkedRadios(review)[0]).toBe(radioFor(review, 'returnForRework'));
    expect(within(review).getByRole('textbox', { name: /^Reason/i, hidden: true })).toBeTruthy();
    expect(renders().some((r) => r.id === REVIEW_CARD && r.action === 'returnForRework' && r.host === 'sidePanel')).toBe(true);
  });

  // @spec UI-WORK-PANEL-007
  it('applies UI-PAGE\'s validation: Close, not escalated on a High record stays disabled until the comment has 10 characters', async () => {
    const { fake, user } = await openPipeline();
    const review = await decideFromCardMenu(user, 'closeNotEscalated');

    expect(isDisabled(primaryButton(review, 'closeNotEscalated')), 'empty comment').toBe(true);
    await user.type(commentBox(review), '  Too short  ');
    expect(isDisabled(primaryButton(review, 'closeNotEscalated')), 'nine characters after trimming').toBe(true);
    await user.clear(commentBox(review));
    await user.type(commentBox(review), 'Minor gaps');
    expect(isDisabled(primaryButton(review, 'closeNotEscalated')), 'ten characters').toBe(false);
    expect(sendsOf(fake, 'closeNotEscalated')).toEqual([]);
  });

  // @spec UI-WORK-PANEL-007
  it('shows UI-PAGE\'s breach fields when the QA Lead Review attempt is past its deadline', async () => {
    put(REVIEW_CARD, REVIEW_KEYS, { overdue: true });
    const { user } = await openPipeline();
    const review = await decideFromCardMenu(user, 'closeNotEscalated');

    await waitFor(() => expect(within(review).queryByRole('combobox', { name: /Breach category/i, hidden: true })).not.toBeNull(), FIND);
  });

  // @spec UI-WORK-PANEL-007
  it('applies UI-PAGE\'s conflict handling: a 409 STALE_VERSION opens the conflict dialog inside the side panel\'s flow', async () => {
    const latest = { ...reviewRecord(REVIEW_CARD), version: 8, updatedByUserId: PEOPLE.administrator.id, updatedAtIso: new Date().toISOString() };
    server.queued.closeNotEscalated = [
      () => {
        server.records.set(REVIEW_CARD, latest);
        return failure(409, 'STALE_VERSION', 'This evaluation changed after you opened it.', { latest });
      },
    ];
    const { fake, user } = await openPipeline();
    await sendClose(user);

    await waitFor(() => expect(sendsOf(fake, 'closeNotEscalated')).toHaveLength(1), FIND);
    const conflict = await waitFor(() => {
      const found = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find((el) => text(el).includes(`${REVIEW_CARD} changed while you were working`));
      if (!found) throw new Error('No conflict dialog');
      return found;
    }, FIND);
    expect(within(conflict).getByRole('button', { name: 'Review latest' })).toBeTruthy();
    expect(within(conflict).getByRole('button', { name: 'Discard my input' })).toBeTruthy();
    // Never retried by itself.
    await quiet();
    expect(sendsOf(fake, 'closeNotEscalated')).toHaveLength(1);
  });
});

describe('a panel opened without a chosen action', () => {
  // @spec UI-WORK-PANEL-008, UI-PAGE-MODE-019
  it('hosts the review mode\'s decision panel with no decision preselected', async () => {
    const { user } = await openPipeline();
    await user.click(await findCard(REVIEW_CARD));
    const review = await findReviewPanel(REVIEW_CARD);

    for (const action of REVIEW_KEYS) expect(radioFor(review, action), action).not.toBeNull();
    expect(checkedRadios(review)).toEqual([]);
    expect(renders().some((r) => r.id === REVIEW_CARD && r.host === 'sidePanel' && (r.action === undefined || r.action === null))).toBe(true);
  });

  // @spec UI-PAGE-MODE-018
  it('preselects the only allowed action when the side panel opens with no chosen action', async () => {
    put(REVIEW_CARD, ['closeNotEscalated']);
    await openPipeline('qa_lead', `#/pipeline?peek=${REVIEW_CARD}`);
    const review = await findReviewPanel(REVIEW_CARD);

    expect(renders().some((r) => r.id === REVIEW_CARD && r.host === 'sidePanel' && (r.action === undefined || r.action === null))).toBe(true);
    expect(commentBox(review)).toBeTruthy();
    expect(primaryButton(review, 'closeNotEscalated')).toBeTruthy();
    // One action shows its form directly, with no choice cards.
    expect(within(review).queryAllByRole('radio', { hidden: true }).filter((radio) => REVIEW_KEYS.some((key) => radio === radioFor(review, key)))).toEqual([]);
  });

  // @spec UI-WORK-PANEL-008
  it('lists the reader\'s hosted More actions entries beside the decision panel, each opening its dialog in the side panel', async () => {
    // Contrived read: deleteDraft beside the review decisions puts a second hosted More actions entry on a submitted record.
    put(REVIEW_CARD, [...REVIEW_KEYS, 'deleteDraft', 'reassignSlaOwner']);
    const { user } = await openPipeline();
    await user.click(await findCard(REVIEW_CARD));
    const panel = await findSidePanel(REVIEW_CARD);
    await findReviewPanel(REVIEW_CARD);

    await user.click(within(panel).getByRole('button', { name: /More actions/i }));
    const menu = await screen.findByRole('menu', {}, FIND);
    // Both keys are hosted from slice 7, listed in the More actions order.
    expect(within(menu).getAllByRole('menuitem').map((item) => text(item).trim())).toEqual([ACTION_LABELS.reassignSlaOwner, ACTION_LABELS.deleteDraft]);
    await user.click(within(menu).getByRole('menuitem', { name: ACTION_LABELS.deleteDraft }));
    await waitFor(() => {
      const dialog = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find((el) =>
        [...el.querySelectorAll('button')].some((b) => (b.textContent ?? '').trim() === ACTION_LABELS.deleteDraft),
      );
      if (!dialog) throw new Error('No Delete draft dialog');
    }, FIND);
    expect(querySidePanel(REVIEW_CARD), 'the panel stays open under its dialog').not.toBeNull();
  });

  // @spec UI-WORK-PANEL-008
  it('hosts no decision panel when the reader\'s page mode for the record is read (a Program Director)', async () => {
    // A Program Director's read carries no review decision, so `pageModeFor` gives read (UI-PAGE-MODE-002, 008).
    put(REVIEW_CARD, []);
    await openPipeline('program_director', `#/pipeline?peek=${REVIEW_CARD}`);
    const panel = await findSidePanel(REVIEW_CARD);
    await waitFor(() => expect(text(panel)).toContain('Open full record'), FIND);

    expect(queryReviewPanel(panel)).toBeNull();
    expect(within(panel).queryAllByRole('radio', { hidden: true })).toEqual([]);
    expect(within(panel).queryAllByRole('textbox', { hidden: true })).toEqual([]);
  });
});

describe('a decision that succeeds in the side panel', () => {
  // @spec UI-WORK-PANEL-016
  it('sends Close, not escalated, shows a success toast naming the record and the closed record\'s state in the panel', async () => {
    const { fake, user } = await openPipeline();
    await sendClose(user);

    await waitFor(() => expect(sendsOf(fake, 'closeNotEscalated')).toHaveLength(1), FIND);
    const [sent] = sendsOf(fake, 'closeNotEscalated');
    expect(sent.body).toMatchObject({ baseVersion: 7, comment: COMMENT });
    expect(sent.headers['idempotency-key'] ?? sent.headers['Idempotency-Key']).toBeTruthy();

    await waitFor(() => expect(politeTexts().some((t) => t.includes(REVIEW_CARD) && /closed/i.test(t))).toBe(true), FIND);
    const panel = await findSidePanel(REVIEW_CARD);
    await waitFor(() => expect(queryReviewPanel(panel), 'no review panel on the closed record').toBeNull(), FIND);
    expect(text(panel)).toContain(STATUS_LABELS.closed.long);
    expect(hashQuery().get('peek')).toBe(REVIEW_CARD);
  });

  // @spec UI-WORK-PANEL-016
  it('names the effect of Assign to Operations in the toast: "{ID} assigned to {assignee}"', async () => {
    const { fake, user } = await openPipeline();
    await sendAssign(user);

    await waitFor(() => expect(sendsOf(fake, 'assignToOperations')).toHaveLength(1), FIND);
    expect(sendsOf(fake, 'assignToOperations')[0].body).toMatchObject({ baseVersion: 7, assignedOpsUserId: OPS.id, instructions: INSTRUCTIONS });
    await waitFor(() => expect(politeTexts().some((t) => squash(t).includes(squash(`${REVIEW_CARD} assigned to ${OPS.name}`)))).toBe(true), FIND);
    const panel = await findSidePanel(REVIEW_CARD);
    await waitFor(() => expect(text(panel)).toContain(STATUS_LABELS.assigned_ops.long), FIND);
  });

  // @spec UI-WORK-PANEL-017
  it('moves the card from the QA Lead review column to the With Operations column on the next column refetch', async () => {
    const { fake, stream, user } = await openPipeline();
    await findCard(REVIEW_CARD);
    expect(cardFor(REVIEW_CARD).closest('[data-slot="board-column"]').getAttribute('data-status')).toBe('submitted');
    await sendAssign(user);
    await waitFor(() => expect(sendsOf(fake, 'assignToOperations')).toHaveLength(1), FIND);

    const columnReads = (status) => fake.requestsTo('GET', LIST_PATH).filter((r) => new URLSearchParams(r.query).get('status') === status).length;
    const before = columnReads('assigned_ops');
    await emitChange(stream, [{ collection: 'evaluations', id: REVIEW_CARD, version: 8, op: 'updated' }]);
    await waitFor(() => expect(columnReads('assigned_ops')).toBeGreaterThan(before), FIND);
    await waitFor(() => expect(cardFor(REVIEW_CARD)?.closest('[data-slot="board-column"]')?.getAttribute('data-status')).toBe('assigned_ops'), FIND);
    expect(column('submitted').contains(cardFor(REVIEW_CARD_TWO)), 'the other card stays').toBe(true);
  });

  // @spec UI-WORK-PANEL-010
  it('keeps the panel open with "{ID} no longer matches these filters" when the decision takes the record out of status=submitted', async () => {
    const { stream, user } = await openPipeline('qa_lead', '#/pipeline?status=submitted');
    // Opened from the card without a chosen action; the decision is chosen inside the panel.
    await user.click(await findCard(REVIEW_CARD));
    const review = await findReviewPanel(REVIEW_CARD);
    await user.click(radioFor(review, 'closeNotEscalated'));
    await user.type(commentBox(review), COMMENT);
    await user.click(primaryButton(review, 'closeNotEscalated'));

    await emitChange(stream, [{ collection: 'evaluations', id: REVIEW_CARD, version: 8, op: 'updated' }]);
    await waitFor(() => expect(cardFor(REVIEW_CARD)).toBeNull(), FIND);
    const panel = await findSidePanel(REVIEW_CARD);
    await waitFor(() => expect(text(panel)).toContain(`${REVIEW_CARD} no longer matches these filters`), FIND);
    await quiet();
    expect(querySidePanel(REVIEW_CARD), 'the panel does not close by itself').not.toBeNull();
    expect(hashQuery().get('peek')).toBe(REVIEW_CARD);
  });

  // @spec UI-WORK-NEXT-008
  it('never navigates away from the record on its own after the decision, with other work waiting in My Work', async () => {
    const next = workItem('review', { id: REVIEW_CARD_TWO });
    const { fake, user } = await openPipeline('qa_lead', '#/pipeline', { myWorkItems: [next] });
    await sendClose(user);
    await waitFor(() => expect(sendsOf(fake, 'closeNotEscalated')).toHaveLength(1), FIND);
    await waitFor(() => expect(politeTexts().some((t) => t.includes(REVIEW_CARD) && /closed/i.test(t))).toBe(true), FIND);
    const hashAfter = window.location.hash;

    await quiet(1500);
    expect(window.location.hash).toBe(hashAfter);
    expect(window.location.hash.startsWith('#/pipeline')).toBe(true);
    expect(hashQuery().get('peek')).toBe(REVIEW_CARD);
    expect(querySidePanel(REVIEW_CARD)).not.toBeNull();
    expect(querySidePanel(REVIEW_CARD_TWO)).toBeNull();
  });
});

describe('the unsaved-changes guard on a dirty review panel', () => {
  /** After Stay: the panel, its typed comment and the URL are as they were. */
  async function stayAndExpectUnchanged(hashBefore) {
    const guard = await findUnsavedChangesDialog();
    expect(window.location.hash, 'nothing changed while the question is open').toBe(hashBefore);
    expect(querySidePanel(REVIEW_CARD)).not.toBeNull();
    fireEvent.click(dialogButton(guard, 'Stay'));
    await waitFor(() => expect(queryUnsavedChangesDialog()).toBeNull(), FIND);
    expect(window.location.hash).toBe(hashBefore);
    expect(commentBox(await findReviewPanel(REVIEW_CARD)).value).toBe(COMMENT);
  }

  const TRIGGERS = [
    ['Escape', async (user) => user.keyboard('{Escape}')],
    ['the close button', async () => fireEvent.click(within(querySidePanel(REVIEW_CARD)).getAllByRole('button', { name: 'Close', hidden: true }).at(-1))],
    ['opening another card', async () => fireEvent.click(cardFor(REVIEW_CARD_TWO))],
    [
      // The sheet's scrim is the overlay rendered just before the panel; a press on it is a press outside the panel.
      'a press on the scrim',
      async () => {
        const scrim = querySidePanel(REVIEW_CARD).previousElementSibling;
        expect(scrim?.getAttribute('data-state'), 'the open scrim').toBe('open');
        fireEvent.pointerDown(scrim);
        fireEvent.pointerUp(scrim);
        fireEvent.click(scrim);
      },
    ],
    [
      'a filter change (Clear all)',
      async () => {
        // The modal sheet hides main from the accessibility tree, so the button is found by its text.
        const clearAll = [...main().querySelectorAll('button')].find((button) => (button.textContent ?? '').trim() === 'Clear all');
        expect(clearAll, 'the FilterBar Clear all button').toBeTruthy();
        fireEvent.click(clearAll);
      },
      '#/pipeline?programCode=HAVEN',
    ],
    [
      'a lanes change',
      async () =>
        act(async () => {
          window.location.hash = `#/pipeline?lanes=owner&peek=${REVIEW_CARD}`;
        }),
    ],
    ['a view change to Table', async () => fireEvent.click(within(main()).getByRole('radio', { name: 'Table', hidden: true }))],
  ];

  // @spec UI-WORK-PANEL-011
  it.each(TRIGGERS)('asks before %s changes anything', async (_name, trigger, hash = '#/pipeline') => {
    const { user } = await openPipeline('qa_lead', hash);
    await findCard(REVIEW_CARD_TWO);
    await dirtyClosePanel(user);
    const before = window.location.hash;

    await trigger(user);
    await stayAndExpectUnchanged(before);
    expect(hashQuery().get('peek')).toBe(REVIEW_CARD);
  });
});

describe('a decision that leaves allowedActions while the review panel is dirty', () => {
  // @spec UI-WORK-PANEL-007
  it('keeps the review panel and its typed comment on screen in UI-PAGE\'s preserved-text state after another user closes the record', async () => {
    const { stream, user } = await openPipeline();
    await dirtyClosePanel(user);

    // Another QA Lead closed it: the newer read no longer allows the review decisions, so the record leaves review mode.
    server.records.set(REVIEW_CARD, { ...closedWith(REVIEW_CARD, 'Closed elsewhere after review.'), updatedByUserId: PEOPLE.administrator.id });
    server.rows.set(REVIEW_CARD, summaryRow(REVIEW_CARD, [], { status: 'closed', version: 8 }));
    await emitChange(stream, [{ collection: 'evaluations', id: REVIEW_CARD, version: 8, op: 'updated' }]);

    const block = await waitFor(() => {
      const panel = querySidePanel(REVIEW_CARD);
      const holder = panel
        ? within(panel)
            .queryAllByText(COMMENT, { exact: false, ignore: 'textarea, input' })
            .map((el) => el.parentElement?.closest('div'))
            .find((el) => el && within(el).queryByRole('button', { name: 'Copy text', hidden: true }))
        : null;
      if (!holder) throw new Error('No PreservedText block with the typed comment in the side panel');
      return holder;
    }, FIND);
    await quiet();
    expect(block.isConnected, 'the typed text stays while the record has left review mode').toBe(true);
    expect(querySidePanel(REVIEW_CARD)).not.toBeNull();
  });
});

describe('a revoked record under a dirty review panel', () => {
  // @spec UI-WORK-PANEL-015
  it('first shows the typed comment in a PreservedText block, then the record guard', async () => {
    const { stream, user } = await openPipeline();
    await dirtyClosePanel(user);

    server.records.delete(REVIEW_CARD);
    server.rows.delete(REVIEW_CARD);
    await emitChange(stream, [{ collection: 'evaluations', id: REVIEW_CARD, op: 'revoked' }]);

    const block = await waitFor(() => {
      const holders = screen
        .getAllByText(COMMENT, { exact: false, ignore: 'textarea, input' })
        .map((el) => el.parentElement?.closest('div'))
        .filter((el) => el && within(el).queryByRole('button', { name: 'Copy text', hidden: true }));
      if (holders.length === 0) throw new Error('No PreservedText block with the typed comment');
      return holders[0];
    }, FIND);
    expect(text(block)).toContain(COMMENT);
    await waitFor(() => expect(text(querySidePanel(REVIEW_CARD))).toContain(GUARD_MESSAGE), FIND);
    expect(block.isConnected, 'the typed text stays until dismissed').toBe(true);
  });
});
