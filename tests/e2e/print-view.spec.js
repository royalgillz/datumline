// Browser scenarios for the evaluation print view against the seeded store
// on port 5174 (sub-slice 10b, area B11): the QA Lead activates Print in the
// evaluation page header and lands on #/evaluations/{id}/print in the same
// tab, without navigation, top bar or banners, where Print calls
// window.print(); under print media the view hides buttons, banners and the
// way back, keeps table rows and section headings together, carries page
// numbers in a page margin box and repeats the footer on every page; it
// prints black on white in the dark theme too; the footer names the reader
// and the MRN policy line that matches what the server sent (QA Lead and
// Operational Personnel); a signed-out visit captures the route and returns
// to it after sign-in; an expired session shows the re-authentication dialog,
// which never prints. Zero console errors apart from the expected 401 lines.
//
// Staged under tests/_pending/slice10/e2e/; the 10b pre-flight moves it to
// tests/e2e/, so the imports below are relative to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// server and Vite on 5174 with the clock frozen at the seed anchor. Records
// are picked at run time from each role's own list (GET /api/evaluations)
// and read (GET /api/evaluations/:id) with the role's own cookies, never by a
// hard-coded ID. Nothing here writes to the store. The seeded store has one
// program that every non-Administrator account holds, so every content read
// carries the full `mrn`; the footer check follows the response it got, and
// the masked branch is proven on a fixture in
// tests/unit/evaluation/PrintView.test.jsx.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Header;
// Print View), the design-system design (Print subsection of Page patterns:
// `@media print` rules in src/ui/index.css forcing the light token values,
// `break-inside: avoid` on `tr`, `break-after: avoid` on `h2` and `h3`,
// buttons and banners hidden), the shell-and-navigation design (the session
// guard captures `next`; UI-NAV-SHELL-031 hides everything outside main in
// print) and decisions G248, G249 and G250 of
// docs/research/slice10/decisions-10.md.
//
// Contract choices where the designs leave the detail open:
//   - the DOM contract of tests/unit/evaluation/PrintView.test.jsx
//     (`data-print-section` parts, the "Print" button, "Back to {ID}");
//   - page numbers (G249) are a CSS page margin box (`@page` with an
//     `@top-*` or `@bottom-*` rule whose content uses `counter(page)`), and
//     the "Printed ... by ..." footer is the repeated element: under print
//     media it is `position: fixed`, which Chromium paints on every page. If
//     the pre-flight MDN check reworded UI-PAGE-PRINT-018 (margin boxes
//     unsupported in Firefox 128 or Safari 16.4), the Chromium margin box
//     check stays and the wording moves to "where the browser supports page
//     margin boxes";
//   - "black text on white" allows the light token values G248 forces
//     (--text #13212B, --bg #F5F7F8): text channels at most 48, background
//     channels at least 240, identical in the light and dark themes.
//
// Test data only: the accounts and the seeded store are synthetic.
import { expect, test } from '@playwright/test';

import { ROLE_ACCOUNTS, signInAs } from './helpers/sessions.js';
import { watchPage } from './helpers/dev-a11y-style.js';

const BASE_URL = 'http://localhost:5174';
const LIVE_TIMEOUT = 30000;
const FULL_POLICY = 'Contains a patient identifier; handle according to policy.';
const MASKED_POLICY = 'Patient identifier masked.';

test.describe.configure({ mode: 'serial' });

// ---------------------------------------------------------------------------
// Helpers

async function signedIn(browser, role) {
  const session = await signInAs(browser, role);
  session.watch.reset();
  return session;
}

function apiHeaders(user) {
  return { 'X-Groundline-Expected-User': user.id };
}

async function getData(session, path) {
  const res = await session.page.request.get(`${BASE_URL}${path}`, { headers: apiHeaders(session.user) });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data;
}

/** The first `count` records of the session's own evaluation list whose read carries content. */
async function readableRecords(session, count = 1) {
  const res = await session.page.request.get(`${BASE_URL}/api/evaluations?limit=50`, { headers: apiHeaders(session.user) });
  expect(res.status(), await res.text()).toBe(200);
  const rows = (await res.json()).data;
  const records = [];
  for (const row of rows) {
    const record = await getData(session, `/api/evaluations/${row.id}`);
    if (record.content && record.status !== 'draft') records.push(record);
    if (records.length === count) break;
  }
  expect(records.length, `${session.account.role} can read ${count} submitted record(s)`).toBe(count);
  return records;
}

async function goToHash(page, hash) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
}

