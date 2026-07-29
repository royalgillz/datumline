// @vitest-environment node
//
// API tests for the audit events and notification requests of inline
// recurrence reconciliation driven by real evaluation actions (sub-slice 2f,
// area A3).
//
// Expected behavior comes from docs/intent/recurrence/recurrence-design.md
// (Notification Requests: request shape, actor fields, the type table and
// its `occurrenceRef` elements; Audit Events: system-effect appends that keep
// the transaction's source, and the action code table; Case Lifecycle) and
// the data platform design (Audit Event Store), and RECUR's specs
// RECUR-AUDIT-005, 006, 009, 014 and 016 to 020 and RECUR-NOTIF-005 to 009,
// 011, 012 and 018:
//   - every automatic case change made inline in a user's evaluation action
//     is audited with `actorUserId` null, `actorRole` null,
//     `actorNameSnapshot` "System" and the transaction's `source` "user";
//   - its notification request carries `actorUserId` null and
//     `causedByUserId` null, the case as `entity`, and as `occurrenceRef` the
//     `id` of the history element the change appended;
//   - opening, escalation, a count reduction with the tier held, an
//     adjustment below threshold, requalification and reopening each have
//     their own audit action and notification type; a change of the display
//     set alone (`occurrences_changed`) is audited and notifies nobody.
//
// Resolving a case for the reopening and display-set tests uses RECUR's own
// case actions (`logAction`, then `resolve` on a Targeted Coaching case,
// which needs no routing).
//
// The server runs in-process with the real IAM, MDATA, SLA, EVAL and RECUR
// components and a stub NOTIF (recur-test-server.js).
//
// Test data only: every name and MRN below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { EVAL_ACCOUNTS } from '../../helpers/server/eval-test-server.js';
import {
  adminReopen,
  encounterLocal,
  evaluationCause,
  logCaseAction,
  mrn,
  resolveCase,
  resubmit,
  submitAndValidate,
  validate,
} from '../../helpers/server/recur-scenarios.js';
import { prepareRecurStore } from '../../helpers/server/recur-store-setup.js';
import { identityKey, startRecurServer } from '../../helpers/server/recur-test-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ACC = EVAL_ACCOUNTS;

let prepared;
let h;

beforeAll(async () => {
  prepared = await prepareRecurStore();
}, 120000);

afterEach(async () => {
  await h?.close();
  h = null;
  await closeAllTestServers();
});

async function start() {
  h = await startRecurServer({ document: prepared.document, fixture: prepared.fixture, policy: prepared.policy });
  return h;
}

function call(n, cn = 'avery', flags = ['RF-03']) {
  return { cn, flags, mrn: mrn(n), encounterLocal: encounterLocal(n) };
}

function averyCase() {
  const cases = h.casesFor(identityKey(prepared.fixture.careNavigators.avery.id, 'RF-03'));
  expect(cases).toHaveLength(1);
  return cases[0];
}

/** Marks the current audit and notification state; `since()` returns what was added after the mark. */
function mark() {
  const auditCount = h.recurAudit().length;
  h.notify.reset();
  return {
    since() {
      return { audit: h.recurAudit().slice(auditCount), requests: h.recurRequests() };
    },
  };
}

/** Asserts a system-effect audit event of an inline case change and returns it. */
function expectSystemAudit(event, { caseId, action, res, cause }) {
  expect(event).toMatchObject({
    action,
    entityType: 'recurrence_case',
    entityId: caseId,
    programCode: 'HAVEN',
    actorUserId: null,
    actorRole: null,
    actorNameSnapshot: 'System',
    source: 'user',
    requestId: res.headers['x-request-id'],
  });
  expect(event.details.cause).toEqual(cause);
  expect(res.body.meta.auditEventIds).toContain(event.id);
  return event;
}

/** Asserts the notify request of an inline case change. */
function expectSystemRequest(request, { type, caseId, occurrenceRef }) {
  expect(request).toMatchObject({
    kind: 'notify',
    type,
    entity: { entityType: 'recurrence_case', entityId: caseId },
    programCode: 'HAVEN',
    occurrenceRef,
    actorUserId: null,
    causedByUserId: null,
  });
  expect(request.recipients).toBeUndefined();
  expect(Object.keys(request.context ?? {})).toEqual([]);
}

function notifies(requests) {
  return requests.filter((r) => r.kind === 'notify');
}

/** Two validated RF-03 calls for Avery (a Targeted Coaching case), logged and resolved by the QA Lead. */
async function resolvedAveryCase() {
  const a = await submitAndValidate(h, call(1));
  const b = await submitAndValidate(h, call(2));
  const opened = averyCase();
  await logCaseAction(h, opened.id);
  await resolveCase(h, opened.id);
  const resolved = h.caseById(opened.id);
  expect(resolved).toMatchObject({ status: 'resolved', episode: 1, count: 2, requiredActionKey: 'targeted_coaching' });
  expect([...resolved.resolutions.at(-1).evaluationIdsAtResolution].sort()).toEqual([a.id, b.id].sort());
  return { a, b, resolved };
}

