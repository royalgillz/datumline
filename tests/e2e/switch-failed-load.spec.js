// The switch gate's failed-load test against the seeded store on port 5174
// (data-platform design, Switch gate and switch: "the failed-load test (no
// demo data shown or saved)"; Client Data Layer, Boot and load lifecycle;
// shell-and-navigation design, Boot and Session States).
//
// For every role, the browser signs in through the real sign-in screen while
// GET /api/bootstrap answers 500. The client shows "Groundline could not
// load your workspace" with the server's message, shows no workspace (no top
// bar, no navigation, no record ID such as EV-, CN-, RC- or USR- anywhere on
// the page) and sends no write request: apart from reads (GET and the
// read-only POST .../queries/<name>), the only /api request is the sign-in. Retry, once the bootstrap answers again, loads the
// workspace, still without a write. The one expected console error is the
// browser's own line for the failed bootstrap response.
//
// Test data only: the accounts are the fictional ones in START-HERE.txt.
import { expect, test } from '@playwright/test';

import { ROLE_ACCOUNTS, ROLE_KEYS, expectShell } from './helpers/sessions.js';

const FAILURE_MESSAGE = 'Something went wrong on the server.';
const RECORD_ID = /\b(?:EV|CN|RC|USR|RPD|SCR|BCS)-[0-9A-Z]{4,}\b/;

for (const roleKey of ROLE_KEYS) {
  // @spec DATA-BUILD-015
  test(`${roleKey}: a failed workspace load shows the load-failure screen with no workspace data and sends no write, and Retry loads the workspace`, async ({ browser }) => {
    test.setTimeout(120_000);
    const account = ROLE_ACCOUNTS[roleKey];
    const context = await browser.newContext({ baseURL: test.info().project.use.baseURL ?? 'http://localhost:5174', viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const writes = [];
    const consoleErrors = [];
    let failBootstrap = true;
    try {
      page.on('request', (request) => {
        const url = new URL(request.url());
        // POST /api/<collection>/queries/<name> is a read that never writes (data-platform design, Endpoint style).
        const read = request.method() === 'GET' || /^\/api\/[a-z-]+\/queries\/[A-Za-z]+$/.test(url.pathname);
        if (url.pathname.startsWith('/api/') && !read && url.pathname !== '/api/auth/login') writes.push(`${request.method()} ${url.pathname}`);
      });
      page.on('console', (msg) => {
        if (msg.type() !== 'error') return;
        const fromFailedBootstrap = msg.text().startsWith('Failed to load resource') && (msg.location()?.url ?? '').includes('/api/bootstrap');
        if (!fromFailedBootstrap) consoleErrors.push(msg.text());
      });
      page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`));
      await page.route('**/api/bootstrap*', (route) =>
        failBootstrap
          ? route.fulfill({
              status: 500,
              contentType: 'application/json',
              body: JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: FAILURE_MESSAGE, fields: {}, details: { requestId: 'req-switch-gate-load' } } }),
            })
          : route.continue(),
      );

      await page.goto('/');
      const email = page.getByLabel('Work email', { exact: true });
      await expect(email).toBeVisible({ timeout: 30000 });
      // The signed-out session check before sign-in answers 401 by design; watch from the sign-in on.
      consoleErrors.length = 0;
      await email.fill(account.email);
      await page.getByLabel('Password', { exact: true }).fill(account.password);
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();

      await expect(page.getByRole('heading', { name: 'Groundline could not load your workspace' })).toBeVisible({ timeout: 30000 });
      await expect(page.getByText(FAILURE_MESSAGE)).toBeVisible();
      await expect(page.getByRole('banner')).toHaveCount(0);
      await expect(page.getByRole('navigation')).toHaveCount(0);
      expect(await page.locator('body').innerText()).not.toMatch(RECORD_ID);
      // Give a stray save or sync time to show itself before counting writes.
      await page.waitForTimeout(1500);
      expect(writes, 'no write after the failed load').toEqual([]);

      failBootstrap = false;
      await page.getByRole('button', { name: 'Retry', exact: true }).click();
      await expectShell(page);
      await page.waitForTimeout(1000);
      expect(writes, 'no write after Retry loads the workspace').toEqual([]);
      expect(consoleErrors).toEqual([]);
    } finally {
      await context.close();
    }
  });
}
