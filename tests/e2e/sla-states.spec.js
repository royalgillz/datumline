// Browser proofs of the SLA alert states and the current owner against the
// seeded store on port 5174 (build slice 7, sub-slice 7c, area C5; decisions
// G163, G172 and G175 in docs/research/slice7/decisions-7.md). Slice 7 adds no
// UI here: the chips, meters, My Work groups and board edges shipped in slice
// 3, and these scenarios prove them over the seeded Due Soon, overdue and
// follow-up records and over a live reassignment.
//
//   1. As the QA Lead and as the Operational Lead: My Work's Overdue and Due
//      soon groups and every open column of the pipeline board list the
//      urgent records earliest deadline first (SLA-LIVE-007), and each row's
//      chip, each card's chip and edge, and the page header's chip read the
//      live state `attemptLiveState` gives for the open attempt
//      (SLA-LIVE-008).
//   2. Two sessions: the QAS submits a fresh record (QA Lead pool); the
//      Administrator reassigns its qa_lead_review stage to the named QA Lead
//      and then back to the pool through the API (reassign-fixtures.js). The
//      QA Lead's My Work row, board card owner line and page header follow
//      each new owner, the timeline shows an "SLA stage reassigned" entry per
//      reassignment, and the QA Lead holds the `sla_owner_reassigned` action
//      notification (SLA-OWNER-028; its NOT_CURRENT_OWNER half passes in the
//      API tests).
//   3. The Program Director opens an "Escalated: follow up with QA Leads" My
//      Work item and lands on the evaluation page at `focus=sla` with no More
//      actions and no action panel (UI-WORK-SOURCE-022). The seed holds two
//      such items at the frozen anchor (qa_lead_verification attempts in
//      overdue_follow_up), so the Playwright step proves it (G172); the item
//      is chosen from the server's own My Work list, never by a fixed ID.
//
// Staged under tests/_pending/slice7/e2e/; the 7c pre-flight moves it to
// tests/e2e/ by removing the `_pending/slice7/` segment (G173), so the
// imports below are relative to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// Groundline server (clock frozen at the seed anchor 2026-10-08T16:00:00.000Z)
// and Vite on 5174. The browser judges SLA state at browser time plus
// liveStatus.serverOffsetMs, which keeps the client within a heartbeat of the
// anchor, so the expected live states are `attemptLiveState(attempt, anchor)`.
// Expected lists are read from the server with the signed-in page's own
// session (the My Work query and each column's list request), so they hold
// after earlier files of a full run changed the store. Scenario 2 consumes
// only its own fresh record (G175); scenarios 1 and 3 only read.
//
// Expected behavior comes from docs/intent/sla/sla-design.md (Live state,
// Ownership: who must act now), docs/intent/workspace-ui/work-queues/
// work-queues-design.md (My Work: Groups and ordering, Sources per role;
// Evaluation Pipeline Board: Card, column order), the evaluation-page design
// (Header: stage owner and SlaChip; Timeline) and the design-system design
// (SlaChip readings).
//
// DOM contract (shared with tests/e2e/my-work.spec.js and
// pipeline-board.spec.js): My Work rows are `li[data-work-row="<item key>"]`
// inside a section whose h2 names the group ("Overdue (n)"); board cards are
// [data-slot="board-card"][data-evaluation-id] inside
// [data-slot="board-column"][data-status], each with [data-slot="card-edge"]
// carrying data-tone and an "Owner: ..." line; the page header is
// [data-slot="page-header"] with "Stage owner: ..." and its chip; every chip
// is [data-slot="sla-chip"], whose first child holds the visible reading in
// its first span that is not sr-only; the timeline section is `#timeline`;
// the SLA attempts section is `#sla`; the page mode is `data-page-mode`.
//
// Test data only: the seeded store is synthetic and every reason is invented.
import path from 'node:path';

import { expect, test } from '@playwright/test';

