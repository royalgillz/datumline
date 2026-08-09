// App-level tests for the recurrence case note and the unsaved-changes guard
// (build slice 8, sub-slice 8, area A6; decisions G186 and G190 of
// docs/research/slice8/decisions-8.md): the case action panel of
// src/recurrence/CaseActionPanel.jsx inside src/recurrence/RecurrenceCasePage.jsx
// registers its note with the dirty registry of src/shell/unsavedChanges.jsx
// (`useUnsavedChanges`, ID `action-panel:{action}:{caseId}`, label
// "{case label}: {action label}", recordKey `/api/recurrence-cases/{id}`,
// dirty while the trimmed note is non-empty). Covered here: the registration
// as the guard sees it (the top bar's "Unsaved changes", `beforeunload`, and
// "Leave without saving?" naming the panel by its label); a live change while
// the note is dirty holds the case and shows the changed-remotely banner
// "{actor} changed this case at {time}." with Review changes, which takes the
// latest case and keeps the note, while a clean note takes the newer case at
// once; a revoked or missing case with a clean note closes through the
// forced navigation, and with a dirty note keeps the user on the page with
// the record guard message and the note in a PreservedText block until
// dismissed.
//
// Staged under tests/_pending/slice8/unit/recurrence/; the slice-8 pre-flight
// moves it to tests/unit/recurrence/, so the relative imports below are
// written for that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md
// (Recurrence Case Page: the right panel, "A `revoked` ref or a not-found
// read follows the same rule as the evaluation page"), the
// shell-and-navigation design (Unsaved-Changes Guard; the record guard;
// forced navigation), docs/intent/recurrence/recurrence-design.md (States the
// UI Must Represent: a live change marks the case changed and keeps the
// drafted note), the data-platform design (a dirty form's record is held and
// marked changed remotely) and decisions G180 (the case label "{Care
// Navigator current name} · {flag code}", the program code added only for a
// reader of more than one program), G181 (the status-aware `logAction`
// label), G184 (the panel's DOM), G186 and G190.
//
// Partial in slice 8 (plan pre-flight): UI-NAV-DIRTY-003 keeps its marker;
// this file proves its "recurrence case action panel" item only.
//
// Pre-flight markers to re-check (slices 6 and 7 are open while this file is
// written):
//   - the pre-flight writes two new UI-PAGE-RECUR specs this file proves (the
//     guard registration, G190; the changed-remotely marker, G186). Add their
//     IDs to the @spec lines marked "NEW-SPEC registration" and "NEW-SPEC
//     changed-remotely" below once they are numbered;
//   - G190 rewords UI-NAV-DIRTY-003's item to "the recurrence case action
//     panel and its confirmations": re-read its wording;
//   - UI-PAGE-PANEL-036 is not cited: UI-PAGE-PANEL-001 leaves the case panel
//     out of it (G190). Re-read both at the pre-flight;
//   - the panel's labels ("Log action", "Add note", "Log completion
//     evidence", "Resolve") depend on A1's status-aware `logAction` entry
//     (G181) and on the `useActionDialog` signature slices 6 and 7 leave
//     (G184): re-check both.
//
// RECUR-UI-016 names "an action dialog"; G186 rewords it to "the case action
// panel or its confirmation". Both halves are proved here: a live change
// while the panel's Textarea is dirty, and one while the Resolve
// confirmation is open.
//
// DOM contract (G184): the right column holds the section `case-actions`
// with the h2 "Actions", a radio per allowed action named by its label
// (preselected when only one), one textbox labelled "Note", "Note
// (optional)" or "Reason", and a primary button named by the action label.
// The changed-remotely banner is a Banner primitive in main (role alert or
// status) holding a "Review changes" button. The record guard message is
// GUARD_MESSAGE; the forced-navigation dialog is titled "Copy your unsaved
// work"; the unsaved-changes dialog reads "Leave without saving?" with
// "Stay" and "Leave without saving". A PreservedText block holds the text
// with "Copy text" and "Dismiss".
//
// The App is the black box (tests/helpers/ui/recurrence-case-fixtures.js
// openCasePage, its live stream from tests/helpers/ui/fake-event-source.js
// sending change and revoked refs). Fake timers at START_ISO (Thursday
// 2026-10-08 12:00 EDT); the case's program calendar zone is
// America/Los_Angeles. Roles: QA Lead and Operational Lead.
//
// Vitest project 'ui' (jsdom). Test data only: every name, note and ID is
// fictional.

