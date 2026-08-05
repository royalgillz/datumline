// App-level tests for the scoring form's active-time counter (build slice 4,
// sub-slice 4b, area B9): src/scoring/ScoringForm.jsx keeps its count in
// src/scoring/activeTime.js and sends the unsent whole seconds as
// `activeSeconds` inside the create, `update` and `submit` intents of its
// write queue, never on submitPreview, never by beacon, separate request or
// browser storage, and never shows a running counter or timer.
//
// Staged under tests/_pending/unit/scoring/; the 4b pre-flight moves it
// unchanged to tests/unit/scoring/, so the imports below are relative to that
// final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/scoring-form/scoring-form-design.md (Active-Time
// Counter; Write Queue rule 7: a save is never sent only to carry active
// seconds; Lifecycle in the Form: the start save),
// docs/intent/evaluation-workflow/evaluation-workflow-design.md
// (Active-Time Measurement; the optional `activeSeconds` input on create,
// `update` and `submit`; submitPreview rejects it) and
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (no
// active-time counter or timer anywhere on the page).
//
// Partial in slice 4: EVAL-ACTIVE-012 to EVAL-ACTIVE-016 and
// UI-PAGE-ACTIVE-004 (the review decision, coaching and verification panels
// in slices 5 and 6). Counting while the pre-submission review step is open
// is covered here at App level; the submit and create-with-submit outcome
// (UI-SCORE-ACTIVE-007) is covered through the module in activeTime.test.js;
// the drift-apply save is area B7's.
//
// The App is the black box (tests/unit/helpers/scoring-fixtures.js
// openScoringForm): fake timers at START_ISO, the fake server's create and
// `update` answering 201 and 200, every request recorded. The host's
// once-a-second tick runs on those fake timers, and every move of the clock
// here is a whole number of seconds, so the counts are exact.
//
// Page state the tests drive: `document.visibilityState` and
// `document.hidden` (stubbed getters plus a `visibilitychange` event on
// document), `document.hasFocus()` (stubbed, plus `focus` and `blur` on
// window), input as keydown, pointerdown, wheel, touchstart and input events
// on the page, and page unload as `pagehide` on window.
//
// Vitest project 'ui' (jsdom). Test data only: every name, MRN and ID is
// fictional.

import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { advance, networkError, reply, replyError, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { validContent } from '../../helpers/server/eval-domain-fixtures.js';
import { activeAttemptOf, mainRegion, storedAttempt, submittedForReview } from '../../helpers/ui/evaluation-projections.js';
import {
  chooseOption,
  closeScoringForm,
  COPY,
  draftConfig,
  EVAL_ID,
  fieldControl,
  idempotencyKey,
  isWrite,
  NEW_FORM_HASH,
  NEW_ID,
  neverSubmittedDraft,
  openScoringForm,
  PEOPLE,
  scorePanel,
  setEncounter,
  settle,
  typeInto,
} from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 120000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const DRAFT_HASH = `#/evaluations/${EVAL_ID}`;
const PREVIEW_PATH = '/api/evaluations/queries/submitPreview';
const WRITE_WITH_ACTIVE_SECONDS = /^\/api\/evaluations(\/[^/]+\/actions\/(update|submit))?$/;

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

/** One user input on the page; `kind` is keydown, pointerdown, wheel, touchstart or input. */
async function userInput(kind = 'keydown') {
  await act(async () => {
    if (kind === 'keydown') fireEvent.keyDown(document.body, { key: 'Shift' });
    if (kind === 'pointerdown') fireEvent.pointerDown(document.body);
    if (kind === 'wheel') fireEvent.wheel(document.body, { deltaY: 40 });
    if (kind === 'touchstart') fireEvent.touchStart(document.body);
    if (kind === 'input') fireEvent.input(overallComment());
  });
}

/** Move the clock by whole seconds. */
async function seconds(n) {
  await act(async () => {
    await advance(n * 1000);
  });
}

// ---------------------------------------------------------------------------
// The form

let page = null;

function overallComment() {
  return fieldControl(COPY.overallComment, mainRegion());
}

async function editComment(text) {
  await typeInto(page.user, COPY.overallComment, text, mainRegion());
}

async function clickPanel(name) {
  await page.user.click(within(scorePanel()).getByRole('button', { name }));
  await settle(30);
}

const saveDraft = () => clickPanel('Save draft');
const updates = (id = EVAL_ID) => page.actions(id, 'update');
const hasActiveSeconds = (request) => Object.prototype.hasOwnProperty.call(request.body ?? {}, 'activeSeconds');

/** The draft's open QAS Submission attempt replaced by a different one. */
function draftWithNewAttempt(version) {
  const stored = storedAttempt({ n: 2, stageType: 'qas_submission', owner: PEOPLE.qas });
  return neverSubmittedDraft({ version, slaAttempts: [stored], activeAttempt: activeAttemptOf(stored) });
}

beforeEach(() => {
  installPageState();
});

afterEach(() => {
  closeScoringForm();
  page = null;
  removePageState();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------

describe('when the form counts a second', () => {
  // @spec UI-SCORE-ACTIVE-001, UI-SCORE-ACTIVE-004, UI-SCORE-ACTIVE-008, EVAL-ACTIVE-012, EVAL-ACTIVE-013, EVAL-ACTIVE-014
  it('counts on an uncreated New evaluation form, sends the seconds on the create, and adds them back when the create returns no attempt', async () => {
    page = await openScoringForm({ hash: NEW_FORM_HASH });

    await userInput();
    await seconds(20);
    await typeInto(page.user, 'MRN', 'TST-0099-1001');
    await saveDraft();
    const [create] = page.creates();
    expect(create.body).toMatchObject({ programCode: 'HAVEN', activeSeconds: 20 });

    // The draft saved without an encounter has no attempt: the 20 seconds return to the unsent count.
    await seconds(5);
    await editComment('Clear greeting and full identification.');
    await saveDraft();
    const [update] = updates(NEW_ID);
    expect(update.body).toMatchObject({ baseVersion: 1, activeSeconds: 25 });
  });

  // @spec UI-SCORE-ACTIVE-001, EVAL-ACTIVE-012
  it('counts a second only within 60 seconds of a key, pointer, wheel, touch or text input on the page', async () => {
    page = await openScoringForm({ hash: DRAFT_HASH, records: [neverSubmittedDraft()] });

    for (const kind of ['keydown', 'pointerdown', 'wheel', 'touchstart', 'input']) {
      await userInput(kind);
      await seconds(5);
      // Hidden long enough for the input to grow old, then visible again with no new input.
      await setVisible(false);
      await seconds(120);
      await setVisible(true);
      await seconds(3);
    }

    await editComment('Asked all three needs questions.');
    await saveDraft();
    expect(updates()[0].body).toMatchObject({ baseVersion: 7, activeSeconds: 25 });
  });

  // @spec UI-SCORE-ACTIVE-001, EVAL-ACTIVE-012
  it('counts nothing while the document is hidden or the window does not have focus', async () => {
    page = await openScoringForm({ hash: DRAFT_HASH, records: [neverSubmittedDraft()] });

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

    await editComment('Asked all three needs questions.');
    await saveDraft();
    expect(updates()[0].body.activeSeconds).toBe(20);
  });

  // @spec UI-SCORE-ACTIVE-001, UI-SCORE-ACTIVE-004, EVAL-ACTIVE-012
  it('counts nothing while there is no input, and the save then carries no activeSeconds', async () => {
    page = await openScoringForm({ hash: DRAFT_HASH, records: [neverSubmittedDraft()] });

    await seconds(90);
    await editComment('Asked all three needs questions.');
    await saveDraft();
    const [update] = updates();
    expect(update.body).toMatchObject({ baseVersion: 7 });
    expect(hasActiveSeconds(update)).toBe(false);
  });
});

describe('while the pre-submission review step is open', () => {
  // @spec UI-SCORE-ACTIVE-001, EVAL-ACTIVE-012
  it('keeps counting with the step shown, and the submit carries the seconds counted before and during the step', async () => {
    const submitted = submittedForReview({ version: 8, allowedActions: [] });
    page = await openScoringForm({
      hash: DRAFT_HASH,
      records: [neverSubmittedDraft({ content: validContent() })],
      actionResponders: { submit: [reply(200, { data: submitted, meta: { storeEpoch: STORE_EPOCH, storeRev: 43 } })] },
    });

    await userInput();
    await seconds(5);
    await clickPanel('Review and submit');
    expect(window.location.hash).toMatch(/[?&]step=review\b/);
    expect(document.querySelector('[data-slot="review-step"]'), 'the step is shown').not.toBeNull();

    await userInput();
    await seconds(20);
    expect(window.location.hash, 'still on the step').toMatch(/[?&]step=review\b/);

    await page.user.click(screen.getByRole('button', { name: /Submit for QA Lead review/ }));
    await settle(40);
    const submits = page.actions(EVAL_ID, 'submit');
    expect(submits).toHaveLength(1);
    expect(submits[0].body.activeSeconds, 'the 5 seconds before the step and the 20 while it was shown').toBeGreaterThanOrEqual(25);
    expect(submits[0].body.activeSeconds).toBeLessThan(27);
  });
});

describe('which requests carry the seconds', () => {
  // @spec UI-SCORE-ACTIVE-004, UI-SCORE-ACTIVE-005, EVAL-ACTIVE-013
  it('sends them on the start save and never on the early duplicate check submitPreview', async () => {
    page = await openScoringForm({ hash: NEW_FORM_HASH });

    await userInput();
    await seconds(10);
    await chooseOption(page.user, fieldControl('Care Navigator'), 'Test Navigator One');
    await typeInto(page.user, 'MRN', 'TST-0099-1001');
    await setEncounter();
    await userInput();
    await seconds(2);

    const [create] = page.creates();
    expect(create.body).toMatchObject({ programCode: 'HAVEN', content: { mrn: 'TST-0099-1001' }, activeSeconds: 10 });
    const previews = page.fake.requestsTo('POST', PREVIEW_PATH);
    expect(previews.length).toBeGreaterThan(0);
    for (const preview of previews) expect(hasActiveSeconds(preview)).toBe(false);
  });

  // @spec UI-SCORE-ACTIVE-005
  it('never sends them on the Review and submit submitPreview, and keeps them for the next save', async () => {
    page = await openScoringForm({ hash: DRAFT_HASH, records: [neverSubmittedDraft()] });

    await userInput();
    await seconds(20);
    await clickPanel('Review and submit');
    const previews = page.fake.requestsTo('POST', PREVIEW_PATH);
    expect(previews.some((r) => r.body?.evaluationId === EVAL_ID && !r.body?.contentPatch), 'the review preview').toBe(true);
    for (const preview of previews) expect(hasActiveSeconds(preview)).toBe(false);
    expect(page.writes()).toHaveLength(0);

    await editComment('Asked all three needs questions.');
    await saveDraft();
    expect(updates()).toHaveLength(1);
    expect(updates()[0].body.activeSeconds).toBe(20);
  });

  // @spec UI-SCORE-ACTIVE-004, EVAL-DRIFT-008
  it('sends them on the drift-apply update, and the next save carries only the seconds counted after it', async () => {
    const revision = 'cfg-9d41a7c2e05b3f86';
    const config = { ...draftConfig('HAVEN'), configRevision: revision };
    const configDrift = { configRevision: revision, removedRubricCodes: [], addedRubricCodes: [], removedFlagCodes: [], addedFlagCodes: [], changedWeights: [], changedBands: [] };
    page = await openScoringForm({ hash: DRAFT_HASH, records: [neverSubmittedDraft({ configDrift })], draftConfigs: { HAVEN: config } });

    await userInput();
    await seconds(15);
    await page.user.click(within(mainRegion()).getByRole('checkbox', { name: /I have reviewed these changes/ }));
    await settle(40);
    expect(updates(), 'the drift-apply update').toHaveLength(1);
    expect(updates()[0].body.activeSeconds).toBe(15);

    await userInput();
    await seconds(4);
    await editComment('Asked all three needs questions.');
    await saveDraft();
    expect(updates()).toHaveLength(2);
    expect(updates()[1].body.activeSeconds).toBe(4);
  });

  // @spec UI-SCORE-ACTIVE-006
  it('sends no save with an empty content patch while unsent seconds exist, and keeps them for the next save', async () => {
    page = await openScoringForm({ hash: DRAFT_HASH, records: [neverSubmittedDraft()] });

    await userInput();
    await seconds(30);
    await saveDraft();
    await seconds(1);
    expect(page.writes()).toHaveLength(0);

    await editComment('Asked all three needs questions.');
    await saveDraft();
    expect(page.writes()).toHaveLength(1);
    expect(updates()[0].body.activeSeconds).toBe(31);
  });

  // @spec UI-SCORE-ACTIVE-008, EVAL-ACTIVE-014
  it('drops the seconds a 2xx update carried when the returned record has a qas_submission attempt', async () => {
    page = await openScoringForm({ hash: DRAFT_HASH, records: [neverSubmittedDraft()] });

    await userInput();
    await seconds(12);
    await editComment('Asked all three needs questions.');
    await saveDraft();
    await seconds(3);
    await editComment('Asked all three needs questions and confirmed the plan.');
    await saveDraft();

    const sent = updates();
    expect(sent).toHaveLength(2);
    expect(sent[0].body).toMatchObject({ baseVersion: 7, activeSeconds: 12 });
    expect(sent[1].body).toMatchObject({ baseVersion: 8, activeSeconds: 3 });
  });
});

describe('the seconds of a failed write', () => {
  // @spec UI-SCORE-ACTIVE-009, EVAL-ACTIVE-013, EVAL-ACTIVE-014
  it('resends exactly the blocked seconds under the same key on Retry and keeps the seconds counted meanwhile for the next save', async () => {
    page = await openScoringForm({ hash: DRAFT_HASH, records: [neverSubmittedDraft()], actionResponders: { update: [networkError()] } });

    await userInput();
    await seconds(10);
    await editComment('Asked all three needs questions.');
    await saveDraft();
    expect(within(scorePanel()).getByRole('button', { name: 'Retry' })).toBeTruthy();

    await userInput();
    await seconds(6);
    await clickPanel('Retry');
    const [blocked, retried] = updates();
    expect(blocked.body.activeSeconds).toBe(10);
    expect(retried.body).toEqual(blocked.body);
    expect(idempotencyKey(retried)).toBe(idempotencyKey(blocked));

    await editComment('Asked all three needs questions and confirmed the plan.');
    await saveDraft();
    const third = updates()[2];
    expect(third.body.activeSeconds).toBe(6);
    expect(idempotencyKey(third)).not.toBe(idempotencyKey(blocked));
  });

  // @spec UI-SCORE-ACTIVE-010, EVAL-ACTIVE-014
  it('adds the seconds of a write that failed with a final error back to the unsent count', async () => {
    const rejected = reply(422, {
      error: {
        code: 'VALIDATION_FAILED',
        message: 'Check the highlighted fields.',
        fields: { 'content.overallComment': 'Keep the overall comment free of patient identifiers.' },
        details: { requestId: 'req-validation-failed' },
      },
    });
    page = await openScoringForm({ hash: DRAFT_HASH, records: [neverSubmittedDraft()], actionResponders: { update: [rejected] } });

    await userInput();
    await seconds(10);
    await editComment('Asked all three needs questions.');
    await saveDraft();
    await userInput();
    await seconds(4);
    await editComment('Asked all three needs questions and confirmed the plan.');
    await saveDraft();

    const [failed, next] = updates();
    expect(failed.body.activeSeconds).toBe(10);
    expect(next.body.activeSeconds).toBe(14);
  });

  // @spec UI-SCORE-ACTIVE-011
  it('drops the seconds of a blocked write the user discards', async () => {
    page = await openScoringForm({
      hash: DRAFT_HASH,
      records: [neverSubmittedDraft()],
      actionResponders: { update: [replyError(503, 'STORE_WRITE_FAILED', 'The change could not be written. Try again.')] },
    });

    await userInput();
    await seconds(10);
    await editComment('Asked all three needs questions.');
    await saveDraft();
    await userInput();
    await seconds(7);
    await clickPanel('Discard');
    await editComment('Asked all three needs questions and confirmed the plan.');
    await saveDraft();

    const [discarded, next] = updates();
    expect(discarded.body.activeSeconds).toBe(10);
    expect(next.body).toMatchObject({ baseVersion: 7, activeSeconds: 7 });
    expect(idempotencyKey(next)).not.toBe(idempotencyKey(discarded));
  });
});

describe('dropping the unsent seconds', () => {
  // @spec UI-SCORE-ACTIVE-012, EVAL-ACTIVE-015
  it('drops them when the evaluation activeAttempt changes from one attempt to a different one', async () => {
    page = await openScoringForm({ hash: DRAFT_HASH, records: [neverSubmittedDraft()] });

    await userInput();
    await seconds(15);
    await page.replaceRecord(draftWithNewAttempt(8));
    await userInput();
    await seconds(4);
    await editComment('Asked all three needs questions.');
    await saveDraft();

    expect(updates()[0].body.activeSeconds).toBe(4);
  });

  // @spec UI-SCORE-ACTIVE-012, EVAL-ACTIVE-015
  it('drops them, and counts nothing, while the reader has lost both update and submit', async () => {
    page = await openScoringForm({ hash: DRAFT_HASH, records: [neverSubmittedDraft()] });

    await userInput();
    await seconds(15);
    await page.replaceRecord(neverSubmittedDraft({ version: 8, allowedActions: [] }));
    await userInput();
    await seconds(2);
    await page.replaceRecord(neverSubmittedDraft({ version: 9 }));
    await userInput();
    await seconds(4);
    await editComment('Asked all three needs questions.');
    await saveDraft();

    expect(updates()[0].body.activeSeconds).toBe(4);
  });

  // @spec UI-SCORE-ACTIVE-012, EVAL-ACTIVE-015
  it('drops them when the form instance ends: a new visit starts from zero', async () => {
    page = await openScoringForm({ hash: DRAFT_HASH, records: [neverSubmittedDraft()] });

    await userInput();
    await seconds(15);
    await page.navigateTo('#/work');
    await page.navigateTo(DRAFT_HASH);
    await userInput();
    await seconds(4);
    await editComment('Asked all three needs questions.');
    await saveDraft();

    expect(updates()[0].body).toMatchObject({ baseVersion: 7, activeSeconds: 4 });
  });

  // @spec UI-SCORE-ACTIVE-012, UI-SCORE-ACTIVE-013, EVAL-ACTIVE-015
  it('drops them when the page unloads and sends them by no beacon, separate request or browser storage', async () => {
    const sendBeacon = vi.fn(() => true);
    // jsdom has no sendBeacon; the stub is removed in afterEach.
    Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: sendBeacon });
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    page = await openScoringForm({ hash: DRAFT_HASH, records: [neverSubmittedDraft()] });

    await userInput();
    await seconds(8);
    await editComment('Asked all three needs questions.');
    await saveDraft();
    expect(updates()[0].body.activeSeconds).toBe(8);

    await userInput();
    await seconds(30);
    const before = page.fake.requests.length;
    await act(async () => {
      window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false }));
    });
    await setVisible(false);
    await seconds(2);

    expect(page.fake.requests.slice(before).filter((r) => isWrite(r) || hasActiveSeconds(r))).toEqual([]);
    expect(sendBeacon).not.toHaveBeenCalled();
    const stored = setItem.mock.calls.filter(([key, value]) => /active[-_ ]?(seconds|time)/i.test(`${key} ${value}`));
    expect(stored).toEqual([]);

    // The unloaded page's 30 seconds were dropped, not kept for a later save.
    await setVisible(true);
    await editComment('Asked all three needs questions and confirmed the plan.');
    await saveDraft();
    const [, after] = updates();
    expect(hasActiveSeconds(after)).toBe(false);

    const carriers = page.fake.requests.filter(hasActiveSeconds);
    expect(carriers.length).toBeGreaterThan(0);
    for (const request of carriers) {
      expect(request.method).toBe('POST');
      expect(request.path).toMatch(WRITE_WITH_ACTIVE_SECONDS);
    }
  });
});

