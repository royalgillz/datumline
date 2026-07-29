// @vitest-environment node
//
// scopeFilter(actor, collection) tests (sub-slice 2b, identity-access
// design: How scope is applied, Interfaces > Provided `scopeFilter`; data-
// platform design: Repository interface `repo.list(collection, query)`,
// Module contracts > Standard reads).
//
// scopeFilter returns the repository query constraints equivalent to canSee
// for lists. The platform's list read passes it to repo.list with
// includeDeleted, then keeps the records canSee admits, so equivalence here
// means, over a 40-record mixed store and for every role:
//   1. the scoped query loses no record canSee admits, and the scoped query
//      followed by canSee yields exactly canSee's set, in stored order;
//   2. for a program-scoped actor, the scoped query itself returns no record
//      whose programCode lies outside the actor's programs (program scope is
//      applied in the repository query, before counts and pagination);
//   3. notifications are scoped to the recipient in the query itself.
// The query object is applied by the real repository (buildVisibilityRepo),
// so its semantics are the repository's own.
//
// Module contracts this file relies on, each read in one place:
//   - canSee(actor, collection, record, view): the optional fourth argument
//     is a store view offering get(collection, id) and list(collection,
//     query). `see` below is the only place that passes it.
//   - scopeFilter returns a repository query object (or null, read as no
//     constraint, as the platform's list read does); `scopedList` below is the
//     only place that applies it.
// Test data only: every user and record is fictional and no record holds PHI.

import { beforeAll, describe, expect, it } from 'vitest';

import { buildActor } from '../../../server/iam/actor.js';
import { canSee, scopeFilter } from '../../../server/iam/visibility.js';

import { buildMixedRecords, buildVisibilityRepo, INACTIVE_PROGRAM, PROGRAM, ROLE_USERS, USERS } from '../../helpers/server/iam-fixtures.js';

/** Collections whose records carry one `programCode` (null allowed for the recurrence default policy). */
const SINGLE_PROGRAM_COLLECTIONS = [
  'evaluations',
  'snippets',
  'recurrenceCases',
  'recurrencePolicies',
  'slaConfigurationRequests',
  'breachCategoryChangeSets',
  'slaConfigurationHistory',
  'slaOwnerEpisodes',
];

/** Users checked for equivalence: one per role plus the edge-case users. */
const CHECKED_USERS = {
  ...Object.fromEntries(Object.entries(ROLE_USERS).map(([role, user]) => [role, user])),
  qasAuthor: USERS.qasAuthor,
  opsOther: USERS.opsOther,
  directorOther: USERS.directorOther,
  qasOutside: USERS.qasOutside,
  opsOutside: USERS.opsOutside,
  qaLeadNoPrograms: USERS.qaLeadNoPrograms,
  qaLeadBoth: USERS.qaLeadBoth,
  qaLeadArchive: USERS.qaLeadArchive,
};

let mixed;
let repo;
let collections;

beforeAll(async () => {
  mixed = buildMixedRecords();
  repo = await buildVisibilityRepo(mixed.entries);
  collections = [...new Set(mixed.entries.map((e) => e.collection))];
});

function actorOf(user) {
  return buildActor(user, { sessionId: 'S1', provider: 'local' });
}

function see(actor, collection, record) {
  return canSee(actor, collection, record, repo);
}

/** The records the scoped repository query returns, deleted ones included (as the list read asks). */
function scopedList(actor, collection) {
  const filter = scopeFilter(actor, collection) ?? {};
  return repo.list(collection, { ...filter, includeDeleted: true });
}

function idsOf(records) {
  return records.map((r) => r.id);
}

function storedOf(collection) {
  return mixed.entries.filter((e) => e.collection === collection).map((e) => e.record);
}

