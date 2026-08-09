// @vitest-environment node
//
// API tests for the SLA threshold and overdue escalation notifications of
// sub-slice 2g, area A6: the real `sla.scan` job emits `sla_due_soon`,
// `sla_overdue` and `sla_overdue_follow_up` requests and the real NOTIF
// pipeline resolves, filters, deduplicates and writes them, on evaluations
// opened through the real evaluation actions.
//
// Expected behavior comes from docs/intent/notifications/notifications-design.md:
//   - SLA timing and overdue escalation: the stage table (QAS stages: Stage
//     owner `action` at every threshold, Program QA Leads `escalation` at
//     Overdue and follow-up; QA Lead stages: Due Soon to the Stage owner only
//     when the attempt's `effectiveSeveritySnapshot` is High or Critical, no
//     notification and no ledger row otherwise, Overdue to the Stage owner
//     only, follow-up to the Stage owner and Program Directors `escalation`;
//     `ops_coaching`: Stage owner `action`, Program Ops Leads `escalation` at
//     Overdue and follow-up); every item carries work key
//     `attempt:<chainRootAttemptId>`, focus `sla`, `params.dueAtIso` and
//     `params.timezone` (the attempt's `calendarSnapshot.timezone`);
//     escalations carry `params.ownerUserId`, `ownerRole` and
//     `ownerNameSnapshot`, with `ownerUserId` null for a role pool; a stage
//     owner who is also a lead gets the owner item only, by precedence;
//     recipients are resolved against `tx` on every scan, so a lead added
//     while a stage is past a threshold is told once on the next scan;
//   - Type Catalog and Deduplication Keys: SLA thresholds use the attempt's
//     `chainRootAttemptId` as `occurrenceRef`, so a restore continuation never
//     alerts again while a new round (a new chain) does; delivered keys are
//     `${type}|${entityId}|${occurrenceRef}|${recipientUserId}`, suppressed
//     keys end `|#${outcome}`;
//   - Processing contract steps 3 to 8 (eligibility filter, `no_recipient`
//     for a required type left empty, actor exclusion, deduplication);
//   - Actor Exclusion: the SLA scan runs with a null actor;
//   - Background Jobs: NOTIF registers no overdue-escalation job; only
//     `notifications.reconcile-work` (the outbox drain is not registered
//     while NOTIFY_CHANNELS is empty);
//   - an evaluation that fails `checkSlaInvariants` produces no threshold
//     request, so it gets no notification;
// docs/intent/sla/sla-design.md (Live state, SLA scan job, Restore
// continuation, Allowances and Alert thresholds) and
// docs/intent/data-platform/data-platform-design.md (Test seams: manual
// clock, `runner.run(name, { kind: 'manual' })` with scheduling off).
//
// Timeline: every stage opens at START_ISO, Tuesday 2026-10-06 10:00 in New
// York; the instants of a 9-hour stage are NINE_HOUR (Due Soon 18:30Z,
// deadline Wednesday 14:00Z, follow-up Thursday 14:00Z) and of a Meets
// Standard review EIGHTEEN_HOUR (notif-sla-a6.js). Each test checks the
// instants on the stored attempt before relying on them.
//
// Program HAVEN recipients in NOTIF_EVAL_ACCOUNTS: QA Leads qaLead and
// qaLead2 (qaLeadInactive is inactive, qaLeadOther is in OTHER only), Ops
// Leads opsLead and multi (opsLeadOther is in OTHER only), Program Director
// director, Administrators admin and admin2.
//
// Test data only. Vitest project 'api' (node environment).

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { prepareNotifEvalStore, reloadNotifServer, startNotifServer } from '../../helpers/server/notif-eval-server.js';
import {
  ACC,
  act,
  assignToOps,
  createDraft,
  createSubmitted,
  createUser,
  currentEntry,
  EIGHTEEN_HOUR,
  episodesOf,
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
  recipientKeys,
  reloadWithUser,
  returnForRework,
  runScan,
  scanAt,
  scanViolationsOf,
  slaItems,
  stored,
  submitCoaching,
  THRESHOLD_TYPES,
  userOwner,
} from '../../helpers/server/notif-sla-a6.js';
import { SLA_INVARIANT_CODES } from '../../helpers/server/sla-invariant-records.js';

const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

/** START_ISO, the instant every stage in this file opens at. */
const START_OF_DAY = NINE_HOUR.startedAtIso;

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

function fixture() {
  return prepared.fixture;
}

