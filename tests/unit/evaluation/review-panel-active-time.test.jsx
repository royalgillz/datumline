// App-level tests for the active-time counter of the review decision panel
// (build slice 5, sub-slice 5c, area A5): the shared evaluation action panel
// (src/evaluation/ActionPanel.jsx hosting src/evaluation/panels/ReviewPanel.jsx,
// G100) counts the reader's active seconds with UI-SCORE's
// src/scoring/activeTime.js while it offers a qa_lead_review stage action from
// `allowedActions`, sends the unsent whole seconds (at most 28,800) as
// `activeSeconds` on closeNotEscalated, returnForRework and assignToOperations,
// never from a More actions dialog, clears or keeps them by the request's
// outcome, discards them on unload, on an attempt change and on the loss of
// the stage actions, and never shows a counter or timer.
//
// Staged under tests/_pending/unit/evaluation/; the 5c pre-flight moves it
// unchanged to tests/unit/evaluation/, so the imports and vi.mock paths below
// are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Action
// Panels, Active-time counter; Decisions: Active time on action panels), the
// evaluation-workflow design (Active-Time Measurement: the counting rule, the
// optional `activeSeconds` input on the review actions, the clear-or-keep
// rule), the scoring-form design (Active-Time Counter, the module this panel
// reuses) and docs/research/slice5/slice5-plan.json (5c A5).
//
// Partial in slice 5: UI-PAGE-ACTIVE-001 to 004 and EVAL-ACTIVE-012 to 016
// cover the review decision panel on the evaluation page (the scoring form
// half is tests/unit/scoring/ScoringForm-activeTime.test.jsx; the coaching
// and verification panels ship in slice 6). The pipeline side panel hosts the
// same ActionPanel (5c A1); its counter is that component's and is not driven
// again here. The "otherwise keep on 2xx" branch of EVAL-ACTIVE-014 (a 2xx
// that neither completes the stage nor returns an attempt of it) has no review
// decision that reaches it: every 2xx review decision completes the
// qa_lead_review stage. The module test (tests/unit/scoring/activeTime.test.js)
// covers that branch.
//
// The App is the black box (tests/unit/helpers/scoring-fixtures.js
// openScoringForm signed in as the QA Lead): fake timers at START_ISO
// (Thursday 2026-10-08 12:00 EDT), record reads from `server.records`, record
// actions from `server.actionQueues`, every request recorded. The panel's
// once-a-second tick runs on those fake timers and the clock moves only in
// whole seconds through `seconds(n)`, so the counts are exact.
//
// Page state the tests drive (as in ScoringForm-activeTime.test.jsx):
// `document.visibilityState` and `document.hidden` (stubbed getters plus a
// `visibilitychange` event), `document.hasFocus()` (stubbed, plus `focus` and
// `blur` on window), input as keydown, pointerdown, wheel, touchstart and
// input events, and page unload as `beforeunload` plus `pagehide` on window.
//
// DOM contract (with the 5b review panel tests): the panel is the
// `data-shortcut-region` element holding the h2 "Review decision"; action
// cards are radios named from ACTION_LABELS; Close, not escalated has the
// textbox "Comment", Return for rework the textbox "Reason" and the
// multi-select combobox "Whole evaluation", Assign to Operations the combobox
// named with "Assign" and the textbox "Instructions"; the primary button is
// named by the chosen action's label; Retry is the panel's own or the "Not
// saved" save-status popover's (G60).
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ACTION_LABELS } from '../../../src/ui/labels.js';
import { repoRoot, stripComments } from '../coverage/source-scan.js';
import { advance, networkError, reply, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import {
  activeAttemptOf,
  closedRecord,
  deletedDraft,
  PEOPLE,
  reworkInProgress,
  squash,
  storedAttempt,
  submittedForReview,
  withOperations,
} from '../../helpers/ui/evaluation-projections.js';
import { chooseOption, closeScoringForm, EVAL_ID, idempotencyKey, isWrite, openScoringForm, settle } from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

// Every fake API of this file also answers the program SLA configuration read the review panel's effect summary makes (G121)
// and the two reads of the Care Navigator context strip above the panel (G131), so the strip shows no row error whose
// Retry could be taken for the save status's.
vi.mock('../../helpers/server/boot-fake-api.js', async (importOriginal) => {
  const actual = await importOriginal();
  const { PROGRAM_SLA_CONFIG: config } = await import('../../helpers/server/sla-close-fixtures.js');
  return {
    ...actual,
    createFakeApi(...args) {
      const fake = actual.createFakeApi(...args);
      const meta = { storeEpoch: actual.STORE_EPOCH, storeRev: 42, nextCursor: null };
      fake.on('GET', '/api/program-sla-configs', () => actual.reply(200, { data: [{ ...config, programCode: 'HAVEN' }], meta }));
      fake.on('GET', '/api/recurrence-cases', () => actual.reply(200, { data: [], meta }));
      fake.on('POST', '/api/reports/queries/careNavigatorContext', () =>
        actual.reply(200, {
          data: { basis: 'program', trend: { window: { fromWeek: '2026-08-17', toWeek: '2026-10-05' }, points: [], coachingMarkers: [] }, earlierCoaching: [], totalEarlierCoaching: 0 },
          meta: { storeEpoch: actual.STORE_EPOCH, storeRev: 42, nextChangeAtIso: null },
        }),
      );
      return fake;
    },
  };
});

const HASH = `#/evaluations/${EVAL_ID}`;
const CLOSE = ACTION_LABELS.closeNotEscalated;
const RETURN = ACTION_LABELS.returnForRework;
const ASSIGN = ACTION_LABELS.assignToOperations;
const COMMENT = 'Scores match the call; the gaps are minor and need no coaching.';
const OTHER_COMMENT = 'Scores match the call and the evidence; no coaching is needed.';
const INSTRUCTIONS = 'Coach on asking about missed appointments before closing the call.';
const RETURN_REASON = 'The L2 rating needs the evidence timestamp from the call.';
const OPS = PEOPLE.ops_personnel;
const CAP = 28_800;

const BLANK_REQUIRES = Object.freeze({
  reason: false,
  comment: false,
  instructions: false,
  breach: false,
  duplicateAcknowledgement: false,
  nextStageOwner: false,
  returnReasonCodes: false,
});

/** One `allowedActions` entry in the server's shape. */
function entry(action, requires = {}, minLength = null) {
  return { action, requires: { ...BLANK_REQUIRES, ...requires }, minLength };
}

/** The three review decisions as the server lists them for a QA Lead on a High-severity submitted evaluation. */
const REVIEW_ACTIONS = () => [
  entry('closeNotEscalated', { comment: true }, 10),
  entry('returnForRework', { reason: true, returnReasonCodes: true }),
  entry('assignToOperations', { instructions: true }),
];

// ---------------------------------------------------------------------------
// Records and responses

/**
 * The submitted evaluation awaiting the QA Lead's review. `n` names the open
 * qa_lead_review attempt (a different `n` is a different attemptId); `far`
 * moves its deadline to the next week so hours of fake time stay on track.
 */
function reviewRecord({ version = 7, n = 2, far = false, allowedActions = REVIEW_ACTIONS() } = {}) {
  const times = far
    ? { dueSoonAtIso: '2026-10-15T17:30:00.000Z', deadlineIso: '2026-10-15T22:00:00.000Z', followUpAtIso: '2026-10-16T22:00:00.000Z' }
    : {};
  const review = { ...storedAttempt({ n, stageType: 'qa_lead_review', owner: null, ...times }), effectiveSeveritySnapshot: 'high' };
  const base = submittedForReview();
  return submittedForReview({
    version,
    slaAttempts: [...base.slaAttempts.filter((a) => a.stageType !== 'qa_lead_review'), review],
    activeAttempt: activeAttemptOf(review),
    allowedActions,
    returnReasonOptions: [
      { code: 'rating_too_high', label: 'Rating too high' },
      { code: 'evidence_missing', label: 'Evidence missing' },
    ],
  });
}

/** A 2xx action answer carrying `record` as its data. */
function actionOk(record) {
  return reply(200, { data: record, effects: { created: [], changed: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 43, auditEventIds: [], idempotentReplay: false } });
}

function failure(status, code, message, { fields = {} } = {}) {
  return reply(status, { error: { code, message, fields, details: { requestId: `req-${code.toLowerCase().replace(/_/g, '-')}` } } });
}

// ---------------------------------------------------------------------------
// Page state: visibility, focus, input, time

const pageState = { visible: true, focused: true };

function installPageState() {
  pageState.visible = true;
  pageState.focused = true;
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (pageState.visible ? 'visible' : 'hidden') });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => !pageState.visible });
  vi.spyOn(document, 'hasFocus').mockImplementation(() => pageState.focused);
}

