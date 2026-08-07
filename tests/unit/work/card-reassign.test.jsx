// Pipeline board card menu with Reassign stage owner, src/work/PipelineBoard.jsx
// (build slice 7, sub-slice 7c, area C1): once the side panel hosts the
// Reassign stage owner dialog (`HOSTED_DIALOGS.reassignSlaOwner`, so
// `PIPELINE_ACTIONS_HOSTED` holds `reassignSlaOwner`), a card whose reader's
// `allowedActions` holds `reassignSlaOwner` gets the actions button "Actions
// for {ID}" and its menu lists "Reassign stage owner" in the More actions
// group, after any hosted decision, beside Delete draft and never beside a
// bulk key or a More actions key whose dialog is not hosted yet. This is the
// first hosted action on an Operational Lead card (the Team board) and on a
// QA Lead Draft card (EVAL's QA Lead draft summary). Choosing the entry opens
// the side panel for the record with the evaluation page's own
// ReassignStageOwnerDialog hosted in it, bound to the side panel's read of
// the record.
//
// Staged under tests/_pending/slice7/unit/work/; the 7c pre-flight moves it
// to tests/unit/work/ by removing the `_pending/slice7/` segment (G173), so
// the imports and vi.mock paths below are relative to that final place. The
// patterns are tests/unit/work/card-actions.test.jsx (4c C8) and
// tests/_pending/slice6/unit/work/card-verification-actions.test.jsx (6c C1).
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (Evaluation
// Pipeline Board: Card, Side panel; Swimlanes: the Team board preset; Build
// Slices row 7 "The side panel hosts the reassignment dialog"), the
// evaluation-page design (Dialogs from More actions: one component rendered
// on the page and in the side panel; Reassign stage owner), the SLA design
// (Active Attempt Reassignment: Administrator any stage, QA Lead any stage,
// Operational Lead `ops_coaching` only) and decisions G155, G156 and G160 in
// docs/research/slice7/decisions-7.md (module and props; owner choices
// without the current owner, "QA Lead pool", the empty-choice line with the
// send held; one user per role, so the Operational Lead sees the empty-choice
// state).
//
// Markers (G174): UI-WORK-CARD-006, 007, UI-WORK-PANEL-020 and EVAL-ACTIONS-012
// are [x] (with the correction and Reopen entries of slice 10). A card
// menu never lists `restoreDraft`, which the pipeline never hosts (work-queues Decisions, "Restore from the pipeline"),
// so it stands for an allowed key without a pipeline dialog.
//
// DOM contract (shared with card-actions.test.jsx and
// side-panel-reassign.test.jsx): a card is [data-slot="board-card"] with
// data-evaluation-id; its actions button "Actions for {ID}" sits in the
// card's list item; the menu is role="menu" with role="menuitem" entries
// named by their ACTION_LABELS label and the More actions group labelled
// "More actions"; the Draft column is collapsed until its header button is
// pressed; the side panel is the dialog whose aria-labelledby title is the
// evaluation ID; the Reassign stage owner dialog is the dialog holding the
// button named exactly "Reassign", with one combobox (the owner) and the
// textbox named "Reason" (ReassignStageOwnerDialog.test.jsx, 7a A3).
//
// ReassignStageOwnerDialog is wrapped (vi.mock with importOriginal,
// registered again with vi.doMock before each test so the wrapper runs in the
// App's module graph) to record each mount's bound record on globalThis; the
// wrapper renders the original unchanged.
//
// Vitest project 'ui' (jsdom), real timers. Test data only: every name, MRN
// and ID is fictional.

import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { maskMrn } from '../../../src/domain/masking.js';
import { DECISION_ACTIONS_HOSTED } from '../../../src/evaluation/ActionPanel.jsx';
import { ACTION_LABELS } from '../../../src/ui/labels.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { createFakeApi, reply, replyError, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow } from '../../helpers/server/signin-app-harness.js';
import { CN_ID } from '../../helpers/server/eval-domain-fixtures.js';
import { PROGRAM_SLA_CONFIG } from '../../helpers/server/sla-close-fixtures.js';
import { createFakeEventSources, heartbeatEvent, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import { ownDraft } from '../../helpers/ui/evaluation-projections.js';
import {
  actionEntry,
  DIRECTORY_ONE_PER_ROLE,
  namedReview,
  opsCoachingRecord,
  ownerChoiceLabels,
  PEOPLE,
  poolReview,
  REASSIGN_ENTRY,
  reassignSummary,
  SECOND_USERS,
} from '../../helpers/ui/reassign-projections.js';
import { authMeFor, bootstrapWithDirectory } from '../../helpers/ui/work-item-fixtures.js';

const MOUNTS_KEY = '__groundline7cC1CardReassignMounts';

const recordedReassign = vi.hoisted(() => async (importOriginal) => {
  const mod = await importOriginal();
  if (typeof mod.ReassignStageOwnerDialog !== 'function') return mod;
  const { createElement: h, useEffect } = await import('react');
  function RecordedReassignStageOwnerDialog(props) {
    useEffect(() => {
      const evaluation = props?.evaluation;
      (globalThis.__groundline7cC1CardReassignMounts ??= []).push({
        id: evaluation?.id,
        version: evaluation?.version,
        attemptId: evaluation?.activeAttempt?.attemptId ?? null,
      });
    }, []);
    return h(mod.ReassignStageOwnerDialog, props);
  }
  return { ...mod, ReassignStageOwnerDialog: RecordedReassignStageOwnerDialog };
});
vi.mock('../../../src/evaluation/dialogs/ReassignStageOwnerDialog.jsx', recordedReassign);

// renderApp re-imports the module graph (vi.resetModules); registering the mock again before each test lets its
// factory run in the same graph as the App.
beforeEach(() => {
  vi.doMock('../../../src/evaluation/dialogs/ReassignStageOwnerDialog.jsx', recordedReassign);
});

vi.setConfig({ testTimeout: 30000 });

/** Let pending promise reactions and React work settle under real timers (the harness `settle` needs fake timers). */
async function settle(rounds = 10) {
  await act(async () => {
    for (let i = 0; i < rounds; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

// Transform the App's module graph once before the first test, outside any test's time limit.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const FIND = { timeout: 15000 };
const LIST_PATH = '/api/evaluations';
const MY_WORK_PATH = '/api/work-items/queries/myWork';
const SUMMARY_PATH = '/api/notifications/queries/summary';
const SLA_CONFIG_PATH = '/api/program-sla-configs';
const TEAM_BOARD = '#/pipeline?status=assigned_ops,coaching_delivered&lanes=owner';
const REASSIGN = ACTION_LABELS.reassignSlaOwner;
const REVIEW_KEYS = Object.freeze(['closeNotEscalated', 'returnForRework', 'assignToOperations']);

// Cards. Administrator Draft card: Delete draft and Reassign beside two More actions keys unhosted in slice 7 and a
// bulk key. QA Lead review cards: the review decisions with and without Reassign; a pool-owned and a named-owner
// QA Lead Review with Reassign only. QA Lead Draft card: EVAL's QA Lead draft summary. Team board cards: With
// Operations with and without Reassign.
const ADMIN_DRAFT = 'EV-1701';
const REVIEW_CARD = 'EV-1702';
const REVIEW_NO_REASSIGN = 'EV-1703';
const POOL_CARD = 'EV-1704';
const NAMED_CARD = 'EV-1705';
const QA_DRAFT = 'EV-1706';
const OPS_CARD = 'EV-1707';
const OPS_NO_REASSIGN = 'EV-1708';
const BOARD_IDS = [ADMIN_DRAFT, REVIEW_CARD, REVIEW_NO_REASSIGN, POOL_CARD, NAMED_CARD, QA_DRAFT, OPS_CARD, OPS_NO_REASSIGN];

const ADMIN_DRAFT_KEYS = Object.freeze(['deleteDraft', 'reassignSlaOwner', 'restoreDraft', 'bulkAssignToOperations']);

// ---------------------------------------------------------------------------
// Rows and records

/** The action key of an `allowedActions` entry (rows carry keys, full reads carry entries). */
const keyOf = (entry) => (typeof entry === 'string' ? entry : entry.action);

/** The EvaluationSummary row of `record`, with `allowedActions` as keys (`keys` overrides them). */
function rowOf(record, keys = record.allowedActions.map(keyOf)) {
  const draft = record.status === 'draft';
  return {
    id: record.id,
    version: record.version,
    status: record.status,
    programCode: 'HAVEN',
    careNavigatorId: CN_ID,
    careNavigatorNameSnapshot: 'Test Navigator One',
    qasUserId: PEOPLE.qas.id,
    assignedQasUserId: PEOPLE.qas.id,
    assignedOpsUserId: record.assignedOpsUserId ?? null,
    score: draft ? null : 92,
    scoreClassification: draft ? null : 'meets_standard',
    effectiveSeverity: draft ? null : 'meets_standard',
    flags: [],
    mrnMasked: maskMrn(`SYN-72${record.id.slice(3)}`),
    encounterTypeId: null,
    encounterLocal: null,
    encounterAtIso: null,
    timezone: 'America/New_York',
    createdAtIso: '2026-10-07T17:00:00.000Z',
    updatedAtIso: '2026-10-07T17:00:00.000Z',
    coachingDraftSavedAtIso: null,
    allowedActions: keys,
    activeAttempt: record.activeAttempt ?? null,
  };
}

const reviewEntries = () => REVIEW_KEYS.map((key) => actionEntry(key));

function records() {
  return [
    [
      ownDraft({
        id: ADMIN_DRAFT,
        version: 4,
        allowedActions: [actionEntry('deleteDraft', { reason: true }, 10), REASSIGN_ENTRY, actionEntry('restoreDraft')],
      }),
      ADMIN_DRAFT_KEYS,
    ],
    [poolReview({ id: REVIEW_CARD, allowedActions: [...reviewEntries(), REASSIGN_ENTRY] }), [...REVIEW_KEYS, 'reassignSlaOwner', 'bulkAssignToOperations']],
    [poolReview({ id: REVIEW_NO_REASSIGN, allowedActions: reviewEntries() }), [...REVIEW_KEYS, 'bulkAssignToOperations']],
    [poolReview({ id: POOL_CARD }), undefined],
    [namedReview({ id: NAMED_CARD, owner: PEOPLE.qa_lead }), undefined],
    [reassignSummary({ id: QA_DRAFT }), undefined],
    [opsCoachingRecord({ id: OPS_CARD }), undefined],
    [opsCoachingRecord({ id: OPS_NO_REASSIGN, allowedActions: [] }), undefined],
  ];
}

// ---------------------------------------------------------------------------
// The scripted server

let server;
let live;

function meta(extra = {}) {
  return { storeEpoch: STORE_EPOCH, storeRev: server.storeRev, ...extra };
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

/** Sign in as `role` with `directory` as the bootstrap's users, render the App at `hash` and open the live stream. */
async function openPipeline(role, hash = '#/pipeline', { directory = DIRECTORY_ONE_PER_ROLE } = {}) {
  const authMe = authMeFor(role);
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrapWithDirectory(authMe, directory)) });
  fake.on('POST', MY_WORK_PATH, reply(200, { data: { items: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } }));
  fake.on(
    'POST',
    SUMMARY_PATH,
    reply(200, { data: { recipientUserId: authMe.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42 } }),
  );
  // A review card opened in the side panel also renders the review panel, whose effect summaries read the program's SLA configuration.
  fake.on('GET', SLA_CONFIG_PATH, () => reply(200, { data: [{ ...PROGRAM_SLA_CONFIG, programCode: 'HAVEN' }], meta: meta({ nextCursor: null }) }));
  fake.on('GET', LIST_PATH, listResponder);
  for (const id of BOARD_IDS) fake.on('GET', `${LIST_PATH}/${id}`, recordResponder(id));
  scriptLiveRoutes(fake);
  live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  await renderApp({ fake, hash });
  await screen.findByRole('heading', { level: 1, name: /Pipeline|Team board/, hidden: true }, FIND);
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

function actionsButtonFor(id) {
  const item = cardFor(id)?.closest('li');
  return item ? within(item).queryByRole('button', { name: `Actions for ${id}` }) : null;
}

/** Expand the collapsed Draft column and wait for `ids`. */
async function openDraftColumn(user, ids) {
  await waitFor(() => expect(column('draft')).not.toBeNull(), FIND);
  const toggle = within(column('draft')).getByRole('button', { name: /^Draft/ });
  if (toggle.getAttribute('aria-expanded') !== 'true') await user.click(toggle);
  for (const id of ids) await findCard(id);
}

async function openMenu(user, id) {
  const button = actionsButtonFor(id);
  expect(button, `an actions button on ${id}`).not.toBeNull();
  await user.click(button);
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

/**
 * The Reassign stage owner dialog: the innermost dialog holding the button named exactly "Reassign", else the dialog
 * titled "Reassign stage owner" (with no eligible owner it offers Close only, UI-PAGE-DIALOG-018).
 */
function queryReassignDialog() {
  const all = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].filter((el) => within(el).queryByRole('button', { name: 'Reassign', hidden: true }));
  return all.find((el) => !all.some((other) => other !== el && el.contains(other))) ?? screen.queryAllByRole('dialog', { name: REASSIGN, hidden: true }).at(-1) ?? null;
}

async function findReassignDialog() {
  return waitFor(() => {
    const dialog = queryReassignDialog();
    if (!dialog) throw new Error('No Reassign stage owner dialog');
    return dialog;
  }, FIND);
}

/** Open the dialog's owner combobox (its only one) and return the option labels, in order. */
async function ownerOptions(user, dialog) {
  const boxes = within(dialog).getAllByRole('combobox');
  expect(boxes, 'the owner choice is the only combobox in the dialog').toHaveLength(1);
  await user.click(boxes[0]);
  await settle(10);
  return screen.queryAllByRole('option').map((o) => (o.textContent ?? '').replace(/\s+/g, ' ').trim());
}

/** Choose Reassign stage owner from the card menu of `id` and return the side panel and the hosted dialog. */
async function reassignFromCard(user, id) {
  const menu = await openMenu(user, id);
  await user.click(within(menu).getByRole('menuitem', { name: REASSIGN }));
  await waitFor(() => expect(hashQuery().get('peek')).toBe(id), FIND);
  const panel = await findSidePanel(id);
  const dialog = await findReassignDialog();
  return { panel, dialog };
}

function mounts() {
  return globalThis[MOUNTS_KEY] ?? [];
}

const squash = (value) => String(value ?? '').replace(/\s+/g, '');
const sorted = (list) => [...list].sort();

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
  delete globalThis[MOUNTS_KEY];
  server = { rows: new Map(), records: new Map(), storeRev: 42 };
  for (const [record, keys] of records()) {
    server.rows.set(record.id, rowOf(record, keys));
    server.records.set(record.id, record);
  }
});

afterEach(() => {
  live?.restore();
  live = undefined;
  delete globalThis[MOUNTS_KEY];
  resetAppGlobals();
  resetBrowserState();
});

// ---------------------------------------------------------------------------

describe('the card menu lists Reassign stage owner', () => {
  // @spec UI-WORK-CARD-006, EVAL-ACTIONS-012
  it('lists Reassign stage owner beside Delete draft under More actions on an Administrator Draft card, never a bulk key or an unhosted More actions key', async () => {
    const { user } = await openPipeline('administrator');
    await openDraftColumn(user, [ADMIN_DRAFT]);

    const menu = await openMenu(user, ADMIN_DRAFT);
    expect(sorted(menuItemNames(menu))).toEqual(sorted([ACTION_LABELS.deleteDraft, REASSIGN]));
    expect(menu.textContent).toContain('More actions');
    // restoreDraft is allowed, but the pipeline never hosts Restore (work-queues Decisions, "Restore from the pipeline"); the bulk key is never listed.
    expect(menu.textContent).not.toContain(ACTION_LABELS.restoreDraft);
    expect(within(menu).getAllByRole('menuitem')).toHaveLength(2);
  });

  // @spec UI-WORK-CARD-006, EVAL-ACTIONS-012
  it('groups the review decisions first and Reassign stage owner under More actions on a QA Lead review card, without the bulk key', async () => {
    const { user } = await openPipeline('qa_lead');
    await findCard(REVIEW_CARD);

    const menu = await openMenu(user, REVIEW_CARD);
    const decisions = DECISION_ACTIONS_HOSTED.filter((key) => REVIEW_KEYS.includes(key)).map((key) => ACTION_LABELS[key]);
    expect(decisions).toHaveLength(REVIEW_KEYS.length);
    // bulkAssignToOperations shares its label with Assign to Operations, so the exact list proves it is not listed again.
    expect(menuItemNames(menu)).toEqual([...decisions, REASSIGN]);

    const groupLabel = within(menu).getByText('More actions');
    const items = within(menu).getAllByRole('menuitem');
    const reassign = within(menu).getByRole('menuitem', { name: REASSIGN });
    for (const decision of items.slice(0, decisions.length)) {
      expect(decision.compareDocumentPosition(groupLabel) & Node.DOCUMENT_POSITION_FOLLOWING, 'each decision before the More actions label').toBeTruthy();
    }
    expect(groupLabel.compareDocumentPosition(reassign) & Node.DOCUMENT_POSITION_FOLLOWING, 'Reassign stage owner under the More actions label').toBeTruthy();
  });

  // @spec UI-WORK-CARD-006, SLA-UI-005
  it('does not list Reassign stage owner, nor a More actions group, when the reader allowedActions lacks reassignSlaOwner', async () => {
    const { user } = await openPipeline('qa_lead');
    await findCard(REVIEW_NO_REASSIGN);

    const menu = await openMenu(user, REVIEW_NO_REASSIGN);
    expect(menu.textContent).not.toContain(REASSIGN);
    expect(menu.textContent).not.toContain('More actions');
  });

  // @spec UI-WORK-CARD-006, EVAL-ACTIONS-012
  it('gives a QA Lead Draft card (the QA Lead draft summary) an actions button whose menu lists Reassign stage owner under More actions', async () => {
    const { user } = await openPipeline('qa_lead');
    await openDraftColumn(user, [QA_DRAFT]);

    expect(actionsButtonFor(QA_DRAFT), 'an actions button on the QA Lead Draft card').not.toBeNull();
    const menu = await openMenu(user, QA_DRAFT);
    expect(menuItemNames(menu)).toEqual([REASSIGN]);
    expect(menu.textContent).toContain('More actions');
  });

  // @spec UI-WORK-CARD-006, EVAL-ACTIONS-012, SLA-UI-005
  it('gives an Operational Lead With Operations card on the Team board an actions button listing Reassign stage owner, and none to a card without the key', async () => {
    const { user } = await openPipeline('ops_lead', TEAM_BOARD);
    await findCard(OPS_CARD);
    await findCard(OPS_NO_REASSIGN);

    expect(actionsButtonFor(OPS_NO_REASSIGN)).toBeNull();
    const menu = await openMenu(user, OPS_CARD);
    expect(menuItemNames(menu)).toEqual([REASSIGN]);
    expect(menu.textContent).toContain('More actions');
  });
});

describe('choosing Reassign stage owner from the card menu', () => {
  // @spec UI-WORK-CARD-007, UI-WORK-PANEL-020, EVAL-ACTIONS-012
  it('opens the side panel for the card hosting the Reassign stage owner dialog, offering the named QA Lead for a pool-owned QA Lead Review', async () => {
    const { user } = await openPipeline('qa_lead');
    await findCard(POOL_CARD);

    const { panel, dialog } = await reassignFromCard(user, POOL_CARD);
    expect(panel).not.toBeNull();
    expect(within(dialog).getByRole('textbox', { name: /reason/i })).toBeTruthy();
    const record = server.records.get(POOL_CARD);
    const options = await ownerOptions(user, dialog);
    expect(options).toEqual([PEOPLE.qa_lead.name]);
    expect(options).toEqual(ownerChoiceLabels(record, DIRECTORY_ONE_PER_ROLE));
    // The hosted dialog is the evaluation page's component, bound to this record.
    expect(mounts()).toEqual([{ id: POOL_CARD, version: record.version, attemptId: record.activeAttempt.attemptId }]);
  });

  // @spec UI-WORK-CARD-007, UI-WORK-PANEL-020, EVAL-ACTIONS-012
  it('opens the same hosted dialog for an Administrator on a named-owner QA Lead Review, offering the QA Lead pool', async () => {
    const { user } = await openPipeline('administrator');
    await findCard(NAMED_CARD);

    const { dialog } = await reassignFromCard(user, NAMED_CARD);
    const options = await ownerOptions(user, dialog);
    expect(options).toEqual(['QA Lead pool']);
    expect(options).toEqual(ownerChoiceLabels(server.records.get(NAMED_CARD), DIRECTORY_ONE_PER_ROLE));
    expect(mounts().map((m) => m.id)).toEqual([NAMED_CARD]);
  });

  // @spec UI-WORK-CARD-007, UI-WORK-PANEL-020, EVAL-ACTIONS-012
  it('opens the hosted dialog bound to the QA Lead draft summary from a QA Lead Draft card, offering the other active QAS', async () => {
    const directory = [...DIRECTORY_ONE_PER_ROLE, SECOND_USERS.qasTwo];
    const { user } = await openPipeline('qa_lead', '#/pipeline', { directory });
    await openDraftColumn(user, [QA_DRAFT]);

    const { dialog } = await reassignFromCard(user, QA_DRAFT);
    const summary = server.records.get(QA_DRAFT);
    const options = await ownerOptions(user, dialog);
    expect(options).toEqual([SECOND_USERS.qasTwo.name]);
    expect(options).toEqual(ownerChoiceLabels(summary, directory));
    expect(mounts()).toEqual([{ id: QA_DRAFT, version: summary.version, attemptId: summary.activeAttempt.attemptId }]);
  });

  // @spec UI-WORK-CARD-007, UI-WORK-PANEL-020, EVAL-ACTIONS-012, UI-PAGE-DIALOG-018
  it('opens the hosted dialog from the Team board for the Operational Lead, showing the empty-choice line with nothing to send (one user per role, G160)', async () => {
    const { user } = await openPipeline('ops_lead', TEAM_BOARD);
    await findCard(OPS_CARD);

    const { dialog } = await reassignFromCard(user, OPS_CARD);
    expect(squash(within(dialog).getByRole('status').textContent)).toContain(squash('No other eligible owner for Ops Coaching in Haven.'));
    expect(within(dialog).queryByRole('button', { name: 'Reassign' })).toBeNull();
    expect(within(dialog).queryByRole('textbox')).toBeNull();
    expect(within(dialog).getAllByRole('button', { name: 'Close' }).length).toBeGreaterThanOrEqual(1);
    expect(mounts().map((m) => m.id)).toEqual([OPS_CARD]);
  });
});
