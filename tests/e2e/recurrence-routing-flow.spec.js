// The HLD "recurrence" scripted scenario with three role sessions open at
// once, against the seeded store on port 5174 (build slice 8, sub-slice 8,
// area A9): log, route, completion evidence and resolve on a fresh case.
//
//   1. A fresh Formal Retraining case (three validated medium occurrences on
//      a Care Navigator and flag pair with no case) is opened through
//      tests/e2e/helpers/recurrence-fixtures.js (decision G197). The QA Lead's
//      My Work holds its "Act on case" item, which opens the case page in act
//      mode.
//   2. The QA Lead logs an action (no confirmation), then routes the case: the
//      confirmation names who is notified (Operational Leads and Program
//      Directors of the program, decisions G182 and G183), and the success
//      toasts read "{case label}: action logged" and "{case label}: routed to
//      leadership" (G184), the case label being "{Care Navigator} · {flag
//      code}" (G180). On the routed case the QA Lead adds a note ("Add note",
//      G181).
//   3. The Operational Lead's My Work gains "Log completion evidence"; the
//      bell shows the routed notice and the action-logged notice; the routed
//      notice opens the case, where the only offer is "Log completion
//      evidence", logged with no confirmation.
//   4. The Program Director's bell shows the routed notice; My Work's "Review
//      routed case" opens the case read-only with no action panel; the
//      routed-cases drill from the My Work rail lists the case.
//   5. The QA Lead's bell shows the evidence notice, which opens the case;
//      Resolve confirms (other QA Leads and the Operational Leads and Program
//      Directors are notified, the case being routed in its current episode)
//      and resolves; the panel leaves with the last allowed action.
//   6. The Program Director's open case page shows Resolved live, and the
//      Program Director's and Operational Lead's bells show the resolved
//      notice; the QA Lead's "Act on case" item has left My Work; the case is
//      counted in Cases opened and Cases resolved and is out of Needs
//      attention now.
//
// Collapsed runs of case notices (UI-NAV-CENTER-003, NOTIF-BELL-009) are
// slice 7's (G198), which closed both: CASE_NOTICE_RUNS_COLLAPSE is true, and
// step 6 asserts that the Operational Lead's notification center shows the
// case's consecutive notices as one row with "Show {n} earlier". The run
// collapses in the notification center, where both specs place it; the bell
// lists the newest items as they arrive.
//
// Staged under tests/_pending/slice8/e2e/; the sub-slice 8 pre-flight moves it
// to tests/e2e/, so the imports below are relative to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// Groundline server (clock frozen at the seed anchor) and Vite on 5174.
//
// Expected behavior comes from the HLD (Recurrence escalation; Success
// criteria: the scripted scenarios with two or more role sessions), the
// recurrence design (States: logAction, route, resolve; Notification
// Requests), the notifications design (recurrence types and their text), the
// evaluation-page design (Recurrence Case Page), the work-queues design
// (Sources per role: Act on case, Log completion evidence, Review routed
// case), the reporting design (queue.recurrence_routed, recur.opened,
// recur.resolved, Needs attention now) and decisions G180 to G184, G189,
// G194, G196 to G198 in docs/research/slice8/decisions-8.md.
//
// DOM contract (G184 and the read-mode case page): the case page header is
// `[data-slot="page-header"]` holding the status badge; the panel is the
// section `#case-actions` with radio cards named by the action labels, one
// Textarea labelled "Note", "Note (optional)" or "Reason", and a primary
// button named by the chosen action; Route, Resolve and Lower requirement
// confirm in an alertdialog whose confirm button is named by the action
// label; the action log is `#action-log`; My Work rows are `li[data-work-row]`
// holding a link; the rail cards link `#/insights/drill?key=<key>&...`.
//
// Test data only: the seeded store and every note here are synthetic.
import { expect, test } from '@playwright/test';

import { openCaseWith, freeCasePair } from './helpers/recurrence-fixtures.js';
import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const LIVE_TIMEOUT = 30000;
const PROGRAM_NAME = 'Haven';
const FLAG_CODE = 'RF-04';
// G198: true because slice 7 closed UI-NAV-CENTER-003 and NOTIF-BELL-009 (checked by the sub-slice 8 pre-flight).
const CASE_NOTICE_RUNS_COLLAPSE = true;

