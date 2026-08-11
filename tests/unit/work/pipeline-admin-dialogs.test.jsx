// The pipeline side panel hosting the Reopen, Correct encounter date and time
// and Correct Care Navigator dialogs (build slice 10, sub-slice 10b, area B10):
// src/work/PipelineSidePanel.jsx, whose PIPELINE_ACTIONS_HOSTED and
// HOSTED_DIALOGS gain `adminReopen`, `correctEncounter` and
// `correctCareNavigator` (G244), rendering the evaluation page's
// ReopenDialog, CorrectEncounterDialog and CorrectCareNavigatorDialog
// (src/evaluation/dialogs/). Covered here: a card's actions menu lists the
// three entries the Administrator's `allowedActions` holds and nothing else;
// choosing one opens the side panel with that dialog hosted, bound to the
// panel's read; the side panel's own More actions opens the same dialog; the
// dialog on the evaluation page and in the side panel is one component with
// one layout; a reopening sent from the side panel shows its success toast and
// the record's new state in the panel, without Next in My Work, and the card
// moves to its new column on the next column refetch; the unsaved-changes
// question before Escape closes a panel holding a dirty dialog; a revoked
// record first shows the typed reason in a PreservedText block.
//
// Staged under tests/_pending/slice10/unit/work/; the 10b pre-flight moves it
// to tests/unit/work/ by removing the `_pending/slice10/` segment, so the
// imports and vi.mock paths below are relative to that final place. The
// pattern is tests/unit/work/side-panel-dialogs.test.jsx (4c C8) and the
// slice-7 side-panel-reassign.test.jsx.
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (Evaluation
// Pipeline Board: Card actions menu, Side panel and its Rules), the
// evaluation-page design (Dialogs from More actions: one component rendered on
// the page and in the side panel), the evaluation-workflow design (Pipeline
// board: More actions open the page's dialog hosted by the side panel) and
// decisions G244 and G245 in docs/research/slice10/decisions-10.md.
//
// Markers (G220): UI-WORK-CARD-006, 007, PANEL-011, 015, 016, 017, 020,
// UI-PAGE-DIALOG-015 and EVAL-ACTIONS-012 close at the 10b marker pass when
// the slice-10 half here passes and the owning slice left only that half
// open. UI-PAGE-NEXT-002's side-panel clause is cited for the pipeline half.
//
// Each dialog module is wrapped (vi.mock with importOriginal, registered
// again with vi.doMock before each test) to record each mount's bound record
// on globalThis; the wrapper renders the original unchanged.
//
// Vitest project 'ui' (jsdom), real timers; the open Ops Coaching attempts
// are due a year after the machine clock so no breach documentation applies. Test data only: every
// name, MRN and ID is fictional.

import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { maskMrn } from '../../../src/domain/masking.js';
import { ACTION_LABELS, STATUS_LABELS } from '../../../src/ui/labels.js';
import { createFakeApi, reply, replyError, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow } from '../../helpers/server/signin-app-harness.js';
import { CN_ID } from '../../helpers/server/eval-domain-fixtures.js';
import { PROGRAM_SLA_CONFIG } from '../../helpers/server/sla-close-fixtures.js';
import {
  afterReopen,
  CARE_NAVIGATORS,
  coachingOpenForAdmin,
  COPY,
  REOPEN_REASON,
} from '../../helpers/ui/admin-dialog-projections.js';
import { changeEvent, createFakeEventSources, heartbeatEvent, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import { DIRECTORY, pageHeader, PEOPLE } from '../../helpers/ui/evaluation-projections.js';
import { authMeFor, bootstrapWithDirectory } from '../../helpers/ui/work-item-fixtures.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';

const MOUNTS_KEY = '__groundline10bB10PanelAdminMounts';

const recorded = vi.hoisted(() => (exportName) => async (importOriginal) => {
  const mod = await importOriginal();
  if (typeof mod[exportName] !== 'function') return mod;
  const { createElement: h, useEffect } = await import('react');
  function Recorded(props) {
    useEffect(() => {
      (globalThis.__groundline10bB10PanelAdminMounts ??= []).push({ dialog: exportName, id: props?.evaluation?.id, version: props?.evaluation?.version });
    }, []);
    return h(mod[exportName], props);
  }
  return { ...mod, [exportName]: Recorded };
});
const REOPEN_MODULE = '../../../src/evaluation/dialogs/ReopenDialog.jsx';
const ENCOUNTER_MODULE = '../../../src/evaluation/dialogs/CorrectEncounterDialog.jsx';
const NAVIGATOR_MODULE = '../../../src/evaluation/dialogs/CorrectCareNavigatorDialog.jsx';
vi.mock('../../../src/evaluation/dialogs/ReopenDialog.jsx', recorded('ReopenDialog'));
vi.mock('../../../src/evaluation/dialogs/CorrectEncounterDialog.jsx', recorded('CorrectEncounterDialog'));
vi.mock('../../../src/evaluation/dialogs/CorrectCareNavigatorDialog.jsx', recorded('CorrectCareNavigatorDialog'));

// renderApp re-imports the module graph (vi.resetModules); registering the mocks again before each test lets their
// factories run in the same graph as the App, so the page and the side panel share one wrapped component.
beforeEach(() => {
  vi.doMock(REOPEN_MODULE, recorded('ReopenDialog'));
  vi.doMock(ENCOUNTER_MODULE, recorded('CorrectEncounterDialog'));
  vi.doMock(NAVIGATOR_MODULE, recorded('CorrectCareNavigatorDialog'));
});

vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const FIND = { timeout: 15000 };
const LIST_PATH = '/api/evaluations';
const MY_WORK_PATH = '/api/work-items/queries/myWork';
const SUMMARY_PATH = '/api/notifications/queries/summary';
// One year after the machine clock (real timers): far enough that no breach applies, and inside the two
// years after now that SLA's business-hour arithmetic accepts, which the header SlaChip runs.
const FAR_DEADLINE = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();
const QUESTION = 'Leave without saving?';

const CARD = 'EV-1811';
const OTHER_CARD = 'EV-1812';
const BOARD_IDS = [CARD, OTHER_CARD];
const REOPEN_PATH = `${LIST_PATH}/${CARD}/actions/adminReopen`;
const MENU = Object.freeze({
  adminReopen: ACTION_LABELS.adminReopen,
  correctEncounter: ACTION_LABELS.correctEncounter,
  correctCareNavigator: ACTION_LABELS.correctCareNavigator,
});
const SEND_BUTTON = Object.freeze({
  adminReopen: COPY.reopenButton(CARD),
  correctEncounter: ACTION_LABELS.correctEncounter,
  correctCareNavigator: ACTION_LABELS.correctCareNavigator,
});

// ---------------------------------------------------------------------------
// Rows and records

const keyOf = (entry) => (typeof entry === 'string' ? entry : entry.action);

function rowOf(record) {
  return {
    id: record.id,
    version: record.version,
    status: record.status,
    programCode: 'HAVEN',
    careNavigatorId: CN_ID,
    careNavigatorNameSnapshot: 'Test Navigator One',
    qasUserId: PEOPLE.qas.id,
    assignedQasUserId: record.assignedQasUserId,
    assignedOpsUserId: record.assignedOpsUserId ?? null,
    score: 76,
    scoreClassification: 'medium',
    effectiveSeverity: 'high',
    flags: [],
    mrnMasked: maskMrn(`SYN-81${record.id.slice(3)}`),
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

/** The reopening to QA Lead Review: the record moves to `submitted`, stored as the current version. */
function reopenResponder() {
  const next = afterReopen(server.records.get(CARD), { destination: 'qa_lead_review' });
  put(next);
  server.storeRev += 1;
  return reply(200, { data: next, meta: meta() });
}

async function openPipeline(hash = '#/pipeline') {
  const authMe = authMeFor('administrator');
  const bootstrap = bootstrapWithDirectory(authMe, DIRECTORY);
  bootstrap.data.careNavigators = Object.values(CARE_NAVIGATORS).map((c) => ({ ...c }));
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrap) });
  fake.on('POST', MY_WORK_PATH, reply(200, { data: { items: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } }));
  fake.on(
    'POST',
    SUMMARY_PATH,
    reply(200, { data: { recipientUserId: authMe.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42 } }),
  );
  fake.on('GET', '/api/program-sla-configs', () => reply(200, { data: [{ ...PROGRAM_SLA_CONFIG, programCode: 'HAVEN' }], meta: meta({ nextCursor: null }) }));
  const emptyList = () => reply(200, { data: [], meta: meta({ nextCursor: null }) });
  fake.on('GET', '/api/notifications', emptyList);
  fake.on('GET', '/api/users', emptyList);
  fake.on('GET', LIST_PATH, listResponder);
  for (const id of BOARD_IDS) fake.on('GET', `${LIST_PATH}/${id}`, recordResponder(id));
  fake.on('POST', REOPEN_PATH, reopenResponder);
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

async function navigateTo(hash) {
  const oldURL = window.location.href;
  await act(async () => {
    window.history.pushState(null, '', `${window.location.pathname}${window.location.search}${hash}`);
    window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL: window.location.href }));
  });
  // Real timers in this file (settle needs fake ones): let the route change render; callers wait with waitFor.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

