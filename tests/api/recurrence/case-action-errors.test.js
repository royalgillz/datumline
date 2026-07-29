// @vitest-environment node
//
// API tests for the refusals of the recurrence case actions (sub-slice 2f,
// area A4): visibility, staleness, permission, status, the four RECUR case
// state codes, business validation, the schema step, and DATA's normative
// check order between them.
//
// Expected behavior comes from docs/intent/recurrence/recurrence-design.md
// (Human Actions and API: the check table, Allowed actions, Version and
// system writes; Visibility and Access; Registration, Permission
// declarations) and its specs RECUR-ERR-*, RECUR-STATE-022 to 024,
// RECUR-API-008, 019 and 025, with DATA's Check order
// (docs/intent/data-platform/data-platform-design.md, Check order; Error
// envelope):
//   - schema (unknown field, `allowedActions` in the body, wrong type,
//     missing `baseVersion`) and the `Idempotency-Key` header are refused
//     with `422 VALIDATION_FAILED` before visibility;
//   - visibility `404 NOT_FOUND` (out of scope; QAS and Operational
//     Personnel; Operational Lead or Program Director on a never-routed case),
//     then `409 STALE_VERSION`, then `403 FORBIDDEN` with `details.action`
//     `recurrenceCases.<actionName>`, then `409 INVALID_TRANSITION`, then the
//     state codes ROUTING_NOT_REQUIRED, ROUTING_REQUIRED,
//     COMPLETION_EVIDENCE_REQUIRED, REQUIRED_ACTION_NOT_HELD, then
//     `422 VALIDATION_FAILED` at `fields.note` or `fields.reason`
//     (missing, under 10 characters after trimming, over 4,000).
//
// A winning 409 may also carry the failing validation paths in `fields`
// (DATA Error envelope), so the order tests assert only the winning code and
// its details.
//
// Test data only: every name and MRN is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  addOccurrence,
  adjustedCase,
  heldCase,
  logQaLeadAction,
  NINE_CHARS,
  openFormalRetraining,
  openTargetedCoaching,
  otherProgramCase,
  prepareCaseStore,
  resolvedCase,
  routedCase,
  startCaseServer,
  UNKNOWN_CASE_ID,
} from '../../helpers/server/recur-case-states.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const VALID_NOTE = 'Coaching session booked for Friday.';
const VALID_REASON = 'The pattern no longer warrants the higher tier.';
const TEN_CHARS = 'Ten chars.';
const LONG_4000 = 'a'.repeat(4000);
const LONG_4001 = 'a'.repeat(4001);
const PADDED_NINE = `   ${NINE_CHARS}   `;

/** The field each action's free text uses, and a valid value. */
const TEXT_FIELD = Object.freeze({
  logAction: { note: VALID_NOTE },
  route: {},
  resolve: { note: VALID_NOTE },
  confirmLowerTier: { reason: VALID_REASON },
});

const ALL_ACTIONS = Object.freeze(['logAction', 'route', 'resolve', 'confirmLowerTier']);

/** The statuses each action is allowed from for a QA Lead (Transition table). */
const QA_LEAD_ALLOWED_FROM = Object.freeze({
  logAction: ['open', 'action_logged', 'routed'],
  route: ['action_logged'],
  resolve: ['action_logged', 'routed'],
  confirmLowerTier: ['open', 'action_logged', 'routed'],
});

function expectInvalidTransition(res, { status, version, allowedFrom }) {
  const error = expectErrorEnvelope(res, { status: 409, code: 'INVALID_TRANSITION', details: { status, version } });
  expect([...error.details.allowedFrom].sort()).toEqual([...allowedFrom].sort());
  return error;
}

let h;

beforeAll(async () => {
  await prepareCaseStore();
});

afterEach(async () => {
  await h?.close();
  h = null;
  await closeAllTestServers();
});

