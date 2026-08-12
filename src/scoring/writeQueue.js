// The scoring form's write queue (scoring-form design, Write Queue rules 1 to
// 7; EVAL Saving content: the patch): a pure single-flight state machine, one
// per form instance. It holds the confirmed state, sends at most one write at
// a time, coalesces triggers (save before submit), computes each patch at
// send time over EVAL's allowed patch paths, sends the create first and never
// a second one, blocks on a retryable failure or a 401 until Retry or
// Discard, and drops its pending triggers on a final failure. The host sends
// each `send` command as a DATA intent and feeds the outcome back.

const CREATE_PATH = '/api/evaluations';
const TOP_FIELDS = Object.freeze(['careNavigatorId', 'mrn', 'encounterTypeId', 'encounterLocal', 'sourceReference', 'overallComment']);
const RESULT_FIELDS = Object.freeze(['rating', 'comment', 'commentSnippet', 'evidenceTimestamp', 'naJustification']);
const FLAG_FIELDS = Object.freeze(['evidenceTimestamp', 'comment', 'commentSnippet']);
const NO_PENDING = Object.freeze({ save: false, submit: null });

const actionPath = (id, action) => `/api/evaluations/${id}/actions/${action}`;
const value = (v) => v ?? null;
const same = (a, b) => JSON.stringify(value(a)) === JSON.stringify(value(b));
const isEmpty = (o) => Object.keys(o).length === 0;

/** The allowed fields of `source`, absent ones as null. */
function pick(source, fields) {
  const out = {};
  for (const field of fields) out[field] = value(source?.[field]);
  return out;
}

/** The changed allowed fields of `mine` against `base`. */
function diffFields(mine, base, fields) {
  const out = {};
  for (const field of fields) if (!same(mine?.[field], base?.[field])) out[field] = value(mine?.[field]);
  return out;
}

/**
 * The whole content over EVAL's allowed paths: the content of a create.
 * @spec UI-SCORE-QUEUE-036
 */
function createContent(content) {
  const out = pick(content, TOP_FIELDS);
  out.results = {};
  for (const [code, result] of Object.entries(content?.results ?? {})) out.results[code] = pick(result, RESULT_FIELDS);
  out.flags = {};
  for (const [code, flag] of Object.entries(content?.flags ?? {})) out.flags[code] = flag ? pick(flag, FLAG_FIELDS) : null;
  return out;
}

/**
 * The patch from `base` to `mine` over EVAL's allowed paths: a cleared value
 * is an explicit null, a deselected flag is `flags.<code>: null`.
 * @spec UI-SCORE-QUEUE-010, UI-SCORE-QUEUE-011, UI-SCORE-QUEUE-012, UI-SCORE-SNIP-010
 */
function contentPatch(mine, base) {
  const patch = diffFields(mine, base, TOP_FIELDS);
  const results = {};
  for (const code of new Set([...Object.keys(mine?.results ?? {}), ...Object.keys(base?.results ?? {})])) {
    const changed = diffFields(mine?.results?.[code], base?.results?.[code], RESULT_FIELDS);
    if (!isEmpty(changed)) results[code] = changed;
  }
  if (!isEmpty(results)) patch.results = results;
  const flags = {};
  for (const code of new Set([...Object.keys(mine?.flags ?? {}), ...Object.keys(base?.flags ?? {})])) {
    const now = mine?.flags?.[code] ?? null;
    const before = base?.flags?.[code] ?? null;
    if (!now) {
      if (before) flags[code] = null;
    } else if (!before) {
      flags[code] = pick(now, FLAG_FIELDS);
    } else {
      const changed = diffFields(now, before, FLAG_FIELDS);
      if (!isEmpty(changed)) flags[code] = changed;
    }
  }
  if (!isEmpty(flags)) patch.flags = flags;
  return patch;
}

