// Pipeline board card actions, src/work/PipelineBoard.jsx (build slice 4,
// sub-slice 4c, area C8): the actions button "Actions for {ID}" on a card
// whose `allowedActions` holds an action the side panel hosts, its menu
// grouped under More actions and limited to the hosted dialogs (in slice 4
// `deleteDraft`; never `restoreDraft`, decision "Restore from the pipeline"), no button for a Program Director or for
// a card with only unhosted or bulk keys, Tab from the card to its actions
// button and on to the next column, Shift+F10 opening the menu, and a chosen
// entry opening the side panel with the evaluation page's dialog hosted.
//
// Staged under tests/_pending/unit/work/; the 4c pre-flight moves it
// unchanged to tests/unit/work/, so the imports below are relative to that
// final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (Evaluation
// Pipeline Board: Card, Side panel, Keyboard; Build Slices row 4: the side
// panel hosts the Delete draft dialog, so card actions buttons appear for
// that action), the evaluation-page design (Dialogs from More
// actions: one component rendered on the page and in the side panel; Delete
// draft takes a reason when the actor is not the assigned QAS) and decisions
// G87 and G92 in docs/research/slice4/decisions-4.md (the dialogs are
// hostable by the side panel; card actions are verified with the
// Administrator on a Draft card, since in slice 4 only an Administrator gets
// a hosted card action). The decision-panel group of the menu (review,
// coaching and verification decisions) arrives with the panels in slices 5
// and 6, so UI-WORK-CARD-005 to 007 and EVAL-ACTIONS-012 are partial here.
//
// DOM contract (shared with board-keyboard.test.jsx and
// side-panel-dialogs.test.jsx): a card is [data-slot="board-card"] with
// data-evaluation-id; its actions button sits in the card's list item beside
// the card button (a button inside the card button would be nested
// interactive content) with the accessible name "Actions for {ID}"; the menu
// is a role="menu" whose entries are role="menuitem" named by their
// ACTION_LABELS label; the More actions group is labelled "More actions"; the
// Draft column is collapsed until its header button is pressed; the side
// panel is the dialog named by the evaluation ID; the hosted Delete draft
// dialog is the innermost dialog or alertdialog holding the button "Delete
// draft" (its confirm button, UI-PAGE-CONFIRM-003).
//
// Summary rows carry `allowedActions` as action keys; the full record read
// carries `{ action, requires, minLength }` entries (EVAL design, Endpoints
// and EvaluationSummary).
//
// Vitest project 'ui' (jsdom), real timers. Test data only: every name, MRN
// and ID is fictional.

