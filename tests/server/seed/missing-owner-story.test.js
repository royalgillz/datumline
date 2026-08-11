// @vitest-environment node
//
// Seed tests for the seeded missing-owner story (sub-slice 10b, area B13;
// G243). One full seed at the defaults (PRNG seed 20261008, anchor
// 2026-10-08T16:00:00Z), replayed through the real generator by
// tests/helpers/server/seed-runner.js fullSeed(), is read as data.
//
// Expected behavior comes from:
//   - docs/intent/sla/sla-design.md, Starting Data and Build Slices (from
//     build slice 10 the Administrator creates a further Operational
//     Personnel user in HAVEN, the QA Lead assigns an evaluation to that user
//     for coaching, the Administrator deactivates the user, `sla.scan` opens
//     the episode at the next boundary and emits `sla_missing_owner`, and the
//     QA Lead's reassignment leads to its end), SLA scan job steps 4 and 5
//     (an episode starts with `missingOwnerSinceIso` the scan time; the next
//     scan ends an episode whose entry is no longer current with
//     `endReason: superseded`), Missing-owner episodes (fields, writers,
//     one open episode per entry), Owner model (`ownershipHistory`,
//     `releasedAtIso`), Divergences (the story user keeps the six test
//     accounts intact);
//   - docs/research/slice10/decisions-10.md G243: the story steps
//     (`users.create`, `assignToOperations`, `users.deactivate` with
//     `confirmedOpenWorkIds`, `sla.scan`, the QA Lead's `reassignSlaOwner`,
//     the next scan) all run before the anchor, no missing-owner item is open
//     at the anchor, and PLAN_VERSION is bumped;
//   - docs/intent/data-platform/data-platform-design.md, Seed generator (the
//     four boundary jobs at every 15-minute boundary, epoch aligned; each
//     plan step's request ID `seed-<planVersion>-<stepNumber>`);
//   - docs/intent/notifications/notifications-design.md, Work Items (the
//     `attempt:<attemptId>#<ownershipEntryId>` key of `sla_missing_owner`)
//     and the SLA recipients row (Program QA Leads and Administrators, and
//     for `ops_coaching` also Program Ops Leads);
//   - docs/intent/identity-access/identity-access-design.md, audit codes
//     `user.created` and `user.deactivated`, and `confirmedOpenWorkIds` on
//     `deactivate`.
//
// The story user is found from the store, never by a hard-coded name: the
// one `ops_personnel` user that is not a START-HERE.txt test account.
//
// Final location: tests/server/seed/missing-owner-story.test.js (imports are
// relative to that location).
//
// Test data only: the seeded store is synthetic. Vitest project 'server'.

import { beforeAll, describe, expect, it } from 'vitest';

import { ANCHOR_ISO, SEED_ACCOUNTS, SEED_HOOK_TIMEOUT_MS, fullSeed } from '../../helpers/server/seed-runner.js';
import { eventsFor, notificationsByType, stepNumberOf, userByEmail, usersWithRole } from '../../helpers/server/seed-history-queries.js';
import { PLAN_VERSION, PROGRAM_CODE, defaultPlanSteps } from '../../helpers/server/seed-a6-history.js';

const BOUNDARY_MS = 15 * 60 * 1000;
const TEST_EMAILS = new Set(SEED_ACCOUNTS.map((account) => account.email));

let doc;
let steps;
/** The story: user, evaluation, attempt, the user's ownership entry, its episode and the key audit events. */
const story = {};

const ms = (iso) => Date.parse(iso);
const boundaryAfter = (iso) => new Date((Math.floor(ms(iso) / BOUNDARY_MS) + 1) * BOUNDARY_MS).toISOString();

function only(list, label) {
  if (list.length !== 1) throw new Error(`Expected exactly one ${label}, found ${list.length}.`);
  return list[0];
}

/** The plan step a seed request ID names (1-based step number of the current plan version). */
function stepOf(event) {
  const n = stepNumberOf(event.requestId, PLAN_VERSION);
  return n === null ? null : steps[n - 1] ?? null;
}

