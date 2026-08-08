// Pipeline board card menu decisions, src/work/PipelineBoard.jsx (build slice
// 5, sub-slice 5c, area A1): a Submitted card whose `allowedActions` for the
// QA Lead holds a review decision gains the actions button "Actions for
// {ID}"; its menu lists the hosted review decisions (UI-PAGE's
// `DECISION_ACTIONS_HOSTED`: Close, not escalated, Return for rework and
// Assign to Operations) as the decision-panel group before the More actions
// group, never a bulk key or an unhosted More actions key; choosing a
// decision opens the side panel hosting UI-PAGE's `ReviewPanel` with that
// decision preselected; the board offers no drag interaction and the card
// menu and the side panel open the one review panel.
//
// Staged under tests/_pending/unit/work/; the 5c pre-flight moves it
// unchanged to tests/unit/work/, so the imports and vi.mock paths below are
// relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (Evaluation
// Pipeline Board: Card, Side panel; Build Slices row 5: the side panel hosts
// the review decision panel), the evaluation-page design (Page Modes:
// preselection from a pipeline card menu; Action Panels; Module Map:
// `ActionPanel.jsx` with `DECISION_ACTIONS_HOSTED`, `panels/ReviewPanel.jsx`
// rendered unchanged by the page and the side panel) and decisions G100 and
// G129 in docs/research/slice5/decisions-5.md (the PipelineBoard card menu
// reads `DECISION_ACTIONS_HOSTED` beside `MORE_ACTIONS_HOSTED`;
// `onOpen(id, { action })` carries the decision; the side panel renders
// `ReviewPanel({ evaluation, action, host: "sidePanel", onDone })`).
//
// Partial in slice 5: UI-WORK-CARD-005 to 007, EVAL-ACTIONS-012 and
// UI-PAGE-MODE-017 cover the review decisions; the coaching and verification
// decisions join in slice 6, the reassignment dialog in slice 7 and the
// correction and reopen dialogs in slice 10.
//
// DOM contract (shared with card-actions.test.jsx and
// side-panel-review.test.jsx): a card is [data-slot="board-card"] with
// data-evaluation-id; its actions button sits in the card's list item beside
// the card button; the menu is role="menu" with role="menuitem" entries named
// by their ACTION_LABELS label and the More actions group labelled "More
// actions"; the side panel is the dialog whose aria-labelledby title is the
// evaluation ID; the review panel is the element carrying
// data-shortcut-region that holds the h2 "Review decision", its decisions
// radios named by their ACTION_LABELS label, its primary button named
// exactly the chosen decision's label.
//
// ReviewPanel is wrapped (vi.mock with importOriginal, registered again with
// vi.doMock before each test so the wrapper runs in the App's module graph)
// to record each render's { id, action, host } on globalThis; the wrapper
// renders the original unchanged.
//
// Vitest project 'ui' (jsdom), real timers; the open QA Lead Review attempts
// are due days after the real clock, so no breach documentation is needed.
// Test data only: every name, MRN and ID is fictional.

