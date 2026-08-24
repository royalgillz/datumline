// @vitest-environment node
// Datumline build setup: vite.web.config.js, the dark-theme gate transform,
// package scripts and pinned versions, vitest.config.js and
// playwright.config.js.
import { describe, it, expect, beforeAll, vi } from 'vitest';
import http from 'node:http';
import path from 'node:path';
import { readdirSync } from 'node:fs';
import {
  REPO_ROOT,
  repoPath,
  readRepoFile,
  repoFileExists,
  flattenPlugins,
  resolveConfig,
  aliasTarget,
  stripComments,
} from '../helpers/tokens-theme-build.js';

const pkg = JSON.parse(readRepoFile('package.json'));
const lock = JSON.parse(readRepoFile('package-lock.json'));

let webConfig;
let webPlugins;

beforeAll(async () => {
  webConfig = await resolveConfig(await import('../../../vite.web.config.js'));
  webPlugins = flattenPlugins(webConfig.plugins);
});

const abs = (p, base = REPO_ROOT) => path.resolve(base, p);

// Runs every transformIndexHtml hook of the config over `html` and returns
// the outputs that rewrite the <html> tag's data-dark-theme-gate attribute.
// Other hooks (for example the React preamble) return tag descriptors only.
async function gateTransformOutputs(html) {
  const ctx = { path: '/index.html', filename: repoPath('web/index.html') };
  const outputs = [];
  for (const plugin of webPlugins.filter((p) => p && p.transformIndexHtml)) {
    const hook = plugin.transformIndexHtml;
    const handler = typeof hook === 'function' ? hook : hook.handler;
    const out = await handler.call({}, html, ctx);
    const text = typeof out === 'string' ? out : typeof out?.html === 'string' ? out.html : null;
    if (text != null && /<html\b[^>]*data-dark-theme-gate/i.test(text)) outputs.push({ name: plugin.name, text });
  }
  return outputs;
}

async function expectedGate() {
  const { DARK_THEME_ENABLED } = await import('@/ui/theme.js');
  return DARK_THEME_ENABLED ? 'open' : 'closed';
}

