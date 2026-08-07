// The pipeline side panel hosting the Reassign stage owner dialog,
// src/work/PipelineSidePanel.jsx (build slice 7, sub-slice 7c, area C1):
// `HOSTED_DIALOGS` renders the evaluation page's ReassignStageOwnerDialog
// (src/evaluation/dialogs/ReassignStageOwnerDialog.jsx, G155) for
// `reassignSlaOwner`. Opened from a card's More actions entry, the panel
// hosts that dialog bound to the panel's own read of the record (the bound
// version and open attempt, the deadline sentence beside the attempt's
// SlaChip, no breach fields) and the dialog sends from the panel the same
// request the page sends; Cancel closes the dialog and leaves the panel open.
// The dialog the panel's own More actions opens and the dialog the
// evaluation page's header More actions opens are one component with one
// layout. The guard, revoke, toast and card-after-reassignment rules of the
// hosted dialog are area C2 (side-panel-reassign-guard.test.jsx).
//
// Staged under tests/_pending/slice7/unit/work/; the 7c pre-flight moves it
// to tests/unit/work/ by removing the `_pending/slice7/` segment (G173), so
// the imports and vi.mock paths below are relative to that final place. The
// pattern is tests/unit/work/side-panel-dialogs.test.jsx (4c C8).
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (Evaluation
// Pipeline Board: Side panel and its Rules; Build Slices row 7), the
// evaluation-page design (Dialogs from More actions: one component rendered
// on the page and in the side panel; Reassign stage owner: eligible owners,
// reason, "The deadline stays {deadline}."), the SLA design (Active Attempt
// Reassignment: the request body `{ baseVersion, attemptId, newOwner, reason }`)
// and decisions G154, G155 and G156 in docs/research/slice7/decisions-7.md.
//
// Markers (G174): UI-WORK-PANEL-020, UI-PAGE-DIALOG-015 and EVAL-ACTIONS-012
// are [x] (with the correction and Reopen dialogs of slice 10).
//
// DOM contract: as in card-reassign.test.jsx; the side panel's More actions
// control is a button named "More actions" whose menu holds role="menuitem"
// entries; the evaluation page header's More actions button is found through
// pageHeader() of tests/helpers/ui/evaluation-projections.js; the open
// attempt's chip carries data-slot="sla-chip".
//
// ReassignStageOwnerDialog is wrapped (vi.mock with importOriginal,
// registered again with vi.doMock before each test) to record each mount's
// bound record and handler props on globalThis; the wrapper renders the
// original unchanged.
//
// Vitest project 'ui' (jsdom), real timers. Test data only: every name, MRN
// and ID is fictional.

import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { maskMrn } from '../../../src/domain/masking.js';
import { ACTION_LABELS } from '../../../src/ui/labels.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { createFakeApi, reply, replyError, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow } from '../../helpers/server/signin-app-harness.js';
import { CN_ID } from '../../helpers/server/eval-domain-fixtures.js';
import { PROGRAM_SLA_CONFIG } from '../../helpers/server/sla-close-fixtures.js';
import { createFakeEventSources, heartbeatEvent, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import { pageHeader } from '../../helpers/ui/evaluation-projections.js';
import {
  afterReassignment,
  DIRECTORY_ONE_PER_ROLE,
  ownerChoiceLabels,
  PEOPLE,
  poolReview,
} from '../../helpers/ui/reassign-projections.js';
import { authMeFor, bootstrapWithDirectory } from '../../helpers/ui/work-item-fixtures.js';

const MOUNTS_KEY = '__groundline7cC1PanelReassignMounts';

const recordedReassign = vi.hoisted(() => async (importOriginal) => {
  const mod = await importOriginal();
  if (typeof mod.ReassignStageOwnerDialog !== 'function') return mod;
  const { createElement: h, useEffect } = await import('react');
  function RecordedReassignStageOwnerDialog(props) {
    useEffect(() => {
      const evaluation = props?.evaluation;
      (globalThis.__groundline7cC1PanelReassignMounts ??= []).push({
        id: evaluation?.id,
        version: evaluation?.version,
        attemptId: evaluation?.activeAttempt?.attemptId ?? null,
        onClose: typeof props?.onClose,
        onDone: typeof props?.onDone,
      });
    }, []);
    return h(mod.ReassignStageOwnerDialog, props);
  }
  return { ...mod, ReassignStageOwnerDialog: RecordedReassignStageOwnerDialog };
});
vi.mock('../../../src/evaluation/dialogs/ReassignStageOwnerDialog.jsx', recordedReassign);

// renderApp re-imports the module graph (vi.resetModules); registering the mock again before each test lets its
// factory run in the same graph as the App, so the page and the side panel share one wrapped component.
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
const REASSIGN = ACTION_LABELS.reassignSlaOwner;
const REASON = 'The QA Lead pool is short this week; moving the review to a named lead.';

// A pool-owned QA Lead Review whose Administrator read offers Reassign only, and a second card for the board.
const POOL_CARD = 'EV-1711';
const OTHER_CARD = 'EV-1712';
const BOARD_IDS = [POOL_CARD, OTHER_CARD];
const REASSIGN_PATH = `${LIST_PATH}/${POOL_CARD}/actions/reassignSlaOwner`;

// ---------------------------------------------------------------------------
// Rows and records

const keyOf = (entry) => (typeof entry === 'string' ? entry : entry.action);

/** The EvaluationSummary row of `record`, with `allowedActions` as keys. */
function rowOf(record) {
  return {
    id: record.id,
    version: record.version,
    status: record.status,
    programCode: 'HAVEN',
    careNavigatorId: CN_ID,
    careNavigatorNameSnapshot: 'Test Navigator One',
    qasUserId: PEOPLE.qas.id,
    assignedQasUserId: PEOPLE.qas.id,
    assignedOpsUserId: null,
    score: 92,
    scoreClassification: 'meets_standard',
    effectiveSeverity: 'meets_standard',
    flags: [],
    mrnMasked: maskMrn(`SYN-73${record.id.slice(3)}`),
    encounterTypeId: null,
    encounterLocal: null,
    encounterAtIso: null,
    timezone: 'America/New_York',
    createdAtIso: '2026-10-07T17:00:00.000Z',
    updatedAtIso: '2026-10-07T17:00:00.000Z',
    coachingDraftSavedAtIso: null,
    allowedActions: record.allowedActions.map(keyOf),
    activeAttempt: record.activeAttempt ?? null,
  };
}

// ---------------------------------------------------------------------------
// The scripted server

let server;
let live;

function meta(extra = {}) {
  return { storeEpoch: STORE_EPOCH, storeRev: server.storeRev, ...extra };
}

function put(record) {
  server.rows.set(record.id, rowOf(record));
  server.records.set(record.id, record);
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

/** The reassignment answer: the record after a reassignment to the named QA Lead, stored as the current version. */
function reassignResponder() {
  const next = afterReassignment(server.records.get(POOL_CARD), PEOPLE.qa_lead, { reason: REASON });
  server.records.set(POOL_CARD, next);
  server.rows.set(POOL_CARD, rowOf(next));
  server.storeRev += 1;
  return reply(200, { data: next, meta: meta() });
}

/** Sign in as the Administrator, render the App at `hash`, open the live stream and wait for the pipeline. */
async function openPipeline(hash = '#/pipeline') {
  const authMe = authMeFor('administrator');
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrapWithDirectory(authMe, DIRECTORY_ONE_PER_ROLE)) });
  fake.on('POST', MY_WORK_PATH, reply(200, { data: { items: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } }));
  fake.on(
    'POST',
    SUMMARY_PATH,
    reply(200, { data: { recipientUserId: authMe.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42 } }),
  );
  fake.on('GET', SLA_CONFIG_PATH, () => reply(200, { data: [{ ...PROGRAM_SLA_CONFIG, programCode: 'HAVEN' }], meta: meta({ nextCursor: null }) }));
  // Reads the evaluation page makes beside the record (as openEvaluationPage scripts them).
  const emptyList = () => reply(200, { data: [], meta: meta({ nextCursor: null }) });
  fake.on('GET', '/api/notifications', emptyList);
  fake.on('GET', '/api/users', emptyList);
  fake.on('GET', LIST_PATH, listResponder);
  for (const id of BOARD_IDS) fake.on('GET', `${LIST_PATH}/${id}`, recordResponder(id));
  fake.on('POST', REASSIGN_PATH, reassignResponder);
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

/** An in-app move to `hash` (pushState plus hashchange, as a link click does). */
async function navigateTo(hash) {
  const oldURL = window.location.href;
  await act(async () => {
    window.history.pushState(null, '', `${window.location.pathname}${window.location.search}${hash}`);
    window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL: window.location.href }));
  });
  await settle(40);
}

