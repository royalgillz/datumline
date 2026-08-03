// Unit tests for the active-time counter, src/scoring/activeTime.js (build
// slice 4, sub-slice 4b, area B9): the pure state machine the scoring form
// keeps its active-second count in, reused by UI-PAGE's review, coaching and
// verification panels in slices 5 and 6. It counts a second only while the
// document is visible, the window has focus and the user's last input was
// less than 60 seconds earlier; it moves up to 28,800 unsent whole seconds
// into a write when the write is sent, follows that write's outcome, and
// drops its unsent seconds on unload, instance end, attempt change or lost
// stage actions.
//
// Staged under tests/_pending/unit/scoring/; the 4b pre-flight moves it
// unchanged to tests/unit/scoring/, so the import below is relative to that
// final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/scoring-form/scoring-form-design.md (Active-Time
// Counter: Module, When the form counts, Sending, Outcomes, Discarding;
// Decisions: Active-time counting, Active seconds after Discard) and
// docs/intent/evaluation-workflow/evaluation-workflow-design.md
// (Active-Time Measurement, methodKey visible_focused_input_60s).
//
// Partial in slice 4: EVAL-ACTIVE-012, EVAL-ACTIVE-013, EVAL-ACTIVE-014 and
// EVAL-ACTIVE-015 (the review decision, coaching and verification panels
// reuse this module in slices 5 and 6).
//
// Module contract under test (the build follows it):
//   ACTIVE_SECONDS_CAP = 28800     the most seconds one write carries
//   INPUT_WINDOW_MS = 60000        the input window
//   createActiveTime({ stageTypes, visible, focused, counting })
//     -> state, a plain object never mutated afterwards:
//        state.unsent  whole seconds counted and not yet carried by a write
//        state.held    { [ref]: seconds } carried by a write in flight or blocked
//     stageTypes  the surface's stage types (the scoring form:
//                 ['qas_submission', 'qas_rework'])
//     visible     document.visibilityState === 'visible' at creation
//     focused     document.hasFocus() at creation
//     counting    the surface offers its stage actions (the scoring form: an
//                 uncreated New evaluation form, or score mode with `update`
//                 or `submit` in allowedActions)
//   step(state, event) -> next state, pure: no I/O, no clock read, no
//     randomness, inputs untouched. The clock is the `nowMs` of the events.
//     { type: 'tick', nowMs }          the host's once-a-second tick: counts
//                                      one second when, at nowMs, the
//                                      document is visible, the window has
//                                      focus, counting is on and the last
//                                      input was less than 60,000 ms earlier
//                                      (no input yet: nothing counts)
//     { type: 'input', nowMs }         a key, pointer, wheel, touch or text
//                                      input on the page
//     { type: 'visibility', visible, nowMs }
//     { type: 'focus', focused, nowMs }
//     { type: 'counting', counting, nowMs }  false (the stage actions are
//                                      lost) stops counting and drops the
//                                      unsent seconds
//     { type: 'attempt', attemptId }   the record's activeAttempt?.attemptId
//                                      (null when none); a change from one
//                                      attempt to a different one drops the
//                                      unsent seconds
//     { type: 'send', ref }            a create, update or submit is sent:
//                                      moves min(unsent, 28800) into
//                                      held[ref] (nothing when unsent is 0;
//                                      the host then omits activeSeconds)
//     { type: 'succeeded', ref, completesStage, activeAttempt }
//                                      a 2xx; completesStage is true for a
//                                      submit or create with submit;
//                                      activeAttempt is the returned record's
//     { type: 'blocked', ref }         a retryable failure: held[ref] stays
//                                      for Retry to resend
//     { type: 'failed', ref }          a final failure
//     { type: 'discarded', ref }       Discard on the blocked write
//     { type: 'end' }                  the page unloads or the instance ends
//
// Vitest project 'ui'. Test data only: every ID is fictional.

import { afterEach, describe, expect, it, vi } from 'vitest';

import { ACTIVE_SECONDS_CAP, createActiveTime, INPUT_WINDOW_MS, step } from '../../../src/scoring/activeTime.js';
import { deepFreeze } from '../../helpers/server/eval-domain-fixtures.js';

const SCORING_STAGES = Object.freeze(['qas_submission', 'qas_rework']);
const ATT_ONE = 'ATT-01JA4M3Z8K0000000000000001';
const ATT_TWO = 'ATT-01JA4M3Z8K0000000000000002';
const T0 = Date.parse('2026-10-08T16:00:00.000Z');

/** A scoring-form counter: visible, focused and counting unless a test says otherwise. */
function counter(overrides = {}) {
  return createActiveTime({ stageTypes: SCORING_STAGES, visible: true, focused: true, counting: true, ...overrides });
}

/** Apply `events` in order. */
function run(state, ...events) {
  return events.reduce((current, event) => step(current, event), state);
}

