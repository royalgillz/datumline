// The WebKit and Firefox passes (sub-slice 3e, area E8) against the seeded
// store on port 5174: the sign-in screen, My Work and the evaluation page in
// read mode, signed in through the real sign-in screen as the QAS and as the
// QA Lead (helpers/sessions.js), with no console error or page error in
// either engine. The scoring form joins these passes in build slice 4.
//
// The suite's Chromium project connects to the one shared Chromium browser
// server (playwright.config.js), so each test here launches its own WebKit
// or Firefox browser through Playwright's browser types and closes it at the
// end. The engines must be installed (`npx playwright install webkit
// firefox`); a missing engine fails the launch, which is the intended
// signal.
//
// Staged under tests/_pending/e2e/; the 3e pre-flight moves it unchanged to
// tests/e2e/, so the imports below are relative to that final place. Test
// data only: the accounts are the fictional ones in START-HERE.txt.
import { expect, firefox, test, webkit } from '@playwright/test';

import { watchPage } from './helpers/dev-a11y-style.js';
import { ROLE_ACCOUNTS, signInAs } from './helpers/sessions.js';

const PRODUCT = 'Groundline';
const ENGINES = [
  { name: 'webkit', type: webkit },
  { name: 'firefox', type: firefox },
];

/**
 * Counts the signed-out session check's 401 answers (GET /api/auth/me before
 * sign-in, by design), which WebKit and Chromium log as a failed resource load.
 */
function trackSignedOutChecks(page) {
  const state = { count: 0 };
  page.on('response', (res) => {
    if (res.status() === 401 && new URL(res.url()).pathname === '/api/auth/me') state.count += 1;
  });
  return state;
}

/** Console errors other than one logged 401 per signed-out session check. */
function unexpectedErrors(errors, signedOutChecks) {
  let allowed = signedOutChecks.count;
  return errors.filter((text) => {
    if (allowed > 0 && /status of 401/.test(text)) {
      allowed -= 1;
      return false;
    }
    return true;
  });
}

/**
 * The first assigned_ops evaluation the signed-in user's list returns, or null. The QAS (its author) and the
 * QA Lead both read such a record in read mode with a live SLA chip; the first record of an unfiltered list
 * may open a hosted action panel instead (evaluation-page Page Modes: from slice 6 the QA Lead's first listed
 * record, a coaching_delivered one, opens verify mode with the Record, Timeline and Versions tabs).
 */
async function firstEvaluationId(page, user) {
  const res = await page.request.get('/api/evaluations?status=assigned_ops&limit=1', { headers: { 'X-Groundline-Expected-User': user.id } });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data[0]?.id ?? null;
}

for (const engine of ENGINES) {
  test.describe(`${engine.name} pass`, () => {
    // @spec UI-DS-BUILD-016
    test('shows the sign-in screen with its labelled fields and no console error', async () => {
      test.setTimeout(180_000);
      const browser = await engine.type.launch();
      try {
        const context = await browser.newContext({ baseURL: test.info().project.use.baseURL ?? 'http://localhost:5174' });
        const page = await context.newPage();
        const watch = watchPage(page);
        const signedOutChecks = trackSignedOutChecks(page);
        await page.goto('/');
        await expect(page.getByLabel('Work email', { exact: true })).toBeVisible({ timeout: 30000 });
        await expect(page.getByLabel('Password', { exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
        await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
        await expect(page).toHaveTitle(new RegExp(` · ${PRODUCT}$`));
        expect(unexpectedErrors([...watch.consoleErrors], signedOutChecks), `${engine.name}: console errors`).toEqual([]);
      } finally {
        await browser.close();
      }
    });

    for (const role of ['qas', 'qa_lead']) {
      // @spec UI-DS-BUILD-016
      test(`signs in as the ${ROLE_ACCOUNTS[role].label}, shows My Work and opens an evaluation page in read mode with no console error`, async () => {
        test.setTimeout(300_000);
        const browser = await engine.type.launch();
        try {
          const { page, user, watch } = await signInAs(browser, role);
          // The signed-out session check before sign-in answers 401, which WebKit logs; My Work is
          // loaded again signed in with the watch cleared (my-work.spec.js).
          watch.reset();
          await page.reload();

          // My Work: the page, its title, and its list or all-clear state (never the load failure).
          await expect(page).toHaveTitle(`My Work · ${PRODUCT}`, { timeout: 30000 });
          await expect(page.getByRole('main').getByRole('heading', { level: 1, name: 'My Work' })).toBeVisible();
          await expect(page.getByRole('main').getByText(/^Arrives in slice \d+/)).toHaveCount(0);
          await expect(page.getByRole('alert').filter({ hasText: /could not be loaded/i })).toHaveCount(0);

          // The evaluation page in read mode: title, summary, SLA and timeline regions, an SLA chip.
          const id = await firstEvaluationId(page, user);
          expect(id, `${role}: the seeded store has an evaluation this role can read`).not.toBeNull();
          await page.evaluate((hash) => {
            window.location.hash = hash;
          }, `#/evaluations/${id}`);
          await expect(page).toHaveTitle(`${id} · ${PRODUCT}`, { timeout: 30000 });
          await expect(page.getByRole('main').getByRole('heading', { level: 1 }).first()).toBeVisible({ timeout: 30000 });
          for (const region of ['summary', 'sla', 'timeline']) {
            await expect(page.locator(`#${region} h2`).first(), `#${region}`).toBeVisible();
          }
          await expect(page.locator('[data-slot="sla-chip"]').first()).toBeVisible();
          await page.waitForTimeout(500);

          expect([...watch.consoleErrors], `${engine.name} ${role}: console errors`).toEqual([]);
        } finally {
          await browser.close();
        }
      });
    }
  });
}
