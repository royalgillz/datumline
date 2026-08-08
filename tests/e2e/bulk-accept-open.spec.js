// Browser scenario for the bulk Accept and close Open link against the seeded
// store on port 5174 (build slice 6, sub-slice 6c, area C2): the QA Lead
// selects an overdue coaching_delivered evaluation on the pipeline table,
// runs bulk Accept and close, and the server refuses the item with
// BREACH_DOCUMENTATION_REQUIRED; the result dialog lists it as not applied
// with its reason and an Open link; Open opens the pipeline side panel
// (`peek`) with the verification panel and Accept and close preselected; the
// QA Lead completes the overdue comment and the breach fields there and
// closes the evaluation with its coaching accepted. The page is checked for
// console errors and screenshotted.
//
// Staged under tests/_pending/slice6/e2e/; the 6b pre-flight (6c merged into 6b, G152) moves it
// unchanged to tests/e2e/ (G147), so the imports below are relative to that
// final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// Groundline server (clock frozen at the seed anchor) and Vite on 5174. An
// overdue stage cannot be created at the frozen clock, so the scenario uses a
// seeded overdue coaching_delivered record (open-coached-a or b, decision
// G146), picked at run time from the reader's list by its live state and the
// read's `allowedActions` (acceptCoaching needing `breach`), never by a
// hard-coded ID. It takes the last such record, since
// coaching-breach.spec.js closes the first; the store is reseeded by the next
// Playwright webServer start.
//
// Test seam: the bulk confirmation leaves out rows the client already knows
// are overdue (UI-WORK-BULK-018), so an overdue row reaches the server only
// when its stage became overdue after the list was read. The frozen clock
// cannot pass a deadline, so the scenario stands in for that moment: it
// rewrites the chosen row's open attempt to on track in the list responses
// the page reads (GET /api/evaluations only), and the server, which decides
// the item on the stored record, answers BREACH_DOCUMENTATION_REQUIRED. The
// single read the side panel makes is left untouched, so the panel shows the
// record as overdue.
//
// Expected behavior comes from the work-queues design (Bulk Actions and
// Export: Result, the Open link on the pipeline table), the evaluation-page
// design (Confirmation policy; Page Modes: a bulk key preselects its single
// action; Action Panels, the Verification row), the evaluation-workflow
// design (Bulk actions; acceptCoaching with its comment and breach when
// overdue), the SLA design (bulk items overdue at their turn) and decisions
// G140, G142 and G146 in docs/research/slice6/decisions-6.md.
//
// DOM contracts (shared with tests/e2e/bulk-actions.spec.js,
// coaching-breach.spec.js and the unit tests): each table row's selection
// control is the checkbox in that row; the bulk bar and confirm buttons are
// named from "Accept and close"; the result dialog is the dialog reporting
// "Not applied", its not-applied rows the items of the list named from "Not
// applied", each with an Open control named from "Open"; the side panel is
// the dialog named with the evaluation ID; the verification panel holds the
// h2 "Verify coaching", its action cards radios named "Accept and close" and
// "Return to Operations", the comment "Comment", the breach fields the
// combobox "Breach category" and the textbox "Explanation".
//
// Test data only: the seeded store is synthetic.
import path from 'node:path';

import { expect, test } from '@playwright/test';

import { REPO_ROOT } from './helpers/dev-a11y-style.js';
import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const LIVE_TIMEOUT = 30000;
const VIEWPORT = { width: 1280, height: 800 };
const SHOTS_DIR = path.join(REPO_ROOT, 'docs', 'research', 'slice6', 'screens', '6b', 'after');
const ACCEPT = 'Accept and close';
const RETURN = 'Return to Operations';
const BULK_PATH = '/api/evaluations/actions/bulkAcceptCoaching';
const TABLE_HASH = '#/pipeline?view=table&status=coaching_delivered';
const BREACH_REASON = 'Overdue: needs breach documentation';
const BREACH_EXPLANATION = 'Verification was held while the coaching recordings were checked.';
const ACCEPT_COMMENT = 'Coaching verified against the follow-up calls this week.';
// Within two years of the frozen seed anchor: SLA time math refuses a later instant (src/domain/businessHours.js) and the page would throw.
const FAR = Object.freeze({ dueSoonAtIso: '2027-09-01T14:00:00.000Z', deadlineIso: '2027-09-01T22:00:00.000Z', followUpAtIso: '2027-09-02T22:00:00.000Z' });