// ---------------------------------------------------------------------------
// DOM helpers

function main() {
  return document.getElementById('main-content');
}

function cardFor(id) {
  return main()?.querySelector(`[data-slot="board-card"][data-evaluation-id="${id}"]`) ?? null;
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

/** The Reassign stage owner dialog: the innermost dialog holding the button named exactly "Reassign". */
function queryReassignDialog() {
  const all = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].filter((el) => within(el).queryByRole('button', { name: 'Reassign', hidden: true }));
  return all.find((el) => !all.some((other) => other !== el && el.contains(other))) ?? null;
}

async function findReassignDialog() {
  return waitFor(() => {
    const dialog = queryReassignDialog();
    if (!dialog) throw new Error('No Reassign stage owner dialog');
    return dialog;
  }, FIND);
}

function ownerField(dialog) {
  const boxes = within(dialog).getAllByRole('combobox');
  expect(boxes, 'the owner choice is the only combobox in the dialog').toHaveLength(1);
  return boxes[0];
}

/** Choose Reassign stage owner from the card menu of `id`; returns the hosted dialog. */
async function reassignFromCard(user, id) {
  await user.click(actionsButtonFor(id));
  const menu = await screen.findByRole('menu', {}, FIND);
  await user.click(within(menu).getByRole('menuitem', { name: REASSIGN }));
  await waitFor(() => expect(hashQuery().get('peek')).toBe(id), FIND);
  await findSidePanel(id);
  return findReassignDialog();
}

