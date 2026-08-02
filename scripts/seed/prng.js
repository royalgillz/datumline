// The seed generator's one source of randomness (data-platform design:
// Starting Data: Archive and Seed > Seed generator, Determinism; Module Map >
// Scripts `scripts/seed/prng.js`).
//
// createPrng(seed) returns a deterministic generator: the same integer seed
// always yields the same sequence, and each instance keeps its own state.
// The core is sfc32 seeded through splitmix32, both 32-bit and exact in
// JavaScript's integer arithmetic, so the sequence is the same on every
// platform. `bytes(n)` feeds the ULID random bits (DATA Test seams,
// Randomness: `ulidRandom`).
// Pure module: no clock, environment or storage.
// @spec DATA-SEED-026

/** splitmix32: spreads one 32-bit seed into well-mixed state words. */
function splitmix32(state) {
  let s = state >>> 0;
  return () => {
    s = (s + 0x9e3779b9) >>> 0;
    let z = s;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
    return (z ^ (z >>> 16)) >>> 0;
  };
}

/**
 * A deterministic PRNG for one seed.
 * @param {number} seed an integer
 * @returns {{ next(): number, int(min: number, max: number): number, pick<T>(list: T[]): T, bytes(n: number): Uint8Array }}
 */
// @spec DATA-SEED-026
export function createPrng(seed) {
  if (!Number.isInteger(seed)) throw new TypeError('createPrng needs an integer seed.');
  const mix = splitmix32(seed);
  let a = mix();
  let b = mix();
  let c = mix();
  let d = mix();

  /** The next 32-bit unsigned value (sfc32). */
  function nextUint32() {
    const t = (((a + b) >>> 0) + d) >>> 0;
    d = (d + 1) >>> 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) >>> 0;
    c = ((c << 21) | (c >>> 11)) >>> 0;
    c = (c + t) >>> 0;
    return t;
  }
  // Discard the warm-up outputs, as sfc32's authors recommend.
  for (let i = 0; i < 12; i += 1) nextUint32();

  /** A number in [0, 1). */
  function next() {
    return nextUint32() / 4294967296;
  }

  /** An integer in [min, max], both ends included. */
  function int(min, max) {
    if (!Number.isInteger(min) || !Number.isInteger(max) || max < min) throw new RangeError('int(min, max) needs integers with min <= max.');
    return min + Math.floor(next() * (max - min + 1));
  }

  /** One member of a non-empty list; the list is left unchanged. */
  function pick(list) {
    if (!Array.isArray(list) || list.length === 0) throw new RangeError('pick needs a non-empty list.');
    return list[Math.floor(next() * list.length)];
  }

  /** `n` random bytes. */
  function bytes(n) {
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i += 1) out[i] = nextUint32() & 0xff;
    return out;
  }

  return Object.freeze({ next, int, pick, bytes });
}
