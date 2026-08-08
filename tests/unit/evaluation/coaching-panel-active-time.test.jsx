// App-level tests for the active-time counter of the coaching and
// verification panels (build slice 6, sub-slice 6b, area B6): the shared
// evaluation action panel (src/evaluation/ActionPanel.jsx hosting
// src/evaluation/panels/CoachingPanel.jsx in `coach` mode and
// src/evaluation/panels/VerificationPanel.jsx in `verify` mode, G139) counts
// the reader's active seconds with UI-SCORE's src/scoring/activeTime.js,
// reused unchanged through the ActionPanel hook 5c A5 added, while the panel
// offers an ops_coaching or qa_lead_verification action from
// `allowedActions`; sends the unsent whole seconds (at most 28,800) as
// `activeSeconds` on saveCoachingDraft, submitCoaching, returnCoaching and
// acceptCoaching, the same value on a retry under the same key; clears them
// after saveCoachingDraft (the returned `activeAttempt` is still the
// ops_coaching attempt) and after the three completing actions, keeps them on
// a refused send; discards them on unload, an attemptId change or the loss of
// the stage actions; and never shows a counter or timer.
//
// Staged under tests/_pending/slice6/unit/evaluation/; the 6b pre-flight
// moves it by removing the `_pending/slice6/` segment (G147), so the imports
// and vi.mock paths below are relative to tests/unit/evaluation/.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Action
// Panels, Active-time counter; Decisions: Active time on action panels), the
// evaluation-workflow design (Active-Time Measurement: the counting rule, the
// optional `activeSeconds` input on the coaching and verification actions,
// the clear-or-keep rule; "the coaching form" is the coaching panel, G145),
// the scoring-form design (Active-Time Counter) and
// docs/research/slice6/slice6-plan.json (6b B6) with decisions G134 (one
// coaching form, Submit coaching primary, Save coaching draft secondary) and
// G135 (after a 2xx the panel re-initializes from the returned record) in
// docs/research/slice6/decisions-6.md.
//
// Partial in slice 6 (G148): UI-PAGE-ACTIVE-001 to 003 and EVAL-ACTIVE-012
// to 015 also name the review decision panel (slice 5,
// review-panel-active-time.test.jsx) and the scoring form
// (ScoringForm-activeTime.test.jsx); this file is the coaching and
// verification half. The "otherwise keep on 2xx" branch of EVAL-ACTIVE-014
// (a 2xx that neither completes the stage nor returns an attempt of it) has
// no coaching or verification action that reaches it on a real server; the
// module test (tests/unit/scoring/activeTime.test.js) covers that branch, and
// one shaped Save coaching draft 2xx below checks that the panel never
// reports a draft save as a completed stage. The clear after
// a completing action is observed on a 2xx shaped to keep the panel mounted
// on the same attempt, as the review half does: a real completing 2xx also
// removes the stage actions, which discards the seconds anyway.
//
// The App is the black box (tests/unit/helpers/scoring-fixtures.js
// openScoringForm, signed in as the Operational Personnel user for coach mode
// and the QA Lead for verify mode): fake timers at START_ISO (Thursday
// 2026-10-08 12:00 EDT), record reads from `server.records`, record actions
// from `server.actionQueues`, every request recorded. The panel's
// once-a-second tick runs on those fake timers and the clock moves only in
// whole seconds through `seconds(n)`, so the counts are exact.
//
// Page state the tests drive (as in review-panel-active-time.test.jsx):
// `document.visibilityState` and `document.hidden` (stubbed getters plus a
// `visibilitychange` event), `document.hasFocus()` (stubbed, plus `focus` and
// `blur` on window), input as keydown, pointerdown, wheel, touchstart and
// input events, and page unload as `beforeunload` plus `pagehide` on window.
//
// DOM contract (with the 6a and 6b B1 tests):
//   - the coaching panel is the data-shortcut-region element holding the h2
//     "Coaching for {Care Navigator}", with no action cards, the primary
//     button "Submit coaching", the secondary button "Save coaching draft",
//     the Textareas "Coaching notes" and "Corrective action" and the
//     DateInput "Coaching delivered on";
//   - the verification panel is the data-shortcut-region element holding the
//     h2 "Verify coaching"; its decisions are radios named from
//     ACTION_LABELS, Accept and close with the textbox "Comment", Return to
//     Operations with the textbox "Reason"; the primary button is named by
//     the chosen action's label;
//   - Retry is the panel's own or the "Not saved" save-status popover's.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ACTION_LABELS } from '../../../src/ui/labels.js';
import { repoRoot, stripComments } from '../coverage/source-scan.js';
import { advance, networkError, reply, START_ISO, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import {
  actionEntry,
  COACHING_TEXT,
  coachEntries,
  coachingAssigned,
  coachingDelivered,
  coachingRevision,
  draftResponse,
  submittedResponse,
  verifyEntries,
} from '../../helpers/ui/coaching-projections.js';
import { activeAttemptOf, closedRecord, deletedDraft, PEOPLE, squash, storedAttempt } from '../../helpers/ui/evaluation-projections.js';
import { closeScoringForm, EVAL_ID, idempotencyKey, isWrite, openScoringForm, settle } from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const HASH = `#/evaluations/${EVAL_ID}`;
const SAVE = ACTION_LABELS.saveCoachingDraft;
const SUBMIT = ACTION_LABELS.submitCoaching;
const ACCEPT = ACTION_LABELS.acceptCoaching;
const RETURN = ACTION_LABELS.returnCoaching;
const NOTES = COACHING_TEXT.notes;
const OTHER_NOTES = 'Walked through the missed-appointment questions with two example calls.';
const CORRECTIVE = COACHING_TEXT.correctiveAction;
const DELIVERED = '2026-10-07';
const ACCEPT_COMMENT = 'Coaching covers the missed appointment question well.';
const RETURN_REASON = 'Add the date the coaching session took place and the corrective steps.';
const CAP = 28_800;

// ---------------------------------------------------------------------------
// Records and responses

/** Deadline times of an attempt due next week, so hours of fake time stay on track. */
const FAR = Object.freeze({
  dueSoonAtIso: '2026-10-15T17:30:00.000Z',
  deadlineIso: '2026-10-15T22:00:00.000Z',
  followUpAtIso: '2026-10-16T22:00:00.000Z',
});

/**
 * `assigned_ops` read by the assigned Operational Personnel user. `n` names the open ops_coaching
 * attempt (a different `n` is a different attemptId); `far` moves its deadline to the next week.
 */
function coachRecord({ version = 7, n = 3, far = false, allowedActions = coachEntries(), ...overrides } = {}) {
  const base = coachingAssigned();
  const coaching = storedAttempt({ n, stageType: 'ops_coaching', owner: PEOPLE.ops_personnel, ...(far ? FAR : {}) });
  return coachingAssigned({
    version,
    slaAttempts: [...base.slaAttempts.slice(0, -1), coaching],
    activeAttempt: activeAttemptOf(coaching),
    allowedActions,
    ...overrides,
  });
}

/** `coaching_delivered` read by the QA Lead at `version`: Accept and close or Return to Operations. */
function verifyRecord({ version = 7, allowedActions = verifyEntries(), ...overrides } = {}) {
  return coachingDelivered({ version, allowedActions, ...overrides });
}

/** A 2xx action answer carrying `record` as its data. */
function actionOk(record) {
  return reply(200, { data: record, effects: { created: [], changed: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 43, auditEventIds: [], idempotentReplay: false } });
}

function failure(status, code, message, { fields = {} } = {}) {
  return reply(status, { error: { code, message, fields, details: { requestId: `req-${code.toLowerCase().replace(/_/g, '-')}` } } });
}

/** The 2xx of saveCoachingDraft: still `assigned_ops` on the same ops_coaching attempt at `version`, the draft saved. */
function draftSavedOk(version = 8) {
  return (request) =>
    actionOk(
      coachRecord({
        version,
        coachingResponse: draftResponse(1, { notes: request.body.notes ?? null, correctiveAction: request.body.correctiveAction ?? null }, { savedAtIso: START_ISO }),
      }),
    );
}

/** The real 2xx of submitCoaching: `coaching_delivered`, no action left for the coach. */
function submittedOk(version = 8) {
  return actionOk(coachingDelivered({ version, coachingResponse: submittedResponse(1), allowedActions: [] }));
}

/** The real 2xx of acceptCoaching: closed with coaching accepted, no action left. */
function acceptedOk(version = 8) {
  return actionOk(closedRecord({ kind: 'coaching_accepted', version, allowedActions: [] }));
}

/** The real 2xx of returnCoaching: `assigned_ops` again, nothing left for the QA Lead. */
function returnedOk(version = 8) {
  return actionOk(coachingRevision({ version, allowedActions: [] }));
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

/** One user input on the page; `kind` is keydown, pointerdown, wheel, touchstart or input (in a panel text box). */
async function userInput(kind = 'keydown') {
  await act(async () => {
    if (kind === 'keydown') fireEvent.keyDown(document.body, { key: 'Shift' });
    if (kind === 'pointerdown') fireEvent.pointerDown(document.body);
    if (kind === 'wheel') fireEvent.wheel(document.body, { deltaY: 40 });
    if (kind === 'touchstart') fireEvent.touchStart(document.body);
    if (kind === 'input') fireEvent.input(within(anyPanel()).getAllByRole('textbox')[0]);
  });
}

/** Move the clock by whole seconds. */
async function seconds(n) {
  await act(async () => {
    await advance(n * 1000);
  });
}

// ---------------------------------------------------------------------------
// The page and its panels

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

async function openAs(role, queue, record) {
  app = await openScoringForm({ role, hash: HASH, records: [record] });
  for (const [name, list] of Object.entries(queue)) app.server.actionQueues[name] = [...list];
  await settle(40);
  return app;
}

/** Open the page in coach mode as the Operational Personnel user; `queue` is { actionName: responder[] }. */
const openCoach = (queue = {}, record = coachRecord()) => openAs('ops_personnel', queue, record);

/** Open the page in verify mode as the QA Lead. */
const openVerify = (queue = {}, record = verifyRecord()) => openAs('qa_lead', queue, record);

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function regionOf(match) {
  const heading = [...document.querySelectorAll('h2')].find((h) => match(squash(h.textContent)));
  return heading?.closest('[data-shortcut-region]') ?? null;
}

/** The coaching panel: the region holding the h2 "Coaching for ...", or null. */
const coachingPanel = () => regionOf((text) => text.startsWith(squash('Coaching for ')));

/** The verification panel: the region holding the h2 "Verify coaching", or null. */
const verificationPanel = () => regionOf((text) => text === squash('Verify coaching'));

function anyPanel() {
  const found = coachingPanel() ?? verificationPanel();
  expect(found, 'the coaching or verification panel').not.toBeNull();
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

/** Fill the coaching form and activate Save coaching draft or Submit coaching. */
async function coach(label, notes = NOTES) {
  const form = coachingPanel();
  expect(form, 'the coaching panel').not.toBeNull();
  await type(within(form).getByRole('textbox', { name: /^Coaching notes/i }), notes);
  await type(within(form).getByRole('textbox', { name: /^Corrective action/i }), CORRECTIVE);
  await type(within(form).getByLabelText(/^Coaching delivered on/i), DELIVERED);
  await click(within(coachingPanel()).getByRole('button', { name: label }));
}

/** Choose Accept and close or Return to Operations, fill its input and activate its primary button. */
async function verify(actionLabel, text) {
  const form = verificationPanel();
  expect(form, 'the verification panel').not.toBeNull();
  await click(within(form).getByRole('radio', { name: new RegExp(`^${escapeRegExp(actionLabel)}`) }));
  if (actionLabel === ACCEPT) await type(within(verificationPanel()).getByRole('textbox', { name: /Comment/i }), text ?? ACCEPT_COMMENT);
  if (actionLabel === RETURN) await type(within(verificationPanel()).getByRole('textbox', { name: /Reason/i }), text ?? RETURN_REASON);
  await click(within(verificationPanel()).getByRole('button', { name: actionLabel }));
}

const sendsOf = (action) => app.actions(EVAL_ID, action);
const hasActiveSeconds = (request) => Object.prototype.hasOwnProperty.call(request.body ?? {}, 'activeSeconds');

/** The Retry the page offers for the failed intent: the panel's own, or the save-status popover's (G60). */
async function activateRetry() {
  const own = within(anyPanel()).queryAllByRole('button', { name: /^Retry\b/ })[0] ?? null;
  if (own) {
    fireEvent.click(own);
  } else {
    const status = screen.queryAllByRole('button', { name: /Not saved/, hidden: true })[0] ?? null;
    expect(status, 'the "Not saved" save status').not.toBeNull();
    fireEvent.click(status);
    await settle(20);
    const panelNow = coachingPanel() ?? verificationPanel();
    const retry = screen.queryAllByRole('button', { name: /^Retry\b/, hidden: true }).find((b) => !panelNow?.contains(b));
    expect(retry, 'Retry in the save-status popover').toBeDefined();
    fireEvent.click(retry);
  }
  await settle(40);
}

// ---------------------------------------------------------------------------

describe('when the coaching panel counts a second', () => {
  // @spec UI-PAGE-ACTIVE-001, UI-PAGE-ACTIVE-002, EVAL-ACTIVE-012, EVAL-ACTIVE-013
  it('counts the active seconds while it offers the coaching actions and sends them as activeSeconds on Submit coaching', async () => {
    await openCoach({ submitCoaching: [submittedOk()] });
    expect(coachingPanel(), 'the coaching panel is open in coach mode').not.toBeNull();

    await userInput();
    await seconds(20);
    await coach(SUBMIT);

    const [sent] = sendsOf('submitCoaching');
    expect(sent.body).toMatchObject({ baseVersion: 7, notes: NOTES, activeSeconds: 20 });
  });

  // @spec UI-PAGE-ACTIVE-001, EVAL-ACTIVE-012
  it('counts a second only within 60 seconds of a key, pointer, wheel, touch or text input on the page', async () => {
    await openCoach({ saveCoachingDraft: [draftSavedOk()] });

    for (const kind of ['keydown', 'pointerdown', 'wheel', 'touchstart', 'input']) {
      await userInput(kind);
      await seconds(5);
      // Hidden long enough for the input to grow old, then visible again with no new input.
      await setVisible(false);
      await seconds(120);
      await setVisible(true);
      await seconds(3);
    }

    await coach(SAVE);
    expect(sendsOf('saveCoachingDraft')[0].body.activeSeconds).toBe(25);
  });

  // @spec EVAL-ACTIVE-012
  it('stops counting 60 seconds after the last input', async () => {
    await openCoach({ submitCoaching: [submittedOk()] });

    await userInput();
    await seconds(90);
    await coach(SUBMIT);
    // The ticks at 1 to 59 seconds after the input count; the tick at 60 seconds does not.
    expect(sendsOf('submitCoaching')[0].body.activeSeconds).toBe(59);
  });

  // @spec UI-PAGE-ACTIVE-001, EVAL-ACTIVE-012
  it('counts nothing while the document is hidden or the window does not have focus', async () => {
    await openCoach({ submitCoaching: [submittedOk()] });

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

    await coach(SUBMIT);
    expect(sendsOf('submitCoaching')[0].body.activeSeconds).toBe(20);
  });
});

describe('when the verification panel counts a second', () => {
  // @spec UI-PAGE-ACTIVE-001, EVAL-ACTIVE-012
  it('counts the active seconds while it offers the verification decisions, and nothing while hidden or unfocused', async () => {
    await openVerify({ acceptCoaching: [acceptedOk()] });
    expect(verificationPanel(), 'the verification panel is open in verify mode').not.toBeNull();

    await userInput('pointerdown');
    await seconds(12);
    await setVisible(false);
    await seconds(10);
    await setVisible(true);
    await setFocused(false);
    await seconds(10);
    await setFocused(true);
    await userInput('wheel');
    await seconds(3);
    await verify(ACCEPT);

    expect(sendsOf('acceptCoaching')[0].body.activeSeconds).toBe(15);
  });
});

describe('which sends carry the seconds', () => {
  // @spec UI-PAGE-ACTIVE-002, EVAL-ACTIVE-013
  it.each([
    [SAVE, 'saveCoachingDraft', draftSavedOk()],
    [SUBMIT, 'submitCoaching', submittedOk()],
  ])('sends the unsent whole seconds as activeSeconds on %s from the coaching panel', async (label, action, answer) => {
    await openCoach({ [action]: [answer] });

    await userInput();
    await seconds(12);
    await coach(label);

    const sent = sendsOf(action);
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toMatchObject({ baseVersion: 7, activeSeconds: 12 });
    expect(Number.isInteger(sent[0].body.activeSeconds)).toBe(true);
  });

  // @spec UI-PAGE-ACTIVE-002, EVAL-ACTIVE-013
  it.each([
    [ACCEPT, 'acceptCoaching', acceptedOk()],
    [RETURN, 'returnCoaching', returnedOk()],
  ])('sends the unsent whole seconds as activeSeconds on %s from the verification panel', async (label, action, answer) => {
    await openVerify({ [action]: [answer] });

    await userInput();
    await seconds(12);
    await verify(label);

    const sent = sendsOf(action);
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toMatchObject({ baseVersion: 7, activeSeconds: 12 });
    expect(Number.isInteger(sent[0].body.activeSeconds)).toBe(true);
  });

  // @spec UI-PAGE-ACTIVE-002
  it(
    'sends at most 28,800 seconds on one coaching send',
    async () => {
      await openCoach({ saveCoachingDraft: [draftSavedOk()] }, coachRecord({ far: true }));

      // 490 inputs 59 seconds apart: 28,910 counted seconds.
      await act(async () => {
        fireEvent.keyDown(document.body, { key: 'Shift' });
        for (let i = 0; i < 490; i += 1) {
          await vi.advanceTimersByTimeAsync(59_000);
          fireEvent.keyDown(document.body, { key: 'Shift' });
        }
      });
      await settle(40);
      await coach(SAVE);

      expect(sendsOf('saveCoachingDraft')[0].body.activeSeconds).toBe(CAP);
    },
    180000,
  );

  // @spec UI-PAGE-ACTIVE-002
  it('never sends activeSeconds from a More actions dialog while the verification panel counts', async () => {
    const record = verifyRecord({ allowedActions: [...verifyEntries(), actionEntry('deleteDraft')] });
    await openVerify({ deleteDraft: [actionOk(deletedDraft({ version: 8 }))] }, record);
    expect(verificationPanel(), 'the panel is open beside the menu').not.toBeNull();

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
  it('clears the sent seconds after Save coaching draft, whose 2xx returns the same ops_coaching attempt', async () => {
    await openCoach({ saveCoachingDraft: [draftSavedOk(8)], submitCoaching: [submittedOk(9)] });

    await userInput();
    await seconds(10);
    await coach(SAVE);
    expect(sendsOf('saveCoachingDraft')[0].body.activeSeconds).toBe(10);
    expect(coachingPanel(), 'the panel stays in coach mode after the draft save').not.toBeNull();

    await userInput();
    await seconds(4);
    await coach(SUBMIT, OTHER_NOTES);
    expect(sendsOf('submitCoaching')[0].body).toMatchObject({ baseVersion: 8, activeSeconds: 4 });
  });

  // @spec UI-PAGE-ACTIVE-003, EVAL-ACTIVE-014
  it('keeps the sent seconds after a Save coaching draft 2xx that returns no ops_coaching attempt, since a draft save completes no stage', async () => {
    // Shaped: a draft save clears only through the returned attempt (a real 2xx keeps it), never as a completed stage.
    const noAttempt = (request) =>
      actionOk(coachRecord({ version: 8, activeAttempt: null, coachingResponse: draftResponse(1, { notes: request.body.notes ?? null }, { savedAtIso: START_ISO }) }));
    await openCoach({ saveCoachingDraft: [noAttempt], submitCoaching: [submittedOk(9)] });

    await userInput();
    await seconds(10);
    await coach(SAVE);
    expect(sendsOf('saveCoachingDraft')[0].body.activeSeconds).toBe(10);
    expect(coachingPanel(), 'the panel stays in coach mode after the draft save').not.toBeNull();

    await userInput();
    await seconds(4);
    await coach(SUBMIT, OTHER_NOTES);
    expect(sendsOf('submitCoaching')[0].body).toMatchObject({ baseVersion: 8, activeSeconds: 14 });
  });

  // @spec UI-PAGE-ACTIVE-003, EVAL-ACTIVE-014
  it('clears the sent seconds after Submit coaching, which completes the ops_coaching stage', async () => {
    // Shaped to keep the panel mounted on the same attempt, so the next send shows what was kept.
    await openCoach({ submitCoaching: [actionOk(coachRecord({ version: 8 })), submittedOk(9)] });

    await userInput();
    await seconds(10);
    await coach(SUBMIT);
    await userInput();
    await seconds(4);
    await coach(SUBMIT, OTHER_NOTES);

    const [first, second] = sendsOf('submitCoaching');
    expect(first.body.activeSeconds).toBe(10);
    expect(second.body).toMatchObject({ baseVersion: 8, activeSeconds: 4 });
  });

  // @spec UI-PAGE-ACTIVE-003, EVAL-ACTIVE-014
  it.each([
    [ACCEPT, 'acceptCoaching', acceptedOk(9)],
    [RETURN, 'returnCoaching', returnedOk(9)],
  ])('clears the sent seconds after %s, which completes the qa_lead_verification stage', async (label, action, last) => {
    // Shaped to keep the panel mounted on the same attempt, so the next send shows what was kept.
    await openVerify({ [action]: [actionOk(verifyRecord({ version: 8 })), last] });

    await userInput();
    await seconds(10);
    await verify(label);
    await userInput();
    await seconds(4);
    await verify(label, label === ACCEPT ? 'Coaching accepted after the second read of the notes.' : 'Name the call the coaching example came from, please.');

    const [first, second] = sendsOf(action);
    expect(first.body.activeSeconds).toBe(10);
    expect(second.body).toMatchObject({ baseVersion: 8, activeSeconds: 4 });
  });

  // @spec UI-PAGE-ACTIVE-003, EVAL-ACTIVE-014
  it('keeps the seconds of a refused Save coaching draft for the next send, adding the seconds counted since', async () => {
    const refused = failure(422, 'VALIDATION_FAILED', 'Check the highlighted fields.', {
      fields: { notes: 'Keep the coaching notes free of patient identifiers.' },
    });
    await openCoach({ saveCoachingDraft: [refused], submitCoaching: [submittedOk()] });

    await userInput();
    await seconds(10);
    await coach(SAVE);
    await userInput();
    await seconds(4);
    await coach(SUBMIT, OTHER_NOTES);

    expect(sendsOf('saveCoachingDraft')[0].body.activeSeconds).toBe(10);
    expect(sendsOf('submitCoaching')[0].body).toMatchObject({ baseVersion: 7, notes: OTHER_NOTES, activeSeconds: 14 });
  });

  // @spec UI-PAGE-ACTIVE-003, EVAL-ACTIVE-014
  it('keeps the seconds of a refused Return to Operations for the next decision of the verification panel', async () => {
    const refused = failure(422, 'VALIDATION_FAILED', 'Check the highlighted fields.', {
      fields: { reason: 'Keep the reason free of patient identifiers.' },
    });
    await openVerify({ returnCoaching: [refused], acceptCoaching: [acceptedOk()] });

    await userInput();
    await seconds(10);
    await verify(RETURN);
    await userInput();
    await seconds(4);
    await verify(ACCEPT);

    expect(sendsOf('returnCoaching')[0].body.activeSeconds).toBe(10);
    expect(sendsOf('acceptCoaching')[0].body).toMatchObject({ baseVersion: 7, activeSeconds: 14 });
  });

  // @spec EVAL-ACTIVE-013, EVAL-ACTIVE-014
  it('resends exactly the same activeSeconds under the same Idempotency-Key when a failed Submit coaching is retried', async () => {
    await openCoach({ submitCoaching: [networkError(), submittedOk()] });

    await userInput();
    await seconds(10);
    await coach(SUBMIT);
    await userInput();
    await seconds(6);
    await activateRetry();

    const [blocked, retried] = sendsOf('submitCoaching');
    expect(retried, 'the retried send').toBeDefined();
    expect(blocked.body.activeSeconds).toBe(10);
    expect(retried.body).toEqual(blocked.body);
    expect(idempotencyKey(retried)).toBe(idempotencyKey(blocked));
  });

  // @spec EVAL-ACTIVE-013
  it('resends exactly the same activeSeconds under the same Idempotency-Key when a failed Accept and close is retried', async () => {
    await openVerify({ acceptCoaching: [networkError(), acceptedOk()] });

    await userInput();
    await seconds(10);
    await verify(ACCEPT);
    await userInput();
    await seconds(6);
    await activateRetry();

    const [blocked, retried] = sendsOf('acceptCoaching');
    expect(retried, 'the retried send').toBeDefined();
    expect(blocked.body.activeSeconds).toBe(10);
    expect(retried.body).toEqual(blocked.body);
    expect(idempotencyKey(retried)).toBe(idempotencyKey(blocked));
  });
});

describe('discarding the unsent seconds', () => {
  // @spec EVAL-ACTIVE-015
  it('discards them when the ops_coaching activeAttempt changes from one attempt to a different one', async () => {
    await openCoach({ submitCoaching: [submittedOk(9)] });

    await userInput();
    await seconds(15);
    // Another ops_coaching attempt (n 6: a different attemptId) at the next version.
    await app.replaceRecord(coachRecord({ version: 8, n: 6 }));
    await userInput();
    await seconds(4);
    await coach(SUBMIT);

    expect(sendsOf('submitCoaching')[0].body).toMatchObject({ baseVersion: 8, activeSeconds: 4 });
  });

  // @spec EVAL-ACTIVE-015, EVAL-ACTIVE-012
  it('discards them, and counts nothing, while the Operational Personnel user has lost the coaching actions', async () => {
    await openCoach({ submitCoaching: [submittedOk(10)] });

    await userInput();
    await seconds(15);
    await app.replaceRecord(coachRecord({ version: 8, allowedActions: [] }));
    await userInput();
    await seconds(3);
    await app.replaceRecord(coachRecord({ version: 9 }));
    await userInput();
    await seconds(4);
    await coach(SUBMIT);

    expect(sendsOf('submitCoaching')[0].body).toMatchObject({ baseVersion: 9, activeSeconds: 4 });
  });

  // @spec EVAL-ACTIVE-015, EVAL-ACTIVE-012
  it('discards them, and counts nothing, while the QA Lead has lost the verification decisions', async () => {
    await openVerify({ acceptCoaching: [acceptedOk(10)] });

    await userInput();
    await seconds(15);
    await app.replaceRecord(verifyRecord({ version: 8, allowedActions: [] }));
    await userInput();
    await seconds(3);
    await app.replaceRecord(verifyRecord({ version: 9 }));
    await userInput();
    await seconds(4);
    await verify(ACCEPT);

    expect(sendsOf('acceptCoaching')[0].body).toMatchObject({ baseVersion: 9, activeSeconds: 4 });
  });

  // @spec EVAL-ACTIVE-015
  it('discards them when the page unloads and sends them by no beacon, separate request or browser storage', async () => {
    const sendBeacon = vi.fn(() => true);
    // jsdom has no sendBeacon; the stub is removed in afterEach.
    Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: sendBeacon });
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    await openCoach({ submitCoaching: [submittedOk()] });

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

    // The unloaded page's 30 seconds were discarded, not kept for the coaching send.
    await setVisible(true);
    await coach(SUBMIT);
    expect(sendsOf('submitCoaching')[0].body.activeSeconds ?? 0).toBe(0);
  });
});

describe('nothing on the page shows the count', () => {
  /** Ten counted seconds, then three more one at a time: the page text never changes and holds no counter. */
  async function expectNoCounter() {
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
  }

  // @spec EVAL-ACTIVE-016, UI-PAGE-ACTIVE-004
  it('shows no active-time counter or running timer on the page or the coaching panel', async () => {
    await openCoach();
    expect(coachingPanel(), 'the coaching panel').not.toBeNull();
    await type(within(coachingPanel()).getByRole('textbox', { name: /^Coaching notes/i }), NOTES);
    await expectNoCounter();
  });

  // @spec EVAL-ACTIVE-016, UI-PAGE-ACTIVE-004
  it('shows no active-time counter or running timer on the page or the verification panel', async () => {
    await openVerify();
    await click(within(verificationPanel()).getByRole('radio', { name: new RegExp(`^${escapeRegExp(ACCEPT)}`) }));
    await type(within(verificationPanel()).getByRole('textbox', { name: /Comment/i }), ACCEPT_COMMENT);
    await expectNoCounter();
  });

  // @spec UI-PAGE-ACTIVE-001
  it('counts with the shared module through the shared action panel, never with a counter of its own in either panel', () => {
    const read = (...parts) => stripComments(readFileSync(path.join(repoRoot, 'src', 'evaluation', ...parts), 'utf8'));
    expect(read('ActionPanel.jsx')).toMatch(/from\s+['"]\.\.\/scoring\/activeTime\.js['"]/);
    for (const file of ['CoachingPanel.jsx', 'VerificationPanel.jsx']) {
      const source = read('panels', file);
      expect(source, `${file} renders through ActionPanel`).toMatch(/ActionPanel/);
      expect(source, `${file} keeps no counter of its own`).not.toMatch(/activeTime|setInterval/);
    }
  });
});
