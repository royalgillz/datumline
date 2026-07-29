// MDATA's configuration snapshot in the shared domain module
// (src/domain/configSnapshot.js): `buildConfigSnapshot(draftConfig,
// organizationName, takenAtIso)` and `formConfigFromSnapshot(configSnapshot)`.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md:
//   - Configuration Snapshot: the snapshot shape
//       { schemaVersion: 1, takenAtIso, configRevision,
//         program: { programCode, name, revision },
//         rubrics: [{ rubricId, code, revision, name, description, category,
//                     weight, ratingGuidance, naCriteria }],   // program order
//         classificationBands: [{ key, minScore }],
//         offeredFlags: [{ flagId, code, revision, kind, name, description,
//                          severity, relatedRubricCode }],
//         organizationName }
//     built by a pure function, self-contained, so the score, classification,
//     rubric labels and offered flags of any version are reproduced without
//     reading live master data; invariant 6 for formConfigFromSnapshot.
//   - Reads and Visibility, "Draft configuration": the input shape
//       { programCode, programName, programStatus, programRevision, complete,
//         configRevision, rubrics, classificationBands, offeredFlags,
//         careNavigators, encounterTypes }.
//   - Data Model, Program: labels, colors and tones are never stored.
// Module contract: data-platform design, Module Map (slice 2), shared domain
// module files (`configSnapshot.js`: `buildConfigSnapshot`,
// `formConfigFromSnapshot`, owner MDATA, sub-slice 2c), and the Shared Domain
// Module purity rules (no fs, fetch or environment; no argument-less
// `new Date()`, `Date.now()` or `Math.random()`; relative `.js` imports).
//
// Mapping assumed by these tests: snapshot `program.name` is the draft
// configuration's `programName` and `program.revision` its `programRevision`;
// each snapshot rubric and flag takes its `revision` from the draft entry.
//
// The draft configuration's rubrics carry `rubricId` and its offered flags
// `flagId` (MDATA-READ-018, 019), so the fixture below has the real draft
// shape, and formConfigFromSnapshot is required to return the draft entries
// unchanged ("the same shape as the draft configuration"), IDs included.
// tests/server/mdata/draft-config.test.js builds a snapshot from
// draftConfigFor's own output.
//
// Not asserted, because no design or spec fixes it: the order of offered flags
// beyond keeping the draft configuration's order, the result for a draft
// configuration that is incomplete or malformed, and whether the snapshot is
// frozen.
//
// Test data only: program, rubric, flag and Care Navigator values are made up.
//
// Vitest project 'server' (node environment).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildConfigSnapshot, formConfigFromSnapshot } from '../../src/domain/configSnapshot.js';
import { computeWeightedScore } from '../../src/domain/scoring.js';
import { classifyScore } from '../../src/domain/classification.js';
import { testUlid } from '../helpers/server/seeded-random.js';
import { START_ISO } from '../helpers/server/timings.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const ORGANIZATION = 'CARE NETWORK';
const TAKEN_AT_ISO = START_ISO; // '2026-10-05T14:00:00.000Z'
const CONFIG_REVISION = 'cfg-3f9a1c0b7d2e5a48';

const RUBRIC_ID = {
  L2: `RUB-${testUlid(201)}`,
  L1: `RUB-${testUlid(202)}`,
  L7: `RUB-${testUlid(203)}`,
};
const FLAG_ID = {
  'CF-01': `FLG-${testUlid(301)}`,
  'RF-04': `FLG-${testUlid(302)}`,
};

function guidance(subject) {
  return {
    1: `${subject}: not done.`,
    2: `${subject}: attempted with major gaps.`,
    3: `${subject}: done with minor gaps.`,
    4: `${subject}: done well.`,
    5: `${subject}: done well and confirmed with the caller.`,
  };
}

/**
 * A complete draft configuration for program HAVEN. Rubrics are in program
 * order L2, L1, L7 (not code order) with weights 50, 30, 20; offered flags in
 * the derived order (critical_failure first, then code).
 */