describe('opening', () => {
  // @spec RECUR-AUDIT-009, RECUR-AUDIT-005, RECUR-AUDIT-006, RECUR-NOTIF-005, RECUR-NOTIF-006, RECUR-NOTIF-002, RECUR-INV-011
  it('audits recurrence_case.opened as System with source user and requests recurrence_case_opened with null actor fields, naming the statusHistory entry', async () => {
    await start();
    await submitAndValidate(h, call(1));
    const m = mark();

    const { id: bId, res } = await submitAndValidate(h, call(2));

    const kase = averyCase();
    // The default policy sets no lookback, so the episode starts with no window.
    expect(kase.windowStartDate).toBeNull();
    const { audit, requests } = m.since();
    expect(audit).toHaveLength(1);
    expectSystemAudit(audit[0], {
      caseId: kase.id,
      action: 'recurrence_case.opened',
      res,
      cause: evaluationCause(bId, 'closeNotEscalated', ACC.qaLead.id),
    });
    expect(notifies(requests)).toHaveLength(1);
    expectSystemRequest(notifies(requests)[0], { type: 'recurrence_case_opened', caseId: kase.id, occurrenceRef: kase.statusHistory[0].id });
  });
});

describe('escalation', () => {
  // @spec RECUR-AUDIT-014, RECUR-NOTIF-009, RECUR-AUDIT-005, RECUR-NOTIF-002
  it('audits recurrence_case.required_action_raised and requests recurrence_tier_escalated naming the up tierChanges entry when a third validated occurrence raises the tier', async () => {
    await start();
    await submitAndValidate(h, call(1));
    await submitAndValidate(h, call(2));
    const m = mark();

    const { id: cId, res } = await submitAndValidate(h, call(3), { decision: 'assignToOperations' });

    const kase = averyCase();
    expect(kase).toMatchObject({ status: 'open', count: 3, requiredActionKey: 'formal_retraining' });
    const up = kase.tierChanges.at(-1);
    expect(up).toMatchObject({ direction: 'up', fromKey: 'targeted_coaching', toKey: 'formal_retraining', count: 3 });
    const { audit, requests } = m.since();
    expect(audit).toHaveLength(1);
    expectSystemAudit(audit[0], {
      caseId: kase.id,
      action: 'recurrence_case.required_action_raised',
      res,
      cause: evaluationCause(cId, 'assignToOperations', ACC.qaLead.id),
    });
    expect(notifies(requests)).toHaveLength(1);
    expectSystemRequest(notifies(requests)[0], { type: 'recurrence_tier_escalated', caseId: kase.id, occurrenceRef: up.id });
  });
});

describe('count decreases', () => {
  // @spec RECUR-AUDIT-016, RECUR-NOTIF-011, RECUR-AUDIT-005, RECUR-AUDIT-006, RECUR-NOTIF-002
  it('audits recurrence_case.count_reduced and requests recurrence_count_reduced naming the adjustments entry when a reopening to QAS Rework drops the count with the tier held', async () => {
    await start();
    const a = await submitAndValidate(h, call(1));
    await submitAndValidate(h, call(2));
    await submitAndValidate(h, call(3));
    const m = mark();

    const res = await adminReopen(h, a.id, 'qas_rework');

    const kase = averyCase();
    expect(kase).toMatchObject({ status: 'open', count: 2, computedActionKey: 'targeted_coaching', requiredActionKey: 'formal_retraining' });
    const adjustment = kase.adjustments.at(-1);
    expect(adjustment.removedOccurrences).toEqual([{ evaluationId: a.id, reason: 'no_longer_counted' }]);
    const { audit, requests } = m.since();
    expect(audit).toHaveLength(1);
    expectSystemAudit(audit[0], {
      caseId: kase.id,
      action: 'recurrence_case.count_reduced',
      res,
      cause: evaluationCause(a.id, 'adminReopen', ACC.admin.id),
    });
    expect(notifies(requests)).toHaveLength(1);
    expectSystemRequest(notifies(requests)[0], { type: 'recurrence_count_reduced', caseId: kase.id, occurrenceRef: adjustment.id });
  });

  // @spec RECUR-AUDIT-017, RECUR-NOTIF-012, RECUR-AUDIT-018, RECUR-NOTIF-008, RECUR-NOTIF-002, RECUR-INV-006
  it('audits and requests recurrence_case_adjusted when the case falls below threshold, then recurrence_case_requalified naming the new statusHistory entry when the evaluation is validated again', async () => {
    await start();
    const a = await submitAndValidate(h, call(1));
    await submitAndValidate(h, call(2));
    const opened = averyCase();
    let m = mark();

    const reopenRes = await adminReopen(h, a.id, 'qas_rework');

    const adjusted = averyCase();
    expect(adjusted).toMatchObject({ status: 'adjusted_below_threshold', count: 1, computedActionKey: null, windowStartDate: null });
    let { audit, requests } = m.since();
    expect(audit).toHaveLength(1);
    expectSystemAudit(audit[0], {
      caseId: opened.id,
      action: 'recurrence_case.adjusted_below_threshold',
      res: reopenRes,
      cause: evaluationCause(a.id, 'adminReopen', ACC.admin.id),
    });
    expect(notifies(requests)).toHaveLength(1);
    expectSystemRequest(notifies(requests)[0], { type: 'recurrence_case_adjusted', caseId: opened.id, occurrenceRef: adjusted.adjustments.at(-1).id });

    await resubmit(h, a.id);
    m = mark();
    const validateRes = await validate(h, a.id);

    const requalified = averyCase();
    expect(requalified).toMatchObject({ status: 'open', episode: 2, count: 2, requiredActionKey: 'targeted_coaching' });
    const entry = requalified.statusHistory.at(-1);
    expect(entry).toMatchObject({ fromStatus: 'adjusted_below_threshold', toStatus: 'open', byUserId: null, episode: 2 });
    expect(requalified.tierChanges.at(-1)).toMatchObject({ direction: 'reset', toKey: 'targeted_coaching', episode: 2 });
    ({ audit, requests } = m.since());
    expect(audit).toHaveLength(1);
    expectSystemAudit(audit[0], {
      caseId: opened.id,
      action: 'recurrence_case.requalified',
      res: validateRes,
      cause: evaluationCause(a.id, 'closeNotEscalated', ACC.qaLead.id),
    });
    expect(notifies(requests)).toHaveLength(1);
    expectSystemRequest(notifies(requests)[0], { type: 'recurrence_case_requalified', caseId: opened.id, occurrenceRef: entry.id });
  });
});