beforeAll(async () => {
  doc = (await fullSeed()).document;
  steps = defaultPlanSteps();

  story.user = only(usersWithRole(doc, 'ops_personnel').filter((u) => !TEST_EMAILS.has(String(u.email).toLowerCase())), 'story Operational Personnel user');
  const owned = (doc.evaluations ?? []).flatMap((evaluation) => (evaluation.slaAttempts ?? [])
    .flatMap((attempt) => (attempt.ownershipHistory ?? [])
      .filter((entry) => entry.ownerUserId === story.user.id)
      .map((entry) => ({ evaluation, attempt, entry }))));
  Object.assign(story, only(owned, 'ownership entry of the story user'));
  story.created = only(eventsFor(doc, 'user', story.user.id).filter((e) => e.action === 'user.created'), 'user.created event');
  story.deactivated = only(eventsFor(doc, 'user', story.user.id).filter((e) => e.action === 'user.deactivated'), 'user.deactivated event');
  const evaluationEvents = eventsFor(doc, 'evaluation', story.evaluation.id);
  story.assigned = only(evaluationEvents.filter((e) => e.action === 'evaluation.assigned_to_operations' && e.atIso === story.entry.assignedAtIso), 'assignment to the story user');
  story.reassigned = only(evaluationEvents.filter((e) => e.action === 'evaluation.sla_owner_reassigned' && e.atIso === story.entry.releasedAtIso), 'reassignment away from the story user');
  story.episodes = (doc.slaOwnerEpisodes ?? []).filter((e) => e.attemptId === story.attempt.id && e.ownershipEntryId === story.entry.id);
}, SEED_HOOK_TIMEOUT_MS);

