// The evaluation list filter bar, its URL state and the MRN filter in
// Chromium against the seeded Groundline store on port 5174 (sub-slice 3d,
// area D5; work-queues design, Filter Chips and URL State; shell-and-
// navigation design, Router context and URL state).
//
// Scenarios:
//   - the Program Director filters All Evaluations by program and score
//     classification through "+ Filter": the hash carries programCode and
//     scoreClassification, every row matches both filters, the result count
//     equals the list query's meta.total, and a reload keeps the filter;
//   - several values of one parameter combine with OR, parameters with AND
//     (checked through the list query the page uses);
//   - an invalid URL parameter is dropped from the list request and shown as
//     a warning chip, with no failed request and no console error;
//   - the opsAssigneeUserId chip says "ever assigned" and the parameter
//     reaches the list request;
//   - the QA Lead filters by an exact MRN: the list shows that evaluation,
//     the MRN never reaches the address bar, history state or storage, it
//     travels in the list request, and a reload drops it with a notice;
//   - the pipeline opens as a board at 1280 px without view, and view=table
//     selects the table.
//
// The evaluation and its MRN are read from the disposable e2e store
// (.e2e-store/data.json, written by the webServer command of
// playwright.config.js). Roles sign in through helpers/sessions.js, each in a
// context of its own.
//
// Staged under tests/_pending/e2e/; the 3d pre-flight moves it unchanged to
// tests/e2e/ (imports below are relative to that location). Test data only:
// the seeded store, its names and MRNs are synthetic.
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { normalizeMrn } from '../../src/domain/masking.js';
import { REPO_ROOT } from './helpers/dev-a11y-style.js';
import { currentUser, expectShell, signInAs as signInThroughForm } from './helpers/sessions.js';

/** Sign in, then count console errors from the signed-in page on: the signed-out session check before sign-in answers 401, which the browser logs. */
async function signInAs(...args) {
  const session = await signInThroughForm(...args);
  session.watch.reset();
  return session;
}

const LIST_PATH = '/api/evaluations';
const MRN_NOTICE = 'The MRN filter is not kept after a reload';

function readStore() {
  return JSON.parse(readFileSync(path.join(REPO_ROOT, '.e2e-store', 'data.json'), 'utf8'));
}

/** A closed HAVEN evaluation with an MRN of 8 or more characters that no other evaluation shares. */
function pickMrnEvaluation() {
  const evaluations = readStore().evaluations;
  const sameMrn = (mrn) => evaluations.filter((e) => e.content?.mrn && normalizeMrn(e.content.mrn) === normalizeMrn(mrn)).length;
  const found = evaluations.find(
    (e) => e.status === 'closed' && !e.deleted && e.programCode === 'HAVEN' && e.content?.mrn && normalizeMrn(e.content.mrn).length >= 8 && sameMrn(e.content.mrn) === 1,
  );
  expect(found, 'a closed HAVEN evaluation with a unique MRN in the e2e store').toBeTruthy();
  return { id: found.id, mrn: found.content.mrn, digits: normalizeMrn(found.content.mrn).slice(-6) };
}

/** An Operational Personnel user of the seeded store. */
function pickOpsUser() {
  const user = readStore().users.find((u) => u.role === 'ops_personnel');
  expect(user, 'an Operational Personnel user in the e2e store').toBeTruthy();
  return user;
}

/** Every GET to the evaluation list: its query as a plain object, and the response status. */
function watchListRequests(page) {
  const seen = [];
  page.on('response', (response) => {
    const request = response.request();
    const url = new URL(request.url());
    if (request.method() === 'GET' && url.pathname === LIST_PATH) {
      seen.push({ query: Object.fromEntries(url.searchParams), status: response.status(), url: request.url() });
    }
  });
  return seen;
}

/** The query of the page's current hash. */
function hashQuery(page) {
  const hash = new URL(page.url()).hash;
  const mark = hash.indexOf('?');
  return mark < 0 ? {} : Object.fromEntries(new URLSearchParams(hash.slice(mark + 1)));
}

