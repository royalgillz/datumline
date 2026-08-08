// The breach category change set flow with two role sessions against the
// seeded store on port 5174 (build slice 9, area A10; decisions G210, G211
// and G217 in docs/research/slice9/decisions-9.md). One serial describe:
//
//   1. The Program Director, who holds no draft at the anchor, renames a
//      standard category on #/breach-categories (row overflow menu, Rename in
//      a Sheet). The first edit creates the draft and saves the operation
//      through actions/update; a reload shows the renamed row again, from the
//      saved draft. The Program Director submits it for approval with a
//      reason ("On approval"); the Awaiting decision row appears in their My
//      Work.
//   2. The Administrator's "Approval needed" notice opens the change set
//      detail (NOTIF-LINK-006) with the rename in the operation list and the
//      DiffCard; the Administrator rejects it with a reason. The Program
//      Director is told, the Awaiting decision row leaves their My Work, and
//      the live category list never changed.
//
// The rename is rejected, so no other spec file sharing the store sees a
// changed category list (G217).
//
// Staged under tests/_pending/slice9/e2e/; the slice-9 pre-flight moves it to
// tests/e2e/, so the imports below are relative to that final place.
//
// Locators follow the SLA Governance Screens specs (G210: Create and Rename
// in a Sheet, the row overflow menu "More actions for {label}", the Sheet's
// "Label" field and "Rename" button, SaveStatus, "Submit for approval" and
// "Discard draft" above the list, SLA-SCREEN-032 and 033; G207 labels
// "Reject", "Submit for approval").
//
// Specs cited without a marker change: UI-WORK-SOURCE-021 (the Decide part)
// and DATA-BUILD-012 (two role sessions at once).
//
// Test data only: the seeded store is synthetic; every label and reason here
// is fictional.
import { expect, test } from '@playwright/test';

import {
  apiHeaders,
  BASE_URL,
  bell,
  detailUrl,
  listAll,
  LIVE_TIMEOUT,
  myWorkRow,
  openNotice,
  PROGRAM_CODE,
  shot,
  unreadCountOf,
} from './helpers/governance-flow.js';
import { signInAs } from './helpers/sessions.js';

const VIEWPORT = { width: 1440, height: 900 };
// A governance notice names the change by its subject; its entity chip carries the ID (NOTIF-TEXT-043 to 049).
const CHANGE = 'Breach categories change';
const NEW_LABEL = 'Test renamed category';
const SUBMIT_REASON = 'Clearer wording for the coaching reports next quarter.';
const REJECT_REASON = 'Keep the current wording until the reports are reviewed.';

test.describe.configure({ mode: 'serial' });

// @irreversible on every test of this serial flow (DATA-SEAM-021): it creates, submits and
// rejects a breach category change set, which stays in every governance list for the rest of
// the run, so the whole file runs in chromium-last.

let admin;
let director;
let category;
let changeSetId;

async function userOf(page) {
  const res = await page.request.get(`${BASE_URL}/api/auth/me`);
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data.user;
}

async function readChangeSet(page, id) {
  const user = await userOf(page);
  const res = await page.request.get(`${BASE_URL}/api/breach-category-change-sets/${id}`, { headers: apiHeaders(user) });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data;
}

/** The signed-in Program Director's own drafts in the program. */
async function ownDrafts(page) {
  const user = await userOf(page);
  const sets = await listAll(page, '/api/breach-category-change-sets', { programCode: PROGRAM_CODE, status: 'draft' });
  return sets.filter((s) => s.requestedByUserId === user.id);
}

async function myWorkItems(page) {
  const user = await userOf(page);
  const res = await page.request.post(`${BASE_URL}/api/work-items/queries/myWork`, { headers: apiHeaders(user), data: {} });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data.items;
}

async function goTo(page, hash) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
  await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toBeVisible({ timeout: LIVE_TIMEOUT });
}

