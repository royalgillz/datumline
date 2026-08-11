// The System health screen in the browser against the seeded store on port
// 5174 (build slice 10, sub-slice 10b, area B14; decisions G222, G237 and
// G240 in docs/research/slice10/decisions-10.md), as the Administrator:
//
//   1. The Overview's System health link (RPT-PAGE-020) opens #/admin/health
//      under the title "System health". The page shows the server and the
//      browser blocks labelled separately, the app version (UI-DS-BRAND-021,
//      the APP_VERSION the server also reports on GET /api/health), a Jobs
//      table with one row per job of GET /api/admin/health, and the
//      notifications block, each non-zero counter in warning tone
//      (NOTIF-HEALTH-005).
//   2. #/admin/health?job=sla.scan, the URL `routeFor` builds for a
//      `system_job_failing` notification (focus = the job name), scrolls to
//      the sla.scan row and highlights it (NOTIF-LINK-007's browser step,
//      G240; the server half is
//      tests/api/notifications/system-job-failing.test.js and the item link
//      is unit-tested in B12). A `job` value naming no job, such as `health`
//      (G237), opens the page top with no row highlighted and no warning.
//   3. Run now on the sla.scan row sends POST /api/jobs/sla.scan/actions/run
//      with `{}` and an Idempotency-Key, answered 200 `{ jobName }`; the run
//      record's lastFinishedAtIso moves on and the row shows it.
//
// A failing job cannot be produced in the seeded server (G240: no fault seam
// in production paths), so the failing state itself is unit-tested.
//
// Staged under tests/_pending/slice10/e2e/; the 10b pre-flight moves it to
// tests/e2e/ by removing the `_pending/slice10/` segment, so the imports
// below are relative to that final place.
//
// Store sharing: Run now on sla.scan at the frozen anchor sends only what
// NOTIF's ledger has not sent; see the note in missing-owner-flow.spec.js.
//
// Contract choices of the G222 administration design that the pre-flight may
// name differently are marked "pre-flight: name"; they follow
// tests/_pending/slice10/unit/admin/SystemHealthPage.test.jsx (h2 headings
// starting Server, Browser, Jobs and Notifications; the highlighted row
// carries `data-highlighted`; warning tone is a `status-warning` token class).
//
// Markers: NOTIF-LINK-007, NOTIF-HEALTH-005 and UI-DS-BRAND-021 are slice-10b
// specs (B12 owns their unit proof); RPT-PAGE-020 and DATA-JOB-016 are [x] and
// cited for the link's destination and the screen's Run now.
//
// Test data only.
import { expect, test } from '@playwright/test';

import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const PRODUCT = 'Groundline';
const LIVE_TIMEOUT = 30000;
const VIEWPORT = { width: 1280, height: 800 };
const COUNTERS = Object.freeze([
  ['noRecipientLast24h', /no recipient/i],
  ['staleEventsLast24h', /stale event/i],
  ['workClosedByReconcileLast24h', /closed by reconcil/i],
]);

test.describe.configure({ mode: 'serial' });

function main(page) {
  return page.getByRole('main');
}

function apiHeaders(user) {
  return { 'X-Groundline-Expected-User': user.id };
}

async function goToHash(page, hash) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
}

async function adminHealth(session) {
  const res = await session.page.request.get(`${BASE_URL}/api/admin/health`, { headers: apiHeaders(session.user) });
  expect(res.status(), await res.text()).toBe(200);
  return res.json();
}

async function jobRecord(session, name) {
  const res = await session.page.request.get(`${BASE_URL}/api/jobs`, { headers: apiHeaders(session.user) });
  expect(res.status()).toBe(200);
  return (await res.json()).data.find((run) => run.name === name);
}

// pre-flight: name (the blocks of G240)
function block(page, name) {
  return main(page)
    .locator('section, [data-slot="card"]')
    .filter({ has: page.getByRole('heading', { level: 2, name: new RegExp(`^${name}`) }) })
    .last();
}

function jobRow(page, name) {
  return block(page, 'Jobs').getByRole('row').filter({ hasText: name }).first();
}

async function openHealth(page, hash) {
  await goToHash(page, hash);
  await expect(page).toHaveTitle(`System health · ${PRODUCT}`, { timeout: LIVE_TIMEOUT });
  await expect(block(page, 'Jobs').getByRole('row').nth(1)).toBeVisible({ timeout: LIVE_TIMEOUT });
}

