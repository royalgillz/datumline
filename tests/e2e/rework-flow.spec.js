// The slice-5 rework landing with two role sessions against the seeded store
// on port 5174 (build slice 5, sub-slice 5c, area A7). The QAS submits a
// fresh evaluation through the API (decision G130) and keeps My Work open;
// the QA Lead returns it for rework through the API with two return reason
// codes, one on the whole evaluation and one on a rubric. The QAS's bell
// rises with `evaluation_returned_for_rework`; its link opens the evaluation
// page at focus `rework_reason`, which in score mode lands on the scoring
// form's rework banner (element `#rework-reason`, decision G123) with no
// earlier-step note: the header reads "Rework of {ID} (version {n})" and the
// banner shows the return reason and each frozen reason label beside its
// target. The page is checked for console errors and screenshotted.
//
// Staged under tests/_pending/e2e/; the 5c pre-flight moves it unchanged to
// tests/e2e/, so the imports below are relative to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// Groundline server (clock frozen at the seed anchor) and Vite on 5174. The
// scenario creates and returns its own evaluation through
// tests/e2e/helpers/review-fixtures.js, so it never consumes a seeded record.
//
// Expected behavior comes from the notifications design (catalog row
// "Return for rework": the current owner of the new `qas_rework` attempt,
// `action`, required, title "{ID} returned for rework: see the reason on the
// record", focus `rework_reason`; NOTIF-WF-007; NOTIF-LINK-003), the
// evaluation-page design (Record Column focus rules with decision G123), the
// scoring-form design (Lifecycle in the Form: the `returned` header and the
// rework banner with the frozen `labelSnapshot` beside its target, or
// "Whole evaluation") and decision G130 in
// docs/research/slice5/decisions-5.md.
//
// NOTIF-LINK-003 is allocated to 5b A6 and also cited here for the
// `rework_reason` landing. DATA-BUILD-010 is partial. The Insights charts half
// of DATA-BUILD-023 is covered by tests/e2e/insights-slice5.spec.js.
//
// Test data only: the seeded store is synthetic.
import path from 'node:path';

import { expect, test } from '@playwright/test';

import { REPO_ROOT } from './helpers/dev-a11y-style.js';
import { createSubmittedEvaluation, returnedFor } from './helpers/review-fixtures.js';
import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const LIVE_TIMEOUT = 30000;
const VIEWPORT = { width: 1440, height: 900 };
const SHOTS_DIR = path.join(REPO_ROOT, 'docs', 'research', 'slice5', 'screens', '5c', 'after');
const EARLIER_STEP = 'This notification is about an earlier step';
const RETURN_REASON = 'The closing summary rating is not supported by the call recording.';

function bell(page) {
  return page.getByRole('banner').getByRole('button', { name: /^Notifications/ });
}

/** The unread count in the bell's accessible name "Notifications, {n} unread". */
async function unreadCountOf(page) {
  const name = (await bell(page).getAttribute('aria-label')) ?? (await bell(page).textContent()) ?? '';
  const match = /^Notifications, (\d+) unread$/.exec(name.trim());
  return match ? Number(match[1]) : null;
}

// @spec DATA-BUILD-010, DATA-BUILD-023, NOTIF-WF-007, NOTIF-LINK-003, DATA-BUILD-012
test('the evaluation_returned_for_rework notification opens the returned evaluation at the rework banner with the frozen reason labels', async ({ browser }) => {
  test.setTimeout(180_000);
  const qas = await signInAs(browser, 'qas', { viewport: VIEWPORT });
  const lead = await signInAs(browser, 'qa_lead', { viewport: VIEWPORT });
  try {
    // The signed-out session checks before sign-in answer 401 by design; watch the flow only.
    qas.watch.reset();
    const page = qas.page;

    const created = await createSubmittedEvaluation(page.request, { severity: 'medium' });
    const id = created.id;
    expect(id).toMatch(/^EV-\d+$/);

    await expect(bell(page)).toHaveAccessibleName(/^Notifications, \d+ unread$/, { timeout: LIVE_TIMEOUT });
    const unreadBefore = await unreadCountOf(page);
    expect(unreadBefore).not.toBeNull();

    // The QA Lead returns it with one code on the whole evaluation and one on the first rubric.
    const readRes = await lead.page.request.get(`${BASE_URL}/api/evaluations/${id}`, { headers: { 'X-Groundline-Expected-User': lead.user.id } });
    expect(readRes.status(), await readRes.text()).toBe(200);
    const submitted = (await readRes.json()).data;
    const options = submitted.returnReasonOptions ?? [];
    expect(options.length, 'the program has two or more active return reasons').toBeGreaterThanOrEqual(2);
    const [wholeReason, rubricReason] = options;
    const rubricCode = Object.keys(submitted.content.results).sort()[0];
    const versionNumber = submitted.currentVersionNumber ?? 1;
    const returned = await returnedFor(
      lead.page.request,
      id,
      [
        { code: wholeReason.code, target: null },
        { code: rubricReason.code, target: rubricCode },
      ],
      { reason: RETURN_REASON },
    );
    expect(returned.status).toBe('returned');

    // The QAS's bell rises live; the item opens the evaluation at focus rework_reason.
    await expect.poll(() => unreadCountOf(page), { timeout: LIVE_TIMEOUT }).toBeGreaterThan(unreadBefore);
    await bell(page).click();
    const item = page
      .getByRole('dialog')
      .locator('li')
      .filter({ hasText: `${id} returned for rework: see the reason on the record` })
      .first();
    await expect(item).toBeVisible({ timeout: LIVE_TIMEOUT });
    await item.locator('a[href]').first().click();
    await expect(page).toHaveURL(new RegExp(`#/evaluations/${id}\\?focus=rework_reason$`), { timeout: LIVE_TIMEOUT });

    // Score mode for the returned record, landing on the rework banner without the earlier-step note.
    const main = page.getByRole('main');
    await expect(main.getByText(`Rework of ${id} (version ${versionNumber})`).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
    const banner = page.locator('#rework-reason');
    await expect(banner).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect
      .poll(() => page.evaluate(() => {
        const target = document.getElementById('rework-reason');
        return Boolean(target && document.activeElement && target.contains(document.activeElement));
      }), { timeout: LIVE_TIMEOUT, message: 'focus lands on the rework banner' })
      .toBe(true);
    await expect(page.getByText(EARLIER_STEP)).toHaveCount(0);

    // The banner: the return reason and each frozen label beside its target (an element holding the label
    // and the target's text but not the other code's label).
    await expect(banner).toContainText(RETURN_REASON);
    await expect(banner.locator('*').filter({ hasText: wholeReason.label }).filter({ hasText: 'Whole evaluation' }).filter({ hasNotText: rubricReason.label }).first()).toBeVisible();
    await expect(banner.locator('*').filter({ hasText: rubricReason.label }).filter({ hasText: rubricCode }).filter({ hasNotText: wholeReason.label }).first()).toBeVisible();
    await page.screenshot({ path: path.join(SHOTS_DIR, 'rework-landing-qas-1440.png'), fullPage: true });

    expect(qas.watch.consoleErrors, 'QAS console errors').toEqual([]);
  } finally {
    await lead.context.close();
    await qas.context.close();
  }
});
