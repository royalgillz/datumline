// @vitest-environment node
//
// Server tests for the provenance of a full seed (sub-slice 2h, area A4: plan
// replay through the action entry, actors, provenance, jobs). One full
// `npm run seed` run with the defaults (seed 20261008, anchor
// 2026-10-08T16:00:00Z) writes a store and a credential file into a temporary
// directory; every test reads that store as data through the pure readers in
// tests/helpers/server/seed-history-queries.js. The store is the default full
// seed fullSeed() in tests/helpers/server/seed-runner.js generates once per
// source hash (the production components, IAM built for a test environment).
//
// Expected behavior comes from:
//   - docs/intent/data-platform/data-platform-design.md, Seed generator: each
//     plan step calls the service-layer action entry as the plan's acting
//     test user with `source: "seed"`, the Actor rebuilt through `buildActor`
//     with `sessionId: null` and `provider: "seed"`, and the request ID
//     `seed-<planVersion>-<stepNumber>` (DATA-SEED-018, DATA-SEED-056); the
//     entry runs due governance activations before attempt-changing EVAL
//     actions (Check order, Pre-action activations: job actor
//     `{ system: true, jobName: "sla.activations" }`, source `seed`, the
//     triggering step's request ID; DATA-CHECK-015, DATA-CHECK-017,
//     SLA-STAGE-021); `sla.activations`, `sla.scan`, `recurrence.reconcile`
//     and `notifications.reconcile-work` run at every simulated 15-minute
//     boundary with `source: "seed"` and `ctx.now` from the simulated clock
//     (DATA-SEED-019, DATA-SEED-054); attempts, outcomes, cases,
//     notifications and audit events come only from rules (DATA-SEED-020);
//     the plan performs no sign-ins (DATA-SEED-058, IAM-SEED-003);
//   - Audit Event Store: a step's own events carry the acting user
//     (DATA-AUDIT-023); a `systemEffect` event carries a null actor and
//     `System` and keeps the transaction's source (RECUR-AUDIT-007 for
//     recurrence case changes); `markRead` is audit-exempt (NOTIF-SEED-002);
//   - evaluation-workflow-design.md: each evaluation starts with
//     `evaluation.created`, and the lifecycle event's `details` record the
//     attempt an action opened (`openedAttemptId`); seed steps act through
//     the session-less Actor (EVAL-SEED-002, EVAL-SEED-003);
//   - notifications-design.md: `sourceRequestId` for action transactions
//     (seed steps included), `sourceJobName` for every job transaction
//     (pre-action activations and seed-run jobs included), exactly one of the
//     two, a `delivered` ledger row per notification with the same
//     `deduplicationKey`, the producer's actor kept, no outbox entry without
//     an outbound channel (NOTIF-SEED-001..003, NOTIF-MODEL-010, 011,
//     NOTIF-ACTOR-009);
//   - recurrence-design.md: every case comes from replayed evaluation actions
//     or `recurrence.reconcile` (RECUR-SEED-004), written as system effects;
//   - sla-design.md: attempts and breaches come from the real actions and
//     jobs (SLA-SEED-003); `openAttemptOf` returns the one open attempt.
//
// Assumptions where no design fixes the detail:
//   - The generator builds its plan as `buildPlan(createPrng(seed),
//     havenConfig)` with the committed scripts/seed/haven-config.json, so plan
//     step N (1-based) is the step behind request ID `seed-<PLAN_VERSION>-N`.
//   - Seed steps pass no `Idempotency-Key` to the action entry, so the seeded
//     store holds no idempotency records (slice-2 decision F2).
//   - A notification a step transaction produces carries the step actor as
//     `actorUserId`, except the system effects of that transaction (RECUR's
//     inline case changes and SLA's missing-owner alert at attempt open),
//     whose requests carry a null actor (data-platform design, Audit Event
//     Store: systemEffect); those are the `recurrence` and `sla` categories.
//
// Test data only. Vitest project 'server' (node environment).

import { readFile } from 'node:fs/promises';

import { beforeAll, describe, expect, it } from 'vitest';

import { PLAN_VERSION, buildPlan } from '../../../scripts/seed/plan.js';
import { createPrng } from '../../../scripts/seed/prng.js';