/** The defined submit fields; a create carries no breach (it has no attempt to breach). */
function submitFields(fields, forCreate) {
  const out = {};
  for (const [key, v] of Object.entries(fields ?? {})) {
    if (v !== undefined && !(forCreate && key === 'breach')) out[key] = v;
  }
  return out;
}

/**
 * A queue for one form instance.
 * @param {{ id?: string|null, version?: number|null, content: object, encounterFirstEnteredAtIso?: string|null }} loaded
 * @spec UI-SCORE-QUEUE-001, UI-SCORE-QUEUE-003
 */
export function createWriteQueue({ id = null, version = null, content, encounterFirstEnteredAtIso = null }) {
  return {
    confirmed: { id, version, content },
    inFlight: null,
    pending: NO_PENDING,
    blocked: null,
    failure: null,
    encounterFirstEnteredAtIso,
    startSaveQueued: false,
    forceSave: false,
  };
}

/**
 * Whether a sent or in-flight request completes the QAS stage: a `submit`, or
 * a create carrying `submit: true`. The host hands this to the active-time
 * counter with the request's 2xx, since a submit's response carries the next
 * stage's attempt or none.
 * @spec UI-SCORE-ACTIVE-007
 */
export function completesStage(request) {
  return request?.action === 'submit' || (request?.action === 'create' && request.body?.submit === true);
}

/** Sends the next pending trigger when nothing is in flight or blocked. */
function pump(state, form) {
  if (state.inFlight || state.blocked) return { state, command: null };
  const { confirmed, pending } = state;
  let send = null;
  let rest = pending;
  let forceSave = state.forceSave;

  if (confirmed.id === null) {
    if ((pending.save || pending.submit) && form?.programCode) {
      const body = { programCode: form.programCode, content: createContent(form.content) };
      if (pending.submit) Object.assign(body, { submit: true }, submitFields(pending.submit, true));
      send = { action: 'create', path: CREATE_PATH, body };
    }
    rest = NO_PENDING;
    forceSave = false;
  } else {
    if (pending.save) {
      const patch = contentPatch(form?.content, confirmed.content);
      rest = { ...pending, save: false };
      if (!isEmpty(patch) || forceSave) send = { action: 'update', path: actionPath(confirmed.id, 'update'), body: { baseVersion: confirmed.version, content: patch } };
      forceSave = false;
    }
    if (!send && rest.submit) {
      // The submit's own fields win: it carries its preview's baseVersion when it has one (UI-SCORE-SUBMIT-001).
      send = { action: 'submit', path: actionPath(confirmed.id, 'submit'), body: { baseVersion: confirmed.version, ...submitFields(rest.submit, false) } };
      rest = NO_PENDING;
    }
  }

  const next = { ...state, pending: rest, forceSave };
  if (!send) return { state: next, command: null };
  return {
    state: { ...next, inFlight: send, failure: null },
    command: { type: 'send', ...send, entityRef: { collection: 'evaluations', id: confirmed.id } },
  };
}

/**
 * The queue after `event`, with the command the host carries out (null, a
 * `send` to submit as a new intent, or a `retry` of the blocked key). Pure.
 * @param {object} state
 * @param {{ type: string }} event
 * @returns {{ state: object, command: object|null }}
 * @spec UI-SCORE-QUEUE-002, UI-SCORE-QUEUE-004, UI-SCORE-QUEUE-005, UI-SCORE-QUEUE-006, UI-SCORE-QUEUE-007, UI-SCORE-QUEUE-008, UI-SCORE-QUEUE-009, UI-SCORE-QUEUE-013, UI-SCORE-QUEUE-014, UI-SCORE-QUEUE-015, UI-SCORE-QUEUE-016, UI-SCORE-QUEUE-017, UI-SCORE-QUEUE-018, UI-SCORE-QUEUE-019, UI-SCORE-QUEUE-020, UI-SCORE-QUEUE-021, UI-SCORE-QUEUE-022, UI-SCORE-QUEUE-023, UI-SCORE-QUEUE-024, UI-SCORE-QUEUE-025, UI-SCORE-QUEUE-026, UI-SCORE-QUEUE-027, UI-SCORE-QUEUE-028, UI-SCORE-QUEUE-029, UI-SCORE-QUEUE-030, UI-SCORE-QUEUE-031, UI-SCORE-QUEUE-032, UI-SCORE-QUEUE-033, UI-SCORE-QUEUE-035, UI-SCORE-QUEUE-036, UI-SCORE-LIFE-031
 * @spec EVAL-CREATE-004, EVAL-CREATE-005, EVAL-CREATE-006, EVAL-CREATE-007, EVAL-CREATE-009, EVAL-CREATE-012, EVAL-CREATE-013, EVAL-CREATE-014, EVAL-CREATE-015, EVAL-CREATE-016, EVAL-CREATE-022, EVAL-FORM-006, EVAL-FORM-007, EVAL-DRIFT-008
 */
