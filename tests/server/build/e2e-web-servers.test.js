// @vitest-environment node
//
// The Playwright web servers (data-platform design, Test seams: Browser
// tests; Decisions row "Browser tests and a server already running";
// DATA-SEAM-019): a run starts Vite on 5174 and then the Groundline server on
// 3101 over a freshly seeded store, reuses neither, and stops before any test
// when either URL already answers. Vitest project 'server'.

import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import config from '../../../playwright.config.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const VITE_URL = 'http://localhost:5174/';

/** Runs `npx playwright test <args>` from the repository root; resolves to { code, output } or kills it after `limitMs`. */
function runPlaywright(args, limitMs) {
  return new Promise((resolve) => {
    const env = { ...process.env };
    delete env.PLAYWRIGHT_JSON_OUTPUT_FILE;
    const child = spawn('npx', ['playwright', 'test', ...args], { cwd: REPO_ROOT, env, shell: true, windowsHide: true });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    const timer = setTimeout(() => {
      output += '\n[test] killed after the time limit';
      if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
      else child.kill('SIGKILL');
    }, limitMs);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, output });
    });
  });
}

/** Listens on localhost:5174 answering 200, or resolves to null when the port is already taken (it then answers already). */
function occupyVitePort() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => res.end('not the run\'s Vite'));
    server.once('error', () => resolve(null));
    server.listen(5174, 'localhost', () => resolve(server));
  });
}

/** Listens on 127.0.0.1:3101 answering 200 on /api/health, or resolves to null when the port is taken. */
function occupyApiPort() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      res.statusCode = req.url === '/api/health' ? 200 : 404;
      res.end('{"status":"ok"}');
    });
    server.once('error', () => resolve(null));
    server.listen(3101, '127.0.0.1', () => resolve(server));
  });
}

/** True when `url` answers any HTTP response. */
function answers(url) {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => {
      res.resume();
      resolve(true);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(2000, () => {
      req.destroy();
      resolve(false);
    });
  });
}

describe('Playwright web servers', () => {
  // @spec DATA-SEAM-019
  it('starts Vite on 5174, then seeds the store and starts the Groundline server on 3101, reusing neither', () => {
    const servers = config.webServer;
    expect(Array.isArray(servers)).toBe(true);
    expect(servers).toHaveLength(2);
    const [vite, api] = servers;
    expect(vite).toMatchObject({ command: 'npx vite --config vite.web.config.js', url: VITE_URL, reuseExistingServer: false });
    expect(api).toMatchObject({
      command: 'node scripts/seed/generate.mjs --out .e2e-store/data.json --force && node --env-file-if-exists=.env server/main.js',
      url: 'http://127.0.0.1:3101/api/health',
      reuseExistingServer: false,
      timeout: 300000,
    });
    expect(api.env).toMatchObject({
      GL_DATA_PATH: path.join(REPO_ROOT, '.e2e-store', 'data.json'),
      GL_DEMO_MODE: '1',
      GL_ENVIRONMENT_NAME: 'Local pilot · synthetic data only',
      GL_ALLOW_CLOCK_OFFSET: '1',
      GL_CLOCK_FROZEN_ISO: '2026-10-08T16:00:00.000Z',
    });
    expect(api.env.GL_SESSION_SECRET).toMatch(/^[A-Za-z0-9_-]{64}$/);
  });

  // @spec DATA-SEAM-019
  it('stops before any test, naming the URL, when port 5174 already answers', async () => {
    const blocker = await occupyVitePort();
    const outputDir = mkdtempSync(path.join(os.tmpdir(), 'gl-pw-refuse-'));
    try {
      const { code, output } = await runPlaywright(['tests/e2e/narrow-top-bar.spec.js', '--reporter=line', `--output="${outputDir}"`], 90000);
      expect(output).toContain(`${VITE_URL} is already used`);
      expect(output).not.toContain('[test] killed after the time limit');
      expect(output).not.toMatch(/Seeded .*data\.json/);
      expect(output).not.toMatch(/\d+ passed/);
      expect(code).not.toBe(0);
    } finally {
      if (blocker) await new Promise((resolve) => blocker.close(resolve));
      rmSync(outputDir, { recursive: true, force: true });
    }
  }, 120000);

  // @spec DATA-SEAM-019
  it('stops before any seed or test, naming the URL, when the Groundline server URL already answers, and stops the Vite it started', async (ctx) => {
    if (await answers(VITE_URL)) {
      console.warn('DATA-SEAM-019 3101 refusal skipped: port 5174 is already in use by another process.');
      ctx.skip();
    }
    const blocker = await occupyApiPort();
    if (!blocker) {
      console.warn('DATA-SEAM-019 3101 refusal skipped: port 3101 is already in use by another process.');
      ctx.skip();
    }
    const outputDir = mkdtempSync(path.join(os.tmpdir(), 'gl-pw-refuse-api-'));
    try {
      const { code, output } = await runPlaywright(['tests/e2e/narrow-top-bar.spec.js', '--reporter=line', `--output="${outputDir}"`], 180000);
      expect(output).toContain('http://127.0.0.1:3101/api/health is already used');
      expect(output).not.toContain('[test] killed after the time limit');
      expect(output).not.toMatch(/Seeded .*data\.json/);
      expect(output).not.toMatch(/\d+ passed/);
      expect(code).not.toBe(0);
      // The run started Vite first and stopped it when it refused.
      let viteUp = true;
      for (let i = 0; i < 20 && viteUp; i += 1) {
        viteUp = await answers(VITE_URL);
        if (viteUp) await new Promise((resolve) => setTimeout(resolve, 500));
      }
      expect(viteUp, 'the Vite server the run started is stopped').toBe(false);
    } finally {
      await new Promise((resolve) => blocker.close(resolve));
      rmSync(outputDir, { recursive: true, force: true });
    }
  }, 240000);
});