import {
  SEED_BOUNDARY_JOBS,
  auditByRequestId,
  auditGroupsByRequestId,
  evaluationsByStatus,
  eventsFor,
  eventsOf,
  isQuarterHourBoundary,
  isUtcIso,
  isoFieldsOf,
  ledgerByKey,
  notificationsByType,
  openAttemptOf,
  seedRequestId,
  stepNumberOf,
  userByEmail,
  userById,
  usersWithRole,
} from '../../helpers/server/seed-history-queries.js';
import { ANCHOR_ISO, HAVEN_CONFIG_PATH, SEED_ACCOUNTS, SEED_DEFAULT, SEED_HOOK_TIMEOUT_MS, WINDOW_START_ISO, fullSeed } from '../../helpers/server/seed-runner.js';

const WINDOW_START_MS = Date.parse(WINDOW_START_ISO);
const ANCHOR_MS = Date.parse(ANCHOR_ISO);
const TEST_EMAILS = new Set(SEED_ACCOUNTS.map((account) => account.email));

let doc;
let credentials;
let steps;

beforeAll(async () => {
  const full = await fullSeed();
  doc = full.document;
  credentials = full.credentials;
  steps = buildPlan(createPrng(SEED_DEFAULT), JSON.parse(await readFile(HAVEN_CONFIG_PATH, 'utf8')));
}, SEED_HOOK_TIMEOUT_MS);

/** The plan step behind a seed step request ID, or null. */
function stepOf(requestId) {
  const n = stepNumberOf(requestId, PLAN_VERSION);
  return n === null ? null : (steps[n - 1] ?? null);
}

/**
 * The seeded test accounts holding a role. The missing-owner story's further
 * Operational Personnel user (G243) holds a role too, but never acts in a step.
 */
function testAccountsWithRole(role) {
  return usersWithRole(doc, role).filter((user) => TEST_EMAILS.has(String(user.email).toLowerCase()));
}

/** The one seeded test account holding the role a plan step acts as. */
function stepActorOf(requestId) {
  const step = stepOf(requestId);
  if (!step) return null;
  const holders = testAccountsWithRole(step.actorRole);
  return holders.length === 1 ? holders[0] : null;
}

/** A step's own events: its request ID, no job name. */
function stepEvents() {
  return doc.auditEvents.filter((event) => stepNumberOf(event.requestId, PLAN_VERSION) !== null && event.jobName === null);
}

describe('audit source and request IDs', () => {
  // @spec DATA-SEED-018, DATA-SEED-019, DATA-AUDIT-023
  it('records every audit event with source seed: none is user, job or system', () => {
    expect(doc.auditEvents.length).toBeGreaterThan(0);
    const sources = [...new Set(doc.auditEvents.map((event) => event.source))];
    expect(sources).toEqual(['seed']);
  });

  // @spec DATA-SEED-056
  it('gives every seed step request ID the current plan version and a step number inside the plan', () => {
    const stepIds = [...auditGroupsByRequestId(doc).keys()].filter((id) => /^seed-\d+-\d+$/.test(id));
    expect(stepIds.length).toBeGreaterThan(0);
    const outside = stepIds.filter((id) => {
      const n = stepNumberOf(id, PLAN_VERSION);
      return n === null || n < 1 || n > steps.length;
    });
    expect(outside).toEqual([]);
  });

  // @spec DATA-SEED-018, DATA-SEED-056
  it('passes no Idempotency-Key for a seed step, so the store holds no idempotency records', () => {
    expect(doc.idempotencyRecords).toEqual([]);
  });

  // @spec DATA-SEED-054, DATA-SEED-018
  it('stamps every commit from the simulated clock: each instant is ISO UTC and every audit atIso lies in the 13-week window', () => {
    const malformed = isoFieldsOf(doc).filter((field) => field.value !== null && !isUtcIso(field.value));
    expect(malformed).toEqual([]);
    const outside = doc.auditEvents
      .filter((event) => Date.parse(event.atIso) < WINDOW_START_MS || Date.parse(event.atIso) > ANCHOR_MS)
      .map((event) => ({ id: event.id, atIso: event.atIso }));
    expect(outside).toEqual([]);
  });
});

