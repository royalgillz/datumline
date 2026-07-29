// Readers and a timed runner for the sub-slice 2h seed tests of area A5
// (determinism, PRNG, simulated time and store epoch): tests/server/seed/
// determinism.test.js and anchor-now.test.js. Final path:
// tests/helpers/server/seed-a5-determinism.js.
//
// timedSeed(options) runs the real generator through seed-runner.js's runSeed
// and records the real clock (Date.now) just before and just after the run,
// so a test can show that `meta.storeEpoch` comes from the real clock
// (DATA-SEED-028) while every stored instant comes from the simulated clock
// (DATA-SEED-027).
//
// Stored instants are the fields named `...AtIso` (Naming rule) and the audit
// event's `atIso`. They fall in three groups:
//   - recorded instants: when something happened. The seed takes them from
//     the simulated clock, which starts at the anchor minus 13 weeks
//     (DATA-SEED-009) and ends at the anchor, so each lies in that window;
//   - scheduled instants: deadlines and planned times computed forward from a
//     simulated instant (SLA's dueAtIso, dueSoonAtIso, followUpAtIso,
//     nextChangeAtIso; governance activationAtIso; token and session expiry;
//     NOTIF's nextAttemptAtIso). An attempt open at the anchor is due after
//     it, so these are only bounded below by the window start;
//   - the encounter instant `encounterAtIso`, which EVAL derives from the
//     entered `encounterLocal` (EVAL-REC-018). It is never after the
//     simulated "now" of the save (EVAL-SAVE-009) and never before
//     `settings.evaluation.minEncounterDate`, default 2020-01-01 (EVAL-SAVE-010),
//     taken here a day early so any program time zone passes. A call may
//     happen before the seeded window opens, so the window start is not its bound.
//
// Test data only: the seeded stores are synthetic.

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import { walkFields } from './seed-history-queries.js';
import { runSeed } from './seed-runner.js';

/** The token that stands in for `meta.storeEpoch` in an epoch-free hash. */
export const STORE_EPOCH_TOKEN = '<STORE_EPOCH>';

/** A bare ULID as `meta.storeEpoch` holds it. */
export const BARE_ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/** Scheduled instants: computed forward from a simulated instant, so they may lie after the anchor. */
export const SCHEDULED_INSTANT_KEYS = Object.freeze(
  new Set([
    'dueAtIso',
    'dueSoonAtIso',
    'followUpAtIso',
    'nextChangeAtIso',
    'activationAtIso',
    'expiresAtIso',
    'idleExpiresAtIso',
    'absoluteExpiresAtIso',
    'nextAttemptAtIso',
  ]),
);

/** The encounter instant, bounded by EVAL's save-time rules instead of the seeded window. */
export const ENCOUNTER_INSTANT_KEY = 'encounterAtIso';

/** One day before EVAL's default minimum encounter date (2020-01-01), in any time zone. */
export const MIN_ENCOUNTER_ISO = '2019-12-31T00:00:00.000Z';

/**
 * sha256 of a text, as lower-case hex.
 * @param {string} text
 */
export function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * sha256 of a store file's text with every occurrence of its `storeEpoch`
 * replaced by STORE_EPOCH_TOKEN (DATA-SEED-029: hashes computed with
 * `storeEpoch` excluded).
 * @param {string} text the data.json text
 * @param {string} storeEpoch that file's `meta.storeEpoch`
 */
export function epochFreeSha256(text, storeEpoch) {
  if (typeof storeEpoch !== 'string' || storeEpoch.length === 0) {
    throw new TypeError('epochFreeSha256 needs the store file\'s meta.storeEpoch.');
  }
  return sha256Hex(text.split(storeEpoch).join(STORE_EPOCH_TOKEN));
}

/**
 * Runs the generator (runSeed's options) and records the real clock around
 * the run. Also reads credentials.json as text, for byte comparisons.
 * @param {object} [options] runSeed's options
 */
export async function timedSeed(options = {}) {
  const realBeforeMs = Date.now();
  const run = await runSeed(options);
  const realAfterMs = Date.now();
  const credentialsText = await readFile(run.credentialsPath, 'utf8');
  return { ...run, credentialsText, realBeforeMs, realAfterMs };
}

/**
 * Every stored instant field anywhere in `value`: a key ending in `AtIso`, or
 * the key `atIso`, as `{ path, key, value }` in walk order.
 * @param {unknown} value
 */
