// The SLA configuration governance flow with two role sessions (and a QA
// Lead watching) against the seeded store on port 5174 (build slice 9, area
// A10; decisions G204, G208, G209, G214 and G217 in
// docs/research/slice9/decisions-9.md). One serial describe:
//
//   1. The Administrator opens the seeded pending request (scr-pending) from
//      My Work's Decide row and from the bell, reads its DiffCard, opens the
//      Reject dialog, types a reason and closes the dialog: the unsaved-
//      changes guard asks first (Stay keeps the dialog and its reason, Leave
//      without saving closes it). Nothing is sent; scr-pending stays pending.
//   2. The Program Director proposes a calendar change from SLA settings (the
//      Request change Sheet): one added holiday at least 300 days after the
//      anchor, a reason, and "At a time" activation five days ahead. The
//      Administrator's My Work gains the Decide row live and the bell rises
//      with "Approval needed"; the Administrator approves from the row: the
//      request is scheduled and the Program Director's bell gets "approved
//      and scheduled". The Decide row leaves the Administrator's My Work.
//   3. The Administrator cancels the scheduled activation with a reason: the
//      request is canceled, the Program Director is told, and the live
//      calendar never gained the holiday.
//   4. A second proposal (through the API, "On approval", another far
//      holiday) is approved immediately: the calendar activates inside the
//      approval. A QA Lead session open on My Work refetches GET
//      /api/bootstrap in the background and never enters Refreshing ("Updating
//      your workspace", main aria-busy). The Program Director's "is now
//      active" notice opens the activated request detail with the added
//      holiday as the proposed value (NOTIF-LINK-005); the approving
//      Administrator gets no notice about it.
//
// The flow never decides scr-pending, never changes an allowance or the
// business window, and only adds holidays past every seeded and test
// deadline (G217), so the other spec files sharing the store are unaffected.
// Scheduled activation timing stays with the API tests on a manual clock
// (SLA-GOV-018, 039, 040): the server clock is frozen at the anchor, so the
// scheduled request never activates here.
//
// Staged under tests/_pending/slice9/e2e/; the slice-9 pre-flight moves it to
// tests/e2e/, so the imports below are relative to that final place.
//
// Locators follow the SLA Governance Screens specs (G200, G203, G204, G207
// labels: "Approve", "Reject", "Cancel activation"; the proposal Sheet's
// activation RadioGroup "On approval" and "At a time"; "Request change",
// "Add holiday" with the "Holiday date" and "Holiday name" fields, and
// "Submit for approval", SLA-SCREEN-006, 009 and 012).
//
// Specs cited without a marker change: UI-WORK-SOURCE-021 (its governance
// Decide part), UI-NAV-DIRTY-003 (governance decision dialogs, G209),
// DATA-BUILD-012 (two role sessions at once). The bootstrap refresh after
// the immediate activation cites DATA-LIVE-043 (G214).
//
// Test data only: the seeded store is synthetic; every reason and holiday
// label here is fictional.
import crypto from 'node:crypto';

import { expect, test } from '@playwright/test';

import {
  ANCHOR_ISO,
  anchorDatePlus,
  apiHeaders,
  BASE_URL,
  bell,
  detailHash,
  detailUrl,
  farHolidayDate,
  listAll,
  LIVE_TIMEOUT,
  myWorkRow,
  openDecideItem,
  openNotice,
  PROGRAM_CODE,
  seededGovernanceIds,
  shot,
  unreadCountOf,
} from './helpers/governance-flow.js';
import { signInAs } from './helpers/sessions.js';

const VIEWPORT = { width: 1440, height: 900 };
// A governance notice names the change by its subject; its entity chip carries the ID (NOTIF-TEXT-043 to 049).
const CHANGE = 'Business calendar change';
const PROPOSAL_REASON = 'Close the program for the pilot review day next year.';
const SECOND_REASON = 'Close the program for the staff training day next year.';
const APPROVE_REASON = 'Agreed with the operations team for next year.';
const CANCEL_REASON = 'The review day moved; a new request will follow.';
const DRAFT_REASON = 'Typed but never sent by this test.';
const FIRST_HOLIDAY_LABEL = 'Test pilot review day';
const SECOND_HOLIDAY_LABEL = 'Test staff training day';

test.describe.configure({ mode: 'serial' });

