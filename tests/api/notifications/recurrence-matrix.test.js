// @vitest-environment node
//
// End-to-end tests of NOTIF's recurrence matrix (sub-slice 2g, area A7):
// recurrence cases reached only through real validated evaluations with a
// repeated flag and real recurrence case actions, with the real RECUR and
// NOTIF components, and the notifications and ledger rows NOTIF writes for
// each case change.
//
// Expected behavior comes from docs/intent/notifications/notifications-design.md:
//   - Notification Matrix, Recurrence (producer: RECUR): opened, reopened,
//     requalified and tier_escalated to Program QA Leads (`action`); reopened
//     also to Program Ops Leads and Program Directors (`info`) when routed in
//     an earlier episode, requalified when routed in any episode,
//     tier_escalated, tier_lowered, case_adjusted and case_resolved when
//     `routedInCurrentEpisode`; tier_lowered to the other Program QA Leads
//     (`info`); count_reduced and case_adjusted to Program QA Leads (`info`);
//     action_logged to Program Ops Leads (`action`); evidence_logged to
//     Program QA Leads (`action`); case_routed to Program Ops Leads (`action`)
//     and Program Directors (`info`); case_resolved to Program QA Leads
//     (`info`); a policy recompute with membership unchanged tells nobody;
//     recurrence `action` items carry work key
//     `recurrence_case:<caseId>:<episode>` for the episode after the change;
//   - Actor Exclusion: an inline case change caused by a QA Lead's validation
//     is a system effect with a null actor, so that QA Lead is told;
//   - Type Catalog: recurrence `occurrenceRef` is the `id` of the case
//     history element the change appended;
//   - Deep Links: a `recurrence_case` link carries no focus;
// docs/intent/recurrence/recurrence-design.md: Case Lifecycle and transition
// table, Tier changes, Human Actions and API, Notification Requests (the
// element each type names as `occurrenceRef`), Policy changes.
//
// Server: notif-matrix-server.js startNotifCaseServer (data, real IAM, MDATA,
// SLA, EVAL, RECUR and NOTIF; the organization default policy: 2 occurrences
// give targeted_coaching, 3 formal_retraining, 4 escalation_corrective). The
// repeated flag is RF-03 (red_flag, medium) on Care Navigator Avery Haven in
// HAVEN; each counted occurrence is a QAS submission validated by `qaLead`
// (closeNotEscalated); an occurrence leaves the counts through an
// Administrator reopening to QAS Rework. Recipients in HAVEN: QA Leads qaLead
// and qaLead2; Ops Leads opsLead and multi; Program Director director.
//
// Readings where no design fixes the detail:
//   - "no focus" on a recurrence link is stored as `focus: null`;
//   - the policy revision is committed through the store, as the deferred
//     editor will, and the job runs with the commit's refs as its trigger
//     (recur-policy-commits.js).
//
// Test data only. Vitest project 'api' (node environment).

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { startNotifCaseServer } from '../../helpers/server/notif-matrix-server.js';
import {
  ACTION_NOTE,
  addOccurrence,
  adjustedCase,
  heldCase,
  latestTierChange,
  logEvidence,
  logQaLeadAction,
  openFormalRetraining,
  openTargetedCoaching,
  prepareCaseStore,
  RCE_RE,
  RESOLVE_NOTE,
  RECUR_ACCOUNTS,
  removeOccurrence,
  resolvedCase,
  routedCase,
} from '../../helpers/server/recur-case-states.js';
import { appendPolicyRevision, runPolicyCommits, thresholds } from '../../helpers/server/recur-policy-commits.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const PREPARE_TIMEOUT_MS = 180_000;
const TEST_TIMEOUT_MS = 120_000;

const A = RECUR_ACCOUNTS;

const LOWER_REASON = 'The pattern no longer warrants formal retraining after review.';

let server = null;

beforeAll(async () => {
  await prepareCaseStore();
}, PREPARE_TIMEOUT_MS);

afterEach(async () => {
  if (server) await server.close();
  server = null;
  await closeAllTestServers();
});

async function start() {
  server = await startNotifCaseServer();
  return server;
}

function byRecipient(rows) {
  return [...rows].sort((a, b) => (a.recipientUserId < b.recipientUserId ? -1 : a.recipientUserId > b.recipientUserId ? 1 : 0));
}