function storageDump(page) {
  return page.evaluate(() => {
    const parts = [];
    for (const store of [window.localStorage, window.sessionStorage]) {
      for (let i = 0; i < store.length; i += 1) {
        const key = store.key(i);
        parts.push(key, store.getItem(key));
      }
    }
    return parts.join('\n');
  });
}

async function goToHash(page, hash) {
  await page.evaluate((next) => {
    window.location.hash = next;
  }, hash);
  await expectShell(page);
}

/** A field entry, value or editor control: menu item, option, checkbox, radio or button. */
function control(page, name, roles) {
  let locator = page.getByRole(roles[0], { name });
  for (const role of roles.slice(1)) locator = locator.or(page.getByRole(role, { name }));
  return locator.first();
}

async function applyIfOffered(page) {
  const apply = page.getByRole('dialog').getByRole('button', { name: /^apply$/i });
  if (await apply.count()) await apply.first().click();
}

/** "+ Filter", choose the field, tick each value, apply. */
async function addFilter(page, fieldName, valueNames) {
  await page.getByRole('main').getByRole('button', { name: /^\+\s*Filter$/ }).click();
  await control(page, fieldName, ['menuitem', 'option', 'button']).click();
  for (const valueName of valueNames) await control(page, valueName, ['checkbox', 'menuitemcheckbox', 'option', 'radio']).click();
  await applyIfOffered(page);
}

function listTable(page) {
  return page.getByRole('main').getByRole('table').first();
}

/** The text of one column for every body row of the list table. */
async function columnTexts(page, header) {
  const table = listTable(page);
  await expect(table).toBeVisible({ timeout: 30000 });
  const headers = (await table.getByRole('columnheader').allInnerTexts()).map((h) => h.trim());
  const index = headers.findIndex((h) => h.toLowerCase().startsWith(header.toLowerCase()));
  expect(index, `a ${header} column in ${headers.join(', ')}`).toBeGreaterThanOrEqual(0);
  const rows = table.locator('tbody tr');
  const texts = [];
  for (let i = 0; i < (await rows.count()); i += 1) texts.push((await rows.nth(i).locator('th, td').nth(index).innerText()).trim());
  return texts;
}

/** meta.total of a list query made with the page's own session (and its expected-user header, IAM-PIPE-013). */
async function listTotal(page, query) {
  const { id } = await currentUser(page);
  const res = await page.request.get(`${LIST_PATH}?${new URLSearchParams({ ...query, limit: '1' })}`, { headers: { 'X-Groundline-Expected-User': id } });
  expect(res.status()).toBe(200);
  return (await res.json()).meta.total;
}

