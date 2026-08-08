// The pipeline side panel hosting the evaluation page's More actions dialogs,
// src/work/PipelineSidePanel.jsx (build slice 4, sub-slice 4c, area C8): the
// panel opened without a chosen action lists the reader's More actions
// entries whose dialog exists; an entry, from the card menu or the panel,
// opens the evaluation page's own dialog hosted in the panel; a dirty hosted
// dialog runs the UI-NAV unsaved-changes dialog before the panel closes
// (Escape, close button), before another card opens and before a filter,
// lanes or view change; a `revoked` ref on a dirty dialog first shows the
// typed text in a PreservedText block; a successful action shows a success
// toast and the record's new state, keeps the panel open although the record
// left the Draft column, and the card leaves its column on the next column
// refetch.
//
// Staged under tests/_pending/unit/work/; the 4c pre-flight moves it
// unchanged to tests/unit/work/, so the imports below are relative to that
// final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (Evaluation
// Pipeline Board: Side panel and its Rules, Keyboard; Build Slices row 4),
// the evaluation-page design (Dialogs from More actions; Results, Errors, and
// Conflicts: the 2xx row "success toast naming the effect"), the
// shell-and-navigation design (Unsaved-Changes Guard: a Sheet or side panel
// hosting a registered form asks the guard before it closes or its content
// changes; the dialog "Leave without saving?" with Stay, Leave without saving
// and Save and leave) and decisions G58, G59, G86, G87 and G92 in
// docs/research/slice4/decisions-4.md (the Delete draft and Restore dialogs
// are registered forms in src/evaluation/dialogs/, hostable by the side
// panel; card and side-panel actions are verified with the Administrator on a
// Draft card). Partial in slice 4: the decision-panel half of
// UI-WORK-PANEL-008 and the decision-panel actions of PANEL-011, 015, 016,
// 017 and 020 arrive with the panels in slices 5 to 7 and 10.
//
// Design detail this file settles for a deletion: a deleted draft is a
// record the side panel guards (UI-WORK-PANEL-013), so after Delete draft
// the panel's new state is the deleted record's (the guard message or the
// deleted state), never the draft's summary with Delete draft still offered.
//
// PANEL-020 checks the hosted dialog is the evaluation page's component: the
// module src/evaluation/dialogs/DeleteDraftDialog.jsx is wrapped (vi.mock
// with importOriginal) so each mount of its DeleteDraftDialog export is
// counted on globalThis; the wrapper renders the original unchanged.
//
// DOM contract: as in card-actions.test.jsx; the side panel's More actions
// control is a button named "More actions" whose menu holds role="menuitem"
// entries; the PreservedText block holds the typed text and a "Copy text"
// button (UI-DS PreservedText).
//
// Vitest project 'ui' (jsdom), real timers. Test data only: every name, MRN
// and ID is fictional.

