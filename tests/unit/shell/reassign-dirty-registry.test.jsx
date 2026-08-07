// App-level tests for the Reassign stage owner dialog's registration with the
// unsaved-changes guard (build slice 7, sub-slice 7a, area A5): the dialog
// (src/evaluation/dialogs/ReassignStageOwnerDialog.jsx, built on
// `useActionDialog` of src/evaluation/dialogs/actionDialog.jsx) registers
// with the dirty registry of src/shell/unsavedChanges.jsx under
// `DIALOG_FORM_PREFIX` ('more-actions:'), as the Delete draft dialog does.
// Choosing an owner or typing a reason makes it dirty: the top bar reads
// "Unsaved changes", `beforeunload` is held, and an in-app move asks "Leave
// without saving?" naming the dialog. A clean dialog counts for none of them,
// and a 2xx closes the dialog and leaves nothing registered as dirty.
//
// Staged under tests/_pending/slice7/unit/shell/; the 7a pre-flight moves it
// unchanged to tests/unit/shell/, so the imports below are relative to that
// final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Action
// Panels: panels and More actions dialogs registered with the unsaved-changes
// guard; Dialogs from More actions: Reassign stage owner, eligible owners
// and a reason), the shell-and-navigation design (Unsaved-Changes Guard: the
// registered forms, including the reassignment dialog; the save-status
// indicator's "Unsaved changes") and decisions G155 and G156 of
// docs/research/slice7/decisions-7.md.
//
// Partial in slice 7: UI-PAGE-PANEL-036 is [x] (with the Reopen and
// correction dialogs of slice 10); UI-NAV-DIRTY-003 stays [ ] until the
// Report Builder and the governance and administration forms (slice 11).
//
// Fixtures: a submitted record whose QA Lead Review attempt sits in the QA
// Lead pool (tests/helpers/ui/evaluation-projections.js submittedForReview),
// read by the QA Lead and by the Administrator with `reassignSlaOwner` in
// `allowedActions`. The only other eligible owner is the named QA Lead (the
// directory holds one user per role); the pool, the current owner, is not
// offered (G156).
//
// DOM contract (G156): the header button "More actions" opens a menu whose
// item "Reassign stage owner" opens the dialog (role dialog, named by its
// title "Reassign stage owner"); the owner is the dialog's one Combobox, the
// reason a Textarea labelled "Reason", the primary button "Reassign". The
// unsaved-changes dialog reads "Leave without saving?" with "Stay" and
// "Leave without saving".
//
// The App is the black box (tests/unit/helpers/scoring-fixtures.js
// openScoringForm, which records every request), fake timers at START_ISO
// (Thursday 2026-10-08 12:00 EDT). Vitest project 'ui' (jsdom). Test data
// only: every name and ID is fictional.

import { screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ACTION_LABELS } from '../../../src/ui/labels.js';
import { reply, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { activeAttemptOf, EVAL_ID, pageHeader, PEOPLE, storedAttempt, submittedForReview } from '../../helpers/ui/evaluation-projections.js';
import { closeScoringForm, guardDialog, openScoringForm, settle, topBar } from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const HASH = `#/evaluations/${EVAL_ID}`;
const REASSIGN_PATH = `/api/evaluations/${EVAL_ID}/actions/reassignSlaOwner`;
const REASSIGN = ACTION_LABELS.reassignSlaOwner;
const NAMED_LEAD = new RegExp(PEOPLE.qa_lead.name);
const REASON = 'The pool has been idle since this morning; the named lead takes it.';
const UNSAVED = 'Unsaved changes';

const BLANK_REQUIRES = Object.freeze({
  reason: false,
  comment: false,
  instructions: false,
  breach: false,
  duplicateAcknowledgement: false,
  nextStageOwner: false,
  returnReasonCodes: false,
});

const REASSIGN_ENTRY = Object.freeze({ action: 'reassignSlaOwner', requires: { ...BLANK_REQUIRES, reason: true }, minLength: null });

/** Submitted, the QA Lead Review attempt in the QA Lead pool, Reassign stage owner allowed. */
function poolOwned(version = 7) {
  return submittedForReview({ version, allowedActions: [REASSIGN_ENTRY] });
}

/** The same record after the reassignment: the QA Lead Review attempt owned by the named QA Lead. */
function reassignedToLead(version = 8) {
  const before = poolOwned();
  const review = storedAttempt({ n: 2, stageType: 'qa_lead_review', owner: PEOPLE.qa_lead });
  return submittedForReview({
    version,
    slaAttempts: [before.slaAttempts[0], review],
    activeAttempt: activeAttemptOf(review),
    allowedActions: [REASSIGN_ENTRY],
  });
}

let current = null;

afterEach(() => {
  closeScoringForm();
  current = null;
});

async function open(role, actionResponders = {}) {
  current = await openScoringForm({ role, hash: HASH, records: [poolOwned()], actionResponders });
  await settle(40);
  return current;
}

/** A responder that stores `record` as the server's current version and answers 200 with it. */
function commit(record) {
  return () => {
    current.server.records.set(record.id, record);
    current.server.storeRev += 1;
    return reply(200, { data: record, meta: { storeEpoch: STORE_EPOCH, storeRev: current.server.storeRev } });
  };
}

function reassignDialog() {
  return screen.queryByRole('dialog', { name: REASSIGN });
}

/** Choose Reassign stage owner from the header's More actions menu and return the dialog. */
async function openReassignDialog(user) {
  const trigger = within(pageHeader()).getByRole('button', { name: 'More actions' });
  trigger.focus();
  await user.keyboard('{Enter}');
  await settle(20);
  await user.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: REASSIGN }));
  await settle(20);
  const dialog = reassignDialog();
  expect(dialog, 'the Reassign stage owner dialog').not.toBeNull();
  return dialog;
}