/**
 * Asserts one threshold notification and its delivered ledger row: recipient,
 * type, category, priority, entity link with focus `sla`, null actors, job
 * source, deduplication key on the chain root, work key on the chain root,
 * open work, unread, due instant and timezone.
 */
function expectThresholdItem(n, { type, key, priority, evaluationId, attempt }) {
  const recipientUserId = typeof key === 'string' && ACC[key] ? ACC[key].id : key;
  expect(n.id).toMatch(NOTIF_ID);
  expect(n).toMatchObject({
    recipientUserId,
    type,
    category: 'sla',
    priority,
    programCode: 'HAVEN',
    groupKey: `evaluation:${evaluationId}`,
    link: { entityType: 'evaluation', entityId: evaluationId, focus: 'sla' },
    actorUserId: null,
    causedByUserId: null,
    sourceRequestId: null,
    sourceJobName: 'sla.scan',
    deduplicationKey: `${type}|${evaluationId}|${attempt.chainRootAttemptId}|${recipientUserId}`,
    workKey: `attempt:${attempt.chainRootAttemptId}`,
    workClosedAtIso: null,
    workClosedReason: null,
    readAtIso: null,
  });
  expect(n.params.timezone).toBe(HAVEN_TIMEZONE);
  // Design, Data Model params table and Decisions row "Due time in sla_due_soon": the attempt's deadlineIso for all three types (NOTIF-SLA-012).
  expect(n.params.dueAtIso).toBe(attempt.deadlineIso);
  expect(n.params.dueAtIso).not.toBe(attempt.dueSoonAtIso);
  expect(n.params).not.toHaveProperty('missingOwnerReason');

  const row = ledgerRow(h, n.deduplicationKey);
  expect(row).toMatchObject({
    deduplicationKey: n.deduplicationKey,
    outcome: 'delivered',
    type,
    category: 'sla',
    recipientUserId,
    notificationId: n.id,
    entityType: 'evaluation',
    entityId: evaluationId,
    programCode: 'HAVEN',
    occurrenceRef: attempt.chainRootAttemptId,
    attemptId: attempt.id,
    actorUserId: null,
    causedByUserId: null,
    sourceRequestId: null,
    sourceJobName: 'sla.scan',
    version: 1,
  });
}

/** Asserts the owner fields of an escalation's params against the attempt's current ownership entry. */
function expectEscalationOwner(n, entry, { ownerUserId, ownerRole, ownerNameSnapshot }) {
  expect(entry).toMatchObject({ ownerUserId, ownerRole, ownerNameSnapshot });
  expect(n.params).toMatchObject({ ownerUserId, ownerRole, ownerNameSnapshot });
}

function only(list) {
  expect(list).toHaveLength(1);
  return list[0];
}

