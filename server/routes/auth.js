// IAM's `/api/auth/*` routes (identity-access design: Sign-in > Local
// accounts, Sign-in screen behavior, Identity-provider abstraction; Request
// Pipeline and Session Checks > Public routes and the Origin check;
// Sessions > Client behavior; Inactivity Timeout; Code modules
// `server/routes/auth.js`).
//
// Two route builders for `platform.routes`, both given the IAM component's
// started parts (`deps`, below):
//   - publicAuthRoutes (registered public: mounted after the Origin check and
//     before the session middleware): GET /api/auth/config,
//     POST /api/auth/login, the OIDC start and callback routes (404 NOT_FOUND
//     while no redirect provider is enabled), and the token routes
//     POST /api/auth/password/inspect and POST /api/auth/password/setup;
//   - sessionAuthRoutes (after the session middleware): GET /api/auth/me,
//     POST /api/auth/logout, POST /api/auth/activity and
//     POST /api/auth/password/change.
//
// deps: {
//   ready            Promise that settles once IAM's files are loaded
//   config           loadIamConfig(env)
//   repo, clock, logger
//   providers        createProviders(...)
//   limiter          createSignInLimiter({ clock })
//   sessions         createSessionMiddleware(...): startSession, endSession, sessionOf, sessionInfo,
//                    reissueSession, revokeUserSessions
//   credentialWriter createCredentialWriter(...): view(tx), recordSignIn(...), tokenEntry,
//                    useToken, changePassword
//   idempotency      DATA's idempotency service (optional; one per repository otherwise)
//   signInAudit      createSignInAuditCondition()
//   buildActor       IAM's buildActor
// }
//
// Sign-in (POST /api/auth/login { email, password }, no Idempotency-Key):
// the email is trimmed and lower-cased; the rate limiter is checked before any
// lookup; the `local` adapter runs the one bcrypt comparison outside the
// writer; a refusal writes `user.sign_in_failed` (a failed audit write is
// counted in `iam.signInAudit` and never changes the refusal); an inactive
// account is reported only after the password verifies; `user.signed_in`
// commits after the status and sessionEpoch are re-checked inside the writer,
// and only then is the session created with a new session ID; the sign-in
// metadata and a cost-upgrade rehash are written after the commit, outside
// the transaction.
//
// Token routes (public, no Idempotency-Key): the per-IP invalid-token limit
// is checked first; a token that does not exist, is used, revoked, expired,
// belongs to an inactive user or no longer matches the user's state (or is a
// `link` token, whose flow waits for redirect providers) is 422
// INVALID_TOKEN and counts against the limit. Setup checks the password
// policy (every failing rule in fields.password), hashes outside the writer,
// re-checks the token inside it, uses it (hash, usedAtIso, sessionEpoch + 1)
// with `user.password_set`, and after the commit revokes every session of
// the user.
//
// Own-password change (session, Idempotency-Key): the per-user limit, the
// current password (a wrong one is counted, audited as
// `user.password_change_failed` and refused at fields.currentPassword), the
// policy (fields.newPassword), then one commit with the new hash, the epoch
// increment and `user.password_changed`, recorded for replay with secret-free
// data; after it the caller's session moves to the new epoch and every other
// session of the user is revoked.
// Test data only: this module holds no record and no PHI.
// @spec IAM-PIPE-002, IAM-LOGIN-001, IAM-LOGIN-002, IAM-LOGIN-017, IAM-SCREEN-008, IAM-IDP-004, IAM-SESS-001, IAM-PIPE-026, IAM-IDLE-005, IAM-RATE-009

import { capabilitiesFor } from '../../src/domain/capabilities.js';
import { AppError } from '../http/errors.js';
import { createIdempotency, fingerprint, requireIdempotencyKey } from '../http/idempotency.js';
import { checkPasswordPolicy, hashPassword, needsRehash, verifyPassword } from '../iam/passwords.js';
import { createPasswordChangeLimiter, createTokenLimiter } from '../iam/rate-limiter.js';

