// Runs `npm run build:app` once per Playwright run and shares dist-web/ with
// every spec that inspects the production build (areas 1 and 6).
//
// Playwright workers are separate processes started by one runner process, so
// the runner's pid (process.ppid in a worker) identifies the run. The first
// worker to create the lock directory builds; the others wait for its result.
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const DIST_DIR = path.join(REPO_ROOT, 'dist-web');

const BUILD_TIMEOUT_MS = 240_000;

function runDir() {
  const dir = path.join(os.tmpdir(), `groundline-build-app-${process.ppid}`);
  return { lock: `${dir}.lock`, result: `${dir}.json` };
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function build() {
  try {
    const output = execSync('npm run build:app', { cwd: REPO_ROOT, encoding: 'utf8', stdio: 'pipe', timeout: BUILD_TIMEOUT_MS });
    return { ok: true, output };
  } catch (error) {
    return { ok: false, output: `${error.stdout ?? ''}\n${error.stderr ?? ''}\n${error.message}` };
  }
}

// Returns { ok, output, distDir }. Throws only on a wait timeout.
export function ensureAppBuild() {
  const { lock, result } = runDir();
  let owner = false;
  try {
    mkdirSync(lock);
    owner = true;
  } catch {
    owner = false;
  }
  if (owner) {
    const outcome = build();
    writeFileSync(result, JSON.stringify(outcome));
    return { ...outcome, distDir: DIST_DIR };
  }
  const deadline = Date.now() + BUILD_TIMEOUT_MS + 30_000;
  while (!existsSync(result)) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for npm run build:app in another worker');
    sleep(500);
  }
  return { ...JSON.parse(readFileSync(result, 'utf8')), distDir: DIST_DIR };
}

export function readDist(rel) {
  return readFileSync(path.join(DIST_DIR, rel), 'utf8');
}

export function distFiles() {
  const out = [];
  const walk = (dir) => {
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir)) {
      const abs = path.join(dir, name);
      if (statSync(abs).isDirectory()) walk(abs);
      else out.push(path.relative(DIST_DIR, abs).split(path.sep).join('/'));
    }
  };
  walk(DIST_DIR);
  return out;
}