// ---------------------------------------------------------------------------
// DOM helpers

const main = () => document.getElementById('main-content');
const text = (element) => (element?.textContent ?? '').replace(/\s+/g, ' ');
const column = (status) => main()?.querySelector(`[data-slot="board-column"][data-status="${status}"]`) ?? null;
const cardFor = (id) => main()?.querySelector(`[data-slot="board-card"][data-evaluation-id="${id}"]`) ?? null;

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

/** The innermost dialog holding a button named exactly `name`. */
function queryDialogWith(name) {
  const all = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].filter((el) =>
    [...el.querySelectorAll('button')].some((b) => (b.textContent ?? '').replace(/\s+/g, ' ').trim() === name),
  );
  return all.find((el) => !all.some((other) => other !== el && el.contains(other))) ?? null;
}

async function findDialogWith(name) {
  return waitFor(() => {
    const dialog = queryDialogWith(name);
    if (!dialog) throw new Error(`No dialog with ${name}`);
    return dialog;
  }, FIND);
}

async function menuEntriesFor(user, id) {
  await user.click(within(cardFor(id).closest('li')).getByRole('button', { name: `Actions for ${id}` }));
  const menu = await screen.findByRole('menu', {}, FIND);
  return within(menu).getAllByRole('menuitem').map((item) => item.textContent.trim());
}

