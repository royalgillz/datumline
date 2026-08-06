// App-level tests for Next in My Work after a review decision on the
// evaluation page (build slice 5, sub-slice 5c, area A5): after a 2xx
// closeNotEscalated, returnForRework or assignToOperations sent from the
// review decision panel, the post-action notice slot
// (src/evaluation/PostActionSlot.jsx) mounts UI-WORK's
// NextInMyWork({ excludeEntityId }) with the decided evaluation excluded; the
// page never navigates on its own; N pressed with focus inside the review
// decision panel opens nothing.
//
// Staged under tests/_pending/unit/evaluation/; the 5c pre-flight moves it
// unchanged to tests/unit/evaluation/, so the imports and vi.mock paths below
// are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Action
// Panels: Next in My Work, the post-action notice slot; the keyboard
// paragraph: the panel root's `data-shortcut-region`; Results, Errors, and
// Conflicts: the 2xx row), the work-queues design (Next in My Work: Source,
// Prompt, Shortcut, Hosts) and docs/research/slice5/slice5-plan.json (5c A5).
// The slot's own states, focus, Dismiss and lifetime are the slice-4
// tests/unit/evaluation/PostActionSlot.test.jsx; this file covers the review
// decisions as its new trigger.
//
// Partial in slice 5: UI-PAGE-NEXT-001 covers the three review decisions
// (submitCoaching, acceptCoaching and returnCoaching ship in slice 6).
//
// The App is the black box (tests/unit/helpers/scoring-fixtures.js
// openScoringForm signed in as the QA Lead on EV-1034, a submitted
// High-severity evaluation awaiting review, version 7). Each decision answers
// 2xx with the record it leaves (closed, returned with rework in progress,
// with Operations), so the page switches from `review` to `read` mode.
// POST /api/work-items/queries/myWork is re-scripted after the boot (the
// boot's own read answered an empty list), so a prompt answered from the
// cache would show the empty state.
//
// DOM contract (with PostActionSlot.test.jsx and the 5b review panel tests):
// the slot is `[data-slot="post-action-slot"]` inside main; the prompt reads
// "Next in My Work: {verb label} {title}" with the button "Open {title}"; the
// review panel is the `data-shortcut-region` element holding the h2 "Review
// decision"; action cards are radios named from ACTION_LABELS; the primary
// button is named by the chosen action's label.
//
// Times: fake timers at START_ISO (Thursday 2026-10-08 12:00 EDT). Vitest
// project 'ui' (jsdom). Test data only: every name, MRN and ID is fictional.

