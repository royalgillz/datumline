// Lower requirement on a held recurrence case, with three role sessions open
// at once, against the seeded store on port 5174 (build slice 8, sub-slice 8,
// area A9).
//
//   1. A routed Formal Retraining case whose count dropped to two after an
//      Administrator reopening is built through
//      tests/e2e/helpers/recurrence-fixtures.js heldCaseWith (decision G197):
//      the required action holds at Formal Retraining while the count
//      supports Targeted Coaching.
//   2. The QA Lead opens the case page in act mode; the summary names both
//      tiers and the panel offers Lower requirement. Lowering asks for a
//      Reason and confirms in a dialog naming who is notified (other QA
//      Leads and, the case being routed in its current episode, the
//      Operational Leads and Program Directors of the program; decisions
//      G182 and G183); the toast reads "{case label}: requirement lowered to
//      Targeted Coaching" (G184).
//   3. The case stays routed at Targeted Coaching: Lower requirement is no
//      longer offered and Resolve is, since the lowered tier needs no
//      completion evidence (recurrence design, Tier changes).
//   4. The Operational Lead and the Program Director each find the
//      `recurrence_tier_lowered` notice "Required action lowered to Targeted
//      Coaching: {Care Navigator}, {flag code}", which opens the case showing
//      the lowered requirement.
//
// The QA Lead half of the notice (other QA Leads, the acting QA Lead
// excluded) is not observable here: the seed has one QA Lead account.
// Collapsed runs of case notices stay slice 7's (G198); this spec reads only
// the newest notice of the case.
//
// Staged under tests/_pending/slice8/e2e/; the sub-slice 8 pre-flight moves it
// to tests/e2e/, so the imports below are relative to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// Groundline server (clock frozen at the seed anchor) and Vite on 5174.
//
// Expected behavior comes from the recurrence design (States: confirmLowerTier;
// Tier changes: Lowering a held requirement; Notification Requests), the
// notifications design (`recurrence_tier_lowered` recipients and text), the
// evaluation-page design (Recurrence Case Page) and decisions G180 to G184
// and G197 in docs/research/slice8/decisions-8.md.
//
// DOM contract: as tests/e2e/recurrence-routing-flow.spec.js (case header
// `[data-slot="page-header"]`, summary `#summary`, panel `#case-actions` with
// radio cards, the Reason Textarea and a primary button named by the action;
// the confirmation an alertdialog whose confirm button is named by the action).
//
// Test data only: the seeded store and every reason here are synthetic.
import { expect, test } from '@playwright/test';

import { freeCasePair, heldCaseWith } from './helpers/recurrence-fixtures.js';
import { signInAs } from './helpers/sessions.js';

const LIVE_TIMEOUT = 30000;
const PROGRAM_NAME = 'Haven';
const FLAG_CODE = 'RF-07';
const FORMAL = 'Formal Retraining & Performance Review';
const TARGETED = 'Targeted Coaching';
const LOWER_REASON = 'Two calls remain after the reopening; targeted coaching fits the pattern now.';

test.describe.configure({ mode: 'serial' });

function bell(page) {
  return page.getByRole('banner').getByRole('button', { name: /^Notifications/ });
}

function panel(page) {
  return page.locator('#case-actions');
}

/** Opens the notice reading `text` that links to `caseId`, from the bell or else the notification center; ends on the case page. */
async function openNotice(page, caseId, text) {
  const link = `a[href^="#/recurrence/${caseId}"]`;
  let fromBell;
  await expect(async () => {
    await bell(page).click();
    const popover = page.getByRole('dialog');
    await expect(popover.locator('li').first()).toBeVisible({ timeout: 2000 });
    fromBell = popover.locator('li').filter({ hasText: text }).locator(link);
    if ((await fromBell.count()) === 0) {
      await page.keyboard.press('Escape');
      throw new Error(`no "${text}" in the bell yet`);
    }
  })
    .toPass({ timeout: LIVE_TIMEOUT })
    .catch(() => {
      fromBell = null;
    });
  if (fromBell) {
    await fromBell.first().click();
  } else {
    await page.evaluate(() => {
      window.location.hash = '#/notifications';
    });
    const main = page.locator('#main-content');
    const fromCenter = main.locator('li').filter({ hasText: text }).locator(link);
    const more = main.getByRole('button', { name: 'Load more' });
    await expect(main.locator('li').first()).toBeVisible({ timeout: LIVE_TIMEOUT });
    while ((await fromCenter.count()) === 0 && (await more.count()) > 0) await more.click();
    await fromCenter.first().click();
  }
  await expect(page).toHaveURL(new RegExp(`#/recurrence/${caseId}$`), { timeout: LIVE_TIMEOUT });
}

