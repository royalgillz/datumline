// The slice-2 sign-in run in Chromium against the seeded Groundline store
// (UI-NAV Sign-in Screen; IAM sign-in screen; MDATA organization display).
//
// Environment (forLater F11): Playwright's webServer seeds a disposable store
// (`node scripts/seed/generate.mjs --out .e2e-store/data.json --force`,
// outside test-results/, which Playwright empties when a run starts), then
// starts `npm run dev:app` (the Groundline server on
// 127.0.0.1:3101 and Vite on 5174) with GL_DATA_PATH pointing at that store,
// GL_DEMO_MODE=1 and GL_ENVIRONMENT_NAME 'Local pilot · synthetic data only'.
// The seeded organization settings come from scripts/seed/haven-config.json,
// whose supportContact is the MDATA default ''.
//
// The accounts are the six START-HERE.txt test accounts (test data only).
// Screenshots of the sign-in screen and, after sign-in, of My Work are written
// for every role under docs/research/slice2/screens/2h/after/, the "after"
// half of the sub-slice 2h before and after captures AGENTS.md asks for (the
// "before" half, taken before any 2h UI code changed, is in
// docs/research/slice2/screens/2h/before/); they are evidence for human
// review, never compared.
import { expect, test } from '@playwright/test';
import { mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SHOTS_DIR = path.join(REPO_ROOT, 'docs', 'research', 'slice2', 'screens', '2h', 'after');
const BEFORE_DIR = path.join(REPO_ROOT, 'docs', 'research', 'slice2', 'screens', '2h', 'before');
const VIEWPORT = { width: 1280, height: 800 };

// The START-HERE.txt accounts, in the order that file lists them.
const ACCOUNTS = Object.freeze([
  { role: 'administrator', label: 'Administrator', email: 'admin@test.local', password: 'AdminTest2026!' },
  { role: 'qas', label: 'QAS', email: 'qas@test.local', password: 'QasTest2026!' },
  { role: 'qa_lead', label: 'QA Lead', email: 'qalead@test.local', password: 'QaLeadTest2026!' },
  { role: 'ops_personnel', label: 'Operational Personnel', email: 'operations@test.local', password: 'OpsTest2026!' },
  { role: 'ops_lead', label: 'Operational Lead', email: 'opslead@test.local', password: 'OpsLeadTest2026!' },
  { role: 'program_director', label: 'Program Director', email: 'director@test.local', password: 'DirectorTest2026!' },
]);

// The placeholder My Work replaced; sign-in must land on the shipped screen instead.
const MY_WORK_PLACEHOLDER = 'Arrives in slice 3: My Work inbox';

function emailField(page) {
  return page.getByLabel('Work email', { exact: true });
}

function passwordField(page) {
  return page.getByLabel('Password', { exact: true });
}

function signInButton(page) {
  return page.getByRole('button', { name: 'Sign in', exact: true });
}

/** Open the app signed out and wait for the sign-in form. */
async function openSignIn(page) {
  await page.goto('/');
  await expect(emailField(page)).toBeVisible({ timeout: 30000 });
  await expect(passwordField(page)).toBeVisible();
}

async function signIn(page, account) {
  await emailField(page).fill(account.email);
  await passwordField(page).fill(account.password);
  await signInButton(page).click();
}

/** Wait until the routed My Work placeholder of slice 2 is shown. */
async function expectMyWork(page) {
  await expect(page).toHaveURL(/#\/work$/, { timeout: 30000 });
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('My Work', { timeout: 30000 });
  // The My Work screen, not its placeholder: a group header or the all-clear state of the seeded user's work.
  const main = page.locator('#main-content');
  await expect(main.getByRole('heading', { level: 2 }).or(main.getByText('Nothing assigned to you.', { exact: true })).first()).toBeVisible();
  await expect(page.getByText(MY_WORK_PLACEHOLDER, { exact: true })).toHaveCount(0);
  await expect(emailField(page)).toHaveCount(0);
}

async function capture(page, name) {
  await page.evaluate(() => document.fonts.ready);
  mkdirSync(SHOTS_DIR, { recursive: true });
  const file = path.join(SHOTS_DIR, `${name}.png`);
  expect(path.relative(BEFORE_DIR, file).startsWith('..'), 'never written into the before captures').toBe(true);
  await page.screenshot({ path: file, fullPage: true, animations: 'disabled' });
  expect(statSync(file).size).toBeGreaterThan(1000);
  return file;
}

/** The signed-in user as GET /api/auth/me reports it (the page's own cookies). */
async function currentUser(page) {
  const res = await page.request.get('/api/auth/me');
  expect(res.status()).toBe(200);
  const body = await res.json();
  return body.data.user;
}

/** Open the user menu (its trigger is named by the user's name) and select Sign out. */
async function signOut(page, userName) {
  await page.getByRole('banner').getByRole('button', { name: new RegExp(userName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
}

test.describe('sign-in against the seeded store', () => {
  test.use({ viewport: VIEWPORT });

  for (const account of ACCOUNTS) {
    // @spec UI-NAV-SIGNIN-005, UI-NAV-SIGNIN-017, IAM-SCREEN-016, UI-NAV-BOOT-010, IAM-CLIENT-002
    test(`signs in as the ${account.label} account, lands on My Work, keeps the user after reload and signs out`, async ({ page }) => {
      await openSignIn(page);
      await expect(emailField(page)).toHaveValue('');
      await expect(passwordField(page)).toHaveValue('');
      await capture(page, `signin-before-${account.role}`);

      await signIn(page, account);
      await expectMyWork(page);
      const user = await currentUser(page);
      expect(user.email).toBe(account.email);
      expect(user.role).toBe(account.role);
      await capture(page, `signin-after-${account.role}`);

      // A refresh restores the signed-in user and the current route.
      await page.reload();
      await expectMyWork(page);
      expect((await currentUser(page)).id).toBe(user.id);

      // Sign out returns to the sign-in screen, and the session is gone.
      await signOut(page, user.name);
      await expect(emailField(page)).toBeVisible({ timeout: 30000 });
      await expect(page.getByRole('heading', { level: 1, name: 'My Work' })).toHaveCount(0);
      const after = await page.request.get('/api/auth/me');
      expect(after.status()).toBe(401);
    });
  }

  // @spec UI-NAV-SIGNIN-012, IAM-SCREEN-006
  test('shows "Email or password is incorrect." for a wrong password and stays on the sign-in screen', async ({ page }) => {
    await openSignIn(page);
    await signIn(page, { email: 'qas@test.local', password: 'NotThePassword2026!' });
    const message = page.getByText('Email or password is incorrect.', { exact: true });
    await expect(message).toBeVisible({ timeout: 30000 });
    await expect(page.locator('[aria-live="polite"]').filter({ hasText: 'Email or password is incorrect.' })).toHaveCount(1);
    await expect(emailField(page)).toHaveValue('qas@test.local');
    await expect(page.getByRole('heading', { level: 1, name: 'My Work' })).toHaveCount(0);
    await capture(page, 'signin-wrong-password');
  });

  // @spec UI-NAV-SIGNIN-013, UI-NAV-SIGNIN-014, UI-NAV-SIGNIN-015, IAM-SCREEN-013, IAM-SCREEN-014
  test('a demo role chip fills only the email of its test account', async ({ page }) => {
    await openSignIn(page);
    const config = await (await page.request.get('/api/auth/config')).json();
    const demoUsers = config.data?.demoUsers ?? config.demoUsers;
    const qaLead = demoUsers.find((u) => u.email === 'qalead@test.local');
    expect(qaLead, 'demo mode lists the QA Lead test account').toBeTruthy();

    await passwordField(page).fill('');
    await page.getByRole('button', { name: new RegExp(`QA Lead|${qaLead.name}`) }).first().click();
    await expect(emailField(page)).toHaveValue('qalead@test.local');
    await expect(passwordField(page)).toHaveValue('');
  });

  // @spec UI-NAV-SIGNIN-020, MDATA-ORG-013
  test('shows no support line while the seeded supportContact is empty', async ({ page }) => {
    const branding = await (await page.request.get('/api/public/branding')).json();
    const held = branding.data ?? branding;
    expect(held.supportContact).toBe('');
    await openSignIn(page);
    await expect(page.getByText(/Support:/)).toHaveCount(0);
  });

  // @spec UI-NAV-SIGNIN-018, MDATA-ORG-010
  test('shows the environment line and the seeded organization endorsement line on the sign-in screen', async ({ page }) => {
    const branding = await (await page.request.get('/api/public/branding')).json();
    const held = branding.data ?? branding;
    await openSignIn(page);
    await expect(page.getByText('Local pilot · synthetic data only', { exact: true })).toBeVisible();
    await expect(page.getByText(held.endorsementLine, { exact: true }).first()).toBeVisible();
    const title = await page.title();
    expect(title).toMatch(/^.+ · Groundline$/);
    expect(title).not.toContain(held.organizationName);
  });
});
