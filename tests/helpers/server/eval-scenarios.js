// Request builders and workflow steps for the evaluation API tests
// (sub-slice 2e, areas A4 to A10), over the master data of
// eval-test-server.js (EVAL_MASTER: program HAVEN with rubrics L1 50, L2 30,
// L3 20, the encounter types Inbound call, Outbound follow-up and Warm
// transfer, the offered flags CF-01, RF-02 and RF-03, and the Care
// Navigators Avery Haven, Blake Both and the two Jordan Lees).
//
// Shapes follow docs/intent/evaluation-workflow/evaluation-workflow-design.md:
// Endpoints (create body `{ programCode, content, submit?, configRevision?,
// duplicateAcknowledgement?, activeSeconds? }`; actions at
// POST /api/evaluations/:id/actions/<actionName> with `{ baseVersion, ...inputs }`),
// Content (the editable working copy) and Saving content: the patch.
//
// The encounter defaults are fixed against the HAVEN calendar
// (America/New_York, UTC-4 on these dates): ENCOUNTER_LOCAL
// 2026-10-02T09:30 is the instant ENCOUNTER_AT_ISO 2026-10-02T13:30Z.
//
// Test data only: every MRN, recording reference and comment is made up.

import { testUlid } from './seeded-random.js';

/** A fictional MRN (test data, not a real identifier). */
export const MRN = 'TEST-MRN-000123';

/** A second fictional MRN. */
export const MRN_2 = 'TEST-MRN-000456';

/** The default encounter wall-clock time (Friday 2026-10-02, 09:30 in New York). */
export const ENCOUNTER_LOCAL = '2026-10-02T09:30';

/** ENCOUNTER_LOCAL as a UTC instant in America/New_York. */
export const ENCOUNTER_AT_ISO = '2026-10-02T13:30:00.000Z';

/** A fictional recording reference. */
export const SOURCE_REFERENCE = 'REC-TEST-2026-0042';

/** Fictional snippet IDs for commentSnippet values. */
export const SNIPPET_IDS = Object.freeze({
  greeting: `SNP-${testUlid(811, Date.parse('2026-09-01T00:00:00.000Z'))}`,
  closure: `SNP-${testUlid(812, Date.parse('2026-09-01T00:00:00.000Z'))}`,
  referral: `SNP-${testUlid(813, Date.parse('2026-09-01T00:00:00.000Z'))}`,
});

/** The message of EVAL-PATCH-011. */
export const ENCOUNTER_NOT_REMOVABLE_MESSAGE = 'The encounter date and time can be changed but not removed once the SLA has started';

/** A result `{ rating, comment, evidenceTimestamp }` with a comment fitting the rating. */
export function rated(rating, comment = `Rated ${rating}: the agent followed the documented steps.`, evidenceTimestamp = '01:15') {
  return { rating, comment, evidenceTimestamp };
}

/**
 * A partial draft content patch: Care Navigator, MRN, encounter type and
 * time, and one rated rubric.
 * @param {object} fixture prepareEvalStore's fixture
 * @param {object} [overrides] merged over the content
 */
export function draftContent(fixture, overrides = {}) {
  return {
    careNavigatorId: fixture.careNavigators.avery.id,
    mrn: MRN,
    encounterTypeId: fixture.encounterTypes.inbound.id,
    encounterLocal: ENCOUNTER_LOCAL,
    results: { L1: rated(4) },
    ...overrides,
  };
}

/**
 * A content that passes the submission rules under the HAVEN draft
 * configuration: every rubric rated (5, 5, 4 under weights 50, 30, 20: score 96.0,
 * meets_standard),
 * no flags, an overall comment.
 * @param {object} fixture
 * @param {object} [overrides]
 */
