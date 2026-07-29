// @vitest-environment node
//
// Server tests for declared step outcomes (sub-slice 2h, area A4: declared
// outcomes). The seed generator replays a plan built through its `buildPlan`
// seam: the first two steps of the real plan, with one step's declared
// outcome made wrong, so the rule the generator replays produces something
// other than what the step declares.
//
// Expected behavior comes from docs/intent/data-platform/data-platform-design.md,
// Seed generator: each plan step declares its expected outcome
// (DATA-SEED-050); the generator stops with an error naming the step when a
// rule produces something else (DATA-SEED-051), a step being named by its
// request ID `seed-<planVersion>-<stepNumber>` (DATA-SEED-056); the store
// file and the credential file are written only at the end, after the last
// step and the final validation, so a run that stops writes neither.
//
// Assumptions where no design fixes the detail:
//   - `generate({ seed, anchorIso, out, force, masterOnly, buildPlan })`
//     takes an optional `buildPlan(prng, config) -> steps` that replaces
//     scripts/seed/plan.js's for that run (the buildPlan seam, slice-2
//     decision F2); the generator calls it with its own PRNG and master data.
//     runSeed (tests/helpers/server/seed-runner.js) passes it through, with
//     the production components and IAM built for a test environment.
//   - A declared outcome is plain data or a predicate; wrongOutcome() below
//     changes every leaf of it (or makes a predicate answer false), so no rule
//     can produce it.
//   - IAM's credential file is `credentials.json` beside `out`.
//
// Test data only. Vitest project 'server' (node environment).

import { access } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { PLAN_VERSION, buildPlan } from '../../../scripts/seed/plan.js';

import { seedRequestId } from '../../helpers/server/seed-history-queries.js';
import { SEED_HOOK_TIMEOUT_MS, runSeed } from '../../helpers/server/seed-runner.js';
import { makeTempStoreDir } from '../../helpers/server/temp-store.js';

const RUN_TIMEOUT_MS = SEED_HOOK_TIMEOUT_MS;

/** An outcome no rule produces: every leaf changed, a predicate that never holds. */
function wrongOutcome(expected) {
  if (typeof expected === 'function') return () => false;
  if (Array.isArray(expected)) return expected.length === 0 ? ['never_produced'] : expected.map(wrongOutcome);
  if (expected !== null && typeof expected === 'object') {
    const keys = Object.keys(expected);
    if (keys.length === 0) return { neverProduced: true };
    return Object.fromEntries(keys.map((key) => [key, wrongOutcome(expected[key])]));
  }
  if (typeof expected === 'string') return `never_produced_${expected}`;
  if (typeof expected === 'number') return -1 - Math.abs(expected);
  if (typeof expected === 'boolean') return !expected;
  return 'never_produced';
}

/**
 * A buildPlan seam returning the real plan's first two steps, with the
 * declared outcome of step `wrongStepNumber` (1-based) made wrong, or none
 * changed when it is null.
 */
function twoStepPlan(wrongStepNumber) {
  return (prng, config) =>
    buildPlan(prng, config)
      .slice(0, 2)
      .map((step, index) => (index + 1 === wrongStepNumber ? { ...step, expect: wrongOutcome(step.expect) } : step));
}

async function exists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

const dirs = [];

async function tempOut() {
  const dir = await makeTempStoreDir({ prefix: 'groundline-seed-outcome-' });
  dirs.push(dir);
  return { dir: dir.dir, dataPath: dir.dataPath, credentialsPath: join(dir.dir, 'credentials.json') };
}

afterEach(async () => {
  while (dirs.length > 0) await dirs.pop().cleanup();
});

describe('a step whose rule produces an outcome other than the one it declares', () => {
  // @spec DATA-SEED-051, DATA-SEED-050
  it(
    'makes generate reject with an error naming that step, seed-<PLAN_VERSION>-2, and writes neither the store nor the credential file',
    async () => {
      const { dir, dataPath, credentialsPath } = await tempOut();
      const run = runSeed({ dir, buildPlan: twoStepPlan(2) });

      await expect(run).rejects.toThrow(seedRequestId(PLAN_VERSION, 2));
      expect(await exists(dataPath)).toBe(false);
      expect(await exists(credentialsPath)).toBe(false);
    },
    RUN_TIMEOUT_MS,
  );

  // @spec DATA-SEED-051
  it(
    'names step seed-<PLAN_VERSION>-1, not the step after it, when the first step is the one that fails',
    async () => {
      const { dir, dataPath, credentialsPath } = await tempOut();
      let message = null;
      try {
        await runSeed({ dir, buildPlan: twoStepPlan(1) });
      } catch (error) {
        message = String(error?.message ?? error);
      }

      expect(message).not.toBeNull();
      expect(message).toContain(seedRequestId(PLAN_VERSION, 1));
      expect(message).not.toContain(seedRequestId(PLAN_VERSION, 2));
      expect(await exists(dataPath)).toBe(false);
      expect(await exists(credentialsPath)).toBe(false);
    },
    RUN_TIMEOUT_MS,
  );
});

describe('the same two steps with the outcomes they declare', () => {
  // @spec DATA-SEED-051, DATA-SEED-050
  it(
    'replay without an error and write both files, so the rejection above comes from the declared outcome alone',
    async () => {
      const { dir, dataPath, credentialsPath } = await tempOut();

      const run = await runSeed({ dir, buildPlan: twoStepPlan(null) });
      expect(run.document.auditEvents.some((event) => event.requestId === seedRequestId(PLAN_VERSION, 2))).toBe(true);
      expect(await exists(dataPath)).toBe(true);
      expect(await exists(credentialsPath)).toBe(true);
    },
    RUN_TIMEOUT_MS,
  );
});

describe('a step whose declared recurrence case outcome the rules do not produce', () => {
  // The plan up to its first step declaring a case outcome (expectCases), with
  // that outcome made wrong: the generator reads the case after the step commits.
  // @spec DATA-SEED-051, RECUR-SEED-007
  it(
    'makes generate reject with an error naming that step, and writes no store',
    async () => {
      const { dir, dataPath } = await tempOut();
      let failingStep = null;
      const plan = (prng, config, options) => {
        const all = buildPlan(prng, config, options);
        const index = all.findIndex((step) => (step.expectCases ?? []).length > 0);
        failingStep = index + 1;
        return all.slice(0, index + 1).map((step, i) =>
          i === index ? { ...step, expectCases: step.expectCases.map((entry) => ({ ...entry, expect: wrongOutcome(entry.expect) })) } : step,
        );
      };

      let message = null;
      try {
        await runSeed({ dir, buildPlan: plan });
      } catch (error) {
        message = String(error?.message ?? error);
      }
      expect(failingStep).toBeGreaterThan(0);
      expect(message).not.toBeNull();
      expect(message).toContain(`${seedRequestId(PLAN_VERSION, failingStep)} `);
      expect(message).toMatch(/case of Care Navigator/);
      expect(await exists(dataPath)).toBe(false);
    },
    RUN_TIMEOUT_MS,
  );
});
