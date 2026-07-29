// IAM's MRN normalization and masking in the shared domain module
// (identity-access design, Patient Identifier Display Policy, "Normalization
// and masking"):
//   - `normalizeMrn(value)`: trim, upper-case, remove all whitespace and
//     hyphens. EVAL's duplicate detection and MRN search match on this value;
//     the stored MRN stays as entered.
//   - `maskMrn(value)`: the masked form the server sends as `mrnMasked`:
//     four bullets (U+2022), a space and the last 4 characters of the
//     normalized value when it has 8 or more characters, otherwise the four
//     bullets alone, so a short MRN is never mostly revealed.
//
// Masking is applied by the server's projection, never by React components.
// Pure module: no clock, no randomness, no I/O, no third-party imports.
// @spec IAM-MRN-016, IAM-MRN-018, IAM-MRN-019

/** The four bullets of the mask, U+2022 written by code point. */
const MASK = '••••';

/** The shortest normalized MRN whose last four characters may be shown. */
const MIN_REVEAL_LENGTH = 8;

/** How many trailing characters the mask reveals. */
const REVEALED_CHARACTERS = 4;

/** Every whitespace character and every hyphen-minus. */
const STRIPPED_RE = /[\s-]+/g;

/**
 * The normalized MRN: trimmed, upper-cased, with every whitespace character
 * and hyphen removed. A null or undefined value normalizes to the empty string.
 * @spec IAM-MRN-016
 * @param {string} value
 * @returns {string}
 */
export function normalizeMrn(value) {
  if (value == null) return '';
  return String(value).trim().toUpperCase().replace(STRIPPED_RE, '');
}

/**
 * The masked MRN: `•••• ` and the last 4 normalized characters when the
 * normalized value has 8 or more characters, otherwise `••••` alone.
 * Characters are counted by code point.
 * @spec IAM-MRN-018, IAM-MRN-019
 * @param {string} value
 * @returns {string}
 */
export function maskMrn(value) {
  const characters = Array.from(normalizeMrn(value));
  if (characters.length < MIN_REVEAL_LENGTH) return MASK;
  return `${MASK} ${characters.slice(-REVEALED_CHARACTERS).join('')}`;
}