const SYSTEM_ACTOR = Object.freeze({ system: true, jobName: null });
const NO_EFFECTS = Object.freeze({ created: Object.freeze([]), changed: Object.freeze([]) });
const INVALID_TOKEN_MESSAGE = 'This link is no longer valid. Ask your Administrator for a new one. If you just set your password, sign in with it.';
const SIGN_IN_LIMIT_MESSAGE = 'Too many sign-in attempts. Wait a few minutes, then try again.';
const CHANGE_LIMIT_MESSAGE = 'Too many wrong current passwords. Wait a few minutes, then try again.';
const TOKEN_LIMIT_MESSAGE = 'Too many links that are no longer valid were tried from this computer. Wait a few minutes, then try again.';
const idempotencyByRepo = new WeakMap();

const INVALID_CREDENTIALS_MESSAGE = 'Email or password is incorrect.';
const ACCOUNT_INACTIVE_MESSAGE = 'This account is inactive. Contact your Administrator.';

/** Wraps an async handler so a rejection reaches the error handler. */
function handle(fn) {
  return (req, res, next) => {
    Promise.resolve()
      .then(() => fn(req, res, next))
      .catch(next);
  };
}

function notFound() {
  return new AppError({ code: 'NOT_FOUND', status: 404, message: 'There is nothing at this address.' });
}

function invalidCredentials() {
  return new AppError({ code: 'INVALID_CREDENTIALS', status: 401, message: INVALID_CREDENTIALS_MESSAGE });
}

function accountInactive() {
  return new AppError({ code: 'ACCOUNT_INACTIVE', status: 403, message: ACCOUNT_INACTIVE_MESSAGE });
}

/** 429 RATE_LIMITED with details.retryAfterSec; the error handler adds Retry-After from it. */
// @spec IAM-RATE-009, DATA-ERR-022
function rateLimited(retryAfterSec, message = SIGN_IN_LIMIT_MESSAGE) {
  return new AppError({ code: 'RATE_LIMITED', status: 429, message, details: { retryAfterSec } });
}

function invalidToken() {
  return new AppError({ code: 'INVALID_TOKEN', status: 422, message: INVALID_TOKEN_MESSAGE });
}

function validationFailed(fields) {
  return new AppError({ code: 'VALIDATION_FAILED', status: 422, message: 'Some values need attention.', fields });
}

/** An email address as it is looked up and counted: trimmed and lower-cased (IAM-LOGIN-001). */
export function normalizeSignInEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

/**
 * The SessionUser of a user record: `{ id, name, email, role, programCodes,
 * capabilities[] }`, built from the current record, capabilities from the
 * shared matrix.
 * @spec IAM-LOGIN-018, IAM-IDP-003
 */
export function sessionUserOf(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    programCodes: [...(user.programCodes ?? [])],
    capabilities: [...capabilitiesFor(user.role)],
  };
}

/** The login body: `{ email, password }`, both text. Anything else is 422 VALIDATION_FAILED. */
function readLoginBody(body) {
  const fields = {};
  const source = body !== null && typeof body === 'object' && !Array.isArray(body) ? body : {};
  if (typeof source.email !== 'string' || source.email.trim().length === 0) fields.email = 'Enter your work email.';
  if (typeof source.password !== 'string' || source.password.length === 0) fields.password = 'Enter your password.';
  for (const key of Object.keys(source)) {
    if (key !== 'email' && key !== 'password') fields[key] = 'This field is not accepted.';
  }
  if (Object.keys(fields).length > 0) {
    throw new AppError({ code: 'VALIDATION_FAILED', status: 422, message: 'Some values need attention.', fields });
  }
  return { email: normalizeSignInEmail(source.email), password: source.password };
}

/** The client address the per-IP counters use. */
function clientIp(req) {
  return String(req.ip ?? req.socket?.remoteAddress ?? 'unknown');
}

