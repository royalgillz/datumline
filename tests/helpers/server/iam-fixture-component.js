// The `iamfix` test component: a small program-scoped collection with
// creates and actions whose permissions are declared through IAM's
// `iam.declarePermissions`, so API tests in sub-slice 2b can drive the real
// IAM component (canSee, scopeFilter, canPerform, project, the Actor rebuilt
// inside the writer) through DATA's action entry before any business
// component exists. Never part of the production component list.
//
// Why the collection is named `snippets`: IAM's `canSee` is a per-collection
// table (identity-access design, Visibility by collection) and names no rule
// for a collection it does not know. The `snippets` row is the one row that
// is pure program scope with no capability and no owner-specific data:
// Administrators see every record (soft-deleted ones with includeDeleted),
// every program-scoped role sees the non-deleted records whose `programCode`
// is in the actor's `programCodes` (IAM-VIS-045, IAM-VIS-046). MDATA owns the
// real `snippets` collection from slice 4; this assembly includes no MDATA,
// so the fixture registers the collection and the `SNP` prefix itself with
// its own small record shape. Nothing here describes MDATA's snippets.
//
// Permission declarations (identity-access design, Code modules, Permission
// declarations):
//   - `snippets.create`  requires `evaluation.author` (QAS only), no predicate;
//   - `snippets.approve` requires `evaluation.review` (QA Lead only), with the
//     responsibility predicate "the record's ownerUserId is the actor";
//   - `snippets.rename`  requires `evaluation.author` or `evaluation.review`
//     (alternatives), no predicate.
// The approve body also accepts `role`, `programCodes` and `actorUserId`, which
// the handler ignores, so a test can show that authorization never reads the
// request body (IAM-APPLY-012).
//
// The `iamfix.touch` job renames the first non-deleted snippet in a job
// transaction (job actor), for IAM-ACTOR-003.
//
// Test data only: no record holds PHI.
// @spec IAM-IFACE-009

import { z } from 'zod';

import { AppError } from '../../../server/http/errors.js';

export const IAMFIX_KEY = 'iamfix';
export const IAMFIX_OWNER = 'IAMFIX';
export const IAMFIX_COLLECTION = 'snippets';
export const IAMFIX_PREFIX = 'SNP';
export const IAMFIX_JOB = 'iamfix.touch';

/** The action strings the fixture declares, as DATA passes them to canPerform. */
export const IAMFIX_ACTIONS = Object.freeze({
  create: 'snippets.create',
  approve: 'snippets.approve',
  rename: 'snippets.rename',
});

const isoInstant = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/);
const nullableUserId = z.string().nullable();

export const iamfixRecordSchema = z.strictObject({
  id: z.string(),
  version: z.number().int().min(1),
  createdAtIso: isoInstant,
  createdByUserId: nullableUserId,
  updatedAtIso: isoInstant,
  updatedByUserId: nullableUserId,
  deleted: z.strictObject({ atIso: isoInstant, byUserId: nullableUserId, reason: z.string() }).nullable(),
  name: z.string().min(1).max(100),
  programCode: z.string(),
  ownerUserId: z.string().nullable(),
  status: z.enum(['open', 'approved']),
});

const inputSchemas = {
  create: z.strictObject({ name: z.string().min(1).max(100), programCode: z.string().min(2).max(16) }),
  approve: z.strictObject({
    baseVersion: z.number().int(),
    role: z.string().optional(),
    programCodes: z.array(z.string()).optional(),
    actorUserId: z.string().optional(),
  }),
  rename: z.strictObject({ baseVersion: z.number().int(), name: z.string().min(1).max(100) }),
};

function ref(id) {
  return { collection: IAMFIX_COLLECTION, id };
}

function actorUserIdOf(ctx) {
  return ctx?.actor?.system ? null : ctx?.actor?.userId ?? null;
}

/** Responsibility predicate of `snippets.approve`: the actor owns the record. */
export function ownsSnippet(actor, record) {
  return Boolean(record) && record.ownerUserId === actor.userId;
}

