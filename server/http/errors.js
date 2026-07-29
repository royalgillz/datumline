// The error envelope, the shared error codes and the one ranking table that
// decides which failure wins when several apply (data-platform design,
// Shared conventions: Error envelope; Architecture: Check order; Module
// contracts: Errors).
//
// Every expected failure is thrown as an AppError. The error handler turns it
// into the envelope with toErrorBody(error, requestId); any other thrown value
// becomes 500 INTERNAL_ERROR with a display sentence and no internals.
//
// The ranking lives here and nowhere else: rankOf(code) grows along the check
// order, so the first failing check has the smallest rank. Component codes
// registered through platform.errorCodes (registerCodes) rank by their status
// and owner, as Check order step 13 describes.

const EM_DASH = String.fromCharCode(0x2014);
const UPPER_SNAKE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/;

/** Owners whose component codes rank in this order (Check order, step 13). */
const OWNER_ORDER = Object.freeze(['IAM', 'MDATA', 'SLA', 'EVAL', 'RECUR', 'NOTIF', 'RPT']);

/**
 * An expected failure. Exposes code, status, message, fields and details.
 * @spec DATA-ERR-001, DATA-ERR-002
 */
export class AppError extends Error {
  /**
   * @param {{ code: string, status: number, message?: string, fields?: object, details?: object }} init
   */
  constructor({ code, status, message, fields = {}, details = {} } = {}) {
    const text = typeof message === 'string' && message.trim() ? message : defaultMessageFor(code);
    super(text);
    this.name = 'AppError';
    this.code = code;
    this.status = status;
    this.message = text;
    this.fields = isPlainObject(fields) ? { ...fields } : {};
    this.details = isPlainObject(details) ? { ...details } : {};
  }
}

/**
 * The shared error codes and their HTTP statuses (Error envelope table).
 * @spec DATA-ERR-002
 */
export const SHARED_CODES = Object.freeze(
  [
    ['MALFORMED_REQUEST', 400],
    ['UNAUTHENTICATED', 401],
    ['FORBIDDEN', 403],
    ['NOT_CURRENT_OWNER', 403],
    ['ORIGIN_REJECTED', 403],
    ['NOT_FOUND', 404],
    ['STALE_VERSION', 409],
    ['INVALID_TRANSITION', 409],
    ['DUPLICATE_KEY', 409],
    ['IDEMPOTENCY_CONFLICT', 409],
    ['REQUEST_IN_PROGRESS', 409],
    ['PAYLOAD_TOO_LARGE', 413],
    ['UNSUPPORTED_MEDIA_TYPE', 415],
    ['VALIDATION_FAILED', 422],
    ['RATE_LIMITED', 429],
    ['INTEGRITY_VIOLATION', 500],
    ['INTERNAL_ERROR', 500],
    ['STORE_UNAVAILABLE', 503],
    ['STORE_BUSY', 503],
    ['STORE_WRITE_FAILED', 503],
  ].map(([code, status]) => Object.freeze({ code, status })),
);

const SHARED_STATUS = new Map(SHARED_CODES.map((entry) => [entry.code, entry.status]));

/** Display sentences for the shared codes, used when an error carries no message. */
const DEFAULT_MESSAGES = Object.freeze({
  MALFORMED_REQUEST: 'The request body could not be read as a JSON object.',
  UNAUTHENTICATED: 'Sign in to continue.',
  FORBIDDEN: 'You do not have permission to do this.',
  NOT_CURRENT_OWNER: 'This step is assigned to someone else.',
  ORIGIN_REJECTED: 'This request came from a page the server does not accept changes from.',
  NOT_FOUND: 'This record was not found.',
  STALE_VERSION: 'This record was changed by someone else. Reload to see the latest version.',
  INVALID_TRANSITION: 'This record cannot make that change in its current state.',
  DUPLICATE_KEY: 'This value is already in use.',
  IDEMPOTENCY_CONFLICT: 'This request reused the key of a different request. Start the change again.',
  REQUEST_IN_PROGRESS: 'This change is still being saved. Try again in a moment.',
  PAYLOAD_TOO_LARGE: 'The request is larger than the 1 MB limit.',
  UNSUPPORTED_MEDIA_TYPE: 'The request must be sent as JSON.',
  VALIDATION_FAILED: 'Some values need attention.',
  RATE_LIMITED: 'Too many attempts. Wait a moment, then try again.',
  INTEGRITY_VIOLATION: 'The change was not saved because it would break the stored data. An Administrator can see the details in system health.',
  INTERNAL_ERROR: 'Something went wrong on the server. Try again, and tell an Administrator if it keeps happening.',
  STORE_UNAVAILABLE: 'The data store is not available.',
  STORE_BUSY: 'The server is busy. Try again in a moment.',
  STORE_WRITE_FAILED: 'The change could not be saved. Try again.',
});

