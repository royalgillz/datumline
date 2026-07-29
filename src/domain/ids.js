// DATA's ID helpers in the shared domain module: the registered ID prefixes
// and the format validators for the three ID shapes of the data-platform
// design (Shared conventions, ID formats):
//   - `EV-<n>` for evaluations, `n` a decimal integer with no leading zeros;
//   - the program code for programs, 2 to 16 upper-case letters and digits;
//   - `<PREFIX>-<ULID>` for every other record and embedded element.
// The fixed settings ID `settings` needs no helper.
//
// Pure module: no clock, no randomness, no I/O, no third-party imports.
// @spec DATA-DOMAIN-014, DATA-ID-001, DATA-ID-008, DATA-ID-012, DATA-ID-014, DATA-ID-015, DATA-ID-018

/**
 * Registered prefixes, in the order of the design's "Registered prefixes"
 * table: a frozen object keyed by prefix, each value `{ owner, record }`.
 * The production assembly accepts only prefixes listed here.
 */
export const ID_PREFIXES = deepFreeze({
  USR: { owner: 'IAM', record: 'User' },
  IDN: { owner: 'IAM', record: 'Linked external identity (credentials file)' },
  TKN: { owner: 'IAM', record: 'Setup, reset or link token (credentials file)' },
  CN: { owner: 'MDATA', record: 'Care Navigator' },
  RUB: { owner: 'MDATA', record: 'Rubric' },
  FLG: { owner: 'MDATA', record: 'Flag' },
  ENT: { owner: 'MDATA', record: 'Encounter type list entry' },
  SNP: { owner: 'MDATA', record: 'Snippet (reusable comment text)' },
  VER: { owner: 'EVAL', record: 'Evaluation content version' },
  HIS: {
    owner: 'EVAL',
    record: 'Evaluation history entry (rework, coaching, review decision, reopening, correction)',
  },
  ATT: { owner: 'SLA', record: 'SLA attempt' },
  OWN: { owner: 'SLA', record: 'SLA attempt ownership entry' },
  SOE: { owner: 'SLA', record: 'SLA missing-owner episode record' },
  SLC: { owner: 'SLA', record: 'Program SLA configuration' },
  CAL: { owner: 'SLA', record: 'Program business calendar' },
  BRC: { owner: 'SLA', record: 'Breach category' },
  SCR: { owner: 'SLA', record: 'SLA configuration request' },
  BCS: { owner: 'SLA', record: 'Breach category change set' },
  SCH: { owner: 'SLA', record: 'SLA configuration history entry' },
  RC: { owner: 'RECUR', record: 'Recurrence case' },
  RCP: { owner: 'RECUR', record: 'Recurrence policy' },
  RCR: { owner: 'RECUR', record: 'Recurrence policy revision' },
  RCE: { owner: 'RECUR', record: 'Recurrence case entry' },
  NOTIF: { owner: 'NOTIF', record: 'Notification' },
  NLG: { owner: 'NOTIF', record: 'Notification ledger entry' },
  OBX: { owner: 'NOTIF', record: 'Outbox entry' },
  RPD: { owner: 'RPT', record: 'Report definition' },
  RPV: { owner: 'RPT', record: 'Report definition published version' },
  AUD: { owner: 'DATA', record: 'Audit event' },
  IDK: { owner: 'DATA', record: 'Idempotency record' },
});

/** The shape of a prefix: upper-case ASCII letters only. */
const PREFIX_RE = /^[A-Z]+$/;

/**
 * A 26-character Crockford base32 ULID (no I, L, O or U). The first character
 * is at most 7 because a ULID is 128 bits.
 */
const ULID_RE = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

/** `EV-<n>`: a decimal integer of ASCII digits with no leading zeros. */
const EVALUATION_ID_RE = /^EV-([1-9][0-9]*)$/;

/** A program code: 2 to 16 upper-case ASCII letters and digits. */
const PROGRAM_CODE_RE = /^[A-Z0-9]{2,16}$/;

/**
 * True when `prefix` is listed in ID_PREFIXES.
 * @param {unknown} prefix
 * @returns {boolean}
 */
export function isRegisteredPrefix(prefix) {
  return typeof prefix === 'string' && Object.hasOwn(ID_PREFIXES, prefix);
}

/**
 * True when `id` is `<prefix>-<ULID>` for exactly the prefix given. The
 * prefix argument must have the prefix shape (upper-case letters); it need not
 * be listed in ID_PREFIXES, so a prefix a component registers through the
 * platform is checked the same way. Never throws.
 * @param {unknown} id
 * @param {unknown} prefix
 * @returns {boolean}
 */
export function isPrefixedId(id, prefix) {
  if (typeof id !== 'string' || typeof prefix !== 'string' || !PREFIX_RE.test(prefix)) return false;
  if (id.length !== prefix.length + 1 + 26) return false;
  if (!id.startsWith(prefix) || id[prefix.length] !== '-') return false;
  return ULID_RE.test(id.slice(prefix.length + 1));
}

/**
 * True when `id` is an evaluation ID `EV-<n>`. Never throws.
 * @param {unknown} id
 * @returns {boolean}
 */
export function isEvaluationId(id) {
  return typeof id === 'string' && EVALUATION_ID_RE.test(id);
}

/**
 * The evaluation number of an `EV-<n>` ID as an integer, or null for any value
 * that is not an evaluation ID (or whose number exceeds the safe integer
 * range). Never throws.
 * @param {unknown} id
 * @returns {number | null}
 */
export function parseEvaluationNumber(id) {
  if (typeof id !== 'string') return null;
  const match = EVALUATION_ID_RE.exec(id);
  if (!match) return null;
  const n = Number(match[1]);
  return Number.isSafeInteger(n) ? n : null;
}

/**
 * True when `code` is a program code: 2 to 16 upper-case letters and digits.
 * Never throws.
 * @param {unknown} code
 * @returns {boolean}
 */
export function isProgramCode(code) {
  return typeof code === 'string' && PROGRAM_CODE_RE.test(code);
}

function deepFreeze(value) {
  for (const child of Object.values(value)) {
    if (child && typeof child === 'object') deepFreeze(child);
  }
  return Object.freeze(value);
}
