// App-level tests for the sends and the 2xx result of the Reassign stage
// owner dialog (build slice 7, sub-slice 7a, area A4):
// src/evaluation/dialogs/ReassignStageOwnerDialog.jsx opened from the
// evaluation page's More actions menu, built on `useActionDialog`
// (src/evaluation/dialogs/actionDialog.jsx) and the shared
// `handleActionResult` (src/evaluation/actionResults.js), both reused
// unchanged. Covered here: one intent per send carrying the bound record's
// `baseVersion` (the summary projection's version for a QA Lead draft) with
// its own Idempotency-Key, the key reused on a retry of unchanged inputs and
// base, a new key on a changed owner, reason or base; the 2xx result: the
// displayed record replaced by the response `data`, the success toast from
// `TOAST_EFFECTS.reassignSlaOwner` ("{ID} reassigned to {name}" or "{ID}
// reassigned to the QA Lead pool", G156), the dialog cleared and clean, and
// `pageModeFor` re-run on the new record. The dialog's contents and entry
// points are A3 (ReassignStageOwnerDialog.test.jsx,
// reassign-entry-points.test.jsx); its guard registration A5; its failure
// rows other than the retryable one used here are 7b.
//
// Staged under tests/_pending/slice7/unit/evaluation/; the 7a pre-flight
// moves it unchanged to tests/unit/evaluation/, so the imports below are
// relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Action
// Panels: "Each send is one intent with its own Idempotency-Key"; Dialogs
// from More actions: Reassign stage owner; Results, Errors, and Conflicts:
// the 2xx row), the sla design (Active Attempt Reassignment: body `{
// baseVersion, attemptId, newOwner: { ownerKind, ownerUserId }, reason }`,
// `reassignSlaOwnerRequestSchema`), docs/research/slice7/slice7-plan.json
// (7a A4) and decisions G154 to G156 and G174 in
// docs/research/slice7/decisions-7.md.
//
// Partial in slice 7 (G174): the UI-PAGE-INTENT and UI-PAGE-ERR IDs cited
// here cover the Reassign dialog half (the Reopen and correction dialogs
// are slice 10's); the markers are [x].
//
// Directory: the fixture directory has one QA Lead and one active QAS, and
// the dialog never offers the current owner (G156), so a reassignment away
// from the signed-in QA Lead, and any QAS-stage reassignment, would have no
// choice left. This file adds two fictional users to the client directory
// the App boots with (the bootstrap `users`): "Test QA Lead Two"
// (DIRECTORY_USERS.qaLeadTwo) and "Test QAS Two". eligibleOwnersFor reads
// that directory.
//
// The App is the black box (tests/unit/helpers/scoring-fixtures.js
// openScoringForm, which records every request and takes the record actions
// from `actionResponders`), fake timers at START_ISO (Thursday 2026-10-08
// 12:00 EDT); the open QA Lead Review attempt is on time. `allowedActions`
// entries carry the server's object shape `{ action, requires, minLength }`;
// `reassignSlaOwner` always requires a reason (server read.js REASON_ACTIONS).
//
// DOM contract (with A3): the header button "More actions" opens a menu
// (role menu) whose item "Reassign stage owner" opens the dialog; the dialog
// (role dialog) holds one owner combobox whose options are named by the user
// name or "QA Lead pool", the reason textbox whose label contains "Reason",
// and the primary button named exactly "Reassign"; success toasts are in a
// polite live region; the page mode is the `data-page-mode` attribute in
// main; the unsaved-changes dialog reads "Leave without saving?".
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { act, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ACTION_LABELS } from '../../../src/ui/labels.js';
import { advance, reply, replyError, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import {
  activeAttemptOf,
  DIRECTORY,
  draftSummary,
  mainRegion,
  pageHeader,
  PEOPLE,
  politeTexts,
  squash,
  storedAttempt,
  submittedForReview,
} from '../../helpers/ui/evaluation-projections.js';
import { chooseOption, closeScoringForm, EVAL_ID, guardDialog, idempotencyKey, openScoringForm, settle } from '../helpers/scoring-fixtures.js';

// The client directory gains a second QA Lead and a second active QAS (see the header). openScoringForm boots the
// App with this module's DIRECTORY, so the mock reaches the bootstrap `users` the dialog reads.
vi.mock('../../helpers/ui/evaluation-projections.js', async (importOriginal) => {
  const original = await importOriginal();
  const { DIRECTORY_USERS } = await import('../../helpers/ui/work-item-fixtures.js');
  const { userId } = await import('../../helpers/server/boot-fake-api.js');
  const qasTwo = Object.freeze({ id: userId(9), name: 'Test QAS Two', role: 'qas', status: 'active', programCodes: ['HAVEN'] });
  return { ...original, DIRECTORY: Object.freeze([...original.DIRECTORY, DIRECTORY_USERS.qaLeadTwo, qasTwo]) };
});

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const HASH = `#/evaluations/${EVAL_ID}`;
const REASSIGN_PATH = `/api/evaluations/${EVAL_ID}/actions/reassignSlaOwner`;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MENU_ITEM = ACTION_LABELS.reassignSlaOwner;
const POOL_OPTION = 'QA Lead pool';
const REASON = 'Test QA Lead is out this week; moving the review keeps the deadline.';
const OTHER_REASON = 'Workload balancing across the QA Lead team for this program.';

const QA_LEAD = PEOPLE.qa_lead;
const QA_LEAD_TWO = DIRECTORY.find((u) => u.name === 'Test QA Lead Two');
const QAS_TWO = DIRECTORY.find((u) => u.name === 'Test QAS Two');

const BLANK_REQUIRES = Object.freeze({
  reason: false,
  comment: false,
  instructions: false,
  breach: false,
  duplicateAcknowledgement: false,
  nextStageOwner: false,
  returnReasonCodes: false,
});

/** One `allowedActions` entry in the server's shape. */
function entry(action, requires = {}, minLength = null) {
  return { action, requires: { ...BLANK_REQUIRES, ...requires }, minLength };
}

const REASSIGN = entry('reassignSlaOwner', { reason: true });
/** What the QA Lead reads on a qa_lead_review stage they may act on: the three decisions and Reassign. */
const QA_LEAD_REVIEW_ACTIONS = Object.freeze([
  entry('closeNotEscalated', { comment: true }, 10),
  entry('returnForRework', { reason: true, returnReasonCodes: true }),
  entry('assignToOperations', { instructions: true }),
  REASSIGN,
]);

// ---------------------------------------------------------------------------
// Records and responses

/** The submitted evaluation with its open QA Lead Review attempt (ATT 2) owned by `owner` (null: the QA Lead pool). */
function reviewOwnedBy(owner, { version = 7, allowedActions = [REASSIGN] } = {}) {
  const review = storedAttempt({ n: 2, stageType: 'qa_lead_review', owner });
  const [qasSubmission] = submittedForReview().slaAttempts;
  return submittedForReview({ version, allowedActions, slaAttempts: [qasSubmission, review], activeAttempt: activeAttemptOf(review) });
}

/** The QA Lead draft summary projection at version 3 whose open QAS Submission attempt (ATT 1) is owned by `owner`. */
function summaryOwnedBy(owner, { version = 3 } = {}) {
  const submission = storedAttempt({ n: 1, stageType: 'qas_submission', owner });
  return draftSummary({ version, allowedActions: [REASSIGN], slaAttempts: [submission], activeAttempt: activeAttemptOf(submission) });
}

/** A 2xx action answer carrying `record` as its data. */
function actionOk(record) {
  return reply(200, { data: record, effects: { created: [], changed: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 43, auditEventIds: [], idempotentReplay: false } });
}

const storeBusy = () => replyError(503, 'STORE_BUSY', 'The data store is busy. Try again in a moment.');

// ---------------------------------------------------------------------------
// The page and its dialog

let app = null;

afterEach(() => {
  closeScoringForm();
  app = null;
});

async function open(role, record, responders = []) {
  app = await openScoringForm({ role, hash: HASH, records: [record], actionResponders: { reassignSlaOwner: responders } });
  await settle(40);
  return app;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The Reassign stage owner dialog: the dialog holding the button named exactly "Reassign", or null. */
function reassignDialog() {
  return [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find((d) => within(d).queryByRole('button', { name: 'Reassign' })) ?? null;
}

/** Choose Reassign stage owner from the header's More actions menu and return the dialog. */
async function openReassignDialog() {
  // A dialog closed by an earlier 2xx hands focus back in a zero-delay task (UI-DS-OVERLAY-011); run it before
  // focusing the trigger, as a browser does long before a user reaches the menu again.
  await act(async () => {
    await advance(0);
  });
  const trigger = within(pageHeader()).getByRole('button', { name: 'More actions' });
  trigger.focus();
  await app.user.keyboard('{Enter}');
  await settle(20);
  await app.user.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: MENU_ITEM }));
  await settle(20);
  const dialog = reassignDialog();
  expect(dialog, 'the Reassign stage owner dialog').not.toBeNull();
  return dialog;
}