describe('QAS stages: owner action at every threshold, Program QA Leads escalated at Overdue and follow-up', () => {
  const cases = [
    {
      stageType: 'qas_submission',
      build: async () => createDraft(h, fixture()),
    },
    {
      stageType: 'qas_rework',
      build: async () => {
        const submitted = await createSubmitted(h, fixture());
        return returnForRework(h, submitted.id);
      },
    },
  ];

  // @spec NOTIF-SLA-001, NOTIF-SLA-003, NOTIF-SLA-004, NOTIF-SLA-007, NOTIF-SLA-010, NOTIF-SLA-011, NOTIF-SLA-012, NOTIF-SLA-019, NOTIF-SLA-020, NOTIF-RULE-010, NOTIF-ACTOR-008, NOTIF-DEDUP-012
  it.each(cases)('$stageType: Due Soon to the QAS only, Overdue and follow-up to the QAS (action) and both HAVEN QA Leads (escalation), each once', async ({ stageType, build }) => {
    await start();
    const evaluation = await build();
    const id = evaluation.id;
    const attempt = openAttempt(h, id);
    expect(attempt).toMatchObject({ stageType, ...NINE_HOUR, chainRootAttemptId: attempt.id });
    expect(attempt.calendarSnapshot.timezone).toBe(HAVEN_TIMEZONE);
    const entry = currentEntry(attempt);
    expect(entry).toMatchObject({ ownerKind: 'user', ownerUserId: ACC.qas.id });

    // Due Soon: the Stage owner only.
    await scanAt(h, NINE_HOUR.dueSoonAtIso);
    const dueSoon = items(h, { entityId: id, type: 'sla_due_soon' });
    expect(priorities(dueSoon)).toEqual({ qas: 'action' });
    expectThresholdItem(dueSoon[0], { type: 'sla_due_soon', key: 'qas', priority: 'action', evaluationId: id, attempt });

    // Past the deadline, NOTIF's own job escalates nothing: only sla.scan's requests do.
    moveTo(h, OVERDUE_ISO);
    const reconcile = await h.runner.run('notifications.reconcile-work', { kind: 'manual' });
    expect(reconcile.lastOutcome).not.toBe('failed');
    expect(items(h, { entityId: id, type: 'sla_overdue' })).toEqual([]);

    // Overdue: owner action, QA Leads escalation naming the owner.
    await runScan(h);
    const overdue = items(h, { entityId: id, type: 'sla_overdue' });
    expect(priorities(overdue)).toEqual({ qas: 'action', qaLead: 'escalation', qaLead2: 'escalation' });
    for (const n of overdue) {
      const key = n.recipientUserId === ACC.qas.id ? 'qas' : n.recipientUserId === ACC.qaLead.id ? 'qaLead' : 'qaLead2';
      expectThresholdItem(n, { type: 'sla_overdue', key, priority: key === 'qas' ? 'action' : 'escalation', evaluationId: id, attempt });
      if (key !== 'qas') expectEscalationOwner(n, entry, { ownerUserId: ACC.qas.id, ownerRole: 'qas', ownerNameSnapshot: ACC.qas.name });
    }

    // Follow-up: the same recipients again, for the new type.
    await scanAt(h, NINE_HOUR.followUpAtIso);
    const followUp = items(h, { entityId: id, type: 'sla_overdue_follow_up' });
    expect(priorities(followUp)).toEqual({ qas: 'action', qaLead: 'escalation', qaLead2: 'escalation' });
    for (const n of followUp) {
      const key = n.recipientUserId === ACC.qas.id ? 'qas' : n.recipientUserId === ACC.qaLead.id ? 'qaLead' : 'qaLead2';
      expectThresholdItem(n, { type: 'sla_overdue_follow_up', key, priority: key === 'qas' ? 'action' : 'escalation', evaluationId: id, attempt });
      if (key !== 'qas') expectEscalationOwner(n, entry, { ownerUserId: ACC.qas.id, ownerRole: 'qas', ownerNameSnapshot: ACC.qas.name });
    }

    // A rerun past every threshold creates nothing new: one item per type, chain and recipient.
    const before = { items: slaItems(h, id).length, ledger: ledgerRows(h, { entityId: id }).length };
    await scanAt(h, plusMs(NINE_HOUR.followUpAtIso, 10 * MINUTE_MS));
    expect(slaItems(h, id)).toHaveLength(before.items);
    expect(ledgerRows(h, { entityId: id })).toHaveLength(before.ledger);
    expect(slaItems(h, id)).toHaveLength(7);

    // Nobody outside the matrix: no Program Director, Ops Lead or Administrator, no inactive or other-program lead.
    expect(recipientKeys(slaItems(h, id))).toEqual(['qaLead', 'qaLead2', 'qas']);
  }, 180_000);
});

describe('ops_coaching: owner action at every threshold, Program Ops Leads escalated at Overdue and follow-up', () => {
  // @spec NOTIF-SLA-003, NOTIF-SLA-006, NOTIF-SLA-009, NOTIF-SLA-011, NOTIF-SLA-012, NOTIF-SLA-020, NOTIF-RULE-010, NOTIF-ACTOR-008
  it('Due Soon to the coach only; Overdue and follow-up to the coach (action) and the HAVEN Ops Leads opsLead and multi (escalation)', async () => {
    await start();
    const submitted = await createSubmitted(h, fixture());
    const record = await assignToOps(h, submitted.id);
    const id = record.id;
    const attempt = openAttempt(h, id);
    expect(attempt).toMatchObject({ stageType: 'ops_coaching', ...NINE_HOUR });
    const entry = currentEntry(attempt);

    await scanAt(h, NINE_HOUR.dueSoonAtIso);
    const dueSoon = items(h, { entityId: id, type: 'sla_due_soon' });
    expect(priorities(dueSoon)).toEqual({ opsPersonnel: 'action' });
    expectThresholdItem(dueSoon[0], { type: 'sla_due_soon', key: 'opsPersonnel', priority: 'action', evaluationId: id, attempt });

    for (const [type, iso] of [
      ['sla_overdue', OVERDUE_ISO],
      ['sla_overdue_follow_up', NINE_HOUR.followUpAtIso],
    ]) {
      await scanAt(h, iso);
      const list = items(h, { entityId: id, type });
      expect(priorities(list)).toEqual({ opsPersonnel: 'action', opsLead: 'escalation', multi: 'escalation' });
      for (const n of list) {
        const key = n.recipientUserId === ACC.opsPersonnel.id ? 'opsPersonnel' : n.recipientUserId === ACC.opsLead.id ? 'opsLead' : 'multi';
        expectThresholdItem(n, { type, key, priority: key === 'opsPersonnel' ? 'action' : 'escalation', evaluationId: id, attempt });
        if (key !== 'opsPersonnel') {
          expectEscalationOwner(n, entry, { ownerUserId: ACC.opsPersonnel.id, ownerRole: 'ops_personnel', ownerNameSnapshot: ACC.opsPersonnel.name });
        }
      }
    }
    expect(recipientKeys(slaItems(h, id))).toEqual(['multi', 'opsLead', 'opsPersonnel']);
  }, 180_000);
});