/** One tick per second from `fromS` to `toS` seconds after T0, inclusive. */
function ticks(fromS, toS) {
  const out = [];
  for (let s = fromS; s <= toS; s += 1) out.push({ type: 'tick', nowMs: T0 + s * 1000 });
  return out;
}

const input = (s) => ({ type: 'input', nowMs: T0 + s * 1000 });
const held = (state, ref) => state.held?.[ref] ?? 0;
const attempt = (stageType, attemptId = ATT_ONE) => ({ attemptId, stageType });

/** A counter that has counted `seconds` unsent seconds (input at 0.5 s, then one tick per second). */
function counted(seconds, overrides = {}) {
  if (seconds === 0) return counter(overrides);
  return run(counter(overrides), { type: 'input', nowMs: T0 + 500 }, ...ticks(1, seconds));
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the module', () => {
  // @spec UI-SCORE-ACTIVE-002
  it('exports the cap of 28,800 seconds per write and the 60-second input window', () => {
    expect(ACTIVE_SECONDS_CAP).toBe(28_800);
    expect(INPUT_WINDOW_MS).toBe(60_000);
  });

  // @spec UI-SCORE-ACTIVE-002
  it('is a pure state machine: frozen inputs, no clock read, no request, timer or storage', () => {
    const now = vi.spyOn(Date, 'now');
    const perf = vi.spyOn(performance, 'now');
    const timeout = vi.spyOn(globalThis, 'setTimeout');
    const interval = vi.spyOn(globalThis, 'setInterval');
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const setItem = vi.spyOn(Storage.prototype, 'setItem');

    const start = deepFreeze(counter());
    const events = [input(0), ...ticks(1, 5), { type: 'send', ref: 'w1' }, { type: 'failed', ref: 'w1' }].map(deepFreeze);
    const snapshot = structuredClone(start);
    let state = start;
    for (const event of events) {
      const next = step(state, event);
      expect(next).not.toBe(state);
      state = deepFreeze(next);
    }

    expect(start).toEqual(snapshot);
    expect(state.unsent).toBe(5);
    expect(structuredClone(state)).toEqual(state);
    expect(now).not.toHaveBeenCalled();
    expect(perf).not.toHaveBeenCalled();
    expect(timeout).not.toHaveBeenCalled();
    expect(interval).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(setItem).not.toHaveBeenCalled();
  });

  // @spec UI-SCORE-ACTIVE-002
  it('starts with no unsent and no held seconds', () => {
    const state = counter();
    expect(state.unsent).toBe(0);
    expect(Object.values(state.held ?? {}).reduce((a, b) => a + b, 0)).toBe(0);
  });
});

describe('when a second counts', () => {
  // @spec UI-SCORE-ACTIVE-001, EVAL-ACTIVE-012
  it('counts one second per tick while visible, focused, counting and within 60 s of the last input', () => {
    const state = run(counter(), input(0), ...ticks(1, 30));
    expect(state.unsent).toBe(30);
  });

  // @spec UI-SCORE-ACTIVE-001, EVAL-ACTIVE-012
  it('counts nothing before the first input', () => {
    const state = run(counter(), ...ticks(1, 30));
    expect(state.unsent).toBe(0);
  });

  // @spec UI-SCORE-ACTIVE-001, EVAL-ACTIVE-012
  it('stops counting once the last input is 60 seconds old and resumes on the next input', () => {
    const afterWindow = run(counter(), { type: 'input', nowMs: T0 + 500 }, ...ticks(1, 120));
    // Ticks at 1 s to 60 s are less than 60 s after the input at 0.5 s; from 61 s they are not.
    expect(afterWindow.unsent).toBe(60);

    const resumed = run(afterWindow, input(120), ...ticks(121, 130));
    expect(resumed.unsent).toBe(70);
  });

  // @spec UI-SCORE-ACTIVE-001, EVAL-ACTIVE-012
  it('counts nothing while the document is hidden, and counts again once it is visible', () => {
    const state = run(
      counter(),
      input(0),
      ...ticks(1, 10),
      { type: 'visibility', visible: false, nowMs: T0 + 10_000 },
      ...ticks(11, 20),
      { type: 'visibility', visible: true, nowMs: T0 + 20_000 },
      ...ticks(21, 25),
    );
    expect(state.unsent).toBe(15);
  });

  // @spec UI-SCORE-ACTIVE-001, EVAL-ACTIVE-012
  it('counts nothing while the window does not have focus, and counts again once it has', () => {
    const state = run(
      counter(),
      input(0),
      ...ticks(1, 10),
      { type: 'focus', focused: false, nowMs: T0 + 10_000 },
      ...ticks(11, 20),
      { type: 'focus', focused: true, nowMs: T0 + 20_000 },
      ...ticks(21, 25),
    );
    expect(state.unsent).toBe(15);
  });

  // @spec UI-SCORE-ACTIVE-001, EVAL-ACTIVE-012
  it('takes the visibility and focus it starts with from createActiveTime', () => {
    expect(run(counter({ visible: false }), input(0), ...ticks(1, 10)).unsent).toBe(0);
    expect(run(counter({ focused: false }), input(0), ...ticks(1, 10)).unsent).toBe(0);
  });

  // @spec UI-SCORE-ACTIVE-001, EVAL-ACTIVE-012
  it('counts nothing while the surface does not offer its stage actions', () => {
    expect(run(counter({ counting: false }), input(0), ...ticks(1, 10)).unsent).toBe(0);
  });

  // @spec UI-SCORE-ACTIVE-001
  it('counts whole seconds only', () => {
    const state = run(counter(), input(0), ...ticks(1, 7));
    expect(Number.isInteger(state.unsent)).toBe(true);
    expect(state.unsent).toBe(7);
  });
});

