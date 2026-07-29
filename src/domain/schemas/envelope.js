// DATA's record and request shape schemas (data-platform design, Shared
// conventions: Record envelope, ID formats, Naming; Audit Event Store;
// Repository and JSON Store, Idempotency).
//
// - Building blocks other owners compose into their schemas: the ID schemas
//   of each ID shape, ISO instants, the record envelope fields and the
//   soft-delete `deleted` object, and `recordSchema(shape, { softDelete })`.
// - DATA's own collections: `auditEventSchema` (`auditEvents`) and
//   `idempotencyRecordSchema` (`idempotencyRecords`). Both are append-only
//   entries written by the platform and carry no envelope stamp.
//
// Every object schema is strict, so an unknown key is a failing path. Callers
// validate through `validate` in `./validate.js`.
// @spec DATA-ENV-001, DATA-ENV-011, DATA-ENV-015, DATA-ID-012, DATA-AUDIT-004, DATA-DOMAIN-015
import { z } from 'zod';

import { isEvaluationId, isPrefixedId, isProgramCode } from '../ids.js';
import { multilineText } from './validate.js';

/** ISO 8601 UTC instant with `Z`, as every stored instant is written. */
export const ISO_INSTANT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

/** The record envelope fields the server stamps (DATA-ENV-001), `deleted` included (DATA-ENV-002). */
export const ENVELOPE_FIELDS = Object.freeze([
  'id',
  'version',
  'createdAtIso',
  'createdByUserId',
  'updatedAtIso',
  'updatedByUserId',
  'deleted',
]);

/** An ISO 8601 UTC instant ending in `Z`. */
export const isoInstant = z.string().regex(ISO_INSTANT_RE, { error: 'Must be an ISO 8601 UTC date and time ending in Z.' });

/**
 * The schema of a `<prefix>-<ULID>` ID for one prefix.
 * @param {string} prefix
 */
export function prefixedId(prefix) {
  return z.string().refine((id) => isPrefixedId(id, prefix), { error: `Must be a ${prefix} ID.` });
}

/** An evaluation ID, `EV-<n>`. */
export const evaluationId = z.string().refine(isEvaluationId, { error: 'Must be an evaluation ID.' });

/** A program code: 2 to 16 upper-case letters and digits. */
export const programCode = z.string().refine(isProgramCode, {
  error: 'Must be 2 to 16 upper-case letters and digits.',
});

/**
 * A user reference: a `USR-<ULID>` ID, never a name or an email. Every stored
 * user reference (envelope, deletion marker, audit actor, user record) is
 * built from it.
 * @spec IAM-USER-015
 */
export const userId = prefixedId('USR');

/** A user reference that is null for a job, the system or a system effect. */
export const nullableUserId = userId.nullable();

/** The `deleted` object of a soft-deletable record: present while soft-deleted, otherwise null. */
export const deletedSchema = z
  .strictObject({ atIso: isoInstant, byUserId: nullableUserId, reason: multilineText({ min: 1 }) })
  .nullable();

/**
 * The envelope fields of a keyed-collection record, without `deleted`.
 * @param {import('zod').ZodType} [idSchema] the record's ID schema (default any non-empty string)
 */
export function envelopeShape(idSchema = z.string().min(1)) {
  return {
    id: idSchema,
    version: z.number().int().min(1),
    createdAtIso: isoInstant,
    createdByUserId: nullableUserId,
    updatedAtIso: isoInstant,
    updatedByUserId: nullableUserId,
  };
}

/**
 * The strict schema of a stored keyed-collection record: the envelope fields,
 * `deleted` on a soft-deletable collection only (DATA-ENV-015), and the
 * owner's own fields.
 * @param {Record<string, import('zod').ZodType>} shape the owner's fields
 * @param {{ id?: import('zod').ZodType, softDelete?: boolean }} [options]
 */
export function recordSchema(shape, { id, softDelete = false } = {}) {
  return z.strictObject({
    ...envelopeShape(id),
    ...(softDelete ? { deleted: deletedSchema } : {}),
    ...shape,
  });
}

/** A record reference `{ collection, id, version }`. */
export const changeRefSchema = z.strictObject({
  collection: z.string().min(1),
  id: z.string().min(1),
  version: z.number().int().min(1),
});

/** The error object of the error envelope: `{ code, message, fields, details }`. */
export const errorObjectSchema = z.strictObject({
  code: z.string().regex(/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/),
  message: z.string().min(1),
  fields: z.record(z.string(), z.string()),
  details: z.record(z.string(), z.unknown()),
});

/** Transaction sources. */
export const AUDIT_SOURCES = Object.freeze(['user', 'job', 'seed', 'system']);

/** `<entity>.<verb_past>`, both lower_snake_case. */
const AUDIT_ACTION_RE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*\.[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;
const ENTITY_TYPE_RE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;

/** A stored audit event (Audit Event Store). */
export const auditEventSchema = z.strictObject({
  id: prefixedId('AUD'),
  atIso: isoInstant,
  actorUserId: nullableUserId,
  actorRole: z.string().min(1).nullable(),
  actorNameSnapshot: z.string().min(1),
  source: z.enum(AUDIT_SOURCES),
  jobName: z.string().min(1).nullable().optional(),
  requestId: z.string().min(1).nullable().optional(),
  action: z.string().regex(AUDIT_ACTION_RE, { error: 'Must be an <entity>.<verb_past> action code.' }),
  entityType: z.string().regex(ENTITY_TYPE_RE, { error: 'Must be a lower_snake_case entity key.' }),
  entityId: z.string().min(1).nullable(),
  programCode: programCode.nullable(),
  reason: z.string().nullable().optional(),
  changes: z.array(z.strictObject({ field: z.string().min(1), from: z.unknown(), to: z.unknown() })).optional(),
  details: z.record(z.string(), z.unknown()),
});

/** One recorded outcome of a per-item bulk request. */
const bulkResultSchema = z.strictObject({
  id: z.string().min(1),
  outcome: z.enum(['applied', 'failed']),
  error: errorObjectSchema.optional(),
});

/** A stored idempotency record (Repository and JSON Store, Idempotency). */
export const idempotencyRecordSchema = z.strictObject({
  id: prefixedId('IDK'),
  userId: z.string().min(1),
  key: z.string().min(1),
  method: z.string().min(1),
  path: z.string().min(1),
  bodyHash: z.string().regex(/^[0-9a-f]{64}$/, { error: 'Must be a SHA-256 hex digest.' }),
  status: z.number().int().min(200).max(299),
  primary: changeRefSchema.nullable().optional(),
  effects: z.strictObject({ created: z.array(changeRefSchema), changed: z.array(changeRefSchema) }).optional(),
  results: z.array(bulkResultSchema).optional(),
  responseData: z.unknown().optional(),
  createdAtIso: isoInstant,
});