function draftConfig() {
  return {
    programCode: 'HAVEN',
    programName: 'Haven Navigation Pilot',
    programStatus: 'active',
    programRevision: 4,
    complete: true,
    configRevision: CONFIG_REVISION,
    rubrics: [
      {
        rubricId: RUBRIC_ID.L2,
        code: 'L2',
        name: 'Greeting and verification',
        description: 'Opens the call and verifies the caller with two test identifiers.',
        category: 'Communication',
        weight: 50,
        ratingGuidance: guidance('Verification'),
        naCriteria: 'Caller disconnected before the greeting finished.',
        revision: 2,
      },
      {
        rubricId: RUBRIC_ID.L1,
        code: 'L1',
        name: 'Needs assessment',
        description: 'Identifies the reason for the call and the next step.',
        category: 'Navigation',
        weight: 30,
        ratingGuidance: guidance('Assessment'),
        naCriteria: 'Call was a transfer with the need already recorded.',
        revision: 1,
      },
      {
        rubricId: RUBRIC_ID.L7,
        code: 'L7',
        name: 'Closing summary',
        description: 'Summarizes the agreed actions before ending the call.',
        category: 'Communication',
        weight: 20,
        ratingGuidance: guidance('Summary'),
        naCriteria: 'Caller ended the call before the summary.',
        revision: 3,
      },
    ],
    classificationBands: [
      { key: 'meets_standard', minScore: 85 },
      { key: 'medium', minScore: 75 },
      { key: 'high', minScore: 65 },
      { key: 'critical', minScore: 0 },
    ],
    offeredFlags: [
      {
        flagId: FLAG_ID['CF-01'],
        code: 'CF-01',
        kind: 'critical_failure',
        name: 'Unsafe advice given',
        description: 'The navigator gave advice outside the approved scripts.',
        severity: 'critical',
        relatedRubricCode: null,
        revision: 1,
      },
      {
        flagId: FLAG_ID['RF-04'],
        code: 'RF-04',
        kind: 'red_flag',
        name: 'Missed follow-up booking',
        description: 'A needed follow-up was identified but not booked.',
        severity: 'high',
        relatedRubricCode: 'L1',
        revision: 3,
      },
    ],
    careNavigators: [{ careNavigatorId: `CN-${testUlid(401)}`, name: 'Test Navigator One' }],
    encounterTypes: [{ encounterTypeId: `ENT-${testUlid(501)}`, label: 'Outbound follow-up' }],
  };
}

