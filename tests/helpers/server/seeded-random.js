// Deterministic randomness and ULID helpers for server tests.
// seededUlidRandom(seed) is a getRandomValues-compatible function passed as
// createServer's options.ulidRandom (or createUlid({ random })), so the IDs a
// test sees are the same on every run.
// @spec DATA-SEAM-006, DATA-ID-012, DATA-ID-013

import { START_MS } from './timings.js';

/** Crockford base32 alphabet used by ULIDs (no I, L, O, U). */
export const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

const ULID_RE = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

/**
 * mulberry32: a small, fast 32-bit PRNG. Same seed, same sequence.
 * @param {number} seed
 * @returns {() => number} next unsigned 32-bit integer
 */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };
}

/**
 * Returns a deterministic function with the contract of
 * crypto.getRandomValues(typedArray): it fills the integer typed array in place
 * and returns it.
 * @param {number} seed
 * @returns {(typedArray: ArrayBufferView) => ArrayBufferView}
 */
export function seededUlidRandom(seed) {
  if (!Number.isInteger(seed)) throw new TypeError('seededUlidRandom needs an integer seed.');
  const next = mulberry32(seed);
  let pool = 0;
  let poolBytes = 0;
  function nextByte() {
    if (poolBytes === 0) {
      pool = next();
      poolBytes = 4;
    }
    const byte = pool & 0xff;
    pool >>>= 8;
    poolBytes -= 1;
    return byte;
  }
  return function getRandomValues(typedArray) {
    if (!ArrayBuffer.isView(typedArray) || typedArray instanceof DataView) {
      throw new TypeError('getRandomValues needs an integer typed array.');
    }
    const bytes = new Uint8Array(typedArray.buffer, typedArray.byteOffset, typedArray.byteLength);
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = nextByte();
    return typedArray;
  };
}

/**
 * True when s is a 26-character Crockford base32 ULID whose time part fits 48 bits.
 * @param {unknown} s
 */
export function isUlid(s) {
  return typeof s === 'string' && ULID_RE.test(s);
}

/**
 * Decodes the 48-bit millisecond time part of a ULID. Accepts a bare ULID or a
 * prefixed ID (`<PREFIX>-<ULID>`).
 * @param {string} ulid
 * @returns {number} epoch milliseconds
 */
export function ulidTimeOf(ulid) {
  const bare = typeof ulid === 'string' ? ulid.slice(ulid.lastIndexOf('-') + 1) : ulid;
  if (!isUlid(bare)) throw new TypeError(`Not a ULID: ${String(ulid)}`);
  let ms = 0;
  for (let i = 0; i < 10; i += 1) ms = ms * 32 + CROCKFORD.indexOf(bare[i]);
  return ms;
}

/**
 * Encodes a non-negative integer as `length` Crockford base32 characters.
 * @param {number} value
 * @param {number} length
 */
export function encodeBase32(value, length) {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError('encodeBase32 needs a safe non-negative integer.');
  let out = '';
  let v = value;
  for (let i = 0; i < length; i += 1) {
    out = CROCKFORD[v % 32] + out;
    v = Math.floor(v / 32);
  }
  if (v !== 0) throw new RangeError(`${value} does not fit ${length} base32 characters.`);
  return out;
}

/**
 * A valid, deterministic ULID for fixtures: the time part encodes `ms`
 * (default START_ISO) and the random part encodes `n`.
 * @param {number} n
 * @param {number} [ms]
 */
export function testUlid(n, ms = START_MS) {
  return encodeBase32(ms, 10) + encodeBase32(n, 16);
}
