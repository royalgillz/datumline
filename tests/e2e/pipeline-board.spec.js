// Browser scenarios for the evaluation pipeline board against the seeded
// store on port 5174 (sub-slice 3d, area D2): the board roles and their
// columns (QA Lead and Administrator see the Draft column, Operational Lead
// and Program Director do not), header counts that match each column's own
// list request, cards with the allowance meter, the 4 px column health bar,
// card elevation on hover, the keyboard in the real layout, the Operational
// Lead's Team board preset, the capability guard for QAS and Operational
// Personnel, horizontal snap scrolling below 1024 px and the table default
// below 768 px. Every scenario checks the page logged no console error, and
// the role scenarios save an after screenshot in both themes.
//
// Staged under tests/_pending/e2e/; the 3d pre-flight moves it unchanged to
// tests/e2e/, so the imports below are relative to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// Groundline server and Vite on 5174 with the server clock frozen at the seed
// anchor 2026-10-08T16:00:00.000Z. The scenarios only read; they change
// nothing in the store. Expected counts are read from the server with the
// signed-in page's own session, replaying the exact list request each column
// sent, so they hold for any seed plan.
//
// DOM contract (shared with tests/unit/work/PipelineBoard.test.jsx): each
// column is [data-slot="board-column"][data-status="<key>"] with its header
// [data-slot="board-column-header"] (a collapsible column's toggle carries
// aria-expanded); cards are role="button" [data-slot="board-card"] inside a
// role="list" named by the column label; the health bar is role="img"
// [data-slot="column-health"] named "SLA: ..."; swimlanes are
// [data-slot="board-lane"]; the view switch offers "Board" and "Table".
//
// Expected behavior comes from the work-queues design (Evaluation Pipeline
// Board, Card, Column health bar, Swimlanes and presets, Keyboard, Small
// screens; Build Slices row 3) and the design-system design (elevation e0 for
// cards, e1 for hover and sticky headers). Test data only.
import { expect, test } from '@playwright/test';

import { signInAs } from './helpers/sessions.js';

const LIST_PATH = '/api/evaluations';
const LABELS = Object.freeze({
  draft: 'Draft',
  submitted: 'QA Lead Review',
  returned: 'Rework',
  assigned_ops: 'With Operations',
  coaching_delivered: 'Coaching to verify',
  closed: 'Closed (last 7 days)',
});
const OPEN_COLUMNS = Object.freeze(['submitted', 'returned', 'assigned_ops', 'coaching_delivered']);
const LOAD_TIMEOUT = 30000;

function main(page) {
  return page.locator('#main-content');
}

function column(page, status) {
  return main(page).locator(`[data-slot="board-column"][data-status="${status}"]`);
}

function header(page, status) {
  return column(page, status).locator('[data-slot="board-column-header"]');
}

function cards(page, status) {
  return column(page, status).locator('[data-slot="board-card"]');
}

/** The list request URLs the page sent for `status`, in order. */
function columnRequests(watch, status) {
  return watch.apiRequests.filter((raw) => {
    const url = new URL(raw);
    return url.pathname === LIST_PATH && url.searchParams.get('status') === status;
  });
}

/**
 * Replay a captured list request with the page's session and return meta.total. The request names the
 * signed-in user as the page's own requests do; without it the server answers 422 (IAM-PIPE-013).
 */
async function totalOf(page, rawUrl, user) {
  const url = new URL(rawUrl);
  const res = await page.request.get(`${url.pathname}${url.search}`, { headers: { 'X-Groundline-Expected-User': user.id } });
  expect(res.status()).toBe(200);
  return (await res.json()).meta.total;
}

/** Open #/pipeline for `role` and wait until every open column has loaded. */
async function openBoard(browser, role, { viewport, hash = '#/pipeline' } = {}) {
  const session = await signInAs(browser, role, viewport ? { viewport } : {});
  const { page } = session;
  // The signed-out session check before sign-in answers 401 by design and the browser logs it; the watch starts signed in.
  session.watch.reset();
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
  await expect(main(page).getByRole('heading', { level: 1 })).toHaveText('Pipeline', { timeout: LOAD_TIMEOUT });
  for (const status of OPEN_COLUMNS) {
    await expect(column(page, status)).toBeVisible({ timeout: LOAD_TIMEOUT });
    await expect(column(page, status).locator('[data-slot="skeleton"]')).toHaveCount(0, { timeout: LOAD_TIMEOUT });
  }
  return session;
}

