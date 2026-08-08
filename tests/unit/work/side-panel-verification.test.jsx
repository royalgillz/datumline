// The pipeline side panel hosting the verification panel, and the coaching
// panel for a fixture actor, src/work/PipelineSidePanel.jsx (build slice 6,
// sub-slice 6c, area C1): the panel opened from a card menu verification
// decision hosts UI-PAGE's `VerificationPanel({ evaluation, action, host:
// "sidePanel", onDone })` unchanged with that decision preselected and
// UI-PAGE's validation, breach fields and conflict handling; a decision that
// succeeds shows the success toast ("{ID} closed, coaching accepted", "{ID}
// returned to {Ops owner}", G136) and the record's new state, and moves the
// card from Coaching to verify to Closed or With Operations on the next
// column refetch; a dirty verification panel runs the unsaved-changes dialog
// before the panel closes or its content changes, holds an in-app
// navigation, and keeps its typed text in a PreservedText block when a
// `revoked` ref arrives. The side panel hosts whichever panel `pageModeFor`
// yields, so the coaching branch (`CoachingPanel` for coach mode) is proven
// with a fixture actor (decision G140): a contrived QA Lead read of an
// `assigned_ops` record carrying the coaching keys.
//
// Staged under tests/_pending/slice6/unit/work/; the 6b pre-flight (6c merged into 6b, G152) moves it
// to tests/unit/work/ by removing the `_pending/slice6/` segment (G147), so
// the imports and vi.mock paths below are relative to that final place. The
// pattern is tests/unit/work/side-panel-review.test.jsx (5c A1).
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (Evaluation
// Pipeline Board: Side panel and its Rules; Build Slices row 6), the
// evaluation-page design (Page Modes; Action Panels, the Coaching and
// Verification rows; Results, Errors, and Conflicts: the success toast and
// the conflict dialog "{ID} changed while you were working"; When an action
// disappears while the user is typing), the shell-and-navigation design
// (Unsaved-Changes Guard) and decisions G134, G136, G139 and G140 in
// docs/research/slice6/decisions-6.md.
//
// Partial in slice 6: UI-NAV-DIRTY-003 stays open for the forms of later
// slices (slice 11); UI-WORK-PANEL-016 and 017 are cited for the
// verification decisions with no marker dependency.
//
// DOM contract: as in card-verification-actions.test.jsx; the Accept and
// close comment is the textbox named "Comment" and the Return to Operations
// reason the textbox named "Reason"; the breach category is the combobox
// named "Breach category"; the coaching panel's notes are the textbox named
// "Coaching notes"; the success toast is in a polite live region; the
// unsaved-changes dialog holds "Leave without saving?" with Stay and Leave
// without saving and names each dirty form by its action label; the
// PreservedText block holds the typed text and a "Copy text" button.
//
// VerificationPanel and CoachingPanel are wrapped as in
// card-verification-actions.test.jsx to record each render's
// { panel, id, action, host } on globalThis.
//
// Vitest project 'ui' (jsdom), real timers; the open QA Lead Verification and
// Ops Coaching attempts are due days after the real clock unless a test makes
// one overdue. Test data only: every name, MRN and ID is fictional.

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
  COACH_ACTIONS,
  coachEntries,
  coachingAssigned,
  coachingDelivered,
  coachingRevision,
  VERIFY_ACTIONS,
  verifyEntries,
} from '../../helpers/ui/coaching-projections.js';
import { activeAttemptOf, closedRecord, DIRECTORY, GUARD_MESSAGE, PEOPLE, politeTexts, squash, storedAttempt } from '../../helpers/ui/evaluation-projections.js';
import { authMeFor, bootstrapWithDirectory, HOUR } from '../../helpers/ui/work-item-fixtures.js';

const RENDERS_KEY = '__groundline6cC1PanelRenders';

