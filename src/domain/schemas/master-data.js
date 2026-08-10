// MDATA's zod schemas (master-data design, Data Model; Write Actions and
// Errors; Organization settings), checked through DATA's
// `validate(schema, value)` wrapper by the store at commit, by the request
// pipeline and by the client before sending. Every object schema is strict, so
// an unknown key is a failing path of its own.
//
// Record schemas (the stored records, with DATA's envelope):
//   - `programRecordSchema` (`programs`, ID the program code, not soft-deletable),
//   - `rubricRecordSchema` (`rubrics`, `RUB-<ULID>`, soft-deletable),
//   - `flagRecordSchema` (`flags`, `FLG-<ULID>`, soft-deletable),
//   - `careNavigatorRecordSchema` (`careNavigators`, `CN-<ULID>`, soft-deletable),
//   - `snippetRecordSchema` (`snippets`, `SNP-<ULID>`, soft-deletable),
//   - `settingsRecordSchema` (`settings`, the singleton `settings`): the
//     envelope and MDATA's optional `organization` section; keys of sections
//     owned by other components are kept as they are.
// Request schemas (the bodies of the creates and actions MDATA registers in
// sub-slice 2c and its addendum): `createProgramRequestSchema`,
// `activateProgramRequestSchema`, `createRubricRequestSchema`,
// `createFlagRequestSchema`, `createCareNavigatorRequestSchema`,
// `deactivateCareNavigatorRequestSchema`, `updateOrganizationRequestSchema`
// and `createSnippetRequestSchema`. They hold the field rules: single-line
// fields (names, labels, codes) are refused when they hold a line break and
// are trimmed before their length rules; multiline fields are normalized
// (`\r\n` to `\n`, trimmed) before theirs; program and flag codes are
// trimmed and upper-cased, return reason codes trimmed and lower-cased,
// before their format check. Rules that read the store (existence of a
// referenced record, uniqueness against other records, the program calendar
// time zones SLA supports, completeness) are the handlers' rules
// (server/services/master-data.js), checked after these shapes.
//
// `ORGANIZATION_DEFAULTS` is the single definition of the organization
// settings defaults; every reader takes them from here.
// @spec MDATA-REC-001, MDATA-REC-002, MDATA-REC-003, MDATA-REC-008, MDATA-REC-009, MDATA-REC-010, MDATA-REC-011, MDATA-REC-015, MDATA-BAND-001, MDATA-BAND-002, MDATA-BAND-003, MDATA-BAND-007, MDATA-ORG-018, DATA-DOMAIN-015
import { z } from 'zod';

import { CLASSIFICATION_KEYS, classificationBandsProblem } from '../classification.js';
import { formatterFor } from '../dates.js';
import { isProgramCode } from '../ids.js';
import { findMrnLikeText, unknownPlaceholders } from '../snippets.js';
import { programCode, recordSchema, envelopeShape, prefixedId } from './envelope.js';
import { multilineText } from './validate.js';

// ---------------------------------------------------------------------------
// Constants

/**
 * The organization settings defaults (MDATA-ORG-007): what `settings.organization`
 * reads as while it has never been saved.
 * @spec MDATA-ORG-007, MDATA-ORG-018
 */
export const ORGANIZATION_DEFAULTS = Object.freeze({
  name: 'CARE NETWORK',
  endorsementLine: 'CARE NETWORK · CALL QUALITY',
  supportContact: '',
  timezone: 'America/New_York',
});

/** The default classification bands (MDATA-BAND-004): 85, 75, 65, 0. */
export const DEFAULT_CLASSIFICATION_BANDS = Object.freeze(
  [85, 75, 65, 0].map((minScore, i) => Object.freeze({ key: CLASSIFICATION_KEYS[i], minScore })),
);

/** Master record statuses. */
export const MASTER_STATUSES = Object.freeze(['active', 'inactive']);

/**
 * The master-data entity types and the CSV import row outcomes the client's
 * label maps key on (G226).
 * @spec UI-DS-LABEL-052, UI-DS-LABEL-053
 */
export const MASTER_DATA_ENTITY_TYPES = Object.freeze(['program', 'rubric', 'flag', 'care_navigator', 'snippet']);
export const IMPORT_ROW_OUTCOMES = Object.freeze(['create', 'merge', 'unchanged', 'skip']);

/** Flag kinds and the severities a flag may carry. */
export const FLAG_KINDS = Object.freeze(['red_flag', 'critical_failure']);
export const FLAG_SEVERITIES = Object.freeze(['critical', 'high', 'medium']);

