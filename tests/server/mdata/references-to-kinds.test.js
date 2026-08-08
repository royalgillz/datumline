// @vitest-environment node
//
// Server tests for MDATA's `referencesTo(tx, entityType, id)` as slice 10
// completes it (sub-slice 10a, area A10): the `rubric`, `flag`,
// `careNavigator`, `encounterType` and `program` entity types beside the
// slice-5 `returnReason` and `snippet` types, answering `{ total, byKind }`
// with counts per referencing kind, counted across live and soft-deleted
// records, inside the caller's transaction, provided as `mdata.referencesTo`
// and never an endpoint (the endpoint probes are in
// tests/api/master-data/referential-refusals.test.js).
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md:
//   - Server-side functions for other components: `referencesTo(tx,
//     entityType, id)` answers `{ total, byKind }` with the counts per
//     referencing kind, counted across live and soft-deleted records except
//     the rubric's flags;
//   - Referential Rules: a rubric is referenced by program `rubrics`, flag
//     `relatedRubricCode`, and evaluation results and snapshots; a flag by
//     evaluation flag selections (draft content and versions), snapshot
//     `offeredFlags` and recurrence cases; a Care Navigator by evaluations
//     (`careNavigatorId` in content, in every version, and in
//     `careNavigatorCorrectionHistory`) and recurrence cases; an encounter
//     type entry by evaluations (`encounterTypeId` in content and versions,
//     including soft-deleted drafts); a program by evaluations, flags and
//     others;
//   - Decisions: an entity type the function does not count throws, so a
//     caller never reads an unchecked type as unreferenced.
//
// Module contract: server/services/master-data.js holds `referencesTo`;
// server/components/mdata.js provides it as `mdata.referencesTo`. The tests
// call it as a sibling would, through the registry's provided name, on a
// registry holding the real MDATA, EVAL and RECUR components (so any count
// MDATA reads through an EVAL or RECUR provided function is the real one);
// every other name they use gets a stub.
//
// The records live only in a stub transaction (list and get with the
// repository's real query matching, every write refused), so a count can
// only come from the transaction the caller passed: that is the proof the
// function runs inside the caller's transaction and writes nothing.
//
// The kinds per entity type are MDATA-FN-009's: `rubric` programs,
// non-deleted flags and evaluations; `flag` and `careNavigator` evaluations
// and recurrence cases; `encounterType` evaluations; `program` evaluations,
// flags, Care Navigators and users. An evaluation is counted once under
// `evaluations`, whichever of its parts (draft content, a version, a
// snapshot or the correction history) holds the reference, and no other
// kind appears.
//
// Assumptions where no design fixes the detail:
//   - `programs` counts the programs that assign a rubric (one per program),
//     `flags` the flags that name it in `relatedRubricCode` or that list a
//     program in `programCodes`, `recurrenceCases` the cases naming the Care
//     Navigator or flag code, and `evaluations` for a program the evaluation
//     records in it;
//   - the function may be synchronous or return a promise, so every call is
//     awaited.
//
// Test data only: every ID, name and code below is fictional.

import { describe, expect, it, vi } from 'vitest';

import { register as registerEval } from '../../../server/components/eval.js';
import { register as registerMdata } from '../../../server/components/mdata.js';
import { register as registerRecur } from '../../../server/components/recur.js';
import { createRegistry } from '../../../server/registry.js';
import { matchesQuery } from '../../../server/repo/catalog.js';

import {
  buildCareNavigatorRecord,
  buildEncounterType,
  buildFlagRecord,
  buildProgramRecord,
  buildRubricRecord,
  deletedMarker,
} from '../../helpers/server/mdata-record-builders.js';
import {
  CN_A,
  evaluationRecord,
  recurrenceCaseRecord,
  versionContent,
  versionRecord,
} from '../../helpers/server/recur-domain-fixtures.js';
import { testUlid } from '../../helpers/server/seeded-random.js';

// ---------------------------------------------------------------------------
// Registry

