// The slice-4 end-to-end flow with two role sessions against the seeded store
// on port 5174 (build slice 4, sub-slice 4c, area C10). The QA Lead signs in
// first and keeps the bell in view. The QAS opens + New evaluation, fills
// Call details matching a seeded evaluation (the early duplicate warning
// shows under Call details), selects a High or Critical flag with its
// evidence, rates every rubric, inserts a seeded snippet into a rubric
// comment with the slash picker, writes the overall comment, saves the
// draft (the top-bar save status moves Saving, Saved, All changes saved),
// reviews it (Possible duplicates, acknowledgement reason) and submits, and
// sees Next in My Work in the post-action slot. The create, update and
// submit carry the form's active seconds. The QA Lead's bell rises with the
// `evaluation_submitted` item, which opens the submitted evaluation in the
// read layout at the summary with no earlier-step note (decision G89), and
// the item is in the QA Lead's My Work. A second test checks that the
// Program Director's Insights Overview and the QAS's My performance show
// Time to audit. Every page is checked for console errors, and the QA Lead
// screens are after-screenshots.
//
// Staged under tests/_pending/e2e/; the 4c pre-flight moves it unchanged to
// tests/e2e/, so the imports below are relative to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// Datumline server (clock frozen at the seed anchor) and Vite on 5174. The
// matched record and the flag are picked at run time from the QAS's list,
// reads and draftConfig, never by a hard-coded ID. The flow creates and
// submits one evaluation, so the tests run in order in one worker and the
// store is reseeded by the next Playwright webServer start. The new draft's
// QAS Submission SLA starts at its first save, so its review step needs no
// breach documentation; the breach path on an overdue seeded draft is area
// C2's scenario.
//
// Expected behavior comes from the scoring-form design (Lifecycle, Flags,
// Overall Comment, Snippets in Comment Fields, Early duplicate check,
// Pre-Submission Review, After Submit: Next in My Work, Active time), the
// shell-and-navigation design (Save Status: idle "All changes saved",
// saving "Saving", saved "Saved {time}" for 4 seconds then idle), the
// notifications design (`evaluation_submitted` at High and Critical, title
// "{ID} submitted for review: {severity}", focus `decision`), the
// evaluation-page design (UI-PAGE-MODE-023 read layout while the review
// panel is not hosted; decision G89 summary landing without the
// earlier-step note) and the reporting design (Time to audit on the Program
// Director Overview and the QAS My performance from slice 4, decision G96).
//
// DOM contracts reused from the 4b and 4c staged scenarios: the Call details
// section headed "Call details"; the score panel `aside` "Score summary";
// rubric radiogroups "Rating for {code} {name}"; field IDs from
// `fieldIdForPath`; the review step `[data-slot="review-step"]` with the
// sections "Summary" and "Possible duplicates" and the button "Submit for QA
// Lead review"; the slot `[data-slot="post-action-slot"]`.
//
// The G89 landing is UI-PAGE-LINK-021, cited by the first test.
//
// Test data only: the seeded store is synthetic.
import path from 'node:path';

import { expect, test } from '@playwright/test';

import { rankSnippets, renderSnippet } from '../../src/domain/snippets.js';
import { fieldIdForPath } from '../../src/scoring/fieldPaths.js';
import { REPO_ROOT } from './helpers/dev-a11y-style.js';
import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const LIVE_TIMEOUT = 30000;
const SHOTS_DIR = path.join(REPO_ROOT, 'docs', 'research', 'slice4', 'screens', '4c', 'after');
const PREVIEW_PATH = '/api/evaluations/queries/submitPreview';
const SLOT = '[data-slot="post-action-slot"]';
const SUBMIT = 'Submit for QA Lead review';
const EARLIER_STEP = 'This notification is about an earlier step';
const ACK_REASON = 'Second audit of the same call for calibration.';
const FLAG_EVIDENCE = '02:15';
const FLAG_COMMENT = 'The caller was given dosage advice without a pharmacist check.';
const OVERALL_COMMENT = 'Safety concern raised; the call otherwise followed the script.';
const SNIPPET_EDIT = ' The caller confirmed the plan.';
const MAX_ACTIVE_SECONDS = 28800;

test.describe.configure({ mode: 'serial' });

