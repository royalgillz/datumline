// The user lifecycle with two sessions against the seeded store on port 5174
// (build slice 10, sub-slice 10b, area B14; decisions G222, G228 to G230 and
// G232 in docs/research/slice10/decisions-10.md): the Administrator and a new
// user the Administrator creates, in a second browser context of its own.
//
//   1. Create and set up. On #/users the Administrator opens New user, fills
//      the Sheet (name, email, role QAS, program HAVEN) and creates the user;
//      the user page offers "Create setup link" as the next step
//      (IAM-ADMIN-009). Create setup link shows the link once beside Copy
//      (G232). The new user opens the link's #/set-password?token= route in a
//      signed-out context: the set-password page renders standalone (G228),
//      the user sets a password and lands on the sign-in screen with Work
//      email filled in and Password empty (IAM-TOKEN-025, G229), then signs
//      in and reaches My Work.
//   2. Change password (G230). The new user opens the user menu, chooses
//      Change password, sends current and new password; the session stays
//      signed in (IAM-PWD-014). Signing out and in again with the new
//      password works and the old one is refused.
//   3. Access change with open work. The new user saves a draft (through the
//      API, as the QAS client does), so the user owns open work in HAVEN. The
//      Administrator edits the user's programs and removes HAVEN: the
//      access-change confirmation lists the draft from accessChangePreview,
//      and the update request carries its ID in `confirmedOpenWorkIds`
//      (IAM-ACCESS-008). The new user's open session shows "Your access was
//      updated by an Administrator" and the access-updated banner.
//   4. Deactivate. The Administrator deactivates the user through the same
//      confirmation; the new user's open session leaves for the sign-in
//      screen stating "Your account was deactivated", and signing in again is
//      refused.
//
// The fixture user is created inside the test (unique email, name starting
// "Zz Fixture"); no seeded account changes. The draft left behind is the
// fixture user's own and stays in HAVEN; the scenario runs in one worker.
//
// Locators. The user screens' layout is written in the 10b pre-flight (G222
// administration design); every locator that design may name differently is
// in UI below and marked "pre-flight: name". The request paths and bodies
// come from the identity-access design (User Directory actions, Setup,
// reset and link tokens, Access changes) and are fixed.
//
// Staged under tests/_pending/slice10/e2e/; the 10b pre-flight moves it to
// tests/e2e/ by removing the `_pending/slice10/` segment, so the imports
// below are relative to that final place. The Change password item and
// dialog are UI-NAV-SHELL-037 and 038 (G230).
//
// Test data only: every name, email and password here is synthetic.
import crypto from 'node:crypto';

import { expect, test } from '@playwright/test';

import { watchPage } from './helpers/dev-a11y-style.js';
import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const PRODUCT = 'Groundline';
const LIVE_TIMEOUT = 30000;
const VIEWPORT = { width: 1280, height: 800 };
const RUN = Date.now().toString(36);
const NEW_USER = Object.freeze({ name: `Zz Fixture Lifecycle ${RUN}`, email: `fixture-lifecycle-${RUN}@test.local` });
const FIRST_PASSWORD = 'Orchard window ribbon 41';
const SECOND_PASSWORD = 'Copper meadow lantern 57';
const DEACTIVATE_REASON = 'Left the pilot team for the lifecycle scenario.';

// ---------------------------------------------------------------------------
// Screen locators (G222 administration design, G228 to G230 shell rows)

