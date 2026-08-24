// The shared service-layer action entry (data-platform design: Module Map
// `server/services/action-entry.js`; Check order; Module contracts: Actors,
// Action handlers; Optimistic concurrency; Repository and JSON Store:
// Idempotency).
//
// Every create and action, whether it arrives over HTTP or from the seed
// generator, runs through run(request). The entry applies Check order steps 6
// to 11 around the owner's handler:
//
//   6  Idempotency-Key present, then lookup: replay, IDEMPOTENCY_CONFLICT,
//      REQUEST_IN_PROGRESS (the key is held in flight until the request ends)
//   7  body schema (strict): VALIDATION_FAILED, together with the platform's
//      own body rules: no record envelope field as record content
//      (DATA-ENV-002, DATA-STORE-024) and an integer baseVersion on a record
//      action and on every bulk item (DATA-CONC-001); every failing path is
//      listed
//      pre-action activations for actions declared attemptChanging, run even
//      when DL_JOBS=off, with the request's ID and source (DATA-CHECK-015,
//      DATA-CHECK-017, DATA-JOB-015)
//   8  the writer queue: STORE_BUSY (the repository's writer)
//      inside the transaction: the Actor rebuilt from the user record
//      (UNAUTHENTICATED, deactivated), then
//   9  visibility of the primary record: NOT_FOUND
//   10 baseVersion: STALE_VERSION with the latest projected record
//   11 permission: FORBIDDEN or NOT_CURRENT_OWNER, details.action
//   12.1 a soft-deleted record: INVALID_TRANSITION with details.deleted true
//      for every action except the collection's registered restoreAction
//      (DATA-STORE-014, DATA-CHECK-011)
//
// The rest of steps 12 and 13 belong to the handler; steps 14 and 15 to the
// repository. The handler's tx passes the request's baseVersion on every
// tx.update of the primary record or of a bulk item when the handler leaves
// it out (DATA-REPO-014). run resolves to { status, body, headers } for the
// route to send; a response's record data (create, action, per-item bulk
// item, replay) is the record as a standard read by the same actor returns
// it: defaults, section defaults, iam.project, then the collection's decorate.

import { isAuditExempt } from '../audit/audit-store.js';
import { UNPUBLISHED_COLLECTIONS } from '../live/change-log.js';
import { actionBody, bulkResultsBody, collectionPath, locationFor } from '../http/envelope.js';
import { AppError, invalidTransition, isAppError, toErrorBody } from '../http/errors.js';
import { fingerprint, requireIdempotencyKey } from '../http/idempotency.js';
import { validateRequest } from '../http/validate.js';
import { ENVELOPE_INPUT_FIELDS } from '../registry.js';
import { StaleVersion } from '../repo/errors.js';

const UNPUBLISHED = new Set(UNPUBLISHED_COLLECTIONS);

/** The job whose due work runs before an attempt-changing action (SLA's activations). */
export const PRE_ACTION_JOB = 'sla.activations';

function notFound() {
  return new AppError({ code: 'NOT_FOUND', status: 404, message: 'This record was not found.' });
}

function unknownAction(collection, name) {
  return new AppError({ code: 'NOT_FOUND', status: 404, message: `There is no ${name} action on ${collectionPath(collection)}.` });
}

function deactivated() {
  return new AppError({
    code: 'UNAUTHENTICATED',
    status: 401,
    message: 'Your access was turned off. Ask an Administrator for help.',
    details: { reason: 'deactivated' },
  });
}

function permissionError(code, action) {
  const message =
    code === 'NOT_CURRENT_OWNER'
      ? 'Only the current owner can take this action.'
      : 'Your role or program access does not allow this action.';
  return new AppError({ code, status: 403, message, details: { action } });
}

function invalidBody(fields) {
  return new AppError({ code: 'VALIDATION_FAILED', status: 422, message: 'Some values need attention.', fields });
}

