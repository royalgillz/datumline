// Browser scenarios for the My Work KPI rail and the figure drill-down page
// against the seeded store on port 5174 (sub-slice 3e, area E4): every
// role's rail shows its decision-G7 work counts with the values RPT serves,
// each card linking to the drill route, beside the work list at 1280 px and
// under it in one row at 800 px; and two role sessions side by
// side, where the QA Lead opens the Awaiting review card's drill, the QAS
// submits a seeded draft through the API, and the reloaded drill shows the
// changed-data notice. Zero console errors throughout.
//
// Staged under tests/_pending/e2e/; the 3e pre-flight moves it to tests/e2e/,
// so the imports below are relative to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// server and Vite on 5174 with the server clock frozen at the seed anchor
// 2026-10-08T16:00:00.000Z (decision G26), so a figure's asOfIso stays inside
// the drill-down's 24-hour window for the whole run. Expected values are read
// through the page's own session from POST /api/reports/queries/metrics
// (body `{ metrics: [{ key, params }] }`, response `data.values`, as
// tests/api/reports/work-counts.test.js fixes it).
//
// DOM contract: the rail root carries data-slot="kpi-rail" and each card is
// a MetricCard (data-slot="metric-card") that is, or holds, the link to
// `#/insights/drill?key=<key>&...`; the work list is the My Work groups,
// whose headers are the h2 elements in main outside the rail (or the
// all-clear state when there are none).
//
// The draft to submit is chosen by query, never by a fixed ID, preferring
// drafts other than the one the notification scenario submits (EV-1150),
// as tests/e2e/my-work.spec.js does. The submission changes the shared
// store, so the scenarios run in order in one worker and the store is
// reseeded by the next Playwright webServer start.
//
// Expected behavior comes from
// docs/intent/workspace-ui/work-queues/work-queues-design.md (My Work:
// Layout, KPI rail), docs/intent/reporting/reporting-design.md (Work counts;
// Drill-down and Reproducibility; Drill-target encoding; Drill rows),
// decision G7 of docs/research/slice3/decisions-3.md and the plan notes of
// area E4. Test data only.
import { expect, test } from '@playwright/test';

