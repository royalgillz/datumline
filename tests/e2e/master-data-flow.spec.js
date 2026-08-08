// The slice-10a master-data flows with two role sessions (and a QA Lead
// reading) against the seeded store on port 5174 (build slice 10, sub-slice
// 10a, area A14; decisions G222 to G225 in
// docs/research/slice10/decisions-10.md). One serial describe:
//
//   1. Inactive stored values in the scoring form. The Administrator adds a
//      Care Navigator and an encounter type to HAVEN through the API; the
//      QAS saves a draft naming both. The Administrator deactivates the Care
//      Navigator on #/care-navigators (the management actions G223 mounts on
//      the directory) and the encounter type on #/programs/HAVEN. The QAS
//      reopens the draft: each field keeps its stored value and lists it as
//      a disabled option "{name} (inactive)"; the QAS replaces both, the
//      inactive options drop from the lists, and Save draft sends the
//      replacement IDs (UI-SCORE-CALL-024, scoring-form design, Call
//      details table and Decisions row "Inactive stored values").
//   2. A rename read at read time. The Administrator adds a second Care
//      Navigator, the QAS submits an evaluation naming it, and the
//      Administrator renames it from the directory's Edit Sheet. A QA Lead
//      session then reads the new name on the pipeline table filtered to
//      that Care Navigator, on the directory and on the profile (title and
//      h1); the evaluation still names the Care Navigator by ID
//      (MDATA-READ-028, its profile and list half; the slice 8 plan owns the
//      marker).
//   3. Program deactivation with open work. The QAS submits an evaluation in
//      HAVEN; the Administrator deactivates HAVEN from its program page: the
//      preview lists the open work, the deactivate button waits for the
//      Administrator to confirm it, and the request carries
//      `confirmOpenWork: true`. The QA Lead then closes the submitted
//      evaluation as not escalated in the review panel while HAVEN is
//      Inactive (MDATA-PLIFE-022; MDATA-PLIFE-019's screen half is A12's).
//      HAVEN is reactivated through the API in `finally`.
//
// Store sharing. Steps 1 and 2 only add records (names start "Zz" so they
// sort after the seeded ones, and the new encounter type is appended after
// HAVEN's seeded entries, so the other spec files' "first active" choices do
// not change), deactivate or rename only those records, and never touch a
// seeded record. Step 3 has to deactivate HAVEN, the one seeded program
// that test accounts hold (user program assignment is a slice-10b action),
// for the few seconds between the confirm and the reactivation.
// MDATA-PLIFE-021 refuses a new HAVEN evaluation while that window lasts,
// so no other test may create one at the same time (see the @irreversible
// note below).
//
// Locators. The administration screens' names come from the workspace-ui
// administration design (UI-ADMIN-LIST-003, LIST-004, SHEET-001, DEACT-001,
// DEACT-002) and are gathered in ADMIN below. The request paths and bodies come
// from the master-data design (Write Actions and Errors).
//
// Every test is @irreversible (DATA-SEAM-021): the flow adds Care Navigators
// and an encounter type the run cannot remove, so it runs in chromium-last.
// Its HAVEN deactivation window (a few seconds, reactivated in `finally`)
// must not overlap another chromium-last test that creates a HAVEN
// evaluation; area Z of the 10a build contract checks that.
//
// Staged under tests/_pending/slice10/e2e/; the 10a pre-flight moves it to
// tests/e2e/ by removing the `_pending/slice10/` segment, so the imports
// below are relative to that final place.
//
// Specs cited without owning the marker: MDATA-READ-028 (slice 8 plan),
// MDATA-PLIFE-022 (A5), DATA-BUILD-010 and DATA-BUILD-012 (the admin
// scenario with two role sessions open at once; closed at the switch).
//
// Test data only: every name, employee ID and MRN below is synthetic.
import crypto from 'node:crypto';

import { expect, test } from '@playwright/test';