/** A vi.mock factory wrapping the module's `exportName` to record each render's props. */
const recorded = vi.hoisted(
  () => (exportName) => async (importOriginal) => {
    const mod = await importOriginal();
    if (typeof mod[exportName] !== 'function') return mod;
    const { createElement: h } = await import('react');
    function Recorded(props) {
      (globalThis.__groundline6cC1PanelRenders ??= []).push({ panel: exportName, id: props?.evaluation?.id, action: props?.action, host: props?.host });
      return h(mod[exportName], props);
    }
    return { ...mod, [exportName]: Recorded };
  },
);
vi.mock('../../../src/evaluation/panels/VerificationPanel.jsx', recorded('VerificationPanel'));
vi.mock('../../../src/evaluation/panels/CoachingPanel.jsx', recorded('CoachingPanel'));

// renderApp re-imports the module graph (vi.resetModules); registering the mocks again before each test lets
// their factories run in the same graph as the App, so the panels and the App share one registry and toaster.
beforeEach(() => {
  vi.doMock('../../../src/evaluation/panels/VerificationPanel.jsx', recorded('VerificationPanel'));
  vi.doMock('../../../src/evaluation/panels/CoachingPanel.jsx', recorded('CoachingPanel'));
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
const VERIFY_HEADING = 'Verify coaching';
const COACH_HEADING = /^Coaching for /;

const VERIFY_CARD = 'EV-1621';
const VERIFY_CARD_TWO = 'EV-1622';
const COACH_CARD = 'EV-1623';
const BOARD_IDS = [VERIFY_CARD, VERIFY_CARD_TWO, COACH_CARD];
const ACTION_KEYS = [...VERIFY_ACTIONS, ...COACH_ACTIONS];

const REASON = 'Add the corrective action the instructions asked for.';
const NOTES = 'Reviewed the follow-up question with the navigator.';
const OPS = PEOPLE.ops_personnel;

// ---------------------------------------------------------------------------
// Rows and records

function summaryRow(id, allowedActions, { status = 'coaching_delivered', version = 7 } = {}) {
  return {
    id,
    version,
    status,
    programCode: 'HAVEN',
    careNavigatorId: CN_ID,
    careNavigatorNameSnapshot: 'Test Navigator One',
    qasUserId: PEOPLE.qas.id,
    assignedQasUserId: PEOPLE.qas.id,
    assignedOpsUserId: status === 'closed' ? null : OPS.id,
    score: 76,
    scoreClassification: 'medium',
    effectiveSeverity: 'high',
    flags: [],
    mrnMasked: maskMrn(`SYN-72${id.slice(3)}`),
    encounterTypeId: null,
    encounterLocal: null,
    encounterAtIso: null,
    timezone: 'America/New_York',
    createdAtIso: '2026-10-07T17:00:00.000Z',
    updatedAtIso: new Date().toISOString(),
    coachingDraftSavedAtIso: null,
    allowedActions,
    activeAttempt: null,
  };
}

/**
 * An open attempt of `stageType`: started an hour ago and due days after the real clock, or two hours past its
 * deadline when `overdue` (then each decision needs breach documentation).
 */
function openAttemptOf(n, stageType, owner, { overdue = false } = {}) {
  const now = Date.now();
  const iso = (ms) => new Date(now + ms).toISOString();
  return overdue
    ? storedAttempt({ n, stageType, owner, startedAtIso: iso(-3 * DAY), dueSoonAtIso: iso(-DAY), deadlineIso: iso(-2 * HOUR), followUpAtIso: iso(DAY) })
    : storedAttempt({ n, stageType, owner, startedAtIso: iso(-HOUR), dueSoonAtIso: iso(2 * DAY), deadlineIso: iso(3 * DAY), followUpAtIso: iso(4 * DAY) });
}

/** The QA Lead's full read of a `coaching_delivered` record at version 7. */
function verifyRecord(id, { overdue = false } = {}) {
  const base = coachingDelivered({ id, version: 7 });
  const verification = openAttemptOf(4, 'qa_lead_verification', null, { overdue });
  const entries = verifyEntries({ overdue }).map((entry) => (overdue ? { ...entry, requires: { ...entry.requires, breach: true } } : entry));
  return coachingDelivered({
    id,
    version: 7,
    slaAttempts: [...base.slaAttempts.slice(0, -1), verification],
    activeAttempt: activeAttemptOf(verification),
    allowedActions: entries,
  });
}

/** Fixture actor (G140): a contrived QA Lead read of an `assigned_ops` record listing the coaching keys. */
function coachRecord(id) {
  const base = coachingAssigned({ id, version: 7 });
  const coaching = openAttemptOf(3, 'ops_coaching', OPS);
  return coachingAssigned({
    id,
    version: 7,
    slaAttempts: [...base.slaAttempts.slice(0, -1), coaching],
    activeAttempt: activeAttemptOf(coaching),
    allowedActions: coachEntries(),
  });
}

// ---------------------------------------------------------------------------
// The scripted server

let server;
let live;

function meta(extra = {}) {
  return { storeEpoch: STORE_EPOCH, storeRev: server.storeRev, ...extra };
}

function putVerify(id, options) {
  server.rows.set(id, summaryRow(id, [...VERIFY_ACTIONS]));
  server.records.set(id, verifyRecord(id, options));
}

function putCoach(id) {
  server.rows.set(id, summaryRow(id, [...COACH_ACTIONS], { status: 'assigned_ops' }));
  server.records.set(id, coachRecord(id));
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
    if (action === 'acceptCoaching') {
      const closed = closedRecord({ id, version: 8, kind: 'coaching_accepted', closedAtIso: new Date().toISOString(), allowedActions: [], updatedByUserId: PEOPLE.qa_lead.id });
      return commit(id, 'closed', { ...closed, closure: { ...closed.closure, comment: request.body?.comment ?? null } });
    }
    if (action === 'returnCoaching') {
      return commit(id, 'assigned_ops', coachingRevision({ id, version: 8, returnReason: request.body?.reason, allowedActions: [], updatedByUserId: PEOPLE.qa_lead.id }));
    }
    return replyError(409, 'INVALID_TRANSITION', 'Not scripted.');
  };
}

function failure(status, code, message, details = {}) {
  return reply(status, { error: { code, message, fields: {}, details: { requestId: `req-${code.toLowerCase()}`, ...details } } });
}

async function openPipeline(hash = '#/pipeline') {
  const authMe = authMeFor('qa_lead');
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
    for (const action of ACTION_KEYS) fake.on('POST', `${LIST_PATH}/${id}/actions/${action}`, actionResponder(id, action));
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

function columnOf(id) {
  return cardFor(id)?.closest('[data-slot="board-column"]')?.getAttribute('data-status') ?? null;
}

function hashQuery() {
  const hash = window.location.hash;
  const mark = hash.indexOf('?');
  return new URLSearchParams(mark >= 0 ? hash.slice(mark + 1) : '');
}

function text(element) {
  return (element?.textContent ?? '').replace(/\s+/g, ' ');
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

/** The panel inside `root` whose h2 matches `name`: its data-shortcut-region root. */
function queryPanelIn(root, name) {
  const heading = root ? within(root).queryByRole('heading', { level: 2, name, hidden: true }) : null;
  return heading?.closest(`[${SHORTCUT_REGION_ATTR}]`) ?? null;
}

async function findHostedPanel(id, name) {
  return waitFor(() => {
    const found = queryPanelIn(querySidePanel(id), name);
    if (!found) throw new Error(`No panel ${name} in the side panel of ${id}`);
    return found;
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

function primaryButton(panel, action) {
  return within(panel).getByRole('button', { name: ACTION_LABELS[action], hidden: true });
}

function reasonBox(panel) {
  return within(panel).getByRole('textbox', { name: /^Reason/i, hidden: true });
}

/** Choose `action` from the card's actions menu and wait for the side panel's panel headed `heading`. */
async function decideFromCardMenu(user, action, id = VERIFY_CARD, heading = VERIFY_HEADING) {
  await findCard(id);
  const item = cardFor(id).closest('li');
  await user.click(within(item).getByRole('button', { name: `Actions for ${id}` }));
  await user.click(within(await screen.findByRole('menu', {}, FIND)).getByRole('menuitem', { name: ACTION_LABELS[action] }));
  await findSidePanel(id);
  return findHostedPanel(id, heading);
}

/** Return to Operations chosen from the card menu with the reason typed: a dirty verification panel. */
async function dirtyReturnPanel(user, id = VERIFY_CARD) {
  const verification = await decideFromCardMenu(user, 'returnCoaching', id);
  await user.type(reasonBox(verification), REASON);
  expect(reasonBox(verification).value).toBe(REASON);
  return verification;
}

async function sendAccept(user, id = VERIFY_CARD) {
  const verification = await decideFromCardMenu(user, 'acceptCoaching', id);
  await user.click(primaryButton(verification, 'acceptCoaching'));
}

async function sendReturn(user, id = VERIFY_CARD) {
  const verification = await dirtyReturnPanel(user, id);
  await user.click(primaryButton(verification, 'returnCoaching'));
}

function sendsOf(fake, action, id = VERIFY_CARD) {
  return fake.requestsTo('POST', `${LIST_PATH}/${id}/actions/${action}`);
}

function renders() {
  return globalThis[RENDERS_KEY] ?? [];
}

/** Expand a collapsible column (Closed) so its cards render. */
async function expandColumn(status) {
  const toggle = column(status)?.querySelector('button[aria-expanded]');
  expect(toggle, `the ${status} column toggle`).toBeTruthy();
  if (toggle.getAttribute('aria-expanded') !== 'true') fireEvent.click(toggle);
  await waitFor(() => expect(column(status).querySelector('button[aria-expanded]').getAttribute('aria-expanded')).toBe('true'), FIND);
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
  delete globalThis[RENDERS_KEY];
  server = { rows: new Map(), records: new Map(), storeRev: 42, queued: {} };
  putVerify(VERIFY_CARD);
  putVerify(VERIFY_CARD_TWO);
  putCoach(COACH_CARD);
});

afterEach(() => {
  live?.restore();
  live = undefined;
  delete globalThis[RENDERS_KEY];
  resetAppGlobals();
  resetBrowserState();
});

// ---------------------------------------------------------------------------

describe('a panel opened from a card menu verification decision', () => {
  // @spec UI-WORK-PANEL-007, UI-PAGE-MODE-017
  it('hosts UI-PAGE\'s VerificationPanel unchanged, in its side-panel host, with Return to Operations preselected', async () => {
    const { user } = await openPipeline();
    const verification = await decideFromCardMenu(user, 'returnCoaching');

    expect(checkedRadios(verification)).toHaveLength(1);
    expect(checkedRadios(verification)[0]).toBe(radioFor(verification, 'returnCoaching'));
    expect(reasonBox(verification)).toBeTruthy();
    expect(renders().some((r) => r.panel === 'VerificationPanel' && r.id === VERIFY_CARD && r.action === 'returnCoaching' && r.host === 'sidePanel')).toBe(true);
  });

  // @spec UI-WORK-PANEL-007
  it('applies UI-PAGE\'s validation: Return to Operations stays disabled until a reason is typed, and nothing is sent', async () => {
    const { fake, user } = await openPipeline();
    const verification = await decideFromCardMenu(user, 'returnCoaching');

    expect(isDisabled(primaryButton(verification, 'returnCoaching')), 'empty reason').toBe(true);
    await user.type(reasonBox(verification), REASON);
    expect(isDisabled(primaryButton(verification, 'returnCoaching')), 'reason typed').toBe(false);
    expect(sendsOf(fake, 'returnCoaching')).toEqual([]);
  });

  // @spec UI-WORK-PANEL-007
  it('shows UI-PAGE\'s breach fields when the QA Lead Verification attempt is past its deadline', async () => {
    putVerify(VERIFY_CARD, { overdue: true });
    const { user } = await openPipeline();
    const verification = await decideFromCardMenu(user, 'acceptCoaching');

    await waitFor(() => expect(within(verification).queryByRole('combobox', { name: /Breach category/i, hidden: true })).not.toBeNull(), FIND);
  });

  // @spec UI-WORK-PANEL-007
  it('applies UI-PAGE\'s conflict handling: a 409 STALE_VERSION on Accept and close opens the conflict dialog, never retried by itself', async () => {
    const latest = { ...verifyRecord(VERIFY_CARD), version: 8, updatedByUserId: PEOPLE.administrator.id, updatedAtIso: new Date().toISOString() };
    server.queued.acceptCoaching = [
      () => {
        server.records.set(VERIFY_CARD, latest);
        return failure(409, 'STALE_VERSION', 'This evaluation changed after you opened it.', { latest });
      },
    ];
    const { fake, user } = await openPipeline();
    await sendAccept(user);

    await waitFor(() => expect(sendsOf(fake, 'acceptCoaching')).toHaveLength(1), FIND);
    const conflict = await waitFor(() => {
      const found = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find((el) => text(el).includes(`${VERIFY_CARD} changed while you were working`));
      if (!found) throw new Error('No conflict dialog');
      return found;
    }, FIND);
    expect(within(conflict).getByRole('button', { name: 'Review latest' })).toBeTruthy();
    expect(within(conflict).getByRole('button', { name: 'Discard my input' })).toBeTruthy();
    await quiet();
    expect(sendsOf(fake, 'acceptCoaching')).toHaveLength(1);
  });
});

describe('a verification decision that succeeds in the side panel', () => {
  // @spec UI-WORK-PANEL-016
  it('sends Accept and close, shows "{ID} closed, coaching accepted" and the closed record\'s state in the panel', async () => {
    const { fake, user } = await openPipeline();
    await sendAccept(user);

    await waitFor(() => expect(sendsOf(fake, 'acceptCoaching')).toHaveLength(1), FIND);
    const [sent] = sendsOf(fake, 'acceptCoaching');
    expect(sent.body).toMatchObject({ baseVersion: 7 });
    expect(sent.headers['idempotency-key'] ?? sent.headers['Idempotency-Key']).toBeTruthy();

    await waitFor(() => expect(politeTexts().some((t) => squash(t).includes(squash(`${VERIFY_CARD} closed, coaching accepted`)))).toBe(true), FIND);
    const panel = await findSidePanel(VERIFY_CARD);
    await waitFor(() => expect(queryPanelIn(panel, VERIFY_HEADING), 'no verification panel on the closed record').toBeNull(), FIND);
    expect(text(panel)).toContain(STATUS_LABELS.closed.long);
    expect(hashQuery().get('peek')).toBe(VERIFY_CARD);
  });

  // @spec UI-WORK-PANEL-016
  it('sends Return to Operations with the reason and shows "{ID} returned to {Ops owner}" and the record With Operations', async () => {
    const { fake, user } = await openPipeline();
    await sendReturn(user);

    await waitFor(() => expect(sendsOf(fake, 'returnCoaching')).toHaveLength(1), FIND);
    expect(sendsOf(fake, 'returnCoaching')[0].body).toMatchObject({ baseVersion: 7, reason: REASON });
    await waitFor(() => expect(politeTexts().some((t) => squash(t).includes(squash(`${VERIFY_CARD} returned to ${OPS.name}`)))).toBe(true), FIND);
    const panel = await findSidePanel(VERIFY_CARD);
    await waitFor(() => expect(text(panel)).toContain(STATUS_LABELS.assigned_ops.long), FIND);
    expect(queryPanelIn(panel, VERIFY_HEADING), 'the QA Lead holds no verification decision now').toBeNull();
  });

  // @spec UI-WORK-PANEL-017
  it('moves the card from Coaching to verify to Closed on the next column refetch after Accept and close', async () => {
    const { fake, stream, user } = await openPipeline();
    await findCard(VERIFY_CARD);
    await expandColumn('closed');
    expect(columnOf(VERIFY_CARD)).toBe('coaching_delivered');
    await sendAccept(user);
    await waitFor(() => expect(sendsOf(fake, 'acceptCoaching')).toHaveLength(1), FIND);

    const columnReads = (status) => fake.requestsTo('GET', LIST_PATH).filter((r) => new URLSearchParams(r.query).get('status') === status).length;
    const before = columnReads('closed');
    await emitChange(stream, [{ collection: 'evaluations', id: VERIFY_CARD, version: 8, op: 'updated' }]);
    await waitFor(() => expect(columnReads('closed')).toBeGreaterThan(before), FIND);
    await waitFor(() => expect(columnOf(VERIFY_CARD)).toBe('closed'), FIND);
    expect(column('coaching_delivered').contains(cardFor(VERIFY_CARD_TWO)), 'the other card stays').toBe(true);
  });

  // @spec UI-WORK-PANEL-017
  it('moves the card from Coaching to verify to With Operations on the next column refetch after Return to Operations', async () => {
    const { fake, stream, user } = await openPipeline();
    await findCard(VERIFY_CARD);
    expect(columnOf(VERIFY_CARD)).toBe('coaching_delivered');
    await sendReturn(user);
    await waitFor(() => expect(sendsOf(fake, 'returnCoaching')).toHaveLength(1), FIND);

    await emitChange(stream, [{ collection: 'evaluations', id: VERIFY_CARD, version: 8, op: 'updated' }]);
    await waitFor(() => expect(columnOf(VERIFY_CARD)).toBe('assigned_ops'), FIND);
    expect(column('coaching_delivered').contains(cardFor(VERIFY_CARD_TWO)), 'the other card stays').toBe(true);
  });
});

describe('the verification panel keyboard in its side-panel host', () => {
  // @spec UI-PAGE-PANEL-039
  it('marks the hosted panel root with data-shortcut-region, the panel h2 its first heading', async () => {
    const { user } = await openPipeline();
    const verification = await decideFromCardMenu(user, 'acceptCoaching');
    expect(verification.hasAttribute(SHORTCUT_REGION_ATTR)).toBe(true);
    expect(querySidePanel(VERIFY_CARD).contains(verification)).toBe(true);
    expect(within(verification).getAllByRole('heading', { hidden: true })[0].textContent.trim()).toBe(VERIFY_HEADING);
  });

  // @spec UI-PAGE-PANEL-034
  it('selects Return to Operations and Accept and close with R and A while focus is on a card', async () => {
    const { user } = await openPipeline();
    const verification = await decideFromCardMenu(user, 'acceptCoaching');
    act(() => radioFor(verification, 'acceptCoaching').focus());
    await user.keyboard('r');
    await waitFor(() => expect(checkedRadios(verification)).toEqual([radioFor(verification, 'returnCoaching')]), FIND);
    act(() => radioFor(verification, 'returnCoaching').focus());
    await user.keyboard('a');
    await waitFor(() => expect(checkedRadios(verification)).toEqual([radioFor(verification, 'acceptCoaching')]), FIND);
  });

  // @spec UI-PAGE-PANEL-035
  it('activates Return to Operations with Ctrl+Enter from inside the Reason Textarea', async () => {
    const { fake, user } = await openPipeline();
    const verification = await dirtyReturnPanel(user);
    act(() => reasonBox(verification).focus());
    await user.keyboard('{Control>}{Enter}{/Control}');
    await waitFor(() => expect(sendsOf(fake, 'returnCoaching')).toHaveLength(1), FIND);
    expect(sendsOf(fake, 'returnCoaching')[0].body).toMatchObject({ reason: REASON });
    expect(sendsOf(fake, 'acceptCoaching')).toEqual([]);
  });
});

describe('focus when the side panel closes after its card left the board', () => {
  // @spec UI-WORK-PANEL-022
  it('moves focus to the card that took its place in the column', async () => {
    const { fake, stream, user } = await openPipeline();
    await findCard(VERIFY_CARD_TWO);
    await sendAccept(user);
    await waitFor(() => expect(sendsOf(fake, 'acceptCoaching')).toHaveLength(1), FIND);
    // The accepted record no longer shows on the board (as in a collapsed Closed column).
    server.rows.delete(VERIFY_CARD);
    await emitChange(stream, [{ collection: 'evaluations', id: VERIFY_CARD, version: 8, op: 'updated' }]);
    await waitFor(() => expect(cardFor(VERIFY_CARD)).toBeNull(), FIND);

    await user.keyboard('{Escape}');
    await waitFor(() => expect(querySidePanel(VERIFY_CARD)).toBeNull(), FIND);
    await waitFor(() => expect(document.activeElement).toBe(cardFor(VERIFY_CARD_TWO)), FIND);
  });
});

describe('the unsaved-changes guard on a dirty verification panel', () => {
  async function stayAndExpectUnchanged(hashBefore) {
    const guard = await findUnsavedChangesDialog();
    expect(window.location.hash, 'nothing changed while the question is open').toBe(hashBefore);
    expect(querySidePanel(VERIFY_CARD)).not.toBeNull();
    fireEvent.click(dialogButton(guard, 'Stay'));
    await waitFor(() => expect(queryUnsavedChangesDialog()).toBeNull(), FIND);
    expect(window.location.hash).toBe(hashBefore);
    expect(reasonBox(await findHostedPanel(VERIFY_CARD, VERIFY_HEADING)).value).toBe(REASON);
  }

  const TRIGGERS = [
    ['Escape', async (user) => user.keyboard('{Escape}')],
    ['the close button', async () => fireEvent.click(within(querySidePanel(VERIFY_CARD)).getAllByRole('button', { name: 'Close', hidden: true }).at(-1))],
    ['opening another card', async () => fireEvent.click(cardFor(VERIFY_CARD_TWO))],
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
          window.location.hash = `#/pipeline?lanes=owner&peek=${VERIFY_CARD}`;
        }),
    ],
    ['a view change to Table', async () => fireEvent.click(within(main()).getByRole('radio', { name: 'Table', hidden: true }))],
  ];

  // @spec UI-WORK-PANEL-011
  it.each(TRIGGERS)('asks before %s changes anything', async (_name, trigger, hash = '#/pipeline') => {
    const { user } = await openPipeline(hash);
    await findCard(VERIFY_CARD_TWO);
    await dirtyReturnPanel(user);
    const before = window.location.hash;

    await trigger(user);
    await stayAndExpectUnchanged(before);
    expect(hashQuery().get('peek')).toBe(VERIFY_CARD);
  });

  // @spec UI-NAV-DIRTY-003
  it('registers the verification panel with the dirty registry: an in-app navigation is held and the dialog names Return to Operations', async () => {
    const { user } = await openPipeline();
    await dirtyReturnPanel(user);
    const before = window.location.hash;

    const oldURL = window.location.href;
    await act(async () => {
      window.history.pushState(null, '', `${window.location.pathname}${window.location.search}#/work`);
      window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL: window.location.href }));
    });
    const guard = await findUnsavedChangesDialog();
    expect(text(guard)).toContain(ACTION_LABELS.returnCoaching);
    fireEvent.click(dialogButton(guard, 'Stay'));
    await waitFor(() => expect(queryUnsavedChangesDialog()).toBeNull(), FIND);
    expect(window.location.hash).toBe(before);
  });
});

