// ID allocation (data-platform design: ID formats, ID Allocation; Module Map
// `server/repo/ids.js`).
//
// allocateId advances the evaluation sequence in the document it is given, so
// inside a transaction it is given the transaction's draft: a transaction that
// does not commit discards the draft and with it the sequence advance, and a
// number is consumed only by a committed evaluation. Every other kind is a
// registered prefix and gets `<PREFIX>-<ULID>` from the monotonic generator,
// with the milliseconds taken from the transaction clock.
// @spec DATA-ID-001, DATA-ID-003, DATA-ID-012, DATA-ID-013

/** A prefix is upper-case letters only, as src/domain/ids.js isPrefixedId requires (DATA-ID-012). */
const PREFIX_RE = /^[A-Z]+$/;

/** The sequence a new store starts from (DATA-ID-002). */
export const FIRST_EVALUATION_LAST_NUMBER = 1000;

/**
 * Allocates one ID.
 * @param {{ sequences?: { evaluation?: { lastNumber: number } } }} document the draft whose sequence advances
 * @param {string} kind "evaluation" or a registered prefix
 * @param {number} nowMs the transaction clock in epoch milliseconds
 * @param {{ next: (nowMs: number) => string }} ulid the monotonic generator
 * @returns {string}
 */
// @spec DATA-ID-001, DATA-ID-003, DATA-ID-012, DATA-ID-013
export function allocateId(document, kind, nowMs, ulid) {
  if (kind === 'evaluation') {
    if (!document || typeof document !== 'object') throw new TypeError('allocateId needs the document whose sequence advances.');
    document.sequences ??= {};
    document.sequences.evaluation ??= { lastNumber: FIRST_EVALUATION_LAST_NUMBER };
    const last = document.sequences.evaluation.lastNumber;
    if (!Number.isSafeInteger(last) || last < 0) {
      throw new TypeError('The evaluation sequence is not a non-negative integer.');
    }
    const next = last + 1;
    document.sequences.evaluation.lastNumber = next;
    return `EV-${next}`;
  }
  if (typeof kind !== 'string' || !PREFIX_RE.test(kind)) {
    throw new TypeError(`allocateId does not know the ID kind ${JSON.stringify(kind)}; use "evaluation" or a registered prefix.`);
  }
  if (!ulid || typeof ulid.next !== 'function') throw new TypeError('allocateId needs a ULID generator.');
  return `${kind}-${ulid.next(nowMs)}`;
}
