// Browser scenarios for the evaluation lists against the seeded store on port
// 5174 (sub-slice 3d, area D4): All Evaluations, My evaluations and My
// coaching for all six roles with their titles, default columns, profile
// links and no export control for a QAS or Operational Personnel; the
// pipeline table view; cursor paging, sorting and a reload in the browser;
// cards below 768 px; and, through the API and two role sessions, the
// Operational Personnel visibility rules of My coaching: a QA Lead reassigns
// coaching and the row leaves the open My coaching page, an Administrator
// reopens an accepted evaluation and it leaves Completed until a later
// accepted closure brings it back.
//
// Staged under tests/_pending/e2e/; the 3d pre-flight moves it unchanged to
// tests/e2e/, so the imports below are relative to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// Groundline server and Vite on 5174 with the clock frozen at the seed anchor
// 2026-10-08T16:00:00.000Z (decision G26). The seeded HAVEN store holds
// evaluations assigned to the one seeded Operational Personnel user
// (operations@test.local) and closed evaluations whose accepted coaching
// response that user submitted. Record IDs are read from the API at run
// time, never assumed.
//
// These scenarios change the shared store (a second Operational Personnel
// user is created, one evaluation's coaching stage is reassigned, one closed
// evaluation is reopened and taken through coaching to a new accepted
// closure), so they run in order in one worker and the store is reseeded by
// the next Playwright webServer start.
//
// `signInAs(browser, roleKey, { path, viewport })` (tests/e2e/helpers/
// sessions.js, area B2) returns { context, page, account, user, watch } for a
// new browser context signed in with the START-HERE.txt account of that role.
//
// Expected behavior comes from the work-queues design (Table View and List
// Conventions, My coaching, Evaluation columns, `DataTable` contract, Export),
// the reporting design (All Evaluations List), the evaluation-workflow design
// (Visibility: the two Operational Personnel rules, Lifecycle and actions),
// the master-data design (current Care Navigator names in lists) and decision
// G49 of docs/research/slice3/decisions-3.md. Test data only.
import { expect, test } from '@playwright/test';

import { signInAs as signInThroughForm } from './helpers/sessions.js';
import { revealNavLink } from './helpers/shell.js';

/** Sign in, then count console errors from the signed-in page on: the signed-out session check before sign-in answers 401, which the browser logs. */
async function signInAs(...args) {
  const session = await signInThroughForm(...args);
  session.watch.reset();
  return session;
}

const ROLE_KEYS = ['qas', 'qa_lead', 'ops_personnel', 'ops_lead', 'program_director', 'administrator'];
const LEAD_ROLES = new Set(['qa_lead', 'ops_lead', 'program_director', 'administrator']);
const LIST_TITLES = Object.freeze({
  qas: 'My evaluations',
  ops_personnel: 'My coaching',
  qa_lead: 'Evaluations',
  ops_lead: 'Evaluations',
  program_director: 'Evaluations',
  administrator: 'Evaluations',
});
const DEFAULT_HEADERS = ['ID', 'Care Navigator', 'Program', 'Status', 'Classification', 'Score', 'Flags', 'SLA', 'Encounter', 'Updated'];
const HIDDEN_HEADERS = ['MRN', 'QAS', 'Operations assignee'];
const ACTIVE_STATUSES = 'assigned_ops,coaching_delivered';
const BASE_URL = 'http://localhost:5174';
const LIVE_TIMEOUT = 30000;
// The whole default column set shows from a 1600 px viewport (work-queues
// design, Evaluation columns, "Columns by viewport width"); narrower widths
// are covered by evaluation-table-fit.spec.js.
const FULL_COLUMNS_VIEWPORT = Object.freeze({ width: 1600, height: 900 });

test.describe.configure({ mode: 'serial' });

// ---------------------------------------------------------------------------
// API helpers (each call carries the session's cookies through page.request)

function readHeaders(session) {
  return { 'X-Groundline-Expected-User': session.user.id };
}

async function apiGet(session, path) {
  return session.page.request.get(`${BASE_URL}${path}`, { headers: readHeaders(session) });
}

async function apiPost(session, path, data) {
  return session.page.request.post(`${BASE_URL}${path}`, {
    headers: {
      Origin: BASE_URL,
      'Content-Type': 'application/json',
      'Idempotency-Key': crypto.randomUUID(),
      ...readHeaders(session),
    },
    data,
  });
}

