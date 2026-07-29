// @vitest-environment node
// Server tests for the configuration revision (sub-slice 2c):
// computeConfigRevision(tx, programCode) and the configRevision that
// draftConfigFor(tx, programCode) returns, from
// server/services/master-data.js, run inside repo.transact on stores seeded
// with master-data records.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md,
// Configuration Changes and Revisions, Configuration revision:
//   - configRevision is `cfg-` followed by the first 16 hexadecimal
//     characters of the SHA-256 of the canonical JSON of
//     { programCode, rubrics: [{ code, weight }], classificationBands,
//       offeredFlags: [{ code, kind, severity }] };
//   - it changes when a rubric is added, removed, reordered or reweighted,
//     when a band moves, or when a flag is offered, withdrawn, or changes
//     kind or severity;
//   - text-only edits do not change it;
//   - it is computed on read and never stored on master records.
// The canonical JSON is DATA's canonicalJson (data-platform design, Module
// Map: server/http/idempotency.js), computed here with node:crypto.
//
// The Module Map lists computeConfigRevision among MDATA's in-transaction
// functions; these tests call it as computeConfigRevision(tx, programCode),
// the same signature as draftConfigFor.
//
// Each variant is a fresh copy of the standard HAVEN fixture
// (mdata-record-builders.js) with one edit made to its seeded records.
//
// Test data only: every name below is fictional.

import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { canonicalJson } from '../../../server/http/idempotency.js';
import { computeConfigRevision, draftConfigFor } from '../../../server/services/master-data.js';

import {
  buildFlagRecord,
  buildHavenFixture,
  buildRubricRecord,
  DEFAULT_BANDS,
  HAVEN,
  MASTER_DATA_COLLECTIONS,
  OTHER,
  openMasterDataRepo,
  runRead,
} from '../../helpers/server/mdata-record-builders.js';

/** The configRevision of the unedited HAVEN fixture. */
const BASE_REVISION = 'cfg-6b6f0f94f4f5b824';

const BASE_RUBRICS = Object.freeze([
  { code: 'L3', weight: 50 },
  { code: 'L1', weight: 30 },
  { code: 'L2', weight: 20 },
]);

const BASE_OFFERED = Object.freeze([
  { code: 'CF-03', kind: 'critical_failure', severity: 'critical' },
  { code: 'RF-04', kind: 'red_flag', severity: 'critical' },
  { code: 'RF-07', kind: 'red_flag', severity: 'medium' },
]);

function expectedRevision({ programCode = HAVEN, rubrics = BASE_RUBRICS, classificationBands = DEFAULT_BANDS, offeredFlags = BASE_OFFERED } = {}) {
  const json = canonicalJson({ programCode, rubrics, classificationBands, offeredFlags });
  return `cfg-${createHash('sha256').update(json, 'utf8').digest('hex').slice(0, 16)}`;
}

/** Both revisions a transaction computes for one program: { computed, draft, commit }. */
async function revisionsOf(document, programCode = HAVEN) {
  const repo = await openMasterDataRepo(document);
  const { value, commit } = await runRead(repo, async (tx) => ({
    computed: await computeConfigRevision(tx, programCode),
    draft: (await draftConfigFor(tx, programCode)).configRevision,
  }));
  return { ...value, commit, repo };
}

/** A fresh fixture with `edit(document, fixture)` applied; resolves to the HAVEN revision (checked equal in both functions). */
async function revisionAfter(edit) {
  const fx = buildHavenFixture();
  edit(fx.document, fx);
  const { computed, draft } = await revisionsOf(fx.document);
  expect(draft).toBe(computed);
  return computed;
}

function program(document, code = HAVEN) {
  return document.programs.find((p) => p.id === code);
}

function flag(document, code) {
  return document.flags.find((f) => f.code === code);
}

function rubric(document, code) {
  return document.rubrics.find((r) => r.code === code);
}

