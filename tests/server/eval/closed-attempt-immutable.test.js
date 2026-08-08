// @vitest-environment node
//
// Server tests for the frozen closed SLA attempts of an evaluation (sub-slice
// 10b, area B8): EVAL registers the `evaluations` collection with SLA's
// exported predicate `isClosedAttempt(attempt)` as the `immutableElements`
// entry for `slaAttempts`, so the unit of work rejects any commit that
// changes or removes a closed SLA attempt while the open attempt stays
// changeable.
//
// Expected behavior comes from
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (Code modules:
// `server/components/eval.js` registers the collection "with SLA's
// `isClosedAttempt` as the `slaAttempts` `immutableElements` predicate") and
// docs/intent/data-platform/data-platform-design.md (Append-only enforcement:
// "SLA attempt immutability after completion is declared by SLA's record
// schema and enforced by the same mechanism", a violation being
// `500 INTEGRITY_VIOLATION` with `details.invariant: "append_only"`, nothing
// written; element identity is by `id` and existing elements must be
// deep-equal before and after; the predicate is applied to the element as it
// was stored, so the attempt that was open before the commit may change in
// it). Check order (Unit of work, commit step 4): the global invariants,
// append-only rules included, run before the commit checks, so
// `details.invariant` is `append_only` even where the same edit would also
// break a record invariant.
//
// Assembly (as tests/server/eval/invariants.test.js builds it): buildRepoOnly
// with the `data` component, a stub IAM that accepts permission declarations,
// SLA's ID prefixes, the real EVAL component, the stub RECUR sibling and the
// stub NOTIF. SLA's own commit check is left out, so the refusal below is the
// collection's immutable-element rule and nothing else. Each test stores one
// valid fixture of tests/helpers/server/eval-invariant-cases.js as EV-1001
// and replaces it with `tx.update` inside `repo.transact`.
//
// Test data only: every user and record is fictional. Vitest project
// 'server' (node environment).

import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { createManualClock } from '../../../server/clock.js';
import { SLA_PREFIXES } from '../../../server/components/sla.js';
import { IntegrityViolation } from '../../../server/repo/errors.js';
import { isClosedAttempt } from '../../../src/domain/schemas/sla.js';

import {
  edited,
  EVAL_CLOCK_ISO,
  EVAL_USERS,
  openAttemptOf,
  reassignedTo,
  referenceCollections,
  resetEvalRecordIds,
  VALID_FIXTURES,
} from '../../helpers/server/eval-invariant-cases.js';
import { createStubRecur, evalComponent } from '../../helpers/server/eval-test-server.js';
import { buildStubActor, createStubIam, createStubNotify } from '../../helpers/server/fixture-component.js';
import { buildDocument } from '../../helpers/server/record-builders.js';
import { testUlid } from '../../helpers/server/seeded-random.js';
import { buildRepoOnly, closeAllTestServers, dataComponent } from '../../helpers/server/test-server.js';

// ---------------------------------------------------------------------------
// Assembly

/** The stub IAM sibling plus `iam.declarePermissions`, which EVAL calls at registration. */
function stubIamComponent() {
  const stub = createStubIam();
  return {
    key: 'iam',
    register(platform) {
      stub.component.register(platform);
      platform.provide('iam.declarePermissions', () => {});
    },
  };
}

/** SLA's ID prefixes (ATT and the rest), so DATA's embedded-element rule accepts the fixtures' attempt IDs. */
const slaPrefixesComponent = Object.freeze({
  key: 'slaPrefixes',
  register(platform) {
    for (const { prefix, record } of SLA_PREFIXES) platform.prefix(prefix, { owner: 'SLA', record });
  },
});

/** A repository with the EVAL assembly and `record` stored as EV-1001 at version 1. */
async function buildRepoWith(record) {
  const notify = createStubNotify();
  return buildRepoOnly({
    registryComponents: [dataComponent, stubIamComponent(), slaPrefixesComponent, evalComponent, createStubRecur().component, notify.component],
    document: buildDocument(
      { ...referenceCollections(), evaluations: [structuredClone(record)], sequences: { evaluation: { lastNumber: 1001 } } },
      { fixtureCollections: false },
    ),
    clock: createManualClock(EVAL_CLOCK_ISO),
    notifyHook: notify.notify,
  });
}

const ADMIN_ACTOR = Object.freeze(buildStubActor(EVAL_USERS.admin, { sessionId: 'test-session-admin', provider: 'test' }));
let requestSeq = 0;

/** Replaces EV-1001 with `next` in one transaction, against the stored version. */
function replace(built, next) {
  requestSeq += 1;
  return built.repo.transact(
    async (tx) => {
      const stored = await tx.get('evaluations', 'EV-1001');
      await tx.update('evaluations', 'EV-1001', structuredClone(next), { baseVersion: stored.version });
    },
    { actor: ADMIN_ACTOR, source: 'user', requestId: `req-closed-attempt-${requestSeq}` },
  );
}

/** Resolves to the error a promise rejects with, or fails the test when it resolves. */
async function rejectionOf(promise) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('Expected the transaction to be rejected, but it committed.');
}

