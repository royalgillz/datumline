// Browser scenario for the accepted coach's read-only record against the
// seeded store on port 5174 (build slice 6, sub-slice 6c, area C4), with the
// QAS, the QA Lead and the seeded Operational Personnel user in sessions of
// their own. The QAS submits a fresh evaluation, the QA Lead assigns it to
// the Operational Personnel user, that user submits the coaching and the QA
// Lead accepts and closes it, all through the API (decision G146). The coach
// then opens My coaching, finds the record under Completed (not Active), and
// opens it: the page is in read mode, with the record and its coaching
// section but no action panel, no action cards and no action buttons, because
// the server gives the coach an empty `allowedActions` for it, in the list
// and on the full read.
//
// Staged under tests/_pending/slice6/e2e/; the 6b pre-flight (6c merged into 6b, G152) moves it to
// tests/e2e/ by removing the `_pending/slice6/` segment (G147), so the
// imports below are relative to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// Groundline server (clock frozen at the seed anchor) and Vite on 5174. The
// scenario creates and consumes its own record through
// tests/e2e/helpers/review-fixtures.js and tests/e2e/helpers/coaching-
// fixtures.js; no seeded coaching record is touched. The Completed group is
// paged, so the scenario pages it until the record shows.
//
// Expected behavior comes from UI-WORK-TABLE-029
// (docs/intent/workspace-ui/work-queues/work-queues-specs.md), EVAL-VIS-030
// (evaluation-workflow specs), RPT-LIST-045 (reporting specs), the
// evaluation-page design (Page Modes: a reader who keeps read-only access to
// a closed record, such as the Operational Personnel user whose coaching
// response was accepted, lands in `read` mode because `allowedActions` is
// empty; the read layout has no Record, Timeline and Versions tabs) and the
// work-queues design (My coaching).
//
// Test data only: the seeded store is synthetic.
import crypto from 'node:crypto';

import { expect, test } from '@playwright/test';

import { assignedToOps, coachingSubmitted } from './helpers/coaching-fixtures.js';
import { createSubmittedEvaluation } from './helpers/review-fixtures.js';
import { signInAs as signInThroughForm } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const LOAD_TIMEOUT = 30000;
const VIEWPORT = { width: 1440, height: 900 };
const ACTION_BUTTONS = ['Submit coaching', 'Save coaching draft', 'Accept and close', 'Return to Operations'];

/** Sign in, then count console errors from the signed-in page on. */
async function signInAs(...args) {
  const session = await signInThroughForm(...args);
  session.watch.reset();
  return session;
}

function main(page) {
  return page.getByRole('main');
}

function group(page, name) {
  return main(page)
    .locator('section')
    .filter({ has: page.getByRole('heading', { level: 2, name, exact: true }) });
}

function readHeaders(session) {
  return { 'X-Groundline-Expected-User': session.user.id };
}

async function readOf(session, id) {
  const res = await session.page.request.get(`${BASE_URL}/api/evaluations/${id}`, { headers: readHeaders(session) });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data;
}

async function closedRowsOf(session) {
  const rows = [];
  let cursor = null;
  do {
    const params = new URLSearchParams({ status: 'closed', limit: '100', ...(cursor ? { cursor } : {}) });
    const res = await session.page.request.get(`${BASE_URL}/api/evaluations?${params}`, { headers: readHeaders(session) });
    expect(res.status(), `list ${params}`).toBe(200);
    const body = await res.json();
    rows.push(...body.data);
    cursor = body.meta.nextCursor;
  } while (cursor);
  return rows;
}

/** Accept and close a `coaching_delivered` evaluation as the QA Lead of `session`. */
async function acceptCoaching(session, id) {
  const current = await readOf(session, id);
  expect(current.status).toBe('coaching_delivered');
  const res = await session.page.request.post(`${BASE_URL}/api/evaluations/${id}/actions/acceptCoaching`, {
    headers: { Origin: BASE_URL, 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID(), ...readHeaders(session) },
    data: { baseVersion: current.version },
  });
  const text = await res.text();
  expect(res.status(), `Accepting the coaching of ${id}: ${text}`).toBe(200);
  expect(JSON.parse(text).data.status).toBe('closed');
}