import { attemptLiveState } from '../../src/domain/sla.js';
import { REPO_ROOT } from './helpers/dev-a11y-style.js';
import { reassignedTo } from './helpers/reassign-fixtures.js';
import { createSubmittedEvaluation } from './helpers/review-fixtures.js';
import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const ANCHOR_ISO = '2026-10-08T16:00:00.000Z';
const LIVE_TIMEOUT = 60000;
const SHOTS_DIR = path.join(REPO_ROOT, 'docs', 'research', 'slice7', 'screens', '7', 'after');
const OPEN_COLUMNS = Object.freeze(['submitted', 'returned', 'assigned_ops', 'coaching_delivered']);
const ESCALATING_STAGES = new Set(['qa_lead_review', 'qa_lead_verification']);
const OVERDUE_STATES = new Set(['overdue', 'overdue_follow_up']);
const URGENT_STATES = new Set(['overdue', 'overdue_follow_up', 'due_soon']);
const QA_LEAD_POOL = 'QA Lead pool';
const TO_NAMED = 'SLA states scenario: the pool is short today, so a named QA Lead takes this review.';
const TO_POOL = 'SLA states scenario: the named QA Lead is out, so the review goes back to the pool.';

test.describe.configure({ mode: 'serial' });

async function signedIn(browser, role, options) {
  const session = await signInAs(browser, role, options);
  // The signed-out session check before sign-in answers 401 by design and the browser logs it; the watch starts signed in.
  session.watch.reset();
  return session;
}

function apiHeaders(user) {
  return { Origin: BASE_URL, 'Content-Type': 'application/json', 'X-Groundline-Expected-User': user.id };
}

async function dataOf(res, what) {
  const text = await res.text();
  expect(res.status(), `${what}: ${text}`).toBe(200);
  return JSON.parse(text).data;
}

const myWorkItems = async (session) =>
  (await dataOf(await session.page.request.post(`${BASE_URL}/api/work-items/queries/myWork`, { headers: apiHeaders(session.user), data: {} }), `My Work of ${session.user.role}`)).items;

const readOf = async (session, id) => dataOf(await session.page.request.get(`${BASE_URL}/api/evaluations/${id}`, { headers: apiHeaders(session.user) }), `Reading ${id}`);

/** The column's rows as the board requests them (the board's own list query: status and limit 50). */
const columnRows = async (session, status) =>
  dataOf(await session.page.request.get(`${BASE_URL}/api/evaluations?status=${status}&limit=50`, { headers: apiHeaders(session.user) }), `${status} column`);

const notificationsOf = async (session) => dataOf(await session.page.request.get(`${BASE_URL}/api/notifications`, { headers: apiHeaders(session.user) }), 'Notifications');

function main(page) {
  return page.locator('#main-content');
}

async function go(page, hash) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
}

async function openMyWork(page) {
  await go(page, '#/work');
  await expect(main(page).locator('h1')).toHaveText('My Work', { timeout: LIVE_TIMEOUT });
}

async function openBoard(page) {
  await go(page, '#/pipeline');
  await expect(main(page).getByRole('heading', { level: 1 })).toHaveText('Pipeline', { timeout: LIVE_TIMEOUT });
  for (const status of OPEN_COLUMNS) {
    const column = main(page).locator(`[data-slot="board-column"][data-status="${status}"]`);
    await expect(column).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(column.locator('[data-slot="skeleton"]')).toHaveCount(0, { timeout: LIVE_TIMEOUT });
  }
}

async function openRecord(page, id, query = '') {
  await go(page, `#/evaluations/${id}${query}`);
  await expect(main(page).getByRole('heading', { level: 1 })).toContainText(id, { timeout: LIVE_TIMEOUT });
}

function stateAt(attempt) {
  return attempt ? attemptLiveState(attempt, ANCHOR_ISO) : null;
}

/** The chip's live-state reading for `state`, visible text plus any visually hidden follow-up clause (design-system SlaChip readings). */
function readingPattern(state, stageType) {
  if (state === 'on_track') return /^On track: \S.* left$/;
  if (state === 'due_soon') return /^Due soon: \S.* left$/;
  if (state === 'overdue') return /^Overdue: [^,]+ over$/;
  if (state === 'overdue_follow_up') return new RegExp(`^Overdue: [^,]+ over, ${ESCALATING_STAGES.has(stageType) ? 'escalated to Program Director' : 'follow-up sent'}$`);
  throw new Error(`No open-attempt reading for ${state}`);
}

