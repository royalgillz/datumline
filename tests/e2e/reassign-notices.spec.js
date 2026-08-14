// Browser scenario for the reassignment notices against the seeded store on
// port 5174 (build slice 7, sub-slice 7c, area C4), with two sessions:
//
//   1. The Administrator reassigns a seeded overdue qa_lead_review from the
//      QA Lead pool to the named QA Lead (reassign-fixtures.js
//      `reassignedTo`). The QA Lead receives exactly one new item on that
//      evaluation: `sla_owner_reassigned`, action, its `params.liveState`
//      overdue, linked to the evaluation at focus `sla`; no second
//      `sla_overdue` reaches them (the threshold was already crossed). The
//      bell shows one "reassigned to you" row for the evaluation saying the
//      stage is already overdue.
//   2. Opening that bell row lands on the evaluation page at `focus=sla`
//      with the SLA attempts heading focused.
//   3. The Administrator reassigns the stage back to the QA Lead pool (the
//      seeded owner again), so the QA Lead's newest items on the evaluation
//      form a run of one `groupKey`. The notification center shows that run
//      as one row: the newest item of the run, with "Show {n} earlier"
//      listing the earlier items of the run in order (G170).
//
// The record: G175 lets only this scenario consume a seeded overdue
// qa_lead_review, since a fresh record cannot be overdue at the frozen
// anchor. It is picked at run time from the live state by one rule: open
// attempt `qa_lead_review`, live state overdue or overdue_follow_up, owned
// by the QA Lead pool, in a program of the QA Lead, Administrator allowed
// `reassignSlaOwner`; High and Critical first (the slice-4 overdue close in
// qa-lead-review-flow.spec.js prefers severities below High), then by ID.
// The chosen ID is attached as the `c4-record` annotation, and the 7c
// pre-flight records it in the 7c coherence note.
//
// Staged under tests/_pending/slice7/e2e/; the 7c pre-flight moves it to
// tests/e2e/ by removing the `_pending/slice7/` segment (G173), so the
// imports below are relative to that final place.
//
// Expected behavior comes from the SLA design (Reassignment: the
// `sla_owner_reassigned` request; no replay of a crossed threshold), the
// notifications design (Type Catalog `sla_owner_reassigned` params
// `liveState`; Recipient matrix: new owner action, previous owner info, kept
// once per user under the first rule; the groupKey collapse; Deep Links),
// the shell-and-navigation design (Notification Bell and Center), and
// decisions G161, G170 and G175 in docs/research/slice7/decisions-7.md.
// Missing-owner notices are not shown in the browser before slice 10 (G161).
//
// DOM contract (shared with notifications.spec.js and the unit tests): the
// bell is the banner button named "Notifications, {n} unread" and opens a
// dialog of `li` rows, each with an `a[href]`; every notification row has
// one `time[datetime]`; a collapsed center row is the `li` holding the
// button "Show {n} earlier" (aria-expanded), whose earlier items render
// below it once expanded; the SLA attempts section is `#sla`.
//
// Test data only: the seeded store is synthetic and every reason is invented.
import path from 'node:path';

import { expect, test } from '@playwright/test';

import { renderNotification } from '../../src/domain/notificationText.js';
import { localDateOf } from '../../src/domain/dates.js';
import { displayTimeZone, formatDateTime } from '../../src/ui/format.js';
import * as labels from '../../src/ui/labels.js';
import { REPO_ROOT } from './helpers/dev-a11y-style.js';
import { reassignedTo } from './helpers/reassign-fixtures.js';
import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const LIVE_TIMEOUT = 30000;
const SHOTS_DIR = path.join(REPO_ROOT, 'docs', 'research', 'slice7', 'screens', '7', 'after');
const THRESHOLD_TYPES = ['sla_due_soon', 'sla_overdue', 'sla_overdue_follow_up'];
const TO_NAMED = 'Notice scenario: the pool is short today, so the named QA Lead takes this overdue review.';
const TO_POOL = 'Notice scenario: the named QA Lead hands the overdue review back to the pool.';

test.describe.configure({ mode: 'serial' });

async function getData(session, pathname) {
  const res = await session.page.request.get(`${BASE_URL}${pathname}`, { headers: { 'X-Groundline-Expected-User': session.user.id } });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data;
}

/** The first page of the caller's notifications, newest first, as the center requests it. */
const notificationsOf = (session) => getData(session, '/api/notifications');

const titleOf = (item) => renderNotification(item, { labels, formatDateTime }).title;
const isOverdue = (liveState) => /^overdue/.test(liveState ?? '');
const allows = (record, action) => (record.allowedActions ?? []).some((entry) => (entry?.action ?? entry) === action);

