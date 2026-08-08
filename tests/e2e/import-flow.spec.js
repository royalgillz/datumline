// The Care Navigator import with two Administrator sessions against the
// seeded store on port 5174 (build slice 10, sub-slice 10a, area A14;
// decisions G223, G224 and G241 in docs/research/slice10/decisions-10.md).
//
// Session A opens the import Sheet on #/care-navigators (G224: imports are
// Sheets on their list pages) and chooses a two-row CSV: row 2 names a Care
// Navigator the run created with the same name and employee ID (outcome
// `unchanged`), row 3 a new one (outcome `create`). While A's preview is on
// screen, session B renames the row-2 Care Navigator. A's Commit then
// answers `409 IMPORT_STALE` with the fresh preview in `details.preview`
// (MDATA-IMPORT-012, MDATA-ERR-003), writes nothing, and the Sheet shows the
// fresh preview for A to approve again (MDATA-IMPORT-013): row 2 is now
// skipped with "Employee ID belongs to {new name}" (MDATA-CNIMP-006). A's
// second Commit applies row 3 only.
//
// Expected behavior comes from the master-data design (CSV import: preview,
// commit and the preview token over matched IDs and versions; Care
// Navigator import rows) and the A13 plan note for ImportSheet (file choice,
// preview table with skip reasons, Commit, the fresh preview after 409
// IMPORT_STALE; not registered with the dirty registry, G254). B's rename is
// sent through B's own session by the API: the Edit Sheet itself is driven
// in master-data-flow.spec.js and unit-tested in A13.
//
// Console: Chromium logs the expected 409 of the first Commit as a failed
// resource load; that one message is the only console error allowed.
//
// Store sharing: the file adds two Care Navigators whose names start "Zz"
// and renames only its own, so no seeded record changes.
//
// Locators follow the workspace-ui administration design (UI-ADMIN-CN-001,
// UI-ADMIN-IMP-001 to IMP-004) and are gathered in SHEET below. The test is
// @irreversible (DATA-SEAM-021): the Care Navigators it adds stay in the store.
//
// Staged under tests/_pending/slice10/e2e/; the 10a pre-flight moves it to
// tests/e2e/, so the imports below are relative to that final place.
//
// Specs cited without owning the marker: MDATA-IMPORT-013 (A13 owns the
// unit proof), MDATA-IMPORT-012 and MDATA-ERR-003 (A1), MDATA-CNIMP-006
// (A11), DATA-BUILD-010 and DATA-BUILD-012.
//
// Test data only: every name and employee ID below is synthetic.
import crypto from 'node:crypto';

import { expect, test } from '@playwright/test';

import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const PROGRAM = 'HAVEN';
const LIVE_TIMEOUT = 30000;
const VIEWPORT = { width: 1440, height: 900 };
const RUN = Date.now().toString(36).toUpperCase();
const PREVIEW_PATH = '/api/care-navigators/queries/importPreview';
const COMMIT_PATH = '/api/care-navigators/actions/importCommit';
const EXPECTED_409 = /status of 409/;

const SHEET = {
  /** The Import button on the Care Navigator management page (UI-ADMIN-CN-001). */
  open: (page) => page.getByRole('main').getByRole('button', { name: /^Import\b/ }),
  /** The open import Sheet. */
  sheet: (page) => page.getByRole('dialog').last(),
  /** The Sheet's file input (the file choice). */
  file: (sheet) => sheet.locator('input[type="file"]'),
  /** The Sheet's Commit button (UI-ADMIN-IMP-003). */
  commit: (sheet) => sheet.getByRole('button', { name: /^Commit\b/ }),
};

function apiHeaders(session, extra = {}) {
  return { Origin: BASE_URL, 'Content-Type': 'application/json', 'X-Groundline-Expected-User': session.user.id, ...extra };
}

async function dataOf(res, status, what) {
  const text = await res.text();
  expect(res.status(), `${what}: ${text}`).toBe(status);
  return JSON.parse(text).data;
}

function isPost(res, pathname) {
  return res.request().method() === 'POST' && new URL(res.url()).pathname === pathname;
}

async function careNavigatorsNamed(session, name) {
  const rows = await dataOf(await session.page.request.get(`${BASE_URL}/api/care-navigators?limit=200`, { headers: apiHeaders(session) }), 200, 'Listing Care Navigators');
  return rows.filter((cn) => cn.name === name);
}

