// Server configuration from the environment (data-platform design: Module Map
// `server/config.js`; Building Alongside and Switching Over; Startup
// validation and unavailable mode).
//
// loadConfig(env) reads only the env object it is given (and package.json for
// appVersion). An empty object yields every default. It refuses, synchronously
// and before any file is opened, a DL_DATA_PATH that names the V1.103 store
// (server/data.json), the V1.103 test accounts file (server/test-users.json)
// or any file under server/archive/.

import { readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isLoopbackHost } from './iam/config.js';

/** The repository root: the parent of server/. */
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 3101;
const DEFAULT_DATA_PATH = join(REPO_ROOT, 'server', 'store', 'data.json');
const DEFAULT_BACKUP_INTERVAL_MIN = 10;
const DEFAULT_BACKUP_KEEP = 50;
const DEFAULT_NODE_ENV = 'development';

/** The Datumline Vite and API origins on localhost and 127.0.0.1. */
export const DEFAULT_ALLOWED_ORIGINS = Object.freeze([
  'http://localhost:5174',
  'http://127.0.0.1:5174',
  'http://localhost:3101',
  'http://127.0.0.1:3101',
]);

const V1103_STORE = join(REPO_ROOT, 'server', 'data.json');
const V1103_USERS = join(REPO_ROOT, 'server', 'test-users.json');
const ARCHIVE_DIR = join(REPO_ROOT, 'server', 'archive');
const CASE_INSENSITIVE_FS = process.platform === 'win32';

let cachedAppVersion = null;

function readAppVersion() {
  if (cachedAppVersion !== null) return cachedAppVersion;
  const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
  if (typeof pkg.version !== 'string' || pkg.version.length === 0) {
    throw new Error('package.json has no version, so the server cannot report its app version.');
  }
  cachedAppVersion = pkg.version;
  return cachedAppVersion;
}

function comparable(path) {
  return CASE_INSENSITIVE_FS ? path.toLowerCase() : path;
}

