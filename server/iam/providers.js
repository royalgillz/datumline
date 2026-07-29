// The identity-provider registry and the `local` adapter (identity-access
// design: Sign-in > Identity-provider abstraction; Code modules
// `server/iam/providers.js`).
//
// Every sign-in method is an adapter behind one IdentityProvider interface:
//   { id, kind: 'password' | 'redirect', label, trustEmailForLinking,
//     authenticate(req) (password) | begin(req, res) and complete(req) (redirect) }
// and resolves to an ExternalIdentity:
//   { provider, issuer, tenantId, subject, email, emailTrusted, displayName }.
// An identity never carries a role, programs or groups: those come only from
// the Groundline user record.
//
// The pilot has one adapter, `local` (bcrypt passwords in the credentials
// store, keyed by user ID), enabled only when the server is bound to loopback
// or GL_AUTH_ALLOW_LOCAL=1. Redirect adapters (`oidc-<name>`, `entra`) are
// deferred, so no redirect provider is ever enabled here and an OIDC route
// naming one finds nothing (404 NOT_FOUND).
//
// Exports:
//   createProviders({ config, findUserByEmail, credentialFor })
//     -> { localEnabled, get(id), list() }
//   `config` is loadIamConfig(env); `findUserByEmail(normalizedEmail)` returns
//   the user record or null and `credentialFor(userId)` the credentials entry
//   or null (either may return a promise).
//   normalizeEmail(value)
// @spec IAM-IDP-001, IAM-IDP-002, IAM-IDP-003, IAM-IDP-004, IAM-LOGIN-023

import { AppError } from '../http/errors.js';

import { isLoopbackHost } from './config.js';
import { verifyPassword } from './passwords.js';

/** DATA's default bind address (data-platform design, server/config.js). */
const DEFAULT_HOST = '127.0.0.1';

const INVALID_CREDENTIALS_MESSAGE = 'Email or password is incorrect.';

/**
 * Trims and lower-cases an email for lookup and rate-limit counting.
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

/**
 * Whether the local provider is enabled: loopback binding, or
 * GL_AUTH_ALLOW_LOCAL=1 set explicitly. loadIamConfig computes it as
 * `localEnabled` from `host` and `allowLocal`.
 * @param {object} config
 */
// @spec IAM-LOGIN-023
function localProviderEnabled(config) {
  if (typeof config?.localEnabled === 'boolean') return config.localEnabled;
  return isLoopbackHost(config?.host ?? DEFAULT_HOST) || config?.allowLocal === true;
}

function invalidCredentials(reason) {
  const error = new AppError({ code: 'INVALID_CREDENTIALS', status: 401, message: INVALID_CREDENTIALS_MESSAGE });
  // Why the sign-in failed, for the `user.sign_in_failed` audit event only.
  // It is never part of the response body (the code is deliberately non-specific).
  Object.defineProperty(error, 'failureReason', { value: reason, enumerable: false });
  return error;
}

/**
 * The `local` password adapter.
 * @param {{ findUserByEmail: Function, credentialFor: Function }} deps
 */
// @spec IAM-IDP-001, IAM-IDP-002, IAM-IDP-003, IAM-LOGIN-003, IAM-LOGIN-007
function createLocalProvider({ findUserByEmail, credentialFor }) {
  /**
   * Verifies `{ body: { email, password } }` and resolves to the
   * ExternalIdentity of the matching user. Unknown email, no password and a
   * wrong password all reject with 401 INVALID_CREDENTIALS after one bcrypt
   * comparison (against the dummy hash when there is nothing to compare).
   * Account status is not checked here: the sign-in route reports an
   * inactive account only after this verification succeeds.
   */
  async function authenticate(req) {
    const body = req?.body ?? {};
    const email = normalizeEmail(body.email);
    const password = typeof body.password === 'string' ? body.password : '';
    const user = email ? await findUserByEmail(email) : null;
    const credential = user ? await credentialFor(user.id) : null;
    const hash = typeof credential?.passwordHash === 'string' ? credential.passwordHash : null;
    const matched = await verifyPassword(password, hash);
    if (!user) throw invalidCredentials('unknown_email');
    if (!hash) throw invalidCredentials('no_password');
    if (!matched) throw invalidCredentials('wrong_password');
    return {
      provider: 'local',
      issuer: null,
      tenantId: null,
      subject: user.id,
      email: typeof user.email === 'string' ? user.email : null,
      emailTrusted: false,
      displayName: typeof user.name === 'string' ? user.name : null,
    };
  }

  return Object.freeze({
    id: 'local',
    kind: 'password',
    label: 'Email and password',
    // Local credentials are keyed by user ID: no identity is ever linked by email.
    trustEmailForLinking: false,
    authenticate,
  });
}

/**
 * Builds the provider registry for one IAM configuration.
 * @param {{
 *   config: object,
 *   findUserByEmail: (normalizedEmail: string) => object | null | Promise<object | null>,
 *   credentialFor: (userId: string) => object | null | Promise<object | null>,
 * }} options
 * @returns {{ localEnabled: boolean, get: (id: string) => object | null, list: () => object[] }}
 */
// @spec IAM-IDP-001, IAM-IDP-004, IAM-LOGIN-023
export function createProviders({ config, findUserByEmail, credentialFor } = {}) {
  if (typeof findUserByEmail !== 'function') throw new TypeError('createProviders needs findUserByEmail(normalizedEmail).');
  if (typeof credentialFor !== 'function') throw new TypeError('createProviders needs credentialFor(userId).');

  const localEnabled = localProviderEnabled(config ?? {});
  const enabled = [];
  if (localEnabled) enabled.push(createLocalProvider({ findUserByEmail, credentialFor }));
  // Redirect providers (oidc-<name>, entra) are deferred (IAM-IDP-005 to 021).
  const byId = new Map(enabled.map((p) => [p.id, p]));

  return Object.freeze({
    localEnabled,
    /** The enabled adapter with this id, or null (unknown or disabled). */
    get(id) {
      return typeof id === 'string' ? (byId.get(id) ?? null) : null;
    },
    /** The enabled adapters, in registration order. */
    list() {
      return [...enabled];
    },
  });
}
