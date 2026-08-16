// `npm run dev` starts the Groundline app: the Groundline server on
// 127.0.0.1:3101 and the Groundline Vite dev server on 5174, whose /api
// proxy reaches that server (data-platform design, Building Alongside and
// Switching Over, Two apps side by side; forLater F11). Playwright's
// webServer runs the same two commands for this file; the opt-in smoke run
// that starts `npm run dev` itself is tests/server/build/dev-smoke.test.js.
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PKG = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));

const DIRECT_HEALTH = 'http://127.0.0.1:3101/api/health';
const PROXIED_HEALTH = 'http://localhost:5174/api/health';

test.describe('npm run dev', () => {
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

  // @spec DATA-BUILD-003, DATA-BUILD-018
  test('serves the Groundline client on 5174, started by npm run dev with the Groundline server and Vite config', async ({ request }) => {
    const page = await request.get('http://localhost:5174/');
    expect(page.status()).toBe(200);
    const html = await page.text();
    expect(html).toContain('id="root"');
    expect(html).toContain('/src/app/main.jsx');

    expect(PKG.scripts.dev).toContain('node --env-file-if-exists=.env server/main.js');
    expect(PKG.scripts.dev).toContain('vite --config vite.web.config.js');
  });
});
