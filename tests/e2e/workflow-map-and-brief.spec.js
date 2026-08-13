// Browser scenarios for the live workflow map, the weekly brief, the
// leadership summary strip and the ground-truth readiness panel against the
// seeded store on port 5174 (sub-slice 3e, area E7): the Program Director
// opens #/insights/flow and #/insights/brief and prints them with the shell
// chrome hidden; the QA Lead, Operational Lead and Program Director see the
// Draft node their role allows; an Administrator activates an edge and lands
// on its drill view; the Program Director and Administrator Overview open
// with the strip in row 0 and the ground-truth panel; zero console errors.
//
// Staged under tests/_pending/e2e/; the 3e pre-flight moves it to tests/e2e/,
// so the imports below are relative to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// server and Vite on 5174 with the server clock frozen at the seed anchor
// 2026-10-08T16:00:00.000Z (decision G26), so previous_week resolves to
// 2026-09-28 to 2026-10-04 in America/New_York. Nothing here writes to the
// store.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Leadership summary strip, Live Workflow Map, Weekly brief, Ground-truth
// readiness panel), the shell-and-navigation design (App Shell: Print) and
// the DOM contracts of tests/unit/insights/WorkflowMapPage.test.jsx and
// tests/unit/insights/WeeklyBriefPage.test.jsx ([data-flow-node],
// [data-flow-edge], [data-section] names), plus the InsightsPage contract of
// tests/unit/insights/InsightsPage.test.jsx ([data-section="summary-strip"],
// [data-section="ground-truth"], [data-metric-key]).
//
// Test data only: the accounts and the seeded store are synthetic.
import { expect, test } from '@playwright/test';

import { signInAs } from './helpers/sessions.js';

const LIVE_TIMEOUT = 30000;
const NODE_STATUSES = ['draft', 'submitted', 'returned', 'assigned_ops', 'coaching_delivered', 'closed'];
const PREVIOUS_WEEK = Object.freeze({ fromDate: '2026-09-28', toDate: '2026-10-04', inWords: 'Sep 28 to Oct 4, 2026' });
const BRIEF_SECTIONS = ['brief-header', 'summary-strip', 'chart-headlines', 'breach-reasons', 'recurrence', 'queue-aging'];

test.describe.configure({ mode: 'serial' });

/**
 * Sign in at My Work, clear the console record of the signed-out sign-in
 * screen (its session probe answers 401 by design, as the other slice-3
 * specs reset the watch after signing in), then open `path`, so every
 * console error of the route's own load is recorded.
 */
async function openAs(browser, roleKey, path) {
  const session = await signInAs(browser, roleKey);
  session.watch.reset();
  await session.page.evaluate((hash) => {
    window.location.hash = hash;
  }, path);
  return session;
}

/** The h1 of the routed page, once it reads `name`. */
async function expectPage(page, name) {
  await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toHaveText(new RegExp(`^${name}`), { timeout: LIVE_TIMEOUT });
}

/** The map, once its six nodes are drawn. */
async function expectMap(page) {
  await expect(page.locator('#main-content [data-flow-node]')).toHaveCount(6, { timeout: LIVE_TIMEOUT });
}

/**
 * Under print media: the skip link, the top bar, every navigation landmark
 * outside main and anything else outside main (the banner slot included) is
 * hidden or paints nothing, and main is shown from the left edge.
 */