/** The seeded overdue qa_lead_review this scenario consumes (G175), by the rule in the header. */
async function pickRecord(admin, qaLead) {
  const rows = await getData(admin, '/api/evaluations?status=submitted&limit=200');
  const candidates = rows
    .filter((row) => row.activeAttempt?.stageType === 'qa_lead_review' && isOverdue(row.activeAttempt?.liveState))
    .filter((row) => (qaLead.user.programCodes ?? []).includes(row.programCode))
    .sort((a, b) => {
      const high = (r) => Number(!['high', 'critical'].includes(r.effectiveSeverity));
      return high(a) - high(b) || String(a.id).localeCompare(String(b.id));
    });
  for (const row of candidates) {
    const record = await getData(admin, `/api/evaluations/${row.id}`);
    if (record.activeAttempt?.currentOwner?.ownerKind === 'role_pool' && allows(record, 'reassignSlaOwner')) return record;
  }
  return null;
}

function bell(page) {
  return page.getByRole('banner').getByRole('button', { name: /^Notifications/ });
}

/** Items on `id` that were not on the first page in `seen`. */
function freshOn(items, id, seen) {
  return items.filter((item) => item.groupKey === `evaluation:${id}` && !seen.has(item.id));
}

/** Poll the QA Lead's notifications until `count` fresh items on `id` exist; resolves to the page. */
async function waitForFresh(session, id, seen, count) {
  let page = [];
  await expect
    .poll(
      async () => {
        page = await notificationsOf(session);
        return freshOn(page, id, seen).length;
      },
      { timeout: LIVE_TIMEOUT, message: `${count} new notification(s) on ${id}` },
    )
    .toBeGreaterThanOrEqual(count);
  return page;
}

