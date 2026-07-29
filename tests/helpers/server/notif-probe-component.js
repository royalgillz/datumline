// The `notifprobe` test component: a producer that hands NOTIF arbitrary
// notification requests through DATA's real unit of work, so the
// notification pipeline tests of sub-slice 2g (area A2) can drive the real
// NOTIF component (`notify(tx, requests)`) with valid and invalid requests from
// an API request, a job transaction and a replayed seed step. Never part of
// the production component list.
//
// What it registers (data-platform design, Component registration):
//   - the prefix `NPRB` and the collection `notifProbes` (one small record per
//     probe transaction, so every probe commit changes a record of its own and
//     a rolled-back commit leaves a visible gap);
//   - three collection actions served at
//     POST /api/notif-probes/actions/<name> and run by the shared action entry:
//       * `emit` `{ requests, label?, invalidRecord? }`: queues `requests`
//         unchanged through `tx.requestNotifications`, then inserts its probe
//         record and appends the `notif_probe.emitted` audit event. With
//         `invalidRecord: true` the probe record fails the collection schema,
//         so the commit fails at validation after NOTIF's `notify` ran;
//       * `editNotification` `{ targetId, changes }` and `editLedger`
//         `{ targetId, changes }`: `tx.update` of that `notifications` or
//         `notificationLedger` record with `changes` merged over it, plus a
//         probe record and the `notif_probe.edited` audit event;
//     each answers `{ data: { probeId, targetId? } }` (`primary: null`);
//   - permission declarations through `iam.declarePermissions` with existing
//     capabilities (identity-access design, capability matrix): `emit` takes
//     any of `system.health`, `evaluation.author`, `evaluation.review`,
//     `evaluation.coach` and `governance.read` (so every role may emit), the
//     two edits take `system.health` (Administrators);
//   - the jobs `notifprobe.emit` (one transaction that inserts a probe record
//     and hands the queued requests to `ctx.notify`) and `notifprobe.failing`
//     (throws while failures are armed, otherwise does nothing);
//   - the route POST /api/test/notif-probe/seed-step (session required): it
//     replays one `emit` through `services.actionEntry.run` as a seed plan step
//     would (data-platform design, Seed generator, step 4): `source: "seed"`,
//     no session (`sessionId: null`, `provider: "seed"`), the body's
//     `actorUserId`, and `requestId` `seed-1-<stepNumber>`.
//
// Test data only: no record holds PHI.

import { z } from 'zod';

import { AppError } from '../../../server/http/errors.js';

export const NOTIF_PROBE_KEY = 'notifprobe';
export const NOTIF_PROBE_OWNER = 'NOTIFPROBE';
export const NOTIF_PROBE_COLLECTION = 'notifProbes';
export const NOTIF_PROBE_PREFIX = 'NPRB';

/** The plan version the seed-step route stamps into `seed-<planVersion>-<stepNumber>`. */
export const NOTIF_PROBE_PLAN_VERSION = 1;

/** The test-only seed replay route. */
export const NOTIF_PROBE_SEED_PATH = '/api/test/notif-probe/seed-step';

export const NOTIF_PROBE_JOBS = Object.freeze({ emit: 'notifprobe.emit', failing: 'notifprobe.failing' });

/** The action strings the probe declares, as DATA passes them to canPerform. */
export const NOTIF_PROBE_ACTIONS = Object.freeze({
  emit: 'notifProbes.emit',
  editNotification: 'notifProbes.editNotification',
  editLedger: 'notifProbes.editLedger',
});

export const NOTIF_PROBE_AUDIT = Object.freeze({ emitted: 'notif_probe.emitted', edited: 'notif_probe.edited' });

/** Existing capabilities that together cover every role (identity-access design, capability matrix). */
export const NOTIF_PROBE_EMIT_CAPABILITIES = Object.freeze(['system.health', 'evaluation.author', 'evaluation.review', 'evaluation.coach', 'governance.read']);

/** The capability of the two edit actions (Administrators only). */
export const NOTIF_PROBE_EDIT_CAPABILITY = 'system.health';

/** The `seed-<planVersion>-<stepNumber>` request ID of a replayed probe step. */
export function seedRequestId(stepNumber) {
  return `seed-${NOTIF_PROBE_PLAN_VERSION}-${stepNumber}`;
}

const isoInstant = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/);
const nullableUserId = z.string().nullable();

