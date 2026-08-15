// Store schema versions and migration steps (data-platform design: Schema
// evolution, Store migration; Module Map `server/repo/migrations/index.js`).
//
// New stores are created at CURRENT_SCHEMA_VERSION. Until the switch from the
// V1.103 app a store shape change bumps the version and is absorbed by
// re-seeding; after the switch every shape change ships a step module in this
// folder, listed in order in MIGRATIONS, each targeting exactly one
// schemaVersion increment from BASELINE_SCHEMA_VERSION on.
// @spec DATA-MIGRATE-001, DATA-MIGRATE-002, DATA-MIGRATE-003, DATA-MIGRATE-004

/** The schemaVersion this code reads and writes: 2 adds the RPT `reportDefinitions` collection (G274). */
export const CURRENT_SCHEMA_VERSION = 2;

/** The schemaVersion of stores at the switch; the first step starts here. */
export const BASELINE_SCHEMA_VERSION = 2;

/**
 * Registered migration steps in order, each `{ id, fromVersion, toVersion, migrate(document) }`:
 * `migrate` is synchronous and pure, taking the document at `fromVersion` and returning it at `toVersion`.
 */
export const MIGRATIONS = Object.freeze([]);

/**
 * Throws when `steps` does not run from the baseline to the current version
 * one schemaVersion at a time, with unique non-empty ids.
 * @param {{ id: string, fromVersion: number, toVersion: number, migrate: Function }[]} steps
 * @param {{ baselineVersion: number, currentVersion: number }} versions
 */
// @spec DATA-MIGRATE-003, DATA-MIGRATE-004
export function checkMigrations(steps, { baselineVersion, currentVersion }) {
  const fail = (problem) => {
    throw new Error(`The migration registry is broken: ${problem}. Fix server/repo/migrations/index.js; nothing was changed.`);
  };
  const ids = new Set();
  let expected = baselineVersion;
  for (const [index, step] of steps.entries()) {
    const name = typeof step?.id === 'string' && step.id.length > 0 ? step.id : fail(`step ${index + 1} has no id`);
    if (ids.has(name)) fail(`the id ${name} is used twice`);
    ids.add(name);
    if (typeof step.migrate !== 'function') fail(`${name} has no migrate function`);
    if (step.fromVersion !== expected) fail(`${name} starts at schemaVersion ${step.fromVersion}, expected ${expected}`);
    if (step.toVersion !== step.fromVersion + 1) fail(`${name} goes from ${step.fromVersion} to ${step.toVersion}, not one version`);
    expected = step.toVersion;
  }
  if (expected !== currentVersion) fail(`the steps end at schemaVersion ${expected}, and the code uses ${currentVersion}`);
}

/** The registered steps a store at `schemaVersion` still needs, in order. */
export function pendingMigrations(steps, schemaVersion) {
  return steps.filter((step) => step.fromVersion >= schemaVersion);
}
