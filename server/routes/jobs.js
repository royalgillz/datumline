// Job routes (data-platform design: Background Job Runner "Control", Module
// contracts "Platform route bodies"; Module Map `server/routes/jobs.js`).
//
//   GET  /api/jobs                       { data: [run records] } sorted by job name
//   POST /api/jobs/:jobName/actions/run  body {}, Idempotency-Key required;
//        commits the job.run_requested audit event with an idempotency record
//        (primary null, responseData { jobName }), starts the run with the
//        trigger { kind: "manual" } without waiting for it, and answers 200
//        { data: { jobName }, effects: { created: [], changed: [] }, meta }.
//        A replay answers the recorded data and starts no run; an unknown job
//        is 404 NOT_FOUND and writes nothing. Inside the writer the Actor is
//        rebuilt from the user record read in the transaction: a user who
//        became inactive while the request waited is 401 UNAUTHENTICATED
//        (reason deactivated) and one who lost `system.health` is 403
//        FORBIDDEN, both with nothing written and no run started.
//
// `routes(router, services)` is the builder for platform.routes, mounted
// behind the session (admin-access.js also covers a public mount).
// @spec DATA-JOB-016, DATA-JOB-017, DATA-ROUTE-003, DATA-ROUTE-006, DATA-ROUTE-007

import { AppError } from '../http/errors.js';
import { createIdempotency, fingerprint, requireIdempotencyKey } from '../http/idempotency.js';
import { assertAvailable, holdsSystemHealth, requireAdministrator } from '../health/admin-access.js';

const NO_EFFECTS = Object.freeze({ created: Object.freeze([]), changed: Object.freeze([]) });
const idempotencyByRepo = new WeakMap();

export function idempotencyFor(services) {
  if (services.idempotency) return services.idempotency;
  if (services.actionEntry?.idempotency) return services.actionEntry.idempotency;
  let idem = idempotencyByRepo.get(services.repo);
  if (!idem) {
    idem = createIdempotency({ repo: services.repo });
    idempotencyByRepo.set(services.repo, idem);
  }
  return idem;
}

export function requestIdOf(req, res) {
  return req.requestId ?? req.id ?? res.locals?.requestId ?? res.get?.('X-Request-Id') ?? null;
}

export function pathOf(req) {
  return String(req.originalUrl ?? req.url).split('?')[0];
}

export function validationError(fields) {
  return new AppError({ code: 'VALIDATION_FAILED', status: 422, message: 'Check the highlighted fields and try again.', fields });
}

function jobExists(runner, jobName) {
  if (typeof runner?.has === 'function') return runner.has(jobName);
  return runner?.status?.(jobName) != null;
}

function iamFn(services, name) {
  try {
    const fn = services.use?.(name);
    return typeof fn === 'function' ? fn : null;
  } catch {
    return null;
  }
}

function deactivated() {
  return new AppError({
    code: 'UNAUTHENTICATED',
    status: 401,
    message: 'Your access was turned off. Ask an Administrator for help.',
    details: { reason: 'deactivated' },
  });
}

function forbidden(action) {
  return new AppError({ code: 'FORBIDDEN', status: 403, message: 'Only an Administrator can open this page.', details: { action } });
}

/**
 * Rebuilds the Actor inside the writer from the user record read through
 * `tx` and makes it the transaction's actor (`txActor`, changed in place):
 * an inactive or missing user is 401 deactivated and a user who no longer
 * holds `system.health` is 403 FORBIDDEN naming `jobs.run`, with nothing
 * written either way.
 */
// @spec IAM-PIPE-020, IAM-PIPE-025, DATA-ROUTE-003
export function rebuildRunActor(tx, services, sessionActor, txActor, action = 'jobs.run') {
  const userById = iamFn(services, 'iam.userById');
  const buildActor = iamFn(services, 'iam.buildActor');
  if (!userById || !buildActor) return sessionActor;
  const user = userById(tx, sessionActor.userId);
  if (!user || (user.status !== undefined && user.status !== 'active')) throw deactivated();
  const actor = buildActor(user, { sessionId: sessionActor.sessionId ?? null, provider: sessionActor.provider ?? null });
  if (!holdsSystemHealth(actor)) throw forbidden(action);
  for (const key of Object.keys(txActor)) delete txActor[key];
  Object.assign(txActor, actor);
  return actor;
}