async function expectChromeHiddenInPrint(page, label) {
  await page.emulateMedia({ media: 'print' });
  try {
    await expect(page.locator('#main-content')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Skip to main content' })).toBeHidden();
    await expect(page.getByRole('banner')).toBeHidden();
    for (const nav of await page.getByRole('navigation').all()) {
      if (await nav.evaluate((el) => Boolean(el.closest('#main-content')))) continue;
      await expect(nav).toBeHidden();
    }
    const leaks = await page.evaluate(() => {
      const main = document.getElementById('main-content');
      const onPath = new Set();
      for (let n = main; n; n = n.parentElement) onPath.add(n);
      const hidden = (el) => {
        for (let n = el; n; n = n.parentElement) {
          const style = getComputedStyle(n);
          if (style.display === 'none' || style.visibility === 'hidden') return true;
        }
        return false;
      };
      const out = [];
      for (const el of document.body.querySelectorAll('*')) {
        if (onPath.has(el) || main.contains(el) || !onPath.has(el.parentElement)) continue;
        if (['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT', 'LINK'].includes(el.tagName)) continue;
        if (hidden(el)) continue;
        const box = el.getBoundingClientRect();
        if (box.width * box.height <= 1) continue;
        out.push(`${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${el.getAttribute('role') ? `[role=${el.getAttribute('role')}]` : ''}: ${(el.textContent ?? '').trim().slice(0, 60)}`);
      }
      return out;
    });
    expect(leaks, `${label}: chrome printed beside main`).toEqual([]);
    const box = await page.locator('#main-content').boundingBox();
    expect(box.x, `${label}: main starts at the left edge in print`).toBeLessThan(64);
  } finally {
    await page.emulateMedia({ media: 'screen' });
  }
}

/** The decoded key and params of a #/insights/drill URL. */
function drillOf(url) {
  const hash = new URL(url).hash;
  expect(hash.startsWith('#/insights/drill?'), hash).toBe(true);
  const query = new URLSearchParams(hash.slice('#/insights/drill?'.length));
  const params = Object.fromEntries((query.get('params') ?? '').split(',').filter(Boolean).map((pair) => pair.split(':')));
  return { key: query.get('key'), params, part: query.get('part') };
}

/** The names of the Care Navigators the signed-in user's bootstrap lists. */
async function careNavigatorNames(page, user) {
  const res = await page.request.get('/api/bootstrap', { headers: { 'X-Groundline-Expected-User': user.id } });
  expect(res.status(), await res.text()).toBe(200);
  return ((await res.json()).data.careNavigators ?? []).map((cn) => cn.name).filter(Boolean);
}

// ---------------------------------------------------------------------------

// @spec RPT-FLOW-008, RPT-FLOW-011, RPT-FLOW-013, UI-NAV-SHELL-031, DATA-BUILD-021
test('the Program Director opens the workflow map: six nodes, fourteen edges, Draft not visible, headline above the map, printed without chrome', async ({ browser }) => {
  const { context, page, watch } = await openAs(browser, 'program_director', '#/insights/flow');
  try {
    await expectPage(page, 'Workflow map');
    await expectMap(page);
    for (const status of NODE_STATUSES) await expect(page.locator(`[data-flow-node="${status}"]`)).toHaveCount(1);
    await expect(page.locator('#main-content [data-flow-edge]')).toHaveCount(14);
    for (const label of await page.locator('[data-flow-edge] [data-slot="flow-edge-label"]').allTextContents()) expect(label.trim()).toMatch(/^\d+$/);
    await expect(page.locator('[data-flow-node="draft"]')).toContainText('Not visible to your role');

    const headline = page.locator('[data-section="flow-headline"]');
    await expect(headline).toBeVisible();
    expect((await headline.textContent()).trim().length).toBeGreaterThan(0);
    // The headline names a stage, or says none has enough completed attempts (RPT-FLOW-013).
    expect(await headline.textContent()).toMatch(/(QAS Submission|QAS Rework|QA Lead Review|Ops Coaching|QA Lead Verification) was the slowest stage|enough completed attempts/i);
    const headlineBox = await headline.boundingBox();
    const mapBox = await page.locator('[data-section="workflow-map"]').boundingBox();
    expect(headlineBox.y + headlineBox.height).toBeLessThanOrEqual(mapBox.y + 1);

    await expectChromeHiddenInPrint(page, '#/insights/flow');
    expect([...watch.consoleErrors]).toEqual([]);
  } finally {
    await context.close();
  }
});

// @spec RPT-FLOW-009, RPT-FLOW-011
test('the QA Lead sees the Draft count split by live state, the Operational Lead sees "Not visible to your role"', async ({ browser }) => {
  for (const [roleKey, visible] of [['qa_lead', true], ['ops_lead', false]]) {
    const { context, page, watch } = await openAs(browser, roleKey, '#/insights/flow');
    try {
      await expectPage(page, 'Workflow map');
      await expectMap(page);
      const draft = page.locator('[data-flow-node="draft"]');
      if (visible) {
        await expect(draft).not.toContainText('Not visible to your role');
        expect(await draft.locator('[data-flow-bucket]').count(), roleKey).toBeGreaterThan(0);
      } else {
        await expect(draft).toContainText('Not visible to your role');
        await expect(draft.locator('[data-flow-bucket]')).toHaveCount(0);
      }
      for (const status of ['submitted', 'returned', 'assigned_ops', 'coaching_delivered']) {
        await expect(page.locator(`[data-flow-node="${status}"] [data-slot="flow-split-bar"]`), `${roleKey} ${status}`).toHaveCount(1);
      }
      expect([...watch.consoleErrors], roleKey).toEqual([]);
    } finally {
      await context.close();
    }
  }
});

// @spec RPT-FLOW-014
test('an Administrator activates an edge and lands on the drill view of its transitions', async ({ browser }) => {
  const { context, page, watch } = await openAs(browser, 'administrator', '#/insights/flow');
  try {
    await expectPage(page, 'Workflow map');
    await expectMap(page);
    const edge = page.locator('[data-flow-edge="submitted:assigned_ops"]');
    const count = Number((await edge.locator('[data-slot="flow-edge-label"]').textContent()).trim());
    await edge.locator('[data-slot="flow-edge-label"]').click();
    await expect(page).toHaveURL(/#\/insights\/drill\?/, { timeout: LIVE_TIMEOUT });
    expect(drillOf(page.url())).toEqual({ key: 'flow.transitions', params: { from: 'submitted', to: 'assigned_ops' }, part: 'population' });
    await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toBeVisible({ timeout: LIVE_TIMEOUT });
    if (count > 0) await expect(page.getByRole('main')).toContainText(String(count), { timeout: LIVE_TIMEOUT });
    expect([...watch.consoleErrors]).toEqual([]);
  } finally {
    await context.close();
  }
});

// @spec RPT-BRIEF-011, RPT-BRIEF-012, RPT-BRIEF-013, RPT-BRIEF-014, UI-NAV-SHELL-031, DATA-BUILD-021
test('the Program Director opens the weekly brief for the previous week, with no Care Navigator name, and prints it in one column without chrome', async ({ browser }) => {
  const { context, page, user, watch } = await openAs(browser, 'program_director', '#/insights/brief');
  try {
    await expectPage(page, 'Weekly brief');
    const header = page.locator('[data-section="brief-header"]');
    await expect(header).toContainText(PREVIOUS_WEEK.inWords, { timeout: LIVE_TIMEOUT });
    await expect(header).toContainText('Groundline');
    await expect(header).toContainText('CARE NETWORK');
    for (const name of BRIEF_SECTIONS) await expect(page.locator(`[data-section="${name}"]`), name).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Copy summary' })).toBeVisible();

    const text = await page.locator('#main-content').innerText();
    for (const name of await careNavigatorNames(page, user)) expect(text.includes(name), `Care Navigator ${name} on the brief`).toBe(false);

    await expectChromeHiddenInPrint(page, '#/insights/brief');
    await page.emulateMedia({ media: 'print' });
    try {
      const boxes = [];
      for (const name of BRIEF_SECTIONS) boxes.push([name, await page.locator(`[data-section="${name}"]`).boundingBox()]);
      for (let i = 1; i < boxes.length; i += 1) {
        const [prevName, prev] = boxes[i - 1];
        const [name, box] = boxes[i];
        expect(box.y, `${name} below ${prevName} in print`).toBeGreaterThanOrEqual(prev.y + prev.height - 1);
        expect(Math.abs(box.x - boxes[0][1].x), `${name} in the one column`).toBeLessThanOrEqual(1);
      }
      await expect(page.locator('[data-section="summary-strip"] [data-metric-key="quality.meets_rate"]')).toContainText(/\(\d+ of \d+\)|No data/);
    } finally {
      await page.emulateMedia({ media: 'screen' });
    }
    expect([...watch.consoleErrors]).toEqual([]);
  } finally {
    await context.close();
  }
});

// @spec RPT-BRIEF-001, RPT-BRIEF-004, RPT-BRIEF-008, RPT-BRIEF-009, RPT-TRUTH-005, DATA-BUILD-021
test('the Program Director and Administrator Overview open with the summary strip in row 0 and the ground-truth readiness panel', async ({ browser }) => {
  for (const roleKey of ['program_director', 'administrator']) {
    const { context, page, watch } = await openAs(browser, roleKey, '#/insights');
    try {
      await expectPage(page, 'Overview');
      const strip = page.locator('[data-section="summary-strip"]');
      await expect(strip, roleKey).toBeVisible({ timeout: LIVE_TIMEOUT });
      expect(((await strip.locator('[data-slot="bottom-line"]').textContent()) ?? '').trim().length, roleKey).toBeGreaterThan(0);
      // Three bullet graphs and Critical open as its count, with no graph (RPT-BRIEF-004).
      await expect(strip.locator('[data-slot="bullet-graph"]'), roleKey).toHaveCount(3);
      const critical = strip.locator('[data-metric-key="queue.critical_open"]');
      await expect(critical.locator('[data-slot="bullet-graph"]'), roleKey).toHaveCount(0);
      await expect(critical, roleKey).toHaveText(/Critical open\s*\d+/);

      // Row 0: above every other figure of the page.
      const stripBox = await strip.boundingBox();
      const outside = page.locator('#main-content [data-metric-key]:not([data-section="summary-strip"] [data-metric-key]), #main-content [data-chart-key]');
      for (const box of await Promise.all((await outside.all()).map((el) => el.boundingBox()))) {
        if (box) expect(box.y, `${roleKey}: a figure above the strip`).toBeGreaterThanOrEqual(stripBox.y);
      }

      // Needs attention now: the seeded anchor has more than five candidates.
      const needs = strip.locator('[data-section="needs-attention"]');
      await expect(needs.locator('a[href^="#/evaluations/"], a[href^="#/recurrence/"]'), roleKey).toHaveCount(5);
      await expect(needs.getByRole('link', { name: /and \d+ more/ }), roleKey).toHaveAttribute('href', /^#\/insights\/drill\?/);

      const truth = page.locator('[data-section="ground-truth"]');
      await expect(truth, roleKey).toBeVisible();
      await expect(truth.getByRole('heading'), roleKey).toHaveText(/\d[\d,]* validated evaluations? ready as AI ground truth/i);
      const truthLinks = truth.locator('a[href^="#/insights/drill?"]');
      await expect(truthLinks, roleKey).toHaveCount(4);
      const keys = await truthLinks.evaluateAll((links) => links.map((a) => new URLSearchParams(a.getAttribute('href').split('?')[1]).get('key')));
      expect(keys.sort(), roleKey).toEqual(['groundtruth.critical_failure_examples', 'groundtruth.evaluations', 'groundtruth.evidence_coverage', 'groundtruth.rated_share']);
      expect(await truth.getByText('All time').count(), roleKey).toBeGreaterThanOrEqual(4);
      expect([...watch.consoleErrors], roleKey).toEqual([]);
    } finally {
      await context.close();
    }
  }
});
