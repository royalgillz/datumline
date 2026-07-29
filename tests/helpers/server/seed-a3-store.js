// Pure readers over a seeded store document, for the sub-slice 2h seed tests
// of area A3 (seeded master data and its order). Every function takes the
// parsed store document (the JSON object `npm run seed` writes; data-platform
// design, Store Model > Document layout: every collection is an array in
// stored order, `settings` holding the one `settings` record) and returns
// plain values. Nothing here reads a file, a clock or randomness, and nothing
// changes the document it is given (seed-runner.js hands out deep-frozen
// documents).
//
// The seeded stores come from seed-runner.js (masterSeed, fullSeed); the
// haven-config.json readers from seed-archive-fixtures.js.
//
// Final location: tests/helpers/server/seed-a3-store.js.
//
// Test data only: the seeded store is synthetic.

/** The seeded Administrator's email (the archived test account, START-HERE.txt). */
export const ADMIN_EMAIL = 'admin@test.local';

/** A Crockford base32 ULID body (26 characters, the first one 0 to 7). */
export const ULID_BODY = '[0-7][0-9A-HJKMNP-TV-Z]{25}';

/** `^<prefix>-<ULID>$` */
export function prefixedUlidRe(prefix) {
  return new RegExp(`^${prefix}-${ULID_BODY}$`);
}

/** Every record of a collection in stored order (an absent collection reads as empty). */
export function records(doc, collection) {
  const value = doc?.[collection];
  return Array.isArray(value) ? value : [];
}

/** The record with `id` in `collection`, or undefined. */
export function recordById(doc, collection, id) {
  return records(doc, collection).find((record) => record.id === id);
}

/** Every audit event in stored order. */
export function auditEvents(doc) {
  return records(doc, 'auditEvents');
}

/** The seeded Administrator's user record; throws when the store holds none. */
export function seededAdmin(doc) {
  const admin = records(doc, 'users').find((user) => user.email === ADMIN_EMAIL);
  if (!admin) throw new Error(`The seeded store holds no user with email ${ADMIN_EMAIL}.`);
  return admin;
}

/** The `settings` singleton record. */
export function settingsRecord(doc) {
  return recordById(doc, 'settings', 'settings');
}

/** The program calendar of `programCode`. */
export function calendarOf(doc, programCode) {
  return records(doc, 'programCalendars').find((record) => record.programCode === programCode);
}

/** The SLA configuration of `programCode`. */
export function slaConfigOf(doc, programCode) {
  return records(doc, 'programSlaConfigs').find((record) => record.programCode === programCode);
}

/** The breach categories of `programCode`, in stored order. */
export function breachCategoriesFor(doc, programCode) {
  return records(doc, 'breachCategories').filter((record) => record.programCode === programCode);
}
