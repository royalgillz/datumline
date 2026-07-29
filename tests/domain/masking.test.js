// IAM's MRN normalization and masking in the shared domain module
// (src/domain/masking.js): `normalizeMrn(value)` and `maskMrn(value)`.
//
// Expected behavior comes from docs/intent/identity-access/identity-access-design.md,
// Patient Identifier Display Policy, "Normalization and masking":
//   - `normalizeMrn(value)`: trim, upper-case, remove all whitespace and
//     hyphens (the normalization EVAL uses for duplicate detection);
//   - `maskMrn(value)`: when the normalized value has 8 or more characters,
//     the mask `•••• ` (four bullets, U+2022, then one space)
//     followed by its last 4 characters; otherwise the four bullets alone.
// Module contract: data-platform design, Module Map (slice 2), shared domain
// module files (`masking.js`: `normalizeMrn`, `maskMrn`, owner IAM, sub-slice 2b).
//
// Test data only: every MRN below is a made-up string, not a patient identifier.
//
// Not asserted, because no design or spec fixes it: the result for an input
// that is not a string, and how characters other than whitespace and hyphens
// beyond the ASCII range are treated.
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';
import { maskMrn, normalizeMrn } from '../../src/domain/masking.js';

/** Four bullets, U+2022, written by code point so the file stays ASCII. */
const BULLETS = '••••';

describe('normalizeMrn', () => {
  // @spec IAM-MRN-016
  it('trims, upper-cases and removes spaces and hyphens', () => {
    expect(normalizeMrn(' ab-12 3456 78 ')).toBe('AB12345678');
  });

  // @spec IAM-MRN-016
  it('removes every kind of whitespace, not only spaces', () => {
    expect(normalizeMrn('\tab\n12\r34  56\t')).toBe('AB123456');
  });

  // @spec IAM-MRN-016
  it('removes every hyphen, including runs and leading or trailing ones', () => {
    expect(normalizeMrn('-ab--12---34-')).toBe('AB1234');
  });

  // @spec IAM-MRN-016
  it('keeps characters other than whitespace and hyphens', () => {
    expect(normalizeMrn('ab.12/34_x')).toBe('AB.12/34_X');
  });

  // @spec IAM-MRN-016
  it('leaves an already normalized value unchanged and is idempotent', () => {
    expect(normalizeMrn('AB12345678')).toBe('AB12345678');
    expect(normalizeMrn(normalizeMrn(' x9-y8 z7 '))).toBe('X9Y8Z7');
  });

  // @spec IAM-MRN-016
  it('normalizes a value of only whitespace and hyphens to the empty string', () => {
    expect(normalizeMrn(' - \t- ')).toBe('');
  });

  // @spec IAM-MRN-016
  it('gives the same result for differently typed forms of one MRN (duplicate detection)', () => {
    const forms = ['ab-1234-5678', 'AB 1234 5678', '  ab12345678 ', 'Ab-12-34-56-78'];
    expect(new Set(forms.map(normalizeMrn))).toEqual(new Set(['AB12345678']));
  });
});

describe('maskMrn', () => {
  // @spec IAM-MRN-018
  it('shows the last four normalized characters after the mask for a 10-character MRN', () => {
    expect(maskMrn('AB-1234-5678')).toBe('•••• 5678');
  });

  // @spec IAM-MRN-018
  it('uses exactly four U+2022 bullets and one space before the last four characters', () => {
    const masked = maskMrn('AB-1234-5678');
    expect(masked).toHaveLength(9);
    expect([...masked.slice(0, 4)].map((c) => c.codePointAt(0))).toEqual([0x2022, 0x2022, 0x2022, 0x2022]);
    expect(masked.charAt(4)).toBe(' ');
    expect(masked.slice(5)).toBe('5678');
  });

  // @spec IAM-MRN-018
  it('masks an MRN of exactly 8 normalized characters with its last four', () => {
    expect(maskMrn('ab-123456')).toBe(`${BULLETS} 3456`);
  });

  // @spec IAM-MRN-018, IAM-MRN-016
  it('takes the last four from the normalized value, upper-cased, with spaces and hyphens removed', () => {
    expect(maskMrn(' abcd-ef gh ')).toBe(`${BULLETS} EFGH`);
    expect(maskMrn('ab12 34-5-6 7 8')).toBe(`${BULLETS} 5678`);
  });

  // @spec IAM-MRN-018
  it('masks a long MRN to the same nine-character form', () => {
    expect(maskMrn('XY0000000000000009876')).toBe(`${BULLETS} 9876`);
  });

  // @spec IAM-MRN-019
  it('returns the four bullets alone for an MRN of 7 normalized characters', () => {
    expect(maskMrn('12-34567')).toBe('••••');
  });

  // @spec IAM-MRN-019, IAM-MRN-016
  it('counts the length after normalization, so spaces and hyphens do not reach 8', () => {
    expect(maskMrn(' 1 2-3 4-5 6 7 ')).toBe(BULLETS);
    expect(maskMrn('a-b-c-d-e-f-g')).toBe(BULLETS);
  });

  // @spec IAM-MRN-019
  it('returns the four bullets alone for short and empty values', () => {
    expect(maskMrn('1234')).toBe(BULLETS);
    expect(maskMrn('A')).toBe(BULLETS);
    expect(maskMrn('')).toBe(BULLETS);
    expect(maskMrn(' -  - ')).toBe(BULLETS);
  });

  // @spec IAM-MRN-019
  it('never reveals any character of a short MRN', () => {
    const masked = maskMrn('ZQ-9876');
    expect(masked).toBe(BULLETS);
    for (const c of 'ZQ9876') expect(masked).not.toContain(c);
  });
});
