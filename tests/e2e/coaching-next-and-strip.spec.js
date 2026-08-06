// Browser scenarios for Next in My Work after a coaching or verification
// send and for the Care Navigator context strip in coach mode, against the
// seeded store on port 5174 (build slice 6, sub-slice 6b, area B7), with the
// QAS, the QA Lead and the seeded Operational Personnel user in sessions of
// their own.
//
//   1. The QAS submits two fresh evaluations and the QA Lead assigns both to
//      the Operational Personnel user through the API (decision G146). That
//      user opens the first: the strip "{Care Navigator}: recent context"
//      sits above the coaching panel (at 1280 px and at 390 px), carries the
//      `own_evaluations` note and no open recurrence cases row, and the page
//      sent the careNavigatorContext query and no recurrence read. The user
//      submits the coaching from the panel, stays on the record and gets
//      Next in My Work naming their next coaching item (the acted record
//      excluded).
//   2. A third fresh evaluation is assigned and its coaching submitted
//      through the API. The QA Lead opens it in verify mode (no strip, G141),
//      accepts and closes it from the panel, stays on the record and gets
//      Next in My Work (or its empty state when nothing else needs them).
//
// Staged under tests/_pending/slice6/e2e/; the 6b pre-flight moves it to
// tests/e2e/ by removing the `_pending/slice6/` segment (G147), so the
// imports below are relative to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// Groundline server (clock frozen at the seed anchor 2026-10-08T16:00:00.000Z)
// and Vite on 5174. The expected suggestion is computed with the client's
// own pure selection (nextWorkItem) over the reader's myWork items at the
// anchor, as tests/e2e/next-in-my-work.spec.js does.
//
// Expected behavior comes from the evaluation-page design (Care Navigator
// context strip; Layout; Action Panels: Next in My Work), the work-queues
// design (Next in My Work), the reporting design (RPT-CONTEXT-004:
// Operational Personnel get `basis: "own_evaluations"`), the recurrence
// design (no recurrence row for Operational Personnel) and
// docs/research/slice6/slice6-plan.json (6b B7).
//
// DOM contract (shared with tests/unit/evaluation/context-strip-coach.test.jsx
// and coaching-next-in-my-work.test.jsx): the slot is
// `[data-slot="post-action-slot"]` inside main; the strip is a `section`
// named "{Care Navigator name}: recent context" with row `section`s; each
// panel root carries `data-shortcut-region` and holds its h2.
//
// Test data only: the seeded store is synthetic.
import { expect, test } from '@playwright/test';

import { nextWorkItem } from '../../src/work/workGroups.js';
import { assignedToOps, coachingSubmitted } from './helpers/coaching-fixtures.js';
import { createSubmittedEvaluation } from './helpers/review-fixtures.js';
import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const ANCHOR_ISO = '2026-10-08T16:00:00.000Z';
const LIVE_TIMEOUT = 30000;
const VIEWPORT = { width: 1280, height: 900 };
const NARROW = { width: 390, height: 844 };
const SLOT = '[data-slot="post-action-slot"]';
const CONTEXT_PATH = '/api/reports/queries/careNavigatorContext';
const CASES_PATH = '/api/recurrence-cases';
const NOTE = 'Based on evaluations assigned to you now or closed with your accepted coaching.';
const EMPTY_TEXT = 'Nothing else needs you right now.';
const NOTES = 'Walked through the follow-up confirmation with the navigator on a sample call.';
const CORRECTIVE = 'Confirm the follow-up appointment on every outbound call.';

test.describe.configure({ mode: 'serial' });

function main(page) {
  return page.getByRole('main');
}

function panelWithHeading(page, heading) {
  return main(page).locator('[data-shortcut-region]').filter({ has: page.getByRole('heading', { level: 2, name: heading }) });
}

function stripOf(page, name) {
  return main(page).getByRole('region', { name: name ? `${name}: recent context` : /: recent context$/ });
}

function isPost(res, pathname) {
  return res.request().method() === 'POST' && new URL(res.url()).pathname === pathname;
}

/** Load `#/evaluations/{id}` as a fresh document and wait for its h1. */
async function openRecord(page, id) {
  await page.goto('about:blank');
  await page.goto(`/#/evaluations/${id}`);
  await expect(main(page).getByRole('heading', { level: 1, name: new RegExp(id) })).toBeVisible({ timeout: LIVE_TIMEOUT });
}