function ownerBox(dialog = reassignDialog()) {
  return within(dialog).getByRole('combobox');
}

function reasonBox(dialog = reassignDialog()) {
  return within(dialog).getByRole('textbox', { name: /reason/i });
}

/** Choose the owner option named `name` ("Test QA Lead" never matches "Test QA Lead Two"). */
async function chooseOwner(name) {
  await chooseOption(app.user, ownerBox(), new RegExp(`^${escapeRegExp(name)}(?! Two)`));
}

async function typeReason(text) {
  const field = reasonBox();
  await app.user.clear(field);
  await app.user.click(field);
  await app.user.paste(text);
  await settle(10);
}

async function reassign() {
  await app.user.click(within(reassignDialog()).getByRole('button', { name: 'Reassign' }));
  await settle(40);
}

/** Open the dialog, choose `ownerName`, type `reason` and send. */
async function reassignTo(ownerName, reason = REASON) {
  await openReassignDialog();
  await chooseOwner(ownerName);
  await typeReason(reason);
  await reassign();
}

function sends() {
  return app.fake.requestsTo('POST', REASSIGN_PATH);
}

function pageMode() {
  return mainRegion()?.querySelector('[data-page-mode]')?.getAttribute('data-page-mode') ?? null;
}

function reviewPanel() {
  const heading = [...document.querySelectorAll('h2')].find((h) => squash(h.textContent) === squash('Review decision'));
  return heading?.closest('[data-shortcut-region]') ?? null;
}