/** The link to `id` in `section`, paging the group forward until it shows. */
async function findRowLink(section, id) {
  const link = section.getByRole('link', { name: id, exact: true });
  for (let page = 0; page < 40; page += 1) {
    await expect(section.locator('tbody tr').first()).toBeVisible({ timeout: LOAD_TIMEOUT });
    // The first load shows Skeleton rows in a busy table (UI-DS-FEED-011); wait for the group's real rows.
    await expect(section.locator('table[aria-busy="true"]')).toHaveCount(0, { timeout: LOAD_TIMEOUT });
    if ((await link.count()) > 0) return link;
    const next = section.getByRole('button', { name: /^Next\b/i });
    if ((await next.count()) === 0 || (await next.isDisabled())) break;
    const firstBefore = await section.locator('tbody tr').first().textContent();
    await next.click();
    await expect(section.locator('tbody tr').first()).not.toHaveText(firstBefore, { timeout: LOAD_TIMEOUT });
  }
  throw new Error(`${id} is not in the group`);
}

// @spec UI-WORK-TABLE-029, EVAL-VIS-030, RPT-LIST-045
test('after the QA Lead accepts the coaching, the coach finds the record under My coaching Completed and opens it read-only', async ({ browser }) => {
  test.setTimeout(180_000);
  const qas = await signInAs(browser, 'qas');
  const lead = await signInAs(browser, 'qa_lead');
  const ops = await signInAs(browser, 'ops_personnel', { viewport: VIEWPORT });
  try {
    const created = await createSubmittedEvaluation(qas.page.request);
    const id = created.id;
    await assignedToOps(lead.page.request, id, { opsUserId: ops.user.id });
    await coachingSubmitted(ops.page.request, id);
    await acceptCoaching(lead, id);

    // The server returns the closed record to its accepted coach with an empty allowedActions.
    const listed = (await closedRowsOf(ops)).find((row) => row.id === id);
    expect(listed, `${id} is in the coach's closed list`).toBeTruthy();
    expect(listed.allowedActions).toEqual([]);
    const record = await readOf(ops, id);
    expect(record.status).toBe('closed');
    expect(record.closure?.kind).toBe('coaching_accepted');
    expect(record.allowedActions).toEqual([]);

    // My coaching: the record is under Completed, not under Active.
    await ops.page.goto('about:blank');
    await ops.page.goto('/#/evaluations');
    await expect(main(ops.page).getByRole('heading', { level: 1, name: 'My coaching', exact: true })).toBeVisible({ timeout: LOAD_TIMEOUT });
    const active = group(ops.page, 'Active');
    const completed = group(ops.page, 'Completed');
    await expect(completed).toBeVisible({ timeout: LOAD_TIMEOUT });
    const link = await findRowLink(completed, id);
    await expect(active.getByRole('link', { name: id, exact: true })).toHaveCount(0);
    await expect(main(ops.page).getByRole('button', { name: /export/i })).toHaveCount(0);

    // Opening it lands in read mode: the record with its coaching section, and nothing to act with.
    await link.click();
    await expect(main(ops.page).getByRole('heading', { level: 1, name: new RegExp(id) })).toBeVisible({ timeout: LOAD_TIMEOUT });
    await expect(ops.page.locator('#summary')).toBeVisible({ timeout: LOAD_TIMEOUT });
    await expect(ops.page.locator('#coaching')).toBeVisible();
    await expect(main(ops.page).getByRole('tablist')).toHaveCount(0);
    await expect(main(ops.page).getByRole('heading', { level: 2, name: /^(Coaching for |Verify coaching)/ })).toHaveCount(0);
    // The only radiogroup is the timeline's filter chips, named "Show" (evaluation-page design, Timeline);
    // no rating, response or decision choice is on the page.
    const timelineFilter = main(ops.page).getByRole('radiogroup', { name: 'Show', exact: true });
    await expect(timelineFilter).toHaveCount(1);
    await expect(main(ops.page).getByRole('radiogroup')).toHaveCount(1);
    await expect(main(ops.page).getByRole('radio')).toHaveCount(await timelineFilter.getByRole('radio').count());
    for (const name of ACTION_BUTTONS) {
      await expect(ops.page.getByRole('button', { name, exact: true }), name).toHaveCount(0);
    }
    expect(ops.watch.consoleErrors, 'Operational Personnel console errors').toEqual([]);
  } finally {
    await ops.context.close();
    await lead.context.close();
    await qas.context.close();
  }
});
