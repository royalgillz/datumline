// @vitest-environment node
// The dev smoke check (data-platform design, Building Alongside and Switching
// Over, Two apps side by side: every dependency or script change to
// package.json keeps `npm run dev` working).
//
// Two parts:
//
//   1. Static checks that always run: `npm run dev` is the Groundline command,
//      and every package it starts (concurrently, Vite and the plugins of
//      vite.web.config.js, the server's Express and the React client) is
//      declared with an exact version and installed.
//   2. The smoke run, in every Vitest run, on the scratch ports 3190 (API) and
//      5190 (Vite), so it never meets a developer's app or a Playwright run on
//      3101 and 5174: it seeds a master-only scratch store in a temporary
//      folder, starts the unchanged `npm run dev` with GL_PORT and GL_WEB_PORT
//      naming the scratch ports (the server and vite.web.config.js read them,
//      DATA-BUILD-028), GL_ALLOWED_ORIGINS the scratch Vite origin,
//      GL_DATA_PATH on that store and a throwaway GL_SESSION_SECRET (values in
//      the environment win over .env), waits for both ports, loads the sign-in page HTML, checks that Vite
//      serves its module entry and every module the entry imports, reads
//      GET /api/health through the Vite proxy, then stops the app and checks
//      that the developer's own store, if there is one, was not touched.
//      Alone: npx vitest run tests/server/build/dev-smoke.test.js
//      The run refuses to start, naming the port, while 3190 or 5190 answers.
//
// Contracts assumed (one place each):
//   - Vite answers a module it cannot transform, or one whose import cannot be
//     resolved, with a non-200 status, and may answer 504 for a dependency it
//     is still optimizing (retried below);
//   - GET /api/health answers 200 with `status` "ok" or "degraded" on a valid
//     store (data-platform design, System Health).
// Test data only: the scratch store is a synthetic master-only seed.

import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const API_PORT = 3190;
const CLIENT_PORT = 5190;
const HOSTS = ['127.0.0.1', 'localhost', '[::1]'];
const START_LIMIT_MS = 120000;

const GROUNDLINE_DEV = 'concurrently -k -n server,client "node --env-file-if-exists=.env server/main.js" "vite --config vite.web.config.js"';

/** Packages `npm run dev` starts, and where package.json declares them. */
const DEV_PACKAGES = Object.freeze({
  dependencies: ['express', 'react', 'react-dom'],
  devDependencies: ['concurrently', 'vite', '@vitejs/plugin-react', '@tailwindcss/vite', 'tailwindcss'],
});

// ---------------------------------------------------------------------------
// Local helpers

function readPackageJson() {
  return JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
}

