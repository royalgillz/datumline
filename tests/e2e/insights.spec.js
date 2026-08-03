// Browser scenarios for the Insights dashboard against the seeded store on
// port 5174 (sub-slice 3e, area E3): every role opens #/insights over the
// seeded store with the frozen clock and sees its own page (My performance or
// Overview) carrying the figures the server computes, identical after a
// reload, with zero console errors; the Program Director selects
// previous_quarter in the filter bar and sees the score trend with its
// run-chart signals two thirds wide beside the classification mix; the
// Administrator's links to system health and the governance inbox open their
// pages.
//
// Staged under tests/_pending/e2e/; the 3e pre-flight moves it to tests/e2e/,
// so the imports below are relative to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// server and Vite on 5174 with the server clock frozen at the seed anchor
// 2026-10-08T16:00:00.000Z (decision G26), so every run computes the same
// figures (RPT-SEED-005). Nothing here writes to the store.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Insights Pages and Work Counts; Run-chart signals: "Signals need 10 or more
// weeks of data" below 10 buckets; Charts: the score trend's median line),
// the shell-and-navigation design (Overview and My performance at #/insights; own-work
// dashboard for insights.own) and decisions G24 (last_30_days default, filter
// in the route query), G25 (the scenario chooses previous_quarter to show
// signals), G26 and G53 (Administrator links to System health, #/admin/health,
// and the governance inbox, #/governance) of docs/research/slice3/decisions-3.md.
//
// DOM contract (as tests/unit/insights/InsightsPage.test.jsx): tiles carry
// data-metric-key, charts data-chart-key, page sections data-section
// ("filters", "care-navigator-overview"); the filter bar's period control is
// a combobox named Period. The bundle shape is the one
// tests/api/reports/insights-bundle.test.js fixes (`data.metrics` the tile
// figures). Test data only.
import { expect, test } from '@playwright/test';

import { ROLE_KEYS, signInAs as signInThroughForm } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const OWN_ROLES = ['qas', 'ops_personnel'];

test.describe.configure({ mode: 'serial' });

/**
 * Sign in, then clear the console watch: the signed-out sign-in page's own
 * 401 from /api/auth/me is expected, as tests/e2e/evaluation-table-fit.spec.js does.
 */
async function signInAs(...args) {
  const session = await signInThroughForm(...args);
  session.watch.reset();
  return session;
}

function apiHeaders(user) {
  return { Origin: BASE_URL, 'Content-Type': 'application/json', 'X-Groundline-Expected-User': user.id };
}

/** The page's bundle as the server computes it, through the page's own session. */
async function bundleOf(page, user, body) {
  const res = await page.request.post(`${BASE_URL}/api/reports/queries/insights`, { headers: apiHeaders(user), data: body });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data;
}

const squash = (text) => String(text ?? '').replace(/\s+/g, '');

/** { key: concatenated text of every tile of that key } on the page. */
async function tileTexts(page) {
  return page.locator('#main-content [data-metric-key]').evaluateAll((els) => {
    const out = {};
    for (const el of els) {
      const key = el.getAttribute('data-metric-key');
      out[key] = `${out[key] ?? ''}${el.textContent ?? ''}`;
    }
    return out;
  });
}

async function waitForTiles(page) {
  await expect(page.locator('#main-content [data-metric-key]').first()).toBeVisible({ timeout: 30000 });
  await expect(page.locator('#main-content [data-slot="skeleton"]')).toHaveCount(0, { timeout: 30000 });
}

/** A bundle's figures as the tiles show them, so two reads can be compared. */
const figuresOf = (bundle) => JSON.stringify(bundle.metrics.map((figure) => [figure.key, figure.error ? 'error' : figure.display]));

/**
 * The page's tiles after a reload, with the server bundle read before the reload and again after the tiles: the
 * other worker's scenarios write to the same store, so a read counts only when both bundles agree, which means
 * the store held still while the page loaded its own (insights.spec.js read 6 where the server had said 5).
 */
async function stableTiles(page, user, body) {
  for (let i = 0; i < 5; i += 1) {
    const before = await bundleOf(page, user, body);
    await page.reload();
    await waitForTiles(page);
    const shown = await tileTexts(page);
    const bundle = await bundleOf(page, user, body);
    if (figuresOf(before) === figuresOf(bundle)) return { bundle, shown };
  }
  throw new Error('The store kept changing while the Insights page loaded.');
}