async function screenshots(page, name) {
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme });
    await page.screenshot({ path: test.info().outputPath(`${name}-${colorScheme}.png`), fullPage: true });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

// @spec UI-WORK-BOARD-001, UI-WORK-BOARD-005, UI-WORK-BOARD-006, UI-WORK-BOARD-007, UI-WORK-BOARD-008, UI-WORK-BOARD-011, UI-WORK-BOARD-009
for (const role of ['qa_lead', 'administrator', 'ops_lead', 'program_director']) {
  test(`${role} sees the board columns with header counts that match each column's list request`, async ({ browser }) => {
    const { context, page, watch, user } = await openBoard(browser, role);
    try {
      const seesDrafts = role === 'qa_lead' || role === 'administrator';
      const expected = [...(seesDrafts ? ['draft'] : []), ...OPEN_COLUMNS, 'closed'];
      await expect(main(page).locator('[data-slot="board-column"]')).toHaveCount(expected.length);
      const order = await main(page)
        .locator('[data-slot="board-column"]')
        .evaluateAll((els) => els.map((el) => el.getAttribute('data-status')));
      expect(order).toEqual(expected);

      for (const status of expected) {
        await expect(header(page, status)).toContainText(LABELS[status]);
        const [first] = columnRequests(watch, status);
        expect(first, `${status} list request`).toBeTruthy();
        expect(new URL(first).searchParams.get('limit')).toBe('50');
        const total = await totalOf(page, first, user);
        await expect(header(page, status), `${status} count`).toContainText(String(total));
      }

      if (!seesDrafts) expect(columnRequests(watch, 'draft')).toEqual([]);
      for (const status of [...(seesDrafts ? ['draft'] : []), 'closed']) {
        await expect(header(page, status).locator('button[aria-expanded]')).toHaveAttribute('aria-expanded', 'false');
        await expect(cards(page, status)).toHaveCount(0);
      }
      expect(new URL(columnRequests(watch, 'closed')[0]).searchParams.has('closedFromIso')).toBe(true);

      await screenshots(page, `pipeline-board-${role}`);
      expect(watch.consoleErrors, `${role} console errors`).toEqual([]);
    } finally {
      await context.close();
    }
  });
}

// @spec UI-WORK-BOARD-002, UI-WORK-BOARD-021
for (const role of ['qas', 'ops_personnel']) {
  test(`${role} meets the capability guard at #/pipeline and has no Pipeline item`, async ({ browser }) => {
    const { context, page, watch } = await signInAs(browser, role);
    try {
      // The signed-out session check before sign-in answers 401 by design and the browser logs it; the watch starts signed in.
      watch.reset();
      const primary = page.getByRole('navigation', { name: 'Primary' });
      await expect(primary.locator('a[href^="#/pipeline"]')).toHaveCount(0);

      await page.evaluate(() => {
        window.location.hash = '#/pipeline';
      });
      await expect(main(page).getByRole('heading', { level: 1 })).toHaveText('This page is not available for your role', { timeout: LOAD_TIMEOUT });
      await expect(main(page).getByRole('link', { name: /My Work/ })).toHaveAttribute('href', '#/work');
      await expect(main(page).locator('[data-slot="board-column"]')).toHaveCount(0);
      expect(watch.apiRequests.filter((raw) => new URL(raw).pathname === LIST_PATH && new URL(raw).searchParams.has('status'))).toEqual([]);
      await screenshots(page, `pipeline-guard-${role}`);
      expect(watch.consoleErrors, `${role} console errors`).toEqual([]);
    } finally {
      await context.close();
    }
  });
}