import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { formatDateTime } from '../../../src/ui/format.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { guardDialog, topBar } from '../helpers/scoring-fixtures.js';
import { replyError } from '../../helpers/server/boot-fake-api.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import { bannerContaining, mainRegion, squash } from '../../helpers/ui/evaluation-projections.js';
import {
  CASE_ID,
  CN_NAME,
  FLAG,
  GUARD_MESSAGE,
  LOG,
  PEOPLE,
  PROGRAM_ZONE,
  RESOLVE,
  caseRecord,
  caseSection,
  closeCasePage,
  openCasePage,
} from '../../helpers/ui/recurrence-case-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const CASE_HASH = `#/recurrence/${CASE_ID}`;
/** G180: one program for every test user, so no program code in the label. */
const CASE_LABEL = `${CN_NAME} · ${FLAG.code}`;
const ACTION_PATHS = ['logAction', 'route', 'resolve', 'confirmLowerTier'].map((a) => `/api/recurrence-cases/${CASE_ID}/actions/${a}`);
const FORCED_TITLE = 'Copy your unsaved work';
const UNSAVED = 'Unsaved changes';

const QA_NOTE = 'Coaching plan agreed for the next two booking calls.';
const OPS_NOTE = 'Retraining session booked with the team lead for Monday.';
const REMOTE_NOTE = 'Operations confirmed the retraining sign-off sheet.';
/** 8:55 AM in the program zone (Los Angeles), 11:55 AM in New York: five minutes before START_ISO. */
const CHANGED_AT = '2026-10-08T15:55:00.000Z';

let page;

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeCasePage();
  page = undefined;
});

async function open(options) {
  page = await openCasePage(options);
  return page;
}

function mainText() {
  return squash(mainRegion()?.textContent);
}

function panelOrFail() {
  const panel = caseSection('case-actions');
  expect(panel, 'the case action panel').not.toBeNull();
  return panel;
}

function isChecked(radio) {
  return radio.checked === true || radio.getAttribute('aria-checked') === 'true';
}

/** Choose the action card named `name` unless it is already chosen (a single action is preselected). */
async function chooseAction(name) {
  const radio = within(panelOrFail()).getByRole('radio', { name });
  if (!isChecked(radio)) {
    await act(async () => {
      fireEvent.click(radio);
    });
    await settle(20);
  }
}

function noteBox() {
  return within(panelOrFail()).getByRole('textbox', { name: /^(Note|Reason)/ });
}

async function typeNote(text) {
  await act(async () => {
    fireEvent.change(noteBox(), { target: { value: text } });
  });
  await settle(20);
}

function forcedDialog() {
  return screen.queryByRole('dialog', { name: FORCED_TITLE }) ?? screen.queryByRole('alertdialog', { name: FORCED_TITLE });
}

/** A toast (status or alert outside main) holding `text`, or undefined. */
function toastWith(text) {
  return screen
    .queryAllByText(text, { exact: false })
    .find((el) => el.closest('[role="status"], [role="alert"]') && !mainRegion()?.contains(el));
}

/** The PreservedText blocks on screen (each "Copy text" button's block, which also holds "Dismiss"). */
function preservedBlocks() {
  const holdsDismiss = (node) => [...node.querySelectorAll('button')].some((x) => x.textContent.trim() === 'Dismiss');
  // The block holds the text as well as its buttons: the row of buttons alone (PreservedText's controls) is not the block.
  const controlsText = (node) => [...node.querySelectorAll('button, [role="status"]')].map((x) => x.textContent).join('');
  return [...document.querySelectorAll('button')]
    .filter((b) => b.textContent.trim() === 'Copy text')
    .map((b) => {
      let node = b.parentElement;
      while (node && !(holdsDismiss(node) && squash(node.textContent) !== squash(controlsText(node)))) node = node.parentElement;
      return node;
    })
    .filter(Boolean);
}

function preservedBlockWith(text) {
  return preservedBlocks().find((block) => squash(block.textContent).includes(squash(text))) ?? null;
}

function actionPosts() {
  return ACTION_PATHS.flatMap((path) => page.fake.requestsTo('POST', path));
}

function unsavedDialogText() {
  return (guardDialog()?.textContent ?? '').replace(/\s+/g, ' ');
}

/** The case as the server holds it after `by` logged `note` at CHANGED_AT (version 6). */
function changedCase(base, by, note, type) {
  return {
    ...base,
    version: base.version + 1,
    updatedAtIso: CHANGED_AT,
    updatedByUserId: by.id,
    actionLog: [...base.actionLog, { id: 'RCE-REMOTE-0001', type, note, byUserId: by.id, byRole: by.role, atIso: CHANGED_AT, episode: 1 }],
  };
}