// ---------------------------------------------------------------------------
// The ranking table (Check order). Ranks are spaced so the sub-orders and the
// component buckets fit between the numbered steps.

const STEP = 1_000_000;

/** Codes with a fixed place in the check order, shared or named by the design. */
const NAMED_RANKS = new Map([
  // Unavailable mode answers before any check runs.
  ['STORE_UNAVAILABLE', 0],
  ['PAYLOAD_TOO_LARGE', 1 * STEP], // 1
  ['UNSUPPORTED_MEDIA_TYPE', 2 * STEP], // 2
  ['MALFORMED_REQUEST', 3 * STEP], // 3
  ['ORIGIN_REJECTED', 4 * STEP], // 4
  ['UNAUTHENTICATED', 5 * STEP], // 5: session
  ['RATE_LIMITED', 5 * STEP + 100_000], // 5: IAM throttling on the session routes
  ['SESSION_USER_CHANGED', 5 * STEP + 200_000], // 5: expected user (IAM)
  ['IDEMPOTENCY_CONFLICT', 6 * STEP], // 6
  ['REQUEST_IN_PROGRESS', 6 * STEP + 100_000], // 6
  ['STORE_BUSY', 8 * STEP], // 8
  ['NOT_FOUND', 9 * STEP], // 9
  ['STALE_VERSION', 10 * STEP], // 10
  ['FORBIDDEN', 11 * STEP], // 11
  ['NOT_CURRENT_OWNER', 11 * STEP + 100_000], // 11, after FORBIDDEN
  ['INVALID_TRANSITION', 12 * STEP], // 12.1 and 12.2
  ['ATTEMPT_NOT_ACTIVE', 12 * STEP + 100_000], // 12.3
  ['CONFIG_CHANGED', 12 * STEP + 110_000],
  ['GOVERNANCE_ITEM_OPEN', 12 * STEP + 120_000],
  ['BASE_REVISION_CHANGED', 12 * STEP + 130_000],
  ['ROUTING_NOT_REQUIRED', 12 * STEP + 140_000],
  ['ROUTING_REQUIRED', 12 * STEP + 150_000],
  ['COMPLETION_EVIDENCE_REQUIRED', 12 * STEP + 160_000],
  ['REQUIRED_ACTION_NOT_HELD', 12 * STEP + 170_000],
  ['BULK_ITEM_NOT_ELIGIBLE', 13 * STEP], // 13.1
  ['BREACH_DOCUMENTATION_REQUIRED', 13 * STEP + 100_000], // 13.2
  ['DEFAULT_OWNER_INELIGIBLE', 13 * STEP + 200_000], // 13.3
  ['VALIDATION_FAILED', 13 * STEP + 400_000], // 13.4 (also returned at steps 5, 6 and 7)
  ['DUPLICATE_KEY', 13 * STEP + 500_000], // 13.5
  ['INTEGRITY_VIOLATION', 14 * STEP], // 14
  ['STORE_WRITE_FAILED', 15 * STEP], // 15
  ['INTERNAL_ERROR', 16 * STEP],
]);

/**
 * Buckets for component codes the sub-orders do not name, by HTTP status.
 * 409 ranks after the named state conflicts of step 12; 422 immediately
 * before VALIDATION_FAILED. Other statuses sit beside the shared code of the
 * same status.
 */
function bucketFor(status) {
  if (status === 409) return 12 * STEP + 500_000;
  if (status === 422) return 13 * STEP + 300_000;
  if (status === 413) return 1 * STEP + 500_000;
  if (status === 415) return 2 * STEP + 500_000;
  if (status === 400) return 3 * STEP + 500_000;
  if (status === 401 || status === 429) return 5 * STEP + 500_000;
  if (status === 404) return 9 * STEP + 500_000;
  if (status === 403) return 11 * STEP + 500_000;
  if (status >= 500) return 14 * STEP + 500_000;
  return 12 * STEP + 900_000;
}