/** The stored fields of one recurrence notification about `record` (the case after the change). */
function caseNotification(record, type, recipient, priority, occurrenceRef, actorUserId) {
  return {
    recipientUserId: recipient.id,
    type,
    category: 'recurrence',
    priority,
    link: { entityType: 'recurrence_case', entityId: record.id, focus: null },
    programCode: 'HAVEN',
    groupKey: `recurrence_case:${record.id}`,
    actorUserId,
    causedByUserId: null,
    deduplicationKey: `${type}|${record.id}|${occurrenceRef}|${recipient.id}`,
    workKey: priority === 'action' ? `recurrence_case:${record.id}:${record.episode}` : null,
    readAtIso: null,
  };
}

/**
 * Asserts the notifications of one type and occurrence on a case and their
 * ledger rows: exactly the given `[account, priority]` recipients, each
 * delivered. Earlier occurrences of the same type (for example the
 * escalation that took a case to formal_retraining) are left out by their
 * own `occurrenceRef`.
 */
function expectCaseNotifications(s, record, type, recipients, { occurrenceRef, actorUserId = null }) {
  expect(occurrenceRef).toMatch(RCE_RE);
  const expected = byRecipient(recipients.map(([account, priority]) => caseNotification(record, type, account, priority, occurrenceRef, actorUserId)));
  const keyPrefix = `${type}|${record.id}|${occurrenceRef}|`;
  const actual = s.caseNotifications(record.id, type).filter((n) => n.deduplicationKey.startsWith(keyPrefix));
  expect(byRecipient(actual)).toMatchObject(expected);
  const rows = s.caseLedger(record.id, type).filter((r) => r.occurrenceRef === occurrenceRef);
  expect(byRecipient(rows).map((r) => [r.outcome, r.entityType, r.entityId, r.occurrenceRef, r.recipientUserId])).toEqual(
    expected.map((e) => ['delivered', 'recurrence_case', record.id, occurrenceRef, e.recipientUserId]),
  );
}

/** The recipient user IDs of every notification on a case, by type. */
function recipientsByType(s, caseId) {
  const map = {};
  for (const n of s.notifications(caseId)) {
    (map[n.type] ??= []).push(n.recipientUserId);
  }
  for (const list of Object.values(map)) list.sort();
  return map;
}

describe('case opened', () => {
  // @spec NOTIF-RECUR-001, NOTIF-ACTOR-010, NOTIF-RECUR-018, NOTIF-RECUR-019, NOTIF-DEDUP-017
  it('tells both HAVEN QA Leads, the validating one included, as action with episode 1 work key when a validation opens a case', async () => {
    const s = await start();
    const state = await openTargetedCoaching(s);

    const record = s.stored(state.caseId);
    expect(record).toMatchObject({ status: 'open', episode: 1, count: 2, requiredActionKey: 'targeted_coaching' });
    const entry = record.statusHistory.at(-1);
    expect(entry.toStatus).toBe('open');
    expectCaseNotifications(
      s,
      record,
      'recurrence_case_opened',
      [
        [A.qaLead, 'action'],
        [A.qaLead2, 'action'],
      ],
      { occurrenceRef: entry.id, actorUserId: null },
    );
    // The case has never been routed: no Ops Lead, Program Director or Administrator is told.
    expect(recipientsByType(s, state.caseId)).toEqual({ recurrence_case_opened: [A.qaLead.id, A.qaLead2.id].sort() });
    for (const n of s.caseNotifications(state.caseId, 'recurrence_case_opened')) {
      expect(typeof n.sourceRequestId).toBe('string');
      expect(n.sourceRequestId.length).toBeGreaterThan(0);
      expect(n.sourceJobName).toBeNull();
    }
  }, TEST_TIMEOUT_MS);
});

