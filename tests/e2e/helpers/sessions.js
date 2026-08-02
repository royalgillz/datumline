// Role sessions for the browser tests against the seeded store on port 5174
// (sub-slice 3b, area B2; shared by the slice 3 scenarios that open one or
// more role sessions side by side).
//
//   ROLE_ACCOUNTS               the six START-HERE.txt test accounts keyed by
//                               role key, the same accounts as SEEDED_LOGINS
//                               in tests/helpers/server/seeded-server.js (kept
//                               here as data, so a Playwright worker never
//                               loads the server modules that helper imports).
//   signInAs(browser, roleKey)  a new browser context of its own (its own
//                               cookie jar, so sessions never share a user),
//                               signed in through the real sign-in screen and
//                               waiting on the routed page of `path`. Returns
//                               { context, page, account, user, watch }, where
//                               `watch` records console errors, page errors
//                               and /api requests from the first navigation.
//
// One browser profile represents one signed-in user (data-platform design,
// One stream per browser), so role sessions open side by side use separate
// contexts, as the showcase uses separate profiles or private windows.
// Several pages of one user's profile come from `context.newPage()`.
//
// Final location: tests/e2e/helpers/sessions.js (imports below are relative
// to that location).
//
// Test data only: the accounts and passwords are the fictional ones in
// START-HERE.txt.
import { expect, test } from '@playwright/test';

import { watchPage } from './dev-a11y-style.js';

export const ROLE_ACCOUNTS = Object.freeze({
  administrator: Object.freeze({ role: 'administrator', label: 'Administrator', email: 'admin@test.local', password: 'AdminTest2026!' }),
  qas: Object.freeze({ role: 'qas', label: 'QAS', email: 'qas@test.local', password: 'QasTest2026!' }),
  qa_lead: Object.freeze({ role: 'qa_lead', label: 'QA Lead', email: 'qalead@test.local', password: 'QaLeadTest2026!' }),
  ops_personnel: Object.freeze({ role: 'ops_personnel', label: 'Operational Personnel', email: 'operations@test.local', password: 'OpsTest2026!' }),
  ops_lead: Object.freeze({ role: 'ops_lead', label: 'Operational Lead', email: 'opslead@test.local', password: 'OpsLeadTest2026!' }),
  program_director: Object.freeze({ role: 'program_director', label: 'Program Director', email: 'director@test.local', password: 'DirectorTest2026!' }),
});

/** The role keys in START-HERE.txt order. */
export const ROLE_KEYS = Object.freeze(Object.keys(ROLE_ACCOUNTS));

const DEFAULT_VIEWPORT = Object.freeze({ width: 1280, height: 800 });

function baseUrl() {
  return test.info().project.use.baseURL ?? 'http://localhost:5174';
}

/** The signed-in user as GET /api/auth/me reports it, with the page's own cookies. */
export async function currentUser(page) {
  const res = await page.request.get('/api/auth/me');
  expect(res.status()).toBe(200);
  return (await res.json()).data.user;
}

/** Wait until the shell shows a routed page: the top bar and main with its h1. */
export async function expectShell(page) {
  await expect(page.getByRole('banner')).toBeVisible({ timeout: 30000 });
  await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toBeVisible({ timeout: 30000 });
}

/**
 * Sign in as the seeded account of `roleKey` in a new context, then open
 * `path` (default My Work, where sign-in lands).
 * @param {import('@playwright/test').Browser} browser
 * @param {string} roleKey
 * @param {{ path?: string, viewport?: { width: number, height: number } }} [options]
 */
export async function signInAs(browser, roleKey, { path = '#/work', viewport = DEFAULT_VIEWPORT } = {}) {
  const account = ROLE_ACCOUNTS[roleKey];
  if (!account) throw new Error(`No test account with role key ${roleKey}. Use one of ${ROLE_KEYS.join(', ')}.`);

  const context = await browser.newContext({ baseURL: baseUrl(), viewport });
  const page = await context.newPage();
  const watch = watchPage(page);

  await page.goto('/');
  const email = page.getByLabel('Work email', { exact: true });
  await expect(email).toBeVisible({ timeout: 30000 });
  await email.fill(account.email);
  await page.getByLabel('Password', { exact: true }).fill(account.password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/#\/work$/, { timeout: 30000 });
  await expectShell(page);

  if (path !== '#/work') {
    await page.evaluate((hash) => {
      window.location.hash = hash;
    }, path);
    await expectShell(page);
  }

  const user = await currentUser(page);
  expect(user.role).toBe(account.role);
  return { context, page, account, user, watch };
}