describe('a decision that leaves allowedActions while the verification panel is dirty', () => {
  // @spec UI-WORK-PANEL-007
  it("keeps the verification panel and its typed reason on screen in UI-PAGE's preserved-text state after another user closes the record", async () => {
    const { stream, user } = await openPipeline();
    await dirtyReturnPanel(user);

    // An Administrator closed it: the newer read no longer allows the verification decisions.
    server.records.set(VERIFY_CARD, closedRecord({ id: VERIFY_CARD, version: 8, kind: 'coaching_accepted', allowedActions: [], updatedByUserId: PEOPLE.administrator.id }));
    server.rows.set(VERIFY_CARD, summaryRow(VERIFY_CARD, [], { status: 'closed', version: 8 }));
    await emitChange(stream, [{ collection: 'evaluations', id: VERIFY_CARD, version: 8, op: 'updated' }]);

    const block = await waitFor(() => {
      const panel = querySidePanel(VERIFY_CARD);
      const holder = panel
        ? within(panel)
            .queryAllByText(REASON, { exact: false, ignore: 'textarea, input' })
            .map((el) => el.parentElement?.closest('div'))
            .find((el) => el && within(el).queryByRole('button', { name: 'Copy text', hidden: true }))
        : null;
      if (!holder) throw new Error('No PreservedText block with the typed reason in the side panel');
      return holder;
    }, FIND);
    await quiet();
    expect(block.isConnected, 'the typed text stays while the record has left verify mode').toBe(true);
    expect(querySidePanel(VERIFY_CARD)).not.toBeNull();
  });
});