/** A registry holding the real MDATA, EVAL and RECUR components; every other used name is a stub. */
function assembledRegistry() {
  const registry = createRegistry();
  // EVAL declares its permissions with IAM while it registers.
  registry.forComponent('iam').provide('iam.declarePermissions', vi.fn());
  registerEval(registry.forComponent('eval'));
  registerRecur(registry.forComponent('recur'));
  registerMdata(registry.forComponent('mdata'));
  for (const { name } of registry.uses()) {
    if (!registry.provided(name)) registry.forComponent(name.split('.')[0]).provide(name, vi.fn());
  }
  registry.resolveUses([...new Set(['mdata', 'eval', 'recur', 'iam', ...registry.uses().map(({ name }) => name.split('.')[0])])]);
  return registry;
}

const referencesTo = (() => {
  let fn = null;
  return (...args) => {
    if (!fn) {
      fn = assembledRegistry().provided('mdata.referencesTo');
      expect(typeof fn).toBe('function');
    }
    return fn(...args);
  };
})();

// ---------------------------------------------------------------------------
// Fixture records

const CN = Object.freeze({
  draftOnly: `CN-${testUlid(7101)}`,
  earlierVersion: `CN-${testUlid(7102)}`,
  correctedAway: `CN-${testUlid(7103)}`,
  caseOnly: `CN-${testUlid(7104)}`,
  unreferenced: `CN-${testUlid(7105)}`,
});

const ENT = Object.freeze({
  draftOnly: buildEncounterType('Warm transfer').id,
  earlierVersion: buildEncounterType('Outbound follow-up').id,
  unreferenced: buildEncounterType('Walk-in').id,
});

const MARKER = deletedMarker('Draft created by mistake in a reference test.');

function offeredFlag(code, n) {
  return {
    flagId: `FLG-${testUlid(7200 + n)}`,
    code,
    revision: 1,
    kind: 'red_flag',
    name: `Offered flag ${code}`,
    description: `Offered flag ${code} (test definition).`,
    severity: 'high',
    relatedRubricCode: null,
  };
}

function snapshotRubric(code, n) {
  return { rubricId: `RUB-${testUlid(7300 + n)}`, code, name: `Rubric ${code}`, category: 'Communication', weight: 100, revision: 1 };
}

function selection(comment) {
  return { evidenceTimestamp: '02:10', comment, commentSnippet: null, kind: 'red_flag', severity: 'high', nameSnapshot: 'Test flag' };
}

/** A soft-deleted, never-submitted draft whose content is `content`. */
function deletedDraft(id, content, { programCode = 'HAVEN' } = {}) {
  return evaluationRecord({ id, programCode, status: 'draft', versions: [], counted: false, deleted: MARKER, workingContent: content });
}

/** A submitted evaluation with one version built from `content`, whose snapshot offers `offeredFlags` and lists `rubrics`. */
function submittedWith(id, content, { offeredFlags = [], rubrics = [], programCode = 'HAVEN' } = {}) {
  const version = versionRecord(1, { programCode, content, offeredFlags });
  version.configSnapshot.rubrics = rubrics;
  return evaluationRecord({ id, programCode, status: 'submitted', counted: false, versions: [version] });
}

