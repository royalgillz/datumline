// The configuration snapshot rules EVAL's record check enforces at
// transaction commit (sub-slice 10b, area B8), run over the shared domain
// module without a server: an evaluation write that stores a snapshot whose
// rubric weights do not total 100, a version whose results or selected
// flags disagree with its snapshot, a version whose classification the
// snapshot bands do not reproduce, or a change to a stored snapshot, has a
// commit-time problem, which the unit of work answers with
// `500 INTEGRITY_VIOLATION` (the commit-level half is
// tests/api/evaluations/correction-snapshot.test.js).
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md
// (Configuration Snapshot: "Invariants (checked by EVAL's record schema at
// commit; a violation is 500 INTEGRITY_VIOLATION)", rules 1 to 5) and
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (Record
// invariants: the record schema runs first, then the `eval_invariants`
// commit check `evaluationInvariantFindings(after, before)`; both failures
// are `500 INTEGRITY_VIOLATION`, the schema's as `details.invariant:
// "schema"`). A rule that compares with the stored record (rule 5) can only
// be the commit check, which receives `before`.
//
// Assumption where no design fixes the detail: the rules may live in
// `evaluationRecordSchema` or in `evaluationInvariantFindings` (the plan
// names the latter); a record "has a commit-time problem" when either
// reports one, and the finding code is not pinned. Every violating record
// below is built from a valid fixture that has no problem, changing only
// what the rule names, so a problem can come only from that rule. Versions
// change only in inserts (`before` null), because DATA's append-only rule
// already refuses any change to a stored version.
//
// Fixtures: tests/helpers/server/eval-invariant-cases.js (valid records per
// lifecycle state; the submitted content rates L1 4, L2 3, L3 3 under the
// snapshot rubrics L1 40, L2 30, L3 30: score 68, classification `high`) and
// tests/helpers/server/eval-domain-fixtures.js (the snapshot's offered flags
// CF-01, RF-04 and RF-07).
//
// Test data only: every record is fictional. Vitest project 'server' (node
// environment).

import { beforeEach, describe, expect, it } from 'vitest';

import { classifyScore } from '../../../src/domain/classification.js';
import { evaluationInvariantFindings, evaluationRecordSchema } from '../../../src/domain/schemas/evaluation.js';
import { validate } from '../../../src/domain/schemas/validate.js';
import { selectedFlag } from '../../helpers/server/eval-domain-fixtures.js';
import { edited, resetEvalRecordIds, VALID_FIXTURES } from '../../helpers/server/eval-invariant-cases.js';
import { testUlid } from '../../helpers/server/seeded-random.js';

/**
 * Every commit-time problem of `after` (stored over `before`, null for an
 * insert): the record schema's failing paths and the record check's
 * findings, as strings.
 */
function commitProblems(after, before = null) {
  const schemaPaths = Object.keys(validate(evaluationRecordSchema, after).fields ?? {}).map((path) => `schema:${path}`);
  const findings = evaluationInvariantFindings(after, before);
  for (const finding of findings) {
    expect(typeof finding.invariant).toBe('string');
    expect(typeof finding.message).toBe('string');
  }
  return [...schemaPaths, ...findings.map((f) => `${f.invariant}: ${f.message}`)];
}

/** Applies `edit` to the record's content and to every version's content (invariant 3 keeps them equal once submitted). */
function editAllContent(record, edit) {
  edit(record.content);
  for (const version of record.versions) edit(version.content);
}

/** Applies `edit` to the record's snapshot and to every version's copy. */
function editAllSnapshots(record, edit) {
  edit(record.configSnapshot);
  for (const version of record.versions) edit(version.configSnapshot);
}

/** The submitted fixture with RF-04 selected as the snapshot offers it, in content and in version 1. */
function submittedWithFlag() {
  return edited(VALID_FIXTURES.submitted(), (e) => editAllContent(e, (content) => (content.flags['RF-04'] = selectedFlag('RF-04', { evidenceTimestamp: '06:20' }))));
}

beforeEach(() => {
  resetEvalRecordIds();
});

describe('the baselines', () => {
  // @spec MDATA-SNAP-008, MDATA-SNAP-009, MDATA-SNAP-010, MDATA-SNAP-011, MDATA-SNAP-012, MDATA-SNAP-013
  it.each(Object.keys(VALID_FIXTURES))('the %s fixture has no commit-time problem, inserted or stored over itself', (name) => {
    const record = VALID_FIXTURES[name]();
    expect(commitProblems(record)).toEqual([]);
    expect(commitProblems(record, structuredClone(record))).toEqual([]);
  });

  // @spec MDATA-SNAP-011
  it('accepts a selected flag whose kind, severity and nameSnapshot equal its snapshot entry', () => {
    expect(commitProblems(submittedWithFlag())).toEqual([]);
  });

  // @spec MDATA-SNAP-012
  it('the fixture classification is the one the snapshot bands give its score', () => {
    const record = VALID_FIXTURES.submitted();
    expect(classifyScore(record.configSnapshot.classificationBands, record.versions[0].score)).toBe(record.versions[0].scoreClassification);
  });
});

describe('rule 1: the snapshot rubric weights total exactly 100', () => {
  // @spec MDATA-SNAP-008
  it.each([
    ['90', 20],
    ['110', 40],
  ])('reports a snapshot whose weights total %s, the results weightSnapshot kept equal to it', (_total, l3Weight) => {
    const record = edited(VALID_FIXTURES.submitted(), (e) => {
      editAllSnapshots(e, (snapshot) => (snapshot.rubrics.find((r) => r.code === 'L3').weight = l3Weight));
      editAllContent(e, (content) => (content.results.L3.weightSnapshot = l3Weight));
    });
    expect(commitProblems(record)).not.toEqual([]);
  });

  // @spec MDATA-SNAP-008
  it('reports a snapshot with one rubric weighted 99', () => {
    const record = edited(VALID_FIXTURES.submitted(), (e) => {
      editAllSnapshots(e, (snapshot) => {
        snapshot.rubrics = snapshot.rubrics.filter((r) => r.code === 'L1').map((r) => ({ ...r, weight: 99 }));
      });
      editAllContent(e, (content) => {
        content.results = { L1: { ...content.results.L1, weightSnapshot: 99 } };
      });
    });
    expect(commitProblems(record)).not.toEqual([]);
  });

  // @spec MDATA-SNAP-008
  it('accepts a snapshot reweighted to another split that still totals 100', () => {
    const record = edited(VALID_FIXTURES.submitted(), (e) => {
      const weights = { L1: 50, L2: 25, L3: 25 };
      editAllSnapshots(e, (snapshot) => snapshot.rubrics.forEach((r) => (r.weight = weights[r.code])));
      editAllContent(e, (content) => Object.entries(weights).forEach(([code, weight]) => (content.results[code].weightSnapshot = weight)));
    });
    expect(commitProblems(record)).toEqual([]);
  });
});

describe('rule 2: version results match the snapshot rubrics', () => {
  // @spec MDATA-SNAP-009
  it('reports a version whose results lack a snapshot rubric code', () => {
    const record = edited(VALID_FIXTURES.submitted(), (e) => editAllContent(e, (content) => delete content.results.L3));
    expect(commitProblems(record)).not.toEqual([]);
  });

  // @spec MDATA-SNAP-009
  it('reports a version whose results carry a code that is not in the snapshot', () => {
    const record = edited(VALID_FIXTURES.submitted(), (e) =>
      editAllContent(e, (content) => (content.results.L9 = { ...structuredClone(content.results.L3), nameSnapshot: 'Hold etiquette', weightSnapshot: 0 })),
    );
    expect(commitProblems(record)).not.toEqual([]);
  });

  // @spec MDATA-SNAP-009
  it('reports an earlier version whose results differ from its snapshot even when the latest version is right', () => {
    const record = edited(VALID_FIXTURES.closedAccepted(), (e) => {
      const v2 = structuredClone(e.versions[0]);
      Object.assign(v2, { id: `VER-${testUlid(9800)}`, versionNumber: 2, reasonKey: 'encounter_corrected' });
      delete e.versions[0].content.results.L2;
      e.versions.push(v2);
      e.currentVersionNumber = 2;
      e.content = structuredClone(v2.content);
      e.validation = { ...e.validation, validatedVersionNumber: 2 };
    });
    expect(commitProblems(record)).not.toEqual([]);
  });

  // @spec MDATA-SNAP-010
  it.each([
    ['nameSnapshot', (r) => (r.nameSnapshot = 'Greeting')],
    ['weightSnapshot', (r) => (r.weightSnapshot = 35)],
  ])('reports a result whose %s differs from the snapshot rubric', (_field, change) => {
    const record = edited(VALID_FIXTURES.submitted(), (e) => editAllContent(e, (content) => change(content.results.L1)));
    expect(commitProblems(record)).not.toEqual([]);
  });

  // @spec MDATA-SNAP-010
  it('reports results whose nameSnapshot is not the name the snapshot rubric holds', () => {
    const record = edited(VALID_FIXTURES.submitted(), (e) => {
      // The snapshot holds another L2 name than the one the results recorded.
      editAllSnapshots(e, (snapshot) => (snapshot.rubrics.find((r) => r.code === 'L2').name = 'Needs and next step'));
    });
    expect(commitProblems(record)).not.toEqual([]);
  });
});

describe('rule 3: selected flags match the snapshot offered flags', () => {
  // @spec MDATA-SNAP-011
  it('reports a selected flag code that the snapshot does not offer', () => {
    const record = edited(submittedWithFlag(), (e) =>
      editAllContent(e, (content) => (content.flags['RF-99'] = { ...structuredClone(content.flags['RF-04']), nameSnapshot: 'Not offered' })),
    );
    expect(commitProblems(record)).not.toEqual([]);
  });

  // @spec MDATA-SNAP-011
  it.each([
    ['kind', (f) => (f.kind = 'critical_failure')],
    ['severity', (f) => (f.severity = 'medium')],
    ['nameSnapshot', (f) => (f.nameSnapshot = 'Follow-up not booked')],
  ])('reports a selected flag whose %s differs from the snapshot entry', (_field, change) => {
    const record = edited(submittedWithFlag(), (e) => editAllContent(e, (content) => change(content.flags['RF-04'])));
    expect(commitProblems(record)).not.toEqual([]);
  });

  // @spec MDATA-SNAP-011
  it('reports a selected flag whose snapshot entry was dropped from offeredFlags', () => {
    const record = edited(submittedWithFlag(), (e) =>
      editAllSnapshots(e, (snapshot) => (snapshot.offeredFlags = snapshot.offeredFlags.filter((f) => f.code !== 'RF-04'))),
    );
    expect(commitProblems(record)).not.toEqual([]);
  });
});

describe('rule 4: the snapshot bands reproduce the version classification', () => {
  // @spec MDATA-SNAP-012
  it.each(['meets_standard', 'medium', 'critical'])('reports a version with score 68 classified %s under bands that give high', (key) => {
    const record = edited(VALID_FIXTURES.submitted(), (e) => (e.versions[0].scoreClassification = key));
    expect(commitProblems(record)).not.toEqual([]);
  });

  // @spec MDATA-SNAP-012
  it('reports a version whose snapshot bands moved so its stored classification no longer follows', () => {
    const bands = [
      { key: 'meets_standard', minScore: 90 },
      { key: 'medium', minScore: 80 },
      { key: 'high', minScore: 70 },
      { key: 'critical', minScore: 0 },
    ];
    expect(classifyScore(bands, 68)).toBe('critical');
    const record = edited(VALID_FIXTURES.submitted(), (e) => editAllSnapshots(e, (snapshot) => (snapshot.classificationBands = structuredClone(bands))));
    expect(commitProblems(record)).not.toEqual([]);
  });
});

describe('rule 5: a stored snapshot is never modified', () => {
  // @spec MDATA-SNAP-013
  it.each([
    ['organizationName', (s) => (s.organizationName = 'Another Organization')],
    ['configRevision', (s) => (s.configRevision = 'cfg-0000000000000000')],
    ['a rubric description', (s) => (s.rubrics[0].description = 'Reworded after submission.')],
    ['an offered flag severity', (s) => (s.offeredFlags.find((f) => f.code === 'RF-07').severity = 'high')],
    ['takenAtIso', (s) => (s.takenAtIso = '2026-10-03T15:12:00.000Z')],
  ])("reports a commit that changes the evaluation's stored snapshot %s", (_label, change) => {
    const before = VALID_FIXTURES.submitted();
    const after = edited(before, (e) => change(e.configSnapshot));
    expect(commitProblems(after, before)).not.toEqual([]);
  });

  // @spec MDATA-SNAP-013
  it('reports a commit that removes a stored snapshot', () => {
    const before = VALID_FIXTURES.closedAccepted();
    const after = edited(before, (e) => (e.configSnapshot = null));
    expect(commitProblems(after, before)).not.toEqual([]);
  });

  // @spec MDATA-SNAP-013
  it('accepts the commit that stores the first snapshot, and one that keeps a stored snapshot deep-equal', () => {
    const after = VALID_FIXTURES.submitted();
    expect(commitProblems(after, { ...structuredClone(after), configSnapshot: null })).toEqual([]);
    expect(commitProblems(after, edited(after, (e) => (e.configSnapshot = structuredClone(e.configSnapshot))))).toEqual([]);
  });
});
