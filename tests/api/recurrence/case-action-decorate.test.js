// @vitest-environment node
//
// API tests for the computed fields on recurrence case action responses
// (build slice 8, area A4, decision G187 in
// docs/research/slice8/decisions-8.md): RECUR registers
// `decorate(projected, { stored, actor, view, now })` on `recurrenceCases`
// (server/components/recur.js), returning the reader's `allowedActions`
// (allowedCaseActions) and the recorded `policyRevision`, and
// server/routes/recurrence.js calls the same function for its reads. So the
// 2xx `data` of a case action and its idempotent replay each carry the same
// `allowedActions` and `policyRevision` a fresh GET /api/recurrence-cases/:id
// returns to the same actor, and the action response's case equals that
// read. The `details.latest`
// of a 409 STALE_VERSION stays the projected, undecorated case: DATA applies
// `decorate` to action `data` and replays and never to `details.latest`
// (DATA-API-041), so the case page re-reads the case after a conflict
// (UI-PAGE-RECUR-020).
//
// Staged under tests/_pending/slice8/api/recurrence/; the slice-8 pre-flight
// moves it to tests/api/recurrence/, so the relative imports below are
// written for that final place.
//
// Expected behavior comes from docs/intent/recurrence/recurrence-design.md
// (Registration; Human Actions and API: the case reads, Allowed actions, the
// action success body; Visibility and Access) and DATA's Decisions row
// "Fields computed at response time" (reads and action responses identical
// through `decorate`), with decision G187.
//
// Specs: the pre-flight writes the new RECUR-API spec of G187 (decorate
// parity, next free number under RECUR-API) and adds its ID to every
// annotation in this file. Until then the tests cite the specs whose
// behavior they extend: RECUR-API-009 (the action success body carries the
// case), RECUR-API-013 and RECUR-API-027 (the computed `allowedActions` and
// `policyRevision` of a case read), RECUR-ERR-006 (STALE_VERSION returns the
// latest case).
//
// Every state is reached through real evaluation and case actions
// (tests/helpers/server/recur-case-states.js). Roles: QA Lead and
// Operational Lead.
//
// Test data only: every name and MRN is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope, expectReadEnvelope } from '../../helpers/server/assertions.js';
import {
  ACTION_NOTE,
  EVIDENCE_NOTE,
  heldCase,
  logQaLeadAction,
  openFormalRetraining,
  openTargetedCoaching,
  prepareCaseStore,
  RESOLVE_NOTE,
  routedCase,
  startCaseServer,
} from '../../helpers/server/recur-case-states.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const LOWER_REASON = 'The pattern no longer warrants the higher tier.';
const REPLAY_KEY = '3a0c7e5d-61b2-4f8e-9d47-8c2b1e0f9a63';

let h;

beforeAll(async () => {
  await prepareCaseStore();
});

afterEach(async () => {
  await h?.close();
  h = null;
  await closeAllTestServers();
});

/** A fresh GET /api/recurrence-cases/:id as `key`; resolves to its `data`. */
async function freshRead(key, caseId) {
  const res = await h.readCase(key, caseId);
  expectReadEnvelope(res);
  return res.body.data;
}

/** The two computed fields of a case body. */
function computed(record) {
  return { allowedActions: record?.allowedActions, policyRevision: record?.policyRevision };
}

/** Asserts that `record` is the fresh read without its computed fields, as DATA sends `details.latest` (DATA-API-041). */
function expectUndecoratedRead(record, read) {
  expect(record, 'details.latest carries no allowedActions').not.toHaveProperty('allowedActions');
  expect(record, 'details.latest carries no policyRevision').not.toHaveProperty('policyRevision');
  const { allowedActions: _actions, policyRevision: _revision, ...projected } = read;
  expect(record).toEqual(projected);
}

/** Asserts that `record` carries the fresh read's computed fields and equals that read. */
function expectSameAsRead(record, read) {
  expect(record, 'the response carries allowedActions').toHaveProperty('allowedActions');
  expect(record, 'the response carries policyRevision').toHaveProperty('policyRevision');
  expect(computed(record)).toEqual(computed(read));
  expect(record).toEqual(read);
}