function toneOf(state) {
  if (OVERDUE_STATES.has(state)) return 'danger';
  if (state === 'due_soon') return 'warning';
  return 'neutral';
}

/**
 * The live-state reading of the first chip inside `scope` (a locator): its visible text, then the follow-up clause
 * the meter and compact chips carry as visually hidden text (UI-DS-SLA-022, G176).
 */
async function chipReading(scope) {
  return scope
    .locator('[data-slot="sla-chip"]')
    .first()
    .evaluate((chip) => ([chip.firstElementChild?.querySelector(':scope > span:not(.sr-only)')?.textContent ?? '', chip.firstElementChild?.querySelector(':scope > span.sr-only')?.textContent ?? ''].filter((t, i) => i === 0 || t.startsWith(',')).join('')).replace(/\s+/g, ' ').trim());
}

/** Every non-waiting My Work row in DOM order: its item key, its group heading and its chip reading. */
async function shownRows(page) {
  return page.evaluate(() =>
    [...document.querySelectorAll('#main-content li[data-work-row]')].map((li) => {
      const heading = (li.closest('section')?.querySelector('h2')?.textContent ?? '').replace(/\s+/g, ' ').trim();
      const chip = li.querySelector('[data-slot="sla-chip"]');
      const reading = ([chip?.firstElementChild?.querySelector(':scope > span:not(.sr-only)')?.textContent ?? '', chip?.firstElementChild?.querySelector(':scope > span.sr-only')?.textContent ?? ''].filter((t, i) => i === 0 || t.startsWith(',')).join('')).replace(/\s+/g, ' ').trim();
      return { key: li.getAttribute('data-work-row'), group: heading.replace(/\s*\(\d+\)$/, '').toLowerCase(), reading };
    }),
  );
}

/** Every card of an open column in DOM order: its evaluation ID, edge tone and chip reading. */
async function shownCards(page, status) {
  return main(page)
    .locator(`[data-slot="board-column"][data-status="${status}"] [data-slot="board-card"]`)
    .evaluateAll((cards) =>
      cards.map((card) => {
        const chip = card.querySelector('[data-slot="sla-chip"]');
        return {
          id: card.getAttribute('data-evaluation-id'),
          tone: card.querySelector('[data-slot="card-edge"]')?.getAttribute('data-tone') ?? null,
          reading: ([chip?.firstElementChild?.querySelector(':scope > span:not(.sr-only)')?.textContent ?? '', chip?.firstElementChild?.querySelector(':scope > span.sr-only')?.textContent ?? ''].filter((t, i) => i === 0 || t.startsWith(',')).join('')).replace(/\s+/g, ' ').trim(),
        };
      }),
    );
}

function expectNonDecreasing(isos, what) {
  for (let i = 1; i < isos.length; i += 1) expect(Date.parse(isos[i]), `${what}: position ${i} is not earlier than ${i - 1}`).toBeGreaterThanOrEqual(Date.parse(isos[i - 1]));
}

/** Check one My Work group: the same items as the server's, earliest deadline first, each chip reading its live state. */
function expectGroup(role, rows, items, group, states) {
  const shown = rows.filter((row) => row.group === group);
  const expected = items.filter((item) => !item.waiting && item.sla && states.has(stateAt(item.sla)));
  expect(shown.map((row) => row.key).sort(), `${role} ${group} group`).toEqual(expected.map((item) => item.key).sort());
  const byKey = new Map(expected.map((item) => [item.key, item]));
  expectNonDecreasing(
    shown.map((row) => byKey.get(row.key).sla.deadlineIso),
    `${role} ${group} group order`,
  );
  for (const row of shown) {
    const sla = byKey.get(row.key).sla;
    expect(row.reading, `${role} ${row.key} chip`).toMatch(readingPattern(stateAt(sla), sla.stageType));
  }
  return shown.length;
}