/** The snapshot buildConfigSnapshot(draftConfig(), ORGANIZATION, TAKEN_AT_ISO) must return. */
function expectedSnapshot() {
  return {
    schemaVersion: 1,
    takenAtIso: TAKEN_AT_ISO,
    configRevision: CONFIG_REVISION,
    program: { programCode: 'HAVEN', name: 'Haven Navigation Pilot', revision: 4 },
    rubrics: [
      {
        rubricId: RUBRIC_ID.L2,
        code: 'L2',
        revision: 2,
        name: 'Greeting and verification',
        description: 'Opens the call and verifies the caller with two test identifiers.',
        category: 'Communication',
        weight: 50,
        ratingGuidance: guidance('Verification'),
        naCriteria: 'Caller disconnected before the greeting finished.',
      },
      {
        rubricId: RUBRIC_ID.L1,
        code: 'L1',
        revision: 1,
        name: 'Needs assessment',
        description: 'Identifies the reason for the call and the next step.',
        category: 'Navigation',
        weight: 30,
        ratingGuidance: guidance('Assessment'),
        naCriteria: 'Call was a transfer with the need already recorded.',
      },
      {
        rubricId: RUBRIC_ID.L7,
        code: 'L7',
        revision: 3,
        name: 'Closing summary',
        description: 'Summarizes the agreed actions before ending the call.',
        category: 'Communication',
        weight: 20,
        ratingGuidance: guidance('Summary'),
        naCriteria: 'Caller ended the call before the summary.',
      },
    ],
    classificationBands: [
      { key: 'meets_standard', minScore: 85 },
      { key: 'medium', minScore: 75 },
      { key: 'high', minScore: 65 },
      { key: 'critical', minScore: 0 },
    ],
    offeredFlags: [
      {
        flagId: FLAG_ID['CF-01'],
        code: 'CF-01',
        revision: 1,
        kind: 'critical_failure',
        name: 'Unsafe advice given',
        description: 'The navigator gave advice outside the approved scripts.',
        severity: 'critical',
        relatedRubricCode: null,
      },
      {
        flagId: FLAG_ID['RF-04'],
        code: 'RF-04',
        revision: 3,
        kind: 'red_flag',
        name: 'Missed follow-up booking',
        description: 'A needed follow-up was identified but not booked.',
        severity: 'high',
        relatedRubricCode: 'L1',
      },
    ],
    organizationName: 'CARE NETWORK',
  };
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

const SNAPSHOT_KEYS = [
  'classificationBands',
  'configRevision',
  'offeredFlags',
  'organizationName',
  'program',
  'rubrics',
  'schemaVersion',
  'takenAtIso',
].sort();
const RUBRIC_KEYS = [
  'rubricId', 'code', 'revision', 'name', 'description', 'category', 'weight', 'ratingGuidance', 'naCriteria',
].sort();
const FLAG_KEYS = [
  'flagId', 'code', 'revision', 'kind', 'name', 'description', 'severity', 'relatedRubricCode',
].sort();

/** content.results for L2 rated 5, L1 rated 3, L7 N/A (weights 50/30/20: 85.0). */
const RESULTS = Object.freeze({
  L2: Object.freeze({ rating: 5 }),
  L1: Object.freeze({ rating: 3 }),
  L7: Object.freeze({ rating: 'na' }),
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('buildConfigSnapshot', () => {
  // @spec MDATA-SNAP-001, MDATA-SNAP-003, MDATA-SNAP-004, MDATA-SNAP-005, MDATA-SNAP-006
  it('returns exactly the snapshot of the draft configuration, organization name and time', () => {
    expect(buildConfigSnapshot(draftConfig(), ORGANIZATION, TAKEN_AT_ISO)).toEqual(expectedSnapshot());
  });

  // @spec MDATA-SNAP-003
  it('returns only the eight snapshot keys, with schemaVersion 1 and the given takenAtIso and configRevision', () => {
    const snapshot = buildConfigSnapshot(draftConfig(), ORGANIZATION, TAKEN_AT_ISO);
    expect(Object.keys(snapshot).sort()).toEqual(SNAPSHOT_KEYS);
    expect(snapshot.schemaVersion).toBe(1);
    expect(snapshot.takenAtIso).toBe('2026-10-05T14:00:00.000Z');
    expect(snapshot.configRevision).toBe('cfg-3f9a1c0b7d2e5a48');
    expect(snapshot.organizationName).toBe('CARE NETWORK');
  });

  // @spec MDATA-SNAP-003
  it('leaves out the draft-only fields: status, completeness, Care Navigators and encounter types', () => {
    const snapshot = buildConfigSnapshot(draftConfig(), ORGANIZATION, TAKEN_AT_ISO);
    for (const key of ['programStatus', 'complete', 'careNavigators', 'encounterTypes', 'programName', 'programRevision', 'programCode']) {
      expect(snapshot).not.toHaveProperty(key);
    }
  });

  // @spec MDATA-SNAP-004
  it('sets program to { programCode, name, revision } from the draft configuration', () => {
    const snapshot = buildConfigSnapshot(draftConfig(), ORGANIZATION, TAKEN_AT_ISO);
    expect(snapshot.program).toEqual({ programCode: 'HAVEN', name: 'Haven Navigation Pilot', revision: 4 });
    expect(Object.keys(snapshot.program).sort()).toEqual(['name', 'programCode', 'revision']);
  });

  // @spec MDATA-SNAP-005
  it('copies each rubric with exactly the nine snapshot fields, in program order', () => {
    const draft = draftConfig();
    draft.rubrics[0].status = 'active';
    draft.rubrics[1].deleted = null;
    const snapshot = buildConfigSnapshot(draft, ORGANIZATION, TAKEN_AT_ISO);
    expect(snapshot.rubrics.map((r) => r.code)).toEqual(['L2', 'L1', 'L7']);
    expect(snapshot.rubrics.map((r) => r.weight)).toEqual([50, 30, 20]);
    for (const rubric of snapshot.rubrics) {
      expect(Object.keys(rubric).sort()).toEqual(RUBRIC_KEYS);
    }
    expect(snapshot.rubrics[0]).toEqual(expectedSnapshot().rubrics[0]);
  });

  // @spec MDATA-SNAP-006
  it('copies each offered flag with exactly the eight snapshot fields', () => {
    const draft = draftConfig();
    draft.offeredFlags[1].programCodes = ['HAVEN'];
    draft.offeredFlags[1].status = 'active';
    const snapshot = buildConfigSnapshot(draft, ORGANIZATION, TAKEN_AT_ISO);
    expect(snapshot.offeredFlags.map((f) => f.code)).toEqual(['CF-01', 'RF-04']);
    for (const flag of snapshot.offeredFlags) {
      expect(Object.keys(flag).sort()).toEqual(FLAG_KEYS);
    }
    expect(snapshot.offeredFlags[1]).toEqual({
      flagId: FLAG_ID['RF-04'],
      code: 'RF-04',
      revision: 3,
      kind: 'red_flag',
      name: 'Missed follow-up booking',
      description: 'A needed follow-up was identified but not booked.',
      severity: 'high',
      relatedRubricCode: 'L1',
    });
  });

  // @spec MDATA-BAND-008
  it('stores classification bands only as { key, minScore }, dropping any label, tone or colour', () => {
    const draft = draftConfig();
    draft.classificationBands = [
      { key: 'meets_standard', minScore: 85, label: 'Meets Standard', tone: 'success', color: '#1F9D55' },
      { key: 'medium', minScore: 75, label: 'Medium', tone: 'warning', dot: 'bg-amber-500' },
      { key: 'high', minScore: 65, label: 'High', tone: 'danger' },
      { key: 'critical', minScore: 0, label: 'Critical', color: '#C81E1E' },
    ];
    const snapshot = buildConfigSnapshot(draft, ORGANIZATION, TAKEN_AT_ISO);
    expect(snapshot.classificationBands).toEqual([
      { key: 'meets_standard', minScore: 85 },
      { key: 'medium', minScore: 75 },
      { key: 'high', minScore: 65 },
      { key: 'critical', minScore: 0 },
    ]);
    for (const band of snapshot.classificationBands) {
      expect(Object.keys(band).sort()).toEqual(['key', 'minScore']);
    }
  });

  // @spec MDATA-SNAP-001
  it('takes its time only from takenAtIso, never from the clock or randomness', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2031-03-01T08:00:00.000Z'));
    const dateNow = vi.spyOn(Date, 'now');
    const random = vi.spyOn(Math, 'random');
    const first = buildConfigSnapshot(draftConfig(), ORGANIZATION, TAKEN_AT_ISO);
    vi.setSystemTime(new Date('2035-07-15T22:30:00.000Z'));
    const second = buildConfigSnapshot(draftConfig(), ORGANIZATION, TAKEN_AT_ISO);
    expect(first.takenAtIso).toBe('2026-10-05T14:00:00.000Z');
    expect(second).toEqual(first);
    expect(random).not.toHaveBeenCalled();
    expect(dateNow).not.toHaveBeenCalled();
  });

  // @spec MDATA-SNAP-001
  it('does not modify the draft configuration', () => {
    const draft = deepFreeze(draftConfig());
    const snapshot = buildConfigSnapshot(draft, ORGANIZATION, TAKEN_AT_ISO);
    expect(snapshot).toEqual(expectedSnapshot());
    expect(draft).toEqual(draftConfig());
  });

  // @spec MDATA-SNAP-001, MDATA-SNAP-007
  it('has no storage, clock, environment or network dependency in its source', () => {
    for (const file of ['configSnapshot.js', 'classification.js', 'scoring.js']) {
      const source = readFileSync(path.join(repoRoot, 'src', 'domain', file), 'utf8');
      const specifiers = [...source.matchAll(/\bfrom\s+['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]/g)]
        .map((m) => m[1] ?? m[2]);
      for (const specifier of specifiers) {
        expect(specifier, `${file} imports ${specifier}`).toMatch(/^\.\.?\/.*\.js$/);
        expect(specifier, `${file} imports ${specifier}`).not.toMatch(/server\//);
      }
      expect(source, file).not.toMatch(/\brequire\s*\(/);
      expect(source, file).not.toMatch(/\bDate\.now\s*\(/);
      expect(source, file).not.toMatch(/\bnew\s+Date\s*\(\s*\)/);
      expect(source, file).not.toMatch(/\bMath\.random\s*\(/);
      expect(source, file).not.toMatch(/\bprocess\.env\b/);
      expect(source, file).not.toMatch(/\bfetch\s*\(/);
    }
  });
});

describe('reproducing an evaluation from its snapshot', () => {
  // @spec MDATA-SNAP-007
  it('keeps the snapshot unchanged when the live configuration changes after it was built', () => {
    const live = draftConfig();
    const snapshot = buildConfigSnapshot(live, ORGANIZATION, TAKEN_AT_ISO);
    live.programName = 'Renamed Program';
    live.rubrics[1].name = 'Renamed rubric';
    live.rubrics[1].ratingGuidance[1] = 'Rewritten guidance.';
    live.rubrics[0].weight = 20;
    live.classificationBands[0].minScore = 95;
    live.offeredFlags[1].severity = 'medium';
    live.offeredFlags.pop();
    expect(snapshot).toEqual(expectedSnapshot());
  });

  // @spec MDATA-SNAP-007
  it('reproduces score 85.0 and meets_standard from the snapshot and content.results after the live weights and bands move', () => {
    const live = draftConfig();
    const snapshot = deepFreeze(buildConfigSnapshot(live, ORGANIZATION, TAKEN_AT_ISO));

    // Live configuration after first submission: weights 20/30/50, bands 90/80/70/0.
    live.rubrics[0].weight = 20;
    live.rubrics[2].weight = 50;
    live.classificationBands = [
      { key: 'meets_standard', minScore: 90 },
      { key: 'medium', minScore: 80 },
      { key: 'high', minScore: 70 },
      { key: 'critical', minScore: 0 },
    ];
    // Under the live configuration the same results would give (20 + 18) / 50 = 76.0, high.
    const liveScore = computeWeightedScore(live.rubrics, RESULTS).score;
    expect(liveScore).toBe(76);
    expect(classifyScore(live.classificationBands, liveScore)).toBe('high');

    // From the snapshot alone: (50 * 5/5 + 30 * 3/5) / 80 = 85.0, meets_standard.
    const score = computeWeightedScore(snapshot.rubrics, RESULTS).score;
    expect(score).toBe(85);
    expect(classifyScore(snapshot.classificationBands, score)).toBe('meets_standard');
  });

  // @spec MDATA-SNAP-007
  it('reproduces rubric labels and offered flags from the snapshot after live master data changes', () => {
    const live = draftConfig();
    const snapshot = buildConfigSnapshot(live, ORGANIZATION, TAKEN_AT_ISO);
    live.rubrics[1].name = 'Renamed rubric';
    live.offeredFlags = live.offeredFlags.filter((f) => f.code !== 'RF-04');

    const labels = Object.fromEntries(snapshot.rubrics.map((r) => [r.code, r.name]));
    expect(labels).toEqual({
      L2: 'Greeting and verification',
      L1: 'Needs assessment',
      L7: 'Closing summary',
    });
    expect(snapshot.offeredFlags.map((f) => [f.code, f.kind, f.severity, f.name])).toEqual([
      ['CF-01', 'critical_failure', 'critical', 'Unsafe advice given'],
      ['RF-04', 'red_flag', 'high', 'Missed follow-up booking'],
    ]);
  });

  // @spec MDATA-SNAP-007
  it('reproduces score and classification from a stored snapshot round-tripped through JSON', () => {
    const stored = JSON.parse(JSON.stringify(buildConfigSnapshot(draftConfig(), ORGANIZATION, TAKEN_AT_ISO)));
    const score = computeWeightedScore(stored.rubrics, RESULTS).score;
    expect(score).toBe(85);
    expect(classifyScore(stored.classificationBands, score)).toBe('meets_standard');
    const lower = { L2: { rating: 4 }, L1: { rating: 3 }, L7: { rating: 3 } };
    // 40 + 18 + 12 = 70.0, high.
    const lowerScore = computeWeightedScore(stored.rubrics, lower).score;
    expect(lowerScore).toBe(70);
    expect(classifyScore(stored.classificationBands, lowerScore)).toBe('high');
  });
});

describe('formConfigFromSnapshot', () => {
  // @spec MDATA-SNAP-014
  it('returns the draft configuration rubric, band and offered-flag parts plus the snapshot configRevision', () => {
    const draft = draftConfig();
    const snapshot = buildConfigSnapshot(draft, ORGANIZATION, TAKEN_AT_ISO);
    expect(formConfigFromSnapshot(snapshot)).toEqual({
      configRevision: CONFIG_REVISION,
      rubrics: draft.rubrics,
      classificationBands: draft.classificationBands,
      offeredFlags: draft.offeredFlags,
    });
  });

  // @spec MDATA-SNAP-014
  it('returns exactly the form configuration of a stored snapshot, without the snapshot-only fields', () => {
    const stored = deepFreeze(JSON.parse(JSON.stringify(expectedSnapshot())));
    const form = formConfigFromSnapshot(stored);
    expect(Object.keys(form).sort()).toEqual(['classificationBands', 'configRevision', 'offeredFlags', 'rubrics']);
    expect(form.configRevision).toBe('cfg-3f9a1c0b7d2e5a48');
    expect(form.rubrics.map((r) => [r.code, r.weight, r.revision])).toEqual([
      ['L2', 50, 2],
      ['L1', 30, 1],
      ['L7', 20, 3],
    ]);
    expect(form.rubrics[1]).toEqual({
      rubricId: RUBRIC_ID.L1,
      code: 'L1',
      name: 'Needs assessment',
      description: 'Identifies the reason for the call and the next step.',
      category: 'Navigation',
      weight: 30,
      ratingGuidance: guidance('Assessment'),
      naCriteria: 'Call was a transfer with the need already recorded.',
      revision: 1,
    });
    expect(form.classificationBands).toEqual([
      { key: 'meets_standard', minScore: 85 },
      { key: 'medium', minScore: 75 },
      { key: 'high', minScore: 65 },
      { key: 'critical', minScore: 0 },
    ]);
    expect(form.offeredFlags[0]).toEqual({
      flagId: FLAG_ID['CF-01'],
      code: 'CF-01',
      kind: 'critical_failure',
      name: 'Unsafe advice given',
      description: 'The navigator gave advice outside the approved scripts.',
      severity: 'critical',
      relatedRubricCode: null,
      revision: 1,
    });
    expect(stored).toEqual(expectedSnapshot());
  });

  // @spec MDATA-SNAP-014
  it('takes configRevision from the snapshot, not from a later draft configuration', () => {
    const snapshot = buildConfigSnapshot(draftConfig(), ORGANIZATION, TAKEN_AT_ISO);
    const laterDraft = { ...draftConfig(), configRevision: 'cfg-00000000000000ff' };
    expect(laterDraft.configRevision).not.toBe(snapshot.configRevision);
    expect(formConfigFromSnapshot(snapshot).configRevision).toBe('cfg-3f9a1c0b7d2e5a48');
  });

  // @spec MDATA-SNAP-014, MDATA-SNAP-007
  it('gives the same score and classification as the snapshot it came from', () => {
    const form = formConfigFromSnapshot(buildConfigSnapshot(draftConfig(), ORGANIZATION, TAKEN_AT_ISO));
    const score = computeWeightedScore(form.rubrics, RESULTS).score;
    expect(score).toBe(85);
    expect(classifyScore(form.classificationBands, score)).toBe('meets_standard');
  });

  // @spec MDATA-SNAP-014
  it('returns copies, so changing the form configuration never changes the stored snapshot', () => {
    const snapshot = buildConfigSnapshot(draftConfig(), ORGANIZATION, TAKEN_AT_ISO);
    const form = formConfigFromSnapshot(snapshot);
    form.rubrics[0].weight = 10;
    form.rubrics[0].ratingGuidance[1] = 'Changed.';
    form.classificationBands[0].minScore = 99;
    form.offeredFlags.pop();
    expect(snapshot).toEqual(expectedSnapshot());
  });
});
