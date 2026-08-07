// Browser scenario for the Reassign stage owner dialog hosted by the
// pipeline side panel against the seeded store on port 5174 (build slice 7,
// sub-slice 7c, area C2): the QAS submits a fresh evaluation through the API,
// so its open QA Lead Review attempt is in the QA Lead pool; the
// Administrator at `#/pipeline?lanes=owner` finds its card in the "QA Lead
// pool" lane, chooses Reassign stage owner from the card's actions menu and
// reassigns the stage to the named QA Lead in the side panel; the success
// toast shows, the panel stays open with the new owner, and on the column
// re-read the card stays in the QA Lead review column with the new owner
// line, in the QA Lead's lane; the QA Lead's own board shows the card with
// their name. The Administrator then dirties the dialog again and presses
// the scrim: the unsaved-changes dialog asks before anything changes, Stay
// keeps the typed reason, and Leave without saving closes the dialog with
// nothing sent. Pages are checked for console errors and screenshotted.
//
// Staged under tests/_pending/slice7/e2e/; the 7c pre-flight moves it
// unchanged to tests/e2e/, so the imports below are relative to that final
// place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// Groundline server (clock frozen at the seed anchor) and Vite on 5174. The
// scenario drives its own fresh record through
// tests/e2e/helpers/review-fixtures.js `createSubmittedEvaluation` (G175), so
// it starves no other scenario; the reassignment itself is the UI under test,
// so tests/e2e/helpers/reassign-fixtures.js (the API reassignment) is not
// needed here.
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (Evaluation
// Pipeline Board: Card, Side panel and its Rules, including "After a
// reassignment the card stays in its column with the new owner, and under
// `lanes=owner` it moves to the new owner's lane on the same re-read.";
// Swimlanes and presets; Build Slices row 7), the evaluation-page design
// (Dialogs from More actions: Reassign stage owner; Results: the success
// toast "{ID} reassigned to {name}"), the shell-and-navigation design
// (Unsaved-Changes Guard) and decisions G155, G156, G159, G174 and G175 in
// docs/research/slice7/decisions-7.md.
//
// Partial in slice 7 (G174): the specs cited cover the Reassign dialog (the
// correction and Reopen dialogs are slice 10's); the markers are [x].
//
// Test data only: the seeded store is synthetic.
import path from 'node:path';

import { expect, test } from '@playwright/test';

import { REPO_ROOT } from './helpers/dev-a11y-style.js';
import { createSubmittedEvaluation } from './helpers/review-fixtures.js';
import { signInAs } from './helpers/sessions.js';

const LIVE_TIMEOUT = 30000;
const SHOTS_DIR = path.join(REPO_ROOT, 'docs', 'research', 'slice7', 'screens', '7', 'after');
const POOL = 'QA Lead pool';
const REASON = 'The QA Lead takes this review while the pool is short this week.';
const SECOND_REASON = 'Moving it back to the pool for the morning shift.';

test.describe.configure({ mode: 'serial' });

async function goToHash(page, hash) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
}

function cardOf(page, id) {
  return page.getByRole('main').locator(`[data-slot="board-card"][data-evaluation-id="${id}"]`);
}

/** The status column a card is listed in, in the plain and the lanes layout. */
function columnOf(card) {
  return card.locator('xpath=ancestor::*[@data-board-list][1]').getAttribute('data-board-list');
}

function laneOf(card) {
  return card.locator('xpath=ancestor::*[@data-slot="board-lane"][1]').getAttribute('aria-label');
}

/** The hosted Reassign stage owner dialog: the dialog holding the button named exactly "Reassign". */
function reassignDialog(page) {
  return page.getByRole('dialog').filter({ has: page.getByRole('button', { name: 'Reassign', exact: true }) });
}

function guardDialog(page) {
  return page.locator('[role="dialog"], [role="alertdialog"]').filter({ hasText: 'Leave without saving?' });
}

async function chooseOwner(page, dialog, name) {
  await dialog.getByRole('combobox').click();
  await page.getByRole('option', { name, exact: true }).click();
}

