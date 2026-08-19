// Seed generator runner for the sub-slice 2h seed tests (data-platform
// design: Starting Data: Archive and Seed > Seed generator; Module Map >
// Scripts `scripts/seed/generate.mjs`; Test seams).
//
// runSeed(options) calls the real `generate` into a temporary store
// directory and reads back what it wrote. The options are generate's own
// (`seed`, `anchorIso`, `force`, `masterOnly`) plus its test seams:
//   - `components`: the full component assembly, an array of `{ key, register }`
//     entries exactly as createServer takes it. By default runSeed passes
//     seedComponents(): the production list with the IAM entry built by
//     createIamComponent({ env: iamTestEnv(), fs }), so the generator never
//     depends on the session secret of the process running the tests. A test
//     adds its own component with seedComponents({ extra: [component] });
//   - `buildPlan`: replaces `buildPlan(prng, config)` of scripts/seed/plan.js;
//   - `fs`: the fs/promises-compatible adapter every store, lock, backup and
//     configuration file operation of the generator goes through (the
//     faulty-fs adapter records each call and its path).
// An option left undefined is not passed, so the generator's defaults apply
// (PRNG seed 20261008, anchor 2026-10-08T16:00:00Z, GL_DATA_PATH unless an
// `out` is given; runSeed always gives `out` as `<dir>/data.json`).
//
// masterSeed() and fullSeed() generate the default master-only and full
// stores once per source hash (scripts/seed, server and src/domain) into
// os.tmpdir()/groundline-seed-cache/<hash>/<kind>. A worker generates into a
// staging directory beside the target and publishes it with one directory
// rename, so parallel Vitest workers never see a half-written store: the
// first rename wins and a worker whose rename fails uses the published one.
// They resolve to deep-frozen parsed copies; a test that edits one copies it
// first (structuredClone).
//
// seedProbeComponent() is a test component that registers one validation
// check of the severity table, so a test can observe what the generator's
// final validation sees (the store lock, `context.readSiblingFile`) and make
// that validation report a finding.
//
// The seed's runs take seconds (the full plan longer), so every hook and test
// that generates passes an explicit timeout from the constants below; the
// `server` Vitest project sets none of its own.
//
// Test data only: the accounts below are the fictional test accounts listed
// in START-HERE.txt.

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, readdir, readFile, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createIamComponent } from '../../../server/components/iam.js';
import { PRODUCTION_COMPONENTS } from '../../../server/components/index.js';
import { generate } from '../../../scripts/seed/generate.mjs';

import { IAM_TEST_SECRET, iamTestEnv } from './iam-test-server.js';
import { makeTempStoreDir, removeWithRetry } from './temp-store.js';

/** The repository root (this file lives in tests/helpers/server/). */
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/** The generator script run by `npm run seed`. */
export const GENERATE_SCRIPT = join(REPO_ROOT, 'scripts', 'seed', 'generate.mjs');

/** The reviewed master data the generator reads (DATA-SEED-002). */
export const HAVEN_CONFIG_PATH = join(REPO_ROOT, 'scripts', 'seed', 'haven-config.json');

/** The default PRNG seed (DATA-SEED-003). */
export const SEED_DEFAULT = 20261008;

/** The default anchor, as stored (DATA-SEED-004). */
export const ANCHOR_ISO = '2026-10-08T16:00:00.000Z';

/** The anchor minus 13 weeks (91 days): the simulated clock's start (DATA-SEED-009). */
export const WINDOW_START_ISO = '2026-07-09T16:00:00.000Z';

/** 13 weeks in milliseconds. */
export const WINDOW_MS = 13 * 7 * 24 * 60 * 60 * 1000;

/** Timeout for a hook that generates a store (the full plan included). */
export const SEED_HOOK_TIMEOUT_MS = 300_000;

/** Timeout for a test that generates a master-only store. */
export const SEED_TEST_TIMEOUT_MS = 180_000;

/** Timeout for one run of the generator as a child process. */
export const CLI_TIMEOUT_MS = 180_000;

/**
 * The six seeded test accounts (START-HERE.txt), one per role. Fictional
 * test data: these passwords match the archived bcrypt cost-10 hashes the
 * reviewed haven-config.json carries.
 */
export const SEED_ACCOUNTS = Object.freeze([
  Object.freeze({ email: 'admin@test.local', password: 'AdminTest2026!', role: 'administrator', programCodes: Object.freeze([]) }),
  Object.freeze({ email: 'qas@test.local', password: 'QasTest2026!', role: 'qas', programCodes: Object.freeze(['HAVEN']) }),
  Object.freeze({ email: 'qalead@test.local', password: 'QaLeadTest2026!', role: 'qa_lead', programCodes: Object.freeze(['HAVEN']) }),
  Object.freeze({ email: 'operations@test.local', password: 'OpsTest2026!', role: 'ops_personnel', programCodes: Object.freeze(['HAVEN']) }),
  Object.freeze({ email: 'opslead@test.local', password: 'OpsLeadTest2026!', role: 'ops_lead', programCodes: Object.freeze(['HAVEN']) }),
  Object.freeze({ email: 'director@test.local', password: 'DirectorTest2026!', role: 'program_director', programCodes: Object.freeze(['HAVEN']) }),
]);