/** A closureReason the attempt does not hold (both are values the attempt schema accepts). */
function otherReason(attempt) {
  return attempt.closureReason === 'reopened_by_admin' ? 'submitted' : 'reopened_by_admin';
}

/** The indexes of the closed attempts of a record. */
function closedIndexes(record) {
  return record.slaAttempts.flatMap((attempt, i) => (isClosedAttempt(attempt) ? [i] : []));
}

/**
 * Applies `edit` to a stored copy of the fixture and expects the commit to be
 * refused with append_only, the stored record and store revision unchanged.
 */
async function expectRefused(fixtureName, edit) {
  const built = await buildRepoWith(VALID_FIXTURES[fixtureName]({ id: 'EV-1001' }));
  const before = built.repo.get('evaluations', 'EV-1001');
  const revBefore = built.repo.storeRev();

  const error = await rejectionOf(replace(built, edited(before, edit)));

  expect(error).toBeInstanceOf(IntegrityViolation);
  expect(error.code).toBe('INTEGRITY_VIOLATION');
  expect(error.status).toBe(500);
  expect(error.details).toMatchObject({ invariant: 'append_only', collection: 'evaluations', id: 'EV-1001' });
  expect(built.repo.storeRev()).toBe(revBefore);
  expect(built.repo.get('evaluations', 'EV-1001')).toEqual(before);
}

beforeEach(() => {
  resetEvalRecordIds();
});

afterAll(async () => {
  await closeAllTestServers();
});

// ---------------------------------------------------------------------------

describe('the registration', () => {
  // @spec EVAL-INV-022
  it("registers SLA's isClosedAttempt itself as the immutableElements entry for slaAttempts", async () => {
    const built = await buildRepoWith(VALID_FIXTURES.submitted({ id: 'EV-1001' }));
    const entry = built.registry.collectionFor('evaluations');

    expect(Object.keys(entry.immutableElements)).toEqual(['slaAttempts']);
    expect(entry.immutableElements.slaAttempts).toBe(isClosedAttempt);
    expect(entry.appendOnlyArrays).not.toContain('slaAttempts');
  });
});