// @spec UI-WORK-CARD-001, UI-WORK-CARD-010, UI-WORK-BOARD-023, UI-WORK-BOARD-024
test('cards carry the SLA chip with its allowance meter and columns carry a 4 px health bar', async ({ browser }) => {
  const { context, page, watch } = await openBoard(browser, 'qa_lead');
  try {
    const withCards = [];
    for (const status of OPEN_COLUMNS) if ((await cards(page, status).count()) > 0) withCards.push(status);
    expect(withCards.length, 'an open column with cards in the seeded store').toBeGreaterThan(0);

    for (const status of withCards) {
      const card = cards(page, status).first();
      await expect(card.locator('[data-slot="sla-chip"]')).toBeVisible();
      if ((await card.locator('[data-slot="sla-chip"]').textContent()).includes('SLA not started')) continue;
      await expect(card.locator('[data-slot="sla-meter"]')).toHaveCount(1);
      await expect(card).toContainText(/EV-\d+/);
      await expect(card).toContainText(/\d+\.\d%|Not scored/);

      const bar = column(page, status).getByRole('img', { name: /^SLA: / });
      await expect(bar).toHaveCount(1);
      const box = await bar.boundingBox();
      expect(box.height, `${status} bar height`).toBeCloseTo(4, 0);
    }
    expect(watch.consoleErrors).toEqual([]);
  } finally {
    await context.close();
  }
});

// @spec UI-DS-STYLE-012
test('cards rest at elevation e0 and rise to e1 on hover', async ({ browser }) => {
  const { context, page, watch } = await openBoard(browser, 'qa_lead');
  try {
    await page.emulateMedia({ colorScheme: 'light' });
    const status = (await Promise.all(OPEN_COLUMNS.map(async (s) => ((await cards(page, s).count()) > 0 ? s : null)))).find(Boolean);
    expect(status, 'an open column with cards').toBeTruthy();
    const card = cards(page, status).first();
    const shadow = (loc) => loc.evaluate((el) => getComputedStyle(el).boxShadow);
    const e1 = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--elevation-e1').trim());
    expect(e1).not.toBe('none');

    await page.mouse.move(0, 0);
    await expect.poll(() => shadow(card)).toBe('none');
    const border = await card.evaluate((el) => getComputedStyle(el).borderTopWidth);
    expect(border).not.toBe('0px');

    await card.hover();
    await expect.poll(() => shadow(card)).not.toBe('none');
    // The hovered card wears the same shadow as the e1 sticky top bar.
    expect(await shadow(card)).toBe(await shadow(page.getByRole('banner')));
    expect(watch.consoleErrors).toEqual([]);
  } finally {
    await context.close();
  }
});

// @spec UI-WORK-KEY-001, UI-WORK-KEY-003, UI-WORK-KEY-005, UI-WORK-KEY-006, UI-WORK-CARD-003
test('the keyboard opens the side panel with Enter and the full record with Shift+Enter', async ({ browser }) => {
  const { context, page, watch } = await openBoard(browser, 'qa_lead');
  try {
    const status = (await Promise.all(OPEN_COLUMNS.map(async (s) => ((await cards(page, s).count()) > 1 ? s : null)))).find(Boolean);
    expect(status, 'an open column with two or more cards').toBeTruthy();
    await expect(column(page, status).getByRole('list', { name: LABELS[status] })).toBeVisible();

    const first = cards(page, status).nth(0);
    const second = cards(page, status).nth(1);
    const secondId = /EV-\d+/.exec(await second.textContent())[0];
    await first.focus();
    await page.keyboard.press('ArrowDown');
    await expect(second).toBeFocused();

    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`#/pipeline\\?(.*&)?peek=${secondId}(&|$)`));

    await page.evaluate(() => {
      window.location.hash = '#/pipeline';
    });
    await expect(second).toBeVisible({ timeout: LOAD_TIMEOUT });
    await second.focus();
    await page.keyboard.press('Shift+Enter');
    await expect(page).toHaveURL(new RegExp(`#/evaluations/${secondId}$`));
    expect(watch.consoleErrors).toEqual([]);
  } finally {
    await context.close();
  }
});