/** The environment a child seed process runs with (IAM's test secret, NODE_ENV=test). */
export function seedChildEnv(overrides = {}) {
  const env = { ...process.env, NODE_ENV: 'test', GL_SESSION_SECRET: IAM_TEST_SECRET, ...overrides };
  for (const [name, value] of Object.entries(env)) if (value === undefined) delete env[name];
  return env;
}

/**
 * The component assembly the seed tests pass to the generator: the
 * production list, with IAM built for a test environment over `fs`, then
 * `extra` test components in the order given.
 * @param {{ fs?: object, extra?: object[] }} [options]
 */
export function seedComponents({ fs, extra = [] } = {}) {
  const iam = createIamComponent({ env: iamTestEnv(), fs });
  return [...PRODUCTION_COMPONENTS.map((c) => (c.key === 'iam' ? iam : c)), ...extra];
}

function definedOnly(object) {
  return Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));
}

/**
 * Runs the real generator into `dir` (a fresh temporary directory by
 * default) and reads back the store file and the credentials file.
 * @param {{ masterOnly?: boolean, seed?: number, anchorIso?: string, force?: boolean, dir?: string, components?: object[], buildPlan?: Function, fs?: object, log?: Function }} [options]
 * @returns {Promise<{ dir: string, dataPath: string, credentialsPath: string, text: string, document: object, credentials: object, cleanup: () => Promise<void> }>}
 */
export async function runSeed({ masterOnly, seed, anchorIso, force, dir, components, buildPlan, fs, log } = {}) {
  let cleanup = async () => {};
  let storeDir = dir;
  if (!storeDir) {
    const temp = await makeTempStoreDir({ prefix: 'groundline-seed-' });
    storeDir = temp.dir;
    cleanup = temp.cleanup;
  }
  const dataPath = join(storeDir, 'data.json');
  const credentialsPath = join(storeDir, 'credentials.json');
  await generate(
    definedOnly({
      seed,
      anchorIso,
      out: dataPath,
      force,
      masterOnly,
      components: components ?? seedComponents({ fs }),
      buildPlan,
      fs,
      log,
    }),
  );
  const text = await readFile(dataPath, 'utf8');
  const credentials = JSON.parse(await readFile(credentialsPath, 'utf8'));
  return { dir: storeDir, dataPath, credentialsPath, text, document: JSON.parse(text), credentials, cleanup };
}

/**
 * Runs `node scripts/seed/generate.mjs <args>` from the repository root and
 * resolves to `{ code, stdout, stderr }` whatever the exit code.
 * @param {string[]} args
 * @param {Record<string, string | undefined>} [envOverrides]
 */
