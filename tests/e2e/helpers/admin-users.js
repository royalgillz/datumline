// Fixture users for the slice-10b browser flows against the seeded store on
// port 5174 (build slice 10, sub-slice 10b, area B14; decisions G161, G232
// and G243 in docs/research/slice10/decisions-10.md). The flows that need a
// user to lose access create that user themselves, so no seeded account and
// no seeded record changes owner (G243: the browser story runs on a fixture
// user the test creates).
//
//   createFixtureUser(adminPage, { role, programCodes, name })
//       creates an active user through POST /api/users as the Administrator
//       signed in on `adminPage`. The name starts "Zz Fixture" so the user
//       sorts after the seeded ones in every picker and list, and the email
//       is unique per call (@test.local). Resolves to the created user
//       projection (status `active`, sign-in not set up).
//   setupLinkFor(adminPage, userId, { purpose })
//       issues a `setup` (default) or `reset` link through
//       POST /api/users/:id/actions/issueSetupLink { baseVersion, purpose }.
//       The first response's `data` is `{ user, link, expiresAtIso }` (G232).
//       Resolves to { link, token, hash, expiresAtIso }, `hash` being the
//       `#/set-password?token=` route of the link.
//   passwordSetFor(token, password)
//       sets the password of a setup or reset token through the public
//       POST /api/auth/password/setup { token, password } from a request
//       context with no session. Resolves to the response's `email`.
//   signInFixtureUser(browser, adminPage, user, { viewport, password })
//       issues a setup link for `user`, sets `password` through it, and signs
//       the user in through the real sign-in screen in a new browser context
//       of its own (one profile per user, as tests/e2e/helpers/sessions.js
//       does for the seeded accounts). Resolves to { context, page, account,
//       user, watch } like signInAs, `user` read from GET /api/auth/me.
//   deactivatedUser(adminPage, userId, { reason })
//       deactivates a user through the API with the access-change rule: reads
//       POST /api/users/queries/accessChangePreview for status `inactive`,
//       then posts deactivate with every listed open-work ID in
//       `confirmedOpenWorkIds`. Resolves to { user, openWork }.
//
// Every write sends the Origin header, an Idempotency-Key and
// `X-Groundline-Expected-User` with the caller's own user ID, read from
// GET /api/auth/me, as the client does.
//
// Staged under tests/_pending/slice10/e2e/helpers/; the 10b pre-flight moves
// it to tests/e2e/helpers/admin-users.js by removing the `_pending/slice10/`
// segment, so the imports below are relative to that final place.
//
// Test data only: every name, email and password here is synthetic.
import crypto from 'node:crypto';

import { expect, request as playwrightRequest } from '@playwright/test';

import { watchPage } from './dev-a11y-style.js';
import { currentUser, expectShell } from './sessions.js';

const BASE_URL = 'http://localhost:5174';
const DEFAULT_VIEWPORT = Object.freeze({ width: 1280, height: 800 });

/** 24 characters, no part of any fixture email, not a common password (IAM-PWD-002 to 005). */
export const FIXTURE_PASSWORD = 'Harbor lantern meadow 26';

const ROLE_NAMES = Object.freeze({
  administrator: 'Administrator',
  qas: 'QAS',
  qa_lead: 'QA Lead',
  ops_personnel: 'Operations',
  ops_lead: 'Operations Lead',
  program_director: 'Director',
});

let sequence = 0;

async function userOf(request) {
  const res = await request.get(`${BASE_URL}/api/auth/me`);
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data.user;
}

function headers(user, extra = {}) {
  return { Origin: BASE_URL, 'Content-Type': 'application/json', 'X-Groundline-Expected-User': user.id, ...extra };
}

async function dataOf(res, status, what) {
  const text = await res.text();
  expect(res.status(), `${what}: ${text}`).toBe(status);
  return JSON.parse(text).data;
}

async function adminOf(adminPage) {
  const admin = await userOf(adminPage.request);
  expect(admin.role, 'the fixture helpers run as the Administrator').toBe('administrator');
  return admin;
}

async function post(adminPage, admin, path, data, status, what) {
  return dataOf(
    await adminPage.request.post(`${BASE_URL}${path}`, { headers: headers(admin, { 'Idempotency-Key': crypto.randomUUID() }), data }),
    status,
    what,
  );
}

async function readUser(adminPage, admin, userId) {
  return dataOf(await adminPage.request.get(`${BASE_URL}/api/users/${userId}`, { headers: headers(admin) }), 200, `Reading ${userId}`);
}

/** The raw token of a `...#/set-password?token=<token>` link, or null. */
export function tokenFromLink(link) {
  const match = /#\/set-password\?token=([^&]+)$/.exec(String(link ?? ''));
  return match ? decodeURIComponent(match[1]) : null;
}

/**
 * Create an active fixture user as the Administrator of `adminPage`.
 * @param {import('@playwright/test').Page} adminPage
 * @param {{ role: string, programCodes?: string[], name?: string }} options
 */
