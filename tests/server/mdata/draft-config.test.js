// @vitest-environment node
// Server tests for the draft configuration (sub-slice 2c):
// draftConfigFor(tx, programCode) from server/services/master-data.js, run
// inside repo.transact on a store seeded with master-data records.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md:
//   - Reads and Visibility, Draft configuration: the shape
//     { programCode, programName, programStatus, programRevision, complete,
//       configRevision, rubrics, classificationBands, offeredFlags,
//       careNavigators, encounterTypes }; rubrics in program order with
//     { rubricId, code, name, description, category, weight, ratingGuidance,
//       naCriteria, revision }; offered flags with { flagId, code, kind, name,
//     description, severity, relatedRubricCode, revision }; Care Navigators
//     Active, not deleted and assigned, as { careNavigatorId, name }; Active
//     encounter type entries in list order as { encounterTypeId, label };
//     `complete` false only for an Inactive program that fails the
//     completeness check;
//   - Data Model, Program: offeredFlags(programCode) is every flag that is
//     Active, not deleted and whose programCodes contains the code, ordered
//     critical_failure first and then by code, never stored on the program;
//     completeness (at least one rubric, every assigned rubric Active and not
//     deleted, weights total 100, valid bands, at least one Active encounter
//     type, at least one Active return reason);
//   - Server-side functions for other components: draftConfigFor returns the
//     draft configuration including configRevision;
//   - Configuration revision: the hash input and format.
//
// The Care Navigator list has no ordering rule in the design, so it is
// compared sorted by ID.
//
// Test data only: every name below is fictional.

import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { canonicalJson } from '../../../server/http/idempotency.js';
import { draftConfigFor } from '../../../server/services/master-data.js';
import { buildConfigSnapshot, formConfigFromSnapshot } from '../../../src/domain/configSnapshot.js';

import {
  buildCareNavigatorRecord,
  buildEncounterType,
  buildFlagRecord,
  buildHavenFixture,
  buildProgramRecord,
  DEFAULT_BANDS,
  HAVEN,
  OTHER,
  openMasterDataRepo,
  runRead,
} from '../../helpers/server/mdata-record-builders.js';

const DRAFT_CONFIG_KEYS = Object.freeze(
  [
    'programCode',
    'programName',
    'programStatus',
    'programRevision',
    'complete',
    'configRevision',
    'rubrics',
    'classificationBands',
    'offeredFlags',
    'careNavigators',
    'encounterTypes',
  ].sort(),
);

/** The configRevision of the standard HAVEN fixture, computed once from its hash input. */
const HAVEN_CONFIG_REVISION = 'cfg-6b6f0f94f4f5b824';

function expectedRevision(basis) {
  return `cfg-${createHash('sha256').update(canonicalJson(basis), 'utf8').digest('hex').slice(0, 16)}`;
}

async function draftOf(document, programCode = HAVEN) {
  const repo = await openMasterDataRepo(document);
  const { value, commit } = await runRead(repo, (tx) => draftConfigFor(tx, programCode));
  return { draft: value, commit, repo };
}

function byId(a, b) {
  return a.careNavigatorId.localeCompare(b.careNavigatorId);
}

function programIn(document, code) {
  return document.programs.find((p) => p.id === code);
}