describe('a revoked record under a dirty verification panel', () => {
  // @spec UI-WORK-PANEL-015
  it('first shows the typed reason in a PreservedText block, then the record guard', async () => {
    const { stream, user } = await openPipeline();
    await dirtyReturnPanel(user);

    server.records.delete(VERIFY_CARD);
    server.rows.delete(VERIFY_CARD);
    await emitChange(stream, [{ collection: 'evaluations', id: VERIFY_CARD, op: 'revoked' }]);

    const block = await waitFor(() => {
      const holders = screen
        .getAllByText(REASON, { exact: false, ignore: 'textarea, input' })
        .map((el) => el.parentElement?.closest('div'))
        .filter((el) => el && within(el).queryByRole('button', { name: 'Copy text', hidden: true }));
      if (holders.length === 0) throw new Error('No PreservedText block with the typed reason');
      return holders[0];
    }, FIND);
    expect(text(block)).toContain(REASON);
    await waitFor(() => expect(text(querySidePanel(VERIFY_CARD))).toContain(GUARD_MESSAGE), FIND);
    expect(block.isConnected, 'the typed text stays until dismissed').toBe(true);
  });
});

describe('the coaching panel in the side panel (fixture actor, G140)', () => {
  // @spec UI-WORK-PANEL-007, UI-PAGE-MODE-017
  it('hosts UI-PAGE\'s CoachingPanel unchanged when pageModeFor yields coach, told the chosen coaching action and its side-panel host', async () => {
    const { user } = await openPipeline();
    const coaching = await decideFromCardMenu(user, 'saveCoachingDraft', COACH_CARD, COACH_HEADING);

    expect(within(coaching).getByRole('textbox', { name: /^Coaching notes/i, hidden: true })).toBeTruthy();
    expect(primaryButton(coaching, 'submitCoaching')).toBeTruthy();
    expect(primaryButton(coaching, 'saveCoachingDraft')).toBeTruthy();
    expect(queryPanelIn(querySidePanel(COACH_CARD), VERIFY_HEADING)).toBeNull();
    expect(renders().some((r) => r.panel === 'CoachingPanel' && r.id === COACH_CARD && r.action === 'saveCoachingDraft' && r.host === 'sidePanel')).toBe(true);
    expect(renders().some((r) => r.panel === 'VerificationPanel' && r.id === COACH_CARD)).toBe(false);
  });

  // @spec UI-WORK-PANEL-011, UI-NAV-DIRTY-003
  it('registers the coaching form with the dirty registry: typed notes hold Escape with the unsaved-changes dialog', async () => {
    const { user } = await openPipeline();
    const coaching = await decideFromCardMenu(user, 'submitCoaching', COACH_CARD, COACH_HEADING);
    const notes = within(coaching).getByRole('textbox', { name: /^Coaching notes/i, hidden: true });
    await user.type(notes, NOTES);
    const before = window.location.hash;

    await user.keyboard('{Escape}');
    const guard = await findUnsavedChangesDialog();
    expect(window.location.hash).toBe(before);
    fireEvent.click(dialogButton(guard, 'Stay'));
    await waitFor(() => expect(queryUnsavedChangesDialog()).toBeNull(), FIND);
    expect(querySidePanel(COACH_CARD)).not.toBeNull();
    expect(within(await findHostedPanel(COACH_CARD, COACH_HEADING)).getByRole('textbox', { name: /^Coaching notes/i, hidden: true }).value).toBe(NOTES);
  });
});