/** The dialog's layout, host-independent: its title, inputs, buttons and whether it carries the deadline line and chip. */
function dialogShape(dialog) {
  const titleId = dialog.getAttribute('aria-labelledby');
  const nameOf = (el) => (el.getAttribute('aria-label') ?? el.textContent ?? '').replace(/\s+/g, ' ').trim();
  return {
    title: titleId ? (document.getElementById(titleId)?.textContent ?? '').trim() : null,
    comboboxes: within(dialog).queryAllByRole('combobox').length,
    textboxes: within(dialog).queryAllByRole('textbox').length,
    reason: within(dialog).queryAllByRole('textbox', { name: /reason/i }).length,
    buttons: within(dialog)
      .queryAllByRole('button')
      .map(nameOf)
      .filter((name) => ['Reassign', 'Cancel'].includes(name))
      .sort(),
    deadline: /The deadline stays/.test(dialog.textContent ?? ''),
    chip: dialog.querySelector('[data-slot="sla-chip"]') !== null,
  };
}

function mounts() {
  return globalThis[MOUNTS_KEY] ?? [];
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
  delete globalThis[MOUNTS_KEY];
  server = { rows: new Map(), records: new Map(), storeRev: 42 };
  put(poolReview({ id: POOL_CARD }));
  put(poolReview({ id: OTHER_CARD }));
});

afterEach(() => {
  live?.restore();
  live = undefined;
  delete globalThis[MOUNTS_KEY];
  resetAppGlobals();
  resetBrowserState();
});

// ---------------------------------------------------------------------------