describe('draftConfigFor(tx, programCode): shape', () => {
  // @spec MDATA-READ-017, MDATA-FN-003
  it('returns exactly the draft configuration keys with the program values and its configRevision', async () => {
    const fx = buildHavenFixture();
    const { draft, commit } = await draftOf(fx.document);

    expect(Object.keys(draft).sort()).toEqual(DRAFT_CONFIG_KEYS);
    expect(draft.programCode).toBe('HAVEN');
    expect(draft.programName).toBe('Haven');
    expect(draft.programStatus).toBe('active');
    expect(draft.programRevision).toBe(4);
    expect(draft.complete).toBe(true);
    expect(draft.classificationBands).toEqual([
      { key: 'meets_standard', minScore: 85 },
      { key: 'medium', minScore: 75 },
      { key: 'high', minScore: 65 },
      { key: 'critical', minScore: 0 },
    ]);
    expect(draft.configRevision).toBe(HAVEN_CONFIG_REVISION);
    expect(draft.configRevision).toBe(
      expectedRevision({
        programCode: 'HAVEN',
        rubrics: [
          { code: 'L3', weight: 50 },
          { code: 'L1', weight: 30 },
          { code: 'L2', weight: 20 },
        ],
        classificationBands: DEFAULT_BANDS,
        offeredFlags: [
          { code: 'CF-03', kind: 'critical_failure', severity: 'critical' },
          { code: 'RF-04', kind: 'red_flag', severity: 'critical' },
          { code: 'RF-07', kind: 'red_flag', severity: 'medium' },
        ],
      }),
    );
    // A read inside the transaction commits nothing.
    expect(commit).toBeNull();
  });

  // @spec MDATA-READ-018
  it('returns each rubric with its library fields, the program weight and its revision, in program order', async () => {
    const fx = buildHavenFixture();
    const { draft } = await draftOf(fx.document);
    const { l1, l2, l3 } = fx.rubrics;

    expect(draft.rubrics).toEqual([
      {
        rubricId: l3.id,
        code: 'L3',
        name: 'Call closure',
        description: l3.description,
        category: 'Communication',
        weight: 50,
        ratingGuidance: l3.ratingGuidance,
        naCriteria: l3.naCriteria,
        revision: 3,
      },
      {
        rubricId: l1.id,
        code: 'L1',
        name: 'Greeting and verification',
        description: l1.description,
        category: 'Communication',
        weight: 30,
        ratingGuidance: l1.ratingGuidance,
        naCriteria: l1.naCriteria,
        revision: 2,
      },
      {
        rubricId: l2.id,
        code: 'L2',
        name: 'Needs assessment',
        description: l2.description,
        category: 'Assessment',
        weight: 20,
        ratingGuidance: l2.ratingGuidance,
        naCriteria: '',
        revision: 1,
      },
    ]);
    expect(draft.rubrics[0].ratingGuidance).toEqual({
      1: 'Call closure: not attempted.',
      2: 'Call closure: attempted with major gaps.',
      3: 'Call closure: adequate.',
      4: 'Call closure: clear and complete.',
      5: 'Call closure: exemplary.',
    });
  });
});

describe('draftConfigFor: offered flags', () => {
  // @spec MDATA-PROG-018, MDATA-PROG-019, MDATA-READ-019
  it('offers CF-03, RF-04 and RF-07 in that order and leaves out the Inactive, soft-deleted and unassigned flags', async () => {
    const fx = buildHavenFixture();
    const { draft } = await draftOf(fx.document);
    const { cf03, rf04, rf07 } = fx.flags;

    expect(draft.offeredFlags).toEqual([
      { flagId: cf03.id, code: 'CF-03', kind: 'critical_failure', name: 'Privacy breach', description: cf03.description, severity: 'critical', relatedRubricCode: null, revision: 1 },
      { flagId: rf04.id, code: 'RF-04', kind: 'red_flag', name: 'Wrong referral', description: rf04.description, severity: 'critical', relatedRubricCode: null, revision: 1 },
      { flagId: rf07.id, code: 'RF-07', kind: 'red_flag', name: 'Missed callback', description: rf07.description, severity: 'medium', relatedRubricCode: 'L3', revision: 2 },
    ]);
    const codes = draft.offeredFlags.map((f) => f.code);
    expect(codes).not.toContain('RF-05'); // Inactive
    expect(codes).not.toContain('RF-06'); // soft-deleted
    expect(codes).not.toContain('RF-08'); // assigned to OTHER only
  });

  // @spec MDATA-PROG-019, MDATA-READ-019
  it('orders by kind before code: critical failures first even when a red flag code sorts earlier', async () => {
    const fx = buildHavenFixture();
    fx.document.flags.push(
      buildFlagRecord({ code: 'XC-01', kind: 'critical_failure', name: 'Consent not recorded', severity: 'critical' }),
      buildFlagRecord({ code: 'AA-02', kind: 'red_flag', name: 'Hold over two minutes', severity: 'medium' }),
    );
    const { draft } = await draftOf(fx.document);

    expect(draft.offeredFlags.map((f) => f.code)).toEqual(['CF-03', 'XC-01', 'AA-02', 'RF-04', 'RF-07']);
    expect(draft.offeredFlags.map((f) => f.kind)).toEqual(['critical_failure', 'critical_failure', 'red_flag', 'red_flag', 'red_flag']);
  });

  // @spec MDATA-PROG-018
  it('derives the set per program from flag.programCodes and never stores it on the program record', async () => {
    const fx = buildHavenFixture();
    const { draft, repo, commit } = await draftOf(fx.document, OTHER);

    // RF-04 is assigned to OTHER and HAVEN; RF-08 to OTHER only.
    expect(draft.offeredFlags.map((f) => f.code)).toEqual(['RF-04', 'RF-08']);
    expect(draft.configRevision).toBe('cfg-0a917eb30e010da1');
    expect(commit).toBeNull();

    for (const code of [HAVEN, OTHER]) {
      const stored = repo.get('programs', code);
      expect(stored).not.toHaveProperty('offeredFlags');
      expect(stored).not.toHaveProperty('flagCodes');
      expect(stored).toEqual(programIn(fx.document, code));
    }
  });

  // @spec MDATA-PROG-018
  it('offers a flag once its programCodes contain the program and it is Active and not deleted', async () => {
    const fx = buildHavenFixture();
    fx.document.flags.find((f) => f.code === 'RF-08').programCodes = [OTHER, HAVEN];
    fx.document.flags.find((f) => f.code === 'RF-05').status = 'active';
    const { draft } = await draftOf(fx.document);

    expect(draft.offeredFlags.map((f) => f.code)).toEqual(['CF-03', 'RF-04', 'RF-05', 'RF-07', 'RF-08']);
  });
});