const UI = Object.freeze({
  // pre-flight: name (users list page action and the create Sheet)
  newUserButton: (p) => p.getByRole('main').getByRole('button', { name: 'New user', exact: true }),
  createSheet: (p) => p.getByRole('dialog').filter({ has: p.getByRole('textbox', { name: /^Name/ }) }),
  createButton: (sheet) => sheet.getByRole('button', { name: 'Save', exact: true }),
  programCheckbox: (scope, code) => scope.getByRole('checkbox', { name: new RegExp(`\\b${code}\\b`) }),
  roleField: (sheet) => sheet.getByRole('combobox', { name: /^Role/ }),
  // pre-flight: name (user page commands: buttons or More actions items)
  setupLinkButton: (p) => p.getByRole('main').getByRole('button', { name: 'Create setup link', exact: true }),
  copyButton: (p) => p.getByRole('main').getByRole('button', { name: 'Copy', exact: true }),
  editButton: (p) => p.getByRole('main').getByRole('button', { name: 'Edit', exact: true }),
  editSheet: (p) => p.getByRole('dialog').filter({ has: p.getByRole('checkbox') }),
  saveButton: (sheet) => sheet.getByRole('button', { name: /^Save/ }),
  deactivateButton: (p) => p.getByRole('main').getByRole('button', { name: 'Deactivate', exact: true }),
  // pre-flight: name (the access-change confirmation of IAM-ACCESS-008)
  accessConfirm: (p) => p.getByRole('alertdialog'),
  // pre-flight: name (set-password page, G228)
  newPassword: (p) => p.getByLabel(/^New password/),
  confirmPassword: (p) => p.getByLabel(/^Confirm/),
  setPasswordButton: (p) => p.getByRole('button', { name: 'Set password', exact: true }),
  // pre-flight: name (Change password dialog, G230)
  currentPassword: (d) => d.getByLabel(/^Current password/),
  changeNewPassword: (d) => d.getByLabel(/^New password/),
  changePasswordButton: (d) => d.getByRole('button', { name: 'Change password', exact: true }),
});

test.describe.configure({ mode: 'serial' });

function main(page) {
  return page.getByRole('main');
}

function apiHeaders(user, extra = {}) {
  return { Origin: BASE_URL, 'Content-Type': 'application/json', 'X-Groundline-Expected-User': user.id, ...extra };
}

async function goToHash(page, hash) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
}

