// RECUR's pure core, part 2: deriveOccurrences(evaluations) in
// src/domain/recurrence.js, built on EVAL's countedVersion and callIdentityKey
// (src/domain/workflow.js).
//
// Expected behavior comes from docs/intent/recurrence/recurrence-design.md:
//   - Which evaluations count: only countedVersion(evaluation) decides, and
//     every value is read from the counted version, flags from its
//     content.flags (kind, severity, nameSnapshot snapshots);
//   - One call, one occurrence: counted evaluations of one call (EVAL's
//     callIdentityKey) in one group form one occurrence, represented by the
//     lowest evaluation number, the others listed ascending in
//     duplicateEvaluationIds;
//   - Identity key: identityKeyFor, ID only, flag code without kind, one group
//     per program;
//   - Unplaceable evaluations: one reason per evaluation and flag, from
//     missing_care_navigator, unknown_program, missing_encounter and
//     incomplete_flag_snapshot; never a fallback severity;
//   - Occurrence fields and Ordering and group severity.
// Module contract: data-platform design, Module Map (slice 2), `recurrence.js`
// (owner RECUR, sub-slice 2f) and `workflow.js` (owner EVAL, sub-slice 2e).
//
// Contract choices where no design fixes the detail:
//   - deriveOccurrences takes only the evaluations, so an "unknown program"
//     is a counted version that names no program (programCode null).
//   - An unplaceable entry carries at least { evaluationId, flagCode, reason },
//     the shape of the reconciliation job's `unplaceable` list
//     (RECUR-JOB-014); entries are compared after sorting, since their order
//     is not fixed.
//   - When a version has several defects, which single reason it gets is not
//     fixed; only that it gets exactly one is asserted.
//   - duplicateEvaluationIds ascend by evaluation number (RECUR-OCC-016 rules
//     out string comparison of evaluation IDs).
//   - The iteration order of the groups Map is not fixed; keys are sorted.
//
// Test data only: every MRN, name and identifier is made up.
//
// Vitest project 'server' (node environment).
import { afterEach, describe, expect, it, vi } from 'vitest';

import { deriveOccurrences, identityKeyFor, requiredActionFor } from '../../src/domain/recurrence.js';
import { callIdentityKey, countedVersion } from '../../src/domain/workflow.js';
import {
  CN_A,
  CN_B,
  DEFAULT_REVISION,
  OTHER_PROGRAM_CODE,
  PROGRAM_CODE,
  countedEvaluation,
  deepFreeze,
  evaluationRecord,
  flagSnapshot,
  occurrence,
  versionContent,
  versionRecord,
} from '../helpers/server/recur-domain-fixtures.js';

const KEY = (cn, code, program = PROGRAM_CODE) => `${program}|${cn}|${code}`;
const idsOf = (group) => group.map((o) => o.evaluationId);
const sortedKeys = (groups) => [...groups.keys()].sort();

function unplaceableOf(result) {
  return result.unplaceable
    .map(({ evaluationId, flagCode, reason }) => ({ evaluationId, flagCode, reason }))
    .sort((a, b) => `${a.evaluationId}|${a.flagCode}`.localeCompare(`${b.evaluationId}|${b.flagCode}`));
}

/** Every evaluation ID an occurrence names: representatives and duplicates. */
function namedEvaluationIds(groups) {
  return [...groups.values()].flatMap((g) => g.flatMap((o) => [o.evaluationId, ...o.duplicateEvaluationIds]));
}

function withoutKey(object, key) {
  const copy = { ...object };
  delete copy[key];
  return copy;
}