/** Choose `action` from the card menu of `id`; returns the hosted dialog. */
async function chooseFromCard(user, id, action) {
  await user.click(within(cardFor(id).closest('li')).getByRole('button', { name: `Actions for ${id}` }));
  const menu = await screen.findByRole('menu', {}, FIND);
  await user.click(within(menu).getByRole('menuitem', { name: MENU[action] }));
  await waitFor(() => expect(hashQuery().get('peek')).toBe(id), FIND);
  await findSidePanel(id);
  return findDialogWith(SEND_BUTTON[action]);
}

/** The dialog's layout, host-independent. */
function dialogShape(dialog) {
  const titleId = dialog.getAttribute('aria-labelledby');
  return {
    role: dialog.getAttribute('role'),
    title: titleId ? (document.getElementById(titleId)?.textContent ?? '').trim() : null,
    radios: within(dialog).queryAllByRole('radio', { hidden: true }).map((r) => text(r.closest('label') ?? r).trim()),
    textboxes: within(dialog).queryAllByRole('textbox', { hidden: true }).length,
    comboboxes: within(dialog).queryAllByRole('combobox', { hidden: true }).length,
    buttons: within(dialog)
      .queryAllByRole('button', { hidden: true })
      .map((b) => text(b).trim())
      .filter((name) => name === 'Cancel' || name === SEND_BUTTON.adminReopen)
      .sort(),
  };
}

const mounts = () => globalThis[MOUNTS_KEY] ?? [];

async function typeReason(user, dialog) {
  await user.click(within(dialog).getByRole('textbox', { name: /reason/i }));
  await user.paste(REOPEN_REASON);
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
  delete globalThis[MOUNTS_KEY];
  server = { rows: new Map(), records: new Map(), storeRev: 42 };
  put(coachingOpenForAdmin({ id: CARD, deadlineIso: FAR_DEADLINE }));
  put(coachingOpenForAdmin({ id: OTHER_CARD, deadlineIso: FAR_DEADLINE }));
});

