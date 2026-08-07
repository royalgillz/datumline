// The pipeline side panel hosting the Reassign stage owner dialog after the
// dialog is dirty or has succeeded, src/work/PipelineSidePanel.jsx (build
// slice 7, sub-slice 7c, area C2): a dirty hosted Reassign dialog runs the
// UI-NAV unsaved-changes dialog before anything changes on Escape, the
// panel's close button, a scrim click, another card, and a filter, lanes or
// view change; a `revoked` ref for the peeked record while the dialog is
// dirty first shows the typed reason in a PreservedText block, then the
// record guard; a 2xx shows the `handleActionResult` toast ("{ID} reassigned
// to {name}") and the record's new owner in the panel with the same deadline;
// on the next column re-read the card stays in its status column with the new
// owner line and, under `lanes=owner`, moves to the new owner's lane.
//
// Staged under tests/_pending/slice7/unit/work/; the 7c pre-flight moves it
// unchanged to tests/unit/work/, so the imports below are relative to that
// final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (Evaluation
// Pipeline Board: Side panel and its Rules, including "After a reassignment
// the card stays in its column with the new owner, and under `lanes=owner` it
// moves to the new owner's lane on the same re-read."; Swimlanes and presets;
// Build Slices row 7), the evaluation-page design (Dialogs from More actions:
// Reassign stage owner; Results, Errors, and Conflicts: the 2xx row), the
// shell-and-navigation design (Unsaved-Changes Guard), and decisions G155,
// G156, G159 and G174 in docs/research/slice7/decisions-7.md.
//
// Partial in slice 7 (G174): UI-WORK-PANEL-011, 015, 016 and 017 cover the
// Reassign dialog here (the correction and Reopen dialogs are slice 10's);
// the markers are [x]. The Delete draft half is side-panel-dialogs.test.jsx, the
// review decision half side-panel-review.test.jsx. Hosting and the card menu
// entry are area C1 (card-reassign.test.jsx, side-panel-reassign.test.jsx).
//
// DOM contract (7a A3/A4 and the existing side panel tests): the card menu
// "Actions for {ID}" lists the menuitem "Reassign stage owner", which opens
// the side panel (the dialog named by the ID through aria-labelledby) hosting
// the Reassign dialog: the dialog holding the button named exactly
// "Reassign", one owner combobox whose options are named by the user name or
// "QA Lead pool", and the textbox labelled "Reason". The scrim of a modal
// overlay carries the class `bg-scrim`; the topmost scrim is the one a user
// can press. The unsaved-changes dialog reads "Leave without saving?" with
// Stay and Leave without saving; the PreservedText block holds the typed text
// and a "Copy text" button. Cards are [data-slot="board-card"] inside a list
// [data-board-list="{status}"]; owner lanes are [data-slot="board-lane"]
// named by aria-label.
//
// Fixtures: the Administrator reads two submitted records whose open QA Lead
// Review attempt is in the QA Lead pool and due days after the real clock;
// the directory has one QA Lead, so the only choice is that QA Lead ("Test QA
// Lead"). tests/helpers/ui/reassign-projections.js builds the read after the
// reassignment (`afterReassignment`: version + 1, same attempt and deadline).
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
import { PROGRAM_SLA_CONFIG } from '../../helpers/server/sla-close-fixtures.js';
import { changeEvent, createFakeEventSources, heartbeatEvent, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import { activeAttemptOf, DIRECTORY, GUARD_MESSAGE, PEOPLE, storedAttempt, submittedForReview } from '../../helpers/ui/evaluation-projections.js';
import { afterReassignment, REASSIGN_ENTRY } from '../../helpers/ui/reassign-projections.js';
import { authMeFor, bootstrapWithDirectory, HOUR } from '../../helpers/ui/work-item-fixtures.js';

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

const CARD = 'EV-1701';
const CARD_TWO = 'EV-1702';
const BOARD_IDS = [CARD, CARD_TWO];
const MENU_ITEM = ACTION_LABELS.reassignSlaOwner;
const POOL_LANE = 'QA Lead pool';
const QA_LEAD = PEOPLE.qa_lead;
const REASON = 'Test QA Lead takes this review; the pool is empty this week.';
const REASSIGN_PATH = (id) => `${LIST_PATH}/${id}/actions/reassignSlaOwner`;

// ---------------------------------------------------------------------------
// Rows and records

/**
 * The Administrator's full read of a submitted evaluation at version 7: its open QA Lead Review attempt
 * (numbered `n`) is in the QA Lead pool and due days after the real clock, so it is on track.
 */
function poolRecord(id, n) {
  const now = Date.now();
  const iso = (ms) => new Date(now + ms).toISOString();
  const review = storedAttempt({ n, stageType: 'qa_lead_review', owner: null, startedAtIso: iso(-HOUR), dueSoonAtIso: iso(2 * DAY), deadlineIso: iso(3 * DAY), followUpAtIso: iso(4 * DAY) });
  return submittedForReview({ id, version: 7, slaAttempts: [review], activeAttempt: activeAttemptOf(review), allowedActions: [REASSIGN_ENTRY] });
}

/** The EvaluationSummary row of `record`: the card reads its status, allowed action names and open attempt. */
function summaryRow(record) {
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
    mrnMasked: maskMrn(`SYN-71${record.id.slice(3)}`),
    encounterTypeId: null,
    encounterLocal: null,
    encounterAtIso: null,
    timezone: 'America/New_York',
    createdAtIso: '2026-10-07T17:00:00.000Z',
    updatedAtIso: '2026-10-07T17:00:00.000Z',
    coachingDraftSavedAtIso: null,
    allowedActions: (record.allowedActions ?? []).map((entry) => (typeof entry === 'string' ? entry : entry.action)),
    activeAttempt: record.activeAttempt,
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
  server.rows.set(record.id, summaryRow(record));
  server.records.set(record.id, record);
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

/** POST .../actions/reassignSlaOwner: the stored row and record take the new owner and the write's time; the response carries the record. */
function reassignResponder(id) {
  return (request) => {
    const before = server.records.get(id);
    const owner = request.body?.newOwner?.ownerKind === 'role_pool' ? null : DIRECTORY.find((u) => u.id === request.body?.newOwner?.ownerUserId);
    // The server stamps the write with its own clock and actor, as it does for every action reply (the client samples
    // its server offset from the reply's updatedAtIso).
    const record = { ...afterReassignment(before, owner, { reason: request.body?.reason ?? REASON }), updatedAtIso: new Date().toISOString(), updatedByUserId: PEOPLE.administrator.id };
    server.storeRev += 1;
    put(record);
    return reply(200, { data: record, effects: { created: [], changed: [] }, meta: { ...meta(), auditEventIds: [], idempotentReplay: false } });
  };
}

async function openPipeline(hash = '#/pipeline') {
  const authMe = authMeFor('administrator');
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrapWithDirectory(authMe, DIRECTORY)) });
  fake.on('POST', MY_WORK_PATH, () => reply(200, { data: { items: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: server.storeRev, nextChangeAtIso: null } }));
  fake.on(
    'POST',
    SUMMARY_PATH,
    reply(200, { data: { recipientUserId: authMe.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42 } }),
  );
  fake.on('GET', SLA_CONFIG_PATH, () => reply(200, { data: [{ ...PROGRAM_SLA_CONFIG, programCode: 'HAVEN' }], meta: meta({ nextCursor: null }) }));
  fake.on('GET', LIST_PATH, listResponder);
  for (const id of BOARD_IDS) {
    fake.on('GET', `${LIST_PATH}/${id}`, recordResponder(id));
    fake.on('POST', REASSIGN_PATH(id), reassignResponder(id));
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

/** The status column a card is listed in: its list's data-board-list, in the plain and the lanes layout. */
function columnOf(card) {
  return card?.closest('[data-board-list]')?.getAttribute('data-board-list') ?? null;
}

function laneOf(card) {
  return card?.closest('[data-slot="board-lane"]')?.getAttribute('aria-label') ?? null;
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

/** The hosted Reassign stage owner dialog: the innermost dialog holding the button named exactly "Reassign". */
function queryReassignDialog() {
  const all = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].filter((el) =>
    [...el.querySelectorAll('button')].some((b) => (b.textContent ?? '').trim() === 'Reassign'),
  );
  return all.find((el) => !all.some((other) => other !== el && el.contains(other))) ?? null;
}

async function findReassignDialog() {
  return waitFor(() => {
    const dialog = queryReassignDialog();
    if (!dialog) throw new Error('No Reassign stage owner dialog');
    return dialog;
  }, FIND);
}

function reasonField(dialog) {
  return within(dialog).getByRole('textbox', { name: /Reason/i });
}

/** The text of every toast and live region on the page. */
function announcedText() {
  return [...document.querySelectorAll('[role="status"], [role="alert"], [aria-live]')].map((el) => el.textContent ?? '').join(' ');
}

function chipText(panel) {
  return text(panel.querySelector('[data-slot="sla-chip"]')).trim();
}

/** Choose Reassign stage owner from the card's actions menu and wait for the hosted dialog. */
async function reassignFromCardMenu(user, id = CARD) {
  await findCard(id);
  await user.click(within(cardFor(id).closest('li')).getByRole('button', { name: `Actions for ${id}` }));
  await user.click(within(await screen.findByRole('menu', {}, FIND)).getByRole('menuitem', { name: MENU_ITEM }));
  await findSidePanel(id);
  return findReassignDialog();
}

/** The hosted Reassign dialog with the QA Lead chosen and the reason typed: a dirty registered form. */
async function dirtyReassignDialog(user, id = CARD) {
  const dialog = await reassignFromCardMenu(user, id);
  await user.click(within(dialog).getByRole('combobox'));
  await user.click(await screen.findByRole('option', { name: QA_LEAD.name }, FIND));
  await user.type(reasonField(dialog), REASON);
  expect(reasonField(dialog).value).toBe(REASON);
  return dialog;
}

/** A scrim press as Radix reads it: the whole press on the topmost scrim, after its outside listener is registered. */
async function pressScrim() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await act(async () => {
    const target = [...document.querySelectorAll('[class~="bg-scrim"]')].at(-1);
    expect(target, 'a modal scrim').toBeTruthy();
    fireEvent.pointerDown(target);
    fireEvent.mouseDown(target);
    fireEvent.pointerUp(target);
    fireEvent.mouseUp(target);
    fireEvent.click(target);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
  server = { rows: new Map(), records: new Map(), storeRev: 42 };
  put(poolRecord(CARD, 2));
  put(poolRecord(CARD_TWO, 3));
});

afterEach(() => {
  live?.restore();
  live = undefined;
  resetAppGlobals();
  resetBrowserState();
});

// ---------------------------------------------------------------------------

describe('the unsaved-changes guard on a dirty hosted Reassign dialog', () => {
  /** After Stay: the URL, the panel, the dialog and its typed reason are as they were, and nothing was sent. */
  async function stayAndExpectUnchanged(fake, hashBefore) {
    const guard = await findUnsavedChangesDialog();
    expect(window.location.hash, 'nothing changes while the question is open').toBe(hashBefore);
    expect(querySidePanel(CARD)).not.toBeNull();
    fireEvent.click(dialogButton(guard, 'Stay'));
    await waitFor(() => expect(queryUnsavedChangesDialog()).toBeNull(), FIND);
    expect(window.location.hash).toBe(hashBefore);
    expect(querySidePanel(CARD)).not.toBeNull();
    expect(reasonField(await findReassignDialog()).value).toBe(REASON);
    expect(fake.requestsTo('POST', REASSIGN_PATH(CARD))).toHaveLength(0);
  }

  // @spec UI-WORK-PANEL-011
  it('asks before Escape closes anything', async () => {
    const { fake, user } = await openPipeline();
    await dirtyReassignDialog(user);
    const before = window.location.hash;

    await user.keyboard('{Escape}');
    await stayAndExpectUnchanged(fake, before);
  });

  // @spec UI-WORK-PANEL-011
  it("asks before the panel's close button closes it", async () => {
    const { fake, user } = await openPipeline();
    await dirtyReassignDialog(user);
    const before = window.location.hash;

    fireEvent.click(within(await findSidePanel(CARD)).getAllByRole('button', { name: 'Close', hidden: true })[0]);
    await stayAndExpectUnchanged(fake, before);
  });

  // @spec UI-WORK-PANEL-011
  it('asks before a scrim click closes anything', async () => {
    const { fake, user } = await openPipeline();
    await dirtyReassignDialog(user);
    const before = window.location.hash;

    await pressScrim();
    await stayAndExpectUnchanged(fake, before);
  });

  // @spec UI-WORK-PANEL-011
  it('asks before another card opens', async () => {
    const { fake, user } = await openPipeline();
    await dirtyReassignDialog(user);
    const before = window.location.hash;

    fireEvent.click(cardFor(CARD_TWO));
    await stayAndExpectUnchanged(fake, before);
    expect(hashQuery().get('peek')).toBe(CARD);
  });

  // @spec UI-WORK-PANEL-011
  it('asks before a filter change (Clear all)', async () => {
    const { fake, user } = await openPipeline('#/pipeline?programCode=HAVEN');
    await dirtyReassignDialog(user);
    const before = window.location.hash;

    // The modal layers mark "Clear all" aria-hidden, so the button is found by its text.
    const clearAll = [...main().querySelectorAll('button')].find((button) => (button.textContent ?? '').trim() === 'Clear all');
    expect(clearAll, 'the FilterBar Clear all button').toBeTruthy();
    fireEvent.click(clearAll);
    await stayAndExpectUnchanged(fake, before);
    expect(hashQuery().get('programCode')).toBe('HAVEN');
  });

  // @spec UI-WORK-PANEL-011
  it('asks before a lanes change', async () => {
    const { fake, user } = await openPipeline();
    await dirtyReassignDialog(user);
    const before = window.location.hash;

    await act(async () => {
      window.location.hash = `#/pipeline?lanes=owner&peek=${CARD}`;
    });
    await stayAndExpectUnchanged(fake, before);
    expect(hashQuery().get('lanes')).toBeNull();
  });

  // @spec UI-WORK-PANEL-011
  it('asks before a view change to Table', async () => {
    const { fake, user } = await openPipeline();
    await dirtyReassignDialog(user);
    const before = window.location.hash;

    fireEvent.click(within(main()).getByRole('radio', { name: 'Table', hidden: true }));
    await stayAndExpectUnchanged(fake, before);
    expect(hashQuery().get('view')).not.toBe('table');
  });
});

describe('a revoked record under a dirty hosted Reassign dialog', () => {
  // @spec UI-WORK-PANEL-015
  it('first shows the typed reason in a PreservedText block, then the record guard', async () => {
    const { stream, user } = await openPipeline();
    await dirtyReassignDialog(user);

    server.records.delete(CARD);
    server.rows.delete(CARD);
    await emitChange(stream, [{ collection: 'evaluations', id: CARD, op: 'revoked' }]);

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
    // The typed reason stays until the user dismisses it.
    expect(block.isConnected).toBe(true);
    expect(text(block)).toContain(REASON);
  });
});

describe('a successful reassignment in the side panel', () => {
  async function reassignThroughPanel(user) {
    const dialog = await dirtyReassignDialog(user);
    await user.click(within(dialog).getByRole('button', { name: 'Reassign' }));
  }

  // @spec UI-WORK-PANEL-016
  it('shows the success toast "{ID} reassigned to {name}" and the new owner in the panel with the same deadline', async () => {
    const { fake, user } = await openPipeline();
    await findCard(CARD);
    await user.click(cardFor(CARD));
    const panel = await findSidePanel(CARD);
    await waitFor(() => expect(chipText(panel)).not.toBe(''), FIND);
    const chipBefore = chipText(panel);
    expect(text(panel), 'the pool owns the stage before').not.toContain(QA_LEAD.name);
    const deadlineBefore = server.records.get(CARD).activeAttempt.deadlineIso;

    // The same dialog, opened from the panel's own More actions this time.
    await user.click(within(panel).getByRole('button', { name: /More actions/i }));
    await user.click(within(await screen.findByRole('menu', {}, FIND)).getByRole('menuitem', { name: MENU_ITEM }));
    const dialog = await findReassignDialog();
    await user.click(within(dialog).getByRole('combobox'));
    await user.click(await screen.findByRole('option', { name: QA_LEAD.name }, FIND));
    await user.type(reasonField(dialog), REASON);
    await user.click(within(dialog).getByRole('button', { name: 'Reassign' }));

    await waitFor(() => expect(fake.requestsTo('POST', REASSIGN_PATH(CARD))).toHaveLength(1), FIND);
    const [sent] = fake.requestsTo('POST', REASSIGN_PATH(CARD));
    expect(sent.body).toMatchObject({ baseVersion: 7, newOwner: { ownerKind: 'user', ownerUserId: QA_LEAD.id }, reason: REASON });

    await waitFor(() => expect(announcedText()).toContain(`${CARD} reassigned to ${QA_LEAD.name}`), FIND);
    await waitFor(() => expect(queryReassignDialog()).toBeNull(), FIND);
    const after = await findSidePanel(CARD);
    await waitFor(() => expect(text(after)).toContain(QA_LEAD.name), FIND);
    expect(text(after)).not.toContain(POOL_LANE);
    // The reassignment keeps the attempt and its deadline: the chip reads as it did.
    expect(server.records.get(CARD).activeAttempt.deadlineIso).toBe(deadlineBefore);
    expect(chipText(after)).toBe(chipBefore);
    expect(hashQuery().get('peek'), 'the panel stays on the record').toBe(CARD);
  });

  // @spec UI-WORK-PANEL-017
  it('keeps the card in its status column with the new owner line on the next column re-read', async () => {
    const { fake, stream, user } = await openPipeline();
    await findCard(CARD);
    expect(columnOf(cardFor(CARD))).toBe('submitted');
    expect(text(cardFor(CARD))).toContain(`Owner: ${POOL_LANE}`);

    await reassignThroughPanel(user);
    await waitFor(() => expect(fake.requestsTo('POST', REASSIGN_PATH(CARD))).toHaveLength(1), FIND);

    const submittedReads = () => fake.requestsTo('GET', LIST_PATH).filter((r) => new URLSearchParams(r.query).get('status') === 'submitted').length;
    const before = submittedReads();
    await emitChange(stream, [{ collection: 'evaluations', id: CARD, version: 8, op: 'updated' }]);
    await waitFor(() => expect(submittedReads()).toBeGreaterThan(before), FIND);

    await waitFor(() => expect(text(cardFor(CARD))).toContain(`Owner: ${QA_LEAD.name}`), FIND);
    expect(columnOf(cardFor(CARD)), 'a reassignment changes no status').toBe('submitted');
    expect(text(cardFor(CARD_TWO)), 'the other card keeps its owner').toContain(`Owner: ${POOL_LANE}`);
  });

  // @spec UI-WORK-PANEL-017
  it("moves the card to the new owner's lane under lanes=owner on the same re-read, in the same column", async () => {
    const { fake, stream, user } = await openPipeline('#/pipeline?lanes=owner');
    await findCard(CARD);
    expect(laneOf(cardFor(CARD))).toBe(POOL_LANE);
    expect(columnOf(cardFor(CARD))).toBe('submitted');

    await reassignThroughPanel(user);
    await waitFor(() => expect(fake.requestsTo('POST', REASSIGN_PATH(CARD))).toHaveLength(1), FIND);

    const submittedReads = () => fake.requestsTo('GET', LIST_PATH).filter((r) => new URLSearchParams(r.query).get('status') === 'submitted').length;
    const before = submittedReads();
    await emitChange(stream, [{ collection: 'evaluations', id: CARD, version: 8, op: 'updated' }]);
    await waitFor(() => expect(submittedReads()).toBeGreaterThan(before), FIND);

    await waitFor(() => expect(laneOf(cardFor(CARD))).toBe(QA_LEAD.name), FIND);
    expect(columnOf(cardFor(CARD)), 'the card stays in its status column').toBe('submitted');
    expect(text(cardFor(CARD))).toContain(`Owner: ${QA_LEAD.name}`);
    expect(laneOf(cardFor(CARD_TWO)), 'the other card stays in the pool lane').toBe(POOL_LANE);
  });
});
