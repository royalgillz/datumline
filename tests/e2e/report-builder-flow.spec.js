// Browser scenario for the report definition lifecycle across role sessions
// against the seeded store on port 5174 (build slice 11, sub-slice 11b, area
// B14; decisions G277, G278 and G279 in docs/research/slice11/decisions-11.md):
//
//   1. the Administrator builds a new draft in #/reports/builder (audience QA
//      Lead, grouped by program, Validated evaluations, a table) and previews
//      it as the seeded QA Lead: the preview run carries that user's ID and
//      the preview pane shows the table;
//   2. the Administrator publishes it (the first save replaces the address
//      with ?id=RPD-..., G278); a QA Lead session already on #/reports sees
//      the new definition appear through the live stream, without a reload,
//      and runs it;
//   3. the Administrator adds Average score to the working draft and saves
//      it: the QA Lead still sees version 1 (no Average score column, one
//      version to choose); the Administrator publishes version 2, and the QA
//      Lead's report then shows the Average score column;
//   4. the Administrator archives it: it leaves the QA Lead's Reports list;
//      the QA Lead finds it under Archived, runs it with the banner "Version 2
//      of 2 (archived). ..." and chooses Version 1, which shows "Version 1 of
//      2 (archived). Figures are computed from current data, not from the
//      data at the time of the original export." (RPT-RUN-013);
//   5. Operational Personnel never sees Reports: no navigation link, the
//      not-permitted page on #/reports and #/reports/{id}, and 403 from the
//      definitions API.
//
// No session logs a console error once signed in (DATA-BUILD-011). The
// scenario runs three role sessions side by side, as the slice-11 Playwright
// scenarios must (DATA-BUILD-010); both are close-only citations (G256).
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Custom Report Builder: Lifecycle, Visibility and running, Builder
// preview), RPT-RUN-013 and the shell route table (#/reports needs
// reports.read), and the Report screens specs the @spec line below names.
//
// The scenario creates one definition with a fictional name and leaves it
// archived in the disposable store; a published definition is never
// removed, so the test carries @irreversible and runs in chromium-last
// (DATA-SEAM-021). Test data only.
import { expect, test } from '@playwright/test';

import { METRICS } from '../../src/domain/metrics/catalog.js';
import { asSignedInUser, buildDraft, choose, definitionAction, goToHash, LIVE_TIMEOUT, PRODUCT, publishFromBuilder } from './helpers/report-flow.js';
import { signInAs as signInThroughForm } from './helpers/sessions.js';

const NOT_PERMITTED = 'This page is not available for your role';
const BANNER_TAIL = 'Figures are computed from current data, not from the data at the time of the original export.';
const AVG_SCORE = METRICS['quality.avg_score'].label;

test.describe.configure({ mode: 'serial' });

/** Sign in, then count console errors from the signed-in page on (the signed-out check before sign-in answers 401). */
async function signInAs(...args) {
  const session = await signInThroughForm(...args);
  session.watch.reset();
  return session;
}

const main = (page) => page.getByRole('main');
const reportHeader = (page) => main(page).locator('table thead');
const versionBanner = (page) => main(page).getByRole('status').or(main(page).getByRole('alert')).filter({ hasText: /^\s*Version \d+ of \d+/ });

/** The definition as the Administrator reads it, with its derived fields. */
async function readDefinition(page, id) {
  const res = await page.request.get(`/api/report-definitions/${encodeURIComponent(id)}`, await asSignedInUser(page.request));
  expect(res.status()).toBe(200);
  return (await res.json()).data;
}

/** The Reports list's "Archived" choice: a radio, tab or toggle button, or an option of a status Select. */
async function showArchived(page) {
  const m = main(page);
  const direct = m.getByRole('radio', { name: 'Archived', exact: true }).or(m.getByRole('tab', { name: 'Archived', exact: true })).or(m.getByRole('button', { name: 'Archived', exact: true }));
  if (await direct.count()) {
    await direct.first().click();
    return;
  }
  await choose(page, m.getByRole('combobox', { name: /status|show/i }).first(), 'Archived');
}