export async function createFixtureUser(adminPage, { role, programCodes = ['HAVEN'], name } = {}) {
  expect(ROLE_NAMES[role], `a known role key, not ${role}`).toBeTruthy();
  const admin = await adminOf(adminPage);
  sequence += 1;
  const stamp = `${Date.now().toString(36)}${sequence}`;
  const body = {
    name: name ?? `Zz Fixture ${ROLE_NAMES[role]} ${stamp}`,
    email: `fixture-${role.replace(/_/g, '-')}-${stamp}@test.local`,
    role,
    programCodes: role === 'administrator' ? [] : programCodes,
  };
  const user = await post(adminPage, admin, '/api/users', body, 201, `Creating the fixture ${role}`);
  expect(user.status).toBe('active');
  expect(user.email).toBe(body.email);
  return user;
}

/**
 * Issue a setup (or reset) link for `userId` as the Administrator of `adminPage`.
 * @param {import('@playwright/test').Page} adminPage
 * @param {string} userId
 * @param {{ purpose?: 'setup' | 'reset' }} [options]
 */
export async function setupLinkFor(adminPage, userId, { purpose = 'setup' } = {}) {
  const admin = await adminOf(adminPage);
  const current = await readUser(adminPage, admin, userId);
  const data = await post(adminPage, admin, `/api/users/${userId}/actions/issueSetupLink`, { baseVersion: current.version, purpose }, 200, `Issuing a ${purpose} link for ${userId}`);
  const token = tokenFromLink(data.link);
  expect(token, `the ${purpose} link ${data.link} carries a token`).toBeTruthy();
  return { link: data.link, token, hash: `#/set-password?token=${encodeURIComponent(token)}`, expiresAtIso: data.expiresAtIso };
}

/** Set a password through the public setup route from a context with no session. */
export async function passwordSetFor(token, password = FIXTURE_PASSWORD) {
  const anonymous = await playwrightRequest.newContext({ baseURL: BASE_URL });
  try {
    const res = await anonymous.post(`${BASE_URL}/api/auth/password/setup`, {
      headers: { Origin: BASE_URL, 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
      data: { token, password },
    });
    return (await dataOf(res, 200, 'Setting the fixture password')).email;
  } finally {
    await anonymous.dispose();
  }
}

/**
 * Give `user` a password and sign them in through the sign-in screen in a context of their own.
 * @param {import('@playwright/test').Browser} browser
 * @param {import('@playwright/test').Page} adminPage
 * @param {{ id: string, email: string, role: string }} user
 * @param {{ viewport?: { width: number, height: number }, password?: string }} [options]
 */
export async function signInFixtureUser(browser, adminPage, user, { viewport = DEFAULT_VIEWPORT, password = FIXTURE_PASSWORD } = {}) {
  const { token } = await setupLinkFor(adminPage, user.id);
  expect(await passwordSetFor(token, password)).toBe(user.email);

  const context = await browser.newContext({ baseURL: BASE_URL, viewport });
  const page = await context.newPage();
  const watch = watchPage(page);
  await page.goto('/');
  const email = page.getByLabel('Work email', { exact: true });
  await expect(email).toBeVisible({ timeout: 30000 });
  await email.fill(user.email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/#\/work$/, { timeout: 30000 });
  await expectShell(page);
  const me = await currentUser(page);
  expect(me.id).toBe(user.id);
  // The signed-out session check before sign-in answers 401, which the browser logs.
  watch.reset();
  return { context, page, account: { role: user.role, label: user.name, email: user.email, password }, user: me, watch };
}

/**
 * Deactivate `userId` as the Administrator of `adminPage`, confirming every open-work item the preview lists.
 * @param {import('@playwright/test').Page} adminPage
 * @param {string} userId
 * @param {{ reason?: string }} [options]
 */
export async function deactivatedUser(adminPage, userId, { reason = 'Left the pilot team for the test scenario.' } = {}) {
  const admin = await adminOf(adminPage);
  const current = await readUser(adminPage, admin, userId);
  const preview = await post(
    adminPage,
    admin,
    '/api/users/queries/accessChangePreview',
    { userId, role: current.role, programCodes: current.programCodes, status: 'inactive' },
    200,
    `Previewing the deactivation of ${userId}`,
  );
  const openWork = Array.isArray(preview) ? preview : preview.openWork;
  expect(Array.isArray(openWork), 'the preview lists open work').toBe(true);
  const confirmedOpenWorkIds = [...new Set(openWork.map((item) => item.id))];
  const user = await post(
    adminPage,
    admin,
    `/api/users/${userId}/actions/deactivate`,
    { baseVersion: current.version, reason, confirmedOpenWorkIds },
    200,
    `Deactivating ${userId}`,
  );
  expect(user.status).toBe('inactive');
  return { user, openWork };
}
