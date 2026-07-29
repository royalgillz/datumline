// The repository's errors (data-platform design: Module contracts > Errors).
// Each is an AppError subclass, so the error handler renders it into the
// error envelope; repository.js re-exports them for callers.
// @spec DATA-ERR-002, DATA-CONC-002, DATA-WRITE-005, DATA-WRITE-013

import { AppError } from '../http/errors.js';

/**
 * 409 STALE_VERSION: a baseVersion differs from the stored version.
 * `details` carries baseVersion and version (and `latest` only when the
 * caller passes a record already projected for the requester).
 */
export class StaleVersion extends AppError {
  /**
   * @param {{ collection?: string, id?: string, baseVersion?: number, version?: number, latest?: object, message?: string }} [init]
   */
  constructor({ collection = null, id = null, baseVersion = null, version = null, latest, message } = {}) {
    const details = { baseVersion, version };
    if (latest !== undefined) details.latest = latest;
    super({
      code: 'STALE_VERSION',
      status: 409,
      message: message ?? `${id ?? 'This record'} was changed by someone else. Reload to see the latest version.`,
      details,
    });
    this.name = 'StaleVersion';
    this.collection = collection;
    this.id = id;
  }
}

/**
 * 500 INTEGRITY_VIOLATION: committing would break a store or record
 * invariant. `details` is `{ invariant, collection, id }`.
 */
export class IntegrityViolation extends AppError {
  /**
   * @param {{ invariant: string, collection?: string | null, id?: string | null, message?: string }} init
   */
  constructor({ invariant, collection = null, id = null, message } = {}) {
    super({
      code: 'INTEGRITY_VIOLATION',
      status: 500,
      message: message ?? 'The change could not be saved because it would break a data rule. Nothing was written.',
      details: { invariant: invariant ?? 'unknown', collection, id },
    });
    this.name = 'IntegrityViolation';
  }
}

/** 503 STORE_BUSY: the request waited longer than the limit for the writer and never ran. */
export class StoreBusy extends AppError {
  constructor() {
    super({ code: 'STORE_BUSY', status: 503, message: 'The server is busy. Try again in a moment.', details: {} });
    this.name = 'StoreBusy';
  }
}

/** 503 STORE_WRITE_FAILED: the file write failed and nothing was committed. */
export class StoreWriteFailed extends AppError {
  /**
   * @param {{ cause?: unknown }} [init]
   */
  constructor({ cause } = {}) {
    super({
      code: 'STORE_WRITE_FAILED',
      status: 503,
      message: 'The change could not be written to the data store, so nothing was saved. Try again.',
      details: {},
    });
    this.name = 'StoreWriteFailed';
    if (cause !== undefined) Object.defineProperty(this, 'cause', { value: cause, enumerable: false, configurable: true });
  }
}