// @irreversible on every test of this serial flow (DATA-SEAM-021): it creates SLA configuration
// requests, schedules and cancels one and activates a calendar change, which raises the HAVEN
// calendar revision for the rest of the run, so the whole file runs in chromium-last.

let admin;
let director;
let lead;
let ids;
let firstId;
let secondId;
let firstHoliday;
let secondHoliday;

async function userOf(page) {
  const res = await page.request.get(`${BASE_URL}/api/auth/me`);
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data.user;
}

async function readRecord(page, path) {
  const user = await userOf(page);
  const res = await page.request.get(`${BASE_URL}${path}`, { headers: apiHeaders(user) });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data;
}

const readRequest = (page, id) => readRecord(page, `/api/sla-configuration-requests/${id}`);

async function liveCalendar(page) {
  const [calendar] = await listAll(page, '/api/program-calendars', { programCode: PROGRAM_CODE });
  expect(calendar, `the ${PROGRAM_CODE} calendar`).toBeTruthy();
  return calendar;
}

/** The signed-in user's My Work items, read through the page's session. */
async function myWorkItems(page) {
  const user = await userOf(page);
  const res = await page.request.post(`${BASE_URL}/api/work-items/queries/myWork`, { headers: apiHeaders(user), data: {} });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data.items;
}

/** The signed-in user's notifications about `id`. */
async function noticesAbout(page, id) {
  const all = await listAll(page, '/api/notifications', {});
  return all.filter((n) => n.link?.entityId === id);
}

/** The main region's decision dialog (role dialog, not the unsaved-changes alert dialog). */
function decisionDialog(page) {
  return page.getByRole('dialog').filter({ has: page.getByRole('textbox') }).last();
}

async function decide(page, action, reason) {
  await page.getByRole('main').getByRole('button', { name: action, exact: true }).click();
  const dialog = decisionDialog(page);
  await expect(dialog).toBeVisible({ timeout: LIVE_TIMEOUT });
  await dialog.getByRole('textbox').first().fill(reason);
  await dialog.getByRole('button', { name: action, exact: true }).click();
  await expect(dialog).toBeHidden({ timeout: LIVE_TIMEOUT });
}

/** Record whether the page ever shows the Refreshing state from now on. */
async function watchRefreshing(page) {
  await page.evaluate(() => {
    window.__sawRefreshing = false;
    const check = () => {
      const main = document.getElementById('main-content');
      if ((main && main.getAttribute('aria-busy') === 'true') || (document.body.textContent ?? '').includes('Updating your workspace')) window.__sawRefreshing = true;
    };
    check();
    window.__refreshingObserver = new MutationObserver(check);
    window.__refreshingObserver.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  });
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  admin = await signInAs(browser, 'administrator', { viewport: VIEWPORT });
  director = await signInAs(browser, 'program_director', { viewport: VIEWPORT });
  lead = await signInAs(browser, 'qa_lead', { viewport: VIEWPORT });
  // The signed-out session checks before sign-in answer 401 by design; watch the flow only.
  for (const s of [admin, director, lead]) s.watch.reset();
  ids = await seededGovernanceIds(admin.page);
  const calendar = await liveCalendar(admin.page);
  firstHoliday = farHolidayDate(calendar, { nth: 0 });
  secondHoliday = farHolidayDate(calendar, { nth: 1 });
});

test.afterAll(async () => {
  for (const s of [lead, director, admin]) await s?.context.close();
});

test.afterEach(async () => {
  for (const [name, s] of [['Administrator', admin], ['Program Director', director], ['QA Lead', lead]]) {
    expect(s.watch.consoleErrors, `${name} console errors`).toEqual([]);
  }
});

