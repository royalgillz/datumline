// Browser scenarios for the scoring form's create and save-draft path
// against the seeded store on port 5174 (build slice 4, sub-slice 4b, area
// B1): the QAS opens "+ New evaluation", fills Call details, and the start
// save creates the draft; the URL is replaced with the new ID without a new
// history entry and without remounting the form; Save draft saves a later
// edit; a reload loads the draft in score mode with the Program locked to
// text. The QAS also opens one of the seeded drafts in score mode. Layout
// with real CSS: the score panel sticky in the right column at 1024 px and
// wider; below 1024 px the sticky bottom bar, the page's scroll padding at
// the bar's height, and the bar expanding to the full panel. Every page is
// checked for console errors and screenshotted to the test output.
//
// Staged under tests/_pending/e2e/; the 4b pre-flight moves it unchanged to
// tests/e2e/, so the imports below are relative to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// Groundline server (clock frozen at 2026-10-08T16:00:00.000Z, 12:00 EDT)
// and Vite on 5174. The seeded QAS holds one active program (HAVEN), so the
// Program is preselected. The create and save change the store, so the
// scenarios run in order in one worker and the store is reseeded by the next
// Playwright webServer start. The seeded draft is picked at run time from
// the QAS's own list (GET /api/evaluations?status=draft), never by a
// hard-coded ID.
//
// Expected behavior comes from
// docs/intent/workspace-ui/scoring-form/scoring-form-design.md (Lifecycle in
// the Form; Layout: the sticky score panel and the narrow bottom bar that
// expands on tap; Call Details; Score Panel: the `aside` "Score summary",
// Save draft, the save state), the evaluation-page design (Page Modes,
// Layout: the right column sticky at the header height plus 16 px), the
// design-system design (UI-DS-A11Y-016 scroll padding, one h1, the top bar
// crumb, read-only values as text) and the slice-4 decisions G62, G80 and
// G81 in docs/research/slice4/decisions-4.md.
//
// Contract choices where the designs leave the detail open (shared with
// tests/unit/helpers/scoring-fixtures.js): the form root carries
// `data-shortcut-region` and holds the h2 "Call details"; the bottom bar is
// `[data-slot="score-bar"]` and its expand control is the button inside it
// with `aria-expanded`.
//
// Partial in slice 4: UI-PAGE-MODE-010, UI-DS-A11Y-016 (the panel bars of
// slice 5), UI-DS-PAGE-001, UI-DS-PAGE-003 and UI-DS-PAGE-007 (the slice-4
// pages).
//
// Test data only: the seeded store is synthetic and the MRN below is made up.
import { expect, test } from '@playwright/test';

import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const LIVE_TIMEOUT = 30000;
const MRN = 'TST-E2E-4B01';
const SOURCE_REFERENCE = 'REC-E2E-4B01';
const ENCOUNTER_LOCAL = '2026-10-07T10:15';
const START_HINT = 'Saving a valid encounter date and time starts the QAS Submission SLA. It counts your working time from that save, not from the call.';
const PROGRAM_LOCKED = 'Program cannot change after the first save';

test.describe.configure({ mode: 'serial' });

async function signedIn(browser, role, options) {
  const session = await signInAs(browser, role, options);
  session.watch.reset();
  return session;
}

function expectNoConsoleErrors(watch) {
  expect(watch.consoleErrors).toEqual([]);
}

function main(page) {
  return page.getByRole('main');
}

function callDetails(page) {
  return main(page).locator('section').filter({ has: page.getByRole('heading', { level: 2, name: 'Call details', exact: true }) }).first();
}

function field(page, name) {
  return callDetails(page).getByLabel(name, { exact: true });
}

function scorePanel(page) {
  return page.getByRole('complementary', { name: 'Score summary' });
}

function scoreBar(page) {
  return page.locator('[data-slot="score-bar"]');
}

async function squashed(locator) {
  return ((await locator.textContent()) ?? '').replace(/\s+/g, '');
}

