// @vitest-environment node
//
// API tests for inline recurrence reconciliation driven by the evaluation
// corrections `correctCareNavigator` and `correctEncounter` (sub-slice 2f,
// area A3).
//
// Expected behavior comes from docs/intent/recurrence/recurrence-design.md
// (Which evaluations count: a correction to a counted evaluation counts at
// once; One call, one occurrence; Recurrence Case Record: removal reasons
// and `cause`; Tier changes: a correction that removes the Critical
// occurrence holds the tier; Server wrapper and triggers: a moved occurrence
// reconciles both the old and the new group in the action's transaction)
// and its specs RECUR-COUNT-008, 009, 013 and 014, RECUR-CASE-026, 028 and
// 030, RECUR-INLINE-003 and RECUR-RETIER-009.
//
// Readings where the designs leave a detail open:
//   - re-dating an occurrence of an active case without changing its count
//     or tier changes the stored `occurrences[]`, so the case is written
//     (RECUR-API-021) with the one event that fits a change with no status
//     or tier event, `occurrences_changed` (RECUR-CORE-012, RECUR-AUDIT-020);
//   - the Critical override test makes a later occurrence of RF-02 Critical
//     by a store edit of the flag's severity between two servers (the
//     slice-2 API has no flag update action); MDATA lets a Red Flag carry any
//     severity, and EVAL takes the severity snapshot from the draft
//     configuration at first submission.
//
// The server runs in-process with the real IAM, MDATA, SLA, EVAL and RECUR
// components and a stub NOTIF (recur-test-server.js). Encounters fall on
// Friday 2026-10-02 in New York (UTC-4).
//
// Test data only: every name and MRN below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { EVAL_ACCOUNTS } from '../../helpers/server/eval-test-server.js';
import { setFlagFields } from '../../helpers/server/eval-store-edits.js';
import {
  correctCareNavigator,
  correctEncounter,
  encounterLocal,
  evaluationCause,
  mrn,
  occurrence,
  submitAndValidate,
} from '../../helpers/server/recur-scenarios.js';
import { DEFAULT_POLICY_ID, prepareRecurStore } from '../../helpers/server/recur-store-setup.js';
import { identityKey, reloadRecurServer, startRecurServer } from '../../helpers/server/recur-test-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ACC = EVAL_ACCOUNTS;
const RC_RE = /^RC-[0-9A-HJKMNP-TV-Z]{26}$/;

/** A corrected encounter on Thursday 2026-10-01, before every scenario call. */
const EARLIER_LOCAL = '2026-10-01T15:00';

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

function keyOf(cnKey, flagCode = 'RF-03') {
  return identityKey(prepared.fixture.careNavigators[cnKey].id, flagCode);
}

function onlyCase(key) {
  const cases = h.casesFor(key);
  expect(cases).toHaveLength(1);
  return cases[0];
}

function refsOf(res, kind) {
  return (res.body.effects?.[kind] ?? []).filter((ref) => ref.collection === 'recurrenceCases');
}

/** The recurrence audit events a success body lists in meta.auditEventIds. */
function caseAuditOf(res) {
  return h.auditEventsById(res.body.meta.auditEventIds).filter((event) => event?.entityType === 'recurrence_case');
}

describe('Care Navigator correction', () => {
  // @spec RECUR-COUNT-008, RECUR-COUNT-013, RECUR-COUNT-014, RECUR-CASE-028, RECUR-CASE-026, RECUR-INLINE-003, RECUR-CORE-027
  it('moves the occurrence to the newly named Care Navigator at once: the old case adjusts with care_navigator_changed and the new case opens in the same commit, both caused by the correcting QA Lead', async () => {
    await start();
    const a1 = await submitAndValidate(h, call(1));
    const a2 = await submitAndValidate(h, call(2));
    const b1 = await submitAndValidate(h, call(3, 'blake'));
    const averyCase = onlyCase(keyOf('avery'));
    expect(averyCase).toMatchObject({ status: 'open', count: 2 });
    expect(h.casesFor(keyOf('blake'))).toEqual([]);

    const res = await correctCareNavigator(h, a2.id, prepared.fixture.careNavigators.blake.id, { as: 'qaLead' });

    const cause = evaluationCause(a2.id, 'correctCareNavigator', ACC.qaLead.id);
    const corrected = h.evaluation(a2.id);
    expect(corrected.content.careNavigatorId).toBe(prepared.fixture.careNavigators.blake.id);
    expect(corrected.status).toBe('closed');

    // The old group: one occurrence left, so the case rests below threshold.
    const adjusted = h.caseById(averyCase.id);
    expect(adjusted).toMatchObject({ version: averyCase.version + 1, status: 'adjusted_below_threshold', count: 1, updatedByUserId: null });
    expect(adjusted.occurrences).toEqual([occurrence({ evaluationId: a1.id, encounterLocal: encounterLocal(1) })]);
    expect(adjusted.adjustments.at(-1).removedOccurrences).toEqual([{ evaluationId: a2.id, reason: 'care_navigator_changed' }]);
    expect(adjusted.adjustments.at(-1).cause).toEqual(cause);

    // The new group: the moved occurrence plus Blake's own, counted with no further review.
    const blakeCase = onlyCase(keyOf('blake'));
    expect(blakeCase.id).toMatch(RC_RE);
    expect(blakeCase).toMatchObject({
      version: 1,
      careNavigatorId: prepared.fixture.careNavigators.blake.id,
      flagCode: 'RF-03',
      status: 'open',
      episode: 1,
      count: 2,
      computedActionKey: 'targeted_coaching',
      requiredActionKey: 'targeted_coaching',
      policyId: DEFAULT_POLICY_ID,
      policyRevisionNumber: 1,
    });
    expect(blakeCase.occurrences).toEqual([
      occurrence({ evaluationId: a2.id, encounterLocal: encounterLocal(2) }),
      occurrence({ evaluationId: b1.id, encounterLocal: encounterLocal(3) }),
    ]);
    expect(blakeCase.createdCause).toEqual(cause);

    // Both cases commit with the correction.
    expect(blakeCase.createdAtIso).toBe(corrected.updatedAtIso);
    expect(adjusted.updatedAtIso).toBe(corrected.updatedAtIso);
    expect(refsOf(res, 'created')).toEqual([{ collection: 'recurrenceCases', id: blakeCase.id, version: 1 }]);
    expect(refsOf(res, 'changed')).toEqual([{ collection: 'recurrenceCases', id: averyCase.id, version: adjusted.version }]);
    const events = caseAuditOf(res);
    expect(events.map((e) => [e.entityId, e.action]).sort()).toEqual(
      [
        [averyCase.id, 'recurrence_case.adjusted_below_threshold'],
        [blakeCase.id, 'recurrence_case.opened'],
      ].sort(),
    );
    for (const event of events) expect(event.details.cause).toEqual(cause);
  });
});

