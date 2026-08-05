// The active-time counter (scoring-form design, Active-Time Counter; EVAL
// Active-Time Measurement, methodKey visible_focused_input_60s): a pure
// state machine the host feeds with ticks, input, visibility, focus and the
// outcomes of its writes. The clock is each event's `nowMs`; nothing here
// reads a clock, sets a timer or stores anything. UI-PAGE's review, coaching
// and verification panels reuse it with their own stage types.

/** The most seconds one write carries (EVAL `activeSeconds` maximum). */
export const ACTIVE_SECONDS_CAP = 28_800;

/** A second counts only while the last input is less than this old. */
export const INPUT_WINDOW_MS = 60_000;

/**
 * A fresh counter.
 * @param {{ stageTypes: string[], visible: boolean, focused: boolean, counting: boolean }} options
 * @spec UI-SCORE-ACTIVE-002
 */
export function createActiveTime({ stageTypes, visible, focused, counting }) {
  return {
    unsent: 0,
    held: {},
    stageTypes: [...(stageTypes ?? [])],
    visible: Boolean(visible),
    focused: Boolean(focused),
    counting: Boolean(counting),
    lastInputMs: null,
    attemptId: null,
  };
}

function without(held, ref) {
  const next = { ...held };
  delete next[ref];
  return next;
}

/**
 * The counter after `event`; the input state is never changed.
 * @param {object} state from createActiveTime or a previous step
 * @param {{ type: string }} event
 * @returns {object}
 * @spec UI-SCORE-ACTIVE-001, UI-SCORE-ACTIVE-004, UI-SCORE-ACTIVE-007, UI-SCORE-ACTIVE-008, UI-SCORE-ACTIVE-009, UI-SCORE-ACTIVE-010, UI-SCORE-ACTIVE-011, UI-SCORE-ACTIVE-012, EVAL-ACTIVE-012, EVAL-ACTIVE-013, EVAL-ACTIVE-014, EVAL-ACTIVE-015, DATA-BUILD-022
 */
export function step(state, event) {
  const heldSeconds = state.held[event.ref] ?? 0;
  switch (event.type) {
    case 'tick': {
      const active =
        state.visible && state.focused && state.counting && state.lastInputMs !== null && event.nowMs - state.lastInputMs < INPUT_WINDOW_MS;
      return { ...state, unsent: state.unsent + (active ? 1 : 0) };
    }
    case 'input':
      return { ...state, lastInputMs: event.nowMs };
    case 'visibility':
      return { ...state, visible: Boolean(event.visible) };
    case 'focus':
      return { ...state, focused: Boolean(event.focused) };
    case 'counting':
      // Losing the stage actions drops what was counted for them.
      return event.counting ? { ...state, counting: true } : { ...state, counting: false, unsent: 0 };
    case 'attempt': {
      const id = event.attemptId ?? null;
      if (id === null) return { ...state };
      const changed = state.attemptId !== null && state.attemptId !== id;
      return { ...state, attemptId: id, unsent: changed ? 0 : state.unsent };
    }
    case 'send': {
      const carried = Math.min(state.unsent, ACTIVE_SECONDS_CAP);
      const held = carried > 0 ? { ...state.held, [event.ref]: carried } : { ...state.held };
      return { ...state, unsent: state.unsent - carried, held };
    }
    case 'succeeded': {
      const consumed = event.completesStage || state.stageTypes.includes(event.activeAttempt?.stageType);
      return { ...state, held: without(state.held, event.ref), unsent: state.unsent + (consumed ? 0 : heldSeconds) };
    }
    case 'blocked':
      return { ...state, held: { ...state.held } };
    case 'failed':
      return { ...state, held: without(state.held, event.ref), unsent: state.unsent + heldSeconds };
    case 'discarded':
      // The discarded write may have committed: undercount rather than overcount.
      return { ...state, held: without(state.held, event.ref) };
    case 'end':
      return { ...state, unsent: 0 };
    default:
      return { ...state };
  }
}
