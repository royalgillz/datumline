// Browser scenarios for Delete draft and Restore against the seeded store on
// port 5174 (build slice 4, sub-slice 4c, area C5). The QAS deletes their own
// seeded draft from the More actions menu (a ConfirmDialog, no reason), the
// open QAS Submission attempt closes as withdrawn and any open work
// notification on it closes as withdrawn (decision G94), and the QAS restores
// it from the deleted banner. The Administrator deletes a QAS draft with a
// reason and restores it, while a second session, the QAS on the same draft,
// sees the deleted banner arrive and leave live. Every page is checked for
// console errors and screenshotted to the test output.
//
// Staged under tests/_pending/e2e/; the 4c pre-flight moves it unchanged to
// tests/e2e/, so the imports below are relative to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// Groundline server (clock frozen at 2026-10-08T16:00:00.000Z, 12:00 EDT)
// and Vite on 5174. Drafts are picked at run time from the QAS's own list
// (GET /api/evaluations?status=draft) and read in full, never by a
// hard-coded ID; a draft whose deletion needs no breach documentation is
// preferred, and the breach fields are filled when the dialog shows them
// (G85). Each scenario restores what it deleted, but the writes change the
// store, so the scenarios run in order in one worker and the store is
// reseeded by the next Playwright webServer start.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Header:
// the More actions menu; Banners: Restore on the deleted banner;
// Confirmation policy; Dialogs from More actions: Delete draft and Restore;
// Action Panels: one intent per send with baseVersion and Idempotency-Key;
// Results, Errors, and Conflicts: the 2xx row with its success toast; the
// live replacement of a record while no form is dirty), the
// evaluation-workflow design (the `deleteDraft` and `restoreDraft` rows:
// deletion withdraws the open `qas_submission`, restore opens a continuation
// with the original start and deadline), the notifications design (Work
// Items: `workClosedReason` `withdrawn` for a draft deletion) and decisions
// G85, G93 and G94 in docs/research/slice4/decisions-4.md. The Administrator
// next-owner branch of the Restore dialog has no seeded case; its Playwright
// scenario is missing-owner-flow.spec.js, on a QAS it deactivates (G93).
//
// Partial in slice 4: UI-PAGE-HEADER-016, UI-PAGE-MODE-021,
// UI-PAGE-INTENT-001 and 002, UI-DS-FEED-003 (the later dialogs and panels).
//
// Test data only: the seeded store is synthetic.
import { expect, test } from '@playwright/test';

import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const LIVE_TIMEOUT = 30000;
const ADMIN_REASON = 'Delete and restore scenario: created against the wrong encounter.';
const BREACH_EXPLANATION = 'Delete and restore scenario: the draft was left past its deadline.';

test.describe.configure({ mode: 'serial' });

async function signedIn(browser, role, options) {
  const session = await signInAs(browser, role, options);
  session.watch.reset();
  return session;
}

function expectNoConsoleErrors(watch) {
  expect(watch.consoleErrors).toEqual([]);
}

function apiHeaders(user) {
  return { 'X-Groundline-Expected-User': user.id };
}

async function getData(session, path) {
  const res = await session.page.request.get(`${BASE_URL}${path}`, { headers: apiHeaders(session.user) });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data;
}

function main(page) {
  return page.getByRole('main');
}

function entryOf(record, action) {
  return (record.allowedActions ?? []).find((a) => (typeof a === 'string' ? a : a.action) === action) ?? null;
}

function needsBreach(record) {
  return Boolean(entryOf(record, 'deleteDraft')?.requires?.breach);
}

/**
 * The QAS's own live draft, read in full by `reader`, whose read offers
 * deleteDraft to `reader`; one needing no breach documentation first.
 * `skip` holds IDs another scenario already used.
 */
async function pickDraft(qas, reader, skip = new Set()) {
  const rows = (await getData(qas, '/api/evaluations?status=draft&limit=200')).filter(
    (row) => row.assignedQasUserId === qas.user.id && !row.deleted && !skip.has(row.id),
  );
  const candidates = [];
  for (const row of rows) {
    const record = await getData(reader, `/api/evaluations/${row.id}`);
    if (entryOf(record, 'deleteDraft')) candidates.push(record);
  }
  expect(candidates.length, 'the seeded QAS has a draft the reader may delete').toBeGreaterThan(0);
  return candidates.find((r) => !needsBreach(r)) ?? candidates[0];
}