/** Codes registered by components: code -> { owner, status, position }. */
const registered = new Map();
/** Owners outside OWNER_ORDER, in first-registration order. */
const extraOwners = [];
/** Number of codes each owner has registered, for the in-owner order. */
const ownerCounts = new Map();

function ownerIndex(owner) {
  const i = OWNER_ORDER.indexOf(owner);
  if (i !== -1) return i;
  const j = extraOwners.indexOf(owner);
  return OWNER_ORDER.length + (j === -1 ? extraOwners.length : j);
}

function isHttpErrorStatus(status) {
  return Number.isInteger(status) && status >= 400 && status <= 599;
}

function normalizeOwner(owner) {
  return String(owner ?? '').trim().toUpperCase();
}

/**
 * Registers component error codes (behind platform.errorCodes). Codes rank by
 * status and owner, several codes of one owner in the order listed. A code
 * registered again by the same owner with the same status is accepted
 * unchanged, so a registry can be assembled more than once in one process.
 * @param {string} owner the registering component, such as IAM or MDATA
 * @param {{ code: string, status: number }[]} codes
 * @spec DATA-ERR-028, DATA-CHECK-016
 */
export function registerCodes(owner, codes) {
  const ownerKey = normalizeOwner(owner);
  if (!ownerKey) throw new Error('Error codes need an owner.');
  if (!Array.isArray(codes)) throw new Error(`Error codes from ${ownerKey} must be a list of { code, status }.`);
  // Validate the whole list before recording any of it.
  const accepted = [];
  for (const entry of codes) {
    const code = entry?.code;
    const status = entry?.status;
    const label = JSON.stringify(code ?? null);
    if (typeof code !== 'string' || !UPPER_SNAKE.test(code)) {
      throw new Error(`Error code ${label} from ${ownerKey} is not UPPER_SNAKE_CASE.`);
    }
    if (!isHttpErrorStatus(status)) {
      throw new Error(`Error code ${code} from ${ownerKey} needs an HTTP error status (400 to 599), not ${JSON.stringify(status ?? null)}.`);
    }
    if (SHARED_STATUS.has(code)) {
      throw new Error(`Error code ${code} from ${ownerKey} redefines a shared error code.`);
    }
    const existing = registered.get(code);
    if (existing) {
      if (existing.owner !== ownerKey || existing.status !== status) {
        throw new Error(`Error code ${code} from ${ownerKey} is already registered by ${existing.owner} with status ${existing.status}.`);
      }
      continue;
    }
    if (accepted.some((a) => a.code === code)) throw new Error(`Error code ${code} from ${ownerKey} is listed twice.`);
    accepted.push({ code, status });
  }
  if (!OWNER_ORDER.includes(ownerKey) && !extraOwners.includes(ownerKey)) extraOwners.push(ownerKey);
  for (const { code, status } of accepted) {
    const position = ownerCounts.get(ownerKey) ?? 0;
    ownerCounts.set(ownerKey, position + 1);
    registered.set(code, Object.freeze({ owner: ownerKey, status, position }));
  }
}

/** The HTTP status of a shared or registered code, or null. */
export function statusOf(code) {
  if (SHARED_STATUS.has(code)) return SHARED_STATUS.get(code);
  return registered.get(code)?.status ?? null;
}

function rankWithStatus(code, status) {
  if (NAMED_RANKS.has(code)) return NAMED_RANKS.get(code);
  const entry = registered.get(code);
  if (entry) return bucketFor(entry.status) + ownerIndex(entry.owner) * 1000 + Math.min(entry.position, 999);
  // An unregistered code ranks by the status it carries, after every owner.
  if (isHttpErrorStatus(status)) return bucketFor(status) + 99_000;
  return 17 * STEP;
}

/**
 * The rank of a code along the check order: the first failing check has the
 * smallest rank.
 * @param {string} code
 * @returns {number}
 * @spec DATA-CHECK-001, DATA-CHECK-011, DATA-CHECK-012, DATA-CHECK-016
 */
export function rankOf(code) {
  return rankWithStatus(code, null);
}

/**
 * The rank of one failure. Both tiers of step 12's first part are
 * INVALID_TRANSITION: a soft-deleted record (12.1, `details.deleted: true`)
 * ranks before a status that does not allow the action (12.2).
 * @spec DATA-CHECK-011
 */
function failureRank(error) {
  const rank = rankWithStatus(error?.code, error?.status);
  if (error?.code === 'INVALID_TRANSITION' && error.details?.deleted !== true) return rank + 1;
  return rank;
}