describe('routing, notes and evidence', () => {
  // @spec NOTIF-RECUR-015, NOTIF-RECUR-018, NOTIF-RECUR-019, NOTIF-DEDUP-017
  it('sends recurrence_case_routed to both Ops Leads as action and to the Program Director as info', async () => {
    const s = await start();
    const state = await openFormalRetraining(s);
    const beforeNote = s.notifications(state.caseId).length;
    await logQaLeadAction(s, state);
    // A note on a case that is not routed tells nobody.
    expect(s.notifications(state.caseId)).toHaveLength(beforeNote);

    await s.mustAct('qaLead', state.caseId, 'route', {});

    const record = s.stored(state.caseId);
    expect(record.status).toBe('routed');
    expectCaseNotifications(
      s,
      record,
      'recurrence_case_routed',
      [
        [A.opsLead, 'action'],
        [A.multi, 'action'],
        [A.director, 'info'],
      ],
      { occurrenceRef: record.routings.at(-1).id, actorUserId: A.qaLead.id },
    );
  }, TEST_TIMEOUT_MS);

  // @spec NOTIF-RECUR-013, NOTIF-RECUR-018, NOTIF-DEDUP-017
  it('sends recurrence_action_logged to both Ops Leads as action when a QA Lead logs a note on a routed case', async () => {
    const s = await start();
    const state = await routedCase(s);

    await s.mustAct('qaLead', state.caseId, 'logAction', { note: ACTION_NOTE });

    const record = s.stored(state.caseId);
    const entry = record.actionLog.at(-1);
    expect(entry).toMatchObject({ type: 'action', byUserId: A.qaLead.id });
    expectCaseNotifications(
      s,
      record,
      'recurrence_action_logged',
      [
        [A.opsLead, 'action'],
        [A.multi, 'action'],
      ],
      { occurrenceRef: entry.id, actorUserId: A.qaLead.id },
    );
  }, TEST_TIMEOUT_MS);

  // @spec NOTIF-RECUR-014, NOTIF-RECUR-018, NOTIF-DEDUP-017
  it('sends recurrence_evidence_logged to both QA Leads as action when an Ops Lead logs completion evidence', async () => {
    const s = await start();
    const state = await routedCase(s);

    await logEvidence(s, state);

    const record = s.stored(state.caseId);
    const entry = record.actionLog.at(-1);
    expect(entry).toMatchObject({ type: 'completion_evidence', byUserId: A.opsLead.id });
    expectCaseNotifications(
      s,
      record,
      'recurrence_evidence_logged',
      [
        [A.qaLead, 'action'],
        [A.qaLead2, 'action'],
      ],
      { occurrenceRef: entry.id, actorUserId: A.opsLead.id },
    );
  }, TEST_TIMEOUT_MS);
});

describe('Ops Lead work items', () => {
  // @spec NOTIF-WORK-006, NOTIF-WORK-014
  it('keeps the Ops Leads\' routed items open while Ops Lead action remains, through completion evidence, and closes them as completed when the case is resolved', async () => {
    const s = await start();
    const state = await routedCase(s);
    const routed = s.stored(state.caseId);
    const workKey = `recurrence_case:${state.caseId}:${routed.episode}`;
    const opsItems = () => s.caseNotifications(state.caseId, 'recurrence_case_routed').filter((n) => n.priority === 'action');
    expect(byRecipient(opsItems()).map((n) => [n.recipientUserId, n.workKey, n.workClosedAtIso])).toEqual(
      byRecipient([{ recipientUserId: A.opsLead.id }, { recipientUserId: A.multi.id }]).map((r) => [r.recipientUserId, workKey, null]),
    );

    await logEvidence(s, state);
    expect(s.stored(state.caseId).status).toBe('routed');
    for (const n of opsItems()) expect([n.workClosedAtIso, n.workClosedReason]).toEqual([null, null]);

    await s.mustAct('qaLead', state.caseId, 'resolve', { note: RESOLVE_NOTE });
    const resolved = s.stored(state.caseId);
    expect(resolved.status).toBe('resolved');
    for (const n of opsItems()) {
      expect(n.workClosedReason).toBe('completed');
      expect(n.workClosedAtIso).toBe(resolved.resolutions.at(-1).resolvedAtIso);
    }
  }, TEST_TIMEOUT_MS);
});

