// One read of a hidden record in the production build (build slice 11,
// sub-slice 11b, area B14; decision G288, slice-4 review finding W13).
//
// In development every visit to an evaluation the role cannot see logs two
// `404` answers for `GET /api/evaluations/{id}`. src/app/main.jsx wraps the
// app in React StrictMode, which runs effects twice in development only, and
// src/evaluation/EvaluationPage.jsx reads with
// `cache.fetchQuery(key, { fresh: true })`, which skips the in-flight map. This
// spec measures the production bundle (`npm run build:app`, built once per run
// by helpers/production-build.js ensureAppBuild): opening a hidden record must
// send exactly one read, answered 404, and log exactly one 404, so the
// second read in development is StrictMode's doubled effect (evaluation-page
// design, Loading and Read Failures, and its Decisions row "Two reads of a
// hidden record in development"; UI-PAGE-LOAD-007).
//
// The production bundle is loaded on the Groundline origin
// (http://localhost:5174): every request outside /api is answered from
// dist-web/, and /api goes on to the running server through Vite's proxy, so
// the session cookie and the server's origin check stay as they are.
//
// The hidden record is chosen at run time: the first evaluation the
// Administrator lists that the Operational Personnel user does not list and
// reads as 404. Nothing is written. Every API read carries the
// expected-user header (identity-access design, expected-user check). Test
// data only: the accounts are the fictional ones in START-HERE.txt.
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';

import { expect, test } from '@playwright/test';

import { DIST_DIR, ensureAppBuild } from './helpers/production-build.js';
import { signInAs } from './helpers/sessions.js';

const ORIGIN = 'http://localhost:5174';
const LIVE_TIMEOUT = 30000;

/** The expected-user header every authenticated read carries (identity-access design, expected-user check). */
const asUser = (session) => ({ headers: { 'X-Groundline-Expected-User': session.user.id } });

/** Every evaluation ID GET /api/evaluations lists to a session, across pages. */
async function listedIds(session) {
  const ids = [];
  let cursor = null;
  for (let pageNo = 0; pageNo < 50; pageNo += 1) {
    const params = new URLSearchParams({ limit: '200', ...(cursor ? { cursor } : {}) });
    const res = await session.page.request.get(`/api/evaluations?${params}`, asUser(session));
    expect(res.status()).toBe(200);
    const body = await res.json();
    ids.push(...body.data.map((row) => row.id));
    cursor = body.meta.nextCursor;
    if (!cursor) return ids;
  }
  throw new Error('The list never returned a null nextCursor.');
}

/** Answer every request to the Groundline origin outside /api from dist-web/ (the SPA entry for "/"). */
async function serveProductionBuild(context) {
  await context.route(
    (url) => url.origin === ORIGIN && !url.pathname.startsWith('/api'),
    async (route) => {
      const { pathname } = new URL(route.request().url());
      const file = path.join(DIST_DIR, pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, ''));
      if (!file.startsWith(DIST_DIR) || !existsSync(file) || statSync(file).isDirectory()) return route.fulfill({ status: 404, body: 'Not found' });
      return route.fulfill({ path: file });
    },
  );
}

test.describe('production build: a hidden record (W13)', () => {
  test.beforeAll(() => {
    test.setTimeout(300_000);
    const built = ensureAppBuild();
    expect(built.ok, built.output).toBe(true);
  });

  // @spec UI-PAGE-LOAD-007
  test('opening an evaluation the role cannot see sends one read and logs exactly one 404', async ({ browser }) => {
    test.setTimeout(240_000);
    const admin = await signInAs(browser, 'administrator');
    const ops = await signInAs(browser, 'ops_personnel');
    try {
      const visible = new Set(await listedIds(ops));
      let hidden = null;
      for (const id of await listedIds(admin)) {
        if (visible.has(id)) continue;
        if ((await ops.page.request.get(`/api/evaluations/${id}`, asUser(ops))).status() === 404) {
          hidden = id;
          break;
        }
      }
      expect(hidden, 'an evaluation the Operational Personnel user cannot see').not.toBeNull();

      const readPath = `/api/evaluations/${hidden}`;
      const reads = [];
      const logged404 = [];
      await serveProductionBuild(ops.context);
      ops.page.on('response', (response) => {
        if (response.request().method() === 'GET' && new URL(response.url()).pathname === readPath) reads.push(response.status());
      });
      ops.page.on('console', (message) => {
        if (message.type() === 'error' && /\b404\b/.test(message.text()) && (message.location().url ?? '').includes(readPath)) logged404.push(message.text());
      });

      await ops.page.goto(`/?production-build=w13#/evaluations/${hidden}`);
      await expect(ops.page.locator('html')).toHaveAttribute('data-dark-theme-gate', /^(open|closed)$/);
      expect(await ops.page.evaluate(() => [...document.scripts].some((s) => /\/assets\/.+\.js$/.test(s.getAttribute('src') ?? ''))), 'the production bundle is loaded').toBe(true);
      await expect(ops.page.getByRole('main').getByRole('heading', { level: 1 }).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
      // Let every effect and retry run before counting.
      await ops.page.waitForTimeout(2000);

      expect(reads, `GET ${readPath} answers`).toEqual([404]);
      expect(logged404, 'console 404s for the hidden record').toHaveLength(1);
    } finally {
      await ops.context.close();
      await admin.context.close();
    }
  });
});
