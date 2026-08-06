// Browser scenario for the review decision panel hosted by the pipeline side
// panel against the seeded store on port 5174 (build slice 5, sub-slice 5c,
// area A1): the QAS submits a fresh evaluation through the API and keeps its
// evaluation page open; the QA Lead finds its Submitted card on the pipeline
// board, opens the card's actions menu, chooses Close, not escalated, sees
// the side panel's review panel with that decision preselected, types the
// comment and closes it; the success toast shows, the panel stays open on the
// closed record and the card leaves the QA Lead review column on the next
// refetch; the QAS's open evaluation page shows the closure live. Pages are
// checked for console errors and screenshotted.
//
// Staged under tests/_pending/e2e/; the 5c pre-flight moves it unchanged to
// tests/e2e/, so the imports below are relative to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// Groundline server (clock frozen at the seed anchor) and Vite on 5174. The
// scenario creates its own submitted evaluation through
// tests/e2e/helpers/review-fixtures.js (decision G130, helper owned by 5c
// A7): createSubmittedEvaluation(request, { careNavigator, severity }) takes
// the QAS session's APIRequestContext (its cookies), sends the create with the
// Origin header and an Idempotency-Key, and resolves to the new evaluation's
// ID (or an object carrying `id`). A Medium severity keeps the Close, not
// escalated comment optional; the scenario types one anyway so the QAS can
// read it.
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (Evaluation
// Pipeline Board: Card, Side panel and its Rules; Build Slices row 5), the
// evaluation-page design (Page Modes: preselection from a pipeline card menu;
// Action Panels; Results: the success toast) and decisions G129 and G130 in
// docs/research/slice5/decisions-5.md.
//
// Test data only: the seeded store is synthetic.
import path from 'node:path';

import { expect, test } from '@playwright/test';

import { REPO_ROOT } from './helpers/dev-a11y-style.js';
import { createSubmittedEvaluation } from './helpers/review-fixtures.js';
import { signInAs } from './helpers/sessions.js';

const LIVE_TIMEOUT = 30000;
const SHOTS_DIR = path.join(REPO_ROOT, 'docs', 'research', 'slice5', 'screens', '5c', 'after');
const COMMENT = 'Scores match the call; the gaps are minor and need no coaching.';

test.describe.configure({ mode: 'serial' });

async function goToHash(page, hash) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
}

function cardOf(page, id) {
  return page.getByRole('main').locator(`[data-slot="board-card"][data-evaluation-id="${id}"]`);
}

function columnOf(page, status) {
  return page.getByRole('main').locator(`[data-slot="board-column"][data-status="${status}"]`);
}

// @spec UI-WORK-CARD-005, UI-WORK-CARD-006, UI-WORK-CARD-007, UI-WORK-PANEL-007, UI-WORK-PANEL-016, UI-WORK-PANEL-017, UI-WORK-NEXT-008, UI-PAGE-MODE-017, EVAL-ACTIONS-008, EVAL-ACTIONS-012
test('the QA Lead closes a submitted evaluation as not escalated from its card menu in the side panel, and the QAS sees the closure', async ({ browser }, testInfo) => {
  const qas = await signInAs(browser, 'qas');
  const lead = await signInAs(browser, 'qa_lead');
  try {
    qas.watch.reset();
    lead.watch.reset();

    const created = await createSubmittedEvaluation(qas.page.request, { severity: 'medium' });
    const id = typeof created === 'string' ? created : created.id;
    expect(id).toMatch(/^EV-\d+$/);

    // The QAS keeps the evaluation page open, awaiting review.
    await goToHash(qas.page, `#/evaluations/${id}`);
    await expect(qas.page.getByRole('main').getByRole('heading', { level: 1 })).toContainText(id, { timeout: LIVE_TIMEOUT });

    // The QA Lead's Submitted card carries the actions button; its menu lists the review decisions.
    const { page } = lead;
    await goToHash(page, '#/pipeline');
    const card = cardOf(page, id);
    await expect(card).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(columnOf(page, 'submitted').locator(`[data-evaluation-id="${id}"]`)).toHaveCount(1);
    await expect(page.getByRole('main').locator('[draggable="true"]')).toHaveCount(0);
    await page.getByRole('button', { name: `Actions for ${id}`, exact: true }).click();
    const menu = page.getByRole('menu');
    await expect(menu).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Close, not escalated', exact: true })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Return for rework', exact: true })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Assign to Operations', exact: true })).toBeVisible();
    await page.screenshot({ path: path.join(SHOTS_DIR, 'pipeline-card-review-menu-qa-lead-1280.png'), fullPage: false });

    // The side panel hosts the review panel with Close, not escalated preselected.
    await menu.getByRole('menuitem', { name: 'Close, not escalated', exact: true }).click();
    await expect.poll(() => new URL(page.url()).hash).toContain(`peek=${id}`);
    const panel = page.getByRole('dialog', { name: id, exact: true });
    await expect(panel).toBeVisible({ timeout: LIVE_TIMEOUT });
    const review = panel.locator('[data-shortcut-region]').filter({ has: page.getByRole('heading', { level: 2, name: 'Review decision' }) });
    await expect(review).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(review.getByRole('radio', { name: /^Close, not escalated/ })).toBeChecked();
    await review.getByRole('textbox', { name: /^Comment/i }).fill(COMMENT);
    await page.screenshot({ path: path.join(SHOTS_DIR, 'pipeline-side-panel-review-qa-lead-1280.png'), fullPage: false });

    const sent = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/evaluations/${id}/actions/closeNotEscalated` && response.request().method() === 'POST');
    await review.getByRole('button', { name: 'Close, not escalated', exact: true }).click();
    expect((await sent).status()).toBe(200);

    // Success toast, the closed record in the panel, no navigation away, the card gone from the review column.
    await expect(page.getByRole('status').filter({ hasText: id }).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(panel).toBeVisible();
    await expect(panel.getByRole('heading', { level: 2, name: 'Review decision' })).toHaveCount(0, { timeout: LIVE_TIMEOUT });
    await expect(panel).toContainText('Closed');
    await expect(columnOf(page, 'submitted').locator(`[data-evaluation-id="${id}"]`)).toHaveCount(0, { timeout: LIVE_TIMEOUT });
    await page.waitForTimeout(1000);
    expect(new URL(page.url()).hash).toMatch(new RegExp(`^#/pipeline.*peek=${id}`));
    await page.screenshot({ path: path.join(SHOTS_DIR, 'pipeline-side-panel-after-close-qa-lead-1280.png'), fullPage: false });
    await page.screenshot({ path: testInfo.outputPath('pipeline-side-panel-after-close-qa-lead.png'), fullPage: true });

    // The QAS's open page shows the decision live: Closed, with the QA Lead's comment.
    const qasMain = qas.page.getByRole('main');
    await expect(qasMain).toContainText('Closed', { timeout: LIVE_TIMEOUT });
    await expect(qasMain).toContainText(COMMENT, { timeout: LIVE_TIMEOUT });
    await qas.page.screenshot({ path: path.join(SHOTS_DIR, 'evaluation-closed-not-escalated-qas-1280.png'), fullPage: false });

    expect(lead.watch.consoleErrors, 'QA Lead console errors').toEqual([]);
    expect(qas.watch.consoleErrors, 'QAS console errors').toEqual([]);
  } finally {
    await lead.context.close();
    await qas.context.close();
  }
});