import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { maskMrn } from '../../../src/domain/masking.js';
import { ACTION_LABELS } from '../../../src/ui/labels.js';
import { dialogButton, findUnsavedChangesDialog, queryUnsavedChangesDialog } from '../helpers/registered-form.jsx';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { createFakeApi, reply, replyError, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow } from '../../helpers/server/signin-app-harness.js';
import { CN_ID } from '../../helpers/server/eval-domain-fixtures.js';
import { changeEvent, createFakeEventSources, heartbeatEvent, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import { DIRECTORY, GUARD_MESSAGE, ownDraft, PEOPLE, submittedForReview, TEXT } from '../../helpers/ui/evaluation-projections.js';
import { authMeFor, bootstrapWithDirectory } from '../../helpers/ui/work-item-fixtures.js';

const MOUNTS_KEY = '__groundlineC8DeleteDialogMounts';

const countedDeleteDialog = vi.hoisted(() => async (importOriginal) => {
  const mod = await importOriginal();
  if (typeof mod.DeleteDraftDialog !== 'function') return mod;
  const { createElement: h, useEffect } = await import('react');
  function CountedDeleteDraftDialog(props) {
    useEffect(() => {
      globalThis.__groundlineC8DeleteDialogMounts = (globalThis.__groundlineC8DeleteDialogMounts ?? 0) + 1;
    }, []);
    return h(mod.DeleteDraftDialog, props);
  }
  return { ...mod, DeleteDraftDialog: CountedDeleteDraftDialog };
});
vi.mock('../../../src/evaluation/dialogs/DeleteDraftDialog.jsx', countedDeleteDialog);

// renderApp re-imports the module graph (vi.resetModules), but a mocked module keeps the copy its
// factory built at the first import; registering the mock again before each test lets its factory
// run in the same graph as the App, so the dialog and the App share one registry, session and toaster.
beforeEach(() => {
  vi.doMock('../../../src/evaluation/dialogs/DeleteDraftDialog.jsx', countedDeleteDialog);
});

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

const DELETABLE = 'EV-1501';
const DELETABLE_TWO = 'EV-1503';
const REVIEW_CARD = 'EV-1601';
const BOARD_IDS = [DELETABLE, DELETABLE_TWO, REVIEW_CARD];
const REASON = TEXT.deleteReason;

// ---------------------------------------------------------------------------
// Rows and records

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

function allowedEntry(action, requires = {}) {
  return {
    action,
    requires: { reason: false, comment: false, instructions: false, breach: false, duplicateAcknowledgement: false, nextStageOwner: false, returnReasonCodes: false, ...requires },
    minLength: requires.reason ? 10 : null,
  };
}

/** The Administrator's full read of a draft without an encounter (no open attempt, so no breach requirement). */
function fullDraft(id, version = 4) {
  return ownDraft({ id, version, slaAttempts: [], activeAttempt: null, allowedActions: [allowedEntry('deleteDraft', { reason: true })] });
}

/** The same draft after the Administrator deleted it. */
function deletedVersion(id) {
  return ownDraft({
    id,
    version: 5,
    slaAttempts: [],
    activeAttempt: null,
    updatedByUserId: PEOPLE.administrator.id,
    updatedAtIso: new Date().toISOString(),
    deleted: { atIso: new Date().toISOString(), byUserId: PEOPLE.administrator.id, reason: REASON },
    allowedActions: [allowedEntry('restoreDraft')],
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

/** POST .../actions/deleteDraft: the draft leaves the lists and its read carries `deleted`. */
function deleteResponder(id) {
  return () => {
    server.storeRev += 1;
    server.rows.delete(id);
    const record = deletedVersion(id);
    server.records.set(id, record);
    return reply(200, { data: record, effects: { created: [], changed: [] }, meta: { ...meta(), auditEventIds: [], idempotentReplay: false } });
  };
}

async function openPipeline(role = 'administrator', hash = '#/pipeline') {
  const authMe = authMeFor(role);
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrapWithDirectory(authMe, DIRECTORY)) });
  fake.on('POST', MY_WORK_PATH, reply(200, { data: { items: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } }));
  fake.on(
    'POST',
    SUMMARY_PATH,
    reply(200, { data: { recipientUserId: authMe.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42 } }),
  );
  fake.on('GET', LIST_PATH, listResponder);
  for (const id of BOARD_IDS) {
    fake.on('GET', `${LIST_PATH}/${id}`, recordResponder(id));
    fake.on('POST', `${LIST_PATH}/${id}/actions/deleteDraft`, deleteResponder(id));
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

async function openDraftColumn(user) {
  await waitFor(() => expect(column('draft')).not.toBeNull(), FIND);
  const toggle = within(column('draft')).getByRole('button', { name: /^Draft/ });
  if (toggle.getAttribute('aria-expanded') !== 'true') await user.click(toggle);
  await findCard(DELETABLE);
}

function hashQuery() {
  const hash = window.location.hash;
  const mark = hash.indexOf('?');
  return new URLSearchParams(mark >= 0 ? hash.slice(mark + 1) : '');
}

function text(element) {
  return (element?.textContent ?? '').replace(/\s+/g, ' ');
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

function reasonField(dialog) {
  return within(dialog).getByLabelText(/Reason/i);
}

/** The text of every toast and live region on the page. */
function announcedText() {
  return [...document.querySelectorAll('[role="status"], [role="alert"], [aria-live]')].map((el) => el.textContent ?? '').join(' ');
}

/** Choose Delete draft from the card's actions menu and wait for the hosted dialog. */
async function deleteFromCardMenu(user, id = DELETABLE) {
  const item = cardFor(id).closest('li');
  await user.click(within(item).getByRole('button', { name: `Actions for ${id}` }));
  await user.click(within(await screen.findByRole('menu', {}, FIND)).getByRole('menuitem', { name: ACTION_LABELS.deleteDraft }));
  await findSidePanel(id);
  return findDeleteDialog();
}

/** The hosted Delete draft dialog with the reason typed: a dirty registered form. */
async function dirtyDeleteDialog(user, id = DELETABLE) {
  const dialog = await deleteFromCardMenu(user, id);
  await user.type(reasonField(dialog), REASON);
  expect(reasonField(dialog).value).toBe(REASON);
  return dialog;
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
  delete globalThis[MOUNTS_KEY];
  server = { rows: new Map(), records: new Map(), storeRev: 42 };
  put(summaryRow(DELETABLE, 'draft', ['deleteDraft']), fullDraft(DELETABLE));
  put(summaryRow(DELETABLE_TWO, 'draft', ['deleteDraft']), fullDraft(DELETABLE_TWO));
  const reviewKeys = ['restoreDraft', 'closeNotEscalated', 'returnForRework', 'assignToOperations'];
  put(summaryRow(REVIEW_CARD, 'submitted', reviewKeys), submittedForReview({ id: REVIEW_CARD, allowedActions: reviewKeys.map((key) => allowedEntry(key)) }));
});

afterEach(() => {
  live?.restore();
  live = undefined;
  delete globalThis[MOUNTS_KEY];
  resetAppGlobals();
  resetBrowserState();
});

// ---------------------------------------------------------------------------

describe('More actions in a panel opened without a chosen action', () => {
  // @spec UI-WORK-PANEL-008
  it('lists the reader\'s More actions entries whose dialog exists, and an entry opens that dialog hosted by the side panel', async () => {
    const { user } = await openPipeline();
    await openDraftColumn(user);

    await user.click(cardFor(DELETABLE));
    const panel = await findSidePanel(DELETABLE);
    expect(queryDeleteDialog(), 'no dialog is open before an entry is chosen').toBeNull();

    await user.click(within(panel).getByRole('button', { name: /More actions/i }));
    const menu = await screen.findByRole('menu', {}, FIND);
    expect(within(menu).getAllByRole('menuitem').map((item) => text(item).trim())).toEqual([ACTION_LABELS.deleteDraft]);

    await user.click(within(menu).getByRole('menuitem', { name: ACTION_LABELS.deleteDraft }));
    const dialog = await findDeleteDialog();
    expect(reasonField(dialog)).toBeTruthy();
    expect(querySidePanel(DELETABLE), 'the panel stays open under its dialog').not.toBeNull();
    expect(hashQuery().get('peek')).toBe(DELETABLE);
  });

  // @spec UI-WORK-PANEL-008
  it('shows no More actions control when none of the reader\'s allowed entries has a dialog yet', async () => {
    // A QA Lead on a record awaiting review: restoreDraft (the pipeline never hosts Restore (work-queues Decisions, "Restore from the pipeline")) and the review decisions
    // (the review panel's, not More actions entries) give the panel no More actions entry.
    await openPipeline('qa_lead', `#/pipeline?peek=${REVIEW_CARD}`);
    const panel = await findSidePanel(REVIEW_CARD);
    await waitFor(() => expect(text(panel)).toContain('Open full record'), FIND);

    expect(within(panel).queryByRole('button', { name: /More actions/i, hidden: true })).toBeNull();
    expect(within(panel).queryAllByRole('textbox', { hidden: true })).toEqual([]);
  });
});

describe('the hosted dialog is the evaluation page\'s', () => {
  // @spec UI-WORK-PANEL-020
  it('hosts the evaluation page\'s DeleteDraftDialog in the side panel when Delete draft is chosen from the card menu', async () => {
    const { user } = await openPipeline();
    await openDraftColumn(user);
    expect(globalThis[MOUNTS_KEY] ?? 0).toBe(0);

    await deleteFromCardMenu(user);
    await waitFor(() => expect(globalThis[MOUNTS_KEY] ?? 0).toBeGreaterThan(0), FIND);
  });
});

describe('a successful action in the side panel', () => {
  async function deleteThroughPanel(user) {
    const dialog = await dirtyDeleteDialog(user);
    await user.click(within(dialog).getByRole('button', { name: ACTION_LABELS.deleteDraft }));
  }

  // @spec UI-WORK-PANEL-016
  it('sends the deletion, shows a success toast naming the record and the record\'s new state in the panel', async () => {
    const { fake, user } = await openPipeline();
    await openDraftColumn(user);
    await deleteThroughPanel(user);

    await waitFor(() => expect(fake.requestsTo('POST', `${LIST_PATH}/${DELETABLE}/actions/deleteDraft`)).toHaveLength(1), FIND);
    const request = fake.requestsTo('POST', `${LIST_PATH}/${DELETABLE}/actions/deleteDraft`)[0];
    expect(request.body).toMatchObject({ baseVersion: 4, reason: REASON });
    expect(request.headers['idempotency-key'] ?? request.headers['Idempotency-Key']).toBeTruthy();

    await waitFor(() => expect(announcedText()).toMatch(new RegExp(`${DELETABLE}[^]*delet`, 'i')), FIND);
    await waitFor(() => expect(queryDeleteDialog()).toBeNull(), FIND);
    const panel = await findSidePanel(DELETABLE);
    // The new state is the deleted record's: guarded, or shown as deleted; never the draft with Delete draft still offered.
    await waitFor(() => expect(text(panel)).toMatch(new RegExp(`${GUARD_MESSAGE}|Deleted`)), FIND);
    expect(within(panel).queryByRole('button', { name: /More actions/i, hidden: true })).toBeNull();
  });

  // @spec UI-WORK-PANEL-017
  it('moves the card out of the Draft column on the next column refetch', async () => {
    const { fake, stream, user } = await openPipeline();
    await openDraftColumn(user);
    expect(cardFor(DELETABLE_TWO)).not.toBeNull();
    await deleteThroughPanel(user);
    await waitFor(() => expect(fake.requestsTo('POST', `${LIST_PATH}/${DELETABLE}/actions/deleteDraft`)).toHaveLength(1), FIND);

    // The server's live change ref for the action re-reads the columns.
    const draftReads = () => fake.requestsTo('GET', LIST_PATH).filter((r) => new URLSearchParams(r.query).get('status') === 'draft').length;
    const before = draftReads();
    await emitChange(stream, [{ collection: 'evaluations', id: DELETABLE, version: 5, op: 'updated' }]);
    await waitFor(() => expect(draftReads()).toBeGreaterThan(before), FIND);
    await waitFor(() => expect(cardFor(DELETABLE)).toBeNull(), FIND);
    expect(cardFor(DELETABLE_TWO), 'the other draft stays').not.toBeNull();
  });

  // @spec UI-WORK-PANEL-010
  it('keeps the side panel open on the record after the action takes it out of the board\'s filtered set', async () => {
    const { stream, user } = await openPipeline();
    await openDraftColumn(user);
    await deleteThroughPanel(user);
    await waitFor(() => expect(queryDeleteDialog()).toBeNull(), FIND);

    await emitChange(stream, [{ collection: 'evaluations', id: DELETABLE, version: 5, op: 'updated' }]);
    await waitFor(() => expect(cardFor(DELETABLE)).toBeNull(), FIND);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(querySidePanel(DELETABLE), 'the panel does not close by itself').not.toBeNull();
    expect(hashQuery().get('peek')).toBe(DELETABLE);
  });
});

describe('the unsaved-changes guard on a dirty hosted dialog', () => {
  /** After Stay: the dialog, its typed reason, the panel and the URL are as they were. */
  async function stayAndExpectUnchanged(hashBefore) {
    const guard = await findUnsavedChangesDialog();
    // Nothing has changed while the question is open.
    expect(window.location.hash).toBe(hashBefore);
    expect(querySidePanel(DELETABLE)).not.toBeNull();
    fireEvent.click(dialogButton(guard, 'Stay'));
    await waitFor(() => expect(queryUnsavedChangesDialog()).toBeNull(), FIND);
    expect(window.location.hash).toBe(hashBefore);
    expect(querySidePanel(DELETABLE)).not.toBeNull();
    expect(reasonField(await findDeleteDialog()).value).toBe(REASON);
  }

  // @spec UI-WORK-PANEL-011, UI-NAV-DIRTY-013
  it('asks before Escape closes anything', async () => {
    const { user } = await openPipeline();
    await openDraftColumn(user);
    await dirtyDeleteDialog(user);
    const before = window.location.hash;

    await user.keyboard('{Escape}');
    await stayAndExpectUnchanged(before);
  });

  // @spec UI-WORK-PANEL-011, UI-NAV-DIRTY-013
  it('asks before the panel\'s close button closes it', async () => {
    const { user } = await openPipeline();
    await openDraftColumn(user);
    await dirtyDeleteDialog(user);
    const before = window.location.hash;

    const close = within(await findSidePanel(DELETABLE)).getAllByRole('button', { name: 'Close', hidden: true })[0];
    fireEvent.click(close);
    await stayAndExpectUnchanged(before);
  });

  // @spec UI-WORK-PANEL-011, UI-NAV-DIRTY-015
  it('asks before another card opens', async () => {
    const { user } = await openPipeline();
    await openDraftColumn(user);
    await dirtyDeleteDialog(user);
    const before = window.location.hash;

    fireEvent.click(cardFor(DELETABLE_TWO));
    await stayAndExpectUnchanged(before);
    expect(hashQuery().get('peek')).toBe(DELETABLE);
  });

  // @spec UI-WORK-PANEL-011, UI-NAV-DIRTY-015
  it('asks before a filter change (Clear all)', async () => {
    const { user } = await openPipeline('administrator', '#/pipeline?programCode=HAVEN');
    await openDraftColumn(user);
    await dirtyDeleteDialog(user);
    const before = window.location.hash;
    expect(hashQuery().get('programCode')).toBe('HAVEN');

    // The modal sheet's aria-hidden pass keeps the result count's live region and so marks "Clear all" itself
    // aria-hidden, which leaves it no accessible name in Testing Library: the button is found by its text.
    const clearAll = [...main().querySelectorAll('button')].find((button) => (button.textContent ?? '').trim() === 'Clear all');
    expect(clearAll, 'the FilterBar Clear all button').toBeTruthy();
    fireEvent.click(clearAll);
    await stayAndExpectUnchanged(before);
    expect(hashQuery().get('programCode')).toBe('HAVEN');
  });

  // @spec UI-WORK-PANEL-011, UI-NAV-DIRTY-015
  it('asks before a lanes change', async () => {
    const { user } = await openPipeline();
    await openDraftColumn(user);
    await dirtyDeleteDialog(user);
    const before = window.location.hash;

    await act(async () => {
      window.location.hash = `#/pipeline?lanes=owner&peek=${DELETABLE}`;
    });
    await stayAndExpectUnchanged(before);
    expect(hashQuery().get('lanes')).toBeNull();
  });

  // @spec UI-WORK-PANEL-011, UI-NAV-DIRTY-015
  it('asks before a view change to Table', async () => {
    const { user } = await openPipeline();
    await openDraftColumn(user);
    await dirtyDeleteDialog(user);
    const before = window.location.hash;

    fireEvent.click(within(main()).getByRole('radio', { name: 'Table', hidden: true }));
    await stayAndExpectUnchanged(before);
    expect(hashQuery().get('view')).not.toBe('table');
  });

  // @spec UI-WORK-PANEL-019
  it('closes the panel on Escape through the guard and returns focus to the card that opened it', async () => {
    const { user } = await openPipeline();
    await openDraftColumn(user);
    await dirtyDeleteDialog(user);

    await user.keyboard('{Escape}');
    const guard = await findUnsavedChangesDialog();
    fireEvent.click(dialogButton(guard, 'Leave without saving'));
    await waitFor(() => expect(queryUnsavedChangesDialog()).toBeNull(), FIND);
    // A dialog hosted over the panel takes the first Escape; with nothing dirty left the next one closes the panel unasked.
    if (querySidePanel(DELETABLE)) await user.keyboard('{Escape}');
    expect(queryUnsavedChangesDialog()).toBeNull();

    await waitFor(() => expect(querySidePanel(DELETABLE)).toBeNull(), FIND);
    await waitFor(() => expect(hashQuery().get('peek')).toBeNull(), FIND);
    await waitFor(() => expect(document.activeElement).toBe(cardFor(DELETABLE)), FIND);
  });
});

describe('a revoked record with a dirty hosted dialog', () => {
  // @spec UI-WORK-PANEL-015
  it('first shows the typed reason in a PreservedText block, then the record guard', async () => {
    const { stream, user } = await openPipeline();
    await openDraftColumn(user);
    await dirtyDeleteDialog(user);

    server.records.delete(DELETABLE);
    server.rows.delete(DELETABLE);
    await emitChange(stream, [{ collection: 'evaluations', id: DELETABLE, op: 'revoked' }]);

    const block = await waitFor(() => {
      const holders = screen
        .getAllByText(REASON, { exact: false, ignore: 'textarea, input' })
        .map((el) => el.parentElement?.closest('div'))
        .filter((el) => el && within(el).queryByRole('button', { name: 'Copy text', hidden: true }));
      if (holders.length === 0) throw new Error('No PreservedText block with the typed reason');
      return holders[0];
    }, FIND);
    expect(text(block)).toContain(REASON);
    await waitFor(() => expect(document.body.textContent).toContain(GUARD_MESSAGE), FIND);
    // The typed text stays until the user dismisses it.
    expect(text(block)).toContain(REASON);
    expect(block.isConnected).toBe(true);
  });
});