/** The user record with this normalized email, or null. */
function findUserByEmail(repo, email) {
  return repo.list('users', {}).find((user) => normalizeSignInEmail(user?.email) === email) ?? null;
}

/**
 * Writes `user.sign_in_failed`. The refusal never depends on this write: a
 * failure is counted in the `iam.signInAudit` condition and logged.
 * Its details hold only the reason key: never the submitted email or
 * password, a hash, a token, a subject or an MRN.
 * @spec IAM-LOGIN-011, IAM-LOGIN-012, IAM-AUDIT-001, IAM-AUDIT-002, IAM-AUDIT-003
 */
async function auditSignInFailed(deps, { userId, reason, requestId }) {
  try {
    await deps.repo.transact(
      async (tx) => {
        await tx.appendAudit({ action: 'user.sign_in_failed', entityType: 'user', entityId: userId ?? null, programCode: null, details: { reason } });
      },
      { source: 'system', actor: SYSTEM_ACTOR, requestId: requestId ?? null },
    );
    deps.signInAudit.recordSuccess();
  } catch (error) {
    deps.signInAudit.recordFailure();
    deps.logger?.warn?.('A refused sign-in could not be written to the audit log.', {
      requestId: requestId ?? null,
      details: { reason, message: String(error?.message ?? error) },
    });
  }
}

/**
 * Records `lastSignInAtIso` and, for a hash below bcrypt cost 12, a cost-12
 * hash of the same password, in one write of the credentials file after the
 * sign-in commit, outside the transaction. It is awaited, so the
 * Administrator's projection shows the sign-in at once and the file does not
 * change again later; a failure is logged, never reported.
 * @spec IAM-LOGIN-020, IAM-LOGIN-022, IAM-CRED-013, IAM-CONFIG-018
 */
async function recordSignInMetadata(deps, { userId, provider, atIso, password, passwordHash, requestId }) {
  let upgraded;
  if (typeof passwordHash === 'string' && needsRehash(passwordHash, deps.config.passwordCost)) {
    try {
      upgraded = await hashPassword(password, deps.config.passwordCost);
    } catch (error) {
      deps.logger?.warn?.('A password hash could not be upgraded to bcrypt cost 12; it is tried again at the next sign-in.', {
        requestId: requestId ?? null,
        details: { message: String(error?.message ?? error) },
      });
    }
  }
  try {
    await deps.credentialWriter.recordSignIn({
      userId,
      provider,
      atIso,
      ...(upgraded ? { passwordHash: upgraded, previousPasswordHash: passwordHash } : {}),
    });
  } catch (error) {
    deps.logger?.warn?.('The sign-in time could not be written to the credential file.', {
      requestId: requestId ?? null,
      details: { message: String(error?.message ?? error) },
    });
  }
}

/**
 * POST /api/auth/login.
 * @spec IAM-LOGIN-001, IAM-LOGIN-002, IAM-LOGIN-003, IAM-LOGIN-004, IAM-LOGIN-005, IAM-LOGIN-006, IAM-LOGIN-007, IAM-LOGIN-008, IAM-LOGIN-009, IAM-LOGIN-010, IAM-LOGIN-011, IAM-LOGIN-013, IAM-LOGIN-014, IAM-LOGIN-015, IAM-LOGIN-016, IAM-LOGIN-017, IAM-RATE-001, IAM-RATE-002, IAM-RATE-003, IAM-RATE-004, IAM-RATE-005, IAM-RATE-006, IAM-ROLE-004, IAM-AUDIT-001, IAM-AUDIT-002
 */
