// IAM's runtime health conditions (identity-access design: Credentials
// Store > Health conditions, Startup validation row "No usable
// Administrator"; Code modules `server/iam/health.js`; data-platform design:
// System Health `health.registerCondition`, Component registration
// `platform.healthCondition`).
//
// Each condition's read() is synchronous and returns
// `{ degraded, message, details }` with PHI-free counts and flags only:
//   - `iam.sessions`: the session store's own condition (degraded while the
//     most recent sessions-file write failed; a reset at startup alone does
//     not degrade), details `{ resetAtStartup, droppedRecords, failedWrites }`;
//   - `iam.signInAudit`: degraded while the most recent `user.sign_in_failed`
//     audit write failed, details `{ failedWrites }`;
//   - `iam.administrators`: degraded while no usable Administrator exists,
//     details `{ noUsableAdministrator }`.
// @spec IAM-BOOT-005, IAM-BOOT-007, IAM-STORE-012, IAM-STORE-014

import { hasUsableAdministrator } from './validation.js';

/** The names IAM registers its conditions under. */
export const IAM_CONDITIONS = Object.freeze({
  sessions: 'iam.sessions',
  signInAudit: 'iam.signInAudit',
  administrators: 'iam.administrators',
});

/**
 * The `iam.sessions` reader over the session store's `condition()`. The
 * argument is the session store, or a function returning it (the store may
 * be built after the conditions are registered).
 * @param {{ condition?: () => object } | (() => object | null) | null} sessionStore
 */
// @spec IAM-BOOT-007, IAM-STORE-012, IAM-STORE-014
export function sessionsConditionReader(sessionStore) {
  return function readSessionsCondition() {
    const fallback = { resetAtStartup: false, droppedRecords: 0, failedWrites: 0 };
    let reported = null;
    try {
      const store = typeof sessionStore === 'function' && typeof sessionStore.condition !== 'function' ? sessionStore() : sessionStore;
      reported = typeof store?.condition === 'function' ? store.condition() : null;
    } catch {
      reported = null;
    }
    const details = { ...fallback, ...(reported?.details ?? {}) };
    const degraded = Boolean(reported?.degraded);
    const message =
      typeof reported?.message === 'string' && reported.message.length > 0
        ? reported.message
        : degraded
          ? 'The most recent sessions-file write failed; it is retried on the next flush.'
          : 'The sessions file is current.';
    return {
      degraded,
      message,
      details: {
        resetAtStartup: Boolean(details.resetAtStartup),
        droppedRecords: Number(details.droppedRecords) || 0,
        failedWrites: Number(details.failedWrites) || 0,
      },
    };
  };
}

/**
 * The `iam.signInAudit` condition: the sign-in route records each
 * `user.sign_in_failed` audit write's outcome.
 */
// @spec IAM-BOOT-007
export function createSignInAuditCondition() {
  let failedWrites = 0;
  let lastFailed = false;
  return Object.freeze({
    /** A `user.sign_in_failed` audit write failed (the sign-in is still refused). */
    recordFailure() {
      failedWrites += 1;
      lastFailed = true;
    },
    /** A `user.sign_in_failed` audit write succeeded. */
    recordSuccess() {
      lastFailed = false;
    },
    read() {
      return {
        degraded: lastFailed,
        message: lastFailed
          ? 'The most recent failed sign-in could not be written to the audit log.'
          : 'Failed sign-ins are being written to the audit log.',
        details: { failedWrites },
      };
    },
  });
}

/**
 * The `iam.administrators` condition, computed on each read from the
 * current users and credentials.
 * @param {{ listUsers: () => object[], currentCredentials: () => object | null, enabledProviders: () => string[] | string[] }} sources
 */
// @spec IAM-BOOT-005, IAM-BOOT-007
export function createAdministratorsCondition({ listUsers, currentCredentials, enabledProviders } = {}) {
  function noUsableAdministrator() {
    const users = typeof listUsers === 'function' ? listUsers() : [];
    const credentials = typeof currentCredentials === 'function' ? currentCredentials() : null;
    const providers = typeof enabledProviders === 'function' ? enabledProviders() : (enabledProviders ?? []);
    return !hasUsableAdministrator(users, credentials, { enabledProviders: providers });
  }
  return Object.freeze({
    noUsableAdministrator,
    read() {
      let missing;
      try {
        missing = noUsableAdministrator();
      } catch {
        missing = true;
      }
      return {
        degraded: missing,
        message: missing
          ? 'No usable Administrator exists. Stop the server and run `npm run iam:admin` to restore Administrator access.'
          : 'At least one usable Administrator exists.',
        details: { noUsableAdministrator: missing },
      };
    },
  });
}

/**
 * Registers the three conditions through `platform.healthCondition`.
 * @param {object} platform
 * @param {{ sessionStore?: object, signInAudit: ReturnType<typeof createSignInAuditCondition>, administrators: ReturnType<typeof createAdministratorsCondition> }} parts
 */
// @spec IAM-BOOT-007
export function registerIamHealthConditions(platform, { sessionStore = null, signInAudit, administrators } = {}) {
  platform.healthCondition(IAM_CONDITIONS.sessions, sessionsConditionReader(sessionStore));
  platform.healthCondition(IAM_CONDITIONS.signInAudit, () => signInAudit.read());
  platform.healthCondition(IAM_CONDITIONS.administrators, () => administrators.read());
}