describe('encounter correction', () => {
  // @spec RECUR-COUNT-009, RECUR-COUNT-014
  it('re-dates the occurrence in the correction transaction and reorders the case, with the correcting Administrator as cause.actorUserId', async () => {
    await start();
    const a1 = await submitAndValidate(h, call(1));
    const a2 = await submitAndValidate(h, call(2));
    const kase = onlyCase(keyOf('avery'));
    expect(kase.occurrences.map((o) => o.evaluationId)).toEqual([a1.id, a2.id]);

    const res = await correctEncounter(h, a2.id, EARLIER_LOCAL, { as: 'admin' });

    const corrected = h.evaluation(a2.id);
    const redated = h.caseById(kase.id);
    expect(redated).toMatchObject({
      version: kase.version + 1,
      status: 'open',
      count: 2,
      computedActionKey: 'targeted_coaching',
      requiredActionKey: 'targeted_coaching',
      updatedAtIso: corrected.updatedAtIso,
      updatedByUserId: null,
    });
    expect(redated.occurrences).toEqual([
      occurrence({ evaluationId: a2.id, encounterLocal: EARLIER_LOCAL }),
      occurrence({ evaluationId: a1.id, encounterLocal: encounterLocal(1) }),
    ]);
    expect(redated.occurrences[0]).toMatchObject({ encounterAtIso: '2026-10-01T19:00:00.000Z', encounterLocalDate: '2026-10-01' });
    expect(refsOf(res, 'changed')).toEqual([{ collection: 'recurrenceCases', id: kase.id, version: redated.version }]);
    const [event] = caseAuditOf(res);
    expect(event).toMatchObject({ entityId: kase.id, action: 'recurrence_case.occurrences_changed' });
    expect(event.details.cause).toEqual(evaluationCause(a2.id, 'correctEncounter', ACC.admin.id));
  });

  // @spec RECUR-CASE-030, RECUR-CASE-026, RECUR-COUNT-014
  it('merges two audits of one call when an encounter correction gives them the same minute and MRN: the later evaluation leaves with merged_as_duplicate and the case adjusts', async () => {
    await start();
    const a1 = await submitAndValidate(h, call(1));
    const a2 = await submitAndValidate(h, { cn: 'avery', flags: ['RF-03'], mrn: mrn(1), encounterLocal: encounterLocal(4) });
    const kase = onlyCase(keyOf('avery'));
    expect(kase).toMatchObject({ status: 'open', count: 2 });

    await correctEncounter(h, a2.id, encounterLocal(1), { as: 'admin' });

    const merged = h.caseById(kase.id);
    expect(merged).toMatchObject({ version: kase.version + 1, status: 'adjusted_below_threshold', count: 1, windowStartDate: null });
    expect(merged.occurrences).toEqual([occurrence({ evaluationId: a1.id, encounterLocal: encounterLocal(1), duplicateEvaluationIds: [a2.id] })]);
    const adjustment = merged.adjustments.at(-1);
    expect(adjustment).toMatchObject({ previousCount: 2, newCount: 1, previousRequiredActionKey: 'targeted_coaching', episode: 1 });
    expect(adjustment.removedOccurrences).toEqual([{ evaluationId: a2.id, reason: 'merged_as_duplicate' }]);
    expect(adjustment.cause).toEqual(evaluationCause(a2.id, 'correctEncounter', ACC.admin.id));
  });
});

