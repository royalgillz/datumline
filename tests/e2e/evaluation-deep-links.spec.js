// Browser scenarios for the evaluation page's deep-link parameters against
// the seeded store on port 5174 (sub-slice 3d, area D8): `focus=sla` scrolls
// the SLA attempts region below the sticky header, moves keyboard focus to
// its heading and highlights it briefly; `attempt` filters the SLA attempts
// section, and an attempt of another evaluation is dropped from the URL with
// a warning; a focus key whose section the record does not have yet opens at
// summary with the earlier-step banner, and an unknown key with its note;
// unusable `tab`, `step`, `compare` and `attempt` values never throw, `step`
// leaves the URL and read mode shows no tabs. SLA attempt times carry an
// explicit zone label.
//
// Staged under tests/_pending/e2e/; the 3d pre-flight moves it unchanged to
// tests/e2e/, so the imports below are relative to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// Groundline server and Vite on 5174 with the clock frozen at the seed
// anchor. The scenarios only read. Records are picked at run time from the QA
// Lead's lists by status and by the read's history arrays, never by a
// hard-coded ID.
//
// Expected behavior comes from the evaluation-page design (Deep-Link
// Parameters; Record Column: element IDs; Banners: the earlier-step banner),
// the notifications design (Deep Links) and the SLA design (attempt times in
// the attempt's `calendarSnapshot.timezone` with an explicit zone).
//
// DOM contract shared with tests/unit/evaluation/deep-links.test.jsx: focus
// lands on the region's h2; the brief highlight is the attribute
// `data-highlighted` on the region, removed within 5 seconds; each SLA
// attempt is one `tbody tr` row naming its stage label.
//
// Test data only: the seeded store is synthetic.
import { expect, test } from '@playwright/test';

import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const LOAD_TIMEOUT = 30000;
const STAGE_TEXT = /QAS Submission|QAS Rework|QA Lead Review|Ops Coaching|QA Lead Verification/;
const ZONE_LABEL = /\b(?:[ECMP][DS]T|AK[DS]T|HST|UTC|GMT[+-]\d{1,2}(?::\d{2})?)\b/;

function apiHeaders(user) {
  return { 'X-Groundline-Expected-User': user.id };
}

/** The summaries of the evaluations `session` can read with `status`. */
async function listOf(session, status) {
  const res = await session.page.request.get(`${BASE_URL}/api/evaluations?status=${status}&limit=50`, { headers: apiHeaders(session.user) });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data;
}

/** The full read of one evaluation. */
async function readOf(session, id) {
  const res = await session.page.request.get(`${BASE_URL}/api/evaluations/${id}`, { headers: apiHeaders(session.user) });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data;
}

/** The first record with `status` whose read satisfies `accept`. */
async function pick(session, status, accept) {
  for (const summary of await listOf(session, status)) {
    const record = await readOf(session, summary.id);
    if (accept(record)) return record;
  }
  throw new Error(`The seeded store has no ${status} record that fits this scenario`);
}

/**
 * Load `#/evaluations/{id}{query}` as a fresh document (from about:blank, so
 * the page opens with the parameters rather than receiving a hash change) and
 * wait for its h1 and summary region.
 */
async function openRecord(page, id, query = '') {
  await page.goto('about:blank');
  await page.goto(`/#/evaluations/${id}${query}`);
  await expect(page.getByRole('main').getByRole('heading', { level: 1, name: new RegExp(id) })).toBeVisible({ timeout: LOAD_TIMEOUT });
  await expect(page.locator('#summary')).toBeVisible({ timeout: LOAD_TIMEOUT });
}

function hashQuery(page) {
  const hash = new URL(page.url()).hash;
  const mark = hash.indexOf('?');
  return new URLSearchParams(mark >= 0 ? hash.slice(mark + 1) : '');
}

function attemptRows(page) {
  return page.locator('#sla tbody tr').filter({ hasText: STAGE_TEXT });
}

/** The lowest bottom edge of the sticky or fixed bars at the top of the viewport. */
function stickyTopBottom(page) {
  return page.evaluate(() => {
    let bottom = 0;
    for (const el of document.querySelectorAll('body *')) {
      const position = getComputedStyle(el).position;
      if (position !== 'sticky' && position !== 'fixed') continue;
      const rect = el.getBoundingClientRect();
      if (rect.height === 0 || rect.top > 1 || rect.bottom > window.innerHeight / 2) continue;
      bottom = Math.max(bottom, rect.bottom);
    }
    return bottom;
  });
}

