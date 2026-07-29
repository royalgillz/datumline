// @vitest-environment node
//
// API tests for the notification requests and audit events of the human
// recurrence case actions (sub-slice 2f, area A4).
//
// Expected behavior comes from docs/intent/recurrence/recurrence-design.md
// (Notification Requests, including Actor fields and Recheck requests; Audit
// Events) and its specs RECUR-NOTIF-* and RECUR-AUDIT-*, with NOTIF's request
// shape (docs/intent/notifications/notifications-design.md, Notification
// request; Actor exclusion) and DATA's audit event store
// (docs/intent/data-platform/data-platform-design.md, Audit Event Store):
//   - each case action queues its requests with `tx.requestNotifications` in
//     the action's own transaction (the stub NOTIF records one call per
//     transaction with that transaction's request ID);
//   - a `notify` request is exactly `{ kind: "notify", type, entity:
//     { entityType: "recurrence_case", entityId }, programCode, occurrenceRef,
//     actorUserId, causedByUserId }`: no `context`, recipients, display names
//     or note text; `occurrenceRef` is the `id` of the element the action
//     appended, `actorUserId` the session user and `causedByUserId` null
//     (NOTIF: set only when a job completes something a person started);
//   - `logAction` from `open` sends only `{ kind: "recheck", entity }`; a QA
//     Lead note on an `action_logged` case sends nothing;
//   - each change appends exactly one audit event with `entityType:
//     "recurrence_case"`, `entityId`, `programCode`, `action`, the session
//     user as actor, and `details.before` / `details.after` holding `count`,
//     `requiredActionKey`, `computedActionKey` and `status`; notes and
//     reasons never appear in `details`; automatic changes add `cause`.
//
// Test data only: every name and MRN is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  addOccurrence,
  auditSides,
  heldCase,
  latestTierChange,
  logQaLeadAction,
  openFormalRetraining,
  openTargetedCoaching,
  prepareCaseStore,
  RECUR_ACCOUNTS,
  routeCase,
  routedCase,
  startCaseServer,
} from '../../helpers/server/recur-case-states.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const QA_LEAD = RECUR_ACCOUNTS.qaLead;
const OPS_LEAD = RECUR_ACCOUNTS.opsLead;
const SECRET_NOTE = 'Discussed the missed callback in private coaching.';
const SECRET_REASON = 'Only two calls remain after the rework reopening.';
const NOTIFY_KEYS = ['actorUserId', 'causedByUserId', 'entity', 'kind', 'occurrenceRef', 'programCode', 'type'];

let h;

beforeAll(async () => {
  await prepareCaseStore();
});

afterEach(async () => {
  await h?.close();
  h = null;
  await closeAllTestServers();
});

/**
 * Runs one case action and returns the response, the notify calls made by
 * its transactions and the requests naming the case.
 */
async function actWithEffects(key, caseId, name, fields) {
  const mark = h.notifyMark();
  const auditCountBefore = h.auditEventsFor(caseId).length;
  const res = await h.caseAction(key, caseId, name, fields);
  expect(res.status, res.text).toBe(200);
  const requestId = res.headers['x-request-id'];
  const calls = h.notifyCallsSince(mark).filter((call) => call.requestId === requestId);
  return {
    res,
    atIso: h.clock.nowIso(),
    calls,
    requests: h.caseRequestsSince(mark, caseId),
    newAuditEvents: h.auditEventsFor(caseId).slice(auditCountBefore),
  };
}

/** Asserts the one notify request of an action. */
function expectOneNotify(requests, { type, caseId, occurrenceRef, actorUserId }) {
  const notifies = requests.filter((r) => r.kind === 'notify');
  expect(notifies).toHaveLength(1);
  const [request] = notifies;
  expect(Object.keys(request).sort()).toEqual(NOTIFY_KEYS);
  expect(request).toEqual({
    kind: 'notify',
    type,
    entity: { entityType: 'recurrence_case', entityId: caseId },
    programCode: 'HAVEN',
    occurrenceRef,
    actorUserId,
    causedByUserId: null,
  });
  return request;
}

