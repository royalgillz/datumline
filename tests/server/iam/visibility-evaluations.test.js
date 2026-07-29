// @vitest-environment node
//
// canSee for the `evaluations` collection (sub-slice 2b, identity-access
// design: Visibility and Program Scope; evaluation-workflow design:
// Visibility). canSee implements EVAL's Visibility matrix exactly, after
// program scope: a record whose programCode is not in a program-scoped
// actor's programCodes is invisible regardless of authorship or assignment.
// Operational Personnel see an evaluation only while it is currently assigned
// to them (assignedOpsUserId) or, read-only, while it is closed with
// closure.kind coaching_accepted and coachingResponse.submittedByUserId is
// theirs; opsAssigneeUserIds never grants evaluation visibility by itself.
// Projection (summary, latest version view, full) belongs to `project` and is
// not asserted here; canSee answers visible or not.
//
// Module contracts this file relies on, each read in one place:
//   - canSee(actor, collection, record, view): the optional fourth argument
//     is a store view offering get(collection, id) and list(collection,
//     query). `see` below is the only place that passes it.
// Test data only: every user and record is fictional and no record holds PHI.

import { beforeAll, describe, expect, it } from 'vitest';

import { buildActor } from '../../../server/iam/actor.js';
import { canSee } from '../../../server/iam/visibility.js';

import {
  buildCoachingResponse,
  buildMixedRecords,
  buildProgram,
  buildVisibilityRepo,
  entriesOf,
  evalAssignedOps,
  evalClosedCoachingAccepted,
  evalClosedNotEscalated,
  evalCoachingDelivered,
  evalDeletedDraft,
  evalDraft,
  evalReopenedFromAccepted,
  evalReturned,
  evalSubmitted,
  INACTIVE_PROGRAM,
  OTHER_PROGRAM,
  PROGRAM,
  SCOPED_ROLE_USERS,
  USERS,
} from '../../helpers/server/iam-fixtures.js';

const OPS_A = USERS.opsAssigned.id;
const OPS_B = USERS.opsOther.id;

/** Every matrix reader, in the order the expectation objects list them. */
const READERS = ['qasAssigned', 'qasAuthor', 'qasOther', 'qaLead', 'opsAssigned', 'opsOther', 'opsLead', 'director', 'admin'];

function actorOf(key, { sessionId = 'S1', provider = 'local' } = {}) {
  return buildActor(USERS[key], { sessionId, provider });
}

// Records of EVAL's Visibility matrix, all in PROGRAM, authored by qasAuthor
// and assigned to qasAssigned (so qasAuthor is the "authoring QAS when no
// longer assigned" row).
const M = {
  draft: evalDraft(),
  deletedDraft: evalDeletedDraft(),
  returned: evalReturned(),
  returnedAfterReopen: evalReturned({ opsAssigneeUserIds: [OPS_A] }),
  submitted: evalSubmitted(),
  assignedOps: evalAssignedOps(OPS_A),
  coachingDelivered: evalCoachingDelivered(OPS_A),
  closedNotEscalated: evalClosedNotEscalated(),
  closedCoachingAccepted: evalClosedCoachingAccepted(OPS_A),
};

const F = false;
const T = true;

/** Expected canSee per reader, one row per record of M (EVAL Visibility matrix). */
const MATRIX = {
  //                       qasAssigned qasAuthor qasOther qaLead opsAssigned opsOther opsLead director admin
  draft:                  [T,          F,        F,       T,     F,          F,       F,      F,       T],
  deletedDraft:           [T,          F,        F,       F,     F,          F,       F,      F,       T],
  returned:               [T,          T,        F,       T,     F,          F,       T,      T,       T],
  returnedAfterReopen:    [T,          T,        F,       T,     F,          F,       T,      T,       T],
  submitted:              [T,          T,        F,       T,     F,          F,       T,      T,       T],
  assignedOps:            [T,          T,        F,       T,     T,          F,       T,      T,       T],
  coachingDelivered:      [T,          T,        F,       T,     T,          F,       T,      T,       T],
  closedNotEscalated:     [T,          T,        F,       T,     F,          F,       T,      T,       T],
  closedCoachingAccepted: [T,          T,        F,       T,     T,          F,       T,      T,       T],
};

function expectedFor(row) {
  return Object.fromEntries(READERS.map((key, i) => [key, MATRIX[row][i]]));
}