function main(page) {
  return page.locator('#main-content');
}

function part(page, name) {
  return page.locator(`[data-print-section="${name}"]`);
}

/** Open the print view of `id` and wait until it has rendered its footer. */
async function openPrint(page, id) {
  await goToHash(page, `#/evaluations/${id}/print`);
  await expect(part(page, 'footer')).toBeVisible({ timeout: LIVE_TIMEOUT });
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function expectNoConsoleErrors(watch, { allow = [] } = {}) {
  expect(watch.consoleErrors.filter((m) => !allow.some((re) => re.test(m)))).toEqual([]);
}

async function withPrintMedia(page, run, { colorScheme } = {}) {
  await page.emulateMedia({ media: 'print', ...(colorScheme ? { colorScheme } : {}) });
  try {
    return await run();
  } finally {
    await page.emulateMedia({ media: 'screen', ...(colorScheme ? { colorScheme: 'light' } : {}) });
  }
}

/** Text and background colours of the view's text elements, as `[r, g, b]`, with the effective background. */
async function textColours(page) {
  return page.evaluate(() => {
    const parse = (value) => (value.match(/[\d.]+/g) ?? []).map(Number);
    const opaque = (value) => {
      const c = parse(value);
      return c.length >= 3 && (c.length < 4 || c[3] > 0);
    };
    const effectiveBackground = (el) => {
      for (let n = el; n; n = n.parentElement) {
        const bg = getComputedStyle(n).backgroundColor;
        if (opaque(bg)) return parse(bg).slice(0, 3);
      }
      return [255, 255, 255]; // a transparent page prints on white paper
    };
    const main = document.getElementById('main-content');
    return [...main.querySelectorAll('h1, h2, h3, p, td, th, li, dt, dd')]
      .filter((el) => (el.textContent ?? '').trim() !== '' && getComputedStyle(el).display !== 'none')
      .map((el) => ({ tag: el.tagName, text: el.textContent.trim().slice(0, 40), color: parse(getComputedStyle(el).color).slice(0, 3), background: effectiveBackground(el) }));
  });
}

// ---------------------------------------------------------------------------

let qaLeadRecords = [];

// @spec UI-PAGE-HEADER-015, UI-PAGE-HEADER-018, UI-PAGE-PRINT-002, UI-PAGE-PRINT-025
test('the QA Lead activates Print in the header, lands on the print view in the same tab without chrome, and Print calls window.print()', async ({ browser }) => {
  const lead = await signedIn(browser, 'qa_lead');
  const { context, page, watch } = lead;
  try {
    qaLeadRecords = await readableRecords(lead, 2);
    const [record] = qaLeadRecords;
    await goToHash(page, `#/evaluations/${record.id}`);
    await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toHaveText(record.id, { timeout: LIVE_TIMEOUT });

    const header = page.getByRole('main');
    const print = header.getByRole('button', { name: 'Print', exact: true }).or(header.getByRole('link', { name: 'Print', exact: true }));
    await expect(print.first()).toBeVisible();
    await print.first().click();

    await expect(page).toHaveURL(new RegExp(`#/evaluations/${escapeRegExp(record.id)}/print$`), { timeout: LIVE_TIMEOUT });
    await expect(part(page, 'footer')).toBeVisible({ timeout: LIVE_TIMEOUT });
    expect(context.pages(), 'the print view opened in the same tab').toHaveLength(1);
    await expect(part(page, 'header')).toContainText(record.id);

    // No navigation, top bar or banners.
    await expect(page.getByRole('banner')).toHaveCount(0);
    await expect(page.getByRole('navigation')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Skip to main content' })).toHaveCount(0);
    await expect(main(page).locator('[role="alert"]')).toHaveCount(0);

    await page.evaluate(() => {
      window.__printCalls = 0;
      window.print = () => {
        window.__printCalls += 1;
      };
    });
    await main(page).getByRole('button', { name: 'Print', exact: true }).click();
    expect(await page.evaluate(() => window.__printCalls)).toBe(1);
    await expect(page).toHaveURL(new RegExp(`#/evaluations/${escapeRegExp(record.id)}/print$`));

    // The way back (G250) returns to the evaluation page.
    await main(page).getByRole('link', { name: `Back to ${record.id}` }).click();
    await expect(page).toHaveURL(new RegExp(`#/evaluations/${escapeRegExp(record.id)}$`), { timeout: LIVE_TIMEOUT });
    await expect(page.getByRole('banner')).toBeVisible({ timeout: LIVE_TIMEOUT });

    expectNoConsoleErrors(watch);
  } finally {
    await context.close();
  }
});

// @spec UI-PAGE-PRINT-021, UI-PAGE-PRINT-023, UI-PAGE-PRINT-024, UI-PAGE-PRINT-018, UI-PAGE-PRINT-027, UI-DS-PAGE-013, UI-DS-PAGE-014, UI-DS-PAGE-015
test('under print media the view hides buttons, banners and the way back, keeps rows and headings together, numbers the pages and repeats the footer', async ({ browser }) => {
  const lead = await signedIn(browser, 'qa_lead');
  const { context, page, watch } = lead;
  try {
    const [record] = qaLeadRecords.length ? qaLeadRecords : await readableRecords(lead, 1);
    await openPrint(page, record.id);
    await expect(main(page).getByRole('button', { name: 'Print', exact: true })).toBeVisible();
    await expect(main(page).getByRole('link', { name: `Back to ${record.id}` })).toBeVisible();
    expect(await main(page).locator('tbody tr').count(), 'the rubric and SLA tables have rows').toBeGreaterThan(0);

    await withPrintMedia(page, async () => {
      await expect(main(page)).toBeVisible();
      for (const button of await page.getByRole('button').all()) await expect(button).toBeHidden();
      await expect(main(page).getByRole('link', { name: `Back to ${record.id}` })).toBeHidden();
      for (const banner of await page.locator('[role="alert"]').all()) await expect(banner).toBeHidden();
      for (const nav of await page.getByRole('navigation').all()) await expect(nav).toBeHidden();

      const breaks = await page.evaluate(() => {
        const main = document.getElementById('main-content');
        return {
          rows: [...main.querySelectorAll('tr')].map((tr) => getComputedStyle(tr).breakInside),
          headings: [...main.querySelectorAll('h2, h3')].map((h) => ({ text: h.textContent.trim(), breakAfter: getComputedStyle(h).breakAfter })),
        };
      });
      expect(breaks.rows.length).toBeGreaterThan(0);
      for (const value of breaks.rows) expect(value, 'a table row never splits across pages').toBe('avoid');
      expect(breaks.headings.length, 'the parts have section headings').toBeGreaterThan(0);
      for (const h of breaks.headings) expect(h.breakAfter, `"${h.text}" keeps with its content`).toMatch(/^avoid/);

      // The footer is printed on every page: shown, and repeated by fixed positioning in print.
      await expect(part(page, 'footer')).toBeVisible();
      expect(await part(page, 'footer').evaluate((el) => getComputedStyle(el).position)).toBe('fixed');
    });

    // Page numbers: a page margin box whose content counts pages.
    const css = await page.evaluate(() => {
      const texts = [];
      const walk = (rules) => {
        for (const rule of rules) {
          texts.push(rule.cssText);
          if (rule.cssRules) walk(rule.cssRules);
        }
      };
      for (const sheet of document.styleSheets) {
        try {
          walk(sheet.cssRules);
        } catch {
          // a cross-origin sheet (fonts) has no readable rules
        }
      }
      for (const style of document.querySelectorAll('style')) texts.push(style.textContent ?? '');
      return texts.join('\n');
    });
    expect(css).toMatch(/@page\b[^{]*\{[\s\S]*?@(?:top|bottom)-(?:left|center|right)(?:-corner)?\s*\{[^}]*counter\(\s*page\s*\)/);

    expectNoConsoleErrors(watch);
  } finally {
    await context.close();
  }
});

// @spec UI-PAGE-PRINT-022, UI-DS-PAGE-012
test('the print view prints black text on white in the dark theme, the same as in the light theme', async ({ browser }) => {
  const lead = await signedIn(browser, 'qa_lead');
  const { context, page, watch } = lead;
  try {
    const [record] = qaLeadRecords.length ? qaLeadRecords : await readableRecords(lead, 1);
    await openPrint(page, record.id);
    const light = await withPrintMedia(page, () => textColours(page));

    // The dark theme test build (UI-DS-THEME-017): the gate is opened by setting the attribute.
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    const darkScreen = await textColours(page);
    expect(darkScreen.some((t) => t.color.every((c) => c > 150)), 'the dark theme is applied on screen').toBe(true);

    const dark = await withPrintMedia(page, () => textColours(page), { colorScheme: 'dark' });
    expect(dark.length).toBeGreaterThan(0);
    for (const t of dark) {
      expect(Math.max(...t.color), `${t.tag} "${t.text}" text is black`).toBeLessThanOrEqual(48);
      expect(Math.min(...t.background), `${t.tag} "${t.text}" sits on white`).toBeGreaterThanOrEqual(240);
    }
    expect(dark.map((t) => t.color), 'the same text colours as the light theme print').toEqual(light.map((t) => t.color));
    expectNoConsoleErrors(watch);
  } finally {
    await context.close();
  }
});

// @spec UI-PAGE-PRINT-018, UI-PAGE-PRINT-019, UI-PAGE-PRINT-020, UI-PAGE-PRINT-011
test('the footer names the reader and the MRN line that matches the response, for a QA Lead and an Operational Personnel user', async ({ browser }) => {
  for (const role of ['qa_lead', 'ops_personnel']) {
    const session = await signedIn(browser, role);
    const { context, page, user, watch } = session;
    try {
      const [record] = await readableRecords(session, 1);
      await openPrint(page, record.id);
      const footer = part(page, 'footer');
      const printed = new RegExp(`Printed [A-Z][a-z]{2} \\d{1,2}, \\d{4}, \\d{1,2}:\\d{2} [AP]M [A-Z]{2,5} by ${escapeRegExp(user.name)}\\.`);
      await expect(footer, role).toContainText(printed);

      const full = typeof record.content.mrn === 'string' && record.content.mrn !== '';
      if (full) {
        await expect(footer, role).toContainText(FULL_POLICY);
        await expect(footer, role).not.toContainText(MASKED_POLICY);
        await expect(part(page, 'header'), `${role}: the full MRN as sent`).toContainText(record.content.mrn);
      } else {
        await expect(footer, role).toContainText(MASKED_POLICY);
        await expect(footer, role).not.toContainText(FULL_POLICY);
      }
      const text = (await footer.innerText()).replace(/\s+/g, ' ');
      expect(text.search(printed), `${role}: the printed line comes first`).toBeLessThan(text.indexOf(full ? FULL_POLICY : MASKED_POLICY));
      expectNoConsoleErrors(watch);
    } finally {
      await context.close();
    }
  }
});

// @spec UI-PAGE-PRINT-003, UI-PAGE-PRINT-001
test('a signed-out visit to the print view shows sign-in, keeps the route as next and opens the print view after sign-in', async ({ browser }) => {
  if (!qaLeadRecords.length) {
    const lead = await signedIn(browser, 'qa_lead');
    try {
      qaLeadRecords = await readableRecords(lead, 2);
    } finally {
      await lead.context.close();
    }
  }
  const [record] = qaLeadRecords;
  const context = await browser.newContext({ baseURL: BASE_URL, viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const watch = watchPage(page);
  try {
    const hash = `#/evaluations/${record.id}/print`;
    await page.goto(`/${hash}`);
    const email = page.getByLabel('Work email', { exact: true });
    await expect(email).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(page).toHaveURL(new RegExp(`${escapeRegExp(hash)}$`));
    await expect(part(page, 'footer')).toHaveCount(0);

    const account = ROLE_ACCOUNTS.qa_lead;
    await email.fill(account.email);
    await page.getByLabel('Password', { exact: true }).fill(account.password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();

    await expect(page).toHaveURL(new RegExp(`${escapeRegExp(hash)}$`), { timeout: LIVE_TIMEOUT });
    await expect(part(page, 'footer')).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(part(page, 'header')).toContainText(record.id);
    await expect(page.getByRole('banner')).toHaveCount(0);
    expectNoConsoleErrors(watch, { allow: [/status of 401/] });
  } finally {
    await context.close();
  }
});

// @spec UI-PAGE-PRINT-005
test('an expired session on the print view shows the re-authentication dialog, which is hidden from print output', async ({ browser }) => {
  const lead = await signedIn(browser, 'qa_lead');
  const { context, page, watch } = lead;
  try {
    const records = qaLeadRecords.length >= 2 ? qaLeadRecords : await readableRecords(lead, 2);
    await openPrint(page, records[0].id);

    // The session ends from the browser side; the next print view's record read meets 401.
    await context.clearCookies();
    await goToHash(page, `#/evaluations/${records[1].id}/print`);
    const dialog = page.getByRole('dialog').filter({ hasText: 'Sign in again' });
    await expect(dialog).toBeVisible({ timeout: LIVE_TIMEOUT });

    await withPrintMedia(page, async () => {
      await expect(dialog).toBeHidden();
    });
    await expect(dialog).toBeVisible();
    expectNoConsoleErrors(watch, { allow: [/status of 401/] });
  } finally {
    await context.close();
  }
});