// @spec UI-PAGE-LINK-003, UI-PAGE-LINK-004, UI-PAGE-LINK-005, SLA-UI-016
test('focus=sla scrolls the SLA attempts region below the sticky header, focuses its heading and highlights it briefly', async ({ browser }) => {
  test.setTimeout(120_000);
  const lead = await signInAs(browser, 'qa_lead');
  const { page, watch } = lead;
  try {
    const record = await pick(lead, 'closed', (r) => r.slaAttempts.length >= 3);
    watch.reset();
    await openRecord(page, record.id, '?focus=sla');

    const heading = page.locator('#sla h2').first();
    await expect(heading).toBeFocused({ timeout: LOAD_TIMEOUT });
    await expect(page.locator('#sla')).toHaveAttribute('data-highlighted', /.*/, { timeout: LOAD_TIMEOUT });
    await expect(page.locator('#sla')).not.toHaveAttribute('data-highlighted', /.*/, { timeout: 5000 });

    const box = await heading.boundingBox();
    const viewport = page.viewportSize();
    expect(box, 'the heading is laid out').not.toBeNull();
    expect(box.y, 'the heading sits below the sticky header').toBeGreaterThanOrEqual((await stickyTopBottom(page)) - 1);
    expect(box.y + box.height, 'the heading is inside the viewport').toBeLessThanOrEqual(viewport.height);

    // Attempt times read in the attempt's calendar timezone with a zone label.
    const rows = attemptRows(page);
    await expect(rows).toHaveCount(record.slaAttempts.length);
    for (let i = 0; i < record.slaAttempts.length; i += 1) expect.soft(await rows.nth(i).textContent()).toMatch(ZONE_LABEL);

    expect([...watch.consoleErrors]).toEqual([]);
  } finally {
    await lead.context.close();
  }
});

// @spec UI-PAGE-LINK-008, UI-PAGE-LINK-009, UI-PAGE-LINK-010
test('attempt filters the SLA attempts section, and an attempt of another evaluation is dropped with a warning', async ({ browser }) => {
  test.setTimeout(120_000);
  const lead = await signInAs(browser, 'qa_lead');
  const { page, watch } = lead;
  try {
    const record = await pick(lead, 'closed', (r) => r.slaAttempts.length >= 3);
    const other = await pick(lead, 'closed', (r) => r.id !== record.id && r.slaAttempts.length > 0);
    const chosen = record.slaAttempts[1];
    watch.reset();

    await openRecord(page, record.id, `?focus=sla&attempt=${chosen.id}`);
    await expect(attemptRows(page)).toHaveCount(1, { timeout: LOAD_TIMEOUT });

    await openRecord(page, record.id, `?focus=sla&attempt=${other.slaAttempts[0].id}`);
    await expect.poll(() => hashQuery(page).has('attempt'), { timeout: LOAD_TIMEOUT }).toBe(false);
    expect(hashQuery(page).get('focus')).toBe('sla');
    await expect(page.getByText(`The linked SLA attempt is not part of ${record.id}`)).toBeVisible();
    await expect(attemptRows(page)).toHaveCount(record.slaAttempts.length);
    expect([...watch.consoleErrors]).toEqual([]);

    // A replace, not a push: going back leaves the record page instead of returning to the dropped attempt.
    await page.goBack();
    expect(page.url()).not.toContain('attempt=');
  } finally {
    await lead.context.close();
  }
});

// @spec UI-PAGE-LINK-006, UI-PAGE-LINK-007, NOTIF-LINK-011
test('a focus whose section does not exist yet opens at summary with the earlier-step banner; an unknown key with its note', async ({ browser }) => {
  test.setTimeout(120_000);
  const lead = await signInAs(browser, 'qa_lead');
  const { page, watch } = lead;
  try {
    const record = await pick(
      lead,
      'submitted',
      (r) => (r.coachingHistory ?? []).length === 0 && !r.coachingResponse && (r.reviewDecisions ?? []).length === 0,
    );
    watch.reset();

    await openRecord(page, record.id, '?focus=verification');
    await expect(page.locator('#verification')).toHaveCount(0);
    await expect(page.locator('#summary h2').first()).toBeFocused({ timeout: LOAD_TIMEOUT });
    await expect(page.getByText(new RegExp(`This notification is about an earlier step\\. ${record.id} is now .+\\.`))).toBeVisible();

    await openRecord(page, record.id, '?focus=not_a_section');
    await expect(page.locator('#summary h2').first()).toBeFocused({ timeout: LOAD_TIMEOUT });
    await expect(page.getByText('The link pointed to a section that does not exist.')).toBeVisible();

    expect([...watch.consoleErrors]).toEqual([]);
  } finally {
    await lead.context.close();
  }
});

// @spec UI-PAGE-LINK-001, UI-PAGE-LINK-002, UI-PAGE-LINK-017, UI-PAGE-LINK-019
test('unusable tab, step, compare and attempt values never throw; step leaves the URL and read mode shows no tabs', async ({ browser }) => {
  test.setTimeout(120_000);
  const director = await signInAs(browser, 'program_director');
  const { page, watch } = director;
  try {
    const [summary] = await listOf(director, 'closed');
    expect(summary, 'a closed record the Program Director can read').toBeTruthy();
    watch.reset();

    await openRecord(page, summary.id, '?tab=timeline&step=review&compare=9..1&attempt=%ZZ&focus=%E0%A4%A');
    await expect.poll(() => hashQuery(page).has('step'), { timeout: LOAD_TIMEOUT }).toBe(false);
    await expect(page.getByRole('main').getByRole('tablist')).toHaveCount(0);
    await expect(page.locator('#sla')).toBeVisible();
    await expect(page.locator('#timeline')).toBeVisible();

    expect(watch.consoleErrors.filter((e) => e.startsWith('pageerror'))).toEqual([]);
    expect([...watch.consoleErrors]).toEqual([]);
  } finally {
    await director.context.close();
  }
});