// @spec UI-WORK-SOURCE-021, UI-NAV-DIRTY-003, UI-NAV-DIRTY-013, UI-NAV-DIRTY-014, NOTIF-LINK-005, NOTIF-LINK-008, SLA-GOV-047
test('the Administrator opens the seeded pending request from Decide and from the bell, and a typed reason is guarded', { tag: '@irreversible' }, async () => {
  test.setTimeout(180_000);
  const page = admin.page;
  const before = await readRequest(page, ids.scrPending);
  expect(before.status, 'scr-pending is pending at the anchor').toBe('pending_approval');

  // From My Work's Decide row.
  await openDecideItem(page, ids.scrPending);
  const main = page.getByRole('main');
  await expect(main.getByText(ids.scrPending).first()).toBeVisible();
  await expect(main.getByRole('region', { name: 'Changed fields' })).toBeVisible({ timeout: LIVE_TIMEOUT });
  await shot(page, 'config-flow-1-decide-landing-administrator-1440');

  // From the bell (or the notification center when the seeded notice is older than the bell's latest items).
  await page.evaluate(() => {
    window.location.hash = '#/work';
  });
  await openNotice(page, ids.scrPending, { also: 'Approval needed' });
  await expect(page).toHaveURL(detailUrl(ids.scrPending), { timeout: LIVE_TIMEOUT });
  await expect(main.getByRole('region', { name: 'Changed fields' })).toBeVisible({ timeout: LIVE_TIMEOUT });

  // A typed reason is guarded when the dialog closes.
  await main.getByRole('button', { name: 'Reject', exact: true }).click();
  const dialog = decisionDialog(page);
  await expect(dialog).toBeVisible();
  await dialog.getByRole('textbox').first().fill(DRAFT_REASON);
  await shot(page, 'config-flow-1-reject-dialog-administrator-1440');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Stay', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Stay', exact: true }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('textbox').first()).toHaveValue(DRAFT_REASON);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Leave without saving', exact: true }).click();
  await expect(dialog).toBeHidden();

  const after = await readRequest(page, ids.scrPending);
  expect(after.status, 'nothing was decided').toBe('pending_approval');
  expect(after.version).toBe(before.version);
});

// @spec UI-WORK-SYNC-001, UI-WORK-SOURCE-021, NOTIF-GOV-003, NOTIF-GOV-004, DATA-BUILD-012, SLA-GOV-047
test('the Program Director proposes a far holiday with a timed activation and the Administrator approves it to scheduled', { tag: '@irreversible' }, async () => {
  test.setTimeout(240_000);
  const adminPage = admin.page;
  const page = director.page;

  await adminPage.evaluate(() => {
    window.location.hash = '#/work';
  });
  await expect(adminPage.getByRole('main').getByRole('heading', { level: 1 })).toBeVisible();
  const adminUnreadBefore = await unreadCountOf(adminPage);

  // The Program Director's calendar proposal Sheet from SLA settings.
  await page.evaluate(() => {
    window.location.hash = '#/sla/settings';
  });
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { level: 1 })).toBeVisible({ timeout: LIVE_TIMEOUT });
  await shot(page, 'config-flow-2-settings-program_director-1440');
  // The calendar subject's Request change button (SLA-SCREEN-006: calendar first).
  await main.getByRole('button', { name: /^Request change/ }).first().click();
  const sheet = page.getByRole('dialog').last();
  await expect(sheet).toBeVisible();
  // The holiday list's Add holiday button and the new row's fields (SLA-SCREEN-009).
  await sheet.getByRole('button', { name: 'Add holiday' }).click();
  await sheet.getByLabel(/^Holiday date/).last().fill(firstHoliday);
  await sheet.getByLabel(/^Holiday name/).last().fill(FIRST_HOLIDAY_LABEL);
  await sheet.getByLabel(/^Rationale/).fill(PROPOSAL_REASON);
  await sheet.getByRole('radio', { name: 'At a time' }).check();
  await sheet.locator('input[type="datetime-local"]').fill(`${anchorDatePlus(5)}T09:00`);
  await shot(page, 'config-flow-2-proposal-sheet-program_director-1440');
  // The proposal's submit button (SLA-SCREEN-012, GOVERNANCE_ACTION_LABELS.submit).
  await sheet.getByRole('button', { name: 'Submit for approval' }).click();
  await expect(sheet).toBeHidden({ timeout: LIVE_TIMEOUT });

  // The new request, read back through the API.
  await expect
    .poll(async () => {
      const open = await listAll(page, '/api/sla-configuration-requests', { programCode: PROGRAM_CODE, subject: 'calendar', status: 'pending_approval' });
      return open.find((r) => r.requestReason === PROPOSAL_REASON)?.id ?? null;
    }, { timeout: LIVE_TIMEOUT })
    .not.toBeNull();
  const open = await listAll(page, '/api/sla-configuration-requests', { programCode: PROGRAM_CODE, subject: 'calendar', status: 'pending_approval' });
  const created = open.find((r) => r.requestReason === PROPOSAL_REASON);
  firstId = created.id;
  expect(created.proposedValue.holidays).toContainEqual({ holidayDate: firstHoliday, label: FIRST_HOLIDAY_LABEL });
  expect(created.activationLocal).toBe(`${anchorDatePlus(5)}T09:00`);
  expect(Date.parse(created.activationAtIso)).toBeGreaterThan(Date.parse(ANCHOR_ISO));

  // The Administrator sees it live: the Decide row and the Approval needed notice, without a reload.
  await expect(myWorkRow(adminPage, firstId)).toBeVisible({ timeout: LIVE_TIMEOUT });
  await expect.poll(() => unreadCountOf(adminPage), { timeout: LIVE_TIMEOUT }).toBeGreaterThan(adminUnreadBefore);
  await bell(adminPage).click();
  await expect(adminPage.getByRole('dialog').locator('li').filter({ hasText: firstId }).filter({ hasText: `Approval needed: ${CHANGE}` }).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
  await adminPage.keyboard.press('Escape');
  await shot(adminPage, 'config-flow-2-decide-row-administrator-1440');

  // Approve from the Decide row: a timed activation is scheduled.
  const directorUnreadBefore = await unreadCountOf(page);
  await openDecideItem(adminPage, firstId);
  await decide(adminPage, 'Approve', APPROVE_REASON);
  await expect.poll(async () => (await readRequest(adminPage, firstId)).status, { timeout: LIVE_TIMEOUT }).toBe('scheduled');
  await expect(adminPage.getByRole('main')).toContainText(/Scheduled/i, { timeout: LIVE_TIMEOUT });
  await shot(adminPage, 'config-flow-2-scheduled-administrator-1440');

  // The Decide item leaves (no action the server allows now) and the requester is told.
  await expect.poll(async () => (await myWorkItems(adminPage)).filter((i) => i.entity?.id === firstId && !i.waiting).length, { timeout: LIVE_TIMEOUT }).toBe(0);
  await expect.poll(() => unreadCountOf(page), { timeout: LIVE_TIMEOUT }).toBeGreaterThan(directorUnreadBefore);
  await bell(page).click();
  await expect(page.getByRole('dialog').locator('li').filter({ hasText: firstId }).filter({ hasText: `Approved and scheduled: ${CHANGE}` }).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
  await shot(page, 'config-flow-2-scheduled-notice-program_director-1440');
  await page.keyboard.press('Escape');
});