test.describe.configure({ mode: 'serial' });

function apiHeaders(user) {
  return { 'X-Groundline-Expected-User': user.id };
}

async function readOf(session, id) {
  const res = await session.page.request.get(`${BASE_URL}/api/evaluations/${id}`, { headers: apiHeaders(session.user) });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data;
}

async function listOf(session, status) {
  const res = await session.page.request.get(`${BASE_URL}/api/evaluations?status=${status}&limit=200`, { headers: apiHeaders(session.user) });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data;
}

const entryOf = (record, action) => (record.allowedActions ?? []).find((entry) => (entry?.action ?? entry) === action) ?? null;

/** The last overdue coaching_delivered record the QA Lead may accept only with breach documentation. */
async function overdueDelivered(session) {
  const rows = (await listOf(session, 'coaching_delivered')).filter((row) => /^overdue/.test(row.activeAttempt?.liveState ?? '')).reverse();
  for (const row of rows) {
    const candidate = await readOf(session, row.id);
    if (entryOf(candidate, 'acceptCoaching')?.requires?.breach === true) return candidate;
  }
  return null;
}

/** Show the row `id` as on track in every list response the page reads (the test seam above). */
async function showOnTrack(page, id) {
  await page.route(
    (url) => url.pathname === '/api/evaluations',
    async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const response = await route.fetch();
      const json = await response.json();
      if (Array.isArray(json?.data)) {
        json.data = json.data.map((row) => (row?.id === id && row.activeAttempt ? { ...row, activeAttempt: { ...row.activeAttempt, ...FAR, liveState: 'on_track' } } : row));
      }
      return route.fulfill({ response, json });
    },
  );
}

function isPost(res, pathname) {
  return res.request().method() === 'POST' && new URL(res.url()).pathname === pathname;
}

async function goToHash(page, hash) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
}

function peekOf(page) {
  const hash = new URL(page.url()).hash;
  const mark = hash.indexOf('?');
  return new URLSearchParams(mark >= 0 ? hash.slice(mark + 1) : '').get('peek');
}

function rowOf(page, id) {
  return page.getByRole('main').getByRole('row').filter({ has: page.getByRole('link', { name: id, exact: true }) });
}

async function isDisabled(button) {
  return (await button.isDisabled()) || (await button.getAttribute('aria-disabled')) === 'true';
}

async function fillBreach(page, panel) {
  const category = panel.getByRole('combobox', { name: /Breach category/i });
  await expect(category).toBeVisible({ timeout: LIVE_TIMEOUT });
  await category.click();
  await page.getByRole('option').first().click();
  await panel.getByRole('textbox', { name: /^Explanation/i }).fill(BREACH_EXPLANATION);
  const other = panel.getByRole('textbox', { name: /^Other reason/i });
  if ((await other.count()) > 0) await other.fill(BREACH_EXPLANATION);
}

// ---------------------------------------------------------------------------