describe('canSee on evaluations', () => {
  let view;
  let see;

  beforeAll(async () => {
    view = await buildVisibilityRepo([
      ...entriesOf('evaluations', Object.values(M)),
      ...entriesOf('programs', [buildProgram(PROGRAM), buildProgram(OTHER_PROGRAM), buildProgram(INACTIVE_PROGRAM, { status: 'inactive' })]),
    ]);
    see = (actor, collection, record) => canSee(actor, collection, record, view);
  });

  describe('EVAL Visibility matrix', () => {
    // @spec IAM-VIS-005, IAM-VIS-006, IAM-VIS-038, IAM-ROLE-009
    it.each(Object.keys(MATRIX))('answers the matrix row for a %s evaluation for every reader', (row) => {
      const record = M[row];
      const actual = Object.fromEntries(READERS.map((key) => [key, see(actorOf(key), 'evaluations', record)]));
      expect(actual).toEqual(expectedFor(row));
    });

    // @spec IAM-VIS-001, IAM-VIS-005
    it('answers with a boolean for every reader and matrix record', () => {
      for (const record of Object.values(M)) {
        for (const key of READERS) {
          expect(typeof see(actorOf(key), 'evaluations', record)).toBe('boolean');
        }
      }
    });
  });

  describe('Operational Personnel', () => {
    // @spec IAM-VIS-006, IAM-ROLE-009, UI-WORK-TABLE-027
    it('sees an evaluation only while its assignedOpsUserId is theirs (current assignment)', () => {
      const mine = evalAssignedOps(OPS_A);
      expect(see(actorOf('opsAssigned'), 'evaluations', mine)).toBe(true);
      expect(see(actorOf('opsOther'), 'evaluations', mine)).toBe(false);
      const delivered = evalCoachingDelivered(OPS_B);
      expect(see(actorOf('opsOther'), 'evaluations', delivered)).toBe(true);
      expect(see(actorOf('opsAssigned'), 'evaluations', delivered)).toBe(false);
    });

    // @spec IAM-VIS-006, IAM-VIS-036, UI-WORK-TABLE-031
    it('loses an evaluation reassigned to another coach although opsAssigneeUserIds still lists them', () => {
      const reassigned = evalAssignedOps(OPS_B, { opsAssigneeUserIds: [OPS_A, OPS_B] });
      expect(see(actorOf('opsAssigned'), 'evaluations', reassigned)).toBe(false);
      expect(see(actorOf('opsOther'), 'evaluations', reassigned)).toBe(true);
      const returnedToOther = evalCoachingDelivered(OPS_B, {
        opsAssigneeUserIds: [OPS_A, OPS_B],
        coachingHistory: [{ ...buildCoachingResponse(OPS_A), endedKind: 'returned_to_operations', endedReason: 'Coaching needs a second session.', endedByUserId: USERS.qaLead.id, endedAtIso: '2026-10-05T14:00:00.000Z' }],
      });
      expect(see(actorOf('opsAssigned'), 'evaluations', returnedToOther)).toBe(false);
    });

    // @spec IAM-VIS-038, IAM-VIS-006, UI-WORK-TABLE-028
    it('keeps a read-only view of a closed evaluation whose accepted coaching they submitted', () => {
      const accepted = evalClosedCoachingAccepted(OPS_A);
      expect(accepted.assignedOpsUserId).toBe(null);
      expect(see(actorOf('opsAssigned'), 'evaluations', accepted)).toBe(true);
      expect(see(actorOf('opsOther'), 'evaluations', accepted)).toBe(false);
    });

    // @spec IAM-VIS-038, IAM-VIS-036
    it('does not see a closed coaching_accepted evaluation whose accepted response another coach submitted', () => {
      const acceptedFromOther = evalClosedCoachingAccepted(OPS_B, { opsAssigneeUserIds: [OPS_A, OPS_B] });
      expect(see(actorOf('opsAssigned'), 'evaluations', acceptedFromOther)).toBe(false);
      expect(see(actorOf('opsOther'), 'evaluations', acceptedFromOther)).toBe(true);
    });

    // @spec IAM-VIS-038
    it('does not see a closed not_escalated evaluation, even one listing them in opsAssigneeUserIds', () => {
      const notEscalated = evalClosedNotEscalated({ opsAssigneeUserIds: [OPS_A], coachingHistory: [{ ...buildCoachingResponse(OPS_A), endedKind: 'administrative_reopening', endedReason: 'Reopened for review.', endedByUserId: USERS.admin.id, endedAtIso: '2026-10-05T14:00:00.000Z' }] });
      expect(see(actorOf('opsAssigned'), 'evaluations', notEscalated)).toBe(false);
    });

    // @spec IAM-VIS-038, IAM-VIS-006, IAM-VIS-036, UI-WORK-TABLE-031, UI-WORK-TABLE-032
    it('loses the completed-coaching view once an Administrator reopens the evaluation', () => {
      const reopened = evalReopenedFromAccepted(OPS_A);
      expect(reopened.status).toBe('submitted');
      expect(reopened.coachingHistory[0].submittedByUserId).toBe(OPS_A);
      expect(see(actorOf('opsAssigned'), 'evaluations', reopened)).toBe(false);
      expect(see(actorOf('qaLead'), 'evaluations', reopened)).toBe(true);
    });

    // @spec IAM-VIS-036, UI-WORK-TABLE-030
    it.each(['submitted', 'returned', 'closed_not_escalated'])('gains no visibility of a %s evaluation from opsAssigneeUserIds alone', (shape) => {
      const record =
        shape === 'submitted'
          ? evalSubmitted({ opsAssigneeUserIds: [OPS_A] })
          : shape === 'returned'
            ? evalReturned({ opsAssigneeUserIds: [OPS_A] })
            : evalClosedNotEscalated({ opsAssigneeUserIds: [OPS_A] });
      expect(record.opsAssigneeUserIds).toEqual([OPS_A]);
      expect(see(actorOf('opsAssigned'), 'evaluations', record)).toBe(false);
    });

    // @spec IAM-VIS-006
    it('never sees drafts or deleted drafts', () => {
      expect(see(actorOf('opsAssigned'), 'evaluations', evalDraft({ opsAssigneeUserIds: [OPS_A] }))).toBe(false);
      expect(see(actorOf('opsAssigned'), 'evaluations', evalDeletedDraft())).toBe(false);
    });
  });

  describe('program scope before authorship and assignment', () => {
    // @spec IAM-VIS-034, IAM-SCOPE-004
    it('hides an OTHER-program evaluation from the QAS who authored it and is assigned to it', () => {
      const authoredOutside = evalSubmitted({ programCode: OTHER_PROGRAM, qasUserId: USERS.qasAssigned.id, assignedQasUserId: USERS.qasAssigned.id });
      const draftOutside = evalDraft({ programCode: OTHER_PROGRAM, qasUserId: USERS.qasAssigned.id, assignedQasUserId: USERS.qasAssigned.id });
      expect(see(actorOf('qasAssigned'), 'evaluations', authoredOutside)).toBe(false);
      expect(see(actorOf('qasAssigned'), 'evaluations', draftOutside)).toBe(false);
      const sameInProgram = evalSubmitted({ qasUserId: USERS.qasAssigned.id, assignedQasUserId: USERS.qasAssigned.id });
      expect(see(actorOf('qasAssigned'), 'evaluations', sameInProgram)).toBe(true);
    });

    // @spec IAM-VIS-034, IAM-VIS-006
    it('hides an OTHER-program evaluation from the Operational Personnel user assigned to it or whose coaching was accepted', () => {
      const assignedOutside = evalAssignedOps(OPS_A, { programCode: OTHER_PROGRAM });
      const acceptedOutside = evalClosedCoachingAccepted(OPS_A, { programCode: OTHER_PROGRAM });
      expect(see(actorOf('opsAssigned'), 'evaluations', assignedOutside)).toBe(false);
      expect(see(actorOf('opsAssigned'), 'evaluations', acceptedOutside)).toBe(false);
      const outsiderAssigned = evalAssignedOps(USERS.opsOutside.id, { programCode: OTHER_PROGRAM });
      expect(see(actorOf('opsOutside'), 'evaluations', outsiderAssigned)).toBe(true);
    });

    // @spec IAM-VIS-034, IAM-SCOPE-004, IAM-ROLE-003
    it('hides an OTHER-program submitted evaluation from every program-scoped role in PROGRAM and shows it to the Administrator', () => {
      const outside = evalSubmitted({ programCode: OTHER_PROGRAM, qasUserId: USERS.qasOutside.id, assignedQasUserId: USERS.qasOutside.id });
      for (const user of Object.values(SCOPED_ROLE_USERS)) {
        expect(see(buildActor(user, { sessionId: 'S1', provider: 'local' }), 'evaluations', outside)).toBe(false);
      }
      expect(see(actorOf('admin'), 'evaluations', outside)).toBe(true);
      expect(see(actorOf('qasOutside'), 'evaluations', outside)).toBe(true);
    });

    // @spec IAM-SCOPE-004
    it('shows single-program records to a scoped user holding several programs only for those programs', () => {
      const haven = evalSubmitted();
      const other = evalSubmitted({ programCode: OTHER_PROGRAM });
      const archive = evalSubmitted({ programCode: INACTIVE_PROGRAM });
      expect(see(actorOf('qaLeadBoth'), 'evaluations', haven)).toBe(true);
      expect(see(actorOf('qaLeadBoth'), 'evaluations', other)).toBe(true);
      expect(see(actorOf('qaLeadBoth'), 'evaluations', archive)).toBe(false);
      expect(see(actorOf('qaLead'), 'evaluations', other)).toBe(false);
    });

    // @spec IAM-SCOPE-004
    it('shows nothing to a QA Lead with no programs', () => {
      for (const record of Object.values(M)) {
        expect(see(actorOf('qaLeadNoPrograms'), 'evaluations', record)).toBe(false);
      }
    });

    // @spec IAM-SCOPE-002, IAM-ROLE-003
    it('shows the Administrator evaluations in every program, the inactive program included', () => {
      expect(see(actorOf('admin'), 'evaluations', evalSubmitted({ programCode: INACTIVE_PROGRAM }))).toBe(true);
      expect(see(actorOf('admin'), 'evaluations', evalDraft({ programCode: OTHER_PROGRAM }))).toBe(true);
      expect(see(actorOf('admin'), 'evaluations', evalDeletedDraft({ programCode: OTHER_PROGRAM }))).toBe(true);
      expect(see(actorOf('admin'), 'evaluations', evalReturned({ programCode: INACTIVE_PROGRAM }))).toBe(true);
    });

    // @spec IAM-SCOPE-011
    it('keeps evaluations of an inactive program visible to a scoped user who holds that program', () => {
      const archived = evalClosedNotEscalated({ programCode: INACTIVE_PROGRAM });
      expect(see(actorOf('qaLeadArchive'), 'evaluations', archived)).toBe(true);
      expect(see(actorOf('qaLead'), 'evaluations', archived)).toBe(false);
    });
  });

  describe('soft-deleted drafts', () => {
    // @spec IAM-VIS-031
    it('shows a soft-deleted draft to the Administrator in any program', () => {
      expect(see(actorOf('admin'), 'evaluations', evalDeletedDraft())).toBe(true);
      expect(see(actorOf('admin'), 'evaluations', evalDeletedDraft({ programCode: INACTIVE_PROGRAM }))).toBe(true);
    });

    // @spec IAM-VIS-032
    it('hides a soft-deleted draft from every non-Administrator except its assigned QAS (EVAL extension)', () => {
      const deleted = evalDeletedDraft();
      expect(see(actorOf('qasAssigned'), 'evaluations', deleted)).toBe(true);
      for (const key of ['qasAuthor', 'qasOther', 'qaLead', 'opsAssigned', 'opsLead', 'director']) {
        expect(see(actorOf(key), 'evaluations', deleted)).toBe(false);
      }
      expect(see(actorOf('qaLead'), 'evaluations', evalDraft())).toBe(true);
    });
  });
});

