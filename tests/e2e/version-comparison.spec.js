// Browser scenarios for the evaluation page's version comparison in read
// mode against the seeded store on port 5174 (build slice 5, sub-slice 5a,
// area A6): Compare versions from the More actions menu shows the latest
// version against the previous one in the `versions` section after SLA
// attempts; a timeline "Compare with {n-1}" link opens that pair; a typed
// `?compare=` URL is shown for every reader of a reworked closed record (QA
// Lead, Program Director, Administrator and the authoring QAS), a reversed
// pair is reordered and an unusable pair is dropped from the URL with a
// warning; the comparison never shows a full MRN.
//
// Staged under tests/_pending/e2e/; the 5a pre-flight moves it unchanged to
// tests/e2e/, so the imports below are relative to that final place.
//
// Environment: playwright.config.js seeds a disposable store and starts the
// Groundline server and Vite on 5174 with the clock frozen at the seed
// anchor. The scenarios only read. Records are picked at run time from each
// reader's closed list by their read's versions and rework history, never by
// a hard-coded ID (the seed's rework paths close evaluations with two and
// three versions).
//
// Expected behavior comes from the evaluation-page design (Header: Compare
// versions; Timeline: "Compare with {n-1}"; Deep-Link Parameters: the
// `compare` row; Version Comparison) and decisions G99 and G109 in
// docs/research/slice5/decisions-5.md.
//
// DOM contract shared with tests/unit/evaluation/VersionComparison.test.jsx
// and compare-links.test.jsx: the comparison is the section `#versions`
// (h2 `#versions-heading`), each compared version labelled
// "Version {n}: {reason label}", the earlier one first; the warning holds
// "That version comparison is not available".
//
// Test data only: the seeded store is synthetic.
import { expect, test } from '@playwright/test';

import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const LOAD_TIMEOUT = 30000;
const NOT_AVAILABLE = 'That version comparison is not available';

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

/** A closed record `session` can read that was resubmitted after rework, so it has two or more versions. */
async function pickReworkedClosed(session, accept = () => true) {
  for (const summary of await listOf(session, 'closed')) {
    const record = await readOf(session, summary.id);
    const resubmitted = (record.reworkHistory ?? []).some((entry) => entry.kind === 'resubmitted');
    if (resubmitted && record.currentVersionNumber >= 2 && accept(record)) return record;
  }
  throw new Error(`The seeded store has no reworked closed record that ${session.account.label} can read`);
}

/** Load `#/evaluations/{id}{query}` as a fresh document and wait for its h1 and summary region. */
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

const squash = (value) => String(value ?? '').replace(/\s+/g, '');

/** The comparison shows versions `a` and `b`, `a` first, and no other version label of the record. */
async function expectPair(page, a, b, versionCount) {
  const section = page.locator('#versions');
  await expect(section).toBeVisible({ timeout: LOAD_TIMEOUT });
  await expect(section).toContainText(`Version ${a}:`, { timeout: LOAD_TIMEOUT });
  await expect(section).toContainText(`Version ${b}:`);
  const text = squash(await section.textContent());
  expect(text.indexOf(`Version${a}:`), `version ${a} comes before version ${b}`).toBeLessThan(text.indexOf(`Version${b}:`));
  for (let n = 1; n <= versionCount; n += 1) {
    if (n !== a && n !== b) expect(text, `no label of version ${n}`).not.toContain(`Version${n}:`);
  }
}

/** The versions section is the last record section of the left column, after SLA attempts. */
async function expectAfterSla(page) {
  const order = await page.evaluate(() => {
    const sla = document.getElementById('sla');
    const versions = document.getElementById('versions');
    if (!sla || !versions) return null;
    return Boolean(sla.compareDocumentPosition(versions) & Node.DOCUMENT_POSITION_FOLLOWING);
  });
  expect(order, 'the versions section follows SLA attempts').toBe(true);
}

/** No full MRN of the read in the comparison (G109). */
async function expectNoFullMrn(page, record) {
  const text = await page.locator('#versions').textContent();
  const mrns = (record.versions ?? []).map((v) => v.content?.mrn).concat(record.content?.mrn);
  for (const mrn of mrns) {
    if (typeof mrn === 'string' && mrn.length > 4) expect(text, 'no full MRN in the comparison').not.toContain(mrn);
  }
}

