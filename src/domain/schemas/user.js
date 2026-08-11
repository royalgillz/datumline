// IAM's `users` schemas (identity-access design, User Records and Lifecycle,
// User record; data-platform design, Shared Domain Module, "Schema
// validation"). Callers validate through `validate` in `./validate.js`.
//
// - `userRecordSchema`: the stored `users` record. The shared record envelope
//   with an `id` of `USR-<ULID>` and no `deleted` key (users are not
//   soft-deletable), plus `name`, `email`, `role`, `programCodes`, `status`,
//   `deactivation` and `credentialState`. Cross-field rules: an Administrator
//   holds `programCodes: []`; `deactivation` is null while active and
//   `{ atIso, byUserId, reason? }` while inactive; the stored email is
//   lower-cased.
// - `createUserRequestSchema`: the `POST /api/users` body
//   `{ name, email, role, programCodes }`. Email lower-casing, email
//   uniqueness, program existence and the Administrator's empty program list
//   are handler rules (`server/services/users.js`), checked after this shape.
// - The bodies of the user actions and the access-change preview, fields
//   flat beside `baseVersion`: `userUpdateSchema` (`name`, `email`, `role`,
//   `programCodes`, `confirmedOpenWorkIds`, each optional),
//   `userDeactivateSchema` (`reason`, `confirmedOpenWorkIds`),
//   `userVersionSchema` (reactivate, revokeSessions), `issueSetupLinkSchema`
//   (`purpose`), `issueSetupLinksSchema` (DATA's per-item items
//   `{ id, baseVersion }`; the route maps the API's `userId` to `id`) and
//   `accessChangePreviewSchema` (`userId`, `role`, `programCodes`,
//   `status`). No body takes a password: a password key is a failing path.
//
// IAM stores no lead field (Lead relationship) and no role display label:
// both schemas are strict, so such a key is a failing path.
// @spec IAM-TOKEN-001, IAM-ADMIN-003, IAM-ADMIN-010
// @spec IAM-USER-001, IAM-USER-003, IAM-USER-004, IAM-USER-005, IAM-USER-007, IAM-USER-008, IAM-USER-009, IAM-USER-010, IAM-USER-011, IAM-USER-012, IAM-ROLE-002, IAM-ROLE-005, IAM-SCOPE-003, IAM-LEAD-001
import { z } from 'zod';

import { ROLE_KEYS } from '../capabilities.js';
import { isoInstant, programCode, recordSchema, userId } from './envelope.js';
import { multilineText } from './validate.js';

/** The longest email address a user may hold. */
export const EMAIL_MAX_LENGTH = 254;

/** The longest display name, counted after trimming. */
export const NAME_MAX_LENGTH = 100;

/** The two user statuses. */
export const USER_STATUSES = Object.freeze(['active', 'inactive']);

/**
 * The kinds of a user's open work in an access-change preview and in
 * `details.openWork` (identity-access design, Access changes): a draft or a
 * returned evaluation the user authors, an `assigned_ops` coaching, and an
 * evaluation whose open SLA attempt the user owns by name.
 */
export const OPEN_WORK_KINDS = Object.freeze(['draft', 'returned', 'coaching', 'sla_owner']);

/** The purposes of a setup, reset or link token. */
export const TOKEN_PURPOSES = Object.freeze(['setup', 'reset', 'link']);

/** A display name: 1 to 100 characters after trimming, not unique. Parsed trimmed. */
const nameSchema = z.string().trim().min(1).max(NAME_MAX_LENGTH);

/** A syntactically valid email address of at most 254 characters. */
const emailSchema = z.email().max(EMAIL_MAX_LENGTH);

/** One of the six role keys, never a display label. */
const roleSchema = z.enum(ROLE_KEYS);

/** The user's program codes; empty is the no-program state. */
const programCodesSchema = z.array(programCode);

/** The deactivation facts held while a user is inactive. */
const deactivationSchema = z.strictObject({
  atIso: isoInstant,
  byUserId: userId,
  reason: multilineText().nullable().optional(),
});

/** The non-secret summary of a user's credentials (IAM-USER-012). */
const credentialStateSchema = z.strictObject({
  hasPassword: z.boolean(),
  linkedProviders: z.array(z.string().min(1)),
  pendingLink: z.strictObject({ purpose: z.enum(TOKEN_PURPOSES), expiresAtIso: isoInstant }).nullable(),
});

