// Fixtures for the EVAL pure domain function tests of sub-slice 2e
// (tests/domain/workflow-transitions.test.js, workflow-patch.test.js,
// workflow-submit-validation.test.js, workflow-counting.test.js and
// workflow-diff.test.js).
//
// Record shapes follow docs/intent/evaluation-workflow/evaluation-workflow-design.md:
// The Evaluation Record (content, results, flags, versions[], validation),
// Scoring Form Behavior (the content patch) and Submission validation; the
// form configuration shape follows docs/intent/master-data/master-data-design.md
// (draft configuration rubric, band and offered-flag parts, the configuration
// snapshot) and the snippet record its Snippet section.
//
// The anchor program is HAVEN with the America/New_York business calendar.
// The rubrics are L1 (weight 40), L2 (weight 30) and L3 (weight 30), so with
// computeWeightedScore's rule (sum of weight * rating / 5 over rated rubrics,
// divided by the applicable weight, as a percentage):
//   - 5, 5, 4 gives 94.0  (meets_standard, the valid baseline)
//   - 5, 5, 2 gives 82.0  (medium)
//   - 5, 5, 1 gives 76.0  (medium)
//   - 4, 3, 3 gives 68.0  (high)
// under the bands meets_standard 85, medium 75, high 65, critical 0.
// Offered flags: CF-01 (critical_failure, critical), RF-04 (red_flag, high),
// RF-07 (red_flag, medium).
//
// `now` for every test is START_ISO, 2026-10-05T14:00:00.000Z, which is
// 2026-10-05 10:00 in New York (EDT, UTC-4).
//
// Test data only: every MRN, name and identifier below is made up.

import { testUlid } from './seeded-random.js';
import { START_ISO } from './timings.js';

export const PROGRAM_CODE = 'HAVEN';
export const TIMEZONE = 'America/New_York';
/** The explicit `now` passed to every pure function under test. */
export const NOW_ISO = START_ISO; // '2026-10-05T14:00:00.000Z'

export const CN_ID = `CN-${testUlid(401)}`;
export const CN_OTHER_ID = `CN-${testUlid(402)}`;
export const ENT_ID = `ENT-${testUlid(501)}`;
export const QAS_USER_ID = `USR-${testUlid(601)}`;
export const QA_LEAD_USER_ID = `USR-${testUlid(602)}`;
export const SNIPPET_ID = `SNP-${testUlid(701)}`;

/** The draft configuration revision the form loaded. */
export const DRAFT_CONFIG_REVISION = 'cfg-5b2d90e4a17c3f68';
/** The revision frozen in the configuration snapshot (first submission). */
export const SNAPSHOT_CONFIG_REVISION = 'cfg-1c84e7a20f9b6d35';

export const ALL_NA_MESSAGE = 'Rate at least one rubric; all rubrics are N/A.';
export const UNEDITED_SNIPPET_MESSAGE = 'Edit the inserted text to describe this call.';

/** Deep-freezes a value so a test can prove a function does not modify its input. */
export function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function guidance(subject) {
  return {
    1: `${subject}: not done.`,
    2: `${subject}: attempted with major gaps.`,
    3: `${subject}: done with minor gaps.`,
    4: `${subject}: done well.`,
    5: `${subject}: done well and confirmed with the caller.`,
  };
}

/** The rubric part of the form configuration, in program order. */
function rubrics() {
  return [
    {
      rubricId: `RUB-${testUlid(201)}`,
      code: 'L1',
      name: 'Greeting and verification',
      description: 'Opens the call and verifies the caller with two test identifiers.',
      category: 'Communication',
      weight: 40,
      ratingGuidance: guidance('Verification'),
      naCriteria: 'Caller disconnected before the greeting finished.',
      revision: 2,
    },
    {
      rubricId: `RUB-${testUlid(202)}`,
      code: 'L2',
      name: 'Needs assessment',
      description: 'Identifies the reason for the call and the next step.',
      category: 'Navigation',
      weight: 30,
      ratingGuidance: guidance('Assessment'),
      naCriteria: 'Call was a transfer with the need already recorded.',
      revision: 1,
    },
    {
      rubricId: `RUB-${testUlid(203)}`,
      code: 'L3',
      name: 'Closing summary',
      description: 'Summarizes the agreed actions before ending the call.',
      category: 'Communication',
      weight: 30,
      ratingGuidance: guidance('Summary'),
      naCriteria: 'Caller ended the call before the summary.',
      revision: 3,
    },
  ];
}