export const notifProbeRecordSchema = z.strictObject({
  id: z.string(),
  version: z.number().int().min(1),
  createdAtIso: isoInstant,
  createdByUserId: nullableUserId,
  updatedAtIso: isoInstant,
  updatedByUserId: nullableUserId,
  label: z.string().min(1).max(100),
  action: z.enum(['emit', 'editNotification', 'editLedger', 'job']),
  requestCount: z.number().int().min(0),
  targetId: z.string().nullable(),
});

const inputSchemas = {
  emit: z.strictObject({
    requests: z.array(z.unknown()),
    label: z.string().min(1).max(100).optional(),
    invalidRecord: z.boolean().optional(),
  }),
  edit: z.strictObject({
    targetId: z.string().min(1),
    changes: z.record(z.string(), z.unknown()),
  }),
};

/**
 * Builds the probe component. Its state lives on the returned object, so a
 * test can queue job requests, arm failures and read what ran.
 */
export function createNotifProbeComponent() {
  const state = {
    jobRequests: [],
    failuresArmed: 0,
    jobRuns: [],
    emitted: [],
  };

  async function insertProbeRecord(tx, { label, action, requestCount, targetId = null }) {
    const id = await tx.allocateId(NOTIF_PROBE_PREFIX);
    await tx.insert(NOTIF_PROBE_COLLECTION, { id, label, action, requestCount, targetId });
    return id;
  }

  async function emit(tx, ctx) {
    const requests = structuredClone(ctx.input.requests);
    // Queued first and the probe record written after, so NOTIF's notify runs
    // only once every producer change of the transaction is applied.
    if (requests.length > 0) await tx.requestNotifications(requests);
    const id = await insertProbeRecord(tx, {
      label: ctx.input.label ?? 'emit',
      action: 'emit',
      // A string fails notifProbeRecordSchema, so the commit fails after notify ran.
      requestCount: ctx.input.invalidRecord ? 'not-a-count' : requests.length,
    });
    await tx.appendAudit({ action: NOTIF_PROBE_AUDIT.emitted, entityType: 'notif_probe', entityId: id, programCode: null, details: { requestCount: requests.length } });
    state.emitted.push({ probeId: id, requestId: tx.requestId ?? null, count: requests.length });
    return { primary: null, data: { probeId: id } };
  }

  function editHandler(collection, action) {
    return async (tx, ctx) => {
      const current = await tx.get(collection, ctx.input.targetId);
      if (!current) {
        throw new AppError({ code: 'NOT_FOUND', status: 404, message: 'The record to edit was not found.' });
      }
      const next = { ...structuredClone(current), ...structuredClone(ctx.input.changes) };
      await tx.update(collection, current.id, next);
      const id = await insertProbeRecord(tx, { label: action, action, requestCount: 0, targetId: current.id });
      await tx.appendAudit({ action: NOTIF_PROBE_AUDIT.edited, entityType: 'notif_probe', entityId: id, programCode: null, details: {} });
      return { primary: null, data: { probeId: id, targetId: current.id } };
    };
  }

  async function emitJob(ctx) {
    const requests = state.jobRequests.splice(0);
    state.jobRuns.push({ name: NOTIF_PROBE_JOBS.emit, runId: ctx.runId ?? null, trigger: ctx.trigger ?? null, requestCount: requests.length });
    if (requests.length === 0) return;
    await ctx.transact(async (tx) => {
      await insertProbeRecord(tx, { label: 'job', action: 'job', requestCount: requests.length });
      await ctx.notify(requests);
    });
  }

  async function failingJob(ctx) {
    state.jobRuns.push({ name: NOTIF_PROBE_JOBS.failing, runId: ctx.runId ?? null, trigger: ctx.trigger ?? null, requestCount: 0 });
    if (state.failuresArmed > 0) {
      state.failuresArmed -= 1;
      throw new Error('The notification probe job failed on purpose.');
    }
  }

  function seedRoutes(router, services) {
    router.post(NOTIF_PROBE_SEED_PATH, async (req, res, next) => {
      try {
        const body = req.body ?? {};
        const stepNumber = Number(body.stepNumber);
        const result = await services.actionEntry.run({
          collection: NOTIF_PROBE_COLLECTION,
          name: 'emit',
          input: { requests: body.requests ?? [], label: `seed step ${stepNumber}` },
          actorUserId: body.actorUserId ?? null,
          sessionId: null,
          provider: 'seed',
          requestId: seedRequestId(stepNumber),
          source: 'seed',
        });
        res.status(result.status).json(result.body);
      } catch (error) {
        next(error);
      }
    });
  }

  function register(platform) {
    platform.prefix(NOTIF_PROBE_PREFIX, { owner: NOTIF_PROBE_OWNER, record: 'Notification probe record' });
    platform.collection(NOTIF_PROBE_COLLECTION, {
      owner: NOTIF_PROBE_OWNER,
      schema: notifProbeRecordSchema,
      idKind: NOTIF_PROBE_PREFIX,
      softDelete: false,
      appendOnly: false,
      appendOnlyArrays: [],
      immutableElements: {},
      naturalKeys: [],
      references: {},
      reads: false,
    });
    platform.action({ collection: NOTIF_PROBE_COLLECTION, name: 'emit', kind: 'collection', schema: inputSchemas.emit, handler: emit });
    platform.action({
      collection: NOTIF_PROBE_COLLECTION,
      name: 'editNotification',
      kind: 'collection',
      schema: inputSchemas.edit,
      handler: editHandler('notifications', 'editNotification'),
    });
    platform.action({
      collection: NOTIF_PROBE_COLLECTION,
      name: 'editLedger',
      kind: 'collection',
      schema: inputSchemas.edit,
      handler: editHandler('notificationLedger', 'editLedger'),
    });
    platform.job({ name: NOTIF_PROBE_JOBS.emit, owner: NOTIF_PROBE_OWNER, everyMs: 3_600_000, triggers: [], run: emitJob });
    platform.job({ name: NOTIF_PROBE_JOBS.failing, owner: NOTIF_PROBE_OWNER, everyMs: 3_600_000, triggers: [], run: failingJob });
    platform.routes(seedRoutes, { public: false });

    platform.use('iam.declarePermissions')([
      { action: NOTIF_PROBE_ACTIONS.emit, capability: [...NOTIF_PROBE_EMIT_CAPABILITIES] },
      { action: NOTIF_PROBE_ACTIONS.editNotification, capability: NOTIF_PROBE_EDIT_CAPABILITY },
      { action: NOTIF_PROBE_ACTIONS.editLedger, capability: NOTIF_PROBE_EDIT_CAPABILITY },
    ]);
  }

  return {
    key: NOTIF_PROBE_KEY,
    register,
    state,
    /** Requests the next `notifprobe.emit` run hands to `ctx.notify` (in one transaction). */
    queueJobRequests(requests) {
      state.jobRequests.push(...structuredClone(requests));
    },
    /** Makes the next `count` runs of `notifprobe.failing` throw. */
    armFailures(count = 1) {
      state.failuresArmed += count;
    },
    reset() {
      state.jobRequests.length = 0;
      state.failuresArmed = 0;
      state.jobRuns.length = 0;
      state.emitted.length = 0;
    },
  };
}