describe('resolution', () => {
  // @spec NOTIF-RECUR-016, NOTIF-RECUR-019, NOTIF-DEDUP-017
  it('sends recurrence_case_resolved to the other QA Lead only, as info, for a case never routed', async () => {
    const s = await start();
    const state = await resolvedCase(s);

    const record = s.stored(state.caseId);
    expectCaseNotifications(s, record, 'recurrence_case_resolved', [[A.qaLead2, 'info']], {
      occurrenceRef: record.resolutions.at(-1).id,
      actorUserId: A.qaLead.id,
    });
  }, TEST_TIMEOUT_MS);

  // @spec NOTIF-RECUR-016, NOTIF-RECUR-017
  it('also sends recurrence_case_resolved to both Ops Leads and the Program Director as info for a case routed in the current episode', async () => {
    const s = await start();
    const state = await resolvedCase(s, { routed: true });

    const record = s.stored(state.caseId);
    expectCaseNotifications(
      s,
      record,
      'recurrence_case_resolved',
      [
        [A.qaLead2, 'info'],
        [A.opsLead, 'info'],
        [A.multi, 'info'],
        [A.director, 'info'],
      ],
      { occurrenceRef: record.resolutions.at(-1).id, actorUserId: A.qaLead.id },
    );
  }, TEST_TIMEOUT_MS);
});

describe('reopening', () => {
  // @spec NOTIF-RECUR-002, NOTIF-RECUR-018, NOTIF-ACTOR-010
  it('sends recurrence_case_reopened to both QA Leads as action with the episode 2 work key when a new validated occurrence reopens a resolved case', async () => {
    const s = await start();
    const state = await resolvedCase(s);

    await addOccurrence(s, state);

    const record = s.stored(state.caseId);
    expect(record).toMatchObject({ status: 'open', episode: 2 });
    const entry = record.statusHistory.at(-1);
    expect(entry).toMatchObject({ fromStatus: 'resolved', toStatus: 'open' });
    expectCaseNotifications(
      s,
      record,
      'recurrence_case_reopened',
      [
        [A.qaLead, 'action'],
        [A.qaLead2, 'action'],
      ],
      { occurrenceRef: entry.id, actorUserId: null },
    );
    expect(s.caseNotifications(state.caseId, 'recurrence_case_reopened').map((n) => n.workKey)).toEqual([
      `recurrence_case:${state.caseId}:2`,
      `recurrence_case:${state.caseId}:2`,
    ]);
    // The QA Lead whose validation reopened the case is told: the inline change has no actor.
    expect(s.caseNotifications(state.caseId, 'recurrence_case_reopened').some((n) => n.recipientUserId === A.qaLead.id && n.actorUserId === null)).toBe(true);
  }, TEST_TIMEOUT_MS);

  // @spec NOTIF-RECUR-002, NOTIF-RECUR-003
  it('also sends recurrence_case_reopened to both Ops Leads and the Program Director as info when the case was routed in an earlier episode', async () => {
    const s = await start();
    const state = await resolvedCase(s, { routed: true });

    await addOccurrence(s, state);

    const record = s.stored(state.caseId);
    expect(record).toMatchObject({ status: 'open', episode: 2 });
    expectCaseNotifications(
      s,
      record,
      'recurrence_case_reopened',
      [
        [A.qaLead, 'action'],
        [A.qaLead2, 'action'],
        [A.opsLead, 'info'],
        [A.multi, 'info'],
        [A.director, 'info'],
      ],
      { occurrenceRef: record.statusHistory.at(-1).id, actorUserId: null },
    );
  }, TEST_TIMEOUT_MS);
});