async function login(deps, req, res) {
  await deps.ready;
  const requestId = req.requestId ?? null;
  const { email, password } = readLoginBody(req.body);
  const ip = clientIp(req);

  const limit = deps.limiter.check({ ip, email });
  if (limit.limited) throw rateLimited(limit.retryAfterSec);

  const local = deps.providers.get('local');
  if (!local) throw notFound();

  // The epoch the password was verified against; a password set, reset or
  // change in the meantime increments it, and the commit below refuses.
  const before = findUserByEmail(deps.repo, email);
  const epochBefore = before ? ((await deps.credentialFor(before.id))?.sessionEpoch ?? null) : null;

  let identity;
  try {
    identity = await local.authenticate({ body: { email, password } });
  } catch (error) {
    if (error?.code !== 'INVALID_CREDENTIALS') throw error;
    deps.limiter.recordFailure({ ip, email });
    const reason = error.failureReason ?? (before ? 'wrong_password' : 'unknown_email');
    await auditSignInFailed(deps, { userId: before?.id ?? null, reason, requestId });
    throw invalidCredentials();
  }

  const user = deps.repo.get('users', identity.subject);
  if (!user) {
    deps.limiter.recordFailure({ ip, email });
    await auditSignInFailed(deps, { userId: null, reason: 'unknown_email', requestId });
    throw invalidCredentials();
  }
  if (user.status !== 'active') {
    await auditSignInFailed(deps, { userId: user.id, reason: 'inactive', requestId });
    throw accountInactive();
  }

  let committed;
  try {
    committed = await deps.repo.transact(
      async (tx) => {
        const current = await tx.get('users', user.id);
        if (!current || current.status !== 'active') throw accountInactive();
        const entry = deps.credentialWriter.view(tx).credentials.find((c) => c.userId === user.id) ?? null;
        if (!entry || typeof entry.passwordHash !== 'string' || (epochBefore !== null && entry.sessionEpoch !== epochBefore)) {
          throw invalidCredentials();
        }
        await tx.appendAudit({
          action: 'user.signed_in',
          entityType: 'user',
          entityId: current.id,
          programCode: null,
          details: { provider: identity.provider },
        });
        return { user: structuredClone(current), epoch: entry.sessionEpoch, passwordHash: entry.passwordHash };
      },
      { source: 'user', actor: deps.buildActor(user, { sessionId: null, provider: identity.provider }), requestId },
    );
  } catch (error) {
    if (error?.code === 'ACCOUNT_INACTIVE') await auditSignInFailed(deps, { userId: user.id, reason: 'inactive', requestId });
    else if (error?.code === 'INVALID_CREDENTIALS') {
      // The in-writer refusal (credentials entry or hash gone, or sessionEpoch
      // changed since the password verified) ends in INVALID_CREDENTIALS, so it
      // counts per email and per client IP like any other (IAM-RATE-001, IAM-RATE-002).
      deps.limiter.recordFailure({ ip, email });
      await auditSignInFailed(deps, { userId: user.id, reason: 'wrong_password', requestId });
    }
    throw error;
  }

  const { user: signedIn, epoch, passwordHash } = committed.value;
  deps.limiter.clear(email);
  const { session } = await deps.sessions.startSession(req, res, { userId: signedIn.id, provider: identity.provider, epoch });
  await recordSignInMetadata(deps, {
    userId: signedIn.id,
    provider: identity.provider,
    atIso: deps.clock.nowIso(),
    password,
    passwordHash,
    requestId,
  });
  res.status(200).json({ data: { user: sessionUserOf(signedIn), session } });
}

/**
 * GET /api/auth/config: `{ demoUsers, environmentName }`. Demo users are
 * listed only in demo mode (GL_DEMO_MODE=1 on a loopback-bound server): the
 * active users whose email domain is GL_DEMO_EMAIL_DOMAIN, as
 * `{ email, role, name }`.
 * @spec IAM-SCREEN-008, IAM-SCREEN-009, IAM-SCREEN-010, IAM-SCREEN-011, IAM-SCREEN-012
 */