const LOG_NOTE = 'Reviewed three calls with the navigator; confirmation steps walked through.';
const ROUTE_NOTE = 'Formal retraining is due; leadership to schedule the session.';
const ADD_NOTE = 'Retraining booked for next week with the team lead present.';
const EVIDENCE_NOTE = 'Retraining delivered and signed off; the checklist is attached to the team file.';
const RESOLVE_NOTE = 'Completion evidence reviewed; the pattern is addressed and the case can close.';

test.describe.configure({ mode: 'serial' });

function apiHeaders(user) {
  return { Origin: BASE_URL, 'Content-Type': 'application/json', 'X-Groundline-Expected-User': user.id };
}

function bell(page) {
  return page.getByRole('banner').getByRole('button', { name: /^Notifications/ });
}

function header(page) {
  return page.locator('#main-content [data-slot="page-header"]');
}

function panel(page) {
  return page.locator('#case-actions');
}

async function openWork(page) {
  await page.evaluate(() => {
    window.location.hash = '#/work';
  });
  const main = page.locator('#main-content');
  await expect(main.getByRole('heading', { level: 1 })).toHaveText('My Work', { timeout: LIVE_TIMEOUT });
  const collapsed = main.locator('h2 button[aria-expanded="false"]');
  while ((await collapsed.count()) > 0) await collapsed.first().click();
  return main;
}

/** The My Work row of `caseId` reading `verb`. */
function workRow(main, caseId, verb) {
  // A `has` locator resolves inside each row, so it starts from the page, not from `main`.
  return main.locator('li[data-work-row]').filter({ hasText: verb }).filter({ has: main.page().locator(`a[href^="#/recurrence/${caseId}"]`) });
}

/**
 * Open the notice reading `text` that links to `caseId`: from the bell when it
 * is among the newest, else from the notification center, which lists every
 * notification. Ends on the case page.
 */
async function openNotice(page, caseId, text) {
  const link = `a[href^="#/recurrence/${caseId}"]`;
  await bell(page).click();
  const popover = page.getByRole('dialog');
  await expect(popover.locator('li').first()).toBeVisible({ timeout: LIVE_TIMEOUT });
  const fromBell = popover.locator('li').filter({ hasText: text }).locator(link);
  if ((await fromBell.count()) > 0) {
    await fromBell.first().click();
  } else {
    await page.keyboard.press('Escape');
    await page.evaluate(() => {
      window.location.hash = '#/notifications';
    });
    const main = page.locator('#main-content');
    const fromCenter = main.locator('li').filter({ hasText: text }).locator(link);
    const more = main.getByRole('button', { name: 'Load more' });
    while ((await fromCenter.count()) === 0 && (await more.count()) > 0) await more.click();
    await fromCenter.first().click();
  }
  await expect(page).toHaveURL(new RegExp(`#/recurrence/${caseId}$`), { timeout: LIVE_TIMEOUT });
}

/** Waits until the bell holds a notice reading `text` for `caseId`, then closes it. */
async function expectBellNotice(page, caseId, text) {
  await expect(async () => {
    await bell(page).click();
    const popover = page.getByRole('dialog');
    const items = popover.locator('li').filter({ has: page.locator(`a[href^="#/recurrence/${caseId}"]`) });
    try {
      await expect(items.filter({ hasText: text }).first()).toBeVisible({ timeout: 2000 });
    } finally {
      await page.keyboard.press('Escape');
    }
  }).toPass({ timeout: LIVE_TIMEOUT });
}

/**
 * The notification center shows the consecutive notices of `caseId` (one `groupKey`) as one row: the newest,
 * reading `newest`, with a "Show {n} earlier" toggle (UI-NAV-CENTER-003, NOTIF-BELL-009; G198).
 */
async function expectCollapsedCaseRun(page, caseId, newest) {
  await page.evaluate(() => {
    window.location.hash = '#/notifications';
  });
  const main = page.locator('#main-content');
  const row = main.locator('li').filter({ has: page.locator(`a[href^="#/recurrence/${caseId}"]`) }).filter({ hasText: newest }).first();
  await expect(row).toBeVisible({ timeout: LIVE_TIMEOUT });
  await expect(row.getByRole('button', { name: /^Show \d+ earlier$/ }), 'the run of case notices collapses with a Show earlier toggle').toBeVisible();
}