// @irreversible: it closes a seeded overdue QA Lead Verification, which the frozen clock cannot recreate, so it runs in chromium-last.
// @spec UI-WORK-BULK-022, UI-PAGE-MODE-022, UI-PAGE-CONFIRM-007, EVAL-BULK-013, EVAL-BULK-014, SLA-BREACH-022, DATA-ERR-033
test('the QA Lead bulk-accepts an overdue record on the pipeline table, opens it from the result dialog with Accept and close preselected, and closes it with breach documentation', { tag: '@irreversible' }, async ({ browser }, testInfo) => {
  test.setTimeout(180_000);
  const lead = await signInAs(browser, 'qa_lead', { viewport: VIEWPORT });
  try {
    lead.watch.reset();
    const { page } = lead;

    const record = await overdueDelivered(lead);
    expect(record, 'the seeded store holds an overdue coaching_delivered record the QA Lead may accept; reseed the e2e store').not.toBeNull();
    const id = record.id;
    await showOnTrack(page, id);

    // Select the row on the pipeline table and run bulk Accept and close.
    await goToHash(page, TABLE_HASH);
    const row = rowOf(page, id);
    await expect(row).toBeVisible({ timeout: LIVE_TIMEOUT });
    await row.getByRole('checkbox').check();
    await page.getByRole('main').getByRole('button', { name: new RegExp(`^${ACCEPT}`) }).click();
    const confirm = page.getByRole('alertdialog');
    await expect(confirm).toBeVisible({ timeout: LIVE_TIMEOUT });

    const sent = page.waitForRequest((request) => new URL(request.url()).pathname === BULK_PATH && request.method() === 'POST');
    const answered = page.waitForResponse((res) => isPost(res, BULK_PATH));
    await confirm.getByRole('button', { name: new RegExp(`^${ACCEPT}`) }).click();
    expect((await sent).postDataJSON().items.map((item) => item.id)).toEqual([id]);
    const response = await answered;
    expect(response.status(), await response.text()).toBe(200);
    const [result] = (await response.json()).data.results;
    expect([result.id, result.outcome, result.error?.code]).toEqual([id, 'failed', 'BREACH_DOCUMENTATION_REQUIRED']);

    // The result dialog lists the item for completion one at a time.
    const dialog = page.getByRole('dialog').filter({ hasText: 'Not applied' });
    await expect(dialog).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(dialog).toContainText('Applied: 0');
    await expect(dialog).toContainText('Not applied: 1');
    const item = dialog.getByRole('list', { name: /^Not applied/ }).getByRole('listitem').filter({ hasText: id });
    await expect(item).toContainText(BREACH_REASON);
    await page.screenshot({ path: path.join(SHOTS_DIR, 'bulk-accept-result-qa_lead-1280.png'), fullPage: false });

    // Open: the side panel hosts the verification panel with Accept and close preselected.
    await item.getByRole('link', { name: /^Open/ }).or(item.getByRole('button', { name: /^Open/ })).first().click();
    await expect.poll(() => peekOf(page), { timeout: LIVE_TIMEOUT }).toBe(id);
    const panel = page.getByRole('dialog', { name: id, exact: true });
    await expect(panel.getByRole('heading', { level: 2, name: 'Verify coaching' })).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(panel.getByRole('radio', { name: new RegExp(`^${ACCEPT}`) })).toBeChecked({ timeout: LIVE_TIMEOUT });
    await expect(panel.getByRole('radio', { name: new RegExp(`^${RETURN}`) })).not.toBeChecked();

    // The overdue record needs the comment and the breach documentation before Accept and close.
    const accept = panel.getByRole('button', { name: ACCEPT, exact: true });
    expect(await isDisabled(accept), 'comment and breach fields empty').toBe(true);
    await fillBreach(page, panel);
    await panel.getByRole('textbox', { name: /^Comment/ }).fill(ACCEPT_COMMENT);
    await expect(accept).toBeEnabled({ timeout: LIVE_TIMEOUT });
    await page.screenshot({ path: path.join(SHOTS_DIR, 'bulk-accept-open-side-panel-qa_lead-1280.png'), fullPage: false });

    const closed = page.waitForResponse((res) => isPost(res, `/api/evaluations/${id}/actions/acceptCoaching`));
    await accept.click();
    const single = await closed;
    expect(single.status(), await single.text()).toBe(200);
    expect((await single.json()).data.status).toBe('closed');
    const body = single.request().postDataJSON();
    expect(body.comment).toBe(ACCEPT_COMMENT);
    expect(body.breach?.breachCategoryId).toBeTruthy();
    expect(body.breach?.explanation).toBe(BREACH_EXPLANATION);

    const after = await readOf(lead, id);
    expect(after.closure).toMatchObject({ kind: 'coaching_accepted', comment: ACCEPT_COMMENT });
    await page.screenshot({ path: testInfo.outputPath('bulk-accept-open-qa_lead.png'), fullPage: true });
    expect(lead.watch.consoleErrors, 'QA Lead console errors').toEqual([]);
  } finally {
    await lead.context.close();
  }
});
