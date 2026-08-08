// The correction flows with the Administrator, the QA Lead and the authoring
// QAS against the seeded store on port 5174 (build slice 10, sub-slice 10b,
// area B14; decisions G244, G245 and G247 in
// docs/research/slice10/decisions-10.md).
//
// The QAS submits a fresh evaluation through the API (review-fixtures.js),
// naming the first active Care Navigator of its program. Then, in the
// browser:
//
//   1. Correct encounter date and time on the evaluation page. The
//      Administrator chooses the entry from More actions: the dialog offers a
//      DateTimeInput read in the evaluation's frozen timezone (its zone
//      suffix in the dialog) and a reason, previews the recalculated time to
//      submit (G247) and states "SLA start and deadlines do not change.". The
//      named button sends `correctEncounter` with `{ baseVersion,
//      encounterLocal, reason }`; the toast reads "{ID} encounter corrected"
//      (G245) and the open attempt keeps its start and deadline.
//   2. Correct Care Navigator from the pipeline side panel. The Administrator
//      opens the card's actions menu on the board and chooses Correct Care
//      Navigator: the side panel opens on the record and hosts the same
//      dialog the page uses (UI-PAGE-DIALOG-015, UI-WORK-PANEL-020), whose
//      Combobox lists the program's active Care Navigators and which notes
//      that recurrence cases move with the correction. The send carries
//      `{ baseVersion, careNavigatorId, reason }`; the toast reads "{ID} Care
//      Navigator corrected to {name}" and the panel shows the new name.
//   3. The landings. NOTIF's Type Catalog sends both correction notices to
//      the authoring QAS (focus `timeline`), so the QAS follows each bell
//      item to `?focus=timeline` with the timeline heading focused; the QA
//      Lead of the program opens the same `timeline` focus and reads both
//      corrections with their reasons on the record (the scenario the slice
//      plan lists for the QA Lead; the QA Lead receives no correction notice).
//
// Staged under tests/_pending/slice10/e2e/; the 10b pre-flight moves it to
// tests/e2e/ by removing the `_pending/slice10/` segment, so the imports
// below are relative to that final place.
//
// Environment: the seeded store on 5174 with the clock frozen at the seed
// anchor. The record is created here; the scenario runs in one worker.
//
// Expected behavior comes from the evaluation-page design (Dialogs from More
// actions: Correct encounter date and time, Correct Care Navigator; Record
// Column: Corrections and reopenings, focus keys), the work-queues design
// (Evaluation Pipeline Board: Card actions, Side panel), the
// evaluation-workflow design (the `correctEncounter` and
// `correctCareNavigator` rows: the SLA start and deadlines do not change),
// the notifications design (Type Catalog rows `evaluation_encounter_corrected`
// and `evaluation_care_navigator_corrected`) and G244, G245 and G247.
// Locators the G222 and G244 pre-flight may name differently are marked
// "pre-flight: name".
//
// Markers: UI-PAGE-DIALOG-005 to 009 are B10's and cited for their browser
// half. UI-PAGE-DIALOG-015, UI-WORK-CARD-006, 007, PANEL-016 and 020 close at
// the 10b marker pass when their slice-10 half passes here (G220).
// NOTIF-LINK-003 and UI-PAGE-RECORD-027 are cited for the `timeline` key.
//
// Test data only: every reason here is synthetic.
import { expect, test } from '@playwright/test';

import { createSubmittedEvaluation } from './helpers/review-fixtures.js';
import { signInAs } from './helpers/sessions.js';

const BASE_URL = 'http://localhost:5174';
const LIVE_TIMEOUT = 30000;
const VIEWPORT = { width: 1440, height: 900 };
const CORRECTED_LOCAL = '2026-10-07T09:30';
// Two business hours apart, so the preview differs even in the "{d}d {h}h" form of formatBusinessDuration.
const OTHER_LOCAL = '2026-10-07T11:30';
const ENCOUNTER_REASON = 'The call log shows the call started earlier than entered.';
const NAVIGATOR_REASON = 'The call was handled by a different Care Navigator.';
const SLA_SENTENCE = 'SLA start and deadlines do not change.';