function isPost(res, pathname) {
  return res.request().method() === 'POST' && new URL(res.url()).pathname === pathname;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function meOf(page) {
  const res = await page.request.get(`${BASE_URL}/api/auth/me`);
  return { status: res.status(), user: res.status() === 200 ? (await res.json()).data.user : null };
}

/** Fill the sign-in screen and submit. */
async function submitSignIn(page, email, password) {
  await page.getByLabel('Work email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}

/** The signed-in top bar's user menu trigger, named by the user's name. */
function userMenuButton(page, userName) {
  return page.getByRole('banner').getByRole('button', { name: new RegExp(escapeRegExp(userName)) });
}

/** Open the user menu (its trigger is named by the user's name) and choose `item`. */
async function userMenuItem(page, userName, item) {
  await page.getByRole('banner').getByRole('button', { name: new RegExp(escapeRegExp(userName)) }).click();
  await page.getByRole('menuitem', { name: item, exact: true }).click();
}

/** A draft in HAVEN saved by the session's own QAS, as the scoring form's first save sends it. */
async function savedDraft(page, user) {
  const config = await page.request.post(`${BASE_URL}/api/programs/queries/draftConfig`, { headers: apiHeaders(user), data: { programCode: 'HAVEN' } });
  expect(config.status(), await config.text()).toBe(200);
  const cfg = (await config.json()).data;
  const res = await page.request.post(`${BASE_URL}/api/evaluations`, {
    headers: apiHeaders(user, { 'Idempotency-Key': crypto.randomUUID() }),
    data: {
      programCode: 'HAVEN',
      configRevision: cfg.configRevision,
      content: { careNavigatorId: cfg.careNavigators[0].careNavigatorId, mrn: `TST-LIFE-${RUN}`, encounterTypeId: cfg.encounterTypes[0].encounterTypeId, encounterLocal: '2026-10-07T10:15', results: {}, flags: {} },
    },
  });
  expect(res.status(), await res.text()).toBe(201);
  const record = (await res.json()).data;
  expect(record.status).toBe('draft');
  return record;
}

/** Confirm an access change: the dialog lists `id` among the open work; returns the request body sent to `action`. */
async function confirmAccessChange(page, userId, action, id) {
  const dialog = UI.accessConfirm(page);
  await expect(dialog).toBeVisible({ timeout: LIVE_TIMEOUT });
  await expect(dialog).toContainText(id);
  const sent = page.waitForResponse((res) => isPost(res, `/api/users/${userId}/actions/${action}`));
  // pre-flight: name (the confirm button names the effect)
  await dialog.getByRole('button', { name: /^(Confirm|Remove|Deactivate|Save)/ }).last().click();
  const res = await sent;
  expect(res.status(), await res.text()).toBe(200);
  return res.request().postDataJSON();
}

// @irreversible: it creates, changes and deactivates a user of its own, which stays in the shared user list, so it runs in chromium-last (DATA-SEAM-021).
// @spec IAM-ADMIN-009, IAM-TOKEN-025, UI-NAV-SIGNIN-008, IAM-PWD-014, IAM-ACCESS-008, UI-NAV-ROUTE-029, UI-NAV-ROUTE-040, UI-NAV-SHELL-037, UI-NAV-SHELL-038, UI-ADMIN-USER-004, UI-ADMIN-USER-010, UI-ADMIN-ACCESS-002
test('an Administrator creates a user and a setup link, the user sets a password, signs in and changes it, loses HAVEN through the access-change confirmation and is signed out when deactivated', { tag: '@irreversible' }, async ({ browser }, testInfo) => {
  test.setTimeout(360_000);
  const admin = await signInAs(browser, 'administrator', { path: '#/users', viewport: VIEWPORT });
  const newContext = await browser.newContext({ baseURL: BASE_URL, viewport: VIEWPORT });
  const userPage = await newContext.newPage();
  const userWatch = watchPage(userPage);
  try {
    admin.watch.reset();
    const adminPage = admin.page;

    // 1. Create the user from the New user Sheet.
    await expect(adminPage).toHaveTitle(`Users · ${PRODUCT}`, { timeout: LIVE_TIMEOUT });
    await UI.newUserButton(adminPage).click();
    const sheet = UI.createSheet(adminPage);
    await expect(sheet).toBeVisible({ timeout: LIVE_TIMEOUT });
    await sheet.getByRole('textbox', { name: /^Name/ }).fill(NEW_USER.name);
    await sheet.getByRole('textbox', { name: /email/i }).fill(NEW_USER.email);
    await UI.roleField(sheet).click();
    await adminPage.getByRole('option', { name: 'QAS', exact: true }).click();
    await UI.programCheckbox(sheet, 'HAVEN').check();
    const created = adminPage.waitForResponse((res) => isPost(res, '/api/users'));
    await UI.createButton(sheet).click();
    const createRes = await created;
    expect(createRes.status(), await createRes.text()).toBe(201);
    expect(createRes.request().postDataJSON()).toEqual({ name: NEW_USER.name, email: NEW_USER.email, role: 'qas', programCodes: ['HAVEN'] });
    const user = (await createRes.json()).data;

    // The user page offers Create setup link next.
    await expect.poll(() => new URL(adminPage.url()).hash, { timeout: LIVE_TIMEOUT }).toBe(`#/users/${user.id}`);
    await expect(adminPage).toHaveTitle(`${NEW_USER.name} · ${PRODUCT}`, { timeout: LIVE_TIMEOUT });
    await expect(UI.setupLinkButton(adminPage)).toBeVisible();
    const issued = adminPage.waitForResponse((res) => isPost(res, `/api/users/${user.id}/actions/issueSetupLink`));
    await UI.setupLinkButton(adminPage).click();
    const linkRes = await issued;
    expect(linkRes.status(), await linkRes.text()).toBe(200);
    expect(linkRes.request().postDataJSON()).toEqual({ baseVersion: user.version, purpose: 'setup' });
    const { link } = (await linkRes.json()).data;
    const match = /#\/set-password\?token=[^&\s]+$/.exec(link);
    expect(match, `the setup link ${link}`).toBeTruthy();
    // Shown once beside Copy (as text or a read-only box's value).
    const shown = main(adminPage).getByText(link, { exact: true }).or(main(adminPage).locator(`input[readonly][value="${link}"]`));
    await expect(shown.first()).toBeVisible();
    await expect(UI.copyButton(adminPage)).toBeVisible();
    await adminPage.screenshot({ path: testInfo.outputPath('user-setup-link-administrator.png'), fullPage: true });

    // The new user opens the link signed out: the set-password page, standalone.
    await userPage.goto(`/${match[0]}`);
    await expect(userPage).toHaveTitle(`Set password · ${PRODUCT}`, { timeout: LIVE_TIMEOUT });
    await expect(userPage.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(userPage.getByRole('navigation')).toHaveCount(0);
    await expect(userPage.getByText(NEW_USER.name)).toBeVisible({ timeout: LIVE_TIMEOUT });
    await UI.newPassword(userPage).fill(FIRST_PASSWORD);
    await UI.confirmPassword(userPage).fill(FIRST_PASSWORD);
    const setUp = userPage.waitForResponse((res) => isPost(res, '/api/auth/password/setup'));
    await UI.setPasswordButton(userPage).click();
    const setUpRes = await setUp;
    expect(setUpRes.status(), await setUpRes.text()).toBe(200);
    expect((await setUpRes.json()).data).toEqual({ email: NEW_USER.email });

    // The sign-in screen with the email filled in, the password empty; nothing in the URL or storage.
    const email = userPage.getByLabel('Work email', { exact: true });
    await expect(email).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(email).toHaveValue(NEW_USER.email);
    await expect(userPage.getByLabel('Password', { exact: true })).toHaveValue('');
    expect(userPage.url()).not.toContain(encodeURIComponent(NEW_USER.email));
    expect(userPage.url()).not.toContain(NEW_USER.email);
    const stored = await userPage.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
    expect(stored).not.toContain(NEW_USER.email);
    await userPage.screenshot({ path: testInfo.outputPath('sign-in-after-setup.png'), fullPage: true });
    await userPage.getByLabel('Password', { exact: true }).fill(FIRST_PASSWORD);
    await userPage.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(userPage).toHaveURL(/#\/work$/, { timeout: LIVE_TIMEOUT });
    // The sign-in screen has its own main h1 at the same hash, so wait for the signed-in top bar (UI-DS-BRAND-026).
    await expect(userMenuButton(userPage, NEW_USER.name)).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(main(userPage).getByRole('heading', { level: 1 })).toBeVisible({ timeout: LIVE_TIMEOUT });
    expect((await meOf(userPage)).user.id).toBe(user.id);
    // The signed-out checks before sign-in answer 401 and the token inspect runs once; count errors from here.
    userWatch.reset();

    // 2. Change password from the user menu; the session stays signed in.
    await userMenuItem(userPage, NEW_USER.name, 'Change password');
    const changeDialog = userPage.getByRole('dialog').filter({ has: userPage.getByRole('button', { name: 'Change password', exact: true }) });
    await expect(changeDialog).toBeVisible();
    await UI.currentPassword(changeDialog).fill(FIRST_PASSWORD);
    await UI.changeNewPassword(changeDialog).fill(SECOND_PASSWORD);
    const confirmField = changeDialog.getByLabel(/^Confirm/);
    if ((await confirmField.count()) > 0) await confirmField.fill(SECOND_PASSWORD);
    const changed = userPage.waitForResponse((res) => isPost(res, '/api/auth/password/change'));
    await UI.changePasswordButton(changeDialog).click();
    const changeRes = await changed;
    expect(changeRes.status(), await changeRes.text()).toBe(200);
    expect(changeRes.request().headers()['idempotency-key']).toBeTruthy();
    expect(changeRes.request().postDataJSON()).toEqual({ currentPassword: FIRST_PASSWORD, newPassword: SECOND_PASSWORD });
    await expect(changeDialog).toHaveCount(0);
    expect((await meOf(userPage)).status, 'the current session stays signed in').toBe(200);
    await expect(main(userPage).getByRole('heading', { level: 1 })).toBeVisible();

    // The new password signs in; the old one no longer does.
    await userMenuItem(userPage, NEW_USER.name, 'Sign out');
    await expect(userPage.getByLabel('Work email', { exact: true })).toBeVisible({ timeout: LIVE_TIMEOUT });
    await submitSignIn(userPage, NEW_USER.email, FIRST_PASSWORD);
    // The sign-in screen announces a refusal in its polite live region, as tests/e2e/sign-in.spec.js reads it.
    await expect(userPage.locator('[aria-live="polite"]').filter({ hasText: 'Email or password is incorrect.' })).toBeVisible({ timeout: LIVE_TIMEOUT });
    await submitSignIn(userPage, NEW_USER.email, SECOND_PASSWORD);
    await expect(userPage).toHaveURL(/#\/work$/, { timeout: LIVE_TIMEOUT });
    // The sign-in screen has its own main h1 at the same hash, so wait for the signed-in top bar (UI-DS-BRAND-026).
    await expect(userMenuButton(userPage, NEW_USER.name)).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(main(userPage).getByRole('heading', { level: 1 })).toBeVisible({ timeout: LIVE_TIMEOUT });
    // The refused sign-in answered 401 by design.
    userWatch.reset();

    // 3. Open work, then the Administrator removes HAVEN through the access-change confirmation.
    const me = (await meOf(userPage)).user;
    const draft = await savedDraft(userPage, me);
    await goToHash(adminPage, `#/users/${user.id}`);
    await adminPage.reload();
    await expect(UI.editButton(adminPage)).toBeVisible({ timeout: LIVE_TIMEOUT });
    await UI.editButton(adminPage).click();
    const editSheet = UI.editSheet(adminPage);
    await expect(editSheet).toBeVisible();
    await UI.programCheckbox(editSheet, 'HAVEN').uncheck();
    const previewed = adminPage.waitForResponse((res) => isPost(res, '/api/users/queries/accessChangePreview'));
    await UI.saveButton(editSheet).click();
    const previewRes = await previewed;
    expect(previewRes.status(), await previewRes.text()).toBe(200);
    expect(previewRes.request().postDataJSON()).toMatchObject({ userId: user.id, role: 'qas', programCodes: [], status: 'active' });
    await adminPage.screenshot({ path: testInfo.outputPath('access-change-confirm-administrator.png'), fullPage: true });
    const updateBody = await confirmAccessChange(adminPage, user.id, 'update', draft.id);
    expect(updateBody.programCodes).toEqual([]);
    expect(updateBody.confirmedOpenWorkIds).toEqual([draft.id]);

    // The new user's open session learns of it.
    await expect(userPage.getByRole('status').filter({ hasText: 'Your access was updated by an Administrator' }).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(userPage.getByText('Your access has changed. Pages and actions now follow your new access.')).toBeVisible({ timeout: LIVE_TIMEOUT });

    // Until the deactivation (whose refused requests the browser logs), the new user's session logged no error.
    expect(userWatch.consoleErrors, 'new user console errors').toEqual([]);

    // 4. Deactivate through the same confirmation; the new user is signed out.
    await UI.deactivateButton(adminPage).click();
    const reasonBox = UI.accessConfirm(adminPage).getByRole('textbox', { name: /reason/i });
    await expect(UI.accessConfirm(adminPage)).toBeVisible({ timeout: LIVE_TIMEOUT });
    if ((await reasonBox.count()) > 0) await reasonBox.fill(DEACTIVATE_REASON);
    const deactivateBody = await confirmAccessChange(adminPage, user.id, 'deactivate', draft.id);
    expect(deactivateBody.confirmedOpenWorkIds).toEqual([draft.id]);
    await expect(main(adminPage)).toContainText('Inactive', { timeout: LIVE_TIMEOUT });

    await expect(userPage.getByLabel('Work email', { exact: true })).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(userPage.getByText('Your account was deactivated')).toBeVisible();
    await expect(userPage.getByRole('banner')).toHaveCount(0);
    expect((await meOf(userPage)).status).toBe(401);
    await userPage.screenshot({ path: testInfo.outputPath('deactivated-signed-out.png'), fullPage: true });
    // The deactivated user cannot sign in again.
    await submitSignIn(userPage, NEW_USER.email, SECOND_PASSWORD);
    await expect(userPage.locator('[aria-live="polite"]').filter({ hasText: 'This account is inactive.' })).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(userPage.getByRole('banner')).toHaveCount(0);

    expect(admin.watch.consoleErrors, 'Administrator console errors').toEqual([]);
  } finally {
    await newContext.close();
    await admin.context.close();
  }
});