/** Pick the action card `name`, fill `note` into the field `field` (if given) and press the primary button. */
async function startAction(page, name, { field, note } = {}) {
  const scope = panel(page);
  await scope.getByRole('radio', { name, exact: true }).click();
  if (field) await scope.getByLabel(field, { exact: true }).fill(note);
  await scope.getByRole('button', { name, exact: true }).click();
}

/** The figures of `keys` this session reads for the current week, keyed by metric key. */
async function figuresOf(session, keys) {
  const res = await session.page.request.post(`${BASE_URL}/api/reports/queries/metrics`, {
    headers: apiHeaders(session.user),
    data: { metrics: keys.map((key) => ({ key, params: {} })), preset: 'current_week' },
  });
  expect(res.status(), await res.text()).toBe(200);
  return Object.fromEntries((await res.json()).data.values.map((value) => [value.key, value.value]));
}

test.setTimeout(300000);

// @spec DATA-BUILD-010, RECUR-UI-021, UI-WORK-SOURCE-021
// @spec NOTIF-RECUR-013, NOTIF-RECUR-014, NOTIF-RECUR-015, NOTIF-RECUR-017
// @spec NOTIF-TEXT-036, NOTIF-TEXT-037, NOTIF-TEXT-038, NOTIF-TEXT-039
// @spec RECUR-NOTIF-013, RECUR-NOTIF-014, RECUR-NOTIF-015, RECUR-NOTIF-016
// @spec RPT-WORK-020, RPT-CASES-002, RPT-CASES-003, RPT-BRIEF-008
// @spec UI-NAV-CENTER-003, NOTIF-BELL-009, RECUR-VIS-011, DATA-BUILD-012
// @irreversible: it closes three new evaluations and opens and resolves a recurrence case on a Care Navigator and flag pair, which no later scenario can restore, so it runs in chromium-last (DATA-SEAM-021, G197).
test('QA Lead, Operational Lead and Program Director take a fresh case through log, route, completion evidence and resolve', { tag: '@irreversible' }, async ({ browser }, testInfo) => {
  const lead = await signInAs(browser, 'qa_lead');
  const opsLead = await signInAs(browser, 'ops_lead');
  const director = await signInAs(browser, 'program_director');
  const sessions = [lead, opsLead, director];
  // The signed-out session checks before sign-in answer 401 by design.
  for (const session of sessions) session.watch.reset();
  try {
    // The QA Lead's figures cover every case of the program; the Program Director's only routed ones (RECUR-VIS-011).
    const before = await figuresOf(lead, ['recur.opened', 'recur.resolved']);
    const directorBefore = await figuresOf(director, ['recur.opened', 'recur.resolved']);

    // 1. A fresh Formal Retraining case, and the QA Lead's Act on case item.
    const pair = await freeCasePair(lead.page.request, { flagCode: FLAG_CODE });
    const opened = await openCaseWith(lead.page.request, { careNavigator: pair.careNavigatorId, flagCode: pair.flagCode, count: 3 });
    expect(opened.requiredActionKey).toBe('formal_retraining');
    expect(opened.status).toBe('open');
    const caseId = opened.id;
    const caseLabel = `${pair.careNavigatorName} · ${pair.flagCode}`;
    const noticeSubject = `${pair.careNavigatorName} · ${pair.flagCode}`;
    testInfo.annotations.push({ type: 'case', description: `${caseId} (${caseLabel})` });

    const afterOpen = await figuresOf(lead, ['recur.opened']);
    expect(afterOpen['recur.opened'], 'Cases opened counts the new case').toBeGreaterThanOrEqual(before['recur.opened'] + 1);
    const directorAfterOpen = await figuresOf(director, ['recur.opened']);
    expect(directorAfterOpen['recur.opened'], "the never-routed case is outside the Program Director's figures").toBe(directorBefore['recur.opened']);

    const leadWork = await openWork(lead.page);
    const actOnCase = workRow(leadWork, caseId, 'Act on case');
    await expect(actOnCase, 'the QA Lead has an Act on case item for the new case').toHaveCount(1, { timeout: LIVE_TIMEOUT });
    await actOnCase.locator(`a[href^="#/recurrence/${caseId}"]`).first().click();
    await expect(lead.page).toHaveURL(new RegExp(`#/recurrence/${caseId}$`), { timeout: LIVE_TIMEOUT });
    await expect(lead.page.locator('#main-content').getByRole('heading', { level: 1 })).toHaveText(caseLabel, { timeout: LIVE_TIMEOUT });
    await expect(panel(lead.page).getByRole('heading', { level: 2, name: 'Actions' })).toBeVisible();

    // 2. Log action, Route to leadership with its confirmation, then Add note on the routed case.
    await startAction(lead.page, 'Log action', { field: 'Note', note: LOG_NOTE });
    await expect(lead.page.getByRole('alertdialog')).toHaveCount(0);
    await expect(lead.page.getByText(`${caseLabel}: action logged`).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(header(lead.page)).toContainText('Action Logged', { timeout: LIVE_TIMEOUT });
    await expect(lead.page.locator('#action-log')).toContainText(LOG_NOTE);

    await startAction(lead.page, 'Route to leadership', { field: 'Note (optional)', note: ROUTE_NOTE });
    const routeConfirm = lead.page.getByRole('alertdialog');
    await expect(routeConfirm).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(routeConfirm).toContainText(`Operational Leads and Program Directors of ${PROGRAM_NAME} are notified.`);
    await lead.page.screenshot({ path: testInfo.outputPath('qa-lead-route-confirm.png'), fullPage: true });
    await routeConfirm.getByRole('button', { name: 'Route to leadership', exact: true }).click();
    await expect(lead.page.getByText(`${caseLabel}: routed to leadership`).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(header(lead.page)).toContainText('Routed to Leadership', { timeout: LIVE_TIMEOUT });

    await startAction(lead.page, 'Add note', { field: 'Note', note: ADD_NOTE });
    await expect(lead.page.getByRole('alertdialog')).toHaveCount(0);
    await expect(lead.page.getByText(`${caseLabel}: note added`).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(lead.page.locator('#action-log')).toContainText(ADD_NOTE);

    // 3. The Operational Lead: My Work item, the routed and action-logged notices, completion evidence.
    const opsWork = await openWork(opsLead.page);
    await expect(workRow(opsWork, caseId, 'Log completion evidence'), 'the Operational Lead has a Log completion evidence item').toHaveCount(1, { timeout: LIVE_TIMEOUT });
    await expectBellNotice(opsLead.page, caseId, `Recurrence case routed to leadership: ${noticeSubject}`);
    await expectBellNotice(opsLead.page, caseId, `Action logged on recurrence case: ${noticeSubject}`);
    await openNotice(opsLead.page, caseId, `Recurrence case routed to leadership: ${noticeSubject}`);
    const opsOffers = panel(opsLead.page).getByRole('radio');
    await expect(opsOffers).toHaveCount(1, { timeout: LIVE_TIMEOUT });
    await expect(opsOffers.first()).toHaveAccessibleName('Log completion evidence');
    await startAction(opsLead.page, 'Log completion evidence', { field: 'Note', note: EVIDENCE_NOTE });
    await expect(opsLead.page.getByRole('alertdialog')).toHaveCount(0);
    await expect(opsLead.page.getByText(`${caseLabel}: completion evidence logged`).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(opsLead.page.locator('#action-log')).toContainText(EVIDENCE_NOTE);
    await opsLead.page.screenshot({ path: testInfo.outputPath('ops-lead-evidence.png'), fullPage: true });

    // 4. The Program Director: routed notice, Review routed case read-only, and the routed-cases drill.
    await expectBellNotice(director.page, caseId, `Recurrence case routed to leadership: ${noticeSubject}`);
    const directorWork = await openWork(director.page);
    const railCard = director.page.locator('[data-slot="kpi-rail"] a[href^="#/insights/drill?key=queue.recurrence_routed&"]');
    await expect(railCard).toHaveCount(1, { timeout: LIVE_TIMEOUT });
    await railCard.click();
    await expect(director.page.locator(`#main-content a[href^="#/recurrence/${caseId}"]`).first(), 'the routed-cases drill lists the case').toBeVisible({ timeout: LIVE_TIMEOUT });

    await openWork(director.page);
    const review = workRow(directorWork, caseId, 'Review routed case');
    await expect(review).toHaveCount(1, { timeout: LIVE_TIMEOUT });
    await review.locator(`a[href^="#/recurrence/${caseId}"]`).first().click();
    await expect(director.page).toHaveURL(new RegExp(`#/recurrence/${caseId}$`), { timeout: LIVE_TIMEOUT });
    await expect(header(director.page)).toContainText('Routed to Leadership', { timeout: LIVE_TIMEOUT });
    await expect(panel(director.page)).toHaveCount(0);
    await expect(director.page.locator('#main-content').locator('textarea, input, select')).toHaveCount(0);
    await expect(director.page.locator('#action-log')).toContainText(EVIDENCE_NOTE);

    // 5. The QA Lead: the evidence notice opens the case; Resolve confirms and resolves.
    await expectBellNotice(lead.page, caseId, `Completion evidence logged: ${noticeSubject}`);
    await openNotice(lead.page, caseId, `Completion evidence logged: ${noticeSubject}`);
    await expect(lead.page.locator('#action-log')).toContainText(EVIDENCE_NOTE, { timeout: LIVE_TIMEOUT });
    await startAction(lead.page, 'Resolve', { field: 'Note', note: RESOLVE_NOTE });
    const resolveConfirm = lead.page.getByRole('alertdialog');
    await expect(resolveConfirm).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(resolveConfirm).toContainText(`Other QA Leads and the Operational Leads and Program Directors of ${PROGRAM_NAME} are notified.`);
    await resolveConfirm.getByRole('button', { name: 'Resolve', exact: true }).click();
    await expect(lead.page.getByText(`${caseLabel}: resolved`).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(header(lead.page)).toContainText('Resolved', { timeout: LIVE_TIMEOUT });
    await expect(panel(lead.page), 'a resolved case offers no action').toHaveCount(0, { timeout: LIVE_TIMEOUT });
    await lead.page.screenshot({ path: testInfo.outputPath('qa-lead-resolved.png'), fullPage: true });

    // 6. The resolution reaches every role: the live case page, the bells, My Work and reporting.
    await expect(header(director.page), 'the Program Director sees the resolution without reloading').toContainText('Resolved', { timeout: LIVE_TIMEOUT });
    await director.page.screenshot({ path: testInfo.outputPath('program-director-resolved.png'), fullPage: true });
    await expectBellNotice(director.page, caseId, `Recurrence case resolved: ${noticeSubject}`);
    await expectBellNotice(opsLead.page, caseId, `Recurrence case resolved: ${noticeSubject}`);
    // The Operational Lead received routed, action logged and resolved on this case in a row (G198).
    if (CASE_NOTICE_RUNS_COLLAPSE) await expectCollapsedCaseRun(opsLead.page, caseId, `Recurrence case resolved: ${noticeSubject}`);

    const leadWorkAfter = await openWork(lead.page);
    await expect(workRow(leadWorkAfter, caseId, 'Act on case'), 'the Act on case item leaves My Work after Resolve').toHaveCount(0, { timeout: LIVE_TIMEOUT });

    const after = await figuresOf(lead, ['recur.resolved']);
    expect(after['recur.resolved'], 'Cases resolved counts the resolution').toBeGreaterThanOrEqual(before['recur.resolved'] + 1);
    const directorAfter = await figuresOf(director, ['recur.opened', 'recur.resolved']);
    expect(directorAfter['recur.opened'], "the routed case joins the Program Director's Cases opened").toBeGreaterThanOrEqual(directorBefore['recur.opened'] + 1);
    expect(directorAfter['recur.resolved'], "and its resolution the Program Director's Cases resolved").toBeGreaterThanOrEqual(directorBefore['recur.resolved'] + 1);
    const insights = await director.page.request.post(`${BASE_URL}/api/reports/queries/insights`, { headers: apiHeaders(director.user), data: { page: 'overview' } });
    expect(insights.status(), await insights.text()).toBe(200);
    const { items } = (await insights.json()).data.summaryStrip.needsAttention;
    expect(items.map((item) => item.id), 'a resolved case is out of Needs attention now').not.toContain(caseId);
    for (const item of items.filter((entry) => entry.entityType === 'recurrenceCase')) {
      const read = await director.page.request.get(`${BASE_URL}/api/recurrence-cases/${item.id}`, { headers: apiHeaders(director.user) });
      expect((await read.json()).data.status, `${item.id} is listed while routed`).toBe('routed');
    }

    for (const session of sessions) expect(session.watch.consoleErrors, `${session.account.label} console errors`).toEqual([]);
  } finally {
    for (const session of sessions) await session.context.close();
  }
});