test.setTimeout(240000);

// @spec DATA-BUILD-010
// @spec NOTIF-RECUR-009, NOTIF-TEXT-033, RECUR-NOTIF-010
// @irreversible: it closes three new evaluations, reopens one and lowers the requirement of a new recurrence case, which no later scenario can restore, so it runs in chromium-last (DATA-SEAM-021, G197).
test('the QA Lead lowers a held requirement on a routed case with its confirmation, and leadership gets the lowered notice', { tag: '@irreversible' }, async ({ browser }, testInfo) => {
  const lead = await signInAs(browser, 'qa_lead');
  const opsLead = await signInAs(browser, 'ops_lead');
  const director = await signInAs(browser, 'program_director');
  const sessions = [lead, opsLead, director];
  for (const session of sessions) session.watch.reset();
  try {
    // 1. A routed case holding Formal Retraining on a count that supports Targeted Coaching.
    const pair = await freeCasePair(lead.page.request, { flagCode: FLAG_CODE });
    const held = await heldCaseWith(lead.page.request, pair, { routed: true });
    const caseId = held.id;
    const caseLabel = `${pair.careNavigatorName} · ${pair.flagCode}`;
    const lowered = `Required action lowered to ${TARGETED}: ${pair.careNavigatorName} · ${pair.flagCode}`;
    testInfo.annotations.push({ type: 'case', description: `${caseId} (${caseLabel})` });

    // 2. The QA Lead lowers the requirement through its confirmation.
    await lead.page.evaluate((hash) => {
      window.location.hash = hash;
    }, `#/recurrence/${caseId}`);
    const summary = lead.page.locator('#summary');
    await expect(summary).toContainText(`Required: ${FORMAL}.`, { timeout: LIVE_TIMEOUT });
    await expect(summary).toContainText(`Current count supports: ${TARGETED}.`);
    const scope = panel(lead.page);
    await scope.getByRole('radio', { name: 'Lower requirement', exact: true }).click();
    await scope.getByLabel('Reason', { exact: true }).fill(LOWER_REASON);
    await scope.getByRole('button', { name: 'Lower requirement', exact: true }).click();

    const confirm = lead.page.getByRole('alertdialog');
    await expect(confirm).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(confirm).toContainText(`Other QA Leads and the Operational Leads and Program Directors of ${PROGRAM_NAME} are notified.`);
    await lead.page.screenshot({ path: testInfo.outputPath('qa-lead-lower-confirm.png'), fullPage: true });
    await confirm.getByRole('button', { name: 'Lower requirement', exact: true }).click();
    await expect(lead.page.getByText(`${caseLabel}: requirement lowered to ${TARGETED}`).first()).toBeVisible({ timeout: LIVE_TIMEOUT });

    // 3. Still routed, now at Targeted Coaching: no Lower requirement, Resolve offered.
    await expect(summary).toContainText(`Required: ${TARGETED}.`, { timeout: LIVE_TIMEOUT });
    await expect(summary).not.toContainText('Current count supports');
    await expect(lead.page.locator('#main-content [data-slot="page-header"]')).toContainText('Routed to Leadership');
    await expect(scope.getByRole('radio', { name: 'Lower requirement', exact: true })).toHaveCount(0);
    await expect(scope.getByRole('radio', { name: 'Resolve', exact: true })).toBeVisible();
    await lead.page.screenshot({ path: testInfo.outputPath('qa-lead-lowered.png'), fullPage: true });

    // 4. Leadership is notified on a case routed in its current episode.
    for (const session of [opsLead, director]) {
      await openNotice(session.page, caseId, lowered);
      await expect(session.page.locator('#summary')).toContainText(`Required: ${TARGETED}.`, { timeout: LIVE_TIMEOUT });
    }

    for (const session of sessions) expect(session.watch.consoleErrors, `${session.account.label} console errors`).toEqual([]);
  } finally {
    for (const session of sessions) await session.context.close();
  }
});