describe('visibility (404 NOT_FOUND)', () => {
  // @spec RECUR-ERR-003
  it('answers 404 to a QA Lead reading or acting on a case of another program, in both directions', async () => {
    h = await startCaseServer();
    const other = await otherProgramCase(h);
    const haven = await openTargetedCoaching(h);
    const otherBefore = h.stored(other.caseId);
    const havenBefore = h.stored(haven.caseId);

    expectErrorEnvelope(await h.readCase('qaLead', other.caseId), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await h.caseAction('qaLead', other.caseId, 'logAction', { note: VALID_NOTE }), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await h.readCase('qaLeadOther', haven.caseId), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await h.caseAction('qaLeadOther', haven.caseId, 'logAction', { note: VALID_NOTE }), { status: 404, code: 'NOT_FOUND' });

    expect(h.stored(other.caseId)).toEqual(otherBefore);
    expect(h.stored(haven.caseId)).toEqual(havenBefore);
  });

  // @spec RECUR-ERR-004
  it('answers 404 to QAS and Operational Personnel reading or acting on any case, routed or not', async () => {
    h = await startCaseServer();
    const open = await openTargetedCoaching(h);
    const routed = await routedCase(h, { careNavigator: 'blake' });

    for (const key of ['qas', 'opsPersonnel']) {
      for (const { caseId } of [open, routed]) {
        const before = h.stored(caseId);
        expectErrorEnvelope(await h.readCase(key, caseId), { status: 404, code: 'NOT_FOUND' });
        expectErrorEnvelope(await h.caseAction(key, caseId, 'logAction', { note: VALID_NOTE }), { status: 404, code: 'NOT_FOUND' });
        expect(h.stored(caseId)).toEqual(before);
      }
    }
  });

  // @spec RECUR-ERR-005
  it('answers 404 to an Operational Lead or Program Director reading or acting on a case that has never been routed', async () => {
    h = await startCaseServer();
    const state = await logQaLeadAction(h, await openFormalRetraining(h));
    const before = h.stored(state.caseId);

    for (const key of ['opsLead', 'director']) {
      expectErrorEnvelope(await h.readCase(key, state.caseId), { status: 404, code: 'NOT_FOUND' });
      for (const name of ALL_ACTIONS) {
        expectErrorEnvelope(await h.caseAction(key, state.caseId, name, TEXT_FIELD[name]), { status: 404, code: 'NOT_FOUND' });
      }
    }
    expect(h.stored(state.caseId)).toEqual(before);
  });
});

describe('permission (403 FORBIDDEN)', () => {
  // @spec RECUR-ERR-007, RECUR-API-025
  it('refuses every action by a Program Director or an Administrator on a visible case with details.action recurrenceCases.<actionName>', async () => {
    h = await startCaseServer();
    const state = await routedCase(h);
    const before = h.stored(state.caseId);

    for (const key of ['director', 'admin']) {
      for (const name of ALL_ACTIONS) {
        const res = await h.caseAction(key, state.caseId, name, TEXT_FIELD[name]);
        expectErrorEnvelope(res, { status: 403, code: 'FORBIDDEN', details: { action: `recurrenceCases.${name}` } });
      }
    }
    expect(h.stored(state.caseId)).toEqual(before);
  });

  // @spec RECUR-ERR-007, RECUR-API-025
  it('refuses an Administrator logAction on a never-routed open case with details.action recurrenceCases.logAction', async () => {
    h = await startCaseServer();
    const { caseId } = await openTargetedCoaching(h);

    const res = await h.caseAction('admin', caseId, 'logAction', { note: VALID_NOTE });

    expectErrorEnvelope(res, { status: 403, code: 'FORBIDDEN', details: { action: 'recurrenceCases.logAction' } });
    expect(h.stored(caseId).status).toBe('open');
  });

  // @spec RECUR-ERR-008, RECUR-API-025
  it('refuses route, resolve and confirmLowerTier by an Operational Lead on a routed case with details.action naming each action', async () => {
    h = await startCaseServer();
    const state = await routedCase(h, { evidence: true });
    const before = h.stored(state.caseId);

    for (const name of ['route', 'resolve', 'confirmLowerTier']) {
      const res = await h.caseAction('opsLead', state.caseId, name, TEXT_FIELD[name]);
      expectErrorEnvelope(res, { status: 403, code: 'FORBIDDEN', details: { action: `recurrenceCases.${name}` } });
    }
    expect(h.stored(state.caseId)).toEqual(before);
  });
});

