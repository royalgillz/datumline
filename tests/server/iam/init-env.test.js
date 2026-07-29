// @vitest-environment node
// `npm run iam:init-env` (sub-slice 2b; identity-access design: Sessions >
// Configuration, Code modules `scripts/iam-init-env.mjs`).
//
// The script writes a random GL_SESSION_SECRET of at least 32 random bytes
// to `.env`, the gitignored file the server reads its secret from, so the
// server's refusal message (IAM-CONFIG-002) can point at one command.
//
// Module contracts this file relies on (identity-access design, Code modules), each read in one place:
//   - scripts/iam-init-env.mjs exports initEnv({ envPath }), which writes to
//     the .env file at envPath (sync or async; this file awaits it) and
//     runs nothing on import;
//   - the secret line is `GL_SESSION_SECRET=<value>`, the value hex or
//     base64/base64url text that decodes to 32 or more bytes;
//   - other lines of an existing .env are kept unchanged.
// Test data only: no record holds PHI.

import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { loadIamConfig } from '../../../server/iam/config.js';
import { initEnv } from '../../../scripts/iam-init-env.mjs';

import { removeWithRetry } from '../../helpers/server/temp-store.js';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SECRET_LINE_RE = /^GL_SESSION_SECRET=(.*)$/gm;

const dirs = [];

async function tempEnvPath() {
  const dir = await mkdtemp(join(tmpdir(), 'groundline-init-env-'));
  dirs.push(dir);
  return join(dir, '.env');
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => removeWithRetry(dir)));
});

function secretLines(text) {
  return [...text.matchAll(SECRET_LINE_RE)].map((m) => m[1].trim());
}

/** Bytes of entropy carried by the secret text: hex, else base64 or base64url. */
function decodedBytes(value) {
  if (/^[0-9a-f]+$/i.test(value) && value.length % 2 === 0) return value.length / 2;
  expect(value).toMatch(/^[A-Za-z0-9+/_-]+={0,2}$/);
  return Buffer.from(value, 'base64url').length;
}

describe('iam:init-env', () => {
  // @spec IAM-CONFIG-006
  it('creates .env with one GL_SESSION_SECRET of 32 or more random bytes that the server accepts', async () => {
    const envPath = await tempEnvPath();
    await initEnv({ envPath });
    const text = await readFile(envPath, 'utf8');
    const secrets = secretLines(text);
    expect(secrets).toHaveLength(1);
    const [secret] = secrets;
    expect(secret).not.toContain(',');
    expect(decodedBytes(secret)).toBeGreaterThanOrEqual(32);
    expect(Buffer.byteLength(secret, 'utf8')).toBeGreaterThanOrEqual(32);
    expect(loadIamConfig({ GL_SESSION_SECRET: secret }).sessionSecrets).toEqual([secret]);
  });

  // @spec IAM-CONFIG-006
  it('writes a different random secret on each run', async () => {
    const first = await tempEnvPath();
    const second = await tempEnvPath();
    await initEnv({ envPath: first });
    await initEnv({ envPath: second });
    const [a] = secretLines(await readFile(first, 'utf8'));
    const [b] = secretLines(await readFile(second, 'utf8'));
    expect(a).toBeTruthy();
    expect(b).toBeTruthy();
    expect(a).not.toBe(b);
  });

  // @spec IAM-CONFIG-006
  it('keeps the other lines of an existing .env and adds the secret once', async () => {
    const envPath = await tempEnvPath();
    const existing = ['# Groundline local settings', 'GL_PORT=3101', 'GL_ENVIRONMENT_NAME=Pilot test'].join('\n') + '\n';
    await writeFile(envPath, existing, 'utf8');
    await initEnv({ envPath });
    const text = await readFile(envPath, 'utf8');
    expect(text).toContain('# Groundline local settings\n');
    expect(text).toContain('GL_PORT=3101\n');
    expect(text).toContain('GL_ENVIRONMENT_NAME=Pilot test\n');
    const secrets = secretLines(text);
    expect(secrets).toHaveLength(1);
    expect(decodedBytes(secrets[0])).toBeGreaterThanOrEqual(32);
  });

  // @spec IAM-CONFIG-006
  it('is wired as npm run iam:init-env', async () => {
    const pkg = JSON.parse(await readFile(join(REPO_ROOT, 'package.json'), 'utf8'));
    expect(pkg.scripts['iam:init-env']).toMatch(/^node scripts\/iam-init-env\.mjs(\s|$)/);
  });

  // @spec IAM-CONFIG-006
  it('writes to a file that version control ignores', async () => {
    const lines = (await readFile(join(REPO_ROOT, '.gitignore'), 'utf8')).split(/\r?\n/).map((l) => l.trim());
    expect(lines).toContain('.env');
  });
});