export function instantFieldsOf(value) {
  const found = [];
  walkFields(value, (key, fieldValue, path) => {
    if (key === 'atIso' || key.endsWith('AtIso')) found.push({ path, key, value: fieldValue });
  });
  return found;
}

function isZuluInstant(value) {
  return typeof value === 'string' && value.endsWith('Z') && Number.isFinite(Date.parse(value));
}

/**
 * The instant fields of `value` that break the time rules, as readable
 * strings (empty when every field passes), and how many non-null fields were
 * checked. Null values are skipped (an instant not yet reached).
 *   - recorded instants lie in [startIso, endIso];
 *   - scheduled instants lie at or after startIso;
 *   - encounterAtIso lies in [MIN_ENCOUNTER_ISO, endIso].
 * Every non-null value must be an ISO 8601 UTC instant ending in `Z`.
 * @param {unknown} value
 * @param {{ startIso: string, endIso: string }} window
 * @returns {{ checked: number, recorded: number, violations: string[] }}
 */
export function instantViolations(value, { startIso, endIso }) {
  const startMs = Date.parse(startIso);
  const endMs = Date.parse(endIso);
  const minEncounterMs = Date.parse(MIN_ENCOUNTER_ISO);
  const violations = [];
  let checked = 0;
  let recorded = 0;
  for (const field of instantFieldsOf(value)) {
    if (field.value === null) continue;
    checked += 1;
    if (!isZuluInstant(field.value)) {
      violations.push(`${field.path} is not a UTC instant: ${JSON.stringify(field.value)}`);
      continue;
    }
    const ms = Date.parse(field.value);
    if (SCHEDULED_INSTANT_KEYS.has(field.key)) {
      if (ms < startMs) violations.push(`${field.path} ${field.value} is before ${startIso}`);
    } else if (field.key === ENCOUNTER_INSTANT_KEY) {
      if (ms < minEncounterMs || ms > endMs) violations.push(`${field.path} ${field.value} is outside [${MIN_ENCOUNTER_ISO}, ${endIso}]`);
    } else {
      recorded += 1;
      if (ms < startMs || ms > endMs) violations.push(`${field.path} ${field.value} is outside [${startIso}, ${endIso}]`);
    }
  }
  return { checked, recorded, violations };
}

function listOf(doc, collection) {
  const list = doc?.[collection];
  return Array.isArray(list) ? list : [];
}

function sortedCounts(keys) {
  const counts = {};
  for (const key of [...keys].sort()) counts[key] = (counts[key] ?? 0) + 1;
  return counts;
}

/**
 * Evaluations counted by final status, soft-deleted ones under
 * `<status> (deleted)`, as an object with sorted keys.
 * @param {object} doc
 */
export function evaluationStatusCounts(doc) {
  return sortedCounts(listOf(doc, 'evaluations').map((e) => (e.deleted ? `${e.status} (deleted)` : String(e.status))));
}

/**
 * Recurrence cases counted by `<requiredActionKey>|<status>` (RECUR's
 * required tier and case status), as an object with sorted keys.
 * @param {object} doc
 */
export function recurrenceTierStatusHistogram(doc) {
  return sortedCounts(listOf(doc, 'recurrenceCases').map((c) => `${c.requiredActionKey}|${c.status}`));
}

/**
 * The governance outcomes of a seeded store (data-platform design, Seed
 * generator, Governance): SLA configuration requests by subject, status and
 * kind (direct or governed), breach category change sets by status and kind,
 * and the configuration history rows by subject (the activations, the
 * calendar holiday edit included), each as counts with sorted keys.
 * @param {object} doc
 */
export function governanceOutcomes(doc) {
  const kind = (record) => (record.direct ? 'direct' : 'governed');
  return {
    slaConfigurationRequests: sortedCounts(listOf(doc, 'slaConfigurationRequests').map((r) => `${r.subject}|${r.status}|${kind(r)}`)),
    breachCategoryChangeSets: sortedCounts(listOf(doc, 'breachCategoryChangeSets').map((r) => `${r.status}|${kind(r)}`)),
    slaConfigurationHistory: sortedCounts(listOf(doc, 'slaConfigurationHistory').map((r) => `${r.subject}|${r.sourceCollection}`)),
  };
}