// @spec DATA-BUILD-010, DATA-BUILD-011, RPT-RUN-013, RPT-SCREEN-001, RPT-SCREEN-007, RPT-SCREEN-008, RPT-SCREEN-010, RPT-SCREEN-015, RPT-SCREEN-017, RPT-SCREEN-023, RPT-SCREEN-024
test('the Administrator builds, previews as the QA Lead, publishes, republishes and archives a report; the QA Lead follows it live and runs version 1 under Archived; Operational Personnel never sees Reports', { tag: '@irreversible' }, async ({
  browser,
}) => {
  test.setTimeout(420_000);
  const admin = await signInAs(browser, 'administrator', { path: '#/reports' });
  const lead = await signInAs(browser, 'qa_lead', { path: '#/reports' });
  const ops = await signInAs(browser, 'ops_personnel');
  const name = `Builder flow ${Date.now().toString(36)}`;
  try {
    // 1. Build and preview as the seeded QA Lead.
    const previewed = admin.page.waitForRequest(
      (request) => {
        if (request.method() !== 'POST' || !request.url().endsWith('/api/reports/queries/run')) return false;
        try {
          return request.postDataJSON()?.previewAsUserId === lead.user.id;
        } catch {
          return false;
        }
      },
      { timeout: LIVE_TIMEOUT },
    );
    await buildDraft(admin.page, { name, description: 'Validated evaluations per program.', audience: 'qa_lead', groupBy: 'program', metrics: ['quality.evaluations'], chartType: 'table', previewAs: lead.user.name });
    const previewRun = await previewed;
    expect(previewRun.postDataJSON().definition).toMatchObject({ name, audience: 'qa_lead', groupBy: 'program', chartType: 'table' });
    const preview = main(admin.page).getByRole('region', { name: /^Preview/ });
    await expect(preview.locator('table tbody tr').first()).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(preview.locator('table thead')).toContainText(METRICS['quality.evaluations'].label);

    // 2. Publish; the QA Lead's open Reports list shows it without a reload, and the QA Lead runs it.
    await expect(main(lead.page).getByRole('link', { name, exact: true })).toHaveCount(0);
    const { id } = await publishFromBuilder(admin.page);
    const leadLink = main(lead.page).getByRole('link', { name, exact: true });
    await expect(leadLink, 'the published definition arrives through the live stream').toBeVisible({ timeout: LIVE_TIMEOUT });
    await leadLink.click();
    await expect(lead.page).toHaveURL(new RegExp(`#/reports/${id}$`), { timeout: LIVE_TIMEOUT });
    await expect(lead.page).toHaveTitle(`${name} · ${PRODUCT}`, { timeout: LIVE_TIMEOUT });
    await expect(main(lead.page).locator('table tbody tr').first()).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(reportHeader(lead.page)).toContainText(METRICS['quality.evaluations'].label);
    await expect(versionBanner(lead.page)).toHaveCount(0);

    // 3. A saved working draft changes nothing for the QA Lead; the next publish does.
    await goToHash(admin.page, `#/reports/builder?id=${id}`);
    await expect(main(admin.page).getByRole('textbox', { name: /^Name/ })).toHaveValue(name, { timeout: LIVE_TIMEOUT });
    await choose(admin.page, main(admin.page).getByRole('combobox', { name: /^Add metric/ }), AVG_SCORE);
    await definitionAction(admin.page, 'Save draft', 'update');
    expect(await readDefinition(admin.page, id)).toMatchObject({ id, status: 'published', latestPublishedVersion: 1, hasUnpublishedChanges: true });

    await lead.page.reload();
    await expect(main(lead.page).locator('table tbody tr').first()).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(reportHeader(lead.page)).not.toContainText(AVG_SCORE);
    const leadVersions = main(lead.page).getByRole('combobox', { name: /version/i });
    if (await leadVersions.count()) {
      await leadVersions.click();
      // One published version: the latest reads "Latest (version 1)" (RPT-SCREEN-029), and no earlier version is offered.
      await expect(lead.page.getByRole('option', { name: 'Latest (version 1)', exact: true })).toHaveCount(1);
      await expect(lead.page.getByRole('option', { name: /^Version \d+/ })).toHaveCount(0);
      await lead.page.keyboard.press('Escape');
    }

    await definitionAction(admin.page, 'Publish', 'publish');
    expect(await readDefinition(admin.page, id)).toMatchObject({ id, status: 'published', latestPublishedVersion: 2, hasUnpublishedChanges: false });
    await expect(reportHeader(lead.page), 'version 2 reaches the open report').toContainText(AVG_SCORE, { timeout: LIVE_TIMEOUT });
    await expect(versionBanner(lead.page)).toHaveCount(0);

    // 3b. Nothing new to publish: Publish is drawn unavailable; the two-metric preview stays inside the page width;
    // moving to #/reports/builder starts an empty draft with nothing of the definition, and moving back reads it again.
    await expect(main(admin.page).getByRole('button', { name: /^Publish\b/ })).toHaveAttribute('aria-disabled', 'true', { timeout: LIVE_TIMEOUT });
    await expect(main(admin.page).getByRole('region', { name: /^Preview/ }).locator('table tbody tr').first()).toBeVisible({ timeout: LIVE_TIMEOUT });
    expect(await admin.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no sideways page scroll').toBe(true);
    await goToHash(admin.page, '#/reports/builder');
    await expect(main(admin.page).getByRole('textbox', { name: /^Name/ })).toHaveValue('', { timeout: LIVE_TIMEOUT });
    await expect(main(admin.page)).toContainText('A new report draft');
    await expect(main(admin.page)).not.toContainText(id);
    await goToHash(admin.page, `#/reports/builder?id=${id}`);
    await expect(main(admin.page).getByRole('textbox', { name: /^Name/ })).toHaveValue(name, { timeout: LIVE_TIMEOUT });

    // 4. Archive: gone from the QA Lead's list, found under Archived, run with the version banner.
    await definitionAction(admin.page, 'Archive', 'archive');
    expect(await readDefinition(admin.page, id)).toMatchObject({ id, status: 'archived', latestPublishedVersion: 2 });
    await goToHash(lead.page, '#/reports');
    await expect(lead.page).toHaveTitle(`Reports · ${PRODUCT}`, { timeout: LIVE_TIMEOUT });
    await expect(main(lead.page).getByRole('link', { name, exact: true })).toHaveCount(0, { timeout: LIVE_TIMEOUT });
    await showArchived(lead.page);
    const archivedLink = main(lead.page).getByRole('link', { name, exact: true });
    await expect(archivedLink).toBeVisible({ timeout: LIVE_TIMEOUT });
    await archivedLink.click();
    await expect(lead.page).toHaveURL(new RegExp(`#/reports/${id}`), { timeout: LIVE_TIMEOUT });
    await expect(versionBanner(lead.page)).toHaveText(`Version 2 of 2 (archived). ${BANNER_TAIL}`, { timeout: LIVE_TIMEOUT });

    await choose(lead.page, main(lead.page).getByRole('combobox', { name: /version/i }), 'Version 1');
    await expect(lead.page).toHaveURL(new RegExp(`#/reports/${id}\\?(?:.*&)?version=1\\b`), { timeout: LIVE_TIMEOUT });
    await expect(versionBanner(lead.page)).toHaveText(`Version 1 of 2 (archived). ${BANNER_TAIL}`, { timeout: LIVE_TIMEOUT });
    await expect(main(lead.page).locator('table tbody tr').first()).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(reportHeader(lead.page), 'version 1 has one metric').not.toContainText(AVG_SCORE);

    // 5. Operational Personnel: no Reports anywhere.
    await expect(ops.page.getByRole('link', { name: 'Reports', exact: true, includeHidden: true })).toHaveCount(0);
    for (const hash of ['#/reports', `#/reports/${id}`]) {
      await goToHash(ops.page, hash);
      await expect(main(ops.page), hash).toContainText(NOT_PERMITTED, { timeout: LIVE_TIMEOUT });
      await expect(main(ops.page).locator('table')).toHaveCount(0);
    }
    expect((await ops.page.request.get('/api/report-definitions', await asSignedInUser(ops.page.request))).status()).toBe(403);

    for (const [role, session] of [['administrator', admin], ['qa_lead', lead], ['ops_personnel', ops]]) {
      expect([...session.watch.consoleErrors], `${role}: console errors`).toEqual([]);
    }
  } finally {
    await ops.context.close();
    await lead.context.close();
    await admin.context.close();
  }
});