async function authConfig(deps, req, res) {
  await deps.ready;
  const domain = String(deps.config.demoEmailDomain ?? '').toLowerCase();
  const demoUsers = deps.config.demoMode
    ? deps.repo
        .list('users', {})
        .filter((user) => user.status === 'active' && normalizeSignInEmail(user.email).split('@')[1] === domain)
        .map((user) => ({ email: user.email, role: user.role, name: user.name }))
    : [];
  res.status(200).json({ data: { demoUsers, environmentName: deps.config.environmentName ?? null } });
}

/**
 * GET /api/auth/oidc/:provider/start and /callback: only an enabled redirect
 * provider answers; none is enabled in the pilot (redirect adapters are
 * deferred), so every name is 404 NOT_FOUND.
 * @spec IAM-IDP-004
 */
function redirectProvider(deps, name) {
  const provider = deps.providers.get(name);
  if (!provider || provider.kind !== 'redirect') throw notFound();
  return provider;
}

/**
 * The public auth routes.
 * @param {import('express').Router} router
 * @param {object} deps see the header
 */
// @spec IAM-PIPE-002, IAM-PIPE-018
export function publicAuthRoutes(router, deps) {
  router.get('/api/auth/config', handle((req, res) => authConfig(deps, req, res)));
  router.post('/api/auth/login', handle((req, res) => login(deps, req, res)));
  router.get(
    '/api/auth/oidc/:provider/start',
    handle(async (req, res) => {
      await deps.ready;
      const provider = redirectProvider(deps, req.params.provider);
      return provider.begin(req, res);
    }),
  );
  router.get(
    '/api/auth/oidc/:provider/callback',
    handle(async (req) => {
      await deps.ready;
      redirectProvider(deps, req.params.provider);
      // Completing a redirect sign-in is deferred with the redirect adapters (IAM-IDP-012).
      throw notFound();
    }),
  );
  const tokenLimiter = createTokenLimiter({ clock: deps.clock });
  router.post('/api/auth/password/inspect', handle((req, res) => inspectToken(deps, tokenLimiter, req, res)));
  router.post('/api/auth/password/setup', handle((req, res) => setupPassword(deps, tokenLimiter, req, res)));
}

// --- setup, reset and link tokens -----------------------------------------------------------

function hasPasswordHash(entry) {
  return typeof entry?.passwordHash === 'string' && entry.passwordHash.length > 0;
}

/**
 * Whether a stored token is usable now: unused, unrevoked, unexpired, its user
 * active, and its purpose matching the user's state (`setup` with no
 * password, `reset` with one). A `link` token is not usable here: the link
 * flow waits for redirect providers.
 */
// @spec IAM-TOKEN-019, IAM-TOKEN-020, IAM-TOKEN-021
function isUsable(entry, user, credential, nowMs) {
  if (!entry || entry.usedAtIso || entry.revokedAtIso) return false;
  if (!(nowMs < Date.parse(entry.expiresAtIso))) return false;
  if (!user || user.status !== 'active') return false;
  if (entry.purpose === 'setup') return !hasPasswordHash(credential);
  if (entry.purpose === 'reset') return hasPasswordHash(credential);
  return false;
}

/**
 * The checks every token request starts with: the per-IP limit, then the
 * token. An unusable token is counted and refused with INVALID_TOKEN.
 * Resolves to `{ token, entry, user }`.
 */
// @spec IAM-TOKEN-019, IAM-TOKEN-020, IAM-TOKEN-021, IAM-TOKEN-022, IAM-RATE-009
async function checkToken(deps, limiter, req) {
  await deps.ready;
  const ip = clientIp(req);
  const limit = limiter.check({ ip });
  if (limit.limited) throw rateLimited(limit.retryAfterSec, TOKEN_LIMIT_MESSAGE);
  const body = req.body !== null && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  const token = typeof body.token === 'string' ? body.token : '';
  const entry = deps.credentialWriter.tokenEntry(token);
  const user = entry ? (deps.repo.get('users', entry.userId) ?? null) : null;
  const credential = user ? await deps.credentialFor(user.id) : null;
  if (!isUsable(entry, user, credential, deps.clock.nowMs())) {
    limiter.recordFailure({ ip });
    throw invalidToken();
  }
  return { token, entry, user, body };
}