/** Runs a record rule whenever the value is an object, so every failing path is reported together. */
const whenObject = { when: (payload) => payload.value !== null && typeof payload.value === 'object' };

/**
 * The stored `users` record.
 * @spec IAM-USER-001, IAM-USER-003, IAM-USER-004, IAM-USER-005, IAM-USER-007, IAM-USER-008, IAM-USER-009, IAM-USER-010, IAM-USER-011, IAM-USER-012, IAM-SCOPE-003
 */
export const userRecordSchema = recordSchema(
  {
    name: nameSchema,
    email: emailSchema,
    role: roleSchema,
    programCodes: programCodesSchema,
    status: z.enum(USER_STATUSES),
    deactivation: deactivationSchema.nullable(),
    credentialState: credentialStateSchema,
  },
  { id: userId },
).superRefine((user, ctx) => {
  if (typeof user.email === 'string' && user.email !== user.email.toLowerCase()) {
    ctx.addIssue({ code: 'custom', path: ['email'], message: 'Must be stored in lower case.' });
  }
  if (user.role === 'administrator' && Array.isArray(user.programCodes) && user.programCodes.length > 0) {
    ctx.addIssue({ code: 'custom', path: ['programCodes'], message: 'An Administrator holds no program codes.' });
  }
  if (user.status === 'active' && user.deactivation != null) {
    ctx.addIssue({ code: 'custom', path: ['deactivation'], message: 'Must be empty while the user is active.' });
  }
  if (user.status === 'inactive' && user.deactivation === null) {
    ctx.addIssue({ code: 'custom', path: ['deactivation'], message: 'This field is required while the user is inactive.' });
  }
}, whenObject);

/**
 * The `POST /api/users` request body.
 * @spec IAM-USER-003, IAM-USER-004, IAM-USER-007, IAM-USER-008, IAM-ROLE-005
 */
export const createUserRequestSchema = z.strictObject({
  name: nameSchema,
  email: emailSchema,
  role: roleSchema,
  programCodes: programCodesSchema,
});

/** A record action's `baseVersion` (DATA-CONC-001). */
const baseVersion = z.number().int();

/** The IDs of the open work an access change confirms (IAM-ACCESS-005). */
const confirmedOpenWorkIds = z.array(z.string().min(1)).default([]);

/**
 * The `update` body: the fields that change, flat beside `baseVersion`.
 * @spec IAM-ADMIN-003, IAM-ADMIN-010, IAM-ACCESS-005
 */
export const userUpdateSchema = z.strictObject({
  baseVersion,
  name: nameSchema.optional(),
  email: emailSchema.optional(),
  role: roleSchema.optional(),
  programCodes: programCodesSchema.optional(),
  confirmedOpenWorkIds,
});

/**
 * The `deactivate` body; the reason is optional multiline text.
 * @spec IAM-ADMIN-003, IAM-ADMIN-015, IAM-ACCESS-005
 */
export const userDeactivateSchema = z.strictObject({
  baseVersion,
  reason: multilineText().nullable().optional(),
  confirmedOpenWorkIds,
});

/** The `reactivate` and `revokeSessions` body. */
// @spec IAM-ADMIN-003
export const userVersionSchema = z.strictObject({ baseVersion });

/**
 * The `issueSetupLink` body.
 * @spec IAM-ADMIN-003, IAM-TOKEN-001
 */
export const issueSetupLinkSchema = z.strictObject({ baseVersion, purpose: z.enum(TOKEN_PURPOSES) });

/** The `issueSetupLinks` body as DATA's per-item mode reads it. */
// @spec IAM-TOKEN-017
export const issueSetupLinksSchema = z.strictObject({
  items: z.array(z.strictObject({ id: userId, baseVersion })).min(1),
});

/**
 * The `accessChangePreview` query body: the proposed access.
 * @spec IAM-ADMIN-022
 */
export const accessChangePreviewSchema = z.strictObject({
  userId,
  role: roleSchema,
  programCodes: programCodesSchema,
  status: z.enum(USER_STATUSES),
});
