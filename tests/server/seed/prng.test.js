// @vitest-environment node
// Seed tests (sub-slice 2h, area A5): the seeded PRNG of the seed generator,
// `createPrng(seed)` in scripts/seed/prng.js with `next()`, `int(min, max)`,
// `pick(list)` and `bytes(n)` (data-platform design, Module Map > Scripts;
// Starting Data: Archive and Seed > Seed generator, Determinism).
//
// One seeded PRNG is the only source of randomness in seeded record content
// (ratings, comments, timings, names, MRNs, ULID random bits), so the same
// seed gives the same draws, each instance keeps its own state, and a draw
// never reaches for Math.random or the system's crypto randomness.
//
// Test data only.

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createPrng } from '../../../scripts/seed/prng.js';

const DEFAULT_SEED = 20261008;

function draws(prng, count) {
  return Array.from({ length: count }, () => prng.next());
}

describe('createPrng (scripts/seed/prng.js)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // @spec DATA-SEED-026
  it('gives the same 200 next() values for the same seed, each a number in [0, 1)', () => {
    const first = draws(createPrng(DEFAULT_SEED), 200);
    const second = draws(createPrng(DEFAULT_SEED), 200);
    expect(first).toHaveLength(200);
    expect(second).toEqual(first);
    for (const value of first) {
      expect(typeof value).toBe('number');
      expect(Number.isFinite(value)).toBe(true);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
    // A real sequence, not a constant.
    expect(new Set(first).size).toBeGreaterThan(190);
  });

  // @spec DATA-SEED-026
  it('keeps its state per instance: drawing from one PRNG never changes another of the same seed', () => {
    // b draws 40 values in the loop below, so the reference holds 40.
    const reference = draws(createPrng(DEFAULT_SEED), 40);
    const a = createPrng(DEFAULT_SEED);
    const b = createPrng(DEFAULT_SEED);
    const fromA = [];
    const fromB = [];
    for (let i = 0; i < 20; i += 1) {
      fromA.push(a.next());
      // b draws twice as fast; a must still follow the reference sequence.
      fromB.push(b.next());
      b.next();
    }
    expect(fromA).toEqual(reference.slice(0, 20));
    expect(fromB).toEqual(reference.filter((_, i) => i % 2 === 0));
  });

  // @spec DATA-SEED-026
  it('int(1, 5) returns integers from 1 to 5 inclusive and hits both ends in 1,000 draws', () => {
    const prng = createPrng(DEFAULT_SEED);
    const values = Array.from({ length: 1000 }, () => prng.int(1, 5));
    for (const value of values) {
      expect(Number.isInteger(value)).toBe(true);
      expect(value).toBeGreaterThanOrEqual(1);
      expect(value).toBeLessThanOrEqual(5);
    }
    expect(values).toContain(1);
    expect(values).toContain(5);
    expect(new Set(values)).toEqual(new Set([1, 2, 3, 4, 5]));
  });

  // @spec DATA-SEED-026
  it('int(min, max) gives the same values for the same seed', () => {
    const a = createPrng(DEFAULT_SEED);
    const b = createPrng(DEFAULT_SEED);
    const fromA = Array.from({ length: 50 }, () => a.int(0, 999999));
    const fromB = Array.from({ length: 50 }, () => b.int(0, 999999));
    expect(fromB).toEqual(fromA);
  });

  // @spec DATA-SEED-026
  it("pick(['a', 'b', 'c']) returns a member of the list, reaches every member and leaves the list unchanged", () => {
    const prng = createPrng(DEFAULT_SEED);
    const list = ['a', 'b', 'c'];
    const picks = Array.from({ length: 300 }, () => prng.pick(list));
    for (const value of picks) expect(['a', 'b', 'c']).toContain(value);
    expect(new Set(picks)).toEqual(new Set(['a', 'b', 'c']));
    expect(list).toEqual(['a', 'b', 'c']);
    const again = createPrng(DEFAULT_SEED);
    expect(Array.from({ length: 300 }, () => again.pick(list))).toEqual(picks);
  });

  // @spec DATA-SEED-026
  it('bytes(16) returns a Uint8Array of 16 bytes, the same for the same seed', () => {
    const first = createPrng(DEFAULT_SEED).bytes(16);
    const second = createPrng(DEFAULT_SEED).bytes(16);
    expect(first).toBeInstanceOf(Uint8Array);
    expect(first).toHaveLength(16);
    for (const byte of first) {
      expect(Number.isInteger(byte)).toBe(true);
      expect(byte).toBeGreaterThanOrEqual(0);
      expect(byte).toBeLessThanOrEqual(255);
    }
    expect(Array.from(second)).toEqual(Array.from(first));
    // 16 bytes that are all equal would mean the ULID random part is not drawn.
    expect(new Set(first).size).toBeGreaterThan(1);
  });

  // @spec DATA-SEED-026
  it('createPrng(7) differs from the default seed within the first 10 values', () => {
    const seven = draws(createPrng(7), 10);
    const standard = draws(createPrng(DEFAULT_SEED), 10);
    expect(seven).not.toEqual(standard);
    expect(seven.some((value, i) => value !== standard[i])).toBe(true);
    // Seed 7 is itself reproducible.
    expect(draws(createPrng(7), 10)).toEqual(seven);
  });

  // @spec DATA-SEED-026
  it('draws without calling Math.random or crypto.getRandomValues', () => {
    const mathRandom = vi.spyOn(Math, 'random');
    const getRandomValues = vi.spyOn(globalThis.crypto, 'getRandomValues');
    const prng = createPrng(DEFAULT_SEED);
    for (let i = 0; i < 50; i += 1) {
      prng.next();
      prng.int(1, 5);
      prng.pick(['a', 'b', 'c']);
      prng.bytes(16);
    }
    expect(mathRandom).not.toHaveBeenCalled();
    expect(getRandomValues).not.toHaveBeenCalled();
  });
});
