// IAM password hashing (identity-access design: Credentials Store
// "Hashing", Sign-in > Local accounts; Code modules `server/iam/passwords.js`).
//
// bcryptjs at cost 12 for every new hash, verification of any stored hash
// (an archived cost-10 hash verifies as a normal match and is upgraded by the
// sign-in route after its commit), cost detection, and a fixed cost-12 dummy
// hash: when a sign-in has no hash to compare against (unknown email, no
// password), the comparison still runs against the dummy, so response time
// does not reveal which accounts exist.
// @spec IAM-PWD-001, IAM-LOGIN-007, IAM-LOGIN-021, IAM-LOGIN-022

import bcrypt from 'bcryptjs';

import { COMMON_PASSWORDS } from './common-passwords.js';

/** The bcrypt cost of every new hash. */
export const BCRYPT_COST = 12;

/**
 * A fixed cost-12 bcrypt hash of a random value nobody knows, compared
 * against when a sign-in has no stored hash. It never matches a password.
 */
export const DUMMY_HASH = '$2b$12$HtVIvvlAoNZZLzY5KkEQCu0.LGYhTqf5rU/tkAhByXbJvQG73o046';

const BCRYPT_HASH_RE = /^\$2[aby]\$(\d{2})\$[./A-Za-z0-9]{53}$/;

/** The policy's display messages, one per rule (IAM-PWD-002 to 005). */
export const PASSWORD_POLICY_MESSAGES = Object.freeze({
  tooShort: 'Use at least 12 characters.',
  tooLong: 'Use at most 64 characters.',
  tooManyBytes: 'Use at most 72 bytes. Accented letters and other special characters count as more than one byte.',
  holdsEmail: 'Do not include the part of your email address before the @.',
  common: 'This password is too common. Choose one that is harder to guess.',
});

/**
 * The password policy: 12 to 64 characters (code points), at most 72 bytes in
 * UTF-8, not containing the email's local part and not in the bundled list
 * (both compared without regard to case), and no composition rule. Returns
 * one display message per failing rule, every failing rule listed, `[]` when
 * the password passes.
 * @param {string} password
 * @param {{ email?: string | null }} [context] the user's email
 * @returns {string[]}
 */
// @spec IAM-PWD-002, IAM-PWD-003, IAM-PWD-004, IAM-PWD-005, IAM-PWD-006
export function checkPasswordPolicy(password, { email = null } = {}) {
  const text = typeof password === 'string' ? password : '';
  const lower = text.toLowerCase();
  const characters = [...text].length;
  const failures = [];
  if (characters < 12) failures.push(PASSWORD_POLICY_MESSAGES.tooShort);
  if (characters > 64) failures.push(PASSWORD_POLICY_MESSAGES.tooLong);
  if (Buffer.byteLength(text, 'utf8') > 72) failures.push(PASSWORD_POLICY_MESSAGES.tooManyBytes);
  const localPart = String(email ?? '').split('@')[0].trim().toLowerCase();
  if (localPart.length > 0 && lower.includes(localPart)) failures.push(PASSWORD_POLICY_MESSAGES.holdsEmail);
  if (COMMON_PASSWORDS.has(lower)) failures.push(PASSWORD_POLICY_MESSAGES.common);
  return failures;
}

/**
 * Hashes a new password with bcrypt at cost 12 (or IAM's configured test cost).
 * @param {string} password
 * @param {number} [cost]
 * @returns {Promise<string>}
 */
// @spec IAM-PWD-001
export async function hashPassword(password, cost = BCRYPT_COST) {
  if (typeof password !== 'string') throw new TypeError('hashPassword takes the password as a string.');
  return bcrypt.hash(password, cost);
}

/**
 * Verifies a password against a stored hash. With no hash (null, or a value
 * that is not a bcrypt hash) it still runs one bcrypt comparison against
 * DUMMY_HASH and resolves false.
 * @param {string} password
 * @param {string | null} hash
 * @returns {Promise<boolean>}
 */
// @spec IAM-LOGIN-007, IAM-LOGIN-021
export async function verifyPassword(password, hash) {
  const candidate = typeof password === 'string' ? password : '';
  const usable = typeof hash === 'string' && BCRYPT_HASH_RE.test(hash);
  try {
    const matched = await bcrypt.compare(candidate, usable ? hash : DUMMY_HASH);
    return usable && typeof password === 'string' && matched === true;
  } catch {
    return false;
  }
}

/**
 * The bcrypt cost recorded in a hash, or null when the value is not a bcrypt hash.
 * @param {string} hash
 * @returns {number | null}
 */
// @spec IAM-LOGIN-022
export function costOf(hash) {
  const match = typeof hash === 'string' ? BCRYPT_HASH_RE.exec(hash) : null;
  return match ? Number(match[1]) : null;
}

/**
 * True when a verified hash should be replaced by a cost-12 hash of the same
 * password after the sign-in commit (a cost below 12, or below IAM's
 * configured test cost).
 * @param {string} hash
 * @param {number} [target]
 * @returns {boolean}
 */
// @spec IAM-LOGIN-022
export function needsRehash(hash, target = BCRYPT_COST) {
  const cost = costOf(hash);
  return cost !== null && cost < target;
}