async function readEvaluation(session, id) {
  const res = await apiGet(session, `/api/evaluations/${id}`);
  expect(res.status(), `${session.account.role} reads ${id}`).toBe(200);
  return (await res.json()).data;
}

/** Run a record action and return the updated record. */
async function act(session, id, name, body) {
  const res = await apiPost(session, `/api/evaluations/${id}/actions/${name}`, body);
  expect(res.status(), `${session.account.role} ${name} ${id}: ${await res.text()}`).toBeLessThan(300);
  return (await res.json()).data;
}

/** Every row of GET /api/evaluations for `query`, following nextCursor. */
async function listAll(session, query = {}) {
  const rows = [];
  let cursor = null;
  do {
    const params = new URLSearchParams({ ...query, limit: '100', ...(cursor ? { cursor } : {}) });
    const res = await apiGet(session, `/api/evaluations?${params}`);
    expect(res.status(), `list ${params}`).toBe(200);
    const body = await res.json();
    rows.push(...body.data);
    cursor = body.meta.nextCursor;
  } while (cursor);
  return rows;
}

/** Full records for `ids`, ten reads at a time. */
async function readMany(session, ids) {
  const records = [];
  for (let i = 0; i < ids.length; i += 10) {
    records.push(...(await Promise.all(ids.slice(i, i + 10).map((id) => readEvaluation(session, id)))));
  }
  return records;
}

// ---------------------------------------------------------------------------
// Page helpers

function main(page) {
  return page.locator('#main-content');
}

function group(page, name) {
  return main(page)
    .locator('section')
    .filter({ has: page.getByRole('heading', { level: 2, name }) });
}

async function openList(page, hash = '#/evaluations') {
  await page.evaluate((target) => {
    window.location.hash = target;
  }, hash);
  await expect(main(page).getByRole('heading', { level: 1 })).toBeVisible({ timeout: LIVE_TIMEOUT });
}

function footer(page, scope = main(page)) {
  return scope.getByText(/^\s*Rows \d+ to \d+ of \d+\s*$/).first();
}

function hashParams(page) {
  return new URLSearchParams(new URL(page.url()).hash.split('?')[1] ?? '');
}

async function closeAll(sessions) {
  for (const session of sessions) await session.context.close();
}

// ---------------------------------------------------------------------------

