// Monotonic ULID generator (data-platform design: ID Allocation, Test seams >
// Randomness; Module Map `server/repo/ulid.js`).
//
// A ULID is 48 bits of milliseconds followed by 80 random bits, written as 26
// Crockford base32 characters. Within one millisecond (or when the given time
// is not after the last one) the generator keeps the last time and increments
// the random part by one, so IDs from one generator are strictly increasing.
// The random bits come from the source passed at creation, defaulting to
// crypto.getRandomValues.
// @spec DATA-ID-013, DATA-SEAM-006, DATA-ID-019

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const TIME_MAX = 2 ** 48 - 1;
const RANDOM_BYTES = 10;
const RANDOM_LIMIT = 1n << 80n;

function defaultRandom(typedArray) {
  return globalThis.crypto.getRandomValues(typedArray);
}

function encodeTime(ms) {
  let out = '';
  let value = ms;
  for (let i = 0; i < 10; i += 1) {
    out = CROCKFORD[value % 32] + out;
    value = Math.floor(value / 32);
  }
  return out;
}

function encodeRandom(value) {
  let out = '';
  let rest = value;
  for (let i = 0; i < 16; i += 1) {
    out = CROCKFORD[Number(rest & 31n)] + out;
    rest >>= 5n;
  }
  return out;
}

/**
 * Creates a ULID generator.
 * @param {{ random?: (typedArray: Uint8Array) => unknown }} [options]
 *   random: a crypto.getRandomValues-compatible function that fills the array in place
 * @returns {{ next: (nowMs: number) => string }}
 */
// @spec DATA-ID-013, DATA-SEAM-006
export function createUlid({ random } = {}) {
  const fill = typeof random === 'function' ? random : defaultRandom;
  let lastMs = -1;
  let lastRandom = 0n;

  function freshRandom() {
    const bytes = new Uint8Array(RANDOM_BYTES);
    fill(bytes);
    let value = 0n;
    for (const byte of bytes) value = (value << 8n) | BigInt(byte);
    return value;
  }

  /**
   * Returns the next bare 26-character ULID for the given time.
   * @param {number} nowMs epoch milliseconds (the transaction clock)
   */
  function next(nowMs) {
    const ms = Math.floor(Number(nowMs));
    if (!Number.isFinite(ms) || ms < 0 || ms > TIME_MAX) {
      throw new RangeError('A ULID needs a time between 0 and 2^48 - 1 milliseconds.');
    }
    if (ms > lastMs) {
      lastMs = ms;
      lastRandom = freshRandom();
    } else {
      lastRandom += 1n;
      if (lastRandom >= RANDOM_LIMIT) {
        throw new RangeError('The ULID random part overflowed within one millisecond.');
      }
    }
    return encodeTime(lastMs) + encodeRandom(lastRandom);
  }

  /**
   * Takes `ulid` (a bare 26-character ULID) as the last value when it sorts after the last one, so every
   * later ID sorts after it (DATA-ID-019). Anything else is ignored.
   */
  function continueAfter(ulid) {
    if (typeof ulid !== 'string' || !ULID_RE.test(ulid)) return;
    if (lastMs >= 0 && encodeTime(lastMs) + encodeRandom(lastRandom) >= ulid) return;
    lastMs = decode(ulid.slice(0, 10));
    lastRandom = BigInt(0);
    for (const ch of ulid.slice(10)) lastRandom = lastRandom * 32n + BigInt(CROCKFORD.indexOf(ch));
  }

  return { next, continueAfter };
}

const ULID_RE = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const PREFIXED_ULID_RE = /^[A-Z]+-([0-7][0-9A-HJKMNP-TV-Z]{25})$/;

function decode(text) {
  let value = 0;
  for (const ch of text) value = value * 32 + CROCKFORD.indexOf(ch);
  return value;
}

/**
 * The highest ULID among the `<PREFIX>-<ULID>` strings anywhere in a store document (record IDs and the
 * references to them), or null when it holds none. Bare ULIDs, such as the store epoch, are not record IDs
 * and are left out.
 * @param {unknown} document
 * @returns {string | null}
 */
// @spec DATA-ID-019
export function highestStoredUlid(document) {
  let highest = null;
  const stack = [document];
  while (stack.length > 0) {
    const value = stack.pop();
    if (typeof value === 'string') {
      const match = PREFIXED_ULID_RE.exec(value);
      if (match && (highest === null || match[1] > highest)) highest = match[1];
    } else if (value && typeof value === 'object') {
      for (const child of Object.values(value)) stack.push(child);
    }
  }
  return highest;
}