// @spec NOTIF-GOV-008, SLA-GOV-047
test('the Administrator cancels the scheduled activation with a reason and the calendar never changes', { tag: '@irreversible' }, async () => {
  test.setTimeout(180_000);
  expect(firstId, 'the scheduled request of the previous step').toBeTruthy();
  const adminPage = admin.page;
  const page = director.page;
  const directorUnreadBefore = await unreadCountOf(page);

  await adminPage.evaluate((hash) => {
    window.location.hash = hash;
  }, detailHash(firstId));
  await expect(adminPage).toHaveURL(detailUrl(firstId));
  await decide(adminPage, 'Cancel activation', CANCEL_REASON);
  await expect.poll(async () => (await readRequest(adminPage, firstId)).status, { timeout: LIVE_TIMEOUT }).toBe('canceled');
  await expect(adminPage.getByRole('main')).toContainText(CANCEL_REASON, { timeout: LIVE_TIMEOUT });
  await shot(adminPage, 'config-flow-3-canceled-administrator-1440');

  await expect.poll(() => unreadCountOf(page), { timeout: LIVE_TIMEOUT }).toBeGreaterThan(directorUnreadBefore);
  await bell(page).click();
  await expect(page.getByRole('dialog').locator('li').filter({ hasText: firstId }).filter({ hasText: `Activation canceled: ${CHANGE}` }).first()).toBeVisible({ timeout: LIVE_TIMEOUT });
  await page.keyboard.press('Escape');

  const calendar = await liveCalendar(adminPage);
  expect(calendar.holidays.map((h) => h.holidayDate), 'the canceled holiday never activated').not.toContain(firstHoliday);
});