describe('sending', () => {
  // @spec UI-SCORE-ACTIVE-004, EVAL-ACTIVE-013
  it('moves every unsent second into the sent write when there are no more than 28,800', () => {
    const state = step(counted(42), { type: 'send', ref: 'w1' });
    expect(held(state, 'w1')).toBe(42);
    expect(state.unsent).toBe(0);
  });

  // @spec UI-SCORE-ACTIVE-004
  it('moves at most 28,800 seconds into one write and keeps the remainder unsent', () => {
    // 28,850 seconds of work: an input every 30 s keeps the window open.
    let state = counter();
    for (let s = 0; s < 28_850; s += 30) {
      state = run(state, input(s), ...ticks(s + 1, s + 30));
    }
    expect(state.unsent).toBe(28_860);

    state = step(state, { type: 'send', ref: 'w1' });
    expect(held(state, 'w1')).toBe(28_800);
    expect(state.unsent).toBe(60);

    state = step(state, { type: 'succeeded', ref: 'w1', completesStage: false, activeAttempt: attempt('qas_submission') });
    state = step(state, { type: 'send', ref: 'w2' });
    expect(held(state, 'w2')).toBe(60);
    expect(state.unsent).toBe(0);
  });

  // @spec UI-SCORE-ACTIVE-004
  it('carries nothing when no second is unsent', () => {
    const state = step(counter(), { type: 'send', ref: 'w1' });
    expect(held(state, 'w1')).toBe(0);
    expect(state.unsent).toBe(0);
  });

  // @spec UI-SCORE-ACTIVE-004, EVAL-ACTIVE-013
  it('keeps counting into the unsent count while a write is in flight', () => {
    let state = step(counted(10), { type: 'send', ref: 'w1' });
    state = run(state, input(11), ...ticks(12, 16));
    expect(held(state, 'w1')).toBe(10);
    expect(state.unsent).toBe(5);
  });
});

