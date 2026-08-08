// Browser scenarios for the pipeline card actions and the side panel's hosted
// Delete draft dialog against the seeded store on port 5174 (build slice 4,
// sub-slice 4c, area C8; decision G92): the Administrator expands the Draft
// column, reaches a draft card's actions button by Tab, opens its menu with
// Shift+F10, chooses Delete draft, fills the reason in the dialog the side
// panel hosts and deletes; the success toast shows, the panel stays open, the
// card leaves the Draft column on the next refetch; then the Administrator
// restores the draft from Recently deleted through the evaluation page's
// deleted banner. A QA Lead's board shows an actions button exactly on the
// cards whose allowed actions the side panel hosts (UI-WORK-CARD-005): the
// review and verification decisions (G140) and, from slice 7, Reassign stage
// owner on any card with an open stage attempt in the QA Lead's program,
// Draft cards included (UI-WORK-CARD-006, decision G155). Pages are checked
// for console errors and screenshotted.
//
// Staged under tests/_pending/e2e/; the 4c pre-flight moves it unchanged to
// tests/e2e/, so the imports below are relative to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// Groundline server (clock frozen at the seed anchor) and Vite on 5174. The
// draft is chosen by query, never by a fixed ID: a draft the Administrator
// may delete (`deleteDraft` among its row's allowedActions), other than the
// notification scenario's draft (EV-1150), one with no open SLA attempt
// first (an overdue attempt asks for breach documentation in the dialog,
// decision G85, which this scenario does not fill), then the highest ID so
// the scoring scenarios that pick a QAS draft from My Work order meet it last.
// The scenario deletes and restores it, so the store ends with the draft
// live again; the scenarios run in order in one worker.
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (Evaluation
// Pipeline Board: Card, Side panel, Keyboard; Table View and List
// Conventions: Recently deleted), the evaluation-page design (Dialogs from
// More actions: Delete draft with a reason when the actor is not the assigned
// QAS; Restore; Banners: the deleted banner offers Restore) and decisions G87,
// G90 and G92 in docs/research/slice4/decisions-4.md.
//
// Test data only: the seeded store is synthetic.
import path from 'node:path';

import { expect, test } from '@playwright/test';

import { REPO_ROOT } from './helpers/dev-a11y-style.js';
import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const LIVE_TIMEOUT = 30000;
const SHOTS_DIR = path.join(REPO_ROOT, 'docs', 'research', 'slice4', 'screens', '4c', 'after');
const NOTIFICATION_SCENARIO_DRAFT = 'EV-1150';
const DELETE_REASON = 'Duplicate draft created by mistake for the same call.';

test.describe.configure({ mode: 'serial' });

function apiHeaders(user, extra = {}) {
  return { Origin: BASE_URL, 'X-Groundline-Expected-User': user.id, ...extra };
}

const allows = (row, action) => (row.allowedActions ?? []).some((entry) => (entry?.action ?? entry) === action);

/** A draft the Administrator may delete: no open attempt first, then highest ID; the notification scenario's draft last. */
async function deletableDraft(admin) {
  const res = await admin.page.request.get(`${BASE_URL}/api/evaluations?status=draft&limit=100`, { headers: apiHeaders(admin.user) });
  expect(res.status(), await res.text()).toBe(200);
  const ids = (await res.json()).data
    .filter((row) => allows(row, 'deleteDraft'))
    .sort((a, b) => Number(Boolean(a.activeAttempt)) - Number(Boolean(b.activeAttempt)) || Number(b.id.slice(3)) - Number(a.id.slice(3)))
    .map((row) => row.id);
  const ordered = [...ids.filter((id) => id !== NOTIFICATION_SCENARIO_DRAFT), ...ids.filter((id) => id === NOTIFICATION_SCENARIO_DRAFT)];
  if (ordered.length === 0) throw new Error('No seeded draft the Administrator may delete; reseed the e2e store (restart the Playwright webServer).');
  return ordered[0];
}

async function goToHash(page, hash) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
}

function draftColumn(page) {
  return page.getByRole('main').locator('[data-slot="board-column"][data-status="draft"]');
}

function cardOf(page, id) {
  return page.getByRole('main').locator(`[data-slot="board-card"][data-evaluation-id="${id}"]`);
}

/** The hosted Delete draft dialog: a dialog holding its confirm button "Delete draft". */
function deleteDialog(page) {
  return page
    .locator('[role="dialog"], [role="alertdialog"]')
    .filter({ has: page.getByRole('button', { name: 'Delete draft', exact: true }) })
    .last();
}

