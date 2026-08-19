// @vitest-environment node
// The switch from the V1.103 app (data-platform design, Building Alongside
// and Switching Over: Two apps side by side, Switch gate and switch).
//
//   - none of the V1.103 files and folders the switch deletes exists
//     (DATA-BUILD-005, DATA-BUILD-016);
//   - `npm run dev` starts the Groundline app, no V1.103 script is left, and
//     START-HERE.txt tells a fresh reader how to create the secret and the
//     store, start the app and sign in (DATA-BUILD-017);
//   - the Groundline ports stay 3101 and 5174 (DATA-BUILD-018);
//   - the archive under server/archive/ stays, byte for byte the V1.103
//     store and test accounts it copied (DATA-BUILD-019).
//
// Test data only: the accounts named are the fictional ones in START-HERE.txt.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { loadConfig } from '../../../server/config.js';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/** The V1.103 files and folders the switch deletes (DATA-BUILD-016). */
const V1103_PATHS = Object.freeze([
  'server/index.cjs',
  'server/data.json',
  'server/test-users.json',
  'scripts/hash-users.cjs',
  'index.html',
  'vite.config.js',
  'src/main.jsx',
  'src/App.jsx',
  'src/lib',
  'src/components',
]);

/** SHA-256 of the archive files: the V1.103 store and test accounts as they were at the switch. */
const ARCHIVE_SHA256 = Object.freeze({
  'server/archive/data-v1.103.json': 'cfa816336a1236d23426e046b739a21fbf5ef76f43dd69b25552b6fb7575525c',
  'server/archive/test-users-v1.103.json': '3b073480870155d00fcd62f0104a6ccd7b03059123de9a5e5e164a89b280bac7',
});

const GROUNDLINE_DEV = 'concurrently -k -n server,client "node --env-file-if-exists=.env server/main.js" "vite --config vite.web.config.js"';
const V1103_SCRIPTS = ['client', 'server', 'build', 'setup', 'dev:app'];

const read = (rel) => readFileSync(join(REPO_ROOT, rel), 'utf8');
const pkg = () => JSON.parse(read('package.json'));

describe('the V1.103 app is gone', () => {
  // @spec DATA-BUILD-005, DATA-BUILD-016
  it('holds none of the V1.103 files and folders', () => {
    expect(V1103_PATHS.filter((rel) => existsSync(join(REPO_ROOT, rel)))).toEqual([]);
  });

  // @spec DATA-BUILD-019
  it('keeps the archive of the V1.103 store and test accounts byte for byte', () => {
    for (const [rel, expected] of Object.entries(ARCHIVE_SHA256)) {
      expect(existsSync(join(REPO_ROOT, rel)), rel).toBe(true);
      expect(createHash('sha256').update(readFileSync(join(REPO_ROOT, rel))).digest('hex'), rel).toBe(expected);
    }
  });
});

describe('npm run dev starts the Groundline app', () => {
  // @spec DATA-BUILD-017, DATA-BUILD-003
  it('runs the Groundline server with .env loaded and the Groundline Vite config, and keeps no V1.103 script', () => {
    const { scripts } = pkg();
    expect(scripts.dev).toBe(GROUNDLINE_DEV);
    for (const name of V1103_SCRIPTS) expect(scripts[name], `scripts.${name}`).toBeUndefined();
    expect(Object.values(scripts).filter((command) => /index\.cjs|hash-users|vite\.config\.js|(^|\s)vite(\s*$|\s+build\s*$)/.test(command))).toEqual([]);
  });

  // @spec DATA-BUILD-017
  it('START-HERE.txt tells a fresh reader how to create the secret and the store, start the app and sign in', () => {
    const text = read('START-HERE.txt');
    const order = ['npm install', 'npm run iam:init-env', 'npm run seed', 'npm run dev', 'http://localhost:5174'].map((step) => [step, text.indexOf(step)]);
    for (const [step, at] of order) expect(at, step).toBeGreaterThanOrEqual(0);
    expect(order.map(([, at]) => at)).toEqual([...order.map(([, at]) => at)].sort((a, b) => a - b));
    for (const login of ['admin@test.local', 'qas@test.local', 'qalead@test.local', 'operations@test.local', 'opslead@test.local', 'director@test.local']) expect(text).toContain(login);
    for (const stale of ['5173', '3001', 'npm run setup', 'dev:app', 'server\\data.json', 'server/data.json']) expect(text, stale).not.toContain(stale);
  });
});

describe('the Groundline ports stay', () => {
  // @spec DATA-BUILD-018
  it('serves the API on 127.0.0.1:3101 and the client on 5174, proxying /api to 3101, and tests against both', async () => {
    const config = loadConfig({ GL_DATA_PATH: join(REPO_ROOT, '.e2e-store', 'sw', 'data.json') });
    expect(config.host).toBe('127.0.0.1');
    expect(config.port).toBe(3101);
    // The resolved Vite config with no port in the environment (GL_WEB_PORT and GL_PORT only move a scratch run, DATA-BUILD-028).
    const vite = (await import('../../../vite.web.config.js')).default;
    expect(vite.server.port).toBe(5174);
    expect(vite.server.strictPort).toBe(true);
    expect(vite.server.proxy['/api'].target).toBe('http://127.0.0.1:3101');
    const playwright = read('playwright.config.js');
    expect(playwright).toContain("baseURL: 'http://localhost:5174'");
    expect(playwright).toContain("url: 'http://127.0.0.1:3101/api/health'");
  });
});