/** Asserts the one audit event of a human case action. */
function expectOneAudit({ res, newAuditEvents }, { caseId, action, actor, before, after, forbiddenText }) {
  expect(newAuditEvents).toHaveLength(1);
  const [event] = newAuditEvents;
  expect(res.body.meta.auditEventIds).toEqual([event.id]);
  expect(event).toMatchObject({
    entityType: 'recurrence_case',
    entityId: caseId,
    programCode: 'HAVEN',
    action,
    actorUserId: actor.id,
    actorRole: actor.role,
    source: 'user',
  });
  const sides = auditSides(event);
  expect(sides.before).toMatchObject(before);
  expect(sides.after).toMatchObject(after);
  if (forbiddenText) expect(JSON.stringify(event.details)).not.toContain(forbiddenText);
  return event;
}

describe('logAction effects', () => {
  // @spec RECUR-NOTIF-001, RECUR-NOTIF-017, RECUR-NOTIF-020, RECUR-AUDIT-001, RECUR-AUDIT-002, RECUR-AUDIT-004, RECUR-AUDIT-008, RECUR-AUDIT-010
  it('from open: sends only a recheck naming the case in the action transaction and appends one recurrence_case.action_logged event without the note', async () => {
    h = await startCaseServer();
    const { caseId } = await openTargetedCoaching(h);

    const effects = await actWithEffects('qaLead', caseId, 'logAction', { note: SECRET_NOTE });

    expect(effects.calls).toHaveLength(1);
    expect(effects.calls[0].requests).toEqual(effects.requests);
    expect(effects.requests).toEqual([{ kind: 'recheck', entity: { entityType: 'recurrence_case', entityId: caseId } }]);
    expectOneAudit(effects, {
      caseId,
      action: 'recurrence_case.action_logged',
      actor: QA_LEAD,
      before: { count: 2, requiredActionKey: 'targeted_coaching', computedActionKey: 'targeted_coaching', status: 'open' },
      after: { count: 2, requiredActionKey: 'targeted_coaching', computedActionKey: 'targeted_coaching', status: 'action_logged' },
      forbiddenText: SECRET_NOTE,
    });
  });

  // @spec RECUR-NOTIF-017, RECUR-AUDIT-001, RECUR-AUDIT-010
  it('on an action_logged case: sends no request naming the case and appends one recurrence_case.action_logged event', async () => {
    h = await startCaseServer();
    const state = await logQaLeadAction(h, await openTargetedCoaching(h));

    const effects = await actWithEffects('qaLead2', state.caseId, 'logAction', { note: SECRET_NOTE });

    expect(effects.requests).toEqual([]);
    expectOneAudit(effects, {
      caseId: state.caseId,
      action: 'recurrence_case.action_logged',
      actor: RECUR_ACCOUNTS.qaLead2,
      before: { count: 2, status: 'action_logged' },
      after: { count: 2, status: 'action_logged' },
      forbiddenText: SECRET_NOTE,
    });
  });

  // @spec RECUR-NOTIF-013, RECUR-NOTIF-002, RECUR-NOTIF-003, RECUR-NOTIF-004, RECUR-AUDIT-010
  it('on a routed case by a QA Lead: requests recurrence_action_logged with the new actionLog entry as occurrenceRef and the QA Lead as actor', async () => {
    h = await startCaseServer();
    const state = await routedCase(h);

    const effects = await actWithEffects('qaLead', state.caseId, 'logAction', { note: SECRET_NOTE });

    const entry = h.stored(state.caseId).actionLog.at(-1);
    expect(entry).toMatchObject({ type: 'action', atIso: effects.atIso });
    expectOneNotify(effects.requests, { type: 'recurrence_action_logged', caseId: state.caseId, occurrenceRef: entry.id, actorUserId: QA_LEAD.id });
    expect(JSON.stringify(effects.requests)).not.toContain(SECRET_NOTE);
    expectOneAudit(effects, {
      caseId: state.caseId,
      action: 'recurrence_case.action_logged',
      actor: QA_LEAD,
      before: { status: 'routed', requiredActionKey: 'formal_retraining' },
      after: { status: 'routed', requiredActionKey: 'formal_retraining' },
      forbiddenText: SECRET_NOTE,
    });
  });

  // @spec RECUR-NOTIF-014, RECUR-NOTIF-002, RECUR-NOTIF-003, RECUR-NOTIF-004, RECUR-AUDIT-011, RECUR-AUDIT-004, RECUR-AUDIT-008
  it('by an Operational Lead: requests recurrence_evidence_logged with the completion_evidence entry as occurrenceRef and appends recurrence_case.completion_evidence_logged by the Operational Lead', async () => {
    h = await startCaseServer();
    const state = await routedCase(h);

    const effects = await actWithEffects('opsLead', state.caseId, 'logAction', { note: SECRET_NOTE });

    const entry = h.stored(state.caseId).actionLog.at(-1);
    expect(entry).toMatchObject({ type: 'completion_evidence', byUserId: OPS_LEAD.id });
    expectOneNotify(effects.requests, { type: 'recurrence_evidence_logged', caseId: state.caseId, occurrenceRef: entry.id, actorUserId: OPS_LEAD.id });
    expect(JSON.stringify(effects.requests)).not.toContain(SECRET_NOTE);
    expectOneAudit(effects, {
      caseId: state.caseId,
      action: 'recurrence_case.completion_evidence_logged',
      actor: OPS_LEAD,
      before: { count: 3, requiredActionKey: 'formal_retraining', computedActionKey: 'formal_retraining', status: 'routed' },
      after: { count: 3, requiredActionKey: 'formal_retraining', computedActionKey: 'formal_retraining', status: 'routed' },
      forbiddenText: SECRET_NOTE,
    });
  });
});