/** Choose the first option of a Select or Combobox control. */
async function chooseFirst(page, control) {
  await control.click();
  const option = page.getByRole('option').first();
  await expect(option).toBeVisible();
  await option.click();
}

/** The form root, the score panel and whether the panel (or an ancestor up to the columns) is sticky. */
async function measureScoreColumns(page) {
  return page.evaluate(() => {
    const heading = [...document.querySelectorAll('main h2')].find((h) => h.textContent.trim() === 'Call details');
    // The form root (data-shortcut-region) holds the score panel too (scoring-form design, Keyboard Model);
    // the form column is the root's child that holds the Call details heading.
    const root = heading?.closest('[data-shortcut-region]');
    const form = [...(root?.children ?? [])].find((child) => child.contains(heading));
    const panel = [...document.querySelectorAll('aside')].find((a) => a.getAttribute('aria-label') === 'Score summary' || a.textContent.includes('Save draft'));
    if (!form || !panel) return null;
    let parent = form.parentElement;
    while (parent && !parent.contains(panel)) parent = parent.parentElement;
    const right = [...parent.children].find((child) => child.contains(panel));
    let sticky = null;
    for (let node = panel; node && node !== parent; node = node.parentElement) {
      if (getComputedStyle(node).position === 'sticky') {
        sticky = node;
        break;
      }
    }
    const f = form.getBoundingClientRect();
    const r = right.getBoundingClientRect();
    return { formX: f.x, formRight: f.right, panelX: r.x, sticky: Boolean(sticky), stickyTop: sticky ? getComputedStyle(sticky).top : null };
  });
}

// ---------------------------------------------------------------------------

