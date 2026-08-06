// App-level tests for Next in My Work after a coaching or verification send
// on the evaluation page (build slice 6, sub-slice 6b, area B7): after a 2xx
// submitCoaching from the coaching panel, or a 2xx acceptCoaching or
// returnCoaching from the verification panel, the post-action notice slot
// (src/evaluation/PostActionSlot.jsx) mounts UI-WORK's
// NextInMyWork({ excludeEntityId }) (src/work/NextInMyWork.jsx) with the acted
// evaluation excluded; Save coaching draft and a send that did not return
// 2xx mount nothing; the page never navigates on its own; N pressed with
// focus inside either panel opens nothing.
//
// Staged under tests/_pending/slice6/unit/evaluation/; the 6b pre-flight
// moves it by removing the `_pending/slice6/` segment (G147), so the imports
// and vi.mock paths below are relative to tests/unit/evaluation/.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Action
// Panels: Next in My Work, the post-action notice slot; the keyboard
// paragraph: the panel root's `data-shortcut-region`; Results, Errors, and
// Conflicts: the 2xx row), the work-queues design (Next in My Work: Source,
// Prompt, Shortcut, Hosts) and docs/research/slice6/slice6-plan.json (6b B7).
// The review decisions' half is review-next-in-my-work.test.jsx (5c), whose
// harness this file follows.
//
// Partial in slice 6 (G148): UI-PAGE-NEXT-002 also names More actions
// dialogs, bulk actions and the pipeline side panel (6c and later); this
// file covers Save coaching draft and the non-2xx coaching and verification
// sends.
//
// The App is the black box (tests/unit/helpers/scoring-fixtures.js
// openScoringForm): the Operational Personnel user on EV-1034 in `coach`
// mode (assigned_ops, nothing saved, version 7), or the QA Lead on EV-1034
// in `verify` mode (coaching_delivered, version 7). Each send answers with
// the record it leaves. POST /api/work-items/queries/myWork is re-scripted
// after the boot (the boot's own read answered an empty list), so a prompt
// answered from the cache would show the empty state.
//
// DOM contract (with PostActionSlot.test.jsx and the 6a panel tests): the
// slot is `[data-slot="post-action-slot"]` inside main; the prompt reads
// "Next in My Work: {verb label} {title}" with the button "Open {title}";
// the coaching panel is the `data-shortcut-region` element holding the h2
// "Coaching for {Care Navigator}" with the Textareas "Coaching notes" and
// "Corrective action" and the DateInput "Coaching delivered on"; the
// verification panel is the one holding the h2 "Verify coaching" with the
// radios "Accept and close" and "Return to Operations" and the Textarea
// "Reason"; each primary button is named by its action label.
//
// Times: fake timers at START_ISO (Thursday 2026-10-08 12:00 EDT). Vitest
// project 'ui' (jsdom). Test data only: every name, MRN and ID is fictional.

