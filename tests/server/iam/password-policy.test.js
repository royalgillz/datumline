// IAM password policy (server/iam/passwords.js, checkPasswordPolicy) and the
// bundled common-password list (server/iam/common-passwords.js).
//
// Expected behavior: docs/intent/identity-access/identity-access-design.md,
// Credentials Store ("Passwords are 12 to 64 characters and at most 72 bytes
// in UTF-8, must not contain the email's local part, and must not be in a
// short bundled list of common passwords. No composition rules.") and
// decision G233 (docs/research/slice10/decisions-10.md): the list is
// `server/iam/common-passwords.js` exporting `COMMON_PASSWORDS`, a frozen
// `Set` of a few hundred lower-cased entries, with no new dependency.
//
// Module contract (slice-10 plan, sub-slice 10b, area B1):
//   - `checkPasswordPolicy(password, { email }) -> string[]`: one display
//     message per failing rule, every failing rule listed, `[]` when the
//     password passes. The routes put these messages under `fields.password`
//     (setup) or `fields.newPassword` (change); those halves are B2 and B3.
// The tests count failing rules and compare messages between rules; they do
// not fix the wording.
//
// Length counts Unicode code points (identity-access design, Credentials
// Store "Hashing"): most cases use ASCII and BMP characters, where UTF-16
// units and code points agree, and one case uses astral characters, where
// they differ. Both the local-part check and the common-password check
// ignore case.
//
// Final location: tests/server/iam/password-policy.test.js (Vitest project "server").
// Test data only: every password and email below is fictional.
import { describe, expect, it } from 'vitest';

import { COMMON_PASSWORDS } from '../../../server/iam/common-passwords.js';
import { checkPasswordPolicy } from '../../../server/iam/passwords.js';
import { expectNoEmDash } from '../../helpers/server/assertions.js';

const EMAIL = 'dana.reyes@test.local';
const OTHER_EMAIL = 'sam.ortiz@test.local';
const GOOD = 'Harbor-Lantern-Quilt-42';
const SOURCE = 'Harbor-Lantern-Quilt-42-Meadow-Copper-Signal-17-Orchard-Pebble-93-Ember-Thistle-58';

const utf8Bytes = (value) => Buffer.byteLength(value, 'utf8');

/** Runs the policy and checks the shape of its answer: distinct, non-empty display strings. */
function failures(password, email = EMAIL) {
  const result = checkPasswordPolicy(password, { email });
  expect(Array.isArray(result)).toBe(true);
  for (const message of result) {
    expect(typeof message).toBe('string');
    expect(message.trim().length).toBeGreaterThan(0);
  }
  expect(new Set(result).size).toBe(result.length);
  expectNoEmDash(result);
  return result;
}

describe('checkPasswordPolicy, length', () => {
  // @spec IAM-PWD-002
  it('rejects a password shorter than 12 characters and accepts one of exactly 12', () => {
    expect(failures('Quilt-Ember')).toHaveLength(1); // 11 characters
    expect(failures('')).toHaveLength(1);
    expect(failures('Quilt-Ember7')).toEqual([]); // 12 characters
  });

  // @spec IAM-PWD-002
  it('accepts a password of exactly 64 characters and rejects one of 65', () => {
    const sixtyFour = SOURCE.slice(0, 64);
    const sixtyFive = SOURCE.slice(0, 65);
    expect(sixtyFour).toHaveLength(64);
    expect(utf8Bytes(sixtyFive)).toBeLessThanOrEqual(72);

    expect(failures(sixtyFour)).toEqual([]);
    expect(failures(sixtyFive)).toHaveLength(1);
  });

  // @spec IAM-PWD-002
  it('counts code points, not UTF-16 units: an astral character is one character', () => {
    const eleven = '\u{1F600}'.repeat(11); // 11 code points, 22 UTF-16 units, 44 bytes
    const twelve = '\u{1F600}'.repeat(12); // 12 code points, 24 UTF-16 units, 48 bytes
    expect([eleven.length, utf8Bytes(eleven), twelve.length, utf8Bytes(twelve)]).toEqual([22, 44, 24, 48]);
    expect(COMMON_PASSWORDS.has(eleven)).toBe(false);
    expect(COMMON_PASSWORDS.has(twelve)).toBe(false);

    const [shortMessage] = failures('Quilt-Ember');
    expect(failures(eleven)).toEqual([shortMessage]);
    expect(failures(twelve)).toEqual([]);
  });
});