test.describe('evaluation list filters', () => {
  test.describe.configure({ timeout: 180000 });

  // @spec UI-WORK-FILTER-002, UI-WORK-FILTER-005, UI-WORK-FILTER-007, UI-WORK-FILTER-008, UI-WORK-FILTER-009, UI-WORK-FILTER-010, UI-WORK-URL-002, UI-WORK-URL-006, UI-WORK-URL-013, UI-NAV-URL-001, UI-NAV-URL-004
  test('the Program Director filters All Evaluations by program and classification, and a reload keeps the filter', async ({ browser }) => {
    // The Program column shows from 1536 px (work-queues design, Evaluation columns, "Columns by viewport width").
    const { context, page, watch } = await signInAs(browser, 'program_director', { path: '#/evaluations', viewport: { width: 1536, height: 900 } });
    const requests = watchListRequests(page);
    try {
      await expect(listTable(page)).toBeVisible({ timeout: 30000 });
      const lengthBefore = await page.evaluate(() => window.history.length);

      await addFilter(page, /^Program/, [/haven/i]);
      await expect.poll(() => hashQuery(page).programCode).toBe('HAVEN');
      await addFilter(page, /Classification/i, [/^High$/, /^Critical$/]);
      await expect.poll(() => (hashQuery(page).scoreClassification ?? '').split(',').sort().join(',')).toBe('critical,high');

      // Filter changes replace the history entry.
      expect(await page.evaluate(() => window.history.length)).toBe(lengthBefore);

      // The list request carries both filters.
      await expect
        .poll(() => requests.some((r) => r.query.programCode === 'HAVEN' && (r.query.scoreClassification ?? '').split(',').sort().join(',') === 'critical,high'))
        .toBe(true);

      const expectFiltered = async () => {
        const total = await listTotal(page, { programCode: 'HAVEN', scoreClassification: 'high,critical' });
        expect(total).toBeGreaterThan(0);
        await expect(page.getByRole('main').getByText(new RegExp(`(^|\\D)${total}(\\D|$)`)).first()).toBeVisible({ timeout: 30000 });
        // The Program cell names the program (UI-WORK-TABLE-044): HAVEN is "Haven" in the seeded bootstrap.
        for (const program of await columnTexts(page, 'Program')) expect(program).toBe('Haven');
        for (const classification of await columnTexts(page, 'Classification')) expect(['High', 'Critical']).toContain(classification);
      };
      await expectFiltered();

      await page.reload();
      await expectShell(page);
      expect(hashQuery(page).programCode).toBe('HAVEN');
      expect(hashQuery(page).scoreClassification.split(',').sort()).toEqual(['critical', 'high']);
      await expect(page.getByRole('main').getByRole('button', { name: /^(?!Remove\b).*Classification/i }).first()).toBeVisible({ timeout: 30000 });
      await expectFiltered();

      for (const r of requests) expect(r.status).toBe(200);
      expect(watch.consoleErrors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  // @spec UI-WORK-URL-014
  test('values of one parameter combine with OR and parameters with AND', async ({ browser }) => {
    const { context, page } = await signInAs(browser, 'program_director', { path: '#/evaluations?programCode=HAVEN&scoreClassification=high,critical' });
    try {
      const high = await listTotal(page, { scoreClassification: 'high' });
      const critical = await listTotal(page, { scoreClassification: 'critical' });
      const either = await listTotal(page, { scoreClassification: 'high,critical' });
      expect(high).toBeGreaterThan(0);
      expect(critical).toBeGreaterThan(0);
      // A record has one classification, so OR is the sum.
      expect(either).toBe(high + critical);
      const both = await listTotal(page, { programCode: 'HAVEN', scoreClassification: 'high,critical' });
      expect(both).toBe(either); // the director's scope is HAVEN only
      // Adding status narrows by AND: closed and not closed partition the set.
      const closed = await listTotal(page, { programCode: 'HAVEN', scoreClassification: 'high,critical', status: 'closed' });
      const open = await listTotal(page, {
        programCode: 'HAVEN',
        scoreClassification: 'high,critical',
        status: 'draft,submitted,returned,assigned_ops,coaching_delivered',
      });
      expect(closed).toBeGreaterThan(0);
      expect(closed).toBeLessThan(await listTotal(page, { status: 'closed' }));
      expect(closed + open).toBe(both);

      // The page shows the AND of its URL parameters.
      for (const classification of await columnTexts(page, 'Classification')) expect(['High', 'Critical']).toContain(classification);
    } finally {
      await context.close();
    }
  });

  // @spec UI-WORK-FILTER-011, UI-WORK-FILTER-012
  test('an invalid URL parameter is dropped from the list request and shown as a warning chip', async ({ browser }) => {
    const { context, page, watch } = await signInAs(browser, 'program_director');
    const requests = watchListRequests(page);
    try {
      await goToHash(page, '#/evaluations?programCode=HAVEN&status=archived');
      await expect(page.getByRole('main').getByText('Ignored invalid filter: status')).toBeVisible({ timeout: 30000 });
      await expect(listTable(page)).toBeVisible({ timeout: 30000 });
      await expect.poll(() => requests.length).toBeGreaterThan(0);
      for (const r of requests) {
        expect(r.query).not.toHaveProperty('status');
        expect(r.query.programCode).toBe('HAVEN');
        expect(r.status).toBe(200);
      }
      expect(watch.consoleErrors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  // @spec UI-WORK-URL-003, UI-WORK-URL-005
  test('the Operational Personnel filter says "ever assigned" and reaches the list request', async ({ browser }) => {
    const ops = pickOpsUser();
    const { context, page, watch } = await signInAs(browser, 'qa_lead');
    const requests = watchListRequests(page);
    try {
      await goToHash(page, `#/evaluations?opsAssigneeUserId=${encodeURIComponent(ops.id)}`);
      await expect(page.getByRole('main').getByRole('button', { name: /^(?!Remove\b).*ever assigned/i }).first()).toBeVisible({ timeout: 30000 });
      await expect.poll(() => requests.some((r) => r.query.opsAssigneeUserId === ops.id && r.status === 200)).toBe(true);
      expect(watch.consoleErrors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  // @spec UI-WORK-MRN-001, UI-WORK-MRN-002, UI-WORK-MRN-003, UI-WORK-MRN-004, UI-WORK-MRN-005, UI-NAV-URL-001, UI-NAV-URL-009
  test('the QA Lead filters by an exact MRN that never reaches the address bar, and a reload drops it with a notice', async ({ browser }) => {
    const target = pickMrnEvaluation();
    const { context, page, watch } = await signInAs(browser, 'qa_lead', { path: '#/evaluations?programCode=HAVEN' });
    const requests = watchListRequests(page);
    const expectNowhere = async () => {
      expect(page.url()).not.toContain(target.digits);
      expect(await page.evaluate(() => JSON.stringify(window.history.state ?? null))).not.toContain(target.digits);
      expect(await storageDump(page)).not.toContain(target.digits);
    };
    try {
      await expect(listTable(page)).toBeVisible({ timeout: 30000 });
      await page.getByRole('main').getByRole('button', { name: /^\+\s*Filter$/ }).click();
      await control(page, /^MRN is/, ['menuitem', 'option', 'button']).click();
      const input = page.getByRole('dialog').getByRole('textbox');
      await input.fill(target.mrn);
      const apply = page.getByRole('dialog').getByRole('button', { name: /^apply$/i });
      if (await apply.count()) await apply.first().click();
      else await input.press('Enter');

      // exact: a role name string matches as a substring, and the chip's "Remove MRN: exact match" button sits beside it (UI-WORK-FILTER-004).
      const chip = page.getByRole('main').getByRole('button', { name: 'MRN: exact match', exact: true });
      await expect(chip).toBeVisible({ timeout: 30000 });
      await expect(page.getByRole('main')).not.toContainText(target.mrn);

      // The list request carries the MRN, and the list shows that evaluation only.
      await expect.poll(() => requests.some((r) => r.query.q && normalizeMrn(r.query.q) === normalizeMrn(target.mrn) && r.query.programCode === 'HAVEN')).toBe(true);
      const rows = listTable(page).locator('tbody tr');
      await expect(rows).toHaveCount(1, { timeout: 30000 });
      await expect(rows.first().getByRole('link', { name: new RegExp(`^${target.id}\\b`) })).toBeVisible();
      expect(hashQuery(page).programCode).toBe('HAVEN');
      await expectNowhere();

      // The chip's popover shows the typed value for editing.
      await chip.click();
      await expect(page.getByRole('dialog').getByRole('textbox')).toHaveValue(target.mrn);
      await page.keyboard.press('Escape');
      await expectNowhere();

      // A reload starts without the MRN filter and says so.
      await page.reload();
      await expectShell(page);
      await expect(page.getByRole('main').getByText(MRN_NOTICE)).toBeVisible({ timeout: 30000 });
      await expect(page.getByRole('main').getByRole('button', { name: 'MRN: exact match' })).toHaveCount(0);
      expect(hashQuery(page).programCode).toBe('HAVEN');
      await expectNowhere();

      expect(watch.consoleErrors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  // @spec UI-WORK-URL-015, UI-WORK-URL-012
  test('the pipeline opens as a board without view at 1280 px, and view=table selects the table', async ({ browser }) => {
    const { context, page, watch } = await signInAs(browser, 'qa_lead', { path: '#/pipeline', viewport: { width: 1280, height: 800 } });
    try {
      const main = page.getByRole('main');
      await expect(main.getByText(/QA Lead review/i).first()).toBeVisible({ timeout: 30000 });
      await expect(main.getByRole('table')).toHaveCount(0);

      await goToHash(page, '#/pipeline?view=table');
      await expect(main.getByRole('table').first()).toBeVisible({ timeout: 30000 });
      expect(hashQuery(page).view).toBe('table');
      expect(watch.consoleErrors).toEqual([]);
    } finally {
      await context.close();
    }
  });
});
