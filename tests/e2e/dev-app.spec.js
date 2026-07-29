// `npm run dev:app` starts the Groundline app: the Groundline server on
// 127.0.0.1:3101 and the Groundline Vite dev server on 5174, whose /api
// proxy reaches that server (DATA Building Alongside and Switching Over;
// forLater F11). `npm run dev` keeps starting the V1.103 app unchanged until
// the switch. Playwright's webServer runs dev:app for this file.
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PKG = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));

const DIRECT_HEALTH = 'http://127.0.0.1:3101/api/health';
const PROXIED_HEALTH = 'http://localhost:5174/api/health';

test.describe('npm run dev:app', () => {
  // @spec DATA-BUILD-003
  test('serves GET /api/health from the Groundline server on 127.0.0.1:3101 with status ok', async ({ request }) => {
    const res = await request.get(DIRECT_HEALTH);
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body.status).toBe('ok');
    expect(body.appVersion).toBe(PKG.version);
  });

  // @spec DATA-BUILD-003
  test('serves GET /api/health through the Vite proxy on localhost:5174 with the same answer', async ({ request }) => {
    const proxied = await request.get(PROXIED_HEALTH);
    expect(proxied.status()).toBe(200);
    const body = await proxied.json();
    expect(body.status).toBe('ok');
    expect(body.appVersion).toBe(PKG.version);

    const direct = await (await request.get(DIRECT_HEALTH)).json();
    expect(body).toEqual(direct);
  });

  // @spec DATA-BUILD-003
  test('serves the Groundline client on 5174 while npm run dev keeps starting the V1.103 app', async ({ request }) => {
    const page = await request.get('http://localhost:5174/');
    expect(page.status()).toBe(200);
    expect(await page.text()).toContain('id="root"');

    // dev:app runs the Groundline server and client; dev still runs the
    // V1.103 server (server/index.cjs) and its Vite client (vite.config.js).
    expect(PKG.scripts['dev:app']).toContain('server/main.js');
    expect(PKG.scripts['dev:app']).toContain('vite.web.config.js');
    expect(PKG.scripts.dev).toBe('concurrently -k "npm:server" "npm:client"');
    expect(PKG.scripts.server).toBe('node server/index.cjs');
    expect(PKG.scripts.client).toBe('vite');
  });
});
