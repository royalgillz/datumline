// Browser scenario for the bulk Assign to Operations flow against the seeded
// store on port 5174 (build slice 5, sub-slice 5c, area A3): the QAS submits
// three fresh evaluations through the API, one of them Critical (High or
// Critical is one eligibility rule, and the seeded HAVEN program offers
// `medium` and `critical` flags only, helpers/review-fixtures.js); the QA Lead
// selects all three on the Evaluations list, starts Assign to Operations from
// the bulk bar, sees the High one listed as "Not included" with its reason,
// chooses the assignee, reads the restated effect and confirms; the request
// carries only the two eligible items with the versions seen and an
// Idempotency-Key; the result dialog reports "Applied: 2" and "Not applied:
// 0" with no success toast and no Next in My Work; the Operational Lead then
// sees the two assigned evaluations in the With Operations column of the
// pipeline board. Pages are checked for console errors and screenshotted.
//
// Staged under tests/_pending/e2e/; the 5c pre-flight moves it unchanged to
// tests/e2e/, so the imports below are relative to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// Groundline server (clock frozen at the seed anchor) and Vite on 5174. The
// scenario creates its own submitted evaluations through
// tests/e2e/helpers/review-fixtures.js (decision G130, helper owned by 5c
// A7): createSubmittedEvaluation(request, { careNavigator, severity }) takes
// the QAS session's APIRequestContext, sends the create with the Origin
// header and an Idempotency-Key, and resolves to the new evaluation's ID (or
// an object carrying `id`). A new evaluation is on time at the frozen anchor,
// so only the High one is ineligible.
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (Bulk Actions
// and Export: what is sent, Confirmation, Result; Build Slices row 5), the
// evaluation-page design (Confirmation policy; Next in My Work: no slot after
// a bulk action), the evaluation-workflow design (Bulk actions) and decisions
// G103, G127 and G130 in docs/research/slice5/decisions-5.md.
//
// DOM contract (shared with tests/unit/work/BulkConfirmDialog.test.jsx and
// BulkResultDialog.test.jsx): each list row's selection control is the
// checkbox in that row; the bulk bar button and the confirm button are named
// from "Assign to Operations"; the confirm dialog is an alertdialog whose
// "Not included" rows are the items of the list named "Not included" and
// whose only combobox is the assignee; the board column is
// `[data-slot="board-column"][data-status]` and a card carries
// `data-evaluation-id` (as in pipeline-review-panel.spec.js); Next in My Work
// renders in `[data-slot="post-action-slot"]`.
//
// Test data only: the seeded store is synthetic.
import path from 'node:path';

import { expect, test } from '@playwright/test';

import { REPO_ROOT } from './helpers/dev-a11y-style.js';
import { createSubmittedEvaluation } from './helpers/review-fixtures.js';
import { signInAs } from './helpers/sessions.js';

const LIVE_TIMEOUT = 30000;
const SHOTS_DIR = path.join(REPO_ROOT, 'docs', 'research', 'slice5', 'screens', '5c', 'after');
const ASSIGN = 'Assign to Operations';
const BULK_PATH = '/api/evaluations/actions/bulkAssignToOperations';
const LIST_HASH = '#/evaluations?status=submitted&sort=-evaluationNumber';

test.describe.configure({ mode: 'serial' });

async function goToHash(page, hash) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
}

const idOf = (created) => (typeof created === 'string' ? created : created.id);

function rowOf(page, id) {
  return page.getByRole('main').getByRole('row').filter({ has: page.getByRole('link', { name: id, exact: true }) });
}

function columnOf(page, status) {
  return page.getByRole('main').locator(`[data-slot="board-column"][data-status="${status}"]`);
}