describe('the acting user of a replayed plan step', () => {
  // @spec DATA-SEED-018, DATA-SEED-056, DATA-AUDIT-023
  it('stamps every step event not marked systemEffect with the step user whose role is the step actorRole, and that user name', () => {
    const actorEvents = stepEvents().filter((event) => event.actorUserId !== null);
    expect(actorEvents.length).toBeGreaterThan(0);
    const mismatches = [];
    for (const event of actorEvents) {
      const step = stepOf(event.requestId);
      const user = userById(doc, event.actorUserId);
      const problems = [];
      if (!step) problems.push('no plan step');
      if (!user) problems.push('actor is not a seeded user');
      if (step && user && user.role !== step.actorRole) problems.push(`user role ${user.role} is not step actorRole ${step.actorRole}`);
      if (user && event.actorRole !== user.role) problems.push(`actorRole ${event.actorRole} is not ${user.role}`);
      if (user && event.actorNameSnapshot !== user.name) problems.push(`actorNameSnapshot ${event.actorNameSnapshot} is not ${user.name}`);
      if (event.source !== 'seed') problems.push(`source ${event.source}`);
      if (problems.length > 0) mismatches.push({ id: event.id, action: event.action, requestId: event.requestId, problems });
    }
    expect(mismatches).toEqual([]);
  });

  // @spec DATA-SEED-018
  it('sets the simulated clock to each step instant: every event under a step request ID is stamped with that step atIso', () => {
    const stepped = doc.auditEvents.filter((event) => stepNumberOf(event.requestId, PLAN_VERSION) !== null);
    expect(stepped.length).toBeGreaterThan(0);
    const mismatches = stepped
      .filter((event) => Date.parse(event.atIso) !== Date.parse(stepOf(event.requestId)?.atIso))
      .map((event) => ({ id: event.id, requestId: event.requestId, atIso: event.atIso, stepAtIso: stepOf(event.requestId)?.atIso ?? null }));
    expect(mismatches).toEqual([]);
  });

  // markRead and markAllRead are audit-exempt (NOTIF-SEED-002); every other step writes its own event.
  // @spec DATA-AUDIT-023, DATA-SEED-056
  it('gives every plan step that writes audit at least one own event naming the step user, role, name and source seed', () => {
    const failing = [];
    steps.forEach((step, index) => {
      if (step.collection === 'notifications' && (step.name === 'markRead' || step.name === 'markAllRead')) return;
      const requestId = seedRequestId(PLAN_VERSION, index + 1);
      const user = stepActorOf(requestId);
      const own = auditByRequestId(doc, requestId).filter((event) => event.jobName === null);
      const named = own.some(
        (event) => user !== null && event.actorUserId === user.id && event.actorRole === step.actorRole && event.actorNameSnapshot === user.name && event.source === 'seed',
      );
      if (!named) failing.push({ requestId, action: `${step.collection}.${step.name}` });
    });
    expect(steps.length).toBeGreaterThan(600);
    expect(failing).toEqual([]);
  });

  // @spec DATA-SEED-056
  it('acts as one user per step: every actor event of one request ID names the same user', () => {
    const byStep = new Map();
    for (const event of stepEvents().filter((e) => e.actorUserId !== null)) {
      if (!byStep.has(event.requestId)) byStep.set(event.requestId, new Set());
      byStep.get(event.requestId).add(event.actorUserId);
    }
    const shared = [...byStep.entries()].filter(([, users]) => users.size !== 1).map(([requestId, users]) => ({ requestId, users: [...users] }));
    expect(shared).toEqual([]);
  });

  // @spec DATA-SEED-056
  it('acts through the six seeded test users, one per role, each found by email', () => {
    const roles = [...new Set(steps.map((step) => step.actorRole))];
    for (const role of roles) {
      const holders = testAccountsWithRole(role);
      expect(holders).toHaveLength(1);
      expect(userByEmail(doc, holders[0].email)?.id).toBe(holders[0].id);
    }
  });

  // @spec EVAL-SEED-003, DATA-AUDIT-023
  it('runs evaluation actions as the step user: each evaluation lifecycle event of a step names the step actor and role', () => {
    const lifecycle = stepEvents().filter((event) => event.entityType === 'evaluation' && event.actorUserId !== null);
    expect(lifecycle.length).toBeGreaterThan(0);
    const wrong = lifecycle
      .filter((event) => {
        const actor = stepActorOf(event.requestId);
        return actor === null || event.actorUserId !== actor.id || event.actorRole !== actor.role;
      })
      .map((event) => ({ id: event.id, action: event.action, requestId: event.requestId, actorUserId: event.actorUserId }));
    expect(wrong).toEqual([]);

    // Every evaluation step has an own evaluation event naming the step user, so none lost its actor.
    const unnamed = steps
      .map((step, index) => ({ step, requestId: seedRequestId(PLAN_VERSION, index + 1) }))
      .filter(({ step }) => step.collection === 'evaluations')
      .filter(({ requestId }) => {
        const user = stepActorOf(requestId);
        return !auditByRequestId(doc, requestId).some((event) => event.jobName === null && event.entityType === 'evaluation' && event.actorUserId === user?.id);
      })
      .map(({ step, requestId }) => `${requestId} ${step.name}`);
    expect(unnamed).toEqual([]);
  });

  // @spec RECUR-AUDIT-007, DATA-AUDIT-023
  it('records recurrence case changes made inside a step as system effects: null actor, System, source seed and the step request ID', () => {
    // Inline reconciliation runs inside evaluation steps; a recurrenceCases step (logAction,
    // route, resolve) is a person's case action and carries that person (recurrence design,
    // Human Actions and API), so only the automatic changes are system effects.
    const inline = eventsOf(doc, 'recurrence_case.').filter(
      (event) => stepNumberOf(event.requestId, PLAN_VERSION) !== null && event.jobName === null && stepOf(event.requestId)?.collection !== 'recurrenceCases',
    );
    expect(inline.length).toBeGreaterThan(0);
    for (const event of inline) {
      expect({ id: event.id, actorUserId: event.actorUserId, actorRole: event.actorRole, actorNameSnapshot: event.actorNameSnapshot, source: event.source }).toEqual({
        id: event.id,
        actorUserId: null,
        actorRole: null,
        actorNameSnapshot: 'System',
        source: 'seed',
      });
      expect(auditByRequestId(doc, event.requestId).some((other) => other.actorUserId !== null)).toBe(true);
    }
  });

  // @spec RECUR-AUDIT-007
  it('records recurrence case changes made by a job under recurrence.reconcile with source seed and the System actor', () => {
    const fromJobs = eventsOf(doc, 'recurrence_case.').filter((event) => event.jobName !== null);
    const wrong = fromJobs.filter(
      (event) =>
        event.jobName !== 'recurrence.reconcile' || event.source !== 'seed' || event.actorUserId !== null || event.actorNameSnapshot !== 'System',
    );
    expect(wrong.map((event) => ({ id: event.id, jobName: event.jobName, source: event.source }))).toEqual([]);
  });
});

