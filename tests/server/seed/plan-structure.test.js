// @vitest-environment node
//
// Server tests for the seed scenario plan's structure (sub-slice 2h, area A4:
// plan replay, action entry, actors, provenance, jobs and declared outcomes).
// They read the plan scripts/seed/plan.js builds for the default seed and the
// committed master data, and check it against the action registrations of the
// production component list, without replaying anything.
//
// Expected behavior comes from docs/intent/data-platform/data-platform-design.md:
//   - Module Map > Scripts: `scripts/seed/plan.js` exports `PLAN_VERSION` and
//     `buildPlan(prng, config) -> steps`, each step `{ slice, atIso,
//     actorRole, collection, name, targetRef, input, expect }`;
//     `scripts/seed/prng.js` exports `createPrng(seed)`;
//   - Seed generator: the default PRNG seed is 20261008; each plan step
//     declares its expected outcome (DATA-SEED-050); steps are grouped by the
//     build slice that introduces their actions, the plan holds only steps
//     whose actions exist, and every handler the plan calls for master data
//     and the evaluation history ships in slice 2 (DATA-SEED-052); each step
//     advances the simulated clock (DATA-SEED-018); a deterministic subset of
//     notifications is marked read by their recipients through `markRead`
//     (NOTIF-SEED-002);
//   - Component registration: `createRegistry()` with each production
//     component's `register(platform)` on `registry.forComponent(key)`, and
//     `registry.actionFor(collection, name)` returning the registration or null.
//
// Test data only. Vitest project 'server' (node environment).

import { readFileSync } from 'node:fs';

import { beforeAll, describe, expect, it } from 'vitest';

import { createRegistry } from '../../../server/registry.js';
import { ROLE_KEYS } from '../../../src/domain/capabilities.js';
import { PLAN_VERSION, buildPlan } from '../../../scripts/seed/plan.js';
import { createPrng } from '../../../scripts/seed/prng.js';

import { isUtcIso } from '../../helpers/server/seed-history-queries.js';
import { HAVEN_CONFIG_PATH, SEED_DEFAULT, seedComponents } from '../../helpers/server/seed-runner.js';

/** The committed, reviewed master data the generator reads (Master-data extraction). */
function loadHavenConfig() {
  return JSON.parse(readFileSync(HAVEN_CONFIG_PATH, 'utf8'));
}

/**
 * The registry the production assembly builds, without a server: every
 * entry of PRODUCTION_COMPONENTS registered in order, IAM's built for a test
 * environment by seedComponents() so registration needs no session secret
 * from the process running the tests.
 */
function productionRegistry() {
  const registry = createRegistry();
  for (const component of seedComponents()) component.register(registry.forComponent(component.key));
  return registry;
}

let steps;

beforeAll(() => {
  steps = buildPlan(createPrng(SEED_DEFAULT), loadHavenConfig());
});

describe('PLAN_VERSION', () => {
  // @spec DATA-SEED-056
  it('is a positive integer, the <planVersion> part of every seed step request ID', () => {
    expect(Number.isInteger(PLAN_VERSION)).toBe(true);
    expect(PLAN_VERSION).toBeGreaterThanOrEqual(1);
    expect(`seed-${PLAN_VERSION}-1`).toMatch(/^seed-\d+-\d+$/);
  });
});