const RECORDS = Object.freeze({
  programs: [
    buildProgramRecord('HAVEN', { status: 'active', rubrics: [{ rubricCode: 'L5', weight: 100 }] }),
    buildProgramRecord('SPARE', { status: 'inactive', rubrics: [{ rubricCode: 'L5', weight: 60 }, { rubricCode: 'L6', weight: 40 }] }),
    buildProgramRecord('NOVA', { status: 'active' }),
    buildProgramRecord('EMPTY', { status: 'inactive' }),
  ],
  rubrics: ['L4', 'L5', 'L6', 'L7', 'L8', 'L9', 'L10', 'L11'].map((code) => buildRubricRecord({ code, name: `Rubric ${code}` })),
  flags: [
    buildFlagRecord({ code: 'RF-60', relatedRubricCode: 'L7', programCodes: ['HAVEN'] }),
    buildFlagRecord({ code: 'RF-61', programCodes: ['NOVA', 'HAVEN'] }),
    ...['RF-51', 'RF-52', 'RF-53', 'RF-54', 'RF-55'].map((code) => buildFlagRecord({ code, programCodes: ['HAVEN'] })),
    // Rubric L11: named only by a soft-deleted flag, which is not counted.
    buildFlagRecord({ code: 'RF-62', relatedRubricCode: 'L11', programCodes: ['HAVEN'], deleted: MARKER }),
  ],
  careNavigators: [
    ...Object.values(CN).map((id) => buildCareNavigatorRecord({ id, name: `Navigator ${id.slice(-4)}`, programCodes: ['HAVEN'] })),
    // Program NOVA: one live and one soft-deleted Care Navigator.
    buildCareNavigatorRecord({ name: 'Navigator Nova Live', programCodes: ['NOVA'] }),
    buildCareNavigatorRecord({ name: 'Navigator Nova Deleted', programCodes: ['HAVEN', 'NOVA'], deleted: MARKER }),
  ],
  evaluations: [
    // Rubric L8: a result of a submitted evaluation (and its snapshot entry).
    submittedWith('EV-7001', { ...versionContent(), results: { L8: { rating: 4 } } }, { rubrics: [snapshotRubric('L8', 1)] }),
    // Rubric L9: a snapshot entry only.
    submittedWith('EV-7002', { ...versionContent(), results: {} }, { rubrics: [snapshotRubric('L9', 2)] }),
    // Rubric L10: a result in the content of a soft-deleted draft only.
    deletedDraft('EV-7003', { ...versionContent(), results: { L10: { rating: 3 } } }),
    // Flag RF-51: selected by a soft-deleted draft only.
    deletedDraft('EV-7004', { ...versionContent(), flags: { 'RF-51': selection('The callback was not scheduled.') } }),
    // Flag RF-52: selected in a version.
    submittedWith('EV-7005', { ...versionContent(), flags: { 'RF-52': selection('The referral went to the wrong line.') } }),
    // Flag RF-53: offered by a snapshot only.
    submittedWith('EV-7006', { ...versionContent(), flags: {} }, { offeredFlags: [offeredFlag('RF-53', 1)] }),
    // Care Navigator draftOnly and encounter type draftOnly: a soft-deleted draft only.
    deletedDraft('EV-7007', { ...versionContent({ careNavigatorId: CN.draftOnly }), encounterTypeId: ENT.draftOnly }),
    // Care Navigator earlierVersion and encounter type earlierVersion: version 1 only; version 2 and the content name others.
    evaluationRecord({
      id: 'EV-7008',
      status: 'submitted',
      counted: false,
      versions: [
        { ...versionContent({ careNavigatorId: CN.earlierVersion }), encounterTypeId: ENT.earlierVersion },
        versionContent({ careNavigatorId: CN_A }),
      ],
    }),
    // Care Navigator correctedAway: named only by the correction history.
    {
      ...evaluationRecord({ id: 'EV-7009', status: 'submitted', counted: false, versions: [versionContent({ careNavigatorId: CN_A })] }),
      careNavigatorCorrectionHistory: [
        {
          id: `CNC-${testUlid(7401)}`,
          fromCareNavigatorId: CN.correctedAway,
          fromNameSnapshot: 'Navigator Corrected Away',
          toCareNavigatorId: CN_A,
          toNameSnapshot: 'Test Navigator One',
          reason: 'The call log shows another Care Navigator took this call.',
          actorUserId: `USR-${testUlid(7402)}`,
          actorRole: 'qa_lead',
          workflowContext: 'correction',
          atIso: '2026-09-21T15:00:00.000Z',
          relatedVersionNumber: 1,
        },
      ],
    },
    // Program NOVA: one live evaluation and one soft-deleted draft.
    submittedWith('EV-7010', versionContent(), { programCode: 'NOVA' }),
    deletedDraft('EV-7011', versionContent(), { programCode: 'NOVA' }),
  ],
  recurrenceCases: [
    recurrenceCaseRecord({ careNavigatorId: CN.caseOnly, flagCode: 'RF-54', identityKey: `HAVEN|${CN.caseOnly}|RF-54` }),
  ],
  snippets: [],
  // Program NOVA: one user scoped to it.
  users: [{ id: `USR-${testUlid(7501)}`, programCodes: ['NOVA'] }],
});