import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { routeFor } from '../../../src/shell/routes.js';
import { ACTION_LABELS } from '../../../src/ui/labels.js';
import { deferred, reply, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import {
  activeAttemptOf,
  closedRecord,
  mainRegion,
  MY_WORK_PATH,
  PEOPLE,
  reworkInProgress,
  squash,
  storedAttempt,
  submittedForReview,
  withOperations,
} from '../../helpers/ui/evaluation-projections.js';
import { MINUTE, myWorkBody, openAttempt, poolAttemptOwner, workItem } from '../../helpers/ui/work-item-fixtures.js';
import { chooseOption, closeScoringForm, EVAL_ID, openScoringForm, settle } from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

// Every fake API of this file also answers the program SLA configuration read the review panel's effect summary makes (G121).
vi.mock('../../helpers/server/boot-fake-api.js', async (importOriginal) => {
  const actual = await importOriginal();
  const { PROGRAM_SLA_CONFIG: config } = await import('../../helpers/server/sla-close-fixtures.js');
  return {
    ...actual,
    createFakeApi(...args) {
      const fake = actual.createFakeApi(...args);
      fake.on('GET', '/api/program-sla-configs', () =>
        actual.reply(200, { data: [{ ...config, programCode: 'HAVEN' }], meta: { storeEpoch: actual.STORE_EPOCH, storeRev: 42, nextCursor: null } }),
      );
      return fake;
    },
  };
});

const HASH = `#/evaluations/${EVAL_ID}`;
const SLOT = '[data-slot="post-action-slot"]';
const CLOSE = ACTION_LABELS.closeNotEscalated;
const RETURN = ACTION_LABELS.returnForRework;
const ASSIGN = ACTION_LABELS.assignToOperations;
const COMMENT = 'Scores match the call; the gaps are minor and need no coaching.';
const INSTRUCTIONS = 'Coach on asking about missed appointments before closing the call.';
const RETURN_REASON = 'The L2 rating needs the evidence timestamp from the call.';
const OPS = PEOPLE.ops_personnel;
const NEXT_ID = 'EV-1043';
const LOADING_TEXT = 'Finding your next item';
const EMPTY_TEXT = 'Nothing else needs you right now.';
const NEXT_TEXT = `Next in My Work: Review ${NEXT_ID}`;

const BLANK_REQUIRES = Object.freeze({
  reason: false,
  comment: false,
  instructions: false,
  breach: false,
  duplicateAcknowledgement: false,
  nextStageOwner: false,
  returnReasonCodes: false,
});

function entry(action, requires = {}, minLength = null) {
  return { action, requires: { ...BLANK_REQUIRES, ...requires }, minLength };
}

const REVIEW_ACTIONS = () => [
  entry('closeNotEscalated', { comment: true }, 10),
  entry('returnForRework', { reason: true, returnReasonCodes: true }),
  entry('assignToOperations', { instructions: true }),
];

// ---------------------------------------------------------------------------
// Records, work items and responses

/** A submitted evaluation awaiting the QA Lead's review, High severity, the review attempt on time. */
function reviewRecord({ id = EVAL_ID, version = 7, allowedActions = REVIEW_ACTIONS() } = {}) {
  const review = { ...storedAttempt({ n: 2, stageType: 'qa_lead_review', owner: null }), effectiveSeveritySnapshot: 'high' };
  const base = submittedForReview();
  return submittedForReview({
    id,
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

/** The decided record, still listed as an overdue review: first in My Work if it were not excluded. */
const HOST_ITEM = workItem('review', {
  id: EVAL_ID,
  sla: openAttempt({
    n: 2,
    stageType: 'qa_lead_review',
    startedAtIso: '2026-10-06T13:00:00.000Z',
    dueSoonAtIso: '2026-10-07T13:00:00.000Z',
    deadlineIso: '2026-10-07T14:00:00.000Z',
    followUpAtIso: '2026-10-09T14:00:00.000Z',
    currentOwner: poolAttemptOwner('qa_lead', 2),
  }),
});
/** Another review in the QA Lead pool, on track: the suggestion. */
const NEXT_ITEM = workItem('review', {
  id: NEXT_ID,
  sla: openAttempt({
    n: 3,
    stageType: 'qa_lead_review',
    dueSoonAtIso: '2026-10-08T19:00:00.000Z',
    deadlineIso: '2026-10-08T21:00:00.000Z',
    followUpAtIso: '2026-10-09T21:00:00.000Z',
    currentOwner: poolAttemptOwner('qa_lead', 3),
  }),
});

function actionOk(record) {
  return reply(200, { data: record, effects: { created: [], changed: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 43, auditEventIds: [], idempotentReplay: false } });
}

function failure(status, code, message, { fields = {} } = {}) {
  return reply(status, { error: { code, message, fields, details: { requestId: `req-${code.toLowerCase().replace(/_/g, '-')}` } } });
}

/** The three review decisions with the action key and the record each 2xx leaves. */
const DECISIONS = [
  [CLOSE, 'closeNotEscalated', () => closedRecord({ version: 8 })],
  [RETURN, 'returnForRework', () => reworkInProgress({ version: 8 })],
  [ASSIGN, 'assignToOperations', () => withOperations({ version: 8 })],
];

// ---------------------------------------------------------------------------
// Harness

let app = null;

afterEach(() => {
  closeScoringForm();
  app = null;
});

/** A myWork route whose answer the test controls: 'reply' (items) or 'hold' (one shared deferred). */
function scriptMyWork(items, mode = 'reply') {
  const control = { items, mode, gate: null };
  app.fake.on('POST', MY_WORK_PATH, () => {
    if (control.mode === 'hold') {
      control.gate ??= deferred();
      return control.gate;
    }
    return reply(200, myWorkBody(control.items));
  });
  control.release = async () => {
    control.mode = 'reply';
    const gate = control.gate;
    control.gate = null;
    await act(async () => {
      gate?.release(reply(200, myWorkBody(control.items)));
    });
    await settle(40);
  };
  return control;
}

/** Open EV-1034 as the QA Lead with `queue` ({ actionName: responder[] }) and myWork answering `items`. */
async function openReview(queue = {}, { items = [HOST_ITEM, NEXT_ITEM], myWorkMode = 'reply', record = reviewRecord() } = {}) {
  app = await openScoringForm({ role: 'qa_lead', hash: HASH, records: [record, reviewRecord({ id: NEXT_ID, version: 3 })] });
  for (const [name, list] of Object.entries(queue)) app.server.actionQueues[name] = [...list];
  const myWork = scriptMyWork(items, myWorkMode);
  await settle(40);
  return myWork;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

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

async function closeOpenList() {
  if (screen.queryByRole('listbox')) {
    await app.user.keyboard('{Escape}');
    await settle(10);
  }
}

/** Choose the decision, fill its required inputs and activate its primary button. */
async function decide(actionLabel) {
  await click(within(panel()).getByRole('radio', { name: new RegExp(`^${escapeRegExp(actionLabel)}`) }));
  if (actionLabel === CLOSE) await type(within(panel()).getByRole('textbox', { name: /Comment/i }), COMMENT);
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
  await click(within(panel()).getByRole('button', { name: actionLabel }));
}

const slot = () => mainRegion()?.querySelector(SLOT) ?? null;
const slotText = () => squash(slot()?.textContent ?? '');
const shows = (text) => slotText().includes(squash(text));

function slotControl(name) {
  const root = slot();
  if (!root) return null;
  return within(root).queryByRole('button', { name }) ?? within(root).queryByRole('link', { name });
}

async function wait(ms) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await settle(20);
}

async function pressN(target) {
  await act(async () => {
    fireEvent.keyDown(target, { key: 'n', code: 'KeyN' });
  });
  await settle(40);
}

// ---------------------------------------------------------------------------

describe('Next in My Work after a review decision', () => {
  // @spec UI-PAGE-NEXT-001
  it.each(DECISIONS)('mounts NextInMyWork in the post-action slot after a 2xx %s, with the decided evaluation excluded', async (actionLabel, action, answer) => {
    const myWork = await openReview({ [action]: [actionOk(answer())] }, { myWorkMode: 'hold' });
    expect(slot(), 'the slot is empty before the decision').toBeNull();

    await decide(actionLabel);
    const sent = app.actions(EVAL_ID, action);
    expect(sent).toHaveLength(1);
    const sentIndex = app.fake.requests.indexOf(sent[0]);
    const reads = app.fake.requests.filter((r, i) => i > sentIndex && r.method === 'POST' && r.path === MY_WORK_PATH);
    expect(reads.length, 'a fresh myWork read after the decision').toBeGreaterThanOrEqual(1);
    expect(slot()).not.toBeNull();
    expect(shows(LOADING_TEXT)).toBe(true);

    await myWork.release();
    expect(shows(NEXT_TEXT)).toBe(true);
    expect(slotText()).not.toContain(EVAL_ID);
    expect(slotControl(`Open ${NEXT_ID}`)).not.toBeNull();
  });

  // @spec UI-PAGE-NEXT-001
  it('shows the empty state when the decided evaluation is the only item left', async () => {
    await openReview({ closeNotEscalated: [actionOk(closedRecord({ version: 8 }))] }, { items: [HOST_ITEM] });
    await decide(CLOSE);
    expect(shows(EMPTY_TEXT)).toBe(true);
    expect(shows('Next in My Work:')).toBe(false);
  });

  // @spec UI-PAGE-NEXT-001
  it('mounts nothing after a decision that did not return 2xx', async () => {
    const rejected = failure(422, 'VALIDATION_FAILED', 'Check the highlighted fields.', {
      fields: { comment: 'Keep the comment free of patient identifiers.' },
    });
    await openReview({ closeNotEscalated: [rejected] });
    await decide(CLOSE);
    expect(app.actions(EVAL_ID, 'closeNotEscalated')).toHaveLength(1);
    expect(slotText()).toBe('');
    expect(squash(mainRegion().textContent)).not.toContain(squash('Next in My Work:'));
    expect(squash(mainRegion().textContent)).not.toContain(squash(LOADING_TEXT));
  });
});

describe('staying on the decided record', () => {
  // @spec UI-PAGE-NEXT-008
  it.each(DECISIONS)('keeps the page on the record after a 2xx %s until the user opens the next item', async (actionLabel, action, answer) => {
    await openReview({ [action]: [actionOk(answer())] });
    await decide(actionLabel);
    expect(shows(NEXT_TEXT)).toBe(true);
    expect(window.location.hash).toBe(HASH);

    await wait(5 * MINUTE);
    expect(window.location.hash).toBe(HASH);
    expect(app.fake.requestsTo('GET', `/api/evaluations/${NEXT_ID}`)).toHaveLength(0);
  });

  // @spec UI-PAGE-NEXT-008
  it('leaves for the next item only when the user activates "Open {title}"', async () => {
    await openReview({ closeNotEscalated: [actionOk(closedRecord({ version: 8 }))] });
    await decide(CLOSE);
    await act(async () => {
      fireEvent.click(slotControl(`Open ${NEXT_ID}`));
    });
    await settle(40);
    expect(window.location.hash).toBe(routeFor(NEXT_ITEM.entity));
    expect(app.fake.requestsTo('GET', `/api/evaluations/${NEXT_ID}`).length).toBeGreaterThanOrEqual(1);
  });
});

describe('the N shortcut beside the review decision panel', () => {
  // @spec UI-PAGE-NEXT-010
  it('opens nothing when N is pressed with focus inside the review decision panel while the prompt shows', async () => {
    // Shaped to keep the panel mounted after the 2xx: the answer is still in review with the decisions offered.
    await openReview({ closeNotEscalated: [actionOk(reviewRecord({ version: 8 }))] });
    await decide(CLOSE);
    expect(shows(NEXT_TEXT), 'the prompt shows').toBe(true);

    const card = within(panel()).getByRole('radio', { name: new RegExp(`^${escapeRegExp(ASSIGN)}`) });
    card.focus();
    expect(panel().contains(document.activeElement)).toBe(true);
    await pressN(document.activeElement);

    expect(window.location.hash).toBe(HASH);
    expect(app.fake.requestsTo('GET', `/api/evaluations/${NEXT_ID}`)).toHaveLength(0);
    expect(shows(NEXT_TEXT)).toBe(true);
  });

  // @spec UI-PAGE-NEXT-010
  it('opens the suggested item when N is pressed with focus in the slot after a decision', async () => {
    await openReview({ closeNotEscalated: [actionOk(closedRecord({ version: 8 }))] });
    await decide(CLOSE);
    expect(slot().contains(document.activeElement)).toBe(true);
    await pressN(document.activeElement);
    expect(window.location.hash).toBe(routeFor(NEXT_ITEM.entity));
  });
});