// @spec UI-WORK-TABLE-001, UI-WORK-TABLE-002, UI-WORK-TABLE-003, UI-WORK-TABLE-004, UI-WORK-TABLE-006, UI-WORK-TABLE-007, UI-WORK-TABLE-008, UI-WORK-TABLE-009, UI-WORK-EXPORT-006
// @spec RPT-LIST-001, RPT-LIST-004, RPT-LIST-005, UI-NAV-MENU-012, UI-NAV-MENU-013, IAM-VIS-042
test('every role opens its evaluation list with its title, columns and links, and no export for a QAS or Operational Personnel', async ({ browser }) => {
  for (const role of ROLE_KEYS) {
    const session = await signInAs(browser, role, { viewport: FULL_COLUMNS_VIEWPORT });
    const { page, watch } = session;
    try {
      const title = LIST_TITLES[role];
      const primary = page.getByRole('navigation', { name: 'Primary' });
      await (await revealNavLink(primary, title)).click();
      await expect(page).toHaveURL(/#\/evaluations$/, { timeout: LIVE_TIMEOUT });
      await expect(main(page).getByRole('heading', { level: 1 })).toHaveText(title, { timeout: LIVE_TIMEOUT });

      const tables = main(page).locator('[data-slot="data-table"] table');
      await expect(tables.first()).toBeVisible({ timeout: LIVE_TIMEOUT });
      if (role === 'ops_personnel') {
        await expect(group(page, 'Active')).toHaveCount(1);
        await expect(group(page, 'Completed')).toHaveCount(1);
        await expect(group(page, 'Completed').locator('table')).toBeVisible({ timeout: LIVE_TIMEOUT });
      }

      const table = tables.first();
      for (const label of DEFAULT_HEADERS) {
        await expect(table.getByRole('columnheader', { name: new RegExp(`^${label}\\b`) }), `${role} ${label}`).toHaveCount(1);
      }
      await expect(table.getByRole('columnheader', { name: /^Owner\b/ }), `${role} Owner`).toHaveCount(LEAD_ROLES.has(role) ? 1 : 0);
      for (const label of HIDDEN_HEADERS) {
        await expect(table.getByRole('columnheader', { name: new RegExp(`^${label}$`) }), `${role} ${label}`).toHaveCount(0);
      }
      await expect(table.locator('tbody tr').first()).toBeVisible({ timeout: LIVE_TIMEOUT });

      const profileLinks = main(page).locator('table a[href*="#/care-navigators/"]');
      if (role === 'qas') await expect(profileLinks).toHaveCount(0);
      // The links come with the Care Navigator directory, which may land after the first rows under load.
      else await expect.poll(() => profileLinks.count(), { timeout: LIVE_TIMEOUT, message: `${role} profile links` }).toBeGreaterThan(0);

      if (!LEAD_ROLES.has(role)) {
        for (const kind of ['button', 'link', 'menuitem']) {
          await expect(page.getByRole(kind, { name: /export/i }), `${role} ${kind}`).toHaveCount(0);
        }
        await expect(main(page).getByText(/Export CSV/i)).toHaveCount(0);
      }
      expect(watch.consoleErrors, `${role} console errors`).toEqual([]);
    } finally {
      await closeAll([session]);
    }
  }
});

// @spec MDATA-READ-028, UI-WORK-TABLE-009
test('the QA Lead list shows each Care Navigator by the current name, linked to the profile', async ({ browser }) => {
  const lead = await signInAs(browser, 'qa_lead', { path: '#/evaluations' });
  try {
    const links = main(lead.page).locator('table a[href*="#/care-navigators/"]');
    await expect(links.first()).toBeVisible({ timeout: LIVE_TIMEOUT });
    const count = Math.min(await links.count(), 5);
    for (let i = 0; i < count; i += 1) {
      const link = links.nth(i);
      const id = (await link.getAttribute('href')).split('#/care-navigators/')[1];
      const res = await apiGet(lead, `/api/care-navigators/${id}`);
      expect(res.status(), id).toBe(200);
      const current = (await res.json()).data.name;
      await expect(link).toHaveText(current);
    }
    expect(lead.watch.consoleErrors).toEqual([]);
  } finally {
    await closeAll([lead]);
  }
});

// @spec UI-WORK-TABLE-001
test('the QA Lead pipeline table view renders the shared DataTable', async ({ browser }) => {
  const lead = await signInAs(browser, 'qa_lead', { path: '#/pipeline?view=table' });
  try {
    const table = main(lead.page).locator('[data-slot="data-table"] table');
    await expect(table).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(table.getByRole('columnheader', { name: /^ID\b/ })).toHaveCount(1);
    await expect(table.locator('tbody tr a[href*="#/evaluations/EV-"]').first()).toBeVisible({ timeout: LIVE_TIMEOUT });
    expect(lead.watch.consoleErrors).toEqual([]);
  } finally {
    await closeAll([lead]);
  }
});

// @spec UI-WORK-TABLE-010, UI-WORK-TABLE-012, UI-WORK-TABLE-013, UI-WORK-TABLE-014, UI-WORK-TABLE-015, UI-WORK-TABLE-016, UI-WORK-TABLE-025
test('the Administrator pages All Evaluations with Previous and Next, and a reload sends Previous to the first page', async ({ browser }) => {
  const admin = await signInAs(browser, 'administrator', { path: '#/evaluations' });
  const { page } = admin;
  try {
    const first = await apiGet(admin, '/api/evaluations?limit=25');
    expect(first.status()).toBe(200);
    const total = (await first.json()).meta.total;
    expect(total, 'the seeded store holds more than two pages').toBeGreaterThan(50);

    const table = main(page).locator('[data-slot="data-table"] table');
    await expect(table.locator('tbody tr')).toHaveCount(25, { timeout: LIVE_TIMEOUT });
    await expect(footer(page)).toHaveText(new RegExp(`Rows 1 to 25 of ${total}`));
    const previous = main(page).getByRole('button', { name: /^Previous\b/ });
    const next = main(page).getByRole('button', { name: /^Next\b/ });
    await expect(previous).toBeDisabled();
    await expect(main(page).getByRole('button', { name: /^(Page\s*)?\d+$/ })).toHaveCount(0);

    await next.click();
    await expect(footer(page)).toHaveText(new RegExp(`Rows 26 to 50 of ${total}`), { timeout: LIVE_TIMEOUT });
    expect(hashParams(page).get('cursor')).toBeTruthy();
    const secondCursor = hashParams(page).get('cursor');

    await next.click();
    await expect(footer(page)).toHaveText(new RegExp(`Rows 51 to ${Math.min(75, total)} of ${total}`), { timeout: LIVE_TIMEOUT });
    expect(JSON.stringify(await page.evaluate(() => window.history.state))).toContain(secondCursor);

    await previous.click();
    await expect(footer(page)).toHaveText(new RegExp(`Rows 26 to 50 of ${total}`), { timeout: LIVE_TIMEOUT });
    expect(hashParams(page).get('cursor')).toBe(secondCursor);

    // A reload keeps the cursor in the URL; Previous then returns to the first page.
    await page.reload();
    await expect(table.locator('tbody tr').first()).toBeVisible({ timeout: LIVE_TIMEOUT });
    expect(hashParams(page).get('cursor')).toBe(secondCursor);
    await expect(previous).toBeEnabled();
    await previous.click();
    await expect(footer(page)).toHaveText(new RegExp(`Rows 1 to 25 of ${total}`), { timeout: LIVE_TIMEOUT });
    expect(hashParams(page).has('cursor')).toBe(false);
    expect(admin.watch.consoleErrors).toEqual([]);
  } finally {
    await closeAll([admin]);
  }
});

// @spec UI-WORK-TABLE-017, UI-WORK-TABLE-018, UI-WORK-TABLE-019, UI-DS-A11Y-003, UI-DS-A11Y-004
test('the Administrator sorts on the server from a header button, back to the first page', async ({ browser }) => {
  const admin = await signInAs(browser, 'administrator', { path: '#/evaluations', viewport: FULL_COLUMNS_VIEWPORT });
  const { page } = admin;
  try {
    const table = main(page).locator('[data-slot="data-table"] table');
    await expect(table.locator('tbody tr').first()).toBeVisible({ timeout: LIVE_TIMEOUT });
    const headers = table.locator('thead th');
    const count = await headers.count();
    for (let i = 0; i < count; i += 1) expect(await headers.nth(i).getAttribute('scope')).toBe('col');

    await main(page).getByRole('button', { name: /^Next\b/ }).click();
    await expect.poll(() => hashParams(page).get('cursor'), { timeout: LIVE_TIMEOUT }).toBeTruthy();

    const updated = table.getByRole('columnheader', { name: /^Updated\b/ });
    const listResponse = page.waitForResponse((res) => new URL(res.url()).pathname === '/api/evaluations' && new URL(res.url()).searchParams.has('sort'));
    await updated.getByRole('button').click();
    const sent = new URL((await listResponse).url()).searchParams;
    expect(sent.get('sort')).toMatch(/^-?updatedAtIso$/);
    expect(sent.has('cursor')).toBe(false);
    await expect.poll(() => hashParams(page).get('sort')).toBe(sent.get('sort'));
    expect(hashParams(page).has('cursor')).toBe(false);
    await expect(updated).toHaveAttribute('aria-sort', sent.get('sort').startsWith('-') ? 'descending' : 'ascending');
    await expect(footer(page)).toHaveText(/^\s*Rows 1 to 25 of \d+\s*$/, { timeout: LIVE_TIMEOUT });
    expect(admin.watch.consoleErrors).toEqual([]);
  } finally {
    await closeAll([admin]);
  }
});

// @spec UI-WORK-TABLE-024
test('below 768 px the QA Lead list shows cards instead of a table', async ({ browser }) => {
  const lead = await signInAs(browser, 'qa_lead', { path: '#/evaluations', viewport: { width: 600, height: 900 } });
  try {
    const root = main(lead.page).locator('[data-slot="data-table"]').first();
    await expect(root.locator('a[href*="#/evaluations/EV-"]').first()).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(root.locator('table')).toHaveCount(0);
    const overflow = await lead.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, 'no horizontal page scroll').toBeLessThanOrEqual(0);
    expect(lead.watch.consoleErrors).toEqual([]);
  } finally {
    await closeAll([lead]);
  }
});