describe('below threshold and back above it', () => {
  // @spec NOTIF-RECUR-011, NOTIF-RECUR-004, NOTIF-RECUR-018
  it('sends recurrence_case_adjusted to both QA Leads as info, then recurrence_case_requalified to them as action for episode 2, on a case never routed', async () => {
    const s = await start();
    const state = await adjustedCase(s);

    const adjusted = s.stored(state.caseId);
    expect(adjusted).toMatchObject({ status: 'adjusted_below_threshold', episode: 1 });
    expectCaseNotifications(
      s,
      adjusted,
      'recurrence_case_adjusted',
      [
        [A.qaLead, 'info'],
        [A.qaLead2, 'info'],
      ],
      { occurrenceRef: adjusted.adjustments.at(-1).id, actorUserId: null },
    );

    await addOccurrence(s, state);

    const requalified = s.stored(state.caseId);
    expect(requalified).toMatchObject({ status: 'open', episode: 2, count: 2 });
    expectCaseNotifications(
      s,
      requalified,
      'recurrence_case_requalified',
      [
        [A.qaLead, 'action'],
        [A.qaLead2, 'action'],
      ],
      { occurrenceRef: requalified.statusHistory.at(-1).id, actorUserId: null },
    );
  }, TEST_TIMEOUT_MS);

  // @spec NOTIF-RECUR-010, NOTIF-RECUR-012, NOTIF-RECUR-005
  it('on a routed case: count_reduced to QA Leads only, adjusted also to Ops Leads and the Program Director, and requalified to the leads as info', async () => {
    const s = await start();
    const state = await routedCase(s);

    await removeOccurrence(s, state, 0);
    const reduced = s.stored(state.caseId);
    expect(reduced).toMatchObject({ status: 'routed', count: 2, requiredActionKey: 'formal_retraining', computedActionKey: 'targeted_coaching' });
    expectCaseNotifications(
      s,
      reduced,
      'recurrence_count_reduced',
      [
        [A.qaLead, 'info'],
        [A.qaLead2, 'info'],
      ],
      { occurrenceRef: reduced.adjustments.at(-1).id, actorUserId: null },
    );

    await removeOccurrence(s, state, 1);
    const adjusted = s.stored(state.caseId);
    expect(adjusted).toMatchObject({ status: 'adjusted_below_threshold', count: 1, episode: 1 });
    expectCaseNotifications(
      s,
      adjusted,
      'recurrence_case_adjusted',
      [
        [A.qaLead, 'info'],
        [A.qaLead2, 'info'],
        [A.opsLead, 'info'],
        [A.multi, 'info'],
        [A.director, 'info'],
      ],
      { occurrenceRef: adjusted.adjustments.at(-1).id, actorUserId: null },
    );

    await addOccurrence(s, state);
    const requalified = s.stored(state.caseId);
    expect(requalified).toMatchObject({ status: 'open', episode: 2, count: 2 });
    expectCaseNotifications(
      s,
      requalified,
      'recurrence_case_requalified',
      [
        [A.qaLead, 'action'],
        [A.qaLead2, 'action'],
        [A.opsLead, 'info'],
        [A.multi, 'info'],
        [A.director, 'info'],
      ],
      { occurrenceRef: requalified.statusHistory.at(-1).id, actorUserId: null },
    );
  }, TEST_TIMEOUT_MS);
});

describe('required action raised', () => {
  // @spec NOTIF-RECUR-006, NOTIF-RECUR-018, NOTIF-ACTOR-010
  it('sends recurrence_tier_escalated to both QA Leads as action, naming the up tier change, when a new occurrence raises an action_logged case', async () => {
    const s = await start();
    const state = await logQaLeadAction(s, await openTargetedCoaching(s));

    await addOccurrence(s, state);

    const record = s.stored(state.caseId);
    expect(record).toMatchObject({ status: 'open', episode: 1, requiredActionKey: 'formal_retraining' });
    const up = latestTierChange(record, 'up');
    expect(up).toMatchObject({ fromKey: 'targeted_coaching', toKey: 'formal_retraining' });
    expectCaseNotifications(
      s,
      record,
      'recurrence_tier_escalated',
      [
        [A.qaLead, 'action'],
        [A.qaLead2, 'action'],
      ],
      { occurrenceRef: up.id, actorUserId: null },
    );
  }, TEST_TIMEOUT_MS);

  // @spec NOTIF-RECUR-006, NOTIF-RECUR-007
  it('also sends recurrence_tier_escalated to both Ops Leads and the Program Director as info when the case is routed in the current episode', async () => {
    const s = await start();
    const state = await routedCase(s);

    await addOccurrence(s, state);

    const record = s.stored(state.caseId);
    expect(record).toMatchObject({ status: 'routed', requiredActionKey: 'escalation_corrective' });
    expectCaseNotifications(
      s,
      record,
      'recurrence_tier_escalated',
      [
        [A.qaLead, 'action'],
        [A.qaLead2, 'action'],
        [A.opsLead, 'info'],
        [A.multi, 'info'],
        [A.director, 'info'],
      ],
      { occurrenceRef: latestTierChange(record, 'up').id, actorUserId: null },
    );
  }, TEST_TIMEOUT_MS);
});

