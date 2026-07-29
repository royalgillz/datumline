// @vitest-environment node
// V1.103 smoke check (data-platform design: Building Alongside and Switching
// Over, Two apps side by side, isolation rules).
//
// Until the switch, every dependency or script change to package.json must
// keep `npm run dev` (the V1.103 app) working. Two parts:
//
//   1. Static checks that always run: the V1.103 scripts are unchanged and
//      every package the V1.103 server and client import is still declared
//      and installed.
//   2. The smoke run, opt-in because it starts the real V1.103 app on its
//      fixed ports 3001 and 5173: it spawns the unchanged `npm run dev`, waits
//      for both ports, loads the sign-in page HTML, checks that Vite serves the
//      page's module graph (src/main.jsx, src/App.jsx and every module they
//      import) and that the page's API answers through the Vite proxy, then
//      stops the app and checks that server/data.json was not touched.
//      Run it with every dependency or script change to package.json:
//
//        GL_SMOKE_V1103=1 npx vitest run tests/server/build/v1103-smoke.test.js
//
//      Stop any running V1.103 app first; the run refuses to start while port
//      3001 or 5173 is in use. A browser-rendered variant of this check would
//      need the Playwright configuration, which this check does not use.
//
// Contracts assumed (one place each):
//   - Vite answers a module it cannot transform, or one whose import cannot be
//     resolved, with a non-200 status, and may answer 504 for a dependency it
//     is still optimizing (retried below);
//   - the V1.103 server answers GET /api/state without a session with
//     401 { "error": "Please sign in." } (server/index.cjs).
// Test data only: no request signs in, so no V1.103 record is read or written.

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SMOKE_ENABLED = process.env.GL_SMOKE_V1103 === '1';
const API_PORT = 3001;
const CLIENT_PORT = 5173;
const HOSTS = ['localhost', '127.0.0.1', '[::1]'];
const START_LIMIT_MS = 60000;

/** The V1.103 scripts `npm run dev` depends on, as the V1.103 build defined them. */
const V1103_SCRIPTS = Object.freeze({
  dev: 'concurrently -k "npm:server" "npm:client"',
  client: 'vite',
  server: 'node server/index.cjs',
});

/** Packages the V1.103 app imports, and where package.json must declare them. */
const V1103_PACKAGES = Object.freeze({
  dependencies: ['express', 'express-session', 'bcryptjs', 'react', 'react-dom', 'framer-motion', 'lucide-react'],
  devDependencies: ['vite', '@vitejs/plugin-react', 'concurrently'],
});

// ---------------------------------------------------------------------------
// Local helpers

function readPackageJson() {
  return JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
}

function sha256OfFile(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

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
  const output = {
    exited: false,
    tail: () => buffer.slice(-4000),
  };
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

function startV1103Dev() {
  const env = { ...process.env, BROWSER: 'none', FORCE_COLOR: '0' };
  // Start it as a person would from a plain shell, not as a test process.
  for (const key of Object.keys(env)) if (key === 'NODE_ENV' || key === 'TEST' || key.startsWith('VITEST')) delete env[key];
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
  const until = Date.now() + 10000;
  while (Date.now() < until) {
    if (!(await fetchOnAnyHost(port, '/', { timeoutMs: 500 }))) return;
    await sleep(250);
  }
}

// ---------------------------------------------------------------------------

describe('package.json keeps the V1.103 app runnable', () => {
  // @spec DATA-BUILD-007, DATA-BUILD-003
  it('keeps the dev, client and server scripts of the V1.103 app unchanged', () => {
    const { scripts } = readPackageJson();
    for (const [name, command] of Object.entries(V1103_SCRIPTS)) expect(scripts[name], `scripts.${name}`).toBe(command);
  });

  // @spec DATA-BUILD-007
  it('still declares and installs every package the V1.103 server and client import', () => {
    const pkg = readPackageJson();
    for (const [section, names] of Object.entries(V1103_PACKAGES)) {
      for (const name of names) {
        expect(pkg[section]?.[name], `${section}.${name}`).toMatch(/^\d+\.\d+\.\d+/);
        expect(existsSync(join(REPO_ROOT, 'node_modules', ...name.split('/'), 'package.json')), `${name} installed`).toBe(true);
      }
    }
  });
});

describe.runIf(SMOKE_ENABLED)('npm run dev (V1.103) smoke run', () => {
  // @spec DATA-BUILD-007
  it(
    'starts the V1.103 app on ports 3001 and 5173 and loads its sign-in page',
    async () => {
      for (const port of [API_PORT, CLIENT_PORT]) {
        const busy = await fetchOnAnyHost(port, '/', { timeoutMs: 1000 });
        if (busy) throw new Error(`Port ${port} is already in use. Stop the running V1.103 app, then run the smoke check again.`);
      }
      const dataPath = join(REPO_ROOT, 'server', 'data.json');
      const dataHashBefore = sha256OfFile(dataPath);

      const child = startV1103Dev();
      const output = captureOutput(child);
      try {
        const api = await waitForPort(API_PORT, '/api/state', output);
        expect(api.status).toBe(401);
        expect(JSON.parse(api.text)).toEqual({ error: 'Please sign in.' });

        const page = await waitForPort(CLIENT_PORT, '/', output);
        expect(page.status).toBe(200);
        expect(page.contentType).toMatch(/text\/html/);
        expect(page.text).toContain('<title>CARE NETWORK QA Local Test</title>');
        expect(page.text).toMatch(/<div id=['"]root['"]><\/div>/);
        expect(page.text).toMatch(/src=['"]\/src\/main\.jsx['"]/);

        const main = await fetchModule('/src/main.jsx');
        expect(main?.status, `GET /src/main.jsx\n${main?.text?.slice(0, 2000)}`).toBe(200);
        expect(main.contentType).toMatch(/javascript/);
        expect(main.text).toContain('createRoot');

        const app = await fetchModule('/src/App.jsx');
        expect(app?.status, `GET /src/App.jsx\n${app?.text?.slice(0, 2000)}`).toBe(200);
        expect(app.contentType).toMatch(/javascript/);
        expect(app.text).toContain('Sign in');

        const imports = [...new Set([...importedUrls(main.text), ...importedUrls(app.text)])];
        expect(imports.length).toBeGreaterThanOrEqual(5);
        const broken = [];
        for (const url of imports) {
          const res = await fetchModule(url);
          if (!res || res.status !== 200) broken.push(`${url}: ${res ? res.status : 'no answer'}`);
        }
        expect(broken).toEqual([]);

        // The sign-in page calls /api on its own origin; Vite proxies it to 3001.
        const proxied = await fetchOnAnyHost(CLIENT_PORT, '/api/state');
        expect(proxied?.status).toBe(401);
        expect(JSON.parse(proxied.text)).toEqual({ error: 'Please sign in.' });
      } finally {
        await stopTree(child);
        await waitUntilFree(API_PORT);
        await waitUntilFree(CLIENT_PORT);
      }
      expect(sha256OfFile(dataPath)).toBe(dataHashBefore);
    },
    180000,
  );
});