describe('status (409 INVALID_TRANSITION)', () => {
  // @spec RECUR-ERR-009, RECUR-STATE-022, RECUR-STATE-023
  it('allows route only from action_logged and resolve only from action_logged or routed', async () => {
    h = await startCaseServer();
    const open = await openTargetedCoaching(h);
    const routed = await routedCase(h, { careNavigator: 'blake' });
    const openVersion = h.stored(open.caseId).version;
    const routedVersion = h.stored(routed.caseId).version;

    expectInvalidTransition(await h.caseAction('qaLead', open.caseId, 'route', {}), { status: 'open', version: openVersion, allowedFrom: ['action_logged'] });
    expectInvalidTransition(await h.caseAction('qaLead', open.caseId, 'resolve', { note: VALID_NOTE }), {
      status: 'open',
      version: openVersion,
      allowedFrom: ['action_logged', 'routed'],
    });
    expectInvalidTransition(await h.caseAction('qaLead', routed.caseId, 'route', {}), { status: 'routed', version: routedVersion, allowedFrom: ['action_logged'] });

    expect(h.stored(open.caseId).version).toBe(openVersion);
    expect(h.stored(routed.caseId).version).toBe(routedVersion);
  });

  // @spec RECUR-STATE-024, RECUR-ERR-009
  it('allows no human action on a resolved or an adjusted_below_threshold case', async () => {
    h = await startCaseServer();
    const resolved = await resolvedCase(h);
    const adjusted = await adjustedCase(h, { careNavigator: 'blake' });

    for (const [{ caseId }, status] of [
      [resolved, 'resolved'],
      [adjusted, 'adjusted_below_threshold'],
    ]) {
      const before = h.stored(caseId);
      const read = await h.readCase('qaLead', caseId);
      expect(read.status, read.text).toBe(200);
      expect(read.body.data.allowedActions).toEqual([]);
      for (const name of ALL_ACTIONS) {
        expectInvalidTransition(await h.caseAction('qaLead', caseId, name, TEXT_FIELD[name]), {
          status,
          version: before.version,
          allowedFrom: QA_LEAD_ALLOWED_FROM[name],
        });
      }
      expect(h.stored(caseId)).toEqual(before);
    }
  });

  // @spec RECUR-ERR-010
  it('answers 409 INVALID_TRANSITION with allowedFrom routed to an Operational Lead logging evidence on a visible case that is no longer routed', async () => {
    h = await startCaseServer();
    const state = await resolvedCase(h, { routed: true });
    const before = h.stored(state.caseId);
    const read = await h.readCase('opsLead', state.caseId);
    expect(read.status, read.text).toBe(200);

    const res = await h.caseAction('opsLead', state.caseId, 'logAction', { note: VALID_NOTE });

    expectInvalidTransition(res, { status: 'resolved', version: before.version, allowedFrom: ['routed'] });
    expect(h.stored(state.caseId)).toEqual(before);
  });
});

