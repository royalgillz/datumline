// MDATA's score classification (master-data design, Data Model, Program):
//   - `classifyScore(bands, score)` maps a score to the key of the highest
//     classification band whose `minScore` is at or below it. It checks the
//     bands first and throws an `Error` naming the problem for bands the band
//     rules reject, whatever the score: master-data validation never stores
//     such bands, so a caller holding them has a defect that must surface.
//     For valid bands, a score that is null, missing or not a finite number
//     returns null (no classification, "Not classified"); it is never treated
//     as 0. A finite score below 0 or above 100 throws: a weighted score is
//     always from 0 to 100, so such a score is a caller defect, never clamped.
//   - `isHighOrCritical(key)` is true for the key `high` or `critical` and
//     false for any other value; classification and severity share the keys.
//   - `classificationBandsProblem(bands)` is the band rule check both use:
//     the master-data schemas report the same problem on `classificationBands`.
//
// Labels, colours and tones are UI's, keyed by `key`; this module holds none.
// Pure module: no clock, randomness, environment or storage.
// @spec MDATA-BAND-005, MDATA-BAND-006, MDATA-BAND-008, MDATA-BAND-009, MDATA-BAND-010, MDATA-BAND-011, MDATA-BAND-012

/** The four classification band keys, in stored order (highest band first). */
export const CLASSIFICATION_KEYS = Object.freeze(['meets_standard', 'medium', 'high', 'critical']);

/** The highest `minScore` a band may hold. */
export const MAX_MIN_SCORE = 100;

/**
 * The problem with a classification band list, or null when the band rules
 * accept it (MDATA-BAND-001 to 003): exactly the four keys `meets_standard`,
 * `medium`, `high`, `critical` in that order, integer `minScore` values with
 * `100 >= meets_standard > medium > high > 0`, and `critical` at 0.
 * Keys beyond `key` and `minScore` are not judged here.
 * @param {unknown} bands
 * @returns {string | null} a complete sentence naming the problem, or null
 */
export function classificationBandsProblem(bands) {
  if (!Array.isArray(bands)) return 'Classification bands must be a list of four bands.';
  if (bands.length !== CLASSIFICATION_KEYS.length) {
    return `Classification bands must be exactly four bands (${CLASSIFICATION_KEYS.join(', ')}); found ${bands.length}.`;
  }
  for (let i = 0; i < bands.length; i += 1) {
    const band = bands[i];
    if (band === null || typeof band !== 'object' || Array.isArray(band)) {
      return `Classification band ${i + 1} must be an object with a key and a minScore.`;
    }
    if (band.key !== CLASSIFICATION_KEYS[i]) {
      return `Classification bands must be in the order ${CLASSIFICATION_KEYS.join(', ')}; band ${i + 1} must be ${CLASSIFICATION_KEYS[i]}.`;
    }
    if (typeof band.minScore !== 'number' || !Number.isInteger(band.minScore)) {
      return `The minScore of ${band.key} must be a whole number.`;
    }
    if (band.minScore < 0 || band.minScore > MAX_MIN_SCORE) {
      return `The minScore of ${band.key} must be from 0 to ${MAX_MIN_SCORE}.`;
    }
  }
  const [meets, medium, high, critical] = bands.map((band) => band.minScore);
  if (!(meets > medium && medium > high && high > 0)) {
    return 'Classification band minScores must be strictly descending, with high above 0.';
  }
  if (critical !== 0) return 'The minScore of critical must be 0.';
  return null;
}

/**
 * The key of the highest band whose `minScore` is at or below `score`.
 * @param {ReadonlyArray<{ key: string, minScore: number }>} bands valid bands in stored order
 * @param {unknown} score the weighted score, or null when nothing was scored
 * @returns {string | null} the band key, or null for a score that is not a finite number
 * @throws {Error} naming the problem when the bands break the band rules,
 *   or naming the score when a finite score is below 0 or above 100
 * @spec MDATA-BAND-005, MDATA-BAND-006, MDATA-BAND-009, MDATA-BAND-010, MDATA-BAND-012
 */
export function classifyScore(bands, score) {
  const problem = classificationBandsProblem(bands);
  if (problem !== null) throw new Error(`classifyScore: ${problem}`);
  if (typeof score !== 'number' || !Number.isFinite(score)) return null;
  if (score < 0 || score > MAX_MIN_SCORE) {
    throw new Error(`classifyScore: the score ${score} is outside 0 to ${MAX_MIN_SCORE}.`);
  }
  // critical's minScore is 0, so every score from 0 to 100 finds a band.
  return bands.find((band) => score >= band.minScore).key;
}

/**
 * True for the classification or severity key `high` or `critical`, false for
 * any other value (null, undefined, labels and objects included).
 * @param {unknown} key
 * @returns {boolean}
 * @spec MDATA-BAND-011
 */
export function isHighOrCritical(key) {
  return key === 'high' || key === 'critical';
}