describe('the side panel opened from a card More actions entry', () => {
  // @spec UI-WORK-PANEL-020, EVAL-ACTIONS-012
  it('hosts the evaluation page ReassignStageOwnerDialog bound to the panel read: version, open attempt, deadline line beside the SlaChip, no breach fields', async () => {
    const { user } = await openPipeline();
    await findCard(POOL_CARD);

    const dialog = await reassignFromCard(user, POOL_CARD);
    const record = server.records.get(POOL_CARD);
    expect(mounts()).toEqual([{ id: POOL_CARD, version: record.version, attemptId: record.activeAttempt.attemptId, onClose: 'function', onDone: 'function' }]);
    expect(dialog.textContent).toMatch(/The deadline stays /);
    expect(dialog.querySelector('[data-slot="sla-chip"]'), 'the open attempt SlaChip').not.toBeNull();
    expect(within(dialog).getAllByRole('textbox')).toHaveLength(1);
    expect(dialog.textContent).not.toMatch(/breach/i);

    await user.click(ownerField(dialog));
    await settle(10);
    const options = screen.queryAllByRole('option').map((o) => (o.textContent ?? '').replace(/\s+/g, ' ').trim());
    expect(options).toEqual(ownerChoiceLabels(record, DIRECTORY_ONE_PER_ROLE));
  });

  // @spec UI-WORK-PANEL-020, EVAL-ACTIONS-012
  it('sends from the side panel the request the page dialog sends: the panel record version, its open attemptId, the chosen owner and the reason', async () => {
    const { fake, user } = await openPipeline();
    await findCard(POOL_CARD);

    const dialog = await reassignFromCard(user, POOL_CARD);
    const record = server.records.get(POOL_CARD);
    await user.click(ownerField(dialog));
    await settle(10);
    await user.click(within(document.body).getByRole('option', { name: PEOPLE.qa_lead.name }));
    await settle(20);
    await user.click(within(dialog).getByRole('textbox', { name: /reason/i }));
    await user.paste(REASON);
    await user.click(within(dialog).getByRole('button', { name: 'Reassign' }));

    await waitFor(() => expect(fake.requestsTo('POST', REASSIGN_PATH)).toHaveLength(1), FIND);
    expect(fake.requestsTo('POST', REASSIGN_PATH)[0].body).toEqual({
      baseVersion: record.version,
      attemptId: record.activeAttempt.attemptId,
      newOwner: { ownerKind: 'user', ownerUserId: PEOPLE.qa_lead.id },
      reason: REASON,
    });
  });

  // @spec UI-WORK-PANEL-020
  it('closes the hosted dialog on Cancel and leaves the side panel open on the record', async () => {
    const { user } = await openPipeline();
    await findCard(POOL_CARD);

    const dialog = await reassignFromCard(user, POOL_CARD);
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(queryReassignDialog()).toBeNull(), FIND);
    expect(querySidePanel(POOL_CARD), 'the side panel stays open').not.toBeNull();
    expect(hashQuery().get('peek')).toBe(POOL_CARD);
  });
});

describe('one Reassign stage owner dialog for the page and the side panel', () => {
  // @spec UI-PAGE-DIALOG-015, UI-WORK-PANEL-020
  it('opens the same dialog from the side panel own More actions as from the card menu', async () => {
    const { user } = await openPipeline();
    await findCard(POOL_CARD);

    const fromCard = dialogShape(await reassignFromCard(user, POOL_CARD));
    await user.click(within(queryReassignDialog()).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(queryReassignDialog()).toBeNull(), FIND);

    const panel = await findSidePanel(POOL_CARD);
    await user.click(within(panel).getByRole('button', { name: /More actions/i }));
    const panelMenu = await screen.findByRole('menu', {}, FIND);
    expect(within(panelMenu).getAllByRole('menuitem').map((item) => item.textContent.trim())).toEqual([REASSIGN]);
    await user.click(within(panelMenu).getByRole('menuitem', { name: REASSIGN }));
    const fromPanel = dialogShape(await findReassignDialog());

    expect(fromPanel).toEqual(fromCard);
    expect(mounts().map((m) => m.id)).toEqual([POOL_CARD, POOL_CARD]);
  });

  // @spec UI-PAGE-DIALOG-015
  it('renders one shared component with one layout on the evaluation page and in the pipeline side panel', async () => {
    const { user } = await openPipeline();
    await findCard(POOL_CARD);

    // The pipeline side panel, from the card menu.
    const inPanel = await reassignFromCard(user, POOL_CARD);
    const panelShape = dialogShape(inPanel);
    expect(panelShape).toMatchObject({ comboboxes: 1, textboxes: 1, reason: 1, buttons: ['Cancel', 'Reassign'], deadline: true, chip: true });
    await user.click(within(inPanel).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(queryReassignDialog()).toBeNull(), FIND);

    // The evaluation page, from its header More actions.
    await navigateTo(`#/evaluations/${POOL_CARD}`);
    const header = await waitFor(() => {
      const found = pageHeader();
      if (!found || !within(found).queryByRole('button', { name: 'More actions' })) throw new Error('No page header with More actions');
      return found;
    }, FIND);
    await user.click(within(header).getByRole('button', { name: 'More actions' }));
    await user.click(within(await screen.findByRole('menu', {}, FIND)).getByRole('menuitem', { name: REASSIGN }));
    const onPage = await findReassignDialog();
    expect(querySidePanel(POOL_CARD), 'the page dialog is not in a side panel').toBeNull();

    expect(dialogShape(onPage)).toEqual(panelShape);
    // Both hosts mounted the one export of src/evaluation/dialogs/ReassignStageOwnerDialog.jsx, bound to the same record.
    expect(mounts()).toHaveLength(2);
    expect(mounts().map((m) => m.id)).toEqual([POOL_CARD, POOL_CARD]);
    expect(mounts()[0].attemptId).toBe(mounts()[1].attemptId);
  });
});