describe('jobs at the simulated 15-minute boundaries', () => {
  // @spec DATA-SEED-019, DATA-SEED-054
  it('runs only the four boundary jobs, each committing at a 15-minute boundary under the System actor with source seed', () => {
    const jobEvents = doc.auditEvents.filter((event) => event.jobName !== null && event.requestId === null);
    expect(jobEvents.length).toBeGreaterThan(0);
    const wrong = jobEvents
      .filter(
        (event) =>
          !SEED_BOUNDARY_JOBS.includes(event.jobName) ||
          !isQuarterHourBoundary(event.atIso) ||
          event.source !== 'seed' ||
          event.actorUserId !== null ||
          event.actorRole !== null ||
          event.actorNameSnapshot !== 'System',
      )
      .map((event) => ({ id: event.id, jobName: event.jobName, atIso: event.atIso, source: event.source }));
    expect(wrong).toEqual([]);
  });

  // @spec DATA-SEED-019, SLA-SEED-003
  it('lets sla.scan produce threshold notifications on the simulated clock', () => {
    const fromScan = notificationsByType(doc).filter((notification) => notification.sourceJobName === 'sla.scan');
    expect(fromScan.length).toBeGreaterThan(0);
    expect(fromScan.every((notification) => notification.category === 'sla')).toBe(true);
  });
});

