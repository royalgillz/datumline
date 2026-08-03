// Browser scenario for the scoring form's pre-submission review step against
// the seeded store on port 5174 (build slice 4, sub-slice 4c, area C1): the
// QAS fills a new evaluation whose Call details match a seeded evaluation
// they can open, rates every rubric, selects Review and submit (the dirty
// form is saved first, then previewed), sees the review step at
// `?step=review` in place of the form with the Summary and the Possible
// duplicates section, goes Back to editing with everything kept, re-enters
// the step, reloads it (the last-saved notice), gives the acknowledgement
// reason and submits. The review step is captured as an after-screenshot and
// the page shows no console errors.
//
// Staged under tests/_pending/e2e/; the 4c pre-flight moves it unchanged to
// tests/e2e/, so the imports below are relative to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// Groundline server and Vite on 5174 with the clock frozen at the seed
// anchor. The matched record is picked at run time from the QAS's own list
// (GET /api/evaluations) and read (GET /api/evaluations/:id), never by a
// hard-coded ID. The scenario creates and submits one evaluation; the store
// is reseeded by the next Playwright webServer start, and the scenario runs
// serially.
//
// Expected behavior comes from
// docs/intent/workspace-ui/scoring-form/scoring-form-design.md (Pre-Submission
// Review: entering the step, reload and deep links, the sections, the Submit
// gate, Submit) and docs/intent/evaluation-workflow/evaluation-workflow-design.md
// (Pre-submission review; Duplicate-evaluation warning: the acknowledgement
// with `matchedEvaluationIds` and a reason of at least 10 characters).
//
// DOM contract (shared with tests/unit/scoring/ReviewStep.test.jsx): the
// review step root carries `data-slot="review-step"`; its sections are
// headed "Summary" and "Possible duplicates"; the Possible duplicates
// section holds one textbox, the acknowledgement reason; the actions are
// "Back to editing" and "Submit for QA Lead review".
//
// Test data only: the seeded store is synthetic.
import path from 'node:path';

import { expect, test } from '@playwright/test';

import { REPO_ROOT } from './helpers/dev-a11y-style.js';
import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const LIVE_TIMEOUT = 30000;
const SHOTS_DIR = path.join(REPO_ROOT, 'docs', 'research', 'slice4', 'screens', '4c', 'after');
const PREVIEW_PATH = '/api/evaluations/queries/submitPreview';
const LAST_SAVED_NOTICE = 'Showing the review of your last saved draft.';
const ACK_REASON = 'Second audit of the same call for calibration.';

test.describe.configure({ mode: 'serial' });

function apiHeaders(user, extra = {}) {
  // POSTs need the app's Origin (the server's origin check), as the other e2e specs send it.
  return { Origin: BASE_URL, 'X-Groundline-Expected-User': user.id, ...extra };
}

async function getData(session, url) {
  const res = await session.page.request.get(`${BASE_URL}${url}`, { headers: apiHeaders(session.user) });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data;
}

/**
 * A seeded evaluation of the QAS's own whose duplicate key a new form can
 * reproduce: full MRN in the projection, an encounter, and a Care Navigator
 * still active in the program's draft configuration.
 */
async function findMatchTarget(qas) {
  const rows = await getData(qas, '/api/evaluations?limit=200');
  for (const row of rows) {
    const record = await getData(qas, `/api/evaluations/${row.id}`);
    const content = record.content ?? {};
    if (record.deleted || !content.mrn || !content.encounterLocal || !content.careNavigatorId) continue;
    const configRes = await qas.page.request.post(`${BASE_URL}/api/programs/queries/draftConfig`, {
      headers: apiHeaders(qas.user),
      data: { programCode: record.programCode },
    });
    if (configRes.status() !== 200) continue;
    const config = (await configRes.json()).data;
    const navigator = (config.careNavigators ?? []).find((cn) => cn.careNavigatorId === content.careNavigatorId);
    if (!navigator) continue;
    return { record, navigatorName: navigator.name, programName: config.programName };
  }
  throw new Error('The seeded store holds no evaluation of the QAS with a full MRN, an encounter and an active Care Navigator; reseed the e2e store.');
}