describe('checkPasswordPolicy, UTF-8 byte limit', () => {
  // @spec IAM-PWD-003
  it('accepts 72 bytes and rejects 73 or more, even when the character count is within 12 to 64', () => {
    const euro72 = '€'.repeat(24); // 24 characters, 3 bytes each
    const euro75 = '€'.repeat(25); // 25 characters, 75 bytes
    const accent72 = 'é'.repeat(36); // 36 characters, 2 bytes each
    const accent74 = 'é'.repeat(37); // 37 characters, 74 bytes
    const mixed73 = `Harbor-Lantern-${'é'.repeat(29)}`; // 44 characters, 15 + 58 = 73 bytes
    expect([utf8Bytes(euro72), utf8Bytes(euro75), utf8Bytes(accent72), utf8Bytes(accent74), utf8Bytes(mixed73)]).toEqual([72, 75, 72, 74, 73]);

    expect(failures(euro72)).toEqual([]);
    expect(failures(accent72)).toEqual([]);
    expect(failures(euro75)).toHaveLength(1);
    expect(failures(accent74)).toHaveLength(1);
    expect(failures(mixed73)).toHaveLength(1);
  });

  // @spec IAM-PWD-002, IAM-PWD-003
  it('lists both the character rule and the byte rule when a password breaks both, with different messages', () => {
    const tooLong = SOURCE.slice(0, 73); // 73 characters, 73 bytes
    const tooManyBytes = '€'.repeat(25); // only the byte rule
    const tooManyChars = SOURCE.slice(0, 65); // only the character rule

    const both = failures(tooLong);
    expect(both).toHaveLength(2);
    const [byteMessage] = failures(tooManyBytes);
    const [charMessage] = failures(tooManyChars);
    expect(byteMessage).not.toBe(charMessage);
    expect([...both].sort()).toEqual([byteMessage, charMessage].sort());
  });
});

describe('checkPasswordPolicy, the email local part', () => {
  // @spec IAM-PWD-004
  it('rejects a password that contains the local part of the user email, wherever it appears', () => {
    expect(failures('Orchard-dana.reyes-Lantern')).toHaveLength(1);
    expect(failures('dana.reyes-Orchard-Lantern')).toHaveLength(1);
    expect(failures('Orchard-Lantern-dana.reyes')).toHaveLength(1);
  });

  // @spec IAM-PWD-004
  it('ignores case in both the password and the email when looking for the local part', () => {
    const [localPartMessage] = failures('Orchard-dana.reyes-Lantern');
    expect(failures('Orchard-DANA.Reyes-Lantern')).toEqual([localPartMessage]);
    expect(failures('Orchard-dana.reyes-Lantern', 'Dana.Reyes@Test.Local')).toEqual([localPartMessage]);
    expect(failures('Orchard-DANA.REYES-Lantern', 'Dana.Reyes@Test.Local')).toEqual([localPartMessage]);
  });

  // @spec IAM-PWD-004
  it('judges the local part of the given user only, and the whole local part, not a fragment of it', () => {
    expect(failures('Orchard-dana.reyes-Lantern', OTHER_EMAIL)).toEqual([]);
    expect(failures('Orchard-dana-Lantern-Quilt')).toEqual([]); // "dana" alone is not the local part
    expect(failures('Orchard-test.local-Lantern')).toEqual([]); // the domain is not the local part
  });

  // @spec IAM-PWD-002, IAM-PWD-004
  it('lists every failing rule: a short password that holds the local part fails two rules with different messages', () => {
    const result = failures('dana.reyes1'); // 11 characters, holds the local part
    expect(result).toHaveLength(2);
    const [shortMessage] = failures('Quilt-Ember');
    const [localPartMessage] = failures('Orchard-dana.reyes-Lantern');
    expect(shortMessage).not.toBe(localPartMessage);
    expect([...result].sort()).toEqual([shortMessage, localPartMessage].sort());
  });
});

