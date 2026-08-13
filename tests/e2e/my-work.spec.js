// Browser scenarios for My Work against the seeded store on port 5174
// (sub-slice 3d, area D1): every role's My Work over the seeded store, its
// groups matching the server's items at the frozen clock, rows with a single
// link, the collapsed waiting group and zero console errors; and two role
// sessions side by side, where the QAS submits a seeded draft through the API,
// the QA Lead's list gains the row with a highlight and an announcement, and
// the QAS row moves to Waiting on others.
//
// Staged under tests/_pending/e2e/; the 3d pre-flight moves it to tests/e2e/,
// so the imports below are relative to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// server and Vite on 5174 with the server clock frozen at the seed anchor
// 2026-10-08T16:00:00.000Z (decision G26). The browser clock is real; the
// client judges SLA state at browser time plus liveStatus.serverOffsetMs,
// which the first heartbeat sets, so group checks poll until the groups
// settle. Expected groups are computed from the server's own items (POST
// /api/work-items/queries/myWork through the page's session): `liveState` as
// the server stamped it at the anchor, and Due today by the deadline's local
// date in the item's calendar timezone.
//
// The draft to submit is chosen by query, never by a fixed ID: the QAS's
// continue_draft items whose record allows `submit`, never the High draft that
// the notification scenario submits (EV-1150), sending breach documentation
// when the record's read asks for it. When earlier files of a full run have
// submitted every such seeded draft, the QAS creates and submits a fresh one
// through the API (createSubmittedEvaluation), so the run order never matters. The
// submission changes the shared store, so the scenarios run in order in one
// worker and the store is reseeded by the next Playwright webServer start.
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (My Work: Groups
// and ordering, Row and keyboard behaviour, Live updates) and the plan notes
// of area D1 (Playwright scope). Test data only.
import { expect, test } from '@playwright/test';

import { createSubmittedEvaluation } from './helpers/review-fixtures.js';
import { ROLE_KEYS, signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const ANCHOR_ISO = '2026-10-08T16:00:00.000Z';
const LIVE_TIMEOUT = 60000;
const NOTIFICATION_SCENARIO_DRAFT = 'EV-1150';
const GROUP_LABELS = ['Overdue', 'Due soon', 'Due today', 'Upcoming', 'No deadline', 'Waiting on others'];

test.describe.configure({ mode: 'serial' });

function apiHeaders(user, extra = {}) {
  return { Origin: BASE_URL, 'Content-Type': 'application/json', 'X-Groundline-Expected-User': user.id, ...extra };
}

/** The signed-in user's My Work items, read through the page's session. */
async function myWorkItems(page, user) {
  const res = await page.request.post(`${BASE_URL}/api/work-items/queries/myWork`, { headers: apiHeaders(user), data: {} });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data.items;
}

function localDate(iso, timeZone) {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
}

/** [label, count] of the non-empty groups, in display order, for the server's items at the anchor. */
function expectedGroups(items) {
  const counts = Object.fromEntries(GROUP_LABELS.map((label) => [label, 0]));
  for (const item of items) {
    const sla = item.sla;
    if (item.waiting) counts['Waiting on others'] += 1;
    else if (!sla) counts['No deadline'] += 1;
    else if (sla.liveState === 'overdue' || sla.liveState === 'overdue_follow_up') counts.Overdue += 1;
    else if (sla.liveState === 'due_soon') counts['Due soon'] += 1;
    else if (localDate(sla.deadlineIso, sla.calendarSnapshot.timezone) === localDate(ANCHOR_ISO, sla.calendarSnapshot.timezone)) counts['Due today'] += 1;
    else counts.Upcoming += 1;
  }
  return GROUP_LABELS.filter((label) => counts[label] > 0).map((label) => [label.toLowerCase(), counts[label]]);
}

/** [label, count] of the h2 group headers on the page. */
async function shownGroups(page) {
  const texts = await page.locator('#main-content h2').allTextContents();
  return texts.map((text) => {
    const clean = text.replace(/\s+/g, ' ').trim();
    const match = /^(.*?)\s*\(?(\d+)\)?$/.exec(clean);
    return match ? [match[1].toLowerCase(), Number(match[2])] : [clean.toLowerCase(), null];
  });
}

/** Rows (innermost li with a link in main) and how many links each holds. */
async function rowLinkCounts(page) {
  return page.evaluate(() => {
    const main = document.getElementById('main-content');
    const items = [...main.querySelectorAll('li')].filter((li) => li.querySelector('a[href]'));
    const rows = items.filter((li) => !items.some((other) => other !== li && li.contains(other)));
    return rows.map((li) => li.querySelectorAll('a[href]').length);
  });
}

/** The h2 text above the row whose link names `id`, or null when no such row is rendered. */
async function groupOf(page, id) {
  return page.evaluate((entityId) => {
    const main = document.getElementById('main-content');
    const items = [...main.querySelectorAll('li')].filter((li) => [...li.querySelectorAll('a[href]')].some((a) => (a.textContent ?? '').includes(entityId)));
    const row = items.find((li) => !items.some((other) => other !== li && li.contains(other)));
    if (!row) return null;
    let label = null;
    for (const h of main.querySelectorAll('h2')) {
      if (h.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING) label = (h.textContent ?? '').replace(/\s+/g, ' ').trim();
    }
    return label;
  }, id);
}

/** Open the Waiting on others group when it is shown collapsed. */
async function expandWaiting(page) {
  const toggle = page.locator('#main-content h2').filter({ hasText: /^\s*Waiting on others/i }).getByRole('button');
  if ((await toggle.count()) === 1 && (await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
}

/** Record every highlighted row and polite announcement on the page from now on. */
async function recordLiveSignals(page) {
  await page.evaluate(() => {
    const seen = { highlighted: [], announced: [] };
    window.__myWorkSeen = seen;
    const scan = () => {
      for (const li of document.querySelectorAll('#main-content li[data-highlighted]')) seen.highlighted.push(li.textContent ?? '');
      for (const region of document.querySelectorAll('[aria-live="polite"], [role="status"]')) {
        if (region.textContent) seen.announced.push(region.textContent);
      }
    };
    new MutationObserver(scan).observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  });
}

async function liveSignals(page) {
  return page.evaluate(() => window.__myWorkSeen);
}

/** Submit one of the QAS's drafts through the API; returns its ID. */
async function submitADraft(qas) {
  const items = await myWorkItems(qas.page, qas.user);
  const ids = items.filter((item) => item.verb === 'continue_draft').map((item) => item.entity.id);
  const ordered = ids.filter((id) => id !== NOTIFICATION_SCENARIO_DRAFT);
  for (const id of ordered) {
    const read = await qas.page.request.get(`${BASE_URL}/api/evaluations/${id}`, { headers: apiHeaders(qas.user) });
    if (read.status() !== 200) continue;
    const record = (await read.json()).data;
    // allowedActions entries are { action, requires } (evaluation-workflow design, Read access).
    if (record.status !== 'draft' || !(record.allowedActions ?? []).some((entry) => entry.action === 'submit')) continue;
    // A never-submitted draft is submitted with the configuration revision the form scores against
    // (evaluation-workflow design, Actions: submit; MDATA's draftConfig query).
    const config = await qas.page.request.post(`${BASE_URL}/api/programs/queries/draftConfig`, { headers: apiHeaders(qas.user), data: { programCode: record.programCode } });
    if (config.status() !== 200) continue;
    const body = { baseVersion: record.version, configRevision: (await config.json()).data.configRevision };
    const requirement = record.breachRequirement;
    if (requirement) {
      const category = requirement.categories.find((c) => c.kind !== 'other') ?? requirement.categories[0];
      body.breach = { breachCategoryId: category.id, explanation: 'Queue volume exceeded capacity for the day.' };
      if (category.kind === 'other') body.breach.otherReason = 'Test reason for the delay.';
    }
    const res = await qas.page.request.post(`${BASE_URL}/api/evaluations/${id}/actions/submit`, {
      headers: apiHeaders(qas.user, { 'Idempotency-Key': crypto.randomUUID() }),
      data: body,
    });
    if (res.status() < 300) return id;
  }
  return (await createSubmittedEvaluation(qas.page.request)).id;
}

// @spec UI-WORK-ROW-001, UI-WORK-ROW-005, UI-WORK-ROW-011, UI-WORK-GROUP-001, UI-WORK-GROUP-012, UI-WORK-GROUP-013, UI-WORK-GROUP-014, UI-WORK-GROUP-019, UI-WORK-GROUP-020, UI-WORK-LIVE-001
test('My Work for every role groups the seeded items as the server reports them, with zero console errors', async ({ browser }, testInfo) => {
  test.setTimeout(360_000); // six role sessions in turn
  for (const role of ROLE_KEYS) {
    const session = await signInAs(browser, role);
    const { page, user, watch } = session;
    try {
      // The check is of My Work's own load: the signed-out session check before sign-in answers 401,
      // which the browser logs, so the route is loaded again signed in with the watch cleared.
      watch.reset();
      await page.reload();
      await expect(page.locator('#main-content h1')).toHaveText('My Work', { timeout: LIVE_TIMEOUT });
      const items = await myWorkItems(page, user);
      const expected = expectedGroups(items);

      await expect.poll(() => shownGroups(page), { timeout: LIVE_TIMEOUT, message: `${role} groups` }).toEqual(expected);

      const counts = await rowLinkCounts(page);
      for (const n of counts) expect(n, `${role}: each row is a single link`).toBe(1);

      const nonWaiting = items.filter((item) => !item.waiting).length;
      const mainText = (await page.locator('#main-content').textContent()) ?? '';
      if (nonWaiting === 0) expect(mainText, `${role} all clear`).toContain('Nothing assigned to you.');
      else expect(mainText, `${role} has work`).not.toContain('Nothing assigned to you');

      if (expected.some(([label]) => label === 'waiting on others')) {
        const toggle = page.locator('#main-content h2').filter({ hasText: /^\s*Waiting on others/i }).getByRole('button');
        await expect(toggle, `${role} waiting group starts collapsed`).toHaveAttribute('aria-expanded', 'false');
      }

      await page.screenshot({ path: testInfo.outputPath(`my-work-${role}.png`), fullPage: true });
      expect(watch.consoleErrors, `${role} console errors`).toEqual([]);
    } finally {
      await session.context.close();
    }
  }
});

// @spec UI-WORK-SYNC-001, UI-WORK-SYNC-006, UI-WORK-SYNC-007, UI-DS-A11Y-021, UI-WORK-GROUP-002
test('a QAS submission adds a highlighted, announced row to the QA Lead list and moves the QAS row to Waiting on others', async ({ browser }) => {
  const lead = await signInAs(browser, 'qa_lead');
  const qas = await signInAs(browser, 'qas');
  try {
    await expect(lead.page.locator('#main-content h1')).toHaveText('My Work', { timeout: LIVE_TIMEOUT });
    await expect(qas.page.locator('#main-content h1')).toHaveText('My Work', { timeout: LIVE_TIMEOUT });
    // Errors are counted from here: the signed-out session check before sign-in answers 401, which the browser logs.
    lead.watch.reset();
    qas.watch.reset();
    await recordLiveSignals(lead.page);

    const id = await submitADraft(qas);

    // Polled on the announcement, not on a row naming the ID: an overdue draft is already on the QA Lead's
    // list as a Follow up item, and the Review item that replaces it is the new row.
    await expect
      .poll(async () => (await liveSignals(lead.page)).announced.some((text) => text.includes(`New work item: Review ${id}`)), {
        timeout: LIVE_TIMEOUT,
        message: `${id} joins the QA Lead list`,
      })
      .toBe(true);
    expect(await groupOf(lead.page, id)).not.toBeNull();
    expect(await groupOf(lead.page, id)).not.toMatch(/^Waiting on others/i);
    const signals = await liveSignals(lead.page);
    expect(signals.highlighted.some((text) => text.includes(id)), `${id} was highlighted`).toBe(true);
    expect(signals.announced.some((text) => text.includes(`New work item: Review ${id}`)), `${id} was announced`).toBe(true);

    await expect
      .poll(
        async () => {
          await expandWaiting(qas.page);
          return groupOf(qas.page, id);
        },
        { timeout: LIVE_TIMEOUT, message: `${id} moves to the QAS Waiting on others group` },
      )
      .toMatch(/^Waiting on others/i);

    expect(lead.watch.consoleErrors, 'QA Lead console errors').toEqual([]);
    expect(qas.watch.consoleErrors, 'QAS console errors').toEqual([]);
  } finally {
    await lead.context.close();
    await qas.context.close();
  }
});
