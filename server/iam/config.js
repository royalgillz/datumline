// IAM's own settings (identity-access design, Sessions > Configuration; Code
// modules `server/iam/config.js`). `loadIamConfig(env)` reads only the
// environment object it is given, never `process.env`, and returns a frozen
// object. The production entry (`server/components/iam.js`) passes
// `process.env`; tests pass a chosen object.
//
// The session secret is required: `GL_SESSION_SECRET` holds one value or a
// comma-separated list (the first signs, every value verifies), and every
// value must be at least 32 bytes in UTF-8. A missing or short secret throws
// an Error that says how to generate one and never echoes the value.
//
// Test data only: this module holds no secret and no PHI.

import { loadConfig } from '../config.js';

/** The command that writes a random secret to `.env` (IAM-CONFIG-006). */
export const INIT_ENV_COMMAND = 'npm run iam:init-env';

/** The shortest accepted secret value, in UTF-8 bytes (IAM-CONFIG-003). */
export const MIN_SECRET_BYTES = 32;

/**
 * Cookie names: distinct from the V1.103 app's express-session default cookie name (IAM-CONFIG-007, IAM-CONFIG-008).
 * @spec DATA-BUILD-004
 */
export const COOKIE_NAME_HTTP = 'groundline.sid';
export const COOKIE_NAME_HTTPS = '__Host-groundline.sid';

const DEFAULT_ABSOLUTE_HOURS = 8;
const DEFAULT_PUBLIC_ORIGIN = 'http://localhost:5174';
const DEFAULT_DEMO_EMAIL_DOMAIN = 'test.local';
const LOOPBACK_HOSTS = new Set(['localhost', '::1', '[::1]', '::ffff:127.0.0.1']);

const SECRET_HINT =
  `Set GL_SESSION_SECRET to a random value of at least ${MIN_SECRET_BYTES} bytes (a comma-separated list may hold several, each that long). ` +
  `Run "${INIT_ENV_COMMAND}" to write a random secret to .env, then start the server again.`;

/** The trimmed text of an environment value, or null when it is unset or blank. */
function textOf(env, name) {
  const value = env[name];
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  return text === '' ? null : text;
}

/** Whether a flag variable is set to `1` (`0` and unset are both off). */
function flagOf(env, name) {
  return textOf(env, name) === '1';
}