export function transition(state, event) {
  switch (event.type) {
    case 'edit': {
      // The start save: the first time the form holds a program and a valid encounter, once.
      const { form } = event;
      if (state.startSaveQueued || state.encounterFirstEnteredAtIso || !form?.programCode || !form.encounterValid) return { state, command: null };
      return pump({ ...state, startSaveQueued: true, pending: { ...state.pending, save: true } }, form);
    }
    case 'save':
      return pump({ ...state, pending: { ...state.pending, save: true }, forceSave: state.forceSave || event.force === true }, event.form);
    case 'submit':
      return pump({ ...state, pending: { ...state.pending, submit: { ...event.fields } } }, event.form);
    case 'succeeded': {
      const { record } = event;
      const next = {
        ...state,
        confirmed: { id: record.id, version: record.version, content: record.content },
        encounterFirstEnteredAtIso: record.encounterFirstEnteredAtIso ?? state.encounterFirstEnteredAtIso,
        inFlight: null,
        blocked: null,
      };
      return pump(next, event.form);
    }
    case 'failed': {
      const { error } = event;
      const sent = state.inFlight;
      if (!sent) return { state, command: null };
      // A retryable failure or a 401 may have committed or may be sent again as the same user: keep the intent.
      // The queue branches on the code only (UI-PAGE-ERR-001); a 401 always carries UNAUTHENTICATED.
      if (error?.retryable || error?.code === 'UNAUTHENTICATED') {
        return { state: { ...state, inFlight: null, blocked: { key: event.key, action: sent.action, path: sent.path, body: sent.body, error } }, command: null };
      }
      const failure = {
        action: sent.action,
        code: error?.code ?? null,
        status: error?.status ?? null,
        message: error?.message ?? null,
        fields: error?.fields ?? {},
        requestId: error?.requestId ?? null,
        latest: error?.details?.latest ?? null,
      };
      return { state: { ...state, inFlight: null, failure, pending: NO_PENDING, forceSave: false }, command: null };
    }
    case 'retry': {
      const { blocked } = state;
      if (!blocked) return { state, command: null };
      return {
        state: { ...state, blocked: null, failure: null, inFlight: { action: blocked.action, path: blocked.path, body: blocked.body } },
        command: { type: 'retry', key: blocked.key },
      };
    }
    case 'rebase': {
      // An applied conflict merge: the latest record becomes the confirmed state, so the next save is a new
      // intent on its version. @spec UI-SCORE-MERGE-011, UI-SCORE-MERGE-013
      if (state.inFlight) return { state, command: null };
      const { record } = event;
      return { state: { ...state, confirmed: { id: record.id, version: record.version, content: record.content }, failure: null }, command: null };
    }
    case 'discard': {
      // A blocked create offers no Discard: only Retry settles it, so no second create can follow.
      if (!state.blocked || state.blocked.action === 'create') return { state, command: null };
      // Triggers held behind the discarded write go with it; the form stays dirty and the next trigger starts afresh.
      return { state: { ...state, blocked: null, pending: NO_PENDING, forceSave: false }, command: null };
    }
    default:
      return { state, command: null };
  }
}