/** The category list row (table row or list item) naming `label`. */
function categoryRow(page, label) {
  return page.getByRole('main').locator('tr, li').filter({ hasText: label }).last();
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  admin = await signInAs(browser, 'administrator', { viewport: VIEWPORT });
  director = await signInAs(browser, 'program_director', { viewport: VIEWPORT });
  // The signed-out session checks before sign-in answer 401 by design; watch the flow only.
  admin.watch.reset();
  director.watch.reset();
  const live = await listAll(director.page, '/api/breach-categories', { programCode: PROGRAM_CODE });
  category = live.filter((c) => c.kind === 'standard' && c.active).sort((a, b) => a.order - b.order)[0];
  expect(category, 'an active standard category').toBeTruthy();
});

test.afterAll(async () => {
  for (const s of [director, admin]) await s?.context.close();
});

test.afterEach(async () => {
  expect(admin.watch.consoleErrors, 'Administrator console errors').toEqual([]);
  expect(director.watch.consoleErrors, 'Program Director console errors').toEqual([]);
});

// @spec SLA-CHANGESET-005, UI-WORK-SOURCE-021, NOTIF-GOV-003, DATA-BUILD-012
test('the Program Director renames a category in a draft that survives a reload, then submits it for approval', { tag: '@irreversible' }, async () => {
  test.setTimeout(240_000);
  const page = director.page;
  expect(await ownDrafts(page), 'the Program Director holds no draft at the anchor').toEqual([]);
  const adminUnreadBefore = await unreadCountOf(admin.page);

  await goTo(page, '#/breach-categories');
  await expect(categoryRow(page, category.label)).toBeVisible({ timeout: LIVE_TIMEOUT });
  await shot(page, 'categories-flow-1-list-program_director-1440');

  // The row overflow menu, its Rename item, the Sheet's Label field and Rename button (SLA-SCREEN-032).
  await categoryRow(page, category.label).getByRole('button', { name: `More actions for ${category.label}` }).click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  const sheet = page.getByRole('dialog').last();
  await expect(sheet).toBeVisible();
  await sheet.getByLabel(/^Label/).fill(NEW_LABEL);
  const updateSent = page.waitForRequest((r) => r.method() === 'POST' && /\/api\/breach-category-change-sets\/BCS-[^/]+\/actions\/update$/.test(new URL(r.url()).pathname), { timeout: LIVE_TIMEOUT });
  await sheet.getByRole('button', { name: 'Rename' }).click();
  await expect(sheet).toBeHidden({ timeout: LIVE_TIMEOUT });

  // The first edit creates the draft and saves the rename through actions/update.
  const update = await updateSent;
  expect(update.postDataJSON().operations).toEqual([{ op: 'rename', breachCategoryId: category.id, label: NEW_LABEL }]);
  await expect
    .poll(async () => (await ownDrafts(page))[0]?.operations ?? null, { timeout: LIVE_TIMEOUT })
    .toEqual([{ op: 'rename', breachCategoryId: category.id, label: NEW_LABEL }]);
  changeSetId = (await ownDrafts(page))[0].id;
  await expect(page.getByText(/^Saved/).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
  await shot(page, 'categories-flow-1-draft-saved-program_director-1440');

  // A reload shows the renamed row again, from the saved draft.
  await page.reload();
  await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toBeVisible({ timeout: LIVE_TIMEOUT });
  await expect(categoryRow(page, NEW_LABEL)).toBeVisible({ timeout: LIVE_TIMEOUT });
  expect((await ownDrafts(page)).map((s) => s.id)).toEqual([changeSetId]);

  // Submit for approval with a reason, on approval.
  await page.getByRole('main').getByRole('button', { name: 'Submit for approval', exact: true }).click();
  const dialog = page.getByRole('dialog').last();
  await expect(dialog).toBeVisible();
  await dialog.getByLabel(/^Rationale/).fill(SUBMIT_REASON);
  const onApproval = dialog.getByRole('radio', { name: 'On approval' });
  if ((await onApproval.count()) > 0) await onApproval.check();
  await shot(page, 'categories-flow-1-submit-program_director-1440');
  await dialog.getByRole('button', { name: 'Submit for approval', exact: true }).click();
  await expect(dialog).toBeHidden({ timeout: LIVE_TIMEOUT });
  await expect.poll(async () => (await readChangeSet(page, changeSetId)).status, { timeout: LIVE_TIMEOUT }).toBe('pending_approval');

  // The Program Director waits on it; the Administrator is asked to decide.
  expect((await myWorkItems(page)).filter((i) => i.entity?.id === changeSetId).map((i) => i.waiting)).toEqual([true]);
  await goTo(page, '#/work');
  const toggle = page.locator('#main-content h2').filter({ hasText: /^\s*Waiting on others/i }).getByRole('button');
  if ((await toggle.count()) > 0 && (await toggle.first().getAttribute('aria-expanded')) === 'false') await toggle.first().click();
  await expect(myWorkRow(page, changeSetId)).toBeVisible({ timeout: LIVE_TIMEOUT });
  await shot(page, 'categories-flow-1-awaiting-decision-program_director-1440');
  await expect.poll(() => unreadCountOf(admin.page), { timeout: LIVE_TIMEOUT }).toBeGreaterThan(adminUnreadBefore);
});

// @spec NOTIF-LINK-006, NOTIF-LINK-008, NOTIF-GOV-006, SLA-CHANGESET-026, UI-WORK-SOURCE-021, DATA-BUILD-012
test('the Administrator opens the change set from the notice, rejects it, and the Program Director\'s waiting item leaves My Work', { tag: '@irreversible' }, async () => {
  test.setTimeout(240_000);
  expect(changeSetId, 'the submitted change set of the previous step').toBeTruthy();
  const adminPage = admin.page;
  const page = director.page;
  const directorUnreadBefore = await unreadCountOf(page);

  // The notice opens the change set detail with the proposed rename.
  await openNotice(adminPage, changeSetId, { also: `Approval needed: ${CHANGE}` });
  await expect(adminPage).toHaveURL(detailUrl(changeSetId), { timeout: LIVE_TIMEOUT });
  const main = adminPage.getByRole('main');
  await expect(main.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(main.getByText(/Arrives in slice \d+/)).toHaveCount(0);
  const operation = main.locator('ol > li').filter({ hasText: NEW_LABEL });
  await expect(operation, 'the rename in the operation list').toHaveCount(1);
  await expect(operation).toContainText(category.label);
  await expect(main).toContainText(SUBMIT_REASON);
  const changed = main.getByRole('region', { name: 'Changed fields' });
  await expect(changed.locator('tbody tr').filter({ hasText: NEW_LABEL })).toHaveCount(1);
  await shot(adminPage, 'categories-flow-2-landing-administrator-1440');

  // Reject with a reason.
  await main.getByRole('button', { name: 'Reject', exact: true }).click();
  const dialog = adminPage.getByRole('dialog').filter({ has: adminPage.getByRole('textbox') }).last();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('textbox').first().fill(REJECT_REASON);
  await dialog.getByRole('button', { name: 'Reject', exact: true }).click();
  await expect(dialog).toBeHidden({ timeout: LIVE_TIMEOUT });
  await expect.poll(async () => (await readChangeSet(adminPage, changeSetId)).status, { timeout: LIVE_TIMEOUT }).toBe('rejected');
  await expect(main).toContainText(REJECT_REASON, { timeout: LIVE_TIMEOUT });
  await shot(adminPage, 'categories-flow-2-rejected-administrator-1440');

  // The Decide item left the Administrator's My Work; the Program Director's waiting row leaves live.
  expect((await myWorkItems(adminPage)).filter((i) => i.entity?.id === changeSetId)).toEqual([]);
  await expect(myWorkRow(page, changeSetId)).toHaveCount(0, { timeout: LIVE_TIMEOUT });
  expect((await myWorkItems(page)).filter((i) => i.entity?.id === changeSetId)).toEqual([]);
  await shot(page, 'categories-flow-2-waiting-cleared-program_director-1440');

  // The requester is told, and the live list never changed.
  await expect.poll(() => unreadCountOf(page), { timeout: LIVE_TIMEOUT }).toBeGreaterThan(directorUnreadBefore);
  await bell(page).click();
  await expect(page.getByRole('dialog').locator('li').filter({ hasText: changeSetId }).filter({ hasText: `Rejected: ${CHANGE}` }).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
  await page.keyboard.press('Escape');
  const live = await listAll(page, '/api/breach-categories', { programCode: PROGRAM_CODE });
  expect(live.find((c) => c.id === category.id)?.label).toBe(category.label);
  expect(live.some((c) => c.label === NEW_LABEL)).toBe(false);
});