describe('the bundled common-password list', () => {
  const NOBODY = 'zq.nobody@test.local';
  const entries = [...COMMON_PASSWORDS];
  const policySized = entries.filter((e) => e.length >= 12 && e.length <= 64 && utf8Bytes(e) <= 72 && !e.includes('zq.nobody'));

  // @spec IAM-PWD-005
  it('is a frozen Set of a few hundred non-empty, lower-cased strings (G233)', () => {
    expect(COMMON_PASSWORDS).toBeInstanceOf(Set);
    expect(Object.isFrozen(COMMON_PASSWORDS)).toBe(true);
    const sizeBefore = COMMON_PASSWORDS.size;
    expect(() => COMMON_PASSWORDS.add('zq-not-listed')).toThrow(TypeError);
    expect(() => COMMON_PASSWORDS.delete(entries[0])).toThrow(TypeError);
    expect(() => COMMON_PASSWORDS.clear()).toThrow(TypeError);
    expect(COMMON_PASSWORDS.size).toBe(sizeBefore);
    expect(COMMON_PASSWORDS.has('zq-not-listed')).toBe(false);
    expect(COMMON_PASSWORDS.size).toBeGreaterThanOrEqual(100);
    expect(COMMON_PASSWORDS.size).toBeLessThan(1000);
    for (const entry of entries) {
      expect(typeof entry).toBe('string');
      expect(entry.length).toBeGreaterThan(0);
      expect(entry).toBe(entry.toLowerCase());
    }
    // Entries shorter than 12 already fail the length rule; the list needs
    // entries the length rules let through for its own rule to matter.
    expect(policySized.length).toBeGreaterThan(0);
  });

  // @spec IAM-PWD-005
  it('rejects every listed password, and a listed password of a valid length fails exactly the common-password rule', () => {
    for (const entry of entries) expect(failures(entry, NOBODY).length).toBeGreaterThan(0);
    for (const entry of policySized) expect(failures(entry, NOBODY)).toHaveLength(1);

    const [commonMessage] = failures(policySized[0], NOBODY);
    const [shortMessage] = failures('Quilt-Ember', NOBODY);
    expect(commonMessage).not.toBe(shortMessage);
  });

  // @spec IAM-PWD-005
  it('ignores case: a listed password in upper or mixed case fails exactly the common-password rule', () => {
    const [commonMessage] = failures(policySized[0], NOBODY);
    const upper = policySized[0].toUpperCase();
    const mixed = [...policySized[0]].map((ch, i) => (i % 2 ? ch.toUpperCase() : ch)).join('');
    expect(upper).not.toBe(policySized[0]);
    expect(COMMON_PASSWORDS.has(upper)).toBe(false);
    expect(failures(upper, NOBODY)).toEqual([commonMessage]);
    expect(failures(mixed, NOBODY)).toEqual([commonMessage]);
  });

  // @spec IAM-PWD-005
  it('accepts a password of the same shape that is not on the list', () => {
    expect(COMMON_PASSWORDS.has(GOOD.toLowerCase())).toBe(false);
    expect(failures(GOOD, NOBODY)).toEqual([]);
  });
});

describe('checkPasswordPolicy, no composition rules', () => {
  // @spec IAM-PWD-006
  it('accepts passwords of one character class only: lower case, upper case, digits, spaces between words, no letters', () => {
    const singleClass = [
      'lanternquiltorchard',
      'LANTERNQUILTORCHARD',
      '839204718263',
      'lantern quilt orchard meadow',
      '8392-0471-8263',
      'été lanterne verger',
    ];
    for (const password of singleClass) {
      expect(COMMON_PASSWORDS.has(password.toLowerCase())).toBe(false);
      expect(failures(password)).toEqual([]);
    }
  });

  // @spec IAM-PWD-002, IAM-PWD-003, IAM-PWD-004, IAM-PWD-005, IAM-PWD-006
  it('returns an empty list for a password that passes every rule', () => {
    expect(failures(GOOD)).toEqual([]);
  });
});