describe('QA Lead stages', () => {
  // @spec NOTIF-SLA-005, NOTIF-SLA-008, NOTIF-SLA-010, NOTIF-SLA-020, NOTIF-SLA-022, NOTIF-RULE-011
  it('a Meets Standard review gets no Due Soon item or ledger row, Overdue to every pool member (action), follow-up adds the Program Director (escalation, pool owner)', async () => {
    await start();
    const record = await createSubmitted(h, fixture(), { severity: 'meets_standard' });
    const id = record.id;
    const attempt = openAttempt(h, id);
    expect(attempt).toMatchObject({ stageType: 'qa_lead_review', effectiveSeveritySnapshot: 'meets_standard', ...EIGHTEEN_HOUR });
    const entry = currentEntry(attempt);
    expect(entry).toMatchObject({ ownerKind: 'role_pool', ownerUserId: null, ownerRole: 'qa_lead' });

    // In due_soon: nothing at all, not even a no_recipient row.
    await scanAt(h, plusMs(EIGHTEEN_HOUR.dueSoonAtIso, HOUR_MS));
    expect(items(h, { entityId: id, type: 'sla_due_soon' })).toEqual([]);
    expect(ledgerRows(h, { entityId: id, type: 'sla_due_soon' })).toEqual([]);

    // Overdue: the Stage owner only (every eligible pool member), no escalation.
    await scanAt(h, plusMs(EIGHTEEN_HOUR.deadlineIso, HOUR_MS));
    const overdue = items(h, { entityId: id, type: 'sla_overdue' });
    expect(priorities(overdue)).toEqual({ qaLead: 'action', qaLead2: 'action' });
    for (const n of overdue) {
      expectThresholdItem(n, { type: 'sla_overdue', key: n.recipientUserId === ACC.qaLead.id ? 'qaLead' : 'qaLead2', priority: 'action', evaluationId: id, attempt });
    }

    // Follow-up: the pool again (action) and the Program Director (escalation) naming the pool.
    await scanAt(h, EIGHTEEN_HOUR.followUpAtIso);
    const followUp = items(h, { entityId: id, type: 'sla_overdue_follow_up' });
    expect(priorities(followUp)).toEqual({ qaLead: 'action', qaLead2: 'action', director: 'escalation' });
    const escalation = only(followUp.filter((n) => n.priority === 'escalation'));
    expectThresholdItem(escalation, { type: 'sla_overdue_follow_up', key: 'director', priority: 'escalation', evaluationId: id, attempt });
    // Design, Data Model params table: `ownerUserId` and `ownerNameSnapshot` are null for a role pool.
    expect(entry).toMatchObject({ ownerUserId: null, ownerRole: 'qa_lead' });
    expect(escalation.params).toMatchObject({ ownerUserId: null, ownerRole: 'qa_lead', ownerNameSnapshot: null });
    for (const n of followUp.filter((x) => x.priority === 'action')) {
      expectThresholdItem(n, { type: 'sla_overdue_follow_up', key: n.recipientUserId === ACC.qaLead.id ? 'qaLead' : 'qaLead2', priority: 'action', evaluationId: id, attempt });
    }
    expect(recipientKeys(slaItems(h, id))).toEqual(['director', 'qaLead', 'qaLead2']);
  }, 180_000);

  // @spec NOTIF-SLA-005, NOTIF-SLA-008, NOTIF-SLA-020, NOTIF-SLA-022, NOTIF-RULE-010
  it('a qa_lead_verification attempt named to qaLead2: no routine Due Soon, Overdue to qaLead2 only, follow-up to qaLead2 and the Program Director naming qaLead2', async () => {
    await start();
    const submitted = await createSubmitted(h, fixture());
    await assignToOps(h, submitted.id);
    const id = (await submitCoaching(h, submitted.id)).id;
    const pooled = openAttempt(h, id);
    expect(pooled).toMatchObject({ stageType: 'qa_lead_verification', effectiveSeveritySnapshot: 'meets_standard', ...NINE_HOUR });

    moveTo(h, plusMs(START_OF_DAY, 10 * MINUTE_MS));
    await reassign(h, 'admin', id, userOwner('qaLead2'));
    const attempt = openAttempt(h, id);
    const entry = currentEntry(attempt);
    expect(entry).toMatchObject({ ownerKind: 'user', ownerUserId: ACC.qaLead2.id, alreadyDueSoonAtAssignment: false, alreadyOverdueAtAssignment: false });

    await scanAt(h, plusMs(NINE_HOUR.dueSoonAtIso, 30 * MINUTE_MS));
    expect(items(h, { entityId: id, type: 'sla_due_soon' })).toEqual([]);
    expect(ledgerRows(h, { entityId: id, type: 'sla_due_soon' })).toEqual([]);

    await scanAt(h, OVERDUE_ISO);
    const overdue = items(h, { entityId: id, type: 'sla_overdue' });
    expect(priorities(overdue)).toEqual({ qaLead2: 'action' });
    expectThresholdItem(overdue[0], { type: 'sla_overdue', key: 'qaLead2', priority: 'action', evaluationId: id, attempt });

    await scanAt(h, NINE_HOUR.followUpAtIso);
    const followUp = items(h, { entityId: id, type: 'sla_overdue_follow_up' });
    expect(priorities(followUp)).toEqual({ qaLead2: 'action', director: 'escalation' });
    const escalation = only(followUp.filter((n) => n.priority === 'escalation'));
    expectThresholdItem(escalation, { type: 'sla_overdue_follow_up', key: 'director', priority: 'escalation', evaluationId: id, attempt });
    expectEscalationOwner(escalation, entry, { ownerUserId: ACC.qaLead2.id, ownerRole: 'qa_lead', ownerNameSnapshot: ACC.qaLead2.name });
    expect(items(h, { entityId: id, recipientKey: 'qaLead' }).filter((n) => THRESHOLD_TYPES.includes(n.type))).toEqual([]);
  }, 180_000);

  // @spec NOTIF-SLA-005, NOTIF-SLA-008, NOTIF-SLA-020
  it('a High review gets Overdue to the pool only, whatever its severity, and follow-up adds only the Program Director naming the pool', async () => {
    await start();
    const id = (await createSubmitted(h, fixture(), { severity: 'high' })).id;
    const attempt = openAttempt(h, id);
    expect(attempt).toMatchObject({ stageType: 'qa_lead_review', effectiveSeveritySnapshot: 'high', ...NINE_HOUR });

    await scanAt(h, OVERDUE_ISO);
    const overdue = items(h, { entityId: id, type: 'sla_overdue' });
    expect(priorities(overdue)).toEqual({ qaLead: 'action', qaLead2: 'action' });
    for (const n of overdue) {
      expectThresholdItem(n, { type: 'sla_overdue', key: n.recipientUserId === ACC.qaLead.id ? 'qaLead' : 'qaLead2', priority: 'action', evaluationId: id, attempt });
    }

    await scanAt(h, NINE_HOUR.followUpAtIso);
    const followUp = items(h, { entityId: id, type: 'sla_overdue_follow_up' });
    expect(priorities(followUp)).toEqual({ qaLead: 'action', qaLead2: 'action', director: 'escalation' });
    const escalation = only(followUp.filter((n) => n.priority === 'escalation'));
    expectThresholdItem(escalation, { type: 'sla_overdue_follow_up', key: 'director', priority: 'escalation', evaluationId: id, attempt });
    expect(escalation.params).toMatchObject({ ownerUserId: null, ownerRole: 'qa_lead', ownerNameSnapshot: null });
    expect(recipientKeys(slaItems(h, id).filter((n) => n.type !== 'sla_due_soon'))).toEqual(['director', 'qaLead', 'qaLead2']);
  }, 180_000);

  // @spec NOTIF-SLA-003, NOTIF-RULE-011, NOTIF-DEDUP-014, NOTIF-SLA-011
  it('a High review alerts both pool members at Due Soon, and the review of the next round (a new chain) alerts them again', async () => {
    await start();
    const record = await createSubmitted(h, fixture(), { severity: 'high' });
    const id = record.id;
    const first = openAttempt(h, id);
    expect(first).toMatchObject({ stageType: 'qa_lead_review', effectiveSeveritySnapshot: 'high', ...NINE_HOUR });

    await scanAt(h, NINE_HOUR.dueSoonAtIso);
    const firstRound = items(h, { entityId: id, type: 'sla_due_soon' });
    expect(priorities(firstRound)).toEqual({ qaLead: 'action', qaLead2: 'action' });
    for (const n of firstRound) {
      expectThresholdItem(n, { type: 'sla_due_soon', key: n.recipientUserId === ACC.qaLead.id ? 'qaLead' : 'qaLead2', priority: 'action', evaluationId: id, attempt: first });
    }

    moveTo(h, plusMs(NINE_HOUR.dueSoonAtIso, 10 * MINUTE_MS));
    await returnForRework(h, id);
    moveTo(h, plusMs(NINE_HOUR.dueSoonAtIso, 20 * MINUTE_MS));
    await act(h, 'qas', id, 'submit', {});
    const second = openAttempt(h, id);
    expect(second).toMatchObject({
      stageType: 'qa_lead_review',
      effectiveSeveritySnapshot: 'high',
      startedAtIso: '2026-10-06T18:50:00.000Z',
      dueSoonAtIso: '2026-10-07T14:20:00.000Z',
      chainRootAttemptId: second.id,
    });
    expect(second.chainRootAttemptId).not.toBe(first.chainRootAttemptId);

    await scanAt(h, second.dueSoonAtIso);
    for (const key of ['qaLead', 'qaLead2']) {
      const mine = items(h, { entityId: id, type: 'sla_due_soon', recipientKey: key });
      expect(mine.map((n) => n.workKey)).toEqual([`attempt:${first.chainRootAttemptId}`, `attempt:${second.chainRootAttemptId}`]);
      expectThresholdItem(mine[1], { type: 'sla_due_soon', key, priority: 'action', evaluationId: id, attempt: second });
    }
    expect(ledgerRows(h, { entityId: id, type: 'sla_due_soon' })).toHaveLength(4);
  }, 180_000);
});