describe('nothing on the page shows the count', () => {
  /** Every visible text of the page plus any timer semantics. */
  function pageText() {
    return document.body.textContent ?? '';
  }

  async function expectNoRunningCounter() {
    await userInput();
    await seconds(10);
    const first = pageText();
    for (let i = 0; i < 3; i += 1) {
      await userInput();
      await seconds(1);
      expect(pageText()).toBe(first);
    }
    expect(screen.queryAllByRole('timer')).toEqual([]);
    expect(document.querySelectorAll('[role="timer"]')).toHaveLength(0);
    expect(first).not.toMatch(/active (time|seconds|minutes)|time (on task|spent|working)|elapsed/i);
  }

  // @spec UI-SCORE-ACTIVE-003, EVAL-ACTIVE-016, UI-PAGE-ACTIVE-004
  it('shows no active-time counter or running timer on an own draft in score mode', async () => {
    page = await openScoringForm({ hash: DRAFT_HASH, records: [neverSubmittedDraft()] });
    await expectNoRunningCounter();
  });

  // @spec UI-SCORE-ACTIVE-003, EVAL-ACTIVE-016, UI-PAGE-ACTIVE-004
  it('shows no active-time counter or running timer on the New evaluation form', async () => {
    page = await openScoringForm({ hash: NEW_FORM_HASH });
    await expectNoRunningCounter();
  });
});
