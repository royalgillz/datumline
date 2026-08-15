// @vitest-environment node
//
// The migration step registry (data-platform design: Schema evolution, Store
// migration; Module Map `server/repo/migrations/index.js`).
//
// Expected behavior: a step is `{ id, fromVersion, toVersion, migrate }`;
// `checkMigrations(steps, { baselineVersion, currentVersion })` refuses a
// registry whose first step does not start at the baseline, whose steps do
// not follow each other one version at a time, whose ids repeat or are
// empty, or whose last step does not end at the current version (an empty
// registry needs baseline = current); `pendingMigrations(steps, version)`
// returns the steps from the store's version on, in order. The real registry
// passes the check, so CURRENT_SCHEMA_VERSION is the baseline plus the
// number of steps.
//
// Test data only. Vitest project 'server'.

import { describe, expect, it } from 'vitest';

import {
  BASELINE_SCHEMA_VERSION,
  checkMigrations,
  CURRENT_SCHEMA_VERSION,
  MIGRATIONS,
  pendingMigrations,
} from '../../../server/repo/migrations/index.js';

const step = (id, fromVersion, toVersion = fromVersion + 1) => ({ id, fromVersion, toVersion, migrate: (document) => document });

function refusalOf(fn) {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return null;
}

describe('the registered migrations', () => {
  // @spec DATA-MIGRATE-003
  it('hold one step per schemaVersion raised since the switch baseline', () => {
    expect(BASELINE_SCHEMA_VERSION).toBe(2);
    expect(CURRENT_SCHEMA_VERSION).toBe(BASELINE_SCHEMA_VERSION + MIGRATIONS.length);
    expect(() => checkMigrations(MIGRATIONS, { baselineVersion: BASELINE_SCHEMA_VERSION, currentVersion: CURRENT_SCHEMA_VERSION })).not.toThrow();
  });
});

describe('checkMigrations', () => {
  // @spec DATA-MIGRATE-004
  it('accepts steps in order from the baseline, one version each, ending at the current version', () => {
    expect(() => checkMigrations([step('a', 2), step('b', 3), step('c', 4)], { baselineVersion: 2, currentVersion: 5 })).not.toThrow();
    expect(() => checkMigrations([], { baselineVersion: 2, currentVersion: 2 })).not.toThrow();
  });

  // @spec DATA-MIGRATE-004
  it.each([
    ['steps out of order', [step('b', 3), step('a', 2)], 2, 4],
    ['a step that skips a version', [step('a', 2, 4)], 2, 4],
    ['a gap between steps', [step('a', 2), step('c', 4)], 2, 5],
    ['a first step that does not start at the baseline', [step('a', 3)], 2, 4],
    ['a last step that does not end at the current version', [step('a', 2)], 2, 4],
    ['an empty registry below the current version', [], 2, 3],
    ['a repeated id', [step('a', 2), step('a', 3)], 2, 4],
    ['an empty id', [step('', 2)], 2, 3],
    ['a step without a migrate function', [{ id: 'a', fromVersion: 2, toVersion: 3 }], 2, 3],
  ])('refuses %s', (_label, steps, baselineVersion, currentVersion) => {
    const error = refusalOf(() => checkMigrations(steps, { baselineVersion, currentVersion }));
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toContain('The migration registry is broken');
  });
});

describe('pendingMigrations', () => {
  // @spec DATA-MIGRATE-004
  it('returns the steps from the store version on, in registry order', () => {
    const steps = [step('a', 2), step('b', 3), step('c', 4)];
    expect(pendingMigrations(steps, 2).map((s) => s.id)).toEqual(['a', 'b', 'c']);
    expect(pendingMigrations(steps, 3).map((s) => s.id)).toEqual(['b', 'c']);
    expect(pendingMigrations(steps, 5)).toEqual([]);
  });
});
