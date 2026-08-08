// The WebKit and Firefox passes over the slice-6 screens (build slice 6,
// sub-slice 6c, area C5), joining browsers-slice3.spec.js to
// browsers-slice5.spec.js so that the engine passes over the evaluation page
// and the zero-console-error rule hold for the coach and verify modes.
// Signed in through the real sign-in screen (helpers/sessions.js) with the
// QAS, the QA Lead and the seeded Operational Personnel user in contexts of
// their own, each engine:
//
//   - creates a fresh evaluation as the QAS and assigns it to the
//     Operational Personnel user as the QA Lead through the API (decision
//     G146);
//   - as Operational Personnel, opens it in `coach` mode: the coaching panel
//     "Coaching for {Care Navigator}" with Submit coaching and Save coaching
//     draft, and the Care Navigator context strip above it; typing in the
//     notes sends nothing;
//   - submits the coaching through the API as that user;
//   - as the QA Lead, opens it in `verify` mode (the verification panel with
//     its Accept and close and Return to Operations cards, no strip),
//     chooses a card without sending, and opens the pipeline side panel
//     hosting the verification panel (G140);
//
// with no console error or page error. Only the two fixture calls write; no
// panel sends.
//
// The suite's Chromium project connects to the one shared Chromium browser
// server, so each test launches its own WebKit or Firefox browser through
// Playwright's browser types and closes it at the end. The engines must be
// installed (`npx playwright install webkit firefox`, an owner-approved
// install); a missing engine fails the launch, which is the intended signal.
//
// DATA-BUILD-010 and DATA-BUILD-011 stay open for slice 11 and
// UI-DS-BUILD-016 is [x]: this file is the slice-6 share. DATA-BUILD-024
// is checked in both engines for the strip on the coaching panel.
//
// Staged under tests/_pending/slice6/e2e/; the 6b pre-flight (6c merged into 6b, G152) moves it to
// tests/e2e/ by removing the `_pending/slice6/` segment (G147), so the
// imports below are relative to that final place. Test data only: the
// accounts are the fictional ones in START-HERE.txt.
import { expect, firefox, test, webkit } from '@playwright/test';

import { assignedToOps, coachingSubmitted } from './helpers/coaching-fixtures.js';
import { createSubmittedEvaluation } from './helpers/review-fixtures.js';
import { signInAs } from './helpers/sessions.js';

const PRODUCT = 'Groundline';
const LIVE_TIMEOUT = 30000;
const VIEWPORT = { width: 1440, height: 900 };
const ENGINES = [
  { name: 'webkit', type: webkit },
  { name: 'firefox', type: firefox },
];

async function goto(page, hash, title, { sheet = false } = {}) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
  await expect(page).toHaveTitle(`${title} · ${PRODUCT}`, { timeout: LIVE_TIMEOUT });
  // The side panel is a modal Sheet: while it is open the page behind it, main included, is aria-hidden.
  await expect(page.getByRole('main', { includeHidden: sheet }).getByRole('heading', { level: 1, includeHidden: sheet }).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
}

function panelWithHeading(page, heading) {
  return page
    .getByRole('main')
    .locator('[data-shortcut-region]')
    .filter({ has: page.getByRole('heading', { level: 2, name: heading, exact: true }) });
}

for (const engine of ENGINES) {
  test.describe(`${engine.name} pass: the slice-6 screens`, () => {
    // @spec DATA-BUILD-024, DATA-BUILD-010, DATA-BUILD-011, UI-DS-BUILD-016
    test('Operational Personnel open coach mode with the context strip, then the QA Lead opens verify mode and the pipeline side panel, with no console error', async () => {
      test.setTimeout(300_000);
      const browser = await engine.type.launch();
      try {
        const qas = await signInAs(browser, 'qas', { viewport: VIEWPORT });
        const lead = await signInAs(browser, 'qa_lead', { viewport: VIEWPORT });
        const ops = await signInAs(browser, 'ops_personnel', { viewport: VIEWPORT });
        // The signed-out session check before sign-in answers 401, which WebKit logs; watch the screens only.
        lead.watch.reset();
        ops.watch.reset();

        const created = await createSubmittedEvaluation(qas.page.request);
        const id = created.id;
        await assignedToOps(lead.page.request, id, { opsUserId: ops.user.id });

        // Coach mode: the coaching panel, one form with two buttons, and the strip above it.
        await goto(ops.page, `#/evaluations/${id}`, id);
        const coaching = panelWithHeading(ops.page, `Coaching for ${created.careNavigatorName}`);
        await expect(coaching).toBeVisible({ timeout: LIVE_TIMEOUT });
        await expect(coaching.getByRole('button', { name: 'Submit coaching', exact: true })).toBeVisible();
        await expect(coaching.getByRole('button', { name: 'Save coaching draft', exact: true })).toBeVisible();
        const strip = ops.page.getByRole('main').getByRole('region', { name: `${created.careNavigatorName}: recent context` });
        await expect(strip).toBeVisible({ timeout: LIVE_TIMEOUT });
        const stripBox = await strip.boundingBox();
        const panelBox = await coaching.boundingBox();
        expect(stripBox.y + stripBox.height, 'the strip ends above the coaching panel').toBeLessThanOrEqual(panelBox.y + 1);
        await coaching.getByRole('textbox', { name: /^Coaching notes/i }).fill('Engine pass: typed only, never sent.');
        await ops.page.waitForTimeout(500);
        expect([...ops.watch.consoleErrors], `${engine.name}: Operational Personnel console errors`).toEqual([]);

        // Verify mode: the verification panel with its two cards and no strip; choosing a card sends nothing.
        await coachingSubmitted(ops.page.request, id);
        await goto(lead.page, `#/evaluations/${id}`, id);
        const verification = panelWithHeading(lead.page, 'Verify coaching');
        await expect(verification).toBeVisible({ timeout: LIVE_TIMEOUT });
        await expect(lead.page.getByRole('main').getByRole('region', { name: /: recent context$/ })).toHaveCount(0);
        await expect(verification.getByRole('radio', { name: /^Return to Operations/ })).toBeVisible();
        const accept = verification.getByRole('radio', { name: /^Accept and close/ });
        await accept.click();
        await expect(accept).toBeChecked();

        // The pipeline side panel hosting the verification panel.
        await goto(lead.page, `#/pipeline?view=board&peek=${id}`, 'Pipeline', { sheet: true });
        await expect(lead.page.getByRole('dialog').first().getByRole('heading', { level: 2, name: 'Verify coaching' })).toBeVisible({ timeout: LIVE_TIMEOUT });
        await lead.page.keyboard.press('Escape');
        await lead.page.waitForTimeout(500);

        expect([...lead.watch.consoleErrors], `${engine.name}: QA Lead console errors`).toEqual([]);
      } finally {
        await browser.close();
      }
    });
  });
}