describe('pre-action governance activations at the action entry', () => {
  /** Events of an sla.activations run a step triggered, grouped by the step request ID. */
  function preActionGroups() {
    const groups = new Map();
    for (const event of doc.auditEvents) {
      if (event.jobName !== 'sla.activations' || stepNumberOf(event.requestId, PLAN_VERSION) === null) continue;
      if (!groups.has(event.requestId)) groups.set(event.requestId, []);
      groups.get(event.requestId).push(event);
    }
    return groups;
  }

  // @spec DATA-CHECK-017, SLA-STAGE-021, DATA-SEED-018
  it('runs them under the sla.activations job actor with source seed and the triggering step request ID', () => {
    const groups = preActionGroups();
    expect(groups.size).toBeGreaterThan(0);
    for (const [requestId, events] of groups) {
      for (const event of events) {
        expect({ requestId: event.requestId, jobName: event.jobName, source: event.source, actorUserId: event.actorUserId, actorNameSnapshot: event.actorNameSnapshot }).toEqual({
          requestId,
          jobName: 'sla.activations',
          source: 'seed',
          actorUserId: null,
          actorNameSnapshot: 'System',
        });
      }
    }
    const activated = [...groups.values()].flat().filter((event) => event.action === 'sla_configuration_request.activated');
    expect(activated.length).toBeGreaterThan(0);
  });

  // @spec DATA-CHECK-015, SLA-STAGE-021, DATA-SEED-018
  it('commits them ahead of the triggering evaluation action, whose own event follows under the same request ID', () => {
    const groups = preActionGroups();
    expect(groups.size).toBeGreaterThan(0);
    const order = new Map(doc.auditEvents.map((event, index) => [event.id, index]));
    for (const [requestId, events] of groups) {
      const own = auditByRequestId(doc, requestId).filter((event) => event.jobName === null);
      expect(own.length).toBeGreaterThan(0);
      const lastActivation = Math.max(...events.map((event) => order.get(event.id)));
      const firstOwn = Math.min(...own.map((event) => order.get(event.id)));
      expect(lastActivation).toBeLessThan(firstOwn);
      expect(own[0].entityType).toBe('evaluation');
      expect(stepOf(requestId)?.collection).toBe('evaluations');
    }
  });
});

describe('sign-ins', () => {
  // @spec DATA-SEED-058, IAM-SEED-003
  it('performs none: no user.signed_in audit event and no signIns entry in the credential file', () => {
    expect(eventsOf(doc, 'user.signed_in')).toEqual([]);
    expect(credentials.signIns).toEqual([]);
  });
});