import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const PRODUCT = 'Groundline';
const PROGRAM = 'HAVEN';
const LIVE_TIMEOUT = 30000;
const VIEWPORT = { width: 1440, height: 900 };
const ENCOUNTER_LOCAL = '2026-10-07T11:20';
const RUN = Date.now().toString(36).toUpperCase();
const CLOSE_COMMENT = 'Reviewed after the program was deactivated; no coaching needed.';
const DEACTIVATE_REASON = 'Left the pilot team for the test scenario.';

test.describe.configure({ mode: 'serial' });

// ---------------------------------------------------------------------------
// Administration screen locators (workspace-ui administration design)

const ADMIN = {
  /** A data row of the main table whose text contains `text`. */
  row: (page, text) => page.getByRole('main').getByRole('row').filter({ hasText: text }).first(),
  /** The row's overflow menu trigger "More actions for {label}" (UI-ADMIN-LIST-003). */
  rowMenu: (row) => row.getByRole('button', { name: /^More actions for / }).first(),
  /** An item of the open row menu ("Deactivate", "Edit"). */
  menuItem: (page, name) => page.getByRole('menuitem', { name, exact: true }),
  /** The open confirm dialog or Sheet. */
  dialog: (page) => page.getByRole('alertdialog').or(page.getByRole('dialog')).last(),
  /** The confirm button of a status dialog, reading the action (UI-ADMIN-LIST-004). */
  confirm: (dialog, name) => dialog.getByRole('button', { name, exact: true }),
  /** The Edit Sheet's "Name" field and "Save" button (UI-ADMIN-SHEET-001). */
  nameField: (dialog) => dialog.getByRole('textbox', { name: /^Name/ }),
  saveButton: (dialog) => dialog.getByRole('button', { name: /^Save/ }),
  /** The program page header's Deactivate button (UI-ADMIN-PAGE-001). */
  deactivateProgram: (page) => page.getByRole('main').getByRole('button', { name: 'Deactivate', exact: true }),
  /** The deactivation preview's confirmation of the listed open work (UI-ADMIN-DEACT-002). */
  confirmOpenWork: (dialog) => dialog.getByRole('checkbox', { name: 'I understand the open work stays open' }),
  /** The preview's Deactivate button (UI-ADMIN-DEACT-001). */
  confirmDeactivate: (dialog) => dialog.getByRole('button', { name: /^Deactivate/ }),
};

// ---------------------------------------------------------------------------
// API steps through a signed-in session (Origin, expected user, Idempotency-Key)

function apiHeaders(session, extra = {}) {
  return { Origin: BASE_URL, 'Content-Type': 'application/json', 'X-Groundline-Expected-User': session.user.id, ...extra };
}

async function dataOf(res, status, what) {
  const text = await res.text();
  expect(res.status(), `${what}: ${text}`).toBe(status);
  return JSON.parse(text).data;
}

async function apiGet(session, path, what) {
  return dataOf(await session.page.request.get(`${BASE_URL}${path}`, { headers: apiHeaders(session) }), 200, what);
}

async function apiPost(session, path, body, status, what) {
  const res = await session.page.request.post(`${BASE_URL}${path}`, { headers: apiHeaders(session, { 'Idempotency-Key': crypto.randomUUID() }), data: body });
  return dataOf(res, status, what);
}

async function createCareNavigator(admin, name) {
  return apiPost(admin, '/api/care-navigators', { name, programCodes: [PROGRAM] }, 201, `Creating ${name}`);
}

async function addEncounterType(admin, label) {
  const program = await apiGet(admin, `/api/programs/${PROGRAM}`, `Reading ${PROGRAM}`);
  const updated = await apiPost(admin, `/api/programs/${PROGRAM}/actions/addEncounterType`, { baseVersion: program.version, label }, 200, `Adding ${label}`);
  const entry = (updated.encounterTypes ?? []).find((e) => e.label === label);
  expect(entry, `${label} is listed on ${PROGRAM}`).toBeTruthy();
  return entry;
}

/** A draft in HAVEN naming `careNavigatorId` and `encounterTypeId`, created as the QAS. */
async function createDraft(qas, { careNavigatorId, encounterTypeId }) {
  const record = await apiPost(
    qas,
    '/api/evaluations',
    { programCode: PROGRAM, content: { careNavigatorId, encounterTypeId, mrn: `TST-MDF-${RUN}`, encounterLocal: ENCOUNTER_LOCAL } },
    201,
    'Creating the QAS draft',
  );
  expect(record.status).toBe('draft');
  return record;
}