describe('configRevision format and input', () => {
  // @spec MDATA-CFG-001, MDATA-FN-003
  it('is cfg- plus the first 16 hex characters of the SHA-256 of the canonical hash input', async () => {
    const fx = buildHavenFixture();
    const { computed, draft } = await revisionsOf(fx.document);

    expect(computed).toBe(BASE_REVISION);
    expect(computed).toBe(expectedRevision());
    expect(computed).toMatch(/^cfg-[0-9a-f]{16}$/);
    expect(draft).toBe(computed);
  });

  // @spec MDATA-CFG-001
  it('hashes the program code, so two programs with the same content differ', async () => {
    const fx = buildHavenFixture();
    const { computed: other } = await revisionsOf(fx.document, OTHER);

    expect(other).toBe('cfg-0a917eb30e010da1');
    expect(other).toBe(
      expectedRevision({
        programCode: OTHER,
        rubrics: [{ code: 'L4', weight: 100 }],
        offeredFlags: [
          { code: 'RF-04', kind: 'red_flag', severity: 'critical' },
          { code: 'RF-08', kind: 'red_flag', severity: 'high' },
        ],
      }),
    );

    const twin = buildHavenFixture();
    twin.document.programs.push({ ...structuredClone(program(twin.document)), id: 'TWIN', name: 'Twin of Haven' });
    for (const f of twin.document.flags) if (f.programCodes.includes(HAVEN)) f.programCodes = [...f.programCodes, 'TWIN'];
    const { computed: twinRevision } = await revisionsOf(twin.document, 'TWIN');
    expect(twinRevision).toBe(expectedRevision({ programCode: 'TWIN' }));
    expect(twinRevision).not.toBe(BASE_REVISION);
  });
});