// @spec UI-PAGE-HEADER-017, UI-PAGE-HEADER-019, UI-PAGE-DIFF-001, UI-PAGE-DIFF-002, UI-PAGE-DIFF-011
test('Compare versions from More actions shows the latest version against the previous one after SLA attempts', async ({ browser }) => {
  test.setTimeout(120_000);
  const lead = await signInAs(browser, 'qa_lead');
  const { page, watch } = lead;
  try {
    const record = await pickReworkedClosed(lead);
    const n = record.currentVersionNumber;
    watch.reset();
    await openRecord(page, record.id);

    await page.getByRole('main').getByRole('button', { name: 'More actions' }).click();
    await page.getByRole('menuitem', { name: 'Compare versions' }).click();

    await expectPair(page, n - 1, n, n);
    await expect(page.locator('#versions-heading')).toBeInViewport({ timeout: LOAD_TIMEOUT });
    await expectAfterSla(page);
    await expectNoFullMrn(page, record);
    expect([...watch.consoleErrors]).toEqual([]);
  } finally {
    await lead.context.close();
  }
});

// @spec UI-PAGE-TIME-009, UI-PAGE-LINK-011
test('a timeline "Compare with {n-1}" link opens that comparison', async ({ browser }) => {
  test.setTimeout(120_000);
  const lead = await signInAs(browser, 'qa_lead');
  const { page, watch } = lead;
  try {
    const record = await pickReworkedClosed(lead, (r) => (r.timeline ?? []).some((entry) => entry.versionNumber >= 2));
    const n = Math.max(...record.timeline.filter((entry) => entry.versionNumber >= 2).map((entry) => entry.versionNumber));
    watch.reset();
    await openRecord(page, record.id);

    const link = page.locator('#timeline').getByRole('link', { name: `Compare with ${n - 1}` }).first();
    await expect(link).toBeVisible({ timeout: LOAD_TIMEOUT });
    await link.click();

    await expect.poll(() => hashQuery(page).get('compare'), { timeout: LOAD_TIMEOUT }).toBe(`${n - 1}..${n}`);
    await expectPair(page, n - 1, n, record.currentVersionNumber);
    expect([...watch.consoleErrors]).toEqual([]);
  } finally {
    await lead.context.close();
  }
});

// @spec UI-PAGE-LINK-001, UI-PAGE-LINK-011, UI-PAGE-LINK-012, UI-PAGE-LINK-013, UI-PAGE-LINK-014, UI-PAGE-DIFF-001, UI-PAGE-DIFF-009
test('a typed ?compare= URL shows the pair for every reader, reorders a reversed pair and drops an unusable one with a warning', async ({ browser }) => {
  test.setTimeout(360_000);
  for (const role of ['qa_lead', 'program_director', 'administrator', 'qas']) {
    const session = await signInAs(browser, role);
    const { page, watch } = session;
    try {
      // The QAS reads only their own work, so the record is the authoring QAS's.
      const record = await pickReworkedClosed(session);
      const n = record.currentVersionNumber;
      watch.reset();

      await openRecord(page, record.id, `?compare=1..${n}`);
      await expectPair(page, 1, n, n);
      await expect(page.locator('#versions')).toContainText('Version 1: Submitted');
      await expectAfterSla(page);
      await expectNoFullMrn(page, record);

      await openRecord(page, record.id, `?compare=${n}..1`);
      await expectPair(page, 1, n, n);
      await expect(page.getByText(NOT_AVAILABLE)).toHaveCount(0);

      await openRecord(page, record.id, `?compare=1..${n + 5}`);
      await expect.poll(() => hashQuery(page).has('compare'), { timeout: LOAD_TIMEOUT }).toBe(false);
      await expect(page.getByText(NOT_AVAILABLE, { exact: false })).toBeVisible({ timeout: LOAD_TIMEOUT });
      await expectPair(page, n - 1, n, n);

      expect([...watch.consoleErrors], `${role}: no console errors`).toEqual([]);

      // A replace, not a push: going back leaves the record page instead of returning to the dropped value.
      await page.goBack();
      expect(page.url()).not.toContain(`compare=1..${n + 5}`);
    } finally {
      await session.context.close();
    }
  }
});