import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { maskMrn } from '../../../src/domain/masking.js';
import { DECISION_ACTIONS_HOSTED } from '../../../src/evaluation/ActionPanel.jsx';
import { SHORTCUT_REGION_ATTR } from '../../../src/shell/shortcuts.js';
import { ACTION_LABELS } from '../../../src/ui/labels.js';
import { dialogButton, queryUnsavedChangesDialog } from '../helpers/registered-form.jsx';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { createFakeApi, reply, replyError, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow } from '../../helpers/server/signin-app-harness.js';
import { CN_ID } from '../../helpers/server/eval-domain-fixtures.js';
import { PROGRAM_SLA_CONFIG } from '../../helpers/server/sla-close-fixtures.js';
import { createFakeEventSources, heartbeatEvent, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import { activeAttemptOf, DIRECTORY, storedAttempt, submittedForReview } from '../../helpers/ui/evaluation-projections.js';
import { authMeFor, bootstrapWithDirectory, HOUR } from '../../helpers/ui/work-item-fixtures.js';

const RENDERS_KEY = '__groundline5cA1CardReviewPanelRenders';

const recordedReviewPanel = vi.hoisted(() => async (importOriginal) => {
  const mod = await importOriginal();
  if (typeof mod.ReviewPanel !== 'function') return mod;
  const { createElement: h } = await import('react');
  function RecordedReviewPanel(props) {
    (globalThis.__groundline5cA1CardReviewPanelRenders ??= []).push({ id: props?.evaluation?.id, action: props?.action, host: props?.host });
    return h(mod.ReviewPanel, props);
  }
  return { ...mod, ReviewPanel: RecordedReviewPanel };
});
vi.mock('../../../src/evaluation/panels/ReviewPanel.jsx', recordedReviewPanel);

// renderApp re-imports the module graph (vi.resetModules); registering the mock again before each test lets
// its factory run in the same graph as the App.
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

// Submitted cards: the full review set; a second one for the "open another card" path; one whose only keys
// are an unhosted More actions key and bulk keys.
const REVIEW_CARD = 'EV-1601';
const REVIEW_CARD_TWO = 'EV-1602';
const UNHOSTED_CARD = 'EV-1603';
const REVIEW_KEYS = Object.freeze(['closeNotEscalated', 'returnForRework', 'assignToOperations']);
const BULK_KEYS = Object.freeze(['bulkAssignToOperations', 'bulkAcceptCoaching']);
const BOARD_IDS = [REVIEW_CARD, REVIEW_CARD_TWO, UNHOSTED_CARD];

const RETURN_REASON_OPTIONS = Object.freeze([
  Object.freeze({ code: 'rating_too_high', label: 'Rating too high' }),
  Object.freeze({ code: 'evidence_missing', label: 'Evidence missing' }),
]);

// ---------------------------------------------------------------------------
// Rows and records

/** An EvaluationSummary row with `allowedActions` as keys. */
function summaryRow(id, allowedActions, { status = 'submitted', version = 7 } = {}) {
  return {
    id,
    version,
    status,
    programCode: 'HAVEN',
    careNavigatorId: CN_ID,
    careNavigatorNameSnapshot: 'Test Navigator One',
    qasUserId: authMeFor('qas').data.user.id,
    assignedQasUserId: authMeFor('qas').data.user.id,
    assignedOpsUserId: null,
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

/** One `allowedActions` entry of the full record read, in the server's shape. */
function allowedEntry(action) {
  const requires = { reason: false, comment: false, instructions: false, breach: false, duplicateAcknowledgement: false, nextStageOwner: false, returnReasonCodes: false };
  if (action === 'closeNotEscalated') return { action, requires: { ...requires, comment: true }, minLength: 10 };
  if (action === 'returnForRework') return { action, requires: { ...requires, reason: true, returnReasonCodes: true }, minLength: null };
  if (action === 'assignToOperations') return { action, requires: { ...requires, instructions: true }, minLength: null };
  if (action === 'deleteDraft') return { action, requires: { ...requires, reason: true }, minLength: 10 };
  return { action, requires, minLength: null };
}

/** The QA Lead's full read of a submitted evaluation whose open QA Lead Review attempt is due days from now. */
function reviewRecord(id, keys) {
  const now = Date.now();
  const iso = (ms) => new Date(now + ms).toISOString();
  const review = storedAttempt({ n: 2, stageType: 'qa_lead_review', owner: null, startedAtIso: iso(-HOUR), dueSoonAtIso: iso(2 * DAY), deadlineIso: iso(3 * DAY), followUpAtIso: iso(4 * DAY) });
  return submittedForReview({
    id,
    version: 7,
    slaAttempts: [review],
    activeAttempt: activeAttemptOf(review),
    allowedActions: keys.filter((key) => !key.startsWith('bulk')).map(allowedEntry),
    returnReasonOptions: RETURN_REASON_OPTIONS.map((option) => ({ ...option })),
  });
}

// ---------------------------------------------------------------------------
// The scripted server

let server;
let live;

function meta(extra = {}) {
  return { storeEpoch: STORE_EPOCH, storeRev: server.storeRev, ...extra };
}

function put(id, keys) {
  server.rows.set(id, summaryRow(id, keys));
  server.records.set(id, reviewRecord(id, keys));
}

function listResponder(request) {
  const query = new URLSearchParams(request.query);
  let rows = [...server.rows.values()];
  const ids = query.get('ids');
  if (ids !== null) {
    const wanted = ids.split(',');
    return reply(200, { data: rows.filter((r) => wanted.includes(r.id)), meta: meta({ nextCursor: null }) });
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

/** Sign in as `role`, render the App at `hash`, open the live stream and wait for the pipeline. */
async function openPipeline(role = 'qa_lead', hash = '#/pipeline') {
  const authMe = authMeFor(role);
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrapWithDirectory(authMe, DIRECTORY)) });
  fake.on('POST', MY_WORK_PATH, reply(200, { data: { items: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } }));
  fake.on(
    'POST',
    SUMMARY_PATH,
    reply(200, { data: { recipientUserId: authMe.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42 } }),
  );
  // The review panel's effect summary reads the program's SLA configuration (decision G121).
  fake.on('GET', SLA_CONFIG_PATH, () => reply(200, { data: [{ ...PROGRAM_SLA_CONFIG, programCode: 'HAVEN' }], meta: meta({ nextCursor: null }) }));
  fake.on('GET', LIST_PATH, listResponder);
  for (const id of BOARD_IDS) fake.on('GET', `${LIST_PATH}/${id}`, recordResponder(id));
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

// ---------------------------------------------------------------------------
// DOM helpers

function main() {
  return document.getElementById('main-content');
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

/** The actions button of a card: in the card's list item, named "Actions for {ID}". */
function actionsButtonFor(id) {
  const item = cardFor(id)?.closest('li');
  return item ? within(item).queryByRole('button', { name: `Actions for ${id}` }) : null;
}

async function openMenu(user, id) {
  await user.click(actionsButtonFor(id));
  return screen.findByRole('menu', {}, FIND);
}

function menuItemNames(menu) {
  return within(menu)
    .getAllByRole('menuitem')
    .map((item) => (item.textContent ?? '').replace(/\s+/g, ' ').trim());
}

function hashQuery() {
  const hash = window.location.hash;
  const mark = hash.indexOf('?');
  return new URLSearchParams(mark >= 0 ? hash.slice(mark + 1) : '');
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

/** The review decision panel inside `root`: the data-shortcut-region element holding the h2 "Review decision". */
function queryReviewPanel(root) {
  const heading = within(root).queryByRole('heading', { level: 2, name: 'Review decision', hidden: true });
  return heading?.closest(`[${SHORTCUT_REGION_ATTR}]`) ?? null;
}

async function findReviewPanel(id) {
  return waitFor(() => {
    const panel = querySidePanel(id);
    const review = panel ? queryReviewPanel(panel) : null;
    if (!review) throw new Error(`No review decision panel in the side panel of ${id}`);
    return review;
  }, FIND);
}

function checkedRadios(root) {
  return within(root)
    .queryAllByRole('radio', { hidden: true })
    .filter((radio) => radio.getAttribute('aria-checked') === 'true' || radio.checked === true);
}

/** The decision radio named by its ACTION_LABELS label (the name starts with the label), or null. */
function radioFor(root, action) {
  const escaped = ACTION_LABELS[action].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return within(root).queryByRole('radio', { name: new RegExp(`^${escaped}`), hidden: true });
}

function isChecked(radio) {
  return radio?.getAttribute('aria-checked') === 'true' || radio?.checked === true;
}

/** The review decisions the panel offers, in REVIEW_KEYS order. */
function offeredDecisions(root) {
  return REVIEW_KEYS.filter((action) => radioFor(root, action));
}

function renders() {
  return globalThis[RENDERS_KEY] ?? [];
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
  delete globalThis[RENDERS_KEY];
  server = { rows: new Map(), records: new Map(), storeRev: 42 };
  put(REVIEW_CARD, [...REVIEW_KEYS, 'restoreDraft', ...BULK_KEYS]);
  put(REVIEW_CARD_TWO, [...REVIEW_KEYS]);
  put(UNHOSTED_CARD, ['restoreDraft', ...BULK_KEYS]);
});

afterEach(() => {
  live?.restore();
  live = undefined;
  delete globalThis[RENDERS_KEY];
  resetAppGlobals();
  resetBrowserState();
});

// ---------------------------------------------------------------------------

describe('the actions button on a Submitted card', () => {
  // @spec UI-WORK-CARD-005
  it('gives a QA Lead\'s Submitted card whose allowedActions holds a review decision the actions button "Actions for {ID}", beside the card button', async () => {
    await openPipeline('qa_lead');
    await findCard(REVIEW_CARD);

    const button = actionsButtonFor(REVIEW_CARD);
    expect(button, 'an actions button for the card awaiting review').not.toBeNull();
    expect(cardFor(REVIEW_CARD).contains(button), 'not nested inside the card button').toBe(false);
    expect(actionsButtonFor(REVIEW_CARD_TWO)).not.toBeNull();
  });

  // @spec UI-WORK-CARD-005
  it('gives no actions button to a card whose allowedActions holds only an unhosted More actions key and bulk keys', async () => {
    await openPipeline('qa_lead');
    await findCard(UNHOSTED_CARD);
    await findCard(REVIEW_CARD);

    expect(actionsButtonFor(UNHOSTED_CARD)).toBeNull();
  });

  // @spec UI-WORK-CARD-005
  it('gives a Program Director no actions button, even on a card whose allowedActions names the review decisions', async () => {
    // Contrived rows: a Program Director never holds the review decisions; the keys isolate the role rule.
    await openPipeline('program_director');
    await findCard(REVIEW_CARD);

    expect(within(main()).queryAllByRole('button', { name: /^Actions for / })).toEqual([]);
  });
});

describe('the card actions menu', () => {
  // @spec UI-WORK-CARD-006, EVAL-ACTIONS-012
  it('lists the hosted review decisions in the reader\'s allowedActions by their UI-DS labels, never a bulk key or an unhosted More actions key', async () => {
    const { user } = await openPipeline('qa_lead');
    await findCard(REVIEW_CARD);
    // The coaching and verification keys join the list in slice 6 (ActionPanel-shared-form.test.jsx pins it whole).
    expect(DECISION_ACTIONS_HOSTED).toEqual(expect.arrayContaining(REVIEW_KEYS));

    const menu = await openMenu(user, REVIEW_CARD);
    expect([...menuItemNames(menu)].sort()).toEqual(REVIEW_KEYS.map((key) => ACTION_LABELS[key]).sort());
    // restoreDraft is allowed but the pipeline never hosts Restore (work-queues Decisions, "Restore from the pipeline"); the bulk keys run only from a table selection.
    expect(menu.textContent).not.toContain(ACTION_LABELS.restoreDraft);
    // The bulk keys share their single-record action's label ("Assign to Operations", "Accept and close"), so a
    // listed bulk key shows as one entry more than the hosted decisions with that label.
    for (const key of BULK_KEYS) {
      const hosted = REVIEW_KEYS.filter((review) => ACTION_LABELS[review] === ACTION_LABELS[key]).length;
      expect(menuItemNames(menu).filter((name) => name === ACTION_LABELS[key]), key).toHaveLength(hosted);
    }
    // With no hosted More actions entry the More actions group is absent.
    expect(menu.textContent).not.toContain('More actions');
  });

  // @spec UI-WORK-CARD-006
  it('lists only the decisions the record allows, not every hosted decision', async () => {
    put(REVIEW_CARD, ['closeNotEscalated', 'assignToOperations']);
    const { user } = await openPipeline('qa_lead');
    await findCard(REVIEW_CARD);

    const menu = await openMenu(user, REVIEW_CARD);
    expect([...menuItemNames(menu)].sort()).toEqual([ACTION_LABELS.closeNotEscalated, ACTION_LABELS.assignToOperations].sort());
  });

  // @spec UI-WORK-CARD-006, EVAL-ACTIONS-012
  it('groups the decision-panel actions apart from the More actions entries, the decisions first', async () => {
    // Contrived row: deleteDraft on a submitted record puts one hosted More actions entry beside a decision.
    put(REVIEW_CARD, ['closeNotEscalated', 'deleteDraft', 'restoreDraft', 'bulkAssignToOperations']);
    const { user } = await openPipeline('qa_lead');
    await findCard(REVIEW_CARD);

    const menu = await openMenu(user, REVIEW_CARD);
    expect(menuItemNames(menu)).toEqual([ACTION_LABELS.closeNotEscalated, ACTION_LABELS.deleteDraft]);
    const groupLabel = within(menu).getByText('More actions');
    const close = within(menu).getByRole('menuitem', { name: ACTION_LABELS.closeNotEscalated });
    const remove = within(menu).getByRole('menuitem', { name: ACTION_LABELS.deleteDraft });
    expect(close.compareDocumentPosition(groupLabel) & Node.DOCUMENT_POSITION_FOLLOWING, 'the decision before the More actions label').toBeTruthy();
    expect(groupLabel.compareDocumentPosition(remove) & Node.DOCUMENT_POSITION_FOLLOWING, 'Delete draft under the More actions label').toBeTruthy();
    expect(groupLabel.contains(close)).toBe(false);
  });
});

describe('choosing a decision from the card menu', () => {
  // @spec UI-WORK-CARD-007, UI-PAGE-MODE-017, EVAL-ACTIONS-012
  it.each(REVIEW_KEYS)('opens the side panel hosting the review panel with %s preselected', async (action) => {
    const { user } = await openPipeline('qa_lead');
    await findCard(REVIEW_CARD);

    const menu = await openMenu(user, REVIEW_CARD);
    await user.click(within(menu).getByRole('menuitem', { name: ACTION_LABELS[action] }));

    await waitFor(() => expect(hashQuery().get('peek')).toBe(REVIEW_CARD), FIND);
    const review = await findReviewPanel(REVIEW_CARD);
    await waitFor(() => expect(checkedRadios(review)).toHaveLength(1), FIND);
    expect(isChecked(radioFor(review, action)), `${action} is the preselected decision`).toBe(true);
    expect(within(review).getByRole('button', { name: ACTION_LABELS[action], hidden: true })).toBeTruthy();
    // The hosted panel is UI-PAGE's ReviewPanel, told the decision and its side-panel host.
    expect(renders().some((r) => r.id === REVIEW_CARD && r.action === action && r.host === 'sidePanel')).toBe(true);
  });
});

describe('no drag interaction; one decision panel from the card menu and the side panel', () => {
  // @spec EVAL-ACTIONS-008
  it('offers no draggable card and sends nothing when a Submitted card is dragged onto another column', async () => {
    const { fake } = await openPipeline('qa_lead');
    await findCard(REVIEW_CARD);

    expect(main().querySelectorAll('[draggable="true"]')).toHaveLength(0);
    const before = window.location.hash;
    const card = cardFor(REVIEW_CARD);
    const target = main().querySelector('[data-slot="board-column"][data-status="assigned_ops"]');
    await act(async () => {
      fireEvent.dragStart(card);
      fireEvent.dragEnter(target);
      fireEvent.dragOver(target);
      fireEvent.drop(target);
      fireEvent.dragEnd(card);
    });
    expect(window.location.hash).toBe(before);
    expect(fake.requests.filter((r) => r.method === 'POST' && r.path.startsWith(`${LIST_PATH}/`))).toEqual([]);
    expect(cardFor(REVIEW_CARD).closest('[data-slot="board-column"]').getAttribute('data-status')).toBe('submitted');
  });

  // @spec EVAL-ACTIONS-008
  it('opens the same review decision panel from the card menu and from a card opened without a chosen action', async () => {
    const { user } = await openPipeline('qa_lead');
    await findCard(REVIEW_CARD);
    await findCard(REVIEW_CARD_TWO);

    // From the card menu.
    await user.click(within(await openMenu(user, REVIEW_CARD)).getByRole('menuitem', { name: ACTION_LABELS.closeNotEscalated }));
    const fromMenu = await findReviewPanel(REVIEW_CARD);
    const fromMenuDecisions = offeredDecisions(fromMenu);
    expect(fromMenuDecisions).toEqual([...REVIEW_KEYS]);

    // From the other card's button, with no chosen action.
    fireEvent.click(cardFor(REVIEW_CARD_TWO));
    const guard = queryUnsavedChangesDialog();
    if (guard) fireEvent.click(dialogButton(guard, 'Leave without saving'));
    await waitFor(() => expect(hashQuery().get('peek')).toBe(REVIEW_CARD_TWO), FIND);
    const fromPanel = await findReviewPanel(REVIEW_CARD_TWO);
    expect(offeredDecisions(fromPanel)).toEqual(fromMenuDecisions);
    expect(checkedRadios(fromPanel)).toHaveLength(0);

    const hosts = renders().filter((r) => r.host === 'sidePanel');
    expect(hosts.some((r) => r.id === REVIEW_CARD)).toBe(true);
    expect(hosts.some((r) => r.id === REVIEW_CARD_TWO)).toBe(true);
  });
});