/** A read-only stub transaction over the fixture records, with the repository's query matching. */
function stubTx(records = RECORDS) {
  const refuse = () => {
    throw new Error('A reference count must not write.');
  };
  const all = (collection) => records[collection] ?? [];
  return {
    list: vi.fn((collection, query) => all(collection).filter((r) => matchesQuery(r, query ?? {})).map((r) => structuredClone(r))),
    get: vi.fn((collection, id) => structuredClone(all(collection).find((r) => r.id === id) ?? null)),
    insert: refuse,
    update: refuse,
    delete: refuse,
    appendAudit: refuse,
  };
}

function expectWellFormed(result) {
  expect(Object.keys(result).sort()).toEqual(['byKind', 'total']);
  for (const [kind, n] of Object.entries(result.byKind)) {
    expect(Number.isInteger(n) && n >= 0, `byKind.${kind} must be a non-negative integer`).toBe(true);
  }
  expect(result.total).toBe(Object.values(result.byKind).reduce((sum, n) => sum + n, 0));
}

async function count(entityType, id, tx = stubTx()) {
  const result = await referencesTo(tx, entityType, id);
  expectWellFormed(result);
  return result;
}

// ---------------------------------------------------------------------------

describe('referencesTo(tx, "rubric", code)', () => {
  // @spec MDATA-FN-009
  it('counts every program that assigns the rubric, Active and Inactive, under byKind.programs', async () => {
    const both = await count('rubric', 'L5');
    expect(both.byKind.programs).toBe(2);
    expect(both.byKind.evaluations).toBe(0);

    const inactiveOnly = await count('rubric', 'L6');
    expect(inactiveOnly.byKind.programs).toBe(1);
    expect(inactiveOnly.total).toBe(1);
  });

  // @spec MDATA-FN-009
  it('counts a non-deleted flag naming the rubric in relatedRubricCode under byKind.flags', async () => {
    const result = await count('rubric', 'L7');
    expect(result.byKind.flags).toBe(1);
    expect(result.byKind.programs ?? 0).toBe(0);
    expect(result.total).toBe(1);
  });

  // @spec MDATA-FN-009
  it('does not count a soft-deleted flag naming the rubric in relatedRubricCode', async () => {
    const result = await count('rubric', 'L11');
    expect(result.byKind).toEqual({ programs: 0, flags: 0, evaluations: 0 });
    expect(result.total).toBe(0);
  });

  // EV-7001 holds L8 in both a result and a snapshot entry, and still counts once.
  // @spec MDATA-FN-009
  it('counts evaluation results and snapshot entries, including the content of a soft-deleted draft, once per evaluation', async () => {
    for (const code of ['L8', 'L9', 'L10']) {
      const result = await count('rubric', code);
      expect(result.byKind, `rubric ${code}`).toEqual({ programs: 0, flags: 0, evaluations: 1 });
      expect(result.total).toBe(1);
    }
  });

  // @spec MDATA-FN-009
  it('answers total 0 for a rubric nothing refers to', async () => {
    expect((await count('rubric', 'L4')).total).toBe(0);
  });
});

describe('referencesTo(tx, "flag", code)', () => {
  // @spec MDATA-FN-009
  it('counts a selection in a soft-deleted draft, a selection in a version and an offer in a snapshot', async () => {
    for (const code of ['RF-51', 'RF-52', 'RF-53']) {
      const result = await count('flag', code);
      expect(result.byKind, `flag ${code}`).toEqual({ evaluations: 1, recurrenceCases: 0 });
    }
  });

  // @spec MDATA-FN-009
  it('counts a recurrence case naming the flag code under byKind.recurrenceCases', async () => {
    const result = await count('flag', 'RF-54');
    expect(result.byKind).toEqual({ evaluations: 0, recurrenceCases: 1 });
    expect(result.total).toBe(1);
  });

  // @spec MDATA-FN-009
  it('answers total 0 for a flag nothing refers to', async () => {
    expect((await count('flag', 'RF-55')).total).toBe(0);
  });
});