// @spec SLA-LIVE-007, SLA-LIVE-008
for (const role of ['qa_lead', 'ops_lead']) {
  test(`${role}: My Work, the board and the page header list Due Soon and overdue records earliest deadline first, each reading attemptLiveState`, async ({ browser }) => {
    test.setTimeout(240_000);
    const session = await signedIn(browser, role);
    const { page, watch } = session;
    try {
      // My Work: the Overdue and Due soon groups.
      await openMyWork(page);
      const items = await myWorkItems(session);
      const urgent = items.filter((item) => !item.waiting && item.sla && URGENT_STATES.has(stateAt(item.sla)));
      expect(urgent.length, `${role}: the seeded store gives this role Due Soon or overdue work at the anchor`).toBeGreaterThan(0);
      await expect
        .poll(async () => (await shownRows(page)).filter((row) => row.group === 'overdue' || row.group === 'due soon').length, { timeout: LIVE_TIMEOUT })
        .toBe(urgent.length);
      const rows = await shownRows(page);
      const overdueCount = expectGroup(role, rows, items, 'overdue', OVERDUE_STATES);
      const dueSoonCount = expectGroup(role, rows, items, 'due soon', new Set(['due_soon']));
      expect(overdueCount + dueSoonCount).toBe(urgent.length);
      // Overdue comes before Due soon, so the urgent rows as a whole run earliest deadline first.
      const urgentOrder = rows.filter((row) => row.group === 'overdue' || row.group === 'due soon').map((row) => items.find((item) => item.key === row.key).sla.deadlineIso);
      expectNonDecreasing(urgentOrder, `${role} My Work urgent rows`);
      await page.screenshot({ path: path.join(SHOTS_DIR, `sla-states-my-work-${role}.png`), fullPage: true });

      // The board: in each open column the urgent cards lead, earliest deadline first; every card reads its live state.
      await openBoard(page);
      const firstOf = {};
      for (const status of OPEN_COLUMNS) {
        const loaded = await columnRows(session, status);
        const byId = new Map(loaded.map((row) => [row.id, row]));
        const cards = await shownCards(page, status);
        const expectedUrgent = loaded.filter((row) => URGENT_STATES.has(stateAt(row.activeAttempt))).map((row) => row.id);
        const lead = cards.slice(0, expectedUrgent.length);
        expect(lead.map((card) => card.id).sort(), `${role} ${status}: the urgent cards lead the column`).toEqual([...expectedUrgent].sort());
        expectNonDecreasing(
          lead.map((card) => byId.get(card.id).activeAttempt.deadlineIso),
          `${role} ${status} urgent card order`,
        );
        for (const card of cards) {
          const row = byId.get(card.id);
          expect(row, `${role} ${status}: card ${card.id} is a row of the column's list`).toBeTruthy();
          const state = stateAt(row.activeAttempt);
          expect(card.tone, `${role} ${card.id} edge`).toBe(toneOf(state));
          if (state) expect(card.reading, `${role} ${card.id} chip`).toMatch(readingPattern(state, row.activeAttempt.stageType));
          if (state && URGENT_STATES.has(state)) {
            const kind = state === 'due_soon' ? 'due_soon' : 'overdue';
            firstOf[kind] ??= row;
          }
        }
      }
      expect(Object.keys(firstOf).length, `${role}: the board shows an urgent card`).toBeGreaterThan(0);
      await page.screenshot({ path: path.join(SHOTS_DIR, `sla-states-board-${role}.png`), fullPage: true });

      // The page header: the open attempt's chip reads the same live state.
      for (const row of Object.values(firstOf)) {
        await openRecord(page, row.id);
        const header = main(page).locator('[data-slot="page-header"]');
        const state = stateAt(row.activeAttempt);
        await expect.poll(() => chipReading(header), { timeout: LIVE_TIMEOUT, message: `${role} ${row.id} header chip` }).toMatch(readingPattern(state, row.activeAttempt.stageType));
      }

      expect(watch.consoleErrors, `${role} console errors`).toEqual([]);
    } finally {
      await session.context.close();
    }
  });
}