/** The masked email the set-password page shows: the first letter of the local part, then `***@domain`. */
function maskEmail(email) {
  const text = String(email ?? '');
  const at = text.lastIndexOf('@');
  if (at <= 0) return '***';
  return `${text[0]}***${text.slice(at)}`;
}

/**
 * POST /api/auth/password/inspect {token}: `{ name, emailMasked, purpose,
 * expiresAtIso }` of a usable token. Inspecting uses nothing.
 */
// @spec IAM-TOKEN-018, IAM-PIPE-002
async function inspectToken(deps, limiter, req, res) {
  const { entry, user } = await checkToken(deps, limiter, req);
  res.status(200).json({ data: { name: user.name, emailMasked: maskEmail(user.email), purpose: entry.purpose, expiresAtIso: entry.expiresAtIso } });
}

/**
 * POST /api/auth/password/setup {token, password}: the policy, then one
 * commit storing the hash, marking the token used and incrementing
 * sessionEpoch with `user.password_set`; after it every session of the user
 * is revoked. Answers `200 { email }`.
 */
// @spec IAM-TOKEN-023, IAM-TOKEN-024, IAM-TOKEN-026, IAM-PWD-007, IAM-PIPE-002, IAM-SESS-006, IAM-SESS-003, IAM-SESS-004, IAM-STREAM-004, IAM-TXN-006, IAM-TXN-007
async function setupPassword(deps, limiter, req, res) {
  const { token, entry, user, body } = await checkToken(deps, limiter, req);
  const failures = checkPasswordPolicy(body.password, { email: user.email });
  if (failures.length > 0) throw validationFailed({ password: failures.join(' ') });
  const passwordHash = await hashPassword(body.password, deps.config.passwordCost);

  await deps.repo.transact(
    async (tx) => {
      // Re-checked inside the writer: a concurrent use, reissue or deactivation wins.
      const current = deps.credentialWriter.tokenEntry(token, tx);
      const currentUser = await tx.get('users', entry.userId);
      const credential = deps.credentialWriter.view(tx).credentials.find((c) => c.userId === entry.userId) ?? null;
      if (!current || current.id !== entry.id || !isUsable(current, currentUser, credential, Date.parse(tx.now))) throw invalidToken();
      deps.credentialWriter.useToken(tx, { tokenId: entry.id, passwordHash });
      await tx.appendAudit({ action: 'user.password_set', entityType: 'user', entityId: user.id, programCode: null, details: { purpose: entry.purpose } });
    },
    { source: 'user', actor: deps.buildActor(user, { sessionId: null, provider: 'local' }), requestId: req.requestId ?? null },
  );

  await deps.sessions.revokeUserSessions(user.id, { reason: 'signed_out' });
  res.status(200).json({ data: { email: user.email } });
}

/**
 * GET /api/auth/me: the session user built from the current user record and
 * the session's current deadlines. The session middleware skips the
 * expected-user check on this route.
 * @spec IAM-PIPE-016, IAM-PIPE-017, IAM-PIPE-026, IAM-IDLE-001, IAM-IDLE-002
 */
async function me(deps, req, res) {
  const user = deps.repo.get('users', req.actor.userId);
  const record = deps.sessions.sessionOf(req);
  if (!user || !record) {
    throw new AppError({ code: 'UNAUTHENTICATED', status: 401, message: 'Sign in to continue.', details: { reason: 'missing' } });
  }
  res.status(200).json({ data: { user: sessionUserOf(user), session: deps.sessions.sessionInfo(record) } });
}

/**
 * POST /api/auth/logout: ends the caller's session (record destroyed, its
 * streams closed, cookie cleared), then writes `user.signed_out` with the
 * session's provider. Signing out never waits on the audit write: a failure
 * there is logged.
 * @spec IAM-SESS-001, IAM-AUDIT-001, IAM-AUDIT-002
 */