async function openRecord(page, id) {
  await page.evaluate((hash) => {
    window.location.hash = hash;
  }, `#/evaluations/${id}`);
  await expect(main(page).getByRole('heading', { level: 1 })).toContainText(id, { timeout: LIVE_TIMEOUT });
}

/** The breach fields, when the dialog shows them (G85): the first category and an explanation. */
async function fillBreachIfShown(page, dialog) {
  const category = dialog.getByRole('combobox', { name: /Breach category/i });
  if ((await category.count()) === 0) return;
  await category.click();
  await page.getByRole('option').first().click();
  await dialog.getByLabel(/^Explanation/i).fill(BREACH_EXPLANATION);
  const other = dialog.getByLabel(/^Other reason/i);
  if ((await other.count()) > 0) await other.fill(BREACH_EXPLANATION);
}

function actionResponse(page, id, action) {
  return page.waitForResponse((res) => res.request().method() === 'POST' && new URL(res.url()).pathname === `/api/evaluations/${id}/actions/${action}`);
}

function deletedBanner(page) {
  return main(page).getByRole('alert').filter({ hasText: 'Deleted by' });
}

function restoreDialog(page) {
  return page.getByRole('dialog').filter({ has: page.getByRole('button', { name: 'Restore', exact: true }) });
}

/** Open work notifications of `session` on evaluation `id` (action or escalation items not yet closed). */
async function openWorkItems(session, id) {
  const items = await getData(session, '/api/notifications');
  return items.filter((n) => n.link?.entityId === id && n.workKey && !n.workClosedAtIso);
}

// ---------------------------------------------------------------------------