describe('Playwright browser projects', () => {
  // The browser-support test (IAM-CLIENT-030) runs in Firefox and WebKit on
  // browsers those projects launch themselves; every other browser test runs
  // in the chromium project on the shared Chromium server (DATA-SEAM-016).
  // @spec DATA-SEAM-020, DATA-SEAM-021
  it('runs only the one-stream-per-browser test in a firefox and a webkit project of their own browsers, beside the chromium project', () => {
    const projects = Object.fromEntries(config.projects.map((project) => [project.name, project]));
    expect(Object.keys(projects).sort()).toEqual(['chromium', 'chromium-last', 'firefox', 'webkit']);
    const engineOf = (project) => project.use.browserName ?? project.use.defaultBrowserType;
    expect(engineOf(projects.chromium)).toBe('chromium');
    expect(projects.chromium.testMatch).toBeUndefined();
    expect(projects.chromium.grep).toBeUndefined();
    // The @irreversible scenarios run in chromium-last, the chromium project's teardown, on the same engine (DATA-SEAM-021).
    expect(projects.chromium.grepInvert).toEqual(/@irreversible/);
    expect(projects.chromium.teardown).toBe('chromium-last');
    expect(engineOf(projects['chromium-last'])).toBe('chromium');
    expect(projects['chromium-last'].testMatch).toBeUndefined();
    expect(projects['chromium-last'].grep).toEqual(/@irreversible/);
    expect(projects['chromium-last'].dependencies ?? []).toEqual([]);
    // One at a time, so no @irreversible scenario overlaps another's window (DATA-SEAM-021).
    expect(projects['chromium-last'].workers).toBe(1);
    expect(config.use).not.toHaveProperty('connectOptions');
    for (const name of ['firefox', 'webkit']) {
      const project = projects[name];
      expect(engineOf(project), name).toBe(name);
      expect(project.use, name).not.toHaveProperty('connectOptions');
      expect(project.testMatch, name).toBe('live-status.spec.js');
      expect(project.grep, name).toEqual(/one stream per browser profile/);
    }
  });
});

describe('browser scenarios that leave state a run cannot restore', () => {
  // A user added to the directory stays, the frozen clock cannot recreate a seeded overdue QA Lead stage, and a
  // recurrence case opened on a fresh Care Navigator and flag pair is never deleted, nor is a governance item, whose
  // activation moves the live calendar or category revision for good, so the scenarios that do any of
  // these run last, in chromium-last (data-platform design, Test seams: Browser tests).
  // @spec DATA-SEAM-021
  it('tags as @irreversible every scenario that creates a user, closes a seeded overdue QA Lead stage, opens a fresh recurrence case, creates, decides or activates a governance item, adds master data, deactivates a seeded program, reopens or corrects a seeded evaluation, runs a job on demand or publishes a report definition, and no other', () => {
    const dir = path.join(REPO_ROOT, 'tests', 'e2e');
    const tagged = {};
    for (const name of readdirSync(dir).filter((n) => n.endsWith('.spec.js'))) {
      const text = readFileSync(path.join(dir, name), 'utf8');
      const count = text.split("tag: '@irreversible'").length - 1;
      if (count > 0) tagged[name] = count;
      // A POST to /api/users adds a user no later scenario can remove.
      if (/(?:apiPost\([^,]+,|\.post\()\s*[`'"](?:\$\{BASE_URL\})?\/api\/users[`'"]/.test(text)) expect(count, `${name} creates a user`).toBeGreaterThan(0);
      // freeCasePair (tests/e2e/helpers/recurrence-fixtures.js) takes a fresh pair for a new case.
      if (/\bfreeCasePair\(/.test(text)) expect(count, `${name} opens a fresh recurrence case`).toBeGreaterThan(0);
    }
    expect(tagged).toEqual({
      'a11y-slice8.spec.js': 1,
      'bulk-accept-open.spec.js': 1,
      'coaching-breach.spec.js': 1,
      'crawl-slice8.spec.js': 1,
      'evaluation-lists.spec.js': 1,
      // Sub-slice 9: the governance flows create, schedule, cancel, activate and reject governance items (DATA-SEAM-021).
      'governance-categories-flow.spec.js': 2,
      'governance-config-flow.spec.js': 4,
      // Sub-slice 10a: the master-data flows add Care Navigators and an encounter type and hold HAVEN Inactive for a moment (DATA-SEAM-021).
      'import-flow.spec.js': 1,
      'master-data-flow.spec.js': 3,
      'qa-lead-review-flow.spec.js': 1,
      'recurrence-lower-requirement.spec.js': 1,
      'recurrence-routing-flow.spec.js': 1,
      // Sub-slice 10b: the flows create and deactivate users, reopen and correct seeded evaluations and run a job on
      // demand; the crawl and accessibility runs create a fixture user for a live setup link (DATA-SEAM-021).
      'a11y-slice10b.spec.js': 1,
      'correction-flow.spec.js': 1,
      'crawl-slice10b.spec.js': 1,
      'missing-owner-flow.spec.js': 1,
      'reopen-flow.spec.js': 1,
      'system-health.spec.js': 1,
      'user-lifecycle-flow.spec.js': 1,
      // Sub-slice 11b: the builder flow publishes a report definition, whose published versions are never removed (DATA-SEAM-021).
      'report-builder-flow.spec.js': 1,
    });
  });
});