describe('case state codes (409)', () => {
  // @spec RECUR-ERR-011
  it('answers ROUTING_NOT_REQUIRED with details.requiredActionKey to route on an action_logged targeted_coaching case', async () => {
    h = await startCaseServer();
    const state = await logQaLeadAction(h, await openTargetedCoaching(h));
    const before = h.stored(state.caseId);

    const res = await h.caseAction('qaLead', state.caseId, 'route', {});

    expectErrorEnvelope(res, { status: 409, code: 'ROUTING_NOT_REQUIRED', details: { requiredActionKey: 'targeted_coaching' } });
    expect(h.stored(state.caseId)).toEqual(before);
  });

  // @spec RECUR-ERR-012
  it('answers ROUTING_REQUIRED with details.requiredActionKey to resolve on an action_logged formal_retraining case', async () => {
    h = await startCaseServer();
    const state = await logQaLeadAction(h, await openFormalRetraining(h));
    const before = h.stored(state.caseId);

    const res = await h.caseAction('qaLead', state.caseId, 'resolve', { note: VALID_NOTE });

    expectErrorEnvelope(res, { status: 409, code: 'ROUTING_REQUIRED', details: { requiredActionKey: 'formal_retraining' } });
    expect(h.stored(state.caseId)).toEqual(before);
  });

  // @spec RECUR-ERR-013, RECUR-STATE-018
  it('answers COMPLETION_EVIDENCE_REQUIRED with the routing time as details.evidenceCutoffIso on a routed case without evidence, a QA Lead note not counting as evidence', async () => {
    h = await startCaseServer();
    const state = await routedCase(h);
    const routedAtIso = h.stored(state.caseId).routings[0].routedAtIso;

    const first = await h.caseAction('qaLead', state.caseId, 'resolve', { note: VALID_NOTE });
    expectErrorEnvelope(first, { status: 409, code: 'COMPLETION_EVIDENCE_REQUIRED', details: { evidenceCutoffIso: routedAtIso } });

    await h.mustAct('qaLead', state.caseId, 'logAction', { note: 'Asked leadership for an update on the plan.' });
    const before = h.stored(state.caseId);
    const second = await h.caseAction('qaLead', state.caseId, 'resolve', { note: VALID_NOTE });

    expectErrorEnvelope(second, { status: 409, code: 'COMPLETION_EVIDENCE_REQUIRED', details: { evidenceCutoffIso: routedAtIso } });
    expect(h.stored(state.caseId)).toEqual(before);
  });

  // @spec RECUR-ERR-014
  it('answers REQUIRED_ACTION_NOT_HELD with both tiers to confirmLowerTier on cases whose required tier is not above the computed tier', async () => {
    h = await startCaseServer();
    const open = await openTargetedCoaching(h);
    const routed = await routedCase(h, { careNavigator: 'blake' });

    expectErrorEnvelope(await h.caseAction('qaLead', open.caseId, 'confirmLowerTier', { reason: VALID_REASON }), {
      status: 409,
      code: 'REQUIRED_ACTION_NOT_HELD',
      details: { requiredActionKey: 'targeted_coaching', computedActionKey: 'targeted_coaching' },
    });
    expectErrorEnvelope(await h.caseAction('qaLead', routed.caseId, 'confirmLowerTier', { reason: VALID_REASON }), {
      status: 409,
      code: 'REQUIRED_ACTION_NOT_HELD',
      details: { requiredActionKey: 'formal_retraining', computedActionKey: 'formal_retraining' },
    });
    expect(h.stored(open.caseId).tierChanges.some((t) => t.direction === 'down_confirmed')).toBe(false);
  });
});