const ENVELOPE_FIELD_MESSAGE = 'The server sets this field. Leave it out of the request.';
const BASE_VERSION_MESSAGE = 'Send the version of the record you edited, as a whole number.';

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * The platform's own body rules for step 7, on the raw request body: no
 * record envelope field as content of the record being created or changed
 * (at the top level, or in a bulk item beside its id), and an integer
 * baseVersion on a record action and on every item of a bulk action.
 * @returns {Record<string, string>} failing paths
 */
// @spec DATA-ENV-002, DATA-STORE-024, DATA-CONC-001
export function platformBodyFields(action, body) {
  const fields = {};
  if (!isPlainObject(body)) return fields;
  for (const field of ENVELOPE_INPUT_FIELDS) if (Object.hasOwn(body, field)) fields[field] = ENVELOPE_FIELD_MESSAGE;
  if (action.kind === 'record' && !Number.isInteger(body.baseVersion)) fields.baseVersion = BASE_VERSION_MESSAGE;
  if (action.bulkMode && Array.isArray(body.items)) {
    body.items.forEach((item, n) => {
      if (!isPlainObject(item)) return;
      for (const field of ENVELOPE_INPUT_FIELDS) {
        if (field !== 'id' && Object.hasOwn(item, field)) fields[`items.${n}.${field}`] = ENVELOPE_FIELD_MESSAGE;
      }
      if (!Number.isInteger(item.baseVersion)) fields[`items.${n}.baseVersion`] = BASE_VERSION_MESSAGE;
    });
  }
  return fields;
}

function isUserActive(user) {
  return Boolean(user) && (user.status === undefined || user.status === 'active');
}

/** The URL path of an action, as the endpoint style shapes it. */
export function actionPath(action, targetId) {
  const base = `/api/${collectionPath(action.collection)}`;
  if (action.kind === 'create') return base;
  if (action.kind === 'collection') return `${base}/actions/${action.name}`;
  return `${base}/${encodeURIComponent(targetId)}/actions/${action.name}`;
}

/**
 * Builds the action entry of one assembly.
 * @param {{
 *   registry: object,
 *   repo: object,
 *   runner?: object | null,
 *   iam: { canSee: Function, canPerform: Function, project: Function, userById: Function, buildActor: Function },
 *   idempotency: ReturnType<typeof import('../http/idempotency.js').createIdempotency>,
 *   clock?: { nowIso(): string },
 *   logger?: object,
 * }} options
 * @returns {{ run(request: object): Promise<{ status: number, body: object, headers: object }>, idempotency: object }}
 */