// @spec UI-WORK-PANEL-011, UI-WORK-PANEL-016, UI-WORK-PANEL-017
test('the Administrator reassigns a pooled review to the QA Lead from the owner-lane board, and a dirty dialog asks before the scrim closes it', async ({ browser }, testInfo) => {
  const qas = await signInAs(browser, 'qas');
  const admin = await signInAs(browser, 'administrator');
  const lead = await signInAs(browser, 'qa_lead');
  try {
    admin.watch.reset();
    lead.watch.reset();
    const leadName = lead.user.name;
    expect(leadName).toBeTruthy();

    const created = await createSubmittedEvaluation(qas.page.request);
    const id = typeof created === 'string' ? created : created.id;
    expect(id).toMatch(/^EV-\d+$/);
    const reassignPath = `/api/evaluations/${id}/actions/reassignSlaOwner`;
    let reassignSends = 0;
    admin.page.on('request', (request) => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === reassignPath) reassignSends += 1;
    });

    // The fresh card sits in the QA Lead pool lane of the QA Lead review column.
    const { page } = admin;
    await goToHash(page, '#/pipeline?lanes=owner');
    const card = cardOf(page, id);
    await expect(card).toBeVisible({ timeout: LIVE_TIMEOUT });
    expect(await laneOf(card)).toBe(POOL);
    expect(await columnOf(card)).toBe('submitted');
    await expect(card).toContainText(`Owner: ${POOL}`);
    await page.screenshot({ path: path.join(SHOTS_DIR, 'pipeline-owner-lanes-before-reassign-administrator-1280.png'), fullPage: false });

    // The card menu opens the side panel hosting the Reassign dialog.
    await page.getByRole('button', { name: `Actions for ${id}`, exact: true }).click();
    await page.getByRole('menu').getByRole('menuitem', { name: 'Reassign stage owner', exact: true }).click();
    await expect.poll(() => new URL(page.url()).hash).toContain(`peek=${id}`);
    // includeHidden: the hosted dialog marks the sheet under it aria-hidden.
    const panel = page.getByRole('dialog', { name: id, exact: true, includeHidden: true });
    await expect(panel).toBeAttached({ timeout: LIVE_TIMEOUT });
    const dialog = reassignDialog(page);
    await expect(dialog).toBeVisible({ timeout: LIVE_TIMEOUT });
    await chooseOwner(page, dialog, leadName);
    await dialog.getByRole('textbox', { name: /reason/i }).fill(REASON);
    await page.screenshot({ path: path.join(SHOTS_DIR, 'pipeline-side-panel-reassign-administrator-1280.png'), fullPage: false });

    const sent = page.waitForResponse((response) => new URL(response.url()).pathname === reassignPath && response.request().method() === 'POST');
    await dialog.getByRole('button', { name: 'Reassign', exact: true }).click();
    expect((await sent).status()).toBe(200);

    // PANEL-016: the toast, the dialog gone, the panel open on the record with its new owner.
    await expect(page.getByRole('status').filter({ hasText: `${id} reassigned to ${leadName}` }).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(reassignDialog(page)).toHaveCount(0);
    await expect(panel).toBeVisible();
    await expect(panel).toContainText(leadName, { timeout: LIVE_TIMEOUT });
    expect(new URL(page.url()).hash).toMatch(new RegExp(`^#/pipeline.*peek=${id}`));

    // PANEL-017 with G159: same column, new owner line, the QA Lead's lane.
    await expect(card).toContainText(`Owner: ${leadName}`, { timeout: LIVE_TIMEOUT });
    await expect.poll(() => laneOf(card), { timeout: LIVE_TIMEOUT }).toBe(leadName);
    expect(await columnOf(card)).toBe('submitted');
    await page.screenshot({ path: path.join(SHOTS_DIR, 'pipeline-owner-lanes-after-reassign-administrator-1280.png'), fullPage: false });
    await page.screenshot({ path: testInfo.outputPath('pipeline-owner-lanes-after-reassign-administrator.png'), fullPage: true });

    // The QA Lead's board shows the card with their name in the same column.
    await goToHash(lead.page, '#/pipeline?lanes=owner');
    const leadCard = cardOf(lead.page, id);
    await expect(leadCard).toContainText(`Owner: ${leadName}`, { timeout: LIVE_TIMEOUT });
    expect(await columnOf(leadCard)).toBe('submitted');
    expect(await laneOf(leadCard)).toBe(leadName);
    await lead.page.screenshot({ path: path.join(SHOTS_DIR, 'pipeline-owner-lanes-after-reassign-qa-lead-1280.png'), fullPage: false });

    // PANEL-011, scrim: a dirty dialog asks before anything changes.
    await panel.getByRole('button', { name: /More actions/i }).click();
    await page.getByRole('menu').getByRole('menuitem', { name: 'Reassign stage owner', exact: true }).click();
    const again = reassignDialog(page);
    await expect(again).toBeVisible({ timeout: LIVE_TIMEOUT });
    await chooseOwner(page, again, POOL);
    await again.getByRole('textbox', { name: /reason/i }).fill(SECOND_REASON);
    const hashBefore = new URL(page.url()).hash;

    const box = await again.boundingBox();
    expect(box, 'the dialog is laid out').not.toBeNull();
    await page.mouse.click(Math.max(4, box.x / 2), Math.max(4, box.y / 2)); // the scrim, outside the dialog and left of the sheet
    const guard = guardDialog(page);
    await expect(guard).toBeVisible({ timeout: LIVE_TIMEOUT });
    expect(new URL(page.url()).hash).toBe(hashBefore);
    await expect(panel).toBeAttached();
    await page.screenshot({ path: path.join(SHOTS_DIR, 'pipeline-side-panel-reassign-guard-administrator-1280.png'), fullPage: false });

    await guard.getByRole('button', { name: 'Stay', exact: true }).click();
    await expect(guard).toHaveCount(0);
    await expect(again.getByRole('textbox', { name: /reason/i })).toHaveValue(SECOND_REASON);
    expect(new URL(page.url()).hash).toBe(hashBefore);

    await page.mouse.click(Math.max(4, box.x / 2), Math.max(4, box.y / 2));
    await expect(guard).toBeVisible({ timeout: LIVE_TIMEOUT });
    await guard.getByRole('button', { name: 'Leave without saving', exact: true }).click();
    await expect(guard).toHaveCount(0);
    await expect(reassignDialog(page)).toHaveCount(0, { timeout: LIVE_TIMEOUT });
    expect(reassignSends, 'only the first reassignment was sent').toBe(1);
    await expect(card).toContainText(`Owner: ${leadName}`);

    expect(admin.watch.consoleErrors, 'Administrator console errors').toEqual([]);
    expect(lead.watch.consoleErrors, 'QA Lead console errors').toEqual([]);
  } finally {
    await lead.context.close();
    await admin.context.close();
    await qas.context.close();
  }
});