// G245 wording (owner review).
const COPY = Object.freeze({
  encounterToast: (id) => `${id} encounter corrected`,
  careNavigatorToast: (id, name) => `${id} Care Navigator corrected to ${name}`,
  encounterNotice: (id) => `Encounter date/time corrected on ${id}`,
  careNavigatorNotice: (id) => `Care Navigator corrected on ${id}`,
});

test.describe.configure({ mode: 'serial' });

function main(page) {
  return page.getByRole('main');
}

function bell(page) {
  return page.getByRole('banner').getByRole('button', { name: /^Notifications/ });
}

function apiHeaders(user) {
  return { Origin: BASE_URL, 'Content-Type': 'application/json', 'X-Groundline-Expected-User': user.id };
}

async function readOf(session, id) {
  const res = await session.page.request.get(`${BASE_URL}/api/evaluations/${id}`, { headers: apiHeaders(session.user) });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data;
}

async function draftConfigOf(session, programCode) {
  const res = await session.page.request.post(`${BASE_URL}/api/programs/queries/draftConfig`, { headers: apiHeaders(session.user), data: { programCode } });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).data;
}

async function goToHash(page, hash) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
}

function isPost(res, pathname) {
  return res.request().method() === 'POST' && new URL(res.url()).pathname === pathname;
}

/** A dialog (or alertdialog) holding the button named `name`, the last one opened. */
function dialogWithButton(page, name) {
  return page
    .locator('[role="dialog"], [role="alertdialog"]')
    .filter({ has: page.getByRole('button', { name, exact: true }) })
    .last();
}

function toast(page, text) {
  return page.getByRole('status').filter({ hasText: text }).first();
}

/** Load My Work as a fresh document, open the bell, and follow the item whose text is `text`. */
async function openBellItem(page, text) {
  await page.goto('about:blank');
  await page.goto('/#/work');
  await expect(bell(page)).toHaveAccessibleName(/^Notifications, \d+ unread$/, { timeout: LIVE_TIMEOUT });
  await bell(page).click();
  const item = page.getByRole('dialog').locator('li').filter({ hasText: text }).first();
  await expect(item, `the bell item "${text}"`).toBeVisible({ timeout: LIVE_TIMEOUT });
  await item.locator('a[href]').first().click();
}

async function expectTimelineLanding(page, id) {
  await expect(page).toHaveURL(new RegExp(`#/evaluations/${id}\\?focus=timeline$`), { timeout: LIVE_TIMEOUT });
  await expect(page.locator('#timeline h2')).toBeFocused({ timeout: LIVE_TIMEOUT });
  await expect(page.locator('#timeline h2')).toBeInViewport();
  await expect(main(page)).not.toContainText('This notification is about an earlier step');
}

