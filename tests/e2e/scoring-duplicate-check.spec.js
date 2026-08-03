// Browser scenario for the scoring form's early duplicate check against the
// seeded store on port 5174 (sub-slice 4b, area B3): the QAS opens
// + New evaluation, fills Call details with the Care Navigator, MRN and
// encounter date and time of a seeded evaluation they can open, and sees the
// warning Banner under Call details ("Possible duplicate: {ID}, ...", the ID
// a link opening in a new tab, then "You will be asked to confirm before you
// submit."). The page shows no console errors, and the warning is captured as
// an after-screenshot.
//
// Staged under tests/_pending/e2e/; the 4b pre-flight moves it unchanged to
// tests/e2e/, so the imports below are relative to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// Groundline server and Vite on 5174 with the clock frozen at the seed
// anchor. The matched record is picked at run time from the QAS's own list
// (GET /api/evaluations) and read (GET /api/evaluations/:id), never by a
// hard-coded ID. Typing a valid encounter on a new form queues the start
// save (scoring-form design, Lifecycle in the Form), so the scenario creates
// one draft in the store; the store is reseeded by the next Playwright
// webServer start, and the scenario runs serially.
//
// Expected behavior comes from
// docs/intent/workspace-ui/scoring-form/scoring-form-design.md (Call Details,
// Early duplicate check) and
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (the
// duplicate key: program, Care Navigator, normalized MRN and the encounter
// minute; matches in any status other than the current record; `canOpen`
// true when the caller may open the match).
//
// Test data only: the seeded store is synthetic.
import path from 'node:path';

import { expect, test } from '@playwright/test';

import { REPO_ROOT } from './helpers/dev-a11y-style.js';
import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const LIVE_TIMEOUT = 30000;
const SHOTS_DIR = path.join(REPO_ROOT, 'docs', 'research', 'slice4', 'screens', '4b', 'after');
const CONFIRM_LINE = 'You will be asked to confirm before you submit.';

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
 * still active in the program's draft configuration. Returns the record, the
 * Care Navigator's name and the program's name.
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

// @spec UI-SCORE-DUP-001, UI-SCORE-DUP-004, UI-SCORE-DUP-005, EVAL-DUP-007, EVAL-DUP-008, UI-SCORE-CALL-001, UI-SCORE-CALL-003
test('the QAS fills Call details matching a seeded evaluation and sees the early duplicate warning under Call details', async ({ browser }, testInfo) => {
  const qas = await signInAs(browser, 'qas', { viewport: { width: 1440, height: 900 } });
  const { page, watch } = qas;
  try {
    const { record, navigatorName, programName } = await findMatchTarget(qas);
    const { content } = record;

    // The signed-out session check before sign-in answers 401 by design; watch the form only.
    watch.reset();
    await page.evaluate(() => {
      window.location.hash = '#/evaluations/new';
    });
    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { level: 1 })).toHaveText('New evaluation', { timeout: LIVE_TIMEOUT });
    // The innermost section holding the heading (the form root may be a section too).
    const details = main.locator('section').filter({ has: page.getByRole('heading', { level: 2, name: 'Call details', exact: true }) }).last();
    await expect(details).toBeVisible({ timeout: LIVE_TIMEOUT });

    // Program first: chosen unless it is already preselected.
    const program = details.getByLabel('Program', { exact: true });
    if (((await program.textContent()) ?? '').trim() !== programName) {
      await program.click();
      await page.getByRole('option', { name: programName, exact: true }).click();
    }
    await expect(program).toHaveText(programName);

    const navigator = details.getByLabel('Care Navigator', { exact: true });
    await navigator.click();
    await page.getByRole('option', { name: navigatorName, exact: true }).click();
    await expect(navigator).toContainText(navigatorName);

    await details.getByLabel('MRN', { exact: true }).fill(content.mrn);
    const encounter = details.getByLabel('Encounter date and time', { exact: true });
    await encounter.fill(content.encounterLocal.slice(0, 16));
    await encounter.blur();
    await expect(encounter).not.toHaveAttribute('aria-invalid', 'true');

    // The warning: a status Banner directly under Call details, the match linked in a new tab.
    const warning = main.getByRole('status').filter({ hasText: `Possible duplicate: ${record.id}`, visible: true }).first();
    await expect(warning).toBeVisible({ timeout: LIVE_TIMEOUT });
    const text = ((await warning.textContent()) ?? '').replace(/\s+/g, ' ');
    const masked = record.content.mrnMasked ?? '';
    expect(text).toContain(`Possible duplicate: ${record.id},`);
    if (masked) expect(text).toContain(`MRN ending ${masked.slice(-4)}`);
    expect(text).toContain(`scored by ${record.qasNameSnapshot}`);
    expect(text).toContain(CONFIRM_LINE);
    expect(text).not.toContain(content.mrn);
    const link = warning.getByRole('link', { name: record.id, exact: true });
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('href', new RegExp(`#/evaluations/${record.id}$`));

    const flagsHeading = main.getByRole('heading', { level: 2, name: 'Red Flags and Critical Failures', exact: true });
    const order = await page.evaluate(
      ([w, d, f]) => ({
        afterDetails: Boolean(d.compareDocumentPosition(w) & Node.DOCUMENT_POSITION_FOLLOWING) || d.contains(w),
        beforeFlags: Boolean(w.compareDocumentPosition(f) & Node.DOCUMENT_POSITION_FOLLOWING),
      }),
      [await warning.elementHandle(), await details.getByLabel('Source reference', { exact: true }).elementHandle(), await flagsHeading.elementHandle()],
    );
    expect(order).toEqual({ afterDetails: true, beforeFlags: true });

    // The warning collects nothing.
    await expect(warning.getByRole('checkbox')).toHaveCount(0);
    await expect(warning.getByRole('textbox')).toHaveCount(0);

    await warning.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(SHOTS_DIR, 'scoring-duplicate-warning-qas-1440.png'), fullPage: false });
    await page.screenshot({ path: testInfo.outputPath('scoring-duplicate-warning-qas-1440.png'), fullPage: true });

    expect(watch.consoleErrors).toEqual([]);
  } finally {
    await qas.context.close();
  }
});