describe('canSee on evaluations in the mixed store', () => {
  let mixed;
  let view;

  beforeAll(async () => {
    mixed = buildMixedRecords();
    view = await buildVisibilityRepo(mixed.entries);
  });

  // @spec IAM-VIS-005, IAM-VIS-006, IAM-VIS-034, IAM-VIS-036, IAM-VIS-038
  it('lists exactly the evaluations Operational Personnel may see among the fourteen stored', () => {
    const ops = buildActor(USERS.opsAssigned, { sessionId: null, provider: null });
    const visible = Object.entries(mixed.evaluations)
      .filter(([, record]) => canSee(ops, 'evaluations', record, view))
      .map(([name]) => name);
    expect(visible).toEqual(['assignedOps', 'acceptedFromOpsAssigned']);
  });

  // @spec IAM-VIS-005, IAM-VIS-034
  it('lists exactly the evaluations the QA Lead may see among the fourteen stored', () => {
    const lead = buildActor(USERS.qaLead, { sessionId: null, provider: null });
    const visible = Object.entries(mixed.evaluations)
      .filter(([, record]) => canSee(lead, 'evaluations', record, view))
      .map(([name]) => name);
    expect(visible).toEqual([
      'draftReassigned',
      'draftOwn',
      'returned',
      'submittedMovedCn',
      'assignedOps',
      'deliveredReassigned',
      'acceptedFromOpsAssigned',
      'acceptedFromOpsOther',
      'closedNotEscalated',
      'reopenedFromAccepted',
    ]);
  });
});