describe('draftConfigFor: Care Navigators and encounter types', () => {
  // @spec MDATA-READ-020
  it('lists only Active, non-deleted Care Navigators assigned to the program, as { careNavigatorId, name }', async () => {
    const fx = buildHavenFixture();
    const { avery, blake, finley, emery } = fx.careNavigators;

    const haven = (await draftOf(fx.document, HAVEN)).draft;
    expect([...haven.careNavigators].sort(byId)).toEqual(
      [
        { careNavigatorId: avery.id, name: 'Avery Haven' },
        { careNavigatorId: blake.id, name: 'Blake Both' },
        { careNavigatorId: finley.id, name: 'Finley Haven' },
      ].sort(byId),
    );
    for (const entry of haven.careNavigators) expect(Object.keys(entry).sort()).toEqual(['careNavigatorId', 'name']);

    const other = (await draftOf(fx.document, OTHER)).draft;
    expect([...other.careNavigators].sort(byId)).toEqual(
      [
        { careNavigatorId: blake.id, name: 'Blake Both' },
        { careNavigatorId: emery.id, name: 'Emery Other' },
      ].sort(byId),
    );
  });

  // @spec MDATA-READ-020
  it('returns an empty list when every assigned Care Navigator is Inactive or soft-deleted', async () => {
    const fx = buildHavenFixture();
    fx.document.careNavigators = [
      buildCareNavigatorRecord({ name: 'Quinn Inactive', status: 'inactive' }),
      buildCareNavigatorRecord({ name: 'Riley Deleted', deleted: { atIso: '2026-10-05T14:00:00.000Z', byUserId: null, reason: 'Left the program.' } }),
    ];
    const { draft } = await draftOf(fx.document);
    expect(draft.careNavigators).toEqual([]);
  });

  // @spec MDATA-READ-021
  it('lists only Active encounter type entries, in list order, as { encounterTypeId, label }', async () => {
    const fx = buildHavenFixture();
    const { inbound, transfer } = fx.encounterTypes;
    const { draft } = await draftOf(fx.document);

    expect(draft.encounterTypes).toEqual([
      { encounterTypeId: inbound.id, label: 'Inbound call' },
      { encounterTypeId: transfer.id, label: 'Warm transfer' },
    ]);
  });

  // @spec MDATA-READ-021
  it('keeps the list order of the program record, not label order', async () => {
    const fx = buildHavenFixture();
    const zeta = buildEncounterType('Zeta callback');
    const alpha = buildEncounterType('Alpha outreach');
    programIn(fx.document, HAVEN).encounterTypes = [zeta, buildEncounterType('Beta paused', 'inactive'), alpha];
    const { draft } = await draftOf(fx.document);

    expect(draft.encounterTypes).toEqual([
      { encounterTypeId: zeta.id, label: 'Zeta callback' },
      { encounterTypeId: alpha.id, label: 'Alpha outreach' },
    ]);
  });
});