// @spec UI-SCORE-LIFE-002, UI-SCORE-LIFE-005, UI-SCORE-LIFE-007, UI-SCORE-LIFE-008, UI-SCORE-LIFE-009, UI-SCORE-LIFE-011, UI-SCORE-LIFE-012, UI-SCORE-LIFE-015, UI-SCORE-LIFE-023, UI-SCORE-LIFE-029, EVAL-CREATE-001, EVAL-CREATE-002, DATA-ID-007, UI-DS-PAGE-001, UI-DS-PAGE-003, UI-DS-PAGE-007, UI-PAGE-MODE-010, UI-SCORE-LIFE-001
test('the QAS creates a draft from + New evaluation, the URL is replaced without remounting the form, Save draft saves a later edit and a reload loads the draft', async ({ browser }, testInfo) => {
  const qas = await signedIn(browser, 'qas');
  const { page, watch } = qas;
  try {
    let writes = 0;
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname;
      if (request.method() === 'POST' && (path === '/api/evaluations' || /^\/api\/evaluations\/[^/]+\/actions\//.test(path))) writes += 1;
    });

    await page.getByRole('banner').getByRole('link', { name: 'New evaluation' }).click();
    await expect(page).toHaveURL(/#\/evaluations\/new$/);
    await expect(main(page).getByRole('heading', { level: 1 })).toHaveText('New evaluation', { timeout: LIVE_TIMEOUT });
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
    // The parent crumb is the Evaluations item as the QAS's sidebar labels it (shell design, "Breadcrumb parent label", UI-NAV-MENU-018).
    expect(await squashed(page.getByRole('navigation', { name: 'Breadcrumb' }))).toBe('Myevaluations/Newevaluation');
    expect(await squashed(main(page))).not.toMatch(/EV-\d+/);

    // Program preselected; the start hint beside the encounter field; nothing sent on open.
    await expect(field(page, 'Program')).toContainText('Haven');
    for (const name of ['Care Navigator', 'MRN', 'Encounter type', 'Encounter date and time', 'Source reference']) await expect(field(page, name), name).toBeVisible();
    await expect(field(page, 'Encounter date and time')).toHaveAccessibleDescription(new RegExp(START_HINT.replace(/[.]/g, '\\.')));
    expect(writes, 'opening the form sends no write').toBe(0);
    await page.screenshot({ path: testInfo.outputPath('scoring-new-form.png'), fullPage: true });

    await chooseFirst(page, field(page, 'Care Navigator'));
    await field(page, 'MRN').fill(MRN);
    await chooseFirst(page, field(page, 'Encounter type'));
    expect(writes, 'no write before a valid encounter').toBe(0);

    // Mark the MRN input element to prove the form is not remounted by the URL replace.
    await field(page, 'MRN').evaluate((el) => {
      el.__groundlineMark = 'same-instance';
    });
    const historyBefore = await page.evaluate(() => window.history.length);

    const created = page.waitForResponse((res) => res.request().method() === 'POST' && new URL(res.url()).pathname === '/api/evaluations');
    await field(page, 'Encounter date and time').fill(ENCOUNTER_LOCAL);
    await field(page, 'Encounter date and time').blur();
    const createResponse = await created;
    expect(createResponse.status()).toBe(201);
    const id = (await createResponse.json()).data.id;
    expect(id).toMatch(/^EV-\d+$/);
    expect(createResponse.request().headers()['idempotency-key']).toBeTruthy();

    await expect(page).toHaveURL(new RegExp(`#/evaluations/${id}$`), { timeout: LIVE_TIMEOUT });
    await expect(main(page).getByRole('heading', { level: 1 })).toContainText(id);
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
    expect(await page.evaluate(() => window.history.length), 'a history replace, not a push').toBe(historyBefore);
    expect(await field(page, 'MRN').evaluate((el) => el.__groundlineMark), 'the same form instance').toBe('same-instance');
    await expect(field(page, 'MRN')).toHaveValue(MRN);
    expect(await squashed(page.getByRole('navigation', { name: 'Breadcrumb' }))).toBe(`Myevaluations/${id}`);

    // The Program is text now.
    await expect(callDetails(page).getByRole('combobox', { name: 'Program' })).toHaveCount(0);
    await expect(callDetails(page)).toContainText(PROGRAM_LOCKED);

    // Save draft saves a later edit as an update on the created record.
    await field(page, 'Source reference').fill(SOURCE_REFERENCE);
    const saved = page.waitForResponse((res) => res.request().method() === 'POST' && new URL(res.url()).pathname === `/api/evaluations/${id}/actions/update`);
    await scorePanel(page).getByRole('button', { name: 'Save draft' }).click();
    const saveResponse = await saved;
    expect(saveResponse.status()).toBe(200);
    expect(saveResponse.request().postDataJSON().content.sourceReference).toBe(SOURCE_REFERENCE);
    await expect(scorePanel(page)).toContainText('Draft saved', { timeout: LIVE_TIMEOUT });
    await page.screenshot({ path: testInfo.outputPath('scoring-draft-saved.png'), fullPage: true });

    // A reload loads the draft in score mode, the Program as definition-list text.
    await page.reload();
    await expect(main(page).getByRole('heading', { level: 1 })).toContainText(id, { timeout: LIVE_TIMEOUT });
    await expect(main(page).locator('[data-page-mode="score"]')).toHaveCount(1);
    await expect(field(page, 'MRN')).toHaveValue(MRN);
    await expect(field(page, 'Source reference')).toHaveValue(SOURCE_REFERENCE);
    await expect(callDetails(page).locator('dt', { hasText: /^Program$/ })).toHaveCount(1);
    await expect(callDetails(page).locator('dt', { hasText: /^Program$/ }).locator('xpath=following-sibling::dd[1]')).toContainText('Haven');
    await expect(callDetails(page).getByRole('combobox', { name: 'Program' })).toHaveCount(0);
    expectNoConsoleErrors(watch);
  } finally {
    await qas.context.close();
  }
});

// @spec UI-PAGE-MODE-010, UI-SCORE-LIFE-001, UI-SCORE-LAYOUT-004, UI-DS-PAGE-001, NOTIF-LINK-010
test('the QAS opens a seeded draft in score mode: the form left, the score panel sticky on the right at desktop widths', async ({ browser }, testInfo) => {
  const qas = await signedIn(browser, 'qas');
  const { page, watch } = qas;
  try {
    const res = await page.request.get(`${BASE_URL}/api/evaluations?status=draft&limit=200`, { headers: { 'X-Groundline-Expected-User': qas.user.id } });
    expect(res.status(), await res.text()).toBe(200);
    const drafts = (await res.json()).data.filter((row) => row.assignedQasUserId === qas.user.id && !row.deleted);
    expect(drafts.length, 'the seeded QAS has an open draft').toBeGreaterThan(0);
    const id = drafts[0].id;

    await page.evaluate((hash) => {
      window.location.hash = hash;
    }, `#/evaluations/${id}`);
    await expect(main(page).getByRole('heading', { level: 1 })).toContainText(id, { timeout: LIVE_TIMEOUT });
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
    await expect(callDetails(page)).toBeVisible();
    await expect(scorePanel(page)).toBeVisible();
    for (const region of ['summary', 'sla', 'timeline']) await expect(page.locator(`#${region}`), `#${region}`).toHaveCount(1);

    for (const width of [1280, 1600]) {
      await page.setViewportSize({ width, height: 900 });
      const m = await measureScoreColumns(page);
      expect(m, `columns at ${width} px`).not.toBeNull();
      expect(m.panelX, `the panel right of the form at ${width} px`).toBeGreaterThanOrEqual(m.formRight - 1);
      expect(m.sticky, `the score panel is sticky at ${width} px`).toBe(true);
      await expect(scoreBar(page)).toBeHidden();
    }
    await page.screenshot({ path: testInfo.outputPath('scoring-seeded-draft-1280.png'), fullPage: true });
    expectNoConsoleErrors(watch);
  } finally {
    await qas.context.close();
  }
});

// @spec UI-SCORE-LAYOUT-005, UI-SCORE-LAYOUT-006, UI-DS-A11Y-016, UI-SCORE-PANEL-026
test('below 1024 px the score panel is a sticky bottom bar, the page scroll padding equals its height, and activating it expands the full panel', async ({ browser }, testInfo) => {
  const qas = await signedIn(browser, 'qas', { viewport: { width: 800, height: 900 } });
  const { page, watch } = qas;
  try {
    await page.getByRole('banner').getByRole('link', { name: 'New evaluation' }).click();
    await expect(main(page).getByRole('heading', { level: 1 })).toHaveText('New evaluation', { timeout: LIVE_TIMEOUT });

    const bar = scoreBar(page);
    await expect(bar).toBeVisible();
    await expect(bar).toContainText('Not scored');
    await expect(bar.getByRole('button', { name: 'Review' })).toBeVisible();
    await expect(scorePanel(page)).toBeHidden();

    const metrics = await page.evaluate(() => {
      const el = document.querySelector('[data-slot="score-bar"]');
      const style = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      return {
        position: style.position,
        bottomGap: window.innerHeight - rect.bottom,
        height: rect.height,
        padding: parseFloat(getComputedStyle(document.documentElement).scrollPaddingBottom) || 0,
      };
    });
    expect(['sticky', 'fixed']).toContain(metrics.position);
    expect(Math.abs(metrics.bottomGap), 'the bar sits at the bottom of the viewport').toBeLessThanOrEqual(1);
    expect(Math.abs(metrics.padding - metrics.height), `scroll-padding-bottom ${metrics.padding} for a ${metrics.height} px bar`).toBeLessThanOrEqual(1);

    // Scrolled, the bar stays at the bottom.
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const afterScroll = await bar.boundingBox();
    expect(Math.abs(900 - (afterScroll.y + afterScroll.height))).toBeLessThanOrEqual(1);
    await page.screenshot({ path: testInfo.outputPath('scoring-narrow-bar.png') });

    const toggle = bar.locator('button[aria-expanded]').first();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(scorePanel(page)).toBeVisible();
    await expect(scorePanel(page).getByRole('button', { name: 'Save draft' })).toBeVisible();
    // A fixed overlay above the bar, at most 70% of the viewport high, scrolling inside.
    const overlay = await page.evaluate(() => {
      const aside = document.querySelector('aside#summary');
      const style = getComputedStyle(aside);
      const rect = aside.getBoundingClientRect();
      const barTop = document.querySelector('[data-slot="score-bar"]').getBoundingClientRect().top;
      return { position: style.position, overflowY: style.overflowY, maxHeight: parseFloat(style.maxHeight), height: rect.height, bottom: rect.bottom, barTop, viewport: window.innerHeight };
    });
    expect(overlay.position).toBe('fixed');
    expect(['auto', 'scroll']).toContain(overlay.overflowY);
    expect(overlay.maxHeight).toBeLessThanOrEqual(overlay.viewport * 0.7 + 1);
    expect(overlay.height).toBeLessThanOrEqual(overlay.viewport * 0.7 + 1);
    expect(Math.abs(overlay.bottom - overlay.barTop), 'the overlay sits on the bar').toBeLessThanOrEqual(1);
    await page.screenshot({ path: testInfo.outputPath('scoring-narrow-panel-expanded.png') });
    expectNoConsoleErrors(watch);
  } finally {
    await qas.context.close();
  }
});

/** Every rating segment of every rubric radiogroup, measured on its visible box (the label when the radio input is visually hidden). */
async function measureRatingSegments(page) {
  return page.evaluate(() => {
    const groups = [...document.querySelectorAll('main [role="radiogroup"]')].filter((g) => /^Rating for /.test(g.getAttribute('aria-label') ?? g.textContent ?? ''));
    return groups.flatMap((group) =>
      [...group.querySelectorAll('[role="radio"], input[type="radio"]')].map((radio) => {
        let box = radio.getBoundingClientRect();
        if (box.width <= 1 || box.height <= 1) box = (radio.closest('label') ?? radio.parentElement).getBoundingClientRect();
        return { name: `${group.getAttribute('aria-label')}: ${(radio.getAttribute('aria-label') ?? radio.textContent ?? radio.value ?? '').trim().slice(0, 20)}`, width: box.width, height: box.height };
      }),
    );
  });
}

// @spec UI-SCORE-RUBRIC-009
test('every rubric rating segment is at least 40 px wide by 36 px high, at desktop and narrow widths', async ({ browser }, testInfo) => {
  const qas = await signedIn(browser, 'qas');
  const { page, watch } = qas;
  try {
    const res = await page.request.get(`${BASE_URL}/api/evaluations?status=draft&limit=200`, { headers: { 'X-Groundline-Expected-User': qas.user.id } });
    expect(res.status(), await res.text()).toBe(200);
    const drafts = (await res.json()).data.filter((row) => row.assignedQasUserId === qas.user.id && !row.deleted);
    expect(drafts.length, 'the seeded QAS has an open draft').toBeGreaterThan(0);

    await page.evaluate((hash) => {
      window.location.hash = hash;
    }, `#/evaluations/${drafts[0].id}`);
    await expect(main(page).getByRole('radiogroup', { name: /^Rating for / }).first()).toBeVisible({ timeout: LIVE_TIMEOUT });

    for (const width of [1440, 800]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(() => document.fonts.ready);
      const segments = await measureRatingSegments(page);
      expect(segments.length, `rating segments at ${width} px`).toBeGreaterThan(0);
      const small = segments.filter((s) => Math.round(s.width) < 40 || Math.round(s.height) < 36).map((s) => `${s.name} ${Math.round(s.width)}x${Math.round(s.height)}`);
      expect(small, `segments under 40 by 36 px at ${width} px`).toEqual([]);
    }
    await page.screenshot({ path: testInfo.outputPath('scoring-rating-segments-800.png'), fullPage: true });
    expectNoConsoleErrors(watch);
  } finally {
    await qas.context.close();
  }
});