function classificationBands() {
  return [
    { key: 'meets_standard', minScore: 85 },
    { key: 'medium', minScore: 75 },
    { key: 'high', minScore: 65 },
    { key: 'critical', minScore: 0 },
  ];
}

function offeredFlags() {
  return [
    {
      flagId: `FLG-${testUlid(301)}`,
      code: 'CF-01',
      kind: 'critical_failure',
      name: 'Unsafe advice given',
      description: 'The navigator gave advice outside the approved scripts.',
      severity: 'critical',
      relatedRubricCode: null,
      revision: 1,
    },
    {
      flagId: `FLG-${testUlid(302)}`,
      code: 'RF-04',
      kind: 'red_flag',
      name: 'Missed follow-up booking',
      description: 'A needed follow-up was identified but not booked.',
      severity: 'high',
      relatedRubricCode: 'L2',
      revision: 3,
    },
    {
      flagId: `FLG-${testUlid(303)}`,
      code: 'RF-07',
      kind: 'red_flag',
      name: 'Hold without notice',
      description: 'The caller was placed on hold without being told.',
      severity: 'medium',
      relatedRubricCode: null,
      revision: 1,
    },
  ];
}

/**
 * The form configuration `validateEvaluationForSubmit` takes: the draft
 * configuration's `configRevision`, rubric, band and offered-flag parts.
 */
export function formConfig() {
  return {
    configRevision: DRAFT_CONFIG_REVISION,
    rubrics: rubrics(),
    classificationBands: classificationBands(),
    offeredFlags: offeredFlags(),
  };
}

/** A configuration snapshot as MDATA's buildConfigSnapshot stores it. */
export function configSnapshot() {
  return {
    schemaVersion: 1,
    takenAtIso: '2026-10-02T15:12:00.000Z',
    configRevision: SNAPSHOT_CONFIG_REVISION,
    program: { programCode: PROGRAM_CODE, name: 'Haven Navigation Pilot', revision: 4 },
    rubrics: rubrics().map(({ rubricId, code, revision, name, description, category, weight, ratingGuidance, naCriteria }) => ({
      rubricId, code, revision, name, description, category, weight, ratingGuidance, naCriteria,
    })),
    classificationBands: classificationBands(),
    offeredFlags: offeredFlags().map(({ flagId, code, revision, kind, name, description, severity, relatedRubricCode }) => ({
      flagId, code, revision, kind, name, description, severity, relatedRubricCode,
    })),
    organizationName: 'CARE NETWORK',
  };
}

/** One `content.results.<code>` entry with every editable field, null unless given. */
export function result(rating, fields = {}) {
  return {
    rating,
    comment: null,
    commentSnippet: null,
    evidenceTimestamp: null,
    naJustification: null,
    ...fields,
  };
}

/** One selected `content.flags.<code>` entry with the server snapshots of the offered flag. */
export function selectedFlag(code, fields = {}) {
  const offered = offeredFlags().find((f) => f.code === code);
  if (!offered) throw new Error(`Unknown fixture flag ${code}`);
  return {
    evidenceTimestamp: null,
    comment: null,
    commentSnippet: null,
    kind: offered.kind,
    severity: offered.severity,
    nameSnapshot: offered.name,
    ...fields,
  };
}

/**
 * Content that passes every submission rule under formConfig() at NOW_ISO:
 * L1 5, L2 5, L3 4 (94.0, meets_standard), no flags, no overall comment.
 * The encounter is 2026-10-02 09:30 New York time (13:30Z).
 */