describe('draftConfigFor: complete', () => {
  /** Edits the HAVEN program of a fresh fixture and returns its draft. */
  async function completeFor(edit) {
    const fx = buildHavenFixture();
    const program = programIn(fx.document, HAVEN);
    edit(program, fx);
    const { draft } = await draftOf(fx.document);
    return draft;
  }

  // @spec MDATA-READ-022
  it('is true for an Active program', async () => {
    const draft = await completeFor(() => {});
    expect(draft.programStatus).toBe('active');
    expect(draft.complete).toBe(true);
  });

  // @spec MDATA-READ-022
  it('is true for an Inactive program that passes the completeness check', async () => {
    const draft = await completeFor((program) => {
      program.status = 'inactive';
    });
    expect(draft.programStatus).toBe('inactive');
    expect(draft.complete).toBe(true);
  });

  // Each case fails one clause of the completeness check (MDATA-PROG-014):
  // the draft configuration reports the program incomplete.
  // @spec MDATA-READ-022, MDATA-PROG-014
  it.each([
    {
      label: 'weights totalling 96',
      edit: (program) => {
        program.rubrics = [
          { rubricCode: 'L3', weight: 50 },
          { rubricCode: 'L1', weight: 46 },
        ];
      },
    },
    {
      label: 'no rubrics',
      edit: (program) => {
        program.rubrics = [];
      },
    },
    {
      label: 'an assigned Inactive rubric',
      edit: (program) => {
        program.rubrics = [
          { rubricCode: 'L3', weight: 50 },
          { rubricCode: 'L8', weight: 50 },
        ];
      },
    },
    {
      label: 'an assigned soft-deleted rubric',
      edit: (program) => {
        program.rubrics = [
          { rubricCode: 'L3', weight: 50 },
          { rubricCode: 'L9', weight: 50 },
        ];
      },
    },
    {
      label: 'no Active encounter type',
      edit: (program) => {
        program.encounterTypes = program.encounterTypes.map((e) => ({ ...e, status: 'inactive' }));
      },
    },
    {
      label: 'bands that are not strictly descending',
      edit: (program) => {
        program.classificationBands = [
          { key: 'meets_standard', minScore: 70 },
          { key: 'medium', minScore: 75 },
          { key: 'high', minScore: 65 },
          { key: 'critical', minScore: 0 },
        ];
      },
    },
    {
      label: 'no Active return reason',
      edit: (program) => {
        program.returnReasons = program.returnReasons.map((r) => ({ ...r, status: 'inactive' }));
      },
    },
  ])('is false for an Inactive program with $label', async ({ edit }) => {
    const draft = await completeFor((program, fx) => {
      program.status = 'inactive';
      edit(program, fx);
    });
    expect(draft.programStatus).toBe('inactive');
    expect(draft.complete).toBe(false);
  });

  // "Only for an Inactive program": an Active program reports complete even
  // when its stored configuration fails a completeness clause.
  // @spec MDATA-READ-022
  it.each([
    {
      label: 'weights totalling 96',
      edit: (program) => {
        program.rubrics = [
          { rubricCode: 'L3', weight: 50 },
          { rubricCode: 'L1', weight: 46 },
        ];
      },
    },
    {
      label: 'every return reason Inactive',
      edit: (program) => {
        program.returnReasons = program.returnReasons.map((r) => ({ ...r, status: 'inactive' }));
      },
    },
    {
      label: 'no Active encounter type',
      edit: (program) => {
        program.encounterTypes = program.encounterTypes.map((e) => ({ ...e, status: 'inactive' }));
      },
    },
  ])('is true for an Active program with $label', async ({ edit }) => {
    const draft = await completeFor((program) => {
      expect(program.status).toBe('active');
      edit(program);
    });
    expect(draft.programStatus).toBe('active');
    expect(draft.complete).toBe(true);
  });

  // @spec MDATA-READ-022, MDATA-FN-003
  it('still returns configRevision and the other parts for an incomplete Inactive program', async () => {
    const draft = await completeFor((program) => {
      program.status = 'inactive';
      program.encounterTypes = [];
    });
    expect(draft.complete).toBe(false);
    expect(draft.encounterTypes).toEqual([]);
    expect(draft.configRevision).toBe(HAVEN_CONFIG_REVISION);
    expect(draft.rubrics.map((r) => r.code)).toEqual(['L3', 'L1', 'L2']);
  });

  // @spec MDATA-READ-017
  it('reports the program revision and name of a newly built Inactive program', async () => {
    const fx = buildHavenFixture();
    fx.document.programs.push(
      buildProgramRecord('NEWPROG', {
        name: 'New Program',
        rubrics: [{ rubricCode: 'L4', weight: 100 }],
        encounterTypes: [buildEncounterType('Inbound call')],
        status: 'inactive',
        revision: 1,
      }),
    );
    const { draft } = await draftOf(fx.document, 'NEWPROG');
    expect(draft).toMatchObject({ programCode: 'NEWPROG', programName: 'New Program', programStatus: 'inactive', programRevision: 1, complete: true });
    expect(draft.offeredFlags).toEqual([]);
    expect(draft.careNavigators).toEqual([]);
  });
});