describe('seeded notifications', () => {
  // @spec NOTIF-MODEL-010, NOTIF-MODEL-011, NOTIF-SEED-001
  it('sets exactly one source on every notification: a seed step request ID or a boundary job name', () => {
    const notifications = notificationsByType(doc);
    expect(notifications.length).toBeGreaterThan(0);
    const wrong = notifications
      .filter((notification) => {
        const hasRequest = notification.sourceRequestId !== null && notification.sourceRequestId !== undefined;
        const hasJob = notification.sourceJobName !== null && notification.sourceJobName !== undefined;
        if (hasRequest === hasJob) return true;
        if (hasRequest) return stepNumberOf(notification.sourceRequestId, PLAN_VERSION) === null;
        return !SEED_BOUNDARY_JOBS.includes(notification.sourceJobName);
      })
      .map((notification) => ({ id: notification.id, sourceRequestId: notification.sourceRequestId, sourceJobName: notification.sourceJobName }));
    expect(wrong).toEqual([]);
    expect(notifications.some((notification) => notification.sourceRequestId !== null)).toBe(true);
    expect(notifications.some((notification) => notification.sourceJobName !== null)).toBe(true);
  });

  // @spec NOTIF-MODEL-010
  it('links each step-produced notification to the audit events of the same step request ID', () => {
    const fromSteps = notificationsByType(doc).filter((notification) => notification.sourceRequestId !== null);
    const unlinked = fromSteps.filter((notification) => auditByRequestId(doc, notification.sourceRequestId).length === 0).map((n) => n.id);
    expect(unlinked).toEqual([]);
  });

  // @spec NOTIF-SEED-001, NOTIF-MODEL-010, NOTIF-MODEL-011
  it('writes one delivered ledger row per notification with the same deduplication key, recipient and source', () => {
    const ledger = ledgerByKey(doc);
    const wrong = [];
    for (const notification of notificationsByType(doc)) {
      const rows = ledger.get(notification.deduplicationKey) ?? [];
      if (rows.length !== 1) {
        wrong.push({ id: notification.id, rows: rows.length });
        continue;
      }
      const [row] = rows;
      const actual = {
        outcome: row.outcome,
        notificationId: row.notificationId,
        recipientUserId: row.recipientUserId,
        sourceRequestId: row.sourceRequestId,
        sourceJobName: row.sourceJobName,
      };
      const expected = {
        outcome: 'delivered',
        notificationId: notification.id,
        recipientUserId: notification.recipientUserId,
        sourceRequestId: notification.sourceRequestId,
        sourceJobName: notification.sourceJobName,
      };
      if (JSON.stringify(actual) !== JSON.stringify(expected)) wrong.push({ id: notification.id, actual, expected });
    }
    expect(wrong).toEqual([]);
  });

  // @spec NOTIF-ACTOR-009
  it('carries the step actor as actorUserId on a step-produced notification, a null actor only for its system effects', () => {
    const fromSteps = notificationsByType(doc).filter((notification) => notification.sourceRequestId !== null);
    expect(fromSteps.length).toBeGreaterThan(0);
    const wrong = fromSteps
      .filter((notification) => {
        const actor = stepActorOf(notification.sourceRequestId);
        if (actor === null) return true;
        if (notification.actorUserId === actor.id) return false;
        return !(notification.actorUserId === null && ['recurrence', 'sla'].includes(notification.category));
      })
      .map((notification) => ({ id: notification.id, type: notification.type, actorUserId: notification.actorUserId, sourceRequestId: notification.sourceRequestId }));
    expect(wrong).toEqual([]);
    const workflow = fromSteps.filter((notification) => notification.category === 'workflow');
    expect(workflow.length).toBeGreaterThan(0);
    expect(workflow.every((notification) => notification.actorUserId === stepActorOf(notification.sourceRequestId)?.id)).toBe(true);
  });

  // @spec NOTIF-SEED-003
  it('creates no outbox entry, since no outbound channel is enabled', () => {
    expect(doc.outbox).toEqual([]);
  });

  // @spec NOTIF-SEED-002
  it('marks a subset read through markRead, which writes no audit event, stamped by the recipient', () => {
    const read = notificationsByType(doc).filter((notification) => notification.readAtIso !== null);
    expect(read.length).toBeGreaterThan(0);
    expect(read.length).toBeLessThan(notificationsByType(doc).length);
    expect(read.every((notification) => isUtcIso(notification.readAtIso))).toBe(true);
    expect(doc.auditEvents.filter((event) => event.entityType === 'notification' || String(event.action).startsWith('notification.'))).toEqual([]);
    const lastChangeWasRead = read.filter((notification) => notification.updatedAtIso === notification.readAtIso);
    expect(lastChangeWasRead.length).toBeGreaterThan(0);
    expect(lastChangeWasRead.every((notification) => notification.updatedByUserId === notification.recipientUserId)).toBe(true);
  });
});

describe('recurrence cases', () => {
  // @spec RECUR-SEED-004, DATA-SEED-020
  it('opens every case through a rule: one recurrence_case.opened event per case, inline in a step or from recurrence.reconcile', () => {
    const cases = doc.recurrenceCases;
    expect(cases.length).toBeGreaterThan(0);
    const wrong = [];
    for (const recurrenceCase of cases) {
      const opened = eventsFor(doc, 'recurrence_case', recurrenceCase.id).filter((event) => event.action === 'recurrence_case.opened');
      const origin = opened[0];
      const fromStep = origin && origin.jobName === null && stepNumberOf(origin.requestId, PLAN_VERSION) !== null;
      const fromJob = origin && origin.jobName === 'recurrence.reconcile';
      if (opened.length !== 1 || !(fromStep || fromJob) || origin.actorUserId !== null || recurrenceCase.createdByUserId !== null) {
        wrong.push({ id: recurrenceCase.id, opened: opened.length, createdByUserId: recurrenceCase.createdByUserId });
      }
    }
    expect(wrong).toEqual([]);
  });
});