/** The signed-in user's My Work items, read through the page's session. */
async function myWorkItems(session) {
  const res = await session.page.request.post(`${BASE_URL}/api/work-items/queries/myWork`, {
    headers: { Origin: BASE_URL, 'Content-Type': 'application/json', 'X-Groundline-Expected-User': session.user.id },
    data: {},
  });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data.items;
}

/** Record every request the page sends to `pathname` (prefix match). */
function recordRequests(page, pathname) {
  const seen = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith(pathname)) seen.push(request);
  });
  return seen;
}

const currentHash = (page) => page.evaluate(() => window.location.hash);

/** After a 2xx send: the slot shows the expected suggestion, or the empty state, and the page stays on `id`. */
async function expectNextInMyWork(session, id, testInfo, shot) {
  const { page } = session;
  const slot = page.locator(SLOT);
  await expect(slot).toContainText(/Next in My Work:|Nothing else needs you right now\./, { timeout: LIVE_TIMEOUT });
  const items = await myWorkItems(session);
  const expected = nextWorkItem(items, ANCHOR_ISO, { excludeEntityId: id });
  await page.screenshot({ path: testInfo.outputPath(shot), fullPage: true });

  // The page never moves on its own.
  await page.waitForTimeout(2000);
  expect(await currentHash(page)).toBe(`#/evaluations/${id}`);
  return { slot, expected };
}

// ---------------------------------------------------------------------------

// @spec UI-PAGE-CONTEXT-001, UI-PAGE-CONTEXT-012, UI-PAGE-CONTEXT-015, RECUR-UI-029, UI-PAGE-LAYOUT-004, UI-PAGE-NEXT-001, UI-PAGE-NEXT-008, UI-WORK-NEXT-008
test('Operational Personnel see the context strip above the coaching panel, submit, stay and get Next in My Work naming their next coaching item', async ({ browser }, testInfo) => {
  test.setTimeout(240_000);
  const qas = await signInAs(browser, 'qas');
  const lead = await signInAs(browser, 'qa_lead', { viewport: VIEWPORT });
  const ops = await signInAs(browser, 'ops_personnel', { viewport: VIEWPORT });
  try {
    const first = await createSubmittedEvaluation(qas.page.request);
    const second = await createSubmittedEvaluation(qas.page.request);
    await assignedToOps(lead.page.request, first.id, { opsUserId: ops.user.id });
    await assignedToOps(lead.page.request, second.id, { opsUserId: ops.user.id });
    const id = first.id;
    const page = ops.page;
    ops.watch.reset();

    const contextSends = recordRequests(page, CONTEXT_PATH);
    const caseReads = recordRequests(page, CASES_PATH);
    await openRecord(page, id);

    // The strip above the coaching panel, outside it, with the own-evaluations note and no recurrence row.
    const panel = panelWithHeading(page, `Coaching for ${first.careNavigatorName}`);
    const strip = stripOf(page, first.careNavigatorName);
    await expect(panel).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(strip).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(strip).toContainText(NOTE, { timeout: LIVE_TIMEOUT });
    await expect(strip.getByRole('region', { name: 'Score trend' })).toBeVisible();
    await expect(strip.getByRole('region', { name: 'Open recurrence cases' })).toHaveCount(0);
    await expect(strip).not.toContainText(/recurrence/i);
    await expect(panel.getByRole('region', { name: /: recent context$/ })).toHaveCount(0);
    const stripBox = await strip.boundingBox();
    const panelBox = await panel.boundingBox();
    const summaryBox = await page.locator('#summary').boundingBox();
    expect(stripBox.y + stripBox.height, 'the strip ends above the panel').toBeLessThanOrEqual(panelBox.y + 1);
    expect(stripBox.x, 'the strip is right of the record').toBeGreaterThan(summaryBox.x + summaryBox.width / 2);
    expect(contextSends.filter((r) => r.method() === 'POST').length, 'the careNavigatorContext query on entering coach mode').toBeGreaterThanOrEqual(1);
    expect(contextSends[0].postDataJSON()).toEqual({ evaluationId: id });
    expect(caseReads, 'no recurrence read for Operational Personnel').toEqual([]);
    await page.screenshot({ path: testInfo.outputPath('coach-strip-ops_personnel-1280.png'), fullPage: true });

    // Below 1024 px: one column, the strip before the panel and the panel before the record.
    await page.setViewportSize(NARROW);
    await expect(strip).toBeVisible();
    const narrowStrip = await strip.boundingBox();
    const narrowPanel = await panel.boundingBox();
    const narrowSummary = await page.locator('#summary').boundingBox();
    expect(narrowStrip.y + narrowStrip.height).toBeLessThanOrEqual(narrowPanel.y + 1);
    expect(narrowPanel.y).toBeLessThan(narrowSummary.y);
    await page.screenshot({ path: testInfo.outputPath('coach-strip-ops_personnel-390.png'), fullPage: true });
    await page.setViewportSize(VIEWPORT);

    // Submit coaching from the panel; the delivered date is the latest the input allows (the assignment day at the frozen clock).
    await panel.getByRole('textbox', { name: /^Coaching notes/i }).fill(NOTES);
    await panel.getByRole('textbox', { name: /^Corrective action/i }).fill(CORRECTIVE);
    const delivered = panel.getByLabel(/^Coaching delivered on/i);
    const today = await delivered.getAttribute('max');
    expect(today, 'the delivered-on input caps the date at today').toMatch(/^\d{4}-\d{2}-\d{2}$/);
    await delivered.fill(today);
    const submitted = page.waitForResponse((res) => isPost(res, `/api/evaluations/${id}/actions/submitCoaching`));
    await panel.getByRole('button', { name: 'Submit coaching', exact: true }).click();
    const response = await submitted;
    expect(response.status(), await response.text()).toBe(200);

    const { slot, expected } = await expectNextInMyWork(ops, id, testInfo, 'coach-next-in-my-work-ops_personnel.png');
    expect(expected, 'the second assigned evaluation is still in My Work').not.toBeNull();
    await expect(slot).toContainText('Next in My Work:');
    await expect(slot).toContainText(expected.title);
    await expect(slot).not.toContainText(id);
    await expect(slot.getByRole('button', { name: `Open ${expected.title}`, exact: true }).or(slot.getByRole('link', { name: `Open ${expected.title}`, exact: true }))).toBeVisible();

    expect(ops.watch.consoleErrors, 'Operational Personnel console errors').toEqual([]);
  } finally {
    await qas.context.close();
    await lead.context.close();
    await ops.context.close();
  }
});