describe('the outcome of a write', () => {
  // @spec UI-SCORE-ACTIVE-007, EVAL-ACTIVE-014
  it('drops the seconds a 2xx submit or create with submit carried', () => {
    let state = step(counted(20), { type: 'send', ref: 'submit' });
    state = step(state, { type: 'succeeded', ref: 'submit', completesStage: true, activeAttempt: attempt('qa_lead_review', ATT_TWO) });
    expect(held(state, 'submit')).toBe(0);
    expect(state.unsent).toBe(0);
  });

  // @spec UI-SCORE-ACTIVE-008, EVAL-ACTIVE-014
  it('drops the seconds a 2xx update or create carried when the returned activeAttempt is qas_submission or qas_rework', () => {
    for (const stageType of SCORING_STAGES) {
      let state = step(counted(20), { type: 'send', ref: 'save' });
      state = step(state, { type: 'succeeded', ref: 'save', completesStage: false, activeAttempt: attempt(stageType) });
      expect(held(state, 'save'), stageType).toBe(0);
      expect(state.unsent, stageType).toBe(0);
    }
  });

  // @spec UI-SCORE-ACTIVE-008, EVAL-ACTIVE-014
  it('adds the seconds back to the unsent count when a 2xx update or create returns no activeAttempt', () => {
    let state = step(counted(20), { type: 'send', ref: 'save' });
    state = run(state, input(21), ...ticks(22, 24));
    state = step(state, { type: 'succeeded', ref: 'save', completesStage: false, activeAttempt: null });
    expect(held(state, 'save')).toBe(0);
    expect(state.unsent).toBe(23);
  });

  // @spec EVAL-ACTIVE-014
  it('adds the seconds back when the returned activeAttempt is not of the surface stage, and drops them when it is', () => {
    let scoring = step(counted(9), { type: 'send', ref: 'save' });
    scoring = step(scoring, { type: 'succeeded', ref: 'save', completesStage: false, activeAttempt: attempt('qa_lead_review') });
    expect(scoring.unsent).toBe(9);

    let review = step(counted(9, { stageTypes: ['qa_lead_review'] }), { type: 'send', ref: 'decide' });
    review = step(review, { type: 'succeeded', ref: 'decide', completesStage: false, activeAttempt: attempt('qa_lead_review') });
    expect(review.unsent).toBe(0);
  });

  // @spec UI-SCORE-ACTIVE-009, EVAL-ACTIVE-013, EVAL-ACTIVE-014
  it('holds the seconds of a write blocked by a retryable failure apart from the unsent count, so Retry resends exactly those', () => {
    let state = step(counted(12), { type: 'send', ref: 'save' });
    state = step(state, { type: 'blocked', ref: 'save' });
    state = run(state, input(13), ...ticks(14, 20));
    expect(held(state, 'save')).toBe(12);
    expect(state.unsent).toBe(7);

    // A second block (the Retry met another retryable failure) still holds the same seconds.
    state = step(state, { type: 'blocked', ref: 'save' });
    expect(held(state, 'save')).toBe(12);
    expect(state.unsent).toBe(7);

    state = step(state, { type: 'succeeded', ref: 'save', completesStage: false, activeAttempt: attempt('qas_submission') });
    expect(held(state, 'save')).toBe(0);
    expect(state.unsent).toBe(7);
  });

  // @spec UI-SCORE-ACTIVE-010, EVAL-ACTIVE-014
  it('adds the seconds of a write that failed with a final error back to the unsent count', () => {
    let state = step(counted(12), { type: 'send', ref: 'save' });
    state = run(state, input(13), ...ticks(14, 16));
    state = step(state, { type: 'failed', ref: 'save' });
    expect(held(state, 'save')).toBe(0);
    expect(state.unsent).toBe(15);
  });

  // @spec UI-SCORE-ACTIVE-010
  it('adds back the seconds of a blocked write whose Retry then failed with a final error', () => {
    let state = step(counted(12), { type: 'send', ref: 'save' });
    state = run(state, { type: 'blocked', ref: 'save' }, { type: 'failed', ref: 'save' });
    expect(held(state, 'save')).toBe(0);
    expect(state.unsent).toBe(12);
  });

  // @spec UI-SCORE-ACTIVE-011
  it('drops the seconds of a blocked write the user discards and keeps the unsent count', () => {
    let state = step(counted(12), { type: 'send', ref: 'save' });
    state = step(state, { type: 'blocked', ref: 'save' });
    state = run(state, input(13), ...ticks(14, 17));
    state = step(state, { type: 'discarded', ref: 'save' });
    expect(held(state, 'save')).toBe(0);
    expect(state.unsent).toBe(4);
  });
});

describe('dropping the unsent seconds', () => {
  // @spec UI-SCORE-ACTIVE-012, EVAL-ACTIVE-015
  it('drops them when the page unloads or the form instance ends', () => {
    expect(step(counted(30), { type: 'end' }).unsent).toBe(0);
  });

  // @spec UI-SCORE-ACTIVE-012, EVAL-ACTIVE-015
  it('drops them when activeAttempt.attemptId changes from one attempt to a different one', () => {
    let state = step(counted(0), { type: 'attempt', attemptId: ATT_ONE });
    state = run(state, input(0), ...ticks(1, 30));
    expect(state.unsent).toBe(30);
    state = step(state, { type: 'attempt', attemptId: ATT_TWO });
    expect(state.unsent).toBe(0);

    state = run(state, input(31), ...ticks(32, 35));
    expect(state.unsent).toBe(4);
  });

  // @spec UI-SCORE-ACTIVE-012, EVAL-ACTIVE-015
  it('keeps them when the record first gets an attempt or keeps the same one', () => {
    let state = step(counted(0), { type: 'attempt', attemptId: null });
    state = run(state, input(0), ...ticks(1, 20));
    state = step(state, { type: 'attempt', attemptId: ATT_ONE });
    expect(state.unsent).toBe(20);
    state = step(state, { type: 'attempt', attemptId: ATT_ONE });
    expect(state.unsent).toBe(20);
  });

  // @spec UI-SCORE-ACTIVE-012, EVAL-ACTIVE-015
  it('drops them and stops counting when the reader loses both update and submit', () => {
    let state = step(counted(30), { type: 'counting', counting: false, nowMs: T0 + 30_000 });
    expect(state.unsent).toBe(0);
    state = run(state, input(31), ...ticks(32, 40));
    expect(state.unsent).toBe(0);

    state = step(state, { type: 'counting', counting: true, nowMs: T0 + 40_000 });
    state = run(state, input(40), ...ticks(41, 43));
    expect(state.unsent).toBe(3);
  });
});