/**
 * The 409 INVALID_TRANSITION for a record whose status or soft-deleted state
 * does not allow the action, with `details.status`, `details.version`,
 * `details.allowedFrom` (the statuses the action is allowed from) and the
 * boolean `details.deleted`.
 * @param {{ status?: string, version?: number, deleted?: object | null }} record
 * @param {string[]} [allowedFrom]
 * @param {{ message?: string }} [options]
 * @returns {AppError}
 * @spec DATA-ERR-015, DATA-STORE-014, DATA-CHECK-011
 */
export function invalidTransition(record, allowedFrom = [], { message } = {}) {
  const deleted = Boolean(record?.deleted);
  return new AppError({
    code: 'INVALID_TRANSITION',
    status: 409,
    message:
      message ??
      (deleted ? 'This record is deleted. Restore it before making other changes.' : 'This record cannot make that change in its current status.'),
    details: {
      status: typeof record?.status === 'string' ? record.status : null,
      version: Number.isInteger(record?.version) ? record.version : null,
      allowedFrom: Array.isArray(allowedFrom) ? [...allowedFrom] : [],
      deleted,
    },
  });
}

/**
 * Combines several failures into the one response: the code, status and
 * message of the smallest-ranked failure, fields and details merged from
 * every failure, the winner's own entries kept where keys repeat.
 * @param {AppError[]} failures
 * @returns {AppError}
 * @spec DATA-CHECK-001, DATA-CHECK-009, DATA-CHECK-011, DATA-CHECK-012, DATA-CHECK-016, DATA-ERR-016, DATA-ERR-032
 */
