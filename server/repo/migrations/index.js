// Store schema versions and migration steps (data-platform design: Schema
// evolution; Module Map `server/repo/migrations/index.js`).
//
// New stores are created at CURRENT_SCHEMA_VERSION. Until the switch from the
// V1.103 app a store shape change bumps the version and is absorbed by
// re-seeding, so MIGRATIONS stays empty; after the switch every shape change
// ships a step here, each targeting exactly one schemaVersion increment.
// @spec DATA-MIGRATE-001, DATA-MIGRATE-002, DATA-MIGRATE-004

/** The schemaVersion this code reads and writes: 2 adds the RPT `reportDefinitions` collection (G274). */
export const CURRENT_SCHEMA_VERSION = 2;

/**
 * Registered migration steps in order, each `{ id, fromVersion, toVersion, migrate(document) }`.
 * Empty before the switch.
 */
export const MIGRATIONS = Object.freeze([]);
