// `npm run iam:init-env` (identity-access design: Sessions > Configuration;
// Code modules `scripts/iam-init-env.mjs`).
//
// Writes a random GL_SESSION_SECRET of 48 random bytes (base64url text) to
// `.env`, the gitignored file the server reads its secret from, so the
// server's refusal message for a missing secret (IAM-CONFIG-002) can point at
// one command. Other lines of an existing `.env` are kept unchanged; an
// existing GL_SESSION_SECRET line is replaced, so the file holds the secret
// once.
//
// `initEnv({ envPath })` is the testable entry; importing the module runs
// nothing. Run directly, the script writes `<repository root>/.env` and
// prints where it wrote, never the secret itself.
// @spec IAM-CONFIG-006

import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Random bytes in a new secret: above the 32-byte minimum (IAM-CONFIG-003). */
export const SECRET_BYTES = 48;

const SECRET_LINE_RE = /^\s*GL_SESSION_SECRET\s*=.*$/;

/** A new random session secret as base64url text. */
export function newSessionSecret() {
  return randomBytes(SECRET_BYTES).toString('base64url');
}

/**
 * Writes a new GL_SESSION_SECRET to the .env file at `envPath`, keeping every
 * other line. Resolves to { envPath, replaced } where `replaced` says whether
 * an earlier secret line was replaced.
 * @param {{ envPath: string }} options
 */
// @spec IAM-CONFIG-006
export async function initEnv({ envPath } = {}) {
  if (typeof envPath !== 'string' || envPath.length === 0) throw new TypeError('initEnv needs { envPath }.');
  let existing = '';
  try {
    existing = await readFile(envPath, 'utf8');
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  const newline = existing.includes('\r\n') ? '\r\n' : '\n';
  const lines = existing.length > 0 ? existing.split(/\r?\n/) : [];
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  const kept = lines.filter((line) => !SECRET_LINE_RE.test(line));
  const replaced = kept.length !== lines.length;
  kept.push(`GL_SESSION_SECRET=${newSessionSecret()}`);
  await writeFile(envPath, `${kept.join(newline)}${newline}`, 'utf8');
  return { envPath, replaced };
}

function isMain() {
  const invoked = process.argv[1];
  if (!invoked) return false;
  return resolve(invoked) === fileURLToPath(import.meta.url);
}

if (isMain()) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const envPath = join(root, '.env');
  initEnv({ envPath })
    .then(({ replaced }) => {
      const verb = replaced ? 'Replaced' : 'Wrote';
      process.stdout.write(`${verb} GL_SESSION_SECRET in ${envPath}. Every signed-in browser signs in again after the server restarts.\n`);
    })
    .catch((error) => {
      process.stderr.write(`Could not write ${envPath}: ${error.message}\n`);
      process.exitCode = 1;
    });
}