/** Reactivates HAVEN when it is Inactive, so the rest of the run sees the seeded program. */
async function reactivateProgram(admin) {
  const program = await apiGet(admin, `/api/programs/${PROGRAM}`, `Reading ${PROGRAM}`);
  if (program.status === 'inactive') await apiPost(admin, `/api/programs/${PROGRAM}/actions/activate`, { baseVersion: program.version }, 200, `Reactivating ${PROGRAM}`);
}

// ---------------------------------------------------------------------------
// Page steps

function isPost(res, pathname) {
  return res.request().method() === 'POST' && new URL(res.url()).pathname === pathname;
}

async function goToHash(page, hash) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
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

function reviewPanel(page) {
  return main(page)
    .locator('[data-shortcut-region]')
    .filter({ has: page.getByRole('heading', { level: 2, name: 'Review decision', exact: true }) })
    .last();
}

/** Opens a row's menu, chooses `action` and confirms it in the dialog; resolves to the action response. */
async function rowStatusAction(page, rowText, action, pathname) {
  const row = ADMIN.row(page, rowText);
  await expect(row).toBeVisible({ timeout: LIVE_TIMEOUT });
  await ADMIN.rowMenu(row).click();
  await ADMIN.menuItem(page, action).click();
  const dialog = ADMIN.dialog(page);
  await expect(dialog).toBeVisible();
  const reason = dialog.getByRole('textbox', { name: /^Reason/ });
  if ((await reason.count()) > 0) await reason.fill(DEACTIVATE_REASON);
  const sent = page.waitForResponse((res) => isPost(res, pathname));
  await ADMIN.confirm(dialog, action).click();
  const response = await sent;
  expect(response.status(), await response.text()).toBe(200);
  await expect(row).toContainText('Inactive', { timeout: LIVE_TIMEOUT });
  return response;
}

/** The open list's options: `inactiveName` must show disabled; choose the first enabled option and return its text. */
async function replaceInactive(page, control, inactiveName) {
  await control.click();
  const inactive = page.getByRole('option', { name: `${inactiveName} (inactive)`, exact: true });
  await expect(inactive).toBeVisible({ timeout: LIVE_TIMEOUT });
  await expect(inactive).toBeDisabled();
  // cmdk (the Combobox primitive) writes data-disabled="false" on every enabled option, so aria-disabled alone tells them apart.
  const replacement = page.locator('[role="option"]:not([aria-disabled="true"])').first();
  await expect(replacement).toBeVisible();
  const replacementName = ((await replacement.textContent()) ?? '').trim();
  expect(replacementName).not.toContain('(inactive)');
  await replacement.click();
  await expect(page.getByRole('listbox')).toHaveCount(0);
  return replacementName;
}