async function logout(deps, req, res) {
  const actor = req.actor;
  const ended = await deps.sessions.endSession(req, res);
  const provider = ended?.provider ?? actor.provider ?? null;
  try {
    await deps.repo.transact(
      async (tx) => {
        await tx.appendAudit({ action: 'user.signed_out', entityType: 'user', entityId: actor.userId, programCode: null, details: { provider } });
      },
      { source: 'user', actor, requestId: req.requestId ?? null },
    );
  } catch (error) {
    deps.logger?.warn?.('A sign-out could not be written to the audit log; the session was ended.', {
      requestId: req.requestId ?? null,
      details: { message: String(error?.message ?? error) },
    });
  }
  res.status(204).end();
}

/**
 * POST /api/auth/activity: runs the full pipeline, so after the idle deadline
 * it is refused like any request and never revives a session; the session
 * middleware moves lastActivityAtIso for this route even when it is marked
 * as background. Answers the current SessionInfo.
 * @spec IAM-IDLE-005, IAM-IDLE-007
 */
async function activity(deps, req, res) {
  const record = deps.sessions.sessionOf(req);
  if (!record) {
    throw new AppError({ code: 'UNAUTHENTICATED', status: 401, message: 'Sign in to continue.', details: { reason: 'missing' } });
  }
  res.status(200).json({ data: { session: deps.sessions.sessionInfo(record) } });
}

/**
 * The auth routes behind the session middleware.
 * @param {import('express').Router} router
 * @param {object} deps see the header
 */
// @spec IAM-PIPE-016, IAM-SESS-001, IAM-IDLE-007, IAM-PWD-008
export function sessionAuthRoutes(router, deps) {
  const changeLimiter = createPasswordChangeLimiter({ clock: deps.clock });
  router.get('/api/auth/me', handle((req, res) => me(deps, req, res)));
  router.post('/api/auth/logout', handle((req, res) => logout(deps, req, res)));
  router.post('/api/auth/activity', handle((req, res) => activity(deps, req, res)));
  router.post('/api/auth/password/change', handle((req, res) => changeOwnPassword(deps, changeLimiter, req, res)));
}

// --- own-password change ----------------------------------------------------------------------

function idempotencyOf(deps) {
  if (deps.idempotency) return deps.idempotency;
  if (!idempotencyByRepo.has(deps.repo)) idempotencyByRepo.set(deps.repo, createIdempotency({ repo: deps.repo }));
  return idempotencyByRepo.get(deps.repo);
}

/** The change body: `{ currentPassword, newPassword }`, both non-empty text. Anything else is 422 VALIDATION_FAILED. */
function readChangeBody(body) {
  const source = body !== null && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const fields = {};
  if (typeof source.currentPassword !== 'string' || source.currentPassword.length === 0) fields.currentPassword = 'Enter your current password.';
  if (typeof source.newPassword !== 'string' || source.newPassword.length === 0) fields.newPassword = 'Enter a new password.';
  for (const key of Object.keys(source)) {
    if (key !== 'currentPassword' && key !== 'newPassword') fields[key] = 'This field is not accepted.';
  }
  if (Object.keys(fields).length > 0) throw validationFailed(fields);
  return { currentPassword: source.currentPassword, newPassword: source.newPassword };
}

function wrongCurrentPassword() {
  return validationFailed({ currentPassword: 'The current password is not correct.' });
}

/**
 * Writes `user.password_change_failed` for the caller. The refusal never
 * depends on this write; a failure is logged. Its details hold no password.
 */
// @spec IAM-PWD-010
async function auditChangeFailed(deps, req) {
  try {
    await deps.repo.transact(
      async (tx) => {
        await tx.appendAudit({ action: 'user.password_change_failed', entityType: 'user', entityId: req.actor.userId, programCode: null, details: {} });
      },
      { source: 'user', actor: req.actor, requestId: req.requestId ?? null },
    );
  } catch (error) {
    deps.logger?.warn?.('A refused password change could not be written to the audit log.', {
      requestId: req.requestId ?? null,
      details: { message: String(error?.message ?? error) },
    });
  }
}

