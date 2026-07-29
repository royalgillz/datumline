// @vitest-environment node
// Server configuration (sub-slice 2a; data-platform design: Module Map
// `server/config.js`, Building Alongside and Switching Over, Startup
// validation and unavailable mode).
//
// loadConfig(env) returns a frozen Config with host, port, dataPath, storeDir,
// backupIntervalMin, backupKeep, jobsEnabled, allowedOrigins, clockOffsetMs,
// clockFrozenIso, appVersion and nodeEnv. Until the switch the Groundline
// server listens on 127.0.0.1:3101, and its store lives in server/store/,
// never at the V1.103 store server/data.json or in the archive.
//
// Module contracts this file relies on (data-platform design, Module Map), each read in one place:
//   - loadConfig reads only the env object it is given, and an empty object
//     yields every default;
//   - dataPath and storeDir may be absolute or relative to the repository
//     root (resolvedFromRoot below accepts both);
//   - GL_ALLOWED_ORIGINS is a comma-separated list, and allowedOrigins is an
//     array of origin strings;
//   - a refusal is a thrown Error (synchronous), raised by loadConfig itself.
// Test data only: no record holds PHI.

import { existsSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { loadConfig } from '../../server/config.js';
import { expectDeepFrozen, expectNoEmDash } from '../helpers/server/assertions.js';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const V1103_STORE = join(REPO_ROOT, 'server', 'data.json');
const GROUNDLINE_STORE = join(REPO_ROOT, 'server', 'store', 'data.json');
const ARCHIVE_DIR = join(REPO_ROOT, 'server', 'archive');

const CONFIG_KEYS = [
  'allowedOrigins',
  'appVersion',
  'backupIntervalMin',
  'backupKeep',
  'clockFrozenIso',
  'clockOffsetMs',
  'dataPath',
  'host',
  'jobsEnabled',
  'nodeEnv',
  'port',
  'storeDir',
];

const DEFAULT_ORIGINS = ['http://localhost:5174', 'http://127.0.0.1:5174', 'http://localhost:3101', 'http://127.0.0.1:3101'];

function resolvedFromRoot(path) {
  return resolve(REPO_ROOT, path);
}

/** A path in the OS temp directory for a store that is never opened. */
function scratchStorePath(name = 'data.json') {
  return join(tmpdir(), 'groundline-config-test', name);
}

function refusalOf(env) {
  try {
    loadConfig(env);
  } catch (error) {
    return error;
  }
  throw new Error(`Expected loadConfig to refuse GL_DATA_PATH=${env.GL_DATA_PATH}.`);
}

/** A cheap fingerprint of server/: names, sizes and modification times. */
function serverDirFingerprint() {
  const dir = join(REPO_ROOT, 'server');
  return readdirSync(dir)
    .sort()
    .map((name) => {
      const st = statSync(join(dir, name));
      return `${name}:${st.isDirectory() ? 'dir' : st.size}:${st.isDirectory() ? '' : st.mtimeMs}`;
    });
}

describe('defaults', () => {
  // @spec DATA-BUILD-001, DATA-API-028
  it('listens on 127.0.0.1:3101 when GL_HOST and GL_PORT are not set', () => {
    const config = loadConfig({});
    expect(config.host).toBe('127.0.0.1');
    expect(config.port).toBe(3101);
  });

  // @spec DATA-BUILD-001
  it('keeps 127.0.0.1:3101 when only unrelated variables are set', () => {
    const config = loadConfig({ NODE_ENV: 'development', GL_JOBS: 'off', GL_BACKUP_KEEP: '7' });
    expect(config.host).toBe('127.0.0.1');
    expect(config.port).toBe(3101);
    expect(config.port).not.toBe(3001);
  });

  // @spec DATA-STORE-001, DATA-SEAM-003
  it('stores data at server/store/data.json and derives storeDir from it', () => {
    const config = loadConfig({});
    expect(resolvedFromRoot(config.dataPath)).toBe(GROUNDLINE_STORE);
    expect(resolvedFromRoot(config.storeDir)).toBe(dirname(GROUNDLINE_STORE));
  });

  // @spec DATA-API-027
  it('allows the Groundline Vite and API origins on localhost and 127.0.0.1 by default', () => {
    const config = loadConfig({});
    expect([...config.allowedOrigins].sort()).toEqual([...DEFAULT_ORIGINS].sort());
  });

  // @spec DATA-BACKUP-003, DATA-BACKUP-008, DATA-JOB-015
  it('defaults to a 10 minute backup interval, 50 rolling backups and scheduled jobs', () => {
    const config = loadConfig({});
    expect(config.backupIntervalMin).toBe(10);
    expect(config.backupKeep).toBe(50);
    expect(config.jobsEnabled).toBe(true);
  });

  // @spec DATA-SEAM-001
  it('returns every Config key named in the Module Map', () => {
    const config = loadConfig({});
    for (const key of CONFIG_KEYS) expect(config, `config.${key}`).toHaveProperty(key);
    expect(typeof config.appVersion).toBe('string');
    expect(config.appVersion.length).toBeGreaterThan(0);
  });
});

describe('environment overrides', () => {
  // @spec DATA-API-028, DATA-SEAM-001
  it('reads GL_HOST and GL_PORT, with port 0 kept as 0 for an ephemeral port', () => {
    expect(loadConfig({ GL_HOST: '127.0.0.2', GL_PORT: '4123' })).toMatchObject({ host: '127.0.0.2', port: 4123 });
    const ephemeral = loadConfig({ GL_PORT: '0' });
    expect(ephemeral.port).toBe(0);
    expect(typeof ephemeral.port).toBe('number');
  });

  // @spec DATA-SEAM-003
  it('reads GL_DATA_PATH and derives storeDir from its directory', () => {
    const dataPath = scratchStorePath();
    const config = loadConfig({ GL_DATA_PATH: dataPath });
    expect(resolvedFromRoot(config.dataPath)).toBe(dataPath);
    expect(resolvedFromRoot(config.storeDir)).toBe(dirname(dataPath));
  });

  // @spec DATA-JOB-015
  it('turns scheduling off with GL_JOBS=off', () => {
    expect(loadConfig({ GL_JOBS: 'off' }).jobsEnabled).toBe(false);
  });

  // @spec DATA-BACKUP-003, DATA-BACKUP-008
  it('reads GL_BACKUP_INTERVAL_MIN and GL_BACKUP_KEEP as numbers', () => {
    const config = loadConfig({ GL_BACKUP_INTERVAL_MIN: '5', GL_BACKUP_KEEP: '12' });
    expect(config.backupIntervalMin).toBe(5);
    expect(config.backupKeep).toBe(12);
  });

  // @spec DATA-API-027
  it('builds the origin allowlist from GL_ALLOWED_ORIGINS', () => {
    const config = loadConfig({ GL_ALLOWED_ORIGINS: 'http://localhost:5174,http://demo.test:8080' });
    expect([...config.allowedOrigins]).toEqual(['http://localhost:5174', 'http://demo.test:8080']);
  });

  // @spec DATA-SEAM-005
  it('carries NODE_ENV as nodeEnv', () => {
    expect(loadConfig({ NODE_ENV: 'test' }).nodeEnv).toBe('test');
    expect(loadConfig({ NODE_ENV: 'production' }).nodeEnv).toBe('production');
  });
});

describe('frozen config', () => {
  // @spec DATA-SEAM-001
  it('returns a deeply frozen object', () => {
    const config = loadConfig({ GL_ALLOWED_ORIGINS: 'http://localhost:5174' });
    expectDeepFrozen(config);
  });

  // @spec DATA-SEAM-001
  it('rejects assignment to a key or to the origin allowlist', () => {
    const config = loadConfig({});
    expect(() => {
      config.port = 3001;
    }).toThrow(TypeError);
    expect(() => {
      config.allowedOrigins.push('http://localhost:5173');
    }).toThrow(TypeError);
    expect(config.port).toBe(3101);
    expect(config.allowedOrigins).not.toContain('http://localhost:5173');
  });
});

describe('refused store paths', () => {
  // @spec DATA-START-001
  it.each([
    ['the V1.103 store, absolute', V1103_STORE],
    ['the V1.103 store, relative to the repository root', 'server/data.json'],
    ['the V1.103 store through a non-normalized path', join(REPO_ROOT, 'server', 'store', '..', 'data.json')],
    ['the archived V1.103 store', join(ARCHIVE_DIR, 'data-v1.103.json')],
    ['the archived V1.103 credentials', join(ARCHIVE_DIR, 'test-users-v1.103.json')],
    ['a nested file under server/archive', join(ARCHIVE_DIR, 'nested', 'copy.json')],
  ])('refuses %s with a thrown error and no em dash in the message', (_label, path) => {
    const error = refusalOf({ GL_DATA_PATH: path });
    expect(error).toBeInstanceOf(Error);
    expect(error.message.length).toBeGreaterThan(0);
    expectNoEmDash(error.message);
  });

  // @spec DATA-START-001
  it.runIf(process.platform === 'win32')('refuses the V1.103 store spelled with different letter case on Windows', () => {
    const error = refusalOf({ GL_DATA_PATH: join(REPO_ROOT, 'SERVER', 'Data.JSON') });
    expect(error).toBeInstanceOf(Error);
  });

  // @spec DATA-START-001
  it.each([
    ['a folder whose name only starts with archive', join(REPO_ROOT, 'server', 'archived', 'data.json')],
    ['a file whose name only starts with data.json', join(REPO_ROOT, 'server', 'store', 'data.json.copy')],
    ['the Groundline store', GROUNDLINE_STORE],
  ])('accepts %s', (_label, path) => {
    const config = loadConfig({ GL_DATA_PATH: path });
    expect(resolvedFromRoot(config.dataPath)).toBe(path);
  });

  // @spec DATA-START-001
  it('touches nothing under server/ when it refuses', () => {
    const before = serverDirFingerprint();
    refusalOf({ GL_DATA_PATH: V1103_STORE });
    refusalOf({ GL_DATA_PATH: join(ARCHIVE_DIR, 'data-v1.103.json') });
    expect(serverDirFingerprint()).toEqual(before);
    expect(existsSync(`${V1103_STORE}.lock`)).toBe(false);
    expect(existsSync(join(ARCHIVE_DIR, 'data-v1.103.json.lock'))).toBe(false);
  });
});