// @spec NOTIF-LINK-005, NOTIF-GOV-005, NOTIF-GOV-010, UI-WORK-SYNC-001, DATA-BUILD-012, SLA-GOV-047, DATA-LIVE-043
test('an immediate approval activates the calendar, refreshes open bootstraps without Refreshing, and the requester\'s notice opens the activated request', { tag: '@irreversible' }, async () => {
  test.setTimeout(240_000);
  const adminPage = admin.page;
  const page = director.page;
  const leadPage = lead.page;

  // The second proposal, through the API as the Program Director: "On approval".
  const calendar = await liveCalendar(page);
  const user = await userOf(page);
  const proposedValue = {
    timezone: calendar.timezone,
    businessStartLocal: calendar.businessStartLocal,
    businessEndLocal: calendar.businessEndLocal,
    workingDays: calendar.workingDays,
    holidays: [...calendar.holidays, { holidayDate: secondHoliday, label: SECOND_HOLIDAY_LABEL }],
    holidaysCoveredThroughDate: calendar.holidaysCoveredThroughDate,
  };
  const res = await page.request.post(`${BASE_URL}/api/sla-configuration-requests`, {
    headers: apiHeaders(user, { 'Idempotency-Key': crypto.randomUUID() }),
    data: { programCode: PROGRAM_CODE, subject: 'calendar', baseRevision: calendar.revision, proposedValue, requestReason: SECOND_REASON, activationLocal: null },
  });
  expect(res.status(), await res.text()).toBe(201);
  secondId = (await res.json()).data.id;

  // The QA Lead keeps My Work open and watches for Refreshing and the bootstrap refetch.
  await leadPage.evaluate(() => {
    window.location.hash = '#/work';
  });
  await expect(leadPage.getByRole('main').getByRole('heading', { level: 1 })).toBeVisible();
  await watchRefreshing(leadPage);
  const bootstrapRefetch = leadPage.waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname === '/api/bootstrap', { timeout: 60000 });
  const directorUnreadBefore = await unreadCountOf(page);

  // The Administrator approves from the Decide row: the activation commits with the approval.
  await openDecideItem(adminPage, secondId);
  await decide(adminPage, 'Approve', APPROVE_REASON);
  await expect.poll(async () => (await readRequest(adminPage, secondId)).status, { timeout: LIVE_TIMEOUT }).toBe('activated');
  await shot(adminPage, 'config-flow-4-activated-administrator-1440');
  const live = await liveCalendar(adminPage);
  expect(live.holidays).toContainEqual({ holidayDate: secondHoliday, label: SECOND_HOLIDAY_LABEL });

  // The QA Lead's held bootstrap is refetched in the background, without Refreshing.
  const refetched = await bootstrapRefetch;
  expect(refetched.status()).toBe(200);
  const body = await refetched.json();
  const leadCalendar = body.data.programCalendars.find((c) => c.programCode === PROGRAM_CODE);
  expect(leadCalendar.holidays).toContainEqual({ holidayDate: secondHoliday, label: SECOND_HOLIDAY_LABEL });
  await leadPage.waitForTimeout(1000);
  expect(await leadPage.evaluate(() => window.__sawRefreshing), 'the QA Lead never saw Refreshing').toBe(false);
  await expect(leadPage.getByRole('main').getByRole('heading', { level: 1 })).toBeVisible();

  // The approving Administrator gets no notice about it (NOTIF-GOV-010).
  const adminNotices = await noticesAbout(adminPage, secondId);
  expect(adminNotices.filter((n) => n.type === 'sla_configuration_request_activated'), 'no activated notice for the approver').toEqual([]);

  // The requester's "Now active" notice opens the activated request with its proposed holiday.
  await expect.poll(() => unreadCountOf(page), { timeout: LIVE_TIMEOUT }).toBeGreaterThan(directorUnreadBefore);
  await openNotice(page, secondId, { also: `Now active: ${CHANGE}` });
  await expect(page).toHaveURL(detailUrl(secondId), { timeout: LIVE_TIMEOUT });
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(main.getByText(/Arrives in slice \d+/)).toHaveCount(0);
  const changed = main.getByRole('region', { name: 'Changed fields' });
  await expect(changed).toBeVisible({ timeout: LIVE_TIMEOUT });
  const holidayRow = changed.locator('tbody tr').filter({ hasText: SECOND_HOLIDAY_LABEL });
  await expect(holidayRow, 'the holidays row with the proposed holiday').toHaveCount(1);
  await expect(holidayRow.locator('td').nth(2)).toContainText(SECOND_HOLIDAY_LABEL);
  await expect(holidayRow.locator('td').nth(1)).not.toContainText(SECOND_HOLIDAY_LABEL);
  await shot(page, 'config-flow-4-activated-landing-program_director-1440');

  // The Program Director's Awaiting decision item left My Work with the decision.
  expect((await myWorkItems(page)).filter((i) => i.entity?.id === secondId)).toEqual([]);
});