describe('evaluations and SLA attempts', () => {
  // @spec EVAL-SEED-002, DATA-SEED-020
  it('creates every evaluation through a QAS plan step: one evaluation.created event with a seed step request ID', () => {
    const evaluations = evaluationsByStatus(doc);
    expect(evaluations.length).toBeGreaterThan(0);
    const wrong = [];
    for (const evaluation of evaluations) {
      const created = eventsFor(doc, 'evaluation', evaluation.id).filter((event) => event.action === 'evaluation.created');
      const event = created[0];
      if (created.length !== 1 || stepNumberOf(event.requestId, PLAN_VERSION) === null || event.actorRole !== 'qas' || stepOf(event.requestId)?.name !== 'create') {
        wrong.push({ id: evaluation.id, created: created.length, requestId: event?.requestId ?? null });
      }
    }
    expect(wrong).toEqual([]);
  });

  // @spec EVAL-SEED-002, SLA-SEED-003, DATA-SEED-020
  it('opens every SLA attempt in a transaction whose audit event names that evaluation', () => {
    const unexplained = [];
    let attempts = 0;
    for (const evaluation of evaluationsByStatus(doc)) {
      const events = eventsFor(doc, 'evaluation', evaluation.id).filter((event) => stepNumberOf(event.requestId, PLAN_VERSION) !== null);
      for (const attempt of evaluation.slaAttempts ?? []) {
        attempts += 1;
        const named = events.some(
          (event) => event.details?.openedAttemptId === attempt.id || (attempt.startBasis !== 'restore_continuation' && event.atIso === attempt.startedAtIso),
        );
        if (!/^ATT-[0-9A-HJKMNP-TV-Z]{26}$/.test(attempt.id) || !named) unexplained.push({ evaluationId: evaluation.id, attemptId: attempt.id, stageType: attempt.stageType });
      }
    }
    expect(attempts).toBeGreaterThan(0);
    expect(unexplained).toEqual([]);
  });

  // @spec EVAL-SEED-002, SLA-SEED-003
  it('leaves closed evaluations without an open attempt and submitted ones with an open qa_lead_review attempt', () => {
    const closed = evaluationsByStatus(doc, 'closed');
    const submitted = evaluationsByStatus(doc, 'submitted');
    expect(closed.length).toBeGreaterThan(0);
    expect(submitted.length).toBeGreaterThan(0);
    expect(closed.filter((evaluation) => openAttemptOf(evaluation) !== null).map((evaluation) => evaluation.id)).toEqual([]);
    expect(submitted.filter((evaluation) => openAttemptOf(evaluation)?.stageType !== 'qa_lead_review').map((evaluation) => evaluation.id)).toEqual([]);
  });

  // @spec SLA-SEED-003, DATA-SEED-020
  it('records every breach through recordBreach: one evaluation.sla_breached per noncompliant chain, from a step system effect or sla.scan', () => {
    const breaches = eventsOf(doc, 'evaluation.sla_breached');
    expect(breaches.length).toBeGreaterThan(0);
    const wrong = [];
    const chains = new Set();
    for (const event of breaches) {
      const evaluation = evaluationsByStatus(doc).find((candidate) => candidate.id === event.entityId);
      const chainRoot = event.details?.chainRootAttemptId;
      const chainBreached = (evaluation?.slaAttempts ?? []).some(
        (attempt) => attempt.chainRootAttemptId === chainRoot && (attempt.outcome === 'noncompliant' || (attempt.closedAtIso === null && Date.parse(attempt.deadlineIso) < Date.parse(event.atIso))),
      );
      const fromStep = event.jobName === null && stepNumberOf(event.requestId, PLAN_VERSION) !== null;
      const fromScan = event.jobName === 'sla.scan';
      if (!evaluation || !chainBreached || !(fromStep || fromScan) || event.actorUserId !== null || chains.has(chainRoot)) {
        wrong.push({ id: event.id, entityId: event.entityId, chainRoot, jobName: event.jobName });
      }
      chains.add(chainRoot);
    }
    expect(wrong).toEqual([]);
  });

  // @spec SLA-SEED-003, DATA-SEED-020
  it('produces every governance record and owner episode from a replayed action or job', () => {
    const seedRequest = /^seed-\d+-m?\d+$/;
    const governance = [
      ['slaConfigurationRequests', 'sla_configuration_request', 'sla_configuration_request.submitted'],
      ['breachCategoryChangeSets', 'breach_category_change_set', 'breach_category_change_set.created'],
    ];
    const unexplained = [];
    for (const [collection, entityType, firstAction] of governance) {
      expect(doc[collection].length).toBeGreaterThan(0);
      for (const record of doc[collection]) {
        const first = eventsFor(doc, entityType, record.id)[0];
        if (!first || first.action !== firstAction || !seedRequest.test(first.requestId ?? '') || first.source !== 'seed' || first.jobName !== null) {
          unexplained.push({ collection, id: record.id, first: first?.action ?? null });
        }
      }
    }

    // Each history row comes from its source's activation event: a seed step (or master-data step) or a pre-action sla.activations run.
    expect(doc.slaConfigurationHistory.length).toBeGreaterThan(0);
    const activationOf = { slaConfigurationRequests: 'sla_configuration_request.activated', breachCategoryChangeSets: 'breach_category_change_set.activated' };
    for (const row of doc.slaConfigurationHistory) {
      const activation = doc.auditEvents.find((event) => event.entityId === row.sourceId && event.action === activationOf[row.sourceCollection]);
      const fromSeed = activation && seedRequest.test(activation.requestId ?? '') && activation.source === 'seed' && (activation.jobName === null || activation.jobName === 'sla.activations');
      if (!fromSeed || activation.atIso !== row.activatedAtIso) unexplained.push({ collection: 'slaConfigurationHistory', id: row.id, sourceId: row.sourceId });
    }

    // An episode starts in sla.scan at a boundary, or when a step opens an attempt with no eligible owner.
    for (const episode of doc.slaOwnerEpisodes) {
      const fromScan = episode.startedBy === 'scan' && isQuarterHourBoundary(episode.missingOwnerSinceIso);
      const fromOpen =
        episode.startedBy === 'attempt_open' &&
        eventsFor(doc, 'evaluation', episode.evaluationId).some((event) => event.atIso === episode.missingOwnerSinceIso && stepNumberOf(event.requestId, PLAN_VERSION) !== null);
      if (!fromScan && !fromOpen) unexplained.push({ collection: 'slaOwnerEpisodes', id: episode.id });
    }
    expect(unexplained).toEqual([]);
  });
});