import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { maskMrn } from '../../../src/domain/masking.js';
import { ACTION_LABELS } from '../../../src/ui/labels.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { createFakeApi, reply, replyError, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow } from '../../helpers/server/signin-app-harness.js';
import { CN_ID } from '../../helpers/server/eval-domain-fixtures.js';
import { createFakeEventSources, heartbeatEvent, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import { DIRECTORY, ownDraft, PEOPLE, submittedForReview } from '../../helpers/ui/evaluation-projections.js';
import { authMeFor, bootstrapWithDirectory } from '../../helpers/ui/work-item-fixtures.js';

vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const FIND = { timeout: 15000 };
const LIST_PATH = '/api/evaluations';
const MY_WORK_PATH = '/api/work-items/queries/myWork';
const SUMMARY_PATH = '/api/notifications/queries/summary';

// Draft column: a deletable draft, a second deletable draft and a draft whose
// only key (restoreDraft) has no dialog on the pipeline: the pipeline never hosts Restore (work-queues Decisions, "Restore from the pipeline").
const DELETABLE = 'EV-1501';
const DELETABLE_TWO = 'EV-1503';
const UNHOSTED_DRAFT = 'EV-1502';
// QA Lead review column: bulk keys only. Every decision key is hosted from
// slice 6 (the review decisions from slice 5, the coaching and verification
// decisions with their panels; UI-WORK-CARD-006), so a card listing one gets
// an actions button. Contrived keys for a submitted record: the test isolates
// the hosting rule.
const REVIEW_CARD = 'EV-1601';
const REVIEW_KEYS = ['bulkAssignToOperations', 'bulkAcceptCoaching'];

const BOARD_IDS = [DELETABLE, UNHOSTED_DRAFT, DELETABLE_TWO, REVIEW_CARD];

// ---------------------------------------------------------------------------
// Rows and records

/** An EvaluationSummary row with `allowedActions` as keys. */
function summaryRow(id, status, allowedActions) {
  const draft = status === 'draft';
  return {
    id,
    version: 4,
    status,
    programCode: 'HAVEN',
    careNavigatorId: CN_ID,
    careNavigatorNameSnapshot: 'Test Navigator One',
    qasUserId: PEOPLE.qas.id,
    assignedQasUserId: PEOPLE.qas.id,
    assignedOpsUserId: null,
    score: draft ? null : 92,
    scoreClassification: draft ? null : 'meets_standard',
    effectiveSeverity: draft ? null : 'meets_standard',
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

/** One `allowedActions` entry of the full record read. */
function allowedEntry(action, requires = {}) {
  return {
    action,
    requires: { reason: false, comment: false, instructions: false, breach: false, duplicateAcknowledgement: false, nextStageOwner: false, returnReasonCodes: false, ...requires },
    minLength: requires.reason ? 10 : null,
  };
}

/** The full read of a draft without an encounter (no open attempt), as the Administrator reads it. */
function fullDraft(id, keys) {
  return ownDraft({
    id,
    version: 4,
    slaAttempts: [],
    activeAttempt: null,
    allowedActions: keys.map((key) => allowedEntry(key, key === 'deleteDraft' ? { reason: true } : {})),
  });
}

// ---------------------------------------------------------------------------
// The scripted server

let server;
let live;

function meta(extra = {}) {
  return { storeEpoch: STORE_EPOCH, storeRev: server.storeRev, ...extra };
}

function put(row, record) {
  server.rows.set(row.id, row);
  server.records.set(row.id, record);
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
async function openPipeline(role, hash = '#/pipeline') {
  const authMe = authMeFor(role);
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrapWithDirectory(authMe, DIRECTORY)) });
  fake.on('POST', MY_WORK_PATH, reply(200, { data: { items: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } }));
  fake.on(
    'POST',
    SUMMARY_PATH,
    reply(200, { data: { recipientUserId: authMe.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42 } }),
  );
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

/** The actions button of a card: in the card's list item, named "Actions for {ID}". */
function actionsButtonFor(id) {
  const item = cardFor(id)?.closest('li');
  return item ? within(item).queryByRole('button', { name: `Actions for ${id}` }) : null;
}

/** Every actions button on the board. */
function allActionsButtons() {
  return within(main()).queryAllByRole('button', { name: /^Actions for / });
}

/** Expand the collapsed Draft column and wait for its cards. */
async function openDraftColumn(user, ids = [DELETABLE, UNHOSTED_DRAFT, DELETABLE_TWO]) {
  await waitFor(() => expect(column('draft')).not.toBeNull(), FIND);
  const toggle = within(column('draft')).getByRole('button', { name: /^Draft/ });
  if (toggle.getAttribute('aria-expanded') !== 'true') await user.click(toggle);
  for (const id of ids) await findCard(id);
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

/**
 * The side panel: the dialog named by the evaluation ID (its Sheet title, through aria-labelledby). A
 * modal dialog hosted over the sheet sets aria-hidden on the sheet itself, and Testing Library computes
 * no accessible name for an aria-hidden element, so the title is read through aria-labelledby directly.
 */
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

/** The hosted Delete draft dialog: the innermost dialog holding the button "Delete draft". */
function queryDeleteDialog() {
  const all = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].filter((el) =>
    [...el.querySelectorAll('button')].some((b) => (b.textContent ?? '').trim() === ACTION_LABELS.deleteDraft),
  );
  return all.find((el) => !all.some((other) => other !== el && el.contains(other))) ?? null;
}

async function findDeleteDialog() {
  return waitFor(() => {
    const dialog = queryDeleteDialog();
    if (!dialog) throw new Error('No Delete draft dialog');
    return dialog;
  }, FIND);
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
  server = { rows: new Map(), records: new Map(), storeRev: 42 };
  put(summaryRow(DELETABLE, 'draft', ['deleteDraft', 'restoreDraft']), fullDraft(DELETABLE, ['deleteDraft', 'restoreDraft']));
  put(summaryRow(UNHOSTED_DRAFT, 'draft', ['restoreDraft']), fullDraft(UNHOSTED_DRAFT, ['restoreDraft']));
  put(summaryRow(DELETABLE_TWO, 'draft', ['deleteDraft']), fullDraft(DELETABLE_TWO, ['deleteDraft']));
  put(summaryRow(REVIEW_CARD, 'submitted', REVIEW_KEYS), submittedForReview({ id: REVIEW_CARD, allowedActions: REVIEW_KEYS.map((key) => allowedEntry(key)) }));
});

afterEach(() => {
  live?.restore();
  live = undefined;
  resetAppGlobals();
  resetBrowserState();
});

// ---------------------------------------------------------------------------

describe('the card actions button', () => {
  // @spec UI-WORK-CARD-005
  it('gives a card whose allowedActions holds a hosted dialog an actions button named "Actions for {ID}", beside the card button', async () => {
    const { user } = await openPipeline('administrator');
    await openDraftColumn(user);

    const button = actionsButtonFor(DELETABLE);
    expect(button, 'an actions button for the deletable draft').not.toBeNull();
    expect(cardFor(DELETABLE).contains(button), 'not nested inside the card button').toBe(false);
    expect(actionsButtonFor(DELETABLE_TWO)).not.toBeNull();
  });

  // @spec UI-WORK-CARD-005
  it('gives no actions button to a card whose allowedActions holds no hosted action (an unhosted More actions key or bulk keys)', async () => {
    const { user } = await openPipeline('administrator');
    await openDraftColumn(user);
    await findCard(REVIEW_CARD);

    expect(actionsButtonFor(UNHOSTED_DRAFT)).toBeNull();
    expect(actionsButtonFor(REVIEW_CARD)).toBeNull();
    expect(allActionsButtons()).toHaveLength(2);
  });

  // @spec UI-WORK-CARD-005
  it('gives a Program Director no actions button, even on a card whose allowedActions names a hosted action', async () => {
    // Contrived row: a Program Director never holds deleteDraft; the key isolates the role rule.
    put(summaryRow(REVIEW_CARD, 'submitted', ['deleteDraft']), submittedForReview({ id: REVIEW_CARD, allowedActions: [allowedEntry('deleteDraft')] }));
    await openPipeline('program_director');
    await findCard(REVIEW_CARD);

    expect(actionsButtonFor(REVIEW_CARD)).toBeNull();
    expect(allActionsButtons()).toEqual([]);
  });
});

describe('the card actions menu', () => {
  // @spec UI-WORK-CARD-006, EVAL-ACTIONS-012
  it('lists, by its UI-DS label under More actions, only the allowedActions keys whose dialog the side panel hosts', async () => {
    const { user } = await openPipeline('administrator');
    await openDraftColumn(user);

    const menu = await openMenu(user, DELETABLE);
    // restoreDraft is allowed but the pipeline never hosts Restore (work-queues Decisions, "Restore from the pipeline"): not listed.
    expect(menuItemNames(menu)).toEqual([ACTION_LABELS.deleteDraft]);
    expect(menu.textContent).toContain('More actions');
    expect(menu.textContent).not.toContain(ACTION_LABELS.restoreDraft);
  });

  // @spec UI-WORK-CARD-006
  it('never lists a bulk action key', async () => {
    put(
      summaryRow(DELETABLE, 'draft', ['deleteDraft', 'bulkAssignToOperations', 'bulkAcceptCoaching']),
      fullDraft(DELETABLE, ['deleteDraft']),
    );
    const { user } = await openPipeline('administrator');
    await openDraftColumn(user);

    const menu = await openMenu(user, DELETABLE);
    expect(menuItemNames(menu)).toEqual([ACTION_LABELS.deleteDraft]);
  });

  // Contrived row: a draft on the board is never deleted, so restoreDraft never reaches a card; the key isolates
  // the rule that the pipeline hosts no Restore (work-queues design, Decisions "Restore from the pipeline").
  // @spec UI-WORK-CARD-006, UI-WORK-PANEL-020
  it('never lists Restore, in the card menu or in the side panel, even when allowedActions names restoreDraft', async () => {
    put(summaryRow(DELETABLE, 'draft', ['deleteDraft', 'restoreDraft']), fullDraft(DELETABLE, ['deleteDraft', 'restoreDraft']));
    const { user } = await openPipeline('administrator');
    await openDraftColumn(user);

    const menu = await openMenu(user, DELETABLE);
    expect(menuItemNames(menu)).toEqual([ACTION_LABELS.deleteDraft]);
    await user.keyboard('{Escape}');

    await user.click(cardFor(DELETABLE));
    const panel = await findSidePanel(DELETABLE);
    await user.click(await within(panel).findByRole('button', { name: /More actions/i }, FIND));
    const panelMenu = await screen.findByRole('menu', {}, FIND);
    expect(within(panelMenu).getAllByRole('menuitem').map((item) => item.textContent.trim())).toEqual([ACTION_LABELS.deleteDraft]);
  });

  // @spec UI-WORK-CARD-007, UI-WORK-PANEL-020, EVAL-ACTIONS-012
  it('opens the side panel hosting the Delete draft dialog when Delete draft is chosen from the card menu', async () => {
    const { user } = await openPipeline('administrator');
    await openDraftColumn(user);

    const menu = await openMenu(user, DELETABLE);
    await user.click(within(menu).getByRole('menuitem', { name: ACTION_LABELS.deleteDraft }));

    await waitFor(() => expect(hashQuery().get('peek')).toBe(DELETABLE), FIND);
    await findSidePanel(DELETABLE);
    const dialog = await findDeleteDialog();
    // The Administrator is not the assigned QAS: the dialog asks for a reason (UI-PAGE-DIALOG-012).
    expect(within(dialog).getByLabelText(/Reason/i)).toBeTruthy();
  });
});

describe('keyboard', () => {
  // @spec UI-WORK-KEY-002
  it('moves Tab from a card with an actions button to that button', async () => {
    const { user } = await openPipeline('administrator');
    await openDraftColumn(user);

    await act(async () => {
      cardFor(DELETABLE).focus();
    });
    await user.tab();
    expect(document.activeElement).toBe(actionsButtonFor(DELETABLE));
  });

  // @spec UI-WORK-KEY-002
  it('moves Tab from a card without an actions button to the active card of the next column', async () => {
    const { user } = await openPipeline('administrator');
    await openDraftColumn(user);
    await findCard(REVIEW_CARD);

    await act(async () => {
      cardFor(UNHOSTED_DRAFT).focus();
    });
    await user.tab();
    expect(document.activeElement).toBe(cardFor(REVIEW_CARD));
  });

  // @spec UI-WORK-KEY-007
  it('moves Tab from a card actions button to the active card of the next column, past the other cards of its own column', async () => {
    const { user } = await openPipeline('administrator');
    await openDraftColumn(user);
    await findCard(REVIEW_CARD);

    await act(async () => {
      cardFor(DELETABLE).focus();
    });
    await user.tab();
    expect(document.activeElement).toBe(actionsButtonFor(DELETABLE));
    await user.tab();
    expect(document.activeElement).toBe(cardFor(REVIEW_CARD));
  });

  // @spec UI-WORK-KEY-008
  it('opens the card actions menu on Shift+F10 on a card that has one', async () => {
    const { user } = await openPipeline('administrator');
    await openDraftColumn(user);

    await act(async () => {
      cardFor(DELETABLE).focus();
    });
    await user.keyboard('{Shift>}{F10}{/Shift}');
    const menu = await screen.findByRole('menu', {}, FIND);
    expect(menuItemNames(menu)).toEqual([ACTION_LABELS.deleteDraft]);
    // The menu is the card's: the side panel has not opened.
    expect(hashQuery().get('peek')).toBeNull();
  });

  // @spec UI-WORK-KEY-008
  it('opens no menu on Shift+F10 on a card without an actions menu', async () => {
    const { user } = await openPipeline('administrator');
    await openDraftColumn(user);

    await act(async () => {
      cardFor(UNHOSTED_DRAFT).focus();
    });
    await user.keyboard('{Shift>}{F10}{/Shift}');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

describe('no drag interaction', () => {
  // @spec EVAL-ACTIONS-008
  it('offers no draggable card and changes nothing when a card is dragged onto another column', async () => {
    const { fake, user } = await openPipeline('administrator');
    await openDraftColumn(user);
    await findCard(REVIEW_CARD);

    expect(main().querySelectorAll('[draggable="true"]')).toHaveLength(0);
    const before = window.location.hash;
    const card = cardFor(DELETABLE);
    const target = column('submitted');
    await act(async () => {
      fireEvent.dragStart(card);
      fireEvent.dragEnter(target);
      fireEvent.dragOver(target);
      fireEvent.drop(target);
      fireEvent.dragEnd(card);
    });
    expect(window.location.hash).toBe(before);
    expect(fake.requests.filter((r) => r.method === 'POST' && r.path.startsWith(`${LIST_PATH}/`))).toEqual([]);
    expect(queryDeleteDialog()).toBeNull();
    expect(cardFor(DELETABLE).closest('[data-slot="board-column"]').getAttribute('data-status')).toBe('draft');
  });

  // @spec EVAL-ACTIONS-008
  it('offers the action from the card menu and from the side panel, both opening the one Delete draft dialog', async () => {
    const { user } = await openPipeline('administrator');
    await openDraftColumn(user);

    // From the card menu.
    await user.click(within(await openMenu(user, DELETABLE)).getByRole('menuitem', { name: ACTION_LABELS.deleteDraft }));
    const fromMenu = await findDeleteDialog();
    const fromMenuTitle = (fromMenu.getAttribute('aria-labelledby') && document.getElementById(fromMenu.getAttribute('aria-labelledby'))?.textContent) ?? '';
    await user.click(within(fromMenu).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(queryDeleteDialog()).toBeNull(), FIND);

    // From the side panel's More actions, without a chosen action.
    const panel = await findSidePanel(DELETABLE);
    await user.click(within(panel).getByRole('button', { name: /More actions/i }));
    await user.click(within(await screen.findByRole('menu', {}, FIND)).getByRole('menuitem', { name: ACTION_LABELS.deleteDraft }));
    const fromPanel = await findDeleteDialog();
    const fromPanelTitle = (fromPanel.getAttribute('aria-labelledby') && document.getElementById(fromPanel.getAttribute('aria-labelledby'))?.textContent) ?? '';
    expect(fromPanelTitle).toBe(fromMenuTitle);
    expect(within(fromPanel).getByLabelText(/Reason/i)).toBeTruthy();
  });
});