/**
 * @param {{ responsibility?: (actor: object, record: object) => boolean }} [opts]
 *   responsibility replaces ownsSnippet for `snippets.approve` (for a spy).
 */
export function createIamFixtureComponent(opts = {}) {
  const responsibility = opts.responsibility ?? ownsSnippet;
  const jobRuns = [];

  async function create(tx, ctx) {
    const id = await tx.allocateId(IAMFIX_PREFIX);
    await tx.insert(IAMFIX_COLLECTION, {
      id,
      deleted: null,
      name: ctx.input.name,
      programCode: ctx.input.programCode,
      ownerUserId: actorUserIdOf(ctx),
      status: 'open',
    });
    await tx.appendAudit({ action: 'snippet.created', entityType: 'snippet', entityId: id, programCode: ctx.input.programCode, details: {} });
    return { primary: ref(id) };
  }

  async function approve(tx, ctx) {
    const record = ctx.record;
    if (record.status !== 'open') {
      throw new AppError({
        code: 'INVALID_TRANSITION',
        status: 409,
        message: 'This snippet is already approved.',
        details: { status: record.status, version: record.version, allowedFrom: ['open'], deleted: false },
      });
    }
    await tx.update(IAMFIX_COLLECTION, record.id, { ...structuredClone(record), status: 'approved' }, { baseVersion: ctx.input.baseVersion });
    await tx.appendAudit({ action: 'snippet.approved', entityType: 'snippet', entityId: record.id, programCode: record.programCode, details: {} });
    return { primary: ref(record.id) };
  }

  async function rename(tx, ctx) {
    const record = ctx.record;
    await tx.update(IAMFIX_COLLECTION, record.id, { ...structuredClone(record), name: ctx.input.name }, { baseVersion: ctx.input.baseVersion });
    await tx.appendAudit({ action: 'snippet.updated', entityType: 'snippet', entityId: record.id, programCode: record.programCode, details: {} });
    return { primary: ref(record.id) };
  }

  async function touch(ctx) {
    jobRuns.push({ runId: ctx.runId ?? null });
    await ctx.transact(async (tx) => {
      const records = [].concat((await tx.list(IAMFIX_COLLECTION, {})) ?? []).filter((r) => !r.deleted);
      if (records.length === 0) return;
      const first = records[0];
      await tx.update(IAMFIX_COLLECTION, first.id, { ...structuredClone(first), name: `${first.name} (touched)` }, {});
      await tx.appendAudit({ action: 'snippet.updated', entityType: 'snippet', entityId: first.id, programCode: first.programCode, details: {} });
    });
  }

  function register(platform) {
    platform.prefix(IAMFIX_PREFIX, { owner: IAMFIX_OWNER, record: 'IAM fixture record' });
    platform.collection(IAMFIX_COLLECTION, {
      owner: IAMFIX_OWNER,
      schema: iamfixRecordSchema,
      idKind: IAMFIX_PREFIX,
      softDelete: true,
      appendOnly: false,
      appendOnlyArrays: [],
      immutableElements: {},
      naturalKeys: [],
      references: {},
      reads: true,
    });
    platform.action({ collection: IAMFIX_COLLECTION, name: 'create', kind: 'create', schema: inputSchemas.create, handler: create });
    platform.action({ collection: IAMFIX_COLLECTION, name: 'approve', kind: 'record', schema: inputSchemas.approve, handler: approve });
    platform.action({ collection: IAMFIX_COLLECTION, name: 'rename', kind: 'record', schema: inputSchemas.rename, handler: rename });
    platform.job({ name: IAMFIX_JOB, owner: IAMFIX_OWNER, everyMs: 3_600_000, triggers: [], run: touch });

    const declarePermissions = platform.use('iam.declarePermissions');
    declarePermissions([
      { action: IAMFIX_ACTIONS.create, capability: 'evaluation.author' },
      { action: IAMFIX_ACTIONS.approve, capability: 'evaluation.review', responsibility },
      { action: IAMFIX_ACTIONS.rename, capability: ['evaluation.author', 'evaluation.review'] },
    ]);
  }

  return { key: IAMFIX_KEY, register, jobRuns };
}