function removePageState() {
  delete document.visibilityState;
  delete document.hidden;
  delete navigator.sendBeacon;
}

async function setVisible(visible) {
  pageState.visible = visible;
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

async function setFocused(focused) {
  pageState.focused = focused;
  await act(async () => {
    window.dispatchEvent(new FocusEvent(focused ? 'focus' : 'blur'));
  });
}

/** One user input on the page; `kind` is keydown, pointerdown, wheel, touchstart or input (in the Comment box). */
async function userInput(kind = 'keydown') {
  await act(async () => {
    if (kind === 'keydown') fireEvent.keyDown(document.body, { key: 'Shift' });
    if (kind === 'pointerdown') fireEvent.pointerDown(document.body);
    if (kind === 'wheel') fireEvent.wheel(document.body, { deltaY: 40 });
    if (kind === 'touchstart') fireEvent.touchStart(document.body);
    if (kind === 'input') fireEvent.input(commentBox());
  });
}

/** Move the clock by whole seconds. */
async function seconds(n) {
  await act(async () => {
    await advance(n * 1000);
  });
}

// ---------------------------------------------------------------------------
// The page and its panel

let app = null;

beforeEach(() => {
  installPageState();
});

afterEach(() => {
  closeScoringForm();
  app = null;
  removePageState();
  vi.restoreAllMocks();
});

/** Open the page as the QA Lead on `record`; `queue` is { actionName: responder[] }. */
async function openReview(queue = {}, record = reviewRecord()) {
  app = await openScoringForm({ role: 'qa_lead', hash: HASH, records: [record] });
  for (const [name, list] of Object.entries(queue)) app.server.actionQueues[name] = [...list];
  await settle(40);
  return app;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The review decision panel: the data-shortcut-region element holding the h2 "Review decision", or null. */
function reviewPanel() {
  const heading = [...document.querySelectorAll('h2')].find((h) => squash(h.textContent) === squash('Review decision'));
  return heading?.closest('[data-shortcut-region]') ?? null;
}

function panel() {
  const found = reviewPanel();
  expect(found, 'the review decision panel').not.toBeNull();
  return found;
}

async function click(element) {
  expect(element).toBeTruthy();
  await app.user.click(element);
  await settle(40);
}

async function type(control, value) {
  expect(control).toBeTruthy();
  await act(async () => {
    fireEvent.change(control, { target: { value } });
  });
  await settle(10);
}

async function chooseAction(actionLabel) {
  await click(within(panel()).getByRole('radio', { name: new RegExp(`^${escapeRegExp(actionLabel)}`) }));
}

function commentBox() {
  return within(panel()).getByRole('textbox', { name: /Comment/i });
}

async function closeOpenList() {
  if (screen.queryByRole('listbox')) {
    await app.user.keyboard('{Escape}');
    await settle(10);
  }
}

/** Fill the chosen decision's required inputs: Close, not escalated, Return for rework or Assign to Operations. */
async function fillDecision(actionLabel, comment = COMMENT) {
  await chooseAction(actionLabel);
  if (actionLabel === CLOSE) await type(commentBox(), comment);
  if (actionLabel === RETURN) {
    await type(within(panel()).getByRole('textbox', { name: /Reason/i }), RETURN_REASON);
    await chooseOption(app.user, within(panel()).getByRole('combobox', { name: /Whole evaluation/i }), 'Evidence missing');
    await closeOpenList();
  }
  if (actionLabel === ASSIGN) {
    await chooseOption(app.user, within(panel()).getByRole('combobox', { name: /Assign/i }), new RegExp(`^${escapeRegExp(OPS.name)}`));
    await closeOpenList();
    await type(within(panel()).getByRole('textbox', { name: /Instructions/i }), INSTRUCTIONS);
  }
}

/** Fill the decision and activate its primary button. */
async function decide(actionLabel, comment) {
  await fillDecision(actionLabel, comment);
  await click(within(panel()).getByRole('button', { name: actionLabel }));
}

const sendsOf = (action) => app.actions(EVAL_ID, action);
const hasActiveSeconds = (request) => Object.prototype.hasOwnProperty.call(request.body ?? {}, 'activeSeconds');

/** The top bar's save-status control while it reads "Not saved", or null. */
function notSavedStatus() {
  return screen.queryAllByRole('button', { name: /Not saved/, hidden: true })[0] ?? null;
}

/** The Retry the page offers for the failed intent: the panel's own, or the save-status popover's (G60). */
async function activateRetry() {
  const own = within(panel()).queryAllByRole('button', { name: /^Retry\b/ })[0] ?? null;
  if (own) {
    fireEvent.click(own);
  } else {
    const status = notSavedStatus();
    expect(status, 'the "Not saved" save status').not.toBeNull();
    fireEvent.click(status);
    await settle(20);
    const retry = screen.queryAllByRole('button', { name: /^Retry\b/, hidden: true }).find((b) => !reviewPanel()?.contains(b));
    expect(retry, 'Retry in the save-status popover').toBeDefined();
    fireEvent.click(retry);
  }
  await settle(40);
}

// ---------------------------------------------------------------------------

describe('when the review decision panel counts a second', () => {
  // @spec UI-PAGE-ACTIVE-001, UI-PAGE-ACTIVE-002, EVAL-ACTIVE-012, EVAL-ACTIVE-013
  it('counts the active seconds while it offers a review decision and sends them as activeSeconds on Close, not escalated', async () => {
    await openReview({ closeNotEscalated: [actionOk(closedRecord({ version: 8 }))] });
    expect(reviewPanel(), 'the panel is open in review mode').not.toBeNull();

    await userInput();
    await seconds(20);
    await decide(CLOSE);

    const [sent] = sendsOf('closeNotEscalated');
    expect(sent.body).toMatchObject({ baseVersion: 7, comment: COMMENT, activeSeconds: 20 });
  });

  // @spec UI-PAGE-ACTIVE-001, EVAL-ACTIVE-012
  it('counts a second only within 60 seconds of a key, pointer, wheel, touch or text input on the page', async () => {
    await openReview({ closeNotEscalated: [actionOk(closedRecord({ version: 8 }))] });
    await chooseAction(CLOSE);

    for (const kind of ['keydown', 'pointerdown', 'wheel', 'touchstart', 'input']) {
      await userInput(kind);
      await seconds(5);
      // Hidden long enough for the input to grow old, then visible again with no new input.
      await setVisible(false);
      await seconds(120);
      await setVisible(true);
      await seconds(3);
    }

    await type(commentBox(), COMMENT);
    await click(within(panel()).getByRole('button', { name: CLOSE }));
    expect(sendsOf('closeNotEscalated')[0].body.activeSeconds).toBe(25);
  });

  // @spec EVAL-ACTIVE-012
  it('stops counting 60 seconds after the last input', async () => {
    await openReview({ closeNotEscalated: [actionOk(closedRecord({ version: 8 }))] });

    await userInput();
    await seconds(90);
    await decide(CLOSE);
    // The ticks at 1 to 59 seconds after the input count; the tick at 60 seconds does not.
    expect(sendsOf('closeNotEscalated')[0].body.activeSeconds).toBe(59);
  });

  // @spec UI-PAGE-ACTIVE-001, EVAL-ACTIVE-012
  it('counts nothing while the document is hidden or the window does not have focus', async () => {
    await openReview({ closeNotEscalated: [actionOk(closedRecord({ version: 8 }))] });

    await userInput();
    await seconds(10);
    await setVisible(false);
    await seconds(10);
    await setVisible(true);
    await seconds(5);
    await setFocused(false);
    await seconds(5);
    await setFocused(true);
    await userInput();
    await seconds(5);

    await decide(CLOSE);
    expect(sendsOf('closeNotEscalated')[0].body.activeSeconds).toBe(20);
  });
});

describe('which sends carry the seconds', () => {
  // @spec UI-PAGE-ACTIVE-002, EVAL-ACTIVE-013
  it.each([
    [CLOSE, 'closeNotEscalated', () => closedRecord({ version: 8 })],
    [RETURN, 'returnForRework', () => reworkInProgress({ version: 8 })],
    [ASSIGN, 'assignToOperations', () => withOperations({ version: 8 })],
  ])('sends the unsent whole seconds as activeSeconds on %s', async (actionLabel, action, answer) => {
    await openReview({ [action]: [actionOk(answer())] });

    await userInput();
    await seconds(12);
    await decide(actionLabel);

    const sent = sendsOf(action);
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toMatchObject({ baseVersion: 7, activeSeconds: 12 });
    expect(Number.isInteger(sent[0].body.activeSeconds)).toBe(true);
  });

  // @spec UI-PAGE-ACTIVE-002
  it(
    'sends at most 28,800 seconds on one decision',
    async () => {
      await openReview({ closeNotEscalated: [actionOk(closedRecord({ version: 8 }))] }, reviewRecord({ far: true }));

      // 490 inputs 59 seconds apart: 28,910 counted seconds.
      await act(async () => {
        fireEvent.keyDown(document.body, { key: 'Shift' });
        for (let i = 0; i < 490; i += 1) {
          await vi.advanceTimersByTimeAsync(59_000);
          fireEvent.keyDown(document.body, { key: 'Shift' });
        }
      });
      await settle(40);
      await decide(CLOSE);

      expect(sendsOf('closeNotEscalated')[0].body.activeSeconds).toBe(CAP);
    },
    180000,
  );

  // @spec UI-PAGE-ACTIVE-002
  it('never sends activeSeconds from a More actions dialog while the panel counts', async () => {
    const record = reviewRecord({ allowedActions: [...REVIEW_ACTIONS(), entry('deleteDraft')] });
    await openReview({ deleteDraft: [actionOk(deletedDraft({ version: 8 }))] }, record);
    expect(reviewPanel(), 'the panel is open beside the menu').not.toBeNull();

    await userInput();
    await seconds(30);
    await click(screen.getByRole('button', { name: 'More actions' }));
    await click(screen.getByRole('menuitem', { name: 'Delete draft' }));
    const dialog = screen.getByRole('alertdialog');
    await click(within(dialog).getByRole('button', { name: 'Delete draft' }));

    const [deleted] = sendsOf('deleteDraft');
    expect(deleted, 'the Delete draft send').toBeDefined();
    expect(hasActiveSeconds(deleted)).toBe(false);
  });
});

describe('after a send carrying activeSeconds', () => {
  // @spec UI-PAGE-ACTIVE-003, EVAL-ACTIVE-014
  it('clears the sent seconds when the 2xx returns an activeAttempt of the qa_lead_review stage', async () => {
    // Shaped to keep the panel mounted: the answer is still in review on the same attempt.
    await openReview({
      closeNotEscalated: [actionOk(reviewRecord({ version: 8 })), actionOk(closedRecord({ version: 9 }))],
    });

    await userInput();
    await seconds(10);
    await decide(CLOSE);
    expect(sendsOf('closeNotEscalated')[0].body.activeSeconds).toBe(10);

    await userInput();
    await seconds(4);
    await decide(CLOSE, OTHER_COMMENT);
    const [, second] = sendsOf('closeNotEscalated');
    expect(second.body).toMatchObject({ baseVersion: 8, activeSeconds: 4 });
  });

  // @spec UI-PAGE-ACTIVE-003, EVAL-ACTIVE-014
  it('keeps the seconds of a send that failed for the next send, adding the seconds counted since', async () => {
    const rejected = failure(422, 'VALIDATION_FAILED', 'Check the highlighted fields.', {
      fields: { comment: 'Keep the comment free of patient identifiers.' },
    });
    await openReview({ closeNotEscalated: [rejected, actionOk(closedRecord({ version: 8 }))] });

    await userInput();
    await seconds(10);
    await decide(CLOSE);
    await userInput();
    await seconds(4);
    await type(commentBox(), OTHER_COMMENT);
    await click(within(panel()).getByRole('button', { name: CLOSE }));

    const [failed, next] = sendsOf('closeNotEscalated');
    expect(failed.body.activeSeconds).toBe(10);
    expect(next.body).toMatchObject({ baseVersion: 7, comment: OTHER_COMMENT, activeSeconds: 14 });
  });

  // @spec EVAL-ACTIVE-013, EVAL-ACTIVE-014
  it('resends exactly the same activeSeconds under the same Idempotency-Key when a retryable failure is retried', async () => {
    await openReview({ closeNotEscalated: [networkError(), actionOk(closedRecord({ version: 8 }))] });

    await userInput();
    await seconds(10);
    await decide(CLOSE);
    await userInput();
    await seconds(6);
    await activateRetry();

    const [blocked, retried] = sendsOf('closeNotEscalated');
    expect(retried, 'the retried send').toBeDefined();
    expect(blocked.body.activeSeconds).toBe(10);
    expect(retried.body).toEqual(blocked.body);
    expect(idempotencyKey(retried)).toBe(idempotencyKey(blocked));
  });
});

describe('discarding the unsent seconds', () => {
  // @spec EVAL-ACTIVE-015
  it('discards them when the activeAttempt changes from one attempt to a different one', async () => {
    await openReview({ closeNotEscalated: [actionOk(closedRecord({ version: 9 }))] });

    await userInput();
    await seconds(15);
    // Another qa_lead_review attempt (n 5: a different attemptId) at the next version.
    await app.replaceRecord(reviewRecord({ version: 8, n: 5 }));
    await userInput();
    await seconds(4);
    await decide(CLOSE);

    expect(sendsOf('closeNotEscalated')[0].body).toMatchObject({ baseVersion: 8, activeSeconds: 4 });
  });

  // @spec EVAL-ACTIVE-015, EVAL-ACTIVE-012
  it('discards them, and counts nothing, while the reader has lost the review decisions', async () => {
    await openReview({ closeNotEscalated: [actionOk(closedRecord({ version: 10 }))] });

    await userInput();
    await seconds(15);
    await app.replaceRecord(reviewRecord({ version: 8, allowedActions: [] }));
    await userInput();
    await seconds(3);
    await app.replaceRecord(reviewRecord({ version: 9 }));
    await userInput();
    await seconds(4);
    await decide(CLOSE);

    expect(sendsOf('closeNotEscalated')[0].body).toMatchObject({ baseVersion: 9, activeSeconds: 4 });
  });

  // @spec EVAL-ACTIVE-015
  it('discards them when the page unloads and sends them by no beacon, separate request or browser storage', async () => {
    const sendBeacon = vi.fn(() => true);
    // jsdom has no sendBeacon; the stub is removed in afterEach.
    Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: sendBeacon });
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    await openReview({ closeNotEscalated: [actionOk(closedRecord({ version: 8 }))] });

    await userInput();
    await seconds(30);
    const before = app.fake.requests.length;
    await act(async () => {
      window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false }));
    });
    await setVisible(false);
    await seconds(2);

    expect(app.fake.requests.slice(before).filter((r) => isWrite(r) || hasActiveSeconds(r))).toEqual([]);
    expect(sendBeacon).not.toHaveBeenCalled();
    const stored = setItem.mock.calls.filter(([key, value]) => /active[-_ ]?(seconds|time)/i.test(`${key} ${value}`));
    expect(stored).toEqual([]);

    // The unloaded page's 30 seconds were discarded, not kept for the decision.
    await setVisible(true);
    await decide(CLOSE);
    expect(sendsOf('closeNotEscalated')[0].body.activeSeconds ?? 0).toBe(0);
  });
});

describe('nothing on the page shows the count', () => {
  // @spec EVAL-ACTIVE-016, UI-PAGE-ACTIVE-004
  it('shows no active-time counter or running timer on the page or the review decision panel', async () => {
    await openReview();
    await chooseAction(CLOSE);
    await type(commentBox(), COMMENT);

    await userInput();
    await seconds(10);
    const first = document.body.textContent ?? '';
    for (let i = 0; i < 3; i += 1) {
      await userInput();
      await seconds(1);
      expect(document.body.textContent).toBe(first);
    }
    expect(document.querySelectorAll('[role="timer"]')).toHaveLength(0);
    expect(first).not.toMatch(/active (time|seconds|minutes)|time (on task|spent|working)|elapsed/i);
  });

  // @spec UI-PAGE-ACTIVE-001
  it('counts with the shared module src/scoring/activeTime.js in the shared action panel', () => {
    const source = stripComments(readFileSync(path.join(repoRoot, 'src', 'evaluation', 'ActionPanel.jsx'), 'utf8'));
    expect(source).toMatch(/from\s+['"]\.\.\/scoring\/activeTime\.js['"]/);
  });
});
