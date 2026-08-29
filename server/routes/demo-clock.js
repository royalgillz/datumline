// Demo clock routes (data-platform design: Background Job Runner "Clock").
//
//   GET  /api/admin/demo-clock                  { data: { nowIso, startedAtIso } }
//   POST /api/admin/demo-clock/actions/advance  body { minutes } (1 to 480), Idempotency-Key required;
//        moves the demo clock forward, commits demo_clock.advanced, runs sla.scan and
//        sla.activations without waiting, sends a heartbeat and answers { data: { nowIso } }.
//
// The demo clock is in use only when the config says so (demo mode on loopback with a
// frozen instant honored, loadConfig) and the server clock can move; otherwise both
// routes are 404 and write nothing. Administrator only, like the job routes.
// @spec DATA-JOB-043, DATA-JOB-044, DATA-JOB-045, DATA-JOB-046

import { AppError } from '../http/errors.js';
import { fingerprint, requireIdempotencyKey } from '../http/idempotency.js';
import { assertAvailable, requireAdministrator } from '../health/admin-access.js';
import { idempotencyFor, pathOf, projectFn, rebuildRunActor, requestIdOf, validationError } from './jobs.js';

const MINUTE_MS = 60_000;
const MAX_MINUTES = 480;
const CATCH_UP_JOBS = Object.freeze(['sla.scan', 'sla.activations']);
const NO_EFFECTS = Object.freeze({ created: Object.freeze([]), changed: Object.freeze([]) });

function demoClockOf(services) {
  const { config, clock } = services;
  if (!config?.demoClock || !config.clockFrozenIso || typeof clock?.advance !== 'function') return null;
  return { clock, startedAtIso: config.clockFrozenIso };
}

function notFound() {
  return new AppError({ code: 'NOT_FOUND', status: 404, message: 'This page does not exist.' });
}

function checkBody(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw validationError({ body: 'Send a JSON object with minutes.' });
  }
  const fields = {};
  for (const key of Object.keys(body)) if (key !== 'minutes') fields[key] = 'This field is not allowed.';
  const { minutes } = body;
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_MINUTES) {
    fields.minutes = `Enter a whole number of minutes from 1 to ${MAX_MINUTES}.`;
  }
  if (Object.keys(fields).length > 0) throw validationError(fields);
  return minutes;
}

function stateHandler(services) {
  return async function demoClockState(req, res, next) {
    try {
      const demo = demoClockOf(services);
      if (!demo) throw notFound();
      assertAvailable(services);
      await requireAdministrator(req, res, services, 'demo_clock.read');
      res.status(200).json({ data: { nowIso: demo.clock.nowIso(), startedAtIso: demo.startedAtIso } });
    } catch (error) {
      next(error);
    }
  };
}

function advanceHandler(services) {
  return async function advanceDemoClock(req, res, next) {
    let held = null;
    let idem = null;
    try {
      const demo = demoClockOf(services);
      if (!demo) throw notFound();
      assertAvailable(services);
      const actor = await requireAdministrator(req, res, services, 'demo_clock.advance');
      const { repo, runner, live } = services;
      const path = pathOf(req);
      const body = req.body;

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
      const minutes = checkBody(body);

      const fromIso = demo.clock.nowIso();
      demo.clock.advance(minutes * MINUTE_MS);
      const toIso = demo.clock.nowIso();
      const responseData = { nowIso: toIso };
      const { bodyHash } = fingerprint('POST', path, body);
      const txActor = { ...actor };
      let result;
      try {
        result = await repo.transact(
        async (tx) => {
          rebuildRunActor(tx, services, actor, txActor, 'demo_clock.advance');
          await tx.appendAudit({
            action: 'demo_clock.advanced',
            entityType: 'demo_clock',
            entityId: 'server',
            programCode: null,
            details: { fromIso, toIso, minutes },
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
      } catch (error) {
        // Nothing was committed, so the clock goes back to where it was.
        demo.clock.set(fromIso);
        throw error;
      }

      // Due states catch up at the new time; browsers resample server time from the heartbeat.
      for (const jobName of CATCH_UP_JOBS) {
        if (typeof runner?.has !== 'function' || runner.has(jobName)) runner?.run(jobName, { kind: 'manual' }).catch(() => {});
      }
      live?.heartbeat?.();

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

/** GET /api/admin/demo-clock and POST /api/admin/demo-clock/actions/advance. */
export function routes(router, services) {
  router.get('/api/admin/demo-clock', stateHandler(services));
  router.post('/api/admin/demo-clock/actions/advance', advanceHandler(services));
}