function isPost(res, pathname) {
  return res.request().method() === 'POST' && new URL(res.url()).pathname === pathname;
}

async function squashed(locator) {
  return ((await locator.textContent()) ?? '').replace(/\s+/g, ' ').trim();
}

// @spec UI-SCORE-REVIEW-001, UI-SCORE-REVIEW-003, UI-SCORE-REVIEW-005, UI-SCORE-REVIEW-007, UI-SCORE-REVIEW-008, UI-SCORE-REVIEW-009, UI-SCORE-REVIEW-010, UI-SCORE-REVIEW-012, UI-SCORE-REVIEW-013, UI-SCORE-REVIEW-016, UI-SCORE-REVIEW-017, UI-SCORE-REVIEW-024, UI-SCORE-REVIEW-025, EVAL-PREVIEW-001, EVAL-PREVIEW-013, EVAL-PREVIEW-018
test('the QAS fills a new evaluation, reviews it with a possible duplicate, goes back and returns, reloads the step, acknowledges the duplicate and submits', async ({ browser }, testInfo) => {
  const qas = await signInAs(browser, 'qas', { viewport: { width: 1440, height: 900 } });
  const { page, watch } = qas;
  try {
    const { record, navigatorName, programName } = await findMatchTarget(qas);
    const { content } = record;

    // The signed-out session check before sign-in answers 401 by design; watch the scenario only.
    watch.reset();
    await page.evaluate(() => {
      window.location.hash = '#/evaluations/new';
    });
    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { level: 1 })).toHaveText('New evaluation', { timeout: LIVE_TIMEOUT });
    const details = main.locator('section').filter({ has: page.getByRole('heading', { level: 2, name: 'Call details', exact: true }) }).last();
    await expect(details).toBeVisible({ timeout: LIVE_TIMEOUT });

    // Call details matching the seeded record's duplicate key.
    const program = details.getByLabel('Program', { exact: true });
    if (((await program.textContent()) ?? '').trim() !== programName) {
      await program.click();
      await page.getByRole('option', { name: programName, exact: true }).click();
    }
    const navigator = details.getByLabel('Care Navigator', { exact: true });
    await navigator.click();
    await page.getByRole('option', { name: navigatorName, exact: true }).click();
    await details.getByLabel('MRN', { exact: true }).fill(content.mrn);
    const encounterType = details.getByLabel('Encounter type', { exact: true });
    await encounterType.click();
    await page.getByRole('option').first().click();

    // The valid encounter's start save creates the draft.
    const created = page.waitForResponse((res) => isPost(res, '/api/evaluations'));
    const encounter = details.getByLabel('Encounter date and time', { exact: true });
    await encounter.fill(content.encounterLocal.slice(0, 16));
    await encounter.blur();
    const createResponse = await created;
    expect(createResponse.status()).toBe(201);
    const id = (await createResponse.json()).data.id;
    await expect(page).toHaveURL(new RegExp(`#/evaluations/${id}$`), { timeout: LIVE_TIMEOUT });

    // Rate every rubric 5: the form is dirty again.
    const groups = main.getByRole('radiogroup', { name: /^Rating for / });
    const rubricCount = await groups.count();
    expect(rubricCount).toBeGreaterThan(0);
    for (let i = 0; i < rubricCount; i += 1) await groups.nth(i).getByRole('radio', { name: /^5/ }).click();

    // Review and submit: the pending edits are saved first, then the saved version is previewed.
    const scorePanel = page.getByRole('complementary', { name: 'Score summary' });
    const historyBefore = await page.evaluate(() => window.history.length);
    const saved = page.waitForResponse((res) => isPost(res, `/api/evaluations/${id}/actions/update`));
    const previewed = page.waitForResponse((res) => isPost(res, PREVIEW_PATH));
    await scorePanel.getByRole('button', { name: 'Review and submit' }).click();
    const saveResponse = await saved;
    expect(saveResponse.status()).toBe(200);
    const previewResponse = await previewed;
    expect(previewResponse.status()).toBe(200);
    expect(previewResponse.request().postDataJSON()).toEqual({ evaluationId: id });
    const preview = (await previewResponse.json()).data;
    expect(preview.canSubmit).toBe(true);
    expect(preview.duplicateMatches.map((m) => m.id)).toContain(record.id);

    await expect(page).toHaveURL(new RegExp(`#/evaluations/${id}\\?(.*&)?step=review`), { timeout: LIVE_TIMEOUT });
    expect(await page.evaluate(() => window.history.length), 'the step is a new history entry').toBe(historyBefore + 1);
    const step = page.locator('[data-slot="review-step"]');
    await expect(step).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(main.getByRole('heading', { level: 2, name: 'Call details', exact: true })).toBeHidden();
    await expect(step).not.toContainText(LAST_SAVED_NOTICE);

    // Summary: the MRN as the preview sent it, never the full MRN the form holds.
    const summary = step.locator('section').filter({ has: page.getByRole('heading', { name: 'Summary', exact: true }) }).last();
    await expect(summary).toContainText(navigatorName);
    await expect(summary).toContainText(/MRN ending \S+/);
    expect(await squashed(step)).not.toContain(content.mrn);

    // Possible duplicates: the seeded record, linked in a new tab; Submit waits for the reason.
    const duplicates = step.locator('section').filter({ has: page.getByRole('heading', { name: 'Possible duplicates', exact: true }) }).last();
    const link = duplicates.getByRole('link', { name: record.id, exact: true });
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('href', new RegExp(`#/evaluations/${record.id}$`));
    const submit = step.getByRole('button', { name: 'Submit for QA Lead review' });
    await expect(submit).toBeDisabled();

    await step.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(SHOTS_DIR, 'scoring-review-step-qas-1440.png'), fullPage: true });
    await page.screenshot({ path: testInfo.outputPath('scoring-review-step-qas-1440.png'), fullPage: true });

    // Back to editing keeps everything; the clean form re-enters without another save.
    await step.getByRole('button', { name: 'Back to editing' }).click();
    await expect(page).toHaveURL(new RegExp(`#/evaluations/${id}$`), { timeout: LIVE_TIMEOUT });
    await expect(details.getByLabel('MRN', { exact: true })).toHaveValue(content.mrn);
    for (let i = 0; i < rubricCount; i += 1) await expect(groups.nth(i).getByRole('radio', { name: /^5/ })).toBeChecked();
    let updatesAfterBack = 0;
    page.on('request', (request) => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === `/api/evaluations/${id}/actions/update`) updatesAfterBack += 1;
    });
    const previewedAgain = page.waitForResponse((res) => isPost(res, PREVIEW_PATH));
    await scorePanel.getByRole('button', { name: 'Review and submit' }).click();
    expect((await previewedAgain).status()).toBe(200);
    await expect(step).toBeVisible({ timeout: LIVE_TIMEOUT });
    expect(updatesAfterBack).toBe(0);

    // A reload of the step previews the saved version and says so.
    const previewedOnReload = page.waitForResponse((res) => isPost(res, PREVIEW_PATH));
    await page.reload();
    expect((await previewedOnReload).request().postDataJSON()).toEqual({ evaluationId: id });
    await expect(step).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(step).toContainText(LAST_SAVED_NOTICE);

    // The acknowledgement reason enables Submit; the submit carries it.
    const reason = duplicates.getByRole('textbox');
    await reason.fill('Too short');
    await expect(submit).toBeDisabled();
    await reason.fill(ACK_REASON);
    await expect(submit).toBeEnabled();

    const submitted = page.waitForResponse((res) => isPost(res, `/api/evaluations/${id}/actions/submit`));
    await submit.click();
    const submitResponse = await submitted;
    expect(submitResponse.status(), await submitResponse.text()).toBe(200);
    const body = submitResponse.request().postDataJSON();
    expect(body.baseVersion).toBe(preview.version);
    expect(body.duplicateAcknowledgement.reason).toBe(ACK_REASON);
    expect(body.duplicateAcknowledgement.matchedEvaluationIds).toEqual(expect.arrayContaining(preview.duplicateMatches.map((m) => m.id)));
    expect((await submitResponse.json()).data.status).toBe('submitted');
    await expect(page).toHaveURL(new RegExp(`#/evaluations/${id}$`), { timeout: LIVE_TIMEOUT });

    expect(watch.consoleErrors).toEqual([]);
  } finally {
    await qas.context.close();
  }
});