export function fullContent(fixture, overrides = {}) {
  return {
    careNavigatorId: fixture.careNavigators.avery.id,
    mrn: MRN,
    encounterTypeId: fixture.encounterTypes.inbound.id,
    encounterLocal: ENCOUNTER_LOCAL,
    sourceReference: SOURCE_REFERENCE,
    overallComment: 'Clear, complete call with a correct referral.',
    results: {
      L1: rated(5, 'Verified identity with two identifiers before discussing benefits.'),
      L2: rated(5, 'Asked open questions and confirmed the main need.'),
      L3: rated(4, 'Summarized next steps; the callback window was not repeated.'),
    },
    flags: {},
    ...overrides,
  };
}

/** A create body for HAVEN (or another program). */
export function createBody(content = {}, { programCode = 'HAVEN', ...rest } = {}) {
  return { programCode, content, ...rest };
}

/** POST /api/evaluations; resolves to the raw response (with idempotencyKey). */
export function postCreate(client, body, opts) {
  return client.create('evaluations', body, opts);
}

/** POST /api/evaluations/:id/actions/<name>; resolves to the raw response. */
export function postAction(client, id, name, body, opts) {
  return client.action('evaluations', id, name, body, opts);
}

/** POST /api/evaluations/:id/actions/update with `{ baseVersion, content }`. */
export function postUpdate(client, id, baseVersion, content, opts) {
  return postAction(client, id, 'update', { baseVersion, content }, opts);
}

function expectStatus(res, status, what) {
  if (res.status !== status) throw new Error(`${what} answered ${res.status}, expected ${status}: ${res.text}`);
  return res.body.data;
}

/** Creates a HAVEN draft and resolves to the created record (`data`); throws unless 201. */
export async function createDraft(client, content = {}, opts = {}) {
  return expectStatus(await postCreate(client, createBody(content, opts)), 201, 'Creating a draft evaluation');
}

/** Saves a draft content patch and resolves to the saved record (`data`); throws unless 200. */
export async function saveDraft(client, id, baseVersion, content = {}) {
  return expectStatus(await postUpdate(client, id, baseVersion, content), 200, `Saving draft ${id}`);
}

/** Soft-deletes a draft with deleteDraft and resolves to the record (`data`); throws unless 200. */
export async function deleteDraft(client, id, baseVersion, inputs = {}) {
  return expectStatus(await postAction(client, id, 'deleteDraft', { baseVersion, ...inputs }), 200, `Deleting draft ${id}`);
}

/** The sorted failing paths of an error response. */
export function failingPaths(res) {
  return Object.keys(res.body?.error?.fields ?? {}).sort();
}

/** The parts of an error response that must not differ between two causes: status, code, message, fields. */
export function errorShape(res) {
  const error = res.body?.error ?? {};
  return { status: res.status, code: error.code, message: error.message, fields: error.fields };
}

/** Every string inside a value (arrays and objects walked), for code lists in audit details. */
export function stringsIn(value) {
  const out = [];
  (function walk(v) {
    if (typeof v === 'string') out.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  })(value);
  return out;
}

/** The open SLA attempt of an evaluation record (closedAtIso null), or null. */
export function openAttemptOf(evaluation) {
  return (evaluation?.slaAttempts ?? []).find((a) => a.closedAtIso === null) ?? null;
}

/** The current ownership entry of an attempt (releasedAtIso null), or null. */
export function currentOwnerOf(attempt) {
  return (attempt?.ownershipHistory ?? []).find((entry) => entry.releasedAtIso === null) ?? null;
}

/** The compact drift basis of a draft configuration (EVAL-REC-049 shape). */
export function basisOf(draftConfig) {
  return {
    rubrics: draftConfig.rubrics.map(({ code, weight }) => ({ code, weight })),
    classificationBands: draftConfig.classificationBands.map(({ key, minScore }) => ({ key, minScore })),
    offeredFlags: draftConfig.offeredFlags.map(({ code, kind, severity }) => ({ code, kind, severity })),
  };
}

/** The default classification bands of a program created without bands. */
export const DEFAULT_BANDS = Object.freeze([
  Object.freeze({ key: 'meets_standard', minScore: 85 }),
  Object.freeze({ key: 'medium', minScore: 75 }),
  Object.freeze({ key: 'high', minScore: 65 }),
  Object.freeze({ key: 'critical', minScore: 0 }),
]);
