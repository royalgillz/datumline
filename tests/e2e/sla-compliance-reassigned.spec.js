// Browser scenario for the SLA compliance attempt detail of a reassigned
// attempt (build slice 7, sub-slice 7c, area C3), three sessions against the
// seeded store on port 5174: the QAS submits a fresh evaluation (its QA Lead
// Review attempt opens owned by the QA Lead pool), the Administrator
// reassigns that attempt to the named QA Lead through the API, and the QA
// Lead opens `#/sla/compliance`, finds the attempt and opens its detail,
// which lists both ownership periods: the QA Lead pool, then the QA Lead,
// reassigned by the Administrator with the reason, the current owner. The
// Program Director and the Administrator open the same detail and read the
// same two periods. Every page is checked for console errors; the detail is
// an after-screenshot.
//
// Staged under tests/_pending/slice7/e2e/; the 7c pre-flight moves it
// unchanged to tests/e2e/ (decision G173), so the imports below are relative
// to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// Groundline server (clock frozen at the seed anchor) and Vite on 5174.
// Decision G175 of docs/research/slice7/decisions-7.md: the scenario drives a
// fresh qa_lead_review record (review-fixtures.js createSubmittedEvaluation)
// and moves its owner through reassign-fixtures.js reassignedTo, so no seeded
// record's owner changes.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md (SLA
// Compliance Reporting: the filters in the route query, the attempt table in
// deadline order, the attempt detail with every attempt field, ownership
// periods and reassignment history, readable times and a link to the
// evaluation), the SLA design (Owner model; Active Attempt Reassignment) and
// the design-system pool label ("QA Lead pool", UI-DS-LABEL-029).
//
// DOM contract shared with tests/unit/insights/SlaCompliancePage.test.jsx and
// SlaCompliancePage-attempt-detail.test.jsx: each table row's attempt ID is a
// button that opens the attempt detail as a dialog; the ownership periods are
// the list items under the heading "Ownership", oldest first; the table pages
// with the buttons "Previous" and "Next".
//
// Test data only: the seeded store is synthetic.
import path from 'node:path';

import { expect, test } from '@playwright/test';

import { REPO_ROOT } from './helpers/dev-a11y-style.js';
import { reassignedTo } from './helpers/reassign-fixtures.js';
import { createSubmittedEvaluation } from './helpers/review-fixtures.js';
import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const LIVE_TIMEOUT = 30000;
const VIEWPORT = { width: 1280, height: 800 };
const SHOTS_DIR = path.join(REPO_ROOT, 'docs', 'research', 'slice7', 'screens', '7', 'after');
const REASON = 'Moved from the pool to cover the review backlog this afternoon.';
/** The fresh attempt is open and not past its deadline at the frozen clock: Outcome Pending. */
const COMPLIANCE_HASH = '#/sla/compliance?stageTypes=qa_lead_review&outcomes=pending';
const MAX_PAGES = 40;

test.describe.configure({ mode: 'serial' });

async function goToHash(page, hash) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
}

async function readOf(session, id) {
  const res = await session.page.request.get(`${BASE_URL}/api/evaluations/${id}`, { headers: { 'X-Groundline-Expected-User': session.user.id } });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data;
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Opens the compliance view and pages until the attempt's row shows; returns its attempt button. */
async function attemptButton(page, attemptId) {
  await goToHash(page, COMPLIANCE_HASH);
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { level: 1, name: 'SLA compliance' })).toBeVisible({ timeout: LIVE_TIMEOUT });
  const attempts = main.locator('[data-section="attempts"]');
  await expect(attempts.locator('tbody tr').first()).toBeVisible({ timeout: LIVE_TIMEOUT });
  const button = attempts.getByRole('button', { name: new RegExp(escapeRegExp(attemptId)) });
  for (let pages = 0; pages < MAX_PAGES; pages += 1) {
    if ((await button.count()) > 0) return button;
    const next = attempts.getByRole('button', { name: 'Next', exact: true });
    if ((await next.count()) === 0 || (await next.isDisabled())) break;
    const firstRow = await attempts.locator('tbody tr').first().textContent();
    await next.click();
    await expect(attempts.locator('tbody tr').first()).not.toHaveText(firstRow ?? '', { timeout: LIVE_TIMEOUT });
  }
  expect(await button.count(), `the compliance table lists ${attemptId}`).toBeGreaterThan(0);
  return button;
}

/** The ownership periods' texts in the open attempt detail. */
async function ownershipPeriods(dialog) {
  const section = dialog.locator('section').filter({ has: dialog.page().getByRole('heading', { name: /^Ownership/ }) });
  await expect(section).toHaveCount(1);
  return (await section.getByRole('listitem').allTextContents()).map((text) => text.replace(/\s+/g, ' ').trim());
}

// @spec RPT-COMPLY-011
test('the SLA compliance attempt detail lists both ownership periods of an attempt reassigned from the QA Lead pool to the QA Lead', async ({ browser }) => {
  test.setTimeout(240_000);
  const qas = await signInAs(browser, 'qas', { viewport: VIEWPORT });
  const admin = await signInAs(browser, 'administrator', { viewport: VIEWPORT });
  const lead = await signInAs(browser, 'qa_lead', { viewport: VIEWPORT });
  const director = await signInAs(browser, 'program_director', { viewport: VIEWPORT });
  const sessions = [qas, admin, lead, director];
  try {
    for (const session of sessions) session.watch.reset();

    const created = await createSubmittedEvaluation(qas.page.request);
    const id = created.id;
    const opened = await readOf(admin, id);
    expect(opened.activeAttempt?.stageType, `${id} waits for QA Lead review`).toBe('qa_lead_review');
    expect(opened.activeAttempt.currentOwner?.ownerKind, `${id} opens in the QA Lead pool`).toBe('role_pool');
    const attemptId = opened.activeAttempt.attemptId;

    await reassignedTo(admin.page.request, id, { ownerKind: 'user', ownerUserId: lead.user.id }, { reason: REASON });

    for (const session of [lead, director, admin]) {
      const { page } = session;
      const who = session.account.label;
      await (await attemptButton(page, attemptId)).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible({ timeout: LIVE_TIMEOUT });
      await expect(dialog).toContainText(attemptId);
      await expect(dialog.locator(`a[href="#/evaluations/${id}"]`), `${who}: the link to the evaluation`).toHaveCount(1);

      const periods = await ownershipPeriods(dialog);
      expect(periods, `${who}: two ownership periods`).toHaveLength(2);
      expect(periods[0], `${who}: the opening period`).toContain('QA Lead pool');
      expect(periods[0]).not.toMatch(/current owner/i);
      expect(periods[0]).not.toContain(REASON);
      expect(periods[1], `${who}: the reassigned period`).toContain(lead.user.name);
      expect(periods[1]).toMatch(new RegExp(`reassigned by ${escapeRegExp(admin.user.name)}`, 'i'));
      expect(periods[1]).toContain(REASON);
      expect(periods[1]).toMatch(/current owner/i);
      // Readable: no raw keys or ISO instants.
      for (const text of periods) {
        expect(text).not.toMatch(/\b[a-z]+(?:_[a-z]+)+\b/);
        expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
      }

      await page.screenshot({ path: path.join(SHOTS_DIR, `sla-compliance-reassigned-${session.account.role}-1280.png`), fullPage: true });
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden({ timeout: LIVE_TIMEOUT });
    }

    for (const session of sessions) expect(session.watch.consoleErrors, `${session.account.label} console errors`).toEqual([]);
  } finally {
    for (const session of sessions) await session.context.close();
  }
});