describe('precedence', () => {
  // @spec NOTIF-SLA-013, NOTIF-SLA-006
  it('a coach who also holds ops_lead gets one Overdue item, the owner action, while the other Ops Leads are escalated', async () => {
    await start();
    const submitted = await createSubmitted(h, fixture());
    const id = (await assignToOps(h, submitted.id, { opsKey: 'ops2' })).id;
    expect(currentEntry(openAttempt(h, id))).toMatchObject({ ownerKind: 'user', ownerUserId: ACC.ops2.id });

    h = await reloadWithUser(h, 'ops2', { role: 'ops_lead' }, plusMs(START_OF_DAY, 30 * MINUTE_MS));
    expect(h.repo.get('users', ACC.ops2.id)).toMatchObject({ role: 'ops_lead', programCodes: ['HAVEN'], status: 'active' });

    await scanAt(h, OVERDUE_ISO);
    const attempt = openAttempt(h, id);
    const overdue = items(h, { entityId: id, type: 'sla_overdue' });
    expect(priorities(overdue)).toEqual({ ops2: 'action', opsLead: 'escalation', multi: 'escalation' });
    const own = only(items(h, { entityId: id, type: 'sla_overdue', recipientKey: 'ops2' }));
    expectThresholdItem(own, { type: 'sla_overdue', key: 'ops2', priority: 'action', evaluationId: id, attempt });
    for (const n of overdue.filter((x) => x.priority === 'escalation')) {
      expect(n.params).toMatchObject({ ownerUserId: ACC.ops2.id, ownerRole: 'ops_personnel', ownerNameSnapshot: ACC.ops2.name });
    }
  }, 180_000);
});