import { ROLE_KEYS, signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const LIVE_TIMEOUT = 60000;
const NOTIFICATION_SCENARIO_DRAFT = 'EV-1150';
const CHANGED_TEXT = 'Data changed since this figure was shown. Refresh to reconcile.';
const WIDE = Object.freeze({ width: 1280, height: 800 });
const NARROW = Object.freeze({ width: 800, height: 900 });

/** Decision G7: the work counts each role's My Work KPI rail shows. */
const KPI_COUNTS = Object.freeze({
  qas: Object.freeze(['queue.my_drafts', 'queue.my_returned']),
  ops_personnel: Object.freeze(['queue.my_coaching']),
  qa_lead: Object.freeze(['queue.awaiting_review', 'queue.awaiting_verification', 'queue.overdue']),
  ops_lead: Object.freeze(['queue.open_operations', 'queue.overdue', 'queue.recurrence_routed']),
  program_director: Object.freeze(['queue.overdue', 'queue.critical_open', 'queue.recurrence_routed']),
  administrator: Object.freeze(['queue.overdue', 'queue.critical_open', 'queue.awaiting_review']),
});

test.describe.configure({ mode: 'serial' });

function apiHeaders(user, extra = {}) {
  return { Origin: BASE_URL, 'Content-Type': 'application/json', 'X-Groundline-Expected-User': user.id, ...extra };
}

/** The work counts `keys` as RPT serves them to this session, keyed by metric key. */
async function figuresOf(page, user, keys) {
  const res = await page.request.post(`${BASE_URL}/api/reports/queries/metrics`, {
    headers: apiHeaders(user),
    data: { metrics: keys.map((key) => ({ key, params: {} })) },
  });
  expect(res.status(), await res.text()).toBe(200);
  const { values } = (await res.json()).data;
  return Object.fromEntries(values.map((value) => [value.key, value]));
}

/** Each rail card: its key (from the drill link), href, text and box; the rail and work-list boxes. */
async function readRail(page) {
  return page.evaluate(() => {
    const main = document.getElementById('main-content');
    const rail = main?.querySelector('[data-slot="kpi-rail"]');
    if (!rail) return null;
    const box = (el) => {
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    };
    const cards = [...rail.querySelectorAll('[data-slot="metric-card"]')].map((card) => {
      const link = card.tagName === 'A' ? card : card.querySelector('a[href]');
      const href = link?.getAttribute('href') ?? null;
      const key = href ? new URLSearchParams(href.slice(href.indexOf('?') + 1)).get('key') : null;
      return { key, href, text: (card.textContent ?? '').replace(/\s+/g, ' ').trim(), box: box(card) };
    });
    let list = [...main.querySelectorAll('h2')].find((h) => !rail.contains(h)) ?? null;
    if (!list) {
      const candidates = [...main.querySelectorAll('*')].filter((el) => !rail.contains(el) && /^Nothing assigned to you/.test((el.textContent ?? '').trim()));
      list = candidates.find((el) => !candidates.some((other) => other !== el && el.contains(other))) ?? null;
    }
    // The bottom of everything in the page that is neither the rail nor around it: the whole list's end.
    const others = [...main.querySelectorAll('*')].filter((el) => !rail.contains(el) && !el.contains(rail) && el.getClientRects().length > 0);
    const listEnd = Math.max(...others.map((el) => el.getBoundingClientRect().bottom));
    return { rail: box(rail), cards, list: list ? box(list) : null, listEnd };
  });
}

/** True when the rail sits beside the list (to its right, starting no lower than the list's first header). */
function railBeside(layout) {
  const { rail, list } = layout;
  return rail.x >= list.x + list.w - 1 && rail.y < list.y + list.h;
}

/** True when the rail sits under the whole list with every card on one row, left to right (three columns from 640 px). */
function railUnderInOneRow(layout) {
  const { rail, list, cards } = layout;
  if (rail.y < list.y + list.h - 1 || rail.y < layout.listEnd - 1) return false;
  const boxes = cards.map((card) => card.box);
  return boxes.every((box, i) => i === 0 || (Math.abs(box.y - boxes[0].y) < 2 && box.x >= boxes[i - 1].x + boxes[i - 1].w - 1));
}

/** Submit one of the QAS's drafts through the API; returns its ID. */
async function submitADraft(qas) {
  const res = await qas.page.request.post(`${BASE_URL}/api/work-items/queries/myWork`, { headers: apiHeaders(qas.user), data: {} });
  expect(res.status(), await res.text()).toBe(200);
  const items = (await res.json()).data.items;
  const ids = items.filter((item) => item.verb === 'continue_draft').map((item) => item.entity.id);
  const ordered = [...ids.filter((id) => id !== NOTIFICATION_SCENARIO_DRAFT), ...ids.filter((id) => id === NOTIFICATION_SCENARIO_DRAFT)];
  const refused = [];
  for (const id of ordered) {
    const read = await qas.page.request.get(`${BASE_URL}/api/evaluations/${id}`, { headers: apiHeaders(qas.user) });
    if (read.status() !== 200) continue;
    const record = (await read.json()).data;
    // allowedActions entries are { action, requires } (evaluation-workflow design, Read access).
    if (record.status !== 'draft' || !(record.allowedActions ?? []).some((entry) => entry.action === 'submit')) continue;
    // A never-submitted draft is submitted with the configuration revision the form scores against
    // (evaluation-workflow design, Actions: submit; MDATA's draftConfig query), as my-work.spec.js does.
    const config = await qas.page.request.post(`${BASE_URL}/api/programs/queries/draftConfig`, { headers: apiHeaders(qas.user), data: { programCode: record.programCode } });
    if (config.status() !== 200) continue;
    const body = { baseVersion: record.version, configRevision: (await config.json()).data.configRevision };
    const requirement = record.breachRequirement;
    if (requirement) {
      const category = requirement.categories.find((c) => c.kind !== 'other') ?? requirement.categories[0];
      body.breach = { breachCategoryId: category.id, explanation: 'Queue volume exceeded capacity for the day.' };
      if (category.kind === 'other') body.breach.otherReason = 'Test reason for the delay.';
    }
    const submit = await qas.page.request.post(`${BASE_URL}/api/evaluations/${id}/actions/submit`, {
      headers: apiHeaders(qas.user, { 'Idempotency-Key': crypto.randomUUID() }),
      data: body,
    });
    if (submit.status() < 300) return id;
    refused.push(`${id}: ${submit.status()}`);
  }
  throw new Error(`No seeded QAS draft could be submitted (${refused.join('; ') || 'no candidate'}); reseed the e2e store (restart the Playwright webServer).`);
}

// @spec UI-WORK-KPI-001, UI-WORK-KPI-002, UI-WORK-KPI-003, RPT-PAGE-001, RPT-DRILL-024, UI-WORK-ROW-012, UI-WORK-ROW-013
test('every role sees its work counts from RPT on the KPI rail, beside the list at 1280 px and under it in one row at 800 px', async ({ browser }, testInfo) => {
  // Six sign-ins in turn: about 60 s alone, past the 90 s default with two workers (harness only).
  test.setTimeout(240_000);
  for (const role of ROLE_KEYS) {
    const session = await signInAs(browser, role, { viewport: WIDE });
    const { page, user, watch } = session;
    try {
      // The signed-out session check before sign-in answers 401, which the browser logs; the rail's
      // own load is checked by loading My Work again signed in with the watch cleared (my-work.spec.js).
      watch.reset();
      await page.reload();
      await expect(page.locator('#main-content h1')).toHaveText('My Work', { timeout: LIVE_TIMEOUT });
      const keys = KPI_COUNTS[role];
      const figures = await figuresOf(page, user, keys);

      await expect
        .poll(
          async () => {
            const rail = await readRail(page);
            if (!rail) return null;
            return rail.cards.map((card) => [card.key, figures[card.key] ? card.text.includes(String(figures[card.key].display)) : false]).sort();
          },
          { timeout: LIVE_TIMEOUT, message: `${role} rail cards` },
        )
        .toEqual([...keys].sort().map((key) => [key, true]));

      const wide = await readRail(page);
      expect(wide.cards.length, `${role} at most three cards`).toBeLessThanOrEqual(3);
      for (const card of wide.cards) {
        expect(card.href, `${role} ${card.key}`).toMatch(new RegExp(`^#/insights/drill\\?key=${card.key.replace('.', '\\.')}&`));
        const query = new URLSearchParams(card.href.slice(card.href.indexOf('?') + 1));
        expect(query.get('part'), `${role} ${card.key}`).toBe('population');
        expect(query.get('asOfIso'), `${role} ${card.key}`).toBe(figures[card.key].asOfIso);
        expect(query.get('fp'), `${role} ${card.key}`).toBe(figures[card.key].drill.fingerprints.population);
        expect(query.get('storeEpoch'), `${role} ${card.key}`).toBeTruthy();
      }
      const evaluationListLinks = await page.locator('[data-slot="kpi-rail"] a[href^="#/evaluations"]').count();
      expect(evaluationListLinks, `${role} rail never links to the Evaluations list`).toBe(0);

      expect(wide.list, `${role} work list`).not.toBeNull();
      expect(railBeside(wide), `${role} rail beside the list at 1280 px: ${JSON.stringify(wide)}`).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`kpi-rail-${role}-1280.png`), fullPage: true });

      await page.setViewportSize(NARROW);
      await expect
        .poll(async () => {
          const narrow = await readRail(page);
          return narrow && narrow.list ? railUnderInOneRow(narrow) : false;
        }, { timeout: 10000, message: `${role} rail under the list in one row at 800 px` })
        .toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`kpi-rail-${role}-800.png`), fullPage: true });

      expect(watch.consoleErrors, `${role} console errors`).toEqual([]);
    } finally {
      await session.context.close();
    }
  }
});