// @spec UI-WORK-TABLE-027, UI-WORK-TABLE-028, UI-WORK-TABLE-029
test('the server returns to Operational Personnel exactly their current assignments and their accepted closed coaching, read-only', async ({ browser }) => {
  const ops = await signInAs(browser, 'ops_personnel');
  const admin = await signInAs(browser, 'administrator');
  try {
    const opsId = ops.user.id;

    // Active: assigned_ops and coaching_delivered while assignedOpsUserId is the caller.
    const active = await listAll(ops, { status: ACTIVE_STATUSES });
    expect(active.length, 'the seed assigns coaching to the Operational Personnel user').toBeGreaterThan(0);
    for (const row of active) {
      expect(['assigned_ops', 'coaching_delivered'], row.id).toContain(row.status);
      expect(row.assignedOpsUserId, row.id).toBe(opsId);
    }
    const allActive = await listAll(admin, { status: ACTIVE_STATUSES });
    const expectedActive = allActive.filter((row) => row.assignedOpsUserId === opsId).map((row) => row.id).sort();
    expect(active.map((row) => row.id).sort()).toEqual(expectedActive);

    // Completed: closed with coaching_accepted on the caller's accepted response, and nothing else.
    const completed = await listAll(ops, { status: 'closed' });
    expect(completed.length, 'the seed holds accepted coaching by the Operational Personnel user').toBeGreaterThan(0);
    const allClosed = await listAll(admin, { status: 'closed' });
    const closedRecords = await readMany(admin, allClosed.map((row) => row.id));
    const expectedCompleted = closedRecords
      .filter((record) => record.closure?.kind === 'coaching_accepted' && record.coachingResponse?.submittedByUserId === opsId)
      .map((record) => record.id)
      .sort();
    expect(completed.map((row) => row.id).sort()).toEqual(expectedCompleted);

    // Read-only: an empty allowedActions in the list and on the record.
    for (const row of completed) expect(row.allowedActions, row.id).toEqual([]);
    for (const record of await readMany(ops, completed.slice(0, 5).map((row) => row.id))) {
      expect(record.allowedActions, record.id).toEqual([]);
    }

    // No other status reaches the caller at all.
    for (const status of ['draft', 'submitted', 'returned']) {
      expect(await listAll(ops, { status }), status).toEqual([]);
    }
  } finally {
    await closeAll([ops, admin]);
  }
});