describe('recipients resolved on every scan', () => {
  // @spec NOTIF-SLA-001, NOTIF-SLA-002, NOTIF-DEDUP-012
  it('a QA Lead created through POST /api/users after Overdue is escalated once on the next scan and not again on a second scan', async () => {
    await start();
    const id = (await createDraft(h, fixture())).id;
    const attempt = openAttempt(h, id);
    expect(attempt).toMatchObject({ stageType: 'qas_submission', ...NINE_HOUR });

    await scanAt(h, OVERDUE_ISO);
    expect(priorities(items(h, { entityId: id, type: 'sla_overdue' }))).toEqual({ qas: 'action', qaLead: 'escalation', qaLead2: 'escalation' });

    moveTo(h, plusMs(OVERDUE_ISO, 10 * MINUTE_MS));
    const lead = await createUser(h, { name: 'Test Late QA Lead', email: 'late.qa.lead.a6@test.local', role: 'qa_lead', programCodes: ['HAVEN'] });
    expect(lead).toMatchObject({ role: 'qa_lead', programCodes: ['HAVEN'], status: 'active' });

    await scanAt(h, plusMs(OVERDUE_ISO, 20 * MINUTE_MS));
    const told = items(h, { entityId: id, type: 'sla_overdue' }).filter((n) => n.recipientUserId === lead.id);
    expect(told).toHaveLength(1);
    expectThresholdItem(told[0], { type: 'sla_overdue', key: lead.id, priority: 'escalation', evaluationId: id, attempt });
    expect(told[0].params).toMatchObject({ ownerUserId: ACC.qas.id, ownerRole: 'qas', ownerNameSnapshot: ACC.qas.name });
    for (const key of ['qas', 'qaLead', 'qaLead2']) expect(items(h, { entityId: id, type: 'sla_overdue', recipientKey: key })).toHaveLength(1);

    await scanAt(h, plusMs(OVERDUE_ISO, 30 * MINUTE_MS));
    expect(items(h, { entityId: id, type: 'sla_overdue' }).filter((n) => n.recipientUserId === lead.id)).toHaveLength(1);
    expect(ledgerRows(h, { entityId: id, type: 'sla_overdue' })).toHaveLength(4);
    expect(ledgerRows(h, { entityId: id, type: 'sla_overdue', outcome: 'delivered' })).toHaveLength(4);
  }, 180_000);
});

