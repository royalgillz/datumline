// @vitest-environment node
//
// API tests for the `sla_owner_reassigned` notifications of sub-slice 2g,
// area A6, and for how a reassignment interacts with the SLA threshold
// alerts: the real `reassignSlaOwner` action on the evaluation endpoint, the
// real `sla.scan` job and the real NOTIF pipeline. They also cover the NOTIF
// halves of SLA-REASSIGN-021 (the action's request becomes notifications)
// and SLA-REASSIGN-022 (no replay of a passed threshold to the new owner),
// whose SLA halves are allocated to sub-slice 2e.
//
// Expected behavior comes from docs/intent/notifications/notifications-design.md:
//   - SLA timing and overdue escalation, reassignment row: the new owner
//     (the named user, or every eligible member of a role pool) gets
//     `action` with work key `attempt:<chainRootAttemptId>` and
//     `params.liveState`; the previous owner gets `info` only while IAM's
//     `canSee` still admits them (an author no longer assigned to a live
//     draft and a coach reassigned away from `ops_coaching` cannot see the
//     evaluation, so they get nothing); a previous owner dropped by the
//     filter is not a `no_recipient` case while the new owner remains;
//     evaluation link with focus `sla`; required type;
//   - Type Catalog: `occurrenceRef` `${attemptId}#${newOwnershipEntryId}`;
//     a reassignment never replays a threshold the attempt had already
//     passed to the new owner (`alreadyDueSoonAtAssignment`,
//     `alreadyOverdueAtAssignment`), writes no `no_recipient` row when that
//     skip is the only reason a required set is empty, leaves escalation
//     rules unaffected, and a threshold crossed after the reassignment
//     reaches the new owner normally;
//   - Actor Exclusion: the reassigning user is the request's actor; the scan
//     runs with a null actor, so that user is still escalated later;
// docs/intent/sla/sla-design.md (Active Attempt Reassignment: effects, flags
// from the live state, deadlines unchanged) and
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (Visibility:
// the authoring QAS no longer assigned sees a `returned` evaluation in the
// latest version view and a live draft not at all).
//
// The closing of the previous owner's open items as `no_longer_assigned` is
// asserted with the work-item tests (area A8), not here.
//
// Timeline: every stage opens at START_ISO (Tuesday 2026-10-06 10:00 in New
// York) with the 9-hour instants NINE_HOUR (Due Soon 18:30Z, deadline
// Wednesday 14:00Z, follow-up Thursday 14:00Z).
//
// Test data only. Vitest project 'api' (node environment).

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { prepareNotifEvalStore, startNotifServer } from '../../helpers/server/notif-eval-server.js';
import {
  ACC,
  assignToOps,
  createDraft,
  createSubmitted,
  currentEntry,
  items,
  ledgerRow,
  ledgerRows,
  HAVEN_TIMEZONE,
  moveTo,
  NINE_HOUR,
  NOTIF_ID,
  openAttempt,
  plusMs,
  priorities,
  reassign,
  reloadWithUser,
  returnForRework,
  runScan,
  scanAt,
  userOwner,
} from '../../helpers/server/notif-sla-a6.js';

const MINUTE_MS = 60 * 1000;

/** Wednesday 2026-10-07 11:00 in New York: every 9-hour stage opened at START_ISO is overdue. */
const OVERDUE_ISO = '2026-10-07T15:00:00.000Z';

let prepared;
let h;

beforeAll(async () => {
  prepared = await prepareNotifEvalStore();
}, 180_000);

afterEach(async () => {
  await h?.close();
  h = null;
});

async function start() {
  h = await startNotifServer({ document: prepared.document });
  return h;
}

function only(list) {
  expect(list).toHaveLength(1);
  return list[0];
}

/**
 * Asserts one sla_owner_reassigned notification and its delivered ledger
 * row: occurrence `${attemptId}#${newEntryId}`, the reassigning user as actor,
 * the API request as source, focus `sla`, and the work key by priority.
 */
function expectReassignedItem(n, { key, priority, evaluationId, attempt, newEntryId, actorKey }) {
  const recipientUserId = ACC[key].id;
  const occurrenceRef = `${attempt.id}#${newEntryId}`;
  expect(n.id).toMatch(NOTIF_ID);
  expect(n).toMatchObject({
    recipientUserId,
    type: 'sla_owner_reassigned',
    category: 'sla',
    priority,
    programCode: 'HAVEN',
    groupKey: `evaluation:${evaluationId}`,
    link: { entityType: 'evaluation', entityId: evaluationId, focus: 'sla' },
    actorUserId: ACC[actorKey].id,
    causedByUserId: null,
    sourceJobName: null,
    deduplicationKey: `sla_owner_reassigned|${evaluationId}|${occurrenceRef}|${recipientUserId}`,
    workKey: priority === 'action' ? `attempt:${attempt.chainRootAttemptId}` : null,
    workClosedAtIso: null,
    readAtIso: null,
  });
  expect(typeof n.sourceRequestId).toBe('string');
  expect(n.sourceRequestId.length).toBeGreaterThan(0);

  expect(ledgerRow(h, n.deduplicationKey)).toMatchObject({
    outcome: 'delivered',
    type: 'sla_owner_reassigned',
    category: 'sla',
    recipientUserId,
    notificationId: n.id,
    entityType: 'evaluation',
    entityId: evaluationId,
    programCode: 'HAVEN',
    occurrenceRef,
    attemptId: attempt.id,
    actorUserId: ACC[actorKey].id,
    causedByUserId: null,
    sourceRequestId: n.sourceRequestId,
    sourceJobName: null,
  });
}

/** Asserts a threshold item reached a recipient as the scan's, keyed on the chain root. */
function expectThreshold(n, { type, key, priority, evaluationId, attempt }) {
  expect(n).toMatchObject({
    recipientUserId: ACC[key].id,
    type,
    priority,
    link: { entityType: 'evaluation', entityId: evaluationId, focus: 'sla' },
    actorUserId: null,
    causedByUserId: null,
    sourceJobName: 'sla.scan',
    deduplicationKey: `${type}|${evaluationId}|${attempt.chainRootAttemptId}|${ACC[key].id}`,
    workKey: `attempt:${attempt.chainRootAttemptId}`,
  });
  expect(n.params.timezone).toBe(HAVEN_TIMEZONE);
}

describe('reassignment of an overdue qas_rework attempt', () => {
  // @spec NOTIF-SLA-015, NOTIF-SLA-016, NOTIF-SLA-017, NOTIF-DEDUP-016, NOTIF-DEDUP-020, NOTIF-SLA-002, NOTIF-SLA-020, SLA-REASSIGN-021, SLA-REASSIGN-022
  it('tells the new QAS (action, liveState overdue) and the authoring QAS (info); replays no passed threshold; the follow-up crossed later reaches the new QAS', async () => {
    await start();
    const submitted = await createSubmitted(h, prepared.fixture);
    const id = (await returnForRework(h, submitted.id)).id;
    const attempt = openAttempt(h, id);
    expect(attempt).toMatchObject({ stageType: 'qas_rework', ...NINE_HOUR });
    expect(currentEntry(attempt)).toMatchObject({ ownerKind: 'user', ownerUserId: ACC.qas.id });

    await scanAt(h, OVERDUE_ISO);
    expect(priorities(items(h, { entityId: id, type: 'sla_overdue' }))).toEqual({ qas: 'action', qaLead: 'escalation', qaLead2: 'escalation' });

    moveTo(h, plusMs(OVERDUE_ISO, 10 * MINUTE_MS));
    const record = await reassign(h, 'admin', id, userOwner('qas2'));
    expect(record.status).toBe('returned');
    const after = openAttempt(h, id);
    expect(after).toMatchObject({ id: attempt.id, deadlineIso: NINE_HOUR.deadlineIso, followUpAtIso: NINE_HOUR.followUpAtIso });
    const entry = currentEntry(after);
    expect(entry).toMatchObject({ ownerUserId: ACC.qas2.id, alreadyDueSoonAtAssignment: true, alreadyOverdueAtAssignment: true });

    const reassigned = items(h, { entityId: id, type: 'sla_owner_reassigned' });
    expect(priorities(reassigned)).toEqual({ qas2: 'action', qas: 'info' });
    const toNew = only(reassigned.filter((n) => n.priority === 'action'));
    expectReassignedItem(toNew, { key: 'qas2', priority: 'action', evaluationId: id, attempt: after, newEntryId: entry.id, actorKey: 'admin' });
    expect(toNew.params.liveState).toBe('overdue');
    const toPrevious = only(reassigned.filter((n) => n.priority === 'info'));
    expectReassignedItem(toPrevious, { key: 'qas', priority: 'info', evaluationId: id, attempt: after, newEntryId: entry.id, actorKey: 'admin' });
    expect(ledgerRows(h, { entityId: id, type: 'sla_owner_reassigned' }).map((r) => r.outcome)).toEqual(['delivered', 'delivered']);

    // Still overdue: nothing replayed to the new owner, no no_recipient row, no new escalation.
    await scanAt(h, plusMs(OVERDUE_ISO, 20 * MINUTE_MS));
    expect(items(h, { entityId: id, type: 'sla_overdue', recipientKey: 'qas2' })).toEqual([]);
    expect(items(h, { entityId: id, type: 'sla_due_soon', recipientKey: 'qas2' })).toEqual([]);
    expect(items(h, { entityId: id, type: 'sla_overdue' })).toHaveLength(3);
    expect(ledgerRows(h, { entityId: id, outcome: 'no_recipient' })).toEqual([]);

    // The follow-up threshold, crossed after the reassignment, reaches the new owner; the leads' escalation names them.
    await scanAt(h, NINE_HOUR.followUpAtIso);
    const followUp = items(h, { entityId: id, type: 'sla_overdue_follow_up' });
    expect(priorities(followUp)).toEqual({ qas2: 'action', qaLead: 'escalation', qaLead2: 'escalation' });
    expectThreshold(only(followUp.filter((n) => n.priority === 'action')), { type: 'sla_overdue_follow_up', key: 'qas2', priority: 'action', evaluationId: id, attempt: after });
    for (const n of followUp.filter((x) => x.priority === 'escalation')) {
      expect(n.params).toMatchObject({ ownerUserId: ACC.qas2.id, ownerRole: 'qas', ownerNameSnapshot: ACC.qas2.name });
    }
  }, 180_000);
});

describe('reassignment of a draft in Due Soon', () => {
  // @spec NOTIF-DEDUP-020, NOTIF-DEDUP-021, NOTIF-SLA-015, NOTIF-SLA-016, NOTIF-SLA-017, NOTIF-SLA-004, SLA-REASSIGN-021, SLA-REASSIGN-022
  it('tells the new QAS only (liveState due_soon; the author cannot see a draft no longer assigned to them); its skipped Due Soon writes no no_recipient row; its later Overdue arrives', async () => {
    await start();
    const id = (await createDraft(h, prepared.fixture)).id;
    const attempt = openAttempt(h, id);
    expect(attempt).toMatchObject({ stageType: 'qas_submission', ...NINE_HOUR });

    await scanAt(h, NINE_HOUR.dueSoonAtIso);
    expect(priorities(items(h, { entityId: id, type: 'sla_due_soon' }))).toEqual({ qas: 'action' });

    moveTo(h, plusMs(NINE_HOUR.dueSoonAtIso, 10 * MINUTE_MS));
    const record = await reassign(h, 'admin', id, userOwner('qas2'));
    expect(record).toMatchObject({ status: 'draft', assignedQasUserId: ACC.qas2.id });
    const entry = currentEntry(openAttempt(h, id));
    expect(entry).toMatchObject({ ownerUserId: ACC.qas2.id, alreadyDueSoonAtAssignment: true, alreadyOverdueAtAssignment: false });

    const reassigned = items(h, { entityId: id, type: 'sla_owner_reassigned' });
    expect(priorities(reassigned)).toEqual({ qas2: 'action' });
    expectReassignedItem(reassigned[0], { key: 'qas2', priority: 'action', evaluationId: id, attempt, newEntryId: entry.id, actorKey: 'admin' });
    expect(reassigned[0].params.liveState).toBe('due_soon');
    expect(ledgerRows(h, { entityId: id, type: 'sla_owner_reassigned' }).map((r) => r.outcome)).toEqual(['delivered']);

    // Still Due Soon: the only candidate (the new owner) is skipped, and that writes no no_recipient row.
    await scanAt(h, plusMs(NINE_HOUR.dueSoonAtIso, 20 * MINUTE_MS));
    expect(items(h, { entityId: id, type: 'sla_due_soon' }).map((n) => n.recipientUserId)).toEqual([ACC.qas.id]);
    expect(ledgerRows(h, { entityId: id, type: 'sla_due_soon' }).map((r) => r.outcome)).toEqual(['delivered']);
    expect(ledgerRow(h, `sla_due_soon|${id}|${attempt.chainRootAttemptId}|#no_recipient`)).toBeUndefined();

    // Overdue is crossed after the reassignment: the new owner gets it, the leads' escalation names them.
    await scanAt(h, OVERDUE_ISO);
    const overdue = items(h, { entityId: id, type: 'sla_overdue' });
    expect(priorities(overdue)).toEqual({ qas2: 'action', qaLead: 'escalation', qaLead2: 'escalation' });
    expectThreshold(only(overdue.filter((n) => n.priority === 'action')), { type: 'sla_overdue', key: 'qas2', priority: 'action', evaluationId: id, attempt });
    for (const n of overdue.filter((x) => x.priority === 'escalation')) {
      expect(n.params).toMatchObject({ ownerUserId: ACC.qas2.id, ownerRole: 'qas', ownerNameSnapshot: ACC.qas2.name });
    }
  }, 180_000);
});

describe('reassignment of an overdue ops_coaching attempt', () => {
  // @spec NOTIF-SLA-015, NOTIF-SLA-016, NOTIF-SLA-017, NOTIF-DEDUP-020, NOTIF-SLA-009, NOTIF-ACTOR-008, NOTIF-RESOLVE-008, SLA-REASSIGN-021, SLA-REASSIGN-022, SLA-REASSIGN-026
  it('tells the new coach only (the former coach can no longer see it, no no_recipient row), and the Ops Lead who reassigned is still escalated at follow-up', async () => {
    await start();
    const submitted = await createSubmitted(h, prepared.fixture);
    const id = (await assignToOps(h, submitted.id)).id;
    const attempt = openAttempt(h, id);
    expect(attempt).toMatchObject({ stageType: 'ops_coaching', ...NINE_HOUR });

    await scanAt(h, OVERDUE_ISO);
    expect(priorities(items(h, { entityId: id, type: 'sla_overdue' }))).toEqual({ opsPersonnel: 'action', opsLead: 'escalation', multi: 'escalation' });

    moveTo(h, plusMs(OVERDUE_ISO, 10 * MINUTE_MS));
    const record = await reassign(h, 'opsLead', id, userOwner('ops2'));
    expect(record).toMatchObject({ status: 'assigned_ops', assignedOpsUserId: ACC.ops2.id });
    const entry = currentEntry(openAttempt(h, id));
    expect(entry).toMatchObject({ ownerUserId: ACC.ops2.id, alreadyOverdueAtAssignment: true });

    const reassigned = items(h, { entityId: id, type: 'sla_owner_reassigned' });
    expect(priorities(reassigned)).toEqual({ ops2: 'action' });
    expectReassignedItem(reassigned[0], { key: 'ops2', priority: 'action', evaluationId: id, attempt, newEntryId: entry.id, actorKey: 'opsLead' });
    expect(reassigned[0].params.liveState).toBe('overdue');
    expect(ledgerRows(h, { entityId: id, type: 'sla_owner_reassigned' }).map((r) => r.outcome)).toEqual(['delivered']);

    await scanAt(h, plusMs(OVERDUE_ISO, 20 * MINUTE_MS));
    expect(items(h, { entityId: id, type: 'sla_overdue', recipientKey: 'ops2' })).toEqual([]);
    expect(ledgerRows(h, { entityId: id, outcome: 'no_recipient' })).toEqual([]);

    await scanAt(h, NINE_HOUR.followUpAtIso);
    const followUp = items(h, { entityId: id, type: 'sla_overdue_follow_up' });
    expect(priorities(followUp)).toEqual({ ops2: 'action', opsLead: 'escalation', multi: 'escalation' });
    expectThreshold(only(followUp.filter((n) => n.priority === 'action')), { type: 'sla_overdue_follow_up', key: 'ops2', priority: 'action', evaluationId: id, attempt });
    for (const n of followUp.filter((x) => x.priority === 'escalation')) {
      expect(n.params).toMatchObject({ ownerUserId: ACC.ops2.id, ownerRole: 'ops_personnel', ownerNameSnapshot: ACC.ops2.name });
    }
    expect(items(h, { entityId: id, recipientKey: 'opsPersonnel', type: 'sla_owner_reassigned' })).toEqual([]);

    // The former coach's earlier notifications on the evaluation stay listed, with linkAvailable false.
    const formerIds = items(h, { entityId: id, recipientKey: 'opsPersonnel' }).map((n) => n.id);
    expect(formerIds.length).toBeGreaterThan(0);
    const formerTypes = new Set(items(h, { entityId: id, recipientKey: 'opsPersonnel' }).map((n) => n.type));
    expect(formerTypes.has('sla_overdue')).toBe(true);
    const listed = await (await h.as('opsPersonnel')).get(`/api/notifications?ids=${formerIds.join(',')}`);
    expect(listed.status, listed.text).toBe(200);
    expect(listed.body.data.map((n) => n.id).sort()).toEqual([...formerIds].sort());
    for (const n of listed.body.data) expect({ id: n.id, type: n.type, linkAvailable: n.linkAvailable }).toEqual({ id: n.id, type: n.type, linkAvailable: false });
    // The new coach's items on it stay linked.
    const newIds = items(h, { entityId: id, recipientKey: 'ops2' }).map((n) => n.id);
    const newListed = await (await h.as('ops2')).get(`/api/notifications?ids=${newIds.join(',')}`);
    for (const n of newListed.body.data) expect(n.linkAvailable).toBe(true);
  }, 180_000);
});

describe('reassignment of a pooled qa_lead_review to a named QA Lead', () => {
  // @spec NOTIF-SLA-015, NOTIF-SLA-016, NOTIF-DEDUP-016, NOTIF-RULE-010, SLA-REASSIGN-021, SLA-REASSIGN-022, NOTIF-SLA-023
  it('tells qaLead2 (action, liveState on_track) and the other pool member qaLead (info); the Due Soon crossed later reaches qaLead2 only', async () => {
    await start();
    const id = (await createSubmitted(h, prepared.fixture, { severity: 'high' })).id;
    const attempt = openAttempt(h, id);
    expect(attempt).toMatchObject({ stageType: 'qa_lead_review', effectiveSeveritySnapshot: 'high', ...NINE_HOUR });
    expect(currentEntry(attempt)).toMatchObject({ ownerKind: 'role_pool', ownerRole: 'qa_lead' });

    moveTo(h, plusMs(NINE_HOUR.startedAtIso, 10 * MINUTE_MS));
    await reassign(h, 'admin', id, userOwner('qaLead2'));
    const entry = currentEntry(openAttempt(h, id));
    expect(entry).toMatchObject({ ownerKind: 'user', ownerUserId: ACC.qaLead2.id, alreadyDueSoonAtAssignment: false, alreadyOverdueAtAssignment: false });

    const reassigned = items(h, { entityId: id, type: 'sla_owner_reassigned' });
    expect(priorities(reassigned)).toEqual({ qaLead2: 'action', qaLead: 'info' });
    const toNew = only(reassigned.filter((n) => n.priority === 'action'));
    expectReassignedItem(toNew, { key: 'qaLead2', priority: 'action', evaluationId: id, attempt, newEntryId: entry.id, actorKey: 'admin' });
    expect(toNew.params.liveState).toBe('on_track');
    // The new owner's item names the new entry's owner, so the title can tell a named owner from a pool.
    expect(toNew.params).toMatchObject({ ownerUserId: ACC.qaLead2.id, ownerRole: 'qa_lead' });
    const toPrevious = only(reassigned.filter((n) => n.priority === 'info'));
    expect(Object.keys(toPrevious.params).sort()).toEqual(['evaluationId', 'stageType']);
    expectReassignedItem(only(reassigned.filter((n) => n.priority === 'info')), {
      key: 'qaLead',
      priority: 'info',
      evaluationId: id,
      attempt,
      newEntryId: entry.id,
      actorKey: 'admin',
    });

    await scanAt(h, NINE_HOUR.dueSoonAtIso);
    const dueSoon = items(h, { entityId: id, type: 'sla_due_soon' });
    expect(priorities(dueSoon)).toEqual({ qaLead2: 'action' });
    expectThreshold(dueSoon[0], { type: 'sla_due_soon', key: 'qaLead2', priority: 'action', evaluationId: id, attempt });
  }, 180_000);
});

describe('reassignment of a QA Lead stage back to the pool', () => {
  // @spec NOTIF-SLA-015, NOTIF-SLA-016, SLA-REASSIGN-021, NOTIF-SLA-023
  it('tells every eligible pool member as action, keeping the previous named owner once under the new-owner rule', async () => {
    await start();
    const id = (await createSubmitted(h, prepared.fixture, { severity: 'high' })).id;
    const attempt = openAttempt(h, id);
    expect(currentEntry(attempt)).toMatchObject({ ownerKind: 'role_pool', ownerRole: 'qa_lead' });

    moveTo(h, plusMs(NINE_HOUR.startedAtIso, 10 * MINUTE_MS));
    await reassign(h, 'admin', id, userOwner('qaLead2'));
    moveTo(h, plusMs(NINE_HOUR.startedAtIso, 20 * MINUTE_MS));
    await reassign(h, 'admin', id, { ownerKind: 'role_pool', ownerUserId: null });
    const after = openAttempt(h, id);
    const entry = currentEntry(after);
    expect(entry).toMatchObject({ ownerKind: 'role_pool', ownerRole: 'qa_lead', ownerUserId: null });

    const occurrenceRef = `${after.id}#${entry.id}`;
    const toPool = items(h, { entityId: id, type: 'sla_owner_reassigned' }).filter((n) => n.deduplicationKey.includes(`|${occurrenceRef}|`));
    expect(priorities(toPool)).toEqual({ qaLead: 'action', qaLead2: 'action' });
    expect(toPool).toHaveLength(2);
    for (const n of toPool) {
      expectReassignedItem(n, { key: n.recipientUserId === ACC.qaLead.id ? 'qaLead' : 'qaLead2', priority: 'action', evaluationId: id, attempt: after, newEntryId: entry.id, actorKey: 'admin' });
      expect(n.params.liveState).toBe('on_track');
      // A role pool: no owner user, the pool's role.
      expect(n.params).toMatchObject({ ownerUserId: null, ownerRole: 'qa_lead' });
    }
    expect(ledgerRows(h, { entityId: id, type: 'sla_owner_reassigned' }).filter((r) => r.occurrenceRef === occurrenceRef).map((r) => r.outcome)).toEqual(['delivered', 'delivered']);
  }, 180_000);
});

describe('reassignment after the follow-up instant', () => {
  // @spec NOTIF-DEDUP-020, NOTIF-DEDUP-021
  it('replays no threshold to the new owner, writes no no_recipient row and leaves the leads escalated once', async () => {
    await start();
    const id = (await createDraft(h, prepared.fixture)).id;
    const attempt = openAttempt(h, id);
    expect(attempt).toMatchObject({ stageType: 'qas_submission', ...NINE_HOUR });

    await scanAt(h, NINE_HOUR.followUpAtIso);
    const followUpBefore = items(h, { entityId: id, type: 'sla_overdue_follow_up' });
    expect(followUpBefore.filter((n) => n.priority === 'action').map((n) => n.recipientUserId)).toEqual([ACC.qas.id]);
    const escalationsBefore = followUpBefore.filter((n) => n.priority === 'escalation');
    expect(escalationsBefore).toHaveLength(2);

    moveTo(h, plusMs(NINE_HOUR.followUpAtIso, 10 * MINUTE_MS));
    await reassign(h, 'admin', id, userOwner('qas2'));
    const entry = currentEntry(openAttempt(h, id));
    expect(entry).toMatchObject({ ownerUserId: ACC.qas2.id, alreadyDueSoonAtAssignment: true, alreadyOverdueAtAssignment: true });
    expect(Date.parse(entry.assignedAtIso)).toBeGreaterThan(Date.parse(NINE_HOUR.followUpAtIso));

    await scanAt(h, plusMs(NINE_HOUR.followUpAtIso, 20 * MINUTE_MS));
    for (const type of ['sla_due_soon', 'sla_overdue', 'sla_overdue_follow_up']) {
      expect(items(h, { entityId: id, type, recipientKey: 'qas2' }), type).toEqual([]);
    }
    expect(ledgerRows(h, { entityId: id, outcome: 'no_recipient' })).toEqual([]);
    const escalationsAfter = items(h, { entityId: id, type: 'sla_overdue_follow_up' }).filter((n) => n.priority === 'escalation');
    expect(escalationsAfter.map((n) => n.id)).toEqual(escalationsBefore.map((n) => n.id));
  }, 180_000);
});

describe('a skipped threshold whose new owner is ineligible', () => {
  // @spec NOTIF-DEDUP-021
  it('writes the no_recipient row, because the skipped owner would not have passed the eligibility filter', async () => {
    await start();
    const id = (await createDraft(h, prepared.fixture)).id;
    const attempt = openAttempt(h, id);

    await scanAt(h, NINE_HOUR.dueSoonAtIso);
    expect(priorities(items(h, { entityId: id, type: 'sla_due_soon' }))).toEqual({ qas: 'action' });

    moveTo(h, plusMs(NINE_HOUR.dueSoonAtIso, 10 * MINUTE_MS));
    await reassign(h, 'admin', id, userOwner('qas2'));
    expect(currentEntry(openAttempt(h, id))).toMatchObject({ ownerUserId: ACC.qas2.id, alreadyDueSoonAtAssignment: true, alreadyOverdueAtAssignment: false });
    const noRecipientKey = `sla_due_soon|${id}|${attempt.chainRootAttemptId}|#no_recipient`;
    expect(ledgerRow(h, noRecipientKey)).toBeUndefined();

    h = await reloadWithUser(h, 'qas2', { status: 'inactive' }, plusMs(NINE_HOUR.dueSoonAtIso, 20 * MINUTE_MS));
    await runScan(h);

    expect(items(h, { entityId: id, type: 'sla_due_soon' }).map((n) => n.recipientUserId)).toEqual([ACC.qas.id]);
    expect(ledgerRow(h, noRecipientKey)).toMatchObject({ outcome: 'no_recipient', reason: 'no_eligible_recipient', recipientUserId: null, notificationId: null });
    expect(ledgerRows(h, { entityId: id, type: 'sla_due_soon' }).map((r) => r.outcome)).toEqual(['delivered', 'no_recipient']);
  }, 180_000);
});