function toastSays(text) {
  return politeTexts().some((t) => squash(t).includes(squash(text)));
}

// ---------------------------------------------------------------------------

describe('sends from the Reassign stage owner dialog', () => {
  // @spec UI-PAGE-INTENT-001, UI-PAGE-INTENT-002
  it('sends one intent with its own Idempotency-Key, carrying the bound baseVersion, the open attempt and the chosen user (Administrator)', async () => {
    const record = reviewOwnedBy(null);
    await open('administrator', record, [actionOk(reviewOwnedBy(QA_LEAD_TWO, { version: 8 }))]);
    await reassignTo(QA_LEAD_TWO.name);

    expect(app.writes(), 'exactly one evaluation write').toHaveLength(1);
    const [sent] = sends();
    expect(sent.body).toEqual({
      baseVersion: 7,
      attemptId: record.activeAttempt.attemptId,
      newOwner: { ownerKind: 'user', ownerUserId: QA_LEAD_TWO.id },
      reason: REASON,
    });
    expect(idempotencyKey(sent)).toMatch(UUID_V4);
  });

  // @spec UI-PAGE-INTENT-001
  it('carries the QA Lead pool as the new owner when the QA Lead moves their own stage to the pool', async () => {
    const record = reviewOwnedBy(QA_LEAD, { allowedActions: [...QA_LEAD_REVIEW_ACTIONS] });
    await open('qa_lead', record, [actionOk(reviewOwnedBy(null, { version: 8, allowedActions: [...QA_LEAD_REVIEW_ACTIONS] }))]);
    await reassignTo(POOL_OPTION);

    const [sent] = sends();
    expect(sent.body).toEqual({
      baseVersion: 7,
      attemptId: record.activeAttempt.attemptId,
      newOwner: { ownerKind: 'role_pool', ownerUserId: null },
      reason: REASON,
    });
  });

  // @spec UI-PAGE-INTENT-001, UI-PAGE-INTENT-002
  it("carries the draft summary projection's version when the QA Lead reassigns a stuck draft", async () => {
    const record = summaryOwnedBy(PEOPLE.qas);
    expect(record.content, 'the summary projection carries no content').toBeUndefined();
    await open('qa_lead', record, [actionOk(summaryOwnedBy(QAS_TWO, { version: 4 }))]);
    await reassignTo(QAS_TWO.name);

    expect(sends()).toHaveLength(1);
    const [sent] = sends();
    expect(sent.body).toEqual({
      baseVersion: 3,
      attemptId: record.activeAttempt.attemptId,
      newOwner: { ownerKind: 'user', ownerUserId: QAS_TWO.id },
      reason: REASON,
    });
    expect(idempotencyKey(sent)).toMatch(UUID_V4);
  });

  // @spec UI-PAGE-INTENT-003
  it('reuses the Idempotency-Key when the same owner and reason are sent again on the same baseVersion after a retryable failure', async () => {
    await open('administrator', reviewOwnedBy(null), [storeBusy(), actionOk(reviewOwnedBy(QA_LEAD_TWO, { version: 8 }))]);
    await reassignTo(QA_LEAD_TWO.name);

    expect(reassignDialog(), 'the dialog stays open after the failure').not.toBeNull();
    expect(reasonBox()).toHaveValue(REASON);
    await reassign();

    expect(sends()).toHaveLength(2);
    const [first, second] = sends();
    expect(second.body).toEqual(first.body);
    expect(idempotencyKey(second)).toBe(idempotencyKey(first));
  });

  // @spec UI-PAGE-INTENT-004, UI-PAGE-INTENT-002
  it('sends a new intent with a new Idempotency-Key when the owner changes after a send', async () => {
    await open('administrator', reviewOwnedBy(null), [storeBusy(), actionOk(reviewOwnedBy(QA_LEAD_TWO, { version: 8 }))]);
    await reassignTo(QA_LEAD.name);
    expect(reassignDialog(), 'the dialog stays open after the failure').not.toBeNull();

    await chooseOwner(QA_LEAD_TWO.name);
    await reassign();

    const [first, second] = sends();
    expect(first.body.newOwner).toEqual({ ownerKind: 'user', ownerUserId: QA_LEAD.id });
    expect(second.body).toMatchObject({ baseVersion: 7, newOwner: { ownerKind: 'user', ownerUserId: QA_LEAD_TWO.id }, reason: REASON });
    expect(idempotencyKey(second)).toMatch(UUID_V4);
    expect(idempotencyKey(second)).not.toBe(idempotencyKey(first));
  });

  // @spec UI-PAGE-INTENT-004
  it('sends a new intent with a new Idempotency-Key when the reason changes after a send', async () => {
    await open('administrator', reviewOwnedBy(null), [storeBusy(), actionOk(reviewOwnedBy(QA_LEAD_TWO, { version: 8 }))]);
    await reassignTo(QA_LEAD_TWO.name);

    await typeReason(OTHER_REASON);
    await reassign();

    const [first, second] = sends();
    expect(first.body.reason).toBe(REASON);
    expect(second.body).toMatchObject({ baseVersion: 7, newOwner: { ownerKind: 'user', ownerUserId: QA_LEAD_TWO.id }, reason: OTHER_REASON });
    expect(idempotencyKey(second)).not.toBe(idempotencyKey(first));
  });

  // @spec UI-PAGE-INTENT-004, UI-PAGE-INTENT-001
  it('binds the next reassignment to the new baseVersion with a new Idempotency-Key once the first one committed', async () => {
    // A dirty dialog keeps the version it started from (DATA-LIVE-025), so the base moves here through the 2xx.
    await open('administrator', reviewOwnedBy(null), [
      actionOk(reviewOwnedBy(QA_LEAD_TWO, { version: 8 })),
      actionOk(reviewOwnedBy(null, { version: 9 })),
    ]);
    await reassignTo(QA_LEAD_TWO.name);
    await reassignTo(POOL_OPTION);

    expect(sends()).toHaveLength(2);
    const [first, second] = sends();
    expect(first.body.baseVersion).toBe(7);
    expect(second.body).toMatchObject({ baseVersion: 8, newOwner: { ownerKind: 'role_pool', ownerUserId: null } });
    expect(idempotencyKey(second)).toMatch(UUID_V4);
    expect(idempotencyKey(second)).not.toBe(idempotencyKey(first));
  });
});

