// @vitest-environment node
//
// Unit tests for the pre-action activation trigger of DATA's shared action
// entry (server/services/action-entry.js): for an action registered
// `attemptChanging`, after the body schema step and before the writer queue,
// the entry calls
// `runner.run("sla.activations", { kind: "pre_action", programCode }, { requestId, source })`.
//
// Expected behavior comes from docs/intent/data-platform/data-platform-design.md
// (Check order, Pre-action activations; Background Job Runner, Trigger
// context) and DATA-JOB-041: `programCode` is the create body's
// `programCode` for a create, the target record's `programCode` in the
// committed snapshot for a record action (null when the target is not
// found), and null (every program) for a collection action; the options
// carry the request's ID and source (`user`, or `seed` from the seed
// generator: DATA-CHECK-017).
//
// The entry runs on stubs: a registry with one action, a repository whose
// committed snapshot holds one evaluation, and a runner that records each
// call and then throws, so the test stops before the writer queue and needs
// no store. An action not registered `attemptChanging` reaches the
// repository with no runner call.
//
// Test data only: every ID below is fictional.

import { describe, expect, it } from 'vitest';

import { createActionEntry, PRE_ACTION_JOB } from '../../../server/services/action-entry.js';

const STOP = new Error('stop after the pre-action call');
const EVALUATION = Object.freeze({ id: 'EV-1001', version: 3, programCode: 'HAVEN' });

function entryWith(action) {
  const calls = [];
  const transacts = [];
  const runner = {
    has: (name) => name === PRE_ACTION_JOB,
    run: async (...args) => {
      calls.push(args);
      throw STOP;
    },
  };
  const repo = {
    get: (collection, id) => (collection === 'evaluations' && id === EVALUATION.id ? EVALUATION : null),
    list: () => [],
    transact: async () => {
      transacts.push(true);
      throw STOP;
    },
  };
  const registry = { actionFor: (collection, name) => (collection === action.collection && name === action.name ? action : null) };
  // A user request holds its Idempotency-Key in flight; the key is new here.
  const idempotency = { begin: async () => ({ kind: 'new' }), finish: () => {} };
  const entry = createActionEntry({ registry, repo, runner, iam: {}, idempotency });
  return { entry, calls, transacts };
}

function evaluationAction(kind, name, overrides = {}) {
  return { collection: 'evaluations', name, kind, schema: null, attemptChanging: true, bulkMode: null, ...overrides };
}

/** Runs one request (seed-sourced unless the request says otherwise) and returns the runner calls. */
async function triggerOf(action, request) {
  const { entry, calls } = entryWith(action);
  await expect(entry.run({ collection: action.collection, name: action.name, source: 'seed', requestId: 'seed-4-2', actorUserId: 'USR-1', ...request })).rejects.toBe(STOP);
  return calls;
}

describe('pre-action activation trigger', () => {
  // @spec DATA-JOB-041, DATA-CHECK-015, DATA-CHECK-017
  it('passes the create body programCode for a create', async () => {
    const calls = await triggerOf(evaluationAction('create', 'create'), { input: { programCode: 'OTHER', content: {} } });
    expect(calls).toEqual([[PRE_ACTION_JOB, { kind: 'pre_action', programCode: 'OTHER' }, { requestId: 'seed-4-2', source: 'seed' }]]);
  });

  // @spec DATA-JOB-041, DATA-CHECK-015
  it('passes null for a create body without a string programCode', async () => {
    const calls = await triggerOf(evaluationAction('create', 'create'), { input: { content: {} } });
    expect(calls).toEqual([[PRE_ACTION_JOB, { kind: 'pre_action', programCode: null }, { requestId: 'seed-4-2', source: 'seed' }]]);
  });

  // @spec DATA-JOB-041, DATA-CHECK-015, DATA-CHECK-017
  it('passes the target record programCode from the committed snapshot for a record action, with the user request ID and source', async () => {
    const calls = await triggerOf(evaluationAction('record', 'submit'), {
      targetId: EVALUATION.id,
      input: { baseVersion: 3 },
      source: 'user',
      idempotencyKey: '7b0e4c1a-2f3d-4e5a-9b6c-1d2e3f4a5b6c',
      requestId: 'req-submit-1',
    });
    expect(calls).toEqual([[PRE_ACTION_JOB, { kind: 'pre_action', programCode: 'HAVEN' }, { requestId: 'req-submit-1', source: 'user' }]]);
  });

  // @spec DATA-JOB-041
  it('passes null for a record action whose target is not found', async () => {
    const calls = await triggerOf(evaluationAction('record', 'submit'), { targetId: 'EV-9999', input: { baseVersion: 1 } });
    expect(calls).toEqual([[PRE_ACTION_JOB, { kind: 'pre_action', programCode: null }, { requestId: 'seed-4-2', source: 'seed' }]]);
  });

  // @spec DATA-JOB-041
  it('passes null, every program, for a collection action', async () => {
    const calls = await triggerOf(evaluationAction('collection', 'bulkAcceptCoaching', { bulkMode: 'per_item' }), {
      input: { items: [{ id: EVALUATION.id, baseVersion: 3 }] },
    });
    expect(calls).toEqual([[PRE_ACTION_JOB, { kind: 'pre_action', programCode: null }, { requestId: 'seed-4-2', source: 'seed' }]]);
  });

  // @spec DATA-CHECK-015
  it('makes no runner call for an action not registered attemptChanging', async () => {
    const { entry, calls, transacts } = entryWith(evaluationAction('record', 'touch', { attemptChanging: false }));
    await expect(entry.run({ collection: 'evaluations', name: 'touch', targetId: EVALUATION.id, input: { baseVersion: 3 }, source: 'seed', requestId: 'seed-4-3' })).rejects.toBe(STOP);
    expect(calls).toEqual([]);
    expect(transacts).toEqual([true]);
  });
});