describe('configRevision changes with the scoring configuration', () => {
  // @spec MDATA-CFG-002
  it.each([
    {
      label: 'a rubric is added',
      edit: (doc) => {
        program(doc).rubrics = [
          { rubricCode: 'L3', weight: 50 },
          { rubricCode: 'L1', weight: 30 },
          { rubricCode: 'L2', weight: 10 },
          { rubricCode: 'L4', weight: 10 },
        ];
      },
      rubrics: [
        { code: 'L3', weight: 50 },
        { code: 'L1', weight: 30 },
        { code: 'L2', weight: 10 },
        { code: 'L4', weight: 10 },
      ],
    },
    {
      label: 'a rubric is removed',
      edit: (doc) => {
        program(doc).rubrics = [
          { rubricCode: 'L3', weight: 50 },
          { rubricCode: 'L1', weight: 50 },
        ];
      },
      rubrics: [
        { code: 'L3', weight: 50 },
        { code: 'L1', weight: 50 },
      ],
    },
    {
      label: 'the rubrics are reordered',
      edit: (doc) => {
        program(doc).rubrics = [
          { rubricCode: 'L1', weight: 30 },
          { rubricCode: 'L3', weight: 50 },
          { rubricCode: 'L2', weight: 20 },
        ];
      },
      rubrics: [
        { code: 'L1', weight: 30 },
        { code: 'L3', weight: 50 },
        { code: 'L2', weight: 20 },
      ],
    },
    {
      label: 'a rubric is reweighted',
      edit: (doc) => {
        program(doc).rubrics = [
          { rubricCode: 'L3', weight: 40 },
          { rubricCode: 'L1', weight: 40 },
          { rubricCode: 'L2', weight: 20 },
        ];
      },
      rubrics: [
        { code: 'L3', weight: 40 },
        { code: 'L1', weight: 40 },
        { code: 'L2', weight: 20 },
      ],
    },
  ])('produces a different configRevision when $label', async ({ edit, rubrics }) => {
    const revision = await revisionAfter(edit);
    expect(revision).not.toBe(BASE_REVISION);
    expect(revision).toBe(expectedRevision({ rubrics }));
  });

  // @spec MDATA-CFG-002
  it('gives each rubric edit its own revision', async () => {
    const revisions = await Promise.all([
      revisionAfter((doc) => {
        program(doc).rubrics = [
          { rubricCode: 'L3', weight: 50 },
          { rubricCode: 'L1', weight: 50 },
        ];
      }),
      revisionAfter((doc) => {
        program(doc).rubrics = [
          { rubricCode: 'L1', weight: 30 },
          { rubricCode: 'L3', weight: 50 },
          { rubricCode: 'L2', weight: 20 },
        ];
      }),
      revisionAfter((doc) => {
        program(doc).rubrics = [
          { rubricCode: 'L3', weight: 40 },
          { rubricCode: 'L1', weight: 40 },
          { rubricCode: 'L2', weight: 20 },
        ];
      }),
    ]);
    expect(new Set([...revisions, BASE_REVISION]).size).toBe(4);
  });

  // @spec MDATA-CFG-003
  it.each([
    { label: 'meets_standard', index: 0, minScore: 90 },
    { label: 'medium', index: 1, minScore: 70 },
    { label: 'high', index: 2, minScore: 60 },
  ])('produces a different configRevision when the $label band minScore moves', async ({ index, minScore }) => {
    const bands = DEFAULT_BANDS.map((b) => ({ ...b }));
    bands[index].minScore = minScore;
    const revision = await revisionAfter((doc) => {
      program(doc).classificationBands = bands.map((b) => ({ ...b }));
    });
    expect(revision).not.toBe(BASE_REVISION);
    expect(revision).toBe(expectedRevision({ classificationBands: bands }));
  });

  // @spec MDATA-CFG-004
  it.each([
    {
      label: 'a new Active flag is assigned to the program',
      edit: (doc) => {
        doc.flags.push(buildFlagRecord({ code: 'RF-09', kind: 'red_flag', name: 'Late warm transfer', severity: 'high', programCodes: [HAVEN] }));
      },
      offered: [...BASE_OFFERED, { code: 'RF-09', kind: 'red_flag', severity: 'high' }],
    },
    {
      label: 'an existing flag gains the program in programCodes',
      edit: (doc) => {
        flag(doc, 'RF-08').programCodes = [OTHER, HAVEN];
      },
      offered: [...BASE_OFFERED, { code: 'RF-08', kind: 'red_flag', severity: 'high' }],
    },
    {
      label: 'an Inactive flag of the program is activated',
      edit: (doc) => {
        flag(doc, 'RF-05').status = 'active';
      },
      offered: [BASE_OFFERED[0], BASE_OFFERED[1], { code: 'RF-05', kind: 'red_flag', severity: 'high' }, BASE_OFFERED[2]],
    },
    {
      label: 'an offered flag loses the program from programCodes',
      edit: (doc) => {
        flag(doc, 'RF-04').programCodes = [OTHER];
      },
      offered: [BASE_OFFERED[0], BASE_OFFERED[2]],
    },
    {
      label: 'an offered flag is deactivated',
      edit: (doc) => {
        flag(doc, 'RF-07').status = 'inactive';
      },
      offered: [BASE_OFFERED[0], BASE_OFFERED[1]],
    },
    {
      label: 'an offered flag is soft-deleted',
      edit: (doc) => {
        flag(doc, 'CF-03').deleted = { atIso: '2026-10-05T14:00:00.000Z', byUserId: null, reason: 'Retired from the flag list.' };
      },
      offered: [BASE_OFFERED[1], BASE_OFFERED[2]],
    },
    {
      label: 'an offered flag changes kind',
      edit: (doc) => {
        flag(doc, 'RF-04').kind = 'critical_failure';
      },
      offered: [BASE_OFFERED[0], { code: 'RF-04', kind: 'critical_failure', severity: 'critical' }, BASE_OFFERED[2]],
    },
    {
      label: 'an offered flag changes severity',
      edit: (doc) => {
        flag(doc, 'RF-07').severity = 'high';
      },
      offered: [BASE_OFFERED[0], BASE_OFFERED[1], { code: 'RF-07', kind: 'red_flag', severity: 'high' }],
    },
  ])('produces a different configRevision when $label', async ({ edit, offered }) => {
    const revision = await revisionAfter(edit);
    expect(revision).not.toBe(BASE_REVISION);
    expect(revision).toBe(expectedRevision({ offeredFlags: offered }));
  });
});