describe('a 2xx result', () => {
  // @spec UI-PAGE-ERR-004
  it('replaces the displayed record with the response data, not with a later read', async () => {
    // The server's stored record stays pool-owned: only the response carries the new owner.
    await open('administrator', reviewOwnedBy(null), [actionOk(reviewOwnedBy(QA_LEAD_TWO, { version: 8 }))]);
    expect(squash(pageHeader().textContent)).not.toContain(squash(QA_LEAD_TWO.name));

    await reassignTo(QA_LEAD_TWO.name);

    expect(sends()).toHaveLength(1);
    expect(app.server.records.get(EVAL_ID).activeAttempt.currentOwner.ownerKind, 'the stored record is unchanged').toBe('role_pool');
    expect(squash(pageHeader().textContent), 'the header shows the owner of the returned record').toContain(squash(QA_LEAD_TWO.name));
  });

  // @spec UI-PAGE-ERR-005
  it('shows a success toast naming the effect: "{ID} reassigned to {name}"', async () => {
    await open('administrator', reviewOwnedBy(null), [actionOk(reviewOwnedBy(QA_LEAD_TWO, { version: 8 }))]);
    await reassignTo(QA_LEAD_TWO.name);
    expect(toastSays(`${EVAL_ID} reassigned to ${QA_LEAD_TWO.name}`)).toBe(true);
  });

  // @spec UI-PAGE-ERR-005
  it('names the pool in the toast when the stage moves to it: "{ID} reassigned to the QA Lead pool"', async () => {
    await open('qa_lead', reviewOwnedBy(QA_LEAD, { allowedActions: [...QA_LEAD_REVIEW_ACTIONS] }), [
      actionOk(reviewOwnedBy(null, { version: 8, allowedActions: [...QA_LEAD_REVIEW_ACTIONS] })),
    ]);
    await reassignTo(POOL_OPTION);
    expect(toastSays(`${EVAL_ID} reassigned to the QA Lead pool`)).toBe(true);
  });

  // @spec UI-PAGE-ERR-006
  it('clears the dialog that sent it and marks its form clean, so leaving asks nothing and a reopened dialog starts empty', async () => {
    await open('administrator', reviewOwnedBy(null), [actionOk(reviewOwnedBy(QA_LEAD_TWO, { version: 8 }))]);
    await reassignTo(QA_LEAD_TWO.name);

    expect(reassignDialog(), 'the dialog is closed').toBeNull();
    const typed = [...document.querySelectorAll('textarea, input')].filter((el) => el.value === REASON);
    expect(typed, 'no control still holds the typed reason').toEqual([]);

    await openReassignDialog();
    expect(reasonBox()).toHaveValue('');
    await app.user.keyboard('{Escape}');
    await settle(40);
    expect(guardDialog(), 'closing the empty dialog asks nothing').toBeNull();

    await app.navigateTo('#/work');
    expect(guardDialog(), 'no unsaved-changes question').toBeNull();
    expect(window.location.hash).toBe('#/work');
  });

  // @spec UI-PAGE-ERR-007
  it('applies pageModeFor to the new record: the QA Lead who reassigned their own review stage away leaves review mode', async () => {
    await open('qa_lead', reviewOwnedBy(QA_LEAD, { allowedActions: [...QA_LEAD_REVIEW_ACTIONS] }), [
      // Owned by another QA Lead, the stage is no longer the reader's to decide; Reassign stays.
      actionOk(reviewOwnedBy(QA_LEAD_TWO, { version: 8, allowedActions: [REASSIGN] })),
    ]);
    expect(pageMode()).toBe('review');
    expect(reviewPanel(), 'the review decision panel before the send').not.toBeNull();

    await reassignTo(QA_LEAD_TWO.name);

    expect(pageMode()).toBe('read');
    expect(reviewPanel()).toBeNull();
  });
});