// @spec UI-PAGE-HEADER-016, UI-PAGE-MODE-021, UI-PAGE-CONFIRM-003, UI-PAGE-DIALOG-012, UI-PAGE-BANNER-004, UI-PAGE-CONFIRM-006, UI-PAGE-INTENT-001, UI-PAGE-INTENT-002, UI-DS-FEED-003, UI-DS-LABEL-001
test('the QAS deletes their own draft from More actions, its attempt and open work close as withdrawn, and Restore on the banner brings it back', async ({ browser }, testInfo) => {
  // Two sign-ins, live updates and closing the browser contexts outlast the default 90 s on a loaded machine.
  test.setTimeout(180_000);
  const qas = await signedIn(browser, 'qas');
  const { page, watch } = qas;
  try {
    const record = await pickDraft(qas, qas);
    const id = record.id;
    const openAttemptId = record.activeAttempt?.attemptId ?? null;
    const workBefore = await openWorkItems(qas, id);

    await openRecord(page, id);
    await expect(main(page).locator('[data-page-mode="score"]')).toHaveCount(1);
    await page.screenshot({ path: testInfo.outputPath('qas-draft-before-delete.png'), fullPage: true });

    // More actions lists Delete draft; choosing it opens the ConfirmDialog without changing the mode or the URL.
    const urlBefore = page.url();
    await main(page).getByRole('button', { name: 'More actions' }).click();
    const menu = page.getByRole('menu');
    await expect(menu.getByRole('menuitem')).toHaveText(['Delete draft']);
    await menu.getByRole('menuitem', { name: 'Delete draft' }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toBeVisible();
    await expect(main(page).locator('[data-page-mode="score"]')).toHaveCount(1);
    expect(page.url()).toBe(urlBefore);
    // The assigned QAS gives no reason.
    await expect(dialog.getByRole('textbox', { name: /reason/i })).toHaveCount(0);
    await fillBreachIfShown(page, dialog);
    await page.screenshot({ path: testInfo.outputPath('qas-delete-dialog.png'), fullPage: true });

    const deleted = actionResponse(page, id, 'deleteDraft');
    await dialog.getByRole('button', { name: 'Delete draft' }).click();
    const deleteResponse = await deleted;
    expect(deleteResponse.status(), await deleteResponse.text()).toBe(200);
    const deleteRequest = deleteResponse.request();
    expect(deleteRequest.headers()['idempotency-key']).toBeTruthy();
    expect(deleteRequest.postDataJSON().baseVersion).toBe(record.version);
    expect(deleteRequest.postDataJSON()).not.toHaveProperty('reason');

    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(page.getByRole('status').filter({ hasText: id }).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
    const banner = deletedBanner(page);
    await expect(banner).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(banner.getByRole('button', { name: 'Restore', exact: true })).toBeEnabled();
    await page.screenshot({ path: testInfo.outputPath('qas-draft-deleted.png'), fullPage: true });

    // The open QAS Submission attempt closed as withdrawn, and so did the open work on it (G94).
    const afterDelete = await getData(qas, `/api/evaluations/${id}`);
    expect(afterDelete.deleted).toBeTruthy();
    expect(afterDelete.deleted.byUserId).toBe(qas.user.id);
    if (openAttemptId) {
      const attempt = afterDelete.slaAttempts.find((a) => a.id === openAttemptId);
      expect(attempt?.closedAtIso, 'the attempt closed').toBeTruthy();
      expect(attempt.closureKind).toBe('withdrawn');
      expect(afterDelete.activeAttempt).toBeNull();
    }
    if (workBefore.length > 0) {
      const after = await getData(qas, '/api/notifications');
      for (const item of workBefore) {
        const now = after.find((n) => n.id === item.id);
        expect(now?.workClosedReason, `notification ${item.id}`).toBe('withdrawn');
      }
    }

    // Restore from the banner sends on its named button, a new intent on the deleted version.
    await banner.getByRole('button', { name: 'Restore', exact: true }).click();
    const restoreBox = restoreDialog(page);
    await expect(restoreBox).toBeVisible();
    await expect(restoreBox.getByRole('combobox')).toHaveCount(0);
    const restored = actionResponse(page, id, 'restoreDraft');
    await restoreBox.getByRole('button', { name: 'Restore', exact: true }).click();
    const restoreResponse = await restored;
    expect(restoreResponse.status(), await restoreResponse.text()).toBe(200);
    expect(restoreResponse.request().postDataJSON()).toEqual({ baseVersion: afterDelete.version });
    expect(restoreResponse.request().headers()['idempotency-key']).toBeTruthy();
    expect(restoreResponse.request().headers()['idempotency-key']).not.toBe(deleteRequest.headers()['idempotency-key']);
    await expect(page.getByRole('alertdialog')).toHaveCount(0);

    await expect(deletedBanner(page)).toHaveCount(0, { timeout: LIVE_TIMEOUT });
    await expect(main(page).locator('[data-page-mode="score"]')).toHaveCount(1, { timeout: LIVE_TIMEOUT });
    const afterRestore = await getData(qas, `/api/evaluations/${id}`);
    expect(afterRestore.deleted).toBeNull();
    if (openAttemptId) {
      expect(afterRestore.activeAttempt, 'a continuation attempt is open').not.toBeNull();
      expect(afterRestore.activeAttempt.deadlineIso).toBe(record.activeAttempt.deadlineIso);
    }
    await page.screenshot({ path: testInfo.outputPath('qas-draft-restored.png'), fullPage: true });
    expectNoConsoleErrors(watch);
  } finally {
    await qas.context.close();
  }
});

// @spec UI-PAGE-HEADER-016, UI-PAGE-DIALOG-012, UI-PAGE-CONFIRM-003, UI-PAGE-BANNER-004, UI-PAGE-CONFIRM-006, UI-PAGE-INTENT-001, UI-DS-FEED-003, UI-PAGE-MODE-021
test('the Administrator deletes a QAS draft with a reason and restores it, while the QAS on the same draft sees the deletion arrive and leave live', async ({ browser }, testInfo) => {
  // Two sign-ins, live updates and closing the browser contexts outlast the default 90 s on a loaded machine.
  test.setTimeout(180_000);
  const admin = await signedIn(browser, 'administrator');
  const qas = await signedIn(browser, 'qas');
  try {
    const record = await pickDraft(qas, admin);
    const id = record.id;

    await openRecord(qas.page, id);
    await expect(main(qas.page).locator('[data-page-mode="score"]')).toHaveCount(1);
    await openRecord(admin.page, id);
    await admin.page.screenshot({ path: testInfo.outputPath('admin-draft-before-delete.png'), fullPage: true });

    await main(admin.page).getByRole('button', { name: 'More actions' }).click();
    // More actions in Header order: Reassign stage owner while the draft's qas_submission attempt is open (G155), then Delete draft.
    await expect(admin.page.getByRole('menu').getByRole('menuitem')).toHaveText(entryOf(record, 'reassignSlaOwner') ? ['Reassign stage owner', 'Delete draft'] : ['Delete draft']);
    await admin.page.getByRole('menu').getByRole('menuitem', { name: 'Delete draft' }).click();
    const dialog = admin.page.getByRole('alertdialog');
    await expect(dialog).toBeVisible();
    // The Administrator is not the assigned QAS: a reason input.
    await dialog.getByRole('textbox', { name: /reason/i }).fill(ADMIN_REASON);
    await fillBreachIfShown(admin.page, dialog);
    await admin.page.screenshot({ path: testInfo.outputPath('admin-delete-dialog.png'), fullPage: true });

    const deleted = actionResponse(admin.page, id, 'deleteDraft');
    await dialog.getByRole('button', { name: 'Delete draft' }).click();
    const deleteResponse = await deleted;
    expect(deleteResponse.status(), await deleteResponse.text()).toBe(200);
    expect(deleteResponse.request().postDataJSON()).toMatchObject({ baseVersion: record.version, reason: ADMIN_REASON });
    expect(deleteResponse.request().headers()['idempotency-key']).toBeTruthy();

    await expect(admin.page.getByRole('status').filter({ hasText: id }).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
    const adminBanner = deletedBanner(admin.page);
    await expect(adminBanner).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(adminBanner).toContainText(ADMIN_REASON);

    // The QAS's clean page takes the deleted version live.
    const qasBanner = deletedBanner(qas.page);
    await expect(qasBanner).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(qasBanner).toContainText(ADMIN_REASON);
    await qas.page.screenshot({ path: testInfo.outputPath('qas-sees-admin-delete.png'), fullPage: true });

    // Restore from the Administrator's banner: the assigned QAS is active, so no next-owner field.
    await adminBanner.getByRole('button', { name: 'Restore', exact: true }).click();
    const restoreBox = restoreDialog(admin.page);
    await expect(restoreBox).toBeVisible();
    await expect(restoreBox.getByRole('combobox')).toHaveCount(0);
    await admin.page.screenshot({ path: testInfo.outputPath('admin-restore-dialog.png'), fullPage: true });
    const restored = actionResponse(admin.page, id, 'restoreDraft');
    await restoreBox.getByRole('button', { name: 'Restore', exact: true }).click();
    const restoreResponse = await restored;
    expect(restoreResponse.status(), await restoreResponse.text()).toBe(200);
    expect(restoreResponse.request().postDataJSON()).not.toHaveProperty('nextStageOwnerUserId');
    await expect(admin.page.getByRole('alertdialog')).toHaveCount(0);

    await expect(deletedBanner(admin.page)).toHaveCount(0, { timeout: LIVE_TIMEOUT });
    await expect(deletedBanner(qas.page)).toHaveCount(0, { timeout: LIVE_TIMEOUT });
    await expect(main(qas.page).locator('[data-page-mode="score"]')).toHaveCount(1, { timeout: LIVE_TIMEOUT });
    await admin.page.screenshot({ path: testInfo.outputPath('admin-draft-restored.png'), fullPage: true });
    await qas.page.screenshot({ path: testInfo.outputPath('qas-sees-admin-restore.png'), fullPage: true });

    expectNoConsoleErrors(admin.watch);
    expectNoConsoleErrors(qas.watch);
  } finally {
    await admin.context.close();
    await qas.context.close();
  }
});