/** The changed-remotely sentence for `actor`, its time in the program's calendar zone. */
function changedSentence(actor) {
  return `${actor.name} changed this case at ${formatDateTime(CHANGED_AT, { timeZone: PROGRAM_ZONE, variant: 'time' })}.`;
}

// ---------------------------------------------------------------------------
// Registration

describe('the case note in the unsaved-changes guard', () => {
  // @spec UI-NAV-DIRTY-003, UI-PAGE-RECUR-028
  it('registers a typed note as "{case label}: Log action": the top bar reads Unsaved changes, a move asks first, and Stay keeps the note', async () => {
    await open({ role: 'qa_lead', record: caseRecord('open', { allowedActions: [LOG] }) });
    await chooseAction('Log action');
    expect(topBar()?.textContent ?? '', 'a clean note').not.toContain(UNSAVED);

    await typeNote(QA_NOTE);
    expect(topBar()?.textContent ?? '').toContain(UNSAVED);

    await page.navigateTo('#/work');
    expect(guardDialog(), 'the unsaved-changes dialog').not.toBeNull();
    expect(unsavedDialogText()).toContain(`${CASE_LABEL}: Log action`);

    await act(async () => {
      fireEvent.click(within(guardDialog()).getByRole('button', { name: 'Stay' }));
    });
    await settle(20);
    expect(guardDialog()).toBeNull();
    expect(window.location.hash).toBe(CASE_HASH);
    expect(noteBox()).toHaveValue(QA_NOTE);
    expect(actionPosts(), 'nothing sent').toHaveLength(0);

    await page.navigateTo('#/work');
    await act(async () => {
      fireEvent.click(within(guardDialog()).getByRole('button', { name: 'Leave without saving' }));
    });
    await settle(40);
    expect(window.location.hash).toBe('#/work');
    expect(actionPosts(), 'leaving sends nothing').toHaveLength(0);
  });

  // @spec UI-NAV-DIRTY-003, UI-PAGE-RECUR-028
  it('names an Operational Lead\'s note "{case label}: Log completion evidence" and holds the page unload while it is dirty', async () => {
    await open({ role: 'ops_lead', record: caseRecord('routed', { allowedActions: [LOG] }) });
    await chooseAction('Log completion evidence');
    await typeNote(OPS_NOTE);

    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented, 'beforeunload is held for the dirty note').toBe(true);

    await page.navigateTo('#/work');
    expect(unsavedDialogText()).toContain(`${CASE_LABEL}: Log completion evidence`);
    expect(window.location.hash).toBe(CASE_HASH);
  });

  // @spec UI-NAV-DIRTY-003, UI-PAGE-RECUR-028
  it('counts a note of only spaces as clean: no Unsaved changes, no unload hold and no question on leaving', async () => {
    await open({ role: 'qa_lead', record: caseRecord('open', { allowedActions: [LOG] }) });
    await chooseAction('Log action');
    await typeNote('   \n  ');

    expect(topBar()?.textContent ?? '').not.toContain(UNSAVED);
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(false);

    await page.navigateTo('#/work');
    expect(guardDialog()).toBeNull();
    expect(window.location.hash).toBe('#/work');
  });
});

// ---------------------------------------------------------------------------
// A live change while the note is dirty