// @spec UI-WORK-LANE-005, UI-WORK-LANE-003, UI-WORK-LANE-006
test("the Operational Lead's Team board opens the owner swimlanes on With Operations and Coaching to verify", async ({ browser }) => {
  const { context, page, watch } = await openBoard(browser, 'ops_lead');
  try {
    const preset = page.getByRole('link', { name: 'Team board' }).or(page.getByRole('button', { name: 'Team board' })).first();
    await preset.click();
    await expect.poll(() => page.evaluate(() => window.location.hash.split('?')[0])).toBe('#/pipeline');
    const query = await page.evaluate(() => Object.fromEntries(new URLSearchParams(window.location.hash.split('?')[1] ?? '')));
    expect((query.status ?? '').split(',').sort()).toEqual(['assigned_ops', 'coaching_delivered']);
    expect(query.lanes).toBe('owner');
    const anyCards = await main(page).locator('[data-slot="board-card"]').count();
    if (anyCards > 0) await expect(main(page).locator('[data-slot="board-lane"]').first()).toBeVisible();
    // UI-WORK-LANE-006: each lane card sits on its column's grid, its left edge on the column header's.
    for (const status of ['assigned_ops', 'coaching_delivered']) {
      const headerLeft = await column(page, status).locator('[data-slot="board-column-header"]').evaluate((el) => el.getBoundingClientRect().left);
      const laneCards = main(page).locator(`[data-slot="board-lane"] [data-board-list="${status}"] [data-slot="board-card"]`);
      for (const left of await laneCards.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().left))) {
        expect(Math.abs(left - headerLeft), `${status} lane card left edge`).toBeLessThanOrEqual(4);
      }
    }
    await screenshots(page, 'pipeline-team-board-ops_lead');
    expect(watch.consoleErrors).toEqual([]);
  } finally {
    await context.close();
  }
});

// @spec UI-WORK-BOARD-019
test('below 1024 px the board scrolls horizontally with snap per column', async ({ browser }) => {
  const { context, page, watch } = await openBoard(browser, 'qa_lead', { viewport: { width: 900, height: 800 } });
  try {
    const first = column(page, 'submitted');
    const scroller = await first.evaluateHandle((el) => {
      for (let node = el.parentElement; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (/(auto|scroll)/.test(style.overflowX)) return node;
      }
      return null;
    });
    const facts = await scroller.evaluate((node) =>
      node ? { snap: getComputedStyle(node).scrollSnapType, scrolls: node.scrollWidth > node.clientWidth } : null,
    );
    expect(facts, 'a horizontal scroll container around the columns').not.toBeNull();
    expect(facts.snap).toMatch(/\bx\b|inline/);
    expect(facts.scrolls).toBe(true);
    expect(await first.evaluate((el) => getComputedStyle(el).scrollSnapAlign)).not.toBe('none');
    // The page itself does not scroll sideways; the board does.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: test.info().outputPath('pipeline-board-900.png'), fullPage: true });
    expect(watch.consoleErrors).toEqual([]);
  } finally {
    await context.close();
  }
});

// @spec UI-WORK-BOARD-020
test('below 768 px the pipeline opens in table view and the board stays available', async ({ browser }) => {
  const { context, page, watch } = await signInAs(browser, 'qa_lead', { viewport: { width: 700, height: 900 } });
  try {
    // The signed-out session check before sign-in answers 401 by design and the browser logs it; the watch starts signed in.
    watch.reset();
    await page.evaluate(() => {
      window.location.hash = '#/pipeline';
    });
    const control = (name) => main(page).getByRole('tab', { name }).or(main(page).getByRole('radio', { name })).or(main(page).getByRole('button', { name })).first();
    await expect(control('Table')).toBeVisible({ timeout: LOAD_TIMEOUT });
    await expect(main(page).locator('[data-slot="board-column"]')).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath('pipeline-700-table.png'), fullPage: true });

    await control('Board').click();
    await expect(column(page, 'submitted')).toBeVisible({ timeout: LOAD_TIMEOUT });
    await page.screenshot({ path: test.info().outputPath('pipeline-700-board.png'), fullPage: true });
    expect(watch.consoleErrors).toEqual([]);
  } finally {
    await context.close();
  }
});
