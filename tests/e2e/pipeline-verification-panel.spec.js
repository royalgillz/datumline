// Browser scenario for the verification panel hosted by the pipeline side
// panel against the seeded store on port 5174 (build slice 6, sub-slice 6c,
// area C1): the QAS submits a fresh evaluation, the QA Lead assigns it to the
// seeded Operational Personnel user and that user submits the coaching, all
// through the API (decision G146). The QA Lead finds its Coaching to verify
// card on the pipeline board, opens the card's actions menu (Accept and close
// and Return to Operations, then Reassign stage owner under More actions from
// slice 7), chooses Accept and close, sees the side panel's
// verification panel with that decision preselected and accepts; the success
// toast shows, the panel stays open on the closed record and the card leaves
// the Coaching to verify column on the next refetch. The Operational
// Personnel user then sees the record under My coaching, Completed. Pages are
// checked for console errors and screenshotted.
//
// Staged under tests/_pending/slice6/e2e/; the 6b pre-flight (6c merged into 6b, G152) moves it to
// tests/e2e/ by removing the `_pending/slice6/` segment (G147), so the imports
// below are relative to that final place. The pattern is
// tests/e2e/pipeline-review-panel.spec.js (5c A1).
//
// Environment: playwright.config.js seeds a disposable store and starts the
// Groundline server (clock frozen at the seed anchor) and Vite on 5174. The
// scenario creates and consumes its own record through
// tests/e2e/helpers/review-fixtures.js and tests/e2e/helpers/coaching-
// fixtures.js, so its QA Lead Verification attempt is fresh and Accept and
// close needs no comment or breach documentation.
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (Evaluation
// Pipeline Board: Card, Side panel and its Rules; Build Slices row 6), the
// evaluation-page design (Page Modes: preselection from a pipeline card menu;
// Action Panels, the Verification row; Results: the success toast), the
// work-queues My coaching section (Completed) and decisions G136, G140 and
// G146 in docs/research/slice6/decisions-6.md.
//
// Test data only: the seeded store is synthetic.
import path from 'node:path';

import { expect, test } from '@playwright/test';

import { assignedToOps, coachingSubmitted } from './helpers/coaching-fixtures.js';
import { REPO_ROOT } from './helpers/dev-a11y-style.js';
import { createSubmittedEvaluation } from './helpers/review-fixtures.js';
import { signInAs } from './helpers/sessions.js';

const LIVE_TIMEOUT = 30000;
const SHOTS_DIR = path.join(REPO_ROOT, 'docs', 'research', 'slice6', 'screens', '6b', 'after');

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

/** A My coaching group: the section in main headed `name`. */
function group(page, name) {
  return page
    .getByRole('main')
    .locator('section')
    .filter({ has: page.getByRole('heading', { level: 2, name, exact: true }) });
}

// @spec UI-WORK-CARD-006, UI-WORK-CARD-007, UI-WORK-CARD-011, UI-WORK-PANEL-007, UI-WORK-PANEL-016, UI-WORK-PANEL-017, UI-PAGE-MODE-017, EVAL-ACTIONS-008, EVAL-ACTIONS-012
test('the QA Lead accepts a delivered coaching from its card menu in the side panel, and Operational Personnel see it under My coaching Completed', async ({ browser }, testInfo) => {
  test.setTimeout(240_000);
  const qas = await signInAs(browser, 'qas');
  const lead = await signInAs(browser, 'qa_lead');
  const ops = await signInAs(browser, 'ops_personnel');
  try {
    const created = await createSubmittedEvaluation(qas.page.request);
    const id = created.id;
    expect(id).toMatch(/^EV-\d+$/);
    await assignedToOps(lead.page.request, id, { opsUserId: ops.user.id });
    const delivered = await coachingSubmitted(ops.page.request, id);
    expect(delivered.status).toBe('coaching_delivered');
    lead.watch.reset();
    ops.watch.reset();

    // The QA Lead's Coaching to verify card carries the actions button; its menu lists the verification decisions.
    const { page } = lead;
    await goToHash(page, '#/pipeline');
    const card = cardOf(page, id);
    await expect(card).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(columnOf(page, 'coaching_delivered').locator(`[data-evaluation-id="${id}"]`)).toHaveCount(1);
    await expect(page.getByRole('main').locator('[draggable="true"]')).toHaveCount(0);
    await page.getByRole('button', { name: `Actions for ${id}`, exact: true }).click();
    const menu = page.getByRole('menu');
    await expect(menu).toBeVisible();
    // The decisions in the order of the record's allowedActions, as the verification panel lists its cards
    // (UI-WORK-CARD-011), then under the More actions label the open qa_lead_verification attempt's Reassign
    // stage owner (decision G155) and the two corrections EVAL allows a QA Lead on coaching_delivered, whose
    // dialogs the side panel hosts from slice 10 (UI-WORK-CARD-006; evaluation-workflow transition table).
    await expect(menu.getByRole('menuitem')).toHaveText([
      'Return to Operations',
      'Accept and close',
      'Reassign stage owner',
      'Correct encounter date and time',
      'Correct Care Navigator',
    ]);
    expect(
      await menu.evaluate((node) => {
        const label = [...node.querySelectorAll('*')].find((el) => el.textContent === 'More actions' && el.children.length === 0);
        const items = [...node.querySelectorAll('[role="menuitem"]')];
        const after = (a, b) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
        return Boolean(label) && after(items[0], label) && after(items[1], label) && items.slice(2).every((item) => after(label, item));
      }),
      'the decisions before the More actions label, Reassign stage owner and the corrections after it',
    ).toBe(true);
    await page.screenshot({ path: path.join(SHOTS_DIR, 'pipeline-card-verification-menu-qa-lead-1280.png'), fullPage: false });

    // The side panel hosts the verification panel with Accept and close preselected.
    await menu.getByRole('menuitem', { name: 'Accept and close', exact: true }).click();
    await expect.poll(() => new URL(page.url()).hash).toContain(`peek=${id}`);
    const panel = page.getByRole('dialog', { name: id, exact: true });
    await expect(panel).toBeVisible({ timeout: LIVE_TIMEOUT });
    const verification = panel.locator('[data-shortcut-region]').filter({ has: page.getByRole('heading', { level: 2, name: 'Verify coaching', exact: true }) });
    await expect(verification).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(verification.getByRole('radio', { name: /^Accept and close/ })).toBeChecked();
    await expect(verification.getByRole('radio', { name: /^Return to Operations/ })).not.toBeChecked();
    await page.screenshot({ path: path.join(SHOTS_DIR, 'pipeline-side-panel-verification-qa-lead-1280.png'), fullPage: false });

    const sent = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/evaluations/${id}/actions/acceptCoaching` && response.request().method() === 'POST');
    await verification.getByRole('button', { name: 'Accept and close', exact: true }).click();
    const res = await sent;
    expect(res.status(), await res.text()).toBe(200);

    // Success toast, the closed record in the panel, no navigation away, the card gone from Coaching to verify.
    await expect(page.getByRole('status').filter({ hasText: `${id} closed, coaching accepted` }).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(panel).toBeVisible();
    await expect(panel.getByRole('heading', { level: 2, name: 'Verify coaching' })).toHaveCount(0, { timeout: LIVE_TIMEOUT });
    await expect(panel).toContainText('Closed');
    await expect(columnOf(page, 'coaching_delivered').locator(`[data-evaluation-id="${id}"]`)).toHaveCount(0, { timeout: LIVE_TIMEOUT });
    expect(new URL(page.url()).hash).toMatch(new RegExp(`^#/pipeline.*peek=${id}`));
    await page.screenshot({ path: path.join(SHOTS_DIR, 'pipeline-side-panel-after-accept-qa-lead-1280.png'), fullPage: false });
    await page.screenshot({ path: testInfo.outputPath('pipeline-side-panel-after-accept-qa-lead.png'), fullPage: true });

    // The Operational Personnel user sees the accepted record under My coaching, Completed.
    await ops.page.goto('about:blank');
    await ops.page.goto('/#/evaluations');
    const completed = group(ops.page, 'Completed');
    await expect(completed).toHaveCount(1, { timeout: LIVE_TIMEOUT });
    await expect(completed.getByRole('link', { name: id, exact: true })).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(group(ops.page, 'Active').getByRole('link', { name: id, exact: true })).toHaveCount(0);
    await ops.page.screenshot({ path: path.join(SHOTS_DIR, 'my-coaching-completed-ops-personnel-1280.png'), fullPage: false });

    expect(lead.watch.consoleErrors, 'QA Lead console errors').toEqual([]);
    expect(ops.watch.consoleErrors, 'Operational Personnel console errors').toEqual([]);
  } finally {
    await ops.context.close();
    await lead.context.close();
    await qas.context.close();
  }
});