describe('a live change to the case while the note is dirty', () => {
  // @spec RECUR-UI-016, UI-PAGE-RECUR-030
  it('keeps the shown case and the note, shows "{actor} changed this case at {time}." and Review changes takes the latest case with the note kept', async () => {
    const base = caseRecord('routed', { allowedActions: [LOG] });
    await open({ role: 'ops_lead', record: base });
    await chooseAction('Log completion evidence');
    await typeNote(OPS_NOTE);

    await page.replaceCase(changedCase(base, PEOPLE.qa_lead, REMOTE_NOTE, 'action'));

    expect(squash(caseSection('action-log')?.textContent), 'the held case is still shown').not.toContain(squash(REMOTE_NOTE));
    const sentence = changedSentence(PEOPLE.qa_lead);
    const banner = bannerContaining(sentence);
    expect(banner, `the banner "${sentence}"`).not.toBeNull();
    expect(noteBox()).toHaveValue(OPS_NOTE);

    await act(async () => {
      fireEvent.click(within(banner).getByRole('button', { name: 'Review changes' }));
    });
    await settle(40);

    expect(squash(caseSection('action-log')?.textContent), 'the latest case').toContain(squash(REMOTE_NOTE));
    expect(bannerContaining(sentence), 'the banner leaves with the latest case').toBeNull();
    expect(noteBox(), 'the drafted note is kept').toHaveValue(OPS_NOTE);
    expect(actionPosts(), 'Review changes sends no action').toHaveLength(0);
  });

  // @spec RECUR-UI-016, UI-PAGE-RECUR-030
  it('marks the change for a QA Lead drafting a Resolve note on a routed case when an Operational Lead logs completion evidence', async () => {
    const base = caseRecord('routed', { allowedActions: [LOG, RESOLVE] });
    await open({ role: 'qa_lead', record: base });
    await chooseAction('Resolve');
    await typeNote(QA_NOTE);

    await page.replaceCase(changedCase(base, PEOPLE.ops_lead, REMOTE_NOTE, 'completion_evidence'));

    expect(bannerContaining(changedSentence(PEOPLE.ops_lead))).not.toBeNull();
    expect(squash(caseSection('action-log')?.textContent)).not.toContain(squash(REMOTE_NOTE));
    expect(isChecked(within(panelOrFail()).getByRole('radio', { name: 'Resolve' })), 'the chosen action stays').toBe(true);
    expect(noteBox()).toHaveValue(QA_NOTE);
  });

  // @spec RECUR-UI-016, UI-PAGE-RECUR-030
  it('keeps the Resolve confirmation open, the shown case and the note when the case changes while the confirmation is open', async () => {
    const base = caseRecord('routed', { allowedActions: [LOG, RESOLVE] });
    await open({ role: 'qa_lead', record: base });
    await chooseAction('Resolve');
    await typeNote(QA_NOTE);
    await act(async () => {
      fireEvent.click(within(panelOrFail()).getByRole('button', { name: 'Resolve' }));
    });
    await settle(20);
    // Titled "Resolve {case label}?" (UI-PAGE-RECUR-040).
    const confirmation = () => screen.queryByRole('alertdialog', { name: /^Resolve .+\?$/ });
    expect(confirmation(), 'the Resolve confirmation is open').not.toBeNull();

    await page.replaceCase(changedCase(base, PEOPLE.ops_lead, REMOTE_NOTE, 'completion_evidence'));

    expect(confirmation(), 'the confirmation stays open').not.toBeNull();
    const sentence = changedSentence(PEOPLE.ops_lead);
    expect(bannerContaining(sentence), `the banner "${sentence}"`).not.toBeNull();
    expect(squash(caseSection('action-log')?.textContent), 'the held case is still shown').not.toContain(squash(REMOTE_NOTE));
    // The modal confirmation hides the page from the accessibility tree, so the Textarea is found with hidden: true.
    expect(within(panelOrFail()).getByRole('textbox', { name: /^Note/, hidden: true })).toHaveValue(QA_NOTE);
    expect(actionPosts(), 'nothing sent').toHaveLength(0);

    await act(async () => {
      fireEvent.click(within(confirmation()).getByRole('button', { name: 'Cancel' }));
    });
    await settle(20);
    await act(async () => {
      fireEvent.click(within(bannerContaining(sentence)).getByRole('button', { name: 'Review changes' }));
    });
    await settle(40);

    expect(squash(caseSection('action-log')?.textContent), 'the latest case').toContain(squash(REMOTE_NOTE));
    expect(noteBox(), 'the drafted note is kept').toHaveValue(QA_NOTE);
    expect(actionPosts(), 'nothing sent').toHaveLength(0);
  });

  // @spec RECUR-UI-016
  it('takes the newer case at once, with no banner, while the note is clean', async () => {
    const base = caseRecord('routed', { allowedActions: [LOG] });
    await open({ role: 'ops_lead', record: base });
    await chooseAction('Log completion evidence');

    await page.replaceCase(changedCase(base, PEOPLE.qa_lead, REMOTE_NOTE, 'action'));

    expect(squash(caseSection('action-log')?.textContent)).toContain(squash(REMOTE_NOTE));
    expect(bannerContaining('changed this case')).toBeNull();
    expect(within(mainRegion()).queryByRole('button', { name: 'Review changes' })).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// A revoked or missing case

describe('a revoked or missing case with a clean note', () => {
  // @spec UI-PAGE-RECUR-022
  it('closes the case view through the forced navigation when a revoked ref arrives while the panel is shown and clean', async () => {
    await open({ role: 'qa_lead', record: caseRecord('open', { allowedActions: [LOG] }) });
    await chooseAction('Log action');

    await page.revoke();

    expect(mainText()).toContain(squash(GUARD_MESSAGE));
    expect(caseSection('summary')).toBeNull();
    expect(caseSection('case-actions')).toBeNull();
    expect(forcedDialog(), 'no dirty form, no forced dialog').toBeNull();
    expect(preservedBlocks()).toHaveLength(0);
    expect(toastWith(GUARD_MESSAGE), 'the reason toast').toBeDefined();
  });

  // @spec UI-PAGE-RECUR-022
  it('closes the case view through the forced navigation when a re-read returns 404 NOT_FOUND and the note holds only spaces', async () => {
    const record = caseRecord('routed', { allowedActions: [LOG] });
    await open({ role: 'ops_lead', record });
    await chooseAction('Log completion evidence');
    await typeNote('    ');

    const gone = () => replyError(404, 'NOT_FOUND', 'Recurrence case not found.');
    page.server.queues.set(CASE_ID, [gone(), gone(), gone()]);
    await page.touchCase(CASE_ID, record.version + 1);
    await settle(40);

    expect(mainText()).toContain(squash(GUARD_MESSAGE));
    expect(caseSection('summary')).toBeNull();
    expect(caseSection('case-actions')).toBeNull();
    expect(forcedDialog()).toBeNull();
    expect(preservedBlocks()).toHaveLength(0);
    expect(toastWith(GUARD_MESSAGE), 'the reason toast').toBeDefined();
  });
});

describe('a revoked or missing case while the note is dirty', () => {
  // @spec UI-PAGE-RECUR-023
  it('keeps the user on the page with the guard message in place of the case column and the note in PreservedText until dismissed, after a revoked ref', async () => {
    await open({ role: 'qa_lead', record: caseRecord('open', { allowedActions: [LOG] }) });
    await chooseAction('Log action');
    await typeNote(QA_NOTE);

    await page.revoke();

    expect(window.location.hash).toBe(CASE_HASH);
    expect(mainText()).toContain(squash(GUARD_MESSAGE));
    for (const id of ['summary', 'tier-ladder', 'occurrences', 'action-log', 'case-actions']) {
      expect(caseSection(id), `the case section ${id} is gone`).toBeNull();
    }
    expect(forcedDialog(), 'the user is not moved').toBeNull();
    expect(toastWith(GUARD_MESSAGE), 'no forced-navigation toast').toBeUndefined();

    const block = preservedBlockWith(QA_NOTE);
    expect(block, 'the note in a PreservedText block').not.toBeNull();
    expect(mainRegion().contains(block)).toBe(true);
    const buttons = within(block).getAllByRole('button').map((b) => b.textContent.trim());
    expect(buttons).toEqual(expect.arrayContaining(['Copy text', 'Dismiss']));

    await settle(200);
    expect(preservedBlockWith(QA_NOTE), 'the block stays until dismissed').not.toBeNull();

    await act(async () => {
      fireEvent.click(within(block).getByRole('button', { name: 'Dismiss' }));
    });
    await settle(20);
    expect(preservedBlockWith(QA_NOTE)).toBeNull();
    expect(mainText(), 'the guard message stays').toContain(squash(GUARD_MESSAGE));
    expect(window.location.hash).toBe(CASE_HASH);
  });

  // @spec UI-PAGE-RECUR-023
  it('keeps an Operational Lead on the page with the note in PreservedText when a re-read returns 404 NOT_FOUND', async () => {
    const record = caseRecord('routed', { allowedActions: [LOG] });
    await open({ role: 'ops_lead', record });
    await chooseAction('Log completion evidence');
    await typeNote(OPS_NOTE);

    const gone = () => replyError(404, 'NOT_FOUND', 'Recurrence case not found.');
    page.server.queues.set(CASE_ID, [gone(), gone(), gone()]);
    await page.touchCase(CASE_ID, record.version + 1);
    await settle(40);

    expect(window.location.hash).toBe(CASE_HASH);
    expect(mainText()).toContain(squash(GUARD_MESSAGE));
    expect(caseSection('summary')).toBeNull();
    expect(caseSection('case-actions')).toBeNull();
    expect(forcedDialog()).toBeNull();
    const block = preservedBlockWith(OPS_NOTE);
    expect(block, 'the note in a PreservedText block').not.toBeNull();
    expect(within(block).getByRole('button', { name: 'Dismiss' })).toBeInTheDocument();
    expect(actionPosts(), 'nothing sent').toHaveLength(0);
  });
});