export function runSeedCli(args, envOverrides = {}) {
  return new Promise((resolvePromise) => {
    execFile(
      process.execPath,
      [GENERATE_SCRIPT, ...args],
      { cwd: REPO_ROOT, env: seedChildEnv(envOverrides), timeout: CLI_TIMEOUT_MS, windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0;
        resolvePromise({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
      },
    );
  });
}

// --- cached default stores -------------------------------------------------------------------

const HASHED_ROOTS = Object.freeze(['scripts/seed', 'server', 'src/domain']);
const SKIPPED_PATHS = Object.freeze(['server/store', 'server/archive', 'server/data.json', 'server/test-users.json']);
const HASHED_FILE_RE = /\.(?:c|m)?js$|\.json$/;

async function listSourceFiles(root) {
  let entries;
  try {
    entries = await readdir(join(REPO_ROOT, root), { recursive: true, withFileTypes: true });
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
  return entries
    .filter((entry) => entry.isFile() && HASHED_FILE_RE.test(entry.name))
    .map((entry) => relative(REPO_ROOT, join(entry.parentPath ?? entry.path, entry.name)).split(sep).join('/'))
    .filter((path) => !path.includes('/node_modules/') && !SKIPPED_PATHS.some((skip) => path === skip || path.startsWith(`${skip}/`)))
    .sort();
}

let sourceHashPromise = null;

/** A sha256 over the paths and bytes of the seed's source files (scripts/seed, server, src/domain). */
export function seedSourceHash() {
  if (!sourceHashPromise) {
    sourceHashPromise = (async () => {
      const hash = createHash('sha256');
      for (const root of HASHED_ROOTS) {
        for (const path of await listSourceFiles(root)) {
          hash.update(path);
          hash.update('\0');
          hash.update(await readFile(join(REPO_ROOT, path)));
          hash.update('\0');
        }
      }
      return hash.digest('hex').slice(0, 32);
    })();
  }
  return sourceHashPromise;
}

async function hasSeedFiles(dir) {
  try {
    await access(join(dir, 'data.json'));
    await access(join(dir, 'credentials.json'));
    return true;
  } catch {
    return false;
  }
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

async function publishSeed(kind) {
  const hash = await seedSourceHash();
  const root = join(tmpdir(), 'groundline-seed-cache', hash);
  const target = join(root, kind);
  if (!(await hasSeedFiles(target))) {
    await mkdir(root, { recursive: true });
    const staging = await mkdtemp(join(root, `.staging-${kind}-${process.pid}-`));
    try {
      await runSeed({ masterOnly: kind === 'master', dir: staging });
      try {
        await rename(staging, target);
      } catch (error) {
        // Another worker published first; its store is complete once visible.
        if (!(await hasSeedFiles(target))) throw error;
      }
    } finally {
      await removeWithRetry(staging);
    }
  }
  const dataPath = join(target, 'data.json');
  const credentialsPath = join(target, 'credentials.json');
  const text = await readFile(dataPath, 'utf8');
  const credentialsText = await readFile(credentialsPath, 'utf8');
  return deepFreeze({
    dir: target,
    dataPath,
    credentialsPath,
    text,
    credentialsText,
    document: JSON.parse(text),
    credentials: JSON.parse(credentialsText),
  });
}

const cached = new Map();

function cachedSeed(kind) {
  if (!cached.has(kind)) {
    const promise = publishSeed(kind);
    promise.catch(() => cached.delete(kind));
    cached.set(kind, promise);
  }
  return cached.get(kind);
}

/**
 * The default master-only store (`--master-only`, default seed and anchor),
 * generated once per source hash. Deep-frozen; never write into its `dir`.
 * @returns {Promise<{ dir: string, dataPath: string, credentialsPath: string, text: string, credentialsText: string, document: object, credentials: object }>}
 */
export function masterSeed() {
  return cachedSeed('master');
}

/**
 * The default full store (the whole plan, default seed and anchor),
 * generated once per source hash. Deep-frozen; never write into its `dir`.
 * @returns {Promise<{ dir: string, dataPath: string, credentialsPath: string, text: string, credentialsText: string, document: object, credentials: object }>}
 */
export function fullSeed() {
  return cachedSeed('full');
}

// --- reviewed master data --------------------------------------------------------------------

function findUserList(value) {
  if (Array.isArray(value)) {
    if (value.length > 0 && value.every((item) => item && typeof item === 'object' && typeof item.email === 'string')) return value;
    for (const item of value) {
      const found = findUserList(item);
      if (found) return found;
    }
    return null;
  }
  if (value && typeof value === 'object') {
    if (Array.isArray(value.users)) return value.users;
    for (const item of Object.values(value)) {
      const found = findUserList(item);
      if (found) return found;
    }
  }
  return null;
}

/**
 * The archived bcrypt hash of each account in the committed
 * haven-config.json, keyed by lower-case email. The hash is the account's
 * string field holding a bcrypt cost-10 hash (`$2b$10$` or `$2a$10$`).
 * @returns {Promise<Map<string, string>>}
 */
export async function havenConfigHashes() {
  const config = JSON.parse(await readFile(HAVEN_CONFIG_PATH, 'utf8'));
  const users = findUserList(config) ?? [];
  const hashes = new Map();
  for (const user of users) {
    const hash = Object.values(user).find((v) => typeof v === 'string' && /^\$2[ab]\$10\$/.test(v));
    if (hash) hashes.set(user.email.toLowerCase(), hash);
  }
  return hashes;
}

// --- probe component -------------------------------------------------------------------------

/** The key, owner and validation code of the seed probe component. */
export const SEED_PROBE_KEY = 'seedprobe';
export const SEED_PROBE_OWNER = 'SEEDPROBE';
export const SEED_PROBE_CODE = 'TEST_SEED_PROBE';

/**
 * A test component that registers one validation check. Each call of the
 * check runs `onCheck(document, context)` (when given) and pushes what it
 * returns to `observations`, then returns copies of `findings`.
 * @param {{ key?: string, code?: string, startupSeverity?: 'blocking' | 'warning', findings?: object[], onCheck?: Function }} [options]
 * @returns {{ key: string, register: (platform: object) => void, observations: unknown[] }}
 */
export function seedProbeComponent({ key = SEED_PROBE_KEY, code = SEED_PROBE_CODE, startupSeverity = 'warning', findings = [], onCheck = null } = {}) {
  const observations = [];
  return {
    key,
    observations,
    register(platform) {
      platform.validation({
        code,
        owner: SEED_PROBE_OWNER,
        startupSeverity,
        async check(document, context) {
          observations.push(onCheck ? await onCheck(document, context) : null);
          return findings.map((finding) => ({ ...finding }));
        },
      });
    },
  };
}
