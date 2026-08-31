// @vitest-environment node
//
// Deployment beyond localhost (data-platform design, Deployment): the server
// serves the built client outside /api/, with cache headers, also in
// unavailable mode; DL_TRUST_PROXY sets how many proxy hops are trusted; and
// the Dockerfile runs the production server on a /data volume.
// Test data only.

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { createApp } from '../../server/app.js';
import { loadConfig } from '../../server/config.js';
import { closeAllTestServers, startTestServer } from '../helpers/server/test-server.js';
import { makeTempStoreDir } from '../helpers/server/temp-store.js';

const REPO_ROOT = join(import.meta.dirname, '../..');
const INDEX = '<!doctype html><title>Datumline</title>';
const ASSET = 'console.log("datumline");';

async function makeBuild() {
  const temp = await makeTempStoreDir();
  const dir = join(temp.dir, 'dist-web');
  await mkdir(join(dir, 'assets'), { recursive: true });
  await writeFile(join(dir, 'index.html'), INDEX);
  await writeFile(join(dir, 'assets', 'main-abc123.js'), ASSET);
  return { dir, cleanup: temp.cleanup };
}

const cleanups = [];
afterEach(async () => {
  await closeAllTestServers();
  while (cleanups.length > 0) await cleanups.pop()();
});

async function serverWith(config, opts = {}) {
  const build = await makeBuild();
  cleanups.push(build.cleanup);
  return startTestServer({ ...opts, config: { staticDir: build.dir, ...config } });
}

describe('the built client', () => {
  // @spec DATA-DEPLOY-001, DATA-DEPLOY-002
  it('answers / with index.html and an asset with its file, each with its cache header', async () => {
    const server = await serverWith({});
    const page = await fetch(`${server.url}/`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toMatch(/text\/html/);
    expect(page.headers.get('cache-control')).toBe('no-cache');
    expect(await page.text()).toBe(INDEX);

    const asset = await fetch(`${server.url}/assets/main-abc123.js`);
    expect(asset.status).toBe(200);
    expect(asset.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(await asset.text()).toBe(ASSET);
  });

  // @spec DATA-DEPLOY-001
  it('leaves /api/ paths to the API, which answers with its own JSON error', async () => {
    const server = await serverWith({});
    // Without a session the API answers 401 before its route lookup; either way, JSON and not the page.
    const res = await fetch(`${server.url}/api/no-such-route`);
    expect([401, 404]).toContain(res.status);
    expect((await res.json()).error.code).toBeTruthy();
  });

  // @spec DATA-DEPLOY-001
  it('serves the client in unavailable mode, so the sign-in page can say the store is missing', async () => {
    const server = await serverWith({}, { store: 'missing' });
    const page = await fetch(`${server.url}/`);
    expect(page.status).toBe(200);
    expect(await page.text()).toBe(INDEX);
    expect((await fetch(`${server.url}/api/health`)).status).toBe(200);
  });

  // @spec DATA-DEPLOY-001
  it('serves nothing outside /api/ when no build folder is configured', async () => {
    const server = await startTestServer();
    const res = await fetch(`${server.url}/`);
    expect(res.status).not.toBe(200);
    expect(res.headers.get('content-type')).toMatch(/json/);
  });

  // @spec DATA-DEPLOY-001
  it('uses dist-web/ under NODE_ENV=production and DL_STATIC_DIR when set', () => {
    const base = { DL_DATA_PATH: join(REPO_ROOT, 'tests/.unused/data.json'), DL_SESSION_SECRET: 'x'.repeat(64) };
    expect(loadConfig(base).staticDir).toBeNull();
    expect(loadConfig({ ...base, NODE_ENV: 'production' }).staticDir).toBe(join(REPO_ROOT, 'dist-web'));
    expect(loadConfig({ ...base, DL_STATIC_DIR: 'build/web' }).staticDir).toBe(join(REPO_ROOT, 'build/web'));
  });
});

describe('DL_TRUST_PROXY', () => {
  const base = { DL_DATA_PATH: join(REPO_ROOT, 'tests/.unused/data.json') };

  // @spec DATA-DEPLOY-003
  it('trusts the given number of hops and none when unset', async () => {
    expect(loadConfig(base).trustProxy).toBe(0);
    expect(loadConfig({ ...base, DL_TRUST_PROXY: '1' }).trustProxy).toBe(1);

    const unavailable = { reasonKey: 'store_missing', reason: 'test', message: 'test' };
    const health = { publicView: () => ({ status: 'unavailable' }) };
    expect(createApp({ config: { trustProxy: 1, allowedOrigins: [] }, health, unavailable }).get('trust proxy')).toBe(1);
    expect(createApp({ config: { trustProxy: 0, allowedOrigins: [] }, health, unavailable }).get('trust proxy')).toBe(false);
  });

  // @spec DATA-DEPLOY-004
  it.each(['0', '6', 'yes', '1.5'])('refuses %j', (value) => {
    expect(() => loadConfig({ ...base, DL_TRUST_PROXY: value })).toThrow(/DL_TRUST_PROXY/);
  });
});

describe('the Dockerfile', () => {
  // @spec DATA-DEPLOY-005
  it('builds the client, installs production dependencies only and runs the server as a non-root user on a /data volume with a health check', async () => {
    const text = await readFile(join(REPO_ROOT, 'Dockerfile'), 'utf8');
    expect(text).toMatch(/npm run build:app/);
    expect(text).toMatch(/npm ci --omit=dev/);
    expect(text).toMatch(/^USER node$/m);
    expect(text).toMatch(/NODE_ENV=production/);
    expect(text).toMatch(/DL_HOST=0\.0\.0\.0/);
    expect(text).toMatch(/DL_PORT=3101/);
    expect(text).toMatch(/DL_DATA_PATH=\/data\/data\.json/);
    expect(text).toMatch(/^VOLUME \["?\/data"?\]?$/m);
    expect(text).toMatch(/^HEALTHCHECK .*\/api\/health/m);
    expect(text).toMatch(/^CMD \["node", "server\/main\.js"\]$/m);
  });
});