/** A positive number read from the environment, or the default when unset. */
function positiveNumberOf(env, name, fallback) {
  const text = textOf(env, name);
  if (text === null) return fallback;
  const value = Number(text);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive number, but it is "${text}".`);
  }
  return value;
}

/** The bcrypt cost of every new hash outside tests (IAM-PWD-001). */
const PRODUCTION_PASSWORD_COST = 12;

/**
 * The bcrypt cost of new hashes and of the sign-in rehash threshold: 12,
 * or GL_TEST_PASSWORD_COST (a whole number from 4 to 12) under NODE_ENV=test.
 * Outside tests the variable is ignored.
 * @spec IAM-CONFIG-018
 */
function readPasswordCost(env, nodeEnv) {
  const text = nodeEnv === 'test' ? textOf(env, 'GL_TEST_PASSWORD_COST') : null;
  if (text === null) return PRODUCTION_PASSWORD_COST;
  if (!/^\d+$/.test(text) || Number(text) < 4 || Number(text) > PRODUCTION_PASSWORD_COST) {
    throw new Error(`GL_TEST_PASSWORD_COST must be a whole number from 4 to 12, but it is "${text}".`);
  }
  return Number(text);
}

/**
 * The verify list from GL_SESSION_SECRET, or a thrown Error naming the init
 * command. The message never contains any part of the secret.
 * @spec IAM-CONFIG-001, IAM-CONFIG-002, IAM-CONFIG-003, IAM-CONFIG-004, IAM-CONFIG-005
 */
function readSessionSecrets(env) {
  const raw = env.GL_SESSION_SECRET;
  if (raw === undefined || raw === null || String(raw) === '') {
    throw new Error(`GL_SESSION_SECRET is not set, so the Groundline server cannot sign session cookies. ${SECRET_HINT}`);
  }
  const values = String(raw).split(',');
  for (const [index, value] of values.entries()) {
    if (Buffer.byteLength(value, 'utf8') < MIN_SECRET_BYTES) {
      throw new Error(
        `GL_SESSION_SECRET value ${index + 1} of ${values.length} is shorter than ${MIN_SECRET_BYTES} bytes. ${SECRET_HINT}`,
      );
    }
  }
  return Object.freeze(values);
}

/** The server host, with DATA's default when GL_HOST is unset. */
function readHost(env) {
  const host = textOf(env, 'GL_HOST');
  return loadConfig(host === null ? {} : { GL_HOST: host }).host;
}

/** Whether a host name or address binds to the loopback interface only. */
export function isLoopbackHost(host) {
  const text = String(host ?? '').trim().toLowerCase();
  if (LOOPBACK_HOSTS.has(text)) return true;
  return /^127(\.\d{1,3}){3}$/.test(text);
}

/**
 * IAM's frozen settings from the environment object it is given.
 * @spec IAM-CONFIG-001, IAM-CONFIG-002, IAM-CONFIG-003, IAM-CONFIG-004, IAM-CONFIG-005, IAM-CONFIG-007, IAM-CONFIG-008, IAM-CONFIG-009, IAM-CONFIG-010, IAM-CONFIG-012, IAM-CONFIG-014, IAM-CONFIG-015, IAM-CONFIG-017, IAM-CONFIG-018
 * @param {Record<string, string | undefined>} env
 */
export function loadIamConfig(env = {}) {
  const source = env ?? {};
  const sessionSecrets = readSessionSecrets(source);

  const nodeEnv = textOf(source, 'NODE_ENV');
  const https = nodeEnv === 'production' || flagOf(source, 'GL_HTTPS');

  const absoluteHours = positiveNumberOf(source, 'GL_SESSION_ABSOLUTE_HOURS', DEFAULT_ABSOLUTE_HOURS);
  const absoluteLifetimeMs = Math.round(absoluteHours * 60 * 60 * 1000);
  const idleTimeoutMinutes = positiveNumberOf(source, 'GL_IDLE_TIMEOUT_MINUTES', null);

  const host = readHost(source);
  const loopback = isLoopbackHost(host);
  const allowLocal = flagOf(source, 'GL_AUTH_ALLOW_LOCAL');
  const demoModeRequested = flagOf(source, 'GL_DEMO_MODE');

  const cookie = Object.freeze({
    name: https ? COOKIE_NAME_HTTPS : COOKIE_NAME_HTTP,
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: https,
    maxAge: absoluteLifetimeMs,
  });

  return Object.freeze({
    sessionSecrets,
    cookie,
    https,
    nodeEnv,
    passwordCost: readPasswordCost(source, nodeEnv),
    absoluteHours,
    absoluteLifetimeMs,
    idleTimeoutMinutes,
    host,
    loopback,
    allowLocal,
    // IAM-IDP: `local` is enabled on loopback, or where GL_AUTH_ALLOW_LOCAL=1 is set explicitly.
    localEnabled: loopback || allowLocal,
    publicOrigin: (textOf(source, 'GL_PUBLIC_ORIGIN') ?? DEFAULT_PUBLIC_ORIGIN).replace(/\/+$/, ''),
    demoModeRequested,
    // Demo mode needs GL_DEMO_MODE=1 and a loopback-bound server.
    demoMode: demoModeRequested && loopback,
    demoEmailDomain: (textOf(source, 'GL_DEMO_EMAIL_DOMAIN') ?? DEFAULT_DEMO_EMAIL_DOMAIN).toLowerCase(),
    environmentName: textOf(source, 'GL_ENVIRONMENT_NAME'),
  });
}