// @spec MDATA-IMPORT-013, MDATA-IMPORT-012, MDATA-ERR-003, MDATA-CNIMP-006, DATA-BUILD-010, DATA-BUILD-012, UI-ADMIN-IMP-004
test('a concurrent edit in a second Administrator session makes the import commit answer IMPORT_STALE, the Sheet shows the fresh preview, and a second commit applies it', { tag: '@irreversible' }, async ({ browser }) => {
  test.setTimeout(180_000);
  const a = await signInAs(browser, 'administrator', { viewport: VIEWPORT, path: '#/care-navigators' });
  const b = await signInAs(browser, 'administrator', { viewport: VIEWPORT });
  try {
    const matchedName = `Zz Import Match ${RUN}`;
    const renamed = `Zz Import Renamed ${RUN}`;
    const createdName = `Zz Import New ${RUN}`;
    const employeeId = `IMP-${RUN}`;
    const matched = await dataOf(
      await b.page.request.post(`${BASE_URL}/api/care-navigators`, {
        headers: apiHeaders(b, { 'Idempotency-Key': crypto.randomUUID() }),
        data: { name: matchedName, employeeId, programCodes: [PROGRAM] },
      }),
      201,
      `Creating ${matchedName}`,
    );
    const csv = ['name,programs,employeeId', `${matchedName},${PROGRAM},${employeeId}`, `${createdName},${PROGRAM},IMPN-${RUN}`, ''].join('\r\n');

    // A: the Sheet previews the file.
    const page = a.page;
    // Both watches start here: the sign-in screen's signed-out 401 from /api/auth/me is expected.
    a.watch.reset();
    b.watch.reset();
    await SHEET.open(page).click();
    const sheet = SHEET.sheet(page);
    await expect(sheet).toBeVisible();
    const previewed = page.waitForResponse((res) => isPost(res, PREVIEW_PATH));
    await SHEET.file(sheet).setInputFiles({ name: 'care-navigators.csv', mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf8') });
    const preview = await previewed;
    expect(preview.status(), await preview.text()).toBe(200);
    const firstToken = (await preview.json()).data.previewToken;
    await expect(sheet).toContainText(createdName, { timeout: LIVE_TIMEOUT });
    await expect(sheet).toContainText(matchedName);
    await expect(sheet).not.toContainText('Employee ID belongs to');

    // B: a concurrent rename of the matched Care Navigator.
    await dataOf(
      await b.page.request.post(`${BASE_URL}/api/care-navigators/${matched.id}/actions/update`, {
        headers: apiHeaders(b, { 'Idempotency-Key': crypto.randomUUID() }),
        data: { baseVersion: matched.version, name: renamed },
      }),
      200,
      `Renaming ${matchedName}`,
    );

    // A: Commit answers IMPORT_STALE, writes nothing, and the Sheet shows the fresh preview.
    const stale = page.waitForResponse((res) => isPost(res, COMMIT_PATH));
    await SHEET.commit(sheet).click();
    const staleResponse = await stale;
    expect(staleResponse.status()).toBe(409);
    const error = (await staleResponse.json()).error;
    expect(error.code).toBe('IMPORT_STALE');
    expect(error.details.preview.previewToken).toBeTruthy();
    expect(error.details.preview.previewToken).not.toBe(firstToken);
    expect(staleResponse.request().postDataJSON().previewToken).toBe(firstToken);
    expect(await careNavigatorsNamed(a, createdName), 'the stale commit wrote nothing').toEqual([]);

    await expect(sheet).toBeVisible();
    await expect(sheet).toContainText(`Employee ID belongs to ${renamed}`, { timeout: LIVE_TIMEOUT });
    await expect(sheet).toContainText(createdName);
    await expect(SHEET.commit(sheet)).toBeEnabled();

    // A approves the fresh preview: the commit carries its token and applies the create row only.
    const committed = page.waitForResponse((res) => isPost(res, COMMIT_PATH));
    await SHEET.commit(sheet).click();
    const commitResponse = await committed;
    expect(commitResponse.status(), await commitResponse.text()).toBe(200);
    expect(commitResponse.request().postDataJSON().previewToken).toBe(error.details.preview.previewToken);
    // A new key: the first key's stored 409 would otherwise be replayed.
    expect(commitResponse.request().headers()['idempotency-key']).toBeTruthy();
    expect(commitResponse.request().headers()['idempotency-key']).not.toBe(staleResponse.request().headers()['idempotency-key']);
    await expect.poll(async () => (await careNavigatorsNamed(a, createdName)).length, { timeout: LIVE_TIMEOUT }).toBe(1);
    const [kept] = await careNavigatorsNamed(a, renamed);
    expect(kept.employeeId).toBe(employeeId);

    expect(a.watch.consoleErrors.filter((message) => !EXPECTED_409.test(message)), 'session A console errors').toEqual([]);
    expect(b.watch.consoleErrors, 'session B console errors').toEqual([]);
  } finally {
    await b.context.close();
    await a.context.close();
  }
});