async function transformedGate(html) {
  const outputs = await gateTransformOutputs(html);
  expect(outputs.length, 'one HTML transform writes the gate').toBe(1);
  const { text } = outputs[0];
  const htmlTag = text.match(/<html\b[^>]*>/i)[0];
  return { text, htmlTag, values: [...htmlTag.matchAll(/data-dark-theme-gate\s*=\s*"([^"]*)"/gi)].map((m) => m[1]) };
}

describe('vite.web.config.js', () => {
  // @spec UI-DS-BUILD-018
  it('has root web, the @ alias to src/, @vitejs/plugin-react and @tailwindcss/vite', () => {
    expect(repoFileExists('vite.web.config.js')).toBe(true);
    expect(abs(webConfig.root)).toBe(repoPath('web'));
    expect(abs(aliasTarget(webConfig.resolve?.alias, '@'))).toBe(repoPath('src'));
    const names = webPlugins.map((p) => p.name);
    expect(names.some((n) => /^vite:react/.test(n)), `plugins: ${names.join(', ')}`).toBe(true);
    expect(names.some((n) => n.startsWith('@tailwindcss/vite')), `plugins: ${names.join(', ')}`).toBe(true);
  });

  // @spec UI-DS-BUILD-006
  it('registers @tailwindcss/vite with no PostCSS configuration', () => {
    expect(webPlugins.some((p) => p.name.startsWith('@tailwindcss/vite'))).toBe(true);
    const postcssFiles = readdirSync(REPO_ROOT).filter((f) => /^(postcss\.config\.[cm]?[jt]s|\.postcssrc(\.\w+)?)$/.test(f));
    expect(postcssFiles).toEqual([]);
    expect(webConfig.css?.postcss).toBeUndefined();
    expect(pkg.postcss).toBeUndefined();
  });

  // @spec UI-DS-BUILD-019
  it('serves on port 5174 with strictPort and proxies /api to http://127.0.0.1:3101', () => {
    expect(webConfig.server.port).toBe(5174);
    expect(webConfig.server.strictPort).toBe(true);
    const proxy = webConfig.server.proxy['/api'];
    expect(typeof proxy === 'string' ? proxy : proxy.target).toBe('http://127.0.0.1:3101');
  });

  // @spec DATA-BUILD-028
  it('serves on DL_WEB_PORT and proxies to DL_PORT from the environment, keeping its own dependency cache off port 5174', async () => {
    expect(abs(webConfig.cacheDir)).toBe(repoPath('node_modules/.vite-web'));
    vi.stubEnv('DL_WEB_PORT', '5262');
    vi.stubEnv('DL_PORT', '3262');
    try {
      vi.resetModules();
      const scratch = await resolveConfig(await import('../../../vite.web.config.js'));
      expect(scratch.server.port).toBe(5262);
      expect(scratch.server.strictPort).toBe(true);
      expect(scratch.server.proxy['/api'].target).toBe('http://127.0.0.1:3262');
      expect(scratch.server.proxy['/api'].agent).toBeInstanceOf(http.Agent);
      expect(abs(scratch.cacheDir)).toBe(repoPath('node_modules/.vite-web-5262'));
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  // @spec DATA-BUILD-025
  it('proxies /api through a keep-alive http.Agent, so the API server never closes a connection after each response', () => {
    const proxy = webConfig.server.proxy['/api'];
    expect(typeof proxy).toBe('object');
    expect(proxy.target).toBe('http://127.0.0.1:3101');
    expect(proxy.agent).toBeInstanceOf(http.Agent);
    expect(proxy.agent.keepAlive).toBe(true);
  });

  // An agent without an idle timeout keeps a free connection until the API
  // server's keep-alive timeout closes it, and a request sent at that moment
  // fails with "socket hang up" (a 502 from the proxy).
  // @spec DATA-BUILD-026
  it('closes an idle proxy connection before the API server keep-alive timeout closes it', () => {
    const proxy = webConfig.server.proxy['/api'];
    // The API server's stated 30-second keep-alive (DATA-BUILD-027; the live server's value is
    // checked against this agent in tests/api/platform/keep-alive.test.js).
    const serverKeepAliveMs = 30000;
    expect(new http.Server().keepAliveTimeout, "Node's default, which the API server must not keep").toBeLessThan(serverKeepAliveMs);
    // The stated 4 seconds, well under the server's keep-alive.
    expect(proxy.agent.options.timeout).toBe(4000);
    expect(proxy.agent.options.timeout).toBeLessThanOrEqual(serverKeepAliveMs - 1000);
  });

  // @spec UI-DS-BUILD-021
  it('builds into dist-web/ at the repository root', () => {
    expect(abs(webConfig.build.outDir, abs(webConfig.root))).toBe(repoPath('dist-web'));
    expect(pkg.scripts['build:app']).toBe('vite build --config vite.web.config.js');
  });

  // @spec UI-DS-BUILD-022
  it('defines APP_VERSION from package.json and brand.js exports it with PRODUCT_NAME', async () => {
    const keys = Object.keys(webConfig.define ?? {}).filter((k) => /APP_VERSION/.test(k));
    expect(keys.length, 'a define key for APP_VERSION').toBeGreaterThan(0);
    for (const k of keys) expect(webConfig.define[k]).toBe(JSON.stringify(pkg.version));
    const { APP_VERSION, PRODUCT_NAME } = await import('@/ui/brand.js');
    expect(APP_VERSION).toBe(pkg.version);
    expect(PRODUCT_NAME).toBe('Datumline');
  });
});

describe('dark-theme gate HTML transform', () => {
  // @spec UI-DS-THEME-004
  it('writes DARK_THEME_ENABLED into <html> as data-dark-theme-gate', async () => {
    const expected = await expectedGate();
    // The entry with any gate value removed, so the value seen is the transform's.
    const entry = readRepoFile('web/index.html').replace(/\s+data-dark-theme-gate\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/i, '');
    const { values } = await transformedGate(entry);
    expect(values).toEqual([expected]);
  });

  // @spec UI-DS-THEME-004
  it('replaces any gate value already present, leaving one attribute and the other <html> attributes', async () => {
    const expected = await expectedGate();
    const wrong = expected === 'open' ? 'closed' : 'open';
    const { htmlTag, values } = await transformedGate(`<!doctype html><html lang="en" data-dark-theme-gate="${wrong}"><head></head><body></body></html>`);
    expect(values).toEqual([expected]);
    expect(htmlTag).toMatch(/lang="en"/);
  });
});

describe('package.json', () => {
  // @spec UI-DS-BUILD-005
  it('pins tailwindcss and @tailwindcss/vite, and every other dependency, to exact registry versions', () => {
    const all = { ...pkg.dependencies, ...pkg.devDependencies };
    for (const name of ['tailwindcss', '@tailwindcss/vite']) {
      expect(pkg.devDependencies[name] ?? pkg.dependencies[name], name).toMatch(/^\d+\.\d+\.\d+$/);
    }
    for (const [name, version] of Object.entries(all)) {
      expect(version, `${name} is pinned exactly`).toMatch(/^\d+\.\d+\.\d+(-[\w.]+)?$/);
      const locked = lock.packages[`node_modules/${name}`];
      expect(locked, `${name} is in package-lock.json`).toBeDefined();
      expect(locked.version, `${name} lock version`).toBe(version);
      expect(locked.resolved, `${name} resolved from the npm registry`).toMatch(/^https:\/\/registry\.npmjs\.org\//);
      const installed = JSON.parse(readRepoFile(`node_modules/${name}/package.json`)).version;
      expect(installed, `${name} installed version`).toBe(version);
    }
  });

  // @spec UI-DS-BUILD-020, DATA-BUILD-003
  it('starts the Datumline server and client with npm run dev, builds the client with npm run build:app and keeps no V1.103 script', () => {
    // The Datumline server and the client dev server together (workspace-ui
    // design, Commands; data-platform design, Two apps side by side).
    expect(pkg.scripts.dev).toBe('concurrently -k -n server,client "node --env-file-if-exists=.env server/main.js" "vite --config vite.web.config.js"');
    expect(pkg.scripts['build:app']).toBe('vite build --config vite.web.config.js');
    // The V1.103 scripts and its Vite config left with the switch (DATA-BUILD-016).
    for (const name of ['client', 'server', 'build', 'setup', 'dev:app']) expect(pkg.scripts[name], `scripts.${name}`).toBeUndefined();
    expect(repoFileExists('vite.config.js')).toBe(false);
  });
});

describe('test tooling configuration', () => {
  // @spec UI-DS-BUILD-025
  it('runs unit tests with Vitest in jsdom from tests/unit with the @ alias and npm run test:unit', async () => {
    const cfg = await resolveConfig(await import('../../../vitest.config.js'));
    // The unit and component tests are the Vitest project "ui", which extends
    // the root options (the @ alias among them).
    const ui = (cfg.test.projects ?? []).find((p) => p?.test?.name === 'ui');
    expect(ui, 'a Vitest project named ui').toBeDefined();
    expect(ui.extends).toBe(true);
    expect(ui.test.environment).toBe('jsdom');
    expect(ui.test.include).toEqual(['tests/unit/**/*.test.{js,jsx}']);
    expect(ui.test.setupFiles).toEqual(['tests/unit/setup.js']);
    expect(abs(aliasTarget(cfg.resolve.alias, '@'))).toBe(repoPath('src'));
    expect(pkg.scripts['test:unit']).toBe('vitest run --project ui');
    const setup = readRepoFile('tests/unit/setup.js');
    expect(setup).toContain('@testing-library/jest-dom/vitest');
    expect(setup).toContain('@testing-library/react');
  });

  // @spec UI-DS-BUILD-026
  it('runs browser tests with Playwright in Chromium from tests/e2e against port 5174 and npm run test:e2e', () => {
    const text = readRepoFile('playwright.config.js');
    expect(text).toMatch(/testDir:\s*'tests\/e2e'/);
    expect(text).toMatch(/baseURL:\s*'http:\/\/localhost:5174'/);
    expect(text).toMatch(/name:\s*'chromium'/);
    expect(text).toMatch(/devices\['Desktop Chrome'\]/);
    // The web servers start Vite on 5174, then seed a disposable store and
    // start the Datumline server on it (data-platform design, Test seams:
    // Browser tests; DATA-SEAM-019 in tests/server/build/e2e-web-servers.test.js).
    expect(text).toMatch(/command:\s*'npx vite --config vite\.web\.config\.js'/);
    expect(text).toMatch(/url:\s*'http:\/\/localhost:5174\/'/);
    expect(text).toMatch(/command:\s*`node scripts\/seed\/generate\.mjs --out \$\{E2E_STORE\} --force && node --env-file-if-exists=\.env server\/main\.js`/);
    expect(stripComments(text)).not.toMatch(/5173/);
    expect(pkg.scripts['test:e2e']).toBe('playwright test');
    expect(pkg.devDependencies['@axe-core/playwright']).toBeDefined();
  });

  // @spec UI-DS-BUILD-028
  it('sets the default number of Playwright workers to 2, so a run without --workers uses 2', () => {
    const code = stripComments(readRepoFile('playwright.config.js').replace(/\r\n/g, '\n'));
    // One top-level `workers` option with the literal value 2 (no environment
    // switch, no percentage), inside the object given to defineConfig. A
    // project's own limit (chromium-last's one worker, DATA-SEAM-021) sits
    // deeper and is not the default.
    const settings = [...code.matchAll(/^ {2}workers:\s*([^,\n]+),?\s*$/gm)].map((m) => m[1].trim());
    expect(settings).toEqual(['2']);
    expect(code).toMatch(/export default defineConfig\(\{[\s\S]*\n {2}workers:\s*2,\n[\s\S]*\}\);/);
  });

  // @spec UI-DS-BUILD-013
  it('never compares Datumline screenshots against the V1.103 captures in docs/research/shots/before', () => {
    const config = readRepoFile('playwright.config.js');
    expect(stripComments(config)).not.toMatch(/shots[\\/]+before/);
    expect(stripComments(config)).not.toMatch(/snapshot(Dir|PathTemplate)[^\n]*research/);
    // Screenshots may be written under docs/research/shots/ for human review;
    // no test code may read or compare against the V1.103 captures there.
    const e2eFiles = readdirSync(repoPath('tests/e2e'), { recursive: true });
    for (const f of e2eFiles.filter((x) => /\.[cm]?[jt]sx?$/.test(String(x)))) {
      const code = stripComments(readRepoFile(path.join('tests/e2e', String(f))));
      expect(code, `tests/e2e/${f}`).not.toMatch(/shots[\\/]+before/);
    }
  });
});