describe('restore continuation', () => {
  // @spec NOTIF-DEDUP-013, NOTIF-DEDUP-012, NOTIF-SLA-011
  it('a deleted and restored draft (a new attempt in the same chain) is not alerted again for Due Soon, and its later Overdue is keyed on the chain root', async () => {
    await start();
    const id = (await createDraft(h, fixture())).id;
    const first = openAttempt(h, id);
    expect(first).toMatchObject({ stageType: 'qas_submission', ...NINE_HOUR });

    await scanAt(h, NINE_HOUR.dueSoonAtIso);
    expect(items(h, { entityId: id, type: 'sla_due_soon', recipientKey: 'qas' })).toHaveLength(1);

    moveTo(h, plusMs(NINE_HOUR.dueSoonAtIso, 10 * MINUTE_MS));
    await act(h, 'qas', id, 'deleteDraft', {});
    moveTo(h, plusMs(NINE_HOUR.dueSoonAtIso, 15 * MINUTE_MS));
    await act(h, 'qas', id, 'restoreDraft', {});
    const continuation = openAttempt(h, id);
    expect(continuation.id).not.toBe(first.id);
    expect(continuation).toMatchObject({
      stageType: 'qas_submission',
      startBasis: 'restore_continuation',
      continuesAttemptId: first.id,
      chainRootAttemptId: first.id,
      dueSoonAtIso: NINE_HOUR.dueSoonAtIso,
      deadlineIso: NINE_HOUR.deadlineIso,
    });

    await scanAt(h, plusMs(NINE_HOUR.dueSoonAtIso, 20 * MINUTE_MS));
    const dueSoon = items(h, { entityId: id, type: 'sla_due_soon' });
    expect(dueSoon).toHaveLength(1);
    expect(dueSoon[0]).toMatchObject({ recipientUserId: ACC.qas.id, deduplicationKey: `sla_due_soon|${id}|${first.id}|${ACC.qas.id}` });
    expect(ledgerRows(h, { entityId: id, type: 'sla_due_soon' })).toHaveLength(1);

    await scanAt(h, OVERDUE_ISO);
    const overdue = only(items(h, { entityId: id, type: 'sla_overdue', recipientKey: 'qas' }));
    expectThresholdItem(overdue, { type: 'sla_overdue', key: 'qas', priority: 'action', evaluationId: id, attempt: continuation });
    expect(overdue.workKey).toBe(`attempt:${first.id}`);
  }, 180_000);
});