// @irreversible: the user it adds stays in the directory, so it runs in chromium-last after every other browser test.
// @spec UI-WORK-TABLE-030, UI-WORK-TABLE-031, UI-WORK-TABLE-035
test('when the QA Lead reassigns coaching to another user, the row leaves the open My coaching page and the record is no longer returned', { tag: '@irreversible' }, async ({ browser }) => {
  const ops = await signInAs(browser, 'ops_personnel', { path: '#/evaluations' });
  const lead = await signInAs(browser, 'qa_lead');
  const admin = await signInAs(browser, 'administrator');
  try {
    const opsId = ops.user.id;
    const activeGroup = group(ops.page, 'Active');
    const targetLink = activeGroup.locator('tbody a[href*="#/evaluations/EV-"]').first();
    await expect(targetLink).toBeVisible({ timeout: LIVE_TIMEOUT });

    // A second Operational Personnel user in HAVEN to take the stage.
    const created = await apiPost(admin, '/api/users', {
      name: 'Test Ops Personnel Two',
      email: `ops-two-${Date.now()}@test.local`,
      role: 'ops_personnel',
      programCodes: ['HAVEN'],
    });
    expect(created.status(), await created.text()).toBe(201);
    const otherId = (await created.json()).data.id;

    // An assigned_ops evaluation shown in the Active group.
    const shown = await activeGroup.locator('tbody a[href*="#/evaluations/EV-"]').allTextContents();
    const assigned = (await listAll(ops, { status: 'assigned_ops' })).map((row) => row.id);
    const targetId = shown.map((text) => text.trim()).find((id) => assigned.includes(id));
    expect(targetId, 'an assigned_ops row on the first page of Active').toBeTruthy();
    const targetRow = activeGroup.getByRole('link', { name: targetId, exact: true });
    await expect(targetRow).toBeVisible();

    const record = await readEvaluation(lead, targetId);
    expect(record.activeAttempt?.stageType).toBe('ops_coaching');
    await act(lead, targetId, 'reassignSlaOwner', {
      baseVersion: record.version,
      attemptId: record.activeAttempt.attemptId,
      newOwner: { ownerKind: 'user', ownerUserId: otherId },
      reason: 'Balancing the coaching workload across the team.',
    });

    // The open page drops the row on the group's next refetch.
    await expect(targetRow).toHaveCount(0, { timeout: LIVE_TIMEOUT });

    // The server no longer returns it to the previous assignee, in a list or a read.
    expect((await listAll(ops, { status: ACTIVE_STATUSES })).map((row) => row.id)).not.toContain(targetId);
    expect((await apiGet(ops, `/api/evaluations/${targetId}`)).status()).toBe(404);

    // Assignment history alone grants nothing: the user is still in opsAssigneeUserIds.
    const after = await readEvaluation(admin, targetId);
    expect(after.assignedOpsUserId).toBe(otherId);
    expect(after.opsAssigneeUserIds).toContain(opsId);
    expect(ops.watch.consoleErrors).toEqual([]);
  } finally {
    await closeAll([ops, lead, admin]);
  }
});