describe('scopeFilter against canSee over the 40-record mixed store', () => {
  // @spec IAM-IFACE-001
  it('holds forty records across the collections under test', () => {
    expect(mixed.entries).toHaveLength(40);
    expect([...collections].sort()).toEqual(
      [
        'auditEvents',
        'breachCategoryChangeSets',
        'careNavigators',
        'evaluations',
        'flags',
        'notifications',
        'programs',
        'recurrenceCases',
        'recurrencePolicies',
        'slaConfigurationHistory',
        'slaConfigurationRequests',
        'slaOwnerEpisodes',
        'snippets',
      ],
    );
  });

  // @spec IAM-IFACE-001
  it.each(Object.keys(CHECKED_USERS))('the scoped query loses no record canSee admits for %s, and with canSee gives exactly canSee\'s set', (key) => {
    const actor = actorOf(CHECKED_USERS[key]);
    for (const collection of collections) {
      const visible = idsOf(storedOf(collection).filter((r) => see(actor, collection, r)));
      const scoped = scopedList(actor, collection);
      expect(idsOf(scoped), `${key} ${collection}: scoped query keeps every visible record`).toEqual(expect.arrayContaining(visible));
      expect(idsOf(scoped.filter((r) => see(actor, collection, r))), `${key} ${collection}: scoped list equals canSee`).toEqual(visible);
    }
  });

  // @spec IAM-IFACE-001, IAM-SCOPE-004
  it.each(Object.keys(CHECKED_USERS).filter((key) => CHECKED_USERS[key].role !== 'administrator'))(
    'the scoped query for %s returns no single-program record outside the actor\'s programs',
    (key) => {
      const user = CHECKED_USERS[key];
      const actor = actorOf(user);
      for (const collection of SINGLE_PROGRAM_COLLECTIONS) {
        const outside = scopedList(actor, collection).filter((r) => r.programCode !== null && !user.programCodes.includes(r.programCode));
        expect(idsOf(outside), `${key} ${collection}`).toEqual([]);
      }
    },
  );

  // @spec IAM-IFACE-001, IAM-SCOPE-004
  it('gives a QA Lead with no programs an empty scoped query for every single-program collection but the default policy', () => {
    const actor = actorOf(USERS.qaLeadNoPrograms);
    for (const collection of SINGLE_PROGRAM_COLLECTIONS) {
      const programmed = scopedList(actor, collection).filter((r) => r.programCode !== null);
      expect(idsOf(programmed), collection).toEqual([]);
    }
    expect(idsOf(scopedList(actor, 'evaluations'))).toEqual([]);
  });

  // @spec IAM-IFACE-001, IAM-SCOPE-004
  it('lists exactly the PROGRAM evaluations for the QA Lead and the two the Operational Personnel user holds', () => {
    const lead = actorOf(USERS.qaLead);
    const leadList = scopedList(lead, 'evaluations').filter((r) => see(lead, 'evaluations', r));
    expect(idsOf(leadList)).toEqual(
      idsOf([
        mixed.evaluations.draftReassigned,
        mixed.evaluations.draftOwn,
        mixed.evaluations.returned,
        mixed.evaluations.submittedMovedCn,
        mixed.evaluations.assignedOps,
        mixed.evaluations.deliveredReassigned,
        mixed.evaluations.acceptedFromOpsAssigned,
        mixed.evaluations.acceptedFromOpsOther,
        mixed.evaluations.closedNotEscalated,
        mixed.evaluations.reopenedFromAccepted,
      ]),
    );
    const ops = actorOf(USERS.opsAssigned);
    const opsList = scopedList(ops, 'evaluations').filter((r) => see(ops, 'evaluations', r));
    expect(idsOf(opsList)).toEqual(idsOf([mixed.evaluations.assignedOps, mixed.evaluations.acceptedFromOpsAssigned]));
    expect(scopedList(ops, 'evaluations').some((r) => r.id === mixed.evaluations.acceptedOtherProgram.id)).toBe(false);
  });

  // @spec IAM-IFACE-001, IAM-SCOPE-002
  it('constrains nothing by program for the Administrator: every stored record of the program-scoped collections is returned', () => {
    const admin = actorOf(USERS.admin);
    for (const collection of ['evaluations', 'careNavigators', 'snippets', 'recurrenceCases', 'recurrencePolicies', 'slaConfigurationRequests', 'breachCategoryChangeSets', 'slaConfigurationHistory', 'programs', 'flags', 'auditEvents']) {
      expect(idsOf(scopedList(admin, collection)), collection).toEqual(idsOf(storedOf(collection)));
    }
    expect(scopedList(admin, 'evaluations').some((r) => r.programCode === INACTIVE_PROGRAM)).toBe(true);
  });

  // @spec IAM-IFACE-001, IAM-SCOPE-011
  it('keeps the inactive program\'s evaluation in the scoped query of a user who holds that program', () => {
    const actor = actorOf(USERS.qaLeadArchive);
    expect(idsOf(scopedList(actor, 'evaluations'))).toEqual([mixed.evaluations.submittedInactiveProgram.id]);
    expect(see(actor, 'evaluations', mixed.evaluations.submittedInactiveProgram)).toBe(true);
  });

  // @spec IAM-IFACE-001, IAM-VIS-023
  it.each(Object.keys(CHECKED_USERS))('scopes notifications to the recipient in the query itself for %s', (key) => {
    const user = CHECKED_USERS[key];
    const actor = actorOf(user);
    const scoped = scopedList(actor, 'notifications');
    expect(scoped.every((r) => r.recipientUserId === user.id)).toBe(true);
    expect(idsOf(scoped)).toEqual(idsOf(storedOf('notifications').filter((r) => r.recipientUserId === user.id)));
  });

  // @spec IAM-IFACE-001, IAM-VIS-044
  it('admits no missing-owner episode for any role through the scoped list', () => {
    for (const user of Object.values(CHECKED_USERS)) {
      const actor = actorOf(user);
      expect(scopedList(actor, 'slaOwnerEpisodes').filter((r) => see(actor, 'slaOwnerEpisodes', r))).toEqual([]);
    }
  });

  // @spec IAM-IFACE-001
  it('returns the same filter for the same user with and without a session', () => {
    for (const user of Object.values(CHECKED_USERS)) {
      const signedIn = buildActor(user, { sessionId: 'S1', provider: 'local' });
      const sessionless = buildActor(user, { sessionId: null, provider: null });
      for (const collection of collections) {
        expect(scopeFilter(sessionless, collection)).toEqual(scopeFilter(signedIn, collection));
      }
    }
  });

  // @spec IAM-IFACE-001, IAM-SCOPE-004
  it('lists the snippets of the actor\'s program only, for every program-scoped role in PROGRAM', () => {
    for (const role of ['qas', 'qa_lead', 'ops_personnel', 'ops_lead', 'program_director']) {
      const actor = actorOf(ROLE_USERS[role]);
      const listed = scopedList(actor, 'snippets').filter((r) => !r.deleted && see(actor, 'snippets', r));
      expect(idsOf(listed), role).toEqual([mixed.snippets.snHaven.id]);
      expect(ROLE_USERS[role].programCodes).toEqual([PROGRAM]);
    }
  });
});