describe('the restored draft', () => {
  // The seeded deleted-and-restored draft (story open-draft-restored) lists two attempts numbered 1: the
  // withdrawn attempt of the deletion and the continuation of the restore. SLA gives the continuation its
  // predecessor's number (INV-10), so this is the seed replaying the rule, not a duplicate attempt.
  // @spec SLA-RESTORE-002, SLA-RESTORE-004, SLA-INV-023
  it('keeps the withdrawn attempt and one restore continuation that copies its number, start and deadline', () => {
    const restored = doc.evaluations.filter((evaluation) => (evaluation.slaAttempts ?? []).some((attempt) => attempt.startBasis === 'restore_continuation'));
    expect(restored.length).toBeGreaterThan(0);
    for (const evaluation of restored) {
      const continuations = evaluation.slaAttempts.filter((attempt) => attempt.startBasis === 'restore_continuation');
      for (const continuation of continuations) {
        const withdrawn = evaluation.slaAttempts.find((attempt) => attempt.id === continuation.continuesAttemptId);
        expect(withdrawn, `${evaluation.id}: the attempt a continuation continues`).toBeTruthy();
        expect(withdrawn.closureKind).toBe('withdrawn');
        expect(withdrawn.closureReason).toBe('draft_deleted');
        for (const field of ['stageType', 'attemptNumber', 'startedAtIso', 'deadlineIso', 'chainRootAttemptId']) {
          expect(continuation[field], `${evaluation.id}: ${field}`).toBe(withdrawn[field]);
        }
      }
      // Each attempt number of a stage belongs to one chain, so two rows share a number only as a withdrawn attempt and its continuation.
      const chains = new Map();
      for (const attempt of evaluation.slaAttempts) {
        const key = `${attempt.stageType}#${attempt.attemptNumber}`;
        chains.set(key, new Set([...(chains.get(key) ?? []), attempt.chainRootAttemptId]));
      }
      for (const [key, roots] of chains) expect(roots.size, `${evaluation.id} ${key}: one chain`).toBe(1);
    }
  });
});