import { act, fireEvent, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { routeFor } from '../../../src/shell/routes.js';
import { ACTION_LABELS } from '../../../src/ui/labels.js';
import { deferred, reply, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import {
  coachEntries,
  coachingAssigned,
  coachingDelivered,
  coachingRevision,
  COACHING_TEXT,
  draftResponse,
  submittedResponse,
  verifyEntries,
} from '../../helpers/ui/coaching-projections.js';
import { closedRecord, mainRegion, MY_WORK_PATH, PEOPLE, squash } from '../../helpers/ui/evaluation-projections.js';
import { DIRECTORY_USERS, MINUTE, myWorkBody, openAttempt, poolAttemptOwner, userAttemptOwner, workItem } from '../../helpers/ui/work-item-fixtures.js';
import { closeScoringForm, EVAL_ID, openScoringForm, settle } from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

// Every fake API of this file also answers the program SLA configuration read the panels' effect summaries make (G121).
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
const SUBMIT = ACTION_LABELS.submitCoaching;
const SAVE = ACTION_LABELS.saveCoachingDraft;
const ACCEPT = ACTION_LABELS.acceptCoaching;
const RETURN = ACTION_LABELS.returnCoaching;
const DELIVERED = '2026-10-07';
const RETURN_REASON = 'The corrective action needs a date for the follow-up check.';
const NEXT_ID = 'EV-1043';
const LOADING_TEXT = 'Finding your next item';
const EMPTY_TEXT = 'Nothing else needs you right now.';

// ---------------------------------------------------------------------------
// Records, work items and responses

/** `assigned_ops` read by the assigned Operational Personnel user: `coach` mode. */
const coachRecord = (overrides = {}) => coachingAssigned({ version: 7, allowedActions: coachEntries(), ...overrides });
/** `coaching_delivered` read by the QA Lead: `verify` mode. */
const verifyRecord = (overrides = {}) => coachingDelivered({ version: 7, allowedActions: verifyEntries(), ...overrides });

const OPS_OWNER = (n) => userAttemptOwner(DIRECTORY_USERS.opsPersonnel, n);

/** The acted record, still listed overdue: first in My Work if it were not excluded. */
function hostItem(verb, stageType, owner) {
  return workItem(verb, {
    id: EVAL_ID,
    sla: openAttempt({
      n: 3,
      stageType,
      startedAtIso: '2026-10-06T13:00:00.000Z',
      dueSoonAtIso: '2026-10-07T13:00:00.000Z',
      deadlineIso: '2026-10-07T14:00:00.000Z',
      followUpAtIso: '2026-10-09T14:00:00.000Z',
      currentOwner: owner(3),
    }),
  });
}

/** Another item of the same reader, on track: the suggestion. */
function nextItem(verb, stageType, owner) {
  return workItem(verb, {
    id: NEXT_ID,
    sla: openAttempt({
      n: 4,
      stageType,
      dueSoonAtIso: '2026-10-08T19:00:00.000Z',
      deadlineIso: '2026-10-08T21:00:00.000Z',
      followUpAtIso: '2026-10-09T21:00:00.000Z',
      currentOwner: owner(4),
    }),
  });
}

const COACH_HOST = hostItem('coach', 'ops_coaching', OPS_OWNER);
const COACH_NEXT = nextItem('coach', 'ops_coaching', OPS_OWNER);
const VERIFY_HOST = hostItem('verify_coaching', 'qa_lead_verification', (n) => poolAttemptOwner('qa_lead', n));
const VERIFY_NEXT = nextItem('verify_coaching', 'qa_lead_verification', (n) => poolAttemptOwner('qa_lead', n));

function actionOk(record) {
  return reply(200, { data: record, effects: { created: [], changed: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 43, auditEventIds: [], idempotentReplay: false } });
}

function failure(status, code, message, { fields = {} } = {}) {
  return reply(status, { error: { code, message, fields, details: { requestId: `req-${code.toLowerCase().replace(/_/g, '-')}` } } });
}

const submittedAnswer = () => coachingDelivered({ version: 8, coachingResponse: submittedResponse(1), allowedActions: [] });
const acceptedAnswer = () => closedRecord({ kind: 'coaching_accepted', version: 8, coachingResponse: submittedResponse(1), allowedActions: [] });
const returnedAnswer = () => coachingRevision({ version: 8, returnReason: RETURN_REASON, allowedActions: [] });

/**
 * The three sends that mount the prompt: [label, action, role, page record, 2xx answer, host item, next item, prompt text].
 */
const SENDS = [
  [SUBMIT, 'submitCoaching', 'ops_personnel', coachRecord, submittedAnswer, COACH_HOST, COACH_NEXT, `Next in My Work: Coach ${NEXT_ID}`],
  [ACCEPT, 'acceptCoaching', 'qa_lead', verifyRecord, acceptedAnswer, VERIFY_HOST, VERIFY_NEXT, `Next in My Work: Verify coaching ${NEXT_ID}`],
  [RETURN, 'returnCoaching', 'qa_lead', verifyRecord, returnedAnswer, VERIFY_HOST, VERIFY_NEXT, `Next in My Work: Verify coaching ${NEXT_ID}`],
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

/** The suggested record, so "Open {title}" has a page to load. */
function nextRecordFor(role) {
  return role === 'ops_personnel' ? coachRecord({ id: NEXT_ID, version: 3 }) : verifyRecord({ id: NEXT_ID, version: 3 });
}

/** Open EV-1034 as `role` on `record`, with `queue` ({ actionName: responder[] }) and myWork answering `items`. */
async function openFor(role, record, queue = {}, { items = [], myWorkMode = 'reply' } = {}) {
  expect(role !== 'ops_personnel' || record.assignedOpsUserId === PEOPLE.ops_personnel.id, 'the signed-in user is the assigned one').toBe(true);
  app = await openScoringForm({ role, hash: HASH, records: [record, nextRecordFor(role)] });
  for (const [name, list] of Object.entries(queue)) app.server.actionQueues[name] = [...list];
  const myWork = scriptMyWork(items, myWorkMode);
  await settle(40);
  return myWork;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function regionWithHeading(test) {
  const heading = [...document.querySelectorAll('h2')].find((h) => test(squash(h.textContent)));
  return heading?.closest('[data-shortcut-region]') ?? null;
}

const coachingPanel = () => regionWithHeading((t) => t.startsWith(squash('Coaching for ')));
const verificationPanel = () => regionWithHeading((t) => t === squash('Verify coaching'));

function panelFor(role) {
  const found = role === 'ops_personnel' ? coachingPanel() : verificationPanel();
  expect(found, role === 'ops_personnel' ? 'the coaching panel' : 'the verification panel').not.toBeNull();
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

/** Fill the three fields Submit coaching requires. */
async function fillCoaching() {
  const panel = panelFor('ops_personnel');
  await type(within(panel).getByRole('textbox', { name: /^Coaching notes/i }), COACHING_TEXT.notes);
  await type(within(panel).getByRole('textbox', { name: /^Corrective action/i }), COACHING_TEXT.correctiveAction);
  await type(within(panel).getByLabelText(/^Coaching delivered on/i), DELIVERED);
}

/** Fill what `label` needs on its panel and activate its primary button. */
async function send(label) {
  if (label === SUBMIT || label === SAVE) {
    await fillCoaching();
    await click(within(panelFor('ops_personnel')).getByRole('button', { name: label }));
    return;
  }
  const panel = () => panelFor('qa_lead');
  await click(within(panel()).getByRole('radio', { name: new RegExp(`^${escapeRegExp(label)}`) }));
  if (label === RETURN) await type(within(panel()).getByRole('textbox', { name: /^Reason/i }), RETURN_REASON);
  await click(within(panel()).getByRole('button', { name: label }));
}

const slot = () => mainRegion()?.querySelector(SLOT) ?? null;
const slotText = () => squash(slot()?.textContent ?? '');
const shows = (text) => slotText().includes(squash(text));
const mainText = () => squash(mainRegion()?.textContent ?? '');

function slotControl(name) {
  const root = slot();
  if (!root) return null;
  return within(root).queryByRole('button', { name }) ?? within(root).queryByRole('link', { name });
}

/** myWork reads sent after `request`. */
function myWorkReadsAfter(request) {
  const index = app.fake.requests.indexOf(request);
  return app.fake.requests.filter((r, i) => i > index && r.method === 'POST' && r.path === MY_WORK_PATH);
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

function expectNoPrompt() {
  expect(slotText()).toBe('');
  expect(mainText()).not.toContain(squash('Next in My Work:'));
  expect(mainText()).not.toContain(squash(LOADING_TEXT));
}

// ---------------------------------------------------------------------------

describe('Next in My Work after a coaching or verification send', () => {
  // @spec UI-PAGE-NEXT-001
  it.each(SENDS)('mounts NextInMyWork in the post-action slot after a 2xx %s, with the acted evaluation excluded', async (label, action, role, record, answer, host, next, promptText) => {
    const myWork = await openFor(role, record(), { [action]: [actionOk(answer())] }, { items: [host, next], myWorkMode: 'hold' });
    expect(slot(), 'the slot is empty before the send').toBeNull();

    await send(label);
    const sent = app.actions(EVAL_ID, action);
    expect(sent).toHaveLength(1);
    expect(myWorkReadsAfter(sent[0]).length, 'a fresh myWork read after the send').toBeGreaterThanOrEqual(1);
    expect(slot()).not.toBeNull();
    expect(shows(LOADING_TEXT)).toBe(true);

    await myWork.release();
    expect(shows(promptText)).toBe(true);
    expect(slotText()).not.toContain(EVAL_ID);
    expect(slotControl(`Open ${NEXT_ID}`)).not.toBeNull();
  });

  // @spec UI-PAGE-NEXT-001
  it.each(SENDS)('shows the empty state after a 2xx %s when the acted evaluation is the only item left', async (label, action, role, record, answer, host) => {
    await openFor(role, record(), { [action]: [actionOk(answer())] }, { items: [host] });
    await send(label);
    expect(shows(EMPTY_TEXT)).toBe(true);
    expect(shows('Next in My Work:')).toBe(false);
  });
});

describe('sends that mount no prompt', () => {
  // @spec UI-PAGE-NEXT-002
  it('mounts nothing after a 2xx Save coaching draft, and reads no next item for it', async () => {
    const saved = coachingAssigned({
      version: 8,
      coachingResponse: draftResponse(1, { notes: COACHING_TEXT.notes, correctiveAction: COACHING_TEXT.correctiveAction, coachingDeliveredDate: DELIVERED }, { savedAtIso: '2026-10-08T16:00:00.000Z' }),
      allowedActions: coachEntries(),
    });
    await openFor('ops_personnel', coachRecord(), { saveCoachingDraft: [actionOk(saved)] }, { items: [COACH_HOST, COACH_NEXT] });
    await send(SAVE);
    const sent = app.actions(EVAL_ID, 'saveCoachingDraft');
    expect(sent).toHaveLength(1);
    expect(app.actions(EVAL_ID, 'submitCoaching')).toHaveLength(0);
    // The coaching panel stays for the next edit; no prompt replaces it.
    expect(coachingPanel()).not.toBeNull();
    expectNoPrompt();
    expect(myWorkReadsAfter(sent[0]), 'no Next in My Work read after a draft save').toHaveLength(0);

    await wait(MINUTE);
    expectNoPrompt();
  });

  // @spec UI-PAGE-NEXT-002, UI-PAGE-NEXT-001
  it.each(SENDS)('mounts nothing after a %s that did not return 2xx', async (label, action, role, record, answer, host, next) => {
    const field = action === 'submitCoaching' ? 'notes' : action === 'returnCoaching' ? 'reason' : 'comment';
    const rejected = failure(422, 'VALIDATION_FAILED', 'Check the highlighted fields.', { fields: { [field]: 'Keep this free of patient identifiers.' } });
    await openFor(role, record(), { [action]: [rejected] }, { items: [host, next] });
    await send(label);
    expect(app.actions(EVAL_ID, action)).toHaveLength(1);
    expectNoPrompt();
  });
});

describe('staying on the acted record', () => {
  // @spec UI-PAGE-NEXT-008, UI-WORK-NEXT-008
  it.each(SENDS)('keeps the page on the record after a 2xx %s until the user opens the next item', async (label, action, role, record, answer, host, next, promptText) => {
    await openFor(role, record(), { [action]: [actionOk(answer())] }, { items: [host, next] });
    await send(label);
    expect(shows(promptText)).toBe(true);
    expect(window.location.hash).toBe(HASH);

    await wait(5 * MINUTE);
    expect(window.location.hash).toBe(HASH);
    expect(app.fake.requestsTo('GET', `/api/evaluations/${NEXT_ID}`)).toHaveLength(0);
  });

  // @spec UI-PAGE-NEXT-008
  it.each(SENDS)('after a 2xx %s, leaves for the next item only when the user activates "Open {title}"', async (label, action, role, record, answer, host, next) => {
    await openFor(role, record(), { [action]: [actionOk(answer())] }, { items: [host, next] });
    await send(label);
    await act(async () => {
      fireEvent.click(slotControl(`Open ${NEXT_ID}`));
    });
    await settle(40);
    expect(window.location.hash).toBe(routeFor(next.entity));
    expect(app.fake.requestsTo('GET', `/api/evaluations/${NEXT_ID}`).length).toBeGreaterThanOrEqual(1);
  });
});

describe('the N shortcut beside the coaching and verification panels', () => {
  // Answers shaped to keep each panel mounted after the 2xx: the record is still at the same stage with its actions offered.
  const KEPT = [
    ['coaching panel', SUBMIT, 'submitCoaching', 'ops_personnel', coachRecord, () => coachRecord({ version: 8 }), COACH_HOST, COACH_NEXT, `Next in My Work: Coach ${NEXT_ID}`, SAVE],
    ['verification panel', RETURN, 'returnCoaching', 'qa_lead', verifyRecord, () => verifyRecord({ version: 8 }), VERIFY_HOST, VERIFY_NEXT, `Next in My Work: Verify coaching ${NEXT_ID}`, ACCEPT],
  ];

  // @spec UI-PAGE-NEXT-010
  it.each(KEPT)('opens nothing when N is pressed with focus inside the %s while the prompt shows', async (_name, label, action, role, record, answer, host, next, promptText, focusLabel) => {
    await openFor(role, record(), { [action]: [actionOk(answer())] }, { items: [host, next] });
    await send(label);
    expect(shows(promptText), 'the prompt shows').toBe(true);

    const panel = panelFor(role);
    const target =
      role === 'ops_personnel'
        ? within(panel).getByRole('button', { name: focusLabel })
        : within(panel).getByRole('radio', { name: new RegExp(`^${escapeRegExp(focusLabel)}`) });
    target.focus();
    expect(panel.contains(document.activeElement)).toBe(true);
    await pressN(document.activeElement);

    expect(window.location.hash).toBe(HASH);
    expect(app.fake.requestsTo('GET', `/api/evaluations/${NEXT_ID}`)).toHaveLength(0);
    expect(shows(promptText)).toBe(true);
  });

  // @spec UI-PAGE-NEXT-010
  it.each(SENDS)('opens the suggested item when N is pressed with focus in the slot after a 2xx %s', async (label, action, role, record, answer, host, next) => {
    await openFor(role, record(), { [action]: [actionOk(answer())] }, { items: [host, next] });
    await send(label);
    expect(slot().contains(document.activeElement)).toBe(true);
    await pressN(document.activeElement);
    expect(window.location.hash).toBe(routeFor(next.entity));
  });
});

describe('the prompt in the accessibility tree and its Verify coaching item', () => {
  /** Leaf elements holding `text` that a screen reader reaches: outside every aria-hidden subtree. */
  function exposedCopies(text) {
    return [...slot().querySelectorAll('*')].filter((el) => el.children.length === 0 && squash(el.textContent).includes(squash(text)) && !el.closest('[aria-hidden="true"]'));
  }

  // Slice-5 walkthrough W14: the visible copy and the polite region both carried the text, so browse mode read it twice.
  // @spec UI-WORK-NEXT-015, UI-WORK-NEXT-017
  it.each(SENDS)('exposes the result text once, in the polite region, after a 2xx %s', async (label, action, role, record, answer, host, next, promptText) => {
    await openFor(role, record(), { [action]: [actionOk(answer())] }, { items: [host, next] });
    await send(label);
    expect(shows(promptText), 'the prompt is visible').toBe(true);
    const copies = exposedCopies(promptText);
    expect(copies).toHaveLength(1);
    expect(copies[0].closest('[aria-live="polite"]')).not.toBeNull();
  });

  // Slice-5 walkthrough W13: the Verify coaching item opens a page that hosts the verification panel.
  // @spec UI-PAGE-NEXT-001, UI-PAGE-MODE-012
  it('opens the suggested Verify coaching item on its verification panel', async () => {
    await openFor('qa_lead', verifyRecord(), { acceptCoaching: [actionOk(acceptedAnswer())] }, { items: [VERIFY_HOST, VERIFY_NEXT] });
    await send(ACCEPT);
    await act(async () => {
      fireEvent.click(slotControl(`Open ${NEXT_ID}`));
    });
    await settle(40);
    expect(window.location.hash).toBe(routeFor(VERIFY_NEXT.entity));
    expect(within(mainRegion()).getByRole('heading', { level: 1 }).textContent).toContain(NEXT_ID);
    expect(verificationPanel(), 'the verification panel of the next item').not.toBeNull();
  });
});