afterEach(() => {
  live?.restore();
  live = undefined;
  delete globalThis[MOUNTS_KEY];
  resetAppGlobals();
  resetBrowserState();
});

// ---------------------------------------------------------------------------

describe('the card actions menu', () => {
  // @spec UI-WORK-CARD-006, EVAL-ACTIONS-012
  it('lists the three More actions the Administrator\'s allowedActions holds, and nothing else', async () => {
    const { user } = await openPipeline();
    await findCard(CARD);
    const entries = await menuEntriesFor(user, CARD);
    expect([...entries].sort()).toEqual(Object.values(MENU).sort());
  });

  // @spec UI-WORK-CARD-007, UI-WORK-PANEL-020, EVAL-ACTIONS-012
  it.each(Object.keys(MENU))('opens the side panel with the page\'s %s dialog hosted, bound to the panel read', async (action) => {
    const { user } = await openPipeline();
    await findCard(CARD);
    const dialog = await chooseFromCard(user, CARD, action);
    expect(dialog).not.toBeNull();
    const record = server.records.get(CARD);
    const name = { adminReopen: 'ReopenDialog', correctEncounter: 'CorrectEncounterDialog', correctCareNavigator: 'CorrectCareNavigatorDialog' }[action];
    await waitFor(() => expect(mounts().filter((m) => m.dialog === name)).toEqual([{ dialog: name, id: CARD, version: record.version }]), FIND);
  });
});

describe('one Reopen dialog for the page and the side panel', () => {
  // @spec UI-PAGE-DIALOG-015, UI-WORK-PANEL-020
  it('opens the same dialog from the side panel\'s own More actions and from the evaluation page header, with one layout', async () => {
    const { user } = await openPipeline();
    await findCard(CARD);

    const fromCard = dialogShape(await chooseFromCard(user, CARD, 'adminReopen'));
    expect(fromCard.radios.length).toBe(2);
    await user.click(within(queryDialogWith(SEND_BUTTON.adminReopen)).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(queryDialogWith(SEND_BUTTON.adminReopen)).toBeNull(), FIND);

    const panel = await findSidePanel(CARD);
    await user.click(within(panel).getByRole('button', { name: /More actions/i }));
    const panelMenu = await screen.findByRole('menu', {}, FIND);
    await user.click(within(panelMenu).getByRole('menuitem', { name: MENU.adminReopen }));
    expect(dialogShape(await findDialogWith(SEND_BUTTON.adminReopen))).toEqual(fromCard);
    await user.click(within(queryDialogWith(SEND_BUTTON.adminReopen)).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(queryDialogWith(SEND_BUTTON.adminReopen)).toBeNull(), FIND);

    await navigateTo(`#/evaluations/${CARD}`);
    const header = await waitFor(() => {
      const found = pageHeader();
      if (!found || !within(found).queryByRole('button', { name: 'More actions' })) throw new Error('No page header with More actions');
      return found;
    }, FIND);
    await user.click(within(header).getByRole('button', { name: 'More actions' }));
    await user.click(within(await screen.findByRole('menu', {}, FIND)).getByRole('menuitem', { name: MENU.adminReopen }));
    const onPage = await findDialogWith(SEND_BUTTON.adminReopen);
    expect(querySidePanel(CARD), 'the page dialog is not in a side panel').toBeNull();
    expect(dialogShape(onPage)).toEqual(fromCard);
    expect(mounts().filter((m) => m.dialog === 'ReopenDialog').map((m) => m.id)).toEqual([CARD, CARD, CARD]);
  });
});