/**
 * POST /api/auth/password/change {currentPassword, newPassword} with an
 * Idempotency-Key.
 */
// @spec IAM-PWD-008, IAM-PWD-009, IAM-PWD-010, IAM-PWD-011, IAM-PWD-012, IAM-PWD-013, IAM-PWD-014, IAM-PWD-015, IAM-SESS-007, IAM-SESS-003, IAM-SESS-004, IAM-STREAM-004, IAM-TXN-006, IAM-TXN-007, IAM-RATE-009
async function changeOwnPassword(deps, limiter, req, res) {
  const actor = req.actor;
  const userId = actor.userId;
  const path = String(req.originalUrl ?? req.url).split('?')[0];
  const key = requireIdempotencyKey(req.headers);
  const idem = idempotencyOf(deps);
  const lookup = await idem.begin({ userId, key, method: 'POST', path, body: req.body });
  if (lookup?.kind === 'replay') {
    const replayed = await idem.replay(lookup.record, { actor });
    res.locals.idempotentReplay = true;
    res.status(replayed.status).json(replayed.body);
    return;
  }
  try {
    const { currentPassword, newPassword } = readChangeBody(req.body);
    const limit = limiter.check({ userId });
    if (limit.limited) throw rateLimited(limit.retryAfterSec, CHANGE_LIMIT_MESSAGE);

    const user = deps.repo.get('users', userId);
    const verifiedHash = (await deps.credentialFor(userId))?.passwordHash ?? null;
    if (!(await verifyPassword(currentPassword, verifiedHash))) {
      limiter.recordFailure({ userId });
      await auditChangeFailed(deps, req);
      throw wrongCurrentPassword();
    }
    const failures = checkPasswordPolicy(newPassword, { email: user?.email });
    if (failures.length > 0) throw validationFailed({ newPassword: failures.join(' ') });
    const passwordHash = await hashPassword(newPassword, deps.config.passwordCost);

    // Kept for replay (DATA-IDEM-020), so it carries no password, hash or token.
    const responseData = { changed: true };
    const { bodyHash } = fingerprint('POST', path, req.body);
    const result = await deps.repo.transact(
      async (tx) => {
        const entry = deps.credentialWriter.view(tx).credentials.find((c) => c.userId === userId) ?? null;
        // The password changed after it was verified: the verified one is no longer current.
        if (!entry || entry.passwordHash !== verifiedHash) throw wrongCurrentPassword();
        const next = deps.credentialWriter.changePassword(tx, { userId, passwordHash });
        await tx.appendAudit({ action: 'user.password_changed', entityType: 'user', entityId: userId, programCode: null, details: {} });
        return { primary: null, data: responseData, epoch: next.credentials.find((c) => c.userId === userId).sessionEpoch };
      },
      {
        source: 'user',
        actor,
        requestId: req.requestId ?? null,
        idempotency: { userId, key, method: 'POST', path, bodyHash, status: 200, primary: null, effects: NO_EFFECTS, responseData },
      },
    );

    await deps.sessions.reissueSession(req, result.value.epoch);
    await deps.sessions.revokeUserSessions(userId, { exceptSessionId: actor.sessionId, reason: 'signed_out' });
    const commit = result.commit ?? null;
    res.status(200).json({
      data: responseData,
      effects: { created: [], changed: [] },
      meta: {
        storeEpoch: deps.repo.storeEpoch(),
        storeRev: commit?.storeRev ?? deps.repo.storeRev(),
        auditEventIds: Array.isArray(commit?.auditEventIds) ? commit.auditEventIds : [],
        idempotentReplay: false,
      },
    });
  } finally {
    idem.finish({ userId, key });
  }
}