// @spec RPT-PAGE-020, UI-DS-BRAND-021, NOTIF-HEALTH-005, UI-ADMIN-HEALTH-001, UI-ADMIN-HEALTH-003
test('the Overview link opens System health with the server and browser blocks, the app version, every job and the notification counters', async ({ browser }, testInfo) => {
  const admin = await signInAs(browser, 'administrator', { path: '#/insights', viewport: VIEWPORT });
  const { page, watch } = admin;
  try {
    watch.reset();
    const link = main(page).getByRole('link', { name: 'System health' });
    await expect(link).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(link).toHaveAttribute('href', '#/admin/health');
    await link.click();
    await expect(page).toHaveTitle(`System health · ${PRODUCT}`, { timeout: LIVE_TIMEOUT });
    await expect(main(page).getByRole('heading', { level: 1 })).toHaveText('System health');
    await expect(main(page).getByText(/^Arrives in slice \d+/)).toHaveCount(0);

    // Server and browser blocks, labelled separately; the app version.
    const server = block(page, 'Server');
    const client = block(page, 'Browser');
    await expect(server).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(client).toBeVisible();
    const publicHealth = await (await page.request.get(`${BASE_URL}/api/health`)).json();
    expect(publicHealth.appVersion).toBeTruthy();
    await expect(main(page)).toContainText(publicHealth.appVersion);

    // One Jobs row per job of the panel.
    const panel = await adminHealth(admin);
    expect(panel.jobs.length).toBeGreaterThan(0);
    for (const job of panel.jobs) await expect(jobRow(page, job.name), `the ${job.name} row`).toBeVisible();

    // The notifications counters; a non-zero one is a warning.
    const notifications = block(page, 'Notifications');
    await expect(notifications).toBeVisible();
    for (const [key, label] of COUNTERS) {
      // noRecipientLast24h is { count, reasons } (notifications design, Health counters); the others are numbers.
      const raw = panel.notifications?.[key];
      const value = (raw !== null && typeof raw === 'object' ? raw.count : raw) ?? 0;
      // A counter is a tr or li, or a dt with its dd (the unit contract); read its text and tone.
      const counter = await notifications.evaluate(
        (root, source) => {
          const pattern = new RegExp(source, 'i');
          const rows = [...root.querySelectorAll('tr, li')].filter((el) => pattern.test(el.textContent ?? ''));
          let nodes = rows.length ? [rows.at(-1)] : [];
          if (!nodes.length) {
            const dt = [...root.querySelectorAll('dt')].find((el) => pattern.test(el.textContent ?? ''));
            if (dt) nodes = [dt, dt.nextElementSibling].filter(Boolean);
          }
          const all = nodes.flatMap((n) => [n, ...n.querySelectorAll('*')]);
          return {
            found: nodes.length > 0,
            text: nodes.map((n) => n.textContent ?? '').join(' '),
            warning: all.some((n) => /\bstatus-warning\b/.test(n.getAttribute('class') ?? '')),
          };
        },
        label.source,
      );
      expect(counter.found, `the ${key} counter`).toBe(true);
      expect(counter.text).toContain(String(value));
      expect(counter.warning, `${key} = ${value} in warning tone only when non-zero`).toBe(value > 0);
    }
    await page.screenshot({ path: testInfo.outputPath('system-health-administrator.png'), fullPage: true });
    expect(watch.consoleErrors).toEqual([]);
  } finally {
    await admin.context.close();
  }
});

// @spec NOTIF-LINK-007, UI-ADMIN-HEALTH-004, UI-ADMIN-HEALTH-005
test('#/admin/health?job=sla.scan scrolls to and highlights the sla.scan row, and a job value naming no job opens the page top with nothing highlighted', async ({ browser }) => {
  const admin = await signInAs(browser, 'administrator', { viewport: { width: 1280, height: 600 } });
  const { page, watch } = admin;
  try {
    watch.reset();
    await openHealth(page, '#/admin/health?job=sla.scan');
    const row = jobRow(page, 'sla.scan');
    await expect(row).toHaveAttribute('data-highlighted', /.*/, { timeout: LIVE_TIMEOUT });
    await expect(row).toBeInViewport();
    await expect(main(page).locator('[data-highlighted]')).toHaveCount(1);

    await openHealth(page, '#/admin/health?job=health');
    await expect(main(page).locator('[data-highlighted]')).toHaveCount(0);
    await expect(main(page).getByRole('alert')).toHaveCount(0);
    expect(await page.evaluate(() => document.scrollingElement.scrollTop)).toBe(0);
    expect(watch.consoleErrors).toEqual([]);
  } finally {
    await admin.context.close();
  }
});

// @irreversible: Run now writes a job run and its audit event, which later audit and health checks would see, so it runs in chromium-last (DATA-SEAM-021).
// @spec DATA-JOB-016, UI-ADMIN-HEALTH-002
test('Run now on sla.scan starts a run and the row shows its finish', { tag: '@irreversible' }, async ({ browser }) => {
  const admin = await signInAs(browser, 'administrator', { viewport: VIEWPORT });
  const { page, watch } = admin;
  try {
    watch.reset();
    const before = await jobRecord(admin, 'sla.scan');
    expect(before).toBeTruthy();
    await openHealth(page, '#/admin/health?job=sla.scan');
    const row = jobRow(page, 'sla.scan');
    const sent = page.waitForResponse((res) => res.request().method() === 'POST' && new URL(res.url()).pathname === '/api/jobs/sla.scan/actions/run');
    // pre-flight: name (the row's Run now button)
    await row.getByRole('button', { name: /^Run now/ }).click();
    const res = await sent;
    expect(res.status(), await res.text()).toBe(200);
    expect(res.request().postDataJSON()).toEqual({});
    expect(res.request().headers()['idempotency-key']).toBeTruthy();
    expect((await res.json()).data).toEqual({ jobName: 'sla.scan' });

    let after;
    await expect
      .poll(
        async () => {
          after = await jobRecord(admin, 'sla.scan');
          return after.runs;
        },
        { timeout: LIVE_TIMEOUT },
      )
      .toBeGreaterThan(before.runs);
    await expect.poll(async () => (await jobRecord(admin, 'sla.scan')).lastFinishedAtIso, { timeout: LIVE_TIMEOUT }).toBeTruthy();
    after = await jobRecord(admin, 'sla.scan');
    // The row shows the new finish as a <time dateTime>, once the page has refetched.
    await expect(row.locator(`time[datetime="${after.lastFinishedAtIso}"]`)).toBeVisible({ timeout: LIVE_TIMEOUT });
    expect(watch.consoleErrors).toEqual([]);
  } finally {
    await admin.context.close();
  }
});