describe('count reduced and required action lowered', () => {
  // @spec NOTIF-RECUR-010, NOTIF-RECUR-008
  it('sends count_reduced to both QA Leads as info, then tier_lowered to the other QA Lead only when a QA Lead lowers the held tier', async () => {
    const s = await start();
    const state = await heldCase(s);

    const held = s.stored(state.caseId);
    expectCaseNotifications(
      s,
      held,
      'recurrence_count_reduced',
      [
        [A.qaLead, 'info'],
        [A.qaLead2, 'info'],
      ],
      { occurrenceRef: held.adjustments.at(-1).id, actorUserId: null },
    );

    await s.mustAct('qaLead', state.caseId, 'confirmLowerTier', { reason: LOWER_REASON });

    const lowered = s.stored(state.caseId);
    expect(lowered).toMatchObject({ status: 'open', requiredActionKey: 'targeted_coaching' });
    const down = latestTierChange(lowered, 'down_confirmed');
    expect(down).toMatchObject({ fromKey: 'formal_retraining', toKey: 'targeted_coaching', byUserId: A.qaLead.id });
    expectCaseNotifications(s, lowered, 'recurrence_tier_lowered', [[A.qaLead2, 'info']], { occurrenceRef: down.id, actorUserId: A.qaLead.id });
  }, TEST_TIMEOUT_MS);

  // @spec NOTIF-RECUR-008, NOTIF-RECUR-009
  it('also sends recurrence_tier_lowered to both Ops Leads and the Program Director as info when the case is routed in the current episode', async () => {
    const s = await start();
    const state = await routedCase(s);
    await removeOccurrence(s, state, 0);

    await s.mustAct('qaLead', state.caseId, 'confirmLowerTier', { reason: LOWER_REASON });

    const record = s.stored(state.caseId);
    expect(record).toMatchObject({ status: 'routed', requiredActionKey: 'targeted_coaching' });
    expectCaseNotifications(
      s,
      record,
      'recurrence_tier_lowered',
      [
        [A.qaLead2, 'info'],
        [A.opsLead, 'info'],
        [A.multi, 'info'],
        [A.director, 'info'],
      ],
      { occurrenceRef: latestTierChange(record, 'down_confirmed').id, actorUserId: A.qaLead.id },
    );
  }, TEST_TIMEOUT_MS);
});

describe('policy recompute with membership unchanged', () => {
  // @spec NOTIF-RECUR-020
  it('creates no notification and no ledger row when recurrence.reconcile recomputes a case under new policy revisions', async () => {
    const s = await start();
    const state = await openFormalRetraining(s);
    const notificationsBefore = s.notifications().length;
    const ledgerBefore = s.ledger().length;
    const caseNotificationsBefore = s.notifications(state.caseId).map((n) => n.id);

    // Revision 2 leaves the computed tier unchanged at count 3.
    const unchanged = await appendPolicyRevision(s, { thresholds: thresholds(2, 3, 5) });
    await runPolicyCommits(s, unchanged);
    expect(s.stored(state.caseId)).toMatchObject({
      status: 'open',
      count: 3,
      policyRevisionNumber: 2,
      computedActionKey: 'formal_retraining',
      requiredActionKey: 'formal_retraining',
    });

    // Revision 3 drops the computed tier; the required action is held.
    const lowered = await appendPolicyRevision(s, { thresholds: thresholds(2, 4, 5) });
    await runPolicyCommits(s, lowered);
    expect(s.stored(state.caseId)).toMatchObject({
      status: 'open',
      count: 3,
      policyRevisionNumber: 3,
      computedActionKey: 'targeted_coaching',
      requiredActionKey: 'formal_retraining',
    });
    expect(s.auditEventsFor(state.caseId).filter((e) => e.action === 'recurrence_case.policy_recomputed')).toHaveLength(2);

    // A routine run on unchanged data adds nothing either.
    await s.runReconcile({ kind: 'manual' });

    expect(s.notifications().length).toBe(notificationsBefore);
    expect(s.ledger().length).toBe(ledgerBefore);
    expect(s.notifications(state.caseId).map((n) => n.id)).toEqual(caseNotificationsBefore);
  }, TEST_TIMEOUT_MS);
});
