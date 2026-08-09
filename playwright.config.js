// Groundline browser tests (Playwright Test: Chromium, plus Firefox and WebKit
// for the browser-support test) against the
// Groundline app on port 5174 (Vite proxying /api to the Groundline server on
// 127.0.0.1:3101), both started by the run itself. Never points at the V1.103
// app (5173).
// @spec UI-DS-BUILD-026, UI-DS-BUILD-028, DATA-SEAM-016, DATA-SEAM-019, DATA-BUILD-003
// The WebKit and Firefox passes over the sign-in screen, My Work, the evaluation
// page and the scoring form run in browsers-slice3.spec.js and
// browsers-slice4.spec.js, which launch both engines from the Chromium project.
// @spec UI-DS-BUILD-016
// A slice counts as done when a full run passes: its scenarios and the crawls of every route for every role, which
// fail on any console error.
// @spec DATA-BUILD-011
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

const repoRoot = path.dirname(fileURLToPath(import.meta.url));

// The disposable store the run signs in against, seeded fresh with the full
// history before the servers start. It lives outside test-results/, which
// Playwright empties when a run starts, in the gitignored .e2e-store/.
const E2E_STORE = '.e2e-store/data.json';

// The browser server the global setup launched. Workers start after the
// global setup and inherit the variable, so every chromium-project worker
// connects to one Chromium process (data-platform design, Test seams: Browser tests).
const sharedBrowser = process.env.GL_PW_BROWSER_WS_ENDPOINT;

export default defineConfig({
  testDir: 'tests/e2e',
  outputDir: 'test-results',
  // Waits for the dev server, warms Vite's dependency bundles once and
  // launches the shared Chromium browser server.
  globalSetup: './tests/e2e/global-setup.js',
  // A cold dev server can be slow on its first transforms.
  timeout: 90000,
  fullyParallel: true,
  // Two workers by default: more stall page loads on the development
  // machine. A run may still pass --workers.
  workers: 2,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: 'list',
  use: {
    baseURL: 'http://localhost:5174',
    navigationTimeout: 60000,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], ...(sharedBrowser ? { connectOptions: { wsEndpoint: sharedBrowser } } : {}) },
      grepInvert: /@irreversible/,
      teardown: 'chromium-last',
    },
    // The scenarios that leave state a run cannot restore (a user added to the directory, a seeded overdue QA Lead
    // stage closed) run last, after every other chromium test, as the chromium project's teardown; a filtered run
    // still runs them all after its own tests, and --no-deps leaves them out (data-platform design, Test seams:
    // Browser tests). They run one at a time, so no scenario overlaps another's window, such as the program that
    // the master-data flow holds Inactive for a few seconds.
    // @spec DATA-SEAM-020, DATA-SEAM-021
    {
      name: 'chromium-last',
      use: { ...devices['Desktop Chrome'], ...(sharedBrowser ? { connectOptions: { wsEndpoint: sharedBrowser } } : {}) },
      grep: /@irreversible/,
      workers: 1,
    },
    // The browser-support test (IAM-CLIENT-030) in Firefox and in WebKit (the
    // Safari engine), each on a browser its project launches itself; the
    // shared browser server is Chromium only.
    // @spec DATA-SEAM-020, IAM-CLIENT-030
    {
      name: 'firefox',
      use: { ...devices['Desktop Firefox'] },
      testMatch: 'live-status.spec.js',
      grep: /one stream per browser profile/,
    },
    {
      name: 'webkit',
      use: { ...devices['Desktop Safari'] },
      testMatch: 'live-status.spec.js',
      grep: /one stream per browser profile/,
    },
  ],
  // Two servers, in order, neither reused: Playwright refuses to start when a
  // URL already answers, so no run tests code or a store it did not start and
  // seed (data-platform design, Test seams: Browser tests). Vite goes first so
  // both port checks come before the seed.
  webServer: [
    {
      command: 'npx vite --config vite.web.config.js',
      url: 'http://localhost:5174/',
      reuseExistingServer: false,
      timeout: 120000,
    },
    {
      command: `node scripts/seed/generate.mjs --out ${E2E_STORE} --force && node --env-file-if-exists=.env server/main.js`,
      url: 'http://127.0.0.1:3101/api/health',
      reuseExistingServer: false,
      // The full seed replays about three months of history before the server starts.
      timeout: 300000,
      env: {
        GL_DATA_PATH: path.join(repoRoot, E2E_STORE),
        GL_DEMO_MODE: '1',
        GL_ENVIRONMENT_NAME: 'Local pilot · synthetic data only',
        // A fresh secret per run: the disposable store's sessions need no other.
        GL_SESSION_SECRET: randomBytes(48).toString('base64url'),
        // The server clock stays at the seed anchor (DEFAULT_ANCHOR_ISO in
        // scripts/seed/generate.mjs), so relative periods, live SLA states and
        // screenshots read the same on every run (data-platform design, Test
        // seams; RPT-SEED-005).
        GL_ALLOW_CLOCK_OFFSET: '1',
        GL_CLOCK_FROZEN_ISO: '2026-10-08T16:00:00.000Z',
      },
    },
  ],
});