// @spec RPT-SEED-005, UI-NAV-MENU-011, RPT-PAGE-002, RPT-PAGE-021
test('every role opens #/insights over the seeded store and sees the server figures, identical after a reload, with zero console errors', async ({ browser }) => {
  // Six sign-ins in turn: about 60 s alone, past the 90 s default with two workers (harness only).
  test.setTimeout(240_000);
  for (const role of ROLE_KEYS) {
    const session = await signInAs(browser, role, { path: '#/insights' });
    const { page, user, watch } = session;
    try {
      const own = OWN_ROLES.includes(role);
      await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toHaveText(own ? /^My performance/ : /^Overview/);
      await waitForTiles(page);

      const body = { page: own ? 'me' : 'overview', preset: 'last_30_days' };
      // Two stable reads over one unchanged store: the second is the reload whose figures must be identical.
      let first = await stableTiles(page, user, body);
      let second = await stableTiles(page, user, body);
      for (let i = 0; i < 4 && figuresOf(first.bundle) !== figuresOf(second.bundle); i += 1) {
        first = second;
        second = await stableTiles(page, user, body);
      }
      expect(figuresOf(second.bundle), `${role}: the store held still across the reload`).toBe(figuresOf(first.bundle));
      const { bundle, shown } = first;
      for (const figure of bundle.metrics) {
        // For the Program Director and Administrator the including-open rate is no tile: it is the tick of the
        // finalized compliance bullet in the summary strip (RPT-PAGE-017, RPT-BRIEF-016).
        if (figure.key === 'sla.compliance_incl_open' && ['program_director', 'administrator'].includes(role)) {
          await expect(page.locator('#main-content [data-section="summary-strip"]'), `${role}: ${figure.key}`).toContainText(`Including open breaches ${figure.display}`);
          continue;
        }
        expect(Object.keys(shown), `${role}: tile ${figure.key}`).toContain(figure.key);
        const expected = figure.error ? figure.error.details.requestId : figure.display;
        expect(squash(shown[figure.key]), `${role}: ${figure.key}`).toContain(squash(expected));
      }

      if (own) {
        await expect(page.locator('#main-content [data-section="care-navigator-overview"]')).toHaveCount(0);
        await expect(page.locator('#main-content')).not.toContainText(/Care Navigator/i);
      }

      expect(second.shown, `${role}: identical figures after a reload`).toEqual(shown);
      expect(watch.consoleErrors, `${role} console errors`).toEqual([]);
    } finally {
      await session.context.close();
    }
  }
});

// @spec RPT-PAGE-003, RPT-PAGE-018, RPT-PAGE-027
test('the Program Director selects previous_quarter and sees the score trend with run-chart signals, two thirds wide beside the classification mix', async ({ browser }) => {
  const session = await signInAs(browser, 'program_director', { path: '#/insights', viewport: { width: 1440, height: 900 } });
  const { page, watch } = session;
  try {
    await waitForTiles(page);
    const filters = page.locator('#main-content [data-section="filters"]');
    await filters.getByRole('combobox', { name: /period/i }).click();
    await page.getByRole('option', { name: /previous quarter/i }).click();
    await expect(page).toHaveURL(/#\/insights\?(.*&)?preset=previous_quarter(&|$)/);
    await waitForTiles(page);

    const trend = page.locator('#main-content [data-chart-key="score_trend"]');
    await expect(trend).toBeVisible();
    await expect(trend).toContainText(/median/i);
    await expect(trend).not.toContainText('Signals need 10 or more weeks of data');

    const mix = page.locator('#main-content [data-chart-key="classification_mix"]');
    const [a, b] = [await trend.boundingBox(), await mix.boundingBox()];
    expect(Math.abs(a.y - b.y), 'same row').toBeLessThan(8);
    expect(a.x).toBeLessThan(b.x);
    const ratio = a.width / b.width;
    expect(ratio, `width ratio ${ratio}`).toBeGreaterThan(1.6);
    expect(ratio, `width ratio ${ratio}`).toBeLessThan(2.4);
    expect(watch.consoleErrors).toEqual([]);
  } finally {
    await session.context.close();
  }
});

// @spec RPT-PAGE-020
test('the Administrator Overview links to system health and the governance approvals inbox', async ({ browser }) => {
  const session = await signInAs(browser, 'administrator', { path: '#/insights' });
  const { page, watch } = session;
  try {
    await waitForTiles(page);
    for (const target of ['#/admin/health', '#/governance']) {
      const link = page.locator(`#main-content a[href="${target}"]`);
      await expect(link).toBeVisible();
      await link.click();
      await expect(page).toHaveURL(new RegExp(`${target.replace(/[/#]/g, '\\$&')}$`));
      await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toBeVisible();
      await page.goBack();
      await waitForTiles(page);
    }
    expect(watch.consoleErrors).toEqual([]);
  } finally {
    await session.context.close();
  }
});