/** Snippet field kinds and rating band tags. */
export const SNIPPET_FIELD_KINDS = Object.freeze(['rubric_comment', 'flag_comment', 'return_reason', 'ops_instructions', 'coaching_notes']);
export const SNIPPET_RATING_BANDS = Object.freeze(['low', 'mid', 'high']);

/** Field limits from the master-data design, Data Model. */
export const LIMITS = Object.freeze({
  programName: 80,
  programDescription: 500,
  rubricWeightMin: 1,
  rubricWeightMax: 100,
  encounterTypes: 50,
  encounterTypeLabel: 60,
  returnReasons: 30,
  returnReasonLabel: 60,
  rubricName: 80,
  rubricDescription: 1000,
  rubricCategory: 40,
  ratingGuidanceEntry: 500,
  naCriteria: 500,
  flagName: 80,
  flagDescription: 1000,
  careNavigatorName: 120,
  employeeId: 40,
  snippetTitle: 60,
  snippetBody: 1000,
  organizationName: 60,
  endorsementLine: 80,
  supportContact: 200,
});

/** The rating keys rating guidance may hold. */
export const RATING_GUIDANCE_KEYS = Object.freeze(['1', '2', '3', '4', '5']);

const RUBRIC_CODE_RE = /^L[1-9][0-9]*$/;
const FLAG_CODE_RE = /^[A-Z0-9-]{2,16}$/;
const RETURN_REASON_CODE_RE = /^[a-z][a-z0-9_]{1,39}$/;
const TIME_ZONE_NAME_RE = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/;
const LINE_BREAK_RE = /[\r\n]/;

/** Runs a rule whenever the value has the right container type, so every failing path is reported together. */
const whenObject = { when: (payload) => payload.value !== null && typeof payload.value === 'object' };
const whenArray = { when: (payload) => Array.isArray(payload.value) };

// ---------------------------------------------------------------------------
// Shared helpers

/**
 * The uniqueness form of a label: runs of whitespace collapsed, ends trimmed,
 * lower-cased (encounter type and return reason labels).
 * @param {string} label
 * @returns {string}
 */