describe('buildPlan(createPrng(20261008), havenConfig)', () => {
  // @spec DATA-SEED-050
  it('returns a non-empty array of steps, each declaring an expected outcome', () => {
    expect(Array.isArray(steps)).toBe(true);
    expect(steps.length).toBeGreaterThan(0);
    const withoutExpect = steps
      .map((step, index) => ({ stepNumber: index + 1, expect: step.expect }))
      .filter((entry) => entry.expect === null || entry.expect === undefined);
    expect(withoutExpect).toEqual([]);
  });

  // @spec DATA-SEED-050, DATA-SEED-018
  it('gives every step the documented shape: slice, atIso, actorRole, collection, name, targetRef, input and expect', () => {
    const malformed = [];
    steps.forEach((step, index) => {
      const problems = [];
      for (const key of ['slice', 'atIso', 'actorRole', 'collection', 'name', 'targetRef', 'input', 'expect']) {
        if (!Object.hasOwn(step, key)) problems.push(`missing ${key}`);
      }
      if (!Number.isInteger(step.slice)) problems.push('slice is not an integer');
      if (!isUtcIso(step.atIso)) problems.push(`atIso ${JSON.stringify(step.atIso)} is not an ISO UTC instant`);
      if (!ROLE_KEYS.includes(step.actorRole)) problems.push(`actorRole ${JSON.stringify(step.actorRole)} is not a role key`);
      if (typeof step.collection !== 'string' || step.collection.length === 0) problems.push('collection is not a name');
      if (typeof step.name !== 'string' || !/^[a-z][A-Za-z0-9]*$/.test(step.name)) problems.push('name is not a camelCase action name');
      if (problems.length > 0) malformed.push({ stepNumber: index + 1, problems });
    });
    expect(malformed).toEqual([]);
  });

  // @spec DATA-SEED-052, DATA-SEED-055
  it('holds only steps whose build slice is at most 2, except the report definition steps, which join with slice 11', () => {
    const slices = [...new Set(steps.filter((step) => step.collection !== 'reportDefinitions').map((step) => step.slice))].sort((a, b) => a - b);
    expect(slices.every((slice) => slice >= 1 && slice <= 2)).toBe(true);
    expect(slices).toContain(2);
    expect([...new Set(steps.filter((step) => step.collection === 'reportDefinitions').map((step) => step.slice))]).toEqual([11]);
  });

  // @spec DATA-SEED-018
  it('orders the steps by simulated time, so each replayed step moves the clock forward or keeps it', () => {
    const backwards = [];
    for (let i = 1; i < steps.length; i += 1) {
      if (Date.parse(steps[i].atIso) < Date.parse(steps[i - 1].atIso)) {
        backwards.push({ stepNumber: i + 1, atIso: steps[i].atIso, previousAtIso: steps[i - 1].atIso });
      }
    }
    expect(backwards).toEqual([]);
  });

  // @spec DATA-SEED-052
  it('names only actions the production components register, each served by registry.actionFor', () => {
    const registry = productionRegistry();
    const unresolved = [];
    const seen = new Set();
    steps.forEach((step, index) => {
      const key = `${step.collection}.${step.name}`;
      if (seen.has(key)) return;
      seen.add(key);
      const registration = registry.actionFor(step.collection, step.name);
      if (registration === null || typeof registration?.handler !== 'function') {
        unresolved.push({ firstStepNumber: index + 1, action: key });
      }
    });
    expect(unresolved).toEqual([]);
  });

  // @spec DATA-SEED-052
  it('replays evaluation workflow actions, including the create that starts every seeded evaluation', () => {
    const actions = new Set(steps.map((step) => `${step.collection}.${step.name}`));
    expect(actions.has('evaluations.create')).toBe(true);
    expect([...actions].filter((action) => action.startsWith('evaluations.')).length).toBeGreaterThan(1);
  });

  // @spec NOTIF-SEED-002, DATA-SEED-052
  it('marks notifications read only through the notifications markRead action', () => {
    const notificationSteps = steps.filter((step) => step.collection === 'notifications');
    expect(notificationSteps.length).toBeGreaterThan(0);
    expect([...new Set(notificationSteps.map((step) => step.name))].every((name) => name === 'markRead' || name === 'markAllRead')).toBe(true);
    expect(notificationSteps.some((step) => step.name === 'markRead')).toBe(true);
  });

  // @spec DATA-SEED-056, DATA-SEED-058
  it('acts through actions only: no step signs a user in or targets an auth route', () => {
    const signIns = steps.filter((step) => ['auth', 'sessions'].includes(step.collection) || /^(login|signIn|logout|signOut)$/i.test(step.name));
    expect(signIns).toEqual([]);
  });
});