/** Opens the control's list and checks the replaced inactive value is no longer offered. */
async function expectDropped(page, control, inactiveName) {
  await control.click();
  await expect(page.getByRole('option').first()).toBeVisible({ timeout: LIVE_TIMEOUT });
  await expect(page.getByRole('option', { name: new RegExp(`^${inactiveName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) })).toHaveCount(0);
  await page.keyboard.press('Escape');
}

// ---------------------------------------------------------------------------

test.describe('master-data two-role flows', () => {
  // @spec UI-SCORE-CALL-024, UI-SCORE-CALL-018, DATA-BUILD-010, DATA-BUILD-012, UI-ADMIN-CN-001, UI-ADMIN-PAGE-003, UI-ADMIN-LIST-004
  test('the Administrator deactivates the Care Navigator and encounter type of a QAS draft on the administration screens; the reopened draft lists each as a disabled "{name} (inactive)" option, which drops once the QAS replaces it', { tag: '@irreversible' }, async ({ browser }) => {
    test.setTimeout(240_000);
    const admin = await signInAs(browser, 'administrator', { viewport: VIEWPORT });
    const qas = await signInAs(browser, 'qas', { viewport: VIEWPORT });
    try {
      const cnName = `Zz Flow Navigator ${RUN}`;
      const etLabel = `Zz flow encounter ${RUN}`;
      const navigator = await createCareNavigator(admin, cnName);
      const encounterType = await addEncounterType(admin, etLabel);
      const draft = await createDraft(qas, { careNavigatorId: navigator.id, encounterTypeId: encounterType.id });

      // The Administrator deactivates both on the new screens.
      admin.watch.reset();
      await goToHash(admin.page, '#/care-navigators');
      await rowStatusAction(admin.page, cnName, 'Deactivate', `/api/care-navigators/${navigator.id}/actions/deactivate`);
      await goToHash(admin.page, `#/programs/${PROGRAM}`);
      const etResponse = await rowStatusAction(admin.page, etLabel, 'Deactivate', `/api/programs/${PROGRAM}/actions/updateEncounterType`);
      expect(etResponse.request().postDataJSON()).toMatchObject({ encounterTypeId: encounterType.id, status: 'inactive' });
      expect(admin.watch.consoleErrors, 'Administrator console errors').toEqual([]);

      // The QAS reopens the draft: both stored values stay selected and are listed as disabled options.
      qas.watch.reset();
      const page = qas.page;
      await goToHash(page, `#/evaluations/${draft.id}`);
      await expect(main(page).getByRole('heading', { level: 1 })).toContainText(draft.id, { timeout: LIVE_TIMEOUT });
      const cnField = field(page, 'Care Navigator');
      const etField = field(page, 'Encounter type');
      await expect(cnField).toContainText(cnName, { timeout: LIVE_TIMEOUT });
      await expect(etField).toContainText(etLabel);

      const cnReplacement = await replaceInactive(page, cnField, cnName);
      await expect(cnField).toContainText(cnReplacement);
      await expectDropped(page, cnField, cnName);

      const etReplacement = await replaceInactive(page, etField, etLabel);
      await expect(etField).toContainText(etReplacement);
      await expectDropped(page, etField, etLabel);

      // Save draft sends the replacements; the reloaded draft no longer offers the inactive values.
      const saved = page.waitForResponse((res) => isPost(res, `/api/evaluations/${draft.id}/actions/update`));
      await scorePanel(page).getByRole('button', { name: 'Save draft' }).click();
      const saveResponse = await saved;
      expect(saveResponse.status(), await saveResponse.text()).toBe(200);
      const content = saveResponse.request().postDataJSON().content;
      expect(content.careNavigatorId).toBeTruthy();
      expect(content.careNavigatorId).not.toBe(navigator.id);
      expect(content.encounterTypeId).toBeTruthy();
      expect(content.encounterTypeId).not.toBe(encounterType.id);

      await page.reload();
      await expect(field(page, 'Care Navigator')).toContainText(cnReplacement, { timeout: LIVE_TIMEOUT });
      await expectDropped(page, field(page, 'Care Navigator'), cnName);
      await expectDropped(page, field(page, 'Encounter type'), etLabel);
      expect(qas.watch.consoleErrors, 'QAS console errors').toEqual([]);
    } finally {
      await qas.context.close();
      await admin.context.close();
    }
  });

  // @spec MDATA-READ-028, DATA-BUILD-010, DATA-BUILD-012, UI-ADMIN-CN-003
  test('the Administrator renames a Care Navigator from the Edit Sheet and a QA Lead reads the new name on the pipeline table, the directory and the profile', { tag: '@irreversible' }, async ({ browser }) => {
    test.setTimeout(180_000);
    const admin = await signInAs(browser, 'administrator', { viewport: VIEWPORT });
    const qas = await signInAs(browser, 'qas', { viewport: VIEWPORT });
    const lead = await signInAs(browser, 'qa_lead', { viewport: VIEWPORT });
    try {
      const oldName = `Zz Rename Navigator ${RUN}`;
      const newName = `Zz Renamed Navigator ${RUN}`;
      const navigator = await createCareNavigator(admin, oldName);
      const config = await dataOf(
        await qas.page.request.post(`${BASE_URL}/api/programs/queries/draftConfig`, { headers: apiHeaders(qas), data: { programCode: PROGRAM } }),
        200,
        'Draft configuration',
      );
      const encounterTypeId = config.encounterTypes[0].encounterTypeId;
      const submitted = await apiPost(
        qas,
        '/api/evaluations',
        {
          programCode: PROGRAM,
          submit: true,
          configRevision: config.configRevision,
          content: {
            careNavigatorId: navigator.id,
            mrn: `TST-MDR-${RUN}`,
            encounterTypeId,
            encounterLocal: ENCOUNTER_LOCAL,
            results: Object.fromEntries(config.rubrics.map((rubric) => [rubric.code, { rating: 5 }])),
            flags: {},
            overallComment: 'A clear call for the rename scenario.',
          },
        },
        201,
        'Submitting an evaluation naming the Care Navigator',
      );

      // The rename, from the directory row's Edit Sheet.
      admin.watch.reset();
      await goToHash(admin.page, '#/care-navigators');
      const row = ADMIN.row(admin.page, oldName);
      await expect(row).toBeVisible({ timeout: LIVE_TIMEOUT });
      await ADMIN.rowMenu(row).click();
      await ADMIN.menuItem(admin.page, 'Edit').click();
      const sheet = ADMIN.dialog(admin.page);
      await expect(ADMIN.nameField(sheet)).toHaveValue(oldName);
      await ADMIN.nameField(sheet).fill(newName);
      const sent = admin.page.waitForResponse((res) => isPost(res, `/api/care-navigators/${navigator.id}/actions/update`));
      await ADMIN.saveButton(sheet).click();
      const response = await sent;
      expect(response.status(), await response.text()).toBe(200);
      expect(response.request().postDataJSON().name).toBe(newName);
      await expect(ADMIN.row(admin.page, newName)).toBeVisible({ timeout: LIVE_TIMEOUT });
      expect(admin.watch.consoleErrors, 'Administrator console errors').toEqual([]);

      // The evaluation still references the Care Navigator by ID.
      const record = await apiGet(lead, `/api/evaluations/${submitted.id}`, `Reading ${submitted.id}`);
      expect(record.content.careNavigatorId).toBe(navigator.id);

      // The QA Lead reads the current name at read time on a list, the directory and the profile.
      lead.watch.reset();
      const page = lead.page;
      await goToHash(page, `#/pipeline?view=table&careNavigatorId=${navigator.id}`);
      await page.reload();
      const evalRow = main(page).locator('tbody tr').filter({ has: page.locator(`a[href*="#/evaluations/${submitted.id}"]`) });
      await expect(evalRow).toContainText(newName, { timeout: LIVE_TIMEOUT });
      await expect(evalRow).not.toContainText(oldName);

      await goToHash(page, '#/care-navigators');
      await expect(main(page).getByRole('link', { name: newName, exact: true })).toBeVisible({ timeout: LIVE_TIMEOUT });
      await expect(main(page).getByRole('link', { name: oldName, exact: true })).toHaveCount(0);

      await goToHash(page, `#/care-navigators/${navigator.id}`);
      await expect(page).toHaveTitle(`${newName} · ${PRODUCT}`, { timeout: LIVE_TIMEOUT });
      await expect(main(page).getByRole('heading', { level: 1 })).toHaveText(newName);
      expect(lead.watch.consoleErrors, 'QA Lead console errors').toEqual([]);
    } finally {
      await lead.context.close();
      await qas.context.close();
      await admin.context.close();
    }
  });

  // @spec MDATA-PLIFE-022, DATA-BUILD-010, DATA-BUILD-012, UI-ADMIN-DEACT-002
  test('the Administrator deactivates HAVEN through the open-work preview and the QA Lead still closes a submitted HAVEN evaluation on its snapshot', { tag: '@irreversible' }, async ({ browser }) => {
    test.setTimeout(240_000);
    const admin = await signInAs(browser, 'administrator', { viewport: VIEWPORT });
    const qas = await signInAs(browser, 'qas', { viewport: VIEWPORT });
    const lead = await signInAs(browser, 'qa_lead', { viewport: VIEWPORT });
    try {
      const config = await dataOf(
        await qas.page.request.post(`${BASE_URL}/api/programs/queries/draftConfig`, { headers: apiHeaders(qas), data: { programCode: PROGRAM } }),
        200,
        'Draft configuration',
      );
      const submitted = await apiPost(
        qas,
        '/api/evaluations',
        {
          programCode: PROGRAM,
          submit: true,
          configRevision: config.configRevision,
          content: {
            careNavigatorId: config.careNavigators[0].careNavigatorId,
            mrn: `TST-MDP-${RUN}`,
            encounterTypeId: config.encounterTypes[0].encounterTypeId,
            encounterLocal: ENCOUNTER_LOCAL,
            results: Object.fromEntries(config.rubrics.map((rubric) => [rubric.code, { rating: 5 }])),
            flags: {},
            overallComment: 'A clear call for the program deactivation scenario.',
          },
        },
        201,
        'Submitting an evaluation in HAVEN',
      );

      // The lead's page is ready before the window opens, so the program stays Inactive only briefly.
      lead.watch.reset();
      await goToHash(lead.page, `#/evaluations/${submitted.id}?focus=decision`);
      const panel = reviewPanel(lead.page);
      await expect(panel).toBeVisible({ timeout: LIVE_TIMEOUT });

      // The Administrator deactivates HAVEN: the preview lists the open work and the request confirms it.
      admin.watch.reset();
      const page = admin.page;
      await goToHash(page, `#/programs/${PROGRAM}`);
      const previewed = page.waitForResponse((res) => isPost(res, '/api/programs/queries/deactivationPreview'));
      await ADMIN.deactivateProgram(page).click();
      const previewResponse = await previewed;
      expect(previewResponse.status(), await previewResponse.text()).toBe(200);
      const openWork = (await previewResponse.json()).data.openWork;
      expect(openWork.flatMap((entry) => entry.evaluationIds)).toContain(submitted.id);
      const dialog = ADMIN.dialog(page);
      await expect(dialog).toBeVisible();
      const deactivate = ADMIN.confirmDeactivate(dialog);
      await expect(deactivate).toBeDisabled();
      await ADMIN.confirmOpenWork(dialog).check();
      await expect(deactivate).toBeEnabled();
      const sent = page.waitForResponse((res) => isPost(res, `/api/programs/${PROGRAM}/actions/deactivate`));
      await deactivate.click();
      const response = await sent;
      expect(response.status(), await response.text()).toBe(200);
      expect(response.request().postDataJSON().confirmOpenWork).toBe(true);
      expect((await response.json()).data.status).toBe('inactive');
      await expect(main(page)).toContainText('Inactive', { timeout: LIVE_TIMEOUT });

      // The QA Lead finishes the review of the in-flight evaluation while HAVEN is Inactive.
      await panel.getByRole('radio', { name: /^Close, not escalated/ }).check();
      const comment = panel.getByRole('textbox', { name: /^Comment/ });
      if ((await comment.count()) > 0) await comment.fill(CLOSE_COMMENT);
      const closed = lead.page.waitForResponse((res) => isPost(res, `/api/evaluations/${submitted.id}/actions/closeNotEscalated`));
      await panel.getByRole('button', { name: 'Close, not escalated', exact: true }).click();
      const closeResponse = await closed;
      expect(closeResponse.status(), await closeResponse.text()).toBe(200);
      expect((await closeResponse.json()).data.status).toBe('closed');

      await reactivateProgram(admin);
      const after = await apiGet(lead, `/api/evaluations/${submitted.id}`, `Reading ${submitted.id}`);
      expect(after.status).toBe('closed');
      expect(admin.watch.consoleErrors, 'Administrator console errors').toEqual([]);
      expect(lead.watch.consoleErrors, 'QA Lead console errors').toEqual([]);
    } finally {
      await reactivateProgram(admin).catch(() => {});
      await lead.context.close();
      await qas.context.close();
      await admin.context.close();
    }
  });
});