// @spec SLA-OWNER-028, DATA-BUILD-010
test('a reassignment moves who must act now on the QA Lead\'s My Work, board card and page header, with a timeline entry and an action notification', async ({ browser }) => {
  test.setTimeout(300_000);
  const qas = await signedIn(browser, 'qas');
  const fresh = await createSubmittedEvaluation(qas.page.request);
  await qas.context.close();
  const id = fresh.id;

  const lead = await signedIn(browser, 'qa_lead');
  const admin = await signedIn(browser, 'administrator');
  const { page } = lead;
  const ownedByLead = { ownerKind: 'user', ownerUserId: lead.user.id };
  try {
    const before = await readOf(lead, id);
    expect(before.activeAttempt?.stageType, `${id} opens the QA Lead review`).toBe('qa_lead_review');
    expect(before.activeAttempt.currentOwner.ownerKind, `${id} starts in the QA Lead pool`).toBe('role_pool');
    const reviewItem = async () => (await myWorkItems(lead)).find((item) => item.entity.id === id && !item.waiting);
    const row = async () => main(page).locator(`li[data-work-row="${(await reviewItem()).key}"]`);
    const card = () => main(page).locator(`[data-slot="board-card"][data-evaluation-id="${id}"]`);
    const header = () => main(page).locator('[data-slot="page-header"]');

    // Before: the pool owns the stage on all three surfaces.
    await openMyWork(page);
    expect((await reviewItem())?.owner, 'the server item names the pool').toMatchObject({ kind: 'role_pool' });
    await expect(await row()).toContainText(QA_LEAD_POOL, { timeout: LIVE_TIMEOUT });
    await openBoard(page);
    await expect(card()).toContainText(`Owner: ${QA_LEAD_POOL}`, { timeout: LIVE_TIMEOUT });
    await openRecord(page, id);
    await expect(header()).toContainText(`Stage owner: ${QA_LEAD_POOL}`);

    // The Administrator reassigns the stage to the named QA Lead; the QA Lead's open My Work follows live.
    await openMyWork(page);
    const named = await reassignedTo(admin.page.request, id, ownedByLead, { reason: TO_NAMED });
    const name = named.activeAttempt.currentOwner.ownerNameSnapshot;
    expect(name, 'the new owner has a name').toBeTruthy();
    await expect.poll(async () => (await reviewItem())?.owner, { timeout: LIVE_TIMEOUT }).toMatchObject({ kind: 'user', userId: lead.user.id });
    await expect(await row()).toContainText(name, { timeout: LIVE_TIMEOUT });
    await expect(await row()).not.toContainText(QA_LEAD_POOL);
    await page.screenshot({ path: path.join(SHOTS_DIR, 'sla-states-owner-my-work-qa_lead.png'), fullPage: true });

    await openBoard(page);
    await expect(card()).toContainText(`Owner: ${name}`, { timeout: LIVE_TIMEOUT });
    await page.screenshot({ path: path.join(SHOTS_DIR, 'sla-states-owner-board-qa_lead.png'), fullPage: true });

    await openRecord(page, id, '?tab=timeline');
    await expect(header()).toContainText(`Stage owner: ${name}`);
    const timeline = page.locator('#timeline');
    const reassignedEntries = timeline.locator('li').filter({ hasText: 'SLA stage reassigned' });
    await expect(reassignedEntries).toHaveCount(1, { timeout: LIVE_TIMEOUT });
    await expect(reassignedEntries.first()).toContainText('(Administrator)');
    await expect(reassignedEntries.first()).toContainText(TO_NAMED);
    await page.screenshot({ path: path.join(SHOTS_DIR, 'sla-states-owner-page-qa_lead.png'), fullPage: true });

    // The notification goes to the new owner as an action.
    const notice = (await notificationsOf(lead)).find((n) => n.type === 'sla_owner_reassigned' && n.link?.entityId === id);
    expect(notice, `${id}: the QA Lead holds the reassignment notice`).toBeTruthy();
    expect(notice.priority).toBe('action');

    // Back to the pool while the QA Lead has the page open: the header follows without a reload.
    await reassignedTo(admin.page.request, id, { ownerKind: 'role_pool', ownerUserId: null }, { reason: TO_POOL });
    await expect(header()).toContainText(`Stage owner: ${QA_LEAD_POOL}`, { timeout: LIVE_TIMEOUT });
    await expect(reassignedEntries).toHaveCount(2, { timeout: LIVE_TIMEOUT });
    await expect(timeline).toContainText(TO_POOL);
    const after = await readOf(lead, id);
    expect(after.activeAttempt.attemptId, 'one attempt throughout').toBe(before.activeAttempt.attemptId);
    expect(after.activeAttempt.currentOwner.ownerKind).toBe('role_pool');

    await openMyWork(page);
    await expect(await row()).toContainText(QA_LEAD_POOL, { timeout: LIVE_TIMEOUT });
    await openBoard(page);
    await expect(card()).toContainText(`Owner: ${QA_LEAD_POOL}`, { timeout: LIVE_TIMEOUT });

    expect(lead.watch.consoleErrors, 'QA Lead console errors').toEqual([]);
    expect(admin.watch.consoleErrors, 'Administrator console errors').toEqual([]);
  } finally {
    await admin.context.close();
    await lead.context.close();
  }
});