describe('required threshold types', () => {
  // @spec NOTIF-SLA-010, NOTIF-SLA-001, NOTIF-SLA-004, NOTIF-DEDUP-007
  it('a Due Soon whose only candidate, the owner, is inactive writes one no_recipient row across scans, while its Overdue still escalates to the QA Leads', async () => {
    await start();
    const id = (await createDraft(h, fixture(), { authorKey: 'qas2' })).id;
    const attempt = openAttempt(h, id);
    expect(attempt).toMatchObject({ stageType: 'qas_submission', ...NINE_HOUR });
    expect(currentEntry(attempt)).toMatchObject({ ownerUserId: ACC.qas2.id });

    h = await reloadWithUser(h, 'qas2', { status: 'inactive' }, plusMs(START_OF_DAY, 30 * MINUTE_MS));

    await scanAt(h, NINE_HOUR.dueSoonAtIso);
    expect(items(h, { entityId: id, type: 'sla_due_soon' })).toEqual([]);
    const rows = ledgerRows(h, { entityId: id, type: 'sla_due_soon' });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      deduplicationKey: `sla_due_soon|${id}|${attempt.chainRootAttemptId}|#no_recipient`,
      outcome: 'no_recipient',
      type: 'sla_due_soon',
      category: 'sla',
      recipientUserId: null,
      notificationId: null,
      entityType: 'evaluation',
      entityId: id,
      programCode: 'HAVEN',
      occurrenceRef: attempt.chainRootAttemptId,
      attemptId: attempt.id,
      actorUserId: null,
      causedByUserId: null,
      sourceRequestId: null,
      sourceJobName: 'sla.scan',
    });
    expect(typeof rows[0].reason).toBe('string');
    expect(rows[0].reason.trim().length).toBeGreaterThan(0);

    await scanAt(h, plusMs(NINE_HOUR.dueSoonAtIso, 15 * MINUTE_MS));
    expect(ledgerRows(h, { entityId: id, type: 'sla_due_soon' })).toHaveLength(1);

    await scanAt(h, OVERDUE_ISO);
    expect(priorities(items(h, { entityId: id, type: 'sla_overdue' }))).toEqual({ qaLead: 'escalation', qaLead2: 'escalation' });
    expect(ledgerRows(h, { entityId: id, type: 'sla_overdue', outcome: 'no_recipient' })).toEqual([]);
  }, 180_000);
});

describe('evaluations failing the SLA invariants', () => {
  // @spec NOTIF-SLA-018
  it('an evaluation whose stored attempt fails checkSlaInvariants gets no notification or ledger row while a valid one beside it is alerted', async () => {
    await start();
    const good = (await createDraft(h, fixture())).id;
    const bad = (await createDraft(h, fixture())).id;
    expect(openAttempt(h, good)).toMatchObject(NINE_HOUR);
    expect(openAttempt(h, bad)).toMatchObject(NINE_HOUR);

    // Store edit: Due Soon one minute after the deadline breaks INV-8 (startedAtIso <= dueSoonAtIso <= deadlineIso).
    h = await reloadNotifServer(h, {
      clockIso: OVERDUE_ISO,
      edit: (document) => {
        const record = document.evaluations.find((e) => e.id === bad);
        const open = record.slaAttempts.find((a) => a.closedAtIso === null);
        open.dueSoonAtIso = plusMs(open.deadlineIso, MINUTE_MS);
      },
    });
    expect(stored(h, bad).slaAttempts[0].dueSoonAtIso).toBe(plusMs(NINE_HOUR.deadlineIso, MINUTE_MS));

    await runScan(h);
    const goodAttempt = openAttempt(h, good);
    const overdue = items(h, { entityId: good, type: 'sla_overdue' });
    expect(priorities(overdue)).toEqual({ qas: 'action', qaLead: 'escalation', qaLead2: 'escalation' });
    expectThresholdItem(only(overdue.filter((n) => n.priority === 'action')), { type: 'sla_overdue', key: 'qas', priority: 'action', evaluationId: good, attempt: goodAttempt });

    expect(h.notifications({ entityId: bad })).toEqual([]);
    expect(ledgerRows(h, { entityId: bad })).toEqual([]);
    expect(episodesOf(h, bad)).toEqual([]);
    expect(scanViolationsOf(h, bad).map((v) => v.code)).toContain(SLA_INVARIANT_CODES[7]);
  }, 180_000);
});

describe('jobs', () => {
  // @spec NOTIF-SLA-019
  it('registers no notifications job other than notifications.reconcile-work (no overdue-escalation job, no outbox drain)', async () => {
    await start();
    const names = h.runner.statuses().map((s) => s.name);
    expect(names).toContain('sla.scan');
    expect(names.filter((name) => name.startsWith('notifications.'))).toEqual(['notifications.reconcile-work']);
  }, 180_000);
});