describe('the recurrence outcomes the plan declares', () => {
  const caseKey = (ref) => `${ref.careNavigator}|${ref.flagCode}`;

  /** Every case outcome declared: on a recurrenceCases step's expect, or in a step's expectCases. */
  function declaredCaseOutcomes() {
    const out = [];
    for (const step of steps) {
      if (step.collection === 'recurrenceCases') out.push({ step, key: caseKey(step.targetRef.recurrenceCase), expect: step.expect });
      for (const entry of step.expectCases ?? []) out.push({ step, key: caseKey(entry.recurrenceCase), expect: entry.expect });
    }
    return out;
  }

  // @spec RECUR-SEED-005
  it('declares a case at each tier, the immediate_leadership one on a Critical Failure case', () => {
    const tiers = declaredCaseOutcomes().filter((d) => d.expect.requiredActionKey !== undefined);
    expect([...new Set(tiers.map((d) => d.expect.requiredActionKey))].sort()).toEqual(
      ['escalation_corrective', 'formal_retraining', 'immediate_leadership', 'targeted_coaching'],
    );
    const immediate = tiers.filter((d) => d.expect.requiredActionKey === 'immediate_leadership');
    expect(immediate.length).toBeGreaterThan(0);
    for (const d of immediate) expect(d.key.endsWith('|CF-03')).toBe(true);
  });

  // @spec RECUR-SEED-006
  it('declares cases open, action_logged, routed with and without completion evidence, and resolved', () => {
    const declared = declaredCaseOutcomes().map((d) => d.expect);
    for (const status of ['open', 'action_logged', 'resolved']) expect(declared.some((e) => e.status === status)).toBe(true);
    expect(declared.some((e) => e.status === 'routed' && e.evidence === true)).toBe(true);
    expect(declared.some((e) => e.status === 'routed' && e.evidence === false)).toBe(true);
  });

  // @spec RECUR-SEED-007
  it('declares a resolved case reopened by a later occurrence, as episode 2 open on an evaluation step', () => {
    const resolvedKeys = new Set(declaredCaseOutcomes().filter((d) => d.expect.status === 'resolved').map((d) => d.key));
    const reopened = declaredCaseOutcomes().filter(
      (d) => d.step.collection === 'evaluations' && resolvedKeys.has(d.key) && d.expect.status === 'open' && d.expect.episode === 2,
    );
    expect(reopened.length).toBeGreaterThan(0);
  });

  // @spec RECUR-SEED-008
  it('declares a case adjusted below threshold by an Administrator reopening to QAS Rework and requalified after revalidation', () => {
    const declared = declaredCaseOutcomes();
    const adjusted = declared.filter(
      (d) => d.step.name === 'adminReopen' && d.step.input?.destination === 'qas_rework' && d.expect.status === 'adjusted_below_threshold',
    );
    expect(adjusted).toHaveLength(1);
    const later = declared.filter(
      (d) => d.key === adjusted[0].key && d.step.name === 'closeNotEscalated' && Date.parse(d.step.atIso) > Date.parse(adjusted[0].step.atIso) && d.expect.status === 'open',
    );
    expect(later.length).toBeGreaterThan(0);
  });

  // @spec RECUR-SEED-009
  it('declares a held tier on a Care Navigator correction', () => {
    const held = declaredCaseOutcomes().filter((d) => d.step.name === 'correctCareNavigator' && d.expect.lastTierDirection === 'held');
    expect(held).toHaveLength(1);
  });
});

// Walkthrough S26: the history is read by its recipients in the plan's last steps, after every step that makes a record,
// so each earlier step number, request ID and record ID stays as it was.
describe('the closing read of notification history', () => {
  // @spec NOTIF-SEED-004
  it('ends with one markAllRead per recipient role, each watermarked by the newest notification before one business day back', () => {
    const closing = [];
    for (let i = steps.length - 1; i >= 0 && steps[i].collection === 'notifications' && steps[i].name === 'markAllRead'; i -= 1) closing.unshift(steps[i]);
    expect(closing.map((step) => step.actorRole).sort()).toEqual(['administrator', 'ops_lead', 'ops_personnel', 'program_director', 'qa_lead', 'qas']);
    for (const step of closing) {
      expect(step.targetRef ?? null).toBeNull();
      expect(step.input.upToNotificationId).toMatchObject({ $ref: 'newestNotification', role: step.actorRole });
      expect(isUtcIso(step.input.upToNotificationId.beforeIso)).toBe(true);
      expect(step.input.upToNotificationId.beforeIso < step.atIso).toBe(true);
    }
    expect(steps.filter((step) => step.name === 'markAllRead')).toHaveLength(closing.length);
  });
});