describe('referencesTo(tx, "careNavigator", id)', () => {
  // @spec MDATA-FN-009
  it('counts the content of a soft-deleted draft, an earlier version and the correction history', async () => {
    for (const key of ['draftOnly', 'earlierVersion', 'correctedAway']) {
      const result = await count('careNavigator', CN[key]);
      expect(result.byKind, `Care Navigator ${key}`).toEqual({ evaluations: 1, recurrenceCases: 0 });
    }
  });

  // @spec MDATA-FN-009
  it('counts a recurrence case naming the Care Navigator under byKind.recurrenceCases', async () => {
    const result = await count('careNavigator', CN.caseOnly);
    expect(result.byKind).toEqual({ evaluations: 0, recurrenceCases: 1 });
    expect(result.total).toBe(1);
  });

  // @spec MDATA-FN-009
  it('answers total 0 for a Care Navigator nothing refers to', async () => {
    expect((await count('careNavigator', CN.unreferenced)).total).toBe(0);
  });
});

describe('referencesTo(tx, "encounterType", id)', () => {
  // @spec MDATA-FN-009
  it('counts an entry named by the content of a soft-deleted draft or by an earlier version only', async () => {
    for (const key of ['draftOnly', 'earlierVersion']) {
      const result = await count('encounterType', ENT[key]);
      expect(result.byKind, `encounter type ${key}`).toEqual({ evaluations: 1 });
    }
  });

  // @spec MDATA-FN-009
  it('answers total 0 for an entry nothing refers to', async () => {
    expect((await count('encounterType', ENT.unreferenced)).total).toBe(0);
  });
});

describe('referencesTo(tx, "program", programCode)', () => {
  // @spec MDATA-FN-009
  it('counts the evaluations, flags, Care Navigators and users that hold the program, live and soft-deleted', async () => {
    const result = await count('program', 'NOVA');
    expect(result.byKind).toEqual({ evaluations: 2, flags: 1, careNavigators: 2, users: 1 });
    expect(result.total).toBe(6);
  });

  // @spec MDATA-FN-009
  it('answers total 0 for a program nothing refers to', async () => {
    expect((await count('program', 'EMPTY')).total).toBe(0);
  });
});

describe('inside the caller transaction, and never for an uncounted type', () => {
  // @spec MDATA-FN-001, MDATA-FN-009
  it('reads only through the transaction it is given and writes nothing', async () => {
    const before = structuredClone(RECORDS);
    const tx = stubTx();
    for (const [entityType, id] of [
      ['rubric', 'L5'],
      ['flag', 'RF-54'],
      ['careNavigator', CN.caseOnly],
      ['encounterType', ENT.draftOnly],
      ['program', 'NOVA'],
    ]) {
      const result = await referencesTo(tx, entityType, id);
      expect(result.total, `${entityType} ${id}`).toBeGreaterThan(0);
    }
    expect(tx.list.mock.calls.length + tx.get.mock.calls.length).toBeGreaterThan(0);
    expect(RECORDS).toEqual(before);

    // The same IDs against an empty transaction count nothing: no count comes from anywhere but the tx.
    const empty = stubTx({});
    expect((await referencesTo(empty, 'rubric', 'L5')).total).toBe(0);
    expect((await referencesTo(empty, 'careNavigator', CN.caseOnly)).total).toBe(0);
  });

  // @spec MDATA-FN-009
  it('still throws for an entity type it does not count', async () => {
    await expect(Promise.resolve().then(() => referencesTo(stubTx(), 'widget', 'W-1'))).rejects.toThrow(/widget/);
  });
});