// @spec UI-WORK-TABLE-032, UI-WORK-TABLE-031, UI-WORK-TABLE-029, UI-WORK-TABLE-035
test('an Administrator reopening accepted coaching removes it from Completed until a later accepted closure of the same user returns it', async ({ browser }) => {
  const ops = await signInAs(browser, 'ops_personnel', { path: '#/evaluations' });
  const lead = await signInAs(browser, 'qa_lead');
  const admin = await signInAs(browser, 'administrator');
  try {
    const opsId = ops.user.id;
    const completedGroup = group(ops.page, 'Completed');
    const firstLink = completedGroup.locator('tbody a[href*="#/evaluations/EV-"]').first();
    await expect(firstLink).toBeVisible({ timeout: LIVE_TIMEOUT });
    const targetId = (await firstLink.textContent()).trim();
    const targetRow = completedGroup.getByRole('link', { name: targetId, exact: true });

    // Reopen to QA Lead Review.
    const closed = await readEvaluation(admin, targetId);
    expect(closed.status).toBe('closed');
    expect(closed.closure.kind).toBe('coaching_accepted');
    expect(closed.coachingResponse.submittedByUserId).toBe(opsId);
    await act(admin, targetId, 'adminReopen', {
      baseVersion: closed.version,
      destination: 'qa_lead_review',
      reason: 'Reopened to recheck the coaching outcome.',
    });

    await expect(targetRow).toHaveCount(0, { timeout: LIVE_TIMEOUT });
    expect((await listAll(ops, { status: 'closed' })).map((row) => row.id)).not.toContain(targetId);
    expect((await apiGet(ops, `/api/evaluations/${targetId}`)).status()).toBe(404);

    // Back through Ops Coaching to a new accepted closure on the same user's response.
    const reviewing = await readEvaluation(lead, targetId);
    expect(reviewing.status).toBe('submitted');
    await act(lead, targetId, 'assignToOperations', {
      baseVersion: reviewing.version,
      assignedOpsUserId: opsId,
      instructions: 'Review the call opening with the Care Navigator again.',
    });
    const assigned = await readEvaluation(ops, targetId);
    expect(assigned.status).toBe('assigned_ops');
    await act(ops, targetId, 'submitCoaching', {
      baseVersion: assigned.version,
      notes: 'Walked through the call opening with the Care Navigator.',
      correctiveAction: 'Confirm the caller identity before discussing the care plan.',
      coachingDeliveredDate: '2026-10-08',
    });
    const delivered = await readEvaluation(lead, targetId);
    expect(delivered.status).toBe('coaching_delivered');
    await act(lead, targetId, 'acceptCoaching', { baseVersion: delivered.version });

    // Returned again, read-only.
    expect((await listAll(ops, { status: 'closed' })).map((row) => row.id)).toContain(targetId);
    const reread = await readEvaluation(ops, targetId);
    expect(reread.status).toBe('closed');
    expect(reread.closure.kind).toBe('coaching_accepted');
    expect(reread.allowedActions).toEqual([]);
    expect(ops.watch.consoleErrors).toEqual([]);
  } finally {
    await closeAll([ops, lead, admin]);
  }
});