/** Shared between the two tests: the submitted evaluation's ID. */
let submittedId = null;

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function apiHeaders(user, extra = {}) {
  // POSTs need the app's Origin (the server's origin check), as the other e2e specs send it.
  return { Origin: BASE_URL, 'X-Datumline-Expected-User': user.id, ...extra };
}

async function getData(session, url) {
  const res = await session.page.request.get(`${BASE_URL}${url}`, { headers: apiHeaders(session.user) });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data;
}

async function postQuery(session, url, data) {
  const res = await session.page.request.post(`${BASE_URL}${url}`, { headers: apiHeaders(session.user), data });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data;
}

/**
 * A seeded evaluation of the QAS's own whose duplicate key a new form can
 * reproduce (full MRN, an encounter, a Care Navigator still active in the
 * program's draft configuration), with that configuration.
 */
async function findMatchTarget(qas) {
  const rows = await getData(qas, '/api/evaluations?limit=200');
  for (const row of rows) {
    const record = await getData(qas, `/api/evaluations/${row.id}`);
    const content = record.content ?? {};
    if (record.deleted || !content.mrn || !content.encounterLocal || !content.careNavigatorId) continue;
    const res = await qas.page.request.post(`${BASE_URL}/api/programs/queries/draftConfig`, {
      headers: apiHeaders(qas.user),
      data: { programCode: record.programCode },
    });
    if (res.status() !== 200) continue;
    const config = (await res.json()).data;
    const navigator = (config.careNavigators ?? []).find((cn) => cn.careNavigatorId === content.careNavigatorId);
    if (!navigator) continue;
    return { record, navigatorName: navigator.name, config };
  }
  throw new Error('The seeded store holds no evaluation of the QAS with a full MRN, an encounter and an active Care Navigator; reseed the e2e store.');
}

function isPost(res, pathname) {
  return res.request().method() === 'POST' && new URL(res.url()).pathname === pathname;
}

function bell(page) {
  return page.getByRole('banner').getByRole('button', { name: /^Notifications/ });
}

/** The unread count in the bell's accessible name "Notifications, {n} unread". */
async function unreadCountOf(page) {
  const name = (await bell(page).getAttribute('aria-label')) ?? (await bell(page).textContent()) ?? '';
  const match = /^Notifications, (\d+) unread$/.exec(name.trim());
  return match ? Number(match[1]) : null;
}

const byId = (page, id) => page.locator(`[id="${id}"]`);

// ---------------------------------------------------------------------------