afterEach(() => {
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------

describe('deriveOccurrences: result shape', () => {
  // @spec RECUR-CORE-001
  it('returns { groups: Map, unplaceable: [] } for no evaluations', () => {
    const result = deriveOccurrences([]);
    expect(result.groups).toBeInstanceOf(Map);
    expect(result.groups.size).toBe(0);
    expect(result.unplaceable).toEqual([]);
  });

  // @spec RECUR-CORE-001, RECUR-OCC-002
  it('maps each identity key to an array of occurrences', () => {
    const result = deriveOccurrences([deepFreeze(countedEvaluation({ id: 'EV-101', flags: ['RF-04'] }))]);
    expect(sortedKeys(result.groups)).toEqual([KEY(CN_A, 'RF-04')]);
    expect(Array.isArray(result.groups.get(KEY(CN_A, 'RF-04')))).toBe(true);
    expect(idsOf(result.groups.get(KEY(CN_A, 'RF-04')))).toEqual(['EV-101']);
  });
});

// ---------------------------------------------------------------------------

describe('deriveOccurrences: counted evaluations only', () => {
  function notCountedSet() {
    return [
      // A never-submitted draft: no versions.
      evaluationRecord({ id: 'EV-301', status: 'draft', versions: [], counted: false, workingContent: versionContent({ flags: ['RF-04'] }) }),
      // A first submission awaiting the QA Lead.
      evaluationRecord({ id: 'EV-302', status: 'submitted', versions: [versionContent({ mrn: 'TST-0302-0001', flags: ['RF-04'] })], counted: false }),
      // Returned for rework after an earlier validation (validatedVersionNumber kept for history).
      evaluationRecord({
        id: 'EV-303',
        status: 'returned',
        versions: [versionContent({ mrn: 'TST-0303-0001', flags: ['RF-04'] }), versionContent({ mrn: 'TST-0303-0001', flags: ['RF-04'] })],
        counted: false,
        validatedVersionNumber: 1,
      }),
      // Resubmitted after that rework, awaiting the QA Lead.
      evaluationRecord({
        id: 'EV-304',
        status: 'submitted',
        versions: [1, 2, 3].map(() => versionContent({ mrn: 'TST-0304-0001', flags: ['CF-01'] })),
        counted: false,
        validatedVersionNumber: 1,
      }),
      // Soft-deleted, whatever its validation says.
      evaluationRecord({
        id: 'EV-305',
        versions: [versionContent({ mrn: 'TST-0305-0001', flags: ['RF-07'] })],
        deleted: { atIso: '2026-09-23T18:00:00.000Z', byUserId: null, reason: 'Duplicate of another draft.' },
      }),
      // Returned and missing its Care Navigator: still not counted, so not unplaceable either.
      evaluationRecord({
        id: 'EV-306',
        status: 'returned',
        versions: [versionContent({ careNavigatorId: null, mrn: 'TST-0306-0001', flags: ['RF-04'] })],
        counted: false,
        validatedVersionNumber: 1,
      }),
    ].map(deepFreeze);
  }

  // @spec RECUR-COUNT-003, RECUR-COUNT-001
  it('derives no occurrence and no unplaceable entry from drafts, awaiting submissions, returned, resubmitted and soft-deleted evaluations', () => {
    const evaluations = notCountedSet();
    expect(evaluations.map((e) => countedVersion(e))).toEqual([null, null, null, null, null, null]);
    const result = deriveOccurrences(evaluations);
    expect(result.groups.size).toBe(0);
    expect(result.unplaceable).toEqual([]);
  });

  // @spec RECUR-COUNT-001, RECUR-COUNT-003
  it('names exactly the evaluations whose countedVersion is not null', () => {
    const counted = deepFreeze(countedEvaluation({ id: 'EV-310', mrn: 'TST-0310-0001', flags: ['RF-04'] }));
    const evaluations = [...notCountedSet(), counted];
    const result = deriveOccurrences(evaluations);
    expect(namedEvaluationIds(result.groups)).toEqual(['EV-310']);
    expect(evaluations.filter((e) => countedVersion(e) !== null).map((e) => e.id)).toEqual(['EV-310']);
  });

  // @spec RECUR-COUNT-001
  it('decides through countedVersion, not the status: a submitted evaluation reopened to QA Lead Review counts, a closed one marked not counted does not', () => {
    const reopened = evaluationRecord({
      id: 'EV-311',
      status: 'submitted',
      versions: [versionContent({ mrn: 'TST-0311-0001', flags: ['RF-04'] }), versionContent({ mrn: 'TST-0311-0001', flags: ['RF-04'] })],
      counted: true,
      validatedVersionNumber: 2,
    });
    const closedNotCounted = evaluationRecord({
      id: 'EV-312',
      status: 'closed',
      versions: [versionContent({ mrn: 'TST-0312-0001', flags: ['RF-04'] })],
      counted: false,
      validatedVersionNumber: null,
    });
    const { groups } = deriveOccurrences([reopened, closedNotCounted].map(deepFreeze));
    expect(sortedKeys(groups)).toEqual([KEY(CN_A, 'RF-04')]);
    expect(idsOf(groups.get(KEY(CN_A, 'RF-04')))).toEqual(['EV-311']);
  });

  // @spec RECUR-COUNT-001, RECUR-COUNT-002
  it('reads the Care Navigator, encounter and flags of the counted version only, never a later version or the working copy', () => {
    const evaluation = deepFreeze(
      evaluationRecord({
        id: 'EV-320',
        versions: [
          versionContent({ careNavigatorId: CN_A, mrn: 'TST-0320-0001', encounterLocal: '2026-09-01T09:00', flags: ['RF-07'] }),
          versionContent({ careNavigatorId: CN_A, mrn: 'TST-0320-0001', encounterLocal: '2026-09-03T11:20', flags: ['RF-04'] }),
          versionContent({ careNavigatorId: CN_B, mrn: 'TST-0320-0001', encounterLocal: '2026-09-08T14:00', flags: ['CF-01'] }),
        ],
        counted: true,
        validatedVersionNumber: 2,
        workingContent: versionContent({ careNavigatorId: CN_B, mrn: 'TST-WORKING-COPY', encounterLocal: '2026-09-09T10:00', flags: ['RF-07', 'CF-01'] }),
      }),
    );
    expect(countedVersion(evaluation).versionNumber).toBe(2);
    const { groups, unplaceable } = deriveOccurrences([evaluation]);
    expect(sortedKeys(groups)).toEqual([KEY(CN_A, 'RF-04')]);
    expect(groups.get(KEY(CN_A, 'RF-04'))).toEqual([
      occurrence({ evaluationId: 'EV-320', flagCode: 'RF-04', encounterLocal: '2026-09-03T11:20' }),
    ]);
    expect(unplaceable).toEqual([]);
  });

  // @spec RECUR-COUNT-002
  it("takes the program code from the counted version's snapshot", () => {
    const evaluation = deepFreeze(
      evaluationRecord({
        id: 'EV-321',
        programCode: PROGRAM_CODE,
        versionProgramCode: OTHER_PROGRAM_CODE,
        versions: [versionContent({ mrn: 'TST-0321-0001', flags: ['RF-04'] })],
      }),
    );
    expect(sortedKeys(deriveOccurrences([evaluation]).groups)).toEqual([KEY(CN_A, 'RF-04', OTHER_PROGRAM_CODE)]);
  });

  // @spec RECUR-COUNT-010, RECUR-OCC-012, RECUR-OCC-024
  it("takes kind, severity and name from content.flags snapshots; a changed flag definition and the working copy are ignored", () => {
    const renamedDefinitions = [
      {
        flagId: 'FLG-01M465TFR00000000000000AA',
        code: 'RF-04',
        revision: 4,
        kind: 'red_flag',
        name: 'Follow-up booking missed (renamed)',
        description: 'A later definition with a raised severity.',
        severity: 'critical',
        relatedRubricCode: null,
      },
    ];
    const evaluation = deepFreeze(
      evaluationRecord({
        id: 'EV-330',
        versions: [
          versionRecord(1, {
            offeredFlags: renamedDefinitions,
            content: versionContent({ mrn: 'TST-0330-0001', flags: ['RF-04'] }),
          }),
        ],
        workingContent: versionContent({
          mrn: 'TST-0330-0001',
          flags: { 'RF-04': flagSnapshot('RF-04', { severity: 'medium', nameSnapshot: 'Working copy name' }) },
        }),
      }),
    );
    const [only] = deriveOccurrences([evaluation]).groups.get(KEY(CN_A, 'RF-04'));
    expect(only.severitySnapshot).toBe('high');
    expect(only.flagKind).toBe('red_flag');
    expect(only.flagNameSnapshot).toBe('Missed follow-up booking');
  });

  // @spec RECUR-COUNT-010
  it('takes the flags from the keys of content.flags: an offered flag that was not selected gives no group', () => {
    const evaluation = deepFreeze(countedEvaluation({ id: 'EV-331', mrn: 'TST-0331-0001', flags: ['CF-01'] }));
    const { groups } = deriveOccurrences([evaluation]);
    expect(sortedKeys(groups)).toEqual([KEY(CN_A, 'CF-01')]);
    expect(groups.get(KEY(CN_A, 'CF-01'))[0].flagKind).toBe('critical_failure');
    expect(groups.get(KEY(CN_A, 'CF-01'))[0].severitySnapshot).toBe('critical');
  });
});

// ---------------------------------------------------------------------------

describe('deriveOccurrences: identity keys and groups', () => {
  // @spec RECUR-OCC-001, RECUR-OCC-002
  it('places every occurrence with one identity key in one group, and an evaluation with two flags in two groups', () => {
    const evaluations = [
      countedEvaluation({ id: 'EV-401', mrn: 'TST-0401-0001', encounterLocal: '2026-09-02T09:00', flags: ['RF-04'] }),
      countedEvaluation({ id: 'EV-402', mrn: 'TST-0402-0001', encounterLocal: '2026-09-04T09:00', flags: ['RF-04', 'RF-07'] }),
      countedEvaluation({ id: 'EV-403', mrn: 'TST-0403-0001', encounterLocal: '2026-09-06T09:00', flags: ['RF-04'] }),
    ].map(deepFreeze);
    const { groups } = deriveOccurrences(evaluations);
    expect(sortedKeys(groups)).toEqual([KEY(CN_A, 'RF-04'), KEY(CN_A, 'RF-07')]);
    expect(idsOf(groups.get(KEY(CN_A, 'RF-04')))).toEqual(['EV-401', 'EV-402', 'EV-403']);
    expect(idsOf(groups.get(KEY(CN_A, 'RF-07')))).toEqual(['EV-402']);
  });

  // @spec RECUR-OCC-003
  it('groups by Care Navigator ID only: one name on two IDs gives two groups, two names on one ID give one group', () => {
    const evaluations = [
      countedEvaluation({ id: 'EV-411', careNavigatorId: CN_A, careNavigatorNameSnapshot: 'Test Navigator One', mrn: 'TST-0411-0001', flags: ['RF-04'] }),
      countedEvaluation({ id: 'EV-412', careNavigatorId: CN_B, careNavigatorNameSnapshot: 'Test Navigator One', mrn: 'TST-0412-0001', flags: ['RF-04'] }),
      countedEvaluation({
        id: 'EV-413',
        careNavigatorId: CN_A,
        careNavigatorNameSnapshot: 'T. Navigator One (renamed)',
        mrn: 'TST-0413-0001',
        encounterLocal: '2026-09-15T10:30',
        flags: ['RF-04'],
      }),
    ].map(deepFreeze);
    const { groups } = deriveOccurrences(evaluations);
    expect(sortedKeys(groups)).toEqual([KEY(CN_A, 'RF-04'), KEY(CN_B, 'RF-04')].sort());
    expect(idsOf(groups.get(KEY(CN_A, 'RF-04')))).toEqual(['EV-411', 'EV-413']);
    expect(idsOf(groups.get(KEY(CN_B, 'RF-04')))).toEqual(['EV-412']);
    for (const key of groups.keys()) expect(key.toLowerCase()).not.toContain('navigator one');
  });

  // @spec RECUR-OCC-004
  it('keys on the flag code alone: a Critical Failure and a Red Flag of one Care Navigator differ by code only', () => {
    const evaluation = deepFreeze(countedEvaluation({ id: 'EV-421', mrn: 'TST-0421-0001', flags: ['CF-01', 'RF-04'] }));
    const keys = sortedKeys(deriveOccurrences([evaluation]).groups);
    expect(keys).toEqual([KEY(CN_A, 'CF-01'), KEY(CN_A, 'RF-04')]);
    for (const key of keys) {
      expect(key).not.toContain('red_flag');
      expect(key).not.toContain('critical_failure');
    }
  });

  // @spec RECUR-OCC-005
  it('keeps independent groups for one Care Navigator in each program', () => {
    const evaluations = [
      countedEvaluation({ id: 'EV-431', programCode: PROGRAM_CODE, mrn: 'TST-0431-0001', encounterLocal: '2026-09-02T09:00', flags: ['RF-04'] }),
      countedEvaluation({ id: 'EV-432', programCode: PROGRAM_CODE, mrn: 'TST-0432-0001', encounterLocal: '2026-09-03T09:00', flags: ['RF-04'] }),
      countedEvaluation({ id: 'EV-433', programCode: OTHER_PROGRAM_CODE, mrn: 'TST-0433-0001', encounterLocal: '2026-09-04T09:00', flags: ['RF-04'] }),
    ].map(deepFreeze);
    const { groups } = deriveOccurrences(evaluations);
    expect(sortedKeys(groups)).toEqual([KEY(CN_A, 'RF-04', PROGRAM_CODE), KEY(CN_A, 'RF-04', OTHER_PROGRAM_CODE)]);
    expect(idsOf(groups.get(KEY(CN_A, 'RF-04', PROGRAM_CODE)))).toEqual(['EV-431', 'EV-432']);
    expect(idsOf(groups.get(KEY(CN_A, 'RF-04', OTHER_PROGRAM_CODE)))).toEqual(['EV-433']);
  });

  // @spec RECUR-CORE-024, RECUR-OCC-001
  it('builds every key with identityKeyFor from the counted version values', () => {
    const evaluations = [
      countedEvaluation({ id: 'EV-441', careNavigatorId: CN_A, mrn: 'TST-0441-0001', flags: ['RF-04', 'CF-01'] }),
      countedEvaluation({ id: 'EV-442', programCode: OTHER_PROGRAM_CODE, careNavigatorId: CN_B, mrn: 'TST-0442-0001', flags: ['RF-07'] }),
    ].map(deepFreeze);
    const expected = evaluations
      .flatMap((e) => {
        const v = countedVersion(e);
        return Object.keys(v.content.flags).map((code) => identityKeyFor(v.programCode, v.content.careNavigatorId, code));
      })
      .sort();
    expect(sortedKeys(deriveOccurrences(evaluations).groups)).toEqual(expected);
    expect(expected).toEqual([KEY(CN_A, 'CF-01'), KEY(CN_A, 'RF-04'), KEY(CN_B, 'RF-07', OTHER_PROGRAM_CODE)].sort());
  });
});

// ---------------------------------------------------------------------------

describe('deriveOccurrences: one call, one occurrence', () => {
  /** One call: same program, Care Navigator, MRN (after normalization) and New York minute. */
  function sameCall(id, mrn, flags, fields = {}) {
    return countedEvaluation({ id, careNavigatorId: CN_A, mrn, encounterLocal: '2026-09-17T13:05', flags, ...fields });
  }

  // @spec RECUR-OCC-006, RECUR-OCC-007, RECUR-OCC-008
  it('collapses two counted evaluations of one call to the lowest number, EV-999, with EV-1000 as its duplicate', () => {
    const ev1000 = deepFreeze(sameCall('EV-1000', ' tst 0042 7781 ', ['RF-04']));
    const ev999 = deepFreeze(sameCall('EV-999', 'TST-0042-7781', ['RF-04']));
    expect(callIdentityKey(countedVersion(ev1000))).toEqual(callIdentityKey(countedVersion(ev999)));
    const { groups } = deriveOccurrences([ev1000, ev999]);
    expect(groups.get(KEY(CN_A, 'RF-04'))).toEqual([
      occurrence({ evaluationId: 'EV-999', duplicateEvaluationIds: ['EV-1000'], encounterLocal: '2026-09-17T13:05' }),
    ]);
  });

  // @spec RECUR-OCC-007, RECUR-OCC-008
  it('lists the other evaluations of the call in ascending number order (EV-12 before EV-100) behind the lowest, EV-9', () => {
    const evaluations = [
      sameCall('EV-100', 'TST-0042-7781', ['RF-04']),
      sameCall('EV-12', 'tst-0042-7781', ['RF-04']),
      sameCall('EV-9', 'TST 0042 7781', ['RF-04']),
    ].map(deepFreeze);
    const group = deriveOccurrences(evaluations).groups.get(KEY(CN_A, 'RF-04'));
    expect(group).toHaveLength(1);
    expect(group[0].evaluationId).toBe('EV-9');
    expect(group[0].duplicateEvaluationIds).toEqual(['EV-12', 'EV-100']);
  });

  // @spec RECUR-OCC-008
  it('lists only evaluations of the call that carry the flag, and leaves the list empty otherwise', () => {
    const evaluations = [sameCall('EV-999', 'TST-0042-7781', ['RF-04']), sameCall('EV-1000', 'TST-0042-7781', ['RF-04', 'RF-07'])].map(deepFreeze);
    const { groups } = deriveOccurrences(evaluations);
    expect(groups.get(KEY(CN_A, 'RF-04')).map((o) => [o.evaluationId, o.duplicateEvaluationIds])).toEqual([['EV-999', ['EV-1000']]]);
    expect(groups.get(KEY(CN_A, 'RF-07')).map((o) => [o.evaluationId, o.duplicateEvaluationIds])).toEqual([['EV-1000', []]]);
  });

  // @spec RECUR-OCC-006, RECUR-COUNT-003
  it('does not treat an evaluation of the call that does not count as a duplicate', () => {
    const returned = evaluationRecord({
      id: 'EV-999',
      status: 'returned',
      versions: [versionContent({ mrn: 'TST-0042-7781', encounterLocal: '2026-09-17T13:05', flags: ['RF-04'] })],
      counted: false,
      validatedVersionNumber: 1,
    });
    const counted = sameCall('EV-1000', 'TST-0042-7781', ['RF-04']);
    const group = deriveOccurrences([returned, counted].map(deepFreeze)).groups.get(KEY(CN_A, 'RF-04'));
    expect(group.map((o) => [o.evaluationId, o.duplicateEvaluationIds])).toEqual([['EV-1000', []]]);
  });

  // @spec RECUR-OCC-006
  it('keeps separate occurrences for a different MRN in the same minute and for the same MRN one minute later', () => {
    const evaluations = [
      sameCall('EV-501', 'TST-0042-7781', ['RF-04']),
      sameCall('EV-502', 'TST-0042-7782', ['RF-04']),
      sameCall('EV-503', 'TST-0042-7781', ['RF-04'], { encounterLocal: '2026-09-17T13:06' }),
    ].map(deepFreeze);
    const group = deriveOccurrences(evaluations).groups.get(KEY(CN_A, 'RF-04'));
    expect(group.map((o) => [o.evaluationId, o.duplicateEvaluationIds])).toEqual([
      ['EV-501', []],
      ['EV-502', []],
      ['EV-503', []],
    ]);
  });

  // @spec RECUR-OCC-009, RECUR-OCC-012
  it("takes the occurrence's flag snapshot from the representative, not from a duplicate", () => {
    const representative = sameCall('EV-999', 'TST-0042-7781', ['RF-04']);
    const duplicate = sameCall('EV-1000', 'TST-0042-7781', {
      'RF-04': flagSnapshot('RF-04', { severity: 'critical', nameSnapshot: 'Follow-up booking missed (renamed)' }),
    });
    const [only] = deriveOccurrences([duplicate, representative].map(deepFreeze)).groups.get(KEY(CN_A, 'RF-04'));
    expect(only.evaluationId).toBe('EV-999');
    expect(only.severitySnapshot).toBe('high');
    expect(only.flagNameSnapshot).toBe('Missed follow-up booking');
    expect(only.encounterAtIso).toBe('2026-09-17T17:05:00.000Z');
  });

  // @spec RECUR-OCC-009, RECUR-OCC-010
  it("takes the occurrence's encounter instant from the representative when a duplicate was frozen under another timezone", () => {
    const representative = sameCall('EV-999', 'TST-0042-7781', ['RF-04']);
    const duplicate = sameCall('EV-1000', 'TST-0042-7781', ['RF-04'], {
      timezone: 'America/Chicago',
      encounterAtIso: '2026-09-17T18:05:00.000Z',
    });
    const [only, ...rest] = deriveOccurrences([duplicate, representative].map(deepFreeze)).groups.get(KEY(CN_A, 'RF-04'));
    expect(rest).toEqual([]);
    expect(only.evaluationId).toBe('EV-999');
    expect(only.duplicateEvaluationIds).toEqual(['EV-1000']);
    expect(only.encounterAtIso).toBe('2026-09-17T17:05:00.000Z');
  });
});

// ---------------------------------------------------------------------------

describe('deriveOccurrences: occurrence fields', () => {
  // @spec RECUR-OCC-009, RECUR-OCC-010, RECUR-OCC-011, RECUR-OCC-012, RECUR-OCC-013
  it('stores exactly the seven occurrence fields, with the UTC instant and the New York local date', () => {
    // 2026-10-01 22:15 in New York is 2026-10-02T02:15Z: the local date stays 2026-10-01.
    const evaluation = deepFreeze(countedEvaluation({ id: 'EV-601', mrn: 'TST-0601-0001', encounterLocal: '2026-10-01T22:15', flags: ['RF-04'] }));
    const [only] = deriveOccurrences([evaluation]).groups.get(KEY(CN_A, 'RF-04'));
    expect(only).toEqual({
      evaluationId: 'EV-601',
      duplicateEvaluationIds: [],
      encounterAtIso: '2026-10-02T02:15:00.000Z',
      encounterLocalDate: '2026-10-01',
      severitySnapshot: 'high',
      flagKind: 'red_flag',
      flagNameSnapshot: 'Missed follow-up booking',
    });
  });

  // @spec RECUR-OCC-013
  it('stores neither the counted version number nor the validation time', () => {
    const evaluation = deepFreeze(
      evaluationRecord({
        id: 'EV-602',
        versions: [versionContent({ mrn: 'TST-0602-0001', flags: ['RF-07'] }), versionContent({ mrn: 'TST-0602-0001', flags: ['RF-07'] })],
        validatedVersionNumber: 2,
      }),
    );
    const [only] = deriveOccurrences([evaluation]).groups.get(KEY(CN_A, 'RF-07'));
    expect(Object.keys(only).sort()).toEqual([
      'duplicateEvaluationIds',
      'encounterAtIso',
      'encounterLocalDate',
      'evaluationId',
      'flagKind',
      'flagNameSnapshot',
      'severitySnapshot',
    ]);
    expect(JSON.stringify(only)).not.toContain('2026-09-22T16:00:00.000Z');
  });

  // @spec RECUR-OCC-013
  it('derives equal occurrences when an evaluation is re-validated with unchanged content at a later version and time', () => {
    const content = versionContent({ mrn: 'TST-0603-0001', encounterLocal: '2026-09-21T08:45', flags: ['RF-04', 'CF-01'] });
    const first = evaluationRecord({ id: 'EV-603', versions: [content], validatedVersionNumber: 1 });
    const revalidated = evaluationRecord({
      id: 'EV-603',
      versions: [content, versionRecord(2, { reasonKey: 'admin_reopened', content: structuredClone(content) })],
      validatedVersionNumber: 2,
    });
    revalidated.validation.validatedAtIso = '2026-09-30T19:00:00.000Z';
    const a = deriveOccurrences([deepFreeze(first)]);
    const b = deriveOccurrences([deepFreeze(revalidated)]);
    expect(sortedKeys(b.groups)).toEqual(sortedKeys(a.groups));
    for (const key of a.groups.keys()) expect(b.groups.get(key)).toEqual(a.groups.get(key));
  });

  // @spec RECUR-OCC-010
  it('uses the corrected encounter of the counted version after an encounter correction', () => {
    const evaluation = deepFreeze(
      evaluationRecord({
        id: 'EV-604',
        versions: [
          versionContent({ mrn: 'TST-0604-0001', encounterLocal: '2026-09-03T10:00', flags: ['RF-04'] }),
          versionContent({ mrn: 'TST-0604-0001', encounterLocal: '2026-09-05T15:45', flags: ['RF-04'] }),
        ],
        validatedVersionNumber: 2,
      }),
    );
    const [only] = deriveOccurrences([evaluation]).groups.get(KEY(CN_A, 'RF-04'));
    expect(only.encounterAtIso).toBe('2026-09-05T19:45:00.000Z');
    expect(only.encounterLocalDate).toBe('2026-09-05');
  });

  // @spec RECUR-OCC-011
  it('takes the local date in the timezone recorded with the encounter (America/Chicago 23:30 is 04:30Z the next day)', () => {
    const evaluation = deepFreeze(
      countedEvaluation({
        id: 'EV-605',
        mrn: 'TST-0605-0001',
        encounterLocal: '2026-10-01T23:30',
        timezone: 'America/Chicago',
        encounterAtIso: '2026-10-02T04:30:00.000Z',
        flags: ['RF-07'],
      }),
    );
    const [only] = deriveOccurrences([evaluation]).groups.get(KEY(CN_A, 'RF-07'));
    expect(only.encounterAtIso).toBe('2026-10-02T04:30:00.000Z');
    expect(only.encounterLocalDate).toBe('2026-10-01');
  });
});

// ---------------------------------------------------------------------------

describe('deriveOccurrences: ordering and the newest occurrence', () => {
  // @spec RECUR-OCC-015, RECUR-OCC-016
  it('orders EV-999 before EV-1000 at the same encounter instant, whatever the input order', () => {
    const evaluations = [
      countedEvaluation({ id: 'EV-1000', mrn: 'TST-0700-0002', encounterLocal: '2026-09-17T13:05', flags: ['RF-04'] }),
      countedEvaluation({ id: 'EV-999', mrn: 'TST-0700-0001', encounterLocal: '2026-09-17T13:05', flags: ['RF-04'] }),
    ].map(deepFreeze);
    expect(idsOf(deriveOccurrences(evaluations).groups.get(KEY(CN_A, 'RF-04')))).toEqual(['EV-999', 'EV-1000']);
  });

  // @spec RECUR-OCC-015
  it('orders by encounterAtIso first, then by evaluation number', () => {
    const evaluations = [
      countedEvaluation({ id: 'EV-7', mrn: 'TST-0701-0001', encounterLocal: '2026-09-20T09:00', flags: ['RF-04'] }),
      countedEvaluation({ id: 'EV-1000', mrn: 'TST-0701-0002', encounterLocal: '2026-09-02T09:00', flags: ['RF-04'] }),
      countedEvaluation({ id: 'EV-30', mrn: 'TST-0701-0003', encounterLocal: '2026-09-10T09:00', flags: ['RF-04'] }),
      countedEvaluation({ id: 'EV-8', mrn: 'TST-0701-0004', encounterLocal: '2026-09-10T09:00', flags: ['RF-04'] }),
    ].map(deepFreeze);
    expect(idsOf(deriveOccurrences(evaluations).groups.get(KEY(CN_A, 'RF-04')))).toEqual(['EV-1000', 'EV-8', 'EV-30', 'EV-7']);
  });

  // @spec RECUR-OCC-016
  it('orders by the full-precision instant, not by the display date: on one day 09:00 (EV-60) precedes 16:00 (EV-50)', () => {
    const evaluations = [
      countedEvaluation({ id: 'EV-50', mrn: 'TST-0702-0001', encounterLocal: '2026-09-10T16:00', flags: ['RF-04'] }),
      countedEvaluation({ id: 'EV-60', mrn: 'TST-0702-0002', encounterLocal: '2026-09-10T09:00', flags: ['RF-04'] }),
    ].map(deepFreeze);
    const group = deriveOccurrences(evaluations).groups.get(KEY(CN_A, 'RF-04'));
    expect(idsOf(group)).toEqual(['EV-60', 'EV-50']);
    expect(group.map((o) => o.encounterAtIso)).toEqual(['2026-09-10T13:00:00.000Z', '2026-09-10T20:00:00.000Z']);
  });

  // @spec RECUR-OCC-017, RECUR-OCC-018, RECUR-TIER-010
  it('makes the last occurrence the newest, so a newer high after an older critical gives targeted_coaching', () => {
    const evaluations = [
      countedEvaluation({
        id: 'EV-711',
        mrn: 'TST-0711-0001',
        encounterLocal: '2026-09-01T09:00',
        flags: { 'RF-04': flagSnapshot('RF-04', { severity: 'critical', nameSnapshot: 'Missed follow-up booking (earlier name)' }) },
      }),
      countedEvaluation({ id: 'EV-712', mrn: 'TST-0712-0001', encounterLocal: '2026-09-08T09:00', flags: ['RF-04'] }),
    ].map(deepFreeze);
    const group = deriveOccurrences(evaluations).groups.get(KEY(CN_A, 'RF-04'));
    const newest = group[group.length - 1];
    expect(newest.evaluationId).toBe('EV-712');
    expect([newest.severitySnapshot, newest.flagKind, newest.flagNameSnapshot]).toEqual(['high', 'red_flag', 'Missed follow-up booking']);
    expect(requiredActionFor(group.length, newest.severitySnapshot, DEFAULT_REVISION)).toBe('targeted_coaching');
  });

  // @spec RECUR-OCC-017, RECUR-OCC-018, RECUR-TIER-010
  it('makes a newer critical after an older high the newest, giving immediate_leadership under the default policy', () => {
    const evaluations = [
      countedEvaluation({
        id: 'EV-722',
        mrn: 'TST-0722-0001',
        encounterLocal: '2026-09-08T09:00',
        flags: { 'RF-04': flagSnapshot('RF-04', { severity: 'critical', nameSnapshot: 'Missed follow-up booking (critical)' }) },
      }),
      countedEvaluation({ id: 'EV-721', mrn: 'TST-0721-0001', encounterLocal: '2026-09-01T09:00', flags: ['RF-04'] }),
    ].map(deepFreeze);
    const group = deriveOccurrences(evaluations).groups.get(KEY(CN_A, 'RF-04'));
    const newest = group[group.length - 1];
    expect(idsOf(group)).toEqual(['EV-721', 'EV-722']);
    expect([newest.severitySnapshot, newest.flagNameSnapshot]).toEqual(['critical', 'Missed follow-up booking (critical)']);
    expect(requiredActionFor(group.length, newest.severitySnapshot, DEFAULT_REVISION)).toBe('immediate_leadership');
  });
});

// ---------------------------------------------------------------------------

describe('deriveOccurrences: unplaceable counted versions', () => {
  const placeable = () => countedEvaluation({ id: 'EV-800', mrn: 'TST-0800-0001', flags: ['RF-04'] });

  function expectNoNullKey(groups) {
    for (const key of groups.keys()) {
      expect(key).not.toMatch(/null|undefined/);
      expect(key.split('|').every((part) => part.length > 0)).toBe(true);
    }
  }

  // @spec RECUR-OCC-019, RECUR-OCC-003
  it('lists a counted version with no Care Navigator as missing_care_navigator and groups it nowhere, never by name', () => {
    const missing = countedEvaluation({ id: 'EV-801', careNavigatorId: null, careNavigatorNameSnapshot: 'Test Navigator One', mrn: 'TST-0801-0001', flags: ['RF-04'] });
    const result = deriveOccurrences([missing, placeable()].map(deepFreeze));
    expect(sortedKeys(result.groups)).toEqual([KEY(CN_A, 'RF-04')]);
    expect(idsOf(result.groups.get(KEY(CN_A, 'RF-04')))).toEqual(['EV-800']);
    expect(unplaceableOf(result)).toEqual([{ evaluationId: 'EV-801', flagCode: 'RF-04', reason: 'missing_care_navigator' }]);
    expectNoNullKey(result.groups);
  });

  // @spec RECUR-OCC-020
  it('lists a counted version that names no program as unknown_program and groups it nowhere', () => {
    const noProgram = evaluationRecord({
      id: 'EV-802',
      versionProgramCode: null,
      versions: [versionContent({ mrn: 'TST-0802-0001', flags: ['RF-07'] })],
    });
    const result = deriveOccurrences([noProgram, placeable()].map(deepFreeze));
    expect(sortedKeys(result.groups)).toEqual([KEY(CN_A, 'RF-04')]);
    expect(unplaceableOf(result)).toEqual([{ evaluationId: 'EV-802', flagCode: 'RF-07', reason: 'unknown_program' }]);
    expectNoNullKey(result.groups);
  });

  // @spec RECUR-OCC-021
  it('lists a counted version with no encounter instant as missing_encounter and groups it nowhere', () => {
    const noEncounter = countedEvaluation({ id: 'EV-803', mrn: 'TST-0803-0001', encounterAtIso: null, flags: ['CF-01'] });
    const result = deriveOccurrences([noEncounter, placeable()].map(deepFreeze));
    expect(sortedKeys(result.groups)).toEqual([KEY(CN_A, 'RF-04')]);
    expect(unplaceableOf(result)).toEqual([{ evaluationId: 'EV-803', flagCode: 'CF-01', reason: 'missing_encounter' }]);
  });

  // @spec RECUR-OCC-022, RECUR-OCC-023
  it('excludes the whole version when one flag lacks its severity snapshot, with one incomplete_flag_snapshot entry per flag', () => {
    const incomplete = countedEvaluation({
      id: 'EV-804',
      mrn: 'TST-0804-0001',
      flags: { 'RF-04': flagSnapshot('RF-04'), 'RF-07': withoutKey(flagSnapshot('RF-07'), 'severity') },
    });
    const result = deriveOccurrences([deepFreeze(incomplete)]);
    expect(result.groups.size).toBe(0);
    expect(unplaceableOf(result)).toEqual([
      { evaluationId: 'EV-804', flagCode: 'RF-04', reason: 'incomplete_flag_snapshot' },
      { evaluationId: 'EV-804', flagCode: 'RF-07', reason: 'incomplete_flag_snapshot' },
    ]);
  });

  // @spec RECUR-OCC-022
  it('treats a missing kind snapshot and a flag entry with no code as incomplete_flag_snapshot', () => {
    const noKind = countedEvaluation({ id: 'EV-805', mrn: 'TST-0805-0001', flags: { 'CF-01': flagSnapshot('CF-01', { kind: null }) } });
    const noCode = countedEvaluation({ id: 'EV-806', mrn: 'TST-0806-0001', flags: { '': flagSnapshot('RF-04') } });
    const result = deriveOccurrences([noKind, noCode, placeable()].map(deepFreeze));
    expect(sortedKeys(result.groups)).toEqual([KEY(CN_A, 'RF-04')]);
    expect(idsOf(result.groups.get(KEY(CN_A, 'RF-04')))).toEqual(['EV-800']);
    expect(result.unplaceable.map((u) => [u.evaluationId, u.reason]).sort()).toEqual([
      ['EV-805', 'incomplete_flag_snapshot'],
      ['EV-806', 'incomplete_flag_snapshot'],
    ]);
  });

  // @spec RECUR-OCC-023
  it('gives one entry per evaluation and flag, each with exactly one reason', () => {
    const twoFlags = countedEvaluation({ id: 'EV-807', careNavigatorId: null, mrn: 'TST-0807-0001', flags: ['RF-04', 'CF-01'] });
    const twoDefects = countedEvaluation({ id: 'EV-808', careNavigatorId: null, encounterAtIso: null, mrn: 'TST-0808-0001', flags: ['RF-07'] });
    const result = deriveOccurrences([twoFlags, twoDefects].map(deepFreeze));
    expect(result.groups.size).toBe(0);
    expect(result.unplaceable).toHaveLength(3);
    const entries = unplaceableOf(result);
    expect(entries.slice(0, 2)).toEqual([
      { evaluationId: 'EV-807', flagCode: 'CF-01', reason: 'missing_care_navigator' },
      { evaluationId: 'EV-807', flagCode: 'RF-04', reason: 'missing_care_navigator' },
    ]);
    expect([entries[2].evaluationId, entries[2].flagCode]).toEqual(['EV-808', 'RF-07']);
    expect(['missing_care_navigator', 'missing_encounter']).toContain(entries[2].reason);
    for (const entry of result.unplaceable) expect(typeof entry.reason).toBe('string');
  });

  // @spec RECUR-OCC-024, RECUR-COUNT-010
  it('never falls back to a flag definition for a missing severity snapshot', () => {
    // The frozen definition and the working copy both say high; the counted snapshot has none.
    const evaluation = evaluationRecord({
      id: 'EV-809',
      versions: [versionContent({ mrn: 'TST-0809-0001', flags: { 'RF-04': flagSnapshot('RF-04', { severity: null }) } })],
      workingContent: versionContent({ mrn: 'TST-0809-0001', flags: ['RF-04'] }),
    });
    const result = deriveOccurrences([deepFreeze(evaluation)]);
    expect(result.groups.size).toBe(0);
    expect(unplaceableOf(result)).toEqual([{ evaluationId: 'EV-809', flagCode: 'RF-04', reason: 'incomplete_flag_snapshot' }]);
  });
});

// ---------------------------------------------------------------------------

describe('deriveOccurrences: purity', () => {
  // @spec RECUR-CORE-004
  it('changes no input and gives the same result under two different system times', () => {
    const evaluations = deepFreeze([
      countedEvaluation({ id: 'EV-901', mrn: 'TST-0901-0001', encounterLocal: '2026-09-02T09:00', flags: ['RF-04'] }),
      countedEvaluation({ id: 'EV-902', mrn: 'TST-0901-0001', encounterLocal: '2026-09-02T09:00', flags: ['RF-04'] }),
      countedEvaluation({ id: 'EV-903', careNavigatorId: null, mrn: 'TST-0903-0001', flags: ['RF-07'] }),
    ]);
    const before = structuredClone(evaluations);
    const runs = [];
    for (const iso of ['2001-03-04T05:06:07.000Z', '2031-12-30T23:59:59.000Z']) {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(iso));
      try {
        const { groups, unplaceable } = deriveOccurrences(evaluations);
        runs.push({ groups: [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)), unplaceable: unplaceableOf({ unplaceable }) });
      } finally {
        vi.useRealTimers();
      }
    }
    expect(runs[1]).toEqual(runs[0]);
    expect(runs[0].groups).toEqual([
      [KEY(CN_A, 'RF-04'), [occurrence({ evaluationId: 'EV-901', duplicateEvaluationIds: ['EV-902'], encounterLocal: '2026-09-02T09:00' })]],
    ]);
    expect(runs[0].unplaceable).toEqual([{ evaluationId: 'EV-903', flagCode: 'RF-07', reason: 'missing_care_navigator' }]);
    expect(evaluations).toEqual(before);
  });
});