export function pickWinningError(failures) {
  const list = (Array.isArray(failures) ? failures : [failures]).filter(Boolean);
  if (list.length === 0) throw new TypeError('pickWinningError needs at least one failure.');
  const ranked = list
    .map((error, index) => ({ error, index, rank: failureRank(error) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index);
  const winner = ranked[0].error;
  const fields = {};
  const details = {};
  // Lowest priority first, so higher-ranked failures overwrite repeated keys.
  for (let i = ranked.length - 1; i >= 0; i -= 1) {
    const { error } = ranked[i];
    if (isPlainObject(error.fields)) Object.assign(fields, error.fields);
    if (isPlainObject(error.details)) Object.assign(details, error.details);
  }
  return new AppError({
    code: winner.code,
    status: winner.status ?? statusOf(winner.code),
    message: winner.message,
    fields,
    details,
  });
}

/** True for an AppError, including the repository's subclasses. */
export function isAppError(error) {
  if (error instanceof AppError) return true;
  // Duck typing for an AppError built by another copy of this module.
  return Boolean(
    error &&
      typeof error === 'object' &&
      error.name === 'AppError' &&
      typeof error.code === 'string' &&
      UPPER_SNAKE.test(error.code) &&
      isHttpErrorStatus(error.status),
  );
}

/**
 * Builds the error envelope: exactly { error: { code, message, fields,
 * details } }, with details.requestId added. Any value that is not an
 * AppError becomes INTERNAL_ERROR, carrying nothing from the original.
 * @param {unknown} error
 * @param {string} requestId
 * @spec DATA-ERR-001, DATA-ERR-004, DATA-ERR-005, DATA-ERR-008, DATA-ERR-024, DATA-API-030
 */
export function toErrorBody(error, requestId) {
  if (!isAppError(error)) {
    return {
      error: { code: 'INTERNAL_ERROR', message: DEFAULT_MESSAGES.INTERNAL_ERROR, fields: {}, details: { requestId } },
    };
  }
  return {
    error: {
      code: error.code,
      message: displayMessage(error.message, error.code),
      fields: stringFields(error.fields),
      details: { ...(isPlainObject(error.details) ? stripRequestId(error.details) : {}), requestId },
    },
  };
}

/** The HTTP status an error answers with. */
export function statusFor(error) {
  if (!isAppError(error)) return 500;
  return error.status;
}

/**
 * The extra response headers an error needs: Retry-After on
 * REQUEST_IN_PROGRESS (1 s), STORE_BUSY (2 s) and RATE_LIMITED.
 * @spec DATA-ERR-018, DATA-ERR-022, DATA-ERR-026
 */
export function errorHeadersFor(error) {
  if (!isAppError(error)) return {};
  if (error.code === 'REQUEST_IN_PROGRESS') return { 'Retry-After': '1' };
  if (error.code === 'STORE_BUSY') return { 'Retry-After': '2' };
  if (error.code === 'RATE_LIMITED') {
    const seconds = Number(error.details?.retryAfterSec);
    if (Number.isFinite(seconds) && seconds >= 0) return { 'Retry-After': String(Math.ceil(seconds)) };
  }
  return {};
}

/**
 * Sends an error as the envelope with its status and headers. An error that
 * is not an AppError is logged with the request ID as INTERNAL_ERROR.
 * @param {import('express').Response} res
 * @param {unknown} error
 * @param {{ requestId: string, logger?: { error: Function } }} options
 * @spec DATA-ERR-024, DATA-ERR-008
 */
export function sendError(res, error, { requestId, logger } = {}) {
  if (!isAppError(error) && logger?.error) {
    logger.error(`Unexpected failure while handling request ${requestId}.`, {
      requestId,
      details: { name: error?.name ?? null, message: String(error?.message ?? error), stack: error?.stack ?? null },
    });
  }
  if (res.headersSent) {
    res.end();
    return;
  }
  for (const [name, value] of Object.entries(errorHeadersFor(error))) res.setHeader(name, value);
  res.status(statusFor(error)).json(toErrorBody(error, requestId));
}

/**
 * Express error-handling middleware built on sendError. The request ID is
 * read from req.requestId (set by requestContext).
 * @param {{ logger?: { error: Function } }} [options]
 */
export function errorHandler({ logger } = {}) {
  // Express recognizes error handlers by their four parameters.
  // eslint-disable-next-line no-unused-vars
  return function groundlineErrorHandler(error, req, res, next) {
    sendError(res, error, { requestId: req.requestId ?? res.getHeader('X-Request-Id') ?? null, logger });
  };
}

// ---------------------------------------------------------------------------
// Private helpers

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function defaultMessageFor(code) {
  return DEFAULT_MESSAGES[code] ?? 'The request could not be completed.';
}

/**
 * Text that looks like a file path or a stack frame: a Windows drive or UNC
 * path, a file URL, an absolute POSIX path under a system root, any path that
 * ends in a source, data or lock file name, or an `at fn (file:line:col)` frame.
 */
const INTERNALS_RE =
  /[A-Za-z]:[\\/]|\\\\[^\\\s]+\\|\bfile:\/\/|(?:^|[\s"'`(=])\/(?:home|Users|usr|var|tmp|etc|opt|mnt|srv|root|private|proc|Volumes)\/|[\\/][\w.-]+\.(?:c?js|mjs|ts|json|lock|tmp)\b|\bnode_modules\b|\n\s+at\s|\bat\s+\S+\s+\(.*:\d+:\d+\)|\bat\s+(?:file:|node:)/;

/** True when a message carries a file path or a stack trace (DATA-API-030). */
export function hasInternals(text) {
  return typeof text === 'string' && INTERNALS_RE.test(text);
}

/**
 * A display sentence: no em dash, ends with sentence punctuation, and never a
 * file path or a stack trace. A message that carries either is replaced by the
 * code's default sentence.
 * @spec DATA-ERR-004, DATA-API-030
 */
function displayMessage(message, code) {
  let text = typeof message === 'string' ? message.trim() : '';
  if (!text || hasInternals(text)) text = defaultMessageFor(code);
  text = text.split(EM_DASH).join(', ');
  if (!/[.!?]$/.test(text)) text = `${text}.`;
  return text;
}

function stringFields(fields) {
  if (!isPlainObject(fields)) return {};
  const out = {};
  for (const [path, message] of Object.entries(fields)) {
    const text = typeof message === 'string' ? message.split(EM_DASH).join(', ') : String(message);
    out[path] = hasInternals(text) ? 'This value needs attention.' : text;
  }
  return out;
}

/**
 * A copy of details without a `stack` entry and without any top-level text
 * that carries a file path or stack trace. Record content nested in details
 * (such as `latest`) is user data and is left as it is.
 */
function withoutInternals(details) {
  const out = {};
  for (const [key, value] of Object.entries(details)) {
    if (key === 'stack') continue;
    if (typeof value === 'string' && hasInternals(value)) continue;
    out[key] = value;
  }
  return out;
}

function stripRequestId(details) {
  const { requestId: _ignored, ...rest } = details;
  return withoutInternals(rest);
}