// @spec DATA-CHECK-001, DATA-CHECK-006, DATA-CHECK-007, DATA-CHECK-008, DATA-CHECK-009, DATA-CONC-002, DATA-CONC-007, DATA-CONC-008, DATA-CONC-009, DATA-CONC-010, DATA-CONC-011, DATA-IDEM-001, DATA-IDEM-003, DATA-IDEM-006, DATA-IDEM-008, DATA-IDEM-012, DATA-API-023, DATA-API-025, DATA-AUDIT-022, DATA-AUDIT-024
export function createActionEntry({ registry, repo, runner = null, iam, idempotency, clock = null, logger = null }) {
  if (!registry || !repo || !iam || !idempotency) throw new TypeError('createActionEntry needs registry, repo, iam and idempotency.');

  /** A read view over the committed snapshot, for IAM calls made outside a transaction. */
  function committedView() {
    return Object.freeze({
      get: (collection, id) => repo.get(collection, id),
      list: (collection, query = {}) => repo.list(collection, query),
      now: clock?.nowIso?.() ?? null,
    });
  }

  function buildActor(view, request) {
    const user = request.actorUserId ? iam.userById(view, request.actorUserId) : null;
    if (!isUserActive(user)) return null;
    return iam.buildActor(user, { sessionId: request.sessionId ?? null, provider: request.provider ?? null });
  }

  function project(collection, record, actor) {
    return record ? iam.project(collection, record, actor, {}) : null;
  }

  function canSee(actor, collection, record) {
    return Boolean(record) && iam.canSee(actor, collection, record) === true;
  }

  /**
   * A committed record as a create or action response carries it, the same
   * as a standard read by the same actor: the collection's defaults and
   * section defaults, iam.project, then the collection's `decorate`
   * (Registration options: `defaults`, `decorate`). Never used for
   * details.latest, effects refs or change refs.
   */
  // @spec DATA-API-039, DATA-API-041
  function responseRecord(collection, record, actor) {
    if (!record) return null;
    const stored = typeof registry.withReadDefaults === 'function' ? registry.withReadDefaults(collection, record) : record;
    const projected = iam.project(collection, stored, actor, {});
    const decorate = registry.collectionFor?.(collection)?.decorate ?? null;
    if (projected == null || !decorate) return projected;
    const view = committedView();
    return decorate(projected, { stored, actor, view, now: view.now ?? new Date().toISOString() });
  }

  /**
   * Rebuilds the Actor inside the writer from the user record read through
   * `tx` and makes it the transaction's actor; an inactive or missing user is
   * 401 UNAUTHENTICATED with reason deactivated, before anything is written.
   */
  // @spec IAM-PIPE-020, IAM-PIPE-025, DATA-CHECK-013, DATA-CHECK-014
  function rebuildActor(tx, request, txActor) {
    const actor = buildActor(tx, request);
    if (!actor) throw deactivated();
    for (const key of Object.keys(txActor)) delete txActor[key];
    Object.assign(txActor, actor);
    return actor;
  }

  /**
   * Step 11 for the requested action only: canPerform is asked about the
   * create or action the user sent, never about the handler's systemEffect
   * writes, and never for the job actor (DATA's System actor rule).
   */
  // @spec IAM-ACTOR-003
  // @spec EVAL-CHECK-012
  function assertPermitted(actor, action, record) {
    const name = `${action.collection}.${action.name}`;
    const refusal = iam.canPerform(actor, name, record ?? null);
    if (refusal) throw permissionError(refusal === 'NOT_CURRENT_OWNER' ? 'NOT_CURRENT_OWNER' : 'FORBIDDEN', name);
  }

  /** The restore action of a soft-deletable collection, or null. */
  function restoreActionOf(collection) {
    return registry.collectionFor?.(collection)?.restoreAction ?? null;
  }

  /**
   * Step 12.1: a soft-deleted record refuses every action except its
   * collection's registered restore action.
   */
  // @spec DATA-STORE-014, DATA-ERR-015, DATA-CHECK-011
  function assertNotDeleted(action, record) {
    if (record?.deleted && action.name !== restoreActionOf(action.collection)) throw invalidTransition(record, []);
  }

  /**
   * The tx a handler receives: tx.update of a record the request names with a
   * baseVersion (the primary record, or a bulk item) carries that baseVersion
   * when the handler leaves it out.
   */
  // @spec DATA-REPO-014
  function handlerTx(tx, collection, baseVersions) {
    const update = (target, id, nextRecord, options = {}) => {
      const opts = options ?? {};
      const known = target === collection && baseVersions.has(id) && (opts.baseVersion === undefined || opts.baseVersion === null);
      return tx.update(target, id, nextRecord, known ? { ...opts, baseVersion: baseVersions.get(id) } : opts);
    };
    return Object.create(tx, { update: { value: update, enumerable: true } });
  }

  /** Steps 9 to 11 for one record: visibility, baseVersion, permission. */
  // @spec DATA-CHECK-008, DATA-CHECK-009, DATA-CONC-002, DATA-CONC-003
  // @spec EVAL-CHECK-002, EVAL-CHECK-003
  function checkRecord(tx, actor, action, id, baseVersion) {
    const record = tx.get(action.collection, id);
    if (!canSee(actor, action.collection, record)) throw notFound();
    if (baseVersion !== record.version) {
      throw new StaleVersion({
        collection: action.collection,
        id,
        baseVersion,
        version: record.version,
        latest: project(action.collection, record, actor),
      });
    }
    assertPermitted(actor, action, record);
    assertNotDeleted(action, record);
    return record;
  }

  /** Steps 9 to 11 for every item of an all-or-nothing bulk action. */
  // @spec DATA-CONC-007, DATA-CONC-008
  function checkAllItems(tx, actor, action, items) {
    const records = [];
    for (const item of items) {
      const record = tx.get(action.collection, item.id);
      if (!canSee(actor, action.collection, record)) throw notFound();
      records.push(record);
    }
    const stale = [];
    const latest = {};
    items.forEach((item, i) => {
      const record = records[i];
      if (item.baseVersion !== record.version) {
        stale.push({ collection: action.collection, id: record.id, version: record.version });
        latest[record.id] = project(action.collection, record, actor);
      }
    });
    if (stale.length > 0) {
      throw new AppError({
        code: 'STALE_VERSION',
        status: 409,
        message:
          stale.length === 1
            ? `${stale[0].id} was changed by someone else. Reload to see the latest version.`
            : `${stale.length} of the selected records were changed by someone else. Reload to see the latest versions.`,
        details: { stale, latest },
      });
    }
    for (const record of records) assertPermitted(actor, action, record);
    for (const record of records) assertNotDeleted(action, record);
    return records;
  }

  function errorObject(error, requestId) {
    if (!isAppError(error)) {
      logger?.error?.(`Unexpected failure in a bulk item of request ${requestId}.`, {
        requestId,
        details: { name: error?.name ?? null, message: String(error?.message ?? error) },
      });
    }
    return toErrorBody(error, requestId).error;
  }

  function effectsOf(commit) {
    const changes = (commit?.changes ?? []).filter((c) => !UNPUBLISHED.has(c.collection));
    return {
      created: changes.filter((c) => c.op === 'created'),
      changed: changes.filter((c) => c.op !== 'created'),
    };
  }

  /**
   * The program whose due activations run before an attempt-changing action:
   * the create body's `programCode` for a create, the target record's
   * `programCode` in the committed snapshot for a record action (null when
   * the target is not found, which step 9 then answers), and null, meaning
   * every program, for a collection action (Check order, Pre-action
   * activations).
   */
  // @spec DATA-JOB-041
  function preActionProgramCode(action, request, input) {
    if (action.kind === 'create') return typeof input?.programCode === 'string' ? input.programCode : null;
    if (action.kind === 'record') {
      const target = request.targetId == null ? null : repo.get(action.collection, request.targetId);
      return typeof target?.programCode === 'string' ? target.programCode : null;
    }
    return null;
  }

  /** Pre-action activations (SLA's due governance activations) before an attempt-changing action. */
  // @spec DATA-CHECK-015, DATA-CHECK-017, DATA-JOB-015, DATA-JOB-041
  // @spec SLA-STAGE-021, SLA-STAGE-022, SLA-STAGE-023
  async function runPreActionActivations(action, request, input) {
    if (!action.attemptChanging || !runner?.has?.(PRE_ACTION_JOB)) return;
    const programCode = preActionProgramCode(action, request, input);
    await runner.run(PRE_ACTION_JOB, { kind: 'pre_action', programCode }, { requestId: request.requestId ?? null, source: request.source ?? 'user' });
  }

  /** One create, record action or plain collection action in one transaction. */
  async function runSingle(action, request, input, idem) {
    const txActor = { userId: request.actorUserId ?? null };
    const { value, commit } = await repo.transact(
      async (tx) => {
        const actor = rebuildActor(tx, request, txActor);
        let record = null;
        if (action.kind === 'record') {
          record = checkRecord(tx, actor, action, request.targetId, input.baseVersion);
        } else {
          // A create has no primary record to check at step 9: a `programCode`
          // its body names is never checked here as visibility, so the owner's
          // handler checks it as business validation and answers a program
          // outside the caller's scope and an unknown one with the same 422 on
          // `programCode` (DATA-CHECK-007).
          // @spec DATA-CHECK-007
          assertPermitted(actor, action, null);
        }
        const ctx = { input, record, actor };
        if (action.kind === 'record') ctx.targetId = request.targetId;
        const baseVersions = new Map(action.kind === 'record' ? [[request.targetId, input.baseVersion]] : []);
        // @spec IAM-ROLE-029: a permitted attempt still meets the owner's record-state rules in its handler.
        return action.handler(handlerTx(tx, action.collection, baseVersions), ctx);
      },
      { actor: txActor, source: request.source ?? 'user', requestId: request.requestId ?? null, idempotency: idem, requireAudit: !isAuditExempt(action.collection, action.name) },
    );

    const status = action.kind === 'create' ? 201 : 200;
    const primary = value?.primary ?? null;
    const actor = Object.keys(txActor).length > 1 ? txActor : buildActor(committedView(), request);
    let data;
    if (primary) data = responseRecord(primary.collection, repo.get(primary.collection, primary.id), actor);
    else data = value?.data ?? null;
    const body = actionBody({
      data,
      effects: effectsOf(commit),
      meta: { storeEpoch: repo.storeEpoch(), storeRev: repo.storeRev(), auditEventIds: commit?.auditEventIds ?? [], idempotentReplay: false },
    });
    const headers = {};
    if (status === 201 && primary) headers.Location = locationFor(primary.collection, primary.id);
    return { status, body, headers };
  }

  /** An all-or-nothing bulk action: one transaction, every item checked first. */
  async function runAllOrNothing(action, request, input, idem) {
    const txActor = { userId: request.actorUserId ?? null };
    const { value, commit } = await repo.transact(
      async (tx) => {
        const actor = rebuildActor(tx, request, txActor);
        checkAllItems(tx, actor, action, input.items ?? []);
        const baseVersions = new Map((input.items ?? []).map((item) => [item.id, item.baseVersion]));
        return action.handler(handlerTx(tx, action.collection, baseVersions), { input, record: null, actor });
      },
      { actor: txActor, source: request.source ?? 'user', requestId: request.requestId ?? null, idempotency: idem, requireAudit: !isAuditExempt(action.collection, action.name) },
    );
    const primary = value?.primary ?? null;
    const data = primary ? responseRecord(primary.collection, repo.get(primary.collection, primary.id), txActor) : (value?.data ?? null);
    const body = actionBody({
      data,
      effects: effectsOf(commit),
      meta: { storeEpoch: repo.storeEpoch(), storeRev: repo.storeRev(), auditEventIds: commit?.auditEventIds ?? [], idempotentReplay: false },
    });
    return { status: 200, body, headers: {} };
  }

  /**
   * A per-item bulk action: one transaction per item in request order, then
   * one transaction writing the request's idempotency record with the outcomes.
   */
  // @spec DATA-CONC-009, DATA-CONC-010, DATA-IDEM-012, DATA-AUDIT-022
  async function runPerItem(action, request, input, idem) {
    const results = [];
    const auditEventIds = [];
    const options = { source: request.source ?? 'user', requestId: request.requestId ?? null };
    for (const item of input.items ?? []) {
      const txActor = { userId: request.actorUserId ?? null };
      try {
        const { commit } = await repo.transact(
          async (tx) => {
            const actor = rebuildActor(tx, request, txActor);
            const record = checkRecord(tx, actor, action, item.id, item.baseVersion);
            const baseVersions = new Map([[item.id, item.baseVersion]]);
            return action.handler(handlerTx(tx, action.collection, baseVersions), { input, record, targetId: item.id, item, actor });
          },
          { ...options, actor: txActor, requireAudit: !isAuditExempt(action.collection, action.name) },
        );
        auditEventIds.push(...(commit?.auditEventIds ?? []));
        results.push({ id: item.id, outcome: 'applied', record: responseRecord(action.collection, repo.get(action.collection, item.id), txActor) });
      } catch (error) {
        // A deactivated user ends the whole request, as in every other transaction.
        if (isAppError(error) && error.code === 'UNAUTHENTICATED') throw error;
        results.push({ id: item.id, outcome: 'failed', error: errorObject(error, request.requestId ?? null) });
      }
    }

    if (idem) {
      const recorded = results.map(({ id, outcome, error }) => (error ? { id, outcome, error } : { id, outcome }));
      const txActor = { userId: request.actorUserId ?? null };
      await repo.transact(async () => undefined, { ...options, actor: txActor, idempotency: { ...idem, results: recorded } });
    }
    const body = bulkResultsBody({
      results,
      meta: { storeEpoch: repo.storeEpoch(), storeRev: repo.storeRev(), auditEventIds, idempotentReplay: false },
    });
    return { status: 200, body, headers: {} };
  }

  /**
   * Runs one create or action.
   * @param {{
   *   collection: string, name: string, targetId?: string, input: unknown,
   *   actorUserId: string | null, sessionId?: string | null, provider?: string | null,
   *   requestId?: string | null, idempotencyKey?: string, source?: 'user' | 'seed',
   *   method?: string, path?: string, headers?: object,
   * }} request
   */
  // @spec DATA-CHECK-001, DATA-CHECK-006, DATA-IDEM-001, DATA-IDEM-003, DATA-IDEM-006
  // @spec EVAL-CHECK-001, EVAL-CHECK-002, EVAL-ACTIVE-008, SLA-STAGE-025
  async function run(request) {
    const action = registry.actionFor(request.collection, request.name);
    if (!action) throw unknownAction(request.collection, request.name);
    const source = request.source ?? 'user';
    const method = String(request.method ?? 'POST').toUpperCase();
    const path = request.path ?? actionPath(action, request.targetId);
    const status = action.kind === 'create' ? 201 : 200;

    // Step 6: the key is required on every user create and action.
    let key = null;
    if (source === 'user' || request.idempotencyKey !== undefined) {
      key = requireIdempotencyKey({ ...(request.headers ?? {}), 'idempotency-key': request.idempotencyKey });
    }
    const userId = request.actorUserId ?? null;

    let held = false;
    try {
      if (key) {
        const found = await idempotency.begin({ userId, key, method, path, body: request.input });
        if (found.kind === 'replay') {
          const actor = buildActor(committedView(), request);
          const replayed = await idempotency.replay(found.record, { actor, project: (collection, record, who) => responseRecord(collection, record, who) });
          return { ...replayed, headers: replayed.headers ?? {}, idempotentReplay: true };
        }
        held = true;
      }

      // Step 7: the body schema and the platform's own body rules, every failing path listed.
      const checked = validateRequest({ body: action.schema }, { body: request.input });
      const platformFields = platformBodyFields(action, request.input);
      if (!checked.ok || Object.keys(platformFields).length > 0) {
        throw invalidBody({ ...(checked.ok ? {} : checked.fields), ...platformFields });
      }
      const input = checked.value.body;

      await runPreActionActivations(action, request, input);

      const idem = key ? { userId, key, ...fingerprint(method, path, request.input), status } : null;
      if (action.bulkMode === 'per_item') return await runPerItem(action, request, input, idem);
      if (action.bulkMode === 'all_or_nothing') return await runAllOrNothing(action, request, input, idem);
      return await runSingle(action, request, input, idem);
    } finally {
      if (held) idempotency.finish({ userId, key });
    }
  }

  return { run, idempotency };
}