describe('business validation (422 VALIDATION_FAILED)', () => {
  // @spec RECUR-ERR-015
  it('refuses a logAction note that is missing, 9 characters after trimming or 4,001 characters at fields.note, and accepts 10 characters', async () => {
    h = await startCaseServer();
    const { caseId } = await openTargetedCoaching(h);
    const before = h.stored(caseId);

    for (const fields of [{}, { note: PADDED_NINE }, { note: LONG_4001 }]) {
      expectErrorEnvelope(await h.caseAction('qaLead', caseId, 'logAction', fields), { status: 422, code: 'VALIDATION_FAILED', fields: ['note'] });
    }
    expect(h.stored(caseId)).toEqual(before);

    const ok = await h.caseAction('qaLead', caseId, 'logAction', { note: TEN_CHARS });
    expect(ok.status, ok.text).toBe(200);
    expect(h.stored(caseId).actionLog.at(-1)).toMatchObject({ type: 'action', note: TEN_CHARS });
  });

  // @spec RECUR-ERR-015
  it('refuses a resolve note that is missing, 9 characters or 4,001 characters at fields.note, and accepts 4,000 characters', async () => {
    h = await startCaseServer();
    const state = await logQaLeadAction(h, await openTargetedCoaching(h));
    const before = h.stored(state.caseId);

    for (const fields of [{}, { note: PADDED_NINE }, { note: LONG_4001 }]) {
      expectErrorEnvelope(await h.caseAction('qaLead', state.caseId, 'resolve', fields), { status: 422, code: 'VALIDATION_FAILED', fields: ['note'] });
    }
    expect(h.stored(state.caseId)).toEqual(before);

    const ok = await h.caseAction('qaLead', state.caseId, 'resolve', { note: LONG_4000 });
    expect(ok.status, ok.text).toBe(200);
    expect(h.stored(state.caseId).resolutions.at(-1).note).toBe(LONG_4000);
  });

  // @spec RECUR-ERR-016
  it('refuses a present route note of 9 or 4,001 characters at fields.note and stores a 10-character note', async () => {
    h = await startCaseServer();
    const state = await logQaLeadAction(h, await openFormalRetraining(h));
    const before = h.stored(state.caseId);

    for (const note of [PADDED_NINE, LONG_4001]) {
      expectErrorEnvelope(await h.caseAction('qaLead', state.caseId, 'route', { note }), { status: 422, code: 'VALIDATION_FAILED', fields: ['note'] });
    }
    expect(h.stored(state.caseId)).toEqual(before);

    const ok = await h.caseAction('qaLead', state.caseId, 'route', { note: TEN_CHARS });
    expect(ok.status, ok.text).toBe(200);
    expect(h.stored(state.caseId).routings.at(-1).note).toBe(TEN_CHARS);
  });

  // @spec RECUR-ERR-017
  it('refuses a confirmLowerTier reason that is missing, 9 characters or 4,001 characters at fields.reason', async () => {
    h = await startCaseServer();
    const state = await heldCase(h);
    const before = h.stored(state.caseId);

    for (const fields of [{}, { reason: PADDED_NINE }, { reason: LONG_4001 }]) {
      expectErrorEnvelope(await h.caseAction('qaLead', state.caseId, 'confirmLowerTier', fields), { status: 422, code: 'VALIDATION_FAILED', fields: ['reason'] });
    }
    expect(h.stored(state.caseId)).toEqual(before);
    expect(h.stored(state.caseId).requiredActionKey).toBe('formal_retraining');
  });
});

describe('schema step and headers', () => {
  // @spec RECUR-ERR-002, RECUR-API-019
  it('refuses an unknown field, allowedActions, and fields of the wrong type with 422 before visibility', async () => {
    h = await startCaseServer();
    const { caseId } = await openTargetedCoaching(h);
    const before = h.stored(caseId);
    const qaLead = await h.as('qaLead');
    const qas = await h.as('qas');

    const cases = [
      [{ baseVersion: before.version, note: VALID_NOTE, unexpected: true }, 'unexpected'],
      [{ baseVersion: before.version, note: VALID_NOTE, allowedActions: [] }, 'allowedActions'],
      [{ baseVersion: before.version, note: 42 }, 'note'],
      [{ baseVersion: 'one', note: VALID_NOTE }, 'baseVersion'],
    ];
    for (const [body, path] of cases) {
      // A QA Lead on a case ID nobody holds, and a QAS who cannot see the case: both get the schema 422, not 404.
      for (const [client, id] of [
        [qaLead, UNKNOWN_CASE_ID],
        [qas, caseId],
      ]) {
        const res = await client.action('recurrenceCases', id, 'logAction', body);
        const error = expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED' });
        expect(Object.keys(error.fields)).toContain(path);
      }
    }
    const route = await qaLead.action('recurrenceCases', caseId, 'route', { baseVersion: before.version, allowedActions: [{ action: 'route' }] });
    expect(Object.keys(expectErrorEnvelope(route, { status: 422, code: 'VALIDATION_FAILED' }).fields)).toContain('allowedActions');
    expect(h.stored(caseId)).toEqual(before);
  });

  // @spec RECUR-API-008
  it('requires the Idempotency-Key header and baseVersion on every case action', async () => {
    h = await startCaseServer();
    const state = await logQaLeadAction(h, await openTargetedCoaching(h));
    const before = h.stored(state.caseId);
    const qaLead = await h.as('qaLead');

    for (const name of ALL_ACTIONS) {
      const noKey = await qaLead.action('recurrenceCases', state.caseId, name, { baseVersion: before.version, ...TEXT_FIELD[name] }, { idempotencyKey: null });
      expectErrorEnvelope(noKey, { status: 422, code: 'VALIDATION_FAILED', fields: ['header.Idempotency-Key'] });

      const noBase = await qaLead.action('recurrenceCases', state.caseId, name, { ...TEXT_FIELD[name] });
      expectErrorEnvelope(noBase, { status: 422, code: 'VALIDATION_FAILED', fields: ['baseVersion'] });
    }
    expect(h.stored(state.caseId)).toEqual(before);
  });
});