// @irreversible: it corrects a seeded evaluation's encounter and Care Navigator, adding versions no later scenario can remove, so it runs in chromium-last (DATA-SEAM-021).
// @spec UI-PAGE-DIALOG-005, UI-PAGE-DIALOG-006, UI-PAGE-DIALOG-007, UI-PAGE-DIALOG-008, UI-PAGE-DIALOG-009, UI-PAGE-DIALOG-015, UI-WORK-CARD-006, UI-WORK-CARD-007, UI-WORK-PANEL-016, UI-WORK-PANEL-020, NOTIF-LINK-003, UI-PAGE-RECORD-027
test('the Administrator corrects the encounter on the page and the Care Navigator from the pipeline side panel, and the QAS and the QA Lead land on the timeline', { tag: '@irreversible' }, async ({ browser }, testInfo) => {
  test.setTimeout(360_000);
  const qas = await signInAs(browser, 'qas', { viewport: VIEWPORT });
  const lead = await signInAs(browser, 'qa_lead', { viewport: VIEWPORT });
  const admin = await signInAs(browser, 'administrator', { viewport: VIEWPORT });
  const sessions = [admin, lead, qas];
  try {
    for (const s of sessions) s.watch.reset();

    const created = await createSubmittedEvaluation(qas.page.request);
    const id = created.id;
    const config = await draftConfigOf(qas, created.programCode);
    const target = (config.careNavigators ?? []).find((cn) => cn.careNavigatorId !== created.content.careNavigatorId);
    expect(target, 'a second active Care Navigator in the program').toBeTruthy();
    const before = await readOf(admin, id);
    expect(before.activeAttempt, 'the review stage is open').toBeTruthy();

    // 1. Correct encounter date and time from More actions on the page.
    const adminPage = admin.page;
    await goToHash(adminPage, `#/evaluations/${id}`);
    await expect(main(adminPage).getByRole('heading', { level: 1 })).toContainText(id, { timeout: LIVE_TIMEOUT });
    await main(adminPage).getByRole('button', { name: 'More actions' }).click();
    await adminPage.getByRole('menu').getByRole('menuitem', { name: 'Correct encounter date and time' }).click();
    const encounterDialog = dialogWithButton(adminPage, 'Correct encounter date and time');
    await expect(encounterDialog).toBeVisible({ timeout: LIVE_TIMEOUT });
    const encounterInput = encounterDialog.locator('input[type="datetime-local"]');
    await expect(encounterInput).toHaveCount(1);
    await expect(encounterInput).toHaveValue(before.content.encounterLocal);
    // The zone suffix of the frozen content.timezone (America/New_York for HAVEN). pre-flight: name
    await expect(encounterDialog).toContainText(/\b(ET|EDT|EST)\b/);
    await expect(encounterDialog).toContainText(SLA_SENTENCE);
    // The preview of the recalculated time to submit (G247) follows the input. pre-flight: name
    const preview = encounterDialog.getByText(/time to submit/i).first();
    await encounterInput.fill(OTHER_LOCAL);
    await expect(preview).toBeVisible();
    const otherPreview = (await preview.textContent()).trim();
    await encounterInput.fill(CORRECTED_LOCAL);
    await expect(preview).not.toHaveText(otherPreview);
    const previewText = (await preview.textContent()).trim();
    await encounterDialog.getByRole('textbox', { name: /reason/i }).fill(ENCOUNTER_REASON);
    await adminPage.screenshot({ path: testInfo.outputPath('correct-encounter-dialog-administrator.png'), fullPage: true });

    const corrected = adminPage.waitForResponse((res) => isPost(res, `/api/evaluations/${id}/actions/correctEncounter`));
    await encounterDialog.getByRole('button', { name: 'Correct encounter date and time', exact: true }).click();
    const encounterRes = await corrected;
    expect(encounterRes.status(), await encounterRes.text()).toBe(200);
    expect(encounterRes.request().postDataJSON()).toMatchObject({ baseVersion: before.version, encounterLocal: CORRECTED_LOCAL, reason: ENCOUNTER_REASON });
    expect(encounterRes.request().headers()['idempotency-key']).toBeTruthy();
    const afterEncounter = (await encounterRes.json()).data;
    expect(afterEncounter.content.encounterLocal).toBe(CORRECTED_LOCAL);
    expect(afterEncounter.status).toBe('submitted');
    // SLA start and deadlines do not change.
    expect(afterEncounter.activeAttempt.attemptId).toBe(before.activeAttempt.attemptId);
    expect(afterEncounter.activeAttempt.deadlineIso).toBe(before.activeAttempt.deadlineIso);
    expect(afterEncounter.activeAttempt.startedAtIso).toBe(before.activeAttempt.startedAtIso);
    await expect(toast(adminPage, COPY.encounterToast(id))).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(dialogWithButton(adminPage, 'Correct encounter date and time')).toHaveCount(0);
    // The Corrections and reopenings section shows the recalculated value the dialog previewed (UI-PAGE-RECORD-020).
    const duration = /\b(\d+d(?: \d+h)?|\d+h(?: \d+m)?|\d+m)\b/.exec(previewText)?.[1];
    expect(duration, `a duration in the preview "${previewText}"`).toBeTruthy();
    await expect(main(adminPage)).toContainText(duration, { timeout: LIVE_TIMEOUT });

    // 2. Correct Care Navigator from the card's actions menu on the pipeline board.
    await goToHash(adminPage, '#/pipeline');
    const card = main(adminPage).locator(`[data-slot="board-card"][data-evaluation-id="${id}"]`);
    await expect(card).toBeVisible({ timeout: LIVE_TIMEOUT });
    await adminPage.getByRole('button', { name: `Actions for ${id}`, exact: true }).click();
    const menu = adminPage.getByRole('menu');
    await expect(menu.getByRole('menuitem', { name: 'Correct Care Navigator' })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Correct encounter date and time' })).toBeVisible();
    await menu.getByRole('menuitem', { name: 'Correct Care Navigator' }).click();
    await expect.poll(() => new URL(adminPage.url()).hash).toContain(`peek=${id}`);
    const panel = adminPage.getByRole('dialog', { name: id, exact: true, includeHidden: true });
    await expect(panel).toBeAttached({ timeout: LIVE_TIMEOUT });
    const navigatorDialog = dialogWithButton(adminPage, 'Correct Care Navigator');
    await expect(navigatorDialog).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(navigatorDialog).toContainText(/recurrence cases? (move|moves)/i);
    // pre-flight: name (the Combobox label)
    await navigatorDialog.getByRole('combobox', { name: /Care Navigator/i }).click();
    const options = adminPage.getByRole('option');
    await expect(options.first()).toBeVisible();
    const offered = (await options.allTextContents()).map((t) => t.trim());
    // Every active Care Navigator of the program other than the current one (evaluation-page design, Correct Care Navigator).
    for (const cn of config.careNavigators) {
      const shown = offered.some((text) => text.startsWith(cn.name));
      if (cn.careNavigatorId === created.content.careNavigatorId) expect(shown, `the current ${cn.name} is not offered`).toBe(false);
      else expect(shown, `${cn.name} is offered`).toBe(true);
    }
    await adminPage.getByRole('option', { name: target.name }).first().click();
    await navigatorDialog.getByRole('textbox', { name: /reason/i }).fill(NAVIGATOR_REASON);
    await adminPage.screenshot({ path: testInfo.outputPath('correct-care-navigator-side-panel-administrator.png'), fullPage: true });

    const navigatorCorrected = adminPage.waitForResponse((res) => isPost(res, `/api/evaluations/${id}/actions/correctCareNavigator`));
    await navigatorDialog.getByRole('button', { name: 'Correct Care Navigator', exact: true }).click();
    const navigatorRes = await navigatorCorrected;
    expect(navigatorRes.status(), await navigatorRes.text()).toBe(200);
    expect(navigatorRes.request().postDataJSON()).toMatchObject({ baseVersion: afterEncounter.version, careNavigatorId: target.careNavigatorId, reason: NAVIGATOR_REASON });
    expect((await navigatorRes.json()).data.content.careNavigatorId).toBe(target.careNavigatorId);
    await expect(toast(adminPage, COPY.careNavigatorToast(id, target.name))).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(dialogWithButton(adminPage, 'Correct Care Navigator')).toHaveCount(0);
    // The panel stays open on the record and shows its new state.
    await expect(panel).toBeVisible();
    await expect(panel).toContainText(target.name, { timeout: LIVE_TIMEOUT });
    await adminPage.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);

    // 3. The authoring QAS follows both notices to the timeline.
    await openBellItem(qas.page, COPY.encounterNotice(id));
    await expectTimelineLanding(qas.page, id);
    await openBellItem(qas.page, COPY.careNavigatorNotice(id));
    await expectTimelineLanding(qas.page, id);
    await qas.page.screenshot({ path: testInfo.outputPath('correction-timeline-qas.png'), fullPage: true });

    // The QA Lead opens the timeline focus and reads both corrections on the record.
    await goToHash(lead.page, `#/evaluations/${id}?focus=timeline`);
    await expect(lead.page.locator('#timeline h2')).toBeFocused({ timeout: LIVE_TIMEOUT });
    await expect(main(lead.page)).toContainText(ENCOUNTER_REASON);
    await expect(main(lead.page)).toContainText(NAVIGATOR_REASON);
    // The review layout shows the Timeline tab for the timeline focus; the Corrections and reopenings section is on the Record tab.
    const recordTab = main(lead.page).getByRole('tablist').getByRole('tab', { name: 'Record', exact: true });
    if ((await recordTab.count()) > 0) await recordTab.click();
    await expect(main(lead.page)).toContainText('SLA deadlines unchanged', { timeout: LIVE_TIMEOUT });
    await expect(main(lead.page)).toContainText(target.name);
    await lead.page.screenshot({ path: testInfo.outputPath('correction-timeline-qa_lead.png'), fullPage: true });

    for (const s of sessions) expect(s.watch.consoleErrors, `${s.account.label} console errors`).toEqual([]);
  } finally {
    for (const s of sessions) await s.context.close();
  }
});
