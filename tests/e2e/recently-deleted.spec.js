// Browser scenarios for Recently deleted (#/deleted) against the seeded store
// on port 5174 (build slice 4, sub-slice 4c, area C8; decisions G69, G90 and
// G92): the QAS sees exactly their own soft-deleted drafts, as the
// deleted-only list `includeDeleted=only` returns them, on the shared
// DataTable with the columns ID, Care Navigator, Deleted, Deleted by and
// Reason, each ID linking to the evaluation page; a QA Lead gets the
// not-permitted page. Pages are checked for console errors and screenshotted.
//
// Staged under tests/_pending/e2e/; the 4c pre-flight moves it unchanged to
// tests/e2e/, so the imports below are relative to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// Groundline server and Vite on 5174. The seed holds one draft its QAS
// deleted (scripts/seed/plan.js story `open-draft-deleted`); the expected
// rows are read through the QAS's own session at run time, so another
// scenario's deletion or restore changes both sides alike. Read-only.
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (Table View and
// List Conventions: Recently deleted on DataTable),
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (a deleted
// draft is visible to its assigned QAS and Administrators only) and the
// shell-and-navigation design (#/deleted needs evaluation.author or
// evaluation.administer; the not-permitted page).
//
// Test data only: the seeded store is synthetic.
import path from 'node:path';

import { expect, test } from '@playwright/test';

import { REPO_ROOT } from './helpers/dev-a11y-style.js';
import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const LIVE_TIMEOUT = 30000;
const SHOTS_DIR = path.join(REPO_ROOT, 'docs', 'research', 'slice4', 'screens', '4c', 'after');
const HEADERS = ['ID', 'Care Navigator', 'Deleted', 'Deleted by', 'Reason'];
const NOT_PERMITTED = 'This page is not available for your role';

test.describe.configure({ mode: 'serial' });

function apiHeaders(user) {
  return { Origin: BASE_URL, 'X-Groundline-Expected-User': user.id };
}

// @spec EVAL-DELETE-004, UI-WORK-TABLE-001, UI-WORK-TABLE-040
test('the QAS sees exactly their own deleted drafts in Recently deleted, each linking to its evaluation page', async ({ browser }, testInfo) => {
  const qas = await signInAs(browser, 'qas');
  const { page, watch, user } = qas;
  try {
    watch.reset();
    const res = await page.request.get(`${BASE_URL}/api/evaluations?includeDeleted=only&limit=100`, { headers: apiHeaders(user) });
    expect(res.status(), await res.text()).toBe(200);
    const expected = (await res.json()).data;
    expect(expected.length, 'the seed holds a draft the QAS deleted').toBeGreaterThan(0);
    for (const row of expected) {
      expect(row.assignedQasUserId, `${row.id} is the QAS's own draft`).toBe(user.id);
      expect(row.deleted, `${row.id} is deleted`).toBeTruthy();
    }

    await page.evaluate(() => {
      window.location.hash = '#/deleted';
    });
    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { level: 1, name: 'Recently deleted' })).toBeVisible({ timeout: LIVE_TIMEOUT });
    const table = main.getByRole('table');
    await expect(table).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(main.locator('[data-slot="data-table"]')).toHaveCount(1);
    for (const header of HEADERS) await expect(table.getByRole('columnheader', { name: header, exact: true })).toBeVisible();

    const bodyRows = table.getByRole('row').filter({ has: page.getByRole('cell') });
    await expect(bodyRows).toHaveCount(expected.length, { timeout: LIVE_TIMEOUT });
    for (const row of expected) {
      const shown = bodyRows.filter({ hasText: row.id });
      await expect(shown).toHaveCount(1);
      await expect(shown.getByRole('link', { name: row.id, exact: true })).toHaveAttribute('href', `#/evaluations/${row.id}`);
      if (row.deleted.reason) await expect(shown).toContainText(row.deleted.reason);
      await expect(shown.getByRole('button')).toHaveCount(0);
    }
    await page.screenshot({ path: path.join(SHOTS_DIR, 'recently-deleted-qas-1280.png'), fullPage: false });
    await page.screenshot({ path: testInfo.outputPath('recently-deleted-qas.png'), fullPage: true });

    // A row opens the evaluation page of that deleted draft.
    const first = expected[0].id;
    await bodyRows.filter({ hasText: first }).getByRole('link', { name: first, exact: true }).click();
    await expect.poll(() => new URL(page.url()).hash).toBe(`#/evaluations/${first}`);
    await expect(main.getByText(/Deleted by .+ on .+:/)).toBeVisible({ timeout: LIVE_TIMEOUT });

    expect(watch.consoleErrors, 'QAS console errors').toEqual([]);
  } finally {
    await qas.context.close();
  }
});

// @spec EVAL-DELETE-004
test('a QA Lead opening #/deleted gets the not-permitted page and no deleted drafts', async ({ browser }, testInfo) => {
  const lead = await signInAs(browser, 'qa_lead');
  const { page, watch } = lead;
  try {
    watch.reset();
    const listed = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.pathname === '/api/evaluations' && url.searchParams.has('includeDeleted')) listed.push(url.search);
    });
    await page.evaluate(() => {
      window.location.hash = '#/deleted';
    });
    await expect(page.getByRole('main').getByText(NOT_PERMITTED)).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(page.getByRole('main').getByRole('table')).toHaveCount(0);
    expect(listed).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath('recently-deleted-qa-lead.png'), fullPage: true });
    expect(watch.consoleErrors, 'QA Lead console errors').toEqual([]);
  } finally {
    await lead.context.close();
  }
});