describe('a reopening sent from the side panel', () => {
  async function reopenFromPanel(user) {
    const dialog = await chooseFromCard(user, CARD, 'adminReopen');
    await user.click(within(dialog).getByRole('radio', { name: 'QA Lead Review' }));
    await typeReason(user, dialog);
    await user.click(within(dialog).getByRole('button', { name: SEND_BUTTON.adminReopen }));
  }

  // @spec UI-WORK-PANEL-016, UI-PAGE-NEXT-002
  it('shows the success toast and the record\'s new state in the panel, and no Next in My Work', async () => {
    const { fake, user } = await openPipeline();
    await findCard(CARD);
    await reopenFromPanel(user);

    await waitFor(() => expect(fake.requestsTo('POST', REOPEN_PATH)).toHaveLength(1), FIND);
    expect(fake.requestsTo('POST', REOPEN_PATH)[0].body).toEqual({ baseVersion: 7, destination: 'qa_lead_review', reason: REOPEN_REASON });
    const toast = COPY.reopenedToast(CARD, 'qa_lead_review');
    await waitFor(() => expect(text(document.body)).toContain(toast), FIND);
    await waitFor(() => expect(queryDialogWith(SEND_BUTTON.adminReopen)).toBeNull(), FIND);
    const panel = await findSidePanel(CARD);
    await waitFor(() => expect(text(panel)).toContain(STATUS_LABELS.submitted.long), FIND);
    expect(panel.querySelector('[data-slot="post-action-slot"]'), 'no Next in My Work in the side panel').toBeNull();
  });

  // @spec UI-WORK-PANEL-017
  it('moves the card from the With Operations column to the QA Lead review column on the next column refetch', async () => {
    const { fake, stream, user } = await openPipeline();
    await findCard(CARD);
    expect(cardFor(CARD).closest('[data-slot="board-column"]').getAttribute('data-status')).toBe('assigned_ops');
    await reopenFromPanel(user);
    await waitFor(() => expect(fake.requestsTo('POST', REOPEN_PATH)).toHaveLength(1), FIND);

    const reads = (status) => fake.requestsTo('GET', LIST_PATH).filter((r) => new URLSearchParams(r.query).get('status') === status).length;
    const before = reads('submitted');
    await emitChange(stream, [{ collection: 'evaluations', id: CARD, version: 8, op: 'updated' }]);
    await waitFor(() => expect(reads('submitted')).toBeGreaterThan(before), FIND);
    await waitFor(() => expect(cardFor(CARD)?.closest('[data-slot="board-column"]')?.getAttribute('data-status')).toBe('submitted'), FIND);
    expect(column('assigned_ops').contains(cardFor(OTHER_CARD)), 'the other card stays').toBe(true);
  });
});

describe('a dirty hosted dialog', () => {
  // @spec UI-WORK-PANEL-011
  it('asks "Leave without saving?" before Escape closes anything, and Stay keeps the panel and the typed reason', async () => {
    const { user } = await openPipeline();
    await findCard(CARD);
    const dialog = await chooseFromCard(user, CARD, 'adminReopen');
    await typeReason(user, dialog);
    const before = window.location.hash;

    await user.keyboard('{Escape}');
    const guard = await waitFor(() => {
      const found = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find((d) => text(d).includes(QUESTION));
      if (!found) throw new Error('No unsaved-changes dialog');
      return found;
    }, FIND);
    expect(window.location.hash).toBe(before);
    await user.click(within(guard).getByRole('button', { name: 'Stay' }));
    await waitFor(() => expect([...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].some((d) => text(d).includes(QUESTION))).toBe(false), FIND);
    expect(querySidePanel(CARD)).not.toBeNull();
    expect(within(await findDialogWith(SEND_BUTTON.adminReopen)).getByRole('textbox', { name: /reason/i })).toHaveValue(REOPEN_REASON);
  });

  // @spec UI-WORK-PANEL-015
  it('first shows the typed reason in a PreservedText block when the record is revoked', async () => {
    const { stream, user } = await openPipeline();
    await findCard(CARD);
    await typeReason(user, await chooseFromCard(user, CARD, 'correctCareNavigator'));

    server.records.delete(CARD);
    server.rows.delete(CARD);
    await emitChange(stream, [{ collection: 'evaluations', id: CARD, op: 'revoked' }]);
    const block = await waitFor(() => {
      const holders = screen
        .getAllByText(REOPEN_REASON, { exact: false, ignore: 'textarea, input' })
        .map((el) => el.parentElement?.closest('div'))
        .filter((el) => el && within(el).queryByRole('button', { name: 'Copy text', hidden: true }));
      if (holders.length === 0) throw new Error('No PreservedText block with the typed reason');
      return holders[0];
    }, FIND);
    expect(text(block)).toContain(REOPEN_REASON);
  });
});
