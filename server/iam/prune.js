// The `iam.prune` job body (identity-access design: Sessions > Session
// store, Credentials Store, Interfaces > Provided `iam.prune` job; Code
// modules `server/iam/prune.js`; data-platform design: Background Job
// Runner).
//
// Hourly, through DATA's job runner, it removes expired session records
// (past their absolute deadline, or past their idle deadline while
// GL_IDLE_TIMEOUT_MINUTES is set) and token entries whose expiresAtIso is
// more than 30 days in the past. A token exactly 30 days past its expiry is
// kept. The run reads the time from the job context (`ctx.now`), so it
// follows the runner's clock; it writes credentials.json only when a token
// is removed, and changes nothing else in the file. The token removal runs
// inside one job transaction (`ctx.transact`) through IAM's credential
// writer, so a user whose `credentialState.pendingLink` named a removed
// token gets the new summary in the same commit (IAM-TXN-001, IAM-USER-012).
// @spec IAM-STORE-016, IAM-STORE-017, IAM-IFACE-007, IAM-TXN-001

/** The job name. */
export const PRUNE_JOB_NAME = 'iam.prune';

/** Hourly (IAM-IFACE-007). */
export const PRUNE_EVERY_MS = 60 * 60 * 1000;

/** Token entries are kept until 30 days past their expiry (IAM-STORE-017). */
export const TOKEN_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

function resolve(value) {
  return typeof value === 'function' ? value() : value;
}

/**
 * True when a token entry expired more than 30 days before `nowMs`.
 * @param {{ expiresAtIso: string }} token
 * @param {number} nowMs
 */
// @spec IAM-STORE-017
export function isPrunableToken(token, nowMs) {
  const expiresMs = Date.parse(token?.expiresAtIso);
  return Number.isFinite(expiresMs) && expiresMs < nowMs - TOKEN_RETENTION_MS;
}

/**
 * Removes the prunable token entries in one writer transaction through the
 * credential writer, which updates each affected user's `credentialState`
 * in the same commit.
 * @param {{ current: Function }} credentialStore the loaded store (read to decide whether anything is prunable)
 * @param {{ write: (tx: object, mutate: Function) => object }} credentialWriter
 * @param {(work: (tx: object) => Promise<unknown>) => Promise<unknown>} transact the job context's `ctx.transact`
 * @param {number} nowMs
 * @returns {Promise<number>} how many token entries were removed
 */
// @spec IAM-STORE-017, IAM-TXN-001, IAM-USER-012
export async function pruneTokens(credentialStore, credentialWriter, transact, nowMs) {
  const document = credentialStore?.current?.();
  if (!document || !document.tokens.some((t) => isPrunableToken(t, nowMs))) return 0;
  if (!credentialWriter || typeof transact !== 'function') {
    throw new TypeError('iam.prune removes tokens inside a job transaction through the credential writer.');
  }
  let removed = 0;
  await transact(async (tx) => {
    credentialWriter.write(tx, (draft) => {
      const kept = draft.tokens.filter((t) => !isPrunableToken(t, nowMs));
      removed = draft.tokens.length - kept.length;
      draft.tokens = kept;
      return draft;
    });
  });
  return removed;
}

/**
 * Removes expired session records through the session store's
 * `pruneExpired({ nowMs, idleTimeoutMs })`.
 * @param {object} sessionStore
 * @param {number} nowMs
 * @param {number | null} idleTimeoutMs
 * @returns {Promise<number>} how many session records were removed
 */
// @spec IAM-STORE-016
export async function pruneSessions(sessionStore, nowMs, idleTimeoutMs) {
  if (!sessionStore) return 0;
  if (typeof sessionStore.pruneExpired !== 'function') {
    throw new TypeError('The session store does not provide pruneExpired({ nowMs, idleTimeoutMs }), which iam.prune needs.');
  }
  const removed = await sessionStore.pruneExpired({ nowMs, idleTimeoutMs });
  return Number.isInteger(removed) ? removed : 0;
}

/**
 * The `iam.prune` registration for `platform.job`. Each source may be given
 * as a value or as a function returning it (the stores are loaded after
 * registration).
 * @param {{ sessionStore: object | (() => object), credentialStore: object | (() => object), credentialWriter: object | (() => object), idleTimeoutMinutes?: number | null | (() => number | null) }} sources
 * @returns {{ name: string, owner: 'IAM', everyMs: number, triggers: [], run: (ctx: { now: string, transact: Function }) => Promise<void> }}
 */
// @spec IAM-STORE-016, IAM-STORE-017, IAM-IFACE-007, DATA-JOB-025
export function createPruneJob({ sessionStore, credentialStore, credentialWriter = null, idleTimeoutMinutes = null } = {}) {
  async function run(ctx) {
    const nowMs = Date.parse(ctx?.now);
    if (!Number.isFinite(nowMs)) throw new TypeError('iam.prune needs the run time as ctx.now.');
    const minutes = resolve(idleTimeoutMinutes);
    const idleTimeoutMs = Number.isFinite(minutes) && minutes > 0 ? minutes * 60 * 1000 : null;
    const sessions = await pruneSessions(resolve(sessionStore), nowMs, idleTimeoutMs);
    const tokens = await pruneTokens(resolve(credentialStore), resolve(credentialWriter), ctx?.transact, nowMs);
    if ((sessions > 0 || tokens > 0) && typeof ctx?.log === 'function') {
      try {
        ctx.log('iam.prune removed expired entries.', { sessions, tokens });
      } catch {
        // Logging never fails the run.
      }
    }
  }
  return { name: PRUNE_JOB_NAME, owner: 'IAM', everyMs: PRUNE_EVERY_MS, triggers: [], run };
}
