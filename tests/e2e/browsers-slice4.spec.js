// The WebKit and Firefox passes over the scoring form (build slice 4,
// sub-slice 4c, area C10), joining the slice-3 passes of
// browsers-slice3.spec.js (sign-in, My Work, the evaluation page in read
// mode) so that UI-DS-BUILD-016 covers every screen it names. Signed in as
// the QAS through the real sign-in screen (helpers/sessions.js), each engine
// opens a seeded draft of the QAS's own in score mode, the same draft at
// ?step=review, and + New evaluation, where it rates every rubric and sees
// the score panel leave "Not scored", with no console error or page error.
//
// No write reaches the store: the seeded draft is only opened, the review
// step's submitPreview is a read-only query, and the new form never gets an
// encounter, so its start save is never queued.
//
// The suite's Chromium project connects to the one shared Chromium browser
// server, so each test launches its own WebKit or Firefox browser through
// Playwright's browser types and closes it at the end. The engines must be
// installed (`npx playwright install webkit firefox`, an owner-approved
// install); a missing engine fails the launch, which is the intended signal
// (UI-DS-BUILD-016 is [x]).
//
// Staged under tests/_pending/e2e/; the 4c pre-flight moves it unchanged to
// tests/e2e/, so the imports below are relative to that final place. Test
// data only: the accounts are the fictional ones in START-HERE.txt.
import { expect, firefox, test, webkit } from '@playwright/test';

import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const PRODUCT = 'Groundline';
const LIVE_TIMEOUT = 30000;
const LEAVE_ALONE = 'EV-1150';
const ENGINES = [
  { name: 'webkit', type: webkit },
  { name: 'firefox', type: firefox },
];

/** A seeded open draft of the QAS's own, EV-1150 last. */
async function ownDraft(page, user) {
  const res = await page.request.get(`${BASE_URL}/api/evaluations?status=draft&limit=200`, { headers: { 'X-Groundline-Expected-User': user.id } });
  expect(res.status(), await res.text()).toBe(200);
  const rows = (await res.json()).data.filter((row) => row.assignedQasUserId === user.id && !row.deleted);
  return (rows.find((row) => row.id !== LEAVE_ALONE) ?? rows[0])?.id ?? null;
}

async function goto(page, hash, title) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
  await expect(page).toHaveTitle(`${title} · ${PRODUCT}`, { timeout: LIVE_TIMEOUT });
  await expect(page.getByRole('main').getByRole('heading', { level: 1 }).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
}

function callDetailsHeading(page) {
  return page.getByRole('main').getByRole('heading', { level: 2, name: 'Call details', exact: true });
}

function scorePanel(page) {
  return page.getByRole('complementary', { name: 'Score summary' });
}

for (const engine of ENGINES) {
  test.describe(`${engine.name} pass: the scoring form`, () => {
    // @spec UI-DS-BUILD-016
    test('the QAS opens a seeded draft in score mode, its review step and a new form, rates every rubric, and logs no console error', async () => {
      test.setTimeout(300_000);
      const browser = await engine.type.launch();
      try {
        const { page, user, watch } = await signInAs(browser, 'qas', { viewport: { width: 1440, height: 900 } });
        // The signed-out session check before sign-in answers 401, which WebKit logs; watch the form only.
        watch.reset();

        const draft = await ownDraft(page, user);
        expect(draft, 'the seeded QAS holds an open draft').not.toBeNull();

        // A seeded draft in score mode.
        await goto(page, `#/evaluations/${draft}`, draft);
        await expect(page.locator('[data-page-mode="score"]')).toHaveCount(1);
        await expect(callDetailsHeading(page)).toBeVisible({ timeout: LIVE_TIMEOUT });
        await expect(scorePanel(page)).toBeVisible();
        await expect(scorePanel(page).getByRole('button', { name: 'Save draft' })).toBeVisible();
        await expect(scorePanel(page).getByRole('button', { name: 'Review and submit' })).toBeVisible();

        // The same draft at the review step.
        await goto(page, `#/evaluations/${draft}?step=review`, draft);
        const step = page.locator('[data-slot="review-step"]');
        await expect(step).toBeVisible({ timeout: LIVE_TIMEOUT });
        await expect(step.getByRole('button', { name: 'Back to editing' })).toBeVisible();
        await expect(step.getByRole('button', { name: 'Submit for QA Lead review' })).toBeVisible();

        // A new form: rate every rubric, the score panel shows a score.
        await goto(page, '#/evaluations/new', 'New evaluation');
        await expect(callDetailsHeading(page)).toBeVisible({ timeout: LIVE_TIMEOUT });
        await expect(scorePanel(page)).toContainText('Not scored');
        const groups = page.getByRole('main').getByRole('radiogroup', { name: /^Rating for / });
        const count = await groups.count();
        expect(count).toBeGreaterThan(0);
        for (let i = 0; i < count; i += 1) {
          const radio = groups.nth(i).getByRole('radio', { name: /^5/ });
          await radio.click();
          await expect(radio).toBeChecked();
        }
        await expect(scorePanel(page)).not.toContainText('Not scored');
        await page.waitForTimeout(500);

        expect([...watch.consoleErrors], `${engine.name}: console errors`).toEqual([]);
      } finally {
        await browser.close();
      }
    });
  });
}
