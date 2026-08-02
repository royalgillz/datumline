// @vitest-environment node
//
// Seed tests that observe the generator from inside the assembly (sub-slice
// 2h, areas A3 and A4): one seed run of the real plan's first two steps with
// probe wrappers around the production components:
//   - every registered job's run records its name, ctx.now and trigger;
//   - IAM's provided iam.buildActor records the user and options it is given;
//   - every MDATA and EVAL action handler records the Actor it receives.
//
// Expected behavior comes from docs/intent/data-platform/data-platform-design.md
// (Seed generator: `sla.activations`, `sla.scan`, `recurrence.reconcile` and
// `notifications.reconcile-work` at every simulated 15-minute boundary,
// `notifications.outbox-drain` only where an outbound channel is enabled, and
// none is in slice 2; `ctx.now` from the simulated clock; each step's Actor
// rebuilt through `buildActor` with `sessionId: null` and `provider: "seed"`;
// master data run as the seeded Administrator), the master-data design
// (Starting Data: every MDATA handler under IAM's session-less actor) and the
// evaluation-workflow design (Starting Data: seed steps act through the
// session-less Actor).
//
// Test data only. Vitest project 'server' (node environment).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BOUNDARY_JOBS } from '../../../scripts/seed/generate.mjs';
import { buildPlan } from '../../../scripts/seed/plan.js';
import { ANCHOR_ISO, SEED_HOOK_TIMEOUT_MS, WINDOW_START_ISO, runSeed, seedComponents } from '../../helpers/server/seed-runner.js';

const QUARTER_HOUR_MS = 15 * 60 * 1000;

const jobCalls = [];
const buildActorCalls = [];
const mdataActors = [];
const evalActors = [];
let planSteps;
let run;

/** Wraps a component so its platform records job runs, and, per key, buildActor calls and MDATA handler actors. */
function probed(component) {
  return {
    ...component,
    register(platform) {
      const proxy = {
        ...platform,
        job: (def) => platform.job({ ...def, run: (ctx) => {
          jobCalls.push({ name: def.name, now: ctx.now, trigger: ctx.trigger });
          return def.run(ctx);
        } }),
      };
      if (component.key === 'iam') {
        proxy.provide = (name, fn) =>
          platform.provide(
            name,
            name === 'iam.buildActor'
              ? (user, opts) => {
                  buildActorCalls.push({ userId: user?.id ?? null, opts });
                  return fn(user, opts);
                }
              : fn,
          );
      }
      if (component.key === 'mdata' || component.key === 'eval') {
        const seen = component.key === 'mdata' ? mdataActors : evalActors;
        proxy.action = (entry) =>
          platform.action({
            ...entry,
            handler: (tx, args) => {
              seen.push({ action: `${entry.collection}.${entry.name}`, actor: args.actor });
              return entry.handler(tx, args);
            },
          });
      }
      return component.register(proxy);
    },
  };
}

beforeAll(async () => {
  run = await runSeed({
    components: seedComponents().map(probed),
    buildPlan: (prng, config, options) => {
      planSteps = buildPlan(prng, config, options).slice(0, 2);
      return planSteps;
    },
  });
}, SEED_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await run?.cleanup();
});

function boundaries() {
  const out = [];
  for (let ms = Date.parse(WINDOW_START_ISO) + QUARTER_HOUR_MS; ms <= Date.parse(ANCHOR_ISO); ms += QUARTER_HOUR_MS) out.push(new Date(ms).toISOString());
  return out;
}

describe('jobs the seed generator runs', () => {
  // @spec DATA-SEED-019
  it('runs the four boundary jobs once each at every 15-minute boundary of the window, in order, and never an outbox drain', () => {
    const scheduled = jobCalls.filter((call) => call.trigger?.kind === 'schedule');
    const expected = boundaries().flatMap((iso) => BOUNDARY_JOBS.map((name) => `${iso} ${name}`));
    expect(BOUNDARY_JOBS).toEqual(['sla.activations', 'sla.scan', 'recurrence.reconcile', 'notifications.reconcile-work']);
    expect(expected).toHaveLength((13 * 7 * 96) * 4);
    expect(scheduled.map((call) => `${call.now} ${call.name}`)).toEqual(expected);
    expect(jobCalls.filter((call) => call.name === 'notifications.outbox-drain')).toEqual([]);
  });

  // @spec DATA-SEED-054
  it('gives every job run ctx.now from the simulated clock: the boundary instant, or the triggering step instant for a pre-action run', () => {
    const boundarySet = new Set(boundaries());
    const scheduled = jobCalls.filter((call) => call.trigger?.kind === 'schedule');
    expect(scheduled.filter((call) => !boundarySet.has(call.now))).toEqual([]);

    const preAction = jobCalls.filter((call) => call.trigger?.kind === 'pre_action');
    const stepInstants = new Set(planSteps.map((step) => new Date(Date.parse(step.atIso)).toISOString()));
    expect(preAction.length).toBeGreaterThan(0);
    expect(preAction.filter((call) => call.name !== 'sla.activations' || !stepInstants.has(call.now))).toEqual([]);
    expect(jobCalls.filter((call) => !['schedule', 'pre_action'].includes(call.trigger?.kind))).toEqual([]);
  });
});

describe('the Actor of a replayed step', () => {
  // The first two steps are evaluations.create by the QAS, so they also exercise the evaluation handlers.
  // @spec DATA-SEED-056, EVAL-SEED-003
  it('is rebuilt through IAM buildActor for the step user with sessionId null and provider seed', () => {
    expect(planSteps.map((step) => `${step.collection}.${step.name}`)).toEqual(['evaluations.create', 'evaluations.create']);
    const qas = run.document.users.find((user) => user.role === 'qas');
    const stepActors = buildActorCalls.filter((call) => call.userId === qas.id && call.opts?.provider === 'seed');
    expect(stepActors.length).toBeGreaterThanOrEqual(planSteps.length);
    for (const call of stepActors) expect(call.opts).toEqual({ sessionId: null, provider: 'seed' });
    // No Actor is built with a session anywhere in the seed. (NOTIF also builds
    // session-less Actors for recipients, with provider null; they act for nobody.)
    expect(buildActorCalls.filter((call) => call.opts?.sessionId != null)).toEqual([]);

    // The evaluation handlers act with that Actor.
    expect(evalActors.map(({ action }) => action)).toEqual(['evaluations.create', 'evaluations.create']);
    for (const { actor } of evalActors) {
      expect({ userId: actor.userId, role: actor.role, sessionId: actor.sessionId, provider: actor.provider }).toEqual({
        userId: qas.id,
        role: 'qas',
        sessionId: null,
        provider: 'seed',
      });
    }
    expect(run.document.evaluations).toHaveLength(2);
  });
});

describe('the Actor of every MDATA handler', () => {
  // @spec MDATA-SEED-008
  it('is the seeded Administrator through the session-less actor: sessionId null, provider seed', () => {
    const admin = run.document.users.find((user) => user.role === 'administrator');
    expect(mdataActors.length).toBeGreaterThanOrEqual(16);
    for (const { action, actor } of mdataActors) {
      expect({ action, userId: actor.userId, role: actor.role, sessionId: actor.sessionId, provider: actor.provider }).toEqual({
        action,
        userId: admin.id,
        role: 'administrator',
        sessionId: null,
        provider: 'seed',
      });
    }
  });
});