// @spec UI-WORK-ROW-012, UI-WORK-ROW-013
test('places the KPI rail beside the list from exactly 1024 px and under it in one row at 1023 px', async ({ browser }) => {
  test.setTimeout(120_000);
  const session = await signInAs(browser, 'qa_lead', { viewport: { width: 1024, height: 800 } });
  const { page } = session;
  try {
    await expect(page.locator('#main-content h1')).toHaveText('My Work', { timeout: LIVE_TIMEOUT });
    await expect
      .poll(async () => {
        const rail = await readRail(page);
        return rail && rail.list ? railBeside(rail) : null;
      }, { timeout: LIVE_TIMEOUT, message: 'rail beside the list at 1024 px' })
      .toBe(true);

    await page.setViewportSize({ width: 1023, height: 900 });
    await expect
      .poll(async () => {
        const rail = await readRail(page);
        return rail && rail.list ? railUnderInOneRow(rail) : false;
      }, { timeout: 10000, message: 'rail under the list in one row at 1023 px' })
      .toBe(true);
  } finally {
    await session.context.close();
  }
});

// @spec UI-WORK-KPI-002, RPT-PAGE-001, RPT-DRILL-024, RPT-DRILL-017, RPT-DRILL-011, RPT-DRILL-012
test('the QA Lead opens the Awaiting review drill; after a QAS submission the reloaded drill says the data changed', async ({ browser }, testInfo) => {
  const lead = await signInAs(browser, 'qa_lead', { viewport: WIDE });
  const qas = await signInAs(browser, 'qas', { viewport: WIDE });
  // The signed-out session checks before sign-in answer 401, which the browser logs.
  lead.watch.reset();
  qas.watch.reset();
  try {
    const figures = await figuresOf(lead.page, lead.user, ['queue.awaiting_review']);
    expect(figures['queue.awaiting_review'].value, 'the seed has evaluations awaiting review').toBeGreaterThan(0);

    const card = lead.page.locator('[data-slot="kpi-rail"] a[href^="#/insights/drill?key=queue.awaiting_review&"]');
    await expect(card).toHaveCount(1, { timeout: LIVE_TIMEOUT });
    const href = await card.getAttribute('href');

    const requestsBefore = lead.watch.apiRequests.length;
    const drillResponse = lead.page.waitForResponse((res) => new URL(res.url()).pathname === '/api/reports/queries/drilldown' && res.request().method() === 'POST', { timeout: LIVE_TIMEOUT });
    await card.click();
    await expect.poll(() => lead.page.evaluate(() => window.location.hash), { timeout: LIVE_TIMEOUT }).toBe(href);
    const first = await drillResponse;
    expect(first.status()).toBe(200);
    expect((await first.json()).meta.changedSinceFigure).toBe(false);

    const listReads = lead.watch.apiRequests.slice(requestsBefore).filter((url) => new URL(url).pathname === '/api/evaluations');
    expect(listReads, 'the drill never reads the All Evaluations list').toEqual([]);

    const recordLinks = lead.page.locator('#main-content a[href^="#/evaluations/EV-"]');
    await expect.poll(() => recordLinks.count(), { timeout: LIVE_TIMEOUT }).toBeGreaterThan(0);
    for (const link of await recordLinks.all()) {
      const linkHref = await link.getAttribute('href');
      const id = /^#\/evaluations\/(EV-\d+)/.exec(linkHref)[1];
      expect(await link.textContent(), linkHref).toContain(id);
    }
    await expect(lead.page.locator('#main-content')).not.toContainText('Data changed since this figure was shown');
    await lead.page.screenshot({ path: testInfo.outputPath('drill-awaiting-review.png'), fullPage: true });

    const id = await submitADraft(qas);

    const changed = lead.page.waitForResponse((res) => new URL(res.url()).pathname === '/api/reports/queries/drilldown' && res.request().method() === 'POST', { timeout: LIVE_TIMEOUT });
    await lead.page.reload();
    expect((await (await changed).json()).meta.changedSinceFigure, `${id} changed the Awaiting review population`).toBe(true);
    await expect(lead.page.locator('#main-content')).toContainText(CHANGED_TEXT, { timeout: LIVE_TIMEOUT });
    await expect(lead.page.locator('#main-content a[href^="#/evaluations/EV-"]').first()).toBeVisible({ timeout: LIVE_TIMEOUT });
    await lead.page.screenshot({ path: testInfo.outputPath('drill-awaiting-review-changed.png'), fullPage: true });

    expect(lead.watch.consoleErrors, 'QA Lead console errors').toEqual([]);
    expect(qas.watch.consoleErrors, 'QAS console errors').toEqual([]);
  } finally {
    await lead.context.close();
    await qas.context.close();
  }
});