export function projectFn(services) {
  try {
    const project = services.use?.('iam.project');
    if (typeof project === 'function') return project;
  } catch {
    // No IAM projection in this assembly: replayed data is returned as recorded.
  }
  return (collection, record) => record;
}

// @spec DATA-JOB-028, DATA-ROUTE-007
function listJobsHandler(services) {
  return async function listJobs(req, res, next) {
    try {
      assertAvailable(services);
      await requireAdministrator(req, res, services, 'jobs.read');
      const records = [...services.runner.statuses()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      res.status(200).json({ data: records });
    } catch (error) {
      next(error);
    }
  };
}

// @spec DATA-JOB-016, DATA-JOB-017, DATA-ROUTE-006, IAM-PIPE-020, IAM-PIPE-025
function runJobHandler(services) {
  return async function runJob(req, res, next) {
    let held = null;
    let idem = null;
    try {
      assertAvailable(services);
      const actor = await requireAdministrator(req, res, services, 'jobs.run');
      const { repo, runner } = services;
      const jobName = String(req.params.jobName);
      const path = pathOf(req);
      const body = req.body;

      // Check order step 6: the key, then the lookup.
      const key = requireIdempotencyKey(req.headers);
      idem = idempotencyFor(services);
      const lookup = await idem.begin({ userId: actor.userId, key, method: 'POST', path, body });
      if (lookup?.kind === 'replay') {
        const replayed = await idem.replay(lookup.record, { actor, project: projectFn(services) });
        res.locals.idempotentReplay = true;
        res.status(replayed.status).json(replayed.body);
        return;
      }
      held = { userId: actor.userId, key };

      // Check order step 7: the body is the empty object.
      if (body === null || typeof body !== 'object' || Array.isArray(body)) {
        throw validationError({ body: 'Send an empty JSON object as the request body.' });
      }
      const unknown = Object.keys(body);
      if (unknown.length > 0) throw validationError(Object.fromEntries(unknown.map((field) => [field, 'This field is not allowed.'])));

      // Check order step 9: the job exists.
      if (!jobExists(runner, jobName)) {
        throw new AppError({ code: 'NOT_FOUND', status: 404, message: 'This background job does not exist.' });
      }

      const responseData = { jobName };
      const { bodyHash } = fingerprint('POST', path, body);
      // The transaction's actor is rebuilt from the user record read inside the writer.
      const txActor = { ...actor };
      const result = await repo.transact(
        async (tx) => {
          rebuildRunActor(tx, services, actor, txActor);
          await tx.appendAudit({
            action: 'job.run_requested',
            entityType: 'job',
            entityId: jobName,
            programCode: null,
            details: { jobName },
          });
          return { primary: null, data: responseData };
        },
        {
          actor: txActor,
          requestId: requestIdOf(req, res),
          source: 'user',
          idempotency: { userId: actor.userId, key, method: 'POST', path, bodyHash, status: 200, primary: null, effects: NO_EFFECTS, responseData },
        },
      );

      // Start the run without waiting for it; its outcome lands in the run record.
      runner.run(jobName, { kind: 'manual' }).catch(() => {});

      const commit = result?.commit ?? null;
      res.status(200).json({
        data: responseData,
        effects: { created: [], changed: [] },
        meta: {
          storeEpoch: repo.storeEpoch(),
          storeRev: commit?.storeRev ?? repo.storeRev(),
          auditEventIds: Array.isArray(commit?.auditEventIds) ? commit.auditEventIds : [],
          idempotentReplay: false,
        },
      });
    } catch (error) {
      next(error);
    } finally {
      if (held && idem) {
        try {
          await idem.finish(held);
        } catch {
          // Releasing the in-flight hold never changes the response.
        }
      }
    }
  };
}

/** GET /api/jobs and POST /api/jobs/:jobName/actions/run. */
export function routes(router, services) {
  router.get('/api/jobs', listJobsHandler(services));
  router.post('/api/jobs/:jobName/actions/run', runJobHandler(services));
}