describe('the 2xx data of a case action', () => {
  // @spec RECUR-API-009, RECUR-API-013, RECUR-API-027, RECUR-API-028
  it('carries the QA Lead\'s allowedActions and the recorded policyRevision after Log action, equal to a fresh read', async () => {
    h = await startCaseServer();
    const { caseId } = await openTargetedCoaching(h);
    const before = h.stored(caseId);

    const res = await h.caseAction('qaLead', caseId, 'logAction', { note: ACTION_NOTE });

    const { data } = expectActionEnvelope(res, { primary: { id: caseId, version: before.version + 1 } });
    const read = await freshRead('qaLead', caseId);
    expect(read.status).toBe('action_logged');
    expect(read.allowedActions.length, 'a QA Lead may still act on an action_logged case').toBeGreaterThan(0);
    expectSameAsRead(data, read);
  });

  // @spec RECUR-API-009, RECUR-API-013, RECUR-API-027, RECUR-API-028
  it('carries the acting QA Lead\'s allowedActions and the policyRevision after Route to leadership, equal to the QA Lead\'s fresh read', async () => {
    h = await startCaseServer();
    const state = await logQaLeadAction(h, await openFormalRetraining(h));

    const res = await h.caseAction('qaLead', state.caseId, 'route', {});

    const { data } = expectActionEnvelope(res, { primary: { id: state.caseId } });
    const read = await freshRead('qaLead', state.caseId);
    expect(read.status).toBe('routed');
    expectSameAsRead(data, read);
  });

  // @spec RECUR-API-009, RECUR-API-013, RECUR-API-027, RECUR-API-028
  it('carries the Operational Lead\'s allowedActions and the policyRevision after logging completion evidence on a routed case', async () => {
    h = await startCaseServer();
    const state = await routedCase(h);

    const res = await h.caseAction('opsLead', state.caseId, 'logAction', { note: EVIDENCE_NOTE });

    const { data } = expectActionEnvelope(res, { primary: { id: state.caseId } });
    const read = await freshRead('opsLead', state.caseId);
    expect(read.allowedActions.map((entry) => entry.action)).toEqual(['logAction']);
    expectSameAsRead(data, read);
  });

  // @spec RECUR-API-009, RECUR-API-013, RECUR-API-027, RECUR-API-028
  it('carries the lowered requirement\'s allowedActions and the recorded policyRevision after Lower requirement', async () => {
    h = await startCaseServer();
    const state = await heldCase(h);

    const res = await h.caseAction('qaLead', state.caseId, 'confirmLowerTier', { reason: LOWER_REASON });

    const { data } = expectActionEnvelope(res, { primary: { id: state.caseId } });
    const read = await freshRead('qaLead', state.caseId);
    expect(read.requiredActionKey).toBe('targeted_coaching');
    expect(read.allowedActions.map((entry) => entry.action), 'nothing is held any more').not.toContain('confirmLowerTier');
    expect(read.policyRevision).toEqual(expect.objectContaining({ thresholds: expect.any(Object) }));
    expectSameAsRead(data, read);
  });

  // @spec RECUR-API-009, RECUR-API-013, RECUR-API-027, RECUR-API-028
  it('carries an empty allowedActions and the policyRevision after Resolve, equal to a fresh read', async () => {
    h = await startCaseServer();
    const state = await logQaLeadAction(h, await openTargetedCoaching(h));

    const res = await h.caseAction('qaLead', state.caseId, 'resolve', { note: RESOLVE_NOTE });

    const { data } = expectActionEnvelope(res, { primary: { id: state.caseId } });
    const read = await freshRead('qaLead', state.caseId);
    expect(read.status).toBe('resolved');
    expect(read.allowedActions).toEqual([]);
    expectSameAsRead(data, read);
  });
});

describe('an idempotent replay of a case action', () => {
  // @spec RECUR-API-009, RECUR-API-013, RECUR-API-027, RECUR-API-028
  it('carries the same allowedActions and policyRevision as a fresh read', async () => {
    h = await startCaseServer();
    const { caseId } = await openTargetedCoaching(h);
    const version = h.stored(caseId).version;

    const first = await h.caseAction('qaLead', caseId, 'logAction', { note: ACTION_NOTE }, { idempotencyKey: REPLAY_KEY });
    expectActionEnvelope(first, { primary: { id: caseId, version: version + 1 } });
    const replay = await h.caseAction('qaLead', caseId, 'logAction', { note: ACTION_NOTE }, { idempotencyKey: REPLAY_KEY, baseVersion: version });

    const { data } = expectActionEnvelope(replay, { primary: { id: caseId, version: version + 1 }, replay: true });
    const read = await freshRead('qaLead', caseId);
    expectSameAsRead(data, read);
  });
});

describe('the details.latest of a 409 STALE_VERSION', () => {
  // details.latest is never decorated (DATA-API-041): the projected case without the computed fields.
  // @spec RECUR-ERR-006, DATA-API-041
  it('is the QA Lead\'s projected case without the computed fields, equal to a fresh read without them', async () => {
    h = await startCaseServer();
    const state = await logQaLeadAction(h, await openTargetedCoaching(h));
    const current = h.stored(state.caseId);

    const res = await h.caseAction('qaLead', state.caseId, 'resolve', { note: RESOLVE_NOTE }, { baseVersion: current.version - 1 });

    const error = expectErrorEnvelope(res, { status: 409, code: 'STALE_VERSION', details: { version: current.version } });
    const read = await freshRead('qaLead', state.caseId);
    expectUndecoratedRead(error.details.latest, read);
  });

  // @spec RECUR-ERR-006, DATA-API-041
  it('is the Operational Lead\'s projected routed case without the computed fields, equal to a fresh read without them', async () => {
    h = await startCaseServer();
    const state = await routedCase(h);
    const current = h.stored(state.caseId);

    const res = await h.caseAction('opsLead', state.caseId, 'logAction', { note: EVIDENCE_NOTE }, { baseVersion: current.version - 1 });

    const error = expectErrorEnvelope(res, { status: 409, code: 'STALE_VERSION', details: { version: current.version } });
    const read = await freshRead('opsLead', state.caseId);
    expect(read.allowedActions.map((entry) => entry.action)).toEqual(['logAction']);
    expectUndecoratedRead(error.details.latest, read);
  });
});
