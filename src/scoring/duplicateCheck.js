// The early duplicate check's timing (scoring-form design, Early duplicate
// check; EVAL Early duplicate check): once the form holds a complete
// duplicate key (program, Care Navigator, non-empty MRN, an encounter within
// its bounds) and 800 ms have passed since the last key change, it calls
// submitPreview with the form's content. One check at a time; a key change
// during a flight sends one more check for the latest key after it settles;
// a response for a key the form no longer holds is ignored; a failure is not
// repeated until the key changes; a match with the form's own ID is never
// shown, even from a check sent before the create returned. It collects nothing, sends no write and
// never carries activeSeconds. No React; the only I/O is the injected preview.

export const DUPLICATE_CHECK_DELAY_MS = 800;

/** The duplicate key of the form's values, or null while it is incomplete. */
function keyOf(input) {
  const mrn = typeof input.mrn === 'string' ? input.mrn.trim() : '';
  if (!input.programCode || !input.careNavigatorId || mrn === '' || !input.encounterLocal || !input.encounterValid) return null;
  return JSON.stringify([input.programCode, input.careNavigatorId, mrn, input.encounterLocal]);
}

/**
 * @param {{ preview: (request: object) => Promise<object>, onChange: (state: { matches: object[], failed: boolean }) => void }} options
 * @returns {{ update(input: object): void, getState(): { matches: object[], failed: boolean }, dispose(): void }}
 * @spec UI-SCORE-DUP-011, UI-SCORE-DUP-001, UI-SCORE-DUP-002, UI-SCORE-DUP-003, UI-SCORE-DUP-004, UI-SCORE-DUP-006, UI-SCORE-DUP-007, UI-SCORE-DUP-008, UI-SCORE-DUP-010, UI-SCORE-CALL-013, EVAL-DUP-007, EVAL-DUP-008, DATA-BUILD-022
 */
export function createDuplicateCheck({ preview, onChange }) {
  let latest = null;
  let currentKey = null;
  let sentKey = null;
  let timer = null;
  let inFlight = false;
  let due = false;
  let disposed = false;
  let view = { matches: [], failed: false };

  // The form's own record is never its duplicate (UI-SCORE-DUP-011).
  const others = (matches) => matches.filter((m) => !latest?.evaluationId || m?.id !== latest.evaluationId);
  const show = (next) => {
    view = { ...next, matches: others(next.matches) };
    onChange?.(view);
  };
  const stopTimer = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const schedule = () => {
    stopTimer();
    timer = setTimeout(fire, DUPLICATE_CHECK_DELAY_MS);
  };

  function send() {
    const key = currentKey;
    inFlight = true;
    sentKey = key;
    const request = latest.evaluationId
      ? { evaluationId: latest.evaluationId, contentPatch: latest.contentPatch }
      : { programCode: latest.programCode, contentPatch: latest.contentPatch };
    let pending;
    try {
      pending = Promise.resolve(preview(request));
    } catch (error) {
      pending = Promise.reject(error);
    }
    pending.then(
        (data) => settle(key, { matches: Array.isArray(data?.duplicateMatches) ? data.duplicateMatches : [], failed: false }),
        () => settle(key, { matches: [], failed: true }),
      );
  }

  function settle(key, outcome) {
    inFlight = false;
    if (disposed) return;
    if (key === currentKey) show(outcome);
    if (due && currentKey && latest?.active) {
      due = false;
      send();
    }
  }

  function fire() {
    timer = null;
    if (disposed || !currentKey || !latest?.active) return;
    if (inFlight) due = true;
    else send();
  }

  return {
    update(input) {
      if (disposed) return;
      latest = input;
      if (view.matches.length !== others(view.matches).length) show(view);
      const key = keyOf(input);
      if (key !== currentKey) {
        currentKey = key;
        due = false;
        stopTimer();
        if (view.matches.length > 0 || view.failed) show({ matches: [], failed: false });
        if (key && input.active) schedule();
      } else if (!input.active) {
        stopTimer();
      } else if (key && key !== sentKey && timer === null && !inFlight && !due) {
        // Back from the review step with a key never checked.
        schedule();
      }
    },
    getState() {
      return view;
    },
    dispose() {
      disposed = true;
      stopTimer();
    },
  };
}