export function validContent(overrides = {}) {
  return {
    careNavigatorId: CN_ID,
    careNavigatorNameSnapshot: 'Test Navigator One',
    mrn: 'TST-0042-7781',
    encounterTypeId: ENT_ID,
    encounterTypeNameSnapshot: 'Outbound follow-up',
    encounterLocal: '2026-10-02T09:30',
    timezone: TIMEZONE,
    encounterAtIso: '2026-10-02T13:30:00.000Z',
    sourceReference: null,
    results: {
      L1: result(5),
      L2: result(5),
      L3: result(4),
    },
    flags: {},
    overallComment: null,
    ...overrides,
  };
}

/**
 * The seeded rubric-comment snippet used by the unedited-snippet rule.
 * Rendered with SNIPPET_CONTEXT its text is SNIPPET_RENDERED.
 */
export const SNIPPET = Object.freeze({
  id: SNIPPET_ID,
  programCode: PROGRAM_CODE,
  fieldKind: 'rubric_comment',
  title: 'Summary skipped',
  body: 'Navigator skipped the {rubric} step; see {timestamp}.',
  rubricCode: 'L3',
  ratingBand: 'low',
  flagCode: null,
  status: 'active',
});
export const SNIPPET_CONTEXT = Object.freeze({ rubricName: 'Closing summary', evidenceTimestamp: '04:35' });
export const SNIPPET_RENDERED = 'Navigator skipped the Closing summary step; see 04:35.';

/** A `snippetsById(id)` stub over the given snippets, returning null for an unknown ID. */
export function snippetsByIdStub(snippets = [SNIPPET]) {
  const byId = new Map(snippets.map((s) => [s.id, s]));
  return (id) => byId.get(id) ?? null;
}

/**
 * An evaluation version snapshot (EVAL design, versions[]). `content` is a
 * submitted content copy; score fields match L1 5, L2 5, L3 4.
 */
export function buildVersion(versionNumber, overrides = {}) {
  return {
    id: `VER-${testUlid(800 + versionNumber)}`,
    versionNumber,
    reasonKey: versionNumber === 1 ? 'submitted' : 'encounter_corrected',
    createdAtIso: '2026-10-02T15:12:00.000Z',
    createdByUserId: QAS_USER_ID,
    createdByRole: 'qas',
    programCode: PROGRAM_CODE,
    content: validContent(),
    score: 94,
    scoreClassification: 'meets_standard',
    effectiveSeverity: 'meets_standard',
    configSnapshot: configSnapshot(),
    snippetUses: [],
    ...overrides,
  };
}

/**
 * An evaluation record with `versionCount` versions, counted at
 * `validatedVersionNumber` unless overridden.
 */
export function buildEvaluation({ versionCount = 3, validation = {}, deleted = null, ...overrides } = {}) {
  const versions = Array.from({ length: versionCount }, (_, i) =>
    buildVersion(i + 1, { content: validContent({ overallComment: `Version ${i + 1} summary.` }) }),
  );
  return {
    id: 'EV-1042',
    version: 9,
    createdAtIso: '2026-10-02T14:00:00.000Z',
    createdByUserId: QAS_USER_ID,
    updatedAtIso: '2026-10-04T16:00:00.000Z',
    updatedByUserId: QA_LEAD_USER_ID,
    deleted,
    programCode: PROGRAM_CODE,
    qasUserId: QAS_USER_ID,
    assignedQasUserId: QAS_USER_ID,
    status: 'closed',
    currentVersionNumber: versionCount,
    content: validContent({ mrn: 'TST-WORKING-COPY' }),
    versions,
    validation: {
      counted: true,
      validatedVersionNumber: 2,
      validatedAtIso: '2026-10-04T16:00:00.000Z',
      validatedByUserId: QA_LEAD_USER_ID,
      basis: 'qa_lead_decision',
      ...validation,
    },
    ...overrides,
  };
}

/**
 * The duplicate key as text, whatever its representation: the design names
 * its components but not whether it is a string or an object.
 */
export function identityKeyText(key) {
  return typeof key === 'string' ? key : JSON.stringify(key);
}