describe('resolved cases', () => {
  // @spec RECUR-AUDIT-020, RECUR-NOTIF-018, RECUR-AUDIT-005
  it('audits recurrence_case.occurrences_changed and requests nothing when a resolved case loses an occurrence from its display set', async () => {
    await start();
    const { a, b, resolved } = await resolvedAveryCase();
    const m = mark();

    const res = await adminReopen(h, a.id, 'qas_rework');

    const kase = averyCase();
    expect(kase).toMatchObject({
      version: resolved.version + 1,
      status: 'resolved',
      episode: 1,
      count: 1,
      requiredActionKey: 'targeted_coaching',
    });
    expect(kase.occurrences.map((o) => o.evaluationId)).toEqual([b.id]);
    expect(kase.statusHistory).toEqual(resolved.statusHistory);
    const { audit, requests } = m.since();
    expect(audit).toHaveLength(1);
    expectSystemAudit(audit[0], {
      caseId: kase.id,
      action: 'recurrence_case.occurrences_changed',
      res,
      cause: evaluationCause(a.id, 'adminReopen', ACC.admin.id),
    });
    expect(requests).toEqual([]);
  });

  // @spec RECUR-AUDIT-019, RECUR-NOTIF-007, RECUR-AUDIT-005, RECUR-NOTIF-002, RECUR-CASE-005
  it('audits recurrence_case.reopened and requests recurrence_case_reopened naming the new statusHistory entry when a later validated occurrence reopens a resolved case', async () => {
    await start();
    const { a, b, resolved } = await resolvedAveryCase();
    const m = mark();

    const { id: cId, res } = await submitAndValidate(h, call(3));

    // averyCase() also asserts the store holds exactly one case for the key.
    const kase = averyCase();
    expect(kase.id).toBe(resolved.id);
    expect(kase).toMatchObject({
      version: resolved.version + 1,
      status: 'open',
      episode: 2,
      count: 3,
      computedActionKey: 'formal_retraining',
      requiredActionKey: 'formal_retraining',
    });
    expect(kase.occurrences.map((o) => o.evaluationId)).toEqual([a.id, b.id, cId]);
    expect(kase.resolutions).toEqual(resolved.resolutions);
    const entry = kase.statusHistory.at(-1);
    expect(entry).toMatchObject({ fromStatus: 'resolved', toStatus: 'open', byUserId: null, episode: 2 });
    expect(kase.tierChanges.at(-1)).toMatchObject({ direction: 'reset', toKey: 'formal_retraining', episode: 2 });
    const { audit, requests } = m.since();
    expect(audit).toHaveLength(1);
    expectSystemAudit(audit[0], {
      caseId: kase.id,
      action: 'recurrence_case.reopened',
      res,
      cause: evaluationCause(cId, 'closeNotEscalated', ACC.qaLead.id),
    });
    expect(notifies(requests)).toHaveLength(1);
    expectSystemRequest(notifies(requests)[0], { type: 'recurrence_case_reopened', caseId: kase.id, occurrenceRef: entry.id });
  });
});