describe('the seeded missing-owner story (G243)', () => {
  // @spec SLA-SEED-003, DATA-SEED-062
  it('bumps the plan version past the slice 2 plan', () => {
    expect(PLAN_VERSION).toBeGreaterThan(1);
    expect(doc.meta.origin.planVersion).toBe(PLAN_VERSION);
  });

  // @spec SLA-SEED-003, DATA-SEED-062
  it('creates a further HAVEN Operational Personnel user, never one of the six test accounts, and leaves the test accounts active', () => {
    expect(TEST_EMAILS.has(String(story.user.email).toLowerCase())).toBe(false);
    expect(story.user).toMatchObject({ role: 'ops_personnel', status: 'inactive' });
    expect(story.user.programCodes).toEqual([PROGRAM_CODE]);
    for (const account of SEED_ACCOUNTS) expect(userByEmail(doc, account.email), account.email).toMatchObject({ status: 'active' });
  });

  // @spec SLA-SEED-003, DATA-SEED-062
  it('replays users.create, assignToOperations, users.deactivate with confirmedOpenWorkIds and reassignSlaOwner as plan steps, in that order, before the anchor', () => {
    const replayed = [
      [story.created, 'users', 'create', 'administrator'],
      [story.assigned, 'evaluations', 'assignToOperations', 'qa_lead'],
      [story.deactivated, 'users', 'deactivate', 'administrator'],
      [story.reassigned, 'evaluations', 'reassignSlaOwner', 'qa_lead'],
    ];
    for (const [event, collection, name, actorRole] of replayed) {
      const step = stepOf(event);
      expect(step, `${event.action} is a plan step`).not.toBeNull();
      expect(step).toMatchObject({ collection, name, actorRole });
      expect(ms(event.atIso)).toBeLessThan(ms(ANCHOR_ISO));
    }
    const deactivateStep = stepOf(story.deactivated);
    expect(Array.isArray(deactivateStep.input.confirmedOpenWorkIds)).toBe(true);
    expect(deactivateStep.input.confirmedOpenWorkIds.length).toBeGreaterThan(0);

    const order = replayed.map(([event]) => stepNumberOf(event.requestId, PLAN_VERSION));
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    const times = replayed.map(([event]) => ms(event.atIso));
    expect([...times].sort((a, b) => a - b)).toEqual(times);

    expect(story.reassigned.actorUserId).toBe(userByEmail(doc, 'qalead@test.local').id);
    expect(story.deactivated.actorUserId).toBe(userByEmail(doc, 'admin@test.local').id);
  });

  // @spec SLA-SEED-003, DATA-SEED-062
  it('owns the coaching stage by the story user until the QA Lead reassigns it to a valid owner', () => {
    expect(story.attempt.stageType).toBe('ops_coaching');
    expect(story.entry).toMatchObject({ ownerKind: 'user', ownerUserId: story.user.id, ownerRole: 'ops_personnel' });
    expect(story.entry.releasedAtIso).toBe(story.reassigned.atIso);
    const history = story.attempt.ownershipHistory;
    const next = history[history.indexOf(story.entry) + 1];
    expect(next).toBeDefined();
    expect(next.assignedAtIso).toBe(story.reassigned.atIso);
    expect(next.ownerUserId).not.toBe(story.user.id);
    const nextOwner = (doc.users ?? []).find((u) => u.id === next.ownerUserId);
    expect(nextOwner).toMatchObject({ role: 'ops_personnel', status: 'active' });
    expect(nextOwner.programCodes).toContain(PROGRAM_CODE);
  });

  // @spec SLA-SEED-003, DATA-SEED-062
  it('opens one missing-owner episode at the first scan boundary after the deactivation', () => {
    const episode = only(story.episodes, 'episode of the story entry');
    expect(episode).toMatchObject({
      programCode: PROGRAM_CODE,
      evaluationId: story.evaluation.id,
      attemptId: story.attempt.id,
      chainRootAttemptId: story.attempt.chainRootAttemptId,
      ownershipEntryId: story.entry.id,
      startedBy: 'scan',
      reasonAtStart: 'user_inactive',
      missingOwnerSinceIso: boundaryAfter(story.deactivated.atIso),
    });
    expect(ms(episode.missingOwnerSinceIso)).toBeLessThanOrEqual(ms(story.reassigned.atIso));
  });

  // @spec SLA-SEED-003, DATA-SEED-062
  it('ends the episode as superseded at the next scan after the reassignment, before the anchor', () => {
    const episode = only(story.episodes, 'episode of the story entry');
    expect(episode.endReason).toBe('superseded');
    expect(episode.endedAtIso).toBe(boundaryAfter(story.reassigned.atIso));
    expect(ms(episode.endedAtIso)).toBeLessThan(ms(ANCHOR_ISO));
  });

  // @spec SLA-SEED-003, DATA-SEED-062
  it('alerts the program QA Lead, the Administrator and the Ops Lead once for the episode, with the attempt-and-entry work key', () => {
    const episode = only(story.episodes, 'episode of the story entry');
    const occurrenceRef = `${story.attempt.id}#${story.entry.id}#${episode.missingOwnerSinceIso}`;
    const alerts = notificationsByType(doc, 'sla_missing_owner').filter((n) => n.link?.entityId === story.evaluation.id);
    const expectedRecipients = ['qalead@test.local', 'admin@test.local', 'opslead@test.local'].map((email) => userByEmail(doc, email).id).sort();
    expect(alerts.map((n) => n.recipientUserId).sort()).toEqual(expectedRecipients);
    for (const n of alerts) {
      expect(n.deduplicationKey).toBe(`sla_missing_owner|${story.evaluation.id}|${occurrenceRef}|${n.recipientUserId}`);
      expect(n).toMatchObject({ priority: 'action', actorUserId: null, sourceJobName: 'sla.scan', workKey: `attempt:${story.attempt.id}#${story.entry.id}` });
      expect(n.createdAtIso).toBe(episode.missingOwnerSinceIso);
    }
  });

  // @spec SLA-SEED-003, DATA-SEED-062
  it('leaves no missing-owner episode and no missing-owner work item open at the anchor', () => {
    expect((doc.slaOwnerEpisodes ?? []).length).toBeGreaterThanOrEqual(1);
    expect((doc.slaOwnerEpisodes ?? []).filter((e) => e.endedAtIso === null || e.endReason === null)).toEqual([]);
    const missingOwnerItems = notificationsByType(doc, 'sla_missing_owner');
    expect(missingOwnerItems.length).toBeGreaterThanOrEqual(1);
    expect(missingOwnerItems.filter((n) => n.workClosedAtIso === null).map((n) => n.id)).toEqual([]);
    for (const n of missingOwnerItems) expect(ms(n.workClosedAtIso)).toBeLessThanOrEqual(ms(ANCHOR_ISO));
  });
});