describe('the configuration snapshot built from the real draft configuration', () => {
  const TAKEN_AT_ISO = '2026-10-05T14:00:00.000Z';

  // The snapshot is built from draftConfigFor's own output, not from a
  // hand-written fixture, so the snapshot's rubric and flag identity is the
  // identity the draft configuration carries.
  // @spec MDATA-SNAP-005, MDATA-SNAP-006, MDATA-READ-018, MDATA-READ-019
  it('gives every snapshot rubric its library rubricId and every offered flag its flagId', async () => {
    const fx = buildHavenFixture();
    const { draft } = await draftOf(fx.document);
    const snapshot = buildConfigSnapshot(draft, 'CARE NETWORK', TAKEN_AT_ISO);
    const { l1, l2, l3 } = fx.rubrics;
    const { cf03, rf04, rf07 } = fx.flags;

    expect(snapshot.rubrics.map((r) => [r.code, r.rubricId])).toEqual([
      ['L3', l3.id],
      ['L1', l1.id],
      ['L2', l2.id],
    ]);
    for (const rubric of snapshot.rubrics) {
      expect(Object.keys(rubric).sort()).toEqual(['category', 'code', 'description', 'naCriteria', 'name', 'ratingGuidance', 'revision', 'rubricId', 'weight']);
      expect(rubric.rubricId).toMatch(/^RUB-[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
    }
    expect(snapshot.offeredFlags.map((f) => [f.code, f.flagId])).toEqual([
      ['CF-03', cf03.id],
      ['RF-04', rf04.id],
      ['RF-07', rf07.id],
    ]);
    for (const flag of snapshot.offeredFlags) {
      expect(Object.keys(flag).sort()).toEqual(['code', 'description', 'flagId', 'kind', 'name', 'relatedRubricCode', 'revision', 'severity']);
      expect(flag.flagId).toMatch(/^FLG-[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
    }
  });

  // @spec MDATA-SNAP-014, MDATA-READ-018, MDATA-READ-019
  it('formConfigFromSnapshot returns the rubric, band and offered-flag parts of draftConfigFor exactly, keys and values', async () => {
    const fx = buildHavenFixture();
    const { draft } = await draftOf(fx.document);
    const form = formConfigFromSnapshot(JSON.parse(JSON.stringify(buildConfigSnapshot(draft, 'CARE NETWORK', TAKEN_AT_ISO))));

    expect(form.rubrics).toEqual(draft.rubrics);
    expect(form.classificationBands).toEqual(draft.classificationBands);
    expect(form.offeredFlags).toEqual(draft.offeredFlags);
    for (const [i, rubric] of form.rubrics.entries()) expect(Object.keys(rubric).sort()).toEqual(Object.keys(draft.rubrics[i]).sort());
    for (const [i, flag] of form.offeredFlags.entries()) expect(Object.keys(flag).sort()).toEqual(Object.keys(draft.offeredFlags[i]).sort());
    expect(form.configRevision).toBe(draft.configRevision);
  });
});