// @spec UI-WORK-BULK-002, UI-WORK-BULK-015, UI-WORK-BULK-016, UI-WORK-BULK-018, UI-WORK-BULK-019, UI-WORK-BULK-020, UI-WORK-BULK-030, UI-PAGE-CONFIRM-004, UI-PAGE-NEXT-002, EVAL-BULK-011, EVAL-BULK-014
test('the QA Lead bulk-assigns two evaluations with the High one not included, and the Operational Lead sees them with Operations', async ({ browser }, testInfo) => {
  const qas = await signInAs(browser, 'qas');
  const lead = await signInAs(browser, 'qa_lead');
  let opsLead = null;
  try {
    qas.watch.reset();
    lead.watch.reset();

    const first = idOf(await createSubmittedEvaluation(qas.page.request, { severity: 'medium' }));
    const second = idOf(await createSubmittedEvaluation(qas.page.request, { severity: 'medium' }));
    const high = idOf(await createSubmittedEvaluation(qas.page.request, { severity: 'critical' }));
    for (const id of [first, second, high]) expect(id).toMatch(/^EV-\d+$/);

    // Select the three new rows on the Evaluations list.
    const { page } = lead;
    await goToHash(page, LIST_HASH);
    for (const id of [first, second, high]) {
      const row = rowOf(page, id);
      await expect(row).toBeVisible({ timeout: LIVE_TIMEOUT });
      await row.getByRole('checkbox').check();
    }

    // The bulk bar offers Assign to Operations; nothing is sent before the confirmation.
    let bulkRequests = 0;
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === BULK_PATH && request.method() === 'POST') bulkRequests += 1;
    });
    await page.getByRole('main').getByRole('button', { name: new RegExp(`^${ASSIGN}`) }).click();
    const confirm = page.getByRole('alertdialog');
    await expect(confirm).toBeVisible({ timeout: LIVE_TIMEOUT });
    expect(bulkRequests).toBe(0);

    // The High one is listed as not included with its reason; the two others are not.
    const notIncluded = confirm.getByRole('list', { name: 'Not included' });
    await expect(notIncluded.getByRole('listitem').filter({ hasText: high })).toContainText('High or Critical');
    await expect(notIncluded.getByRole('listitem').filter({ hasText: first })).toHaveCount(0);
    await expect(notIncluded.getByRole('listitem').filter({ hasText: second })).toHaveCount(0);

    // The assignee, then the restated effect.
    await confirm.getByRole('combobox').click();
    const option = page.getByRole('option').first();
    await expect(option).toBeVisible();
    const assignee = (await option.innerText()).trim();
    await option.click();
    await expect(confirm).toContainText(`Assign 2 evaluations to ${assignee} and start Ops Coaching`);
    await page.screenshot({ path: path.join(SHOTS_DIR, 'bulk-assign-confirm-qa-lead-1280.png'), fullPage: false });
    expect(bulkRequests).toBe(0);

    const sent = page.waitForRequest((request) => new URL(request.url()).pathname === BULK_PATH && request.method() === 'POST');
    const answered = page.waitForResponse((response) => new URL(response.url()).pathname === BULK_PATH && response.request().method() === 'POST');
    await confirm.getByRole('button', { name: new RegExp(`^${ASSIGN}`) }).click();
    const request = await sent;
    const body = request.postDataJSON();
    expect(body.items.map((item) => item.id).sort()).toEqual([first, second].sort());
    for (const item of body.items) expect(Number.isInteger(item.baseVersion)).toBe(true);
    expect(body.assignedOpsUserId).toBeTruthy();
    expect((await request.allHeaders())['idempotency-key']).toBeTruthy();
    const response = await answered;
    expect(response.status()).toBe(200);
    const results = (await response.json()).data.results;
    expect(results.map((r) => r.outcome)).toEqual(['applied', 'applied']);
    expect(bulkRequests).toBe(1);

    // The result dialog is the only report: no success toast, no Next in My Work.
    const result = page.getByRole('dialog').filter({ hasText: 'Not applied' });
    await expect(result).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(result).toContainText('Applied: 2');
    await expect(result).toContainText('Not applied: 0');
    await page.waitForTimeout(1000);
    for (const id of [first, second]) await expect(page.getByRole('status').filter({ hasText: id })).toHaveCount(0);
    await expect(page.locator('[data-slot="post-action-slot"]')).toHaveCount(0);
    await page.screenshot({ path: path.join(SHOTS_DIR, 'bulk-assign-result-qa-lead-1280.png'), fullPage: false });
    await page.screenshot({ path: testInfo.outputPath('bulk-assign-result-qa-lead.png'), fullPage: true });

    // The Operational Lead sees the two assigned evaluations with Operations on the board.
    opsLead = await signInAs(browser, 'ops_lead', { path: '#/pipeline' });
    opsLead.watch.reset();
    for (const id of [first, second]) {
      await expect(columnOf(opsLead.page, 'assigned_ops').locator(`[data-evaluation-id="${id}"]`)).toHaveCount(1, { timeout: LIVE_TIMEOUT });
    }
    await opsLead.page.screenshot({ path: path.join(SHOTS_DIR, 'bulk-assign-board-ops-lead-1280.png'), fullPage: false });

    expect(lead.watch.consoleErrors, 'QA Lead console errors').toEqual([]);
    expect(qas.watch.consoleErrors, 'QAS console errors').toEqual([]);
    expect(opsLead.watch.consoleErrors, 'Operational Lead console errors').toEqual([]);
  } finally {
    await opsLead?.context.close();
    await lead.context.close();
    await qas.context.close();
  }
});