describe('staleness (409 STALE_VERSION)', () => {
  // @spec RECUR-ERR-006
  it('changes nothing and returns the latest case with baseVersion and version when baseVersion is stale', async () => {
    h = await startCaseServer();
    const state = await logQaLeadAction(h, await openTargetedCoaching(h));
    const before = h.stored(state.caseId);
    const stale = before.version - 1;

    const res = await h.caseAction('qaLead', state.caseId, 'logAction', { note: VALID_NOTE }, { baseVersion: stale });

    const error = expectErrorEnvelope(res, { status: 409, code: 'STALE_VERSION', details: { baseVersion: stale, version: before.version } });
    expect(error.details.latest).toMatchObject({ id: state.caseId, version: before.version, status: 'action_logged', count: 2 });
    expect(h.stored(state.caseId)).toEqual(before);
  });

  // @spec RECUR-ERR-018, RECUR-API-020
  it('rejects a QA Lead action based on the version read before an inline escalation with 409 STALE_VERSION carrying the escalated case', async () => {
    h = await startCaseServer();
    const state = await openTargetedCoaching(h);
    const read = await h.readCase('qaLead', state.caseId);
    expect(read.status, read.text).toBe(200);
    const seen = read.body.data.version;

    await addOccurrence(h, state);
    const escalated = h.stored(state.caseId);
    expect(escalated).toMatchObject({ status: 'open', count: 3, requiredActionKey: 'formal_retraining' });
    expect(escalated.version).toBe(seen + 1);

    const res = await h.caseAction('qaLead', state.caseId, 'logAction', { note: VALID_NOTE }, { baseVersion: seen });

    const error = expectErrorEnvelope(res, { status: 409, code: 'STALE_VERSION', details: { baseVersion: seen, version: escalated.version } });
    expect(error.details.latest).toMatchObject({ id: state.caseId, version: escalated.version, requiredActionKey: 'formal_retraining', count: 3, status: 'open' });
    expect(h.stored(state.caseId)).toEqual(escalated);

    const retry = await h.caseAction('qaLead', state.caseId, 'logAction', { note: VALID_NOTE }, { baseVersion: error.details.latest.version });
    expect(retry.status, retry.text).toBe(200);
    expect(h.stored(state.caseId)).toMatchObject({ status: 'action_logged', version: escalated.version + 1 });
  });
});