const sha256OfFile = (path) => (existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex') : null);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** GET on the first host that answers; resolves to null when none does. */
async function fetchOnAnyHost(port, path, { timeoutMs = 2000 } = {}) {
  for (const host of HOSTS) {
    try {
      const res = await fetch(`http://${host}:${port}${path}`, { signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' });
      const text = await res.text();
      return { status: res.status, contentType: res.headers.get('content-type') ?? '', text, host };
    } catch {
      // try the next host
    }
  }
  return null;
}

async function waitForPort(port, path, output) {
  const until = Date.now() + START_LIMIT_MS;
  while (Date.now() < until) {
    const res = await fetchOnAnyHost(port, path, { timeoutMs: 1000 });
    if (res) return res;
    if (output.exited) break;
    await sleep(250);
  }
  throw new Error(`Port ${port} did not answer within ${START_LIMIT_MS} ms. Output of npm run dev:\n${output.tail()}`);
}

/** GET a Vite module, retrying while Vite is still optimizing dependencies. */
async function fetchModule(path) {
  let res = null;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    res = await fetchOnAnyHost(CLIENT_PORT, path, { timeoutMs: 15000 });
    if (res && res.status !== 504) return res;
    await sleep(500);
  }
  return res;
}

/** Root-relative module URLs a Vite-transformed module imports. */
function importedUrls(code) {
  const urls = new Set();
  const patterns = [/\bfrom\s*["'](\/[^"']+)["']/g, /\bimport\s*["'](\/[^"']+)["']/g, /\bimport\s*\(\s*["'](\/[^"']+)["']\s*\)/g];
  for (const re of patterns) for (const m of code.matchAll(re)) urls.add(m[1]);
  return [...urls];
}

function captureOutput(child) {
  let buffer = '';
  const output = { exited: false, tail: () => buffer.slice(-4000) };
  const append = (chunk) => {
    buffer = (buffer + chunk.toString('utf8')).slice(-20000);
  };
  child.stdout.on('data', append);
  child.stderr.on('data', append);
  child.on('exit', () => {
    output.exited = true;
  });
  return output;
}

/** A person's shell environment plus the scratch ports, the scratch store and a throwaway secret. */
function devEnv(dataPath) {
  const env = {
    ...process.env,
    BROWSER: 'none',
    FORCE_COLOR: '0',
    GL_PORT: String(API_PORT),
    GL_WEB_PORT: String(CLIENT_PORT),
    GL_ALLOWED_ORIGINS: `http://localhost:${CLIENT_PORT}`,
    GL_DATA_PATH: dataPath,
    GL_SESSION_SECRET: randomBytes(48).toString('base64url'),
  };
  for (const key of Object.keys(env)) if (key === 'NODE_ENV' || key === 'TEST' || key.startsWith('VITEST')) delete env[key];
  return env;
}

function seedScratchStore(dataPath, env) {
  const seeded = spawnSync(process.execPath, ['scripts/seed/generate.mjs', '--out', dataPath, '--master-only'], { cwd: REPO_ROOT, env, encoding: 'utf8', windowsHide: true, timeout: 120000 });
  if (seeded.status !== 0) throw new Error(`The scratch seed failed:\n${seeded.stdout}\n${seeded.stderr}`);
}

function startDev(env) {
  const options = { cwd: REPO_ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true };
  // On Windows npm is a .cmd file, which Node starts only through a shell.
  if (process.platform === 'win32') return spawn('npm run dev', { ...options, shell: true });
  return spawn('npm', ['run', 'dev'], { ...options, detached: true });
}

async function stopTree(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((r) => child.once('exit', r));
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
  else {
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      child.kill('SIGTERM');
    }
  }
  await Promise.race([exited, sleep(10000)]);
}

async function waitUntilFree(port) {
  const until = Date.now() + 15000;
  while (Date.now() < until) {
    if (!(await fetchOnAnyHost(port, '/', { timeoutMs: 500 }))) return;
    await sleep(250);
  }
}

// ---------------------------------------------------------------------------

describe('package.json keeps npm run dev working', () => {
  // @spec DATA-BUILD-007, DATA-BUILD-003
  it('makes npm run dev start the Groundline server with .env loaded and the Groundline Vite config', () => {
    expect(readPackageJson().scripts.dev).toBe(GROUNDLINE_DEV);
  });

  // @spec DATA-BUILD-007
  it('declares with an exact version and installs every package npm run dev starts', () => {
    const pkg = readPackageJson();
    for (const [section, names] of Object.entries(DEV_PACKAGES)) {
      for (const name of names) {
        expect(pkg[section]?.[name], `${section}.${name}`).toMatch(/^\d+\.\d+\.\d+$/);
        expect(existsSync(join(REPO_ROOT, 'node_modules', ...name.split('/'), 'package.json')), `${name} installed`).toBe(true);
      }
    }
  });
});

describe('npm run dev smoke run', () => {
  // @spec DATA-BUILD-007, DATA-BUILD-028
  it(
    'starts the Groundline app on the scratch ports 3190 and 5190 over a scratch store and loads its sign-in page',
    async () => {
      for (const port of [API_PORT, CLIENT_PORT]) {
        const busy = await fetchOnAnyHost(port, '/', { timeoutMs: 1000 });
        if (busy) throw new Error(`Port ${port} is already in use. Stop whatever answers there (another dev smoke run?), then run the smoke check again.`);
      }
      const ownStore = join(REPO_ROOT, 'server', 'store', 'data.json');
      const ownStoreBefore = sha256OfFile(ownStore);
      const dir = mkdtempSync(join(tmpdir(), 'groundline-dev-smoke-'));
      const dataPath = join(dir, 'data.json');
      const env = devEnv(dataPath);
      seedScratchStore(dataPath, env);

      const child = startDev(env);
      const output = captureOutput(child);
      try {
        const health = await waitForPort(API_PORT, '/api/health', output);
        expect(health.status, health.text).toBe(200);
        expect(['ok', 'degraded']).toContain(JSON.parse(health.text).status);

        const page = await waitForPort(CLIENT_PORT, '/', output);
        expect(page.status).toBe(200);
        expect(page.contentType).toMatch(/text\/html/);
        expect(page.text).toContain('<title>Groundline</title>');
        expect(page.text).toMatch(/<div id=['"]root['"]><\/div>/);
        expect(page.text).toMatch(/src=['"]\/src\/app\/main\.jsx['"]/);

        const main = await fetchModule('/src/app/main.jsx');
        expect(main?.status, `GET /src/app/main.jsx\n${main?.text?.slice(0, 2000)}`).toBe(200);
        expect(main.contentType).toMatch(/javascript/);
        expect(main.text).toContain('createRoot');

        const imports = importedUrls(main.text);
        expect(imports.length).toBeGreaterThanOrEqual(3);
        const broken = [];
        for (const url of imports) {
          const res = await fetchModule(url);
          if (!res || res.status !== 200) broken.push(`${url}: ${res ? res.status : 'no answer'}`);
        }
        expect(broken).toEqual([]);

        // The sign-in page calls /api on its own origin; Vite proxies it to the scratch API port.
        const proxied = await fetchOnAnyHost(CLIENT_PORT, '/api/health');
        expect(proxied?.status).toBe(200);
        expect(JSON.parse(proxied.text).status).toBe(JSON.parse(health.text).status);
      } finally {
        await stopTree(child);
        await waitUntilFree(API_PORT);
        await waitUntilFree(CLIENT_PORT);
        rmSync(dir, { recursive: true, force: true });
      }
      expect(sha256OfFile(ownStore)).toBe(ownStoreBefore);
    },
    300000,
  );
});