describe('configRevision ignores text-only edits', () => {
  // @spec MDATA-CFG-005
  it.each([
    {
      label: 'the program name and description',
      edit: (doc) => {
        Object.assign(program(doc), { name: 'Haven Navigation', description: 'Renamed for the pilot review.', revision: 5, version: 2 });
      },
    },
    {
      label: 'an assigned rubric name and description',
      edit: (doc) => {
        Object.assign(rubric(doc, 'L3'), { name: 'Closing the call', description: 'How the call ends.', revision: 4, version: 2 });
      },
    },
    {
      label: 'an assigned rubric category',
      edit: (doc) => {
        Object.assign(rubric(doc, 'L1'), { category: 'Opening', revision: 3, version: 2 });
      },
    },
    {
      label: 'an assigned rubric rating guidance',
      edit: (doc) => {
        const r = rubric(doc, 'L2');
        Object.assign(r, { ratingGuidance: { ...r.ratingGuidance, 3: 'Needs assessment: covers the main needs.' }, revision: 2, version: 2 });
      },
    },
    {
      label: 'an assigned rubric N/A criteria',
      edit: (doc) => {
        Object.assign(rubric(doc, 'L2'), { naCriteria: 'Not applicable on a wrong-number call.', revision: 2, version: 2 });
      },
    },
    {
      label: 'an offered flag name and description',
      edit: (doc) => {
        Object.assign(flag(doc, 'RF-07'), { name: 'Callback not made', description: 'The promised callback did not happen.', revision: 3, version: 2 });
      },
    },
    {
      label: 'every text field at once',
      edit: (doc) => {
        Object.assign(program(doc), { name: 'Haven Renamed', description: 'Text only.' });
        for (const r of doc.rubrics) Object.assign(r, { name: `${r.name} (edited)`, description: 'Edited text.', category: 'Edited', naCriteria: 'Edited.' });
        for (const f of doc.flags) Object.assign(f, { name: `${f.name} (edited)`, description: 'Edited text.' });
      },
    },
  ])('keeps the configRevision when only $label change', async ({ edit }) => {
    const revision = await revisionAfter(edit);
    expect(revision).toBe(BASE_REVISION);
  });

  // @spec MDATA-CFG-005
  it('keeps the configRevision when an unassigned rubric is added to the library', async () => {
    const revision = await revisionAfter((doc) => {
      doc.rubrics.push(buildRubricRecord({ code: 'L11', name: 'Empathy statements' }));
    });
    expect(revision).toBe(BASE_REVISION);
  });
});

describe('configRevision is computed on read', () => {
  // @spec MDATA-CFG-006
  it('is never stored on a program, rubric or flag record and the read commits nothing', async () => {
    const fx = buildHavenFixture();
    const before = structuredClone(fx.document);
    const { computed, commit, repo } = await revisionsOf(fx.document);

    expect(computed).toBe(BASE_REVISION);
    expect(commit).toBeNull();
    expect(repo.storeRev()).toBe(0);
    for (const collection of MASTER_DATA_COLLECTIONS) {
      const records = repo.list(collection, { includeDeleted: true });
      expect(records).toEqual(before[collection]);
      for (const record of records) {
        expect(record).not.toHaveProperty('configRevision');
        expect(JSON.stringify(record)).not.toContain('cfg-');
      }
    }
  });

  // @spec MDATA-CFG-006
  it('recomputes from the stored records on every read, so an edited store gives the new value with no stored revision to update', async () => {
    const fx = buildHavenFixture();
    const first = await revisionsOf(fx.document);
    expect(first.computed).toBe(BASE_REVISION);

    flag(fx.document, 'RF-07').severity = 'high';
    const second = await revisionsOf(fx.document);
    expect(second.computed).toBe(expectedRevision({ offeredFlags: [BASE_OFFERED[0], BASE_OFFERED[1], { code: 'RF-07', kind: 'red_flag', severity: 'high' }] }));
    expect(second.computed).not.toBe(first.computed);
    expect(second.repo.get('programs', HAVEN)).not.toHaveProperty('configRevision');
  });
});
