// Unit tests for the scoring form write queue, src/scoring/writeQueue.js
// (sub-slice 4b, area B2): a pure state machine, one per form instance, that
// holds the confirmed state, sends at most one write at a time, coalesces
// triggers (save before submit), computes each patch at send time over EVAL's
// patch paths, sends the create first and never a second one, blocks on a
// retryable failure until Retry or Discard, and stops on a final failure.
//
// Staged under tests/_pending/unit/scoring/; the 4b pre-flight moves it
// unchanged to tests/unit/scoring/, so the imports below are relative to that
// final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/scoring-form/scoring-form-design.md (Write Queue
// rules 1 to 6, Lifecycle in the Form: the start save),
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (create,
// update and submit bodies; Saving content: the patch, an explicit null
// clears, `flags.<code>: null` deselects; `encounterFirstEnteredAtIso`) and
// docs/research/slice4/decisions-4.md G60 (every write is one DATA intent
// whose key the intent layer owns) and G82 (401 keeps the intent blocked).
//
// Module contract under test (the build follows it):
//   createWriteQueue({ id = null, version = null, content, encounterFirstEnteredAtIso = null })
//     -> state, a plain object never mutated afterwards:
//        state.confirmed  { id, version, content }
//        state.inFlight   null | { action, path, body }
//        state.pending    { save: boolean, submit: null | fields }
//        state.blocked    null | { key, action, path, body, error }
//        state.failure    null | { action, code, status, message, fields, requestId, latest }
//                         (the last final failure, cleared when the next write is
//                         sent; `latest` is details.latest of a 409
//                         STALE_VERSION, the merge's theirs)
//   transition(state, event) -> { state, command }, pure: no I/O, no clock, no
//     randomness, inputs untouched.
//     command: null
//       | { type: 'send', action: 'create' | 'update' | 'submit', path, body, entityRef }
//         (the host sends it with intents.submit, which gives it a new key)
//       | { type: 'retry', key } (the host calls intents.retry(key): same key, same body)
//     events (form = { programCode, content, encounterValid }):
//       { type: 'edit', form }            every change of the form (start save check)
//       { type: 'save', form }            Save draft (button or Ctrl+S)
//       { type: 'submit', form, fields }  fields { configRevision, breach?, duplicateAcknowledgement? }
//       { type: 'succeeded', key, record, form }  a 2xx; record is the response `data`
//       { type: 'failed', key, error, form }      error { status, code, message, retryable, fields, requestId, details }
//       { type: 'retry' }
//       { type: 'discard', form }
//
// Keys: the intent layer generates each key (src/data/intents.js submit) and
// resends it on retry; the queue only remembers the key of a blocked intent.
// New keys per update, submit and create intent are verified end to end, on
// the request headers, in ScoringForm-save.test.jsx.
//
// Vitest project 'ui'. Test data only: every name, ID and MRN is fictional.

import { afterEach, describe, expect, it, vi } from 'vitest';

import { completesStage, createWriteQueue, transition } from '../../../src/scoring/writeQueue.js';
import { deepFreeze, result, selectedFlag, validContent } from '../../helpers/server/eval-domain-fixtures.js';

const EV_ID = 'EV-1034';
const NEW_ID = 'EV-1040';
const CREATE_PATH = '/api/evaluations';
const actionPath = (id, action) => `/api/evaluations/${id}/actions/${action}`;
const FIELDS = Object.freeze({ configRevision: 'cfg-5b2d90e4a17c3f68' });
const STARTED_ISO = '2026-10-08T13:00:00.000Z';
const KEY_A = 'a6f1c2d0-1b2c-4d3e-8f40-0a1b2c3d4e5f';
const KEY_B = 'b7e2d3c1-2c3d-4e5f-9a51-1b2c3d4e5f60';

/** A draft's stored content: L1 5, L2 4 with a comment, RF-04 selected with evidence. */
function draftContent() {
  return validContent({
    results: { L1: result(5), L2: result(4, { comment: 'Asked two of the three questions.' }) },
    flags: { 'RF-04': selectedFlag('RF-04', { evidenceTimestamp: '02:10' }) },
    overallComment: null,
  });
}

/** A copy of `content` with `edit(copy)` applied. */
function edited(content, edit) {
  const copy = structuredClone(content);
  edit(copy);
  return copy;
}

/** The form as the queue sees it; the encounter counts as valid when one is entered unless a test says otherwise. */
const form = (content, extra = {}) => ({ programCode: 'HAVEN', content, encounterValid: Boolean(content.encounterLocal), ...extra });

/** A blank new form's content: nothing entered yet. */
function blankContent() {
  return {
    careNavigatorId: null,
    mrn: null,
    encounterTypeId: null,
    encounterLocal: null,
    sourceReference: null,
    results: {},
    flags: {},
    overallComment: null,
  };
}

function draftQueue(overrides = {}) {
  return createWriteQueue({ id: EV_ID, version: 7, content: draftContent(), encounterFirstEnteredAtIso: STARTED_ISO, ...overrides });
}

function newQueue() {
  return createWriteQueue({ content: blankContent() });
}

/** The record a 2xx returns: `content` as stored, at `version`. */
function record(content, version, id = EV_ID, extra = {}) {
  return { id, version, status: 'draft', programCode: 'HAVEN', content, encounterFirstEnteredAtIso: STARTED_ISO, ...extra };
}

/** Apply `events` in order; returns the final state and every command, in order. */
function run(state, ...events) {
  const commands = [];
  let current = state;
  for (const event of events) {
    const out = transition(current, event);
    current = out.state;
    commands.push(out.command);
  }
  return { state: current, commands, last: commands[commands.length - 1] };
}

const ERRORS = Object.freeze({
  network: { status: 0, code: 'NETWORK_ERROR', message: 'Groundline could not be reached.', retryable: true, fields: {}, requestId: null, details: {} },
  timeout: { status: 0, code: 'REQUEST_TIMEOUT', message: 'The request timed out.', retryable: true, fields: {}, requestId: null, details: {} },
  unavailable: {
    status: 503,
    code: 'STORE_WRITE_FAILED',
    message: 'The change could not be written. Try again.',
    retryable: true,
    fields: {},
    requestId: 'req-store-write-failed',
    details: { requestId: 'req-store-write-failed' },
  },
  inProgress: {
    status: 409,
    code: 'REQUEST_IN_PROGRESS',
    message: 'This change is still being saved.',
    retryable: true,
    fields: {},
    requestId: 'req-request-in-progress',
    details: { requestId: 'req-request-in-progress' },
  },
});

const INVALID = Object.freeze({
  status: 422,
  code: 'VALIDATION_FAILED',
  message: 'Check the highlighted fields.',
  retryable: false,
  fields: { 'content.mrn': 'Enter the MRN in the format the program uses.' },
  requestId: 'req-validation-failed',
  details: { requestId: 'req-validation-failed' },
});

const FORBIDDEN = Object.freeze({
  status: 403,
  code: 'FORBIDDEN',
  message: 'You can no longer change this evaluation.',
  retryable: false,
  fields: {},
  requestId: 'req-forbidden',
  details: { requestId: 'req-forbidden' },
});

function stale(latest) {
  return {
    status: 409,
    code: 'STALE_VERSION',
    message: 'This evaluation changed since you opened it.',
    retryable: false,
    fields: {},
    requestId: 'req-stale-version',
    details: { requestId: 'req-stale-version', latest },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('a pure state machine, one per form instance', () => {
  // @spec UI-SCORE-QUEUE-002
  it('returns a new state and a command without touching its inputs, the same output for the same input, and no I/O', () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const state = deepFreeze(draftQueue());
    const event = deepFreeze({ type: 'save', form: form(edited(draftContent(), (c) => (c.overallComment = 'Clear and polite call.'))) });

    const first = transition(state, event);
    const second = transition(state, event);

    expect(first).toEqual(second);
    expect(first.state).not.toBe(state);
    expect(first.command).toMatchObject({ type: 'send', action: 'update' });
    expect(state.inFlight).toBeNull();
    expect(state.confirmed.content.overallComment).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  // @spec UI-SCORE-QUEUE-001
  it('keeps two form instances apart: a request in flight in one queue never holds the other', () => {
    const one = run(draftQueue(), { type: 'save', form: form(edited(draftContent(), (c) => (c.mrn = 'TST-0042-7782'))) });
    expect(one.state.inFlight).not.toBeNull();

    const other = run(newQueue(), { type: 'save', form: form({ ...blankContent(), mrn: 'TST-0099-1001' }) });
    expect(other.last).toMatchObject({ type: 'send', action: 'create' });
  });
});

describe('the confirmed state', () => {
  // @spec UI-SCORE-QUEUE-003
  it('starts from the loaded record, or with a null id for a form whose evaluation has not been created', () => {
    expect(draftQueue().confirmed).toEqual({ id: EV_ID, version: 7, content: draftContent() });
    expect(newQueue().confirmed).toMatchObject({ id: null, content: blankContent() });
    expect(draftQueue().inFlight).toBeNull();
    expect(draftQueue().blocked).toBeNull();
  });

  // @spec UI-SCORE-QUEUE-004
  it('takes the id, version and content of the record every 2xx returns', () => {
    const mine = edited(draftContent(), (c) => (c.overallComment = 'Clear and polite call.'));
    const returned = edited(mine, (c) => (c.careNavigatorNameSnapshot = 'Test Navigator One (renamed)'));
    const { state } = run(draftQueue(), { type: 'save', form: form(mine) }, { type: 'succeeded', key: KEY_A, record: record(returned, 8), form: form(mine) });

    expect(state.confirmed).toEqual({ id: EV_ID, version: 8, content: returned });
    expect(state.inFlight).toBeNull();
  });
});

describe('one request at a time, with coalesced triggers', () => {
  // @spec UI-SCORE-QUEUE-005, UI-SCORE-QUEUE-006, UI-SCORE-QUEUE-007, EVAL-CREATE-012
  it('holds every trigger that arrives while a request is in flight and coalesces pending saves into one', () => {
    const a = edited(draftContent(), (c) => (c.overallComment = 'First pass.'));
    const b = edited(a, (c) => (c.mrn = 'TST-0042-7782'));
    const c = edited(b, (x) => (x.results.L1.rating = 3));

    const held = run(draftQueue(), { type: 'save', form: form(a) }, { type: 'save', form: form(b) }, { type: 'save', form: form(c) });
    expect(held.commands[0]).toMatchObject({ type: 'send', action: 'update' });
    expect(held.commands.slice(1)).toEqual([null, null]);
    expect(held.state.pending.save).toBe(true);

    const after = run(held.state, { type: 'succeeded', key: KEY_A, record: record(a, 8), form: form(c) });
    expect(after.last).toMatchObject({
      type: 'send',
      action: 'update',
      body: { baseVersion: 8, content: { mrn: 'TST-0042-7782', results: { L1: { rating: 3 } } } },
    });
    expect(after.state.pending.save).toBe(false);

    const done = run(after.state, { type: 'succeeded', key: KEY_B, record: record(c, 9), form: form(c) });
    expect(done.last).toBeNull();
    expect(done.state.inFlight).toBeNull();
  });

  // @spec UI-SCORE-QUEUE-008
  it('coalesces pending submits so that one submit is sent after the request in flight', () => {
    const mine = edited(draftContent(), (c) => (c.overallComment = 'Ready to submit.'));
    const held = run(draftQueue(), { type: 'save', form: form(mine) }, { type: 'submit', form: form(mine), fields: FIELDS }, { type: 'submit', form: form(mine), fields: FIELDS });
    expect(held.commands.slice(1)).toEqual([null, null]);

    const after = run(held.state, { type: 'succeeded', key: KEY_A, record: record(mine, 8), form: form(mine) });
    expect(after.last).toEqual({
      type: 'send',
      action: 'submit',
      path: actionPath(EV_ID, 'submit'),
      body: expect.objectContaining({ baseVersion: 8, configRevision: FIELDS.configRevision }),
      entityRef: { collection: 'evaluations', id: EV_ID },
    });

    const done = run(after.state, { type: 'succeeded', key: KEY_B, record: record(mine, 9, EV_ID, { status: 'submitted' }), form: form(mine) });
    expect(done.last).toBeNull();
  });

  // @spec UI-SCORE-QUEUE-009
  it('runs a pending save before a pending submit, whatever order they arrived in', () => {
    const first = edited(draftContent(), (c) => (c.overallComment = 'First pass.'));
    const later = edited(first, (c) => (c.mrn = 'TST-0042-7782'));
    const held = run(
      draftQueue(),
      { type: 'save', form: form(first) },
      { type: 'submit', form: form(later), fields: FIELDS },
      { type: 'save', form: form(later) },
    );

    const save = run(held.state, { type: 'succeeded', key: KEY_A, record: record(first, 8), form: form(later) });
    expect(save.last).toMatchObject({ type: 'send', action: 'update', body: { baseVersion: 8, content: { mrn: 'TST-0042-7782' } } });

    const submit = run(save.state, { type: 'succeeded', key: KEY_B, record: record(later, 9), form: form(later) });
    expect(submit.last).toMatchObject({ type: 'send', action: 'submit', body: { baseVersion: 9 } });
  });
});

describe('patches computed at send time over EVAL patch paths', () => {
  // @spec UI-SCORE-QUEUE-010
  it('sends the difference between the form content at send time and the confirmed content, leaf by leaf', () => {
    const queued = edited(draftContent(), (c) => (c.overallComment = 'First pass.'));
    const atSend = edited(queued, (c) => {
      c.results.L2.rating = 2;
      c.results.L3 = { rating: 4, comment: null, commentSnippet: null, evidenceTimestamp: '05:40', naJustification: null };
      c.encounterLocal = '2026-10-02T10:15';
    });
    const held = run(draftQueue(), { type: 'save', form: form(queued) }, { type: 'save', form: form(queued) });

    const sent = run(held.state, { type: 'succeeded', key: KEY_A, record: record(queued, 8), form: form(atSend) });
    expect(sent.last.body.content).toEqual({
      encounterLocal: '2026-10-02T10:15',
      results: { L2: { rating: 2 }, L3: { rating: 4, evidenceTimestamp: '05:40' } },
    });
  });

  // @spec UI-SCORE-QUEUE-010
  it('leaves out every path EVAL does not accept in a patch (name, kind and severity snapshots, timezone, encounter instant)', () => {
    const mine = edited(draftContent(), (c) => {
      c.careNavigatorNameSnapshot = 'Someone Else';
      c.encounterTypeNameSnapshot = 'Inbound call';
      c.timezone = 'America/Chicago';
      c.encounterAtIso = '2026-10-02T14:30:00.000Z';
      c.flags['RF-04'].severity = 'critical';
      c.flags['RF-04'].nameSnapshot = 'Renamed flag';
      c.sourceReference = 'REC-TEST-0001';
    });
    const { last } = run(draftQueue(), { type: 'save', form: form(mine) });
    expect(last).toEqual({
      type: 'send',
      action: 'update',
      path: actionPath(EV_ID, 'update'),
      body: expect.objectContaining({ baseVersion: 7, content: { sourceReference: 'REC-TEST-0001' } }),
      entityRef: { collection: 'evaluations', id: EV_ID },
    });
  });

  // @spec UI-SCORE-QUEUE-011
  it('sends a value the user cleared as an explicit null', () => {
    const mine = edited(draftContent(), (c) => {
      c.mrn = null;
      c.results.L2.comment = null;
    });
    const { last } = run(draftQueue(), { type: 'save', form: form(mine) });
    expect(last.body.content).toEqual({ mrn: null, results: { L2: { comment: null } } });
  });

  // @spec UI-SCORE-QUEUE-012
  it('sends flags.<code>: null for a flag the user deselected', () => {
    const mine = edited(draftContent(), (c) => {
      delete c.flags['RF-04'];
    });
    const { last } = run(draftQueue(), { type: 'save', form: form(mine) });
    expect(last.body.content).toEqual({ flags: { 'RF-04': null } });
  });

  // @spec UI-SCORE-QUEUE-013
  it('does not send a save whose patch is empty, now or when it was pending', () => {
    const unchanged = run(draftQueue(), { type: 'save', form: form(draftContent()) });
    expect(unchanged.last).toBeNull();
    expect(unchanged.state.inFlight).toBeNull();

    const mine = edited(draftContent(), (c) => (c.overallComment = 'Clear and polite call.'));
    const held = run(draftQueue(), { type: 'save', form: form(mine) }, { type: 'save', form: form(mine) });
    const after = run(held.state, { type: 'succeeded', key: KEY_A, record: record(mine, 8), form: form(mine) });
    expect(after.last).toBeNull();
    expect(after.state.pending.save).toBe(false);
  });

  // @spec UI-SCORE-QUEUE-014
  it('sends every update with baseVersion equal to the confirmed version at send time', () => {
    const a = edited(draftContent(), (c) => (c.overallComment = 'First pass.'));
    const b = edited(a, (c) => (c.overallComment = 'Second pass.'));
    const first = run(draftQueue({ version: 12 }), { type: 'save', form: form(a) });
    expect(first.last.body.baseVersion).toBe(12);

    const second = run(first.state, { type: 'succeeded', key: KEY_A, record: record(a, 13), form: form(a) }, { type: 'save', form: form(b) });
    expect(second.last.body.baseVersion).toBe(13);
  });
});

describe('the create comes first and is never repeated', () => {
  // @spec UI-SCORE-QUEUE-015, EVAL-CREATE-004
  it('sends the first write of an uncreated form as POST /api/evaluations with programCode and the form content', () => {
    const mine = { ...blankContent(), mrn: 'TST-0099-1001', overallComment: 'Started from the call list.' };
    const { last, state } = run(newQueue(), { type: 'save', form: form(mine) });
    expect(last).toEqual({
      type: 'send',
      action: 'create',
      path: CREATE_PATH,
      body: expect.objectContaining({ programCode: 'HAVEN', content: expect.objectContaining({ mrn: 'TST-0099-1001', overallComment: 'Started from the call list.' }) }),
      entityRef: { collection: 'evaluations', id: null },
    });
    expect(last.body.submit).toBeUndefined();
    expect(state.inFlight).toMatchObject({ action: 'create' });
  });

  // @spec EVAL-CREATE-005
  it('sends no create from Save draft while the form holds no program', () => {
    const { last, state } = run(newQueue(), { type: 'save', form: form({ ...blankContent(), mrn: 'TST-0099-1001' }, { programCode: null }) });
    expect(last).toBeNull();
    expect(state.inFlight).toBeNull();
    expect(state.confirmed.id).toBeNull();
  });

  // @spec EVAL-CREATE-006
  it('sends the create as the start save the first time the form holds a program and a valid encounter date-time, once', () => {
    const typing = { ...blankContent(), encounterLocal: '2026-10-0' };
    const valid = { ...blankContent(), encounterLocal: '2026-10-02T09:30' };

    const before = run(
      newQueue(),
      { type: 'edit', form: form(typing, { encounterValid: false }) },
      { type: 'edit', form: form(valid, { programCode: null }) },
    );
    expect(before.commands).toEqual([null, null]);

    const start = run(before.state, { type: 'edit', form: form(valid) });
    expect(start.last).toMatchObject({ type: 'send', action: 'create', body: { programCode: 'HAVEN', content: { encounterLocal: '2026-10-02T09:30' } } });

    const created = record(valid, 1, NEW_ID);
    const later = edited(valid, (c) => (c.mrn = 'TST-0099-1001'));
    const after = run(start.state, { type: 'succeeded', key: KEY_A, record: created, form: form(valid) }, { type: 'edit', form: form(later) });
    expect(after.commands).toEqual([null, null]);
  });

  // @spec UI-SCORE-LIFE-031
  it('does not queue the start save again after it failed with a final error', () => {
    const valid = { ...blankContent(), encounterLocal: '2026-10-02T09:30' };
    const failed = run(newQueue(), { type: 'edit', form: form(valid) }, { type: 'failed', key: KEY_A, error: INVALID, form: form(valid) });
    expect(failed.commands[0]).toMatchObject({ type: 'send', action: 'create' });
    expect(failed.state.failure).toMatchObject({ code: 'VALIDATION_FAILED' });

    const later = { ...valid, mrn: 'TST-0099-1001' };
    const edits = run(failed.state, { type: 'edit', form: form(later) }, { type: 'edit', form: form({ ...later, sourceReference: 'REC-1' }) });
    expect(edits.commands).toEqual([null, null]);
    // The next explicit save carries the encounter.
    const saved = run(edits.state, { type: 'save', form: form(later) });
    expect(saved.last).toMatchObject({ type: 'send', action: 'create', body: { content: { encounterLocal: '2026-10-02T09:30', mrn: 'TST-0099-1001' } } });
  });

  // @spec EVAL-CREATE-022
  it('saves a created draft without encounterFirstEnteredAtIso with update the first time it holds a valid encounter date-time', () => {
    const empty = edited(draftContent(), (c) => {
      c.encounterLocal = null;
      c.encounterAtIso = null;
    });
    const queue = createWriteQueue({ id: EV_ID, version: 3, content: empty, encounterFirstEnteredAtIso: null });
    const valid = edited(empty, (c) => (c.encounterLocal = '2026-10-02T09:30'));

    const out = run(queue, { type: 'edit', form: form(empty) }, { type: 'edit', form: form(valid) });
    expect(out.commands[0]).toBeNull();
    expect(out.last).toEqual({
      type: 'send',
      action: 'update',
      path: actionPath(EV_ID, 'update'),
      body: expect.objectContaining({ baseVersion: 3, content: { encounterLocal: '2026-10-02T09:30' } }),
      entityRef: { collection: 'evaluations', id: EV_ID },
    });

    // A draft whose SLA has started gets no implicit save when the encounter changes.
    const moved = edited(draftContent(), (c) => (c.encounterLocal = '2026-10-02T11:00'));
    expect(run(draftQueue(), { type: 'edit', form: form(moved) }).last).toBeNull();
  });

  // @spec UI-SCORE-QUEUE-016, EVAL-CREATE-007
  it('sends the create with submit: true when the trigger that causes it is Submit', () => {
    const mine = { ...blankContent(), mrn: 'TST-0099-1001' };
    const { last } = run(newQueue(), { type: 'submit', form: form(mine), fields: FIELDS });
    expect(last).toMatchObject({
      type: 'send',
      action: 'create',
      path: CREATE_PATH,
      body: { programCode: 'HAVEN', submit: true, configRevision: FIELDS.configRevision, content: { mrn: 'TST-0099-1001' } },
    });
  });

  // @spec UI-SCORE-QUEUE-017, UI-SCORE-QUEUE-018, UI-SCORE-QUEUE-019, EVAL-CREATE-013, EVAL-CREATE-014, EVAL-CREATE-015
  it('sends nothing while the create is in flight, then adopts the returned ID and version and runs the held save and submit on it', () => {
    const sent = { ...blankContent(), encounterLocal: '2026-10-02T09:30' };
    const more = { ...sent, mrn: 'TST-0099-1001', overallComment: 'Typed while the create was out.' };

    const held = run(
      newQueue(),
      { type: 'edit', form: form(sent) },
      { type: 'edit', form: form(more) },
      { type: 'save', form: form(more) },
      { type: 'submit', form: form(more), fields: FIELDS },
    );
    expect(held.commands[0]).toMatchObject({ type: 'send', action: 'create' });
    expect(held.commands.slice(1)).toEqual([null, null, null]);

    const created = run(held.state, { type: 'succeeded', key: KEY_A, record: record(sent, 1, NEW_ID), form: form(more) });
    expect(created.state.confirmed).toEqual({ id: NEW_ID, version: 1, content: sent });
    expect(created.last).toEqual({
      type: 'send',
      action: 'update',
      path: actionPath(NEW_ID, 'update'),
      body: expect.objectContaining({ baseVersion: 1, content: { mrn: 'TST-0099-1001', overallComment: 'Typed while the create was out.' } }),
      entityRef: { collection: 'evaluations', id: NEW_ID },
    });

    const submitted = run(created.state, { type: 'succeeded', key: KEY_B, record: record(more, 2, NEW_ID), form: form(more) });
    expect(submitted.last).toEqual({
      type: 'send',
      action: 'submit',
      path: actionPath(NEW_ID, 'submit'),
      body: expect.objectContaining({ baseVersion: 2, configRevision: FIELDS.configRevision }),
      entityRef: { collection: 'evaluations', id: NEW_ID },
    });
  });

  // @spec UI-SCORE-QUEUE-020, EVAL-CREATE-016
  it('never sends a second create: not while the create is unsettled or blocked, and not after it returned 2xx', () => {
    const mine = { ...blankContent(), mrn: 'TST-0099-1001' };
    const blocked = run(newQueue(), { type: 'save', form: form(mine) }, { type: 'failed', key: KEY_A, error: ERRORS.network, form: form(mine) });
    expect(blocked.state.blocked).toMatchObject({ key: KEY_A, action: 'create' });

    const more = { ...mine, overallComment: 'More text.' };
    const whileBlocked = run(blocked.state, { type: 'save', form: form(more) }, { type: 'submit', form: form(more), fields: FIELDS });
    expect(whileBlocked.commands).toEqual([null, null]);

    const retried = run(whileBlocked.state, { type: 'retry' });
    expect(retried.last).toEqual({ type: 'retry', key: KEY_A });

    const created = run(retried.state, { type: 'succeeded', key: KEY_A, record: record(mine, 1, NEW_ID), form: form(more) });
    const all = [...created.commands];
    let state = created.state;
    for (let v = 2; v <= 4; v += 1) {
      const next = edited(more, (c) => (c.overallComment = `Pass ${v}.`));
      const out = run(state, { type: 'succeeded', key: KEY_B, record: record(more, v, NEW_ID), form: form(more) }, { type: 'save', form: form(next) });
      all.push(...out.commands);
      state = out.state;
    }
    const sends = all.filter((c) => c?.type === 'send');
    expect(sends.length).toBeGreaterThan(0);
    expect(sends.every((c) => c.action !== 'create' && c.path !== CREATE_PATH)).toBe(true);
  });

  // @spec UI-SCORE-QUEUE-031
  it('sends a new create, computed afresh, for a trigger after a create failed with a final error', () => {
    const mine = { ...blankContent(), mrn: 'BAD' };
    const failed = run(newQueue(), { type: 'save', form: form(mine) }, { type: 'failed', key: KEY_A, error: INVALID, form: form(mine) });
    expect(failed.state.blocked).toBeNull();

    const fixed = { ...mine, mrn: 'TST-0099-1001' };
    const again = run(failed.state, { type: 'save', form: form(fixed) });
    expect(again.last).toMatchObject({ type: 'send', action: 'create', body: { content: { mrn: 'TST-0099-1001' } } });
  });
});

describe('retryable failures block the queue', () => {
  for (const [name, error] of Object.entries(ERRORS)) {
    // @spec UI-SCORE-QUEUE-023, UI-SCORE-QUEUE-025, UI-SCORE-QUEUE-022
    it(`keeps the intent after ${name}, resends nothing on its own, holds later writes, and Retry resends the same key and body`, () => {
      const mine = edited(draftContent(), (c) => (c.overallComment = 'Clear and polite call.'));
      const sent = run(draftQueue(), { type: 'save', form: form(mine) });
      const body = sent.last.body;

      const failed = run(sent.state, { type: 'failed', key: KEY_A, error, form: form(mine) });
      expect(failed.last).toBeNull();
      expect(failed.state.blocked).toEqual({ key: KEY_A, action: 'update', path: actionPath(EV_ID, 'update'), body, error });
      expect(failed.state.confirmed.version).toBe(7);

      const more = edited(mine, (c) => (c.mrn = 'TST-0042-7782'));
      const held = run(failed.state, { type: 'save', form: form(more) }, { type: 'edit', form: form(more) }, { type: 'submit', form: form(more), fields: FIELDS });
      expect(held.commands).toEqual([null, null, null]);
      expect(held.state.blocked).toMatchObject({ key: KEY_A, body });

      const retried = run(held.state, { type: 'retry' });
      expect(retried.last).toEqual({ type: 'retry', key: KEY_A });
      expect(retried.state.blocked).toBeNull();
      expect(retried.state.inFlight).toMatchObject({ action: 'update', body });
    });
  }

  // @spec UI-SCORE-QUEUE-032, UI-SCORE-QUEUE-009
  it('adopts the record a retried write returns and then runs its pending triggers, save before submit', () => {
    const mine = edited(draftContent(), (c) => (c.overallComment = 'Clear and polite call.'));
    const more = edited(mine, (c) => (c.mrn = 'TST-0042-7782'));
    const blocked = run(
      draftQueue(),
      { type: 'save', form: form(mine) },
      { type: 'failed', key: KEY_A, error: ERRORS.unavailable, form: form(mine) },
      { type: 'submit', form: form(more), fields: FIELDS },
      { type: 'save', form: form(more) },
      { type: 'retry' },
    );

    const saved = run(blocked.state, { type: 'succeeded', key: KEY_A, record: record(mine, 8), form: form(more) });
    expect(saved.state.confirmed).toEqual({ id: EV_ID, version: 8, content: mine });
    expect(saved.last).toMatchObject({ type: 'send', action: 'update', body: { baseVersion: 8, content: { mrn: 'TST-0042-7782' } } });

    const submit = run(saved.state, { type: 'succeeded', key: KEY_B, record: record(more, 9), form: form(more) });
    expect(submit.last).toMatchObject({ type: 'send', action: 'submit', body: { baseVersion: 9 } });
  });

  // @spec UI-SCORE-QUEUE-024, UI-SCORE-QUEUE-026
  it('drops a blocked update on Discard and computes the next write afresh from the confirmed state', () => {
    const mine = edited(draftContent(), (c) => (c.overallComment = 'Clear and polite call.'));
    const blocked = run(draftQueue(), { type: 'save', form: form(mine) }, { type: 'failed', key: KEY_A, error: ERRORS.timeout, form: form(mine) });

    const discarded = run(blocked.state, { type: 'discard', form: form(mine) });
    expect(discarded.last).toBeNull();
    expect(discarded.state.blocked).toBeNull();
    expect(discarded.state.confirmed).toEqual({ id: EV_ID, version: 7, content: draftContent() });

    const more = edited(mine, (c) => (c.results.L1.rating = 3));
    const next = run(discarded.state, { type: 'save', form: form(more) });
    expect(next.last).toMatchObject({
      type: 'send',
      action: 'update',
      body: { baseVersion: 7, content: { overallComment: 'Clear and polite call.', results: { L1: { rating: 3 } } } },
    });
  });

  // @spec UI-SCORE-QUEUE-024, UI-SCORE-QUEUE-026
  it('drops a blocked submit on Discard and sends nothing until the next trigger', () => {
    const blocked = run(
      draftQueue(),
      { type: 'submit', form: form(draftContent()), fields: FIELDS },
      { type: 'failed', key: KEY_A, error: ERRORS.inProgress, form: form(draftContent()) },
    );
    expect(blocked.state.blocked).toMatchObject({ key: KEY_A, action: 'submit' });

    const discarded = run(blocked.state, { type: 'discard', form: form(draftContent()) });
    expect(discarded.last).toBeNull();
    expect(discarded.state.blocked).toBeNull();
    expect(discarded.state.inFlight).toBeNull();
  });

  // @spec UI-SCORE-QUEUE-035
  it('drops the submit pending behind a blocked save on Discard, so it never goes out on its own', () => {
    const mine = edited(draftContent(), (c) => (c.overallComment = 'Clear and polite call.'));
    const blocked = run(
      draftQueue(),
      { type: 'save', form: form(mine) },
      { type: 'submit', form: form(mine), fields: FIELDS },
      { type: 'failed', key: KEY_A, error: ERRORS.timeout, form: form(mine) },
    );
    expect(blocked.state.blocked).toMatchObject({ key: KEY_A, action: 'update' });

    const discarded = run(blocked.state, { type: 'discard', form: form(mine) });
    expect(discarded.last).toBeNull();
    expect(discarded.state.pending).toEqual({ save: false, submit: null });
    expect(discarded.state.inFlight).toBeNull();
  });

  // @spec UI-SCORE-QUEUE-035
  it('drops the save pending behind a blocked submit on Discard, so nothing is sent after the discarded submit', () => {
    const mine = edited(draftContent(), (c) => (c.overallComment = 'Clear and polite call.'));
    const later = edited(mine, (c) => (c.overallComment = 'Clear and polite call, with a warm close.'));
    const submitted = run(draftQueue(), { type: 'submit', form: form(mine), fields: FIELDS });
    expect(submitted.state.inFlight).toMatchObject({ action: 'submit' });
    const behind = run(submitted.state, { type: 'save', form: form(later) });
    expect(behind.state.pending.save).toBe(true);
    const blocked = run(behind.state, { type: 'failed', key: submitted.state.inFlight.key, error: ERRORS.timeout, form: form(later) });
    expect(blocked.state.blocked).toMatchObject({ action: 'submit' });

    const discarded = run(blocked.state, { type: 'discard', form: form(later) });
    expect(discarded.last).toBeNull();
    expect(discarded.state.pending).toEqual({ save: false, submit: null });
    expect(discarded.state.inFlight).toBeNull();
    expect(discarded.state.blocked).toBeNull();
  });

  // @spec UI-SCORE-QUEUE-024
  it('offers no Discard for a blocked create: Discard leaves it blocked and only Retry sends it', () => {
    const mine = { ...blankContent(), mrn: 'TST-0099-1001' };
    const blocked = run(newQueue(), { type: 'save', form: form(mine) }, { type: 'failed', key: KEY_A, error: ERRORS.network, form: form(mine) });

    const ignored = run(blocked.state, { type: 'discard', form: form(mine) });
    expect(ignored.last).toBeNull();
    expect(ignored.state.blocked).toMatchObject({ key: KEY_A, action: 'create' });
    expect(run(ignored.state, { type: 'retry' }).last).toEqual({ type: 'retry', key: KEY_A });
  });

  // Decision G82: a 401 keeps the intent blocked as a retryable failure with the
  // same key and body, for Send again after the same user re-authenticates.
  // @spec UI-SCORE-QUEUE-033
  it('keeps an intent that met 401 blocked with its key and body, and Retry sends it again under that key', () => {
    const unauthenticated = { status: 401, code: 'UNAUTHENTICATED', message: 'Your session has ended. Sign in again.', retryable: false, fields: {}, requestId: 'req-unauthenticated', details: {} };
    const mine = edited(draftContent(), (c) => (c.overallComment = 'Clear and polite call.'));
    const sent = run(draftQueue(), { type: 'save', form: form(mine) });

    const failed = run(sent.state, { type: 'failed', key: KEY_A, error: unauthenticated, form: form(mine) });
    expect(failed.last).toBeNull();
    expect(failed.state.blocked).toMatchObject({ key: KEY_A, action: 'update', body: sent.last.body });
    expect(run(failed.state, { type: 'retry' }).last).toEqual({ type: 'retry', key: KEY_A });
  });
});

describe('final failures stop the queue', () => {
  // @spec UI-SCORE-QUEUE-027, UI-SCORE-QUEUE-030, EVAL-FORM-007
  it('on 422 keeps the confirmed state, reports the field errors, drops a pending submit and blocks nothing', () => {
    const mine = edited(draftContent(), (c) => (c.mrn = 'BAD'));
    const out = run(
      draftQueue(),
      { type: 'save', form: form(mine) },
      { type: 'submit', form: form(mine), fields: FIELDS },
      { type: 'failed', key: KEY_A, error: INVALID, form: form(mine) },
    );
    expect(out.last).toBeNull();
    expect(out.state.confirmed).toEqual({ id: EV_ID, version: 7, content: draftContent() });
    expect(out.state.failure).toMatchObject({ action: 'update', code: 'VALIDATION_FAILED', status: 422, fields: INVALID.fields, requestId: 'req-validation-failed' });
    expect(out.state.blocked).toBeNull();
    expect(out.state.inFlight).toBeNull();
    expect(out.state.pending).toEqual({ save: false, submit: null });
  });

  // @spec UI-SCORE-QUEUE-028, UI-SCORE-QUEUE-030, EVAL-FORM-006
  it('on 409 STALE_VERSION hands the latest record to the merge, keeps the confirmed base and drops a pending submit', () => {
    const mine = edited(draftContent(), (c) => (c.overallComment = 'Mine.'));
    const theirs = record(edited(draftContent(), (c) => (c.overallComment = 'Theirs.')), 8);
    const out = run(
      draftQueue(),
      { type: 'save', form: form(mine) },
      { type: 'submit', form: form(mine), fields: FIELDS },
      { type: 'failed', key: KEY_A, error: stale(theirs), form: form(mine) },
    );
    expect(out.last).toBeNull();
    expect(out.state.failure).toMatchObject({ code: 'STALE_VERSION', status: 409, latest: theirs });
    expect(out.state.confirmed).toEqual({ id: EV_ID, version: 7, content: draftContent() });
    expect(out.state.pending).toEqual({ save: false, submit: null });
    expect(out.state.blocked).toBeNull();
  });

  // @spec UI-SCORE-QUEUE-029, UI-SCORE-QUEUE-030
  it('reports any other final code with its status and request ID for the results table, and drops pending triggers', () => {
    const mine = edited(draftContent(), (c) => (c.overallComment = 'Clear and polite call.'));
    const out = run(
      draftQueue(),
      { type: 'save', form: form(mine) },
      { type: 'save', form: form(mine) },
      { type: 'submit', form: form(mine), fields: FIELDS },
      { type: 'failed', key: KEY_A, error: FORBIDDEN, form: form(mine) },
    );
    expect(out.last).toBeNull();
    expect(out.state.failure).toMatchObject({ action: 'update', code: 'FORBIDDEN', status: 403, message: FORBIDDEN.message, requestId: 'req-forbidden' });
    expect(out.state.pending).toEqual({ save: false, submit: null });
    expect(out.state.blocked).toBeNull();
  });

  // @spec UI-SCORE-QUEUE-031
  it('sends the next user trigger as a new intent computed from the confirmed state at send time', () => {
    const mine = edited(draftContent(), (c) => (c.mrn = 'BAD'));
    const failed = run(draftQueue(), { type: 'save', form: form(mine) }, { type: 'failed', key: KEY_A, error: INVALID, form: form(mine) });

    const fixed = edited(mine, (c) => {
      c.mrn = 'TST-0042-7782';
      c.overallComment = 'Clear and polite call.';
    });
    const next = run(failed.state, { type: 'save', form: form(fixed) });
    expect(next.last).toEqual({
      type: 'send',
      action: 'update',
      path: actionPath(EV_ID, 'update'),
      body: expect.objectContaining({ baseVersion: 7, content: { mrn: 'TST-0042-7782', overallComment: 'Clear and polite call.' } }),
      entityRef: { collection: 'evaluations', id: EV_ID },
    });
    expect(next.state.failure).toBeNull();
  });
});

describe('the drift-apply save and the create body', () => {
  // Contract choice (4b build contract, A: writeQueue.js): { type: 'save', form, force: true }
  // is the drift-apply save, sent as an update even when its patch is empty.
  // @spec UI-SCORE-QUEUE-013, UI-SCORE-DRIFT-013, EVAL-DRIFT-008
  it('sends the drift-apply save as an update with an empty patch, once, and still holds it behind a request in flight', () => {
    const forced = run(draftQueue(), { type: 'save', form: form(draftContent()), force: true });
    expect(forced.last).toEqual({
      type: 'send',
      action: 'update',
      path: actionPath(EV_ID, 'update'),
      body: { baseVersion: 7, content: {} },
      entityRef: { collection: 'evaluations', id: EV_ID },
    });

    // The force is used up by the save that carried it.
    const after = run(forced.state, { type: 'succeeded', key: KEY_A, record: record(draftContent(), 8), form: form(draftContent()) }, { type: 'save', form: form(draftContent()) });
    expect(after.last).toBeNull();

    // Behind a request in flight, the forced save is held and still sent when the patch is empty by then.
    const mine = edited(draftContent(), (c) => (c.overallComment = 'First pass.'));
    const held = run(draftQueue(), { type: 'save', form: form(mine) }, { type: 'save', form: form(mine), force: true });
    expect(held.last).toBeNull();
    const drained = run(held.state, { type: 'succeeded', key: KEY_A, record: record(mine, 8), form: form(mine) });
    expect(drained.last).toMatchObject({ type: 'send', action: 'update', body: { baseVersion: 8, content: {} } });
  });

  // @spec UI-SCORE-QUEUE-015, UI-SCORE-QUEUE-010, UI-SCORE-QUEUE-036, EVAL-CREATE-004
  it('sends only EVAL patch paths in the create content, whatever else the form holds', () => {
    const mine = {
      ...blankContent(),
      mrn: 'TST-0099-1001',
      careNavigatorNameSnapshot: 'Test Navigator One',
      timezone: 'America/New_York',
      results: { L1: { ...result(4), nameSnapshot: 'Greeting' } },
      flags: { 'RF-04': selectedFlag('RF-04', { evidenceTimestamp: '02:10' }) },
    };
    const { last } = run(newQueue(), { type: 'save', form: form(mine) });
    expect(Object.keys(last.body.content).sort()).toEqual(
      ['careNavigatorId', 'encounterLocal', 'encounterTypeId', 'flags', 'mrn', 'overallComment', 'results', 'sourceReference'].sort(),
    );
    expect(last.body.content.results).toEqual({ L1: result(4) });
    expect(last.body.content.flags).toEqual({ 'RF-04': { evidenceTimestamp: '02:10', comment: null, commentSnippet: null } });
  });

  // @spec UI-SCORE-QUEUE-016, UI-SCORE-QUEUE-036, EVAL-CREATE-007
  it('carries the duplicate acknowledgement on a create with submit and leaves out a breach, which a create cannot have', () => {
    const ack = { matchedEvaluationIds: ['EV-1031'], reason: 'Second call on the same day.' };
    const { last } = run(newQueue(), { type: 'submit', form: form({ ...blankContent(), mrn: 'TST-0099-1001' }), fields: { ...FIELDS, duplicateAcknowledgement: ack, breach: null } });
    expect(last.body).toMatchObject({ submit: true, configRevision: FIELDS.configRevision, duplicateAcknowledgement: ack });
    expect('breach' in last.body).toBe(false);
  });

  // @spec UI-SCORE-SNIP-010
  it('carries a comment snippet record in the update patch like any other content path, and its clearing as null', () => {
    const record1 = { snippetId: 'SNP-01JA4M3Z8K0000000000000001', context: { rubricName: 'Closing summary' } };
    const inserted = edited(draftContent(), (c) => {
      c.results.L2.comment = 'Navigator skipped the Closing summary step.';
      c.results.L2.commentSnippet = record1;
    });
    const sent = run(draftQueue(), { type: 'save', form: form(inserted) });
    expect(sent.last.body.content).toEqual({ results: { L2: { comment: 'Navigator skipped the Closing summary step.', commentSnippet: record1 } } });

    const cleared = edited(inserted, (c) => {
      c.results.L2.comment = null;
      c.results.L2.commentSnippet = null;
    });
    const next = run(sent.state, { type: 'succeeded', key: KEY_A, record: record(inserted, 8), form: form(inserted) }, { type: 'save', form: form(cleared) });
    expect(next.last.body.content).toEqual({ results: { L2: { comment: null, commentSnippet: null } } });
  });
});

describe('stage-completing writes', () => {
  // The form hands this mark to the active-time counter with each 2xx, so a submit consumes the
  // seconds it carried whatever attempt its response holds (scoring-form design, Active-Time
  // Counter: Outcomes; Decisions row "Stage-completing writes").
  // @spec UI-SCORE-ACTIVE-007
  it('marks a submit and a create with submit: true as completing the stage, and no update or plain create', () => {
    const submit = run(draftQueue(), { type: 'submit', fields: FIELDS, form: form(draftContent()) });
    expect(submit.last.action).toBe('submit');
    expect(completesStage(submit.last)).toBe(true);
    expect(completesStage(submit.state.inFlight), 'the in-flight request the 2xx answers').toBe(true);

    const update = run(draftQueue(), { type: 'save', form: form(edited(draftContent(), (c) => (c.overallComment = 'Checked again.'))) });
    expect(update.last.action).toBe('update');
    expect(completesStage(update.last)).toBe(false);

    const typed = edited(blankContent(), (c) => (c.mrn = 'TST-0099-1001'));
    const createWithSubmit = run(newQueue(), { type: 'submit', fields: FIELDS, form: form(typed) });
    expect(createWithSubmit.last.action).toBe('create');
    expect(createWithSubmit.last.body.submit).toBe(true);
    expect(completesStage(createWithSubmit.last)).toBe(true);

    const create = run(newQueue(), { type: 'save', form: form(typed) });
    expect(create.last.action).toBe('create');
    expect(completesStage(create.last)).toBe(false);
    expect(completesStage(null)).toBe(false);
  });

  // @spec UI-SCORE-ACTIVE-007
  it('keeps the mark on a blocked submit resent by Retry', () => {
    const sent = run(draftQueue(), { type: 'submit', fields: FIELDS, form: form(draftContent()) });
    const retried = run(sent.state, { type: 'failed', key: KEY_A, error: { retryable: true, status: 503 } }, { type: 'retry' });
    expect(retried.last).toEqual({ type: 'retry', key: KEY_A });
    expect(completesStage(retried.state.inFlight)).toBe(true);
  });
});