describe('route effects', () => {
  // @spec RECUR-NOTIF-015, RECUR-NOTIF-001, RECUR-NOTIF-002, RECUR-NOTIF-003, RECUR-NOTIF-004, RECUR-AUDIT-012, RECUR-AUDIT-002, RECUR-AUDIT-008
  it('requests recurrence_case_routed with the routing entry as occurrenceRef and appends recurrence_case.routed from action_logged to routed', async () => {
    h = await startCaseServer();
    const state = await logQaLeadAction(h, await openFormalRetraining(h));

    const effects = await actWithEffects('qaLead', state.caseId, 'route', { note: SECRET_NOTE });

    const routing = h.stored(state.caseId).routings.at(-1);
    expect(effects.calls).toHaveLength(1);
    expectOneNotify(effects.requests, { type: 'recurrence_case_routed', caseId: state.caseId, occurrenceRef: routing.id, actorUserId: QA_LEAD.id });
    expect(JSON.stringify(effects.requests)).not.toContain(SECRET_NOTE);
    expectOneAudit(effects, {
      caseId: state.caseId,
      action: 'recurrence_case.routed',
      actor: QA_LEAD,
      before: { count: 3, requiredActionKey: 'formal_retraining', computedActionKey: 'formal_retraining', status: 'action_logged' },
      after: { count: 3, requiredActionKey: 'formal_retraining', computedActionKey: 'formal_retraining', status: 'routed' },
      forbiddenText: SECRET_NOTE,
    });
  });
});