// @spec UI-PAGE-NEXT-001, UI-PAGE-NEXT-008, UI-WORK-NEXT-008, UI-PAGE-CONTEXT-001
test('the QA Lead accepts and closes from the verification panel, with no context strip, stays and gets Next in My Work', async ({ browser }, testInfo) => {
  test.setTimeout(240_000);
  const qas = await signInAs(browser, 'qas');
  const lead = await signInAs(browser, 'qa_lead', { viewport: VIEWPORT });
  const ops = await signInAs(browser, 'ops_personnel', { viewport: VIEWPORT });
  try {
    const created = await createSubmittedEvaluation(qas.page.request);
    const id = created.id;
    await assignedToOps(lead.page.request, id, { opsUserId: ops.user.id });
    await coachingSubmitted(ops.page.request, id);
    const page = lead.page;
    lead.watch.reset();

    const contextSends = recordRequests(page, CONTEXT_PATH);
    await openRecord(page, id);
    const panel = panelWithHeading(page, 'Verify coaching');
    await expect(panel).toBeVisible({ timeout: LIVE_TIMEOUT });
    // Verify mode carries no strip and sends no context query (G141).
    await expect(stripOf(page)).toHaveCount(0);
    expect(contextSends, 'no careNavigatorContext query in verify mode').toEqual([]);

    await panel.getByRole('radio', { name: /^Accept and close/ }).check();
    const accepted = page.waitForResponse((res) => isPost(res, `/api/evaluations/${id}/actions/acceptCoaching`));
    await panel.getByRole('button', { name: 'Accept and close', exact: true }).click();
    const response = await accepted;
    expect(response.status(), await response.text()).toBe(200);
    expect((await response.json()).data.status).toBe('closed');

    const { slot, expected } = await expectNextInMyWork(lead, id, testInfo, 'verify-next-in-my-work-qa_lead.png');
    if (!expected) {
      await expect(slot).toContainText(EMPTY_TEXT);
      testInfo.annotations.push({ type: 'note', description: 'My Work held no other item for the QA Lead; the empty state was checked.' });
    } else {
      await expect(slot).toContainText('Next in My Work:');
      await expect(slot).toContainText(expected.title);
      await expect(slot).not.toContainText(id);
    }

    expect(lead.watch.consoleErrors, 'QA Lead console errors').toEqual([]);
  } finally {
    await qas.context.close();
    await lead.context.close();
    await ops.context.close();
  }
});