describe('a correction that removes the Critical occurrence', () => {
  // @spec RECUR-RETIER-009, RECUR-CASE-028
  it('holds Immediate Leadership Review with a held tier entry when a Care Navigator correction moves away the newest, Critical occurrence', async () => {
    await start();
    const a1 = await submitAndValidate(h, call(1, 'avery', ['RF-02']));
    const a2 = await submitAndValidate(h, call(2, 'avery', ['RF-02']));
    expect(onlyCase(keyOf('avery', 'RF-02'))).toMatchObject({ severity: 'high', count: 2, requiredActionKey: 'targeted_coaching' });

    // RF-02 becomes Critical in master data; the next submission snapshots it.
    h = await reloadRecurServer(h, { edit: (document, { atIso }) => setFlagFields(document, 'RF-02', { severity: 'critical' }, { atIso }) });
    const a3 = await submitAndValidate(h, call(3, 'avery', ['RF-02']));
    const escalated = onlyCase(keyOf('avery', 'RF-02'));
    expect(escalated).toMatchObject({
      status: 'open',
      count: 3,
      severity: 'critical',
      computedActionKey: 'immediate_leadership',
      requiredActionKey: 'immediate_leadership',
    });
    expect(escalated.occurrences.at(-1)).toEqual(
      occurrence({ evaluationId: a3.id, encounterLocal: encounterLocal(3), flagCode: 'RF-02', severity: 'critical' }),
    );
    expect(escalated.tierChanges.at(-1)).toMatchObject({ direction: 'up', toKey: 'immediate_leadership', byUserId: null });

    await correctCareNavigator(h, a3.id, prepared.fixture.careNavigators.blake.id, { as: 'qaLead' });

    const held = h.caseById(escalated.id);
    expect(held).toMatchObject({
      version: escalated.version + 1,
      status: 'open',
      count: 2,
      severity: 'high',
      computedActionKey: 'targeted_coaching',
      requiredActionKey: 'immediate_leadership',
      requiredActionSetAtIso: escalated.requiredActionSetAtIso,
    });
    expect(held.occurrences.map((o) => o.evaluationId)).toEqual([a1.id, a2.id]);
    expect(held.tierChanges).toHaveLength(escalated.tierChanges.length + 1);
    expect(held.tierChanges.at(-1)).toMatchObject({
      direction: 'held',
      count: 2,
      byUserId: null,
      policyId: DEFAULT_POLICY_ID,
      policyRevisionNumber: 1,
      episode: 1,
    });
    expect(held.adjustments.at(-1).removedOccurrences).toEqual([{ evaluationId: a3.id, reason: 'care_navigator_changed' }]);
    // One RF-02 occurrence for Blake opens nothing.
    expect(h.casesFor(keyOf('blake', 'RF-02'))).toEqual([]);
  });

  // @spec RECUR-RETIER-009, RECUR-AUDIT-020
  it('holds Immediate Leadership Review with a held tier entry on an occurrences_changed change when an encounter correction makes an older, High occurrence the newest', async () => {
    await start();
    await submitAndValidate(h, call(1, 'avery', ['RF-02']));
    const a2 = await submitAndValidate(h, call(2, 'avery', ['RF-02']));
    h = await reloadRecurServer(h, { edit: (document, { atIso }) => setFlagFields(document, 'RF-02', { severity: 'critical' }, { atIso }) });
    const a3 = await submitAndValidate(h, call(3, 'avery', ['RF-02']));
    const escalated = onlyCase(keyOf('avery', 'RF-02'));
    expect(escalated).toMatchObject({ status: 'open', count: 3, computedActionKey: 'immediate_leadership', requiredActionKey: 'immediate_leadership' });
    h.notify.reset();

    const res = await correctEncounter(h, a3.id, EARLIER_LOCAL, { as: 'admin' });

    const held = h.caseById(escalated.id);
    expect(held).toMatchObject({
      version: escalated.version + 1,
      status: 'open',
      count: 3,
      severity: 'high',
      computedActionKey: 'formal_retraining',
      requiredActionKey: 'immediate_leadership',
      requiredActionSetAtIso: escalated.requiredActionSetAtIso,
    });
    expect(held.occurrences[0].evaluationId).toBe(a3.id);
    expect(held.occurrences.at(-1).evaluationId).toBe(a2.id);
    expect(held.tierChanges).toHaveLength(escalated.tierChanges.length + 1);
    expect(held.tierChanges.at(-1)).toMatchObject({
      direction: 'held',
      fromKey: 'immediate_leadership',
      toKey: 'formal_retraining',
      count: 3,
      byUserId: null,
      cause: evaluationCause(a3.id, 'correctEncounter', ACC.admin.id),
      episode: 1,
    });
    expect(held.adjustments).toEqual(escalated.adjustments);
    const events = caseAuditOf(res);
    expect(events.map((e) => e.action)).toEqual(['recurrence_case.occurrences_changed']);
    expect(h.recurRequests()).toEqual([]);
  });
});