describe('resolve effects', () => {
  // @spec RECUR-NOTIF-016, RECUR-NOTIF-002, RECUR-NOTIF-003, RECUR-NOTIF-004, RECUR-AUDIT-013, RECUR-AUDIT-002, RECUR-AUDIT-008
  it('on an action_logged targeted_coaching case: requests recurrence_case_resolved with the resolution as occurrenceRef and appends recurrence_case.resolved', async () => {
    h = await startCaseServer();
    const state = await logQaLeadAction(h, await openTargetedCoaching(h));

    const effects = await actWithEffects('qaLead', state.caseId, 'resolve', { note: SECRET_NOTE });

    const resolution = h.stored(state.caseId).resolutions.at(-1);
    expectOneNotify(effects.requests, { type: 'recurrence_case_resolved', caseId: state.caseId, occurrenceRef: resolution.id, actorUserId: QA_LEAD.id });
    expect(JSON.stringify(effects.requests)).not.toContain(SECRET_NOTE);
    expectOneAudit(effects, {
      caseId: state.caseId,
      action: 'recurrence_case.resolved',
      actor: QA_LEAD,
      before: { count: 2, requiredActionKey: 'targeted_coaching', computedActionKey: 'targeted_coaching', status: 'action_logged' },
      after: { count: 2, requiredActionKey: 'targeted_coaching', computedActionKey: 'targeted_coaching', status: 'resolved' },
      forbiddenText: SECRET_NOTE,
    });
  });

  // @spec RECUR-NOTIF-016, RECUR-AUDIT-013, RECUR-NOTIF-004
  it('on a routed case with evidence: requests recurrence_case_resolved from the resolving QA Lead and appends recurrence_case.resolved from routed', async () => {
    h = await startCaseServer();
    const state = await routedCase(h, { evidence: true });

    const effects = await actWithEffects('qaLead2', state.caseId, 'resolve', { note: SECRET_NOTE });

    const resolution = h.stored(state.caseId).resolutions.at(-1);
    expectOneNotify(effects.requests, {
      type: 'recurrence_case_resolved',
      caseId: state.caseId,
      occurrenceRef: resolution.id,
      actorUserId: RECUR_ACCOUNTS.qaLead2.id,
    });
    expectOneAudit(effects, {
      caseId: state.caseId,
      action: 'recurrence_case.resolved',
      actor: RECUR_ACCOUNTS.qaLead2,
      before: { count: 3, requiredActionKey: 'formal_retraining', status: 'routed' },
      after: { count: 3, requiredActionKey: 'formal_retraining', status: 'resolved' },
      forbiddenText: SECRET_NOTE,
    });
  });
});

describe('confirmLowerTier effects', () => {
  // @spec RECUR-NOTIF-010, RECUR-NOTIF-002, RECUR-NOTIF-003, RECUR-NOTIF-004, RECUR-AUDIT-015, RECUR-AUDIT-002, RECUR-AUDIT-008
  it('requests recurrence_tier_lowered with the down_confirmed entry as occurrenceRef and appends recurrence_case.required_action_lowered from formal_retraining to targeted_coaching without the reason', async () => {
    h = await startCaseServer();
    const state = await heldCase(h);

    const effects = await actWithEffects('qaLead', state.caseId, 'confirmLowerTier', { reason: SECRET_REASON });

    const down = latestTierChange(h.stored(state.caseId), 'down_confirmed');
    expect(down.atIso).toBe(effects.atIso);
    expectOneNotify(effects.requests, { type: 'recurrence_tier_lowered', caseId: state.caseId, occurrenceRef: down.id, actorUserId: QA_LEAD.id });
    expect(JSON.stringify(effects.requests)).not.toContain(SECRET_REASON);
    expectOneAudit(effects, {
      caseId: state.caseId,
      action: 'recurrence_case.required_action_lowered',
      actor: QA_LEAD,
      before: { count: 2, requiredActionKey: 'formal_retraining', computedActionKey: 'targeted_coaching', status: 'open' },
      after: { count: 2, requiredActionKey: 'targeted_coaching', computedActionKey: 'targeted_coaching', status: 'open' },
      forbiddenText: SECRET_REASON,
    });
  });
});