// @spec DATA-BUILD-010, DATA-BUILD-011, DATA-BUILD-022, UI-PAGE-LINK-021, UI-PAGE-RECORD-027, DATA-BUILD-012
test('the QAS creates, saves, reviews and submits a High or Critical evaluation using a snippet past the duplicate warning, and the QA Lead receives it in the bell, the evaluation page and My Work', async ({ browser }, testInfo) => {
  test.setTimeout(300_000);
  const lead = await signInAs(browser, 'qa_lead', { viewport: { width: 1440, height: 900 } });
  const qas = await signInAs(browser, 'qas', { viewport: { width: 1440, height: 900 } });
  try {
    // The signed-out session checks before sign-in answer 401 by design; watch the flow only.
    lead.watch.reset();
    qas.watch.reset();
    await expect(bell(lead.page)).toHaveAccessibleName(/^Notifications, \d+ unread$/, { timeout: LIVE_TIMEOUT });
    const unreadBefore = await unreadCountOf(lead.page);
    expect(unreadBefore).not.toBeNull();

    const { record: match, navigatorName, config } = await findMatchTarget(qas);
    const flag = (config.offeredFlags ?? []).find((f) => f.severity === 'critical') ?? (config.offeredFlags ?? []).find((f) => f.severity === 'high');
    expect(flag, 'the program offers a High or Critical flag').toBeTruthy();
    const rubric = config.rubrics[0];
    const bootstrap = await getData(qas, '/api/bootstrap');
    const ranked = rankSnippets(bootstrap.snippets ?? [], { programCode: config.programCode, fieldKind: 'rubric_comment', rubricCode: rubric.code, rating: 5, query: '' });
    expect(ranked.length, 'the seeded library holds high-band rubric comment snippets').toBeGreaterThan(0);

    // Every write's active seconds (scoring-form design, Active time).
    const page = qas.page;
    const activeSeconds = [];
    page.on('request', (request) => {
      const pathname = new URL(request.url()).pathname;
      if (request.method() !== 'POST') return;
      if (pathname === '/api/evaluations' || /^\/api\/evaluations\/EV-\d+\/actions\/(update|submit)$/.test(pathname)) {
        activeSeconds.push({ pathname, value: request.postDataJSON()?.activeSeconds });
      }
    });

    // + New evaluation from the top bar.
    await page.getByRole('banner').getByRole('link', { name: 'New evaluation' }).click();
    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { level: 1 })).toHaveText('New evaluation', { timeout: LIVE_TIMEOUT });
    const details = main.locator('section').filter({ has: page.getByRole('heading', { level: 2, name: 'Call details', exact: true }) }).last();
    await expect(details).toBeVisible({ timeout: LIVE_TIMEOUT });

    // Call details matching the seeded record's duplicate key.
    const program = details.getByLabel('Program', { exact: true });
    if (((await program.textContent()) ?? '').trim() !== config.programName) {
      await program.click();
      await page.getByRole('option', { name: config.programName, exact: true }).click();
    }
    await details.getByLabel('Care Navigator', { exact: true }).click();
    await page.getByRole('option', { name: navigatorName, exact: true }).click();
    await details.getByLabel('MRN', { exact: true }).fill(match.content.mrn);
    await details.getByLabel('Encounter type', { exact: true }).click();
    await page.getByRole('option').first().click();

    const created = page.waitForResponse((res) => isPost(res, '/api/evaluations'));
    const encounter = details.getByLabel('Encounter date and time', { exact: true });
    await encounter.fill(match.content.encounterLocal.slice(0, 16));
    await encounter.blur();
    const createResponse = await created;
    expect(createResponse.status(), await createResponse.text()).toBe(201);
    const id = (await createResponse.json()).data.id;
    await expect(page).toHaveURL(new RegExp(`#/evaluations/${id}$`), { timeout: LIVE_TIMEOUT });

    // The early duplicate warning under Call details.
    const warning = main.getByRole('status').filter({ hasText: `Possible duplicate: ${match.id}`, visible: true }).first();
    await expect(warning).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(warning).toContainText('You will be asked to confirm before you submit.');

    // A High or Critical flag with its evidence.
    await main.getByRole('checkbox', { name: new RegExp(`\\b${escapeRegExp(flag.code)}\\b`) }).check();
    await byId(page, fieldIdForPath(`content.flags.${flag.code}.evidenceTimestamp`)).fill(FLAG_EVIDENCE);
    await byId(page, fieldIdForPath(`content.flags.${flag.code}.comment`)).fill(FLAG_COMMENT);

    // Every rubric rated 5.
    const groups = main.getByRole('radiogroup', { name: /^Rating for / });
    const rubricCount = await groups.count();
    expect(rubricCount).toBe(config.rubrics.length);
    for (let i = 0; i < rubricCount; i += 1) await groups.nth(i).getByRole('radio', { name: /^5/ }).click();

    // A seeded snippet into the first rubric's comment through the slash picker.
    // A rating of 5 keeps the comment behind "+ Add note" (scoring-form design, Rubric Rows).
    await main.locator(`[data-rubric-code="${rubric.code}"]`).getByRole('button', { name: '+ Add note' }).click();
    const comment = byId(page, fieldIdForPath(`content.results.${rubric.code}.comment`));
    await comment.click();
    await page.keyboard.type('/');
    const list = page.getByRole('listbox', { name: 'Snippets' });
    await expect(list).toBeVisible();
    await expect(list.getByRole('option').first()).toContainText(ranked[0].title);
    await page.keyboard.press('Enter');
    const inserted = renderSnippet(ranked[0].body, { rubricName: rubric.name }).text;
    await expect(comment).toHaveValue(inserted);
    await page.keyboard.type(SNIPPET_EDIT);

    await main.getByLabel('Overall comment', { exact: true }).fill(OVERALL_COMMENT);

    // Save draft: the save status moves Saving, Saved {time}, then All changes saved.
    const banner = page.getByRole('banner');
    let releaseUpdate;
    const updateHeld = new Promise((resolve) => {
      releaseUpdate = resolve;
    });
    await page.route(
      (url) => url.pathname === `/api/evaluations/${id}/actions/update`,
      async (route) => {
        await updateHeld;
        await route.continue();
      },
      { times: 1 },
    );
    const saved = page.waitForResponse((res) => isPost(res, `/api/evaluations/${id}/actions/update`));
    await page.getByRole('complementary', { name: 'Score summary' }).getByRole('button', { name: 'Save draft' }).click();
    await expect(banner.getByText(/^Saving/).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
    releaseUpdate();
    const saveResponse = await saved;
    expect(saveResponse.status(), await saveResponse.text()).toBe(200);
    expect(saveResponse.request().headers()['idempotency-key']).toBeTruthy();
    await expect(banner.getByText(/^Saved\b/).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(banner.getByText(/^All changes saved/).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(banner.getByText(/^Saved\b/)).toHaveCount(0);

    // Review and submit: the step at ?step=review with the duplicate to acknowledge.
    const previewed = page.waitForResponse((res) => isPost(res, PREVIEW_PATH));
    await page.getByRole('complementary', { name: 'Score summary' }).getByRole('button', { name: 'Review and submit' }).click();
    const preview = (await (await previewed).json()).data;
    expect(preview.canSubmit, JSON.stringify(preview.issues ?? preview.fields ?? null)).toBe(true);
    expect(preview.breachRequirement ?? null, 'a draft whose SLA started at its first save is not overdue').toBeNull();
    expect(preview.effectiveSeverity).toMatch(/^(high|critical)$/);
    expect(preview.duplicateMatches.map((m) => m.id)).toContain(match.id);
    await expect(page).toHaveURL(new RegExp(`#/evaluations/${id}\\?(.*&)?step=review`), { timeout: LIVE_TIMEOUT });

    const step = page.locator('[data-slot="review-step"]');
    await expect(step).toBeVisible({ timeout: LIVE_TIMEOUT });
    const duplicates = step.locator('section').filter({ has: page.getByRole('heading', { name: 'Possible duplicates', exact: true }) }).last();
    await duplicates.getByRole('textbox').fill(ACK_REASON);
    const submit = step.getByRole('button', { name: SUBMIT });
    await expect(submit).toBeEnabled();

    const submitted = page.waitForResponse((res) => isPost(res, `/api/evaluations/${id}/actions/submit`));
    await submit.click();
    const submitResponse = await submitted;
    expect(submitResponse.status(), await submitResponse.text()).toBe(200);
    expect((await submitResponse.json()).data.status).toBe('submitted');
    submittedId = id;

    // Next in My Work in the post-action slot, the page still on the record.
    await expect(page.locator(SLOT)).toContainText(/Next in My Work:|Nothing else needs you right now\./, { timeout: LIVE_TIMEOUT });
    await expect.poll(() => page.evaluate(() => window.location.hash), { timeout: LIVE_TIMEOUT }).toBe(`#/evaluations/${id}`);
    await page.screenshot({ path: testInfo.outputPath('flow-qas-after-submit.png'), fullPage: true });

    // Active time: each write carried a whole number of seconds, and the form counted some.
    const sent = activeSeconds.filter((entry) => entry.value !== undefined);
    // A write sent before a whole second has counted carries none (the create, on a fast run).
    expect(sent.map((entry) => entry.pathname)).toContain(`/api/evaluations/${id}/actions/submit`);
    for (const entry of sent) {
      expect(Number.isInteger(entry.value), `${entry.pathname} activeSeconds ${entry.value}`).toBe(true);
      expect(entry.value).toBeGreaterThanOrEqual(0);
      expect(entry.value).toBeLessThanOrEqual(MAX_ACTIVE_SECONDS);
    }
    expect(sent.reduce((sum, entry) => sum + entry.value, 0), 'the flow took active seconds').toBeGreaterThan(0);

    expect(qas.watch.consoleErrors, 'QAS console errors').toEqual([]);

    // The QA Lead: the bell rises live with the evaluation_submitted item.
    const leadPage = lead.page;
    await expect.poll(() => unreadCountOf(leadPage), { timeout: LIVE_TIMEOUT }).toBeGreaterThan(unreadBefore);
    await bell(leadPage).click();
    const item = leadPage
      .getByRole('dialog')
      .locator('li')
      .filter({ hasText: new RegExp(`${id} submitted for review: (High|Critical)`) })
      .first();
    await expect(item).toBeVisible({ timeout: LIVE_TIMEOUT });
    await item.locator('a[href]').first().click();
    await expect(leadPage).toHaveURL(new RegExp(`#/evaluations/${id}\\?focus=decision$`), { timeout: LIVE_TIMEOUT });

    // Review mode: focus=decision lands on the review decision panel (UI-PAGE-RECORD-027), beside the
    // Record, Timeline and Versions tabs (UI-PAGE-MODE-011), with no earlier-step note.
    await expect(leadPage.getByRole('main').getByRole('heading', { level: 1 })).toContainText(id, { timeout: LIVE_TIMEOUT });
    await expect(leadPage.locator('[data-page-mode="score"]')).toHaveCount(0);
    await expect(leadPage.getByRole('main').getByRole('heading', { level: 2, name: 'Review decision' })).toBeFocused({ timeout: LIVE_TIMEOUT });
    await expect(leadPage.getByRole('main').getByRole('tablist').getByRole('tab', { name: 'Timeline', exact: true })).toBeVisible();
    await expect(leadPage.getByText(EARLIER_STEP)).toHaveCount(0);
    await leadPage.screenshot({ path: path.join(SHOTS_DIR, 'submitted-evaluation-qa_lead-1440.png'), fullPage: true });

    // The submitted evaluation is in the QA Lead's My Work.
    await leadPage.evaluate(() => {
      window.location.hash = '#/work';
    });
    await expect(leadPage.getByRole('main').getByRole('heading', { level: 1, name: 'My Work' })).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(leadPage.getByRole('main').getByText(id, { exact: true }).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
    await leadPage.screenshot({ path: path.join(SHOTS_DIR, 'my-work-qa_lead-1440.png'), fullPage: true });

    expect(lead.watch.consoleErrors, 'QA Lead console errors').toEqual([]);
  } finally {
    await qas.context.close();
    await lead.context.close();
  }
});

// @spec DATA-BUILD-022, DATA-BUILD-010
test('Time to audit shows on the Program Director Insights Overview and the QAS My performance after the submission', async ({ browser }, testInfo) => {
  test.setTimeout(180_000);
  expect(submittedId, 'the flow above submitted an evaluation').not.toBeNull();
  for (const role of ['program_director', 'qas']) {
    const session = await signInAs(browser, role, { path: '#/insights' });
    try {
      session.watch.reset();
      await session.page.reload();
      const main = session.page.getByRole('main');
      await expect(main.getByRole('heading', { level: 1 })).toBeVisible({ timeout: LIVE_TIMEOUT });
      await expect(main.getByText(/time to audit/i).first(), `${role}: Time to audit`).toBeVisible({ timeout: LIVE_TIMEOUT });
      if (role === 'program_director') {
        // The chart itself: the Time to audit figure with one panel per default stage, every SLA stage in stage
        // order (RPT Charts table, UI-DS-CHART-030; reporting Decisions row "Time to audit stages and axis", G144).
        const chart = session.page.locator('#main-content [data-chart-key="time_to_audit"]');
        await expect(chart, 'program_director: the Time to audit chart').toBeVisible({ timeout: LIVE_TIMEOUT });
        await expect(chart.locator('[data-slot="chart-panel"] h3')).toHaveText(['QAS Submission', 'QAS Rework', 'QA Lead Review', 'Ops Coaching', 'QA Lead Verification']);
      } else {
        // The QAS's My performance carries Time to audit as the two own-active-minutes tiles (RPT-PAGE-022).
        await expect(session.page.locator('#main-content [data-metric-key="effort.my_active_minutes"]'), 'qas: the two Time to audit tiles').toHaveCount(2, { timeout: LIVE_TIMEOUT });
      }
      await session.page.screenshot({ path: testInfo.outputPath(`time-to-audit-${role}.png`), fullPage: true });
      expect(session.watch.consoleErrors, `${role} console errors`).toEqual([]);
    } finally {
      await session.context.close();
    }
  }
});