// @spec UI-WORK-SOURCE-022
test('the Program Director opens an escalated follow-up item and lands on the page at focus=sla with no actions', async ({ browser }) => {
  test.setTimeout(180_000);
  const director = await signedIn(browser, 'program_director');
  const { page, watch } = director;
  try {
    await openMyWork(page);
    const escalated = (await myWorkItems(director)).filter((item) => item.verb === 'escalated_follow_up');
    expect(escalated.length, 'the seed holds an escalated QA Lead stage for the Program Director at the anchor (G172)').toBeGreaterThan(0);
    const item = escalated[0];
    const id = item.entity.id;
    expect(item.entity).toMatchObject({ type: 'evaluation', focus: 'sla' });
    expect(ESCALATING_STAGES.has(item.sla.stageType) && stateAt(item.sla) === 'overdue_follow_up', `${id} is an escalated QA Lead stage`).toBe(true);

    const row = main(page).locator(`li[data-work-row="${item.key}"]`);
    await expect(row).toContainText('Escalated: follow up with QA Leads', { timeout: LIVE_TIMEOUT });
    await expect.poll(() => chipReading(row), { timeout: LIVE_TIMEOUT }).toMatch(readingPattern('overdue_follow_up', item.sla.stageType));
    await row.getByRole('link').click();

    await expect(page).toHaveURL(new RegExp(`#/evaluations/${id}\\?focus=sla$`), { timeout: LIVE_TIMEOUT });
    await expect(main(page).getByRole('heading', { level: 1 })).toContainText(id, { timeout: LIVE_TIMEOUT });
    await expect(page.locator('#sla h2').first()).toBeFocused({ timeout: LIVE_TIMEOUT });

    // No actions: the Program Director's allowedActions are empty, so no More actions, no action panel, no action bar.
    const record = await readOf(director, id);
    expect(record.allowedActions ?? []).toEqual([]);
    await expect(main(page).locator('[data-page-mode]').first()).toHaveAttribute('data-page-mode', 'read');
    await expect(main(page).getByRole('button', { name: 'More actions' })).toHaveCount(0);
    await expect(main(page).locator('[id$="-panel-heading"]')).toHaveCount(0);
    await expect(page.locator('[data-slot="sticky-action-bar"]')).toHaveCount(0);
    await expect.poll(() => chipReading(main(page).locator('[data-slot="page-header"]')), { timeout: LIVE_TIMEOUT }).toMatch(/, escalated to Program Director$/);
    await page.screenshot({ path: path.join(SHOTS_DIR, 'sla-states-escalated-program_director.png'), fullPage: true });

    expect(watch.consoleErrors, 'Program Director console errors').toEqual([]);
  } finally {
    await director.context.close();
  }
});