async function chooseOwner(user, dialog, name) {
  await user.click(within(dialog).getByRole('combobox'));
  await settle(10);
  await user.click(within(document.body).getByRole('option', { name }));
  await settle(20);
}

function reasonField(dialog) {
  return within(dialog).getByRole('textbox', { name: /reason/i });
}

async function typeReason(user, dialog, text) {
  await user.click(reasonField(dialog));
  await user.paste(text);
  await settle(10);
}

function beforeUnloadBlocked() {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

const topBarSaysUnsaved = () => (topBar()?.textContent ?? '').includes(UNSAVED);
const reassigns = (page) => page.fake.requestsTo('POST', REASSIGN_PATH);

/** The dirty state as every reader of the registry sees it: the top bar, beforeunload, and the in-app move's question naming the dialog. */
async function expectRegisteredDirty(page) {
  expect(topBarSaysUnsaved(), 'the save-status indicator reads "Unsaved changes"').toBe(true);
  expect(beforeUnloadBlocked(), 'beforeunload is held').toBe(true);
  await page.navigateTo('#/work');
  const guard = guardDialog();
  expect(guard, 'the unsaved-changes dialog').not.toBeNull();
  expect(guard.textContent).toContain(REASSIGN);
  return guard;
}

describe('the Reassign stage owner dialog in the dirty registry', () => {
  // @spec UI-PAGE-PANEL-036, UI-NAV-DIRTY-003
  it.each(['qa_lead', 'administrator'])('as %s, choosing an owner marks it dirty, and Stay on the move away keeps the dialog and the choice', async (role) => {
    const page = await open(role);
    const dialog = await openReassignDialog(page.user);
    await chooseOwner(page.user, dialog, NAMED_LEAD);

    const guard = await expectRegisteredDirty(page);
    await page.user.click(within(guard).getByRole('button', { name: 'Stay' }));
    await settle(40);

    expect(guardDialog()).toBeNull();
    expect(window.location.hash).toBe(HASH);
    const kept = reassignDialog();
    expect(kept, 'Stay keeps the dialog').not.toBeNull();
    expect(within(kept).getByRole('combobox')).toHaveTextContent(NAMED_LEAD);
    expect(reassigns(page), 'nothing sent').toHaveLength(0);
  });

  // @spec UI-PAGE-PANEL-036, UI-NAV-DIRTY-003
  it.each(['qa_lead', 'administrator'])('as %s, typing a reason marks it dirty, and Leave without saving moves on with nothing sent', async (role) => {
    const page = await open(role);
    const dialog = await openReassignDialog(page.user);
    await typeReason(page.user, dialog, REASON);

    const guard = await expectRegisteredDirty(page);
    await page.user.click(within(guard).getByRole('button', { name: 'Leave without saving' }));
    await settle(40);

    expect(window.location.hash).toBe('#/work');
    expect(reassignDialog()).toBeNull();
    expect(reassigns(page), 'nothing sent').toHaveLength(0);
  });

  // @spec UI-PAGE-PANEL-036
  it('counts a clean dialog for nothing: no "Unsaved changes", no beforeunload hold, and an in-app move goes without the guard', async () => {
    const page = await open('administrator');
    await openReassignDialog(page.user);

    expect(topBarSaysUnsaved()).toBe(false);
    expect(beforeUnloadBlocked()).toBe(false);
    await page.navigateTo('#/work');
    expect(guardDialog()).toBeNull();
    expect(window.location.hash).toBe('#/work');
  });

  // @spec UI-PAGE-PANEL-036, UI-NAV-DIRTY-003
  it.each(['qa_lead', 'administrator'])('as %s, a 2xx closes the dialog and leaves nothing dirty: the move away goes without the guard', async (role) => {
    const page = await open(role, { reassignSlaOwner: [commit(reassignedToLead())] });
    const dialog = await openReassignDialog(page.user);
    await chooseOwner(page.user, dialog, NAMED_LEAD);
    await typeReason(page.user, dialog, REASON);
    expect(topBarSaysUnsaved(), 'dirty before the send').toBe(true);

    await page.user.click(within(dialog).getByRole('button', { name: 'Reassign' }));
    await settle(40);

    expect(reassigns(page)).toHaveLength(1);
    expect(reassignDialog(), 'the dialog closes on the 2xx').toBeNull();
    expect(topBarSaysUnsaved()).toBe(false);
    expect(beforeUnloadBlocked()).toBe(false);
    await page.navigateTo('#/work');
    expect(guardDialog()).toBeNull();
    expect(window.location.hash).toBe('#/work');
  });
});