// @spec SLA-REASSIGN-021, SLA-REASSIGN-022, NOTIF-LINK-003, NOTIF-BELL-009, UI-NAV-CENTER-003
test('a reassigned overdue review notifies the new owner once, says it is already overdue, lands at focus=sla, and the center collapses the run', async ({ browser }) => {
  // Up to eight repeats of the reassignment pair when a parallel scenario splits the run (step 3).
  test.setTimeout(360_000);
  const lead = await signInAs(browser, 'qa_lead');
  const admin = await signInAs(browser, 'administrator');
  let record = null;
  let restored = false;
  try {
    record = await pickRecord(admin, lead);
    expect(record, 'the seeded store holds an overdue qa_lead_review owned by the QA Lead pool; reseed the e2e store').not.toBeNull();
    const id = record.id;
    test.info().annotations.push({ type: 'c4-record', description: id });
    expect(isOverdue(record.activeAttempt.liveState), `${id} is overdue at the frozen anchor`).toBe(true);

    const seen = new Set((await notificationsOf(lead)).map((item) => item.id));
    lead.watch.reset();

    // 1. Pool to the named QA Lead: one `sla_owner_reassigned` action item, already overdue, no threshold replay.
    await reassignedTo(admin.page.request, id, { ownerKind: 'user', ownerUserId: lead.user.id }, { reason: TO_NAMED });
    let page = await waitForFresh(lead, id, seen, 1);
    const [notice, ...others] = freshOn(page, id, seen);
    expect(others, 'one notification reaches the new owner for the reassignment').toEqual([]);
    expect(notice.type).toBe('sla_owner_reassigned');
    expect(notice.priority).toBe('action');
    expect(isOverdue(notice.params?.liveState), 'the item carries the overdue live state at the reassignment').toBe(true);
    expect(notice.link).toMatchObject({ entityType: 'evaluation', entityId: id, focus: 'sla' });
    expect(titleOf(notice)).toMatch(/^Reassigned to you: .*, already overdue$/);

    // The bell: one "reassigned to you" row for the evaluation, saying it is already overdue.
    await bell(lead.page).click();
    const popover = lead.page.getByRole('dialog');
    const rows = popover.locator('li').filter({ hasText: id }).filter({ hasText: 'Reassigned to you' });
    await expect(rows).toHaveCount(1, { timeout: LIVE_TIMEOUT });
    await expect(rows.first()).toContainText(titleOf(notice));
    await expect(rows.first()).toContainText('already overdue');
    await lead.page.screenshot({ path: path.join(SHOTS_DIR, 'reassign-notice-bell-qa_lead-1280.png') });

    // 2. Opening it lands on the evaluation page at the SLA attempts section.
    await rows.first().locator('a[href]').first().click();
    await expect(lead.page).toHaveURL(new RegExp(`#/evaluations/${id}\\?focus=sla$`), { timeout: LIVE_TIMEOUT });
    await expect(lead.page.getByRole('main').getByRole('heading', { level: 1 })).toContainText(id, { timeout: LIVE_TIMEOUT });
    await expect(lead.page.locator('#sla')).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(lead.page.locator('#sla h2').first()).toBeFocused({ timeout: LIVE_TIMEOUT });

    // Still no threshold item replayed for the new owner after the page settled (SLA-REASSIGN-022).
    page = await notificationsOf(lead);
    expect(freshOn(page, id, seen).filter((item) => THRESHOLD_TYPES.includes(item.type))).toEqual([]);

    // 3. Back to the pool (the seeded owner): a second item on the evaluation, newest of the run.
    const seenAfterFirst = new Set(page.map((item) => item.id));
    await reassignedTo(admin.page.request, id, { ownerKind: 'role_pool', ownerUserId: null }, { reason: TO_POOL });
    restored = true;
    page = await waitForFresh(lead, id, seenAfterFirst, 1);
    let newest = freshOn(page, id, seenAfterFirst)[0];
    // The center groups by day (each item's display zone) before it collapses a run, so a run never crosses a day.
    const bootstrap = await getData(lead, '/api/bootstrap');
    const dayOf = (item) => localDateOf(item.createdAtIso, displayTimeZone({ notification: item }, bootstrap) ?? 'UTC');
    const runFrom = (items, newestId) => {
      const start = items.findIndex((item) => item.id === newestId);
      const found = [items[start]];
      for (let i = start + 1; i < items.length && items[i].groupKey === items[start].groupKey && dayOf(items[i]) === dayOf(items[start]); i += 1) found.push(items[i]);
      return found;
    };
    let run = runFrom(page, newest.id);
    let firstOfRun = notice.id;
    // With the clock frozen every notice carries the same time and the list orders them by ID, so a QA Lead
    // notice that a scenario running in parallel raises between the two reassignments (reassign-dialog.spec.js
    // reassigns other reviews to this QA Lead) sorts between them and rightly splits the run. Only another
    // evaluation's notices may stand there; the pair is then repeated through the API back to back, a few
    // seconds apart, until one pair has no such notice between its items.
    for (let attempt = 1; !run.some((item) => item.id === firstOfRun); attempt += 1) {
      const between = page.slice(page.indexOf(run.at(-1)) + 1, page.findIndex((item) => item.id === firstOfRun));
      expect(between.length > 0 && between.every((item) => item.groupKey !== newest.groupKey), "only another evaluation's notices split the run").toBe(true);
      if (attempt > 8) break;
      await lead.page.waitForTimeout(10_000);
      const seenBeforeRepeat = new Set(page.map((item) => item.id));
      restored = false;
      await reassignedTo(admin.page.request, id, { ownerKind: 'user', ownerUserId: lead.user.id }, { reason: TO_NAMED });
      await reassignedTo(admin.page.request, id, { ownerKind: 'role_pool', ownerUserId: null }, { reason: TO_POOL });
      restored = true;
      page = await waitForFresh(lead, id, seenBeforeRepeat, 2);
      const pair = freshOn(page, id, seenBeforeRepeat);
      newest = pair[0];
      firstOfRun = pair.at(-1).id;
      run = runFrom(page, newest.id);
    }
    expect(run.map((item) => item.id), 'the run reaches back to the first reassignment item').toContain(firstOfRun);
    const earlier = run.length - 1;

    await lead.page.evaluate(() => {
      window.location.hash = '#/notifications';
    });
    const main = lead.page.locator('#main-content');
    await expect(lead.page.getByRole('heading', { level: 1 })).toHaveText('Notifications', { timeout: LIVE_TIMEOUT });
    // A `has` locator is resolved inside each li, so it is rooted at the page, not at #main-content; it matches the
    // toggle by either name, so the entry stays found once the toggle reads "Hide".
    const toggle = lead.page.getByRole('button', { name: new RegExp(`^(Show|Hide) ${earlier} earlier$`) });
    const entry = main.locator('li').filter({ hasText: id }).filter({ has: toggle }).first();
    await expect(entry).toBeVisible({ timeout: LIVE_TIMEOUT });
    const entryToggle = entry.getByRole('button', { name: `Show ${earlier} earlier`, exact: true });
    await expect(entryToggle).toHaveAttribute('aria-expanded', 'false');

    // Collapsed: one item shown, the newest of the run.
    await expect(entry.locator('time[datetime]')).toHaveCount(1);
    await expect(entry).toContainText(titleOf(run[0]));
    await lead.page.screenshot({ path: path.join(SHOTS_DIR, 'reassign-notice-center-qa_lead-1280.png'), fullPage: true });

    // Expanded: the earlier items of the run, newest first, below the newest.
    await entryToggle.click();
    await expect(entry.getByRole('button', { name: `Hide ${earlier} earlier`, exact: true })).toHaveAttribute('aria-expanded', 'true');
    await expect(entry.locator('time[datetime]')).toHaveCount(run.length);
    const listed = entry.locator('ul li');
    await expect(listed).toHaveCount(earlier);
    for (let i = 1; i < run.length; i += 1) await expect(listed.nth(i - 1)).toContainText(titleOf(run[i]));

    expect(lead.watch.consoleErrors, 'QA Lead console errors').toEqual([]);
  } finally {
    // Leave the seeded record with its seeded owner when a step failed before the restore.
    if (record && !restored) {
      try {
        await reassignedTo(admin.page.request, record.id, { ownerKind: 'role_pool', ownerUserId: null }, { reason: TO_POOL });
      } catch {
        // The failure above is the one to report.
      }
    }
    await lead.context.close();
    await admin.context.close();
  }
});
