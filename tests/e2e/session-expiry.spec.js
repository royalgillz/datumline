// Session expiry and re-authentication in Chromium against the seeded
// Groundline store on port 5174 (sub-slice 3b, area B3; shell-and-navigation
// design, Boot and Session States and Forced navigation; identity-access
// design, Client behavior).
//
// Staged under tests/_pending/e2e/; the 3b pre-flight moves it unchanged to
// tests/e2e/.
//
// The session ends by clearing the context's cookies, so the next request
// answers 401 UNAUTHENTICATED with reason missing. The next navigation is to
// the notification center, whose list read (slice 3) meets that 401. The
// accounts are the START-HERE.txt test accounts (test data only).
import { expect, test } from '@playwright/test';

const VIEWPORT = { width: 1280, height: 800 };
const QA_LEAD = { email: 'qalead@test.local', password: 'QaLeadTest2026!', role: 'qa_lead' };
const QAS = { email: 'qas@test.local', password: 'QasTest2026!', role: 'qas' };

/** Console errors, other than the browser's own log line for the expected 401 answers. */
function watchConsole(page) {
  const errors = [];
  page.on('console', (message) => {
    if (message.type() === 'error' && !/status of 401/.test(message.text())) errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(String(error)));
  return errors;
}

async function signIn(page, account) {
  await page.getByLabel('Work email', { exact: true }).fill(account.email);
  await page.getByLabel('Password', { exact: true }).fill(account.password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}

async function expectPage(page, hashPattern, heading) {
  await expect(page).toHaveURL(hashPattern, { timeout: 30000 });
  await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible({ timeout: 30000 });
}

/** Open the app signed out and sign in as `account`, landing on My Work. */
async function signInFresh(page, account) {
  await page.goto('/');
  await expect(page.getByLabel('Work email', { exact: true })).toBeVisible({ timeout: 30000 });
  await signIn(page, account);
  await expectPage(page, /#\/work$/, 'My Work');
}

/** End the session from the browser side, then navigate to the notification center. */
async function expireAndNavigate(page) {
  await page.context().clearCookies();
  await page.evaluate(() => {
    window.location.hash = '#/notifications';
  });
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible({ timeout: 30000 });
  return dialog;
}

async function sessionUser(page) {
  const res = await page.request.get('/api/auth/me');
  expect(res.status()).toBe(200);
  return (await res.json()).data.user;
}

test.describe('session expiry and re-authentication', () => {
  test.use({ viewport: VIEWPORT });

  // @spec UI-NAV-BOOT-019, UI-NAV-BOOT-020, UI-NAV-BOOT-023, IAM-CLIENT-013, IAM-CLIENT-014, DATA-LOAD-006
  test('the QA Lead re-authenticates in the dialog and returns to the same page', async ({ page }) => {
    const errors = watchConsole(page);
    await signInFresh(page, QA_LEAD);

    const dialog = await expireAndNavigate(page);
    await expect(dialog.getByText(QA_LEAD.email, { exact: false }).or(dialog.locator(`input[value="${QA_LEAD.email}"]`)).first()).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Sign in as someone else' })).toBeVisible();
    // The page stays mounted under the dialog.
    await expect(page).toHaveURL(/#\/notifications$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Notifications', includeHidden: true })).toHaveCount(1);
    await expect(page.getByLabel('Work email', { exact: true })).toHaveCount(0);

    const password = dialog.getByLabel('Password', { exact: true });
    await password.fill(QA_LEAD.password);
    await password.press('Enter');

    await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 30000 });
    await expectPage(page, /#\/notifications$/, 'Notifications');
    const user = await sessionUser(page);
    expect(user.email).toBe(QA_LEAD.email);
    expect(user.role).toBe(QA_LEAD.role);
    expect(errors).toEqual([]);
  });

  // @spec IAM-CLIENT-015, UI-NAV-FORCED-003
  test('"Sign in as someone else" discards the QA Lead page, and the QAS signing in lands on My Work', async ({ page }) => {
    const errors = watchConsole(page);
    await signInFresh(page, QA_LEAD);

    const dialog = await expireAndNavigate(page);
    await dialog.getByRole('button', { name: 'Sign in as someone else' }).click();

    await expect(page.getByLabel('Work email', { exact: true })).toBeVisible({ timeout: 30000 });
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1, name: 'Notifications', includeHidden: true })).toHaveCount(0);

    await signIn(page, QAS);
    await expectPage(page, /#\/work$/, 'My Work');
    const user = await sessionUser(page);
    expect(user.email).toBe(QAS.email);
    expect(user.role).toBe(QAS.role);
    expect(errors).toEqual([]);
  });
});