export function labelKey(label) {
  return String(label).trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * True when `name` is an IANA time zone name the runtime knows.
 * @param {unknown} name
 * @returns {boolean}
 */
export function isTimeZoneName(name) {
  if (typeof name !== 'string' || !TIME_ZONE_NAME_RE.test(name)) return false;
  // DATA's formatterFor is the domain module's one holder of Intl formatters;
  // it returns null when Intl refuses the zone.
  return formatterFor(name) !== null;
}

/**
 * The schema of a single-line text field: a line break anywhere is refused,
 * then the text is trimmed before its length rules (MDATA-REC-008, 009, 011).
 * @param {{ min?: number, max?: number }} [limits]
 * @spec MDATA-REC-008, MDATA-REC-009, MDATA-REC-011
 */
export function singleLineText({ min, max } = {}) {
  let schema = z
    .string()
    .refine((text) => !LINE_BREAK_RE.test(text), { error: 'Must be a single line.' })
    .trim();
  if (min !== undefined) schema = schema.min(min);
  if (max !== undefined) schema = schema.max(max);
  return schema;
}

/** The message refusing a digit run that could be a patient identifier (MDATA-SNIP-013). */
export function mrnLikeTextMessage(match) {
  return `Remove the digit sequence ${match}. Snippets must not hold patient identifiers.`;
}

const statusSchema = z.enum(MASTER_STATUSES);
const revisionSchema = z.number().int().min(1);
const baseVersionSchema = z.number().int().min(1);
const reasonSchema = multilineText().optional();

/**
 * A rubric weight: a whole number from 1 to 100. The whole-number rule is a
 * refinement rather than zod's `int()`, whose failure stops the list-level
 * rules (a repeated rubric code) from being reported in the same response.
 */
const rubricWeightSchema = z
  .number()
  .min(LIMITS.rubricWeightMin)
  .max(LIMITS.rubricWeightMax)
  .refine(Number.isInteger, { error: 'Must be a whole number.' });

/** A stored rubric code `L<n>`. */
const rubricCodeSchema = z.string().regex(RUBRIC_CODE_RE, { error: 'Must be a rubric code such as L1.' });

/** A stored flag code: 2 to 16 upper-case letters, digits and hyphens. */
const flagCodeSchema = z.string().regex(FLAG_CODE_RE, { error: 'Must be 2 to 16 upper-case letters, digits and hyphens.' });

/** A stored return reason code: 2 to 40 lower-case letters, digits and `_`, starting with a letter. */
const returnReasonCodeSchema = z.string().regex(RETURN_REASON_CODE_RE, {
  error: 'Must be 2 to 40 lower-case letters, digits and underscores, starting with a letter.',
});

/** An IANA time zone name, trimmed. */
const timeZoneSchema = z
  .string()
  .refine((text) => !LINE_BREAK_RE.test(text), { error: 'Must be a single line.' })
  .trim()
  .refine(isTimeZoneName, { error: 'Must be a valid IANA time zone name, such as America/New_York.' });

/**
 * A list of program codes, every failure reported on the list itself: each
 * entry a program code, no duplicates, at least `min` entries.
 * @param {{ min?: number }} [options]
 */
function programCodeList({ min = 0, trim = false } = {}) {
  let schema = z.array(z.unknown());
  if (min > 0) schema = schema.min(min, { error: min === 1 ? 'Choose at least one program.' : `Choose at least ${min} programs.` });
  const checked = schema.superRefine((codes, ctx) => {
    const invalid = codes.filter((code) => !isProgramCode(code));
    if (invalid.length > 0) {
      ctx.addIssue({ code: 'custom', message: 'Each entry must be a program code (2 to 16 upper-case letters and digits).' });
      return;
    }
    if (new Set(codes).size !== codes.length) {
      ctx.addIssue({ code: 'custom', message: 'Each program may be listed only once.' });
    }
  }, whenArray);
  if (!trim) return checked;
  // A submitted list: each single-line entry is trimmed before the checks
  // (MDATA-REC-008); an entry holding a line break is kept as sent, so it
  // fails the program code check (MDATA-REC-009).
  return z.preprocess(
    (value) => (Array.isArray(value) ? value.map((code) => (typeof code === 'string' && !LINE_BREAK_RE.test(code) ? code.trim() : code)) : value),
    checked,
  );
}

/**
 * Classification bands: every failure is reported on the list itself, and a
 * band holds only `key` and `minScore` (MDATA-BAND-001 to 003, 007).
 * @spec MDATA-BAND-001, MDATA-BAND-002, MDATA-BAND-003, MDATA-BAND-007
 */
const classificationBandsSchema = z.array(z.unknown()).superRefine((bands, ctx) => {
  const problem = classificationBandsProblem(bands);
  if (problem !== null) {
    ctx.addIssue({ code: 'custom', message: problem });
    return;
  }
  const extra = bands.find((band) => Object.keys(band).some((key) => key !== 'key' && key !== 'minScore'));
  if (extra) {
    ctx.addIssue({ code: 'custom', message: 'Each classification band holds only a key and a minScore.' });
  }
}, whenArray);

/**
 * Rating guidance: an object keyed `"1"` to `"5"`, each entry multiline text
 * of at most 500 characters. A key outside 1 to 5 is reported on
 * `ratingGuidance` itself.
 * @spec MDATA-RUB-009, MDATA-RUB-010
 */
const ratingGuidanceSchema = z
  .record(z.string(), multilineText({ max: LIMITS.ratingGuidanceEntry }))
  .superRefine((guidance, ctx) => {
    const unknownKeys = Object.keys(guidance).filter((key) => !RATING_GUIDANCE_KEYS.includes(key));
    if (unknownKeys.length > 0) {
      ctx.addIssue({ code: 'custom', message: `Rating guidance may hold only ratings 1 to 5; remove ${unknownKeys.join(', ')}.` });
    }
  }, whenObject);

/** Adds an issue at `[index, field]` for each entry whose value repeats an earlier entry's (by `keyOf`). */
function reportRepeats(entries, ctx, field, keyOf, message) {
  const seen = new Set();
  entries.forEach((entry, index) => {
    const value = entry?.[field];
    if (typeof value !== 'string') return;
    const key = keyOf(value);
    if (seen.has(key)) ctx.addIssue({ code: 'custom', path: [index, field], message });
    seen.add(key);
  });
}

// ---------------------------------------------------------------------------
// Embedded entries

/** A program's rubric assignment `{ rubricCode, weight }`. */
const programRubricSchema = z.strictObject({
  rubricCode: rubricCodeSchema,
  weight: rubricWeightSchema,
});

/** An encounter type list entry `{ id, label, status }`. */
const encounterTypeEntrySchema = z.strictObject({
  id: prefixedId('ENT'),
  label: singleLineText({ min: 1, max: LIMITS.encounterTypeLabel }),
  status: statusSchema,
});

/** A return reason list entry `{ code, label, status }`. */
const returnReasonEntrySchema = z.strictObject({
  code: returnReasonCodeSchema,
  label: singleLineText({ min: 1, max: LIMITS.returnReasonLabel }),
  status: statusSchema,
});

// ---------------------------------------------------------------------------
// Record schemas

/**
 * The stored `programs` record.
 * @spec MDATA-PROG-003, MDATA-PROG-006, MDATA-PROG-008, MDATA-PROG-009, MDATA-PROG-010, MDATA-PROG-012, MDATA-PROG-013, MDATA-BAND-007, MDATA-ENC-002, MDATA-ENC-004, MDATA-RTN-001, MDATA-RTN-009, MDATA-REC-006
 */
export const programRecordSchema = recordSchema(
  {
    name: singleLineText({ min: 1, max: LIMITS.programName }),
    description: multilineText({ max: LIMITS.programDescription }).optional(),
    rubrics: z.array(programRubricSchema).superRefine((rubrics, ctx) => {
      reportRepeats(rubrics, ctx, 'rubricCode', (code) => code, 'This rubric is already assigned to the program.');
    }, whenArray),
    classificationBands: classificationBandsSchema,
    encounterTypes: z
      .array(encounterTypeEntrySchema)
      .max(LIMITS.encounterTypes)
      .superRefine((entries, ctx) => {
        reportRepeats(entries, ctx, 'label', labelKey, 'Another encounter type in this program has this label.');
      }, whenArray),
    returnReasons: z
      .array(returnReasonEntrySchema)
      .max(LIMITS.returnReasons)
      .superRefine((entries, ctx) => {
        reportRepeats(entries, ctx, 'code', (code) => code, 'Another return reason in this program has this code.');
        reportRepeats(entries, ctx, 'label', labelKey, 'Another return reason in this program has this label.');
      }, whenArray),
    status: statusSchema,
    revision: revisionSchema,
  },
  { id: programCode },
);

/**
 * The stored `rubrics` record. The weight belongs to the program assignment
 * and is never stored here.
 * @spec MDATA-RUB-001, MDATA-RUB-004, MDATA-RUB-006, MDATA-RUB-007, MDATA-RUB-009, MDATA-RUB-010, MDATA-RUB-011, MDATA-PROG-013
 */
export const rubricRecordSchema = recordSchema(
  {
    code: rubricCodeSchema,
    name: singleLineText({ min: 1, max: LIMITS.rubricName }),
    description: multilineText({ max: LIMITS.rubricDescription }).optional(),
    category: singleLineText({ max: LIMITS.rubricCategory }).optional(),
    ratingGuidance: ratingGuidanceSchema.optional(),
    naCriteria: multilineText({ max: LIMITS.naCriteria }).optional(),
    status: statusSchema,
    revision: revisionSchema,
  },
  { id: prefixedId('RUB'), softDelete: true },
);

/**
 * The stored `flags` record: a Critical Failure is always `critical`, and an
 * Active flag keeps at least one program. The definition has no setting that
 * relaxes the evidence requirement.
 * @spec MDATA-FLAG-001, MDATA-FLAG-003, MDATA-FLAG-006, MDATA-FLAG-008, MDATA-FLAG-009, MDATA-FLAG-010, MDATA-FLAG-011, MDATA-FLAG-015, MDATA-FLAG-018, MDATA-FLAG-021
 */
export const flagRecordSchema = recordSchema(
  {
    code: flagCodeSchema,
    kind: z.enum(FLAG_KINDS),
    name: singleLineText({ min: 1, max: LIMITS.flagName }),
    description: multilineText({ min: 1, max: LIMITS.flagDescription }),
    severity: z.enum(FLAG_SEVERITIES),
    relatedRubricCode: rubricCodeSchema.nullable(),
    programCodes: programCodeList(),
    status: statusSchema,
    revision: revisionSchema,
  },
  { id: prefixedId('FLG'), softDelete: true },
).superRefine((flag, ctx) => {
  if (flag.kind === 'critical_failure' && flag.severity !== 'critical') {
    ctx.addIssue({ code: 'custom', path: ['severity'], message: 'A Critical Failure always has critical severity.' });
  }
  if (flag.status === 'active' && Array.isArray(flag.programCodes) && flag.programCodes.length === 0) {
    ctx.addIssue({ code: 'custom', path: ['programCodes'], message: 'An active flag must be assigned to at least one program.' });
  }
}, whenObject);

/**
 * The stored `careNavigators` record: only name, employee ID, programs and
 * status beyond the envelope, and no content revision.
 * @spec MDATA-CN-001, MDATA-CN-002, MDATA-CN-003, MDATA-CN-006, MDATA-CN-008, MDATA-CN-009, MDATA-CN-012
 */
export const careNavigatorRecordSchema = recordSchema(
  {
    name: singleLineText({ min: 1, max: LIMITS.careNavigatorName }),
    employeeId: singleLineText({ min: 1, max: LIMITS.employeeId }).nullable(),
    programCodes: programCodeList({ min: 1 }),
    status: statusSchema,
  },
  { id: prefixedId('CN'), softDelete: true },
);

/**
 * The stored `snippets` record: only the snippet fields beyond the envelope,
 * and no content revision.
 * @spec MDATA-SNIP-001, MDATA-SNIP-003, MDATA-SNIP-005, MDATA-SNIP-006, MDATA-SNIP-008, MDATA-SNIP-011
 */
export const snippetRecordSchema = recordSchema(
  {
    programCode,
    fieldKind: z.enum(SNIPPET_FIELD_KINDS),
    title: singleLineText({ min: 1, max: LIMITS.snippetTitle }),
    body: multilineText({ min: 1, max: LIMITS.snippetBody }),
    rubricCode: rubricCodeSchema.nullable(),
    ratingBand: z.enum(SNIPPET_RATING_BANDS).nullable(),
    flagCode: flagCodeSchema.nullable(),
    status: statusSchema,
  },
  { id: prefixedId('SNP'), softDelete: true },
);

/**
 * MDATA's `settings.organization` section, saved whole.
 * @spec MDATA-ORG-001, MDATA-ORG-003, MDATA-ORG-004, MDATA-ORG-005, MDATA-ORG-006, MDATA-ORG-008
 */
export const organizationSettingsSchema = z.strictObject({
  name: singleLineText({ min: 1, max: LIMITS.organizationName }),
  endorsementLine: singleLineText({ min: 1, max: LIMITS.endorsementLine }),
  supportContact: singleLineText({ max: LIMITS.supportContact }),
  timezone: timeZoneSchema,
});

/**
 * The stored `settings` singleton: the envelope (ID `settings`, no `deleted`)
 * and the optional `organization` section. Sections owned by other components
 * are preserved as stored (loose object).
 * @spec MDATA-ORG-001, MDATA-ORG-002, MDATA-ORG-017, MDATA-REC-001
 */
export const settingsRecordSchema = z.looseObject({
  ...envelopeShape(z.literal('settings')),
  organization: organizationSettingsSchema.optional(),
});

// ---------------------------------------------------------------------------
// Request schemas

/**
 * A program code as submitted: refused when it holds a line break, then
 * trimmed and upper-cased, then checked (MDATA-PROG-001, 002, MDATA-REC-009).
 */
const programCodeInput = z
  .string()
  .refine((text) => !LINE_BREAK_RE.test(text), { error: 'Must be a single line.' })
  .trim()
  .toUpperCase()
  .refine(isProgramCode, { error: 'Must be 2 to 16 upper-case letters and digits.' });

/** A flag code as submitted: trimmed and upper-cased, then checked (MDATA-FLAG-002, 003). */
const flagCodeInput = z
  .string()
  .refine((text) => !LINE_BREAK_RE.test(text), { error: 'Must be a single line.' })
  .trim()
  .toUpperCase()
  .refine((code) => FLAG_CODE_RE.test(code), { error: 'Must be 2 to 16 upper-case letters, digits and hyphens.' });

/** A return reason code as submitted: trimmed and lower-cased, then checked (MDATA-RTN-004, 005). */
const returnReasonCodeInput = z
  .string()
  .refine((text) => !LINE_BREAK_RE.test(text), { error: 'Must be a single line.' })
  .trim()
  .toLowerCase()
  .refine((code) => RETURN_REASON_CODE_RE.test(code), {
    error: 'Must be 2 to 40 lower-case letters, digits and underscores, starting with a letter.',
  });

/**
 * A reference to a program as submitted (a snippet's `programCode`): refused
 * when it holds a line break, trimmed, then checked as a program code. The
 * existence of the program is the handler's rule (MDATA-REC-008, 009, 015).
 */
const programCodeReferenceInput = z
  .string()
  .refine((text) => !LINE_BREAK_RE.test(text), { error: 'Must be a single line.' })
  .trim()
  .refine(isProgramCode, { error: 'Must be a program code (2 to 16 upper-case letters and digits).' });

/** A rubric or flag code reference as submitted: trimmed, or null for none. */
const codeReferenceInput = z
  .string()
  .refine((text) => !LINE_BREAK_RE.test(text), { error: 'Must be a single line.' })
  .trim()
  .min(1)
  .nullable()
  .optional();

/**
 * The `POST /api/programs` body. Without `returnReasons` the handler stores
 * the default list; without `classificationBands`, the default bands.
 * @spec MDATA-PROG-001, MDATA-PROG-002, MDATA-PROG-006, MDATA-PROG-008, MDATA-PROG-010, MDATA-PROG-012, MDATA-BAND-001, MDATA-BAND-002, MDATA-BAND-003, MDATA-ENC-002, MDATA-ENC-004, MDATA-RTN-003, MDATA-RTN-004, MDATA-RTN-005, MDATA-RTN-007, MDATA-RTN-009
 */
export const createProgramRequestSchema = z.strictObject({
  programCode: programCodeInput,
  name: singleLineText({ min: 1, max: LIMITS.programName }),
  description: multilineText({ max: LIMITS.programDescription }).optional(),
  timezone: timeZoneSchema.optional(),
  rubrics: z
    .array(
      z.strictObject({
        rubricCode: singleLineText({ min: 1 }),
        weight: rubricWeightSchema,
      }),
    )
    .superRefine((rubrics, ctx) => {
      reportRepeats(rubrics, ctx, 'rubricCode', (code) => code.trim(), 'This rubric is already listed.');
    }, whenArray)
    .optional(),
  classificationBands: classificationBandsSchema.optional(),
  encounterTypes: z
    .array(z.strictObject({ label: singleLineText({ min: 1, max: LIMITS.encounterTypeLabel }) }))
    .max(LIMITS.encounterTypes)
    .optional(),
  returnReasons: z
    .array(z.strictObject({ code: returnReasonCodeInput, label: singleLineText({ min: 1, max: LIMITS.returnReasonLabel }) }))
    .max(LIMITS.returnReasons)
    .optional(),
});

/**
 * The `POST /api/programs/:programCode/actions/activate` body.
 * @spec MDATA-WRITE-008
 */
export const activateProgramRequestSchema = z.strictObject({
  baseVersion: baseVersionSchema,
  reason: reasonSchema,
});

/**
 * The `POST /api/rubrics` body.
 * @spec MDATA-RUB-004, MDATA-RUB-006, MDATA-RUB-007, MDATA-RUB-009, MDATA-RUB-010, MDATA-RUB-011
 */
export const createRubricRequestSchema = z.strictObject({
  name: singleLineText({ min: 1, max: LIMITS.rubricName }),
  description: multilineText({ max: LIMITS.rubricDescription }).optional(),
  category: singleLineText({ max: LIMITS.rubricCategory }).optional(),
  ratingGuidance: ratingGuidanceSchema.optional(),
  naCriteria: multilineText({ max: LIMITS.naCriteria }).optional(),
});

/**
 * The `POST /api/flags` body.
 * @spec MDATA-FLAG-002, MDATA-FLAG-003, MDATA-FLAG-006, MDATA-FLAG-008, MDATA-FLAG-009, MDATA-FLAG-010, MDATA-FLAG-011, MDATA-FLAG-012, MDATA-FLAG-015, MDATA-FLAG-017, MDATA-FLAG-021
 */
export const createFlagRequestSchema = z
  .strictObject({
    code: flagCodeInput,
    kind: z.enum(FLAG_KINDS),
    name: singleLineText({ min: 1, max: LIMITS.flagName }),
    description: multilineText({ min: 1, max: LIMITS.flagDescription }),
    severity: z.enum(FLAG_SEVERITIES),
    relatedRubricCode: codeReferenceInput,
    programCodes: programCodeList({ min: 1, trim: true }),
  })
  .superRefine((flag, ctx) => {
    if (flag.kind === 'critical_failure' && FLAG_SEVERITIES.includes(flag.severity) && flag.severity !== 'critical') {
      ctx.addIssue({ code: 'custom', path: ['severity'], message: 'A Critical Failure always has critical severity.' });
    }
  }, whenObject);

/**
 * The `POST /api/care-navigators` body. An employee ID that is empty after
 * trimming means none (null).
 * @spec MDATA-CN-003, MDATA-CN-005, MDATA-CN-006, MDATA-CN-008, MDATA-CN-009
 */
export const createCareNavigatorRequestSchema = z.strictObject({
  name: singleLineText({ min: 1, max: LIMITS.careNavigatorName }),
  employeeId: singleLineText({ max: LIMITS.employeeId })
    .transform((id) => (id === '' ? null : id))
    .nullable()
    .optional(),
  programCodes: programCodeList({ min: 1, trim: true }),
});

/**
 * The `POST /api/care-navigators/:id/actions/deactivate` body.
 * @spec MDATA-WRITE-016, MDATA-LIFE-003
 */
export const deactivateCareNavigatorRequestSchema = z.strictObject({
  baseVersion: baseVersionSchema,
  reason: reasonSchema,
});

/**
 * The `POST /api/settings/settings/actions/updateOrganization` body: the
 * whole section.
 * @spec MDATA-ORG-002, MDATA-ORG-003, MDATA-ORG-004, MDATA-ORG-005, MDATA-ORG-006, MDATA-WRITE-017
 */
export const updateOrganizationRequestSchema = z.strictObject({
  baseVersion: baseVersionSchema,
  organization: organizationSettingsSchema,
});

/**
 * The `POST /api/snippets` body: the placeholder and patient-identifier
 * rules are field rules, reported on `title` and `body`.
 * @spec MDATA-SNIP-005, MDATA-SNIP-006, MDATA-SNIP-008, MDATA-SNIP-011, MDATA-SNIP-012, MDATA-SNIP-013
 */
export const createSnippetRequestSchema = z.strictObject({
  programCode: programCodeReferenceInput,
  fieldKind: z.enum(SNIPPET_FIELD_KINDS),
  title: singleLineText({ min: 1, max: LIMITS.snippetTitle }).superRefine((title, ctx) => {
    const [match] = findMrnLikeText(title);
    if (match !== undefined) ctx.addIssue({ code: 'custom', message: mrnLikeTextMessage(match) });
  }),
  body: multilineText({ min: 1, max: LIMITS.snippetBody }).superRefine((body, ctx) => {
    const unknown = unknownPlaceholders(body);
    if (unknown.length > 0) {
      ctx.addIssue({
        code: 'custom',
        message: `Remove the unknown placeholder${unknown.length === 1 ? '' : 's'} ${unknown.join(', ')}. A snippet may use only the rubric, timestamp and flag placeholders.`,
      });
    }
    const [match] = findMrnLikeText(body);
    if (match !== undefined) ctx.addIssue({ code: 'custom', message: mrnLikeTextMessage(match) });
  }),
  rubricCode: codeReferenceInput,
  ratingBand: z.enum(SNIPPET_RATING_BANDS).nullable().optional(),
  flagCode: codeReferenceInput,
});

// ---------------------------------------------------------------------------
// Slice-10 request schemas: updates, lifecycle actions, list entries, flag
// assignment and bulk status (master-data design, Write Actions and Errors).
// Every update body is strict, so a field the action does not take (a code,
// a status, `returnReasons`) fails at its own path (MDATA-PROG-020,
// MDATA-RTN-020); the platform refuses envelope fields and a missing
// `baseVersion` first. Present fields replace stored values.

/** A program's rubric list as submitted: entries trimmed, repeated codes refused at the repeat's path. */
const programRubricsInput = z
  .array(z.strictObject({ rubricCode: singleLineText({ min: 1 }), weight: rubricWeightSchema }))
  .superRefine((rubrics, ctx) => {
    reportRepeats(rubrics, ctx, 'rubricCode', (code) => code.trim(), 'This rubric is already listed.');
  }, whenArray);

/** An optional zero-based list position. */
const positionSchema = z.number().int().min(0).optional();

/**
 * The `programs.update` body: any of the four content fields and a reason.
 * @spec MDATA-WRITE-009, MDATA-PROG-006, MDATA-PROG-008, MDATA-PROG-010, MDATA-PROG-012, MDATA-PROG-017, MDATA-PROG-020, MDATA-RTN-020, MDATA-BAND-001, MDATA-BAND-002, MDATA-BAND-003
 */
export const programUpdateSchema = z.strictObject({
  baseVersion: baseVersionSchema,
  name: singleLineText({ min: 1, max: LIMITS.programName }).optional(),
  description: multilineText({ max: LIMITS.programDescription }).optional(),
  rubrics: programRubricsInput.optional(),
  classificationBands: classificationBandsSchema.optional(),
  reason: reasonSchema,
});

/**
 * The `programs.deactivate` body.
 * @spec MDATA-WRITE-018
 */
export const deactivateProgramRequestSchema = z.strictObject({
  baseVersion: baseVersionSchema,
  reason: reasonSchema,
  confirmOpenWork: z.boolean().optional(),
});

const encounterTypeLabel = singleLineText({ min: 1, max: LIMITS.encounterTypeLabel });
const returnReasonLabel = singleLineText({ min: 1, max: LIMITS.returnReasonLabel });

/**
 * @spec MDATA-WRITE-010, MDATA-ENC-002, MDATA-ENC-005
 */
export const addEncounterTypeSchema = z.strictObject({ baseVersion: baseVersionSchema, label: encounterTypeLabel, position: positionSchema });

/**
 * @spec MDATA-WRITE-010, MDATA-ENC-002, MDATA-ENC-005, MDATA-ENC-012
 */
export const updateEncounterTypeSchema = z.strictObject({
  baseVersion: baseVersionSchema,
  encounterTypeId: z.string().min(1),
  label: encounterTypeLabel.optional(),
  status: statusSchema.optional(),
  position: positionSchema,
});

/**
 * @spec MDATA-WRITE-010
 */
export const removeEncounterTypeSchema = z.strictObject({ baseVersion: baseVersionSchema, encounterTypeId: z.string().min(1) });

/**
 * @spec MDATA-WRITE-019, MDATA-RTN-004, MDATA-RTN-005, MDATA-RTN-007, MDATA-RTN-013
 */
export const addReturnReasonSchema = z.strictObject({
  baseVersion: baseVersionSchema,
  code: returnReasonCodeInput,
  label: returnReasonLabel,
  position: positionSchema,
});

/** The code naming an existing return reason entry: trimmed and lower-cased like a new code. */
const returnReasonCodeReference = z.string().trim().toLowerCase().min(1);

/**
 * @spec MDATA-WRITE-019, MDATA-RTN-007, MDATA-RTN-012, MDATA-RTN-013, MDATA-RTN-015
 */
export const updateReturnReasonSchema = z.strictObject({
  baseVersion: baseVersionSchema,
  code: returnReasonCodeReference,
  label: returnReasonLabel.optional(),
  status: statusSchema.optional(),
  position: positionSchema,
});

/**
 * @spec MDATA-WRITE-019
 */
export const removeReturnReasonSchema = z.strictObject({ baseVersion: baseVersionSchema, code: returnReasonCodeReference });

/**
 * The `rubrics.update` body.
 * @spec MDATA-WRITE-012, MDATA-RUB-004, MDATA-RUB-006, MDATA-RUB-007, MDATA-RUB-009, MDATA-RUB-010, MDATA-RUB-011
 */
export const rubricUpdateSchema = createRubricRequestSchema.partial().extend({ baseVersion: baseVersionSchema, reason: reasonSchema });

/**
 * The `flags.update` body. `programCodes` may be empty here; an Active flag
 * keeping at least one program is the handler's rule on the result.
 * @spec MDATA-WRITE-014, MDATA-FLAG-006, MDATA-FLAG-008, MDATA-FLAG-009, MDATA-FLAG-010, MDATA-FLAG-015
 */
export const flagUpdateSchema = z.strictObject({
  baseVersion: baseVersionSchema,
  kind: z.enum(FLAG_KINDS).optional(),
  name: singleLineText({ min: 1, max: LIMITS.flagName }).optional(),
  description: multilineText({ min: 1, max: LIMITS.flagDescription }).optional(),
  severity: z.enum(FLAG_SEVERITIES).optional(),
  relatedRubricCode: codeReferenceInput,
  programCodes: programCodeList({ trim: true }).optional(),
  reason: reasonSchema,
});

/**
 * The `careNavigators.update` body.
 * @spec MDATA-WRITE-016, MDATA-CN-003, MDATA-CN-005, MDATA-CN-006, MDATA-CN-008, MDATA-CN-009
 */
export const careNavigatorUpdateSchema = createCareNavigatorRequestSchema.partial().extend({ baseVersion: baseVersionSchema, reason: reasonSchema });

/**
 * The `snippets.update` body: any create field, with the create's field rules.
 * @spec MDATA-WRITE-020, MDATA-SNIP-005, MDATA-SNIP-006, MDATA-SNIP-008, MDATA-SNIP-011, MDATA-SNIP-012, MDATA-SNIP-013
 */
export const snippetUpdateSchema = createSnippetRequestSchema.partial().extend({ baseVersion: baseVersionSchema, reason: reasonSchema });

/**
 * The activate, deactivate and restore bodies of every master record.
 * @spec MDATA-LIFE-003
 */
export const lifecycleRequestSchema = z.strictObject({ baseVersion: baseVersionSchema, reason: reasonSchema });

/**
 * The delete body: a reason of at least 10 characters after normalizing.
 * @spec MDATA-LIFE-002
 */
export const deleteRequestSchema = z.strictObject({
  baseVersion: baseVersionSchema,
  reason: multilineText().pipe(z.string().min(10, { error: 'Give a reason of at least 10 characters.' })),
});

/**
 * The `flags.setProgramAssignment` body.
 * @spec MDATA-ASSIGN-004, MDATA-WRITE-003
 */
export const setProgramAssignmentSchema = z.strictObject({
  programCode: z.string().min(1),
  kind: z.enum(FLAG_KINDS),
  items: z.array(z.strictObject({ flagId: z.string().min(1), baseVersion: baseVersionSchema, assigned: z.boolean() })).min(1),
});

/**
 * The `careNavigators.bulkActivate` and `bulkDeactivate` body.
 * @spec MDATA-CN-016, MDATA-WRITE-003
 */
export const bulkCareNavigatorStatusSchema = z.strictObject({
  items: z.array(z.strictObject({ careNavigatorId: z.string().min(1), baseVersion: baseVersionSchema })).min(1),
  reason: reasonSchema,
});