/**
 * POST /api/notif-probes/actions/emit as a signed-in client.
 * @param {object} client a session client
 * @param {{ requests: object[], label?: string, invalidRecord?: boolean }} body
 * @param {{ requestId?: string, idempotencyKey?: string }} [opts] requestId is sent as X-Request-Id
 */
export function probeEmit(client, body, { requestId, idempotencyKey } = {}) {
  return client.bulk(NOTIF_PROBE_COLLECTION, 'emit', body, {
    ...(idempotencyKey ? { idempotencyKey } : {}),
    headers: requestId ? { 'X-Request-Id': requestId } : {},
  });
}

/** POST /api/notif-probes/actions/editNotification. */
export function probeEditNotification(client, targetId, changes, { requestId } = {}) {
  return client.bulk(NOTIF_PROBE_COLLECTION, 'editNotification', { targetId, changes }, { headers: requestId ? { 'X-Request-Id': requestId } : {} });
}

/** POST /api/notif-probes/actions/editLedger. */
export function probeEditLedger(client, targetId, changes, { requestId } = {}) {
  return client.bulk(NOTIF_PROBE_COLLECTION, 'editLedger', { targetId, changes }, { headers: requestId ? { 'X-Request-Id': requestId } : {} });
}

/**
 * POST /api/test/notif-probe/seed-step: one `emit` replayed as seed step
 * `stepNumber` acting as `actorUserId`.
 */
export function probeSeedStep(client, { stepNumber, actorUserId, requests }) {
  return client.post(NOTIF_PROBE_SEED_PATH, { stepNumber, actorUserId, requests }, { idempotencyKey: null });
}