// @spec UI-WORK-CARD-005, UI-WORK-CARD-006, UI-WORK-CARD-007, UI-WORK-KEY-002, UI-WORK-KEY-008, UI-WORK-PANEL-016, UI-WORK-PANEL-017, UI-WORK-PANEL-020, EVAL-ACTIONS-008, EVAL-ACTIONS-012, UI-WORK-TABLE-001, EVAL-DELETE-004
test('the Administrator deletes a draft from its card menu in the side panel and restores it from Recently deleted', async ({ browser }, testInfo) => {
  const admin = await signInAs(browser, 'administrator');
  const { page, watch } = admin;
  try {
    watch.reset();
    const id = await deletableDraft(admin);

    await goToHash(page, '#/pipeline');
    const toggle = draftColumn(page).getByRole('button', { name: /^Draft/ });
    await expect(toggle).toBeVisible({ timeout: LIVE_TIMEOUT });
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
    const card = cardOf(page, id);
    await expect(card).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(page.getByRole('main').locator('[draggable="true"]')).toHaveCount(0);

    // Tab from the card reaches its actions button; Shift+F10 on the card opens the menu.
    const actions = page.getByRole('button', { name: `Actions for ${id}`, exact: true });
    await card.focus();
    await page.keyboard.press('Tab');
    await expect(actions).toBeFocused();
    await card.focus();
    await page.keyboard.press('Shift+F10');
    const menu = page.getByRole('menu');
    await expect(menu).toBeVisible();
    await expect(menu.getByRole('menuitem')).toHaveText(['Delete draft']);
    await page.screenshot({ path: path.join(SHOTS_DIR, 'pipeline-card-menu-administrator-1280.png'), fullPage: false });
    await page.screenshot({ path: testInfo.outputPath('pipeline-card-menu-administrator.png'), fullPage: true });

    await menu.getByRole('menuitem', { name: 'Delete draft' }).click();
    await expect.poll(() => new URL(page.url()).hash).toContain(`peek=${id}`);
    // includeHidden: a modal dialog hosted over the sheet hides the sheet from the accessibility tree.
    const panel = page.getByRole('dialog', { name: id, exact: true, includeHidden: true });
    await expect(panel).toBeAttached({ timeout: LIVE_TIMEOUT });
    const dialog = deleteDialog(page);
    await expect(dialog).toBeVisible({ timeout: LIVE_TIMEOUT });
    await dialog.getByLabel(/Reason/i).fill(DELETE_REASON);
    await page.screenshot({ path: path.join(SHOTS_DIR, 'pipeline-delete-dialog-administrator-1280.png'), fullPage: false });

    const sent = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/evaluations/${id}/actions/deleteDraft` && response.request().method() === 'POST');
    await dialog.getByRole('button', { name: 'Delete draft', exact: true }).click();
    expect((await sent).status()).toBe(200);

    // The success toast names the record; the panel stays open on it; the card leaves the Draft column on the refetch.
    await expect(page.getByRole('status').filter({ hasText: id }).or(page.getByRole('alert').filter({ hasText: id })).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(deleteDialog(page)).toHaveCount(0);
    await expect(panel).toBeAttached();
    await expect(cardOf(page, id)).toHaveCount(0, { timeout: LIVE_TIMEOUT });
    await page.screenshot({ path: path.join(SHOTS_DIR, 'pipeline-after-delete-administrator-1280.png'), fullPage: false });
    await page.screenshot({ path: testInfo.outputPath('pipeline-after-delete-administrator.png'), fullPage: true });

    // Recently deleted lists it; its ID opens the evaluation page, whose deleted banner offers Restore.
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    await goToHash(page, '#/deleted');
    await expect(page.getByRole('main').getByRole('heading', { level: 1, name: 'Recently deleted' })).toBeVisible({ timeout: LIVE_TIMEOUT });
    const row = page.getByRole('main').getByRole('row').filter({ hasText: id });
    await expect(row).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(row).toContainText(DELETE_REASON);
    await expect(row).toContainText(admin.user.name);
    await page.screenshot({ path: path.join(SHOTS_DIR, 'recently-deleted-administrator-1280.png'), fullPage: false });

    await row.getByRole('link', { name: id, exact: true }).click();
    await expect.poll(() => new URL(page.url()).hash).toBe(`#/evaluations/${id}`);
    const restore = page.getByRole('main').getByRole('button', { name: 'Restore', exact: true });
    await expect(restore).toBeVisible({ timeout: LIVE_TIMEOUT });
    await restore.click();
    const restoreDialog = page.locator('[role="dialog"], [role="alertdialog"]').filter({ has: page.getByRole('button', { name: 'Restore', exact: true }) }).last();
    await expect(restoreDialog).toBeVisible();
    const restored = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/evaluations/${id}/actions/restoreDraft` && response.request().method() === 'POST');
    await restoreDialog.getByRole('button', { name: 'Restore', exact: true }).click();
    expect((await restored).status()).toBe(200);
    await expect(page.getByRole('main').getByText(/Deleted by .+ on .+:/)).toHaveCount(0, { timeout: LIVE_TIMEOUT });

    // Back on the board, the draft is a Draft card again.
    await goToHash(page, '#/pipeline');
    const toggleAgain = draftColumn(page).getByRole('button', { name: /^Draft/ });
    await expect(toggleAgain).toBeVisible({ timeout: LIVE_TIMEOUT });
    if ((await toggleAgain.getAttribute('aria-expanded')) !== 'true') await toggleAgain.click();
    await expect(cardOf(page, id)).toBeVisible({ timeout: LIVE_TIMEOUT });

    expect(watch.consoleErrors, 'Administrator console errors').toEqual([]);
  } finally {
    await admin.context.close();
  }
});

// The keys whose panel or dialog the side panel hosts: UI-PAGE's DECISION_ACTIONS_HOSTED
// (src/evaluation/ActionPanel.jsx) and PIPELINE_ACTIONS_HOSTED (src/work/PipelineSidePanel.jsx).
// Listed here because Playwright does not load the JSX modules that export them.
const SIDE_PANEL_HOSTED = Object.freeze([
  'closeNotEscalated', 'returnForRework', 'assignToOperations', 'saveCoachingDraft', 'submitCoaching', 'acceptCoaching', 'returnCoaching',
  'reassignSlaOwner', 'deleteDraft',
]);

/** The QA Lead's list rows for the board's columns, by ID, read through the API the board reads. */
async function rowsByIdOf(lead, statuses) {
  const byId = new Map();
  for (const status of statuses) {
    const res = await lead.page.request.get(`${BASE_URL}/api/evaluations?status=${status}&limit=200`, { headers: apiHeaders(lead.user) });
    expect(res.status(), await res.text()).toBe(200);
    for (const row of (await res.json()).data) byId.set(row.id, row);
  }
  return byId;
}

// @spec UI-WORK-CARD-005, UI-WORK-CARD-006
test("the QA Lead's board shows a card actions button exactly on the cards whose allowed actions the side panel hosts, and a Draft card menu lists only Reassign stage owner", async ({ browser }, testInfo) => {
  const lead = await signInAs(browser, 'qa_lead');
  const { page, watch } = lead;
  try {
    watch.reset();
    await goToHash(page, '#/pipeline');
    const toggle = draftColumn(page).getByRole('button', { name: /^Draft/ });
    await expect(toggle).toBeVisible({ timeout: LIVE_TIMEOUT });
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
    await expect(draftColumn(page).locator('[data-slot="board-card"]').first()).toBeVisible({ timeout: LIVE_TIMEOUT });

    const statuses = await page.getByRole('main').locator('[data-slot="board-column"]').evaluateAll((columns) => columns.map((c) => c.dataset.status));
    const rows = await rowsByIdOf(lead, statuses);
    const hosts = (id) => (rows.get(id)?.allowedActions ?? []).some((entry) => SIDE_PANEL_HOSTED.includes(entry?.action ?? entry));
    // Polled: the columns render while the board's reads settle, so one-off reads taken apart can race.
    await expect
      .poll(
        async () => {
          const cards = await page.getByRole('main').locator('[data-slot="board-card"]').evaluateAll((nodes) =>
            nodes.map((node) => ({
              id: node.dataset.evaluationId,
              button: document.querySelector(`main button[aria-label="Actions for ${node.dataset.evaluationId}"]`) != null,
            })),
          );
          const wrong = cards.filter((card) => !rows.has(card.id) || card.button !== hosts(card.id));
          return wrong.length === 0 ? `${cards.length} cards consistent` : `mismatch: ${wrong.map((c) => `${c.id} button=${c.button} row=${rows.has(c.id)}`).join(', ')}`;
        },
        { timeout: LIVE_TIMEOUT, message: 'a card has an actions button exactly when its allowed actions hold a side panel hosted key' },
      )
      .toMatch(/cards consistent$/);
    for (const button of await page.getByRole('main').getByRole('button', { name: /^Actions for / }).all()) {
      const name = await button.getAttribute('aria-label');
      expect(rows.has(name.replace('Actions for ', '')), `${name} names a card on the board`).toBe(true);
    }

    // A QA Lead Draft card with an open stage attempt: its menu lists Reassign stage owner alone.
    const draftWithActions = draftColumn(page).getByRole('button', { name: /^Actions for / });
    const draftButtons = await draftWithActions.count();
    for (const card of await draftColumn(page).locator('[data-slot="board-card"]').all()) {
      const id = await card.getAttribute('data-evaluation-id');
      if (hosts(id)) expect(rows.get(id).allowedActions.map((entry) => entry?.action ?? entry), id).toContain('reassignSlaOwner');
    }
    if (draftButtons > 0) {
      await draftWithActions.first().click();
      const menu = page.getByRole('menu');
      await expect(menu).toBeVisible();
      await expect(menu.getByRole('menuitem')).toHaveText(['Reassign stage owner']);
      await page.screenshot({ path: path.join(SHOTS_DIR, 'pipeline-card-menu-draft-qa-lead-1280.png'), fullPage: false });
      await page.keyboard.press('Escape');
    }
    await page.screenshot({ path: path.join(SHOTS_DIR, 'pipeline-qa-lead-1280.png'), fullPage: false });
    await page.screenshot({ path: testInfo.outputPath('pipeline-qa-lead.png'), fullPage: true });
    expect(watch.consoleErrors, 'QA Lead console errors').toEqual([]);
  } finally {
    await lead.context.close();
  }
});