describe('check order', () => {
  // @spec RECUR-ERR-001
  it('ranks visibility before staleness: a QAS with a stale baseVersion gets 404', async () => {
    h = await startCaseServer();
    const state = await logQaLeadAction(h, await openTargetedCoaching(h));
    const stale = h.stored(state.caseId).version - 1;

    expectErrorEnvelope(await h.caseAction('qas', state.caseId, 'logAction', { note: VALID_NOTE }, { baseVersion: stale }), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await h.caseAction('opsLead', state.caseId, 'logAction', { note: VALID_NOTE }, { baseVersion: stale }), { status: 404, code: 'NOT_FOUND' });
  });

  // @spec RECUR-ERR-001
  it('ranks staleness before permission: a Program Director or Administrator with a stale baseVersion gets 409 STALE_VERSION', async () => {
    h = await startCaseServer();
    const state = await routedCase(h);
    const version = h.stored(state.caseId).version;

    for (const key of ['director', 'admin']) {
      const res = await h.caseAction(key, state.caseId, 'resolve', { note: VALID_NOTE }, { baseVersion: version - 1 });
      expectErrorEnvelope(res, { status: 409, code: 'STALE_VERSION', details: { baseVersion: version - 1, version } });
    }
  });

  // @spec RECUR-ERR-001
  it('ranks permission before status and validation: 403 for an Administrator resolve on an open case, an Operational Lead route on a routed case and a Program Director logAction without a note', async () => {
    h = await startCaseServer();
    const open = await openTargetedCoaching(h);
    const routed = await routedCase(h, { careNavigator: 'blake' });

    expectErrorEnvelope(await h.caseAction('admin', open.caseId, 'resolve', { note: VALID_NOTE }), {
      status: 403,
      code: 'FORBIDDEN',
      details: { action: 'recurrenceCases.resolve' },
    });
    expectErrorEnvelope(await h.caseAction('opsLead', routed.caseId, 'route', {}), { status: 403, code: 'FORBIDDEN', details: { action: 'recurrenceCases.route' } });
    expectErrorEnvelope(await h.caseAction('director', routed.caseId, 'logAction', {}), { status: 403, code: 'FORBIDDEN', details: { action: 'recurrenceCases.logAction' } });
  });

  // @spec RECUR-ERR-001
  it('ranks status before the case state codes and validation: route on an open targeted_coaching case and resolve on an open formal_retraining case give INVALID_TRANSITION', async () => {
    h = await startCaseServer();
    const targeted = await openTargetedCoaching(h);
    const formal = await openFormalRetraining(h, { careNavigator: 'blake' });
    const resolved = await resolvedCase(h, { careNavigator: 'jordanA' });

    expectInvalidTransition(await h.caseAction('qaLead', targeted.caseId, 'route', {}), {
      status: 'open',
      version: h.stored(targeted.caseId).version,
      allowedFrom: ['action_logged'],
    });
    expectInvalidTransition(await h.caseAction('qaLead', formal.caseId, 'resolve', { note: VALID_NOTE }), {
      status: 'open',
      version: h.stored(formal.caseId).version,
      allowedFrom: ['action_logged', 'routed'],
    });
    expectInvalidTransition(await h.caseAction('qaLead', resolved.caseId, 'logAction', {}), {
      status: 'resolved',
      version: h.stored(resolved.caseId).version,
      allowedFrom: ['open', 'action_logged', 'routed'],
    });
  });

  // @spec RECUR-ERR-001
  it('ranks ROUTING_NOT_REQUIRED and ROUTING_REQUIRED before note validation', async () => {
    h = await startCaseServer();
    const targeted = await logQaLeadAction(h, await openTargetedCoaching(h));
    const formal = await logQaLeadAction(h, await openFormalRetraining(h, { careNavigator: 'blake' }));

    expectErrorEnvelope(await h.caseAction('qaLead', targeted.caseId, 'route', { note: NINE_CHARS }), {
      status: 409,
      code: 'ROUTING_NOT_REQUIRED',
      details: { requiredActionKey: 'targeted_coaching' },
    });
    expectErrorEnvelope(await h.caseAction('qaLead', formal.caseId, 'resolve', {}), {
      status: 409,
      code: 'ROUTING_REQUIRED',
      details: { requiredActionKey: 'formal_retraining' },
    });
  });

  // @spec RECUR-ERR-001
  it('ranks COMPLETION_EVIDENCE_REQUIRED and REQUIRED_ACTION_NOT_HELD before note and reason validation', async () => {
    h = await startCaseServer();
    const routed = await routedCase(h);
    const notHeld = await openTargetedCoaching(h, { careNavigator: 'blake' });

    expectErrorEnvelope(await h.caseAction('qaLead', routed.caseId, 'resolve', { note: NINE_CHARS }), {
      status: 409,
      code: 'COMPLETION_EVIDENCE_REQUIRED',
      details: { evidenceCutoffIso: h.stored(routed.caseId).routings[0].routedAtIso },
    });
    expectErrorEnvelope(await h.caseAction('qaLead', notHeld.caseId, 'confirmLowerTier', {}), {
      status: 409,
      code: 'REQUIRED_ACTION_NOT_HELD',
      details: { requiredActionKey: 'targeted_coaching', computedActionKey: 'targeted_coaching' },
    });
  });
});