function isInside(dir, path) {
  const rel = relative(comparable(dir), comparable(path));
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/**
 * Throws when a store path names the V1.103 store or a file under the
 * archive. createServer calls it too, before it opens any file, because it
 * may receive a config that did not come from loadConfig.
 * @param {string} dataPath
 */
// @spec DATA-START-001, DATA-BUILD-008, IAM-SEED-004
export function assertStorePathAllowed(dataPath) {
  const absolute = resolve(REPO_ROOT, String(dataPath));
  if (comparable(absolute) === comparable(V1103_STORE)) {
    throw new Error(
      'DL_DATA_PATH names server/data.json, the V1.103 store. Datumline never uses it. Set DL_DATA_PATH to server/store/data.json or leave it unset.',
    );
  }
  if (comparable(absolute) === comparable(V1103_USERS)) {
    throw new Error(
      'DL_DATA_PATH names server/test-users.json, the V1.103 test accounts file. Datumline never reads it. Set DL_DATA_PATH to server/store/data.json or leave it unset.',
    );
  }
  if (comparable(absolute) === comparable(ARCHIVE_DIR) || isInside(ARCHIVE_DIR, absolute)) {
    throw new Error(
      'DL_DATA_PATH names a file under server/archive/, the read-only archive of the V1.103 store. Set DL_DATA_PATH to server/store/data.json or leave it unset.',
    );
  }
  return absolute;
}

function readInteger(env, name, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = env[name];
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const text = String(raw).trim();
  if (!/^-?\d+$/.test(text)) throw new Error(`${name} must be a whole number, but it is "${text}".`);
  const value = Number(text);
  if (value < min || value > max) throw new Error(`${name} must be between ${min} and ${max}, but it is ${value}.`);
  return value;
}

function readOrigins(env) {
  const raw = env.DL_ALLOWED_ORIGINS;
  if (raw === undefined || raw === null || String(raw).trim() === '') return [...DEFAULT_ALLOWED_ORIGINS];
  return String(raw)
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
}

function readClock(env, nodeEnv) {
  const allowed = nodeEnv === 'test' || env.DL_ALLOW_CLOCK_OFFSET === '1';
  if (!allowed) return { clockOffsetMs: 0, clockFrozenIso: null };
  const clockOffsetMs = readInteger(env, 'DL_CLOCK_OFFSET_MS', 0, { min: Number.MIN_SAFE_INTEGER });
  const frozen = env.DL_CLOCK_FROZEN_ISO;
  let clockFrozenIso = null;
  if (frozen !== undefined && frozen !== null && String(frozen).trim() !== '') {
    const ms = Date.parse(String(frozen).trim());
    if (Number.isNaN(ms)) throw new Error(`DL_CLOCK_FROZEN_ISO must be an ISO 8601 instant, but it is "${frozen}".`);
    clockFrozenIso = new Date(ms).toISOString();
  }
  return { clockOffsetMs, clockFrozenIso };
}

/**
 * Builds the frozen server configuration from an environment object.
 * @param {Record<string, string | undefined>} env
 */
// @spec DATA-BUILD-001, DATA-API-027, DATA-API-028, DATA-JOB-014, DATA-JOB-015, DATA-JOB-042, DATA-DEPLOY-001, DATA-DEPLOY-003, DATA-DEPLOY-004, DATA-SEAM-001, DATA-SEAM-003, DATA-START-001
export function loadConfig(env = {}) {
  const source = env ?? {};
  const dataPath = assertStorePathAllowed(
    source.DL_DATA_PATH !== undefined && String(source.DL_DATA_PATH).trim() !== '' ? String(source.DL_DATA_PATH).trim() : DEFAULT_DATA_PATH,
  );
  const nodeEnv = source.NODE_ENV !== undefined && String(source.NODE_ENV).trim() !== '' ? String(source.NODE_ENV).trim() : DEFAULT_NODE_ENV;
  const host = source.DL_HOST !== undefined && String(source.DL_HOST).trim() !== '' ? String(source.DL_HOST).trim() : DEFAULT_HOST;
  const port = readInteger(source, 'DL_PORT', DEFAULT_PORT, { min: 0, max: 65535 });
  const backupIntervalMin = readInteger(source, 'DL_BACKUP_INTERVAL_MIN', DEFAULT_BACKUP_INTERVAL_MIN, { min: 1 });
  const backupKeep = readInteger(source, 'DL_BACKUP_KEEP', DEFAULT_BACKUP_KEEP, { min: 1 });
  const jobsEnabled = String(source.DL_JOBS ?? '').trim().toLowerCase() !== 'off';
  const allowedOrigins = Object.freeze(readOrigins(source));
  const { clockOffsetMs, clockFrozenIso } = readClock(source, nodeEnv);
  // The demo clock: demo mode on a loopback-bound server with a frozen instant honored (DATA-JOB-042).
  // Deployment (DATA-DEPLOY-001, DATA-DEPLOY-003, DATA-DEPLOY-004).
  const staticText = source.DL_STATIC_DIR !== undefined && String(source.DL_STATIC_DIR).trim() !== '' ? String(source.DL_STATIC_DIR).trim() : null;
  const staticDir = staticText ? resolve(REPO_ROOT, staticText) : nodeEnv === 'production' ? join(REPO_ROOT, 'dist-web') : null;
  const trustText = source.DL_TRUST_PROXY !== undefined ? String(source.DL_TRUST_PROXY).trim() : '';
  if (trustText !== '' && !/^[1-5]$/.test(trustText)) {
    throw new Error(`DL_TRUST_PROXY must be the number of proxy hops in front of the server, a whole number from 1 to 5, but it is "${trustText}".`);
  }
  const trustProxy = trustText === '' ? 0 : Number(trustText);
  const demoClock = clockFrozenIso !== null && String(source.DL_DEMO_MODE ?? '').trim() === '1' && isLoopbackHost(host);

  return Object.freeze({
    host,
    port,
    dataPath,
    storeDir: dirname(dataPath),
    backupIntervalMin,
    backupKeep,
    jobsEnabled,
    allowedOrigins,
    clockOffsetMs,
    clockFrozenIso,
    demoClock,
    staticDir,
    trustProxy,
    appVersion: readAppVersion(),
    nodeEnv,
  });
}