describe('a closed SLA attempt never changes', () => {
  const changes = [
    ['its closedByUserId', (a) => (a.closedByUserId = EVAL_USERS.admin.id)],
    ['its closureReason', (a) => (a.closureReason = otherReason(a))],
    ['its deadlineIso', (a) => (a.deadlineIso = '2026-10-09T14:00:00.000Z')],
    ['its ownership history', (a) => a.ownershipHistory.push({ ...structuredClone(a.ownershipHistory[0]), id: `OWN-${testUlid(9700)}`, assignedAtIso: '2026-10-06T17:00:00.000Z' })],
    ['its closedAtIso cleared, reopening it', (a) => Object.assign(a, { closedAtIso: null, closureKind: null, closureReason: null, closedByUserId: null, outcome: null })],
  ];

  // @spec EVAL-INV-022
  it.each(changes)('refuses a commit that changes %s on the closed qas_submission of a submitted evaluation', async (_label, change) => {
    await expectRefused('submitted', (e) => change(e.slaAttempts[closedIndexes(e)[0]]));
  });

  // @spec EVAL-INV-022
  it.each(['closedAccepted', 'returned', 'coachingDelivered'])('refuses a change to each closed attempt of the %s fixture', async (fixtureName) => {
    const indexes = closedIndexes(VALID_FIXTURES[fixtureName]());
    expect(indexes.length).toBeGreaterThan(0);
    for (const index of indexes) {
      resetEvalRecordIds();
      await expectRefused(fixtureName, (e) => (e.slaAttempts[index].closureReason = otherReason(e.slaAttempts[index])));
    }
  });

  // @spec EVAL-INV-022
  it('treats a withdrawn attempt as closed: a soft-deleted draft cannot change its withdrawn qas_submission', async () => {
    const fixture = VALID_FIXTURES.deletedDraftWithdrawn();
    expect(fixture.slaAttempts[0].closureKind).toBe('withdrawn');
    await expectRefused('deletedDraftWithdrawn', (e) => (e.slaAttempts[0].closureReason = otherReason(e.slaAttempts[0])));
  });
});

describe('a closed SLA attempt is never removed', () => {
  // @spec EVAL-INV-022
  it('refuses a commit that removes the closed qas_submission of a submitted evaluation', async () => {
    await expectRefused('submitted', (e) => {
      e.slaAttempts = e.slaAttempts.filter((a) => !isClosedAttempt(a));
    });
  });

  // @spec EVAL-INV-022
  it('refuses a commit that replaces a closed attempt with a copy under a new ID', async () => {
    await expectRefused('closedAccepted', (e) => {
      e.slaAttempts[0] = { ...e.slaAttempts[0], id: `ATT-${testUlid(9701)}` };
    });
  });
});

describe('the open attempt stays changeable', () => {
  // @spec EVAL-INV-022
  it('commits a reassignment of the open qa_lead_review and leaves every closed attempt deep-equal', async () => {
    const built = await buildRepoWith(VALID_FIXTURES.submitted({ id: 'EV-1001' }));
    const before = built.repo.get('evaluations', 'EV-1001');

    const { commit } = await replace(built, reassignedTo(before, EVAL_USERS.qaLead));

    expect(commit).not.toBeNull();
    const after = built.repo.get('evaluations', 'EV-1001');
    expect(after.version).toBe(2);
    expect(openAttemptOf(after).ownershipHistory).toHaveLength(openAttemptOf(before).ownershipHistory.length + 1);
    for (const index of closedIndexes(before)) expect(after.slaAttempts[index]).toEqual(before.slaAttempts[index]);
  });

  // @spec EVAL-INV-022
  it('commits a change to the open qas_rework of a returned evaluation while its closed attempts stay as stored', async () => {
    const built = await buildRepoWith(VALID_FIXTURES.returned({ id: 'EV-1001' }));
    const before = built.repo.get('evaluations', 'EV-1001');
    const openIndex = before.slaAttempts.findIndex((a) => !isClosedAttempt(a));
    expect(openIndex).toBeGreaterThanOrEqual(0);

    const { commit } = await replace(built, reassignedTo(before, EVAL_USERS.qasOther, '2026-10-06T16:00:00.000Z'));

    expect(commit).not.toBeNull();
    const after = built.repo.get('evaluations', 'EV-1001');
    expect(after.slaAttempts[openIndex]).not.toEqual(before.slaAttempts[openIndex]);
    for (const index of closedIndexes(before)) expect(after.slaAttempts[index]).toEqual(before.slaAttempts[index]);
  });

  // @spec EVAL-INV-022
  it('refuses the whole commit when it changes the open attempt and a closed one together', async () => {
    await expectRefused('submitted', (e) => {
      Object.assign(e, reassignedTo(e, EVAL_USERS.qaLead));
      const closed = e.slaAttempts[closedIndexes(e)[0]];
      closed.closureReason = otherReason(closed);
    });
  });
});
