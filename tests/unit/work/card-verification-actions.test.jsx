// Pipeline board card menu verification and coaching decisions,
// src/work/PipelineBoard.jsx (build slice 6, sub-slice 6c, area C1): the card
// menu's decision group reads UI-PAGE's extended `DECISION_ACTIONS_HOSTED`
// (the slice-5 review keys plus saveCoachingDraft, submitCoaching,
// acceptCoaching and returnCoaching), so a QA Lead's Coaching to verify card
// whose `allowedActions` holds the verification decisions lists Accept and
// close and Return to Operations, never the bulk key bulkAcceptCoaching
// (labelled "Accept and close" too) nor an unhosted More actions key;
// choosing one opens the side panel hosting UI-PAGE's `VerificationPanel`
// with that decision preselected (`onOpen(id, { action })`). The coaching
// branch of the same rule is proven with a fixture actor (decision G140):
// a contrived QA Lead read of an `assigned_ops` record carrying the coaching
// keys, since no pipeline reader holds them in practice (Operational
// Personnel cannot open `#/pipeline`, UI-WORK-BOARD-002). The board offers no
// drag interaction, and the card menu and the card itself open the one
// verification panel.
//
// Staged under tests/_pending/slice6/unit/work/; the 6b pre-flight (6c merged into 6b, G152) moves it
// to tests/unit/work/ by removing the `_pending/slice6/` segment (G147), so
// the imports and vi.mock paths below are relative to that final place. The
// pattern is tests/unit/work/card-review-actions.test.jsx (5c A1).
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (Evaluation
// Pipeline Board: Card, Side panel; Build Slices row 6), the evaluation-page
// design (Page Modes: preselection from a pipeline card menu; Action Panels;
// Module Map: `ActionPanel.jsx` with `DECISION_ACTIONS_HOSTED`,
// `panels/VerificationPanel.jsx` and `panels/CoachingPanel.jsx`) and decisions
// G139 and G140 in docs/research/slice6/decisions-6.md.
//
// Partial in slice 6: EVAL-ACTIONS-012 is [x] (with the reassignment dialog
// of slice 7 and the correction and reopen dialogs of slice 10).
//
// DOM contract (shared with card-review-actions.test.jsx and
// side-panel-verification.test.jsx): a card is [data-slot="board-card"] with
// data-evaluation-id; its actions button "Actions for {ID}" sits in the
// card's list item; the menu is role="menu" with role="menuitem" entries
// named by their ACTION_LABELS label; the side panel is the dialog whose
// aria-labelledby title is the evaluation ID; the verification panel is the
// data-shortcut-region element holding the h2 "Verify coaching" with its
// decision radios named by their ACTION_LABELS label and its primary button
// named exactly the chosen decision's label; the coaching panel is the
// data-shortcut-region element holding the h2 starting "Coaching for ".
//
// VerificationPanel and CoachingPanel are wrapped (vi.mock with
// importOriginal, registered again with vi.doMock before each test so the
// wrapper runs in the App's module graph) to record each render's
// { panel, id, action, host } on globalThis; the wrappers render the
// originals unchanged.
//
// Vitest project 'ui' (jsdom), real timers; the open QA Lead Verification and
// Ops Coaching attempts are due days after the real clock, so no breach
// documentation is needed. Test data only: every name, MRN and ID is
// fictional.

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
import { actionEntry, COACH_ACTIONS, coachEntries, coachingAssigned, coachingDelivered, VERIFY_ACTIONS, verifyEntries } from '../../helpers/ui/coaching-projections.js';
import { activeAttemptOf, DIRECTORY, PEOPLE, storedAttempt } from '../../helpers/ui/evaluation-projections.js';
import { authMeFor, bootstrapWithDirectory, HOUR } from '../../helpers/ui/work-item-fixtures.js';

const RENDERS_KEY = '__groundline6cC1CardPanelRenders';

/** A vi.mock factory wrapping the module's `exportName` to record each render's props. */
const recorded = vi.hoisted(
  () => (exportName) => async (importOriginal) => {
    const mod = await importOriginal();
    if (typeof mod[exportName] !== 'function') return mod;
    const { createElement: h } = await import('react');
    function Recorded(props) {
      (globalThis.__groundline6cC1CardPanelRenders ??= []).push({ panel: exportName, id: props?.evaluation?.id, action: props?.action, host: props?.host });
      return h(mod[exportName], props);
    }
    return { ...mod, [exportName]: Recorded };
  },
);
vi.mock('../../../src/evaluation/panels/VerificationPanel.jsx', recorded('VerificationPanel'));
vi.mock('../../../src/evaluation/panels/CoachingPanel.jsx', recorded('CoachingPanel'));

// renderApp re-imports the module graph (vi.resetModules); registering the mocks again before each test lets
// their factories run in the same graph as the App.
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
const REVIEW_KEYS = Object.freeze(['closeNotEscalated', 'returnForRework', 'assignToOperations']);

// Coaching to verify cards: the verification pair beside an unhosted More actions key and the bulk key; a
// second one for the "open another card" path; an `assigned_ops` card carrying the coaching keys for the
// fixture actor (G140).
const VERIFY_CARD = 'EV-1611';
const VERIFY_CARD_TWO = 'EV-1612';
const COACH_CARD = 'EV-1613';
const BOARD_IDS = [VERIFY_CARD, VERIFY_CARD_TWO, COACH_CARD];

// ---------------------------------------------------------------------------
// Rows and records

/** An EvaluationSummary row with `allowedActions` as keys. */
function summaryRow(id, allowedActions, status) {
  return {
    id,
    version: 7,
    status,
    programCode: 'HAVEN',
    careNavigatorId: CN_ID,
    careNavigatorNameSnapshot: 'Test Navigator One',
    qasUserId: PEOPLE.qas.id,
    assignedQasUserId: PEOPLE.qas.id,
    assignedOpsUserId: PEOPLE.ops_personnel.id,
    score: 76,
    scoreClassification: 'medium',
    effectiveSeverity: 'high',
    flags: [],
    mrnMasked: maskMrn(`SYN-71${id.slice(3)}`),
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

/** An open attempt of `stageType` that started an hour ago and is due days after the real clock. */
function onTrack(n, stageType, owner) {
  const now = Date.now();
  const iso = (ms) => new Date(now + ms).toISOString();
  return storedAttempt({ n, stageType, owner, startedAtIso: iso(-HOUR), dueSoonAtIso: iso(2 * DAY), deadlineIso: iso(3 * DAY), followUpAtIso: iso(4 * DAY) });
}

/** The full-read `allowedActions` entries for `keys`: the verification pair in its server shape, bulk keys left out. */
function entriesFor(keys) {
  const verify = keys.filter((key) => VERIFY_ACTIONS.includes(key));
  const rest = keys.filter((key) => !VERIFY_ACTIONS.includes(key) && !key.startsWith('bulk'));
  return [...verifyEntries({ actions: verify }), ...rest.map((key) => (COACH_ACTIONS.includes(key) ? coachEntries([key])[0] : actionEntry(key)))];
}

/** The QA Lead's full read of a `coaching_delivered` record whose QA Lead Verification attempt is on track. */
function verifyRecord(id, keys) {
  const base = coachingDelivered({ id, version: 7 });
  const verification = onTrack(4, 'qa_lead_verification', null);
  return coachingDelivered({
    id,
    version: 7,
    slaAttempts: [...base.slaAttempts.slice(0, -1), verification],
    activeAttempt: activeAttemptOf(verification),
    allowedActions: entriesFor(keys),
  });
}

/** Fixture actor (G140): a contrived QA Lead read of an `assigned_ops` record listing the coaching keys. */
function coachRecord(id, keys) {
  const base = coachingAssigned({ id, version: 7 });
  const coaching = onTrack(3, 'ops_coaching', PEOPLE.ops_personnel);
  return coachingAssigned({
    id,
    version: 7,
    slaAttempts: [...base.slaAttempts.slice(0, -1), coaching],
    activeAttempt: activeAttemptOf(coaching),
    allowedActions: entriesFor(keys),
  });
}

// ---------------------------------------------------------------------------
// The scripted server

let server;
let live;

function meta(extra = {}) {
  return { storeEpoch: STORE_EPOCH, storeRev: server.storeRev, ...extra };
}

function putVerify(id, keys) {
  server.rows.set(id, summaryRow(id, keys, 'coaching_delivered'));
  server.records.set(id, verifyRecord(id, keys));
}

function putCoach(id, keys) {
  server.rows.set(id, summaryRow(id, keys, 'assigned_ops'));
  server.records.set(id, coachRecord(id, keys));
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

/** Sign in as the QA Lead, render the App at `hash`, open the live stream and wait for the pipeline. */
async function openPipeline(hash = '#/pipeline') {
  const authMe = authMeFor('qa_lead');
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrapWithDirectory(authMe, DIRECTORY)) });
  fake.on('POST', MY_WORK_PATH, reply(200, { data: { items: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } }));
  fake.on(
    'POST',
    SUMMARY_PATH,
    reply(200, { data: { recipientUserId: authMe.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42 } }),
  );
  // The panels' effect summaries read the program's SLA configuration (G121, G136).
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

function querySidePanel(id) {
  return (
    [...document.querySelectorAll('[role="dialog"]')].find(
      (el) => (document.getElementById(el.getAttribute('aria-labelledby') ?? '')?.textContent ?? '').trim() === id,
    ) ?? null
  );
}

/** The panel inside the side panel of `id` whose h2 matches `name`: its data-shortcut-region root. */
function queryHostedPanel(id, name) {
  const panel = querySidePanel(id);
  const heading = panel ? within(panel).queryByRole('heading', { level: 2, name, hidden: true }) : null;
  return heading?.closest(`[${SHORTCUT_REGION_ATTR}]`) ?? null;
}

async function findHostedPanel(id, name) {
  return waitFor(() => {
    const found = queryHostedPanel(id, name);
    if (!found) throw new Error(`No panel ${name} in the side panel of ${id}`);
    return found;
  }, FIND);
}

function radioFor(root, action) {
  const escaped = ACTION_LABELS[action].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return within(root).queryByRole('radio', { name: new RegExp(`^${escaped}`), hidden: true });
}

function isChecked(radio) {
  return radio?.getAttribute('aria-checked') === 'true' || radio?.checked === true;
}

function checkedRadios(root) {
  return within(root)
    .queryAllByRole('radio', { hidden: true })
    .filter((radio) => isChecked(radio));
}

function offeredDecisions(root) {
  return VERIFY_ACTIONS.filter((action) => radioFor(root, action));
}

/** The hosted decisions the menu lists for `keys`, in DECISION_ACTIONS_HOSTED order, by label. */
function hostedLabels(keys) {
  return DECISION_ACTIONS_HOSTED.filter((key) => keys.includes(key)).map((key) => ACTION_LABELS[key]);
}

function renders() {
  return globalThis[RENDERS_KEY] ?? [];
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
  delete globalThis[RENDERS_KEY];
  server = { rows: new Map(), records: new Map(), storeRev: 42 };
  putVerify(VERIFY_CARD, [...VERIFY_ACTIONS, 'restoreDraft', 'bulkAcceptCoaching']);
  putVerify(VERIFY_CARD_TWO, [...VERIFY_ACTIONS]);
  putCoach(COACH_CARD, [...COACH_ACTIONS]);
});

afterEach(() => {
  live?.restore();
  live = undefined;
  delete globalThis[RENDERS_KEY];
  resetAppGlobals();
  resetBrowserState();
});

// ---------------------------------------------------------------------------

describe('the hosted decision keys', () => {
  // @spec UI-WORK-CARD-006
  it('extends DECISION_ACTIONS_HOSTED with the coaching and verification decisions beside the review decisions, and no bulk key', () => {
    expect([...DECISION_ACTIONS_HOSTED].sort()).toEqual([...REVIEW_KEYS, ...COACH_ACTIONS, ...VERIFY_ACTIONS].sort());
    expect(DECISION_ACTIONS_HOSTED.some((key) => key.startsWith('bulk'))).toBe(false);
  });
});

describe('the actions menu on a Coaching to verify card', () => {
  // @spec UI-WORK-CARD-006, EVAL-ACTIONS-012
  it('lists Accept and close and Return to Operations by their UI-DS labels, never the bulk key or an unhosted More actions key', async () => {
    const { user } = await openPipeline();
    await findCard(VERIFY_CARD);
    expect(cardFor(VERIFY_CARD).closest('[data-slot="board-column"]').getAttribute('data-status')).toBe('coaching_delivered');

    const menu = await openMenu(user, VERIFY_CARD);
    // bulkAcceptCoaching shares the label "Accept and close", so the exact list proves it is not listed a second time.
    expect(menuItemNames(menu)).toEqual(hostedLabels(VERIFY_ACTIONS));
    expect(menuItemNames(menu)).toHaveLength(2);
    // restoreDraft is allowed but the pipeline never hosts Restore (work-queues Decisions, "Restore from the pipeline").
    expect(menu.textContent).not.toContain(ACTION_LABELS.restoreDraft);
    expect(menu.textContent).not.toContain('More actions');
  });

  // @spec UI-WORK-CARD-011
  it("lists the decisions in the order of the record's allowedActions, as the verification panel's cards", async () => {
    putVerify(VERIFY_CARD, ['returnCoaching', 'acceptCoaching']);
    const { user } = await openPipeline();
    await findCard(VERIFY_CARD);

    const menu = await openMenu(user, VERIFY_CARD);
    expect(menuItemNames(menu)).toEqual([ACTION_LABELS.returnCoaching, ACTION_LABELS.acceptCoaching]);
  });

  // @spec UI-WORK-CARD-006
  it('lists only the verification decisions the record allows', async () => {
    putVerify(VERIFY_CARD, ['returnCoaching']);
    const { user } = await openPipeline();
    await findCard(VERIFY_CARD);

    const menu = await openMenu(user, VERIFY_CARD);
    expect(menuItemNames(menu)).toEqual([ACTION_LABELS.returnCoaching]);
  });

  // @spec UI-WORK-CARD-006, EVAL-ACTIONS-012
  it('groups the verification decisions before the More actions entries', async () => {
    // Contrived row: deleteDraft on a coaching_delivered record puts one hosted More actions entry beside the decisions.
    putVerify(VERIFY_CARD, [...VERIFY_ACTIONS, 'deleteDraft', 'bulkAcceptCoaching']);
    const { user } = await openPipeline();
    await findCard(VERIFY_CARD);

    const menu = await openMenu(user, VERIFY_CARD);
    expect(menuItemNames(menu)).toEqual([...hostedLabels(VERIFY_ACTIONS), ACTION_LABELS.deleteDraft]);
    const groupLabel = within(menu).getByText('More actions');
    const decisions = within(menu).getAllByRole('menuitem').slice(0, 2);
    const remove = within(menu).getByRole('menuitem', { name: ACTION_LABELS.deleteDraft });
    for (const decision of decisions) {
      expect(decision.compareDocumentPosition(groupLabel) & Node.DOCUMENT_POSITION_FOLLOWING, 'each decision before the More actions label').toBeTruthy();
      expect(groupLabel.contains(decision)).toBe(false);
    }
    expect(groupLabel.compareDocumentPosition(remove) & Node.DOCUMENT_POSITION_FOLLOWING, 'Delete draft under the More actions label').toBeTruthy();
  });

  // @spec UI-WORK-CARD-006, EVAL-ACTIONS-012
  it('lists the coaching decisions for a reader whose allowedActions holds them (fixture actor, G140)', async () => {
    const { user } = await openPipeline();
    await findCard(COACH_CARD);

    const menu = await openMenu(user, COACH_CARD);
    expect(menuItemNames(menu)).toEqual(hostedLabels(COACH_ACTIONS));
  });
});

describe('choosing a verification decision from the card menu', () => {
  // @spec UI-WORK-CARD-007, UI-PAGE-MODE-017, EVAL-ACTIONS-012
  it.each(VERIFY_ACTIONS)('opens the side panel hosting the verification panel with %s preselected', async (action) => {
    const { user } = await openPipeline();
    await findCard(VERIFY_CARD);

    const menu = await openMenu(user, VERIFY_CARD);
    await user.click(within(menu).getByRole('menuitem', { name: ACTION_LABELS[action] }));

    await waitFor(() => expect(hashQuery().get('peek')).toBe(VERIFY_CARD), FIND);
    const verification = await findHostedPanel(VERIFY_CARD, VERIFY_HEADING);
    await waitFor(() => expect(checkedRadios(verification)).toHaveLength(1), FIND);
    expect(isChecked(radioFor(verification, action)), `${action} is the preselected decision`).toBe(true);
    expect(within(verification).getByRole('button', { name: ACTION_LABELS[action], hidden: true })).toBeTruthy();
    // The hosted panel is UI-PAGE's VerificationPanel, told the decision and its side-panel host.
    expect(renders().some((r) => r.panel === 'VerificationPanel' && r.id === VERIFY_CARD && r.action === action && r.host === 'sidePanel')).toBe(true);
    expect(renders().some((r) => r.panel === 'CoachingPanel')).toBe(false);
  });

  // @spec UI-WORK-CARD-007, UI-PAGE-MODE-017, EVAL-ACTIONS-012
  it('opens the side panel hosting the coaching panel with Submit coaching chosen, for a reader holding it (fixture actor, G140)', async () => {
    const { user } = await openPipeline();
    await findCard(COACH_CARD);

    const menu = await openMenu(user, COACH_CARD);
    await user.click(within(menu).getByRole('menuitem', { name: ACTION_LABELS.submitCoaching }));

    await waitFor(() => expect(hashQuery().get('peek')).toBe(COACH_CARD), FIND);
    const coaching = await findHostedPanel(COACH_CARD, /^Coaching for /);
    expect(within(coaching).getByRole('button', { name: ACTION_LABELS.submitCoaching, hidden: true })).toBeTruthy();
    expect(within(coaching).getByRole('button', { name: ACTION_LABELS.saveCoachingDraft, hidden: true })).toBeTruthy();
    expect(renders().some((r) => r.panel === 'CoachingPanel' && r.id === COACH_CARD && r.action === 'submitCoaching' && r.host === 'sidePanel')).toBe(true);
    expect(queryHostedPanel(COACH_CARD, VERIFY_HEADING)).toBeNull();
  });
});

describe('no drag interaction; one verification panel from the card menu and the side panel', () => {
  // @spec EVAL-ACTIONS-008
  it('offers no draggable card and sends nothing when a Coaching to verify card is dragged onto another column', async () => {
    const { fake } = await openPipeline();
    await findCard(VERIFY_CARD);

    expect(main().querySelectorAll('[draggable="true"]')).toHaveLength(0);
    const before = window.location.hash;
    const card = cardFor(VERIFY_CARD);
    const target = main().querySelector('[data-slot="board-column"][data-status="closed"]');
    expect(target, 'the Closed column').not.toBeNull();
    await act(async () => {
      fireEvent.dragStart(card);
      fireEvent.dragEnter(target);
      fireEvent.dragOver(target);
      fireEvent.drop(target);
      fireEvent.dragEnd(card);
    });
    expect(window.location.hash).toBe(before);
    expect(fake.requests.filter((r) => r.method === 'POST' && r.path.startsWith(`${LIST_PATH}/`))).toEqual([]);
    expect(cardFor(VERIFY_CARD).closest('[data-slot="board-column"]').getAttribute('data-status')).toBe('coaching_delivered');
  });

  // @spec EVAL-ACTIONS-008
  it('opens the same verification panel from the card menu and from a card opened without a chosen action', async () => {
    const { user } = await openPipeline();
    await findCard(VERIFY_CARD);
    await findCard(VERIFY_CARD_TWO);

    await user.click(within(await openMenu(user, VERIFY_CARD)).getByRole('menuitem', { name: ACTION_LABELS.acceptCoaching }));
    const fromMenu = await findHostedPanel(VERIFY_CARD, VERIFY_HEADING);
    const fromMenuDecisions = offeredDecisions(fromMenu);
    expect(fromMenuDecisions).toEqual([...VERIFY_ACTIONS]);

    fireEvent.click(cardFor(VERIFY_CARD_TWO));
    const guard = queryUnsavedChangesDialog();
    if (guard) fireEvent.click(dialogButton(guard, 'Leave without saving'));
    await waitFor(() => expect(hashQuery().get('peek')).toBe(VERIFY_CARD_TWO), FIND);
    const fromPanel = await findHostedPanel(VERIFY_CARD_TWO, VERIFY_HEADING);
    expect(offeredDecisions(fromPanel)).toEqual(fromMenuDecisions);
    expect(checkedRadios(fromPanel)).toHaveLength(0);

    const hosts = renders().filter((r) => r.panel === 'VerificationPanel' && r.host === 'sidePanel');
    expect(hosts.some((r) => r.id === VERIFY_CARD)).toBe(true);
    expect(hosts.some((r) => r.id === VERIFY_CARD_TWO)).toBe(true);
  });
});