describe('automatic changes beside human actions', () => {
  // @spec RECUR-AUDIT-003, RECUR-AUDIT-001
  it('records the cause in the audit details of an inline escalation, while the human action that follows records the session user as actor', async () => {
    h = await startCaseServer();
    const state = await routedCase(h);
    const auditCountBefore = h.auditEventsFor(state.caseId).length;

    const evaluationId = await addOccurrence(h, state);

    const automatic = h.auditEventsFor(state.caseId).slice(auditCountBefore);
    expect(automatic).toHaveLength(1);
    expect(automatic[0]).toMatchObject({ entityType: 'recurrence_case', entityId: state.caseId, action: 'recurrence_case.required_action_raised' });
    expect(automatic[0].details.cause).toEqual({
      kind: 'evaluation_action',
      evaluationId,
      evaluationAction: 'closeNotEscalated',
      actorUserId: QA_LEAD.id,
    });
    expect(auditSides(automatic[0])).toMatchObject({
      before: { count: 3, requiredActionKey: 'formal_retraining', status: 'routed' },
      after: { count: 4, requiredActionKey: 'escalation_corrective', status: 'routed' },
    });

    const effects = await actWithEffects('opsLead', state.caseId, 'logAction', { note: SECRET_NOTE });
    const human = expectOneAudit(effects, {
      caseId: state.caseId,
      action: 'recurrence_case.completion_evidence_logged',
      actor: OPS_LEAD,
      before: { count: 4, requiredActionKey: 'escalation_corrective', status: 'routed' },
      after: { count: 4, requiredActionKey: 'escalation_corrective', status: 'routed' },
      forbiddenText: SECRET_NOTE,
    });
    expect(human.actorUserId).toBe(OPS_LEAD.id);
  });

  // @spec RECUR-NOTIF-001, RECUR-NOTIF-003
  it('queues every request of a full lifecycle inside the transaction of the action that caused it, with no note text anywhere', async () => {
    h = await startCaseServer();
    const state = await logQaLeadAction(h, await openFormalRetraining(h));
    const mark = h.notifyMark();

    const routed = await h.caseAction('qaLead', state.caseId, 'route', { note: SECRET_NOTE });
    const evidence = await h.caseAction('opsLead', state.caseId, 'logAction', { note: SECRET_NOTE });
    const resolved = await h.caseAction('qaLead', state.caseId, 'resolve', { note: SECRET_NOTE });

    for (const res of [routed, evidence, resolved]) expect(res.status, res.text).toBe(200);
    const byRequest = new Map(h.notifyCallsSince(mark).map((call) => [call.requestId, call.requests]));
    const typesOf = (res) =>
      (byRequest.get(res.headers['x-request-id']) ?? [])
        .filter((r) => r.kind === 'notify' && r.entity?.entityId === state.caseId)
        .map((r) => r.type);
    expect(typesOf(routed)).toEqual(['recurrence_case_routed']);
    expect(typesOf(evidence)).toEqual(['recurrence_evidence_logged']);
    expect(typesOf(resolved)).toEqual(['recurrence_case_resolved']);
    const all = h.caseRequestsSince(mark, state.caseId);
    expect(JSON.stringify(all)).not.toContain(SECRET_NOTE);
    for (const request of all) {
      expect(request).not.toHaveProperty('context');
      expect(request).not.toHaveProperty('recipientUserId');
      expect(request).not.toHaveProperty('recipients');
    }
    expect(JSON.stringify(all)).not.toContain(QA_LEAD.name);
    expect(JSON.stringify(all)).not.toContain('Avery Haven');
  });

  // @spec RECUR-NOTIF-020, RECUR-NOTIF-017
  it('sends a recheck for each open to action_logged move and nothing for later non-routed notes', async () => {
    h = await startCaseServer();
    const state = await openFormalRetraining(h);
    expect(h.stored(state.caseId).status).toBe('open');

    const first = await actWithEffects('qaLead', state.caseId, 'logAction', { note: SECRET_NOTE });
    const second = await actWithEffects('qaLead', state.caseId, 'logAction', { note: 'A second note before routing the case.' });

    expect(first.requests).toEqual([{ kind: 'recheck', entity: { entityType: 'recurrence_case', entityId: state.caseId } }]);
    expect(second.requests).toEqual([]);

    await routeCase(h, state);
    expect(h.stored(state.caseId).status).toBe('routed');
  });
});
